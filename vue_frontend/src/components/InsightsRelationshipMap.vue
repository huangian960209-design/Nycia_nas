<script setup>
import { computed, onBeforeUnmount, onMounted, ref, watch } from 'vue'
import { durationLabel } from '../lib/insights-presentation.js'
import {
  buildUniverseGraph,
  computeAdaptiveZoom,
  computeCaptureEndZoom,
  computeCaptureTransitionFrame,
  computeSatellitePosition,
  generateParallaxStarfield,
  getLodVisibility,
  hitTestFocusedLink,
  hitTestUniverseNode,
  projectPoint3D,
  resolveLabelCollisions,
  rotatePoint3D,
} from '../lib/insights-universe.js'
import {
  drawConstellationArcs,
  drawDeepSpaceAndNebulae,
  drawOrbitEllipse,
  drawPlanetBody,
  drawSatelliteBody,
  drawSelectionHalo,
  drawStarBody,
  drawWarpStreaks,
  parseColorRgb,
} from '../lib/insights-universe-renderer.js'
import { createBodyRenderer } from '../lib/insights-universe-gl.js'

const props = defineProps({
  edges: { type: Array, default: () => [] },
  videos: { type: Array, default: () => [] },
})

const emit = defineEmits(['play'])

const LIMIT_STORAGE_KEY = 'nassav:insights:universe-limit'
const MODE_STORAGE_KEY = 'nassav:insights:universe-mode'
const VALID_MODES = ['immersive', 'explore', 'analysis']
const MODE_LABELS = {
  immersive: '沉浸',
  explore: '探索',
  analysis: '分析',
}

function readStoredLimit() {
  try {
    const raw = Number(localStorage.getItem(LIMIT_STORAGE_KEY))
    if (Number.isFinite(raw) && raw >= 6 && raw <= 80) return Math.round(raw)
  } catch {
    // Ignore storage access errors
  }
  return 20
}

function readStoredMode() {
  try {
    const raw = localStorage.getItem(MODE_STORAGE_KEY)
    if (VALID_MODES.includes(raw)) return raw
  } catch {
    // Ignore storage access errors
  }
  return 'explore'
}

const canvasRef = ref(null)
const glCanvasRef = ref(null)
const fgCanvasRef = ref(null)
const containerRef = ref(null)
const focusedKey = ref('')
const hoveredKey = ref('')
const hoveredLinkKey = ref('')
const nodeLimit = ref(readStoredLimit())
const visualMode = ref(readStoredMode())
const zoom = ref(0.88)
const autoRotate = ref(true)
const isDragging = ref(false)
const isPanning = ref(false)
const isFullscreen = ref(false)
const reducedMotion = ref(false)
const capturePhase = ref('idle')
const captureDarkness = ref(0)
const blackoutTeleportTarget = ref('body')

const graph = computed(() => buildUniverseGraph(props.edges, nodeLimit.value, props.videos))
const activeKey = computed(() => hoveredKey.value || focusedKey.value)

const activeNode = computed(() => {
  if (!activeKey.value) return null
  return (
    graph.value.nodes.find((n) => n.key === activeKey.value) ||
    graph.value.satellites.find((s) => s.key === activeKey.value) ||
    null
  )
})

const activeNeighbors = computed(() => {
  if (!activeKey.value) return []
  return graph.value.neighborsByKey[activeKey.value] || []
})

const activeSatellitesForNode = computed(() => {
  if (!activeNode.value || activeNode.value.tier === 'satellite') return []
  return graph.value.satellites.filter((s) => s.parentKey === activeNode.value.key)
})

const lodInfo = computed(() =>
  getLodVisibility(zoom.value, Boolean(activeKey.value), visualMode.value)
)

const lodLabel = computed(() => {
  if (activeKey.value) return '聚焦檢視'
  if (visualMode.value === 'immersive') return '沉浸鑑賞'
  if (lodInfo.value.tier === 'micro') return '微距（含影片衛星）'
  if (lodInfo.value.tier === 'near') return '近景（完整星體）'
  if (lodInfo.value.tier === 'mid') return '中景（主要星系）'
  return '遠景（星系群落）'
})

const maxPairingSeconds = computed(() =>
  Math.max(1, ...(graph.value.topPairings || []).map((p) => p.seconds))
)

const parallaxStars = generateParallaxStarfield()

let rotX = 0.24
let rotY = 0.28
let panX = 0
let panY = 0
let pivotX = 0
let pivotY = 0
let pivotZ = 0
let velX = 0
let velY = 0
let dragMode = ''
let focusBlend = 0
let flyTarget = null
let glidePath = null
let captureAnim = null
const DRAG_DEADZONE_PX = 6
const CLICK_MAX_DISTANCE_PX = 8
let dragStartX = 0
let dragStartY = 0
let lastPointerX = 0
let lastPointerY = 0
let dragDistance = 0
let hasDragged = false
let pointerDownNodeKey = ''
let pointerDownLinkTargetKey = ''
let viewportWidth = 960
let viewportHeight = 560
let rafId = null
let resizeObserver = null
let themeObserver = null
let glRenderer = null
let latestProjected = []
let latestProjectedMap = new Map()
const labelOpacityMap = new Map()
const startTimeMs = typeof performance !== 'undefined' ? performance.now() : Date.now()

let themeColors = {
  bgCenter: '#141229',
  bgEdge: '#070812',
  coreStar: '#ffcb6b',
  star: '#ec6fe8',
  planet: '#7c8cff',
  satellite: '#e2e8ff',
  nebulaA: '#d946ef',
  nebulaB: '#6366f1',
  text: '#f8fafc',
  textMuted: '#94a3b8',
  orbit: '#94a3b8',
}

function readThemeColors() {
  if (typeof window === 'undefined' || !document.body) return
  const style = getComputedStyle(document.body)
  const pick = (name, fallback) => style.getPropertyValue(name).trim() || fallback
  themeColors = {
    bgCenter: pick('--universe-bg-center', themeColors.bgCenter),
    bgEdge: pick('--universe-bg-edge', themeColors.bgEdge),
    coreStar: pick('--universe-core-star', themeColors.coreStar),
    star: pick('--universe-star', themeColors.star),
    planet: pick('--universe-planet', themeColors.planet),
    satellite: pick('--universe-satellite', themeColors.satellite),
    nebulaA: pick('--universe-nebula-a', themeColors.nebulaA),
    nebulaB: pick('--universe-nebula-b', themeColors.nebulaB),
    text: pick('--universe-text', themeColors.text),
    textMuted: pick('--universe-text-muted', themeColors.textMuted),
    orbit: pick('--universe-orbit', themeColors.orbit),
  }
  updateGlPalette()
}

function updateGlPalette() {
  if (!glRenderer) return
  glRenderer.setPalette({
    coreStar: parseColorRgb(themeColors.coreStar, [255, 203, 107]),
    star: parseColorRgb(themeColors.star, [236, 111, 232]),
    planet: parseColorRgb(themeColors.planet, [124, 140, 255]),
    satellite: parseColorRgb(themeColors.satellite, [226, 232, 255]),
    nebulaA: parseColorRgb(themeColors.nebulaA, [217, 70, 239]),
  })
}

function currentIdealZoom() {
  const aspect = viewportHeight > 0 ? viewportWidth / viewportHeight : 1.65
  return computeAdaptiveZoom(graph.value.nodes, aspect)
}

