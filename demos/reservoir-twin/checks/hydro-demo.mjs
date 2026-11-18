// node checks/hydro-demo.mjs；仅 Node 数值检查，不启动应用或请求天气。
import assert from 'node:assert/strict'
import { readFile } from 'node:fs/promises'

const url = (source) => `data:text/javascript;base64,${Buffer.from(source).toString('base64')}`
const [terrain, terrainField, stations, simulation, hydro] = await Promise.all([
  '../common/terrain.js', '../common/terrainField.js', '../data/stations.js', '../data/simulation.js', '../common/hydroDemo.js',
].map((path) => readFile(new URL(path, import.meta.url), 'utf8')))
const terrainFieldUrl = url(terrainField)
const terrainUrl = url(terrain
  .replace("import * as THREE from 'three'", 'const THREE = { MathUtils: { clamp: (v, a, b) => Math.min(b, Math.max(a, v)), lerp: (a, b, t) => a + (b - a) * t } }')
  .replace("'./terrainField.js'", JSON.stringify(terrainFieldUrl)))
const stationsUrl = url(stations.replace("'../common/terrain.js'", JSON.stringify(terrainUrl)))
const simulationUrl = url(simulation.replace("'./stations.js'", JSON.stringify(stationsUrl)))
const { volumeWan, totalDischarge, advanceWaterBalance, TAILWATER_DEFAULTS, tailwaterTarget, advanceTailwater } = await import(simulationUrl)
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
    assert(s.tailwater >= TAILWATER_DEFAULTS.level && s.tailwater <= TAILWATER_DEFAULTS.maxLevel)
    assert(s.peakTailwater >= s.tailwater && s.peakTailwater >= before.peakTailwater)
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

assert.match(initial().source, /本地水文情景/)
assert.equal(initial().rate, 300)
assert.equal(initial().playing, false)
const pristine = frozen(initial())
assert.deepEqual(stepHydroDemo(pristine, 100), pristine)
const started = startHydroDemo(pristine, 'rain')
assert.notStrictEqual(started, pristine)
for (const key of ['level', 'tailwater', 'peakTailwater', 'gate', 'inflow', 'rain', 'accumulatedRain', 'elapsed', 'realElapsed']) assert.equal(started[key], pristine[key])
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
  for (const key of ['level', 'tailwater', 'rain', 'gate', 'inflow', 'elapsed', 'accumulatedRain', 'peakLevel', 'peakTailwater']) assert.equal(changed[key], halfway[key], `${mode} 切换保留 ${key}`)
  assert.equal(changed.startTailwater, changed.tailwater)
  assert.equal(changed.segmentStart.tailwater, changed.tailwater)
  assert.equal(changed._anchor.peakTailwater, changed.peakTailwater)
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

// 尾水纯函数：未校准 Q–H 单调封顶，指数延迟按情景秒计时，恒流拆步严格一致。
const { level: tailBase, maxLevel: tailMax, responseSeconds } = TAILWATER_DEFAULTS
assert.equal(tailBase, 167.3125)
assert.equal(tailMax, 168.3125)
assert.equal(responseSeconds / initial().rate, 6)
assert.equal(tailwaterTarget(0), tailBase)
assert.equal(tailwaterTarget(400), tailMax)
assert.equal(tailwaterTarget(1e6), tailMax)
assert(tailwaterTarget(100) < tailwaterTarget(200))
close(advanceTailwater(tailBase, 400, responseSeconds), tailBase + (tailMax - tailBase) * (1 - Math.exp(-1)))
assert.equal(advanceTailwater(tailBase, 400, 0), tailBase)
const tailAfterSecond = advanceTailwater(tailBase, 400, 300)
assert(tailAfterSecond > tailBase && tailAfterSecond < tailwaterTarget(400))
close(advanceTailwater(tailAfterSecond, 400, 1500), advanceTailwater(tailBase, 400, 1800))
assert(advanceTailwater(tailMax, 0, 300) < tailMax)
assert.equal(advanceTailwater(100, 0, 0), tailBase)
assert.equal(advanceTailwater(200, 0, 0), tailMax)
for (const args of [[NaN, 0, 1], [tailBase, NaN, 1], [tailBase, -1, 1], [tailBase, 0, -1], [tailBase, 0, Infinity]]) {
  assert.throws(() => advanceTailwater(...args), RangeError)
}
assert.throws(() => createHydroState({ tailwater: NaN }), RangeError)
const customTail = createHydroState({ tailwater: 167.9 })
for (const key of ['tailwater', 'startTailwater', 'peakTailwater']) assert.equal(customTail[key], 167.9)
assert.equal(createHydroState({ tailwater: 200 }).tailwater, tailMax)
assert.equal(createHydroState({ tailwater: 100 }).tailwater, tailBase)
for (const key of ['tailwater', 'startTailwater', 'peakTailwater']) assert.equal(initial()[key], tailBase, '恢复起点回到基准尾水')

