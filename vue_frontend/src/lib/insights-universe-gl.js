// WebGL2 Stylized Cinematic Universe renderer:
// 40% physical structure & lighting + 60% dreamy stylized artistry in Nyxia's
// unified Purple / Pink / Blue / Gold palette. Smooth low-frequency domain-warped
// fluid surfaces, luminous cosmic-indigo night sides (24-30%), silky Fresnel
// atmospheres, and pastel translucent rings.

const VERT = `#version 300 es
in vec2 a_pos;
uniform vec2 u_res;
uniform vec2 u_center;
uniform float u_radius;
uniform float u_half;
out vec2 v_unit;
void main() {
  vec2 px = u_center + a_pos * u_radius * u_half;
  gl_Position = vec4(px.x / u_res.x * 2.0 - 1.0, 1.0 - px.y / u_res.y * 2.0, 0.0, 1.0);
  v_unit = a_pos * u_half;
}`

const FRAG = `#version 300 es
precision highp float;
in vec2 v_unit;
uniform vec2 u_res;
uniform float u_radius;
uniform int u_kind;      // 0 core star, 1 star, 2 planet, 3 moon
uniform int u_arch;      // planet archetype 0..5
uniform float u_seed;
uniform float u_time;
uniform mat3 u_rot;
uniform vec3 u_light;    // normalised, screen space (y down, z toward viewer)
uniform float u_alpha;
uniform float u_soft;
uniform vec3 u_colA;
uniform vec3 u_colB;
uniform vec3 u_colC;
uniform vec3 u_atmo;
uniform float u_ring;
uniform float u_ringTilt;
uniform float u_ringOpen;
out vec4 outColor;

float hash31(vec3 p) {
  p = fract(p * 0.1031);
  p += dot(p, p.zyx + 31.32);
  return fract((p.x + p.y) * p.z);
}

float vnoise(vec3 x) {
  vec3 i = floor(x);
  vec3 f = fract(x);
  f = f * f * (3.0 - 2.0 * f);
  return mix(
    mix(mix(hash31(i), hash31(i + vec3(1, 0, 0)), f.x),
        mix(hash31(i + vec3(0, 1, 0)), hash31(i + vec3(1, 1, 0)), f.x), f.y),
    mix(mix(hash31(i + vec3(0, 0, 1)), hash31(i + vec3(1, 0, 1)), f.x),
        mix(hash31(i + vec3(0, 1, 1)), hash31(i + vec3(1, 1, 1)), f.x), f.y),
    f.z);
}

float fbm(vec3 p, int oct) {
  float a = 0.5;
  float s = 0.0;
  for (int i = 0; i < 4; i++) {
    if (i >= oct) break;
    s += a * vnoise(p);
    p = p * 2.02 + vec3(1.7, 9.2, 3.1);
    a *= 0.5;
  }
  return s;
}

// Smooth low-frequency domain warping for silky fluid bands and nebula clouds.
float domainWarp(vec3 p, vec3 flow) {
  vec3 q = vec3(
    fbm(p + flow * 0.5, 3),
    fbm(p + vec3(5.2, 1.3, 2.8) - flow * 0.4, 3),
    fbm(p + vec3(2.1, 7.4, 4.3), 3)
  );
  return fbm(p + q * 1.45 + flow, 4);
}

// ---- Stylized Stars ------------------------------------------------------
vec4 shadeStar(vec2 p, float dist, float aaA) {
  bool isCore = (u_kind == 0);
  vec3 base = isCore ? u_colB : u_colA;
  vec3 warmGold = vec3(1.0, 0.84, 0.48);
  vec3 roseOrchid = vec3(0.95, 0.50, 0.88);
  vec3 deepEdge = isCore ? vec3(0.78, 0.38, 0.16) : vec3(0.42, 0.16, 0.58);
  vec3 hotCore = isCore ? vec3(1.0, 0.97, 0.86) : vec3(1.0, 0.90, 0.98);
  vec3 toneBase = isCore ? mix(base, warmGold, 0.5) : mix(base, roseOrchid, 0.45);

  float t = u_time * 0.04;
  float detail = smoothstep(6.0, 28.0, u_radius);
  vec4 outc = vec4(0.0);

  if (dist < 1.0) {
    float z = sqrt(max(0.0, 1.0 - dist * dist));
    vec3 n = vec3(p, z);
    vec3 pos = u_rot * n;
    vec3 flow = vec3(t, t * 0.55, -t * 0.7);

    float plasma = domainWarp(pos * 1.75 + u_seed, flow);
    float swirl = fbm(pos * 2.8 - flow * 1.3 + u_seed * 1.3, 3);
    float fluid = mix(0.55, plasma * 0.72 + swirl * 0.34, detail);

    float limb = 0.42 + 0.58 * pow(z, 0.45);
    float lum = clamp(fluid * 0.82 + limb * 0.36 - 0.12, 0.0, 1.0);

    vec3 col = lum < 0.45
      ? mix(deepEdge, toneBase, lum / 0.45)
      : mix(toneBase, hotCore, smoothstep(0.45, 0.96, lum));

    // Soft glowing rim accent
    float rimGlow = pow(1.0 - z, 2.8) * 0.32;
    col += mix(toneBase, hotCore, 0.4) * rimGlow;
    outc = vec4(col * aaA, aaA);
  }

  // Soft dual-layer bloom corona strictly outside the star disc (zero wedge artifacts)
  if (dist > 0.96 && dist < 2.05) {
    float d = max(dist - 1.0, 0.0);
    float ang = atan(p.y, p.x);
    float gentleWave = 0.88 + 0.12 * sin(ang * 3.0 + t * 4.0 + u_seed);
    float innerGlow = exp(-d * 13.0) * (isCore ? 0.65 : 0.52);
    float outerBloom = exp(-d * 4.0) * (isCore ? 0.36 : 0.28) * gentleWave;
    float fadeOut = smoothstep(2.05, 1.45, dist);
    float cor = (innerGlow + outerBloom) * fadeOut;
    vec3 coronaCol = mix(toneBase, hotCore, 0.42);
    outc.rgb += coronaCol * cor;
    outc.a = clamp(outc.a + cor * 0.52, 0.0, 1.0);
  }
  return outc;
}

// ---- Stylized Planets & Moons --------------------------------------------
vec4 shadeBody(vec2 p, float dist, float aaA, out vec3 outAtmoCol, out float outAtmoAmt) {
  float z = sqrt(max(0.0, 1.0 - dist * dist));
  vec3 n = vec3(p, z);
  vec3 pos = u_rot * n;
  vec3 L = normalize(u_light);

  // Distance LOD: attenuate fine swirl on very small/far planets so they stay silky
  float detail = smoothstep(7.0, 36.0, u_radius);
  float t = u_time * 0.025;
  vec3 flow = vec3(t, 0.0, -t * 0.6);

  // Cohesive Purple / Pink / Blue / Gold palette anchors
  vec3 pViolet = mix(u_colA, vec3(0.56, 0.44, 0.96), 0.45);
  vec3 pPink   = mix(u_colC, vec3(0.95, 0.58, 0.88), 0.55);
  vec3 pBlue   = vec3(0.38, 0.62, 0.98);
  vec3 pGold   = mix(u_colB, vec3(0.98, 0.80, 0.52), 0.55);
  vec3 pPearl  = vec3(0.96, 0.93, 0.99);
  vec3 pIndigo = vec3(0.16, 0.14, 0.34);

  vec3 albedo = pViolet;
  vec3 emis = vec3(0.0);
  float satin = 0.25;
  float atm = 0.85;
  vec3 atmoCol = mix(pViolet, pBlue, 0.4);

  if (u_kind == 3) {
    // Smooth pearlescent silver-lavender satellite moon
    float mist = fbm(pos * 1.9 + u_seed, 3);
    albedo = mix(vec3(0.62, 0.64, 0.82), pPearl, 0.32 + mist * 0.42 * detail);
    satin = 0.18;
    atm = 0.45;
    atmoCol = vec3(0.76, 0.82, 1.0);
  } else if (u_arch == 0) {
    // Dreamy Gas Giant: silky zonal fluid bands in lavender, periwinkle & pearl-cream
    float warp = domainWarp(pos * vec3(1.1, 2.0, 1.1) + u_seed, flow);
    float lat = pos.y + (warp - 0.5) * 0.38 * detail;
    float bands = 0.5 + 0.5 * sin(lat * 8.5 + u_seed * 2.5);
    float ribbon = smoothstep(0.38, 0.72, fbm(pos * vec3(1.6, 3.2, 1.6) + flow * 0.8 + u_seed, 3));
    albedo = mix(pIndigo * 1.35, pBlue, bands * 0.75);
    albedo = mix(albedo, pViolet, ribbon * 0.55);
    albedo = mix(albedo, pPearl, smoothstep(0.74, 0.96, bands) * 0.55);
    satin = 0.22;
    atm = 0.95;
    atmoCol = mix(pBlue, pViolet, 0.45);
  } else if (u_arch == 1) {
    // Pearlescent Rose-Violet Planet: iridescent sheen + drifting blush mist
    float cloud = domainWarp(pos * 1.45 + u_seed, flow * 1.1);
    float pearlShift = pow(1.0 - z, 1.4);
    vec3 baseRose = mix(pPink, pViolet, 0.38 + 0.35 * sin(cloud * 4.2));
    albedo = mix(baseRose, pPearl, smoothstep(0.48, 0.82, cloud) * 0.55 * detail);
    albedo = mix(albedo, pGold * 0.95, pearlShift * 0.22);
    satin = 0.38;
    atm = 1.0;
    atmoCol = mix(pPink, pPearl, 0.35);
  } else if (u_arch == 2) {
    // Sapphire Cloud Ocean: deep celestial sapphire + flowing silk cloud veils
    float swirl = domainWarp(pos * 1.55 + u_seed, flow * 1.25);
    float oceanDepth = fbm(pos * 1.2 + u_seed + 3.0, 3);
    vec3 ocean = mix(vec3(0.14, 0.26, 0.68), vec3(0.28, 0.58, 0.96), oceanDepth);
    float clouds = smoothstep(0.46, 0.78, swirl);
    albedo = mix(ocean, pPearl, clouds * 0.72 * detail);
    satin = 0.46;
    atm = 1.0;
    atmoCol = vec3(0.52, 0.78, 1.0);
  } else if (u_arch == 3) {
    // Auroral Twilight Giant: velvety violet-indigo with luminous rose-gold aurora ribbons
    float aurora = domainWarp(pos * 1.65 + u_seed, flow * 1.4);
    albedo = mix(pIndigo * 1.4, pViolet * 0.85, aurora * detail);
    float ribbon = smoothstep(0.56, 0.78, aurora) * detail;
    emis = mix(pPink, pGold, 0.35) * ribbon * 0.34;
    satin = 0.2;
    atm = 0.92;
    atmoCol = mix(pPink, pViolet, 0.5);
  } else if (u_arch == 4) {
    // Champagne Gold Nebula World: warm champagne-gold, peach-rose & creamy pearl currents
    float flowField = domainWarp(pos * 1.5 + u_seed, flow * 0.95);
    albedo = mix(vec3(0.68, 0.44, 0.62), pGold, smoothstep(0.22, 0.76, flowField));
    albedo = mix(albedo, pPearl, smoothstep(0.66, 0.92, flowField) * 0.48 * detail);
    satin = 0.34;
    atm = 0.9;
    atmoCol = mix(pGold, pPink, 0.4);
  } else {
    // Crystal Mist Exoplanet: glacier-blue & pale lavender fluid veil
    float veil = domainWarp(pos * 1.6 + u_seed, flow * 0.85);
    albedo = mix(vec3(0.44, 0.58, 0.92), vec3(0.84, 0.86, 1.0), smoothstep(0.28, 0.78, veil));
    albedo = mix(albedo, pPink * 0.92, smoothstep(0.62, 0.9, veil) * 0.28 * detail);
    satin = 0.4;
    atm = 0.9;
    atmoCol = vec3(0.72, 0.80, 1.0);
  }

  // Soft cinematic wrap-Lambert lighting with 25-30% luminous cosmic-indigo night side
  float ndl = dot(n, L);
  float diff = smoothstep(-0.36, 0.82, ndl);
  vec3 sun = vec3(1.04, 0.99, 0.96);
  vec3 nightAmbient = vec3(0.24, 0.22, 0.38);
  vec3 col = albedo * mix(nightAmbient, sun, diff);

  // Broad satin sheen (roughness ~0.72, never harsh mirror)
  vec3 H = normalize(L + vec3(0.0, 0.0, 1.0));
  float spec = pow(max(dot(n, H), 0.0), 16.0) * satin * diff * 0.28;
  col += mix(vec3(1.0), atmoCol, 0.35) * spec;
  col += emis;

  // Silky Fresnel atmospheric rim glow (stronger on lit side, still subtly visible on twilight limb)
  float fres = pow(1.0 - z, 2.5);
  float litRim = 0.26 + 0.74 * smoothstep(-0.45, 0.55, ndl);
  col += atmoCol * fres * litRim * atm * 0.95;

  outAtmoCol = atmoCol;
  outAtmoAmt = atm;
  return vec4(col * aaA, aaA);
}

void main() {
  vec2 p = v_unit;
  float dist = length(p);
  float aa = 1.6 / max(u_radius, 1.0) + u_soft;
  float aaA = clamp((1.0 - dist) / aa, 0.0, 1.0);

  if (u_kind <= 1) {
    outColor = shadeStar(p, dist, aaA) * u_alpha;
    return;
  }

  vec3 atmoCol = u_atmo;
  float atmoAmt = 0.75;
  vec4 body = vec4(0.0);
  if (aaA > 0.0) {
    body = shadeBody(p, dist, aaA, atmoCol, atmoAmt);
  } else {
    // Match outer halo tint with archetype when outside sphere
    if (u_arch == 1) atmoCol = mix(u_colC, vec3(0.96, 0.90, 0.99), 0.35);
    else if (u_arch == 2) atmoCol = vec3(0.52, 0.78, 1.0);
    else if (u_arch == 3) atmoCol = mix(u_colC, u_colA, 0.5);
    else if (u_arch == 4) atmoCol = mix(u_colB, u_colC, 0.4);
    else if (u_arch == 5) atmoCol = vec3(0.72, 0.80, 1.0);
    else atmoCol = mix(vec3(0.45, 0.65, 0.98), u_colA, 0.45);
    if (u_kind == 3) {
      atmoCol = vec3(0.76, 0.82, 1.0);
      atmoAmt = 0.45;
    }
  }

  // Graceful pastel-gradient translucent rings with soft planet shadow
  vec4 ringC = vec4(0.0);
  bool ringFront = false;
  if (u_ring > 0.5) {
    float cs = cos(-u_ringTilt);
    float sn = sin(-u_ringTilt);
    vec2 pr = vec2(cs * p.x - sn * p.y, sn * p.x + cs * p.y);
    float s = pr.y / u_ringOpen;
    float rr = length(vec2(pr.x, s));
    float inner = 1.30;
    float outer = 2.16;
    float band = smoothstep(inner, inner + 0.08, rr) * smoothstep(outer, outer - 0.12, rr);
    if (band > 0.0) {
      float tRing = clamp((rr - inner) / (outer - inner), 0.0, 1.0);
      float waves = 0.62 + 0.38 * sin(tRing * 24.0 + u_seed * 2.0);
      float gap = 1.0 - 0.62 * smoothstep(0.045, 0.0, abs(tRing - 0.56));
      float dens = (0.26 + 0.40 * waves) * gap * band;

      vec3 ringInner = mix(u_colA, vec3(0.86, 0.82, 1.0), 0.45);
      vec3 ringMid = mix(u_colC, vec3(0.98, 0.86, 0.94), 0.5);
      vec3 ringOuter = mix(u_colB, vec3(0.98, 0.94, 0.90), 0.55);
      vec3 rc = tRing < 0.5
        ? mix(ringInner, ringMid, tRing * 2.0)
        : mix(ringMid, ringOuter, (tRing - 0.5) * 2.0);

      float zc = s * sqrt(max(0.0, 1.0 - u_ringOpen * u_ringOpen));
      vec3 P = vec3(p, zc);
      vec3 L = normalize(u_light);
      float b = dot(P, L);
      float c = dot(P, P) - 1.0;
      float disc = b * b - c;
      float shadow = smoothstep(0.0, 0.14, disc) * step(b, 0.0);
      float litR = mix(1.0, 0.34, shadow);
      vec3 shaded = rc * (0.35 + 0.65 * litR);
      float a = dens * 0.68;
      ringC = vec4(shaded * a, a);
      ringFront = pr.y > 0.0;
    }
  }

  vec4 col = vec4(0.0);
  if (!ringFront) col = ringC;
  col = body + col * (1.0 - body.a);
  if (ringFront) col = ringC + col * (1.0 - ringC.a);

  // Soft outer atmospheric halo so planet silhouettes melt smoothly into deep space
  if (dist > 0.98 && dist < 1.45 && atmoAmt > 0.0) {
    vec2 dirp = p / max(dist, 0.0001);
    float lit = 0.30 + 0.70 * smoothstep(-0.4, 0.6, dot(dirp, normalize(u_light).xy));
    float dOut = max(dist - 1.0, 0.0);
    float halo = exp(-dOut * 13.0) * smoothstep(1.45, 1.15, dist) * lit * atmoAmt * 0.58;
    col += vec4(atmoCol * halo, halo * 0.42);
  }

  outColor = col * u_alpha;
}`

