<template>
    <primitive v-if="ready" :object="root" />
</template>

<script setup>
import * as THREE from 'three'
import { nextTick, onBeforeUnmount, onMounted, shallowRef, watch } from 'vue'
import { useTresContext, useLoop } from '@tresjs/core'
import {
    SCENE,
    TERRAIN_BOUNDS,
    applyDemToTerrain,
    createTerrain,
    getHeightTexture,
    HEIGHT_TEXTURE_MIN,
    HEIGHT_TEXTURE_SPAN,
    loadDem,
    terrainHeight,
} from '../../common/terrain'
import { applyWaterHeightSource, createWaterMaterial, createWaterSurface } from '../../common/water'
import { createDam } from '../../common/dam'
import { createLandscape } from '../../common/landscape'
import { createWeatherEffects, environmentStyle } from '../../common/environment'
import { createStationMarker } from './stations'
import { createObjectMarker } from './objects'
import { loadBaseLayer, resolveBaseLayerEntry } from '../../common/baseLayer'
import { boxCorners, fitPerspectiveView, stationViewBounds, suspendFlightDamping } from './camera.js'
import { labelViewport, layoutStationLabel } from './labels.js'
import { CRUISE_VIEWS, EMBEDDED_OVERVIEW_VIEW, OVERVIEW_VIEW, STATION_ANCHORS, STATION_VIEWS } from '../../data/stations'

const props = defineProps({
    level: { type: Number, default: 184.2 },
    tailwater: { type: Number, default: 167.3125 },
    gate: { type: Number, default: 0 },
    // 各孔开度（键为闸孔号）：三维闸叶按孔独立驱动，平台缺某孔时保持全关。
    gateOpenings: { type: Object, default: () => ({}) },
    stations: { type: Array, default: () => [] },
    selectedId: { type: String, default: '' },
    focus: { type: Object, default: () => ({ id: '', nonce: 0 }) },
    cruise: { type: Boolean, default: false },
    resetNonce: { type: Number, default: 0 },
    quality: { type: String, default: 'auto' },
    compact: { type: Boolean, default: false },
    weather: { type: Object, default: () => ({ condition: 'clear', isDay: true }) },
    daylight: { type: Object, default: null },
    levels: { type: Object, default: null },
    objects: { type: Array, default: () => [] },
    tools: { type: Object, default: () => ({}) },
    seepage: { type: Array, default: () => [] },
    track: { type: Array, default: () => [] },
    baseLayer: { type: Object, default: () => ({}) },
    dem: { type: Object, default: () => ({}) },
    videoFusion: { type: Object, default: () => ({ enabled: false, url: '' }) },
    // 洪水演进：断面到达时间与峰值水深，由平台 /api/twin/flood 给出。
    flood: { type: Object, default: () => ({ visible: false, timeMin: 0, sections: [] }) },
    // 量水堰：堰上水位/水头，用于坝后量水堰水面动画
    weir: { type: Object, default: null },
})
const emit = defineEmits(['select', 'select-object', 'measure', 'elevation', 'base-layer', 'dem'])

const { scene, camera, controls, renderer } = useTresContext()
const { onBeforeRender } = useLoop()

const root = new THREE.Group()
root.name = 'reservoir-root'
const ready = shallowRef(false)

let sky
let sunLight
let hemisphereLight
let fillLight
let weatherEffects
let nightLamps
let terrain
let lakeMesh
let riverMesh
let lakeMaterial
let riverMaterial
let damRefs
let canvasEl
let raycaster
let pointerNdc

const markers = new Map() // id -> { marker, anchorGroup }
const hitMeshes = []
// 测压管：按平台管口/管底高程在坝体内画管体与水柱，同断面水位连成浸润线。
const piezoEntries = new Map() // id -> { tube, water, collar, x, z, bottomY, topY, waterY, offset }
let piezoGroup = null
const piezoLines = new Map()
// GNSS 变形监测网：基准墩 + 监测点位移矢量（东=+X，北=-Z，垂=+Y，mm 按比例放大）
let gnssGroup = null
const gnssEntries = new Map()
const objectHitMeshes = []
const objectMarkers = new Map() // key -> marker
let objectGroup = null
let levelBands = []
let objectLabelAt = 0
let objectGroundAt = 0
const clock = { elapsed: 0 }
const stats = { fps: 0, frames: 0, startedAt: performance.now() }
const tmpVec3 = new THREE.Vector3()
const RESERVOIR_SPILL_CREST = 185.6

let waterY = SCENE.elevationToY(props.level)
let tailY = SCENE.elevationToY(props.tailwater)
let gateVisual = props.gate / 100
const gateVisuals = []
let landscape
let stopLoop
let animationHeartbeat
let lastAnimationAt = performance.now()
const previousFog = scene.value.fog
let spillCurrent = 0
let cruiseIndex = 0
let cruiseTimer = 0
let hoverId = ''
let restoreDamping
let resizeObserver
let cameraMode = 'overview'
let viewport = { width: 1, height: 1, obstacles: [] }
let viewportAt = -Infinity
const damBounds = new THREE.Box3()
let fittedPose = null
// 首次 fit 时记下的 OrbitControls 距离上限；之后只按它重算，不随异常 fit 上涨。
let baselineMaxDistance = null

function finishFlight() {
    fly.active = false
    restoreDamping?.()
    restoreDamping = null
}

function overviewView() {
    return props.compact ? EMBEDDED_OVERVIEW_VIEW : OVERVIEW_VIEW
}

function fittedView(view, bounds = damBounds) {
    const cam = activeCamera()
    const ctrl = currentControl()
    if (!cam) return view
    const fitted = fitPerspectiveView(cam, view, bounds)
    // 上限从配置基线重算，不能用当前值累加：一次异常 fit（窄到 0 的面板）会把上限
    // 永久抬到上万，之后每次 fit 都合法放行，镜头再也回不到正常距离。
    if (ctrl) {
        if (baselineMaxDistance === null) baselineMaxDistance = Math.max(ctrl.maxDistance, 1200)
        const distance = new THREE.Vector3(...fitted.pos).distanceTo(new THREE.Vector3(...fitted.target))
        ctrl.maxDistance = Math.max(baselineMaxDistance, distance * 1.08)
    }
    return fitted
}

function overview(duration = 1.6) {
    cameraMode = 'overview'
    const view = fittedView(overviewView())
    fittedPose = view
    flyTo(view.pos, view.target, duration)
}

function handleResize() {
    const cam = activeCamera()
    if (!cam || !canvasEl) return
    const next = labelViewport(canvasEl)
    // 侧栏展开、面板折叠、窗口最小化时 canvas 会是 0 宽（或 0 高）。这时算出的 aspect
    // 为 0，fitPerspectiveView 需要上万单位才能把场景塞进水平视野，镜头会被推到天外。
    // 保留上一帧的视口与机位，等尺寸恢复后下一次 resize 再算。
    if (next.width < 8 || next.height < 8) return
    viewport = next
    viewportAt = performance.now()
    cam.aspect = viewport.width / viewport.height
    cam.updateProjectionMatrix()
    // 仅自动总览受 resize 调整；用户拖动/缩放后保留其视角。
    if (cameraMode === 'overview' && !props.selectedId && !props.cruise) {
        const ctrl = currentControl()
        const unchanged = !fittedPose || fly.active || (cam.position.distanceTo(new THREE.Vector3(...fittedPose.pos)) < 1 && ctrl?.target.distanceTo(new THREE.Vector3(...fittedPose.target)) < 1)
        if (unchanged) overview(0.65)
        else cameraMode = 'manual'
    } else if (props.cruise && cameraMode === 'cruise') {
        const view = fittedView(CRUISE_VIEWS[cruiseIndex])
        flyTo(view.pos, view.target, 0.65)
    }
}

const fly = {
    active: false,
    t: 0,
    duration: 1.6,
    fromPos: new THREE.Vector3(),
    toPos: new THREE.Vector3(),
    fromTarget: new THREE.Vector3(),
    toTarget: new THREE.Vector3(),
}

const easeInOut = (t) => (t < 0.5 ? 4 * t * t * t : 1 - Math.pow(-2 * t + 2, 3) / 2)

function activeCamera() {
    return camera.activeCamera?.value
}

function currentControl() {
    return controls?.value
}

function flyTo(position, target, duration = 1.6) {
    const cam = activeCamera()
    const ctrl = currentControl()
    if (!cam || !ctrl) return
    if (!fly.active) restoreDamping = suspendFlightDamping(ctrl)
    fly.fromPos.copy(cam.position)
    fly.fromTarget.copy(ctrl.target)
    fly.toPos.set(...position)
    fly.toTarget.set(...target)
    fly.t = 0
    fly.duration = duration
    fly.active = true
}

function buildSky() {
    const geometry = new THREE.SphereGeometry(2800, 32, 24)
    const material = new THREE.ShaderMaterial({
        uniforms: {
            uTop: { value: new THREE.Color('#648d9f') },
            uHorizon: { value: new THREE.Color('#d9e2df') },
            uSunDir: { value: new THREE.Vector3(-180, 290, -240).normalize() },
            uSunColor: { value: new THREE.Color('#ffe7c2') },
            uSunVisibility: { value: 1 },
            uCloudCover: { value: 0.12 },
            uCloudBrightness: { value: 0.7 },
            uTime: { value: 0 },
            uSkyRadius: { value: 2800 },
        },
        vertexShader: /* glsl */ `
            uniform float uSkyRadius;
            varying vec3 vDir;
            void main() {
                vDir = normalize(position);
                // 使用当前 render camera 的旋转，兼容水面反射的虚拟相机，去掉平移。
                gl_Position = projectionMatrix * vec4(mat3(viewMatrix) * normalize(position) * uSkyRadius, 1.0);
            }
        `,
        fragmentShader: /* glsl */ `
            uniform vec3 uTop;
            uniform vec3 uHorizon;
            uniform vec3 uSunDir;
            uniform vec3 uSunColor;
            uniform float uSunVisibility;
            uniform float uCloudCover;
            uniform float uCloudBrightness;
            uniform float uTime;
            varying vec3 vDir;
            float hash(vec2 p) { return fract(sin(dot(p, vec2(127.1, 311.7))) * 43758.5453); }
            float noise(vec2 p) {
                vec2 i = floor(p), f = fract(p); f = f * f * (3.0 - 2.0 * f);
                return mix(mix(hash(i), hash(i + vec2(1, 0)), f.x), mix(hash(i + vec2(0, 1)), hash(i + vec2(1)), f.x), f.y);
            }
            void main() {
                vec3 dir = normalize(vDir);
                float h = clamp(dir.y * 1.5, 0.0, 1.0);
                vec3 col = mix(uHorizon, uTop, pow(h, 0.45));
                vec2 cloudUV = dir.xz / max(0.22, dir.y + 0.38) * 3.0 + vec2(uTime * 0.002, 0.0);
                float cloudNoise = noise(cloudUV) * 0.65 + noise(cloudUV * 2.1) * 0.35;
                float cloud = smoothstep(1.0 - uCloudCover * 0.9, 1.15 - uCloudCover * 0.65, cloudNoise) * smoothstep(0.0, 0.28, dir.y);
                col = mix(col, mix(uHorizon, vec3(uCloudBrightness), 0.35), cloud * uCloudCover * 0.5);
                float sun = max(dot(dir, normalize(uSunDir)), 0.0);
                col += uSunColor * (pow(sun, 420.0) * 2.2 + pow(sun, 9.0) * 0.14) * uSunVisibility;
                gl_FragColor = vec4(col, 1.0);
                #include <tonemapping_fragment>
                #include <colorspace_fragment>
            }
        `,
        side: THREE.BackSide,
        depthWrite: false,
        fog: false,
    })
    sky = new THREE.Mesh(geometry, material)
    sky.name = 'sky'
    sky.frustumCulled = false
    sky.renderOrder = -100
    sky.onBeforeRender = (_renderer, _scene, renderCamera) => {
        sky.material.uniforms.uSkyRadius.value = Math.min(2800, renderCamera.far * 0.9)
    }
    root.add(sky)
}

