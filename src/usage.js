// 账号配额：直接走 @agentclientprotocol/codex-acp 原生 ACP quota/status 与 quota/status_update。
// codex-acp 上报已用百分比 usedPercent (0..100) 与 ISO duration window (PT5H / P7D)，
// 这里统一归一化为与飞书 2.0 卡片一致的剩余比例 remaining (0..1) 与 window ('5h' | 'weekly' | ...)。

const CACHE_MS = 60_000
let cache = { at: 0, value: null }
let inflight = null

function pad(n) {
  return String(n).padStart(2, '0')
}

export function fmtReset(iso) {
  if (!iso) return ''
  const d = new Date(iso)
  if (Number.isNaN(d.getTime()) || d.getTime() <= 86_400_000) return ''
  const now = new Date()
  const hm = `${pad(d.getHours())}:${pad(d.getMinutes())}`
  const sameDay = d.toDateString() === now.toDateString()
  return sameDay ? `今天 ${hm}` : `${pad(d.getMonth() + 1)}-${pad(d.getDate())} ${hm}`
}

export function fmtPct(fraction) {
  const n = Number(fraction)
  if (!Number.isFinite(n)) return '-'
  const pct = n * 100
  if (pct >= 99.95) return '100%'
  return `${pct.toFixed(1)}%`
}

function fmtIntPct(fraction) {
  const n = Number(fraction)
  if (!Number.isFinite(n)) return ''
  return `${Math.max(0, Math.min(100, Math.round(n * 100)))}%`
}

// 将 ISO 8601 duration（如 PT5H / P7D / PT168H / P1D）规范为窗口键与展示名
export function normalizeWindow(rawWindow, meterId = '') {
  const w = String(rawWindow || '').trim().toUpperCase()
  if (w === 'PT5H' || w === '5H') return { window: '5h', label: '5 小时' }
  if (w === 'P7D' || w === 'PT168H' || w === 'P1W' || w === 'WEEKLY') return { window: 'weekly', label: '周额度' }
  const h = w.match(/^PT(\d+)H$/)
  if (h) {
    const hrs = Number(h[1])
    if (hrs === 5) return { window: '5h', label: '5 小时' }
    if (hrs === 168) return { window: 'weekly', label: '周额度' }
    return { window: `${hrs}h`, label: `${hrs} 小时` }
  }
  const d = w.match(/^P(\d+)D$/)
  if (d) {
    const days = Number(d[1])
    if (days === 7) return { window: 'weekly', label: '周额度' }
    return { window: `${days}d`, label: `${days} 天` }
  }
  if (meterId === 'primary') return { window: '5h', label: '主窗口' }
  if (meterId === 'secondary') return { window: 'weekly', label: '次窗口' }
  return { window: w.toLowerCase() || String(meterId || 'quota'), label: String(meterId || '额度') }
}

// 将 codex-acp quota/status (或 quota/status_update) 载荷规范为统一结构
export function normalizeAcpQuota(raw) {
  if (!raw || typeof raw !== 'object') return null
  const pools = Array.isArray(raw.pools) ? raw.pools : []
  if (!pools.length) return null

  const groups = []
  const extras = []

  for (const pool of pools) {
    if (!pool || typeof pool !== 'object') continue
    const poolId = String(pool.poolId || '').trim()
    const poolName = String(pool.label || poolId || 'Codex').trim()
    const meters = Array.isArray(pool.meters) ? pool.meters : []

    const buckets = []
    for (const m of meters) {
      if (!m || typeof m !== 'object') continue
      const meterId = String(m.meterId || '').trim()
      if (typeof m.usedPercent === 'number' && Number.isFinite(m.usedPercent)) {
        const used = Math.max(0, Math.min(100, m.usedPercent))
        const remaining = Math.max(0, Math.min(1, (100 - used) / 100))
        const { window, label } = normalizeWindow(m.window, meterId)
        buckets.push({
          id: meterId || window,
          name: label,
          window,
          remaining,
          usedPercent: used,
          reset: m.resetsAt || '',
          description: '',
        })
      } else if (m.remaining != null && Number.isFinite(Number(m.remaining))) {
        extras.push({
          poolId,
          poolName,
          meterId,
          remaining: Number(m.remaining),
          limit: m.limit != null ? Number(m.limit) : null,
          unit: m.unit || '',
        })
      } else if (m.used != null && m.limit != null && Number(m.limit) > 0) {
        const used = Number(m.used)
        const limit = Number(m.limit)
        const remaining = Math.max(0, Math.min(1, (limit - used) / limit))
        const { window, label } = normalizeWindow(m.window, meterId)
        buckets.push({
          id: meterId || window,
          name: label,
          window,
          remaining,
          reset: m.resetsAt || '',
          description: `${used}/${limit}${m.unit ? ` ${m.unit}` : ''}`,
        })
      }
    }

    if (buckets.length) {
      groups.push({
        id: poolId || poolName.toLowerCase(),
        name: poolName,
        description: '',
        buckets,
      })
    }
  }

  if (!groups.length && !extras.length) return null
  return {
    description: '',
    groups,
    extras,
  }
}

