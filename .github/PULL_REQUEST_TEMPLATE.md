## Summary / 改动说明

<!-- Briefly describe what this PR changes and why. -->

## Related Issue / 关联 Issue

Closes #

## Checklist / 自检清单

- [ ] `npm test` passes locally (`node --check src/*.js` + all unit/smoke tests green)
- [ ] No unnecessary runtime dependencies added (preserve the minimal 2-dep footprint)
- [ ] If touching `src/guard.js` or `guard.rules`, added regression tests in `test/guard-smoke.mjs`
- [ ] If adding/changing MCP tools in `src/outbound-mcp.js`, declared all 4 boolean Tool Annotations (`readOnlyHint`, `destructiveHint`, `idempotentHint`, `openWorldHint`)
- [ ] Updated `README.md`, `docs/`, and `.env.example` where applicable
