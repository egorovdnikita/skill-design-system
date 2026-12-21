// Тело use_figma. Создаёт мастер на той же странице. Существующие экраны остаются на месте.
const apply = input.apply === true
const out = {ok:false, apply, stamp:null, ready:false, unchanged:false, ownerId:null,
  variants:[], createdNodeIds:[], mutatedNodeIds:[], errors:[]}
function check(value, code) {if (!value) throw Object.assign(Error(code), {ds:code})}
const text = v => typeof v === 'string' && v === v.trim() && v.length > 0 && v.length <= 512
const fields = {TEXT:'characters', BOOLEAN:'visible', INSTANCE_SWAP:'mainComponent'}
const normalized = v => v.trim().toLowerCase()
function canonical(value) {
  if (typeof value === 'symbol') return ['mixed']
  if (Array.isArray(value)) return value.map(canonical)
  if (!value || typeof value !== 'object') return value
  return Object.fromEntries(Object.keys(value).sort().map(k=>[k,canonical(value[k])]))
}
const same = (a,b) => JSON.stringify(canonical(a)) === JSON.stringify(canonical(b))
const master = n => n.type === 'COMPONENT_SET' || n.type === 'COMPONENT'
const descendants = n => 'children' in n ? n.children : []
// Метка устаревания пробы. Содержимое текстов и значения свойств остаются в Figma.
function stamp(value) {
  let a = 2166136261, b = 5381
  for (const c of JSON.stringify(value)) {
    a = Math.imul(a ^ c.codePointAt(0), 16777619)
    b = Math.imul(b,33) ^ c.codePointAt(0)
  }
  return (a >>> 0).toString(16) + '-' + (b >>> 0).toString(16)
}
function at(root,path) {
  let current = root
  for (const index of path) {
    const child = descendants(current)[index]
    check(child,'clone-path')
    current = child
  }
  return current
}
const fontKeys = new Set()
async function fonts(node) {
  if (node.type !== 'TEXT' && node.type !== 'TEXT_PATH') return
  check(!node.hasMissingFont, 'missing-font')
  const runs = node.characters.length ? node.getStyledTextSegments(['fontName']) : [{fontName:node.fontName}]
  for (const {fontName:f} of runs) {
    check(f && f.family && f.style,'missing-font')
    const key = JSON.stringify([f.family,f.style])
    if (!fontKeys.has(key)) {
      try {await figma.loadFontAsync(f)} catch {check(false,'missing-font')}
      fontKeys.add(key)
    }
  }
}
function axes(name) {
  check(text(name),'variant-name')
  const parts = name.split(',').map(part=>part.split('=').map(s=>s.trim()))
  check(parts.every(p=>p.length === 2 && p.every(text)), 'variant-syntax')
  const keys = parts.map(p=>normalized(p[0]))
  check(new Set(keys).size === keys.length, 'duplicate-axis')
  return {keys,name:parts.map(p=>p.join('=')).join(', ')}
}
const entries = [], definitions = new Map(), sourceIds = new Set(), names = new Set()
let axisNames, size = 0, index = -1
const made = [], created = new Set()
function capture(node) {
  created.add(node.id)
  for (const child of descendants(node)) capture(child)
}
const textRunFields = ('fontName fontStyle fontSize fontWeight textStyleId fillStyleId fills letterSpacing '+
  'lineHeight textCase textDecoration textDecorationStyle textDecorationOffset textDecorationThickness '+
  'textDecorationColor textDecorationSkipInk hyperlink boundVariables openTypeFeatures listOptions '+
  'listSpacing indentation paragraphIndent paragraphSpacing textWrapStyle textStyleOverrides').split(' ')
