import * as C from '@cesium/engine'
import 'cesium/Build/Cesium/Widgets/widgets.css'
import './style.css'
import './style-real.css'
import { partitionDamTerrain } from './dam-geometry.mjs'
import damFace from '../public/scenery/real/dam-face.json'
import {
  DAY_MS, SOLAR_UPDATE_MS, daylightAt, environmentStyle,
  timestampAtMinute, mixHex,
} from './environment-real.js'

const base = '/cesium-preview/'
const site = document.body.dataset.site === 'ultra' ? 'ultra' : 'real'
const asset = name => `${base}scenery/${site}/${name}`
const color = hex => C.Color.fromCssColorString(hex)
const reducedMotion = window.matchMedia('(prefers-reduced-motion: reduce)').matches
// Camera flights still animate under "reduce motion", just shorter and without
// the mid-flight arc: an instant cut in a 3D scene is harder to follow, and the
// platform twin's camera flights ignore the preference as well.
const motionScale = reducedMotion ? 0.55 : 1

let viewer, meta, field, water, waterMaterial, sceneFailed = false
const groups = { terrain: [], water: [], labels: [] }
const images = new Map()
const solidMaterials = []

function daylightSolid(hex) {
  const material = new C.Material({ fabric: {
    type: 'PublicSolid',
    uniforms: { baseColor: color(hex), ambient: 1, shade: 0.6 },
    source: `
      czm_material czm_getMaterial(czm_materialInput surface) {
        czm_material m = czm_getDefaultMaterial(surface);
        float ndl = max(dot(normalize(surface.normalEC), czm_sunDirectionEC), 0.0);
        m.diffuse = baseColor.rgb * (ambient + ndl * shade);
        m.specular = 0.0;
        m.alpha = baseColor.a;
        return m;
      }`,
  }, translucent: false })
  solidMaterials.push(material)
  return material
}
let frame, inverseFrame, half, count, waterCount, waterField, origin

const point = (x, y, z) => C.Matrix4.multiplyByPoint(frame, new C.Cartesian3(x, y, z), new C.Cartesian3())

function node(id) { return document.getElementById(id) }

function geometry(data) {
  const attributes = {
    position: new C.GeometryAttribute({
      // MaterialAppearance's default shader expects Cesium's high/low precision
      // position attributes, so local vertices stay double here.
      componentDatatype: C.ComponentDatatype.DOUBLE,
      componentsPerAttribute: 3, values: new Float64Array(data.positions),
    }),
  }
  if (data.uv) attributes.st = new C.GeometryAttribute({
    componentDatatype: C.ComponentDatatype.FLOAT,
    componentsPerAttribute: 2, values: new Float32Array(data.uv),
  })
  // Terrain passes low-frequency normals so daylight shading follows the sun
  // without amplifying canopy noise into vertical streaks.
  if (data.normals) attributes.normal = new C.GeometryAttribute({
    componentDatatype: C.ComponentDatatype.FLOAT,
    componentsPerAttribute: 3, values: new Float32Array(data.normals),
  })
  const result = new C.Geometry({
    attributes, indices: new Uint32Array(data.indices),
    primitiveType: C.PrimitiveType.TRIANGLES,
    boundingSphere: C.BoundingSphere.fromVertices(data.positions),
  })
  return data.normals ? result : C.GeometryPipeline.computeNormal(result)
}

function addMesh(data, appearance, group, id) {
  if (!data.indices.length) return undefined
  const primitive = viewer.scene.primitives.add(new C.Primitive({
    geometryInstances: new C.GeometryInstance({ geometry: geometry(data), modelMatrix: frame, id }),
    appearance,
    asynchronous: false,
    // Repeating/oversized UVs must not go through Cesium's [0,1] vertex compression.
    compressVertices: false,
    allowPicking: Boolean(id),
    shadows: C.ShadowMode.DISABLED,
  }))
  groups[group].push(primitive)
  return primitive
}

/** Bilinear resample of the stored grid to the requested render size. */
function resampleGrid(source, sourceCount, targetCount) {
  if (targetCount === sourceCount) return Float32Array.from(source)
  const out = new Float32Array(targetCount * targetCount)
  const scale = (sourceCount - 1) / (targetCount - 1)
  for (let j = 0; j < targetCount; j++) {
    const v = j * scale, j0 = Math.floor(v), j1 = Math.min(sourceCount - 1, j0 + 1), fy = v - j0
    for (let i = 0; i < targetCount; i++) {
      const u = i * scale, i0 = Math.floor(u), i1 = Math.min(sourceCount - 1, i0 + 1), fx = u - i0
      const a = source[j0 * sourceCount + i0], b = source[j0 * sourceCount + i1]
      const c = source[j1 * sourceCount + i0], d = source[j1 * sourceCount + i1]
      out[j * targetCount + i] = (a * (1 - fx) + b * fx) * (1 - fy) + (c * (1 - fx) + d * fx) * fy
    }
  }
  return out
}

/** Vertical skirt so the bounded public-data extent reads as a terrain block, not a floating slab. */
function buildSkirt(grid) {
  const positions = [], uv = [], indices = []
  let lowest = Infinity
  for (const value of grid) if (value < lowest) lowest = value
  const base = lowest - 60
  const edge = (i, j) => [-half + i / (count - 1) * 2 * half, half - j / (count - 1) * 2 * half, grid[j * count + i]]
  const push = (a, b) => {
    const start = positions.length / 3
    positions.push(...a, ...b, b[0], b[1], base, a[0], a[1], base)
    uv.push(0, 1, 0, 1, 0, 0, 0, 0)
    indices.push(start, start + 1, start + 2, start, start + 2, start + 3)
  }
  for (let i = 0; i < count - 1; i++) {
    push(edge(i, 0), edge(i + 1, 0))
    push(edge(i + 1, count - 1), edge(i, count - 1))
  }
  for (let j = 0; j < count - 1; j++) {
    push(edge(0, j + 1), edge(0, j))
    push(edge(count - 1, j), edge(count - 1, j + 1))
  }
  return { positions, uv, indices }
}

/**
 * 双线性取原始 DEM（1024²，约 2.15 m）。坝面单独用这块精度，不再蹭默认 384²
 * 地形网格（一格 11.5 m，3 m 宽的坝顶陡坎完全表达不了）。
 */
function sampleSource(source, sourceCount, x, y) {
  const fx = Math.max(0, Math.min(sourceCount - 1, (x + half) / (2 * half) * (sourceCount - 1)))
  const fy = Math.max(0, Math.min(sourceCount - 1, (half - y) / (2 * half) * (sourceCount - 1)))
  const x0 = Math.floor(fx), y0 = Math.floor(fy)
  const x1 = Math.min(sourceCount - 1, x0 + 1), y1 = Math.min(sourceCount - 1, y0 + 1)
  const tx = fx - x0, ty = fy - y0
  const a = source[y0 * sourceCount + x0], b = source[y0 * sourceCount + x1]
  const c = source[y1 * sourceCount + x0], d = source[y1 * sourceCount + x1]
  return (a * (1 - tx) + b * tx) * (1 - ty) + (c * (1 - tx) + d * tx) * ty
}

/** 局部网格法线：与 smoothNormals 同一套模糊思路，但网格尺寸独立。 */
function localNormals(grid, nx, ny, dx, dy, radius = 2) {
  const blur = (source, horizontal) => {
    const out = new Float32Array(nx * ny)
    for (let j = 0; j < ny; j++) {
      for (let i = 0; i < nx; i++) {
        let sum = 0
        for (let k = -radius; k <= radius; k++) {
          const u = horizontal ? Math.min(nx - 1, Math.max(0, i + k)) : i
          const v = horizontal ? j : Math.min(ny - 1, Math.max(0, j + k))
          sum += source[v * nx + u]
        }
        out[j * nx + i] = sum / (radius * 2 + 1)
      }
    }
    return out
  }
  const blurred = blur(blur(grid, true), false)
  const normals = new Float32Array(nx * ny * 3)
  for (let j = 0; j < ny; j++) {
    for (let i = 0; i < nx; i++) {
      const left = blurred[j * nx + Math.max(0, i - 1)]
      const right = blurred[j * nx + Math.min(nx - 1, i + 1)]
      const north = blurred[Math.max(0, j - 1) * nx + i]
      const south = blurred[Math.min(ny - 1, j + 1) * nx + i]
      const gx = (right - left) / (2 * dx)
      const gy = (north - south) / (2 * dy)
      const length = Math.hypot(gx, gy, 1)
      const k = (j * nx + i) * 3
      normals[k] = -gx / length
      normals[k + 1] = -gy / length
      normals[k + 2] = 1 / length
    }
  }
  return normals
}

/**
 * 坝面高密度块：只覆盖坝面多边形的包围盒，按原始 DEM 每 1 m 一个采样点，
 * 再沿多边形精确裁分。默认地形网格里那块坝面会被丢掉，由这块接替。
 */
function buildDamSurface(source, sourceCount) {
  const poly = damFace.polygon
  let minX = Infinity, maxX = -Infinity, minY = Infinity, maxY = -Infinity
  for (const [x, y] of poly) {
    minX = Math.min(minX, x); maxX = Math.max(maxX, x)
    minY = Math.min(minY, y); maxY = Math.max(maxY, y)
  }
  const margin = 8
  minX -= margin; maxX += margin; minY -= margin; maxY += margin
  // 原始 DEM 约 2.15 m 一格。按 1 m 重采样后，坝顶那条窄坎在几何上是一条连续
  // 斜坡而不是 2 m 一级的台阶，水面与坝坡的交线（屏幕上看到的就是坝顶轮廓）
  // 才不会被台阶切成锯齿。
  const step = 1
  const nx = Math.ceil((maxX - minX) / step) + 1
  const ny = Math.ceil((maxY - minY) / step) + 1
  const dx = (maxX - minX) / (nx - 1)
  const dy = (maxY - minY) / (ny - 1)
  const grid = new Float32Array(nx * ny)
  const positions = new Float32Array(nx * ny * 3)
  const uv = new Float32Array(nx * ny * 2)
  const level = meta.lake_surface_m
  for (let j = 0; j < ny; j++) {
    const y = maxY - j * dy
    for (let i = 0; i < nx; i++) {
      const x = minX + i * dx
      const k = j * nx + i
      const z = sampleSource(source, sourceCount, x, y)
      grid[k] = z
      positions[k * 3] = x; positions[k * 3 + 1] = y; positions[k * 3 + 2] = z
      // 与粗地形同一套正射影像 UV（不是本块自己的 0..1）：坝面直接贴 SWISSIMAGE，
      // 混凝土、坝顶浅色路面与坡下阴影都来自影像本身，不再是一整块纯灰。
      uv[k * 2] = (x + half) / (2 * half); uv[k * 2 + 1] = (y + half) / (2 * half)
    }
  }
  // DEM 在库面上一律是平的 674 m，坝顶这条窄坎上偶尔也返回库面高程：孤立的一两格
  // 低于水面，几何上就是坝顶上的小坑，水面渲染时露出两个蓝点。只填这种被高地形
  // 包围的孤立坑，坝坡下段整体低于水面的部分不动。
  const filled = Float32Array.from(grid)
  for (let j = 0; j < ny; j++) {
    for (let i = 0; i < nx; i++) {
      const k = j * nx + i
      if (grid[k] > level) continue
      let around = -Infinity
      for (let v = Math.max(0, j - 1); v <= Math.min(ny - 1, j + 1); v++) {
        for (let u = Math.max(0, i - 1); u <= Math.min(nx - 1, i + 1); u++) {
          around = Math.max(around, grid[v * nx + u])
        }
      }
      if (around > level + 3) {
        filled[k] = around
        positions[k * 3 + 2] = around
      }
    }
  }
  grid.set(filled)
  const indices = new Uint32Array((nx - 1) * (ny - 1) * 6)
  let t = 0
  for (let j = 0; j < ny - 1; j++) {
    for (let i = 0; i < nx - 1; i++) {
      const k = j * nx + i
      indices[t++] = k; indices[t++] = k + 1; indices[t++] = k + nx
      indices[t++] = k + 1; indices[t++] = k + nx + 1; indices[t++] = k + nx
    }
  }
  const face = partitionDamTerrain(
    // 法线半径放宽到 8 格（8 m）：1 m 采样的 DEM 在坝坡上带着一串小起伏，
    // 拿来当光照法线会在坝面刷出一条条竖着的明暗带。
    { positions, uv, normals: localNormals(grid, nx, ny, dx, dy, 8), indices },
    poly,
  ).face
  return withBoundarySkirt(face, 6)
}

