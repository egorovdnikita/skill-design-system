// Читает через stdin массив ответов inventory.js из одного файла. Не отправляет данные в сеть.
import { readFileSync } from 'node:fs'

const sections = ['warnings','issues','cycles','external','matches','consumers']
const options = {section:'all', cursor:0, limit:40}
const fail = () => {throw Error('invalid')}
function report(input) {
  if (!Array.isArray(input)) fail()
  const docs = new Map(), expected = new Set(), pages = new Set(), scanned = new Set()
  const groups = new Map(), graph = new Map(), warnings = new Set()
  const buckets = Object.fromEntries(sections.map(s=>[s,[]]))
  const warn = code => warnings.add(code)
  const add = (section,row) => buckets[section].push({section,...row})
  let chunk, remaining = 0
  for (const batch of input) {
    if (!Array.isArray(batch?.items)) fail()
    const {kind,items,next,total} = batch
    if (batch.invisibleInstanceChildrenSkipped) warn('invisible-children-skipped')
    if (kind !== 'detail') {
      if (chunk) fail()
      if (remaining && remaining.kind !== kind) warn('incomplete-list')
      const start = remaining && remaining.kind === kind ? remaining.next : 0
      if (start + items.length !== (next ?? total)) warn('incomplete-list')
      remaining = next == null ? 0 : {kind,next}
      if (kind === 'nodes' && batch.rootId) warn('subtree-only')
      else if (kind === 'nodes' && batch.pageId) scanned.add(batch.pageId)
      for (const row of items) {
        if (typeof row.id !== 'string') fail()
        if (kind === 'pages') pages.add(row.id)
        else expected.add(row.id)
      }
      continue
    }
    if (remaining) {warn('incomplete-list'); remaining = 0}
    let row = items[0]
    if (items.length !== 1 || !row || typeof row.id !== 'string') fail()
    if (row.type === 'JSON_PART') {
      chunk ??= {id:row.id, data:'',total}
      if (chunk.id !== row.id || chunk.total !== total || typeof row.part !== 'string') fail()
      chunk.data += row.part
      if (chunk.data.length !== (next ?? total)) fail()
      if (next != null) continue
      row = JSON.parse(chunk.data)
      if (row.id !== chunk.id) fail()
      chunk = undefined
    } else if (chunk) fail()
    if (docs.has(row.id)) {warn('duplicate-detail'); continue}
    if (!Array.isArray(row.bindings)) warn('no-bindings-field')
    docs.set(row.id,row)
  }
  if (remaining || chunk) warn('incomplete-list')
  if (!docs.size) warn('no-detail')
  if (!pages.size || !expected.size) warn('unverified-scope')
  if ([...pages].some(id=>!scanned.has(id))) warn('unscanned-pages')
  const untested = [...expected].filter(id=>!docs.has(id)).length
  if (untested) warn('missing-details')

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
    if (row.propertiesUnavailable) add('issues',{id,code:'unreadable-properties'})
    if (t?.hasMissingFont) add('issues',{id,code:'missing-font'})
    if (t?.mixed) add('issues',{id,code:'mixed-text'})
    if (row.remote) add('external',{id})
    for (const link of row.bindings || []) {
      // Приватные имена свойств компонентов не нужны для нахождения потребителя.
      const field = String(link.field || '').replace(/^(properties|componentProperties)\..*/, '$1')
      const edge = {id,field,ref:link.id,kind:link.kind}
      if (link.status !== 'ok') add('issues',{...edge,code:link.status ?? 'unknown'})
      if (link.remote) add('external',edge)
      if (link.id) {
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
  for (const code of warnings) add('warnings',{code})
  const totals = Object.fromEntries(sections.map(s=>[s,buckets[s].length]))
  const coverage = {scope:'input-only',details:docs.size,indexed:expected.size,untested,pages:pages.size,scanned:scanned.size}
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
  console.log(JSON.stringify(report(JSON.parse(readFileSync(0,'utf8')))))
} catch {
  console.error('Проверьте массив ответов inventory, порядок частей и параметры --section, --id, --cursor, --limit (1–100).')
  process.exitCode = 1
}
