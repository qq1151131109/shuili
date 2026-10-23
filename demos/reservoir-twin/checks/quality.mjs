import assert from 'node:assert/strict'
import { readFile } from 'node:fs/promises'
import { createRequire } from 'node:module'

const read = (path) => readFile(new URL(path, import.meta.url), 'utf8')
const qualitySource = await read('../common/quality.js')
const { resolveQuality, AUTO_PIXEL_BUDGET } = await import(`data:text/javascript;base64,${Buffer.from(qualitySource).toString('base64')}`)

assert.equal(resolveQuality({ mode: 'auto', deviceDpr: 3, width: 390, height: 500 }).dpr, 2)
assert.equal(resolveQuality({ mode: 'balanced', deviceDpr: 3 }).dpr, 1.5)
assert.equal(resolveQuality({ mode: 'high', deviceDpr: 3 }).dpr, 2)
assert.equal(resolveQuality({ mode: 'high', deviceDpr: 1.25 }).dpr, 1.25)
assert.equal(resolveQuality({ mode: 'balanced', deviceDpr: 1 }).dpr, 1)
assert.equal(resolveQuality({ mode: 'invalid', deviceDpr: 2 }).mode, 'auto')
assert.equal(resolveQuality({ deviceDpr: NaN }).dpr, 1)
for (const width of [320, 390, 844, 1920, 2560, 7680]) {
    for (const height of [320, 500, 1080, 1440, 4320]) {
        for (const deviceDpr of [1, 1.25, 1.5, 2, 3]) {
            const result = resolveQuality({ deviceDpr, width, height })
            assert(result.dpr >= 1 && result.dpr <= Math.min(deviceDpr, 2))
            assert(result.estimatedPixels <= Math.max(AUTO_PIXEL_BUDGET, width * height))
            assert.deepEqual(result, resolveQuality({ deviceDpr, width, height }))
        }
    }
}

const cameraSource = await read('../components/hud/CameraPanel.vue')
// Exercise the component's pure URL gate without Vue or any network requests.
const inspectBody = cameraSource.match(/function inspectCamera\(camera\) \{[\s\S]*?\n\}\nconst cameraInfo/)[0].replace(/\nconst cameraInfo$/, '')
const inspectCamera = new Function('location', `${inspectBody}; return inspectCamera`)({ protocol: 'https:' })
for (const url of ['', 'rtsp://camera.local/live', 'rtsps://camera.local/live', 'javascript:alert(1)', 'file:///camera.mp4', '//camera.local/a.mp4', 'https://user:pass@camera.local/live.mp4', 'http://camera.local/a.mp4']) {
    assert.equal(inspectCamera({ url }).url, '', url)
}
assert.equal(inspectCamera({ url: 'https://camera.example/a.mp4' }).mime, 'video/mp4')
assert.equal(inspectCamera({ url: 'https://camera.example/a.webm?token=test' }).mime, 'video/webm')
assert.equal(inspectCamera({ url: 'https://camera.example/a.m3u8' }).mime, 'application/vnd.apple.mpegurl')
assert.equal(inspectCamera({ url: 'https://camera.example/live', type: 'hls' }).mime, 'application/vnd.apple.mpegurl')
assert.equal(inspectCamera({ url: 'https://camera.example/a.mp4', type: 'rtsp' }).url, '')
assert.equal(inspectCamera({ url: 'https://camera.example/live', type: 'webrtc' }).url, '')
assert.equal(inspectCamera({ url: 'https://camera.example/live', type: 'constructor' }).url, '')
assert.equal(inspectCamera({ url: 'https://camera.example/live', type: '__proto__' }).url, '')
assert.match(cameraSource, /controls playsinline preload="none" muted/)
assert.doesNotMatch(cameraSource.match(/<video\b[^>]*>/)[0], /\bautoplay\b/)
assert.match(cameraSource, /video\.pause\(\)[\s\S]*video\.removeAttribute\('src'\)[\s\S]*video\.load\(\)/)
assert.match(cameraSource, /onBeforeUnmount\(closeCamera\)/)

const pageSource = await read('../pages/reservoir.vue')
const cssSource = await read('../components/hud/reservoir.css')
assert.match(pageSource, /antialias: true/)
assert.match(pageSource, /:quality="quality"/)
assert.match(pageSource, /@view-gauge="selectStation\('level'\)"/)
assert.match(pageSource, /levelTarget: \[168, 190\]/)
assert.match(pageSource, /addEventListener\('orientationchange'/)
assert.match(pageSource, /removeEventListener\('orientationchange'/)
assert.doesNotMatch(cssSource, /position:\s*sticky|repeat\(6,|repeat\(3, 56px\)/)
assert.match(cssSource, /min-height: max\(54svh, 320px\)/)

const require = createRequire(import.meta.url)
let compiler
for (const path of ['@vue/compiler-sfc', '../../../reference/04-frontend3d/three-vue-tres/node_modules/@vue/compiler-sfc']) {
    try { compiler = require(path); break } catch { /* Optional existing dependency only. */ }
}
assert(compiler, '需要现有 @vue/compiler-sfc 运行静态编译检查；不会安装依赖或启动构建。')
for (const filename of ['../pages/reservoir.vue', ...['StationList', 'StationDetail', 'HudHeader', 'CameraPanel'].map(name => `../components/hud/${name}.vue`)]) {
    const source = await read(filename)
    const { descriptor, errors } = compiler.parse(source, { filename })
    assert.deepEqual(errors, [], filename)
    const script = compiler.compileScript(descriptor, { id: filename })
    const template = compiler.compileTemplate({ source: descriptor.template.content, filename, id: filename, compilerOptions: { bindingMetadata: script.bindings } })
    assert.deepEqual(template.errors, [], filename)
}
const style = compiler.compileStyle({ source: cssSource, filename: 'reservoir.css', id: 'quality-check' })
assert.deepEqual(style.errors, [])
console.log('通过：DPR 档位/预算/下限、尺寸确定性、视频 URL 与类型校验、手动加载与清理约束、移动滚动约束、5 个 Vue SFC 和 CSS 静态编译。')