function model(node,isRoot) {
  const row = {}
  for (const key of ('width height visible opacity fills strokes strokeWeight effects layoutGrids fillStyleId '+
    'strokeStyleId effectStyleId gridStyleId boundVariables layoutMode paddingLeft paddingRight paddingTop '+
    'paddingBottom itemSpacing cornerRadius topLeftRadius topRightRadius bottomLeftRadius bottomRightRadius '+
    'resolvedVariableModes explicitVariableModes characters fontName fontSize fontWeight letterSpacing lineHeight '+
    'textStyleId textAutoResize textCase textDecoration textAlignHorizontal textAlignVertical paragraphSpacing '+
    'paragraphIndent listSpacing hangingList hangingPunctuation leadingTrim textWrapStyle textTruncation maxLines '+
    'layoutSizingHorizontal layoutSizingVertical layoutAlign layoutGrow layoutPositioning '+
    'minWidth minHeight maxWidth maxHeight constraints layoutWrap primaryAxisAlignItems counterAxisAlignItems '+
    'primaryAxisSizingMode counterAxisSizingMode counterAxisSpacing clipsContent blendMode rotation isMask '+
    'strokeAlign strokeTopWeight strokeBottomWeight strokeLeftWeight strokeRightWeight cornerSmoothing '+
    'counterAxisAlignContent itemReverseZIndex strokesIncludedInLayout isExposedInstance '+
    'strokeCap strokeJoin dashPattern vectorPaths reactions').split(' ')) {
    if (key in node) row[key] = node[key] === figma.mixed ? 'mixed' : node[key]
  }
  if (node.layoutMode === 'GRID') {
    for (const key of ['gridRowCount','gridColumnCount','gridRowGap','gridColumnGap','gridAutoTracks','gridItemsPositioning'])
      if (key in node) row[key] = node[key]
    for (const key of ['gridRowSizes','gridColumnSizes']) if (key in node)
      row[key] = node[key].map(track=>track.type === 'HUG' ? {type:track.type} : {type:track.type,value:track.value})
  }
  if (node.parent?.layoutMode === 'GRID') {
    for (const key of ['gridRowAnchorIndex','gridColumnAnchorIndex','gridRowSpan','gridColumnSpan',
      'gridChildHorizontalAlign','gridChildVerticalAlign']) if (key in node) row[key] = node[key]
  }
  if (!isRoot) Object.assign(row,{type:node.type,name:node.name,x:node.x,y:node.y})
  row.references = node.componentPropertyReferences || {}
  row.childrenCount = descendants(node).length
  if ((node.type === 'TEXT' || node.type === 'TEXT_PATH') && node.characters.length)
    row.runs = node.getStyledTextSegments(textRunFields)
  if (node.type === 'INSTANCE') row.properties = node.componentProperties
  return row
}
async function readModel(node,isRoot) {
  const row = model(node,isRoot)
  if (node.type === 'INSTANCE') {
    const main = await node.getMainComponentAsync()
    check(main && !main.removed && main.type === 'COMPONENT' && (main.remote || main.parent),'missing-master')
    row.master = main.id
  }
  return canonical(row)
}
async function inspect(v, page, multiple) {
  check(v && text(v.sourceId) && !sourceIds.has(v.sourceId),'duplicate-or-missing-source')
  sourceIds.add(v.sourceId)
  const frame = await figma.getNodeByIdAsync(v.sourceId)
  check(frame && frame.type === 'FRAME' && !frame.removed && !frame.rotation,'source-frame')
  let p = frame
  while (p && p.type !== 'PAGE') {
    check(!p.locked && p.type !== 'INSTANCE' && !master(p),'locked-or-nested')
    p = p.parent
  }
  check(p && p.id === page.id,'wrong-page')
  let name = input.name
  if (multiple) {
    const parsed = axes(v.name)
    if (!axisNames) axisNames = parsed.keys
    check(same(parsed.keys,axisNames) && !names.has(normalized(parsed.name)),'variant-conflict')
    name = parsed.name
    names.add(normalized(name))
  }
  const paths = new Map(), state = [], snapshot = []
  async function walk(n,path,inside) {
    check(!master(n),'nested-master')
    check(++size <= 180,'split-family')
    await fonts(n)
    if (!inside && path.length) paths.set(n.id,{n,path})
    const view = await readModel(n,!path.length)
    state.push([n.id,n.name,n.parent?.id,view])
    snapshot.push(view)
    for (const [i,child] of descendants(n).entries()) await walk(child,path.concat(i),inside || n.type === 'INSTANCE')
  }
  await walk(frame,[],false)
  const props = [], used = new Set()
  check(Array.isArray(v.properties ?? []),'properties')
  for (const prop of v.properties ?? []) {
    check(prop && text(prop.name) && !/[#=,]/.test(prop.name) &&
      Object.prototype.hasOwnProperty.call(fields,prop.type),'property')
    const field = fields[prop.type], lower = normalized(prop.name)
    check(!axisNames?.includes(lower) && !used.has(lower),'duplicate-property')
    used.add(lower)
    const hit = paths.get(prop.nodeId)
    check(hit && !hit.n.locked,'property-target')
    const {n,path} = hit
    check(!props.some(p=>p.field === field && same(p.path,path)),'field-in-use')
    check(!n.componentPropertyReferences?.[field] && !n.boundVariables?.[field],'field-in-use')
    let value
    if (prop.type === 'TEXT') {
      check(n.type === 'TEXT','text-target')
      value = n.characters
    } else if (prop.type === 'BOOLEAN') value = n.visible
    else {
      check(n.type === 'INSTANCE','swap-target')
      const main = await n.getMainComponentAsync()
      check(main && main.type === 'COMPONENT' && (main.remote || main.parent),'missing-master')
      value = main.id
    }
    const spec = {name:prop.name,type:prop.type,value}
    if (!index) definitions.set(lower,spec)
    else check(same(definitions.get(lower),spec),'different-defaults')
    props.push({path,field,lower,nodeType:n.type})
  }
  check(props.length === definitions.size,'property-set')
  return {frame,name,props,state,snapshot}
}
async function verify(entries, owner, variants) {
  const props = owner.componentPropertyDefinitions
  check(owner.name === input.name && (owner.description || '') === (input.description || ''),'owner-mismatch')
  check(Object.values(props).filter(p=>p.type !== 'VARIANT').length === definitions.size,'property-count')
  for (const [i,entry] of entries.entries()) {
    const component = variants[i]
    check(component && component.type === 'COMPONENT' && component.name === entry.name,'variant-mismatch')
    const planned = new Map()
    for (const prop of entry.props) {
      const n = at(component,prop.path)
      const key = n.componentPropertyReferences?.[prop.field]
      const spec = definitions.get(prop.lower)
      check(n.type === prop.nodeType && key && key.split('#')[0] === spec.name &&
        props[key]?.type === spec.type,'property-mismatch')
      check(same(props[key].defaultValue,spec.value) && !Object.keys(props[key].boundVariables || {}).length,
        'property-default')
      check(!props[key].preferredValues?.length,'property-preferences')
      if (!planned.has(n.id)) planned.set(n.id,[])
      planned.get(n.id).push(prop.field)
    }
    await geometry(entry,component,planned)
    out.variants.push({sourceId:entry.frame.id,componentId:component.id})
  }
  out.ownerId = owner.id
}
async function geometry(entry, component, planned) {
  const current = []
  async function visit(n,root) {
    check(current.length < entry.snapshot.length,'copy-differs')
    const view = await readModel(n,root)
    // Убираем из снимка только проверенные выше связи, добавленные при сборке.
    for (const field of planned.get(n.id) || []) delete view.references[field]
    current.push(view)
    for (const child of descendants(n)) await visit(child,false)
  }
  await visit(component,true)
  check(same(entry.snapshot,current),'copy-differs')
}
// По одному ответу на каждую другую страницу. Не загружаем весь документ одним вызовом.
function findOwners(page) {
  return page.findAllWithCriteria({types:['COMPONENT','COMPONENT_SET']})
    .filter(n=>n.parent?.type !== 'COMPONENT_SET' && normalized(n.name) === normalized(input.name))
}
const receipt = (id,matches) => ({pageId:id, matches, scope:stamp([id,normalized(input.name),matches])})
function catalog(page) {
  const others = (figma.root?.children || [page]).filter(p=>p.id !== page.id)
  const reports = input.catalog ?? []
  check(Array.isArray(reports) && reports.length === others.length,'catalog-incomplete')
  for (const other of others) {
    const report = reports.find(r=>r?.pageId === other.id)
    check(report && Array.isArray(report.matches) && same(report,receipt(other.id,report.matches)),'catalog-incomplete')
    check(!report.matches.length,'name-conflict')
  }
}
try {
  const plan = input.variants
  check(text(input.pageId) && text(input.name),'plan')
  if (input.description !== undefined) check(text(input.description),'description')
  const page = await figma.getNodeByIdAsync(input.pageId)
  check(page && page.type === 'PAGE','page')
  await figma.setCurrentPageAsync(page)
  check(!figma.skipInvisibleInstanceChildren,'incomplete-tree')
  const matches = findOwners(page)
  if (input.catalogOnly === true) {
    check(!apply,'catalog-read-only')
    out.catalog = receipt(page.id,matches.map(n=>n.id))
    out.ok = true
    return out
  }
  check(Array.isArray(plan) && plan.length && plan.length <= 30,'plan')
  const multiple = plan.length > 1
  if (input.existingId === undefined) catalog(page)
  if (input.existingId !== undefined) {
    check(matches.length === 1 && matches[0].id === input.existingId &&
      matches[0].type === (multiple?'COMPONENT_SET':'COMPONENT'),'existing-mismatch')
  } else check(!matches.length,'name-conflict')
  for (const v of plan) {index++;entries.push(await inspect(v,page,multiple))}
  index = -1
  if (input.existingId) {
    const owner = matches[0]
    const variants = multiple ? owner.children : [owner]
    check(variants.length === plan.length,'variant-count')
    await verify(entries,owner,variants)
    out.unchanged = true
  } else {
    out.stamp = stamp([input.pageId,input.name,input.description,input.catalog,plan,entries.map(e=>e.state)])
    out.ready = true
    if (!apply) {out.ok=true;return out}
    check(text(input.checkpoint),'checkpoint')
    check(input.stamp === out.stamp,'stale-plan')
    catalog(page)
    check(!findOwners(page).length,'name-conflict')
    const bounds = page.children.map(n=>n.absoluteRenderBounds || n.absoluteBoundingBox || n)
    const x = Math.ceil(bounds.reduce((right,b)=>Math.max(right,b.x + b.width),0)) + 160
    const y = Math.floor(bounds.reduce((top,b)=>Math.min(top,b.y),0))
    const columns = Math.ceil(Math.sqrt(plan.length))
    const dx = Math.max(...entries.map(e=>e.frame.width)) + 48
    const dy = Math.max(...entries.map(e=>e.frame.height)) + 48
    check(x + dx*columns < 1000000 && Math.abs(y) + dy*plan.length < 1000000,'canvas-bounds')
    const variants = []
    for (const entry of entries) {
      index++
      const copy = entry.frame.clone()
      made.push(copy)
      capture(copy)
      check(copy.parent?.id === page.id && copy.type === 'FRAME','clone-parent')
      const master = figma.createComponentFromNode(copy)
      made.push(master)
      capture(master)
      master.name = entry.name
      master.x = x + index % columns * dx
      master.y = y + Math.floor(index/columns) * dy
      variants.push(master)
    }
    index = -1
    const owner = multiple ? figma.combineAsVariants(variants,page) : variants[0]
    check(owner && owner.type === (multiple?'COMPONENT_SET':'COMPONENT'),'combine')
    if (multiple) {
      made.push(owner)
      capture(owner)
      owner.name = input.name
      owner.x = x
      owner.y = y
      for (const [i,child] of owner.children.entries()) {
        child.x = 24 + i % columns * dx
        child.y = 24 + Math.floor(i/columns)*dy
      }
      owner.resizeWithoutConstraints(columns*dx,Math.ceil(plan.length/columns)*dy)
    }
    if (input.description) owner.description = input.description
    for (const [lower,prop] of definitions) {
      const key = owner.addComponentProperty(prop.name,prop.type,prop.value)
      for (const [i,entry] of entries.entries()) {
        const link = entry.props.find(p=>p.lower === lower)
        check(link,'property-target')
        const n = at(variants[i],link.path)
        check(n.type === link.nodeType,'clone-path')
        n.componentPropertyReferences = {...n.componentPropertyReferences,[link.field]:key}
      }
    }
    await verify(entries,owner,variants)
    out.ready = false
  }
  out.ok = true
} catch (error) {
  out.errors.push({index,code:error.ds || 'unavailable'})
  // Откат ограничен только новыми копиями этого вызова.
  for (const n of made.reverse()) {
    try {if (!n.removed) n.remove()} catch {out.needsReview=true}
  }
  if (made.length) {out.rolledBack=!out.needsReview; out.ownerId=null; out.variants=[]}
}
out.createdNodeIds = [...created]
return out
