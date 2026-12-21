import { test } from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';

const source = readFileSync(new URL('../scripts/inventory.js', import.meta.url), 'utf8');
const AsyncFunction = Object.getPrototypeOf(async function () {}).constructor;
const read = new AsyncFunction('figma', 'input', source);
const alias = id => ({ type: 'VARIABLE_ALIAS', id });
const never = () => assert.fail('Недопустимое чтение');
function withPage(children) {
  const page = {
    id: 'p', type: 'PAGE', name:'Продукт', children,
    findAll: () => children,
    findAllWithCriteria: ({types}) => children.filter(node => types.includes(node.type)),
  };
  for (const node of children) node.parent ??= page;
  const figma = {
    root: {children: [page]}, mixed: Symbol('mixed'), switches:0,
    async setCurrentPageAsync(target) {assert.equal(target, page); this.switches++;},
    async getNodeByIdAsync(id) {return children.find(n => n.id === id) || null;},
  };
  return figma;
}
const detail = (figma, id, options) => read(figma, {kind:'detail',id,pageId:'p',...options});

test('Широкая инвентаризация не читает значения, свойства и содержимое текста', async () => {
  const figma = withPage([
    {id:'t', type:'TEXT', name:'Приватный текст', get characters(){never();}},
    {id:'part', type:'COMPONENT', name:'Button', get componentPropertyDefinitions(){never();}},
    {id:'i', type:'INSTANCE', name:'Имя', get componentProperties(){never();}},
  ]);
  figma.variables = {
    async getLocalVariableCollectionsAsync(){return [{id:'k',name:'Theme',modes:[{}],variableIds:['a']}];},
    async getLocalVariablesAsync(){return [{id:'a',name:'base',resolvedType:'FLOAT',
      variableCollectionId:'k',get valuesByMode(){never();}}];},
  };
  assert.equal((await read(figma,{kind:'pages'})).items[0].id,'p');
  assert.equal((await read(figma,{kind:'collections'})).items[0].variableCount,1);
  assert.deepEqual((await read(figma,{kind:'variables',collectionId:'k'})).items,[{id:'a',name:'base',type:'FLOAT'}]);
  assert.equal(figma.switches,0);
  const page = await read(figma,{kind:'nodes',pageId:'p',includeNames:true,limit:2});
  assert.equal(page.next,2);
  assert.equal(page.items[0].name,null);
  assert.equal(figma.switches,1);
  const part = await read(figma,{kind:'components',pageId:'p'});
  assert.deepEqual(part.items.map(n=>n.id),['part']);
  await assert.rejects(read(figma,{kind:'styles',styleType:'__proto__'}));
  await assert.rejects(read(figma,{kind:'nodes',pageId:'wrong'}));
});

test('Пагинация по байтам UTF-8 отдаёт каждый ID ровно раз',async()=>{
  const styles = Array.from({length:33},(_,i)=>({type:'TEXT',id:String(i),name:'ы🟦'.repeat(i === 10 ? 500 : 17)}));
  const figma = {async getLocalTextStylesAsync(){return styles;}, getLocalGridStylesAsync:never};
  let cursor=0;
  const seen=[];
  do {
    const response=await read(figma,{kind:'styles',styleType:'TEXT',cursor,maxBytes:1024});
    assert.ok(Buffer.byteLength(JSON.stringify(response))<=1024);
    assert.ok(response.next===null || response.next>cursor);
    seen.push(...response.items);
    cursor=response.next;
  } while (cursor!==null);
  assert.deepEqual(seen.map(n=>n.id), styles.map(n=>n.id));
  assert.equal(seen[10].nameOmitted,true);
});

