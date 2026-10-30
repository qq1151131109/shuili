function report(error) {
  document.getElementById('loading').hidden = true
  document.getElementById('error').hidden = false
  console.error(error)
  document.getElementById('error-message').textContent = `场景资源或渲染初始化失败。请重新载入；若持续失败，请检查浏览器 WebGL 2 与本地静态资源。${String(error?.message || error)}`
}
window.addEventListener('error', event => report(event.error || event.message))
window.addEventListener('unhandledrejection', event => report(event.reason))
import('./dashboard.js').catch(report)
import('./main.js').catch(report)
