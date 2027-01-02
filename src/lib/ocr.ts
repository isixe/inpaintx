/**
 * OCR text detection + recognition for the text selection mode.
 *
 * Mirrors `SamDetector`: PP-OCR mobile models run inside a dedicated worker
 * (onnxruntime-web WASM/WebGPU). Buffers load through the shared model cache
 * (`loadModelBuffer`), so downloads persist in IndexedDB and are only fetched
 * once. The detector and its character dictionary load together; the
 * recognizer is optional and initializes lazily for text matching.
 */
import { ORT_ASSET_BASE, OCR_MODELS, type OcrModelDescriptor } from './config';
import { loadModelBuffer } from './model';
import { detectThreads } from './inpainter';
import { gpuAcceleration } from './acceleration';
import { ensureOrtServiceWorker } from './ort-sw';

/** One detected text region at the original image resolution. */
export interface OcrBox {
  x: number;
  y: number;
  w: number;
  h: number;
  /** Mean detector confidence of the text component, 0..1. */
  score: number;
}

export interface OcrStatus {
  state: 'downloading' | 'initializing' | 'ready';
  loaded?: number;
  total?: number;
  /** True when all reported bytes came from the IndexedDB cache, not the network. */
  cached?: boolean;
}

interface PendingRequest {
  resolve: (payload: { boxes?: OcrBox[]; texts?: string[] }) => void;
  reject: (error: Error) => void;
}

interface WorkerMessage {
  type: 'ready' | 'result' | 'error';
  id?: number;
  boxes?: OcrBox[];
  texts?: string[];
  message?: string;
  ms?: number;
  phase?: string;
  provider?: string;
}

export class OcrDetector {
  private worker: Worker | null = null;

  private pending = new Map<number, PendingRequest>();

  private initPromise: Promise<void> | null = null;

  private recInitPromise: Promise<void> | null = null;

  private initWaiter: { resolve: () => void; reject: (error: Error) => void } | null = null;

  private statusListeners = new Set<(status: OcrStatus) => void>();

  private lastStatus: OcrStatus | null = null;

  private abortController: AbortController | null = null;

  private nextId = 1;

  private coreReady = false;

  private recReady = false;

  private readonly model: OcrModelDescriptor;

  constructor(model: OcrModelDescriptor = OCR_MODELS[0]) {
    this.model = model;
  }

  get isReady(): boolean {
    return this.coreReady;
  }

  get isRecognizerReady(): boolean {
    return this.recReady;
  }

  /**
   * Load the detector + dictionary (both needed for `detect`). Idempotent;
   * concurrent callers share one run and can each observe aggregate download
   * and initialization progress. A failed run clears the state so a later
   * call can retry.
   */
  async ensureModels(onStatus?: (status: OcrStatus) => void): Promise<void> {
    if (this.coreReady) {
      onStatus?.({ state: 'ready' });
      return;
    }
    if (onStatus) {
      this.statusListeners.add(onStatus);
      if (this.lastStatus) onStatus(this.lastStatus);
    }
    if (!this.initPromise) {
      const promise: Promise<void> = this.doInit().finally(() => {
        if (this.initPromise === promise) this.initPromise = null;
      });
      this.initPromise = promise;
    }
    try {
      await this.initPromise;
    } finally {
      if (onStatus) this.statusListeners.delete(onStatus);
    }
  }

  /** Load the recognizer (needed for `recognize`); implies `ensureModels`. */
  async ensureRecognizer(onStatus?: (status: OcrStatus) => void): Promise<void> {
    if (this.recReady) {
      onStatus?.({ state: 'ready' });
      return;
    }
    if (onStatus) {
      this.statusListeners.add(onStatus);
      if (this.lastStatus) onStatus(this.lastStatus);
    }
    await this.ensureModels();
    if (!this.recInitPromise) {
      const promise: Promise<void> = this.doRecInit().finally(() => {
        if (this.recInitPromise === promise) this.recInitPromise = null;
      });
      this.recInitPromise = promise;
    }
    try {
      await this.recInitPromise;
    } finally {
      if (onStatus) this.statusListeners.delete(onStatus);
    }
  }

