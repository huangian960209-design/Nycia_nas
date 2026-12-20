const GOLDEN_ANGLE = Math.PI * (3 - Math.sqrt(5))

function hashString(str) {
  let h = 2166136261
  for (let i = 0; i < str.length; i += 1) {
    h ^= str.charCodeAt(i)
    h = Math.imul(h, 16777619)
  }
  return (h >>> 0) / 4294967295
}

function mulberry32(seed) {
  let a = seed >>> 0
  return () => {
    a |= 0
    a = (a + 0x6d2b79f5) | 0
    let t = Math.imul(a ^ (a >>> 15), 1 | a)
    t = (t + Math.imul(t ^ (t >>> 7), 61 | t)) ^ t
    return ((t ^ (t >>> 14)) >>> 0) / 4294967296
  }
}

function gaussian(rng) {
  const u1 = Math.max(1e-7, rng())
  const u2 = rng()
  return Math.sqrt(-2 * Math.log(u1)) * Math.cos(2 * Math.PI * u2)
}

function rotateEuler3D(p, rx, ry, rz) {
  // X
  const cx = Math.cos(rx)
  const sx = Math.sin(rx)
  const y1 = p.y * cx - p.z * sx
  const z1 = p.y * sx + p.z * cx
  // Y
  const cy = Math.cos(ry)
  const sy = Math.sin(ry)
  const x2 = p.x * cy + z1 * sy
  const z2 = -p.x * sy + z1 * cy
  // Z
  const cz = Math.cos(rz)
  const sz = Math.sin(rz)
  return {
    x: x2 * cz - y1 * sz,
    y: x2 * sz + y1 * cz,
    z: z2,
  }
}

export function detectLouvainCommunities(nodes = [], links = []) {
  if (!nodes.length) return { communityByKey: new Map(), clusters: [] }

  const adj = new Map()
  const deg = new Map()
  for (const n of nodes) {
    adj.set(n.key, new Map())
    deg.set(n.key, 0)
  }

  let totalWeight = 0
  for (const l of links) {
    const w = Number(l.seconds) || 0
    if (w <= 0 || !adj.has(l.fromKey) || !adj.has(l.toKey)) continue
    adj.get(l.fromKey).set(l.toKey, (adj.get(l.fromKey).get(l.toKey) || 0) + w)
    adj.get(l.toKey).set(l.fromKey, (adj.get(l.toKey).get(l.fromKey) || 0) + w)
    deg.set(l.fromKey, deg.get(l.fromKey) + w)
    deg.set(l.toKey, deg.get(l.toKey) + w)
    totalWeight += w
  }

  const m2 = Math.max(1, totalWeight * 2)
  const comm = new Map(nodes.map((n, idx) => [n.key, idx]))
  const commTot = new Map(nodes.map((n, idx) => [idx, deg.get(n.key) || 0]))

  for (let pass = 0; pass < 14; pass += 1) {
    let moved = false
    for (const node of nodes) {
      const k = node.key
      const ki = deg.get(k) || 0
      if (ki === 0) continue

      const oldC = comm.get(k)
      const neighborWeights = new Map()
      for (const [nb, w] of adj.get(k).entries()) {
        const nbC = comm.get(nb)
        neighborWeights.set(nbC, (neighborWeights.get(nbC) || 0) + w)
      }

      commTot.set(oldC, (commTot.get(oldC) || 0) - ki)

      let bestC = oldC
      let bestGain = -1e-9
      const wOld = neighborWeights.get(oldC) || 0
      const oldPenalty = ((commTot.get(oldC) || 0) * ki) / m2
      const baseScore = wOld - oldPenalty

      for (const [candC, wCand] of neighborWeights.entries()) {
        const gain = wCand - ((commTot.get(candC) || 0) * ki) / m2 - baseScore
        if (gain > bestGain) {
          bestGain = gain
          bestC = candC
        }
      }

      comm.set(k, bestC)
      commTot.set(bestC, (commTot.get(bestC) || 0) + ki)
      if (bestC !== oldC) moved = true
    }
    if (!moved) break
  }

  const groups = new Map()
  for (const node of nodes) {
    const cid = comm.get(node.key)
    if (!groups.has(cid)) groups.set(cid, [])
    groups.get(cid).push(node)
  }

  const rankedGroups = [...groups.values()].sort((a, b) => {
    const sumA = a.reduce((s, n) => s + n.seconds, 0)
    const sumB = b.reduce((s, n) => s + n.seconds, 0)
    return sumB - sumA
  })

  const communityByKey = new Map()
  const clusters = rankedGroups.map((members, newId) => {
    const sortedMembers = members.slice().sort((a, b) => b.seconds - a.seconds)
    const topPerson = sortedMembers.find((m) => m.kind === 'person')
    const anchor = topPerson || sortedMembers[0]
    for (const m of members) {
      communityByKey.set(m.key, newId)
    }
    return {
      id: newId,
      name: topPerson ? `${topPerson.name}星系` : `${anchor.name}星域`,
      memberKeys: members.map((m) => m.key),
      totalSeconds: members.reduce((s, m) => s + m.seconds, 0),
      coreKey: anchor.key,
      x: 0,
      y: 0,
      z: 0,
      radius: 0.5,
    }
  })

  return { communityByKey, clusters }
}

