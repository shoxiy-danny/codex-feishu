// 主入口：单 codex-acp 进程 + 多飞书 bot 并行接入（卡片 2.0 + 折叠进度卡 + 跑中插话 + 设备码登录 + 带遗言重启）。
// 一个 codex-acp 进程服务所有 bot 的所有会话；每个飞书 (appId, chatId) 组合键映射独立 Codex sessionId。
import { randomUUID } from 'node:crypto'
import { appendFileSync, mkdirSync, readFileSync } from 'node:fs'
import { join } from 'node:path'
import { loadConfig } from './config.js'
import { AcpClient, extractAutoReview, formatAutoReviewReason } from './acp-client.js'
import { LarkBridge } from './lark.js'
import {
  SessionStore,
  createSingleFlight,
  makeRouteKey,
  parseRouteKey,
} from './session.js'
import {
  errorCard,
  noticeCard,
  configCard,
  effortCard,
  approvalCard,
  sessionsCard,
  lockedCard,
  compactDoneCard,
  quotaCard,
  statusCard,
  loginCard,
  parseCardAction,
} from './cards.js'
import {
  fetchQuota,
  peekQuotaCache,
  updateQuotaSnapshot,
  clearQuotaCache,
  quotaHintForModel,
  formatQuotaTag,
} from './usage.js'
import {
  currentModelId,
  currentEffort,
  effortConfigId,
  modelName,
  modelNameById,
  modelAlias,
  modelAliasById,
  effortAlias,
  effortsFor,
  topEffortFor,
  flattenModelOptions,
  resolveTargetModel,
  resolveTargetEffort,
  parseModelOverride,
  EFFORT_LABEL,
} from './models.js'
import {
  classifyDanger,
  extractShellCommand,
  isMcpToolCall,
  pickPermissionOption,
} from './guard.js'
import { SingleInstance, reapOrphanCodexChildren } from './lock.js'
import { TranscribeMcpClient } from './transcribe.js'
import { imageBlock, inboxPath, isTextFile } from './inbound.js'
import { OutboundMcpServer, OutboundRouteMatcher } from './outbound-mcp.js'
import { createProgressTracker } from './progress.js'
import { createAskManager } from './ask.js'
import { takeContinueFile } from './continue-file.js'
import { createChatScheduler } from './turn-queue.js'

let cfg
try {
  cfg = loadConfig()
} catch (err) {
  console.error(`配置错误：${err?.message || err}`)
  process.exit(1)
}
const started = new Date()

if (!cfg.bots.length) {
  console.error('缺少 FEISHU_APP_ID / FEISHU_APP_SECRET，检查 .env')
  process.exit(1)
}

function pad2(n) {
  return String(n).padStart(2, '0')
}

function localDateStr(d = new Date()) {
  return `${d.getFullYear()}-${pad2(d.getMonth() + 1)}-${pad2(d.getDate())}`
}

function localDateTimeStr(d = new Date()) {
  return `${localDateStr(d)} ${pad2(d.getHours())}:${pad2(d.getMinutes())}`
}

mkdirSync(cfg.logDir, { recursive: true })
function log(...args) {
  const now = new Date()
  const line = `[${now.toISOString()}] ${args.join(' ')}\n`
  process.stdout.write(line)
  try {
    appendFileSync(join(cfg.logDir, `codex-bridge_${localDateStr(now)}.log`), line)
  } catch {}
}

// 单实例锁：systemd 保证一个单元一个主进程，锁文件防手工再跑第二份
const instance = new SingleInstance(join(cfg.logDir, 'bridge.lock'))
const got = instance.acquire()
if (!got.ok) {
  console.error(
    `已有桥在跑：pid=${got.holder?.pid} 启动于 ${got.holder?.startedAt}。不重复启动。`,
  )
  process.exit(1)
}

// 清理上一轮异常退出可能遗留的 PPID=1 孤儿 codex-acp（绝不碰其他进程或交互终端 codex）
reapOrphanCodexChildren(cfg.codexAcpBin, (m) => log(m))

// 多 bot 注册表：appId -> { index, appId, name, domain, isPrimary, lark }
const bots = new Map()
for (const b of cfg.bots) {
  bots.set(b.appId, {
    ...b,
    lark: new LarkBridge({ appId: b.appId, appSecret: b.appSecret, domain: b.domain || undefined }),
  })
}
const primaryAppId = cfg.bots[0].appId

function routeInfo(routeKey) {
  const { appId, chatId } = parseRouteKey(routeKey, primaryAppId)
  const bot = bots.get(appId) || null
  return { routeKey: makeRouteKey(appId, chatId), appId, chatId, bot, lark: bot?.lark || null }
}

function larkOf(routeKey) {
  return routeInfo(routeKey).lark
}

function chatIdOf(routeKey) {
  return parseRouteKey(routeKey, primaryAppId).chatId
}

function botLabel(appId) {
  const b = bots.get(appId)
  if (b) return b.name || b.lark?.botName || (bots.size > 1 ? `bot#${b.index}` : '') || appId.slice(-6)
  return appId ? `已停用(${appId.slice(-6)})` : ''
}

function logTag(routeKey) {
  const { appId, chatId } = parseRouteKey(routeKey, primaryAppId)
  return bots.size > 1 ? `${botLabel(appId)}:${chatId}` : chatId
}

const store = new SessionStore(cfg.stateFile, { primaryAppId })
const lastSender = new Map()
const modelManualEpoch = new Map()

function senderOf(routeKey) {
  return lastSender.get(routeKey) || store.get(routeKey)?.senderId || ''
}

function rememberSender(routeKey, openId) {
  if (!routeKey || !openId) return
  lastSender.set(routeKey, openId)
  if (store.get(routeKey)?.senderId !== openId) {
    store.patch(routeKey, { senderId: openId })
  }
}

function bumpModelEpoch(routeKey) {
  modelManualEpoch.set(routeKey, (modelManualEpoch.get(routeKey) || 0) + 1)
}

function resolveMcpRoute(chatId, ctx) {
  const appId = ctx?.appId || primaryAppId
  const bot = bots.get(appId)
  if (!bot) throw new Error(`未知飞书应用: ${appId}`)
  return { routeKey: makeRouteKey(appId, chatId), appId, chatId, bot, lark: bot.lark }
}

const outboundRouter = new OutboundRouteMatcher()

function activeOutboundRoutes() {
  const list = []
  for (const [rk, ts] of active) {
    if (!ts?.busy) continue
    const { appId, chatId } = parseRouteKey(rk, primaryAppId)
    if (chatId) list.push({ routeKey: rk, appId, chatId })
  }
  return list
}

const outboundMcp = new OutboundMcpServer({
  resolveRoute: ({ toolName, args }) => outboundRouter.resolveAsync({
    toolName,
    args,
    getActiveRoutes: activeOutboundRoutes,
  }),
  sendFile: (chatId, filePath, opts, ctx) => {
    const r = resolveMcpRoute(chatId, ctx)
    return r.lark.sendFile(r.chatId, filePath, opts)
  },
  renameSession: (chatId, title, ctx) => {
    const r = resolveMcpRoute(chatId, ctx)
    const clean = String(title || '').trim().slice(0, 60)
    if (!clean) throw new Error('标题不能为空')
    const rec = store.get(r.routeKey)
    if (rec?.sessionId) {
      store.setTitle(rec.sessionId, clean)
      if (acp.capabilities().setTitle) {
        void acp.setTitle(rec.sessionId, clean).catch(() => {})
      }
    }
    store.patch(r.routeKey, { title: clean })
    return `会话标题已改为「${clean}」`
  },
  buzzUser: async (chatId, text, ctx) => {
    const r = resolveMcpRoute(chatId, ctx)
    const openId = senderOf(r.routeKey)
    if (!openId) throw new Error('尚未记录用户 open_id，请先发一条消息')
    const res = await r.lark.buzz(r.chatId, openId, text)
    if (!res.ok) throw new Error(res.reason || '加急失败')
    return `已加急提醒：${text}`
  },
  log,
})

// 全局 ~/.codex/config.toml 中的 MCP 由 Codex 原生加载；
// 此处只附加 .env 中通过 MCP_SERVERS_JSON / MCP_SERVERS_FILE 配置的可选会话级 MCP。
const baseMcpServers = cfg.enableMcp ? [...(cfg.extraMcpServers || [])] : []

function mcpServersFor(routeKey) {
  const list = [...baseMcpServers]
  const { chatId } = parseRouteKey(routeKey, primaryAppId)
  if (outboundMcp.port && chatId) list.push(outboundMcp.mcpServer())
  return list
}

// ---------- ACP 客户端 ----------
let shuttingDown = false
let pendingLogin = null // { id, routeKey, appId, chatId, cardSent }

const acpEnv = {
  ...(cfg.codexMode ? { INITIAL_AGENT_MODE: cfg.codexMode } : {}),
  ...(cfg.codexPath ? { CODEX_PATH: cfg.codexPath } : {}),
}
const acp = new AcpClient({ bin: cfg.codexAcpBin, args: [], env: acpEnv })
acp.on('stderr', (d) => log('[codex-acp]', d.trim().slice(0, 300)))
acp.on('error', (e) => log('[codex-acp error]', e.message))
acp.on('quotaUpdate', (raw) => {
  updateQuotaSnapshot(raw)
})
acp.on('authUpdate', (st) => {
  log('[auth] 状态变更', JSON.stringify(st))
  if (st?.state === 'unauthenticated') {
    clearQuotaCache()
  } else if (st?.state === 'authenticated') {
    void fetchQuota({ acp, timeoutMs: 10_000, fresh: true }).catch(() => {})
  }
})
acp.on('exit', (info) => {
  log('[codex-acp] 进程退出', JSON.stringify(info))
  askManager.cancelAllRoutes('codex-acp 进程已断开')
  pendingLogin = null
  if (shuttingDown) return
  initDone = false
  sidToRoute.clear()
  setTimeout(() => {
    store.flush()
    process.exit(1)
  }, 1500)
})

const active = new Map()

function turnState(chatId) {
  let st = active.get(chatId)
  if (!st) {
    st = { busy: false, t0: 0, pending: new Map(), steer: null, promptGen: 0 }
    active.set(chatId, st)
  }
  return st
}

