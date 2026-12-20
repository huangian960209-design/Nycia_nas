import { computeArcControlPoint, projectPoint3D, rotatePoint3D } from './insights-universe.js'

const SPRITE_SIZE = 96
const MOON_SPRITE_SIZE = 48
const spriteCache = new Map()
const maskCache = new Map()

function hash2D(ix, iy, seed) {
  const n = Math.sin(ix * 127.1 + iy * 311.7 + seed * 74.7) * 43758.5453
  return n - Math.floor(n)
}

function noise2D(x, y, seed) {
  const ix = Math.floor(x)
  const iy = Math.floor(y)
  const fx = x - ix
  const fy = y - iy
  const ux = fx * fx * (3 - 2 * fx)
  const uy = fy * fy * (3 - 2 * fy)
  const a = hash2D(ix, iy, seed)
  const b = hash2D(ix + 1, iy, seed)
  const c = hash2D(ix, iy + 1, seed)
  const d = hash2D(ix + 1, iy + 1, seed)
  return a + (b - a) * ux + (c - a) * uy + (a - b - c + d) * ux * uy
}

function fbm2D(x, y, seed, octaves = 3) {
  let val = 0
  let amp = 0.5
  let freq = 1
  for (let i = 0; i < octaves; i += 1) {
    val += amp * noise2D(x * freq, y * freq, seed + i * 19.3)
    freq *= 2.05
    amp *= 0.5
  }
  return val
}