function syncCanvasSize() {
  const canvas = canvasRef.value
  const container = containerRef.value
  if (!canvas || !container) return
  const rect = container.getBoundingClientRect()
  if (!rect.width || !rect.height) return
  viewportWidth = rect.width
  viewportHeight = rect.height
  const dpr = Math.min(2, window.devicePixelRatio || 1)
  canvas.width = Math.round(viewportWidth * dpr)
  canvas.height = Math.round(viewportHeight * dpr)
  const ctx = canvas.getContext('2d')
  if (ctx) ctx.setTransform(dpr, 0, 0, dpr, 0, 0)
  const fgCanvas = fgCanvasRef.value
  if (fgCanvas) {
    fgCanvas.width = canvas.width
    fgCanvas.height = canvas.height
    fgCanvas.getContext('2d')?.setTransform(dpr, 0, 0, dpr, 0, 0)
  }
  glRenderer?.resize(viewportWidth, viewportHeight, dpr)
  if (!focusedKey.value && !flyTarget) {
    zoom.value = currentIdealZoom()
  }
}

function computeLight(body, host) {
  const unit = Math.min(viewportWidth, viewportHeight) * 0.44
  const lx = host.sx - body.sx
  const ly = host.sy - body.sy
  const lz = ((host.depth ?? 0.5) - (body.depth ?? 0.5)) * 4.4 * unit * (body.scale || 1)
  if (Math.hypot(lx, ly, lz) < 3) return { x: -0.55, y: -0.55, z: 0.63 }
  return { x: lx, y: ly, z: lz }
}

