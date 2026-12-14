// 模型与思考强度的对应关系（适配 @agentclientprotocol/codex-acp）。
// codex-acp 在 configOptions 里暴露：
//   - id: 'model' (category: 'model')
//   - id: 'reasoning_effort' (category: 'thought_level')，其 options 直接给出当前模型真实支持的档位。
// 同时向下兼容 thought_level 与 availableModels 平铺组合。

export const EFFORTS = ['none', 'minimal', 'low', 'medium', 'high', 'xhigh', 'max']

export const EFFORT_LABEL = {
  none: 'None',
  minimal: 'Minimal',
  low: 'Low',
  medium: 'Medium',
  high: 'High',
  xhigh: 'XHigh',
  max: 'Max',
}

export const EFFORT_SHORT = {
  none: 'non',
  minimal: 'min',
  low: 'low',
  medium: 'med',
  high: 'hig',
  xhigh: 'xhg',
  max: 'max',
}

// 常见 Codex / GPT 模型紧凑短别名（未知新模型按规则自动生成，不依赖硬编码清单）
export const MODEL_ALIASES = {
  'gpt-5.4': 'g54',
  'gpt-5.4-mini': 'g54m',
  'gpt-5.4-nano': 'g54n',
  'gpt-5.4-codex': 'c54',
  'gpt-5.3-codex': 'c53',
  'gpt-5.3-codex-spark': 'c53s',
  'gpt-5.2-codex': 'c52',
  'gpt-5.2': 'g52',
  'gpt-5.1-codex': 'c51',
  'gpt-5.1-codex-max': 'c51x',
  'gpt-5.1-codex-mini': 'c51m',
  'gpt-5-codex': 'c5',
  'gpt-5': 'g5',
  'gpt-6.3-astra': 'g63a',
}

export const MODEL_NAMES = {}

export const MODEL_GROUPS = [
  { key: 'codex', title: 'Codex', color: 'green', hint: '代码与工程主力' },
  { key: 'gpt', title: 'GPT / OpenAI', color: 'blue', hint: '' },
  { key: 'reasoning', title: 'Reasoning (o-series)', color: 'purple', hint: '' },
  { key: 'other', title: '其他', color: 'grey', hint: '' },
]

// 兼容扁平 options 与 ACP 原生分组 options
export function flattenModelOptions(options) {
  const out = []
  for (const item of options || []) {
    if (!item) continue
    if (Array.isArray(item.options)) {
      for (const sub of item.options) {
        if (sub?.value) out.push({ ...sub, group: sub.group || item.name || item.group || '' })
      }
    } else if (item.value) {
      out.push(item)
    }
  }
  return out
}

export function classifyModelGroup(opt) {
  const id = String(opt?.value || opt || '').toLowerCase()
  const name = String(opt?.name || '').toLowerCase()
  if (/codex/.test(id) || /\bcodex\b/.test(name)) return 'codex'
  if (/^o[1-9](?:-|$)/.test(id)) return 'reasoning'
  if (/^(?:gpt|openai)/.test(id) || /\b(?:gpt|openai)\b/.test(name)) return 'gpt'
  return 'other'
}

export function groupModels(options, currentId = null) {
  const flat = flattenModelOptions(options)
  const buckets = new Map(MODEL_GROUPS.map((g) => [g.key, []]))
  for (const item of flat) {
    const key = classifyModelGroup(item)
    buckets.get(key).push(item)
  }
  const groups = []
  for (const meta of MODEL_GROUPS) {
    const items = buckets.get(meta.key)
    if (!items.length) continue
    groups.push({
      ...meta,
      items,
      hasCurrent: Boolean(currentId && items.some((x) => x.value === currentId)),
    })
  }
  return groups
}

export function modelNameById(modelId, session = null) {
  if (!modelId) return '-'
  if (session) {
    const hit = flattenModelOptions(opt(session, 'model')?.options).find((x) => x.value === modelId)
    if (hit?.name) return hit.name
  }
  return MODEL_NAMES[modelId] || String(modelId)
}

