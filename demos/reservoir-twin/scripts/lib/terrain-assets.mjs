/**
 * 生成底板资产用的地形采样与配色。
 *
 * 3DGS 与 3D Tiles 两种底板必须和场景高程、配色一致，否则切换底板会“跳色”；
 * 这里统一实现一份，脚本和检查用例都引用它。
 */
import { terrainHeight } from '../../common/terrainField.js'

const GRASS = [0x52, 0x63, 0x48]
const DARK = [0x34, 0x4b, 0x3a]
const ROCK = [0x85, 0x86, 0x7b]
const SAND = [0xa2, 0x9b, 0x80]

const clamp = (value, min, max) => Math.min(max, Math.max(min, value))
const lerp = (a, b, t) => a + (b - a) * t
const smooth = (a, b, x) => {
  const t = clamp((x - a) / (b - a), 0, 1)
  return t * t * (3 - 2 * t)
}
function noise(x, z) {
  const hash = (ix, iz) => {
    const n = Math.sin(ix * 127.1 + iz * 311.7) * 43758.5453
    return n - Math.floor(n)
  }
  const ix = Math.floor(x)
  const iz = Math.floor(z)
  const u = smooth(0, 1, x - ix)
  const v = smooth(0, 1, z - iz)
  return lerp(lerp(hash(ix, iz), hash(ix + 1, iz), u), lerp(hash(ix, iz + 1), hash(ix + 1, iz + 1), u), v)
}

function hash2(x, z) {
  const n = Math.sin(x * 127.1 + z * 311.7) * 43758.5453
  return n - Math.floor(n)
}

export function slopeAt(x, z) {
  return Math.hypot(terrainHeight(x + 2, z) - terrainHeight(x - 2, z), terrainHeight(x, z + 2) - terrainHeight(x, z - 2)) / 4
}

/** 与地形顶点色同一套规则：草→暗草→岩石→砂岸，再叠一点噪声抖动。 */
export function colorAt(x, z, height = terrainHeight(x, z)) {
  const slope = slopeAt(x, z)
  let r = lerp(GRASS[0], DARK[0], noise(x * 0.013, z * 0.013) * 0.9)
  let g = lerp(GRASS[1], DARK[1], noise(x * 0.013, z * 0.013) * 0.9)
  let b = lerp(GRASS[2], DARK[2], noise(x * 0.013, z * 0.013) * 0.9)
  const rockMix = smooth(0.7, 1.8, slope) * 0.75 + smooth(130, 230, height) * 0.2
  r = lerp(r, ROCK[0], rockMix)
  g = lerp(g, ROCK[1], rockMix)
  b = lerp(b, ROCK[2], rockMix)
  const shore = (1 - smooth(30, 38, height)) * smooth(14, 25, height)
  r = lerp(r, SAND[0], shore * 0.85)
  g = lerp(g, SAND[1], shore * 0.85)
  b = lerp(b, SAND[2], shore * 0.85)
  if (height < 14) {
    r = lerp(r, SAND[0], 0.45)
    g = lerp(g, SAND[1], 0.45)
    b = lerp(b, SAND[2], 0.45)
  }
  const shade = 0.91 + hash2(x, z) * 0.14
  return [clamp(r * shade, 0, 255), clamp(g * shade, 0, 255), clamp(b * shade, 0, 255)].map(Math.round)
}

export function normalAt(x, z) {
  const delta = 1.2
  const dx = terrainHeight(x + delta, z) - terrainHeight(x - delta, z)
  const dz = terrainHeight(x, z + delta) - terrainHeight(x, z - delta)
  // 场景 y 按 elevationToY 放大了 1.6 倍，法线必须用同一比例，否则陡坡看起来过亮。
  const nx = -dx * 1.6 / (2 * delta)
  const ny = 1
  const nz = -dz * 1.6 / (2 * delta)
  const length = Math.hypot(nx, ny, nz) || 1
  return [nx / length, ny / length, nz / length]
}

/** 采样区域网格；返回 [{x, z, y, color}]。 */
export function sampleGrid({ minX, maxX, minZ, maxZ, columns, rows, jitter = 0, skip }) {
  const points = []
  const stepX = (maxX - minX) / (columns - 1)
  const stepZ = (maxZ - minZ) / (rows - 1)
  for (let j = 0; j < rows; j += 1) {
    for (let i = 0; i < columns; i += 1) {
      const jx = jitter ? (hash2(i * 3.7 + j * 1.3, j * 2.1) - 0.5) * stepX * jitter : 0
      const jz = jitter ? (hash2(i * 1.9, j * 4.3 + i) - 0.5) * stepZ * jitter : 0
      const x = minX + i * stepX + jx
      const z = minZ + j * stepZ + jz
      const y = terrainHeight(x, z)
      if (skip && skip(x, z, y)) continue
      points.push({ x, z, y, color: colorAt(x, z, y), stepX, stepZ })
    }
  }
  return points
}