function generateClusterSpecs3D(clusters, rng) {
  const centers = []
  const specs = []
  const minVoid = 1.65

  for (let idx = 0; idx < clusters.length; idx += 1) {
    let center = { x: 0, y: 0, z: 0 }
    if (idx > 0) {
      const baseScale = 1.55 + Math.cbrt(idx) * 0.85
      let bestCand = null
      let bestMinDist = -1
      for (let attempt = 0; attempt < 44; attempt += 1) {
        const u = rng() * 2 - 1
        const theta = rng() * Math.PI * 2
        const s = Math.sqrt(Math.max(0, 1 - u * u))
        const r = baseScale * (0.78 + Math.abs(gaussian(rng)) * 0.48)
        const cand = {
          x: s * Math.cos(theta) * r * 1.15,
          y: u * r * 0.92,
          z: s * Math.sin(theta) * r * 1.05,
        }
        let minD = Infinity
        for (const existing of centers) {
          const d = Math.hypot(cand.x - existing.x, cand.y - existing.y, cand.z - existing.z)
          if (d < minD) minD = d
        }
        const axisFloor = idx <= 3 ? 0.36 * r : 0
        const wellBalanced =
          Math.abs(cand.x) >= axisFloor &&
          Math.abs(cand.y) >= axisFloor &&
          Math.abs(cand.z) >= axisFloor
        if (minD >= minVoid && wellBalanced) {
          bestCand = cand
          break
        }
        const score = minD + (wellBalanced ? 1.0 : 0)
        if (score > bestMinDist) {
          bestMinDist = score
          bestCand = cand
        }
      }
      center = bestCand || { x: idx * 1.5, y: 0, z: 0 }
    }
    centers.push(center)

    const memberCount = clusters[idx].memberKeys.length
    const sigma = 0.36 + 0.14 * Math.cbrt(Math.max(1, memberCount))
    specs.push({
      center,
      sigma,
      scale: {
        x: 0.65 + rng() * 0.8,
        y: 0.65 + rng() * 0.8,
        z: 0.65 + rng() * 0.8,
      },
      euler: {
        rx: rng() * Math.PI * 2,
        ry: rng() * Math.PI * 2,
        rz: rng() * Math.PI * 2,
      },
    })
  }
  return specs
}

