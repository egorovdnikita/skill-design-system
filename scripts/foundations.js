// Один ресурс за вызов. Существующий объект обновляется по ID после сверки потребителей.
const out = {ok:false, apply:input.apply === true, stamp:null, action:null, id:null,
  createdNodeIds:[],mutatedNodeIds:[],createdIds:[],updatedIds:[],errors:[]}
const check=(v,key)=>{if(!v)throw Object.assign(Error(key),{ds:key})}
const valid=s=>typeof s==='string'&&s.length>0&&s.length<300&&s.trim()===s
function canon(o) {
  if(Array.isArray(o))return o.map(canon)
  if(o&&typeof o==='object')return Object.fromEntries(Object.keys(o).sort().map(k=>[k,canon(o[k])]))
  return typeof o==='number'?Math.round(o*1e6)/1e6:o
}
const same=(a,b)=>JSON.stringify(canon(a))===JSON.stringify(canon(b))
function stamp(o){
  let x=5381,y=2166136261
  for(const c of JSON.stringify(canon(o))){x=Math.imul(x,33)^c.codePointAt(0);y=Math.imul(y^c.codePointAt(0),16777619)}
  return (x>>>0).toString(16)+'-'+(y>>>0).toString(16)
}
const {kind,name,existingId}=input
const allowed={TEXT:'Text',PAINT:'Paint',EFFECT:'Effect',GRID:'Grid'}
const vars=figma.variables
let current=null, before=null, next=null, perform, inProgress=false, styleProof
function identify(items) {
  const matches=items.filter(x=>x.name.trim().toLowerCase()===name.toLowerCase())
  check(matches.length<2,'ambiguous-name')
  current=matches[0]||null
  check(!current||current.name===name,'case-conflict')
  if(existingId!=null)check(current&&current.id===existingId,'stale-id')
  check(!current?.remote,'remote')
  out.id=current?.id||null
}
function created(o){out.id=o.id;out.createdIds.push(o.id);return o}
function valueOk(type,v) {
  if(type==='COLOR')return v&&Object.keys(v).every(k=>['r','g','b','a'].includes(k))&&
    ['r','g','b','a'].every(k=>Number.isFinite(v[k])&&v[k]>=0&&v[k]<=1)
  if(type==='FLOAT')return Number.isFinite(v)
  return typeof v===type.toLowerCase()
}
function aliasId(value){
  check(valid(value?.id)&&(value.type===undefined||value.type==='VARIABLE_ALIAS'),'unverified-style-bindings')
  return value.id
}
// Сводка стиля не указывает, какой краске, стопу или свойству принадлежит ID.
function nestedLinks(props,summary){
  const links={}
  function visit(value,path){
    if(Array.isArray(value))return value.forEach((item,i)=>visit(item,path+'['+i+']'))
    if(!value||typeof value!=='object')return
    for(const [key,link] of Object.entries(value.boundVariables||{}))links[path+'.'+key]=aliasId(link)
    for(const [key,child] of Object.entries(value))if(key!=='boundVariables')visit(child,path+'.'+key)
  }
  for(const [key,value] of Object.entries(props))visit(value,key)
  if(summary!=null){
    check(Array.isArray(summary),'unverified-style-bindings')
    const counts=new Map()
    for(const id of Object.values(links))counts.set(id,(counts.get(id)||0)+1)
    for(const link of summary){
      const id=aliasId(link)
      check(counts.get(id)>0,'unverified-style-bindings')
      counts.set(id,counts.get(id)-1)
    }
  }
  return links
}
function protectLinks(from,to){
  for(const [path,id] of Object.entries(from)){
    check(valid(to[path]),'would-unbind')
    if(to[path]!==id)check(same(input.bindingChanges?.[path],{from:id,to:to[path]}),'unreviewed-binding-change')
  }
}
function textLinks(src,keys){
  const links={},length=src.characters?.length||0
  const range=length>0&&typeof src.getRangeBoundVariable==='function'
  let segments
  if(length&&!range&&typeof src.getStyledTextSegments==='function'){
    segments=src.getStyledTextSegments(['boundVariables'])
    let end=0
    for(const part of segments){
      check(part.start===end&&part.end>part.start,'text-range-coverage')
      end=part.end
    }
    check(end===length,'text-range-coverage')
  }
  for(const key of keys){
    const summary=src.boundVariables?.[key]
    const ids=new Set((Array.isArray(summary)?summary:summary==null?[]:[summary]).map(aliasId))
    check(ids.size<=1,'mixed-text-binding')
    let id
    if(range){
      const link=src.getRangeBoundVariable(0,length,key)
      check(link!==figma.mixed,'mixed-text-binding')
      if(link!=null)id=aliasId(link)
    }else if(segments){
      const all=new Set(segments.map(part=>{
        const link=part.boundVariables?.[key]
        return link==null?undefined:aliasId(link)
      }))
      check(all.size===1,'mixed-text-binding')
      id=all.values().next().value
    }else{
      check(!Array.isArray(summary)||!ids.size,'text-range-coverage')
      id=ids.values().next().value
    }
    check(!ids.size||ids.has(id),'unverified-style-bindings')
    if(id)links[key]=id
  }
  return links
}
try{
  check(valid(name)&&name.split('/').every(valid),'name')
  if(kind==='collection'){
    const modes=input.modes
    check(Array.isArray(modes)&&modes.length&&modes.every(valid)&&new Set(modes).size===modes.length,'modes')
    identify(await vars.getLocalVariableCollectionsAsync())
    next=modes
    if(current){
      before=current.modes.map(m=>m.name)
      check(same(before,next),'mode-change-requires-migration')
    }
    perform=()=>{
      const c=created(vars.createVariableCollection(name))
      const first=c.modes[0]
      check(first,'no-default-mode')
      if(first.name!==modes[0])c.renameMode(first.modeId,modes[0])
      for(const mode of modes.slice(1))c.addMode(mode)
      check(same(c.modes.map(m=>m.name),modes),'mode-readback')
    }
  }else if(kind==='variable'){
    const {collectionId,type,values,scopes,description,syntax}=input
    const c=await vars.getVariableCollectionByIdAsync(collectionId)
    check(c&&!c.remote&&c.id===collectionId,'collection')
    check(['COLOR','FLOAT','BOOLEAN','STRING'].includes(type),'type')
    check(values&&same(Object.keys(values).sort(),c.modes.map(m=>m.name).sort()),'mode-coverage')
    check(Array.isArray(scopes)&&scopes.every(k=>valid(k)&&k!=='ALL_SCOPES')&&new Set(scopes).size===scopes.length,'scopes')
    check(valid(description),'description')
    identify((await vars.getLocalVariablesAsync()).filter(v=>v.variableCollectionId===collectionId))
    check(!current||current.resolvedType===type,'type-change')
    const desired={},cache=new Map()
    async function target(id,error){
      if(cache.has(id))return cache.get(id)
      check(cache.size<80,'split-alias-audit')
      const v=await vars.getVariableByIdAsync(id)
      check(v?.id===id&&v.resolvedType===type&&valid(v.variableCollectionId),error)
      cache.set(id,v)
      return v
    }
    for(const mode of c.modes){
      const value=values[mode.name]
      if(value&&typeof value==='object'&&valid(value.alias)){
        check(same(Object.keys(value),['alias']),'unsupported-alias-fields')
        const v=await target(value.alias,'invalid-alias')
        check(v.id!==current?.id,'invalid-alias')
        desired[mode.modeId]={type:'VARIABLE_ALIAS',id:v.id}
      }else{
        check(input.layer==='literal'&&valueOk(type,value),'literal-or-alias')
        desired[mode.modeId]=value
      }
    }
    if(syntax){
      check(Object.entries(syntax).every(([k,v])=>['WEB','ANDROID','iOS'].includes(k)&&valid(v)),'syntax')
      if(syntax.WEB){
        check(/^var\(--[A-Za-z0-9_-]+\)$/.test(syntax.WEB),'web-syntax')
        check(!(await vars.getLocalVariablesAsync()).some(v=>v.id!==current?.id&&v.codeSyntax?.WEB===syntax.WEB),'duplicate-syntax')
      }
    }
    const read=v=>({values:v.valuesByMode,scopes:[...v.scopes].sort(),description:v.description,syntax:v.codeSyntax||{}})
    if(current)before=read(current)
    next={values:desired,scopes:[...scopes].sort(),description,syntax:{...(before?.syntax||{}),...syntax}}
    if(!same(before?.values,desired)&&Object.values(desired).some(v=>v?.type==='VARIABLE_ALIAS')){
      // Кэшируем чтение по ID. Достижимость зависит от уже выбранных на этом пути мод коллекций.
      const active=new Set(),modes=new Map()
      let traversed=0
      async function trace(v) {
        check(!active.has(v.id),'alias-cycle')
        check(++traversed<=60000&&active.size<32,'split-alias-audit')
        active.add(v.id)
        const collection=v.variableCollectionId,known=modes.has(collection)
        for(const [mode,value] of Object.entries(v.valuesByMode)){
          if(value?.type!=='VARIABLE_ALIAS'||known&&modes.get(collection)!==mode)continue
          modes.set(collection,mode)
          await trace(await target(value.id,'missing-alias'))
          if(!known)modes.delete(collection)
        }
        active.delete(v.id)
      }
      await trace({id:current?.id,variableCollectionId:collectionId,valuesByMode:desired})
    }
    perform=()=>{
      const v=current||created(vars.createVariable(name,c,type))
      for(const [id,value] of Object.entries(desired))if(!same(before?.values[id],value))v.setValueForMode(id,value)
      v.scopes=scopes
      v.description=description
      for(const [platform,value] of Object.entries(syntax||{}))v.setVariableCodeSyntax(platform,value)
      check(same(read(v),next),'variable-readback')
    }
  }else if(kind==='style'){
    const type=input.styleType
    check(Object.prototype.hasOwnProperty.call(allowed,type),'style-type')
    const page=figma.root.children.find(p=>p.id===input.pageId)
    check(page?.type==='PAGE','page')
    await figma.setCurrentPageAsync(page)
    const src=await figma.getNodeByIdAsync(input.sourceId)
    let p=src
    while(p&&p.type!=='PAGE')p=p.parent
    check(src&&p?.id===page.id,'source')
    const suffix=allowed[type]
    identify(await figma['getLocal'+suffix+'StylesAsync']())
    const mapping=type==='TEXT'?['fontName','fontSize','lineHeight','letterSpacing','paragraphSpacing','paragraphIndent','textCase','textDecoration']:
      [type==='PAINT'?'paints':type==='EFFECT'?'effects':'layoutGrids']
    if(type==='TEXT'){
      check(src.type==='TEXT'&&!src.hasMissingFont&&src.fontName!==figma.mixed,'font')
      check(src.fontWeight===undefined||Number.isFinite(src.fontWeight),'font-weight')
      for(const k of ['leadingTrim','textWrapStyle','listSpacing','hangingPunctuation','hangingList'])
        if(k in src||current&&k in current)mapping.push(k)
      await figma.loadFontAsync(src.fontName)
      if(current)await figma.loadFontAsync(current.fontName)
    }
    const props={}, bindings={}
    for(const k of mapping){
      const value=src[k==='paints'?'fills':k]
      check(value!==undefined&&value!==figma.mixed,'mixed-or-missing')
      if(type!=='TEXT'){
        check(Array.isArray(value)&&value.length>0,'empty')
        check(!value.some(p=>p.type==='IMAGE'||p.type==='VIDEO'),'media')
      }
      props[k]=value
    }
    let sourceLinks
    if(type==='TEXT'){
      const safe=['fontFamily','fontStyle','fontSize','fontWeight','lineHeight','letterSpacing','paragraphSpacing','paragraphIndent']
      sourceLinks=textLinks(src,safe)
      check(Object.entries(input.bindings||{}).every(([k,id])=>safe.includes(k)&&valid(id)),'style-property')
      for(const key of safe){
        const id=input.bindings?.[key]||sourceLinks[key]
        if(!id)continue
        const v=await vars.getVariableByIdAsync(id)
        const expected=['fontFamily','fontStyle'].includes(key)?'STRING':'FLOAT'
        check(v?.id===id&&v.resolvedType===expected,'style-variable')
        const resolved=v.resolveForConsumer(src).value
        const source=key==='fontFamily'?src.fontName.family:key==='fontStyle'?src.fontName.style:src[key]
        check(same(resolved,source)||source?.unit==='PIXELS'&&same(resolved,source.value),'style-value')
        bindings[key]=v
      }
    }else{
      check(!input.bindings,'style-property')
      sourceLinks=nestedLinks(props,src.boundVariables?.[type==='PAINT'?'fills':mapping[0]])
    }
    const read=s=>{
      const props=Object.fromEntries(mapping.map(k=>[k,s[k]]))
      const links=type==='TEXT'?Object.fromEntries(Object.entries(s.boundVariables||{}).map(([k,v])=>[k,aliasId(v)])):
        nestedLinks(props,s.boundVariables?.[mapping[0]])
      return {props,links}
    }
    if(current)before=read(current)
    next={props,links:type==='TEXT'?Object.fromEntries(Object.entries(bindings).map(([k,v])=>[k,v.id])):sourceLinks}
    if(current)protectLinks(before.links,next.links)
    if(type==='TEXT')protectLinks(sourceLinks,next.links)
    for(const [path,change] of Object.entries(input.bindingChanges||{})){
      check(valid(change?.from)&&valid(change.to)&&next.links[path]===change.to&&
        (before?.links[path]===change.from||sourceLinks[path]===change.from||before?.links[path]===change.to),
        'unreviewed-binding-change')
    }
    styleProof={sourceLinks,fontWeight:type==='TEXT'?src.fontWeight:undefined,changes:input.bindingChanges}
    perform=()=>{
      const s=current||created(figma['create'+suffix+'Style']())
      if(!current)s.name=name
      for(const [k,v] of Object.entries(props))if(!same(before?.props[k],v))s[k]=v
      for(const [k,v] of Object.entries(bindings))s.setBoundVariable(k,v)
      check(same(next,read(s)),'style-readback')
    }
  }else check(false,'kind')
  out.action=!current?'create':same(before,next)?'unchanged':'update'
  out.stamp=stamp([kind,name,input.collectionId,input.pageId,input.sourceId,input.styleType,input.type,current?.id,before,next,styleProof])
  if(out.action==='update')check(existingId===current.id&&input.reviewedConsumers===true,'review-consumers')
  if(out.apply&&out.action!=='unchanged'){
    check(valid(input.checkpoint)&&input.stamp===out.stamp,'checkpoint-or-stale')
    inProgress=true
    if(current)out.updatedIds.push(current.id)
    perform()
  }
  out.ok=true
}catch(e){out.errors.push(e.ds||'api-error');out.needsReview=inProgress;out.stamp=null}
return out
