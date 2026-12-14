// 高危操作拦截判定（纯字符串规则 + 嵌套 shell 载荷递归解包，适配 Codex ACP 工具与动态权限选项）。
import { homedir } from 'node:os'
import { dirname, isAbsolute, resolve } from 'node:path'

const HOME = homedir().replace(/\/+$/, '')

const SKILL_RE = /(?:^|\/)\.(?:claude|codex|agents|gemini)\/skills(?:\/|$)/
const GIT_DIR_RE = /(?:^|\/)\.git(?:\/|$)/

const PROJECTS = `${HOME}/Projects`

// 家目录下这些顶层条目是重要资产，删它们本身必须弹出审批；删里面的子目录不拦。
const PROTECTED_HOME = new Set([
  'Projects', 'Documents', 'Desktop', 'Downloads', 'logs',
])
const PROTECTED_HIDDEN = new Set([
  '.codex', '.claude', '.gemini', '.agents',
  '.ssh', '.gnupg', '.config', '.local', '.aws', '.kube', '.git',
])

// 一次性产物目录：删这些不拦（含 ~/.cache 之类的隐藏目录）。
const DISPOSABLE_RE = /(?:^|\/)(?:node_modules|__pycache__|\.pytest_cache|\.cache|\.npm|\.pnpm-store|dist|build|out|target|\.next|\.nuxt|coverage|\.turbo|\.venv|venv)(?:\/|$)/

const RM_TOKEN = /(?:^|[;&|\n`\s(])(?:sudo\s+)*(?:\/bin\/)?rm(?:\s|$)/
const FIND_DELETE = /\bfind\b[\s\S]{0,240}\s-(?:delete|exec)\b/
const XARGS_RM = /\bxargs\b[\s\S]{0,80}\brm\b/
const GIT_CLEAN_FORCE = /\bgit\s+clean\b[\s\S]{0,40}(?:-[a-zA-Z]*f|-f)/
const GIT_RESET_HARD = /\bgit\s+reset\s+(?:--hard|--merge|--keep)\b/
const GIT_CHECKOUT_BROAD = /\bgit\s+checkout\s+(?:--\s+)?(?:\.|:\S)/
const GIT_RESTORE_BROAD = /\bgit\s+restore\b[\s\S]{0,60}(?:\s\.|\s--worktree|\s--source|\s\*)/
const MKFS = /\bmkfs(?:\.\w+)?\b/
const DD_DISK = /\bdd\b[\s\S]{0,80}\bof=\/dev\/(?!null\b|zero\b|stdout\b|stderr\b|tty\b|urandom\b)/
const SHRED = /\bshred\b/
const WIPEFS = /\bwipefs\b/
const DROP_DB = /\b(?:drop\s+database|drop\s+schema|truncate\s+table)\b/i
const FORCE_PUSH = /\bgit\s+push\b[\s\S]{0,60}(?:--force|--force-with-lease|-f)\b/
const GIT_PUSH_DELETE = /\bgit\s+push\b[\s\S]{0,40}--delete\b/

function stripQuotes(token) {
  return String(token || '').replace(/^['"]|['"]$/g, '')
}

const HOME_PREFIX_RE = /^(?:~|\$HOME|\$\{HOME\})(?:\/|$)/
const SHELL_VAR_RE = /\$\(|\$\{|\$[A-Za-z0-9_@*#?$!-]|`/

function isDynamicPath(token) {
  if (HOME_PREFIX_RE.test(token)) return false
  return SHELL_VAR_RE.test(token)
}

function expandHome(path) {
  if (path === '~' || path === '$HOME' || path === '${HOME}') return HOME
  if (path.startsWith('~/')) return HOME + path.slice(1)
  if (path.startsWith('$HOME/')) return HOME + path.slice(5)
  if (path.startsWith('${HOME}/')) return HOME + path.slice(7)
  return path
}

function normalize(path) {
  const expanded = expandHome(stripQuotes(path)).replace(/\/+$/, '') || '/'
  return expanded.replace(/\/{2,}/g, '/')
}

function isProtectedDir(abs) {
  if (abs === '/' || abs === HOME) return true
  if (dirname(abs) === '/') return true
  if (dirname(abs) === HOME) {
    const base = abs.slice(HOME.length + 1)
    if (PROTECTED_HOME.has(base)) return true
    if (base.startsWith('.')) return PROTECTED_HIDDEN.has(base)
    return false
  }
  if (dirname(abs) === PROJECTS) return true
  return false
}

export function isDangerousRemovalPath(rawPath, cwd = HOME) {
  const token = stripQuotes(rawPath)
  if (!token) return true
  if (token === '.' || token === '..') return true
  if (/^\*+$/.test(token) || /^\.\.?\/+\**$/.test(token) || /^\.\.?\/+\*+$/.test(token)) return true
  if (isDynamicPath(token)) return false

  const expanded = expandHome(token)
  const bare = expanded.replace(/\/+$/, '').replace(/\/\*+$/, '')
  const target = bare || expanded
  const absolute = isAbsolute(target) ? normalize(target) : normalize(resolve(cwd, target))

  if (GIT_DIR_RE.test(`${absolute}/`)) return true
  if (DISPOSABLE_RE.test(absolute)) return false
  return isProtectedDir(absolute)
}

const RM_TOKEN_GLOBAL = /(?:^|[;&|\n`\s(])(?:sudo\s+)*(?:\/bin\/)?rm(?=\s|$)/g

function parseRmArgs(rest) {
  const cut = rest.search(/[;&|\n)`}]/)
  const args = (cut < 0 ? rest : rest.slice(0, cut)).trim()
  const out = []
  let seenEnd = false
  for (const token of args.split(/\s+/).filter(Boolean)) {
    if (!seenEnd && token === '--') {
      seenEnd = true
      continue
    }
    if (!seenEnd && token.startsWith('-') && token !== '-' && token !== '--') continue
    out.push(token)
  }
  return out
}

