import { STATION_DEFS, STATION_LIMITS, toneOf } from './stations.js'

export const RESERVOIR = {
  name: '青山水库',
  crestElevation: 188.0,
  floodLimit: 185.0,
  normalPool: 183.5,
  deadLevel: 168.0,
  spillwayCrest: 185.6,
  gateSill: 182.0,
}

export const SCENARIO_DEFAULTS = {
  levelTarget: 184.2,
  gate: 0,
  inflow: 320,
}

const clamp = (v, min, max) => Math.min(max, Math.max(min, v))

/** 尾水 Q–H 与响应参数仅用于未校准演示，非实测水位/率定曲线、非调度依据。 */
export const TAILWATER_DEFAULTS = Object.freeze({
  level: 167.3125, // riverY=-1.1；H=Y/1.6+168。
  maxLevel: 168.3125, // Y=0.5，比消力池墙顶 Y=0.8 低 0.3。
  referenceDischarge: 400, // m³/s；达到此流量时目标尾水封顶。
  responseSeconds: 1800, // 情景秒；300 情景秒/实秒下为 6 实秒时常数。
})

/** 未校准的演示目标 Q–H（Q: m³/s，H: m），负流量和非有限数不接受。 */
export function tailwaterTarget(discharge) {
  if (!Number.isFinite(discharge) || discharge < 0) throw new RangeError('尾水流量须为非负有限数')
  const { level, maxLevel, referenceDischarge } = TAILWATER_DEFAULTS
  return level + (maxLevel - level) * Math.pow(Math.min(discharge / referenceDischarge, 1), 2 / 3)
}

/** 纯函数：以一阶指数延迟追随目标尾水；simulationSeconds 为情景秒，非实际秒。 */
export function advanceTailwater(level, discharge, simulationSeconds) {
  if (![level, simulationSeconds].every(Number.isFinite) || simulationSeconds < 0) {
    throw new RangeError('尾水水位和时间须为有限数，时间不得为负')
  }
  const target = tailwaterTarget(discharge)
  const { level: minLevel, maxLevel, responseSeconds } = TAILWATER_DEFAULTS
  const current = clamp(level, minLevel, maxLevel)
  return clamp(current + (target - current) * -Math.expm1(-simulationSeconds / responseSeconds), minLevel, maxLevel)
}

/** 库容（万 m³），演示用曲线，非实测库容表 */
export function volumeWan(level) {
  return 80 + 5.7 * Math.pow(Math.max(0, level - RESERVOIR.deadLevel), 1.8)
}

/** 闸孔出流（m³/s）：4 孔 × 13 m 净宽，简单孔口出流公式 */
export function gateDischarge(level, gatePercent) {
  const opening = clamp(gatePercent, 0, 100) / 100
  if (opening <= 0) return 0
  const head = Math.max(0, level - RESERVOIR.gateSill)
  return 0.62 * 52 * opening * Math.sqrt(2 * 9.81 * head)
}

/** 无闸控溢流（m³/s），库水位超过堰顶后按宽顶堰估算 */
export function overflowDischarge(level) {
  if (level <= RESERVOIR.spillwayCrest) return 0
  const head = level - RESERVOIR.spillwayCrest
  return 1.7 * 52 * Math.pow(head, 1.5)
}

export function totalDischarge(level, gatePercent) {
  return gateDischarge(level, gatePercent) + overflowDischarge(level)
}

/** 简化演示水量平衡，非调度计算。以库容积分、反算水位；返回 168–190 m 内水位。 */
export function advanceWaterBalance({ level, gate, inflow }, seconds) {
  if (![level, gate, inflow, seconds].every(Number.isFinite) || seconds < 0 || inflow < 0) {
    throw new RangeError('水量平衡参数须为有限数，入库流量与时间不得为负')
  }
  const minVolume = volumeWan(RESERVOIR.deadLevel), maxVolume = volumeWan(190)
  const levelOf = (volume) => RESERVOIR.deadLevel + Math.pow(Math.max(0, (volume - 80) / 5.7), 1 / 1.8)
  let volume = volumeWan(clamp(level, RESERVOIR.deadLevel, 190))
  // 显式中点法；每步不超过 5 情景秒，避免大 dt 越界或泄流反馈振荡。
  for (let remaining = seconds; remaining > 0;) {
    const dt = Math.min(5, remaining)
    const midpoint = clamp(volume + (inflow - totalDischarge(levelOf(volume), gate)) * dt / 20000, minVolume, maxVolume)
    volume = clamp(volume + (inflow - totalDischarge(levelOf(midpoint), gate)) * dt / 10000, minVolume, maxVolume)
    remaining -= dt
  }
  const nextLevel = clamp(levelOf(volume), RESERVOIR.deadLevel, 190)
  return { level: nextLevel, bounded: volume <= minVolume ? 'low' : volume >= maxVolume ? 'high' : null }
}

export function levelStatus(level) {
  if (level >= STATION_LIMITS.level.danger) return 'danger'
  if (level >= STATION_LIMITS.level.warn) return 'warn'
  return 'normal'
}

function jitter(amount) {
  return (Math.random() - 0.5) * 2 * amount
}

/**
 * 由情景状态生成模拟读数，非实测数据。
 * rain / stationRain 是本地雨量站模拟情景值；不读取天气服务或天气动画降雨强度。
 * 保留 rain 入参以兼容现有调用，明确的 stationRain 优先；天气数据不能作为替代输入。
 */
export function buildStationReadings({ level, tailwater = TAILWATER_DEFAULTS.level, rain = 0, stationRain = rain, gate, noise = true }) {
  const n = noise ? 1 : 0
  const head = Math.max(0, level - RESERVOIR.deadLevel)
  const values = {
    level: level + jitter(0.006 * n),
    tailwater: clamp(tailwater, TAILWATER_DEFAULTS.level, TAILWATER_DEFAULTS.maxLevel),
    rain: stationRain,
    gate,
    seep: 62 + head * 1.65 + jitter(0.6 * n),
    seepage: 0.35 + head * 0.13 + jitter(0.035 * n),
    disp: 2.4 + head * 0.22 + jitter(0.08 * n),
    dispRight: 2.1 + head * 0.205 + jitter(0.07 * n),
    dispBench: 1.2 + head * 0.145 + jitter(0.05 * n),
    out: totalDischarge(level, gate),
  }
  return STATION_DEFS.map((def) => {
    const value = Math.max(0, values[def.id])
    return {
      ...def,
      simulated: true,
      source: '本地情景模拟（非实测）',
      value,
      text: value.toFixed(def.decimals),
      tone: toneOf(def.id, value),
    }
  })
}

/** 详情卡用的 30 点历史曲线（初始化时造一段有起伏的“近期过程线”） */
export function seedHistory(base, decimals, volatility) {
  const points = []
  let value = base
  for (let i = 0; i < 30; i++) {
    value += jitter(volatility)
    value += (base - value) * 0.18
    points.push(Number(value.toFixed(decimals)))
  }
  return points
}
