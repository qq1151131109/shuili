import * as THREE from 'three'

const projected = new THREE.Vector3()
const world = new THREE.Vector3()

/** 只读取与 canvas 重叠的面板；手机文档流中的 HUD 不会侵占画布。 */
export function labelViewport(canvas) {
  const rect = canvas.getBoundingClientRect()
  const obstacles = []
  for (const element of document.querySelectorAll('.rt-header, .rt-stations, .rt-detail, .rt-camera, .rt-scenario, .rt-environment, .rt-environment-drawer, .rt-hydro-gauge, .rt-alarm')) {
    // 折叠 details 的子节点在部分宿主仍可能保留布局尺寸。
    if (element.closest?.('details:not([open])')) continue
    const box = element.getBoundingClientRect()
    if (!box.width || !box.height || box.right <= rect.left || box.left >= rect.right || box.bottom <= rect.top || box.top >= rect.bottom) continue
    obstacles.push({ left: box.left - rect.left - 8, right: box.right - rect.left + 8, top: box.top - rect.top - 8, bottom: box.bottom - rect.top + 8 })
  }
  return { width: rect.width, height: rect.height, obstacles }
}

export function placeLabel({ x, y, width, height, viewport, avoid = [] }) {
  const margin = 10
  const maxX = viewport.width - margin - width / 2
  const maxY = viewport.height - margin - height / 2
  if (maxX < margin + width / 2 || maxY < margin + height / 2) return null
  const clampX = value => THREE.MathUtils.clamp(value, margin + width / 2, maxX)
  const clampY = value => THREE.MathUtils.clamp(value, margin + height / 2, maxY)
  const obstacles = [...viewport.obstacles, ...avoid]
  const xs = [clampX(x)], ys = [clampY(y)]
  for (const box of obstacles) {
    xs.push(clampX(box.left - width / 2), clampX(box.right + width / 2))
    ys.push(clampY(box.top - height / 2), clampY(box.bottom + height / 2))
  }
  let best = null, score = Infinity
  for (const cx of xs) for (const cy of ys) {
    if (obstacles.some(box => cx + width / 2 > box.left && cx - width / 2 < box.right && cy + height / 2 > box.top && cy - height / 2 < box.bottom)) continue
    const d = (cx - x) ** 2 + (cy - y) ** 2
    if (d < score) { best = { x: cx, y: cy }; score = d }
  }
  return best
}

export function layoutStationLabel(marker, camera, viewport, { compact = false, avoid = [] } = {}) {
  marker.sprite.position.copy(marker.labelOrigin)
  marker.sprite.updateWorldMatrix(true, false)
  marker.sprite.getWorldPosition(world)
  projected.copy(world).project(camera)
  if (projected.z < -1 || projected.z > 1) return false
  const width = Math.min(compact ? 144 : 176, viewport.width * 0.38)
  const height = width / 4
  const body = marker.group.getWorldPosition(new THREE.Vector3()).project(camera)
  const bodyX = (body.x + 1) * viewport.width / 2
  const bodyY = (1 - body.y) * viewport.height / 2
  const bodyPadding = compact ? 18 : 36
  const bodyBounds = { left: bodyX - bodyPadding, right: bodyX + bodyPadding, top: bodyY - bodyPadding, bottom: bodyY + bodyPadding }
  const point = placeLabel({ x: (projected.x + 1) * viewport.width / 2, y: (1 - projected.y) * viewport.height / 2, width, height, viewport, avoid: [...avoid, bodyBounds] })
  if (!point) return false
  projected.set(point.x / viewport.width * 2 - 1, 1 - point.y / viewport.height * 2, projected.z).unproject(camera)
  marker.sprite.position.copy(marker.group.worldToLocal(projected))
  const depth = world.clone().applyMatrix4(camera.matrixWorldInverse).z
  const worldPerPixel = 2 * Math.abs(depth) * Math.tan(THREE.MathUtils.degToRad(camera.getEffectiveFOV()) / 2) / viewport.height
  marker.sprite.scale.set(width * worldPerPixel, height * worldPerPixel, 1)
  const positions = marker.leader.geometry.attributes.position
  positions.setXYZ(1, marker.sprite.position.x, marker.sprite.position.y, marker.sprite.position.z)
  positions.needsUpdate = true
  marker.leader.geometry.computeBoundingSphere()
  avoid.push({ left: point.x - width / 2 - 4, right: point.x + width / 2 + 4, top: point.y - height / 2 - 4, bottom: point.y + height / 2 + 4 })
  return true
}
