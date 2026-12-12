import fs from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { McpServer } from '@modelcontextprotocol/sdk/server/mcp.js';
import { StdioServerTransport } from '@modelcontextprotocol/sdk/server/stdio.js';
import { z } from 'zod';
import type {
  CanvasSnapshotPayload,
  TabulaCanvasDocument,
  TabulaCanvasEdge,
  TabulaCanvasNode,
} from '../shared/canvas-types.js';
import { LocalProxyServer } from './proxy.js';
import { CanvasStore, sanitizeWorkspaceName } from './store.js';

export const APP_URI = 'ui://tabula/app.html';
export const APP_MIME_TYPE = 'text/html;profile=mcp-app';

const __dirname = path.dirname(fileURLToPath(import.meta.url));

function parseCliArgs(argv: string[]): { dataDir?: string; port?: number } {
  let dataDir: string | undefined;
  let port: number | undefined;

  for (let i = 0; i < argv.length; i += 1) {
    const arg = argv[i];
    if (arg === '--data-dir' && argv[i + 1]) {
      dataDir = argv[i + 1];
      i += 1;
    } else if (arg.startsWith('--data-dir=')) {
      dataDir = arg.slice('--data-dir='.length);
    } else if (arg === '--port' && argv[i + 1]) {
      const parsed = Number(argv[i + 1]);
      if (Number.isFinite(parsed) && parsed >= 0) port = parsed;
      i += 1;
    } else if (arg.startsWith('--port=')) {
      const parsed = Number(arg.slice('--port='.length));
      if (Number.isFinite(parsed) && parsed >= 0) port = parsed;
    }
  }

  return { dataDir, port };
}

function loadAppHtml(): string {
  const candidates = [
    process.env.TABULA_APP_HTML,
    path.join(__dirname, 'index.html'),
    path.resolve(__dirname, '..', 'dist', 'index.html'),
  ].filter((p): p is string => Boolean(p));

  for (const candidate of candidates) {
    if (fs.existsSync(candidate)) {
      return fs.readFileSync(candidate, 'utf8');
    }
  }

  return `<!doctype html>
<html>
  <head><meta charset="utf-8"><title>Tabula</title></head>
  <body style="font-family:system-ui,sans-serif;padding:24px;background:#18181b;color:#f4f4f5">
    <h2>Tabula UI bundle not found</h2>
    <p>Run <code>npm run build</code> to generate <code>dist/index.html</code>.</p>
  </body>
</html>`;
}

function tryReadCodeSnippet(
  filePath: string,
  startLine?: number,
  endLine?: number,
): string | undefined {
  try {
    const resolved = path.isAbsolute(filePath)
      ? filePath
      : path.resolve(process.cwd(), filePath);
    if (!fs.existsSync(resolved) || !fs.statSync(resolved).isFile()) {
      return undefined;
    }
    const content = fs.readFileSync(resolved, 'utf8');
    const lines = content.split(/\r?\n/);
    const from = Math.max(1, startLine ?? 1);
    const to = Math.min(lines.length, endLine ?? Math.min(lines.length, from + 49));
    return lines.slice(from - 1, to).join('\n');
  } catch {
    return undefined;
  }
}