function renderFrame() {
  const canvas = canvasRef.value
  if (!canvas) return
  const ctx = canvas.getContext('2d')
  if (!ctx) return

  const nowMs = typeof performance !== 'undefined' ? performance.now() : Date.now()
  const timeSec = reducedMotion.value ? 0 : (nowMs - startTimeMs) / 1000

  // Smooth focus blend transition
  const targetBlend = activeKey.value ? 1 : 0
  focusBlend += (targetBlend - focusBlend) * 0.12

  let warpIntensity = 0
  const isCapturingOrReleasing =
    capturePhase.value === 'capturing' || capturePhase.value === 'releasing'

  if (isCapturingOrReleasing && captureAnim) {
    const rawT = Math.min(1, (nowMs - captureAnim.startTime) / Math.max(1, captureAnim.duration))
    const sat = graph.value.satellites.find((s) => s.key === captureAnim.satKey)
    const pNode = sat ? graph.value.nodes.find((n) => n.key === sat.parentKey) : null
    const livePos =
      sat && pNode
        ? computeSatellitePosition(sat, pNode, timeSec)
        : { x: pivotX, y: pivotY, z: pivotZ }
    const frame = computeCaptureTransitionFrame({
      phase: capturePhase.value,
      rawT,
      startZoom: captureAnim.savedCamera.zoom,
      captureZoom: captureAnim.captureZoom,
      startPivot: {
        x: captureAnim.savedCamera.pivotX,
        y: captureAnim.savedCamera.pivotY,
        z: captureAnim.savedCamera.pivotZ,
      },
      targetPivot: livePos,
      startPanX: captureAnim.savedCamera.panX,
      startPanY: captureAnim.savedCamera.panY,
    })
    zoom.value = frame.zoom
    pivotX = frame.pivot.x
    pivotY = frame.pivot.y
    pivotZ = frame.pivot.z
    panX = frame.panX
    panY = frame.panY
    captureDarkness.value = frame.darkness
    warpIntensity = frame.warpIntensity

    if (rawT >= 1) {
      if (capturePhase.value === 'capturing') {
        capturePhase.value = 'captured'
        captureDarkness.value = 1
        stopLoop()
        emit('play', captureAnim.payload)
        return
      }
      focusedKey.value = captureAnim.savedCamera.focusedKey
      zoom.value = captureAnim.savedCamera.zoom
      panX = captureAnim.savedCamera.panX
      panY = captureAnim.savedCamera.panY
      pivotX = captureAnim.savedCamera.pivotX
      pivotY = captureAnim.savedCamera.pivotY
      pivotZ = captureAnim.savedCamera.pivotZ
      captureDarkness.value = 0
      capturePhase.value = 'idle'
      captureAnim = null
    }
  } else if (!isDragging.value) {
    // Smoothly glide along a curved 3D path when clicking a connected link, or fly/auto-rotate
    if (glidePath) {
      const rawT = Math.min(1, (nowMs - glidePath.startTime) / glidePath.duration)
      const ease = rawT < 0.5 ? 4 * rawT * rawT * rawT : 1 - Math.pow(-2 * rawT + 2, 3) / 2
      const omt = 1 - ease
      pivotX =
        omt * omt * glidePath.from.x +
        2 * omt * ease * glidePath.ctrl.x +
        ease * ease * glidePath.to.x
      pivotY =
        omt * omt * glidePath.from.y +
        2 * omt * ease * glidePath.ctrl.y +
        ease * ease * glidePath.to.y
      pivotZ =
        omt * omt * glidePath.from.z +
        2 * omt * ease * glidePath.ctrl.z +
        ease * ease * glidePath.to.z
      panX = glidePath.startPanX * (1 - ease)
      panY = glidePath.startPanY * (1 - ease)
      zoom.value =
        Math.round(
          (glidePath.startZoom + (glidePath.targetZoom - glidePath.startZoom) * ease) * 1000
        ) / 1000
      if (rawT >= 1) {
        pivotX = glidePath.to.x
        pivotY = glidePath.to.y
        pivotZ = glidePath.to.z
        panX = 0
        panY = 0
        glidePath = null
      }
    } else if (flyTarget) {
      let dY = flyTarget.rotY - rotY
      while (dY > Math.PI) dY -= Math.PI * 2
      while (dY < -Math.PI) dY += Math.PI * 2
      const dX = flyTarget.rotX - rotX
      const dZ = flyTarget.zoom - zoom.value
      const dPanX = (flyTarget.panX ?? 0) - panX
      const dPanY = (flyTarget.panY ?? 0) - panY
      const dPivX = (flyTarget.pivotX ?? 0) - pivotX
      const dPivY = (flyTarget.pivotY ?? 0) - pivotY
      const dPivZ = (flyTarget.pivotZ ?? 0) - pivotZ
      rotY += dY * 0.095
      rotX += dX * 0.095
      panX += dPanX * 0.12
      panY += dPanY * 0.12
      pivotX += dPivX * 0.12
      pivotY += dPivY * 0.12
      pivotZ += dPivZ * 0.12
      zoom.value = Math.round((zoom.value + dZ * 0.095) * 1000) / 1000
      if (
        Math.abs(dY) < 0.004 &&
        Math.abs(dX) < 0.004 &&
        Math.abs(dZ) < 0.005 &&
        Math.abs(dPanX) < 0.5 &&
        Math.abs(dPanY) < 0.5 &&
        Math.abs(dPivX) < 0.004 &&
        Math.abs(dPivY) < 0.004 &&
        Math.abs(dPivZ) < 0.004
      ) {
        panX = flyTarget.panX ?? 0
        panY = flyTarget.panY ?? 0
        pivotX = flyTarget.pivotX ?? 0
        pivotY = flyTarget.pivotY ?? 0
        pivotZ = flyTarget.pivotZ ?? 0
        flyTarget = null
      }
    } else {
      if (autoRotate.value && !activeKey.value && !reducedMotion.value) {
        rotY += 0.0016
      }
      rotY += velY
      rotX = Math.max(-1.05, Math.min(1.05, rotX + velX))
      velX *= 0.91
      velY *= 0.91
    }
  }

  // Zero-G gentle camera float
  const floatRotX =
    !isDragging.value && !reducedMotion.value && capturePhase.value === 'idle'
      ? Math.sin(timeSec * 0.35) * 0.014
      : 0
  const floatRotY =
    !isDragging.value && !reducedMotion.value && capturePhase.value === 'idle'
      ? Math.cos(timeSec * 0.25) * 0.014
      : 0
  const effRotX = rotX + floatRotX
  const effRotY = rotY + floatRotY

  // Keep pivot locked smoothly onto an orbiting focused satellite
  if (
    capturePhase.value === 'idle' &&
    focusedKey.value &&
    focusedKey.value.startsWith('sat:') &&
    !flyTarget
  ) {
    const sat = graph.value.satellites.find((s) => s.key === focusedKey.value)
    const pNode = sat ? graph.value.nodes.find((n) => n.key === sat.parentKey) : null
    if (sat && pNode) {
      const livePos = computeSatellitePosition(sat, pNode, timeSec)
      pivotX += (livePos.x - pivotX) * 0.25
      pivotY += (livePos.y - pivotY) * 0.25
      pivotZ += (livePos.z - pivotZ) * 0.25
    }
  }

  const pivot = { x: pivotX, y: pivotY, z: pivotZ }

  // 1. Deep space gradient, 3-layer parallax starfield, & irregular multi-lobe nebulae
  drawDeepSpaceAndNebulae(ctx, viewportWidth, viewportHeight, parallaxStars, graph.value.nebulae, {
    rotX: effRotX,
    rotY: effRotY,
    zoom: zoom.value,
    panX,
    panY,
    pivot,
    timeSec,
    focusActive: Boolean(activeKey.value),
    themeColors,
  })

  // Project primary nodes
  const lod = getLodVisibility(zoom.value, Boolean(activeKey.value), visualMode.value)
  const projectedMap = new Map()
  const primaryPosMap = new Map()
  const projectedBodies = []

  for (const node of graph.value.nodes) {
    primaryPosMap.set(node.key, node)
    const rotated = rotatePoint3D(
      { x: node.x - pivotX, y: node.y - pivotY, z: node.z - pivotZ },
      effRotX,
      effRotY
    )
    const proj = projectPoint3D(rotated, viewportWidth, viewportHeight, zoom.value, 3.4, panX, panY)
    if (!proj.visible) continue
    const item = {
      ...node,
      ...proj,
      projectedRadius: node.radius * proj.scale,
    }
    projectedMap.set(node.key, item)
    projectedBodies.push(item)
  }

  // Meaningful orbital rings (shown subtly around core star or focused star system)
  const focusTarget = activeKey.value
  for (const orbit of graph.value.starOrbits || []) {
    const parentPos = primaryPosMap.get(orbit.parentKey)
    if (!parentPos) continue
    const isFocusedOrbit = focusTarget === orbit.parentKey
    if (!isFocusedOrbit && orbit.parentKey !== graph.value.nodes[0]?.key) continue
    drawOrbitEllipse(
      ctx,
      parentPos,
      orbit.radius,
      orbit.tiltX,
      orbit.tiltZ,
      isFocusedOrbit ? 0.22 : 0.07,
      viewportWidth,
      viewportHeight,
      effRotX,
      effRotY,
      zoom.value,
      themeColors.orbit,
      panX,
      panY,
      pivot
    )
  }

  // Project video satellites (revealed by LOD or when parent is focused)
  const visibleSatellites = []
  for (const sat of graph.value.satellites) {
    const parentPos = primaryPosMap.get(sat.parentKey)
    if (!parentPos) continue
    const parentFocused = focusTarget === sat.parentKey || focusTarget === sat.key
    if (!lod.showSatellites && !parentFocused) continue
    const pos = computeSatellitePosition(sat, parentPos, timeSec)
    const rotated = rotatePoint3D(
      { x: pos.x - pivotX, y: pos.y - pivotY, z: pos.z - pivotZ },
      effRotX,
      effRotY
    )
    const proj = projectPoint3D(rotated, viewportWidth, viewportHeight, zoom.value, 3.4, panX, panY)
    if (!proj.visible) continue
    const item = {
      ...sat,
      ...pos,
      ...proj,
      projectedRadius: sat.radius * proj.scale,
    }
    projectedBodies.push(item)
    visibleSatellites.push({ sat: item, parent: projectedMap.get(sat.parentKey) })
  }

  latestProjected = projectedBodies
  latestProjectedMap = projectedMap

  // Connected keys for Focus Mode
  const connectedKeys = new Set()
  if (focusTarget) {
    connectedKeys.add(focusTarget)
    for (const link of graph.value.links) {
      if (link.fromKey === focusTarget) connectedKeys.add(link.toKey)
      if (link.toKey === focusTarget) connectedKeys.add(link.fromKey)
    }
    for (const sat of graph.value.satellites) {
      if (sat.parentKey === focusTarget) connectedKeys.add(sat.key)
      if (sat.key === focusTarget) connectedKeys.add(sat.parentKey)
    }
  }

  // Subtle satellite tethers
  for (const { sat, parent } of visibleSatellites) {
    if (!parent) continue
    const isRel = !focusTarget || connectedKeys.has(sat.key)
    ctx.save()
    ctx.beginPath()
    ctx.moveTo(parent.sx, parent.sy)
    ctx.lineTo(sat.sx, sat.sy)
    ctx.strokeStyle = themeColors.satellite
    ctx.globalAlpha = isRel ? 0.14 : 0.02
    ctx.lineWidth = 0.7
    ctx.stroke()
    ctx.restore()
  }

  // 2. Curved Constellation Arcs (mode-aware opacity + energy flow on focus + hover highlight)
  drawConstellationArcs(
    ctx,
    graph.value.links,
    projectedMap,
    focusTarget,
    focusBlend,
    timeSec,
    reducedMotion.value,
    visualMode.value,
    themeColors,
    hoveredLinkKey.value
  )

  // 3. Depth-sorted Celestial Bodies with distinct Star vs Planet shaders
  const coreScreen = projectedMap.get(graph.value.nodes[0]?.key) || {
    sx: viewportWidth / 2,
    sy: viewportHeight / 2,
  }
  const sortedBodies = projectedBodies.slice().sort((a, b) => a.depth - b.depth)
  const labelCandidates = []
  if (glRenderer && glRenderer.lost) glRenderer = null
  const glActive = Boolean(glRenderer)
  const glList = []
  const haloList = []
  const fgCtx = fgCanvasRef.value?.getContext('2d') || ctx
  fgCtx.clearRect(0, 0, viewportWidth, viewportHeight)
  const lctx = glActive ? fgCtx : ctx

  for (const body of sortedBodies) {
    const isRelated = !focusTarget || connectedKeys.has(body.key)
    const depthFade = 0.45 + body.depth * 0.55
    const dimAlpha = depthFade * (1 - 0.78 * focusBlend)
    const alpha = isRelated ? depthFade : dimAlpha
    const isBodyFocused = body.key === focusTarget

    if (glActive) {
      const isStarTier = body.tier === 'core-star' || body.tier === 'star'
      let light = null
      if (body.tier === 'planet') {
        const focusedStar = focusTarget ? projectedMap.get(focusTarget) : null
        const host =
          focusedStar &&
          (focusedStar.tier === 'star' || focusedStar.tier === 'core-star') &&
          connectedKeys.has(body.key)
            ? focusedStar
            : projectedMap.get(body.primaryStarKey) || coreScreen
        light = computeLight(body, host)
      } else if (body.tier === 'satellite') {
        const parent = projectedMap.get(body.parentKey)
        const star =
          parent && (parent.tier === 'star' || parent.tier === 'core-star')
            ? parent
            : (parent && projectedMap.get(parent.primaryStarKey)) || coreScreen
        light = computeLight(body, star)
      }
      const glR = isStarTier
        ? Math.min(260, Math.max(5, body.projectedRadius))
        : body.tier === 'planet'
          ? Math.min(260, Math.max(4, body.projectedRadius))
          : Math.max(1.8, body.projectedRadius)
      glList.push({
        tier: body.tier,
        archetype: body.archetype,
        seed: body.seed,
        spinSpeed: body.spinSpeed,
        hasRing: body.hasRing,
        ringTilt: body.ringTilt,
        sx: body.sx,
        sy: body.sy,
        r: glR,
        alpha: isStarTier || body.depth >= 0.35 ? alpha : alpha * (0.6 + body.depth * 0.95),
        soft: body.tier === 'planet' && body.depth < 0.3 ? (0.3 - body.depth) * 1.2 : 0,
        light,
      })
      if (isBodyFocused) haloList.push({ x: body.sx, y: body.sy, r: glR, alpha })
    } else if (body.tier === 'core-star' || body.tier === 'star') {
      drawStarBody(ctx, body, timeSec, alpha, isBodyFocused, themeColors)
    } else if (body.tier === 'planet') {
      // Unified physical lighting: the focused star (or the planet's primary star) is the light source
      const focusedStar = focusTarget ? projectedMap.get(focusTarget) : null
      const host =
        focusedStar &&
        (focusedStar.tier === 'star' || focusedStar.tier === 'core-star') &&
        connectedKeys.has(body.key)
          ? focusedStar
          : projectedMap.get(body.primaryStarKey) || coreScreen
      drawPlanetBody(
        ctx,
        body,
        computeLight(body, host),
        timeSec,
        alpha,
        isBodyFocused,
        themeColors
      )
    } else {
      const parent = projectedMap.get(body.parentKey)
      const star =
        parent && (parent.tier === 'star' || parent.tier === 'core-star')
          ? parent
          : (parent && projectedMap.get(parent.primaryStarKey)) || coreScreen
      drawSatelliteBody(ctx, body, alpha, isBodyFocused, themeColors, computeLight(body, star))
    }

    const r = Math.max(3, body.projectedRadius)
    const isMajorStar = body.tier === 'star' && body.depth > 0.35
    const isImportantPlanet = body.tier === 'planet' && (body.isBridge || body.depth > 0.55)
    const wantLabel =
      isRelated &&
      ((body.tier === 'core-star' && lod.showCoreLabel) ||
        (body.tier === 'star' &&
          (lod.showAllPrimaryLabels || (lod.showMajorLabels && isMajorStar))) ||
        (body.tier === 'planet' &&
          (lod.showAllPrimaryLabels || (lod.showMajorLabels && isImportantPlanet))) ||
        (body.tier === 'satellite' &&
          (lod.showSatelliteLabels || focusTarget === body.parentKey)) ||
        isBodyFocused)
    if (wantLabel && capturePhase.value === 'idle') {
      const shortName = body.name.length > 11 ? `${body.name.slice(0, 10)}…` : body.name
      const fontSize =
        body.tier === 'core-star'
          ? 13.5
          : body.tier === 'satellite'
            ? 10
            : Math.round(Math.max(10.5, Math.min(13, 10 + body.depth * 2.5)))
      const weight = body.tier === 'core-star' || body.tier === 'star' ? 500 : 400
      const priority =
        (isBodyFocused ? 200 : 0) +
        (body.tier === 'core-star'
          ? 100
          : body.tier === 'star'
            ? 60
            : body.tier === 'planet'
              ? 35
              : 15) +
        body.depth * 20
      labelCandidates.push({
        key: body.key,
        text: shortName,
        x: body.sx,
        y: body.sy + r + 8,
        width: shortName.length * fontSize * 0.85,
        height: fontSize + 3,
        fontSize,
        weight,
        targetAlpha: isRelated ? Math.min(0.95, 0.52 + body.depth * 0.42) : 0.14,
        priority,
      })
    }
  }

  // Macro cluster names when zoomed out in Explore/Analysis mode
  if (lod.showClusterNames && !focusTarget && capturePhase.value === 'idle') {
    for (const cluster of (graph.value.clusters || []).slice(0, 5)) {
      const r = rotatePoint3D(
        { x: cluster.x - pivotX, y: cluster.y - pivotY, z: cluster.z - pivotZ },
        effRotX,
        effRotY
      )
      const p = projectPoint3D(r, viewportWidth, viewportHeight, zoom.value, 3.4, panX, panY)
      if (!p.visible) continue
      labelCandidates.push({
        key: `cluster:${cluster.id}`,
        text: cluster.name,
        x: p.sx,
        y: p.sy - 18,
        width: cluster.name.length * 12,
        height: 16,
        fontSize: 12,
        weight: 500,
        targetAlpha: 0.72,
        priority: 120 - cluster.id * 10,
      })
    }
  }

  // 4. Collision-Free Labels with Smooth Fade-In / Fade-Out
  const visibleLabels = resolveLabelCollisions(labelCandidates, 6)
  const activeCandidateMap = new Map()
  for (const lbl of labelCandidates) {
    activeCandidateMap.set(lbl.key, lbl)
    const target = visibleLabels.has(lbl.key) ? lbl.targetAlpha : 0
    const prev = labelOpacityMap.get(lbl.key) || 0
    const next = prev + (target - prev) * 0.14
    labelOpacityMap.set(lbl.key, next)
  }
  for (const [key, prev] of labelOpacityMap.entries()) {
    if (!activeCandidateMap.has(key)) {
      const next = prev * 0.85
      if (next < 0.015) labelOpacityMap.delete(key)
      else labelOpacityMap.set(key, next)
    }
  }

  for (const lbl of labelCandidates) {
    const fadeAlpha = labelOpacityMap.get(lbl.key) || 0
    if (fadeAlpha < 0.02) continue
    lctx.save()
    lctx.font = `${lbl.weight} ${lbl.fontSize}px sans-serif`
    lctx.textAlign = 'center'
    lctx.textBaseline = 'top'
    lctx.globalAlpha = fadeAlpha * 0.55
    lctx.lineWidth = 2.2
    lctx.lineJoin = 'round'
    lctx.strokeStyle = themeColors.bgEdge
    lctx.strokeText(lbl.text, lbl.x, lbl.y)
    lctx.globalAlpha = fadeAlpha
    lctx.fillStyle = themeColors.text
    lctx.fillText(lbl.text, lbl.x, lbl.y)
    lctx.restore()
  }

  if (glActive) {
    glRenderer.draw(glList, timeSec)
    for (const halo of haloList) {
      drawSelectionHalo(fgCtx, halo.x, halo.y, halo.r, themeColors, halo.alpha)
    }
  }

  if (warpIntensity > 0.02) {
    drawWarpStreaks(lctx, viewportWidth, viewportHeight, warpIntensity, themeColors, timeSec)
  }
}

