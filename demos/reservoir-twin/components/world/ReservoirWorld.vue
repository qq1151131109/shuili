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
import { createStationMarker } from './stations'
import { CRUISE_VIEWS, OVERVIEW_VIEW, STATION_ANCHORS, STATION_VIEWS } from '../../data/stations'

const props = defineProps({
    level: { type: Number, default: 184.2 },
    gate: { type: Number, default: 0 },
    stations: { type: Array, default: () => [] },
    selectedId: { type: String, default: '' },
    focus: { type: Object, default: () => ({ id: '', nonce: 0 }) },
    cruise: { type: Boolean, default: false },
    resetNonce: { type: Number, default: 0 },
})
const emit = defineEmits(['select'])

const { scene, camera, controls, renderer } = useTresContext()
const { onBeforeRender } = useLoop()

const root = new THREE.Group()
root.name = 'reservoir-root'
const ready = shallowRef(false)

let sky
let sunLight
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
const clock = { elapsed: 0 }
const stats = { fps: 0, frames: 0, startedAt: performance.now() }
const tmpVec3 = new THREE.Vector3()
const RESERVOIR_SPILL_CREST = 185.6

let waterY = SCENE.elevationToY(props.level)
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
        },
        vertexShader: /* glsl */ `
            varying vec3 vDir;
            void main() {
                vDir = normalize(position);
                gl_Position = projectionMatrix * modelViewMatrix * vec4(position, 1.0);
            }
        `,
        fragmentShader: /* glsl */ `
            uniform vec3 uTop;
            uniform vec3 uHorizon;
            uniform vec3 uSunDir;
            uniform vec3 uSunColor;
            varying vec3 vDir;
            void main() {
                vec3 dir = normalize(vDir);
                float h = clamp(dir.y * 1.5, 0.0, 1.0);
                vec3 col = mix(uHorizon, uTop, pow(h, 0.78));
                float sun = max(dot(dir, normalize(uSunDir)), 0.0);
                col += uSunColor * pow(sun, 420.0) * 2.2;
                col += uSunColor * pow(sun, 9.0) * 0.14;
                gl_FragColor = vec4(col, 1.0);
            }
        `,
        side: THREE.BackSide,
        depthWrite: false,
        fog: false,
    })
    sky = new THREE.Mesh(geometry, material)
    sky.name = 'sky'
    root.add(sky)
}

function buildLights() {
    const hemi = new THREE.HemisphereLight('#dae7ef', '#58604f', 2.0)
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
    root.add(fill)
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
        y: SCENE.water.riverY,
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
        let baseY = anchor.y ?? 0
        if (def.id === 'level') baseY = waterY + 0.4
        else if (def.id === 'rain') baseY = terrainHeight(anchor.x, anchor.z) + 1.5
        anchorGroup.position.set(anchor.x, baseY, anchor.z)
        anchorGroup.add(markerGroup)
        root.add(anchorGroup)
        markers.set(def.id, { marker, anchorGroup })
        hitMeshes.push(marker.hit)
        marker.update({ valueText: def.text, tone: def.tone })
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
}

let pointerDownAt = null

function pickStation(event) {
    const cam = activeCamera()
    if (!cam || !canvasEl) return ''
    const rect = canvasEl.getBoundingClientRect()
    pointerNdc.set(
        ((event.clientX - rect.left) / rect.width) * 2 - 1,
        -((event.clientY - rect.top) / rect.height) * 2 + 1,
    )
    raycaster.setFromCamera(pointerNdc, cam)
    const hits = raycaster.intersectObjects(hitMeshes, false)
    return hits.length ? hits[0].object.userData.stationId : ''
}

function onPointerMove(event) {
    if (pointerDownAt) return
    const id = pickStation(event)
    if (id !== hoverId) {
        hoverId = id
        if (canvasEl) canvasEl.style.cursor = id ? 'pointer' : ''
    }
}

function onPointerDown(event) {
    fly.active = false
    pointerDownAt = { x: event.clientX, y: event.clientY }
}

