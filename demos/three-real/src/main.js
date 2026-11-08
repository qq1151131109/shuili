import * as THREE from 'three'
import { OrbitControls } from 'three/addons/controls/OrbitControls.js'
import { Sky } from 'three/addons/objects/Sky.js'
import { Water } from 'three/addons/objects/Water.js'
import {
  DAY_MS, daylightAt, environmentStyle, timestampAtMinute,
} from '../../cesium-preview/src/environment-real.js'

const base = '/cesium-preview/scenery/real/'
const params = new URLSearchParams(location.search)
const reducedMotion = matchMedia('(prefers-reduced-motion: reduce)').matches

// Local ENU (x east, y north, z up) maps to Three's y-up frame as (x, z, -y).
const v3 = (x, y, z) => new THREE.Vector3(x, z, -y)

const meta = await (await fetch(`${base}meta.json`)).json()
const half = meta.half_m
const site = { lat: meta.center.lat, lon: meta.center.lon, timezone: meta.timezone || 'Europe/Zurich' }
const stored = new Float32Array(await (await fetch(base + meta.dem.file)).arrayBuffer())
const storedCount = meta.grid.size
const count = Math.max(128, Math.min(storedCount, Number(params.get('res')) || 384))

const renderer = new THREE.WebGLRenderer({ antialias: true })
renderer.setPixelRatio(Math.min(devicePixelRatio, Number(params.get('dpr')) || 1.5))
renderer.setSize(innerWidth, innerHeight)
renderer.toneMapping = THREE.ACESFilmicToneMapping
renderer.toneMappingExposure = 0.55
renderer.outputColorSpace = THREE.SRGBColorSpace
document.getElementById('scene').appendChild(renderer.domElement)

const scene = new THREE.Scene()
const camera = // Water sits 2 m above the lake bed and is now separated from the terrain
// purely by the depth buffer, so keep the near/far ratio tight: 3..40000 put the
// far lake within one depth step of the terrain and it z-fought away.
new THREE.PerspectiveCamera(50, innerWidth / innerHeight, 10, 12000)
const controls = new OrbitControls(camera, renderer.domElement)
controls.enableDamping = true
controls.dampingFactor = 0.08
controls.maxPolarAngle = Math.PI * 0.495
controls.minDistance = 20
controls.maxDistance = 8000

// --- terrain -----------------------------------------------------------------
const field = new Float32Array(count * count)
const scale = (storedCount - 1) / (count - 1)
for (let j = 0; j < count; j++) {
  for (let i = 0; i < count; i++) {
    const sx = i * scale, sy = j * scale
    const x0 = Math.floor(sx), y0 = Math.floor(sy)
    const x1 = Math.min(storedCount - 1, x0 + 1), y1 = Math.min(storedCount - 1, y0 + 1)
    const fx = sx - x0, fy = sy - y0
    const a = stored[y0 * storedCount + x0], b = stored[y0 * storedCount + x1]
    const c = stored[y1 * storedCount + x0], d = stored[y1 * storedCount + x1]
    field[j * count + i] = (a * (1 - fx) + b * fx) * (1 - fy) + (c * (1 - fx) + d * fx) * fy
  }
}
let minElev = Infinity, maxElev = -Infinity
for (const value of field) { if (value < minElev) minElev = value; if (value > maxElev) maxElev = value }
const heightAt = (x, y) => {
  const i = Math.round((x + half) / (2 * half) * (count - 1))
  const j = Math.round((half - y) / (2 * half) * (count - 1))
  return field[Math.max(0, Math.min(count - 1, j)) * count + Math.max(0, Math.min(count - 1, i))]
}

const positions = new Float32Array(count * count * 3)
const uvs = new Float32Array(count * count * 2)
for (let j = 0; j < count; j++) {
  const y = half - j / (count - 1) * 2 * half
  for (let i = 0; i < count; i++) {
    const x = -half + i / (count - 1) * 2 * half
    const k = (j * count + i)
    positions[k * 3] = x
    positions[k * 3 + 1] = field[k]
    positions[k * 3 + 2] = -y
    uvs[k * 2] = i / (count - 1)
    uvs[k * 2 + 1] = 1 - j / (count - 1)
  }
}
const indices = new Uint32Array((count - 1) * (count - 1) * 6)
let t = 0
for (let j = 0; j < count - 1; j++) {
  for (let i = 0; i < count - 1; i++) {
    const k = j * count + i
    indices[t++] = k; indices[t++] = k + count; indices[t++] = k + 1
    indices[t++] = k + 1; indices[t++] = k + count; indices[t++] = k + count + 1
  }
}
const terrainGeometry = new THREE.BufferGeometry()
terrainGeometry.setAttribute('position', new THREE.BufferAttribute(positions, 3))
terrainGeometry.setAttribute('uv', new THREE.BufferAttribute(uvs, 2))
terrainGeometry.setIndex(new THREE.BufferAttribute(indices, 1))
terrainGeometry.computeVertexNormals()

