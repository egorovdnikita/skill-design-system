import { test } from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';

const source=readFileSync(new URL('../scripts/quality.js',import.meta.url),'utf8');
const AsyncFunction=Object.getPrototypeOf(async function(){}).constructor;
const quality=new AsyncFunction('figma','input',source);
const secret='Частный текст 🟣';
const box=(x=0,width=160)=>({x,y:0,width,height:40});
function setup(){
  const page={id:'p',type:'PAGE'};
  const family={id:'family',type:'COMPONENT_SET',parent:page,
    componentPropertyDefinitions:{Icon:{type:'BOOLEAN',defaultValue:true}}};
  const master={id:'m',type:'COMPONENT',parent:family,variantProperties:{State:'Default'}};
  const props={State:{type:'VARIANT',value:'Default'},Icon:{type:'BOOLEAN',value:true},
    Label:{type:'TEXT',value:secret},Symbol:{type:'INSTANCE_SWAP',value:'symbol'}};
  const instance={type:'INSTANCE',id:'one',parent:page,width:160,componentProperties:props,
    resolvedVariableModes:{theme:'light'},explicitVariableModes:{},clipsContent:true,
    absoluteBoundingBox:box(),async getMainComponentAsync(){return master}};
  const label={type:'TEXT',id:'label',parent:instance,characters:secret,absoluteBoundingBox:box(12,110),
    textAutoResize:'WIDTH_AND_HEIGHT',textTruncation:'DISABLED',resolvedVariableModes:{language:'ru'},
    boundVariables:{characters:{type:'VARIABLE_ALIAS',id:'token'}}};
  const nodes=[instance,label,master];
  const figma={
    async getNodeByIdAsync(id){return nodes.find(node=>node.id===id)},
    variables:{
      async getVariableCollectionByIdAsync(id){return {id,modes:(id==='theme'?['light','dark']:['ru','en']).map(modeId=>({modeId}))}},
      async getVariableByIdAsync(id){return {id,variableCollectionId:'language',resolvedType:'STRING',resolveForConsumer:()=>({value:secret})}}
    }
  };
  const input={pageId:'p',familyId:'family',axes:[
    {kind:'mode',collectionId:'theme',source:'inherited',values:['light']},
    {kind:'property',key:'State',type:'VARIANT',values:['Default']},
    {kind:'width',values:[160]},
    {kind:'property',key:'Icon',type:'BOOLEAN',values:[true]},
    {kind:'property',key:'Symbol',type:'INSTANCE_SWAP',values:['symbol']},
    {kind:'label',key:'Label',values:[{min:Array.from(secret).length,max:Array.from(secret).length}]},
    {kind:'locale',collectionId:'language',values:['ru']}
  ],samples:[{id:'one',labelId:'label',at:[0,0,0,0,0,0,0]}]};
  return {figma,instance,master,label,input,nodes,props};
}
test('Читает свойства, мастер, ширину, строковый токен локали и режим на существующем образце',async()=>{
  const {figma,input,instance,label}=setup();
  Object.freeze(instance);
  Object.freeze(label);
  const result=await quality(figma,input);
  assert.equal(result.ok,true);
  assert.equal(result.complete,true);
  assert.deepEqual(result.coverage,{required:1,provided:1,verified:1,failed:0,unverified:0,missing:0});
  assert.ok(['behavior','focus','visual','text-fit','localization'].every(key=>result.manual.includes(key)));
  assert.doesNotMatch(JSON.stringify(result),/Частный|Default|State|Symbol|Label|language/);
});
test('Пропущенные комбинации и исключение неприменимых сочетаний через required',async()=>{
  const {figma,input,instance,nodes}=setup();
  input.axes=[{kind:'width',values:[160,240]},{kind:'mode',collectionId:'theme',values:['light','dark']}];
  nodes.push({...instance,id:'two',width:240,resolvedVariableModes:{theme:'dark'}});
  input.samples=[{id:'one',at:[0,0]},{id:'two',at:[1,1]}];
  const missing=await quality(figma,input);
  assert.equal(missing.coverage.verified,2);
  assert.deepEqual(missing.missing,[[0,1],[1,0]]);
  assert.equal(missing.ok,false);
  assert.equal(missing.complete,false);
  input.required=[[0,0],[1,1]];
  assert.equal((await quality(figma,input)).ok,true);
  input.samples[1].id='one';
  assert.deepEqual((await quality(figma,input)).errors,['invalid-sample']);
});
test('Фактические отклонения привязаны к номеру оси и не выводят содержимое',async()=>{
  const {figma,input,instance,master,props,label}=setup();
  instance.explicitVariableModes.theme='light';
  master.variantProperties.State='Disabled';
  instance.width=140;
  props.Icon.value=false;
  props.Symbol.value='changed';
  label.characters=secret+'!';
  const result=await quality(figma,input);
  assert.equal(result.ok,false);
  assert.equal(result.complete,true);
  assert.equal(result.coverage.failed,1);
  assert.deepEqual(result.checks[0].issues,[[0,'inheritance'],[1,'variant'],[2,'width'],[3,'property'],
    [4,'property'],[5,'label-length'],[6,'locale-value']]);
  assert.doesNotMatch(JSON.stringify(result),/Частный|Disabled|changed/);
});
test('Границы, многоточие, недоступная локализация и отсутствующие шрифты не дают ложного успеха',async()=>{
  const {figma,input,label,instance}=setup();
  label.absoluteBoundingBox=box(120,80);
  label.textTruncation='ENDING';
  const result=await quality(figma,input);
  assert.deepEqual(result.checks[0].review,['clipping-risk','truncation-risk']);
  assert.equal(result.coverage.unverified,1);
  assert.equal(result.complete,false);
  label.absoluteBoundingBox=box(0,120);
  label.textTruncation='DISABLED';
  label.hasMissingFont=true;
  assert.deepEqual((await quality(figma,input)).checks[0].issues,[[null,'missing-font']]);
  label.hasMissingFont=false;
  label.boundVariables={};
  assert.deepEqual((await quality(figma,input)).checks[0].issues,[[6,'locale-unavailable']]);
  label.parent=instance.parent;
  assert.deepEqual((await quality(figma,input)).checks[0].issues,[[null,'label-outside-sample']]);
});
test('Нельзя засчитать чужой мастер, другую страницу, удалённую моду или недоступный образец',async()=>{
  const {figma,input,instance,master}=setup();
  figma.variables.getVariableCollectionByIdAsync=async id=>({id,modes:[]});
  const missing=await quality(figma,input);
  assert.deepEqual(missing.checks[0].issues,[[0,'missing-mode'],[6,'missing-mode']]);
  master.parent.id='another';
  assert.deepEqual((await quality(figma,input)).checks[0].issues,[[null,'wrong-family']]);
  master.parent=null;
  assert.equal((await quality(figma,input)).coverage.unverified,1);
  instance.parent.id='other';
  assert.deepEqual((await quality(figma,input)).checks[0].issues,[[null,'wrong-page']]);
  figma.getNodeByIdAsync=async()=>{throw Error(secret)};
  const result=await quality(figma,input);
  assert.equal(result.complete,false);
  assert.doesNotMatch(JSON.stringify(result),/Частный/);
});
test('Одно семейство поддерживает мастер варианта и его свойства по умолчанию',async()=>{
  const {figma,input}=setup();
  input.axes=[input.axes[1],input.axes[3]];
  input.samples=[{id:'m',at:[0,0]}];
  assert.equal((await quality(figma,input)).ok,true);
});
test('Отклоняет неподдерживаемые поля, пустые, дублированные и слишком большие матрицы',async()=>{
  const {figma,input}=setup();
  const axis=input.axes[0];
  for(const axes of [[{...axis,typo:'bad'}],[{...axis,values:[]}],[axis,axis],
    [{kind:'label',values:[{min:1,max:6},{min:5}]}],[{kind:'invented',values:['A']}],
    [{kind:'width',values:[1,2,3,4,5,6,7,8,9]},{...axis,values:'abcdefghi'.split('')}]]) {
    const result=await quality(figma,{...input,axes,samples:[]});
    assert.equal(result.ok,false);
    assert.ok(result.errors.length);
  }
  assert.equal((await quality(figma,{...input,required:[]})).ok,false);
  assert.equal((await quality(figma,{...input,apply:true})).ok,false);
});
