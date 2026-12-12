import React, { useCallback, useEffect, useMemo, useRef, useState } from 'react';
import {
  addEdge,
  Background,
  BackgroundVariant,
  Controls,
  MiniMap,
  ReactFlow,
  useEdgesState,
  useNodesState,
  useReactFlow,
  type Connection,
  type Edge,
  type NodeTypes,
} from '@xyflow/react';
import { useApp, useHostStyles } from '@modelcontextprotocol/ext-apps/react';
import {
  Bookmark,
  BookOpen,
  Code2,
  Copy,
  ExternalLink,
  Globe,
  LayoutGrid,
  MessageSquarePlus,
  Minimize2,
  Search,
  Send,
  Settings,
  Sparkles,
  StickyNote,
  Trash2,
} from 'lucide-react';
import { marked } from 'marked';
import { z } from 'zod';
import type {
  CanvasSnapshotPayload,
  ExtractedPage,
  LinkCanvasNode,
  SearchEngineId,
  TabulaBookmark,
  TabulaCanvasDocument,
  TabulaCanvasNode,
  TabulaSettings,
} from '../../shared/canvas-types.js';
import { resolveUrlOrSearch } from '../../shared/url-utils.js';
import {
  documentToFlow,
  flowToDocument,
  type TabulaFlowNode,
  type TabulaNodeCallbacks,
} from './canvas-adapter.js';
import { CodeRefNode } from './nodes/CodeRefNode.js';
import { NoteNode } from './nodes/NoteNode.js';
import { WebPageNode } from './nodes/WebPageNode.js';

const NODE_TYPES: NodeTypes = {
  webpage: WebPageNode,
  note: NoteNode,
  coderef: CodeRefNode,
};

type AddModalKind = 'note' | 'coderef' | null;
type OmniBarState =
  | { mode: 'new' }
  | { mode: 'replace'; nodeId: string }
  | null;

interface DraggedLinkPayload {
  url: string;
  title?: string;
  sourceNodeId?: string;
  isImage?: boolean;
}

function toFileUri(filePath: string): string {
  if (filePath.startsWith('file://')) return filePath;
  const normalized = filePath.replace(/\\/g, '/');
  return normalized.startsWith('/') ? `file://${normalized}` : `file:///${normalized}`;
}

function isEditableElement(target: EventTarget | null): boolean {
  if (!(target instanceof HTMLElement)) return false;
  const tag = target.tagName;
  return (
    tag === 'INPUT' ||
    tag === 'TEXTAREA' ||
    tag === 'SELECT' ||
    target.isContentEditable
  );
}

