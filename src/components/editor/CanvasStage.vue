<script setup lang="ts">
import { computed, onBeforeUnmount, onMounted, ref, watch } from 'vue';
import { useEventListener, useResizeObserver } from '@vueuse/core';
import Slider from '@/components/ui/Slider.vue';
import { t } from '@/lib/i18n';
import { hasMaskContent } from '@/lib/mask';
import { DEFAULT_REGION_TOLERANCE, floodFillRegion } from '@/lib/region';
import type { EditMode, ToolMode } from '@/lib/types';

const MAX_HISTORY = 40;
const MIN_ZOOM = 0.02;
const MAX_ZOOM = 32;

const props = withDefaults(
  defineProps<{
    image: ImageBitmap | null;
    tool: ToolMode;
    brushSize: number;
    maskVisible: boolean;
    /** Interaction mode; 'region' detects image regions by click to enhance the mask. */
    mode?: EditMode;
    /** Color tolerance (Euclidean RGB distance) for region recognition. */
    regionTolerance?: number;
    busy?: boolean;
  }>(),
  { mode: 'paint', regionTolerance: DEFAULT_REGION_TOLERANCE },
);

const emit = defineEmits<{
  'mask-change': [value: boolean];
  'history-change': [value: { canUndo: boolean; canRedo: boolean }];
  'mask-branch': [];
  'view-change': [value: { zoom: number }];
  'update:brushSize': [value: number];
}>();

const containerRef = ref<HTMLDivElement | null>(null);
const canvasRef = ref<HTMLCanvasElement | null>(null);
const isPanning = ref(false);

let ctx: CanvasRenderingContext2D | null = null;
let maskCanvas: HTMLCanvasElement | null = null;
let maskCtx: CanvasRenderingContext2D | null = null;
let tintCanvas: HTMLCanvasElement | null = null;
let tintCtx: CanvasRenderingContext2D | null = null;

const zoom = ref(1);
const panX = ref(0);
const panY = ref(0);
const hasMask = ref(false);
const history = ref<Blob[]>([]);
const cursorIndex = ref(-1);
const brushMenu = ref<{ x: number; y: number } | null>(null);

let cursor: { x: number; y: number } | null = null;
let rafId = 0;

type Interaction = 'idle' | 'paint' | 'pan' | 'pinch' | 'region';
let interaction: Interaction = 'idle';
let activePointer: number | null = null;
let panStart = { x: 0, y: 0, panX: 0, panY: 0 };
const activePointers = new Map<number, { x: number; y: number }>();
let pinchStart = { dist: 1, midX: 0, midY: 0, zoom: 1, panX: 0, panY: 0 };
let lastPoint: { x: number; y: number } | null = null;
let rectStart: { x: number; y: number } | null = null;
let rectEnd: { x: number; y: number } | null = null;
let strokeDirty = false;
let restoreToken = 0;
let longPressTimer = 0;
let longPressPoint: { x: number; y: number } | null = null;
// Pending region-mode click: screen anchor for drag detection and the image
// point the recognition would run from.
let regionStart: { x: number; y: number } | null = null;
let regionPoint: { x: number; y: number } | null = null;
// Full-resolution pixel cache of the current image, built lazily on first click.
let regionSource: ImageData | null = null;
let regionSourceFor: ImageBitmap | null = null;

const wrapperClass = computed(() => [
  'checkerboard relative h-full w-full touch-none overflow-hidden select-none',
  props.tool === 'pan'
    ? 'cursor-grab'
    : props.mode === 'region' || props.tool === 'rect'
      ? 'cursor-crosshair'
      : 'cursor-none',
]);

function clamp(value: number, min: number, max: number) {
  return Math.min(max, Math.max(min, value));
}

function scheduleRender() {
  if (rafId) return;
  rafId = requestAnimationFrame(() => {
    rafId = 0;
    render();
  });
}

function emitHistory() {
  emit('history-change', {
    canUndo: cursorIndex.value >= 0,
    canRedo: cursorIndex.value < history.value.length - 1,
  });
}

function emitView() {
  emit('view-change', { zoom: zoom.value });
}

