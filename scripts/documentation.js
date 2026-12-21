// Одна таблица на странице. Состояние хранит вызывающая сторона, только в своём журнале.
const apply = input.apply === true
const result = { ok: false, apply, action: null, frameId: null, rows: 0, modes: 0, stamp: null,
  guard: null, rowMap: [], createdNodeIds: [], mutatedNodeIds: [], errors: [] }
const stop = code => { throw Object.assign(new Error(code), { docError: code }) }
const check = (value, code) => { if (!value) stop(code) }
const id = value => typeof value === 'string' && value.trim() && value.length <= 512
const label = text => {
  check(typeof text === 'string' && text.trim() && text.length <= 256, 'label')
  return text.replace(/[\u0000-\u001f\u007f]/g, ' ')
}
function fingerprint(value) {
  const text = JSON.stringify(value, (_, v) => typeof v === 'symbol' ? 'mixed' : v)
  let a = 2166136261, b = 5381
  for (let i = 0; i < text.length; ++i) {
    a = Math.imul(a ^ text.charCodeAt(i), 16777619)
    b = Math.imul(b, 33) ^ text.charCodeAt(i)
  }
  return (a >>> 0).toString(16) + '-' + (b >>> 0).toString(16)
}
const fields = ('id name type x y width height rotation visible locked opacity blendMode clipsContent ' +
  'layoutMode layoutSizingHorizontal layoutSizingVertical layoutPositioning primaryAxisAlignItems ' +
  'counterAxisAlignItems itemSpacing paddingLeft paddingRight paddingTop paddingBottom ' +
  'topLeftRadius topRightRadius bottomLeftRadius bottomRightRadius fills strokes strokeWeight ' +
  'fillStyleId strokeStyleId effects effectStyleId boundVariables explicitVariableModes ' +
  'fontName fontSize fontWeight textStyleId characters lineHeight letterSpacing textAlignHorizontal ' +
  'paragraphSpacing paragraphIndent listSpacing hangingList hangingPunctuation leadingTrim textWrapStyle ' +
  'textTruncation maxLines textDecorationStyle textDecorationColor textDecorationThickness ' +
  'textDecorationOffset textDecorationSkipInk ' +
  'textAlignVertical textAutoResize textDecoration textCase hyperlink reactions').split(' ')
const runFields = ('fontName fontStyle fontSize fontWeight textStyleId fillStyleId fills letterSpacing ' +
  'lineHeight textCase textDecoration textDecorationStyle textDecorationOffset textDecorationThickness ' +
  'textDecorationColor textDecorationSkipInk hyperlink boundVariables openTypeFeatures listOptions ' +
  'listSpacing indentation paragraphIndent paragraphSpacing textWrapStyle textStyleOverrides').split(' ')
function signature(node) {
  const data = {}
  for (const field of fields) if (field in node) data[field] = node[field]
  if (node.type === 'TEXT' && node.characters.length)
    data.runs = node.getStyledTextSegments(runFields)
  if ('children' in node) data.children = node.children.map(signature)
  return data
}
function sourceSignature(collection, variables) {
  return fingerprint([collection?.id, collection?.remote, collection?.name, collection?.modes, collection?.variableIds,
    variables.map(v => [v?.id, v?.remote, v?.variableCollectionId, v?.name, v?.resolvedType, v?.scopes])])
}

const types = { FLOAT: 'Число', STRING: 'Строка', BOOLEAN: 'Условие', COLOR: 'Цвет' }
const scopes = { ALL_SCOPES: 'Любое свойство', TEXT_CONTENT: 'Содержимое текста', CORNER_RADIUS: 'Скругление',
  WIDTH_HEIGHT: 'Размер', GAP: 'Отступ', ALL_FILLS: 'Все заливки', FRAME_FILL: 'Фон фрейма',
  SHAPE_FILL: 'Заливка фигуры', TEXT_FILL: 'Цвет текста', STROKE_COLOR: 'Цвет обводки',
  STROKE_FLOAT: 'Толщина обводки', EFFECT_FLOAT: 'Величина эффекта', EFFECT_COLOR: 'Цвет эффекта',
  OPACITY: 'Прозрачность', FONT_FAMILY: 'Гарнитура', FONT_STYLE: 'Начертание', FONT_WEIGHT: 'Насыщенность',
  FONT_SIZE: 'Кегль', LINE_HEIGHT: 'Интерлиньяж', LETTER_SPACING: 'Трекинг',
  PARAGRAPH_SPACING: 'Интервал абзаца', PARAGRAPH_INDENT: 'Отступ абзаца' }
