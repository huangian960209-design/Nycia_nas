<script setup>
import { computed, onBeforeUnmount, onMounted, ref, watch } from 'vue'
import CustomSelect from './CustomSelect.vue'
import { durationLabel } from '../lib/insights-presentation.js'
import {
  buildStackedMonthlyChart,
  computeDonutSegments,
  computeRadarGeometry,
  coverUrlForTarget,
  formatDateWithWeekday,
  formatPercent,
  normalizeReplayData,
} from '../lib/insights-replay.js'

const props = defineProps({
  recap: { type: Object, default: null },
  year: { type: Number, required: true },
  years: { type: Array, default: () => [] },
  busy: { type: Boolean, default: false },
  embedded: { type: Boolean, default: false },
  privateViewing: { type: Boolean, default: false },
})

const emit = defineEmits(['update:year', 'refresh', 'play'])

const replayHost = ref(null)
const exploreMode = ref('timeline')
const expandedMonths = ref({})
const selectedVideo = ref(null)
const hoveredMonthBar = ref(null)
const hoveredSpotlight = ref(null)
const hoveredRadar = ref(null)
const hoveredAchievement = ref(null)
const revealSensitive = ref(false)
const showChapters = ref(false)
const chapterIndex = ref(0)
const autoplayChapters = ref(false)
const openFaq = ref(0)
let chapterTimer = null

const model = computed(() => normalizeReplayData(props.recap))
const hasData = computed(() => Boolean(model.value && model.value.summary.videos > 0))

const selectedYear = computed({
  get: () => props.year,
  set: (val) => emit('update:year', Number(val)),
})

const collageCovers = computed(() => {
  const list = model.value?.allVideos || []
  if (!list.length) return []
  const out = []
  for (let i = 0; i < 18; i += 1) {
    out.push(list[i % list.length])
  }
  return out
})

const comparisonRows = computed(() => {
  if (!model.value) return []
  const s = model.value.summary
  const prev = model.value.previousYear
  const hasPrev = Boolean(prev?.has_data)
  const watchHours = Math.round((Number(s.watch_seconds) || 0) / 360) / 10
  const prevHours = Math.round((Number(prev?.watch_seconds) || 0) / 360) / 10

  const buildRow = (id, label, current, baseline, unit, hint) => {
    const scaleMax = Math.max(current, baseline, 1) * 1.15
    return {
      id,
      label,
      current,
      baseline,
      unit,
      hint,
      fillPct: Math.min(100, Math.round((current / scaleMax) * 1000) / 10),
      markerPct: Math.min(98, Math.max(2, Math.round((baseline / scaleMax) * 1000) / 10)),
    }
  }

  return [
    buildRow(
      'hours',
      '累計觀看時數',
      watchHours,
      hasPrev ? prevHours : Math.max(10, Math.round(watchHours * 0.6)),
      '小時',
      hasPrev ? `${prev.year} 年同期 ${prevHours} 小時` : '個人基準目標 10 小時'
    ),
    buildRow(
      'videos',
      '看過的影片數量',
      Number(s.videos) || 0,
      hasPrev ? Number(prev.videos) || 0 : 12,
      '部',
      hasPrev ? `${prev.year} 年同期 ${prev.videos} 部` : '個人基準目標 12 部'
    ),
    buildRow(
      'streak',
      '最長連續觀看天數',
      Number(s.streak) || 0,
      hasPrev ? Number(prev.streak) || 0 : 7,
      '天',
      hasPrev ? `${prev.year} 年同期 ${prev.streak} 天` : '個人基準目標 7 天'
    ),
  ]
})

const donutSegments = computed(() =>
  model.value ? computeDonutSegments(model.value.eraBreakdown, 62) : []
)

const radarGeometry = computed(() =>
  model.value ? computeRadarGeometry(model.value.radarAxes, 150, 145, 92) : null
)

const leaderStats = computed(() => {
  if (!model.value) return []
  const s = model.value.summary
  const a = model.value.actions || {}
  return [
    { label: '有效觀看總時長', value: durationLabel(s.watch_seconds) },
    { label: '重播回味時長', value: durationLabel(s.replay_seconds) },
    { label: '年度活躍天數', value: `${s.active_days || 0} 天` },
    { label: '收藏操作次數', value: String(a.FAVORITE || 0) },
    { label: '精彩片段建立', value: String(a.CREATE_SEGMENT || 0) },
    { label: '照片瀏覽與下載', value: String((a.PHOTO_VIEW || 0) + (a.PHOTO_DOWNLOAD || 0)) },
  ]
})

const stackedMonthly = computed(() => {
  if (!model.value) return { maxPct: 10, yTicks: [0, 5, 10], bars: [] }
  const topTargets = model.value.topSpotlights.map((v) => v.target)
  return buildStackedMonthlyChart(model.value.monthlyBreakdown, topTargets)
})

const timelineMonths = computed(() => {
  if (!model.value) return []
  return model.value.monthlyBreakdown.filter((m) => m.videos && m.videos.length > 0)
})

const faqItems = [
  {
    q: '年度回顧的統計期間為何？',
    a: '統計涵蓋該年度 1 月 1 日至 12 月 31 日（或今年截至目前為止）的所有有效站內播放紀錄。',
  },
  {
    q: '哪些觀看行為不會被計入？',
    a: '啟用「隱私觀看」期間、暫停與緩衝等待時間、跳轉略過區間，以及列表卡片的懸停預覽均不會計入有效時長。',
  },
  {
    q: '如何保存與匯出年度快照？',
    a: '已結束的年度在首次產生後會保存為不可變快照；今年則維持即時預覽。你可隨時點擊上方「儲存年度摘要圖」匯出 PNG 卡片。',
  },
  {
    q: '新品、近期作品與經典作品如何區分？',
    a: '依作品發行年份（或匯入年份）相對於回顧年度計算：當年發行為「新品」、近三年內為「近期作品」、其餘為「經典作品」。',
  },
]

function rankColorMix(rankIndex) {
  if (rankIndex === 0) return 'var(--accent-primary)'
  if (rankIndex === 1) return 'var(--accent-secondary)'
  if (rankIndex === 2) return 'var(--accent-tertiary)'
  if (rankIndex === 3)
    return 'color-mix(in srgb, var(--accent-primary) 65%, var(--accent-secondary))'
  if (rankIndex === 4)
    return 'color-mix(in srgb, var(--accent-secondary) 65%, var(--accent-tertiary))'
  return 'color-mix(in srgb, var(--text-muted) 65%, transparent)'
}

function spotlightMaxPct(monthlyPcts = []) {
  const raw = Math.max(0, ...monthlyPcts.map((n) => Number(n) || 0))
  return Math.max(20, Math.ceil(raw / 20) * 20)
}

function hideBrokenImage(event) {
  event.target.style.display = 'none'
}

function toggleMonthExpand(month) {
  expandedMonths.value = {
    ...expandedMonths.value,
    [month]: !expandedMonths.value[month],
  }
}

function detailHref(item) {
  if (!item?.target) return undefined
  if (item.target.startsWith('x:')) return `/x/${item.target.slice(2)}`
  return item.url || `/resource/${encodeURIComponent(item.target)}`
}

function playVideo(item, segStart = 0, segEnd = 0) {
  if (!item?.target) return
  emit('play', { target: item.target, start: segStart, end: segEnd })
}

function playSelectedVideo() {
  playVideo(selectedVideo.value)
  selectedVideo.value = null
}

async function toggleFullscreen() {
  try {
    if (document.fullscreenElement) await document.exitFullscreen()
    else await replayHost.value?.requestFullscreen?.()
  } catch {
    // Ignore fullscreen rejection on unsupported devices
  }
}

