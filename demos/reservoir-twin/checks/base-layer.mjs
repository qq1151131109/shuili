import assert from 'node:assert/strict'
import { readFile } from 'node:fs/promises'
import { resolve } from 'node:path'
import { fileURLToPath } from 'node:url'

const root = fileURLToPath(new URL('../', import.meta.url))
const source = await readFile(resolve(root, 'common/baseLayer.js'), 'utf8')
const dataUrl = `data:text/javascript;base64,${Buffer.from(source).toString('base64')}`
const { isBaseLayerConfigured, pickBaseLayerLevel } = await import(dataUrl)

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

console.log('base-layer: 未配置拒绝加载、单文件/多级选层、空地址过滤、GLTFLoader 懒加载通过')
