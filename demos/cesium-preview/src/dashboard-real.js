// 真实公开数据版界面模块。
// 三维渲染、镜头切换、图层、复位与水位滑杆由 scene-real.js 负责；
// 本模块只处理对象列表、详情、来源面板、全屏与失败提示，全部使用 textContent。
const byId = id => document.getElementById(id)

const objects = {
  dam: {
    name: '主坝', kind: '水工建筑物',
    description: '瑞士弗里堡州罗桑大坝的主坝。坝体与坝顶通道依据 SWISSIMAGE 10 厘米正射影像判读定位，地形由 swissALTI3D 0.5 米高程构建。',
    note: '坝体尺寸、坝顶标高与结构细节未经现场测绘核对；坝顶道路为按影像中心线生成的简化带状面，不代表道路宽度或结构；不提供应力、渗流或安全监测信息。',
  },
  spillway: {
    name: '溢洪道', kind: '泄水建筑物',
    description: '位于主坝坝段的溢洪道，闸墩与泄槽可在正射影像上辨认。三维场景只表达其位置与体量关系。',
    note: '没有闸门开度、泄流流量或启闭状态，也不演示任何泄洪过程。',
  },
  powerhouse: {
    name: '厂房', kind: '发电设施',
    description: '主坝下游侧的发电厂房。建筑位置按公开正射影像判读，地形与周边场地来自 swissALTI3D。',
    note: '机组台数、出力、发电量与运行工况均未接入。',
  },
  switchyard: {
    name: '开关站', kind: '电气设施',
    description: '厂房附近的开关站场区，用于指认坝后输配电设施的大致位置。',
    note: '电压等级、线路走向与设备运行状态未接入，也未做电气建模。',
  },
  intake: {
    name: '取水口', kind: '取水建筑物',
    description: '库区侧的取水建筑物，靠近坝前水域。位置由正射影像判读，库面按 swissALTI3D 高程与模型水位推求。',
    note: '取水流量、闸门状态与水质数据均未接入。',
  },
  overlook: {
    name: '坝区观景台', kind: '公共设施',
    description: '坝区道路旁的观景点位，用于指认公共观景区域，不代表游客服务设施的实际边界。',
    note: '没有客流、开放时间或视频画面，也不提供导航与预约信息。',
  },
}

const objectPanel = byId('objects-panel')
const objectsButton = byId('objects-button')
const details = byId('object-details')
const sourceButton = byId('source-button')
const sourcePanel = byId('source-panel')
const fullscreenButton = byId('fullscreen-button')
let noticeTimeout
let failureReported = false

function setObjectsOpen(open) {
  if (!objectPanel || !objectsButton) return
  objectPanel.hidden = !open
  objectsButton.hidden = open
  objectsButton.setAttribute('aria-expanded', String(open))
}

function closeDetails() {
  if (!details) return
  details.hidden = true
  const hint = byId('object-hint')
  if (hint) hint.hidden = false
  document.querySelectorAll('[data-object]').forEach(button => button.setAttribute('aria-pressed', 'false'))
  window.dispatchEvent(new CustomEvent('reservoir:clear'))
}

function setSourceOpen(open) {
  if (!sourcePanel || !sourceButton) return
  sourcePanel.hidden = !open
  sourceButton.setAttribute('aria-expanded', String(open))
}

function closeScenePopovers() {
  for (const name of ['layers', 'help']) {
    const panel = byId(`${name}-panel`)
    const button = byId(`${name}-button`)
    if (panel) panel.hidden = true
    if (button) button.setAttribute('aria-expanded', 'false')
  }
}

function text(value, fallback) {
  return typeof value === 'string' && value.trim() ? value.trim() : fallback
}

// 只采用中文文案，避免把渲染模块的英文标识直接展示给用户。
function chinese(value) {
  return typeof value === 'string' && /[\u4e00-\u9fff]/.test(value) ? value.trim() : ''
}

function showObject(detail, moveFocus = false) {
  if (!detail || typeof detail.id !== 'string' || !details) return
  const known = Object.hasOwn(objects, detail.id) ? objects[detail.id] : null
  const object = known || {
    name: '场景对象', kind: '真实场景对象',
    description: '该对象位于罗桑大坝公开数据三维场景中，位置由公开影像与地形表达。',
    note: '该对象未关联任何业务资料。',
  }
  const name = chinese(detail.name) || object.name
  const kind = chinese(detail.kind) || object.kind
  const description = chinese(detail.description) || object.description

  byId('detail-title').textContent = name
  byId('detail-kind').textContent = kind
  byId('detail-description').textContent = description
  byId('detail-detail').textContent = '锚点来自正射影像目视判读，不是测绘控制点，也不代表工程坐标。'
  byId('detail-note').textContent = `无实时数据：本页不显示实测水位、流量、出力或闸门状态，也不调用平台接口。${object.note}`

  const hint = byId('object-hint')
  if (hint) hint.hidden = true
  details.hidden = false
  setObjectsOpen(true)
  setSourceOpen(false)
  document.querySelectorAll('[data-object]').forEach(button => {
    button.setAttribute('aria-pressed', String(button.dataset.object === detail.id))
  })
  // 720px 高的窗口中详情与列表共享滚动区域，确保新详情立即可读。
  details.scrollIntoView?.({ block: 'nearest', behavior: 'instant' })
  if (moveFocus) byId('detail-title').focus?.({ preventScroll: true })
}

