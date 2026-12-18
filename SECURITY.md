# Security Policy / 安全政策

## Security Model & Boundaries / 安全模型与边界

`codex-feishu` is designed strictly as a **single-user personal agent bridge** running on your own host (VPS, workstation, or Mac mini) over the official [`@agentclientprotocol/codex-acp`](https://github.com/agentclientprotocol/codex-acp) `stdio` adapter.

1. **Personal Use Only — Restrict Feishu / Lark App Visibility**
   - In the Feishu / Lark Open Platform, you **must** restrict app availability (`可用范围`) strictly to **yourself only**.
   - Do not add the bot to untrusted or external group chats, and do not repurpose this project as a multi-user API proxy or shared account pool.
2. **Guardrails, Not an OS Hard Sandbox**
   - The dual-layer shell guard (`~/.codex/rules/guard.rules` + quote-recursive `src/guard.js`) acts as a safety belt against high-risk accidental commands (broad `rm`, protected home directories, destructive `git`, disk wipes, DB drops, nested `bash -c` bypasses).
   - It is **not** a kernel/OS isolation boundary. If you require strict host isolation, run the bridge inside a dedicated container, VM, or unprivileged system user, or tighten `permissions` in `~/.codex/config.toml`.
3. **Loopback Outbound MCP Isolation**
   - The built-in outbound MCP server binds strictly to `127.0.0.1` on an ephemeral random port, authenticates every request with a per-boot random 256-bit Bearer token, and routes calls per `sessionId` via `OutboundRouteMatcher`.
   - Never expose this loopback port to public interfaces.
4. **Credentials Hygiene**
   - OpenAI Codex credentials remain in the official `~/.codex/auth.json` managed by `codex-acp`.
   - Keep `.env` (Feishu `FEISHU_APP_SECRET`, optional `TRANSCRIBE_MCP_TOKEN`) out of version control and restrict file permissions (e.g. `chmod 600 .env`).

---

## Reporting a Vulnerability / 漏洞报告

If you discover a security vulnerability (such as a `src/guard.js` bypass, cross-bot session routing leak, or credential exposure):

- **Do not open a public GitHub Issue** for unpatched vulnerabilities.
- Please report privately via **[GitHub Security Advisories (Private Vulnerability Reporting)](https://github.com/shoxiy-danny/codex-feishu/security/advisories/new)**.
- Include reproduction steps, affected files/versions, and potential impact. We will acknowledge your report as promptly as possible and coordinate a fix before public disclosure.

如发现安全漏洞（如 `src/guard.js` 绕过、多 Bot 串台或凭据泄露），请勿在公开 Issue 中披露未修复细节，请通过上方 **GitHub Security Advisories** 私密提交，以便我们及时修复并发布说明。
