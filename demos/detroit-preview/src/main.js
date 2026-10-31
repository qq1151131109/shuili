import * as THREE from 'three'
import { OrbitControls } from 'three/addons/controls/OrbitControls.js'
import { GLTFLoader } from 'three/addons/loaders/GLTFLoader.js'

const BASE = import.meta.env.BASE_URL
const asset = name => `${BASE}${name}`
const canvas = document.getElementById('scene')
const loading = document.getElementById('loading')
const loadMsg = document.getElementById('loadMsg')
const errorPanel = document.getElementById('error')
const errorMsg = document.getElementById('errorMsg')

const renderer = new THREE.WebGLRenderer({ canvas, antialias: true, powerPreference: 'high-performance' })
renderer.setPixelRatio(Math.min(window.devicePixelRatio, 2))
renderer.shadowMap.enabled = true
renderer.shadowMap.type = THREE.PCFShadowMap
renderer.toneMapping = THREE.ACESFilmicToneMapping
renderer.toneMappingExposure = 1.12
renderer.outputColorSpace = THREE.SRGBColorSpace

const scene = new THREE.Scene()
scene.fog = new THREE.Fog(0xc9d8dd, 420, 1900)
const camera = new THREE.PerspectiveCamera(46, 1, 0.5, 4200)
camera.position.set(140, 90, 180)

const controls = new OrbitControls(camera, renderer.domElement)
controls.target.set(0, 20, 0)
controls.enableDamping = true
controls.dampingFactor = 0.08
controls.minDistance = 95
controls.maxDistance = 620
controls.maxPolarAngle = 1.52
controls.screenSpacePanning = true
controls.update()

const sky = new THREE.Mesh(
  new THREE.SphereGeometry(3600, 40, 24),
  new THREE.ShaderMaterial({
    side: THREE.BackSide, depthWrite: false, fog: false,
    uniforms: { uHorizon: { value: new THREE.Color(0xc9d8dd) }, uZenith: { value: new THREE.Color(0x557f9a) } },
    vertexShader: `varying vec3 vDir; void main(){ vDir = normalize(position); gl_Position = projectionMatrix * modelViewMatrix * vec4(position,1.0); }`,
    fragmentShader: `varying vec3 vDir; uniform vec3 uHorizon; uniform vec3 uZenith;
      void main(){ float h = clamp(vDir.y, 0.0, 1.0); vec3 c = mix(uHorizon, uZenith, pow(h, 0.45));
        gl_FragColor = vec4(c, 1.0);
        #include <tonemapping_fragment>
        #include <colorspace_fragment>
      }`,
  }),
)
sky.renderOrder = -1
scene.add(sky)

const hemi = new THREE.HemisphereLight(0xd8e8ef, 0x3d4034, 1.05)
scene.add(hemi)
const sun = new THREE.DirectionalLight(0xfff3df, 2.4)
sun.position.set(160, 190, 110)
sun.castShadow = true
sun.shadow.mapSize.set(2048, 2048)
sun.shadow.camera.left = -260
sun.shadow.camera.right = 260
sun.shadow.camera.top = 260
sun.shadow.camera.bottom = -260
sun.shadow.camera.near = 10
sun.shadow.camera.far = 700
sun.shadow.bias = -0.0004
sun.shadow.normalBias = 0.03
scene.add(sun)
scene.add(sun.target)

// Sun and sky follow a model time of day; the reservoir surface itself is the
// scanned water, so the control is honest about lighting only.
const SKY = {
  horizon: new THREE.Color(0xc9d8dd),
  zenith: new THREE.Color(0x557f9a),
  horizonDawn: new THREE.Color(0xf2c9a6),
  zenithDawn: new THREE.Color(0x5d7fa0),
  horizonDusk: new THREE.Color(0xf3b98f),
  zenithDusk: new THREE.Color(0x4a6b88),
  fog: new THREE.Color(0xc9d8dd),
  sunDay: new THREE.Color(0xfff3df),
  sunLow: new THREE.Color(0xffab72),
  hemiDay: new THREE.Color(0xd8e8ef),
  hemiLow: new THREE.Color(0xf0cbb0),
}
const hourInput = document.getElementById('hour')
const hourOut = document.getElementById('hourOut')
const sunDir = new THREE.Vector3()
let hourValue = 11

