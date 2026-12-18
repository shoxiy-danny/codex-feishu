// 单实例锁：同一时刻只允许一个桥进程。
// 启动时顺手清理 PPID=1 的孤儿 codex-acp 子进程（只认本桥的 codex-acp，绝不碰交互终端 codex）。
import { openSync, readFileSync, readdirSync, writeSync, closeSync, unlinkSync, existsSync, mkdirSync } from 'node:fs'
import { execFileSync } from 'node:child_process'
import { dirname } from 'node:path'

export class SingleInstance {
  #path
  #held = false
  #onExit = null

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
    if (!Number.isInteger(pid) || pid <= 0 || pid === process.pid) return false
    try {
      process.kill(pid, 0)
      return true
    } catch (err) {
      return err.code === 'EPERM'
    }
  }

  #installExitHooks() {
    if (this.#onExit) return
    this.#onExit = () => this.release()
    process.once('exit', this.#onExit)
  }

  release() {
    if (this.#onExit) {
      process.off('exit', this.#onExit)
      this.#onExit = null
    }
    if (!this.#held) return
    this.#held = false
    try {
      const holder = this.#read()
      if (!holder || holder.pid === process.pid) unlinkSync(this.#path)
    } catch {}
  }
}

function listOrphanProcessesFromProc(procRoot = '/proc') {
  const result = []
  let entries
  try {
    entries = readdirSync(procRoot)
  } catch {
    return null
  }
  for (const name of entries) {
    if (!/^\d+$/.test(name)) continue
    const pid = Number(name)
    if (!Number.isInteger(pid) || pid <= 0 || pid === process.pid) continue
    try {
      const stat = readFileSync(`${procRoot}/${pid}/stat`, 'utf8')
      const closeParen = stat.lastIndexOf(')')
      if (closeParen === -1) continue
      const fields = stat.slice(closeParen + 1).trim().split(/\s+/)
      if (fields[1] !== '1') continue
      const args = readFileSync(`${procRoot}/${pid}/cmdline`, 'utf8').replace(/\0+/g, ' ').trim()
      if (args) result.push({ pid, args })
    } catch {
      // 进程可能在遍历期间退出或无权限读取，忽略即可
    }
  }
  return result
}

function listOrphanProcessesFromPs() {
  let out = ''
  try {
    out = execFileSync('ps', ['-eo', 'pid,ppid,args'], { encoding: 'utf8' })
  } catch {
    return []
  }
  const result = []
  for (const line of out.split('\n')) {
    const m = line.trim().match(/^(\d+)\s+(\d+)\s+(.+)$/)
    if (!m) continue
    const pid = Number(m[1])
    const ppid = m[2]
    const args = m[3].trim()
    if (ppid !== '1' || !Number.isInteger(pid) || pid <= 0 || pid === process.pid) continue
    if (args) result.push({ pid, args })
  }
  return result
}

export function reapOrphanCodexChildren(codexAcpBin, log = () => {}) {
  const orphans = (process.platform === 'linux' ? listOrphanProcessesFromProc() : null)
    ?? listOrphanProcessesFromPs()
  const killed = []
  for (const { pid, args } of orphans) {
    if (!Number.isInteger(pid) || pid <= 0 || pid === process.pid) continue
    const matchBin = codexAcpBin && args.includes(codexAcpBin)
    const matchPkg = /@agentclientprotocol\/codex-acp\/dist\/index\.js\b/.test(args)
    if (!matchBin && !matchPkg) continue
    try {
      process.kill(pid, 'SIGTERM')
      killed.push(pid)
      log(`[reap] 清理孤儿 codex-acp 子进程 pid=${pid}`)
    } catch (err) {
      log(`[reap] 清理失败 pid=${pid} ${err.message}`)
    }
  }
  return killed
}
