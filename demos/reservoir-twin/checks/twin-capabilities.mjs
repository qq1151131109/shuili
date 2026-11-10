// 静态核对“模拟数据六大项”里已落地部分的接线与诚实边界：
// 模拟视频源、3DGS / 3D Tiles 合成底板、洪水演进、闸门控制沙盘。
// 只读源码，不做浏览器视觉判断。
import assert from 'node:assert/strict'
import { readFile } from 'node:fs/promises'

const read = (path) => readFile(new URL(path, import.meta.url), 'utf8')
const [page, world, site, camera, tools, floodPanel, sandboxPanel, twinApi, floodService, sandboxService] = await Promise.all([
    '../pages/reservoir.vue',
    '../components/world/ReservoirWorld.vue',
    '../data/site.js',
    '../components/hud/CameraPanel.vue',
    '../components/hud/ToolsPanel.vue',
    '../components/hud/FloodPanel.vue',
    '../components/hud/SandboxPanel.vue',
    '../../../platform/app/api/twin.py',
    '../../../platform/app/services/flood.py',
    '../../../platform/app/services/control_sandbox.py',
].map(read))

/* 1. 模拟视频源：平台返回带 simulated 标记的来源，前端不自己编地址 */
assert.match(twinApi, /def _video_sources/)
assert.match(twinApi, /"simulated": bool\(preview\)/)
assert.match(twinApi, /"label": "演示回放"/)
assert.match(twinApi, /"video_sources": _video_sources/)
assert.match(twinApi, /不拿回放冒充直播/)
assert.match(page, /videoSources\.value = Array\.isArray\(context\.video_sources\)/)
assert.match(page, /simulatedNote: item\.simulated \? '同源演示回放'/)
assert.doesNotMatch(camera, /camera-simulated/)
assert.doesNotMatch(camera, /模拟\/回放源/)
assert.doesNotMatch(site, /cameras:\s*\[\s*\{/, '站点配置不能内置视频地址冒充现场')

/* 2. 合成底板：3DGS 与 3D Tiles 都由站点配置声明，并且标明合成 */
assert.match(site, /id: '3dgs'/)
assert.match(site, /id: 'tiles'/)
assert.match(site, /synthetic-valley\.splat/)
assert.match(site, /synthetic-terrain\/tileset\.json/)
assert.equal((site.match(/simulated: true/g) || []).length >= 2, true)
assert.match(site, /非航拍重建/)
assert.match(site, /非测绘/)

/* 3. 三维侧：Spark 按需加载、合成底板替代地形、洪水层按到达时间推进 */
assert.match(world, /await import\('\.\.\/\.\.\/vendor\/spark\.module\.js'\)/)
assert.match(world, /new SparkRenderer\(\{ renderer: instance \}\)/)
assert.match(world, /function setTerrainReplaced/)
assert.match(world, /baseLayerGroup\?\.userData\?\.splatMesh\?\.dispose\?\.\(\)/)
assert.match(world, /flood-propagation-illustrative/)
assert.match(world, /uArrival/)
assert.match(world, /smoothstep\(arrival, arrival \+ 1\.5, uTimeMin\)/, '未到达的断面不能提前画水')
assert.match(world, /if \(cellY > stageY - 0\.02\) discard/, '淹没范围必须和本地高程求交')

/* 4. 洪水演进：模型在后端，前端只叠地形；结果明确不可用于决策 */
assert.match(floodService, /simulated.*True/s)
assert.match(floodService, /简化运动波/)
assert.doesNotMatch(floodService, /结果不用于转移安置/)
assert.match(twinApi, /@router\.get\("\/flood"\)/)
assert.match(page, /loadTwinFlood/)
assert.match(page, /:flood="floodProp"/)
assert.doesNotMatch(floodPanel, /不是实测淹没线/)
assert.match(floodPanel, /decision_note/)

/* 5. 控制沙盘：只推演，不写库、不下发 */
assert.match(sandboxService, /"dispatched": False/)
assert.match(sandboxService, /"command_id": None/)
assert.match(sandboxService, /不生成调度指令，不下发闸门/)
assert.doesNotMatch(sandboxService, /db\.commit|db\.add\(|db\.delete\(/, '沙盘不能写数据库')
assert.match(twinApi, /control\/rehearse/)
assert.match(page, /loadTwinControlSandbox/)
assert.match(page, /未下发指令/)
assert.match(sandboxPanel, /未下发/)
assert.match(sandboxPanel, /不生成调度指令、不下发闸门、不写监测主链/)

/* 6. 工具面板能切换底板，并把“合成资产”写在状态里 */
assert.match(tools, /select-base-layer/)
assert.match(tools, /合成资产/)
assert.match(tools, /3DGS/)
assert.match(page, /:base-layer="baseLayerConfig"/)
assert.match(page, /:base-layer-options="baseLayerOptions"/)

console.log('twin-capabilities: 模拟视频源、3DGS/3D Tiles 合成底板、洪水演进、控制沙盘接线与“非现场/不下发”标注通过')
