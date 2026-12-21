// Выполняется в Figma. Сначала весь план проверяется без записи, включая шрифты.
// В ответе нет текста экранов, значений свойств или сообщений стороннего API.
const apply = input.apply === true
const result = { ok: false, apply, stamp: null, ready: [], unchanged: [], blocked: [], mutatedNodeIds: [], errors: [] }
const fail = code => { throw Object.assign(new Error(code), { bindingError: code }) }
const assert = (condition, code) => { if (!condition) fail(code) }
const id = value => typeof value === 'string' && value.trim() !== '' && value.length <= 512
const isMixed = value => value !== undefined && value === figma.mixed
const fields = new Set(('width height minWidth maxWidth minHeight maxHeight paddingTop paddingRight paddingBottom paddingLeft ' +
  'itemSpacing counterAxisSpacing gridColumnGap gridRowGap topLeftRadius topRightRadius bottomLeftRadius ' +
  'bottomRightRadius strokeWeight strokeTopWeight strokeRightWeight strokeBottomWeight strokeLeftWeight opacity').split(' '))
const styles = {
  fillStyleId: ['PAINT', 'fills', 'paints'], strokeStyleId: ['PAINT', 'strokes', 'paints'],
  textStyleId: ['TEXT'], effectStyleId: ['EFFECT', 'effects', 'effects'], gridStyleId: ['GRID', 'layoutGrids', 'layoutGrids']
}
const textKeys = ['fontName', 'fontSize', 'lineHeight', 'letterSpacing', 'textCase', 'textDecoration',
  'paragraphIndent', 'paragraphSpacing', 'listSpacing', 'hangingList', 'hangingPunctuation', 'leadingTrim', 'textWrapStyle']
const shapeKeys = ['width', 'height', 'minWidth', 'maxWidth', 'minHeight', 'maxHeight', 'layoutMode',
  'layoutSizingHorizontal', 'layoutSizingVertical', 'layoutAlign', 'layoutGrow', 'constraints', 'layoutPositioning']
const visualKeys = [...fields, 'visible', 'blendMode', 'fills', 'strokes', 'effects', 'layoutGrids', 'strokeAlign',
  'strokeCap', 'strokeJoin', 'dashPattern', 'cornerSmoothing', 'clipsContent', 'primaryAxisAlignItems',
  'counterAxisAlignItems', 'vectorPaths', 'reactions', 'textAutoResize', 'textAlignHorizontal', 'textAlignVertical']
function pick(obj, keys) {
  const out = {}
  for (const k of keys) if (k in obj) {
    const v = obj[k]
    assert(!isMixed(v), 'mixed')
    if (v !== undefined) out[k] = v
  }
  return out
}
function canonical(value, visual = false) {
  if (isMixed(value)) fail('mixed')
  if (Array.isArray(value)) return value.map(v => canonical(v, visual))
  if (!value || typeof value !== 'object') return value
  const out = Object.create(null)
  for (const key of Object.keys(value).sort()) {
    if (visual && key === 'boundVariables') continue
    out[key] = canonical(value[key], visual)
  }
  return out
}
const same = (a, b, visual = false) => JSON.stringify(canonical(a, visual)) === JSON.stringify(canonical(b, visual))
const textBindings = ['fontFamily', 'fontStyle', 'fontWeight', 'fontSize', 'lineHeight', 'letterSpacing',
  'paragraphSpacing', 'paragraphIndent']
const runs = n => n.type === 'TEXT' && n.characters.length
  ? n.getStyledTextSegments(['fontName', 'fontSize', 'fontWeight', 'textStyleId', 'fillStyleId', 'fills',
      'letterSpacing', 'lineHeight', 'textDecoration', 'textCase', 'hyperlink', 'boundVariables'])
  : []