function tick() {
  renderFrame()
  rafId = requestAnimationFrame(tick)
}

function startLoop() {
  if (rafId !== null || document.hidden) return
  rafId = requestAnimationFrame(tick)
}

function stopLoop() {
  if (rafId !== null) {
    cancelAnimationFrame(rafId)
    rafId = null
  }
}

function pointerCoords(event) {
  const rect = canvasRef.value?.getBoundingClientRect()
  if (!rect) return { x: 0, y: 0 }
  return { x: event.clientX - rect.left, y: event.clientY - rect.top }
}

function flyToNode(node) {
  if (!node) return
  glidePath = null
  flyTarget = {
    rotX,
    rotY,
    panX: 0,
    panY: 0,
    pivotX: node.x || 0,
    pivotY: node.y || 0,
    pivotZ: node.z || 0,
    zoom: Math.max(zoom.value, node.tier === 'satellite' ? 3.8 : 2.5),
  }
}

function glideAlongLink(targetKey) {
  const targetNode = graph.value.nodes.find((n) => n.key === targetKey)
  if (!targetNode) return
  focusedKey.value = targetKey
  hoveredLinkKey.value = ''
  flyTarget = null
  const from = { x: pivotX, y: pivotY, z: pivotZ }
  const to = { x: targetNode.x, y: targetNode.y, z: targetNode.z }
  const dx = to.x - from.x
  const dy = to.y - from.y
  const dz = to.z - from.z
  const dist = Math.hypot(dx, dy, dz) || 0.5
  const ctrl = {
    x: (from.x + to.x) * 0.5 - (dz / dist) * Math.min(0.28, dist * 0.2),
    y: (from.y + to.y) * 0.5 + Math.min(0.22, dist * 0.16),
    z: (from.z + to.z) * 0.5 + (dx / dist) * Math.min(0.28, dist * 0.2),
  }
  glidePath = {
    from,
    ctrl,
    to,
    startPanX: panX,
    startPanY: panY,
    startZoom: zoom.value,
    targetZoom: Math.max(zoom.value, 2.5),
    startTime: typeof performance !== 'undefined' ? performance.now() : Date.now(),
    duration: reducedMotion.value ? 10 : 780,
  }
}

