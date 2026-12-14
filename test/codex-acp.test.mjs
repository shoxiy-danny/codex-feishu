// Codex ACP 专项单测：覆盖模型/强度、配额归一化、卡片、Codex 工具解析、steering 回退与真实二进制冒烟。
import { test } from 'node:test'
import assert from 'node:assert/strict'
import { existsSync } from 'node:fs'
import { join, dirname } from 'node:path'
import { fileURLToPath } from 'node:url'
import { AcpClient } from '../src/acp-client.js'
import {
  currentEffort,
  currentModelId,
  effortConfigId,
  effortsFor,
  groupModels,
  modelAliasById,
  parseModelOverride,
  resolveTargetEffort,
} from '../src/models.js'
import {
  clearQuotaCache,
  formatQuotaTag,
  normalizeAcpQuota,
  peekQuotaCache,
  quotaHintForModel,
  updateQuotaSnapshot,
} from '../src/usage.js'
import { detailOf, toolDisplayName } from '../src/progress.js'
import {
  configCard,
  effortCard,
  loginCard,
  quotaCard,
  statusCard,
} from '../src/cards.js'
import { createChatScheduler } from '../src/turn-queue.js'
import { loadConfig, loadExtraMcpServers, normalizeMcpHeaders } from '../src/config.js'

const ROOT = dirname(dirname(fileURLToPath(import.meta.url)))
const CODEX_ACP_BIN = join(ROOT, 'node_modules', '.bin', 'codex-acp')

function makeCodexSession({ model = 'gpt-5.4-codex', effort = 'high', efforts = ['low', 'medium', 'high', 'xhigh'] } = {}) {
  return {
    sessionId: 'sess-codex-1',
    configOptions: [
      {
        id: 'model',
        category: 'model',
        currentValue: model,
        options: [
          { value: 'gpt-5.4-codex', name: '5.4 Codex' },
          { value: 'gpt-5.4', name: '5.4' },
          { value: 'gpt-5.4-mini', name: '5.4 Mini' },
          { value: 'gpt-6.3-astra', name: '6.3 Astra' },
        ],
      },
      {
        id: 'reasoning_effort',
        category: 'thought_level',
        currentValue: effort,
        options: efforts.map((v) => ({ value: v, name: v.toUpperCase() })),
      },
      {
        id: 'mode',
        category: 'mode',
        currentValue: 'permission-profile:full-guarded',
        options: [
          { value: 'agent', name: 'Auto review' },
          { value: 'agent-full-access', name: 'Full access' },
          { value: 'permission-profile:full-guarded', name: 'full-guarded' },
        ],
      },
    ],
  }
}

test('models.js：适配 reasoning_effort、GPT/Codex 分组与动态别名', () => {
  const s = makeCodexSession()
  assert.equal(currentModelId(s), 'gpt-5.4-codex')
  assert.equal(effortConfigId(s), 'reasoning_effort')
  assert.equal(currentEffort(s), 'high')
  assert.deepEqual(effortsFor(s, 'gpt-5.4-codex'), ['low', 'medium', 'high', 'xhigh'])
  assert.equal(resolveTargetEffort(s, 'gpt-5.4-codex', 'max'), 'xhigh')

  assert.equal(modelAliasById('gpt-5.4-codex'), 'c54')
  assert.equal(modelAliasById('gpt-5.4'), 'g54')
  assert.equal(modelAliasById('gpt-6.3-astra'), 'g63a')
  assert.equal(modelAliasById('gpt-6.5-codex-mini'), 'c65m')

  assert.deepEqual(parseModelOverride('/c54 审一下代码', s), {
    alias: 'c54',
    modelId: 'gpt-5.4-codex',
    body: '审一下代码',
  })
  assert.deepEqual(parseModelOverride('/gpt-6.3-astra 跑个基准', s), {
    alias: 'gpt-6.3-astra',
    modelId: 'gpt-6.3-astra',
    body: '跑个基准',
  })
  assert.equal(parseModelOverride('/clear', s), null)

  const groups = groupModels(s.configOptions[0].options, 'gpt-5.4-codex')
  assert.equal(groups[0].key, 'codex')
  assert.equal(groups[1].key, 'gpt')
})

