import http from 'node:http';
import type { AddressInfo } from 'node:net';
import { Readability } from '@mozilla/readability';
import { parseHTML } from 'linkedom';
import TurndownService from 'turndown';
import { ProxyAgent, fetch as undiciFetch, type Dispatcher } from 'undici';
import type { ExtractedPage, TabulaCanvasDocument } from '../shared/canvas-types.js';

const BLOCKED_TRACKER_HOSTS = [
  'doubleclick.net',
  'googlesyndication.com',
  'googleadservices.com',
  'google-analytics.com',
  'googletagmanager.com',
  'adservice.google.com',
  'hm.baidu.com',
  'cpro.baidustatic.com',
  'pos.baidu.com',
  'connect.facebook.net',
  'static.hotjar.com',
  'clarity.ms',
  'sentry.io',
  'segment.io',
  'mixpanel.com',
];

const STRIPPED_HEADERS = new Set([
  'x-frame-options',
  'frame-options',
  'content-security-policy',
  'content-security-policy-report-only',
  'cross-origin-opener-policy',
  'cross-origin-embedder-policy',
  'cross-origin-resource-policy',
  'content-encoding',
  'content-length',
  'transfer-encoding',
  'connection',
  'keep-alive',
]);

const DEFAULT_USER_AGENT =
  'Mozilla/5.0 (Windows NT 10.0; Win64; x64) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/134.0.0.0 Safari/537.36';

interface CacheEntry {
  page: ExtractedPage;
  expiresAt: number;
}

function isBlockedTracker(hostname: string): boolean {
  const lower = hostname.toLowerCase();
  return BLOCKED_TRACKER_HOSTS.some(
    (blocked) => lower === blocked || lower.endsWith(`.${blocked}`),
  );
}

function isAllowedHttpUrl(rawUrl: string): URL | null {
  try {
    const parsed = new URL(rawUrl);
    if (parsed.protocol !== 'http:' && parsed.protocol !== 'https:') {
      return null;
    }
    return parsed;
  } catch {
    return null;
  }
}