export function runForceDirected3D(primaryNodes, links, communityByKey, iterations = 48) {
  if (!primaryNodes.length) return
  const nodeMap = new Map(primaryNodes.map((n) => [n.key, n]))
  const vel = new Map(primaryNodes.map((n) => [n.key, { x: 0, y: 0, z: 0 }]))

  const rCut = 0.56
  const invCut = 1 / rCut
  const softOuterR = Math.max(3.6, 1.85 * Math.cbrt(primaryNodes.length))

  for (let step = 0; step < iterations; step += 1) {
    // 1. O(N) 3D Spatial-Hash Local Repulsion (prevents overlap without blasting outer nodes)
    const grid = new Map()
    for (let i = 0; i < primaryNodes.length; i += 1) {
      const n = primaryNodes[i]
      const cx = Math.floor(n.x * invCut)
      const cy = Math.floor(n.y * invCut)
      const cz = Math.floor(n.z * invCut)
      const cellKey = `${cx},${cy},${cz}`
      if (!grid.has(cellKey)) grid.set(cellKey, [])
      grid.get(cellKey).push(i)
    }

    for (let i = 0; i < primaryNodes.length; i += 1) {
      const a = primaryNodes[i]
      const cx = Math.floor(a.x * invCut)
      const cy = Math.floor(a.y * invCut)
      const cz = Math.floor(a.z * invCut)

      for (let ox = -1; ox <= 1; ox += 1) {
        for (let oy = -1; oy <= 1; oy += 1) {
          for (let oz = -1; oz <= 1; oz += 1) {
            const bucket = grid.get(`${cx + ox},${cy + oy},${cz + oz}`)
            if (!bucket) continue
            for (const j of bucket) {
              if (j <= i) continue
              const b = primaryNodes[j]
              let dx = b.x - a.x
              let dy = b.y - a.y
              let dz = b.z - a.z
              let distSq = dx * dx + dy * dy + dz * dz
              if (distSq >= rCut * rCut) continue
              if (distSq < 1e-5) {
                dx = 0.02 * ((i % 3) - 1 || 1)
                dy = 0.02 * ((j % 3) - 1 || 1)
                dz = 0.015
                distSq = dx * dx + dy * dy + dz * dz
              }
              const dist = Math.sqrt(distSq)
              const push = (rCut - dist) * 0.14
              const fx = (dx / dist) * push
              const fy = (dy / dist) * push
              const fz = (dz / dist) * push

              if (a.tier !== 'core-star') {
                const va = vel.get(a.key)
                va.x -= fx
                va.y -= fy
                va.z -= fz
              }
              if (b.tier !== 'core-star') {
                const vb = vel.get(b.key)
                vb.x += fx
                vb.y += fy
                vb.z += fz
              }
            }
          }
        }
      }
    }

    // 2. Data-weighted spring attraction along Person <-> Tag links
    for (const link of links) {
      const star = nodeMap.get(link.fromKey)
      const planet = nodeMap.get(link.toKey)
      if (!star || !planet) continue
      const sameCluster = communityByKey.get(star.key) === communityByKey.get(planet.key)
      const dx = star.x - planet.x
      const dy = star.y - planet.y
      const dz = star.z - planet.z
      const dist = Math.sqrt(dx * dx + dy * dy + dz * dz) || 0.001
      const targetLen = sameCluster ? 0.3 : 0.9
      const springK = sameCluster ? 0.055 : 0.012 * (0.4 + link.weight)
      const force = (dist - targetLen) * springK

      const vp = vel.get(planet.key)
      vp.x += (dx / dist) * force
      vp.y += (dy / dist) * force
      vp.z += (dz / dist) * force

      if (star.tier !== 'core-star') {
        const vs = vel.get(star.key)
        vs.x -= (dx / dist) * force * (sameCluster ? 0.2 : 0.06)
        vs.y -= (dy / dist) * force * (sameCluster ? 0.2 : 0.06)
        vs.z -= (dz / dist) * force * (sameCluster ? 0.2 : 0.06)
      }
    }

    // 3. Soft harmonic home-cluster attraction & gentle outer gravity (NO hard clamps!)
    for (const node of primaryNodes) {
      if (node.tier === 'core-star') {
        node.x = 0
        node.y = 0
        node.z = 0
        continue
      }
      const v = vel.get(node.key)
      const home = node.homePos
      if (home) {
        const kHome = node.isBridge ? 0.016 : 0.024
        v.x += (home.x - node.x) * kHome
        v.y += (home.y - node.y) * kHome
        v.z += (home.z - node.z) * kHome
      }

      const r = Math.hypot(node.x, node.y, node.z)
      if (r > softOuterR) {
        const excess = r - softOuterR
        const pull = (excess * 0.015) / r
        v.x -= node.x * pull
        v.y -= node.y * pull
        v.z -= node.z * pull
      }

      v.x *= 0.68
      v.y *= 0.68
      v.z *= 0.68

      node.x += v.x
      node.y += v.y
      node.z += v.z
    }
  }
}

export function computeAdaptiveZoom(primaryNodes = []) {
  if (!primaryNodes.length) return 1.05
  const radii = primaryNodes
    .map((n) => Math.hypot(n.x || 0, n.y || 0, n.z || 0))
    .sort((a, b) => a - b)
  // Frame the 75th-percentile radius closer so the galaxy feels immediate and immersive
  const p75Index = Math.min(radii.length - 1, Math.floor(radii.length * 0.75))
  const r75 = Math.max(0.85, radii[p75Index] || 1)
  const ideal = 1.95 / r75
  return Math.max(0.65, Math.min(1.45, Math.round(ideal * 100) / 100))
}