const progress = createProgressTracker({
  larkOf,
  chatIdOf,
  aliasOf: (routeKey) => {
    const rec = store.get(routeKey)
    const st = rec?.sessionId ? acp.session(rec.sessionId) : null
    return modelAlias(st)
  },
  effortOf: (routeKey) => {
    const rec = store.get(routeKey)
    const st = rec?.sessionId ? acp.session(rec.sessionId) : null
    return effortAlias(st)
  },
  contextPctOf: (routeKey) => {
    const rec = store.get(routeKey)
    const st = rec?.sessionId ? acp.session(rec.sessionId) : null
    const cu = st?.contextUsage
    if (!cu || !cu.size) return null
    return Math.max(0, Math.min(100, Math.round((cu.used / cu.size) * 100)))
  },
  debounceMs: cfg.progressDebounceMs,
  log,
})

const askManager = createAskManager({
  sendCard: (routeKey, card) => {
    const { chatId, lark: bridge } = routeInfo(routeKey)
    if (!bridge) throw new Error('未知飞书应用')
    return progress.afterSend(routeKey, () => bridge.sendCard(chatId, card))
  },
  editCard: (routeKey, messageId, card) => {
    const bridge = larkOf(routeKey)
    if (!bridge || !messageId) return
    return bridge.editCard(messageId, card)
  },
  buzz: (routeKey, openId, text) => {
    const { chatId, lark: bridge } = routeInfo(routeKey)
    if (!bridge) return
    return bridge.buzz(chatId, openId, text).then((r) => {
      if (!r.ok) log('[buzz] 提问提醒未生效', r.reason)
    })
  },
  senderOf,
  waitBuzzMs: cfg.waitBuzzMs,
  timeoutMs: cfg.askTimeoutMs,
  log: (tag, rk, ...rest) => log(tag, rk ? logTag(rk) : '', ...rest),
})

acp.on('update', ({ sessionId, update }) => {
  const routeKey = routeOf(sessionId)
  if (!routeKey) return
  const kind = update.sessionUpdate
  if (kind === 'agent_thought_chunk') {
    progress.onThoughtChunk(routeKey)
  } else if (kind === 'agent_message_chunk') {
    progress.onMessageChunk(routeKey, update.content?.text)
  } else if (kind === 'tool_call') {
    const { appId, chatId } = parseRouteKey(routeKey, primaryAppId)
    outboundRouter.recordToolCall({
      routeKey,
      appId,
      chatId,
      toolCallId: update?.toolCallId || update?.callId || '',
      rawName: update?.name || update?.kind || '',
      title: update?.title || '',
      args: update?.args || update?.rawInput || {},
    })
    progress.onToolCall(routeKey, update)
  } else if (kind === 'tool_call_update') {
    const { appId, chatId } = parseRouteKey(routeKey, primaryAppId)
    outboundRouter.recordToolCall({
      routeKey,
      appId,
      chatId,
      toolCallId: update?.toolCallId || update?.callId || '',
      rawName: update?.name || update?.kind || '',
      title: update?.title || '',
      args: update?.args || update?.rawInput || {},
      status: update?.status || '',
    })
    progress.onToolUpdate(routeKey, update)
  }
})

acp.on('clientRequest', (msg) => {
  handleClientRequest(msg).catch((err) => log('[clientRequest] 处理失败', err?.message || err))
})

function clearPendingTimers(item) {
  if (!item) return
  if (item.timeoutTimer) {
    clearTimeout(item.timeoutTimer)
    item.timeoutTimer = null
  }
  if (item.buzzTimer) {
    clearTimeout(item.buzzTimer)
    item.buzzTimer = null
  }
}

async function rejectAllPending(routeKey, reasonTitle = '已取消') {
  const askCancelled = askManager.cancelAll(routeKey, reasonTitle)
  const st = active.get(routeKey)
  if (!st?.pending?.size) return askCancelled
  const bridge = larkOf(routeKey)
  const items = [...st.pending.values()]
  st.pending.clear()
  for (const item of items) {
    clearPendingTimers(item)
    if (item.toolCallId) progress.onToolRejected(routeKey, item.toolCallId)
    const rejectId = pickPermissionOption(item.options, 'reject_once')
    acp.respond(item.msg.id, { outcome: { outcome: 'selected', optionId: rejectId } })
    if (item.cardMsgId && bridge) {
      void bridge.editCard(item.cardMsgId, lockedCard({
        title: reasonTitle,
        body: `\`${item.name || '工具'}\` 已拒绝。`,
        template: 'grey',
      })).catch(() => {})
    }
  }
  return items.length + askCancelled
}

function extractDeviceCode(message) {
  const m = String(message || '').match(/\b([A-Z0-9]{4,5}-[A-Z0-9]{4,5})\b/)
  return m ? m[1] : ''
}

async function handleClientRequest(msg) {
  // 1. 设备码登录 URL elicitation（不绑定 sessionId）
  if (msg.method === 'elicitation/create' && msg.params?.mode === 'url') {
    const login = pendingLogin
    if (!login) {
      acp.respond(msg.id, { action: 'cancel' })
      return
    }
    const { chatId, lark: bridge } = routeInfo(login.routeKey)
    if (!bridge) {
      acp.respond(msg.id, { action: 'cancel' })
      return
    }
    const url = String(msg.params?.url || 'https://auth.openai.com/codex/device')
    const message = String(msg.params?.message || '')
    const code = extractDeviceCode(message)
    log('[login] 收到设备码 URL elicitation', logTag(login.routeKey), url, code ? `code=${code}` : '')
    try {
      await bridge.sendCard(chatId, loginCard({ url, code, message }))
      login.cardSent = true
      acp.respond(msg.id, { action: 'accept' })
    } catch (err) {
      log('[login] 发送登录卡失败', err?.message || err)
      acp.respond(msg.id, { action: 'cancel' })
    }
    return
  }

  const sid = msg.params?.sessionId
  const routeKey = routeOf(sid)
  if (!routeKey) {
    acp.respondError(msg.id, -32000, '未知会话')
    return
  }
  const { chatId, lark: bridge } = routeInfo(routeKey)

  if (msg.method === 'session/request_permission') {
    const toolCall = msg.params?.toolCall || {}
    const options = Array.isArray(msg.params?.options) ? msg.params.options : []
    const name = toolCall.name || toolCall.kind || ''
    const args = toolCall.args || toolCall.rawInput || {}
    const command = extractShellCommand(args, toolCall.title)
    const toolCallId = String(toolCall.toolCallId || toolCall.callId || '')

    const { appId } = parseRouteKey(routeKey, primaryAppId)
    outboundRouter.recordToolCall({
      routeKey,
      appId,
      chatId,
      toolCallId,
      rawName: name,
      title: toolCall.title || '',
      args,
    })

    // MCP 工具（全局 MCP / feishu 出站 MCP）直接自动放行
    const isMcp = isMcpToolCall(toolCall)
    const danger = isMcp ? null : classifyDanger(name, args, { kind: toolCall.kind, title: toolCall.title })
    const autoReview = extractAutoReview(msg.params)
    if (autoReview) {
      let raw = ''
      try { raw = JSON.stringify(autoReview).slice(0, 400) } catch { raw = String(autoReview) }
      log('[autoReview]', logTag(routeKey), name || toolCall.title || '-', danger ? 'card' : 'allow', raw)
    }

    if (!danger) {
      const allowId = pickPermissionOption(options, 'allow_once')
      acp.respond(msg.id, { outcome: { outcome: 'selected', optionId: allowId } })
      return
    }
    if (!bridge) {
      const rejectId = pickPermissionOption(options, 'reject_once')
      acp.respond(msg.id, { outcome: { outcome: 'selected', optionId: rejectId } })
      return
    }

    const reqId = String(msg.id)
    const st = turnState(routeKey)
    const entry = {
      msg,
      options,
      name: name || toolCall.title || 'shell',
      command,
      args,
      toolCallId,
      cardMsgId: '',
      timeoutTimer: null,
      buzzTimer: null,
    }
    st.pending.set(reqId, entry)

    const card = approvalCard({
      title: '高危操作待确认',
      command: command || JSON.stringify(args).slice(0, 1500),
      cwd: args.cwd || acp.session(sid)?.cwd,
      requestId: reqId,
      toolName: name || toolCall.title,
      reason: String(danger),
      autoReviewReason: formatAutoReviewReason(autoReview),
    })
    const mid = await progress.afterSend(routeKey, () => bridge.sendCard(chatId, card))
    entry.cardMsgId = mid || ''

    if (cfg.waitBuzzMs > 0) {
      entry.buzzTimer = setTimeout(() => {
        if (!st.pending.has(reqId)) return
        const openId = senderOf(routeKey)
        if (!openId) return
        void bridge.buzz(chatId, openId, `高危操作等待确认：${entry.name || '命令'}`).then((r) => {
          if (!r.ok) log('[buzz] 审批提醒未生效', r.reason)
        }).catch(() => {})
      }, cfg.waitBuzzMs)
      entry.buzzTimer.unref?.()
    }

    if (cfg.approvalTimeoutMs > 0) {
      entry.timeoutTimer = setTimeout(() => {
        const cur = st.pending.get(reqId)
        if (!cur) return
        st.pending.delete(reqId)
        clearPendingTimers(cur)
        if (cur.toolCallId) progress.onToolRejected(routeKey, cur.toolCallId)
        const rejectId = pickPermissionOption(cur.options, 'reject_once')
        acp.respond(cur.msg.id, { outcome: { outcome: 'selected', optionId: rejectId } })
        log('[approval] 超时自动拒绝', logTag(routeKey), reqId, cur.name)
        if (cur.cardMsgId) {
          void bridge.editCard(cur.cardMsgId, lockedCard({
            title: '审批已超时',
            body: `\`${cur.name || '工具'}\` 超时未确认，已按默认拒绝。`,
            template: 'grey',
          })).catch(() => {})
        }
      }, cfg.approvalTimeoutMs)
      entry.timeoutTimer.unref?.()
    }

    log('[approval] 出卡', logTag(routeKey), mid, entry.name, danger)
    return
  }

  if (msg.method === 'elicitation/create') {
    if (msg.params?.mode !== 'form') {
      acp.respondError(msg.id, -32602, `不支持的 elicitation 模式: ${msg.params?.mode || '未指定'}`)
      return
    }
    if (!bridge) {
      acp.respond(msg.id, { action: 'cancel' })
      return
    }
    try {
      const context = progress.consumeAskContext(routeKey)
      const result = await askManager.handleElicitation(routeKey, msg.params, { context })
      acp.respond(msg.id, result)
    } catch (err) {
      log('[ask] 提问处理失败', logTag(routeKey), err?.message || err)
      acp.respond(msg.id, { action: 'cancel' })
    }
    return
  }

  if (msg.method === 'fs/read_text_file' || msg.method === 'fs/write_text_file') {
    acp.respondError(msg.id, -32601, '不支持 fs 代理')
    return
  }

  acp.respondError(msg.id, -32601, `未实现: ${msg.method}`)
}

