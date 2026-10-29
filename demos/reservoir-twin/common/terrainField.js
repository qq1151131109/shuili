/**
 * 纯函数地形场：不依赖 three，浏览器与 Node 资产脚本共用同一套高程。
 *
 * 底板（3DGS/3D Tiles）必须和场景用同一张高程，否则叠加会出现错位；
 * 所以这里只放数学，渲染相关的部分留在 terrain.js。
 */

export const TERRAIN_BOUNDS = { minX: -900, maxX: 900, minZ: -1340, maxZ: 800 }

const clamp = (value, min, max) => Math.min(max, Math.max(min, value))
const lerp = (a, b, t) => a + (b - a) * t
const smooth = (a, b, x) => {
  const t = clamp((x - a) / (b - a), 0, 1)
  return t * t * (3 - 2 * t)
}
const fract = (n) => n - Math.floor(n)

export function hash(x, z) {
  return fract(Math.sin(x * 127.1 + z * 311.7) * 43758.5453)
}

export function noise(x, z) {
  const ix = Math.floor(x)
  const iz = Math.floor(z)
  const u = smooth(0, 1, x - ix)
  const v = smooth(0, 1, z - iz)
  return lerp(lerp(hash(ix, iz), hash(ix + 1, iz), u), lerp(hash(ix, iz + 1), hash(ix + 1, iz + 1), u), v)
}

export function valleyCenter(z) {
  return z < 40 ? Math.sin((z - 40) * 0.006) * 62 * smooth(40, 240, -z) : 0
}

export function terrainHeight(x, z) {
  if (z > 96) {
    const center = Math.sin((z - 100) * 0.009) * 12
    const d = Math.abs(x - center)
    const river = -4.5 + Math.pow(d / (27 + 8 * noise(0, z * 0.015)), 1.9) * 5
    const upland = 15 + noise(x * 0.009, z * 0.009) * 26 + Math.max(0, d - 155) * 0.12
    const bed = lerp(Math.min(river, upland), river, 1 - smooth(100, 135, z))
    const downstream = bed + (noise(x * 0.06, z * 0.06) - 0.5) * Math.min(2, d * 0.03)
    const bank = lerp(terrainHeight(x, 96), downstream, smooth(96, 205, z))
    return (z < 138 && Math.abs(x) < 34 ? Math.min(bank, -4) : bank) + smooth(650, 790, z) * 12
  }
  const center = valleyCenter(z)
  const width = 163 + Math.sin(-z * 0.009) * 32 * smooth(20, 200, -z) + 35 * Math.exp(-(((z + 330) / 130) ** 2))
  const d = Math.abs(x - center)
  const side = Math.pow(d / width, 2.05)
  const valley = -11 + 42 * side
  const mountain = 45 + noise(x * 0.005, z * 0.004) * 140 + noise(x * 0.016, z * 0.012) * 25
  let h = Math.min(valley, mountain)
  const shoreDetail = (noise(x * 0.016, z * 0.016) - 0.5) * 15 + (noise(x * 0.06, z * 0.06) - 0.5) * 2
  h += shoreDetail * smooth(0, 150, 58 - z)
  h += smooth(680, 990, -z) * 105
  h += 28 * Math.exp(-(((x + 245) / 115) ** 2 + ((z + 420) / 190) ** 2))
  h += 42 * Math.exp(-(((x - 340) / 170) ** 2 + ((z + 620) / 170) ** 2))
  if (z > 30) h = lerp(h, Math.min(h, -8 + 43 * Math.pow(Math.abs(x) / 170, 2.3)), smooth(30, 58, z))
  return h
}

export { clamp, lerp, smooth }