function buildLights() {
    const hemi = new THREE.HemisphereLight('#dae7ef', '#58604f', 2.0)
    hemisphereLight = hemi
    root.add(hemi)

    sunLight = new THREE.DirectionalLight('#fff0d9', 3.0)
    sunLight.position.set(-180, 290, -240)
    sunLight.castShadow = true
    sunLight.shadow.mapSize.set(2048, 2048)
    sunLight.shadow.camera.left = -360
    sunLight.shadow.camera.right = 360
    sunLight.shadow.camera.top = 360
    sunLight.shadow.camera.bottom = -360
    sunLight.shadow.camera.near = 10
    sunLight.shadow.camera.far = 1200
    sunLight.shadow.bias = -0.0004
    sunLight.shadow.normalBias = 0.6
    root.add(sunLight)
    root.add(sunLight.target)
    sunLight.target.position.set(0, 0, 0)

    const fill = new THREE.DirectionalLight('#c4d7e4', 0.65)
    fill.position.set(-240, 140, -180)
    fillLight = fill
    root.add(fill)
}

function buildNightLights() {
    nightLamps = new THREE.Group()
    nightLamps.name = 'night-lighting'
    const glow = new THREE.MeshStandardMaterial({ color: '#d4c7a4', emissive: '#ffe1a4', emissiveIntensity: 0 })
    nightLamps.userData.glow = glow
    for (const x of [-140, -100, -60, 42, 82, 122, 158]) {
        const pole = new THREE.Mesh(new THREE.CylinderGeometry(0.12, 0.2, 4.5, 6), new THREE.MeshStandardMaterial({ color: '#68757a' }))
        pole.position.set(x, 35.4, 73)
        const bulb = new THREE.Mesh(new THREE.SphereGeometry(0.7, 8, 6), glow)
        bulb.position.set(x, 37.8, 73)
        nightLamps.add(pole, bulb)
    }
    for (const x of [-112, 0, 112]) {
        const light = new THREE.PointLight('#ffd8a0', 0, 170, 2)
        light.position.set(x, 44, 80)
        light.castShadow = false
        nightLamps.add(light)
    }
    root.add(nightLamps)
}

function applyEnvironment() {
    if (!sky || !sunLight) return
    const style = environmentStyle(props.weather, props.daylight)
    const uniforms = sky.material.uniforms
    uniforms.uTop.value.copy(style.top)
    uniforms.uHorizon.value.copy(style.horizon)
    uniforms.uSunColor.value.copy(style.sun)
    uniforms.uSunDir.value.set(...style.sunDirection)
    uniforms.uSunVisibility.value = style.sunVisibility
    uniforms.uCloudCover.value = style.cloudCover
    uniforms.uCloudBrightness.value = style.cloudBrightness
    sunLight.color.copy(style.sun)
    if (!damBounds.isEmpty()) sunLight.target.position.copy(damBounds.getCenter(new THREE.Vector3()))
    sunLight.position.copy(sunLight.target.position).addScaledVector(uniforms.uSunDir.value, 520)
    // 低太阳角度也把坝体投影完整收进阴影相机；直射低于地平线时强度为零。
    sunLight.updateWorldMatrix(true, false)
    sunLight.target.updateWorldMatrix(true, false)
    sunLight.shadow.updateMatrices(sunLight)
    const shadowBounds = new THREE.Box3().setFromPoints(boxCorners(damBounds).map(point => point.applyMatrix4(sunLight.shadow.camera.matrixWorldInverse)))
    const shadowCamera = sunLight.shadow.camera
    shadowCamera.left = shadowBounds.min.x - 24
    shadowCamera.right = shadowBounds.max.x + 24
    shadowCamera.bottom = shadowBounds.min.y - 24
    shadowCamera.top = shadowBounds.max.y + 24
    shadowCamera.near = Math.max(1, -shadowBounds.max.z - 80)
    shadowCamera.far = Math.max(shadowCamera.near + 100, -shadowBounds.min.z + 100)
    shadowCamera.updateProjectionMatrix()
    sunLight.intensity = style.sunIntensity
    hemisphereLight.intensity = style.ambient
    fillLight.intensity = style.fill
    if (scene.value.fog) {
        scene.value.fog.color.copy(style.fog)
        scene.value.fog.near = style.fogNear
        scene.value.fog.far = style.fogFar
    }
    // 灯杆与灯罩白天仍存在，仅光照和自发光随夜色渐变。
    nightLamps.userData.glow.emissiveIntensity = style.lampFactor * 2
    for (const lamp of nightLamps.children) if (lamp.isLight) lamp.intensity = style.lampFactor * 1900
    for (const descriptor of [lakeMaterial, riverMaterial]) {
        if (!descriptor?.uniforms) continue
        descriptor.uniforms.sunColor.value.copy(style.sun).multiplyScalar(style.sunVisibility)
        descriptor.uniforms.sunDirection.value.set(...style.sunDirection)
        descriptor.uniforms.waterColor.value.set('#22595a').multiplyScalar(0.48 + style.day * 0.52)
        descriptor.uniforms.distortionScale.value = 0.7 + (style.precipitation === 'rain' ? style.intensity * 0.8 : 0)
    }
    lakeMesh?.userData.invalidateReflection?.()
    riverMesh?.userData.invalidateReflection?.()
}

function applyQuality() {
    for (const water of [lakeMesh, riverMesh]) water?.userData.setQuality?.(props.quality)
    if (sunLight) sunLight.castShadow = props.quality !== 'balanced'
}

function buildWater() {
    lakeMaterial = createWaterMaterial({
        deep: '#22595a',
        shallow: '#74b49a',
        sky: '#aecfd8',
        sun: [260, 320, 180],
        opacity: 0.94,
        amp: 1,
    })
    lakeMesh = createWaterSurface({
        width: SCENE.water.lakeWidth,
        depth: SCENE.water.lakeLength,
        y: waterY,
        centerZ: SCENE.water.lakeCenterZ,
        material: lakeMaterial,
    })
    root.add(lakeMesh)

    riverMaterial = createWaterMaterial({
        deep: '#102e33',
        shallow: '#356d66',
        sky: '#a9c9d4',
        sun: [260, 320, 180],
        opacity: 0.9,
        amp: 0.55,
    })
    riverMesh = createWaterSurface({
        width: SCENE.water.riverWidth,
        depth: SCENE.water.riverLength,
        y: tailY,
        centerZ: SCENE.water.riverCenterZ,
        material: riverMaterial,
        segmentsX: 90,
        segmentsZ: 110,
    })
    root.add(riverMesh)
}

function buildDam() {
    damRefs = createDam()
    root.add(damRefs.group)
    damRefs.group.updateWorldMatrix(true, true)
    damBounds.setFromObject(damRefs.group)
    const gaugeLine = new THREE.Mesh(new THREE.BoxGeometry(6.4, 0.12, 0.08), new THREE.MeshBasicMaterial({ color: '#ff9b48' }))
    gaugeLine.name = 'gauge-water-intersection'
    gaugeLine.position.set(-58, waterY, 57.68)
    damRefs.gaugeLine = gaugeLine
    root.add(gaugeLine)
    const tailwaterGaugeLine = new THREE.Mesh(new THREE.BoxGeometry(0.045, 0.05, 2.65), new THREE.MeshBasicMaterial({ color: '#ff9b48', transparent: true, depthWrite: false }))
    tailwaterGaugeLine.renderOrder = 5
    tailwaterGaugeLine.name = 'tailwater-gauge-water-intersection'
    tailwaterGaugeLine.position.set(damRefs.tailwaterGauge.position.x + 0.06, tailY, damRefs.tailwaterGauge.position.z)
    damRefs.tailwaterGaugeLine = tailwaterGaugeLine
    root.add(tailwaterGaugeLine)
    syncTailwater()
}

function syncTailwater() {
    const previousTailY = tailY
    tailY = SCENE.elevationToY(props.tailwater)
    riverMesh.position.y = tailY
    riverMaterial.uniforms.uLevel.value = tailY
    damRefs.pool.position.y = tailY
    damRefs.foam.position.y = tailY + 0.035
    damRefs.tailwaterGaugeLine.position.y = tailY
    damRefs.group.userData.waterLevels.basinWaterY = tailY
    // 自动读尺期间保持相对于尾水面的视角；用户手动操作后不再接管相机。
    const rise = tailY - previousTailY
    if (rise && cameraMode === 'focus' && props.selectedId === 'tailwater' && props.focus?.id === 'tailwater') {
        if (fly.active) {
            fly.toPos.y += rise
            fly.toTarget.y += rise
        } else {
            const cam = activeCamera()
            const ctrl = currentControl()
            if (cam && ctrl) {
                cam.position.y += rise
                ctrl.target.y += rise
                ctrl.update?.()
            }
        }
    }
}