function toImagePoint(clientX: number, clientY: number) {
  const canvas = canvasRef.value;
  if (!canvas) return null;
  const rect = canvas.getBoundingClientRect();
  return {
    x: (clientX - rect.left - panX.value) / zoom.value,
    y: (clientY - rect.top - panY.value) / zoom.value,
  };
}

function clampToImage(point: { x: number; y: number }) {
  const img = props.image;
  if (!img) return point;
  return { x: clamp(point.x, 0, img.width), y: clamp(point.y, 0, img.height) };
}

function render() {
  const canvas = canvasRef.value;
  const container = containerRef.value;
  if (!canvas || !container) return;

  const cw = container.clientWidth;
  const ch = container.clientHeight;
  if (!cw || !ch) return;

  const dpr = Math.min(window.devicePixelRatio || 1, 2);
  const pixelW = Math.round(cw * dpr);
  const pixelH = Math.round(ch * dpr);
  if (canvas.width !== pixelW || canvas.height !== pixelH) {
    canvas.width = pixelW;
    canvas.height = pixelH;
  }
  if (!ctx) ctx = canvas.getContext('2d');
  if (!ctx) return;

  ctx.setTransform(dpr, 0, 0, dpr, 0, 0);
  ctx.clearRect(0, 0, cw, ch);

  const img = props.image;
  if (!img) return;

  ctx.save();
  ctx.translate(panX.value, panY.value);
  ctx.scale(zoom.value, zoom.value);
  ctx.imageSmoothingEnabled = true;
  ctx.imageSmoothingQuality = 'high';
  ctx.drawImage(img, 0, 0, img.width, img.height);

  if (props.maskVisible && tintCanvas && (hasMask.value || interaction === 'paint')) {
    ctx.globalAlpha = 0.5;
    ctx.drawImage(tintCanvas, 0, 0);
    ctx.globalAlpha = 1;
  }
  ctx.restore();

  if (rectStart && rectEnd) {
    const x = Math.min(rectStart.x, rectEnd.x) * zoom.value + panX.value;
    const y = Math.min(rectStart.y, rectEnd.y) * zoom.value + panY.value;
    const w = Math.abs(rectEnd.x - rectStart.x) * zoom.value;
    const h = Math.abs(rectEnd.y - rectStart.y) * zoom.value;
    ctx.save();
    ctx.fillStyle = props.tool === 'erase' ? 'rgba(255,255,255,0.12)' : 'rgba(239,68,68,0.32)';
    ctx.strokeStyle = props.tool === 'erase' ? 'rgba(255,255,255,0.9)' : '#fca5a5';
    ctx.lineWidth = 1.5;
    ctx.setLineDash([6, 4]);
    ctx.fillRect(x, y, w, h);
    ctx.strokeRect(x, y, w, h);
    ctx.restore();
  }

  const showBrushRing =
    props.mode === 'paint' &&
    !props.busy &&
    cursor &&
    (props.tool === 'brush' || props.tool === 'erase') &&
    interaction !== 'pan' &&
    interaction !== 'pinch';
  if (showBrushRing && cursor) {
    const radius = Math.max(2.5, (props.brushSize * zoom.value) / 2);
    ctx.save();
    ctx.beginPath();
    ctx.arc(cursor.x, cursor.y, radius, 0, Math.PI * 2);
    ctx.strokeStyle = 'rgba(0,0,0,0.65)';
    ctx.lineWidth = 3;
    ctx.stroke();
    ctx.strokeStyle = 'rgba(255,255,255,0.95)';
    ctx.lineWidth = 1.25;
    ctx.stroke();
    ctx.restore();
  }
}

function fitView() {
  const container = containerRef.value;
  const img = props.image;
  if (!container || !img) return;

  const cw = container.clientWidth;
  const ch = container.clientHeight;
  if (!cw || !ch) return;

  const pad = 36;
  const scale = Math.min((cw - pad * 2) / img.width, (ch - pad * 2) / img.height, 1);
  zoom.value = Math.max(MIN_ZOOM, scale);
  panX.value = Math.round((cw - img.width * zoom.value) / 2);
  panY.value = Math.round((ch - img.height * zoom.value) / 2);
  emitView();
  scheduleRender();
}