function downloadSummaryCard() {
  if (!model.value) return
  const canvas = document.createElement('canvas')
  canvas.width = 1200
  canvas.height = 1500
  const ctx = canvas.getContext('2d')
  const style = getComputedStyle(document.body)
  const bgPrimary = style.getPropertyValue('--bg-primary').trim() || 'rgb(15, 20, 25)'
  const bgSecondary = style.getPropertyValue('--bg-secondary').trim() || 'rgb(26, 34, 44)'
  const textPrimary = style.getPropertyValue('--text-primary').trim() || 'rgb(245, 247, 250)'
  const textSecondary = style.getPropertyValue('--text-secondary').trim() || 'rgb(180, 190, 200)'
  const accentPrimary = style.getPropertyValue('--accent-primary').trim() || 'rgb(142, 201, 29)'

  const grad = ctx.createLinearGradient(0, 0, 1200, 1500)
  grad.addColorStop(0, bgPrimary)
  grad.addColorStop(1, bgSecondary)
  ctx.fillStyle = grad
  ctx.fillRect(0, 0, 1200, 1500)

  ctx.fillStyle = accentPrimary
  ctx.font = 'bold 28px sans-serif'
  ctx.fillText(`NYXIA REPLAY · ${model.value.year}`, 80, 110)

  ctx.fillStyle = textPrimary
  ctx.font = 'bold 68px sans-serif'
  ctx.fillText(`${model.value.year} 年度觀看回顧`, 80, 200)

  ctx.fillStyle = textSecondary
  ctx.font = '30px sans-serif'
  const narrative = model.value.analysis?.narrative || '每一次觀看，都留下屬於你的軌跡。'
  ctx.fillText(narrative.slice(0, 34), 80, 265)

  const cards = [
    ['看過的影片', `${model.value.summary.videos || 0} 部`],
    ['有效觀看', durationLabel(model.value.summary.watch_seconds)],
    ['最長連續觀看', `${model.value.summary.streak || 0} 天`],
    ['解鎖成就', `${model.value.unlockedCount} / ${model.value.achievements.length}`],
  ]
  cards.forEach(([label, val], idx) => {
    const col = idx % 2
    const row = Math.floor(idx / 2)
    const x = 80 + col * 530
    const y = 340 + row * 210
    ctx.fillStyle = bgSecondary
    ctx.fillRect(x, y, 500, 180)
    ctx.strokeStyle = accentPrimary
    ctx.lineWidth = 2
    ctx.strokeRect(x, y, 500, 180)
    ctx.fillStyle = textSecondary
    ctx.font = '26px sans-serif'
    ctx.fillText(label, x + 36, y + 62)
    ctx.fillStyle = textPrimary
    ctx.font = 'bold 54px sans-serif'
    ctx.fillText(val, x + 36, y + 135)
  })

  ctx.fillStyle = accentPrimary
  ctx.font = 'bold 32px sans-serif'
  ctx.fillText('年度 TOP 5 作品', 80, 840)

  model.value.topSpotlights.slice(0, 5).forEach((item, idx) => {
    const y = 910 + idx * 96
    ctx.fillStyle = textPrimary
    ctx.font = 'bold 30px sans-serif'
    const title = (item.title || item.target).slice(0, 26)
    ctx.fillText(`${idx + 1}. ${title}`, 80, y)
    ctx.fillStyle = textSecondary
    ctx.font = '24px sans-serif'
    ctx.fillText(
      `${formatPercent(item.share_pct)} 觀看占比 · ${durationLabel(item.seconds)}`,
      80,
      y + 38
    )
  })

  const link = document.createElement('a')
  link.href = canvas.toDataURL('image/png')
  link.download = `nyxia-replay-${model.value.year}.png`
  link.click()
}

function moveChapter(delta) {
  const total = model.value?.chapters?.length || 0
  if (!total) return
  chapterIndex.value = Math.max(0, Math.min(total - 1, chapterIndex.value + delta))
  if (chapterIndex.value === total - 1) autoplayChapters.value = false
}

function onKeydown(event) {
  if (event.key === 'Escape') {
    if (selectedVideo.value) selectedVideo.value = null
    if (showChapters.value) showChapters.value = false
    return
  }
  if (!showChapters.value) return
  if (event.key === 'ArrowRight') moveChapter(1)
  if (event.key === 'ArrowLeft') moveChapter(-1)
}

watch(autoplayChapters, (active) => {
  clearInterval(chapterTimer)
  if (active) chapterTimer = setInterval(() => moveChapter(1), 5000)
})

watch(showChapters, (open) => {
  if (!open) autoplayChapters.value = false
})

onMounted(() => {
  document.addEventListener('keydown', onKeydown)
})

onBeforeUnmount(() => {
  clearInterval(chapterTimer)
  document.removeEventListener('keydown', onKeydown)
})
</script>

