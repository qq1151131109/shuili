import * as THREE from 'three'
import { terrainHeight } from './terrain.js'
import { STATION_ANCHORS } from '../data/stations.js'

/** 实体仪器与剖面均为放大的模拟示意，未知现场条件，不代表设计或标准布点。 */
export function createInstruments() {
  const group = new THREE.Group()
  group.name = 'monitoring-instruments-illustrative'
  group.userData.description = '模拟仪器实体与坝内剖面示意，非工程设计；标签由场景单独定位。'
  const byId = {}
  const concrete = new THREE.MeshStandardMaterial({ color: '#d0cebc', roughness: 0.94 })
  const steel = new THREE.MeshStandardMaterial({ color: '#aabac0', roughness: 0.42, metalness: 0.65 })
  const dark = new THREE.MeshStandardMaterial({ color: '#344d55', roughness: 0.7 })
  const violet = new THREE.MeshStandardMaterial({ color: '#b8a1db', roughness: 0.55 })
  const green = new THREE.MeshStandardMaterial({ color: '#70c9ac', roughness: 0.55 })
  const water = new THREE.MeshStandardMaterial({ color: '#5aa6a0', roughness: 0.35, transparent: true, opacity: 0.8 })
  const mesh = (parent, name, geometry, material, position) => {
    const item = new THREE.Mesh(geometry, material)
    item.name = name
    item.position.set(...position)
    item.castShadow = item.receiveShadow = true
    parent.add(item)
    return item
  }
  const box = (parent, name, size, position, material = concrete) => mesh(parent, name, new THREE.BoxGeometry(...size), material, position)
  const pipe = (parent, name, start, end, radius = 0.13, material = steel) => {
    const a = new THREE.Vector3(...start), b = new THREE.Vector3(...end)
    const item = mesh(parent, name, new THREE.CylinderGeometry(radius, radius, a.distanceTo(b), 12), material, a.clone().add(b).multiplyScalar(0.5).toArray())
    item.quaternion.setFromUnitVectors(new THREE.Vector3(0, 1, 0), b.sub(a).normalize())
    return item
  }
  const station = (id) => {
    const anchor = STATION_ANCHORS[id]
    const node = new THREE.Group()
    node.name = `instrument-${id}`
    node.position.set(anchor.x, anchor.y, anchor.z)
    node.userData = { stationId: id, illustrative: true, description: '放大实体示意，非工程设计', physicalAnchor: [anchor.x, anchor.y, anchor.z] }
    group.add(node)
    byId[id] = { group: node }
    return node
  }

  // 坝顶桩底落在人行道 y32.32；马道桩底落在 y16。锚点为观测头，不是标签。
  for (const id of ['disp', 'dispRight', 'dispBench']) {
    const node = station(id)
    box(node, 'displacement-pier-foot', [1.1, 0.18, 1.1], [0, -0.96, 0])
    mesh(node, 'displacement-monument', new THREE.CylinderGeometry(0.27, 0.38, 0.85, 16), concrete, [0, -0.445, 0])
    const head = mesh(node, `displacement-head-${id}`, new THREE.SphereGeometry(0.19, 12, 8), violet, [0, 0, 0])
    box(node, 'survey-target', [0.6, 0.45, 0.1], [0, 0.07, 0.23], dark)
    box(node, 'target-cross-horizontal', [0.45, 0.045, 0.02], [0, 0.07, 0.292], violet)
    box(node, 'target-cross-vertical', [0.045, 0.33, 0.02], [0, 0.07, 0.292], violet)
    byId[id].head = head
  }

  // 岸上开阔小场：地形逐点求支脚长度，筒口严格位于 rain 锚点；不用库水位抬升。
  const rain = station('rain')
  const ra = STATION_ANCHORS.rain
  const rainGround = terrainHeight(ra.x, ra.z)
  const rainBaseY = rainGround - ra.y
  mesh(rain, 'rain-gauge-ground-plinth', new THREE.CylinderGeometry(0.8, 1.1, 0.45, 24), concrete, [0, rainBaseY + 0.15, 0])
  const rainBody = mesh(rain, 'rain-gauge-cylinder', new THREE.CylinderGeometry(0.57, 0.57, 1.05, 32), steel, [0, -0.7, 0])
  const funnelProfile = [[0.16, -0.43], [0.16, -0.33], [0.7, -0.05], [0.7, 0], [0.62, 0], [0.62, -0.06], [0.13, -0.34]]
  const funnel = mesh(rain, 'rain-gauge-open-funnel', new THREE.LatheGeometry(funnelProfile.map(([x, y]) => new THREE.Vector2(x, y)), 32), steel, [0, 0, 0])
  mesh(rain, 'rain-gauge-funnel-interior', new THREE.CylinderGeometry(0.14, 0.14, 0.035, 16), dark, [0, -0.34, 0])
  // 低矮开口边界标示观测空地；独立脚柱贴地，不创建悬空平台，也不遮挡筒口。
  for (const [dx, dz] of [[-4, -4], [-4, 4], [4, -4], [4, 4]]) {
    const localGround = terrainHeight(ra.x + dx, ra.z + dz) - ra.y
    box(rain, 'rain-field-ground-marker', [0.25, 0.6, 0.25], [dx, localGround + 0.3, dz], steel)
  }
  Object.assign(byId.rain, { body: rainBody, funnel, groundY: rainGround, fieldRadius: 6 })

  // 埋设渗压计不可见于完整坝体；半透明剖面虚线明确表示坝内点至马道采集箱。
  const seep = station('seep')
  const internalSensor = mesh(seep, 'piezometer-buried-sensor', new THREE.CylinderGeometry(0.18, 0.18, 0.8, 12), green, [0, 0, 0])
  internalSensor.userData.description = '真实锚点在坝体内部；不使用穿透可见球表示地表仪器。'
  const surface = new THREE.Vector3(62, 16.65, 84.7)
  const surfaceLocator = box(group, 'piezometer-surface-acquisition-box', [1.1, 1.3, 0.7], surface.toArray(), green)
  box(group, 'piezometer-box-foot', [1.4, 0.12, 1.1], [62, 16.06, 84.7])
  const sectionPoints = [[62, 4, 79], [62, 13.8, 79], [62, 16.35, 84.7]]
  const sectionIndicator = new THREE.Line(
    new THREE.BufferGeometry().setFromPoints(sectionPoints.map(p => new THREE.Vector3(...p))),
    new THREE.LineDashedMaterial({ color: '#8affc1', dashSize: 0.6, gapSize: 0.4, transparent: true, opacity: 0.68, depthTest: false, depthWrite: false }),
  )
  sectionIndicator.name = 'piezometer-buried-section-indicator-illustrative'
  sectionIndicator.userData = { stationId: 'seep', illustrative: true, description: '坝内埋设点及引线的剖面。' }
  sectionIndicator.computeLineDistances()
  sectionIndicator.renderOrder = 5
  group.add(sectionIndicator)
  Object.assign(byId.seep, { internalSensor, surfaceLocator, sectionIndicator })

  // 右侧坝后汇集渠：独立于中央泄槽/尾水，基座支脚落地，低库水位时仍为干侧设施。
  const seepage = station('seepage')
  const sa = STATION_ANCHORS.seepage
  const platformTop = 1.7
  box(seepage, 'seepage-raised-platform', [7.2, 0.45, 13], [0, platformTop - 0.225 - sa.y, 1])
  for (const dx of [-2.8, 2.8]) {
    for (const dz of [-4.8, 6.8]) {
      const bottom = terrainHeight(sa.x + dx, sa.z + dz) - 0.35
      const top = platformTop - 0.45
      box(seepage, 'seepage-platform-grounded-pier', [0.65, top - bottom, 0.65], [dx, (top + bottom) / 2 - sa.y, dz])
    }
  }
  box(seepage, 'seepage-collection-channel-floor', [3.2, 0.28, 10], [0, 1.84 - sa.y, 0])
  for (const dx of [-1.55, 1.55]) box(seepage, 'seepage-collection-channel-wall', [0.24, 1.7, 10], [dx, 2.55 - sa.y, 0])
  box(seepage, 'seepage-upstream-end-wall', [3.2, 1.7, 0.24], [0, 2.55 - sa.y, -4.9])
  const weirWater = box(seepage, 'seepage-contained-water-illustrative', [2.8, 0.035, 4.6], [0, 2.65 - sa.y, -2.45], water)
  weirWater.userData.baseY = 2.65
  // 金属薄板顶部开 V 形缺口，锚点为缺口顶平面中央；不是整块实心挡板冒充量水堰。
  const weirShape = new THREE.Shape()
  weirShape.moveTo(-1.42, -1.15)
  weirShape.lineTo(1.42, -1.15)
  weirShape.lineTo(1.42, 0)
  weirShape.lineTo(0.64, 0)
  weirShape.lineTo(0, -0.72)
  weirShape.lineTo(-0.64, 0)
  weirShape.lineTo(-1.42, 0)
  weirShape.closePath()
  const weir = mesh(seepage, 'seepage-v-notch-measuring-weir', new THREE.ExtrudeGeometry(weirShape, { depth: 0.1, bevelEnabled: false }), steel, [0, 0, 0])
  const outlet = pipe(group, 'seepage-gallery-collection-pipe-illustrative', [70, 3.05, 87.5], [70, 2.9, 98.3], 0.18)
  pipe(group, 'seepage-contained-outlet-pipe', [70, 2.1, 108], [70, 1.25, 111], 0.22)
  box(seepage, 'seepage-flow-logger', [0.8, 0.8, 0.5], [2.25, 3.55 - sa.y, 0], green)
  pipe(seepage, 'seepage-logger-post', [2.25, platformTop - sa.y, 0], [2.25, 3.15 - sa.y, 0], 0.08)
  Object.assign(byId.seepage, { weir, weirWater, collectionPipe: outlet, platformTop, description: '独立渗流量 L/s 示意设施，不能用出库流量或渗压替代。' })

  return { group, byId }
}
