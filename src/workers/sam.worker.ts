/// <reference lib="webworker" />
/**
 * Region segmentation worker (click-to-detect region mode).
 *
 * Supports several click-prompted SAM-family ONNX exports. Each model pairs an
 * image encoder (run once per image, embedding cached) with a promptable mask
 * decoder (cheap run per click). The tensor protocol is selected by `kind`:
 *
 * - `mobilesam`: stretch 1024 / SAM stats; single embedding; SamOnnxModel
 *   decoder outputs full-resolution masks.
 * - `edgesam`: longest-side pad / SAM stats; single embedding; decoder outputs
 *   4 low-res logits at 256×256.
 * - `slimsam`: longest-side pad / ImageNet stats; encoder returns feature +
 *   positional embeddings; decoder takes int64 point labels and outputs 3
 *   low-res logits.
 * - `efficientsam`: stretch 1024 / raw [0,1] (normalization is inside the ONNX
 *   graph); decoder takes original-resolution points and returns masks already
 *   resized to the source image size.
 * - `sam2`: longest-side pad / ImageNet stats; encoder returns high-res
 *   features + embedding; decoder outputs 3 low-res logits.
 * - `repvit`: longest-side pad / SAM stats; encoder input is `x`; SamOnnxModel
 *   decoder takes `orig_im_size` and outputs full-resolution masks.
 * - `efficientvit`: stretch 512 / SAM stats; decoder takes only embedding +
 *   1024-canvas-scaled points and outputs a 256×256 logit grid defined
 *   linearly over the source image.
 */
// Use the default build (jsep WASM runtime): unlike the `/webgpu` entry it
// supports both WebGPU and WASM sessions for every SAM-family export.
import * as ort from 'onnxruntime-web';

type RegionModelKind =
  'mobilesam' | 'edgesam' | 'slimsam' | 'efficientsam' | 'sam2' | 'repvit' | 'efficientvit';

