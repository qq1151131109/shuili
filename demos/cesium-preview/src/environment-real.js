// Time-of-day and weather for the real-data screen. Framework-free on purpose:
// the solar formulas are the same ones the Three.js twin uses (NOAA approximation)
// so both screens agree on sun height for the same site and minute.
// Visual only: no illuminance measurement, no forecast, no on-site weather link.

export const DAY_MS = 86400000
export const SOLAR_UPDATE_MS = 250
export const DEMO_RATE = 600 // 1 real second = 10 demo minutes
const RAD = Math.PI / 180
const mod = (value, base) => ((value % base) + base) % base
const clamp01 = value => Math.max(0, Math.min(1, value))
const smooth = (min, max, value) => {
  const t = clamp01((value - min) / (max - min))
  return t * t * (3 - 2 * t)
}

const formatters = new Map()
function formatter(timezone) {
  if (!formatters.has(timezone)) {
    formatters.set(timezone, new Intl.DateTimeFormat('en-GB', {
      timeZone: timezone, calendar: 'gregory', numberingSystem: 'latn',
      year: 'numeric', month: '2-digit', day: '2-digit',
      hour: '2-digit', minute: '2-digit', second: '2-digit', hourCycle: 'h23',
    }))
  }
  return formatters.get(timezone)
}

export function zonedParts(timestamp, timezone) {
  const parts = Object.fromEntries(formatter(timezone).formatToParts(timestamp)
    .filter(({ type }) => type !== 'literal').map(({ type, value }) => [type, Number(value)]))
  const pad = value => String(value).padStart(2, '0')
  return {
    year: parts.year, month: parts.month, day: parts.day,
    hour: parts.hour, minute: parts.minute, second: parts.second,
    dateLabel: `${parts.year}-${pad(parts.month)}-${pad(parts.day)}`,
    timeLabel: `${pad(parts.hour)}:${pad(parts.minute)}`,
  }
}

const asUTC = ({ year, month, day, hour = 0, minute = 0, second = 0 }) => {
  const date = new Date(0)
  date.setUTCFullYear(year, month - 1, day)
  date.setUTCHours(hour, minute, second, 0)
  return date.getTime()
}

/** Map a local wall-clock minute (0..1439) on the timestamp's date to a Unix ms. */
export function timestampAtMinute(timestamp, minute, timezone) {
  const date = zonedParts(timestamp, timezone)
  const target = asUTC({ ...date, hour: Math.floor(minute / 60), minute: Math.round(minute) % 60, second: 0 })
  const offsets = new Set()
  for (let hours = -48; hours <= 48; hours += 6) {
    const sample = target + hours * 3600000
    offsets.add(asUTC(zonedParts(sample, timezone)) - sample)
  }
  const candidates = [...offsets].map(offset => {
    const instant = target - offset
    return { instant, local: asUTC(zonedParts(instant, timezone)) }
  })
  const exact = candidates.filter(({ local }) => local === target).sort((a, b) => a.instant - b.instant)
  if (exact.length) return exact[0].instant
  const after = candidates.filter(({ local }) => local > target).sort((a, b) => a.local - b.local)
  return after.length ? after[0].instant : target
}

export function solarPosition(timestamp, lat, lon) {
  const t = (timestamp / DAY_MS + 2440587.5 - 2451545) / 36525
  const meanLongitude = mod(280.46646 + t * (36000.76983 + t * 0.0003032), 360)
  const anomaly = (357.52911 + t * (35999.05029 - 0.0001537 * t)) * RAD
  const eccentricity = 0.016708634 - t * (0.000042037 + 0.0000001267 * t)
  const center = Math.sin(anomaly) * (1.914602 - t * (0.004817 + 0.000014 * t))
    + Math.sin(2 * anomaly) * (0.019993 - 0.000101 * t) + Math.sin(3 * anomaly) * 0.000289
  const omega = (125.04 - 1934.136 * t) * RAD
  const longitude = (meanLongitude + center - 0.00569 - 0.00478 * Math.sin(omega)) * RAD
  const obliquity = (23 + (26 + (21.448 - t * (46.815 + t * (0.00059 - t * 0.001813))) / 60) / 60
    + 0.00256 * Math.cos(omega)) * RAD
  const declination = Math.asin(Math.sin(obliquity) * Math.sin(longitude))
  const y = Math.tan(obliquity / 2) ** 2
  const l = meanLongitude * RAD
  const equationMinutes = 4 / RAD * (y * Math.sin(2 * l) - 2 * eccentricity * Math.sin(anomaly)
    + 4 * eccentricity * y * Math.sin(anomaly) * Math.cos(2 * l)
    - 0.5 * y * y * Math.sin(4 * l) - 1.25 * eccentricity ** 2 * Math.sin(2 * anomaly))
  const hourAngle = (mod(mod(timestamp, DAY_MS) / 60000 + equationMinutes + 4 * lon, 1440) / 4 - 180) * RAD
  const latitude = lat * RAD
  const east = -Math.cos(declination) * Math.sin(hourAngle)
  const north = Math.cos(latitude) * Math.sin(declination) - Math.sin(latitude) * Math.cos(declination) * Math.cos(hourAngle)
  const up = Math.sin(latitude) * Math.sin(declination) + Math.cos(latitude) * Math.cos(declination) * Math.cos(hourAngle)
  return {
    elevation: Math.atan2(up, Math.hypot(east, north)) / RAD,
    azimuth: mod(Math.atan2(east, north) / RAD, 360),
    morning: hourAngle < 0,
    // Unit vector in local ENU (east, north, up).
    direction: [east, north, up],
  }
}