export function parseColorRgb(cssColor, fallback) {
  if (!cssColor || typeof document === 'undefined') return fallback
  const trimmed = cssColor.trim()
  if (trimmed.startsWith('#')) {
    const hex = trimmed.slice(1)
    if (hex.length === 6) {
      return [
        parseInt(hex.slice(0, 2), 16),
        parseInt(hex.slice(2, 4), 16),
        parseInt(hex.slice(4, 6), 16),
      ]
    }
  }
  const m = trimmed.match(/rgba?\((\d+),\s*(\d+),\s*(\d+)/)
  if (m) return [Number(m[1]), Number(m[2]), Number(m[3])]
  return fallback
}

function mixRgb(a, b, t) {
  const k = Math.max(0, Math.min(1, t))
  return [
    Math.round(a[0] + (b[0] - a[0]) * k),
    Math.round(a[1] + (b[1] - a[1]) * k),
    Math.round(a[2] + (b[2] - a[2]) * k),
  ]
}

function craterField(u, v, seed) {
  let val = 0
  const scales = [2.6, 5.2, 9.5]
  for (let s = 0; s < scales.length; s += 1) {
    const sc = scales[s]
    const cu = Math.floor(u * sc)
    const cv = Math.floor(v * sc)
    for (let oy = -1; oy <= 1; oy += 1) {
      for (let ox = -1; ox <= 1; ox += 1) {
        const ix = cu + ox
        const iy = cv + oy
        if (hash2D(ix, iy, seed + s * 11.7) < 0.55) continue
        const cx = (ix + 0.2 + 0.6 * hash2D(ix + 7, iy + 3, seed + s)) / sc
        const cy = (iy + 0.2 + 0.6 * hash2D(ix + 2, iy + 9, seed + s)) / sc
        const rr = (0.14 + 0.2 * hash2D(ix + 5, iy + 5, seed + s * 3)) / sc
        const dd = Math.hypot(u - cx, v - cy) / rr
        if (dd < 1) val -= (1 - dd * dd) * 0.34
        else if (dd < 1.22) val += (1.22 - dd) * 0.32
      }
    }
  }
  return val
}

function getProceduralSprite(body, themeColors) {
  if (typeof document === 'undefined') return null
  const paletteSig = `${themeColors.coreStar}|${themeColors.star}|${themeColors.planet}|${themeColors.satellite}`
  const cacheKey = `${body.key}|${body.tier}|${paletteSig}`
  if (spriteCache.has(cacheKey)) return spriteCache.get(cacheKey)

  const isMoon = body.tier === 'satellite'
  const size = isMoon ? MOON_SPRITE_SIZE : SPRITE_SIZE
  const canvas = document.createElement('canvas')
  canvas.width = size
  canvas.height = size
  const ctx = canvas.getContext('2d')
  if (!ctx) return null

  const img = ctx.createImageData(size, size)
  const data = img.data
  const half = size / 2
  const rMax = half - 2
  const seed = body.seed || 1.7

  const coreRgb = parseColorRgb(themeColors.coreStar, [255, 203, 107])
  const starRgb = parseColorRgb(themeColors.star, [236, 111, 232])
  const planetRgb = parseColorRgb(themeColors.planet, [124, 140, 255])
  const nebulaRgb = parseColorRgb(themeColors.nebulaA, [217, 70, 239])
  const satRgb = parseColorRgb(themeColors.satellite, [226, 232, 255])
  const whiteRgb = [255, 252, 244]
  const deepRgb = [14, 17, 38]

  const isStar = body.tier === 'core-star' || body.tier === 'star'
  const isCore = body.tier === 'core-star'

  for (let py = 0; py < size; py += 1) {
    for (let px = 0; px < size; px += 1) {
      const dx = (px - half) / rMax
      const dy = (py - half) / rMax
      const distSq = dx * dx + dy * dy
      if (distSq > 1.0) continue

      const dist = Math.sqrt(distSq)
      const z = Math.sqrt(Math.max(0, 1 - distSq))
      const u = Math.atan2(dx, z) * 1.4
      const v = Math.asin(Math.max(-1, Math.min(1, dy))) * 1.8

      let rgb
      if (isStar) {
        // Plasma convection cells: bright cell cores, dark intergranular lanes, rare sunspots
        const gran = fbm2D(u * 4.2 + 4, v * 4.2 + 4, seed, 4)
        const lanes = fbm2D(u * 9 + 1, v * 9 + 3, seed + 3, 2)
        const spot = fbm2D(u * 1.5 + 9, v * 1.5 + 2, seed + 8, 2) > 0.7 ? 0.5 : 1
        const base = isCore ? coreRgb : starRgb
        const hot = isCore ? whiteRgb : mixRgb(starRgb, whiteRgb, 0.65)
        const limb = Math.pow(z, 0.9)
        const temp = Math.max(
          0,
          Math.min(1, (limb * 0.55 + Math.pow(gran, 1.4) * 0.95 + lanes * 0.18 - 0.2) * spot)
        )
        rgb =
          temp > 0.6
            ? mixRgb(base, hot, (temp - 0.6) / 0.4)
            : mixRgb(mixRgb(base, deepRgb, 0.72), base, temp / 0.6)
      } else if (isMoon) {
        const rough = fbm2D(u * 4 + 3, v * 4 + 1, seed, 3)
        const crat = craterField(u * 0.8, v * 0.8, seed)
        const shade = Math.max(0.28, Math.min(1.1, 0.62 + rough * 0.4 + crat))
        const grey = mixRgb([120, 118, 126], satRgb, 0.28)
        rgb = [
          Math.min(255, Math.round(grey[0] * shade)),
          Math.min(255, Math.round(grey[1] * shade)),
          Math.min(255, Math.round(grey[2] * shade)),
        ]
      } else {
        const arch = body.archetype ?? 0
        if (arch === 0) {
          // Gas giant: zonal bands with shear turbulence
          const swirl = fbm2D(u * 1.8, v * 2.2, seed, 4)
          const bands = 0.5 + 0.5 * Math.sin(v * 7 + swirl * 3.6)
          const fine = fbm2D(u * 6, v * 14, seed + 2, 2)
          rgb = mixRgb(
            mixRgb(planetRgb, deepRgb, 0.4),
            mixRgb(planetRgb, whiteRgb, 0.4),
            Math.max(0, Math.min(1, bands * 0.8 + fine * 0.3 - 0.1))
          )
        } else if (arch === 1) {
          // Oceanic world with continents and cloud decks
          const cont = fbm2D(u * 2.3 + 2, v * 2.3 + 2, seed, 4)
          const clouds = fbm2D(u * 3.8 + 8, v * 3.2, seed + 5, 3)
          const land =
            cont > 0.54 ? mixRgb(planetRgb, coreRgb, 0.38) : mixRgb(planetRgb, deepRgb, 0.5)
          rgb = clouds > 0.58 ? mixRgb(land, whiteRgb, Math.min(0.85, (clouds - 0.58) * 2.2)) : land
        } else if (arch === 2) {
          // Ice world: pale crust with dark fracture lines
          const ice = fbm2D(u * 3.0, v * 3.0, seed, 4)
          const crack = Math.abs(fbm2D(u * 5 + 2, v * 5 + 6, seed + 4, 3) - 0.5)
          rgb = mixRgb(planetRgb, whiteRgb, 0.3 + ice * 0.5)
          if (crack < 0.03) rgb = mixRgb(rgb, deepRgb, 0.5)
        } else if (arch === 3) {
          // Twilight exoplanet: slate crust + violet rifts
          const rift = fbm2D(u * 3.2, v * 3.2, seed, 4)
          const base = mixRgb(deepRgb, planetRgb, 0.5)
          rgb = rift > 0.6 ? mixRgb(base, nebulaRgb, (rift - 0.6) * 2.2) : base
        } else if (arch === 4) {
          // Barren cratered rock
          const rough = fbm2D(u * 3.5, v * 3.5, seed, 4)
          const crat = craterField(u * 0.9, v * 0.9, seed)
          const shade = Math.max(0.25, Math.min(1.15, 0.6 + rough * 0.5 + crat))
          const crust = mixRgb(mixRgb(planetRgb, coreRgb, 0.45), [90, 84, 92], 0.5)
          rgb = [
            Math.min(255, Math.round(crust[0] * shade)),
            Math.min(255, Math.round(crust[1] * shade)),
            Math.min(255, Math.round(crust[2] * shade)),
          ]
        } else {
          // Magma world: charred crust with glowing fissures
          const crust = fbm2D(u * 3.0, v * 3.0, seed, 4)
          const fissure = Math.abs(fbm2D(u * 4.6 + 1, v * 4.6 + 5, seed + 6, 3) - 0.5)
          const char = mixRgb(deepRgb, [70, 40, 46], crust)
          rgb =
            fissure < 0.045
              ? mixRgb(char, mixRgb(coreRgb, [255, 110, 60], 0.5), 1 - fissure / 0.045)
              : char
        }
      }

      const idx = (py * size + px) * 4
      const edgeAlpha = dist > 0.94 ? Math.max(0, (1 - dist) / 0.06) : 1
      data[idx] = rgb[0]
      data[idx + 1] = rgb[1]
      data[idx + 2] = rgb[2]
      data[idx + 3] = Math.round(edgeAlpha * 255)
    }
  }

  ctx.putImageData(img, 0, 0)
  if (spriteCache.size >= 420) {
    const firstKey = spriteCache.keys().next().value
    spriteCache.delete(firstKey)
  }
  spriteCache.set(cacheKey, canvas)
  return canvas
}

// Shared physical lighting masks: Lambert terminator + Fresnel atmosphere, quantised by light direction.
function getLightMask(light, rimRgb, size) {
  if (typeof document === 'undefined') return null
  const len = Math.hypot(light.x, light.y, light.z) || 1
  const lxn = light.x / len
  const lyn = light.y / len
  const lzn = light.z / len
  const azIdx = Math.round(((Math.atan2(lyn, lxn) + Math.PI) / (Math.PI * 2)) * 24) % 24
  const lzIdx = Math.max(0, Math.min(4, Math.round((lzn + 1) * 2)))
  const key = `${size}|${azIdx}|${lzIdx}|${rimRgb.join(',')}`
  if (maskCache.has(key)) return maskCache.get(key)

  const az = (azIdx / 24) * Math.PI * 2 - Math.PI
  const lz = lzIdx / 2 - 1
  const horiz = Math.sqrt(Math.max(0, 1 - lz * lz))
  const lx = Math.cos(az) * horiz
  const ly = Math.sin(az) * horiz

  const canvas = document.createElement('canvas')
  canvas.width = size
  canvas.height = size
  const ctx = canvas.getContext('2d')
  if (!ctx) return null
  const img = ctx.createImageData(size, size)
  const data = img.data
  const half = size / 2
  const rMax = half - 2
  for (let py = 0; py < size; py += 1) {
    for (let px = 0; px < size; px += 1) {
      const nx = (px - half) / rMax
      const ny = (py - half) / rMax
      const d2 = nx * nx + ny * ny
      if (d2 > 1) continue
      const nz = Math.sqrt(1 - d2)
      const dist = Math.sqrt(d2)
      const lam = nx * lx + ny * ly + nz * lz
      const t = Math.max(0, Math.min(1, (lam + 0.06) / 0.48))
      const shade = t * t * (3 - 2 * t)
      const sa = (1 - shade) * 0.95
      const fres = Math.pow(1 - nz, 2.8)
      const ra = fres * Math.max(0, Math.min(1, lam + 0.4)) * 0.8
      const a = sa + ra - sa * ra
      if (a <= 0.002) continue
      const edge = dist > 0.94 ? Math.max(0, (1 - dist) / 0.06) : 1
      const rimWeight = a > 0 ? (ra * (1 - sa)) / a : 0
      const idx = (py * size + px) * 4
      data[idx] = Math.round(rimRgb[0] * rimWeight)
      data[idx + 1] = Math.round(rimRgb[1] * rimWeight)
      data[idx + 2] = Math.round(rimRgb[2] * rimWeight)
      data[idx + 3] = Math.round(a * edge * 255)
    }
  }
  ctx.putImageData(img, 0, 0)
  if (maskCache.size >= 260) {
    const firstKey = maskCache.keys().next().value
    maskCache.delete(firstKey)
  }
  maskCache.set(key, canvas)
  return canvas
}

function drawLitSphere(ctx, body, r, light, themeColors, sprite) {
  const size = sprite.width
  const rim = mixRgb(parseColorRgb(themeColors.satellite, [226, 232, 255]), [150, 190, 255], 0.55)
  const mask = getLightMask(light, rim, size)
  ctx.drawImage(sprite, body.sx - r, body.sy - r, r * 2, r * 2)
  if (mask) ctx.drawImage(mask, body.sx - r, body.sy - r, r * 2, r * 2)
}

export function drawDeepSpaceAndNebulae(
  ctx,
  width,
  height,
  parallaxStars,
  nebulae,
  {
    rotX,
    rotY,
    zoom,
    panX = 0,
    panY = 0,
    pivot = { x: 0, y: 0, z: 0 },
    timeSec,
    focusActive,
    themeColors,
  }
) {
  // 1. Deep near-black cosmic gradient backdrop
  const cx = width / 2
  const cy = height / 2
  const maxR = Math.max(width, height) * 0.75
  const bg = ctx.createRadialGradient(cx, cy, 8, cx, cy, maxR)
  bg.addColorStop(0, themeColors.bgCenter)
  bg.addColorStop(0.6, themeColors.bgEdge)
  bg.addColorStop(1, themeColors.bgEdge)
  ctx.fillStyle = bg
  ctx.fillRect(0, 0, width, height)

  // 2. 3-Layer Parallax Starfield (distant micro-clusters, mid-field, bright foreground stars)
  for (const star of parallaxStars) {
    const r = rotatePoint3D(star, rotX * star.parallax, rotY * star.parallax)
    const p = projectPoint3D(
      r,
      width,
      height,
      zoom,
      3.4,
      panX * star.parallax,
      panY * star.parallax
    )
    if (!p.visible) continue
    const starAlpha = star.alpha * (0.35 + p.depth * 0.65)
    const radius = Math.max(0.35, star.size * p.scale)
    const fill =
      star.tint === 'warm'
        ? themeColors.coreStar
        : star.tint === 'cool'
          ? themeColors.planet
          : themeColors.satellite

    ctx.save()
    ctx.globalAlpha = starAlpha
    ctx.fillStyle = fill
    ctx.beginPath()
    ctx.arc(p.sx, p.sy, radius, 0, Math.PI * 2)
    ctx.fill()

    if (star.halo && radius > 1.0) {
      ctx.globalCompositeOperation = 'lighter'
      ctx.globalAlpha = starAlpha * 0.32
      ctx.beginPath()
      ctx.arc(p.sx, p.sy, radius * 2.6, 0, Math.PI * 2)
      ctx.fill()
    }
    ctx.restore()
  }

  // 3. Data-driven Volumetric Multi-Lobe Nebulae (subtle, aligned to clusters)
  for (const neb of nebulae) {
    const r = rotatePoint3D(
      { x: neb.x - pivot.x, y: neb.y - pivot.y, z: neb.z - pivot.z },
      rotX,
      rotY
    )
    const p = projectPoint3D(r, width, height, zoom, 3.4, panX, panY)
    if (!p.visible) continue
    const breath = 1 + 0.045 * Math.sin(timeSec * 0.65 + neb.breathPhase)
    const baseSize = Math.min(width, height) * 0.25 * neb.radius * p.scale * breath
    const nebColor = neb.variant === 0 ? themeColors.nebulaA : themeColors.nebulaB
    const dim = focusActive ? 0.52 : 1

    for (const lobe of neb.lobes || []) {
      const lx = p.sx + lobe.offsetX * baseSize
      const ly = p.sy + lobe.offsetY * baseSize
      const rx = Math.max(12, lobe.rx * baseSize)
      const ry = Math.max(8, lobe.ry * baseSize)

      ctx.save()
      ctx.translate(lx, ly)
      ctx.rotate(lobe.angle)
      ctx.scale(1, ry / rx)
      ctx.globalCompositeOperation = 'lighter'
      ctx.globalAlpha = (0.028 + p.depth * 0.024) * lobe.alpha * dim

      const grad = ctx.createRadialGradient(0, 0, 0, 0, 0, rx)
      grad.addColorStop(0, nebColor)
      grad.addColorStop(0.5, nebColor)
      grad.addColorStop(1, 'transparent')
      ctx.fillStyle = grad
      ctx.beginPath()
      ctx.arc(0, 0, rx, 0, Math.PI * 2)
      ctx.fill()
      ctx.restore()
    }
  }
}

export function drawOrbitEllipse(
  ctx,
  center3D,
  radius,
  tiltX,
  tiltZ,
  alpha,
  width,
  height,
  rotX,
  rotY,
  zoom,
  orbitColor,
  panX = 0,
  panY = 0,
  pivot = { x: 0, y: 0, z: 0 }
) {
  const steps = 60
  ctx.save()
  ctx.beginPath()
  let started = false
  for (let i = 0; i <= steps; i += 1) {
    const a = (i / steps) * Math.PI * 2
    const px = Math.cos(a) * radius
    const py = Math.sin(a) * radius * Math.sin(tiltX)
    const pz = Math.sin(a) * radius * Math.cos(tiltX)
    const tilted = {
      x: center3D.x - pivot.x + (px * Math.cos(tiltZ) - py * Math.sin(tiltZ)),
      y: center3D.y - pivot.y + (px * Math.sin(tiltZ) + py * Math.cos(tiltZ)),
      z: center3D.z - pivot.z + pz,
    }
    const r = rotatePoint3D(tilted, rotX, rotY)
    const p = projectPoint3D(r, width, height, zoom, 3.4, panX, panY)
    if (!p.visible) {
      started = false
      continue
    }
    if (!started) {
      ctx.moveTo(p.sx, p.sy)
      started = true
    } else {
      ctx.lineTo(p.sx, p.sy)
    }
  }
  ctx.strokeStyle = orbitColor
  ctx.globalAlpha = alpha
  ctx.lineWidth = 0.85
  ctx.stroke()
  ctx.restore()
}

export function drawConstellationArcs(
  ctx,
  links,
  projectedMap,
  focusTarget,
  focusBlend,
  timeSec,
  reducedMotion,
  mode,
  themeColors,
  hoveredLinkKey = ''
) {
  for (let i = 0; i < links.length; i += 1) {
    const link = links[i]
    const from = projectedMap.get(link.fromKey)
    const to = projectedMap.get(link.toKey)
    if (!from || !to) continue

    const linkKey = `${link.fromKey}|${link.toKey}`
    const isHovered = Boolean(hoveredLinkKey) && linkKey === hoveredLinkKey
    const isHighlighted =
      Boolean(focusTarget) && (link.fromKey === focusTarget || link.toKey === focusTarget)

    const { ctrlX, ctrlY } = computeArcControlPoint(from, to, i)

    // Resting links stay at ~4-10% so they read as faint starlight threads
    const baseAlpha =
      mode === 'immersive'
        ? 0.012
        : mode === 'analysis'
          ? 0.12 + link.weight * 0.2
          : 0.04 + link.weight * 0.06
    const targetAlpha = isHovered
      ? 0.95
      : isHighlighted
        ? 0.3 + link.weight * 0.5
        : focusTarget
          ? 0.012
          : baseAlpha
    const lineAlpha = isHovered ? 0.95 : baseAlpha + (targetAlpha - baseAlpha) * focusBlend
    const lit = isHighlighted || isHovered

    ctx.save()
    ctx.beginPath()
    ctx.moveTo(from.sx, from.sy)
    ctx.quadraticCurveTo(ctrlX, ctrlY, to.sx, to.sy)
    if (lit) {
      // Light fades toward both bodies and peaks mid-span
      const grad = ctx.createLinearGradient(from.sx, from.sy, to.sx, to.sy)
      grad.addColorStop(0, themeColors.text)
      grad.addColorStop(0.5, themeColors.coreStar)
      grad.addColorStop(1, themeColors.text)
      ctx.strokeStyle = grad
      ctx.globalCompositeOperation = 'lighter'
    } else {
      ctx.strokeStyle = themeColors.orbit
    }
    ctx.globalAlpha = lineAlpha
    ctx.lineWidth = isHovered
      ? 2.4 + link.weight * 1.8
      : isHighlighted
        ? 0.8 + link.weight * 1.2
        : mode === 'analysis'
          ? 0.7 + link.weight * 1.1
          : 0.5 + link.weight * 0.6
    ctx.stroke()
    ctx.restore()

    if (isHovered) {
      ctx.save()
      ctx.globalCompositeOperation = 'lighter'
      ctx.beginPath()
      ctx.moveTo(from.sx, from.sy)
      ctx.quadraticCurveTo(ctrlX, ctrlY, to.sx, to.sy)
      ctx.strokeStyle = themeColors.coreStar
      ctx.globalAlpha = 0.16
      ctx.lineWidth = 6 + link.weight * 2
      ctx.stroke()
      ctx.restore()
    }

    if (lit && focusBlend > 0.25 && !reducedMotion) {
      const speed = isHovered ? 0.7 : 0.4
      for (let pIdx = 0; pIdx < 3; pIdx += 1) {
        const head = (timeSec * speed + pIdx / 3 + (i % 5) * 0.13) % 1
        // Short comet trail of fading motes
        for (let tr = 0; tr < 4; tr += 1) {
          const t = head - tr * 0.014
          if (t < 0) continue
          const omt = 1 - t
          const px = omt * omt * from.sx + 2 * omt * t * ctrlX + t * t * to.sx
          const py = omt * omt * from.sy + 2 * omt * t * ctrlY + t * t * to.sy
          ctx.save()
          ctx.globalCompositeOperation = 'lighter'
          ctx.globalAlpha = (0.8 - tr * 0.19) * focusBlend
          ctx.fillStyle = themeColors.text
          ctx.beginPath()
          ctx.arc(px, py, (isHovered ? 1.9 : 1.5) * (1 - tr * 0.16), 0, Math.PI * 2)
          ctx.fill()
          ctx.restore()
        }
      }
    }
  }
}

export function drawSelectionHalo(ctx, x, y, r, themeColors, alpha = 1) {
  ctx.save()
  ctx.globalCompositeOperation = 'lighter'
  const halo = ctx.createRadialGradient(x, y, r + 1.5, x, y, r + 9)
  halo.addColorStop(0, themeColors.text)
  halo.addColorStop(1, 'transparent')
  ctx.globalAlpha = 0.22 * alpha
  ctx.fillStyle = halo
  ctx.beginPath()
  ctx.arc(x, y, r + 9, 0, Math.PI * 2)
  ctx.fill()
  ctx.globalAlpha = 0.5 * alpha
  ctx.strokeStyle = themeColors.text
  ctx.lineWidth = 0.8
  ctx.beginPath()
  ctx.arc(x, y, r + 3.5, 0, Math.PI * 2)
  ctx.stroke()
  ctx.restore()
}

export function drawStarBody(ctx, body, timeSec, alpha, isFocused, themeColors) {
  const isCore = body.tier === 'core-star'
  const starColor = isCore ? themeColors.coreStar : themeColors.star
  const breath = 1 + 0.03 * Math.sin(timeSec * 1.1 + (body.breathPhase || 0))
  const r = Math.min(220, Math.max(4, body.projectedRadius))
  const atmAlpha = body.depth < 0.35 ? alpha * (0.68 + body.depth * 0.9) : alpha

  // 1. Thin, quickly-falling corona (kept small so the photosphere stays readable)
  ctx.save()
  ctx.globalCompositeOperation = 'lighter'
  const coronaR = Math.min(300, r * (isCore ? 2.1 : 1.7) * breath)
  const corona = ctx.createRadialGradient(body.sx, body.sy, r * 0.9, body.sx, body.sy, coronaR)
  corona.addColorStop(0, starColor)
  corona.addColorStop(0.25, starColor)
  corona.addColorStop(1, 'transparent')
  ctx.globalAlpha = atmAlpha * (isCore ? 0.3 : 0.2)
  ctx.fillStyle = corona
  ctx.beginPath()
  ctx.arc(body.sx, body.sy, coronaR, 0, Math.PI * 2)
  ctx.fill()
  ctx.restore()

  // 2. Photosphere: two counter-rotating plasma layers
  const sprite = getProceduralSprite(body, themeColors)
  ctx.save()
  ctx.globalAlpha = atmAlpha
  if (sprite) {
    const spin = timeSec * (body.spinSpeed || 0.2) * 0.12
    ctx.save()
    ctx.translate(body.sx, body.sy)
    ctx.rotate(spin)
    ctx.drawImage(sprite, -r, -r, r * 2, r * 2)
    ctx.restore()
    if (r >= 8) {
      ctx.save()
      ctx.translate(body.sx, body.sy)
      ctx.rotate(-spin * 1.7 + 1.1)
      ctx.globalCompositeOperation = 'lighter'
      ctx.globalAlpha = atmAlpha * 0.22
      ctx.drawImage(sprite, -r, -r, r * 2, r * 2)
      ctx.restore()
    }
  } else {
    ctx.fillStyle = starColor
    ctx.beginPath()
    ctx.arc(body.sx, body.sy, r, 0, Math.PI * 2)
    ctx.fill()
  }

  // Thin chromosphere rim
  ctx.globalCompositeOperation = 'lighter'
  ctx.globalAlpha = atmAlpha * 0.32
  ctx.strokeStyle = starColor
  ctx.lineWidth = Math.max(0.8, r * 0.06)
  ctx.beginPath()
  ctx.arc(body.sx, body.sy, r * 0.985, 0, Math.PI * 2)
  ctx.stroke()
  ctx.restore()

  if (isFocused) drawSelectionHalo(ctx, body.sx, body.sy, r, themeColors)
}

function drawRingHalf(
  ctx,
  sx,
  sy,
  rx,
  ry,
  tilt,
  startAngle,
  endAngle,
  alpha,
  planetColor,
  textColor
) {
  ctx.save()
  ctx.translate(sx, sy)
  ctx.rotate(tilt)
  const bands = [
    { k: 1.0, a: 0.26, w: 0.07, c: planetColor },
    { k: 0.88, a: 0.16, w: 0.045, c: textColor },
    { k: 0.77, a: 0.3, w: 0.06, c: planetColor },
  ]
  for (const band of bands) {
    ctx.globalAlpha = alpha * band.a
    ctx.strokeStyle = band.c
    ctx.lineWidth = Math.max(0.8, rx * band.w)
    ctx.beginPath()
    ctx.ellipse(0, 0, rx * band.k, ry * band.k, 0, startAngle, endAngle)
    ctx.stroke()
  }
  ctx.restore()
}

export function drawPlanetBody(ctx, body, light, timeSec, alpha, isFocused, themeColors) {
  const r = Math.min(220, Math.max(3.5, body.projectedRadius))
  const hasRing = Boolean(body.hasRing)
  const tilt = body.ringTilt ?? -0.35
  const ringRx = r * 1.9
  const ringRy = r * 0.42
  const isFarDof = body.depth < 0.3
  const atmAlpha = body.depth < 0.35 ? alpha * (0.6 + body.depth * 0.95) : alpha

  if (hasRing && !isFarDof) {
    drawRingHalf(
      ctx,
      body.sx,
      body.sy,
      ringRx,
      ringRy,
      tilt,
      Math.PI,
      Math.PI * 2,
      atmAlpha,
      themeColors.planet,
      themeColors.text
    )
  }

  ctx.save()
  ctx.globalAlpha = atmAlpha

  if (isFarDof) {
    // Distant bodies dissolve into soft points
    const dof = ctx.createRadialGradient(body.sx, body.sy, 0, body.sx, body.sy, r * 1.2)
    dof.addColorStop(0, themeColors.planet)
    dof.addColorStop(1, 'transparent')
    ctx.fillStyle = dof
    ctx.beginPath()
    ctx.arc(body.sx, body.sy, r * 1.2, 0, Math.PI * 2)
    ctx.fill()
  } else {
    const sprite = getProceduralSprite(body, themeColors)
    if (sprite) {
      drawLitSphere(ctx, body, r, light, themeColors, sprite)
    } else {
      ctx.fillStyle = themeColors.planet
      ctx.beginPath()
      ctx.arc(body.sx, body.sy, r, 0, Math.PI * 2)
      ctx.fill()
    }
  }
  ctx.restore()

  if (hasRing && !isFarDof) {
    drawRingHalf(
      ctx,
      body.sx,
      body.sy,
      ringRx,
      ringRy,
      tilt,
      0,
      Math.PI,
      atmAlpha,
      themeColors.planet,
      themeColors.text
    )
  }
  if (isFocused) drawSelectionHalo(ctx, body.sx, body.sy, r, themeColors, atmAlpha)
}

export function drawSatelliteBody(ctx, body, alpha, isFocused, themeColors, light) {
  const r = Math.max(1.6, body.projectedRadius)
  if (r < 4.2 || !light) {
    ctx.save()
    ctx.globalAlpha = alpha * 0.85
    ctx.fillStyle = themeColors.satellite
    ctx.beginPath()
    ctx.arc(body.sx, body.sy, r, 0, Math.PI * 2)
    ctx.fill()
    ctx.restore()
  } else {
    const sprite = getProceduralSprite(body, themeColors)
    ctx.save()
    ctx.globalAlpha = alpha
    if (sprite) {
      drawLitSphere(ctx, body, r, light, themeColors, sprite)
    } else {
      ctx.fillStyle = themeColors.satellite
      ctx.beginPath()
      ctx.arc(body.sx, body.sy, r, 0, Math.PI * 2)
      ctx.fill()
    }
    ctx.restore()
  }
  if (isFocused) drawSelectionHalo(ctx, body.sx, body.sy, r, themeColors, alpha)
}

export function drawWarpStreaks(ctx, width, height, intensity, themeColors, timeSec = 0) {
  if (!intensity || intensity <= 0.02 || !width || !height) return
  const cx = width / 2
  const cy = height / 2
  const minDim = Math.min(width, height)
  const maxDim = Math.hypot(width, height) * 0.6
  const streakCount = 44

  ctx.save()
  ctx.globalCompositeOperation = 'lighter'
  ctx.lineCap = 'round'

  for (let i = 0; i < streakCount; i += 1) {
    const seed = hash2D(i * 3.17, 7.91, 13.37)
    const angle = (i / streakCount) * Math.PI * 2 + (seed - 0.5) * 0.14
    const phase = (seed * 3.7 + timeSec * 1.4) % 1
    const innerR = minDim * (0.14 + phase * 0.22 * (1 - intensity * 0.35))
    const length = minDim * (0.16 + seed * 0.32) * intensity
    const outerR = Math.min(maxDim, innerR + length)
    const cos = Math.cos(angle)
    const sin = Math.sin(angle)
    const x1 = cx + cos * innerR
    const y1 = cy + sin * innerR
    const x2 = cx + cos * outerR
    const y2 = cy + sin * outerR

    const grad = ctx.createLinearGradient(x1, y1, x2, y2)
    const color = i % 4 === 0 ? themeColors.coreStar : themeColors.satellite
    const alpha = (0.08 + seed * 0.24) * intensity
    grad.addColorStop(0, 'transparent')
    grad.addColorStop(0.35, color)
    grad.addColorStop(1, 'transparent')

    ctx.strokeStyle = grad
    ctx.globalAlpha = alpha
    ctx.lineWidth = 1 + (i % 3) * 0.6
    ctx.beginPath()
    ctx.moveTo(x1, y1)
    ctx.lineTo(x2, y2)
    ctx.stroke()
  }

  ctx.restore()
}
