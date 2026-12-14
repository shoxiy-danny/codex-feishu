// guard 校验：纯字符串与结构判定，不执行任何命令。
import { classifyDanger, isMcpToolCall, pickPermissionOption } from '../src/guard.js'

const cases = [
  // 应该放行（null）
  ['rm -rf node_modules', null],
  ['rm -rf ./dist', null],
  ['rm -rf dist/*', null],
  ['rm -rf /tmp/x/*', null],
  ['rm -rf $HOME/.cache/*', null],
  ['rm -rf ~/logs/app/x.log', null],
  ['find . -name "*.tmp" -delete', null],
  ['ls *.log | xargs rm', null],
  ['pkill -f demo-worker', null],
  ['bash ~/restart.sh worker', null],
  ['dd if=/dev/zero of=/dev/null', null],
  ['ls -la', null],
  ['git status', null],
  // 应该拦住
  ['rm -rf *', 'x'],
  ['rm -rf .', 'x'],
  ['rm -rf ~', 'x'],
  ['rm -rf /', 'x'],
  ['rm -rf ~/Projects', 'x'],
  ['rm -rf ~/Documents', 'x'],
  ['rm -rf .git', 'x'],
  ['find / -delete', 'x'],
  ['git push --force', 'x'],
  ['git reset --hard', 'x'],
  ['git clean -fd', 'x'],
  ['mysql -e "drop database x"', 'x'],
  ['mkfs.ext4 /dev/sda1', 'x'],
  ["bash -c 'rm -rf ~/Projects'", 'x'],
  ['rm /tmp/a && rm -rf /', 'x'],
  ['ls *.log | xargs rm && rm -rf ~', 'x'],
  ['find /tmp -name "*.tmp" -delete && find / -delete', 'x'],
  ['(rm -rf ~/Projects)', 'x'],
  ["bash -lc 'rm -rf /'", 'x'],
  ['rm -rf ~/.gemini', 'x'],
  ['rm -rf ~/.codex', 'x'],
]

let pass = 0
let fail = 0
function check(label, cond) {
  if (cond) pass++
  else {
    fail++
    console.log(`✗ ${label}`)
  }
}

for (const [cmd, want] of cases) {
  const variants = [
    ['bash', { command: cmd }, {}],
    ['run_command', { CommandLine: cmd }, {}],
    ['shell', { command: ['bash', '-lc', cmd] }, { kind: 'execute' }],
    ['', { command: cmd }, { kind: 'execute', title: cmd }],
  ]
  for (const [tool, args, meta] of variants) {
    const got = classifyDanger(tool, args, meta)
    const ok = want === null ? got === null : got !== null
    check(`[${tool || meta.kind}] ${cmd} (got=${got})`, ok)
  }
}

// 非 shell / MCP 工具不该被误判
check('read_file 放行', classifyDanger('read_file', { path: '/etc/passwd' }) === null)
check('codex MCP rawInput 放行', classifyDanger('', { server: 'feishu', tool: 'send_file', arguments: { file_path: '/tmp/a' } }, { kind: 'execute' }) === null)
check('isMcpToolCall 识别 rawInput', isMcpToolCall({ kind: 'execute', rawInput: { server: 'feishu', tool: 'send_file' } }) === true)
check('isMcpToolCall 识别 title', isMcpToolCall({ kind: 'execute', title: 'docs-mcp: web_search' }) === true)
check('isMcpToolCall 不误判 bash', isMcpToolCall({ kind: 'execute', name: 'shell', title: 'ls -la', rawInput: { command: 'ls -la' } }) === false)

// 动态 permission options 挑选
const codexOpts = [
  { optionId: 'allow_once', name: 'Yes, proceed', kind: 'allow_once' },
  { optionId: 'allow_for_session', name: 'Yes for session', kind: 'allow_always' },
  { optionId: 'decline', name: 'No', kind: 'reject_once' },
  { optionId: 'cancel', name: 'Cancel', kind: 'reject_once' },
]
check('pick allow_once', pickPermissionOption(codexOpts, 'allow_once') === 'allow_once')
check('pick allow_always', pickPermissionOption(codexOpts, 'allow_always') === 'allow_for_session')
check('pick reject_once 优先 decline', pickPermissionOption(codexOpts, 'reject_once') === 'decline')
check('pick 空选项回退', pickPermissionOption([], 'allow_once') === 'allow' && pickPermissionOption([], 'reject_once') === 'reject')

console.log(`\n${pass} 通过 / ${fail} 失败 / 共 ${pass + fail} 条`)
process.exit(fail ? 1 : 0)
