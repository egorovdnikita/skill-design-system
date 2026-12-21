import test from 'node:test'
import assert from 'node:assert/strict'
import { readFileSync } from 'node:fs'

const AsyncFunction = Object.getPrototypeOf(async function () {}).constructor
const run = new AsyncFunction('figma', 'input', readFileSync(
  new URL('../scripts/verification.js', import.meta.url), 'utf8'))

function scene() {
  const page = { type: 'PAGE', id: '1:1', flowStartingPoints: [] }
  const png = [137, 80, 78, 71, 1, 2, 3]
  const root = { type: 'FRAME', id: '1:2', parent: page, x: 10, y: 0, width: 360, height: 800, name: 'Дом',
    visible: true, layoutSizingVertical: 'HUG', layoutSizingHorizontal: 'FILL',
    async exportAsync(opts) { assert.equal(opts.format, 'PNG'); return Uint8Array.from(png) } }
  const text = { type: 'TEXT', id: '1:3', parent: root, x: 4, y: 4, name: 'Текст', characters: 'Не выводить',
    textStyleId: 'S:7', visible: true, getStyledTextSegments() { return [{ textStyleId: this.textStyleId }] } }
  root.children = [text]
  const nodes = [page, root, text]
  const figma = {
    mixed: Symbol(), async setCurrentPageAsync(target) { assert.equal(target, page) },
    async getNodeByIdAsync(id) { return nodes.find(n => n.id === id) },
    async getStyleByIdAsync(id) { return id === 'S:7' ? { id } : null },
    variables: { async getVariableByIdAsync(id) {
      return id === 'v' ? { id, resolveForConsumer: () => ({ value: 0 }) } : null
    }, async getVariableCollectionByIdAsync(id) {
      if (id === 'c') return { id, modes: [{ modeId: 'light' }] }
      if (id === 'brand') return { id, modes: [{ modeId: 'other' }] }
      return null
    } }
  }
  const verify = (before, rootIds = [root.id]) => run(figma, { rootIds, before, pageId: page.id })
  return { verify, root, text, page, png, figma, nodes }
}

