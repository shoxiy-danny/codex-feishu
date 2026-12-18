// 单实例锁与孤儿进程清理回归测试
import test from 'node:test'
import assert from 'node:assert/strict'
import { spawn } from 'node:child_process'
import { existsSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { SingleInstance, reapOrphanCodexChildren } from '../src/lock.js'

function withTempDir(fn) {
  const dir = mkdtempSync(join(tmpdir(), 'codex-lock-test-'))
  return Promise.resolve()
    .then(() => fn(dir))
    .finally(() => rmSync(dir, { recursive: true, force: true }))
}

function spawnShortLivedChild() {
  return new Promise((resolve, reject) => {
    const child = spawn(process.execPath, ['-e', 'process.exit(0)'], { stdio: 'ignore' })
    const pid = child.pid
    child.once('error', reject)
    child.once('exit', () => resolve(pid))
  })
}

test('SingleInstance：首次加锁写入当前 PID，release 清理锁文件', () => withTempDir((dir) => {
  const lockPath = join(dir, 'nested', 'bridge.lock')
  const lock = new SingleInstance(lockPath)

  const res = lock.acquire()
  assert.deepEqual(res, { ok: true })
  assert.equal(existsSync(lockPath), true)
  const content = JSON.parse(readFileSync(lockPath, 'utf8'))
  assert.equal(content.pid, process.pid)
  assert.equal(typeof content.startedAt, 'string')

  lock.release()
  assert.equal(existsSync(lockPath), false)
}))

test('SingleInstance：活跃 PID 持有锁时拒绝加锁且不覆盖原锁文件', () => withTempDir(async (dir) => {
  const lockPath = join(dir, 'bridge.lock')
  const child = spawn(process.execPath, ['-e', 'setTimeout(() => {}, 30000)'], { stdio: 'ignore' })
  try {
    assert.ok(Number.isInteger(child.pid) && child.pid > 0)
    const holder = { pid: child.pid, startedAt: '2026-12-18T00:00:00.000Z' }
    writeFileSync(lockPath, JSON.stringify(holder))

    const lock = new SingleInstance(lockPath)
    const res = lock.acquire()
    assert.equal(res.ok, false)
    assert.deepEqual(res.holder, holder)
    assert.deepEqual(JSON.parse(readFileSync(lockPath, 'utf8')), holder)
  } finally {
    child.kill('SIGTERM')
    await new Promise((resolve) => child.once('exit', resolve))
  }
}))

test('SingleInstance：死亡 PID 陈旧锁自动回收并成功接管', () => withTempDir(async (dir) => {
  const lockPath = join(dir, 'bridge.lock')
  const deadPid = await spawnShortLivedChild()
  writeFileSync(lockPath, JSON.stringify({ pid: deadPid, startedAt: '2026-12-18T00:00:00.000Z' }))

  const lock = new SingleInstance(lockPath)
  const res = lock.acquire()
  assert.deepEqual(res, { ok: true })
  assert.equal(JSON.parse(readFileSync(lockPath, 'utf8')).pid, process.pid)

  lock.release()
  assert.equal(existsSync(lockPath), false)
}))

test('SingleInstance：异常或非法 PID（负数/零/小数/字符串/损坏 JSON）安全接管且不误调 process.kill', () => withTempDir((dir) => {
  const invalidPayloads = [
    '{not valid json',
    JSON.stringify({}),
    JSON.stringify({ pid: null }),
    JSON.stringify({ pid: 0 }),
    JSON.stringify({ pid: -1 }),
    JSON.stringify({ pid: -999 }),
    JSON.stringify({ pid: 1.5 }),
    JSON.stringify({ pid: '12345' }),
    JSON.stringify({ pid: Number.NaN }),
  ]

  const originalKill = process.kill
  const killCalls = []
  process.kill = (...args) => {
    killCalls.push(args)
    return originalKill.apply(process, args)
  }

  try {
    for (let i = 0; i < invalidPayloads.length; i += 1) {
      const lockPath = join(dir, `invalid-${i}.lock`)
      writeFileSync(lockPath, invalidPayloads[i])

      const lock = new SingleInstance(lockPath)
      const res = lock.acquire()
      assert.deepEqual(res, { ok: true }, `payload[${i}] 应安全接管`)
      assert.equal(JSON.parse(readFileSync(lockPath, 'utf8')).pid, process.pid)
      lock.release()
      assert.equal(existsSync(lockPath), false)
    }
    assert.deepEqual(killCalls, [], '非法 PID 不应调用 process.kill')
  } finally {
    process.kill = originalKill
  }
}))

test('reapOrphanCodexChildren：无匹配孤儿进程时通过原生方式安全返回空数组', () => {
  const logs = []
  const killed = reapOrphanCodexChildren('__nonexistent_codex_acp_binary_for_test__', (m) => logs.push(m))
  assert.deepEqual(killed, [])
  assert.deepEqual(logs, [])
})
