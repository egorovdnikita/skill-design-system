import { test } from 'node:test';
import assert from 'node:assert/strict';
import { spawnSync } from 'node:child_process';
import { fileURLToPath } from 'node:url';

const tool=fileURLToPath(new URL('../scripts/analyze.mjs',import.meta.url));
const send=(data,...args)=>spawnSync(process.execPath,[tool,...args],{input:JSON.stringify(data),encoding:'utf8'});
const analyze=(data,...args)=>{
  const {status,stdout,stderr}=send(data,...args);
  assert.equal(status,0,stderr);
  return JSON.parse(stdout);
};
const detail = row => ({kind:'detail',items:[{bindings:[],name:'Частное название',...row}],total:1,next:null});
const variable = (id,collectionId,values) => detail({id,type:'COLOR',collectionId,values});
const alias = id => ({type:'VARIABLE_ALIAS',id});

test('Циклы учитывают совместимость режимов одной коллекции и не дублируются',()=>{
  const a=variable('a','theme',{light:alias('b')});
  const b=variable('b','theme',{dark:alias('a')});
  assert.equal(analyze([a,b]).cycleCount,0);
  const result=analyze([a,variable('b','brand',{default:alias('a')})],'--section','cycles');
  assert.equal(result.cycleCount,1);
  assert.deepEqual(result.items.map(({id,ref})=>[id,ref]),[['a','b'],['b','a']]);
  assert.equal(analyze([variable('v','theme',{same:alias('v')})]).cycleCount,1);
  assert.ok(analyze([a]).warnings.includes('incomplete-alias-graph'));
});

test('Различает локальные ошибки, внешние связи и полный список потребителей',()=>{
  const responses=[detail({id:'one',bindings:[
    {field:'properties.Частное имя',id:'a',status:'unavailable',kind:'variable',remote:true,name:'Частное'},
    {field:'mainComponent',id:null,status:'missing',kind:'component'},
  ]}),detail({id:'two',bindings:[{id:'a',status:'ok',field:'fills.1.color',kind:'variable'}]})];
  const all=analyze(responses);
  assert.equal(all.totals.consumers,2);
  assert.equal(all.totals.external,1);
  assert.equal(all.totals.issues,2);
  assert.doesNotMatch(JSON.stringify(all),/Частное/);
  const first=analyze(responses,'--section','consumers','--id','a','--limit','1');
  assert.equal(first.next,1);
  const last=analyze(responses,'--section','consumers','--id','a','--cursor',String(first.next));
  assert.equal(last.items[0].field,'fills.1.color');
  assert.equal(last.next,null);
});

test('Совпадения только для анализа. Текст, имена и цвета клиента не выводятся',()=>{
  const frame = id => detail({id,childCount:2,shape:'[FRAME,HORIZONTAL,[TEXT,INSTANCE]]',
    values:{cornerRadius:14,fills:[{type:'SOLID',color:{r:0.1285,g:0.5,b:1}}]},
    typography:{fontSize:14,fontName:{family:'Частное название',style:'Regular'}}});
  const report=analyze([frame('a'),frame('b')],'--section','matches');
  assert.deepEqual(report.items.map(i=>i.kind).sort(),['color','radius','structure','typography']);
  assert.equal(report.matchGroups,4);
  assert.doesNotMatch(JSON.stringify(report),/Частное название|0\.1285|Regular/);
});

test('Не скрывает неполную выборку, детали без имён и разрезанные ответы',()=>{
  const data = [
    {kind:'pages',items:[{id:'p'},{id:'q'}],total:2,next:null},
    {kind:'nodes',pageId:'p',items:[{id:'a'},{id:'b'}],total:2,next:null},
  ];
  const raw=JSON.stringify({id:'a',type:'TEXT',typography:{hasMissingFont:true},bindings:[]});
  const part=(part,next)=>({kind:'detail',items:[{id:'a',type:'JSON_PART',part}],total:raw.length,next});
  const one=part(raw.slice(0,10),10), two=part(raw.slice(10),null);
  const result=analyze([...data,one,two]);
  assert.equal(result.coverage.untested,1);
  assert.ok(result.warnings.includes('unscanned-pages'));
  assert.ok(result.warnings.includes('missing-details'));
  assert.equal(result.totals.issues,1);
  assert.ok(analyze([one]).warnings.includes('incomplete-list'));
  assert.notEqual(send([two]).status,0);
  assert.notEqual(send([],'--limit','0').status,0);
  assert.ok(analyze([{kind:'nodes',rootId:'a',pageId:'p',items:[],total:0}]).warnings.includes('subtree-only'));
});
