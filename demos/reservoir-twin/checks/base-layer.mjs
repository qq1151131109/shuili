import assert from 'node:assert/strict'
import { readFile } from 'node:fs/promises'
import { resolve } from 'node:path'
import { fileURLToPath } from 'node:url'

const root = fileURLToPath(new URL('../', import.meta.url))
const source = await readFile(resolve(root, 'common/baseLayer.js'), 'utf8')
const dataUrl = `data:text/javascript;base64,${Buffer.from(source).toString('base64')}`
const { detectLevelKind, isBaseLayerConfigured, pickBaseLayerLevel, resolveBaseLayerEntry, tileCenterFromBox, tilePayloadInfo } = await import(dataUrl)

assert.equal(isBaseLayerConfigured(null), false)
assert.equal(isBaseLayerConfigured({ url: '' }), false)
assert.equal(isBaseLayerConfigured({ url: '  ' }), false)
assert.equal(isBaseLayerConfigured({ url: '/twin-assets/dam.glb' }), true)
assert.equal(isBaseLayerConfigured({ levels: [{ url: '/a.glb' }] }), true)
assert.equal(isBaseLayerConfigured({ levels: [{ url: '' }] }), false)

// 单文件：任何距离都用它
const single = { url: '/dam.glb', label: '大坝' }
for (const distance of [0, 100, 5000]) {
    const level = pickBaseLayerLevel(single, distance)
    assert.equal(level.url, '/dam.glb')
    assert.equal(level.label, '大坝')
}

// 多级：按 maxDistance 升序选最近的可用层
const multi = {
    url: '',
    levels: [
        { url: '/coarse.glb', maxDistance: 1200, label: '库区 L1' },
        { url: '/fine.glb', maxDistance: 400, label: '库区 L2' },
        { url: '', maxDistance: 200, label: '空地址应忽略' },
    ],
}
assert.equal(pickBaseLayerLevel(multi, 100).url, '/fine.glb')
assert.equal(pickBaseLayerLevel(multi, 400).url, '/fine.glb')
assert.equal(pickBaseLayerLevel(multi, 401).url, '/coarse.glb')
assert.equal(pickBaseLayerLevel(multi, 5000).url, '/coarse.glb', '超出所有 maxDistance 时用最粗一级')
assert.equal(pickBaseLayerLevel({ levels: [] }, 10), null, '未配置时返回 null，不伪造底板')

// 不能退回非懒加载：GLTFLoader 必须是动态导入，避免首屏包体变大
assert.match(source, /await import\('three\/addons\/loaders\/GLTFLoader\.js'\)/)
assert.doesNotMatch(source, /^import .*GLTFLoader/m)

// 瓦片格式识别：b3dm/i3dm 头里带 feature/batch 表长度，glTF 载荷偏移必须算对
function b3dm({ rtc = null, payload = 'glTFpayload' } = {}) {
    const featureJson = JSON.stringify(rtc ? { RTC_CENTER: rtc } : {})
    const featureBytes = Buffer.byteLength(featureJson)
    const body = Buffer.concat([Buffer.from(featureJson, 'utf8'), Buffer.from(payload, 'utf8')])
    const header = Buffer.alloc(28)
    header.write('b3dm', 0, 'ascii')
    header.writeUInt32LE(1, 4)
    header.writeUInt32LE(28 + body.length, 8)
    header.writeUInt32LE(featureBytes, 12)
    header.writeUInt32LE(0, 16)
    header.writeUInt32LE(0, 20)
    header.writeUInt32LE(0, 24)
    return Buffer.concat([header, body])
}
const withRtc = b3dm({ rtc: [1, 2, 3] })
const parsed = tilePayloadInfo(withRtc.buffer.slice(withRtc.byteOffset, withRtc.byteOffset + withRtc.byteLength))
assert.equal(parsed.kind, 'b3dm')
assert.deepEqual(parsed.rtc, [1, 2, 3])
assert.equal(new TextDecoder().decode(withRtc.subarray(parsed.offset, parsed.offset + 4)), 'glTF', '载荷应指向 glTF 起点')