function escapeHtmlAttr(value: string): string {
  return value.replace(/&/g, '&amp;').replace(/"/g, '&quot;').replace(/</g, '&lt;');
}

function buildInjectedBridgeScript(
  proxyOrigin: string,
  finalUrl: string,
  nodeId: string,
): string {
  const safeProxyOrigin = JSON.stringify(proxyOrigin);
  const safeFinalUrl = JSON.stringify(finalUrl);
  const safeNodeId = JSON.stringify(nodeId);

  return `
<script data-tabula-bridge="1">
(function () {
  var PROXY_ORIGIN = ${safeProxyOrigin};
  var CURRENT_URL = ${safeFinalUrl};
  var SOURCE_NODE_ID = ${safeNodeId};
  var HOLD_MS = 500;

  function postToParent(payload) {
    try {
      if (window.parent && window.parent !== window) {
        window.parent.postMessage(payload, '*');
      }
    } catch (_) {}
  }

  function resolveUrl(href) {
    try {
      return new URL(href, CURRENT_URL).toString();
    } catch (_) {
      return null;
    }
  }

  function findLinkOrImage(el) {
    var cur = el;
    var foundImg = null;
    while (cur && cur !== document.body && cur !== document.documentElement) {
      if (!foundImg && cur.tagName === 'IMG' && cur.src) {
        foundImg = cur;
      }
      if (cur.tagName === 'A' && cur.getAttribute && cur.getAttribute('href')) {
        return { kind: 'link', el: cur, href: cur.getAttribute('href') };
      }
      cur = cur.parentElement;
    }
    if (foundImg) {
      return { kind: 'image', el: foundImg, href: foundImg.currentSrc || foundImg.src };
    }
    return null;
  }

  window.addEventListener('DOMContentLoaded', function () {
    postToParent({
      type: 'TABULA_PAGE_NAVIGATED',
      sourceNodeId: SOURCE_NODE_ID,
      url: CURRENT_URL,
      title: document.title || CURRENT_URL
    });
  });

  // Forward Tabula spatial-browser shortcuts even when focus is inside iframe
  window.addEventListener('keydown', function (ev) {
    var mod = ev.metaKey || ev.ctrlKey;
    var key = (ev.key || '').toLowerCase();
    if (mod && key === 't') {
      ev.preventDefault();
      postToParent({ type: 'TABULA_SHORTCUT', action: 'new-tab', sourceNodeId: SOURCE_NODE_ID });
    } else if (mod && key === 'l') {
      ev.preventDefault();
      postToParent({ type: 'TABULA_SHORTCUT', action: 'replace-url', sourceNodeId: SOURCE_NODE_ID });
    } else if (mod && key === 'd') {
      ev.preventDefault();
      postToParent({ type: 'TABULA_SHORTCUT', action: 'bookmark', sourceNodeId: SOURCE_NODE_ID });
    } else if (mod && ev.shiftKey && key === 'c') {
      ev.preventDefault();
      postToParent({ type: 'TABULA_SHORTCUT', action: 'copy-url', sourceNodeId: SOURCE_NODE_ID });
    } else if (key === 'escape') {
      postToParent({ type: 'TABULA_SHORTCUT', action: 'escape', sourceNodeId: SOURCE_NODE_ID });
    }
  }, true);

  function pickSideForRect(rect) {
    var midX = rect.left + rect.width / 2;
    return midX < window.innerWidth * 0.42 ? 'left' : 'right';
  }

  function spawnLinkAsNode(absUrl, title, side, isImage) {
    postToParent({
      type: 'TABULA_OPEN_CHILD_NODE',
      sourceNodeId: SOURCE_NODE_ID,
      url: absUrl,
      title: title,
      side: side || 'right',
      isImage: Boolean(isImage)
    });
  }

  // Hover pill: hovering any link shows a subtle floating "+↗" pill to pull the link out as a connected node
  var hoverPill = null;
  var hoverHideTimer = null;
  var activeHoverTarget = null;

  function ensureHoverPill() {
    if (hoverPill) return hoverPill;
    var btn = document.createElement('button');
    btn.type = 'button';
    btn.textContent = '↗ Node';
    btn.title = 'Pull link out as a new connected canvas node';
    btn.style.cssText =
      'position:fixed;z-index:2147483647;display:none;align-items:center;gap:3px;' +
      'padding:2px 7px;border-radius:999px;border:1px solid rgba(59,130,246,0.55);' +
      'background:rgba(15,23,42,0.92);color:#e0f2fe;font:600 11px/1.4 system-ui,sans-serif;' +
      'cursor:pointer;box-shadow:0 4px 12px rgba(0,0,0,0.32);user-select:none;';
    btn.addEventListener('mouseenter', function () {
      if (hoverHideTimer) { clearTimeout(hoverHideTimer); hoverHideTimer = null; }
    });
    btn.addEventListener('mouseleave', function () {
      scheduleHidePill();
    });
    btn.addEventListener('mousedown', function (ev) {
      ev.preventDefault();
      ev.stopPropagation();
    });
    btn.addEventListener('click', function (ev) {
      ev.preventDefault();
      ev.stopPropagation();
      if (!activeHoverTarget) return;
      spawnLinkAsNode(activeHoverTarget.url, activeHoverTarget.title, activeHoverTarget.side, false);
      btn.style.display = 'none';
    });
    document.documentElement.appendChild(btn);
    hoverPill = btn;
    return btn;
  }

  function scheduleHidePill() {
    if (hoverHideTimer) clearTimeout(hoverHideTimer);
    hoverHideTimer = setTimeout(function () {
      if (hoverPill) hoverPill.style.display = 'none';
      activeHoverTarget = null;
    }, 260);
  }

  document.addEventListener('mouseover', function (ev) {
    var hit = findLinkOrImage(ev.target);
    if (!hit || hit.kind !== 'link') return;
    if (hit.href.startsWith('#') || hit.href.startsWith('javascript:')) return;
    var absUrl = resolveUrl(hit.href);
    if (!absUrl || (!absUrl.startsWith('http://') && !absUrl.startsWith('https://'))) return;
    if (hoverHideTimer) { clearTimeout(hoverHideTimer); hoverHideTimer = null; }
    var rect = hit.el.getBoundingClientRect();
    if (rect.width === 0 && rect.height === 0) return;
    var pill = ensureHoverPill();
    var left = Math.min(window.innerWidth - 76, Math.max(6, rect.right + 4));
    var top = Math.max(6, rect.top - 4);
    pill.style.left = left + 'px';
    pill.style.top = top + 'px';
    pill.style.display = 'inline-flex';
    activeHoverTarget = {
      url: absUrl,
      title: (hit.el.textContent || '').trim().slice(0, 120) || absUrl,
      side: pickSideForRect(rect)
    };
  }, true);

  document.addEventListener('mouseout', function (ev) {
    if (hoverPill && (ev.relatedTarget === hoverPill || hoverPill.contains(ev.relatedTarget))) return;
    var hit = findLinkOrImage(ev.target);
    if (hit && hit.kind === 'link') {
      scheduleHidePill();
    }
  }, true);

  // Click and hold (0.5s) an image or link to pull it out as a new connected frame
  var holdTimer = null;
  var holdRing = null;
  var holdStartX = 0;
  var holdStartY = 0;
  var suppressNextClick = false;

  function clearHold() {
    if (holdTimer) {
      clearTimeout(holdTimer);
      holdTimer = null;
    }
    if (holdRing && holdRing.parentNode) {
      holdRing.parentNode.removeChild(holdRing);
    }
    holdRing = null;
  }

  function showHoldRing(x, y) {
    clearHold();
    var div = document.createElement('div');
    div.style.cssText =
      'position:fixed;z-index:2147483647;pointer-events:none;width:28px;height:28px;' +
      'left:' + (x - 14) + 'px;top:' + (y - 14) + 'px;border-radius:50%;' +
      'border:2.5px solid rgba(59,130,246,0.95);background:rgba(59,130,246,0.18);' +
      'transform:scale(0.35);transition:transform ' + HOLD_MS + 'ms linear;box-sizing:border-box;';
    document.documentElement.appendChild(div);
    holdRing = div;
    requestAnimationFrame(function () {
      if (holdRing) holdRing.style.transform = 'scale(1.15)';
    });
  }

  document.addEventListener('pointerdown', function (ev) {
    if (ev.button !== 0) return;
    if (hoverPill && (ev.target === hoverPill || hoverPill.contains(ev.target))) return;
    var hit = findLinkOrImage(ev.target);
    if (!hit) return;
    if (hit.href.startsWith('#') || hit.href.startsWith('javascript:')) return;
    var absUrl = resolveUrl(hit.href);
    if (!absUrl || (!absUrl.startsWith('http://') && !absUrl.startsWith('https://'))) return;

    holdStartX = ev.clientX;
    holdStartY = ev.clientY;
    var side = pickSideForRect(hit.el.getBoundingClientRect());
    showHoldRing(ev.clientX, ev.clientY);

    holdTimer = setTimeout(function () {
      suppressNextClick = true;
      clearHold();
      var title =
        hit.kind === 'image'
          ? (hit.el.alt || 'Image').slice(0, 120)
          : ((hit.el.textContent || '').trim().slice(0, 120) || absUrl);
      spawnLinkAsNode(absUrl, title, side, hit.kind === 'image');
      setTimeout(function () { suppressNextClick = false; }, 350);
    }, HOLD_MS);
  }, true);

  document.addEventListener('pointermove', function (ev) {
    if (!holdTimer) return;
    if (Math.hypot(ev.clientX - holdStartX, ev.clientY - holdStartY) > 10) {
      clearHold();
    }
  }, true);

  document.addEventListener('pointerup', clearHold, true);
  document.addEventListener('pointercancel', clearHold, true);

  // Option/Alt+click, Ctrl/Cmd+click, Shift+click, middle-click, or target=_blank -> new frame
  document.addEventListener('click', function (ev) {
    if (hoverPill && (ev.target === hoverPill || hoverPill.contains(ev.target))) return;
    if (suppressNextClick) {
      ev.preventDefault();
      ev.stopPropagation();
      suppressNextClick = false;
      return;
    }

    var target = ev.target;
    while (target && target.tagName !== 'A') {
      target = target.parentElement;
    }
    if (!target || !target.getAttribute) return;
    var rawHref = target.getAttribute('href');
    if (!rawHref || rawHref.startsWith('#') || rawHref.startsWith('javascript:')) return;

    var absUrl = resolveUrl(rawHref);
    if (!absUrl || (!absUrl.startsWith('http://') && !absUrl.startsWith('https://'))) return;

    var wantsChildNode =
      target.getAttribute('target') === '_blank' ||
      ev.altKey ||
      ev.ctrlKey ||
      ev.metaKey ||
      ev.shiftKey ||
      ev.button === 1;

    ev.preventDefault();
    ev.stopPropagation();

    if (wantsChildNode) {
      spawnLinkAsNode(
        absUrl,
        (target.textContent || '').trim().slice(0, 120) || absUrl,
        pickSideForRect(target.getBoundingClientRect()),
        false
      );
    } else {
      window.location.href =
        PROXY_ORIGIN +
        '/proxy?url=' +
        encodeURIComponent(absUrl) +
        '&nodeId=' +
        encodeURIComponent(SOURCE_NODE_ID);
    }
  }, true);
})();
</script>`;
}

export function rewriteHtmlForIframe(
  html: string,
  finalUrl: string,
  proxyOrigin: string,
  nodeId: string,
): string {
  // Strip meta CSP / X-Frame-Options tags that would block framing.
  let out = html
    .replace(
      /<meta[^>]+http-equiv\s*=\s*["']?(?:content-security-policy|x-frame-options)["']?[^>]*>/gi,
      '',
    );

  // Inject <base href="..."> if absent so relative assets resolve against the real origin.
  if (!/<base\s/i.test(out)) {
    const baseTag = `<base href="${escapeHtmlAttr(finalUrl)}">`;
    if (/<head[^>]*>/i.test(out)) {
      out = out.replace(/<head[^>]*>/i, (match) => `${match}\n${baseTag}`);
    } else {
      out = `${baseTag}\n${out}`;
    }
  }

  const bridgeScript = buildInjectedBridgeScript(proxyOrigin, finalUrl, nodeId);
  if (/<\/body>/i.test(out)) {
    out = out.replace(/<\/body>/i, `${bridgeScript}\n</body>`);
  } else {
    out = `${out}\n${bridgeScript}`;
  }

  return out;
}

export function extractMarkdownFromHtml(html: string, url: string): ExtractedPage {
  const { document } = parseHTML(html);

  const turndown = new TurndownService({
    headingStyle: 'atx',
    codeBlockStyle: 'fenced',
    bulletListMarker: '-',
  });
  turndown.remove(['script', 'style', 'noscript', 'iframe']);
  turndown.remove((node) => node.nodeName.toLowerCase() === 'svg');

  let title = document.title?.trim() || url;
  let byline: string | undefined;
  let excerpt = '';
  let markdown = '';

  try {
    const reader = new Readability(document as unknown as Document);
    const article = reader.parse();
    if (article) {
      title = article.title?.trim() || title;
      byline = article.byline?.trim() || undefined;
      excerpt = article.excerpt?.trim() || '';
      if (article.content) {
        markdown = turndown.turndown(article.content).trim();
      } else if (article.textContent) {
        markdown = article.textContent.trim();
      }
    }
  } catch {
    // Fall back to raw body conversion below.
  }

  if (!markdown) {
    const bodyHtml = document.body?.innerHTML || '';
    markdown = bodyHtml ? turndown.turndown(bodyHtml).trim() : '';
  }

  if (!excerpt && markdown) {
    excerpt = markdown
      .replace(/[#>*`_\[\]()]/g, ' ')
      .replace(/\s+/g, ' ')
      .trim()
      .slice(0, 260);
  }

  return {
    url,
    finalUrl: url,
    title,
    byline,
    excerpt,
    markdown: markdown.slice(0, 24_000),
    fetchedAt: new Date().toISOString(),
  };
}

export class LocalProxyServer {
  private server: http.Server;
  private port = 0;
  private readonly sseClients = new Map<http.ServerResponse, string>();
  private readonly extractCache = new Map<string, CacheEntry>();
  private readonly proxyDispatcher: Dispatcher | undefined;

  constructor(private readonly preferredPort = 17891) {
    const configuredProxy =
      process.env.TABULA_UPSTREAM_PROXY ??
      process.env.HTTPS_PROXY ??
      process.env.HTTP_PROXY ??
      (process.platform === 'win32' ? 'http://127.0.0.1:7890' : '');

    if (configuredProxy && configuredProxy.toLowerCase() !== 'none') {
      try {
        this.proxyDispatcher = new ProxyAgent(configuredProxy);
      } catch {
        this.proxyDispatcher = undefined;
      }
    }

    this.server = http.createServer((req, res) => {
      void this.handleRequest(req, res);
    });
  }

  public get origin(): string {
    return `http://127.0.0.1:${this.port}`;
  }

  public async start(): Promise<string> {
    if (this.port > 0) {
      return this.origin;
    }

    const candidates: number[] = [];
    if (this.preferredPort > 0) {
      for (let i = 0; i < 16; i += 1) {
        candidates.push(this.preferredPort + i);
      }
    }
    candidates.push(0);

    for (const candidate of candidates) {
      try {
        await new Promise<void>((resolve, reject) => {
          const onError = (err: Error) => {
            this.server.off('listening', onListening);
            reject(err);
          };
          const onListening = () => {
            this.server.off('error', onError);
            resolve();
          };
          this.server.once('error', onError);
          this.server.once('listening', onListening);
          this.server.listen(candidate, '127.0.0.1');
        });
        const addr = this.server.address() as AddressInfo;
        this.port = addr.port;
        return this.origin;
      } catch {
        // Port busy, try next candidate.
      }
    }

    throw new Error('Failed to bind local Tabula proxy server on 127.0.0.1');
  }

  public async stop(): Promise<void> {
    for (const client of this.sseClients.keys()) {
      try {
        client.end();
      } catch {
        // Ignore close errors.
      }
    }
    this.sseClients.clear();

    await new Promise<void>((resolve) => {
      this.server.close(() => resolve());
    });
    this.port = 0;
  }

  public broadcastCanvasUpdate(workspace: string, doc: TabulaCanvasDocument): void {
    const payload = `event: canvas-updated\ndata: ${JSON.stringify({
      workspace,
      version: doc.tabula?.version ?? 1,
      document: doc,
    })}\n\n`;

    for (const [res, clientWorkspace] of this.sseClients.entries()) {
      if (clientWorkspace === '*' || clientWorkspace === workspace) {
        try {
          res.write(payload);
        } catch {
          this.sseClients.delete(res);
        }
      }
    }
  }

  private async fetchUpstream(targetUrl: string, timeoutMs = 15_000) {
    const headers = {
      'user-agent': DEFAULT_USER_AGENT,
      accept:
        'text/html,application/xhtml+xml,application/xml;q=0.9,image/avif,image/webp,*/*;q=0.8',
      'accept-language': 'zh-CN,zh;q=0.9,en;q=0.8',
    };

    const doFetch = async (dispatcher?: Dispatcher) => {
      const controller = new AbortController();
      const timer = setTimeout(() => controller.abort(), timeoutMs);
      try {
        return await undiciFetch(targetUrl, {
          method: 'GET',
          headers,
          redirect: 'follow',
          signal: controller.signal,
          ...(dispatcher ? { dispatcher } : {}),
        });
      } finally {
        clearTimeout(timer);
      }
    };

    if (this.proxyDispatcher) {
      try {
        return await doFetch(this.proxyDispatcher);
      } catch {
        // Fall back to direct connection if local proxy is unavailable.
        return await doFetch(undefined);
      }
    }
    return await doFetch(undefined);
  }

  public async extractPage(rawUrl: string, forceRefresh = false): Promise<ExtractedPage> {
    const parsed = isAllowedHttpUrl(rawUrl);
    if (!parsed) {
      throw new Error(`Invalid URL for extraction: ${rawUrl}`);
    }

    const cacheKey = parsed.toString();
    const cached = this.extractCache.get(cacheKey);
    if (!forceRefresh && cached && cached.expiresAt > Date.now()) {
      return cached.page;
    }

    const resp = await this.fetchUpstream(cacheKey);
    const html = await resp.text();
    const finalUrl = resp.url || cacheKey;
    const extracted = extractMarkdownFromHtml(html, finalUrl);
    extracted.url = cacheKey;
    extracted.finalUrl = finalUrl;

    this.extractCache.set(cacheKey, {
      page: extracted,
      expiresAt: Date.now() + 15 * 60 * 1000,
    });

    return extracted;
  }

  private async handleRequest(
    req: http.IncomingMessage,
    res: http.ServerResponse,
  ): Promise<void> {
    const reqUrl = new URL(req.url || '/', this.origin);

    res.setHeader('Access-Control-Allow-Origin', '*');
    res.setHeader('Access-Control-Allow-Methods', 'GET, OPTIONS');
    res.setHeader('Access-Control-Allow-Headers', 'Content-Type');

    if (req.method === 'OPTIONS') {
      res.writeHead(204);
      res.end();
      return;
    }

    if (reqUrl.pathname === '/health') {
      res.writeHead(200, { 'content-type': 'application/json; charset=utf-8' });
      res.end(JSON.stringify({ ok: true, origin: this.origin }));
      return;
    }

    if (reqUrl.pathname === '/events') {
      const workspace = reqUrl.searchParams.get('workspace') || '*';
      res.writeHead(200, {
        'content-type': 'text/event-stream; charset=utf-8',
        'cache-control': 'no-cache, no-transform',
        connection: 'keep-alive',
      });
      res.write(`event: connected\ndata: ${JSON.stringify({ workspace })}\n\n`);
      this.sseClients.set(res, workspace);

      const keepAlive = setInterval(() => {
        try {
          res.write(': ping\n\n');
        } catch {
          clearInterval(keepAlive);
          this.sseClients.delete(res);
        }
      }, 25_000);

      req.on('close', () => {
        clearInterval(keepAlive);
        this.sseClients.delete(res);
      });
      return;
    }

    if (reqUrl.pathname === '/extract') {
      const target = reqUrl.searchParams.get('url') || '';
      const force = reqUrl.searchParams.get('refresh') === '1';
      try {
        const extracted = await this.extractPage(target, force);
        res.writeHead(200, { 'content-type': 'application/json; charset=utf-8' });
        res.end(JSON.stringify(extracted));
      } catch (err) {
        res.writeHead(502, { 'content-type': 'application/json; charset=utf-8' });
        res.end(
          JSON.stringify({
            error: err instanceof Error ? err.message : String(err),
          }),
        );
      }
      return;
    }

    if (reqUrl.pathname === '/proxy') {
      const target = reqUrl.searchParams.get('url') || '';
      const nodeId = reqUrl.searchParams.get('nodeId') || '';
      const parsed = isAllowedHttpUrl(target);

      if (!parsed) {
        res.writeHead(400, { 'content-type': 'text/plain; charset=utf-8' });
        res.end('Invalid or unsupported URL. Only http:// and https:// are allowed.');
        return;
      }

      if (isBlockedTracker(parsed.hostname)) {
        res.writeHead(204);
        res.end();
        return;
      }

      try {
        const upstream = await this.fetchUpstream(parsed.toString());
        const contentType = upstream.headers.get('content-type') || 'application/octet-stream';
        const finalUrl = upstream.url || parsed.toString();

        const outHeaders: Record<string, string> = {};
        upstream.headers.forEach((value, key) => {
          if (!STRIPPED_HEADERS.has(key.toLowerCase())) {
            outHeaders[key] = value;
          }
        });

        if (contentType.toLowerCase().includes('text/html')) {
          const rawHtml = await upstream.text();
          const rewritten = rewriteHtmlForIframe(rawHtml, finalUrl, this.origin, nodeId);
          outHeaders['content-type'] = 'text/html; charset=utf-8';
          outHeaders['cache-control'] = 'no-store';
          res.writeHead(upstream.status, outHeaders);
          res.end(rewritten);
          return;
        }

        const buffer = Buffer.from(await upstream.arrayBuffer());
        res.writeHead(upstream.status, outHeaders);
        res.end(buffer);
      } catch (err) {
        const causeMsg =
          err instanceof Error && err.cause instanceof Error ? ` (${err.cause.message})` : '';
        const message = (err instanceof Error ? err.message : String(err)) + causeMsg;
        res.writeHead(502, { 'content-type': 'text/html; charset=utf-8' });
        res.end(`<!doctype html>
<html>
  <head>
    <meta charset="utf-8" />
    <style>
      body { font-family: system-ui, sans-serif; padding: 20px; color: #e4e4e7; background: #18181b; margin: 0; }
      h3 { margin: 0 0 8px; font-size: 14px; color: #fca5a5; }
      p { margin: 0 0 8px; font-size: 12px; color: #a1a1aa; line-height: 1.5; word-break: break-all; }
      code { background: #27272a; padding: 2px 6px; border-radius: 4px; color: #f4f4f5; }
    </style>
  </head>
  <body>
    <h3>Unable to load page via Tabula local proxy</h3>
    <p>URL: <code>${escapeHtmlAttr(parsed.toString())}</code></p>
    <p>Error: ${escapeHtmlAttr(message)}</p>
    <p>Tip: Switch this card to <strong>Reader</strong> mode or open it in your external browser.</p>
  </body>
</html>`);
      }
      return;
    }

    res.writeHead(404, { 'content-type': 'text/plain; charset=utf-8' });
    res.end('Not found');
  }
}
