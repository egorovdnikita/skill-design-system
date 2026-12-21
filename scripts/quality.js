// Проверяет уже размещённые образцы. Не меняет ширину, содержимое или режимы в файле.
const {pageId, familyId, axes, samples} = input
const out = {ok:false, complete:false, coverage:null, missing:[], checks:[],
  manual:['focus','behavior','visual'], errors:[]}
const invalid = code => {out.errors.push(code); return out}
const id = v => typeof v === 'string' && v.length > 0 && v.length <= 256
const own = (v,k) => Object.prototype.hasOwnProperty.call(v,k)
const only = (v,keys) => v && typeof v === 'object' && !Array.isArray(v) &&
  Object.keys(v).every(key=>keys.includes(key))
const unique = values => new Set(values).size === values.length
const belowLimit = v => Number.isSafeInteger(v) && v >= 0
const validRange = r => only(r,['min','max']) && belowLimit(r.min) &&
  (r.max === undefined || (belowLimit(r.max) && r.max >= r.min))
if (!only(input,['pageId','familyId','axes','samples','required']) ||
    !id(pageId) || !id(familyId) || !Array.isArray(axes) || axes.length > 8 ||
    !Array.isArray(samples) || samples.length > 64) return invalid('invalid-matrix')
const keys = new Set()
for (const axis of axes) {
  if (!Array.isArray(axis?.values) || !axis.values.length || axis.values.length > 64) return invalid('invalid-axis')
  const {kind,values,collectionId,key,type,source} = axis
  const fields = ['kind','values']
  let identity = kind
  if (kind === 'mode' || kind === 'locale') {
    fields.push('collectionId','source')
    if (!id(collectionId) || !values.every(id) ||
        (source !== undefined && !['resolved','explicit','inherited'].includes(source))) return invalid('invalid-mode')
    identity += '/' + collectionId
  } else if (kind === 'property') {
    fields.push('key','type')
    if (!id(key) || !['BOOLEAN','VARIANT','INSTANCE_SWAP'].includes(type) ||
        !values.every(value=>type === 'BOOLEAN' ? typeof value === 'boolean' : id(value))) return invalid('invalid-property')
    identity += '/' + key
  } else if (kind === 'width') {
    if (!values.every(value=>Number.isFinite(value) && value > 0)) return invalid('invalid-width')
  } else if (kind === 'label') {
    fields.push('key')
    if ((key !== undefined && !id(key)) || !values.every(validRange)) return invalid('invalid-label')
    const sorted = [...values].sort((a,b)=>a.min-b.min)
    if (sorted.some((range,i)=>i && range.min <= (sorted[i-1].max ?? Infinity))) return invalid('overlapping-ranges')
  } else return invalid('unknown-axis')
  if (!only(axis,fields) || keys.has(identity) || !unique(values)) return invalid('ambiguous-axis')
  keys.add(identity)
}
const coordinate = at => Array.isArray(at) && at.length === axes.length &&
  at.every((n,i)=>belowLimit(n) && n < axes[i].values.length)
let required = input.required
if (required === undefined) {
  required = [[]]
  for (const axis of axes) {
    if (required.length * axis.values.length > 64) return invalid('split-matrix')
    required = required.flatMap(at=>axis.values.map((_,i)=>[...at,i]))
  }
}
if (!Array.isArray(required) || !required.length || required.length > 64 ||
    !required.every(coordinate) || !unique(required.map(at=>at.join(',')))) return invalid('invalid-required')
const pending = new Map(required.map(at=>[at.join(','),at]))
const needsLabel = axes.some(a=>a.kind === 'label' || a.kind === 'locale')
if (needsLabel || samples.some(s=>s?.labelId)) out.manual.push('text-fit','localization')
if (samples.length * (axes.length + (needsLabel ? 4 : 1)) > 400) return invalid('split-matrix')
if (samples.some(sample=>!only(sample,['id','at','labelId']) || !id(sample.id) || !coordinate(sample.at) ||
    (sample.labelId !== undefined && !id(sample.labelId)) || !pending.delete(sample.at.join(','))) ||
    !unique(samples.map(sample=>sample.id))) return invalid('invalid-sample')
out.missing = [...pending.values()]
out.coverage = {required:required.length, provided:samples.length, verified:0, failed:0, unverified:0,
  missing:out.missing.length}