function buildStation(def) {
    // 额外测站带 layout（示意布点），主测站仍用固定锚点。
    const anchor = def.layout || STATION_ANCHORS[def.id]
    if (!anchor) return
    const marker = createStationMarker(def)
    const markerGroup = marker.group
    const anchorGroup = new THREE.Group()
    anchorGroup.name = `anchor-${def.id}`
    const baseY = def.layout
        ? anchor.y
        : def.id === 'level' ? waterY + 0.4 : def.id === 'tailwater' ? tailY + 0.4 : anchor.y
    anchorGroup.position.set(anchor.x, baseY, anchor.z)
    if (def.layout) markerGroup.scale.setScalar(0.72)
    if (anchor.labelOffset) marker.sprite.position.set(...anchor.labelOffset)
    marker.labelOrigin = marker.sprite.position.clone()
    const leader = new THREE.Line(
        new THREE.BufferGeometry().setFromPoints([new THREE.Vector3(), marker.sprite.position.clone()]),
        new THREE.LineBasicMaterial({ color: def.color, transparent: true, opacity: 0.7, depthTest: false, depthWrite: false }),
    )
    leader.renderOrder = 19
    markerGroup.add(leader)
    marker.leader = leader
    if (def.id === 'seep') {
        marker.node.visible = false
        marker.ring.visible = false
        marker.hit.position.copy(marker.sprite.position)
    }
    anchorGroup.add(markerGroup)
    root.add(anchorGroup)
    markers.set(def.id, {
        marker,
        anchorGroup,
        dynamicY: def.layout?.dynamicY || null,
        tier: def.tier || 'primary',
    })
    marker.sprite.userData.stationId = def.id
    hitMeshes.push(marker.hit, marker.sprite)
    marker.update({ valueText: def.text, tone: def.tone })
}

function removeStation(id, entry) {
    root.remove(entry.anchorGroup)
    entry.marker.group.traverse((child) => {
        child.geometry?.dispose?.()
        if (Array.isArray(child.material)) child.material.forEach((item) => item.dispose?.())
        else child.material?.dispose?.()
    })
    for (const mesh of [entry.marker.hit, entry.marker.sprite]) {
        const index = hitMeshes.indexOf(mesh)
        if (index >= 0) hitMeshes.splice(index, 1)
    }
    markers.delete(id)
}

/**
 * 平台测站是一批一批到的：主测点先到，额外测站随 /api/twin/context 补上。
 * 这里按 id 增量对齐，只给新测站建标记、给旧测站刷新读数、删掉换库后不存在的，
 * 不能只在挂载时建一次——否则列表里有点位、三维里没有，点选也飞不过去。
 */
function syncStations() {
    const wanted = new Set(props.stations.map((station) => station.id))
    for (const [id, entry] of [...markers]) {
        if (!wanted.has(id)) removeStation(id, entry)
    }
    for (const def of props.stations) {
        const entry = markers.get(def.id)
        if (entry) entry.marker.update({ valueText: def.text, tone: def.tone, unit: def.unit, name: def.name })
        else buildStation(def)
    }
    syncPiezometers()
    syncGnssNetwork()
}

function disposeGnssEntry(entry) {
    if (!entry) return
    entry.group?.traverse?.((child) => {
        child.geometry?.dispose?.()
        child.material?.dispose?.()
    })
    gnssGroup?.remove(entry.group)
}

/**
 * GNSS 网：基点画成观测墩（不能画成会晃动的测点），监测点从点位画位移矢量。
 * 分量来自平台 displacement_e/n/u（mm），矢量长度按 1 mm = 1.2 场景单位放大。
 */
function syncGnssNetwork() {
    if (!gnssGroup) return
    const wanted = new Set()
    for (const station of props.stations) {
        const role = station.platform?.gnss_role || ''
        if (!role) continue
        const anchor = station.layout || STATION_ANCHORS[station.id]
        if (!anchor) continue
        wanted.add(station.id)
        const baseY = role === 'base' ? terrainHeight(anchor.x, anchor.z) + 1.5 : anchor.y
        let entry = gnssEntries.get(station.id)
        if (!entry) {
            const group = new THREE.Group()
            group.position.set(anchor.x, baseY, anchor.z)
            if (role === 'base') {
                const pier = new THREE.Mesh(
                    new THREE.BoxGeometry(2.6, 2.6, 2.6),
                    new THREE.MeshBasicMaterial({ color: '#9fb4c7', transparent: true, opacity: 0.85, depthTest: false }),
                )
                pier.position.y = 1.3
                pier.renderOrder = 6
                const dome = new THREE.Mesh(
                    new THREE.SphereGeometry(0.7, 12, 8),
                    new THREE.MeshBasicMaterial({ color: '#e8f8ff', depthTest: false }),
                )
                dome.position.y = 3.2
                dome.renderOrder = 6
                group.add(pier, dome)
            }
            gnssGroup.add(group)
            entry = { group, arrow: null, baseY }
            gnssEntries.set(station.id, entry)
        }
        entry.group.position.set(anchor.x, baseY, anchor.z)
        if (role === 'monitor') {
            const comp = station.platform?.components || {}
            const east = Number(comp.e)
            const north = Number(comp.n)
            const up = Number(comp.u)
            if (Number.isFinite(east) && Number.isFinite(north) && Number.isFinite(up)) {
                if (entry.arrow) {
                    entry.group.remove(entry.arrow)
                    entry.arrow.dispose?.()
                }
                const vector = new THREE.Vector3(east, up, -north)
                const magnitude = vector.length()
                if (magnitude > 0.05) {
                    const arrow = new THREE.ArrowHelper(
                        vector.clone().normalize(),
                        new THREE.Vector3(0, 1.2, 0),
                        Math.max(2.2, magnitude * 1.2),
                        '#c3a6ff',
                        1.6,
                        0.9,
                    )
                    arrow.line.material.depthTest = false
                    arrow.cone.material.depthTest = false
                    arrow.line.renderOrder = 9
                    arrow.cone.renderOrder = 9
                    entry.group.add(arrow)
                    entry.arrow = arrow
                }
            }
        }
    }
    for (const [id, entry] of [...gnssEntries]) {
        if (wanted.has(id)) continue
        disposeGnssEntry(entry)
        gnssEntries.delete(id)
    }
}

function disposePiezoEntry(entry) {
    for (const mesh of [entry.tube, entry.water, entry.collar]) {
        if (!mesh) continue
        piezoGroup?.remove(mesh)
        mesh.geometry?.dispose?.()
        mesh.material?.dispose?.()
    }
}

/**
 * 测压管几何：管口/管底高程来自平台台账，水位来自“测点高程 + 渗压/γw”。
 * 管体半透明且不做深度测试，保证从坝体外也能看到管内水柱；缺几何字段的站不画。
 */
function syncPiezometers() {
    if (!piezoGroup) return
    const wanted = new Set()
    // 断面沿坝轴线排开：第一个断面在 x=62，后续断面每 30 单位一档；
    // 沿断面位置映射到下游方向的 z，使同一断面的 3 根管连成一条线。
    const sectionIds = [...new Set(
        props.stations
            .map((station) => Number(station.platform?.section_id))
            .filter((value) => Number.isFinite(value)),
    )].sort((a, b) => a - b)
    for (const station of props.stations) {
        const platform = station.platform
        const top = Number(platform?.pipe_top_elevation)
        const bottom = Number(platform?.pipe_bottom_elevation)
        if (!Number.isFinite(top) || !Number.isFinite(bottom) || top <= bottom) continue
        const anchor = station.layout || STATION_ANCHORS[station.id]
        if (!anchor) continue
        const sectionId = Number(platform?.section_id)
        const sectionIndex = sectionIds.indexOf(sectionId)
        const offset = Number(platform?.section_offset_m)
        const pipeX = 62 - Math.max(0, sectionIndex) * 30
        const pipeZ = 79 + (Number.isFinite(offset) ? offset - 8 : 0)
        wanted.add(station.id)
        const bottomY = SCENE.elevationToY(bottom)
        const topY = SCENE.elevationToY(top)
        let entry = piezoEntries.get(station.id)
        if (!entry) {
            const tube = new THREE.Mesh(
                new THREE.CylinderGeometry(0.34, 0.34, topY - bottomY, 14, 1, true),
                new THREE.MeshBasicMaterial({ color: '#b8d3da', transparent: true, opacity: 0.16, depthTest: false, side: THREE.DoubleSide }),
            )
            tube.position.set(pipeX, (topY + bottomY) / 2, pipeZ)
            tube.renderOrder = 7
            const water = new THREE.Mesh(
                new THREE.CylinderGeometry(0.24, 0.24, 1, 12),
                new THREE.MeshBasicMaterial({ color: '#5fe3ff', transparent: true, opacity: 0.5, depthTest: false }),
            )
            water.renderOrder = 8
            const collar = new THREE.Mesh(
                new THREE.TorusGeometry(0.4, 0.06, 8, 18),
                new THREE.MeshBasicMaterial({ color: '#9fb8c0', transparent: true, opacity: 0.8, depthTest: false }),
            )
            collar.rotation.x = Math.PI / 2
            collar.position.set(pipeX, topY, pipeZ)
            collar.renderOrder = 8
            piezoGroup.add(tube, water, collar)
            entry = { tube, water, collar, x: pipeX, z: pipeZ, bottomY, topY, waterY: bottomY, offset: 0, sectionId }
            piezoEntries.set(station.id, entry)
        }
        entry.x = pipeX
        entry.z = pipeZ
        entry.offset = offset
        entry.sectionId = sectionId
        const sensorElevation = Number(platform?.elevation)
        const pressure = Number(station.value)
        const waterElevation = Number.isFinite(sensorElevation) && Number.isFinite(pressure)
            ? sensorElevation + pressure / 9.80665
            : null
        entry.waterY = waterElevation === null
            ? bottomY
            : THREE.MathUtils.clamp(SCENE.elevationToY(waterElevation), bottomY + 0.3, topY)
    }
    for (const [id, entry] of [...piezoEntries]) {
        if (wanted.has(id)) continue
        disposePiezoEntry(entry)
        piezoEntries.delete(id)
    }
    rebuildPiezometricLine()
    updatePiezometerWater()
}