export const App: React.FC = () => {
  const [workspace, setWorkspace] = useState('default');
  const [workspaces, setWorkspaces] = useState<string[]>(['default']);
  const [bookmarks, setBookmarks] = useState<TabulaBookmark[]>([]);
  const [showBookmarks, setShowBookmarks] = useState(false);
  const [proxyOrigin, setProxyOrigin] = useState('');
  const [settings, setSettings] = useState<TabulaSettings>({
    searchEngine: 'bing',
    upstreamProxy: 'http://127.0.0.1:7890',
  });
  const [showSettings, setShowSettings] = useState(false);
  const [settingsEngineDraft, setSettingsEngineDraft] = useState<SearchEngineId>('bing');
  const [settingsProxyDraft, setSettingsProxyDraft] = useState('http://127.0.0.1:7890');

  const [isInteracting, setIsInteracting] = useState(false);
  const [draggingLink, setDraggingLink] = useState<DraggedLinkPayload | null>(null);
  const [dragGhostPos, setDragGhostPos] = useState<{ x: number; y: number } | null>(null);

  const [saveStatus, setSaveStatus] = useState<'idle' | 'saving' | 'saved'>('idle');
  const [toast, setToast] = useState<string | null>(null);

  const [omniBar, setOmniBar] = useState<OmniBarState>(null);
  const [omniValue, setOmniValue] = useState('');
  const [focusedNodeId, setFocusedNodeId] = useState<string | null>(null);
  const [focusUrlDraft, setFocusUrlDraft] = useState('');

  const [modalKind, setModalKind] = useState<AddModalKind>(null);
  const [modalInputA, setModalInputA] = useState('');
  const [modalInputB, setModalInputB] = useState('');
  const [layoutDir, setLayoutDir] = useState<'LR' | 'TB'>('LR');

  const [nodes, setNodes, onNodesChange] = useNodesState<TabulaFlowNode>([]);
  const [edges, setEdges, onEdgesChange] = useEdgesState<Edge>([]);

  const { fitView, screenToFlowPosition, getViewport, setViewport } = useReactFlow();
  const hasLoadedRef = useRef(false);
  const lastVersionRef = useRef(0);
  const saveTimerRef = useRef<number | null>(null);
  const pointerDropHandledRef = useRef(false);
  const dragGhostPosRef = useRef<{ x: number; y: number } | null>(null);
  const hoveredNodeIdRef = useRef<string | null>(null);
  const draggingLinkRef = useRef<DraggedLinkPayload | null>(null);
  const nodesRef = useRef(nodes);
  const edgesRef = useRef(edges);
  const bookmarksRef = useRef(bookmarks);
  const settingsRef = useRef(settings);
  const workspaceRef = useRef(workspace);
  const proxyOriginRef = useRef(proxyOrigin);
  const focusedNodeIdRef = useRef(focusedNodeId);

  nodesRef.current = nodes;
  edgesRef.current = edges;
  bookmarksRef.current = bookmarks;
  settingsRef.current = settings;
  workspaceRef.current = workspace;
  proxyOriginRef.current = proxyOrigin;
  focusedNodeIdRef.current = focusedNodeId;

  const showToast = useCallback((msg: string) => {
    setToast(msg);
    window.setTimeout(() => {
      setToast((curr) => (curr === msg ? null : curr));
    }, 2600);
  }, []);

  const applySnapshotRef = useRef<(snapshot: CanvasSnapshotPayload) => void>(() => {});

  const { app, isConnected, error } = useApp({
    appInfo: { name: 'Tabula', version: '0.1.0' },
    capabilities: {},
    onAppCreated: (createdApp) => {
      createdApp.ontoolresult = (result) => {
        const sc = result.structuredContent as unknown as Partial<CanvasSnapshotPayload> | undefined;
        if (sc && sc.document && sc.workspace) {
          applySnapshotRef.current(sc as CanvasSnapshotPayload);
        }
      };
    },
  });

  useHostStyles(app, app?.getHostContext());

  const hostCaps = app?.getHostCapabilities();
  const canUpdateContext = Boolean(hostCaps?.updateModelContext);
  const canSendMessage = Boolean(hostCaps?.message);

  const scheduleSave = useCallback(
    (
      nextNodes?: TabulaFlowNode[],
      nextEdges?: Edge[],
      nextBookmarks?: TabulaBookmark[],
    ) => {
      if (!app || !hasLoadedRef.current) return;
      if (saveTimerRef.current !== null) {
        window.clearTimeout(saveTimerRef.current);
      }
      setSaveStatus('saving');
      saveTimerRef.current = window.setTimeout(async () => {
        const currentNodes = nextNodes ?? nodesRef.current;
        const currentEdges = nextEdges ?? edgesRef.current;
        const currentBookmarks = nextBookmarks ?? bookmarksRef.current;
        const doc = flowToDocument(currentNodes, currentEdges);
        const selectedNodeIds = currentNodes.filter((n) => n.selected).map((n) => n.id);
        try {
          const res = await app.callServerTool({
            name: 'app_save_canvas',
            arguments: {
              workspace_name: workspaceRef.current,
              nodes: doc.nodes,
              edges: doc.edges,
              bookmarks: currentBookmarks,
              selected_node_ids: selectedNodeIds,
            },
          });
          const sc = res.structuredContent as { version?: number } | undefined;
          if (sc?.version) {
            lastVersionRef.current = Math.max(lastVersionRef.current, sc.version);
          }
          setSaveStatus('saved');
        } catch {
          setSaveStatus('idle');
        }
      }, 300);
    },
    [app],
  );

  const toggleBookmark = useCallback(
    (url: string, title: string) => {
      setBookmarks((prev) => {
        const exists = prev.some((b) => b.url === url);
        const next = exists
          ? prev.filter((b) => b.url !== url)
          : [
              {
                id: `bm-${Date.now().toString(36)}`,
                url,
                title: title || url,
                createdAt: new Date().toISOString(),
              },
              ...prev,
            ];
        scheduleSave(nodesRef.current, edgesRef.current, next);
        showToast(exists ? 'Removed bookmark' : `Bookmarked "${title || url}"`);
        return next;
      });
    },
    [scheduleSave, showToast],
  );

  const isBookmarked = useCallback(
    (url: string) => bookmarksRef.current.some((b) => b.url === url),
    [],
  );

  const getActiveLinkNode = useCallback(
    (explicitId?: string | null): LinkCanvasNode | null => {
      const candidateId =
        explicitId ??
        focusedNodeIdRef.current ??
        hoveredNodeIdRef.current ??
        nodesRef.current.find((n) => n.selected)?.id;
      if (!candidateId) return null;
      const found = nodesRef.current.find((n) => n.id === candidateId);
      if (found && found.data.canvasNode.type === 'link') {
        return found.data.canvasNode;
      }
      return null;
    },
    [],
  );

  const copyNodeUrl = useCallback(
    async (explicitId?: string | null) => {
      const node = getActiveLinkNode(explicitId);
      if (!node) {
        showToast('Hover or select a webpage frame first');
        return;
      }
      try {
        await navigator.clipboard.writeText(node.url);
        showToast(`Copied URL: ${node.url}`);
      } catch {
        showToast(node.url);
      }
    },
    [getActiveLinkNode, showToast],
  );

  const callbacks = useMemo<TabulaNodeCallbacks>(
    () => ({
      proxyOrigin,
      searchEngine: settings.searchEngine,
      onUpdateNode: (id, updater) => {
        setNodes((prev) => {
          const next = prev.map((n) =>
            n.id === id
              ? {
                  ...n,
                  data: {
                    ...n.data,
                    canvasNode: updater(n.data.canvasNode),
                  },
                }
              : n,
          );
          scheduleSave(next, edgesRef.current);
          return next;
        });
      },
      onDeleteNode: (id) => {
        const nextNodes = nodesRef.current.filter((n) => n.id !== id);
        const nextEdges = edgesRef.current.filter((e) => e.source !== id && e.target !== id);
        if (focusedNodeIdRef.current === id) {
          setFocusedNodeId(null);
        }
        setNodes(nextNodes);
        setEdges(nextEdges);
        scheduleSave(nextNodes, nextEdges);
      },
      onExtractPage: async (id, url, forceRefresh = false) => {
        if (!app) return;
        try {
          const res = await app.callServerTool({
            name: 'app_extract_page',
            arguments: {
              url,
              node_id: id,
              workspace_name: workspaceRef.current,
              force_refresh: forceRefresh,
            },
          });
          const extracted = res.structuredContent as unknown as ExtractedPage | undefined;
          if (extracted) {
            setNodes((prev) =>
              prev.map((n) =>
                n.id === id
                  ? {
                      ...n,
                      data: {
                        ...n.data,
                        canvasNode: {
                          ...n.data.canvasNode,
                          tabula: {
                            ...n.data.canvasNode.tabula,
                            title: extracted.title || n.data.canvasNode.tabula?.title,
                            summary: extracted.excerpt,
                            markdown: extracted.markdown,
                            fetchedAt: extracted.fetchedAt,
                          },
                        },
                      },
                    }
                  : n,
              ),
            );
            showToast(`Extracted "${extracted.title}"`);
          }
        } catch {
          showToast('Failed to extract page content');
        }
      },
      onOpenExternal: (url) => {
        if (app && hostCaps?.openLinks) {
          void app.openLink({ url });
        } else {
          window.open(url, '_blank', 'noopener,noreferrer');
        }
      },
      onOpenLocalFile: async (file, subpath) => {
        if (app) {
          try {
            const res = await app.request(
              {
                method: 'com.google.antigravity/toggle-aux-pane',
                params: { tabType: 'fileView', uri: toFileUri(file) },
              } as unknown as Parameters<typeof app.request>[0],
              z.object({ isError: z.boolean().optional() }).passthrough(),
            );
            if (!res.isError) {
              showToast(`Opened ${file}`);
              return;
            }
          } catch {
            // Non-Antigravity host fallback.
          }
        }
        try {
          await navigator.clipboard.writeText(`${file}${subpath || ''}`);
          showToast(`Copied path: ${file}${subpath || ''}`);
        } catch {
          showToast(`${file}${subpath || ''}`);
        }
      },
      onFocusNode: (id) => {
        setFocusedNodeId((curr) => (curr === id ? null : id));
      },
      onHoverNode: (id) => {
        hoveredNodeIdRef.current = id;
      },
      onToggleBookmark: toggleBookmark,
      isBookmarked,
      onSetInteracting: (interacting) => {
        setIsInteracting(interacting);
      },
    }),
    [
      app,
      hostCaps?.openLinks,
      isBookmarked,
      proxyOrigin,
      scheduleSave,
      setEdges,
      setNodes,
      settings.searchEngine,
      showToast,
      toggleBookmark,
    ],
  );

  const spawnWebpageCard = useCallback(
    (rawInput: string, customTitle?: string, pos?: { x: number; y: number }) => {
      const resolved = resolveUrlOrSearch(rawInput, settingsRef.current.searchEngine);
      const center =
        pos ??
        screenToFlowPosition({
          x: window.innerWidth / 2,
          y: window.innerHeight / 2,
        });
      const jitter = pos ? 0 : (nodesRef.current.length % 5) * 24;
      const created: LinkCanvasNode = {
        id: `web-${Date.now().toString(36)}`,
        type: 'link',
        url: resolved.url,
        x: Math.round(center.x - 260 + jitter),
        y: Math.round(center.y - 200 + jitter),
        width: 560,
        height: 440,
        tabula: {
          title: customTitle?.trim() || resolved.displayTitle,
          mode: 'live',
          frozen: false,
        },
      };

      const flowNode: TabulaFlowNode = {
        id: created.id,
        type: 'webpage',
        position: { x: created.x, y: created.y },
        style: { width: created.width, height: created.height },
        data: { canvasNode: created, callbacks },
      };

      const nextNodes = [...nodesRef.current, flowNode];
      setNodes(nextNodes);
      scheduleSave(nextNodes, edgesRef.current);
      showToast(
        resolved.isSearch ? `Searching: ${rawInput.trim()}` : `Opened ${resolved.displayTitle}`,
      );
    },
    [callbacks, scheduleSave, screenToFlowPosition, setNodes, showToast],
  );

  const openNewOmniBar = useCallback(() => {
    setOmniValue('');
    setOmniBar({ mode: 'new' });
  }, []);

  const openReplaceOmniBar = useCallback(
    (explicitId?: string | null) => {
      const active = getActiveLinkNode(explicitId);
      if (!active) {
        openNewOmniBar();
        return;
      }
      setOmniValue(active.url);
      setOmniBar({ mode: 'replace', nodeId: active.id });
    },
    [getActiveLinkNode, openNewOmniBar],
  );

  const applyDocument = useCallback(
    (doc: TabulaCanvasDocument, nextProxyOrigin?: string) => {
      const originToUse = nextProxyOrigin ?? proxyOriginRef.current;
      const version = doc.tabula?.version ?? 1;
      lastVersionRef.current = Math.max(lastVersionRef.current, version);
      if (Array.isArray(doc.tabula?.bookmarks)) {
        setBookmarks(doc.tabula.bookmarks);
      }
      const mapped = documentToFlow(doc, {
        ...callbacks,
        proxyOrigin: originToUse,
      });
      setNodes(mapped.nodes);
      setEdges(mapped.edges);
    },
    [callbacks, setEdges, setNodes],
  );

  applySnapshotRef.current = (snapshot: CanvasSnapshotPayload) => {
    hasLoadedRef.current = true;
    setWorkspace(snapshot.workspace);
    setWorkspaces(snapshot.workspaces);
    setProxyOrigin(snapshot.proxyOrigin);
    if (snapshot.settings) {
      setSettings(snapshot.settings);
      setSettingsEngineDraft(snapshot.settings.searchEngine);
      setSettingsProxyDraft(snapshot.settings.upstreamProxy);
    }
    applyDocument(snapshot.document, snapshot.proxyOrigin);
    window.setTimeout(() => void fitView({ padding: 0.16, duration: 220 }), 60);
  };

  useEffect(() => {
    setNodes((prev) =>
      prev.map((n) => ({
        ...n,
        data: { ...n.data, callbacks },
      })),
    );
  }, [callbacks, setNodes]);

  useEffect(() => {
    if (!app || !isConnected || proxyOrigin) return;
    void (async () => {
      try {
        const res = await app.callServerTool({
          name: 'app_load_canvas',
          arguments: { workspace_name: workspaceRef.current },
        });
        const sc = res.structuredContent as unknown as CanvasSnapshotPayload | undefined;
        if (sc?.document) {
          applySnapshotRef.current(sc);
        }
      } catch {
        // Ignore until tool result arrives
      }
    })();
  }, [app, isConnected, proxyOrigin]);

  // SSE subscription for real-time Agent updates
  useEffect(() => {
    if (!proxyOrigin) return;
    const url = new URL('/events', proxyOrigin);
    url.searchParams.set('workspace', workspace);
    const source = new EventSource(url.toString());

    source.addEventListener('canvas-updated', (event) => {
      try {
        const parsed = JSON.parse((event as MessageEvent).data) as {
          workspace: string;
          version: number;
          document: TabulaCanvasDocument;
        };
        if (parsed.workspace === workspaceRef.current && parsed.version > lastVersionRef.current) {
          applyDocument(parsed.document, proxyOrigin);
        }
      } catch {
        // Ignore malformed SSE payload
      }
    });

    return () => source.close();
  }, [proxyOrigin, workspace, applyDocument]);

  // Global Tabula spatial-browser keyboard shortcuts (Windows Ctrl + macOS ⌘)
  useEffect(() => {
    const onKeyDown = (ev: KeyboardEvent) => {
      const mod = ev.metaKey || ev.ctrlKey;
      const key = ev.key.toLowerCase();

      if (mod && key === 't') {
        ev.preventDefault();
        openNewOmniBar();
        return;
      }

      if (mod && key === 'l') {
        ev.preventDefault();
        openReplaceOmniBar();
        return;
      }

      if (mod && key === 'd') {
        ev.preventDefault();
        const active = getActiveLinkNode();
        if (active) {
          toggleBookmark(active.url, active.tabula?.title || active.url);
        } else {
          showToast('Hover or select a webpage frame to bookmark');
        }
        return;
      }

      if (mod && ev.shiftKey && key === 'c') {
        ev.preventDefault();
        void copyNodeUrl();
        return;
      }

      if (
        (key === 'delete' || key === 'backspace') &&
        !isEditableElement(ev.target) &&
        !omniBar &&
        !modalKind &&
        !showSettings
      ) {
        const selectedIds = nodesRef.current.filter((n) => n.selected).map((n) => n.id);
        const idsToDelete =
          selectedIds.length > 0
            ? selectedIds
            : hoveredNodeIdRef.current
              ? [hoveredNodeIdRef.current]
              : [];
        if (idsToDelete.length > 0) {
          ev.preventDefault();
          const deleteSet = new Set(idsToDelete);
          const nextNodes = nodesRef.current.filter((n) => !deleteSet.has(n.id));
          const nextEdges = edgesRef.current.filter(
            (e) => !deleteSet.has(e.source) && !deleteSet.has(e.target),
          );
          if (focusedNodeIdRef.current && deleteSet.has(focusedNodeIdRef.current)) {
            setFocusedNodeId(null);
          }
          setNodes(nextNodes);
          setEdges(nextEdges);
          scheduleSave(nextNodes, nextEdges);
          showToast(
            idsToDelete.length === 1 ? 'Deleted node' : `Deleted ${idsToDelete.length} nodes`,
          );
        }
        return;
      }

      if (key === 'escape') {
        if (draggingLinkRef.current) {
          draggingLinkRef.current = null;
          setDraggingLink(null);
          setDragGhostPos(null);
          return;
        }
        if (omniBar) {
          setOmniBar(null);
          return;
        }
        if (showSettings) {
          setShowSettings(false);
          return;
        }
        if (showBookmarks) {
          setShowBookmarks(false);
          return;
        }
        if (focusedNodeIdRef.current) {
          setFocusedNodeId(null);
          return;
        }
      }

      if (
        ev.code === 'Space' &&
        !isEditableElement(ev.target) &&
        !omniBar &&
        !modalKind &&
        !showSettings
      ) {
        if (focusedNodeIdRef.current) {
          ev.preventDefault();
          setFocusedNodeId(null);
          return;
        }
        const targetId =
          hoveredNodeIdRef.current ??
          nodesRef.current.find((n) => n.selected && n.data.canvasNode.type === 'link')?.id;
        if (targetId) {
          const targetNode = nodesRef.current.find((n) => n.id === targetId);
          if (targetNode?.data.canvasNode.type === 'link') {
            ev.preventDefault();
            setFocusedNodeId(targetId);
          }
        }
      }
    };

    window.addEventListener('keydown', onKeyDown);
    return () => window.removeEventListener('keydown', onKeyDown);
  }, [
    copyNodeUrl,
    getActiveLinkNode,
    modalKind,
    omniBar,
    openNewOmniBar,
    openReplaceOmniBar,
    showBookmarks,
    showSettings,
    showToast,
    toggleBookmark,
  ]);

  // Listen to postMessage from proxied iframes (Drag Link Start/End, Alt+Click, Shortcuts)
  useEffect(() => {
    const onMessage = (event: MessageEvent) => {
      const msg = event.data as
        | {
            type?: string;
            action?: string;
            sourceNodeId?: string;
            url?: string;
            title?: string;
            side?: 'left' | 'right';
            isImage?: boolean;
            relX?: number;
            relY?: number;
            iframeW?: number;
            iframeH?: number;
            outside?: boolean;
            dist?: number;
          }
        | undefined;
      if (!msg || typeof msg !== 'object') return;

      const mapIframeRelToScreen = (
        sourceNodeId: string | undefined,
        relX: number | undefined,
        relY: number | undefined,
        iframeW: number | undefined,
        iframeH: number | undefined,
      ): { x: number; y: number } | null => {
        if (!sourceNodeId || relX === undefined || relY === undefined) return null;
        const iframeEl = document.querySelector(
          `[data-id="${sourceNodeId}"] iframe.tabula-iframe`,
        );
        if (!iframeEl) return null;
        const rect = iframeEl.getBoundingClientRect();
        const scaleX = iframeW && iframeW > 0 ? rect.width / iframeW : 1;
        const scaleY = iframeH && iframeH > 0 ? rect.height / iframeH : 1;
        return {
          x: rect.left + relX * scaleX,
          y: rect.top + relY * scaleY,
        };
      };

      if (msg.type === 'TABULA_POINTER_DRAG_START' && msg.url) {
        const payload: DraggedLinkPayload = {
          url: msg.url,
          title: msg.title,
          sourceNodeId: msg.sourceNodeId,
          isImage: msg.isImage,
        };
        pointerDropHandledRef.current = false;
        draggingLinkRef.current = payload;
        setDraggingLink(payload);
        const screenPos = mapIframeRelToScreen(
          msg.sourceNodeId,
          msg.relX,
          msg.relY,
          msg.iframeW,
          msg.iframeH,
        );
        if (screenPos) {
          dragGhostPosRef.current = screenPos;
          setDragGhostPos(screenPos);
        }
        return;
      }

      if (msg.type === 'TABULA_POINTER_DRAG_MOVE') {
        const screenPos = mapIframeRelToScreen(
          msg.sourceNodeId,
          msg.relX,
          msg.relY,
          msg.iframeW,
          msg.iframeH,
        );
        if (screenPos) {
          dragGhostPosRef.current = screenPos;
          setDragGhostPos(screenPos);
        }
        return;
      }

      if (msg.type === 'TABULA_POINTER_DRAG_CANCEL') {
        draggingLinkRef.current = null;
        dragGhostPosRef.current = null;
        setDraggingLink(null);
        setDragGhostPos(null);
        setIsInteracting(false);
        return;
      }

      if (msg.type === 'TABULA_POINTER_DRAG_DROP' && msg.url) {
        if (pointerDropHandledRef.current) return;
        pointerDropHandledRef.current = true;
        const payload: DraggedLinkPayload = {
          url: msg.url,
          title: msg.title,
          sourceNodeId: msg.sourceNodeId,
          isImage: msg.isImage,
        };
        draggingLinkRef.current = null;
        dragGhostPosRef.current = null;
        setDraggingLink(null);
        setDragGhostPos(null);
        setIsInteracting(false);

        // Create the node when dragged outside the frame OR dragged >= 60px intentionally
        if (msg.outside || (msg.dist ?? 0) >= 60) {
          const screenPos = mapIframeRelToScreen(
            msg.sourceNodeId,
            msg.relX,
            msg.relY,
            msg.iframeW,
            msg.iframeH,
          );
          if (screenPos) {
            void finalizeDraggedLinkAt(payload, screenPos.x, screenPos.y);
          } else {
            const side: 'left' | 'right' = (msg.relX ?? 1) < 0 ? 'left' : 'right';
            if (app) {
              void (async () => {
                const res = await app.callServerTool({
                  name: 'app_open_child_webpage',
                  arguments: {
                    url: payload.url,
                    title: payload.title,
                    source_node_id: payload.sourceNodeId,
                    side,
                    workspace_name: workspaceRef.current,
                  },
                });
                const sc = res.structuredContent as { document?: TabulaCanvasDocument } | undefined;
                if (sc?.document) {
                  applyDocument(sc.document);
                  showToast(`Created linked node: ${payload.title || payload.url}`);
                }
              })();
            }
          }
        }
        return;
      }

      if (msg.type === 'TABULA_SHORTCUT') {
        if (msg.action === 'new-tab') openNewOmniBar();
        else if (msg.action === 'replace-url') openReplaceOmniBar(msg.sourceNodeId);
        else if (msg.action === 'bookmark') {
          const active = getActiveLinkNode(msg.sourceNodeId);
          if (active) toggleBookmark(active.url, active.tabula?.title || active.url);
        } else if (msg.action === 'copy-url') {
          void copyNodeUrl(msg.sourceNodeId);
        } else if (msg.action === 'delete' && msg.sourceNodeId) {
          callbacks.onDeleteNode(msg.sourceNodeId);
          showToast('Deleted node');
        } else if (msg.action === 'escape') {
          setOmniBar(null);
          setFocusedNodeId(null);
          draggingLinkRef.current = null;
          setDraggingLink(null);
          setDragGhostPos(null);
        }
        return;
      }

      if (msg.type === 'TABULA_OPEN_CHILD_NODE' && msg.url && app) {
        void (async () => {
          try {
            const res = await app.callServerTool({
              name: 'app_open_child_webpage',
              arguments: {
                url: msg.url,
                title: msg.title,
                source_node_id: msg.sourceNodeId,
                side: msg.side ?? 'right',
                workspace_name: workspaceRef.current,
              },
            });
            const sc = res.structuredContent as { document?: TabulaCanvasDocument } | undefined;
            if (sc?.document) {
              applyDocument(sc.document);
              showToast(`Spawned frame: ${msg.title || msg.url}`);
            }
          } catch {
            showToast('Failed to open linked webpage card');
          }
        })();
      } else if (msg.type === 'TABULA_PAGE_NAVIGATED' && msg.sourceNodeId && msg.url) {
        setNodes((prev) =>
          prev.map((n) =>
            n.id === msg.sourceNodeId && n.data.canvasNode.type === 'link'
              ? {
                  ...n,
                  data: {
                    ...n.data,
                    canvasNode: {
                      ...n.data.canvasNode,
                      url: msg.url!,
                      tabula: {
                        ...n.data.canvasNode.tabula,
                        title: msg.title || n.data.canvasNode.tabula?.title,
                      },
                    },
                  },
                }
              : n,
          ),
        );
      }
    };

    window.addEventListener('message', onMessage);
    return () => window.removeEventListener('message', onMessage);
  }, [
    app,
    applyDocument,
    copyNodeUrl,
    getActiveLinkNode,
    openNewOmniBar,
    openReplaceOmniBar,
    setNodes,
    showToast,
    toggleBookmark,
  ]);

  const finalizeDraggedLinkAt = async (
    payload: DraggedLinkPayload,
    clientX: number,
    clientY: number,
  ) => {
    const dropPos = screenToFlowPosition({ x: clientX, y: clientY });
    const targetX = Math.round(dropPos.x - 260);
    const targetY = Math.round(dropPos.y - 180);

    if (payload.sourceNodeId && app) {
      const sourceNode = nodesRef.current.find((n) => n.id === payload.sourceNodeId);
      const sourceWidth = sourceNode
        ? (sourceNode.measured?.width ?? sourceNode.data.canvasNode.width)
        : 520;
      const sourceCenterX = sourceNode ? sourceNode.position.x + sourceWidth / 2 : dropPos.x - 1;
      const side: 'left' | 'right' = dropPos.x < sourceCenterX ? 'left' : 'right';

      try {
        const res = await app.callServerTool({
          name: 'app_open_child_webpage',
          arguments: {
            url: payload.url,
            title: payload.title,
            source_node_id: payload.sourceNodeId,
            side,
            x: targetX,
            y: targetY,
            workspace_name: workspaceRef.current,
          },
        });
        const sc = res.structuredContent as { document?: TabulaCanvasDocument } | undefined;
        if (sc?.document) {
          applyDocument(sc.document);
          showToast(`Created linked node: ${payload.title || payload.url}`);
          return;
        }
      } catch {
        // Fallback to local spawn below
      }
    }

    spawnWebpageCard(payload.url, payload.title, { x: dropPos.x, y: dropPos.y });
  };

  const handleCanvasDragOver = (ev: React.DragEvent) => {
    ev.preventDefault();
    if (ev.dataTransfer) {
      ev.dataTransfer.dropEffect = 'link';
    }
  };

  // Seamless cross-border handoff + guaranteed drop completion (pointerup, mouseup, or buttons===0)
  useEffect(() => {
    if (!draggingLink) return;

    const completeDrop = (clientX: number, clientY: number) => {
      if (pointerDropHandledRef.current) return;
      const payload = draggingLinkRef.current;
      if (!payload || !payload.url) return;
      pointerDropHandledRef.current = true;
      draggingLinkRef.current = null;
      dragGhostPosRef.current = null;
      setDraggingLink(null);
      setDragGhostPos(null);
      void finalizeDraggedLinkAt(payload, clientX, clientY);
    };

    const onParentPointerMove = (ev: PointerEvent | MouseEvent) => {
      const pos = { x: ev.clientX, y: ev.clientY };
      dragGhostPosRef.current = pos;
      setDragGhostPos(pos);
      if ((ev.buttons & 1) === 0) {
        completeDrop(ev.clientX, ev.clientY);
      }
    };

    const onParentPointerUp = (ev: PointerEvent | MouseEvent) => {
      completeDrop(ev.clientX, ev.clientY);
    };

    // 60fps edge auto-pan: when dragging a link near any viewport border, smoothly pan the canvas!
    let rafId = 0;
    const EDGE_ZONE = 96;
    const TOP_OFFSET = 46;
    const MAX_SPEED = 18;

    const tickAutoPan = () => {
      const pos = dragGhostPosRef.current;
      if (pos) {
        let dx = 0;
        let dy = 0;
        const w = window.innerWidth;
        const h = window.innerHeight;

        if (pos.x > w - EDGE_ZONE) {
          const ratio = Math.min(1, (pos.x - (w - EDGE_ZONE)) / EDGE_ZONE);
          dx = -MAX_SPEED * (0.25 + 0.75 * ratio);
        } else if (pos.x < EDGE_ZONE) {
          const ratio = Math.min(1, (EDGE_ZONE - pos.x) / EDGE_ZONE);
          dx = MAX_SPEED * (0.25 + 0.75 * ratio);
        }

        if (pos.y > h - EDGE_ZONE) {
          const ratio = Math.min(1, (pos.y - (h - EDGE_ZONE)) / EDGE_ZONE);
          dy = -MAX_SPEED * (0.25 + 0.75 * ratio);
        } else if (pos.y < TOP_OFFSET + EDGE_ZONE) {
          const ratio = Math.min(1, (TOP_OFFSET + EDGE_ZONE - pos.y) / EDGE_ZONE);
          dy = MAX_SPEED * (0.25 + 0.75 * ratio);
        }

        if (dx !== 0 || dy !== 0) {
          const vp = getViewport();
          void setViewport({ x: vp.x + dx, y: vp.y + dy, zoom: vp.zoom }, { duration: 0 });
        }
      }
      rafId = window.requestAnimationFrame(tickAutoPan);
    };
    rafId = window.requestAnimationFrame(tickAutoPan);

    window.addEventListener('pointermove', onParentPointerMove, true);
    window.addEventListener('mousemove', onParentPointerMove, true);
    window.addEventListener('pointerup', onParentPointerUp, true);
    window.addEventListener('mouseup', onParentPointerUp, true);
    return () => {
      window.cancelAnimationFrame(rafId);
      window.removeEventListener('pointermove', onParentPointerMove, true);
      window.removeEventListener('mousemove', onParentPointerMove, true);
      window.removeEventListener('pointerup', onParentPointerUp, true);
      window.removeEventListener('mouseup', onParentPointerUp, true);
    };
  }, [draggingLink, getViewport, setViewport]);

  const handleCanvasDrop = async (ev: React.DragEvent) => {
    ev.preventDefault();
    ev.stopPropagation();

    const uriList =
      ev.dataTransfer?.getData('text/uri-list') || ev.dataTransfer?.getData('text/plain') || '';
    const firstLine = uriList
      .split(/\r?\n/)
      .map((l) => l.trim())
      .find((l) => l && !l.startsWith('#'));
    if (firstLine && /^https?:\/\//i.test(firstLine)) {
      await finalizeDraggedLinkAt({ url: firstLine, title: firstLine }, ev.clientX, ev.clientY);
    }
  };

  const handleSaveSettings = async (ev: React.FormEvent) => {
    ev.preventDefault();
    const next: TabulaSettings = {
      searchEngine: settingsEngineDraft,
      upstreamProxy: settingsProxyDraft.trim(),
    };
    setSettings(next);
    setShowSettings(false);

    if (app) {
      try {
        const res = await app.callServerTool({
          name: 'app_update_settings',
          arguments: {
            searchEngine: next.searchEngine,
            upstreamProxy: next.upstreamProxy,
          },
        });
        const sc = res.structuredContent as { settings?: TabulaSettings } | undefined;
        if (sc?.settings) {
          setSettings(sc.settings);
        }
      } catch {
        // Ignore if disconnected
      }
    }

    showToast(
      `Saved: ${next.searchEngine === 'google' ? 'Google' : 'Bing (Edge)'} · Proxy: ${next.upstreamProxy || 'Direct'}`,
    );
  };

  const handleQuickToggleEngine = async () => {
    const nextEngine: SearchEngineId = settings.searchEngine === 'google' ? 'bing' : 'google';
    const next: TabulaSettings = { ...settings, searchEngine: nextEngine };
    setSettings(next);
    setSettingsEngineDraft(nextEngine);
    if (app) {
      try {
        await app.callServerTool({
          name: 'app_update_settings',
          arguments: { searchEngine: nextEngine },
        });
      } catch {
        // Ignore
      }
    }
    showToast(`Search engine: ${nextEngine === 'google' ? 'Google' : 'Bing (Edge)'}`);
  };

  const focusedFlowNode = useMemo(
    () => (focusedNodeId ? nodes.find((n) => n.id === focusedNodeId) ?? null : null),
    [focusedNodeId, nodes],
  );
  const focusedLinkNode =
    focusedFlowNode?.data.canvasNode.type === 'link'
      ? (focusedFlowNode.data.canvasNode as LinkCanvasNode)
      : null;

  useEffect(() => {
    if (focusedLinkNode) {
      setFocusUrlDraft(focusedLinkNode.url);
    }
  }, [focusedLinkNode?.id, focusedLinkNode?.url]);

  const handleOmniSubmit = (ev: React.FormEvent) => {
    ev.preventDefault();
    const raw = omniValue.trim();
    if (!raw) {
      setOmniBar(null);
      return;
    }

    if (omniBar?.mode === 'replace') {
      const resolved = resolveUrlOrSearch(raw, settings.searchEngine);
      callbacks.onUpdateNode(omniBar.nodeId, (prev) =>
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
      showToast(
        resolved.isSearch ? `Searching: ${raw}` : `Navigated to ${resolved.displayTitle}`,
      );
    } else {
      spawnWebpageCard(raw);
    }

    setOmniBar(null);
    setOmniValue('');
  };

  const handleConnect = useCallback(
    (connection: Connection) => {
      setEdges((eds) => {
        const next = addEdge(
          {
            ...connection,
            style: { stroke: '#64748b', strokeWidth: 1.8 },
          },
          eds,
        );
        scheduleSave(nodesRef.current, next);
        return next;
      });
    },
    [scheduleSave, setEdges],
  );

  const handleSwitchWorkspace = async (nextWorkspace: string) => {
    if (!app) return;
    const res = await app.callServerTool({
      name: 'app_load_canvas',
      arguments: { workspace_name: nextWorkspace },
    });
    const sc = res.structuredContent as unknown as CanvasSnapshotPayload | undefined;
    if (sc?.document) {
      applySnapshotRef.current(sc);
      showToast(`Switched to "${sc.workspace}"`);
    }
  };

  const handleAutoLayout = async () => {
    if (!app) return;
    const nextDir = layoutDir === 'LR' ? 'TB' : 'LR';
    setLayoutDir(nextDir);
    const res = await app.callServerTool({
      name: 'app_auto_layout',
      arguments: { direction: layoutDir, workspace_name: workspace },
    });
    const sc = res.structuredContent as { document?: TabulaCanvasDocument } | undefined;
    if (sc?.document) {
      applyDocument(sc.document);
      window.setTimeout(() => void fitView({ padding: 0.16, duration: 240 }), 50);
      showToast(`Auto-laid out (${layoutDir})`);
    }
  };

  const buildContextSummaryText = () => {
    const selected = nodes.filter((n) => n.selected);
    const picked = selected.length > 0 ? selected : nodes;
    const pickedIds = new Set(picked.map((n) => n.id));
    const pickedEdges = edges.filter((e) => pickedIds.has(e.source) && pickedIds.has(e.target));

    const payload = {
      workspace,
      scope: selected.length > 0 ? 'selected' : 'all',
      nodes: picked.map((n) => {
        const c = n.data.canvasNode;
        if (c.type === 'link') {
          return {
            id: c.id,
            kind: 'webpage',
            title: c.tabula?.title || c.url,
            url: c.url,
            content: (c.tabula?.markdown || c.tabula?.summary || '').slice(0, 2800),
          };
        }
        if (c.type === 'file') {
          return {
            id: c.id,
            kind: 'code',
            file: c.file,
            subpath: c.subpath,
            snippet: (c.tabula?.snippet || '').slice(0, 2000),
          };
        }
        return {
          id: c.id,
          kind: 'note',
          title: c.tabula?.title || 'Note',
          content: c.type === 'text' ? c.text.slice(0, 2800) : '',
        };
      }),
      edges: pickedEdges.map((e) => ({
        from: e.source,
        to: e.target,
        label: typeof e.label === 'string' ? e.label : undefined,
      })),
    };

    return {
      count: picked.length,
      scope: payload.scope,
      text: JSON.stringify(payload, null, 2),
    };
  };

  const handleAttachContext = async () => {
    if (!app || !canUpdateContext) return;
    const { count, scope, text } = buildContextSummaryText();
    await app.updateModelContext({
      content: [
        {
          type: 'text',
          text: `Tabula Canvas Context (workspace: ${workspace}, ${count} ${scope} nodes):\n\`\`\`json\n${text}\n\`\`\``,
          _meta: {
            'com.google.antigravity/ui': {
              label: `Tabula: ${workspace} (${count} nodes)`,
            },
          },
        } as { type: 'text'; text: string },
      ],
    });
    showToast(`Attached ${count} nodes to next Agent message`);
  };

  const handleSendToAgent = async () => {
    if (!app || !canSendMessage) return;
    const { count, text } = buildContextSummaryText();
    await app.sendMessage({
      role: 'user',
      content: [
        {
          type: 'text',
          text: `Please analyze these ${count} nodes from my Tabula canvas (workspace "${workspace}") and summarize the key insights and relationships:\n\`\`\`json\n${text}\n\`\`\``,
        },
      ],
    });
    showToast(`Sent ${count} nodes to Agent`);
  };

  const handleModalSubmit = (ev: React.FormEvent) => {
    ev.preventDefault();
    const offset = nodes.length * 36;
    let created: TabulaCanvasNode | null = null;

    if (modalKind === 'note' && modalInputA.trim()) {
      created = {
        id: `note-${Date.now().toString(36)}`,
        type: 'text',
        text: modalInputA.trim(),
        x: 100 + offset,
        y: 80 + offset,
        width: 340,
        height: 240,
        color: '3',
        tabula: { title: modalInputB.trim() || 'Note' },
      };
    } else if (modalKind === 'coderef' && modalInputA.trim()) {
      created = {
        id: `code-${Date.now().toString(36)}`,
        type: 'file',
        file: modalInputA.trim(),
        subpath: modalInputB.trim() || undefined,
        x: 100 + offset,
        y: 80 + offset,
        width: 440,
        height: 260,
        tabula: { title: modalInputA.trim().split(/[\\/]/).pop() || modalInputA.trim() },
      };
    }

    if (created) {
      const flowNode: TabulaFlowNode = {
        id: created.id,
        type: created.type === 'file' ? 'coderef' : 'note',
        position: { x: created.x, y: created.y },
        style: { width: created.width, height: created.height },
        data: { canvasNode: created, callbacks },
      };
      const nextNodes = [...nodesRef.current, flowNode];
      setNodes(nextNodes);
      scheduleSave(nextNodes, edgesRef.current);
    }

    setModalKind(null);
    setModalInputA('');
    setModalInputB('');
  };

  const selectedCount = nodes.filter((n) => n.selected).length;
  const filteredBookmarks = useMemo(() => {
    const q = omniValue.trim().toLowerCase();
    if (!q) return bookmarks.slice(0, 6);
    return bookmarks
      .filter((b) => b.title.toLowerCase().includes(q) || b.url.toLowerCase().includes(q))
      .slice(0, 6);
  }, [bookmarks, omniValue]);

  const focusedReaderHtml = useMemo(() => {
    if (!focusedLinkNode) return '';
    const md = focusedLinkNode.tabula?.markdown || focusedLinkNode.tabula?.summary || '';
    return md ? (marked.parse(md, { async: false }) as string) : '';
  }, [focusedLinkNode]);

  return (
    <div className={`tabula-shell ${isInteracting ? 'is-interacting' : ''}`}>
      <div className="tabula-toolbar">
        <div className="tabula-toolbar-group">
          <span className="tabula-brand">
            <Sparkles size={15} color="#60a5fa" />
            Tabula <span style={{ fontSize: 10, opacity: 0.6, fontWeight: 500 }}>v0.1.8</span>
          </span>

          <select
            className="tabula-select"
            value={workspace}
            onChange={(e) => void handleSwitchWorkspace(e.target.value)}
            title="Switch .canvas workspace"
          >
            {workspaces.map((ws) => (
              <option key={ws} value={ws}>
                {ws}.canvas
              </option>
            ))}
          </select>

          <button
            type="button"
            className="tabula-btn tabula-btn-primary"
            onClick={openNewOmniBar}
            title="Open URL or search (Win: Ctrl+T / Mac: ⌘T)"
          >
            <Search size={13} />
            Open / Search
          </button>

          <button
            type="button"
            className="tabula-btn"
            onClick={() => setModalKind('note')}
          >
            <StickyNote size={13} />
            + Note
          </button>

          <button
            type="button"
            className="tabula-btn"
            onClick={() => setModalKind('coderef')}
          >
            <Code2 size={13} />
            + Code
          </button>

          <button
            type="button"
            className="tabula-btn"
            onClick={() => setShowBookmarks((v) => !v)}
            title="Bookmarks (Win: Ctrl+D / Mac: ⌘D to add)"
          >
            <Bookmark size={13} />
            Bookmarks ({bookmarks.length})
          </button>

          <button
            type="button"
            className="tabula-btn"
            onClick={() => void handleAutoLayout()}
            title={`Auto layout (${layoutDir})`}
          >
            <LayoutGrid size={13} />
            Layout ({layoutDir})
          </button>
        </div>

        <div className="tabula-toolbar-group">
          <button
            type="button"
            className="tabula-btn"
            onClick={() => void handleQuickToggleEngine()}
            title="Click to switch default search engine (Google / Bing Edge)"
          >
            <Globe size={13} />
            {settings.searchEngine === 'google' ? 'Google' : 'Bing (Edge)'}
          </button>

          <button
            type="button"
            className="tabula-btn"
            onClick={() => {
              setSettingsEngineDraft(settings.searchEngine);
              setSettingsProxyDraft(settings.upstreamProxy);
              setShowSettings(true);
            }}
            title="Search engine & local proxy settings"
          >
            <Settings size={13} />
            Proxy
          </button>

          {canUpdateContext && (
            <button
              type="button"
              className="tabula-btn"
              onClick={() => void handleAttachContext()}
              disabled={nodes.length === 0}
              title="Attach canvas context to your next message"
            >
              <MessageSquarePlus size={13} />
              Attach {selectedCount > 0 ? `(${selectedCount})` : 'All'}
            </button>
          )}

          {canSendMessage && (
            <button
              type="button"
              className="tabula-btn tabula-btn-primary"
              onClick={() => void handleSendToAgent()}
              disabled={nodes.length === 0}
              title="Send canvas context to Agent now"
            >
              <Send size={13} />
              Sync to Agent
            </button>
          )}

          <span className="tabula-badge">
            {nodes.length} frames · {saveStatus === 'saving' ? 'Saving...' : 'Synced'}
          </span>
        </div>
      </div>

      <div
        className="tabula-canvas-wrap"
        onDragOver={handleCanvasDragOver}
        onDrop={(e) => void handleCanvasDrop(e)}
      >
        <ReactFlow
          nodes={nodes}
          edges={edges}
          nodeTypes={NODE_TYPES}
          onNodeDragStart={() => setIsInteracting(true)}
          onNodeDragStop={() => setIsInteracting(false)}
          onMoveStart={() => setIsInteracting(true)}
          onMoveEnd={() => setIsInteracting(false)}
          onNodesChange={(changes) => {
            onNodesChange(changes);
            const hasPersistentChange = changes.some(
              (c) =>
                (c.type === 'position' && c.dragging === false) ||
                c.type === 'remove',
            );
            if (hasPersistentChange) {
              scheduleSave();
            }
          }}
          onEdgesChange={(changes) => {
            onEdgesChange(changes);
            if (changes.some((c) => c.type === 'remove')) {
              scheduleSave();
            }
          }}
          onConnect={handleConnect}
          minZoom={0.15}
          maxZoom={2}
          fitView
          deleteKeyCode={['Delete', 'Backspace']}
        >
          <Background variant={BackgroundVariant.Dots} gap={20} size={1} color="#334155" />
          <Controls />
          <MiniMap pannable zoomable />
        </ReactFlow>

        {draggingLink && dragGhostPos && (
          <div
            className="tabula-drag-ghost"
            style={{
              left: Math.min(window.innerWidth - 290, Math.max(12, dragGhostPos.x + 14)),
              top: Math.min(window.innerHeight - 70, Math.max(12, dragGhostPos.y + 14)),
            }}
          >
            <div style={{ fontWeight: 600 }}>
              + {draggingLink.title || 'New Webpage Node'}
            </div>
            <div className="tabula-drag-ghost-url">{draggingLink.url}</div>
          </div>
        )}

        {!focusedLinkNode && (
          <div className="tabula-shortcut-bar">
            <span>
              <span className="tabula-kbd">Ctrl / ⌘ + T</span>Open/Search
            </span>
            <span>
              <span className="tabula-kbd">Ctrl / ⌘ + L</span>Replace URL
            </span>
            <span>
              <span className="tabula-kbd">Ctrl / ⌘ + D</span>Bookmark
            </span>
            <span>
              <span className="tabula-kbd">Shift + Ctrl / ⌘ + C</span>Copy URL
            </span>
            <span>
              <span className="tabula-kbd">Hover + Space</span>Focus
            </span>
            <span>
              <span className="tabula-kbd">Drag Link Out</span>New Linked Node
            </span>
          </div>
        )}

        {showBookmarks && (
          <div className="tabula-bookmarks-popover">
            <div
              style={{
                display: 'flex',
                alignItems: 'center',
                justifyContent: 'space-between',
                marginBottom: 6,
                padding: '0 4px',
              }}
            >
              <strong style={{ fontSize: 12 }}>Bookmarks</strong>
              <span style={{ fontSize: 11, color: 'var(--tabula-text-muted)' }}>
                Ctrl/⌘+D on any frame
              </span>
            </div>
            {bookmarks.length === 0 ? (
              <div style={{ padding: 10, color: 'var(--tabula-text-muted)', fontSize: 12 }}>
                No bookmarks yet. Press Ctrl+D (Windows) or ⌘D (Mac) while hovering a webpage frame.
              </div>
            ) : (
              bookmarks.map((bm) => (
                <div
                  key={bm.id}
                  style={{ display: 'flex', alignItems: 'center', gap: 4 }}
                >
                  <button
                    type="button"
                    className="tabula-omnibar-item"
                    onClick={() => {
                      spawnWebpageCard(bm.url, bm.title);
                      setShowBookmarks(false);
                    }}
                  >
                    <span
                      style={{
                        overflow: 'hidden',
                        textOverflow: 'ellipsis',
                        whiteSpace: 'nowrap',
                      }}
                    >
                      {bm.title}
                    </span>
                  </button>
                  <button
                    type="button"
                    className="tabula-icon-btn"
                    title="Remove bookmark"
                    onClick={() => toggleBookmark(bm.url, bm.title)}
                  >
                    <Trash2 size={12} />
                  </button>
                </div>
              ))
            )}
          </div>
        )}

        {/* Focus Mode Overlay (Hover + Space) */}
        {focusedLinkNode && (
          <div className="tabula-focus-overlay">
            <div className="tabula-focus-bar">
              <Globe size={15} color="#60a5fa" />
              <form
                style={{ flex: 1, display: 'flex' }}
                onSubmit={(e) => {
                  e.preventDefault();
                  const resolved = resolveUrlOrSearch(focusUrlDraft, settings.searchEngine);
                  setFocusUrlDraft(resolved.url);
                  callbacks.onUpdateNode(focusedLinkNode.id, (prev) =>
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
                }}
              >
                <input
                  className="tabula-input"
                  style={{ flex: 1 }}
                  value={focusUrlDraft}
                  onChange={(e) => setFocusUrlDraft(e.target.value)}
                  placeholder="Enter URL or search..."
                />
              </form>

              <button
                type="button"
                className="tabula-btn"
                onClick={() => {
                  const nextMode =
                    (focusedLinkNode.tabula?.mode ?? 'live') === 'live' ? 'reader' : 'live';
                  callbacks.onUpdateNode(focusedLinkNode.id, (prev) => ({
                    ...prev,
                    tabula: { ...prev.tabula, mode: nextMode },
                  }));
                  if (nextMode === 'reader' && !focusedLinkNode.tabula?.markdown) {
                    void callbacks.onExtractPage(focusedLinkNode.id, focusedLinkNode.url, false);
                  }
                }}
              >
                <BookOpen size={13} />
                {(focusedLinkNode.tabula?.mode ?? 'live') === 'live' ? 'Reader' : 'Live'}
              </button>

              <button
                type="button"
                className="tabula-btn"
                onClick={() =>
                  toggleBookmark(
                    focusedLinkNode.url,
                    focusedLinkNode.tabula?.title || focusedLinkNode.url,
                  )
                }
              >
                <Bookmark
                  size={13}
                  fill={isBookmarked(focusedLinkNode.url) ? 'currentColor' : 'none'}
                />
              </button>

              <button
                type="button"
                className="tabula-btn"
                onClick={() => void copyNodeUrl(focusedLinkNode.id)}
                title="Copy URL (Shift+Ctrl/⌘+C)"
              >
                <Copy size={13} />
              </button>

              <button
                type="button"
                className="tabula-btn"
                onClick={() => callbacks.onOpenExternal(focusedLinkNode.url)}
                title="Open in external browser"
              >
                <ExternalLink size={13} />
              </button>

              <button
                type="button"
                className="tabula-btn tabula-btn-primary"
                onClick={() => setFocusedNodeId(null)}
              >
                <Minimize2 size={13} />
                Exit Focus (Esc)
              </button>
            </div>

            <div style={{ flex: 1, minHeight: 0, position: 'relative' }}>
              {(focusedLinkNode.tabula?.mode ?? 'live') === 'reader' ? (
                <div
                  className="tabula-reader"
                  style={{ maxWidth: 820, margin: '0 auto', padding: '24px 28px' }}
                  dangerouslySetInnerHTML={{
                    __html:
                      focusedReaderHtml ||
                      '<p style="color:var(--tabula-text-muted)">Extracting page content...</p>',
                  }}
                />
              ) : (
                <iframe
                  className="tabula-iframe"
                  src={
                    proxyOrigin
                      ? `${proxyOrigin}/proxy?url=${encodeURIComponent(focusedLinkNode.url)}&nodeId=${encodeURIComponent(focusedLinkNode.id)}`
                      : ''
                  }
                  title={focusedLinkNode.tabula?.title || focusedLinkNode.url}
                  sandbox="allow-scripts allow-same-origin allow-forms allow-popups"
                  referrerPolicy="no-referrer"
                />
              )}
            </div>
          </div>
        )}

        {/* Spotlight OmniBar (Ctrl/⌘+T or Ctrl/⌘+L) */}
        {omniBar && (
          <div className="tabula-omnibar-backdrop" onClick={() => setOmniBar(null)}>
            <form
              className="tabula-omnibar"
              onClick={(e) => e.stopPropagation()}
              onSubmit={handleOmniSubmit}
            >
              <div className="tabula-omnibar-input-row">
                <Search size={16} color="#60a5fa" />
                <input
                  className="tabula-omnibar-input"
                  value={omniValue}
                  onChange={(e) => setOmniValue(e.target.value)}
                  placeholder={
                    omniBar.mode === 'replace'
                      ? `Replace URL or search with ${settings.searchEngine === 'google' ? 'Google' : 'Bing (Edge)'}...`
                      : `Enter URL (e.g. wikipedia.org) or search with ${settings.searchEngine === 'google' ? 'Google' : 'Bing (Edge)'}...`
                  }
                  autoFocus
                />
                <span className="tabula-badge">
                  {settings.searchEngine === 'google' ? 'Google' : 'Bing (Edge)'}
                </span>
              </div>

              {omniBar.mode === 'new' && filteredBookmarks.length > 0 && (
                <div className="tabula-omnibar-list">
                  {filteredBookmarks.map((bm) => (
                    <button
                      key={bm.id}
                      type="button"
                      className="tabula-omnibar-item"
                      onClick={() => {
                        spawnWebpageCard(bm.url, bm.title);
                        setOmniBar(null);
                      }}
                    >
                      <span style={{ display: 'inline-flex', alignItems: 'center', gap: 8 }}>
                        <Bookmark size={12} color="#60a5fa" />
                        {bm.title}
                      </span>
                      <span
                        style={{
                          fontSize: 11,
                          color: 'var(--tabula-text-muted)',
                          maxWidth: 220,
                          overflow: 'hidden',
                          textOverflow: 'ellipsis',
                          whiteSpace: 'nowrap',
                        }}
                      >
                        {bm.url}
                      </span>
                    </button>
                  ))}
                </div>
              )}
            </form>
          </div>
        )}

        {/* Settings Modal (Search Engine + Custom Local Proxy) */}
        {showSettings && (
          <div className="tabula-modal-backdrop" onClick={() => setShowSettings(false)}>
            <form
              className="tabula-modal"
              onClick={(e) => e.stopPropagation()}
              onSubmit={(e) => void handleSaveSettings(e)}
            >
              <strong style={{ fontSize: 14 }}>Tabula Settings</strong>

              <label style={{ display: 'flex', flexDirection: 'column', gap: 4, fontSize: 12 }}>
                <span style={{ color: 'var(--tabula-text-muted)' }}>Default Search Engine</span>
                <select
                  className="tabula-select"
                  value={settingsEngineDraft}
                  onChange={(e) => setSettingsEngineDraft(e.target.value as SearchEngineId)}
                >
                  <option value="google">Google (requires proxy in restricted networks)</option>
                  <option value="bing">Bing / Edge (direct connection friendly)</option>
                </select>
              </label>

              <label style={{ display: 'flex', flexDirection: 'column', gap: 4, fontSize: 12 }}>
                <span style={{ color: 'var(--tabula-text-muted)' }}>
                  Local Upstream Proxy (leave empty for direct connection)
                </span>
                <input
                  className="tabula-input"
                  value={settingsProxyDraft}
                  onChange={(e) => setSettingsProxyDraft(e.target.value)}
                  placeholder="http://127.0.0.1:7890"
                />
              </label>

              <div style={{ display: 'flex', justifyContent: 'flex-end', gap: 8, marginTop: 4 }}>
                <button
                  type="button"
                  className="tabula-btn"
                  onClick={() => setShowSettings(false)}
                >
                  Cancel
                </button>
                <button type="submit" className="tabula-btn tabula-btn-primary">
                  Save & Apply Live
                </button>
              </div>
            </form>
          </div>
        )}

        {error && (
          <div className="tabula-toast">
            MCP App bridge error: {error.message}
          </div>
        )}

        {toast && <div className="tabula-toast">{toast}</div>}

        {modalKind && (
          <div className="tabula-modal-backdrop" onClick={() => setModalKind(null)}>
            <form
              className="tabula-modal"
              onClick={(e) => e.stopPropagation()}
              onSubmit={handleModalSubmit}
            >
              <strong style={{ fontSize: 14 }}>
                {modalKind === 'note' ? 'Add Markdown Note' : 'Add Code Reference'}
              </strong>

              {modalKind === 'note' ? (
                <textarea
                  className="tabula-input"
                  style={{ height: 110, padding: 8, resize: 'vertical' }}
                  placeholder="Write Markdown notes..."
                  value={modalInputA}
                  onChange={(e) => setModalInputA(e.target.value)}
                  autoFocus
                />
              ) : (
                <input
                  className="tabula-input"
                  placeholder="e:/soyo-github/tabula/server/proxy.ts"
                  value={modalInputA}
                  onChange={(e) => setModalInputA(e.target.value)}
                  autoFocus
                />
              )}

              <input
                className="tabula-input"
                placeholder={
                  modalKind === 'coderef'
                    ? 'Optional line anchor, e.g. #L10-L45'
                    : 'Optional title'
                }
                value={modalInputB}
                onChange={(e) => setModalInputB(e.target.value)}
              />

              <div style={{ display: 'flex', justifyContent: 'flex-end', gap: 8 }}>
                <button
                  type="button"
                  className="tabula-btn"
                  onClick={() => setModalKind(null)}
                >
                  Cancel
                </button>
                <button type="submit" className="tabula-btn tabula-btn-primary">
                  Add
                </button>
              </div>
            </form>
          </div>
        )}
      </div>
    </div>
  );
};
