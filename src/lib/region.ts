/**
 * Region recognition for the editor's region mode.
 *
 * The detector is a magic-wand style flood fill: starting from a seed pixel it
 * grows a 4-connected region of pixels whose RGB color stays within a
 * tolerance of the seed color. The resulting binary region is used to enhance
 * the manual mask — detected pixels are added to it.
 */

export interface FloodFillResult {
  /** 1 = pixel belongs to the region, 0 = outside; length is width * height. */
  mask: Uint8Array;
  /** Number of pixels inside the region. */
  count: number;
}

/** Default color tolerance (Euclidean RGB distance) for the region flood fill. */
export const DEFAULT_REGION_TOLERANCE = 32;

/**
 * Flood fill from a seed pixel, marking every 4-connected pixel whose color is
 * within `tolerance` (Euclidean RGB distance) of the seed color. Iterative
 * with an explicit stack so large images never hit recursion limits.
 */
export function floodFillRegion(
  imageData: ImageData,
  seedX: number,
  seedY: number,
  tolerance: number,
): FloodFillResult | null {
  const { width, height, data } = imageData;
  if (width < 1 || height < 1) return null;

  const x = Math.floor(seedX);
  const y = Math.floor(seedY);
  if (x < 0 || y < 0 || x >= width || y >= height) return null;

  const seedOffset = (y * width + x) * 4;
  const seedR = data[seedOffset];
  const seedG = data[seedOffset + 1];
  const seedB = data[seedOffset + 2];
  const toleranceSq = tolerance * tolerance;

  const visited = new Uint8Array(width * height);
  const region = new Uint8Array(width * height);
  const stack: number[] = [y * width + x];
  visited[y * width + x] = 1;
  let count = 0;

  while (stack.length > 0) {
    const index = stack.pop()!;
    const offset = index * 4;
    const dr = data[offset] - seedR;
    const dg = data[offset + 1] - seedG;
    const db = data[offset + 2] - seedB;
    if (dr * dr + dg * dg + db * db > toleranceSq) continue;

    region[index] = 1;
    count += 1;

    const px = index % width;
    if (px > 0 && visited[index - 1] === 0) {
      visited[index - 1] = 1;
      stack.push(index - 1);
    }
    if (px < width - 1 && visited[index + 1] === 0) {
      visited[index + 1] = 1;
      stack.push(index + 1);
    }
    if (index >= width && visited[index - width] === 0) {
      visited[index - width] = 1;
      stack.push(index - width);
    }
    if (index < width * (height - 1) && visited[index + width] === 0) {
      visited[index + width] = 1;
      stack.push(index + width);
    }
  }

  return { mask: region, count };
}