const ortho = await new THREE.TextureLoader().loadAsync(base + meta.ortho.file)
ortho.colorSpace = THREE.SRGBColorSpace
ortho.anisotropy = renderer.capabilities.getMaxAnisotropy()

const terrain = new THREE.Mesh(
  terrainGeometry,
  new THREE.MeshStandardMaterial({ map: ortho, roughness: 0.95, metalness: 0 }),
)
// The photo already carries terrain shading; keep material response gentle.
terrain.material.envMapIntensity = 0.35
scene.add(terrain)

// Skirt: the data block gets side walls so it does not float as a thin sheet.
const skirtMaterial = new THREE.MeshStandardMaterial({ color: '#3a4640', roughness: 1 })
for (const side of [0, 1, 2, 3]) {
  const curve = []
  const n = count - 1
  for (let k = 0; k <= n; k += 4) {
    let i, j
    if (side === 0) { i = k; j = n } else if (side === 1) { i = k; j = 0 }
    else if (side === 2) { i = 0; j = k } else { i = n; j = k }
    curve.push([positions[(j * count + i) * 3], positions[(j * count + i) * 3 + 1], positions[(j * count + i) * 3 + 2]])
  }
  const verts = [], idx = []
  const baseY = minElev - 60
  curve.forEach(([x, , z], k) => {
    verts.push(x, baseY, z, x, curve[k][1], z)
    if (k < curve.length - 1) {
      const b = k * 2
      idx.push(b, b + 1, b + 2, b + 1, b + 3, b + 2)
    }
  })
  const g = new THREE.BufferGeometry()
  g.setAttribute('position', new THREE.Float32BufferAttribute(verts, 3))
  g.setIndex(idx)
  g.computeVertexNormals()
  scene.add(new THREE.Mesh(g, skirtMaterial))
}

// --- sky, sun, ambience ------------------------------------------------------
const sky = new Sky()
sky.scale.setScalar(30000)
scene.add(sky)
const hemisphere = new THREE.HemisphereLight(0xbfd4e2, 0x30403a, 0.5)
scene.add(hemisphere)
const sunLight = new THREE.DirectionalLight(0xffffff, 2.2)
scene.add(sunLight)

// --- water: real reflection + height/axis clipping ----------------------------
// Height texture for the shallow-water tint only - never for clipping. It samples
// the same DEM the terrain mesh is built from, so it is guaranteed to disagree
// with the mesh wherever one screen pixel covers many texels: at 2 km the pooled
// fetch lands on a shoreline texel and every such pixel reads as land. That is
// what used to wipe out the whole far half of the reservoir. Depth testing against
// the actual terrain geometry is the only reliable way to decide what is water.
// The lake bed sits 0.27 m under the water line, so encode a narrow band around
// the level: 40 m of range gives 0.16 m per step instead of 1.16 m over the full
// 601..897 m span.
const HEIGHT_BASE = meta.lake_surface_m - 20
const HEIGHT_SPAN = 40
const heightData = new Uint8Array(count * count * 4)
for (let k = 0; k < count * count; k++) {
  const norm = Math.min(1, Math.max(0, (field[k] - HEIGHT_BASE) / HEIGHT_SPAN))
  heightData[k * 4] = Math.round(norm * 255)
  heightData[k * 4 + 3] = 255
}
const heightTexture = new THREE.DataTexture(heightData, count, count, THREE.RGBAFormat)
// Bilinear filtering is safe on a single channel; a packed multi-byte value
// would be corrupted by the interpolation, which is what hid the far lake.
heightTexture.magFilter = THREE.LinearFilter
heightTexture.minFilter = THREE.LinearFilter
heightTexture.needsUpdate = true