function zoomAround(nextZoom: number, screenX: number, screenY: number) {
  const next = clamp(nextZoom, MIN_ZOOM, MAX_ZOOM);
  const imgX = (screenX - panX.value) / zoom.value;
  const imgY = (screenY - panY.value) / zoom.value;
  zoom.value = next;
  panX.value = screenX - imgX * next;
  panY.value = screenY - imgY * next;
  emitView();
  scheduleRender();
}

function zoomBy(factor: number) {
  const container = containerRef.value;
  if (!container) return;
  zoomAround(zoom.value * factor, container.clientWidth / 2, container.clientHeight / 2);
}

/** Begin a two-finger pinch anchored at the current midpoint. */
function startPinch() {
  const [a, b] = [...activePointers.values()];
  if (!a || !b) return;
  const rect = canvasRef.value?.getBoundingClientRect();
  const offsetX = rect?.left ?? 0;
  const offsetY = rect?.top ?? 0;
  interaction = 'pinch';
  isPanning.value = false;
  activePointer = null;
  rectStart = null;
  rectEnd = null;
  lastPoint = null;
  regionStart = null;
  regionPoint = null;
  pinchStart = {
    dist: Math.hypot(a.x - b.x, a.y - b.y) || 1,
    midX: (a.x + b.x) / 2 - offsetX,
    midY: (a.y + b.y) / 2 - offsetY,
    zoom: zoom.value,
    panX: panX.value,
    panY: panY.value,
  };
  scheduleRender();
}

/** Zoom and pan so the pinched content stays anchored under the moving midpoint. */
function applyPinch() {
  const [a, b] = [...activePointers.values()];
  const rect = canvasRef.value?.getBoundingClientRect();
  if (!a || !b || !rect) return;
  const dist = Math.hypot(a.x - b.x, a.y - b.y) || 1;
  const midX = (a.x + b.x) / 2 - rect.left;
  const midY = (a.y + b.y) / 2 - rect.top;
  const next = clamp((pinchStart.zoom * dist) / pinchStart.dist, MIN_ZOOM, MAX_ZOOM);
  const contentX = (pinchStart.midX - pinchStart.panX) / pinchStart.zoom;
  const contentY = (pinchStart.midY - pinchStart.panY) / pinchStart.zoom;
  zoom.value = next;
  panX.value = midX - contentX * next;
  panY.value = midY - contentY * next;
  emitView();
  scheduleRender();
}

/** Revert an in-progress stroke that was interrupted by a second finger or a touch long-press. */
function cancelStroke() {
  rectStart = null;
  rectEnd = null;
  lastPoint = null;
  strokeDirty = false;
  void restoreFromHistory(cursorIndex.value);
}

/** Forget a pending touch long-press timer and its anchor point. */
function clearLongPress() {
  if (longPressTimer) {
    window.clearTimeout(longPressTimer);
    longPressTimer = 0;
  }
  longPressPoint = null;
}

/** A held-still touch opens the brush menu instead of leaving a painted dot. */
function onLongPress() {
  longPressTimer = 0;
  const point = longPressPoint;
  longPressPoint = null;
  if (interaction !== 'paint') return;
  cancelStroke();
  interaction = 'idle';
  activePointer = null;
  scheduleRender();
  if (point) openBrushMenuAt(point.x, point.y);
}

function clearMaskInternal() {
  if (maskCtx && maskCanvas) {
    maskCtx.clearRect(0, 0, maskCanvas.width, maskCanvas.height);
  }
  if (tintCtx && tintCanvas) {
    tintCtx.clearRect(0, 0, tintCanvas.width, tintCanvas.height);
  }
}

function rebuildTint() {
  if (!tintCtx || !tintCanvas || !maskCanvas) return;
  const w = tintCanvas.width;
  const h = tintCanvas.height;
  tintCtx.globalCompositeOperation = 'source-over';
  tintCtx.clearRect(0, 0, w, h);
  tintCtx.drawImage(maskCanvas, 0, 0);
  tintCtx.globalCompositeOperation = 'source-in';
  tintCtx.fillStyle = '#ef4444';
  tintCtx.fillRect(0, 0, w, h);
  tintCtx.globalCompositeOperation = 'source-over';
}

