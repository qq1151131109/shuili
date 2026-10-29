#!/usr/bin/env node
/**
 * 生成“合成 3D Tiles 底板”：把示意地形切成 tileset.json + 4×4 个 GLB 瓦片。
 *
 * 目的是验证平台能读 3D Tiles 1.1（tileset.json、box 包围体、逐瓦片 GLB 载荷、
 * 按视距细化），而不是伪造测绘成果；瓦片全部由本项目地形场导出，页面必须标注
 * “合成 3D Tiles（非测绘）”。
 *
 * 用法：node demos/reservoir-twin/scripts/build-tiles.mjs [输出目录]
 */
import { mkdir, writeFile } from 'node:fs/promises'
import { dirname, resolve } from 'node:path'
import { fileURLToPath } from 'node:url'
import { TERRAIN_BOUNDS, terrainHeight } from '../common/terrainField.js'
import { colorAt, normalAt } from './lib/terrain-assets.mjs'

const here = dirname(fileURLToPath(import.meta.url))
const outDir = resolve(process.argv[2] || resolve(here, '../../../platform/app/static/twin-assets/synthetic-terrain'))
const TILES = 4
const GRID = 64

function buildGlb(json, bin) {
    const jsonBuf = Buffer.from(JSON.stringify(json), 'utf8')
    const jsonPad = Buffer.alloc((4 - (jsonBuf.length % 4)) % 4, 0x20)
    const jsonChunk = Buffer.concat([jsonBuf, jsonPad])
    const binPad = Buffer.alloc((4 - (bin.length % 4)) % 4, 0)
    const binChunk = Buffer.concat([bin, binPad])
    const total = 12 + 8 + jsonChunk.length + 8 + binChunk.length
    const header = Buffer.alloc(12)
    header.writeUInt32LE(0x46546c67, 0)
    header.writeUInt32LE(2, 4)
    header.writeUInt32LE(total, 8)
    const jsonHeader = Buffer.alloc(8)
    jsonHeader.writeUInt32LE(jsonChunk.length, 0)
    jsonHeader.writeUInt32LE(0x4e4f534a, 4)
    const binHeader = Buffer.alloc(8)
    binHeader.writeUInt32LE(binChunk.length, 0)
    binHeader.writeUInt32LE(0x004e4942, 4)
    return Buffer.concat([header, jsonHeader, jsonChunk, binHeader, binChunk])
}

function pad4(buffer) {
    const pad = (4 - (buffer.length % 4)) % 4
    return pad ? Buffer.concat([buffer, Buffer.alloc(pad)]) : buffer
}

function buildTile({ minX, maxX, minZ, maxZ }) {
    const positions = new Float32Array(GRID * GRID * 3)
    const normals = new Float32Array(GRID * GRID * 3)
    const colors = new Uint8Array(GRID * GRID * 4)
    const stepX = (maxX - minX) / (GRID - 1)
    const stepZ = (maxZ - minZ) / (GRID - 1)
    let minY = Infinity
    let maxY = -Infinity
    for (let j = 0; j < GRID; j += 1) {
        for (let i = 0; i < GRID; i += 1) {
            const index = j * GRID + i
            const x = minX + i * stepX
            const z = minZ + j * stepZ
            const y = terrainHeight(x, z)
            minY = Math.min(minY, y)
            maxY = Math.max(maxY, y)
            positions.set([x, y, z], index * 3)
            normals.set(normalAt(x, z), index * 3)
            const color = colorAt(x, z, y)
            colors.set([color[0], color[1], color[2], 255], index * 4)
        }
    }
    const indices = new Uint16Array((GRID - 1) * (GRID - 1) * 6)
    let offset = 0
    for (let j = 0; j < GRID - 1; j += 1) {
        for (let i = 0; i < GRID - 1; i += 1) {
            const a = j * GRID + i
            const b = a + 1
            const c = a + GRID
            const d = c + 1
            // 逆时针朝上，和 three 的正面一致
            indices.set([a, c, b, b, c, d], offset)
            offset += 6
        }
    }

    const views = []
    const chunks = []
    let byteOffset = 0
    const pushView = (data, target) => {
        const buffer = pad4(Buffer.from(data.buffer, data.byteOffset, data.byteLength))
        const view = { buffer: 0, byteOffset, byteLength: data.byteLength, target }
        views.push(view)
        chunks.push(buffer)
        byteOffset += buffer.length
        return views.length - 1
    }
    const positionView = pushView(positions, 34962)
    const normalView = pushView(normals, 34962)
    const colorView = pushView(colors, 34962)
    const indexView = pushView(indices, 34963)

    const json = {
        asset: { version: '2.0', generator: 'shuili synthetic terrain exporter v1' },
        scene: 0,
        scenes: [{ nodes: [0] }],
        nodes: [{ mesh: 0, name: 'synthetic-terrain' }],
        meshes: [{ primitives: [{ attributes: { POSITION: 0, NORMAL: 1, COLOR_0: 2 }, indices: 3, material: 0, mode: 4 }] }],
        materials: [{
            name: 'terrain-vertex-color',
            pbrMetallicRoughness: { baseColorFactor: [1, 1, 1, 1], metallicFactor: 0, roughnessFactor: 0.95 },
            doubleSided: false,
        }],
        accessors: [
            {
                bufferView: positionView, componentType: 5126, count: GRID * GRID, type: 'VEC3',
                min: [minX, minY, minZ], max: [maxX, maxY, maxZ],
            },
            { bufferView: normalView, componentType: 5126, count: GRID * GRID, type: 'VEC3' },
            { bufferView: colorView, componentType: 5121, normalized: true, count: GRID * GRID, type: 'VEC4' },
            { bufferView: indexView, componentType: 5123, count: indices.length, type: 'SCALAR' },
        ],
        bufferViews: views,
        buffers: [{ byteLength: byteOffset }],
    }
    const bin = Buffer.concat(chunks)
    return { glb: buildGlb(json, bin), minY, maxY }
}