/**
 * 给坝面边界加一圈下垂裙边。粗网格挖出的洞和这块细网格在边界上高度不同
 * （粗网格把陡坎插值成斜坡），侧面看会露出一条缝，缝后面就是库面水色。
 * 裙边把缝堵成同一材质。
 */
function withBoundarySkirt(face, depth) {
  const positions = face.positions
  const normals = face.normals
  const uv = face.uv
  const edges = new Map()
  const key = index => `${positions[index * 3].toFixed(3)},${positions[index * 3 + 1].toFixed(3)},${positions[index * 3 + 2].toFixed(3)}`
  for (let i = 0; i < face.indices.length; i += 3) {
    for (let e = 0; e < 3; e++) {
      const a = face.indices[i + e], b = face.indices[i + (e + 1) % 3]
      const ka = key(a), kb = key(b)
      const id = ka < kb ? `${ka}|${kb}` : `${kb}|${ka}`
      const hit = edges.get(id)
      if (hit) hit.count++
      else edges.set(id, { count: 1, a, b })
    }
  }
  for (const { count, a, b } of edges.values()) {
    if (count !== 1) continue
    const bottom = [a, b].map(index => {
      const x = positions[index * 3], y = positions[index * 3 + 1], z = positions[index * 3 + 2]
      const nx = normals[index * 3], ny = normals[index * 3 + 1], nz = normals[index * 3 + 2]
      const start = positions.length / 3
      positions.push(x, y, z - depth)
      normals.push(nx, ny, nz)
      // 裙边沿用边界点的 UV，正射影像才不会在接缝上跳到大图角上的颜色。
      uv.push(uv[index * 2], uv[index * 2 + 1])
      return start
    })
    face.indices.push(a, b, bottom[1], a, bottom[1], bottom[0])
  }
  return face
}

function buildTerrain(grid, source, sourceCount) {
  const positions = new Float32Array(grid.length * 3)
  const uv = new Float32Array(grid.length * 2)
  const indices = new Uint32Array((count - 1) * (count - 1) * 6)
  let p = 0, t = 0, n = 0
  for (let j = 0; j < count; j++) {
    const y = half - j / (count - 1) * 2 * half
    for (let i = 0; i < count; i++) {
      const x = -half + i / (count - 1) * 2 * half
      positions[p++] = x; positions[p++] = y; positions[p++] = grid[j * count + i]
      uv[n++] = i / (count - 1)
      uv[n++] = 1 - j / (count - 1)
    }
  }
  for (let j = 0; j < count - 1; j++) {
    for (let i = 0; i < count - 1; i++) {
      const k = j * count + i
      indices[t++] = k; indices[t++] = k + 1; indices[t++] = k + count
      indices[t++] = k + 1; indices[t++] = k + count + 1; indices[t++] = k + count
    }
  }
  const split = partitionDamTerrain({ positions, uv, normals: smoothNormals(grid, count), indices }, damFace.polygon)
  // 粗网格切出来的坝面只有 11.5 m 精度：坝顶那条 3 m 宽的坎会被切成一排锯齿。
  // 用原始 DEM 重采样的高密度块替换它（粗网格的洞保持不变，两块边界同在水下/坝脚）。
  const surface = buildDamSurface(source, sourceCount)
  if (surface && surface.positions.length) split.face = surface
  return split
}

/**
 * Normals from a blurred height field. The raw grid carries canopy texture at a
 * few metres; using it as a lighting normal paints vertical streaks on slopes.
 */
function smoothNormals(grid, n) {
  const radius = Math.max(2, Math.round(n / 48))
  const pass = (source, horizontal) => {
    const out = new Float32Array(n * n)
    for (let j = 0; j < n; j++) {
      for (let i = 0; i < n; i++) {
        let sum = 0
        for (let k = -radius; k <= radius; k++) {
          const u = horizontal ? Math.min(n - 1, Math.max(0, i + k)) : i
          const v = horizontal ? j : Math.min(n - 1, Math.max(0, j + k))
          sum += source[v * n + u]
        }
        out[j * n + i] = sum / (radius * 2 + 1)
      }
    }
    return out
  }
  const blurred = pass(pass(grid, true), false)
  const normals = new Float32Array(n * n * 3)
  const spacing = 2 * half / (n - 1)
  for (let j = 0; j < n; j++) {
    for (let i = 0; i < n; i++) {
      const left = blurred[j * n + Math.max(0, i - 1)]
      const right = blurred[j * n + Math.min(n - 1, i + 1)]
      const north = blurred[Math.max(0, j - 1) * n + i]
      const south = blurred[Math.min(n - 1, j + 1) * n + i]
      const dx = (right - left) / (2 * spacing)
      const dy = (north - south) / (2 * spacing)
      const length = Math.hypot(dx, dy, 1)
      const k = (j * n + i) * 3
      normals[k] = -dx / length
      normals[k + 1] = -dy / length
      normals[k + 2] = 1 / length
    }
  }
  return normals
}

/** Flood fill the pool from the lake seed, then clip its triangles at the water plane. */
function lakeMesh(grid, n, level) {
  const seedX = Math.round((meta.lake_seed.x + half) / (2 * half) * (n - 1))
  const seedY = Math.round((half - meta.lake_seed.y) / (2 * half) * (n - 1))
  // A plain flood fill leaks past the crest into the tailwater. Keep the pool on
  // the upstream side of the dam axis; a horizontal cut would be wrong wherever
  // the valley does not run north-south, so the axis comes from the asset's
  // recorded upstream direction.
  const dam = meta.objects.find(o => o.id === 'dam')
  const upstream = meta.pool_side?.upstream || [0, 1]
  const axisOffset = -25
  const edge = 3
  const reached = new Uint8Array(n * n)
  const stack = [seedY * n + seedX]
  reached[stack[0]] = 1
  while (stack.length) {
    const index = stack.pop()
    const row = (index / n) | 0, col = index - row * n
    const visit = (next) => {
      if (reached[next] || grid[next] > level) return
      const nextRow = (next / n) | 0, nextCol = next % n
      // Stop short of the data rim: the shader fades the last few percent so the
      // pool does not end in a straight table edge against the sky.
      if (nextRow < edge || nextCol < edge || nextRow > n - 1 - edge || nextCol > n - 1 - edge) return
      const y = half - nextRow / (n - 1) * 2 * half
      const x = -half + nextCol / (n - 1) * 2 * half
      if ((x - dam.x) * upstream[0] + (y - dam.y) * upstream[1] < axisOffset) return
      reached[next] = 1
      stack.push(next)
    }
    if (col > 0) visit(index - 1)
    if (col < n - 1) visit(index + 1)
    if (row > 0) visit(index - n)
    if (row < n - 1) visit(index + n)
  }
  const positions = [], uv = [], indices = []
  const clip = (poly, inside) => {
    const out = []
    for (let i = 0; i < poly.length; i++) {
      const a = poly[i], b = poly[(i + 1) % poly.length]
      const ia = inside(a), ib = inside(b)
      if (ia) out.push(a)
      if (ia !== ib) {
        const t = (level - a[2]) / (b[2] - a[2])
        out.push([a[0] + (b[0] - a[0]) * t, a[1] + (b[1] - a[1]) * t, level])
      }
    }
    return out
  }
  for (let j = 0; j < n - 1; j++) {
    for (let i = 0; i < n - 1; i++) {
      const k = j * n + i
      if (!(reached[k] || reached[k + 1] || reached[k + n] || reached[k + n + 1])) continue
      const x0 = -half + i / (n - 1) * 2 * half
      const x1 = -half + (i + 1) / (n - 1) * 2 * half
      const y0 = half - (j + 1) / (n - 1) * 2 * half
      const y1 = half - j / (n - 1) * 2 * half
      // 只要有一个角被填充到就整格输出，水面会越过上游切割线约一格（4 m），
      // 在坝顶细网格上露出成几个蓝色小点。格心再过一次同一条切割线。
      if (((x0 + x1) / 2 - dam.x) * upstream[0] + ((y0 + y1) / 2 - dam.y) * upstream[1] < axisOffset) continue
      const corners = {
        a: [x0, y1, grid[k]], b: [x1, y1, grid[k + 1]],
        c: [x0, y0, grid[k + n]], d: [x1, y0, grid[k + n + 1]],
      }
      const wet = [reached[k], reached[k + 1], reached[k + n], reached[k + n + 1]]
      const triangles = [[corners.a, corners.b, corners.c, [0, 1, 2]], [corners.b, corners.d, corners.c, [1, 3, 2]]]
      for (const [p0, p1, p2, idx] of triangles) {
        if (!idx.some(n2 => wet[n2])) continue
        const poly = clip([p0, p1, p2], p => p[2] <= level)
        if (poly.length < 3) continue
        const start = positions.length / 3
        for (const p of poly) {
          positions.push(p[0], p[1], level + 0.04)
          uv.push((p[0] + half) / (2 * half), (p[1] + half) / (2 * half))
        }
        for (let m = 1; m < poly.length - 1; m++) indices.push(start, start + m, start + m + 1)
      }
    }
  }
  return { positions, uv, indices }
}

function waterAppearance() {
  return new C.MaterialAppearance({
    material: waterMaterial,
    translucent: false,
    // The lake shade is authored in the shader; a second Phong pass would blow it out.
    flat: true,
    closed: false,
    faceForward: true,
    renderState: { cull: { enabled: false } },
  })
}