test('usage.js：将 codex-acp quota/status (usedPercent + PT5H/P7D) 准确转换为剩余比例与绿头标签', () => {
  clearQuotaCache()
  const raw = {
    pools: [
      {
        poolId: 'codex',
        label: 'Codex',
        meters: [
          { meterId: 'primary', usedPercent: 42, window: 'PT5H', resetsAt: '2026-12-13T12:00:00Z' },
          { meterId: 'secondary', usedPercent: 18, window: 'P7D', resetsAt: '2026-12-18T00:00:00Z' },
        ],
      },
      {
        poolId: 'credits',
        label: 'Credits',
        meters: [
          { meterId: 'balance', remaining: 12.5, unit: 'USD' },
        ],
      },
    ],
  }
  const q = normalizeAcpQuota(raw)
  assert.equal(q.groups.length, 1)
  assert.equal(q.groups[0].name, 'Codex')
  assert.equal(q.groups[0].buckets[0].window, '5h')
  assert.ok(Math.abs(q.groups[0].buckets[0].remaining - 0.58) < 1e-6)
  assert.equal(q.groups[0].buckets[1].window, 'weekly')
  assert.ok(Math.abs(q.groups[0].buckets[1].remaining - 0.82) < 1e-6)
  assert.equal(q.extras.length, 1)
  assert.equal(q.extras[0].remaining, 12.5)

  updateQuotaSnapshot(raw)
  assert.ok(peekQuotaCache()?.value)
  assert.equal(formatQuotaTag(q, 'gpt-5.4-codex'), '5h-58% wk-82%')

  const lowQ = normalizeAcpQuota({
    pools: [{
      poolId: 'codex',
      label: 'Codex',
      meters: [{ meterId: 'primary', usedPercent: 92, window: 'PT5H', resetsAt: '2026-12-13T12:00:00Z' }],
    }],
  })
  const hint = quotaHintForModel(lowQ, 'gpt-5.4-codex')
  assert.equal(hint.low, true)
  assert.match(hint.summary, /8\.0%/)
  clearQuotaCache()
})

test('progress.js：识别 codex-acp McpToolReporter 与 CommandReporter 工具格式', () => {
  assert.equal(
    toolDisplayName('execute', { server: 'feishu', tool: 'send_file', arguments: { file_path: '/tmp/a.html' } }, 'feishu: send_file'),
    'SendFile',
  )
  assert.equal(
    detailOf('execute', { server: 'feishu', tool: 'send_file', arguments: { file_path: '/tmp/a.html' } }, 'feishu: send_file'),
    '/tmp/a.html',
  )
  assert.equal(
    toolDisplayName('execute', { server: 'docs-mcp', tool: 'web_search', arguments: { query: 'OpenAI Codex' } }, 'docs-mcp: web_search'),
    'Docs-mcp:web_search',
  )
  assert.equal(
    detailOf('execute', { server: 'docs-mcp', tool: 'web_search', arguments: { query: 'OpenAI Codex' } }, 'docs-mcp: web_search'),
    'OpenAI Codex',
  )
  assert.equal(
    toolDisplayName('execute', { command: ['bash', '-lc', 'npm test'] }, 'npm test'),
    'Bash',
  )
  assert.equal(
    detailOf('execute', { command: ['bash', '-lc', 'npm test'] }, 'npm test'),
    'npm test',
  )
})