interface InitMessage {
  type: 'init';
  kind: RegionModelKind;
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
const SAM_MEAN = [123.675, 116.28, 103.53];
const SAM_STD = [58.395, 57.12, 57.375];
/** ImageNet normalization statistics (RGB, 0-1 range). */
const IMAGENET_MEAN = [0.485, 0.456, 0.406];
const IMAGENET_STD = [0.229, 0.224, 0.225];
const SAM_SIZE = 1024;
/** EfficientViT-SAM L0 encoder input edge (decoder points still use SAM 1024 scale). */
const EVIT_SIZE = 512;
const MASK_SIZE = 256;
const EMBED_SIZE = 64;
const EMBED_CHANNELS = 256;
const PAD_FACTOR = SAM_SIZE / MASK_SIZE;

type NormMode = 'sam' | 'imagenet' | 'none';

interface CachedEmbedding {
  key: string;
  kind: RegionModelKind;
  primary: Float32Array;
  positional?: Float32Array;
  high0?: Float32Array;
  high1?: Float32Array;
  w: number;
  h: number;
  /** Per-axis scale from original pixels to the 1024 input (stretch models). */
  scaleX: number;
  scaleY: number;
  /** Uniform scale from original pixels to the padded 1024 canvas. */
  scale: number;
  /** Resized (unpadded) content size inside the 1024 canvas. */
  rw: number;
  rh: number;
}

let encoderSession: ort.InferenceSession | null = null;
let decoderSession: ort.InferenceSession | null = null;
let modelKind: RegionModelKind = 'mobilesam';
let cache: CachedEmbedding | null = null;
let zeroMaskInput: Float32Array | null = null;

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

function normalizeValue(value: number, channel: number, mode: NormMode): number {
  if (mode === 'sam') {
    return (value - SAM_MEAN[channel]) / SAM_STD[channel];
  }
  if (mode === 'imagenet') {
    return (value / 255 - IMAGENET_MEAN[channel]) / IMAGENET_STD[channel];
  }
  return value / 255;
}

/**
 * Bilinear-stretch the RGBA image to fill a 1024x1024 canvas (aspect ratio not
 * preserved) and normalize into a CHW float32 tensor.
 */
function preprocessStretch(
  rgba: Uint8ClampedArray,
  w: number,
  h: number,
  mode: NormMode,
  size: number = SAM_SIZE,
): { tensor: Float32Array; scaleX: number; scaleY: number } {
  const tensor = new Float32Array(3 * size * size);
  const scaleX = size / w;
  const scaleY = size / h;
  const xRatio = w > 1 ? (w - 1) / (size - 1) : 0;
  const yRatio = h > 1 ? (h - 1) / (size - 1) : 0;

  for (let ty = 0; ty < size; ty += 1) {
    const sy = ty * yRatio;
    const y0 = Math.min(h - 1, Math.floor(sy));
    const y1 = Math.min(h - 1, y0 + 1);
    const wy = sy - y0;
    const row0 = y0 * w;
    const row1 = y1 * w;

    for (let tx = 0; tx < size; tx += 1) {
      const sx = tx * xRatio;
      const x0 = Math.min(w - 1, Math.floor(sx));
      const x1 = Math.min(w - 1, x0 + 1);
      const wx = sx - x0;

      const p00 = (row0 + x0) * 4;
      const p01 = (row0 + x1) * 4;
      const p10 = (row1 + x0) * 4;
      const p11 = (row1 + x1) * 4;

      const offset = ty * size + tx;
      for (let c = 0; c < 3; c += 1) {
        const top = rgba[p00 + c] + (rgba[p01 + c] - rgba[p00 + c]) * wx;
        const bottom = rgba[p10 + c] + (rgba[p11 + c] - rgba[p10 + c]) * wx;
        const value = top + (bottom - top) * wy;
        tensor[c * size * size + offset] = normalizeValue(value, c, mode);
      }
    }
  }

  return { tensor, scaleX, scaleY };
}

/**
 * Resize the image preserving aspect ratio into the top-left of a zero-padded
 * 1024x1024 canvas (standard SAM preprocessing). Padding is zero in normalized
 * space, matching the reference exports.
 */
function preprocessPadded(
  rgba: Uint8ClampedArray,
  w: number,
  h: number,
  mode: NormMode,
): { tensor: Float32Array; rw: number; rh: number; scale: number } {
  const scale = SAM_SIZE / Math.max(w, h);
  const rw = Math.max(1, Math.round(w * scale));
  const rh = Math.max(1, Math.round(h * scale));
  const tensor = new Float32Array(3 * SAM_SIZE * SAM_SIZE);
  const xRatio = rw > 1 ? (w - 1) / (rw - 1) : 0;
  const yRatio = rh > 1 ? (h - 1) / (rh - 1) : 0;

  for (let ty = 0; ty < rh; ty += 1) {
    const sy = ty * yRatio;
    const y0 = Math.min(h - 1, Math.floor(sy));
    const y1 = Math.min(h - 1, y0 + 1);
    const wy = sy - y0;
    const row0 = y0 * w;
    const row1 = y1 * w;

    for (let tx = 0; tx < rw; tx += 1) {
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
        tensor[c * SAM_SIZE * SAM_SIZE + offset] = normalizeValue(value, c, mode);
      }
    }
  }

  return { tensor, rw, rh, scale };
}

function asFloat32(tensor: ort.Tensor): Float32Array {
  return tensor.data as Float32Array;
}

