# Changelog

All notable changes to `codex-feishu` will be documented in this file.

The format is based on [Keep a Changelog](https://keepachangelog.com/en/1.1.0/), and this project adheres to [Semantic Versioning](https://semver.org/spec/v2.0.0.html).

## [1.0.0] - 2026-12-18

### Added
- **Official Codex ACP `stdio` bridge**: Drives unmodified `@agentclientprotocol/codex-acp` over local JSON-RPC 2.0 with zero public ports, zero build step, and 2 runtime dependencies (`@larksuiteoapi/node-sdk` and `@agentclientprotocol/codex-acp`).
- **In-chat `/login` & `/logout` device-code OAuth**: Headless VPS ChatGPT authentication via Feishu / Lark Schema 2.0 device-code cards with standard `~/.codex/auth.json` persistence.
- **Feishu / Lark Schema 2.0 cards & zero-latency quota HUD**: Separated collapsible progress panels and clean prose cards, native 2.0 Markdown tables, `230429`/`230020` rate-limit backoff, `0ms` cached `5h`/`wk` quota headers via native `quota/status`, low-quota alerts, and `/usage` VChart progress bars.
- **Native `_session/steering` mid-turn follow-ups**: Inject follow-up text, quoted replies, or multi-image bursts without interrupting active tools, with lossless `promptRequired` requeue fallback.
- **Dual-layer shell guard**: `npm run setup:codex` installs `full-guarded` permissions and `~/.codex/rules/guard.rules`; quote-recursive `src/guard.js` (145 rule tests) auto-approves routine ops and gates destructive commands on orange approval cards.
- **Model & reasoning controls**: Grouped `/model` selector, dynamic `/effort` (`reasoning_effort`) inheritance with nearest-tier matching, and `/<alias> <task>` single-turn overrides (e.g. `/c54`).
- **Native ACP interactive ask cards (`elicitation/create`)**: Wide Schema 2.0 single/multi-select and free-text forms with embedded context and locked history cards.
- **Multi-bot single-process isolation**: Host 1–4 independent Feishu / Lark apps per bridge with `appId::chatId` isolation and paginated anti-hijack `/resume`.
- **Built-in loopback outbound MCP server**: `127.0.0.1` ephemeral-port Streamable HTTP MCP with per-boot 256-bit Bearer token, `OutboundRouteMatcher`, and full 4-boolean MCP Tool Annotations on `send_file`, `rename_session`, and `buzz_user`.
- **Shell-free process lock & orphan cleanup**: Native `O_EXCL` PID lock (`process.kill(pid, 0)`), Linux `/proc` orphan `codex-acp` cleanup with shell-free `execFileSync('ps', ...)` fallback on non-Linux platforms, detached self-restart (`scripts/restart-bridge.sh`), and one-command Linux `systemd` / macOS `LaunchAgent` installer (`npm run install:service`).
- **CI, security & open-source governance**: GitHub Actions CI matrix (Node 22 & 24), 226 automated tests, `SECURITY.md`, `CONTRIBUTING.md`, Issue/PR templates, M8ven Verified Publisher badge, and `1280×640` Social Preview assets.

[1.0.0]: https://github.com/shoxiy-danny/codex-feishu/releases/tag/v1.0.0