export function modelAliasById(modelId) {
  if (!modelId) return 'codex'
  const raw = String(modelId).trim()
  if (MODEL_ALIASES[raw]) return MODEL_ALIASES[raw]
  // 自动压缩未知模型名，例如 gpt-6.2-codex-mini → c62m，gpt-6.3-astra → g63a
  const codexMatch = raw.match(/^gpt-(\d+)(?:\.(\d+))?-codex(?:-(.+))?$/i)
  if (codexMatch) {
    const ver = `${codexMatch[1]}${codexMatch[2] || ''}`
    const suffix = codexMatch[3] ? codexMatch[3].charAt(0).toLowerCase() : ''
    return `c${ver}${suffix}`
  }
  const gptMatch = raw.match(/^gpt-(\d+)(?:\.(\d+))?(?:-(.+))?$/i)
  if (gptMatch) {
    const ver = `${gptMatch[1]}${gptMatch[2] || ''}`
    const suffix = gptMatch[3] ? gptMatch[3].charAt(0).toLowerCase() : ''
    return `g${ver}${suffix}`
  }
  return raw.replace(/^openai\//i, '').slice(0, 12)
}

function buildAliasMap(session = null) {
  const map = new Map()
  for (const [id, alias] of Object.entries(MODEL_ALIASES)) {
    map.set(alias.toLowerCase(), id)
  }
  const opts = flattenModelOptions(opt(session, 'model')?.options)
  for (const o of opts) {
    if (!o?.value) continue
    const auto = modelAliasById(o.value).toLowerCase()
    if (auto && !map.has(auto)) map.set(auto, o.value)
    // 支持直接用完整 modelId 别名（如 /gpt-5.4 任务）
    map.set(String(o.value).toLowerCase(), o.value)
  }
  return map
}

// 解析单轮临时模型指令：如 "/c54 帮我审核方案" 或 "/gpt-5.4 审一下"
export function parseModelOverride(raw, session = null) {
  const text = String(raw || '').trim()
  if (!text.startsWith('/')) return null
  const m = text.match(/^\/([a-z0-9._-]+)(?:\s+([\s\S]*))?$/i)
  if (!m) return null
  const alias = m[1].toLowerCase()
  const map = buildAliasMap(session)
  const modelId = map.get(alias)
  if (!modelId) return null
  return { alias, modelId, body: (m[2] || '').trim() }
}

function opt(session, id) {
  return session?.configOptions?.find((c) => c.id === id)
}

// 查找思考强度 configOption：优先 reasoning_effort，兼容 category=thought_level 与旧 id=thought_level
export function effortOption(session) {
  const list = session?.configOptions || []
  return (
    list.find((c) => c.id === 'reasoning_effort')
    || list.find((c) => c.category === 'thought_level')
    || list.find((c) => c.id === 'thought_level')
    || null
  )
}

export function effortConfigId(session) {
  return effortOption(session)?.id || 'reasoning_effort'
}

function modelIds(session) {
  return (session?.models?.availableModels || []).map((m) => m.modelId)
}

export function modelName(session) {
  const o = opt(session, 'model')
  const cur = o?.currentValue
  return flattenModelOptions(o?.options).find((x) => x.value === cur)?.name || cur || '-'
}

export function modelAlias(session) {
  return modelAliasById(currentModelId(session))
}

// 当前模型实际支持的思考强度列表：
// 优先读 codex-acp 动态返回的 reasoning_effort.options（切换模型后已自动刷新）；
// 若不可用再回退 availableModels 的 `${baseModel}-${effort}` 平铺推断。
export function effortsFor(session, baseModel = currentModelId(session)) {
  const eo = effortOption(session)
  const curModel = currentModelId(session)
  if (eo && Array.isArray(eo.options) && eo.options.length && (!baseModel || !curModel || baseModel === curModel)) {
    const vals = flattenModelOptions(eo.options).map((o) => String(o.value || '')).filter(Boolean)
    if (vals.length) return vals
  }
  if (!baseModel) return []
  const ids = modelIds(session)
  const fromCatalog = EFFORTS.filter((e) => ids.includes(`${baseModel}-${e}`))
  if (fromCatalog.length) return fromCatalog
  if (eo && Array.isArray(eo.options) && eo.options.length) {
    return flattenModelOptions(eo.options).map((o) => String(o.value || '')).filter(Boolean)
  }
  return []
}

export function topEffortFor(session, baseModel) {
  const list = effortsFor(session, baseModel)
  return list.length ? list[list.length - 1] : null
}

export function currentModelId(session) {
  return opt(session, 'model')?.currentValue || null
}

export function currentEffort(session) {
  const eo = effortOption(session)
  if (!eo) return null
  const val = eo.currentValue
  if (!val) return null
  const supported = effortsFor(session, currentModelId(session))
  if (supported.length === 0) return null
  return val
}

export function effortAlias(session) {
  const eff = currentEffort(session)
  if (!eff) return ''
  return EFFORT_SHORT[eff] || eff.slice(0, 3)
}

export function resolveTargetModel(session, preferredModel) {
  const cur = currentModelId(session)
  if (!preferredModel) return { targetModel: cur, needSet: false, matched: true }
  const options = flattenModelOptions(opt(session, 'model')?.options)
  const valid = options.some((o) => o.value === preferredModel)
  if (!valid) return { targetModel: cur, needSet: false, matched: false }
  return { targetModel: preferredModel, needSet: preferredModel !== cur, matched: true }
}

// 解析目标模型应使用的思考强度：
// - 不分档返回 null
// - 有偏好且允许沿用时：命中则直接沿用，不支持则切到 EFFORTS 序中最相近档位（同距取较低档）
// - 无偏好时：返回该模型最高档
export function resolveTargetEffort(session, targetModel, preferredEffort, { usePreferred = true } = {}) {
  const supported = effortsFor(session, targetModel)
  if (!supported.length) return null
  if (usePreferred && preferredEffort) {
    if (supported.includes(preferredEffort)) return preferredEffort
    const targetIdx = EFFORTS.indexOf(preferredEffort)
    if (targetIdx !== -1) {
      let best = supported[0]
      let bestDist = Math.abs(EFFORTS.indexOf(best) - targetIdx)
      for (let i = 1; i < supported.length; i++) {
        const idx = EFFORTS.indexOf(supported[i])
        if (idx === -1) continue
        const dist = Math.abs(idx - targetIdx)
        if (dist < bestDist) {
          best = supported[i]
          bestDist = dist
        }
      }
      return best
    }
  }
  return supported[supported.length - 1]
}
