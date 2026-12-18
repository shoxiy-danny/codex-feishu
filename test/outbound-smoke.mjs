// 出站发文件测试（MCP Streamable HTTP + ACP 数组 headers + LarkBridge.sendFile mock）
import assert from 'node:assert/strict'
import { mkdtempSync, rmSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { OutboundMcpServer, OutboundRouteMatcher, parseFeishuToolName } from '../src/outbound-mcp.js'
import { LarkBridge } from '../src/lark.js'

const work = mkdtempSync(join(tmpdir(), 'codex-outbound-test-'))

function headersToObj(list) {
  const out = {}
  if (Array.isArray(list)) {
    for (const h of list) {
      if (h?.name) out[h.name] = h.value
    }
    return out
  }
  return list || {}
}

let passed = 0
async function test(name, fn) {
  await fn()
  passed += 1
  console.log(`✓ ${name}`)
}

async function rpc(url, headers, body) {
  const res = await fetch(url, {
    method: 'POST',
    headers: { 'content-type': 'application/json', accept: 'application/json, text/event-stream', ...headersToObj(headers) },
    body: JSON.stringify(body),
  })
  const text = await res.text()
  return { status: res.status, headers: res.headers, json: text ? JSON.parse(text) : null }
}

try {
  const calls = []
  const mcp = new OutboundMcpServer({
    sendFile: async (chatId, filePath, opts) => {
      calls.push({ chatId, filePath, opts })
      if (String(filePath).includes('fail')) throw new Error('模拟失败')
      return `已发送到 ${chatId}: ${filePath}`
    },
  })
  const { port } = await mcp.start()
  assert.ok(port > 0, '应绑定随机端口')

  const shared = mcp.mcpServer()
  assert.equal(Array.isArray(shared.headers), true, 'ACP HTTP MCP headers 必须为数组 [{name,value}]')
  assert.equal(shared.headers[0].name, 'Authorization')
  assert.match(shared.headers[0].value, /^Bearer [0-9a-f]{64}$/)

  const cfgA = mcp.mcpServerFor('oc_chat_A')
  const cfgB = mcp.mcpServerFor('oc_chat_B')

  await test('无鉴权返回 401', async () => {
    const r = await rpc(cfgA.url, [], { jsonrpc: '2.0', id: 1, method: 'ping' })
    assert.equal(r.status, 401)
  })

  await test('GET 返回 405，DELETE 返回 204', async () => {
    const h = headersToObj(cfgA.headers)
    const g = await fetch(cfgA.url, { method: 'GET', headers: h })
    assert.equal(g.status, 405)
    const d = await fetch(cfgA.url, { method: 'DELETE', headers: h })
    assert.equal(d.status, 204)
  })

  await test('MCP 握手与 tools/list 正常返回 send_file', async () => {
    const init = await rpc(cfgA.url, cfgA.headers, {
      jsonrpc: '2.0',
      id: 1,
      method: 'initialize',
      params: { protocolVersion: '2025-06-18', capabilities: {}, clientInfo: { name: 'test', version: '1' } },
    })
    assert.equal(init.status, 200)
    assert.equal(init.json.result.protocolVersion, '2025-06-18')
    assert.ok(init.headers.get('mcp-session-id'))

    const notif = await rpc(cfgA.url, cfgA.headers, { jsonrpc: '2.0', method: 'notifications/initialized' })
    assert.equal(notif.status, 202)

    const list = await rpc(cfgA.url, cfgA.headers, { jsonrpc: '2.0', id: 2, method: 'tools/list' })
    assert.equal(list.status, 200)
    assert.equal(list.json.result.tools.length, 1)
    assert.equal(list.json.result.tools[0].name, 'send_file')
    assert.deepEqual(list.json.result.tools[0].annotations, {
      readOnlyHint: false,
      destructiveHint: false,
      idempotentHint: false,
      openWorldHint: true,
    })
    for (const k of ['readOnlyHint', 'destructiveHint', 'idempotentHint', 'openWorldHint']) {
      assert.equal(typeof list.json.result.tools[0].annotations[k], 'boolean', `send_file.${k} 必须为 boolean`)
    }
  })

  await test('tools/call 按 URL 的 chatId 精准隔离投递', async () => {
    const rA = await rpc(cfgA.url, cfgA.headers, {
      jsonrpc: '2.0',
      id: 3,
      method: 'tools/call',
      params: { name: 'send_file', arguments: { file_path: '/tmp/a.html' } },
    })
    const rB = await rpc(cfgB.url, cfgB.headers, {
      jsonrpc: '2.0',
      id: 4,
      method: 'tools/call',
      params: { name: 'send_file', arguments: { file_path: '/tmp/b.png', voice: false } },
    })
    assert.equal(rA.json.result.isError, false)
    assert.equal(rB.json.result.isError, false)
    assert.equal(calls[0].chatId, 'oc_chat_A')
    assert.equal(calls[1].chatId, 'oc_chat_B')
  })

  await test('OutboundRouteMatcher 识别 codex-acp McpToolReporter 格式并双 Bot 零串台', async () => {
    assert.equal(parseFeishuToolName('', { server: 'feishu', tool: 'send_file' }), 'send_file')
    assert.equal(parseFeishuToolName('execute', {}, 'feishu: rename_session'), 'rename_session')
    assert.equal(parseFeishuToolName('mcp__feishu__buzz_user'), 'buzz_user')

    const router = new OutboundRouteMatcher()
    assert.equal(router.recordToolCall({
      routeKey: 'app1::oc_alpha',
      appId: 'app1',
      chatId: 'oc_alpha',
      toolCallId: 'call_1',
      rawName: 'execute',
      title: 'feishu: send_file',
      args: { server: 'feishu', tool: 'send_file', arguments: { file_path: '/tmp/alpha.html' } },
    }), true)
    assert.equal(router.recordToolCall({
      routeKey: 'app2::oc_beta',
      appId: 'app2',
      chatId: 'oc_beta',
      toolCallId: 'call_2',
      rawName: 'execute',
      title: 'feishu: send_file',
      args: { server: 'feishu', tool: 'send_file', arguments: { file_path: '/tmp/beta.png' } },
    }), true)

    const hitBeta = router.resolve({ toolName: 'send_file', args: { file_path: '/tmp/beta.png' } })
    const hitAlpha = router.resolve({ toolName: 'send_file', args: { file_path: '/tmp/alpha.html' } })
    assert.equal(hitBeta?.chatId, 'oc_beta')
    assert.equal(hitBeta?.appId, 'app2')
    assert.equal(hitAlpha?.chatId, 'oc_alpha')
    assert.equal(hitAlpha?.appId, 'app1')
  })

  await test('sendFile 异常返回 isError=true 不抛 500', async () => {
    const r = await rpc(cfgA.url, cfgA.headers, {
      jsonrpc: '2.0',
      id: 5,
      method: 'tools/call',
      params: { name: 'send_file', arguments: { file_path: '/tmp/fail.html' } },
    })
    assert.equal(r.status, 200)
    assert.equal(r.json.result.isError, true)
    assert.match(r.json.result.content[0].text, /模拟失败/)
  })

  const sent = []
  const fakeClient = {
    im: {
      image: {
        create: async (p) => {
          p.data?.image?.on?.('error', () => {})
          p.data?.image?.destroy?.()
          sent.push({ api: 'image.create', data: p.data })
          return { image_key: 'img_k_1' }
        },
      },
      file: {
        create: async (p) => {
          p.data?.file?.on?.('error', () => {})
          p.data?.file?.destroy?.()
          sent.push({ api: 'file.create', file_type: p.data.file_type, file_name: p.data.file_name })
          return { file_key: 'file_k_1' }
        },
      },
      message: {
        create: async (p) => {
          sent.push({ api: 'message.create', receive_id: p.data.receive_id, msg_type: p.data.msg_type, content: JSON.parse(p.data.content) })
          return { data: { message_id: `om_${sent.length}` } }
        },
      },
    },
  }
  const bridge = new LarkBridge({ client: fakeClient })

  const htmlFile = join(work, 'hello.html')
  const pngFile = join(work, 'pic.png')
  const opusFile = join(work, 'note.opus')
  const emptyFile = join(work, 'empty.txt')
  writeFileSync(htmlFile, '<!doctype html><title>Hi</title><h1>Hi</h1>')
  writeFileSync(pngFile, Buffer.from([0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a]))
  writeFileSync(opusFile, Buffer.from('OggS-fake-opus'))
  writeFileSync(emptyFile, '')

  await test('LarkBridge.sendFile 校验与三种出站格式', async () => {
    await assert.rejects(() => bridge.sendFile('oc_1', join(work, 'nope.html')), /文件不存在/)
    await assert.rejects(() => bridge.sendFile('oc_1', emptyFile), /文件为空/)
    await assert.rejects(() => bridge.sendFile('oc_1', work), /不是普通文件/)

    sent.length = 0
    assert.match(await bridge.sendFile('oc_1', htmlFile), /文件已发送/)
    assert.equal(sent[1].msg_type, 'file')

    sent.length = 0
    assert.match(await bridge.sendFile('oc_1', pngFile), /图片已发送/)
    assert.equal(sent[1].msg_type, 'image')

    sent.length = 0
    assert.match(await bridge.sendFile('oc_1', opusFile, { voice: true, text: '你好世界' }), /语音已发送并附文字/)
    assert.equal(sent[1].msg_type, 'audio')
    assert.equal(sent[2].msg_type, 'text')
  })

  await mcp.close()
  console.log(`\n全部通过 (${passed} 项)`)
} finally {
  rmSync(work, { recursive: true, force: true })
}