export function buildUniverseGraph(edges = [], limit = 20, videos = []) {
  const weights = new Map()
  const rawPairings = []

  for (const edge of edges) {
    const seconds = Number(edge?.seconds) || 0
    if (!edge?.person || !edge?.tag || seconds <= 0) continue
    rawPairings.push({ person: edge.person, tag: edge.tag, seconds })
    for (const [kind, name] of [
      ['person', edge.person],
      ['tag', edge.tag],
    ]) {
      const key = `${kind}:${name}`
      const node = weights.get(key) || { key, name, kind, seconds: 0 }
      node.seconds += seconds
      weights.set(key, node)
    }
  }

  const sortedNodes = [...weights.values()]
    .sort((a, b) => b.seconds - a.seconds || a.key.localeCompare(b.key))
    .slice(0, Math.max(1, limit))

  const maxNodeSeconds = Math.max(1, ...sortedNodes.map((n) => n.seconds))
  const people = sortedNodes.filter((n) => n.kind === 'person')
  const tags = sortedNodes.filter((n) => n.kind === 'tag')

  const nodes = []
  people.forEach((node, idx) => {
    const isCore = idx === 0
    const h = hashString(node.key)
    nodes.push({
      ...node,
      x: 0,
      y: 0,
      z: 0,
      tier: isCore ? 'core-star' : 'star',
      radius: isCore ? 36 : 18 + 11 * Math.sqrt(node.seconds / maxNodeSeconds),
      breathPhase: h * Math.PI * 2,
      spinSpeed: isCore ? 0.16 : 0.22 + h * 0.18,
      seed: h * 100 + 1.3,
    })
  })

  tags.forEach((node) => {
    const h = hashString(node.key)
    const archetype = Math.floor(h * 6) % 6
    const hasRing = hashString(`${node.key}:ring`) > 0.78
    nodes.push({
      ...node,
      x: 0,
      y: 0,
      z: 0,
      tier: 'planet',
      archetype,
      hasRing,
      ringTilt: -0.5 + h * 0.9,
      radius: 12 + 8.5 * Math.sqrt(node.seconds / maxNodeSeconds),
      breathPhase: h * Math.PI * 2,
      spinSpeed: 0.28 + h * 0.24,
      seed: h * 100 + 7.1,
    })
  })

  const nodeMap = new Map(nodes.map((n) => [n.key, n]))
  const links = []
  const neighborMap = new Map()

  for (const pair of rawPairings) {
    const fromKey = `person:${pair.person}`
    const toKey = `tag:${pair.tag}`
    const from = nodeMap.get(fromKey)
    const to = nodeMap.get(toKey)
    if (!from || !to) continue

    links.push({
      person: pair.person,
      tag: pair.tag,
      fromKey,
      toKey,
      seconds: pair.seconds,
    })

    if (!neighborMap.has(fromKey)) neighborMap.set(fromKey, [])
    neighborMap.get(fromKey).push({
      key: toKey,
      name: to.name,
      kind: 'tag',
      tier: 'planet',
      seconds: pair.seconds,
    })

    if (!neighborMap.has(toKey)) neighborMap.set(toKey, [])
    neighborMap.get(toKey).push({
      key: fromKey,
      name: from.name,
      kind: 'person',
      tier: from.tier,
      seconds: pair.seconds,
    })
  }

  const maxLinkSeconds = Math.max(1, ...links.map((l) => l.seconds))
  for (const link of links) {
    link.weight = link.seconds / maxLinkSeconds
  }

  // Louvain Community Detection + 3D Gaussian Mixture Placement
  const { communityByKey, clusters } = detectLouvainCommunities(nodes, links)
  const rng = mulberry32(42197 + nodes.length * 131 + links.length * 17)
  const clusterSpecs = generateClusterSpecs3D(clusters, rng)

  for (const node of nodes) {
    const cid = communityByKey.get(node.key) ?? 0
    const spec = clusterSpecs[cid] || clusterSpecs[0]
    node.communityId = cid

    if (node.tier === 'core-star') {
      node.homePos = { x: 0, y: 0, z: 0 }
      node.x = 0
      node.y = 0
      node.z = 0
      continue
    }

    const nodeRng = mulberry32(Math.floor(hashString(node.key) * 4294967295))

    if (node.kind === 'planet') {
      const nbs = neighborMap.get(node.key) || []
      const commSeconds = new Map()
      for (const nb of nbs) {
        const nbC = communityByKey.get(nb.key)
        commSeconds.set(nbC, (commSeconds.get(nbC) || 0) + nb.seconds)
      }
      const rankedComms = [...commSeconds.entries()].sort((a, b) => b[1] - a[1])
      const totalTagSec = nbs.reduce((s, x) => s + x.seconds, 0) || 1
      node.primaryStarKey = nbs[0]?.key || null

      if (rankedComms.length >= 2 && rankedComms[1][1] / totalTagSec >= 0.22) {
        node.isBridge = true
        let bx = 0
        let by = 0
        let bz = 0
        let wSum = 0
        for (const [cId, sec] of rankedComms.slice(0, 3)) {
          const cPos = clusterSpecs[cId]?.center
          if (!cPos) continue
          bx += cPos.x * sec
          by += cPos.y * sec
          bz += cPos.z * sec
          wSum += sec
        }
        wSum = wSum || 1
        const bridgeSpread = 0.22
        const pos = {
          x: bx / wSum + gaussian(nodeRng) * bridgeSpread,
          y: by / wSum + gaussian(nodeRng) * bridgeSpread,
          z: bz / wSum + gaussian(nodeRng) * bridgeSpread,
        }
        node.homePos = pos
        node.x = pos.x
        node.y = pos.y
        node.z = pos.z
        continue
      }
    }

    // Anisotropic 3D Gaussian Mixture sample inside cluster's rotated ellipsoid
    const weightBias = node.kind === 'person' ? 0.65 : 1.0
    const rawSample = {
      x: gaussian(nodeRng) * spec.sigma * spec.scale.x * weightBias,
      y: gaussian(nodeRng) * spec.sigma * spec.scale.y * weightBias,
      z: gaussian(nodeRng) * spec.sigma * spec.scale.z * weightBias,
    }
    const rotated = rotateEuler3D(rawSample, spec.euler.rx, spec.euler.ry, spec.euler.rz)
    const pos = {
      x: spec.center.x + rotated.x,
      y: spec.center.y + rotated.y,
      z: spec.center.z + rotated.z,
    }
    node.homePos = pos
    node.x = pos.x
    node.y = pos.y
    node.z = pos.z
  }

  runForceDirected3D(nodes, links, communityByKey, 48)

  // Recompute cluster centroids & data-driven volumetric nebulae
  const nebulae = []
  clusters.forEach((cluster, idx) => {
    const members = cluster.memberKeys.map((k) => nodeMap.get(k)).filter(Boolean)
    if (!members.length) return
    const cx = members.reduce((s, m) => s + m.x, 0) / members.length
    const cy = members.reduce((s, m) => s + m.y, 0) / members.length
    const cz = members.reduce((s, m) => s + m.z, 0) / members.length
    cluster.x = cx
    cluster.y = cy
    cluster.z = cz
    const spread = Math.max(0.38, ...members.map((m) => Math.hypot(m.x - cx, m.y - cy, m.z - cz)))
    cluster.radius = spread

    if (idx < 7) {
      const h = hashString(cluster.name)
      const lobes = Array.from({ length: 6 }, (_, lIdx) => {
        const a = (lIdx / 6) * Math.PI * 2 + h * 4
        return {
          offsetX: Math.cos(a) * (0.24 + (lIdx % 2) * 0.18),
          offsetY: Math.sin(a) * (0.16 + (lIdx % 3) * 0.12),
          rx: 0.58 + (lIdx % 3) * 0.22,
          ry: 0.34 + (lIdx % 2) * 0.16,
          angle: a * 0.65,
          alpha: 0.38 + (lIdx % 3) * 0.16,
        }
      })
      nebulae.push({
        key: `nebula:${cluster.id}`,
        x: cx,
        y: cy,
        z: cz,
        radius: Math.min(0.95, spread * 0.85),
        variant: idx % 2,
        breathPhase: idx * 1.6,
        lobes,
      })
    }
  })

  const neighborsByKey = {}
  for (const [key, list] of neighborMap.entries()) {
    const total = list.reduce((sum, item) => sum + item.seconds, 0) || 1
    neighborsByKey[key] = list
      .sort((a, b) => b.seconds - a.seconds)
      .map((item) => ({
        ...item,
        sharePct: Math.round((item.seconds / total) * 1000) / 10,
      }))
  }

  // Video Satellites orbiting their parent Star/Planet
  const satellites = []
  const attachedCount = new Map()
  const maxSatellites = Math.max(24, limit * 2)
  const perParentCap = limit >= 30 ? 4 : 3
  const sortedVideos = Array.isArray(videos)
    ? videos.slice().sort((a, b) => (Number(b.seconds) || 0) - (Number(a.seconds) || 0))
    : []

  for (const v of sortedVideos) {
    if (satellites.length >= maxSatellites) break
    const vSec = Number(v?.seconds) || 0
    if (!v?.target || vSec <= 0) continue

    let parentKey = null
    for (const pName of v.people || []) {
      const k = `person:${pName}`
      if (nodeMap.has(k) && (attachedCount.get(k) || 0) < perParentCap) {
        parentKey = k
        break
      }
    }
    if (!parentKey) {
      for (const tName of v.tags || []) {
        const k = `tag:${tName}`
        if (nodeMap.has(k) && (attachedCount.get(k) || 0) < perParentCap) {
          parentKey = k
          break
        }
      }
    }
    if (!parentKey) continue

    const count = attachedCount.get(parentKey) || 0
    attachedCount.set(parentKey, count + 1)
    const parentNode = nodeMap.get(parentKey)
    satellites.push({
      key: `sat:${v.target}`,
      target: v.target,
      name: v.title || v.target,
      url: v.url || '',
      kind: 'video',
      tier: 'satellite',
      parentKey,
      parentName: parentNode.name,
      seconds: vSec,
      radius: 2.8,
      orbitRadius: parentNode.tier === 'core-star' ? 0.19 + count * 0.048 : 0.12 + count * 0.034,
      orbitSpeed: 0.34 + count * 0.12,
      orbitTilt: ((satellites.length % 5) - 2) * 0.24,
      orbitPhase: satellites.length * 1.4,
    })
  }

  const starOrbits = []
  for (const p of people) {
    const pKey = `person:${p.name}`
    const pNode = nodeMap.get(pKey)
    if (!pNode) continue
    if ((attachedCount.get(pKey) || 0) > 0 || pNode.tier === 'core-star') {
      starOrbits.push({
        key: `orbit:${pKey}`,
        parentKey: pKey,
        radius: pNode.tier === 'core-star' ? 0.26 : 0.16,
        tiltX: 0.35 + (pNode.seed % 0.4),
        tiltZ: -0.2 + (pNode.seed % 0.35),
      })
    }
  }

  const topPairings = rawPairings
    .slice()
    .sort((a, b) => b.seconds - a.seconds)
    .slice(0, 5)

  return {
    nodes,
    satellites,
    links,
    clusters,
    nebulae,
    starOrbits,
    topPairings,
    neighborsByKey,
    counts: {
      people: people.length,
      tags: tags.length,
      satellites: satellites.length,
      clusters: clusters.length,
    },
    adaptiveZoom: computeAdaptiveZoom(nodes),
  }
}