export function daylightAt(timestamp, location) {
  const sun = solarPosition(timestamp, location.lat, location.lon)
  const local = zonedParts(timestamp, location.timezone)
  const daylightFactor = smooth(-0.833, 6, sun.elevation)
  const nightFactor = 1 - smooth(-18, -6, sun.elevation)
  const phase = sun.elevation >= 6 ? '白昼'
    : sun.elevation >= -0.833 ? (sun.morning ? '日出' : '日落')
      : sun.elevation >= -18 ? (sun.morning ? '晨光' : '暮光') : '夜晚'
  return {
    elevation: sun.elevation,
    azimuth: sun.azimuth,
    direction: sun.direction,
    daylightFactor,
    nightFactor,
    twilight: clamp01(1 - daylightFactor - nightFactor),
    phase,
    timestamp,
    dateLabel: local.dateLabel,
    timeLabel: local.timeLabel,
    minute: local.hour * 60 + local.minute,
  }
}

const hex = value => [parseInt(value.slice(1, 3), 16), parseInt(value.slice(3, 5), 16), parseInt(value.slice(5, 7), 16)]
const mix = (a, b, t) => {
  const x = hex(a), y = hex(b)
  return `#${x.map((channel, i) => Math.round(channel + (y[i] - channel) * clamp01(t)).toString(16).padStart(2, '0')).join('')}`
}
export const mixHex = mix

/**
 * Colour script derived from sun height and a weather condition.
 * `condition` is one of clear | cloudy | rain | snow and is a visual preset,
 * not an observation: this page has no on-site weather feed.
 */
export function environmentStyle(daylight, condition = 'clear') {
  const elevation = daylight?.elevation ?? 40
  const day = clamp01(daylight?.daylightFactor ?? smooth(-9, 12, elevation))
  const night = clamp01(daylight?.nightFactor ?? 1 - smooth(-18, -6, elevation))
  const twilight = clamp01(daylight?.twilight ?? Math.max(0, 1 - day - night))
  const cloudCover = condition === 'clear' ? 0.12 : condition === 'cloudy' ? 0.72 : 0.9
  const cloud = smooth(0, 1, cloudCover)
  const precipitation = condition === 'rain' || condition === 'snow' ? condition : 'none'
  const top = mix(mix('#122239', '#6f9cac', day), '#a4b3b9', cloud * day * 0.7)
  let horizon = mix(mix('#263c55', '#d9e2df', day), '#bdc9cb', cloud * day * 0.65)
  horizon = mix(horizon, '#d5a38c', twilight * (1 - cloud * 0.7) * 0.45)
  const sun = mix(mix('#ffc38a', '#fff0d9', smooth(0, 35, elevation)), '#dce7ee', cloud * 0.7)
  // The DEM albedo already carries a north-west hillshade; the tint keeps that
  // relief but shifts its tone with time of day instead of re-projecting shadows.
  let tint = mix('#68789a', '#ffffff', day)
  tint = mix(tint, '#ffd9b0', twilight * 0.45)
  const sunIntensity = smooth(0, 18, elevation) * (1 - cloud * 0.8) * (precipitation === 'none' ? 1 : 0.66)
  // Terrain is lit by the same sun the atmosphere uses; ambient keeps night
  // readable without pretending there is a second light source.
  const terrainAmbient = 0.2 + day * (0.8 - cloud * 0.16)
  const terrainShade = clamp01(0.66 * day * (1 - cloud * 0.65) * (precipitation === 'none' ? 1 : 0.8))
  return {
    day, night, twilight, cloud, cloudCover, precipitation, condition,
    skyTop: top,
    skyHorizon: horizon,
    fog: mix(horizon, top, 0.12),
    sunColor: sun,
    sunIntensity,
    tint, terrainAmbient, terrainShade,
    // Cloud and night both flatten the photo albedo a little.
    desaturate: clamp01(cloud * 0.28 + night * 0.18),
    ambient: 0.86 + day * (1.04 - cloud * 0.12),
    starOpacity: night > 0.05 ? Math.min(1, (night - 0.05) / 0.55) : 0,
    lamp: smooth(0.05, 0.95, 1 - day) * (0.45 + night * 0.55),
  }
}

