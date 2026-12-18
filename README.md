<p align="center">
  <img src="assets/hero.jpg" width="100%" alt="codex-feishu — One VPS. Your Feishu. A 24/7 Personal Agent powered by OpenAI Codex over official ACP stdio">
</p>

<h1 align="center">codex-feishu</h1>
<p align="center"><strong>Codex 长在飞书里，一台 VPS 跑出 7×24 私人 Agent——官方 ACP 原生驱动</strong></p>
<p align="center"><em>One VPS. Your Feishu / Lark. An always-on OpenAI Codex Personal Agent over official ACP stdio — in-chat /login device auth, native _session/steering, 0ms quota HUD, dual-layer guard, zero build step.</em></p>

<p align="center">
  <img src="https://img.shields.io/badge/Personal_Agent-1_VPS_%2B_Feishu-10a37f" alt="Personal Agent">
  <img src="https://img.shields.io/badge/protocol-Official_Codex_ACP_stdio-3370ff" alt="Codex ACP stdio">
  <img src="https://img.shields.io/badge/UI-Feishu_%2F_Lark_Card_2.0-1ea653" alt="Feishu Card 2.0">
  <img src="https://img.shields.io/badge/deps-2_runtime_deps-0f172a" alt="2 runtime deps">
  <img src="https://img.shields.io/badge/runtime-Node_22%2B_ESM-339933" alt="Node 22+">
  <img src="https://img.shields.io/badge/license-MIT-blue" alt="MIT">
</p>

<p align="center">

