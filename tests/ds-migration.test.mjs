import test from 'node:test'
import assert from 'node:assert/strict'
import { readFileSync } from 'node:fs'

const AsyncFunction = Object.getPrototypeOf(async function () {}).constructor
const migrate = new AsyncFunction('figma', 'input', readFileSync(
  new URL('../scripts/migration.js', import.meta.url), 'utf8'))

function setup() {
  let next = 0
  const settings = { instancePixels: 15, screenPixels: 12, createCount: 0, failRestore: false, fonts: [] }
  const all = new Map()
  function create(type, props = {}) {
    const node = { id: '1:' + (++next), type, name: 'Слой', parent: null,
      x: 0, y: 0, width: 120, height: 40, visible: true, locked: false, removed: false, reactions: [],
      fills: [], rotation: 0, layoutSizingHorizontal: 'FIXED', layoutSizingVertical: 'FIXED',
      resizeWithoutConstraints(w, h) { this.width = w; this.height = h },
      remove() {
        if (this.parent) this.parent.children.splice(this.parent.children.indexOf(this), 1)
        this.parent = null
        this.removed = true
        all.delete(this.id)
      },
      async exportAsync() { return Uint8Array.of(137, 80, 78, 71, type === 'INSTANCE' ? settings.instancePixels : 15) },
      ...props }
    if (type !== 'TEXT' && type !== 'RECTANGLE') {
      node.children = []
      node.insertChild = function (index, child) {
        if (settings.failRestore && child === source && this === screen) throw Error('restore')
        if (child.parent) child.parent.children.splice(child.parent.children.indexOf(child), 1)
        child.parent = this
        this.children.splice(index, 0, child)
        if (this.layoutMode === 'VERTICAL') child.y = index * 80
      }
      node.appendChild = function (child) { this.insertChild(this.children.length, child) }
    }
    all.set(node.id, node)
    return node
  }
  const page = create('PAGE', { flowStartingPoints: [] })
  const screen = create('FRAME', { width: 390, height: 844, layoutMode: 'VERTICAL',
    async exportAsync() {
      const changed = this.children.some(c => c.type === 'INSTANCE')
      return Uint8Array.of(changed ? settings.screenPixels : 12)
    } })
  const makeContent = (type, props = {}) => {
    const parent = create(type, { name: 'Кнопка', layoutMode: 'HORIZONTAL', ...props })
    const text = create('TEXT', { name: 'Подпись', characters: 'Не публиковать',
      getStyledTextSegments() { return [{ characters: this.characters, fontName: { family: 'Inter', style: 'Regular' } }] } })
    const icon = create('RECTANGLE', { name: 'Знак', visible: false, fills: [{ type: 'IMAGE', imageHash: 'hidden' }] })
    parent.appendChild(text)
    parent.appendChild(icon)
    return parent
  }
  const source = makeContent('FRAME', { layoutSizingHorizontal: 'FILL', y: 80 })
  const master = makeContent('COMPONENT', { name: 'Button/Priority', x: 500 })
  master.createInstance = () => {
    settings.createCount++
    const instance = makeContent('INSTANCE', { y: 80, async getMainComponentAsync() { return master } })
    if (settings.afterCreate) settings.afterCreate(instance)
    page.appendChild(instance)
    return instance
  }
  page.appendChild(screen)
  page.appendChild(master)
  screen.appendChild(create('RECTANGLE'))
  screen.appendChild(source)
  screen.appendChild(create('RECTANGLE'))
  const figma = {
    mixed: Symbol(), async getNodeByIdAsync(id) { return all.get(id) },
    async setCurrentPageAsync(target) { assert.equal(target, page) },
    async loadFontAsync(f) { settings.fonts.push(f) },
    createFrame() { const n = create('FRAME'); page.appendChild(n); return n }
  }
  const plan = { pageId: page.id, sourceId: source.id, componentId: master.id, consumersChecked: true }
  const run = (options = {}) => migrate(figma, { ...plan, ...options })
  const apply = async () => {
    const trial = await run()
    assert.equal(trial.ok, true, JSON.stringify(trial))
    return run({ apply: true, stamp: trial.stamp, checkpoint: 'version' })
  }
  return { settings, source, master, page, screen, figma, run, apply, all }
}

