// Standalone checks for the solar/weather model: node scripts/check-environment.mjs
// No network, no browser, no build step. Guards the formulas the page trusts.
import assert from 'node:assert/strict'
import {
  daylightAt, solarPosition, timestampAtMinute, environmentStyle, zonedParts,
} from '../src/environment-real.js'

const SITE = { lat: 46.718352, lon: 7.111812, timezone: 'Europe/Zurich' }
const at = iso => Date.parse(iso)

// Noon at the June solstice on this latitude should be high; December noon low.
const june = solarPosition(at('2026-06-21T11:20:00Z'), SITE.lat, SITE.lon)
const december = solarPosition(at('2026-12-21T11:20:00Z'), SITE.lat, SITE.lon)
assert.ok(june.elevation > 60 && june.elevation < 72, `june noon ${june.elevation}`)
assert.ok(december.elevation > 15 && december.elevation < 25, `december noon ${december.elevation}`)
assert.ok(june.elevation > december.elevation + 35)

// Midnight must be below the horizon, and the direction vector must be unit length.
const midnight = solarPosition(at('2026-11-06T00:30:00Z'), SITE.lat, SITE.lon)
assert.ok(midnight.elevation < -30, `midnight ${midnight.elevation}`)
for (const sun of [june, december, midnight]) {
  const length = Math.hypot(...sun.direction)
  assert.ok(Math.abs(length - 1) < 1e-9, `direction ${length}`)
}

// Morning sun sits east of north, afternoon sun west of north.
assert.ok(solarPosition(at('2026-11-06T08:00:00Z'), SITE.lat, SITE.lon).azimuth < 180)
assert.ok(solarPosition(at('2026-11-06T15:00:00Z'), SITE.lat, SITE.lon).azimuth > 180)

// The station clock must follow Europe/Zurich, not the host machine.
const winter = zonedParts(at('2026-11-06T09:00:00Z'), SITE.timezone)
assert.equal(winter.timeLabel, '10:00')
const summer = zonedParts(at('2026-07-06T09:00:00Z'), SITE.timezone)
assert.equal(summer.timeLabel, '11:00')

// Scrubbing the 24 h slider keeps the calendar date and lands on the minute.
for (const minute of [0, 375, 780, 1439]) {
  const stamp = timestampAtMinute(at('2026-11-06T09:00:00Z'), minute, SITE.timezone)
  const parts = zonedParts(stamp, SITE.timezone)
  assert.equal(parts.hour * 60 + parts.minute, minute, `minute ${minute}`)
  assert.equal(parts.dateLabel, '2026-11-06')
}

// Palette must respond monotonically: noon brighter than dusk, dusk than night.
const noon = environmentStyle(daylightAt(at('2026-11-06T11:00:00Z'), SITE))
// 16:40 local (15:40Z) is the sunset minute the page shows as 日落.
const dusk = environmentStyle(daylightAt(at('2026-11-06T15:40:00Z'), SITE))
const night = environmentStyle(daylightAt(at('2026-11-06T00:30:00Z'), SITE))
assert.ok(noon.day > dusk.day && dusk.day > night.day, `day ${noon.day}/${dusk.day}/${night.day}`)
assert.ok(noon.terrainAmbient > dusk.terrainAmbient && dusk.terrainAmbient > night.terrainAmbient)
assert.ok(night.night > 0.9 && night.starOpacity > 0.9)
assert.equal(night.precipitation, 'none')

// Weather presets only change the visual channel, never the sun.
const rain = environmentStyle(daylightAt(at('2026-11-06T11:00:00Z'), SITE), 'rain')
assert.equal(rain.precipitation, 'rain')
assert.ok(rain.terrainAmbient < noon.terrainAmbient)
assert.equal(rain.day, noon.day)

console.log(JSON.stringify({
  ok: true,
  juneNoon: Math.round(june.elevation * 10) / 10,
  decemberNoon: Math.round(december.elevation * 10) / 10,
  winterLocal: winter.timeLabel,
  summerLocal: summer.timeLabel,
  noonAmbient: Math.round(noon.terrainAmbient * 100) / 100,
  nightAmbient: Math.round(night.terrainAmbient * 100) / 100,
}))
