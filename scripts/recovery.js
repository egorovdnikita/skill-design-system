// Один известный ресурс. Поиск в других библиотеках и изменение слоёв исключены.
const out = {ok:false, apply:input.apply===true, action:'inspect', status:'unknown', verifiedBy:null,
  stamp:null, id:null, importedIds:[], createdNodeIds:[], mutatedNodeIds:[], needsReview:false, errors:[]}
const fail = (code,status='unknown') => {throw Object.assign(Error(code),{codeDS:code,statusDS:status})}
const valid = s => typeof s==='string' && s.length>0 && s.length<=512 && s.trim()===s
const {kind,key,collectionKey,evidence} = input
const variable = kind==='variable'
const api = variable ? figma.variables : figma
const getter = variable ? 'getVariableByIdAsync' : kind==='style' ? 'getStyleByIdAsync' : 'getNodeByIdAsync'
const importer = {variable:'importVariableByKeyAsync', style:'importStyleByKeyAsync',
  component:'importComponentByKeyAsync', componentSet:'importComponentSetByKeyAsync'}
const types = {variable:['COLOR','FLOAT','STRING','BOOLEAN'], style:['PAINT','TEXT','EFFECT','GRID'],
  component:['COMPONENT'], componentSet:['COMPONENT_SET']}
const type = input.type ?? (kind==='component' ? 'COMPONENT' : kind==='componentSet' ? 'COMPONENT_SET' : null)
const matches = obj => obj && !obj.removed && (variable ? obj.resolvedType : obj.type)===type
function stamp(plan){
  let x=5381,y=2166136261
  for(const c of JSON.stringify(plan)){
    x=Math.imul(x,33)^c.codePointAt(0)
    y=Math.imul(y^c.codePointAt(0),16777619)
  }
  return (x>>>0).toString(16)+'-'+(y>>>0).toString(16)
}
async function byId(id){
  const obj = await api[getter](id)
  if(!obj || obj.id!==id || !matches(obj))fail('unverified-id')
  return obj
}
async function verifyRemote(obj,expectedKey){
  if(!matches(obj) || !valid(obj.id) || !valid(expectedKey) || obj.key!==expectedKey || obj.remote!==true)
    fail('remote-mismatch')
  if(collectionKey){
    if(!valid(obj.variableCollectionId))fail('collection-mismatch')
    const group=await api.getVariableCollectionByIdAsync(obj.variableCollectionId)
    if(!group || group.id!==obj.variableCollectionId || group.remote!==true || group.key!==collectionKey)
      fail('collection-mismatch')
  }
}
function requireRole(){
  out.status='available'
  if(input.reviewedRole!==true)fail('role-review-required','available')
}
let importing=false
try{
  if(!Object.prototype.hasOwnProperty.call(types,kind) || !types[kind].includes(type))fail('resource-type')
  const candidates=input.candidateIds ?? [],keys=input.candidateKeys ?? []
  if(!Array.isArray(candidates) || !candidates.every(valid) || !Array.isArray(keys) || !keys.every(valid) || key!=null&&!valid(key) ||
    collectionKey!=null&&(!variable || !valid(collectionKey)))fail('invalid-lookup')
  const ids=[...new Set(candidates)]
  if(ids.length>1 || new Set(key ? [...keys,key] : keys).size>1)fail('multiple-candidates','ambiguous')
  if(keys.length && !key)fail('missing-key')
  if(!ids.length && !valid(key))fail('missing-key')
  // Удаление подтверждают отдельно. null, недоступная коллекция и ошибка импорта этого не доказывают.
  if(evidence!=null){
    if(!valid(key) || evidence.key!==key || !['owner','library'].includes(evidence.source) ||
      !['deleted','unavailable','published'].includes(evidence.status))fail('invalid-evidence')
    out.verifiedBy='manual-'+evidence.source
    if(evidence.status!=='published')fail('reported-'+evidence.status,evidence.status)
  }
  if(typeof api?.[getter]!=='function')fail('lookup-unavailable','unavailable')
  if(ids.length){
    const obj=await byId(ids[0])
    out.id=obj.id
    out.verifiedBy='id'
    if(obj.remote===false){
      if((kind==='component'||kind==='componentSet') && !obj.parent)fail('detached-candidate')
      fail('review-local-copy','local-copy')
    }
    await verifyRemote(obj,key ?? obj.key)
    requireRole()
    out.action='reuse'
    out.ok=true
    return out
  }
  let catalogName
  if(collectionKey){
    const library=figma.teamLibrary
    if(typeof library?.getVariablesInLibraryCollectionAsync!=='function' ||
      typeof api.getVariableCollectionByIdAsync!=='function')fail('catalog-unavailable','unavailable')
    const rows=await library.getVariablesInLibraryCollectionAsync(collectionKey)
    if(!Array.isArray(rows))fail('catalog-unavailable','unavailable')
    const found=rows.filter(item=>item.key===key)
    if(found.length>1)fail('multiple-candidates','ambiguous')
    if(!found.length)fail('key-not-in-collection')
    if(found[0].resolvedType!==type)fail('catalog-type')
    catalogName=found[0].name
    out.verifiedBy='collection'
  }else if(!evidence){
    // Для стилей и компонентов в Plugin API нет чтения по опубликованному ключу без импорта.
    fail('publication-unverified')
  }
  requireRole()
  if(typeof api[importer[kind]]!=='function')fail('import-unavailable','unavailable')
  let file
  try{file=figma.fileKey}catch{}
  if(file && input.targetFileKey!=null && file!==input.targetFileKey)fail('wrong-file')
  file=file || input.targetFileKey
  if(!valid(file))fail('target-file-required')
  out.action='import'
  out.stamp=stamp([file,kind,type,key,collectionKey,catalogName,out.verifiedBy,input.reviewedRole])
  if(out.apply){
    if(!valid(input.checkpoint) || input.stamp!==out.stamp)fail('checkpoint-or-stale','available')
    importing=true
    const obj=await api[importer[kind]](key)
    if(valid(obj?.id))out.importedIds.push(obj.id)
    if(!matches(obj) || !valid(obj.id) || obj.key!==key || obj.remote!==true)fail('import-mismatch')
    const actual=await byId(obj.id)
    await verifyRemote(actual,key)
    if(catalogName!==undefined && actual.name!==catalogName)fail('catalog-changed')
    out.id=actual.id
    out.verifiedBy='import-readback'
  }
  out.ok=true
}catch(error){
  out.status=error?.statusDS || 'unavailable'
  out.errors.push(error?.codeDS || (importing?'import-or-readback-unavailable':'lookup-unavailable'))
  out.stamp=null
  out.needsReview=importing
}
return out
