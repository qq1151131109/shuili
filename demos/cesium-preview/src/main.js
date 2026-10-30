import * as C from '@cesium/engine'
import 'cesium/Build/Cesium/Widgets/widgets.css'
import './style.css'
import {
  SETTINGS, sampleHeight, terrainMesh, waterMesh, seededRandom,
  constructionField, DAM_SECTION, damHeight, fittedSurface,
} from './geometry.mjs'

const base = '/cesium-preview/'
const asset = name => `${base}scenery/${name}`
const color = hex => C.Color.fromCssColorString(hex)
const origin = C.Cartesian3.fromDegrees(110, 30, 0) // Synthetic local ENU, not a surveyed site.
const frame = C.Transforms.eastNorthUpToFixedFrame(origin)
const inverseFrame = C.Matrix4.inverseTransformation(frame, new C.Matrix4())
const point = (x, y, z) => C.Matrix4.multiplyByPoint(frame, new C.Cartesian3(x, y, z), new C.Cartesian3())
const groups = { terrain: [], water: [], engineering: [], trees: [], labels: [] }
const images = new Map()
const reducedMotion = window.matchMedia('(prefers-reduced-motion: reduce)').matches
let viewer, field, water, waterMaterial, engineeringLines
let sceneFailed = false

const objects = {
  dam: {
    id: 'dam', name: '主坝 · 土石坝', kind: 'engineering',
    description: '合成土石坝，展示护坡格栅、分层马道、坝顶道路与排水设施。工程尺寸为视觉示意，未经现场测绘。',
    position: [-50, -125, 142], range: 1500,
  },
  gate: {
    id: 'gate', name: '溢洪道与闸房', kind: 'gate',
    description: '三孔闸室、泄槽及消力池的空间示意。闸门工况、开度与实时流量未接入；当前未演示泄洪。',
    position: [510, 5, 178], range: 850,
  },
  level: {
    id: 'level', name: '坝前水位站', kind: 'station',
    description: '坝前水位观测设施位置示意。未接入水位计或实时观测，底部滑杆仅改变合成库面。',
    position: [-290, 114, 167], range: 620,
  },
  camera: {
    id: 'camera', name: '坝顶视频监控', kind: 'video',
    description: '视频立杆与摄像机位置示意。未连接现场摄像头或视频平台，无实时视频。',
    position: [295, -9, 187], range: 520,
  },
  office: {
    id: 'office', name: '水库管理区', kind: 'building',
    description: '管理用房、停车场与巡检道路的合成空间示意，不对应现场建筑或人员信息。',
    position: [-480, -490, 121], range: 820,
  },
  intake: {
    id: 'intake', name: '取水塔', kind: 'engineering',
    description: '取水塔与检修栈桥的合成空间示意，未接入供水或设备状态。',
    position: [-355, 250, 171], range: 750,
  },
}

function geometry(data) {
  const attributes = {
    position: new C.GeometryAttribute({
      componentDatatype: C.ComponentDatatype.DOUBLE,
      componentsPerAttribute: 3, values: new Float64Array(data.positions),
    }),
  }
  if (data.uv) attributes.st = new C.GeometryAttribute({
    componentDatatype: C.ComponentDatatype.FLOAT,
    componentsPerAttribute: 2, values: new Float32Array(data.uv),
  })
  const result = new C.Geometry({
    attributes, indices: new Uint32Array(data.indices),
    primitiveType: C.PrimitiveType.TRIANGLES,
    boundingSphere: C.BoundingSphere.fromVertices(data.positions),
  })
  return C.GeometryPipeline.computeNormal(result)
}

function material(hex, texture, repeat = 1) {
  return texture
    ? C.Material.fromType('Image', {
      image: images.get(texture), repeat: new C.Cartesian2(repeat, repeat), color: color(hex),
    })
    : C.Material.fromType('Color', { color: color(hex) })
}

function mesh(data, mat, group = 'engineering', id) {
  if (!data.indices.length) return undefined
  const primitive = viewer.scene.primitives.add(new C.Primitive({
    geometryInstances: new C.GeometryInstance({ geometry: geometry(data), modelMatrix: frame, id }),
    appearance: new C.MaterialAppearance({
      // Water resolves its own bounded sky reflection and sun glint. Applying
      // Cesium's Phong pass again would add an uncontrolled HDR specular term.
      material: mat, translucent: false, flat: group === 'water', closed: false,
      faceForward: true, renderState: { cull: { enabled: false } },
    }),
    asynchronous: false, compressVertices: false, allowPicking: Boolean(id), shadows: C.ShadowMode.DISABLED,
  }))
  groups[group].push(primitive)
  return primitive
}

function quad(points, mat, group = 'engineering', repeat = 1, id) {
  return mesh({
    positions: points.flat(), uv: [0, 0, repeat, 0, repeat, repeat, 0, repeat],
    indices: [0, 1, 2, 0, 2, 3],
  }, mat, group, id)
}

