// Снимок только выбранных стабильных экранов. Текст, имена слоёв, ссылки
// прототипа и байты PNG не выходят за пределы текущего вызова Figma.
const { pageId, rootIds, before } = input
const out = {
  version: 2, pageId, ok: false, complete: false, roots: [], changes: [], structureChanged: [],
  linksChanged: [], unverified: [], errors: []
}
const validId = value => typeof value === 'string' && value.length > 0 && value.length < 220
const fields = ['geometry', 'sizing', 'text', 'visibility', 'appearance', 'prototype', 'png']
if (!validId(pageId) || !Array.isArray(rootIds) || rootIds.length < 1 || rootIds.length > 12 ||
    !rootIds.every(validId) || new Set(rootIds).size !== rootIds.length) {
  out.errors.push({ code: 'invalid-scope' })
  return out
}
if (before !== undefined && (!before || before.version !== out.version || before.pageId !== pageId ||
    !Array.isArray(before.roots) || before.roots.length !== rootIds.length ||
    !rootIds.every(id => before.roots.some(r => r && r.id === id)))) {
  out.errors.push({ code: 'different-baseline' })
  return out
}
const page = await figma.getNodeByIdAsync(pageId)
if (!page || page.type !== 'PAGE') {
  out.errors.push({ code: 'page' })
  return out
}
await figma.setCurrentPageAsync(page)
function canonical(v, visual = false) {
  if (v !== undefined && v === figma.mixed) return ['mixed']
  if (Array.isArray(v)) return v.map(item => canonical(item, visual))
  if (!v || typeof v !== 'object') return v
  const result = {}
  for (const key of Object.keys(v).sort()) {
    if (visual && key === 'boundVariables') continue
    result[key] = canonical(v[key], visual)
  }
  return result
}
// Недорогая проверка изменений. PNG сравнивается побайтно по отпечатку,
// отличия требуют просмотра экранов, включая возможное изменение кодирования.
function digest(data) {
  let a = 2166136261, b = 5381
  const str = typeof data === 'string'
  for (let i = 0; i < data.length; i++) {
    const code = str ? data.charCodeAt(i) : data[i]
    a = Math.imul(a ^ code, 16777619)
    b = (Math.imul(b, 33) ^ code)
  }
  return data.length + '-' + (a >>> 0).toString(16) + '-' + (b >>> 0).toString(16)
}
const hash = (data, visual = false) => digest(JSON.stringify(canonical(data, visual)))
const pick = (node, keys) => keys.map(k => k in node ? node[k] : null)
const positioning = ['x', 'y', 'width', 'height', 'rotation', 'relativeTransform', 'constraints']
const layout = ['layoutSizingHorizontal', 'layoutSizingVertical', 'layoutAlign', 'layoutGrow', 'layoutPositioning',
  'layoutMode', 'layoutWrap', 'minWidth', 'minHeight', 'maxWidth', 'maxHeight', 'textAutoResize',
  'itemSpacing', 'counterAxisSpacing', 'paddingLeft', 'paddingRight', 'paddingTop', 'paddingBottom']
const appearance = ('strokes effects layoutGrids strokeWeight strokeTopWeight strokeRightWeight strokeBottomWeight ' +
  'strokeLeftWeight strokeAlign strokeCap strokeJoin dashPattern cornerRadius topLeftRadius topRightRadius ' +
  'bottomLeftRadius bottomRightRadius cornerSmoothing vectorPaths textAlignHorizontal textAlignVertical ' +
  'paragraphIndent paragraphSpacing listSpacing hangingList hangingPunctuation leadingTrim textWrapStyle').split(' ')
const textAppearance = ['fontName', 'fontSize', 'fontWeight', 'letterSpacing', 'lineHeight', 'textCase',
  'textDecoration', 'fills']