/** 每个断面单独连一条浸润线：按沿断面位置排序，绝不跨断面连线。 */
function rebuildPiezometricLine() {
    if (!piezoGroup) return
    const groups = new Map()
    for (const entry of piezoEntries.values()) {
        if (!Number.isFinite(entry.offset) || !Number.isFinite(entry.sectionId)) continue
        if (!groups.has(entry.sectionId)) groups.set(entry.sectionId, [])
        groups.get(entry.sectionId).push(entry)
    }
    for (const [sectionId, entries] of groups) {
        entries.sort((a, b) => a.offset - b.offset)
        if (entries.length < 2) continue
        const positions = new Float32Array(entries.length * 3)
        entries.forEach((entry, index) => {
            positions[index * 3] = entry.x
            positions[index * 3 + 1] = entry.waterY
            positions[index * 3 + 2] = entry.z
        })
        const geometry = new THREE.BufferGeometry()
        geometry.setAttribute('position', new THREE.BufferAttribute(positions, 3))
        let line = piezoLines.get(sectionId)
        if (line) {
            line.geometry?.dispose?.()
            line.geometry = geometry
        } else {
            line = new THREE.Line(geometry, new THREE.LineBasicMaterial({ color: '#5fe3ff', transparent: true, opacity: 0.75, depthTest: false }))
            line.renderOrder = 9
            piezoGroup.add(line)
            piezoLines.set(sectionId, line)
        }
    }
    for (const [sectionId, line] of [...piezoLines]) {
        if (groups.has(sectionId)) continue
        piezoGroup.remove(line)
        line.geometry?.dispose?.()
        line.material?.dispose?.()
        piezoLines.delete(sectionId)
    }
}

/** 水柱高度按当前水位刷新；只在同步测站时调用，轮询频率足够。 */
function updatePiezometerWater() {
    for (const entry of piezoEntries.values()) {
        const height = Math.max(0.2, entry.waterY - entry.bottomY)
        entry.water.scale.y = height
        entry.water.position.set(entry.x, entry.bottomY + height / 2, entry.z)
    }
}

// 分析工具：剖切、量测、高程查询、淹没推演、渗流剖面、泄流粒子。
// 所有结果都是示意：剖面按测点插值，淹没按程序化地形高程判定，不是实测。
let measureLayer = null
const measurePoints = []
let seepageLayer = null
let inundationMesh = null
let demState = null
let flowPoints = null
let clipPlane = null
let lastElevationAt = 0

function disposeNode(node) {
    node.traverse?.((child) => {
        child.geometry?.dispose?.()
        const list = Array.isArray(child.material) ? child.material : [child.material]
        // material.dispose() 不释放贴图，纹理必须单独 dispose，否则换层后旧底板一直占显存
        for (const material of list.filter(Boolean)) {
            for (const value of Object.values(material)) if (value?.isTexture) value.dispose?.()
            material.dispose?.()
        }
    })
}

function surfaceHit(event) {
    const cam = activeCamera()
    if (!cam || !canvasEl) return null
    const rect = canvasEl.getBoundingClientRect()
    pointerNdc.set(
        ((event.clientX - rect.left) / rect.width) * 2 - 1,
        -((event.clientY - rect.top) / rect.height) * 2 + 1,
    )
    raycaster.setFromCamera(pointerNdc, cam)
    const targets = [terrain]
    if (damRefs?.group) targets.push(damRefs.group)
    if (lakeMesh) targets.push(lakeMesh)
    if (riverMesh) targets.push(riverMesh)
    const hits = raycaster.intersectObjects(targets, true)
    return hits.length ? hits[0] : null
}

function ensureMeasureLayer() {
    if (!measureLayer) {
        measureLayer = new THREE.Group()
        measureLayer.name = 'measure-layer'
        root.add(measureLayer)
    }
    return measureLayer
}

function clearMeasure() {
    if (!measureLayer) return
    for (const child of [...measureLayer.children]) {
        disposeNode(child)
        measureLayer.remove(child)
    }
    measurePoints.length = 0
}

function addMeasurePoint(point) {
    measurePoints.push(point.clone())
    const dot = new THREE.Mesh(
        new THREE.SphereGeometry(0.65, 10, 8),
        new THREE.MeshBasicMaterial({ color: '#7ee0c8', depthTest: false, transparent: true, opacity: 0.95 }),
    )
    dot.position.copy(point)
    dot.renderOrder = 30
    ensureMeasureLayer().add(dot)
    if (measurePoints.length < 2) return
    const [a, b] = measurePoints
    const line = new THREE.Line(
        new THREE.BufferGeometry().setFromPoints([a, b]),
        new THREE.LineBasicMaterial({ color: '#7ee0c8', depthTest: false, transparent: true, opacity: 0.95 }),
    )
    line.renderOrder = 29
    ensureMeasureLayer().add(line)
    const horizontal = Math.hypot(b.x - a.x, b.z - a.z)
    emit('measure', { horizontal, rise: b.y - a.y, distance: a.distanceTo(b) })
    // 两点成一段后清空数组，下一次点击开始新的一段；已画的图形保留到用户清除。
    measurePoints.length = 0
}

/** 全局裁剪面：按 z 切开模型看内部结构，不改变任何数据。 */
function applyClipping() {
    const instance = renderer.instance
    if (!instance) return
    if (!props.tools?.sliceOn) {
        instance.clippingPlanes = []
        return
    }
    const z = Number(props.tools.sliceZ)
    if (!clipPlane) clipPlane = new THREE.Plane(new THREE.Vector3(0, 0, -1), Number.isFinite(z) ? z : 90)
    clipPlane.constant = Number.isFinite(z) ? z : 90
    instance.localClippingEnabled = true
    instance.clippingPlanes = [clipPlane]
}

function buildInundation() {
    if (inundationMesh) return
    const geometry = new THREE.PlaneGeometry(
        TERRAIN_BOUNDS.maxX - TERRAIN_BOUNDS.minX,
        TERRAIN_BOUNDS.maxZ - TERRAIN_BOUNDS.minZ,
        1,
        1,
    )
    geometry.rotateX(-Math.PI / 2)
    const material = new THREE.ShaderMaterial({
        uniforms: {
            uLevel: { value: 0 },
            uTex: { value: getHeightTexture() },
            uBounds: {
                value: new THREE.Vector4(
                    TERRAIN_BOUNDS.minX,
                    TERRAIN_BOUNDS.minZ,
                    TERRAIN_BOUNDS.maxX,
                    TERRAIN_BOUNDS.maxZ,
                ),
            },
            uElevMin: { value: HEIGHT_TEXTURE_MIN },
            uElevSpan: { value: HEIGHT_TEXTURE_SPAN },
            uColor: { value: new THREE.Color('#3aa7c9') },
        },
        vertexShader: `
            varying vec2 vXZ;
            void main() {
                vec4 world = modelMatrix * vec4(position, 1.0);
                vXZ = world.xz;
                gl_Position = projectionMatrix * viewMatrix * world;
            }
        `,
        fragmentShader: `
            uniform float uLevel;
            uniform sampler2D uTex;
            uniform vec4 uBounds;
            uniform vec3 uColor;
            uniform float uElevMin;
            uniform float uElevSpan;
            varying vec2 vXZ;
            void main() {
                vec2 uv = vec2(
                    (vXZ.x - uBounds.x) / (uBounds.z - uBounds.x),
                    (vXZ.y - uBounds.y) / (uBounds.w - uBounds.y)
                );
                if (uv.x < 0.0 || uv.x > 1.0 || uv.y < 0.0 || uv.y > 1.0) discard;
                // 高程纹理是 16 位打包在 R/G 两个通道，只读 R 会丢掉精度
                vec2 packed = texture2D(uTex, uv).rg;
                float elevation = uElevMin + ((packed.r * 65280.0 + packed.g * 255.0) / 65535.0) * uElevSpan;
                float terrainY = (elevation - ${SCENE.datumElevation.toFixed(1)}) * 1.6;
                if (terrainY > uLevel) discard;
                gl_FragColor = vec4(uColor, 0.34);
            }
        `,
        transparent: true,
        depthWrite: false,
        side: THREE.DoubleSide,
    })
    inundationMesh = new THREE.Mesh(geometry, material)
    inundationMesh.name = 'inundation-illustrative'
    inundationMesh.renderOrder = 6
    inundationMesh.visible = false
    inundationMesh.position.set(
        (TERRAIN_BOUNDS.minX + TERRAIN_BOUNDS.maxX) / 2,
        0,
        (TERRAIN_BOUNDS.minZ + TERRAIN_BOUNDS.maxZ) / 2,
    )
    root.add(inundationMesh)
}

function updateInundation() {
    if (!inundationMesh) return
    const on = Boolean(props.tools?.inundationOn)
    inundationMesh.visible = on
    if (!on) return
    const level = Number(props.tools?.inundationLevel)
    const y = SCENE.elevationToY(Number.isFinite(level) ? level : props.level)
    inundationMesh.position.y = y
    inundationMesh.material.uniforms.uLevel.value = y
}

/**
 * 洪水演进：断面水深来自平台简化运动波模型，这里只负责把“水深 + 到达时间”
 * 叠到本地示意地形上求淹没范围。颜色越深表示水深越大，亮边是正在推进的洪峰前沿。
 * 旱地上不画水，未到达前也不画，避免把整片河谷提前涂成淹没区。
 */
let floodMesh = null
let floodUniforms = null
const FLOOD_SECTIONS = 16