function box(x, y, z, sx, sy, sz, hex, id) {
  const position = point(x, y, z + sz / 2)
  const entity = viewer.entities.add({
    position,
    orientation: C.Transforms.headingPitchRollQuaternion(position, new C.HeadingPitchRoll()),
    box: { dimensions: new C.Cartesian3(sx, sy, sz), material: color(hex), shadows: C.ShadowMode.DISABLED },
  })
  entity.sceneObjectId = id
  groups.engineering.push(entity)
  return entity
}

// One primitive for all narrow rails, posts and engineering linework.
function line(points, hex, width = 1.4, group = 'engineering', id) {
  if (group === 'engineering') {
    engineeringLines.add({
      positions: points.map(p => point(...p)), width,
      material: C.Material.fromType('Color', { color: color(hex) }), id,
    })
  } else {
    const entity = viewer.entities.add({
      polyline: { positions: points.map(p => point(...p)), width, material: color(hex), arcType: C.ArcType.NONE },
    })
    groups[group].push(entity)
  }
}

function label(x, y, z, text, id) {
  const entity = viewer.entities.add({
    position: point(x, y, z),
    label: {
      text, font: '13px sans-serif', fillColor: color('#f2f5ed'),
      outlineColor: color('#203632'), outlineWidth: 3,
      style: C.LabelStyle.FILL_AND_OUTLINE, pixelOffset: new C.Cartesian2(0, -24),
      showBackground: true, backgroundColor: color('#18342bc9'),
      distanceDisplayCondition: new C.DistanceDisplayCondition(0, 6000),
    },
  })
  entity.sceneObjectId = id
  entity.show = false
  groups.labels.push(entity)
}

function canvasTexture(size, draw) {
  const canvas = document.createElement('canvas')
  canvas.width = canvas.height = size
  draw(canvas.getContext('2d'), size)
  return canvas
}

function prepareSurfaceTextures() {
  images.set('slope-grass', canvasTexture(512, (ctx, size) => {
    const random = seededRandom(4409)
    ctx.fillStyle = '#8b7f6c'
    ctx.fillRect(0, 0, size, size)
    for (let i = 0; i < 52000; i++) {
      const tone = random()
      ctx.fillStyle = tone < .3 ? '#67675b' : tone < .65 ? '#a09580' : '#b2a38b'
      ctx.globalAlpha = .15 + random() * .35
      const x = random() * size, y = random() * size
      ctx.fillRect(x, y, .5 + random() * 2.5, .5 + random() * 3)
    }
    ctx.globalAlpha = 1
  }))
  const elevation = document.createElement('canvas')
  elevation.width = SETTINGS.nx
  elevation.height = SETTINGS.ny
  const ctx = elevation.getContext('2d')
  const pixels = ctx.createImageData(elevation.width, elevation.height)
  for (let j = 0; j < SETTINGS.ny; j++) for (let i = 0; i < SETTINGS.nx; i++) {
    const k = ((SETTINGS.ny - 1 - j) * SETTINGS.nx + i) * 4
    const value = Math.max(0, Math.min(255, Math.round(field[j * SETTINGS.nx + i] / 800 * 255)))
    pixels.data[k] = pixels.data[k + 1] = pixels.data[k + 2] = value
    pixels.data[k + 3] = 255
  }
  ctx.putImageData(pixels, 0, 0)
  images.set('elevation', elevation)
}