[![CI](https://github.com/shoxiy-danny/codex-feishu/actions/workflows/ci.yml/badge.svg)](https://github.com/shoxiy-danny/codex-feishu/actions/workflows/ci.yml)
[![GitHub Release](https://img.shields.io/github/v/release/shoxiy-danny/codex-feishu?color=D4AF37)](https://github.com/shoxiy-danny/codex-feishu/releases)
[![M8ven Score](https://m8ven.ai/badge/mcp/shoxiy-danny-codex-feishu-pj2fgn?v=48dc9599e8346d5b6bd452a381c945ec)](https://m8ven.ai/mcp/shoxiy-danny-codex-feishu-pj2fgn?s=readme)

</p>

<p align="center">
  <strong><a href="#english">English</a></strong> ·
  <a href="#quick-start">Quick Start</a> ·
  <a href="#中文">中文</a> ·
  <a href="#why">对比</a> ·
  <a href="#who">适合谁</a> ·
  <a href="#highlights">12 大核心卖点</a> ·
  <a href="#quickstart">5 分钟上手</a> ·
  <a href="#safety">合规与安全</a>
</p>

---

<a id="中文"></a>
# 中文

> **一台普通 VPS（或 Mac mini）+ 你的飞书 + ChatGPT Plus / Pro 订阅 = 属于你自己的 7×24 OpenAI Codex Personal Agent。**

这不是又一个「把终端塞进聊天窗口」的通知器，也不是需要开公网 Webhook、伺候 Docker/数据库、或者抓 OAuth 令牌做反代的脆弱套壳。**Codex 直接长在飞书里，部署面就是无头常驻**：没有要人盯着的 TTY，没有 3080 网页端，没有 Webhook 公网端口——**登录、切模型、调思考强度、看 5h/周额度、跑中插话、高危审批、交互提问、发文件/PDF/语音，全部在飞书聊天框里一张 2.0 卡片搞定。**

**`codex-feishu`** 在你的主机上直接拉起官方 ACP 适配器 [`@agentclientprotocol/codex-acp`](https://github.com/agentclientprotocol/codex-acp) 驱动原版 `codex app-server`：
- **不写一行自拼 Agent 循环**：原样继承 OpenAI Codex 旗舰模型（`gpt-5.4-codex`、`gpt-5.4` 等）、动态 `reasoning_effort`、原生 `~/.codex/AGENTS.md`、Skills、MCP 与原生视觉。
- **无头 VPS 零 SSH 登录**：连首次登录都不用折腾 SSH 端口转发——直接在飞书里发 `/login`，卡片给你一次性设备码和授权链接，手机点一下即完成 ChatGPT 账号绑定。
- **极致克制、生产就绪**：纯 Node 22+ ESM 零编译，运行时仅 **2 个依赖**（`@larksuiteoapi/node-sdk` + `@agentclientprotocol/codex-acp`），附带 220+ 项自动化单测与 Linux `systemd` / macOS `LaunchAgent` 一键安装脚本。

<p align="center">
  <img src="assets/cards.png" width="100%" alt="Feishu Schema 2.0 Cards: Progress & Zero-Latency Done Quota HUD, In-Chat /login & /usage Quota Panel, Dual-Layer Shell Guard Card, ACP Interactive Ask Card">
</p>

<a id="why"></a>
## 为什么选这套桥

| 维度 | 常见反代 / 通用 IM 桥 / 裸跑 CLI | `codex-feishu` |
|---|---|---|
| **协议与账号安全** | 抓取/转发 OAuth Token 踩红线，或在无头 VPS 上手工折腾端口转发登录 | **官方 `@agentclientprotocol/codex-acp` stdio 原生通信** + **飞书内 `/login` 设备码授权**，凭证留在 `~/.codex/auth.json` 自动刷新 |
| **高危命令风控** | `--dangerously-skip-permissions` 全裸奔，或每条 `ls` 都弹窗打断节奏 | **双层守卫（`~/.codex/rules/guard.rules` + 递归拆引号 `guard.js`）**：普通操作毫秒放行，大范围 `rm` / 破坏性 `git` / 删库 / `bash -c` 嵌套绕过弹飞书橙头审批卡，打字不算批准、10 分钟超时自动拒 |
| **进度与正文体验** | 纯文字刷屏、过程和结论糊在一起，或 Markdown 表格在手机端错位 | **Schema 2.0 折叠进度卡与极净正文彻底分离**：三色圆点实时聚行、原生 2.0 表格、300ms 防抖 + `230429`/`230020` 频控退避、卡片被拒自动降级纯文本不丢回复 |
| **订阅配额感知** | 盲跑到撞 429 才知道额度归零 | **原生 ACP `quota/status` 驱动**：绿头 Done 卡 **0ms** 读缓存直出 `5h-92% wk-88%` + 后台静默回填 + 低额预警 + `/usage` 进度条面板 |
| **跑中补充需求** | 只能干等当前轮跑完，或者 `/stop` 强杀重来 | **原生 `_session/steering` 跑中插话**：不打断在途工具，旧进度卡定格迁出、新步骤接在插话下方；赶在收尾触发 `promptRequired` 时无损回退排队，绝不丢消息 |
| **模型与强度操控** | 手打长模型 ID，或换模型后丢失思考强度偏好 | 宽版分组 `/model` 单列全宽直切 + **动态读取 `reasoning_effort` 真实档位** + 智能继承与近档匹配 + `/c54 <任务>` **单轮临切最高档、跑完自动切回** |
| **交互提问体验** | 另造重复工具，或长选项被截断、选完消失无法回看 | **原生接住 ACP `elicitation/create`**：背景说明自动内嵌顶部、完整选项左右分栏、原生多选、直接打字回复、收卡留痕保留全部原选项 |
| **出站发文件与提醒** | 在回复里夹正则魔法标签，容易污染正文 | **内嵌回环 HTTP MCP**（`127.0.0.1` 随机端口 + 256-bit Bearer + `OutboundRouteMatcher` 防多 Bot 串台）原生暴露 `send_file` / `rename_session` / `buzz_user` |
| **多身份并行** | 一个进程只能挂 1 个机器人 | **单进程 + 单 `codex-acp` 托管 1–4 个独立飞书 Bot**，`appId::chatId` 全链路隔离，`/resume` 8 条分页防跨窗抢占 |
| **部署与运维成本** | Docker / Redis / 公网反向代理 + TypeScript 编译链 | **纯 Node 22+ ESM 零编译、仅 2 个依赖、无需公网 IP/域名**，5 分钟装成 `systemd` / `LaunchAgent` 7×24 常驻 |

---

<a id="who"></a>
## 适合谁 & 典型使用方式

- **随时随地派活的工程师**：通勤路上用手机飞书甩一句需求或报错截图，Codex 在你的 VPS 上拉代码、改实现、跑单测、把渲染好的 PDF/HTML 报告通过 `send_file` 直接推回聊天框，跑超过 5 分钟自动 `buzz` 叫你验收。
- **习惯订阅制、拒绝 API 天价账单的个人开发者**：直接复用你已有的 ChatGPT Plus / Pro 订阅额度，配合绿头 Done 卡上的实时 `5h / 周` 余量显示，日常用轻量档、硬骨头用 `/c54` 单轮临时拉满，额度花在刀刃上。
- **需要多条战线并行的重度用户**：在一台主机上用 `.env` 多配 1–3 个飞书 Bot（如主力研发 Bot + 独立调研/审阅 Bot），共享同一套 Codex 运行时与 Skills 资产，又保持会话、进度卡、文件收件箱与出站路由严格隔离。

---

<a id="highlights"></a>
## 12 大核心卖点

### 一、官方 ACP 原生体验与飞书 2.0 极净交互

#### 1. 飞书内 `/login` 设备码直登，告别无头 VPS 认证地狱
无头 Linux 服务器部署 CLI Agent 最头疼的往往是 OAuth 浏览器回调。`codex-feishu` 原生实现了 `codex-acp` 的 `chat-gpt-device-code` URL elicitation 流程：
- 桥启动后若未登录，直接发消息会自动弹出引导卡；在飞书里发 `/login`，秒回蓝色设备码卡片（含 8 位一次性设备码 + 一键打开 `auth.openai.com/codex/device` 按钮）。
- 手机或电脑浏览器完成授权后，桥自动推送绿色「Codex 登录成功」卡片并预热配额缓存；凭证保存在标准 `~/.codex/auth.json`（文件模式，自动刷新），随时可用 `/logout` 退出切换账号。

#### 2. 官方 ACP 原生合规，零篡改直通 Codex 生态
桥只通过本地 `stdio` JSON-RPC 2.0 驱动官方 `@agentclientprotocol/codex-acp`（底层拉起原版 `codex app-server`）。认证、Agent 循环、内置工具与系统提示词全部留在官方运行时中——**不抽取 OAuth 令牌、不做反代池化、不覆写系统提示词**，你的 `~/.codex/AGENTS.md`、`~/.codex/skills/` 与 `~/.codex/config.toml` 全局 MCP 原样生效。

#### 3. 折叠进度卡 × 极净正文彻底分离（Schema 2.0）
- **过程收进浅灰折叠面板**：Thinking 与每一次工具调用（兼容 Codex `CommandReporter` 与 `McpToolReporter` 格式）实时聚成一行，行首蓝/绿/红圆点标明进行中/完成/失败，标题动态刷新为 `[c54-xhg 14%] Bash...(3)` → 完成后定格 `Done (3)`。内置 300ms 防抖与飞书频控 `230429` / `230020` 自动退避。
- **精准标红非零退出码**：即使底层工具回报 `status: "completed"`，桥也会进一步检查 `rawOutput.exit_code` 与错误输出，真正失败的步骤绝不误标绿。
- **正文独立成卡 + 原生 2.0 表格**：每段正文走无抬头极净 2.0 卡片（自动将 Markdown 表格转换为飞书原生 `table`、合并紧凑列表），一旦冒出过程正文自动定格旧进度卡并在下方另起新卡；2.0 卡片偶发被拒时自动降级重发，绝不丢回复。

#### 4. 原生 ACP `quota/status` 零延迟配额 HUD + `/usage` 面板
依托 `codex-acp` 原生 `quota/status` RPC 与 `quota/status_update` 实时推送：
- 启动或登录成功后自动预热缓存；每轮收尾 **0ms** 读缓存直出绿头标题 `Done · c54 · 5h-92% wk-88%`。
- 发卡后后台单飞刷新一次最新配额，仅在百分比变化时原地静默更新绿头标题；当 `5h` 或周额度触及低阈值时自动推送橙色提醒卡（含冷却防刷屏）。
- 随时发 `/usage` 查看 VChart 线性进度条、本机时区恢复时间，以及当前上下文占用与上一轮 Token 消耗明细。

#### 5. 原生 `_session/steering` 跑中插话（含无损回退排队）
任务跑到一半突然想起漏说一个约束条件，或者想顺手贴两张报错截图？不用干等、也不用 `/stop`：
- 运行中直接发文字、引用回复或连发多图（1.5s 短窗自动聚合），桥直接调用 `codex-acp` 原生 `_session/steering` 注入当前轮，**在途工具不被打断**。
- 旧进度卡原地迁出定格，插话后的新工具步骤自动在你的插话下方另开新进度卡。
- 若插话恰好撞上当前轮收尾，`codex-acp` 返回 `idleBehavior: 'promptRequired'`，桥自动无损 `requeue` 排进下一轮，彻底消除并发竞态丢消息。

<p align="center">
  <img src="assets/steering-flow.png" width="100%" alt="Real Workflow Showcase: Native _session/steering Mid-Turn Interruption, /c54 Single-Turn Override, Outbound MCP send_file PDF Delivery & Buzz Alert">
</p>

---

### 二、双层风控、模型操控与原生交互卡片

#### 6. 双层高危审批守卫（`guard.rules` + 递归拆引号 `guard.js`）
既不想每跑一条 `git status` 就点一次确认，更不能 `--dangerously-skip-permissions` 裸奔？本桥采用**双层精准风控**：
- **规则层**：运行 `npm run setup:codex` 一键生成 `full-guarded` 权限档（整机可读写联网 + `approval_policy = "on-request"`）及 `~/.codex/rules/guard.rules`，把 `rm`、`find`、`xargs`、破坏性 `git`、`mkfs`、`dd`、`shred`、`wipefs`、`sudo` 等敏感前缀强制拉进 ACP 审批通道。
- **判定层（`src/guard.js`，145 项规则测试覆盖）**：对普通清理（`rm -rf node_modules/dist/.cache`）、有界 `find -name "*.tmp" -delete` 与 MCP 调用毫秒级自动放行；精准拦下未点名/大范围 `rm`、删受保护家目录资产（`~/Projects`、`~/.ssh`、`~/.codex`、`.git`）、`git reset --hard` / `push --force` / `clean -fd`、磁盘擦除与 `DROP DATABASE`，**并对 `bash -c 'rm -rf ~'` 等嵌套引号载荷递归解包防绕过**。
- 命中后弹出飞书橙头审批卡（打字回复「同意」不会放行，必须点击按钮；支持透出 ACP `autoReview` 升级原因），2 分钟未处理自动应用内加急提醒，10 分钟超时自动拒绝并标红进度行。

#### 7. 单轮临切强模型（`/<别名> 任务`）+ 宽版分组 `/model` + 动态 `/effort`
- **单轮临时切模型**：日常挂常规模型省额度，碰到复杂重构或深度代码评审，直接发一句：
  ```text
  /c54 帮我审查这段并发锁实现有没有竞态风险
  ```
  桥会在本轮自动切到 `gpt-5.4-codex` 最高思考档执行（支持附带图片/文件），跑完立刻自动切回原模型与原强度（若中途你手动点过 `/model` 则尊重你的新选择）。支持 `/c54` `/c53` `/c53s` `/c52` `/g54` `/g54m` `/g54n`、自动压缩的新模型短别名及完整模型 ID（如 `/gpt-5.4 ...`）。
- **宽版分组 `/model`**：按 `Codex` / `GPT / OpenAI` / `Reasoning (o-series)` / `其他` 分组，单列全宽按钮完整展示模型名与可用 `/alias`（超 12 个模型自动折叠非当前组），点完原地折叠成结论卡不留废卡。
- **动态 `/effort` 与智能继承**：直接读取 `codex-acp` 为当前模型动态下发的 `reasoning_effort` 真实档位；跨 `/model`、`/clear`、`/resume` 和进程重启均自动沿用你偏好的思考强度，遇到目标模型不支持原档位时自动匹配最相近合法档位（同距取较低档，不意外升档）。

#### 8. ACP 原生 2.0 交互提问卡（`elicitation/create`）
直接在 ACP `initialize` 声明 `elicitation: { form: {}, url: {} }`：
- 模型在提问前刚写的背景分析自动内嵌进第 1 题顶部「背景说明」（≤600 字浅灰块、601–2500 字展开折叠面板、>2500 字先串行发出防乱序）。
- 单选采用左完整不截断 Markdown（自动识别推荐标签与标题/说明分层）+ 右「选择」按钮；多选走飞书原生 `checker` 勾选；支持卡内自由填写或聊天框直接打字回复；收卡定格为绿/灰结果卡并**完整保留所有原选项**随时可回看。

---

### 三、多 Bot、外设三件套与生产级常驻

#### 9. 单进程多 Bot 全链路隔离
同一份 Node 桥 + 同一个 `codex-acp` 子进程可同时托管 1–4 个独立飞书自建应用，在 `.env` 里追加 `FEISHU_APP_ID_2` / `FEISHU_APP_SECRET_2` 即可：
- 每个 `(appId, chatId)` 组合键独立维护会话、进度卡、排队器、提问卡与附件收件箱目录。
- `/resume`（或 `/sessions`）列出历史会话（每页 8 条原地翻页），清晰标出来源 Bot 与当前占用态，硬拦截跨窗口抢占同一条运行中会话。

#### 10. 内嵌回环出站 MCP 外设三件套（单端点零串台）
桥启动时在 `127.0.0.1` 随机端口起一个零依赖 Streamable HTTP MCP 服务（每次启动生成 256-bit 随机 Bearer 令牌，按 ACP 标准数组 headers 注入，并通过 `OutboundRouteMatcher` 按 `sessionId` + 参数精确还原调用方 Bot 与会话，彻底杜绝多 Bot 并发串发）。在 `OutboundMcpServer` 中，`send_file` 为默认必暴露工具，`rename_session` 与 `buzz_user` 按回调条件注册（主程序 `src/index.js` 默认全部启用；`ENABLE_MCP=0` 仅关闭 `.env` 额外会话级 MCP，不影响此内置出站服务）。全部工具均声明完整的 MCP 标准 4 项布尔注解（Tool Annotations）：

| 工具 | 暴露条件 | `readOnlyHint` | `destructiveHint` | `idempotentHint` | `openWorldHint` | 能力与行为边界 |
|---|---|:---:|:---:|:---:|:---:|---|
| `send_file` | 默认暴露 | `false` | `false` | `false` | `true` | 图片（≤10MB）发原生图片；文件（≤25MB）发附件；音频 `voice: true` 经 `ffmpeg` 转 `.opus` 发语音并可附文字。调用外部飞书 API，重复调用会重复发送。 |
| `rename_session` | `renameSession` 回调启用（主程序默认启用） | `false` | `false` | `true` | `false` | 修改本地会话标题并同步本地 `codex-acp` `session/set_title`；仅改本地状态、不调用飞书远端 API，同名重复设置幂等。 |
| `buzz_user` | `buzzUser` 回调启用（主程序默认启用，需 `im:message.urgent`） | `false` | `false` | `false` | `true` | 调用飞书应用内加急 API 弹横幅并响铃（同时内置 ≥5 分钟长任务自动加急）；重复调用会多次提醒。 |

#### 11. 双向富媒体与引用消息全打通
- **入站视觉原生直通**：单图及飞书富文本（`post`）内嵌图片自动嗅探 MIME 并以 ACP `image` 块喂给模型原生视觉；富文本里的附件一并捞取不漏收。
- **入站文本智能内联**：≤512KB 的代码/文本文件自动内联进 Prompt 省一次读盘，超大文件或二进制文件落盘至按会话隔离的 `logs/inbox/` 并告知路径。
- **引用回复自动补上下文**：在飞书里直接「引用回复」任意历史消息或卡片，桥自动抓取原文拼进当前轮。
- **可选语音转写**：配置 `TRANSCRIBE_MCP_URL` 即可自动把飞书语音消息转文字（本机回环直传路径，远程自动携带 `TRANSCRIBE_MCP_TOKEN` 先 `POST /files` 上传）；未配置时平滑降级为传递本地 `.opus` 路径，不阻塞对话。

#### 12. 生产级常驻、空闲自愈与带遗言自重启
- **三层单实例防护**：Linux `systemd --user`（`KillMode=control-group`，停服同步收走 `codex-acp` 子进程）+ 应用层 `O_EXCL` PID 文件锁（Node.js 原生 `process.kill(pid, 0)` 存活探测）+ 启动时清理 `PPID=1` 孤儿 `codex-acp`（Linux 原生读取 `/proc` 零子进程，非 Linux 平台通过无 Shell 的 `execFileSync('ps', ...)` 兜底，绝不误伤交互终端里的 `codex`）。
- **空闲回收 + 无感恢复**：空闲 30 分钟自动 `session/close` 释放内存，映射持久保存在 `logs/sessions.json`，下次说话经 `session/load` 自动接回历史并还原模型与思考强度。
- **带遗言自重启**：`bash scripts/restart-bridge.sh "重启后继续核查回归结果"` 先对全部 `src/*.js` 做语法预检，原子写入 10 分钟过期的续跑遗言，再通过 `systemd-run --user` 在独立 cgroup 内重启，新进程拉起后发青色「codex 已重启」卡片并自动把遗言投进原会话继续干活。

---

## 架构一览

<p align="center">
  <img src="assets/architecture.png" width="100%" alt="Architecture: One VPS, One Process, Your 24/7 Codex Personal Agent over Feishu WebSocket and Official Codex ACP stdio">
</p>

---

<a id="quickstart"></a>
## 5 分钟上手

<!-- TODO: Add 15s real-device GIF: ![Live Demo](assets/demo.gif) -->

### 1. 前置准备
- **Node.js 22.15+**（推荐 22 / 24 LTS；上游 `@agentclientprotocol/codex-acp` 使用 `node:zlib` `createZstdDecompress`）
- **OpenAI ChatGPT Plus / Pro 订阅**（或支持 Codex 的 OpenAI 账号）
- **（可选）`ffmpeg`**：仅当你需要让 Codex 通过 `send_file(voice=true)` 发送飞书语音消息时安装。

### 2. 配置飞书 / Lark 自建应用
在 [飞书开放平台](https://open.feishu.cn/app) 创建企业自建应用（国际版 Lark 在 [open.larksuite.com/app](https://open.larksuite.com/app) 并在 `.env` 设置 `FEISHU_DOMAIN=lark`）：
1. 开启 **机器人** 能力。
2. **【安全红线】可用范围务必限制为仅你本人**（切勿对全员开放）。
3. 开通权限：`im:message`、`im:message:send_as_bot`、`im:message.p2p_msg:readonly`、`im:chat`、`im:resource`（推荐加 `im:message:readonly`、`im:message.reactions:write_only`；应用内加急需 `im:message.urgent`）。
4. 事件订阅选 **使用长连接接收事件（WebSocket）**，添加 `im.message.receive_v1`。
5. 回调配置选 **使用长连接接收回调（WebSocket）**，添加 `card.action.trigger`。
6. **发布新版本**并审核通过。

完整核对清单与排障见 [docs/feishu-setup.md](docs/feishu-setup.md)。

### 3. 克隆、初始化风控配置并启动

```bash
git clone https://github.com/shoxiy-danny/codex-feishu.git
cd codex-feishu
npm ci

# 写入推荐的 ~/.codex/rules/guard.rules 与 full-guarded 权限配置（默认不覆盖已有 config.toml）
npm run setup:codex

cp .env.example .env
# 编辑 .env，填入 FEISHU_APP_ID 与 FEISHU_APP_SECRET（多 Bot 追加 _2 / _3）
npm start
```

看到日志输出 `[codex-acp] initialize ok` 和 `[lark] WS 已启动` 后，打开飞书单聊机器人：
1. 发送 **`/login`**，点开蓝色卡片里的 OpenAI 授权链接并输入 8 位一次性设备码，几秒后收到绿色「Codex 登录成功」卡片即可开聊。（也可在终端运行 `./node_modules/.bin/codex login --device-auth`。）
2. 发送 `/status`、`/model`、`/usage` 或直接派活测试！

### 4. 一键装成后台常驻服务（Linux / macOS）

```bash
npm run install:service
```

- **Linux**：自动生成并启用 `~/.config/systemd/user/codex-feishu.service`（无头 VPS 记得执行 `sudo loginctl enable-linger $USER` 让服务开机自启、退出 SSH 不掉线）。
- **macOS**：自动生成并加载 `~/Library/LaunchAgents/com.codex.feishu.plist`。

---

## 常用命令速查

| 命令 | 说明 |
|---|---|
| `/login` | 飞书内发起 OpenAI ChatGPT 设备码授权（无需 SSH 隧道） |
| `/logout` | 退出当前 Codex 登录态 |
| `/model` | 宽版按系列分组单列全宽切模型（>12 自动折叠），沿用原思考强度并自动匹配最相近档位 |
| `/effort` | 切换 `reasoning_effort`（动态读取当前模型真实支持的档位） |
| `/<别名> <任务>` | 单轮临时切强模型最高档执行，跑完自动切回原模型（如 `/c54 审方案`、`/g54 做总结`） |
| `/usage` | 原生 ACP `quota/status` 配额面板（5h / 周额度 VChart 进度条 + 上下文占用） |
| `/resume` / `/sessions` | 列出历史会话（8 条/页原地翻页），标来源与占用态防跨窗抢占 |
| `/clear` | 开启新会话（继承当前模型与思考强度） |
| `/status` | 瓦片卡查看登录态、会话、模型、并发、排队、空闲时长与主机内存/磁盘/CPU |
| `/stop` | 中断当前轮、拒绝待审批项并清空排队 |
| `/rename <名字>` | 修改当前会话标题（同步写入 Codex `session/set_title`） |
| `/help` | 查看桥内置命令与透传提示 |
| 其余 `/命令` | 原样透传给 Codex（`/compact` `/review` `/skills` `/mcp` 及 `~/.codex/skills/` 自定义 Skills） |

全部环境变量见 [docs/env.md](docs/env.md)，交互与外设细节见 [docs/commands.md](docs/commands.md)。

---

<a id="safety"></a>
## 合规边界与安全须知

- **纯个人自用、遵守官方协议**：本桥仅作为你个人主机上 `@agentclientprotocol/codex-acp`（及原版 `codex`）的本地第三方 UI 封装，通过标准 ACP stdio 通信；**不抓取或转发 OAuth Token、不暴露 OpenAI API 反代、不支持多用户账号池化**。请仅使用自己的合法账号自用，切勿二次改造为对外代理或共享池。
- **权限边界在飞书**：`full-guarded` 权限档允许 Codex 读写主机文件系统并联网执行命令。**务必在飞书开放平台把应用可用范围严格限制为你本人**，不要拉进不可信的外部群聊。
- **守卫是安全带，不是硬沙箱**：`guard.rules` + `src/guard.js` 用于拦截常见破坏性误操作（大范围 `rm`、强制重置、删库、嵌套引号绕过），并非 OS 级隔离沙箱。若需要强隔离，请在专用容器、虚拟机或低权限系统用户下运行，或在 `~/.codex/config.toml` 中调整 `permissions` 策略。

---

## 姊妹项目

同一套飞书 Schema 2.0 无头 Personal Agent 交互体验，按你的主力 CLI 引擎自由选用：
- **[antigravity-feishu](https://github.com/shoxiy-danny/antigravity-feishu)** — 驱动 Google Antigravity CLI (`agy acp --stdio`)
- **[dsh-feishu](https://github.com/shoxiy-danny/dsh-feishu)** — 驱动 DeepSeek Harness (`dsh`)

---

<a id="english"></a>
# English

> **One VPS (or Mac mini) + Your Feishu / Lark + ChatGPT Plus / Pro = Your own 24/7 OpenAI Codex Personal Agent.**

Instead of wrapping a fragile web remote, exposing public webhooks, scraping OAuth tokens into risky proxies, or running Codex with `--dangerously-skip-permissions` and zero guardrails, **`codex-feishu`** embeds OpenAI Codex directly inside Feishu / Lark as a headless daemon.

It spawns the official [`@agentclientprotocol/codex-acp`](https://github.com/agentclientprotocol/codex-acp) adapter over local `stdio` JSON-RPC 2.0 (driving the unmodified `codex app-server`), inheriting flagship Codex / GPT models, dynamic `reasoning_effort`, `~/.codex/AGENTS.md`, skills, MCP servers, and native vision out of the box—with **zero public ports, zero build step, and just 2 runtime dependencies** (`@larksuiteoapi/node-sdk` + `@agentclientprotocol/codex-acp`).

### Key Highlights

1. **In-Chat `/login` Device-Code OAuth (Zero SSH Pain)** — Type `/login` right inside Feishu to trigger `codex-acp`'s `chat-gpt-device-code` URL elicitation. Receive a clean Schema 2.0 card with the one-time 8-character code and direct authorization link, authorize on your phone or laptop, and get an automatic confirmation card. Credentials stay in `~/.codex/auth.json`.
2. **Official ACP Native & Compliant** — Leaves authentication, the agent loop, built-in tools, and system prompt inside the unmodified Codex runtime. Zero token scraping, zero API proxy, zero account pooling.
3. **Feishu Schema 2.0 Progress & Prose Separation** — Live Thinking and tool calls fold into a compact grey collapsible panel (`[c54-xhg 14%] Bash...(3)` → `Done (3)`) with blue/green/red status dots, 300ms debounce, `230429`/`230020` rate-limit backoff, non-zero exit-code detection, and native 2.0 Markdown tables with plain-Markdown fallback.
4. **Zero-Latency Quota HUD (`quota/status`)** — Pre-warms native ACP `quota/status` and listens to `quota/status_update` pushes so every green `Done` card stamps `5h-92% wk-88%` in **0ms**, silently refreshes in the background, alerts on low quota, and powers `/usage` VChart linear progress bars.
5. **Native Mid-Turn Steering (`_session/steering`)** — Send follow-up text, quoted replies, or multi-image bursts (1.5s aggregation) while Codex is mid-turn without killing in-flight tools. Previous progress freezes cleanly and a fresh card opens below your follow-up; if the turn finishes right as you send, `idleBehavior: 'promptRequired'` seamlessly requeues your message so nothing is dropped.
6. **Dual-Layer Shell Guard (`guard.rules` + Quote-Recursive `guard.js`)** — `npm run setup:codex` installs `full-guarded` permissions and `~/.codex/rules/guard.rules`. Routine reads/edits and disposable build cleanups auto-approve in <1ms; broad `rm`, protected home directories, `find -delete`, destructive `git`, disk wipes, DB drops, and nested quote tricks like `bash -c 'rm -rf ~'` pause on an orange approval card (typing "yes" does not approve; 2-minute buzz reminder, 10-minute auto-reject).
7. **Single-Turn Override (`/<alias> <task>`) + Grouped `/model` + Dynamic `/effort`** — Use a fast daily model, then type `/c54 audit this lock implementation` to boost to `gpt-5.4-codex` at its highest effort for one turn and automatically revert afterward. `/model` groups Codex / GPT / Reasoning cleanly; `/effort` queries dynamic `reasoning_effort` tiers and carries preferences across switches, `/clear`, `/resume`, and restarts.
8. **Native ACP Interactive Ask Cards (`elicitation/create`)** — Wide Schema 2.0 cards with embedded preceding context, full non-truncated option descriptions, native multi-select checkboxes, custom input or direct chat replies, and locked result cards preserving all original choices.
9. **Multi-Bot Single Process & Anti-Hijack `/resume`** — Host 1–4 independent Feishu/Lark apps on one bridge + one `codex-acp` process, strictly isolated per `appId::chatId`, with 8-per-page paginated `/resume` and cross-bot session lock protection.
10. **Built-in Loopback Outbound MCP (`send_file` / `rename_session` / `buzz_user`)** — Localhost random-port Streamable HTTP MCP secured by a per-boot 256-bit Bearer token and routed per `sessionId` via `OutboundRouteMatcher` so concurrent multi-bot turns never cross-post. `send_file` is always exposed while `rename_session` and `buzz_user` register conditionally when their callbacks are configured (all three enabled in the default bridge entrypoint); every tool declares all four boolean MCP Tool Annotations (see [docs/commands.md](docs/commands.md)).
11. **Full Inbound Media & Reply Context** — Direct ACP native vision for single and rich-text (`post`) images, automatic inlining for text/code files ≤512KB, Feishu quoted-message context resolution, and optional local/remote HTTP MCP voice transcription (`TRANSCRIBE_MCP_URL`).
12. **Daemon-Ready & Self-Restart with Continue Prompt** — Three-layer single-instance guard (`systemd` `KillMode=control-group` + `O_EXCL` PID lock with native `process.kill(pid, 0)` checks + shell-free orphan cleanup via native `/proc` on Linux and `execFileSync('ps', ...)` fallback on non-Linux), 30-minute idle eviction with transparent `session/load`, syntax-checked detached self-restart (`scripts/restart-bridge.sh "next step"`), and one-command Linux/macOS service installation (`npm run install:service`).

### Quick Start

<!-- TODO: Add 15s real-device GIF: ![Live Demo](assets/demo.gif) -->

```bash
# 1. Clone & install (Node 22.15+ / 24 LTS, 2 runtime dependencies)
git clone https://github.com/shoxiy-danny/codex-feishu.git
cd codex-feishu
npm ci

# 2. Initialize recommended ~/.codex/rules/guard.rules & full-guarded config.toml
npm run setup:codex

# 3. Configure Feishu / Lark app credentials
cp .env.example .env
# Fill FEISHU_APP_ID & FEISHU_APP_SECRET (set FEISHU_DOMAIN=lark for international Lark)
# IMPORTANT: Restrict app availability to YOURSELF ONLY in Feishu / Lark Open Platform.

# 4. Start or install as a background daemon (Linux systemd / macOS LaunchAgent)
npm start
# or:
npm run install:service

# 5. Send `/login` to your bot in Feishu to complete ChatGPT device-code authorization!
```

### Documentation

| Document | Contents |
|---|---|
| [docs/feishu-setup.md](docs/feishu-setup.md) | Step-by-step Feishu / Lark app scopes, WebSocket events, card callbacks, and troubleshooting |
| [docs/env.md](docs/env.md) | Complete environment variables table with defaults and tuning options |
| [docs/commands.md](docs/commands.md) | Slash commands, `_session/steering`, and outbound MCP tool reference |
| [examples/AGENTS.md](examples/AGENTS.md) | Starter global rules for `~/.codex/AGENTS.md` |
| [examples/codex-config.toml.example](examples/codex-config.toml.example) | Example `~/.codex/config.toml` with `full-guarded` permissions |
| [examples/mcp-servers.example.json](examples/mcp-servers.example.json) | Example session-injected ACP MCP servers (standard array headers) |

---

> 如果 `codex-feishu` 帮你用一台普通 VPS 和现有订阅省下了 Mac mini 或高额 API 账单，欢迎点亮右上角 **Star** 支持，或通过 Issue / PR 一起完善它。
>
> If `codex-feishu` saves you from buying dedicated hardware or paying steep API bills, consider giving the repo a **Star** — issues and PRs are always welcome.

### License

[MIT](LICENSE) — Issues and PRs welcome.