export async function createTabulaRuntime(options?: {
  dataDir?: string;
  port?: number;
}) {
  const store = new CanvasStore(options?.dataDir);
  const initialSettings = store.getSettings();
  const preferredPort =
    options?.port ?? Number(process.env.TABULA_PROXY_PORT || 17891);
  const proxy = new LocalProxyServer(preferredPort, initialSettings.upstreamProxy);
  const proxyOrigin = await proxy.start();

  // Track latest user selection per workspace (reported by UI via app_save_canvas)
  const selectedByWorkspace = new Map<string, string[]>();

  store.onChange((workspace, doc) => {
    proxy.broadcastCanvasUpdate(workspace, doc);
  });

  const buildSnapshot = (workspace?: string): CanvasSnapshotPayload => {
    const clean = store.setActiveWorkspace(workspace);
    const doc = store.load(clean);
    return {
      workspace: clean,
      dataDir: store.dataDir,
      filePath: store.getFilePath(clean),
      proxyOrigin,
      workspaces: store.listWorkspaces(),
      settings: store.getSettings(),
      document: doc,
    };
  };

  const server = new McpServer(
    {
      name: 'tabula',
      version: '0.1.0',
    },
    {
      capabilities: {
        resources: {},
        tools: {},
      },
    },
  );

  // Register the MCP App HTML resource (SEP-1865)
  server.registerResource(
    'tabula-app',
    APP_URI,
    {
      title: 'Tabula Canvas Browser',
      description: 'Interactive infinite-canvas browser and visual Agent context bus.',
      mimeType: APP_MIME_TYPE,
      _meta: {
        ui: {
          prefersBorder: false,
          csp: {
            frameDomains: [proxyOrigin],
            connectDomains: [proxyOrigin],
          },
        },
      },
    },
    async () => ({
      contents: [
        {
          uri: APP_URI,
          mimeType: APP_MIME_TYPE,
          text: loadAppHtml(),
          _meta: {
            ui: {
              prefersBorder: false,
              csp: {
                frameDomains: [proxyOrigin],
                connectDomains: [proxyOrigin],
              },
            },
          },
        },
      ],
    }),
  );

  // 1. open_canvas_browser (main entrypoint with aux_pane + global support)
  server.registerTool(
    'open_canvas_browser',
    {
      title: 'Tabula Canvas Browser',
      description:
        'Open or focus the Tabula infinite-canvas browser and load the specified workspace (.canvas file in JSON Canvas 1.0 format).',
      inputSchema: {
        workspace_name: z
          .string()
          .optional()
          .describe('Workspace name (defaults to "default"). Saved as <workspace>.canvas.'),
      },
      _meta: {
        ui: { resourceUri: APP_URI },
        'ui/resourceUri': APP_URI,
        'com.google.antigravity/ui': {
          entrypoints: [
            { type: 'aux_pane', title: 'Tabula' },
            { type: 'global', title: 'Tabula' },
          ],
        },
      },
    },
    async (args) => {
      const snapshot = buildSnapshot(args.workspace_name);
      return {
        content: [
          {
            type: 'text',
            text: `Opened Tabula workspace "${snapshot.workspace}" (${snapshot.document.nodes.length} nodes, ${snapshot.document.edges.length} edges). File: ${snapshot.filePath}`,
          },
        ],
        structuredContent: snapshot as unknown as Record<string, unknown>,
      };
    },
  );

  // 2. canvas_add_webpage
  server.registerTool(
    'canvas_add_webpage',
    {
      title: 'Add Webpage Card',
      description:
        'Add a live interactive webpage card to the Tabula canvas. Optionally connect it to a parent node and pre-extract clean Markdown for Agent reading.',
      inputSchema: {
        url: z.string().url().describe('HTTP/HTTPS URL to load in the webpage card.'),
        title: z.string().optional().describe('Optional card title (auto-detected if omitted).'),
        x: z.number().optional().describe('Optional X coordinate on the canvas.'),
        y: z.number().optional().describe('Optional Y coordinate on the canvas.'),
        parent_node_id: z
          .string()
          .optional()
          .describe('Optional parent node ID to auto-connect from.'),
        edge_label: z.string().optional().describe('Optional label for the connecting edge.'),
        mode: z
          .enum(['live', 'reader'])
          .optional()
          .describe('Initial render mode: "live" (proxied iframe) or "reader" (clean Markdown).'),
        prefetch_content: z
          .boolean()
          .optional()
          .describe('Whether to extract clean Markdown summary immediately (default true).'),
        workspace_name: z.string().optional().describe('Target workspace name.'),
      },
    },
    async (args) => {
      let title = args.title;
      let summary: string | undefined;
      let markdown: string | undefined;

      if (args.prefetch_content !== false) {
        try {
          const extracted = await proxy.extractPage(args.url);
          title = title || extracted.title;
          summary = extracted.excerpt;
          markdown = extracted.markdown;
        } catch {
          // Non-fatal: card can still be created and loaded in iframe.
        }
      }

      const { node, edge } = store.addWebpage({
        workspace: args.workspace_name,
        url: args.url,
        title,
        x: args.x,
        y: args.y,
        parentNodeId: args.parent_node_id,
        edgeLabel: args.edge_label,
        mode: args.mode,
        summary,
        markdown,
      });

      return {
        content: [
          {
            type: 'text',
            text: `Added webpage node "${node.tabula?.title || node.url}" (id: ${node.id}) at (${node.x}, ${node.y})${edge ? ` connected from ${edge.fromNode}` : ''}.`,
          },
        ],
        structuredContent: {
          node,
          edge,
          workspace: sanitizeWorkspaceName(args.workspace_name ?? store.getActiveWorkspace()),
        },
      };
    },
  );

  // 3. canvas_add_note
  server.registerTool(
    'canvas_add_note',
    {
      title: 'Add Markdown Note',
      description:
        'Add a Markdown sticky note card to the Tabula canvas for comparisons, summaries, or architecture sketches.',
      inputSchema: {
        content: z.string().min(1).describe('Markdown content of the note.'),
        title: z.string().optional().describe('Optional note header title.'),
        x: z.number().optional().describe('Optional X coordinate.'),
        y: z.number().optional().describe('Optional Y coordinate.'),
        color: z
          .string()
          .optional()
          .describe('Optional JSON Canvas color ("1"-"6" or hex color).'),
        parent_node_id: z.string().optional().describe('Optional parent node ID to connect from.'),
        edge_label: z.string().optional().describe('Optional edge label.'),
        workspace_name: z.string().optional().describe('Target workspace name.'),
      },
    },
    async (args) => {
      const { node, edge } = store.addNote({
        workspace: args.workspace_name,
        content: args.content,
        title: args.title,
        x: args.x,
        y: args.y,
        color: args.color,
        parentNodeId: args.parent_node_id,
        edgeLabel: args.edge_label,
      });

      return {
        content: [
          {
            type: 'text',
            text: `Added note node (id: ${node.id}) at (${node.x}, ${node.y})${edge ? ` connected from ${edge.fromNode}` : ''}.`,
          },
        ],
        structuredContent: {
          node,
          edge,
          workspace: sanitizeWorkspaceName(args.workspace_name ?? store.getActiveWorkspace()),
        },
      };
    },
  );

  // 4. canvas_add_code_ref
  server.registerTool(
    'canvas_add_code_ref',
    {
      title: 'Add Code Reference',
      description:
        'Add a local code snippet reference card to the Tabula canvas. Clicking it in Antigravity opens the file in the side pane.',
      inputSchema: {
        file: z.string().min(1).describe('Absolute or workspace-relative file path.'),
        title: z.string().optional().describe('Optional card title.'),
        subpath: z.string().optional().describe('Optional line anchor, e.g. "#L10-L45".'),
        snippet: z.string().optional().describe('Optional code snippet text (auto-read from file if omitted).'),
        language: z.string().optional().describe('Optional syntax language label.'),
        start_line: z.number().int().positive().optional(),
        end_line: z.number().int().positive().optional(),
        x: z.number().optional(),
        y: z.number().optional(),
        parent_node_id: z.string().optional(),
        edge_label: z.string().optional(),
        workspace_name: z.string().optional(),
      },
    },
    async (args) => {
      const snippet =
        args.snippet ?? tryReadCodeSnippet(args.file, args.start_line, args.end_line);
      const subpath =
        args.subpath ??
        (args.start_line
          ? `#L${args.start_line}${args.end_line ? `-L${args.end_line}` : ''}`
          : undefined);

      const { node, edge } = store.addCodeRef({
        workspace: args.workspace_name,
        file: args.file,
        title: args.title,
        subpath,
        snippet,
        language: args.language,
        startLine: args.start_line,
        endLine: args.end_line,
        x: args.x,
        y: args.y,
        parentNodeId: args.parent_node_id,
        edgeLabel: args.edge_label,
      });

      return {
        content: [
          {
            type: 'text',
            text: `Added code reference "${node.file}${node.subpath || ''}" (id: ${node.id}).`,
          },
        ],
        structuredContent: {
          node,
          edge,
          workspace: sanitizeWorkspaceName(args.workspace_name ?? store.getActiveWorkspace()),
        },
      };
    },
  );

  // 5. canvas_connect_nodes
  server.registerTool(
    'canvas_connect_nodes',
    {
      title: 'Connect Canvas Nodes',
      description: 'Connect two existing nodes on the Tabula canvas with a directed labeled edge.',
      inputSchema: {
        from_node_id: z.string().min(1).describe('Source node ID.'),
        to_node_id: z.string().min(1).describe('Target node ID.'),
        label: z.string().optional().describe('Optional edge label.'),
        workspace_name: z.string().optional().describe('Target workspace name.'),
      },
    },
    async (args) => {
      const { edge } = store.connectNodes({
        workspace: args.workspace_name,
        fromNodeId: args.from_node_id,
        toNodeId: args.to_node_id,
        label: args.label,
      });

      return {
        content: [
          {
            type: 'text',
            text: `Connected ${edge.fromNode} -> ${edge.toNode}${edge.label ? ` ("${edge.label}")` : ''} (edge id: ${edge.id}).`,
          },
        ],
        structuredContent: { edge },
      };
    },
  );

  // 6. canvas_get_context
  server.registerTool(
    'canvas_get_context',
    {
      title: 'Get Canvas Context',
      description:
        'Read the structured Agent View of the Tabula canvas (or only currently selected nodes): topology, notes, code refs, and clean Readability Markdown extracted from webpage cards.',
      inputSchema: {
        workspace_name: z.string().optional().describe('Target workspace name.'),
        selected_only: z
          .boolean()
          .optional()
          .describe('If true, return only nodes currently selected by the user on the canvas.'),
        selected_node_ids: z
          .array(z.string())
          .optional()
          .describe('Explicit node IDs to read instead of all nodes.'),
        include_content: z
          .boolean()
          .optional()
          .describe('Include extracted Markdown/note content (default true).'),
        max_chars_per_node: z
          .number()
          .int()
          .min(200)
          .max(12000)
          .optional()
          .describe('Max characters of content per node (default 3500).'),
      },
    },
    async (args) => {
      const clean = sanitizeWorkspaceName(args.workspace_name ?? store.getActiveWorkspace());
      const doc = store.load(clean);
      const selectedIds =
        args.selected_node_ids && args.selected_node_ids.length > 0
          ? args.selected_node_ids
          : args.selected_only
            ? selectedByWorkspace.get(clean) ?? []
            : undefined;

      // Lazy-extract clean Markdown for link nodes missing content.
      if (args.include_content !== false) {
        const filterSet = selectedIds ? new Set(selectedIds) : null;
        const missingLinks = doc.nodes.filter(
          (n) =>
            n.type === 'link' &&
            (!filterSet || filterSet.has(n.id)) &&
            !n.tabula?.markdown,
        );

        await Promise.all(
          missingLinks.slice(0, 8).map(async (node) => {
            if (node.type !== 'link') return;
            try {
              const extracted = await proxy.extractPage(node.url);
              store.updateNodeMeta(clean, node.id, {
                title: node.tabula?.title || extracted.title,
                summary: extracted.excerpt,
                markdown: extracted.markdown,
                fetchedAt: extracted.fetchedAt,
              });
            } catch {
              // Skip unreachable URLs gracefully.
            }
          }),
        );
      }

      const contextPayload = store.buildAgentContext({
        workspace: clean,
        selectedNodeIds: selectedIds,
        includeContent: args.include_content ?? true,
        maxCharsPerNode: args.max_chars_per_node ?? 3500,
      });

      return {
        content: [
          {
            type: 'text',
            text: JSON.stringify(contextPayload, null, 2),
          },
        ],
        structuredContent: contextPayload as unknown as Record<string, unknown>,
      };
    },
  );

  // 7. canvas_layout_auto
  server.registerTool(
    'canvas_layout_auto',
    {
      title: 'Auto-Layout Canvas',
      description: 'Automatically arrange canvas cards using dagre to prevent overlaps.',
      inputSchema: {
        direction: z
          .enum(['LR', 'TB'])
          .optional()
          .describe('Layout direction: "LR" (left-to-right) or "TB" (top-to-bottom).'),
        workspace_name: z.string().optional().describe('Target workspace name.'),
      },
    },
    async (args) => {
      const direction = args.direction ?? 'LR';
      const doc = store.autoLayout(args.workspace_name, direction);
      return {
        content: [
          {
            type: 'text',
            text: `Auto-laid out ${doc.nodes.length} nodes in workspace "${doc.tabula?.workspace}" (${direction}).`,
          },
        ],
        structuredContent: {
          workspace: doc.tabula?.workspace,
          direction,
          nodeCount: doc.nodes.length,
        },
      };
    },
  );

  // --- App-only Tools (hidden from model, callable by the MCP App UI) ---
  const APP_ONLY_META = { ui: { visibility: ['app'] as ('app' | 'model')[] } };

  server.registerTool(
    'app_load_canvas',
    {
      title: 'Load Canvas (App)',
      description: 'Internal app tool to load a workspace snapshot.',
      inputSchema: {
        workspace_name: z.string().optional(),
      },
      _meta: APP_ONLY_META,
    },
    async (args) => {
      const snapshot = buildSnapshot(args.workspace_name);
      return {
        content: [{ type: 'text', text: `Loaded ${snapshot.workspace}` }],
        structuredContent: snapshot as unknown as Record<string, unknown>,
      };
    },
  );

  server.registerTool(
    'app_save_canvas',
    {
      title: 'Save Canvas (App)',
      description: 'Internal app tool to persist canvas edits eagerly.',
      inputSchema: {
        workspace_name: z.string().optional(),
        nodes: z.array(z.any()),
        edges: z.array(z.any()),
        bookmarks: z.array(z.any()).optional(),
        selected_node_ids: z.array(z.string()).optional(),
      },
      _meta: APP_ONLY_META,
    },
    async (args) => {
      const clean = sanitizeWorkspaceName(args.workspace_name ?? store.getActiveWorkspace());
      if (args.selected_node_ids) {
        selectedByWorkspace.set(clean, args.selected_node_ids);
      }
      const saved: TabulaCanvasDocument = store.save(clean, {
        nodes: args.nodes as TabulaCanvasNode[],
        edges: args.edges as TabulaCanvasEdge[],
        bookmarks: args.bookmarks as NonNullable<TabulaCanvasDocument['tabula']>['bookmarks'],
      });
      return {
        content: [{ type: 'text', text: `Saved ${clean} v${saved.tabula?.version}` }],
        structuredContent: {
          workspace: clean,
          version: saved.tabula?.version ?? 1,
          updatedAt: saved.tabula?.updatedAt,
        },
      };
    },
  );

  server.registerTool(
    'app_extract_page',
    {
      title: 'Extract Webpage Markdown (App)',
      description: 'Internal app tool to extract clean Readability Markdown for a webpage node.',
      inputSchema: {
        url: z.string().url(),
        node_id: z.string().optional(),
        workspace_name: z.string().optional(),
        force_refresh: z.boolean().optional(),
      },
      _meta: APP_ONLY_META,
    },
    async (args) => {
      const extracted = await proxy.extractPage(args.url, args.force_refresh ?? false);
      if (args.node_id) {
        store.updateNodeMeta(args.workspace_name, args.node_id, {
          title: extracted.title,
          summary: extracted.excerpt,
          markdown: extracted.markdown,
          fetchedAt: extracted.fetchedAt,
        });
      }
      return {
        content: [{ type: 'text', text: `Extracted ${extracted.title}` }],
        structuredContent: extracted as unknown as Record<string, unknown>,
      };
    },
  );

  server.registerTool(
    'app_open_child_webpage',
    {
      title: 'Open Child Webpage (App)',
      description: 'Internal app tool to spawn a linked child webpage card when a user drags a link out of an iframe onto the canvas.',
      inputSchema: {
        url: z.string().url(),
        title: z.string().optional(),
        source_node_id: z.string().optional(),
        side: z.enum(['left', 'right']).optional(),
        x: z.number().optional(),
        y: z.number().optional(),
        workspace_name: z.string().optional(),
      },
      _meta: APP_ONLY_META,
    },
    async (args) => {
      const { doc, node, edge } = store.addWebpage({
        workspace: args.workspace_name,
        url: args.url,
        title: args.title,
        parentNodeId: args.source_node_id,
        side: args.side ?? 'right',
        x: args.x,
        y: args.y,
      });
      return {
        content: [{ type: 'text', text: `Opened child webpage ${node.id}` }],
        structuredContent: {
          node,
          edge,
          document: doc,
        },
      };
    },
  );

  server.registerTool(
    'app_update_settings',
    {
      title: 'Update Tabula Settings (App)',
      description: 'Internal app tool to update search engine (google/bing) and upstream HTTP proxy live.',
      inputSchema: {
        searchEngine: z.enum(['google', 'bing']).optional(),
        upstreamProxy: z.string().optional(),
      },
      _meta: APP_ONLY_META,
    },
    async (args) => {
      const saved = store.saveSettings({
        searchEngine: args.searchEngine,
        upstreamProxy: args.upstreamProxy,
      });
      proxy.setUpstreamProxy(saved.upstreamProxy);
      return {
        content: [{ type: 'text', text: `Updated settings (engine: ${saved.searchEngine})` }],
        structuredContent: { settings: saved },
      };
    },
  );

  server.registerTool(
    'app_auto_layout',
    {
      title: 'Auto Layout (App)',
      description: 'Internal app tool to run dagre layout from the toolbar.',
      inputSchema: {
        direction: z.enum(['LR', 'TB']).optional(),
        workspace_name: z.string().optional(),
      },
      _meta: APP_ONLY_META,
    },
    async (args) => {
      const doc = store.autoLayout(args.workspace_name, args.direction ?? 'LR');
      return {
        content: [{ type: 'text', text: `Laid out ${doc.nodes.length} nodes` }],
        structuredContent: { document: doc },
      };
    },
  );

  return {
    server,
    store,
    proxy,
    proxyOrigin,
    close: async () => {
      await proxy.stop();
    },
  };
}

async function main() {
  const cli = parseCliArgs(process.argv.slice(2));
  const runtime = await createTabulaRuntime(cli);
  const transport = new StdioServerTransport();

  const shutdown = async () => {
    await runtime.close();
    process.exit(0);
  };
  process.once('SIGINT', () => void shutdown());
  process.once('SIGTERM', () => void shutdown());

  await runtime.server.connect(transport);
}

const isMainModule =
  process.argv[1] &&
  path.resolve(process.argv[1]) === path.resolve(fileURLToPath(import.meta.url));

if (isMainModule) {
  main().catch((err) => {
    console.error('[tabula] Fatal error:', err);
    process.exit(1);
  });
}
