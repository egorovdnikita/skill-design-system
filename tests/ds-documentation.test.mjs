import test from 'node:test'
import assert from 'node:assert/strict'
import { readFileSync } from 'node:fs'

const AsyncFunction = Object.getPrototypeOf(async function () {}).constructor
const source = readFileSync(new URL('../scripts/documentation.js', import.meta.url), 'utf8')
const execute = new AsyncFunction('figma', 'input', source)
function fixture() {
  const page = { id: '1:1', name: 'Документация', type: 'PAGE', children: [] }
  const nodes = new Map([[page.id, page]])
  const loaded = new Set()
  let seq = 1
  function add(type, props) {
    const n = {
      type, id: '1:' + ++seq, parent: page, x: 0, y: 0, width: 100, height: 100,
      resize(w, h) { this.width = w; this.height = h },
      ...props
    }
    if (type === 'TEXT') {
      let content = ''
      n.getStyledTextSegments = () => [{start:0, end:content.length, characters:content}]
      Object.defineProperty(n, 'characters', {
        get() { return content },
        set(text) {
          assert.ok(loaded.has(this.fontName.style))
          content = text
        }
      })
    }
    nodes.set(n.id, n)
    page.children.push(n)
    return n
  }
  const collection = { name: '❖ Theme', id: 'C:1', variableIds: ['V:1', 'V:2', 'V:3'],
    modes: [{ name: 'Day' }, { name: 'Night' }] }
  const vars = ['COLOR', 'STRING', 'FLOAT'].map((resolvedType, i) => ({
    id: collection.variableIds[i], variableCollectionId: collection.id, resolvedType,
    name: 'product/private-' + i, scopes: [['SHAPE_FILL'], [], ['GAP']][i],
    get valuesByMode() { throw Error('строки пользователя недоступны') }
  }))
  const api = {
    async getNodeByIdAsync(id) { return nodes.get(id) },
    async setCurrentPageAsync(target) { assert.equal(target, page); this.currentPage = target },
    async loadFontAsync(f) { loaded.add(f.style) },
    async listAvailableFontsAsync() {
      return ['Regular', 'Semi Bold'].map(style => ({ fontName: { family: 'Inter', style } }))
    },
    variables: {
      async getVariableCollectionByIdAsync(key) { return key === collection.id ? collection : null },
      async getVariableByIdAsync(key) { return vars.find(v => v.id === key) },
      setBoundVariableForPaint(paint, field, v) {
        return { ...paint, boundVariables: { [field]: { type: 'VARIABLE_ALIAS', id: v.id } } }
      }
    },
    createAutoLayout(layoutMode) {
      return add('FRAME', { layoutMode, children: [], appendChild(n) {
        n.parent.children = n.parent.children.filter(c => c !== n)
        n.parent = this
        this.children.push(n)
      } })
    },
    createText() { return add('TEXT', {}) },
    createRectangle() { return add('RECTANGLE', {}) }
  }
  const args = { pageId: page.id, collectionId: collection.id, variableIds: ['V:2', 'V:1'] }
  const run = data => execute(api, { ...args, ...data })
  async function apply(data = {}) {
    const preview = await run(data)
    assert.equal(preview.ok, true, JSON.stringify(preview.errors))
    const result = await run({ ...data, apply: true, stamp: preview.stamp, checkpoint: 'version' })
    assert.equal(result.ok, true, JSON.stringify(result.errors))
    return result
  }
  return { page, nodes, vars, collection, api, args, run, apply, add }
}

