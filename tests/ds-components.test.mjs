import { test } from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';

const AsyncFunction = Object.getPrototypeOf(async function () {}).constructor;
const tool = new AsyncFunction('figma', 'input',
  readFileSync(new URL('../scripts/components.js', import.meta.url),'utf8'));

function setup(count=1) {
  let seq=0;
  const fonts = [];
  const page={id:'p',type:'PAGE',children:[],findAllWithCriteria({types}){return this.children.filter(c=>types.includes(c.type));}};
  const glyph={type:'COMPONENT',id:'glyph',parent:page,name:'Glyph'};
  const make=(parent,data)=>{
    const node={id:String(++seq),name:'Layer',visible:true,parent,x:0,y:0,width:46,height:46,...data,
      remove(){if(this.parent) this.parent.children=this.parent.children.filter(n=>n!==this);this.removed=true;}};
    parent.children.push(node);
    return node;
  };
  function copy(original, parent) {
    const fields=Object.fromEntries(Object.entries(original).filter(([key])=> !['id','children','parent'].includes(key)));
    const result = make(parent,fields);
    if (original.children) {
      result.children=[];
      for (const child of original.children) copy(child,result);
    }
    return result;
  }
  function owner(node) {
    node.componentPropertyDefinitions={};
    node.addComponentProperty=function(name,type,defaultValue) {
      const key=name+'#'+this.id;
      this.componentPropertyDefinitions[key]={type,defaultValue};
      return key;
    };
    return node;
  }
  const figma={
    mixed:Symbol('mixed'),
    async getNodeByIdAsync(id) {return id===page.id?page:page.children.find(n=>n.id===id);},
    async setCurrentPageAsync(p) {assert.equal(p,page);},
    async loadFontAsync(f) {fonts.push(f);},
    createComponentFromNode(n){assert.equal(n.type,'FRAME');n.type='COMPONENT';return owner(n);},
    combineAsVariants(variants,p) {
      const set=owner(make(p,{type:'COMPONENT_SET',children:[],resizeWithoutConstraints(w,h){this.width=w;this.height=h;}}));
      for(const node of variants) {
        p.children=p.children.filter(n=>n!==node);
        node.parent=set;
        node.x=node.y=0;
        set.children.push(node);
        Object.defineProperty(node,'componentPropertyDefinitions',{get(){throw Error('variant');}});
      }
      return set;
    },
  };
  const variants=[];
  for(let i=0;i<count;i++){
    const frame=make(page,{type:'FRAME',children:[],x:200*i,width:126+i*8,layoutMode:'HORIZONTAL',
      clone(){assert.ok(fonts.length);return copy(this,page);}});
    const label=make(frame,{type:'TEXT',characters:'Личная метка',fontName:{family:'Example',style:'Regular'},
      getStyledTextSegments(){return [{fontName:this.fontName}];}});
    const wrap=make(frame,{type:'FRAME',children:[]});
    const instance=make(wrap,{type:'INSTANCE',children:[],async getMainComponentAsync(){return glyph;}});
    variants.push({sourceId:frame.id,name:'Size='+i,properties:[
      {nodeId:label.id,name:'Label',type:'TEXT'},
      {nodeId:instance.id,name:'Show Icon',type:'BOOLEAN'},
      {nodeId:instance.id,name:'Icon',type:'INSTANCE_SWAP'},
    ]});
  }
  const input={pageId:page.id,name:'Action',variants};
  const run = (extra={})=>tool(figma,{...input,...extra});
  const apply = async (extra={})=>run({apply:true,checkpoint:'before',stamp:(await run()).stamp,...extra});
  return {run,apply,input,page,figma,fonts};
}

test('Проба без записи, независимый мастер, свойства вложенных элементов и повтор по ID',async()=>{
  const {run,apply,page,fonts}=setup();
  const dry=await run();
  assert.equal(dry.ok,true);
  assert.equal(dry.ready,true);
  assert.equal(page.children.length,1);
  const result=await apply();
  assert.equal(result.ok,true,JSON.stringify(result));
  const [source,master]=page.children;
  assert.equal(source.type,'FRAME');
  assert.equal(master.type,'COMPONENT');
  assert.equal(master.id,result.ownerId);
  assert.equal(master.x>source.x+source.width,true);
  assert.equal(result.createdNodeIds.length,4);
  assert.equal(fonts.length,3);
  assert.equal(master.children[0].componentPropertyReferences.characters,'Label#'+master.id);
  assert.equal(source.children[0].componentPropertyReferences,undefined);
  const refs=master.children[1].children[0].componentPropertyReferences;
  assert.equal(refs.mainComponent,'Icon#'+master.id);
  assert.equal(refs.visible,'Show Icon#'+master.id);
  assert.doesNotMatch(JSON.stringify(result),/Личная/);
  assert.equal((await run()).errors[0].code,'name-conflict');
  assert.equal((await run({existingId:master.id})).unchanged,true);
  assert.equal((await run({existingId:source.id})).errors[0].code,'existing-mismatch');
  assert.equal(page.children.length,2);
});