function buildFloodLayer() {
    if (floodMesh) return
    const zStart = SCENE.dam.zToe
    const zEnd = TERRAIN_BOUNDS.maxZ
    const geometry = new THREE.PlaneGeometry(TERRAIN_BOUNDS.maxX - TERRAIN_BOUNDS.minX, zEnd - zStart, 1, 1)
    geometry.rotateX(-Math.PI / 2)
    floodUniforms = {
        uTex: { value: getHeightTexture() },
        uBounds: {
            value: new THREE.Vector4(TERRAIN_BOUNDS.minX, TERRAIN_BOUNDS.minZ, TERRAIN_BOUNDS.maxX, TERRAIN_BOUNDS.maxZ),
        },
        uElevMin: { value: HEIGHT_TEXTURE_MIN },
        uElevSpan: { value: HEIGHT_TEXTURE_SPAN },
        uSectionZ: { value: new Float32Array(FLOOD_SECTIONS) },
        uDepth: { value: new Float32Array(FLOOD_SECTIONS) },
        uArrival: { value: new Float32Array(FLOOD_SECTIONS) },
        uTimeMin: { value: 0 },
        uShallow: { value: new THREE.Color('#5fc6e8') },
        uDeep: { value: new THREE.Color('#1c5f8c') },
        uFront: { value: new THREE.Color('#d8f6ff') },
    }
    const material = new THREE.ShaderMaterial({
        uniforms: floodUniforms,
        vertexShader: `
            varying vec2 vXZ;
            void main() {
                vec4 world = modelMatrix * vec4(position, 1.0);
                vXZ = world.xz;
                gl_Position = projectionMatrix * viewMatrix * world;
            }
        `,
        fragmentShader: `
            uniform sampler2D uTex;
            uniform vec4 uBounds;
            uniform float uElevMin;
            uniform float uElevSpan;
            uniform float uSectionZ[${FLOOD_SECTIONS}];
            uniform float uDepth[${FLOOD_SECTIONS}];
            uniform float uArrival[${FLOOD_SECTIONS}];
            uniform float uTimeMin;
            uniform vec3 uShallow;
            uniform vec3 uDeep;
            uniform vec3 uFront;
            varying vec2 vXZ;

            float terrainY(vec2 uv) {
                vec2 packed = texture2D(uTex, uv).rg;
                float elevation = uElevMin + ((packed.r * 65280.0 + packed.g * 255.0) / 65535.0) * uElevSpan;
                return (elevation - ${SCENE.datumElevation.toFixed(1)}) * 1.6;
            }

            void main() {
                vec2 uv = vec2(
                    (vXZ.x - uBounds.x) / (uBounds.z - uBounds.x),
                    (vXZ.y - uBounds.y) / (uBounds.w - uBounds.y)
                );
                if (uv.x < 0.0 || uv.x > 1.0 || uv.y < 0.0 || uv.y > 1.0) discard;
                float depth = 0.0;
                float arrival = 0.0;
                for (int i = 0; i < ${FLOOD_SECTIONS - 1}; i++) {
                    float z0 = uSectionZ[i];
                    float z1 = uSectionZ[i + 1];
                    if (vXZ.y >= z0 && vXZ.y <= z1) {
                        float span = max(z1 - z0, 0.0001);
                        float t = clamp((vXZ.y - z0) / span, 0.0, 1.0);
                        depth = mix(uDepth[i], uDepth[i + 1], t);
                        arrival = mix(uArrival[i], uArrival[i + 1], t);
                    }
                }
                if (depth <= 0.01) discard;
                // 以河心高程为水面基准：断面水深来自平台模型，横向淹没范围由本地高程决定。
                float bedY = terrainY(vec2(0.5, uv.y));
                float stageY = bedY + depth * 1.6;
                float cellY = terrainY(uv);
                if (cellY > stageY - 0.02) discard;
                float wet = smoothstep(arrival, arrival + 1.5, uTimeMin);
                if (wet <= 0.01) discard;
                float localDepth = clamp((stageY - cellY) / 1.6, 0.0, depth);
                vec3 color = mix(uShallow, uDeep, clamp(localDepth / max(depth, 0.2), 0.0, 1.0));
                float front = 1.0 - clamp(abs(uTimeMin - arrival) / 1.8, 0.0, 1.0);
                color = mix(color, uFront, front * 0.55);
                gl_FragColor = vec4(color, (0.30 + 0.22 * clamp(localDepth / 2.0, 0.0, 1.0)) * wet);
            }
        `,
        transparent: true,
        depthWrite: false,
        side: THREE.DoubleSide,
    })
    floodMesh = new THREE.Mesh(geometry, material)
    floodMesh.name = 'flood-propagation-illustrative'
    floodMesh.renderOrder = 7
    floodMesh.visible = false
    floodMesh.position.set(0, 0, (zStart + zEnd) / 2)
    root.add(floodMesh)
}

function syncFloodSections() {
    if (!floodUniforms) return
    const sections = Array.isArray(props.flood?.sections) ? props.flood.sections : []
    const zs = floodUniforms.uSectionZ.value
    const depths = floodUniforms.uDepth.value
    const arrivals = floodUniforms.uArrival.value
    let lastZ = Number(sections[sections.length - 1]?.z) || TERRAIN_BOUNDS.maxZ
    for (let i = 0; i < FLOOD_SECTIONS; i += 1) {
        const item = sections[i]
        if (item && Number.isFinite(Number(item.z))) {
            zs[i] = Number(item.z)
            depths[i] = Math.max(0, Number(item.depth) || 0)
            arrivals[i] = Math.max(0, Number(item.arrivalMin) || 0)
            lastZ = zs[i]
        } else {
            // 未用到的槽位收在最后一节之后、深度为 0，避免插值出一条长尾。
            zs[i] = lastZ + 1 + i * 0.001
            depths[i] = 0
            arrivals[i] = 0
        }
    }
    floodUniforms.uTimeMin.value = Number(props.flood?.timeMin) || 0
}

function updateFlood() {
    if (!floodMesh) return
    const on = Boolean(props.flood?.visible) && (props.flood?.sections || []).length > 1
    floodMesh.visible = on
    if (!on) return
    syncFloodSections()
}

/**
 * DEM 高程底板：只在现场提供高程影像时启用，同时替换地形顶点、水面岸线判断和淹没遮罩；
 * 未配置时保持程序化示意地形，并明确告知淹没范围是示意。
 */
async function syncDem() {
    const config = props.dem || {}
    const url = typeof config.url === 'string' ? config.url.trim() : ''
    if (!url) {
        emit('dem', { loaded: false, reason: '未配置 DEM，使用程序化地形' })
        return
    }
    if (demState?.url === url) return
    try {
        const dem = await loadDem(config)
        if (!dem) return
        demState?.dispose?.()
        demState = dem
        const span = Math.max(dem.maxElevation - dem.minElevation, 1e-6)
        if (terrain) applyDemToTerrain(terrain, dem)
        for (const mesh of [lakeMesh, riverMesh]) {
            if (mesh) applyWaterHeightSource(mesh, { texture: dem.texture, minElevation: dem.minElevation, span })
        }
        if (inundationMesh) {
            const uniforms = inundationMesh.material.uniforms
            uniforms.uTex.value = dem.texture
            uniforms.uElevMin.value = dem.minElevation
            uniforms.uElevSpan.value = span
            inundationMesh.name = 'inundation-dem'
        }
        if (floodUniforms) {
            floodUniforms.uTex.value = dem.texture
            floodUniforms.uElevMin.value = dem.minElevation
            floodUniforms.uElevSpan.value = span
        }
        emit('dem', {
            loaded: true,
            label: dem.label,
            source: dem.source,
            note: dem.note,
            minElevation: dem.minElevation,
            maxElevation: dem.maxElevation,
        })
    } catch (error) {
        emit('dem', { loaded: false, reason: `DEM 加载失败：${error?.message || error}` })
    }
}

let trackLayer = null

/** 巡检轨迹：按台账坐标配准到示意地形，虚线只表达先后顺序，不是实测 GPS 原始点。 */
function buildTrack() {
    if (trackLayer) {
        disposeNode(trackLayer)
        root.remove(trackLayer)
        trackLayer = null
    }
    const points = Array.isArray(props.track) ? props.track : []
    if (!points.length) return
    trackLayer = new THREE.Group()
    trackLayer.name = 'inspection-track-illustrative'
    const vectors = points.map((item) => new THREE.Vector3(item.x, item.y, item.z))
    if (vectors.length > 1) {
        const line = new THREE.Line(
            new THREE.BufferGeometry().setFromPoints(vectors),
            new THREE.LineDashedMaterial({
                color: '#ffd166',
                dashSize: 1.5,
                gapSize: 1.1,
                transparent: true,
                opacity: 0.85,
                depthTest: false,
            }),
        )
        line.computeLineDistances()
        line.renderOrder = 26
        trackLayer.add(line)
    }
    for (const vector of vectors) {
        const dot = new THREE.Mesh(
            new THREE.SphereGeometry(0.4, 8, 6),
            new THREE.MeshBasicMaterial({ color: '#ffd166', depthTest: false, transparent: true, opacity: 0.9 }),
        )
        dot.position.copy(vector)
        dot.renderOrder = 27
        trackLayer.add(dot)
    }
    trackLayer.visible = Boolean(props.tools?.trackOn)
    root.add(trackLayer)
}

function buildSeepage() {
    if (seepageLayer) {
        disposeNode(seepageLayer)
        root.remove(seepageLayer)
        seepageLayer = null
    }
    const points = Array.isArray(props.seepage) ? props.seepage : []
    if (!points.length) return
    seepageLayer = new THREE.Group()
    seepageLayer.name = 'seepage-illustrative'
    const vectors = points.map((item) => new THREE.Vector3(item.x, item.y, item.z))
    if (vectors.length > 1) {
        const line = new THREE.Line(
            new THREE.BufferGeometry().setFromPoints(vectors),
            new THREE.LineDashedMaterial({
                color: '#8affc1',
                dashSize: 1.2,
                gapSize: 0.8,
                transparent: true,
                opacity: 0.9,
                depthTest: false,
            }),
        )
        line.computeLineDistances()
        line.renderOrder = 24
        seepageLayer.add(line)
    }
    for (const vector of vectors) {
        const dot = new THREE.Mesh(
            new THREE.SphereGeometry(0.5, 8, 6),
            new THREE.MeshBasicMaterial({ color: '#8affc1', depthTest: false, transparent: true, opacity: 0.9 }),
        )
        dot.position.copy(vector)
        dot.renderOrder = 25
        seepageLayer.add(dot)
    }
    seepageLayer.visible = Boolean(props.tools?.seepageOn)
    root.add(seepageLayer)
}

function buildFlowParticles() {
    if (flowPoints) return
    const count = 520
    const positions = new Float32Array(count * 3)
    for (let i = 0; i < count; i += 1) {
        positions[i * 3] = (Math.random() - 0.5) * 50
        positions[i * 3 + 1] = 27 - Math.random() * 2
        positions[i * 3 + 2] = 74 + Math.random() * 30
    }
    const geometry = new THREE.BufferGeometry()
    geometry.setAttribute('position', new THREE.BufferAttribute(positions, 3))
    const material = new THREE.PointsMaterial({
        color: '#bfeaff',
        size: 1.1,
        transparent: true,
        opacity: 0.8,
        depthWrite: false,
        blending: THREE.AdditiveBlending,
    })
    flowPoints = new THREE.Points(geometry, material)
    flowPoints.name = 'spill-flow-particles'
    flowPoints.visible = false
    root.add(flowPoints)
}

let baseLayerGroup = null
// 换层代际号：loadBaseLayer 异步可达秒级，防止先发慢请求完成时覆盖掉已就位的新层级
let baseLayerSyncToken = 0
let baseLayerCheckAt = 0
let fusionPlane = null
let fusionVideo = null

/**
 * 实景底板：按 selected 选 3DGS / 3D Tiles / GLB，未配置时继续用示意地形并明确告知。
 * 合成底板会替代程序化地形显示（几何来自同一张高程，叠着画会闪面）。
 */
let sparkRenderer = null
async function ensureSparkRenderer() {
    if (sparkRenderer) return sparkRenderer
    const { SparkRenderer } = await import('../../vendor/spark.module.js')
    const instance = renderer?.instance
    if (!instance) throw new Error('渲染器未就绪，无法启用 3DGS')
    sparkRenderer = new SparkRenderer({ renderer: instance })
    sparkRenderer.name = 'spark-renderer'
    root.add(sparkRenderer)
    return sparkRenderer
}

