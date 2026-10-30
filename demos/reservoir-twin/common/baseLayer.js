/**
 * 实景底板加载：GLB（倾斜摄影 / BIM 导出）、3D Tiles 1.1 瓦片与 3DGS 高斯点云。
 *
 * 未配置地址时返回 null，场景继续用程序化示意地形；不生成替代模型、
 * 不把示意地形冒充实景。加载成功也只代表几何到位，位置仍需按模型标定。
 *
 * 3D Tiles 只读取 b3dm / i3dm / glb / gltf 瓦片，按视距选层后逐块加载；
 * pnts（点云）不在内置渲染范围内，遇到时明确跳过并在状态里说明。
 * 3DGS 走 Spark 渲染器，只加载同源 .splat/.spz 文件。
 */

export function isBaseLayerConfigured(config, distance = 0) {
    return Boolean(resolveBaseLayerEntry(config, distance))
}

/**
 * 选具体底板条目：优先用 options + selected（让用户可以切 3DGS / 3D Tiles /
 * 示意地形），没有 options 时退回 url/levels 的旧口径。
 */
export function resolveBaseLayerEntry(config, distance = 0) {
    if (!config) return null
    const options = (Array.isArray(config.options) ? config.options : []).filter(
        (option) => option && typeof option.url === 'string' && option.url.trim(),
    )
    if (options.length) {
        if (!config.selected) return null
        const chosen = options.find((option) => option.id === config.selected)
        if (!chosen) return null
        return {
            ...chosen,
            url: chosen.url.trim(),
            kind: chosen.kind || '',
            label: chosen.label || '',
            simulated: Boolean(chosen.simulated),
            replacesTerrain: Boolean(chosen.replacesTerrain),
        }
    }
    const level = pickBaseLayerLevel(config, distance)
    if (!level) return null
    return {
        ...level,
        url: level.url.trim(),
        kind: level.kind || '',
        simulated: Boolean(level.simulated),
        replacesTerrain: Boolean(level.replacesTerrain),
    }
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

export function detectLevelKind(level) {
    if (!level) return 'none'
    if (level.kind === '3dgs' || /\.(splat|spz|ply|ksplat)(\?|$)/i.test(level.url || '')) return '3dgs'
    if (level.kind === 'tileset' || /tileset\.json(\?|$)/i.test(level.url) || /\.json(\?|$)/i.test(level.url)) {
        return 'tileset'
    }
    if (/\.(glb|gltf)(\?|$)/i.test(level.url)) return 'glb'
    return 'unknown'
}

/**
 * 3D Tiles 的 box 包围体中心点（列主序 4×4 变换）。
 * 逐瓦片按自己的中心判断细化距离，比“整个 tileset 用相机到场景中心”准确，
 * 多库区或长条形库区不会因为离得远就漏掉近处瓦片。
 */
export function tileCenterFromBox(box, matrix) {
    if (!Array.isArray(box) || box.length < 3) return null
    const [x, y, z] = box
    if (!Array.isArray(matrix) || matrix.length !== 16) return [x, y, z]
    return [
        matrix[0] * x + matrix[4] * y + matrix[8] * z + matrix[12],
        matrix[1] * x + matrix[5] * y + matrix[9] * z + matrix[13],
        matrix[2] * x + matrix[6] * y + matrix[10] * z + matrix[14],
    ]
}

const B3DM_HEADER = 28
const I3DM_HEADER = 32

function magicOf(buffer) {
    const bytes = new Uint8Array(buffer, 0, Math.min(4, buffer.byteLength))
    let text = ''
    for (const byte of bytes) text += String.fromCharCode(byte)
    return text
}

/**
 * 解析 b3dm / i3dm 头，返回 glTF 载荷偏移与 RTC_CENTER。
 * b3dm 头 28 字节、i3dm 头 32 字节，后面依次是 feature/batch 表的 JSON 与二进制段。
 */
export function tilePayloadInfo(buffer) {
    if (!buffer || buffer.byteLength < 4) return null
    const magic = magicOf(buffer)
    if (magic === 'b3dm' || magic === 'i3dm') {
        const headerLength = magic === 'b3dm' ? B3DM_HEADER : I3DM_HEADER
        if (buffer.byteLength < headerLength) return null
        const view = new DataView(buffer)
        const featureJson = view.getUint32(12, true)
        const featureBin = view.getUint32(16, true)
        const batchJson = view.getUint32(20, true)
        const batchBin = view.getUint32(24, true)
        const offset = headerLength + featureJson + featureBin + batchJson + batchBin
        if (offset >= buffer.byteLength) return null
        let rtc = null
        if (featureJson > 0) {
            try {
                const raw = new Uint8Array(buffer, headerLength, featureJson)
                const text = new TextDecoder().decode(raw).replace(/\0+$/, '').trim()
                const parsed = JSON.parse(text)
                if (Array.isArray(parsed?.RTC_CENTER) && parsed.RTC_CENTER.length === 3) {
                    rtc = parsed.RTC_CENTER.map(Number)
                }
            } catch {
                rtc = null
            }
        }
        return { kind: magic, offset, rtc }
    }
    if (magic === 'glTF') return { kind: 'glb', offset: 0, rtc: null }
    if (magic === 'pnts') return { kind: 'pnts', offset: 0, rtc: null }
    if (magic.startsWith('{')) return { kind: 'gltf', offset: 0, rtc: null }
    return null
}

function contentUrl(uri, base) {
    if (/^(https?:)?\/\//i.test(uri) || uri.startsWith('/')) return uri
    return `${base}${uri}`
}

function applyWorldTransform(group, config) {
    const scale = Number(config?.metersPerUnit) > 0 ? Number(config.metersPerUnit) : 1
    group.scale.setScalar(scale)
    group.rotation.y = ((Number(config?.rotationDeg) || 0) * Math.PI) / 180
}

async function loadGlb(level, config) {
    // 走 `three/addons` 别名：app 的 vite 配置把 three 固定到 build/three.module.js，
    // 子路径只能通过 addons 映射解析。
    const { GLTFLoader } = await import('three/addons/loaders/GLTFLoader.js')
    const gltf = await new GLTFLoader().loadAsync(level.url)
    const scene = gltf.scene || gltf.scenes?.[0]
    if (!scene) return null
    applyWorldTransform(scene, config)
    scene.traverse((child) => {
        if (child.isMesh) {
            child.castShadow = false
            child.receiveShadow = true
        }
    })
    return scene
}

/**
 * 3D Tiles：读 tileset.json，按视距决定细化层级，瓦片逐块加载。
 * 细化判据是 `distance < geometricError * sse`，没有逐瓦片包围盒距离，
 * 只用相机到场景中心距离近似，适合单库区场景；多库大场景应换成真瓦片包围体求交。
 */
async function loadTileset(level, config, distance, cameraPosition = null) {
    const THREE = await import('three')
    const { GLTFLoader } = await import('three/addons/loaders/GLTFLoader.js')
    const response = await fetch(level.url)
    if (!response.ok) throw new Error(`tileset.json 读取失败（${response.status}）`)
    const tileset = await response.json()
    const root = tileset?.root
    if (!root) throw new Error('tileset.json 缺少 root')
    const base = level.url.slice(0, level.url.lastIndexOf('/') + 1)
    const sse = Number(level.sse) > 0 ? Number(level.sse) : 16
    const loader = new GLTFLoader()
    const group = new THREE.Group()
    const stats = { tiles: 0, failed: 0, skipped: 0, errors: [] }
    const pending = []

    const parseGltf = (buffer, info, url) =>
        new Promise((resolve, reject) => {
            if (info.kind === 'gltf') {
                const text = new TextDecoder().decode(buffer)
                loader.parse(text, base, (gltf) => resolve(gltf), reject)
                return
            }
            loader.parse(buffer.slice(info.offset), base, (gltf) => resolve(gltf), reject)
        })

    const addContent = async (uri, matrix) => {
        const url = contentUrl(uri, base)
        try {
            const response = await fetch(url)
            if (!response.ok) {
                stats.failed += 1
                stats.errors.push(`瓦片读取失败（${response.status}）：${uri}`)
                return
            }
            const buffer = await response.arrayBuffer()
            const info = tilePayloadInfo(buffer)
            if (!info || info.kind === 'pnts') {
                stats.skipped += 1
                stats.errors.push(`跳过不支持的点云瓦片：${uri}`)
                return
            }
            const gltf = await parseGltf(buffer, info, url)
            const scene = gltf.scene || gltf.scenes?.[0]
            if (!scene) {
                stats.skipped += 1
                return
            }
            if (info.rtc) scene.position.set(info.rtc[0], info.rtc[1], info.rtc[2])
            const holder = new THREE.Group()
            holder.matrixAutoUpdate = false
            holder.matrix.copy(matrix)
            holder.add(scene)
            holder.traverse((child) => {
                if (child.isMesh) {
                    child.castShadow = false
                    child.receiveShadow = true
                }
            })
            group.add(holder)
            stats.tiles += 1
        } catch (error) {
            stats.failed += 1
            stats.errors.push(`${uri}：${error?.message || error}`)
        }
    }

    const visit = (tile, parentMatrix) => {
        const matrix = parentMatrix.clone()
        const local = new THREE.Matrix4()
        if (Array.isArray(tile.transform)) {
            local.fromArray(tile.transform)
            matrix.multiply(local)
        }
        // 有包围体时用本瓦片中心到相机的距离；没有相机位置退回场景中心距离。
        let tileDistance = distance
        const center = tileCenterFromBox(tile.boundingVolume?.box, matrix.elements)
        if (center && cameraPosition) {
            tileDistance = Math.hypot(
                center[0] - cameraPosition.x,
                center[1] - cameraPosition.y,
                center[2] - cameraPosition.z,
            )
        }
        const children = Array.isArray(tile.children) ? tile.children : []
        const error = Number(tile.geometricError) || 0
        if (children.length && error > 0 && tileDistance < error * sse) {
            for (const child of children) visit(child, matrix)
            return
        }
        const contents = tile.content ? [tile.content] : Array.isArray(tile.contents) ? tile.contents : []
        for (const content of contents) {
            if (content?.uri) pending.push(addContent(content.uri, matrix))
        }
        // 没有内容也没有子节点的空瓦片直接忽略
    }

    const rootMatrix = new THREE.Matrix4()
    if (Array.isArray(root.transform)) rootMatrix.fromArray(root.transform)
    visit(root, rootMatrix)
    applyWorldTransform(group, config)
    group.userData.tilesReady = Promise.all(pending).then(() => stats)
    group.userData.tileStats = stats
    return { group, stats, ready: group.userData.tilesReady }
}

/**
 * 3DGS：动态加载 Spark（同源 vendor，不引 CDN），只读同源 .splat/.spz。
 * SparkRenderer 必须由场景侧挂到 scene 上，所以这里只负责建 SplatMesh。
 */
async function loadSplat(level, config) {
    const THREE = await import('three')
    const { SplatMesh } = await import('../vendor/spark.module.js')
    const mesh = new SplatMesh({ url: level.url })
    await mesh.initialized
    const group = new THREE.Group()
    group.add(mesh)
    applyWorldTransform(group, config)
    group.userData.splatMesh = mesh
    group.userData.splatCount = mesh.numSplats || mesh.packedSplats?.numSplats || 0
    return group
}

export async function loadBaseLayer(config, distance = 0, context = {}) {
    const level = resolveBaseLayerEntry(config, distance)
    if (!level) return null
    const kind = detectLevelKind(level)
    let result
    if (kind === 'tileset') {
        result = await loadTileset(level, config, distance, context.cameraPosition || null)
    } else if (kind === '3dgs') {
        result = await loadSplat(level, config)
    } else {
        result = await loadGlb(level, config)
    }
    if (!result) return null
    const group = result.group || result
    group.userData.baseLayerUrl = level.url
    group.userData.baseLayerLabel = level.label || config.label || level.url
    group.userData.baseLayerKind = kind === 'tileset' ? '3d-tiles' : kind === '3dgs' ? '3dgs' : 'glb'
    group.userData.baseLayerSimulated = Boolean(level.simulated)
    group.userData.replacesTerrain = Boolean(level.replacesTerrain)
    if (result.ready) group.userData.tilesReady = result.ready
    return group
}
