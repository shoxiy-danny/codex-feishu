// 单实例锁：同一时刻只允许一个桥进程。
// 启动时顺手清理 PPID=1 的孤儿 codex-acp 子进程（只认本桥的 codex-acp，绝不碰交互终端 codex）。
import { openSync, readFileSync, writeSync, closeSync, unlinkSync, existsSync, mkdirSync } from 'node:fs'
import { execSync } from 'node:child_process'
import { dirname } from 'node:path'

export class SingleInstance {
  #path
  #held = false

  constructor(path) {
    this.#path = path
  }

  get path() {
    return this.#path
  }

  acquire() {
    mkdirSync(dirname(this.#path), { recursive: true })

    for (let attempt = 0; attempt < 2; attempt++) {
      try {
        const fd = openSync(this.#path, 'wx')
        writeSync(fd, JSON.stringify({ pid: process.pid, startedAt: new Date().toISOString() }))
        closeSync(fd)
        this.#held = true
        this.#installExitHooks()
        return { ok: true }
      } catch (err) {
        if (err.code !== 'EEXIST') throw err
      }

      const holder = this.#read()
      if (holder && this.#isAlive(holder.pid)) {
        return { ok: false, holder }
      }
      try { unlinkSync(this.#path) } catch {}
    }
    return { ok: false, holder: this.#read() }
  }

  #read() {
    try {
      if (!existsSync(this.#path)) return null
      return JSON.parse(readFileSync(this.#path, 'utf8'))
    } catch {
      return null
    }
  }

  #isAlive(pid) {
    if (!pid || pid === process.pid) return false
    try {
      process.kill(pid, 0)
      return true
    } catch (err) {
      return err.code === 'EPERM'
    }
  }

  #installExitHooks() {
    process.once('exit', () => this.release())
  }

  release() {
    if (!this.#held) return
    this.#held = false
    try {
      const holder = this.#read()
      if (!holder || holder.pid === process.pid) unlinkSync(this.#path)
    } catch {}
  }
}

export function reapOrphanCodexChildren(codexAcpBin, log = () => {}) {
  let out = ''
  try {
    out = execSync('ps -eo pid,ppid,args', { encoding: 'utf8' })
  } catch {
    return []
  }
  const killed = []
  for (const line of out.split('\n')) {
    const m = line.trim().match(/^(\d+)\s+(\d+)\s+(.+)$/)
    if (!m) continue
    const [, pid, ppid, args] = m
    if (ppid !== '1') continue
    const trimmed = args.trim()
    const matchBin = codexAcpBin && trimmed.includes(codexAcpBin)
    const matchPkg = /@agentclientprotocol\/codex-acp\/dist\/index\.js\b/.test(trimmed)
    if (!matchBin && !matchPkg) continue
    try {
      process.kill(Number(pid), 'SIGTERM')
      killed.push(Number(pid))
      log(`[reap] 清理孤儿 codex-acp 子进程 pid=${pid}`)
    } catch (err) {
      log(`[reap] 清理失败 pid=${pid} ${err.message}`)
    }
  }
  return killed
}