function setTerrainReplaced(replaced) {
    if (terrain) terrain.visible = !replaced
    if (landscape) landscape.visible = !replaced
}

function disposeBaseLayer() {
    if (!baseLayerGroup) return
    baseLayerGroup.userData.splatMesh?.dispose?.()
    disposeNode(baseLayerGroup)
    root.remove(baseLayerGroup)
    baseLayerGroup = null
}

async function syncBaseLayer(distance = 0) {
    const config = props.baseLayer || {}
    const entry = resolveBaseLayerEntry(config, distance)
    const token = ++baseLayerSyncToken
    if (!entry) {
        if (baseLayerGroup) disposeBaseLayer()
        setTerrainReplaced(false)
        emit('base-layer', { loaded: false, label: config.label || '', reason: '未选择实景底板，当前为程序化地形' })
        return
    }
    if (baseLayerGroup?.userData?.baseLayerUrl === entry.url) return
    try {
        if (entry.kind === '3dgs' || entry.kind === 'splat') await ensureSparkRenderer()
        if (token !== baseLayerSyncToken) return
        const cam = activeCamera()
        const scene = await loadBaseLayer(config, distance, { cameraPosition: cam?.position || null })
        if (!scene) throw new Error('模型中没有可用场景')
        if (token !== baseLayerSyncToken) {
            // 更新的换层请求已先完成，这份迟到结果就地释放，不覆盖现层级
            scene.userData.splatMesh?.dispose?.()
            disposeNode(scene)
            return
        }
        disposeBaseLayer()
        baseLayerGroup = scene
        baseLayerGroup.name = 'base-layer'
        root.add(baseLayerGroup)
        setTerrainReplaced(Boolean(scene.userData.replacesTerrain))
        const label = scene.userData.baseLayerLabel || entry.label || entry.url
        const kind = scene.userData.baseLayerKind || 'glb'
        emit('base-layer', {
            loaded: true,
            kind,
            label,
            simulated: Boolean(scene.userData.baseLayerSimulated),
            replacesTerrain: Boolean(scene.userData.replacesTerrain),
            splats: scene.userData.splatCount || undefined,
        })
        if (scene.userData.tilesReady) {
            scene.userData.tilesReady
                .then((stats) => {
                    if (baseLayerGroup !== scene) return
                    emit('base-layer', {
                        loaded: true,
                        kind: '3d-tiles',
                        label,
                        simulated: Boolean(scene.userData.baseLayerSimulated),
                        replacesTerrain: Boolean(scene.userData.replacesTerrain),
                        tiles: stats.tiles,
                        failed: stats.failed,
                        skipped: stats.skipped,
                        errors: stats.errors.slice(0, 3),
                    })
                })
                .catch(() => {})
        }
    } catch (error) {
        if (token !== baseLayerSyncToken) return // 迟到的失败不推翻已就位的新层级
        // 加载失败就退回示意地形，绝不留下半张底板冒充实景。
        disposeBaseLayer()
        setTerrainReplaced(false)
        emit('base-layer', { loaded: false, label: entry.label || '', reason: `底板加载失败：${error?.message || error}` })
    }
}

/** 视频融合：只有配置了视频地址并显式打开时才投影到坝面，不播放替代画面。 */
/** 四角标定的视频贴面：按给定四个角直接构造四边形，不做透视校正。 */
function quadFromCorners(corners) {
    const points = corners.map((corner) => new THREE.Vector3(Number(corner.x) || 0, Number(corner.y) || 0, Number(corner.z) || 0))
    const [a, b, c, d] = points
    const geometry = new THREE.BufferGeometry()
    geometry.setAttribute('position', new THREE.Float32BufferAttribute([
        a.x, a.y, a.z, b.x, b.y, b.z, c.x, c.y, c.z,
        a.x, a.y, a.z, c.x, c.y, c.z, d.x, d.y, d.z,
    ], 3))
    geometry.setAttribute('uv', new THREE.Float32BufferAttribute([0, 1, 1, 1, 1, 0, 0, 1, 1, 0, 0, 0], 2))
    geometry.computeVertexNormals()
    return geometry
}

function syncVideoFusion() {
    const enabled = Boolean(props.videoFusion?.enabled)
    const url = String(props.videoFusion?.url || '')
    if (!enabled || !url) {
        if (fusionPlane) fusionPlane.visible = false
        return
    }
    if (!fusionPlane || fusionVideo?.dataset?.src !== url) {
        if (fusionPlane) {
            disposeNode(fusionPlane)
            root.remove(fusionPlane)
        }
        fusionVideo?.pause?.()
        fusionVideo = document.createElement('video')
        fusionVideo.crossOrigin = 'anonymous'
        fusionVideo.muted = true
        fusionVideo.loop = true
        fusionVideo.playsInline = true
        fusionVideo.dataset.src = url
        fusionVideo.src = url
        const texture = new THREE.VideoTexture(fusionVideo)
        texture.colorSpace = THREE.SRGBColorSpace
        const corners = Array.isArray(props.videoFusion?.corners) ? props.videoFusion.corners : []
        const calibrated = corners.length === 4 && corners.every((corner) => corner && Number.isFinite(Number(corner.x)))
        fusionPlane = new THREE.Mesh(
            calibrated ? quadFromCorners(corners) : new THREE.PlaneGeometry(60, 34),
            new THREE.MeshBasicMaterial({ map: texture, transparent: true, opacity: 0.9, side: THREE.DoubleSide }),
        )
        // 四角标定给的是画面四角在场景里的位置；没有标定时退回示意贴面，不假称已配准。
        fusionPlane.name = calibrated ? 'video-fusion-calibrated' : 'video-fusion-illustrative'
        if (!calibrated) fusionPlane.position.set(0, 20, 74.5)
        fusionPlane.renderOrder = 8
        root.add(fusionPlane)
    }
    fusionPlane.visible = true
    fusionVideo.play?.().catch(() => {})
}

function updateFlowParticles(dt) {    if (!flowPoints) return
    const on = Boolean(props.tools?.flowOn) && props.gate > 0.5
    flowPoints.visible = on
    if (!on) return
    const attribute = flowPoints.geometry.attributes.position
    const speed = 16 + props.gate * 0.35
    for (let i = 0; i < attribute.count; i += 1) {
        let z = attribute.getZ(i) + speed * dt
        let y = attribute.getY(i) - speed * dt * 0.58
        if (z > 152 || y < -1.2) {
            z = 74 + Math.random() * 4
            y = 27 - Math.random() * 2
        }
        attribute.setZ(i, z)
        attribute.setY(i, y)
    }
    attribute.needsUpdate = true
}

const BAND_SPECS = [
    { key: 'flood', color: '#ffb454', opacity: 0.13 },
    { key: 'crest', color: '#ff6b6b', opacity: 0.07 },
]
const OBJECT_PRIORITY = { risk: 3, hazard: 4, dike: 2, inspection: 1, video: 0 }
let hoverObjectKey = ''

/** 对象落地高度：按上游库面/下游尾水分别取参考水位，坝体范围不低于坝顶，避免浮空或埋进坝体。 */
function objectGroundY(x, z, waterYValue, tailYValue) {
    const reference = z > SCENE.dam.zToe ? tailYValue : waterYValue
    const ground = demState ? SCENE.elevationToY(demState.elevationAt(x, z)) : terrainHeight(x, z)
    let base = Math.max(ground, reference + 0.8)
    const onDam = z > SCENE.dam.zStart - 12 && z < SCENE.dam.zToe + 4 && Math.abs(x) < SCENE.dam.halfLength + 10
    if (onDam) base = Math.max(base, SCENE.dam.crestY + 1.2)
    return base + 1.4
}

// 特征水位面：只表达“汛限/坝顶在哪一层高程”，不是淹没范围，也不代表现场地形。
function buildLevelBands() {
    if (!levelBands.length) {
        for (const spec of BAND_SPECS) {
            const mesh = new THREE.Mesh(
                new THREE.PlaneGeometry(1500, 1800),
                new THREE.MeshBasicMaterial({
                    color: spec.color,
                    transparent: true,
                    opacity: spec.opacity,
                    depthWrite: false,
                    side: THREE.DoubleSide,
                }),
            )
            mesh.rotation.x = -Math.PI / 2
            mesh.position.set(0, 0, -380)
            mesh.renderOrder = 2
            mesh.userData.bandKey = spec.key
            root.add(mesh)
            levelBands.push({ ...spec, mesh })
        }
    }
    syncLevelBands()
}

function syncLevelBands() {
    if (!levelBands.length) return
    const values = {
        flood: Number(props.levels?.flood_limit_level),
        crest: Number(props.levels?.crest_elevation),
    }
    for (const band of levelBands) {
        const value = values[band.key]
        const visible = Number.isFinite(value) && value > SCENE.reservoir.deadLevel
        band.mesh.visible = visible
        if (visible) band.mesh.position.y = SCENE.elevationToY(value)
    }
}

function disposeObjectLayer() {
    objectHitMeshes.length = 0
    objectMarkers.clear()
    if (!objectGroup) return
    objectGroup.traverse((node) => {
        node.geometry?.dispose?.()
        node.material?.map?.dispose?.()
        node.material?.dispose?.()
    })
    root.remove(objectGroup)
    objectGroup = null
}

function buildObjects() {
    disposeObjectLayer()
    objectGroup = new THREE.Group()
    objectGroup.name = 'business-objects'
    root.add(objectGroup)
    for (const item of props.objects) {
        if (!Number.isFinite(item.x) || !Number.isFinite(item.z)) continue
        const marker = createObjectMarker(item)
        marker.group.position.set(item.x, objectGroundY(item.x, item.z, waterY, tailY), item.z)
        objectGroup.add(marker.group)
        objectMarkers.set(marker.key, marker)
        objectHitMeshes.push(marker.hit, marker.sprite)
    }
    objectLabelAt = 0
}

function updateObjectGround(now) {
    if (!objectMarkers.size) return
    if (now - objectGroundAt < 400) return
    objectGroundAt = now
    for (const marker of objectMarkers.values()) {
        marker.group.position.y = objectGroundY(marker.item.x, marker.item.z, waterY, tailY)
    }
}

