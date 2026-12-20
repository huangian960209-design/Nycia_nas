const api = window.nassavDesktop
const setupPanel = document.querySelector('#setup-panel')
const progressPanel = document.querySelector('#progress-panel')
const setupForm = document.querySelector('#setup-form')
const videoDirInput = document.querySelector('#video-dir')
const operatorUsernameInput = document.querySelector('#operator-username')
const passwordInput = document.querySelector('#password')
const browseButton = document.querySelector('#browse-button')
const importExisting = document.querySelector('#import-existing')
const dataRootBlock = document.querySelector('#data-root-block')
const dataRootInput = document.querySelector('#data-root')
const browseDataButton = document.querySelector('#browse-data-button')
const passwordHint = document.querySelector('#password-hint')
const setupError = document.querySelector('#setup-error')
const progressMessage = document.querySelector('#progress-message')
const startupError = document.querySelector('#startup-error')
const startupErrorMessage = document.querySelector('#startup-error-message')
const retryButton = document.querySelector('#retry-button')
const logsButton = document.querySelector('#logs-button')
const logsError = document.querySelector('#logs-error')
const progressTitle = document.querySelector('#progress-title')
const progressCount = document.querySelector('#progress-count')
const progressBar = document.querySelector('#startup-progress')
const progressFill = document.querySelector('#progress-fill')
const emblemStage = document.querySelector('#emblem-stage')
const emblemCode = document.querySelector('#emblem-code')
const morphOuter = document.querySelector('#morph-outer')
const morphInner = document.querySelector('#morph-inner')
const morphLinks = document.querySelector('#morph-links')
const morphNodes = [
  document.querySelector('#morph-node-0'),
  document.querySelector('#morph-node-1'),
  document.querySelector('#morph-node-2'),
  document.querySelector('#morph-node-3'),
]
const stages = [...document.querySelectorAll('[data-stage]')]
const STAGE_CODES = {
  standby: 'SYS // STANDBY',
  configuration: 'SYS // ENV.PREP',
  runtime: 'SYS // RUNTIME.CHK',
  port: 'SYS // PORT.VERIFY',
  build: 'SYS // CORE.BOOT',
  health: 'SYS // HEALTH.SYNC',
  operator: 'SYS // AUTH.INIT',
  ready: 'SYS // ONLINE',
  error: 'SYS // FAULT.DETECTED',
}
let flashToggle = false
let activePhase = 'standby'
let speedBoost = 0
const icons = {
  waiting: '<circle cx="12" cy="12" r="7" />',
  running: '<circle class="spinner-track" cx="12" cy="12" r="8" /><path d="M12 4a8 8 0 0 1 8 8" />',
  complete: '<path d="m5 12 4 4L19 6" />',
  error: '<path d="m12 3 10 18H2L12 3Z" /><path d="M12 9v4m0 3v1" />',
}

for (const stage of stages) {
  const label = document.createElement('span')
  label.className = 'stage-label'
  label.textContent = stage.textContent
  const icon = document.createElement('span')
  icon.className = 'stage-icon'
  icon.setAttribute('aria-hidden', 'true')
  const status = document.createElement('span')
  status.className = 'stage-status'
  const detail = document.createElement('span')
  detail.className = 'stage-detail'
  stage.replaceChildren(icon, label, status, detail)
  setStage(stage, 'waiting')
}

function setStage(stage, state, message = '') {
  stage.className = state
  stage.dataset.state = state
  stage.querySelector('.stage-icon').innerHTML =
    `<svg class="w-4 h-4" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="1.8" stroke-linecap="round" stroke-linejoin="round">${icons[state]}</svg>`
  stage.querySelector('.stage-status').textContent = {
    waiting: '等待中',
    running: '處理中',
    complete: '已完成',
    error: '失敗',
  }[state]
  stage.querySelector('.stage-detail').textContent = message
  if (state === 'running') stage.setAttribute('aria-current', 'step')
  else stage.removeAttribute('aria-current')
}

function setEmblemPhase(phase, pulse = false) {
  const nextPhase = Object.prototype.hasOwnProperty.call(STAGE_CODES, phase) ? phase : 'standby'
  const changed = nextPhase !== activePhase
  activePhase = nextPhase
  if (emblemStage) {
    emblemStage.dataset.phase = nextPhase
    if (pulse || (changed && nextPhase !== 'standby')) {
      flashToggle = !flashToggle
      emblemStage.dataset.flash = flashToggle ? 'a' : 'b'
      speedBoost = Math.min(2.2, speedBoost + 1.35)
    }
  }
  if (emblemCode) {
    emblemCode.textContent = STAGE_CODES[nextPhase]
  }
}