test('Превью только читает структуру. При создании запрещены утечка значений и публикация имён', async () => {
  const f = fixture()
  const sibling = f.add('WIDGET', { name: 'Не трогать', x: 90, width: 700 })
  const plan = await f.run()
  assert.equal(plan.action, 'create')
  assert.deepEqual(plan.createdNodeIds, [])
  assert.equal(f.nodes.size, 2)
  assert.equal((await f.run({ apply: true, stamp: plan.stamp })).errors[0].code, 'checkpoint')
  assert.equal(f.nodes.size, 2)
  const result = await f.apply()
  assert.equal(result.rows, 2)
  assert.equal(result.modes, 2)
  assert.ok(result.guard)
  assert.equal(result.createdNodeIds.length, f.nodes.size - 2)
  assert.deepEqual(result.mutatedNodeIds, [])
  assert.doesNotMatch(JSON.stringify([plan, result]), /private-|Day|Theme|Не трогать/)
  assert.equal(f.page.children[0], sibling)
  const root = f.nodes.get(result.frameId)
  assert.ok(root.x >= sibling.x + sibling.width + 96)
  assert.equal(root.layoutMode, 'VERTICAL')
  assert.equal(root.children[2].children[1].characters, 'product/private-0')
  assert.equal(root.children[2].children[0].fills[0].boundVariables.color.id, 'V:1')
  assert.equal(root.children[3].children[3].characters, 'Внутренняя переменная')
  const second = await f.run({ frameId: result.frameId, rowMap: result.rowMap, stamp: result.guard })
  assert.equal(second.action, 'unchanged')
  assert.deepEqual(second.createdNodeIds, [])
  assert.deepEqual(second.mutatedNodeIds, [])
  assert.equal(f.page.children.length, 2)
})

test('Обновляет только изменённые поля по ID и отпечатку, умеет дополнять таблицу', async () => {
  const f = fixture()
  const card = await f.apply()
  const root = f.nodes.get(card.frameId)
  const first = root.children[2].children[1]
  f.vars[0].name = 'surface/accent'
  assert.equal((await f.run()).errors[0].code, 'frame-id-required')
  assert.equal((await f.run({ frameId: root.id })).errors[0].code, 'row-map-required')
  const update = await f.apply({ frameId: root.id, rowMap: card.rowMap, stamp: card.guard })
  assert.equal(update.action, 'update')
  assert.deepEqual(update.createdNodeIds, [])
  assert.deepEqual(update.mutatedNodeIds, [first.id])
  assert.equal(first.characters, 'surface/accent')
  const all = f.collection.variableIds
  const expand = await f.apply({ frameId: root.id, rowMap: update.rowMap, stamp: update.guard, variableIds: all })
  assert.equal(expand.frameId, card.frameId)
  assert.equal(expand.createdNodeIds.length, 5)
  assert.equal(root.children.length, 5)
  assert.equal((await f.run({ frameId: root.id, rowMap: expand.rowMap, stamp: expand.guard })).errors[0].code, 'row-removal')
  assert.equal((await f.run({ variableIds: all, frameId: root.id, rowMap: expand.rowMap, stamp: expand.guard })).action, 'unchanged')
})

test('Не перезаписывает ручные правки до или после превью', async () => {
  const f = fixture()
  const card = await f.apply()
  const root = f.nodes.get(card.frameId)
  const cell = root.children[2].children[1]
  f.vars[0].name = 'accent'
  const next = await f.run({ frameId: root.id, rowMap: card.rowMap, stamp: card.guard })
  cell.characters = 'личная правка'
  const wrong = await f.run({ frameId: root.id, rowMap: card.rowMap, stamp: card.guard })
  assert.equal(wrong.errors[0].code, 'manual-changes')
  const stale = await f.run({ frameId: root.id, rowMap: card.rowMap, stamp: next.stamp, apply: true, checkpoint: 'version' })
  assert.equal(stale.errors[0].code, 'stale-plan')
  assert.equal(stale.stamp, null)
  assert.equal(stale.guard, null)
  assert.equal(stale.mutatedNodeIds.length, 0)
  assert.equal(cell.characters, 'личная правка')
  assert.doesNotMatch(JSON.stringify([wrong, stale]), /личная правка/)
})

test('Область, состав коллекции и чужие объекты проверяются до записи', async () => {
  const f = fixture()
  for (const data of [
    { variableIds: [] }, { variableIds: ['V:1', 'V:1'] }, { variableIds: ['V:4'] }, { pageId: 'missing' },
    { variableIds: Array.from({ length: 25 }, (_, i) => 'V:' + i) }, { frameId: 'lost' }
  ]) assert.equal((await f.run(data)).ok, false)
  const foreign = f.add('WIDGET', { name: f.collection.name })
  const result = await f.run()
  assert.equal(result.errors[0].code, 'foreign-frame')
  assert.equal(f.nodes.size, 2)
  assert.equal(foreign.name, f.collection.name)
})

