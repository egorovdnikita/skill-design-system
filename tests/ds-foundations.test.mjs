import {fileURLToPath} from 'node:url'
import test from 'node:test'
import assert from 'node:assert/strict'
import {readFileSync} from 'node:fs'
import {spawnSync} from 'node:child_process'
const script=new URL('../scripts/foundations.js',import.meta.url)
const invoke=new (async()=>{}).constructor('figma','input',readFileSync(script,'utf8'))
function setup(){
 const vars=[],cs=[],styles=[]
 const api={
  getLocalVariablesAsync:async()=>vars,getLocalVariableCollectionsAsync:async()=>cs,
  getVariableByIdAsync:async id=>vars.find(v=>v.id===id),
  getVariableCollectionByIdAsync:async id=>cs.find(c=>c.id===id),
  createVariableCollection(name){
   const c={name,id:'C'+cs.length,modes:[{modeId:'0',name:'Mode 1'}],
    renameMode(_,n){this.modes[0].name=n},addMode(n){this.modes.push({name:n,modeId:''+this.modes.length})}}
   cs.push(c);return c
  },
  createVariable(name,c,resolvedType){
   const v={id:'V'+vars.length,name,variableCollectionId:c.id,resolvedType,valuesByMode:{},codeSyntax:{},scopes:[],
    setValueForMode(id,x){this.valuesByMode[id]=x},setVariableCodeSyntax(k,v){this.codeSyntax[k]=v}}
   vars.push(v);return v
  }
 }
 const page={type:'PAGE',id:'1'},source={type:'TEXT',id:'2',parent:page,fontName:{family:'Inter',style:'Medium'},fontSize:16,
  lineHeight:{unit:'PIXELS',value:20},letterSpacing:{unit:'PIXELS',value:0},paragraphSpacing:0,paragraphIndent:0,
  textCase:'ORIGINAL',textDecoration:'NONE'}
 const figma={variables:api,root:{children:[page]},mixed:Symbol('mixed'),setCurrentPageAsync:async()=>{},
  getNodeByIdAsync:async id=>source.id===id?source:null, loadFontAsync:async()=>{},
  getLocalTextStylesAsync:async()=>styles,createTextStyle(){const s={id:'T',boundVariables:{}};styles.push(s);return s}}
 const dry=p=>invoke(figma,p)
 const apply=async p=>{const before=await dry(p);assert.equal(before.ok,true,JSON.stringify(before.errors))
  return dry({...p,stamp:before.stamp,checkpoint:'test',apply:true})}
 return {vars,cs,styles,dry,apply,figma,source}
}
const col={kind:'collection',name:'Theme',modes:['Light','Dark']}
const variable={kind:'variable',type:'FLOAT',collectionId:'C0',layer:'literal',name:'size/control',
 values:{Light:46,Dark:46},scopes:['WIDTH_HEIGHT'],description:'Размер контрола.',syntax:{WEB:'var(--size-control)'}}
