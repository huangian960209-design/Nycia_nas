import assert from 'node:assert/strict'
import { test } from 'node:test'
import {
  buildUniverseGraph,
  computeAdaptiveZoom,
  computeArcControlPoint,
  computeCaptureEndZoom,
  computeCaptureTransitionFrame,
  computeFlyToAngles,
  computeSatellitePosition,
  detectLouvainCommunities,
  generateParallaxStarfield,
  getLodVisibility,
  hitTestFocusedLink,
  hitTestUniverseNode,
  projectPoint3D,
  resolveLabelCollisions,
  rotatePoint3D,
} from '../src/lib/insights-universe.js'

function makeSyntheticEdges(targetNodes) {
  const peopleCount = Math.max(3, Math.round(targetNodes * 0.35))
  const tagCount = Math.max(4, targetNodes - peopleCount)
  const clusterCount = Math.max(2, Math.min(10, Math.round(Math.sqrt(targetNodes / 4))))
  const edges = []

  for (let p = 0; p < peopleCount; p += 1) {
    const c = p % clusterCount
    for (let k = 0; k < 3; k += 1) {
      const t = (c * Math.floor(tagCount / clusterCount) + k) % tagCount
      edges.push({
        person: `Star-${p}`,
        tag: `Planet-${t}`,
        seconds: 500 - ((p * 17 + k * 31) % 350),
      })
    }
    if (p % 4 === 0) {
      const bridgeTag = (p * 7) % tagCount
      edges.push({ person: `Star-${p}`, tag: `Planet-${bridgeTag}`, seconds: 140 })
    }
  }
  return edges
}

function variance(arr) {
  const mean = arr.reduce((s, v) => s + v, 0) / Math.max(1, arr.length)
  return arr.reduce((s, v) => s + (v - mean) ** 2, 0) / Math.max(1, arr.length)
}

test('detectLouvainCommunities groups tightly connected nodes into ranked clusters', () => {
  const nodes = [
    { key: 'person:A', name: 'A', kind: 'person', seconds: 400 },
    { key: 'tag:T1', name: 'T1', kind: 'tag', seconds: 400 },
    { key: 'person:B', name: 'B', kind: 'person', seconds: 200 },
    { key: 'tag:T2', name: 'T2', kind: 'tag', seconds: 200 },
  ]
  const links = [
    { fromKey: 'person:A', toKey: 'tag:T1', seconds: 400 },
    { fromKey: 'person:B', toKey: 'tag:T2', seconds: 200 },
  ]
  const { communityByKey, clusters } = detectLouvainCommunities(nodes, links)
  assert.equal(clusters.length, 2)
  assert.equal(clusters[0].name, 'A星系')
  assert.equal(communityByKey.get('person:A'), communityByKey.get('tag:T1'))
  assert.notEqual(communityByKey.get('person:A'), communityByKey.get('person:B'))
})

test('spatial layout 3.0 is deterministic, unbounded, 3D-volumetric across 6 viewpoints, and preserves clustering', () => {
  const edges = makeSyntheticEdges(45)
  const g1 = buildUniverseGraph(edges, 45)
  const g2 = buildUniverseGraph(edges, 45)

  // 1. Determinism
  assert.deepEqual(
    g1.nodes.map((n) => [n.key, n.x, n.y, n.z]),
    g2.nodes.map((n) => [n.key, n.x, n.y, n.z])
  )

  // 2. True 3D XYZ variance (no planar collapse)
  const vx = variance(g1.nodes.map((n) => n.x))
  const vy = variance(g1.nodes.map((n) => n.y))
  const vz = variance(g1.nodes.map((n) => n.z))
  const minVar = Math.min(vx, vy, vz)
  const maxVar = Math.max(vx, vy, vz)
  assert.ok(minVar / maxVar >= 0.25, `3D variance too flat: x=${vx}, y=${vy}, z=${vz}`)

  // 3. Six distinct camera viewpoints check
  const viewpoints = [
    [0, 0],
    [0, Math.PI],
    [0, Math.PI / 2],
    [0, -Math.PI / 2],
    [Math.PI / 2, 0],
    [0.45, 0.75],
  ]
  for (const [rx, ry] of viewpoints) {
    const projected = g1.nodes.map((n) =>
      projectPoint3D(rotatePoint3D(n, rx, ry), 1200, 700, g1.adaptiveZoom)
    )
    const sxVar = variance(projected.map((p) => p.sx))
    const syVar = variance(projected.map((p) => p.sy))
    assert.ok(sxVar > 1000 && syVar > 500, `collapsed projection at (${rx}, ${ry})`)
  }

  // 4. Intra-cluster distance < inter-cluster distance
  let intraSum = 0
  let intraCount = 0
  let interSum = 0
  let interCount = 0
  for (let i = 0; i < g1.nodes.length; i += 1) {
    for (let j = i + 1; j < g1.nodes.length; j += 1) {
      const a = g1.nodes[i]
      const b = g1.nodes[j]
      const d = Math.hypot(a.x - b.x, a.y - b.y, a.z - b.z)
      if (a.communityId === b.communityId) {
        intraSum += d
        intraCount += 1
      } else {
        interSum += d
        interCount += 1
      }
    }
  }
  assert.ok(intraSum / Math.max(1, intraCount) < interSum / Math.max(1, interCount))
})