const sidToRoute = new Map()
function routeOf(sessionId) {
  return sidToRoute.get(sessionId) || null
}

// ---------- 会话与认证管理 ----------
const bootFlight = createSingleFlight()
const sessionFlight = createSingleFlight()
let initDone = false

async function ensureCodex() {
  if (initDone) return
  return bootFlight.run('codex', async () => {
    if (initDone) return
    acp.start()
    const init = await acp.initialize()
    log('[codex-acp] initialize ok', init.agentInfo?.name, init.agentInfo?.version, JSON.stringify(acp.capabilities()))
    if (acp.capabilities().authStatus) {
      await acp.authStatus().catch((e) => log('[auth] 启动自检失败', e?.message || e))
      log('[auth] 初始状态', JSON.stringify(acp.authState))
    }
    initDone = true
  })
}

function isAuthRequiredError(err) {
  const code = Number(err?.code)
  const msg = String(err?.message || err || '')
  return code === -32000 || /authentication required|not logged in|unauthorized|401/i.test(msg)
}

function unauthGuideCard() {
  return noticeCard({
    title: 'Codex 尚未登录',
    template: 'orange',
    body: [
      '当前尚未登录 ChatGPT 账号，还不能开启 Codex 会话。',
      '',
      '订阅好后任选一种方式完成一次性授权：',
      '- **推荐**：直接在这里发 `/login`，获取设备码链接在手机/电脑浏览器一键完成',
      '- 或在主机终端运行：`./node_modules/.bin/codex login --device-auth`',
    ].join('\n'),
  })
}

// ---------- 并发上限 ----------
const MAX_CONCURRENT = Math.max(1, cfg.maxSessions || 3)
let running = 0
const waitQueue = []

async function withSlot(fn) {
  if (running >= MAX_CONCURRENT) {
    await new Promise((resolve) => waitQueue.push(resolve))
  }
  running += 1
  try {
    return await fn()
  } finally {
    running -= 1
    const next = waitQueue.shift()
    if (next) next()
  }
}

// ---------- 会话空闲回收 ----------
const IDLE_MS = Math.max(60_000, Number(cfg.idleMs || 30 * 60 * 1000))
const lastUsed = new Map()

function touch(chatId) {
  lastUsed.set(chatId, Date.now())
}

function isRouteBusy(routeKey) {
  const st = active.get(routeKey)
  return Boolean(st?.busy || st?.pending?.size || askManager.hasPending(routeKey) || scheduler.isBusy(routeKey))
}

async function reapIdleSessions() {
  const now = Date.now()
  for (const [sessionId, routeKey] of [...sidToRoute.entries()]) {
    if (sessionFlight.has(routeKey)) continue
    if (isRouteBusy(routeKey)) continue
    const used = lastUsed.get(routeKey) || 0
    if (now - used < IDLE_MS) continue
    try {
      await acp.closeSession(sessionId)
      sidToRoute.delete(sessionId)
      log('[reap] 空闲回收', logTag(routeKey), sessionId.slice(0, 8))
    } catch (err) {
      log('[reap] 回收失败', logTag(routeKey), err.message)
    }
  }
}

let reapTimer = null
function startIdleReaper() {
  if (reapTimer) return
  reapTimer = setInterval(() => {
    reapIdleSessions().catch((e) => log('[reap] 出错', e.message))
  }, Math.min(IDLE_MS, 5 * 60 * 1000))
  reapTimer.unref?.()
}

function saveSessionPrefs(routeKey, session) {
  if (!session) return
  const cur = store.get(routeKey)
  if (cur?.sessionId && cur.sessionId !== session.sessionId) return
  const eff = currentEffort(session) || null
  store.patch(routeKey, {
    model: currentModelId(session) || null,
    effort: eff,
    ...(eff ? { lastEffort: eff } : {}),
  })
}

function activeHolderOf(sessionId, selfRouteKey = '') {
  const sid = String(sessionId || '')
  if (!sid) return null
  const liveKey = sidToRoute.get(sid)
  if (liveKey && liveKey !== selfRouteKey) {
    const { appId } = parseRouteKey(liveKey, primaryAppId)
    if (bots.has(appId)) {
      return { routeKey: liveKey, appId, botName: botLabel(appId) || '其他窗口', busy: isRouteBusy(liveKey) }
    }
  }
  for (const rec of store.findBySessionId(sid, primaryAppId)) {
    if (rec.key === selfRouteKey) continue
    if (!bots.has(rec.appId)) continue
    return { routeKey: rec.key, appId: rec.appId, botName: botLabel(rec.appId) || '其他窗口', busy: isRouteBusy(rec.key) }
  }
  return null
}

function buildSessionMeta(selfRouteKey) {
  const owners = {}
  for (const rec of store.list(primaryAppId)) {
    if (!rec.sessionId || rec.key === selfRouteKey || !bots.has(rec.appId)) continue
    owners[rec.sessionId] = { botName: botLabel(rec.appId) || '其他窗口', busy: isRouteBusy(rec.key) }
  }
  for (const [sid, rk] of sidToRoute.entries()) {
    if (rk === selfRouteKey || owners[sid]) continue
    const { appId } = parseRouteKey(rk, primaryAppId)
    if (!bots.has(appId)) continue
    owners[sid] = { botName: botLabel(appId) || '其他窗口', busy: isRouteBusy(rk) }
  }
  const origins = {}
  if (bots.size > 1) {
    for (const [sid, appId] of Object.entries(store.originsSnapshot())) {
      const label = botLabel(appId)
      if (label) origins[sid] = label
    }
  }
  const titles = store.titlesSnapshot()
  return { owners, origins, titles }
}

async function getSession(routeKey, { prefs = null } = {}) {
  return sessionFlight.run(routeKey, async () => {
    await ensureCodex()
    const rec = store.get(routeKey)
    if (rec?.sessionId) {
      const holder = sidToRoute.get(rec.sessionId)
      const existing = acp.session(rec.sessionId)
      if (existing && (!holder || holder === routeKey)) {
        sidToRoute.set(rec.sessionId, routeKey)
        return existing
      }
      if (holder && holder !== routeKey) {
        log('[session] 会话正被其他窗口持有，开新会话', logTag(routeKey), rec.sessionId.slice(0, 8), 'holder=' + logTag(holder))
      } else {
        try {
          const st = await acp.loadSession(rec.sessionId, { cwd: cfg.codexCwd, mcpServers: mcpServersFor(routeKey) })
          sidToRoute.set(rec.sessionId, routeKey)
          await acp.waitForCommands(rec.sessionId, { timeout: 2000 })
          const savedEffort = rec.effort || rec.lastEffort || null
          const savedPrefs = (rec.model || savedEffort)
            ? { model: rec.model || null, effort: savedEffort }
            : null
          await applySessionDefaults(rec.sessionId, savedPrefs)
          const fresh = acp.session(rec.sessionId) || st
          saveSessionPrefs(routeKey, fresh)
          log('[session] 恢复成功', logTag(routeKey), rec.sessionId.slice(0, 8), currentModelId(fresh) || '-', currentEffort(fresh) || '不分档')
          return fresh
        } catch (err) {
          if (isAuthRequiredError(err)) throw err
          log('[session] 恢复失败，开新会话', logTag(routeKey), err.message)
        }
      }
    }
    const st = await acp.newSession({ cwd: cfg.codexCwd, mcpServers: mcpServersFor(routeKey) })
    await acp.waitForCommands(st.sessionId, { timeout: 2000 })
    const fallbackEffort = rec?.effort || rec?.lastEffort || null
    const effectivePrefs = prefs || ((rec?.model || fallbackEffort)
      ? { model: rec?.model || null, effort: fallbackEffort }
      : null)
    await applySessionDefaults(st.sessionId, effectivePrefs)
    const fresh = acp.session(st.sessionId) || st
    const curEffort = currentEffort(fresh) || null
    const lastEffort = curEffort || effectivePrefs?.effort || null
    sidToRoute.set(fresh.sessionId, routeKey)
    store.set(routeKey, {
      sessionId: fresh.sessionId,
      title: '',
      model: currentModelId(fresh) || null,
      effort: curEffort,
      ...(lastEffort ? { lastEffort } : {}),
      ...(senderOf(routeKey) ? { senderId: senderOf(routeKey) } : {}),
    })
    log('[session] 新建', logTag(routeKey), fresh.sessionId.slice(0, 8), currentModelId(fresh) || '-', currentEffort(fresh) || '不分档')
    return fresh
  })
}

function modelView(session) {
  const pick = (id) => session?.configOptions?.find((c) => c.id === id)?.currentValue
  const eff = currentEffort(session)
  return {
    model: modelName(session),
    effort: eff ? (EFFORT_LABEL[eff] || eff) : null,
    mode: pick('mode') || session?.modes?.currentModeId || null,
  }
}

function formatEffortText(session, view, effort, prevEffort = null) {
  if (!effort) return '强度：不分档'
  const label = view.effort || EFFORT_LABEL[effort] || effort
  const supported = effortsFor(session, currentModelId(session))
  if (prevEffort && prevEffort !== effort && !supported.includes(prevEffort)) {
    return `强度：**${label}**（原 ${EFFORT_LABEL[prevEffort] || prevEffort} 不支持，已切最相近）`
  }
  return `强度：**${label}**`
}

function pickPreferredMode(session) {
  const modeOpt = session?.configOptions?.find((c) => c.id === 'mode')
  const modeValues = flattenModelOptions(modeOpt?.options).map((o) => o.value)
  const availIds = modeValues.length
    ? modeValues
    : (session?.modes?.availableModes || []).map((m) => m.id)
  const candidates = [cfg.codexMode, 'permission-profile:full-guarded', 'agent-full-access'].filter(Boolean)
  for (const c of candidates) {
    if (availIds.includes(c)) return c
  }
  return null
}

