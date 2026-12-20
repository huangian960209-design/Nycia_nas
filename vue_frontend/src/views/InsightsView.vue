<script setup>
import { computed, onBeforeUnmount, onMounted, ref, watch } from 'vue'
import { vPanelMotion } from '../lib/content-transition.js'
import { insightsApi, resourceApi } from '../api/index.js'
import CustomSelect from '../components/CustomSelect.vue'
import ConfirmDialog from '../components/ConfirmDialog.vue'
import InsightsCinemaPlayer from '../components/InsightsCinemaPlayer.vue'
import InsightsRelationshipMap from '../components/InsightsRelationshipMap.vue'
import InsightsCalendar from '../components/InsightsCalendar.vue'
import InsightsAnnualReplay from '../components/InsightsAnnualReplay.vue'
import { durationLabel, recommendationReason } from '../lib/insights-presentation.js'
import { flushInsights, setInsightsConfiguration } from '../lib/insights-collector.js'
import { usePrivateViewing } from '../composables/usePrivateViewing.js'
import { useToastStore } from '../stores/toast.js'

const toast = useToastStore()
const embedded = window.parent !== window
const today = new Date()
const localDate = (date) =>
  `${date.getFullYear()}-${String(date.getMonth() + 1).padStart(2, '0')}-${String(date.getDate()).padStart(2, '0')}`
const start = ref(`${today.getFullYear()}-01-01`)
const end = ref(localDate(today))
const preset = ref('year')
const tab = ref('overview')
const groups = [
  ['概覽', ['overview']],
  ['內容偏好', ['videos', 'people', 'tags']],
  ['觀看行為', ['timeline']],
  ['影片片段', ['segments']],
  ['收藏與成就', ['photos', 'achievements']],
  ['年度回顧', ['wrapped']],
]
const group = computed(() => groups.find(([, keys]) => keys.includes(tab.value)))
const data = ref(null)
const settings = ref(null)
const loading = ref(false)
const busy = ref(false)
const error = ref('')
const { privateViewing, togglePrivate } = usePrivateViewing()
const highlightCollection = ref(null)
const collections = ref([])
const selectedCollection = ref('')
const showClear = ref(false)
const player = ref(null)
const universeMapRef = ref(null)
const recap = ref(null)

function openPlayer(item) {
  if (!item?.target) return
  player.value = item
}

function closePlayer() {
  const wasFromUniverse = Boolean(player.value?.fromUniverse)
  player.value = null
  if (wasFromUniverse) {
    universeMapRef.value?.releaseCapture?.()
  }
}
const year = ref(today.getFullYear())
const yearOptions = computed(() =>
  Array.from({ length: 10 }, (_, index) => ({
    value: today.getFullYear() - index,
    label: `${today.getFullYear() - index} 年`,
  }))
)
let requestId = 0
const button =
  'insights-border shrink-0 rounded-lg border bg-bg-secondary px-4 py-2 text-text-primary transition-colors duration-200 hover:bg-bg-primary disabled:opacity-50'