test('spatial layout scales cleanly to 30, 100, 300, and 1000 nodes with low overlap and no boundary clumping', () => {
  for (const count of [30, 100, 300, 1000]) {
    const edges = makeSyntheticEdges(count)
    const t0 = performance.now()
    const g = buildUniverseGraph(edges, count)
    const elapsedMs = performance.now() - t0

    assert.ok(elapsedMs < 1200, `${count} nodes took too long: ${elapsedMs.toFixed(1)}ms`)
    assert.ok(g.nodes.length >= Math.min(count, 20))
    for (const n of g.nodes) {
      assert.ok(Number.isFinite(n.x) && Number.isFinite(n.y) && Number.isFinite(n.z))
    }

    const vx = variance(g.nodes.map((n) => n.x))
    const vy = variance(g.nodes.map((n) => n.y))
    const vz = variance(g.nodes.map((n) => n.z))
    const ratio = Math.min(vx, vy, vz) / Math.max(vx, vy, vz)
    const minRatio = count <= 30 ? 0.1 : 0.18
    assert.ok(ratio >= minRatio, `${count} nodes ratio=${ratio.toFixed(3)}`)

    // Check overlap rate (dist < 0.08) on sample
    let overlaps = 0
    let pairs = 0
    const sample = g.nodes.slice(0, 150)
    for (let i = 0; i < sample.length; i += 1) {
      for (let j = i + 1; j < sample.length; j += 1) {
        pairs += 1
        const d = Math.hypot(
          sample[i].x - sample[j].x,
          sample[i].y - sample[j].y,
          sample[i].z - sample[j].z
        )
        if (d < 0.08) overlaps += 1
      }
    }
    assert.ok(
      overlaps / Math.max(1, pairs) < 0.02,
      `high overlap at ${count} nodes: ${overlaps}/${pairs}`
    )
  }
})

