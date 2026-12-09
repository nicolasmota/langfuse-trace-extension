# Langfuse Traces for VS Code

Inspect LLM traces, spans, token usage and costs from [Langfuse](https://langfuse.com) directly inside VS Code or Cursor — without switching tabs.

## Screenshots

**Session overview** — the newest trace opens expanded with its span tree and waterfall; older traces collapse to the message that started them.

![Trace panel with waterfall view](https://raw.githubusercontent.com/nicolasmota/langfuse-trace-extension/main/images/screenshot-waterfall.png)

**Debug errors** — filter to failing spans and see the error, input and missing output at a glance.

![Errors filter with an error callout](https://raw.githubusercontent.com/nicolasmota/langfuse-trace-extension/main/images/screenshot-errors.png)

**Token usage** — cached / uncached input, reasoning / response output, and cost per category for every generation.

![Generation detail with token usage breakdown](https://raw.githubusercontent.com/nicolasmota/langfuse-trace-extension/main/images/screenshot-usage.png)

<sub>Screenshots are rendered from demo data (`make mock`) with a dark theme.</sub>

## Quick start

1. **Configure Langfuse** in Settings → search `langfuse` and set `host`, `publicKey`, and `secretKey` (or use SecretStorage / Sync Credentials from Vault if you configure a Vault CLI).
2. **Open the Langfuse sidebar** — click the Langfuse icon in the Activity Bar. Recent sessions from your project load automatically.
3. **Open a session** — click a session in the sidebar, or use the Command Palette:
   - `Langfuse: Open Trace Panel` — focuses the active panel or prompts for a session ID
   - `Langfuse: Open Trace by Session ID…` — paste a session ID to load the full conversation

The first trace panel opens beside your editor; additional sessions open as tabs in the same editor group. Re-opening an already-open session focuses the existing tab instead of creating a new split.

## Features

- **Inline trace panel** — waterfall with a time axis, span nesting, tokens and costs per span; the newest trace opens expanded and older ones collapse to the user message that started them
- **Filter spans** — search by name, model or type, or narrow to LLM / Tools / Errors; errors are highlighted in the tree and counted in the header
- **Token usage breakdown** — every generation shows input (cached / uncached), output (reasoning / response), extra categories like cache writes, and cost per category
- **Keyboard navigation** — `↑` `↓` move, `←` `→` collapse / expand, `Enter` opens details, `/` focuses the filter, `c` sends the focused span to chat
- **Refresh-safe view** — open spans, collapsed branches, filters and scroll position survive refreshes
- **Session sidebar** — recent sessions labelled with their opening message, relative time and error badges; pin sessions to keep them on top, refresh, hide, or open with one click
- **JSON / Formatted toggle** — raw JSON or human-readable chat view for every input and output
- **Open by session ID** — load a full conversation from the sidebar or Command Palette
- **Send context to chat** — export span, trace, or session context into Cursor/VS Code chat (MCP pointers for agents)
- **MCP integration (Cursor)** — agents can list sessions, fetch traces, inspect spans, and control the open panel
- **Auto-refresh** — panel updates when a host extension triggers `langfuse.autoRefreshIfOpen`
- **Direct link to Langfuse UI** — open any trace in the full Langfuse web app
- **Local or cloud Langfuse** — point `langfuse.host` at Docker, self-hosted, or [cloud.langfuse.com](https://cloud.langfuse.com)

## Commands

| Command | Description |
|---|---|
| `Langfuse: Open Trace Panel` | Focus the active panel or open by session ID |
| `Langfuse: Open Trace by Session ID…` | Open (or focus) a panel by session ID |
| `Langfuse: Send Trace Context to Chat` | Send active panel context to chat |
| `Langfuse: Add Session` | Add a session ID to the sidebar |
| `Langfuse: Refresh` | Reload recent sessions in the sidebar |
| `Langfuse: Open Session Traces` | Open traces for a sidebar session |
| `Langfuse: Pin Session` / `Langfuse: Unpin Session` | Keep a session in the **Pinned** section of the sidebar |
| `Langfuse: Hide from Sidebar` | Remove a session from the sidebar (does not delete data in Langfuse) |
| `Langfuse: Send Session to Chat (MCP)` | Send an MCP pointer for a sidebar session to chat |
| `Langfuse: Register MCP Server` | Re-register the Langfuse MCP server with Cursor |
| `Langfuse: Sync Credentials from Vault` | Fetch project keys via a configured Vault CLI into SecretStorage and re-register MCP |
| `Langfuse: Set Secret Key (SecretStorage)` | Manually store/clear the secret key in SecretStorage |

## Configuration

| Setting | Default | Description |
|---|---|---|
| `langfuse.host` | `http://127.0.0.1:3000` | Base URL of your Langfuse instance |
| `langfuse.publicKey` | `pk-lf-local-dev` | Langfuse public API key (overridden by Vault sync / SecretStorage) |
| `langfuse.secretKey` | `sk-lf-local-dev` | Langfuse secret API key (prefer Vault sync / SecretStorage) |
| `langfuse.vault.cli` | `vault` | Vault CLI executable |
| `langfuse.vault.mount` | `secret` | KV mount for HashiCorp Vault CLI (or `{mount}` in custom template) |
| `langfuse.vault.env` | _(empty)_ | Value for `{env}` when using `commandTemplate` |
| `langfuse.vault.commandTemplate` | _(empty)_ | Optional shell command with `{cli}`, `{env}`, `{mount}`, `{path}` placeholders |
| `langfuse.vault.outputFormat` | `json` | `json`, `keyvalue`, or `auto` output parsing |
| `langfuse.vault.path` | _(empty)_ | Optional combined Vault path with `public_key` + `secret_key` |
| `langfuse.vault.publicKeyPath` | _(empty)_ | Vault path for a split public-key secret |
| `langfuse.vault.secretKeyPath` | _(empty)_ | Vault path for a split secret-key secret |
| `langfuse.vault.field` | `value` | Field name inside split secrets |
| `langfuse.recentSessionsLimit` | `10` | How many recent sessions to show in the sidebar (1–100) |

### Vault sync (optional)

**Default (HashiCorp Vault CLI):** set `langfuse.vault.cli`, `langfuse.vault.mount`, and either:

- `langfuse.vault.path` — one secret with `public_key` / `secret_key`, or
- `langfuse.vault.publicKeyPath` + `langfuse.vault.secretKeyPath` — two secrets (field `value` by default)

**Custom CLI:** set `langfuse.vault.commandTemplate` with placeholders `{cli}`, `{env}`, `{mount}`, `{path}`:

```json
{
  "langfuse.vault.cli": "my-secrets-cli",
  "langfuse.vault.env": "production",
  "langfuse.vault.commandTemplate": "{cli} secrets get --env {env} {path}",
  "langfuse.vault.outputFormat": "auto",
  "langfuse.vault.publicKeyPath": "apps/langfuse/public-key",
  "langfuse.vault.secretKeyPath": "apps/langfuse/secret-key"
}
```

Then run **Langfuse: Sync Credentials from Vault** (or **Configure Vault…** in the sidebar).

## Requirements

A running Langfuse instance with API access:

- **Local (Docker):** follow the [self-host guide](https://langfuse.com/docs/deployment/local) — defaults work out of the box
- **Cloud:** [cloud.langfuse.com](https://cloud.langfuse.com) — set your project API keys in settings

**Compatibility:** Langfuse Cloud removed the v1 `traces`/`sessions` read endpoints on 2026-11-16, so the extension reads through the Observations API v2 and Scores API v3 (Langfuse Cloud and self-hosted v4+). Older self-hosted servers that do not serve v2 are detected automatically (the v2 call answers `404`) and use the legacy v1 endpoints instead.

The extension talks directly to the host you configure. With a local instance, data stays on your machine; with cloud Langfuse, requests go to your cloud project.

## MCP (Cursor)

On activation, the extension registers two MCP servers when running in Cursor:

### `langfuse-traces` (stdio — Langfuse API)

Read-only access to your Langfuse project:

| Tool | Description |
|---|---|
| `get_session_traces` | Fetch all traces and span summaries for a session |
| `list_recent_sessions` | List recent sessions (newest first) |
| `get_span_detail` | Full input/output for a single span |

**Resource:** `langfuse://session/{sessionId}` — JSON snapshot of a session.

### `langfuse-traces-panel` (HTTP — active viewer)

Interact with open trace panels in the editor:

| Tool | Description |
|---|---|
| `open_trace_panel` | Open the viewer for a session (optional `traceIndex`) |
| `refresh_open_trace` | Refresh data in an open panel |
| `get_active_panel_state` | Focused trace, expanded spans, last clicked span |
| `get_active_span_detail` | Full I/O for the span currently viewed |
| `list_open_trace_panels` | Session IDs of all open panels |

**Resource:** `langfuse://active` — JSON snapshot of the active panel session.

Enable both servers under **Cursor Settings → MCP**. If they do not appear, run `Langfuse: Register MCP Server`.

## Programmatic API (for extension authors)

Host extensions (e.g. a webchat panel) can open traces without user input:

```typescript
await vscode.commands.executeCommand('langfuse.openTrace', {
  sessionId: '<your-langfuse-session-id>',
  traceIndex: 2, // optional — 0-based, oldest message first
});

// Background refresh after a new LLM response (no-op if panel is closed)
vscode.commands.executeCommand('langfuse.autoRefreshIfOpen', {
  sessionId: '<your-langfuse-session-id>',
});
```

`sessionId` must match the Langfuse `sessionId` field on your traces (Python/JS SDK or OTel `session.id` attribute).

## How it works

1. Your backend instruments LLM calls with the Langfuse SDK and sets `sessionId` on each trace.
2. This extension queries the Langfuse REST API through `GET /api/public/v2/observations`, the read endpoint that replaced the v1 `traces`/`sessions` endpoints Langfuse removed on 2026-11-16. Traces and sessions are rebuilt client-side by grouping observation rows on `traceId`/`sessionId`. Self-hosted servers that do not expose the v2 endpoints (they answer `404`) are served through the legacy v1 endpoints automatically.
3. Traces render in a webview panel beside the editor; the sidebar lists recent sessions derived from the same observations, and trace scores come from `GET /api/public/v3/scores`.

## Development

```bash
make setup          # install deps, compile, run tests
make dev            # open Extension Development Host (Cursor or VS Code)
make package        # build langfuse-traces.vsix
make install-local  # install .vsix in the current editor window
make test           # run unit tests
make mock           # demo Langfuse API on http://127.0.0.1:3000 (legacy v1 endpoints)
make doctor         # diagnostics when the extension does not show up
```

Override the editor with `make dev IDE=code` if you prefer VS Code over Cursor.

### Quality checks

Every pull request must pass the same checks that CI runs (`verify`, `audit` and `package`):

```bash
npm run lint        # ESLint
npm run typecheck   # tsc over sources and tests
npm test            # vitest
npm run compile     # build to out/
npm audit --omit=dev --audit-level=high
```

`main` is protected: changes go through a pull request with those checks green. Dependabot opens weekly updates for npm and GitHub Actions; `@types/vscode` is bumped manually together with `engines.vscode`.

### Releasing

1. Bump `version` in `package.json` (and the lockfile) in a pull request and merge it.
2. Push a tag matching that version (for example `v0.5.2`). The **Publish** workflow checks that the tag equals the `package.json` version, runs lint, type-check, tests and audit, then publishes to the VS Code Marketplace and Open VSX and creates the GitHub Release.

## License

MIT
