export const SETTINGS = Object.freeze({
  bounds: [-5200, 5200, -3600, 8200], nx: 385, ny: 449,
  water: 141, minWater: 131, maxWater: 153, crest: 177,
  damHalf: 690, upstreamToe: 235, downstreamToe: -310,
})

export function sampleHeight(field, x, y) {
  const { bounds: [xmin, xmax, ymin, ymax], nx, ny } = SETTINGS
  const u = Math.max(0, Math.min(nx - 1.000001, (x - xmin) / (xmax - xmin) * (nx - 1)))
  const v = Math.max(0, Math.min(ny - 1.000001, (y - ymin) / (ymax - ymin) * (ny - 1)))
  const i = Math.floor(u), j = Math.floor(v), a = u - i, b = v - j
  return field[j * nx + i] * (1-a)*(1-b) + field[j * nx + i+1]*a*(1-b) + field[(j+1)*nx+i]*(1-a)*b + field[(j+1)*nx+i+1]*a*b
}

export function terrainMesh(field) {
  const { nx, ny, bounds: [xmin, xmax, ymin, ymax] } = SETTINGS
  const positions = [], uv = [], indices = []
  for (let j = 0; j < ny; j++) for (let i = 0; i < nx; i++) {
    positions.push(xmin + i / (nx-1)*(xmax-xmin), ymin + j/(ny-1)*(ymax-ymin), field[j*nx+i])
    uv.push(i/(nx-1), 1-j/(ny-1))
    if (i < nx-1 && j < ny-1) {
      const k = j*nx+i
      indices.push(k,k+1,k+nx, k+1,k+nx+1,k+nx)
    }
  }
  return { positions, uv, indices }
}

// Clip the same terrain triangles at a horizontal plane. No water plane outside the valley.
export function waterMesh(field, level) {
  const { nx, ny, bounds: [xmin,xmax,ymin,ymax] } = SETTINGS
  const positions = [], uv = [], indices = []
  const firstY = 12 + (SETTINGS.crest-level)/(SETTINGS.crest-76)*(SETTINGS.upstreamToe-12)
  const dx = (xmax-xmin)/(nx-1), dy = (ymax-ymin)/(ny-1)
  function clip(poly, inside, intersect) {
    const result = []
    for (let i=0; i<poly.length; i++) {
      const a=poly[i], b=poly[(i+1)%poly.length], ia=inside(a), ib=inside(b)
      if (ia) result.push(a)
      if (ia !== ib) result.push(intersect(a,b))
    }
    return result
  }
  function boundary(a,b,axis,value) {
    const t = (value-a[axis])/(b[axis]-a[axis])
    return a.map((v,k)=>v+(b[k]-v)*t)
  }
  for (let j=0;j<ny-1;j++) {
    const y=ymin+j*dy
    if (y+dy<firstY || y>5600) continue
    for (let i=0;i<nx-1;i++) {
      const x=xmin+i*dx, k=j*nx+i
      const vs=[[x,y,field[k]],[x+dx,y,field[k+1]],[x,y+dy,field[k+nx]],[x+dx,y+dy,field[k+nx+1]]]
      for (const tri of [[vs[0],vs[1],vs[2]],[vs[1],vs[3],vs[2]]]) {
        let poly=clip(tri,p=>p[2]<level,(a,b)=>boundary(a,b,2,level))
        poly=clip(poly,p=>p[1]>=firstY,(a,b)=>boundary(a,b,1,firstY))
        if (poly.length<3) continue
        const start=positions.length/3
        for(const p of poly) { positions.push(p[0],p[1],level+0.05); uv.push(p[0]/600,p[1]/600) }
        for(let n=1;n<poly.length-1;n++) indices.push(start,start+n,start+n+1)
      }
    }
  }
  return {positions,uv,indices,firstY}
}

