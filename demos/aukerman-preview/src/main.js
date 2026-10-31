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
renderer.toneMappingExposure = 1.05
renderer.outputColorSpace = THREE.SRGBColorSpace

const scene = new THREE.Scene()
scene.fog = new THREE.Fog(0xb9cbd2, 180, 720)
const camera = new THREE.PerspectiveCamera(50, 1, 0.5, 2000)
camera.position.set(62, 50, 26)

const controls = new OrbitControls(camera, renderer.domElement)
controls.target.set(-30, 8, -30)
controls.enableDamping = true
controls.dampingFactor = 0.08
controls.minDistance = 16
controls.maxDistance = 520
controls.maxPolarAngle = 1.52
controls.screenSpacePanning = true
controls.update()

// Sky gradient dome
const sky = new THREE.Mesh(
  new THREE.SphereGeometry(1400, 32, 20),
  new THREE.ShaderMaterial({
    side: THREE.BackSide, depthWrite: false, fog: false,
    uniforms: { uHorizon: { value: new THREE.Color(0xc9d8dd) }, uZenith: { value: new THREE.Color(0x557f9a) } },
    vertexShader: `varying vec3 vDir; void main(){ vDir = normalize(position); gl_Position = projectionMatrix * modelViewMatrix * vec4(position,1.0); }`,
    fragmentShader: `varying vec3 vDir; uniform vec3 uHorizon; uniform vec3 uZenith;
      void main(){ float h = clamp(vDir.y * 1.3 + 0.12, 0.0, 1.0); vec3 c = mix(uHorizon, uZenith, pow(h, 0.85)); gl_FragColor = vec4(c, 1.0); }`,
  }),
)
sky.renderOrder = -1
scene.add(sky)

const hemi = new THREE.HemisphereLight(0xd8e8ef, 0x3d4034, 1.05)
scene.add(hemi)
const sun = new THREE.DirectionalLight(0xfff3df, 2.4)
sun.position.set(120, 150, 90)
sun.castShadow = true
sun.shadow.mapSize.set(2048, 2048)
sun.shadow.camera.left = -220
sun.shadow.camera.right = 220
sun.shadow.camera.top = 220
sun.shadow.camera.bottom = -220
sun.shadow.camera.near = 10
sun.shadow.camera.far = 600
sun.shadow.bias = -0.0004
sun.shadow.normalBias = 0.03
scene.add(sun)
scene.add(sun.target)

// Pond water: a plane with a simple sky/fresnel shader.
const POND = { x: 0, z: -74, rx: 24, rz: 24, level: 5.8, base: 5.0 }
const waterUniforms = {
  uTime: { value: 0 },
  uSky: { value: new THREE.Color(0x9fbcc6) },
  uDeep: { value: new THREE.Color(0x0a2024) },
  uShallow: { value: new THREE.Color(0x1c3a3a) },
}
const waterMaterial = new THREE.ShaderMaterial({
  transparent: true, depthWrite: false,
  uniforms: waterUniforms,
  vertexShader: `varying vec3 vWorld; varying vec3 vNormal;
    void main(){ vec4 w = modelMatrix * vec4(position,1.0); vWorld = w.xyz;
      vNormal = normalize(mat3(modelMatrix) * normal);
      gl_Position = projectionMatrix * viewMatrix * w; }`,
  fragmentShader: `varying vec3 vWorld; varying vec3 vNormal;
    uniform float uTime; uniform vec3 uSky; uniform vec3 uDeep; uniform vec3 uShallow;
    void main(){
      vec3 n = normalize(vNormal);
      vec3 v = normalize(cameraPosition - vWorld);
      float fres = pow(1.0 - max(dot(n, v), 0.0), 3.0);
      float ripple = sin(vWorld.x * 0.9 + uTime * 0.8) * sin(vWorld.z * 0.7 - uTime * 0.6) * 0.02;
      vec3 col = mix(uDeep, uShallow, 0.55) + ripple;
      col = mix(col, uSky, 0.20 + fres * 0.62);
      gl_FragColor = vec4(col, 0.94);
    }`,
})
const water = new THREE.Mesh(new THREE.PlaneGeometry(POND.rx * 2, POND.rz * 2, 1, 1), waterMaterial)
water.rotation.x = -Math.PI / 2
water.position.set(POND.x, POND.level, POND.z)
water.receiveShadow = true
water.renderOrder = 2
scene.add(water)

const levelInput = document.getElementById('level')
const levelOut = document.getElementById('levelOut')
function setLevel(value) {
  const level = Number(value)
  POND.level = level
  water.position.y = level
  if (levelOut) levelOut.textContent = `${level.toFixed(1)} m`
  if (levelInput) levelInput.value = String(level)
}
levelInput?.addEventListener('input', event => setLevel(event.target.value))
setLevel(POND.level)

const loader = new GLTFLoader()
async function loadWeir() {
  const gltf = await loader.loadAsync(asset('weir.glb'))
  const root = gltf.scene
  root.position.set(POND.x, POND.base, POND.z + POND.rz - 3)
  root.traverse(o => { if (o.isMesh) { o.castShadow = true; o.receiveShadow = true } })
  scene.add(root)
}

async function loadScan() {
  loadMsg.textContent = '读取无人机摄影测量网格'
  const gltf = await loader.loadAsync(asset('aukerman.glb'))
  const root = gltf.scene
  const box = new THREE.Box3().setFromObject(root)
  const size = box.getSize(new THREE.Vector3())
  const target = 340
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
      const material = o.material
      if (material) {
        material.map && (material.map.colorSpace = THREE.SRGBColorSpace)
        material.map && (material.map.anisotropy = renderer.capabilities.getMaxAnisotropy())
        material.roughness = 0.92
        material.metalness = 0
        material.side = THREE.DoubleSide
      }
    }
  })
  scene.add(root)
  loadMsg.textContent = '构建小水库场景'
}

async function start() {
  try {
    await Promise.allSettled([loadWeir(), loadScan()])
    // Start on the pond/weir; the constants are fitted to the Aukerman park.
    controls.target.set(POND.x, 6, POND.z + 14)
    camera.position.set(POND.x + 58, 48, POND.z + 108)
    controls.update()
    loading.hidden = true
  } catch (error) {
    errorMsg.textContent = `实景场景加载失败：${error?.message || error}`
    errorPanel.hidden = false
    loading.hidden = true
  }
}

document.getElementById('reset')?.addEventListener('click', () => {
  controls.target.set(POND.x, 6, POND.z + 14)
  camera.position.set(POND.x + 58, 48, POND.z + 108)
  controls.update()
})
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
  waterUniforms.uTime.value += delta
  controls.update()
  renderer.render(scene, camera)
}

start()
animate()
