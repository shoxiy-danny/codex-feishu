# Contributing to `codex-feishu` / 贡献指南

Thank you for your interest in improving `codex-feishu`! / 感谢你关注并参与改进 `codex-feishu`！

## Design Principles / 核心工程原则

- **Zero build step**: Pure Node.js 22+ ES Modules (`"type": "module"`). Keep code directly runnable without a transpiler.
- **Minimal runtime dependencies**: Only `@larksuiteoapi/node-sdk` and `@agentclientprotocol/codex-acp` are in `dependencies`. Do not add new runtime dependencies without a strong reason and prior discussion in an Issue.
- **Official ACP compliance**: Never scrape OAuth tokens, bypass official Codex authentication, or inject proxy/account-pooling mechanics.
- **Shell-free production code**: Prefer Node.js built-in APIs over shelling out (`exec` / `execSync` / `shell: true`).

## Local Development / 本地开发流程

```bash
git clone https://github.com/shoxiy-danny/codex-feishu.git
cd codex-feishu
npm ci
npm test
```

All syntax checks (`node --check src/*.js`) and automated tests (`npm test`) run without Feishu credentials or an active Codex login.

## Contribution Rules / 提交规范

1. **Shell Guard Changes (`src/guard.js` / `scripts/setup-codex.mjs`)**:
   - Every new allow/deny pattern or quote-unwrapping edge case **must** include regression cases in `test/guard-smoke.mjs`.
2. **MCP Tools (`src/outbound-mcp.js`)**:
   - Every MCP tool **must** explicitly declare all four boolean Tool Annotations: `readOnlyHint`, `destructiveHint`, `idempotentHint`, and `openWorldHint`.
   - Update `test/outbound-smoke.mjs` / `test/enhancements.test.mjs` and document behavior in `README.md` and `docs/commands.md`.
3. **Environment Variables & Commands**:
   - Sync `.env.example`, `docs/env.md`, and `docs/commands.md` whenever adding or changing configuration or slash commands.
4. **Pull Requests**:
   - Keep PRs focused and small.
   - Ensure `npm test` passes locally and CI is green on Node 22 & 24.
   - Use clear conventional commit subjects (e.g. `fix(guard): ...`, `feat(cards): ...`, `docs: ...`).
