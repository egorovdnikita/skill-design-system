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
let current=null, before=null, next=null, perform, inProgress=false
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
    const desired={}
    for(const mode of c.modes){
      const value=values[mode.name]
      if(value&&typeof value==='object'&&valid(value.alias)){
        const v=await vars.getVariableByIdAsync(value.alias)
        check(v&&v.id===value.alias&&v.resolvedType===type&&v.id!==current?.id,'invalid-alias')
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
    if(current&&!same(before.values,desired)&&Object.values(desired).some(v=>v?.type==='VARIABLE_ALIAS')){
      // Разрешён только проверенный набор ID. Считываем конкретную цель, затем её непосредственные зависимости.
      const seen=new Set(),active=new Set([current.id])
      async function trace(id) {
        check(!active.has(id),'alias-cycle')
        if(seen.has(id))return
        check(seen.size<80&&active.size<32,'split-alias-audit')
        const v=await vars.getVariableByIdAsync(id)
        check(v&&v.resolvedType===type,'missing-alias')
        active.add(id)
        for(const value of Object.values(v.valuesByMode))if(value?.type==='VARIABLE_ALIAS')await trace(value.id)
        active.delete(id);seen.add(id)
      }
      for(const value of Object.values(desired))if(value?.type==='VARIABLE_ALIAS')await trace(value.id)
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
    if(type==='TEXT'){
      const safe=['fontFamily','fontStyle','fontSize','fontWeight','lineHeight','letterSpacing','paragraphSpacing','paragraphIndent']
      for(const key of safe){
        const id=input.bindings?.[key]||src.boundVariables?.[key]?.id
        if(!id)continue
        const v=await vars.getVariableByIdAsync(id)
        const expected=['fontFamily','fontStyle'].includes(key)?'STRING':'FLOAT'
        check(v?.resolvedType===expected,'style-variable')
        const resolved=v.resolveForConsumer(src).value
        const source=key==='fontFamily'?src.fontName.family:key==='fontStyle'?src.fontName.style:src[key]
        check(same(resolved,source)||source?.unit==='PIXELS'&&same(resolved,source.value),'style-value')
        bindings[key]=v
      }
      check(Object.keys(input.bindings||{}).every(k=>safe.includes(k)),'style-property')
    }
    const read=s=>({props:Object.fromEntries(mapping.map(k=>[k,s[k]])),
      links:type==='TEXT'?Object.fromEntries(Object.entries(s.boundVariables||{}).map(([k,v])=>[k,v.id])):{}})
    if(current)before=read(current)
    next={props,links:Object.fromEntries(Object.entries(bindings).map(([k,v])=>[k,v.id]))}
    if(current)check(Object.keys(before.links).every(k=>bindings[k]),'would-unbind')
    perform=()=>{
      const s=current||created(figma['create'+suffix+'Style']())
      if(!current)s.name=name
      for(const [k,v] of Object.entries(props))if(!same(before?.props[k],v))s[k]=v
      for(const [k,v] of Object.entries(bindings))s.setBoundVariable(k,v)
      check(same(next,read(s)),'style-readback')
    }
  }else check(false,'kind')
  out.action=!current?'create':same(before,next)?'unchanged':'update'
  out.stamp=stamp([kind,name,input.collectionId,input.pageId,input.sourceId,input.styleType,input.type,current?.id,before,next])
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
