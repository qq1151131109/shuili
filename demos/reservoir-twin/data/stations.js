/** 监测站点定义（编码沿用 SL651 风格的演示编号，非真实测站） */
export const STATION_DEFS = [
  { id: 'level', code: 'ZB70800A01', name: '库水位站', unit: 'm', decimals: 2, color: '#5fe3ff', kind: 'level', lift: 22 },
  { id: 'rain', code: 'PP70800D01', name: '雨量站', unit: 'mm/h', decimals: 1, color: '#7fd4ff', kind: 'rain' },
  { id: 'gate', code: 'GT70800G01', name: '闸门开度', unit: '%', decimals: 0, color: '#ffd166', kind: 'gate', lift: 6 },
  { id: 'seep', code: 'DP70800B01', name: '坝体渗压', unit: 'kPa', decimals: 1, color: '#8affc1', kind: 'seep' },
  { id: 'disp', code: 'GP70800C01', name: '坝顶位移', unit: 'mm', decimals: 2, color: '#c3a6ff', kind: 'disp', lift: 1 },
  { id: 'out', code: 'ZQ70800E01', name: '出库流量', unit: 'm³/s', decimals: 0, color: '#ffa46b', kind: 'out' },
]

export const STATION_BY_ID = Object.fromEntries(STATION_DEFS.map((def) => [def.id, def]))

/** 每个站点在世界坐标中的锚点（level 站的 y 随水位动态变化） */
export const STATION_ANCHORS = {
  level: { x: -58, z: -26 },
  rain: { x: -244, z: -220 },
  gate: { x: 0, y: 42.5, z: 66 },
  seep: { x: 62, y: 1.5, z: 104 },
  disp: { x: -152, y: 33.2, z: 64 },
  out: { x: 10, y: -0.8, z: 142 },
}

/** 点击站点后的相机机位（位置 + 观察目标） */
export const STATION_VIEWS = {
  level: { pos: [34, 98, 196], target: [-58, 28, -26] },
  rain: { pos: [-70, 145, -30], target: [-244, 40, -220] },
  gate: { pos: [96, 66, 168], target: [0, 30, 66] },
  seep: { pos: [128, 44, 200], target: [46, 2, 100] },
  disp: { pos: [-232, 74, 158], target: [-152, 34, 64] },
  out: { pos: [124, 82, 286], target: [4, 2, 116] },
}

export const OVERVIEW_VIEW = { pos: [350, 245, 445], target: [-48, 22, -145] }

/** 领导模式巡航机位 */
export const CRUISE_VIEWS = [
  { pos: [350, 245, 445], target: [-48, 22, -145], hold: 7 },
  { pos: [58, 104, 250], target: [0, 24, 78], hold: 7 },
  { pos: [118, 84, 172], target: [0, 30, 66], hold: 6 },
  { pos: [150, 220, -660], target: [-50, 24, -200], hold: 7 },
  { pos: [-330, 225, 270], target: [-20, 22, -120], hold: 7 },
]

/** 各站点的关注阈值（演示用） */
export const STATION_LIMITS = {
  level: { warn: 185.0, danger: 187.2 },
  rain: { warn: 8.0, danger: 12.0 },
  seep: { warn: 118.0, danger: 130.0 },
  disp: { warn: 8.0, danger: 14.0 },
  out: { warn: 320.0, danger: 420.0 },
}

export function toneOf(id, value) {
  const limit = STATION_LIMITS[id]
  if (!limit) return 'normal'
  if (value >= limit.danger) return 'danger'
  if (value >= limit.warn) return 'warn'
  return 'normal'
}