export function computeSatellitePosition(sat, parentPos, timeSec = 0) {
  const angle = sat.orbitPhase + timeSec * sat.orbitSpeed
  const ox = Math.cos(angle) * sat.orbitRadius
  const oz = Math.sin(angle) * sat.orbitRadius
  const oy = Math.sin(angle) * sat.orbitRadius * Math.sin(sat.orbitTilt)
  return {
    x: parentPos.x + ox,
    y: parentPos.y + oy,
    z: parentPos.z + oz * Math.cos(sat.orbitTilt),
  }
}

export function getLodVisibility(zoom = 1, hasFocus = false, mode = 'explore') {
  if (mode === 'immersive' && !hasFocus) {
    return {
      tier: 'immersive',
      showClusterNames: false,
      showCoreLabel: false,
      showMajorLabels: false,
      showAllPrimaryLabels: false,
      showSatellites: zoom >= 1.35,
      showSatelliteLabels: false,
    }
  }
  if (hasFocus) {
    return {
      tier: 'micro',
      showClusterNames: false,
      showCoreLabel: true,
      showMajorLabels: true,
      showAllPrimaryLabels: true,
      showSatellites: true,
      showSatelliteLabels: true,
    }
  }
  if (mode === 'analysis') {
    return {
      tier: zoom >= 1.25 ? 'micro' : 'near',
      showClusterNames: zoom < 0.72,
      showCoreLabel: true,
      showMajorLabels: true,
      showAllPrimaryLabels: zoom >= 0.72,
      showSatellites: zoom >= 1.25,
      showSatelliteLabels: zoom >= 1.45,
    }
  }
  if (zoom < 0.78) {
    return {
      tier: 'macro',
      showClusterNames: true,
      showCoreLabel: true,
      showMajorLabels: false,
      showAllPrimaryLabels: false,
      showSatellites: false,
      showSatelliteLabels: false,
    }
  }
  if (zoom < 1.18) {
    return {
      tier: 'mid',
      showClusterNames: false,
      showCoreLabel: true,
      showMajorLabels: true,
      showAllPrimaryLabels: false,
      showSatellites: false,
      showSatelliteLabels: false,
    }
  }
  if (zoom < 1.52) {
    return {
      tier: 'near',
      showClusterNames: false,
      showCoreLabel: true,
      showMajorLabels: true,
      showAllPrimaryLabels: true,
      showSatellites: true,
      showSatelliteLabels: false,
    }
  }
  return {
    tier: 'micro',
    showClusterNames: false,
    showCoreLabel: true,
    showMajorLabels: true,
    showAllPrimaryLabels: true,
    showSatellites: true,
    showSatelliteLabels: true,
  }
}

