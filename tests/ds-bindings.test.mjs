import test from 'node:test'
import assert from 'node:assert/strict'
import { readFileSync } from 'node:fs'

const AsyncFunction = Object.getPrototypeOf(async function () {}).constructor
const source = readFileSync(new URL('../scripts/bindings.js', import.meta.url), 'utf8')
const execute = new AsyncFunction('figma', 'input', source)
const fill = { type: 'SOLID', color: { r: 0, g: 0.1, b: 0.9 }, opacity: 0.8 }
const base = { width: 120, height: 40, x: 0, y: 0, type: 'FRAME', name: 'Товар' }
const textAttrs = { fontName: { family: 'Inter', style: 'Regular' }, fontSize: 16,
  lineHeight: { unit: 'PIXELS', value: 24 }, letterSpacing: { unit: 'PIXELS', value: 0 } }
function fixture() {
  const page = { id: '1:1', type: 'PAGE' }
  const card = {
    ...base, id: '1:2', parent: page, topLeftRadius: 12, paddingLeft: 12,
    layoutSizingHorizontal: 'FIXED', fillStyleId: '', strokeStyleId: '', effectStyleId: '', gridStyleId: '',
    fills: [{ type: 'IMAGE', imageHash: 'test' }, fill], strokes: [fill], effects: [], layoutGrids: [],
    setBoundVariable(k, v) { this.boundVariables = { ...this.boundVariables, [k]: { id: v.id } } }
  }
  const text = { ...base, ...textAttrs, id: '1:3', parent: card, type: 'TEXT', textStyleId: '',
    characters: 'Пример названия', getStyledTextSegments() { return [{}] } }
  const master = { ...base, parent: page, id: '1:4', type: 'COMPONENT', children: [] }
  const instance = { ...base, parent: page, id: '1:5', type: 'INSTANCE', overrides: [],
    componentProperties: { 'Label#1:1': { type: 'TEXT', value: text.characters } },
    master: 'old', children: [], async getMainComponentAsync() { return this.master && { id: this.master } },
    swapComponent(target) { this.master = target.id } }
  instance.children = [{ ...text, id: '1:6', parent: instance }]
  master.children = [{ ...text, id: '1:7', parent: master }]
  const nodes = [page, card, text, master, instance]
  const styles = [{ id: 'T', type: 'TEXT', ...textAttrs }, { id: 'P', type: 'PAINT', paints: [fill] },
    { id: 'E', type: 'EFFECT', effects: [] }, { id: 'G', type: 'GRID', layoutGrids: [] }]
  for (const node of [card, text]) {
    for (const name of ['fill', 'stroke', 'text', 'effect', 'grid']) {
      node['set' + name[0].toUpperCase() + name.slice(1) + 'StyleIdAsync'] = async v => {
        node[name + 'StyleId'] = v
      }
    }
  }
  const float = (id, value) => ({ id, resolveForConsumer: () => ({ resolvedType: 'FLOAT', value }) })
  const vars = [float('r', 12), float('w', 120), { id: 'c', resolveForConsumer: n => ({
    resolvedType: 'COLOR', value: { ...fill.color, a: n.dark ? 1 : 0.8 }
  }) }]
  const figma = {
    mixed: Symbol('mixed'), async getNodeByIdAsync(id) { return nodes.find(n => n.id === id) },
    async setCurrentPageAsync(p) { assert.equal(p, page) }, async loadFontAsync() {},
    async getStyleByIdAsync(id) { return styles.find(s => s.id === id) },
    variables: {
      async getVariableByIdAsync(id) { return vars.find(v => v.id === id) },
      setBoundVariableForPaint(p, field, v) { return { ...p, boundVariables: { [field]: { id: v.id } } } }
    }
  }
  const run = (operations, options = {}) => execute(figma, { pageId: page.id, operations, ...options })
  async function apply(operations) {
    const dry = await run(operations)
    assert.equal(dry.ok, true, JSON.stringify(dry))
    return run(operations, { apply: true, checkpoint: 'copy', stamp: dry.stamp })
  }
  return { page, card, text, master, instance, styles, figma, run, apply }
}
const op = (kind, field, toId, extra) => ({ nodeId: '1:2', fromId: null, kind, field, toId, ...extra })
const radius = op('field', 'topLeftRadius', 'r')
const paint = op('paint', 'fills', 'c', { index: 1 })
const swap = { nodeId: '1:5', kind: 'swap', fromId: 'old', toId: '1:4' }
const textStyle = op('style', 'textStyleId', 'T', { nodeId: '1:3' })