function applyHour(hour) {
  hourValue = THREE.MathUtils.clamp(Number(hour), 6, 20)
  const t = (hourValue - 6) / 14
  const elevation = Math.sin(t * Math.PI) * 58 + 4
  const azimuth = -42 + t * 170
  const el = THREE.MathUtils.degToRad(elevation)
  const az = THREE.MathUtils.degToRad(azimuth)
  sunDir.set(Math.cos(el) * Math.sin(az), Math.sin(el), Math.cos(el) * Math.cos(az)).normalize()
  sun.position.copy(sunDir).multiplyScalar(460)
  sun.target.position.set(0, 0, 0)
  sun.target.updateMatrixWorld()

  // Golden hour near the ends of the day, neutral white around midday.
  const low = 1 - THREE.MathUtils.smoothstep(elevation, 6, 34)
  sun.color.copy(SKY.sunDay).lerp(SKY.sunLow, low * 0.85)
  sun.intensity = 2.55 - low * 1.15
  hemi.color.copy(SKY.hemiDay).lerp(SKY.hemiLow, low * 0.6)
  hemi.intensity = 1.05 - low * 0.35

  const dusk = THREE.MathUtils.smoothstep(t, 0.55, 1)
  const dawn = 1 - THREE.MathUtils.smoothstep(t, 0.0, 0.45)
  const horizon = SKY.horizon.clone().lerp(SKY.horizonDusk, dusk * 0.9).lerp(SKY.horizonDawn, dawn * 0.9)
  const zenith = SKY.zenith.clone().lerp(SKY.zenithDusk, dusk * 0.9).lerp(SKY.zenithDawn, dawn * 0.9)
  sky.material.uniforms.uHorizon.value.copy(horizon)
  sky.material.uniforms.uZenith.value.copy(zenith)
  scene.fog.color.copy(horizon)

  if (hourOut) {
    const h = Math.floor(hourValue)
    const m = Math.round((hourValue - h) * 60)
    hourOut.textContent = `${String(h).padStart(2, '0')}:${String(m).padStart(2, '0')}`
  }
  if (hourInput && Number(hourInput.value) !== hourValue) hourInput.value = String(hourValue)
}

hourInput?.addEventListener('input', event => applyHour(event.target.value))
applyHour(hourValue)

const loader = new GLTFLoader()
async function loadScan() {
  loadMsg.textContent = '读取 USACE 航拍视频重建的大坝网格'
  const gltf = await loader.loadAsync(asset('detroit.glb'))
  const root = gltf.scene
  const box = new THREE.Box3().setFromObject(root)
  const size = box.getSize(new THREE.Vector3())
  const target = 420
  const scale = target / Math.max(size.x, size.z)
  root.scale.setScalar(scale)
  const box2 = new THREE.Box3().setFromObject(root)
  const center = box2.getCenter(new THREE.Vector3())
  root.position.x -= center.x
  root.position.z -= center.z
  root.position.y -= box2.min.y
  root.traverse(o => {
    if (o.isMesh) {
      o.castShadow = true
      o.receiveShadow = true
      // Third-party glbs may be unlit or multi-material; only tune PBR inputs
      // on standard materials, otherwise the renderer has no matching uniforms.
      const materials = Array.isArray(o.material) ? o.material : [o.material]
      for (const m of materials) {
        if (!m) continue
        if (m.map) {
          m.map.colorSpace = THREE.SRGBColorSpace
          m.map.anisotropy = renderer.capabilities.getMaxAnisotropy()
        }
        if (m.isMeshStandardMaterial) {
          m.emissiveMap = m.map
          m.emissive = new THREE.Color(0xffffff)
          m.emissiveIntensity = 0.2
          m.roughness = 0.92
          m.metalness = 0
        }
        m.side = THREE.DoubleSide
      }
    }
  })
  scene.add(root)
  root.updateMatrixWorld(true)
  addSkirt(root)
  scene.add(buildGround())
  loadMsg.textContent = '构建大坝与库区场景'
}