export function resolveLabelCollisions(candidates = [], padding = 6) {
  const ordered = candidates.slice().sort((a, b) => b.priority - a.priority)
  const placed = []
  const visible = new Set()

  for (const item of ordered) {
    const left = item.x - item.width / 2 - padding
    const right = item.x + item.width / 2 + padding
    const top = item.y - padding
    const bottom = item.y + item.height + padding

    let collides = false
    for (const box of placed) {
      if (left < box.right && right > box.left && top < box.bottom && bottom > box.top) {
        collides = true
        break
      }
    }
    if (!collides) {
      placed.push({ left, right, top, bottom })
      visible.add(item.key)
    }
  }
  return visible
}

export function computeFlyToAngles(point) {
  if (!point) return { rotX: 0.24, rotY: 0.28 }
  const { x = 0, y = 0, z = 0 } = point
  const distXZ = Math.hypot(x, z)
  if (distXZ < 0.001 && Math.abs(y) < 0.001) {
    return { rotX: 0.24, rotY: 0.28 }
  }
  const rotY = -Math.atan2(x, z)
  const zAfterY = Math.hypot(x, z)
  const rotX = Math.max(-1.02, Math.min(1.02, Math.atan2(y, Math.max(0.05, zAfterY))))
  return { rotX, rotY }
}

