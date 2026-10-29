import assert from 'node:assert/strict'
import { readFile } from 'node:fs/promises'
import { createRequire } from 'node:module'
import { resolve, dirname } from 'node:path'
import { fileURLToPath, pathToFileURL } from 'node:url'

const root = fileURLToPath(new URL('../', import.meta.url))
const require = createRequire(new URL('../../../reference/04-frontend3d/three-vue-tres/package.json', import.meta.url))
const cache = new Map()
async function moduleURL(file) {
  if (cache.has(file)) return cache.get(file)
  let source = await readFile(file, 'utf8')
  for (const [, specifier] of [...source.matchAll(/from\s+['"]([^'"]+)['"]/g)]) {
    let dependency = resolve(dirname(file), specifier)
    if (!dependency.endsWith('.js')) dependency += '.js'
    const url = specifier.startsWith('.') ? await moduleURL(dependency) : pathToFileURL(require.resolve(specifier)).href
    source = source.replaceAll(`'${specifier}'`, JSON.stringify(url)).replaceAll(`"${specifier}"`, JSON.stringify(url))
  }
  const url = `data:text/javascript;base64,${Buffer.from(source).toString('base64')}`
  cache.set(file, url)
  return url
}
const load = async file => import(await moduleURL(resolve(root, file)))

const { layoutExtraStations, faceY } = await load('common/stationLayout.js')
const { mergeSnapshot } = await load('common/platformAdapter.js')
const { STATION_ANCHORS } = await load('data/stations.js')
const { terrainHeight, TERRAIN_BOUNDS, SCENE } = await load('common/terrain.js')

const sample = [
  { id: 'p2', metric: 'water_level', name: '上游水位站' },
  { id: 'p9', metric: 'water_level', name: '溢洪道水尺' },
  { id: 'p10', metric: 'water_level', name: '放水涵洞水尺' },
  { id: 'p4', metric: 'pore_pressure', name: '渗压计1' },
  { id: 'p5', metric: 'pore_pressure', name: '渗压计2' },
  { id: 'p18', metric: 'pore_pressure', name: '渗压计3' },
  { id: 'p11', metric: 'rainfall', name: '库区雨量站' },
  { id: 'p12', metric: 'rainfall', name: '下游雨量站' },
  { id: 'p19', metric: 'gate', name: '2 号孔闸门' },
  { id: 'p20', metric: 'gate', name: '3 号孔闸门' },
  { id: 'p21', metric: 'gate_load', name: '1 号孔启闭机荷重' },
  { id: 'p6', metric: 'displacement', name: 'GNSS变形监测' },
  { id: 'p13', metric: 'flow', name: '出库流量站' },
  { id: 'p7', metric: 'video', name: '坝顶视频监控' },
]

const placed = layoutExtraStations(sample)

assert.equal(placed.length, sample.length, '每个额外测站都要有位置，不能丢弃')
assert(placed.every((item) => item.tier === 'extra'), '额外测站标记 tier=extra')

for (const item of placed) {
  const { x, y, z, labelOffset } = item.layout
  assert(Number.isFinite(x) && Number.isFinite(y) && Number.isFinite(z), `${item.name} 位置必须是有限数`)
  assert(x > TERRAIN_BOUNDS.minX && x < TERRAIN_BOUNDS.maxX, `${item.name} x 超出场景范围：${x}`)
  assert(z > TERRAIN_BOUNDS.minZ && z < TERRAIN_BOUNDS.maxZ, `${item.name} z 超出场景范围：${z}`)
  assert(Array.isArray(labelOffset) && labelOffset.length === 3, `${item.name} 需要 3 维标签偏移`)
}

// 额外测站之间不能重叠到看不清；同一类型至少间隔 6 个单位。
for (let i = 0; i < placed.length; i += 1) {
  for (let j = i + 1; j < placed.length; j += 1) {
    const a = placed[i].layout
    const b = placed[j].layout
    assert(Math.hypot(a.x - b.x, a.z - b.z) >= 6, `${placed[i].name} 与 ${placed[j].name} 布点重叠`)
  }
}

// 额外测站不能压在固定锚点的选址上。
for (const item of placed) {
  for (const [id, anchor] of Object.entries(STATION_ANCHORS)) {
    const d = Math.hypot(item.layout.x - anchor.x, item.layout.z - anchor.z)
    assert(d >= 6, `${item.name} 与固定锚点 ${id} 重叠：${d.toFixed(1)}`)
  }
}

// 水位类跟随水面，不固定在初始高度。
const dynamic = Object.fromEntries(placed.map((item) => [item.name, item.layout.dynamicY]))
assert.equal(dynamic['上游水位站'], 'water')
assert.equal(dynamic['溢洪道水尺'], 'water')