function makeWaterMaterial() {
  return new C.Material({ fabric: {
    type: 'PublicLake',
    uniforms: {
      shoreDistance: images.get('shore'), shoreMax: meta.shore_distance?.max_m || 120,
      time: 0, ambient: 1, sunIntensity: 0.6,
    },
    source: `
      float hash21(vec2 p) {
        p = fract(p * vec2(123.34, 456.21));
        p += dot(p, p + 45.32);
        return fract(p.x * p.y);
      }
      float noise(vec2 p) {
        vec2 a = floor(p), f = fract(p);
        vec2 u = f * f * (3.0 - 2.0 * f);
        return mix(mix(hash21(a), hash21(a + vec2(1.0, 0.0)), u.x),
          mix(hash21(a + vec2(0.0, 1.0)), hash21(a + vec2(1.0)), u.x), u.y);
      }
      czm_material czm_getMaterial(czm_materialInput surface) {
        czm_material m = czm_getDefaultMaterial(surface);
        // The DEM stores the flat water surface rather than bathymetry, so the
        // shallow tint uses distance to the recorded shoreline instead of depth.
        float offshore = texture(shoreDistance, surface.st).r * shoreMax;
        float shore = 1.0 - smoothstep(0.0, 24.0, offshore);
        vec2 p = surface.st * 3600.0;
        // Slow drift so the lake reads as water instead of a printed texture. The
        // amplitude stays low: the DEM has a flat water surface, not a wave model.
        float ripple = sin(p.x * 0.05 + time * 0.9) * sin(p.y * 0.043 - time * 0.7);
        float speck = noise(p * 0.02 + vec2(time * 0.02, -time * 0.015));
        vec3 deep = vec3(0.058, 0.108, 0.135);
        vec3 shallow = vec3(0.115, 0.175, 0.165);
        vec3 sky = vec3(0.420, 0.480, 0.500);
        vec3 body = mix(deep, shallow, shore * 0.7);
        body = mix(body, body * 1.15, speck * 0.4);
        vec3 viewDirection = normalize(surface.positionToEyeEC);
        // Ripples perturb the shading normal so the sun highlight moves with the
        // waves instead of being a fixed screen-space streak. The amplitude stays
        // small: a wide perturbation smeared the highlight into a flat grey sheet
        // that hid the water colour in front of the dam.
        vec3 nrm = normalize(surface.normalEC + vec3(
          sin(p.x * 0.05 + time * 0.9) * 0.012,
          cos(p.y * 0.043 - time * 0.7) * 0.012, 0.0));
        vec3 halfVector = normalize(czm_sunDirectionEC + viewDirection);
        float viewCosine = clamp(abs(dot(normalize(surface.normalEC), viewDirection)), 0.0, 1.0);
        // Grazing views used to wash the lake out to sky grey; keep more of the
        // water body colour and let only specular angles go bright.
        float fresnel = pow(1.0 - viewCosine, 4.0);
        body = mix(body, sky, 0.12 + fresnel * 0.34);
        body += ripple * 0.004;
        // Tight, warm sun glitter instead of a broad white sheet.
        float glint = pow(max(dot(nrm, halfVector), 0.0), 260.0) * sunIntensity * 0.55;
        // Cesium writes this material straight to the framebuffer without tone
        // mapping, so values authored for linear light must be lifted to read as water.
        vec3 shade = clamp(body * ambient * 1.95 + glint * vec3(1.0, 0.97, 0.9), vec3(0.04), vec3(0.80));
        // The bounded data block stops mid-lake. Fade the outer band into the sky
        // colour so the pool does not end in a straight table edge.
        float rim = max(abs(surface.st.s * 2.0 - 1.0), abs(surface.st.t * 2.0 - 1.0));
        float edge = smoothstep(0.90, 0.995, rim);
        vec3 haze = vec3(0.66, 0.75, 0.79);
        m.diffuse = mix(shade, haze, edge * 0.92);
        m.specular = 0.0;
        m.alpha = 1.0;
        return m;
      }`,
  }, translucent: false })
}

/**
 * 坝面材质：缓坡（坝顶路面、坝肩草地）直接贴正射影像；接近竖直的坝面改用
 * 混凝土。SWISSIMAGE 是俯视影像，贴到竖直面上会被拉成十几米长的黑白竖条，
 * 所以陡面只借它的低频明暗当污渍，基色另给，细颗粒与水渍用程序噪声补。
 * 陡缓按法线与当地“上”方向的夹角逐像素判断，不做网格拆分，免得在坝面上
 * 切出一条条影像/混凝土相间的竖带。
 */
function makeDamMaterial(ortho, up) {
  return new C.Material({ fabric: {
    type: 'PublicDamFace',
    uniforms: { image: ortho, ambient: 1, shade: 0.6, upDirection: up },
    source: `
      uniform sampler2D image;
      uniform float ambient;
      uniform float shade;
      uniform vec3 upDirection;
      float damHash(vec2 p) {
        p = fract(p * vec2(123.34, 456.21));
        p += dot(p, p + 45.32);
        return fract(p.x * p.y);
      }
      float damNoise(vec2 p) {
        vec2 a = floor(p), f = fract(p);
        vec2 u = f * f * (3.0 - 2.0 * f);
        return mix(mix(damHash(a), damHash(a + vec2(1.0, 0.0)), u.x),
          mix(damHash(a + vec2(0.0, 1.0)), damHash(a + vec2(1.0, 1.0)), u.x), u.y);
      }
      czm_material czm_getMaterial(czm_materialInput surface) {
        czm_material m = czm_getDefaultMaterial(surface);
        vec3 normal = normalize(surface.normalEC);
        vec2 st = surface.st;
        vec4 texel = texture(image, st);
        // SWISSIMAGE 的明暗只取低频部分，避免把拉伸后的条纹带进坝面。
        float lum = dot(texel.rgb, vec3(0.299, 0.587, 0.114));
        float stain = smoothstep(0.02, 0.85, lum);
        float grain = damNoise(st * 900.0) * 0.55 + damNoise(st * 260.0) * 0.45;
        // 正射影像贴到竖直面上，任何沿 st 取样的明暗都会被拉成竖条，所以污渍
        // 和水渍都压得很低，只保留低频脏迹，不追求照片级对比。
        vec3 concrete = vec3(0.50, 0.495, 0.478) * (0.86 + stain * 0.16) * (0.95 + grain * 0.10);
        float streak = damNoise(vec2(st.x * 640.0, st.y * 30.0));
        concrete *= 1.0 - smoothstep(0.55, 1.0, streak) * 0.08;
        float flatness = clamp(dot(normal, normalize(czm_viewRotation * upDirection)), 0.0, 1.0);
        vec3 albedo = mix(concrete, texel.rgb, smoothstep(0.55, 0.82, flatness));
        // 半兰伯特：坝面朝向接近背光，硬明暗交界会在弧面上切出一条条竖带。
        float ndl = dot(normal, czm_sunDirectionEC) * 0.5 + 0.5;
        m.diffuse = albedo * (ambient * 0.86 + ndl * shade * 0.62);
        m.specular = 0.0;
        m.alpha = 1.0;
        return m;
      }`,
  }, translucent: false })
}

function rebuildWater(level) {
  if (water) {
    viewer.scene.primitives.remove(water)
    groups.water = []
  }
  const data = lakeMesh(waterField, waterCount, level)
  if (!data.indices.length) return
  if (!waterMaterial) waterMaterial = makeWaterMaterial()
  water = addMesh(data, waterAppearance(), 'water')
  if (water) water.show = node('layers-panel')?.querySelector('[data-layer="water"]')?.checked ?? true
  viewer.scene.requestRender()
}

// 坝顶道路带曾经在这里生成：沿自动判读的坝顶线拉一条 6 m 宽的浅色带状面。
// 默认地形网格是 384²（一格约 11.5 m），而坝顶陡坎只有 2–4 m 宽，沿路采高程必然
// 跨过这条陡坎：最近邻取样得到整段跳变、双线性取样得到斜坡，两种画法在屏幕空间
// 都是坝顶一排白色尖刺/斜刺。与其用更假的几何去盖，不如把坝顶交给坝面材质和正射
// 影像本身（见 public/scenery/real/dam-face.json 的上下游外扩）。

let highlight
function clearHighlight() {
  if (!highlight) return
  viewer.entities.remove(highlight)
  highlight = undefined
  viewer.scene.requestRender()
}

function setHighlight(object) {
  clearHighlight()
  highlight = viewer.entities.add({
    position: point(object.position[0], object.position[1], object.position[2] + 1),
    ellipse: {
      semiMajorAxis: 36, semiMinorAxis: 36,
      height: object.position[2] + 1,
      material: color('#8fd3e82e'),
      outline: true,
      outlineColor: color('#8fd3e8cc'),
      outlineWidth: 2,
    },
  })
}

// A local orbit camera: Cesium's default 3D rotate is centred on the globe, which
// at a 1–2 km site reads as panning a photo. Orbit around a picked target instead.
const orbit = { target: null, heading: 218, pitch: -24, range: 1450 }
let orbitAnimation

function applyOrbit() {
  if (!orbit.target) return
  const transform = C.Transforms.eastNorthUpToFixedFrame(orbit.target)
  const heading = C.Math.toRadians(orbit.heading)
  const pitch = C.Math.toRadians(orbit.pitch)
  const cos = Math.cos(pitch)
  const offset = new C.Cartesian3(
    -orbit.range * cos * Math.sin(heading),
    -orbit.range * cos * Math.cos(heading),
    -orbit.range * Math.sin(pitch),
  )
  const eye = C.Matrix4.multiplyByPoint(transform, offset, new C.Cartesian3())
  const direction = C.Cartesian3.normalize(
    C.Cartesian3.subtract(orbit.target, eye, new C.Cartesian3()), new C.Cartesian3())
  const upENU = C.Matrix4.multiplyByPointAsVector(transform, new C.Cartesian3(0, 0, 1), new C.Cartesian3())
  const right = C.Cartesian3.normalize(C.Cartesian3.cross(direction, upENU, new C.Cartesian3()), new C.Cartesian3())
  const up = C.Cartesian3.cross(right, direction, new C.Cartesian3())
  viewer.camera.setView({ destination: eye, orientation: { direction, up } })
}

function animateOrbit(to, duration) {
  if (orbitAnimation) cancelAnimationFrame(orbitAnimation)
  const from = {
    target: orbit.target ? C.Cartesian3.clone(orbit.target) : C.Cartesian3.clone(to.target),
    heading: orbit.heading, pitch: orbit.pitch, range: orbit.range,
  }
  const delta = ((to.heading - from.heading + 540) % 360) - 180
  if (duration <= 0) {
    orbit.target = C.Cartesian3.clone(to.target)
    orbit.heading = to.heading
    orbit.pitch = to.pitch
    orbit.range = to.range
    applyOrbit()
    viewer.scene.requestRender()
    return
  }
  // Moving the orbit pivot a long way in a straight line looks like the camera
  // is being shoved through the valley. Pulling back a little mid-flight (and
  // settling back to the exact end range) reads as a fly-over instead.
  const span = C.Cartesian3.distance(from.target, to.target)
  const arc = reducedMotion ? 0 : Math.min(1, span / Math.max(300, Math.min(from.range, to.range)))
  const start = performance.now()
  let progress = 0
  const run = now => {
    // Clamp both ends: a requestAnimationFrame timestamp taken before a long
    // stall can be earlier than `start`, and a negative t made the ease
    // extrapolate the camera far outside the scene (a one-frame flash to 1e12 m
    // height). The per-frame step is also capped so a stalled frame cannot
    // teleport the camera to the end of the move in a single jump.
    const raw = Math.max(0, (now - start) / duration)
    progress = Math.min(1, Math.min(raw, progress + 0.2))
    const t = progress
    const e = t * t * (3 - 2 * t)
    const lift = 1 + 0.35 * arc * Math.sin(Math.PI * e)
    orbit.target = C.Cartesian3.lerp(from.target, to.target, e, new C.Cartesian3())
    orbit.heading = from.heading + delta * e
    orbit.pitch = from.pitch + (to.pitch - from.pitch) * e
    orbit.range = (from.range + (to.range - from.range) * e) * lift
    applyOrbit()
    viewer.scene.requestRender()
    if (t < 1) orbitAnimation = requestAnimationFrame(run)
    else { orbitAnimation = undefined; guardCamera() }
  }
  orbitAnimation = requestAnimationFrame(run)
}

/** Any direct input wins over an in-flight camera move. */
function stopFlight() {
  if (!orbitAnimation) return
  cancelAnimationFrame(orbitAnimation)
  orbitAnimation = undefined
}