const regular = { family: 'Inter', style: 'Regular' }
const strong = { family: 'Inter', style: 'Semi Bold' }
const paint = hex => [{ type: 'SOLID', color: {
  r: ((hex >> 16) & 255) / 255, g: ((hex >> 8) & 255) / 255, b: (hex & 255) / 255
} }]
const mark = node => {
  if (!result.createdNodeIds.includes(node.id) && !result.mutatedNodeIds.includes(node.id))
    result.mutatedNodeIds.push(node.id)
}
function track(node) {
  result.createdNodeIds.push(node.id)
  return node
}
function block(parent, name, direction, width, px, py, gap, bg) {
  const n = track(figma.createAutoLayout(direction))
  if (parent) {
    mark(parent)
    parent.appendChild(n)
  }
  n.name = name
  n.resize(width, 40)
  n.layoutSizingHorizontal = 'FIXED'
  n.layoutSizingVertical = 'HUG'
  n.itemSpacing = gap
  n.paddingLeft = n.paddingRight = px
  n.paddingTop = n.paddingBottom = py
  n.fills = bg ? paint(bg) : []
  n.clipsContent = false
  if (direction === 'HORIZONTAL') n.counterAxisAlignItems = 'CENTER'
  return n
}
function cell(parent, role, text, width, size, emphasis, color) {
  const n = track(figma.createText())
  parent.appendChild(n)
  n.name = role
  n.fontName = emphasis ? strong : regular
  n.fontSize = size
  n.lineHeight = { unit: 'PIXELS', value: size > 18 ? 32 : 20 }
  n.fills = paint(color)
  n.resize(width, 20)
  n.textAutoResize = 'HEIGHT'
  n.layoutSizingHorizontal = 'FIXED'
  n.characters = text
  return n
}
function swatch(node, variable) {
  mark(node)
  node.fills = variable ? [figma.variables.setBoundVariableForPaint(paint(0xffffff)[0], 'color', variable)] : []
  node.strokes = variable ? [{ ...paint(0xffffff)[0], opacity: 0.22 }] : []
}
function appendRow(root, row, i) {
  const n = block(root, i ? 'Строка ' + i : 'Столбцы', 'HORIZONTAL', 864, 16, 11, 16,
    i ? (i % 2 ? 0x191c21 : 0x1f2229) : 0x2b303b)
  const icon = track(figma.createRectangle())
  n.appendChild(icon)
  icon.name = 'Образец'
  icon.resize(20, 20)
  icon.cornerRadius = 5
  swatch(icon, row.variable)
  cell(n, 'Путь', row.path, 394, 14, !i, 0xf5f6fa)
  cell(n, 'Тип', row.type, 110, 13, !i, 0xc5cce0)
  cell(n, 'Область', row.scope, 260, 13, !i, 0xc5cce0)
}
const sample = n => n.fills?.[0]?.boundVariables?.color?.id || null
function structure(root) {
  check(root.type === 'FRAME' && root.layoutMode === 'VERTICAL' && !root.locked &&
    root.children.length >= 3 && root.children.length <= 26, 'foreign-frame')
  const [head, ...rows] = root.children
  check(head && head.type === 'FRAME' && head.name === 'Описание' && head.children.length === 2 &&
    head.children.every(n => n.type === 'TEXT' && !n.locked), 'foreign-frame')
  for (const [i, row] of rows.entries()) {
    check(row.type === 'FRAME' && row.name === (i ? 'Строка ' + i : 'Столбцы') &&
      row.children.length === 4 && row.children.every((n, j) =>
        n.type === (j === 0 ? 'RECTANGLE' : 'TEXT') && !n.locked), 'foreign-frame')
  }
  return { head, rows }
}

