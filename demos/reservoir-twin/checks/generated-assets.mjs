// 校验仓库自带的合成底板资产：3DGS 高斯点云与 3D Tiles 瓦片。
// 这两份资产由 scripts/build-splat.mjs、scripts/build-tiles.mjs 确定性生成，
// 这里验证格式、边界与标注，防止有人手改二进制或忘了加“合成”标记。
import assert from 'node:assert/strict'
import { readFile } from 'node:fs/promises'
import { terrainHeight } from '../common/terrainField.js'

const root = new URL('../../../platform/app/static/twin-assets/', import.meta.url)
const readJson = async (name) => JSON.parse(await readFile(new URL(name, root), 'utf8'))

/* ---------- 3DGS ---------- */
const splat = await readFile(new URL('synthetic-valley.splat', root))
const splatMeta = await readJson('synthetic-valley.json')
assert.equal(splatMeta.format, 'antimatter15-splat')
assert.equal(splatMeta.simulated, true)
assert.match(splatMeta.label, /合成 3DGS/)
assert.match(splatMeta.note, /不是无人机航拍|不是.*航拍/)
assert.equal(splat.byteLength % 32, 0, '.splat 每个高斯点固定 32 字节')
assert.equal(splat.byteLength, splatMeta.count * 32, '文件大小与 meta 的点数一致')

const bounds = splatMeta.bounds
let maxError = 0
let alphaMin = 255
for (let index = 0; index < splatMeta.count; index += 97) {
    const base = index * 32
    const x = splat.readFloatLE(base)
    const y = splat.readFloatLE(base + 4)
    const z = splat.readFloatLE(base + 8)
    const sigma = splat.readFloatLE(base + 12)
    alphaMin = Math.min(alphaMin, splat.readUInt8(base + 27))
    assert(Number.isFinite(x) && Number.isFinite(y) && Number.isFinite(z), '坐标必须是有限值')
    assert(x >= bounds.minX - 20 && x <= bounds.maxX + 20, `x 越界：${x}`)
    assert(z >= bounds.minZ - 20 && z <= bounds.maxZ + 20, `z 越界：${z}`)
    assert(sigma > 0 && sigma < 40, `高斯尺度异常：${sigma}`)
    maxError = Math.max(maxError, Math.abs(y - terrainHeight(x, z)))
}
assert(maxError < 0.05, `高斯点必须贴合地形高程，最大偏差 ${maxError}`)
assert(alphaMin > 0, '不透明通道不能全 0')

/* ---------- 3D Tiles ---------- */
const tileset = await readJson('synthetic-terrain/tileset.json')
assert.equal(tileset.asset.version, '1.1')
assert.equal(tileset.asset.extras.simulated, true)
assert.match(tileset.asset.extras.label, /合成 3D Tiles/)
assert.equal(tileset.asset.extras.replaces_terrain, true)
assert.equal(tileset.root.refine, 'REPLACE')
assert(tileset.root.geometricError > 0)
assert.equal(tileset.root.children.length, 16, '4×4 瓦片')

function parseGlb(buffer, uri) {
    assert.equal(buffer.readUInt32LE(0), 0x46546c67, `${uri}: glTF magic`)
    assert.equal(buffer.readUInt32LE(4), 2, `${uri}: glTF 版本`)
    assert.equal(buffer.readUInt32LE(8), buffer.byteLength, `${uri}: 头部长度与文件一致`)
    const jsonLength = buffer.readUInt32LE(12)
    assert.equal(buffer.readUInt32LE(16), 0x4e4f534a, `${uri}: JSON chunk`)
    const json = JSON.parse(buffer.subarray(20, 20 + jsonLength).toString('utf8').trim())
    const binOffset = 20 + jsonLength
    assert.equal(buffer.readUInt32LE(binOffset + 4), 0x004e4942, `${uri}: BIN chunk`)
    const binLength = buffer.readUInt32LE(binOffset)
    const bin = buffer.subarray(binOffset + 8, binOffset + 8 + binLength)
    return { json, bin }
}

let tileVertices = 0
for (const child of tileset.root.children) {
    assert.equal(child.geometricError, 0)
    assert(child.boundingVolume.box.length === 12, `${child.content.uri}: 包围体必须是 box`)
    const glb = await readFile(new URL(`synthetic-terrain/${child.content.uri}`, root))
    const { json, bin } = parseGlb(glb, child.content.uri)
    assert.equal(json.asset.version, '2.0')
    const position = json.accessors[0]
    const color = json.accessors[2]
    const indices = json.accessors[3]
    assert.equal(position.type, 'VEC3')
    assert.equal(position.componentType, 5126)
    assert.equal(color.type, 'VEC4')
    assert.equal(color.componentType, 5121)
    assert.equal(color.normalized, true)
    assert.equal(indices.componentType, 5123)
    assert.equal(indices.count % 3, 0, `${child.content.uri}: 索引数必须是 3 的倍数`)
    assert(indices.count / 3 === (Math.sqrt(position.count) - 1) ** 2 * 2, `${child.content.uri}: 三角形数应与网格一致`)
    tileVertices += position.count
    // 索引不能越界，位置必须在包围盒内
    const indexView = json.bufferViews[indices.bufferView]
    const indexData = new Uint16Array(bin.buffer, bin.byteOffset + indexView.byteOffset, indices.count)
    let maxIndex = 0
    for (const value of indexData) maxIndex = Math.max(maxIndex, value)
    assert(maxIndex < position.count, `${child.content.uri}: 索引 ${maxIndex} 超出顶点数 ${position.count}`)
    for (const [min, max] of [[position.min, position.max]]) {
        assert(min[0] <= max[0] && min[1] <= max[1] && min[2] <= max[2])
        assert(Math.abs(min[1] - child.boundingVolume.box[1] + child.boundingVolume.box[7]) < 2, `${child.content.uri}: 包围体与顶点范围不一致`)
    }
    assert(position.min[1] >= -120 && position.max[1] <= 400, `${child.content.uri}: 高程超出示意范围`)
    // 抽查一个顶点：瓦片必须来自同一张地形场，不能是手工拼的假网格。
    const positionView = json.bufferViews[position.bufferView]
    const vertex = new Float32Array(bin.buffer, bin.byteOffset + positionView.byteOffset, position.count * 3)
    const sampleIndex = Math.floor(position.count / 3) * 3
    const [vx, vy, vz] = [vertex[sampleIndex], vertex[sampleIndex + 1], vertex[sampleIndex + 2]]
    assert(Math.abs(vy - terrainHeight(vx, vz)) < 1e-3, `${child.content.uri}: 顶点高程与地形场不一致`)
}
assert(tileVertices === 16 * 64 * 64, `总顶点数异常：${tileVertices}`)

const tilesMeta = await readJson('synthetic-terrain/meta.json')
assert.equal(tilesMeta.simulated, true)
assert.equal(tilesMeta.tiles, 16)
assert.match(tilesMeta.label, /合成 3D Tiles/)

console.log(`generated-assets: ${splatMeta.count} 个高斯点贴合地形（偏差 ${maxError.toFixed(3)}），16 个 GLB 瓦片/${tileVertices} 顶点，均标注为合成资产`)
