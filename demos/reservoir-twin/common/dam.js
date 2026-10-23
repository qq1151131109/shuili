import * as THREE from 'three'
import { SCENE } from './terrain'
import { createSpillMaterial, createFoamMaterial } from './water'

function createConcreteTexture() {
  const size = 256
  const canvas = document.createElement('canvas')
  canvas.width = size
  canvas.height = size
  const ctx = canvas.getContext('2d')
  const image = ctx.createImageData(size, size)
  for (let i = 0; i < image.data.length; i += 4) {
    const n = 178 + Math.random() * 26
    image.data[i] = n
    image.data[i + 1] = n + 1
    image.data[i + 2] = n + 2
    image.data[i + 3] = 255
  }
  ctx.putImageData(image, 0, 0)
  // 水平施工缝
  ctx.strokeStyle = 'rgba(120,124,126,0.55)'
  ctx.lineWidth = 2
  for (let y = 32; y < size; y += 64) {
    ctx.beginPath()
    ctx.moveTo(0, y)
    ctx.lineTo(size, y)
    ctx.stroke()
  }
  const texture = new THREE.CanvasTexture(canvas)
  texture.wrapS = THREE.RepeatWrapping
  texture.wrapT = THREE.RepeatWrapping
  texture.repeat.set(0.012, 0.07)
  texture.colorSpace = THREE.SRGBColorSpace
  return texture
}

function prismGeometry(profile, xStart, xEnd) {
  const shape = new THREE.Shape()
  shape.moveTo(profile[0][0], profile[0][1])
  for (let i = 1; i < profile.length; i++) shape.lineTo(profile[i][0], profile[i][1])
  shape.closePath()
  const depth = Math.abs(xEnd - xStart)
  const geometry = new THREE.ExtrudeGeometry(shape, { depth, bevelEnabled: false, steps: 1 })
  // 形状平面 (z,y) 经 rotateY(-90°) 后：shape.x -> world.z，挤出方向 -> world.-x
  geometry.rotateY(-Math.PI / 2)
  geometry.computeVertexNormals()
  return { geometry, offsetX: Math.max(xStart, xEnd) }
}

/**
 * 重力坝 + 4 孔溢洪道 + 闸室 + 坝顶道路 + 控制楼 + 消力池
 * 返回需要逐帧驱动的引用：gateLeaves / spillMaterial / foamMaterial / beacons
 */