function refreshHasMask() {
  const next = maskCanvas ? hasMaskContent(maskCanvas) : false;
  if (next !== hasMask.value) {
    hasMask.value = next;
    emit('mask-change', next);
  }
  return next;
}

function snapshotMask(): Promise<Blob | null> {
  if (!maskCanvas) return Promise.resolve(null);
  return new Promise((resolve) => {
    maskCanvas!.toBlob((blob) => resolve(blob), 'image/png');
  });
}

async function commitStroke() {
  const blob = await snapshotMask();
  if (!blob) return;
  const next = history.value.slice(0, cursorIndex.value + 1);
  next.push(blob);
  if (next.length > MAX_HISTORY) next.splice(0, next.length - MAX_HISTORY);
  history.value = next;
  cursorIndex.value = next.length - 1;
  emit('mask-branch');
  emitHistory();
  refreshHasMask();
  scheduleRender();
}

async function restoreFromHistory(index: number) {
  if (!maskCanvas || !maskCtx || !tintCanvas) return;
  const token = ++restoreToken;

  if (index < 0) {
    clearMaskInternal();
  } else {
    const blob = history.value[index];
    if (!blob) return;
    try {
      const bitmap = await createImageBitmap(blob);
      if (token !== restoreToken) {
        bitmap.close();
        return;
      }
      maskCtx.clearRect(0, 0, maskCanvas.width, maskCanvas.height);
      maskCtx.drawImage(bitmap, 0, 0);
      bitmap.close();
      rebuildTint();
    } catch {
      return;
    }
  }

  if (token !== restoreToken) return;
  cursorIndex.value = index;
  emitHistory();
  refreshHasMask();
  scheduleRender();
}

function undo() {
  if (cursorIndex.value >= 0) void restoreFromHistory(cursorIndex.value - 1);
}

function redo() {
  if (cursorIndex.value < history.value.length - 1) {
    void restoreFromHistory(cursorIndex.value + 1);
  }
}

function clearMask() {
  restoreToken += 1;
  interaction = 'idle';
  activePointer = null;
  activePointers.clear();
  clearLongPress();
  rectStart = null;
  rectEnd = null;
  lastPoint = null;
  regionStart = null;
  regionPoint = null;
  strokeDirty = false;
  clearMaskInternal();
  history.value = [];
  cursorIndex.value = -1;
  hasMask.value = false;
  emit('mask-change', false);
  emitHistory();
  scheduleRender();
}

async function importMask(blob: Blob) {
  if (!maskCanvas || !maskCtx || !tintCanvas) return;
  const token = ++restoreToken;
  let bitmap: ImageBitmap;
  try {
    bitmap = await createImageBitmap(blob);
  } catch {
    return;
  }
  if (token !== restoreToken || !maskCanvas || !maskCtx || !tintCanvas) {
    bitmap.close();
    return;
  }
  maskCtx.clearRect(0, 0, maskCanvas.width, maskCanvas.height);
  maskCtx.imageSmoothingEnabled = true;
  maskCtx.imageSmoothingQuality = 'high';
  maskCtx.drawImage(bitmap, 0, 0, maskCanvas.width, maskCanvas.height);
  bitmap.close();
  if (token !== restoreToken) return;
  rebuildTint();
  history.value = [blob];
  cursorIndex.value = 0;
  emitHistory();
  refreshHasMask();
  scheduleRender();
}

function paintDot(point: { x: number; y: number }) {
  if (!maskCtx || !tintCtx) return;
  const radius = props.brushSize / 2;
  const erase = props.tool === 'erase';

  maskCtx.save();
  maskCtx.globalCompositeOperation = erase ? 'destination-out' : 'source-over';
  maskCtx.fillStyle = '#ffffff';
  maskCtx.beginPath();
  maskCtx.arc(point.x, point.y, radius, 0, Math.PI * 2);
  maskCtx.fill();
  maskCtx.restore();

  tintCtx.save();
  tintCtx.globalCompositeOperation = erase ? 'destination-out' : 'source-over';
  tintCtx.fillStyle = '#ef4444';
  tintCtx.beginPath();
  tintCtx.arc(point.x, point.y, radius, 0, Math.PI * 2);
  tintCtx.fill();
  tintCtx.restore();

  strokeDirty = true;
}

