// Exact partition of a heightfield by an image-interpreted, simple polygon.
// Both outputs reuse interpolated boundary positions: no lifted overlay or hole.
const cross = (a, b, c) => (b[0] - a[0]) * (c[1] - a[1]) - (b[1] - a[1]) * (c[0] - a[0])
export const polygonArea = polygon => polygon.reduce((sum, p, i) => {
  const q = polygon[(i + 1) % polygon.length]
  return sum + p[0] * q[1] - q[0] * p[1]
}, 0) / 2

function triangulate(polygon) {
  const points = polygonArea(polygon) < 0 ? [...polygon].reverse() : [...polygon]
  const remaining = [...points]
  const triangles = []
  while (remaining.length > 3) {
    let found = false
    for (let i = 0; i < remaining.length; i++) {
      const a = remaining[(i + remaining.length - 1) % remaining.length]
      const b = remaining[i], c = remaining[(i + 1) % remaining.length]
      if (cross(a, b, c) <= 1e-9) continue
      if (remaining.some(p => p !== a && p !== b && p !== c
        && cross(a, b, p) >= -1e-9 && cross(b, c, p) >= -1e-9 && cross(c, a, p) >= -1e-9)) continue
      triangles.push([a, b, c])
      remaining.splice(i, 1)
      found = true
      break
    }
    if (!found) throw new Error('Dam footprint must be a non-self-intersecting polygon')
  }
  triangles.push(remaining)
  return triangles
}

function splitLine(polygon, a, b) {
  const inside = [], outside = []
  for (let i = 0; i < polygon.length; i++) {
    const p = polygon[i], q = polygon[(i + 1) % polygon.length]
    const dp = cross(a, b, p), dq = cross(a, b, q)
    const pin = dp >= 0, qin = dq >= 0
    ;(pin ? inside : outside).push(p)
    if (pin !== qin) {
      const t = dp / (dp - dq)
      const point = p.map((value, k) => value + (q[k] - value) * t)
      inside.push(point)
      outside.push(point)
    }
  }
  return { inside, outside }
}

function splitConvex(polygon, clip) {
  let inside = polygon
  const outside = []
  for (let i = 0; i < clip.length && inside.length >= 3; i++) {
    const split = splitLine(inside, clip[i], clip[(i + 1) % clip.length])
    if (split.outside.length >= 3 && Math.abs(polygonArea(split.outside)) > 1e-9) outside.push(split.outside)
    inside = split.inside
  }
  return { inside, outside }
}

const bounds = points => ({
  minX: Math.min(...points.map(p => p[0])), maxX: Math.max(...points.map(p => p[0])),
  minY: Math.min(...points.map(p => p[1])), maxY: Math.max(...points.map(p => p[1])),
})
const intersects = (a, b) => a.minX <= b.maxX && a.maxX >= b.minX && a.minY <= b.maxY && a.maxY >= b.minY

export function partitionDamTerrain({ positions, uv, normals, indices }, footprint) {
  const clips = triangulate(footprint).map(points => ({ points, bounds: bounds(points) }))
  const footprintBounds = bounds(footprint)
  const terrainIndices = []
  const terrainPositions = Array.from(positions), terrainUv = Array.from(uv)
  const terrainNormals = normals ? Array.from(normals) : null
  const face = { positions: [], uv: [], normals: normals ? [] : undefined, indices: [] }
  const vertex = index => [
    ...positions.subarray(index * 3, index * 3 + 3),
    ...uv.subarray(index * 2, index * 2 + 2),
    ...(normals ? normals.subarray(index * 3, index * 3 + 3) : []),
  ]
  const append = (polygon, target) => {
    if (polygon.length < 3 || Math.abs(polygonArea(polygon)) < 1e-9) return
    const start = target.positions.length / 3
    for (const p of polygon) {
      target.positions.push(p[0], p[1], p[2])
      target.uv.push(p[3], p[4])
      if (target.normals) target.normals.push(p[5], p[6], p[7])
    }
    for (let i = 1; i < polygon.length - 1; i++) {
      if (Math.abs(cross(polygon[0], polygon[i], polygon[i + 1])) > 1e-9) target.indices.push(start, start + i, start + i + 1)
    }
  }
  const terrain = { positions: terrainPositions, uv: terrainUv, normals: terrainNormals, indices: terrainIndices }
  for (let i = 0; i < indices.length; i += 3) {
    const triangle = [vertex(indices[i]), vertex(indices[i + 1]), vertex(indices[i + 2])]
    if (!intersects(bounds(triangle), footprintBounds)) {
      terrainIndices.push(indices[i], indices[i + 1], indices[i + 2])
      continue
    }
    let remaining = [triangle]
    for (const clip of clips) {
      const next = []
      for (const polygon of remaining) {
        if (!intersects(bounds(polygon), clip.bounds)) { next.push(polygon); continue }
        const split = splitConvex(polygon, clip.points)
        append(split.inside, face)
        next.push(...split.outside)
      }
      remaining = next
    }
    for (const polygon of remaining) append(polygon, terrain)
  }
  return {
    positions: new Float64Array(terrainPositions), uv: new Float32Array(terrainUv),
    normals: terrainNormals ? new Float32Array(terrainNormals) : undefined,
    indices: new Uint32Array(terrainIndices), face,
  }
}