function makeDam() {
  const grass = material('#ffffff', 'slope-grass')
  const rock = material('#e3dfcf', 'riprap.jpg')
  const concrete = material('#ece9dc', 'concrete.jpg')
  // Variable-width earthfill faces meet their abutments at the terrain intersection.
  mesh(fittedSurface(field, DAM_SECTION.slice(0, 6)), grass, 'engineering', 'dam')
  mesh(fittedSurface(field, [[12, 177], [235, 76]]), rock, 'engineering', 'dam')
  for (const [a, b] of [[-210, -195], [-105, -92]]) {
    const z = damHeight((a + b) / 2) + .35
    mesh(fittedSurface(field, [[a, z], [b, z]], -780, 470), concrete, 'engineering', 'dam')
    // The dark inner gutter makes the maintenance bench read as a real ledge.
    mesh(fittedSurface(field, [[b - 1.0, z + .15], [b, z + .15]], -780, 470), material('#65685c'))
  }
  const segments = [[-333, -210], [-195, -105], [-92, -12]]
  for (const [from, to] of segments) {
    for (let x = -745; x < 465; x += 26) {
      const rows = []
      for (let y = from; y <= to; y += 4) rows.push([y, damHeight(y) + .42])
      rows.push([to, damHeight(to) + .42])
      mesh(fittedSurface(field, rows, x - .48, x + .48), concrete)
    }
    for (let y = from + 24; y < to; y += 24) {
      mesh(fittedSurface(field, [[y - .45, damHeight(y - .45) + .42], [y + .45, damHeight(y + .45) + .42]]), concrete)
    }
  }
  // Crest slab, two-lane asphalt, shoulders, parapet and accurately scaled markings.
  mesh(fittedSurface(field, [[-12, 177.4], [12, 177.4]], -780, 555), concrete, 'engineering', 'dam')
  mesh(fittedSurface(field, [[-5.5, 177.65], [5.5, 177.65]], -780, 555), material('#e4e7e3', 'asphalt.jpg'))
  for (let x = -730; x < 553; x += 15) {
    if (sampleHeight(field, x, 0) > 177.5) continue
    quad([[x, -.13, 177.81], [x + 7, -.13, 177.81], [x + 7, .13, 177.81], [x, .13, 177.81]], material('#dfd1a4'))
  }
  for (const y of [-5.0, 5.0]) {
    const lane = []
    for (let x = -750; x <= 555; x += 8) {
      if (sampleHeight(field, x, y) <= 177.5) lane.push([x, y, 177.84])
    }
    if (lane.length > 1) line(lane, '#dcdcc8', 1)
  }
  for (const y of [-10, 10]) {
    const rail = []
    for (let x = -750; x <= 557; x += 8) {
      if (sampleHeight(field, x, y) > 177.6) continue
      rail.push([x, y, 179.0])
    }
    if (rail.length > 1) line(rail, '#d5d5c8', 1.6)
    for (let x = -750; x <= 555; x += 12) {
      if (sampleHeight(field, x, y) < 177.7) line([[x, y, 177.8], [x, y, 179.1]], '#c4c9bc', 1.3)
    }
  }
  for (let x = -480; x <= 450; x += 95) {
    if (sampleHeight(field, x, -8.2) > 177) continue
    line([[x, -8.2, 177.8], [x, -8.2, 184.5], [x + 2.5, -7, 184.5]], '#727d7a', 1.8)
    box(x + 2.5, -7, 184.25, 2, .9, .35, '#cdd3ca')
  }
  // Stair treads sit on the slope and stop exactly at each berm.
  const stairX = -300
  for (let y = -330; y < -14; y += 2.2) {
    const z = damHeight(y) + .6
    if (sampleHeight(field, stairX, y) > z) continue
    quad([[stairX - 2, y, z], [stairX + 2, y, z], [stairX + 2, y + 1.2, z], [stairX - 2, y + 1.2, z]], concrete)
  }
  for (const x of [stairX - 2.4, stairX + 2.4]) {
    line(DAM_SECTION.slice(0, 6).map(([y, z]) => [x, y, z + 1.8]), '#bec7b7', 1.2)
  }
  mesh(fittedSurface(field, [[-347, 77.3], [-336, 77.3]], -700, 470), material('#c1c9bd', 'asphalt.jpg'))
  for (const [id, object] of Object.entries(objects)) label(...object.position, object.name, id)
}

function road(points, width, fixedHeight) {
  const positions = [], uv = [], indices = []
  for (let i = 0; i < points.length; i++) {
    const p = points[i], prev = points[Math.max(0, i - 1)], next = points[Math.min(points.length - 1, i + 1)]
    const dx = next[0] - prev[0], dy = next[1] - prev[1], length = Math.hypot(dx, dy) || 1
    for (const side of [-1, 1]) {
      const x = p[0] - dy / length * width / 2 * side
      const y = p[1] + dx / length * width / 2 * side
      const z = fixedHeight ?? sampleHeight(field, x, y) + .65
      positions.push(x, y, z)
      uv.push((side + 1) / 2, i / 3)
    }
    if (i < points.length - 1) {
      const k = i * 2
      indices.push(k, k + 1, k + 2, k + 1, k + 3, k + 2)
    }
  }
  mesh({ positions, uv, indices }, material('#ced3c7', 'asphalt.jpg'))
  // A narrow pale shoulder, rather than glowing screen-space highway lines.
  for (const side of [0, 1]) {
    const edge = []
    for (let i = side * 3; i < positions.length; i += 6) edge.push([positions[i], positions[i + 1], positions[i + 2] + .05])
    line(edge, '#b4b3a2', 1.3)
  }
}