function paintSegment(from: { x: number; y: number }, to: { x: number; y: number }) {
  if (!maskCtx || !tintCtx) return;
  const erase = props.tool === 'erase';

  for (const [target, color] of [
    [maskCtx, '#ffffff'],
    [tintCtx, '#ef4444'],
  ] as const) {
    target.save();
    target.globalCompositeOperation = erase ? 'destination-out' : 'source-over';
    target.strokeStyle = color;
    target.fillStyle = color;
    target.lineWidth = props.brushSize;
    target.lineCap = 'round';
    target.lineJoin = 'round';
    target.beginPath();
    target.moveTo(from.x, from.y);
    target.lineTo(to.x, to.y);
    target.stroke();
    target.restore();
  }

  if (from.x !== to.x || from.y !== to.y) strokeDirty = true;
}

function fillRectMask(start: { x: number; y: number }, end: { x: number; y: number }) {
  if (!maskCtx || !tintCtx) return;
  const x = Math.min(start.x, end.x);
  const y = Math.min(start.y, end.y);
  const w = Math.abs(end.x - start.x);
  const h = Math.abs(end.y - start.y);
  if (w < 1 || h < 1) return;

  const erase = props.tool === 'erase';

  maskCtx.save();
  maskCtx.globalCompositeOperation = erase ? 'destination-out' : 'source-over';
  maskCtx.fillStyle = '#ffffff';
  maskCtx.fillRect(x, y, w, h);
  maskCtx.restore();

  tintCtx.save();
  tintCtx.globalCompositeOperation = erase ? 'destination-out' : 'source-over';
  tintCtx.fillStyle = '#ef4444';
  tintCtx.fillRect(x, y, w, h);
  tintCtx.restore();

  strokeDirty = true;
}

/** Rasterize the current image once and reuse the pixels for repeated clicks. */
function ensureRegionSource(): ImageData | null {
  const img = props.image;
  if (!img) return null;
  if (regionSourceFor === img && regionSource) return regionSource;
  const canvas = document.createElement('canvas');
  canvas.width = img.width;
  canvas.height = img.height;
  const context = canvas.getContext('2d', { willReadFrequently: true });
  if (!context) return null;
  context.drawImage(img, 0, 0);
  regionSource = context.getImageData(0, 0, img.width, img.height);
  regionSourceFor = img;
  return regionSource;
}

/** Flood-fill from a clicked point and union the detected region into the mask. */
async function detectRegion(point: { x: number; y: number }) {
  if (!maskCtx || !tintCtx) return;
  const source = ensureRegionSource();
  if (!source) return;

  const seedX = clamp(Math.floor(point.x), 0, source.width - 1);
  const seedY = clamp(Math.floor(point.y), 0, source.height - 1);
  const result = floodFillRegion(source, seedX, seedY, props.regionTolerance);
  if (!result) return;

  // White pixels for the mask, red for the tint overlay; both are drawn with
  // drawImage so the region unions with the existing mask instead of replacing it.
  const { mask } = result;
  const maskData = new ImageData(source.width, source.height);
  const tintData = new ImageData(source.width, source.height);
  for (let i = 0; i < mask.length; i += 1) {
    if (mask[i] === 0) continue;
    const offset = i * 4;
    maskData.data[offset] = 255;
    maskData.data[offset + 1] = 255;
    maskData.data[offset + 2] = 255;
    maskData.data[offset + 3] = 255;
    tintData.data[offset] = 239;
    tintData.data[offset + 1] = 68;
    tintData.data[offset + 2] = 68;
    tintData.data[offset + 3] = 255;
  }

  const regionCanvas = document.createElement('canvas');
  regionCanvas.width = source.width;
  regionCanvas.height = source.height;
  const regionCtx = regionCanvas.getContext('2d');
  if (!regionCtx) return;

  regionCtx.putImageData(maskData, 0, 0);
  maskCtx.drawImage(regionCanvas, 0, 0);
  regionCtx.putImageData(tintData, 0, 0);
  tintCtx.drawImage(regionCanvas, 0, 0);

  await commitStroke();
}

