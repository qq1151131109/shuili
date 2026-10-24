import { advanceTailwater, advanceWaterBalance, RESERVOIR, SCENARIO_DEFAULTS, TAILWATER_DEFAULTS, totalDischarge } from '../data/simulation.js'

// 本地简化演示，非实测、非调度；雨强 mm/h、累计雨量 mm、流量 m³/s。
// 不读取天气服务。1 实际秒 = 300 情景秒，纯模型不创建 timer。
const SOURCE = '本地简化水文演示（非实测、非调度依据）'
const RATE = 300
const TICK = 1 / 60 // 5 情景秒；固定网格，部分步重算保证分帧/大 dt 一致。
const DURATIONS = { rain: 30, release: 40, full: 75 }
const clamp = (value, low, high) => Math.min(high, Math.max(low, value))
const mix = (a, b, t) => a + (b - a) * clamp(t, 0, 1)
const clone = (state) => ({ ...state, segmentStart: state.segmentStart && { ...state.segmentStart }, _anchor: state._anchor && { ...state._anchor } })
const physical = (s) => Object.fromEntries(['level', 'tailwater', 'gate', 'inflow', 'rain', 'accumulatedRain', 'elapsed', 'realElapsed', 'peakLevel', 'peakTailwater', '_lagRain'].map((key) => [key, s[key]]))

/** 创建/恢复起点；elapsed 是累计情景秒，realElapsed 是累计播放实际秒。
 * startLevel/startTailwater 为本段起点；peakLevel/peakTailwater 为自创建以来全程峰值。
 * 无 tailwater 入参时恢复基准尾水；尾水 Q–H/延迟未校准、非实测。
 */
export function createHydroState({ level = SCENARIO_DEFAULTS.levelTarget, tailwater = TAILWATER_DEFAULTS.level, gate = 0, inflow = SCENARIO_DEFAULTS.inflow, rain = 0, accumulatedRain = 0, elapsed = 0 } = {}) {
  if (![level, tailwater, gate, inflow, rain, accumulatedRain, elapsed].every(Number.isFinite) || Math.min(inflow, rain, accumulatedRain, elapsed) < 0) {
    throw new RangeError('水文状态须为有限数，流量、雨量和时间不得为负')
  }
  const boundedLevel = clamp(level, RESERVOIR.deadLevel, 190)
  const boundedTailwater = clamp(tailwater, TAILWATER_DEFAULTS.level, TAILWATER_DEFAULTS.maxLevel)
  return {
    level: boundedLevel, tailwater: boundedTailwater, gate: clamp(gate, 0, 100), inflow, rain, accumulatedRain, elapsed,
    mode: null, phase: 'idle', phaseLabel: '待开始', playing: false, completed: false, progress: 0,
    startLevel: boundedLevel, peakLevel: boundedLevel, startTailwater: boundedTailwater, peakTailwater: boundedTailwater,
    realElapsed: elapsed / RATE, rate: RATE,
    notice: SOURCE, source: SOURCE, segmentStart: null, _lagRain: 0, _ticks: 0, _anchor: null,
  }
}

function finish(s, phase = 'completed', notice = '本段演示完成；可从当前状态继续或恢复起点。') {
  Object.assign(s, { phase, phaseLabel: phase === 'completed' ? '完成' : '边界停止', playing: false, completed: true, progress: 1, notice: `${notice} ${SOURCE}` })
}

/** 从当前状态续接；重复点击正在播放的同一模式不重置计时/累计/峰值。 */
export function startHydroDemo(state, mode) {
  if (!Object.hasOwn(DURATIONS, mode)) throw new RangeError('未知水文演示模式')
  const s = clone(state)
  if (s.mode === mode && !s.completed) return s
  Object.assign(s, { mode, playing: true, completed: false, progress: 0, startLevel: s.level, startTailwater: s.tailwater, notice: SOURCE, _ticks: 0 })
  s.segmentStart = physical(s)
  s._anchor = physical(s)
  describe(s, 0)
  if (mode === 'release' && s.level <= RESERVOIR.gateSill) {
    finish(s, 'boundary', '当前水位不高于 182 m 闸底，无可用闸孔水头，无法通过开闸退水；请先演示降雨来水。')
  } else if (mode !== 'release' && s.level >= 190) {
    finish(s, 'boundary', '已达 190 m 演示上界，停止增雨推演；可切换开闸退水。')
  }
  return s
}

function forcing(s, t) {
  const start = s.segmentStart
  const releaseAt = s.mode === 'release' ? 0 : s.mode === 'full' ? 45 : Infinity
  if (t >= releaseAt) {
    // 来水退至 80；雨强和闸门从开闸瞬间连续变化。
    const opening = t - releaseAt
    const initialRain = s.mode === 'release' ? start.rain : 0
    const initialGate = s.mode === 'release' ? start.gate : 0
    return { rain: mix(initialRain, 0, opening / 5), gate: mix(initialGate, 95, opening / 12), target: 80 }
  }
  const endRain = s.mode === 'rain' ? 30 : 45
  const fadeAt = s.mode === 'rain' ? 24 : 25
  const rain = t < 8 ? mix(start.rain, 80, t / 8) : mix(80, 0, (t - fadeAt) / (endRain - fadeAt))
  return { rain, gate: mix(start.gate, 0, t / 8), target: null }
}

