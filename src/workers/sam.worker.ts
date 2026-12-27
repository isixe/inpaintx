/// <reference lib="webworker" />
/**
 * MobileSAM segmentation worker (click-to-detect region mode).
 *
 * Two ONNX sessions are used:
 * - encoder (TinyViT image encoder): run once per image, produces the
 *   256x64x64 embedding that is cached for subsequent clicks;
 * - decoder (promptable mask decoder): cheap run per click, turns point
 *   prompts into an original-resolution binary mask.
 *
 * The encoder input is preprocessed here: the RGBA image is bilinear-stretched
 * to 1024x1024 (aspect ratio not preserved) and normalized with the SAM
 * channel statistics. Point coordinates are scaled by the per-axis factors.
 */
import * as ort from 'onnxruntime-web/webgpu';

interface InitMessage {
  type: 'init';
  encoder: ArrayBuffer;
  decoder: ArrayBuffer;
  wasmPaths: string;
  gpu: boolean;
  threads: number;
}

interface EncodeMessage {
  type: 'encode';
  id: number;
  key: string;
  rgba: ArrayBuffer;
  w: number;
  h: number;
}

interface DecodeMessage {
  type: 'decode';
  id: number;
  key: string;
  points: ArrayBuffer;
  labels: ArrayBuffer;
  pointCount: number;
  w: number;
  h: number;
}

type WorkerRequest = InitMessage | EncodeMessage | DecodeMessage;

/** SAM normalization statistics (RGB, 0-255 range). */
const MEAN = [123.675, 116.28, 103.53];
const STD = [58.395, 57.12, 57.375];
const SAM_SIZE = 1024;
const EMBED_SIZE = 64;
const EMBED_CHANNELS = 256;

interface CachedEmbedding {
  key: string;
  embeddings: Float32Array;
  scaleX: number;
  scaleY: number;
}

let encoderSession: ort.InferenceSession | null = null;
let decoderSession: ort.InferenceSession | null = null;
let cache: CachedEmbedding | null = null;

function configureEnv(wasmPaths: string, threads: number) {
  ort.env.wasm.wasmPaths = wasmPaths;
  ort.env.wasm.numThreads = threads;
  ort.env.wasm.simd = true;
  ort.env.wasm.proxy = false;
}

async function createSession(
  model: ArrayBuffer,
  gpu: boolean,
): Promise<{ session: ort.InferenceSession; provider: 'webgpu' | 'wasm' }> {
  if (gpu) {
    try {
      const session = await ort.InferenceSession.create(model, {
        executionProviders: ['webgpu'],
      });
      return { session, provider: 'webgpu' };
    } catch (error) {
      console.warn('[sam.worker] webgpu init failed, falling back to wasm', error);
    }
  }
  const session = await ort.InferenceSession.create(model, {
    executionProviders: ['wasm'],
  });
  return { session, provider: 'wasm' };
}

/**
 * Bilinear-stretch the RGBA image to fill a 1024x1024 canvas (aspect ratio
 * not preserved) and normalize into a CHW float32 tensor.
 */
function preprocess(
  rgba: Uint8ClampedArray,
  w: number,
  h: number,
): { tensor: Float32Array; scaleX: number; scaleY: number } {
  const tensor = new Float32Array(3 * SAM_SIZE * SAM_SIZE);
  const scaleX = SAM_SIZE / w;
  const scaleY = SAM_SIZE / h;

  const xRatio = w > 1 ? (w - 1) / (SAM_SIZE - 1) : 0;
  const yRatio = h > 1 ? (h - 1) / (SAM_SIZE - 1) : 0;

  for (let ty = 0; ty < SAM_SIZE; ty += 1) {
    const sy = ty * yRatio;
    const y0 = Math.min(h - 1, Math.floor(sy));
    const y1 = Math.min(h - 1, y0 + 1);
    const wy = sy - y0;
    const row0 = y0 * w;
    const row1 = y1 * w;

    for (let tx = 0; tx < SAM_SIZE; tx += 1) {
      const sx = tx * xRatio;
      const x0 = Math.min(w - 1, Math.floor(sx));
      const x1 = Math.min(w - 1, x0 + 1);
      const wx = sx - x0;

      const p00 = (row0 + x0) * 4;
      const p01 = (row0 + x1) * 4;
      const p10 = (row1 + x0) * 4;
      const p11 = (row1 + x1) * 4;

      const offset = ty * SAM_SIZE + tx;
      for (let c = 0; c < 3; c += 1) {
        const top = rgba[p00 + c] + (rgba[p01 + c] - rgba[p00 + c]) * wx;
        const bottom = rgba[p10 + c] + (rgba[p11 + c] - rgba[p10 + c]) * wx;
        const value = top + (bottom - top) * wy;
        tensor[c * SAM_SIZE * SAM_SIZE + offset] = (value - MEAN[c]) / STD[c];
      }
    }
  }

  return { tensor, scaleX, scaleY };
}

