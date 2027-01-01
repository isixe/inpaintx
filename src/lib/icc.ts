import type { WorkingColorSpace } from './colorspace';

/**
 * ICC profile based working-color-space detection.
 *
 * Browsers expose no API for reading an image's embedded ICC profile, so the
 * profile bytes are extracted from the container and parsed with exifr. Matrix
 * shaper profiles (sRGB, Display P3, Adobe RGB, ...) expose their RGB-to-XYZ
 * colorant columns; checking whether the profile's RGB cube fits inside the
 * sRGB gamut decides which working space the editor needs. Profiles without
 * usable matrix tags return null so callers can fall back to a pixel probe.
 */

const GAMUT_TOLERANCE = 0.01;
const MAX_JPEG_ICC_CHUNK = 65519;

// Linear XYZ (D50) -> linear sRGB (D65), rows are output R/G/B.
const D50_XYZ_TO_LINEAR_SRGB: ReadonlyArray<readonly [number, number, number]> = [
  [3.133856663489174, -1.6168668591237962, -0.49061494853033016],
  [-0.9787686274912254, 1.9161415049942274, 0.033454161408742675],
  [0.07194530561501397, -0.22899132614039902, 1.4052426291192048],
];

const RGB_CUBE_VERTICES: ReadonlyArray<readonly [number, number, number]> = [
  [1, 0, 0],
  [0, 1, 0],
  [0, 0, 1],
  [1, 1, 0],
  [1, 0, 1],
  [0, 1, 1],
  [1, 1, 1],
];

const PNG_SIGNATURE = [0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a];
const ICC_IDENTIFIER = [0x49, 0x43, 0x43, 0x5f, 0x50, 0x52, 0x4f, 0x46, 0x49, 0x4c, 0x45, 0x00];

interface IccTags {
  ColorSpaceData?: string;
  ProfileConnectionSpace?: string;
  RedMatrixColumn?: unknown;
  GreenMatrixColumn?: unknown;
  BlueMatrixColumn?: unknown;
}

/** Detects the source working space from its embedded ICC profile, if any. */
export async function detectWorkingColorSpaceFromIcc(file: Blob): Promise<WorkingColorSpace | null> {
  try {
    const bytes = new Uint8Array(await file.arrayBuffer());
    const input = await iccParseInput(bytes);
    if (!input) return null;

    const { parse } = await import('exifr');
    const tags = (await parse(input, {
      icc: true,
      multiSegment: true,
      tiff: false,
      xmp: false,
      iptc: false,
      jfif: false,
      ihdr: false,
    })) as IccTags | undefined;

    return tags ? classifyIccTags(tags) : null;
  } catch {
    return null;
  }
}

function classifyIccTags(tags: IccTags): WorkingColorSpace | null {
  const colorSpace = tags.ColorSpaceData?.trim().toUpperCase();
  if (colorSpace !== 'RGB') return null;
  const pcs = tags.ProfileConnectionSpace?.trim().toUpperCase();
  if (pcs && pcs !== 'XYZ') return null;

  const red = readXyzColorant(tags.RedMatrixColumn);
  const green = readXyzColorant(tags.GreenMatrixColumn);
  const blue = readXyzColorant(tags.BlueMatrixColumn);
  if (!red || !green || !blue) return null;
  if (!isPlausibleMatrix(red, green, blue)) return null;

  for (const [r, g, b] of RGB_CUBE_VERTICES) {
    const x = red[0] * r + green[0] * g + blue[0] * b;
    const y = red[1] * r + green[1] * g + blue[1] * b;
    const z = red[2] * r + green[2] * g + blue[2] * b;
    for (const [cX, cY, cZ] of D50_XYZ_TO_LINEAR_SRGB) {
      const value = cX * x + cY * y + cZ * z;
      if (value < -GAMUT_TOLERANCE || value > 1 + GAMUT_TOLERANCE) {
        return 'display-p3';
      }
    }
  }
  return 'srgb';
}

function readXyzColorant(value: unknown): readonly [number, number, number] | null {
  if (!(value instanceof Uint8Array) || value.length < 20) return null;
  // XYZType signature "XYZ " followed by reserved bytes.
  if (value[0] !== 0x58 || value[1] !== 0x59 || value[2] !== 0x5a || value[3] !== 0x20) return null;
  const view = new DataView(value.buffer, value.byteOffset, value.byteLength);
  return [view.getInt32(8) / 65536, view.getInt32(12) / 65536, view.getInt32(16) / 65536];
}

function isPlausibleMatrix(
  red: readonly [number, number, number],
  green: readonly [number, number, number],
  blue: readonly [number, number, number],
): boolean {
  for (const colorant of [red, green, blue]) {
    for (const component of colorant) {
      if (!Number.isFinite(component) || Math.abs(component) > 4) return false;
    }
  }
  const determinant =
    red[0] * (green[1] * blue[2] - green[2] * blue[1]) -
    green[0] * (red[1] * blue[2] - red[2] * blue[1]) +
    blue[0] * (red[1] * green[2] - red[2] * green[1]);
  return Math.abs(determinant) > 1e-6;
}

