import * as THREE from 'three'

const TONE_COLORS = {
  normal: '#76d4c0',
  warn: '#ffb454',
  danger: '#ff5f5f',
  // 数据陈旧或离线：降饱和，不和正常读数抢注意力。
  stale: '#8fa3ad',
}

const LABEL_W = 512
const LABEL_H = 128

function roundRect(ctx, x, y, w, h, r) {
  ctx.beginPath()
  ctx.moveTo(x + r, y)
  ctx.arcTo(x + w, y, x + w, y + h, r)
  ctx.arcTo(x + w, y + h, x, y + h, r)
  ctx.arcTo(x, y + h, x, y, r)
  ctx.arcTo(x, y, x + w, y, r)
  ctx.closePath()
}

function drawLabel(canvas, def, valueText, tone) {
  const ctx = canvas.getContext('2d')
  const color = TONE_COLORS[tone] || TONE_COLORS.normal
  ctx.clearRect(0, 0, LABEL_W, LABEL_H)

  roundRect(ctx, 3, 3, LABEL_W - 6, LABEL_H - 6, 18)
  ctx.fillStyle = 'rgba(4, 17, 25, 0.82)'
  ctx.fill()
  ctx.lineWidth = 2
  ctx.strokeStyle = `${color}66`
  ctx.stroke()

  // 左侧色条
  roundRect(ctx, 3, 3, 10, LABEL_H - 6, 5)
  ctx.fillStyle = color
  ctx.fill()

  // 状态点
  ctx.beginPath()
  ctx.arc(40, 46, 7, 0, Math.PI * 2)
  ctx.fillStyle = color
  ctx.fill()

  // 名称
  ctx.textBaseline = 'middle'
  ctx.textAlign = 'left'
  ctx.font = '600 42px "PingFang SC", "Hiragino Sans GB", "Microsoft YaHei", sans-serif'
  ctx.fillStyle = '#e8f8ff'
  ctx.fillText(def.name, 60, 44)

  // 数值 + 单位（右对齐整体）
  ctx.textAlign = 'left'
  ctx.textBaseline = 'alphabetic'
  const valueFont = '700 64px "SF Mono", "Menlo", monospace'
  const unitFont = '500 26px "PingFang SC", "Microsoft YaHei", sans-serif'
  ctx.font = valueFont
  const valueWidth = ctx.measureText(valueText).width
  ctx.font = unitFont
  const unitWidth = ctx.measureText(def.unit).width
  let cursorX = LABEL_W - 26 - (valueWidth + 12 + unitWidth)
  ctx.font = valueFont
  ctx.fillStyle = color
  ctx.fillText(valueText, cursorX, 112)
  cursorX += valueWidth + 12
  ctx.font = unitFont
  ctx.fillStyle = 'rgba(180, 220, 235, 0.9)'
  ctx.fillText(def.unit, cursorX, 110)
}

export function createStationMarker(def) {
  const group = new THREE.Group()
  group.name = `station-${def.id}`
  const color = TONE_COLORS[def.tone || 'normal'] || def.color || TONE_COLORS.normal

  const material = new THREE.MeshBasicMaterial({
    color,
    transparent: true,
    opacity: 0.55,
    blending: THREE.AdditiveBlending,
    depthWrite: false,
    side: THREE.DoubleSide,
  })

  const pillarHeight = 8
  const pillar = new THREE.Mesh(new THREE.CylinderGeometry(0.55, 0.9, pillarHeight, 10, 1, true), material)
  pillar.position.y = pillarHeight / 2
  group.add(pillar)

  const ringMat = new THREE.MeshBasicMaterial({
    color,
    transparent: true,
    opacity: 0.85,
    blending: THREE.AdditiveBlending,
    depthWrite: false,
    side: THREE.DoubleSide,
  })
  const ring = new THREE.Mesh(new THREE.TorusGeometry(0.8, 0.075, 6, 24), ringMat)
  ring.rotation.x = -Math.PI / 2
  ring.position.y = 0.25
  group.add(ring)

  const pulse = new THREE.Mesh(new THREE.TorusGeometry(0.8, 0.06, 6, 24), ringMat.clone())
  pulse.rotation.x = -Math.PI / 2
  pulse.position.y = 0.25
  group.add(pulse)

  const nodeMat = new THREE.MeshBasicMaterial({ color, transparent: true, opacity: 0.95 })
  const node = new THREE.Mesh(new THREE.SphereGeometry(0.38, 10, 8), nodeMat)
  node.position.y = 1.3
  group.add(node)

  const canvas = document.createElement('canvas')
  canvas.width = LABEL_W
  canvas.height = LABEL_H
  const texture = new THREE.CanvasTexture(canvas)
  texture.colorSpace = THREE.SRGBColorSpace
  texture.anisotropy = 4
  texture.minFilter = THREE.LinearFilter

  const sprite = new THREE.Sprite(
    new THREE.SpriteMaterial({ map: texture, transparent: true, depthTest: false, depthWrite: false }),
  )
  sprite.scale.set(58, 14.5, 1)
  sprite.position.y = pillarHeight + (def.lift ?? 11)
  sprite.renderOrder = 20
  group.add(sprite)

  // 小拾取体与仪器相邻，避免近景出现大范围不可见的误选区域。
  const hit = new THREE.Mesh(
    new THREE.CylinderGeometry(2.4, 2.4, 6, 8, 1, true),
    new THREE.MeshBasicMaterial({ transparent: true, opacity: 0, depthWrite: false, colorWrite: false }),
  )
  hit.position.y = 3
  hit.userData.stationId = def.id
  group.add(hit)

  let lastText = ''

  const update = ({ valueText, tone, unit, name }) => {
    const nextTone = tone || 'normal'
    const c = TONE_COLORS[nextTone]
    material.color.set(c)
    ringMat.color.set(c)
    pulse.material.color.set(c)
    nodeMat.color.set(c)
    // 单位会随平台口径变化（如渗压计 kPa → 测压管水位 m），必须参与重绘判断。
    if (unit !== undefined) def.unit = unit
    if (name !== undefined) def.name = name
    const key = `${valueText}|${nextTone}|${def.unit}|${def.name}`
    if (key !== lastText) {
      lastText = key
      drawLabel(canvas, def, valueText, nextTone)
      texture.needsUpdate = true
    }
  }

  return { group, sprite, ring, pulse, node, pillar, hit, update, def }
}