const plain = b3dm()
const plainInfo = tilePayloadInfo(plain.buffer.slice(plain.byteOffset, plain.byteOffset + plain.byteLength))
assert.equal(plainInfo.rtc, null)

assert.equal(tilePayloadInfo(new Uint8Array([0x67, 0x6c, 0x54, 0x46]).buffer).kind, 'glb')
assert.equal(tilePayloadInfo(new Uint8Array([0x70, 0x6e, 0x74, 0x73]).buffer).kind, 'pnts')
assert.equal(tilePayloadInfo(new Uint8Array([0x62, 0x61, 0x64, 0x21]).buffer), null, '未知格式不能硬解析')

assert.equal(detectLevelKind({ url: '/tiles/tileset.json' }), 'tileset')
assert.equal(detectLevelKind({ url: '/models/dam.glb' }), 'glb')
assert.equal(detectLevelKind({ url: '/models/dam.glb', kind: 'tileset' }), 'tileset')
assert.equal(detectLevelKind({ url: '/models/terrain.3dtiles' }), 'unknown')
assert.equal(detectLevelKind({ url: '/twin-assets/synthetic-valley.splat' }), '3dgs')
assert.equal(detectLevelKind({ url: '/twin-assets/a.spz' }), '3dgs')
assert.equal(detectLevelKind({ url: '/models/a.glb', kind: '3dgs' }), '3dgs', '显式 kind 优先')

// 底板选择：options + selected 决定用哪份；空前缀表示继续用示意地形
const options = {
    selected: '3dgs',
    options: [
        { id: '3dgs', kind: '3dgs', url: '/synthetic.splat', label: '合成 3DGS', simulated: true, replacesTerrain: true },
        { id: 'tiles', kind: 'tileset', url: '/synthetic/tileset.json', label: '合成 3D Tiles', simulated: true, replacesTerrain: true },
        { id: 'empty', url: '   ' },
    ],
}
assert.equal(isBaseLayerConfigured(options), true)
assert.equal(resolveBaseLayerEntry(options).url, '/synthetic.splat')
assert.equal(resolveBaseLayerEntry({ ...options, selected: 'tiles' }).kind, 'tileset')
assert.equal(resolveBaseLayerEntry({ ...options, selected: '' }), null, '空选择必须回到示意地形')
assert.equal(resolveBaseLayerEntry({ ...options, selected: 'missing' }), null, '未知条目不能猜一个加载')
assert.equal(isBaseLayerConfigured({ ...options, selected: '' }), false)
const chosen = resolveBaseLayerEntry(options)
assert.equal(chosen.simulated, true)
assert.equal(chosen.replacesTerrain, true)
// 旧口径（单文件/多级）仍然可用
assert.equal(resolveBaseLayerEntry({ url: '/dam.glb', label: '大坝' }).url, '/dam.glb')

// 逐瓦片中心：没有相机位置时退回 box 中心；带变换时按列主序 4×4 平移
assert.deepEqual(tileCenterFromBox([1, 2, 3], null), [1, 2, 3])
assert.deepEqual(tileCenterFromBox([1, 2, 3], [1, 0, 0, 0, 0, 1, 0, 0, 0, 0, 1, 0, 10, 20, 30, 1]), [11, 22, 33])
assert.equal(tileCenterFromBox(null), null)

// 3DGS 必须懒加载：否则首屏会带上 2MB 的 Spark 运行时
assert.match(source, /await import\('\.\.\/vendor\/spark\.module\.js'\)/)

console.log('base-layer: 未配置拒绝加载、单文件/多级选层、options 选择、瓦片/3DGS 识别、RTC 偏移、逐瓦片中心、Spark 懒加载通过')