function makeSpillway() {
  const concrete = material('#e6e4d9', 'concrete.jpg')
  const x0 = 475, x1 = 545
  const profile = [[-570, 78.7], [-450, 79.2], [-400, 84], [-100, 129], [45, 153], [170, 153]]
  mesh(fittedSurface(field, profile, x0, x1, .7), concrete, 'engineering', 'gate')
  // Continuous tall sidewalls, including visible outer thickness and capped crests.
  for (const x of [x0, x1]) for (let i = 1; i < profile.length; i++) {
    const [a, za] = profile[i - 1], [b, zb] = profile[i]
    const topA = za + (a > -90 ? 24 : 7), topB = zb + (b > -90 ? 24 : 7)
    quad([[x, a, za], [x, b, zb], [x, b, topB], [x, a, topA]], concrete, 'engineering', 3, 'gate')
    const outside = x + (x === x0 ? -4 : 4)
    quad([[outside, a, za - 2], [outside, b, zb - 2], [outside, b, topB], [outside, a, topA]], concrete, 'engineering', 3, 'gate')
    quad([[x, a, topA], [outside, a, topA], [outside, b, topB], [x, b, topB]], concrete)
  }
  // Three steel gates, piers, lifting hall and narrow access windows.
  for (let i = 0; i < 4; i++) box(477 + i * 22, 48, 153, 4, 34, 27, '#c1c4b9', 'gate')
  for (let i = 0; i < 3; i++) {
    const x = 488 + i * 22
    box(x, 47, 154, 17, 2.6, 21, '#51635c', 'gate')
    for (let z = 157; z < 174; z += 4) box(x, 45.5, z, 17, 1, .55, '#78847a', 'gate')
    box(x, 48, 180, 6, 9, 4, '#748983', 'gate')
    line([[x, 47, 173], [x, 47, 184]], '#a7b2a8', 1.4, 'engineering', 'gate')
  }
  box(510, 49, 185, 77, 23, 12, '#d2d4c8', 'gate')
  box(510, 49, 197, 81, 26, 1.5, '#697773', 'gate')
  for (let x = 481; x < 547; x += 10) box(x, 37.2, 189, 6.8, .6, 4.5, '#4a6866', 'gate')
  // Dry stilling basin: no fictional release plume or discharge animation.
  box(510, -535, 76.8, 82, 144, 1.5, '#aaafa2', 'gate')
  for (let x = 483; x < 545; x += 14) box(x, -570, 78.3, 5, 8, 4, '#b6bbaf', 'gate')
  box(510, -605, 76.8, 83, 4, 4, '#bdc1b4', 'gate')
  road(Array.from({ length: 28 }, (_, i) => {
    const t = i / 27
    return [558 + 90 * Math.sin(t * 2.2), -40 - 790 * t]
  }), 9)
  // Narrow waterside inspection bridge and the intake tower, visibly founded below water.
  box(-355, 250, 92, 22, 24, 88, '#b9bfb1', 'intake')
  box(-355, 250, 180, 28, 29, 14, '#d0d2c6', 'intake')
  box(-355, 250, 194, 31, 32, 1.5, '#657572', 'intake')
  for (const x of [-363, -354, -345]) box(x, 235.2, 184, 5, .5, 5, '#54716d', 'intake')
  box(-355, 133, 178, 5, 212, 2.5, '#b9c0b4', 'intake')
  for (const x of [-357.4, -352.6]) {
    line([[x, 28, 181.5], [x, 236, 181.5]], '#d0d5c8', 1.3, 'engineering', 'intake')
    for (let y = 30; y < 235; y += 12) line([[x, y, 180.5], [x, y, 181.5]], '#b6c0b6', 1.2)
  }
}

function makeBuildings() {
  const slab = material('#d8d8c8', 'concrete.jpg')
  // The source field contains this level terrace; retain that surveyed-like foundation.
  quad([[-555, -572, 105.4], [-392, -572, 105.4], [-392, -424, 105.4], [-555, -424, 105.4]], slab, 'engineering', 6, 'office')
  box(-482, -466, 105.5, 61, 24, 16, '#d5d3bc', 'office')
  box(-477, -530, 105.5, 39, 20, 9, '#cbcbb7', 'office')
  const roof = material('#777e77', 'riprap.jpg')
  quad([[-516, -480, 121.5], [-448, -480, 121.5], [-448, -466, 126], [-516, -466, 126]], roof, 'engineering', 3, 'office')
  quad([[-516, -466, 126], [-448, -466, 126], [-448, -452, 121.5], [-516, -452, 121.5]], roof, 'engineering', 3, 'office')
  box(-477, -530, 114.5, 43, 24, 1.3, '#697c78', 'office')
  for (const x of [-506, -495, -484, -473, -462]) for (const z of [109, 116]) {
    box(x, -478.2, z, 5.8, .4, 3, '#4c6866', 'office')
  }
  box(-481, -478.6, 105.5, 5, .8, 7, '#596b66', 'office')
  box(-417, -447, 105.5, 13, 12, 6, '#d2d1bb', 'office')
  for (let x = -542; x < -410; x += 13) line([[x, -560, 105.7], [x + 8, -560, 105.7], [x + 8, -546, 105.7]], '#d8d6c0', 1)
  for (const y of [-570, -426]) line([[-552, y, 107], [-394, y, 107]], '#abb6a4', 1.2)
  road(Array.from({ length: 75 }, (_, i) => {
    const t = i / 74
    return [-548 - 280 * t + 100 * Math.sin(t * 5), -525 - 1300 * t]
  }), 9)
  // Waterside road follows the existing bank elevation, with a high-water setback.
  const bank = []
  for (let y = 80; y < 3550; y += 38) {
    let x = -450
    while (x > -1700 && sampleHeight(field, x, y) < 166) x -= 8
    bank.push([x - 18, y])
  }
  road(bank, 7)
  // A small water station and a genuine selectable camera assembly.
  box(-290, 111, 151, 4, 5, 15, '#c2c8bb', 'level')
  box(-290, 111, 166, 8, 8, 6, '#d3d7cc', 'level')
  box(-290, 111, 172, 9, 9, 1, '#526e69', 'level')
  box(-290, 65, 171, 3, 92, 1.2, '#bdc7bb', 'level')
  for (let z = 145; z < 166; z += 2) box(-287.8, 108, z, .3, .4, .7, '#eee4be', 'level')
  line([[295, -9, 177.8], [295, -9, 187.5], [298, -9, 187.5]], '#89978f', 2.6, 'engineering', 'camera')
  box(298, -9, 186.8, 3.5, 1.5, 1.5, '#cdd6ca', 'camera')
  box(300, -9, 187, .5, 1.3, 1.1, '#324b4c', 'camera')
  box(295, -9, 178, 1.6, 1.6, 2, '#8e9c91', 'camera')
  // Quiet physical picking proxies for tiny facilities: conventional map symbols,
  // depth tested and scaled down with distance, no permanent labels over the landscape.
  for (const id of ['level', 'camera']) {
    const object = objects[id]
    const entity = viewer.entities.add({
      position: point(...object.position.map((v, i) => i === 2 ? v + 8 : v)),
      point: {
        pixelSize: 8, color: color('#9ebdb4'), outlineColor: color('#e4e8d6'), outlineWidth: 1,
        scaleByDistance: new C.NearFarScalar(400, 1.2, 6000, .55),
      },
    })
    entity.sceneObjectId = id
    groups.engineering.push(entity)
  }
}