function findLooksBroad(segment) {
  const at = segment.search(/\bfind\b/)
  if (at < 0) return true
  const seg = segment.slice(at).split(/[;|&\n)]/)[0]
  if (/\s-(?:name|path|iname|ipath|regex|type|size|newer)\b/.test(seg)) return false
  const start = seg.replace(/^\s*find\s+/, '').split(/\s+/).filter((t) => t && !t.startsWith('-'))[0] || '.'
  return isDangerousRemovalPath(start)
}

function xargsLooksBroad(segment) {
  const m = segment.match(/\bxargs\b[\s\S]{0,80}\brm\b/)
  if (!m) return true
  const head = segment.slice(0, m.index + 5)
  if (/\bfind\b/.test(head)) return findLooksBroad(head)
  if (/\*\.[A-Za-z0-9]+/.test(head)) return false
  return true
}

function rmCallsInSegment(segment) {
  const calls = []
  for (const m of segment.matchAll(RM_TOKEN_GLOBAL)) {
    const ownedByXargs = /\bxargs\b[\s\S]{0,40}$/.test(segment.slice(0, m.index))
    if (ownedByXargs) continue
    calls.push(parseRmArgs(segment.slice(m.index + m[0].length)))
  }
  return calls
}

function rmLooksBroad(segment) {
  const calls = rmCallsInSegment(segment)
  if (!calls.length) return false
  return calls.some((paths) => {
    if (paths.length === 0) return true
    if (paths.every((path) => SKILL_RE.test(normalize(path)))) return false
    return paths.some((path) => isDangerousRemovalPath(path))
  })
}

