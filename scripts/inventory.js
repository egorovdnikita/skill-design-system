// Для use_figma. Перед этим фрагментом объявить const input = {...}.
// Списки и пакетное чтение по ID. Курсор относится к неизменённому файлу.
const {kind, id, pageId, rootId, collectionId, target = 'node', cursor = 0,
  limit = 240, maxBytes = 12000} = input
if (!Number.isSafeInteger(cursor) || cursor < 0 || !Number.isInteger(limit) || limit < 1 ||
    !Number.isInteger(maxBytes) || maxBytes < 1024 || maxBytes > 16000) throw Error('Проверьте параметры страницы выдачи')
function bytes(obj) {
  let size = 0
  for (const c of JSON.stringify(obj)) {
    const n = c.codePointAt(0)
    size += n < 128 ? 1 : n < 2048 ? 2 : n < 65536 ? 3 : 4
  }
  return size
}
const isScene = kind === 'nodes' || kind === 'components' || (['detail','details'].includes(kind) && target === 'node')
const base = {kind}
let page
if (isScene) {
  page = figma.root.children.find(node => node.id === pageId)
  if (!page || page.type !== 'PAGE') throw Error('Не найдена требуемая страница')
  await figma.setCurrentPageAsync(page)
  base.pageId = pageId
  if (rootId) base.rootId = rootId
  if (figma.skipInvisibleInstanceChildren) base.invisibleInstanceChildrenSkipped = true
}
async function onPage(nodeId) {
  const node = await figma.getNodeByIdAsync(nodeId)
  if (!node) throw Error('Не найден узел')
  let parent = node, inside = !rootId
  while (parent && parent.type !== 'PAGE') {
    if (parent.id === rootId) inside = true
    parent = parent.parent
  }
  if (!inside && parent?.id !== rootId) throw Error('Узел вне выбранного корня')
  if (!parent || parent.id !== pageId) throw Error('Узел на другой странице')
  return node
}
function summary(item, source) {
  const type = source === 'variable' ? item.resolvedType : source === 'collection' ? 'COLLECTION' : item.type
  const structural = source !== 'node' || ['PAGE','COMPONENT','COMPONENT_SET'].includes(type)
  const name = structural || (input.includeNames === true && type !== 'TEXT') ? item.name : null
  const result = {id:item.id, type, name}
  if (source === 'collection') {
    result.variableCount = item.variableIds.length
    result.modeCount = item.modes.length
  } else if (source === 'node' && type !== 'PAGE' && 'children' in item) {
    result.childCount = item.children.length
  }
  if (source === 'node' && ['FRAME','INSTANCE'].includes(type) &&
      ['PAGE','SECTION'].includes(item.parent?.type)) result.screenCandidate = true
  if (kind === 'nodes') {
    // Лёгкий указатель для выбора приоритетных узлов, без чтения текстов и значений.
    try {
      if (type === 'INSTANCE' || Object.keys(item.boundVariables || {}).length ||
          ['fillStyleId','strokeStyleId','textStyleId','effectStyleId','gridStyleId'].some(key => item[key]) ||
          item.reactions?.length || item.hyperlink || Object.keys(item.explicitVariableModes || {}).length) result.linked = true
    } catch {result.unknown = true}
  }
  return result
}
function envelope(items, total, end) {
  return {...base, cursor, items, total, next:end < total ? end : null}
}
function list(records, source) {
  if (cursor > records.length) throw Error('Неверный курсор. Обновите список')
  const items = []
  let used = 0
  for (let i = cursor; i < records.length && items.length < limit; i++) {
    const row = summary(records[i], source)
    used += bytes(row) + (items.length ? 1 : 0)
    items.push(row)
    if (used + bytes(envelope([], records.length, i+1)) > maxBytes) {
      if (items.length === 1) {
        row.name = null
        row.nameOmitted = true
        if (bytes(envelope(items, records.length, i+1)) > maxBytes) throw Error('Увеличьте maxBytes')
      } else items.pop()
      break
    }
  }
  return envelope(items, records.length, cursor + items.length)
}
if (kind === 'pages') return list(figma.root.children, 'node')
if (kind === 'collections') return list(await figma.variables.getLocalVariableCollectionsAsync(), 'collection')
if (kind === 'variables') {
  if (collectionId) base.collectionId = collectionId
  const all = await figma.variables.getLocalVariablesAsync()
  return list(collectionId ? all.filter(v => v.variableCollectionId === collectionId) : all, 'variable')
}
if (kind === 'styles') {
  base.styleType = input.styleType
  const getters = {TEXT:'getLocalTextStylesAsync', PAINT:'getLocalPaintStylesAsync',
    EFFECT:'getLocalEffectStylesAsync', GRID:'getLocalGridStylesAsync'}
  if (!Object.prototype.hasOwnProperty.call(getters,input.styleType)) throw Error('Нужен один тип стилей')
  return list(await figma[getters[input.styleType]](), 'style')
}
if (kind === 'components' || kind === 'nodes') {
  const root = rootId ? await onPage(rootId) : page
  const components = ['COMPONENT', 'COMPONENT_SET']
  const records = root.type !== 'PAGE' && (kind === 'nodes' || components.includes(root.type)) ? [root] : []
  const inside = !('children' in root) ? [] : kind === 'nodes' ? root.findAll() :
    root.findAllWithCriteria({types:components})
  return list(records.concat(inside), 'node')
}
if (!['detail','details'].includes(kind)) throw Error('Укажите kind и ID объекта')
base.target = target
if (target === 'variable' && collectionId) base.collectionId = collectionId
if (target === 'style' && input.styleType) base.styleType = input.styleType
const getters = {
  node:onPage, style:key=>figma.getStyleByIdAsync(key),
  collection:key=>figma.variables.getVariableCollectionByIdAsync(key),
  variable:key=>figma.variables.getVariableByIdAsync(key)
}
if (!Object.prototype.hasOwnProperty.call(getters,target)) throw Error('Неизвестный вид объекта')
const mixed = v => v !== undefined && v === figma.mixed
const fields = (source, names) => {
  const result = {}
  for (const key of names.split(' ')) {
    if (!(key in source)) continue
    const value = source[key]
    if (value !== undefined) result[key] = mixed(value) ? 'MIXED' : value
  }
  return result
}
// Значения строковых токенов могут содержать пользовательские данные.
const safeValue = value => typeof value === 'string' ? {redacted:true} : value
const seen = new Map()
async function lookup(kind, key) {
  const ref = kind + '/' + key
  if (!seen.has(ref)) seen.set(ref,kind === 'node' ? await figma.getNodeByIdAsync(key) : await getters[kind](key))
  return seen.get(ref)
}
function checkMode(collection, mode) {
  if (!collection) return 'missing'
  if (!Array.isArray(collection.modes)) return 'unknown'
  return mode && collection.modes.some(m => m.modeId === mode) ? 'ok' : 'missing-mode'
}
async function describe(key) {
  const obj = await getters[target](key)
  if (!obj || obj.id !== key || (base.collectionId && obj.variableCollectionId !== base.collectionId) ||
      (base.styleType && obj.type !== base.styleType)) throw Error('Не удалось прочитать объект по ID')
  const item = {...summary(obj,target), values:{}, bindings:[]}
  async function link(field, kind, key, mode) {
    const entry = {field,kind,id:key ?? null,status:'unknown'}
    if (mode !== undefined) entry.mode = mode
    item.bindings.push(entry)
    if (!key && kind !== 'component') {entry.status = 'missing'; return}
    try {
      const resource = kind === 'component' ? await obj.getMainComponentAsync() : await lookup(kind,key)
      if (!resource || resource.removed) { entry.status = 'missing'; return }
      if (!resource.id || (key && resource.id !== key)) return
      entry.id = resource.id
      entry.remote = resource.remote
      entry.status = 'ok'
      if (kind === 'component' && (resource.type !== 'COMPONENT' ||
          (!resource.parent && resource.remote !== true))) entry.status = 'unknown'
      if (kind === 'collection') entry.status = checkMode(resource,mode)
      if (kind === 'variable' && target === 'node' && obj.type !== 'PAGE') {
        const collectionId = resource.variableCollectionId
        entry.collectionId = collectionId
        entry.mode = obj.resolvedVariableModes?.[collectionId]
        if (typeof resource.resolveForConsumer === 'function') {
          const result = resource.resolveForConsumer(obj)
          if (result?.value == null) entry.status = 'unavailable'
          else entry.resolved = safeValue(result.value)
        } else entry.status = 'unknown'
        if (!collectionId) {entry.status = 'unknown'; return}
        const collection = await lookup('collection',collectionId)
        entry.mode ??= collection?.defaultModeId
        const status = checkMode(collection,entry.mode)
        if (status !== 'ok') entry.status = status
        else if (collection.id !== collectionId) entry.status = 'unknown'
      }
    } catch {entry.status = 'unavailable'}
  }
  async function aliases(value, path) {
    if (!value || typeof value !== 'object') return
    if (value.type === 'VARIABLE_ALIAS' && !value.value) { await link(path, 'variable', value.id); return }
    for (const [key,v] of Object.entries(value)) await aliases(v, path ? path + '.' + key : key)
  }
  // Только ID и путь действия. Не переносим URL, строки, клавиши и содержимое выражений.
  async function actions(list, prefix) {
    for (const [i,action] of list.entries()) {
      const path = prefix + '.' + i
      if (action.type === 'SET_VARIABLE') {
        await link(path + '.variableId','variable',action.variableId)
        await aliases(action.variableValue,path + '.variableValue')
      } else if (action.type === 'SET_VARIABLE_MODE') {
        await link(path + '.variableCollectionId','collection',action.variableCollectionId,action.variableModeId ?? null)
      } else if (action.type === 'CONDITIONAL') {
        for (const [j,block] of action.conditionalBlocks.entries()) {
          const branch = path + '.conditionalBlocks.' + j
          await aliases(block.condition,branch + '.condition')
          await actions(block.actions,branch + '.actions')
        }
      } else if (action.type === 'NODE' || action.destinationId) {
        await link(path + '.destinationId','node',action.destinationId)
      }
    }
  }
  // Сводное поле fills может опускать краски без связи. Фактические индексы берём у самих красок.
  async function bound(source, prefix) {
    const rest = {...source.boundVariables}
    for (const key of ['paints','fills','strokes','effects','layoutGrids']) {
      if (!(key in source) || !Array.isArray(source[key])) continue
      let indices = false
      for (const [i, part] of source[key].entries()) {
        const root = prefix + key + '.' + i
        const before = item.bindings.length
        await aliases(part.boundVariables,root)
        if (part.gradientStops) {
          for (const [j, stop] of part.gradientStops.entries()) {
            await aliases(stop.boundVariables,root + '.gradientStops.' + j)
          }
        }
        if (item.bindings.length > before) indices = true
      }
      if (indices) delete rest[key]
    }
    for (const [key,v] of Object.entries(rest)) await aliases(v,prefix + key)
  }
  async function styles(source, prefix) {
    for (const field of ['fillStyleId','strokeStyleId','textStyleId','effectStyleId','gridStyleId']) {
      if (!(field in source)) continue
      const value = source[field]
      if (typeof value === 'string' && value) await link(prefix + field, 'style', value)
    }
  }
  const textFields = 'fontName fontSize fontWeight lineHeight letterSpacing textCase textDecoration paragraphSpacing paragraphIndent'
  function paint(p) {
    const result = fields(p, 'type visible opacity blendMode color gradientTransform scaleMode')
    if (p.gradientStops) result.gradientStops = p.gradientStops.map(stop=>fields(stop,'position color'))
    return result
  }
  function paints(v) {return mixed(v) ? 'MIXED' : v.map(paint)}
  if (target === 'collection') {
    Object.assign(item, fields(obj,'modes defaultModeId remote'))
  } else if (target === 'variable') {
    Object.assign(item, fields(obj,'scopes remote codeSyntax'))
    item.collectionId = obj.variableCollectionId
    for (const [mode, v] of Object.entries(obj.valuesByMode)) {
      item.values[mode] = safeValue(v)
      if (v && v.type === 'VARIABLE_ALIAS') await link('valuesByMode.' + mode, 'variable', v.id, mode)
    }
  } else {
    Object.assign(item, fields(obj,'remote'))
    await bound(obj,'')
    await styles(obj,'')
    item.values = fields(obj, 'opacity strokeWeight strokeAlign cornerRadius topLeftRadius topRightRadius bottomLeftRadius bottomRightRadius itemSpacing counterAxisSpacing paddingLeft paddingRight paddingTop paddingBottom layoutGrids')
    if ('effects' in obj) item.values.effects = obj.effects.map(effect =>
      effect.type === 'SHADER' ? fields(effect, 'type visible') : effect)
    for (const field of ['fills','strokes','paints']) if (field in obj) item.values[field] = paints(obj[field])
    if (target === 'node') {
      item.parentId = obj.parent ? obj.parent.id : null
      if (obj.type === 'FRAME' && 'detachedInfo' in obj && obj.detachedInfo) {
        item.detached = fields(obj.detachedInfo, 'type componentId componentKey')
      }
      item.layout = fields(obj, 'x y width height minWidth minHeight maxWidth maxHeight rotation layoutMode layoutWrap layoutSizingHorizontal layoutSizingVertical primaryAxisSizingMode counterAxisSizingMode primaryAxisAlignItems counterAxisAlignItems constraints layoutPositioning clipsContent visible locked')
      item.shape = JSON.stringify([obj.type, item.layout.layoutMode, 'children' in obj ? obj.children.map(n=>n.type) : []])
      Object.assign(item, fields(obj,'explicitVariableModes resolvedVariableModes'))
      for (const field of ['explicitVariableModes','resolvedVariableModes']) {
        for (const [key,mode] of Object.entries(item[field] || {})) await link(field,'collection',key,mode)
      }
      if ('reactions' in obj) {
        try {
          const reactions = obj.reactions
          item.reactionCount = reactions.length
          for (const [i,r] of reactions.entries()) {
            await actions(r.actions?.length ? r.actions : r.action ? [r.action] : [], 'reactions.' + i + '.actions')
          }
        } catch {item.reactionsUnavailable = true}
      }
      // Текстовая ссылка может существовать без стилей, переменных и reactions.
      if (obj.type === 'TEXT' || obj.type === 'TEXT_PATH') {
        try {
          for (const run of obj.getStyledTextSegments(['hyperlink'])) {
            if (run.hyperlink?.type === 'NODE') {
              await link('segments.' + run.start + '.' + run.end + '.hyperlink','node',run.hyperlink.value)
            }
          }
        } catch {item.reactionsUnavailable = true}
      }
      if (obj.type === 'INSTANCE') {
        await link('mainComponent', 'component', null)
        if ('overrides' in obj) item.overrides = obj.overrides.map(o=>({id:o.id,fields:o.overriddenFields}))
      }
      const owner = obj.type === 'COMPONENT_SET' ||
        (obj.type === 'COMPONENT' && (!obj.parent || obj.parent.type !== 'COMPONENT_SET'))
      if (owner || obj.type === 'INSTANCE') {
        try {
          const props = owner ? obj.componentPropertyDefinitions : obj.componentProperties
          item.properties = Object.entries(props).map(([key,p])=>({key,type:p.type,
            value:p.type === 'TEXT' ? undefined : owner ? p.defaultValue : p.value,options:p.variantOptions}))
          for (const [key,p] of Object.entries(props)) await aliases(p.boundVariables,'properties.' + key)
        } catch {item.propertiesUnavailable = true}
      }
    }
    if (obj.type === 'TEXT') {
      const t = fields(obj, textFields + ' hasMissingFont textAutoResize')
      t.mixed = Object.values(t).includes('MIXED') ||
        (target === 'node' && (mixed(obj.textStyleId) || mixed(obj.fillStyleId) || mixed(obj.fills)))
      if (target === 'node' && (t.mixed || Object.values(obj.boundVariables || {}).some(Array.isArray))) {
        const segments = obj.getStyledTextSegments([...textFields.split(' '),'textStyleId','fillStyleId','boundVariables','fills'])
        // Дубли массива boundVariables не указывают границы диапазонов.
        const keys = new Set(segments.flatMap(segment=>Object.keys(segment.boundVariables || {})))
        item.bindings = item.bindings.filter(b=>!keys.has(b.field.split('.')[0]))
        t.segments = []
        for (const segment of segments) {
          const prefix = 'segments.' + segment.start + '.'
          await bound(segment,prefix)
          await styles(segment,prefix)
          t.segments.push({...fields(segment, 'start end ' + textFields), fills:paints(segment.fills)})
        }
      }
      item.typography = t
    }
  }
  return item
}
const validId = key => typeof key === 'string' && key.length > 0
if (kind === 'details') {
  const {ids} = input
  if (!Array.isArray(ids) || !ids.length || ids.length > 1000 || !ids.every(validId) ||
      new Set(ids).size !== ids.length || cursor >= ids.length) throw Error('Проверьте список ID и курсор')
  // Смена состава или порядка списка между вызовами начинает другую выборку.
  let stamp = 2166136261
  for (const c of JSON.stringify(ids)) stamp = Math.imul(stamp ^ c.codePointAt(0),16777619)
  base.selection = String(stamp >>> 0)
  const items = []
  let used = 0
  for (let i = cursor; i < ids.length && items.length < limit; i++) {
    const key = ids[i]
    let row
    try {row = await describe(key)}
    catch {row = {id:key,type:'UNAVAILABLE'}}
    const overhead = bytes(envelope([],ids.length,i+1))
    if (bytes(row) + overhead > maxBytes) row = {id:key,type:'DETAIL_REQUIRED'}
    used += bytes(row) + (items.length ? 1 : 0)
    if (used + overhead > maxBytes) {
      if (!items.length) throw Error('Увеличьте maxBytes')
      break
    }
    items.push(row)
  }
  return envelope(items,ids.length,cursor + items.length)
}
if (!validId(id)) throw Error('Укажите ID объекта')
const item = await describe(id)
const full = envelope([item],1,1)
if (cursor === 0 && bytes(full) <= maxBytes) return full
// Длинный detail разбивается без потерь. Собрать JSON.parse(parts.join('')) после next === null.
const raw = JSON.stringify(item)
if (cursor >= raw.length) throw Error('Неверный курсор detail')
function piece(end) {return envelope([{id,type:'JSON_PART',part:raw.slice(cursor,end)}], raw.length,end)}
let lo = cursor, hi = raw.length
while (lo < hi) {
  const mid = Math.ceil((lo+hi)/2)
  if (bytes(piece(mid)) <= maxBytes) lo = mid
  else hi = mid-1
}
if (lo <= cursor) throw Error('Увеличьте maxBytes')
return piece(lo)