// 地面类测站落在实际地形上，不悬空也不埋进地里。
for (const item of placed.filter((entry) => ['rainfall', 'flow'].includes(entry.metric))) {
  const expected = terrainHeight(item.layout.x, item.layout.z) + 1.5
  assert(Math.abs(item.layout.y - expected) < 1e-6, `${item.name} 未贴地：${item.layout.y} vs ${expected}`)
}

// 坡面类测站按下游坝坡公式取高，且始终高于坝脚。
for (const item of placed.filter((entry) => entry.metric === 'pore_pressure')) {
  assert(Math.abs(item.layout.y - faceY(item.layout.z)) < 1e-6, `${item.name} 未落在坝坡上`)
  assert(item.layout.y > 0.8, `${item.name} 高度越界：${item.layout.y}`)
}
assert(faceY(86) > faceY(94), '坝坡高度应随 z 增大而降低')

// 顺序稳定：同一批输入重复计算，位置不变。
const again = layoutExtraStations(sample)
assert.deepEqual(again.map((item) => item.layout), placed.map((item) => item.layout), '布点必须稳定，避免每帧跳动')

// 超过预设空位时仍能给出有限、互不重叠的环状位置。
const overflow = layoutExtraStations(Array.from({ length: 8 }, (_, index) => ({ id: `x${index}`, metric: 'gate', name: `闸门${index}` })))
assert.equal(overflow.length, 8)
assert(overflow.every((item) => Number.isFinite(item.layout.x) && Number.isFinite(item.layout.z)))
const unique = new Set(overflow.map((item) => `${item.layout.x.toFixed(2)},${item.layout.z.toFixed(2)}`))
assert.equal(unique.size, 8, '溢出空位不能重复')

console.log(`station-layout: ${placed.length} 个额外测站布点通过；动态水位 2 项，贴地 ${placed.filter((e) => ['rainfall', 'flow'].includes(e.metric)).length} 项，坡面 ${placed.filter((e) => e.metric === 'pore_pressure').length} 项`)

// 适配器必须把 metric 带到额外测站上，否则布点会全部退回默认位置（曾经踩过）。
const demo = [{ id: 'level', name: '库水位站', code: 'D1', decimals: 2 }]
const merged = mergeSnapshot({
  site: { id: 1 },
  stations: [
    { id: 1, metric: 'water_level', name: '上游水位站', code: 'W1', unit: 'm', decimals: 2, value: 184.2, series: [], tone: 'normal', data_age_minutes: 3, expected_interval_minutes: 10 },
    { id: 9, metric: 'water_level', name: '溢洪道水尺', code: 'W2', unit: 'm', decimals: 2, value: null, series: [], tone: 'normal' },
    { id: 11, metric: 'rainfall', name: '库区雨量站', code: 'R1', unit: 'mm', decimals: 1, value: 0, series: [], tone: 'normal' },
    { id: 19, metric: 'gate', name: '2 号孔闸门', code: 'G2', unit: '%', decimals: 0, value: 41, series: [], tone: 'normal' },
  ],
}, demo)
assert.equal(merged.extraStations.length, 3, '额外测站不能丢')
assert(merged.extraStations.every((item) => item.metric), '额外测站必须保留 metric')
const mergedPlaced = layoutExtraStations(merged.extraStations)
const gate = mergedPlaced.find((item) => item.metric === 'gate')
const rain = mergedPlaced.find((item) => item.metric === 'rainfall')
assert.equal(gate.layout.y, SCENE.dam.crestY + 3, '闸门额外测站应落在启闭机高度')
assert(Math.abs(rain.layout.y - (terrainHeight(rain.layout.x, rain.layout.z) + 1.5)) < 1e-6, '雨量额外测站应贴地，不能退到坝顶')
assert(rain.layout.y !== gate.layout.y, '不同类别不能共用同一默认布点')
const noValue = merged.extraStations.find((item) => item.name === '溢洪道水尺')
assert.equal(noValue.text, '—', '无读数显示破折号')
assert.equal(noValue.tone, 'stale', '无读数按灰态显示')
assert.equal(merged.stations[0].name, '上游水位站', '主测点名称以平台为准')
assert.equal(merged.stations[0].platformId, 1, '主测点保留平台站 id')
console.log('station-layout: 适配器保留 metric、无数据走灰态、主测点用平台站名')

// 平台测站是分批到的；只在挂载时建一次标记，会让列表有、场景没有。
const worldSource = await readFile(new URL('../components/world/ReservoirWorld.vue', import.meta.url), 'utf8')
assert(/function syncStations\(\)/.test(worldSource), 'ReservoirWorld 需要增量同步测站')
assert(/watch\(\(\) => props\.stations, syncStations/.test(worldSource), '测站变化必须重新同步标记')
assert(!/buildStations\(\)/.test(worldSource), '不能退回只在挂载时建一次标记')


