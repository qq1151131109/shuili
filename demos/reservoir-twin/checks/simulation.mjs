import assert from 'node:assert/strict'
import { readFile } from 'node:fs/promises'
import { Script } from 'node:vm'

// 独立 Node 检查：只读取源码、执行纯数据/地形数学；不加载 Three、DOM 或启动应用。
const moduleUrl = (source) => `data:text/javascript;base64,${Buffer.from(source).toString('base64')}`
const [stationsSource, simulationSource, terrainSource, terrainFieldSource, damSource, instrumentsSource] = await Promise.all([
  readFile(new URL('../data/stations.js', import.meta.url), 'utf8'),
  readFile(new URL('../data/simulation.js', import.meta.url), 'utf8'),
  readFile(new URL('../common/terrain.js', import.meta.url), 'utf8'),
  readFile(new URL('../common/terrainField.js', import.meta.url), 'utf8'),
  readFile(new URL('../common/dam.js', import.meta.url), 'utf8'),
  readFile(new URL('../common/instruments.js', import.meta.url), 'utf8'),
])
const terrainFieldUrl = moduleUrl(terrainFieldSource)
const terrainUrl = moduleUrl(terrainSource.replace("import * as THREE from 'three'", `
  const THREE = { MathUtils: {
    clamp: (x, a, b) => Math.min(b, Math.max(a, x)),
    lerp: (a, b, t) => a + (b - a) * t,
  } }
`).replace("'./terrainField.js'", JSON.stringify(terrainFieldUrl)))
const stationsUrl = moduleUrl(stationsSource.replace("'../common/terrain.js'", JSON.stringify(terrainUrl)))
const { SCENE, terrainHeight, noise } = await import(terrainUrl)
const { STATION_DEFS, STATION_BY_ID, STATION_ANCHORS, STATION_VIEWS, STATION_LIMITS, OVERVIEW_VIEW, toneOf } = await import(stationsUrl)
const { RESERVOIR, TAILWATER_DEFAULTS, tailwaterTarget, gateDischarge, overflowDischarge, totalDischarge, volumeWan, buildStationReadings } = await import(
  moduleUrl(simulationSource.replace("'./stations.js'", JSON.stringify(stationsUrl))),
)
for (const [filename, source] of [['dam.js', damSource], ['instruments.js', instrumentsSource]]) {
  new Script(source.replace(/^import .*$/gm, '').replace(/^export /gm, ''), { filename })
}

assert.equal(gateDischarge(168, 100), 0)
assert.equal(gateDischarge(182, 100), 0)
assert.equal(gateDischarge(187, 0), 0)
assert.equal(overflowDischarge(185.6), 0)
assert(gateDischarge(187, 65) > gateDischarge(187, 25))
assert(volumeWan(168.1) > volumeWan(168))
for (let h = 168; h < 190; h += 0.1) assert(volumeWan(h + 0.1) > volumeWan(h))
const stations = buildStationReadings({ level: 187, rain: 8.6, gate: 65, noise: false })
assert.equal(stations.find(s => s.id === 'out').value, totalDischarge(187, 65))
assert.equal(stations.find(s => s.id === 'level').value, 187)
assert.equal(stations.find(s => s.id === 'gate').value, 65)
assert.equal(stations.find(s => s.id === 'tailwater').value, TAILWATER_DEFAULTS.level)
for (const tailwater of [TAILWATER_DEFAULTS.level, 167.95, TAILWATER_DEFAULTS.maxLevel]) {
  for (const noise of [false, true]) {
    const reading = buildStationReadings({ level: 187, tailwater, gate: 65, noise }).find(s => s.id === 'tailwater')
    assert.equal(reading.value, tailwater, '尾水读数与动态水面保持一致')
    assert.equal(reading.tone, toneOf('tailwater', tailwater))
  }
}
assert.equal(STATION_BY_ID.tailwater.kind, 'level')
assert.equal(STATION_BY_ID.tailwater.unit, 'm')
assert.match(STATION_BY_ID.tailwater.description, /Q–H/)
assert.equal(toneOf('tailwater', STATION_LIMITS.tailwater.warn), 'warn')
assert.equal(toneOf('tailwater', STATION_LIMITS.tailwater.danger), 'danger')
assert(TAILWATER_DEFAULTS.level < STATION_LIMITS.tailwater.warn && STATION_LIMITS.tailwater.warn < STATION_LIMITS.tailwater.danger)
assert(STATION_LIMITS.tailwater.danger < TAILWATER_DEFAULTS.maxLevel)

