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
export function buildStationReadings({ level, rain = 0, stationRain = rain, gate, noise = true }) {
  const n = noise ? 1 : 0
  const head = Math.max(0, level - RESERVOIR.deadLevel)
  const values = {
    level: level + jitter(0.006 * n),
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