async function applySessionDefaults(sessionId, prefs = null) {
  let st = acp.session(sessionId)
  if (!st) return

  const desiredMode = pickPreferredMode(st)
  const curMode = st.configOptions?.find((c) => c.id === 'mode')?.currentValue || st.modes?.currentModeId
  if (desiredMode && curMode !== desiredMode) {
    try {
      await acp.setConfig(sessionId, 'mode', desiredMode)
      log('[config] 默认模式 →', desiredMode)
    } catch (err) {
      await acp.setMode(sessionId, desiredMode).catch((e2) => {
        log('[config] 默认模式失败', desiredMode, err.message, e2.message)
      })
    }
    st = acp.session(sessionId) || st
  }

  if (prefs?.model) {
    const plan = resolveTargetModel(st, prefs.model)
    if (plan.needSet && plan.targetModel) {
      try {
        await acp.setConfig(sessionId, 'model', plan.targetModel)
        log('[config] 继承模型 →', plan.targetModel)
      } catch (err) {
        log('[config] 继承模型失败，保留默认', plan.targetModel, err.message)
      }
    }
    st = acp.session(sessionId) || st
  }

  const targetModel = currentModelId(st)
  const want = resolveTargetEffort(st, targetModel, prefs?.effort)
  const effCfgId = effortConfigId(st)
  const cur = currentEffort(st)
  if (want && cur !== want) {
    try {
      await acp.setConfig(sessionId, effCfgId, want)
      const reason = !prefs?.effort
        ? '默认强度 →'
        : want === prefs.effort
          ? '继承强度 →'
          : `相近强度(${prefs.effort}→${want}) →`
      log('[config]', reason, want)
    } catch (err) {
      log('[config] 设置强度失败', want, err.message)
    }
  }
}

// ---------- 配额与低额提醒 ----------
const QUOTA_BG_INTERVAL_MS = 10 * 60_000
const QUOTA_WARN_COOLDOWN_MS = 30 * 60_000
let lastBgQuotaAt = 0
const lastQuotaWarnAt = new Map()

async function quotaHintOnError(modelId) {
  try {
    const quota = await fetchQuota({ acp, timeoutMs: 8000 })
    return quotaHintForModel(quota, modelId)?.summary || ''
  } catch {
    return ''
  }
}

function warnLowQuotaFromSnapshot(routeKey, modelId, quota) {
  if (!routeKey || !modelId || !quota) return
  const { chatId, lark: bridge } = routeInfo(routeKey)
  if (!bridge) return
  const hint = quotaHintForModel(quota, modelId)
  if (!hint?.low || !hint.summary) return
  const key = `${routeKey}:${hint.groupKey}`
  const prev = lastQuotaWarnAt.get(key) || 0
  if (Date.now() - prev < QUOTA_WARN_COOLDOWN_MS) return
  lastQuotaWarnAt.set(key, Date.now())
  void bridge.sendCard(chatId, noticeCard({
    title: '配额偏低提醒',
    template: 'orange',
    body: hint.summary,
  })).catch(() => {})
}

function refreshQuotaAfterTurn(routeKey, modelId, { finalCard = null, initialTag = '', checkLowQuota = false } = {}) {
  if (!finalCard?.msgId && !checkLowQuota) return
  const bridge = larkOf(routeKey)
  void fetchQuota({ acp, timeoutMs: 10_000, fresh: true })
    .then((quota) => {
      if (!quota) return
      lastBgQuotaAt = Date.now()
      if (finalCard?.msgId && bridge) {
        const freshTag = formatQuotaTag(quota, modelId)
        if (freshTag && freshTag !== initialTag) {
          const nextAlias = `${finalCard.alias} · ${freshTag}`
          void bridge.finalizeCard(finalCard.msgId, finalCard.text, nextAlias).catch((err) => {
            log('[quota] 回填绿头额度失败', logTag(routeKey), err?.message || err)
          })
        }
      }
      if (checkLowQuota) warnLowQuotaFromSnapshot(routeKey, modelId, quota)
    })
    .catch(() => {})
}

function maybeWarnLowQuota(routeKey, modelId) {
  if (!routeKey || !modelId) return
  const now = Date.now()
  const cached = peekQuotaCache()
  const needFetch = !cached || (now - lastBgQuotaAt >= QUOTA_BG_INTERVAL_MS)
  if (needFetch) lastBgQuotaAt = now
  const job = needFetch
    ? fetchQuota({ acp, timeoutMs: 10_000 })
    : Promise.resolve(cached.value)
  void job.then((quota) => warnLowQuotaFromSnapshot(routeKey, modelId, quota)).catch(() => {})
}

function buildPromptBlocks(text, extraBlocks = []) {
  const blocks = []
  if (text) blocks.push({ type: 'text', text })
  if (extraBlocks.length) blocks.push(...extraBlocks)
  return blocks
}

function isSlashCommandText(text) {
  return /^\/[a-z][a-z0-9_-]*(?:\s|$)/i.test(String(text || '').trim())
}

function canSteerRoute(routeKey, item) {
  if (item?.override || item?.standalone) return false
  const ts = active.get(routeKey)
  if (!ts?.steer) return false
  if (ts.pending?.size > 0 || askManager.hasPending(routeKey)) return false
  return true
}

function steerRoute(routeKey, batch) {
  const ts = active.get(routeKey)
  if (!ts?.steer) return false
  if (ts.pending?.size > 0 || askManager.hasPending(routeKey)) return false
  const blocks = buildPromptBlocks(batch?.text, batch?.blocks)
  if (!blocks.length) return false
  return ts.steer(blocks, batch)
}

const scheduler = createChatScheduler({
  burstWaitMs: cfg.burstWaitMs,
  onDispatch: (routeKey, batch) => runTurn(routeKey, batch),
  canSteer: canSteerRoute,
  onSteer: steerRoute,
  onQueued: (routeKey, size, item) => {
    if (size !== 1) return
    const { chatId, lark: bridge } = routeInfo(routeKey)
    if (!bridge) return
    const tag = item?.override ? `（将临时切 ${item.override.alias} 执行）` : ''
    void bridge.sendText(chatId, `已加入排队，当前轮结束后自动接着处理${tag}（/stop 可一并取消）`).catch(() => {})
  },
})

// ---------- 消息处理 ----------
async function onMessage(appId, msg) {
  const { chatId, text, messageId, chatType, messageType, senderId, parentId } = msg
  const routeKey = makeRouteKey(appId, chatId)
  const bridge = bots.get(appId)?.lark
  if (!bridge) return
  log('[inbound]', `chat=${logTag(routeKey)}`, `type=${chatType}`, `kind=${messageType}`, `msg=${messageId}`, `len=${String(text || '').length}`)

  if (chatType !== 'p2p') {
    const mentioned = (msg.mentions || []).some((m) => m.id?.open_id && m.id.open_id === bridge.botOpenId)
    if (!mentioned) return
  }

  if (senderId) rememberSender(routeKey, senderId)

  let body = text.trim()
  if (chatType !== 'p2p') {
    body = body.replace(/@_user_\d+/g, '').trim()
  }

  const hasRawAttachment = (messageType !== 'text' && messageType !== 'post')
    || Boolean(msg.extraImages?.length)
    || Boolean(msg.extraFiles?.length)
  const ackEmoji = body.toLowerCase() === '/stop' ? 'OK' : 'THUMBSUP'
  let reacted = false
  const reactOnce = (emoji = ackEmoji) => {
    if (reacted) return
    reacted = true
    void bridge.react(messageId, emoji)
  }

  const curRec = store.get(routeKey)
  const curSession = curRec?.sessionId ? acp.session(curRec.sessionId) : null
  const override = parseModelOverride(body, curSession)
  if (override) {
    reactOnce()
    if (!override.body && !hasRawAttachment) {
      await bridge.sendText(
        chatId,
        `用法：/${override.alias} <任务内容>（只在本轮临时使用 ${modelNameById(override.modelId, curSession)} 最高档，跑完自动切回原模型）`,
      )
      return
    }
    body = override.body
  } else {
    const pureText = (messageType === 'text' || messageType === 'post') && !hasRawAttachment
    if (pureText && body.startsWith('/')) {
      reactOnce()
      const ok = await handleCommand(routeKey, body)
      if (ok) return
    }
    if (pureText && body && askManager.hasPending(routeKey)) {
      if (askManager.answerText(routeKey, body)) {
        reactOnce('OK')
        return
      }
    }
  }

  let attach
  try {
    attach = await collectAttachments(routeKey, msg)
  } catch (err) {
    log('[inbound] 附件处理失败', logTag(routeKey), err.message)
    await bridge.sendCard(chatId, errorCard({ title: '附件没接住', body: friendlyError(err) }))
    return
  }

  if (parentId) {
    const quoted = await bridge.getMessageText(parentId)
    if (quoted) {
      const prefix = `[引用消息]\n> ${quoted.replace(/\n/g, '\n> ')}`
      body = body ? `${prefix}\n\n${body}` : prefix
    }
  }

  if (!body && !attach?.blocks?.length) {
    if (messageType && messageType !== 'text') {
      await bridge.sendText(chatId, `这条 ${messageType} 消息暂时处理不了`)
    }
    return
  }

  reactOnce()
  scheduler.enqueue(routeKey, {
    text: body,
    blocks: attach?.blocks || [],
    override: override ? { alias: override.alias, modelId: override.modelId } : null,
    standalone: !override && !hasRawAttachment && isSlashCommandText(body),
    hasAttachment: hasRawAttachment,
    isUserTurn: true,
  })
}

async function collectAttachments(routeKey, msg) {
  const { messageId, messageType, content = {}, extraImages = [], extraFiles = [] } = msg
  const bridge = larkOf(routeKey)
  const blocks = []
  const notes = []

  const grab = async (fileKey, type, name, fallbackExt) => {
    const dest = inboxPath(cfg.inboxDir, messageId, name, fallbackExt, routeKey)
    await bridge.downloadResource(messageId, fileKey, type, dest)
    return dest
  }

  const handleFile = async (fileKey, rawName) => {
    const name = rawName || 'file'
    const dest = await grab(fileKey, 'file', name)
    if (isTextFile(name)) {
      const buf = readFileSync(dest)
      if (buf.length <= 512 * 1024) {
        blocks.push({ type: 'text', text: `[文件 ${name}]\n\`\`\`\n${buf.toString('utf8')}\n\`\`\`` })
      } else {
        notes.push(`用户发来文件：${dest}（${name}，超过 512KB 未内联）`)
      }
    } else {
      notes.push(`用户发来文件：${dest}（${name}）`)
    }
  }

  if (messageType === 'image' && content.image_key) {
    const dest = await grab(content.image_key, 'image', 'image', '.png')
    blocks.push(imageBlock(readFileSync(dest)))
  }

  for (const key of extraImages) {
    if (!key) continue
    const dest = await grab(key, 'image', 'image', '.png')
    blocks.push(imageBlock(readFileSync(dest)))
  }

  for (const f of extraFiles) {
    if (!f?.fileKey) continue
    await handleFile(f.fileKey, f.name)
  }

  if (messageType === 'file' && content.file_key) {
    await handleFile(content.file_key, content.file_name)
  }

  if (messageType === 'audio' && content.file_key) {
    const dest = await grab(content.file_key, 'file', 'voice', '.opus')
    if (cfg.transcribeMcpUrl) {
      const text = await transcribe(dest)
      if (text) {
        blocks.unshift({ type: 'text', text: `[语音转写]\n${text}` })
      } else {
        notes.push(`用户发来语音，转写为空，文件在 ${dest}`)
      }
    } else {
      notes.push(`用户发来语音（未配置 TRANSCRIBE_MCP_URL，未自动转写），文件在 ${dest}`)
    }
  }

  if (messageType === 'media' && content.file_key) {
    const dest = await grab(content.file_key, 'file', content.file_name || 'media', '.mp4')
    notes.push(`用户发来视频：${dest}（${content.duration || 0}ms）`)
  }

  if (notes.length) blocks.push({ type: 'text', text: notes.join('\n') })
  if (!blocks.length) return null
  return { blocks }
}

