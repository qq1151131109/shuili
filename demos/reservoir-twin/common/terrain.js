import * as THREE from 'three'

export const SCENE = {
  datumElevation: 168,
  elevationToY: (elevation) => (elevation - 168) * 1.6,
  yToElevation: (y) => y / 1.6 + 168,
  reservoir: { name: '青山水库', crestElevation: 188, floodLimit: 185, normalPool: 183.5, deadLevel: 168, spillwayCrest: 185.6 },
  dam: { crestY: 32, spillCrestY: 28.16, gateSillY: 22.4, zStart: 58, zCrestEnd: 74, zToe: 96, halfLength: 170, spillHalfWidth: 26 },
  water: { lakeCenterZ: -461, lakeLength: 1038, lakeWidth: 850, riverCenterZ: 451, riverLength: 710, riverWidth: 210, riverY: -1.1 },
}

export const TERRAIN_BOUNDS = { minX: -900, maxX: 900, minZ: -1340, maxZ: 800 }
const smooth = (a, b, x) => { const t = THREE.MathUtils.clamp((x - a) / (b - a), 0, 1); return t * t * (3 - 2 * t) }
const fract = (n) => n - Math.floor(n)
function hash(x, z) { return fract(Math.sin(x * 127.1 + z * 311.7) * 43758.5453) }
export function noise(x, z) {
  const ix = Math.floor(x), iz = Math.floor(z)
  const u = smooth(0, 1, x - ix), v = smooth(0, 1, z - iz)
  return THREE.MathUtils.lerp(THREE.MathUtils.lerp(hash(ix, iz), hash(ix + 1, iz), u), THREE.MathUtils.lerp(hash(ix, iz + 1), hash(ix + 1, iz + 1), u), v)
}
export function valleyCenter(z) { return z < 40 ? Math.sin((z - 40) * 0.006) * 62 * smooth(40, 240, -z) : 0 }

export function terrainHeight(x, z) {
  if (z > 96) {
    const center = Math.sin((z - 100) * 0.009) * 12
    const d = Math.abs(x - center)
    const river = -4.5 + Math.pow(d / (27 + 8 * noise(0, z * 0.015)), 1.9) * 5
    const upland = 15 + noise(x * 0.009, z * 0.009) * 26 + Math.max(0, d - 155) * 0.12
    const bed = THREE.MathUtils.lerp(Math.min(river, upland), river, 1 - smooth(100, 135, z))
    const downstream = bed + (noise(x * 0.06, z * 0.06) - 0.5) * Math.min(2, d * 0.03)
    const bank = THREE.MathUtils.lerp(terrainHeight(x, 96), downstream, smooth(96, 205, z))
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
  // A low ridge closes the lake well inside the water mesh's upstream boundary.
  h += smooth(680, 990, -z) * 105
  h += 28 * Math.exp(-(((x + 245) / 115) ** 2 + ((z + 420) / 190) ** 2))
  h += 42 * Math.exp(-(((x - 340) / 170) ** 2 + ((z + 620) / 170) ** 2))
  if (z > 30) h = THREE.MathUtils.lerp(h, Math.min(h, -8 + 43 * Math.pow(Math.abs(x) / 170, 2.3)), smooth(30, 58, z))
  return h
}

let heightTexture
export function getHeightTexture() {
  if (heightTexture) return heightTexture
  const size = 512
  const bytes = new Uint8Array(size * size * 4)
  for (let j = 0; j < size; j++) for (let i = 0; i < size; i++) {
    const x = TERRAIN_BOUNDS.minX + i / (size - 1) * (TERRAIN_BOUNDS.maxX - TERRAIN_BOUNDS.minX)
    const z = TERRAIN_BOUNDS.minZ + j / (size - 1) * (TERRAIN_BOUNDS.maxZ - TERRAIN_BOUNDS.minZ)
    const n = Math.round(THREE.MathUtils.clamp((terrainHeight(x, z) + 64) / 384, 0, 1) * 65535)
    const k = (j * size + i) * 4
    bytes[k] = n >> 8; bytes[k + 1] = n & 255; bytes[k + 3] = 255
  }
  heightTexture = new THREE.DataTexture(bytes, size, size, THREE.RGBAFormat)
  heightTexture.minFilter = THREE.LinearFilter
  heightTexture.magFilter = THREE.LinearFilter
  heightTexture.needsUpdate = true
  return heightTexture
}

function surfaceTexture() {
  const size = 512, canvas = document.createElement('canvas')
  canvas.width = size; canvas.height = size
  const ctx = canvas.getContext('2d'), data = ctx.createImageData(size, size)
  for (let y = 0; y < size; y++) for (let x = 0; x < size; x++) {
    const k = (y * size + x) * 4
    const f = 0.78 + hash(x, y) * 0.22
    data.data[k] = 255 * f; data.data[k + 1] = 255 * f; data.data[k + 2] = 255 * f; data.data[k + 3] = 255
  }
  ctx.putImageData(data, 0, 0)
  const t = new THREE.CanvasTexture(canvas)
  t.wrapS = t.wrapT = THREE.RepeatWrapping
  t.repeat.set(110, 130)
  t.anisotropy = 4
  t.colorSpace = THREE.SRGBColorSpace
  return t
}

export function createTerrain() {
  const width = TERRAIN_BOUNDS.maxX - TERRAIN_BOUNDS.minX, depth = TERRAIN_BOUNDS.maxZ - TERRAIN_BOUNDS.minZ
  const geometry = new THREE.PlaneGeometry(width, depth, 300, 356)
  geometry.rotateX(-Math.PI / 2)
  geometry.translate(0, 0, (TERRAIN_BOUNDS.minZ + TERRAIN_BOUNDS.maxZ) / 2)
  const p = geometry.attributes.position, colors = new Float32Array(p.count * 3)
  const grass = new THREE.Color('#526348'), dark = new THREE.Color('#344b3a'), rock = new THREE.Color('#85867b'), sand = new THREE.Color('#a29b80')
  for (let i = 0; i < p.count; i++) {
    const x = p.getX(i), z = p.getZ(i), h = terrainHeight(x, z)
    p.setY(i, h)
    const slope = Math.hypot(terrainHeight(x + 2, z) - terrainHeight(x - 2, z), terrainHeight(x, z + 2) - terrainHeight(x, z - 2)) / 4
    const c = grass.clone().lerp(dark, noise(x * 0.013, z * 0.013) * 0.9)
    c.lerp(rock, smooth(0.7, 1.8, slope) * 0.75 + smooth(130, 230, h) * 0.2)
    const shore = (1 - smooth(30, 38, h)) * smooth(14, 25, h)
    c.lerp(sand, shore * 0.85)
    if (h < 14) c.lerp(sand, 0.45)
    c.multiplyScalar(0.91 + hash(x, z) * 0.14)
    colors.set([c.r, c.g, c.b], i * 3)
  }
  geometry.setAttribute('color', new THREE.BufferAttribute(colors, 3))
  geometry.computeVertexNormals()
  const tex = surfaceTexture()
  const material = new THREE.MeshStandardMaterial({ vertexColors: true, map: tex, bumpMap: tex, bumpScale: 0.45, roughness: 0.96 })
  const mesh = new THREE.Mesh(geometry, material)
  mesh.receiveShadow = true
  mesh.name = 'terrain'
  return mesh
}
