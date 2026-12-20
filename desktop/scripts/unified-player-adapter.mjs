// Replaces packaged ProgressScrubPreviewOverlay and VideoTimestampMarkerBar setup
// with the unified single-seekbar controller without modifying the host shell.
export function patchUnifiedPlayer(code, { parse, moduleUrl }) {
  const marker = '/*nassav-unified-player-addon*/'
  if (code.includes(marker)) return code

  const ast = parse(code, { sourceType: 'module' })

  const hasNameProp = (obj, name) =>
    obj?.type === 'ObjectExpression' &&
    obj.properties.some((p) => p.key?.name === '__name' && p.value?.value === name)

  function findUniqueComponent(name) {
    const matches = []
    for (const stmt of ast.program.body) {
      if (stmt.type !== 'VariableDeclaration') continue
      for (const decl of stmt.declarations) {
        if (
          hasNameProp(decl.init, name) ||
          (decl.init?.type === 'CallExpression' && hasNameProp(decl.init.arguments?.[0], name))
        ) {
          matches.push(decl)
        }
      }
    }
    if (matches.length !== 1) {
      throw new Error(`Cannot uniquely identify unified player component ${name}`)
    }
    return matches[0]
  }

  const overlayDecl = findUniqueComponent('ProgressScrubPreviewOverlay')
  const markerDecl = findUniqueComponent('VideoTimestampMarkerBar')

  const exportMap = new Map()
  for (const stmt of ast.program.body) {
    if (stmt.type !== 'ExportNamedDeclaration') continue
    for (const spec of stmt.specifiers || []) {
      if (spec.exported?.name && spec.local?.name) {
        exportMap.set(spec.exported.name, spec.local.name)
      }
    }
  }

  const requiredAliases = ['s', 'z', 'l', 'm', 'q']
  const missing = requiredAliases.filter((alias) => !exportMap.has(alias))
  if (missing.length > 0) {
    throw new Error(`Unified player runtime exports missing: ${missing.join(', ')}`)
  }

  const hLocal = exportMap.get('s')
  const refLocal = exportMap.get('z')
  const watchLocal = exportMap.get('l')
  const onMountedLocal = exportMap.get('m')
  const onBeforeUnmountLocal = exportMap.get('q')

  const addition = `
${marker}
import {
  createUnifiedOverlaySetup as __createUnifiedOverlaySetup,
  createTimestampMarkerBridgeSetup as __createTimestampMarkerBridgeSetup,
} from ${JSON.stringify(moduleUrl)};
${overlayDecl.id.name}.setup = __createUnifiedOverlaySetup({
  h: ${hLocal},
  ref: ${refLocal},
  watch: ${watchLocal},
  onMounted: ${onMountedLocal},
  onBeforeUnmount: ${onBeforeUnmountLocal},
});
${markerDecl.id.name}.setup = __createTimestampMarkerBridgeSetup({
  watch: ${watchLocal},
  onBeforeUnmount: ${onBeforeUnmountLocal},
});
`

  const result = `${code}\n${addition}`
  parse(result, { sourceType: 'module' })
  return result
}
