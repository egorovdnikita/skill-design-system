// Читает через stdin массив ответов inventory.js из одного файла. Не отправляет данные в сеть.
import { readFileSync } from 'node:fs'

const sections = ['warnings','issues','cycles','external','matches','consumers','scopes','exclusions']
const options = {section:'all', cursor:0, limit:40}
const fail = () => {throw Error('invalid')}
const sources = {pages:'page',nodes:'node',components:'node',styles:'style',collections:'collection',variables:'variable'}
const validId = id => typeof id === 'string' && id.length > 0
function report(input, screenIds, summaryOnly = false) {
  if (!Array.isArray(input)) fail()
  const docs = new Map(), expected = new Map(), pages = new Set(), scanned = new Set()
  const groups = new Map(), graph = new Map(), warnings = new Set()
  const buckets = Object.fromEntries(sections.map(s=>[s,[]]))
  const warn = code => warnings.add(code)
  const add = (section,row) => buckets[section].push({section,...row})
  const exclude = (id,code,extra={}) => add('exclusions',{id,code,...extra})
  const lists = new Map(), chunks = new Map(), locations = new Map(), required = new Set()
  const unavailable = new Set(), dependencies = new Set()
  const collections = new Map(), variables = new Set(), styles = new Set()
  let incompleteReads = 0, unknownRows = 0, allVariables = false, hasCollections = false
  const shape = ({kind,pageId,rootId,collectionId,styleType,target,selection}) =>
    ({kind,pageId,rootId,collectionId,styleType,target,selection})
  function remember(row,batch) {
    if (row.type === 'DETAIL_REQUIRED') {required.add(row.id); return}
    if (row.type === 'UNAVAILABLE') {unavailable.add(row.id); exclude(row.id,'unavailable'); return}
    if (docs.has(row.id)) {warn('duplicate-detail'); return}
    if (!Array.isArray(row.bindings)) warn('no-bindings-field')
    docs.set(row.id,row)
    locations.set(row.id,shape(batch))
  }
  for (const batch of input) {
    if (!Array.isArray(batch?.items)) fail()
    const {kind,items,next,total,cursor,pageId,rootId,collectionId,styleType} = batch
    if (!Number.isSafeInteger(total) || total < 0 ||
        (next != null && (!Number.isSafeInteger(next) || next < 1 || next >= total)) ||
        (cursor !== undefined && (!Number.isSafeInteger(cursor) || cursor < 0)) ||
        items.some(row=>!validId(row?.id))) fail()
    if (batch.invisibleInstanceChildrenSkipped) warn('invisible-children-skipped')
    const scope = shape(batch)
    if (kind === 'detail') {
      let row = items[0]
      if (items.length !== 1) fail()
      if (row.type === 'JSON_PART') {
        const key = JSON.stringify([scope,row.id])
        const data = chunks.get(key) ?? {id:row.id,raw:'',total}
        if (data.total !== total || typeof row.part !== 'string' || !row.part ||
            (cursor ?? data.raw.length) !== data.raw.length) fail()
        data.raw += row.part
        if (data.raw.length !== (next ?? total)) fail()
        if (next !== null) {chunks.set(key,data); continue}
        chunks.delete(key)
        row = JSON.parse(data.raw)
        if (row.id !== data.id) fail()
      } else if (total !== 1 || next !== null || cursor) fail()
      remember(row,batch)
      continue
    }
    if (kind !== 'details' && !Object.hasOwn(sources,kind)) fail()
    if ((['nodes','components'].includes(kind) && !validId(pageId)) ||
        (kind === 'styles' && !['TEXT','PAINT','GRID','EFFECT'].includes(styleType))) fail()
    const key = JSON.stringify(scope)
    if (!lists.has(key)) lists.set(key,{scope,ids:new Set(),total,next:0,invalid:false})
    const list = lists.get(key)
    // В старых ответах cursor отсутствовал. Смещение всё равно проверяется по числу строк и next.
    const start = cursor ?? list.next
    if (list.next === null || list.total !== total || start !== list.next ||
        start + items.length !== (next ?? total) || (!items.length && total)) list.invalid = true
    list.next = next
    if (kind === 'nodes' && rootId) warn('subtree-only')
    for (const row of items) {
      const {id} = row
      if (list.ids.has(id)) {list.invalid = true; warn('duplicate-id')}
      list.ids.add(id)
      if (kind === 'details') {remember(row,batch); continue}
      if (kind === 'pages') {pages.add(id); continue}
      if (kind === 'collections') collections.set(id,row.variableCount)
      if (row.unknown) warn('unreadable-index')
      const prior = expected.get(id)
      if (prior && (prior.pageId !== pageId || prior.type !== row.type || prior.target !== sources[kind] ||
          (prior.collectionId && collectionId && prior.collectionId !== collectionId))) {
        warn('conflicting-index')
        list.invalid = true
      }
      expected.set(id,{type:row.type,pageId,collectionId:collectionId || prior?.collectionId,
        target:sources[kind],screen:row.screenCandidate})
    }
  }
  for (const {id} of chunks.values()) {
    incompleteReads++
    warn('incomplete-list')
    exclude(id,'incomplete-detail')
  }
  for (const {scope,total,next,ids,invalid} of lists.values()) {
    const {kind,pageId,rootId,collectionId,styleType} = scope
    const complete = !invalid && next === null && ids.size === total
    add('scopes',{...scope,total,received:ids.size,complete})
    if (!complete) {
      incompleteReads++
      warn('incomplete-list')
      if (!['pages','details','components'].includes(kind) && !rootId) unknownRows += Math.max(0,total-ids.size)
      continue
    }
    if (kind === 'nodes' && !rootId) scanned.add(pageId)
    if (kind === 'collections') hasCollections = true
    if (kind === 'styles') styles.add(styleType)
    if (kind === 'variables') {
      if (!collectionId) allVariables = true
      else {
        variables.add(collectionId)
        if (collections.get(collectionId) !== ids.size) warn('collection-count-mismatch')
      }
    }
  }
  if (!docs.size && expected.size) warn('no-detail')
  if (!pages.size) warn('unverified-scope')
  if ([...pages].some(id=>!scanned.has(id))) warn('unscanned-pages')
  if ([...scanned].some(id=>!pages.has(id))) warn('unexpected-page')
  if (!hasCollections || styles.size !== 4 || (!allVariables && [...collections.keys()].some(id=>!variables.has(id))))
    warn('missing-resource-lists')
  const counts = new Map()
  for (const [id,entry] of expected) {
    const row = docs.get(id), where = locations.get(id)
    if (!row) {
      if (!unavailable.has(id)) exclude(id,'missing-detail',{pageId:entry.pageId})
      continue
    }
    if ((entry.type && row.type !== entry.type) || (where.target && entry.target !== where.target) ||
        (where.pageId && entry.pageId !== where.pageId) || (entry.collectionId && entry.collectionId !== row.collectionId))
      exclude(id,'scope-mismatch',{pageId:entry.pageId})
    if (entry.target === 'variable') counts.set(row.collectionId,(counts.get(row.collectionId) || 0)+1)
  }
  for (const [id,row] of docs) {
    if (!expected.has(id) && !row.remote && !pages.has(id)) warn('unindexed-detail')
  }
  for (const [key,count] of collections) {
    if (count !== (counts.get(key) || 0)) warn('collection-count-mismatch')
  }
  for (const key of counts.keys()) if (!collections.has(key)) warn('unknown-collection')
  for (const id of required) if (!docs.has(id) && !expected.has(id)) exclude(id,'missing-detail')
  const missing = [...expected.keys()].filter(id=>!docs.has(id)).length
  if (missing || [...required].some(id=>!docs.has(id))) warn('missing-details')
  const untested = missing + unknownRows
  const bindings = {total:0,verified:0}, checkedModes = new Set(), properties = {total:0,unavailable:0}
  function group(kind,value,id,field) {
    const key = JSON.stringify([kind,value])
    if (!groups.has(key)) groups.set(key,{kind,rows:new Map()})
    groups.get(key).rows.set(id,{id,field})
  }
  function color(c,alpha,id,field) {
    if (c && [c.r,c.g,c.b,alpha].every(Number.isFinite)) group('color',[c.r,c.g,c.b,alpha],id,field)
  }
  for (const row of docs.values()) {
    const {id,values:v={},typography:t} = row
    if (row.detached) add('issues',{id,code:'detached'})
    properties.total += row.properties?.length || 0
    if (row.propertiesUnavailable) {
      properties.unavailable++
      add('issues',{id,code:'unreadable-properties'})
      exclude(id,'unreadable-properties')
    }
    if (row.reactionsUnavailable) {
      add('issues',{id,code:'unreadable-reactions'})
      exclude(id,'unreadable-reactions')
    }
    if (row.type === 'INSTANCE' && !row.bindings?.some(link=>link.kind === 'component' && link.field === 'mainComponent'))
      exclude(id,'unverified-master')
    if (t?.hasMissingFont) add('issues',{id,code:'missing-font'})
    if (t?.mixed) add('issues',{id,code:'mixed-text'})
    if (row.remote) add('external',{id})
    for (const link of row.bindings || []) {
      // Приватные имена свойств компонентов не нужны для нахождения потребителя.
      const field = String(link.field || '').replace(/^(properties|componentProperties)\..*/, '$1')
      const edge = {id,field,ref:link.id,kind:link.kind,mode:link.mode}
      bindings.total++
      if (link.status !== 'ok' || !link.id) {
        const code = link.status === 'ok' ? 'missing' : link.status ?? 'unknown'
        add('issues',{...edge,code})
        exclude(id,code,{field,ref:link.id,mode:link.mode})
      } else {
        bindings.verified++
        if (link.mode && (link.kind === 'collection' || link.collectionId))
          checkedModes.add(JSON.stringify([link.collectionId || link.id,link.mode]))
      }
      if (link.remote) add('external',edge)
      if (link.id) {
        dependencies.add(link.id)
        add('consumers',edge)
        if (!link.remote && link.status === 'ok' && !docs.has(link.id)) warn('uninspected-references')
      }
    }
    if (row.collectionId) {
      const edges = []
      for (const [mode,value] of Object.entries(v)) {
        if (value?.type === 'VARIABLE_ALIAS') {
          edges.push({to:value.id,mode,collection:row.collectionId})
          if (!docs.has(value.id)) warn('incomplete-alias-graph')
        } else if (row.type === 'COLOR') color(value,value?.a ?? 1,id,'valuesByMode')
        else if (row.scopes?.includes('CORNER_RADIUS') && Number.isFinite(value)) group('radius',value,id,'valuesByMode')
      }
      graph.set(id,edges)
    }
    for (const field of ['fills','strokes','paints']) {
      if (!Array.isArray(v[field])) continue
      for (const [i,p] of v[field].entries()) if (p.type === 'SOLID' && p.visible !== false) {
        color(p.color,p.opacity ?? 1,id,field+'.'+i)
      }
    }
    for (const key of ['cornerRadius','topLeftRadius','topRightRadius','bottomLeftRadius','bottomRightRadius']) {
      if (Number.isFinite(v[key]) && v[key]>0) group('radius',v[key],id,key)
    }
    if (t && !t.mixed && t.fontName?.family && Number.isFinite(t.fontSize)) {
      const metric = value => value && [value.unit,value.value]
      group('typography',[t.fontName.family,t.fontName.style,t.fontWeight,t.fontSize,metric(t.lineHeight),
        metric(t.letterSpacing),t.textCase,t.textDecoration,t.paragraphSpacing,t.paragraphIndent],id,'typography')
    }
    if (row.shape && row.childCount>0) group('structure',row.shape,id,'shape')
  }
  // Один потребитель выбирает одну моду на коллекцию. Не склеиваем несовместимые пути Light и Dark.
  const cycles = new Set(), modes = new Map(), path = []
  let traversed = 0
  function visit(id) {
    if (++traversed > 60000 || path.length >= 256) {warn('cycle-search-limited');return}
    const start = path.indexOf(id)
    if (start >= 0) {
      const ids = path.slice(start)
      const pivot = ids.indexOf([...ids].sort()[0])
      const ring = ids.slice(pivot).concat(ids.slice(0,pivot))
      const key = JSON.stringify(ring)
      if (!cycles.has(key)) {
        cycles.add(key)
        for (const [i,node] of ring.entries()) add('cycles',{cycle:cycles.size,id:node,ref:ring[(i+1)%ring.length]})
      }
      return
    }
    path.push(id)
    for (const {collection,mode,to} of graph.get(id) || []) {
      const known = modes.has(collection)
      if (known && modes.get(collection) !== mode) continue
      modes.set(collection,mode)
      visit(to)
      if (!known) modes.delete(collection)
      if (traversed > 60000) break
    }
    path.pop()
  }
  for (const id of graph.keys()) {visit(id); if (traversed > 60000) break}
  let matched = 0
  for (const {kind,rows} of groups.values()) if (rows.size>1) {
    matched++
    const [first,...rest] = rows.values()
    for (const row of rest) add('matches',{group:matched,kind,...row,ref:first.id,refField:first.field,count:rows.size})
  }
  if (screenIds !== undefined && (!Array.isArray(screenIds) || !screenIds.every(validId) ||
      new Set(screenIds).size !== screenIds.length)) fail()
  const screens = screenIds ?? [...expected.keys()].filter(id=>expected.get(id).screen)
  for (const id of screens) if (expected.get(id)?.target !== 'node') exclude(id,'screen-outside-index')
  const masters = [...expected.keys()].filter(id=>['COMPONENT','COMPONENT_SET'].includes(expected.get(id).type))
  const excluded = new Set(buckets.exclusions.map(e=>e.id))
  const progress = ids=>({indexed:ids.length,read:ids.filter(id=>docs.has(id) && !excluded.has(id)).length})
  for (const code of warnings) add('warnings',{code})
  const totals = Object.fromEntries(sections.map(s=>[s,buckets[s].length]))
  const coverage = {scope:'input-only',complete:!warnings.size && !excluded.size && !cycles.size,
    details:docs.size,indexed:expected.size,untested,unknownRows,missingDetails:missing,incompleteReads,
    pages:pages.size,scanned:scanned.size,screens:{...progress(screens),candidates:!screenIds},
    masters:progress(masters),properties,bindings,dependencies:dependencies.size,modes:checkedModes.size,exclusions:excluded.size}
  if (summaryOnly) return {coverage,totals,warnings:[...warnings]}
  const {section,cursor,limit,id} = options
  let rows = section === 'all' ? sections.flatMap(s=>buckets[s]) : buckets[section]
  if (id) rows = rows.filter(r=>r.id === id || r.ref === id)
  if (cursor > rows.length) fail()
  const items = rows.slice(cursor,cursor+limit)
  return {coverage,totals,cycleCount:cycles.size,matchGroups:matched,warnings:[...warnings],items,total:rows.length,
    next:cursor+items.length<rows.length?cursor+items.length:null}
}
try {
  for (let i=2;i<process.argv.length;i+=2) {
    const key = process.argv[i].slice(2), value=process.argv[i+1]
    if (!['--cursor','--limit','--id','--section'].includes(process.argv[i]) || !value) fail()
    options[key] = key === 'cursor' || key === 'limit' ? Number(value) : value
  }
  if (![...sections,'all'].includes(options.section) || !Number.isSafeInteger(options.cursor) || options.cursor<0 ||
      !Number.isInteger(options.limit) || options.limit<1 || options.limit>100) fail()
  const data = JSON.parse(readFileSync(0,'utf8'))
  const result = Array.isArray(data) ? report(data) : report(data.after,data.screenIds)
  if (data.before !== undefined) {
    result.before = report(data.before,data.beforeScreenIds ?? data.screenIds,true)
  }
  console.log(JSON.stringify(result))
} catch {
  console.error('Проверьте массив ответов inventory, порядок частей и параметры --section, --id, --cursor, --limit (1–100).')
  process.exitCode = 1
}
