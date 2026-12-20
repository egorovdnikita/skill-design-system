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