try {
  const { pageId, collectionId, variableIds, frameId } = input
  check(id(pageId) && id(collectionId) && (frameId === undefined || id(frameId)), 'input')
  check(Array.isArray(variableIds) && variableIds.length > 0 && variableIds.length <= 24 &&
    variableIds.every(id) && new Set(variableIds).size === variableIds.length, 'variable-ids')
  if (apply) check(id(input.checkpoint), 'checkpoint')
  const page = await figma.getNodeByIdAsync(pageId)
  check(page && page.type === 'PAGE' && page.id === pageId, 'page')
  await figma.setCurrentPageAsync(page)
  const coll = await figma.variables.getVariableCollectionByIdAsync(collectionId)
  check(coll && coll.id === collectionId && !coll.remote, 'collection')
  const selected = new Set(variableIds)
  const ids = coll.variableIds.filter(key => selected.has(key))
  check(ids.length === variableIds.length, 'wrong-collection')
  // Позиция в коллекции может меняться. В существующей карточке сохраняем порядок строк.
  if (input.rowMap !== undefined) {
    const map = input.rowMap
    check(frameId && Array.isArray(map) && map.length && map.length <= 24 &&
      map.every(pair => id(pair?.variableId) && id(pair.rowId)) &&
      new Set(map.map(p => p.variableId)).size === map.length &&
      new Set(map.map(p => p.rowId)).size === map.length, 'row-map')
    const known = map.map(p => p.variableId)
    check(known.every(key => selected.has(key)), 'row-removal')
    ids.splice(0, ids.length, ...known, ...ids.filter(key => !known.includes(key)))
  }
  const all = [{ path: 'Переменная', type: 'Тип', scope: 'Область применения', variable: null }]
  const readVariables = () => Promise.all(ids.map(key => figma.variables.getVariableByIdAsync(key)))
  const variables = await readVariables()
  const source = sourceSignature(coll, variables)
  for (const [i, key] of ids.entries()) {
    const v = variables[i]
    check(v && v.id === key && !v.remote && v.variableCollectionId === collectionId &&
      Object.prototype.hasOwnProperty.call(types, v.resolvedType) && Array.isArray(v.scopes), 'variable')
    const chip = v.resolvedType === 'COLOR' && v.scopes.some(s => ['ALL_SCOPES', 'ALL_FILLS', 'SHAPE_FILL'].includes(s))
    all.push({ path: label(v.name), type: types[v.resolvedType],
      scope: v.scopes.map(s => scopes[s] || label(s)).join(' · ') || 'Внутренняя переменная',
      variable: chip ? v : null })
  }
  result.rows = ids.length
  result.modes = coll.modes.length
  const title = label(coll.name)
  const positions = ids.map(key => coll.variableIds.indexOf(key) + 1)
  const first = Math.min(...positions)
  const last = Math.max(...positions)
  const name = 'Переменные / ' + title + (coll.variableIds.length > 24 ? ' / ' + first + '–' + last : '')
  const subtitle = 'Переменных ' + ids.length + ' из ' + coll.variableIds.length +
    '      ·      Режимы    ' + coll.modes.map(m => label(m.name)).join(' / ')
  const plan = [pageId, collectionId, ids, input.rowMap, name, subtitle, all.map(r => [r.path, r.type, r.scope, r.variable?.id])]
  const matches = page.children.filter(n => n.name === name || (n.type === 'WIDGET' && n.name === title))
  let root = frameId ? await figma.getNodeByIdAsync(frameId) : matches[0]
  check(!frameId || (root && root.id === frameId && root.parent?.id === page.id), 'frame-id')
  check(matches.every(n => n.id === root?.id), 'ambiguous')
  const changes = []
  const rowsToAdd = []
  let guard = null
  if (root) {
    const { head, rows } = structure(root)
    result.frameId = root.id
    check(frameId, 'frame-id-required')
    check(Array.isArray(input.rowMap), 'row-map-required')
    const current = rows.slice(1).map((row, i) => ({ variableId: ids[i], rowId: row.id }))
    check(current.length === input.rowMap.length && current.every((p,i) =>
      p.rowId === input.rowMap[i].rowId && p.variableId === input.rowMap[i].variableId), 'row-map')
    result.rowMap = current
    guard = fingerprint([pageId, collectionId, current, signature(root)])
    check(rows.length <= all.length, 'row-removal')
    const revise = (target, field, next) => {
      if (target[field] !== next) changes.push(() => { mark(target); target[field] = next })
    }
    revise(root, 'name', name)
    const [heading, details] = head.children
    check(heading && details, 'foreign-frame')
    revise(heading, 'characters', title)
    revise(details, 'characters', subtitle)
    for (const [i, spec] of all.entries()) {
      const row = rows[i]
      if (!row) { rowsToAdd.push(i); continue }
      const [badge, path, type, scope] = row.children
      check(badge && path && type && scope, 'foreign-frame')
      if (sample(badge) !== (spec.variable?.id || null)) changes.push(() => swatch(badge, spec.variable))
      revise(path, 'characters', spec.path)
      revise(type, 'characters', spec.type)
      revise(scope, 'characters', spec.scope)
    }
    if (!apply) check(guard === input.stamp, 'manual-changes')
    if (!changes.length && !rowsToAdd.length) {
      result.action = 'unchanged'
      check(input.stamp === guard, 'manual-changes')
      result.ok = true
      result.guard = guard
      return result
    }
  }
  const x = Math.ceil(page.children.reduce((right, n) => Math.max(right, n.x + n.width), 80)) + 96
  result.action = root ? 'update' : 'create'
  result.stamp = fingerprint([plan, guard, root ? null : x])
  if (!apply) { result.ok = true; return result }
  check(input.stamp === result.stamp, 'stale-plan')
  const fonts = await figma.listAvailableFontsAsync()
  for (const font of [regular, strong]) {
    check(fonts.some(v => v.fontName.family === font.family && v.fontName.style === font.style), 'font')
    await figma.loadFontAsync(font)
  }
  // Пока загружались шрифты, библиотека могла измениться независимо от карточки.
  const [fresh, values] = await Promise.all([figma.variables.getVariableCollectionByIdAsync(collectionId), readVariables()])
  check(source === sourceSignature(fresh, values), 'stale-plan')
  if (!root) {
    root = block(null, name, 'VERTICAL', 912, 24, 24, 0, 0x191c21)
    result.frameId = root.id
    root.x = x
    root.y = 96
    root.cornerRadius = 20
    const head = block(root, 'Описание', 'VERTICAL', 864, 0, 12, 6, null)
    cell(head, 'Коллекция', title, 864, 24, true, 0xf5f6fa)
    cell(head, 'Режимы', subtitle, 864, 13, false, 0xb7c2d9)
    for (const [i, spec] of all.entries()) appendRow(root, spec, i)
  } else {
    check(guard === fingerprint([pageId, collectionId, result.rowMap, signature(root)]), 'manual-changes')
    for (const change of changes) change()
    for (const i of rowsToAdd) {
      const spec = all[i]
      check(spec, 'row')
      appendRow(root, spec, i)
    }
  }
  const { rows } = structure(root)
  check(rows.length === all.length && rows.every((row, i) => {
    const spec = all[i]
    const [badge, path, type, scope] = row.children
    return spec && badge && path?.characters === spec.path && type?.characters === spec.type &&
      scope?.characters === spec.scope && sample(badge) === (spec.variable?.id || null)
  }), 'verification')
  const saved = rows.slice(1).map((row, i) => ({ variableId: ids[i], rowId: row.id }))
  check(result.rowMap.every((p,i) => saved[i]?.rowId === p.rowId && saved[i].variableId === p.variableId),
    'row-map')
  result.rowMap = saved
  result.guard = fingerprint([pageId, collectionId, saved, signature(root)])
  result.ok = true
} catch (err) {
  result.stamp = null
  result.rowMap = []
  result.guard = null
  result.errors.push({ code: err?.docError || 'unavailable' })
  result.needsReview = result.createdNodeIds.length + result.mutatedNodeIds.length > 0
}
return result