function onPointerUp(event) {
    if (!pointerDownAt) return
    const moved = Math.hypot(event.clientX - pointerDownAt.x, event.clientY - pointerDownAt.y)
    pointerDownAt = null
    if (moved > 6) return
    const id = pickStation(event)
    if (id) emit('select', id)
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
    flyTo(view.pos, view.target, 1.5)
}

function updateStationPoses(t) {
    const cam = activeCamera()
    for (const [id, entry] of markers) {
        const marker = entry.marker
        if (cam) {
            marker.sprite.getWorldPosition(tmpVec3)
            const distance = cam.position.distanceTo(tmpVec3)
            const scale = THREE.MathUtils.clamp(distance * 0.165, 15, 130)
            marker.sprite.scale.set(scale, scale * 0.25, 1)
        }
        const selected = props.selectedId === id
        const hovered = hoverId === id
        marker.sprite.visible = (!props.selectedId && id === 'level') || selected || hovered
        marker.pillar.visible = selected || hovered
        marker.pulse.visible = selected || hovered
        const scale = selected ? 1.18 : hovered ? 1.08 : 1
        marker.ring.scale.setScalar(scale)
        marker.node.rotation.y = t * 1.2

        const phase = (t * 0.55 + (id.length % 5) * 0.13) % 1
        marker.pulse.scale.setScalar(1 + phase * 1.5)
        marker.pulse.material.opacity = (1 - phase) * (selected ? 0.7 : 0.35)

        if (id === 'level') {
            entry.anchorGroup.position.y = waterY + 0.4
        }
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

    ready.value = true
    if (typeof window !== 'undefined') window.__rtWorld = { root, scene: scene.value, damRefs, lakeMesh, riverMesh, landscape, getCamera: () => activeCamera(), getControls: () => currentControl(), getRenderer: () => renderer.instance, stats, terrain, THREE }
    await nextTick()

    const cam = activeCamera()
    const ctrl = currentControl()
    if (cam && ctrl) {
        cam.position.set(...OVERVIEW_VIEW.pos)
        ctrl.target.set(...OVERVIEW_VIEW.target)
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

        // 水位平滑跟随
        const targetY = SCENE.elevationToY(props.level)
        waterY += (targetY - waterY) * Math.min(1, dt * 2.6)
        lakeMesh.position.y = waterY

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

        updateStationPoses(t)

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
            if (fly.t >= 1) fly.active = false
        } else if (props.cruise) {
            cruiseTimer += dt
            if (cruiseTimer > (CRUISE_VIEWS[cruiseIndex % CRUISE_VIEWS.length].hold ?? 7)) {
                cruiseTimer = 0
                cruiseIndex = (cruiseIndex + 1) % CRUISE_VIEWS.length
                const view = CRUISE_VIEWS[cruiseIndex]
                flyTo(view.pos, view.target, 3.2)
            }
        }
    }
    stopLoop = onBeforeRender(animate)
    // Desktop webviews can suspend rAF while still showing a captured page.
    animationHeartbeat = setInterval(() => {
        const elapsed = performance.now() - lastAnimationAt
        if (elapsed > 100) animate({ delta: elapsed / 1000 })
    }, 100)
})


watch(() => props.stations, updateLabels, { deep: true })
watch(() => props.focus?.nonce, () => updateFocus())
watch(() => props.resetNonce, () => flyTo(OVERVIEW_VIEW.pos, OVERVIEW_VIEW.target, 1.6))
watch(() => props.cruise, (on) => {
    if (!on && !props.selectedId) fly.active = false
    if (on) {
        cruiseIndex = 0
        cruiseTimer = 0
        const view = CRUISE_VIEWS[0]
        flyTo(view.pos, view.target, 2.4)
    }
})
onBeforeUnmount(() => {
    stopLoop?.off?.()
    clearInterval(animationHeartbeat)
    if (canvasEl) {
        canvasEl.removeEventListener('pointermove', onPointerMove)
        canvasEl.removeEventListener('pointerdown', onPointerDown)
        canvasEl.removeEventListener('pointerup', onPointerUp)
        canvasEl.removeEventListener('pointerleave', onPointerLeave)
        delete canvasEl.dataset.reservoirBound
    }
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