const expectedIds = ['level', 'rain', 'gate', 'seep', 'seepage', 'disp', 'dispRight', 'dispBench', 'tailwater', 'out']
assert.equal(stations.length, 10)
assert.equal(new Set(STATION_DEFS.map(s => s.id)).size, expectedIds.length)
assert.deepEqual(STATION_DEFS.map(s => s.id).sort(), expectedIds.toSorted())
for (const def of STATION_DEFS) {
  assert.doesNotMatch(def.description, /模拟|示意|非实测/)
  assert.doesNotMatch(def.location, /示意|非设计/)
  assert(['primary', 'secondary'].includes(def.displayTier))
  const anchor = STATION_ANCHORS[def.id]
  for (const key of ['x', 'y', 'z']) assert(Number.isFinite(anchor[key]), `${def.id}.${key}`)
  assert.equal(anchor.labelOffset.length, 3)
  assert(anchor.labelOffset.every(Number.isFinite))
  const view = STATION_VIEWS[def.id]
  assert(view.pos.every(Number.isFinite) && view.target.every(Number.isFinite))
  const reading = stations.find(s => s.id === def.id)
  assert(Number.isFinite(reading.value) && reading.value >= 0, def.id)
  assert.equal(reading.simulated, true)
  assert.match(reading.source, /本地情景/)
  assert.equal(reading.text, reading.value.toFixed(def.decimals))
}
assert.equal(STATION_BY_ID.seep.unit, 'kPa')
assert.equal(STATION_BY_ID.seepage.unit, 'L/s')
assert.equal(STATION_BY_ID.disp.name, '坝顶位移·左')
for (const id of ['seepage', 'dispRight', 'dispBench']) {
  assert.equal(toneOf(id, STATION_LIMITS[id].warn), 'warn')
  assert.equal(toneOf(id, STATION_LIMITS[id].danger), 'danger')
  const low = buildStationReadings({ level: 168, rain: 0, gate: 0, noise: false }).find(s => s.id === id)
  assert(stations.find(s => s.id === id).value > low.value, `${id} 的水头模拟响应`)
}
assert.notEqual(stations.find(s => s.id === 'disp').value, stations.find(s => s.id === 'dispRight').value)
for (const level of [168, 183.5, 188, 190]) {
  for (const reading of buildStationReadings({ level, rain: 0, gate: 0 })) assert(Number.isFinite(reading.value) && reading.value >= 0)
}
const stationRain = buildStationReadings({ level: 184.2, rain: 90, stationRain: 2.7, weatherRain: 200, gate: 0, noise: false })
assert.equal(stationRain.find(s => s.id === 'rain').value, 2.7)
assert.equal(buildStationReadings({ level: 184.2, weatherRain: 200, gate: 0, noise: false }).find(s => s.id === 'rain').value, 0)

