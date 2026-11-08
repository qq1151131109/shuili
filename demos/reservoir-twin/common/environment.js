import * as THREE from 'three'

const clamp01 = value => THREE.MathUtils.clamp(value, 0, 1)
const smooth = (a, b, value) => THREE.MathUtils.smoothstep(value, a, b)
const mixColor = (a, b, t) => new THREE.Color(a).lerp(new THREE.Color(b), t)

/** 基于太阳与天气的演示估算；不表示现场实测照度。 */
export function environmentStyle(weather = {}, daylight = null) {
  weather = weather || {}
  const hasSolar = daylight && Number.isFinite(daylight.solarElevation)
  // 老调用方的 isDay 只负责选择安全的默认太阳高度；有太阳数据时完全不参与计算。
  const elevation = hasSolar ? daylight.solarElevation : weather.isDay === false ? -24 : 42
  const azimuth = Number.isFinite(daylight?.solarAzimuth) ? daylight.solarAzimuth : 225
  const radians = THREE.MathUtils.degToRad(elevation)
  const bearing = THREE.MathUtils.degToRad(azimuth)
  const direction = new THREE.Vector3(Math.cos(radians) * Math.sin(bearing), Math.sin(radians), -Math.cos(radians) * Math.cos(bearing))
  if (Array.isArray(daylight?.sunDirection) && daylight.sunDirection.length === 3 && daylight.sunDirection.every(Number.isFinite)) {
    const supplied = new THREE.Vector3(...daylight.sunDirection)
    if (supplied.lengthSq() > 0.0001) direction.copy(supplied).normalize()
  }
  const day = clamp01(Number.isFinite(daylight?.daylightFactor) ? daylight.daylightFactor : smooth(-9, 12, elevation))
  const nightFactor = clamp01(Number.isFinite(daylight?.nightFactor) ? daylight.nightFactor : 1 - smooth(-12, 1, elevation))
  const twilight = clamp01(Number.isFinite(daylight?.twilight) ? daylight.twilight : smooth(-14, -3, elevation) * (1 - smooth(1, 16, elevation)))
  const condition = weather.condition || 'clear'
  const precipitation = condition === 'rain' || condition === 'snow' ? condition : 'none'
  const intensity = clamp01(Number.isFinite(weather.intensity) ? weather.intensity : 0.55)
  const cloudCover = clamp01(Number.isFinite(weather.cloudCover) ? weather.cloudCover / 100 : condition === 'clear' ? 0.12 : condition === 'cloudy' ? 0.7 : 0.88)
  const cloud = smooth(0, 1, cloudCover)
  const direct = smooth(0, 18, elevation) * (1 - cloud * 0.8) * (precipitation === 'none' ? 1 : 0.66)
  const top = mixColor('#122239', '#3f7ba0', day).lerp(new THREE.Color('#93a9b4'), cloud * day * 0.55)
  const horizon = mixColor('#263c55', '#93b7c9', day).lerp(new THREE.Color('#b3c3c9'), cloud * day * 0.55)
  horizon.lerp(new THREE.Color('#d5a38c'), twilight * (1 - cloud * 0.7) * 0.45)
  const fog = horizon.clone().lerp(top, 0.12)
  const sun = mixColor('#ffc38a', '#fff0d9', smooth(0, 35, elevation)).lerp(new THREE.Color('#dce7ee'), cloud * 0.7)
  return {
    night: nightFactor > 0.5, day, nightFactor, twilight, cloudCover, sunDirection: direction.toArray(),
    top, horizon, fog, sun, sunIntensity: direct * 3,
    ambient: 0.45 + day * (0.62 - cloud * 0.10),
    fill: 0.28 + day * 0.14, lampFactor: smooth(0.05, 0.95, 1 - day) * (0.45 + nightFactor * 0.55),
    sunVisibility: direct, cloudBrightness: 0.14 + day * 0.62,
    fogNear: THREE.MathUtils.lerp(1400, 620, cloud * (precipitation === 'none' ? 0.35 : 1)),
    fogFar: THREE.MathUtils.lerp(5200, 2600, cloud * (precipitation === 'none' ? 0.35 : 1)),
    precipitation, intensity, wind: Math.max(0, Math.min(80, weather.windSpeed || 0)),
  }
}

