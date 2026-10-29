/**
 * 站址配准：经纬度 → 三维场景坐标。
 *
 * 场景是程序化示意，本身没有真实测绘底座。这里用站址配置里的一个锚点
 * 建立平面换算：默认 +X 为东、-Z 为北，按 `metersPerUnit` 压缩到场景尺度。
 * 锚点未配置时不投影任何对象，避免把示意坐标当成现场位置。
 *
 * 本模块不依赖 three，可在 Node 里直接做几何检查。
 */

const METERS_PER_DEG_LAT = 110540
const METERS_PER_DEG_LON_EQ = 111320

/** 状态 → 色调；与三维测点的 normal/warn/danger 保持同一套语义。 */
export function objectTone(item) {
    if (!item) return 'normal'
    if (item.kind === 'risk') {
        if (item.status === 'closed') return 'normal'
        if (item.risk_level === 'major' || item.risk_level === 'high') return 'danger'
        return 'warn'
    }
    if (item.kind === 'dike') {
        if (item.status === 'abnormal') return 'danger'
        if (item.status === 'watch' || item.risk_level === 'high' || item.risk_level === 'major') return 'warn'
        return 'normal'
    }
    if (item.kind === 'video') {
        return item.status === 'online' ? 'normal' : 'warn'
    }
    if (item.kind === 'hazard') {
        if (item.status === 'closed') return 'normal'
        return item.risk_level === 'high' || item.risk_level === 'major' ? 'danger' : 'warn'
    }
    return item.status === 'inactive' ? 'warn' : 'normal'
}

export function objectKindLabel(kind) {
    return { inspection: '巡检点', risk: '危险源', dike: '堤防', video: '视频', hazard: '隐患' }[kind] || '对象'
}

/**
 * @param {{lon:number, lat:number, x?:number, z?:number, metersPerUnit?:number, rotationDeg?:number}|null} anchor
 * @returns {(lon:number, lat:number) => ({x:number, z:number}|null)}
 */
export function createProjector(anchor) {
    if (!anchor || !Number.isFinite(anchor.lon) || !Number.isFinite(anchor.lat)) return () => null
    const lon0 = anchor.lon
    const lat0 = anchor.lat
    const originX = Number.isFinite(anchor.x) ? anchor.x : 0
    const originZ = Number.isFinite(anchor.z) ? anchor.z : 0
    const scale = Number.isFinite(anchor.metersPerUnit) && anchor.metersPerUnit > 0 ? anchor.metersPerUnit : 1
    const rad = ((Number.isFinite(anchor.rotationDeg) ? anchor.rotationDeg : 0) * Math.PI) / 180
    const cosR = Math.cos(rad)
    const sinR = Math.sin(rad)
    const cosLat = Math.cos((lat0 * Math.PI) / 180)

    return function project(lon, lat) {
        if (!Number.isFinite(lon) || !Number.isFinite(lat)) return null
        const east = ((lon - lon0) * METERS_PER_DEG_LON_EQ * cosLat) / scale
        const north = ((lat - lat0) * METERS_PER_DEG_LAT) / scale
        // 场景约定：+X 东、-Z 北；rotationDeg 用于现场模型方向校准。
        const ex = east
        const nz = -north
        return {
            x: originX + ex * cosR - nz * sinR,
            z: originZ + ex * sinR + nz * cosR,
        }
    }
}

/** 给业务对象补上场景 x/z；无坐标或未配准的对象直接丢弃，不伪造位置。 */
export function projectObjects(objects, anchor) {
    const project = createProjector(anchor)
    const result = []
    for (const item of objects || []) {
        const point = project(item.lon, item.lat)
        if (!point) continue
        result.push({ ...item, x: point.x, z: point.z, tone: objectTone(item) })
    }
    return result
}