async function handleEncode(message: EncodeMessage) {
  if (!encoderSession) throw new Error('encoder not initialized');
  const rgba = new Uint8ClampedArray(message.rgba);
  let tensor: Float32Array;
  let scaleX = 1;
  let scaleY = 1;
  let scale = 1;
  let rw = SAM_SIZE;
  let rh = SAM_SIZE;
  let feeds: Record<string, ort.Tensor>;
  let next: Omit<CachedEmbedding, 'key' | 'kind' | 'w' | 'h'>;

  if (modelKind === 'mobilesam') {
    const prep = preprocessStretch(rgba, message.w, message.h, 'sam');
    tensor = prep.tensor;
    scaleX = prep.scaleX;
    scaleY = prep.scaleY;
    feeds = {
      input_image: new ort.Tensor('float32', tensor, [1, 3, SAM_SIZE, SAM_SIZE]),
    };
  } else if (modelKind === 'edgesam') {
    const prep = preprocessPadded(rgba, message.w, message.h, 'sam');
    tensor = prep.tensor;
    scale = prep.scale;
    rw = prep.rw;
    rh = prep.rh;
    feeds = {
      image: new ort.Tensor('float32', tensor, [1, 3, SAM_SIZE, SAM_SIZE]),
    };
  } else if (modelKind === 'slimsam') {
    const prep = preprocessPadded(rgba, message.w, message.h, 'imagenet');
    tensor = prep.tensor;
    scale = prep.scale;
    rw = prep.rw;
    rh = prep.rh;
    feeds = {
      pixel_values: new ort.Tensor('float32', tensor, [1, 3, SAM_SIZE, SAM_SIZE]),
    };
  } else if (modelKind === 'efficientsam') {
    const prep = preprocessStretch(rgba, message.w, message.h, 'none');
    tensor = prep.tensor;
    scaleX = prep.scaleX;
    scaleY = prep.scaleY;
    feeds = {
      batched_images: new ort.Tensor('float32', tensor, [1, 3, SAM_SIZE, SAM_SIZE]),
    };
  } else if (modelKind === 'repvit') {
    const prep = preprocessPadded(rgba, message.w, message.h, 'sam');
    tensor = prep.tensor;
    scale = prep.scale;
    rw = prep.rw;
    rh = prep.rh;
    feeds = {
      x: new ort.Tensor('float32', tensor, [1, 3, SAM_SIZE, SAM_SIZE]),
    };
  } else if (modelKind === 'efficientvit') {
    const prep = preprocessStretch(rgba, message.w, message.h, 'sam', EVIT_SIZE);
    tensor = prep.tensor;
    // Decoder points keep the standard SAM 1024 canvas scale even though the
    // encoder input is a stretched 512 tensor.
    scale = SAM_SIZE / Math.max(message.w, message.h);
    feeds = {
      input_image: new ort.Tensor('float32', tensor, [1, 3, EVIT_SIZE, EVIT_SIZE]),
    };
  } else {
    const prep = preprocessPadded(rgba, message.w, message.h, 'imagenet');
    tensor = prep.tensor;
    scale = prep.scale;
    rw = prep.rw;
    rh = prep.rh;
    feeds = {
      pixel_values: new ort.Tensor('float32', tensor, [1, 3, SAM_SIZE, SAM_SIZE]),
    };
  }

  const started = performance.now();
  const results = await encoderSession.run(feeds);

  if (modelKind === 'mobilesam') {
    next = {
      primary: asFloat32(results.image_embeddings ?? Object.values(results)[0]),
      scaleX,
      scaleY,
      scale,
      rw,
      rh,
    };
  } else if (modelKind === 'edgesam') {
    next = {
      primary: asFloat32(results.image_embeddings),
      scaleX,
      scaleY,
      scale,
      rw,
      rh,
    };
  } else if (modelKind === 'slimsam') {
    next = {
      primary: asFloat32(results.image_embeddings),
      positional: asFloat32(results.image_positional_embeddings),
      scaleX,
      scaleY,
      scale,
      rw,
      rh,
    };
  } else if (modelKind === 'efficientsam') {
    next = {
      primary: asFloat32(results.image_embeddings),
      scaleX,
      scaleY,
      scale,
      rw,
      rh,
    };
  } else if (modelKind === 'repvit' || modelKind === 'efficientvit') {
    next = {
      primary: asFloat32(results.image_embeddings),
      scaleX,
      scaleY,
      scale,
      rw,
      rh,
    };
  } else {
    next = {
      primary: asFloat32(results.image_embeddings),
      high0: asFloat32(results.high_res_feats_0),
      high1: asFloat32(results.high_res_feats_1),
      scaleX,
      scaleY,
      scale,
      rw,
      rh,
    };
  }

  cache = {
    ...next,
    key: message.key,
    kind: modelKind,
    w: message.w,
    h: message.h,
  };
  self.postMessage({
    type: 'result',
    id: message.id,
    phase: 'encode',
    ms: performance.now() - started,
  });
}