// Rounded, irregular volumetric crowns. A few hundred local crowns in three batches;
// distant forest detail comes from the orthophoto-style terrain, never alpha cards.
function makeTrees(trees) {
  const random = seededRandom(10933)
  const batches = Array.from({ length: 3 }, () => ({ positions: [], uv: [], indices: [] }))
  const used = new Set()
  let count = 0
  function crown(data, x, y, z, radius, height) {
    const rings = 7, sides = 10, start = data.positions.length / 3
    const wobble = random() * 6.28
    for (let ring = 0; ring <= rings; ring++) {
      const phi = .02 + ring / rings * (Math.PI - .04)
      for (let side = 0; side <= sides; side++) {
        const theta = side / sides * Math.PI * 2
        const r = Math.sin(phi) * radius * (1 + .11 * Math.sin(theta * 3 + wobble + ring))
        data.positions.push(x + Math.cos(theta) * r, y + Math.sin(theta) * r, z + Math.cos(phi) * height)
        data.uv.push(side / sides, ring / rings)
        if (ring < rings && side < sides) {
          const k = start + ring * (sides + 1) + side
          data.indices.push(k, k + sides + 1, k + 1, k + 1, k + sides + 1, k + sides + 2)
        }
      }
    }
  }
  for (const [x, y, , h, variant] of trees) {
    if (y > 1100 || y < -1400 || Math.abs(x) > 1250) continue
    if (x > 420 && x < 740 && y > -850 && y < 350) continue
    if (Math.abs(x) < 750 && y > -365 && y < 280) continue
    const z = sampleHeight(field, x, y)
    if (z < 165) continue
    const cell = `${Math.floor(x / 26)},${Math.floor(y / 26)}`
    if (used.has(cell)) continue
    used.add(cell)
    const height = h * .6
    crown(batches[variant], x, y, z + height * .62, height * .42, height * .57)
    if (random() > .4) crown(batches[variant], x + height * .22, y - height * .16, z + height * .5, height * .32, height * .43)
    if (++count >= 620) break
  }
  for (let i = 0; i < batches.length; i++) {
    const mat = new C.Material({ fabric: {
      type: `SolidCanopy${i}`, uniforms: { leaf: new C.Cartesian3(.19 + i * .012, .255 + i * .016, .12 + i * .008) },
      source: `
        czm_material czm_getMaterial(czm_materialInput surface) {
          czm_material m = czm_getDefaultMaterial(surface);
          float fine = sin(surface.st.x * 71.0 + surface.st.y * 43.0) * sin(surface.st.y * 89.0 - surface.st.x * 51.0);
          m.diffuse = leaf * (0.92 + fine * 0.065);
          m.specular = 0.02;
          m.alpha = 1.0;
          return m;
        }`,
    }, translucent: false })
    mesh(batches[i], mat, 'trees')
  }
}

