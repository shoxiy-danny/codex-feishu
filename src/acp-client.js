// ACP 协议层：面向 @agentclientprotocol/codex-acp，在 AcpTransport 之上包语义化 API。
// 支持：
//   - 标准 ACP v1 会话生命周期（new / load / list / close / prompt / cancel / set_config_option / set_title）
//   - 原生配额 RPC（quota/status）与推送通知（quota/status_update）
//   - 原生认证（auth/status / authenticate / logout）与设备码 URL elicitation
//   - 跑中原生插话（_session/steering，含 idleBehavior: 'promptRequired' 宿主回退）
import { EventEmitter } from 'node:events'
import { AcpTransport } from './acp-transport.js'

export class AcpClient extends EventEmitter {
  #t
  #init = null
  #sessions = new Map()
  #authState = { state: 'unknown', label: '' }

  constructor(opts = {}) {
    super()
    this.#t = new AcpTransport(opts)
    this.#t.on('notification', (msg) => this.#onNotification(msg))
    this.#t.on('clientRequest', (msg) => this.emit('clientRequest', msg))
    this.#t.on('stderr', (d) => this.emit('stderr', d))
    this.#t.on('exit', (info) => {
      this.#sessions.clear()
      this.emit('exit', info)
    })
    this.#t.on('error', (err) => this.emit('error', err))
    this.#t.on('badline', (line) => this.emit('badline', line))
  }

  get transport() {
    return this.#t
  }

  get authState() {
    return { ...this.#authState }
  }

  start() {
    this.#t.start()
    return this
  }

  async initialize({
    clientCapabilities = {
      fs: { readTextFile: false, writeTextFile: false },
      terminal: false,
      elicitation: { form: {}, url: {} },
    },
    protocolVersion = 1,
  } = {}) {
    const res = await this.#t.request(
      'initialize',
      { protocolVersion, clientCapabilities },
      { timeout: 30000 },
    )
    this.#init = res
    return res
  }

  capabilities() {
    const caps = this.#init?.agentCapabilities || {}
    return {
      loadSession: !!caps.loadSession,
      image: !!caps.promptCapabilities?.image,
      audio: !!caps.promptCapabilities?.audio,
      embeddedContext: !!caps.promptCapabilities?.embeddedContext,
      quota: Boolean(caps.quota),
      authStatus: Boolean(caps.auth?.status),
      authLogout: Boolean(caps.auth?.logout),
      steering: Boolean(this.#init?._meta?.steering?.supported),
      setTitle: Boolean(caps.sessionCapabilities?.title),
      authMethods: (this.#init?.authMethods || []).map((m) => m.id),
      version: this.#init?.agentInfo?.version || null,
    }
  }

  async authStatus({ timeout = 10000 } = {}) {
    const res = await this.#t.request('auth/status', {}, { timeout })
    if (res?.state) {
      this.#authState = {
        ...this.#authState,
        state: res.state,
        ...(res.methodId ? { methodId: res.methodId } : {}),
        ...(res.label ? { label: res.label } : {}),
      }
    }
    return res
  }

  async authenticate(methodId = 'chat-gpt-device-code', { meta, timeout = 0 } = {}) {
    const params = { methodId, ...(meta ? { _meta: meta } : {}) }
    return this.#t.request('authenticate', params, { timeout })
  }

  async logout({ timeout = 15000 } = {}) {
    return this.#t.request('logout', {}, { timeout })
  }

  async quotaStatus({ timeout = 12000 } = {}) {
    return this.#t.request('quota/status', {}, { timeout })
  }

  // 不覆写 Codex 系统提示词，全局规则由 ~/.codex/AGENTS.md 原生提供。
  async newSession({ cwd = process.env.HOME, mcpServers = [] } = {}) {
    const res = await this.#t.request('session/new', { cwd, mcpServers }, { timeout: 60000 })
    const state = {
      sessionId: res.sessionId,
      cwd,
      models: res.models,
      modes: res.modes,
      configOptions: res.configOptions || [],
      title: res.title || '',
      commands: [],
    }
    this.#sessions.set(res.sessionId, state)
    this.emit('sessionNew', state)
    return state
  }

  async loadSession(sessionId, { cwd = process.env.HOME, mcpServers = [] } = {}) {
    const res = await this.#t.request('session/load', { sessionId, cwd, mcpServers }, { timeout: 60000 })
    const prev = this.#sessions.get(sessionId)
    const state = {
      sessionId,
      cwd,
      models: res?.models ?? prev?.models,
      modes: res?.modes ?? prev?.modes,
      configOptions: res?.configOptions ?? prev?.configOptions ?? [],
      title: res?.title ?? prev?.title ?? '',
      commands: prev?.commands || [],
      contextUsage: prev?.contextUsage || null,
      lastUsage: prev?.lastUsage || null,
    }
    this.#sessions.set(sessionId, state)
    return state
  }

  async listSessions({ cwd = process.env.HOME } = {}) {
    const res = await this.#t.request('session/list', { cwd }, { timeout: 30000 })
    return res?.sessions || res || []
  }

  async setTitle(sessionId, title) {
    const res = await this.#t.request('session/set_title', { sessionId, title }, { timeout: 15000 })
    const st = this.#sessions.get(sessionId)
    if (st) st.title = title
    return res
  }

  async prompt(sessionId, content, { timeout = 0 } = {}) {
    const prompt = Array.isArray(content)
      ? content
      : [{ type: 'text', text: String(content ?? '') }]
    const res = await this.#t.request(
      'session/prompt',
      { sessionId, prompt },
      { timeout },
    )
    const st = this.#sessions.get(sessionId)
    if (st && res?.usage) st.lastUsage = res.usage
    return res
  }

  // 跑中原生插话（_session/steering）：
  // 设 idleBehavior: 'promptRequired' 时，若当前已无可注入轮次，不另起无主轮，返回 promptRequired 交给宿主排队。
  async steer(sessionId, content, { idleBehavior = 'promptRequired', timeout = 15000 } = {}) {
    const prompt = Array.isArray(content)
      ? content
      : [{ type: 'text', text: String(content ?? '') }]
    return this.#t.request(
      '_session/steering',
      {
        sessionId,
        prompt,
        ...(idleBehavior ? { _meta: { steering: { idleBehavior } } } : {}),
      },
      { timeout },
    )
  }

  async setConfig(sessionId, configId, value) {
    const res = await this.#t.request(
      'session/set_config_option',
      { sessionId, configId, value },
      { timeout: 30000 },
    )
    const st = this.#sessions.get(sessionId)
    if (st && res) {
      if (res.models) st.models = res.models
      if (res.modes) st.modes = res.modes
      if (res.configOptions) st.configOptions = res.configOptions
    }
    return res
  }

  async setMode(sessionId, modeId) {
    const res = await this.#t.request('session/set_mode', { sessionId, modeId }, { timeout: 30000 })
    const st = this.#sessions.get(sessionId)
    if (st?.modes) st.modes = { ...st.modes, currentModeId: modeId }
    return res
  }

  // session/cancel 是单向通知，发完即返回
  async cancel(sessionId) {
    this.#t.notify('session/cancel', { sessionId })
    return { cancelled: true }
  }

  async closeSession(sessionId) {
    const r = await this.#t.request('session/close', { sessionId }, { timeout: 15000 }).catch(() => null)
    this.#sessions.delete(sessionId)
    return r
  }

  session(sessionId) {
    return this.#sessions.get(sessionId)
  }

  async waitForCommands(sessionId, { timeout = 3000 } = {}) {
    const st = this.#sessions.get(sessionId)
    if (!st) return []
    if (st.commands.length) return st.commands
    return new Promise((resolve) => {
      const timer = setTimeout(() => {
        this.off('update', onUpdate)
        resolve(st.commands)
      }, timeout)
      const onUpdate = ({ sessionId: sid, update }) => {
        if (sid === sessionId && update.sessionUpdate === 'available_commands_update') {
          clearTimeout(timer)
          this.off('update', onUpdate)
          resolve(st.commands)
        }
      }
      this.on('update', onUpdate)
    })
  }

  respond(id, result) {
    this.#t.respond(id, result)
  }

  respondError(id, code, message) {
    this.#t.respondError(id, code, message)
  }

  #onNotification(msg) {
    if (msg.method === 'quota/status_update') {
      this.emit('quotaUpdate', msg.params || {})
      return
    }
    if (msg.method === 'auth/status_update') {
      const p = msg.params || {}
      this.#authState = {
        ...this.#authState,
        state: p.state || this.#authState.state,
        ...(p.methodId ? { methodId: p.methodId } : {}),
      }
      this.emit('authUpdate', this.authState)
      return
    }
    if (msg.method === '_auth/status_update') {
      const st = msg.params?.authStatus || {}
      this.#authState = {
        ...this.#authState,
        kind: st.kind || '',
        label: st.label || '',
        ...(st.kind === 'none' ? { state: 'unauthenticated' } : {}),
        ...(st.kind && st.kind !== 'none' ? { state: 'authenticated' } : {}),
      }
      this.emit('authUpdate', this.authState)
      return
    }
    if (msg.method === 'elicitation/complete') {
      this.emit('elicitationComplete', msg.params || {})
      return
    }

    const u = msg.params?.update
    if (msg.method === 'session/update' && u) {
      const st = this.#sessions.get(msg.params.sessionId)
      if (u.sessionUpdate === 'available_commands_update') {
        if (st) st.commands = (u.availableCommands || []).map((c) => ({ name: c.name, description: c.description }))
      } else if (u.sessionUpdate === 'usage_update') {
        if (st) st.contextUsage = { used: u.used, size: u.size }
      } else if (u.sessionUpdate === 'config_option_update') {
        if (st && Array.isArray(u.configOptions)) st.configOptions = u.configOptions
      } else if (u.sessionUpdate === 'current_mode_update') {
        if (st && u.currentModeId) {
          if (st.modes) st.modes = { ...st.modes, currentModeId: u.currentModeId }
          const mOpt = st.configOptions?.find((c) => c.id === 'mode')
          if (mOpt) mOpt.currentValue = u.currentModeId
        }
      } else if (u.sessionUpdate === 'session_info_update') {
        if (st && typeof u.title === 'string' && u.title.trim()) st.title = u.title.trim()
      }
      this.emit('update', { sessionId: msg.params.sessionId, update: u })
      return
    }
    this.emit('notification', msg)
  }

  close() {
    this.#t.close()
  }
}