function onPointerDown(event: PointerEvent) {
  if (event.button === 0) brushMenu.value = null;
  const canvas = canvasRef.value;
  if (!canvas || !props.image) return;
  if (event.button !== 0 && event.button !== 1) return;

  activePointers.set(event.pointerId, { x: event.clientX, y: event.clientY });

  // A second finger always starts a pinch, interrupting any stroke or pan.
  if (activePointers.size >= 2) {
    try {
      canvas.setPointerCapture(event.pointerId);
    } catch {
      /* ignore */
    }
    if (interaction === 'paint') cancelStroke();
    clearLongPress();
    startPinch();
    return;
  }

  const wantPan = event.button === 1 || props.tool === 'pan';
  if (!wantPan && props.busy) return;

  canvas.setPointerCapture(event.pointerId);
  activePointer = event.pointerId;

  // Region mode turns a plain click into flood-fill recognition; a drag past a
  // few pixels (converted in onPointerMove) still pans. The mask is never erased.
  if (!wantPan && props.mode === 'region') {
    const raw = toImagePoint(event.clientX, event.clientY);
    if (!raw) return;
    interaction = 'region';
    regionStart = { x: event.clientX, y: event.clientY };
    regionPoint = clampToImage(raw);
    return;
  }

  if (wantPan) {
    interaction = 'pan';
    isPanning.value = true;
    panStart = { x: event.clientX, y: event.clientY, panX: panX.value, panY: panY.value };
    cursor = {
      x: event.clientX - canvas.getBoundingClientRect().left,
      y: event.clientY - canvas.getBoundingClientRect().top,
    };
    scheduleRender();
    return;
  }

  const raw = toImagePoint(event.clientX, event.clientY);
  if (!raw) return;
  const point = clampToImage(raw);

  interaction = 'paint';
  strokeDirty = false;
  lastPoint = point;

  if (props.tool === 'rect') {
    rectStart = point;
    rectEnd = point;
  } else {
    paintDot(point);
    // A held-still touch long-press opens the brush menu and reverts the dot.
    if (event.pointerType === 'touch') {
      longPressPoint = { x: event.clientX, y: event.clientY };
      longPressTimer = window.setTimeout(onLongPress, 550);
    }
  }
  scheduleRender();
}

function onPointerMove(event: PointerEvent) {
  const canvas = canvasRef.value;
  if (!canvas) return;

  if (activePointers.has(event.pointerId)) {
    activePointers.set(event.pointerId, { x: event.clientX, y: event.clientY });
  }

  if (interaction === 'pinch') {
    applyPinch();
    return;
  }

  // Movement beyond a few pixels counts as drawing intent, not a long-press.
  if (longPressTimer && longPressPoint) {
    const dx = event.clientX - longPressPoint.x;
    const dy = event.clientY - longPressPoint.y;
    if (Math.hypot(dx, dy) > 6) clearLongPress();
  }

  const rect = canvas.getBoundingClientRect();
  cursor = { x: event.clientX - rect.left, y: event.clientY - rect.top };
  const raw = toImagePoint(event.clientX, event.clientY);
  emitView();

  // A region-mode drag past a few pixels becomes a pan; a still click detects.
  if (interaction === 'region' && regionStart) {
    if (Math.hypot(event.clientX - regionStart.x, event.clientY - regionStart.y) > 6) {
      interaction = 'pan';
      isPanning.value = true;
      panStart = { x: regionStart.x, y: regionStart.y, panX: panX.value, panY: panY.value };
      regionStart = null;
      regionPoint = null;
    }
  }

  if (interaction === 'pan') {
    panX.value = panStart.panX + (event.clientX - panStart.x);
    panY.value = panStart.panY + (event.clientY - panStart.y);
    scheduleRender();
    return;
  }

  if (interaction === 'paint' && raw) {
    const point = clampToImage(raw);
    if (props.tool === 'rect') {
      rectEnd = point;
    } else if (lastPoint) {
      // Coalesced events recover intermediate positions the browser merged while
      // the main thread was busy (e.g. a model load), keeping strokes continuous
      // instead of reducing them to isolated dots.
      const coalesced = typeof event.getCoalescedEvents === 'function' ? event.getCoalescedEvents() : [];
      const moves = coalesced.length > 0 ? coalesced : [event];
      for (const move of moves) {
        const moveRaw = toImagePoint(move.clientX, move.clientY);
        if (!moveRaw) continue;
        const next = clampToImage(moveRaw);
        if (lastPoint.x !== next.x || lastPoint.y !== next.y) {
          paintSegment(lastPoint, next);
          lastPoint = next;
        }
      }
    }
  }

  scheduleRender();
}