let cruiseFrame
/** 平台 HUD 的「场景巡航」：绕坝慢速转；任何直接输入都会停，并回报父窗口。 */
function startCruise() {
  if (cruiseFrame) return
  const step = () => {
    orbit.heading = (orbit.heading + 0.16) % 360
    applyOrbit()
    viewer.scene.requestRender()
    cruiseFrame = requestAnimationFrame(step)
  }
  cruiseFrame = requestAnimationFrame(step)
}

function stopCruise(notify = true) {
  if (!cruiseFrame) return
  cancelAnimationFrame(cruiseFrame)
  cruiseFrame = undefined
  if (notify && window.parent !== window) {
    window.parent.postMessage({ type: 'ros:cruise', on: false }, location.origin)
  }
}

function pickGround(position) {
  const ray = viewer.camera.getPickRay(position)
  if (!ray) return undefined
  const origin = C.Matrix4.multiplyByPoint(inverseFrame, ray.origin, new C.Cartesian3())
  const direction = C.Matrix4.multiplyByPointAsVector(inverseFrame, ray.direction, new C.Cartesian3())
  C.Cartesian3.normalize(direction, direction)
  let previous = 0
  for (let t = 2; t < 12000; t += 3) {
    const x = origin.x + direction.x * t
    const y = origin.y + direction.y * t
    if (Math.abs(x) > half || Math.abs(y) > half) { previous = t; continue }
    const z = origin.z + direction.z * t
    if (z <= groundAt(x, y) + 0.5) {
      let low = previous, high = t
      for (let i = 0; i < 10; i++) {
        const mid = (low + high) / 2
        const mx = origin.x + direction.x * mid
        const my = origin.y + direction.y * mid
        const mz = origin.z + direction.z * mid
        if (mz <= groundAt(mx, my) + 0.5) high = mid
        else low = mid
      }
      const hx = origin.x + direction.x * high
      const hy = origin.y + direction.y * high
      return point(hx, hy, groundAt(hx, hy))
    }
    previous = t
  }
  return undefined
}

function panBy(dx, dy) {
  if (!orbit.target) return
  const scale = 2 * orbit.range * Math.tan(viewer.camera.frustum.fov / 2) / viewer.scene.canvas.clientHeight
  const shift = new C.Cartesian3()
  C.Cartesian3.multiplyByScalar(viewer.camera.rightWC, -dx * scale, shift)
  const vertical = C.Cartesian3.multiplyByScalar(viewer.camera.upWC, dy * scale, new C.Cartesian3())
  C.Cartesian3.add(shift, vertical, shift)
  const next = C.Cartesian3.add(orbit.target, shift, new C.Cartesian3())
  const local = C.Matrix4.multiplyByPoint(inverseFrame, next, new C.Cartesian3())
  local.x = Math.max(-half + 20, Math.min(half - 20, local.x))
  local.y = Math.max(-half + 20, Math.min(half - 20, local.y))
  orbit.target = point(local.x, local.y, Math.max(local.z, groundAt(local.x, local.y) + 1))
  applyOrbit()
  viewer.scene.requestRender()
}

let views = {
  overview: { target: [-60, -80, 690], heading: 218, pitch: -24, range: 1450 },
  dam: { target: [-5, -6, 686], heading: 218, pitch: -33, range: 820 },
  lake: { target: [-380, -500, 676], heading: 218, pitch: -26, range: 1650 },
}

function setView(name, initial = false) {
  const view = views[name]
  if (!view) return
  stopCruise()
  clearHighlight()
  animateOrbit({
    target: point(...view.target),
    heading: view.heading, pitch: view.pitch, range: view.range,
  }, initial ? 0 : 1.2 * motionScale)
  document.querySelectorAll('[data-view]').forEach(el => {
    const active = el.dataset.view === name
    el.classList.toggle('active', active)
    el.setAttribute('aria-pressed', String(active))
  })
}

const objects = {}
function registerObjects() {
  for (const item of meta.objects) {
    const spec = OBJECT_TEXT[item.id] || { name: item.id, kind: '场景对象', description: '影像判读的近似位置。' }
    objects[item.id] = { ...spec, id: item.id, position: [item.x, item.y, item.z] }
    const entity = viewer.entities.add({
      position: point(item.x, item.y, item.z + 6),
      point: {
        pixelSize: 9, color: color('#8fd3e8'), outlineColor: color('#08202c'),
        outlineWidth: 2, disableDepthTestDistance: 0,
        distanceDisplayCondition: new C.DistanceDisplayCondition(0, 9000),
      },
      label: {
        text: spec.name, font: '13px sans-serif', fillColor: color('#eaf4f7'),
        outlineColor: color('#07222e'), outlineWidth: 3,
        style: C.LabelStyle.FILL_AND_OUTLINE, pixelOffset: new C.Cartesian2(0, -22),
        showBackground: true, backgroundColor: color('#0b2734c9'),
        distanceDisplayCondition: new C.DistanceDisplayCondition(0, 5000),
      },
    })
    entity.sceneObjectId = item.id
    entity.show = document.querySelector('[data-layer="labels"]')?.checked ?? false
    groups.labels.push(entity)
  }
}

const OBJECT_TEXT = {
  dam: { name: '主坝', kind: '混凝土坝', description: '罗桑大坝坝顶。几何来自公开高程/表面模型与 SWISSIMAGE 10 厘米影像。' },
  spillway: { name: '溢洪道', kind: '泄水设施', description: '坝址东侧的溢洪道与闸室区域，位置由影像判读确定。' },
  powerhouse: { name: '厂房', kind: '发电设施', description: '坝下厂房与尾水区域。发电机组状态与出力未接入。' },
  switchyard: { name: '开关站', kind: '电气设施', description: '厂房下游的开关站场区，位置由影像判读确定。' },
  intake: { name: '取水口', kind: '取水设施', description: '库区一侧的进水口区域，具体闸门与运行状态未接入。' },
  overlook: { name: '坝区观景台', kind: '管理设施', description: '西坝肩高处的观景与停车区域。' },
}

// Per-object framing: upstream objects are viewed from the lake, everything at
// the dam or on the tailwater is viewed from downstream/above so the gorge does
// not hide the target. Ranges are close enough that the object fills the frame.
const FOCUS = {
  dam: { heading: 218, pitch: -17, range: 430 },
  spillway: { heading: 215, pitch: -21, range: 360 },
  powerhouse: { heading: 222, pitch: -16, range: 460 },
  switchyard: { heading: 222, pitch: -17, range: 310 },
  intake: { heading: 38, pitch: -21, range: 360 },
  overlook: { heading: 300, pitch: -17, range: 380 },
}

function focusObject(id) {
  const object = objects[id]
  if (!object) return
  stopCruise()
  const spec = FOCUS[id] || { heading: 218, pitch: -18, range: 500 }
  const target = [object.position[0], object.position[1], object.position[2] + 2]
  animateOrbit({ target: point(...target), heading: spec.heading, pitch: spec.pitch, range: spec.range },
    1.1 * motionScale)
  setHighlight(object)
  document.querySelectorAll('[data-view]').forEach(el => {
    el.classList.remove('active')
    el.setAttribute('aria-pressed', 'false')
  })
}

function pickObject(position) {
  const hit = viewer.scene.pick(position, 9, 9)
  const id = typeof hit?.id === 'string' ? hit.id : hit?.id?.sceneObjectId
  return id ? objects[id] : undefined
}

