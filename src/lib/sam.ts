/**
 * Click-based region detection for SAM-family models.
 *
 * Pairs an image encoder (run once per image) with a promptable mask decoder
 * (run per click) inside a dedicated worker. Model buffers are loaded through
 * the shared model cache (`loadModelBuffer`), so downloads persist in
 * IndexedDB and are only fetched once. The selected region model determines
 * the encoder/decoder files and the worker tensor protocol (`kind`).
 */
import { ORT_ASSET_BASE, REGION_MODELS, type RegionModelDescriptor } from './config';
import { loadModelBuffer } from './model';
import { detectThreads } from './inpainter';
import { gpuAcceleration } from './acceleration';
import { ensureOrtServiceWorker } from './ort-sw';

export interface SamPoint {
  x: number;
  y: number;
}

export interface SamStatus {
  state: 'downloading' | 'initializing' | 'ready';
  loaded?: number;
  total?: number;
  /** True when all reported bytes came from the IndexedDB cache, not the network. */
  cached?: boolean;
}

interface PendingRequest {
  resolve: (mask: Uint8Array | null) => void;
  reject: (error: Error) => void;
}

interface WorkerMessage {
  type: 'ready' | 'result' | 'error';
  id?: number;
  mask?: Uint8Array;
  message?: string;
  ms?: number;
  phase?: string;
  provider?: string;
  decoderProvider?: string;
  kind?: string;
}

export class SamDetector {
  private worker: Worker | null = null;

  private pending = new Map<number, PendingRequest>();

  private initPromise: Promise<void> | null = null;

  private initWaiter: { resolve: () => void; reject: (error: Error) => void } | null = null;

  private statusListeners = new Set<(status: SamStatus) => void>();

  private lastStatus: SamStatus | null = null;

  private abortController: AbortController | null = null;

  private nextId = 1;

  private ready = false;

  private readonly region: RegionModelDescriptor;

  constructor(region: RegionModelDescriptor = REGION_MODELS[0]) {
    this.region = region;
  }

  get isReady(): boolean {
    return this.ready;
  }