async function transcribe(path) {
  if (!cfg.transcribeMcpUrl) return ''
  try {
    const c = new TranscribeMcpClient({
      url: cfg.transcribeMcpUrl,
      token: cfg.transcribeMcpToken,
      toolName: cfg.transcribeMcpTool,
    })
    return await c.transcribe(path)
  } catch (err) {
    log('[inbound] 语音转写失败', err.message)
    return ''
  }
}

async function runTurn(routeKey, batch) {
  const { chatId, lark: bridge } = routeInfo(routeKey)
  if (!bridge) return
  const { text = '', blocks: extraBlocks = [], override = null, isUserTurn = true } = typeof batch === 'string'
    ? { text: batch }
    : (batch || {})

  if (acp.authState?.state === 'unauthenticated') {
    await bridge.sendCard(chatId, unauthGuideCard())
    return
  }

  let st
  try {
    st = await getSession(routeKey)
  } catch (err) {
    log('[turn] 建会话失败', logTag(routeKey), err.message)
    if (isAuthRequiredError(err)) {
      await bridge.sendCard(chatId, unauthGuideCard())
    } else {
      await bridge.sendCard(chatId, errorCard({ title: '会话建立失败', body: friendlyError(err) }))
    }
    return
  }

  const ts = turnState(routeKey)
  ts.t0 = Date.now()
  ts.busy = true
  touch(routeKey)

  if (running >= MAX_CONCURRENT) {
    await bridge.sendCard(chatId, lockedCard({
      title: '已排队',
      body: '前面还有任务在跑，轮到你立刻开始。',
      template: 'grey',
    })).catch(() => {})
  }

  let activeModelId = currentModelId(st)
  try {
    await withSlot(async () => {
      const sid = st.sessionId
      let restoreInfo = null

      try {
        if (override?.modelId) {
          const freshBefore = acp.session(sid) || st
          const prevModel = currentModelId(freshBefore)
          const prevEffort = currentEffort(freshBefore)
          const startEpoch = modelManualEpoch.get(routeKey) || 0
          restoreInfo = { sid, prevModel, prevEffort, startEpoch }
          try {
            if (override.modelId !== prevModel) {
              await acp.setConfig(sid, 'model', override.modelId)
            }
            const afterModel = acp.session(sid) || freshBefore
            const wantTop = topEffortFor(afterModel, override.modelId)
            if (wantTop && currentEffort(afterModel) !== wantTop) {
              await acp.setConfig(sid, effortConfigId(afterModel), wantTop)
            }
            activeModelId = currentModelId(acp.session(sid)) || override.modelId
            log('[override] 单轮临时切换 →', logTag(routeKey), override.modelId, wantTop || '不分档')
          } catch (err) {
            log('[override] 临时切模型失败，中止本轮', logTag(routeKey), override.modelId, err.message)
            throw new Error(`临时切换到 ${modelNameById(override.modelId, freshBefore)} 失败：${err.message}`)
          }
        }

        const isCompact = /^\/compact(?:\s|$)/i.test(String(text || '').trim())
        const beforeUsage = isCompact && acp.session(sid)?.contextUsage
          ? { ...acp.session(sid).contextUsage }
          : null
        const turn = progress.onTurnStart(
          routeKey,
          isCompact ? { label: 'compacting', detail: '压缩上下文' } : undefined,
        )
        const blocks = buildPromptBlocks(text, extraBlocks)
        let currentGen = ++ts.promptGen
        let currentPromise = acp.prompt(sid, blocks, { timeout: 0 })
        let steerCount = 0

        if (!isCompact) {
          if (acp.capabilities().steering) {
            // codex-acp 原生 _session/steering：注入成功则原 session/prompt 持续跑到总收口；
            // 若返回 promptRequired（轮刚好结束），无损回退到 scheduler.requeue，绝不丢消息。
            ts.steer = (steerBlocks, rawBatch) => {
              steerCount += 1
              touch(routeKey)
              log('[steer] _session/steering', logTag(routeKey), `count=${steerCount}`, `blocks=${steerBlocks.length}`)
              void acp.steer(sid, steerBlocks, { idleBehavior: 'promptRequired' })
                .then((r) => {
                  if (r?.outcome === 'injected') {
                    progress.onSteer(routeKey)
                    log('[steer] 已注入当前轮', logTag(routeKey))
                    return
                  }
                  log('[steer] 回退排队', logTag(routeKey), `outcome=${r?.outcome || 'unknown'}`, r?.reason || '')
                  scheduler.requeue(routeKey, rawBatch)
                })
                .catch((err) => {
                  log('[steer] 注入失败，回退排队', logTag(routeKey), err?.message || err)
                  scheduler.requeue(routeKey, rawBatch)
                })
              return true
            }
          } else {
            ts.steer = (steerBlocks) => {
              const prev = currentPromise
              void prev.catch((err) => log('[steer] 被接管的旧 prompt 异常', logTag(routeKey), err?.message || err))
              currentGen = ++ts.promptGen
              steerCount += 1
              progress.onSteer(routeKey)
              touch(routeKey)
              currentPromise = acp.prompt(sid, steerBlocks, { timeout: 0 })
              return true
            }
          }
        }

        let res
        try {
          while (true) {
            const watchedGen = currentGen
            const watchedPromise = currentPromise
            try {
              res = await watchedPromise
            } catch (err) {
              if (currentGen !== watchedGen) continue
              throw err
            }
            if (currentGen !== watchedGen) continue
            ts.steer = null
            break
          }
        } finally {
          ts.steer = null
        }
        const elapsedMs = Date.now() - ts.t0
        const elapsed = (elapsedMs / 1000).toFixed(1)

        if (res?.stopReason === 'cancelled') {
          await progress.onTurnCancel(routeKey, lockedCard({
            title: '已停止',
            body: '本轮已中断。',
            template: 'grey',
          }))
          log('[turn] 已取消', logTag(routeKey), `${elapsed}s`)
          return
        }

        const cachedQuotaTag = formatQuotaTag(peekQuotaCache()?.value, activeModelId)
        const endRes = await progress.onTurnEnd(routeKey, { turn, finalTag: cachedQuotaTag })
        if (!endRes.hasProse && !endRes.hadTools) {
          if (isCompact) {
            const afterUsage = acp.session(sid)?.contextUsage || null
            await progress.afterSend(routeKey, () => bridge.sendCard(chatId, compactDoneCard({
              elapsedSec: elapsed,
              beforeUsage,
              afterUsage,
            })))
          } else {
            await progress.afterSend(routeKey, () => bridge.sendTextCard(chatId, '_（无文本输出）_'))
          }
        }
        log('[turn] 完成', logTag(routeKey), `${elapsed}s`, res?.stopReason)

        if (isUserTurn && cfg.longBuzzMs > 0 && elapsedMs >= cfg.longBuzzMs) {
          const openId = senderOf(routeKey)
          if (openId) {
            const mins = Math.max(1, Math.round(elapsedMs / 60_000))
            void bridge.buzz(chatId, openId, `跑完了，用时 ${mins} 分钟`).then((r) => {
              if (!r.ok) log('[buzz] 长任务提醒未生效', r.reason)
            }).catch(() => {})
          }
        }

        if (endRes.finalCard?.msgId) {
          refreshQuotaAfterTurn(routeKey, activeModelId, {
            finalCard: endRes.finalCard,
            initialTag: cachedQuotaTag,
            checkLowQuota: isUserTurn,
          })
        } else if (isUserTurn) {
          maybeWarnLowQuota(routeKey, activeModelId)
        }
      } finally {
        if (restoreInfo) {
          const { sid: targetSid, prevModel, prevEffort, startEpoch } = restoreInfo
          const stillAlive = Boolean(acp.session(targetSid))
          const untouched = (modelManualEpoch.get(routeKey) || 0) === startEpoch
          if (stillAlive && untouched && prevModel) {
            try {
              if (currentModelId(acp.session(targetSid)) !== prevModel) {
                await acp.setConfig(targetSid, 'model', prevModel)
              }
              const freshAfter = acp.session(targetSid)
              const curEff = currentEffort(freshAfter)
              if (prevEffort && curEff !== prevEffort) {
                await acp.setConfig(targetSid, effortConfigId(freshAfter), prevEffort)
              }
              log('[override] 已恢复原模型 →', logTag(routeKey), prevModel, prevEffort || '不分档')
            } catch (err) {
              log('[override] 恢复原模型失败', logTag(routeKey), err.message)
            }
          }
        }
      }
    })
  } catch (err) {
    log('[turn] 失败', logTag(routeKey), err.message)
    if (isAuthRequiredError(err)) {
      await progress.onTurnError(routeKey, unauthGuideCard())
    } else {
      let errBody = friendlyError(err)
      if (Number(err?.code) === -32003 || /rate|429|quota|exceeded|limit/i.test(String(err?.message || ''))) {
        const hint = await quotaHintOnError(activeModelId)
        if (hint) errBody = `${errBody}\n\n${hint}`
      }
      await progress.onTurnError(routeKey, errorCard({ body: errBody }))
    }
  } finally {
    await rejectAllPending(routeKey, '本轮已结束')
    ts.busy = false
    touch(routeKey)
  }
}