function normalTexture() {
  const size = 256, bytes = new Uint8Array(size * size * 4)
  for (let y = 0; y < size; y++) {
    for (let x = 0; x < size; x++) {
      const u = x / size * Math.PI * 2, v = y / size * Math.PI * 2
      const nx = Math.cos(u * 5 + Math.sin(v * 3)) * 0.05
      const ny = Math.sin(v * 7 + Math.cos(u * 4)) * 0.045
      const k = (y * size + x) * 4
      bytes[k] = (nx * 0.5 + 0.5) * 255
      bytes[k + 1] = (ny * 0.5 + 0.5) * 255
      bytes[k + 2] = Math.sqrt(1 - nx * nx - ny * ny) * 127 + 128
      bytes[k + 3] = 255
    }
  }
  const texture = new THREE.DataTexture(bytes, size, size)
  texture.wrapS = texture.wrapT = THREE.RepeatWrapping
  texture.generateMipmaps = true
  texture.minFilter = THREE.LinearMipmapLinearFilter
  texture.needsUpdate = true
  return texture
}

const water = new Water(new THREE.PlaneGeometry(2 * half, 2 * half), {
  textureWidth: 512, textureHeight: 512, waterNormals: normalTexture(),
  sunDirection: new THREE.Vector3(0.4, 0.7, 0.4).normalize(),
  sunColor: 0xfff1d9, waterColor: 0x2f7f7a, distortionScale: 0.55, fog: false,
})
water.rotation.x = -Math.PI / 2
// Slightly above the flat DEM water surface: the depth buffer would otherwise
// z-fight between the plane and the lake bed sampled at the same elevation.
water.position.y = meta.lake_surface_m + 2.0
water.material.uniforms.uHeight = { value: heightTexture }
water.material.uniforms.uElevMin = { value: HEIGHT_BASE }
water.material.uniforms.uElevSpan = { value: HEIGHT_SPAN }
water.material.uniforms.uLevel = { value: meta.lake_surface_m }
const upstream = meta.pool_side?.upstream || [0, 1]
const dam = meta.objects.find(item => item.id === 'dam')
water.material.uniforms.uDam = { value: new THREE.Vector2(dam.x, dam.y) }
water.material.uniforms.uUpstream = { value: new THREE.Vector2(upstream[0], upstream[1]) }
const fragment = water.material.fragmentShader
water.material.fragmentShader = fragment.replace(
  'uniform sampler2D mirrorSampler;',
  `uniform sampler2D mirrorSampler;
   uniform sampler2D uHeight;
   uniform float uElevMin;
   uniform float uElevSpan;
   uniform float uLevel;
   uniform vec2 uDam;
   uniform vec2 uUpstream;`,
).replace(
  'vec4 noise = getNoise',
  `vec2 metres = vec2(worldPosition.x, -worldPosition.z);
   // A DataTexture keeps the array's first row at v=1 (the texture's top edge),
   // and the array's first row is the asset's northern edge, so the north-positive
   // asset y normalises straight into v with no flip.
   vec2 heightUV = (metres + ${half.toFixed(1)}) / ${(2 * half).toFixed(1)};
   float ground = uElevMin + texture2D(uHeight, heightUV).r * uElevSpan;
   float axisSide = (metres.x - uDam.x) * uUpstream.x + (metres.y - uDam.y) * uUpstream.y;
   // Only the dam half-plane is clipped here. Everything else is settled by the
   // depth buffer against the terrain mesh (see the height-texture note above).
   if (axisSide < -25.0) discard;
   vec4 noise = getNoise`,
).replace(
  'gl_FragColor = vec4( outgoingLight, alpha );',
  `// Shallower water near the recorded shoreline, same idea as the Cesium page.
   float shore = smoothstep(0.0, 6.0, uLevel - ground);
   // The reflection target is mostly dark terrain here, so lift the body colour;
   // without this the whole pool reads as black water.
   outgoingLight = mix(vec3(0.16, 0.27, 0.26), outgoingLight, shore);
   outgoingLight = mix(outgoingLight, vec3(0.09, 0.19, 0.20), 0.55);
   gl_FragColor = vec4(outgoingLight, alpha);`,
)
scene.add(water)

