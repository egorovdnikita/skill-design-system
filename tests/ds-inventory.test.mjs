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