function focusNodeByKey(key) {
  glidePath = null
  if (focusedKey.value === key) {
    focusedKey.value = ''
    hoveredLinkKey.value = ''
    return
  }
  focusedKey.value = key
  const target =
    graph.value.nodes.find((n) => n.key === key) || latestProjected.find((n) => n.key === key)
  if (target) flyToNode(target)
}

function onPointerDown(event) {
  if (capturePhase.value !== 'idle') return
  if (event.button === 1 || (event.button === 0 && event.shiftKey)) {
    event.preventDefault()
    dragMode = 'pan'
    isPanning.value = true
  } else if (event.button === 0) {
    dragMode = 'orbit'
    isPanning.value = false
  } else {
    return
  }
  isDragging.value = true
  hasDragged = false
  dragStartX = event.clientX
  dragStartY = event.clientY
  lastPointerX = event.clientX
  lastPointerY = event.clientY
  dragDistance = 0
  velX = 0
  velY = 0
  const { x, y } = pointerCoords(event)
  const hit = hitTestUniverseNode(latestProjected, x, y)
  pointerDownNodeKey = hit ? hit.key : ''
  if (!hit && focusedKey.value) {
    const hitLink = hitTestFocusedLink(
      graph.value.links,
      latestProjectedMap,
      focusedKey.value,
      x,
      y
    )
    pointerDownLinkTargetKey = hitLink ? hitLink.targetKey : ''
  } else {
    pointerDownLinkTargetKey = ''
  }
  canvasRef.value?.setPointerCapture?.(event.pointerId)
}

function onPointerMove(event) {
  if (capturePhase.value !== 'idle') return
  if (isDragging.value) {
    const distFromStart = Math.hypot(event.clientX - dragStartX, event.clientY - dragStartY)
    dragDistance = Math.max(dragDistance, distFromStart)
    if (!hasDragged) {
      if (distFromStart < DRAG_DEADZONE_PX) return
      hasDragged = true
      flyTarget = null
      glidePath = null
      hoveredLinkKey.value = ''
      lastPointerX = event.clientX
      lastPointerY = event.clientY
      return
    }
    const dx = event.clientX - lastPointerX
    const dy = event.clientY - lastPointerY
    if (dragMode === 'pan') {
      const maxPanX = viewportWidth * 0.9
      const maxPanY = viewportHeight * 0.9
      panX = Math.max(-maxPanX, Math.min(maxPanX, panX + dx))
      panY = Math.max(-maxPanY, Math.min(maxPanY, panY + dy))
    } else {
      rotY += dx * 0.0075
      rotX = Math.max(-1.05, Math.min(1.05, rotX + dy * 0.0075))
      velY = dx * 0.0028
      velX = dy * 0.0028
    }
    lastPointerX = event.clientX
    lastPointerY = event.clientY
    return
  }
  const { x, y } = pointerCoords(event)
  const hit = hitTestUniverseNode(latestProjected, x, y)
  hoveredKey.value = hit ? hit.key : ''
  if (!hit && focusedKey.value) {
    const hitLink = hitTestFocusedLink(
      graph.value.links,
      latestProjectedMap,
      focusedKey.value,
      x,
      y
    )
    hoveredLinkKey.value = hitLink ? hitLink.linkKey : ''
  } else {
    hoveredLinkKey.value = ''
  }
}

function onPointerUp(event) {
  if (capturePhase.value !== 'idle') return
  if (!isDragging.value) return
  const endedMode = dragMode
  const dragged = hasDragged
  const downNodeKey = pointerDownNodeKey
  const downLinkTargetKey = pointerDownLinkTargetKey
  isDragging.value = false
  isPanning.value = false
  dragMode = ''
  hasDragged = false
  pointerDownNodeKey = ''
  pointerDownLinkTargetKey = ''
  canvasRef.value?.releasePointerCapture?.(event.pointerId)
  if (endedMode === 'orbit' && !dragged && dragDistance <= CLICK_MAX_DISTANCE_PX) {
    const { x, y } = pointerCoords(event)
    const hit = hitTestUniverseNode(latestProjected, x, y)
    const hitLink =
      !hit && focusedKey.value
        ? hitTestFocusedLink(graph.value.links, latestProjectedMap, focusedKey.value, x, y)
        : null
    if (hit) {
      focusNodeByKey(hit.key)
    } else if (downNodeKey) {
      focusNodeByKey(downNodeKey)
    } else if (hitLink) {
      glideAlongLink(hitLink.targetKey)
    } else if (downLinkTargetKey) {
      glideAlongLink(downLinkTargetKey)
    } else {
      focusedKey.value = ''
      hoveredLinkKey.value = ''
    }
  }
}

function onWheel(event) {
  if (capturePhase.value !== 'idle') return
  flyTarget = null
  glidePath = null
  const factor = event.deltaY > 0 ? 0.86 : 1.16
  zoom.value = Math.max(0.35, Math.min(12.0, Math.round(zoom.value * factor * 100) / 100))
}

function resetView() {
  focusedKey.value = ''
  hoveredLinkKey.value = ''
  glidePath = null
  flyTarget = {
    rotX: 0.24,
    rotY: 0.28,
    panX: 0,
    panY: 0,
    pivotX: 0,
    pivotY: 0,
    pivotZ: 0,
    zoom: currentIdealZoom(),
  }
}

function notifyHostFullscreen(enabled) {
  try {
    if (window.parent && window.parent !== window) {
      window.parent.postMessage(
        { type: 'nassav:insights:fullscreen', value: Boolean(enabled) },
        window.location.origin
      )
    }
  } catch {
    // Ignore cross-origin postMessage errors
  }
}

function setDocumentScrollLock(locked) {
  try {
    document.documentElement.style.overflow = locked ? 'hidden' : ''
    document.body.style.overflow = locked ? 'hidden' : ''
  } catch {
    // Ignore document scroll lock errors
  }
}

function triggerSatelliteCapture(satNode) {
  if (!satNode?.target || capturePhase.value !== 'idle') return
  flyTarget = null
  glidePath = null
  velX = 0
  velY = 0
  isDragging.value = false
  isPanning.value = false
  dragMode = ''
  const savedCamera = {
    rotX,
    rotY,
    panX,
    panY,
    pivotX,
    pivotY,
    pivotZ,
    zoom: zoom.value,
    focusedKey: focusedKey.value,
  }
  focusedKey.value = satNode.key
  hoveredKey.value = ''
  hoveredLinkKey.value = ''
  const nowMs = typeof performance !== 'undefined' ? performance.now() : Date.now()
  captureAnim = {
    startTime: nowMs,
    duration: reducedMotion.value ? 120 : 720,
    satKey: satNode.key,
    payload: {
      target: satNode.target,
      title: satNode.name || '',
      start: 0,
      end: 0,
      fromUniverse: true,
    },
    savedCamera,
    captureZoom: computeCaptureEndZoom(zoom.value),
  }
  captureDarkness.value = 0
  capturePhase.value = 'capturing'
  startLoop()
}