function bindEvents() {
  const canvas = viewer.scene.canvas
  const handler = new C.ScreenSpaceEventHandler(canvas)
  let drag = null
  let clickTimer
  const begin = mode => {
    // Grabbing the scene mid-flight used to fight the animation: each frame
    // overwrote the heading the drag had just set, so the camera stuttered.
    stopFlight()
    stopCruise()
    drag = { mode, moved: 0 }
    canvas.style.cursor = 'grabbing'
  }
  handler.setInputAction(() => begin('orbit'), C.ScreenSpaceEventType.LEFT_DOWN)
  handler.setInputAction(() => begin('pan'), C.ScreenSpaceEventType.MIDDLE_DOWN)
  handler.setInputAction(() => begin('pan'), C.ScreenSpaceEventType.RIGHT_DOWN)
  handler.setInputAction(event => {
    if (!drag) return
    // Cesium reuses its movement objects; retaining endPosition makes the next
    // delta zero because both references then contain the new coordinates.
    const dx = event.endPosition.x - event.startPosition.x
    const dy = event.endPosition.y - event.startPosition.y
    drag.moved += Math.abs(dx) + Math.abs(dy)
    if (drag.mode === 'orbit') {
      // Drag direction follows the platform twin (three.js OrbitControls):
      // dragging right moves the scene right. Because this camera is placed
      // opposite the compass bearing, that means the bearing has to grow.
      orbit.heading += dx * 0.25
      orbit.pitch = Math.max(-85, Math.min(-3, orbit.pitch - dy * 0.2))
      applyOrbit()
      viewer.scene.requestRender()
    } else {
      panBy(dx, dy)
    }
  }, C.ScreenSpaceEventType.MOUSE_MOVE)
  handler.setInputAction(event => {
    const mode = drag?.mode
    const moved = drag?.moved ?? 0
    drag = null
    canvas.style.cursor = 'grab'
    if (mode === 'orbit' && moved < 6) {
      // Wait out the double-click window before treating the press as a select,
      // otherwise a double click both selects an object and flies to it.
      const position = C.Cartesian2.clone(event.position)
      if (clickTimer) clearTimeout(clickTimer)
      clickTimer = setTimeout(() => {
        clickTimer = undefined
        const object = pickObject(position)
        if (!object) {
          clearHighlight()
          return
        }
        // Highlight is the only on-screen feedback in bare mode, where the host
        // hides the object panel; tell the host what was picked so it can show
        // a one-line hint instead of doing nothing visible.
        setHighlight(object)
        window.dispatchEvent(new CustomEvent('reservoir:select', {
          detail: { id: object.id, name: object.name, kind: object.kind, description: object.description, position: [...object.position] },
        }))
        if (window.parent !== window) {
          window.parent.postMessage({
            type: 'ros:select-object',
            id: object.id,
            name: object.name,
            description: object.description,
          }, location.origin)
        }
      }, 260)
    }
  }, C.ScreenSpaceEventType.LEFT_UP)
  const endDrag = () => { drag = null; canvas.style.cursor = 'grab' }
  handler.setInputAction(endDrag, C.ScreenSpaceEventType.MIDDLE_UP)
  handler.setInputAction(endDrag, C.ScreenSpaceEventType.RIGHT_UP)
  // Wheel zoom is bound to the raw event instead of Cesium's WHEEL action.
  // Cesium looks the action up by modifier keys, so a Mac trackpad pinch (which
  // browsers deliver as ctrl+wheel) found no handler and zoom did nothing at
  // all, while the twin's OrbitControls binds the raw wheel event and worked.
  const ZOOM_RATE = 0.0009
  // Trackpads send dozens of 1–5 px events per flick, so the notch rate barely
  // moves the camera. Measured against the twin with the same 10 × 10 px wheel:
  // about 40% closer there, which needs ~5× the per-pixel rate.
  const ZOOM_RATE_TRACKPAD = 0.005
  // A mouse notch is one big delta (~100 px) while a trackpad sends dozens of
  // 1–5 px events; capping a single event keeps the notch ~5% (OrbitControls'
  // dolly) and lets small trackpad deltas accumulate instead of jumping.
  canvas.addEventListener('wheel', event => {
    const amount = event.deltaMode === 1 ? event.deltaY * 40 : event.deltaMode === 2 ? event.deltaY * 120 : event.deltaY
    if (!Number.isFinite(amount) || amount === 0) return
    event.preventDefault()
    stopFlight()
    stopCruise()
    const notched = Math.abs(amount) >= 40
    const step = notched ? Math.max(-60, Math.min(60, amount)) : amount
    const rate = notched ? ZOOM_RATE : ZOOM_RATE_TRACKPAD
    // Far cap ~2× the widest preset (lake 1650 m): beyond that the 2 km site
    // shrinks to a postage stamp, which the twin's 1200 m cap never allows.
    orbit.range = Math.max(20, Math.min(3200, orbit.range * Math.exp(step * rate)))
    applyOrbit()
    viewer.scene.requestRender()
  }, { passive: false })
  handler.setInputAction(event => {
    // A double click also fires two LEFT_UP; drop the pending single-click pick
    // so the HUD does not open a panel in the middle of the camera move.
    if (clickTimer) { clearTimeout(clickTimer); clickTimer = undefined }
    const object = pickObject(event.position)
    if (object) { focusObject(object.id); return }
    const ground = pickGround(event.position)
    if (!ground) return
    // 0.6 s across the whole valley read as a lurch; scale the duration with how
    // far the pivot travels (the twin's object focus takes ~1.1 s).
    const span = orbit.target ? C.Cartesian3.distance(orbit.target, ground) : 0
    const duration = Math.min(1.4, 0.9 + span / 1600) * motionScale
    animateOrbit({
      target: ground,
      heading: orbit.heading,
      pitch: Math.min(orbit.pitch, -20),
      range: Math.min(orbit.range, 420),
    }, duration)
  }, C.ScreenSpaceEventType.LEFT_DOUBLE_CLICK)
  canvas.addEventListener('contextmenu', event => event.preventDefault())
  window.addEventListener('reservoir:focus', event => focusObject(event.detail?.id))
  window.addEventListener('reservoir:clear', clearHighlight)

  document.querySelectorAll('[data-view]').forEach(el => el.addEventListener('click', () => setView(el.dataset.view)))
  for (const name of ['env', 'layers', 'help']) {
    node(`${name}-button`)?.addEventListener('click', () => {
      const panel = node(`${name}-panel`)
      if (!panel) return
      const show = panel.hidden
      document.querySelectorAll('.popover').forEach(p => { p.hidden = true })
      document.querySelectorAll('[aria-controls]').forEach(b => b.setAttribute('aria-expanded', 'false'))
      panel.hidden = !show
      node(`${name}-button`).setAttribute('aria-expanded', String(show))
    })
  }
  document.querySelectorAll('[data-layer]').forEach(el => el.addEventListener('change', () => {
    groups[el.dataset.layer]?.forEach(item => { item.show = el.checked })
    viewer.scene.requestRender()
  }))
  node('reset-button')?.addEventListener('click', () => setView('overview'))
  let debounce
  node('water-level')?.addEventListener('input', event => {
    const level = Number(event.target.value)
    if (!Number.isFinite(level)) return
    updateGauge(level)
    const output = node('level-output')
    if (output) output.innerHTML = `${level.toFixed(1)} <small>m</small>`
    clearTimeout(debounce)
    debounce = setTimeout(() => rebuildWater(level), 90)
  })
  document.addEventListener('keydown', event => {
    if (event.key === 'Escape') {
      document.querySelectorAll('.popover').forEach(p => { p.hidden = true })
      document.querySelectorAll('[aria-controls]').forEach(b => b.setAttribute('aria-expanded', 'false'))
    }
    // Buttons keep focus after a click; only text entry and the slider should
    // swallow the 1/2/3 view shortcuts.
    const active = document.activeElement
    const tag = active?.tagName
    if (tag === 'INPUT' || tag === 'TEXTAREA' || tag === 'SELECT' || active?.isContentEditable) return
    const key = { '1': 'overview', '2': 'dam', '3': 'lake', '4': 'gauge' }[event.key]
    if (key) setView(key)
  })
  // 平台 HUD 的视角/巡航请求落到这里：实景层与孪生层共用同一套按钮，
  // 换的只是模型，不是功能。事件名与页面内部的 reservoir:select 成一套。
  window.addEventListener('reservoir:view', event => {
    const view = String(event.detail?.view || '')
    if (!view) return
    if (view === 'cruise') startCruise()
    else if (view === 'cruise-off') stopCruise(false)
    else setView(view)
  })
}

function groundAt(x, y) {
  const col = Math.max(0, Math.min(count - 1, Math.round((x + half) / (2 * half) * (count - 1))))
  const row = Math.max(0, Math.min(count - 1, Math.round((half - y) / (2 * half) * (count - 1))))
  return field[row * count + col]
}


function guardCamera() {
  const local = C.Matrix4.multiplyByPoint(inverseFrame, viewer.camera.positionWC, new C.Cartesian3())
  // Close-up presets (the gauge board) need a low eye; the 40 m clearance that
  // keeps wide shots above the ridge would push them out of frame.
  const clearance = orbit.range < 160 ? 3 : 40
  const minimum = groundAt(local.x, local.y) + clearance
  if (local.z >= minimum) return
  const lift = C.Matrix4.multiplyByPointAsVector(frame, new C.Cartesian3(0, 0, minimum - local.z), new C.Cartesian3())
  C.Cartesian3.add(viewer.camera.position, lift, viewer.camera.position)
  // A bare vertical lift tilts close-up shots away from the orbit target; re-aim
  // instead of leaving the subject off screen.
  if (orbit.target) {
    const eye = C.Cartesian3.clone(viewer.camera.positionWC, new C.Cartesian3())
    const direction = C.Cartesian3.normalize(
      C.Cartesian3.subtract(orbit.target, eye, new C.Cartesian3()), new C.Cartesian3())
    const upENU = C.Matrix4.multiplyByPointAsVector(frame, new C.Cartesian3(0, 0, 1), new C.Cartesian3())
    const right = C.Cartesian3.normalize(C.Cartesian3.cross(direction, upENU, new C.Cartesian3()), new C.Cartesian3())
    const up = C.Cartesian3.cross(right, direction, new C.Cartesian3())
    viewer.camera.setView({ destination: eye, orientation: { direction, up } })
  }
  viewer.scene.requestRender()
}

function fail(error) {
  if (sceneFailed) return
  sceneFailed = true
  console.error(error)
  const loading = node('loading')
  if (loading) loading.hidden = true
  if (node('error')) node('error').hidden = false
  if (node('error-message')) {
    node('error-message').textContent = `真实数据场景加载失败。请确认浏览器支持 WebGL 2、本地资产完整。${error?.message || error}`
  }
  document.documentElement.dataset.sceneReady = 'false'
}

/* ------------------------------------------------------------------------- *
 * Time of day, weather presets, animated water and an illustrative gauge.
 * Sun height comes from the site's own coordinates and IANA timezone, so the
 * clock matches the reservoir rather than the viewer's laptop. Weather is a
 * visual preset only; this page has no on-site weather feed.
 * ------------------------------------------------------------------------- */

const QUALITY = {
  low: { label: '流畅', dpr: 1.25, waterFps: 15, particles: 0.4, grade: false },
  balanced: { label: '均衡', dpr: 1.5, waterFps: 24, particles: 0.7, grade: true },
  high: { label: '高清', dpr: 2, waterFps: 30, particles: 1, grade: true },
}

const ENV = {
  quality: 'auto',
  timeMode: 'live',
  timestamp: Date.now(),
  playing: false,
  remaining: DAY_MS,
  condition: 'clear',
  animateWater: !reducedMotion,
  daylight: null,
  style: null,
}
const envTint = new C.Cartesian3(1, 1, 1)
const envNumbers = { desat: 0, night: 0, ambient: 1, shade: 0.6, sun: 0.6 }
let envTimer
let waterFrame
let waterClock = 0
let terrainMaterial
let damMaterial
let gradeStage
let rainStage
let gauge
let gaugeLabel
let gaugeLevel

/**
 * 太阳位置用的站址。默认是模型自己的站址（瑞士罗桑大坝）。
 *
 * 内嵌到平台孪生时必须换成平台站址：孪生 HUD 的「白昼/14:07」按平台水库算，
 * 模型却按瑞士当地算太阳。中国下午 14 点在瑞士是日出前，terrainAmbient 掉到
 * 0.2、直射为 0，整片实景就黑成一片（2026-11-10 反馈的「实景模型好黑」）。
 * 模型只是替身，光照按读数所属的水库走，才和 HUD 说的是同一件事。
 */
const sunOverride = (() => {
  const raw = new URLSearchParams(location.search).get('sun')
  if (!raw) return null
  const [latText, lonText, timezone] = raw.split(',')
  const lat = Number(latText)
  const lon = Number(lonText)
  if (!Number.isFinite(lat) || !Number.isFinite(lon)) return null
  if (Math.abs(lat) > 90 || Math.abs(lon) > 180) return null
  return { lat, lon, timezone: timezone || 'Asia/Shanghai' }
})()

function siteLocation() {
  if (sunOverride) return sunOverride
  return { lat: meta.center.lat, lon: meta.center.lon, timezone: meta.timezone || 'Europe/Zurich' }
}

/** 父窗口（平台孪生）推来的时间与天气：模型是替身，光照要跟 HUD 一致。 */
function acceptParentEnvironment(data) {
  const timestamp = Number(data.timestamp)
  if (Number.isFinite(timestamp)) {
    ENV.timestamp = timestamp
    // 交给父窗口驱动，自己的实时时钟不再覆盖，避免两边各走一套时间。
    ENV.timeMode = 'manual'
    ENV.playing = false
    ENV.remaining = 0
  }
  if (typeof data.condition === 'string' && Object.hasOwn(WEATHER_TEXT, data.condition)) {
    ENV.condition = data.condition
  }
  publishEnvironment()
  restartEnvironmentTimer()
}

function vec3FromHex(value) {
  const parsed = C.Color.fromCssColorString(value)
  envTint.x = parsed.red
  envTint.y = parsed.green
  envTint.z = parsed.blue
  return envTint
}

function buildStarfield() {
  const stars = node('sky-stars')
  if (!stars || stars.dataset.built) return
  const canvas = document.createElement('canvas')
  canvas.width = 1400
  canvas.height = 900
  const context = canvas.getContext('2d')
  // Fixed seed: the constellation must not reshuffle on every reload.
  let seed = 20261106
  const random = () => {
    seed = (seed * 1103515245 + 12345) % 2147483648
    return seed / 2147483648
  }
  for (let i = 0; i < 260; i++) {
    context.fillStyle = `rgba(233, 243, 255, ${0.35 + random() * 0.6})`
    context.beginPath()
    context.arc(random() * canvas.width, random() * canvas.height * 0.62, 0.35 + random() * 1.05, 0, Math.PI * 2)
    context.fill()
  }
  stars.style.backgroundImage = `url(${canvas.toDataURL('image/png')})`
  stars.dataset.built = 'true'
}

/** Stars must stop at the horizon; below it they would sparkle on the water. */
function positionStarLayer() {
  const stars = node('sky-stars')
  if (!stars || !viewer) return
  const height = viewer.scene.canvas.clientHeight
  const fov = viewer.camera.frustum.fov || C.Math.toRadians(50)
  const horizon = height / 2 + (height / (2 * Math.tan(fov / 2))) * Math.tan(viewer.camera.pitch)
  stars.style.height = `${Math.max(0, Math.min(height, horizon))}px`
  stars.style.bottom = 'auto'
}

