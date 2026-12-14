import { test } from 'node:test'
import assert from 'node:assert/strict'
import { mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { loadBots, loadConfig } from '../src/config.js'
import {
  SessionStore,
  createSingleFlight,
  makeRouteKey,
  parseRouteKey,
} from '../src/session.js'
import { OutboundMcpServer, OutboundRouteMatcher } from '../src/outbound-mcp.js'
import { createProgressTracker } from '../src/progress.js'
import { LarkBridge, progressCard } from '../src/lark.js'
import { sessionsCard, statusCard } from '../src/cards.js'
import { inboxPath } from '../src/inbound.js'

const sleep = (ms = 30) => new Promise((r) => setTimeout(r, ms))

test('loadBots 与 loadConfig：支持 1~4 bot、忽略空占位、自动扩容 MAX_SESSIONS、拦截半配置与重复 appId', () => {
  // 4 bot 完整配置 + 空的第 5 位占位
  const file = {
    FEISHU_APP_ID: 'cli_bot1',
    FEISHU_APP_SECRET: 'sec_1',
    FEISHU_BOT_NAME: 'BotA',
    FEISHU_APP_ID_2: 'cli_bot2',
    FEISHU_APP_SECRET_2: 'sec_2',
    FEISHU_BOT_NAME_2: '二号机',
    FEISHU_APP_ID_3: 'cli_bot3',
    FEISHU_APP_SECRET_3: 'sec_3',
    FEISHU_APP_ID_4: 'cli_bot4',
    FEISHU_APP_SECRET_4: 'sec_4',
    FEISHU_APP_ID_5: '',
    FEISHU_APP_SECRET_5: '',
  }
  // 即使继承的 process.env 带有别的 bot（含 _2/_3/_6 后缀），.env 已配主 bot 时只认 .env 不误吃进程环境
  const fakeEnv = {
    FEISHU_APP_ID: 'cli_wrong_from_env',
    FEISHU_APP_SECRET: 'sec_wrong',
    FEISHU_APP_ID_6: 'cli_other_project_bot',
  }
  const bots = loadBots(file, fakeEnv)
  assert.equal(bots.length, 4)
  assert.deepEqual(bots.map((b) => b.appId), ['cli_bot1', 'cli_bot2', 'cli_bot3', 'cli_bot4'])
  assert.equal(bots[0].name, 'BotA')
  assert.equal(bots[0].isPrimary, true)
  assert.equal(bots[1].name, '二号机')
  assert.equal(bots[1].isPrimary, false)

  // 无 .env 主配置时仍支持纯环境变量多 bot
  const envOnly = loadBots({}, {
    FEISHU_APP_ID: 'cli_env1',
    FEISHU_APP_SECRET: 'sec_e1',
    FEISHU_APP_ID_2: 'cli_env2',
    FEISHU_APP_SECRET_2: 'sec_e2',
  })
  assert.deepEqual(envOnly.map((b) => b.appId), ['cli_env1', 'cli_env2'])

  // 未显式设 MAX_SESSIONS 时随 bot 数扩容到 4；单 bot 保持 3
  const cfg4 = loadConfig({ envFile: file, env: {} })
  assert.equal(cfg4.maxSessions, 4)
  assert.equal(cfg4.appId, 'cli_bot1')

  const cfg1 = loadConfig({ envFile: { FEISHU_APP_ID: 'cli_a', FEISHU_APP_SECRET: 's' }, env: {} })
  assert.equal(cfg1.maxSessions, 3)

  // 缺 secret 抛明确错误
  assert.throws(
    () => loadBots({ FEISHU_APP_ID: 'cli_1', FEISHU_APP_SECRET: 's1', FEISHU_APP_ID_2: 'cli_2' }, {}),
    /bot #2 缺少 FEISHU_APP_SECRET_2/,
  )

  // 重复 appId 抛明确错误
  assert.throws(
    () => loadBots({
      FEISHU_APP_ID: 'cli_dup',
      FEISHU_APP_SECRET: 's1',
      FEISHU_APP_ID_2: 'cli_dup',
      FEISHU_APP_SECRET_2: 's2',
    }, {}),
    /重复的飞书应用配置/,
  )
})

test('SessionStore：旧版裸 chatId 无损迁入 primaryAppId::chatId，记录 origins 并支持 findBySessionId', () => {
  const dir = mkdtempSync(join(tmpdir(), 'codex-store-multi-'))
  try {
    const file = join(dir, 'sessions.json')
    writeFileSync(file, JSON.stringify({
      sessions: {
        oc_legacy: { sessionId: 'sid_old', title: '老会话', model: 'gemini-4-neon', effort: 'xhigh' },
      },
    }))

    const store = new SessionStore(file, { primaryAppId: 'cli_bot1' })
    const k1 = makeRouteKey('cli_bot1', 'oc_legacy')
    const k2 = makeRouteKey('cli_bot2', 'oc_legacy') // 同群不同 bot 必须完全隔离

    assert.equal(store.get('oc_legacy'), null, '旧裸键已迁走')
    assert.equal(store.get(k1)?.sessionId, 'sid_old')
    assert.equal(store.originOf('sid_old'), 'cli_bot1')

    store.set(k2, { sessionId: 'sid_b2', title: '二号群会话' })
    assert.equal(store.get(k1)?.sessionId, 'sid_old')
    assert.equal(store.get(k2)?.sessionId, 'sid_b2')
    assert.equal(store.originOf('sid_b2'), 'cli_bot2')

    const holders = store.findBySessionId('sid_b2')
    assert.equal(holders.length, 1)
    assert.equal(holders[0].appId, 'cli_bot2')
    assert.equal(holders[0].chatId, 'oc_legacy')

    store.flush()
    const persisted = JSON.parse(readFileSync(file, 'utf8'))
    assert.ok(persisted.sessions[k1])
    assert.ok(persisted.sessions[k2])
    assert.equal(persisted.origins.sid_b2, 'cli_bot2')

    // parseRouteKey 兼容复合键与裸键
    assert.deepEqual(parseRouteKey(k2), { appId: 'cli_bot2', chatId: 'oc_legacy' })
    assert.deepEqual(parseRouteKey('oc_only', 'cli_bot1'), { appId: 'cli_bot1', chatId: 'oc_only' })

    // 入站目录按 routeKey 隔离同群不同 bot
    const p1 = inboxPath(join(dir, 'inbox'), 'om_1', 'a.png', '.png', k1)
    const p2 = inboxPath(join(dir, 'inbox'), 'om_1', 'a.png', '.png', k2)
    assert.notEqual(p1, p2)
  } finally {
    rmSync(dir, { recursive: true, force: true })
  }
})

test('createSingleFlight：并发 loadSession 合并为单次执行，失败后允许重试', async () => {
  const flight = createSingleFlight()
  let loadCount = 0

  const [a, b, c] = await Promise.all([
    flight.run('cli_1::oc_1', async () => {
      loadCount += 1
      await sleep(40)
      return { sessionId: 'sid_shared' }
    }),
    flight.run('cli_1::oc_1', async () => {
      loadCount += 1
      return { sessionId: 'sid_should_not_run' }
    }),
    flight.run('cli_2::oc_1', async () => {
      loadCount += 1
      await sleep(10)
      return { sessionId: 'sid_other_bot' }
    }),
  ])

  assert.equal(loadCount, 2, '同一 routeKey 只调用一次，不同 bot 并行各调一次')
  assert.equal(a.sessionId, 'sid_shared')
  assert.equal(b.sessionId, 'sid_shared')
  assert.equal(c.sessionId, 'sid_other_bot')
  assert.equal(flight.has('cli_1::oc_1'), false)

  // 失败后自动清理，下一次调用能重试
  await assert.rejects(() => flight.run('k_err', async () => { throw new Error('boom') }), /boom/)
  assert.equal(flight.has('k_err'), false)
  const retry = await flight.run('k_err', async () => 'ok')
  assert.equal(retry, 'ok')
})

test('OutboundMcpServer：同群 chatId 下按 appId 精准隔离 send_file / rename_session / buzz_user', async () => {
  const events = []
  const mcp = new OutboundMcpServer({
    sendFile: async (chatId, filePath, opts, ctx) => {
      events.push({ fn: 'send_file', appId: ctx.appId, chatId, filePath })
      return 'ok'
    },
    renameSession: async (chatId, title, ctx) => {
      events.push({ fn: 'rename_session', appId: ctx.appId, chatId, title })
      return 'ok'
    },
    buzzUser: async (chatId, text, ctx) => {
      events.push({ fn: 'buzz_user', appId: ctx.appId, chatId, text })
      return 'ok'
    },
  })
  await mcp.start()
  try {
    const cfgA = mcp.mcpServerFor({ appId: 'cli_A', chatId: 'oc_same_group' })
    const cfgB = mcp.mcpServerFor({ appId: 'cli_B', chatId: 'oc_same_group' })
    assert.notEqual(cfgA.url, cfgB.url, '同群不同 bot 必须有不同 MCP URL 以触发隔离')

    const toHeaders = (list) => Object.fromEntries((list || []).map((h) => [h.name, h.value]))
    const call = async (cfg, name, args) => {
      const r = await fetch(cfg.url, {
        method: 'POST',
        headers: { 'content-type': 'application/json', ...toHeaders(cfg.headers) },
        body: JSON.stringify({ jsonrpc: '2.0', id: 1, method: 'tools/call', params: { name, arguments: args } }),
      })
      return r.json()
    }

    await call(cfgA, 'send_file', { file_path: '/tmp/a.html' })
    await call(cfgB, 'send_file', { file_path: '/tmp/b.html' })
    await call(cfgA, 'rename_session', { title: 'A任务' })
    await call(cfgB, 'buzz_user', { text: 'B完成了' })

    assert.deepEqual(events, [
      { fn: 'send_file', appId: 'cli_A', chatId: 'oc_same_group', filePath: '/tmp/a.html' },
      { fn: 'send_file', appId: 'cli_B', chatId: 'oc_same_group', filePath: '/tmp/b.html' },
      { fn: 'rename_session', appId: 'cli_A', chatId: 'oc_same_group', title: 'A任务' },
      { fn: 'buzz_user', appId: 'cli_B', chatId: 'oc_same_group', text: 'B完成了' },
    ])
  } finally {
    await mcp.close()
  }
})

test('createProgressTracker：同群两个 bot 并行互不串卡且发往各自 LarkBridge', async () => {
  const mkLark = (tag) => {
    let seq = 0
    const log = []
    return {
      tag,
      log,
      progressCard,
      async sendCard(chatId, card) {
        const id = `${tag}-card-${++seq}`
        log.push({ op: 'sendCard', chatId, id })
        return id
      },
      async editCard(id, card) {
        log.push({ op: 'editCard', id })
        return true
      },
      async sendTextCard(chatId, text) {
        const id = `${tag}-prose-${++seq}`
        log.push({ op: 'sendTextCard', chatId, text, id })
        return id
      },
      async sendFinal(chatId, text, alias) {
        const id = `${tag}-final-${++seq}`
        log.push({ op: 'sendFinal', chatId, text, alias, id })
        return id
      },
      async finalizeCard(id, text, alias) {
        log.push({ op: 'finalizeCard', id, text, alias })
        return true
      },
    }
  }

  const larkA = mkLark('A')
  const larkB = mkLark('B')
  const map = new Map([['cli_A', larkA], ['cli_B', larkB]])
  const kA = makeRouteKey('cli_A', 'oc_group_1')
  const kB = makeRouteKey('cli_B', 'oc_group_1')

  const pt = createProgressTracker({
    larkOf: (rk) => map.get(parseRouteKey(rk).appId),
    chatIdOf: (rk) => parseRouteKey(rk).chatId,
    aliasOf: () => 'g4n',
    debounceMs: 10,
  })

  const tA = pt.onTurnStart(kA)
  const tB = pt.onTurnStart(kB)
  pt.onMessageChunk(kA, '来自 A 的回复')
  pt.onMessageChunk(kB, '来自 B 的回复')
  await Promise.all([pt.onTurnEnd(kA, { turn: tA }), pt.onTurnEnd(kB, { turn: tB })])
  await sleep(40)

  assert.ok(larkA.log.every((e) => !e.chatId || e.chatId === 'oc_group_1'))
  assert.ok(larkB.log.every((e) => !e.chatId || e.chatId === 'oc_group_1'))
  assert.equal(larkA.log.find((e) => e.op === 'sendFinal')?.text, '来自 A 的回复')
  assert.equal(larkB.log.find((e) => e.op === 'sendFinal')?.text, '来自 B 的回复')
})

test('LarkBridge.fetchBotInfo 缓存 botName，sessionsCard 与 statusCard 正确渲染多 bot 信息', async () => {
  const bridge = new LarkBridge({
    client: {
      request: async () => ({ bot: { open_id: 'ou_bot2', app_name: 'BotB' } }),
    },
  })
  await bridge.fetchBotInfo()
  assert.equal(bridge.botOpenId, 'ou_bot2')
  assert.equal(bridge.botName, 'BotB')

  const sCard = sessionsCard({
    sessions: [
      { sessionId: 'sid_cur', title: '本窗会话', updatedAt: '2026-12-03T20:00:00Z' },
      { sessionId: 'sid_busy', title: '别的bot在跑', updatedAt: '2026-12-03T19:00:00Z' },
      { sessionId: 'sid_hist', title: '历史自由会话', updatedAt: '2026-12-03T18:00:00Z' },
    ],
    currentId: 'sid_cur',
    owners: { sid_busy: { botName: 'BotA', busy: true } },
    origins: { sid_hist: 'BotB' },
    token: 't1',
  })
  const btns = sCard.body.elements.filter((e) => e.tag === 'button')
  assert.equal(btns[0].disabled, false)
  assert.equal(btns[1].disabled, true, '被其他 bot 占用的会话按钮应禁用')
  assert.match(btns[1].text.content, /^\[占用\]/)
  assert.equal(btns[2].disabled, false)
  const mds = sCard.body.elements.filter((e) => e.tag === 'markdown').map((e) => e.content).join('\n')
  assert.match(mds, /运行中：BotA/)
  assert.match(mds, /来自 BotB/)

  const stCard = statusCard({
    title: '测试',
    botName: 'BotB',
    botCount: 3,
    sessionId: 'abcdef12',
    alias: 'g4n',
    model: 'Gemini 4 Neon',
  })
  assert.match(stCard.header.subtitle.content, /^BotB · /)
  const footer = stCard.body.elements.at(-1).content
  assert.match(footer, /Bots 3/)
})

test('SessionStore 按 sessionId 持久化 titles（/clear 后保留、超 200 淘汰），sessionsCard 优先展示自定义标题', () => {
  const dir = mkdtempSync(join(tmpdir(), 'codex-store-titles-'))
  try {
    const file = join(dir, 'sessions.json')
    const store = new SessionStore(file, { primaryAppId: 'cli_bot1' })
    const rk = makeRouteKey('cli_bot1', 'oc_1')
    store.set(rk, { sessionId: 'sid_a', title: '' })
    assert.equal(store.setTitle('sid_a', '  排查飞书会话中文标题  '), '排查飞书会话中文标题')
    assert.equal(store.setTitle('sid_a', '   '), '', '空白标题不覆盖已有标题')
    assert.equal(store.titleOf('sid_a'), '排查飞书会话中文标题')

    // /clear 清空当前路由后，按 sessionId 的自定义标题仍应保留
    store.clear(rk)
    assert.equal(store.get(rk), null)
    assert.equal(store.titleOf('sid_a'), '排查飞书会话中文标题')

    store.flush()
    const reloaded = new SessionStore(file, { primaryAppId: 'cli_bot1' })
    assert.equal(reloaded.titleOf('sid_a'), '排查飞书会话中文标题')
    assert.deepEqual(reloaded.titlesSnapshot(), { sid_a: '排查飞书会话中文标题' })

    // 超出 200 条上限时按 LRU 淘汰最老条目
    for (let i = 0; i < 205; i += 1) {
      reloaded.setTitle(`sid_${i}`, `标题${i}`)
    }
    assert.equal(Object.keys(reloaded.titlesSnapshot()).length, 200)
    assert.equal(reloaded.titleOf('sid_a'), '')
    assert.equal(reloaded.titleOf('sid_204'), '标题204')

    // sessionsCard 优先展示自定义标题，未命中时回退 ACP 原始标题
    const card = sessionsCard({
      sessions: [
        { sessionId: 'sid_cn', title: 'English Auto Summary', updatedAt: '2026-12-07T11:00:00Z' },
        { sessionId: 'sid_raw', title: 'Fallback Raw Title', updatedAt: '2026-12-07T10:00:00Z' },
      ],
      currentId: 'sid_cn',
      titles: { sid_cn: '飞书中文标题测试' },
      token: 't2',
    })
    const btns = card.body.elements.filter((e) => e.tag === 'button')
    assert.equal(btns[0].text.content, '* 1. 飞书中文标题测试')
    assert.equal(btns[0].behaviors[0].value.title, '飞书中文标题测试')
    assert.equal(btns[1].text.content, '2. Fallback Raw Title')
    assert.equal(btns[1].behaviors[0].value.title, 'Fallback Raw Title')
  } finally {
    rmSync(dir, { recursive: true, force: true })
  }
})

test('OutboundRouteMatcher + 单一 feishu MCP URL：多 bot 并发调用精准归属、不串台、防重复 tool_call 与晚到唤醒', async () => {
  const matcher = new OutboundRouteMatcher()
  const events = []
  let activeRoutes = []

  const mcp = new OutboundMcpServer({
    resolveRoute: ({ toolName, args }) => matcher.resolveAsync({
      toolName,
      args,
      getActiveRoutes: () => activeRoutes,
      waitMs: 120,
    }),
    sendFile: async (chatId, filePath, opts, ctx) => {
      events.push({ fn: 'send_file', appId: ctx.appId, chatId, filePath })
      return 'ok'
    },
    renameSession: async (chatId, title, ctx) => {
      events.push({ fn: 'rename_session', appId: ctx.appId, chatId, title })
      return 'ok'
    },
    buzzUser: async (chatId, text, ctx) => {
      events.push({ fn: 'buzz_user', appId: ctx.appId, chatId, text })
      return 'ok'
    },
  })
  await mcp.start()

  try {
    // 1. 统一单 URL 不带 chat/app 查询串，彻底避免产生 feishu_xxxxxxxx 重复工具
    const shared = mcp.mcpServer()
    assert.equal(shared.name, 'feishu')
    assert.match(shared.url, /^http:\/\/127\.0\.0\.1:\d+\/mcp$/)

    const toHeaders = (list) => Object.fromEntries((list || []).map((h) => [h.name, h.value]))
    const rpcCall = async (name, args) => {
      const r = await fetch(shared.url, {
        method: 'POST',
        headers: { 'content-type': 'application/json', ...toHeaders(shared.headers) },
        body: JSON.stringify({ jsonrpc: '2.0', id: 1, method: 'tools/call', params: { name, arguments: args } }),
      })
      return r.json()
    }

    // 2. 多 bot 并发且 HTTP 到达顺序与 tool_call 相反：按参数精确归属不串台
    activeRoutes = [
      { routeKey: 'cli_alpha::oc_alpha', appId: 'cli_alpha', chatId: 'oc_alpha' },
      { routeKey: 'cli_beta::oc_beta', appId: 'cli_beta', chatId: 'oc_beta' },
    ]
    // 模拟 ACP 对同一 toolCallId 推送多次重复状态，不得重复入队
    matcher.recordToolCall({ routeKey: 'cli_beta::oc_beta', appId: 'cli_beta', chatId: 'oc_beta', toolCallId: 'tc_beta_1', rawName: 'mcp_feishu_send_file', args: { file_path: '/tmp/beta.pdf' } })
    matcher.recordToolCall({ routeKey: 'cli_beta::oc_beta', appId: 'cli_beta', chatId: 'oc_beta', toolCallId: 'tc_beta_1', rawName: 'mcp_feishu_send_file', args: { file_path: '/tmp/beta.pdf' }, status: 'in_progress' })
    matcher.recordToolCall({ routeKey: 'cli_alpha::oc_alpha', appId: 'cli_alpha', chatId: 'oc_alpha', toolCallId: 'tc_alpha_1', rawName: 'mcp_feishu_send_file', args: { file_path: '/tmp/alpha.png' } })

    // Alpha 的 HTTP 先到，Beta 的后到
    const rAlpha = await rpcCall('send_file', { file_path: '/tmp/alpha.png' })
    const rBeta = await rpcCall('send_file', { file_path: '/tmp/beta.pdf' })
    assert.equal(rAlpha.result.isError, false)
    assert.equal(rBeta.result.isError, false)

    // 已消费 toolCallId 的晚到 completed 更新不会污染队列
    matcher.recordToolCall({ routeKey: 'cli_alpha::oc_alpha', appId: 'cli_alpha', chatId: 'oc_alpha', toolCallId: 'tc_alpha_1', rawName: 'mcp_feishu_send_file', args: { file_path: '/tmp/alpha.png' }, status: 'completed' })

    // 3. HTTP 先到、tool_call 晚 25ms 到：resolveAsync 被唤醒并精准命中
    setTimeout(() => {
      matcher.recordToolCall({ routeKey: 'cli_alpha::oc_alpha', appId: 'cli_alpha', chatId: 'oc_alpha', toolCallId: 'tc_alpha_2', rawName: 'mcp_feishu_rename_session', args: { title: '架构评审' } })
    }, 25)
    const rRename = await rpcCall('rename_session', { title: '架构评审' })
    assert.equal(rRename.result.isError, false)

    // 4. 单 bot 活跃时即使未先收到 tool_call 也能兜底归属唯一活跃会话
    activeRoutes = [{ routeKey: 'cli_alpha::oc_alpha', appId: 'cli_alpha', chatId: 'oc_alpha' }]
    const rBuzz = await rpcCall('buzz_user', { text: '做完了' })
    assert.equal(rBuzz.result.isError, false)

    // 5. 多 bot 同时活跃且无匹配记录时宁可报错也不乱发错 bot
    activeRoutes = [
      { routeKey: 'cli_alpha::oc_alpha', appId: 'cli_alpha', chatId: 'oc_alpha' },
      { routeKey: 'cli_beta::oc_beta', appId: 'cli_beta', chatId: 'oc_beta' },
    ]
    const rAmbiguous = await rpcCall('send_file', { file_path: '/tmp/unknown.png' })
    assert.equal(rAmbiguous.result.isError, true)
    assert.match(rAmbiguous.result.content[0].text, /无法确定目标飞书会话/)

    // 6. 队列仅有另一 bot 的不同参数记录时，严禁跨参数抢占路由
    matcher.recordToolCall({ routeKey: 'cli_beta::oc_beta', appId: 'cli_beta', chatId: 'oc_beta', toolCallId: 'tc_beta_only', rawName: 'mcp_feishu_send_file', args: { file_path: '/tmp/only-beta.png' } })
    const rConflict = await rpcCall('send_file', { file_path: '/tmp/other-alpha.png' })
    assert.equal(rConflict.result.isError, true)
    assert.match(rConflict.result.content[0].text, /无法确定目标飞书会话/)
    // 原属 beta 的记录仍完整保留，beta 稍后到达仍可正确发出
    const rBetaKeep = await rpcCall('send_file', { file_path: '/tmp/only-beta.png' })
    assert.equal(rBetaKeep.result.isError, false)

    assert.deepEqual(events, [
      { fn: 'send_file', appId: 'cli_alpha', chatId: 'oc_alpha', filePath: '/tmp/alpha.png' },
      { fn: 'send_file', appId: 'cli_beta', chatId: 'oc_beta', filePath: '/tmp/beta.pdf' },
      { fn: 'rename_session', appId: 'cli_alpha', chatId: 'oc_alpha', title: '架构评审' },
      { fn: 'buzz_user', appId: 'cli_alpha', chatId: 'oc_alpha', text: '做完了' },
      { fn: 'send_file', appId: 'cli_beta', chatId: 'oc_beta', filePath: '/tmp/only-beta.png' },
    ])
  } finally {
    await mcp.close()
  }
})
