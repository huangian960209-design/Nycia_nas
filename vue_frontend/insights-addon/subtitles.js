// Add a shared Vue subtitle panel without remounting the preserved media player.
import { createApp } from 'vue'
import SubtitlePanel from '../src/components/SubtitlePanel.vue'
import { placeSubtitlePanel, syncReelSubtitlePanel } from '../src/lib/subtitle-placement.js'

export function mountSubtitles(video, target) {
  const holder = document.createElement('div')
  holder.dataset.nassavSubtitlePanel = target
  const controlsOnly = placeSubtitlePanel(video, holder)
  const reel = video.closest('.reel-root')
  const headless = Boolean(controlsOnly && !reel)
  const syncVisibility = () => {
    if (reel) {
      syncReelSubtitlePanel(video, holder, reel)
      return
    }
    holder.hidden = headless
  }
  syncVisibility()
  const observer = reel ? new MutationObserver(syncVisibility) : null
  if (reel && observer) {
    observer.observe(reel, {
      childList: true,
      subtree: true,
      attributes: true,
      attributeFilter: ['data-reel-current'],
    })
  }
  const app = createApp(SubtitlePanel, {
    video,
    target,
    controlsOnly,
    headless,
    horizontalTracks: Boolean(reel),
  })
  app.mount(holder)
  return () => {
    observer?.disconnect()
    app.unmount()
    holder.remove()
  }
}