function compile(gl, type, src) {
  const shader = gl.createShader(type)
  gl.shaderSource(shader, src)
  gl.compileShader(shader)
  if (!gl.getShaderParameter(shader, gl.COMPILE_STATUS)) {
    const log = gl.getShaderInfoLog(shader)
    gl.deleteShader(shader)
    throw new Error(`shader compile failed: ${log}`)
  }
  return shader
}

function rotationMatrix(spin, tilt) {
  const cs = Math.cos(spin)
  const ss = Math.sin(spin)
  const ct = Math.cos(tilt)
  const st = Math.sin(tilt)
  const ry = [cs, 0, -ss, 0, 1, 0, ss, 0, cs]
  const rz = [ct, st, 0, -st, ct, 0, 0, 0, 1]
  const out = new Float32Array(9)
  for (let c = 0; c < 3; c += 1) {
    for (let r = 0; r < 3; r += 1) {
      let sum = 0
      for (let k = 0; k < 3; k += 1) sum += rz[k * 3 + r] * ry[c * 3 + k]
      out[c * 3 + r] = sum
    }
  }
  return out
}

const KIND_INDEX = { 'core-star': 0, star: 1, planet: 2, satellite: 3 }

function rgb01(rgb) {
  return [rgb[0] / 255, rgb[1] / 255, rgb[2] / 255]
}

