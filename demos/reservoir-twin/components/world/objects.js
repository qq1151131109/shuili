import * as THREE from 'three'

/**
 * 业务对象标记：巡检点 / 危险源 / 堤防分段 / 视频通道。
 * 标签只显示名称与类别，数值仍由测点标签承担，避免场景文字过载。
 */

const TONE_COLORS = {
  normal: '#7ee0c8',
  warn: '#ffb454',
  danger: '#ff6b6b',
}

const KIND_GLYPH = {
  inspection: '●',
  risk: '◆',
  dike: '■',
  video: '▲',
  hazard: '!',
}

const LABEL_W = 384
const LABEL_H = 96

function roundRect(ctx, x, y, w, h, r) {
  ctx.beginPath()
  ctx.moveTo(x + r, y)
  ctx.arcTo(x + w, y, x + w, y + h, r)
  ctx.arcTo(x + w, y + h, x, y + h, r)
  ctx.arcTo(x, y + h, x, y, r)
  ctx.arcTo(x, y, x + w, y, r)
  ctx.closePath()
}

function truncate(ctx, text, maxWidth) {
  if (ctx.measureText(text).width <= maxWidth) return text
  let value = text
  while (value.length > 2 && ctx.measureText(`${value}…`).width > maxWidth) value = value.slice(0, -1)
  return `${value}…`
}

function drawObjectLabel(canvas, item) {
  const ctx = canvas.getContext('2d')
  const color = TONE_COLORS[item.tone] || TONE_COLORS.normal
  ctx.clearRect(0, 0, LABEL_W, LABEL_H)

  roundRect(ctx, 3, 3, LABEL_W - 6, LABEL_H - 6, 16)
  ctx.fillStyle = 'rgba(3, 15, 23, 0.78)'
  ctx.fill()
  ctx.lineWidth = 1.5
  ctx.strokeStyle = `${color}55`
  ctx.stroke()

  ctx.textBaseline = 'middle'
  ctx.textAlign = 'center'
  ctx.font = '500 40px "PingFang SC", "Hiragino Sans GB", "Microsoft YaHei", sans-serif'
  ctx.fillStyle = color
  ctx.fillText(KIND_GLYPH[item.kind] || '●', 40, LABEL_H / 2)

  ctx.textAlign = 'left'
  ctx.font = '600 38px "PingFang SC", "Hiragino Sans GB", "Microsoft YaHei", sans-serif'
  ctx.fillStyle = '#e8f8ff'
  ctx.fillText(truncate(ctx, item.name || '', LABEL_W - 96), 74, LABEL_H / 2)
}

export function createObjectMarker(item) {
  const group = new THREE.Group()
  group.name = `object-${item.kind}-${item.id}`
  const color = new THREE.Color(TONE_COLORS[item.tone] || TONE_COLORS.normal)

  const postHeight = 5.2
  const postMat = new THREE.MeshBasicMaterial({
    color,
    transparent: true,
    opacity: 0.5,
    depthWrite: false,
    blending: THREE.AdditiveBlending,
  })
  const post = new THREE.Mesh(new THREE.CylinderGeometry(0.22, 0.5, postHeight, 8, 1, true), postMat)
  post.position.y = postHeight / 2
  group.add(post)

  const ring = new THREE.Mesh(
    new THREE.TorusGeometry(0.9, 0.09, 6, 20),
    new THREE.MeshBasicMaterial({
      color,
      transparent: true,
      opacity: 0.7,
      depthWrite: false,
      blending: THREE.AdditiveBlending,
    }),
  )
  ring.rotation.x = -Math.PI / 2
  ring.position.y = 0.2
  group.add(ring)

  const node = new THREE.Mesh(
    new THREE.SphereGeometry(0.42, 10, 8),
    new THREE.MeshBasicMaterial({ color, transparent: true, opacity: 0.95 }),
  )
  node.position.y = postHeight
  group.add(node)

  const canvas = document.createElement('canvas')
  canvas.width = LABEL_W
  canvas.height = LABEL_H
  drawObjectLabel(canvas, item)
  const texture = new THREE.CanvasTexture(canvas)
  texture.colorSpace = THREE.SRGBColorSpace
  texture.minFilter = THREE.LinearFilter

  const sprite = new THREE.Sprite(
    new THREE.SpriteMaterial({ map: texture, transparent: true, depthTest: false, depthWrite: false }),
  )
  sprite.scale.set(42, 10.5, 1)
  sprite.position.y = postHeight + 5.4
  sprite.renderOrder = 18
  group.add(sprite)

  const hit = new THREE.Mesh(
    new THREE.CylinderGeometry(2.2, 2.2, postHeight + 6, 8, 1, true),
    new THREE.MeshBasicMaterial({ transparent: true, opacity: 0, depthWrite: false, colorWrite: false }),
  )
  hit.position.y = (postHeight + 6) / 2
  const key = `${item.kind}-${item.id}`
  hit.userData.objectKey = key
  sprite.userData.objectKey = key
  group.add(hit)

  return { group, sprite, hit, ring, node, post, item, key }
}