const modes = n => canonical([n.explicitVariableModes || {}, n.resolvedVariableModes || {}])
// Ключ содержит путь до конкретного поля, включая индекс краски, эффекта или стопа градиента.
function nestedLinks(value, path, out, op) {
  if (!value || typeof value !== 'object') return
  for (const [key, item] of Object.entries(value)) {
    if (key !== 'boundVariables') nestedLinks(item, path + '/' + key, out, op)
    else for (const [field, alias] of Object.entries(item || {})) {
      if (op?.kind === 'paint' && path === op.field + '/' + op.index && field === 'color') continue
      assert(id(alias?.id), 'unknown-binding')
      out[path + '/' + field] = alias.id
    }
  }
}
function styleLinks(n, field, style = false, op) {
  const out = {}
  const [, local, remote] = styles[field]
  if (local) {
    const key = style ? remote : local
    assert(!isMixed(n[key]), 'mixed')
    nestedLinks(n[key], local, out, op)
    // Сводный массив Figma не указывает индекс краски. Без точной карты запись небезопасна.
    for (const alias of n.boundVariables?.[key] || []) {
      if (op?.kind === 'paint' && local === op.field && alias.id === n[key]?.[op.index]?.boundVariables?.color?.id) continue
      assert(id(alias.id) && Object.values(out).includes(alias.id), 'unknown-binding')
    }
  } else {
    const sources = [n.boundVariables, ...(style ? [] : runs(n).map(run => run.boundVariables))]
    for (const values of sources) for (const key of textBindings) {
      if (!values?.[key]) continue
      for (const alias of [].concat(values[key])) {
        assert(id(alias?.id) && (!out[key] || out[key] === alias.id), 'mixed-binding')
        out[key] = alias.id
      }
    }
  }
  return out
}
function links(n, op) {
  const out = {}
  for (const field of Object.keys(styles)) {
    if (n[field] && !(op?.kind === 'style' && field === op.field)) out['style/' + field] = n[field]
    if (field !== 'textStyleId' || n.type === 'TEXT') Object.assign(out, styleLinks(n, field, false, op))
  }
  for (const [key, alias] of Object.entries(n.boundVariables || {})) {
    if (['fills', 'strokes', 'effects', 'layoutGrids', ...textBindings].includes(key)) continue
    if (op?.kind === 'field' && key === op.field) continue
    out['variable/' + key] = alias
  }
  for (const run of runs(n)) {
    const range = 'range/' + run.start + '/' + run.end + '/'
    for (const field of ['textStyleId', 'fillStyleId']) {
      if (run[field] && !(op?.kind === 'style' && field === op.field)) out[range + field] = run[field]
    }
    const paints = {}
    nestedLinks(run.fills, 'fills', paints, op)
    for (const [key, value] of Object.entries(paints)) out[range + key] = value
    for (const [key, alias] of Object.entries(run.boundVariables || {})) out[range + key] = alias
  }
  return canonical(out)
}
function preserve(before, after) {
  for (const [key, value] of Object.entries(before)) assert(same(value, after[key]), 'binding-loss')
}
// Отпечаток нужен только для обнаружения изменений между двумя вызовами.
function fingerprint(value) {
  const text = JSON.stringify(canonical(value))
  let a = 2166136261, b = 5381
  for (let i = 0; i < text.length; i++) {
    const c = text.charCodeAt(i)
    a = Math.imul(a ^ c, 16777619)
    b = (Math.imul(b, 33) ^ c)
  }
  return (a >>> 0).toString(16) + '-' + (b >>> 0).toString(16)
}
const setter = field => 'set' + field[0].toUpperCase() + field.slice(1) + 'Async'
const near = (a, b) => Number.isFinite(a) && Number.isFinite(b) && Math.abs(a - b) <= 0.00001
const loaded = new Set()
async function font(f) {
  assert(f && f.family && f.style, 'font')
  const key = JSON.stringify([f.family, f.style])
  if (!loaded.has(key)) {
    try { await figma.loadFontAsync(f) } catch { fail('font') }
    loaded.add(key)
  }
}
async function checkText(n) {
  if (n.type !== 'TEXT') return
  assert(!n.hasMissingFont && !isMixed(n.textStyleId) && !isMixed(n.fillStyleId), 'mixed-or-missing-font')
  const values = pick(n, textKeys)
  await font(values.fontName)
  if (n.characters.length) {
    const segments = runs(n)
    assert(segments.length === 1, 'mixed')
    return segments[0].hyperlink ?? null
  }
  return null
}
function geometry(node) {
  const rows = []
  for (let n = node; n && n.type !== 'PAGE'; n = n.parent) {
    rows.push([n.id, n.x, n.y, n.rotation, pick(n, shapeKeys)])
    if (n.parent && n.parent.type !== 'PAGE' && n.parent.layoutMode && n.parent.layoutMode !== 'NONE') {
      rows.push(n.parent.children.map(s => [s.id, s.x, s.y, s.width, s.height]))
    }
  }
  return rows
}
function context(node, page) {
  let p = node
  while (p && p.type !== 'PAGE') {
    assert(!p.locked && !p.removed, 'locked-or-removed')
    if (p !== node) assert(p.type !== 'INSTANCE', 'nested-instance')
    p = p.parent
  }
  assert(p && p.id === page.id && node.type !== 'PAGE', 'wrong-page')
}
function properties(values) {
  const props = Object.create(null)
  for (const [key, p] of Object.entries(values || {})) {
    const name = key.replace(/#\d+:\d+$/, '')
    assert(!Object.hasOwnProperty.call(props, name), 'ambiguous-property')
    props[name] = p
  }
  return canonical(props)
}
function definitions(master) {
  const owner = master?.parent?.type === 'COMPONENT_SET' ? master.parent : master
  return properties(owner?.componentPropertyDefinitions)
}
function checkProperties(props, master, prev) {
  const defs = definitions(master), previous = definitions(prev)
  assert(same(Object.keys(props), Object.keys(defs)), 'property-schema')
  for (const [name, p] of Object.entries(props)) {
    const def = defs[name], old = previous[name]
    assert(def.type === p.type && ['BOOLEAN', 'TEXT', 'VARIANT', 'INSTANCE_SWAP'].includes(p.type), 'property-schema')
    assert(typeof p.value === (p.type === 'BOOLEAN' ? 'boolean' : 'string') &&
      typeof def.defaultValue === typeof p.value, 'property-value')
    if (p.type === 'VARIANT') {
      assert(def.variantOptions?.includes(p.value) && master.variantProperties?.[name] === p.value, 'property-variant')
      if (old) assert(same(old.variantOptions?.slice().sort(), def.variantOptions.slice().sort()), 'property-variant')
    }
    if (p.type === 'INSTANCE_SWAP') {
      assert(id(p.value) && same(p.preferredValues || [], def.preferredValues || []), 'property-swap')
    }
    if (old) assert(same(old.boundVariables, def.boundVariables), 'property-binding')
  }
  return [defs, previous, master.variantProperties]
}
// Для замены мастера проверяем видимые и скрытые слои. Различия в именах
// и вложенных мастерах требуют отдельной карты переноса.
async function model(root) {
  const rows = [], paths = new Map()
  async function walk(n, path) {
    assert(rows.length < 250, 'large-instance')
    paths.set(n.id, path)
    const hyperlink = await checkText(n)
    const row = {
      path, node: path ? [n.type, n.name, n.x, n.y, n.rotation] : [],
      shape: pick(n, path ? shapeKeys : ['width', 'height', 'layoutMode']),
      visual: pick(n, visualKeys), links: links(n), modes: modes(n),
      references: n.componentPropertyReferences || {}
    }
    if (n.type === 'TEXT') {
      row.text = n.characters
      row.typography = pick(n, textKeys)
      row.hyperlink = hyperlink
    }
    if (path && n.type === 'INSTANCE') {
      const master = await n.getMainComponentAsync()
      assert(master, 'nested-master')
      row.master = master.id
      row.props = properties(n.componentProperties)
    }
    rows.push(row)
    if ('children' in n) {
      const seen = new Set()
      let i = 0
      for (const child of n.children) {
        const key = child.type + ':' + child.name
        assert(!seen.has(key), 'ambiguous-children')
        seen.add(key)
        await walk(child, path + '/' + i++)
      }
    }
  }
  await walk(root, '')
  if (root.type !== 'INSTANCE') return { rows }
  const overrides = root.overrides.map(o => {
    assert(paths.has(o.id) && o.overriddenFields.every(k => ['characters', 'name'].includes(k)), 'unsafe-override')
    return [paths.get(o.id), o.overriddenFields.slice().sort()]
  })
  const props = properties(root.componentProperties)
  return { rows, overrides, props }
}
function color(paint) {
  return [paint.color.r, paint.color.g, paint.color.b, paint.opacity ?? 1]
}
function visible(n, op) {
  if (op.kind === 'style') return op.field === 'textStyleId' ? pick(n, textKeys) : n[styles[op.field][1]]
  return n[op.field]
}
async function link(n, op) {
  if (op.kind === 'swap') return (await n.getMainComponentAsync())?.id ?? null
  if (op.kind === 'style') return n[op.field] || null
  const alias = op.kind === 'paint' ? n[op.field][op.index]?.boundVariables?.color : n.boundVariables?.[op.field]
  assert(alias == null || id(alias.id), 'unknown-binding')
  return alias?.id ?? null
}
const variableModes = variable => [variable.variableCollectionId, variable.resolvedType, variable.valuesByMode]
// null означает утрату ресурса с известным ID. Если Figma запретила чтение,
// нельзя считать его утраченным и перезаписывать связь на основании цвета.
async function sourceState(n, kind, current, toId, field) {
  if (!current || current === toId || kind === 'swap') return null
  try {
    if (kind === 'style') {
      const style = await figma.getStyleByIdAsync(current)
      if (!style) return 'missing'
      assert(style.type === styles[field][0], 'source-style')
      return { links: styleLinks(style, field, true) }
    }
    const variable = await figma.variables.getVariableByIdAsync(current)
    if (!variable) return 'missing'
    const value = variable.resolveForConsumer(n)?.value
    if (value != null) return ['present', value, variableModes(variable)]
  } catch { /* Не возвращать сообщения API с данными файла. */ }
  fail('source-unavailable')
}
async function inspect(op, page) {
  assert(op && id(op.nodeId) && id(op.toId) && (op.fromId === null || id(op.fromId)), 'invalid-operation')
  const n = await figma.getNodeByIdAsync(op.nodeId)
  assert(n && n.id === op.nodeId, 'node')
  context(n, page)
  const hyperlink = await checkText(n)
  const { kind, field, index, toId } = op
  let target, candidate, original, schema, destinationLinks
  if (kind === 'swap') {
    assert(n.type === 'INSTANCE', 'instance')
    target = await figma.getNodeByIdAsync(toId)
    assert(target && target.type === 'COMPONENT' && !target.removed, 'component')
    original = await model(n)
    candidate = await model(target)
    schema = checkProperties(original.props, target, await n.getMainComponentAsync())
    // Изменённую подпись переносим только при явном override и совпадении структуры.
    const edited = new Set(original.overrides.filter(([, keys]) => keys.includes('characters')).map(([path]) => path))
    const comparable = candidate.rows.map((row, index) => edited.has(row.path) && 'text' in row
      ? { ...row, text: original.rows[index]?.text } : row)
    assert(same(original.rows, comparable), 'different-structure')
  } else if (kind === 'style') {
    assert(Object.hasOwnProperty.call(styles, field) && field in n && typeof n[setter(field)] === 'function' && !isMixed(n[field]), 'style-field')
    target = await figma.getStyleByIdAsync(toId)
    const [type, , key] = styles[field]
    assert(target && target.type === type, 'style')
    if (type === 'TEXT') {
      assert(n.type === 'TEXT', 'text')
      await font(target.fontName)
    }
    candidate = key ? target[key] : pick(target, textKeys)
    original = visible(n, op)
    assert(same(original, candidate, true), 'different-style')
    destinationLinks = styleLinks(target, field, true)
    preserve(styleLinks(n, field), destinationLinks)
  } else {
    assert(kind === 'paint' || kind === 'field', 'kind')
    target = await figma.variables.getVariableByIdAsync(toId)
    assert(target, 'variable')
    const resolved = target.resolveForConsumer(n)
    candidate = resolved.value
    schema = variableModes(target)
    original = visible(n, op)
    if (kind === 'paint') {
      assert(['fills', 'strokes'].includes(field) && Number.isInteger(index) && index >= 0, 'paint-field')
      assert(!n[field === 'fills' ? 'fillStyleId' : 'strokeStyleId'], 'style-attached')
      assert(Array.isArray(original) && original[index]?.type === 'SOLID', 'paint')
      assert(resolved.resolvedType === 'COLOR' && candidate, 'color')
      const rgba = [candidate.r, candidate.g, candidate.b, candidate.a ?? 1]
      assert(color(original[index]).every((v, i) => near(v, rgba[i])), 'different-color')
    } else {
      assert(fields.has(field) && typeof n.setBoundVariable === 'function', 'variable-field')
      assert(resolved.resolvedType === 'FLOAT' && near(original, candidate), 'different-number')
      if (field === 'width' || field === 'height') {
        const sizing = field === 'width' ? n.layoutSizingHorizontal : n.layoutSizingVertical
        assert(!sizing || sizing === 'FIXED', 'dynamic-size')
      }
      if (field.endsWith('Radius')) assert(!n.boundVariables?.cornerRadius, 'corner-bindings')
      if (/^stroke.*Weight$/.test(field)) {
        const other = field === 'strokeWeight' ? /^stroke(Top|Right|Bottom|Left)Weight$/ : /^strokeWeight$/
        assert(!Object.keys(n.boundVariables || {}).some(k => other.test(k)), 'stroke-bindings')
      }
    }
  }
  assert(target.id === toId, 'target')
  const current = await link(n, op)
  assert(current === op.fromId || current === toId, 'stale-source')
  const source = await sourceState(n, kind, current, toId, field)
  if (source?.links) preserve(source.links, destinationLinks)
  const frame = geometry(n)
  const bindings = links(n)
  const identity = [n.type, n.name, n.parent?.id, modes(n), bindings, n.type === 'TEXT' ? n.characters : null, hyperlink]
  return { n, target, original, frame, hyperlink, bindings, done: current === toId,
    token: fingerprint([op, identity, frame, original, current, source, target.name, candidate, schema, destinationLinks]) }
}
async function change(op, item) {
  const { n, target, original, frame } = item
  const { field, index, kind } = op
  const before = links(n, op), previousModes = modes(n)
  if (kind === 'style') {
    await n[setter(field)](target.id)
  } else if (kind === 'paint') {
    const paints = n[field].slice()
    paints[index] = figma.variables.setBoundVariableForPaint(paints[index], 'color', target)
    n[field] = paints
  } else if (kind === 'field') n.setBoundVariable(field, target)
  else n.swapComponent(target)
  assert(await link(n, op) === target.id, 'binding-lost')
  assert(same(frame, geometry(n)), 'geometry-changed')
  if (n.type === 'TEXT') assert(same(item.hyperlink, await checkText(n)), 'hyperlink-changed')
  const after = kind === 'swap' ? await model(n) : visible(n, op)
  assert(same(original, after, kind !== 'swap'), 'appearance-or-overrides-changed')
  preserve(before, links(n, op))
  const currentModes = modes(n)
  assert(same(previousModes[0], currentModes[0]), 'modes-changed')
  preserve(previousModes[1], currentModes[1])
}
// При apply сначала проверяем все рискованные операции на временных копиях.
// После удаления последней копии повторно сверяем план, пока оригиналы ещё не тронуты.
async function probe(group, items) {
  const first = items[group[0]], original = first.n
  assert(typeof original.clone === 'function', 'probe-unavailable')
  const copy = original.clone()
  assert(copy && id(copy.id) && copy.id !== original.id, 'probe-unavailable')
  const copyId = copy.id
  try {
    assert(same(links(copy), first.bindings) && same(modes(copy), modes(original)), 'probe-context')
    if (plan[group[0]].kind === 'swap') assert(same(await model(copy), first.original), 'probe-context')
    for (const i of group) {
      active = i
      assert(await link(copy, plan[i]) === plan[i].fromId, 'probe-context')
      await change(plan[i], { ...items[i], n: copy, frame: geometry(copy) })
    }
    for (const i of group) assert(await link(copy, plan[i]) === plan[i].toId, 'binding-lost')
  } finally {
    try {
      if (!copy.removed) copy.remove()
    } catch {
      result.probeNodeId = copyId
      fail('probe-cleanup')
    }
  }
}
function state(n, deep) {
  return [n.id, n.name, n.type, n.locked, n.removed, n.parent?.id, n.x, n.y, n.rotation, pick(n, shapeKeys),
    pick(n, visualKeys), links(n), modes(n), n.type === 'TEXT' ? [n.characters, runs(n)] : null,
    n.type === 'INSTANCE' ? [n.overrides, n.componentProperties] : null, n.componentPropertyReferences,
    deep && 'children' in n ? n.children.map(c => state(c, true)) : null]
}
function destination(op, item) {
  const { n, target } = item
  if (op.kind === 'swap') return [state(target, true), definitions(target), target.variantProperties]
  if (op.kind === 'style') {
    const key = styles[op.field][2]
    return [key ? target[key] : pick(target, textKeys), target.boundVariables]
  }
  return [target.resolveForConsumer(n), variableModes(target)]
}
const plan = input.operations
let active = -1
try {
  assert(id(input.pageId) && Array.isArray(plan) && plan.length > 0 && plan.length <= 24, 'plan')
  assert(plan.length === 1 || !plan.some(op => op?.kind === 'swap'), 'isolated-swap')
  assert(!figma.skipInvisibleInstanceChildren, 'incomplete-tree')
  if (apply) assert(id(input.checkpoint), 'checkpoint')
  const page = await figma.getNodeByIdAsync(input.pageId)
  assert(page && page.type === 'PAGE', 'page')
  if (apply) await figma.setCurrentPageAsync(page)
  else if (page.loadAsync) await page.loadAsync()
  const targets = new Set(), items = []
  for (const [i, op] of plan.entries()) {
    active = i
    try {
      const key = JSON.stringify([op?.nodeId, op?.field, op?.kind === 'paint' ? op.index : null])
      assert(!targets.has(key), 'duplicate-target')
      if (op?.kind === 'style' && /^(fill|stroke)StyleId$/.test(op.field)) {
        assert(!plan.some(other => other?.kind === 'paint' && other.nodeId === op.nodeId &&
          other.field === styles[op.field][1]), 'conflicting-paint')
      }
      if (op?.field === 'strokeWeight') assert(!plan.some(other => other?.nodeId === op.nodeId &&
        /^stroke(Top|Right|Bottom|Left)Weight$/.test(other.field)), 'stroke-bindings')
      targets.add(key)
      const item = await inspect(op, page)
      items.push(item)
      result[item.done ? 'unchanged' : 'ready'].push(i)
    } catch (error) {
      result.blocked.push(i)
      result.errors.push({ index: i, code: error.bindingError || 'unavailable' })
    }
  }
  if (result.blocked.length) return result
  result.stamp = fingerprint([page.id, items.map(item => item.token)])
  if (apply && result.ready.length) {
    active = -1
    assert(input.stamp === result.stamp, 'stale-plan')
    const groups = new Map(), guards = new Map(), destinations = []
    for (const i of result.ready) {
      const nodeId = plan[i].nodeId
      if (!groups.has(nodeId)) groups.set(nodeId, [])
      groups.get(nodeId).push(i)
      guards.set(nodeId, fingerprint(state(items[i].n, plan[i].kind === 'swap')))
      destinations[i] = fingerprint(destination(plan[i], items[i]))
    }
    for (const group of groups.values()) {
      active = group[0]
      if (plan[active].kind === 'swap' || Object.keys(items[active].bindings).length || group.length > 1) {
        await probe(group, items)
      }
    }
    for (const [i, op] of plan.entries()) {
      active = i
      const current = await inspect(op, page)
      assert(current.token === items[i].token, 'stale-plan')
      items[i] = current
    }
    for (const i of result.ready) {
      active = i
      const item = items[i]
      assert(await link(item.n, plan[i]) === plan[i].fromId, 'source-changed')
      context(item.n, page)
      const deep = plan[i].kind === 'swap'
      assert(!figma.skipInvisibleInstanceChildren && fingerprint(state(item.n, deep)) === guards.get(item.n.id)
        && fingerprint(destination(plan[i], item)) === destinations[i], 'stale-plan')
      if (!result.mutatedNodeIds.includes(item.n.id)) result.mutatedNodeIds.push(item.n.id)
      await change(plan[i], item)
      guards.set(item.n.id, fingerprint(state(item.n, deep)))
    }
    // Другая операция на том же узле могла снять предыдущую связь.
    for (const [i, op] of plan.entries()) {
      active = i
      assert(await link(items[i].n, op) === op.toId, 'binding-lost')
    }
  }
  result.ok = true
} catch (error) {
  result.errors.push({ index: active, code: error.bindingError || 'unavailable' })
  result.needsReview = result.mutatedNodeIds.length > 0 || !!result.probeNodeId
}
return result
