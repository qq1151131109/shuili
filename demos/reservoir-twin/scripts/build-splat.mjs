#!/usr/bin/env node
/**
 * 生成“合成 3DGS 底板”：按场景地形高程采样成 .splat 高斯点云。
 *
 * 资产由本项目自生成，不是无人机航拍重建，也不代表现场实景；画面里必须标注
 * “合成 3DGS（非航拍）”。输出确定性：同一份地形永远得到同一个文件，便于入库复核。
 *
 * 用法：node demos/reservoir-twin/scripts/build-splat.mjs [输出目录]
 */
import { mkdir, writeFile } from 'node:fs/promises'
import { dirname, resolve } from 'node:path'
import { fileURLToPath } from 'node:url'
import { TERRAIN_BOUNDS } from '../common/terrainField.js'
import { sampleGrid } from './lib/terrain-assets.mjs'

const here = dirname(fileURLToPath(import.meta.url))
const outDir = resolve(process.argv[2] || resolve(here, '../../../platform/app/static/twin-assets'))
const outFile = resolve(outDir, 'synthetic-valley.splat')
const metaFile = resolve(outDir, 'synthetic-valley.json')

const BOUNDS = TERRAIN_BOUNDS
// 粗采样铺满全域，近坝区再加密一层；水下（库区）不铺点，水面由水面网格表达。
const coarse = sampleGrid({
    minX: BOUNDS.minX + 20, maxX: BOUNDS.maxX - 20,
    minZ: BOUNDS.minZ + 20, maxZ: BOUNDS.maxZ - 20,
    columns: 213, rows: 250, jitter: 0.7,
    skip: (x, z, y) => y < -8 && z < 40,
})
const fine = sampleGrid({
    minX: -340, maxX: 340, minZ: -300, maxZ: 260,
    columns: 141, rows: 121, jitter: 0.8,
    skip: (x, z, y) => y < -8 && z < 40,
})
const points = [...coarse, ...fine]

const buffer = Buffer.alloc(points.length * 32)
points.forEach((point, index) => {
    const base = index * 32
    buffer.writeFloatLE(point.x, base)
    buffer.writeFloatLE(point.y, base + 4)
    buffer.writeFloatLE(point.z, base + 8)
    // 扁平高斯：水平 sigma 略大于采样间距，保证相邻点互相搭接；
    // 偏小会在斜视时露出背景条带（看着像白色噪点），偏大又会糊成一团。
    const sigma = Math.max(2.6, Math.min(point.stepX, point.stepZ) * 0.95)
    buffer.writeFloatLE(sigma, base + 12)
    buffer.writeFloatLE(sigma * 0.55, base + 16)
    buffer.writeFloatLE(sigma, base + 20)
    buffer.writeUInt8(point.color[0], base + 24)
    buffer.writeUInt8(point.color[1], base + 25)
    buffer.writeUInt8(point.color[2], base + 26)
    buffer.writeUInt8(255, base + 27)
    // 单位四元数 (w, x, y, z) → 0..255
    buffer.writeUInt8(255, base + 28)
    buffer.writeUInt8(128, base + 29)
    buffer.writeUInt8(128, base + 30)
    buffer.writeUInt8(128, base + 31)
})

await mkdir(outDir, { recursive: true })
await writeFile(outFile, buffer)
await writeFile(
    metaFile,
    `${JSON.stringify({
        format: 'antimatter15-splat',
        generator: 'shuili synthetic terrain sampler v1',
        kind: '3dgs',
        count: points.length,
        bounds: BOUNDS,
        generated_from: 'demos/reservoir-twin/common/terrainField.js',
        label: '合成 3DGS 底板（非航拍重建）',
        simulated: true,
        replaces_terrain: true,
        note: '按示意地形高程采样生成的高斯点云，不是无人机航拍或倾斜摄影成果，位置与比例仅用于演示。',
        license: '本项目自生成，可随离线包分发',
    }, null, 2)}\n`,
    'utf8',
)
console.log(`splat: ${points.length} 个高斯点 → ${outFile} (${(buffer.length / 1024 / 1024).toFixed(2)} MB)`)
