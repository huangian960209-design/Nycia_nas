// Replaces the packaged SavedQueuePresetEditor setup with the streamlined
// collapsible queue editor without modifying the preserved host shell.
export function patchSavedQueueEditor(code, { parse, moduleUrl }) {
  const marker = '/*nassav-saved-queue-editor-addon*/'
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
      throw new Error(`Cannot uniquely identify saved queue editor component ${name}`)
    }
    return matches[0]
  }

  const editorDecl = findUniqueComponent('SavedQueuePresetEditor')

  const exportMap = new Map()
  for (const stmt of ast.program.body) {
    if (stmt.type !== 'ExportNamedDeclaration') continue
    for (const spec of stmt.specifiers || []) {
      if (spec.exported?.name && spec.local?.name) {
        exportMap.set(spec.exported.name, spec.local.name)
      }
    }
  }

  const requiredAliases = ['s', 'z', 'c', 'l', 'a6', 'a2', 'G', 'r']
  const missing = requiredAliases.filter((alias) => !exportMap.has(alias))
  if (missing.length > 0) {
    throw new Error(`Saved queue editor runtime exports missing: ${missing.join(', ')}`)
  }

  const hLocal = exportMap.get('s')
  const refLocal = exportMap.get('z')
  const computedLocal = exportMap.get('c')
  const watchLocal = exportMap.get('l')
  const teleportLocal = exportMap.get('a6')
  const queueStoreLocal = exportMap.get('a2')
  const toastStoreLocal = exportMap.get('G')
  const resourceApiLocal = exportMap.get('r')

  const addition = `
${marker}
import { createSavedQueueEditorSetup as __createSavedQueueEditorSetup } from ${JSON.stringify(moduleUrl)};
${editorDecl.id.name}.setup = __createSavedQueueEditorSetup({
  h: ${hLocal},
  ref: ${refLocal},
  computed: ${computedLocal},
  watch: ${watchLocal},
  Teleport: ${teleportLocal},
  usePlaybackQueueStore: ${queueStoreLocal},
  useToastStore: ${toastStoreLocal},
  resourceApi: ${resourceApiLocal},
});
`

  const result = `${code}\n${addition}`
  parse(result, { sourceType: 'module' })
  return result
}