export function rotatePoint3D(point, rotX = 0, rotY = 0) {
  const cosY = Math.cos(rotY)
  const sinY = Math.sin(rotY)
  const x1 = point.x * cosY - point.z * sinY
  const z1 = point.x * sinY + point.z * cosY

  const cosX = Math.cos(rotX)
  const sinX = Math.sin(rotX)
  const y2 = point.y * cosX - z1 * sinX
  const z2 = point.y * sinX + z1 * cosX

  return { x: x1, y: y2, z: z2 }
}

export function projectPoint3D(rotated, width, height, zoom = 1, fov = 3.4, panX = 0, panY = 0) {
  const safeZoom = Math.max(0.25, zoom)
  const cameraDistance = fov / safeZoom
  const zCam = cameraDistance - rotated.z
  const visible = zCam > 0.08
  const scale = visible ? fov / zCam : 0
  const unitScale = Math.min(width, height) * 0.44
  const sx = width / 2 + panX + rotated.x * unitScale * scale
  const sy = height / 2 + panY + rotated.y * unitScale * scale
  const depth = Math.max(0, Math.min(1, (rotated.z + 2.2) / 4.4))
  return { sx, sy, scale, depth, visible }
}

function pointToSegmentDistSq(px, py, ax, ay, bx, by) {
  const abx = bx - ax
  const aby = by - ay
  const lenSq = abx * abx + aby * aby
  if (lenSq <= 1e-6) {
    const dx = px - ax
    const dy = py - ay
    return dx * dx + dy * dy
  }
  const t = Math.max(0, Math.min(1, ((px - ax) * abx + (py - ay) * aby) / lenSq))
  const cx = ax + abx * t
  const cy = ay + aby * t
  const dx = px - cx
  const dy = py - cy
  return dx * dx + dy * dy
}

export function hitTestUniverseNode(projectedNodes, pointerX, pointerY) {
  const ordered = projectedNodes.slice().sort((a, b) => b.depth - a.depth)
  let paddedHit = null
  for (const node of ordered) {
    const dx = pointerX - node.sx
    const dy = pointerY - node.sy
    const distSq = dx * dx + dy * dy
    const visualR = Math.min(220, Math.max(4, node.projectedRadius || 10))
    if (distSq <= visualR * visualR) {
      return node
    }
    if (!paddedHit) {
      const hitRadius = Math.min(220, Math.max(16, (node.projectedRadius || 10) + 6))
      if (distSq <= hitRadius * hitRadius) {
        paddedHit = node
      }
    }
  }
  return paddedHit
}

export function computeArcControlPoint(from, to, index = 0) {
  const dx = to.sx - from.sx
  const dy = to.sy - from.sy
  const len = Math.hypot(dx, dy) || 1
  const bowDir = index % 2 === 0 ? 1 : -1
  const bowMag = Math.min(40, len * 0.14) * bowDir
  return {
    ctrlX: (from.sx + to.sx) * 0.5 - (dy / len) * bowMag,
    ctrlY: (from.sy + to.sy) * 0.5 + (dx / len) * bowMag,
  }
}

function nodeExclusionRadius(node) {
  return Math.min(220, Math.max(16, (node?.projectedRadius || 10) + 6))
}

export function hitTestFocusedLink(
  links = [],
  projectedMap,
  focusKey,
  pointerX,
  pointerY,
  threshold = 15
) {
  if (!focusKey || !projectedMap) return null

  let best = null
  let bestDistSq = threshold * threshold
  const steps = 32

  for (let i = 0; i < links.length; i += 1) {
    const link = links[i]
    if (link.fromKey !== focusKey && link.toKey !== focusKey) continue
    const from = projectedMap.get(link.fromKey)
    const to = projectedMap.get(link.toKey)
    if (!from || !to) continue

    const fromExclSq = nodeExclusionRadius(from) ** 2
    const toExclSq = nodeExclusionRadius(to) ** 2
    if (
      (pointerX - from.sx) ** 2 + (pointerY - from.sy) ** 2 <= fromExclSq ||
      (pointerX - to.sx) ** 2 + (pointerY - to.sy) ** 2 <= toExclSq
    ) {
      continue
    }

    const { ctrlX, ctrlY } = computeArcControlPoint(from, to, i)
    let prevX = from.sx
    let prevY = from.sy
    for (let s = 1; s <= steps; s += 1) {
      const t = s / steps
      const omt = 1 - t
      const px = omt * omt * from.sx + 2 * omt * t * ctrlX + t * t * to.sx
      const py = omt * omt * from.sy + 2 * omt * t * ctrlY + t * t * to.sy
      const midX = (prevX + px) * 0.5
      const midY = (prevY + py) * 0.5
      const insideEndpoint =
        (midX - from.sx) ** 2 + (midY - from.sy) ** 2 <= fromExclSq ||
        (midX - to.sx) ** 2 + (midY - to.sy) ** 2 <= toExclSq
      if (!insideEndpoint) {
        const dSq = pointToSegmentDistSq(pointerX, pointerY, prevX, prevY, px, py)
        if (dSq <= bestDistSq) {
          bestDistSq = dSq
          best = {
            linkKey: `${link.fromKey}|${link.toKey}`,
            targetKey: link.fromKey === focusKey ? link.toKey : link.fromKey,
            link,
            dist: Math.sqrt(dSq),
          }
        }
      }
      prevX = px
      prevY = py
    }
  }
  return best
}

