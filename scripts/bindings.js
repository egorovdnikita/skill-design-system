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
  const out = {}
  for (const key of Object.keys(value).sort()) {
    if (visual && key === 'boundVariables') continue
    out[key] = canonical(value[key], visual)
  }
  return out
}
const same = (a, b) => JSON.stringify(canonical(a, true)) === JSON.stringify(canonical(b, true))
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
    const runs = n.getStyledTextSegments(['fontName', 'fontSize', 'textStyleId', 'fillStyleId', 'fills',
      'letterSpacing', 'lineHeight', 'textDecoration', 'textCase', 'hyperlink'])
    assert(runs.length === 1, 'mixed')
    return runs[0].hyperlink ?? null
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
      visual: pick(n, visualKeys)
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
  const props = {}
  for (const [key, p] of Object.entries(root.componentProperties)) {
    const name = key.split('#')[0]
    assert(!Object.hasOwnProperty.call(props, name), 'ambiguous-property')
    props[name] = [p.type, p.value]
  }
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
  if (op.kind === 'paint') return n[op.field][op.index]?.boundVariables?.color?.id ?? null
  return n.boundVariables?.[op.field]?.id ?? null
}
// null означает утрату ресурса с известным ID. Если Figma запретила чтение,
// нельзя считать его утраченным и перезаписывать связь на основании цвета.
async function sourceState(n, kind, current, toId) {
  if (!current || current === toId || kind === 'swap') return null
  try {
    if (kind === 'style') return (await figma.getStyleByIdAsync(current)) ? 'present' : 'missing'
    const variable = await figma.variables.getVariableByIdAsync(current)
    if (!variable) return 'missing'
    const value = variable.resolveForConsumer(n)?.value
    if (value != null) return ['present', value]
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
  let target, candidate, original
  if (kind === 'swap') {
    assert(n.type === 'INSTANCE', 'instance')
    target = await figma.getNodeByIdAsync(toId)
    assert(target && target.type === 'COMPONENT' && !target.removed, 'component')
    original = await model(n)
    candidate = await model(target)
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
    assert(same(original, candidate), 'different-style')
  } else {
    assert(kind === 'paint' || kind === 'field', 'kind')
    target = await figma.variables.getVariableByIdAsync(toId)
    assert(target, 'variable')
    const resolved = target.resolveForConsumer(n)
    candidate = resolved.value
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
  const source = await sourceState(n, kind, current, toId)
  const frame = geometry(n)
  const identity = [n.type, n.name, n.parent?.id, n.resolvedVariableModes, n.type === 'TEXT' ? n.characters : null, hyperlink]
  return { n, target, original, frame, hyperlink, done: current === toId,
    token: fingerprint([op, identity, frame, original, current, source, target.name, candidate]) }
}
async function change(op, item) {
  const { n, target, original, frame } = item
  const { field, index, kind } = op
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
  assert(same(original, after), 'appearance-or-overrides-changed')
}
const plan = input.operations
let active = -1
try {
  assert(id(input.pageId) && Array.isArray(plan) && plan.length > 0 && plan.length <= 24, 'plan')
  assert(plan.length === 1 || !plan.some(op => op?.kind === 'swap'), 'isolated-swap')
  if (apply) assert(id(input.checkpoint), 'checkpoint')
  const page = await figma.getNodeByIdAsync(input.pageId)
  assert(page && page.type === 'PAGE', 'page')
  await figma.setCurrentPageAsync(page)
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
    for (const i of result.ready) {
      active = i
      const item = items[i]
      assert(await link(item.n, plan[i]) === plan[i].fromId, 'source-changed')
      if (!result.mutatedNodeIds.includes(item.n.id)) result.mutatedNodeIds.push(item.n.id)
      await change(plan[i], item)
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
  result.needsReview = result.mutatedNodeIds.length > 0
}
return result
