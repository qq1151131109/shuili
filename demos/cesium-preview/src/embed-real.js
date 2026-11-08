/**
 * 平台内嵌模式。真实场景在平台里只是一个「模型图层」，两种内嵌粒度：
 *
 * - `?bare=1`：只留三维画面，顶栏/对象列表/底部工具条全部隐藏。平台大屏用它把
 *   模型塞进孪生页的场景区，HUD、测点列表、水位过程都还是孪生那一套。
 * - `?embed=1`：保留本站顶栏，只把指向控制台的「返回平台」换成向前父窗口发消息的
 *   「返回后台」，并加一个「模拟孪生」按钮。给需要整页展示、但仍想留在平台里的场景用。
 *
 * 两种模式都要把 Esc 转给父窗口：焦点在 iframe 里时父页面收不到 keydown。
 * 单独打开 real.html（分享、演示、验收）时不加任何按钮，行为与之前一致。
 */
const params = new URLSearchParams(location.search)
const embedded = params.get('embed') === '1' && window.parent !== window
const bare = params.get('bare') === '1' && window.parent !== window

if (embedded || bare) {
  const post = (message) => window.parent.postMessage(message, location.origin)

  // 捕获阶段先于场景自己的 Esc 处理：有浮层/对象详情打开时，这一次 Esc 只关浮层，
  // 不退出大屏。场景把浮层收起后不阻止冒泡，所以必须抢在它前面判断。
  document.addEventListener('keydown', (event) => {
    if (event.key !== 'Escape' || event.defaultPrevented) return
    if (document.querySelector('.popover:not([hidden]), #source-panel:not([hidden]), #object-details:not([hidden])')) return
    post({ type: 'ros:exit-screen' })
  }, true)

  // 平台 HUD 的「复位视角」转发到这里：回到实景自己的全景机位。
  window.addEventListener('message', (event) => {
    if (event.origin !== location.origin || event.source !== window.parent) return
    const data = event.data
    if (data?.type === 'ros:view' && (data.view === 'reset' || data.view === 'overview')) {
      document.querySelector('[data-view="overview"]')?.click()
    }
  })
}

if (embedded) {
  document.body.classList.add('embed')
  const bar = document.getElementById('embed-actions')
  if (bar) bar.hidden = false
  const post = (message) => window.parent.postMessage(message, location.origin)
  document.getElementById('embed-sim')?.addEventListener('click', () => post({ type: 'ros:switch-layer', layer: 'sim' }))
  document.getElementById('embed-exit')?.addEventListener('click', () => post({ type: 'ros:exit-screen' }))
}

if (bare) {
  document.body.classList.add('bare')
}