// The scan is an open photogrammetry shell: its perimeter is a raw cut. A sloped
// earth skirt carries the terrain texture down to the ground so the block reads
// as a hillside continuing into the valley instead of a floating cut-out.
function addSkirt(root) {
  const positions = []
  const uvs = []
  const colors = []
  const a = new THREE.Vector3()
  const b = new THREE.Vector3()
  const groundY = -2
  const uvFor = v => [(v.x + GROUND_RADIUS) / (GROUND_RADIUS * 2), (v.z + GROUND_RADIUS) / (GROUND_RADIUS * 2)]
  const push = (v, shade) => {
    positions.push(v.x, v.y, v.z)
    const [u, w] = uvFor(v)
    uvs.push(u, w)
    colors.push(shade, shade, shade)
  }
  const meshes = []
  root.traverse(o => { if (o.isMesh && o.geometry?.attributes?.position) meshes.push(o) })
  for (const mesh of meshes) {
    const geo = mesh.geometry
    const pos = geo.attributes.position
    const index = geo.index
    const triangleCount = index ? index.count : pos.count
    const edges = new Map()
    const key = (i, j) => (i < j ? `${i}:${j}` : `${j}:${i}`)
    for (let t = 0; t + 2 < triangleCount; t += 3) {
      const i0 = index ? index.getX(t) : t
      const i1 = index ? index.getX(t + 1) : t + 1
      const i2 = index ? index.getX(t + 2) : t + 2
      for (const [i, j] of [[i0, i1], [i1, i2], [i2, i0]]) {
        const k = key(i, j)
        edges.set(k, (edges.get(k) || 0) + 1)
      }
    }
    for (const [k, count] of edges) {
      if (count !== 1) continue
      const [i, j] = k.split(':').map(Number)
      a.fromBufferAttribute(pos, i).applyMatrix4(mesh.matrixWorld)
      b.fromBufferAttribute(pos, j).applyMatrix4(mesh.matrixWorld)
      if (a.y < groundY + 0.05 && b.y < groundY + 0.05) continue
      // Straight down: any horizontal offset makes interior cut-outs (the open
      // dam face, water holes) fan across the model, so the bank stays vertical.
      const foot = v => new THREE.Vector3(v.x, groundY, v.z)
      const footA = foot(a)
      const footB = foot(b)
      // Gentle contact darkening at the rim fades into the ground texture below.
      push(a, 0.5); push(b, 0.5); push(footB, 0.92)
      push(a, 0.5); push(footB, 0.92); push(footA, 0.92)
    }
  }
  if (!positions.length) return
  const geometry = new THREE.BufferGeometry()
  geometry.setAttribute('position', new THREE.Float32BufferAttribute(positions, 3))
  geometry.setAttribute('uv', new THREE.Float32BufferAttribute(uvs, 2))
  geometry.setAttribute('color', new THREE.Float32BufferAttribute(colors, 3))
  geometry.computeVertexNormals()
  const skirt = new THREE.Mesh(geometry, new THREE.MeshStandardMaterial({
    map: groundMap, vertexColors: true, roughness: 1, metalness: 0, side: THREE.DoubleSide,
  }))
  skirt.receiveShadow = true
  skirt.castShadow = true
  scene.add(skirt)
}

const GROUND_RADIUS = 2600
const groundMap = groundTexture()

