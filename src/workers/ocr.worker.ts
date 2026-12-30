/// <reference lib="webworker" />
/**
 * OCR worker (text selection mode).
 *
 * - Detector: PP-OCR mobile DBNet export. The probability map is binarized,
 *   split into connected components and expanded with the DB unclip offset to
 *   axis-aligned boxes; every component yields one box at the original image
 *   resolution. The whole box rectangle is used as the mask region.
 * - Recognizer: PP-OCR mobile export with a CTC head over the character
 *   vocabulary supplied at init (index 0 = blank, 1..N = dictionary lines,
 *   N+1 = space).
 */
// Use the default build (jsep WASM runtime): unlike the `/webgpu` entry it
// supports both WebGPU and WASM sessions.
import * as ort from 'onnxruntime-web';

interface InitMessage {
  type: 'init';
  det: ArrayBuffer;
  dict: string;
  wasmPaths: string;
  gpu: boolean;
  threads: number;
}

interface InitRecMessage {
  type: 'init-rec';
  id: number;
  rec: ArrayBuffer;
}

interface DetectMessage {
  type: 'detect';
  id: number;
  key: string;
  rgba: ArrayBuffer;
  w: number;
  h: number;
}

interface RecBoxRef {
  id: number;
  x: number;
  y: number;
  w: number;
  h: number;
}

interface RecognizeMessage {
  type: 'recognize';
  id: number;
  key: string;
  boxes: RecBoxRef[];
}

type WorkerRequest = InitMessage | InitRecMessage | DetectMessage | RecognizeMessage;

/** DBNet inference edge: cap the longest side, then round to /32. */
const DET_MAX_SIDE = 960;
const DET_STRIDE = 32;
/** Probability threshold for the binary map and the final mean-score filter. */
const DET_THRESH = 0.3;
const BOX_THRESH = 0.5;
/** Components smaller than this many pixels (at detector scale) are noise. */
const MIN_COMPONENT_AREA = 3;
/** DB unclip ratio; larger values grow boxes to cover anti-aliased edges. */
const UNCLIP_RATIO = 1.8;
/** Safety cap on detected boxes per image. */
const MAX_BOXES = 400;

/** Recognizer input: fixed height, width derived per box from the aspect. */
const REC_HEIGHT = 48;
const REC_MAX_WIDTH = 640;
const REC_MIN_WIDTH = 16;
/** Recognizer normalization: (v / 255 - 0.5) / 0.5, BGR channel order. */
const REC_SCALE = 2 / 255;
const REC_OFFSET = -1;
/** ImageNet statistics applied to the BGR detector input in [0, 1]. */
const DET_MEAN = [0.485, 0.456, 0.406];
const DET_STD = [0.229, 0.224, 0.225];

let detSession: ort.InferenceSession | null = null;
let recSession: ort.InferenceSession | null = null;
let dict: string[] = [];
let wantGpu = false;
let imageCache: { key: string; rgba: Uint8ClampedArray<ArrayBuffer>; w: number; h: number } | null = null;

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
      console.warn('[ocr.worker] webgpu init failed, falling back to wasm', error);
    }
  }
  const session = await ort.InferenceSession.create(model, {
    executionProviders: ['wasm'],
  });
  return { session, provider: 'wasm' };
}

function asFloat32(tensor: ort.Tensor): Float32Array {
  return tensor.data as Float32Array;
}

function roundToStride(value: number): number {
  return Math.max(DET_STRIDE, Math.round(value / DET_STRIDE) * DET_STRIDE);
}

/**
 * Bilinear-stretch the RGBA image into the detSize canvas and normalize into
 * a CHW float32 tensor in BGR channel order with ImageNet statistics.
 */
