import * as THREE from 'three'

const waterVertex = /* glsl */ `
uniform float uTime;
uniform float uAmp;
varying vec3 vWorldPos;
varying vec3 vNormalW;

void main() {
  vec3 local = position;
  vec4 world = modelMatrix * vec4(local, 1.0);
  float t = uTime;

  float w1 = sin(world.x * 0.11 + t * 1.1) * 0.16;
  float w2 = sin(world.z * 0.15 - t * 0.8) * 0.12;
  float w3 = sin((world.x + world.z) * 0.06 + t * 0.55) * 0.10;
  world.y += (w1 + w2 + w3) * uAmp;

  float dx = cos(world.x * 0.11 + t * 1.1) * 0.16 * 0.11
           + cos((world.x + world.z) * 0.06 + t * 0.55) * 0.10 * 0.06;
  float dz = cos(world.z * 0.15 - t * 0.8) * 0.12 * 0.15
           + cos((world.x + world.z) * 0.06 + t * 0.55) * 0.10 * 0.06;

  vNormalW = normalize(vec3(-dx * uAmp, 1.0, -dz * uAmp));
  vWorldPos = world.xyz;
  gl_Position = projectionMatrix * viewMatrix * world;
}
`

const waterFragment = /* glsl */ `
uniform float uTime;
uniform vec3 uDeep;
uniform vec3 uShallow;
uniform vec3 uSky;
uniform vec3 uSun;
uniform float uOpacity;
uniform float uWarn;
uniform float uLevel;

varying vec3 vWorldPos;
varying vec3 vNormalW;

// 与 terrain.js 中 terrainHeight 完全一致，用于裁出真实湖岸线
float terrainH(vec2 p) {
  float ax = abs(p.x);
  float h = 4.0 + ax * ax * 0.00075;
  h += 6.0 * sin(p.x * 0.013 + 1.7) * cos(p.y * 0.011 - 0.4);
  h += 3.0 * sin(p.x * 0.031 - 2.1) * sin(p.y * 0.027 + 1.2);
  h += 1.2 * sin(p.x * 0.071 + 0.6) * cos(p.y * 0.063 + 1.9);
  h += 2.2 * sin(p.x * 0.043 + 0.9) * cos(p.y * 0.037 - 1.4);
  h += 0.9 * sin(p.x * 0.11 - 0.6) * cos(p.y * 0.097 + 0.3);
  h += 0.35 * sin(p.x * 0.27 + 1.2) * sin(p.y * 0.23 - 0.8);
  h -= 26.0 * exp(-(pow(p.x / 165.0, 2.0) + pow((p.y + 120.0) / 155.0, 2.0)));
  if (p.y < -290.0) { float up = min(1.0, (-p.y - 290.0) / 90.0); h += 95.0 * up * up; }
  if (p.y > 96.0) h -= 8.5 * exp(-pow(p.x / 45.0, 2.0)) * min(1.0, (p.y - 96.0) / 40.0);
  h += 12.0 * exp(-pow((p.y - 78.0) / 34.0, 2.0)) * min(1.0, max(0.0, (ax - 120.0) / 60.0));
  return h;
}

void main() {
  float groundY = terrainH(vWorldPos.xz);
  float depth = uLevel - groundY;
  if (depth < 0.0) discard;

  vec3 V = normalize(cameraPosition - vWorldPos);
  vec3 N = normalize(vNormalW);
  float fresnel = pow(1.0 - clamp(dot(N, V), 0.0, 1.0), 3.0);

  float r1 = sin(vWorldPos.x * 0.50 + uTime * 1.6) * 0.035;
  float r2 = cos(vWorldPos.z * 0.55 - uTime * 1.2) * 0.035;
  float r3 = sin((vWorldPos.x - vWorldPos.z) * 0.22 + uTime * 0.9) * 0.02;
  N = normalize(N + vec3(r1 + r3, 0.0, r2 + r3));

  float dNorm = clamp(depth / 13.0, 0.0, 1.0);
  vec3 col = mix(uShallow, uDeep, pow(dNorm, 0.55));
  col = mix(col, uSky, fresnel * 0.62);

  vec3 H = normalize(normalize(uSun) + V);
  float ndh = max(dot(N, H), 0.0);
  col += vec3(1.0, 0.94, 0.82) * pow(ndh, 220.0) * 2.6;
  col += vec3(0.75, 0.92, 1.0) * pow(ndh, 900.0) * 1.4;

  float streak = sin(vWorldPos.x * 1.6 + uTime * 2.1) * sin(vWorldPos.z * 1.3 - uTime * 1.7);
  col += vec3(0.35, 0.55, 0.60) * smoothstep(0.86, 1.0, streak) * 0.07;

  // 近岸浅水提亮 + 轻浪花
  float shore = smoothstep(0.0, 0.35, depth) * (1.0 - smoothstep(0.35, 2.2, depth));
  col += vec3(0.42, 0.62, 0.58) * shore * 0.5;
  float foam = (1.0 - smoothstep(0.1, 1.1, depth)) * (0.5 + 0.5 * sin(vWorldPos.x * 2.3 + uTime * 2.0) * sin(vWorldPos.z * 2.1 - uTime * 1.6));
  col = mix(col, vec3(0.78, 0.90, 0.90), clamp(foam, 0.0, 1.0) * 0.28);

  col += vec3(0.55, 0.72, 0.78) * pow(max(dot(N, normalize(uSun + V)), 0.0), 60.0) * 0.35;
  col = mix(col, vec3(0.42, 0.16, 0.12), uWarn * 0.2);
  float shoreFade = smoothstep(0.0, 0.9, depth);
  gl_FragColor = vec4(col, uOpacity * shoreFade);
}
`