// Procedural ground so the surroundings do not read as a flat green disc.
function groundTexture() {
  const size = 512
  const canvas = document.createElement('canvas')
  canvas.width = size
  canvas.height = size
  const ctx = canvas.getContext('2d')
  const image = ctx.createImageData(size, size)
  const hash = (x, y) => {
    const n = Math.sin(x * 127.1 + y * 311.7) * 43758.5453
    return n - Math.floor(n)
  }
  const smooth = (x, y) => {
    const xi = Math.floor(x)
    const yi = Math.floor(y)
    const xf = x - xi
    const yf = y - yi
    const u = xf * xf * (3 - 2 * xf)
    const v = yf * yf * (3 - 2 * yf)
    return (
      hash(xi, yi) * (1 - u) * (1 - v) +
      hash(xi + 1, yi) * u * (1 - v) +
      hash(xi, yi + 1) * (1 - u) * v +
      hash(xi + 1, yi + 1) * u * v
    )
  }
  const noise = (x, y) => smooth(x, y) * 0.55 + smooth(x * 2.1, y * 2.1) * 0.28 + smooth(x * 4.3, y * 4.3) * 0.17
  for (let y = 0; y < size; y += 1) {
    for (let x = 0; x < size; x += 1) {
      const n = noise(x / 26, y / 26)
      const patch = noise(x / 90 + 11, y / 90 + 7)
      const shade = 0.86 + n * 0.26 + patch * 0.34
      const r = 62 * shade
      const g = 80 * shade
      const b = 52 * shade * 0.92
      const i = (y * size + x) * 4
      image.data[i] = r
      image.data[i + 1] = g
      image.data[i + 2] = b
      image.data[i + 3] = 255
    }
  }
  ctx.putImageData(image, 0, 0)
  const texture = new THREE.CanvasTexture(canvas)
  texture.wrapS = THREE.RepeatWrapping
  texture.wrapT = THREE.RepeatWrapping
  texture.repeat.set(26, 26)
  texture.colorSpace = THREE.SRGBColorSpace
  texture.anisotropy = renderer.capabilities.getMaxAnisotropy()
  return texture
}

function buildGround() {
  const ground = new THREE.Mesh(
    new THREE.CircleGeometry(GROUND_RADIUS, 96),
    new THREE.MeshStandardMaterial({ map: groundMap, roughness: 1, metalness: 0 }),
  )
  ground.rotation.x = -Math.PI / 2
  ground.position.y = -2
  ground.receiveShadow = true
  return ground
}

async function start() {
  try {
    await loadScan()
    // Initial framing; tuned to the reconstructed dam mass.
    controls.target.set(-8, 40, -16)
    camera.position.set(118, 76, 248)
    controls.update()
    loading.hidden = true
  } catch (error) {
    errorMsg.textContent = `实景场景加载失败：${error?.message || error}`
    errorPanel.hidden = false
    loading.hidden = true
  }
}

// ---- Demo camera: preset views, guided tour, idle drift, structure labels ----
const PRESETS = {
  overview: { target: [-8, 40, -16], position: [118, 76, 248] },
  dam: { target: [0, 56, -12], position: [56, 44, 188] },
  spillway: { target: [-48, 24, 20], position: [-14, 32, 140] },
  lake: { target: [0, 64, -118], position: [128, 148, 44] },
}
const PRESET_ORDER = ['overview', 'dam', 'spillway', 'lake']
const tweenState = { active: false, t: 0, fromPos: new THREE.Vector3(), fromTarget: new THREE.Vector3(), toPos: new THREE.Vector3(), toTarget: new THREE.Vector3() }
let currentView = 'overview'
let tourTimer = null
let lastInteraction = performance.now()

function flyTo(name) {
  const preset = PRESETS[name]
  if (!preset) return
  currentView = name
  tweenState.active = true
  tweenState.t = 0
  tweenState.fromPos.copy(camera.position)
  tweenState.fromTarget.copy(controls.target)
  tweenState.toPos.fromArray(preset.position)
  tweenState.toTarget.fromArray(preset.target)
  document.querySelectorAll('[data-view]').forEach(button => {
    button.classList.toggle('active', button.dataset.view === name)
    button.setAttribute('aria-pressed', String(button.dataset.view === name))
  })
}

function stepTween(delta) {
  if (!tweenState.active) return
  tweenState.t = Math.min(1, tweenState.t + delta / 1.6)
  const eased = tweenState.t * tweenState.t * (3 - 2 * tweenState.t)
  camera.position.lerpVectors(tweenState.fromPos, tweenState.toPos, eased)
  controls.target.lerpVectors(tweenState.fromTarget, tweenState.toTarget, eased)
  if (tweenState.t >= 1) tweenState.active = false
}