export const QUOTA_LOW_THRESHOLD = 0.15

export function peekQuotaCache() {
  return cache.value ? { value: cache.value, at: cache.at } : null
}

export function updateQuotaSnapshot(raw) {
  const parsed = normalizeAcpQuota(raw)
  if (parsed) {
    cache = { at: Date.now(), value: parsed }
  } else if (raw && Array.isArray(raw.pools) && raw.pools.length === 0) {
    cache = { at: 0, value: null }
  }
  return parsed
}

export function clearQuotaCache() {
  cache = { at: 0, value: null }
}

function pickGroupForModel(groups, modelId) {
  if (!Array.isArray(groups) || !groups.length) return null
  const mid = String(modelId || '').toLowerCase()
  if (mid) {
    const matched = groups.find((g) => {
      const key = `${g.id || ''} ${g.name || ''}`.toLowerCase()
      if (/spark/.test(mid) && /spark/.test(key)) return true
      if (/mini/.test(mid) && /mini/.test(key)) return true
      return false
    })
    if (matched) return matched
  }
  return groups.find((g) => /^codex$/i.test(String(g.id || g.name || ''))) || groups[0]
}

export function quotaHintForModel(quota, modelId, { threshold = QUOTA_LOW_THRESHOLD } = {}) {
  const groups = quota?.groups
  if (!Array.isArray(groups) || !groups.length) return null
  const cur = pickGroupForModel(groups, modelId)
  if (!cur) return null
  const other = groups.find((g) => g !== cur) || null

  const cur5h = (cur.buckets || []).find((b) => b.window === '5h') || cur.buckets?.[0]
  const curW = (cur.buckets || []).find((b) => b.window === 'weekly')
  const cur5hVal = cur5h?.remaining != null && Number.isFinite(Number(cur5h.remaining)) ? Number(cur5h.remaining) : null
  const curWVal = curW?.remaining != null && Number.isFinite(Number(curW.remaining)) ? Number(curW.remaining) : null
  const low5h = cur5hVal !== null && cur5hVal <= threshold
  const lowW = curWVal !== null && curWVal <= 0.1
  const low = low5h || lowW

  const curLabel = cur.name || 'Codex'
  const parts = []
  if (cur5hVal !== null) {
    const reset = fmtReset(cur5h.reset)
    parts.push(`${curLabel} ${cur5h.name || '5 小时'}剩余 ${fmtPct(cur5hVal)}${reset ? `（${reset} 恢复）` : ''}`)
  }
  if (lowW && curWVal !== null) {
    const reset = fmtReset(curW.reset)
    parts.push(`周额度剩余 ${fmtPct(curWVal)}${reset ? `（${reset} 恢复）` : ''}`)
  }
  if (other) {
    const o5 = (other.buckets || []).find((b) => b.window === '5h') || other.buckets?.[0]
    const oRemain = o5?.remaining != null && Number.isFinite(Number(o5.remaining)) ? Number(o5.remaining) : null
    if (oRemain !== null && oRemain > threshold) {
      parts.push(`另一池 ${other.name} 剩余 ${fmtPct(oRemain)}，可用 /model 切换`)
    }
  }
  return {
    groupKey: cur.id || 'codex',
    low,
    remaining5h: cur5hVal,
    remainingWeekly: curWVal,
    summary: parts.join('；'),
  }
}

// 绿头 Done 卡标题后缀（不带括号），如 "5h-59% wk-56%"；无有效配额返回空串
export function formatQuotaTag(quota, modelId) {
  const groups = quota?.groups
  if (!Array.isArray(groups) || !groups.length) return ''
  const cur = pickGroupForModel(groups, modelId)
  if (!cur) return ''
  const b5h = (cur.buckets || []).find((b) => b.window === '5h')
  const bW = (cur.buckets || []).find((b) => b.window === 'weekly')
  const p5h = b5h?.remaining != null ? fmtIntPct(b5h.remaining) : ''
  const pW = bW?.remaining != null ? fmtIntPct(bW.remaining) : ''
  const parts = []
  if (p5h) parts.push(`5h-${p5h}`)
  if (pW) parts.push(`wk-${pW}`)
  if (!parts.length && cur.buckets?.[0]?.remaining != null) {
    const b0 = cur.buckets[0]
    parts.push(`${b0.window}-${fmtIntPct(b0.remaining)}`)
  }
  return parts.join(' ')
}

export function fetchQuota({ acp, timeoutMs = 12_000, fresh = false } = {}) {
  const now = Date.now()
  if (!fresh && cache.value && now - cache.at < CACHE_MS) return Promise.resolve(cache.value)
  if (!acp || typeof acp.quotaStatus !== 'function') return Promise.resolve(cache.value)
  if (inflight) return inflight
  inflight = Promise.resolve()
    .then(() => acp.quotaStatus({ timeout: timeoutMs }))
    .then((raw) => updateQuotaSnapshot(raw))
    .catch(() => null)
    .finally(() => {
      inflight = null
    })
  return inflight
}