function notice(message) {
  const element = byId('dashboard-notice')
  if (!element) return
  clearTimeout(noticeTimeout)
  element.textContent = message
  element.hidden = false
  noticeTimeout = setTimeout(() => { element.hidden = true }, 6000)
}

byId('objects-collapse')?.addEventListener('click', () => {
  setObjectsOpen(false)
  objectsButton?.focus({ preventScroll: true })
})
objectsButton?.addEventListener('click', () => setObjectsOpen(true))
document.querySelector('.detail-close')?.addEventListener('click', () => {
  const selected = document.querySelector('[data-object][aria-pressed="true"]')
  closeDetails()
  selected?.focus({ preventScroll: true })
})

document.querySelectorAll('[data-object]').forEach(button => {
  button.addEventListener('click', () => {
    const id = button.dataset.object
    showObject({ id }, true)
    window.dispatchEvent(new CustomEvent('reservoir:focus', { detail: { id } }))
  })
})
window.addEventListener('reservoir:select', event => showObject(event.detail))

sourceButton?.addEventListener('click', () => {
  const open = Boolean(sourcePanel?.hidden)
  closeScenePopovers()
  setSourceOpen(open)
})
byId('source-close')?.addEventListener('click', () => {
  setSourceOpen(false)
  sourceButton?.focus({ preventScroll: true })
})
// 不接管图层/帮助按钮的开关（由 scene-real.js 绑定），只在打开时收起来源面板。
for (const name of ['layers', 'help']) {
  byId(`${name}-button`)?.addEventListener('click', () => setSourceOpen(false))
}

document.addEventListener('pointerdown', event => {
  const target = event.target
  if (!target || typeof target.closest !== 'function') return
  if (sourcePanel && !sourcePanel.hidden && !sourcePanel.contains(target) && !sourceButton?.contains(target)) {
    setSourceOpen(false)
  }
  if (target.closest('.popover, #layers-button, #help-button')) return
  closeScenePopovers()
})
document.addEventListener('keydown', event => {
  if (event.key !== 'Escape') return
  const focusInDetails = Boolean(details && details.contains(document.activeElement))
  const focusInSource = Boolean(sourcePanel && sourcePanel.contains(document.activeElement))
  const selected = document.querySelector('[data-object][aria-pressed="true"]')
  closeDetails()
  setSourceOpen(false)
  closeScenePopovers()
  const dashboardNotice = byId('dashboard-notice')
  if (dashboardNotice) dashboardNotice.hidden = true
  // scene-real.js 的 Esc 处理器可能先复位 aria-controls，在事件末尾恢复列表状态。
  queueMicrotask(() => objectsButton?.setAttribute('aria-expanded', String(!objectPanel?.hidden)))
  if (focusInSource) sourceButton?.focus({ preventScroll: true })
  else if (focusInDetails) selected?.focus({ preventScroll: true })
})

function updateFullscreen() {
  if (!fullscreenButton) return
  const active = Boolean(document.fullscreenElement)
  fullscreenButton.setAttribute('aria-pressed', String(active))
  fullscreenButton.title = active ? '退出全屏' : '进入全屏'
  const label = byId('fullscreen-label')
  if (label) label.textContent = active ? '退出全屏' : '全屏'
}
fullscreenButton?.addEventListener('click', async () => {
  try {
    if (document.fullscreenElement) await document.exitFullscreen()
    else if (typeof document.documentElement.requestFullscreen === 'function') {
      await document.documentElement.requestFullscreen()
    } else {
      notice('当前浏览器不支持页面全屏，可使用浏览器的全屏功能。')
    }
  } catch {
    // 能力或权限问题只提示，不抛给全局错误处理，也不影响三维场景。
    notice('无法切换全屏。请检查浏览器权限，或使用浏览器的全屏功能。')
  }
  updateFullscreen()
})
document.addEventListener('fullscreenchange', updateFullscreen)
updateFullscreen()

// 场景初始化失败时给出明确出口；scene-real.js 若已展示详细原因则不覆盖。
function reportFailure(error) {
  if (failureReported) return
  const panel = byId('error')
  const message = byId('error-message')
  if (panel && !panel.hidden && message?.textContent) return
  failureReported = true
  const loading = byId('loading')
  if (loading) loading.hidden = true
  if (panel) panel.hidden = false
  if (message) message.textContent = `场景资源或渲染初始化失败。请确认浏览器支持 WebGL 2、硬件加速已开启，且公开数据三维资产完整。${String(error?.message || error || '')}`
  document.documentElement.dataset.sceneReady = 'false'
}
window.addEventListener('error', event => reportFailure(event.error || event.message))
window.addEventListener('unhandledrejection', event => reportFailure(event.reason))

// 窄屏仅提供基本可读性，桌面默认展开对象列表；不保存用户或站点数据。
if (window.matchMedia('(max-width: 800px)').matches) {
  setObjectsOpen(false)
  objectsButton?.setAttribute('aria-expanded', 'false')
}
