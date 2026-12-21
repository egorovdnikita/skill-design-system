import test from 'node:test'
import assert from 'node:assert/strict'
import {readFileSync} from 'node:fs'
const AsyncFunction = Object.getPrototypeOf(async function(){}).constructor
const run = new AsyncFunction('figma','input',readFileSync(new URL('../scripts/contrast.js',import.meta.url),'utf8'))
const solid = (v, opacity = 1) => [{ type:'SOLID', color:{r:v,g:v,b:v}, opacity }]
function example() {
  const page = {type:'PAGE', id:'p', children:[]}
  const add = (id,type,parent,fills,x=0,w=100) => {
    const n = {type,id,parent,fills,children:[],absoluteBoundingBox:{x,y:x,width:w,height:w}}
    parent.children.push(n)
    return n
  }
  const frame = add('f','FRAME',page,solid(1))
  const card = add('c','INSTANCE',frame,[])
  const label = add('t','TEXT',card,solid(0),10,60)
  label.characters='Закрытая подпись'
  const figma = {root:{documentColorProfile:'SRGB'},
    getNodeByIdAsync:async id=>[page,label,card,frame].find(n=>n.id===id)}
  const check = (minimum=4.5) => run(figma,{pageId:page.id,checks:[{textId:'t',minimum}]})
  return {frame,card,label,figma,check,add}
}
test('Чёрный текст на белом фоне даёт 21, унаследованный фон и прозрачность учитываются',async()=>{
  const {check,card,label}=example()
  const result=await check()
  assert.equal(result.ok,true)
  assert.equal(result.checked[0].ratio,21)
  assert.doesNotMatch(JSON.stringify(result),/Закрытая/)
  label.opacity=0.5
  const half=await check()
  assert.equal(half.ok,false)
  assert.ok(Math.abs(half.checked[0].ratio-3.976653)<0.00001)
  label.opacity=1
  card.opacity=0.5
  assert.equal((await check()).checked[0].ratio,half.checked[0].ratio)
  card.opacity=1
  card.fills=solid(0,0.5)
  assert.ok(Math.abs((await check()).checked[0].ratio-5.280823)<0.00001)
})
test('Порог сравнивается до округления, без передачи цветов',async()=>{
  const {check,label}=example()
  label.fills=solid(0.46533)
  const {ratio}= (await check()).checked[0]
  assert.equal((await check(ratio)).ok,true)
  assert.equal((await check(ratio+0.00001)).ok,false)
})
test('Цвет переменной читается в режиме потребителя. Неясная комбинация прозрачностей исключена',async()=>{
  const {check,figma,label}=example()
  label.fills[0].boundVariables={color:{type:'VARIABLE_ALIAS',id:'v'}}
  let alpha=1
  figma.variables={getVariableByIdAsync:async id=>({id,resolvedType:'COLOR',resolveForConsumer:n=>{
    assert.equal(n,label)
    return {value:{r:1,g:1,b:1,a:alpha}}
  }})}
  assert.equal((await check()).checked[0].ratio,1)
  label.fills[0].opacity=alpha=0.5
  assert.equal((await check()).unverified[0].reason,'ambiguous-alpha')
})
test('Неоднородный фон, наложение, маска, эффекты и неизвестный профиль требуют просмотра',async()=>{
  for (const change of [
    s=>s.card.fills=[{type:'GRADIENT_LINEAR'}], s=>s.frame.fills=[], s=>s.label.fills=Symbol(),
    s=>s.card.isMask=true, s=>s.card.effects=[{type:'BACKGROUND_BLUR'}],
    s=>s.add('overlay','RECTANGLE',s.card,solid(1)), s=>s.card.absoluteBoundingBox.width=20,
    s=>s.figma.root.documentColorProfile='DISPLAY_P3', s=>s.label.rotation=90,
    s=>s.card.blendMode='MULTIPLY', s=>s.frame.visible=false
  ]) {
    const scene=example()
    change(scene)
    const result=await scene.check()
    assert.equal(result.complete,false)
    assert.equal(result.ok,false)
    assert.equal(result.checked.length,0)
  }
})
