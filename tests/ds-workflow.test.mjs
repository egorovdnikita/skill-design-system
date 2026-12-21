import test from 'node:test'
import assert from 'node:assert/strict'
import { execFileSync } from 'node:child_process'
import { readFileSync, readdirSync } from 'node:fs'
import { fileURLToPath } from 'node:url'

const scripts = new URL('../scripts/', import.meta.url)
const AsyncFunction = Object.getPrototypeOf(async function(){}).constructor
function scenario(name) {
  return new AsyncFunction('figma','input',readFileSync(new URL(name+'.js', scripts),'utf8'))
}
test('Все сценарии собираются для Figma. Названия из JSON остаются данными', () => {
  const input=JSON.stringify({name:'"\n)) throw Error() // \\ гипотеза'})
  for (const file of readdirSync(scripts).filter(name=>name.endsWith('.js'))) {
    const body = execFileSync(process.execPath, [fileURLToPath(new URL('compose.mjs',scripts)),file.slice(0,-3)],
      {input,encoding:'utf8'})
    assert.doesNotThrow(()=>new AsyncFunction('figma',body))
    assert.ok(body.includes(JSON.stringify(input)))
    assert.ok(Buffer.byteLength(JSON.stringify({code:body}))<95000)
  }
})

test('12 образцов одного семейства. Смена токена Light меняет контраст только у шести нужных подписей', async()=>{
  const page={type:'PAGE',id:'p',children:[]}
  const theme={id:'theme',modes:[{name:'Light',modeId:'day'},{name:'Dark',modeId:'night'}]}
  const family={id:'buttons',type:'COMPONENT_SET',parent:page}
  const paints=v=>[{type:'SOLID',color:{r:v,g:v,b:v},opacity:1}]
  const color=v=>({...paints(v)[0].color,a:1})
  const byId=new Map([[page.id,page]])
  const token={id:'v',name:'Surface',resolvedType:'COLOR',variableCollectionId:theme.id,
    valuesByMode:{day:color(1),night:color(0)},description:'Фон',scopes:['FRAME_FILL'],
    setValueForMode(mode,value){this.valuesByMode[mode]=value},
    resolveForConsumer(n){return {resolvedType:'COLOR',value:this.valuesByMode[n.resolvedVariableModes.theme]}}}
  const figma={mixed:Symbol(),root:{documentColorProfile:'SRGB',children:[page]},
    async getNodeByIdAsync(id){return byId.get(id)},
    async setCurrentPageAsync(p){assert.equal(p,page)},
    variables:{
      async getLocalVariablesAsync(){return [token]},
      async getVariableByIdAsync(id){return id===token.id ? token : null},
      async getVariableCollectionByIdAsync(id){return id===theme.id ? theme : null},
      setBoundVariableForPaint(p,field,t){return {...p,boundVariables:{[field]:{type:'VARIABLE_ALIAS',id:t.id}}}}
    }}
  const modes=['day','night'], appearances=['Solid','Ghost'], states=['Default','Hover','Disabled']
  const axes=[{kind:'mode',collectionId:theme.id,source:'explicit',values:modes},
    {kind:'property',type:'VARIANT',key:'Appearance',values:appearances},
    {kind:'property',type:'VARIANT',key:'State',values:states}]
  const operations=[], samples=[], checks=[]
  for (const [m,mode] of modes.entries()) for (const [a,Appearance] of appearances.entries()) {
    for (const [s,State] of states.entries()) {
      const x=samples.length*200
      const master={id:'master'+a+s,type:'COMPONENT',parent:family,variantProperties:{Appearance,State}}
      const button={id:'button'+x,parent:page,type:'INSTANCE',children:[],width:160,height:40,
        absoluteBoundingBox:{x,y:0,width:160,height:40},fills:paints(1-m),overrides:[],
        explicitVariableModes:{theme:mode},resolvedVariableModes:{theme:mode},
        componentProperties:{Appearance:{type:'VARIANT',value:Appearance},State:{type:'VARIANT',value:State}},
        getMainComponentAsync:async()=>master}
      const label={type:'TEXT',id:'label'+x,parent:button,characters:'Записаться',fills:paints(m),
        absoluteBoundingBox:{x:x+16,y:10,width:128,height:20},textAutoResize:'HEIGHT'}
      button.children.push(label)
      page.children.push(button)
      byId.set(button.id,button)
      byId.set(label.id,label)
      samples.push({id:button.id,labelId:label.id,at:[m,a,s]})
      checks.push({textId:label.id,minimum:4.5})
      operations.push({kind:'paint',nodeId:button.id,field:'fills',index:0,fromId:null,toId:token.id})
    }
  }
  const write=async(name,plan)=>{
    const run=scenario(name)
    const dry=await run(figma,plan)
    assert.equal(dry.ok,true,JSON.stringify(dry.errors))
    const result=await run(figma,{...plan,apply:true,stamp:dry.stamp,checkpoint:'copy'})
    assert.equal(result.ok,true,JSON.stringify(result.errors))
    return result
  }
  const contrast=()=>scenario('contrast')(figma,{pageId:page.id,checks})
  const matrix=()=>scenario('quality')(figma,{pageId:page.id,familyId:family.id,axes,samples})
  const baseline=await contrast()
  assert.equal(baseline.ok,true)
  const bound=await write('bindings',{pageId:page.id,operations})
  assert.equal(bound.mutatedNodeIds.length,12)
  assert.deepEqual(await contrast(),baseline)
  assert.equal((await matrix()).coverage.verified,12)
  const repeat=await scenario('bindings')(figma,{pageId:page.id,operations})
  assert.equal(repeat.unchanged.length,12)
  const update={kind:'variable',type:'COLOR',name:token.name,collectionId:theme.id,layer:'literal',
    existingId:token.id,description:token.description,scopes:token.scopes,reviewedConsumers:true,
    values:{Light:color(0.2),Dark:color(0)}}
  await write('foundations',update)
  const changed=await contrast()
  assert.equal(changed.complete,true)
  assert.equal(changed.ok,false)
  assert.deepEqual(changed.checked.filter(c=>!c.pass).map(c=>c.textId),samples.slice(0,6).map(s=>s.labelId))
  assert.deepEqual(changed.checked.slice(6),baseline.checked.slice(6))
  assert.equal((await matrix()).coverage.verified,12)
  await write('foundations',{...update,values:{Light:color(1),Dark:color(0)}})
  assert.deepEqual(await contrast(),baseline)
})