test('4-tier LOD modes, label collision detection, flyTo angles, pan projection, and starfield', () => {
  assert.equal(getLodVisibility(1.0, false, 'immersive').showMajorLabels, false)
  assert.equal(getLodVisibility(0.65, false, 'explore').showClusterNames, true)
  assert.equal(getLodVisibility(1.0, false, 'explore').showMajorLabels, true)
  assert.equal(getLodVisibility(1.3, false, 'explore').showAllPrimaryLabels, true)
  assert.equal(getLodVisibility(1.6, false, 'explore').showSatelliteLabels, true)
  assert.equal(getLodVisibility(0.8, false, 'analysis').showAllPrimaryLabels, true)
  assert.equal(computeAdaptiveZoom([]), 1.05)

  const satPos0 = computeSatellitePosition(
    { orbitRadius: 0.2, orbitSpeed: 1, orbitTilt: 0.2, orbitPhase: 0 },
    { x: 0, y: 0, z: 0 },
    0
  )
  const satPos1 = computeSatellitePosition(
    { orbitRadius: 0.2, orbitSpeed: 1, orbitTilt: 0.2, orbitPhase: 0 },
    { x: 0, y: 0, z: 0 },
    1.5
  )
  assert.notEqual(satPos0.x, satPos1.x)

  const visible = resolveLabelCollisions([
    { key: 'high', x: 100, y: 100, width: 60, height: 14, priority: 100 },
    { key: 'overlap', x: 110, y: 102, width: 60, height: 14, priority: 50 },
    { key: 'far', x: 240, y: 100, width: 60, height: 14, priority: 40 },
  ])
  assert.ok(visible.has('high'))
  assert.ok(!visible.has('overlap'))
  assert.ok(visible.has('far'))

  const angles = computeFlyToAngles({ x: 0.6, y: 0.2, z: 0.6 })
  assert.ok(Number.isFinite(angles.rotX) && Number.isFinite(angles.rotY))

  const stars = generateParallaxStarfield()
  assert.equal(new Set(stars.map((s) => s.parallax)).size, 3)

  const rotated = rotatePoint3D({ x: 0.5, y: 0.2, z: 0.4 }, 0.3, -0.5)
  const front = projectPoint3D({ x: 0, y: 0, z: 0.8 }, 600, 400, 1)
  const back = projectPoint3D({ x: 0, y: 0, z: -0.8 }, 600, 400, 1)
  const panned = projectPoint3D({ x: 0, y: 0, z: 0.8 }, 600, 400, 1, 3.4, 45, -30)
  assert.ok(Number.isFinite(rotated.x) && front.depth > back.depth)
  assert.equal(panned.sx, front.sx + 45)
  assert.equal(panned.sy, front.sy - 30)

  // Monotonic deep zoom (1x -> 12x) never reverses and culls behind camera
  const scales = [1, 2, 4, 8, 12].map(
    (z) => projectPoint3D({ x: 0, y: 0, z: 0 }, 600, 400, z).scale
  )
  for (let i = 1; i < scales.length; i += 1) {
    assert.ok(scales[i] > scales[i - 1], `zoom reversed at step ${i}: ${scales}`)
  }
  assert.equal(projectPoint3D({ x: 0, y: 0, z: 5 }, 600, 400, 2).visible, false)

  const hit = hitTestUniverseNode(
    [
      { key: 'back', sx: 100, sy: 100, depth: 0.2, projectedRadius: 12 },
      { key: 'front', sx: 105, sy: 103, depth: 0.9, projectedRadius: 12 },
    ],
    102,
    101
  )
  assert.equal(hit.key, 'front')

  // Curved link hit-testing
  const projMap = new Map([
    ['person:A', { sx: 100, sy: 200, projectedRadius: 24 }],
    ['tag:B', { sx: 300, sy: 200, projectedRadius: 20 }],
    ['person:C', { sx: 100, sy: 400, projectedRadius: 16 }],
  ])
  const links = [
    { fromKey: 'person:A', toKey: 'tag:B', seconds: 100 },
    { fromKey: 'person:C', toKey: 'tag:B', seconds: 50 },
  ]
  const from = projMap.get('person:A')
  const to = projMap.get('tag:B')
  const { ctrlX, ctrlY } = computeArcControlPoint(from, to, 0)
  const midX = 0.25 * from.sx + 0.5 * ctrlX + 0.25 * to.sx
  const midY = 0.25 * from.sy + 0.5 * ctrlY + 0.25 * to.sy
  const linkHit = hitTestFocusedLink(links, projMap, 'person:A', midX, midY)
  assert.equal(linkHit.targetKey, 'tag:B')
  assert.equal(hitTestFocusedLink(links, projMap, 'person:A', 50, 50), null)
  // Inside endpoint planet/star radius must never hit the link
  assert.equal(hitTestFocusedLink(links, projMap, 'person:A', 118, 200), null)
  assert.equal(hitTestFocusedLink(links, projMap, 'person:A', 286, 200), null)
})