test('Снимок не возвращает текст, Raster, названия или URL. Повторный запуск совпадает', async () => {
  const { verify, root, text } = scene()
  text.reactions = [{ action: { type: 'URL', url: 'https://example.com/hidden' } }]
  const baseline = await verify()
  assert.equal(baseline.complete, true)
  assert.equal(baseline.ok, true)
  assert.equal(baseline.roots[0].count, 2)
  for (const value of [text.characters, root.name, 'https://example.com', '137,80,78']) {
    assert(!JSON.stringify(baseline).includes(value))
  }
  assert.deepEqual(await verify(baseline), baseline)
})
test('Привязка и замена фрейма экземпляром отделены от визуальных отличий', async () => {
  const { verify, root, text } = scene()
  const baseline = await verify()
  root.type = 'INSTANCE'
  root.getMainComponentAsync = async () => ({ id: '1:9', remote: true })
  text.id = 'I1:2;1:3'
  root.boundVariables = { paddingLeft: { type: 'VARIABLE_ALIAS', id: 'v' } }
  const result = await verify(baseline)
  assert.equal(result.ok, false)
  assert.deepEqual(result.changes, [])
  assert.deepEqual(result.structureChanged, [root.id])
  assert.deepEqual(result.linksChanged, [root.id])
})
test('Скрытый вариант при том же PNG сохраняет цвет, эффекты и переходы после привязки', async () => {
  const { root, verify } = scene()
  const blue = { type: 'SOLID', color: { r: 0, g: 0.4, b: 1 } }
  const hidden = { id: '1:4', parent: root, type: 'FRAME', visible: false, fills: [blue],
    reactions: [{ action: { type: 'NODE', destinationId: root.id } }], effects: [{ type: 'LAYER_BLUR', radius: 4 }] }
  root.children.push(hidden)
  const baseline = await verify()
  hidden.fills = [{ ...blue, boundVariables: { color: { type: 'VARIABLE_ALIAS', id: 'v' } } }]
  const linked = await verify(baseline)
  assert.equal(linked.ok, false)
  assert.deepEqual(linked.linksChanged, [root.id])
  hidden.fills[0].color = { r: 1, g: 0, b: 0 }
  const changed = await verify(linked)
  assert.equal(changed.ok, false)
  assert.deepEqual(changed.changes, [{ id: root.id, fields: ['appearance'] }])
  hidden.fills[0].color = blue.color
  hidden.effects[0].radius = 6
  hidden.reactions = []
  assert.deepEqual((await verify(linked)).changes[0].fields, ['appearance', 'prototype'])
})
test('При смене привязки границы сегментов могут исчезнуть, изменение типографики остаётся заметным', async () => {
  const { text, verify } = scene()
  text.visible = false
  const paint = { type: 'SOLID', color: { r: 0, g: 0, b: 0 } }
  const run = { start: 0, end: text.characters.length, fontSize: 14, fills: [paint] }
  let segments = [{ ...run, end: 2 }, { ...run, start: 2,
    fills: [{ ...paint, boundVariables: { color: { type: 'VARIABLE_ALIAS', id: 'v' } } }] }]
  text.getStyledTextSegments = () => segments
  const baseline = await verify()
  segments = [run]
  const merged = await verify(baseline)
  assert.equal(merged.ok, false)
  assert.deepEqual(merged.linksChanged, [text.parent.id])
  segments = [{ ...run, fontSize: 18 }]
  assert.deepEqual((await verify(merged)).changes[0].fields, ['appearance'])
})
test('Видны изменения размеров, деления на Hug/Fill, текста, видимости, перехода и PNG', async () => {
  const { verify, root, text, png } = scene()
  const baseline = await verify()
  root.width++
  root.layoutSizingHorizontal = 'HUG'
  text.characters += '!'
  text.visible = false
  text.reactions = [{ action: { type: 'NODE', destinationId: root.id } }]
  png.push(4)
  const result = await verify(baseline)
  assert.equal(result.complete, true)
  assert.equal(result.ok, false)
  assert.deepEqual(result.changes[0].fields, ['geometry', 'sizing', 'text', 'visibility', 'prototype', 'png'])
})
test('Ошибки экспорта, недоступная страница или замена корня не выдают ложный успех', async () => {
  const { verify, root } = scene()
  const baseline = await verify()
  assert.equal((await verify({ ...baseline, version: 1 })).errors[0].code, 'different-baseline')
  root.exportAsync = async () => { throw new Error('hidden') }
  const result = await verify(baseline)
  assert.equal(result.complete, false)
  assert.equal(result.ok, false)
  assert.equal(result.unverified[0].reason, 'png-unavailable')
  assert(!JSON.stringify(result).includes('hidden'))
  root.exportAsync = async () => Uint8Array.of(1)
  assert.equal((await verify(result)).unverified[0].reason, 'incomplete-baseline')
  assert.equal((await verify(baseline, ['1:3'])).errors[0].code, 'different-baseline')
  root.parent = { type: 'PAGE', id: '5:1' }
  assert.equal((await verify()).unverified[0].reason, 'missing-or-wrong-page')
  assert.equal((await verify(undefined, ['2:1000'])).complete, false)
})
test('Потерянный стиль, мастер, переменная и переход учитываются отдельно от недоступности проверки', async () => {
  const { verify, root, text } = scene()
  root.type = 'INSTANCE'
  root.getMainComponentAsync = async () => null
  text.textStyleId = 'removed'
  text.reactions = [{ action: { type: 'NODE', destinationId: '1:88' } }]
  text.fills = [{ boundVariables: { color: { type: 'VARIABLE_ALIAS', id: 'gone' } } }]
  const result = await verify()
  assert.equal(result.complete, true)
  assert.equal(result.ok, false)
  assert.equal(result.roots[0].broken, 4)
  assert.equal(result.errors[0].code, 'unresolved-links')
})
test('Сверка не теряет неизвестные ссылки и пропуски невидимых веток', async () => {
  const { verify, root, figma } = scene()
  figma.skipInvisibleInstanceChildren = true
  root.type = 'INSTANCE'
  root.getMainComponentAsync = async () => ({ id: '1:9', remote: true })
  assert.equal((await verify()).unverified[0].reason, 'hidden-children')
  figma.getStyleByIdAsync = async () => { throw new Error('no access') }
  assert.equal((await verify()).complete, false)
})
test('Несколько экранов одной страницы проверяются независимо, повтор ID отклонён', async () => {
  const { verify, root, nodes } = scene()
  const other = { ...root, id: '1:4', children: [] }
  nodes.push(other)
  const ids = [root.id, other.id]
  const before = await verify(undefined, ids)
  other.y++
  const result = await verify(before, ids)
  assert.deepEqual(result.changes, [{ id: other.id, fields: ['geometry'] }])
  assert.equal((await verify(undefined, [root.id, root.id])).errors[0].code, 'invalid-scope')
})