if (figma.skipInvisibleInstanceChildren) return invalid('hidden-children')
const collections = new Map()
async function modeCheck(axis,expected,subject) {
  const key = axis.collectionId
  if (!collections.has(key)) collections.set(key,await figma.variables.getVariableCollectionByIdAsync(key))
  const collection = collections.get(key)
  if (!collection || collection.id !== key || !Array.isArray(collection.modes)) return 'collection-unavailable'
  if (!collection.modes.some(mode=>mode.modeId === expected)) return 'missing-mode'
  if (!subject.resolvedVariableModes) return 'modes-unavailable'
  if (subject.resolvedVariableModes[key] !== expected) return 'mode'
  if (axis.source === 'explicit' || axis.source === 'inherited') {
    if (!subject.explicitVariableModes) return 'modes-unavailable'
    if (axis.source === 'explicit' ? subject.explicitVariableModes[key] !== expected :
        own(subject.explicitVariableModes,key)) return 'inheritance'
  }
  if (axis.kind === 'locale') {
    const binding = subject.boundVariables?.characters
    if (binding?.type !== 'VARIABLE_ALIAS' || !id(binding.id)) return 'locale-unavailable'
    const token = await figma.variables.getVariableByIdAsync(binding.id)
    if (!token || token.id !== binding.id || token.variableCollectionId !== key ||
        token.resolvedType !== 'STRING') return 'locale-unavailable'
    if (token.resolveForConsumer(subject)?.value !== subject.characters) return 'locale-value'
  }
  return null
}
function propertyCheck(axis,expected,node,master) {
  const instance = node.type === 'INSTANCE'
  if (axis.type === 'VARIANT') {
    if (master.variantProperties?.[axis.key] !== expected) return 'variant'
    if (!instance) return null
  }
  const owner = master.parent?.type === 'COMPONENT_SET' ? master.parent : master
  const props = instance ? node.componentProperties : owner.componentPropertyDefinitions
  if (!props) return 'properties-unavailable'
  const prop = own(props,axis.key) && props[axis.key]
  if (!prop || prop.type !== axis.type || (instance ? prop.value : prop.defaultValue) !== expected) return 'property'
  return null
}
function inside(box,parent) {
  const valid = value => value && [value.x,value.y,value.width,value.height].every(Number.isFinite)
  if (!valid(box) || !valid(parent)) return null
  return box.x >= parent.x - 0.5 && box.y >= parent.y - 0.5 &&
    box.x+box.width <= parent.x+parent.width + 0.5 && box.y+box.height <= parent.y+parent.height + 0.5
}
function labelCheck(label,node,notes) {
  if (!label || label.type !== 'TEXT' || typeof label.characters !== 'string') return 'label-unavailable'
  let belongs = false
  for (let p = label; p && p.type !== 'PAGE'; p = p.parent) {
    if (p.id === node.id) belongs = true
    if (p.visible === false || p.opacity === 0) return 'label-hidden'
    if (p.rotation) notes.add('rotated')
    if (p !== label && (p.clipsContent || p.id === node.id)) {
      const fits = inside(label.absoluteBoundingBox,p.absoluteBoundingBox)
      if (fits === null) notes.add('bounds-unavailable')
      else if (!fits) notes.add(p.clipsContent ? 'clipping-risk' : 'outside-sample')
    }
  }
  if (!belongs) return 'label-outside-sample'
  if (label.hasMissingFont) return 'missing-font'
  // Figma сообщает настройки обрезки, но не результат переноса и наличие многоточия на экране.
  if (label.textTruncation === 'ENDING' || label.textAutoResize === 'TRUNCATE' ||
      label.maxLines != null) notes.add('truncation-risk')
  else if (!['HEIGHT','WIDTH_AND_HEIGHT'].includes(label.textAutoResize)) notes.add('fixed-height')
  return null
}
async function inspect(sample,check,notes) {
  const node = await figma.getNodeByIdAsync(sample.id)
  if (!node || node.id !== sample.id || node.removed) return 'sample-unavailable'
  if (!['INSTANCE','COMPONENT'].includes(node.type)) return 'not-a-sample'
  let parent = node
  while (parent && parent.type !== 'PAGE') {
    if (parent.visible === false || parent.opacity === 0) return 'sample-hidden'
    parent = parent.parent
  }
  if (parent?.id !== pageId) return 'wrong-page'
  const master = node.type === 'INSTANCE' ? await node.getMainComponentAsync() : node
  if (!master || !id(master.id) || master.removed || master.type !== 'COMPONENT' ||
      (!master.parent && !master.remote)) return 'master-unavailable'
  const owner = master.parent?.type === 'COMPONENT_SET' ? master.parent : master
  if (owner.id !== familyId) return 'wrong-family'
  const label = sample.labelId && await figma.getNodeByIdAsync(sample.labelId)
  if (needsLabel || sample.labelId) {
    if (!label || label.id !== sample.labelId) return 'label-unavailable'
    const reason = labelCheck(label,node,notes)
    if (reason) return reason
  }
  for (const [i,axis] of axes.entries()) {
    const expected = axis.values[sample.at[i]]
    let reason
    try {
      if (axis.kind === 'mode' || axis.kind === 'locale')
        reason = await modeCheck(axis,expected,axis.kind === 'locale' ? label : node)
      else if (axis.kind === 'property') reason = propertyCheck(axis,expected,node,master)
      else if (axis.kind === 'width') {
        if (!Number.isFinite(node.width)) reason = 'width-unavailable'
        else if (Math.abs(node.width - expected) > 0.5) reason = 'width'
      } else {
        const length = Array.from(label.characters).length
        if (length < expected.min || length > (expected.max ?? Infinity)) reason = 'label-length'
        else if (axis.key) {
          reason = propertyCheck({type:'TEXT',key:axis.key},label.characters,node,master)
          if (reason === 'property') reason = 'text-property'
        }
      }
    } catch {reason = 'axis-unavailable'}
    if (reason) check.issues.push([i,reason])
  }
  return null
}
for (const [index,sample] of samples.entries()) {
  const check = {index,issues:[]}
  const notes = new Set()
  try {
    const problem = await inspect(sample,check,notes)
    if (problem) check.issues.push([null,problem])
  } catch {check.issues.push([null,'sample-unavailable'])}
  if (notes.size) check.review = [...notes]
  if (notes.size || check.issues.some(([,code])=>code.endsWith('-unavailable'))) out.coverage.unverified++
  else if (check.issues.length) out.coverage.failed++
  else out.coverage.verified++
  out.checks.push(check)
}
out.complete = !out.missing.length && out.coverage.unverified === 0
out.ok = out.complete && out.coverage.failed === 0
return out