function finishInteraction(event?: PointerEvent) {
  if (interaction === 'paint') {
    if (props.tool === 'rect') {
      if (rectStart && rectEnd) fillRectMask(rectStart, rectEnd);
    } else if (lastPoint && event?.type === 'pointerup') {
      // Pointer moves are frame-aligned and can be dropped entirely when the
      // main thread stalls (e.g. during a model switch); extend the stroke to
      // the release point so a drag never collapses into a lone dot.
      const raw = toImagePoint(event.clientX, event.clientY);
      if (raw) {
        const end = clampToImage(raw);
        if (end.x !== lastPoint.x || end.y !== lastPoint.y) {
          paintSegment(lastPoint, end);
          lastPoint = end;
        }
      }
    }
    rectStart = null;
    rectEnd = null;
    lastPoint = null;
    if (strokeDirty) {
      strokeDirty = false;
      void commitStroke();
    }
  }

  if (interaction === 'region') {
    regionStart = null;
    const point = regionPoint;
    regionPoint = null;
    // Only a still click recognizes; drags were already converted to pans.
    if (point && event?.type === 'pointerup') void detectRegion(point);
  }

  interaction = 'idle';
  isPanning.value = false;
  activePointer = null;
  scheduleRender();
}

function onPointerUp(event: PointerEvent) {
  const canvas = canvasRef.value;
  if (!canvas) return;
  activePointers.delete(event.pointerId);
  try {
    if (canvas.hasPointerCapture(event.pointerId)) {
      canvas.releasePointerCapture(event.pointerId);
    }
  } catch {
    /* ignore */
  }
  clearLongPress();

  if (interaction === 'pinch') {
    // Lifted one finger: re-anchor or settle. The remaining finger never paints.
    if (activePointers.size >= 2) {
      startPinch();
    } else {
      interaction = 'idle';
      isPanning.value = false;
      scheduleRender();
    }
    return;
  }

  if (activePointer !== null && event.pointerId !== activePointer) return;
  finishInteraction(event);
}

function onPointerLeave() {
  if (interaction === 'idle') {
    cursor = null;
    emitView();
    scheduleRender();
  }
}

/** Open the brush menu, clamped inside the canvas container. */
function openBrushMenuAt(clientX: number, clientY: number) {
  const container = containerRef.value;
  if (!container) return;
  const rect = container.getBoundingClientRect();
  const menuWidth = 224;
  const menuHeight = 92;
  brushMenu.value = {
    x: clamp(clientX - rect.left, 8, Math.max(8, rect.width - menuWidth - 8)),
    y: clamp(clientY - rect.top, 8, Math.max(8, rect.height - menuHeight - 8)),
  };
}

function onContextMenu(event: MouseEvent) {
  event.preventDefault();
  if (!props.image || props.busy) return;
  if (props.mode === 'region') return;
  if (props.tool !== 'brush' && props.tool !== 'erase') return;
  // A touch long-press opens the menu from onLongPress after reverting the stroke.
  if (interaction === 'paint') return;
  openBrushMenuAt(event.clientX, event.clientY);
}

function setBrushSize(value: number) {
  emit('update:brushSize', value);
}

function onWheel(event: WheelEvent) {
  if (!props.image) return;
  brushMenu.value = null;
  event.preventDefault();
  const canvas = canvasRef.value;
  if (!canvas) return;
  const rect = canvas.getBoundingClientRect();
  const factor = Math.exp(-event.deltaY * 0.0015);
  zoomAround(zoom.value * factor, event.clientX - rect.left, event.clientY - rect.top);
}

function onKeyDown(event: KeyboardEvent) {
  if (event.key === 'Escape') brushMenu.value = null;
}

