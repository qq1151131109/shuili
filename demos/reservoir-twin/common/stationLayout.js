/**
 * 平台额外测站的示意布点。
 *
 * 三维只给每类指标画了第一个测站（`data/stations.js` 的固定锚点）。平台里
 * 一个水库往往有十几个测站，其余测站按类型放到同类实体附近的固定空位：
 *
 * - 位置是**示意布点**，不是实测坐标，也不参与空间分析；
 * - 水深类测站跟随水面高度，坝体类测站放在结构面上；
 * - 同一类测站按平台返回顺序占位，顺序稳定，不会每帧跳动。
 *
 * 纯数据模块，可在 Node 里直接断言。
 */

import { SCENE, terrainHeight } from './terrain.js'

const DAM = SCENE.dam
// 下游坝坡近似为从坝顶到坝脚的一条直线，用于把渗压测站放到坡面而不是坝体内部。
const FACE_SLOPE = DAM.crestY / (DAM.zToe - DAM.zCrestEnd)

// 雨量站环形布点：沿库区（水面中心 z≈-461）上游弧段均匀铺开，半径交替错开，
// 20 个站以内不重叠、不落水。角度 0.12π..0.88π 覆盖左岸—库尾—右岸。
// 必须在 FAMILIES 之前定义：FAMILIES 字面量求值时会立即引用它（TDZ 教训）。
const RAINFALL_RING = { max: 20, centerZ: -420 }
function rainfallRingSlot(index) {
    const angle = Math.PI * (0.12 + 0.76 * ((index + 0.5) / RAINFALL_RING.max))
    const radius = 300 + (index % 3) * 42
    return [
        Math.round(Math.cos(angle) * radius * 1.15),
        Math.round(RAINFALL_RING.centerZ - Math.sin(angle) * radius * 0.6),
    ]
}

const FAMILIES = {
    water_level: { mode: 'water', slots: [[-22, 54], [22, 54], [-44, 50], [44, 50]] },
    water_level_down: { mode: 'tailwater', slots: [[-48, 122], [32, 128]] },
    // 雨量站一个水库可能有十几个（客户 2026-11-04 反馈）：固定槽位用完后按
    // RING 沿库区上游弧段展开，不再走中心螺旋挤成一团。
    rainfall: { mode: 'ground', slots: [[-345, -205], [-305, -265], [-360, -270]], ring: RAINFALL_RING, minY: 1.2 },
    gate: { mode: 'fixed', y: DAM.crestY + 3, slots: [[-20, 64], [20, 64], [0, 70], [-26, 70]] },
    gate_load: { mode: 'fixed', y: DAM.crestY + 4, slots: [[-26, 64], [26, 64]] },
    pore_pressure: { mode: 'slope', slots: [[62, 87], [62, 95], [70, 91]] },
    // GNSS：基点放两岸（左右各 1），监测点沿坝顶与马道展开
    displacement: { mode: 'fixed', y: DAM.crestY + 1.4, slots: [[-150, 64], [150, 64], [0, 74], [51, 72], [-17, 72]] },
    flow: { mode: 'ground', slots: [[4, 158], [16, 172]] },
    seepage_flow: { mode: 'ground', slots: [[74, 108], [80, 114]] },
    weir_head: { mode: 'ground', slots: [[68, 106]] },
    video: { mode: 'fixed', y: DAM.crestY + 2.5, slots: [[-10, 56], [10, 56]] },
}

const MISC = { mode: 'fixed', y: DAM.crestY + 1.4, slots: [[-60, 72], [60, 72], [0, 72]] }

/** 下游坝坡上给定 z 处的表面高度，抬高 1 个单位避免埋进坝体。 */
export function faceY(z) {
    return Math.max(0.8, DAM.crestY - (z - DAM.zCrestEnd) * FACE_SLOPE) + 1
}

export function familyOf(metric) {
    return FAMILIES[metric] || MISC
}

/**
 * 给没有固定锚点的测站补 layout。
 * @param {Array} stations 平台额外测站（metric/名称等）
 * @returns {Array} 带 `tier: 'extra'` 与 `layout: {x,y,z,labelOffset,dynamicY}` 的副本
 */
export function layoutExtraStations(stations) {
    const counters = new Map()
    return (stations || []).map((station) => {
        const family = familyOf(station.metric)
        const index = counters.get(station.metric) || 0
        counters.set(station.metric, index + 1)
        let slot = family.slots[index]
        if (!slot && family.ring) {
            // 环形指标：固定槽位之后的站按弧段铺开，index 从槽位数起。
            slot = rainfallRingSlot(index - family.slots.length)
        } else if (!slot) {
            slot = [Math.cos(index * 2.4) * 46, 72 + Math.sin(index * 2.4) * 22]
        }
        const [x, z] = slot
        let y = family.y ?? 0
        let dynamicY = null
        if (family.mode === 'water') dynamicY = 'water'
        else if (family.mode === 'tailwater') dynamicY = 'tailwater'
        else if (family.mode === 'ground') {
            // 雨量站环形布点会撒到水边，地形高程可能低于水面：minY 抬高保证标记露出。
            // 其他 ground 类（出库流量）保持贴河床的既有语义，不加下限。
            const ground = terrainHeight(x, z) + 1.5
            y = family.minY ? Math.max(ground, family.minY) : ground
        }
        else if (family.mode === 'slope') y = faceY(z)
        return {
            ...station,
            tier: 'extra',
            layout: { x, y, z, labelOffset: [0, 9, 0], dynamicY },
        }
    })
}