<template>
  <div ref="replayHost" class="replay-root flex flex-col gap-8 text-text-primary">
    <!-- Top Control Bar -->
    <div
      class="flex flex-wrap items-center justify-between gap-3 rounded-2xl border border-white/10 bg-bg-secondary p-4 shadow-sm"
    >
      <div class="flex flex-wrap items-center gap-3">
        <CustomSelect v-model="selectedYear" :options="years" aria-label="回顧年份" />
        <button
          type="button"
          class="rounded-lg border border-white/10 bg-bg-primary px-4 py-2 text-sm text-text-primary transition-colors duration-200 hover:bg-opacity-80 disabled:opacity-50"
          :disabled="busy"
          @click="emit('refresh')"
        >
          {{ busy ? '載入中…' : '重新整理回顧' }}
        </button>
        <span
          v-if="model"
          class="rounded-full border border-white/10 px-3 py-1 text-xs text-text-secondary"
        >
          {{ model.provisional ? '今年持續更新中' : '已保存的年度快照' }}
        </span>
      </div>

      <div v-if="hasData" class="flex flex-wrap items-center gap-2">
        <button
          type="button"
          class="flex items-center gap-2 rounded-lg border border-white/10 bg-bg-primary px-3 py-2 text-sm text-text-primary transition-colors duration-200 hover:bg-opacity-80"
          @click="showChapters = true"
        >
          <svg
            class="h-4 w-4"
            viewBox="0 0 24 24"
            fill="none"
            stroke="currentColor"
            stroke-width="2"
          >
            <rect x="3" y="4" width="18" height="16" rx="2" />
            <path d="M8 9h8M8 13h5" />
          </svg>
          <span>章節簡報</span>
        </button>
        <button
          type="button"
          class="flex items-center gap-2 rounded-lg border border-white/10 bg-bg-primary px-3 py-2 text-sm text-text-primary transition-colors duration-200 hover:bg-opacity-80"
          @click="downloadSummaryCard"
        >
          <svg
            class="h-4 w-4"
            viewBox="0 0 24 24"
            fill="none"
            stroke="currentColor"
            stroke-width="2"
          >
            <path d="M12 3v12m0 0l-4-4m4 4l4-4M4 17v2a2 2 0 002 2h12a2 2 0 002-2v-2" />
          </svg>
          <span>儲存年度摘要圖</span>
        </button>
        <button
          type="button"
          class="flex items-center gap-2 rounded-lg border border-white/10 bg-bg-primary px-3 py-2 text-sm text-text-primary transition-colors duration-200 hover:bg-opacity-80"
          @click="toggleFullscreen"
        >
          <svg
            class="h-4 w-4"
            viewBox="0 0 24 24"
            fill="none"
            stroke="currentColor"
            stroke-width="2"
          >
            <path
              d="M8 3H5a2 2 0 00-2 2v3m18 0V5a2 2 0 00-2-2h-3m0 18h3a2 2 0 002-2v-3M3 16v3a2 2 0 002 2h3"
            />
          </svg>
          <span>全螢幕</span>
        </button>
      </div>
    </div>

    <!-- Empty State -->
    <div
      v-if="!model || !hasData"
      class="flex flex-col items-center justify-center gap-4 rounded-2xl border border-white/10 bg-bg-secondary p-12 text-center shadow-md"
    >
      <svg
        class="h-12 w-12 text-accent-primary"
        viewBox="0 0 24 24"
        fill="none"
        stroke="currentColor"
        stroke-width="1.5"
      >
        <rect x="2" y="4" width="20" height="16" rx="2" />
        <polygon points="10,9 16,12 10,15" fill="currentColor" stroke="none" />
      </svg>
      <h2 class="text-2xl font-bold">{{ year }} 年度回顧尚無觀看紀錄</h2>
      <p class="max-w-md text-sm text-text-secondary">
        完成站內播放後，系統會累積真實觀看軌跡並為你打造專屬的年度回顧報告。
      </p>
    </div>

    <template v-else>
      <!-- 1. Hero Banner & 6-Card Bento Grid -->
      <section
        class="replay-hero relative overflow-hidden rounded-2xl border border-white/10 p-6 md:p-10"
      >
        <!-- Diagonal Tilted Cover Collage -->
        <div
          v-if="collageCovers.length"
          class="replay-collage pointer-events-none absolute inset-0 grid grid-cols-6 gap-2 opacity-20"
          aria-hidden="true"
        >
          <img
            v-for="(item, idx) in collageCovers"
            :key="`hero-bg-${idx}-${item.target}`"
            :src="coverUrlForTarget(item.target)"
            alt=""
            loading="lazy"
            class="aspect-video w-full rounded object-cover"
            @error="hideBrokenImage"
          />
        </div>
        <div class="replay-hero-scrim pointer-events-none absolute inset-0" aria-hidden="true" />

        <div class="relative z-10 flex flex-col items-center gap-3 py-6 text-center">
          <div
            class="flex items-center gap-2 text-sm font-semibold tracking-widest text-accent-primary"
          >
            <svg class="h-5 w-5" viewBox="0 0 24 24" fill="currentColor">
              <path d="M12 2l2.4 7.4H22l-6.2 4.5 2.4 7.4L12 16.8l-6.2 4.5 2.4-7.4L2 9.4h7.6z" />
            </svg>
            <span>NYXIA REPLAY</span>
          </div>
          <h2 class="text-4xl font-extrabold tracking-tight md:text-5xl">
            {{ model.year }} 年度觀看回顧
          </h2>
          <p class="max-w-2xl text-base text-text-secondary md:text-lg">
            {{ model.analysis.narrative }}
          </p>
          <p class="text-sm text-text-muted">這些是你的一些年度亮點…</p>
        </div>

        <!-- Bento Row 1: 3 Stat Cards -->
        <div class="relative z-10 mt-6 grid gap-4 md:grid-cols-3">
          <!-- Card 1: Videos Watched -->
          <article
            class="replay-bento-card relative flex flex-col items-center justify-between overflow-hidden rounded-xl border border-white/10 p-6 text-center"
          >
            <span class="self-start text-xs font-semibold tracking-wider text-accent-primary">
              {{ model.year }} 年度統計
            </span>
            <div class="my-4 flex flex-col items-center gap-1">
              <span class="text-5xl font-extrabold tracking-tight md:text-6xl">
                {{ model.summary.videos || 0 }}
              </span>
              <span class="text-sm font-medium text-text-secondary">部看過的影片</span>
              <span
                v-if="model.previousYear?.has_data"
                class="mt-1 flex items-center gap-1 text-xs text-text-muted"
              >
                <svg class="h-3 w-3 text-accent-primary" viewBox="0 0 12 12" fill="currentColor">
                  <path v-if="model.previousYear.deltas.videos >= 0" d="M6 2l4 7H2z" />
                  <path v-else d="M6 10L2 3h8z" />
                </svg>
                <span>
                  {{
                    model.previousYear.deltas.videos >= 0
                      ? `比去年多 ${model.previousYear.deltas.videos} 部`
                      : `比去年少 ${Math.abs(model.previousYear.deltas.videos)} 部`
                  }}
                </span>
              </span>
            </div>
            <div class="flex flex-col items-center">
              <span class="text-2xl font-bold">{{ model.summary.discoveries || 0 }}</span>
              <span class="text-xs text-text-muted">部今年新發現</span>
            </div>
          </article>

          <!-- Card 2: Achievements Unlocked -->
          <article
            class="replay-bento-card relative flex flex-col items-center justify-between overflow-hidden rounded-xl border border-white/10 p-6 text-center"
          >
            <span class="self-start text-xs font-semibold tracking-wider text-accent-secondary">
              里程碑成就
            </span>
            <div class="my-4 flex flex-col items-center gap-1">
              <span class="text-5xl font-extrabold tracking-tight md:text-6xl">
                {{ model.unlockedCount }}
              </span>
              <span class="text-sm font-medium text-text-secondary">項解鎖的成就</span>
              <span class="mt-1 text-xs text-text-muted">
                共 {{ model.achievements.length }} 項年度里程碑
              </span>
            </div>
            <div class="grid w-full grid-cols-2 gap-3 border-t border-white/10 pt-3">
              <div class="flex flex-col items-center">
                <span class="text-lg font-bold">{{
                  durationLabel(model.summary.watch_seconds)
                }}</span>
                <span class="text-xs text-text-muted">有效觀看時長</span>
              </div>
              <div class="flex flex-col items-center">
                <span class="text-lg font-bold">{{ model.rareUnlockedCount }}</span>
                <span class="text-xs text-text-muted">項稀有以上成就</span>
              </div>
            </div>
          </article>

          <!-- Card 3: Longest Streak -->
          <article
            class="replay-bento-card relative flex flex-col items-center justify-between overflow-hidden rounded-xl border border-white/10 p-6 text-center"
          >
            <span class="self-start text-xs font-semibold tracking-wider text-accent-tertiary">
              持續觀看紀錄
            </span>
            <div class="my-4 flex flex-col items-center gap-1">
              <span class="text-5xl font-extrabold tracking-tight md:text-6xl">
                {{ model.streakDetail?.days || 0 }} 天
              </span>
              <span class="text-sm font-medium text-text-secondary">最長連續觀看天數</span>
              <span v-if="model.streakDetail?.start" class="mt-1 text-xs text-text-muted">
                {{ formatDateWithWeekday(model.streakDetail.start) }} 至
                {{ formatDateWithWeekday(model.streakDetail.end) }}
              </span>
            </div>
            <div class="flex flex-col items-center">
              <span class="text-2xl font-bold">{{ model.streakDetail?.videos?.length || 0 }}</span>
              <span class="text-xs text-text-muted">部期間觀看影片</span>
            </div>
          </article>
        </div>

        <!-- Bento Row 2: Top 3 Video Cover Cards -->
        <div v-if="model.topSpotlights.length" class="relative z-10 mt-4 grid gap-4 md:grid-cols-3">
          <button
            v-for="(item, idx) in model.topSpotlights.slice(0, 3)"
            :key="`top3-${item.target}`"
            type="button"
            class="group relative flex min-h-56 flex-col justify-between overflow-hidden rounded-xl border border-white/10 bg-bg-secondary p-5 text-left transition-transform duration-200 hover:-translate-y-0.5"
            @click="selectedVideo = item"
          >
            <img
              :src="coverUrlForTarget(item.target)"
              alt=""
              loading="lazy"
              class="absolute inset-0 h-full w-full object-cover opacity-55 transition-transform duration-300 group-hover:scale-105"
              @error="hideBrokenImage"
            />
            <div class="replay-card-scrim absolute inset-0" aria-hidden="true" />
            <div class="relative z-10 flex items-center justify-between gap-2">
              <span
                class="rounded-full bg-bg-secondary px-2.5 py-0.5 text-xs font-bold text-accent-primary"
              >
                TOP {{ idx + 1 }}
              </span>
              <span
                class="rounded-full bg-bg-secondary/85 px-2.5 py-0.5 text-xs text-text-secondary backdrop-blur-sm"
                >點擊查看詳情</span
              >
            </div>
            <div class="relative z-10 flex flex-col gap-3">
              <h3 class="line-clamp-2 text-xl font-bold leading-snug text-text-primary">
                {{ item.title }}
              </h3>
              <div class="grid grid-cols-2 gap-3">
                <div>
                  <p class="text-2xl font-extrabold">{{ formatPercent(item.share_pct) }}</p>
                  <p class="text-xs text-text-secondary">的觀看時間</p>
                </div>
                <div>
                  <p class="text-2xl font-extrabold">{{ item.sessions }}</p>
                  <p class="text-xs text-text-secondary">觀看階段數</p>
                </div>
              </div>
            </div>
          </button>
        </div>
      </section>

      <!-- 2. Year Comparison Section -->
      <section class="rounded-2xl border border-white/10 bg-bg-secondary p-6 shadow-md md:p-8">
        <h3 class="mb-6 text-center text-2xl font-bold">你的年度比較成果</h3>
        <div class="flex flex-col gap-6">
          <div
            v-for="row in comparisonRows"
            :key="row.id"
            class="flex flex-col gap-3 sm:flex-row sm:items-center sm:gap-5"
          >
            <div
              class="flex h-14 w-14 shrink-0 items-center justify-center rounded-xl border border-white/10 bg-bg-primary text-accent-primary"
            >
              <svg
                v-if="row.id === 'hours'"
                class="h-7 w-7"
                viewBox="0 0 24 24"
                fill="none"
                stroke="currentColor"
                stroke-width="2"
              >
                <circle cx="12" cy="12" r="9" />
                <path d="M12 7v5l3 2" />
              </svg>
              <svg
                v-else-if="row.id === 'videos'"
                class="h-7 w-7"
                viewBox="0 0 24 24"
                fill="none"
                stroke="currentColor"
                stroke-width="2"
              >
                <rect x="2" y="5" width="20" height="14" rx="2" />
                <polygon points="10,9 15,12 10,15" fill="currentColor" stroke="none" />
              </svg>
              <svg
                v-else
                class="h-7 w-7"
                viewBox="0 0 24 24"
                fill="none"
                stroke="currentColor"
                stroke-width="2"
              >
                <rect x="3" y="4" width="18" height="17" rx="2" />
                <path d="M16 2v4M8 2v4M3 10h18" />
              </svg>
            </div>
            <div class="min-w-0 flex-1">
              <div class="mb-2 flex flex-wrap items-baseline justify-between gap-2">
                <span class="text-sm font-medium text-text-secondary">{{ row.label }}</span>
                <span class="text-lg font-bold">{{ row.current }} {{ row.unit }}</span>
              </div>
              <div class="relative h-5 w-full overflow-hidden rounded bg-bg-primary">
                <div
                  class="h-full rounded bg-accent-primary transition-all duration-500"
                  :style="{ width: `${row.fillPct}%` }"
                />
              </div>
              <div class="relative mt-1 h-6">
                <div
                  class="absolute top-0 flex -translate-x-1/2 flex-col items-center"
                  :style="{ left: `${row.markerPct}%` }"
                >
                  <svg
                    class="h-2.5 w-2.5 text-text-secondary"
                    viewBox="0 0 10 10"
                    fill="currentColor"
                  >
                    <path d="M5 1l4 8H1z" />
                  </svg>
                  <span class="whitespace-nowrap text-xs text-text-muted">{{ row.hint }}</span>
                </div>
              </div>
            </div>
          </div>
        </div>
      </section>

      <!-- 3. Release Era Breakdown (Donut + Callout Boxes) -->
      <section class="rounded-2xl border border-white/10 bg-bg-secondary p-6 shadow-md md:p-8">
        <div class="mb-6 flex flex-wrap items-center gap-5 text-sm">
          <span class="flex items-center gap-2">
            <span class="h-3 w-3 rounded-sm bg-accent-primary" />
            <span>新品（{{ model.year }} 年發行）</span>
          </span>
          <span class="flex items-center gap-2">
            <span class="h-3 w-3 rounded-sm bg-accent-secondary" />
            <span>近期作品（近三年）</span>
          </span>
          <span class="flex items-center gap-2">
            <span class="h-3 w-3 rounded-sm bg-accent-tertiary" />
            <span>經典作品</span>
          </span>
        </div>

        <div class="grid items-center gap-8 md:grid-cols-12">
          <div class="flex flex-col items-center justify-center md:col-span-4">
            <svg viewBox="0 0 180 180" class="h-44 w-44" role="img" aria-label="發行時期占比圖">
              <circle
                cx="90"
                cy="90"
                r="62"
                fill="none"
                stroke="currentColor"
                stroke-width="26"
                class="text-bg-primary"
              />
              <circle
                v-for="seg in donutSegments"
                :key="seg.key"
                cx="90"
                cy="90"
                r="62"
                fill="none"
                stroke-width="26"
                :stroke="`var(--${seg.token})`"
                :stroke-dasharray="seg.strokeDasharray"
                :stroke-dashoffset="seg.strokeDashoffset"
                transform="rotate(-90 90 90)"
              >
                <title>{{ seg.label }} · {{ formatPercent(seg.pct) }}</title>
              </circle>
            </svg>
          </div>

          <div class="grid gap-4 sm:grid-cols-2 md:col-span-8">
            <div class="rounded-xl bg-accent-primary p-5 text-bg-primary shadow-sm">
              <p class="text-4xl font-extrabold">{{ formatPercent(model.eraBreakdown.new_pct) }}</p>
              <p class="mt-1 text-base font-bold">新鮮出爐</p>
              <p class="mt-2 text-xs opacity-90">
                {{ model.year }} 年發行的新作品佔今年總觀看時間的比例
              </p>
            </div>
            <div class="rounded-xl border-2 border-dashed border-accent-primary p-5">
              <p class="text-4xl font-extrabold text-accent-primary">
                {{ formatPercent(model.eraBreakdown.discovery_pct) }}
              </p>
              <p class="mt-1 text-base font-bold text-text-primary">首次探索</p>
              <p class="mt-2 text-xs text-text-secondary">
                今年首次紀錄觀看的新作品佔總觀看時間的比例
              </p>
            </div>
          </div>
        </div>
      </section>

      <!-- 4. Genre Radar & Leader-Dotted Stats Split -->
      <section class="grid gap-6 lg:grid-cols-2">
        <!-- Left: Radar Chart -->
        <article
          class="flex flex-col items-center justify-between rounded-2xl border border-white/10 bg-bg-secondary p-6 shadow-md"
        >
          <div class="text-center">
            <h3 class="text-xl font-bold">品味成就視野</h3>
            <p class="mt-1 text-sm text-text-secondary">
              這張蛛網圖呈現了 {{ model.year }} 年你最常觀看的作品標籤
            </p>
          </div>

          <div
            v-if="radarGeometry && model.radarAxes.length >= 3"
            class="relative my-4 w-full max-w-xs"
          >
            <svg viewBox="0 0 300 290" class="w-full" role="img" aria-label="標籤偏好蛛網圖">
              <polygon
                v-for="(ring, rIdx) in radarGeometry.rings"
                :key="`ring-${rIdx}`"
                :points="ring"
                fill="none"
                stroke-width="1"
                class="replay-radar-grid"
              />
              <line
                v-for="(spoke, sIdx) in radarGeometry.spokes"
                :key="`spoke-${sIdx}`"
                :x1="spoke.x1"
                :y1="spoke.y1"
                :x2="spoke.x2"
                :y2="spoke.y2"
                stroke-width="1"
                class="replay-radar-grid"
              />
              <polygon
                :points="radarGeometry.dataPoints"
                fill="var(--accent-primary)"
                fill-opacity="0.35"
                stroke="var(--accent-primary)"
                stroke-width="2"
              />
              <circle
                v-for="(v, vIdx) in radarGeometry.vertices"
                :key="`v-${vIdx}`"
                :cx="v.x"
                :cy="v.y"
                r="4.5"
                fill="var(--accent-primary)"
                class="cursor-pointer"
                @mouseenter="hoveredRadar = v"
                @mouseleave="hoveredRadar = null"
              />
              <text
                v-for="(lbl, lIdx) in radarGeometry.labels"
                :key="`lbl-${lIdx}`"
                :x="lbl.x"
                :y="lbl.y"
                :text-anchor="lbl.textAnchor"
                dominant-baseline="middle"
                class="fill-current text-xs text-text-secondary"
              >
                {{ lbl.label }}
              </text>
            </svg>
            <div
              v-if="hoveredRadar"
              class="mt-2 rounded-lg border border-white/10 bg-bg-primary px-3 py-1.5 text-center text-xs text-text-primary"
            >
              {{ hoveredRadar.label }} · {{ durationLabel(hoveredRadar.seconds) }}
            </div>
          </div>
          <p v-else class="my-8 text-sm text-text-muted">
            累積至少三個標籤的觀看紀錄後，將顯示六軸蛛網圖。
          </p>
        </article>

        <!-- Right: Leader-Dotted Stats -->
        <article
          class="flex flex-col justify-between rounded-2xl border border-white/10 bg-bg-secondary p-6 shadow-md"
        >
          <div>
            <h3 class="text-center text-xl font-bold">數字會說話</h3>
            <ul class="mt-6 flex flex-col gap-4">
              <li
                v-for="row in leaderStats"
                :key="row.label"
                class="flex items-baseline gap-2 text-sm"
              >
                <span class="shrink-0 text-text-secondary">{{ row.label }}</span>
                <span class="replay-leader-line min-w-4 flex-1" />
                <span class="shrink-0 text-lg font-bold text-text-primary">{{ row.value }}</span>
              </li>
            </ul>
          </div>

          <div
            v-if="model.analysis.personalities?.length"
            class="mt-6 flex flex-wrap items-center gap-2 border-t border-white/10 pt-4"
          >
            <span class="text-xs text-text-muted">年度觀看人格：</span>
            <span
              v-for="p in model.analysis.personalities"
              :key="p.name"
              class="rounded-full border border-white/10 bg-bg-primary px-3 py-1 text-xs font-medium text-accent-primary"
            >
              {{ p.name }} · {{ p.score }} 分
            </span>
          </div>
        </article>
      </section>

      <!-- 5. Transition Collage Banner -->
      <section
        class="relative overflow-hidden rounded-2xl border border-white/10 px-6 py-10 text-center"
      >
        <div
          v-if="collageCovers.length"
          class="replay-collage pointer-events-none absolute inset-0 grid grid-cols-6 gap-2 opacity-20"
          aria-hidden="true"
        >
          <img
            v-for="(item, idx) in collageCovers.slice(0, 12)"
            :key="`mid-bg-${idx}-${item.target}`"
            :src="coverUrlForTarget(item.target)"
            alt=""
            loading="lazy"
            class="aspect-video w-full rounded object-cover"
            @error="hideBrokenImage"
          />
        </div>
        <div
          class="replay-transition-scrim pointer-events-none absolute inset-0"
          aria-hidden="true"
        />
        <p class="relative z-10 text-xl font-bold md:text-2xl">
          讓我們來仔細看看今年你看最多的這些作品…
        </p>
      </section>

      <!-- 6. Top 5 Video Spotlights -->
      <section v-if="model.topSpotlights.length" class="flex flex-col gap-6">
        <article
          v-for="(spot, sIdx) in model.topSpotlights"
          :key="`spot-${spot.target}`"
          class="relative overflow-hidden rounded-2xl border border-white/10 bg-bg-secondary p-6 shadow-lg md:p-8"
          :style="{
            background: `linear-gradient(135deg, color-mix(in srgb, ${rankColorMix(sIdx)} 18%, var(--bg-secondary)), var(--bg-secondary) 75%)`,
          }"
        >
          <img
            :src="coverUrlForTarget(spot.target)"
            alt=""
            loading="lazy"
            class="pointer-events-none absolute inset-0 h-full w-full object-cover opacity-30"
            @error="hideBrokenImage"
          />
          <div
            class="replay-spotlight-scrim pointer-events-none absolute inset-0"
            aria-hidden="true"
          />

          <div class="relative z-10 flex flex-col gap-6">
            <!-- Top Actions + Title & KPIs -->
            <div class="flex flex-wrap items-start justify-between gap-4">
              <div class="flex flex-wrap items-center gap-2">
                <button
                  type="button"
                  class="flex items-center gap-2 rounded-lg bg-accent-primary px-4 py-2 text-sm font-semibold text-bg-primary transition-opacity duration-200 hover:opacity-90"
                  @click="playVideo(spot)"
                >
                  <svg class="h-4 w-4" viewBox="0 0 24 24" fill="currentColor">
                    <polygon points="6,4 20,12 6,20" />
                  </svg>
                  <span>站內播放</span>
                </button>
                <RouterLink
                  :to="detailHref(spot)"
                  :target="embedded ? '_top' : undefined"
                  class="rounded-lg border border-white/10 bg-bg-primary px-4 py-2 text-sm text-text-primary transition-colors duration-200 hover:bg-opacity-80"
                >
                  前往詳情
                </RouterLink>
              </div>

              <div class="flex flex-col gap-2 text-left md:items-end md:text-right">
                <div class="flex flex-wrap items-center gap-2 md:justify-end">
                  <span
                    class="rounded-full border border-white/10 bg-bg-primary px-2.5 py-0.5 text-xs font-bold"
                    :style="{ color: rankColorMix(sIdx) }"
                  >
                    #{{ sIdx + 1 }}
                  </span>
                  <span
                    v-if="spot.first_in_year"
                    class="rounded-full bg-accent-primary px-2.5 py-0.5 text-xs font-semibold text-bg-primary"
                  >
                    {{ model.year }} 年首次觀看
                  </span>
                </div>
                <h3 class="text-2xl font-extrabold md:text-3xl">{{ spot.title }}</h3>
                <p class="text-sm text-text-secondary">{{ spot.tagline }}</p>
                <div class="mt-2 flex flex-wrap gap-6 md:justify-end">
                  <div>
                    <p class="text-2xl font-extrabold">{{ formatPercent(spot.share_pct) }}</p>
                    <p class="text-xs text-text-muted">總觀看時間</p>
                  </div>
                  <div>
                    <p class="text-2xl font-extrabold">{{ spot.sessions }}</p>
                    <p class="text-xs text-text-muted">觀看階段數</p>
                  </div>
                  <div>
                    <p class="text-2xl font-extrabold">{{ spot.longest_streak }} 天</p>
                    <p class="text-xs text-text-muted">最長連看天數</p>
                  </div>
                </div>
              </div>
            </div>

            <!-- 12-Month Vertical Bar Chart -->
            <div class="replay-border rounded-xl border bg-bg-primary p-4">
              <div class="mb-2 flex items-center justify-between text-xs text-text-muted">
                <span>各月份觀看分布（佔此作品年度時長 %）</span>
                <span v-if="hoveredSpotlight?.target === spot.target">
                  {{ hoveredSpotlight.month }} 月 · {{ formatPercent(hoveredSpotlight.pct) }}
                </span>
              </div>
              <div class="flex gap-2">
                <div
                  class="flex h-32 shrink-0 flex-col justify-between pb-5 text-right text-[10px] text-text-muted"
                >
                  <span>{{ spotlightMaxPct(spot.monthly_pcts) }}%</span>
                  <span>{{ Math.round(spotlightMaxPct(spot.monthly_pcts) / 2) }}%</span>
                  <span>&lt;1%</span>
                </div>
                <div class="relative flex h-36 flex-1 items-end gap-2">
                  <div
                    class="pointer-events-none absolute inset-x-0 top-0 bottom-5 flex flex-col justify-between"
                    aria-hidden="true"
                  >
                    <div class="replay-chart-gridline w-full" />
                    <div class="replay-chart-gridline w-full" />
                    <div class="replay-chart-gridline w-full" />
                  </div>
                  <div
                    v-for="(pct, mIdx) in spot.monthly_pcts"
                    :key="`${spot.target}-m-${mIdx}`"
                    class="relative z-10 flex h-full min-w-0 flex-1 flex-col items-center justify-end gap-1"
                    @mouseenter="hoveredSpotlight = { target: spot.target, month: mIdx + 1, pct }"
                    @mouseleave="hoveredSpotlight = null"
                  >
                    <div class="flex w-full flex-1 items-end">
                      <div
                        class="w-full rounded-t transition-all duration-300"
                        :style="{
                          height: `${pct > 0 ? Math.max(4, (pct / spotlightMaxPct(spot.monthly_pcts)) * 100) : 0}%`,
                          backgroundColor: rankColorMix(sIdx),
                        }"
                      />
                    </div>
                    <span class="text-[11px] text-text-muted">{{ mIdx + 1 }}月</span>
                  </div>
                </div>
              </div>
            </div>

            <!-- Tags & Hot Segments -->
            <div
              v-if="spot.tags.length || spot.segments.length"
              class="flex flex-wrap items-center gap-2"
            >
              <span
                v-for="tag in spot.tags"
                :key="`${spot.target}-tag-${tag}`"
                class="rounded-full border border-white/10 bg-bg-primary px-3 py-1 text-xs text-text-secondary"
              >
                {{ tag }}
              </span>
              <button
                v-for="seg in spot.segments"
                :key="`${spot.target}-seg-${seg.start}`"
                type="button"
                class="rounded-full border border-white/10 bg-bg-secondary px-3 py-1 text-xs text-accent-primary transition-colors duration-200 hover:bg-bg-primary"
                @click="playVideo(spot, seg.start, seg.end)"
              >
                重溫片段 {{ seg.start }}–{{ seg.end }}s
              </button>
            </div>
          </div>
        </article>
      </section>

      <!-- 7. All-Year Monthly Stacked Bar Chart -->
      <section class="rounded-2xl border border-white/10 bg-bg-secondary p-6 shadow-md md:p-8">
        <div class="mb-6 text-center">
          <h3 class="text-2xl font-bold">各月份觀看時間</h3>
          <p class="mt-1 text-sm text-text-secondary">依前五大作品與其它作品堆疊呈現全年時間分布</p>
        </div>

        <div class="relative">
          <div class="flex gap-3">
            <div
              class="flex h-60 shrink-0 flex-col justify-between pb-6 text-right text-[11px] text-text-muted"
            >
              <span>{{ stackedMonthly.maxPct }}%</span>
              <span>{{ Math.round(stackedMonthly.maxPct / 2) }}%</span>
              <span>&lt;1%</span>
            </div>
            <div class="replay-border relative flex h-64 flex-1 items-end gap-2 border-b pb-2">
              <div
                class="pointer-events-none absolute inset-x-0 top-0 bottom-7 flex flex-col justify-between"
                aria-hidden="true"
              >
                <div class="replay-chart-gridline w-full" />
                <div class="replay-chart-gridline w-full" />
                <div class="replay-chart-gridline w-full" />
              </div>
              <div
                v-for="bar in stackedMonthly.bars"
                :key="`stack-${bar.month}`"
                class="relative z-10 flex h-full min-w-0 flex-1 cursor-pointer flex-col items-center justify-end gap-1"
                @mouseenter="hoveredMonthBar = bar"
                @mouseleave="hoveredMonthBar = null"
                @focus="hoveredMonthBar = bar"
                tabindex="0"
              >
                <div
                  class="flex w-full flex-1 flex-col-reverse justify-start overflow-hidden rounded-t"
                >
                  <div
                    v-for="seg in bar.segments"
                    :key="`seg-${bar.month}-${seg.target}`"
                    class="w-full transition-opacity duration-150"
                    :style="{
                      height: `${Math.max(2, (seg.yearSharePct / stackedMonthly.maxPct) * 100)}%`,
                      backgroundColor: rankColorMix(seg.rankIndex),
                    }"
                  />
                </div>
                <span class="text-xs text-text-muted">{{ bar.month }}月</span>
              </div>
            </div>
          </div>

          <!-- Interactive Tooltip Card -->
          <div
            v-if="hoveredMonthBar"
            class="mt-4 rounded-xl border border-white/10 bg-bg-primary p-4 shadow-md"
          >
            <div class="flex flex-wrap items-center justify-between gap-2">
              <p class="text-sm font-bold text-accent-primary">
                今年有 {{ formatPercent(hoveredMonthBar.sharePct) }} 的觀看時間是在
                {{ hoveredMonthBar.month }} 月（{{ durationLabel(hoveredMonthBar.seconds) }}）
              </p>
            </div>
            <div
              v-if="hoveredMonthBar.topVideos.length"
              class="mt-3 grid gap-2 sm:grid-cols-2 lg:grid-cols-3"
            >
              <div
                v-for="v in hoveredMonthBar.topVideos"
                :key="`tip-${hoveredMonthBar.month}-${v.target}`"
                class="flex items-center gap-2.5 rounded-lg border border-white/10 bg-bg-secondary p-2"
              >
                <img
                  :src="coverUrlForTarget(v.target)"
                  :alt="v.title"
                  class="h-10 w-16 shrink-0 rounded object-cover"
                  @error="hideBrokenImage"
                />
                <div class="min-w-0 flex-1">
                  <p class="truncate text-xs font-medium">{{ v.title }}</p>
                  <p class="text-[11px] text-text-muted">
                    {{ formatPercent(v.month_share_pct) }} · {{ durationLabel(v.seconds) }}
                  </p>
                </div>
              </div>
            </div>
          </div>
        </div>
      </section>

      <!-- 8. Longest Streak Spotlight -->
      <section
        v-if="model.streakDetail && model.streakDetail.days > 0"
        class="rounded-2xl border border-white/10 bg-bg-secondary p-6 text-center shadow-md md:p-8"
      >
        <h3 class="text-2xl font-bold">最長的連續觀看天數：{{ model.streakDetail.days }}</h3>
        <div class="mx-auto my-6 max-w-2xl">
          <div
            class="relative flex items-center justify-between border-t-2 border-accent-primary pt-3"
          >
            <span class="text-xs font-medium text-text-secondary">
              {{ formatDateWithWeekday(model.streakDetail.start) }}
            </span>
            <span class="text-xs font-medium text-text-secondary">
              {{ formatDateWithWeekday(model.streakDetail.end) }}
            </span>
          </div>
        </div>
        <p class="mb-5 text-sm text-text-secondary">
          在這段時間內，你觀看了 {{ model.streakDetail.videos.length }} 部不同的作品
        </p>
        <div class="flex flex-wrap justify-center gap-4">
          <button
            v-for="v in model.streakDetail.videos"
            :key="`streak-${v.target}`"
            type="button"
            class="group flex w-40 flex-col overflow-hidden rounded-xl border border-white/10 bg-bg-primary text-left transition-transform duration-200 hover:-translate-y-0.5"
            @click="selectedVideo = model.allVideos.find((x) => x.target === v.target) || v"
          >
            <img
              :src="coverUrlForTarget(v.target)"
              :alt="v.title"
              loading="lazy"
              class="aspect-video w-full object-cover"
              @error="hideBrokenImage"
            />
            <span class="p-2.5 text-xs font-medium line-clamp-2">{{ v.title }}</span>
          </button>
        </div>
      </section>

      <!-- 9. Explore All Watched Videos (Timeline vs Grid) -->
      <section class="rounded-2xl border border-white/10 bg-bg-secondary p-6 shadow-md md:p-8">
        <h3 class="text-center text-2xl font-bold">探索今年看過的作品</h3>
        <div class="mt-4 flex justify-center border-b border-white/10">
          <button
            type="button"
            class="border-b-2 px-5 py-2.5 text-sm font-medium transition-colors duration-200"
            :class="
              exploreMode === 'timeline'
                ? 'border-accent-primary text-accent-primary'
                : 'border-transparent text-text-secondary hover:text-text-primary'
            "
            @click="exploreMode = 'timeline'"
          >
            時間軸檢視
          </button>
          <button
            type="button"
            class="border-b-2 px-5 py-2.5 text-sm font-medium transition-colors duration-200"
            :class="
              exploreMode === 'grid'
                ? 'border-accent-primary text-accent-primary'
                : 'border-transparent text-text-secondary hover:text-text-primary'
            "
            @click="exploreMode = 'grid'"
          >
            方格檢視
          </button>
        </div>

        <!-- Timeline View -->
        <div v-if="exploreMode === 'timeline'" class="relative mt-8 flex flex-col gap-10">
          <div
            class="pointer-events-none absolute top-0 bottom-0 left-4 hidden w-0.5 border-l-2 border-dotted border-accent-primary md:left-1/2 md:block"
            aria-hidden="true"
          />
          <div
            v-for="(m, idx) in timelineMonths"
            :key="`tl-${m.month}`"
            class="relative grid gap-4 md:grid-cols-2"
          >
            <div :class="idx % 2 === 0 ? 'md:col-start-2 md:pl-8' : 'md:col-start-1 md:pr-8'">
              <div class="mb-3 flex items-center justify-between">
                <span class="text-lg font-bold text-accent-primary">{{ m.month }} 月</span>
                <span class="text-xs text-text-muted">{{ durationLabel(m.seconds) }}</span>
              </div>
              <div class="grid grid-cols-2 gap-3 sm:grid-cols-3">
                <button
                  v-for="v in expandedMonths[m.month] ? m.videos : m.videos.slice(0, 6)"
                  :key="`tl-${m.month}-${v.target}`"
                  type="button"
                  class="group relative overflow-hidden rounded-lg border border-white/10 bg-bg-primary text-left"
                  @click="selectedVideo = model.allVideos.find((x) => x.target === v.target) || v"
                >
                  <img
                    :src="coverUrlForTarget(v.target)"
                    :alt="v.title"
                    loading="lazy"
                    class="aspect-[3/4] w-full object-cover transition-transform duration-200 group-hover:scale-105"
                    @error="hideBrokenImage"
                  />
                  <span
                    v-if="v.first_in_year"
                    class="absolute top-0 right-0 left-0 bg-accent-primary px-1.5 py-0.5 text-center text-[10px] font-bold text-bg-primary"
                  >
                    {{ model.year }} 年首次觀看
                  </span>
                  <span
                    class="absolute right-2 bottom-2 rounded bg-bg-secondary px-1.5 py-0.5 text-[11px] font-bold text-text-primary shadow-sm"
                  >
                    {{ formatPercent(v.month_share_pct) }}
                  </span>
                </button>
              </div>
              <button
                v-if="m.videos.length > 6"
                type="button"
                class="mt-3 rounded-lg border border-white/10 bg-bg-primary px-3 py-1.5 text-xs text-text-secondary hover:text-text-primary"
                @click="toggleMonthExpand(m.month)"
              >
                {{ expandedMonths[m.month] ? '收合' : `顯示更多（共 ${m.videos.length} 部）` }}
              </button>
            </div>
          </div>
        </div>

        <!-- Grid View -->
        <div v-else class="mt-8 grid grid-cols-2 gap-4 sm:grid-cols-3 lg:grid-cols-4">
          <button
            v-for="v in model.allVideos"
            :key="`grid-${v.target}`"
            type="button"
            class="group relative overflow-hidden rounded-xl border border-white/10 bg-bg-primary text-left"
            @click="selectedVideo = v"
          >
            <img
              :src="coverUrlForTarget(v.target)"
              :alt="v.title"
              loading="lazy"
              class="aspect-video w-full object-cover transition-transform duration-200 group-hover:scale-105"
              @error="hideBrokenImage"
            />
            <div class="flex flex-col gap-1 p-3">
              <p class="line-clamp-1 text-sm font-semibold">{{ v.title }}</p>
              <p class="text-xs text-text-muted">
                {{ formatPercent(v.share_pct) }} · {{ durationLabel(v.seconds) }}
              </p>
            </div>
          </button>
        </div>
      </section>

      <!-- 10. Achievements Strip & FAQ -->
      <section class="rounded-2xl border border-white/10 bg-bg-secondary p-6 shadow-md md:p-8">
        <div class="mb-4 flex flex-wrap items-center justify-between gap-2">
          <h3 class="text-xl font-bold">年度解鎖成就</h3>
          <button
            v-if="privateViewing"
            type="button"
            class="rounded-lg border border-white/10 bg-bg-primary px-3 py-1 text-xs text-text-secondary"
            @click="revealSensitive = !revealSensitive"
          >
            {{ revealSensitive ? '隱藏成就細節' : '點擊以檢視成就' }}
          </button>
        </div>

        <div
          class="flex flex-wrap items-stretch gap-3 transition-all duration-200"
          :class="privateViewing && !revealSensitive ? 'blur-sm select-none' : ''"
        >
          <div
            class="flex min-w-44 flex-col justify-center rounded-xl border border-white/10 bg-bg-primary p-4"
          >
            <p class="text-3xl font-extrabold text-accent-primary">{{ model.unlockedCount }}</p>
            <p class="text-xs text-text-secondary">項已解鎖成就</p>
          </div>
          <div
            v-for="ach in model.achievements"
            :key="ach.key"
            class="relative flex w-24 flex-col items-center justify-center gap-1 rounded-xl border border-white/10 bg-bg-primary p-3 text-center"
            :class="ach.unlocked ? 'opacity-100' : 'opacity-40'"
            @mouseenter="hoveredAchievement = ach"
            @mouseleave="hoveredAchievement = null"
          >
            <svg
              class="h-7 w-7"
              :class="ach.unlocked ? 'text-accent-primary' : 'text-text-muted'"
              viewBox="0 0 24 24"
              fill="currentColor"
            >
              <path d="M12 2l2.4 7.4H22l-6.2 4.5 2.4 7.4L12 16.8l-6.2 4.5 2.4-7.4L2 9.4h7.6z" />
            </svg>
            <span class="line-clamp-2 text-[11px] font-medium">{{ ach.name }}</span>
          </div>
        </div>
        <p v-if="hoveredAchievement" class="mt-3 text-xs text-text-secondary">
          {{ hoveredAchievement.name }}（{{ hoveredAchievement.rarity }}）· 進度
          {{ Math.floor(hoveredAchievement.value) }} / {{ hoveredAchievement.threshold }}
        </p>
      </section>

      <!-- FAQ -->
      <section class="rounded-2xl border border-white/10 bg-bg-secondary p-6 shadow-md md:p-8">
        <h3 class="mb-4 text-center text-xl font-bold">常見問答</h3>
        <div class="mx-auto flex max-w-3xl flex-col gap-2">
          <div
            v-for="(item, fIdx) in faqItems"
            :key="item.q"
            class="rounded-xl border border-white/10 bg-bg-primary"
          >
            <button
              type="button"
              class="flex w-full items-center justify-between gap-3 px-4 py-3 text-left text-sm font-semibold"
              @click="openFaq = openFaq === fIdx ? -1 : fIdx"
            >
              <span>{{ item.q }}</span>
              <svg
                class="h-4 w-4 shrink-0 transition-transform duration-200"
                :class="openFaq === fIdx ? 'rotate-180' : ''"
                viewBox="0 0 24 24"
                fill="none"
                stroke="currentColor"
                stroke-width="2"
              >
                <path d="M6 9l6 6 6-6" />
              </svg>
            </button>
            <p v-if="openFaq === fIdx" class="px-4 pb-3 text-sm text-text-secondary">
              {{ item.a }}
            </p>
          </div>
        </div>
      </section>
    </template>

    <!-- Video Detail Modal -->
    <div
      v-if="selectedVideo"
      class="fixed inset-0 z-50 flex items-center justify-center bg-bg-primary/80 p-4 backdrop-blur-sm"
      role="dialog"
      aria-modal="true"
      @click.self="selectedVideo = null"
    >
      <div
        class="relative w-full max-w-xl rounded-2xl border border-white/10 bg-bg-secondary p-6 shadow-lg"
      >
        <button
          type="button"
          class="absolute top-4 right-4 flex h-8 w-8 items-center justify-center rounded-full border border-white/10 bg-bg-primary text-text-secondary hover:text-text-primary"
          aria-label="關閉"
          @click="selectedVideo = null"
        >
          <svg
            class="h-4 w-4"
            viewBox="0 0 24 24"
            fill="none"
            stroke="currentColor"
            stroke-width="2"
          >
            <path d="M18 6L6 18M6 6l12 12" />
          </svg>
        </button>

        <div class="flex flex-col gap-4">
          <img
            :src="coverUrlForTarget(selectedVideo.target)"
            :alt="selectedVideo.title"
            class="aspect-video w-full rounded-xl object-cover"
            @error="hideBrokenImage"
          />
          <h3 class="text-xl font-bold">{{ selectedVideo.title }}</h3>
          <div
            class="grid grid-cols-3 gap-3 rounded-xl border border-white/10 bg-bg-primary p-3 text-center"
          >
            <div>
              <p class="text-lg font-bold">{{ formatPercent(selectedVideo.share_pct) }}</p>
              <p class="text-xs text-text-muted">觀看占比</p>
            </div>
            <div>
              <p class="text-lg font-bold">{{ durationLabel(selectedVideo.seconds) }}</p>
              <p class="text-xs text-text-muted">有效時長</p>
            </div>
            <div>
              <p class="text-lg font-bold">{{ selectedVideo.sessions || 1 }}</p>
              <p class="text-xs text-text-muted">觀看階段</p>
            </div>
          </div>

          <div
            v-if="selectedVideo.monthly_pcts"
            class="flex h-24 items-end gap-1.5 rounded-xl bg-bg-primary p-3"
          >
            <div
              v-for="(pct, mIdx) in selectedVideo.monthly_pcts"
              :key="`modal-m-${mIdx}`"
              class="flex h-full flex-1 flex-col items-center justify-end gap-1"
            >
              <div
                class="w-full rounded-t bg-accent-primary"
                :style="{
                  height: `${pct > 0 ? Math.max(6, (pct / spotlightMaxPct(selectedVideo.monthly_pcts)) * 100) : 0}%`,
                }"
              />
              <span class="text-[10px] text-text-muted">{{ mIdx + 1 }}</span>
            </div>
          </div>

          <div class="flex flex-wrap gap-3">
            <button
              type="button"
              class="rounded-lg bg-accent-primary px-4 py-2 text-sm font-semibold text-bg-primary"
              @click="playSelectedVideo"
            >
              站內播放
            </button>
            <RouterLink
              :to="detailHref(selectedVideo)"
              :target="embedded ? '_top' : undefined"
              class="rounded-lg border border-white/10 bg-bg-primary px-4 py-2 text-sm text-text-primary"
              @click="selectedVideo = null"
            >
              影片詳情
            </RouterLink>
          </div>
        </div>
      </div>
    </div>

    <!-- Chapter Deck Modal -->
    <div
      v-if="showChapters && model?.chapters?.length"
      class="fixed inset-0 z-50 flex items-center justify-center bg-bg-primary/80 p-4 backdrop-blur-sm"
      role="dialog"
      aria-modal="true"
      @click.self="showChapters = false"
    >
      <div
        class="relative w-full max-w-2xl rounded-2xl border border-white/10 bg-bg-secondary p-6 shadow-lg"
      >
        <button
          type="button"
          class="absolute top-4 right-4 flex h-8 w-8 items-center justify-center rounded-full border border-white/10 bg-bg-primary text-text-secondary hover:text-text-primary"
          aria-label="關閉章節簡報"
          @click="showChapters = false"
        >
          <svg
            class="h-4 w-4"
            viewBox="0 0 24 24"
            fill="none"
            stroke="currentColor"
            stroke-width="2"
          >
            <path d="M18 6L6 18M6 6l12 12" />
          </svg>
        </button>

        <p class="text-xs text-text-muted">{{ chapterIndex + 1 }} / {{ model.chapters.length }}</p>
        <progress class="mt-2 w-full" :value="chapterIndex + 1" :max="model.chapters.length" />
        <div class="flex min-h-64 flex-col justify-center gap-4 py-6">
          <p class="text-xs tracking-widest text-accent-primary">{{ model.year }} WRAPPED</p>
          <h3 class="text-2xl font-bold">{{ model.chapters[chapterIndex].title }}</h3>
          <p class="text-lg leading-relaxed text-text-secondary">
            {{ model.chapters[chapterIndex].text }}
          </p>
        </div>
        <div class="flex flex-wrap gap-2">
          <button
            type="button"
            class="rounded-lg border border-white/10 bg-bg-primary px-4 py-2 text-sm disabled:opacity-40"
            :disabled="chapterIndex === 0"
            @click="moveChapter(-1)"
          >
            上一章
          </button>
          <button
            type="button"
            class="rounded-lg border border-white/10 bg-bg-primary px-4 py-2 text-sm disabled:opacity-40"
            :disabled="chapterIndex === model.chapters.length - 1"
            @click="moveChapter(1)"
          >
            下一章
          </button>
          <button
            type="button"
            class="rounded-lg border border-white/10 bg-bg-primary px-4 py-2 text-sm"
            @click="autoplayChapters = !autoplayChapters"
          >
            {{ autoplayChapters ? '暫停自動播放' : '自動播放' }}
          </button>
        </div>
      </div>
    </div>
  </div>