function preprocessDet(rgba: Uint8ClampedArray, w: number, h: number, dw: number, dh: number): Float32Array {
  const tensor = new Float32Array(3 * dw * dh);
  const xRatio = dw > 1 && w > 1 ? (w - 1) / (dw - 1) : 0;
  const yRatio = dh > 1 && h > 1 ? (h - 1) / (dh - 1) : 0;

  for (let ty = 0; ty < dh; ty += 1) {
    const sy = ty * yRatio;
    const y0 = Math.min(h - 1, Math.floor(sy));
    const y1 = Math.min(h - 1, y0 + 1);
    const wy = sy - y0;
    const row0 = y0 * w;
    const row1 = y1 * w;

    for (let tx = 0; tx < dw; tx += 1) {
      const sx = tx * xRatio;
      const x0 = Math.min(w - 1, Math.floor(sx));
      const x1 = Math.min(w - 1, x0 + 1);
      const wx = sx - x0;

      const p00 = (row0 + x0) * 4;
      const p01 = (row0 + x1) * 4;
      const p10 = (row1 + x0) * 4;
      const p11 = (row1 + x1) * 4;

      const offset = ty * dw + tx;
      // Channel 0 = blue, 1 = green, 2 = red (PP-OCR det expects BGR).
      for (let c = 0; c < 3; c += 1) {
        const channel = 2 - c;
        const top = rgba[p00 + channel] + (rgba[p01 + channel] - rgba[p00 + channel]) * wx;
        const bottom = rgba[p10 + channel] + (rgba[p11 + channel] - rgba[p10 + channel]) * wx;
        const value = top + (bottom - top) * wy;
        tensor[c * dw * dh + offset] = (value / 255 - DET_MEAN[c]) / DET_STD[c];
      }
    }
  }

  return tensor;
}

interface Component {
  pixels: number[];
  minX: number;
  minY: number;
  maxX: number;
  maxY: number;
  probSum: number;
  perimeter: number;
}

/** Flood-fill the binary map into 4-connected components. */
function findComponents(binary: Uint8Array, prob: Float32Array, w: number, h: number): Component[] {
  const visited = new Uint8Array(binary.length);
  const stack = new Int32Array(binary.length);
  const components: Component[] = [];

  for (let start = 0; start < binary.length; start += 1) {
    if (!binary[start] || visited[start]) continue;
    let top = 0;
    stack[top] = start;
    top += 1;
    visited[start] = 1;
    const component: Component = {
      pixels: [],
      minX: w,
      minY: h,
      maxX: -1,
      maxY: -1,
      probSum: 0,
      perimeter: 0,
    };

    while (top > 0) {
      top -= 1;
      const index = stack[top];
      const x = index % w;
      const y = (index - x) / w;
      component.pixels.push(index);
      component.probSum += prob[index];
      if (x < component.minX) component.minX = x;
      if (x > component.maxX) component.maxX = x;
      if (y < component.minY) component.minY = y;
      if (y > component.maxY) component.maxY = y;

      let onBoundary = false;
      if (x === 0 || !binary[index - 1]) onBoundary = true;
      else if (!visited[index - 1]) {
        visited[index - 1] = 1;
        stack[top] = index - 1;
        top += 1;
      }
      if (x === w - 1 || !binary[index + 1]) onBoundary = true;
      else if (!visited[index + 1]) {
        visited[index + 1] = 1;
        stack[top] = index + 1;
        top += 1;
      }
      if (y === 0 || !binary[index - w]) onBoundary = true;
      else if (!visited[index - w]) {
        visited[index - w] = 1;
        stack[top] = index - w;
        top += 1;
      }
      if (y === h - 1 || !binary[index + w]) onBoundary = true;
      else if (!visited[index + w]) {
        visited[index + w] = 1;
        stack[top] = index + w;
        top += 1;
      }
      if (onBoundary) component.perimeter += 1;
    }

    components.push(component);
  }

  return components;
}

