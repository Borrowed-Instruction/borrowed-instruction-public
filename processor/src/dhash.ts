// The 64-bit difference hash the duplicate check compares (image_files.phash). The picture's
// luminance is averaged into 9 x 8 cells, and each bit says whether a cell is brighter than the one
// to its right. Re-saving, resizing or recompressing a picture changes only a few bits; a different
// picture changes about half. The duplicate check calls two pictures one when at most
// duplicate_max_distance bits differ (6).

/** 16 hex digits: bit 0 (the first cell's) is the highest bit of the first digit. */
export function differenceHash(luma: Float32Array, width: number, height: number): string {
  if (width < 1 || height < 1 || luma.length !== width * height) throw new Error('The luminance doesn\'t match the size given.')
  const columns = 9
  const rows = 8
  const cells = new Float64Array(columns * rows)
  for (let y = 0; y < rows; y += 1) {
    // Each cell covers at least one pixel, however small the picture.
    const top = Math.floor((y * height) / rows)
    const bottom = Math.max(top + 1, Math.floor(((y + 1) * height) / rows))
    for (let x = 0; x < columns; x += 1) {
      const left = Math.floor((x * width) / columns)
      const right = Math.max(left + 1, Math.floor(((x + 1) * width) / columns))
      let sum = 0
      for (let py = top; py < bottom; py += 1) {
        for (let px = left; px < right; px += 1) sum += luma[py * width + px] ?? 0
      }
      cells[y * columns + x] = sum / ((bottom - top) * (right - left))
    }
  }
  let hex = ''
  for (let nibble = 0; nibble < 16; nibble += 1) {
    let value = 0
    for (let bit = 0; bit < 4; bit += 1) {
      const index = nibble * 4 + bit
      const y = Math.floor(index / 8)
      const x = index % 8
      const brighter = (cells[y * columns + x] ?? 0) > (cells[y * columns + x + 1] ?? 0)
      value = (value << 1) | (brighter ? 1 : 0)
    }
    hex += value.toString(16)
  }
  return hex
}

/** How many bits two hashes of the same length differ in. */
export function hammingDistance(a: string, b: string): number {
  if (a.length !== b.length) throw new Error('The hashes differ in length.')
  let distance = 0
  for (let i = 0; i < a.length; i += 1) {
    let x = Number.parseInt(a[i] ?? '0', 16) ^ Number.parseInt(b[i] ?? '0', 16)
    while (x !== 0) {
      distance += x & 1
      x >>= 1
    }
  }
  return distance
}
