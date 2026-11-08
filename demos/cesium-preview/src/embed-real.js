/**
 * 平台全屏大屏内嵌（?embed=1）。
 *
 * 真实场景在平台里是「实景模型」图层，外层还有模拟孪生图层，因此这层只做三件事：
 * - 隐藏指向控制台内嵌页的「返回平台」，换成向父窗口发消息的「返回后台」；
 * - 提供「模拟孪生」按钮，让用户在两种图层之间切换；
 * - 把 Esc 转发给父窗口：焦点在 iframe 里时父页面收不到 keydown。
 *
 * 单独打开 real.html（分享、演示、验收）时不加任何按钮，行为与之前一致。
 */
const params = new URLSearchParams(location.search)
const embedded = params.get('embed') === '1' && window.parent !== window

if (embedded) {
  document.body.classList.add('embed')

  const bar = document.getElementById('embed-actions')
  if (bar) bar.hidden = false

  const post = (message) => window.parent.postMessage(message, location.origin)
  document.getElementById('embed-sim')?.addEventListener('click', () => post({ type: 'ros:switch-layer', layer: 'sim' }))
  document.getElementById('embed-exit')?.addEventListener('click', () => post({ type: 'ros:exit-screen' }))

  // 捕获阶段先于场景自己的 Esc 处理：有浮层/对象详情打开时，这一次 Esc 只关浮层，
  // 不退出大屏。场景把浮层收起后不阻止冒泡，所以必须抢在它前面判断。
  document.addEventListener('keydown', (event) => {
    if (event.key !== 'Escape' || event.defaultPrevented) return
    if (document.querySelector('.popover:not([hidden]), #source-panel:not([hidden]), #object-details:not([hidden])')) return
    post({ type: 'ros:exit-screen' })
  }, true)
}