async function handleDetect(message: DetectMessage) {
  if (!detSession) throw new Error('detector not initialized');
  const rgba = new Uint8ClampedArray(message.rgba);
  const w = message.w;
  const h = message.h;
  imageCache = { key: message.key, rgba, w, h };

  // Resize so the longest side fits DET_MAX_SIDE, rounded to the /32 stride.
  const ratio = Math.min(1, DET_MAX_SIDE / Math.max(w, h));
  const dw = roundToStride(w * ratio);
  const dh = roundToStride(h * ratio);
  const scaleX = w / dw;
  const scaleY = h / dh;

  const started = performance.now();
  const tensor = preprocessDet(rgba, w, h, dw, dh);
  const inputName = detSession.inputNames[0];
  const results = await detSession.run({
    [inputName]: new ort.Tensor('float32', tensor, [1, 3, dh, dw]),
  });
  const prob = asFloat32(Object.values(results)[0]);

  // Binarize and split into text components.
  const binary = new Uint8Array(dw * dh);
  for (let i = 0; i < binary.length; i += 1) {
    if (prob[i] > DET_THRESH) binary[i] = 1;
  }
  const components = findComponents(binary, prob, dw, dh);

  interface OutBox {
    x: number;
    y: number;
    w: number;
    h: number;
    score: number;
  }
  const boxes: OutBox[] = [];

  for (const component of components) {
    const area = component.pixels.length;
    if (area < MIN_COMPONENT_AREA) continue;
    const score = component.probSum / area;
    if (score < BOX_THRESH) continue;

    // DB unclip: expand the box by area * ratio / perimeter (detector scale).
    const offset = component.perimeter > 0 ? (area * UNCLIP_RATIO) / component.perimeter : 1;
    const bx0 = Math.max(0, Math.floor(component.minX - offset));
    const bx1 = Math.min(dw - 1, Math.ceil(component.maxX + offset));
    const by0 = Math.max(0, Math.floor(component.minY - offset));
    const by1 = Math.min(dh - 1, Math.ceil(component.maxY + offset));
    if (bx1 < bx0 || by1 < by0) continue;

    // Map the expanded detector-scale rect back to image resolution.
    const x0 = Math.max(0, Math.floor(bx0 * scaleX));
    const y0 = Math.max(0, Math.floor(by0 * scaleY));
    const x1 = Math.min(w, Math.ceil((bx1 + 1) * scaleX));
    const y1 = Math.min(h, Math.ceil((by1 + 1) * scaleY));
    const bw = x1 - x0;
    const bh = y1 - y0;
    if (bw < 2 || bh < 2) continue;

    boxes.push({ x: x0, y: y0, w: bw, h: bh, score });
    if (boxes.length >= MAX_BOXES) break;
  }

  // Stable top-to-bottom, left-to-right order.
  boxes.sort((a, b) => (a.y === b.y ? a.x - b.x : a.y - b.y));

  self.postMessage({
    type: 'result',
    id: message.id,
    phase: 'detect',
    ms: performance.now() - started,
    boxes,
  });
}

/**
 * Crop the cached image into a height-48 strip and normalize into a CHW
 * float32 tensor in BGR channel order.
 */
function preprocessRec(box: RecBoxRef, source: OffscreenCanvas): Float32Array | null {
  const bw = Math.max(1, Math.min(source.width, box.w));
  const bh = Math.max(1, Math.min(source.height, box.h));
  let targetW = Math.round((REC_HEIGHT * bw) / bh);
  targetW = Math.max(REC_MIN_WIDTH, Math.min(REC_MAX_WIDTH, targetW));
  targetW = Math.max(8, Math.round(targetW / 8) * 8);

  const canvas = new OffscreenCanvas(targetW, REC_HEIGHT);
  const ctx = canvas.getContext('2d', { willReadFrequently: true });
  if (!ctx) return null;
  ctx.imageSmoothingEnabled = true;
  ctx.drawImage(source, box.x, box.y, bw, bh, 0, 0, targetW, REC_HEIGHT);
  const data = ctx.getImageData(0, 0, targetW, REC_HEIGHT).data;

  const tensor = new Float32Array(3 * REC_HEIGHT * targetW);
  const plane = REC_HEIGHT * targetW;
  for (let i = 0; i < plane; i += 1) {
    // Channel 0 = blue, 1 = green, 2 = red (PP-OCR rec expects BGR).
    tensor[i] = (data[i * 4 + 2] / 255) * REC_SCALE + REC_OFFSET;
    tensor[plane + i] = (data[i * 4 + 1] / 255) * REC_SCALE + REC_OFFSET;
    tensor[2 * plane + i] = (data[i * 4] / 255) * REC_SCALE + REC_OFFSET;
  }
  return tensor;
}

