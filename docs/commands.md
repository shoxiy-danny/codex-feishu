# Commands & Interaction Guide

## Bridge Built-in Commands

| Command | Action |
|---|---|
| `/login` | Initiate OpenAI ChatGPT **device-code OAuth login** directly inside Feishu (zero SSH required). Sends a blue Schema 2.0 card with the one-time 8-character code and direct authorization link, and notifies you automatically once authorized. |
| `/logout` | Sign out of the active Codex account (`logout` ACP RPC) and clear cached quota state. |
| `/model` | Open a wide, grouped Schema 2.0 model picker (Codex / GPT / Reasoning / Other) with full-width single-column buttons showing `/alias` shortcuts (auto-collapses non-active groups when >12 models). Inherits your thinking effort (or picks the nearest supported level, preferring lower on ties) and collapses into a status card after selection. |
| `/effort` | Switch `reasoning_effort`. Shows only the levels genuinely supported by the active model (dynamically populated from `codex-acp`). |
| `/<alias> <task>` | **Single-turn override**: temporarily switch to `<alias>` at its top reasoning effort for this turn only, then automatically revert to your previous model & effort (unless you manually switched mid-turn). Built-in aliases include `/c54`, `/c53`, `/c53s`, `/c52`, `/g54`, `/g54m`, `/g54n`, plus auto-generated short aliases and full model IDs (e.g. `/gpt-5.4 <task>`). |
| `/usage` | Query live subscription quotas via native ACP `quota/status` (`5h` & `weekly` VChart linear progress bars with local reset times) plus current context usage and last-turn token breakdown. |
| `/resume` or `/sessions` | Browse Codex session history (8 per page, in-place pagination). Labels originating bot, blocks hijacking sessions held by another bot, and carries over your active model & effort preference. |
| `/clear` | Close the active session and start fresh while inheriting your current model and reasoning effort preference. |
| `/status` | Live tile card showing active bot, auth status, session ID, model/effort, context %, concurrency, queue depth, idle timer, and host memory/disk/CPU. |
| `/stop` | Cancel the active turn (`session/cancel`), reject pending approvals/questions, and clear queued messages. |
| `/rename <title>` | Set a readable title for the current session (synced to Codex via `session/set_title`). |
| `/help` | Show command summary. |

## Passthrough Codex Commands & Skills
Any other `/command` (such as `/compact`, `/review`, `/skills`, `/mcp`, or custom skills under `~/.codex/skills/`) is forwarded directly to Codex. `/compact` automatically renders a before/after context compression summary card.

## Native Mid-Turn Steering (`_session/steering`)
While Codex is mid-turn (thinking or executing tools):
- Sending plain text, a quoted reply, or images/files **injects directly into the live turn** via `@agentclientprotocol/codex-acp`'s `_session/steering` RPC (`idleBehavior: 'promptRequired'`) without killing in-flight tools.
- If the active turn finishes right as your message arrives, the bridge catches `promptRequired` and seamlessly requeues your message so nothing is ever lost.
- The previous progress card freezes in place and a fresh progress card opens beneath your follow-up message.
- Single-turn overrides (`/c54 ...`), standalone slash commands (`/compact`), or messages sent while an approval/ask card is waiting automatically queue until the turn settles.

## Outbound MCP Tools (Exposed to Codex)
Every session automatically receives a loopback Streamable HTTP MCP server (`feishu`, secured by a per-boot 256-bit random Bearer token and routed per `appId` + `chatId` via `OutboundRouteMatcher` so concurrent multi-bot turns never cross-post; `ENABLE_MCP=0` only disables extra `.env` session MCP servers and leaves this built-in server enabled).

In `OutboundMcpServer`, `send_file` is always exposed while `rename_session` and `buzz_user` are conditionally registered when their callbacks are supplied (the default bridge entrypoint `src/index.js` registers all three). All tools declare explicit boolean MCP Tool Annotations:

| Tool | Exposure | `readOnlyHint` | `destructiveHint` | `idempotentHint` | `openWorldHint` | Behavior & Scope |
|---|---|:---:|:---:|:---:|:---:|---|
| `send_file({ file_path, voice, text })` | Default (always registered) | `false` | `false` | `false` | `true` | Sends images (≤10 MB) as native image messages, files (≤25 MB) as attachments, or audio with `voice: true` transcoded to `.opus` via `ffmpeg` (with optional transcript text). Calls external Feishu API; repeated calls resend. |
| `rename_session({ title })` | Conditional (`renameSession` callback; enabled by default in `src/index.js`) | `false` | `false` | `true` | `false` | Updates local `SessionStore` title and syncs local `codex-acp` via `session/set_title`. Local state only (no external Feishu API call); idempotent for the same title. |
| `buzz_user({ text })` | Conditional (`buzzUser` callback; enabled by default in `src/index.js`; requires `im:message.urgent`) | `false` | `false` | `false` | `true` | Sends an in-app Feishu urgent banner + sound via Feishu API; repeated calls alert again. |