export function extractAutoReview(params) {
  if (!params || typeof params !== 'object') return null
  const hit =
    params._meta?.codex?.autoReview ??
    params.toolCall?._meta?.codex?.autoReview ??
    params._meta?.autoReview ??
    params.toolCall?._meta?.autoReview ??
    null
  if (hit == null || hit === false) return null
  return hit
}

export function formatAutoReviewReason(meta) {
  if (meta == null || meta === false) return ''
  const clean = (s) => String(s).replace(/[`\r\n]+/g, ' ').replace(/\s+/g, ' ').trim()
  if (typeof meta === 'string') return clean(meta).slice(0, 160)
  if (typeof meta !== 'object') return ''
  const keys = ['escalationReason', 'reason', 'escalationTrigger', 'trigger', 'rule', 'policy', 'source', 'decision', 'status']
  const parts = []
  const seen = new Set()
  for (const k of keys) {
    const v = meta[k]
    if (v == null || v === '' || typeof v === 'boolean') continue
    const text = clean(typeof v === 'object' ? JSON.stringify(v) : v)
    if (text && !seen.has(text)) {
      seen.add(text)
      parts.push(text)
    }
    if (parts.length >= 2) break
  }
  if (parts.length) return parts.join(' / ').slice(0, 160)
  try {
    const raw = clean(JSON.stringify(meta))
    return raw === '{}' ? '' : raw.slice(0, 160)
  } catch {
    return ''
  }
}