export function createWaterMaterial({
  deep = '#0d2f32',
  shallow = '#2f6f63',
  sky = '#a9c9d4',
  sun = [260, 320, 180],
  opacity = 0.93,
  amp = 1,
} = {}) {
  return new THREE.ShaderMaterial({
    uniforms: {
      uTime: { value: 0 },
      uAmp: { value: amp },
      uDeep: { value: new THREE.Color(deep) },
      uShallow: { value: new THREE.Color(shallow) },
      uSky: { value: new THREE.Color(sky) },
      uSun: { value: new THREE.Vector3(...sun).normalize() },
      uOpacity: { value: opacity },
      uWarn: { value: 0 },
      uLevel: { value: 0 },
    },
    vertexShader: waterVertex,
    fragmentShader: waterFragment,
    transparent: true,
    depthWrite: false,
    side: THREE.FrontSide,
  })
}

export function createWaterSurface({ width, depth, y, centerZ, material, segmentsX = 200, segmentsZ = 160 }) {
  const geometry = new THREE.PlaneGeometry(width, depth, segmentsX, segmentsZ)
  const mesh = new THREE.Mesh(geometry, material)
  mesh.rotation.x = -Math.PI / 2
  mesh.position.set(0, y, centerZ)
  mesh.renderOrder = 2
  if (material.uniforms?.uLevel) material.uniforms.uLevel.value = y
  mesh.name = 'water-surface'
  return mesh
}

const spillVertex = /* glsl */ `
varying vec2 vUv;
void main() {
  vUv = uv;
  gl_Position = projectionMatrix * modelViewMatrix * vec4(position, 1.0);
}
`

const spillFragment = /* glsl */ `
uniform float uTime;
uniform float uFlow;
uniform vec3 uColor;
varying vec2 vUv;

void main() {
  float n = 0.0;
  for (int i = 0; i < 3; i++) {
    float fi = float(i);
    float stripe = sin((vUv.y - uTime * (0.7 + fi * 0.22)) * (18.0 + fi * 5.0) + fi * 2.1 + sin(vUv.x * 6.0 + fi * 1.7) * 0.9);
    n += smoothstep(0.35, 1.0, stripe) * (0.55 - fi * 0.12);
  }
  float edge = smoothstep(0.0, 0.10, vUv.x) * smoothstep(1.0, 0.90, vUv.x);
  float tail = smoothstep(0.0, 0.06, vUv.y);
  float alpha = uFlow * (0.22 + n * 0.85) * edge * tail;
  vec3 col = mix(uColor, vec3(0.86, 0.95, 1.0), n * 0.8);
  gl_FragColor = vec4(col, alpha * 0.62);
}
`

export function createSpillMaterial(color = '#bfe6f2') {
  return new THREE.ShaderMaterial({
    uniforms: {
      uTime: { value: 0 },
      uFlow: { value: 0 },
      uColor: { value: new THREE.Color(color) },
    },
    vertexShader: spillVertex,
    fragmentShader: spillFragment,
    transparent: true,
    depthWrite: false,
    side: THREE.DoubleSide,
  })
}

const foamFragment = /* glsl */ `
uniform float uTime;
uniform float uFlow;
varying vec2 vUv;

float hash(vec2 p) {
  return fract(sin(dot(p, vec2(127.1, 311.7))) * 43758.5453);
}

void main() {
  vec2 uv = vUv;
  float n = 0.0;
  for (int i = 0; i < 4; i++) {
    float fi = float(i);
    vec2 p = uv * (18.0 + fi * 9.0) + vec2(uTime * (0.4 + fi * 0.2), -uTime * (0.3 + fi * 0.15));
    n += hash(floor(p)) * (0.5 - fi * 0.08);
  }
  vec2 c = (uv - 0.5) * 2.0;
  float ellipse = 1.0 - smoothstep(0.55, 1.15, length(c * vec2(1.0, 1.35)));
  float alpha = uFlow * smoothstep(0.4, 0.98, n) * ellipse * 0.55;
  gl_FragColor = vec4(vec3(0.92, 0.97, 1.0), alpha);
}
`

export function createFoamMaterial() {
  return new THREE.ShaderMaterial({
    uniforms: {
      uTime: { value: 0 },
      uFlow: { value: 0 },
    },
    vertexShader: spillVertex,
    fragmentShader: foamFragment,
    transparent: true,
    depthWrite: false,
    side: THREE.DoubleSide,
  })
}
