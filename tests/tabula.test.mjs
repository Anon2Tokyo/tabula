import assert from 'node:assert/strict';
import fs from 'node:fs';
import http from 'node:http';
import os from 'node:os';
import path from 'node:path';
import test from 'node:test';
import { fileURLToPath } from 'node:url';
import { Client } from '@modelcontextprotocol/sdk/client/index.js';
import { StdioClientTransport } from '@modelcontextprotocol/sdk/client/stdio.js';

const __dirname = path.dirname(fileURLToPath(import.meta.url));
const rootDir = path.resolve(__dirname, '..');
const serverEntry = path.join(rootDir, 'dist', 'server.mjs');

test('Tabula MCP App end-to-end: UI resource, tools, proxy, Readability, and JSON Canvas 1.0', async () => {
  const tmpDataDir = fs.mkdtempSync(path.join(os.tmpdir(), 'tabula-test-'));

  // Spin up a local mock target webpage with X-Frame-Options & CSP headers
  const mockSite = http.createServer((req, res) => {
    res.writeHead(200, {
      'content-type': 'text/html; charset=utf-8',
      'x-frame-options': 'DENY',
      'content-security-policy': "frame-ancestors 'none'",
    });
    res.end(`<!doctype html>
<html>
  <head><title>Kafka Transactional Messaging</title></head>
  <body>
    <article>
      <h1>Kafka Transactional Messaging</h1>
      <p>Apache Kafka supports atomic writes across multiple partitions using the Transaction Coordinator and two-phase commit protocol.</p>
      <a href="/next-doc" target="_blank">Next Doc</a>
    </article>
  </body>
</html>`);
  });

  await new Promise((resolve) => mockSite.listen(0, '127.0.0.1', resolve));
  const mockPort = mockSite.address().port;
  const mockUrl = `http://127.0.0.1:${mockPort}/kafka-tx`;

  const transport = new StdioClientTransport({
    command: 'node',
    args: ['--no-warnings', serverEntry, `--data-dir=${tmpDataDir}`, '--port=0'],
    env: {
      ...process.env,
      TABULA_UPSTREAM_PROXY: 'none',
    },
  });

  const client = new Client({ name: 'tabula-e2e-client', version: '0.1.0' });

  try {
    await client.connect(transport);

    // 1. Verify UI resource metadata and single-file HTML bundle
    const resourceRes = await client.readResource({ uri: 'ui://tabula/app.html' });
    assert.equal(resourceRes.contents.length, 1);
    const uiContent = resourceRes.contents[0];
    assert.equal(uiContent.mimeType, 'text/html;profile=mcp-app');
    assert.ok(uiContent.text.includes('<!doctype html>') || uiContent.text.includes('<!DOCTYPE html>'));
    assert.ok(uiContent.text.length > 5000, 'Expected bundled React Flow single-file HTML');
    assert.ok(uiContent._meta?.ui?.csp?.frameDomains?.[0]?.startsWith('http://127.0.0.1:'));

    // 2. Call open_canvas_browser with empty args (as Antigravity entrypoints do)
    const openRes = await client.callTool({
      name: 'open_canvas_browser',
      arguments: {},
    });
    const snapshot = openRes.structuredContent;
    assert.equal(snapshot.workspace, 'default');
    assert.ok(snapshot.proxyOrigin.startsWith('http://127.0.0.1:'));

    // 3. Verify local proxy strips X-Frame-Options/CSP and injects Tabula link bridge
    const proxiedResp = await fetch(
      `${snapshot.proxyOrigin}/proxy?url=${encodeURIComponent(mockUrl)}&nodeId=web-1`,
    );
    assert.equal(proxiedResp.status, 200);
    assert.equal(proxiedResp.headers.get('x-frame-options'), null);
    assert.equal(proxiedResp.headers.get('content-security-policy'), null);
    const proxiedHtml = await proxiedResp.text();
    assert.ok(proxiedHtml.includes('data-tabula-bridge="1"'));
    assert.ok(proxiedHtml.includes('TABULA_POINTER_DRAG_START'));
    assert.ok(proxiedHtml.includes('TABULA_SHORTCUT'));
    assert.ok(proxiedHtml.includes('<base href='));

    // 4. Add webpage node (with Readability extraction), note node, and connect them
    const webRes = await client.callTool({
      name: 'canvas_add_webpage',
      arguments: {
        url: mockUrl,
        prefetch_content: true,
      },
    });
    const webNode = webRes.structuredContent.node;
    assert.equal(webNode.type, 'link');
    assert.equal(webNode.tabula.title, 'Kafka Transactional Messaging');
    assert.ok(webNode.tabula.markdown.includes('Transaction Coordinator'));

    const noteRes = await client.callTool({
      name: 'canvas_add_note',
      arguments: {
        title: 'Summary',
        content: '## Key Finding\nKafka uses 2PC via Transaction Coordinator.',
        parent_node_id: webNode.id,
        edge_label: 'summarizes',
      },
    });
    const noteNode = noteRes.structuredContent.node;
    assert.equal(noteNode.type, 'text');

    // 5. Auto-layout
    const layoutRes = await client.callTool({
      name: 'canvas_layout_auto',
      arguments: { direction: 'LR' },
    });
    assert.equal(layoutRes.structuredContent.nodeCount, 2);

    // 6. Get Agent View context
    const ctxRes = await client.callTool({
      name: 'canvas_get_context',
      arguments: { include_content: true },
    });
    const ctx = ctxRes.structuredContent;
    assert.equal(ctx.includedNodes, 2);
    assert.equal(ctx.edges.length, 1);
    assert.equal(ctx.edges[0].label, 'summarizes');

    // 7. Verify JSON Canvas 1.0 file persisted on disk
    const canvasFile = path.join(tmpDataDir, 'default.canvas');
    assert.ok(fs.existsSync(canvasFile));
    const savedJson = JSON.parse(fs.readFileSync(canvasFile, 'utf8'));
    assert.equal(savedJson.nodes.length, 2);
    assert.equal(savedJson.edges.length, 1);
  } finally {
    await client.close();
    await new Promise((resolve) => mockSite.close(resolve));
    fs.rmSync(tmpDataDir, { recursive: true, force: true });
  }
});