function makeWater(level) {
  if (water) {
    viewer.scene.primitives.remove(water)
    groups.water = []
  }
  if (waterMaterial) {
    waterMaterial.uniforms.waterLevel = level
  } else waterMaterial = new C.Material({ fabric: {
    type: 'ReservoirWater',
    uniforms: {
      elevation: images.get('elevation'), waterLevel: level, phase: 0,
      enuUp: C.Matrix4.multiplyByPointAsVector(frame, C.Cartesian3.UNIT_Z, new C.Cartesian3()),
      enuEast: C.Matrix4.multiplyByPointAsVector(frame, C.Cartesian3.UNIT_X, new C.Cartesian3()),
      enuNorth: C.Matrix4.multiplyByPointAsVector(frame, C.Cartesian3.UNIT_Y, new C.Cartesian3()),
    },
    source: `
      float hash21(vec2 p) {
        p = fract(p * vec2(123.34, 456.21));
        p += dot(p, p + 45.32);
        return fract(p.x * p.y);
      }
      float smoothNoise(vec2 p) {
        vec2 a = floor(p), f = fract(p);
        vec2 u = f * f * (3.0 - 2.0 * f);
        return mix(mix(hash21(a), hash21(a + vec2(1.0, 0.0)), u.x),
          mix(hash21(a + vec2(0.0, 1.0)), hash21(a + vec2(1.0)), u.x), u.y);
      }
      float waveHeight(vec2 p) {
        vec2 q = p + vec2(smoothNoise(p * 0.19), smoothNoise(p * 0.15 + 17.0)) * 2.4;
        return sin(dot(q, vec2(0.71, 0.38)) + phase) * 0.35
          + sin(dot(q, vec2(-0.31, 1.15)) - phase * 0.63) * 0.18
          + smoothNoise(q * 2.2) * 0.24 + smoothNoise(q * 5.1) * 0.08;
      }
      czm_material czm_getMaterial(czm_materialInput surface) {
        czm_material m = czm_getDefaultMaterial(surface);
        vec2 metres = surface.st * 600.0;
        vec2 uv = vec2((metres.x + 5200.0) / 10400.0, (metres.y + 3600.0) / 11800.0);
        uv = (uv * vec2(384.0, 448.0) + 0.5) / vec2(385.0, 449.0);
        float ground = texture(elevation, uv).r * 800.0;
        float depth = max(0.0, waterLevel - ground);
        float shore = exp(-depth * 0.16);
        vec2 p = metres / 10.0;
        float h = waveHeight(p);
        float dx = (waveHeight(p + vec2(0.14, 0.0)) - h) / 0.14;
        float dy = (waveHeight(p + vec2(0.0, 0.14)) - h) / 0.14;
        vec3 eastEC = normalize(czm_viewRotation * enuEast);
        vec3 northEC = normalize(czm_viewRotation * enuNorth);
        vec3 normalEC = normalize(czm_viewRotation * enuUp - eastEC * dx * 0.06 - northEC * dy * 0.06);
        m.normal = normalEC;
        vec3 viewDirection = normalize(surface.positionToEyeEC);
        float viewCosine = clamp(abs(dot(normalEC, viewDirection)), 0.0, 1.0);
        float fresnel = pow(1.0 - viewCosine, 4.0);
        float cloud = smoothNoise(metres / 730.0) * 0.6 + smoothNoise(metres / 260.0) * 0.4;
        vec3 deep = vec3(0.055, 0.17, 0.155);
        vec3 shallow = vec3(0.19, 0.255, 0.165);
        vec3 body = mix(deep, shallow, shore * 0.65);
        vec3 sky = mix(vec3(0.25, 0.33, 0.33), vec3(0.37, 0.42, 0.39), cloud);
        vec3 reflection = mix(body, sky, 0.12 + fresnel * 0.34);
        // An energy-bounded reflection lobe preserves glints without allowing a
        // white sheet at any camera pitch, directional-light intensity or HDR mode.
        vec3 reflectedLight = reflect(-normalize(czm_lightDirectionEC), normalEC);
        float glint = pow(max(dot(reflectedLight, viewDirection), 0.0), 115.0);
        float brokenGlint = glint * (0.35 + 0.65 * smoothNoise(p * 1.7));
        reflection += vec3(0.13, 0.125, 0.105) * brokenGlint;
        reflection += (h - 0.3) * 0.008;
        m.diffuse = clamp(reflection, vec3(0.025), vec3(0.48, 0.52, 0.47));
        m.specular = 0.0;
        m.shininess = 1.0;
        m.alpha = 1.0;
        return m;
      }`,
  }, translucent: false })
  water = mesh(waterMesh(field, level), waterMaterial, 'water')
  water.show = document.querySelector('[data-layer="water"]')?.checked ?? true
  viewer.scene.requestRender()
}

const views = {
  overview: { target: [0, 500, 130], heading: 28, pitch: -32, range: 3100 },
  dam: { target: [10, 100, 138], heading: 337, pitch: -24, range: 1930 },
  cove: { target: [0, 2150, 143], heading: 20, pitch: -35, range: 3200 },
}

function setView(name, initial = false) {
  const view = views[name]
  if (!view) return
  viewer.camera.flyToBoundingSphere(new C.BoundingSphere(point(...view.target), 1), {
    duration: initial || reducedMotion ? 0 : 1.5,
    offset: new C.HeadingPitchRange(C.Math.toRadians(view.heading), C.Math.toRadians(view.pitch), view.range),
  })
  document.querySelectorAll('[data-view]').forEach(el => {
    const active = el.dataset.view === name
    el.classList.toggle('active', active)
    el.setAttribute('aria-pressed', String(active))
  })
  viewer.scene.requestRender()
}