test('Различает отсутствие, недоступность и неопределённость мастера и ссылки', async()=>{
  const node = {
    id:'n',type:'INSTANCE',componentProperties:{Label:{type:'TEXT',value:'Секретный заголовок'}},
    boundVariables:{itemSpacing:alias('spacing'),fills:[alias('color')]},fillStyleId:'hidden',
    resolvedVariableModes:{theme:'night'},componentPropertyReferences:{},
    async getMainComponentAsync(){return {id:'old',name:'Old',type:'COMPONENT',parent:null,remote:false};},
    fills:[{type:'IMAGE',imageHash:'секрет'},{type:'SOLID',boundVariables:{color:alias('color')}}],
    effects:[{type:'SHADER',properties:{src:'секрет'}}],overrides:[{id:'old',overriddenFields:['characters']}],
  };
  const figma = withPage([node]);
  figma.getStyleByIdAsync=async()=>{throw Error('Нет прав');};
  figma.variables={async getVariableByIdAsync(id){
    if (id === 'spacing') return null;
    return {id, name:'Accent',variableCollectionId:'theme',remote:true,
      resolveForConsumer(consumer){assert.equal(consumer,node);return {value:{r:1,g:0,b:0}};}};
  }};
  const result=(await detail(figma,'n')).items[0];
  assert.doesNotMatch(JSON.stringify(result),/секрет/i);
  const refs = Object.fromEntries(result.bindings.map(b=>[b.field,b]));
  assert.equal(refs.itemSpacing.status,'missing');
  assert.equal(refs.fillStyleId.status,'unavailable');
  assert.equal(refs.mainComponent.status,'unknown');
  assert.equal(refs['fills.1.color'].mode,'night');
  assert.equal(refs['fills.1.color'].resolved.r,1);
  assert.equal(refs['fills.1.color'].remote,true);
  assert.equal(refs['fills.0'],undefined);
  node.getMainComponentAsync=async()=>null;
  assert.equal((await detail(figma,'n')).items[0].bindings.find(r=>r.kind==='component').status,'missing');
});

test('Смешанные стили текста читаются по диапазонам без символов и URL',async()=>{
  const node={id:'t',type:'TEXT',name:'private',hasMissingFont:true,get characters(){never();},
    getStyledTextSegments(){return [{start:0,end:2,characters:'private',fontSize:22,fills:[],textStyleId:'s',
      hyperlink:{url:'https://example.com'}}];}};
  const figma=withPage([node]);
  node.fontName=figma.mixed;
  figma.getStyleByIdAsync=async id=>({id,type:'TEXT',name:'Caption',remote:false});
  const data=(await detail(figma,node.id,{includeNames:true})).items[0];
  assert.equal(data.typography.mixed,true);
  assert.equal(data.typography.hasMissingFont,true);
  assert.equal(data.typography.segments[0].fontSize,22);
  assert.equal(data.bindings[0].field,'segments.0.textStyleId');
  assert.doesNotMatch(JSON.stringify(data),/private|example\.com/);
});

test('Детали переменной по ID, псевдонимы по режимам, без строковых значений',async()=>{
  const figma={variables:{async getVariableByIdAsync(id){
    return id==='v'?{id,name:'brand',resolvedType:'STRING',variableCollectionId:'k',
      valuesByMode:{light:alias('dead'),dark:'private'}}:null;
  }}};
  const result=(await detail(figma,'v',{target:'variable'})).items[0];
  assert.equal(result.bindings[0].status,'missing');
  assert.equal(result.bindings[0].mode,'light');
  assert.equal(result.values.dark.redacted,true);
  assert.doesNotMatch(JSON.stringify(result),/private/);
});

test('Проверяет страницу, учитывает отсоединённый мастер, не читает определения варианта',async()=>{
  const set={id:'set',name:'Button',type:'COMPONENT_SET'};
  const variant={id:'variant',type:'COMPONENT',parent:set,get componentPropertyDefinitions(){never();}};
  const detached={id:'f',type:'FRAME',detachedInfo:{type:'local',componentId:'old'}};
  const other={id:'x',type:'FRAME',parent:{id:'else',type:'PAGE'}};
  const figma=withPage([set,variant,detached,other]);
  assert.equal((await detail(figma,'variant')).items[0].parentId,'set');
  assert.deepEqual((await detail(figma,'f')).items[0].detached,detached.detachedInfo);
  await assert.rejects(detail(figma,'x'),/другой странице/);
  await assert.rejects(detail(figma,'missing'),/Не найден/);
});