test('Снятие общего стиля только с обводки блокирует приёмку', async () => {
  const { verify, root } = scene()
  root.strokeStyleId = root.fillStyleId = 'S:7'
  const before = await verify()
  root.strokeStyleId = ''
  const result = await verify(before)
  assert.equal(result.ok, false)
  assert.deepEqual(result.linksChanged, [root.id])
  assert.deepEqual(result.changes, [])
})
test('Ссылка привязана к индексу краски и диапазону текста', async () => {
  const { verify, text, root } = scene()
  const boundVariables = { color: { type: 'VARIABLE_ALIAS', id: 'v' } }
  root.fills = [{ boundVariables }, {}]
  let end = 3
  text.getStyledTextSegments = () => [{ start: 0, end, boundVariables }, { start: end, end: 11 }]
  const before = await verify()
  root.fills.reverse()
  assert.deepEqual((await verify(before)).linksChanged, [root.id])
  root.fills.reverse()
  end++
  assert.deepEqual((await verify(before)).linksChanged, [root.id])
})
test('Закреплённая тема и вычисленный режим проверяются независимо', async () => {
  const { verify, text } = scene()
  text.explicitVariableModes = { c: 'light' }
  text.resolvedVariableModes = { c: 'light' }
  const before = await verify()
  assert.equal(before.ok, true)
  text.explicitVariableModes = {}
  const changed = await verify(before)
  assert.equal(changed.ok, false)
  assert.deepEqual(changed.changes[0].fields, ['modes'])
  text.explicitVariableModes = { c: 'light' }
  text.resolvedVariableModes = { c: 'light', brand: 'other' }
  assert.deepEqual((await verify(before)).changes[0].fields, ['modes'])
})
test('Локальный мастер без родителя требует сверки, удалённый учитывается как потеря', async () => {
  const { verify, root } = scene()
  root.type = 'INSTANCE'
  root.getMainComponentAsync = async () => ({ id: 'x', remote: false, parent: null })
  const result = await verify()
  assert.equal(result.complete, false)
  assert.equal(result.unverified[0].reason, 'unknown-master')
  root.getMainComponentAsync = async () => ({ id: 'x', removed: true })
  assert.equal((await verify()).roots[0].broken, 1)
})
test('Вложенные SET_VARIABLE и SET_VARIABLE_MODE проверяют цели, доступ и режим', async () => {
  const { verify, text, figma } = scene()
  const actions = [{ type: 'SET_VARIABLE', variableId: 'gone' },
    { type: 'SET_VARIABLE_MODE', variableCollectionId: 'c', variableModeId: 'other' }]
  text.reactions = [{ actions: [{ type: 'CONDITIONAL', conditionalBlocks: [{ actions }] }] }]
  figma.variables.getVariableCollectionByIdAsync = async id => ({ id, modes: [{ modeId: 'dark' }] })
  assert.equal((await verify()).roots[0].broken, 2)
  actions[0].variableId = 'v'
  actions[1].variableModeId = 'dark'
  assert.equal((await verify()).ok, true)
  figma.variables.getVariableCollectionByIdAsync = async () => { throw Error('access') }
  assert.equal((await verify()).unverified[0].reason, 'mode-unavailable')
})

