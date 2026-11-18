import { createRequire } from 'node:module'
import { existsSync } from 'node:fs'
import { dirname, resolve } from 'node:path'
import { fileURLToPath } from 'node:url'

/**
 * 静态检查依赖解析：优先 demos/reservoir-twin/package.json（CI 用 npm ci 安装），
 * 其次本地参考目录；TWIN_DEPS_PACKAGE 可显式指定。
 * 这样 CI 不再依赖被 gitignore 的 reference/ 目录。
 */
const here = dirname(fileURLToPath(import.meta.url))
const candidates = [
    process.env.TWIN_DEPS_PACKAGE,
    resolve(here, '..', '..', 'package.json'),
    resolve(here, '..', '..', '..', '..', 'reference', '04-frontend3d', 'three-vue-tres', 'package.json'),
].filter(Boolean)

function usable(packageJson) {
    if (!packageJson || !existsSync(packageJson)) return false
    try {
        const probe = createRequire(packageJson)
        probe.resolve('vue')
        probe.resolve('@vue/compiler-sfc')
        probe.resolve('three')
        return true
    } catch {
        return false
    }
}

const chosen = candidates.find(usable)
if (!chosen) {
    throw new Error(
        '缺少 vue/@vue/compiler-sfc/three：请在 demos/reservoir-twin 执行 npm install，'
        + '或用 TWIN_DEPS_PACKAGE 指向已安装依赖的 package.json。',
    )
}

export const require = createRequire(chosen)
