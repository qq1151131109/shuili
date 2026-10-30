import assert from 'node:assert/strict'
import { readFileSync, existsSync } from 'node:fs'
import { createHash } from 'node:crypto'
import { fileURLToPath } from 'node:url'
import { SETTINGS, terrainMesh, waterMesh, sampleHeight } from '../src/geometry.mjs'

const root = new URL('../',import.meta.url)
const scenery = new URL('public/scenery/',root)
const manifest = JSON.parse(readFileSync(new URL('manifest.json',scenery),'utf8'))
assert.equal(manifest.synthetic,true)
assert.deepEqual(manifest.bounds,SETTINGS.bounds)
assert.equal(manifest.nx,SETTINGS.nx);assert.equal(manifest.ny,SETTINGS.ny)
for(const [name,sha] of Object.entries(manifest.sha256)) {
  assert.match(name,/^[\w.-]+$/)
  const content=readFileSync(new URL(name,scenery))
  assert.equal(createHash('sha256').update(content).digest('hex'),sha,`Asset integrity: ${name}`)
}
const buffer=readFileSync(new URL('terrain.f32',scenery))
const field=new Float32Array(buffer.buffer.slice(buffer.byteOffset,buffer.byteOffset+buffer.byteLength))
assert.equal(field.length,SETTINGS.nx*SETTINGS.ny)
assert(field.every(Number.isFinite))
function validateMesh(data,name) {
  assert.equal(data.positions.length%3,0)
  assert.equal(data.indices.length%3,0)
  assert.equal(data.uv.length,data.positions.length/3*2)
  assert(data.positions.every(Number.isFinite));assert(data.uv.every(Number.isFinite))
  let minimumZ=Infinity, degenerate=0
  const count=data.positions.length/3
  for(let i=0;i<data.indices.length;i+=3) {
    const ids=data.indices.slice(i,i+3)
    for(const index of ids)assert(index>=0 && index<count && Number.isInteger(index),`${name}: indices`)
    const [a,b,c]=ids.map(k=>data.positions.slice(k*3,k*3+3))
    const z=(b[0]-a[0])*(c[1]-a[1])-(b[1]-a[1])*(c[0]-a[0])
    assert(z>=-1e-7,`${name}: upward-facing triangle normal`)
    if(z<1e-7)degenerate++
    else minimumZ=Math.min(minimumZ,z)
  }
  assert(degenerate<5,`${name}: degenerate triangles (${degenerate})`)
  return {vertices:count,triangles:data.indices.length/3,minimumNormalZ:minimumZ}
}
const terrain=validateMesh(terrainMesh(field),'terrain')
const levels=[]
for(const level of [SETTINGS.minWater,SETTINGS.water,SETTINGS.maxWater]) {
  assert(level<SETTINGS.crest-20,'Water must remain below dam crest')
  const data=waterMesh(field,level)
  const stats=validateMesh(data,`water ${level}`)
  assert(stats.triangles>1000,'Wide reservoir surface expected')
  let area=0
  for(let i=0;i<data.indices.length;i+=3) {
    const [a,b,c]=data.indices.slice(i,i+3).map(k=>data.positions.slice(k*3,k*3+3))
    area+=((b[0]-a[0])*(c[1]-a[1])-(b[1]-a[1])*(c[0]-a[0]))/2
  }
  for(let i=0;i<data.positions.length;i+=3) {
    const [x,y,z]=data.positions.slice(i,i+3)
    assert(y>=data.firstY-.001 && y<5600,'Water stays upstream and within basin')
    assert(Math.abs(x)<1700,'No blue ocean / water at terrain side edge')
    assert(Math.abs(z-level-.05)<.001)
  }
  assert(sampleHeight(field,0,1800)<level,'Basin center is submerged')
  assert(sampleHeight(field,-1700,1800)>level,'Banks remain above water')
  levels.push({level,area:Math.round(area),...stats})
}
assert(levels[0].area<levels[1].area&&levels[1].area<levels[2].area,'Rising levels expand shoreline')
const trees=JSON.parse(readFileSync(new URL('trees.json',scenery),'utf8'))
assert.equal(trees.length,manifest.trees)
for(const tree of trees)assert(tree.length===5&&tree.every(Number.isFinite)&&tree[2]>160)
const main=readFileSync(new URL('src/main.js',root),'utf8')
assert(!/https?:\/\/|IonResource|createWorldTerrain|createWorldImagery|fromIonAssetId/.test(main),'No online scene services')
assert(main.includes('globe:false,baseLayer:false'))
assert(main.includes('compressVertices: false'), 'Repeating UV coordinates must not use Cesium [0,1] compression')
const { constructionField, fittedSurface, DAM_SECTION } = await import('../src/geometry.mjs')
const runtimeField = constructionField(field)
assert(runtimeField.every(Number.isFinite))
assert.notEqual(runtimeField, field)
const dam = fittedSurface(runtimeField, DAM_SECTION.slice(0, 6))
assert(dam.positions.every(Number.isFinite))
assert(dam.indices.length > 0)
for (const index of dam.indices) assert(index >= 0 && index < dam.positions.length / 3)
for (const level of [SETTINGS.minWater, SETTINGS.water, SETTINGS.maxWater]) validateMesh(waterMesh(runtimeField, level), `runtime water ${level}`)
for(const name of ['terrain.f32','trees.json','valley-color.jpg','riprap.jpg','concrete.jpg','asphalt.jpg'])assert(existsSync(new URL(name,scenery)),`Local path ${name}`)
for(const dir of ['Workers','Assets','Widgets','ThirdParty'])assert(existsSync(new URL(`node_modules/cesium/Build/Cesium/${dir}`,root)))
const config=readFileSync(new URL('vite.config.mjs',root),'utf8')
assert(config.includes("base: '/cesium-preview/'"))
console.log(JSON.stringify({ok:true,terrain,water:levels,trees:trees.length,integrityAssets:Object.keys(manifest.sha256).length,root:fileURLToPath(root)},null,2))