test('Повторная сборка сохраняет моды и ID, просроченный план блокируется',async()=>{
 const {cs,vars,apply,dry}=setup()
 assert.equal((await dry(col)).action,'create');assert.equal(cs.length,0)
 assert.equal((await apply(col)).ok,true);assert.equal((await apply(col)).action,'unchanged')
 assert.equal((await dry({...col,modes:['Light']})).ok,false)
 const first=await apply(variable);assert.equal(first.ok,true);assert.equal((await apply(variable)).id,first.id)
 const changed={...variable,values:{Light:47,Dark:47}}
 assert.equal((await dry(changed)).ok,false)
 const update={...changed,existingId:first.id,reviewedConsumers:true}
 const pre=await dry(update);vars[0].valuesByMode['0']=60
 assert.equal((await dry({...update,stamp:pre.stamp,checkpoint:'test',apply:true})).ok,false)
 assert.equal((await apply(update)).id,first.id);assert.equal(vars.length,1);assert.equal(cs.length,1)
})
test('Полное покрытие мод, тип и циклы в алиасах',async()=>{
 const {vars,apply,dry}=setup();await apply(col);await apply(variable)
 const a={...variable,layer:'semantic',name:'action/height',syntax:undefined,values:{Light:{alias:'V0'},Dark:{alias:'V0'}}}
 assert.equal((await dry({...a,values:{Light:1}})).ok,false)
 assert.equal((await dry({...a,type:'COLOR'})).ok,false)
 assert.equal((await dry({...a,values:{Light:1,Dark:1}})).ok,false)
 assert.equal((await apply(a)).ok,true);assert.equal(vars[1].valuesByMode[0].id,'V0')
 const cycle={...variable,existingId:'V0',reviewedConsumers:true,values:{Light:{alias:'V1'},Dark:{alias:'V1'}}}
 assert.deepEqual((await dry(cycle)).errors,['alias-cycle'])
 assert.equal((await dry({...a,name:'second',syntax:variable.syntax})).ok,false)
})
test('Сохраняет стиль букв по источнику и не трогает смешанный текст',async()=>{
 const {styles,source,apply,dry,figma}=setup()
 const spec={kind:'style',styleType:'TEXT',name:'Action/M',pageId:'1',sourceId:'2'}
 assert.equal((await apply(spec)).ok,true);assert.equal(styles[0].fontSize,16)
 assert.equal((await apply(spec)).action,'unchanged')
 source.fontSize=figma.mixed;assert.equal((await dry(spec)).ok,false)
 assert.equal(styles.length,1)
})
test('Сборщик передаёт входные значения как данные и запрещает посторонние файлы',async()=>{
 const compose=new URL('../scripts/compose.mjs',import.meta.url)
 const cmd=(key,input)=>spawnSync(process.execPath,[fileURLToPath(compose),key],{encoding:'utf8',input:JSON.stringify(input)})
 assert.notEqual(cmd('../file',{}).status,0)
 const result=cmd('foundations',{...col,name:"'; throw Error('data')"})
 assert.equal(result.status,0);const run=new (async()=>{}).constructor('figma',result.stdout)
 assert.equal((await run(setup().figma)).action,'create')
})
const alias=id=>({type:'VARIABLE_ALIAS',id})
const textSpec={kind:'style',styleType:'TEXT',name:'Body/M',pageId:'1',sourceId:'2'}
const reviewed={existingId:'T',reviewedConsumers:true}
const change=(path,from='A',to='B')=>({bindingChanges:{[path]:{from,to}}})
for(const [type,field,sourceField,path,make] of [
 ['PAINT','paints','fills','paints[0].color',id=>({type:'SOLID',color:{r:1,g:0,b:0},
  boundVariables:id?{color:alias(id)}:{}})],
 ['PAINT','paints','fills','paints[0].gradientStops[1].color',id=>({type:'GRADIENT_LINEAR',
  gradientStops:[{position:0},{position:1,boundVariables:id?{color:alias(id)}:{}}]})],
 ['EFFECT','effects','effects','effects[0].radius',id=>({type:'DROP_SHADOW',radius:6,
  boundVariables:id?{radius:alias(id)}:{}})],
 ['GRID','layoutGrids','layoutGrids','layoutGrids[0].count',id=>({pattern:'COLUMNS',count:4,
  boundVariables:id?{count:alias(id)}:{}})]
]){
 test('Обновление сохраняет связь по пути '+path+' и требует точной карты замен',async()=>{
  const {figma,styles,source,dry,apply}=setup()
  figma['getLocal'+({PAINT:'Paint',EFFECT:'Effect',GRID:'Grid'})[type]+'StylesAsync']=async()=>styles
  const p={...textSpec,...reviewed,styleType:type}
  const style={name:p.name,id:'T',[field]:[make('A')]}
  styles.push(style)
  source[sourceField]=[make(null)]
  assert.deepEqual((await dry(p)).errors,['would-unbind'])
  source[sourceField]=[make(null),make('A')]
  assert.deepEqual((await dry(p)).errors,['would-unbind'])
  source[sourceField]=[make('B')]
  assert.deepEqual((await dry(p)).errors,['unreviewed-binding-change'])
  for(const map of [change(path,'X'),change(path,'A','X'),change('unused')])
   assert.equal((await dry({...p,...map})).ok,false)
  assert.deepEqual(style[field],[make('A')])
  const approved={...p,...change(path)}
  assert.equal((await apply(approved)).ok,true)
  assert.deepEqual(style[field],[make('B')])
  assert.equal((await dry(approved)).action,'unchanged')
 })
}
test('Привязка из сводки без проверяемого поля блокирует обновление',async()=>{
 const {figma,styles,source,dry}=setup()
 figma.getLocalPaintStylesAsync=async()=>styles
 styles.push({name:textSpec.name,id:'T',paints:[{type:'SOLID'}],boundVariables:{paints:[alias('A')]}})
 source.fills=[{type:'SOLID',opacity:0.8}]
 assert.deepEqual((await dry({...textSpec,...reviewed,styleType:'PAINT'})).errors,['unverified-style-bindings'])
 styles[0].paints[0].boundVariables={color:alias('A')}
 styles[0].boundVariables.paints.push(alias('A'))
 assert.deepEqual((await dry({...textSpec,...reviewed,styleType:'PAINT'})).errors,['unverified-style-bindings'])
})
test('Проверка после записи выявляет потерю связи внутри краски при прежнем значении цвета',async()=>{
 const {figma,styles,source,apply}=setup()
 figma.getLocalPaintStylesAsync=async()=>styles
 let paints=[{type:'SOLID',opacity:1,boundVariables:{color:alias('A')}}]
 styles.push({name:textSpec.name,id:'T',get paints(){return paints},
  set paints(value){paints=value.map(p=>({...p,boundVariables:{}}))}})
 source.fills=[{...paints[0],opacity:0.5}]
 const result=await apply({...textSpec,...reviewed,styleType:'PAINT'})
 assert.deepEqual(result.errors,['style-readback'])
 assert.equal(result.needsReview,true)
 assert.deepEqual(result.updatedIds,['T'])
})
function textSample(){
 const env=setup(),{figma,vars,styles,source}=env
 Object.assign(source,{characters:'Abcd',fontWeight:500,leadingTrim:'NONE',textWrapStyle:'AUTO',
  listSpacing:6,hangingList:true,hangingPunctuation:false,boundVariables:{}})
 const bind=(key,id,value)=>{
  vars.push({id,resolvedType:typeof value==='string'?'STRING':'FLOAT',resolveForConsumer:()=>({value})})
  source.boundVariables[key]=[alias(id)]
 }
 figma.createTextStyle=()=>{
  const s={id:'T',boundVariables:{},setBoundVariable(key,v){this.boundVariables[key]=alias(v.id)}}
  styles.push(s);return s
 }
 source.getRangeBoundVariable=(start,end,key)=>{
  assert.deepEqual([start,end],[0,source.characters.length])
  return source.boundVariables[key]?.[0]||null
 }
 return {...env,bind}
}
test('Текст сохраняет массивы ссылок шрифта, метрики и параметры списков',async()=>{
 const {styles,source,bind,apply,dry,figma}=textSample()
 const values={fontFamily:'Inter',fontWeight:500,fontSize:16,lineHeight:20,letterSpacing:0}
 for(const [k,v] of Object.entries(values))bind(k,k,v)
 assert.equal((await apply(textSpec)).ok,true)
 assert.deepEqual(styles[0].boundVariables,Object.fromEntries(Object.keys(values).map(k=>[k,alias(k)])))
 for(const k of ['listSpacing','hangingList','hangingPunctuation','leadingTrim','textWrapStyle'])
  assert.equal(styles[0][k],source[k])
 assert.equal((await dry(textSpec)).action,'unchanged')
 source.listSpacing=figma.mixed
 assert.equal((await dry({...textSpec,...reviewed})).ok,false)
 source.listSpacing=6;source.fontWeight=figma.mixed
 assert.equal((await dry({...textSpec,...reviewed})).ok,false)
})
test('Одинаковые кегли не разрешают менять переменную, частичную привязку или смешанный диапазон',async()=>{
 const {styles,source,bind,apply,dry,figma}=textSample()
 bind('fontSize','A',16)
 assert.equal((await apply(textSpec)).ok,true)
 const p={...textSpec,...reviewed}
 bind('fontSize','B',16)
 assert.deepEqual((await dry(p)).errors,['unreviewed-binding-change'])
 assert.equal((await apply({...p,...change('fontSize')})).ok,true)
 assert.equal(styles[0].boundVariables.fontSize.id,'B')
 delete source.boundVariables.fontSize
 assert.deepEqual((await dry(p)).errors,['would-unbind'])
 source.boundVariables.fontSize=[alias('B')]
 source.getRangeBoundVariable=(_,__,key)=>key==='fontSize'?figma.mixed:null
 assert.equal((await dry({...p,bindings:{fontSize:'B'}})).ok,false)
 delete source.getRangeBoundVariable
 assert.equal((await dry(p)).ok,false)
 const segments=[{start:0,end:2,boundVariables:{fontSize:alias('B')}},{start:2,end:4,boundVariables:{}}]
 source.getStyledTextSegments=()=>segments
 assert.equal((await dry(p)).ok,false)
 segments[1].boundVariables.fontSize=alias('A')
 assert.equal((await dry(p)).ok,false)
 segments[1].boundVariables.fontSize=alias('B')
 assert.equal((await dry(p)).action,'unchanged')
 segments[1].start=3
 assert.equal((await dry(p)).ok,false)
})
test('Явное поле bindings не обходит проверку ссылок самого текстового образца',async()=>{
 const {source,bind,apply,dry,styles}=textSample()
 bind('fontSize','B',16);bind('fontSize','A',16)
 const spec={...textSpec,bindings:{fontSize:'B'}}
 assert.deepEqual((await dry(spec)).errors,['unreviewed-binding-change'])
 source.boundVariables.fontSize.push(alias('B'))
 assert.deepEqual((await dry({...spec,...change('fontSize')})).errors,['mixed-text-binding'])
 source.boundVariables.fontSize.pop()
 assert.equal((await apply({...spec,...change('fontSize')})).ok,true)
 assert.equal(styles[0].boundVariables.fontSize.id,'B')
 assert.equal(source.boundVariables.fontSize[0].id,'A')
})
test('Цикл существует только при совместимом выборе мод каждой коллекции',async()=>{
 const {vars,apply,dry}=setup()
 await apply(col);await apply(variable)
 const second={...variable,name:'height/base',syntax:undefined,values:{Light:46,Dark:{alias:'V0'}}}
 await apply(second)
 const target={...variable,existingId:'V0',reviewedConsumers:true,values:{Light:{alias:'V1'},Dark:46}}
 assert.equal((await apply(target)).ok,true)
 assert.deepEqual(vars[0].valuesByMode[0],alias('V1'))
 const both={...target,values:{Light:{alias:'V1'},Dark:{alias:'V1'}}}
 assert.deepEqual((await dry(both)).errors,['alias-cycle'])
 await apply({...col,name:'Density'})
 await apply({...second,collectionId:'C1'})
 assert.deepEqual((await dry({...target,values:{Light:{alias:'V2'},Dark:46}})).errors,['alias-cycle'])
})
test('У ссылки допустим только alias, прозрачность и другие преобразования не исчезают молча',async()=>{
 const {vars,apply,dry}=setup();await apply(col)
 const color={...variable,name:'color/base',type:'COLOR',scopes:[],syntax:undefined,
  values:{Light:{r:1,g:1,b:1,a:0.2},Dark:{r:0,g:0,b:0,a:1}}}
 await apply(color)
 for(const extra of [{alpha:0.2},{opacity:0},{transform:null}]){
  const p={...color,name:'color/text',values:{Light:{alias:'V0',...extra},Dark:{alias:'V0'}}}
  assert.deepEqual((await dry(p)).errors,['unsupported-alias-fields'])
 }
 assert.equal(vars.length,1)
})