test('Проба ничего не меняет. Замена сохраняет исходник, позицию, Fill и повторяется без дублей', async () => {
  const { source, settings, screen, page, run, apply, all } = setup()
  const trial = await run()
  assert.equal(trial.ready, true)
  assert.equal(page.children.length, 2)
  assert.equal(settings.createCount, 0)
  assert(!JSON.stringify(trial).includes('Не публиковать'))
  const report = await apply()
  assert.equal(report.ok, true, JSON.stringify(report))
  const archive = all.get(report.archiveId)
  const instance = all.get(report.instanceId)
  assert.equal(screen.children[1], instance)
  assert.equal(instance.layoutSizingHorizontal, 'FILL')
  assert.equal(archive.parent, page)
  assert.equal(source.parent, archive)
  assert.equal(archive.visible, false)
  assert.equal(archive.locked, true)
  assert.equal(report.createdNodeIds.length, 4)
  assert(report.mutatedNodeIds.includes(source.id))
  const repeated = await run({ instanceId: instance.id })
  assert.equal(repeated.unchanged, true)
  assert.equal((await run()).ok, false)
  assert.equal(settings.createCount, 1)
})
test('Для старого названия архива требуется точный ID и прежняя пара узлов', async () => {
  const { run, apply, all, settings } = setup()
  const { instanceId, archiveId } = await apply()
  const archive = all.get(archiveId)
  assert.equal((await run({ instanceId, archiveId: 'wrong' })).ok, false)
  archive.name = archive.name.replace('Архив дизайн-системы', 'Прежний архив')
  assert.equal((await run({ instanceId })).ok, false)
  assert.equal((await run({ instanceId, archiveId })).unchanged, true)
  archive.name += ' changed'
  assert.equal((await run({ instanceId, archiveId })).ok, false)
  assert.equal(settings.createCount, 1)
})
test('Изменение исходника после пробы и отсутствие точки восстановления блокируют запись', async () => {
  const { run, source, settings } = setup()
  const trial = await run()
  assert.equal((await run({ apply: true, stamp: trial.stamp })).errors[0].code, 'checkpoint')
  source.y++
  assert.equal((await run({ apply: true, stamp: trial.stamp, checkpoint: 'v' })).errors[0].code, 'stale-plan')
  assert.equal(settings.createCount, 0)
})
test('Требуются проверка всех потребителей, отсутствие прототипа и входящих переходов', async () => {
  const { page, screen, source, run, settings } = setup()
  assert.equal((await run({ consumersChecked: false })).errors[0].code, 'consumers-not-checked')
  source.reactions = [{ action: { type: 'NODE', destinationId: screen.id } }]
  assert.equal((await run()).errors[0].code, 'locked-or-prototype')
  source.reactions = []
  screen.reactions = [{ actions: [{ destinationId: source.children[0].id }] }]
  assert.equal((await run()).errors[0].code, 'incoming-prototype')
  screen.reactions = []
  page.flowStartingPoints = [{ nodeId: source.id }]
  assert.equal((await run()).errors[0].code, 'flow-start')
  assert.equal(settings.createCount, 0)
})
test('Скрытая картинка, подпись, шрифт или доступ к невидимым слоям не обходятся', async () => {
  const { source, master, figma, run } = setup()
  master.children[1].fills[0].imageHash = 'different'
  assert.equal((await run()).errors[0].code, 'different-content')
  master.children[1].fills[0].imageHash = 'hidden'
  source.children[0].characters = 'Другой текст'
  assert.equal((await run()).errors[0].code, 'different-content')
  figma.loadFontAsync = async () => { throw Error('hidden') }
  assert.equal((await run()).errors[0].code, 'missing-font')
  figma.skipInvisibleInstanceChildren = true
  assert.equal((await run()).errors[0].code, 'incomplete-tree')
})
for (const [code, modify] of [
  ['png-changed', opts => { opts.instancePixels++ }],
  ['screen-changed', opts => { opts.screenPixels++ }],
  ['geometry-changed', opts => { opts.afterCreate = n => { n.height++ } }],
  ['content-changed', opts => { opts.afterCreate = n => { n.children[1].visible = true } }]
]) {
  test('Ошибка ' + code + ' возвращает исходник и убирает только новые узлы', async () => {
    const { settings, source, screen, page, apply } = setup()
    modify(settings)
    const result = await apply()
    assert.equal(result.errors[0].code, code)
    assert.equal(result.rolledBack, true)
    assert.equal(result.ok, false)
    assert.equal(screen.children[1], source)
    assert.equal(source.removed, false)
    assert.equal(page.children.length, 2)
  })
}
test('Если восстановление заблокировано, архив с исходником остаётся доступным', async () => {
  const { settings, source, apply, all } = setup()
  settings.instancePixels++
  settings.failRestore = true
  const report = await apply()
  assert.equal(report.needsReview, true)
  assert.equal(report.rolledBack, false)
  assert.equal(source.removed, false)
  assert.equal(all.get(report.archiveId), source.parent)
  assert.equal(source.parent.children[0], source)
})
test('Изменение рендера того же размера между пробой и записью требует повторной сверки', async () => {
  const { run, source, settings } = setup()
  const trial = await run()
  source.exportAsync = async () => Uint8Array.of(137, 80, 78, 71, 18)
  assert.equal((await run({ apply: true, stamp: trial.stamp, checkpoint: 'v' })).errors[0].code, 'stale-plan')
  assert.equal(settings.createCount, 0)
})

