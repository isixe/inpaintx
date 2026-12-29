export type ToolMode = 'brush' | 'rect' | 'erase' | 'pan';

/**
 * Canvas interaction mode: manual mask painting, region recognition
 * (auto-detected regions used to enhance the existing mask) or text
 * selection (OCR-detected text boxes used to build the mask).
 */
export type EditMode = 'paint' | 'region' | 'text';

/**
 * One OCR-detected text instance. `x/y/w/h` is the box at the image's original
 * resolution (already includes the unclip expansion); `mask` is the binary
 * full-box mask (all 1 = whole box) relative to the box origin. When the user
 * drags the box, `x/y` shift while `mask` stays relative to `x/y`.
 */
export interface TextBox {
  id: number;
  x: number;
  y: number;
  w: number;
  h: number;
  /** Mean detector confidence of the text component, 0..1. */
  score: number;
  /** Recognized content; null until the recognizer has run. */
  text: string | null;
  /** True once `text` has been filled by the recognizer. */
  recognized: boolean;
  selected: boolean;
  /** Binary mask (w × h, all 1 = whole box) relative to the box origin. */
  mask: Uint8Array;
}

export type OutputFormat = 'image/png' | 'image/jpeg' | 'image/webp';

export interface ImageSource {
  bitmap: ImageBitmap;
  width: number;
  height: number;
  name: string;
  fileSize: number;
}

export interface Rect {
  x: number;
  y: number;
  w: number;
  h: number;
}

export interface LoadProgress {
  stage: 'model' | 'inference' | 'prepare';
  loaded: number;
  total: number;
  label?: string;
}

export interface InpaintOutcome {
  canvas: HTMLCanvasElement;
  roi: Rect;
  inferenceMs: number;
  original: ImageBitmap;
}

export interface ModelStatus {
  state: 'idle' | 'loading' | 'ready' | 'error';
  source: string | null;
  bytes: number;
  error: string | null;
  cached: boolean;
}
