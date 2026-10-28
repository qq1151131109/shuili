import { SCENE, terrainHeight } from '../common/terrain.js'

/** 全部编号、测点、阈值均为模拟示意；未知现场资料，不代表工程设计或标准布点。 */
export const STATION_DEFS = [
  { id: 'level', code: 'ZB70800A01', name: '库水位站', unit: 'm', decimals: 2, color: '#5fe3ff', kind: 'level', lift: 22, displayTier: 'primary', description: '模拟库水位；上游水尺辅助读尺，168–190m 为演示量程。', location: '上游坝面水尺处；188m 以上为超坝顶危险演示量程，位置示意，非设计。' },
  { id: 'rain', code: 'PP70800D01', name: '雨量站', unit: 'mm/h', decimals: 1, color: '#7fd4ff', kind: 'rain', displayTier: 'primary', description: '模拟雨量筒测站强度；独立于天气特效，不接入天气降雨值。', location: '左岸高地开阔观测场，基座按地形取高且高于演示最高库水位；位置示意，非设计。' },
  { id: 'gate', code: 'GT70800G01', name: '闸门开度', unit: '%', decimals: 0, color: '#ffd166', kind: 'gate', lift: 6, displayTier: 'primary', description: '模拟闸门开度反馈，非实际控制信号。', location: '四孔闸门启闭排架处；位置示意，非设计。' },
  { id: 'seep', code: 'DP70800B01', name: '坝体渗压', unit: 'kPa', decimals: 1, color: '#8affc1', kind: 'seep', displayTier: 'secondary', description: '模拟坝体内部孔隙水压力；虚线和剖面指示表示埋设点及引线，不是悬空仪器。', location: '右侧非溢流坝段内部近坝基，外接中部马道采集箱；位置示意，非设计。' },
  { id: 'seepage', code: 'SQ70800B02', name: '坝后渗流量', unit: 'L/s', decimals: 2, color: '#70dec3', kind: 'seepage', displayTier: 'primary', description: '独立模拟坝后汇集渗流量，量水堰示意；与渗压及出库流量分开。', location: '右侧坝后排水汇集渠及量水堰，位于尾水河道外侧抬高平台；位置示意，非设计。' },
  { id: 'disp', code: 'GP70800C01', name: '坝顶位移·左', unit: 'mm', decimals: 2, color: '#c3a6ff', kind: 'disp', lift: 1, displayTier: 'primary', description: '模拟左侧坝顶位移，实体小桩表示观测标志。', location: '坝顶长度左四分点、下游侧人行道；位置示意，非设计。' },
  { id: 'dispRight', code: 'GP70800C02', name: '坝顶位移·右', unit: 'mm', decimals: 2, color: '#c3a6ff', kind: 'disp', lift: 1, displayTier: 'secondary', description: '模拟右侧坝顶位移，与左测点使用独立模拟响应。', location: '坝顶长度右四分点、下游侧人行道；位置示意，非设计。' },
  { id: 'dispBench', code: 'GP70800C03', name: '马道位移', unit: 'mm', decimals: 2, color: '#b5a2ed', kind: 'disp', lift: 1, displayTier: 'secondary', description: '模拟中部马道位移，实体观测桩落在马道上。', location: '下游左侧非溢流坝段中部马道中点，约 y=16；避开中央泄槽，位置示意，非设计。' },
  { id: 'tailwater', code: 'ZB70800A02', name: '下游尾水位站', unit: 'm', decimals: 2, color: '#72d8ed', kind: 'level', displayTier: 'primary', description: '模拟下游尾水位；未校准 Q–H 曲线随下泄指数延迟响应，非实测，166–168.5m 为读尺演示量程。', location: '下游消力池末端左侧壁水尺；位置示意，非设计。' },
  { id: 'out', code: 'ZQ70800E01', name: '出库流量', unit: 'm³/s', decimals: 0, color: '#ffa46b', kind: 'out', displayTier: 'primary', description: '简化闸孔与溢流公式得到的模拟出库流量，非实测流量。', location: '下游消力池出口断面；位置示意，非设计。' },
]

export const STATION_BY_ID = Object.fromEntries(STATION_DEFS.map((def) => [def.id, def]))