/** Greedy CTC decode: collapse repeats, drop blanks, map through the dict. */
function ctcDecode(data: Float32Array, steps: number, classes: number): string {
  let out = '';
  let last = -1;
  for (let t = 0; t < steps; t += 1) {
    const base = t * classes;
    let best = 0;
    let bestValue = -Infinity;
    for (let c = 0; c < classes; c += 1) {
      const value = data[base + c];
      if (value > bestValue) {
        bestValue = value;
        best = c;
      }
    }
    if (best !== 0 && best !== last) {
      out += best === classes - 1 ? ' ' : (dict[best - 1] ?? '');
    }
    last = best;
  }
  return out;
}

async function handleRecognize(message: RecognizeMessage) {
  if (!recSession) throw new Error('recognizer not initialized');
  if (!imageCache || imageCache.key !== message.key) throw new Error('stale-image');

  const started = performance.now();
  const { rgba, w, h } = imageCache;
  const source = new OffscreenCanvas(w, h);
  const sourceCtx = source.getContext('2d', { willReadFrequently: true });
  if (!sourceCtx) throw new Error('canvas unavailable');
  sourceCtx.putImageData(new ImageData(rgba, w, h), 0, 0);

  const inputName = recSession.inputNames[0];
  const texts: string[] = [];
  for (const box of message.boxes) {
    const tensor = preprocessRec(box, source);
    if (!tensor) {
      texts.push('');
      continue;
    }
    const width = tensor.length / (3 * REC_HEIGHT);
    const results = await recSession.run({
      [inputName]: new ort.Tensor('float32', tensor, [1, 3, REC_HEIGHT, width]),
    });
    const output = Object.values(results)[0];
    // Both PP-OCRv4 and v5 export [batch, steps, classes]; derive steps from
    // the flattened data so 2D exports also keep working.
    const classes = output.dims[output.dims.length - 1] as number;
    const data = asFloat32(output);
    const steps = Math.floor(data.length / classes);
    texts.push(ctcDecode(data, steps, classes));
  }

  self.postMessage({
    type: 'result',
    id: message.id,
    phase: 'recognize',
    ms: performance.now() - started,
    texts,
  });
}

async function handleInit(message: InitMessage) {
  configureEnv(message.wasmPaths, message.threads);
  imageCache = null;
  // Keep dictionary characters intact (including whitespace glyphs such as
  // U+3000); only strip CR line endings and trailing blank lines.
  dict = message.dict.split('\n').map((line) => line.replace(/\r$/, ''));
  while (dict.length > 0 && dict[dict.length - 1] === '') dict.pop();
  wantGpu = message.gpu;

  const det = await createSession(message.det, message.gpu);
  detSession = det.session;
  self.postMessage({ type: 'ready', provider: det.provider });
}

async function handleInitRec(message: InitRecMessage) {
  const rec = await createSession(message.rec, wantGpu);
  recSession = rec.session;
  console.debug(`[ocr.worker] recognizer ready provider=${rec.provider}`);
  self.postMessage({ type: 'result', id: message.id, phase: 'rec-init' });
}

self.onmessage = async (event: MessageEvent<WorkerRequest>) => {
  const message = event.data;
  try {
    if (message.type === 'init') {
      await handleInit(message);
      return;
    }
    if (message.type === 'init-rec') {
      await handleInitRec(message);
      return;
    }
    if (message.type === 'detect') {
      await handleDetect(message);
      return;
    }
    if (message.type === 'recognize') {
      await handleRecognize(message);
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