function resetProgress() {
  for (const stage of stages) setStage(stage, 'waiting')
  startupError.classList.add('hidden')
  logsError.textContent = ''
  document.body.classList.remove('launch-ready')
  setEmblemPhase('standby', false)
  updateProgress()
}

function updateProgress() {
  const completed = stages.filter((stage) => stage.dataset.state === 'complete').length
  progressCount.textContent = `${completed} / ${stages.length} 階段`
  progressBar.setAttribute('aria-valuenow', String(completed))
  progressFill.style.width = `${(completed / stages.length) * 100}%`
}

api.onSetupRequired(() => {
  setupPanel.classList.remove('hidden')
  progressPanel.classList.add('hidden')
  document.body.classList.add('setup-mode')
  passwordInput.focus()
})

api.onProgress((progress) => {
  document.body.classList.remove('setup-mode')
  if (progress.stage === 'configuration' && progress.state === 'running') resetProgress()
  setupPanel.classList.add('hidden')
  progressPanel.classList.remove('hidden')
  progressMessage.textContent = progress.message
  const stage =
    stages.find((item) => item.dataset.stage === progress.stage) ??
    (progress.state === 'error' ? stages.find((item) => item.dataset.state === 'running') : null)
  if (stage) {
    setStage(stage, progress.state, progress.message)
  }
  const nextPhase = progress.state === 'error' ? 'error' : progress.stage
  setEmblemPhase(nextPhase, progress.state === 'complete')
  updateProgress()
  progressTitle.textContent =
    progress.state === 'error'
      ? '啟動遇到問題'
      : progress.stage === 'ready'
        ? '系統已就緒'
        : '正在初始化系統'
  if (progress.state === 'error') {
    startupErrorMessage.textContent = progress.message
    startupError.classList.remove('hidden')
  } else {
    startupError.classList.add('hidden')
  }
})

api.onLaunchReady(() => document.body.classList.add('launch-ready'))

browseButton.addEventListener('click', async () => {
  const selected = await api.selectVideoDirectory()
  if (selected) {
    videoDirInput.value = selected
  }
})

function syncImportMode() {
  const importing = importExisting.checked
  dataRootBlock.classList.toggle('hidden', !importing)
  passwordHint.classList.toggle('hidden', !importing)
  passwordInput.required = false
  if (!importing) {
    dataRootInput.value = ''
  }
}

importExisting.addEventListener('change', syncImportMode)

browseDataButton.addEventListener('click', async () => {
  const selected = await api.selectDataDirectory()
  if (selected) {
    dataRootInput.value = selected
  }
})

setupForm.addEventListener('submit', async (event) => {
  event.preventDefault()
  setupError.textContent = ''
  const importing = importExisting.checked
  if (importing && !dataRootInput.value.trim()) {
    setupError.textContent = '請選擇既有資料目錄。'
    return
  }
  if (passwordInput.value && passwordInput.value.length < 8) {
    setupError.textContent = '管理員密碼至少需要 8 個字元。'
    return
  }
  const submitButton = setupForm.querySelector('[type="submit"]')
  submitButton.disabled = true
  try {
    await api.submitSetup({
      videoDir: videoDirInput.value,
      operatorUsername: operatorUsernameInput ? operatorUsernameInput.value.trim() : '',
      password: passwordInput.value,
      dataRoot: importing ? dataRootInput.value : null,
    })
  } catch (error) {
    setupError.textContent = error instanceof Error ? error.message : String(error)
  } finally {
    submitButton.disabled = false
  }
})

retryButton.addEventListener('click', async () => {
  retryButton.disabled = true
  startupError.classList.add('hidden')
  try {
    await api.retry()
  } catch (error) {
    startupErrorMessage.textContent = error instanceof Error ? error.message : String(error)
    startupError.classList.remove('hidden')
  } finally {
    retryButton.disabled = false
  }
})

logsButton.addEventListener('click', async () => {
  logsButton.disabled = true
  logsError.textContent = ''
  try {
    await api.openLogs()
  } catch (error) {
    logsError.textContent = error instanceof Error ? error.message : String(error)
  } finally {
    logsButton.disabled = false
  }
})