  /** Detect text boxes at the image's original resolution; `rgba` is transferred. */
  async detect(key: string, rgba: Uint8ClampedArray, w: number, h: number): Promise<OcrBox[]> {
    const worker = this.requireWorker();
    const id = this.nextId;
    this.nextId += 1;
    const result = await new Promise<{ boxes?: OcrBox[]; texts?: string[] }>((resolve, reject) => {
      this.pending.set(id, { resolve, reject });
      worker.postMessage({ type: 'detect', id, key, rgba: rgba.buffer, w, h }, [rgba.buffer]);
    });
    return result.boxes ?? [];
  }

  /**
   * Recognize text for the given boxes. Reuses the image cached by the last
   * `detect` call with the same key; boxes carry their own ids.
   */
  async recognize(
    key: string,
    boxes: Array<{ id: number; x: number; y: number; w: number; h: number }>,
  ): Promise<string[]> {
    const worker = this.requireWorker();
    const id = this.nextId;
    this.nextId += 1;
    const result = await new Promise<{ boxes?: OcrBox[]; texts?: string[] }>((resolve, reject) => {
      this.pending.set(id, { resolve, reject });
      worker.postMessage({ type: 'recognize', id, key, boxes });
    });
    return result.texts ?? [];
  }

  dispose(): void {
    const error = new Error('ocr detector disposed');
    this.abortController?.abort();
    this.abortController = null;
    this.worker?.terminate();
    this.worker = null;
    this.coreReady = false;
    this.recReady = false;
    this.initPromise = null;
    this.recInitPromise = null;
    this.initWaiter?.reject(error);
    this.initWaiter = null;
    this.statusListeners.clear();
    this.lastStatus = null;
    this.failAll(error);
  }

  private requireWorker(): Worker {
    if (!this.worker) throw new Error('ocr detector not initialized');
    return this.worker;
  }

  private emitStatus(status: OcrStatus): void {
    this.lastStatus = status;
    for (const listener of [...this.statusListeners]) {
      try {
        listener(status);
      } catch (error) {
        console.error('[ocr] status listener failed', error);
      }
    }
  }

  private handleMessage = (event: MessageEvent<WorkerMessage>) => {
    const message = event.data;
    if (message.type === 'ready') {
      this.coreReady = true;
      console.debug(`[ocr] ready det=${message.provider ?? 'unknown'}`);
      this.initWaiter?.resolve();
      this.initWaiter = null;
      return;
    }
    if (message.type === 'result') {
      if (message.id === undefined) return;
      if (message.phase) {
        console.debug(`[ocr] ${message.phase} ms=${message.ms?.toFixed(1) ?? '?'}`);
      }
      const pending = this.pending.get(message.id);
      this.pending.delete(message.id);
      pending?.resolve({ boxes: message.boxes, texts: message.texts });
      return;
    }
    if (message.type === 'error') {
      const error = new Error(message.message ?? 'ocr worker error');
      if (message.id === undefined) {
        this.initWaiter?.reject(error);
        this.initWaiter = null;
        return;
      }
      const pending = this.pending.get(message.id);
      this.pending.delete(message.id);
      pending?.reject(error);
    }
  };

  private handleWorkerError = (event: ErrorEvent) => {
    const error = new Error(event.message || 'ocr worker crashed');
    this.initWaiter?.reject(error);
    this.initWaiter = null;
    this.failAll(error);
  };