function focusObject(id) {
  const object = objects[id]
  if (!object) return
  const target = [...object.position]
  // Stand above adjacent mountains even when focusing a small facility.
  target[2] = Math.max(target[2], sampleHeight(field, target[0], target[1]) + 12)
  viewer.camera.flyToBoundingSphere(new C.BoundingSphere(point(...target), 1), {
    duration: reducedMotion ? 0 : 1.25,
    offset: new C.HeadingPitchRange(C.Math.toRadians(337), C.Math.toRadians(-30), object.range),
  })
  document.querySelectorAll('[data-view]').forEach(el => {
    el.classList.remove('active')
    el.setAttribute('aria-pressed', 'false')
  })
  viewer.scene.requestRender()
}

function pickObject(position) {
  const hit = viewer.scene.pick(position, 9, 9)
  const id = typeof hit?.id === 'string' ? hit.id : hit?.id?.sceneObjectId
  return objects[id]
}

function bindPicking() {
  const handler = new C.ScreenSpaceEventHandler(viewer.scene.canvas)
  handler.setInputAction(event => {
    const object = pickObject(event.position)
    if (!object) return
    const { id, name, kind, description, position } = object
    window.dispatchEvent(new CustomEvent('reservoir:select', {
      detail: { id, name, kind, description, position: [...position] },
    }))
  }, C.ScreenSpaceEventType.LEFT_CLICK)
  let lastHover = 0
  handler.setInputAction(event => {
    if (performance.now() - lastHover < 85) return
    lastHover = performance.now()
    viewer.scene.canvas.style.cursor = pickObject(event.endPosition) ? 'pointer' : ''
  }, C.ScreenSpaceEventType.MOUSE_MOVE)
  window.addEventListener('reservoir:focus', event => focusObject(event.detail?.id))
}

function bindUI() {
  document.querySelectorAll('[data-view]').forEach(el => el.addEventListener('click', () => setView(el.dataset.view)))
  for (const name of ['layers', 'help']) document.getElementById(`${name}-button`)?.addEventListener('click', () => {
    const panel = document.getElementById(`${name}-panel`)
    if (!panel) return
    const show = panel.hidden
    document.querySelectorAll('.popover').forEach(p => { p.hidden = true })
    document.querySelectorAll('[aria-controls]').forEach(button => button.setAttribute('aria-expanded', 'false'))
    panel.hidden = !show
    document.getElementById(`${name}-button`).setAttribute('aria-expanded', String(show))
  })
  document.querySelectorAll('[data-layer]').forEach(el => el.addEventListener('change', () => {
    groups[el.dataset.layer]?.forEach(primitive => { primitive.show = el.checked })
    viewer.scene.requestRender()
  }))
  document.getElementById('reset-button')?.addEventListener('click', () => setView('overview'))
  let debounce
  document.getElementById('water-level')?.addEventListener('input', event => {
    const level = Math.max(SETTINGS.minWater, Math.min(SETTINGS.maxWater, Number(event.target.value)))
    if (!Number.isFinite(level)) return
    const output = document.getElementById('level-output')
    if (output) output.innerHTML = `${level.toFixed(1)} <small>m</small>`
    clearTimeout(debounce)
    debounce = setTimeout(() => makeWater(level), 60)
  })
  document.addEventListener('keydown', event => {
    if (event.key === 'Escape') {
      document.querySelectorAll('.popover').forEach(p => { p.hidden = true })
      document.querySelectorAll('[aria-controls]').forEach(button => button.setAttribute('aria-expanded', 'false'))
    }
    if (['INPUT', 'BUTTON', 'TEXTAREA', 'SELECT'].includes(document.activeElement?.tagName)) return
    const key = { '1': 'overview', '2': 'dam', '3': 'cove' }[event.key]
    if (key) setView(key)
  })
}

function guardCamera() {
  const local = C.Matrix4.multiplyByPoint(inverseFrame, viewer.camera.positionWC, new C.Cartesian3())
  const floor = Math.max(sampleHeight(field, local.x, local.y),
    Math.abs(local.x) < 760 && local.y > -345 && local.y < 240 ? damHeight(local.y) : -Infinity)
  const minimum = floor + 35
  if (local.z >= minimum) return
  const movement = C.Matrix4.multiplyByPointAsVector(frame, new C.Cartesian3(0, 0, minimum - local.z), new C.Cartesian3())
  C.Cartesian3.add(viewer.camera.position, movement, viewer.camera.position)
  viewer.scene.requestRender()
}

