import assert from 'node:assert/strict'
import { existsSync, readFileSync } from 'node:fs'
import { fileURLToPath } from 'node:url'

const root = new URL('../', import.meta.url)
const real = new URL('public/scenery/real/', root)
const meta = JSON.parse(readFileSync(new URL('meta.json', real), 'utf8'))

// --- provenance -------------------------------------------------------------
assert.equal(meta.synthetic, false)
const sources = meta.sources.map(s => s.name).join(' ')
assert(meta.sources.length >= 2, 'both providers recorded')
assert(meta.sources.some(s => /elevation/i.test(s.role)), 'elevation provenance recorded')
assert(meta.sources.some(s => /imagery|ortho/i.test(s.role)), 'imagery provenance recorded')
// Either US federal public domain or Swiss open government data is acceptable,
// but every entry must state its licence and the page must credit the provider.
for (const source of meta.sources) {
  assert.match(source.license, /public domain|open government data|attribution/i, `${source.name}: licence`)
  assert(source.url.startsWith('https://'), `${source.name}: source url`)
}
assert(meta.pool_side && Array.isArray(meta.pool_side.upstream), 'upstream direction recorded for the pool clip')
assert(meta.anchor_note && /approximate/i.test(meta.anchor_note), 'anchors must be labelled approximate')

// --- grid -------------------------------------------------------------------
const size = meta.grid.size
const raw = readFileSync(new URL(meta.dem.file, real))
const grid = new Float32Array(raw.buffer.slice(raw.byteOffset, raw.byteOffset + raw.byteLength))
assert.equal(grid.length, size * size, 'grid size matches metadata')
assert(grid.every(Number.isFinite), 'elevations are finite')
const [low, high] = meta.elevation_range
let min = Infinity, max = -Infinity
for (const value of grid) { if (value < min) min = value; if (value > max) max = value }
assert(Math.abs(min - low) < 1 && Math.abs(max - high) < 1, 'elevation range matches metadata')
assert(high - low > 200, 'real relief present (not a flat placeholder)')

// --- imagery ----------------------------------------------------------------
assert(existsSync(new URL(meta.ortho.file, real)))
assert(meta.ortho.size >= 2880, 'imagery export present')
assert(meta.ortho.ground_m_per_px < 1.2, 'imagery finer than the render grid')

// --- pool -------------------------------------------------------------------
const half = meta.half_m
const level = meta.lake_surface_m
assert(level > low && level < high)
const seedCol = Math.round((meta.lake_seed.x + half) / (2 * half) * (size - 1))
const seedRow = Math.round((half - meta.lake_seed.y) / (2 * half) * (size - 1))
assert(grid[seedRow * size + seedCol] <= level, 'lake seed is submerged at the recorded surface')

const reached = new Uint8Array(size * size)
const stack = [seedRow * size + seedCol]
reached[stack[0]] = 1
while (stack.length) {
  const index = stack.pop()
  const row = (index / size) | 0, col = index - row * size
  for (const next of [col > 0 ? index - 1 : -1, col < size - 1 ? index + 1 : -1, row > 0 ? index - size : -1, row < size - 1 ? index + size : -1]) {
    if (next < 0 || reached[next] || grid[next] > level) continue
    reached[next] = 1
    stack.push(next)
  }
}
let pooled = 0
for (const flag of reached) pooled += flag
const poolFraction = pooled / (size * size)
assert(poolFraction > 0.05 && poolFraction < 0.6, `plausible pool fraction (${poolFraction.toFixed(3)})`)
assert(!reached[size * size - 1] || poolFraction < 0.6, 'flood fill must not leak across the mosaic')

// --- objects ----------------------------------------------------------------
const expected = ['dam', 'spillway', 'powerhouse', 'switchyard', 'intake', 'overlook']
assert.deepEqual(meta.objects.map(o => o.id).sort(), [...expected].sort())
for (const object of meta.objects) {
  assert(Math.abs(object.x) < half && Math.abs(object.y) < half, `${object.id} inside the mosaic`)
  assert(object.z > low && object.z < high, `${object.id} elevation in range`)
  const col = Math.round((object.x + half) / (2 * half) * (size - 1))
  const row = Math.round((half - object.y) / (2 * half) * (size - 1))
  assert(Math.abs(grid[row * size + col] - object.z) < 2, `${object.id} anchor agrees with the DEM`)
}
const dam = meta.objects.find(o => o.id === 'dam')
assert(dam.z > level, 'dam crest sits above the pool')
assert(meta.crest_line.length === 3)

// --- offline / runtime honesty ---------------------------------------------
const scene = readFileSync(new URL('src/scene-real.js', root), 'utf8')
assert(!/https?:\/\//.test(scene), 'no remote endpoints in the real scene')
assert(!/IonResource|createWorldTerrain|createWorldImagery|fromIonAssetId/.test(scene), 'no online scene services')
assert(/globe:\s*false/.test(scene) && /baseLayer:\s*false/.test(scene), 'no globe or online base layer')
assert(scene.includes('compressVertices: false'), 'repeating UVs must not use Cesium [0,1] compression')
assert(existsSync(new URL('real.html', root)))
assert(existsSync(new URL('src/dashboard-real.js', root)))
const page = readFileSync(new URL('real.html', root), 'utf8')
for (const stale of ['USGS', 'NAIP', '3DEP', 'Fontana']) {
  assert(!page.includes(stale), `stale US provenance in real.html: ${stale}`)
}
assert(/swissALTI3D/.test(page) && /SWISSIMAGE/.test(page), 'Swiss sources named in the page copy')
assert(/swisstopo/.test(page), 'swisstopo attribution present')
assert(Array.isArray(meta.dam_crest) && meta.dam_crest.length > 10, 'crest road detected')
assert(meta.dam_crest.every(point => point[2] > level && point[2] < level + 8), 'crest road sits above the pool')

console.log(JSON.stringify({
  ok: true,
  site: meta.site,
  grid: `${size}x${size} @ ${meta.grid.spacing_m} m`,
  relief_m: Math.round(high - low),
  pool_fraction: Number(poolFraction.toFixed(3)),
  lake_surface_m: level,
}, null, 2))