const textFields = [...textAppearance, 'hyperlink', 'textStyleId', 'fillStyleId', 'boundVariables']
const styles = ['textStyleId', 'fillStyleId', 'strokeStyleId', 'effectStyleId', 'gridStyleId']
const styleCache = new Map(), varCache = new Map(), nodeCache = new Map()
async function lookup(cache, key, fn) {
  if (!cache.has(key)) cache.set(key, await fn(key))
  return cache.get(key)
}
function refs(v, aliases, destinations) {
  if (!v || typeof v !== 'object') return
  if (v.type === 'VARIABLE_ALIAS' && v.id) aliases.add(v.id)
  if (v.destinationId) destinations.add(v.destinationId)
  if (v.type === 'NODE' && v.value && typeof v.value === 'string') destinations.add(v.value)
  for (const child of Object.values(v)) refs(child, aliases, destinations)
}
function note(id, reason) {
  if (!out.unverified.some(r => r.id === id && r.reason === reason)) out.unverified.push({ id, reason })
}
async function snapshot(root) {
  const id = root.id
  const rows = { geometry: [], sizing: [], text: [], visibility: [], appearance: [], prototype: [], structure: [], links: [] }
  const ids = new Set()
  let broken = 0
  async function walk(n, path) {
    if (ids.size >= 5000) throw new Error('split')
    ids.add(n.id)
    rows.structure.push([path, n.id, n.type, n.name])
    rows.geometry.push([path, pick(n, positioning)])
    rows.sizing.push([path, pick(n, layout)])
    rows.visibility.push([path, pick(n, ['visible', 'opacity', 'clipsContent', 'isMask', 'blendMode'])])
    const reactions = 'reactions' in n ? n.reactions : []
    if (reactions?.length) rows.prototype.push([path, reactions])
    const stylesUsed = new Set(pick(n, styles).filter(validId))
    const aliases = new Set(), destinations = new Set()
    refs(n.boundVariables, aliases, destinations)
    refs(reactions, aliases, destinations)
    for (const paints of pick(n, ['fills', 'strokes', 'effects', 'layoutGrids'])) refs(paints, aliases, destinations)
    // В PNG корня нет скрытых состояний. Сравниваем графику каждого слоя
    // по значениям, оставляя ID стилей и переменных в отдельном отчёте.
    const visual = pick(n, appearance)
    if (n.type === 'TEXT') {
      if (n.hasMissingFont) note(id, 'missing-font')
      const runs = n.characters.length ? n.getStyledTextSegments(textFields) : []
      const segments = []
      for (const run of runs) {
        if (validId(run.textStyleId)) stylesUsed.add(run.textStyleId)
        if (validId(run.fillStyleId)) stylesUsed.add(run.fillStyleId)
        refs(run.hyperlink, aliases, destinations)
        refs(run.boundVariables, aliases, destinations)
        refs(run.fills, aliases, destinations)
        const style = hash(textAppearance.map(k => k in run ? run[k] : n[k]), true)
        const last = segments[segments.length - 1]
        if (last && last[1] === style) last[0] = run.end
        else segments.push([run.end, style])
      }
      visual.push(runs.length ? segments : pick(n, textAppearance))
      // Границы сегментов могут исчезнуть после привязки стиля. Сопоставляем
      // отдельно сам текст и ведущие из него ссылки, без ID стилей.
      rows.text.push([path, n.characters])
      const hyperlinks = n.characters.length ? n.getStyledTextSegments(['hyperlink']) : []
      for (const run of hyperlinks) if (run.hyperlink) rows.prototype.push([path, run.start, run.end, run.hyperlink])
    } else visual.push(n.fills)
    rows.appearance.push([path, hash(visual, true)])
    let master = null
    if (n.type === 'INSTANCE') {
      if (figma.skipInvisibleInstanceChildren) note(id, 'hidden-children')
      master = (await n.getMainComponentAsync())?.id || null
      if (!master) broken++
    }
    for (const key of stylesUsed) {
      const style = await lookup(styleCache, key, k => figma.getStyleByIdAsync(k))
      if (!style) broken++
      else refs(style.boundVariables, aliases, destinations)
    }
    for (const key of aliases) {
      const token = await lookup(varCache, key, k => figma.variables.getVariableByIdAsync(k))
      if (!token || token.resolveForConsumer(n)?.value == null) broken++
    }
    for (const key of destinations) {
      if (!await lookup(nodeCache, key, k => figma.getNodeByIdAsync(k))) broken++
    }
    if (master || aliases.size || stylesUsed.size) rows.links.push(
      [path, master, [...stylesUsed].sort(), [...aliases].sort(), n.boundVariables])
    if ('children' in n) {
      let i = 0
      for (const child of n.children) await walk(child, path + '/' + i++)
    }
  }
  await walk(root, '')
  if (page.flowStartingPoints) rows.prototype.push(page.flowStartingPoints.filter(p => ids.has(p.nodeId)))
  const report = { id, count: ids.size, broken, png: null }
  for (const key of Object.keys(rows)) report[key] = hash(rows[key])
  try {
    // Не уменьшать разрешение без уведомления, иначе пропадут мелкие расхождения.
    if (!root.exportAsync || root.width * root.height > 20000000) note(id, 'png-unavailable')
    else {
      const bytes = await root.exportAsync({ format: 'PNG', contentsOnly: true, constraint: { type: 'SCALE', value: 1 } })
      if (!bytes?.length) note(id, 'png-unavailable')
      else report.png = digest(bytes)
    }
  } catch { note(id, 'png-unavailable') }
  return report
}
for (const id of rootIds) {
  try {
    const root = await figma.getNodeByIdAsync(id)
    let p = root
    while (p && p.type !== 'PAGE') p = p.parent
    if (!root || root.removed || root.type === 'PAGE' || !p || p.id !== page.id) {
      note(id, 'missing-or-wrong-page')
      continue
    }
    const report = await snapshot(root)
    out.roots.push(report)
    if (report.broken) out.errors.push({ id, code: 'unresolved-links', count: report.broken })
    if (before) {
      const prior = before.roots.find(r => r.id === id)
      if (!before.complete || fields.some(k => !prior[k]) || !prior.structure || !prior.links) note(id, 'incomplete-baseline')
      const changed = fields.filter(k => report[k] !== prior[k])
      if (changed.length) out.changes.push({ id, fields: changed })
      if (report.structure !== prior.structure) out.structureChanged.push(id)
      if (report.links !== prior.links) out.linksChanged.push(id)
    }
  } catch (error) { note(id, error.message === 'split' ? 'split-screen' : 'unavailable') }
}
out.complete = !out.unverified.length && out.roots.length === rootIds.length
out.ok = out.complete && !out.errors.length && !out.changes.length
return out
