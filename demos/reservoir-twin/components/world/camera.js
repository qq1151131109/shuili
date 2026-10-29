import * as THREE from 'three'

/** 沿原视线后退，以八个角点而非固定距离适配窄屏。 */
export function fitPerspectiveView(camera, view, bounds, padding = 0.86) {
  const target = new THREE.Vector3(...view.target)
  const position = new THREE.Vector3(...view.pos)
  const backward = position.clone().sub(target).normalize()
  const right = new THREE.Vector3().crossVectors(camera.up, backward).normalize()
  const up = new THREE.Vector3().crossVectors(backward, right).normalize()
  const halfY = Math.tan(THREE.MathUtils.degToRad(camera.getEffectiveFOV()) / 2) * padding
  // aspect 为 0 或非法（面板折叠、窗口最小化时 canvas 可能是 0 宽）会让 halfX 趋零，
  // 需要的距离被放大到上万单位，镜头直接飞出场景。这里退回 1，正常比例仍由调用方保证。
  const aspect = Number.isFinite(camera.aspect) && camera.aspect > 0.05 ? camera.aspect : 1
  const halfX = halfY * aspect
  let distance = position.distanceTo(target)
  for (const point of boxCorners(bounds)) {
    const local = point.sub(target)
    const z = local.dot(backward)
    distance = Math.max(distance, z + Math.abs(local.dot(right)) / halfX, z + Math.abs(local.dot(up)) / halfY, z + camera.near * 2)
  }
  return { pos: target.clone().addScaledVector(backward, distance).toArray(), target: target.toArray() }
}

export function boxCorners(box) {
  const points = []
  for (const x of [box.min.x, box.max.x]) for (const y of [box.min.y, box.max.y]) for (const z of [box.min.z, box.max.z]) points.push(new THREE.Vector3(x, y, z))
  return points
}

export function stationViewBounds(id, target) {
  const radius = id === 'tailwater' ? [0.3, 2.7, 1.5] : id === 'gate' ? [34, 21, 20] : id === 'out' ? [35, 13, 28] : id === 'level' ? [4.5, 10, 2] : [9, 10, 9]
  const center = new THREE.Vector3(...target)
  return new THREE.Box3(center.clone().sub(new THREE.Vector3(...radius)), center.clone().add(new THREE.Vector3(...radius)))
}

/** 飞行期间清空 OrbitControls 惯性，结束/取消时恢复用户的 damping 设置。 */
export function suspendFlightDamping(control) {
  if (!control) return () => {}
  const damping = control.enableDamping
  const autoRotate = control.autoRotate
  control.enableDamping = false
  control.autoRotate = false
  control.update?.()
  return () => {
    control.enableDamping = damping
    control.autoRotate = autoRotate
  }
}
