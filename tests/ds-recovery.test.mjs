import {readFileSync} from 'node:fs'
import test from 'node:test'
import assert from 'node:assert/strict'
const run = new (async()=>{}).constructor('figma','input',readFileSync(new URL('../scripts/recovery.js',import.meta.url),'utf8'))
const key='published-key'
const publication={status:'published',key,source:'owner'}
const types={variable:'COLOR',style:'PAINT',component:'COMPONENT',componentSet:'COMPONENT_SET'}
function fixture(kind='variable'){
  const calls=[],catalog=[{key,resolvedType:'COLOR',name:'private token'}]
  const resource={id:'external-id',key,remote:true,name:catalog[0].name,...(kind==='variable'
    ? {resolvedType:'COLOR',variableCollectionId:'group-id'} : {type:types[kind]})}
  const group={id:'group-id',key:'collection',remote:true}
  const byId=async id=>{calls.push(['id',id]);return id===resource.id?resource:null}
  const load=method=>async key=>{calls.push([method,key]);return {...resource}}
  const figma={fileKey:'destination',
    teamLibrary:{
      getVariablesInLibraryCollectionAsync:async id=>{calls.push(['collection',id]);return catalog},
      getAvailableLibraryVariableCollectionsAsync:async()=>{calls.push(['scan']);throw Error('scan')}
    },
    variables:{getVariableByIdAsync:byId,getVariableCollectionByIdAsync:async id=>{
      calls.push(['verify-collection',id]);return group
    },importVariableByKeyAsync:load('variable')},
    getStyleByIdAsync:byId,getNodeByIdAsync:byId,importStyleByKeyAsync:load('style'),
    importComponentByKeyAsync:load('component'),importComponentSetByKeyAsync:load('componentSet')}
  const spec={kind,key,type:types[kind],reviewedRole:true,...(kind==='variable'?{collectionKey:group.key}:{evidence:publication})}
  const dry=(changes={})=>run(figma,{...spec,...changes})
  const apply=async(changes={})=>{
    const probe=await dry(changes)
    assert.equal(probe.ok,true,JSON.stringify(probe))
    return dry({...changes,apply:true,checkpoint:'version',stamp:probe.stamp})
  }
  return {figma,calls,catalog,resource,group,spec,dry,apply}
}
for(const kind of Object.keys(types)){
  test('Точечный импорт '+kind+' сверяет ID, ключ, тип и происхождение без изменения экранов',async()=>{
    const {calls,dry,apply,resource}=fixture(kind)
    const probe=await dry()
    assert.equal(probe.ok,true)
    assert.equal(probe.action,'import')
    assert.equal(probe.verifiedBy,kind==='variable'?'collection':'manual-owner')
    assert.deepEqual(calls,kind==='variable'?[['collection','collection']]:[])
    const result=await apply()
    assert.equal(result.ok,true)
    assert.equal(result.id,resource.id)
    assert.equal(result.verifiedBy,'import-readback')
    assert.deepEqual(result.importedIds,[resource.id])
    assert.deepEqual(result.createdNodeIds,[])
    assert.deepEqual(result.mutatedNodeIds,[])
    assert.deepEqual(calls.filter(([name])=>name in types),[[kind,key]])
    assert.ok(calls.some(([name,id])=>name==='id'&&id===resource.id))
    assert.equal(JSON.stringify(result).includes(resource.name),false)
    calls.length=0
    const reuse=await dry({candidateIds:[result.id]})
    assert.equal(reuse.action,'reuse')
    assert.equal(reuse.id,result.id)
    assert.equal(reuse.stamp,null)
    assert.deepEqual(calls,kind==='variable'?[['id',resource.id],['verify-collection','group-id']]:[['id',resource.id]])
  })
}
test('Проверка публикации и роли предшествует импорту стиля и компонента',async()=>{
  for(const kind of ['style','component','componentSet']){
    const {dry,calls}=fixture(kind)
    assert.equal((await dry({evidence:undefined})).status,'unknown')
    assert.deepEqual((await dry({reviewedRole:false})).errors,['role-review-required'])
    assert.equal((await dry({evidence:{...publication,key:'another'}})).ok,false)
    assert.equal((await dry({evidence:{...publication,status:'deleted',source:'guess'}})).status,'unknown')
    for(const status of ['deleted','unavailable']){
      const r=await dry({evidence:{...publication,status},apply:true,checkpoint:'version',stamp:'fake'})
      assert.equal(r.status,status)
      assert.equal(r.verifiedBy,'manual-owner')
      assert.equal(r.ok,false)
      assert.equal(r.stamp,null)
    }
    assert.deepEqual(calls,[])
  }
})
test('Неизвестный ID, нет доступа, локальная копия и несколько кандидатов различаются',async()=>{
  const {dry,calls,resource,figma}=fixture('component')
  const ids={candidateIds:[resource.id]}
  assert.equal((await dry({candidateIds:['lost']})).status,'unknown')
  assert.equal((await dry({candidateIds:[resource.id,'other']})).status,'ambiguous')
  assert.equal((await dry({candidateKeys:[key,'other-key']})).status,'ambiguous')
  assert.equal((await dry({...ids,key:'other',evidence:undefined})).status,'unknown')
  resource.remote=false
  assert.equal((await dry(ids)).status,'unknown')
  resource.parent={type:'PAGE'}
  resource.key='local-key'
  assert.equal((await dry(ids)).status,'local-copy')
  figma.getNodeByIdAsync=async()=>{throw Error('private file name')}
  const inaccessible=await dry(ids)
  assert.equal(inaccessible.status,'unavailable')
  assert.equal(JSON.stringify(inaccessible).includes('private'),false)
  assert.equal(calls.some(([name])=>name==='component'),false)
})
test('Пустой каталог, другой тип, неоднозначный ключ и ошибка чтения не доказывают удаление',async()=>{
  const {figma,catalog,dry,calls}=fixture()
  assert.equal((await dry({type:'FLOAT'})).status,'unknown')
  catalog.push({...catalog[0]})
  assert.equal((await dry()).status,'ambiguous')
  catalog.length=0
  assert.equal((await dry()).status,'unknown')
  figma.teamLibrary.getVariablesInLibraryCollectionAsync=async()=>{throw Error('private name')}
  assert.equal((await dry()).status,'unavailable')
  assert.equal(calls.every(([op,id])=>op==='collection'&&id==='collection'),true)
  delete figma.teamLibrary
  assert.equal((await dry()).status,'unavailable')
})
test('Просроченная проба и отсутствующая версия блокируют запись ещё до вызова импорта',async()=>{
  const {dry,catalog,figma,calls}=fixture()
  const plan=await dry(),record={stamp:plan.stamp,apply:true,checkpoint:'version'}
  assert.equal((await dry({...record,checkpoint:''})).ok,false)
  assert.equal((await dry({...record,reviewedRole:false})).ok,false)
  figma.fileKey='other-file'
  assert.equal((await dry(record)).ok,false)
  figma.fileKey='destination'
  catalog[0].name='changed'
  assert.deepEqual((await dry(record)).errors,['checkpoint-or-stale'])
  assert.equal(calls.some(([name])=>name==='variable'),false)
})
test('При скрытом ключе файла он нужен в плане. При доступном проверяется совпадение',async()=>{
  const {figma,dry,apply}=fixture('style')
  assert.equal((await dry({targetFileKey:'other'})).ok,false)
  delete figma.fileKey
  assert.deepEqual((await dry()).errors,['target-file-required'])
  assert.equal((await apply({targetFileKey:'destination'})).ok,true)
})
test('После вызова импорта неверная сущность, коллекция или ошибка требуют перечитать состояние',async()=>{
  for(const defect of ['remote','key','type','readback','collection','rejected','name']){
    const {figma,apply,resource,group}=fixture()
    if(defect==='remote')resource.remote=false
    if(defect==='key')resource.key='wrong-key'
    if(defect==='type')resource.resolvedType='FLOAT'
    if(defect==='readback')figma.variables.getVariableByIdAsync=async()=>null
    if(defect==='collection')group.key='other'
    if(defect==='rejected')figma.variables.importVariableByKeyAsync=async()=>{throw Error('private name')}
    if(defect==='name')resource.name='changed'
    const r=await apply()
    assert.equal(r.ok,false,defect)
    assert.equal(r.needsReview,true)
    assert.equal(r.stamp,null)
    assert.equal(r.id,null)
    assert.notEqual(r.status,'deleted')
    assert.equal(JSON.stringify(r).includes('private'),false)
    assert.deepEqual(r.importedIds,defect==='rejected'?[]:[resource.id])
  }
})
