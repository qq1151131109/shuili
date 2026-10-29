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

export const HEIGHT_TEXTURE_MIN = -64
export const HEIGHT_TEXTURE_SPAN = 384

let heightTexture
export function getHeightTexture() {
  if (heightTexture) return heightTexture
  const size = 512
  const bytes = new Uint8Array(size * size * 4)
  for (let j = 0; j < size; j++) for (let i = 0; i < size; i++) {
    const x = TERRAIN_BOUNDS.minX + i / (size - 1) * (TERRAIN_BOUNDS.maxX - TERRAIN_BOUNDS.minX)
    const z = TERRAIN_BOUNDS.minZ + j / (size - 1) * (TERRAIN_BOUNDS.maxZ - TERRAIN_BOUNDS.minZ)
    const n = Math.round(THREE.MathUtils.clamp((terrainHeight(x, z) - HEIGHT_TEXTURE_MIN) / HEIGHT_TEXTURE_SPAN, 0, 1) * 65535)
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

function paintTerrain(geometry, heightAt) {
  const p = geometry.attributes.position
  const colors = new Float32Array(p.count * 3)
  const grass = new THREE.Color('#526348'), dark = new THREE.Color('#344b3a'), rock = new THREE.Color('#85867b'), sand = new THREE.Color('#a29b80')
  for (let i = 0; i < p.count; i++) {
    const x = p.getX(i), z = p.getZ(i), h = heightAt(x, z)
    const slope = Math.hypot(heightAt(x + 2, z) - heightAt(x - 2, z), heightAt(x, z + 2) - heightAt(x, z - 2)) / 4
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
}

export function createTerrain() {
  const width = TERRAIN_BOUNDS.maxX - TERRAIN_BOUNDS.minX, depth = TERRAIN_BOUNDS.maxZ - TERRAIN_BOUNDS.minZ
  const geometry = new THREE.PlaneGeometry(width, depth, 300, 356)
  geometry.rotateX(-Math.PI / 2)
  geometry.translate(0, 0, (TERRAIN_BOUNDS.minZ + TERRAIN_BOUNDS.maxZ) / 2)
  const p = geometry.attributes.position
  for (let i = 0; i < p.count; i++) p.setY(i, terrainHeight(p.getX(i), p.getZ(i)))
  paintTerrain(geometry, terrainHeight)
  const tex = surfaceTexture()
  const material = new THREE.MeshStandardMaterial({ vertexColors: true, map: tex, bumpMap: tex, bumpScale: 0.45, roughness: 0.96 })
  const mesh = new THREE.Mesh(geometry, material)
  mesh.receiveShadow = true
  mesh.name = 'terrain'
  return mesh
}

function loadImage(url) {
  return new Promise((resolve, reject) => {
    const image = new Image()
    image.decoding = 'async'
    image.onload = () => resolve(image)
    image.onerror = () => reject(new Error('DEM 影像加载失败'))
    image.src = url
  })
}

/**
 * 读取 DEM 灰度影像（覆盖 TERRAIN_BOUNDS），生成高程纹理与采样函数。
 * 8 位灰度 → 垂直精度约为 (maxElevation - minElevation) / 255；
 * 只在现场提供了正射/DEM 时使用，不内置也不伪造高程。
 */
export async function loadDem(config) {
  const url = typeof config?.url === 'string' ? config.url.trim() : ''
  if (!url) return null
  const image = await loadImage(url)
  const width = Math.min(2048, image.naturalWidth || image.width)
  const height = Math.min(2048, image.naturalHeight || image.height)
  if (!width || !height) throw new Error('DEM 影像尺寸无效')
  const canvas = document.createElement('canvas')
  canvas.width = width
  canvas.height = height
  const ctx = canvas.getContext('2d', { willReadFrequently: true })
  ctx.drawImage(image, 0, 0, width, height)
  const pixels = ctx.getImageData(0, 0, width, height).data
  const minElevation = Number.isFinite(Number(config.minElevation)) ? Number(config.minElevation) : 0
  const maxElevation = Number.isFinite(Number(config.maxElevation)) ? Number(config.maxElevation) : 1
  const span = (maxElevation - minElevation) || 1
  const flipY = Boolean(config.flipY)
  const size = 512
  const bytes = new Uint8Array(size * size * 4)
  const elevations = new Float32Array(size * size)
  for (let j = 0; j < size; j++) for (let i = 0; i < size; i++) {
    const u = i / (size - 1)
    const v = j / (size - 1)
    const sx = Math.min(width - 1, Math.round(u * (width - 1)))
    const sy = Math.min(height - 1, Math.round((flipY ? 1 - v : v) * (height - 1)))
    const gray = pixels[(sy * width + sx) * 4] / 255
    elevations[j * size + i] = minElevation + gray * span
    const packed = Math.round(gray * 65535)
    const k = (j * size + i) * 4
    bytes[k] = packed >> 8
    bytes[k + 1] = packed & 255
    bytes[k + 3] = 255
  }
  const texture = new THREE.DataTexture(bytes, size, size, THREE.RGBAFormat)
  texture.minFilter = THREE.LinearFilter
  texture.magFilter = THREE.LinearFilter
  texture.needsUpdate = true
  const at = (i, j) => elevations[THREE.MathUtils.clamp(j, 0, size - 1) * size + THREE.MathUtils.clamp(i, 0, size - 1)]
  const sample = (u, v) => {
    const x = THREE.MathUtils.clamp(u, 0, 1) * (size - 1)
    const y = THREE.MathUtils.clamp(flipY ? 1 - v : v, 0, 1) * (size - 1)
    const x0 = Math.floor(x), y0 = Math.floor(y)
    return THREE.MathUtils.lerp(
      THREE.MathUtils.lerp(at(x0, y0), at(x0 + 1, y0), x - x0),
      THREE.MathUtils.lerp(at(x0, y0 + 1), at(x0 + 1, y0 + 1), x - x0),
      y - y0,
    )
  }
  return {
    texture,
    sample,
    minElevation,
    maxElevation,
    label: config.label || 'DEM 高程底板',
    url,
    source: config.source || '',
    note: 'DEM 来自现场提供的高程影像；8 位灰度垂直精度约 '
      + `${((span / 255).toFixed(2))} m，不代表测绘成果精度。`,
    elevationAt(x, z) {
      return sample(
        (x - TERRAIN_BOUNDS.minX) / (TERRAIN_BOUNDS.maxX - TERRAIN_BOUNDS.minX),
        (z - TERRAIN_BOUNDS.minZ) / (TERRAIN_BOUNDS.maxZ - TERRAIN_BOUNDS.minZ),
      )
    },
    dispose() {
      texture.dispose()
    },
  }
}

/** 用 DEM 采样重建地形顶点高度与配色；水面与淹没面随同一张纹理对齐。 */
export function applyDemToTerrain(mesh, dem) {
  if (!mesh || !dem) return
  const p = mesh.geometry.attributes.position
  for (let i = 0; i < p.count; i++) p.setY(i, SCENE.elevationToY(dem.elevationAt(p.getX(i), p.getZ(i))))
  p.needsUpdate = true
  paintTerrain(mesh.geometry, (x, z) => SCENE.elevationToY(dem.elevationAt(x, z)))
  mesh.userData.dem = { label: dem.label, url: dem.url, note: dem.note }
}