// The platform twin caps its canvas at 6M device pixels; matching the budget
// keeps the two layers at a similar cost on large or Retina screens instead of
// this one rendering up to 2× DPR regardless of window size.
const AUTO_PIXEL_BUDGET = 6_000_000

function qualityRatio(name) {
  const device = Math.max(1, window.devicePixelRatio || 1)
  const tier = QUALITY[name] || QUALITY.balanced
  const ceiling = Math.min(device, tier.dpr)
  // A tier the user picked by hand wins; the budget only governs 'auto'.
  if (ENV.quality !== 'auto') return ceiling
  const rect = viewer.scene.canvas.getBoundingClientRect()
  const area = Math.max(1, rect.width) * Math.max(1, rect.height)
  return Math.max(1, Math.min(ceiling, Math.sqrt(AUTO_PIXEL_BUDGET / area)))
}

/** Applies a quality tier; 'auto' keeps the current one until measured. */
function applyQuality(name) {
  const tier = QUALITY[name] || QUALITY.balanced
  ENV.tier = name === 'auto' ? null : name
  const ratio = qualityRatio(QUALITY[name] ? name : 'auto')
  viewer.resolutionScale = ratio
  ENV.waterFps = tier.waterFps
  if (gradeStage) gradeStage.enabled = tier.grade
  if (rainStage) rainStage.enabled = tier.grade
  document.querySelectorAll('[data-quality]').forEach(el => {
    const active = el.dataset.quality === name
    el.setAttribute('aria-pressed', String(active))
    el.classList.toggle('active', active)
  })
  viewer.scene.requestRender()
}

/**
 * Auto tier: sample real frame cadence while the water is animating, then step
 * down once. This beats guessing from devicePixelRatio alone.
 */
function measureQuality() {
  if (ENV.quality !== 'auto' || ENV.autoMeasured) return
  const samples = []
  let last = performance.now()
  const probe = now => {
    samples.push(now - last)
    last = now
    if (samples.length < 45) { requestAnimationFrame(probe); return }
    ENV.autoMeasured = true
    const average = samples.slice(10).reduce((sum, value) => sum + value, 0) / Math.max(1, samples.length - 10)
    const picked = average > 42 ? 'low' : average < 17 ? 'high' : 'balanced'
    ENV.autoPicked = picked
    applyQuality(picked)
    renderEnvironmentHud()
  }
  requestAnimationFrame(probe)
}

function applyEnvironment() {
  const style = ENV.style
  if (!style) return
  // Cesium derives the atmosphere, the sun disc, czm_sunDirectionEC and the
  // directional light from the scene clock, so one timestamp drives all of them.
  if (viewer) viewer.clock.currentTime = C.JulianDate.fromDate(new Date(ENV.timestamp))
  const sky = node('sky')
  if (sky) {
    sky.style.background = `linear-gradient(180deg, ${style.skyTop} 0%, ${style.skyHorizon} 64%, ${mixHex(style.skyHorizon, '#ffffff', 0.08)} 100%)`
  }
  if (node('sky-stars')) node('sky-stars').style.opacity = String(style.starOpacity)
  // The tint is now only a weather/night grade; daylight itself comes from the
  // terrain and water shaders reading the sun direction.
  vec3FromHex(style.condition === 'clear' ? '#ffffff' : mixHex('#ffffff', '#d9e3ea', style.cloud * 0.5))
  envNumbers.desat = style.desaturate
  envNumbers.night = style.night
  envNumbers.ambient = style.terrainAmbient
  envNumbers.shade = style.terrainShade
  envNumbers.sun = style.sunIntensity
  if (rainStage) {
    rainStage.uniforms.uRain = style.precipitation === 'rain' ? (style.condition === 'rain' ? 0.85 : 0.3) : 0
    rainStage.uniforms.uSnow = style.precipitation === 'snow' ? 0.8 : 0
    rainStage.uniforms.uTime = performance.now() / 1000
    if (rainStage.uniforms.uRain + rainStage.uniforms.uSnow > 0) startRainAnimation()
    else stopRainAnimation()
  }
  if (terrainMaterial) {
    terrainMaterial.uniforms.ambient = envNumbers.ambient
    terrainMaterial.uniforms.shade = envNumbers.shade
  }
  if (damMaterial) {
    damMaterial.uniforms.ambient = envNumbers.ambient
    damMaterial.uniforms.shade = envNumbers.shade
  }
  for (const material of solidMaterials) {
    material.uniforms.ambient = envNumbers.ambient
    material.uniforms.shade = envNumbers.shade
  }
  if (waterMaterial) {
    waterMaterial.uniforms.ambient = 0.45 + style.day * 0.55
    waterMaterial.uniforms.sunIntensity = style.sunIntensity
  }
  if (viewer) {
    const sunlight = viewer.scene.light
    sunlight.color = color(style.sunColor)
    sunlight.intensity = 0.4 + style.sunIntensity * 1.1
  }
  if (viewer) viewer.scene.requestRender()
}

function renderEnvironmentHud() {
  const daylight = ENV.daylight
  if (!daylight) return
  if (node('env-time')) node('env-time').textContent = daylight.timeLabel
  if (node('env-date')) node('env-date').textContent = daylight.dateLabel
  if (node('env-phase')) node('env-phase').textContent = daylight.phase
  if (node('env-minute')) node('env-minute').value = String(daylight.minute)
  const live = ENV.timeMode === 'live'
  if (node('env-live')) {
    node('env-live').setAttribute('aria-pressed', String(live))
    node('env-live').classList.toggle('active', live)
  }
  if (node('env-play')) {
    node('env-play').setAttribute('aria-pressed', String(ENV.playing))
    node('env-play').classList.toggle('active', ENV.playing)
  }
  document.querySelectorAll('[data-weather]').forEach(el => {
    const active = el.dataset.weather === ENV.condition
    el.setAttribute('aria-pressed', String(active))
    el.classList.toggle('active', active)
  })
  document.querySelectorAll('[data-quality]').forEach(el => {
    const active = el.dataset.quality === ENV.quality
    el.setAttribute('aria-pressed', String(active))
    el.classList.toggle('active', active)
  })
  if (node('quality-note')) {
    const chosen = ENV.quality === 'auto'
      ? (ENV.autoPicked ? `自动 → ${QUALITY[ENV.autoPicked].label}` : '自动（测速中）')
      : QUALITY[ENV.quality].label
    node('quality-note').textContent = `画质 ${chosen} · ${Math.round(viewer.resolutionScale * 100)}% 分辨率`
  }
  if (node('clock-note')) {
    const mode = live ? '跟随当前' : ENV.playing ? '加速演示' : '手动时刻'
    node('clock-note').textContent = `站址时间 ${daylight.timeLabel} ${daylight.phase} · ${WEATHER_TEXT[ENV.condition]}（示意）· ${mode}`
  }
}

const WEATHER_TEXT = { clear: '晴', cloudy: '阴', rain: '雨', snow: '雪' }

function publishEnvironment() {
  ENV.daylight = daylightAt(ENV.timestamp, siteLocation())
  ENV.style = environmentStyle(ENV.daylight, ENV.condition)
  applyEnvironment()
  renderEnvironmentHud()
}

function restartEnvironmentTimer() {
  if (envTimer) clearTimeout(envTimer)
  envTimer = undefined
  if (ENV.timeMode === 'live' || ENV.playing) {
    envTimer = setTimeout(environmentTick, ENV.playing ? SOLAR_UPDATE_MS : 20000)
  }
  renderEnvironmentHud()
}

// 平台孪生会推 ros:env（时刻 + 天气）。只在被内嵌时接收，单独打开 real.html 不受影响。
if (window.parent !== window) {
  window.addEventListener('message', (event) => {
    if (event.origin !== location.origin || event.source !== window.parent) return
    if (event.data?.type === 'ros:env') acceptParentEnvironment(event.data)
  })
}

let lastEnvironmentElapsed = 0
function environmentTick() {
  envTimer = undefined
  const elapsed = performance.now() / 1000
  if (ENV.timeMode === 'live') {
    ENV.timestamp = Date.now()
  } else if (ENV.playing) {
    // 600x real time: a full day takes about 144 s, same pace as the twin.
    const delta = Math.max(0, Math.min(1, elapsed - lastEnvironmentElapsed)) * 600 * 1000
    ENV.timestamp += Math.min(ENV.remaining, delta)
    ENV.remaining -= Math.min(ENV.remaining, delta)
    if (ENV.remaining <= 0) ENV.playing = false
  }
  lastEnvironmentElapsed = elapsed
  publishEnvironment()
  restartEnvironmentTimer()
}

function setEnvironmentMinute(minute) {
  ENV.timestamp = timestampAtMinute(ENV.timestamp, minute, siteLocation().timezone)
  ENV.timeMode = 'manual'
  ENV.playing = false
  ENV.remaining = DAY_MS
  publishEnvironment()
  restartEnvironmentTimer()
}

function setEnvironmentLive() {
  ENV.timeMode = 'live'
  ENV.playing = false
  ENV.remaining = DAY_MS
  ENV.timestamp = Date.now()
  lastEnvironmentElapsed = performance.now() / 1000
  publishEnvironment()
  restartEnvironmentTimer()
}

function toggleEnvironmentPlay() {
  const next = !ENV.playing
  ENV.timeMode = 'manual'
  ENV.playing = next
  if (next && ENV.remaining <= 0) ENV.remaining = DAY_MS
  lastEnvironmentElapsed = performance.now() / 1000
  publishEnvironment()
  restartEnvironmentTimer()
}

function setWeatherPreset(condition) {
  if (!WEATHER_TEXT[condition]) return
  ENV.condition = condition
  if (rainStage) rainStage.uniforms.uWind = condition === 'snow' ? 3 : 9
  scheduleLightning()
  ENV.style = environmentStyle(ENV.daylight || daylightAt(ENV.timestamp, siteLocation()), ENV.condition)
  applyEnvironment()
  renderEnvironmentHud()
}

let rainFrame
/** Precipitation animates inside the render loop, so it needs its own cadence. */
function startRainAnimation() {
  if (rainFrame || !rainStage) return
  let last = 0
  const step = now => {
    rainFrame = undefined
    if (!rainStage || (rainStage.uniforms.uRain + rainStage.uniforms.uSnow) <= 0) return
    if (now - last >= 33) {
      last = now
      rainStage.uniforms.uTime = now / 1000
      viewer.scene.requestRender()
    }
    rainFrame = requestAnimationFrame(step)
  }
  rainFrame = requestAnimationFrame(step)
}

function stopRainAnimation() {
  if (rainFrame) cancelAnimationFrame(rainFrame)
  rainFrame = undefined
}

function startWaterAnimation() {
  if (waterFrame || !ENV.animateWater) return
  let last = performance.now()
  let lastRender = 0
  const step = now => {
    waterFrame = undefined
    if (!ENV.animateWater || !waterMaterial) return
    const delta = Math.min(80, Math.max(0, now - last))
    last = now
    waterClock += delta / 1000
    // Cadence follows the quality tier; the lake drift is slow enough for it.
    if (now - lastRender >= 1000 / (ENV.waterFps || 24)) {
      lastRender = now
      waterMaterial.uniforms.time = waterClock
      viewer.scene.requestRender()
    }
    waterFrame = requestAnimationFrame(step)
  }
  last = performance.now()
  waterFrame = requestAnimationFrame(step)
}

