import * as THREE from 'three'
import { Water } from 'three/addons/objects/Water.js'
import { getHeightTexture, HEIGHT_TEXTURE_MIN, HEIGHT_TEXTURE_SPAN, TERRAIN_BOUNDS } from './terrain'

function normalTexture() {
  const size = 256, bytes = new Uint8Array(size * size * 4)
  for (let y = 0; y < size; y++) for (let x = 0; x < size; x++) {
    const u = x / size * Math.PI * 2, v = y / size * Math.PI * 2
    const nx = Math.cos(u * 5 + Math.sin(v * 3)) * 0.045 + Math.cos(u * 13 + v * 7) * 0.025
    const ny = Math.sin(v * 7 + Math.cos(u * 4)) * 0.04 + Math.sin(v * 17 - u * 9) * 0.02
    const k = (y * size + x) * 4
    bytes[k] = (nx * 0.5 + 0.5) * 255; bytes[k + 1] = (ny * 0.5 + 0.5) * 255
    bytes[k + 2] = Math.sqrt(1 - nx * nx - ny * ny) * 127 + 128; bytes[k + 3] = 255
  }
  const tex = new THREE.DataTexture(bytes, size, size)
  tex.wrapS = tex.wrapT = THREE.RepeatWrapping
  tex.minFilter = THREE.LinearMipmapLinearFilter
  tex.magFilter = THREE.LinearFilter
  tex.generateMipmaps = true
  tex.needsUpdate = true
  return tex
}

export function createWaterMaterial(options = {}) {
  return { options }
}

export function createWaterSurface({ width, depth, y, centerZ, material, segmentsX = 1, segmentsZ = 1 }) {
  const mesh = new Water(new THREE.PlaneGeometry(width, depth, segmentsX, segmentsZ), {
    textureWidth: 768, textureHeight: 768, waterNormals: normalTexture(),
    sunDirection: new THREE.Vector3(-260, 300, 220).normalize(),
    sunColor: '#fff1d9', waterColor: '#1f6665', distortionScale: 0.9,
    alpha: 1, size: 1.5, fog: false,
  })
  const mat = mesh.material
  const waterNormals = mat.uniforms.normalSampler.value
  let disposed = false
  mat.fragmentShader = mat.fragmentShader.replace('float rf0 = 0.3;', 'float rf0 = 0.06;').replace('vec3 outgoingLight = albedo;', 'vec3 outgoingLight = albedo * vec3(0.65, 0.87, 0.9);')
  mat.uniforms.uHeight = { value: getHeightTexture() }
  mat.uniforms.uElevMin = { value: HEIGHT_TEXTURE_MIN }
  mat.uniforms.uElevSpan = { value: HEIGHT_TEXTURE_SPAN }
  mat.uniforms.uBounds = { value: new THREE.Vector4(TERRAIN_BOUNDS.minX, TERRAIN_BOUNDS.minZ, TERRAIN_BOUNDS.maxX - TERRAIN_BOUNDS.minX, TERRAIN_BOUNDS.maxZ - TERRAIN_BOUNDS.minZ) }
  mat.uniforms.uLevel = { value: y }
  mat.uniforms.uWarn = { value: 0 }
  mat.uniforms.uTime = mat.uniforms.time
  mat.fragmentShader = mat.fragmentShader.replace('uniform sampler2D mirrorSampler;', `uniform sampler2D mirrorSampler;
    uniform sampler2D uHeight;
    uniform vec4 uBounds;
    uniform float uLevel;
    uniform float uWarn;
    uniform float uElevMin;
    uniform float uElevSpan;`)
  mat.fragmentShader = mat.fragmentShader.replace('vec4 noise = getNoise', `vec2 heightUV = (worldPosition.xz - uBounds.xy) / uBounds.zw;
    vec2 packedHeight = texture2D(uHeight, heightUV).rg;
    float ground = uElevMin + ((packedHeight.r * 65280.0 + packedHeight.g * 255.0) / 65535.0) * uElevSpan;
    float depth = uLevel - ground;
    if (depth < 0.12) discard;
    vec4 noise = getNoise`)
  mat.fragmentShader = mat.fragmentShader.replace('gl_FragColor = vec4( outgoingLight, alpha );', `outgoingLight = mix(outgoingLight, vec3(0.18, 0.34, 0.29), (1.0 - smoothstep(0.0, 5.0, depth)) * 0.2);
    outgoingLight = mix(outgoingLight, vec3(0.21, 0.12, 0.09), uWarn * 0.12);
    gl_FragColor = vec4(outgoingLight, alpha);`)
  const renderReflection = mesh.onBeforeRender
  let reflectionTarget
  let lastReflection = -Infinity
  let quality = 'auto'
  let targetSize = 768
  let reflectionDirty = true
  mesh.userData.invalidateReflection = () => { reflectionDirty = true }
  const previousCamera = new THREE.Matrix4()
  const previousProjection = new THREE.Matrix4()
  const previousSurface = new THREE.Matrix4()
  mesh.userData.setQuality = (next) => {
    if (disposed) return
    quality = next
    targetSize = next === 'high' ? 1024 : next === 'balanced' ? 512 : 768
    reflectionTarget?.setSize(targetSize, targetSize)
    reflectionDirty = true
  }
  mesh.userData.disposeWater = () => {
    if (disposed) return
    disposed = true
    reflectionTarget?.dispose()
    reflectionTarget = null
    waterNormals.dispose()
  }
  mesh.onBeforeRender = function (renderer, scene, camera) {
    if (disposed) return
    const now = performance.now()
    const interval = quality === 'high' ? 33 : quality === 'balanced' ? 120 : 66
    const viewChanged = !previousCamera.equals(camera.matrixWorld) || !previousProjection.equals(camera.projectionMatrix) || !previousSurface.equals(mesh.matrixWorld)
    // Reflection projection and texture must remain paired while the camera or water plane moves.
    if (reflectionTarget && !reflectionDirty && !viewChanged && now - lastReflection < interval) return
    lastReflection = now
    previousCamera.copy(camera.matrixWorld)
    previousProjection.copy(camera.projectionMatrix)
    previousSurface.copy(mesh.matrixWorld)
    const hidden = []
    scene.traverse((object) => {
      if (object !== mesh && (object.isWater || (object.name.startsWith('anchor-') || object.name === 'weather-effects'))) {
        if (object.visible) { hidden.push(object); object.visible = false }
      }
    })
    const setTarget = renderer.setRenderTarget
    if (!reflectionTarget) renderer.setRenderTarget = function (target, ...args) {
      if (target?.texture === mat.uniforms.mirrorSampler.value) { reflectionTarget = target; target.setSize(targetSize, targetSize) }
      return setTarget.call(renderer, target, ...args)
    }
    try {
      renderReflection.call(mesh, renderer, scene, camera)
      reflectionDirty = false
    }
    finally {
      renderer.setRenderTarget = setTarget
      hidden.forEach((object) => { object.visible = true })
    }
  }
  mesh.rotation.x = -Math.PI / 2
  mesh.position.set(0, y, centerZ)
  mesh.name = centerZ < 0 ? 'reservoir-water' : 'tailwater'
  // Existing scene assembly keeps the descriptor to drive its uniforms.
  material.uniforms = mat.uniforms
  return mesh
}