// Continuous 12-vertex SVG morphing engine (guarded for headless tests)
if (typeof window.requestAnimationFrame === 'function' && morphOuter && morphInner && morphLinks) {
  const MORPH_SHAPES = [
    // 0. Shield / A-Frame Crest (12 vertices)
    [
      [100, 44],
      [124, 52],
      [142, 78],
      [152, 108],
      [144, 134],
      [120, 146],
      [100, 140],
      [80, 146],
      [56, 134],
      [48, 108],
      [58, 78],
      [76, 52],
    ],
    // 1. Precision Diamond (12 collinear vertices)
    [
      [100, 42],
      [119, 61],
      [139, 81],
      [158, 100],
      [139, 119],
      [119, 139],
      [100, 158],
      [81, 139],
      [61, 119],
      [42, 100],
      [61, 81],
      [81, 61],
    ],
    // 2. Orbital Seal (12-gon circle, r = 52)
    Array.from({ length: 12 }, (_, i) => {
      const a = (i * Math.PI) / 6 - Math.PI / 2
      return [100 + Math.cos(a) * 52, 100 + Math.sin(a) * 52]
    }),
    // 3. Kinetic Star Lattice (12 alternating outer/inner vertices)
    Array.from({ length: 12 }, (_, i) => {
      const a = (i * Math.PI) / 6 - Math.PI / 2
      const r = i % 2 === 0 ? 56 : 31
      return [100 + Math.cos(a) * r, 100 + Math.sin(a) * r]
    }),
  ]

  const easeInOutQuart = (t) => (t < 0.5 ? 8 * t * t * t * t : 1 - Math.pow(-2 * t + 2, 4) / 2)

  const sampleMorphPoints = (phaseFloat, scale, angleRad) => {
    const count = MORPH_SHAPES.length
    const wrapped = ((phaseFloat % count) + count) % count
    const idxA = Math.floor(wrapped)
    const idxB = (idxA + 1) % count
    const rawT = wrapped - idxA
    // 26% hold at each silhouette, 74% smooth glide
    const glideT = rawT < 0.26 ? 0 : easeInOutQuart((rawT - 0.26) / 0.74)
    const shapeA = MORPH_SHAPES[idxA]
    const shapeB = MORPH_SHAPES[idxB]
    const cos = Math.cos(angleRad)
    const sin = Math.sin(angleRad)
    return shapeA.map((ptA, i) => {
      const ptB = shapeB[i]
      const x = (ptA[0] + (ptB[0] - ptA[0]) * glideT - 100) * scale
      const y = (ptA[1] + (ptB[1] - ptA[1]) * glideT - 100) * scale
      return [100 + x * cos - y * sin, 100 + x * sin + y * cos]
    })
  }

  const buildClosedPath = (pts) =>
    pts.map((p, i) => `${i === 0 ? 'M' : 'L'}${p[0].toFixed(1)} ${p[1].toFixed(1)}`).join(' ') +
    ' Z'

  const renderMorphFrame = (phaseFloat, angleRad) => {
    const outerPts = sampleMorphPoints(phaseFloat, 1, angleRad)
    const innerPts = sampleMorphPoints(phaseFloat - 0.22, 0.72, -angleRad * 0.65)
    morphOuter.setAttribute('d', buildClosedPath(outerPts))
    morphInner.setAttribute('d', buildClosedPath(innerPts))
    const linkSegments = []
    for (let i = 0; i < 4; i++) {
      const idx = i * 3
      const o = outerPts[idx]
      const inn = innerPts[idx]
      linkSegments.push(
        `M${o[0].toFixed(1)} ${o[1].toFixed(1)} L${inn[0].toFixed(1)} ${inn[1].toFixed(1)}`
      )
      const node = morphNodes[i]
      if (node) {
        node.setAttribute('cx', o[0].toFixed(1))
        node.setAttribute('cy', o[1].toFixed(1))
      }
    }
    morphLinks.setAttribute('d', linkSegments.join(' '))
  }

  const reducedMotion =
    typeof window.matchMedia === 'function' &&
    window.matchMedia('(prefers-reduced-motion: reduce)').matches

  if (reducedMotion) {
    renderMorphFrame(2, 0)
  } else {
    let morphPhase = 0
    let morphAngle = 0
    let lastTs = null
    const tick = (ts) => {
      const dt = lastTs === null ? 0.016 : Math.min(0.05, (ts - lastTs) / 1000)
      lastTs = ts
      speedBoost *= Math.exp(-3.2 * dt)
      if (activePhase === 'error') {
        speedBoost = 0
      } else if (activePhase === 'ready') {
        const target = Math.round((morphPhase - 2) / 4) * 4 + 2
        morphPhase += (target - morphPhase) * Math.min(1, dt * 6)
        morphAngle += dt * 0.12
      } else {
        const baseRate = 0.76 + speedBoost
        morphPhase += dt * baseRate
        morphAngle += dt * (0.28 + speedBoost * 0.35)
      }
      renderMorphFrame(morphPhase, morphAngle)
      window.requestAnimationFrame(tick)
    }
    window.requestAnimationFrame(tick)
  }
}
