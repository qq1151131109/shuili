import * as THREE from 'three'
import { SCENE } from './terrain'
import { createSpillMaterial, createFoamMaterial } from './water'
import { createInstruments } from './instruments.js'

// 确定性颗粒、模板色差和雨痕；UV 使用世界尺寸，长坝面不会拉伸成色带。
function createConcreteTexture() {
  const size = 512
  const canvas = document.createElement('canvas')
  canvas.width = canvas.height = size
  const ctx = canvas.getContext('2d')
  const image = ctx.createImageData(size, size)
  let seed = 9173
  const random = () => {
    seed = (Math.imul(seed, 1664525) + 1013904223) >>> 0
    return seed / 4294967296
  }
  for (let y = 0; y < size; y++) {
    for (let x = 0; x < size; x++) {
      const i = (y * size + x) * 4
      const cloud = Math.sin(x * Math.PI * 4 / size) * Math.cos(y * Math.PI * 2 / size) * 3
      const grain = (random() - 0.5) * 18
      const pore = random() > 0.993 ? -25 : 0
      const n = 204 + cloud + grain + pore
      image.data[i] = n + 7
      image.data[i + 1] = n + 4
      image.data[i + 2] = n - 2
      image.data[i + 3] = 255
    }
  }
  ctx.putImageData(image, 0, 0)
  for (let i = 0; i < 54; i++) {
    const x = random() * size
    const y = random() * size
    const length = 15 + random() * 140
    const gradient = ctx.createLinearGradient(0, y, 0, y + length)
    gradient.addColorStop(0, 'rgba(87,78,62,0.11)')
    gradient.addColorStop(1, 'rgba(87,78,62,0)')
    ctx.fillStyle = gradient
    ctx.fillRect(x, y, 1 + random() * 7, length)
  }
  const texture = new THREE.CanvasTexture(canvas)
  texture.wrapS = texture.wrapT = THREE.RepeatWrapping
  texture.colorSpace = THREE.SRGBColorSpace
  texture.anisotropy = 4
  return texture
}

function prismGeometry(profile, xStart, xEnd) {
  const shape = new THREE.Shape()
  shape.moveTo(profile[0][0], profile[0][1])
  for (let i = 1; i < profile.length; i++) shape.lineTo(profile[i][0], profile[i][1])
  shape.closePath()
  const geometry = new THREE.ExtrudeGeometry(shape, {
    depth: Math.abs(xEnd - xStart), bevelEnabled: false, steps: 1,
  })
  geometry.rotateY(-Math.PI / 2)
  geometry.translate(Math.max(xStart, xEnd), 0, 0)
  return geometry
}

// 按面法向投影，每 8 世界单位一张混凝土纹理；适用于坝面和斜坡。
function worldUV(geometry) {
  const p = geometry.getAttribute('position')
  const n = geometry.getAttribute('normal')
  const uv = new Float32Array(p.count * 2)
  for (let i = 0; i < p.count; i++) {
    const nx = Math.abs(n.getX(i))
    const ny = Math.abs(n.getY(i))
    const nz = Math.abs(n.getZ(i))
    uv[i * 2] = (nx > ny && nx > nz ? p.getZ(i) : p.getX(i)) / 8
    uv[i * 2 + 1] = (ny > nx && ny > nz ? p.getZ(i) : p.getY(i)) / 8
  }
  geometry.setAttribute('uv', new THREE.BufferAttribute(uv, 2))
  return geometry
}

/**
 * 重力坝、四孔工作闸门、连续交通桥和下游消能设施。
 * 所有静态构件按材质合并；闸叶、警示灯、水幕单独保留供主场景驱动。
 */
