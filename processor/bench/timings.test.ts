// How long the processor takes, without the network: inspect (check and hash) and make (the original,
// the four web sizes and the main colour), for each sample picture. Run with
//   npm run timings:processor
// for photo-like pictures made in memory, or
//   SAMPLES=/path/to/folder npm run timings:processor
// for real files (JPEG, PNG or WebP; nothing is written to the folder). It prints a table.
// It's never part of a check.
import { readdir, readFile } from 'node:fs/promises'
import { cpus, platform, arch, totalmem } from 'node:os'
import { join } from 'node:path'
import sharp from 'sharp'
import { it } from 'vitest'
import { webWidths, type ImageType, type Limits } from '../src/contract.js'
import { ceilings, checkFile, hashFile, makeFiles } from '../src/image.js'
import { animation, picture } from '../tests/pictures.js'

/** The processor's ceilings, so every sample is measured; samples over BI's own limits are marked. */
const measured: Limits = { bytes: ceilings.bytes, pixels: ceilings.pixels, frames: ceilings.frames }
const bi: Limits = { bytes: 25 * 1024 * 1024, pixels: 40_000_000, frames: 200 }
const runs = 3

type Sample = { readonly name: string; readonly bytes: Buffer }

async function madeSamples(): Promise<Sample[]> {
  const still = async (type: ImageType, width: number, height: number, label: string) => ({
    name: `${label} ${type.slice(6).toUpperCase()} ${width}x${height}`,
    bytes: await picture(type, width, height, width + height),
  })
  return [
    await still('image/jpeg', 4000, 3000, 'phone photo,'),
    await still('image/jpeg', 6000, 4000, 'camera photo,'),
    await still('image/jpeg', 7300, 5475, 'at the 40 MP limit,'),
    await still('image/png', 2560, 1600, 'screenshot,'),
    await still('image/png', 4000, 3000, 'photo,'),
    await still('image/webp', 4000, 3000, 'photo,'),
    { name: 'animation, WebP 480x270, 60 frames', bytes: await animation(480, 270, 60) },
    { name: 'animation, WebP 800x600, 100 frames', bytes: await animation(800, 600, 100) },
  ]
}

async function folderSamples(folder: string): Promise<Sample[]> {
  const names = (await readdir(folder)).filter((name) => /\.(jpe?g|png|webp)$/i.test(name)).sort()
  return Promise.all(names.map(async (name) => ({ name, bytes: await readFile(join(folder, name)) })))
}

const median = (values: number[]) => [...values].sort((a, b) => a - b)[Math.floor(values.length / 2)] ?? 0

/** Runs work, sampling the process's memory; answers the time and the most memory seen. */
async function measure(work: () => Promise<unknown>): Promise<{ ms: number; peakMb: number }> {
  let peak = process.memoryUsage().rss
  const timer = setInterval(() => (peak = Math.max(peak, process.memoryUsage().rss)), 20)
  const start = performance.now()
  try {
    await work()
  } finally {
    clearInterval(timer)
  }
  return { ms: performance.now() - start, peakMb: Math.max(peak, process.memoryUsage().rss) / 1024 / 1024 }
}

it('measures the processor', async () => {
  const folder = process.env['SAMPLES']
  const samples = folder === undefined || folder === '' ? await madeSamples() : await folderSamples(folder)
  const rows: Record<string, string | number>[] = []
  for (const sample of samples) {
    const checked = await checkFile(sample.bytes, measured)
    if (!checked.ok) {
      rows.push({ sample: sample.name, refused: checked.refused })
      continue
    }
    const overBi = [
      checked.bytes > bi.bytes ? 'bytes' : '',
      checked.width * checked.height > bi.pixels ? 'pixels' : '',
      checked.frames > bi.frames ? 'frames' : '',
    ].filter(Boolean)
    const inspect: number[] = []
    const make: number[] = []
    let peakMb = 0
    let steps: Readonly<Record<string, number>> = {}
    for (let run = 0; run < runs; run += 1) {
      const a = await measure(async () => {
        const again = await checkFile(sample.bytes, measured)
        if (!again.ok) throw new Error('refused on a second look')
        await hashFile(sample.bytes, again)
      })
      const b = await measure(async () => {
        steps = (await makeFiles(sample.bytes, checked, webWidths)).ms
      })
      inspect.push(a.ms)
      make.push(b.ms)
      peakMb = Math.max(peakMb, a.peakMb, b.peakMb)
    }
    rows.push({
      sample: sample.name,
      MB: Number((checked.bytes / 1024 / 1024).toFixed(1)),
      size: `${checked.width}x${checked.height}${checked.frames > 1 ? ` x${checked.frames}` : ''}`,
      'inspect ms': Math.round(median(inspect)),
      'make ms': Math.round(median(make)),
      'original ms': steps['original'] ?? 0,
      'web sizes ms': webWidths.reduce((sum, width) => sum + (steps[`web${width}`] ?? 0), 0),
      'peak memory MB': Math.round(peakMb),
      'over BI limits': overBi.join(', '),
    })
  }
  const cpu = cpus()[0]?.model ?? 'unknown'
  console.log(
    `\nProcessor timings: ${platform()} ${arch()}, ${cpus().length} CPUs (${cpu}), ${Math.round(totalmem() / 1024 ** 3)} GB, ` +
      `sharp ${sharp.versions.sharp}, libvips ${sharp.versions.vips}, ${sharp.concurrency()} threads. Median of ${runs} runs.\n`,
  )
  console.table(rows)
})