// 屏幕空间去重：同一块画面只保留优先级最高的标签，圆点和拾取体始终保留。
function updateObjectLabels(now) {
    if (!objectMarkers.size) return
    if (now - objectLabelAt < 260) return
    objectLabelAt = now
    const cam = activeCamera()
    if (!cam || !canvasEl) return
    const width = canvasEl.clientWidth
    const height = canvasEl.clientHeight
    const kept = []
    const ordered = [...objectMarkers.values()].sort(
        (a, b) => (OBJECT_PRIORITY[b.item.kind] ?? 0) - (OBJECT_PRIORITY[a.item.kind] ?? 0),
    )
    for (const marker of ordered) {
        marker.node.visible = true
        marker.ring.visible = true
        const world = marker.sprite.getWorldPosition(tmpVec3)
        const projected = world.clone().project(cam)
        const x = (projected.x * 0.5 + 0.5) * width
        const y = (-projected.y * 0.5 + 0.5) * height
        const inside = projected.z < 1 && x > 16 && x < width - 16 && y > 16 && y < height - 16
        const collision = kept.some((point) => Math.hypot(point.x - x, point.y - y) < 74)
        const hovered = hoverObjectKey && hoverObjectKey === marker.key
        // 选中测点后画面交给该测点：业务对象标签是固定世界尺寸，近景会挡住测点标签。
        marker.sprite.visible = inside && (hovered || (!props.selectedId && !collision))
        marker.ring.scale.setScalar(hovered ? 1.35 : 1)
        marker.ring.material.opacity = hovered ? 0.95 : 0.7
        if (marker.sprite.visible) kept.push({ x, y })
    }
}

function attachPointer() {
    canvasEl = canvasEl || document.querySelector('.rt-canvas canvas')
    if (!canvasEl) {
        nextTick(() => {
            canvasEl = document.querySelector('.rt-canvas canvas')
            if (canvasEl) bindPointer()
        })
        return
    }
    bindPointer()
}

function bindPointer() {
    if (!canvasEl || canvasEl.dataset.reservoirBound) return
    canvasEl.dataset.reservoirBound = '1'
    canvasEl.addEventListener('pointermove', onPointerMove)
    canvasEl.addEventListener('pointerdown', onPointerDown)
    canvasEl.addEventListener('pointerup', onPointerUp)
    canvasEl.addEventListener('pointerleave', onPointerLeave)
    canvasEl.addEventListener('pointercancel', onPointerLeave)
    canvasEl.addEventListener('wheel', onUserZoom, { passive: true })
    resizeObserver = new ResizeObserver(handleResize)
    resizeObserver.observe(canvasEl)
    handleResize()
}

let pointerDownAt = null

function pickTarget(event) {
    const cam = activeCamera()
    if (!cam || !canvasEl) return null
    const rect = canvasEl.getBoundingClientRect()
    pointerNdc.set(
        ((event.clientX - rect.left) / rect.width) * 2 - 1,
        -((event.clientY - rect.top) / rect.height) * 2 + 1,
    )
    raycaster.setFromCamera(pointerNdc, cam)
    const stationHit = raycaster
        .intersectObjects(hitMeshes.filter(object => object.visible && object.parent?.visible), false)[0]
    const objectHit = raycaster
        .intersectObjects(objectHitMeshes.filter(object => object.visible && object.parent?.visible), false)[0]
    if (stationHit && (!objectHit || stationHit.distance <= objectHit.distance)) {
        return { type: 'station', id: stationHit.object.userData.stationId }
    }
    if (objectHit) return { type: 'object', key: objectHit.object.userData.objectKey }
    return null
}

function onPointerMove(event) {
    if (pointerDownAt) {
        if (Math.hypot(event.clientX - pointerDownAt.x, event.clientY - pointerDownAt.y) > 6) {
            pointerDownAt.dragged = true
            finishFlight()
            cameraMode = 'manual'
            cruiseTimer = 0
        }
        return
    }
    const target = pickTarget(event)
    const id = target?.type === 'station' ? target.id : ''
    const objectKey = target?.type === 'object' ? target.key : ''
    if (id !== hoverId || objectKey !== hoverObjectKey) {
        hoverId = id
        hoverObjectKey = objectKey
        if (canvasEl) canvasEl.style.cursor = (id || objectKey) ? 'pointer' : ''
    }
    if (props.tools?.elevationOn && performance.now() - lastElevationAt > 80) {
        lastElevationAt = performance.now()
        const hit = surfaceHit(event)
        emit('elevation', hit ? SCENE.yToElevation(hit.point.y) : null)
    }
}

function onPointerDown(event) {
    if (pointerDownAt && pointerDownAt.id !== event.pointerId) {
        finishFlight()
        cameraMode = 'manual'
    }
    pointerDownAt = { x: event.clientX, y: event.clientY, id: event.pointerId, dragged: false }
}

function onUserZoom() {
    finishFlight()
    cameraMode = 'manual'
    cruiseTimer = 0
}

function onPointerUp(event) {
    if (!pointerDownAt) return
    const moved = Math.hypot(event.clientX - pointerDownAt.x, event.clientY - pointerDownAt.y)
    const dragged = pointerDownAt.dragged
    pointerDownAt = null
    if (moved > 6 || dragged) return
    if (props.tools?.measureOn) {
        const hit = surfaceHit(event)
        if (hit) addMeasurePoint(hit.point)
        return
    }
    const target = pickTarget(event)
    if (!target) return
    if (target.type === 'station') emit('select', target.id)
    else emit('select-object', target.key)
}

function onPointerLeave() {
    hoverId = ''
    pointerDownAt = null
    if (canvasEl) canvasEl.style.cursor = ''
}

function updateFocus() {
    const id = props.focus?.id
    const view = STATION_VIEWS[id]
    if (!view) {
        // 额外测站没有专门机位：从实体位置外推一个近景视角。距离要足够看清
        // 坝体上下文，太近会让业务对象标签铺满画面。
        const entry = markers.get(id)
        if (!entry) return
        const p = entry.anchorGroup.position
        const desired = { pos: [p.x + 72, p.y + 56, p.z + 112], target: [p.x, p.y, p.z] }
        cameraMode = 'focus'
        const adapted = fittedView(desired, stationViewBounds(id, desired.target))
        flyTo(adapted.pos, adapted.target, 1.5)
        return
    }
    cameraMode = 'focus'
    let desired = view
    if (id === 'level') {
        const y = SCENE.elevationToY(props.level)
        desired = { pos: [-64, y + 8, 14], target: [-58, y, 57.8] }
    } else if (id === 'tailwater') {
        const y = SCENE.elevationToY(props.tailwater)
        const gauge = damRefs.tailwaterGauge
        desired = { pos: [-17, y + 5.5, 137], target: [gauge.position.x, y, gauge.position.z] }
    }
    const adapted = fittedView(desired, stationViewBounds(id, desired.target))
    flyTo(adapted.pos, adapted.target, 1.5)
}

function updateStationPoses(t) {
    const cam = activeCamera()
    if (!cam || !canvasEl) return
    if (performance.now() - viewportAt > 250) {
        const next = labelViewport(canvasEl)
        // 0 尺寸视口会把标签全挤进无效区域；保留上一次有效视口。
        if (next.width >= 8 && next.height >= 8) {
            viewport = next
            viewportAt = performance.now()
        }
    }
    cam.updateMatrixWorld()
    root.updateMatrixWorld(true)
    const avoid = []
    // 被选测站优先获得安全区域，次级标签不会把它挤走。
    const entries = [...markers].sort(([a], [b]) => Number(b === props.selectedId) - Number(a === props.selectedId))
    for (const [id, entry] of entries) {
        const marker = entry.marker
        const selected = props.selectedId === id
        const hovered = hoverId === id
        const readingGauge = props.selectedId === 'level' || props.selectedId === 'tailwater'
        const close = cam.position.distanceTo(entry.anchorGroup.getWorldPosition(tmpVec3)) < 170
        if (id === 'level') entry.anchorGroup.position.y = waterY + 0.4
        if (id === 'tailwater') entry.anchorGroup.position.y = tailY + 0.4
        // 同类型的水位测站跟着水面走，不留在初始高度。
        if (entry.dynamicY === 'water') entry.anchorGroup.position.y = waterY + 0.4
        if (entry.dynamicY === 'tailwater') entry.anchorGroup.position.y = tailY + 0.4
        const showLabel = !readingGauge && ((!props.selectedId && id === 'level') || selected || hovered)
        marker.sprite.visible = showLabel && layoutStationLabel(marker, cam, viewport, { compact: !selected, avoid })
        marker.leader.visible = marker.sprite.visible
        marker.pillar.visible = false
        marker.node.visible = id !== 'seep' && !readingGauge && !close
        marker.ring.visible = id !== 'seep' && !readingGauge && !close
        marker.pulse.visible = id !== 'seep' && !readingGauge && !close && (selected || hovered)
        marker.hit.visible = !readingGauge || (id !== 'level' && id !== 'tailwater')
        // 近景关闭覆盖仪器的实体装饰；小拾取体仍可供交互。
        const scale = selected ? 1.1 : hovered ? 1.05 : 1
        marker.ring.scale.setScalar(scale)
        marker.node.rotation.y = t * 1.2
        const phase = (t * 0.55 + (id.length % 5) * 0.13) % 1
        marker.pulse.scale.setScalar(1 + phase * 1.1)
        marker.pulse.material.opacity = (1 - phase) * (selected ? 0.4 : 0.25)
    }
}

watch(
    () => props.dem,
    () => { syncDem() },
    { deep: true },
)