export function createDam() {
  const group = new THREE.Group()
  group.name = 'dam'
  const { crestY, gateSillY, zStart, zCrestEnd, zToe, halfLength, spillHalfWidth } = SCENE.dam
  const texture = createConcreteTexture()
  const concrete = new THREE.MeshStandardMaterial({
    map: texture, bumpMap: texture, bumpScale: 0.045,
    color: '#eee9df', roughness: 0.94, metalness: 0,
  })
  const concreteDark = concrete.clone()
  concreteDark.color.set('#b6b5a9')
  const edgeConcrete = concrete.clone()
  edgeConcrete.color.set('#ddd7c9')
  const jointMat = new THREE.MeshStandardMaterial({ color: '#68695f', roughness: 1 })
  const metal = new THREE.MeshStandardMaterial({ color: '#67777b', roughness: 0.52, metalness: 0.66 })
  const trim = new THREE.MeshStandardMaterial({ color: '#c2c9c4', roughness: 0.44, metalness: 0.55 })
  const asphalt = new THREE.MeshStandardMaterial({ color: '#343a3b', roughness: 0.98 })
  const yellow = new THREE.MeshStandardMaterial({ color: '#e7c66d', roughness: 0.85 })
  const white = new THREE.MeshStandardMaterial({ color: '#e3e0d2', roughness: 0.9 })
  const gateMat = new THREE.MeshStandardMaterial({ color: '#506e73', roughness: 0.48, metalness: 0.62 })
  const windowMat = new THREE.MeshStandardMaterial({
    color: '#344f59', roughness: 0.24, metalness: 0.38,
    emissive: '#294752', emissiveIntensity: 0.12,
  })
  const waterBed = new THREE.MeshStandardMaterial({
    color: '#315953', roughness: 0.32, metalness: 0.12,
    transparent: true, opacity: 0.83, depthWrite: false,
    polygonOffset: true, polygonOffsetFactor: -1, polygonOffsetUnits: -1,
  })

  const batches = new Map()
  const queue = (geometry, material) => {
    if (!batches.has(material)) batches.set(material, [])
    const flat = geometry.index ? geometry.toNonIndexed() : geometry
    if (flat !== geometry) geometry.dispose()
    worldUV(flat)
    batches.get(material).push(flat)
  }
  const box = (name, dimensions, position, material = concrete, rotationX = 0) => {
    const geometry = new THREE.BoxGeometry(...dimensions)
    geometry.rotateX(rotationX)
    geometry.translate(...position)
    queue(geometry, material)
  }
  const prism = (profile, x0, x1, material = concrete) => queue(prismGeometry(profile, x0, x1), material)
  const wings = [[-halfLength, -spillHalfWidth], [spillHalfWidth, halfLength]]
  const wingProfile = [[zStart, -8], [zToe, -8], [zCrestEnd, crestY], [zStart, crestY]]
  const spillProfile = [[zStart, -8], [zToe, -8], [zCrestEnd, gateSillY], [zStart, gateSillY]]
  for (const [x0, x1] of wings) prism(wingProfile, x0, x1)
  prism(spillProfile, -spillHalfWidth, spillHalfWidth, concreteDark)

  // 施工缝贴合上下游坝面；斜面分缝按重力坝断面求交。
  const faceZ = (y) => zToe - (zToe - zCrestEnd) * (y + 8) / (crestY + 8)
  const faceAngle = Math.atan2(zToe - zCrestEnd, crestY + 8)
  for (const [x0, x1] of wings) {
    for (const y of [0, 6.4, 12.8, 19.2, 25.6]) {
      box('upstream-lift-joint', [x1 - x0, 0.075, 0.055], [(x0 + x1) / 2, y, zStart - 0.035], jointMat)
      box('downstream-lift-joint', [x1 - x0, 0.075, 0.07], [(x0 + x1) / 2, y, faceZ(y) + 0.055], jointMat)
    }
    for (let x = Math.ceil(x0 / 16) * 16; x < x1; x += 16) {
      box('upstream-expansion-joint', [0.095, 40, 0.055], [x, 12, zStart - 0.035], jointMat)
      box('downstream-expansion-joint', [0.095, Math.hypot(40, zToe - zCrestEnd), 0.07], [x, 12, (zToe + zCrestEnd) / 2 + 0.05], jointMat, -faceAngle)
    }
    // 墩脚加厚、坝顶压顶和下游排水检修廊道。
    box('toe-plinth', [x1 - x0, 1.3, 2.4], [(x0 + x1) / 2, -2.15, faceZ(-2) + 0.8], concreteDark)
    box('inspection-gallery', [x1 - x0, 0.55, 2.4], [(x0 + x1) / 2, 3, faceZ(3) + 1], edgeConcrete)
    for (let x = x0 + 6; x < x1; x += 12) {
      box('weep-hole', [0.48, 0.28, 0.12], [x, 1.6, faceZ(1.6) + 0.1], jointMat)
      box('drain-stain', [0.26, 1.15, 0.06], [x, 0.85, faceZ(0.85) + 0.075], concreteDark, -faceAngle)
    }
  }

  // 交通桥面跨越全部四孔；行车净宽 8，路肩与人行道分别布置。
  const roadZ = (zStart + zCrestEnd) / 2
  const roadSurfaceY = crestY + 0.16
  for (const [x0, x1] of wings) {
    box('wing-bridge-deck', [x1 - x0, 1.2, 14.6], [(x0 + x1) / 2, crestY - 0.6, roadZ], edgeConcrete)
  }
  // 上游留出闸叶升降槽，闸叶升起不会穿过交通桥或人行道。
  box('central-bridge-deck', [spillHalfWidth * 2, 1.2, 13.05], [0, crestY - 0.6, zCrestEnd - 6.525 - 0.7], edgeConcrete)
  box('continuous-asphalt', [halfLength * 2, 0.16, 8], [0, crestY + 0.08, roadZ], asphalt)
  for (const side of [-1, 1]) {
    box('road-shoulder', [halfLength * 2, 0.14, 1.05], [0, crestY + 0.07, roadZ + side * 4.525], concreteDark)
    if (side < 0) {
      for (const [x0, x1] of wings) box('pedestrian-walk', [x1 - x0, 0.32, 1.9], [(x0 + x1) / 2, crestY + 0.16, roadZ - 6.05], edgeConcrete)
      box('gate-slot-walkway', [spillHalfWidth * 2, 0.32, 0.65], [0, crestY + 0.16, zStart + 2.575], edgeConcrete)
    } else {
      box('pedestrian-walk', [halfLength * 2, 0.32, 1.9], [0, crestY + 0.16, roadZ + 6.05], edgeConcrete)
    }
    box('road-edge-line', [halfLength * 2, 0.018, 0.11], [0, roadSurfaceY + 0.015, roadZ + side * 3.72], white)
    box('curb', [halfLength * 2, 0.38, 0.22], [0, crestY + 0.19, roadZ + side * 5.15], edgeConcrete)
    box('drainage-channel', [halfLength * 2, 0.025, 0.22], [0, roadSurfaceY + 0.018, roadZ + side * 4.25], jointMat)
    for (let x = -halfLength + 5; x < halfLength; x += 12) {
      box('road-drain-grate', [0.85, 0.04, 0.4], [x, roadSurfaceY + 0.035, roadZ + side * 4.25], metal)
      for (let j = -2; j <= 2; j++) {
        box('grate-slot', [0.06, 0.012, 0.32], [x + j * 0.14, roadSurfaceY + 0.062, roadZ + side * 4.25], jointMat)
      }
    }
  }
  for (let x = -halfLength + 3; x < halfLength - 1; x += 6.4) {
    box('center-line', [3.2, 0.018, 0.15], [x, roadSurfaceY + 0.018, roadZ], yellow)
  }
  for (const x of [-spillHalfWidth - 1.2, spillHalfWidth + 1.2]) {
    box('bridge-expansion-joint', [0.12, 0.025, 14], [x, crestY + 0.33, roadZ], jointMat)
  }

  // 栏杆按材质一次合并；控制楼入口处的人行栏杆留出通行口。
  const railing = (x0, x1, y, z) => {
    for (const h of [0.76, 1.48]) box('rail', [x1 - x0, 0.09, 0.09], [(x0 + x1) / 2, y + h, z], trim)
    const count = Math.ceil((x1 - x0) / 3.2)
    for (let i = 0; i <= count; i++) {
      const x = x0 + (x1 - x0) * i / count
      box('railing-post', [0.11, 1.5, 0.11], [x, y + 0.75, z], metal)
      box('post-base', [0.3, 0.1, 0.3], [x, y + 0.05, z], metal)
    }
  }
  railing(-halfLength, halfLength, crestY + 0.32, zStart + 0.85)
  railing(-halfLength, 86, crestY + 0.32, zCrestEnd - 0.85)
  railing(114, halfLength, crestY + 0.32, zCrestEnd - 0.85)
  for (const [x0, x1] of wings) railing(x0, x1, 3.28, faceZ(3) + 2)

  // 两段中部马道沿下游坝面设置，中央 x=-26..26 泄槽始终敞开。
  // 左段中点 x=-98 的观测桩及右段渗压采集箱均由 instruments 创建。
  const benchY = 16
  const benchZ = faceZ(benchY) + 1.6
  for (const [x0, x1] of wings) {
    box('mid-height-bench', [x1 - x0, 0.55, 3.6], [(x0 + x1) / 2, benchY - 0.275, benchZ], edgeConcrete)
    railing(x0, x1, benchY, benchZ + 1.65)
    for (let x = x0 + 6; x < x1; x += 12) {
      prism([[faceZ(benchY - 3), benchY - 3], [benchZ + 1.65, benchY - 0.55], [faceZ(benchY - 0.55), benchY - 0.55]], x - 0.22, x + 0.22, concreteDark)
    }
  }

  const gateCount = 4
  const bayWidth = spillHalfWidth * 2 / gateCount
  const pierWidth = 2.2
  const gateZ = zStart + 1.4
  const deckBottom = crestY - 1.2
  const gateHeight = deckBottom - gateSillY + 0.1
  const gateLeaves = []
  for (let i = 0; i <= gateCount; i++) {
    const x = -spillHalfWidth + bayWidth * i
    box('gate-pier', [pierWidth, crestY - gateSillY, 15.4], [x, (crestY + gateSillY) / 2, roadZ], concrete)
    // 启闭排架在上游人行道上方，车辆从其下方连续通过。
    box('hoist-column', [1.1, 9.1, 1.1], [x, crestY + 4.55, gateZ], concreteDark)
    for (const side of [-1, 1]) {
      box('gate-guide', [0.16, 14.2, 0.3], [x + side * 1.13, gateSillY + 7.1, gateZ], metal)
    }
    box('bridge-crosshead', [3.4, 0.8, 13], [x, deckBottom - 0.4, roadZ + 0.7], concreteDark)
  }
  box('hoist-crossbeam', [spillHalfWidth * 2 + 4.4, 1.05, 3.8], [0, crestY + 9.15, gateZ], concrete)
  box('hoist-maintenance-deck', [spillHalfWidth * 2 + 5, 0.35, 5], [0, crestY + 9.82, gateZ], edgeConcrete)
  railing(-spillHalfWidth - 2.5, spillHalfWidth + 2.5, crestY + 10, gateZ - 2.4)
  railing(-spillHalfWidth - 2.5, spillHalfWidth + 2.5, crestY + 10, gateZ + 2.4)
  // 靠边墩的启闭机检修爬梯，避开车道及门叶运动空间。
  const ladderX = spillHalfWidth + 1.7
  for (const side of [-1, 1]) box('hoist-ladder-stringer', [0.09, 10.7, 0.1], [ladderX + side * 0.48, crestY + 5.35, gateZ - 0.65], metal)
  for (let y = crestY + 0.5; y <= crestY + 10; y += 0.48) box('hoist-ladder-rung', [1.05, 0.075, 0.12], [ladderX, y, gateZ - 0.65], trim)
  for (let i = 0; i < gateCount; i++) {
    const x = -spillHalfWidth + bayWidth * (i + 0.5)
    const clearWidth = bayWidth - pierWidth - 0.12
    const leaf = new THREE.Mesh(new THREE.BoxGeometry(clearWidth, gateHeight, 0.7), gateMat)
    leaf.name = `gate-leaf-${i + 1}`
    leaf.position.set(x, gateSillY + gateHeight / 2, gateZ)
    leaf.userData.baseY = leaf.position.y
    leaf.userData.height = gateHeight
    leaf.castShadow = leaf.receiveShadow = true
    // 闸叶背部加劲肋同闸叶合并，沿用主场景 position.y = baseY + opening * 5.2。
    const parts = [leaf.geometry.toNonIndexed()]
    leaf.geometry.dispose()
    const rib = (dimensions, position) => {
      const g = new THREE.BoxGeometry(...dimensions).toNonIndexed()
      g.translate(...position)
      parts.push(g)
    }
    for (let j = 0; j <= 4; j++) rib([clearWidth, 0.22, 0.45], [0, -gateHeight / 2 + 0.25 + j * (gateHeight - 0.5) / 4, 0.5])
    for (const side of [-1, 1]) rib([0.2, gateHeight, 0.45], [side * clearWidth * 0.32, 0, 0.5])
    leaf.geometry = mergeParts(parts)
    group.add(leaf)
    gateLeaves.push(leaf)
    box('hoist-housing', [3.4, 1.9, 2.7], [x, crestY + 11, gateZ], gateMat)
    box('hoist-cover', [3.7, 0.18, 3], [x, crestY + 12.04, gateZ], trim)
    box('hoist-motor', [1.35, 0.85, 1.35], [x + 2.3, crestY + 10.6, gateZ], metal)
    // 吊杆下端隐藏在门叶内，上端伸入启闭梁；闸门抬升时始终保持连接。
    box('gate-lifting-rod', [0.13, 12.8, 0.13], [x, crestY + 2.4, gateZ], trim)
  }

  const beacons = []
  for (const x of [-spillHalfWidth - 1, spillHalfWidth + 1]) {
    box('beacon-base', [0.6, 0.65, 0.6], [x, crestY + 10.35, gateZ], metal)
    const beacon = new THREE.Mesh(
      new THREE.SphereGeometry(0.38, 10, 8),
      new THREE.MeshStandardMaterial({ color: '#ed6550', emissive: '#e54228', emissiveIntensity: 1.4 }),
    )
    beacon.position.set(x, crestY + 10.9, gateZ)
    beacon.name = 'gate-warning-beacon'
    group.add(beacon)
    beacons.push(beacon)
  }

  // 控制楼在下游独立挑台上，距车道边缘约 10 世界单位；支墩落到坝坡。
  const bx = 100
  const bz = 82
  const platformTop = crestY + 0.32
  box('control-platform', [28, 1.1, 18], [bx, platformTop - 0.55, bz], concrete)
  for (const x of [89, 100, 111]) {
    for (const z of [79, 88]) {
      const supportBottom = (zToe - z) / (zToe - zCrestEnd) * (crestY + 8) - 8
      const top = platformTop - 1.1
      box('platform-pier', [1.5, Math.max(0.6, top - supportBottom), 1.5], [x, (top + supportBottom) / 2, z], concreteDark)
    }
  }
  box('control-building', [20, 7.2, 10], [bx, platformTop + 3.6, bz + 0.8], concrete)
  box('control-building-plinth', [20.5, 0.6, 10.5], [bx, platformTop + 0.3, bz + 0.8], concreteDark)
  box('flat-roof', [21.4, 0.35, 11.4], [bx, platformTop + 7.4, bz + 0.8], edgeConcrete)
  for (const side of [-1, 1]) {
    const z = bz + 0.8 + side * 5.06
    for (const level of [2.1, 5.1]) {
      for (let j = 0; j < 7; j++) {
        const x = bx - 8.1 + j * 2.7
        box('facade-window', [2.25, 1.65, 0.13], [x, platformTop + level, z], windowMat)
        box('window-mullion', [0.075, 1.72, 0.17], [x, platformTop + level, z + side * 0.08], trim)
        for (const dy of [-0.88, 0.88]) box('window-frame', [2.38, 0.09, 0.2], [x, platformTop + level + dy, z + side * 0.08], trim)
      }
    }
    box('facade-floor-band', [20.25, 0.2, 0.25], [bx, platformTop + 3.5, z], concreteDark)
    box('roof-parapet', [21.4, 0.55, 0.2], [bx, platformTop + 7.83, bz + 0.8 + side * 5.55], edgeConcrete)
  }
  for (const side of [-1, 1]) {
    const x = bx + side * 10.07
    for (const y of [2.1, 5.1]) {
      for (const z of [bz - 1.7, bz + 2.8]) {
        box('side-window', [0.15, 1.65, 2.8], [x, platformTop + y, z], windowMat)
        box('side-window-mullion', [0.22, 1.72, 0.08], [x + side * 0.03, platformTop + y, z], trim)
      }
    }
    box('roof-edge', [0.2, 0.55, 11.4], [bx + side * 10.6, platformTop + 7.83, bz + 0.8], edgeConcrete)
    box('downpipe', [0.15, 7.2, 0.15], [bx + side * 9.7, platformTop + 3.6, bz + 5.98], metal)
    box('roof-vent', [1.8, 0.9, 1.3], [bx + side * 5, platformTop + 8, bz + 1], metal)
  }
  box('entrance-door', [1.9, 2.65, 0.17], [bx + 7, platformTop + 1.33, bz - 4.3], metal)
  box('entrance-canopy', [3.4, 0.16, 2], [bx + 7, platformTop + 3, bz - 4.9], trim)
  railing(86, 114, platformTop, 90.5)
  for (const x of [86.3, 113.7]) {
    for (const h of [0.76, 1.48]) box('platform-side-rail', [0.09, 0.09, 17], [x, platformTop + h, bz], trim)
    for (let z = 74; z <= 90; z += 3.2) box('platform-side-post', [0.11, 1.5, 0.11], [x, platformTop + 0.75, z], metal)
  }

  // 两侧检修阶梯贴着坝坡，从坝顶落至下游廊道，每 12 级设平台。
  const stairsX = [-spillHalfWidth - 6.2, spillHalfWidth + 6.2]
  const steps = 60
  const stairRise = (crestY + 0.32 - 3.28) / steps
  const stairStartZ = zCrestEnd + 0.9
  const stairEndZ = faceZ(3) + 1.2
  for (const x of stairsX) {
    for (let i = 0; i < steps; i++) {
      const t = (i + 0.5) / steps
      const y = crestY + 0.32 - (i + 1) * stairRise
      const z = stairStartZ + t * (stairEndZ - stairStartZ)
      box('maintenance-stair', [2.8, 0.38, (stairEndZ - stairStartZ) / steps + 0.07], [x, y - 0.19, z], edgeConcrete)
      if (i % 12 === 11) box('stair-landing', [3.6, 0.35, 1.3], [x, y - 0.175, z + 0.4], concrete)
    }
    for (const side of [-1, 1]) {
      const deltaY = crestY + 0.32 - 3.28
      const deltaZ = stairEndZ - stairStartZ
      box('stair-handrail', [0.1, 0.1, Math.hypot(deltaY, deltaZ)], [x + side * 1.5, (crestY + 0.32 + 3.28) / 2 + 1.35, (stairStartZ + stairEndZ) / 2], trim, Math.atan2(deltaY, deltaZ))
      for (let i = 0; i <= 12; i++) {
        const t = i / 12
        box('stair-rail-post', [0.1, 1.35, 0.1], [x + side * 1.5, crestY + 0.32 - t * deltaY + 0.675, stairStartZ + t * deltaZ], metal)
      }
    }
  }

  // 泄槽顶面严格通过 (z74,y22.4) -> (z104,y-2)，不再潜入 y-6。
  const chuteEndZ = 104
  const chuteEndY = -2
  const dz = chuteEndZ - zCrestEnd
  const dy = gateSillY - chuteEndY
  const slopeLength = Math.hypot(dz, dy)
  const slopeAngle = Math.atan2(dy, dz)
  const normal = new THREE.Vector3(0, Math.cos(slopeAngle), Math.sin(slopeAngle))
  const chuteCenter = new THREE.Vector3(0, (gateSillY + chuteEndY) / 2, (zCrestEnd + chuteEndZ) / 2)
  const slabCenter = chuteCenter.clone().addScaledVector(normal, -0.45)
  box('spillway-chute', [spillHalfWidth * 2, 0.9, slopeLength], slabCenter.toArray(), concreteDark, slopeAngle)
  for (const side of [-1, 1]) {
    const wallCenter = chuteCenter.clone().addScaledVector(normal, 1.3)
    wallCenter.x = side * (spillHalfWidth - 0.55)
    box('chute-retaining-wall', [1.1, 2.6, slopeLength], wallCenter.toArray(), concrete, slopeAngle)
  }
  // 三道低导流坎形成四条独立流带，并与闸墩中心对齐。
  for (let i = 1; i < gateCount; i++) {
    const center = chuteCenter.clone().addScaledVector(normal, 0.4)
    center.x = -spillHalfWidth + i * bayWidth
    box('chute-flow-divider', [0.48, 0.8, slopeLength], center.toArray(), edgeConcrete, slopeAngle)
  }
  const spillMaterial = createSpillMaterial()
  // 一个网格四个不相连条带，每股独立 UV；着色器仍由 water.js 和主场景负责。
  const streams = []
  const streamWidth = bayWidth - pierWidth - 0.9
  for (let i = 0; i < gateCount; i++) {
    const x = -spillHalfWidth + bayWidth * (i + 0.5)
    const stream = new THREE.PlaneGeometry(streamWidth, slopeLength, 1, 24).toNonIndexed()
    stream.rotateX(-Math.PI / 2 + slopeAngle)
    stream.translate(x, chuteCenter.y + normal.y * 0.16, chuteCenter.z + normal.z * 0.16)
    streams.push(stream)
  }
  const cascade = new THREE.Mesh(mergeParts(streams), spillMaterial)
  cascade.name = 'four-spillway-streams'
  cascade.renderOrder = 3
  group.add(cascade)

  // 104..108 为跌坎过渡，消力池主体 108..132；底板顶标高 -3.5。
  const basinHalfWidth = spillHalfWidth + 4
  prism([[104, -4.3], [108, -4.3], [108, -3.5], [104, -2]], -spillHalfWidth, spillHalfWidth, concreteDark)
  box('stilling-basin-floor', [basinHalfWidth * 2, 0.8, 24], [0, -3.9, 120], concreteDark)
  box('river-outlet-apron', [basinHalfWidth * 2, 0.65, 9], [0, -3.825, 136.5], concreteDark)
  for (const side of [-1, 1]) {
    const x = side * (basinHalfWidth - 0.65)
    box('basin-retaining-wall', [1.3, 4.3, 28], [x, -1.35, 118], concrete)
    box('basin-wall-coping', [1.65, 0.22, 28], [x, 0.91, 118], edgeConcrete)
    box('basin-service-walk', [2.1, 0.35, 24], [side * (basinHalfWidth + 0.4), 0.85, 120], concreteDark)
    railing(side < 0 ? -basinHalfWidth - 1.4 : basinHalfWidth + 0.3, side < 0 ? -basinHalfWidth - 0.3 : basinHalfWidth + 1.4, 1.03, 108)
    // 侧墙扶手沿水流方向，出口保持敞开，水面与下游河道衔接。
    for (const h of [0.76, 1.48]) box('basin-longitudinal-rail', [0.09, 0.09, 24], [side * (basinHalfWidth + 1.35), 1.03 + h, 120], trim)
    for (let z = 108; z <= 132; z += 3) box('basin-rail-post', [0.11, 1.5, 0.11], [side * (basinHalfWidth + 1.35), 1.78, z], metal)
  }
  for (let x = -21; x <= 21; x += 6) box('energy-dissipation-block', [1.8, 1.1, 1.5], [x, -2.95, 118], concrete)
  box('submerged-end-sill', [basinHalfWidth * 2 - 2.6, 0.55, 0.9], [0, -3.225, 131.4], concrete)
  const pool = new THREE.Mesh(new THREE.PlaneGeometry(basinHalfWidth * 2 - 2.6, 33), waterBed)
  pool.rotation.x = -Math.PI / 2
  pool.position.set(0, -1.1, 124.5)
  pool.renderOrder = 2
  pool.name = 'stilling-basin-water'
  group.add(pool)
  const foamMaterial = createFoamMaterial()
  const foam = new THREE.Mesh(new THREE.PlaneGeometry(spillHalfWidth * 2 - 2, 19), foamMaterial)
  foam.rotation.x = -Math.PI / 2
  foam.position.set(0, -1.065, 118.5)
  foam.name = 'stilling-basin-foam'
  foam.renderOrder = 4
  group.add(foam)

  // 168..190m 始终复用同一高程映射；188m 以上仅为超坝顶危险演示量程。
  const minElevation = 168
  const maxElevation = 190
  const gaugeWidth = 4.8
  const gaugeCanvas = document.createElement('canvas')
  gaugeCanvas.width = 768
  gaugeCanvas.height = 4096
  const ctx = gaugeCanvas.getContext('2d')
  ctx.fillStyle = '#f5efdc'
  ctx.fillRect(0, 0, gaugeCanvas.width, gaugeCanvas.height)
  const gaugeBottom = SCENE.elevationToY(minElevation)
  const gaugeTop = SCENE.elevationToY(maxElevation)
  const gaugeHeight = gaugeTop - gaugeBottom
  const pixelY = (elevation) => (gaugeTop - SCENE.elevationToY(elevation)) / gaugeHeight * gaugeCanvas.height
  const dangerHeight = pixelY(SCENE.yToElevation(crestY))
  ctx.fillStyle = '#f0b5a0'
  ctx.fillRect(0, 0, gaugeCanvas.width, dangerHeight)
  ctx.strokeStyle = '#5b5143'
  ctx.lineWidth = 8
  ctx.strokeRect(4, 4, gaugeCanvas.width - 8, gaugeCanvas.height - 8)
  for (let tick = 0; tick <= Math.round((maxElevation - minElevation) * 5); tick++) {
    const elevation = minElevation + tick / 5
    const major = tick % 5 === 0
    const y = pixelY(elevation)
    ctx.fillStyle = elevation >= 188 || (major && Math.round(elevation) % 5 === 0) ? '#943025' : '#263932'
    ctx.fillRect(major ? 360 : 535, Math.max(0, Math.min(gaugeCanvas.height - 7, y - 3)), major ? 380 : 205, major ? 10 : 5)
    if (major) {
      ctx.font = '700 116px Menlo, monospace'
      ctx.textAlign = 'left'
      ctx.textBaseline = 'middle'
      ctx.fillText(String(Math.round(elevation)), 22, Math.max(64, Math.min(gaugeCanvas.height - 64, y)))
    }
  }
  const gaugeTexture = new THREE.CanvasTexture(gaugeCanvas)
  gaugeTexture.colorSpace = THREE.SRGBColorSpace
  gaugeTexture.anisotropy = 8
  const gauge = new THREE.Mesh(
    new THREE.PlaneGeometry(gaugeWidth, gaugeHeight),
    new THREE.MeshStandardMaterial({ map: gaugeTexture, roughness: 0.85, side: THREE.DoubleSide }),
  )
  gauge.name = 'elevation-gauge-168-190m'
  gauge.position.set(-58, (gaugeBottom + gaugeTop) / 2, zStart - 0.2)
  gauge.rotation.y = Math.PI
  gauge.userData = {
    minElevation, maxElevation, width: gaugeWidth, bottomY: gaugeBottom, topY: gaugeTop,
    crestElevation: SCENE.yToElevation(crestY),
    elevationToY: SCENE.elevationToY, yToElevation: SCENE.yToElevation,
    description: '上游坝面模拟水尺；188m 以上红色区域为超坝顶危险演示量程，支架延伸，非设计。',
  }
  group.add(gauge)
  // 水尺背板和上延支架位于尺面之后；支架落到坝顶，不遮挡从上游观察的数字。
  box('upstream-gauge-backing', [gaugeWidth + 0.18, gaugeHeight + 0.12, 0.07], [-58, (gaugeBottom + gaugeTop) / 2, zStart - 0.115], edgeConcrete)
  for (const dx of [-2.6, 2.6]) {
    box('gauge-extension-bracket', [0.16, gaugeTop - crestY + 0.9, 0.16], [-58 + dx, (gaugeTop + crestY) / 2 + 0.2, zStart + 0.15], metal)
    box('gauge-extension-crest-foot', [0.5, 0.15, 1.3], [-58 + dx, crestY + 0.075, zStart + 0.45], metal)
    box('gauge-wall-spacer', [0.16, 0.16, 0.45], [-58 + dx, crestY + 0.65, zStart - 0.025], metal)
  }
  box('gauge-extension-crossbar', [5.5, 0.16, 0.16], [-58, gaugeTop + 0.5, zStart + 0.15], metal)
  const warningCanvas = document.createElement('canvas')
  warningCanvas.width = 1024
  warningCanvas.height = 160
  const warningCtx = warningCanvas.getContext('2d')
  warningCtx.fillStyle = '#7e3026'
  warningCtx.fillRect(0, 0, 1024, 160)
  warningCtx.fillStyle = '#fff1da'
  warningCtx.font = '700 64px "PingFang SC", "Microsoft YaHei", sans-serif'
  warningCtx.textAlign = 'center'
  warningCtx.textBaseline = 'middle'
  warningCtx.fillText('超坝顶危险量程 · 模拟示意', 512, 80)
  const warningTexture = new THREE.CanvasTexture(warningCanvas)
  warningTexture.colorSpace = THREE.SRGBColorSpace
  const gaugeWarning = new THREE.Mesh(new THREE.PlaneGeometry(10.4, 1.6), new THREE.MeshStandardMaterial({ map: warningTexture, side: THREE.DoubleSide, roughness: 0.85 }))
  gaugeWarning.name = 'gauge-above-crest-danger-range-illustrative'
  gaugeWarning.position.set(-58, gaugeTop + 1.3, zStart - 0.21)
  gaugeWarning.rotation.y = Math.PI
  group.add(gaugeWarning)

  // 消力池末端贴壁尾水尺，避开四股水幕；位置及锚固仅为模拟示意。
  const tailMin = 166
  const tailMax = 168.5
  const tailBottom = SCENE.elevationToY(tailMin)
  const tailTop = SCENE.elevationToY(tailMax)
  const tailHeight = tailTop - tailBottom
  const tailWidth = 2.4
  const tailCanvas = document.createElement('canvas')
  tailCanvas.width = 768
  tailCanvas.height = 1536
  const tailCtx = tailCanvas.getContext('2d')
  tailCtx.fillStyle = '#f5efdc'
  tailCtx.fillRect(0, 0, tailCanvas.width, tailCanvas.height)
  tailCtx.strokeStyle = '#5b5143'
  tailCtx.lineWidth = 8
  tailCtx.strokeRect(4, 4, tailCanvas.width - 8, tailCanvas.height - 8)
  for (let tick = 0; tick <= 25; tick++) {
    const elevation = tailMin + tick / 10
    const y = (tailTop - SCENE.elevationToY(elevation)) / tailHeight * tailCanvas.height
    const major = tick % 2 === 0 || tick === 25
    const integer = tick % 10 === 0
    tailCtx.fillStyle = integer ? '#943025' : '#263932'
    tailCtx.fillRect(major ? 390 : 550, Math.max(0, Math.min(tailCanvas.height - 7, y - 3)), major ? 350 : 190, major ? 8 : 5)
    if (major) {
      tailCtx.font = '700 88px Menlo, monospace'
      tailCtx.textAlign = 'left'
      tailCtx.textBaseline = 'middle'
      tailCtx.fillText(elevation.toFixed(1), 22, Math.max(34, Math.min(tailCanvas.height - 34, y)))
    }
  }
  const tailTexture = new THREE.CanvasTexture(tailCanvas)
  tailTexture.colorSpace = THREE.SRGBColorSpace
  tailTexture.anisotropy = 8
  const tailwaterGauge = new THREE.Mesh(
    new THREE.PlaneGeometry(tailWidth, tailHeight),
    new THREE.MeshStandardMaterial({ map: tailTexture, roughness: 0.85, side: THREE.DoubleSide }),
  )
  tailwaterGauge.name = 'tailwater-gauge-166-168.5m'
  tailwaterGauge.rotation.y = Math.PI / 2
  tailwaterGauge.position.set(-28.62, (tailBottom + tailTop) / 2, 125)
  tailwaterGauge.userData = {
    minElevation: tailMin, maxElevation: tailMax, width: tailWidth, bottomY: tailBottom, topY: tailTop,
    minorStep: 0.1, majorStep: 0.2,
    elevationToY: SCENE.elevationToY, yToElevation: SCENE.yToElevation,
    description: '消力池末端尾水示意水尺；贴左侧内壁锚固，静态位置非现场设计。',
  }
  group.add(tailwaterGauge)
  // 左池壁内侧为 x=-28.7；背板嵌入池壁，四个锚栓穿过背板固定。
  const tailwaterGaugeBacking = new THREE.Mesh(new THREE.BoxGeometry(0.12, tailHeight + 0.12, tailWidth + 0.16), metal)
  tailwaterGaugeBacking.name = 'tailwater-gauge-wall-backing'
  tailwaterGaugeBacking.position.set(-28.73, (tailBottom + tailTop) / 2, 125)
  group.add(tailwaterGaugeBacking)
  const tailwaterGaugeAnchors = new THREE.Group()
  tailwaterGaugeAnchors.name = 'tailwater-gauge-wall-anchors'
  for (const y of [tailBottom + 0.16, tailTop - 0.16]) {
    for (const z of [123.87, 126.13]) {
      const bolt = new THREE.Mesh(new THREE.CylinderGeometry(0.055, 0.055, 0.24, 6), trim)
      bolt.rotation.z = Math.PI / 2
      bolt.position.set(-28.73, y, z)
      tailwaterGaugeAnchors.add(bolt)
    }
  }
  group.add(tailwaterGaugeAnchors)

  const instruments = createInstruments()
  group.add(instruments.group)

  // 每种静态材质仅一个 mesh，无 geometry groups / 多材质额外 draw call。
  for (const [material, parts] of batches) {
    const mesh = new THREE.Mesh(mergeParts(parts), material)
    mesh.name = `dam-static-${material === concrete ? 'concrete' : material.uuid}`
    mesh.castShadow = true
    mesh.receiveShadow = true
    group.add(mesh)
  }
  group.userData.staticBatchCount = batches.size
  group.userData.waterLevels = { chuteEndY, chuteEndZ, basinFloorY: -3.5, basinWaterY: -1.1, basinStartZ: 108, basinEndZ: 132 }
  group.userData.midBench = { y: benchY, z: benchZ, wings, description: '中部马道示意，分左右非溢流坝段，中央泄槽留空。' }
  return { group, gateLeaves, spillMaterial, foamMaterial, pool, foam, beacons, gauge, gaugeWarning, tailwaterGauge, tailwaterGaugeBacking, tailwaterGaugeAnchors, instruments }
}

// 输入已展开三角形，保留独立水幕 UV / 门叶局部坐标，完成后释放临时几何。
function mergeParts(parts) {
  const result = new THREE.BufferGeometry()
  for (const name of ['position', 'normal', 'uv']) {
    const itemSize = name === 'uv' ? 2 : 3
    const count = parts.reduce((sum, part) => sum + part.getAttribute(name).array.length, 0)
    const data = new Float32Array(count)
    let offset = 0
    for (const part of parts) {
      const array = part.getAttribute(name).array
      data.set(array, offset)
      offset += array.length
    }
    result.setAttribute(name, new THREE.BufferAttribute(data, itemSize))
  }
  result.computeBoundingBox()
  result.computeBoundingSphere()
  for (const part of parts) part.dispose()
  return result
}