function describe(s, t) {
  const releasing = s.mode === 'release' || (s.mode === 'full' && t >= 45)
  if (releasing) {
    const falling = totalDischarge(s.level, s.gate) > s.inflow
    s.phase = falling ? 'recession' : 'opening'
    s.phaseLabel = falling ? '退水：下泄大于入库' : '开闸：等待下泄超过入库'
    s.notice = s.level <= RESERVOIR.gateSill
      ? `低于闸底，闸孔无可用水头，不能继续退水。${SOURCE}`
      : `${falling ? '净出库，水位正在下降。' : '闸门渐开、来水回落，水位仍可能上涨。'}${SOURCE}`
  } else {
    s.phase = t < 8 ? 'rain' : t < 25 ? 'inflow' : 'warning'
    s.phaseLabel = t < 8 ? '降雨增强' : t < 25 ? '延迟来水' : s.level >= RESERVOIR.floodLimit ? '水位预警' : '水位监视'
    s.notice = `${s.level >= RESERVOIR.floodLimit ? '达到 185 m 演示汛限，关注水位。' : '降雨经汇流延迟影响入库。'}${SOURCE}`
  }
}

function integrate(s, t, dt) {
  const mid = forcing(s, t + dt / 2)
  // 两级汇流响应：先蓄雨（20 情景分钟），再响应入库（10 情景分钟）。
  const lagMid = s._lagRain + (mid.rain - s._lagRain) * dt / 8
  const target = mid.target ?? (40 + 0.9 * lagMid)
  const inflowMid = s.inflow + (target - s.inflow) * dt / 4
  const balance = advanceWaterBalance({ level: s.level, gate: mid.gate, inflow: inflowMid }, dt * s.rate)
  // 同一固定小步的平均库水位与中点闸门估算下泄；仅驱动下游，不反算上游水量。
  const discharge = totalDischarge((s.level + balance.level) / 2, mid.gate)
  s.tailwater = advanceTailwater(s.tailwater, discharge, dt * s.rate)
  s.peakTailwater = Math.max(s.peakTailwater, s.tailwater)
  s._lagRain += (mid.rain - lagMid) * dt / 4
  s.inflow += (target - inflowMid) * dt / 2
  s.accumulatedRain += mid.rain * dt * s.rate / 3600
  s.level = balance.level
  const end = forcing(s, t + dt)
  s.rain = end.rain
  s.gate = end.gate
  s.elapsed += dt * s.rate
  s.realElapsed += dt
  s.peakLevel = Math.max(s.peakLevel, s.level)
  s.progress = clamp((t + dt) / DURATIONS[s.mode], 0, 1)
  describe(s, t + dt)
  if (balance.bounded === 'high') finish(s, 'boundary', '达到 190 m 演示上界，已自动停止；上界截断不代表真实漫坝计算。')
  if (balance.bounded === 'low') finish(s, 'boundary', '达到 168 m 演示下界，已自动停止。')
  if (s.playing && s.phase === 'recession' && s.level <= RESERVOIR.gateSill) finish(s, 'boundary', '已退至闸底，无可用闸孔水头，结束退水演示。')
}

/** 仅推进 playing 时间；支持跨阶段大 dt。暂停由调用方将 playing 置 false。 */
export function stepHydroDemo(state, realSeconds) {
  if (!Number.isFinite(realSeconds) || realSeconds < 0) throw new RangeError('实际秒数须为非负有限数')
  const s = clone(state)
  if (!s.playing || s.completed || realSeconds === 0 || !s.segmentStart) return s
  const duration = DURATIONS[s.mode]
  const requested = s.realElapsed - s.segmentStart.realElapsed + realSeconds
  const target = requested >= duration - 1e-7 ? duration : Math.min(duration, requested)
  // 上次输出可能在小步中间：从最近完整小步重算，避免帧长改变数值轨迹。
  Object.assign(s, s._anchor)
  let t = s._ticks * TICK
  while (s.playing && t < target - 1e-10) {
    const next = Math.min((s._ticks + 1) * TICK, target)
    integrate(s, t, next - t)
    t = next
    if (Math.abs(t - (s._ticks + 1) * TICK) < 1e-10) {
      s._ticks += 1
      s._anchor = physical(s)
    }
  }
  if (s.playing && target >= duration - 1e-10) {
    s.realElapsed = s.segmentStart.realElapsed + duration
    s.elapsed = s.segmentStart.elapsed + duration * s.rate
    finish(s)
  }
  return s
}