const spanX = (TERRAIN_BOUNDS.maxX - TERRAIN_BOUNDS.minX) / TILES
const spanZ = (TERRAIN_BOUNDS.maxZ - TERRAIN_BOUNDS.minZ) / TILES
const children = []
let totalBytes = 0
let globalMinY = Infinity
let globalMaxY = -Infinity

await mkdir(outDir, { recursive: true })
for (let row = 0; row < TILES; row += 1) {
    for (let column = 0; column < TILES; column += 1) {
        const minX = TERRAIN_BOUNDS.minX + column * spanX
        const maxX = minX + spanX
        const minZ = TERRAIN_BOUNDS.minZ + row * spanZ
        const maxZ = minZ + spanZ
        const { glb, minY, maxY } = buildTile({ minX, maxX, minZ, maxZ })
        globalMinY = Math.min(globalMinY, minY)
        globalMaxY = Math.max(globalMaxY, maxY)
        const uri = `tile-${row}-${column}.glb`
        await writeFile(resolve(outDir, uri), glb)
        totalBytes += glb.length
        children.push({
            boundingVolume: {
                box: [
                    (minX + maxX) / 2, (minY + maxY) / 2, (minZ + maxZ) / 2,
                    (maxX - minX) / 2, 0, 0,
                    0, Math.max((maxY - minY) / 2, 1), 0,
                    0, 0, (maxZ - minZ) / 2,
                ],
            },
            geometricError: 0,
            refine: 'ADD',
            content: { uri },
        })
    }
}

const tileset = {
    asset: {
        version: '1.1',
        generator: 'shuili synthetic terrain exporter v1',
        extras: {
            kind: 'synthetic-terrain',
            label: '合成 3D Tiles 底板（非测绘）',
            simulated: true,
            replaces_terrain: true,
            note: '由示意地形场切分导出，用于验证 3D Tiles 读取链路，不是倾斜摄影或测绘成果。',
        },
    },
    geometricError: 512,
    root: {
        boundingVolume: {
            box: [
                0, (globalMinY + globalMaxY) / 2, (TERRAIN_BOUNDS.minZ + TERRAIN_BOUNDS.maxZ) / 2,
                (TERRAIN_BOUNDS.maxX - TERRAIN_BOUNDS.minX) / 2, 0, 0,
                0, Math.max((globalMaxY - globalMinY) / 2, 1), 0,
                0, 0, (TERRAIN_BOUNDS.maxZ - TERRAIN_BOUNDS.minZ) / 2,
            ],
        },
        geometricError: 512,
        refine: 'REPLACE',
        children,
    },
}
await writeFile(resolve(outDir, 'tileset.json'), `${JSON.stringify(tileset, null, 2)}\n`, 'utf8')
await writeFile(
    resolve(outDir, 'meta.json'),
    `${JSON.stringify({
        format: '3D Tiles 1.1',
        generator: 'shuili synthetic terrain exporter v1',
        tiles: children.length,
        grid_per_tile: GRID,
        bytes: totalBytes,
        bounds: TERRAIN_BOUNDS,
        label: '合成 3D Tiles 底板（非测绘）',
        simulated: true,
        license: '本项目自生成，可随离线包分发',
    }, null, 2)}\n`,
    'utf8',
)
console.log(`3D Tiles: ${children.length} 个瓦片 → ${outDir} (${(totalBytes / 1024 / 1024).toFixed(2)} MB)`)
