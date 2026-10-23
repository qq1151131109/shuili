import { STATION_DEFS, STATION_LIMITS, toneOf } from './stations'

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
  return 80 + 5.7 * Math.pow(Math.max(1, level - RESERVOIR.deadLevel), 1.8)
}

/** 闸孔出流（m³/s）：4 孔 × 13 m 净宽，简单孔口出流公式 */
export function gateDischarge(level, gatePercent) {
  const opening = clamp(gatePercent, 0, 100) / 100
  if (opening <= 0) return 0
  const head = Math.max(0.15, level - RESERVOIR.gateSill)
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

/** 由情景状态生成各站点当前读数（页面每秒调用一次） */
export function buildStationReadings({ level, rain, gate, noise = true }) {
  const n = noise ? 1 : 0
  const values = {
    level: level + jitter(0.006 * n),
    rain: rain,
    gate,
    seep: 62 + (level - RESERVOIR.deadLevel) * 1.65 + jitter(0.6 * n),
    disp: 2.4 + (level - RESERVOIR.deadLevel) * 0.22 + jitter(0.08 * n),
    out: totalDischarge(level, gate) + jitter(2.2 * n),
  }
  return STATION_DEFS.map((def) => {
    const value = Math.max(0, values[def.id])
    return {
      ...def,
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
