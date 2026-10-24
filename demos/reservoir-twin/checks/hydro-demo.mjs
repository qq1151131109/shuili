// node checks/hydro-demo.mjs；仅 Node 数值检查，不启动应用或请求天气。
import assert from 'node:assert/strict'
import { readFile } from 'node:fs/promises'

const url = (source) => `data:text/javascript;base64,${Buffer.from(source).toString('base64')}`
const [terrain, stations, simulation, hydro] = await Promise.all([
  '../common/terrain.js', '../data/stations.js', '../data/simulation.js', '../common/hydroDemo.js',
].map((path) => readFile(new URL(path, import.meta.url), 'utf8')))
const terrainUrl = url(terrain.replace("import * as THREE from 'three'", 'const THREE = { MathUtils: { clamp: (v, a, b) => Math.min(b, Math.max(a, v)), lerp: (a, b, t) => a + (b - a) * t } }'))
const stationsUrl = url(stations.replace("'../common/terrain.js'", JSON.stringify(terrainUrl)))
const simulationUrl = url(simulation.replace("'./stations.js'", JSON.stringify(stationsUrl)))
const { volumeWan, totalDischarge, advanceWaterBalance } = await import(simulationUrl)
const { createHydroState, startHydroDemo, stepHydroDemo } = await import(url(hydro.replace("'../data/simulation.js'", JSON.stringify(simulationUrl))))
const close = (a, b, tolerance = 1e-8) => assert(Math.abs(a - b) <= tolerance, `${a} ≠ ${b}`)
const frozen = (s) => { if (s.segmentStart) Object.freeze(s.segmentStart); if (s._anchor) Object.freeze(s._anchor); return Object.freeze(s) }
const initial = () => createHydroState({ level: 184.2, gate: 0, inflow: 320, rain: 0 })
const run = (mode, origin = initial(), dt = 0.25) => {
  let s = startHydroDemo(origin, mode)
  let maximum = s.level, minimum = s.level, netFalling = 0
  for (let count = 0; s.playing; count += 1) {
    assert(count < 10000, '必须自动结束')
    const before = s
    s = stepHydroDemo(frozen(s), dt)
    assert(s.level >= 168 && s.level <= 190)
    assert(s.progress >= before.progress && s.progress <= 1)
    assert(s.accumulatedRain >= before.accumulatedRain)
    assert(s.gate >= 0 && s.gate <= 100)
    assert(s.rain >= 0 && s.inflow >= 0)
    close(s.elapsed - origin.elapsed, (s.realElapsed - origin.realElapsed) * 300)
    if (s.phase === 'recession') { assert(totalDischarge(s.level, s.gate) > s.inflow); netFalling += 1 }
    maximum = Math.max(maximum, s.level); minimum = Math.min(minimum, s.level)
  }
  return { state: s, maximum, minimum, netFalling }
}

assert.match(initial().source, /简化.*非实测.*非调度/)
assert.equal(initial().rate, 300)
assert.equal(initial().playing, false)
const pristine = frozen(initial())
assert.deepEqual(stepHydroDemo(pristine, 100), pristine)
const started = startHydroDemo(pristine, 'rain')
assert.notStrictEqual(started, pristine)
for (const key of ['level', 'gate', 'inflow', 'rain', 'accumulatedRain', 'elapsed', 'realElapsed']) assert.equal(started[key], pristine[key])
assert.notStrictEqual(started.segmentStart, pristine)
assert.deepEqual(startHydroDemo(frozen(started), 'rain'), started)
const halfway = stepHydroDemo(started, 13.37)
const paused = { ...halfway, playing: false }
assert.deepEqual(stepHydroDemo(frozen(paused), 500), paused, '暂停不积时间/雨量')
assert.deepEqual(startHydroDemo(paused, 'rain'), paused, '重复按钮不偷换进度')
const resumed = stepHydroDemo({ ...paused, playing: true }, 1)
close(resumed.realElapsed, halfway.realElapsed + 1)
for (const mode of ['rain', 'release', 'full']) {
  const changed = startHydroDemo(halfway, mode)
  for (const key of ['level', 'rain', 'gate', 'inflow', 'elapsed', 'accumulatedRain', 'peakLevel']) assert.equal(changed[key], halfway[key], `${mode} 切换保留 ${key}`)
}

// 固定入库、关闭闸门：库容差严格等于入库体积，不插值水位。
const balance = advanceWaterBalance({ level: 180, gate: 0, inflow: 100 }, 300)
close((volumeWan(balance.level) - volumeWan(180)) * 10000, 30000, 1e-6)
assert.equal(balance.bounded, null)
assert.deepEqual(advanceWaterBalance({ level: 168, gate: 100, inflow: 0 }, 100), { level: 168, bounded: 'low' })
assert.equal(advanceWaterBalance({ level: 190, gate: 0, inflow: 2000 }, 100).bounded, 'high')
assert.throws(() => stepHydroDemo(started, NaN), RangeError)
assert.throws(() => startHydroDemo(initial(), 'unknown'), RangeError)
assert.throws(() => createHydroState({ rain: -1 }), RangeError)