function friendlyError(err) {
  const msg = String(err?.message || err || '')
  const code = err?.code
  if (code === 'ETIMEDOUT' || /timeout|超时/i.test(msg)) {
    return '等太久了，Codex 没在限时内返回。可以先 /stop，或换个说法再试。'
  }
  if (/codex-acp 进程退出|EPIPE|ECONNRESET|write after end/i.test(msg)) {
    return 'codex-acp 子进程断了，桥会自动拉起。稍等十几秒再发一次。'
  }
  if (isAuthRequiredError(err) || /token/i.test(msg)) {
    return 'Codex 尚未登录或登录态已失效，请发送 `/login` 完成 ChatGPT 授权。'
  }
  if (Number(code) === -32003 || /rate|429|quota|exceeded|usage_limit/i.test(msg)) {
    return '触到配额或限流了，等一会儿再试（可发 `/usage` 查看恢复时间）。'
  }
  return msg || '未知错误'
}

// 交互卡生命周期管理
const cfgCards = new Map()
const sessionPickers = new Map()

function pruneSessionPickers() {
  const cutoff = Date.now() - 15 * 60_000
  for (const [k, v] of sessionPickers) {
    if (v.ts < cutoff) sessionPickers.delete(k)
  }
}

function takeCfgCard(routeKey) {
  const rec = cfgCards.get(routeKey)
  if (!rec) return ''
  if (rec.timer) clearTimeout(rec.timer)
  cfgCards.delete(routeKey)
  return rec.msgId || ''
}

async function sendCfgCard(routeKey, card) {
  const { chatId, lark: bridge } = routeInfo(routeKey)
  if (!bridge) return ''
  const prev = takeCfgCard(routeKey)
  if (prev) {
    await bridge.editCard(prev, lockedCard({
      title: '已换新卡',
      body: '这张不用了，看下面那张。',
    })).catch(() => {})
  }
  const id = await bridge.sendCard(chatId, card)
  if (id) {
    let timer = null
    if (cfg.cardTtlMs > 0) {
      timer = setTimeout(() => {
        const cur = cfgCards.get(routeKey)
        if (!cur || cur.msgId !== id) return
        cfgCards.delete(routeKey)
        void bridge.editCard(id, lockedCard({
          title: '卡片已过期',
          body: '请重发命令获取新卡片。',
          template: 'grey',
        })).catch(() => {})
      }, cfg.cardTtlMs)
      timer.unref?.()
    }
    cfgCards.set(routeKey, { msgId: id, timer })
  }
  return id
}

function collapseCfgCard(routeKey, cardMsgId, locked) {
  const bridge = larkOf(routeKey)
  const target = takeCfgCard(routeKey) || cardMsgId
  if (!target || !bridge) return
  setTimeout(() => {
    bridge.editCard(target, locked).catch(() => {})
  }, 1500)
}

async function handleCommand(routeKey, raw) {
  const { appId, chatId, lark: bridge } = routeInfo(routeKey)
  if (!bridge) return true
  const [cmdRaw, ...restParts] = raw.split(/\s+/)
  const arg = restParts.join(' ').trim()
  const cmd = cmdRaw.slice(1).toLowerCase()

  if (cmd === 'help') {
    await bridge.sendCard(chatId, noticeCard({
      title: '可用命令',
      template: 'blue',
      body: [
        '`/login` 飞书内发起 ChatGPT 设备码登录',
        '`/logout` 退出当前 Codex 登录态',
        '`/model` 切模型',
        '`/effort` 切思考强度（按当前模型给可选档位）',
        '`/<模型别名> 任务` 单轮临时换模型最高档（如 `/c54 审方案`，跑完自动切回）',
        '`/clear` 换新会话（继承当前模型与强度）',
        '`/status` 看当前状态、登录态与主机水位',
        '`/stop` 停当前这一轮并清空排队（跑中发普通消息默认直接插话引导）',
        '`/usage` 看订阅配额与上下文占用',
        '`/resume`（或 `/sessions`）列出历史会话（支持翻页），点一条切回去',
        '`/rename 名字` 改会话标题',
        '',
        'Codex 自带命令与自定义 Skills 直接透传：`/compact` `/review` `/skills` `/mcp` 等',
      ].join('\n'),
    }))
    return true
  }

  if (cmd === 'login') {
    await ensureCodex()
    const status = await acp.authStatus().catch(() => acp.authState)
    if (status?.state === 'authenticated') {
      await bridge.sendCard(chatId, lockedCard({
        title: '已登录',
        body: 'Codex 当前已处于登录状态，可以直接发送消息（如需切换账号请先 `/logout`）。',
        template: 'green',
      }))
      return true
    }
    const loginToken = randomUUID()
    pendingLogin = { id: loginToken, routeKey, appId, chatId, cardSent: false }
    log('[login] 发起设备码登录', logTag(routeKey))
    void acp.authenticate('chat-gpt-device-code', { timeout: 0 })
      .then(async () => {
        if (pendingLogin?.id === loginToken) pendingLogin = null
        await acp.authStatus().catch(() => null)
        void fetchQuota({ acp, timeoutMs: 10_000, fresh: true }).catch(() => {})
        log('[login] 授权成功', logTag(routeKey))
        await bridge.sendCard(chatId, lockedCard({
          title: 'Codex 登录成功',
          body: '已连接到你的 ChatGPT 订阅账号，现在可以直接对话，或发送 `/model` / `/usage` 查看模型与额度。',
          template: 'green',
        })).catch(() => {})
      })
      .catch(async (err) => {
        const isCurrent = pendingLogin?.id === loginToken
        if (isCurrent) pendingLogin = null
        log('[login] 授权未完成', logTag(routeKey), err?.message || err)
        if (!isCurrent) return
        await bridge.sendCard(chatId, errorCard({
          title: '登录未完成',
          body: `${err?.message || '授权超时或已取消'}。需要时可重新发送 \`/login\`。`,
        })).catch(() => {})
      })
    return true
  }

  if (cmd === 'logout') {
    await ensureCodex()
    try {
      await acp.logout()
      clearQuotaCache()
      await acp.authStatus().catch(() => null)
      await bridge.sendCard(chatId, lockedCard({
        title: '已退出登录',
        body: '已清除 Codex 登录凭证。需要时发 `/login` 重新授权。',
        template: 'grey',
      }))
    } catch (err) {
      await bridge.sendCard(chatId, errorCard({ title: '退出失败', body: err?.message || String(err) }))
    }
    return true
  }

  if (cmd === 'model' || cmd === 'config') {
    try {
      const st = await getSession(routeKey)
      await sendCfgCard(routeKey, configCard({ session: acp.session(st.sessionId) }))
    } catch (err) {
      await bridge.sendCard(chatId, isAuthRequiredError(err) ? unauthGuideCard() : errorCard({ body: friendlyError(err) }))
    }
    return true
  }

  if (cmd === 'effort') {
    try {
      const st = await getSession(routeKey)
      const fresh = acp.session(st.sessionId)
      await sendCfgCard(routeKey, effortCard({ session: fresh, currentId: currentModelId(fresh) }))
    } catch (err) {
      await bridge.sendCard(chatId, isAuthRequiredError(err) ? unauthGuideCard() : errorCard({ body: friendlyError(err) }))
    }
    return true
  }

  if (cmd === 'sessions' || cmd === 'resume') {
    let list = []
    try {
      await ensureCodex()
      list = await acp.listSessions({ cwd: cfg.codexCwd })
    } catch (err) {
      if (isAuthRequiredError(err)) {
        await bridge.sendCard(chatId, unauthGuideCard())
      } else {
        await bridge.sendText(chatId, `取会话列表失败：${err.message}`)
      }
      return true
    }
    const rec = store.get(routeKey)
    const { owners, origins, titles } = buildSessionMeta(routeKey)
    pruneSessionPickers()
    const token = randomUUID().slice(0, 8)
    sessionPickers.set(token, { routeKey, sessions: list, currentId: rec?.sessionId, ts: Date.now() })
    await sendCfgCard(routeKey, sessionsCard({ sessions: list, currentId: rec?.sessionId, owners, origins, titles, page: 1, token }))
    return true
  }

  if (cmd === 'clear') {
    await rejectAllPending(routeKey, '会话已清空')
    scheduler.cancel(routeKey)
    const curRec = store.get(routeKey)
    if ((active.get(routeKey)?.busy || scheduler.isBusy(routeKey)) && curRec?.sessionId) {
      await acp.cancel(curRec.sessionId).catch(() => {})
    }
    await sessionFlight.wait(routeKey).catch(() => {})
    const oldCfg = takeCfgCard(routeKey)
    if (oldCfg) {
      void bridge.editCard(oldCfg, lockedCard({ title: '已失效', body: '会话已清空。', template: 'grey' })).catch(() => {})
    }
    const rec = store.get(routeKey)
    if (rec?.senderId) lastSender.set(routeKey, rec.senderId)
    const oldSt = rec?.sessionId ? acp.session(rec.sessionId) : null
    const prevModel = currentModelId(oldSt) || rec?.model || null
    const prevEffort = (oldSt ? currentEffort(oldSt) : null) || rec?.effort || rec?.lastEffort || null
    const resolvedTitle = rec?.title || (rec?.sessionId ? store.titleOf(rec.sessionId) : '')
    const oldTitle = resolvedTitle ? `「${resolvedTitle}」` : (rec?.sessionId ? '当前会话' : '')
    if (rec?.sessionId) {
      if (sidToRoute.get(rec.sessionId) === routeKey) {
        await acp.closeSession(rec.sessionId).catch(() => {})
        sidToRoute.delete(rec.sessionId)
      }
    }
    store.clear(routeKey)
    if (acp.authState?.state === 'unauthenticated') {
      await bridge.sendCard(chatId, unauthGuideCard())
      return true
    }
    try {
      const prefs = (prevModel || prevEffort) ? { model: prevModel, effort: prevEffort } : null
      const st = await getSession(routeKey, { prefs })
      const view = modelView(st)
      const effortLine = formatEffortText(st, view, currentEffort(st), prevEffort)
      const what = oldTitle ? `已清空${oldTitle}` : '已清空'
      await bridge.sendCard(chatId, lockedCard({
        title: '会话已清空',
        body: `${what}，已建新会话 \`${st.sessionId.slice(0, 8)}\`。当前模型：**${view.model}** · ${effortLine}`,
        template: 'indigo',
      }))
    } catch (err) {
      await bridge.sendCard(chatId, isAuthRequiredError(err) ? unauthGuideCard() : errorCard({ body: friendlyError(err) }))
    }
    return true
  }

  if (cmd === 'status') {
    const rec = store.get(routeKey)
    const st = rec?.sessionId ? acp.session(rec.sessionId) : null
    const view = modelView(st)
    const coldModel = !st && rec?.model ? modelNameById(rec.model) : '-'
    const coldAlias = !st && rec?.model ? modelAliasById(rec.model) : '-'
    const coldEffort = !st && rec?.effort ? (EFFORT_LABEL[rec.effort] || rec.effort) : ''
    const ts = active.get(routeKey)
    const lastAt = lastUsed.get(routeKey)
    const idleMin = lastAt ? Math.round((Date.now() - lastAt) / 60000) : null
    await bridge.sendCard(chatId, statusCard({
      title: rec?.title || (rec?.sessionId ? store.titleOf(rec.sessionId) : ''),
      botName: botLabel(appId),
      botCount: bots.size,
      sessionId: rec?.sessionId || '',
      alias: st ? modelAlias(st) : coldAlias,
      model: st ? (view.model || '-') : coldModel,
      effort: st ? (view.effort || '') : coldEffort,
      authState: acp.authState,
      contextUsage: st?.contextUsage || null,
      busy: Boolean(ts?.busy || scheduler.isBusy(routeKey)),
      running,
      maxConcurrent: MAX_CONCURRENT,
      queued: waitQueue.length + scheduler.pendingCount(routeKey),
      sessionCount: sidToRoute.size,
      idleMin,
      idleMaxMin: Math.round(IDLE_MS / 60000),
      startedAt: localDateTimeStr(started),
    }))
    return true
  }

  if (cmd === 'stop') {
    const rejected = await rejectAllPending(routeKey, '已取消')
    const dropped = scheduler.cancel(routeKey)
    const rec = store.get(routeKey)
    const wasBusy = Boolean(active.get(routeKey)?.busy || scheduler.isBusy(routeKey))
    if (wasBusy && rec?.sessionId) {
      await acp.cancel(rec.sessionId).catch(() => {})
      const extra = dropped ? `（并清空 ${dropped} 条排队消息）` : ''
      await bridge.sendText(chatId, `已发送取消${extra}`)
    } else if (rejected || dropped) {
      await bridge.sendText(chatId, `已取消待处理项（交互 ${rejected} / 排队 ${dropped}）`)
    } else {
      await bridge.sendText(chatId, '当前没有在跑的任务')
    }
    return true
  }

  if (cmd === 'usage') {
    await ensureCodex()
    const rec = store.get(routeKey)
    const st = rec?.sessionId ? acp.session(rec.sessionId) : null
    const quota = await fetchQuota({ acp, fresh: true })
    await bridge.sendCard(chatId, quotaCard({
      quota,
      turnUsage: st?.lastUsage,
      contextUsage: st?.contextUsage,
      tier: acp.authState?.label && acp.authState?.state === 'authenticated' ? acp.authState.label : '',
      authenticated: acp.authState?.state !== 'unauthenticated',
    }))
    return true
  }

  if (cmd === 'rename') {
    const clean = String(arg || '').trim().slice(0, 60)
    if (!clean) {
      await bridge.sendText(chatId, '用法：/rename 短名')
      return true
    }
    const rec = store.get(routeKey)
    if (!rec?.sessionId) {
      await bridge.sendText(chatId, '当前窗口还没有会话，先发一句话再改名')
      return true
    }
    store.setTitle(rec.sessionId, clean)
    store.patch(routeKey, { title: clean })
    if (acp.capabilities().setTitle) {
      void acp.setTitle(rec.sessionId, clean).catch(() => {})
    }
    await bridge.sendText(chatId, `标题已改为 ${clean}`)
    return true
  }

  return false
}