const tabs = [
  ['overview', '概覽'],
  ['videos', '影片'],
  ['people', '人物'],
  ['tags', '標籤'],
  ['timeline', '時間分布'],
  ['segments', '片段'],
  ['photos', '照片'],
  ['achievements', '成就'],
  ['wrapped', '年度回顧'],
  ['settings', '資料設定'],
]
const periods = [
  { value: 'week', label: '最近七天' },
  { value: 'month', label: '本月' },
  { value: 'year', label: '今年' },
  { value: 'custom', label: '自訂期間' },
]
const hoveredTrend = ref(null)
const summary = computed(() => data.value?.summary || {})
const metrics = computed(() => [
  { id: 'watch', label: '有效播放', value: durationLabel(summary.value.watch_seconds) },
  { id: 'videos', label: '觀看影片', value: `${summary.value.videos || 0} 部` },
  { id: 'days', label: '活躍天數', value: `${summary.value.active_days || 0} 天` },
  { id: 'replay', label: '重播內容', value: durationLabel(summary.value.replay_seconds) },
])
const timeline = computed(() =>
  Object.entries(data.value?.timeline || {})
    .filter(([, seconds]) => seconds > 0)
    .sort(([a], [b]) => a.localeCompare(b))
)
const maxDay = computed(() => Math.max(1, ...timeline.value.map(([, seconds]) => seconds)))
const maxTagSeconds = computed(() =>
  Math.max(1, ...(data.value?.tags || []).map((tag) => tag.seconds))
)
const trendWindow = computed(() => {
  if (!timeline.value.length)
    return { min: 0, max: 1, firstLabel: start.value, lastLabel: end.value }
  const firstActive = Date.parse(timeline.value[0][0] + 'T12:00:00')
  const lastActive = Date.parse(timeline.value[timeline.value.length - 1][0] + 'T12:00:00')
  const periodStart = Date.parse(start.value + 'T12:00:00')
  const periodEnd = Date.parse(end.value + 'T12:00:00')
  const activeSpan = lastActive - firstActive
  const periodSpan = Math.max(86400000, periodEnd - periodStart)
  if (timeline.value.length === 1 || activeSpan < periodSpan * 0.4) {
    return {
      min: firstActive,
      max: lastActive,
      firstLabel: timeline.value[0][0],
      lastLabel: timeline.value[timeline.value.length - 1][0],
    }
  }
  return { min: periodStart, max: periodEnd, firstLabel: start.value, lastLabel: end.value }
})
const trendPoints = computed(() => {
  if (!timeline.value.length) return []
  const { min, max } = trendWindow.value
  const span = max - min
  return timeline.value.map(([date, seconds]) => {
    const t = Date.parse(date + 'T12:00:00')
    const x = span <= 0 ? 316 : 56 + ((t - min) / span) * 524
    const y = 134 - (seconds / maxDay.value) * 114
    return { date, seconds, x: Math.round(x * 10) / 10, y: Math.round(y * 10) / 10 }
  })
})
const trendAreaPoints = computed(() => {
  if (trendPoints.value.length < 2) return ''
  const pts = trendPoints.value
  return `${pts[0].x},134 ${pts.map((p) => `${p.x},${p.y}`).join(' ')} ${pts[pts.length - 1].x},134`
})
const maxHour = computed(() => Math.max(1, ...Object.values(data.value?.hours || {})))
const weights = [
  ['time', '觀看時間'],
  ['replay', '重播內容'],
  ['favorite', '收藏'],
  ['coverage', '覆蓋率'],
  ['recent', '近期活躍'],
]
const formatTime = durationLabel

async function load() {
  const id = ++requestId
  loading.value = true
  error.value = ''
  try {
    await flushInsights()
    const response = await insightsApi.overview({ start: start.value, end: end.value })
    if (id === requestId) data.value = response.data
  } catch (err) {
    if (id === requestId) error.value = err?.message || '洞察載入失敗，請重試'
  } finally {
    if (id === requestId) loading.value = false
  }
}
function changePeriod() {
  if (preset.value === 'custom') return
  const date = new Date()
  end.value = localDate(date)
  if (preset.value === 'week') date.setDate(date.getDate() - 6)
  if (preset.value === 'month') date.setDate(1)
  if (preset.value === 'year') date.setMonth(0, 1)
  start.value = localDate(date)
  void load()
}
async function saveSettings(patch) {
  busy.value = true
  try {
    const response = await insightsApi.updateSettings(patch)
    settings.value = response.data
    setInsightsConfiguration(response.data)
    toast.success('洞察設定已更新')
  } catch (err) {
    toast.error(err?.message || '設定儲存失敗')
  } finally {
    busy.value = false
  }
}
async function clear() {
  busy.value = true
  try {
    await insightsApi.clear()
    const result = await insightsApi.settings()
    settings.value = result.data
    setInsightsConfiguration(result.data)
    recap.value = null
    await load()
    toast.success('統計已清除，記錄已暫停')
  } catch (err) {
    toast.error(err?.message || '清除失敗')
  } finally {
    busy.value = false
  }
}
async function buildRecap() {
  busy.value = true
  try {
    const response = await insightsApi.recap(year.value)
    recap.value = response.data
  } catch (err) {
    toast.error(err?.message || '回顧載入失敗')
  } finally {
    busy.value = false
  }
}
async function favorite(item) {
  busy.value = true
  try {
    if (item.target.startsWith('x:'))
      await insightsApi.updateXVideo(item.target, { is_favorite: !item.favorite })
    else await resourceApi.updateStatus(item.target, { is_favorite: !item.favorite })
    await load()
  } catch (err) {
    toast.error(err?.message || '收藏更新失敗')
  } finally {
    busy.value = false
  }
}
async function highlights() {
  busy.value = true
  try {
    const result = await insightsApi.highlights({ start: start.value, end: end.value })
    highlightCollection.value = (await insightsApi.collection(result.data.id)).data
    selectedCollection.value = result.data.id
    collections.value = (await insightsApi.collections()).data
    toast.success(`已建立「${result.data.name}」收藏清單`)
  } catch (err) {
    toast.error(err?.message || '精華清單建立失敗')
  } finally {
    busy.value = false
  }
}
async function loadCollection() {
  if (!selectedCollection.value) {
    highlightCollection.value = null
    return
  }
  try {
    highlightCollection.value = (await insightsApi.collection(selectedCollection.value)).data
  } catch (err) {
    toast.error(err?.message || '清單載入失敗')
  }
}
watch(tab, (nextTab) => {
  if (nextTab === 'wrapped' && (!recap.value || recap.value.summary?.year !== year.value)) {
    void buildRecap()
  }
})
watch(year, () => {
  if (tab.value === 'wrapped') void buildRecap()
})
onMounted(async () => {
  try {
    const response = await insightsApi.settings()
    settings.value = response.data
    setInsightsConfiguration(response.data)
    collections.value = (await insightsApi.collections()).data
  } catch {
    error.value = '無法讀取統計設定，請重新整理'
  }
  await load()
})
onBeforeUnmount(() => {
  requestId += 1
})
</script>