  private async doInit(): Promise<void> {
    const controller = typeof AbortController !== 'undefined' ? new AbortController() : null;
    this.abortController = controller;
    const signal = controller?.signal;
    const detTotal = this.model.detector.expectedBytes;
    const dictTotal = this.model.dictionary.expectedBytes;
    const total = detTotal + dictTotal;
    let detLoaded = 0;
    let dictLoaded = 0;
    let detCached = false;
    let dictCached = false;
    let detDownloading = false;
    let dictDownloading = false;

    const reportProgress = (state?: 'downloading' | 'initializing') => {
      const downloading = detDownloading || dictDownloading;
      if (!state) {
        // Cache hits report their full size synchronously through onProgress.
        // Wait until both assets are cached (or a real download starts) before
        // emitting progress, so a cached start never flashes "downloading".
        if (!downloading && !(detCached && dictCached)) return;
        state = downloading ? 'downloading' : 'initializing';
      }
      const loaded = Math.min(detLoaded, detTotal) + Math.min(dictLoaded, dictTotal);
      this.emitStatus({
        state,
        loaded: state === 'initializing' ? total : loaded,
        total,
        cached: detCached && dictCached,
      });
    };

    try {
      const [detResult, dictResult] = await Promise.all([
        loadModelBuffer({
          model: this.model.detector,
          signal,
          onProgress: (loaded, _total, cached) => {
            detLoaded = loaded;
            if (cached) {
              detCached = true;
            } else {
              detCached = false;
              detDownloading = true;
            }
            reportProgress();
          },
        }),
        loadModelBuffer({
          model: this.model.dictionary,
          signal,
          onProgress: (loaded, _total, cached) => {
            dictLoaded = loaded;
            if (cached) {
              dictCached = true;
            } else {
              dictCached = false;
              dictDownloading = true;
            }
            reportProgress();
          },
        }),
      ]);

      if (signal?.aborted) {
        throw new Error('ocr detector disposed');
      }

      reportProgress('initializing');

      const worker = new Worker(new URL('../workers/ocr.worker.ts', import.meta.url), {
        type: 'module',
      });
      this.worker = worker;
      worker.onmessage = this.handleMessage;
      worker.onerror = this.handleWorkerError;

      const run = new Promise<void>((resolve, reject) => {
        this.initWaiter = { resolve, reject };
      });

      // Buffers are copied so a retry after a failure can reuse the cached
      // copies held by loadModelBuffer's caller.
      await ensureOrtServiceWorker();
      worker.postMessage({
        type: 'init',
        det: detResult.buffer.slice(0),
        dict: new TextDecoder().decode(dictResult.buffer),
        wasmPaths: new URL(ORT_ASSET_BASE, location.origin).href,
        gpu: gpuAcceleration.value,
        threads: detectThreads(),
      });

      await run;
      this.emitStatus({ state: 'ready', loaded: total, total, cached: detCached && dictCached });
    } finally {
      if (this.abortController === controller) this.abortController = null;
    }
  }

  private async doRecInit(): Promise<void> {
    const total = this.model.recognizer.expectedBytes;
    let recCached = false;
    const recResult = await loadModelBuffer({
      model: this.model.recognizer,
      onProgress: (loaded, _loadedTotal, cached) => {
        recCached = cached === true;
        this.emitStatus(
          recCached
            ? { state: 'initializing', loaded: total, total, cached: true }
            : { state: 'downloading', loaded, total, cached: false },
        );
      },
    });
    if (this.abortController?.signal.aborted) {
      throw new Error('ocr detector disposed');
    }
    this.emitStatus({ state: 'initializing', loaded: total, total, cached: recCached });
    const id = this.nextId;
    this.nextId += 1;
    await new Promise<void>((resolve, reject) => {
      this.pending.set(id, { resolve: () => resolve(), reject });
      this.requireWorker().postMessage({ type: 'init-rec', id, rec: recResult.buffer.slice(0) });
    });
    this.recReady = true;
    this.emitStatus({ state: 'ready', loaded: total, total, cached: recCached });
  }

  private failAll(error: Error): void {
    for (const [, pending] of this.pending) {
      pending.reject(error);
    }
    this.pending.clear();
    this.coreReady = false;
    this.recReady = false;
  }
}
