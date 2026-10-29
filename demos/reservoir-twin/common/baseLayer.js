/**
 * 实景底板加载：倾斜摄影 / BIM / 3DGS 导出的 GLB。
 *
 * 未配置地址时返回 null，场景继续用程序化示意地形；不生成替代模型、
 * 不把示意地形冒充实景。加载成功也只代表几何到位，位置仍需按模型标定。
 */

export function isBaseLayerConfigured(config) {
    if (!config) return false
    if (typeof config.url === 'string' && config.url.trim()) return true
    return Array.isArray(config.levels) && config.levels.some((level) => level && level.url)
}

/**
 * 多级底板按相机距离选层：每条 level 给一个 maxDistance，超出就换下一级。
 * 没有配置 levels 时退回单文件 url。
 */
export function pickBaseLayerLevel(config, distance) {
    const levels = (Array.isArray(config?.levels) ? config.levels : [])
        .filter((level) => level && typeof level.url === 'string' && level.url.trim())
        .sort((a, b) => (Number(a.maxDistance) || Infinity) - (Number(b.maxDistance) || Infinity))
    if (!levels.length) {
        return typeof config?.url === 'string' && config.url.trim()
            ? { url: config.url.trim(), maxDistance: Infinity, label: config.label || '' }
            : null
    }
    return levels.find((level) => distance <= (Number(level.maxDistance) || Infinity)) || levels[levels.length - 1]
}

export async function loadBaseLayer(config, distance = 0) {
    const level = pickBaseLayerLevel(config, distance)
    if (!level) return null
    // 走 `three/addons` 别名：app 的 vite 配置把 three 固定到 build/three.module.js，
    // 子路径只能通过 addons 映射解析。
    const { GLTFLoader } = await import('three/addons/loaders/GLTFLoader.js')
    const loader = new GLTFLoader()
    const gltf = await loader.loadAsync(level.url)
    const scene = gltf.scene || gltf.scenes?.[0]
    if (!scene) return null
    const scale = Number(config.metersPerUnit) > 0 ? Number(config.metersPerUnit) : 1
    scene.scale.setScalar(scale)
    scene.rotation.y = ((Number(config.rotationDeg) || 0) * Math.PI) / 180
    scene.traverse((child) => {
        if (child.isMesh) {
            child.castShadow = false
            child.receiveShadow = true
        }
    })
    scene.userData.baseLayerUrl = level.url
    scene.userData.baseLayerLabel = level.label || config.label || level.url
    return scene
}