// 默认上游回归值来自接入尾水前，尾水响应不改变原三段数值。
const upstreamBaseline = {
  rain: [185.17356395862487, 185.17356395862487, 30, 153.33333333333158, 91.52047080595645, 0],
  release: [183.3575041966125, 184.39627252227947, 40, 0, 80.00000049479212, 95],
  full: [184.55299798556734, 185.60392202468944, 75, 206.66666666666512, 79.9999943093484, 95],
}
const stats = {}
for (const mode of ['rain', 'release', 'full']) {
  const result = run(mode)
  const s = result.state
  stats[mode] = { start: 184.2, end: s.level, peak: s.peakLevel, tailwater: s.tailwater, peakTailwater: s.peakTailwater, seconds: s.realElapsed, rainMm: s.accumulatedRain, inflow: s.inflow, gate: s.gate }
  const actual = [s.level, s.peakLevel, s.realElapsed, s.accumulatedRain, s.inflow, s.gate]
  const expected = upstreamBaseline[mode]
  actual.forEach((value, index) => {
    // 浮点结果随 V8 版本有 1e-13 级差异，用相对容差而不是逐位相等。
    const tolerance = 1e-6 * Math.max(1, Math.abs(expected[index]))
    assert(Math.abs(value - expected[index]) <= tolerance, `${mode} 第 ${index + 1} 项 ${value} ≠ ${expected[index]}`)
  })
  assert.equal(s.completed, true)
  assert.equal(s.playing, false)
  assert.equal(s.progress, 1)
  assert.equal(s.rain, 0)
  assert.deepEqual(stepHydroDemo(s, 500), s, '完成后不再累计')
  const oneStep = stepHydroDemo(startHydroDemo(initial(), mode), 1000)
  const irregular = run(mode, initial(), 0.137).state
  for (const key of ['level', 'tailwater', 'inflow', 'rain', 'gate', 'accumulatedRain', 'elapsed', 'realElapsed', 'peakLevel', 'peakTailwater']) {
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

const release = startHydroDemo(initial(), 'release')
const openingTail = stepHydroDemo(release, 1)
const releasingTail = stepHydroDemo(release, 15)
const laterTail = stepHydroDemo(release, 25)
assert(openingTail.tailwater > tailBase && openingTail.tailwater < tailwaterTarget(totalDischarge(openingTail.level, openingTail.gate)), '开闸尾水滞后下泄目标')
assert(laterTail.level < releasingTail.level && laterTail.tailwater > releasingTail.tailwater, '上游退水、下游延迟抬升')
const closedTail = stepHydroDemo(startHydroDemo(createHydroState({ level: 180, gate: 0, inflow: 0, tailwater: 168 }), 'rain'), 1)
assert(closedTail.tailwater < 168 && closedTail.peakTailwater === 168, '零下泄时尾水回落，全程峰值保留')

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
for (const key of ['level', 'tailwater', 'peakTailwater', 'gate', 'inflow', 'accumulatedRain', 'elapsed']) close(afterOpening[key], continuousOpening[key])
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
assert.equal(fullAfterRelease.startTailwater, receded.tailwater)
assert.equal(fullAfterRelease.tailwater, receded.tailwater, '切段尾水不跳变')
assert.equal(fullAfterRelease.peakTailwater, receded.peakTailwater, '尾水与上游统一保留全程峰值')
assert.equal(fullAfterRelease.segmentStart.peakTailwater, receded.peakTailwater)
assert.equal(fullAfterRelease._anchor.tailwater, receded.tailwater)
assert.equal(initial().tailwater, tailBase, '重新创建状态恢复尾水基准')
const continued = startHydroDemo(run('rain').state, 'full')
assert(continued.accumulatedRain > 0)
assert(continued.startLevel > 184.2)
assert.equal(continued.realElapsed, 30)
const next = stepHydroDemo(continued, 75)
close(next.realElapsed, 105)
close(next.elapsed, 31500)
assert.equal(next.completed, true)

console.table(stats)
console.log('通过：纯函数/输入不变、累计雨量与雨强分离、暂停/恢复、重复/切换续接、库容水量守恒、固定小步与大 dt 一致、跨阶段、45s 开闸/75s 完成、168–190m 边界与自动停机、未校准尾水 Q–H/指数延迟/范围/全程峰值/切段不跳/恢复基准、默认上游数值完全不变。')