function pickBest(scores: Float32Array): number {
  let best = 0;
  for (let i = 1; i < scores.length; i += 1) {
    if (scores[i] > scores[best]) best = i;
  }
  return best;
}

/**
 * Map a 256×256 low-res mask logit (defined on the padded 1024 canvas) back to
 * the original image size: crop the resized content region, then bilinear
 * resample onto the source pixel grid.
 */
function buildPaddedMask(logits: Float32Array, offset: number, current: CachedEmbedding): Uint8Array {
  const { w, h, rw, rh } = current;
  const mask = new Uint8Array(w * h);
  const xScale = rw / (w * PAD_FACTOR);
  const yScale = rh / (h * PAD_FACTOR);

  for (let y = 0; y < h; y += 1) {
    let fy = (y + 0.5) * yScale - 0.5;
    fy = Math.max(0, Math.min(MASK_SIZE - 1, fy));
    const y0 = Math.floor(fy);
    const y1 = Math.min(MASK_SIZE - 1, y0 + 1);
    const wy = fy - y0;
    const row0 = y0 * MASK_SIZE;
    const row1 = y1 * MASK_SIZE;

    for (let x = 0; x < w; x += 1) {
      let fx = (x + 0.5) * xScale - 0.5;
      fx = Math.max(0, Math.min(MASK_SIZE - 1, fx));
      const x0 = Math.floor(fx);
      const x1 = Math.min(MASK_SIZE - 1, x0 + 1);
      const wx = fx - x0;

      const top = logits[offset + row0 + x0] * (1 - wx) + logits[offset + row0 + x1] * wx;
      const bottom = logits[offset + row1 + x0] * (1 - wx) + logits[offset + row1 + x1] * wx;
      if (top * (1 - wy) + bottom * wy > 0) mask[y * w + x] = 1;
    }
  }
  return mask;
}

/**
 * Map a 256×256 low-res mask logit (defined linearly over the whole source
 * image, the EfficientViT-SAM convention) back to the original image size.
 */
function buildStretchedMask(logits: Float32Array, offset: number, current: CachedEmbedding): Uint8Array {
  const { w, h } = current;
  const mask = new Uint8Array(w * h);
  const xScale = MASK_SIZE / w;
  const yScale = MASK_SIZE / h;

  for (let y = 0; y < h; y += 1) {
    let fy = (y + 0.5) * yScale - 0.5;
    fy = Math.max(0, Math.min(MASK_SIZE - 1, fy));
    const y0 = Math.floor(fy);
    const y1 = Math.min(MASK_SIZE - 1, y0 + 1);
    const wy = fy - y0;
    const row0 = y0 * MASK_SIZE;
    const row1 = y1 * MASK_SIZE;

    for (let x = 0; x < w; x += 1) {
      let fx = (x + 0.5) * xScale - 0.5;
      fx = Math.max(0, Math.min(MASK_SIZE - 1, fx));
      const x0 = Math.floor(fx);
      const x1 = Math.min(MASK_SIZE - 1, x0 + 1);
      const wx = fx - x0;

      const top = logits[offset + row0 + x0] * (1 - wx) + logits[offset + row0 + x1] * wx;
      const bottom = logits[offset + row1 + x0] * (1 - wx) + logits[offset + row1 + x1] * wx;
      if (top * (1 - wy) + bottom * wy > 0) mask[y * w + x] = 1;
    }
  }
  return mask;
}