function releaseCapture() {
  if (capturePhase.value !== 'captured' || !captureAnim) {
    capturePhase.value = 'idle'
    captureDarkness.value = 0
    captureAnim = null
    startLoop()
    return
  }
  const nowMs = typeof performance !== 'undefined' ? performance.now() : Date.now()
  captureAnim.startTime = nowMs
  captureAnim.duration = reducedMotion.value ? 120 : 680
  captureDarkness.value = 1
  capturePhase.value = 'releasing'
  startLoop()
}

defineExpose({ releaseCapture })

function syncFullscreenState() {
  const nativeFs = Boolean(document.fullscreenElement || document.webkitFullscreenElement)
  blackoutTeleportTarget.value =
    document.fullscreenElement || document.webkitFullscreenElement || 'body'
  if (window.parent === window) {
    isFullscreen.value = nativeFs
    setDocumentScrollLock(nativeFs)
  }
  requestAnimationFrame(syncCanvasSize)
  setTimeout(syncCanvasSize, 120)
  setTimeout(syncCanvasSize, 320)
}

function toggleFullscreen() {
  const next = !isFullscreen.value
  isFullscreen.value = next
  setDocumentScrollLock(next)
  notifyHostFullscreen(next)

  if (window.parent === window) {
    try {
      if (next) {
        if (containerRef.value?.requestFullscreen) {
          void containerRef.value.requestFullscreen().catch(() => {})
        } else if (containerRef.value?.webkitRequestFullscreen) {
          void containerRef.value.webkitRequestFullscreen()
        }
      } else {
        if (document.fullscreenElement) {
          void document.exitFullscreen().catch(() => {})
        } else if (document.webkitFullscreenElement) {
          void document.webkitExitFullscreen?.()
        }
      }
    } catch {
      // Ignore native fullscreen rejection
    }
  }

  requestAnimationFrame(syncCanvasSize)
  setTimeout(syncCanvasSize, 120)
  setTimeout(syncCanvasSize, 320)
}

function onHostMessage(event) {
  if (event.origin !== window.location.origin) return
  if (event.data?.type === 'nassav:insights:fullscreen-exited' && isFullscreen.value) {
    isFullscreen.value = false
    setDocumentScrollLock(false)
    requestAnimationFrame(syncCanvasSize)
    setTimeout(syncCanvasSize, 120)
  }
}

function onKeyDown(event) {
  if (event.key === 'Escape' && isFullscreen.value && capturePhase.value === 'idle') {
    toggleFullscreen()
  }
}

function onVisibilityChange() {
  if (document.hidden) stopLoop()
  else startLoop()
}

watch(
  () => props.edges,
  () => {
    focusedKey.value = ''
    hoveredKey.value = ''
    zoom.value = currentIdealZoom()
  },
  { immediate: true }
)

watch(nodeLimit, (val) => {
  try {
    localStorage.setItem(LIMIT_STORAGE_KEY, String(val))
  } catch {
    // Ignore storage write errors
  }
  if (!focusedKey.value) {
    flyTarget = { rotX, rotY, zoom: currentIdealZoom() }
  }
})

watch(visualMode, (val) => {
  try {
    localStorage.setItem(MODE_STORAGE_KEY, val)
  } catch {
    // Ignore storage write errors
  }
})

onMounted(() => {
  blackoutTeleportTarget.value =
    document.fullscreenElement || document.webkitFullscreenElement || 'body'
  if (window.matchMedia?.('(prefers-reduced-motion: reduce)').matches) {
    reducedMotion.value = true
    autoRotate.value = false
  }
  readThemeColors()
  glRenderer = createBodyRenderer(glCanvasRef.value)
  updateGlPalette()
  syncCanvasSize()
  if (containerRef.value && typeof ResizeObserver !== 'undefined') {
    resizeObserver = new ResizeObserver(syncCanvasSize)
    resizeObserver.observe(containerRef.value)
  }
  if (typeof MutationObserver !== 'undefined' && document.body) {
    themeObserver = new MutationObserver(readThemeColors)
    themeObserver.observe(document.body, { attributes: true, attributeFilter: ['class', 'style'] })
  }
  document.addEventListener('visibilitychange', onVisibilityChange)
  document.addEventListener('fullscreenchange', syncFullscreenState)
  document.addEventListener('webkitfullscreenchange', syncFullscreenState)
  window.addEventListener('keydown', onKeyDown)
  window.addEventListener('message', onHostMessage)
  startLoop()
})

onBeforeUnmount(() => {
  stopLoop()
  glRenderer?.dispose()
  glRenderer = null
  resizeObserver?.disconnect()
  themeObserver?.disconnect()
  document.removeEventListener('visibilitychange', onVisibilityChange)
  document.removeEventListener('fullscreenchange', syncFullscreenState)
  document.removeEventListener('webkitfullscreenchange', syncFullscreenState)
  window.removeEventListener('keydown', onKeyDown)
  window.removeEventListener('message', onHostMessage)
  if (isFullscreen.value) {
    setDocumentScrollLock(false)
    notifyHostFullscreen(false)
  }
})
</script>