test('Большие детали восстанавливаются из частей без потери свойств',async()=>{
  const node={id:'c',type:'COMPONENT_SET',name:'Кнопка',componentPropertyDefinitions:{}};
  for(let i=0;i<73;i++) node.componentPropertyDefinitions['Группа «😀» '+i]={type:'BOOLEAN',defaultValue:i%2===0};
  const figma=withPage([node]);
  const parts=[];
  let cursor=0;
  do {
    const response=await detail(figma,node.id,{maxBytes:1024,cursor});
    assert.ok(Buffer.byteLength(JSON.stringify(response))<=1024);
    assert.equal(response.items[0].type,'JSON_PART');
    assert.ok(response.next===null || response.next>cursor);
    parts.push(response.items[0].part);
    cursor=response.next;
  } while (cursor!==null);
  assert.deepEqual(JSON.parse(parts.join('')),JSON.parse(JSON.stringify((await detail(figma,node.id)).items[0])));
});

test('Действия, условные ветви, выражения и переходы проверяют ID без значений и URL',async()=>{
  const action={type:'SET_VARIABLE_MODE',variableCollectionId:'theme',variableModeId:'night'};
  const node={id:'i',type:'FRAME',explicitVariableModes:{theme:'night'},resolvedVariableModes:{theme:'day'},
    reactions:[{action,actions:[
      {type:'SET_VARIABLE',variableId:'dead',variableValue:{type:'STRING',value:'private'}},
      {type:'CONDITIONAL',conditionalBlocks:[{
        condition:{type:'EXPRESSION',value:{expressionArguments:[{type:'VARIABLE_ALIAS',value:alias('flag')}]}},
        actions:[action,{...action,variableModeId:'unknown'},{...action,variableCollectionId:'old'},
          {...action,variableCollectionId:'denied'},{...action,variableModeId:null},
          {type:'SET_VARIABLE',variableId:null},{type:'NODE',destinationId:'gone'},
          {type:'URL',url:'https://example.com/private'}]
      }]}]},{action:{type:'SET_VARIABLE',variableId:'flag',variableValue:{value:alias('flag')}}}]};
  const figma=withPage([node]);
  let reads=0;
  figma.variables={
    async getVariableByIdAsync(id){
      if (id==='dead') return null;
      reads++;
      return {id,variableCollectionId:'theme',resolveForConsumer(){return {value:'private'}}};
    },
    async getVariableCollectionByIdAsync(id){
      if (id==='denied') throw Error('private');
      if (id==='old') return null;
      return {id,modes:[{modeId:'day'},{modeId:'night'}]};
    }
  };
  const result=(await detail(figma,'i')).items[0];
  assert.equal(reads,1);
  assert.doesNotMatch(JSON.stringify(result),/private|example\.com/);
  const links=result.bindings.filter(b=>b.field.startsWith('reactions.'));
  assert.deepEqual(links.map(b=>[b.id,b.status]),[
    ['dead','missing'],['flag','ok'],['theme','ok'],['theme','missing-mode'],['old','missing'],
    ['denied','unavailable'],['theme','missing-mode'],[null,'missing'],['gone','missing'],
    ['flag','ok'],['flag','ok']
  ]);
  assert.equal(links[2].mode,'night');
  assert.equal(result.bindings.find(b=>b.field==='explicitVariableModes').mode,'night');
  assert.equal(result.bindings.find(b=>b.field==='resolvedVariableModes').mode,'day');
  Object.defineProperty(node,'reactions',{get(){throw Error('private')}});
  assert.equal((await detail(figma,'i')).items[0].reactionsUnavailable,true);
});

test('Чтение пакета проверяет корень, сохраняет ошибки по ID и не подменяет мастера в кеше',async()=>{
  const big={id:'big',type:'COMPONENT',componentPropertyDefinitions:{}};
  for (let i=0;i<100;i++) big.componentPropertyDefinitions['Field'+i]={type:'BOOLEAN',defaultValue:true};
  const master={id:'m',type:'COMPONENT',remote:true};
  const instance=(id,component)=>({id,type:'INSTANCE',componentProperties:{},async getMainComponentAsync(){return component}});
  const first=instance('a',master), second=instance('b',null), third=instance('c',{...master,id:'old',removed:true});
  const figma=withPage([first,second,third,big]);
  const input={kind:'details',pageId:'p',ids:['a','b','c','big','absent'],maxBytes:1024};
  const all=[];
  let cursor=0;
  do {
    const response=await read(figma,{...input,cursor});
    assert.ok(Buffer.byteLength(JSON.stringify(response))<=input.maxBytes);
    assert.equal(response.cursor,cursor);
    all.push(...response.items);
    cursor=response.next;
  } while (cursor!==null);
  assert.deepEqual(all.map(row=>row.id),input.ids);
  assert.deepEqual(all.slice(0,3).map(item=>item.bindings[0].status),['ok','missing','missing']);
  assert.equal(all[3].type,'DETAIL_REQUIRED');
  assert.equal(all[4].type,'UNAVAILABLE');
  const scoped=await read(figma,{...input,rootId:'a',ids:['b']});
  assert.equal(scoped.items[0].type,'UNAVAILABLE');
  await assert.rejects(read(figma,{...input,ids:['a','a']}));
  await assert.rejects(read(figma,{...input,ids:[]}));
});