// 卡片按钮回调
async function onCardAction(appId, data) {
  const parsed = parseCardAction(data)
  const action = parsed.value
  const chatId = parsed.chatId
  const cardMsgId = parsed.messageId
  const act = action.act
  const routeKey = makeRouteKey(appId, chatId)
  const bridge = bots.get(appId)?.lark
  if (!bridge) return {}
  if (parsed.openId && chatId) rememberSender(routeKey, parsed.openId)
  const formKeys = Object.keys(parsed.formValue || {})
  log(
    '[card]',
    logTag(routeKey),
    `tag=${parsed.tag || '-'}`,
    `name=${parsed.name || '-'}`,
    `act=${act || '-'}`,
    `op=${action.op || '-'}`,
    ...(parsed.checked !== null ? [`checked=${parsed.checked}`] : []),
    ...(formKeys.length ? [`form=${formKeys.join(',')}`] : []),
    `msg=${cardMsgId ? cardMsgId.slice(-8) : '-'}`,
  )

  const isEffortAction = (id) => id === 'reasoning_effort' || id === 'thought_level'

  if (act === 'cfg_stay') {
    const locked = lockedCard({
      title: '未切换',
      body: isEffortAction(action.id) ? '保持当前思考强度。' : '保持当前模型。',
      template: 'grey',
    })
    collapseCfgCard(routeKey, cardMsgId, locked)
    return { toast: { type: 'info', content: '未切换' }, card: { type: 'raw', data: locked } }
  }

  if (act === 'cfg') {
    const applyCfg = async () => {
      const st = await getSession(routeKey)
      const sid = st.sessionId
      const prevRec = store.get(routeKey)
      const freshBefore = acp.session(sid) || st
      const prevEffort = currentEffort(freshBefore) || prevRec?.effort || prevRec?.lastEffort || null
      if (action.id === 'model' && action.v) {
        await acp.setConfig(sid, 'model', action.v)
        const afterModel = acp.session(sid) || freshBefore
        const want = resolveTargetEffort(afterModel, action.v, prevEffort)
        if (want && currentEffort(afterModel) !== want) {
          await acp.setConfig(sid, effortConfigId(afterModel), want)
        }
        const finalEffort = currentEffort(acp.session(sid) || afterModel)
        log('[config] 模型 →', logTag(routeKey), action.v, '强度 →', finalEffort || '不分档')
      } else if (isEffortAction(action.id) && action.v) {
        const effId = effortConfigId(freshBefore)
        await acp.setConfig(sid, effId, action.v)
        log('[config] 强度 →', logTag(routeKey), action.v)
      }
      const fresh = acp.session(sid)
      bumpModelEpoch(routeKey)
      saveSessionPrefs(routeKey, fresh)
      const view = modelView(fresh)
      const effort = currentEffort(fresh)
      const effortLine = formatEffortText(fresh, view, effort, action.id === 'model' ? prevEffort : null)
      const locked = lockedCard({
        title: isEffortAction(action.id) ? '强度已切换' : '模型已切换',
        body: `**${view.model}** · ${effortLine}`,
        template: 'turquoise',
      })
      const toastText = isEffortAction(action.id)
        ? `强度已切到 ${EFFORT_LABEL[action.v] || action.v}`
        : `模型已切到 ${view.model}（${view.effort || '不分档'}）`
      return { locked, toastText }
    }

    const curRec = store.get(routeKey)
    const isWarm = Boolean(curRec?.sessionId && acp.session(curRec.sessionId) && !sessionFlight.has(routeKey))
    if (!isWarm) {
      const targetMsgId = takeCfgCard(routeKey) || cardMsgId
      setTimeout(async () => {
        try {
          const { locked } = await applyCfg()
          if (targetMsgId) await bridge.editCard(targetMsgId, locked).catch(() => {})
        } catch (err) {
          log('[config] 切换失败', logTag(routeKey), action.id, action.v, err.message)
          if (targetMsgId) {
            await bridge.editCard(targetMsgId, lockedCard({
              title: '切换失败',
              body: `切换失败：${err.message}`,
              template: 'red',
            })).catch(() => {})
          }
        }
      }, 0)
      const switching = lockedCard({
        title: '正在切换',
        body: isEffortAction(action.id) ? '正在恢复会话并切换思考强度…' : '正在恢复会话并切换模型…',
        template: 'blue',
      })
      return { toast: { type: 'info', content: '正在切换' }, card: { type: 'raw', data: switching } }
    }

    try {
      const { locked, toastText } = await applyCfg()
      collapseCfgCard(routeKey, cardMsgId, locked)
      return { toast: { type: 'success', content: toastText }, card: { type: 'raw', data: locked } }
    } catch (err) {
      log('[config] 切换失败', logTag(routeKey), action.id, action.v, err.message)
      return { toast: { type: 'error', content: `切换失败：${err.message}` } }
    }
  }

  if (act === 'sessions_page') {
    const cache = action.token ? sessionPickers.get(String(action.token)) : null
    if (!cache || cache.routeKey !== routeKey) return { toast: { type: 'info', content: '卡片已过期，请重发 /resume' } }
    const page = Number(action.p) || 1
    const { owners, origins, titles } = buildSessionMeta(routeKey)
    const card = sessionsCard({
      sessions: cache.sessions,
      currentId: cache.currentId,
      owners,
      origins,
      titles,
      page,
      token: String(action.token),
    })
    return { toast: { type: 'info', content: `第 ${page} 页` }, card: { type: 'raw', data: card } }
  }

  if (act === 'resume_stay') {
    const locked = lockedCard({ title: '未切换', body: '留在当前会话。', template: 'grey' })
    collapseCfgCard(routeKey, cardMsgId, locked)
    return { toast: { type: 'info', content: '留在当前会话' }, card: { type: 'raw', data: locked } }
  }

  if (act === 'resume') {
    const sid = action.v
    if (!sid) return { toast: { type: 'error', content: '会话号缺失' } }
    const ts = turnState(routeKey)
    if (ts.busy || scheduler.isBusy(routeKey)) return { toast: { type: 'error', content: '这一轮还没跑完，先 /stop' } }
    const holder = activeHolderOf(sid, routeKey)
    if (holder) {
      const state = holder.busy ? '运行中' : '占用'
      return { toast: { type: 'error', content: `该会话正由「${holder.botName}」${state}，请先在那边 /clear 释放` } }
    }
    const targetMsgId = takeCfgCard(routeKey) || cardMsgId

    setTimeout(async () => {
      try {
        let prevEffort = null
        const fresh = await sessionFlight.run(routeKey, async () => {
          await ensureCodex()
          const again = activeHolderOf(sid, routeKey)
          if (again) {
            throw new Error(`该会话已被「${again.botName}」占用`)
          }
          const prevRec = store.get(routeKey)
          const prevSt = prevRec?.sessionId ? acp.session(prevRec.sessionId) : null
          const prevModel = currentModelId(prevSt) || prevRec?.model || null
          prevEffort = (prevSt ? currentEffort(prevSt) : null) || prevRec?.effort || prevRec?.lastEffort || null
          if (prevRec?.sessionId && prevRec.sessionId !== sid && sidToRoute.get(prevRec.sessionId) === routeKey) {
            await acp.closeSession(prevRec.sessionId).catch(() => {})
            sidToRoute.delete(prevRec.sessionId)
          }
          for (const stale of store.findBySessionId(sid, primaryAppId)) {
            if (stale.key !== routeKey && !bots.has(stale.appId)) store.clear(stale.key)
          }
          const st = await acp.loadSession(sid, { cwd: cfg.codexCwd, mcpServers: mcpServersFor(routeKey) })
          sidToRoute.set(sid, routeKey)
          const title = store.titleOf(sid) || action.title || st?.title || ''
          store.set(routeKey, { sessionId: sid, title })
          await acp.waitForCommands(sid, { timeout: 2000 })
          const inheritedModel = prevModel || currentModelId(st)
          const inheritedEffort = prevEffort || currentEffort(st)
          const inheritedPrefs = (inheritedModel || inheritedEffort)
            ? { model: inheritedModel, effort: inheritedEffort }
            : null
          await applySessionDefaults(sid, inheritedPrefs)
          const cur = acp.session(sid) || st
          bumpModelEpoch(routeKey)
          saveSessionPrefs(routeKey, cur)
          touch(routeKey)
          return cur
        })
        const title = store.titleOf(sid) || action.title || fresh?.title || ''
        const view = modelView(fresh)
        const effort = currentEffort(fresh)
        const effortLine = formatEffortText(fresh, view, effort, prevEffort)
        log('[session] 切到', logTag(routeKey), sid.slice(0, 8), currentModelId(fresh) || '-', effort || '不分档')
        if (targetMsgId) {
          await bridge.editCard(targetMsgId, lockedCard({
            title: '已切换',
            body: `已切到会话 ${title ? `「${title}」` : ''}\`${sid.slice(0, 8)}\`。当前模型：**${view.model}** · ${effortLine}`,
            template: 'turquoise',
          })).catch(() => {})
        }
      } catch (err) {
        log('[session] 切换失败', logTag(routeKey), sid.slice(0, 8), err.message)
        if (targetMsgId) {
          await bridge.editCard(targetMsgId, lockedCard({
            title: '切不过去',
            body: `切换失败：${err.message}`,
            template: 'red',
          })).catch(() => {})
        }
      }
    }, 0)

    const switching = lockedCard({
      title: '正在切换',
      body: `正在切到会话 \`${sid.slice(0, 8)}\`…`,
      template: 'blue',
    })
    return { toast: { type: 'info', content: '正在切换' }, card: { type: 'raw', data: switching } }
  }

  if (act === 'approve' || act === 'deny') {
    const st = turnState(routeKey)
    const item = st.pending.get(String(action.req))
    if (!item) return { toast: { type: 'error', content: '这条请求已失效' } }
    st.pending.delete(String(action.req))
    clearPendingTimers(item)
    const allow = act === 'approve'
    if (!allow && item.toolCallId) {
      progress.onToolRejected(routeKey, item.toolCallId)
    }
    const intent = !allow ? 'reject_once' : (action.once === '1' ? 'allow_once' : 'allow_always')
    const optionId = pickPermissionOption(item.options, intent)
    acp.respond(item.msg.id, { outcome: { outcome: 'selected', optionId } })
    const locked = lockedCard({
      title: allow ? '已允许' : '已拒绝',
      body: `\`${item.name || '工具'}\`\n\n\`\`\`bash\n${String(item.command || '').slice(0, 800)}\n\`\`\``,
      template: allow ? 'green' : 'grey',
    })
    if (cardMsgId) {
      setTimeout(() => {
        bridge.editCard(cardMsgId, locked).catch(() => {})
      }, 1500)
    }
    return {
      toast: { type: allow ? 'success' : 'info', content: allow ? '已允许' : '已拒绝' },
      card: { type: 'raw', data: locked },
    }
  }

  if (act === 'ask' || (!act && askManager.canHandle(routeKey, parsed))) {
    return askManager.handleCardAction(routeKey, parsed)
  }

  return {}
}