function stopWaterAnimation() {
  if (waterFrame) cancelAnimationFrame(waterFrame)
  waterFrame = undefined
  if (waterMaterial) waterMaterial.uniforms.time = 0
}

/** Board face: 0.1 m ticks, 0.5 m labels, a water band and a reading line. */
function gaugeTexture(level) {
  const canvas = document.createElement('canvas')
  canvas.width = 256
  canvas.height = 1024
  const context = canvas.getContext('2d')
  const top = 680.8, bottom = 673.6
  const y = value => 24 + (top - value) / (top - bottom) * (canvas.height - 48)
  context.fillStyle = '#e8ebe3'
  context.fillRect(0, 0, canvas.width, canvas.height)
  context.fillStyle = 'rgba(70, 142, 152, 0.55)'
  context.fillRect(0, y(level), canvas.width, canvas.height - y(level))
  context.strokeStyle = '#2f3b3d'
  context.lineWidth = 2
  context.strokeRect(1, 1, canvas.width - 2, canvas.height - 2)
  context.font = '600 26px sans-serif'
  context.textAlign = 'left'
  context.textBaseline = 'middle'
  for (let value = 674; value <= 680.5001; value += 0.1) {
    const tick = y(value)
    const major = Math.abs(value * 2 - Math.round(value * 2)) < 1e-6
    context.strokeStyle = '#26302f'
    context.lineWidth = major ? 3 : 1.5
    context.beginPath()
    context.moveTo(0, tick)
    context.lineTo(major ? 74 : 44, tick)
    context.stroke()
    if (major) {
      context.fillStyle = '#1f2b2a'
      context.fillText(value.toFixed(1), 84, tick)
    }
  }
  context.fillStyle = '#d9482f'
  context.fillRect(0, y(level) - 3, canvas.width, 6)
  // The reading lives in a fixed badge; anchoring it to the waterline collided
  // with the tick labels at low water.
  context.fillStyle = '#152422'
  context.fillRect(10, 14, canvas.width - 20, 66)
  context.fillStyle = '#f4f7f2'
  context.font = '700 32px sans-serif'
  context.textAlign = 'center'
  context.fillText(`${level.toFixed(2)} m`, canvas.width / 2, 50)
  context.textAlign = 'left'
  return canvas
}

function updateGauge(level) {
  if (!gauge || !Number.isFinite(level)) return
  if (gaugeLevel !== null && Math.abs(gaugeLevel - level) < 0.005) return
  gaugeLevel = level
  gauge.plane.material = new C.ImageMaterialProperty({ image: gaugeTexture(level), color: C.Color.WHITE })
  if (gaugeLabel) gaugeLabel.label.text = `示意水尺 ${level.toFixed(2)} m`
}

/**
 * The board stands in the lake just upstream of the dam, so the reading is the
 * model water surface. It is an illustration of a gauge, not an installed one.
 * Two planes instead of a box: box UVs left the back face untraceable, whereas a
 * plane keeps one clean printed face and a plain concrete back.
 */
function registerGauge() {
  const dam = meta.objects.find(entry => entry.id === 'dam')
  if (!dam) return
  const upstream = meta.pool_side?.upstream || [0, 1]
  const gx = dam.x + upstream[0] * 26
  const gy = dam.y + upstream[1] * 26
  const faceHeight = (680.8 + 673.6) / 2
  const position = point(gx, gy, faceHeight)
  // Build the board basis explicitly (X width, Y up, Z normal facing downstream).
  // Heading/pitch/roll left the plane edge-on; a basis matrix is unambiguous.
  const normal = C.Cartesian3.normalize(new C.Cartesian3(-upstream[0], -upstream[1], 0), new C.Cartesian3())
  const up = new C.Cartesian3(0, 0, 1)
  const right = C.Cartesian3.normalize(C.Cartesian3.cross(up, normal, new C.Cartesian3()), new C.Cartesian3())
  const boardUp = C.Cartesian3.cross(normal, right, new C.Cartesian3())
  const orientationFor = direction => {
    const basis = C.Cartesian3.clone(direction, new C.Cartesian3())
    const side = C.Cartesian3.normalize(C.Cartesian3.cross(up, basis, new C.Cartesian3()), new C.Cartesian3())
    const vertical = C.Cartesian3.cross(basis, side, new C.Cartesian3())
    const local = C.Matrix4.fromColumnMajorArray([
      side.x, side.y, side.z, 0,
      vertical.x, vertical.y, vertical.z, 0,
      basis.x, basis.y, basis.z, 0,
      0, 0, 0, 1,
    ])
    const world = C.Matrix4.multiply(C.Transforms.eastNorthUpToFixedFrame(position), local, new C.Matrix4())
    return C.Quaternion.fromRotationMatrix(C.Matrix4.getMatrix3(world, new C.Matrix3()))
  }
  const orientation = orientationFor(normal)
  const back = orientationFor(C.Cartesian3.negate(normal, new C.Cartesian3()))
  const dimensions = new C.Cartesian2(1.6, 7.2)
  gaugeLevel = meta.lake_surface_m
  gauge = viewer.entities.add({
    position,
    orientation,
    plane: {
      plane: new C.Plane(C.Cartesian3.UNIT_Z, 0),
      dimensions,
      material: new C.ImageMaterialProperty({ image: gaugeTexture(gaugeLevel), color: C.Color.WHITE }),
    },
  })
  viewer.entities.add({
    position,
    orientation: back,
    plane: {
      plane: new C.Plane(C.Cartesian3.UNIT_Z, -0.03),
      dimensions,
      material: C.Color.fromCssColorString('#8b8f85'),
    },
  })
  // Separate label above the board: a label on the box itself is hidden behind
  // the board face once the gauge view moves close.
  gaugeLabel = viewer.entities.add({
    position: point(gx, gy, 681.6),
    label: {
      text: `示意水尺 ${gaugeLevel.toFixed(2)} m`,
      font: '13px sans-serif', fillColor: color('#f2f7f4'), outlineColor: color('#0b2734'), outlineWidth: 3,
      style: C.LabelStyle.FILL_AND_OUTLINE, pixelOffset: new C.Cartesian2(0, -14),
      showBackground: true, backgroundColor: color('#0b2734c9'),
      distanceDisplayCondition: new C.DistanceDisplayCondition(0, 320),
    },
  })
  views.gauge = { target: [gx, gy, 677.2], heading: 218, pitch: -6, range: 24 }
  // 平台 HUD 的「下游水尺」在实景层落到坝下尾水河段：同一个坝址、同一个读数口径，
  // 只是换了一处公开数据场景，按钮不该因为换了模型就失效。
  const toeX = dam.x - upstream[0] * 55
  const toeY = dam.y - upstream[1] * 55
  views.tailwater = {
    target: [toeX, toeY, groundAt(toeX, toeY) + 6],
    heading: 218, pitch: -20, range: 420,
  }
}

function initEnvironment() {
  buildStarfield()
  gradeStage = viewer.scene.postProcessStages.add(new C.PostProcessStage({
    fragmentShader: `
      uniform sampler2D colorTexture;
      uniform vec3 uTint;
      uniform float uDesat;
      uniform float uNight;
      in vec2 v_textureCoordinates;
      void main() {
        vec4 color = texture(colorTexture, v_textureCoordinates);
        vec3 rgb = color.rgb;
        float lum = dot(rgb, vec3(0.299, 0.587, 0.114));
        rgb = mix(rgb, vec3(lum), uDesat);
        rgb *= uTint;
        rgb += vec3(0.004, 0.010, 0.022) * uNight;
        out_FragColor = vec4(rgb, color.a);
      }`,
    uniforms: {
      uTint: () => envTint,
      uDesat: () => envNumbers.desat,
      uNight: () => envNumbers.night,
    },
  }))
  rainStage = viewer.scene.postProcessStages.add(new C.PostProcessStage({
    fragmentShader: `
      uniform sampler2D colorTexture;
      uniform sampler2D depthTexture;
      uniform float uTime;
      uniform float uRain;
      uniform float uSnow;
      uniform float uWind;
      in vec2 v_textureCoordinates;

      float hash21(vec2 p) {
        p = fract(p * vec2(123.34, 456.21));
        p += dot(p, p + 45.32);
        return fract(p.x * p.y);
      }

      void main() {
        vec4 color = texture(colorTexture, v_textureCoordinates);
        vec3 rgb = color.rgb;
        if (uRain + uSnow > 0.001) {
          // Scene distance at this pixel, so streaks behind a ridge are dropped.
          float depth = czm_readDepth(depthTexture, v_textureCoordinates);
          vec4 eye = czm_windowToEyeCoordinates(gl_FragCoord.xy, depth);
          // Camera-space z can come out negative; length() is sign-safe.
          float sceneDistance = length(eye.xyz);
          float aspect = czm_viewport.z / czm_viewport.w;
          vec2 p = vec2(v_textureCoordinates.x * aspect, v_textureCoordinates.y);
          for (int i = 0; i < 3; i++) {
            float fi = float(i);
            float layerDistance = 40.0 + fi * 70.0;
            // Depth-based culling is disabled: czm_windowToEyeCoordinates returned
            // values that dropped every pixel in this scene. Rain/snow are drawn
            // without occlusion until a verified depth conversion replaces this.
            if (false) continue;
            vec2 grid = vec2(240.0, 96.0) * (1.0 - fi * 0.08);
            vec2 q = p * grid;
            q.x += uTime * (0.5 + fi * 0.35) + uWind * 0.03;
            q.y += uTime * (5.0 + fi * 1.4);
            vec2 cell = floor(q);
            vec2 local = fract(q);
            float rnd = hash21(cell + fi * 17.0);
            float drop = step(rnd, uRain * 0.20);
            float streak = (1.0 - smoothstep(0.0, 0.012, local.x)) * smoothstep(0.55, 0.92, local.y);
            rgb += vec3(0.72, 0.84, 0.93) * streak * drop * (0.42 - fi * 0.10);
            float flake = step(rnd, uSnow * 0.12);
            float dotMask = smoothstep(0.86, 0.99, 1.0 - length(local - 0.5));
            rgb += vec3(0.97, 0.99, 1.0) * dotMask * flake * (0.9 - fi * 0.2);
          }
        }
        out_FragColor = vec4(rgb, color.a);
      }`,
    uniforms: {
      uTime: 0,
      uRain: 0,
      uSnow: 0,
      uWind: 9,
    },
  }))
  applyQuality(ENV.quality)
  measureQuality()
  scheduleLightning()
  registerGauge()
  publishEnvironment()
  startWaterAnimation()
  // Opt-in handle used by the browser acceptance script; it exposes no data.
  if (new URLSearchParams(location.search).has('debug')) {
    window.__sceneDebug = {
      viewer, meta, ENV, rainStage, gradeStage, terrainMaterial, waterMaterial,
      // 验收用：镜头是否还在飞行，以及轨道参数。
      orbitState: () => ({ animating: Boolean(orbitAnimation), heading: orbit.heading, pitch: orbit.pitch, range: orbit.range }),
    }
  }
}

let lightningTimer
/** Occasional flash during rain; skipped for reduced-motion users. */
function scheduleLightning() {
  clearTimeout(lightningTimer)
  lightningTimer = undefined
  const flash = node('lightning')
  if (!flash) return
  flash.classList.remove('flash')
  if (ENV.condition !== 'rain' || reducedMotion) return
  lightningTimer = setTimeout(() => {
    flash.classList.add('flash')
    setTimeout(() => flash.classList.remove('flash'), 220)
    scheduleLightning()
  }, 7000 + Math.random() * 9000)
}