onMounted(async () => {
    raycaster = new THREE.Raycaster()
    pointerNdc = new THREE.Vector2()

    scene.value.fog = new THREE.Fog('#c5d4d2', 680, 2400)
    buildSky()
    buildLights()
    terrain = createTerrain()
    root.add(terrain)
    landscape = createLandscape()
    root.add(landscape)
    buildWater()
    buildDam()
    piezoGroup = new THREE.Group()
    piezoGroup.name = 'piezometer-tubes'
    root.add(piezoGroup)
    gnssGroup = new THREE.Group()
    gnssGroup.name = 'gnss-network'
    root.add(gnssGroup)
    syncStations()
    buildLevelBands()
    buildObjects()
    buildInundation()
    buildFloodLayer()
    syncDem()
    buildFlowParticles()
    buildSeepage()
    buildTrack()
    applyClipping()
    syncBaseLayer()
    syncVideoFusion()
    weatherEffects = createWeatherEffects({ mobile: window.innerWidth <= 700 })
    root.add(weatherEffects.group)
    buildNightLights()
    applyEnvironment()
    applyQuality()

    ready.value = true
    // getState 只读快照：镜头/巡航是纯客户端状态，排障时不用猜 animate 是否在推进。
    if (typeof window !== 'undefined') window.__rtWorld = { root, scene: scene.value, damRefs, lakeMesh, riverMesh, landscape, getCamera: () => activeCamera(), getControls: () => currentControl(), getRenderer: () => renderer.instance, stats, terrain, THREE, getState: () => ({ cruise: props.cruise, cameraMode, flyActive: fly.active, flyT: fly.t, cruiseTimer, cruiseIndex, selectedId: props.selectedId }) }
    await nextTick()

    const cam = activeCamera()
    const ctrl = currentControl()
    if (cam && ctrl) {
        canvasEl = document.querySelector('.rt-canvas canvas')
        if (canvasEl) {
            const rect = canvasEl.getBoundingClientRect()
            const fallback = Math.max(1, window.innerWidth) / Math.max(1, window.innerHeight)
            // 挂载时面板可能还没量到尺寸（宽 0）；如果用 0 算 aspect，首次 fit 就会把机位推到天外。
            cam.aspect = rect.width >= 8 && rect.height >= 8 ? rect.width / rect.height : (fallback >= 0.2 ? fallback : 1.6)
            cam.updateProjectionMatrix()
        }
        const view = fittedView(overviewView())
        fittedPose = view
        cam.position.set(...view.pos)
        ctrl.target.set(...view.target)
        ctrl.update?.()
    }
    attachPointer()

    // 帧时间以真实时间为准：Tres 传的 delta 在 rAF 与下面的补帧定时器之间不稳定，
    // 实测同一段 1.5s 的镜头飞行有时 2.5s 完成、有时十几秒才走一半；兼容旧口径还会
    // 让动画时间快进（曾测到 1.76 倍）。统一用 wall clock，两种驱动共用一套推进。
    let lastFrameAt = performance.now()
    const animate = () => {
        const now = performance.now()
        lastAnimationAt = now
        const dt = Math.min(Math.max((now - lastFrameAt) / 1000, 0), 2)
        lastFrameAt = now
        stats.frames += 1
        const sampleTime = now - stats.startedAt
        if (sampleTime >= 1000) {
            stats.fps = Math.round(stats.frames * 1000 / sampleTime)
            stats.frames = 0
            stats.startedAt = now
        }
        clock.elapsed += dt
        const t = clock.elapsed

        waterY = SCENE.elevationToY(props.level)
        lakeMesh.position.y = waterY
        damRefs.gaugeLine.position.y = waterY
        syncTailwater()
        const nowMs = performance.now()
        updateObjectGround(nowMs)
        updateObjectLabels(nowMs)
        updateFlowParticles(Math.min(dt, 0.1))
        if (props.baseLayer?.levels?.length && nowMs - baseLayerCheckAt > 2000) {
            baseLayerCheckAt = nowMs
            const camNow = activeCamera()
            if (camNow) {
                const center = damBounds.getCenter(new THREE.Vector3())
                syncBaseLayer(camNow.position.distanceTo(center))
            }
        }

        // 水面着色器
        lakeMaterial.uniforms.uTime.value = t
        riverMaterial.uniforms.uTime.value = t
        lakeMaterial.uniforms.uLevel.value = waterY
        lakeMaterial.uniforms.uWarn.value = THREE.MathUtils.clamp((props.level - 185) / 2.2, 0, 1)

        // 闸门与泄流：有分孔开度时按孔驱动闸叶，缺孔回退到全局开度
        gateVisual += (props.gate / 100 - gateVisual) * Math.min(1, dt * 3)
        for (let index = 0; index < damRefs.gateLeaves.length; index += 1) {
            const leaf = damRefs.gateLeaves[index]
            const opening = Number(props.gateOpenings?.[String(index + 1)])
            const target = Number.isFinite(opening) ? opening / 100 : gateVisual
            gateVisuals[index] = (gateVisuals[index] ?? target) + (target - (gateVisuals[index] ?? target)) * Math.min(1, dt * 3)
            leaf.position.y = leaf.userData.baseY + gateVisuals[index] * 5.2
        }
        // 量水堰水面：按堰上水头抬升（1 m 水头 ≈ 10 场景单位），只表达水头变化
        const weirWater = damRefs.instruments?.byId?.seepage?.weirWater
        if (weirWater) {
            const head = Number(props.weir?.head_m)
            const target = (weirWater.userData.baseY || 2.65) + (Number.isFinite(head) ? Math.max(0, head) * 10 : 0)
            weirWater.position.y += (target - weirWater.position.y) * Math.min(1, dt * 2)
        }
        const gateFlow = props.gate > 0.5 && props.level > 182
        const overflow = props.level > RESERVOIR_SPILL_CREST
        const targetSpill = gateFlow || overflow
            ? Math.min(1, (props.gate / 100) * 0.9 + Math.max(0, props.level - RESERVOIR_SPILL_CREST) * 0.7 + 0.1)
            : 0
        spillCurrent += (targetSpill - spillCurrent) * Math.min(1, dt * 2)
        damRefs.spillMaterial.uniforms.uTime.value = t
        damRefs.spillMaterial.uniforms.uFlow.value = spillCurrent
        damRefs.foamMaterial.uniforms.uTime.value = t
        damRefs.foamMaterial.uniforms.uFlow.value = spillCurrent

        for (let i = 0; i < damRefs.beacons.length; i++) {
            const beacon = damRefs.beacons[i]
            const blink = (Math.sin(t * 2.4 + i * Math.PI) + 1) / 2
            beacon.material.emissiveIntensity = props.level >= 185 ? 0.5 + blink * 2.2 : 0.1
        }

        sky.material.uniforms.uTime.value = t
        if (activeCamera()) weatherEffects.update(Math.min(dt, 0.1), props.weather, activeCamera())

        // 相机动画
        if (fly.active) {
            fly.t += dt / fly.duration
            const k = easeInOut(Math.min(1, fly.t))
            const cam2 = activeCamera()
            const ctrl2 = currentControl()
            if (cam2 && ctrl2) {
                cam2.position.lerpVectors(fly.fromPos, fly.toPos, k)
                ctrl2.target.lerpVectors(fly.fromTarget, fly.toTarget, k)
                ctrl2.update?.()
            }
            if (fly.t >= 1) finishFlight()
        } else if (props.cruise) {
            cruiseTimer += dt
            if (cruiseTimer > (CRUISE_VIEWS[cruiseIndex % CRUISE_VIEWS.length].hold ?? 7)) {
                cruiseTimer = 0
                cruiseIndex = (cruiseIndex + 1) % CRUISE_VIEWS.length
                cameraMode = 'cruise'
                const view = fittedView(CRUISE_VIEWS[cruiseIndex])
                flyTo(view.pos, view.target, 3.2)
            }
        }
        updateStationPoses(t)
    }
    stopLoop = onBeforeRender(animate)
    // Desktop webviews can suspend rAF while still showing a captured page.
    animationHeartbeat = setInterval(() => {
        if (document.hidden) return // 后台标签页只需保活，不做状态计算空转
        if (performance.now() - lastAnimationAt > 100) animate()
    }, 100)
})


watch(() => [props.weather, props.daylight], applyEnvironment, { deep: true })
watch(() => props.quality, applyQuality)
watch(() => props.compact, () => {
    if (!props.selectedId && !props.cruise) overview(0.8)
})
watch(() => props.stations, syncStations, { deep: true })
watch(() => props.levels, syncLevelBands, { deep: true })
watch(() => props.objects, buildObjects, { deep: true })
watch(() => props.tools, () => {
    applyClipping()
    updateInundation()
    if (seepageLayer) seepageLayer.visible = Boolean(props.tools?.seepageOn)
    if (trackLayer) trackLayer.visible = Boolean(props.tools?.trackOn)
    if (canvasEl) canvasEl.style.cursor = props.tools?.measureOn ? 'crosshair' : ''
}, { deep: true })
watch(() => props.seepage, buildSeepage, { deep: true })
watch(() => props.track, buildTrack, { deep: true })
watch(() => props.baseLayer, syncBaseLayer, { deep: true })
watch(() => props.flood, updateFlood, { deep: true })
watch(() => props.videoFusion, syncVideoFusion, { deep: true })
watch(() => props.focus?.nonce, () => updateFocus())
watch(() => props.resetNonce, () => overview(1.6))
watch(() => props.cruise, (on) => {
    if (!on && !props.selectedId) finishFlight()
    if (on) {
        cameraMode = 'cruise'
        cruiseTimer = 0
        // 第一机位就是用户此刻站的总览视角时，飞过去等于原地不动，要空等一个 hold（7s）
        // 才切下一机位，看着像没响应；这种情况直接从第二机位起巡航。
        const cam = activeCamera()
        const first = fittedView(CRUISE_VIEWS[0])
        cruiseIndex = cam && cam.position.distanceTo(new THREE.Vector3(...first.pos)) < 40 ? 1 : 0
        const view = fittedView(CRUISE_VIEWS[cruiseIndex])
        flyTo(view.pos, view.target, 2.4)
    }
})
onBeforeUnmount(() => {
    baseLayerSyncToken++ // 使在途的换层加载作废，其迟到结果不会再挂到已卸载的场景
    stopLoop?.off?.()
    finishFlight()
    resizeObserver?.disconnect()
    clearInterval(animationHeartbeat)
    if (canvasEl) {
        canvasEl.removeEventListener('pointermove', onPointerMove)
        canvasEl.removeEventListener('pointerdown', onPointerDown)
        canvasEl.removeEventListener('pointerup', onPointerUp)
        canvasEl.removeEventListener('pointerleave', onPointerLeave)
        canvasEl.removeEventListener('pointercancel', onPointerLeave)
        canvasEl.removeEventListener('wheel', onUserZoom)
        delete canvasEl.dataset.reservoirBound
    }
    // Tres 可能已递归释放并移除 root 子节点；通过保留引用释放 Water 私有资源。
    lakeMesh?.userData.disposeWater?.()
    riverMesh?.userData.disposeWater?.()
    baseLayerGroup?.userData?.splatMesh?.dispose?.()
    sparkRenderer?.dispose?.()
    sparkRenderer = null
    scene.value.fog = previousFog
    const textures = new Set(), materials = new Set(), geometries = new Set()
    root.traverse((object) => {
        object.userData.disposeWater?.()
        if (object.geometry) geometries.add(object.geometry)
        const list = Array.isArray(object.material) ? object.material : [object.material]
        for (const material of list.filter(Boolean)) {
            materials.add(material)
            for (const value of Object.values(material)) if (value?.isTexture) textures.add(value)
        }
    })
    geometries.forEach((g) => g.dispose())
    materials.forEach((m) => m.dispose())
    textures.forEach((t) => t.dispose())
    if (window.__rtWorld?.root === root) delete window.__rtWorld
})

defineExpose({ clearMeasure })
</script>