function fail(error) {
  if (sceneFailed) return
  sceneFailed = true
  console.error(error)
  const loading = document.getElementById('loading')
  if (loading) loading.hidden = true
  const panel = document.getElementById('error')
  if (panel) panel.hidden = false
  const message = document.getElementById('error-message')
  if (message) message.textContent = `请确认浏览器支持 WebGL 2、硬件加速已开启，且本地静态资源完整。${error.message || error}`
  document.documentElement.dataset.sceneReady = 'false'
}

async function start() {
  C.Ion.defaultAccessToken = ''
  // Decode the actual image objects before creating materials. No late URL fetches or
  // cross-origin assets can turn the first view into untextured white geometry.
  await Promise.all(['valley-color.jpg', 'riprap.jpg', 'concrete.jpg', 'asphalt.jpg'].map(async name => {
    const image = new Image()
    image.src = asset(name)
    await image.decode()
    images.set(name, image)
  }))
  const [heightResponse, treesResponse] = await Promise.all([fetch(asset('terrain.f32')), fetch(asset('trees.json'))])
  if (!heightResponse.ok || !treesResponse.ok) throw new Error('本地资产加载失败')
  const source = new Float32Array(await heightResponse.arrayBuffer())
  if (source.length !== SETTINGS.nx * SETTINGS.ny || !source.every(Number.isFinite)) throw new Error('地形网格不完整')
  field = constructionField(source)
  const trees = await treesResponse.json()
  prepareSurfaceTextures()
  viewer = new C.CesiumWidget('scene', {
    globe:false,baseLayer:false,skyBox:false,skyAtmosphere:false,sun:false,moon:false,
    requestRenderMode: true, maximumRenderTimeChange: Infinity, shadows: false,
    useDefaultRenderLoop: false,
    contextOptions: { webgl: { alpha: true, antialias: true, preserveDrawingBuffer: true } },
    creditContainer: document.createElement('div'),
  })
  viewer.scene.renderError.addEventListener((_scene, error) => fail(error))
  viewer.scene.backgroundColor = color('#bac6bc')
  viewer.scene.postProcessStages.fxaa.enabled = true
  viewer.resolutionScale = Math.min(window.devicePixelRatio, 1.5)
  viewer.scene.highDynamicRange = true
  const direction = C.Matrix4.multiplyByPointAsVector(frame, new C.Cartesian3(.5, .25, -1), new C.Cartesian3())
  viewer.scene.light = new C.DirectionalLight({
    direction: C.Cartesian3.normalize(direction, direction), color: color('#fff7e8'), intensity: 1.35,
  })
  const controller = viewer.scene.screenSpaceCameraController
  controller.minimumZoomDistance = 100
  controller.maximumZoomDistance = 9500
  controller.enableCollisionDetection = true
  controller.inertiaSpin = .65
  controller.maximumTiltAngle = C.Math.toRadians(78)
  engineeringLines = viewer.scene.primitives.add(new C.PolylineCollection())
  groups.engineering.push(engineeringLines)
  const terrain = mesh(terrainMesh(field), material('#ffffff', 'valley-color.jpg'), 'terrain')
  makeDam()
  makeSpillway()
  makeBuildings()
  makeWater(SETTINGS.water)
  makeTrees(trees)
  setView('overview', true)
  bindUI()
  bindPicking()
  viewer.scene.preRender.addEventListener(guardCamera)
  let renderedFrames = 0
  const readiness = viewer.scene.postRender.addEventListener(() => {
    if (sceneFailed || !terrain.ready || !water?.ready) return
    // The first render creates GPU resources; the next frames prove shaders and all
    // primitive batches survived command execution before dismissing the loader.
    renderedFrames++
    if (renderedFrames < 3) {
      viewer.scene.requestRender()
      return
    }
    readiness()
    const loading = document.getElementById('loading')
    loading?.classList.add('loaded')
    setTimeout(() => { if (loading) loading.hidden = true }, reducedMotion ? 0 : 450)
    document.documentElement.dataset.sceneReady = 'true'
    window.dispatchEvent(new CustomEvent('reservoir:ready', { detail: { objects: Object.keys(objects) } }))
  })
  viewer.scene.requestRender()
  viewer.resize()
  viewer.render()
  viewer.useDefaultRenderLoop = true
  const warmup = setInterval(() => viewer.scene.requestRender(), 100)
  setTimeout(() => clearInterval(warmup), 2500)
  const resize = new ResizeObserver(() => {
    viewer.resize()
    viewer.scene.requestRender()
  })
  resize.observe(document.getElementById('scene'))
  // Gentle surface motion at a bounded 8 fps. The widget remains in request-render
  // mode and a hidden tab, reduced-motion preference or hidden water stops updates.
  const ripple = setInterval(() => {
    if (reducedMotion || document.hidden || !water?.show || sceneFailed) return
    waterMaterial.uniforms.phase = performance.now() * .00013
    viewer.scene.requestRender()
  }, 125)
  window.addEventListener('pagehide', () => { clearInterval(ripple); resize.disconnect() }, { once: true })
}

document.getElementById('retry-button')?.addEventListener('click', () => location.reload())
start().catch(fail)
