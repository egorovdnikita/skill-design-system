// Ровно один однозначный FRAME → INSTANCE. Все исходные узлы сохраняются.
const { pageId, sourceId, componentId, instanceId } = input
const apply = input.apply === true
const out = { ok: false, apply, sourceId, parentId: null, index: null, stamp: null, ready: false,
  unchanged: false, instanceId: null, archiveId: null, createdNodeIds: [], mutatedNodeIds: [], errors: [] }
const check = (condition, code) => { if (!condition) throw Object.assign(Error(code), { ds: code }) }
const valid = s => typeof s === 'string' && s.trim() && s.length < 512
const children = n => 'children' in n ? n.children : []
function canonical(v) {
  if (v !== undefined && v === figma.mixed) return ['mixed']
  if (Array.isArray(v)) return v.map(canonical)
  if (!v || typeof v !== 'object') return v
  const result = {}
  for (const k of Object.keys(v).sort()) result[k] = canonical(v[k])
  return result
}
const same = (a, b) => JSON.stringify(canonical(a)) === JSON.stringify(canonical(b))
function stamp(v) {
  let a = 2166136261, b = 5381
  const bytes = v instanceof Uint8Array
  const data = bytes ? v : JSON.stringify(canonical(v))
  for (let i = 0; i < data.length; i++) {
    const code = bytes ? data[i] : data.charCodeAt(i)
    a = Math.imul(a ^ code, 16777619)
    b = Math.imul(b, 33) ^ code
  }
  return (a >>> 0).toString(16) + '-' + (b >>> 0).toString(16)
}
const pick = (n, keys) => Object.fromEntries(keys.filter(k => k in n).map(k => [k, n[k]]))
const position = ('x y width height rotation constraints layoutAlign layoutGrow layoutPositioning ' +
  'layoutSizingHorizontal layoutSizingVertical').split(' ')
const appearance = ('width height opacity visible blendMode fills strokes effects strokeWeight strokeAlign ' +
  'topLeftRadius topRightRadius bottomLeftRadius bottomRightRadius cornerRadius cornerSmoothing dashPattern ' +
  'clipsContent layoutMode layoutWrap paddingLeft paddingRight paddingTop paddingBottom itemSpacing ' +
  'primaryAxisAlignItems counterAxisAlignItems counterAxisSpacing minWidth maxWidth minHeight maxHeight ' +
  'vectorPaths strokeCap strokeJoin isMask textAutoResize textAlignHorizontal textAlignVertical ' +
  'boundVariables fillStyleId strokeStyleId gridStyleId effectStyleId textStyleId').split(' ')
const runFields = ['fontName', 'fontSize', 'lineHeight', 'letterSpacing', 'textCase', 'textDecoration',
  'hyperlink', 'fills', 'textStyleId', 'fillStyleId']