test('planet capture transition dives rapidly into target and pulls back out cleanly', () => {
  const startZoom = 1.2
  const captureZoom = computeCaptureEndZoom(startZoom)
  assert.ok(captureZoom >= 28 && captureZoom < 40, `unexpected captureZoom: ${captureZoom}`)
  assert.equal(projectPoint3D({ x: 0, y: 0, z: 0 }, 800, 600, captureZoom).visible, true)

  const startPivot = { x: 0.2, y: -0.1, z: 0.3 }
  const targetPivot = { x: 1.4, y: 0.5, z: -0.6 }

  const capSamples = [0, 0.25, 0.5, 0.75, 1].map((rawT) =>
    computeCaptureTransitionFrame({
      phase: 'capturing',
      rawT,
      startZoom,
      captureZoom,
      startPivot,
      targetPivot,
      startPanX: 80,
      startPanY: -40,
    })
  )
  assert.equal(capSamples[0].zoom, startZoom)
  assert.equal(capSamples[0].darkness, 0)
  for (let i = 1; i < capSamples.length; i += 1) {
    assert.ok(capSamples[i].zoom > capSamples[i - 1].zoom)
  }
  const capEnd = capSamples[capSamples.length - 1]
  assert.equal(capEnd.zoom, captureZoom)
  assert.equal(capEnd.darkness, 1)
  assert.equal(capEnd.panX, 0)
  assert.equal(capEnd.panY, 0)
  assert.deepEqual(capEnd.pivot, targetPivot)

  const relSamples = [0, 0.2, 0.45, 0.75, 1].map((rawT) =>
    computeCaptureTransitionFrame({
      phase: 'releasing',
      rawT,
      startZoom,
      captureZoom,
      startPivot,
      targetPivot,
      startPanX: 80,
      startPanY: -40,
    })
  )
  assert.equal(relSamples[0].zoom, captureZoom)
  assert.equal(relSamples[0].darkness, 1)
  assert.equal(relSamples[2].darkness, 0)
  for (let i = 1; i < relSamples.length; i += 1) {
    assert.ok(relSamples[i].zoom < relSamples[i - 1].zoom)
  }
  const relEnd = relSamples[relSamples.length - 1]
  assert.equal(relEnd.zoom, startZoom)
  assert.equal(relEnd.darkness, 0)
  assert.equal(relEnd.panX, 80)
  assert.equal(relEnd.panY, -40)
  assert.deepEqual(relEnd.pivot, startPivot)
})

test('hitTestFocusedLink handles long arcs continuously and ignores unrelated background nodes', () => {
  const projMap = new Map([
    ['person:A', { sx: 100, sy: 300, projectedRadius: 20 }],
    ['tag:B', { sx: 1000, sy: 300, projectedRadius: 20 }],
    ['person:Unrelated', { sx: 550, sy: 320, projectedRadius: 18 }],
  ])
  const links = [{ fromKey: 'person:A', toKey: 'tag:B', seconds: 200 }]
  const from = projMap.get('person:A')
  const to = projMap.get('tag:B')
  const { ctrlX, ctrlY } = computeArcControlPoint(from, to, 0)

  // Point between discrete sample ticks on a 900px-wide arc
  const t = 0.265
  const omt = 1 - t
  const px = omt * omt * from.sx + 2 * omt * t * ctrlX + t * t * to.sx
  const py = omt * omt * from.sy + 2 * omt * t * ctrlY + t * t * to.sy
  const midHit = hitTestFocusedLink(links, projMap, 'person:A', px, py)
  assert.equal(midHit?.targetKey, 'tag:B')

  // Unrelated node sitting near/on the curve must not block the focused link
  const bg = projMap.get('person:Unrelated')
  const bgHit = hitTestFocusedLink(links, projMap, 'person:A', bg.sx, bg.sy)
  assert.equal(bgHit?.targetKey, 'tag:B')
})

test('hitTestUniverseNode prefers direct visual hit on satellite over nearby star padding', () => {
  const star = { key: 'person:Star', sx: 200, sy: 200, depth: 0.7, projectedRadius: 24 }
  const sat = { key: 'sat:1', sx: 228, sy: 200, depth: 0.65, projectedRadius: 6 }
  // Pointer is at (228, 200): directly on sat (dist 0 <= 6), and within star's 24+6=30 padding (dist 28 <= 30)
  const hit = hitTestUniverseNode([star, sat], 228, 200)
  assert.equal(hit?.key, 'sat:1')
})
