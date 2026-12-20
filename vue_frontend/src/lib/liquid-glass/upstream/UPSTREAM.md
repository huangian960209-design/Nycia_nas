# Upstream Liquid Glass Source

- **Repository**: <https://github.com/bilalgursen/liquid-glass>
- **Commit SHA**: `ce60ac1563d41a28db965233eeb793e6608b7774`
- **License**: MIT (see [LICENSE](./LICENSE))
- **Vendored files**
  - `engine.ts` (`src/components/liquid-glass/engine.ts`)
  - `dom-snapshot.ts` (`src/components/liquid-glass/dom-snapshot.ts`)
  - `LICENSE` (`LICENSE`)

## Local integration changes

Keep the optional `GlassView.host` when updating the renderer. Nyxia places each oversized canvas inside a clipped decorative viewport. Hit testing and press animations still target the actual control.

The shared renderer stays available when glass is switched off. Its `wake()` schedules frames only while a surface or an external animation driver is registered. Adding either resumes rendering.

Window blur and document hiding release interrupted pulls and lights. Keep the optional `GlassView.cancelInteraction` callback so each surface also clears its own press and hover state.

Nyxia keeps the original shader sources, physics springs, rendering logic, and `dom-snapshot.ts`. When updating `engine.ts`, preserve the asynchronous startup patch and run `node --test tests/liquid-glass-engine.test.js` from `vue_frontend/`.

The button installer calls `warmupGlassEngine()` before attaching surfaces. Concurrent calls share the same promise. While the main program links, the page keeps its CSS controls. The renderer checks `KHR_parallel_shader_compile` once per frame before reading `LINK_STATUS`. On WebGL2 drivers without that extension, a fence with a zero-timeout poll lets the GPU process queued commands first.

`getGlassEngine()` only returns the initialized renderer. The installer can retain CSS controls if WebGL2 is unavailable, the context is lost during startup, linking fails, or compilation is still pending after 30 seconds. A lost renderer clears the shared reference so a subsequent warmup can create a new context.

## Why Only `engine.ts` and `dom-snapshot.ts` Are Vendored

Nyxia's official runtime frontend (`vue_frontend/scripts/current-frontend.mjs`) runs Vue 3 (`3.4.21`) + Vite 5 + Tailwind CSS v4 (`4.1.18`) on a preserved compiled sidebar host with incremental addon modules (`vue_frontend/insights-addon/`), rather than React 19 + `@ui-sdk/react`.

Both `engine.ts` (the shared WebGL2 renderer) and `dom-snapshot.ts` (the DOM-to-texture backdrop painter) have zero framework dependencies. Nyxia wraps them in a framework-agnostic DOM adapter (`../layer.ts`) modeled on upstream `glass-layer.tsx`.