const { crestY, zStart, zCrestEnd, zToe, halfLength, spillHalfWidth } = SCENE.dam
const faceZ = y => zToe - (zToe - zCrestEnd) * (y + 8) / (crestY + 8)
assert.equal(STATION_ANCHORS.disp.x, -halfLength / 2)
assert.equal(STATION_ANCHORS.dispRight.x, halfLength / 2)
assert.equal(STATION_ANCHORS.dispBench.x, (-halfLength - spillHalfWidth) / 2)
const benchY = Number(damSource.match(/const benchY = ([\d.]+)/)[1])
const benchZ = faceZ(benchY) + 1.6
assert.equal(benchY, 16)
assert(Math.abs(STATION_ANCHORS.dispBench.z - benchZ) < 1.8)
assert(Math.abs(STATION_ANCHORS.dispBench.y - 1.05 - benchY) < 1e-9)
assert.match(damSource, /for \(const \[x0, x1\] of wings\) \{\s*box\('mid-height-bench'/)
const seep = STATION_ANCHORS.seep
assert(seep.y > -8 && seep.y < crestY)
assert(seep.z > zStart && seep.z < faceZ(seep.y), '渗压实体在坝体内')
assert(Math.abs(seep.x) > spillHalfWidth && Math.abs(seep.x) < halfLength)
assert.match(instrumentsSource, /sectionIndicator\.computeLineDistances\(\)/)
assert.match(instrumentsSource, /description: '坝内埋设点及引线的剖面/)
assert.match(instrumentsSource, /byId\.seep, \{ internalSensor, surfaceLocator, sectionIndicator \}/)

const rain = STATION_ANCHORS.rain
assert.equal(rain.y, terrainHeight(rain.x, rain.z) + 1.5)
for (let dx = -6; dx <= 6; dx += 2) {
  for (let dz = -6; dz <= 6; dz += 2) {
    assert(terrainHeight(rain.x + dx, rain.z + dz) > SCENE.elevationToY(190) + 2, '雨量场必须高于演示最高水位')
  }
}
// 与 landscape 的确定性树木筛选保持一致，只检查雨量场内实际生成的树木距离。
let randomState = 97431
const random = () => { randomState = (Math.imul(randomState, 1664525) + 1013904223) >>> 0; return randomState / 4294967296 }
for (let i = 0; i < 7200; i++) {
  const x = (random() - 0.5) * 1550, z = -1150 + random() * 1730, y = terrainHeight(x, z)
  const slope = Math.hypot(terrainHeight(x + 2, z) - terrainHeight(x - 2, z), terrainHeight(x, z + 2) - terrainHeight(x, z - 2)) / 4
  if (y < 38 || y > 175 || slope > 1.05 || Math.abs(z - 76) < 40 || noise(x * 0.018, z * 0.018) < 0.35) continue
  if (z > 110 && Math.abs(x) < 80) continue
  random(); random()
  assert(Math.hypot(x - rain.x, z - rain.z) > 12, '雨量观测空地无生成树木')
}
const seepage = STATION_ANCHORS.seepage
const platformTop = Number(instrumentsSource.match(/const platformTop = ([\d.]+)/)[1])
assert(seepage.z > zToe && seepage.x > spillHalfWidth + 4 + 3.6, '量水堰在坝后且避开尾水池')
assert(seepage.y > platformTop && platformTop > SCENE.water.riverY + 2)
for (const dx of [-3.6, 0, 3.6]) for (const dz of [-5.5, 1, 7.5]) {
  assert(terrainHeight(seepage.x + dx, seepage.z + dz) < platformTop - 0.45, '量水堰平台不能埋进地形')
}
assert.match(instrumentsSource, /seepage-v-notch-measuring-weir/)
assert.match(instrumentsSource, /weirShape\.lineTo\(0, -0\.72\)/)
assert.match(damSource, /const instruments = createInstruments\(\)/)
const damReturn = damSource.match(/return \{([^}\n]*\bgauge\b[^}\n]*)\}/)?.[1]
assert(damReturn, '坝体须返回上游水尺引用')
for (const field of ['gauge', 'gaugeWarning', 'instruments', 'tailwaterGauge']) {
  assert(damReturn.split(',').map(name => name.trim()).includes(field), `坝体保留 ${field} 返回引用`)
}

const numeric = name => {
  const match = damSource.match(new RegExp(`const ${name} = ([\\d.]+)`))
  assert(match, `${name} 常量`)
  return Number(match[1])
}
const gaugeMin = numeric('minElevation'), gaugeMax = numeric('maxElevation'), gaugeWidth = numeric('gaugeWidth')
assert.equal(gaugeMin, RESERVOIR.deadLevel)
assert.equal(gaugeMin, 168)
assert.equal(gaugeMax, 190)
assert(gaugeWidth >= 4.5 && gaugeWidth <= 5)
assert(Number(damSource.match(/gaugeCanvas\.width = (\d+)/)[1]) >= 512)
assert(Number(damSource.match(/gaugeCanvas\.height = (\d+)/)[1]) >= 4096)
assert.match(damSource, /const gaugeBottom = SCENE\.elevationToY\(minElevation\)/)
assert.match(damSource, /const gaugeTop = SCENE\.elevationToY\(maxElevation\)/)
assert.match(damSource, /\(gaugeTop - SCENE\.elevationToY\(elevation\)\) \/ gaugeHeight \* gaugeCanvas\.height/)
assert.match(damSource, /new THREE\.PlaneGeometry\(gaugeWidth, gaugeHeight\)/)
assert.match(damSource, /gauge\.position\.set\(-58, \(gaugeBottom \+ gaugeTop\) \/ 2, zStart - 0\.2\)/)
assert.match(damSource, /gauge\.rotation\.y = Math\.PI/)
assert.match(damSource, /gauge\.name = 'elevation-gauge-168-190m'/)
assert.match(damSource, /elevationToY: SCENE\.elevationToY, yToElevation: SCENE\.yToElevation/)
assert.match(damSource, /gauge-extension-bracket/)
assert.match(damSource, /超坝顶危险量程/)
assert(SCENE.elevationToY(gaugeMax) > crestY)
for (let elevation = gaugeMin; elevation <= gaugeMax; elevation += 0.2) {
  assert(Math.abs(SCENE.yToElevation(SCENE.elevationToY(elevation)) - elevation) < 1e-9)
}
assert(STATION_VIEWS.level.pos[2] < zStart, '读尺机位在上游')
assert.equal(STATION_VIEWS.level.target[0], STATION_ANCHORS.level.x)
assert(Math.abs(STATION_VIEWS.level.target[2] - (zStart - 0.2)) < 1e-9)
// World 确认的池末端侧壁尺位；保留原地形，尺面朝 +X，范围 166–168.5 m。
const tailwater = STATION_ANCHORS.tailwater
assert.equal(tailwater.x, -28.62)
assert.equal(tailwater.z, 125)
assert.equal(tailwater.y, SCENE.water.riverY + 0.4)
assert.equal(SCENE.yToElevation(SCENE.water.riverY), TAILWATER_DEFAULTS.level)
assert.equal(SCENE.elevationToY(TAILWATER_DEFAULTS.maxLevel), 0.5)
assert(Math.abs(SCENE.elevationToY(166) - (-3.2)) < 1e-9)
assert(Math.abs(SCENE.elevationToY(168.5) - 0.8) < 1e-9)
assert(Math.abs(0.8 - SCENE.elevationToY(TAILWATER_DEFAULTS.maxLevel) - 0.3) < 1e-9, '动态尾水低于池墙顶留余量')
// 宽 4.8 沿 Z，整个尺面附近均处于 z<138、|x|<34 的低河床区。
for (const dx of [-0.5, 0, 0.5]) for (const dz of [-2.4, 0, 2.4]) {
  assert(terrainHeight(tailwater.x + dx, tailwater.z + dz) <= -4, '尾水尺不能埋入原地形')
}
assert.deepEqual(STATION_VIEWS.tailwater.pos, [-17, 4.4, 137])
assert.deepEqual(STATION_VIEWS.tailwater.target, [tailwater.x, SCENE.water.riverY, tailwater.z])
assert(STATION_VIEWS.tailwater.pos[0] > tailwater.x, '从 +X 侧正读尾水尺')
assert.equal(tailwaterTarget(0), TAILWATER_DEFAULTS.level)
assert.equal(tailwaterTarget(TAILWATER_DEFAULTS.referenceDischarge), TAILWATER_DEFAULTS.maxLevel)
assert(STATION_DEFS.every(def => Object.hasOwn(STATION_ANCHORS, def.id) && Object.hasOwn(STATION_VIEWS, def.id)))

assert.deepEqual(OVERVIEW_VIEW, { pos: [350, 245, 445], target: [-48, 22, -145] })
console.log('通过：水量与库容边界、10 个模拟测站、渗压/渗流量分离、3 处位移桩、雨量场防淹/开阔、坝内渗压锚点、坝后量水堰、马道避槽、168–190m 水尺映射/尺寸/上游机位及返回引用、尾水读数/阈值/池末端尺位/原地形净空/近景水面目标/墙顶余量。')