<template>
  <div class="flex flex-col gap-4">
    <p v-if="!edges.length" class="text-text-muted">
      累積有人物與標籤的觀看紀錄後，這裡會呈現你的 3D 影片宇宙。
    </p>

    <ul v-else-if="graph.nodes.length < 3" class="flex flex-col gap-3">
      <li
        v-for="edge in edges"
        :key="`${edge.person}:${edge.tag}`"
        class="flex justify-between gap-4 text-sm"
      >
        <span>{{ edge.person }} → {{ edge.tag }}</span>
        <span class="text-text-secondary">{{ durationLabel(edge.seconds) }}</span>
      </li>
    </ul>

    <template v-else>
      <!-- Full-Width Cinema 3D Cosmic Observatory with Floating Glass UI -->
      <div
        ref="containerRef"
        class="universe-stage relative w-full overflow-hidden"
        :class="
          isFullscreen
            ? 'universe-stage-fullscreen'
            : 'h-[70vh] min-h-[560px] max-h-[840px] rounded-2xl border border-[var(--border-color)]'
        "
      >
        <canvas
          ref="canvasRef"
          class="h-full w-full touch-none"
          :class="
            isPanning
              ? 'cursor-move'
              : isDragging
                ? 'cursor-grabbing'
                : hoveredKey || hoveredLinkKey
                  ? 'cursor-pointer'
                  : 'cursor-grab'
          "
          aria-label="3D 星體階級影片宇宙圖"
          @pointerdown="onPointerDown"
          @pointermove="onPointerMove"
          @pointerup="onPointerUp"
          @pointercancel="onPointerUp"
          @mousedown.middle.prevent
          @auxclick.prevent
          @mouseleave="
            () => {
              hoveredKey = ''
              hoveredLinkKey = ''
            }
          "
          @wheel.prevent="onWheel"
        />
        <canvas ref="glCanvasRef" class="pointer-events-none absolute inset-0 h-full w-full" />
        <canvas ref="fgCanvasRef" class="pointer-events-none absolute inset-0 h-full w-full" />

        <!-- Top-Left Floating Glass Legend, Mode Switcher & LOD Pill -->
        <div
          class="universe-glass absolute top-4 left-4 z-10 flex flex-wrap items-center gap-3 rounded-xl px-3 py-2 text-xs backdrop-blur-md transition-opacity duration-200"
          :class="capturePhase !== 'idle' ? 'pointer-events-none opacity-0' : ''"
        >
          <div class="flex items-center gap-1 rounded-lg bg-black/25 p-0.5">
            <button
              v-for="m in VALID_MODES"
              :key="m"
              type="button"
              data-liquid-glass="off"
              class="rounded-md px-2 py-0.5 text-[11px] font-medium transition-colors duration-150"
              :style="
                visualMode === m
                  ? {
                      backgroundColor: 'var(--universe-core-star)',
                      color: 'var(--universe-bg-edge)',
                    }
                  : { color: 'var(--universe-text-muted)' }
              "
              @click="visualMode = m"
            >
              {{ MODE_LABELS[m] }}
            </button>
          </div>
          <span class="pointer-events-none flex items-center gap-1.5 font-medium">
            <span
              class="h-2.5 w-2.5 rounded-full"
              style="background-color: var(--universe-core-star)"
            />
            <span>核心恆星</span>
          </span>
          <span class="pointer-events-none flex items-center gap-1.5 font-medium">
            <span class="h-2.5 w-2.5 rounded-full" style="background-color: var(--universe-star)" />
            <span>人物恆星</span>
          </span>
          <span class="pointer-events-none flex items-center gap-1.5 font-medium">
            <span
              class="h-2.5 w-2.5 rounded-full"
              style="background-color: var(--universe-planet)"
            />
            <span>標籤行星</span>
          </span>
          <span class="pointer-events-none flex items-center gap-1.5 font-medium">
            <span
              class="h-2 w-2 rounded-full"
              style="background-color: var(--universe-satellite)"
            />
            <span>影片衛星</span>
          </span>
          <span
            class="pointer-events-none border-l border-white/15 pl-3 text-[11px]"
            style="color: var(--universe-text-muted)"
          >
            {{ lodLabel }}
          </span>
        </div>

        <!-- Bottom-Left Floating Glass Stats -->
        <div
          class="universe-glass pointer-events-none absolute bottom-4 left-4 z-10 hidden rounded-xl px-3 py-1.5 text-[11px] backdrop-blur-md transition-opacity duration-200 sm:block"
          :class="capturePhase !== 'idle' ? 'opacity-0' : ''"
          style="color: var(--universe-text-muted)"
        >
          {{ graph.counts.people }} 恆星 · {{ graph.counts.tags }} 行星 ·
          {{ graph.counts.satellites }} 衛星 · 左鍵旋轉 / 按住滾輪平移 / 滾輪縮放
        </div>

        <!-- Bottom-Right Floating Glass Control Dock -->
        <div
          class="universe-glass absolute right-4 bottom-4 z-10 flex flex-wrap items-center gap-1.5 rounded-xl px-2.5 py-1.5 text-xs backdrop-blur-md transition-opacity duration-200"
          :class="capturePhase !== 'idle' ? 'pointer-events-none opacity-0' : ''"
        >
          <button
            type="button"
            data-liquid-glass="off"
            class="universe-btn flex items-center gap-1 rounded-lg px-2.5 py-1 text-xs font-medium"
            @click="autoRotate = !autoRotate"
          >
            <svg v-if="autoRotate" class="h-3 w-3" viewBox="0 0 24 24" fill="currentColor">
              <rect x="6" y="5" width="4" height="14" />
              <rect x="14" y="5" width="4" height="14" />
            </svg>
            <svg v-else class="h-3 w-3" viewBox="0 0 24 24" fill="currentColor">
              <polygon points="6,4 20,12 6,20" />
            </svg>
            <span>{{ autoRotate ? '暫停' : '旋轉' }}</span>
          </button>

          <label
            class="flex items-center gap-1.5 px-2 text-[11px]"
            style="color: var(--universe-text-muted)"
          >
            <span>上限</span>
            <input
              v-model.number="nodeLimit"
              type="range"
              min="6"
              max="80"
              step="2"
              class="w-16 accent-accent-primary"
              aria-label="星體數量上限"
            />
            <span class="w-5 text-right font-semibold" style="color: var(--universe-text)">{{
              nodeLimit
            }}</span>
          </label>

          <button
            type="button"
            data-liquid-glass="off"
            class="universe-btn rounded-lg px-2 py-1 text-xs font-medium"
            aria-label="縮小星圖"
            @click="
              () => {
                flyTarget = null
                zoom = Math.max(0.35, Math.round(zoom * 0.83 * 100) / 100)
              }
            "
          >
            −
          </button>
          <button
            type="button"
            data-liquid-glass="off"
            class="universe-btn rounded-lg px-2 py-1 text-xs font-medium"
            aria-label="放大星圖"
            @click="
              () => {
                flyTarget = null
                zoom = Math.min(12.0, Math.round(zoom * 1.24 * 100) / 100)
              }
            "
          >
            +
          </button>
          <button
            type="button"
            data-liquid-glass="off"
            class="universe-btn rounded-lg px-2.5 py-1 text-xs font-medium"
            @click="resetView"
          >
            重設
          </button>
          <button
            type="button"
            data-liquid-glass="off"
            class="universe-btn flex items-center gap-1 rounded-lg px-2 py-1 text-xs font-medium"
            :aria-label="isFullscreen ? '退出全螢幕' : '全螢幕'"
            :title="isFullscreen ? '退出全螢幕 (Esc)' : '全螢幕'"
            @click="toggleFullscreen"
          >
            <svg
              v-if="isFullscreen"
              class="h-3.5 w-3.5"
              viewBox="0 0 24 24"
              fill="none"
              stroke="currentColor"
              stroke-width="2"
            >
              <path
                d="M8 3v3a2 2 0 01-2 2H3m18 0h-3a2 2 0 01-2-2V3m0 18v-3a2 2 0 012-2h3M3 16h3a2 2 0 012 2v3"
              />
            </svg>
            <svg
              v-else
              class="h-3.5 w-3.5"
              viewBox="0 0 24 24"
              fill="none"
              stroke="currentColor"
              stroke-width="2"
            >
              <path
                d="M8 3H5a2 2 0 00-2 2v3m18 0V5a2 2 0 00-2-2h-3m0 18h3a2 2 0 002-2v-3M3 16v3a2 2 0 002 2h3"
              />
            </svg>
          </button>
        </div>

        <!-- Top-Right Floating HUD Inspector -->
        <aside
          v-if="activeNode"
          class="universe-hud universe-glass absolute top-4 right-4 z-10 flex max-h-[calc(100%-5rem)] max-w-[calc(100%-2rem)] flex-col gap-3.5 overflow-y-auto overflow-x-hidden rounded-2xl p-5 shadow-lg backdrop-blur-md transition-opacity duration-200"
          :class="[
            isFullscreen ? 'w-[440px]' : 'w-96',
            capturePhase !== 'idle' ? 'pointer-events-none opacity-0' : '',
          ]"
        >
          <div class="flex items-start justify-between gap-3">
            <div class="flex flex-col gap-1.5">
              <span
                class="inline-flex w-fit items-center rounded-full px-3 py-1 text-xs font-semibold"
                :style="{
                  backgroundColor:
                    activeNode.tier === 'core-star'
                      ? 'var(--universe-core-star)'
                      : activeNode.tier === 'star'
                        ? 'var(--universe-star)'
                        : activeNode.tier === 'planet'
                          ? 'var(--universe-planet)'
                          : 'var(--universe-satellite)',
                  color: 'var(--universe-bg-edge)',
                }"
              >
                {{
                  activeNode.tier === 'core-star'
                    ? '核心恆星 · 人物'
                    : activeNode.tier === 'star'
                      ? '恆星 · 人物'
                      : activeNode.tier === 'planet'
                        ? '行星 · 標籤'
                        : '衛星 · 影片'
                }}
              </span>
              <h3 class="text-xl font-bold">{{ activeNode.name }}</h3>
              <p class="text-sm" style="color: var(--universe-text-muted)">
                累計觀看 {{ durationLabel(activeNode.seconds) }}
              </p>
            </div>
            <button
              v-if="focusedKey"
              type="button"
              data-liquid-glass="off"
              class="universe-btn shrink-0 rounded-lg px-3 py-1.5 text-xs font-medium"
              @click="resetView"
            >
              返回
            </button>
          </div>

          <template v-if="activeNode.tier === 'satellite'">
            <p class="text-sm" style="color: var(--universe-text-muted)">
              所屬星體：{{ activeNode.parentName }}
            </p>
            <button
              type="button"
              data-liquid-glass="off"
              class="rounded-xl px-3.5 py-2.5 text-sm font-semibold"
              style="background-color: var(--universe-core-star); color: var(--universe-bg-edge)"
              @click="triggerSatelliteCapture(activeNode)"
            >
              站內播放此影片
            </button>
          </template>

          <template v-else>
            <p
              class="border-t border-white/10 pt-3 text-xs font-medium"
              style="color: var(--universe-text-muted)"
            >
              {{
                activeNode.kind === 'person' ? '最常與此人物一起出現的標籤' : '最常出現此標籤的人物'
              }}
            </p>
            <div class="flex flex-col gap-2">
              <button
                v-for="nb in activeNeighbors.slice(0, 6)"
                :key="nb.key"
                type="button"
                data-liquid-glass="off"
                class="universe-hud-row flex w-full flex-col gap-1.5 rounded-xl p-3 text-left transition-colors duration-150"
                @click="focusNodeByKey(nb.key)"
              >
                <div class="flex w-full items-center justify-between gap-2 text-sm">
                  <span
                    class="min-w-0 truncate font-semibold"
                    style="color: var(--universe-text)"
                    >{{ nb.name }}</span
                  >
                  <span class="shrink-0" style="color: var(--universe-text-muted)">
                    {{ durationLabel(nb.seconds) }}
                  </span>
                </div>
                <div class="h-1.5 w-full overflow-hidden rounded-full bg-white/10">
                  <div
                    class="h-full rounded-full"
                    :style="{
                      width: `${Math.min(100, Math.max(6, nb.sharePct))}%`,
                      backgroundColor:
                        nb.kind === 'person' ? 'var(--universe-star)' : 'var(--universe-planet)',
                    }"
                  />
                </div>
              </button>
            </div>

            <div v-if="activeSatellitesForNode.length" class="border-t border-white/10 pt-3">
              <p class="mb-2 text-xs font-medium" style="color: var(--universe-text-muted)">
                繞行影片衛星
              </p>
              <div class="flex flex-col gap-2">
                <button
                  v-for="sat in activeSatellitesForNode"
                  :key="sat.key"
                  type="button"
                  data-liquid-glass="off"
                  class="universe-hud-row flex w-full items-center justify-between gap-2 rounded-xl px-3 py-2.5 text-left text-sm"
                  @click="triggerSatelliteCapture(sat)"
                >
                  <span class="min-w-0 truncate font-medium" style="color: var(--universe-text)">{{
                    sat.name
                  }}</span>
                  <span class="shrink-0 font-semibold" style="color: var(--universe-core-star)"
                    >播放</span
                  >
                </button>
              </div>
            </div>
          </template>
        </aside>
      </div>

      <Teleport :to="blackoutTeleportTarget">
        <div
          v-if="capturePhase !== 'idle'"
          class="pointer-events-none fixed inset-0 z-[2147483646] bg-black"
          :style="{ opacity: captureDarkness }"
        />
      </Teleport>

      <!-- Horizontal Top Pairings Strip Below Canvas -->
      <div v-if="graph.topPairings.length" class="flex flex-col gap-2.5">
        <div class="flex flex-wrap items-baseline justify-between gap-2">
          <h3 class="text-sm font-bold text-text-primary">最強關聯組合</h3>
          <p class="text-xs text-text-muted">點選組合或星體，鏡頭將平滑飛往該星系並點亮關聯光流</p>
        </div>
        <div class="grid gap-3 sm:grid-cols-2 lg:grid-cols-5">
          <button
            v-for="pair in graph.topPairings"
            :key="`${pair.person}:${pair.tag}`"
            type="button"
            class="flex flex-col gap-1.5 rounded-xl border border-[var(--border-color)] bg-bg-primary p-3 text-left transition-colors duration-150 hover:border-accent-primary"
            @click="focusNodeByKey(`person:${pair.person}`)"
          >
            <div class="flex items-center justify-between gap-2 text-xs">
              <span class="truncate font-semibold text-text-primary">
                {{ pair.person }} · {{ pair.tag }}
              </span>
              <span class="shrink-0 text-text-secondary">{{ durationLabel(pair.seconds) }}</span>
            </div>
            <div class="h-1.5 w-full overflow-hidden rounded-full bg-bg-secondary">
              <div
                class="h-full rounded-full"
                style="background-color: var(--universe-core-star)"
                :style="{
                  width: `${Math.min(100, Math.max(8, (pair.seconds / maxPairingSeconds) * 100))}%`,
                }"
              />
            </div>
          </button>
        </div>
      </div>
    </template>
  </div>
