# Tabula

**Tabula** is a cross-client **MCP App (SEP-1865)** that turns any MCP App–capable coding agent (Antigravity 2.0, Claude Desktop, Cursor, VS Code, etc.) into a **spatial infinite-canvas browser** and **visual Agent context bus**.

## Features

- **Infinite Canvas UI (`ui://tabula/app.html`)**: Single-file React + `@xyflow/react` bundle with `WebPageNode`, `NoteNode`, and `CodeRefNode`.
- **Local Frame-Unblocking Proxy**: Built directly into the MCP Server process (`127.0.0.1`), stripping `X-Frame-Options` / `CSP`, blocking heavy ad/tracker domains, and injecting a lightweight link bridge (`Ctrl+Click` / `target="_blank"` spawns a connected child webpage card).
- **Memory-Safe Viewport Hibernation**: Webpage `<iframe>`s automatically unload when dragged out of the viewport or zoomed out (`< 0.35x`), plus a per-card Snowflake freeze toggle and a zero-iframe **Readability Reader mode**.
- **Two-Way Agent Loop**:
  - **Human -> Agent**: Attach selected nodes or the full canvas topology + clean Readability Markdown via `app.updateModelContext()` or `app.sendMessage()`.
  - **Agent -> Canvas**: Agent calls MCP tools (`canvas_add_webpage`, `canvas_add_note`, `canvas_add_code_ref`, `canvas_connect_nodes`, `canvas_layout_auto`) and the open canvas refreshes instantaneously over SSE.
- **JSON Canvas 1.0 Compatible**: Workspaces are persisted as standard `.canvas` files (compatible with Obsidian Canvas) using a neutral, cross-client directory resolution order:
  1. Explicit `--data-dir <path>` or `TABULA_DATA_DIR`
  2. `<project>/.tabula/`
  3. Fallback `~/.tabula/workspaces/`

## MCP Tools

| Tool | Purpose |
| --- | --- |
| `open_canvas_browser` | Open or focus the Tabula MCP App (`aux_pane` + `global` entrypoints in Antigravity). |
| `canvas_add_webpage` | Add a webpage card (with optional auto-extracted Markdown & parent edge). |
| `canvas_add_note` | Add a Markdown sticky note card. |
| `canvas_add_code_ref` | Add a local code reference card (opens file in Antigravity side pane, copies path on other hosts). |
| `canvas_connect_nodes` | Create a directed labeled edge between two nodes. |
| `canvas_get_context` | Export the structured Agent View (topology + notes + clean Readability Markdown). |
| `canvas_layout_auto` | Auto-arrange cards with `dagre` (`LR` or `TB`). |

## Development & Usage

```bash
npm install
npm run typecheck
npm run build
npm test
```

### Install as an Antigravity 2.0 Plugin

```bash
npm run install:antigravity
```

This installs `plugin.json`, `mcp_config.json`, `assets/`, and `dist/` into `~/.gemini/config/plugins/tabula/`.

### Use with Any MCP App–Capable Client

Point your MCP client's stdio config to:

```json
{
  "mcpServers": {
    "tabula": {
      "command": "node",
      "args": ["--no-warnings", "/path/to/tabula/dist/server.mjs", "--data-dir=/your/custom/canvas/dir"]
    }
  }
}
```