test('Закреплённый Light нельзя заменить наследуемым Light, в том числе на скрытом ребёнке', async () => {
  for (const child of [false, true]) {
    const { source, master, screen, run, settings } = setup()
    const a = child ? source.children[1] : source, b = child ? master.children[1] : master
    screen.explicitVariableModes = { theme: 'Light' }
    a.resolvedVariableModes = b.resolvedVariableModes = { theme: 'Light' }
    a.explicitVariableModes = { theme: 'Light' }
    assert.equal((await run()).errors[0].code, 'different-modes')
    b.explicitVariableModes = { theme: 'Light' }
    b.resolvedVariableModes = { theme: 'Light', density: 'compact' }
    assert.equal((await run()).errors[0].code, 'different-modes')
    assert.equal(settings.createCount, 0)
  }
})
test('Режимы мастера и нового экземпляра сверяются отдельно, включая бренд и плотность', async () => {
  for (const loseMode of [false, true]) {
    const { source, master, apply, screen, settings, all } = setup()
    function setModes(node) {
      node.explicitVariableModes = { brand: 'A' }
      node.resolvedVariableModes = { brand: 'A', theme: 'Dark' }
      node.children[0].explicitVariableModes = { density: 'compact' }
      node.children[0].resolvedVariableModes = { ...node.resolvedVariableModes, density: 'compact' }
    }
    setModes(source)
    setModes(master)
    settings.afterCreate = node => {
      setModes(node)
      if (loseMode) node.children[0].explicitVariableModes = {}
    }
    const report = await apply()
    if (loseMode) {
      assert.equal(report.errors[0].code, 'modes-changed')
      assert.equal(report.rolledBack, true)
      assert.equal(screen.children[1], source)
    } else {
      assert.equal(report.ok, true)
      assert.deepEqual(all.get(report.instanceId).children[0].explicitVariableModes, { density: 'compact' })
    }
  }
})
test('Привязки диапазонов текста с одинаковым кеглем сверяются по позиции', async () => {
  const { source, master, run } = setup()
  const ranges = ids => fields => {
    const visible = { fontName: { family: 'Inter', style: 'Regular' }, fontSize: 16 }
    if (!fields.includes('boundVariables')) return [visible]
    return ids.map((id, start) => ({ ...visible, start, end: start + 1, boundVariables: { fontSize: { id } } }))
  }
  source.children[0].getStyledTextSegments = ranges(['a', 'b'])
  master.children[0].getStyledTextSegments = ranges(['b', 'a'])
  assert.equal((await run()).errors[0].code, 'different-content')
})
for (const [name, code, change] of [
  ['переход', 'incoming-prototype', ({ screen, source }) => { screen.reactions = [{ actions: [{ destinationId: source.id }] }] }],
  ['текстовая ссылка', 'incoming-text', ({ master, source }) => {
    const label = master.children[0], read = label.getStyledTextSegments
    label.getStyledTextSegments = function (fields) {
      return fields.length === 1 ? [{ hyperlink: { type: 'NODE', value: source.id } }] : read.call(this)
    }
  }],
  ['начало сценария', 'flow-start', ({ source, page }) => { page.flowStartingPoints = [{ nodeId: source.id }] }],
  ['изображение', 'changed-during-probe', ({ source }) => { source.children[1].fills[0].imageHash = 'edited' }],
  ['подпись мастера', 'changed-during-probe', ({ master }) => { master.children[0].characters += '!' }],
  ['режим', 'changed-during-probe', ({ source }) => { source.explicitVariableModes = { theme: 'Dark' } }]
]) {
  test('Запись отменяется при изменении во время экспорта · ' + name, async () => {
    const setupData = setup()
    const { settings, source, screen, run } = setupData
    const trial = await run()
    const render = screen.exportAsync
    screen.exportAsync = function () { change(setupData); return render.call(this) }
    const result = await run({ apply: true, checkpoint: 'v', stamp: trial.stamp })
    assert.equal(result.errors[0].code, code)
    assert.deepEqual(result.createdNodeIds, [])
    assert.deepEqual(result.mutatedNodeIds, [])
    assert.equal(settings.createCount, 0)
    assert.equal(source.parent, screen)
  })
}
test('Новый переход после установки во время проверки PNG требует возврата исходника', async () => {
  const { settings, source, screen, apply } = setup()
  settings.afterCreate = n => {
    const render = n.exportAsync
    n.exportAsync = function () {
      screen.reactions = [{ actions: [{ destinationId: source.id }] }]
      return render.call(this)
    }
  }
  const result = await apply()
  assert.equal(result.errors[0].code, 'incoming-prototype')
  assert.equal(result.rolledBack, true)
  assert.equal(screen.children[1], source)
})
test('Повторная сверка замечает потерю закреплённого режима на ребёнке', async () => {
  const { source, master, settings, run, apply, all } = setup()
  const pin = n => { n.children[0].explicitVariableModes = { theme: 'Light' } }
  pin(source)
  pin(master)
  settings.afterCreate = pin
  const { instanceId, archiveId } = await apply()
  all.get(instanceId).children[0].explicitVariableModes = {}
  const repeat = await run({ instanceId, archiveId })
  assert.equal(repeat.errors[0].code, 'modes-changed')
  assert.equal(repeat.unchanged, false)
  assert.equal(settings.createCount, 1)
})