test('У VariableData с вложенным алиасом проверяется только ID внутренней ссылки', async () => {
  const { verify, text } = scene()
  const data = { type: 'VARIABLE_ALIAS', resolvedType: 'FLOAT', value: { type: 'VARIABLE_ALIAS', id: 'v' } }
  text.reactions = [{ actions: [{ type: 'CONDITIONAL', conditionalBlocks: [{
    condition: { type: 'EXPRESSION', value: { expressionFunction: 'GREATER_THAN',
      expressionArguments: [data, { type: 'FLOAT', value: 0 }] } },
    actions: [{ type: 'SET_VARIABLE', variableId: 'v', variableValue: data }]
  }] }] }]
  const before = await verify()
  assert.equal(before.ok, true)
  assert.equal(before.roots[0].broken, 0)
  data.value.id = 'gone'
  const changed = await verify(before)
  assert.equal(changed.roots[0].broken, 1)
  assert.deepEqual(changed.changes[0].fields, ['prototype'])
})
test('Пустая цель NODE выявляется отдельно от BACK, CLOSE и прокрутки к существующему слою', async () => {
  const { verify, text, root } = scene()
  const actions = [{ type: 'BACK' }, { type: 'CLOSE' },
    { type: 'NODE', navigation: 'SCROLL_TO', destinationId: root.id, transition: null }]
  text.reactions = [{ actions }]
  assert.equal((await verify()).ok, true)
  actions.push({ type: 'NODE', navigation: 'NAVIGATE', destinationId: null, transition: null })
  const broken = await verify()
  assert.equal(broken.roots[0].broken, 1)
  assert.equal(broken.ok, false)
  actions[2].destinationId = null
  assert.equal((await verify()).roots[0].broken, 2)
})
test('Закреплённый и вычисленный режимы проверяются по коллекции даже без действий прототипа', async () => {
  const { verify, text, figma } = scene()
  text.explicitVariableModes = { gone: 'light' }
  text.resolvedVariableModes = { c: 'missing' }
  const result = await verify()
  assert.equal(result.ok, false)
  assert.equal(result.complete, true)
  assert.equal(result.roots[0].broken, 2)
  figma.variables.getVariableCollectionByIdAsync = async () => { throw Error('access') }
  const denied = await verify()
  assert.equal(denied.complete, false)
  assert.equal(denied.unverified[0].reason, 'mode-unavailable')
})
test('Потеря свойства, его связи или переопределения видна без изменения мастера и PNG', async () => {
  const { verify, root, text, page } = scene()
  root.type = 'INSTANCE'
  root.getMainComponentAsync = async () => ({ id: '1:9', type: 'COMPONENT', parent: page })
  root.componentProperties = { Label: { type: 'TEXT', value: 'Скрытое значение' } }
  root.overrides = [{ id: text.id, overriddenFields: ['name', 'characters'] }]
  text.componentPropertyReferences = { characters: 'Label' }
  const before = await verify()
  assert.equal(before.ok, true)
  assert.doesNotMatch(JSON.stringify(before), /Скрытое значение|Label/)
  root.overrides[0].overriddenFields.reverse()
  assert.equal((await verify(before)).ok, true)
  for (const [node, key, replacement] of [[root, 'componentProperties', {}], [root, 'overrides', []],
    [text, 'componentPropertyReferences', null]]) {
    const old = node[key]
    node[key] = replacement
    const report = await verify(before)
    assert.equal(report.ok, false)
    assert.deepEqual(report.changes, [])
    assert.deepEqual(report.linksChanged, [root.id])
    node[key] = old
  }
})