export function createDam() {
  const group = new THREE.Group()
  group.name = 'dam'

  const concreteTexture = createConcreteTexture()
  const concrete = new THREE.MeshStandardMaterial({
    map: concreteTexture,
    color: '#a6acaa',
    roughness: 0.92,
    metalness: 0.04,
  })
  const concreteDark = new THREE.MeshStandardMaterial({
    map: concreteTexture,
    color: '#8d9492',
    roughness: 0.94,
    metalness: 0.03,
  })
  const metal = new THREE.MeshStandardMaterial({ color: '#7d878c', roughness: 0.45, metalness: 0.65 })
  const asphalt = new THREE.MeshStandardMaterial({ color: '#33383b', roughness: 0.95, metalness: 0 })
  const gateMat = new THREE.MeshStandardMaterial({ color: '#8e979c', roughness: 0.5, metalness: 0.7 })
  const windowMat = new THREE.MeshStandardMaterial({
    color: '#9ed8e8',
    emissive: new THREE.Color('#2c6f86'),
    emissiveIntensity: 0.6,
    roughness: 0.2,
    metalness: 0.2,
  })

  const wingProfile = [
    [SCENE.dam.zStart, -8],
    [SCENE.dam.zToe, -8],
    [SCENE.dam.zCrestEnd, SCENE.dam.crestY],
    [SCENE.dam.zStart, SCENE.dam.crestY],
  ]
  const spillProfile = [
    [SCENE.dam.zStart, -8],
    [SCENE.dam.zToe, -8],
    [SCENE.dam.zCrestEnd, SCENE.dam.gateSillY],
    [SCENE.dam.zStart, SCENE.dam.gateSillY],
  ]

  const addPrism = (profile, xStart, xEnd, material) => {
    const { geometry, offsetX } = prismGeometry(profile, xStart, xEnd)
    const mesh = new THREE.Mesh(geometry, material)
    mesh.position.x = offsetX
    mesh.castShadow = true
    mesh.receiveShadow = true
    group.add(mesh)
    return mesh
  }

  addPrism(wingProfile, -SCENE.dam.halfLength, -SCENE.dam.spillHalfWidth, concrete)
  addPrism(wingProfile, SCENE.dam.spillHalfWidth, SCENE.dam.halfLength, concrete)
  addPrism(spillProfile, -SCENE.dam.spillHalfWidth, SCENE.dam.spillHalfWidth, concreteDark)

  // 上游坝面水平施工缝
  for (const y of [0, 8, 16, 24]) {
    for (const [x0, x1] of [[-SCENE.dam.halfLength, -SCENE.dam.spillHalfWidth], [SCENE.dam.spillHalfWidth, SCENE.dam.halfLength]]) {
      const strip = new THREE.Mesh(new THREE.BoxGeometry(x1 - x0, 0.22, 0.22), concreteDark)
      strip.position.set((x0 + x1) / 2, y, SCENE.dam.zStart - 0.08)
      group.add(strip)
    }
  }

  // 上游坝面竖向分缝
  for (let x = -160; x <= 160; x += 32) {
    if (Math.abs(x) < 28) continue
    const joint = new THREE.Mesh(new THREE.BoxGeometry(0.28, 39, 0.35), concreteDark)
    joint.position.set(x, 11.5, 57.9)
    group.add(joint)
  }

  // 防浪墙（上游侧）
  for (const [x0, x1] of [[-SCENE.dam.halfLength, -SCENE.dam.spillHalfWidth], [SCENE.dam.spillHalfWidth, SCENE.dam.halfLength]]) {
    const len = x1 - x0
    const parapet = new THREE.Mesh(new THREE.BoxGeometry(len, 1.3, 0.6), concreteDark)
    parapet.position.set((x0 + x1) / 2, SCENE.dam.crestY + 0.95, SCENE.dam.zStart + 0.6)
    parapet.castShadow = true
    group.add(parapet)
  }

  // 坝前水位尺
  const gaugeCanvas = document.createElement('canvas')
  gaugeCanvas.width = 96
  gaugeCanvas.height = 512
  const gctx = gaugeCanvas.getContext('2d')
  gctx.fillStyle = '#e8e6dc'
  gctx.fillRect(0, 0, 96, 512)
  gctx.strokeStyle = '#2b2f30'
  gctx.fillStyle = '#2b2f30'
  gctx.lineWidth = 3
  for (let i = 0; i <= 16; i++) {
    const y = 8 + i * 30
    const major = i % 4 === 0
    gctx.beginPath()
    gctx.moveTo(major ? 8 : 30, y)
    gctx.lineTo(88, y)
    gctx.stroke()
    if (major) {
      gctx.font = '600 22px "SF Mono", Menlo, monospace'
      gctx.fillText(String(190 - i), 6, y - 6)
    }
  }
  gctx.textAlign = 'center'
  const gaugeTexture = new THREE.CanvasTexture(gaugeCanvas)
  gaugeTexture.colorSpace = THREE.SRGBColorSpace
  const gauge = new THREE.Mesh(
    new THREE.PlaneGeometry(4.2, 30),
    new THREE.MeshStandardMaterial({ map: gaugeTexture, roughness: 0.8 }),
  )
  gauge.position.set(-58, 14, SCENE.dam.zStart - 0.35)
  gauge.rotation.y = Math.PI
  group.add(gauge)

  // 坝顶道路（两翼）
  const roadY = SCENE.dam.crestY + 0.35
  const roadDepth = SCENE.dam.zCrestEnd - SCENE.dam.zStart - 2
  const roadCenterZ = (SCENE.dam.zCrestEnd + SCENE.dam.zStart) / 2
  for (const [x0, x1] of [[-SCENE.dam.halfLength, -SCENE.dam.spillHalfWidth], [SCENE.dam.spillHalfWidth, SCENE.dam.halfLength]]) {
    const len = x1 - x0
    const road = new THREE.Mesh(new THREE.BoxGeometry(len, 0.7, roadDepth), asphalt)
    road.position.set((x0 + x1) / 2, roadY, roadCenterZ)
    road.receiveShadow = true
    group.add(road)

    // 两侧护栏
    for (const zEdge of [SCENE.dam.zStart + 1, SCENE.dam.zCrestEnd - 1]) {
      const railTop = new THREE.Mesh(new THREE.BoxGeometry(len, 0.14, 0.14), metal)
      railTop.position.set((x0 + x1) / 2, roadY + 1.05, zEdge)
      group.add(railTop)
      const postCount = Math.max(2, Math.round(len / 9))
      for (let i = 0; i <= postCount; i++) {
        const post = new THREE.Mesh(new THREE.BoxGeometry(0.16, 1.1, 0.16), metal)
        post.position.set(x0 + (len * i) / postCount, roadY + 0.55, zEdge)
        group.add(post)
      }
    }
  }

  // 闸墩（5 座，形成 4 孔）
  const gateCount = 4
  const bayWidth = (SCENE.dam.spillHalfWidth * 2) / gateCount
  const pierHeight = 40 - SCENE.dam.gateSillY
  for (let i = 0; i <= gateCount; i++) {
    const x = -SCENE.dam.spillHalfWidth + bayWidth * i
    const pier = new THREE.Mesh(new THREE.BoxGeometry(2.2, pierHeight, 15), concreteDark)
    pier.position.set(x, SCENE.dam.gateSillY + pierHeight / 2, 66)
    pier.castShadow = true
    pier.receiveShadow = true
    group.add(pier)
  }

  // 闸门门叶（随开度上下移动）
  const gateLeaves = []
  for (let i = 0; i < gateCount; i++) {
    const x = -SCENE.dam.spillHalfWidth + bayWidth * (i + 0.5)
    const leaf = new THREE.Mesh(new THREE.BoxGeometry(bayWidth - 2.6, 5.76, 1.4), gateMat)
    leaf.position.set(x, SCENE.dam.gateSillY + 5.76 / 2, 59.4)
    leaf.castShadow = true
    leaf.userData.baseY = SCENE.dam.gateSillY + 5.76 / 2
    group.add(leaf)
    gateLeaves.push(leaf)

    // 启闭机房
    const hoist = new THREE.Mesh(new THREE.BoxGeometry(3.4, 2.6, 3.4), concreteDark)
    hoist.position.set(x, 38.4, 62)
    hoist.castShadow = true
    group.add(hoist)
  }

  // 启闭机排架
  const gantryBeam = new THREE.Mesh(new THREE.BoxGeometry(SCENE.dam.spillHalfWidth * 2 + 4, 1.1, 2.4), metal)
  gantryBeam.position.set(0, 40.8, 66)
  group.add(gantryBeam)
  for (let i = 0; i <= gateCount; i++) {
    const x = -SCENE.dam.spillHalfWidth + bayWidth * i
    const column = new THREE.Mesh(new THREE.BoxGeometry(1.4, 3.0, 1.4), metal)
    column.position.set(x, 39.4, 66)
    group.add(column)
  }

  // 闸顶警示灯
  const beacons = []
  for (const x of [-SCENE.dam.spillHalfWidth - 1, SCENE.dam.spillHalfWidth + 1]) {
    const beacon = new THREE.Mesh(
      new THREE.SphereGeometry(0.7, 12, 12),
      new THREE.MeshStandardMaterial({ color: '#ff4d4d', emissive: new THREE.Color('#ff2a2a'), emissiveIntensity: 1.4 }),
    )
    beacon.position.set(x, 41.8, 66)
    group.add(beacon)
    beacons.push(beacon)
  }

  // 控制楼（右坝肩）
  const building = new THREE.Group()
  const body = new THREE.Mesh(new THREE.BoxGeometry(20, 6.4, 11), concreteDark)
  body.position.y = 3.2
  body.castShadow = true
  body.receiveShadow = true
  building.add(body)
  const roof = new THREE.Mesh(new THREE.BoxGeometry(21.4, 0.5, 12.4), metal)
  roof.position.y = 6.65
  building.add(roof)
  const windowStrip = new THREE.Mesh(new THREE.BoxGeometry(17, 1.6, 0.2), windowMat)
  windowStrip.position.set(0, 4.6, 5.55)
  building.add(windowStrip)
  const antenna = new THREE.Mesh(new THREE.CylinderGeometry(0.12, 0.12, 7, 6), metal)
  antenna.position.set(6, 10, -2)
  building.add(antenna)
  building.position.set(74, SCENE.dam.crestY, 67)
  group.add(building)

  // 溢洪道泄槽（混凝土斜面）
  const chuteStartZ = SCENE.dam.zCrestEnd
  const chuteEndZ = 97
  const chuteStartY = SCENE.dam.gateSillY
  const chuteEndY = -6
  const dz = chuteEndZ - chuteStartZ
  const dy = chuteStartY - chuteEndY
  const slopeLength = Math.hypot(dz, dy)
  const slopeAngle = Math.atan2(dy, dz)
  const chute = new THREE.Mesh(
    new THREE.BoxGeometry(SCENE.dam.spillHalfWidth * 2, 0.7, slopeLength + 1),
    concreteDark,
  )
  chute.position.set(0, (chuteStartY + chuteEndY) / 2, (chuteStartZ + chuteEndZ) / 2)
  chute.rotation.x = slopeAngle
  chute.receiveShadow = true
  group.add(chute)

  // 泄槽边墙
  for (const side of [-1, 1]) {
    const wall = new THREE.Mesh(new THREE.BoxGeometry(1.2, 4.2, slopeLength), concrete)
    wall.position.set(side * (SCENE.dam.spillHalfWidth - 0.6), (chuteStartY + chuteEndY) / 2 + 1.6, (chuteStartZ + chuteEndZ) / 2)
    wall.rotation.x = slopeAngle
    wall.castShadow = true
    group.add(wall)
  }

  // 泄槽水流
  const spillMaterial = createSpillMaterial()
  const cascade = new THREE.Mesh(new THREE.PlaneGeometry(SCENE.dam.spillHalfWidth * 2 - 4, slopeLength * 0.94), spillMaterial)
  const normal = new THREE.Vector3(0, Math.cos(slopeAngle), Math.sin(slopeAngle))
  cascade.position.set(
    0,
    (chuteStartY + chuteEndY) / 2 + normal.y * 0.55,
    (chuteStartZ + chuteEndZ) / 2 + normal.z * 0.55,
  )
  cascade.rotation.x = -Math.PI / 2 + slopeAngle
  cascade.renderOrder = 3
  group.add(cascade)

  // 消力池
  const basin = new THREE.Mesh(new THREE.BoxGeometry(SCENE.dam.spillHalfWidth * 2 + 14, 2.6, 26), concreteDark)
  basin.position.set(0, -3.4, 108)
  basin.receiveShadow = true
  group.add(basin)
  for (const side of [-1, 1]) {
    const wall = new THREE.Mesh(new THREE.BoxGeometry(1.4, 4.4, 26), concrete)
    wall.position.set(side * (SCENE.dam.spillHalfWidth + 6.5), -2.0, 108)
    group.add(wall)
  }

  // 消力池水花
  const foamMaterial = createFoamMaterial()
  const foam = new THREE.Mesh(new THREE.PlaneGeometry(SCENE.dam.spillHalfWidth * 2 + 10, 22), foamMaterial)
  foam.rotation.x = -Math.PI / 2
  foam.position.set(0, -2.0, 108)
  foam.renderOrder = 4
  group.add(foam)

  return { group, gateLeaves, spillMaterial, foamMaterial, beacons }
}