/**
 * x/y/z 为真实实体测点的世界坐标；labelOffset 是从实体到标签的偏移，不得用于抬升仪器。
 * level/tailwater.y 由场景以 elevationToY(水位)+0.4 更新；rain.y 由 terrainHeight 求得。
 * 尾水尺固定量程 166–168.5 m（Y=-3.2..0.8），锚点与机位默认对准基准水面。
 */
export const STATION_ANCHORS = {
  level: { x: -58, y: SCENE.elevationToY(183.5) + 0.4, z: 57.8, labelOffset: [-10, 10, -4] },
  rain: { x: -325, y: terrainHeight(-325, -235) + 1.5, z: -235, labelOffset: [0, 10, 0] },
  gate: { x: 0, y: 42.5, z: 66, labelOffset: [0, 10, 0] },
  seep: { x: 62, y: 4, z: 79, labelOffset: [14, 17, 15] },
  seepage: { x: 70, y: 3.15, z: 103, labelOffset: [12, 9, 9] },
  disp: { x: -85, y: 33.37, z: 72.05, labelOffset: [-12, 10, 2] },
  dispRight: { x: 85, y: 33.37, z: 72.05, labelOffset: [12, 11, -2] },
  dispBench: { x: -98, y: 17.05, z: 84.7, labelOffset: [-12, 8, 8] },
  tailwater: { x: -28.62, y: SCENE.water.riverY + 0.4, z: 125, labelOffset: [-8, 8, 4] },
  out: { x: 10, y: -0.8, z: 142, labelOffset: [0, 11, 0] },
}

/** 近景机位面向实体；水位专用机位位于上游，能正读上游坝面的水尺。 */
export const STATION_VIEWS = {
  level: { pos: [-64, 34, 14], target: [-58, 26, 57.8] },
  rain: { pos: [-350, 88, -195], target: [-325, STATION_ANCHORS.rain.y, -235] },
  gate: { pos: [96, 66, 168], target: [0, 30, 66] },
  seep: { pos: [116, 44, 150], target: [62, 9, 86] },
  seepage: { pos: [98, 22, 139], target: [70, 3.15, 103] },
  disp: { pos: [-124, 54, 115], target: [-85, 33.37, 72.05] },
  dispRight: { pos: [54, 55, 118], target: [85, 33.37, 72.05] },
  dispBench: { pos: [-133, 38, 130], target: [-98, 17.05, 84.7] },
  // 尾水读尺面朝 +X；World 随 tailY 更新 pos.y=tailY+5.5、target.y=tailY。
  tailwater: { pos: [-17, SCENE.water.riverY + 5.5, 137], target: [-28.62, SCENE.water.riverY, 125] },
  out: { pos: [124, 82, 286], target: [4, 2, 116] },
}

export const OVERVIEW_VIEW = { pos: [350, 245, 445], target: [-48, 22, -145] }

/** 平台内嵌总览：机位更近、目标落在坝体，避免矮视口里坝体被底部回放条遮住。 */
export const EMBEDDED_OVERVIEW_VIEW = { pos: [270, 205, 360], target: [-18, 14, 42] }

/** 领导模式巡航机位 */
export const CRUISE_VIEWS = [
  { pos: [350, 245, 445], target: [-48, 22, -145], hold: 7 },
  { pos: [58, 104, 250], target: [0, 24, 78], hold: 7 },
  { pos: [118, 84, 172], target: [0, 30, 66], hold: 6 },
  { pos: [150, 220, -660], target: [-50, 24, -200], hold: 7 },
  { pos: [-330, 225, 270], target: [-20, 22, -120], hold: 7 },
]

/** 各站点的关注阈值（模拟示意，非工程报警设计值） */
export const STATION_LIMITS = {
  level: { warn: 185.0, danger: 187.2 },
  rain: { warn: 8.0, danger: 12.0 },
  seep: { warn: 118.0, danger: 130.0 },
  seepage: { warn: 3.5, danger: 5.0 },
  disp: { warn: 8.0, danger: 14.0 },
  dispRight: { warn: 8.0, danger: 14.0 },
  dispBench: { warn: 6.0, danger: 10.0 },
  tailwater: { warn: 167.85, danger: 168.15 }, // 未校准演示关注线，非工程报警设计值。
  out: { warn: 320.0, danger: 420.0 },
}

export function toneOf(id, value) {
  const limit = STATION_LIMITS[id]
  if (!limit) return 'normal'
  if (value >= limit.danger) return 'danger'
  if (value >= limit.warn) return 'warn'
  return 'normal'
}