const vertex = `varying vec2 vUv; void main(){vUv=uv;gl_Position=projectionMatrix*modelViewMatrix*vec4(position,1.0);}`
const fragment = `
  uniform float uTime; uniform float uFlow; uniform vec3 uColor;
  varying vec2 vUv;
  float hash(vec2 p){return fract(sin(dot(p,vec2(127.1,311.7)))*43758.5453);}
  float noise(vec2 p){vec2 i=floor(p),f=fract(p);f=f*f*(3.0-2.0*f);return mix(mix(hash(i),hash(i+vec2(1,0)),f.x),mix(hash(i+vec2(0,1)),hash(i+vec2(1)),f.x),f.y);}
  void main(){
    float n=noise(vec2(vUv.x*30.0,vUv.y*8.0+uTime*4.8));
    float threads=pow(abs(sin(vUv.x*110.0+noise(vec2(vUv.x*12.0,uTime))*3.0)),12.0);
    float edge=smoothstep(0.0,0.08,vUv.x)*(1.0-smoothstep(0.92,1.0,vUv.x));
    float a=edge*clamp(uFlow*2.0,0.0,1.0)*(0.45+n*0.45);
    vec3 col=mix(vec3(0.13,0.40,0.43),uColor, n*0.65+threads*0.28);
    gl_FragColor=vec4(col,a);
    #include <tonemapping_fragment>
    #include <colorspace_fragment>
  }`

/** 换成 DEM 生成的高程纹理；两个水面共用，保证岸线与淹没面同源。 */
export function applyWaterHeightSource(mesh, { texture, minElevation, span }) {
  const uniforms = mesh?.material?.uniforms
  if (!uniforms?.uHeight || !texture) return
  uniforms.uHeight.value = texture
  uniforms.uElevMin.value = minElevation
  uniforms.uElevSpan.value = span
  uniforms.uHeight.value.needsUpdate = true
  mesh.userData.invalidateReflection?.()
}

export function createSpillMaterial() {
  return new THREE.ShaderMaterial({ uniforms: { uTime: { value: 0 }, uFlow: { value: 0 }, uColor: { value: new THREE.Color('#d4e9e7') } }, vertexShader: vertex, fragmentShader: fragment, transparent: true, depthWrite: false, side: THREE.DoubleSide })
}
export function createFoamMaterial() {
  const mat = createSpillMaterial()
  mat.fragmentShader = fragment.replace('float a=edge*clamp(uFlow*2.0,0.0,1.0)*(0.45+n*0.45);', 'float radial=1.0-smoothstep(0.25,1.0,length((vUv-0.5)*2.0)); float a=radial*uFlow*smoothstep(0.35,0.8,n)*0.65;')
  return mat
}