function maskText(command) {
  let out = command.replace(/<<-?\s*(['"]?)(\w+)\1[\s\S]*?(?:\n\s*\2\s*(?:\n|$)|$)/g, ' ')
  out = out.replace(/(^|[;&|]\s*)#[^\n]*/g, '$1 ')
  return out
}

function codeOnly(command) {
  let out = command.replace(/<<-?\s*(['"]?)(\w+)\1[\s\S]*?(?:\n\s*\2\s*(?:\n|$)|$)/g, ' ')
  out = out.replace(/'(?:[^']*)'/g, "''")
  out = out.replace(/"(?:[^"\\]|\\.)*"/g, '""')
  out = out.replace(/(^|\s)#[^\n]*/g, '$1 ')
  return out
}

function shellPayloads(command) {
  const out = []
  const re = /\b(?:bash|sh|zsh|dash)(?:\s+-[a-zA-Z]+)*\s+-[a-zA-Z]*c\s+(['"])([\s\S]*?)\1/g
  let m
  while ((m = re.exec(command))) out.push(m[2])
  return out
}

// 兼容字符串命令与 Codex 数组形式命令（如 ['bash', '-lc', 'rm -rf /']）
export function extractShellCommand(args, title = '') {
  const raw = args?.command ?? args?.CommandLine ?? args?.cmd
  if (Array.isArray(raw)) {
    const parts = raw.map((x) => String(x ?? ''))
    if (
      parts.length >= 3
      && /(?:^|\/)(?:bash|sh|zsh|dash)$/.test(parts[0])
      && /^-[a-zA-Z]*c$/.test(parts[1])
    ) {
      return parts.slice(2).join(' ')
    }
    return parts.join(' ')
  }
  if (typeof raw === 'string' && raw.trim()) return raw
  return String(title || '')
}

// 识别 MCP 工具调用（兼容 mcp_* 前缀与 codex-acp 的 rawInput={server,tool} / title="server: tool"）
export function isMcpToolCall(toolCall = {}) {
  const name = String(toolCall?.name || '').trim()
  if (/^mcp[_:]/i.test(name)) return true
  const rawInput = toolCall?.args || toolCall?.rawInput || {}
  if (rawInput && typeof rawInput === 'object' && typeof rawInput.server === 'string' && typeof rawInput.tool === 'string') {
    return true
  }
  const title = String(toolCall?.title || '').trim()
  if (/^[a-z0-9_-]+:\s+[a-z0-9_-]+$/i.test(title) && !/^(?:bash|sh|zsh|read|edit|write)$/i.test(title.split(':')[0])) {
    return true
  }
  return false
}

const SHELL_TOOL_NAMES = new Set(['bash', 'run_command', 'shell', 'exec', 'exec_command', 'commandexecution', 'unified_exec'])

export function classifyDanger(name, args, { kind = '', title = '' } = {}) {
  const normName = String(name || '').trim().toLowerCase()
  const normKind = String(kind || '').trim().toLowerCase()
  const hasMcpInput = Boolean(args && typeof args === 'object' && typeof args.server === 'string' && typeof args.tool === 'string')
  if (hasMcpInput) return null

  const isShell = SHELL_TOOL_NAMES.has(normName) || (normKind === 'execute' && !/^mcp[_:]/i.test(normName))
  if (!isShell) return null
  const command = extractShellCommand(args, title)
  if (!command.trim()) return null
  return classifyCommand(command)
}

function classifyCommand(command) {
  const masked = maskText(command)
  const strict = codeOnly(command)
  const kind = regexDanger(masked, strict)
  if (kind) return kind

  for (const payload of shellPayloads(command)) {
    const k = classifyCommand(payload)
    if (k) return k
  }

  const segments = masked.split(/(?:&&|\|\||;|\n)/).map((s) => s.trim()).filter(Boolean)
  for (const seg of segments) {
    if ((FIND_DELETE.test(seg) && findLooksBroad(seg)) || (XARGS_RM.test(seg) && xargsLooksBroad(seg))) {
      return '批量删除'
    }
    if (RM_TOKEN.test(seg) && rmLooksBroad(seg)) {
      return '未点名或大范围 rm'
    }
  }
  return null
}

function regexDanger(text, strict) {
  if (MKFS.test(text) || DD_DISK.test(text) || SHRED.test(text) || WIPEFS.test(text)) {
    return '磁盘擦除'
  }
  if (DROP_DB.test(text)) return '删库'
  if (FORCE_PUSH.test(strict) || GIT_PUSH_DELETE.test(strict)) return '破坏性 git push'
  if (GIT_CLEAN_FORCE.test(strict) || GIT_RESET_HARD.test(strict) || GIT_CHECKOUT_BROAD.test(strict) || GIT_RESTORE_BROAD.test(strict)) {
    return '破坏性 git 回退'
  }
  return null
}

// 从 ACP session/request_permission 的动态 options 数组中按意图挑出真实 optionId
// intent: 'allow_once' | 'allow_always' | 'reject_once'
export function pickPermissionOption(options, intent = 'allow_once') {
  const list = Array.isArray(options) ? options.filter((o) => o && typeof o.optionId === 'string') : []
  if (!list.length) {
    return intent === 'reject_once' ? 'reject' : 'allow'
  }
  const byKind = (k) => list.find((o) => o.kind === k)?.optionId
  if (intent === 'allow_always') {
    return byKind('allow_always') || byKind('allow_once') || list[0].optionId
  }
  if (intent === 'allow_once') {
    return byKind('allow_once') || byKind('allow_always') || list[0].optionId
  }
  // reject_once：优先 decline / reject_permissions，再回退 cancel 或任意 reject_*
  const rejects = list.filter((o) => o.kind === 'reject_once' || o.kind === 'reject_always')
  const prefer = rejects.find((o) => /decline|reject/i.test(o.optionId)) || rejects[0]
  return prefer?.optionId || 'reject'
}