function setTour(on) {
  const button = document.getElementById('tour')
  if (tourTimer) { clearInterval(tourTimer); tourTimer = null }
  if (on) {
    let index = (PRESET_ORDER.indexOf(currentView) + 1) % PRESET_ORDER.length
    flyTo(PRESET_ORDER[index])
    tourTimer = setInterval(() => {
      index = (index + 1) % PRESET_ORDER.length
      flyTo(PRESET_ORDER[index])
    }, 6500)
  }
  button?.classList.toggle('active', Boolean(on))
  button?.setAttribute('aria-pressed', String(Boolean(on)))
}

document.querySelectorAll('[data-view]').forEach(button => {
  button.addEventListener('click', () => { setTour(false); flyTo(button.dataset.view) })
})
document.getElementById('tour')?.addEventListener('click', () => setTour(!tourTimer))
document.getElementById('reset')?.addEventListener('click', () => { setTour(false); flyTo('overview') })
for (const event of ['pointerdown', 'wheel']) {
  renderer.domElement.addEventListener(event, () => {
    lastInteraction = performance.now()
    if (tourTimer) setTour(false)
    controls.autoRotate = false
  })
}

// Structure markers are anchored in model space and projected each frame.
const MARKERS = [
  { id: 'dam', label: '主坝', at: new THREE.Vector3(0, 86, -16) },
  { id: 'spillway', label: '溢洪道', at: new THREE.Vector3(-48, 20, 24) },
  { id: 'abutment', label: '右坝肩', at: new THREE.Vector3(112, 84, -52) },
  { id: 'lake', label: '库区水面', at: new THREE.Vector3(0, 56, -148) },
]
const markerLayer = document.getElementById('markers')
const markerNodes = MARKERS.map(marker => {
  const node = document.createElement('span')
  node.className = 'marker'
  node.innerHTML = `<i></i>${marker.label}`
  markerLayer?.appendChild(node)
  return { marker, node }
})
const projected = new THREE.Vector3()
function updateMarkers() {
  if (!markerLayer) return
  const width = renderer.domElement.clientWidth
  const height = renderer.domElement.clientHeight
  for (const { marker, node } of markerNodes) {
    projected.copy(marker.at).project(camera)
    const visible = projected.z < 1 && projected.x > -1.05 && projected.x < 1.05 && projected.y > -1.05 && projected.y < 1.05
    node.classList.toggle('hidden', !visible)
    if (!visible) continue
    node.style.transform = `translate(-50%, -50%) translate(${(projected.x * 0.5 + 0.5) * width}px, ${(-projected.y * 0.5 + 0.5) * height}px)`
  }
}

function updateIdle(now) {
  if (tweenState.active || tourTimer) return
  controls.autoRotate = now - lastInteraction > 12000
}
document.getElementById('fullscreen')?.addEventListener('click', () => {
  if (document.fullscreenElement) document.exitFullscreen()
  else document.documentElement.requestFullscreen?.()
})
const helpPanel = document.getElementById('helpPanel')
document.getElementById('help')?.addEventListener('click', event => {
  const open = helpPanel.hidden
  helpPanel.hidden = !open
  event.currentTarget.setAttribute('aria-expanded', String(open))
})
document.addEventListener('keydown', event => {
  if (event.key === 'Escape') helpPanel.hidden = true
})
document.getElementById('retry')?.addEventListener('click', () => location.reload())
window.addEventListener('error', event => {
  if (loading.hidden) return
  errorMsg.textContent = String(event.message || event.error || '未知错误')
  errorPanel.hidden = false
  loading.hidden = true
})

function resize() {
  const { clientWidth, clientHeight } = renderer.domElement
  if (!clientWidth || !clientHeight) return
  renderer.setSize(clientWidth, clientHeight, false)
  camera.aspect = clientWidth / clientHeight
  camera.updateProjectionMatrix()
}
new ResizeObserver(resize).observe(renderer.domElement)
window.addEventListener('resize', resize)
resize()

let lastFrame = performance.now()
function animate(now = performance.now()) {
  requestAnimationFrame(animate)
  const delta = Math.min((now - lastFrame) / 1000, 0.05)
  lastFrame = now
  stepTween(delta)
  updateIdle(now)
  if (controls.autoRotate) controls.autoRotateSpeed = 0.32
  controls.update()
  updateMarkers()
  renderer.render(scene, camera)
}

start()
animate()
