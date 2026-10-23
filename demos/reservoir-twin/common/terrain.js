import * as THREE from 'three'

/**
 * 场景基准（演示用，非真实工程坐标）：
 * 高程 168.00 m -> 世界 y = 0；每 1 m 高程 = 1.6 世界单位。
 * 坝顶 188.00 m -> y = 32；汛限 185.00 m -> y = 27.2；溢洪道堰顶 185.60 m -> y = 28.16。
 */
export const SCENE = {
  datumElevation: 168,
  metersPerUnit: 1.6,
  elevationToY: (elevation) => (elevation - 168) * 1.6,
  yToElevation: (y) => y / 1.6 + 168,
  reservoir: {
    name: '青山水库',
    crestElevation: 188,
    floodLimit: 185,
    normalPool: 183.5,
    deadLevel: 168,
    spillwayCrest: 185.6,
  },
  dam: {
    crestY: 32,
    spillCrestY: 28.16,
    gateSillY: 22.4,
    zStart: 58,
    zCrestEnd: 74,
    zToe: 96,
    halfLength: 170,
    spillHalfWidth: 26,
  },
  water: {
    lakeCenterZ: -180,
    lakeLength: 480,
    lakeWidth: 620,
    riverCenterZ: 258,
    riverLength: 300,
    riverWidth: 150,
    riverY: -1.2,
  },
}

/** 确定性伪噪声（不需要外部贴图，刷新后地形一致） */
function waveNoise(x, z) {
  return (
    6.0 * Math.sin(x * 0.013 + 1.7) * Math.cos(z * 0.011 - 0.4) +
    3.0 * Math.sin(x * 0.031 - 2.1) * Math.sin(z * 0.027 + 1.2) +
    1.2 * Math.sin(x * 0.071 + 0.6) * Math.cos(z * 0.063 + 1.9)
  )
}

/** 地形高度场：河谷 + 库区盆地 + 上游封口山体 + 下游河道 */
export function terrainHeight(x, z) {
  const ax = Math.abs(x)
  let h = 4 + ax * ax * 0.00075
  h += waveNoise(x, z)
  h += 2.2 * Math.sin(x * 0.043 + 0.9) * Math.cos(z * 0.037 - 1.4)
  h += 0.9 * Math.sin(x * 0.11 - 0.6) * Math.cos(z * 0.097 + 0.3)
  h += 0.35 * Math.sin(x * 0.27 + 1.2) * Math.sin(z * 0.23 - 0.8)

  // 库区盆地（坝上游侧的碗状洼地）
  h -= 26 * Math.exp(-((x / 165) ** 2 + ((z + 120) / 155) ** 2))

  // 上游封口山体（平滑抬升，形成库尾）
  if (z < -290) {
    const up = Math.min(1, (-z - 290) / 90)
    h += 95 * up * up
  }

  // 下游河谷（坝后泄流通道）
  if (z > SCENE.dam.zToe) {
    h -= 8.5 * Math.exp(-((x / 45) ** 2)) * Math.min(1, (z - SCENE.dam.zToe) / 40)
  }

  // 坝肩基岩抬升，让坝体两端嵌入山体
  h += 12 * Math.exp(-(((z - 78) / 34) ** 2)) * Math.min(1, Math.max(0, (ax - 120) / 60))

  return h
}

const PALETTE = {
  deep: new THREE.Color('#22362d'),
  shoreA: new THREE.Color('#585641'),
  shoreB: new THREE.Color('#7c7357'),
  grassLow: new THREE.Color('#31492b'),
  grassHigh: new THREE.Color('#5f7a43'),
  rockLow: new THREE.Color('#63604f'),
  rockHigh: new THREE.Color('#7e7a6b'),
  lightRock: new THREE.Color('#97927f'),
  cliff: new THREE.Color('#545748'),
}