test('Одинаковый кегль с разными токенами остаётся двумя диапазонами',async()=>{
  const node={id:'n',type:'TEXT',fontSize:16,boundVariables:{fontSize:[alias('a'),alias('b')]},
    getStyledTextSegments(){return ['a','b'].map((id,start)=>({start,end:start+1,fontSize:16,fills:[],
      characters:'private',boundVariables:{fontSize:alias(id)}}))}};
  const figma=withPage([node]);
  figma.variables={
    async getVariableByIdAsync(id){return {id,variableCollectionId:'k',resolveForConsumer:()=>({value:16})}},
    async getVariableCollectionByIdAsync(id){return {id,defaultModeId:'light',modes:[{modeId:'light'}]}}
  };
  const result=(await detail(figma,'n')).items[0];
  assert.deepEqual(result.bindings.map(b=>[b.field,b.id,b.mode]),[
    ['segments.0.fontSize','a','light'],['segments.1.fontSize','b','light']
  ]);
  assert.doesNotMatch(JSON.stringify(result),/private/);
});

test('1000 слоёв читаются пакетами с ограничением 12 000 байт без повторного обхода для деталей',async t=>{
  const nodes=Array.from({length:1000},(_,i)=>({id:'1:'+i,type:'RECTANGLE'}));
  const figma=withPage(nodes);
  let walks=0;
  figma.root.children[0].findAll=()=>{walks++;return nodes};
  const results=[];
  for (const kind of ['nodes','details']) {
    const ids=nodes.map(n=>n.id);
    let cursor=0;
    const rows=[];
    let count=0,largest=0;
    do {
      const response=await read(figma,{kind,pageId:'p',ids,cursor});
      largest=Math.max(largest,Buffer.byteLength(JSON.stringify(response)));
      assert.ok(largest<=12000);
      assert.equal(response.cursor,cursor);
      assert.ok(response.next===null || response.next>cursor);
      cursor=response.next;
      rows.push(...response.items);
      count++;
    } while (cursor!==null);
    assert.deepEqual(rows.map(row=>row.id),ids);
    assert.ok(rows.every(row=>row.type==='RECTANGLE'));
    if (kind==='details') assert.ok(rows.every(row=>Array.isArray(row.bindings)));
    results.push({kind,count,largest});
  }
  assert.equal(walks,results[0].count);
  assert.ok(walks<17 && results[1].count<50);
  t.diagnostic(JSON.stringify(results));
});

test('Входящие ссылки из обычного текста учитываются даже без смешанных стилей, URL остаются в Figma',async()=>{
  const target={id:'dest',type:'FRAME'};
  const text={id:'text',type:'TEXT',hyperlink:{type:'NODE',value:target.id},
    getStyledTextSegments(keys){
      assert.deepEqual(keys,['hyperlink']);
      return [{start:0,end:5,characters:'private',hyperlink:this.hyperlink},
        {start:5,end:8,hyperlink:{type:'NODE',value:'gone'}},
        {start:8,end:10,hyperlink:{type:'URL',value:'https://example.com/private'}}];
    }};
  const figma=withPage([text,target]);
  assert.equal((await read(figma,{kind:'nodes',pageId:'p'})).items[0].linked,true);
  const report=(await detail(figma,text.id)).items[0];
  assert.deepEqual(report.bindings.map(b=>[b.field,b.id,b.status]),[
    ['segments.0.5.hyperlink','dest','ok'],['segments.5.8.hyperlink','gone','missing']
  ]);
  assert.doesNotMatch(JSON.stringify(report),/private|example\.com/);
  text.getStyledTextSegments=()=>{throw Error('no access')};
  assert.equal((await detail(figma,text.id)).items[0].reactionsUnavailable,true);
});
