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

const list=(kind,items,extras={})=>({kind,items,total:items.length,next:null,cursor:0,...extras});
const pages=(...ids)=>list('pages',ids.map(id=>({id})));
const resources=[
  list('collections',[]),list('variables',[]),
  ...['TEXT','EFFECT','PAINT','GRID'].map(styleType=>list('styles',[],{styleType}))
];

test('Части разных страниц не закрывают пробелы друг друга, включая старый формат без cursor',()=>{
  const data=[pages('a','b'),
    {kind:'nodes',pageId:'a',total:2,items:[{id:'a1'}],next:1},
    {kind:'nodes',pageId:'b',total:2,items:[{id:'b2'}],next:null},
    detail({id:'a1'}),detail({id:'b2'}),...resources];
  const result=analyze(data,'--section','scopes');
  assert.equal(result.coverage.complete,false);
  assert.equal(result.coverage.untested,2);
  assert.equal(result.coverage.unknownRows,2);
  assert.equal(result.coverage.incompleteReads,2);
  assert.equal(result.coverage.scanned,0);
  assert.ok(result.warnings.includes('incomplete-list'));
  assert.deepEqual(result.items.filter(row=>!row.complete).map(r=>r.pageId),['a','b']);
});

test('Пагинация независима для корней, коллекций, типов стилей и пакетов',()=>{
  for (const [kind,field,a,b,extra] of [
      ['nodes','rootId','r1','r2',{pageId:'p'}],['variables','collectionId','m','n',{}],
      ['styles','styleType','PAINT','TEXT',{}],['details','selection','101','102',{target:'node',pageId:'p'}]]) {
    const result=analyze([list(kind,[{id:'x'}],{[field]:a,...extra,total:2,next:1}),
      list(kind,[{id:'y'}],{[field]:b,...extra,total:2,cursor:1})]);
    assert.equal(result.coverage.incompleteReads,2,field);
    assert.equal(result.coverage.complete,false);
  }
  const first=list('nodes',[{id:'x'}],{pageId:'p',total:2,next:1});
  const second=list('nodes',[{id:'y'}],{pageId:'p',total:2,cursor:1});
  for (const batches of [[first],[second],[first,{...second,total:3}],[first,{...second,cursor:0}],
    [first,{...second,items:first.items}],[second,first],[first,second,second]]) {
    const result=analyze([pages('p'),...batches,...resources]);
    assert.ok(result.warnings.includes('incomplete-list'));
    assert.equal(result.coverage.scanned,0);
    assert.equal(result.coverage.complete,false);
  }
});

test('Перемежающиеся полные списки, пакетные детали и сравнение до и после',()=>{
  const catalog=[pages('p','q'),...resources,
    list('nodes',[{id:'one',type:'FRAME',screenCandidate:true}],{pageId:'p',total:2,next:1}),
    list('nodes',[],{pageId:'q'}),
    list('nodes',[{id:'two',type:'COMPONENT'}],{pageId:'p',total:2,cursor:1})];
  const one={id:'one',type:'FRAME',bindings:[]};
  const two={id:'two',type:'COMPONENT',properties:[{type:'TEXT'}],bindings:[]};
  const batch=(items)=>list('details',items,{target:'node',pageId:'p',selection:'1234'});
  const before=[...catalog,batch([one,{id:'two',type:'DETAIL_REQUIRED'}])];
  const after=[...before,detail(two)];
  const result=analyze({before,after,screenIds:['one']});
  assert.equal(result.before.coverage.complete,false);
  assert.equal(result.before.coverage.untested,1);
  assert.equal(result.before.coverage.masters.read,0);
  assert.deepEqual(result.warnings,[]);
  assert.equal(result.coverage.complete,true);
  assert.equal(result.coverage.scanned,2);
  assert.deepEqual(result.coverage.screens,{indexed:1,read:1,candidates:false});
  assert.deepEqual(result.coverage.masters,{indexed:1,read:1});
  assert.equal(result.coverage.properties.total,1);
  assert.equal(analyze(after).coverage.screens.candidates,true);
  assert.equal(analyze([...after,detail(two)]).coverage.complete,false);
  assert.equal(analyze([...catalog,{...batch([one,two]),pageId:'q'}]).coverage.complete,false);
  assert.equal(analyze([...catalog,batch([one,{id:'two',type:'UNAVAILABLE'}])]).coverage.complete,false);
  assert.equal(analyze(after.filter(row=>row.styleType!=='EFFECT')).coverage.complete,false);
});

test('Проблемная цель прототипа, неизвестный мастер и непроверенные режимы видны отдельно',()=>{
  const data=[pages('p'),...resources,list('nodes',[{id:'x',type:'INSTANCE'}],{pageId:'p'}),
    detail({id:'x',type:'INSTANCE',bindings:[
      {kind:'component',field:'mainComponent',id:'m',status:'unknown'},
      {kind:'collection',field:'reactions.0.actions.0.variableCollectionId',id:'k',mode:'night',status:'missing-mode'},
      {kind:'variable',field:'reactions.0.actions.1.variableId',id:'v',collectionId:'k',mode:'day',status:'ok',remote:true}
    ]})];
  const result=analyze(data,'--section','exclusions');
  assert.equal(result.coverage.complete,false);
  assert.deepEqual(result.coverage.bindings,{total:3,verified:1});
  assert.equal(result.coverage.modes,1);
  assert.equal(result.coverage.exclusions,1);
  assert.deepEqual(result.items.map(i=>[i.id,i.code]),[['x','unknown'],['x','missing-mode']]);
  assert.equal(analyze(data,'--section','consumers','--id','k').items[0].mode,'night');
});

test('Части JSON разных страниц и ошибочные курсоры не принимаются за одну деталь',()=>{
  const raw=JSON.stringify({id:'a',type:'TEXT',bindings:[]});
  const part=(value,next,pageId,cursor)=>list('detail',[{id:'a',type:'JSON_PART',part:value}],{pageId,total:raw.length,next,cursor});
  const a=part(raw.slice(0,9),9,'p',0);
  assert.notEqual(send([a,part(raw.slice(9),null,'q',9)]).status,0);
  assert.notEqual(send([a,part(raw.slice(9),null,'p',8)]).status,0);
  assert.equal(analyze([a,part(raw.slice(9),null,'p',9)]).coverage.details,1);
});