// Runtime construction field. Source samples and the terrain/water pure functions stay intact.
// Cut only the spillway corridor; its side slopes blend into the existing abutment.
export function constructionField(source) {
  const result = source.slice()
  const { nx, ny, bounds: [xmin, xmax, ymin, ymax] } = SETTINGS
  for (let j = 0; j < ny; j++) {
    const y = ymin + j / (ny - 1) * (ymax - ymin)
    for (let i = 0; i < nx; i++) {
      const x = xmin + i / (nx - 1) * (xmax - xmin)
      const k = j * nx + i
      // Retain shoreline elevations; soften high synthetic relief for aerial scale.
      if (result[k] > 165) result[k] = 165 + (result[k] - 165) * 0.74
      if (y < -680 || y > 230) continue
      const distance = Math.abs(x - 510)
      const blend = Math.max(0, Math.min(1, (92 - distance) / 58))
      const channel = y > 45 ? 149 : y > -440 ? 149 + (y - 45) * 0.145 : 78
      const endBlend = Math.min(1, (y + 680) / 80, (230 - y) / 80)
      const weight = blend * Math.max(0, endBlend)
      result[k] -= Math.max(0, result[k] - channel) * weight
    }
  }
  return result
}

export const DAM_SECTION = Object.freeze([
  [-333, 76], [-210, 117], [-195, 117], [-105, 149],
  [-92, 149], [-12, 177], [12, 177], [235, 76],
])

export function damHeight(y) {
  for (let i = 1; i < DAM_SECTION.length; i++) {
    const a = DAM_SECTION[i - 1], b = DAM_SECTION[i]
    if (y <= b[0]) return a[1] + (b[1] - a[1]) * (y - a[0]) / (b[0] - a[0])
  }
  return 76
}

// Clip engineered surfaces against the actual ground rather than hiding rectangular
// faces inside hills. UVs use metres, giving consistent detail at every camera scale.
export function fittedSurface(field, rows, xmin = -780, xmax = 470, lift = 0.12) {
  const positions = [], uv = [], indices = []
  const columns = Math.ceil((xmax - xmin) / 14)
  function vertex(x, y, z) {
    return [x, y, z, z - sampleHeight(field, x, y)]
  }
  function triangle(points) {
    const clipped = []
    for (let n = 0; n < 3; n++) {
      const a = points[n], b = points[(n + 1) % 3]
      if (a[3] >= 0) clipped.push(a)
      if ((a[3] >= 0) !== (b[3] >= 0)) {
        const t = a[3] / (a[3] - b[3])
        clipped.push(a.map((v, k) => v + (b[k] - v) * t))
      }
    }
    if (clipped.length < 3) return
    const start = positions.length / 3
    for (const p of clipped) {
      positions.push(p[0], p[1], p[2] + lift)
      uv.push(p[0] / 55, p[1] / 55)
    }
    for (let n = 1; n < clipped.length - 1; n++) indices.push(start, start + n, start + n + 1)
  }
  for (let r = 1; r < rows.length; r++) {
    const [ya, za] = rows[r - 1], [yb, zb] = rows[r]
    const steps = Math.max(1, Math.ceil((yb - ya) / 9))
    for (let j = 0; j < steps; j++) {
      const t0 = j / steps, t1 = (j + 1) / steps
      const y0 = ya + (yb - ya) * t0, y1 = ya + (yb - ya) * t1
      const z0 = za + (zb - za) * t0, z1 = za + (zb - za) * t1
      for (let i = 0; i < columns; i++) {
        const x0 = xmin + (xmax - xmin) * i / columns
        const x1 = xmin + (xmax - xmin) * (i + 1) / columns
        const a = vertex(x0, y0, z0), b = vertex(x1, y0, z0)
        const c = vertex(x0, y1, z1), d = vertex(x1, y1, z1)
        triangle([a, b, c]); triangle([b, d, c])
      }
    }
  }
  return { positions, uv, indices }
}

export function seededRandom(seed=20261029) {
  return () => { seed=(Math.imul(seed,1664525)+1013904223)>>>0; return seed/4294967296 }
}