<template>
  <div v-panel-motion="tab" class="flex flex-col gap-6 text-text-primary">
    <header class="flex flex-wrap items-end justify-between gap-4">
      <div class="flex flex-col gap-2">
        <p class="text-sm tracking-widest text-accent-primary">YOUR VIDEO INSIGHTS</p>
        <h1 class="text-3xl font-semibold">觀看洞察</h1>
        <p class="text-text-secondary">
          探索你的影片世界。所有分析於本機完成，無需 AI 或 API Key。
        </p>
      </div>
      <div class="flex flex-wrap items-center gap-3">
        <button :class="button" @click="tab = 'settings'">資料設定</button
        ><label class="flex items-center gap-2 text-sm"
          ><input v-model="privateViewing" type="checkbox" @change="togglePrivate" />隱私觀看</label
        >
        <CustomSelect
          v-model="preset"
          :options="periods"
          aria-label="統計期間"
          @change="changePeriod"
        />
        <button :class="button" :disabled="loading" @click="load">重新整理</button>
      </div>
    </header>
    <form
      v-if="preset === 'custom'"
      class="flex flex-wrap items-center gap-3"
      @submit.prevent="load"
    >
      <label
        >開始 <input v-model="start" type="date" required class="rounded-lg bg-bg-secondary p-2"
      /></label>
      <label
        >結束 <input v-model="end" type="date" required class="rounded-lg bg-bg-secondary p-2"
      /></label>
      <button :class="button" :disabled="loading">套用</button>
    </form>
    <p
      v-if="settings && !settings.enabled"
      class="rounded-lg border border-white/10 bg-bg-secondary p-4 text-text-secondary"
    >
      統計記錄已暫停。既有資料仍可瀏覽，可在資料設定中重新啟用。
    </p>
    <p v-if="error" role="alert" class="text-accent-danger">{{ error }}</p>
    <p v-if="loading" role="status" class="text-text-muted">正在整理觀看軌跡…</p>
    <nav class="flex flex-wrap gap-2" aria-label="洞察分類">
      <button
        v-for="[label, keys] in groups"
        :key="label"
        :class="[button, keys.includes(tab) ? 'text-accent-primary' : 'text-text-secondary']"
        :aria-current="keys.includes(tab) ? 'page' : undefined"
        @click="tab = keys[0]"
      >
        {{ label }}
      </button>
    </nav>
    <nav v-if="group && group[1].length > 1" class="flex gap-3" aria-label="分類子頁">
      <button
        v-for="key in group[1]"
        :key="key"
        :class="[button, tab === key ? 'text-accent-primary' : '']"
        @click="tab = key"
      >
        {{ tabs.find((item) => item[0] === key)?.[1] }}
      </button>
    </nav>

    <template v-if="data">
      <section v-if="tab === 'overview'" class="flex flex-col gap-6">
        <button
          type="button"
          class="wrapped-banner insights-border flex flex-wrap items-center justify-between gap-6 rounded-2xl border p-8 text-left shadow-sm transition-transform duration-200 hover:-translate-y-0.5"
          @click="tab = 'wrapped'"
        >
          <span class="flex flex-col gap-2">
            <span
              class="flex items-center gap-2 text-xs font-semibold tracking-widest text-accent-primary"
            >
              <svg class="h-4 w-4" viewBox="0 0 24 24" fill="currentColor">
                <path d="M12 2l2.4 7.4H22l-6.2 4.5 2.4 7.4L12 16.8l-6.2 4.5 2.4-7.4L2 9.4h7.6z" />
              </svg>
              <span>YOUR YEAR IN VIDEO</span>
            </span>
            <span class="text-3xl font-bold md:text-4xl">{{ today.getFullYear() }} Wrapped</span>
            <span class="text-sm text-text-secondary">每一次觀看，都留下屬於你的軌跡。</span>
          </span>
          <span
            class="inline-flex items-center gap-2 rounded-xl bg-accent-primary px-5 py-2.5 text-sm font-semibold text-bg-primary shadow-sm"
          >
            <span>探索年度回顧</span>
            <svg
              class="h-4 w-4"
              viewBox="0 0 24 24"
              fill="none"
              stroke="currentColor"
              stroke-width="2.5"
            >
              <path d="M5 12h14m-6-6l6 6-6 6" />
            </svg>
          </span>
        </button>

        <div class="grid grid-cols-2 gap-4 md:grid-cols-4">
          <article
            v-for="item in metrics"
            :key="item.id"
            class="insights-card flex flex-col justify-between gap-3 p-5 shadow-sm"
          >
            <div class="flex items-center justify-between gap-2">
              <p class="text-sm font-medium text-text-secondary">{{ item.label }}</p>
              <span
                class="flex h-8 w-8 items-center justify-center rounded-lg bg-bg-primary text-accent-primary"
              >
                <svg
                  v-if="item.id === 'watch'"
                  class="h-4 w-4"
                  viewBox="0 0 24 24"
                  fill="none"
                  stroke="currentColor"
                  stroke-width="2"
                >
                  <circle cx="12" cy="12" r="9" />
                  <path d="M12 7v5l3 2" />
                </svg>
                <svg
                  v-else-if="item.id === 'videos'"
                  class="h-4 w-4"
                  viewBox="0 0 24 24"
                  fill="none"
                  stroke="currentColor"
                  stroke-width="2"
                >
                  <rect x="2" y="5" width="20" height="14" rx="2" />
                  <polygon points="10,9 15,12 10,15" fill="currentColor" stroke="none" />
                </svg>
                <svg
                  v-else-if="item.id === 'days'"
                  class="h-4 w-4"
                  viewBox="0 0 24 24"
                  fill="none"
                  stroke="currentColor"
                  stroke-width="2"
                >
                  <rect x="3" y="4" width="18" height="17" rx="2" />
                  <path d="M16 2v4M8 2v4M3 10h18" />
                </svg>
                <svg
                  v-else
                  class="h-4 w-4"
                  viewBox="0 0 24 24"
                  fill="none"
                  stroke="currentColor"
                  stroke-width="2"
                >
                  <path d="M3 12a9 9 0 109-9 9.75 9.75 0 00-6.74 2.74L3 8" />
                  <path d="M3 3v5h5" />
                </svg>
              </span>
            </div>
            <p class="text-3xl font-bold">{{ item.value }}</p>
          </article>
        </div>

        <p class="text-sm text-text-muted">
          {{ start }} → {{ end }} ·
          有效播放扣除暫停、緩衝與跳轉；多播放器的有效時間分別累計。舊觀看次數不推算成觀看時長。
        </p>

        <div class="grid grid-cols-12 gap-4">
          <article class="insights-card col-span-12 flex flex-col gap-4 p-6 lg:col-span-7">
            <div class="flex flex-wrap items-center justify-between gap-2">
              <h2 class="text-xl font-semibold">觀看時間趨勢</h2>
              <span v-if="hoveredTrend" class="text-xs font-medium text-accent-primary">
                {{ hoveredTrend.date }} · {{ formatTime(hoveredTrend.seconds) }}
              </span>
            </div>
            <p v-if="!timeline.length" class="text-text-muted">此期間尚無有效播放資料。</p>
            <svg
              v-else
              viewBox="0 0 600 160"
              class="h-44 w-full text-accent-primary"
              role="img"
              aria-label="每日有效播放趨勢"
            >
              <line x1="56" y1="20" x2="580" y2="20" class="insights-gridline" stroke-width="1" />
              <line x1="56" y1="77" x2="580" y2="77" class="insights-gridline" stroke-width="1" />
              <line x1="56" y1="134" x2="580" y2="134" class="insights-gridline" stroke-width="1" />
              <text
                x="50"
                y="23"
                text-anchor="end"
                class="fill-current text-[10px] text-text-muted"
              >
                {{ formatTime(maxDay) }}
              </text>
              <text
                x="50"
                y="80"
                text-anchor="end"
                class="fill-current text-[10px] text-text-muted"
              >
                {{ formatTime(maxDay / 2) }}
              </text>
              <text
                x="50"
                y="137"
                text-anchor="end"
                class="fill-current text-[10px] text-text-muted"
              >
                0
              </text>
              <polygon
                v-if="trendAreaPoints"
                :points="trendAreaPoints"
                fill="currentColor"
                fill-opacity="0.14"
              />
              <polyline
                v-if="trendPoints.length > 1"
                :points="trendPoints.map((point) => point.x + ',' + point.y).join(' ')"
                fill="none"
                stroke="currentColor"
                stroke-width="2.5"
                stroke-linejoin="round"
                stroke-linecap="round"
              />
              <circle
                v-for="point in trendPoints"
                :key="point.date"
                :cx="point.x"
                :cy="point.y"
                r="4.5"
                fill="currentColor"
                class="cursor-pointer"
                @mouseenter="hoveredTrend = point"
                @mouseleave="hoveredTrend = null"
              >
                <title>{{ point.date }} · {{ formatTime(point.seconds) }}</title>
              </circle>
              <text
                x="56"
                y="152"
                text-anchor="start"
                class="fill-current text-[10px] text-text-muted"
              >
                {{ trendWindow.firstLabel }}
              </text>
              <text
                x="580"
                y="152"
                text-anchor="end"
                class="fill-current text-[10px] text-text-muted"
              >
                {{ trendWindow.lastLabel }}
              </text>
            </svg>
            <p class="text-xs text-text-muted">
              {{ trendWindow.firstLabel }} → {{ trendWindow.lastLabel }} · 僅呈現實際記錄
            </p>
          </article>

          <article class="insights-card col-span-12 flex flex-col gap-4 p-6 lg:col-span-5">
            <h2 class="text-xl font-semibold">觀看偏好</h2>
            <div
              v-for="item in data.tags.slice(0, 5)"
              :key="item.name"
              class="flex flex-col gap-1.5"
            >
              <div class="flex justify-between gap-4 text-sm">
                <span class="font-medium">{{ item.name }}</span>
                <span class="text-text-secondary">{{ formatTime(item.seconds) }}</span>
              </div>
              <div class="h-2.5 w-full overflow-hidden rounded-full bg-bg-primary">
                <div
                  class="h-full rounded-full bg-accent-primary transition-all duration-300"
                  :style="{ width: `${Math.min(100, (item.seconds / maxTagSeconds) * 100)}%` }"
                />
              </div>
            </div>
            <p v-if="!data.tags.length" class="text-text-muted">
              有標籤的觀看紀錄累積後，會顯示偏好分布。
            </p>
          </article>
        </div>

        <div class="grid grid-cols-1 gap-4 lg:grid-cols-2">
          <article class="insights-card flex flex-col gap-4 p-6">
            <h2 class="text-xl font-semibold">觀看軌跡</h2>
            <InsightsCalendar :start="start" :end="end" :timeline="data.timeline" />
            <p v-if="!summary.watch_seconds" class="text-text-secondary">
              還沒有實際播放紀錄。從資源詳情的「站內播放」開始，洞察會逐步累積。
            </p>
          </article>
          <article class="insights-card flex flex-col justify-between gap-4 p-6">
            <div class="flex flex-col gap-4">
              <h2 class="text-xl font-semibold">你的觀看偏好</h2>
              <p class="leading-relaxed text-text-secondary">{{ data.analysis.narrative }}</p>
              <div v-if="data.analysis.personalities?.length" class="flex flex-col gap-3">
                <div
                  v-for="personality in data.analysis.personalities"
                  :key="personality.name"
                  class="insights-border flex flex-col gap-1.5 rounded-xl border bg-bg-primary p-3"
                >
                  <div class="flex items-center justify-between gap-2 text-sm">
                    <span class="font-semibold text-accent-primary">{{ personality.name }}</span>
                    <span class="font-bold text-text-primary">{{ personality.score }} 分</span>
                  </div>
                  <div class="h-2 w-full overflow-hidden rounded-full bg-bg-secondary">
                    <div
                      class="h-full rounded-full bg-accent-primary"
                      :style="{ width: `${Math.min(100, Math.max(0, personality.score))}%` }"
                    />
                  </div>
                </div>
              </div>
            </div>
            <p class="text-xs text-text-muted">
              根據觀看行為的娛樂分類，並非真實人格評估。少於三部或十分鐘時不產生分類。
            </p>
          </article>
        </div>

        <article class="insights-card flex flex-col gap-3 p-6">
          <h2 class="text-xl font-semibold">你的影片宇宙</h2>
          <InsightsRelationshipMap
            ref="universeMapRef"
            :edges="data.relationships"
            :videos="data.videos"
            @play="openPlayer"
          />
        </article>

        <article class="insights-card flex flex-col gap-3 p-6">
          <h2 class="text-xl font-semibold">回味推薦</h2>
          <p class="text-sm text-text-muted">
            整合觀看、重播、現有收藏、覆蓋率與近期活躍權重，挑選值得再次播放的作品。
          </p>
          <div class="flex gap-4 overflow-x-auto pb-3">
            <button
              v-for="item in data.recommendations"
              :key="item.target"
              type="button"
              class="insights-card group w-60 shrink-0 overflow-hidden text-left transition-transform duration-200 hover:-translate-y-0.5"
              @click="openPlayer(item)"
            >
              <div class="aspect-video w-full overflow-hidden bg-bg-primary">
                <img
                  :src="
                    item.target.startsWith('x:')
                      ? '/nassav/api/xvideos/' + item.target.slice(2) + '/cover'
                      : resourceApi.getCoverUrl(item.target, 'medium')
                  "
                  :alt="item.title || item.target"
                  loading="lazy"
                  class="h-full w-full object-cover transition-transform duration-200 group-hover:scale-105"
                  @error="($event) => ($event.target.style.display = 'none')"
                />
              </div>
              <span class="flex flex-col gap-2 p-4">
                <span class="line-clamp-2 font-medium">{{ item.title || item.target }}</span>
                <span class="text-xs text-text-muted">
                  {{ item.target }} · {{ formatTime(item.seconds) }}
                </span>
                <span class="text-sm font-medium text-accent-primary">
                  {{ recommendationReason(item) }}
                </span>
              </span>
            </button>
            <p v-if="!data.recommendations.length" class="text-text-muted">
              完成實際觀看後，這裡會出現值得回味的作品。
            </p>
          </div>
        </article>
      </section>
      <section v-if="tab === 'videos'" class="flex flex-col gap-4">
        <h2 class="text-xl">影片排行 · 最多 100 部</h2>
        <article
          v-for="(item, index) in data.videos"
          :key="item.target"
          class="flex flex-wrap items-center gap-4 rounded-lg border border-white/10 bg-bg-secondary p-4"
        >
          <span class="text-xl text-accent-primary">{{ index + 1 }}</span>
          <div class="min-w-0 flex-1">
            <p>{{ item.title || item.target }}</p>
            <p class="text-sm text-text-secondary">
              {{ formatTime(item.seconds) }} · 覆蓋
              {{ item.coverage === null ? '未知' : `${(item.coverage * 100).toFixed(1)}%` }} · 重播
              {{ formatTime(item.replay_seconds) }}
            </p>
          </div>
          <button :class="button" @click="openPlayer(item)">播放</button>
          <RouterLink
            v-if="!item.target.startsWith('x:')"
            :to="item.url"
            :target="embedded ? '_top' : undefined"
            :class="button"
            >影片詳情</RouterLink
          >
          <button :class="button" :disabled="busy" @click="favorite(item)">
            {{ item.favorite ? '取消收藏' : '收藏' }}
          </button>
        </article>
        <p v-if="!data.videos.length" class="text-text-secondary">此期間尚無觀看影片。</p>
      </section>
      <section v-if="tab === 'people' || tab === 'tags'" class="flex flex-col gap-4">
        <h2 class="text-xl">{{ tab === 'people' ? '人物' : '標籤' }}偏好排行</h2>
        <article
          v-for="(item, index) in data[tab]"
          :key="item.name"
          class="flex items-center justify-between gap-4 rounded-lg border border-white/10 bg-bg-secondary p-4"
        >
          <span>{{ index + 1 }} · {{ item.name }}</span
          ><span class="text-accent-primary">{{ formatTime(item.seconds) }}</span>
        </article>
        <p class="text-sm text-text-muted">
          同一影片可以有多位人物或標籤，時間各自計入，合計可能超過總播放時長。
        </p>
      </section>
      <section
        v-if="tab === 'timeline'"
        class="flex flex-col gap-6 rounded-lg border border-white/10 bg-bg-secondary p-6"
      >
        <h2 class="text-xl">一天中的觀看時段</h2>
        <div class="flex h-48 items-end gap-1" role="img" aria-label="24 小時觀看時間分布">
          <div
            v-for="hour in 24"
            :key="hour"
            class="flex h-full min-w-0 flex-1 flex-col justify-end gap-2 text-center"
            :title="`${hour - 1} 時：${formatTime(data.hours[String(hour - 1)])}`"
          >
            <div
              class="min-h-1 rounded-t bg-accent-primary"
              :style="{ height: `${((data.hours[String(hour - 1)] || 0) / maxHour) * 85}%` }"
            />
            <span class="text-xs text-text-muted">{{ hour - 1 }}</span>
          </div>
        </div>
        <h2 class="text-xl">每日播放</h2>
        <div v-for="[day, seconds] in timeline" :key="day" class="flex items-center gap-3">
          <span class="w-24 shrink-0 text-sm">{{ day }}</span>
          <div
            class="h-2 rounded bg-accent-primary"
            :style="{ width: `${(seconds / maxDay) * 60}%` }"
          />
          <span class="text-sm text-text-secondary">{{ formatTime(seconds) }}</span>
        </div>
      </section>
      <section v-if="tab === 'segments'" class="flex flex-col gap-4">
        <div class="flex flex-wrap items-center justify-between gap-3">
          <h2 class="text-xl">熱門區間建議</h2>
          <button :class="button" :disabled="busy || !data.segments.length" @click="highlights">
            確認並建立精華收藏清單
          </button>
        </div>
        <p class="text-text-secondary">
          以五秒區塊累計播放覆蓋，僅建議曾重播的區間；確認前不修改你的片段標記。
        </p>
        <article
          v-for="item in data.segments"
          :key="`${item.target}:${item.start}`"
          class="flex flex-wrap items-center justify-between gap-3 rounded-lg border border-white/10 bg-bg-secondary p-4"
        >
          <div>
            <p>{{ item.title || item.target }}</p>
            <p class="text-sm text-text-secondary">
              {{ item.start }}–{{ item.end }} 秒 · {{ item.plays }} 次完整區塊等值播放
            </p>
          </div>
          <button :class="button" @click="openPlayer(item)">播放此區間</button>
        </article>
        <p v-if="!data.segments.length" class="text-text-muted">
          重播資料仍在累積，尚無熱門區間建議。
        </p>
        <div class="flex flex-wrap items-center gap-3">
          <label for="insights-collection">播放已儲存的收藏清單</label>
          <CustomSelect
            id="insights-collection"
            v-model="selectedCollection"
            :options="[
              { value: '', label: '選擇清單' },
              ...collections.map((item) => ({ value: item.id, label: item.name })),
            ]"
            @change="loadCollection"
          />
        </div>
        <article
          v-if="highlightCollection"
          class="flex flex-col gap-3 rounded-lg border border-white/10 bg-bg-secondary p-4"
        >
          <h3 class="text-lg">已儲存：{{ highlightCollection.collection.name }}</h3>
          <button
            v-for="item in highlightCollection.items"
            :key="item.id"
            :class="button"
            @click="
              openPlayer({
                target: item.resource.avid,
                title: item.resource.original_title || item.resource.avid,
                start: item.clip_start,
                end: item.clip_end,
              })
            "
          >
            {{ item.resource.original_title || item.resource.avid }} · {{ item.clip_start }}–{{
              item.clip_end
            }}
            秒
          </button>
        </article>
      </section>
      <section
        v-if="tab === 'photos'"
        class="flex flex-col gap-4 rounded-lg border border-white/10 bg-bg-secondary p-6"
      >
        <h2 class="text-xl">照片互動</h2>
        <p>
          瀏覽 {{ data.actions.PHOTO_VIEW || 0 }} 次 · 下載
          {{ data.actions.PHOTO_DOWNLOAD || 0 }} 次
        </p>
        <p class="text-text-muted">僅統計開始記錄後的操作，不以封面自動載入推算瀏覽次數。</p>
      </section>
      <section v-if="tab === 'achievements'" class="grid gap-4 md:grid-cols-3">
        <article
          v-for="achievement in data.achievements"
          :key="achievement.key"
          class="flex flex-col gap-3 rounded-lg border border-white/10 bg-bg-secondary p-6"
        >
          <h2
            class="text-xl"
            :class="achievement.unlocked ? 'text-accent-primary' : 'text-text-secondary'"
          >
            {{ achievement.name }}
          </h2>
          <p>{{ achievement.unlocked ? '已達成本期間里程碑' : '累積中的里程碑' }}</p>
          <div class="h-2.5 w-full overflow-hidden rounded-full bg-bg-primary">
            <div
              class="h-full rounded-full bg-accent-primary transition-all duration-300"
              :style="{
                width: `${Math.min(100, (achievement.value / Math.max(1, achievement.threshold)) * 100)}%`,
              }"
            />
          </div>
          <p class="text-xs text-text-muted">
            {{ Math.floor(achievement.value) }} / {{ achievement.threshold }}
            {{ achievement.key.includes('hours') || achievement.key === 'night50' ? '秒' : '' }}
          </p>
        </article>
      </section>
      <section v-if="tab === 'wrapped'">
        <InsightsAnnualReplay
          :recap="recap"
          :year="year"
          :years="yearOptions"
          :busy="busy"
          :embedded="embedded"
          :private-viewing="privateViewing"
          @update:year="year = $event"
          @refresh="buildRecap"
          @play="openPlayer"
        />
      </section>
      <section
        v-if="tab === 'settings' && settings"
        class="flex flex-col gap-6 rounded-lg border border-white/10 bg-bg-secondary p-6"
      >
        <div class="flex flex-wrap items-center gap-3">
          <h2 class="text-xl">本機資料管理</h2>
          <button
            :class="button"
            :disabled="busy"
            @click="saveSettings({ enabled: !settings.enabled })"
          >
            {{ settings.enabled ? '暫停統計' : '啟用統計' }}</button
          ><a href="/nassav/api/insights/data" :class="button" download>匯出統計 JSON</a
          ><button
            :class="[button, 'text-accent-danger']"
            :disabled="busy"
            @click="showClear = true"
          >
            清除統計
          </button>
        </div>
        <p class="text-text-secondary">
          清除只影響洞察紀錄、成就與回顧，影片、原有觀看次數、進度與收藏均保留。清除後會暫停統計，舊裝置佇列無法重新寫回。
        </p>
        <label class="flex flex-wrap items-center gap-3"
          >原始事件保留天數<input
            v-model.number="settings.raw_retention_days"
            class="w-24 rounded-lg bg-bg-primary p-2"
            type="number"
            min="7"
            max="3650"
          /><button
            :class="button"
            :disabled="busy"
            @click="saveSettings({ raw_retention_days: settings.raw_retention_days })"
          >
            儲存期限
          </button></label
        >
        <h3 class="text-lg">偏好權重</h3>
        <label v-for="[key, label] in weights" :key="key" class="flex items-center gap-4"
          ><span class="w-24">{{ label }}</span
          ><input
            v-model.number="settings.weights[key]"
            type="range"
            min="0"
            max="100"
            class="flex-1"
          /><span class="w-8">{{ settings.weights[key] }}</span></label
        >
        <button
          :class="button"
          :disabled="busy"
          @click="saveSettings({ weights: settings.weights })"
        >
          儲存權重
        </button>
        <p class="text-sm text-text-muted">
          近期活躍半衰期為 90
          天；歷史統計保持原始數值。原始事件依保留期限由排程清理，每日聚合長期保存。
        </p>
      </section>
    </template>
    <ConfirmDialog
      v-model:show="showClear"
      title="清除觀看洞察"
      message="確定清除所有洞察事件、統計、成就和回顧快照嗎？此操作無法復原，清除後會暫停統計。"
      type="danger"
      confirm-text="清除統計"
      @confirm="clear"
    />
    <InsightsCinemaPlayer
      v-if="player"
      :key="`${player.target}:${player.start || 0}`"
      :target="player.target"
      :title="player.title || ''"
      :start="player.start || 0"
      :end="player.end || 0"
      :from-universe="Boolean(player.fromUniverse)"
      @close="closePlayer"
    />
  </div>
</template>

<style scoped>
.wrapped-banner {
  background: linear-gradient(
    120deg,
    color-mix(in srgb, var(--accent-primary) 22%, var(--bg-secondary)),
    color-mix(in srgb, var(--accent-secondary) 20%, var(--bg-secondary))
  );
  min-height: 156px;
}
.insights-card {
  background: color-mix(in srgb, var(--bg-secondary) 90%, transparent);
  border: 1px solid var(--border-color, color-mix(in srgb, var(--text-muted) 22%, transparent));
  border-radius: var(--radius-lg, 16px);
}
.insights-border {
  border-color: var(--border-color, color-mix(in srgb, var(--text-muted) 22%, transparent));
}
.insights-gridline {
  stroke: color-mix(in srgb, var(--text-muted) 20%, transparent);
}
@media (prefers-reduced-motion: reduce) {
  * {
    scroll-behavior: auto !important;
    transition: none !important;
  }
}
</style>
