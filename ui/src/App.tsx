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
  Code2,
  Globe,
  LayoutGrid,
  MessageSquarePlus,
  Send,
  Sparkles,
  StickyNote,
} from 'lucide-react';
import { z } from 'zod';
import type {
  CanvasSnapshotPayload,
  ExtractedPage,
  TabulaCanvasDocument,
  TabulaCanvasNode,
} from '../../shared/canvas-types.js';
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

type AddModalKind = 'webpage' | 'note' | 'coderef' | null;

function toFileUri(filePath: string): string {
  if (filePath.startsWith('file://')) return filePath;
  const normalized = filePath.replace(/\\/g, '/');
  return normalized.startsWith('/') ? `file://${normalized}` : `file:///${normalized}`;
}

export const App: React.FC = () => {
  const [workspace, setWorkspace] = useState('default');
  const [workspaces, setWorkspaces] = useState<string[]>(['default']);
  const [proxyOrigin, setProxyOrigin] = useState('');
  const [saveStatus, setSaveStatus] = useState<'idle' | 'saving' | 'saved'>('idle');
  const [toast, setToast] = useState<string | null>(null);
  const [modalKind, setModalKind] = useState<AddModalKind>(null);
  const [modalInputA, setModalInputA] = useState('');
  const [modalInputB, setModalInputB] = useState('');
  const [layoutDir, setLayoutDir] = useState<'LR' | 'TB'>('LR');

  const [nodes, setNodes, onNodesChange] = useNodesState<TabulaFlowNode>([]);
  const [edges, setEdges, onEdgesChange] = useEdgesState<Edge>([]);

  const { fitView } = useReactFlow();
  const lastVersionRef = useRef(0);
  const saveTimerRef = useRef<number | null>(null);
  const nodesRef = useRef(nodes);
  const edgesRef = useRef(edges);
  const workspaceRef = useRef(workspace);
  const proxyOriginRef = useRef(proxyOrigin);

  nodesRef.current = nodes;
  edgesRef.current = edges;
  workspaceRef.current = workspace;
  proxyOriginRef.current = proxyOrigin;

  const showToast = useCallback((msg: string) => {
    setToast(msg);
    window.setTimeout(() => {
      setToast((curr) => (curr === msg ? null : curr));
    }, 2800);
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
    (nextNodes?: TabulaFlowNode[], nextEdges?: Edge[]) => {
      if (!app) return;
      if (saveTimerRef.current !== null) {
        window.clearTimeout(saveTimerRef.current);
      }
      setSaveStatus('saving');
      saveTimerRef.current = window.setTimeout(async () => {
        const currentNodes = nextNodes ?? nodesRef.current;
        const currentEdges = nextEdges ?? edgesRef.current;
        const doc = flowToDocument(currentNodes, currentEdges);
        const selectedNodeIds = currentNodes.filter((n) => n.selected).map((n) => n.id);
        try {
          const res = await app.callServerTool({
            name: 'app_save_canvas',
            arguments: {
              workspace_name: workspaceRef.current,
              nodes: doc.nodes,
              edges: doc.edges,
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
      }, 320);
    },
    [app],
  );

  const callbacks = useMemo<TabulaNodeCallbacks>(
    () => ({
      proxyOrigin,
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
            // Non-Antigravity MCP App host returns -32601; fall back gracefully.
          }
        }
        try {
          await navigator.clipboard.writeText(`${file}${subpath || ''}`);
          showToast(`Copied path: ${file}${subpath || ''}`);
        } catch {
          showToast(`${file}${subpath || ''}`);
        }
      },
    }),
    [app, hostCaps?.openLinks, proxyOrigin, scheduleSave, setEdges, setNodes, showToast],
  );

  const applyDocument = useCallback(
    (doc: TabulaCanvasDocument, nextProxyOrigin?: string) => {
      const originToUse = nextProxyOrigin ?? proxyOriginRef.current;
      const version = doc.tabula?.version ?? 1;
      lastVersionRef.current = Math.max(lastVersionRef.current, version);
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
    setWorkspace(snapshot.workspace);
    setWorkspaces(snapshot.workspaces);
    setProxyOrigin(snapshot.proxyOrigin);
    applyDocument(snapshot.document, snapshot.proxyOrigin);
    window.setTimeout(() => void fitView({ padding: 0.16, duration: 220 }), 60);
  };

  // Update callbacks proxyOrigin inside existing nodes if proxyOrigin resolves later
  useEffect(() => {
    setNodes((prev) =>
      prev.map((n) => ({
        ...n,
        data: { ...n.data, callbacks },
      })),
    );
  }, [callbacks, setNodes]);

  // Initial load fallback if connected without tool result yet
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

  // Subscribe to local proxy SSE for instant Agent-driven canvas updates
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

    return () => {
      source.close();
    };
  }, [proxyOrigin, workspace, applyDocument]);

  // Listen to postMessage from proxied iframes (Ctrl+Click / target=_blank spawns child node)
  useEffect(() => {
    const onMessage = (event: MessageEvent) => {
      const msg = event.data as
        | { type?: string; sourceNodeId?: string; url?: string; title?: string }
        | undefined;
      if (!msg || typeof msg !== 'object') return;

      if (msg.type === 'TABULA_OPEN_CHILD_NODE' && msg.url && app) {
        void (async () => {
          try {
            const res = await app.callServerTool({
              name: 'app_open_child_webpage',
              arguments: {
                url: msg.url,
                title: msg.title,
                source_node_id: msg.sourceNodeId,
                workspace_name: workspaceRef.current,
              },
            });
            const sc = res.structuredContent as { document?: TabulaCanvasDocument } | undefined;
            if (sc?.document) {
              applyDocument(sc.document);
              showToast(`Spawned linked card: ${msg.title || msg.url}`);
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
  }, [app, applyDocument, setNodes, showToast]);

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

    if (modalKind === 'webpage' && modalInputA.trim()) {
      const raw = modalInputA.trim();
      const url = /^https?:\/\//i.test(raw) ? raw : `https://${raw}`;
      created = {
        id: `web-${Date.now().toString(36)}`,
        type: 'link',
        url,
        x: 100 + offset,
        y: 80 + offset,
        width: 520,
        height: 400,
        tabula: {
          title: modalInputB.trim() || url,
          mode: 'live',
          frozen: false,
        },
      };
    } else if (modalKind === 'note' && modalInputA.trim()) {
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
        type: created.type === 'link' ? 'webpage' : created.type === 'file' ? 'coderef' : 'note',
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

  return (
    <div className="tabula-shell">
      <div className="tabula-toolbar">
        <div className="tabula-toolbar-group">
          <span className="tabula-brand">
            <Sparkles size={15} color="#60a5fa" />
            Tabula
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
            className="tabula-btn"
            onClick={() => setModalKind('webpage')}
          >
            <Globe size={13} />
            + Web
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
            onClick={() => void handleAutoLayout()}
            title={`Auto layout (${layoutDir})`}
          >
            <LayoutGrid size={13} />
            Layout ({layoutDir})
          </button>
        </div>

        <div className="tabula-toolbar-group">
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
            {nodes.length} nodes · {saveStatus === 'saving' ? 'Saving...' : 'Synced'}
          </span>
        </div>
      </div>

      <div className="tabula-canvas-wrap">
        <ReactFlow
          nodes={nodes}
          edges={edges}
          nodeTypes={NODE_TYPES}
          onNodesChange={(changes) => {
            onNodesChange(changes);
            const hasPersistentChange = changes.some(
              (c) =>
                (c.type === 'position' && !c.dragging) ||
                c.type === 'dimensions' ||
                c.type === 'remove' ||
                c.type === 'select',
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
          deleteKeyCode={['Backspace', 'Delete']}
        >
          <Background variant={BackgroundVariant.Dots} gap={20} size={1} color="#334155" />
          <Controls />
          <MiniMap pannable zoomable />
        </ReactFlow>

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
                {modalKind === 'webpage'
                  ? 'Add Webpage Card'
                  : modalKind === 'note'
                    ? 'Add Markdown Note'
                    : 'Add Code Reference'}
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
                  placeholder={
                    modalKind === 'webpage'
                      ? 'https://kafka.apache.org/documentation/'
                      : 'e:/soyo-github/tabula/server/proxy.ts'
                  }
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
