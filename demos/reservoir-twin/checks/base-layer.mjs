import assert from 'node:assert/strict'
import { readFile } from 'node:fs/promises'
import { resolve } from 'node:path'
import { fileURLToPath } from 'node:url'

const root = fileURLToPath(new URL('../', import.meta.url))
const source = await readFile(resolve(root, 'common/baseLayer.js'), 'utf8')
const dataUrl = `data:text/javascript;base64,${Buffer.from(source).toString('base64')}`
const { detectLevelKind, isBaseLayerConfigured, pickBaseLayerLevel, tilePayloadInfo } = await import(dataUrl)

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

console.log('base-layer: 未配置拒绝加载、单文件/多级选层、空地址过滤、瓦片识别与 RTC 偏移、GLTFLoader 懒加载通过')