function bindEnvironmentEvents() {
  node('env-minute')?.addEventListener('input', event => {
    const minute = Number(event.target.value)
    if (Number.isFinite(minute)) setEnvironmentMinute(minute)
  })
  node('env-live')?.addEventListener('click', setEnvironmentLive)
  node('env-play')?.addEventListener('click', toggleEnvironmentPlay)
  document.querySelectorAll('[data-weather]').forEach(el => {
    el.addEventListener('click', () => setWeatherPreset(el.dataset.weather))
  })
  document.querySelectorAll('[data-quality]').forEach(el => {
    el.addEventListener('click', () => {
      ENV.quality = el.dataset.quality
      ENV.autoMeasured = true
      applyQuality(ENV.quality)
      renderEnvironmentHud()
    })
  })
  node('env-water')?.addEventListener('change', event => {
    ENV.animateWater = Boolean(event.target.checked)
    if (ENV.animateWater) startWaterAnimation()
    else stopWaterAnimation()
    viewer.scene.requestRender()
  })
  document.addEventListener('visibilitychange', () => {
    if (document.hidden) { stopWaterAnimation(); stopRainAnimation() }
    else if (ENV.animateWater) startWaterAnimation()
  })
}


/** Downscale the ortho before upload when the GPU cannot take 8192². */
function fitImage(image, limit) {
  const side = Math.min(image.width, image.height, limit)
  if (side >= image.width && side >= image.height) return image
  const canvas = document.createElement('canvas')
  canvas.width = side
  canvas.height = side
  const context = canvas.getContext('2d')
  context.imageSmoothingQuality = 'high'
  context.drawImage(image, 0, 0, side, side)
  return canvas
}

function loadImage(name, onProgress) {
  if (!onProgress) {
    // image.decode() can stay pending in some embedded WebKit builds; onload
    // resolves reliably and is enough for a plain texture upload.
    return new Promise((resolve, reject) => {
      const image = new Image()
      image.onload = () => resolve(image)
      image.onerror = () => reject(new Error(`image failed: ${name}`))
      image.src = asset(name)
    })
  }
  return new Promise((resolve, reject) => {
    const request = new XMLHttpRequest()
    request.open('GET', asset(name))
    request.responseType = 'blob'
    request.onprogress = event => {
      if (event.lengthComputable && event.total > 0) onProgress(event.loaded / event.total)
    }
    request.onload = () => {
      const url = URL.createObjectURL(request.response)
      const image = new Image()
      image.onload = () => { URL.revokeObjectURL(url); resolve(image) }
      image.onerror = () => { URL.revokeObjectURL(url); reject(new Error(`${name} 无法解码`)) }
      image.src = url
    }
    request.onerror = () => reject(new Error(`${name} 下载失败`))
    request.send()
  })
}

async function start() {
  C.Ion.defaultAccessToken = ''
  meta = await (await fetch(asset('meta.json'))).json()
  if (meta.views) views = meta.views
  half = meta.half_m
  const params = new URLSearchParams(location.search)
  const loadMessage = node('load-message')

  origin = C.Cartesian3.fromDegrees(meta.center.lon, meta.center.lat, 0)
  frame = C.Transforms.eastNorthUpToFixedFrame(origin)
  inverseFrame = C.Matrix4.inverseTransformation(frame, new C.Matrix4())

  // Create the widget first so the texture budget can follow the actual GPU limit
  // instead of failing outright on a 4096-max machine.
  viewer = new C.CesiumWidget('scene', {
    globe: false, baseLayer: false, skyBox: false, skyAtmosphere: new C.SkyAtmosphere(), sun: true, moon: false,
    animation: false, timeline: false, baseLayerPicker: false, geocoder: false, homeButton: false,
    sceneModePicker: false, navigationHelpButton: false, fullscreenButton: false, infoBox: false,
    selectionIndicator: false,
    scene3DOnly: true,
    requestRenderMode: true, maximumRenderTimeChange: Infinity, shadows: false,
    contextOptions: { webgl: { alpha: true, antialias: true } },
    creditContainer: document.createElement('div'),
  })
  const scene = viewer.scene
  // The atmosphere and the sun disc both read Cesium's own ephemeris, so the
  // clock must be the single source of truth for "what time is it on site".
  viewer.clock.shouldAnimate = false
  scene.skyAtmosphere.show = true
  scene.backgroundColor = C.Color.TRANSPARENT
  scene.fog.enabled = false
  scene.postProcessStages.fxaa.enabled = false
  // Match the DPR the model-viewer screenshot uses; ?dpr=1.25 is available for
  // slow machines and the headless acceptance run.
  viewer.resolutionScale = Math.min(window.devicePixelRatio, Number(params.get('dpr')) || 2)
  // Relief is baked into the albedo as a cartographic hillshade, so the terrain is
  // drawn unlit. A second dynamic light on top of the aerial photo made steep,
  // canopy-rough slopes streak vertically and look painted.
  const direction = C.Matrix4.multiplyByPointAsVector(frame, new C.Cartesian3(-0.42, 0.36, -0.83), new C.Cartesian3())
  scene.light = new C.DirectionalLight({
    direction: C.Cartesian3.normalize(direction, direction),
    color: color('#fff4e2'), intensity: 1.6,
  })
  // The custom orbit handler owns all pointer input.
  scene.screenSpaceCameraController.enableInputs = false
  viewer.camera.frustum.fov = C.Math.toRadians(50)
  viewer.camera.frustum.near = 0.5
  viewer.camera.frustum.far = 40000

  if (loadMessage) loadMessage.textContent = '读取 swissALTI3D 0.5 米高程与 SWISSIMAGE 10 厘米影像'
  const [demBuffer, orthoImage, shore] = await Promise.all([
    fetch(asset(meta.dem.file)).then(r => r.arrayBuffer()),
    loadImage(meta.ortho.file, fraction => {
      if (loadMessage) loadMessage.textContent = `读取 SWISSIMAGE 10 厘米影像 ${Math.round(fraction * 100)}%`
    }),
    meta.shore_distance ? loadImage(meta.shore_distance.file) : Promise.resolve(null),
  ])
  const stored = new Float32Array(demBuffer)
  const target = meta.grid.size
  // Keep the full DEM in the asset, but avoid synchronously constructing two
  // million terrain triangles on every desktop load; ?res=1024 remains available.
  const render = Math.max(128, Math.min(target, Number(params.get('res')) || meta.render_max || 384))
  count = render
  field = resampleGrid(stored, target, render)
  // The pool does not need the full terrain grid; 512 keeps slider rebuilds cheap
  // and is indistinguishable at screen scale. Override with ?water=1024.
  waterCount = Math.max(128, Math.min(render, Number(params.get('water')) || 512))
  waterField = resampleGrid(stored, target, waterCount)

  const maxTexture = C.ContextLimits.maximumTextureSize || 4096
  const requested = Number(params.get('tex')) || meta.ortho.size
  const ortho = fitImage(orthoImage, Math.min(maxTexture, requested))
  if (shore) images.set('shore', shore)
  if (loadMessage) loadMessage.textContent = '构建三维地形与库面'

  terrainMaterial = new C.Material({ fabric: {
    type: 'PublicTerrain',
    uniforms: { image: ortho, ambient: 1, shade: 0.6 },
    source: `
      uniform sampler2D image;
      uniform float ambient;
      uniform float shade;
      czm_material czm_getMaterial(czm_materialInput surface) {
        czm_material m = czm_getDefaultMaterial(surface);
        vec4 texel = texture(image, surface.st);
        // Smooth normals + Cesium's own sun direction: the relief now follows the
        // same sun as the atmosphere instead of a baked north-west hillshade.
        vec3 normal = normalize(surface.normalEC);
        float ndl = max(dot(normal, czm_sunDirectionEC), 0.0);
        m.diffuse = texel.rgb * (ambient + ndl * shade);
        m.specular = 0.0;
        m.alpha = 1.0;
        return m;
      }`,
  }, translucent: false })
  const built = buildTerrain(field, stored, target)
  addMesh({ positions: built.positions, uv: built.uv, normals: built.normals, indices: built.indices }, new C.MaterialAppearance({
    material: terrainMaterial, translucent: false, flat: true, closed: false,
    faceForward: true, renderState: { cull: { enabled: false } },
  }), 'terrain', 'terrain')
  if (built.face.indices.length) {
    // 坝面补丁同时管坝坡与坝顶路面：一个材质里按坡度逐像素在混凝土与影像之间过渡。
    damMaterial = makeDamMaterial(ortho, C.Cartesian3.normalize(origin, new C.Cartesian3()))
    addMesh(built.face, new C.MaterialAppearance({
      material: damMaterial, translucent: false, flat: true, closed: false,
      faceForward: true, renderState: { cull: { enabled: false } },
    }), 'terrain')
  }

  const skirt = buildSkirt(field)
  addMesh(skirt, new C.MaterialAppearance({
    material: daylightSolid('#33403a'),
    translucent: false, flat: true, closed: false,
    renderState: { cull: { enabled: false } },
  }), 'terrain')

  registerObjects()
  // The public DEM stores a flat water surface, not bathymetry, so lowering the
  // level would drain the whole pool instead of exposing a slope. Only raising it
  // produces a physically meaningful inundation extent from this data, and the
  // ceiling is the lowest crest/road point: above that the model would show water
  // standing over the dam without any spillway discharge.
  const slider = node('water-level')
  const surface = Math.round(meta.lake_surface_m * 10) / 10
  const crests = (meta.dam_crest || []).map(p => p[2]).filter(Number.isFinite)
  const crest = crests.length ? Math.min(...crests) : (meta.objects.find(o => o.id === 'dam')?.z ?? meta.lake_surface_m + 8)
  const ceiling = Math.min(meta.lake_surface_m + 12, crest - 0.3)
  if (slider) {
    slider.min = String(surface)
    slider.max = String(Math.round(ceiling * 10) / 10)
    slider.step = '0.5'
    slider.value = String(surface)
    if (node('level-output')) node('level-output').innerHTML = `${meta.lake_surface_m.toFixed(1)} <small>m</small>`
    if (node('water-note')) {
      node('water-note').textContent = `记录水面 ${meta.lake_surface_m.toFixed(1)} m · 推演上限 ${ceiling.toFixed(1)} m（按坝顶控制）· 非实测水位`
    }
  }
  rebuildWater(meta.lake_surface_m)
  setView('overview', true)
  bindEvents()
  initEnvironment()
  bindEnvironmentEvents()

  // The first requested render can finish before expensive geometry is ready.
  // Never leave an invisible overlay consuming pointer events while it settles.
  if (node('loading')) node('loading').style.pointerEvents = 'none'
  let frames = 0
  scene.postRender.addEventListener(() => {
    guardCamera()
    positionStarLayer()
    // requestRenderMode may only produce one or two frames; waiting for a third
    // leaves the opaque loading layer over the canvas and blocks all input.
    if (frames++ !== 0) return
    if (node('loading')) {
      node('loading').classList.add('loaded')
      setTimeout(() => { node('loading').hidden = true }, reducedMotion ? 0 : 350)
    }
    document.documentElement.dataset.sceneReady = 'true'
    window.dispatchEvent(new CustomEvent('reservoir:ready'))
  })
  scene.renderError.addEventListener((_scene, error) => fail(error))
  viewer.useDefaultRenderLoop = true
  scene.requestRender()
}

document.getElementById('retry-button')?.addEventListener('click', () => location.reload())
start().catch(fail)
