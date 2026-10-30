// 独立界面模块；由 bootstrap.js 引入，场景渲染与现有控件仍归 main.js。
const byId = id => document.getElementById(id)
const objects = {
  dam: {
    name: '坝体', kind: '工程对象',
    description: '本地合成土石坝，展示坝体护坡、坝顶道路与两岸工程关系。',
    status: '未关联工程监测数据',
    note: '坝型、尺寸与材质仅用于三维表达，不是实测工程资料或安全评价成果。',
  },
  gate: {
    name: '闸房', kind: '工程对象',
    description: '本地合成闸房与启闭设施，用于说明工程空间关系。',
    status: '未接入闸门遥测与控制',
    note: '没有实时开度、荷重或运行状态；本场景不下发启闭指令。',
  },
  level: {
    name: '水位站', kind: '监测点位',
    description: '合成场景内的示意水位监测点，没有绑定实际测站。',
    status: '水位遥测未接入',
    note: '底部演示水位只改变模型水面。其相对标高不是实测水位，也不用于库容或调度计算。',
  },
  camera: {
    name: '视频监控', kind: '视频点位',
    description: '合成摄像机及其示意安装位置，没有绑定现场视频设备。',
    status: '真实视频通道未接入',
    note: '未提供直播、录像或云台控制，也不使用样例视频代替现场画面。',
  },
  office: {
    name: '管理区', kind: '管理设施',
    description: '本地合成管理用房、场坪与连接道路，用于展示库区管理设施。',
    status: '未关联现场资产台账',
    note: '建筑布置与用途为示意，不代表实际管理机构或现场资产。',
  },
  intake: {
    name: '取水塔', kind: '工程对象',
    description: '本地合成取水构筑物，用于展示取水工程与库面的位置关系。',
    status: '未接入取水设施监测',
    note: '工程布置与尺寸为示意，不代表现场取水能力或运行状态。',
  },
}
const objectPanel = byId('objects-panel')
const objectsButton = byId('objects-button')
const details = byId('object-details')
const sourceButton = byId('source-button')
const sourcePanel = byId('source-panel')
const fullscreenButton = byId('fullscreen-button')
let noticeTimeout

function setObjectsOpen(open) {
  objectPanel.hidden = !open
  objectsButton.hidden = open
  objectsButton.setAttribute('aria-expanded', String(open))
}

function closeDetails() {
  details.hidden = true
  byId('object-hint').hidden = false
  document.querySelectorAll('[data-object]').forEach(button => button.setAttribute('aria-pressed', 'false'))
}

function setSourceOpen(open) {
  sourcePanel.hidden = !open
  sourceButton.setAttribute('aria-expanded', String(open))
}

function closeScenePopovers() {
  for (const name of ['layers', 'help']) {
    byId(`${name}-panel`).hidden = true
    byId(`${name}-button`).setAttribute('aria-expanded', 'false')
  }
}

function text(value, fallback) {
  return typeof value === 'string' && value.trim() ? value.trim() : fallback
}

function showObject(detail, moveFocus = false) {
  if (!detail || typeof detail.id !== 'string') return
  const object = (Object.hasOwn(objects, detail.id) ? objects[detail.id] : null) || {
    name: '场景对象', kind: '合成对象',
    description: '本地合成模型中的示意对象。',
    status: '未关联业务数据',
    note: '该对象未与现场资料或业务数据配准。',
  }
  // 事件只提供模型名称/说明，不把坐标、实时读数或来源状态推断为现场数据。
  byId('detail-title').textContent = text(detail.name, object.name)
  byId('detail-kind').textContent = object.kind
  byId('detail-description').textContent = text(detail.description, object.description)
  byId('detail-status').textContent = object.status
  byId('detail-note').textContent = object.note
  byId('video-unavailable').hidden = detail.id !== 'camera'
  byId('object-hint').hidden = true
  details.hidden = false
  setObjectsOpen(true)
  setSourceOpen(false)
  document.querySelectorAll('[data-object]').forEach(button => {
    button.setAttribute('aria-pressed', String(button.dataset.object === detail.id))
  })
  // 720px 高的窗口中详情与列表共享滚动区域，确保新详情立即可读。
  details.scrollIntoView({ block: 'nearest', behavior: 'instant' })
  if (moveFocus) byId('detail-title').focus({ preventScroll: true })
}

function notice(message) {
  const element = byId('dashboard-notice')
  clearTimeout(noticeTimeout)
  element.textContent = message
  element.hidden = false
  noticeTimeout = setTimeout(() => { element.hidden = true }, 6000)
}

byId('objects-collapse').addEventListener('click', () => {
  setObjectsOpen(false)
  objectsButton.focus({ preventScroll: true })
})
objectsButton.addEventListener('click', () => setObjectsOpen(true))
byId('detail-close').addEventListener('click', () => {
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

sourceButton.addEventListener('click', () => {
  const open = sourcePanel.hidden
  closeScenePopovers()
  setSourceOpen(open)
})
byId('source-close').addEventListener('click', () => {
  setSourceOpen(false)
  sourceButton.focus({ preventScroll: true })
})
// main.js 会统一复位 aria-controls；补齐独立侧栏的状态，避免重复绑定场景工具。
for (const name of ['layers', 'help']) {
  byId(`${name}-button`).addEventListener('click', () => {
    setSourceOpen(false)
    queueMicrotask(() => objectsButton.setAttribute('aria-expanded', String(!objectPanel.hidden)))
  })
}

document.addEventListener('pointerdown', event => {
  if (!sourcePanel.hidden && !sourcePanel.contains(event.target) && !sourceButton.contains(event.target)) {
    setSourceOpen(false)
  }
  if (event.target.closest?.('.popover, #layers-button, #help-button')) return
  closeScenePopovers()
})
document.addEventListener('keydown', event => {
  if (event.key !== 'Escape') return
  const focusInDetails = details.contains(document.activeElement)
  const focusInSource = sourcePanel.contains(document.activeElement)
  const selected = document.querySelector('[data-object][aria-pressed="true"]')
  closeDetails()
  setSourceOpen(false)
  closeScenePopovers()
  byId('dashboard-notice').hidden = true
  // main.js 的 Escape 处理器可能先复位 aria-controls，在事件末尾恢复列表状态。
  queueMicrotask(() => objectsButton.setAttribute('aria-expanded', String(!objectPanel.hidden)))
  if (focusInSource) sourceButton.focus({ preventScroll: true })
  else if (focusInDetails) selected?.focus({ preventScroll: true })
})

function updateFullscreen() {
  const active = Boolean(document.fullscreenElement)
  fullscreenButton.setAttribute('aria-pressed', String(active))
  fullscreenButton.title = active ? '退出全屏' : '进入全屏'
  byId('fullscreen-label').textContent = active ? '退出全屏' : '全屏'
}
fullscreenButton.addEventListener('click', async () => {
  try {
    if (document.fullscreenElement) await document.exitFullscreen()
    else if (typeof document.documentElement.requestFullscreen === 'function') {
      await document.documentElement.requestFullscreen()
    } else {
      notice('当前浏览器不支持页面全屏，可使用浏览器的全屏功能。')
    }
  } catch {
    // 能力或权限问题仅提示，不交给 bootstrap 的全局场景错误处理器。
    notice('无法切换全屏。请检查浏览器权限，或使用浏览器的全屏功能。')
  }
  updateFullscreen()
})
document.addEventListener('fullscreenchange', updateFullscreen)
updateFullscreen()

// 窄屏仅提供基本可读性，桌面默认展开对象列表；不保存用户或站点数据。
if (window.matchMedia('(max-width: 800px)').matches) setObjectsOpen(false)
