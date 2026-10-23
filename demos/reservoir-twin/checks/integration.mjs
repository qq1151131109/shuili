import assert from 'node:assert/strict'
import { readFile, readdir } from 'node:fs/promises'
import { createRequire } from 'node:module'
import { spawnSync } from 'node:child_process'
import { fileURLToPath, pathToFileURL } from 'node:url'
import { resolve, dirname } from 'node:path'

const root = fileURLToPath(new URL('../', import.meta.url))
const require = createRequire(new URL('../../../reference/04-frontend3d/three-vue-tres/package.json', import.meta.url))
const compiler = require('@vue/compiler-sfc')
const THREE = await import(pathToFileURL(require.resolve('three')).href)
async function files(directory) {
    const entries = await readdir(directory, { withFileTypes: true })
    return (await Promise.all(entries.map(entry => entry.isDirectory() ? files(resolve(directory, entry.name)) : resolve(directory, entry.name)))).flat()
}
let components = 0
for (const filename of (await files(root)).filter(file => file.endsWith('.vue'))) {
    const source = await readFile(filename, 'utf8')
    const { descriptor, errors } = compiler.parse(source, { filename })
    assert.deepEqual(errors, [], filename)
    const script = compiler.compileScript(descriptor, { id: filename })
    const template = compiler.compileTemplate({ source: descriptor.template.content, filename, id: filename, compilerOptions: { bindingMetadata: script.bindings } })
    assert.deepEqual(template.errors, [], filename)
    for (const style of descriptor.styles.filter(style => !style.src)) {
        assert.deepEqual(compiler.compileStyle({ source: style.content, filename, id: filename, scoped: style.scoped }).errors, [], filename)
    }
    components += 1
}
for (const filename of (await files(root)).filter(file => file.endsWith('.js'))) {
    const source = await readFile(filename, 'utf8')
    const syntax = spawnSync(process.execPath, ['--input-type=module', '--check'], { input: source, encoding: 'utf8' })
    assert.equal(syntax.status, 0, `${filename}: ${syntax.stderr}`)
}

// Canvas drawing is stubbed for geometry checks; this does not verify the rendered image.
const gradient = { addColorStop() {} }
const context = new Proxy({ measureText: text => ({ width: String(text).length * 20 }), createImageData: (width, height) => ({ data: new Uint8ClampedArray(width * height * 4) }), createLinearGradient: () => gradient, createRadialGradient: () => gradient }, {
    get: (target, key) => target[key] ?? (() => {}),
    set: (target, key, value) => { target[key] = value; return true },
})
globalThis.document = { createElement: () => ({ width: 0, height: 0, getContext: () => context }) }
const modules = new Map()
async function moduleUrl(filename) {
    if (modules.has(filename)) return modules.get(filename)
    let source = await readFile(filename, 'utf8')
    const imports = [...source.matchAll(/from\s+['"]([^'"]+)['"]/g)]
    for (const [, specifier] of imports) {
        let target
        if (specifier.startsWith('.')) {
            let dependency = resolve(dirname(filename), specifier)
            if (!dependency.endsWith('.js')) dependency += '.js'
            target = await moduleUrl(dependency)
        } else target = pathToFileURL(require.resolve(specifier)).href
        source = source.replaceAll(`'${specifier}'`, JSON.stringify(target)).replaceAll(`"${specifier}"`, JSON.stringify(target))
    }
    const url = `data:text/javascript;base64,${Buffer.from(source).toString('base64')}`
    modules.set(filename, url)
    return url
}
const { createDam } = await import(await moduleUrl(resolve(root, 'common/dam.js')))
const dam = createDam()
assert(dam.group.isGroup && dam.gauge.isMesh)
assert.equal(dam.gauge.userData.yToElevation(dam.gauge.userData.elevationToY(184.2)), 184.2)
let meshes = 0
dam.group.updateMatrixWorld(true)
dam.group.traverse(object => {
    if (!object.geometry) return
    for (const attribute of Object.values(object.geometry.attributes)) {
        assert([...attribute.array].every(Number.isFinite), `${object.name}: invalid geometry`)
    }
    meshes += 1
})
const { STATION_ANCHORS } = await import(await moduleUrl(resolve(root, 'data/stations.js')))
for (const id of ['disp', 'dispRight', 'dispBench']) {
    const head = dam.instruments.byId[id].head.getWorldPosition(new THREE.Vector3())
    const anchor = STATION_ANCHORS[id]
    assert(head.distanceTo(new THREE.Vector3(anchor.x, anchor.y, anchor.z)) < 0.5, `${id}: head/anchor mismatch`)
}
const { createWeatherEffects } = await import(await moduleUrl(resolve(root, 'common/environment.js')))
const effects = createWeatherEffects({ mobile: true })
const camera = new THREE.PerspectiveCamera()
camera.position.set(350, 245, 445)
for (const condition of ['clear', 'cloudy', 'rain', 'snow']) {
    effects.update(0.016, { condition, isDay: false, intensity: 1, windSpeed: 15 }, camera)
    assert.equal(effects.group.children[0].visible, condition === 'rain')
    assert.equal(effects.group.children[1].visible, condition === 'snow')
    for (const child of effects.group.children) assert([...child.geometry.attributes.position.array].every(Number.isFinite))
}
const worldSource = await readFile(resolve(root, 'components/world/ReservoirWorld.vue'), 'utf8')
assert.match(worldSource, /marker\.sprite\.position\.set\(\.\.\.anchor\.labelOffset\)/)
assert.doesNotMatch(worldSource, /markerGroup\.position\.set\(\.\.\.anchor\.labelOffset\)/)
assert.match(worldSource, /gaugeLine\.position\.y = waterY/)
console.log(`通过：${components} 个 Vue SFC 与样式静态编译、插件 JS 语法、${meshes} 个坝体几何有限值、位移实体与锚点一致、雨雪粒子切换、水尺和标签接线。未执行浏览器或视觉验收。`)
