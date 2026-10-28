#!/usr/bin/env node
/**
 * 构建平台内嵌的三维孪生静态产物。
 *
 * 依赖 three / vue / @tresjs 的 node_modules：优先 TVT_NODE_MODULES，
 * 其次 demos/reservoir-twin/app/node_modules，最后本机 TvT 基座。
 * 产物写入 platform/app/static/twin，由 FastAPI 以 /twin-app/ 同源提供。
 */
import { existsSync } from 'node:fs'
import { spawnSync } from 'node:child_process'
import { join } from 'node:path'
import { fileURLToPath, URL } from 'node:url'

const appRoot = fileURLToPath(new URL('..', import.meta.url))
const repoRoot = fileURLToPath(new URL('../../..', import.meta.url))

const candidates = [
  process.env.TVT_NODE_MODULES,
  join(appRoot, 'app/node_modules'),
  join(repoRoot, 'reference/04-frontend3d/three-vue-tres/node_modules'),
].filter(Boolean)

const modules = candidates.find((dir) => existsSync(join(dir, 'vite/package.json')))
if (!modules) {
  console.error('未找到 vite/three/vue 依赖。请先在 demos/reservoir-twin/app 执行 npm install，或设置 TVT_NODE_MODULES。')
  process.exit(1)
}

const viteBin = join(modules, 'vite/bin/vite.js')
const result = spawnSync(process.execPath, [viteBin, 'build', '--config', join(appRoot, 'app/vite.config.mjs')], {
  stdio: 'inherit',
  env: { ...process.env, TVT_NODE_MODULES: modules },
})
process.exit(result.status ?? 1)