test('У вариантов общие свойства, свободное место и проверка размеров по исходникам',async()=>{
  const {apply,run,page}=setup(3);
  const result=await apply();
  assert.equal(result.ok,true,JSON.stringify(result));
  const owner=page.children.at(-1);
  assert.equal(owner.type,'COMPONENT_SET');
  assert.equal(owner.children.length,3);
  assert.equal(Object.keys(owner.componentPropertyDefinitions).length,3);
  assert.equal(new Set(owner.children.map(n=>n.x+','+n.y)).size,3);
  assert.equal(owner.children.every(n=>n.x+n.width<=owner.width && n.y+n.height<=owner.height),true);
  assert.equal(owner.children[1].children[0].componentPropertyReferences.characters,'Label#'+owner.id);
  assert.equal((await run({existingId:owner.id})).unchanged,true);
  assert.deepEqual(result.variants.map(v=>v.componentId),owner.children.map(n=>n.id));
});

test('Нет записи без контрольной версии и актуальной пробы',async()=>{
  const {apply,page,run}=setup();
  const dry=await run();
  assert.equal((await apply({checkpoint:''})).errors[0].code,'checkpoint');
  page.children[0].children[0].characters='изменено';
  assert.equal((await apply({stamp:dry.stamp})).errors[0].code,'stale-plan');
  assert.equal(page.children.length,1);
});

test('Неподходящая иерархия, недоступный шрифт и мастер блокируют создание до клонирования',async()=>{
  const {apply,input,page}=setup();
  const frame=page.children[0];
  frame.children[0].hasMissingFont=true;
  assert.equal((await apply()).errors[0].code,'missing-font');
  frame.children[0].hasMissingFont=false;
  const instance=frame.children[1].children[0];
  instance.getMainComponentAsync=async()=>null;
  assert.equal((await apply()).errors[0].code,'missing-master');
  instance.getMainComponentAsync=async()=>({id:'glyph',type:'COMPONENT',parent:page});
  input.variants[0].properties[0].nodeId='wrong';
  assert.equal((await apply()).errors[0].code,'property-target');
  frame.parent={type:'INSTANCE',parent:page};
  assert.equal((await apply()).errors[0].code,'locked-or-nested');
  assert.equal(page.children.length,1);
});

test('Конфликт осей и разных значений общих свойств не меняет макет',async()=>{
  const {input,apply,page}=setup(2);
  input.variants[1].name='Size=0';
  assert.equal((await apply()).errors[0].code,'variant-conflict');
  input.variants[1].name='Size=1';
  page.children[1].children[0].characters='Разное';
  assert.equal((await apply()).errors[0].code,'different-defaults');
  assert.equal(page.children.length,2);
});

test('Сбой API и изменение геометрии убирают только новые копии',async()=>{
  const {apply,page,figma}=setup();
  const original=page.children[0];
  const make=figma.createComponentFromNode;
  figma.createComponentFromNode=node=>{node.width++;return make(node);};
  const response=await apply();
  assert.equal(response.errors[0].code,'copy-differs');
  assert.equal(response.rolledBack,true);
  assert.deepEqual(page.children,[original]);
  figma.createComponentFromNode=()=>{throw Error('Ошибка с частным текстом');};
  const failed=await apply();
  assert.equal(failed.errors[0].code,'unavailable');
  assert.doesNotMatch(JSON.stringify(failed),/частным/);
  assert.deepEqual(page.children,[original]);
});

