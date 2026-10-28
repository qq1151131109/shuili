<template>
    <primitive v-if="ready" :object="root" />
</template>

<script setup>
import * as THREE from 'three'
import { nextTick, onBeforeUnmount, onMounted, shallowRef, watch } from 'vue'
import { useTresContext, useLoop } from '@tresjs/core'
import { SCENE, createTerrain, terrainHeight } from '../../common/terrain'
import { createWaterMaterial, createWaterSurface } from '../../common/water'
import { createDam } from '../../common/dam'
import { createLandscape } from '../../common/landscape'
import { createWeatherEffects, environmentStyle } from '../../common/environment'
import { createStationMarker } from './stations'
import { createObjectMarker } from './objects'
import { boxCorners, fitPerspectiveView, stationViewBounds, suspendFlightDamping } from './camera.js'
import { labelViewport, layoutStationLabel } from './labels.js'
import { CRUISE_VIEWS, EMBEDDED_OVERVIEW_VIEW, OVERVIEW_VIEW, STATION_ANCHORS, STATION_VIEWS } from '../../data/stations'

const props = defineProps({
    level: { type: Number, default: 184.2 },
    tailwater: { type: Number, default: 167.3125 },
    gate: { type: Number, default: 0 },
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
})
const emit = defineEmits(['select', 'select-object'])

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
    if (ctrl) ctrl.maxDistance = Math.max(ctrl.maxDistance, new THREE.Vector3(...fitted.pos).distanceTo(new THREE.Vector3(...fitted.target)) * 1.08)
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
    viewport = labelViewport(canvasEl)
    viewportAt = performance.now()
    cam.aspect = viewport.width / Math.max(1, viewport.height)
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
                vec3 col = mix(uHorizon, uTop, pow(h, 0.78));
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

function buildStations() {
    for (const def of props.stations) {
        const anchor = STATION_ANCHORS[def.id]
        if (!anchor) continue
        const { marker, group: markerGroup } = (() => {
            const m = createStationMarker(def)
            return { marker: m, group: m.group }
        })()
        const anchorGroup = new THREE.Group()
        anchorGroup.name = `anchor-${def.id}`
        const baseY = def.id === 'level' ? waterY + 0.4 : def.id === 'tailwater' ? tailY + 0.4 : anchor.y
        anchorGroup.position.set(anchor.x, baseY, anchor.z)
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
        markers.set(def.id, { marker, anchorGroup })
        marker.sprite.userData.stationId = def.id
        hitMeshes.push(marker.hit, marker.sprite)
        marker.update({ valueText: def.text, tone: def.tone })
    }
}

const BAND_SPECS = [
    { key: 'flood', color: '#ffb454', opacity: 0.13 },
    { key: 'crest', color: '#ff6b6b', opacity: 0.07 },
]
const OBJECT_PRIORITY = { risk: 3, dike: 2, inspection: 1, video: 0 }
let hoverObjectKey = ''

/** 对象落地高度：按上游库面/下游尾水分别取参考水位，坝体范围不低于坝顶，避免浮空或埋进坝体。 */
function objectGroundY(x, z, waterYValue, tailYValue) {
    const reference = z > SCENE.dam.zToe ? tailYValue : waterYValue
    let base = Math.max(terrainHeight(x, z), reference + 0.8)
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
        marker.sprite.visible = inside && (hovered || !collision)
        marker.ring.scale.setScalar(hovered ? 1.35 : 1)
        marker.ring.material.opacity = hovered ? 0.95 : 0.7
        if (marker.sprite.visible) kept.push({ x, y })
    }
}

function updateLabels() {
    for (const def of props.stations) {
        const entry = markers.get(def.id)
        if (entry) entry.marker.update({ valueText: def.text, tone: def.tone })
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
    if (!view) return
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
        viewport = labelViewport(canvasEl)
        viewportAt = performance.now()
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
    buildStations()
    buildLevelBands()
    buildObjects()
    weatherEffects = createWeatherEffects({ mobile: window.innerWidth <= 700 })
    root.add(weatherEffects.group)
    buildNightLights()
    applyEnvironment()
    applyQuality()

    ready.value = true
    if (typeof window !== 'undefined') window.__rtWorld = { root, scene: scene.value, damRefs, lakeMesh, riverMesh, landscape, getCamera: () => activeCamera(), getControls: () => currentControl(), getRenderer: () => renderer.instance, stats, terrain, THREE }
    await nextTick()

    const cam = activeCamera()
    const ctrl = currentControl()
    if (cam && ctrl) {
        canvasEl = document.querySelector('.rt-canvas canvas')
        if (canvasEl) {
            const rect = canvasEl.getBoundingClientRect()
            cam.aspect = rect.width / Math.max(1, rect.height)
            cam.updateProjectionMatrix()
        }
        const view = fittedView(overviewView())
        fittedPose = view
        cam.position.set(...view.pos)
        ctrl.target.set(...view.target)
        ctrl.update?.()
    }
    attachPointer()

    const animate = ({ delta }) => {
        lastAnimationAt = performance.now()
        const dt = Math.min(delta || 0.016, 2)
        stats.frames += 1
        const sampleTime = performance.now() - stats.startedAt
        if (sampleTime >= 1000) {
            stats.fps = Math.round(stats.frames * 1000 / sampleTime)
            stats.frames = 0
            stats.startedAt = performance.now()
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

        // 水面着色器
        lakeMaterial.uniforms.uTime.value = t
        riverMaterial.uniforms.uTime.value = t
        lakeMaterial.uniforms.uLevel.value = waterY
        lakeMaterial.uniforms.uWarn.value = THREE.MathUtils.clamp((props.level - 185) / 2.2, 0, 1)

        // 闸门与泄流
        gateVisual += (props.gate / 100 - gateVisual) * Math.min(1, dt * 3)
        for (const leaf of damRefs.gateLeaves) {
            leaf.position.y = leaf.userData.baseY + gateVisual * 5.2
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
        const elapsed = performance.now() - lastAnimationAt
        if (elapsed > 100) animate({ delta: elapsed / 1000 })
    }, 100)
})


watch(() => [props.weather, props.daylight], applyEnvironment, { deep: true })
watch(() => props.quality, applyQuality)
watch(() => props.compact, () => {
    if (!props.selectedId && !props.cruise) overview(0.8)
})
watch(() => props.stations, updateLabels, { deep: true })
watch(() => props.levels, syncLevelBands, { deep: true })
watch(() => props.objects, buildObjects, { deep: true })
watch(() => props.focus?.nonce, () => updateFocus())
watch(() => props.resetNonce, () => overview(1.6))
watch(() => props.cruise, (on) => {
    if (!on && !props.selectedId) finishFlight()
    if (on) {
        cameraMode = 'cruise'
        cruiseIndex = 0
        cruiseTimer = 0
        const view = fittedView(CRUISE_VIEWS[0])
        flyTo(view.pos, view.target, 2.4)
    }
})
onBeforeUnmount(() => {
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
</script>