// --- weather: depth-free but volumetric enough for the A/B --------------------
function particleTexture() {
  const canvas = document.createElement('canvas')
  canvas.width = canvas.height = 32
  const ctx = canvas.getContext('2d')
  const g = ctx.createRadialGradient(16, 16, 0, 16, 16, 16)
  g.addColorStop(0, 'rgba(255,255,255,1)')
  g.addColorStop(0.5, 'rgba(255,255,255,0.5)')
  g.addColorStop(1, 'rgba(255,255,255,0)')
  ctx.fillStyle = g
  ctx.fillRect(0, 0, 32, 32)
  return new THREE.CanvasTexture(canvas)
}
const weatherCount = 900
const snowGeometry = new THREE.BufferGeometry()
const snowPositions = new Float32Array(weatherCount * 3)
for (let i = 0; i < weatherCount; i++) {
  snowPositions[i * 3] = (Math.random() - 0.5) * 900
  snowPositions[i * 3 + 1] = Math.random() * 260 + 20
  snowPositions[i * 3 + 2] = (Math.random() - 0.5) * 900
}
snowGeometry.setAttribute('position', new THREE.BufferAttribute(snowPositions, 3))
const snow = new THREE.Points(snowGeometry, new THREE.PointsMaterial({
  color: '#f2f8ff', size: 1.6, map: particleTexture(), transparent: true, depthWrite: false, opacity: 0.9,
}))
snow.visible = false
scene.add(snow)

const rainGeometry = new THREE.BufferGeometry()
const rainPositions = new Float32Array(weatherCount * 6)
rainGeometry.setAttribute('position', new THREE.BufferAttribute(rainPositions, 3))
const rain = new THREE.LineSegments(rainGeometry, new THREE.LineBasicMaterial({
  color: '#c7e2f0', transparent: true, opacity: 0.55,
}))
rain.visible = false
scene.add(rain)

// --- labels for the six judged objects --------------------------------------
const labelsRoot = document.getElementById('labels')
const labels = meta.objects.map(item => {
  const el = document.createElement('button')
  el.type = 'button'
  el.className = 'label'
  el.textContent = { dam: '主坝', spillway: '溢洪道', powerhouse: '厂房', switchyard: '开关站', intake: '取水口', overlook: '观景台' }[item.id] || item.id
  labelsRoot.appendChild(el)
  return { el, position: v3(item.x, item.y, item.z) }
})

// --- environment -------------------------------------------------------------
const ENV = { timestamp: Date.now(), mode: 'live', condition: 'clear', level: meta.lake_surface_m }
const WEATHER = { clear: '晴', rain: '雨', snow: '雪' }

function applyEnvironment() {
  const daylight = daylightAt(ENV.timestamp, site)
  const style = environmentStyle(daylight, ENV.condition)
  const sunDir = new THREE.Vector3(daylight.direction[0], daylight.direction[2], -daylight.direction[1]).normalize()
  sky.material.uniforms.sunPosition.value.copy(sunDir)
  sky.material.uniforms.turbidity.value = 2 + style.cloud * 8
  sky.material.uniforms.rayleigh.value = 0.6 + style.cloud * 1.2
  sky.material.uniforms.mieCoefficient.value = 0.004 + style.cloud * 0.01
  sky.material.uniforms.mieDirectionalG.value = 0.8

  sunLight.position.copy(sunDir).multiplyScalar(3000)
  sunLight.intensity = 0.3 + style.sunIntensity * 2.4
  sunLight.color.set(style.sunColor)
  hemisphere.intensity = 0.18 + style.day * 0.55
  renderer.toneMappingExposure = 0.35 + style.day * 0.35

  water.material.uniforms.sunDirection.value.copy(sunDir)
  water.material.uniforms.uLevel.value = ENV.level

  document.getElementById('time').textContent = daylight.timeLabel
  document.getElementById('date').textContent = daylight.dateLabel
  document.getElementById('phase').textContent = daylight.phase
  document.getElementById('minute').value = String(daylight.minute)
  document.getElementById('live').classList.toggle('active', ENV.mode === 'live')

  rain.visible = ENV.condition === 'rain'
  snow.visible = ENV.condition === 'snow'
}

function setMinute(minute) {
  ENV.timestamp = timestampAtMinute(ENV.timestamp, minute, site.timezone)
  ENV.mode = 'manual'
  applyEnvironment()
}