export function createBodyRenderer(canvas) {
  if (!canvas || typeof canvas.getContext !== 'function') return null
  let gl = null
  let program = null
  try {
    gl = canvas.getContext('webgl2', {
      alpha: true,
      premultipliedAlpha: true,
      antialias: false,
      powerPreference: 'high-performance',
    })
    if (!gl) return null
    program = gl.createProgram()
    gl.attachShader(program, compile(gl, gl.VERTEX_SHADER, VERT))
    gl.attachShader(program, compile(gl, gl.FRAGMENT_SHADER, FRAG))
    gl.linkProgram(program)
    if (!gl.getProgramParameter(program, gl.LINK_STATUS)) {
      throw new Error(`program link failed: ${gl.getProgramInfoLog(program)}`)
    }
  } catch (error) {
    console.warn('[insights-universe-gl] disabled:', error)
    return null
  }

  const u = {}
  for (const name of [
    'u_res',
    'u_center',
    'u_radius',
    'u_half',
    'u_kind',
    'u_arch',
    'u_seed',
    'u_time',
    'u_rot',
    'u_light',
    'u_alpha',
    'u_soft',
    'u_colA',
    'u_colB',
    'u_colC',
    'u_atmo',
    'u_ring',
    'u_ringTilt',
    'u_ringOpen',
  ]) {
    u[name] = gl.getUniformLocation(program, name)
  }
  const buffer = gl.createBuffer()
  gl.bindBuffer(gl.ARRAY_BUFFER, buffer)
  gl.bufferData(gl.ARRAY_BUFFER, new Float32Array([-1, -1, 1, -1, -1, 1, 1, 1]), gl.STATIC_DRAW)
  const aPos = gl.getAttribLocation(program, 'a_pos')

  let lost = false
  let width = 1
  let height = 1
  let dpr = 1
  let palette = {
    coreStar: [255, 203, 107],
    star: [236, 111, 232],
    planet: [124, 140, 255],
    satellite: [226, 232, 255],
    nebulaA: [217, 70, 239],
  }
  canvas.addEventListener('webglcontextlost', (event) => {
    event.preventDefault()
    lost = true
  })

  return {
    get lost() {
      return lost || gl.isContextLost()
    },
    setPalette(next) {
      palette = { ...palette, ...next }
    },
    resize(cssW, cssH, ratio) {
      width = cssW
      height = cssH
      dpr = ratio
      canvas.width = Math.max(1, Math.round(cssW * ratio))
      canvas.height = Math.max(1, Math.round(cssH * ratio))
    },
    draw(bodies, timeSec) {
      if (lost || gl.isContextLost()) return
      gl.viewport(0, 0, canvas.width, canvas.height)
      gl.clearColor(0, 0, 0, 0)
      gl.clear(gl.COLOR_BUFFER_BIT)
      gl.enable(gl.BLEND)
      gl.blendFunc(gl.ONE, gl.ONE_MINUS_SRC_ALPHA)
      gl.useProgram(program)
      gl.bindBuffer(gl.ARRAY_BUFFER, buffer)
      gl.enableVertexAttribArray(aPos)
      gl.vertexAttribPointer(aPos, 2, gl.FLOAT, false, 0, 0)
      gl.uniform2f(u.u_res, canvas.width, canvas.height)
      gl.uniform1f(u.u_time, timeSec)

      for (const body of bodies) {
        const kind = KIND_INDEX[body.tier] ?? 2
        const radius = Math.max(1.2, body.r) * dpr
        const hasRing = kind === 2 && body.hasRing && body.r > 5
        const half = kind <= 1 ? 2.1 : hasRing ? 2.35 : 1.5
        gl.uniform2f(u.u_center, body.sx * dpr, body.sy * dpr)
        gl.uniform1f(u.u_radius, radius)
        gl.uniform1f(u.u_half, half)
        gl.uniform1i(u.u_kind, kind)
        gl.uniform1i(u.u_arch, body.archetype || 0)
        gl.uniform1f(u.u_seed, (body.seed || 1.7) % 50)
        const spin =
          timeSec * (body.spinSpeed || 0.2) * (kind <= 1 ? 0.08 : 0.12) + (body.seed || 0)
        gl.uniformMatrix3fv(
          u.u_rot,
          false,
          rotationMatrix(spin, ((body.seed || 1) % 1) * 0.8 - 0.4)
        )
        const L = body.light || { x: -0.55, y: -0.55, z: 0.63 }
        const ll = Math.hypot(L.x, L.y, L.z) || 1
        gl.uniform3f(u.u_light, L.x / ll, L.y / ll, L.z / ll)
        gl.uniform1f(u.u_alpha, Math.max(0, Math.min(1, body.alpha ?? 1)))
        gl.uniform1f(u.u_soft, body.soft || 0)
        const core = rgb01(palette.coreStar)
        const star = rgb01(palette.star)
        const planet = rgb01(palette.planet)
        const sat = rgb01(palette.satellite)
        const neb = rgb01(palette.nebulaA)
        if (kind === 0) {
          gl.uniform3fv(u.u_colA, core)
          gl.uniform3fv(u.u_colB, core)
        } else if (kind === 1) {
          gl.uniform3fv(u.u_colA, star)
          gl.uniform3fv(u.u_colB, star)
        } else if (kind === 3) {
          gl.uniform3fv(u.u_colA, sat)
          gl.uniform3fv(u.u_colB, sat)
        } else {
          gl.uniform3fv(u.u_colA, planet)
          gl.uniform3fv(u.u_colB, core)
        }
        gl.uniform3fv(u.u_colC, neb)
        gl.uniform3fv(
          u.u_atmo,
          kind === 2 ? [0.55 + planet[0] * 0.25, 0.62 + planet[1] * 0.22, 0.96] : sat
        )
        gl.uniform1f(u.u_ring, hasRing ? 1 : 0)
        gl.uniform1f(u.u_ringTilt, body.ringTilt ?? -0.35)
        gl.uniform1f(u.u_ringOpen, 0.36 + (((body.seed || 1) * 13.7) % 1) * 0.18)
        gl.drawArrays(gl.TRIANGLE_STRIP, 0, 4)
      }
    },
    dispose() {
      try {
        gl.deleteBuffer(buffer)
        gl.deleteProgram(program)
        gl.getExtension('WEBGL_lose_context')?.loseContext()
      } catch {
        // Ignore teardown errors
      }
    },
    get size() {
      return { width, height, dpr }
    },
  }
}
