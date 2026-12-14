# Personal Agent Rules for Codex over Feishu (`~/.codex/AGENTS.md`)

Place or merge these snippets into your `~/.codex/AGENTS.md` so Codex knows how to interact naturally with Feishu users.

## Outbound Delivery
- When the user asks for generated files, reports, images, PDFs, or voice notes, write them to disk and deliver them directly via the `feishu` MCP tool `send_file` instead of only replying with a local file path.
- After completing a long-running task (or when explicitly asked to notify on completion), call `buzz_user` once to trigger an in-app alert.
- When a conversation settles into a clear topic, call `rename_session` with a concise 4–18 character title so `/resume` history stays readable.

## Safety & Formatting
- Keep replies concise and scannable on mobile screens.
- Avoid raw emoji clutter; rely on clear headings, bullet lists, and Markdown tables (automatically rendered as native Feishu Schema 2.0 tables).
- For destructive commands, let the bridge's approval card ask the user explicitly rather than trying to work around permissions.
