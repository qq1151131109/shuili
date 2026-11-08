import assert from 'node:assert/strict'
import { readFile } from 'node:fs/promises'
import { createRequire } from 'node:module'
import { runInNewContext } from 'node:vm'
import { resolve, dirname } from 'node:path'
import { fileURLToPath, pathToFileURL } from 'node:url'

const root = fileURLToPath(new URL('../', import.meta.url))
const require = createRequire(new URL('../../../reference/04-frontend3d/three-vue-tres/package.json', import.meta.url))
const THREE = await import(pathToFileURL(require.resolve('three')).href)
const cache = new Map()
async function moduleURL(file) {
  if (cache.has(file)) return cache.get(file)
  let source = await readFile(file, 'utf8')
  for (const [, specifier] of [...source.matchAll(/from\s+['"]([^'"]+)['"]/g)]) {
    let dependency = resolve(dirname(file), specifier)
    if (!dependency.endsWith('.js')) dependency += '.js'
    const url = specifier.startsWith('.') ? await moduleURL(dependency) : pathToFileURL(require.resolve(specifier)).href
    source = source.replaceAll(`'${specifier}'`, JSON.stringify(url)).replaceAll(`"${specifier}"`, JSON.stringify(url))
  }
  const url = `data:text/javascript;base64,${Buffer.from(source).toString('base64')}`
  cache.set(file, url)
  return url
}
const load = async file => import(await moduleURL(resolve(root, file)))
const gradient = { addColorStop() {} }
const context = new Proxy({ measureText: text => ({ width: String(text).length * 20 }), createImageData: (w, h) => ({ data: new Uint8ClampedArray(w * h * 4) }), createLinearGradient: () => gradient, createRadialGradient: () => gradient }, { get: (target, key) => target[key] ?? (() => {}) })
globalThis.document = { createElement: () => ({ getContext: () => context }) }
const { createDam } = await load('common/dam.js')
const { fitPerspectiveView, boxCorners, stationViewBounds, suspendFlightDamping } = await load('components/world/camera.js')
const { placeLabel, layoutStationLabel, labelViewport } = await load('components/world/labels.js')
const { environmentStyle } = await load('common/environment.js')
const { OVERVIEW_VIEW, CRUISE_VIEWS, STATION_VIEWS, STATION_ANCHORS } = await load('data/stations.js')
const dam = createDam()
const { SCENE, terrainHeight, getHeightTexture, TERRAIN_BOUNDS } = await load('common/terrain.js')
const near = (actual, expected, message) => assert(Math.abs(actual - expected) < 1e-8, `${message}: ${actual} != ${expected}`)
const tailGauge = dam.tailwaterGauge
assert(tailGauge.isMesh && dam.pool.isMesh && dam.foam.isMesh)
assert.deepEqual([tailGauge.position.x, tailGauge.position.z], [-28.62, 125])
near(tailGauge.rotation.y, Math.PI / 2, '尺面朝+X')
assert.deepEqual([tailGauge.userData.minElevation, tailGauge.userData.maxElevation, tailGauge.userData.minorStep, tailGauge.userData.majorStep], [166, 168.5, 0.1, 0.2])
near(tailGauge.userData.bottomY, -3.2, '尾水尺底高')
near(tailGauge.userData.topY, 0.8, '尾水尺顶高')
const backingBox = new THREE.Box3().setFromObject(dam.tailwaterGaugeBacking)
assert(backingBox.min.x < -28.7 && backingBox.max.x > -28.7, '背板嵌入消力池墙体内表面')
assert(backingBox.min.y > -3.5 && backingBox.max.y < 1.02, '背板固定在实体池壁高度内')
assert.equal(dam.tailwaterGaugeAnchors.children.length, 4)
for (const anchor of dam.tailwaterGaugeAnchors.children) {
  const box = new THREE.Box3().setFromObject(anchor)
  assert(box.min.x < backingBox.min.x && box.max.x > backingBox.max.x, '锚栓穿过背板进入混凝土墙')
}
// 同时按实际高度纹理双线性采样，排除尾水被地形裁掉而读不到交点。
const heightMap = getHeightTexture().image
function sampledGround(x, z) {
  const u = (x - TERRAIN_BOUNDS.minX) / (TERRAIN_BOUNDS.maxX - TERRAIN_BOUNDS.minX) * heightMap.width - 0.5
  const v = (z - TERRAIN_BOUNDS.minZ) / (TERRAIN_BOUNDS.maxZ - TERRAIN_BOUNDS.minZ) * heightMap.height - 0.5
  const packed = (i, j) => {
    const k = (j * heightMap.width + i) * 4
    return (heightMap.data[k] * 256 + heightMap.data[k + 1]) / 65535 * 384 - 64
  }
  const i = Math.floor(u), j = Math.floor(v)
  return THREE.MathUtils.lerp(THREE.MathUtils.lerp(packed(i, j), packed(i + 1, j), u - i), THREE.MathUtils.lerp(packed(i, j + 1), packed(i + 1, j + 1), u - i), v - j)
}
for (const elevation of [167.3125, 167.8, 168.3125]) {
  const y = SCENE.elevationToY(elevation)
  assert(y > tailGauge.userData.bottomY && y < tailGauge.userData.topY)
  for (const z of [123.8, 125, 126.2]) {
    assert(y - terrainHeight(-28.56, z) > 0.12)
    assert(y - sampledGround(-28.56, z) > 0.12, '贴壁尺交点不被Water高度纹理裁掉')
  }
}
dam.group.updateMatrixWorld(true)
for (const name of ['four-spillway-streams', 'stilling-basin-foam']) {
  const mesh = dam.group.getObjectByName(name)
  const motion = mesh.material.fragmentShader.match(/vUv\.y\*([\d.]+)\s*([+-])\s*uTime\*([\d.]+)/)
  assert(motion, `${name}: 沿坡流动相位存在`)
  const dv = -(motion[2] === '+' ? 1 : -1) * Number(motion[3]) / Number(motion[1])
  const uv = mesh.geometry.attributes.uv, position = mesh.geometry.attributes.position
  const low = new THREE.Vector3(), high = new THREE.Vector3()
  const counts = [0, 0]
  for (let i = 0; i < uv.count; i++) {
    const v = uv.getY(i)
    if (v !== 0 && v !== 1) continue
    const endpoint = v === 0 ? low : high
    endpoint.add(mesh.localToWorld(new THREE.Vector3().fromBufferAttribute(position, i)))
    counts[v]++
  }
  low.divideScalar(counts[0]); high.divideScalar(counts[1])
  const velocity = high.sub(low).multiplyScalar(dv)
  assert(velocity.z > 0, `${name}: 纹理沿 +Z 向下游移动`)
  if (name === 'four-spillway-streams') assert(velocity.y < 0, '水幕沿坡面向低处移动')
}
console.log('通过：实际水幕与泡沫几何/UV/着色器相位联合验证，水纹向下游、水幕向低处移动。')
const bounds = new THREE.Box3().setFromObject(dam.group)
assert(bounds.min.x <= -170 && bounds.max.x >= 170)
let projections = 0
// 0 宽/非法 aspect 是真实会遇到的输入（面板折叠、窗口最小化把 canvas 挤成 0 宽）。
// 修复前 halfX 趋零，required distance 被放大到上万单位，镜头直接飞出场景；
// 现在退回 1，距离应与正常画面同量级。
for (const aspect of [0, Number.NaN, -1]) {
  const broken = new THREE.PerspectiveCamera(46, aspect, 0.5, 4000)
  const healthy = new THREE.PerspectiveCamera(46, 1, 0.5, 4000)
  for (const view of [OVERVIEW_VIEW, ...CRUISE_VIEWS]) {
    const a = fitPerspectiveView(broken, view, bounds)
    const b = fitPerspectiveView(healthy, view, bounds)
    const distance = camera => new THREE.Vector3(...camera.pos).distanceTo(new THREE.Vector3(...camera.target))
    assert(Math.abs(distance(a) - distance(b)) < 1e-6, `非法 aspect ${aspect} 不应放大机位距离：${distance(a)}`)
    assert(distance(a) < 4000, `非法 aspect ${aspect} 机位距离失控：${distance(a)}`)
  }
}
for (const [width, height] of [[320, 540], [390, 510], [700, 420], [1280, 800], [1920, 1080]]) {
  const camera = new THREE.PerspectiveCamera(46, width / height, 0.5, 4000)
  const views = [OVERVIEW_VIEW, ...CRUISE_VIEWS].map(view => [view, bounds])
  for (const [id, view] of Object.entries(STATION_VIEWS)) views.push([view, stationViewBounds(id, view.target)])
  for (const [view, box] of views) {
    const fitted = fitPerspectiveView(camera, view, box)
    camera.position.set(...fitted.pos)
    camera.lookAt(new THREE.Vector3(...fitted.target))
    camera.updateMatrixWorld(true)
    for (const point of boxCorners(box)) {
      const ndc = point.project(camera)
      assert(Math.abs(ndc.x) <= 0.861 && Math.abs(ndc.y) <= 0.861 && ndc.z < 1, `fit ${width}x${height}: ${ndc.toArray()}`)
      projections++
    }
  }
}
assert.deepEqual(STATION_ANCHORS.seep, { x: 62, y: 4, z: 79, labelOffset: [14, 17, 15] })
for (const elevation of [167.3125, 168.3125]) {
  const y = SCENE.elevationToY(elevation)
  for (const [width, height] of [[320, 540], [390, 510], [700, 420], [1280, 800]]) {
    const cam = new THREE.PerspectiveCamera(46, width / height, 0.5, 4000)
    const desired = { pos: [-17, y + 5.5, 137], target: [-28.62, y, 125] }
    const fitted = fitPerspectiveView(cam, desired, stationViewBounds('tailwater', desired.target))
    cam.position.set(...fitted.pos); cam.lookAt(...fitted.target); cam.updateMatrixWorld(true)
    const gaugeBox = new THREE.Box3().setFromObject(tailGauge)
    for (const corner of boxCorners(gaugeBox)) {
      const ndc = corner.project(cam)
      assert(Math.abs(ndc.x) < 0.861 && Math.abs(ndc.y) < 0.861, '整个尾水尺处于近景安全范围')
    }
    const tickLow = new THREE.Vector3(-28.62, y, 125).project(cam)
    const tickHigh = new THREE.Vector3(-28.62, y + 0.16, 125).project(cam)
    assert(Math.abs(tickHigh.y - tickLow.y) * height / 2 > 4, '最小屏幕0.1m小格超过4px')
    const lineOfSight = new THREE.Vector3(-28.62, y, 125).sub(cam.position)
    for (let step = 0; step < 20; step++) {
      const point = cam.position.clone().addScaledVector(lineOfSight, step / 20)
      assert(point.y > sampledGround(point.x, point.z), '读尺视线高于地形')
    }
    assert(cam.position.distanceTo(new THREE.Vector3(...fitted.target)) < 40, '尾水近景未被强制拉远到40')
  }
}
const viewport = { width: 390, height: 510, obstacles: [{ left: 0, top: 0, right: 180, bottom: 140 }] }
// 抽屉绝对伸出摘要父框；打开时独立避让，关闭时即便宿主保留旧尺寸也忽略。
let drawerOpen = true
const rectangle = (left, top, width, height) => ({ left, top, width, height, right: left + width, bottom: top + height })
const panel = { closest: () => null, getBoundingClientRect: () => rectangle(850, 450, 140, 40) }
const drawer = { closest: () => drawerOpen ? null : {}, getBoundingClientRect: () => rectangle(510, 180, 320, 310) }
const outsidePanel = { closest: () => null, getBoundingClientRect: () => rectangle(50, 800, 400, 100) }
const zeroDrawer = { closest: () => null, getBoundingClientRect: () => rectangle(0, 0, 0, 0) }
document.querySelectorAll = selector => [panel, outsidePanel, zeroDrawer, ...(selector.includes('.rt-environment-drawer') ? [drawer] : [])]
const canvas = { getBoundingClientRect: () => rectangle(10, 100, 1000, 600) }
const openViewport = labelViewport(canvas)
assert.equal(openViewport.obstacles.length, 2, 'expanded outside drawer independently occupies canvas')
assert.deepEqual(openViewport.obstacles[1], { left: 492, right: 828, top: 72, bottom: 398 })
const avoidedDrawer = placeLabel({ x: 660, y: 230, width: 144, height: 36, viewport: openViewport })
assert(avoidedDrawer && (avoidedDrawer.x + 72 <= 492 || avoidedDrawer.x - 72 >= 828 || avoidedDrawer.y + 18 <= 72 || avoidedDrawer.y - 18 >= 398))
drawerOpen = false
assert.equal(labelViewport(canvas).obstacles.length, 1, 'collapsed drawer with stale layout bounds is ignored')
for (const [x, y] of [[-100, 20], [700, 800], [20, 30], [200, 250]]) {
  const point = placeLabel({ x, y, width: 144, height: 36, viewport })
  assert(point && point.x >= 82 && point.x <= 308 && point.y >= 28 && point.y <= 482)
  assert(!(point.x - 72 < 180 && point.y - 18 < 140))
}
const { createStationMarker } = await load('components/world/stations.js')
const marker = createStationMarker({ id: 'test', name: '测试', unit: 'm', tone: 'normal' })
marker.labelOrigin = new THREE.Vector3(0, 0, 0)
marker.leader = new THREE.Line(new THREE.BufferGeometry().setFromPoints([new THREE.Vector3(), new THREE.Vector3()]), new THREE.LineBasicMaterial())
marker.group.add(marker.leader)
const labelCamera = new THREE.PerspectiveCamera(46, 390 / 510, 0.5, 4000)
labelCamera.position.set(0, 0, 100); labelCamera.lookAt(0, 0, 0); labelCamera.updateMatrixWorld(true)
assert(layoutStationLabel(marker, labelCamera, { width: 390, height: 510, obstacles: [] }))
const labelCenter = marker.sprite.getWorldPosition(new THREE.Vector3()).project(labelCamera)
const labelX = (labelCenter.x + 1) * 195
const labelY = (1 - labelCenter.y) * 255
assert(Math.abs(labelX - 195) >= 36 + 74.1 - 1e-8 || Math.abs(labelY - 255) >= 36 + 18.525 - 1e-8, 'selected label clears physical instrument')
const pixelWidth = marker.sprite.scale.x / (2 * 100 * Math.tan(THREE.MathUtils.degToRad(46) / 2)) * 510
assert(Math.abs(pixelWidth - 148.2) < 0.001)
// cloudCover 输入严格为百分比；低云量 1%/2% 不可跳变成全阴。
const cloudStyles = [0, 1, 2, 100].map(cloudCover => environmentStyle({ condition: 'clear', cloudCover }, { solarElevation: 42 }))
assert.deepEqual(cloudStyles.map(style => style.cloudCover), [0, 0.01, 0.02, 1])
assert(cloudStyles[0].sunIntensity > cloudStyles[1].sunIntensity && cloudStyles[1].sunIntensity > cloudStyles[2].sunIntensity && cloudStyles[2].sunIntensity > cloudStyles[3].sunIntensity)
assert(cloudStyles[0].sunIntensity - cloudStyles[2].sunIntensity < 0.01)
assert(Math.hypot(cloudStyles[1].top.r - cloudStyles[2].top.r, cloudStyles[1].top.g - cloudStyles[2].top.g, cloudStyles[1].top.b - cloudStyles[2].top.b) < 0.001)
for (const condition of ['clear', 'cloudy', 'rain', 'snow']) {
  let previous
  for (let elevation = -25; elevation <= 80; elevation += 0.1) {
    const style = environmentStyle({ condition, isDay: elevation % 1 > 0.5 }, { solarElevation: elevation, solarAzimuth: 180 })
    assert(style.sunDirection.every(Number.isFinite))
    assert(Math.abs(new THREE.Vector3(...style.sunDirection).length() - 1) < 1e-9)
    // 2026-11-08 收敛死白后，夜间环境光下限降为 ambient 0.45 / fill 0.28。
    assert(style.ambient >= 0.45 && style.fill >= 0.28)
    if (elevation <= 0) assert.equal(style.sunIntensity, 0, 'no sunlight from underground')
    if (previous) {
      assert(Math.abs(style.sunIntensity - previous.sunIntensity) < 0.04)
      assert(Math.hypot(style.top.r - previous.top.r, style.top.g - previous.top.g, style.top.b - previous.top.b) < 0.02)
      assert(Math.abs(style.lampFactor - previous.lampFactor) < 0.03)
    }
    previous = style
  }
}
// 验证代理字段原样生效，太阳天气估算不再受旧 isDay 二档覆盖。
const direction = [0.3, 0.4, -Math.sqrt(0.75)]
const suppliedStyle = environmentStyle({ condition: 'clear', isDay: false }, { solarElevation: 40, solarAzimuth: 30, sunDirection: direction, daylightFactor: 1, nightFactor: 0, twilight: 0 })
assert(suppliedStyle.sunIntensity > 1 && suppliedStyle.lampFactor === 0)
assert(new THREE.Vector3(...suppliedStyle.sunDirection).distanceTo(new THREE.Vector3(...direction)) < 1e-9)
assert(environmentStyle({ condition: 'rain' }, { solarElevation: 42 }).sunIntensity < environmentStyle({ condition: 'clear' }, { solarElevation: 42 }).sunIntensity)
assert(environmentStyle(null, null).sunDirection.every(Number.isFinite))
const control = { enableDamping: true, autoRotate: true, update() { this.calls = (this.calls || 0) + 1 } }
const restore = suspendFlightDamping(control)
assert(!control.enableDamping && !control.autoRotate && control.calls === 1)
restore()
assert(control.enableDamping && control.autoRotate)
const { createWaterMaterial, createWaterSurface } = await load('common/water.js')
const water = createWaterSurface({ width: 20, depth: 20, y: 0, centerZ: -20, material: createWaterMaterial() })
water.updateMatrixWorld(true)
const camera = new THREE.PerspectiveCamera(46, 1, 0.5, 4000)
camera.position.set(0, 30, 30); camera.lookAt(0, 0, -20); camera.updateMatrixWorld(true)
const scene = new THREE.Scene(); scene.add(water)
let renders = 0, target = null
const renderer = { xr: { enabled: false }, shadowMap: { autoUpdate: true }, state: { buffers: { depth: { setMask() {} } }, viewport() {} }, getRenderTarget: () => target, setRenderTarget: value => { target = value }, render() { renders++ } }
water.userData.setQuality('balanced')
water.onBeforeRender(renderer, scene, camera)
assert.equal(renders, 1)
water.onBeforeRender(renderer, scene, camera)
assert.equal(renders, 1, 'stationary reflection throttles')
water.userData.invalidateReflection()
water.onBeforeRender(renderer, scene, camera)
assert.equal(renders, 2, 'environment invalidates immediately')
camera.position.x += 1; camera.updateMatrixWorld(true)
water.onBeforeRender(renderer, scene, camera)
assert.equal(renders, 3, 'camera motion invalidates immediately')
water.userData.setQuality('high')
water.onBeforeRender(renderer, scene, camera)
assert.equal(renders, 4, 'quality resize invalidates immediately')
for (const elevation of [167.3125, 168.3125]) {
  const y = SCENE.elevationToY(elevation)
  water.position.y = y
  water.material.uniforms.uLevel.value = y
  water.updateMatrixWorld(true)
  const before = renders
  water.onBeforeRender(renderer, scene, camera)
  assert.equal(renders, before + 1, '水面高度改变立即更新反射')
  assert([...water.material.uniforms.textureMatrix.value.elements].every(Number.isFinite), '移动水面反射投影保持有限值')
  assert.equal(target, null, '反射渲染恢复原render target')
  assert.equal(water.visible, true)
}
const source = await readFile(resolve(root, 'components/world/ReservoirWorld.vue'), 'utf8')
// 边界用 buildStation( 而不是旧名 buildStations()：改名后 slice 会吃掉整份文件。
const syncSource = source.slice(source.indexOf('function syncTailwater()'), source.indexOf('\nfunction buildStation('))
assert(syncSource.length > 200 && syncSource.length < 4000, `syncTailwater 片段长度异常：${syncSource.length}`)
const syncCamera = new THREE.PerspectiveCamera()
syncCamera.position.set(-17, 4.4, 137)
const syncControl = { target: new THREE.Vector3(-28.62, -1.1, 125), update() {} }
const syncContext = {
  THREE, SCENE, props: { tailwater: 167.3125, selectedId: 'tailwater', focus: { id: 'tailwater' } },
  tailY: -1.1, cameraMode: 'focus', fly: { active: false, toPos: new THREE.Vector3(), toTarget: new THREE.Vector3() },
  riverMesh: water, riverMaterial: { uniforms: water.material.uniforms },
  damRefs: { ...dam, tailwaterGaugeLine: new THREE.Mesh() }, activeCamera: () => syncCamera, currentControl: () => syncControl,
}
runInNewContext(`${syncSource}\nglobalThis.syncTailwater = syncTailwater`, syncContext)
for (const elevation of [167.3125, 167.8, 168.3125, 167.3125]) {
  syncContext.props.tailwater = elevation
  syncContext.syncTailwater()
  const y = SCENE.elevationToY(elevation)
  near(water.position.y, y, '尾水水面同步')
  near(water.material.uniforms.uLevel.value, y, '尾水地形裁切同步')
  near(dam.pool.position.y, y, '池面与水尺交点同高')
  near(dam.foam.position.y, y + 0.035, '泡沫同步')
  near(syncContext.damRefs.tailwaterGaugeLine.position.y, y, '尾水橙线同步')
  near(dam.group.userData.waterLevels.basinWaterY, y, '池面元数据同步')
  near(syncCamera.position.y, y + 5.5, '自动读尺相机随动')
  near(syncControl.target.y, y, '自动读尺目标随动')
}
syncContext.fly.active = true
syncContext.fly.toPos.set(-17, 4.4, 137); syncContext.fly.toTarget.set(-28.62, -1.1, 125)
syncContext.props.tailwater = 168.3125; syncContext.syncTailwater()
near(syncContext.fly.toPos.y, 6, '飞行终点高度跟随尾水')
near(syncContext.fly.toTarget.y, 0.5, '飞行目标高度跟随尾水')
syncContext.cameraMode = 'manual'
syncContext.props.tailwater = 167.3125; syncContext.syncTailwater()
near(syncContext.fly.toPos.y, 6, '手动相机不再被尾水接管')
assert.match(source, /readingGauge = props\.selectedId === 'level' \|\| props\.selectedId === 'tailwater'/)
// 使用当前安装的 Tres dispose 重现祖先先清场；再运行真实 World 卸载回调。
const { dispose: disposeTres } = await import(pathToFileURL(require.resolve('@tresjs/core')).href)
const river = createWaterSurface({ width: 10, depth: 10, y: -1, centerZ: 20, material: createWaterMaterial() })
river.updateMatrixWorld(true)
const worldRoot = new THREE.Group()
scene.remove(water); worldRoot.add(water, river); scene.add(worldRoot)
let riverTarget
const captureTarget = renderer.setRenderTarget
renderer.setRenderTarget = value => {
  if (value?.texture === river.material.uniforms.mirrorSampler.value) riverTarget = value
  captureTarget(value)
}
river.onBeforeRender(renderer, scene, camera)
renderer.setRenderTarget = captureTarget
let waterTarget
renderer.setRenderTarget = value => {
  if (value?.texture === water.material.uniforms.mirrorSampler.value) waterTarget = value
  captureTarget(value)
}
water.userData.invalidateReflection(); water.onBeforeRender(renderer, scene, camera)
renderer.setRenderTarget = captureTarget
const disposalCounts = new Map()
for (const [name, resource] of [['lakeTarget', waterTarget], ['riverTarget', riverTarget], ['lakeNormals', water.material.uniforms.normalSampler.value], ['riverNormals', river.material.uniforms.normalSampler.value]]) {
  assert(resource, `${name}: resource exists before cleanup`)
  disposalCounts.set(name, 0)
  resource.addEventListener('dispose', () => disposalCounts.set(name, disposalCounts.get(name) + 1))
}
disposeTres(scene)
assert.equal(worldRoot.children.length, 0, 'Tres already removed root children')
assert([...disposalCounts.values()].every(count => count === 0), 'material disposal does not release Water private resources')
const unmountBody = source.slice(source.lastIndexOf('onBeforeUnmount(() => {') + 'onBeforeUnmount(() => {'.length, source.lastIndexOf('\n})'))
const teardown = { stopLoop: null, finishFlight() {}, resizeObserver: null, clearInterval() {}, animationHeartbeat: null, canvasEl: null, lakeMesh: water, riverMesh: river, scene: { value: scene }, previousFog: null, root: worldRoot, window: {}, baseLayerGroup: null, baseLayerSyncToken: 0, sparkRenderer: null }
runInNewContext(`(() => { ${unmountBody}\n})()`, teardown)
assert([...disposalCounts.values()].every(count => count === 1), 'World retained references free both targets and normal textures after Tres cleanup')
runInNewContext(`(() => { ${unmountBody}\n})()`, teardown)
water.userData.disposeWater(); river.userData.disposeWater()
assert([...disposalCounts.values()].every(count => count === 1), 'repeated Water cleanup is idempotent')
const rendersAfterDispose = renders
water.userData.setQuality('balanced'); water.onBeforeRender(renderer, scene, camera)
assert.equal(renders, rendersAfterDispose, 'disposed Water cannot recreate reflection resources')
const compiler = require('@vue/compiler-sfc')
const { descriptor, errors } = compiler.parse(source)
assert.deepEqual(errors, [])
compiler.compileScript(descriptor, { id: 'world-check' })
assert.match(source, /#include <tonemapping_fragment>/)
assert.match(source, /#include <colorspace_fragment>/)
assert.match(source, /fog: false/)
assert.match(source, /readingGauge/)
console.log(`通过：${projections} 个真实坝体/巡航/测站角点投影、0 宽/非法 aspect 不放大机位、320–1920px窄宽屏适配、HUD标签/展开抽屉避让、1%/2%云量契约、4200组连续昼夜天气、地下直射归零、seep埋设锚点、飞行damping恢复、反射环境/相机/质量即时失效、Tres先清场后Water资源幂等释放、World SFC编译。未执行浏览器或构建。`)