</template>

<style scoped>
.replay-hero {
  background: color-mix(in srgb, var(--accent-primary) 12%, var(--bg-secondary));
}
.replay-hero-scrim {
  background: radial-gradient(
    circle at 50% 25%,
    color-mix(in srgb, var(--accent-primary) 18%, transparent),
    color-mix(in srgb, var(--bg-primary) 86%, transparent) 78%
  );
}
.replay-collage {
  transform: rotate(-12deg) scale(1.25);
}
.replay-bento-card {
  background: color-mix(in srgb, var(--bg-primary) 72%, transparent);
  backdrop-filter: blur(8px);
}
.replay-card-scrim {
  background: linear-gradient(
    to top,
    color-mix(in srgb, var(--bg-primary) 92%, transparent) 10%,
    color-mix(in srgb, var(--bg-primary) 35%, transparent) 100%
  );
}
.replay-transition-scrim {
  background: linear-gradient(
    90deg,
    color-mix(in srgb, var(--bg-primary) 88%, transparent),
    color-mix(in srgb, var(--accent-secondary) 22%, var(--bg-primary)),
    color-mix(in srgb, var(--bg-primary) 88%, transparent)
  );
}
.replay-spotlight-scrim {
  background: linear-gradient(
    to bottom,
    color-mix(in srgb, var(--bg-secondary) 45%, transparent),
    color-mix(in srgb, var(--bg-secondary) 88%, transparent) 70%
  );
}
.replay-radar-grid {
  stroke: color-mix(in srgb, var(--text-muted) 38%, transparent);
}
.replay-leader-line {
  border-bottom: 2px dotted color-mix(in srgb, var(--text-muted) 45%, transparent);
}
.replay-border {
  border-color: var(--border-color, color-mix(in srgb, var(--text-muted) 22%, transparent));
}
.replay-chart-gridline {
  border-top: 1px solid color-mix(in srgb, var(--text-muted) 18%, transparent);
}
progress {
  accent-color: var(--accent-primary);
}
@media (prefers-reduced-motion: reduce) {
  .replay-root * {
    transition: none !important;
  }
}
</style>