function terrainColor(h, slope, variant) {
  const c = new THREE.Color()
  if (h < 1) {
    c.copy(PALETTE.deep).lerp(PALETTE.shoreA, THREE.MathUtils.clamp((h + 9) / 10, 0, 1))
  } else if (h < 7) {
    c.copy(PALETTE.shoreA).lerp(PALETTE.shoreB, (h - 1) / 6)
  } else if (h < 10) {
    c.copy(PALETTE.shoreB).lerp(PALETTE.grassLow, (h - 7) / 3)
  } else if (h < 52) {
    c.copy(PALETTE.grassLow).lerp(PALETTE.grassHigh, (h - 10) / 42)
  } else if (h < 86) {
    c.copy(PALETTE.rockLow).lerp(PALETTE.rockHigh, (h - 52) / 34)
  } else {
    c.copy(PALETTE.rockHigh).lerp(PALETTE.lightRock, THREE.MathUtils.clamp((h - 86) / 60, 0, 1))
  }
  if (slope > 0.85) c.lerp(PALETTE.cliff, THREE.MathUtils.clamp((slope - 0.85) * 0.9, 0, 0.55))
  c.offsetHSL(0, variant * 0.02, variant * 0.05)
  return c
}

/** 生成地形网格（顶点色 + 平滑法线），约 6 万顶点，纯程序化、无贴图依赖 */
export function createTerrain() {
  const width = 800
  const depth = 840
  const segX = 216
  const segZ = 226
  const x0 = -width / 2
  const z0 = -depth / 2

  const positions = new Float32Array((segX + 1) * (segZ + 1) * 3)
  const colors = new Float32Array((segX + 1) * (segZ + 1) * 3)
  const heights = new Float32Array((segX + 1) * (segZ + 1))

  let p = 0
  for (let iz = 0; iz <= segZ; iz++) {
    const z = z0 + (depth * iz) / segZ
    for (let ix = 0; ix <= segX; ix++) {
      const x = x0 + (width * ix) / segX
      const y = terrainHeight(x, z)
      positions[p * 3] = x
      positions[p * 3 + 1] = y
      positions[p * 3 + 2] = z
      heights[p] = y
      p++
    }
  }

  // 用相邻格点高差估算坡度，决定岩石/植被颜色
  const stepX = width / segX
  const stepZ = depth / segZ
  p = 0
  for (let iz = 0; iz <= segZ; iz++) {
    for (let ix = 0; ix <= segX; ix++) {
      const idx = iz * (segX + 1) + ix
      const hL = heights[iz * (segX + 1) + Math.max(0, ix - 1)]
      const hR = heights[iz * (segX + 1) + Math.min(segX, ix + 1)]
      const hD = heights[Math.max(0, iz - 1) * (segX + 1) + ix]
      const hU = heights[Math.min(segZ, iz + 1) * (segX + 1) + ix]
      const slope = Math.hypot((hR - hL) / (2 * stepX), (hU - hD) / (2 * stepZ))
      const x = positions[p * 3]
      const z = positions[p * 3 + 2]
      const variant = Math.sin(x * 0.09 + z * 0.07) * Math.cos(x * 0.033 - z * 0.051)
      const grain = Math.sin(x * 12.9898 + z * 78.233) * 43758.5453
      const speck = (grain - Math.floor(grain)) - 0.5
      const forest = Math.max(0, Math.sin(x * 0.021 + 0.7) * Math.cos(z * 0.017 - 1.1) - 0.25)
      const color = terrainColor(heights[p], slope, variant + speck * 0.6)
      color.offsetHSL(0, forest * 0.04, -forest * 0.035 + Math.sin(heights[p] * 0.42 + variant * 2.4) * 0.016)
      colors[p * 3] = color.r
      colors[p * 3 + 1] = color.g
      colors[p * 3 + 2] = color.b
      p++
    }
  }

  const indices = []
  for (let iz = 0; iz < segZ; iz++) {
    for (let ix = 0; ix < segX; ix++) {
      const a = iz * (segX + 1) + ix
      const b = a + segX + 1
      indices.push(a, b, a + 1, b, b + 1, a + 1)
    }
  }

  const geometry = new THREE.BufferGeometry()
  geometry.setAttribute('position', new THREE.BufferAttribute(positions, 3))
  geometry.setAttribute('color', new THREE.BufferAttribute(colors, 3))
  geometry.setIndex(indices)
  geometry.computeVertexNormals()

  const material = new THREE.MeshStandardMaterial({
    vertexColors: true,
    roughness: 0.96,
    metalness: 0,
    flatShading: false,
  })

  const mesh = new THREE.Mesh(geometry, material)
  mesh.receiveShadow = true
  mesh.name = 'terrain'
  return mesh
}
