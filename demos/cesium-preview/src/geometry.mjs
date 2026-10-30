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

export function seededRandom(seed=20261029) {
  return () => { seed=(Math.imul(seed,1664525)+1013904223)>>>0; return seed/4294967296 }
}