test('Сбой загрузки шрифта не оставляет заготовок и не раскрывает сторонний текст', async () => {
  const f = fixture()
  const { stamp } = await f.run()
  f.api.loadFontAsync = async () => { throw Error('конфиденциальная подробность') }
  const result = await f.run({ apply: true, stamp, checkpoint: 'version' })
  assert.equal(result.ok, false)
  assert.equal(f.nodes.size, 1)
  assert.doesNotMatch(JSON.stringify(result), /конфиденциальная/)
})

test('Порядок коллекции меняется, но ID строки остаётся у того же токена даже после переименования', async () => {
  const f = fixture()
  const { frameId, guard: stamp, rowMap } = await f.apply()
  const oldRow = f.nodes.get(rowMap[0].rowId)
  f.collection.variableIds.reverse()
  const same = await f.run({ frameId, stamp, rowMap })
  assert.equal(same.action, 'unchanged')
  assert.deepEqual(same.rowMap, rowMap)
  f.vars[0].name = 'surface/contrast'
  const next = await f.apply({ frameId, stamp, rowMap, variableIds: f.collection.variableIds })
  assert.deepEqual(next.rowMap.slice(0, 2), rowMap)
  assert.equal(next.rowMap[2].variableId, 'V:3')
  assert.equal(oldRow.children[1].characters, 'surface/contrast')
  assert.equal(oldRow.children[0].fills[0].boundVariables.color.id, rowMap[0].variableId)
})

test('Подмена переменной, неизвестная карта и повреждённая связь блокируют запись', async () => {
  const f = fixture()
  const { frameId, guard: stamp, rowMap } = await f.apply()
  const data = { frameId, stamp, rowMap }
  const changed = rowMap.map((pair, i) => ({ ...pair, variableId: rowMap[1-i].variableId }))
  for (const [patch, code] of [
    [{ variableIds: ['V:1', 'V:3'] }, 'row-removal'],
    [{ rowMap: undefined }, 'row-map-required'],
    [{ rowMap: [...rowMap].reverse() }, 'row-map'],
    [{ rowMap: changed }, 'manual-changes'],
    [{ rowMap: [rowMap[0], rowMap[0]] }, 'row-map']
  ]) {
    const result = await f.run({ ...data, ...patch })
    assert.equal(result.ok, false)
    assert.equal(result.errors[0].code, code)
    assert.deepEqual(result.mutatedNodeIds, [])
  }
})
test('Отступы абзацев и изменения отдельных диапазонов защищены отпечатком таблицы',async()=>{
  for(const change of [
    cell=>cell.paragraphIndent=37,
    cell=>cell.listSpacing=12,
    cell=>cell.textWrapStyle='BALANCE',
    cell=>{
      const previous=cell.getStyledTextSegments
      cell.getStyledTextSegments=keys=>previous().map(run=>keys.includes('openTypeFeatures')
        ? {...run,openTypeFeatures:{LIGA:false}} : run)
    }
  ]){
    const f=fixture()
    const {frameId,rowMap,guard:stamp}=await f.apply()
    const cell=f.nodes.get(rowMap[0].rowId).children[1]
    change(cell)
    f.vars[0].name='updated'
    const result=await f.run({frameId,rowMap,stamp})
    assert.equal(result.errors[0].code,'manual-changes')
    assert.deepEqual(result.mutatedNodeIds,[])
  }
})
test('При изменении данных во время загрузки шрифта прежняя версия таблицы сохранена',async()=>{
  const f=fixture()
  const {frameId,rowMap,guard:stamp}=await f.apply()
  const original=f.nodes.get(rowMap[0].rowId).children[1].characters
  f.vars[0].name='first-name'
  const preview=await f.run({frameId,rowMap,stamp})
  const load=f.api.loadFontAsync
  f.api.loadFontAsync=async font=>{await load(font);f.vars[0].name='another-name'}
  const result=await f.run({frameId,rowMap,stamp:preview.stamp,apply:true,checkpoint:'v'})
  assert.equal(result.errors[0].code,'stale-plan')
  assert.deepEqual(result.mutatedNodeIds,[])
  assert.equal(f.nodes.get(rowMap[0].rowId).children[1].characters,original)
})