export const WEATHER_PRESETS = [
  { value: 'clear', label: '晴' },
  { value: 'cloudy', label: '阴' },
  { value: 'rain', label: '雨' },
  { value: 'snow', label: '雪' },
]

/**
 * Screen-space precipitation. Kept in DOM instead of Cesium geometry so it costs
 * nothing when idle and never needs a custom vertex program.
 */
export function createPrecipitation(canvas) {
  const context = canvas.getContext('2d')
  const particles = []
  let condition = 'none'
  let intensity = 0.55
  let wind = 6
  let qualityScale = 1
  let frame = 0
  let last = 0
  let raf = 0
  const count = () => Math.round((condition === 'snow' ? 420 : 620) * qualityScale)

  function resize() {
    const ratio = Math.min(window.devicePixelRatio || 1, 2)
    canvas.width = Math.round(canvas.clientWidth * ratio)
    canvas.height = Math.round(canvas.clientHeight * ratio)
    context.setTransform(ratio, 0, 0, ratio, 0, 0)
  }

  function seed() {
    particles.length = 0
    for (let i = 0; i < count(); i++) {
      particles.push({
        x: Math.random(), y: Math.random(),
        speed: 0.35 + Math.random() * 0.75,
        drift: Math.random() * 0.6 + 0.2,
        size: 0.6 + Math.random() * 1.6,
      })
    }
  }

  function drawDelta(delta) {
    const width = canvas.clientWidth
    const height = canvas.clientHeight
    context.clearRect(0, 0, width, height)
    const active = Math.floor(particles.length * (0.25 + intensity * 0.75))
    if (condition === 'rain') {
      context.strokeStyle = 'rgba(196, 226, 240, 0.5)'
      context.lineWidth = 1
      context.beginPath()
      for (let i = 0; i < active; i++) {
        const p = particles[i]
        p.y += p.speed * delta * 0.9
        p.x += (p.drift * 0.12 + wind * 0.006) * delta
        if (p.y > 1.02) { p.y = -0.02; p.x = Math.random() }
        if (p.x > 1.02) p.x -= 1.04
        const x = p.x * width, y = p.y * height
        context.moveTo(x, y)
        context.lineTo(x - 2.4, y + 16 + p.speed * 10)
      }
      context.stroke()
    } else if (condition === 'snow') {
      context.fillStyle = 'rgba(246, 251, 255, 0.88)'
      for (let i = 0; i < active; i++) {
        const p = particles[i]
        p.y += p.speed * delta * 0.12
        p.x += Math.sin((p.y + p.drift) * 8) * delta * 0.02 + (p.drift * 0.02 + wind * 0.002) * delta
        if (p.y > 1.02) { p.y = -0.02; p.x = Math.random() }
        if (p.x > 1.02) p.x -= 1.04
        context.beginPath()
        context.arc(p.x * width, p.y * height, p.size, 0, Math.PI * 2)
        context.fill()
      }
    }
  }

  function loop(now) {
    raf = 0
    const delta = last ? Math.min(64, now - last) / 16.67 : 1
    last = now
    drawDelta(delta)
    if (condition !== 'none') raf = requestAnimationFrame(loop)
  }

  function sync() {
    if (condition === 'none') {
      if (raf) cancelAnimationFrame(raf)
      raf = 0
      last = 0
      context.clearRect(0, 0, canvas.clientWidth, canvas.clientHeight)
      return
    }
    if (!raf) raf = requestAnimationFrame(loop)
  }

  resize()
  seed()
  window.addEventListener('resize', () => { resize(); seed() })

  return {
    setQuality(scale) {
      const next = Math.max(0.2, Math.min(1, scale))
      if (Math.abs(next - qualityScale) < 0.01) return
      qualityScale = next
      seed()
      sync()
    },
    setWind(speed) {
      wind = Math.max(0, Math.min(40, Number(speed) || 0))
    },
    set(nextCondition, nextIntensity = 0.55) {
      const changed = nextCondition !== condition
      condition = nextCondition === 'rain' || nextCondition === 'snow' ? nextCondition : 'none'
      intensity = clamp01(nextIntensity)
      if (changed) seed()
      sync()
    },
    dispose() {
      if (raf) cancelAnimationFrame(raf)
      raf = 0
    },
    get active() { return condition !== 'none' },
  }
}