function particleTexture() {
  const canvas = document.createElement('canvas')
  canvas.width = canvas.height = 32
  const ctx = canvas.getContext('2d')
  const gradient = ctx.createRadialGradient(16, 16, 0, 16, 16, 16)
  gradient.addColorStop(0, 'rgba(255,255,255,1)')
  gradient.addColorStop(0.4, 'rgba(255,255,255,0.85)')
  gradient.addColorStop(1, 'rgba(255,255,255,0)')
  ctx.fillStyle = gradient; ctx.fillRect(0, 0, 32, 32)
  return new THREE.CanvasTexture(canvas)
}

export function createWeatherEffects({ mobile = false } = {}) {
  const group = new THREE.Group()
  group.name = 'weather-effects'
  group.renderOrder = 15
  const count = mobile ? 600 : 1400
  const particles = Array.from({ length: count }, () => ({ x: Math.random() * 600 - 300, y: Math.random() * 220 + 40, z: Math.random() * 600 - 300, speed: 0.65 + Math.random() * 0.7 }))
  const rainPositions = new Float32Array(count * 6)
  const snowPositions = new Float32Array(count * 3)
  const rainGeometry = new THREE.BufferGeometry()
  rainGeometry.setAttribute('position', new THREE.BufferAttribute(rainPositions, 3).setUsage(THREE.DynamicDrawUsage))
  const snowGeometry = new THREE.BufferGeometry()
  snowGeometry.setAttribute('position', new THREE.BufferAttribute(snowPositions, 3).setUsage(THREE.DynamicDrawUsage))
  const rain = new THREE.LineSegments(rainGeometry, new THREE.LineBasicMaterial({ color: '#c3e1ef', transparent: true, opacity: 0.5, depthWrite: false }))
  const snow = new THREE.Points(snowGeometry, new THREE.PointsMaterial({ color: '#f6fbff', size: 1.25, map: particleTexture(), transparent: true, opacity: 0.9, depthWrite: false, sizeAttenuation: true }))
  rain.frustumCulled = snow.frustumCulled = false
  rain.visible = snow.visible = false
  group.add(rain, snow)
  let phase = 0
  const update = (dt, weather, camera) => {
    const style = environmentStyle(weather)
    rain.visible = style.precipitation === 'rain'
    snow.visible = style.precipitation === 'snow'
    if (!rain.visible && !snow.visible) return
    phase += dt
    const number = Math.floor(count * (0.3 + style.intensity * 0.7))
    rainGeometry.setDrawRange(0, number * 2)
    snowGeometry.setDrawRange(0, number)
    // Keep a local weather volume around the visible camera target, without an expensive full-scene simulation.
    const centerX = camera.position.x * 0.35
    const centerZ = camera.position.z * 0.35 - 70
    for (let i = 0; i < number; i++) {
      const p = particles[i]
      const fall = rain.visible ? 110 : 9
      p.y -= dt * fall * p.speed
      if (p.y < 3) p.y = 260
      const wind = style.wind * 0.06
      const x = p.x + centerX + Math.sin(phase + i) * (snow.visible ? 2 : 0) + phase * wind % 25
      const z = p.z + centerZ
      rainPositions.set([x, p.y, z, x - 0.35 - wind * 0.06, p.y + 5.5, z], i * 6)
      snowPositions.set([x, p.y, z], i * 3)
    }
    rainGeometry.attributes.position.needsUpdate = true
    snowGeometry.attributes.position.needsUpdate = true
  }
  return { group, update }
}