test('cards.js：loginCard、effortCard(reasoning_effort)、configCard、quotaCard 与 statusCard(未登录态)', () => {
  const s = makeCodexSession()
  const mc = configCard({ session: s })
  assert.equal(mc.schema, '2.0')
  assert.equal(mc.header.title.content, '切换模型')

  const ec = effortCard({ session: s, currentId: 'gpt-5.4-codex' })
  assert.equal(ec.schema, '2.0')
  const jsonEc = JSON.stringify(ec)
  assert.match(jsonEc, /"id":"reasoning_effort"/)

  const lc = loginCard({ url: 'https://auth.openai.com/codex/device', code: 'ABCD-12345' })
  assert.equal(lc.schema, '2.0')
  assert.match(JSON.stringify(lc), /ABCD-12345/)
  assert.match(JSON.stringify(lc), /open_url/)

  const sc = statusCard({
    botName: 'CodexBot',
    authState: { state: 'unauthenticated', label: 'Not logged in' },
    host: { hostname: 'vps-demo', mem: { total: 8e9, used: 2e9 }, disk: { total: 100e9, used: 20e9 }, cpu: { n: 6, pct: 10 } },
  })
  assert.match(JSON.stringify(sc), /未登录/)

  const qc = quotaCard({ quota: null, authenticated: false })
  assert.match(JSON.stringify(qc), /\/login/)
})

test('turn-queue.js：异步 steer 失败时 requeue 无损回退排队且不丢消息', async () => {
  const ran = []
  let releaseFirst
  const firstGate = new Promise((r) => { releaseFirst = r })
  const scheduler = createChatScheduler({
    burstWaitMs: 20,
    onDispatch: async (chatId, batch) => {
      ran.push(batch.text)
      if (ran.length === 1) await firstGate
    },
    onSteer: (chatId, batch) => {
      // 模拟异步返回 promptRequired 后回退排队
      setTimeout(() => scheduler.requeue(chatId, batch), 5)
      return true
    },
  })

  scheduler.enqueue('r1', { text: '第一轮', blocks: [], hasAttachment: false })
  scheduler.enqueue('r1', { text: '插话回退', blocks: [], hasAttachment: false })
  await new Promise((r) => setTimeout(r, 25))
  assert.equal(scheduler.pendingCount('r1'), 1)
  releaseFirst()
  await new Promise((r) => setTimeout(r, 25))
  assert.deepEqual(ran, ['第一轮', '插话回退'])
})

test('config.js：extraMcpServers 支持数组/对象 headers 自动规范化为 ACP 标准数组', () => {
  assert.deepEqual(
    normalizeMcpHeaders({ Authorization: 'Bearer tok', 'X-App': 'demo' }),
    [
      { name: 'Authorization', value: 'Bearer tok' },
      { name: 'X-App', value: 'demo' },
    ],
  )
  const list = loadExtraMcpServers({
    json: JSON.stringify([
      { name: 'docs', type: 'http', url: 'https://mcp.example.com/mcp', headers: { Authorization: 'Bearer abc' } },
      { name: 'std', type: 'http', url: 'https://mcp.example.com/v2', headers: [{ name: 'X-Key', value: '123' }] },
    ]),
  })
  assert.equal(list.length, 2)
  assert.deepEqual(list[0].headers, [{ name: 'Authorization', value: 'Bearer abc' }])
  assert.deepEqual(list[1].headers, [{ name: 'X-Key', value: '123' }])

  const disabled = loadConfig({
    envFile: {
      FEISHU_APP_ID: 'cli_a',
      FEISHU_APP_SECRET: 'sec_a',
      ENABLE_MCP: '0',
      MCP_SERVERS_JSON: JSON.stringify([{ name: 'docs', type: 'http', url: 'https://mcp.example.com/mcp' }]),
    },
    env: {},
  })
  assert.deepEqual(disabled.extraMcpServers, [])
})

test('真实 codex-acp 二进制 initialize + auth/status 冒烟（存在二进制时自动执行）', { skip: !existsSync(CODEX_ACP_BIN) }, async () => {
  const client = new AcpClient({ bin: CODEX_ACP_BIN, args: [] })
  client.start()
  try {
    const init = await client.initialize()
    assert.equal(init.agentInfo?.name, '@agentclientprotocol/codex-acp')
    const caps = client.capabilities()
    assert.equal(caps.quota, true)
    assert.equal(caps.steering, true)
    assert.equal(caps.loadSession, true)
    assert.equal(caps.image, true)
    assert.ok(caps.authMethods.includes('chat-gpt-device-code'))
    const auth = await client.authStatus()
    assert.ok(['authenticated', 'unauthenticated'].includes(auth.state))
  } finally {
    client.close()
  }
})