test('Сначала проверка всей группы. Запись требует контрольную точку и совпадающий план', async () => {
  const { card, run } = fixture()
  const { stamp, ready, mutatedNodeIds } = await run([radius, paint])
  assert.deepEqual(ready, [0, 1])
  assert.deepEqual(mutatedNodeIds, [])
  assert.equal(card.boundVariables, undefined)
  assert.equal((await run([radius, paint], { stamp, apply: true })).errors[0].code, 'checkpoint')
  assert.equal((await run([radius], { stamp, apply: true, checkpoint: 'copy' })).errors[0].code, 'stale-plan')
  card.width = 140
  assert.equal((await run([radius, paint], { stamp, apply: true, checkpoint: 'copy' })).errors[0].code, 'stale-plan')
  assert.equal(card.boundVariables, undefined)
})
test('Перенос отдельного слоя, обводки и разных размеров сохраняет картинки и повторяется без записи', async () => {
  const { card, run, apply } = fixture()
  const operations = [paint, op('paint', 'strokes', 'c', { index: 0 }), radius, op('field', 'paddingLeft', 'r')]
  const image = card.fills[0]
  const { stamp } = await run(operations)
  const result = await apply(operations)
  assert.equal(result.ok, true)
  assert.deepEqual(result.mutatedNodeIds, [card.id])
  assert.equal(card.fills[0], image)
  assert.equal(card.fills[1].boundVariables.color.id, 'c')
  assert.equal(card.strokes[0].boundVariables.color.id, 'c')
  assert.deepEqual(card.boundVariables, { topLeftRadius: { id: 'r' }, paddingLeft: { id: 'r' } })
  const repeated = await run(operations, { stamp, apply: true, checkpoint: 'copy' })
  assert.equal(repeated.ok, true)
  assert.deepEqual(repeated.unchanged, [0, 1, 2, 3])
  assert.deepEqual(repeated.mutatedNodeIds, [])
})
test('Неверное назначение, размер из Auto Layout и неразрешённая привязка не меняют другие операции', async () => {
  const { card, run } = fixture()
  card.layoutSizingHorizontal = 'FILL'
  card.dark = true
  const result = await run([radius, paint, op('field', 'width', 'w'), op('field', 'height', 'unknown')],
    { apply: true, checkpoint: 'copy', stamp: 'fake' })
  assert.deepEqual(result.blocked, [1, 2, 3])
  assert.deepEqual(result.errors.map(e => e.code), ['different-color', 'dynamic-size', 'variable'])
  assert.deepEqual(result.mutatedNodeIds, [])
  assert.equal(card.boundVariables, undefined)
})
test('Ошибки области, источника, конфликты и защищённые слои останавливают перенос до записи', async () => {
  const { card, run, page } = fixture()
  assert.equal((await run([radius, radius])).errors[0].code, 'duplicate-target')
  assert.equal((await run([{ ...radius, fromId: 'stale' }])).errors[0].code, 'stale-source')
  assert.equal((await run([{ ...paint, index: 0 }])).errors[0].code, 'paint')
  card.fillStyleId = 'existing'
  assert.equal((await run([paint])).errors[0].code, 'style-attached')
  card.locked = true
  assert.equal((await run([radius])).errors[0].code, 'locked-or-removed')
  card.locked = false
  card.parent = { id: 'other', type: 'PAGE' }
  assert.equal((await run([radius])).errors[0].code, 'wrong-page')
  card.parent = { id: 'other', type: 'INSTANCE', parent: page }
  assert.equal((await run([radius])).errors[0].code, 'nested-instance')
})
test('Перепривязка с отсутствующей переменной по точному ID, когда внешний вид сохранён', async () => {
  const { card, apply } = fixture()
  card.boundVariables = { topLeftRadius: { id: 'lost' } }
  const result = await apply([{ ...radius, fromId: 'lost' }])
  assert.equal(result.ok, true)
  assert.equal(card.boundVariables.topLeftRadius.id, 'r')
})
test('Отказ чтения прежнего стиля или переменной блокирует всю группу, отсутствие ресурса допускает восстановление', async () => {
  const { card, run, figma, apply } = fixture()
  card.strokeStyleId = 'old-style'
  card.boundVariables = { topLeftRadius: { id: 'old-radius' } }
  card.fills[1] = { ...fill, boundVariables: { color: { id: 'old-color' } } }
  const ops = [op('style', 'strokeStyleId', 'P', { fromId: card.strokeStyleId }),
    { ...radius, fromId: 'old-radius' }, { ...paint, fromId: 'old-color' }, textStyle]
  const style = figma.getStyleByIdAsync, variable = figma.variables.getVariableByIdAsync
  let denied = false
  function old(id) { if (denied) throw Error(id); return null }
  figma.getStyleByIdAsync = id => id === 'old-style' ? old(id) : style(id)
  figma.variables.getVariableByIdAsync = id => id.startsWith('old-') ? old(id) : variable(id)
  const dry = await run(ops)
  assert.equal(dry.ok, true)
  denied = true
  for (const opts of [{}, { apply: true, checkpoint: 'copy', stamp: dry.stamp }]) {
    const report = await run(ops, opts)
    assert.deepEqual(report.blocked, [0, 1, 2])
    assert(report.errors.every(e => e.code === 'source-unavailable'))
    assert.deepEqual(report.mutatedNodeIds, [])
    assert(!JSON.stringify(report).includes('old-style'))
  }
  denied = false
  assert.equal((await apply(ops)).ok, true)
  assert.equal(card.strokeStyleId, 'P')
  assert.equal(card.fills[1].boundVariables.color.id, 'c')
  assert.equal(card.boundVariables.topLeftRadius.id, 'r')
})
test('При доступной переменной ошибка чтения значения в режиме слоя блокирует перенос', async () => {
  const { card, run, figma } = fixture()
  card.boundVariables = { topLeftRadius: { id: 'old-radius' } }
  const read = figma.variables.getVariableByIdAsync
  figma.variables.getVariableByIdAsync = id => id === 'old-radius'
    ? { id, resolveForConsumer() { throw Error('denied') } } : read(id)
  const result = await run([{ ...radius, fromId: 'old-radius' }])
  assert.equal(result.errors[0].code, 'source-unavailable')
  assert.deepEqual(result.mutatedNodeIds, [])
})
test('Стиль текста, краски, сетки и эффектов применяются только при совпадении значений', async () => {
  const { card, text, apply, run } = fixture()
  const ops = [textStyle, op('style', 'strokeStyleId', 'P'), op('style', 'gridStyleId', 'G'), op('style', 'effectStyleId', 'E')]
  assert.equal((await apply(ops)).ok, true)
  assert.deepEqual([text.textStyleId, card.strokeStyleId, card.gridStyleId, card.effectStyleId], ['T', 'P', 'G', 'E'])
  assert.equal((await run([op('style', 'fillStyleId', 'P')])).errors[0].code, 'different-style')
  assert.equal((await run([op('style', 'effectStyleId', 'P')])).errors[0].code, 'style')
})
test('Смешанный текст, невидимые шрифты и изменение текста после проверки блокируют запись', async () => {
  const { text, run, figma } = fixture()
  const { stamp } = await run([textStyle])
  text.characters += '!'
  assert.equal((await run([textStyle], { stamp, checkpoint: 'copy', apply: true })).errors[0].code, 'stale-plan')
  text.getStyledTextSegments = () => [{}, {}]
  assert.equal((await run([textStyle])).errors[0].code, 'mixed')
  text.getStyledTextSegments = () => [{}]
  figma.loadFontAsync = async () => { throw new Error(text.characters) }
  const result = await run([textStyle])
  assert.equal(result.errors[0].code, 'font')
  assert(!JSON.stringify(result).includes(text.characters))
})
test('Текстовый стиль не может незаметно заменить ссылку до или во время записи', async () => {
  const { text, run, apply } = fixture()
  text.hyperlink = { type: 'NODE', value: '1:7' }
  text.getStyledTextSegments = function () { return [{ hyperlink: this.hyperlink }] }
  const dry = await run([textStyle])
  text.hyperlink = { type: 'NODE', value: '1:8' }
  const changed = await run([textStyle], { apply: true, checkpoint: 'copy', stamp: dry.stamp })
  assert.equal(changed.errors[0].code, 'stale-plan')
  assert.deepEqual(changed.mutatedNodeIds, [])
  text.setTextStyleIdAsync = async id => { text.textStyleId = id; text.hyperlink = null }
  const result = await apply([textStyle])
  assert.equal(result.errors[0].code, 'hyperlink-changed')
  assert.equal(result.needsReview, true)
})
test('При частичном выполнении возвращаются затронутые узлы, оставшиеся операции не стартуют', async () => {
  const { text, card, apply } = fixture()
  text.setTextStyleIdAsync = async id => { text.textStyleId = id; text.width += 10 }
  const result = await apply([radius, textStyle, paint])
  assert.equal(result.ok, false)
  assert.equal(result.needsReview, true)
  assert.deepEqual(result.mutatedNodeIds, [card.id, text.id])
  assert.equal(result.errors[0].code, 'geometry-changed')
  assert.equal(card.fills[1].boundVariables, undefined)
})
test('Мастер меняется отдельно. Потеря текста или настройки экземпляра выявляется сразу', async () => {
  const { run, apply, instance } = fixture()
  assert.equal((await run([swap, paint])).errors[0].code, 'isolated-swap')
  assert.equal((await apply([swap])).ok, true)
  instance.master = 'old'
  instance.swapComponent = target => { instance.master = target.id; instance.children[0].characters = 'other' }
  const result = await apply([swap])
  assert.equal(result.ok, false)
  assert.equal(result.errors[0].code, 'appearance-or-overrides-changed')
  assert(!JSON.stringify(result).includes('Пример названия'))
})
test('Несовпадение вложенного мастера и неподтверждённые overrides требуют ручной карты замены', async () => {
  const { instance, master, run } = fixture()
  instance.overrides = [{ id: instance.children[0].id, overriddenFields: ['fills'] }]
  assert.equal((await run([swap])).errors[0].code, 'unsafe-override')
  instance.overrides = []
  const nested = { ...base, type: 'INSTANCE', id: '1:8', name: 'Иконка', getMainComponentAsync: async () => ({ id: 'icon' }) }
  instance.children.push(nested)
  master.children.push({ ...nested, id: '1:9', getMainComponentAsync: async () => ({ id: 'other-icon' }) })
  assert.equal((await run([swap])).errors[0].code, 'different-structure')
})
test('Не объединять числовые скругления всех углов и привязку краски с установкой стиля', async () => {
  const { run, card } = fixture()
  card.cornerRadius = 12
  assert.equal((await run([op('field', 'cornerRadius', 'r')])).errors[0].code, 'variable-field')
  const conflict = await run([op('paint', 'strokes', 'c', { index: 0 }), op('style', 'strokeStyleId', 'P')])
  assert.equal(conflict.errors[0].code, 'conflicting-paint')
})
test('Различающийся текст допустим только при явном override и сохранении результата', async () => {
  const { run, apply, instance, master } = fixture()
  master.children[0].characters = 'Другой текст'
  assert.equal((await run([swap])).errors[0].code, 'different-structure')
  instance.overrides = [{ id: instance.children[0].id, overriddenFields: ['characters'] }]
  assert.equal((await apply([swap])).ok, true)
  instance.master = 'old'
  instance.swapComponent = target => { instance.master = target.id; instance.overrides = [] }
  assert.equal((await apply([swap])).errors[0].code, 'appearance-or-overrides-changed')
})
test('Переопределение подписи не разрешает менять длинную ссылку при замене мастера', async () => {
  const { run, apply, instance, master } = fixture()
  const child = instance.children[0], label = master.children[0]
  instance.overrides = [{ id: child.id, overriddenFields: ['characters'] }]
  label.characters = 'Договор'
  const url = 'https://example.com/' + 'a'.repeat(5000)
  for (const node of [child, label]) {
    node.hyperlink = { type: 'URL', value: url }
    node.getStyledTextSegments = function () {
      return [{ start: 0, end: this.characters.length, hyperlink: this.hyperlink }]
    }
  }
  label.hyperlink.value += '2'
  const blocked = await run([swap])
  assert.equal(blocked.errors[0].code, 'different-structure')
  assert.deepEqual(blocked.mutatedNodeIds, [])
  label.hyperlink.value = url
  assert.equal((await apply([swap])).ok, true)
  instance.master = 'old'
  instance.swapComponent = target => { instance.master = target.id; child.hyperlink = null }
  const result = await apply([swap])
  assert.equal(result.errors[0].code, 'appearance-or-overrides-changed')
  assert.equal(result.needsReview, true)
  assert(!JSON.stringify([blocked, result]).includes('https://example.com'))
})