  /**
   * Load both model files (in parallel, cached in IndexedDB) and initialize
   * the worker sessions. Idempotent; concurrent callers share one run and can
   * each observe aggregate download/initialization progress. A failed run
   * clears the state so a later call can retry.
   */
  async ensureModels(onStatus?: (status: SamStatus) => void): Promise<void> {
    if (this.ready) {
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

  /** Encode the image once; later decode calls reuse the cached embedding. */
  async encode(key: string, rgba: Uint8ClampedArray, w: number, h: number): Promise<void> {
    const worker = this.requireWorker();
    const id = this.nextId;
    this.nextId += 1;
    await new Promise<Uint8Array | null>((resolve, reject) => {
      this.pending.set(id, { resolve, reject });
      worker.postMessage({ type: 'encode', id, key, rgba: rgba.buffer, w, h }, [rgba.buffer]);
    });
  }

  /** Decode a binary mask (1 = foreground) at the original image size. */
  async decode(key: string, points: SamPoint[], w: number, h: number): Promise<Uint8Array> {
    const worker = this.requireWorker();
    const id = this.nextId;
    this.nextId += 1;
    const coords = new Float32Array(points.length * 2);
    const labels = new Float32Array(points.length);
    for (let i = 0; i < points.length; i += 1) {
      coords[i * 2] = points[i].x;
      coords[i * 2 + 1] = points[i].y;
      labels[i] = 1;
    }
    const mask = await new Promise<Uint8Array | null>((resolve, reject) => {
      this.pending.set(id, { resolve, reject });
      worker.postMessage(
        {
          type: 'decode',
          id,
          key,
          points: coords.buffer,
          labels: labels.buffer,
          pointCount: points.length,
          w,
          h,
        },
        [coords.buffer, labels.buffer],
      );
    });
    if (!mask) throw new Error('mask missing from decoder response');
    return mask;
  }

  dispose(): void {
    const error = new Error('sam detector disposed');
    this.abortController?.abort();
    this.abortController = null;
    this.worker?.terminate();
    this.worker = null;
    this.ready = false;
    this.initPromise = null;
    this.initWaiter?.reject(error);
    this.initWaiter = null;
    this.statusListeners.clear();
    this.lastStatus = null;
    this.failAll(error);
  }

  private requireWorker(): Worker {
    if (!this.worker) throw new Error('sam detector not initialized');
    return this.worker;
  }

  private emitStatus(status: SamStatus): void {
    this.lastStatus = status;
    for (const listener of [...this.statusListeners]) {
      try {
        listener(status);
      } catch (error) {
        console.error('[sam] status listener failed', error);
      }
    }
  }

  private handleMessage = (event: MessageEvent<WorkerMessage>) => {
    const message = event.data;
    if (message.type === 'ready') {
      this.ready = true;
      console.debug(
        `[sam] ready kind=${message.kind ?? this.region.kind} encoder=${message.provider ?? 'unknown'} decoder=${message.decoderProvider ?? 'unknown'}`,
      );
      this.initWaiter?.resolve();
      this.initWaiter = null;
      return;
    }
    if (message.type === 'result') {
      if (message.id === undefined) return;
      if (message.phase) {
        console.debug(`[sam] ${message.phase} kind=${this.region.kind} ms=${message.ms?.toFixed(1) ?? '?'}`);
      }
      const pending = this.pending.get(message.id);
      this.pending.delete(message.id);
      pending?.resolve(message.mask ?? null);
      return;
    }
    if (message.type === 'error') {
      const error = new Error(message.message ?? 'sam worker error');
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
    const error = new Error(event.message || 'sam worker crashed');
    this.initWaiter?.reject(error);
    this.initWaiter = null;
    this.failAll(error);
  };

  private async doInit(): Promise<void> {
    const controller = typeof AbortController !== 'undefined' ? new AbortController() : null;
    this.abortController = controller;
    const signal = controller?.signal;
    const encoderTotal = this.region.encoder.expectedBytes;
    const decoderTotal = this.region.decoder.expectedBytes;
    const total = encoderTotal + decoderTotal;
    let encoderLoaded = 0;
    let decoderLoaded = 0;
    let encoderCached = false;
    let decoderCached = false;

    const reportProgress = (state: 'downloading' | 'initializing' = 'downloading') => {
      const loaded = Math.min(encoderLoaded, encoderTotal) + Math.min(decoderLoaded, decoderTotal);
      this.emitStatus({
        state,
        loaded: state === 'initializing' ? total : loaded,
        total,
        cached: encoderCached && decoderCached,
      });
    };

    try {
      const [encoderResult, decoderResult] = await Promise.all([
        loadModelBuffer({
          model: this.region.encoder,
          signal,
          onProgress: (loaded, _total, cached) => {
            encoderLoaded = loaded;
            encoderCached = Boolean(cached);
            reportProgress();
          },
        }),
        loadModelBuffer({
          model: this.region.decoder,
          signal,
          onProgress: (loaded, _total, cached) => {
            decoderLoaded = loaded;
            decoderCached = Boolean(cached);
            reportProgress();
          },
        }),
      ]);

      if (signal?.aborted) {
        throw new Error('sam detector disposed');
      }

      reportProgress('initializing');

      const worker = new Worker(new URL('../workers/sam.worker.ts', import.meta.url), {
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
        kind: this.region.kind,
        encoder: encoderResult.buffer.slice(0),
        decoder: decoderResult.buffer.slice(0),
        wasmPaths: new URL(ORT_ASSET_BASE, location.origin).href,
        gpu: gpuAcceleration.value,
        threads: detectThreads(),
      });

      await run;
      this.emitStatus({ state: 'ready', loaded: total, total, cached: encoderCached && decoderCached });
    } finally {
      if (this.abortController === controller) this.abortController = null;
    }
  }

  private failAll(error: Error): void {
    for (const [, pending] of this.pending) {
      pending.reject(error);
    }
    this.pending.clear();
    this.ready = false;
  }
}