const fonts = new Set()
async function tree(root) {
  const rows = [], ids = []
  async function visit(n, path) {
    check(rows.length < 180, 'large-frame')
    check(!n.removed && !n.locked && !n.reactions?.length, 'locked-or-prototype')
    if (path) check(!['COMPONENT', 'COMPONENT_SET', 'WIDGET', 'TEXT_PATH'].includes(n.type), 'nested-asset')
    const shape = pick(n, appearance)
    const row = { path, shape }
    if (path) row.layer = [n.type, n.name, pick(n, position)]
    if (n.type === 'TEXT') {
      check(!n.hasMissingFont, 'missing-font')
      row.text = n.characters
      row.runs = n.characters.length ? n.getStyledTextSegments(runFields) : [{ fontName: n.fontName }]
      for (const run of row.runs) {
        check(!run.hyperlink, 'text-link')
        const f = run.fontName
        check(f?.family && f.style, 'missing-font')
        const key = JSON.stringify([f.family, f.style])
        if (!fonts.has(key)) {
          try { await figma.loadFontAsync(f) } catch { check(false, 'missing-font') }
          fonts.add(key)
        }
      }
    }
    if (n.type === 'INSTANCE' && path) {
      const master = await n.getMainComponentAsync()
      check(master, 'nested-master')
      row.master = master.id
    }
    rows.push(row)
    ids.push(n.id)
    for (const [i, child] of children(n).entries()) await visit(child, path + '/' + i)
  }
  await visit(root, '')
  return { rows, ids }
}
function incoming(page, ids) {
  function pointsTo(v) {
    if (!v || typeof v !== 'object') return false
    return ids.has(v.destinationId) || (v.type === 'NODE' && ids.has(v.value)) || Object.values(v).some(pointsTo)
  }
  function visit(n) {
    if ((n.type === 'TEXT' || n.type === 'TEXT_PATH') && n.characters.length) {
      for (const run of n.getStyledTextSegments(['hyperlink'])) check(!pointsTo(run.hyperlink), 'incoming-text')
    }
    check(!pointsTo(n.reactions), 'incoming-prototype')
    for (const child of children(n)) visit(child)
  }
  check(!(page.flowStartingPoints || []).some(p => ids.has(p.nodeId)), 'flow-start')
  visit(page)
}
function ensurePath(node, page) {
  let p = node
  while (p && p.type !== 'PAGE') {
    check((p === node || p.type === 'FRAME') && !p.removed && !p.locked && p.visible !== false, 'unsafe-parent')
    p = p.parent
  }
  check(p?.id === page.id, 'wrong-page')
}
async function png(node) {
  check(node.width * node.height <= 20000000 && typeof node.exportAsync === 'function', 'png-unavailable')
  const data = await node.exportAsync({ format: 'PNG', contentsOnly: true, constraint: { type: 'SCALE', value: 1 } })
  check(data?.length, 'png-unavailable')
  return data
}
const equalBytes = (a, b) => a.length === b.length && a.every((x, i) => x === b[i])
function bounds(node) {
  const rows = [pick(node, position)]
  for (let p = node.parent; p && p.type !== 'PAGE'; p = p.parent) {
    rows.push([p.id, pick(p, position), p.children.map(n => [n.id === node.id ? sourceId : n.id, pick(n, position)])])
  }
  return rows
}
function place(node, parent, index, original) {
  parent.insertChild(index, node)
  const auto = parent.type !== 'PAGE' && ['HORIZONTAL', 'VERTICAL'].includes(parent.layoutMode)
  function restore(key) {
    if (original[key] !== undefined && !same(node[key], original[key])) node[key] = original[key]
  }
  if (auto) for (const key of ['layoutPositioning', 'layoutAlign', 'layoutGrow']) restore(key)
  if (!auto || original.layoutPositioning === 'ABSOLUTE') {
    restore('constraints')
    restore('x')
    restore('y')
  }
  for (const key of ['layoutSizingHorizontal', 'layoutSizingVertical']) restore(key)
}
const archiveSuffix = id => ' · ' + sourceId + ' → ' + id
const archiveName = id => 'Архив дизайн-системы' + archiveSuffix(id)
let page, source, parent, instance, archive, old, geometry, image, screen, screenImage, moved = false
const created = new Set(), touched = new Set()
function collect(node) {
  created.add(node.id)
  for (const child of children(node)) collect(child)
}
try {
  check([pageId, sourceId, componentId].every(valid) && sourceId !== componentId, 'plan')
  check(input.consumersChecked === true, 'consumers-not-checked')
  check(!figma.skipInvisibleInstanceChildren, 'incomplete-tree')
  page = await figma.getNodeByIdAsync(pageId)
  check(page && page.type === 'PAGE', 'page')
  await figma.setCurrentPageAsync(page)
  source = await figma.getNodeByIdAsync(sourceId)
  const master = await figma.getNodeByIdAsync(componentId)
  check(source && source.type === 'FRAME' && !source.removed && !source.rotation && !source.isMask, 'source-frame')
  check(master && master.type === 'COMPONENT' && !master.removed, 'master')
  parent = source.parent
  check(parent && ['FRAME', 'PAGE'].includes(parent.type), 'parent')
  if (instanceId !== undefined) {
    check(valid(instanceId), 'instance-id')
    const prior = await figma.getNodeByIdAsync(instanceId)
    check(prior && prior.type === 'INSTANCE' && (await prior.getMainComponentAsync())?.id === componentId, 'instance-mismatch')
    ensurePath(prior, page)
    check(parent.type === 'FRAME' && parent.parent?.id === pageId && parent.locked && parent.visible === false &&
      parent.children.length === 1 && (input.archiveId === undefined
        ? parent.name === archiveName(prior.id)
        : input.archiveId === parent.id && parent.name.endsWith(archiveSuffix(prior.id))), 'archive-mismatch')
    out.instanceId = prior.id
    out.archiveId = parent.id
    out.parentId = prior.parent?.id
    out.index = prior.parent?.children.findIndex(c => c.id === prior.id)
    out.unchanged = out.ok = true
    return out
  }
  ensurePath(source, page)
  check(parent.layoutMode !== 'GRID' && !source.detachedInfo, 'grid-or-detached')
  out.parentId = parent.id
  out.index = parent.children.findIndex(c => c.id === sourceId)
  check(out.index >= 0, 'parent-index')
  const src = await tree(source), candidate = await tree(master)
  check(same(src.rows, candidate.rows), 'different-content')
  incoming(page, new Set(src.ids))
  old = pick(source, position)
  out.original = old
  geometry = bounds(source)
  image = await png(source)
  screen = source
  while (screen.parent && screen.parent.type !== 'PAGE') screen = screen.parent
  screenImage = screen.id === source.id ? image : await png(screen)
  const limit = page.children.reduce((x, n) => Math.max(x, n.x + n.width), 0) + 160
  check(limit + source.width < 1000000, 'archive-bounds')
  out.stamp = stamp([pageId, sourceId, componentId, parent.id, out.index, source.name, src, candidate, geometry,
    source.resolvedVariableModes, master.resolvedVariableModes, stamp(image), stamp(screenImage)])
  out.ready = true
  if (!apply) { out.ok = true; return out }
  check(valid(input.checkpoint), 'checkpoint')
  check(input.stamp === out.stamp, 'stale-plan')
  check(same(geometry, bounds(source)) && source.parent?.id === parent.id, 'changed-during-probe')
  archive = figma.createFrame()
  created.add(archive.id)
  touched.add(page.id)
  out.archiveId = archive.id
  archive.visible = false
  archive.fills = []
  archive.x = limit
  archive.y = 0
  archive.resizeWithoutConstraints(source.width, source.height)
  instance = master.createInstance()
  collect(instance)
  out.instanceId = instance.id
  archive.name = archiveName(instance.id)
  instance.name = source.name
  touched.add(source.id)
  touched.add(parent.id)
  moved = true
  archive.appendChild(source)
  source.x = 0
  source.y = 0
  place(instance, parent, out.index, old)
  check((await instance.getMainComponentAsync())?.id === componentId, 'missing-master')
  check(same(geometry, bounds(instance)), 'geometry-changed')
  check(same(src.rows, (await tree(instance)).rows), 'content-changed')
  check(equalBytes(image, await png(instance)), 'png-changed')
  if (screen.id !== source.id) check(equalBytes(screenImage, await png(screen)), 'screen-changed')
  check(source.parent?.id === archive.id && instance.parent?.id === parent.id, 'parent-changed')
  archive.locked = true
  out.ready = false
  out.ok = true
} catch (e) {
  out.errors.push({ code: e.ds || 'unavailable' })
  if (archive || instance) {
    try {
      if (archive && !archive.removed) archive.locked = false
      if (instance && !instance.removed) instance.remove()
      out.instanceId = null
      if (moved && source.parent?.id !== parent.id) place(source, parent, out.index, old)
      if (archive && !archive.removed) {
        check(archive.children.length === 0, 'archive-in-use')
        archive.remove()
      }
      check(source.parent?.id === parent.id && same(geometry, bounds(source)), 'rollback-geometry')
      check(equalBytes(image, await png(source)), 'rollback-png')
      if (screen.id !== source.id) check(equalBytes(screenImage, await png(screen)), 'rollback-screen')
      out.rolledBack = true
      out.instanceId = out.archiveId = null
    } catch (error) {
      out.errors.push({ code: error.ds || 'rollback-failed' })
      out.rolledBack = false
      out.needsReview = true
      try { if (archive && !archive.removed && archive.children.length) archive.locked = true } catch {}
    }
  }
}
out.createdNodeIds = [...created]
out.mutatedNodeIds = [...touched]
return out
