import * as C from '@cesium/engine'
import 'cesium/Build/Cesium/Widgets/widgets.css'
import './style.css'
import { SETTINGS, sampleHeight, terrainMesh, waterMesh, seededRandom } from './geometry.mjs'

const base = '/cesium-preview/'
const asset = name => `${base}scenery/${name}`
const color = hex => C.Color.fromCssColorString(hex)
const origin = C.Cartesian3.fromDegrees(110, 30, 0) // Mathematical ENU anchor, not a real site.
const frame = C.Transforms.eastNorthUpToFixedFrame(origin)
const point = (x,y,z) => C.Matrix4.multiplyByPoint(frame,new C.Cartesian3(x,y,z),new C.Cartesian3())
const groups = { terrain:[], water:[], engineering:[], trees:[], labels:[] }
let viewer, field, water
const images = new Map()
const reducedMotion = window.matchMedia('(prefers-reduced-motion: reduce)').matches

function geometry(data) {
  const attributes = { position:new C.GeometryAttribute({componentDatatype:C.ComponentDatatype.DOUBLE,componentsPerAttribute:3,values:new Float64Array(data.positions)}) }
  if(data.uv) attributes.st = new C.GeometryAttribute({componentDatatype:C.ComponentDatatype.FLOAT,componentsPerAttribute:2,values:new Float32Array(data.uv)})
  const g = new C.Geometry({attributes,indices:new Uint32Array(data.indices),primitiveType:C.PrimitiveType.TRIANGLES,boundingSphere:C.BoundingSphere.fromVertices(data.positions)})
  return C.GeometryPipeline.computeNormal(g)
}
function material(hex, texture, repeat=1) {
  return texture ? C.Material.fromType('Image',{image:images.get(texture),repeat:new C.Cartesian2(repeat,repeat),color:color(hex)}) : C.Material.fromType('Color',{color:color(hex)})
}
function mesh(data, mat, group='engineering', translucent=false) {
  const primitive = viewer.scene.primitives.add(new C.Primitive({
    geometryInstances:new C.GeometryInstance({geometry:geometry(data),modelMatrix:frame}),
    appearance:new C.MaterialAppearance({material:mat,translucent,flat:group==='trees',closed:false,faceForward:true,renderState:{cull:{enabled:false}}}),
    asynchronous:false,allowPicking:false,shadows:C.ShadowMode.DISABLED,
  }))
  groups[group].push(primitive)
  return primitive
}
function quad(points, mat, group='engineering', repeat=1) {
  return mesh({positions:points.flat(),uv:[0,0,repeat,0,repeat,repeat,0,repeat],indices:[0,1,2,0,2,3]},mat,group)
}
function box(x,y,z,sx,sy,sz,hex) {
  const e=viewer.entities.add({position:point(x,y,z+sz/2),orientation:C.Transforms.headingPitchRollQuaternion(point(x,y,z),new C.HeadingPitchRoll(0,0,0)),box:{dimensions:new C.Cartesian3(sx,sy,sz),material:color(hex),shadows:C.ShadowMode.DISABLED}})
  groups.engineering.push(e)
  return e
}
function line(points,hex,width=2,group='engineering') {
  const e=viewer.entities.add({polyline:{positions:points.map(p=>point(...p)),width,material:color(hex),arcType:C.ArcType.NONE}})
  groups[group].push(e)
}
function label(x,y,z,text) {
  const e=viewer.entities.add({position:point(x,y,z),label:{text,font:'13px sans-serif',fillColor:color('#f2f5ed'),outlineColor:color('#203632'),outlineWidth:3,style:C.LabelStyle.FILL_AND_OUTLINE,pixelOffset:new C.Cartesian2(0,-24),showBackground:true,backgroundColor:color('#18342bc9'),distanceDisplayCondition:new C.DistanceDisplayCondition(0,7000)}})
  e.show=false; groups.labels.push(e)
}
function makeDam() {
  const rock=material('#e5e0c8','riprap.jpg',1)
  const grass=material('#d6b49b','riprap.jpg',1)
  // A trapezoid earthfill section, buried into both natural abutments.
  quad([[-690,-12,177],[690,-12,177],[690,-310,76],[-690,-310,76]],grass,'engineering',24)
  quad([[-690,235,76],[690,235,76],[690,12,177],[-690,12,177]],rock, 'engineering',16)
  const concrete=material('#d5d3bd','concrete.jpg')
  // Concrete grid beams on the downstream grass face, with horizontal maintenance berms.
  function z(y){return 177+(y+12)/298*101+0.65}
  for(let x=-686;x<=686;x+=37) {
    quad([[x-1.35,-310,z(-310)],[x+1.35,-310,z(-310)],[x+1.35,-12,z(-12)],[x-1.35,-12,z(-12)]],concrete)
  }
  for(let y=-304;y<-12;y+=29) {
    quad([[-690,y-1.2,z(y-1.2)],[690,y-1.2,z(y-1.2)],[690,y+1.2,z(y+1.2)],[-690,y+1.2,z(y+1.2)]],concrete)
  }
  // The broad berm divides the gridded slope into legible bands.
  for(const y of [-112,-211]) quad([[-690,y-4,z(y)+1.1],[690,y-4,z(y)+1.1],[690,y+4,z(y)+1.1],[-690,y+4,z(y)+1.1]],material('#c3c2a9','concrete.jpg'), 'engineering',20)
  quad([[-710,-13,177.5],[710,-13,177.5],[710,13,177.5],[-710,13,177.5]],material('#d3d4c3','concrete.jpg'),'engineering',40)
  quad([[-710,-8,177.8],[710,-8,177.8],[710,8,177.8],[-710,8,177.8]],material('#c8d1c9','asphalt.jpg'),'engineering',35)
  for(let x=-700;x<700;x+=26) quad([[x,-.32,178],[x+12,-.32,178],[x+12,.32,178],[x,.32,178]],material('#f2e9b7'))
  for(const y of [-11,11]) {
    line([[-712,y,180.2],[712,y,180.2]],'#e2e7dc',3)
    for(let x=-700;x<=700;x+=24) line([[x,y,177.8],[x,y,180.2]],'#dde4d7',2)
  }
  // Foot road, drainage ditch and a service stair along the left abutment.
  quad([[-635,-338,78],[635,-338,78],[635,-323,78],[-635,-323,78]],material('#b7beb4','asphalt.jpg'),'engineering',25)
  for(let y=-306;y<-15;y+=6.2) quad([[-598,y,z(y)+1.5],[-587,y,z(y)+1.5],[-587,y+2,z(y)+1.5],[-598,y+2,z(y)+1.5]],concrete)
  line([[-603,-306,79],[-603,-12,180]],'#d9dfcf',2)
  label(-70,-140,146,'土石坝 · 分格护坡（示意）')
  label(220,0,187,'坝顶道路（示意）')
}
function road(points,width) {
  const positions=[],uv=[],indices=[]
  for(let i=0;i<points.length;i++) {
    const p=points[i],prev=points[Math.max(0,i-1)],next=points[Math.min(points.length-1,i+1)]
    const dx=next[0]-prev[0],dy=next[1]-prev[1],len=Math.hypot(dx,dy)||1
    for(const s of [-1,1]) {const x=p[0]-dy/len*width/2*s,y=p[1]+dx/len*width/2*s; positions.push(x,y,sampleHeight(field,x,y)+1.5);uv.push((s+1)/2,i/2)}
    if(i<points.length-1){const k=i*2;indices.push(k,k+1,k+2,k+1,k+3,k+2)}
  }
  mesh({positions,uv,indices},material('#b7c3b9','asphalt.jpg',1))
}
function makeBuildings() {
  const slab=material('#d5d7c9','concrete.jpg')
  quad([[-563,-584,105],[-374,-584,105],[-374,-411,105],[-563,-411,105]],slab,'engineering',8)
  // Compact administration building with a warm tiled pitched roof and recessed windows.
  box(-485,-475,105,85,35,20,'#ded9bd')
  box(-487,-534,105,52,27,13,'#d9d4bb')
  const roof=material('#787e74','riprap.jpg')
  quad([[-531,-496,125],[-439,-496,125],[-439,-475,135],[-531,-475,135]],roof,'engineering',4)
  quad([[-531,-475,135],[-439,-475,135],[-439,-454,125],[-531,-454,125]],roof,'engineering',4)
  box(-487,-534,118,58,32,2,'#737e73')
  for(const x of [-516,-502,-488,-474,-460]) for(const z of [110,118]) box(x,-493, z,7,.4,4.5,'#477476')
  box(-485,-493.5,105,9,1,10,'#527478')
  for(let x=-544;x<-393;x+=22) line([[x,-568,105.2],[x+14,-568,105.2],[x+14,-553,105.2]],'#e9e5cc',2)
  box(-416,-444,105,16,16,7,'#d0cbb8')
  for(const y of [-572,-418]) line([[-560,y,107],[-378,y,107]],'#c5cdbb',2)
  label(-484,-475,141,'管理建筑（示意）')
  // Local winding approach road along the downstream valley slope.
  road(Array.from({length:70},(_,i)=>{const t=i/69;return [-555-430*t+140*Math.sin(t*5),-520-1300*t]}),17)
}
function makeTrees(trees) {
  for(let variant=0;variant<3;variant++) {
    const positions=[],uv=[],indices=[]
    for(const [x,y,z,h,v] of trees) {
      if(v!==variant) continue
      for(const a of [0,Math.PI/2]) {
        const dx=Math.cos(a)*h*.47,dy=Math.sin(a)*h*.47,k=positions.length/3
        positions.push(x-dx,y-dy,z,x+dx,y+dy,z,x+dx,y+dy,z+h,x-dx,y-dy,z+h)
        uv.push(0,0,1,0,1,1,0,1);indices.push(k,k+1,k+2,k,k+2,k+3)
      }
    }
    const mat = new C.Material({fabric:{type:`Canopy${variant}`,uniforms:{image:images.get(`tree-${variant}.png`)},source:`czm_material czm_getMaterial(czm_materialInput materialInput) { czm_material m = czm_getDefaultMaterial(materialInput); vec4 c = texture(image, materialInput.st); if(c.a < 0.5) discard; m.diffuse = c.rgb * 0.62; m.alpha = 1.0; return m; }`},translucent:false})
    mesh({positions,uv,indices},mat,'trees')
  }
}
function makeWater(level) {
  if(water) { viewer.scene.primitives.remove(water); groups.water=[] }
  const mat=new C.Material({fabric:{type:'SyntheticWater',uniforms:{},source:`
    czm_material czm_getMaterial(czm_materialInput materialInput) {
      czm_material m = czm_getDefaultMaterial(materialInput);
      vec2 p=materialInput.st;
      float w=sin(p.x*45.0+p.y*37.0)*sin(p.y*61.0-p.x*29.0);
      float rip=sin(p.x*110.0+p.y*83.0)*0.001;
      float tint=sin(p.y*0.5+p.x)*0.012;
      m.diffuse=vec3(0.055+tint,0.245+tint,0.255+tint)+w*0.003+rip;
      m.normal=vec3(0.0,0.0,1.0);
      m.specular=0.25; m.shininess=40.0; m.alpha=1.0;
      return m;
    }`},translucent:false})
  water=mesh(waterMesh(field,level),mat,'water')
  water.show=document.querySelector('[data-layer="water"]').checked
  viewer.scene.requestRender()
}
const views={
  overview:{target:[0,650,120],heading:328,pitch:-29,range:3300},
  dam:{target:[-20,-45,135],heading:337,pitch:-25,range:2300},
  cove:{target:[100,2500,142],heading:22,pitch:-27,range:3100},
}
function setView(name,initial=false){
  const v=views[name]
  viewer.camera.flyToBoundingSphere(new C.BoundingSphere(point(...v.target),1),{duration:initial||reducedMotion?0:1.6,offset:new C.HeadingPitchRange(C.Math.toRadians(v.heading),C.Math.toRadians(v.pitch),v.range)})
  document.querySelectorAll('[data-view]').forEach(el=>{const active=el.dataset.view===name;el.classList.toggle('active',active);el.setAttribute('aria-pressed',String(active))})
}
function bindUI(){
  document.querySelectorAll('[data-view]').forEach(el=>el.addEventListener('click',()=>setView(el.dataset.view)))
  for(const name of ['layers','help']) document.getElementById(`${name}-button`).addEventListener('click',()=>{
    const panel=document.getElementById(`${name}-panel`),show=panel.hidden
    document.querySelectorAll('.popover').forEach(p=>{p.hidden=true})
    document.querySelectorAll('[aria-controls]').forEach(b=>b.setAttribute('aria-expanded','false'))
    panel.hidden=!show;document.getElementById(`${name}-button`).setAttribute('aria-expanded',String(show))
  })
  document.querySelectorAll('[data-layer]').forEach(el=>el.addEventListener('change',()=>{groups[el.dataset.layer].forEach(p=>{p.show=el.checked});viewer.scene.requestRender()}))
  document.getElementById('reset-button').addEventListener('click',()=>setView('overview'))
  let debounce
  document.getElementById('water-level').addEventListener('input',e=>{
    const level=Number(e.target.value)
    document.getElementById('level-output').innerHTML=`${level.toFixed(1)} <small>m</small>`
    clearTimeout(debounce);debounce=setTimeout(()=>makeWater(level),60)
  })
  document.addEventListener('keydown',e=>{
    if(e.key==='Escape'){document.querySelectorAll('.popover').forEach(p=>p.hidden=true);document.querySelectorAll('[aria-controls]').forEach(b=>b.setAttribute('aria-expanded','false'))}
    if(['INPUT','BUTTON'].includes(document.activeElement?.tagName)) return
    const key={'1':'overview','2':'dam','3':'cove'}[e.key];if(key)setView(key)
  })
}
function fail(error){
  console.error(error)
  document.getElementById('loading').hidden=true
  document.getElementById('error').hidden=false
  document.getElementById('error-message').textContent=`请确认浏览器支持 WebGL 2、硬件加速已开启，且本地静态资源完整。${error.message || error}`
}
async function start(){
  C.Ion.defaultAccessToken=''
  await Promise.all(['valley-color.jpg','riprap.jpg','concrete.jpg','asphalt.jpg','tree-0.png','tree-1.png','tree-2.png'].map(async name=>{
    const image=new Image()
    image.src=asset(name)
    await image.decode()
    images.set(name,image)
  }))
  const [heightResponse,treesResponse]=await Promise.all([fetch(asset('terrain.f32')),fetch(asset('trees.json'))])
  if(!heightResponse.ok||!treesResponse.ok)throw new Error('本地资产加载失败')
  field=new Float32Array(await heightResponse.arrayBuffer())
  const trees=await treesResponse.json()
  viewer=new C.CesiumWidget('scene',{
    globe:false,baseLayer:false,skyBox:false,skyAtmosphere:false,sun:false,moon:false,
    animation:false,timeline:false,baseLayerPicker:false,geocoder:false,homeButton:false,
    sceneModePicker:false,navigationHelpButton:false,fullscreenButton:false,infoBox:false,selectionIndicator:false,
    requestRenderMode:true,maximumRenderTimeChange:Infinity,shadows:false,useDefaultRenderLoop:false,
    contextOptions:{webgl:{alpha:true,antialias:true,preserveDrawingBuffer:true}},creditContainer:document.createElement('div'),
  })
  viewer.scene.renderError.addEventListener((_scene,error)=>fail(error))
  viewer.scene.backgroundColor=color('#bed2d2')
  viewer.scene.postProcessStages.fxaa.enabled=true
  viewer.resolutionScale=Math.min(window.devicePixelRatio,1.5)
  viewer.scene.highDynamicRange=true
  const direction=C.Matrix4.multiplyByPointAsVector(frame,new C.Cartesian3(.5,.35,-1),new C.Cartesian3())
  viewer.scene.light=new C.DirectionalLight({direction:C.Cartesian3.normalize(direction,direction),color:color('#fff5dc'),intensity:1.25})
  viewer.scene.screenSpaceCameraController.minimumZoomDistance=60
  viewer.scene.screenSpaceCameraController.maximumZoomDistance=11500
  viewer.scene.screenSpaceCameraController.enableCollisionDetection=false
  viewer.scene.screenSpaceCameraController.inertiaSpin=.7
  mesh(terrainMesh(field),material('#ffffff','valley-color.jpg'),'terrain')
  makeDam();makeBuildings();makeWater(SETTINGS.water);makeTrees(trees)
  label(180,1900,160,'合成库湾 · 无现场数据')
  setView('overview',true);bindUI()
  let frameSeen=false
  viewer.scene.postRender.addEventListener(()=>{
    if(frameSeen)return;frameSeen=true
    document.getElementById('loading').classList.add('loaded')
    setTimeout(()=>document.getElementById('loading').hidden=true,reducedMotion?0:450)
    document.documentElement.dataset.sceneReady='true'
  })
  viewer.scene.renderError.addEventListener((_scene,error)=>fail(error))
  viewer.scene.requestRender()
  viewer.resize()
  viewer.render()
  viewer.useDefaultRenderLoop=true
  const warmup=setInterval(()=>viewer.scene.requestRender(),100)
  setTimeout(()=>clearInterval(warmup),2500)
}
document.getElementById('retry-button').addEventListener('click',()=>location.reload())
start().catch(fail)