document.getElementById('minute').addEventListener('input', event => setMinute(Number(event.target.value)))
document.getElementById('live').addEventListener('click', () => {
  ENV.mode = 'live'
  ENV.timestamp = Date.now()
  applyEnvironment()
})
document.querySelectorAll('[data-w]').forEach(button => button.addEventListener('click', () => {
  ENV.condition = button.dataset.w === 'clear' ? 'clear' : button.dataset.w
  document.querySelectorAll('[data-w]').forEach(other => other.classList.toggle('active', other === button))
  applyEnvironment()
}))
document.getElementById('level').addEventListener('input', event => {
  ENV.level = Number(event.target.value)
  water.position.y = ENV.level + 2.0
  document.getElementById('level-out').textContent = `${ENV.level.toFixed(1)} m`
  applyEnvironment()
})

const views = {
  overview: { target: v3(-60, -80, 690), heading: 218, pitch: -24, range: 1450 },
  dam: { target: v3(-5, -6, 686), heading: 218, pitch: -33, range: 820 },
  lake: { target: v3(-380, -500, 676), heading: 218, pitch: -26, range: 1650 },
}
function setView(name, instant = false) {
  const view = views[name]
  if (!view) return
  const heading = THREE.MathUtils.degToRad(view.heading)
  const pitch = THREE.MathUtils.degToRad(view.pitch)
  const cos = Math.cos(pitch)
  const eye = new THREE.Vector3(
    view.target.x - view.range * cos * Math.sin(heading),
    view.target.y - view.range * Math.sin(pitch),
    view.target.z + view.range * cos * Math.cos(heading),
  )
  camera.position.copy(eye)
  controls.target.copy(view.target)
  controls.update()
  document.querySelectorAll('[data-view]').forEach(el => el.classList.toggle('active', el.dataset.view === name))
  applyEnvironment()
}
document.querySelectorAll('[data-view]').forEach(button => button.addEventListener('click', () => setView(button.dataset.view)))

// --- loop --------------------------------------------------------------------
const clock = new THREE.Clock()
let elapsed = 0
function animate() {
  requestAnimationFrame(animate)
  const delta = Math.min(0.1, clock.getDelta())
  elapsed += delta
  if (ENV.mode === 'live' && Math.floor(elapsed) % 5 === 0) {
    ENV.timestamp = Date.now()
    applyEnvironment()
  }
  water.material.uniforms.time.value += delta * 0.55
  for (const entry of labels) {
    const projected = entry.position.clone().project(camera)
    const visible = projected.z < 1 && Math.abs(projected.x) < 1.2 && Math.abs(projected.y) < 1.2
    entry.el.style.display = visible ? 'block' : 'none'
    entry.el.style.transform = `translate(${(projected.x * 0.5 + 0.5) * innerWidth}px, ${(-projected.y * 0.5 + 0.5) * innerHeight}px)`
  }
  if (rain.visible) {
    const array = rainGeometry.attributes.position.array
    for (let i = 0; i < weatherCount; i++) {
      const x = (Math.sin(i * 12.9898 + elapsed) * 0.5 + 0.5) * 900 - 450
      const z = (Math.sin(i * 78.233 + elapsed * 0.7) * 0.5 + 0.5) * 900 - 450
      const y = 260 - ((elapsed * 120 + i * 7) % 260)
      array[i * 6] = x; array[i * 6 + 1] = y; array[i * 6 + 2] = z
      array[i * 6 + 3] = x - 4; array[i * 6 + 4] = y - 14; array[i * 6 + 5] = z
    }
    rainGeometry.attributes.position.needsUpdate = true
  }
  if (snow.visible) {
    const array = snowGeometry.attributes.position.array
    for (let i = 0; i < weatherCount; i++) {
      array[i * 3 + 1] -= delta * (6 + (i % 5))
      if (array[i * 3 + 1] < 0) array[i * 3 + 1] = 260
      array[i * 3] += Math.sin(elapsed + i) * delta * 2
    }
    snowGeometry.attributes.position.needsUpdate = true
  }
  controls.update()
  renderer.render(scene, camera)
}

addEventListener('resize', () => {
  camera.aspect = innerWidth / innerHeight
  camera.updateProjectionMatrix()
  renderer.setSize(innerWidth, innerHeight)
})

document.getElementById('level').value = String(meta.lake_surface_m)
document.getElementById('level-out').textContent = `${meta.lake_surface_m.toFixed(1)} m`
setView('overview', true)
applyEnvironment()
document.getElementById('loading').hidden = true
document.documentElement.dataset.sceneReady = 'true'
animate()
