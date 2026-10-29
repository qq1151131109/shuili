// 离线检查：node checks/camera-binding.mjs。不启动构建、服务器、浏览器或真实网络。
//
// 回归背景（2026-10-29）：`<TresPerspectiveCamera :position="[350, 245, 445]" />` 里的数组字面量
// 每次重渲染都会新建一个数组，三维渲染器把它当成新位置重新写进相机，和飞行动画抢控制权。
// 大屏时钟每 250ms 刷新一次，于是点水尺/巡航后镜头被反复拉回远景，看起来像"点不动、切不过去"。
// 相机落点必须绑定稳定引用（模块级常量），否则定向机位随时可能被下一次重渲染打断。
import assert from 'node:assert/strict'
import { readFile } from 'node:fs/promises'
import { createRequire } from 'node:module'

const require = createRequire(new URL('../../../reference/04-frontend3d/three-vue-tres/package.json', import.meta.url))
const compiler = require('@vue/compiler-sfc')

const filename = '../pages/reservoir.vue'
const source = await readFile(new URL(filename, import.meta.url), 'utf8')
const { descriptor, errors } = compiler.parse(source, { filename })
assert.deepEqual(errors, [], 'reservoir.vue 解析失败')

const script = compiler.compileScript(descriptor, { id: filename })
const template = compiler.compileTemplate({
    source: descriptor.template.content,
    filename,
    id: filename,
    compilerOptions: { bindingMetadata: script.bindings },
})
assert.deepEqual(template.errors, [], '模板编译失败')

// 编译产物里，绑定到 setup 常量会是 $setup.xxx；写成数组字面量则直接出现 position: [。
const cameraNode = template.code.match(/_createVNode\(_component_TresPerspectiveCamera,\s*\{[^}]*\}/)?.[0] ?? ''
assert(cameraNode, '模板里找不到 TresPerspectiveCamera')
assert(
    !/position:\s*\[/.test(cameraNode),
    `相机 position 不能写数组字面量（每次重渲染都会把镜头拉回初始点）：${cameraNode.replace(/\s+/g, ' ')}`,
)
assert(
    /position:\s*\$setup\.initialCameraPosition/.test(cameraNode),
    `相机 position 应绑定模块级常量 initialCameraPosition：${cameraNode.replace(/\s+/g, ' ')}`,
)

// 常量必须是普通 const 数组，不能是 ref/computed/reactive（响应式包装同样会触发重复写入）。
const initialCamera = script.content.match(/^const initialCameraPosition = \[[^\]]+\]$/m)?.[0] ?? ''
assert(initialCamera, 'initialCameraPosition 必须声明为模块级普通 const 数组')

// OrbitControls 的 target 同理：写成字面量会在重渲染时把绕行中心拽回初始点。
const controlsNode = template.code.match(/_createVNode\(_?[^,]*OrbitControls[^,]*,\s*\{[^}]*\}/)?.[0] ?? ''
assert(controlsNode, '模板里找不到 OrbitControls')
assert(!/target:\s*\[/.test(controlsNode), 'OrbitControls 的 target 不能写数组字面量')

console.log('通过：相机初始位置与绕行中心绑定稳定引用，重渲染不会重置镜头。')
