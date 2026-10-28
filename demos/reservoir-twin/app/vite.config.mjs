import { existsSync } from 'node:fs'
import { createRequire } from 'node:module'
import { join } from 'node:path'
import { fileURLToPath, URL } from 'node:url'

const appRoot = fileURLToPath(new URL('.', import.meta.url))
const repoRoot = fileURLToPath(new URL('../../..', import.meta.url))

function resolveModules() {
  const candidates = [
    process.env.TVT_NODE_MODULES,
    join(appRoot, 'node_modules'),
    join(repoRoot, 'reference/04-frontend3d/three-vue-tres/node_modules'),
  ].filter(Boolean)
  for (const dir of candidates) {
    if (existsSync(join(dir, 'vite/package.json')) && existsSync(join(dir, 'vue/package.json'))) return dir
  }
  throw new Error(
    '未找到三维构建依赖。请在 demos/reservoir-twin/app 执行 npm install，或用 TVT_NODE_MODULES 指向已安装 three/vue/@tresjs 的 node_modules。',
  )
}

const modules = resolveModules()
const requireFromModules = createRequire(join(modules, 'vite/package.json'))
const vue = requireFromModules('@vitejs/plugin-vue')

export default {
  root: appRoot,
  base: '/twin-app/',
  plugins: [vue()],
  resolve: {
    dedupe: ['vue', 'three'],
    alias: [
      { find: /^three\/addons\/(.*)$/, replacement: join(modules, 'three/examples/jsm/$1') },
      { find: /^three$/, replacement: join(modules, 'three/build/three.module.js') },
      { find: /^vue$/, replacement: join(modules, 'vue/dist/vue.runtime.esm-bundler.js') },
      { find: /^@tresjs\/core$/, replacement: join(modules, '@tresjs/core') },
      { find: /^@tresjs\/cientos$/, replacement: join(modules, '@tresjs/cientos') },
    ],
  },
  build: {
    outDir: process.env.TWIN_OUT_DIR || join(repoRoot, 'platform/app/static/twin'),
    emptyOutDir: true,
    assetsDir: 'assets',
    sourcemap: false,
    target: 'es2020',
    chunkSizeWarningLimit: 2500,
  },
}
