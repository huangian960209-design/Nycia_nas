import assert from 'node:assert/strict'
import test from 'node:test'
import { getEventListeners } from 'node:events'

// Give each case its own singleton. Only the browser/driver boundary is simulated.
async function setup(t, { parallel = true, linked = true } = {}) {
  const api = await import(`../src/lib/liquid-glass/upstream/engine.ts?case=${t.name}`)
  const frames = []
  const state = { ready: false, lost: false, queries: [], links: 0 }
  const shaders = new Set()
  const programs = new Set()
  const fences = new Set()
  const allocate = (set) => {
    const resource = {}
    set.add(resource)
    return resource
  }
  const noop = () => {}
  const gl = {
    LINK_STATUS: 35714,
    SYNC_GPU_COMMANDS_COMPLETE: 37143,
    ALREADY_SIGNALED: 37146,
    TIMEOUT_EXPIRED: 37147,
    CONDITION_SATISFIED: 37148,
    WAIT_FAILED: 37149,
    getExtension: (name) =>
      parallel && name === 'KHR_parallel_shader_compile' ? { COMPLETION_STATUS_KHR: 37297 } : null,
    createShader: () => allocate(shaders),
    createProgram: () => allocate(programs),
    deleteShader: (s) => shaders.delete(s),
    deleteProgram: (p) => programs.delete(p),
    isContextLost: () => state.lost,
    shaderSource: noop,
    compileShader: noop,
    attachShader: noop,
    linkProgram: () => state.links++,
    flush: noop,
    getShaderParameter: () => true,
    getProgramParameter: (_, parameter) => {
      state.queries.push(parameter)
      return parameter === gl.LINK_STATUS ? linked : state.ready
    },
    fenceSync: () => allocate(fences),
    clientWaitSync: (sync, flags, timeout) => {
      assert.ok(fences.has(sync))
      assert.equal(flags, 0)
      assert.equal(timeout, 0)
      return state.ready ? gl.CONDITION_SATISFIED : gl.TIMEOUT_EXPIRED
    },
    deleteSync: (sync) => fences.delete(sync),
    getAttribLocation: () => 0,
    getUniformLocation: () => ({}),
    createTexture: () => ({}),
    createBuffer: () => ({}),
  }
  for (const method of [
    'useProgram',
    'bindBuffer',
    'bufferData',
    'enableVertexAttribArray',
    'vertexAttribPointer',
    'bindTexture',
    'texImage2D',
    'texParameteri',
    'generateMipmap',
    'activeTexture',
    'pixelStorei',
    'uniform1i',
  ]) {
    gl[method] = noop
  }
  const canvas = new EventTarget()
  canvas.getContext = (kind) => (kind === 'webgl2' ? gl : {})
  const browser = {
    document: Object.assign(new EventTarget(), {
      createElement: () => canvas,
      documentElement: new EventTarget(),
      body: {},
    }),
    window: Object.assign(new EventTarget(), { matchMedia: () => new EventTarget() }),
    Node: EventTarget,
    Element: EventTarget,
    getComputedStyle: (el) => el.style,
    MutationObserver: class {
      observe() {}
      disconnect() {}
    },
    requestAnimationFrame: (cb) => frames.push(cb),
  }
  Object.assign(globalThis, browser)
  t.after(() => {
    for (const key of Object.keys(browser)) delete globalThis[key]
  })
  const tick = async (now = performance.now()) => {
    for (const callback of frames.splice(0)) callback(now)
    await Promise.resolve()
  }
  return { api, tick, state, gl, shaders, programs, fences, frames, canvas }
}

test('losing a running context releases global handlers before a retry', async (t) => {
  const { api, tick, state, canvas } = await setup(t)
  state.ready = true
  const ready = api.warmupGlassEngine()
  await tick()
  assert.equal(await ready, true)
  canvas.dispatchEvent(new Event('webglcontextlost'))
  assert.equal(api.getGlassEngine(), null)
  for (const name of ['pointermove', 'pointerup', 'keydown', 'resize', 'blur']) {
    assert.equal(getEventListeners(window, name).length, 0, name)
  }
  assert.equal(getEventListeners(document, 'visibilitychange').length, 0)
  assert.equal(getEventListeners(document.documentElement, 'pointerleave').length, 0)
})

