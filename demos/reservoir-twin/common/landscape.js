import * as THREE from 'three'
import { terrainHeight, noise, valleyCenter } from './terrain'

function ribbon(points, width, color) {
  const positions = [], indices = []
  for (let i = 0; i < points.length; i++) {
    const p = points[i], a = points[Math.max(0, i - 1)], b = points[Math.min(points.length - 1, i + 1)]
    const dx = b[0] - a[0], dz = b[1] - a[1], len = Math.hypot(dx, dz)
    for (const side of [-1, 1]) {
      const x = p[0] + side * dz / len * width / 2, z = p[1] - side * dx / len * width / 2
      positions.push(x, terrainHeight(x, z) + 0.25, z)
    }
    if (i < points.length - 1) { const j = i * 2; indices.push(j, j + 1, j + 2, j + 1, j + 3, j + 2) }
  }
  const geo = new THREE.BufferGeometry()
  geo.setAttribute('position', new THREE.Float32BufferAttribute(positions, 3))
  geo.setIndex(indices); geo.computeVertexNormals()
  return new THREE.Mesh(geo, new THREE.MeshStandardMaterial({ color, roughness: 0.95, side: THREE.DoubleSide }))
}

export function createLandscape() {
  const group = new THREE.Group()
  group.name = 'landscape'
  const trees = []
  let state = 97431
  const random = () => { state = (Math.imul(state, 1664525) + 1013904223) >>> 0; return state / 4294967296 }
  for (let i = 0; i < 7200; i++) {
    const x = (random() - 0.5) * 1550, z = -1150 + random() * 1730, y = terrainHeight(x, z)
    const slope = Math.hypot(terrainHeight(x + 2, z) - terrainHeight(x - 2, z), terrainHeight(x, z + 2) - terrainHeight(x, z - 2)) / 4
    if (y < 38 || y > 175 || slope > 1.05 || Math.abs(z - 76) < 40 || noise(x * 0.018, z * 0.018) < 0.35) continue
    if (z > 110 && Math.abs(x) < 80) continue
    trees.push({ x, y, z, size: 3.5 + random() * 5.5, r: random() })
  }
  const trunk = new THREE.InstancedMesh(new THREE.CylinderGeometry(0.2, 0.32, 1, 5), new THREE.MeshStandardMaterial({ color: '#655d49', roughness: 1 }), trees.length)
  const foliage = new THREE.InstancedMesh(new THREE.IcosahedronGeometry(1, 1), new THREE.MeshStandardMaterial({ color: '#ffffff', roughness: 1, flatShading: true }), trees.length * 2)
  const transform = new THREE.Object3D(), color = new THREE.Color()
  trees.forEach((t, i) => {
    transform.position.set(t.x, t.y + t.size * 0.32, t.z)
    transform.scale.set(1, t.size * 0.65, 1); transform.rotation.set(0, 0, 0); transform.updateMatrix()
    trunk.setMatrixAt(i, transform.matrix)
    for (let j = 0; j < 2; j++) {
      transform.position.set(t.x + (j ? t.size * 0.2 : 0), t.y + t.size * (j ? 0.83 : 0.62), t.z)
      transform.scale.set(t.size * (j ? 0.37 : 0.48), t.size * 0.48, t.size * 0.43)
      transform.rotation.set(0, t.r * 6.28, 0.13); transform.updateMatrix()
      foliage.setMatrixAt(i * 2 + j, transform.matrix)
      color.setHSL(0.25 + t.r * 0.055, 0.17 + t.r * 0.13, 0.19 + t.r * 0.08)
      foliage.setColorAt(i * 2 + j, color)
    }
  })
  foliage.castShadow = true; foliage.receiveShadow = true
  group.add(trunk, foliage)

  // Follow the bank above maximum demonstration level, rather than floating above it.
  const road = []
  for (let z = 65; z > -720; z -= 5) {
    let x = 170
    while (x < 440 && terrainHeight(x, z) < 36) x += 1
    road.push([x + 8, z])
  }
  group.add(ribbon(road, 6, '#686d65'))
  const shoulder = ribbon(road, 8, '#a29b88'); shoulder.position.y = -0.12; group.add(shoulder)


  const rocks = new THREE.InstancedMesh(new THREE.IcosahedronGeometry(1, 0), new THREE.MeshStandardMaterial({ color: '#8b9086', roughness: 1 }), 180)
  let count = 0
  for (let i = 0; i < 2500 && count < 180; i++) {
    const z = -700 + random() * 730, x = valleyCenter(z) + (random() - 0.5) * 460, y = terrainHeight(x, z)
    if (y < 27 || y > 35) continue
    transform.position.set(x, y, z); transform.scale.set(1.2 + random() * 2, 0.8 + random(), 1.4 + random()); transform.rotation.set(random(), random() * 6, 0); transform.updateMatrix()
    rocks.setMatrixAt(count++, transform.matrix)
  }
  rocks.count = count; rocks.receiveShadow = true
  group.add(rocks)
  group.userData.treeCount = trees.length
  return group
}