</template>

<style scoped>
.universe-glass {
  background-color: color-mix(in srgb, var(--universe-bg-edge) 74%, transparent);
  border: 1px solid color-mix(in srgb, var(--universe-text) 14%, transparent);
  color: var(--universe-text);
}
.universe-btn {
  background-color: color-mix(in srgb, var(--universe-bg-center) 70%, transparent);
  border: 1px solid color-mix(in srgb, var(--universe-text) 16%, transparent);
  color: var(--universe-text) !important;
  transition:
    border-color 150ms ease,
    background-color 150ms ease;
}
.universe-btn span,
.universe-btn svg {
  color: var(--universe-text) !important;
}
.universe-btn:hover {
  border-color: color-mix(in srgb, var(--universe-core-star) 65%, transparent);
  background-color: color-mix(in srgb, var(--universe-bg-center) 95%, transparent);
}
.universe-hud {
  scrollbar-width: thin;
  scrollbar-color: color-mix(in srgb, var(--universe-text-muted) 35%, transparent) transparent;
}
.universe-hud::-webkit-scrollbar {
  width: 5px;
  height: 0;
}
.universe-hud::-webkit-scrollbar-track {
  background: transparent;
}
.universe-hud::-webkit-scrollbar-thumb {
  background: color-mix(in srgb, var(--universe-text-muted) 35%, transparent);
  border-radius: 9999px;
}
.universe-hud-row {
  background: color-mix(in srgb, var(--universe-bg-center) 78%, transparent);
  border: 1px solid color-mix(in srgb, var(--universe-text) 16%, transparent);
  color: var(--universe-text);
}
.universe-hud-row:hover {
  border-color: color-mix(in srgb, var(--universe-core-star) 65%, transparent);
  background: color-mix(in srgb, var(--universe-bg-center) 94%, transparent);
}
.universe-stage:fullscreen,
.universe-stage:-webkit-full-screen,
.universe-stage-fullscreen {
  position: fixed !important;
  inset: 0 !important;
  z-index: 2147483647 !important;
  width: 100vw !important;
  height: 100vh !important;
  max-width: none !important;
  max-height: none !important;
  min-height: 0 !important;
  border-radius: 0 !important;
  border: 0 !important;
  margin: 0 !important;
  background-color: var(--universe-bg-edge);
}
</style>