for (const reason of ['blur', 'visibilitychange']) {
  test(`a missing pointer release does not leave glass pulled after ${reason}`, async (t) => {
    const { api, tick, state, frames } = await setup(t)
    state.ready = true
    const ready = api.warmupGlassEngine()
    await tick()
    assert.equal(await ready, true)
    const engine = api.getGlassEngine()
    const host = Object.assign(new EventTarget(), {
      style: {},
      offsetWidth: 80,
      offsetHeight: 42,
      getBoundingClientRect: () => ({ left: 0, top: 0, width: 80, height: 42 }),
      matches: () => false,
      closest: () => null,
      contains: (node) => node === host,
    })
    let pressed = true
    const view = {
      host,
      visible: false,
      button: true,
      pull: true,
      step: () => false,
      cancelInteraction() {
        pressed = false
      },
    }
    engine.add(view)
    const pointer = (type, clientX) => {
      const event = Object.assign(new Event(type), {
        button: 0,
        pointerId: 1,
        clientX,
        clientY: 20,
      })
      Object.defineProperty(event, 'target', { value: host })
      window.dispatchEvent(event)
    }
    pointer('pointerdown', 30)
    pointer('pointermove', 155)
    for (let i = 1; i <= 20; i++) await tick(i * 16)
    assert.equal(view.held, true)
    assert.ok(host.style.translate)
    assert.equal(engine.lit(view), true)
    if (reason === 'blur') window.dispatchEvent(new Event('blur'))
    else {
      document.hidden = true
      document.dispatchEvent(new Event('visibilitychange'))
      document.hidden = false
      document.dispatchEvent(new Event('visibilitychange'))
    }
    for (let i = 21; i <= 220; i++) await tick(i * 16)
    assert.equal(view.held, false)
    assert.equal(pressed, false)
    assert.equal(engine.lit(view), false)
    assert.equal(host.style.translate, '')
    assert.equal(host.style.scale, '')
    assert.equal(frames.length, 0)
    engine.remove(view)
  })
}

test('an empty engine ignores pointer motion and wakes for a driver or a new surface', async (t) => {
  const { api, tick, state, frames } = await setup(t)
  state.ready = true
  const ready = api.warmupGlassEngine()
  await tick()
  assert.equal(await ready, true)
  const engine = api.getGlassEngine()
  let steps = 0
  const view = {
    visible: false,
    button: true,
    step() {
      steps++
      return false
    },
  }
  engine.add(view)
  await tick()
  assert.equal(steps, 1)
  engine.remove(view)
  await tick()
  assert.equal(frames.length, 0)
  window.dispatchEvent(Object.assign(new Event('pointermove'), { pointerType: 'mouse' }))
  assert.equal(frames.length, 0)

  let driven = 0
  engine.drive(() => ++driven < 2)
  await tick()
  await tick()
  assert.equal(driven, 2)
  assert.equal(frames.length, 0)
  engine.add(view)
  await tick()
  assert.equal(steps, 2)
  engine.remove(view)
  await tick()
  assert.equal(frames.length, 0)
})

for (const parallel of [true, false]) {
  const signal = parallel ? 'KHR completion' : 'a WebGL2 fence'
  test(`glass waits for ${signal} before reading LINK_STATUS`, async (t) => {
    const { api, tick, state, gl, fences, frames } = await setup(t, { parallel })
    api.getGlassEngine()
    assert.ok(!state.queries.includes(gl.LINK_STATUS))
    const ready = api.warmupGlassEngine()
    assert.equal(ready, api.warmupGlassEngine())
    await tick()
    assert.equal(api.getGlassEngine(), null)
    assert.equal(state.links, 1)
    assert.ok(!state.queries.includes(gl.LINK_STATUS))
    assert.equal(fences.size, parallel ? 0 : 1)
    state.ready = true
    await tick()
    assert.equal(await ready, true)
    assert.ok(state.queries.includes(gl.LINK_STATUS))
    assert.equal(typeof api.getGlassEngine()?.add, 'function')
    assert.equal(await api.warmupGlassEngine(), true)
    assert.equal(state.links, 1)
    assert.equal(frames.length, 0)
    assert.equal(fences.size, 0)
  })
}

test('a later enable can retry a warmup interrupted by context loss', async (t) => {
  const { api, tick, state } = await setup(t)
  state.lost = true
  const failed = api.warmupGlassEngine()
  await tick()
  assert.equal(await failed, false)
  state.lost = false
  state.ready = true
  const retry = api.warmupGlassEngine()
  await tick()
  assert.equal(await retry, true)
  assert.equal(state.links, 2)
})

for (const lost of [true, false]) {
  const reason = lost ? 'context loss' : 'link failure'
  test(`glass releases the pending program on ${reason}`, async (t) => {
    const { api, tick, state, gl, shaders, programs, fences, frames } = await setup(t, {
      linked: false,
      parallel: !lost,
    })
    const ready = api.warmupGlassEngine()
    state.lost = lost
    state.ready = !lost
    await tick()
    assert.equal(await ready, false)
    assert.equal(api.getGlassEngine(), null)
    assert.equal(state.queries.includes(gl.LINK_STATUS), !lost)
    assert.equal(shaders.size + programs.size + fences.size, 0)
    assert.equal(frames.length, 0)
  })
}