async function handleEncode(message: EncodeMessage) {
  if (!encoderSession) throw new Error('encoder not initialized');
  const { tensor, scaleX, scaleY } = preprocess(new Uint8ClampedArray(message.rgba), message.w, message.h);
  const started = performance.now();
  const feeds: Record<string, ort.Tensor> = {
    input_image: new ort.Tensor('float32', tensor, [1, 3, SAM_SIZE, SAM_SIZE]),
  };
  const results = await encoderSession.run(feeds);
  const embeddings = results[Object.keys(results)[0]].data as Float32Array;
  if (embeddings.length !== EMBED_CHANNELS * EMBED_SIZE * EMBED_SIZE) {
    throw new Error(`unexpected encoder output size: ${embeddings.length}`);
  }
  cache = { key: message.key, embeddings, scaleX, scaleY };
  self.postMessage({ type: 'result', id: message.id, ms: performance.now() - started });
}

let zeroMaskInput: Float32Array | null = null;

async function handleDecode(message: DecodeMessage) {
  if (!decoderSession) throw new Error('decoder not initialized');
  if (!cache || cache.key !== message.key) throw new Error('stale-encode');

  const points = new Float32Array(message.points);
  const labels = new Float32Array(message.labels);
  const count = message.pointCount;

  const coords = new Float32Array(count * 2);
  for (let i = 0; i < count; i += 1) {
    coords[i * 2] = points[i * 2] * cache.scaleX;
    coords[i * 2 + 1] = points[i * 2 + 1] * cache.scaleY;
  }

  if (!zeroMaskInput) {
    zeroMaskInput = new Float32Array(256 * 256);
  }

  const started = performance.now();
  const feeds: Record<string, ort.Tensor> = {
    image_embeddings: new ort.Tensor('float32', cache.embeddings, [
      1,
      EMBED_CHANNELS,
      EMBED_SIZE,
      EMBED_SIZE,
    ]),
    point_coords: new ort.Tensor('float32', coords, [1, count, 2]),
    point_labels: new ort.Tensor('float32', labels, [1, count]),
    mask_input: new ort.Tensor('float32', zeroMaskInput, [1, 1, 256, 256]),
    has_mask_input: new ort.Tensor('float32', new Float32Array([0]), [1]),
    orig_im_size: new ort.Tensor('float32', new Float32Array([message.h, message.w]), [2]),
  };

  const results = await decoderSession.run(feeds);
  const masks = results.masks.data as Float32Array;
  const ious = results.iou_predictions.data as Float32Array;

  let best = 0;
  for (let i = 1; i < ious.length; i += 1) {
    if (ious[i] > ious[best]) best = i;
  }

  const w = message.w;
  const h = message.h;
  const channelOffset = best * w * h;
  const mask = new Uint8Array(w * h);
  for (let i = 0; i < w * h; i += 1) {
    if (masks[channelOffset + i] > 0) mask[i] = 1;
  }

  self.postMessage({ type: 'result', id: message.id, mask, ms: performance.now() - started }, [mask.buffer]);
}

async function handleInit(message: InitMessage) {
  configureEnv(message.wasmPaths, message.threads);
  cache = null;

  const encoder = await createSession(message.encoder, message.gpu);
  encoderSession = encoder.session;
  // The decoder is tiny and runs per click; keep it on WASM so the GPU budget
  // stays with the encoder and inpainting sessions.
  const decoder = await createSession(message.decoder, false);
  decoderSession = decoder.session;

  self.postMessage({ type: 'ready', provider: encoder.provider });
}

self.onmessage = async (event: MessageEvent<WorkerRequest>) => {
  const message = event.data;
  try {
    if (message.type === 'init') {
      await handleInit(message);
      return;
    }
    if (message.type === 'encode') {
      await handleEncode(message);
      return;
    }
    if (message.type === 'decode') {
      await handleDecode(message);
      return;
    }
  } catch (error) {
    const id = message.type === 'init' ? undefined : message.id;
    self.postMessage({
      type: 'error',
      id,
      message: error instanceof Error ? error.message : String(error),
    });
  }
};