// ---------- 重启预热与带遗言续跑 ----------
async function announceRestart() {
  const saved = store.list(primaryAppId)
  const warmed = []
  if (acp.authState?.state !== 'unauthenticated') {
    for (const item of saved) {
      if (!item.chatId || !item.sessionId || !bots.has(item.appId)) continue
      try {
        const st = await getSession(item.key)
        warmed.push({
          key: item.key,
          appId: item.appId,
          chatId: item.chatId,
          sessionId: st.sessionId,
          title: item.title || '',
          model: modelName(st),
        })
      } catch (err) {
        log('[restart] 预热跳过', logTag(item.key), err?.message || err)
      }
    }
  }

  const cont = takeContinueFile(cfg.continueFile)
  log(
    '[restart] continue read',
    cont.file,
    `ok=${cont.ok}`,
    `reason=${cont.reason || '-'}`,
    cont.bytes === undefined ? '' : `bytes=${cont.bytes}`,
    `warmed=${warmed.length}`,
  )

  let targetRouteKey = ''
  if (cont.ok) {
    if (cont.chatId) {
      if (cont.chatId.includes('::')) {
        targetRouteKey = cont.chatId
      } else {
        const matches = warmed.filter((w) => w.chatId === cont.chatId)
        if (matches.length === 1) {
          targetRouteKey = matches[0].key
        } else if (matches.length > 1) {
          targetRouteKey = (matches.find((w) => w.appId === primaryAppId) || matches[0]).key
        } else {
          targetRouteKey = makeRouteKey(primaryAppId, cont.chatId)
        }
      }
    } else if (warmed.length === 1) {
      targetRouteKey = warmed[0].key
    }
  }

  let sent = 0
  let notifiedTarget = false
  for (const item of warmed) {
    const bridge = larkOf(item.key)
    if (!bridge) continue
    const bits = [
      item.title ? `会话「${item.title}」` : `会话 \`${item.sessionId.slice(0, 8)}\``,
      item.model && item.model !== '-' ? `模型 **${item.model}**` : '',
    ].filter(Boolean).join(' · ')
    let body = `${bits} · 已接上，直接说话就行。`
    if (cont.ok && targetRouteKey && item.key === targetRouteKey) {
      body += `\n---\n**续跑指令**\n${cont.text}`
      notifiedTarget = true
    }
    const cardTitle = bots.size > 1 ? `codex 已重启 · ${botLabel(item.appId)}` : 'codex 已重启'
    try {
      await bridge.sendCard(item.chatId, lockedCard({
        title: cardTitle,
        template: 'turquoise',
        body,
      }))
      sent += 1
    } catch (err) {
      log('[restart] announce skip', logTag(item.key), err?.message || err)
    }
  }

  if (cont.ok && targetRouteKey && !notifiedTarget) {
    const { appId, chatId, lark: bridge } = routeInfo(targetRouteKey)
    if (bridge) {
      const cardTitle = bots.size > 1 ? `codex 已重启 · ${botLabel(appId)}` : 'codex 已重启'
      try {
        await bridge.sendCard(chatId, lockedCard({
          title: cardTitle,
          template: 'turquoise',
          body: `已重启，准备执行续跑指令。\n---\n**续跑指令**\n${cont.text}`,
        }))
        sent += 1
      } catch (err) {
        log('[restart] target announce skip', logTag(targetRouteKey), err?.message || err)
      }
    }
  }

  log('[restart] announce sent', `chats=${sent}/${warmed.length}`)

  if (cont.ok && targetRouteKey && larkOf(targetRouteKey)) {
    log('[restart] continue ->', logTag(targetRouteKey), cont.text.slice(0, 80))
    scheduler.enqueue(targetRouteKey, {
      text: cont.text,
      blocks: [],
      override: null,
      hasAttachment: false,
      isUserTurn: false,
    })
  }
}

// ---------- 启动 ----------
async function main() {
  const { port } = await outboundMcp.start()
  const botSummary = [...bots.values()].map((b) => (b.name ? `${b.name}(${b.appId})` : b.appId)).join(', ')
  log(
    '=== codex 飞书桥启动 ===',
    `bots=${bots.size}`,
    `[${botSummary}]`,
    `cwd=${cfg.codexCwd}`,
    `mode=${cfg.codexMode}`,
    `mcp=${['feishu', ...baseMcpServers.map((s) => s.name)].join('+')}`,
    `outbound=127.0.0.1:${port}`,
  )
  log('[boot]', `并发上限=${MAX_CONCURRENT}`, `空闲回收=${Math.round(IDLE_MS / 60000)}min`, `pid=${process.pid}`)

  await ensureCodex()
  startIdleReaper()
  if (acp.authState?.state === 'authenticated') {
    void fetchQuota({ acp, timeoutMs: 12_000 }).catch(() => {})
  }

  let startedBots = 0
  for (const bot of bots.values()) {
    try {
      await bot.lark.fetchBotInfo()
      if (!bot.name && bot.lark.botName) bot.name = bot.lark.botName
      log('[lark] bot 就绪', `appId=${bot.appId}`, `name=${botLabel(bot.appId)}`, `open_id=${bot.lark.botOpenId}`)
      await bot.lark.start({
        onMessage: (m) => onMessage(bot.appId, m).catch((e) => log('[onMessage] 失败', botLabel(bot.appId), e.message)),
        onCardAction: (d) => onCardAction(bot.appId, d),
        onReconnecting: () => log('[lark] WS 重连中', botLabel(bot.appId)),
        onError: (err) => log('[lark] WS 放弃', botLabel(bot.appId), err?.message || err),
      })
      log('[lark] WS 已启动', botLabel(bot.appId))
      startedBots += 1
    } catch (err) {
      log('[lark] bot 启动失败', bot.appId, err?.message || err)
    }
  }

  if (startedBots === 0) {
    throw new Error('所有飞书 bot 均启动失败')
  }

  void announceRestart().catch((err) => {
    log('[restart] announce 异常', err?.message || err)
  })
}

function shutdown(sig) {
  shuttingDown = true
  log(`收到 ${sig}，收尾`)
  store.flush()
  outboundMcp.close().catch(() => {})
  acp.close()
  for (const b of bots.values()) b.lark.stop()
  process.exit(0)
}

process.on('SIGTERM', () => shutdown('SIGTERM'))
process.on('SIGINT', () => shutdown('SIGINT'))

main().catch((err) => {
  log('启动失败', err?.stack || err?.message || String(err))
  process.exit(1)
})
