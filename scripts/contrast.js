// Проверка текста в sRGB. Передаём только ID, отношения яркостей и причины пропусков.
const { pageId, checks } = input
const out = { ok: false, complete: false, checked: [], unverified: [], errors: [] }
const id = v => typeof v === 'string' && v.length > 0 && v.trim() === v && v.length <= 256
const unit = x => Number.isFinite(x) && x >= 0 && x <= 1
const requireValue = (v, reason) => { if (!v) throw Object.assign(Error(reason), { reason }) }
const rgba = (color, alpha) => {
  const rgb = [color?.r, color?.g, color?.b]
  requireValue(unit(alpha) && rgb.every(unit), 'invalid-color')
  return { rgb: rgb.map(v => v * alpha), a: alpha }
}
const clear = rgba({ r: 0, g: 0, b: 0 }, 0)
const over = (front, back) => ({
  rgb: front.rgb.map((v,i) => v + (1 - front.a) * back.rgb[i]),
  a: front.a + (1 - front.a) * back.a
})
function fade(layer, opacity = 1) {
  requireValue(unit(opacity), 'opacity')
  return { rgb: layer.rgb.map(v => v * opacity), a: layer.a * opacity }
}
function luminance({rgb}) {
  const [r,g,b] = rgb.map(v => v <= 0.04045 ? v / 12.92 : ((v + 0.055) / 1.055) ** 2.4)
  return 0.2126*r + 0.7152*g + 0.0722*b
}
const visible = list => {
  requireValue(Array.isArray(list), 'mixed')
  return list.filter(item => item.visible !== false)
}
const cache = new Map()
async function fill(n) {
  const paints = visible(n.fills ?? [])
  if (!paints.length) return clear
  requireValue(paints.length === 1 && paints[0].type === 'SOLID', 'complex-paint')
  const paint = paints[0]
  requireValue(!paint.blendMode || paint.blendMode === 'NORMAL', 'blend')
  const variable = paint.boundVariables?.color
  if (!variable) return rgba(paint.color, paint.opacity ?? 1)
  requireValue(variable.type === 'VARIABLE_ALIAS' && id(variable.id), 'color-token')
  if (!cache.has(variable.id)) cache.set(variable.id, await figma.variables.getVariableByIdAsync(variable.id))
  const token = cache.get(variable.id)
  requireValue(token?.id === variable.id && token.resolvedType === 'COLOR', 'color-token')
  const color = token.resolveForConsumer(n)?.value
  // У цвета и краски может быть указана прозрачность. Не применяем одну и ту же альфу дважды.
  const a = color?.a ?? 1, opacity = paint.opacity ?? 1
  requireValue(unit(a) && unit(opacity) && (a === 1 || opacity === 1), 'ambiguous-alpha')
  return rgba(color, a * opacity)
}
const box = b => b && [b.x,b.y,b.width,b.height].every(Number.isFinite) && b.width > 0 && b.height > 0
const overlaps = (a,b) => a.x < b.x+b.width && b.x < a.x+a.width && a.y < b.y+b.height && b.y < a.y+a.height
function coverage(parent, rect) {
  const b = parent.absoluteBoundingBox
  requireValue(box(b), 'background-bounds')
  const corners = ['topLeftRadius','topRightRadius','bottomLeftRadius','bottomRightRadius']
  const radii = corners.map(k => parent[k] ?? parent.cornerRadius ?? 0)
  requireValue(radii.every(Number.isFinite), 'corners')
  const gap = Math.max(...radii)
  const x = Math.min(rect.x - b.x, b.x+b.width - rect.x-rect.width)
  const y = Math.min(rect.y - b.y, b.y+b.height - rect.y-rect.height)
  requireValue(x >= 0 && y >= 0 && (x >= gap || y >= gap), 'background-coverage')
  if (visible(parent.strokes ?? []).length && parent.strokeAlign !== 'OUTSIDE') {
    const widths = ['strokeTopWeight','strokeRightWeight','strokeBottomWeight','strokeLeftWeight']
      .map(k=>parent[k] ?? parent.strokeWeight)
    requireValue(widths.every(Number.isFinite) && Math.min(x,y) >= Math.max(...widths) &&
      Math.max(x,y) >= gap + Math.max(...widths), 'border')
  }
}
function checkLayer(n) {
  requireValue(n.visible !== false && n.opacity !== 0 && !n.removed, 'hidden')
  requireValue(!n.isMask && !n.rotation && !visible(n.effects ?? []).length, 'appearance')
  requireValue(!n.blendMode || ['NORMAL','PASS_THROUGH'].includes(n.blendMode), 'blend')
}
async function measure(text) {
  requireValue(text?.type === 'TEXT' && text.characters?.trim() && !text.hasMissingFont, 'text')
  const rect = text.absoluteBoundingBox
  requireValue(box(rect), 'text-bounds')
  checkLayer(text)
  requireValue(!visible(text.strokes ?? []).length, 'text-stroke')
  let ink = fade(await fill(text), text.opacity), background = clear
  requireValue(ink.a > 0, 'invisible-text')
  let child = text
  while (child) {
    const parent = child.parent
    requireValue(parent && 'children' in parent, 'parent')
    for (const peer of parent.children) {
      if (peer.id === child.id || peer.visible === false || peer.opacity === 0) continue
      const bounds = peer.absoluteRenderBounds ?? peer.absoluteBoundingBox
      requireValue(!peer.isMask && box(bounds) && !overlaps(bounds,rect), 'overlap')
    }
    if (parent.type === 'PAGE') {
      requireValue(parent.id === pageId, 'wrong-page')
      break
    }
    requireValue(['FRAME','COMPONENT','COMPONENT_SET','INSTANCE','GROUP'].includes(parent.type), 'background-shape')
    checkLayer(parent)
    if (parent.type !== 'GROUP') coverage(parent,rect)
    const surface = background.a === 1 ? clear : await fill(parent)
    ink = fade(over(ink,surface),parent.opacity)
    background = fade(over(background,surface),parent.opacity)
    child = parent
  }
  requireValue(background.a === 1, 'transparent-background')
  const a = luminance(ink), b = luminance(background)
  return (Math.max(a,b)+0.05) / (Math.min(a,b)+0.05)
}
if (!id(pageId) || input.apply || !Array.isArray(checks) || !checks.length || checks.length > 64 ||
    checks.some(c => !id(c?.textId) || !Number.isFinite(c.minimum) || c.minimum < 1 || c.minimum > 21) ||
    new Set(checks.map(c=>c.textId)).size !== checks.length) {
  out.errors.push('invalid-checks')
  return out
}
try {
  const page = await figma.getNodeByIdAsync(pageId)
  requireValue(page?.type === 'PAGE', 'page')
  if (page.loadAsync) await page.loadAsync()
  requireValue(figma.root.documentColorProfile === 'SRGB', 'color-profile')
  for (const {textId,minimum} of checks) {
    try {
      const ratio = await measure(await figma.getNodeByIdAsync(textId))
      out.checked.push({ textId, minimum, ratio, pass: ratio >= minimum })
    } catch (e) { out.unverified.push({ textId, reason: e.reason || 'unavailable' }) }
  }
} catch (e) { out.errors.push(e.reason || 'unavailable') }
out.complete = !out.errors.length && out.checked.length === checks.length
out.ok = out.complete && out.checked.every(row=>row.pass)
return out
