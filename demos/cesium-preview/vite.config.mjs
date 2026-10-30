import { defineConfig } from 'vite'
import { cpSync, mkdirSync, readdirSync } from 'node:fs'
import { fileURLToPath } from 'node:url'

const outDir = fileURLToPath(new URL('../../platform/app/static/cesium-preview/', import.meta.url))
const cesium = fileURLToPath(new URL('./node_modules/cesium/Build/Cesium/', import.meta.url))
export default defineConfig({
  base: '/cesium-preview/',
  define: { CESIUM_BASE_URL: JSON.stringify('/cesium-preview/cesium/') },
  plugins: [{
    name: 'offline-cesium-runtime',
    closeBundle() {
      mkdirSync(`${outDir}/cesium`, { recursive: true })
      for (const dir of ['Workers', 'Assets', 'Widgets', 'ThirdParty']) {
        cpSync(`${cesium}/${dir}`, `${outDir}/cesium/${dir}`, { recursive: true })
      }
      cpSync(new URL('./THIRD-PARTY-NOTICES.txt', import.meta.url), `${outDir}/THIRD-PARTY-NOTICES.txt`)
      cpSync(new URL('./node_modules/cesium/LICENSE.md', import.meta.url), `${outDir}/cesium/LICENSE.md`)
      for (const name of ['ThirdParty.json', 'ThirdParty.extra.json']) {
        cpSync(new URL(`./node_modules/cesium/${name}`, import.meta.url), `${outDir}/cesium/${name}`)
      }
      // Preserve license/copyright texts of all installed dependencies with the offline release.
      const modules = fileURLToPath(new URL('./node_modules/', import.meta.url))
      function copyLicenses(dir, prefix = '') {
        for (const entry of readdirSync(dir, { withFileTypes: true })) {
          if (entry.name.startsWith('.')) continue
          const path = `${dir}/${entry.name}`
          if (entry.isDirectory() && entry.name.startsWith('@')) copyLicenses(path, `${entry.name}--`)
          else if (entry.isDirectory()) {
            for (const file of readdirSync(path)) {
              if (/^(license|notice|copying|copyright)([.-]|$)/i.test(file)) {
                const target = `${outDir}/cesium/licenses/${prefix}${entry.name}`
                mkdirSync(target, { recursive: true })
                cpSync(`${path}/${file}`, `${target}/${file}`, { recursive: true })
              }
            }
          }
        }
      }
      copyLicenses(modules)
    },
    configureServer(server) {
      server.middlewares.use('/cesium-preview/cesium', async (req, res, next) => {
        const { createReadStream, existsSync, statSync } = await import('node:fs')
        const { resolve, sep } = await import('node:path')
        const path = resolve(cesium, `.${decodeURIComponent((req.url || '/').split('?')[0])}`)
        if (!path.startsWith(resolve(cesium) + sep) || !existsSync(path) || !statSync(path).isFile()) return next()
        const ext = path.split('.').pop()
        res.setHeader('Content-Type', { js: 'text/javascript', json: 'application/json', png: 'image/png', jpg: 'image/jpeg', css: 'text/css', wasm: 'application/wasm' }[ext] || 'application/octet-stream')
        createReadStream(path).pipe(res)
      })
    },
  }],
  build: {
    outDir, emptyOutDir: true, target: 'es2022', chunkSizeWarningLimit: 5000,
    // Two independent screens: the synthetic valley and the real public-data reservoir.
    rollupOptions: {
      input: {
        main: fileURLToPath(new URL('./index.html', import.meta.url)),
        real: fileURLToPath(new URL('./real.html', import.meta.url)),
      },
    },
  },
})
