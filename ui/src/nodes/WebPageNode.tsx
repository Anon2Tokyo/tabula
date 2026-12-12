import React, { useEffect, useMemo, useState } from 'react';
import {
  Handle,
  NodeResizer,
  Position,
  useStore,
  type NodeProps,
} from '@xyflow/react';
import {
  BookOpen,
  Bookmark,
  ExternalLink,
  Globe,
  Maximize2,
  RefreshCw,
  Snowflake,
  Trash2,
} from 'lucide-react';
import { marked } from 'marked';
import type { LinkCanvasNode } from '../../../shared/canvas-types.js';
import { resolveUrlOrSearch } from '../../../shared/url-utils.js';
import type { TabulaFlowNode } from '../canvas-adapter.js';

const FAR_VIEWPORT_PADDING = 700;
const HIBERNATE_NODE_THRESHOLD = 12;

export const WebPageNode: React.FC<NodeProps<TabulaFlowNode>> = ({
  id,
  data,
  selected,
  positionAbsoluteX,
  positionAbsoluteY,
  width,
  height,
}) => {
  const node = data.canvasNode as LinkCanvasNode;
  const { callbacks } = data;
  const [urlDraft, setUrlDraft] = useState(node.url);
  const [reloadNonce, setReloadNonce] = useState(0);
  const [loadingReader, setLoadingReader] = useState(false);

  useEffect(() => {
    setUrlDraft(node.url);
  }, [node.url]);

  const mode = node.tabula?.mode ?? 'live';
  const frozen = Boolean(node.tabula?.frozen);
  const title = node.tabula?.title || node.url;
  const bookmarked = callbacks.isBookmarked(node.url);

  // Never unmount iframe just because user zooms in/out!
  // Only hibernate far off-screen cards when the canvas has > 12 webpage cards.
  const shouldKeepLive = useStore((state) => {
    if (state.nodes.length <= HIBERNATE_NODE_THRESHOLD) {
      return true;
    }
    const [tx, ty, zoom] = state.transform;
    const w = width ?? node.width ?? 520;
    const h = height ?? node.height ?? 400;
    const screenLeft = positionAbsoluteX * zoom + tx;
    const screenTop = positionAbsoluteY * zoom + ty;
    const screenRight = screenLeft + w * zoom;
    const screenBottom = screenTop + h * zoom;

    return (
      screenRight >= -FAR_VIEWPORT_PADDING &&
      screenLeft <= state.width + FAR_VIEWPORT_PADDING &&
      screenBottom >= -FAR_VIEWPORT_PADDING &&
      screenTop <= state.height + FAR_VIEWPORT_PADDING
    );
  });

  const shouldRenderIframe =
    mode === 'live' && !frozen && shouldKeepLive && Boolean(callbacks.proxyOrigin);

  const iframeSrc = useMemo(() => {
    if (!callbacks.proxyOrigin) return '';
    const u = new URL('/proxy', callbacks.proxyOrigin);
    u.searchParams.set('url', node.url);
    u.searchParams.set('nodeId', id);
    if (reloadNonce > 0) {
      u.searchParams.set('_r', String(reloadNonce));
    }
    return u.toString();
  }, [callbacks.proxyOrigin, node.url, id, reloadNonce]);

  const readerHtml = useMemo(() => {
    const md = node.tabula?.markdown || node.tabula?.summary || '';
    if (!md) return '';
    return marked.parse(md, { async: false }) as string;
  }, [node.tabula?.markdown, node.tabula?.summary]);

  const handleNavigate = (ev: React.FormEvent) => {
    ev.preventDefault();
    const trimmed = urlDraft.trim();
    if (!trimmed) return;
    const resolved = resolveUrlOrSearch(trimmed, callbacks.searchEngine);
    setUrlDraft(resolved.url);
    callbacks.onUpdateNode(id, (prev) =>
      prev.type === 'link'
        ? {
            ...prev,
            url: resolved.url,
            tabula: {
              ...prev.tabula,
              title: resolved.displayTitle,
              markdown: undefined,
              summary: undefined,
            },
          }
        : prev,
    );
  };

  const toggleMode = async () => {
    const nextMode = mode === 'live' ? 'reader' : 'live';
    callbacks.onUpdateNode(id, (prev) => ({
      ...prev,
      tabula: { ...prev.tabula, mode: nextMode },
    }));

    if (nextMode === 'reader' && !node.tabula?.markdown) {
      setLoadingReader(true);
      try {
        await callbacks.onExtractPage(id, node.url, false);
      } finally {
        setLoadingReader(false);
      }
    }
  };

  const toggleFreeze = () => {
    callbacks.onUpdateNode(id, (prev) => ({
      ...prev,
      tabula: { ...prev.tabula, frozen: !frozen },
    }));
  };

  const handleRefresh = async () => {
    if (mode === 'reader') {
      setLoadingReader(true);
      try {
        await callbacks.onExtractPage(id, node.url, true);
      } finally {
        setLoadingReader(false);
      }
    } else {
      setReloadNonce((n) => n + 1);
    }
  };

  return (
    <div
      className={`tabula-node-card ${selected ? 'selected' : ''}`}
      onMouseEnter={() => callbacks.onHoverNode(id)}
      onMouseLeave={() => callbacks.onHoverNode(null)}
    >
      <NodeResizer
        minWidth={300}
        minHeight={220}
        isVisible={true}
        onResizeStart={() => callbacks.onSetInteracting(true)}
        onResizeEnd={(_ev, params) => {
          callbacks.onSetInteracting(false);
          callbacks.onUpdateNode(id, (prev) => ({
            ...prev,
            x: Math.round(params.x),
            y: Math.round(params.y),
            width: Math.round(params.width),
            height: Math.round(params.height),
          }));
        }}
      />
      <Handle id="left-target" type="target" position={Position.Left} />
      <Handle id="left-source" type="source" position={Position.Left} />
      <Handle id="right-target" type="target" position={Position.Right} />
      <Handle id="right-source" type="source" position={Position.Right} />

      <div className="tabula-node-header">
        <Globe size={14} color="#60a5fa" />
        <span className="tabula-node-title" title={title}>
          {title}
        </span>

        <button
          type="button"
          className="tabula-icon-btn"
          title="Focus Mode (Hover + Space)"
          onClick={() => callbacks.onFocusNode(id)}
        >
          <Maximize2 size={13} />
        </button>

        <button
          type="button"
          className={`tabula-icon-btn ${bookmarked ? 'active' : ''}`}
          title={bookmarked ? 'Remove bookmark (⌘D)' : 'Bookmark URL (⌘D)'}
          onClick={() => callbacks.onToggleBookmark(node.url, title)}
        >
          <Bookmark size={13} fill={bookmarked ? 'currentColor' : 'none'} />
        </button>

        <button
          type="button"
          className={`tabula-icon-btn ${mode === 'reader' ? 'active' : ''}`}
          title={mode === 'reader' ? 'Switch to Live proxied webpage' : 'Switch to clean Reader mode'}
          onClick={() => void toggleMode()}
        >
          <BookOpen size={13} />
        </button>

        <button
          type="button"
          className={`tabula-icon-btn ${frozen ? 'active' : ''}`}
          title={frozen ? 'Unfreeze live iframe' : 'Freeze card to save memory'}
          onClick={toggleFreeze}
        >
          <Snowflake size={13} />
        </button>

        <button
          type="button"
          className="tabula-icon-btn"
          title="Refresh page"
          onClick={() => void handleRefresh()}
        >
          <RefreshCw size={13} />
        </button>

        <button
          type="button"
          className="tabula-icon-btn"
          title="Open in external browser"
          onClick={() => callbacks.onOpenExternal(node.url)}
        >
          <ExternalLink size={13} />
        </button>

        <button
          type="button"
          className="tabula-icon-btn"
          title="Delete node"
          onClick={() => callbacks.onDeleteNode(id)}
        >
          <Trash2 size={13} />
        </button>
      </div>

      <form className="tabula-url-bar nodrag" onSubmit={handleNavigate}>
        <input
          className="tabula-url-input"
          value={urlDraft}
          onChange={(e) => setUrlDraft(e.target.value)}
          placeholder="Enter URL or search..."
        />
      </form>

      <div className="tabula-node-body nodrag nowheel">
        {mode === 'reader' ? (
          <div className="tabula-reader">
            {loadingReader ? (
              <p style={{ color: 'var(--tabula-text-muted)' }}>
                Extracting clean Markdown via Readability...
              </p>
            ) : readerHtml ? (
              <div dangerouslySetInnerHTML={{ __html: readerHtml }} />
            ) : (
              <div>
                <p style={{ color: 'var(--tabula-text-muted)' }}>
                  No extracted content yet.
                </p>
                <button
                  type="button"
                  className="tabula-btn"
                  onClick={() => void handleRefresh()}
                >
                  Extract Page Content
                </button>
              </div>
            )}
          </div>
        ) : shouldRenderIframe ? (
          <iframe
            className="tabula-iframe"
            src={iframeSrc}
            title={title}
            sandbox="allow-scripts allow-same-origin allow-forms allow-popups"
            referrerPolicy="no-referrer"
          />
        ) : (
          <div className="tabula-hibernated">
            <div>
              <div
                style={{
                  display: 'flex',
                  alignItems: 'center',
                  gap: 6,
                  fontSize: 11,
                  color: '#60a5fa',
                  marginBottom: 6,
                }}
              >
                <Snowflake size={12} />
                <span>
                  {frozen
                    ? 'Frozen (Memory Saved)'
                    : 'Auto-Hibernated (Out of Viewport / Zoomed Out)'}
                </span>
              </div>
              <p className="tabula-hibernated-summary">
                {node.tabula?.summary ||
                  'Iframe unloaded automatically to conserve RAM. Bring card into view or click Wake to resume live browsing.'}
              </p>
            </div>
            <div style={{ display: 'flex', gap: 6 }}>
              {frozen && (
                <button
                  type="button"
                  className="tabula-btn tabula-btn-primary"
                  onClick={toggleFreeze}
                >
                  Wake Live Page
                </button>
              )}
              <button
                type="button"
                className="tabula-btn"
                onClick={() => void toggleMode()}
              >
                Open Reader View
              </button>
            </div>
          </div>
        )}
      </div>
    </div>
  );
};