function setupMask(image: ImageBitmap | null, fit = true) {
  restoreToken += 1;
  interaction = 'idle';
  activePointer = null;
  activePointers.clear();
  clearLongPress();
  rectStart = null;
  rectEnd = null;
  lastPoint = null;
  regionStart = null;
  regionPoint = null;
  strokeDirty = false;
  isPanning.value = false;

  if (!image) {
    maskCanvas = null;
    maskCtx = null;
    tintCanvas = null;
    tintCtx = null;
    hasMask.value = false;
    history.value = [];
    cursorIndex.value = -1;
    emit('mask-change', false);
    emitHistory();
    scheduleRender();
    return;
  }

  maskCanvas = document.createElement('canvas');
  maskCanvas.width = image.width;
  maskCanvas.height = image.height;
  maskCtx = maskCanvas.getContext('2d');

  tintCanvas = document.createElement('canvas');
  tintCanvas.width = image.width;
  tintCanvas.height = image.height;
  tintCtx = tintCanvas.getContext('2d');

  hasMask.value = false;
  history.value = [];
  cursorIndex.value = -1;
  emit('mask-change', false);
  emitHistory();

  if (fit) {
    requestAnimationFrame(() => {
      fitView();
      scheduleRender();
    });
  } else {
    scheduleRender();
  }
}

watch(
  () => props.image,
  (image, previous) => {
    if (image === previous) return;
    brushMenu.value = null;
    // Same-size swaps (undo/redo of inpaint results) keep the current zoom and pan.
    const sameSize =
      image !== null &&
      previous !== null &&
      image.width === previous.width &&
      image.height === previous.height;
    setupMask(image, !sameSize);
  },
);

watch(
  () => props.tool,
  (tool) => {
    if (tool !== 'brush' && tool !== 'erase') brushMenu.value = null;
  },
);

watch(
  () => props.mode,
  (mode) => {
    // Mode switches never touch the mask; only the pending brush menu is dropped.
    if (mode === 'region') brushMenu.value = null;
  },
);

// Reactive viewport resizing, wheel zoom and keyboard shortcuts; disposed with the scope.
useResizeObserver(containerRef, () => scheduleRender());
useEventListener(containerRef, 'wheel', onWheel, { passive: false });
useEventListener(window, 'keydown', onKeyDown);

onMounted(() => {
  ctx = canvasRef.value?.getContext('2d') ?? null;
  if (props.image) setupMask(props.image);
  scheduleRender();
});

onBeforeUnmount(() => {
  if (rafId) cancelAnimationFrame(rafId);
  clearLongPress();
});

defineExpose({
  fitView,
  zoomBy,
  undo,
  redo,
  clearMask,
  getMaskCanvas: () => maskCanvas,
  exportMask: async (): Promise<Blob | null> => {
    if (!hasMask.value) return null;
    return snapshotMask();
  },
  importMask,
});
</script>

<template>
  <div ref="containerRef" :class="wrapperClass">
    <canvas
      ref="canvasRef"
      class="block h-full w-full"
      @pointerdown="onPointerDown"
      @pointermove="onPointerMove"
      @pointerup="onPointerUp"
      @pointercancel="onPointerUp"
      @pointerleave="onPointerLeave"
      @contextmenu="onContextMenu"
    />
    <div
      v-if="brushMenu"
      class="absolute z-30 w-56 cursor-default rounded-xl border border-border bg-card/95 p-3 shadow-2xl backdrop-blur-xl"
      :style="{ left: `${brushMenu.x}px`, top: `${brushMenu.y}px` }"
      role="dialog"
      :aria-label="t('brushSize')"
      @pointerdown.stop
      @contextmenu.prevent
    >
      <div class="flex items-center justify-between text-xs">
        <span class="text-muted-foreground">{{ t('brushSize') }}</span>
        <span class="tabular text-foreground/85">{{ props.brushSize }} px</span>
      </div>
      <Slider
        class="mt-1"
        :model-value="props.brushSize"
        :min="4"
        :max="240"
        :step="1"
        @update:model-value="setBrushSize"
      />
    </div>
    <slot />
  </div>
</template>