test('Изменённый вручную мастер сохраняется, повтор не сообщает unchanged', async()=>{
  for (const [change,expected] of [
    [m=>m.width=190,'copy-differs'],
    [m=>m.children[0].characters='Другое','copy-differs'],
    [m=>m.children[0].textStyleId='S:1','copy-differs'],
    [m=>m.layoutSizingHorizontal='HUG','copy-differs'],
    [m=>m.explicitVariableModes={ theme:'light' },'copy-differs'],
    [m=>m.componentPropertyDefinitions['Label#'+m.id].defaultValue='Другое','property-default'],
    [m=>m.description='Другое','owner-mismatch'],
    [m=>m.children[1].children[0].getMainComponentAsync=async()=>({id:'other',type:'COMPONENT',remote:true}),'copy-differs']
  ]) {
    const {run,apply,page}=setup()
    const {ownerId}=await apply()
    change(page.children[1])
    const result=await run({existingId:ownerId})
    assert.equal(result.unchanged,false)
    assert.equal(result.errors[0].code,expected)
    assert.equal(page.children.length,2)
    assert.deepEqual(result.createdNodeIds,[])
    assert.doesNotMatch(JSON.stringify(result),/Другое/)
  }
})
test('Переход в Hug между пробой и созданием требует новой пробы',async()=>{
  const {run,page}=setup()
  const dry=await run()
  page.children[0].layoutSizingHorizontal='HUG'
  const result=await run({apply:true,stamp:dry.stamp,checkpoint:'v'})
  assert.equal(result.errors[0].code,'stale-plan')
  assert.equal(page.children.length,1)
})
test('До создания нужно проверить имя на остальных страницах, включая скрытые мастера',async()=>{
  const {figma,page,run}=setup()
  const other={id:'other',type:'PAGE',children:[],findAllWithCriteria:page.findAllWithCriteria}
  figma.root={children:[other,page]}
  figma.setCurrentPageAsync=async()=>{}
  figma.getNodeByIdAsync=async id=>[page,other,...page.children].find(n=>n.id===id)
  const read=async()=> (await run({pageId:other.id,catalogOnly:true})).catalog
  assert.equal((await run()).errors[0].code,'catalog-incomplete')
  const proof=await read()
  assert.equal((await run({catalog:[proof]})).ready,true)
  assert.equal((await run({name:'Other',catalog:[proof]})).errors[0].code,'catalog-incomplete')
  other.children.push({id:'duplicate',type:'COMPONENT',name:' action ',visible:false,parent:other})
  const conflict=await read()
  assert.deepEqual(conflict.matches,['duplicate'])
  assert.equal((await run({catalog:[conflict]})).errors[0].code,'name-conflict')
  assert.equal(page.children.length,1)
})
test('Сетка и размеры треков входят в пробу и повторную сверку мастера',async()=>{
  for(const change of [
    frame=>frame.gridColumnGap=32,
    frame=>frame.gridRowSizes=[{type:'FIXED',value:32}],
    frame=>frame.gridAutoTracks='ROWS',
    frame=>frame.children[0].gridColumnSpan=2
  ]){
    const {page,run,apply}=setup()
    const source=page.children[0]
    Object.assign(source,{layoutMode:'GRID',gridColumnGap:8,gridAutoTracks:'NONE',
      gridRowSizes:[Object.create({type:'FIXED',value:24})]})
    source.children[0].gridColumnSpan=1
    const plan=await run()
    change(source)
    const stale=await run({apply:true,stamp:plan.stamp,checkpoint:'v'})
    assert.equal(stale.errors[0].code,'stale-plan')
    assert.equal(page.children.length,1)
    const {ownerId}=await apply()
    page.children[1].gridColumnSizes=[{type:'FLEX',value:2}]
    assert.equal((await run({existingId:ownerId})).errors[0].code,'copy-differs')
  }
})
test('Ручные правки сегмента, переноса и интервала списка требуют сверки',async()=>{
  for(const change of [
    label=>label.listSpacing=12,
    label=>label.textWrapStyle='BALANCE',
    label=>label.getStyledTextSegments=keys=>[{fontName:label.fontName,...(keys.includes('openTypeFeatures')
      ? {openTypeFeatures:{LIGA:false}} : {})}]
  ]){
    const {page,run,apply}=setup()
    const {ownerId}=await apply()
    change(page.children[1].children[0])
    const result=await run({existingId:ownerId})
    assert.equal(result.errors[0].code,'copy-differs')
    assert.equal(result.unchanged,false)
  }
})
test('Лишние привязки, предпочтительные замены и новые свойства мастера образуют конфликт',async()=>{
  for(const [change,code] of [
    [m=>m.children[1].componentPropertyReferences={visible:'Show Icon#'+m.id},'copy-differs'],
    [m=>m.children[0].componentPropertyReferences.visible='Show Icon#'+m.id,'copy-differs'],
    [m=>m.componentPropertyDefinitions['Icon#'+m.id].preferredValues=[{type:'COMPONENT',key:'other'}],'property-preferences'],
    [m=>m.componentPropertyDefinitions['Extra#'+m.id]={type:'BOOLEAN',defaultValue:true},'property-count']
  ]){
    const {page,run,apply}=setup()
    const {ownerId}=await apply()
    const master=page.children[1]
    change(master)
    const result=await run({existingId:ownerId})
    assert.equal(result.errors[0].code,code)
    assert.equal(result.unchanged,false)
    assert.deepEqual(result.mutatedNodeIds,[])
  }
})