async function iccParseInput(bytes: Uint8Array): Promise<Uint8Array | null> {
  if (matches(bytes, 0, PNG_SIGNATURE)) {
    const profile = await extractPngIccProfile(bytes);
    return profile ? wrapIccProfileInJpeg(profile) : null;
  }
  if (isWebp(bytes)) {
    const profile = extractWebpIccProfile(bytes);
    return profile ? wrapIccProfileInJpeg(profile) : null;
  }
  // JPEG and AVIF/HEIC profiles can be parsed in place by exifr.
  return hasEmbeddedProfileCandidate(bytes) ? bytes : null;
}

function hasEmbeddedProfileCandidate(bytes: Uint8Array): boolean {
  if (bytes.length >= 2 && bytes[0] === 0xff && bytes[1] === 0xd8) return true;
  // ISO BMFF containers (AVIF/HEIC) have an ftyp box at offset 4.
  return (
    bytes.length >= 12 && bytes[4] === 0x66 && bytes[5] === 0x74 && bytes[6] === 0x79 && bytes[7] === 0x70
  );
}

async function extractPngIccProfile(bytes: Uint8Array): Promise<Uint8Array | null> {
  const view = new DataView(bytes.buffer, bytes.byteOffset, bytes.byteLength);
  let offset = PNG_SIGNATURE.length;
  while (offset + 12 <= bytes.length) {
    const length = view.getUint32(offset);
    const type = readAscii(bytes, offset + 4, 4);
    const dataStart = offset + 8;
    const dataEnd = dataStart + length;
    if (dataEnd + 4 > bytes.length) return null;

    if (type === 'iCCP') {
      const nameEnd = bytes.indexOf(0, dataStart);
      if (nameEnd < 0 || nameEnd + 1 >= dataEnd) return null;
      if (bytes[nameEnd + 1] !== 0) return null;
      const compressed = bytes.subarray(nameEnd + 2, dataEnd);
      const stream = new Blob([compressed.slice()]).stream().pipeThrough(new DecompressionStream('deflate'));
      return new Uint8Array(await new Response(stream).arrayBuffer());
    }
    if (type === 'IEND') return null;
    offset = dataEnd + 4;
  }
  return null;
}

function extractWebpIccProfile(bytes: Uint8Array): Uint8Array | null {
  const view = new DataView(bytes.buffer, bytes.byteOffset, bytes.byteLength);
  let offset = 12;
  while (offset + 8 <= bytes.length) {
    const type = readAscii(bytes, offset, 4);
    const size = view.getUint32(offset + 4, true);
    const dataStart = offset + 8;
    const dataEnd = dataStart + size;
    if (dataEnd > bytes.length) return null;
    if (type === 'ICCP') return bytes.slice(dataStart, dataEnd);
    offset = dataEnd + (size & 1);
  }
  return null;
}

/**
 * Wraps a raw ICC profile in a tiny JPEG so exifr's JPEG/APP2 parser can read
 * profiles extracted from PNG (iCCP) and WebP (ICCP) containers.
 */
function wrapIccProfileInJpeg(profile: Uint8Array): Uint8Array | null {
  if (!profile.length) return null;
  const chunkCount = Math.ceil(profile.length / MAX_JPEG_ICC_CHUNK);
  if (chunkCount > 255) return null;

  let totalLength = 2 + 2;
  for (let index = 0; index < chunkCount; index += 1) {
    const start = index * MAX_JPEG_ICC_CHUNK;
    const chunkLength = Math.min(MAX_JPEG_ICC_CHUNK, profile.length - start);
    totalLength += 2 + 2 + ICC_IDENTIFIER.length + 2 + chunkLength;
  }

  const output = new Uint8Array(totalLength);
  const view = new DataView(output.buffer);
  output[0] = 0xff;
  output[1] = 0xd8;
  let offset = 2;

  for (let index = 0; index < chunkCount; index += 1) {
    const start = index * MAX_JPEG_ICC_CHUNK;
    const end = Math.min(profile.length, start + MAX_JPEG_ICC_CHUNK);
    const chunkLength = end - start;
    output[offset] = 0xff;
    output[offset + 1] = 0xe2;
    view.setUint16(offset + 2, 2 + ICC_IDENTIFIER.length + 2 + chunkLength);
    offset += 4;
    output.set(ICC_IDENTIFIER, offset);
    offset += ICC_IDENTIFIER.length;
    output[offset] = index + 1;
    output[offset + 1] = chunkCount;
    offset += 2;
    output.set(profile.subarray(start, end), offset);
    offset += chunkLength;
  }

  output[offset] = 0xff;
  output[offset + 1] = 0xd9;
  return output;
}

function isWebp(bytes: Uint8Array): boolean {
  return (
    bytes.length >= 12 &&
    readAscii(bytes, 0, 4) === 'RIFF' &&
    bytes[8] === 0x57 &&
    bytes[9] === 0x45 &&
    bytes[10] === 0x42 &&
    bytes[11] === 0x50
  );
}

function matches(bytes: Uint8Array, offset: number, signature: readonly number[]): boolean {
  if (offset + signature.length > bytes.length) return false;
  for (let index = 0; index < signature.length; index += 1) {
    if (bytes[offset + index] !== signature[index]) return false;
  }
  return true;
}

function readAscii(bytes: Uint8Array, offset: number, length: number): string {
  let result = '';
  for (let index = 0; index < length; index += 1) {
    result += String.fromCharCode(bytes[offset + index]);
  }
  return result;
}