const stats = {}
for (const mode of ['rain', 'release', 'full']) {
  const result = run(mode)
  const s = result.state
  stats[mode] = { start: 184.2, end: s.level, peak: s.peakLevel, seconds: s.realElapsed, rainMm: s.accumulatedRain, inflow: s.inflow, gate: s.gate }
  assert.equal(s.completed, true)
  assert.equal(s.playing, false)
  assert.equal(s.progress, 1)
  assert.equal(s.rain, 0)
  assert.deepEqual(stepHydroDemo(s, 500), s, '完成后不再累计')
  const oneStep = stepHydroDemo(startHydroDemo(initial(), mode), 1000)
  const irregular = run(mode, initial(), 0.137).state
  for (const key of ['level', 'inflow', 'rain', 'gate', 'accumulatedRain', 'elapsed', 'realElapsed', 'peakLevel']) {
    close(s[key], oneStep[key]); close(s[key], irregular[key])
  }
  if (mode === 'release') { assert(s.level < s.startLevel); assert(s.gate >= 80); close(s.inflow, 80, 0.02); assert(result.netFalling > 0) }
  if (mode === 'rain') { assert(s.level > s.startLevel + 0.5); close(s.realElapsed, 30) }
  if (mode === 'full') {
    close(s.realElapsed, 75)
    assert(s.peakLevel >= 185.1 && s.peakLevel <= 185.8)
    assert(s.level < s.peakLevel - 0.1)
    assert(result.netFalling > 0)
  }
}

// 所有阶段均可由一把大 dt 穿越；45 秒前不提前开闸。
const full = startHydroDemo(initial(), 'full')
for (const [seconds, phase] of [[4, 'rain'], [15, 'inflow'], [35, 'warning'], [45, 'opening'], [65, 'recession'], [75, 'completed']]) {
  const s = stepHydroDemo(full, seconds)
  assert.equal(s.phase, phase)
  if (seconds <= 45) assert.equal(s.gate, 0)
}
const lagged = startHydroDemo(createHydroState({ inflow: 40, rain: 0, weatherRain: 200 }), 'rain')
assert.equal(lagged.rain, 0, '天气接口值不能替代水文雨强')
const earlyRain = stepHydroDemo(lagged, 1)
const laterRain = stepHydroDemo(lagged, 8)
assert(earlyRain.rain > 0 && earlyRain.inflow < 41, '雨强先变化，入库经汇流延迟响应')
assert(laterRain.inflow > earlyRain.inflow + 10)
close(earlyRain.accumulatedRain, 5 / 12, 1e-9, '雨强按情景小时积分')
const wet = startHydroDemo(createHydroState({ level: 184.2, rain: 24, accumulatedRain: 91, elapsed: 900, inflow: 500 }), 'release')
assert.equal(wet.rain, 24)
const wetEnd = stepHydroDemo(wet, 40)
assert(wetEnd.accumulatedRain > 91)
assert.equal(wetEnd.rain, 0)
close(wetEnd.elapsed, 12900)
for (const level of [168, 190]) for (const mode of ['rain', 'release', 'full']) {
  const s = run(mode, createHydroState({ level, inflow: 320 })).state
  assert(s.completed && !s.playing)
  assert(s.level >= 168 && s.level <= 190)
  if ((level === 168 && mode === 'release') || (level === 190 && mode !== 'release')) assert.match(s.notice, /闸底|上界/)
  if (level === 190 && mode === 'release') assert(s.level < 190, '高位应能退水')
}
const upper = run('rain', createHydroState({ level: 189.99, inflow: 5000 })).state
assert.equal(upper.level, 190)
assert.match(upper.notice, /上界/)
// 部分小步暂停不得回读 anchor 提前改变阶段；恢复仍与连续推进一致。
const beforeOpening = stepHydroDemo(full, 44.999)
const pausedOpening = { ...beforeOpening, playing: false }
assert.deepEqual(stepHydroDemo(frozen(pausedOpening), 100), pausedOpening)
assert.equal(pausedOpening.phase, 'warning')
const afterOpening = stepHydroDemo({ ...pausedOpening, playing: true }, 0.009)
const continuousOpening = stepHydroDemo(full, 45.008)
assert.equal(afterOpening.phase, continuousOpening.phase)
for (const key of ['level', 'gate', 'inflow', 'accumulatedRain', 'elapsed']) close(afterOpening[key], continuousOpening[key])
const partialBoundary = stepHydroDemo(startHydroDemo(createHydroState({ level: 189.9999, inflow: 1e6 }), 'rain'), 0.001)
assert.equal(partialBoundary.phase, 'boundary')
assert(partialBoundary.realElapsed < 1 / 60 && !partialBoundary.playing)
assert.deepEqual(stepHydroDemo(frozen(partialBoundary), 100), partialBoundary, '部分步边界停机不得重算 anchor')
const receded = run('release').state
assert(receded.peakLevel > receded.level)
const fullAfterRelease = startHydroDemo(receded, 'full')
assert.equal(fullAfterRelease.peakLevel, receded.peakLevel, '完整演示保留跨段总体峰值')
assert.equal(fullAfterRelease.startLevel, receded.level, '本段起点使用当前水位')
assert.equal(fullAfterRelease.segmentStart.peakLevel, receded.peakLevel)
const continued = startHydroDemo(run('rain').state, 'full')
assert(continued.accumulatedRain > 0)
assert(continued.startLevel > 184.2)
assert.equal(continued.realElapsed, 30)
const next = stepHydroDemo(continued, 75)
close(next.realElapsed, 105)
close(next.elapsed, 31500)
assert.equal(next.completed, true)

console.table(stats)
console.log('通过：纯函数/输入不变、累计雨量与雨强分离、暂停/恢复、重复/切换续接、库容水量守恒、固定小步与大 dt 一致、跨阶段、45s 开闸/75s 完成、168–190m 边界与自动停机。')
