import assert from 'node:assert/strict'
import { readFileSync } from 'node:fs'
import { partitionDamTerrain, polygonArea } from '../src/dam-geometry.mjs'

const asset = name => new URL(`../public/scenery/real/${name}`, import.meta.url)
const meta = JSON.parse(readFileSync(asset('meta.json')))
const footprint = JSON.parse(readFileSync(asset('dam-face.json'))).polygon
const raw = readFileSync(asset(meta.dem.file))
const stored = new Float32Array(raw.buffer.slice(raw.byteOffset, raw.byteOffset + raw.byteLength))

function mesh(n) {
  const positions = new Float32Array(n * n * 3), uv = new Float32Array(n * n * 2)
  const indices = new Uint32Array((n - 1) ** 2 * 6)
  let offset = 0
  for (let j = 0; j < n; j++) for (let i = 0; i < n; i++) {
    const k = j * n + i
    const x = i / (n - 1), y = j / (n - 1)
    positions.set([-meta.half_m + 2 * meta.half_m * x, meta.half_m - 2 * meta.half_m * y,
      stored[Math.round(y * (meta.grid.size - 1)) * meta.grid.size + Math.round(x * (meta.grid.size - 1))]], k * 3)
    uv.set([x, 1 - y], k * 2)
    if (i < n - 1 && j < n - 1) {
      indices.set([k, k + 1, k + n, k + 1, k + n + 1, k + n], offset)
      offset += 6
    }
  }
  return { positions, uv, indices }
}
function inspect(data) {
  let area = 0
  for (let i = 0; i < data.indices.length; i += 3) {
    const triangle = Array.from(data.indices.slice(i, i + 3), k => Array.from(data.positions.slice(k * 3, k * 3 + 3)))
    const signed = polygonArea(triangle)
    assert(signed < -1e-9, 'winding and non-degenerate triangles preserved')
    area -= signed
  }
  assert(data.positions.every(Number.isFinite))
  return area
}
// A single triangle spans a concave notch. Splitting into ears must not fill it.
const test = { positions: new Float32Array([-10, -10, -30, 20, -10, 0, -10, 20, 30]),
  uv: new Float32Array([0, 0, 1, 0, 0, 1]), indices: new Uint32Array([0, 2, 1]) }
const concave = [[0, 0], [4, 0], [4, 1], [1, 1], [1, 4], [0, 4]]
const split = partitionDamTerrain(test, concave)
assert(Math.abs(inspect(split.face) - 7) < 1e-7)
assert(Math.abs(inspect(split) + inspect(split.face) - 450) < 1e-7)
for (const output of [split, split.face]) for (let i = 0; i < output.positions.length; i += 3) {
  const [x, y, z] = output.positions.slice(i, i + 3)
  assert(Math.abs(z - (x + 2 * y)) < 1e-5, 'intersection stays on source triangle plane')
}

const results = []
for (const n of [384, 1024]) {
  const result = partitionDamTerrain(mesh(n), footprint)
  const faceArea = inspect(result.face), terrainArea = inspect(result)
  const expected = Math.abs(polygonArea(footprint))
  assert(Math.abs(faceArea - expected) < 0.01, 'full footprint covered at every grid resolution')
  assert(Math.abs(faceArea + terrainArea - (meta.half_m * 2) ** 2) < 0.1, 'area conserved')
  // Edge endpoints on the material boundary share exactly the same elevation.
  const key = p => `${p[0].toFixed(5)},${p[1].toFixed(5)}`
  const terrainVertices = new Map()
  const b = footprint.reduce((r, p) => [Math.min(r[0], p[0]), Math.max(r[1], p[0]), Math.min(r[2], p[1]), Math.max(r[3], p[1])], [Infinity, -Infinity, Infinity, -Infinity])
  for (let i = 0; i < result.positions.length; i += 3) {
    const p = result.positions.slice(i, i + 3)
    if (p[0] >= b[0] - 1 && p[0] <= b[1] + 1 && p[1] >= b[2] - 1 && p[1] <= b[3] + 1) terrainVertices.set(key(p), p[2])
  }
  let shared = 0
  for (let i = 0; i < result.face.positions.length; i += 3) {
    const p = result.face.positions.slice(i, i + 3)
    if (terrainVertices.has(key(p))) {
      assert(Math.abs(terrainVertices.get(key(p)) - p[2]) < 1e-5, 'shared boundary z matches')
      shared++
    }
  }
  assert(shared > 20, 'material boundary contains shared vertices')
  results.push({ grid: n, faceArea: +faceArea.toFixed(3), sharedVertices: shared })
}
console.log(JSON.stringify({ ok: true, results }))