export function generateParallaxStarfield() {
  const layers = [
    {
      count: 155,
      parallax: 0.16,
      rMin: 2.2,
      rSpan: 0.85,
      sizeBase: 0.42,
      alphaBase: 0.15,
      halo: false,
    },
    {
      count: 55,
      parallax: 0.44,
      rMin: 1.75,
      rSpan: 0.55,
      sizeBase: 0.85,
      alphaBase: 0.34,
      halo: false,
    },
    {
      count: 26,
      parallax: 0.78,
      rMin: 1.45,
      rSpan: 0.45,
      sizeBase: 1.3,
      alphaBase: 0.62,
      halo: true,
    },
  ]
  const stars = []
  let idx = 0
  for (const layer of layers) {
    for (let i = 0; i < layer.count; i += 1) {
      const seed1 = Math.sin((idx + 1) * 12.9898) * 43758.5453
      const seed2 = Math.sin((idx + 1) * 78.233) * 24634.6345
      const r = layer.rMin + (seed1 - Math.floor(seed1)) * layer.rSpan
      const angle = GOLDEN_ANGLE * i + (seed2 - Math.floor(seed2)) * Math.PI
      const y = (1 - (i / Math.max(1, layer.count - 1)) * 2) * 0.82
      const slice = Math.sqrt(Math.max(0, 1 - y * y))
      stars.push({
        x: Math.cos(angle) * slice * r * 1.48,
        y: y * r * 0.92,
        z: Math.sin(angle) * slice * r,
        parallax: layer.parallax,
        size: layer.sizeBase + (idx % 3) * 0.18,
        alpha: layer.alphaBase + (idx % 4) * 0.06,
        halo: layer.halo,
        tint: idx % 5 === 0 ? 'warm' : idx % 3 === 0 ? 'cool' : 'neutral',
      })
      idx += 1
    }
  }
  return stars
}

function smoothstep(edge0, edge1, x) {
  const span = edge1 - edge0
  if (span === 0) return x >= edge1 ? 1 : 0
  const u = Math.max(0, Math.min(1, (x - edge0) / span))
  return u * u * (3 - 2 * u)
}

function lerpScalar(a, b, t) {
  if (t <= 0) return a
  if (t >= 1) return b
  return a + (b - a) * t
}

function lerp3D(a = {}, b = {}, t = 0) {
  const ax = Number(a.x) || 0
  const ay = Number(a.y) || 0
  const az = Number(a.z) || 0
  if (t <= 0) return { x: ax, y: ay, z: az }
  const bx = Number(b.x) || 0
  const by = Number(b.y) || 0
  const bz = Number(b.z) || 0
  if (t >= 1) return { x: bx, y: by, z: bz }
  return {
    x: ax + (bx - ax) * t,
    y: ay + (by - ay) * t,
    z: az + (bz - az) * t,
  }
}

export function computeCaptureEndZoom(currentZoom = 1) {
  return Math.min(34, Math.max((Number(currentZoom) || 1) * 8, 28))
}

export function computeCaptureTransitionFrame({
  phase,
  rawT,
  startZoom = 1,
  captureZoom = 28,
  startPivot = { x: 0, y: 0, z: 0 },
  targetPivot = { x: 0, y: 0, z: 0 },
  startPanX = 0,
  startPanY = 0,
}) {
  const t = Math.max(0, Math.min(1, Number(rawT) || 0))
  if (phase === 'capturing') {
    const pivotT = 1 - Math.pow(1 - Math.min(1, t * 1.8), 3)
    const zoomT = Math.pow(t, 2.6)
    return {
      zoom: lerpScalar(startZoom, captureZoom, zoomT),
      pivot: lerp3D(startPivot, targetPivot, pivotT),
      panX: startPanX * (1 - pivotT) || 0,
      panY: startPanY * (1 - pivotT) || 0,
      darkness: smoothstep(0.42, 0.96, t),
      warpIntensity: Math.pow(t, 1.6) * (1 - smoothstep(0.82, 1.0, t) * 0.5),
    }
  }
  const pullT = 1 - Math.pow(1 - t, 3.2)
  return {
    zoom: lerpScalar(captureZoom, startZoom, pullT),
    pivot: lerp3D(targetPivot, startPivot, pullT),
    panX: startPanX * pullT || 0,
    panY: startPanY * pullT || 0,
    darkness: 1 - smoothstep(0.0, 0.42, t),
    warpIntensity: (1 - smoothstep(0.0, 0.7, t)) * 0.9,
  }
}