async function handleDecode(message: DecodeMessage) {
  if (!decoderSession) throw new Error('decoder not initialized');
  if (!cache || cache.key !== message.key) throw new Error('stale-encode');

  const points = new Float32Array(message.points);
  const labels = new Float32Array(message.labels);
  const count = message.pointCount;
  const w = message.w;
  const h = message.h;
  if (!zeroMaskInput) zeroMaskInput = new Float32Array(MASK_SIZE * MASK_SIZE);

  const scaledCoords = (scale: number): Float32Array => {
    const coords = new Float32Array(count * 2);
    for (let i = 0; i < count; i += 1) {
      coords[i * 2] = points[i * 2] * scale;
      coords[i * 2 + 1] = points[i * 2 + 1] * scale;
    }
    return coords;
  };

  const embedShape = [1, EMBED_CHANNELS, EMBED_SIZE, EMBED_SIZE];
  const started = performance.now();
  let mask: Uint8Array;

  if (cache.kind === 'mobilesam') {
    const coords = new Float32Array(count * 2);
    for (let i = 0; i < count; i += 1) {
      coords[i * 2] = points[i * 2] * cache.scaleX;
      coords[i * 2 + 1] = points[i * 2 + 1] * cache.scaleY;
    }
    const results = await decoderSession.run({
      image_embeddings: new ort.Tensor('float32', cache.primary, embedShape),
      point_coords: new ort.Tensor('float32', coords, [1, count, 2]),
      point_labels: new ort.Tensor('float32', labels, [1, count]),
      mask_input: new ort.Tensor('float32', zeroMaskInput, [1, 1, MASK_SIZE, MASK_SIZE]),
      has_mask_input: new ort.Tensor('float32', new Float32Array([0]), [1]),
      orig_im_size: new ort.Tensor('float32', new Float32Array([h, w]), [2]),
    });
    const masks = asFloat32(results.masks);
    const ious = asFloat32(results.iou_predictions);
    const best = pickBest(ious);
    const offset = best * w * h;
    mask = new Uint8Array(w * h);
    for (let i = 0; i < w * h; i += 1) {
      if (masks[offset + i] > 0) mask[i] = 1;
    }
  } else if (cache.kind === 'edgesam') {
    const coords = scaledCoords(cache.scale);
    const results = await decoderSession.run({
      image_embeddings: new ort.Tensor('float32', cache.primary, embedShape),
      point_coords: new ort.Tensor('float32', coords, [1, count, 2]),
      point_labels: new ort.Tensor('float32', labels, [1, count]),
    });
    const scores = asFloat32(results.scores);
    const masks = asFloat32(results.masks);
    const best = pickBest(scores);
    mask = buildPaddedMask(masks, best * MASK_SIZE * MASK_SIZE, cache);
  } else if (cache.kind === 'slimsam') {
    const coords = scaledCoords(cache.scale);
    const intLabels = new BigInt64Array(count);
    for (let i = 0; i < count; i += 1) intLabels[i] = labels[i] > 0 ? 1n : 0n;
    const results = await decoderSession.run({
      image_embeddings: new ort.Tensor('float32', cache.primary, embedShape),
      image_positional_embeddings: new ort.Tensor('float32', cache.positional!, embedShape),
      input_points: new ort.Tensor('float32', coords, [1, 1, count, 2]),
      input_labels: new ort.Tensor('int64', intLabels, [1, 1, count]),
    });
    const scores = asFloat32(results.iou_scores);
    const masks = asFloat32(results.pred_masks);
    const best = pickBest(scores);
    mask = buildPaddedMask(masks, best * MASK_SIZE * MASK_SIZE, cache);
  } else if (cache.kind === 'efficientsam') {
    const coords = new Float32Array(count * 2);
    for (let i = 0; i < count; i += 1) {
      coords[i * 2] = points[i * 2];
      coords[i * 2 + 1] = points[i * 2 + 1];
    }
    const intLabels = new BigInt64Array(2);
    intLabels[0] = BigInt(h);
    intLabels[1] = BigInt(w);
    const results = await decoderSession.run({
      image_embeddings: new ort.Tensor('float32', cache.primary, embedShape),
      batched_point_coords: new ort.Tensor('float32', coords, [1, 1, count, 2]),
      batched_point_labels: new ort.Tensor('float32', labels, [1, 1, count]),
      orig_im_size: new ort.Tensor('int64', intLabels, [2]),
    });
    const scores = asFloat32(results.iou_predictions);
    const masks = asFloat32(results.output_masks);
    const best = pickBest(scores);
    const offset = best * w * h;
    mask = new Uint8Array(w * h);
    for (let i = 0; i < w * h; i += 1) {
      if (masks[offset + i] > 0) mask[i] = 1;
    }
  } else if (cache.kind === 'repvit') {
    const coords = scaledCoords(cache.scale);
    const results = await decoderSession.run({
      image_embeddings: new ort.Tensor('float32', cache.primary, embedShape),
      point_coords: new ort.Tensor('float32', coords, [1, count, 2]),
      point_labels: new ort.Tensor('float32', labels, [1, count]),
      mask_input: new ort.Tensor('float32', zeroMaskInput, [1, 1, MASK_SIZE, MASK_SIZE]),
      has_mask_input: new ort.Tensor('float32', new Float32Array([0]), [1]),
      orig_im_size: new ort.Tensor('float32', new Float32Array([h, w]), [2]),
    });
    const masks = asFloat32(results.masks);
    const ious = asFloat32(results.iou_predictions);
    const best = pickBest(ious);
    const offset = best * w * h;
    mask = new Uint8Array(w * h);
    for (let i = 0; i < w * h; i += 1) {
      if (masks[offset + i] > 0) mask[i] = 1;
    }
  } else if (cache.kind === 'efficientvit') {
    const coords = scaledCoords(cache.scale);
    const results = await decoderSession.run({
      image_embeddings: new ort.Tensor('float32', cache.primary, embedShape),
      point_coords: new ort.Tensor('float32', coords, [1, count, 2]),
      point_labels: new ort.Tensor('float32', labels, [1, count]),
    });
    const masks = asFloat32(results.masks);
    const ious = asFloat32(results.iou_predictions);
    const best = pickBest(ious);
    mask = buildStretchedMask(masks, best * MASK_SIZE * MASK_SIZE, cache);
  } else {
    const coords = scaledCoords(cache.scale);
    const results = await decoderSession.run({
      image_embeddings: new ort.Tensor('float32', cache.primary, embedShape),
      high_res_feats_0: new ort.Tensor('float32', cache.high0!, [1, 32, 256, 256]),
      high_res_feats_1: new ort.Tensor('float32', cache.high1!, [1, 64, 128, 128]),
      input_points: new ort.Tensor('float32', coords, [1, count, 2]),
      input_labels: new ort.Tensor('float32', labels, [1, count]),
      input_masks: new ort.Tensor('float32', zeroMaskInput, [1, 1, MASK_SIZE, MASK_SIZE]),
      has_input_masks: new ort.Tensor('float32', new Float32Array([0]), [1]),
    });
    const scores = asFloat32(results.iou_scores);
    const masks = asFloat32(results.pred_masks);
    const best = pickBest(scores);
    mask = buildPaddedMask(masks, best * MASK_SIZE * MASK_SIZE, cache);
  }

  self.postMessage(
    {
      type: 'result',
      id: message.id,
      phase: 'decode',
      ms: performance.now() - started,
      mask,
    },
    [mask.buffer],
  );
}

async function handleInit(message: InitMessage) {
  configureEnv(message.wasmPaths, message.threads);
  cache = null;
  modelKind = message.kind;

  const encoder = await createSession(message.encoder, message.gpu);
  encoderSession = encoder.session;
  const decoder = await createSession(message.decoder, message.gpu);
  decoderSession = decoder.session;

  self.postMessage({
    type: 'ready',
    provider: encoder.provider,
    decoderProvider: decoder.provider,
    kind: message.kind,
  });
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
