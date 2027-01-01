import { detectWorkingColorSpaceFromIcc } from './icc';

/**
 * Color-space helpers for wide-gamut source images.
 *
 * The inpainting models always consume sRGB tensors, but Display P3 sources
 * should keep their extra gamut outside the repainted region. When the browser
 * supports Display P3 canvases and the source profile (or pixels, as a
 * fallback) needs colors outside the sRGB gamut, the result canvas (and
 * therefore displayed/exported images) uses Display P3; otherwise the whole
 * pipeline stays sRGB and sRGB sources keep their exact previous output bytes.
 */
export type WorkingColorSpace = 'srgb' | 'display-p3';

const PROBE_MAX_EDGE = 512;
/** Linear sRGB headroom for 8-bit rounding of colors sitting on the gamut edge. */
const GAMUT_TOLERANCE = 0.01;

// Display P3 linear RGB -> linear sRGB (D65), rows are output R/G/B.
const P3_TO_SRGB: ReadonlyArray<readonly [number, number, number]> = [
  [1.22494017628056, -0.22494017628056, 0],
  [-0.0420569547096882, 1.04205695470969, 0],
  [-0.0196375545903344, -0.0786360455506321, 1.09827360014097],
];

const linearLut = new Float32Array(256);
for (let i = 0; i < 256; i += 1) {
  const c = i / 255;
  linearLut[i] = c <= 0.04045 ? c / 12.92 : ((c + 0.055) / 1.055) ** 2.4;
}

let displayP3Support: boolean | undefined;

/** Whether 2D canvases can keep Display P3 pixels in this browser. */
export function supportsDisplayP3(): boolean {
  if (displayP3Support !== undefined) return displayP3Support;
  if (typeof document === 'undefined') {
    displayP3Support = false;
    return displayP3Support;
  }
  const canvas = document.createElement('canvas');
  const ctx = canvas.getContext('2d', { colorSpace: 'display-p3' });
  displayP3Support = !!ctx && ctx.getContextAttributes()?.colorSpace === 'display-p3';
  return displayP3Support;
}

/** Color space for canvases that only present pixels to the screen. */
export function preferredDisplayColorSpace(): WorkingColorSpace {
  return supportsDisplayP3() ? 'display-p3' : 'srgb';
}

/**
 * Picks the working color space for an image.
 *
 * An embedded matrix-shaper ICC profile tells us whether the source's full
 * gamut fits inside sRGB, independent of the image's actual pixels. For
 * untagged images or profiles without usable colorant matrices, fall back to
 * probing the pixels: `createImageBitmap` preserves Display P3 pixels, so
 * drawing into a P3 canvas keeps the raw values; converting those back to
 * linear sRGB reveals whether any pixel lies outside what sRGB can represent.
 */
export async function detectWorkingColorSpace(bitmap: ImageBitmap, file: Blob): Promise<WorkingColorSpace> {
  if (!supportsDisplayP3()) return 'srgb';
  const profileSpace = await detectWorkingColorSpaceFromIcc(file);
  if (profileSpace) return profileSpace;
  return probeWorkingColorSpace(bitmap);
}

function probeWorkingColorSpace(bitmap: ImageBitmap): WorkingColorSpace {
  const { width, height } = bitmap;
  if (!width || !height) return 'srgb';

  const scale = Math.min(1, PROBE_MAX_EDGE / Math.max(width, height));
  const probeWidth = Math.max(1, Math.round(width * scale));
  const probeHeight = Math.max(1, Math.round(height * scale));

  const canvas = document.createElement('canvas');
  canvas.width = probeWidth;
  canvas.height = probeHeight;
  const ctx = canvas.getContext('2d', { colorSpace: 'display-p3', willReadFrequently: true });
  if (!ctx || ctx.getContextAttributes()?.colorSpace !== 'display-p3') return 'srgb';

  ctx.imageSmoothingEnabled = true;
  ctx.imageSmoothingQuality = 'high';
  ctx.drawImage(bitmap, 0, 0, probeWidth, probeHeight);
  const { data } = ctx.getImageData(0, 0, probeWidth, probeHeight);

  for (let i = 0; i < data.length; i += 4) {
    if (data[i + 3] === 0) continue;
    const r = linearLut[data[i]];
    const g = linearLut[data[i + 1]];
    const b = linearLut[data[i + 2]];
    for (const [cR, cG, cB] of P3_TO_SRGB) {
      const value = cR * r + cG * g + cB * b;
      if (value < -GAMUT_TOLERANCE || value > 1 + GAMUT_TOLERANCE) {
        return 'display-p3';
      }
    }
  }
  return 'srgb';
}
