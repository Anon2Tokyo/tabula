import crypto from 'node:crypto';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import type {
  AgentContextNode,
  AgentContextPayload,
  CanvasColor,
  FileCanvasNode,
  LinkCanvasNode,
  TabulaCanvasDocument,
  TabulaCanvasEdge,
  TabulaCanvasNode,
  TabulaSettings,
  TextCanvasNode,
} from '../shared/canvas-types.js';
import { autoLayoutCanvas, type LayoutDirection } from './layout.js';

export type ChangeListener = (workspace: string, doc: TabulaCanvasDocument) => void;

const DEFAULT_WEBPAGE_WIDTH = 520;
const DEFAULT_WEBPAGE_HEIGHT = 400;
const DEFAULT_NOTE_WIDTH = 340;
const DEFAULT_NOTE_HEIGHT = 240;
const DEFAULT_CODE_WIDTH = 440;
const DEFAULT_CODE_HEIGHT = 280;

export function resolveDataDir(explicitDir?: string): string {
  const fromArg = explicitDir?.trim();
  if (fromArg) {
    return path.resolve(fromArg);
  }

  const fromEnv = process.env.TABULA_DATA_DIR?.trim();
  if (fromEnv) {
    return path.resolve(fromEnv);
  }

  const cwd = process.cwd();
  const home = os.homedir();
  const parsedCwd = path.parse(cwd);
  const isRootOrHome =
    cwd === parsedCwd.root ||
    path.resolve(cwd) === path.resolve(home) ||
    cwd.toLowerCase().includes(`${path.sep}system32`);

  if (!isRootOrHome && fs.existsSync(cwd)) {
    return path.join(cwd, '.tabula');
  }

  return path.join(home, '.tabula', 'workspaces');
}

export function sanitizeWorkspaceName(name?: string): string {
  const raw = (name ?? 'default').trim();
  if (!raw) return 'default';
  const cleaned = raw.replace(/[^a-zA-Z0-9._-]+/g, '-').replace(/^\.+|\.+$/g, '');
  if (!cleaned || cleaned === '.' || cleaned === '..') {
    return 'default';
  }
  return cleaned.slice(0, 64);
}

function makeId(prefix: string): string {
  return `${prefix}-${crypto.randomBytes(4).toString('hex')}`;
}

export class CanvasStore {
  public readonly dataDir: string;
  private activeWorkspace = 'default';
  private cache = new Map<string, TabulaCanvasDocument>();
  private listeners = new Set<ChangeListener>();

  constructor(explicitDataDir?: string) {
    this.dataDir = resolveDataDir(explicitDataDir);
    fs.mkdirSync(this.dataDir, { recursive: true });
  }

  public onChange(listener: ChangeListener): () => void {
    this.listeners.add(listener);
    return () => this.listeners.delete(listener);
  }

  private emitChange(workspace: string, doc: TabulaCanvasDocument): void {
    for (const listener of this.listeners) {
      try {
        listener(workspace, doc);
      } catch {
        // Never allow listener errors to break storage operations.
      }
    }
  }

  public getActiveWorkspace(): string {
    return this.activeWorkspace;
  }

  public setActiveWorkspace(workspace?: string): string {
    const clean = sanitizeWorkspaceName(workspace ?? this.activeWorkspace);
    this.activeWorkspace = clean;
    this.load(clean);
    return clean;
  }

  public getFilePath(workspace?: string): string {
    const clean = sanitizeWorkspaceName(workspace ?? this.activeWorkspace);
    return path.join(this.dataDir, `${clean}.canvas`);
  }

  public getSettingsPath(): string {
    return path.join(this.dataDir, 'tabula-settings.json');
  }

  public getSettings(): TabulaSettings {
    const defaultProxy =
      process.env.TABULA_UPSTREAM_PROXY ??
      process.env.HTTPS_PROXY ??
      process.env.HTTP_PROXY ??
      (process.platform === 'win32' ? 'http://127.0.0.1:7890' : '');

    const defaults: TabulaSettings = {
      searchEngine: 'google',
      upstreamProxy: defaultProxy === 'none' ? '' : defaultProxy,
    };

    const filePath = this.getSettingsPath();
    if (!fs.existsSync(filePath)) {
      return defaults;
    }

    try {
      const raw = JSON.parse(fs.readFileSync(filePath, 'utf8')) as Partial<TabulaSettings>;
      return {
        searchEngine: raw.searchEngine === 'bing' ? 'bing' : 'google',
        upstreamProxy:
          typeof raw.upstreamProxy === 'string' ? raw.upstreamProxy.trim() : defaults.upstreamProxy,
      };
    } catch {
      return defaults;
    }
  }

  public saveSettings(patch: Partial<TabulaSettings>): TabulaSettings {
    const merged: TabulaSettings = {
      ...this.getSettings(),
      ...(patch.searchEngine ? { searchEngine: patch.searchEngine } : {}),
      ...(patch.upstreamProxy !== undefined
        ? { upstreamProxy: patch.upstreamProxy.trim() }
        : {}),
    };
    fs.mkdirSync(this.dataDir, { recursive: true });
    const filePath = this.getSettingsPath();
    fs.writeFileSync(filePath, JSON.stringify(merged, null, 2), 'utf8');
    return merged;
  }

  public listWorkspaces(): string[] {
    fs.mkdirSync(this.dataDir, { recursive: true });
    const entries = fs.readdirSync(this.dataDir, { withFileTypes: true });
    const names = entries
      .filter((entry) => entry.isFile() && entry.name.endsWith('.canvas'))
      .map((entry) => entry.name.slice(0, -'.canvas'.length))
      .sort((a, b) => a.localeCompare(b));

    if (!names.includes(this.activeWorkspace)) {
      names.unshift(this.activeWorkspace);
    }
    return names;
  }

  public load(workspace?: string): TabulaCanvasDocument {
    const clean = sanitizeWorkspaceName(workspace ?? this.activeWorkspace);
    const cached = this.cache.get(clean);
    if (cached) {
      return cached;
    }

    const filePath = this.getFilePath(clean);
    let doc: TabulaCanvasDocument;

    if (fs.existsSync(filePath)) {
      try {
        const raw = fs.readFileSync(filePath, 'utf8');
        const parsed = JSON.parse(raw) as Partial<TabulaCanvasDocument>;
        doc = {
          nodes: Array.isArray(parsed.nodes) ? parsed.nodes : [],
          edges: Array.isArray(parsed.edges) ? parsed.edges : [],
          tabula: {
            workspace: clean,
            version: parsed.tabula?.version ?? 1,
            updatedAt: parsed.tabula?.updatedAt ?? new Date().toISOString(),
            bookmarks: Array.isArray(parsed.tabula?.bookmarks) ? parsed.tabula.bookmarks : [],
          },
        };
      } catch {
        doc = this.createEmptyDocument(clean);
      }
    } else {
      doc = this.createEmptyDocument(clean);
      this.persist(clean, doc, false);
    }

    this.cache.set(clean, doc);
    return doc;
  }

  private createEmptyDocument(workspace: string): TabulaCanvasDocument {
    return {
      nodes: [],
      edges: [],
      tabula: {
        workspace,
        version: 1,
        updatedAt: new Date().toISOString(),
      },
    };
  }

  public save(
    workspace: string | undefined,
    next: Pick<TabulaCanvasDocument, 'nodes' | 'edges'> & {
      bookmarks?: NonNullable<TabulaCanvasDocument['tabula']>['bookmarks'];
    },
  ): TabulaCanvasDocument {
    const clean = sanitizeWorkspaceName(workspace ?? this.activeWorkspace);
    const prev = this.load(clean);
    const updated: TabulaCanvasDocument = {
      nodes: Array.isArray(next.nodes) ? next.nodes : [],
      edges: Array.isArray(next.edges) ? next.edges : [],
      tabula: {
        workspace: clean,
        version: (prev.tabula?.version ?? 0) + 1,
        updatedAt: new Date().toISOString(),
        bookmarks: next.bookmarks ?? prev.tabula?.bookmarks ?? [],
      },
    };
    this.persist(clean, updated, true);
    return updated;
  }

  private persist(
    workspace: string,
    doc: TabulaCanvasDocument,
    notify: boolean,
  ): void {
    fs.mkdirSync(this.dataDir, { recursive: true });
    const filePath = this.getFilePath(workspace);
    const tmpPath = `${filePath}.tmp`;
    fs.writeFileSync(tmpPath, JSON.stringify(doc, null, 2), 'utf8');
    fs.renameSync(tmpPath, filePath);
    this.cache.set(workspace, doc);
    if (notify) {
      this.emitChange(workspace, doc);
    }
  }

  private computeNextPosition(
    doc: TabulaCanvasDocument,
    width: number,
    height: number,
    parentNodeId?: string,
    side: 'left' | 'right' = 'right',
  ): { x: number; y: number } {
    if (parentNodeId) {
      const parent = doc.nodes.find((n) => n.id === parentNodeId);
      if (parent) {
        const siblingCount = doc.edges.filter(
          (e) => e.fromNode === parentNodeId && (e.fromSide ?? 'right') === side,
        ).length;
        const x =
          side === 'left'
            ? Math.round(parent.x - width - 110)
            : Math.round(parent.x + parent.width + 110);
        return {
          x,
          y: Math.round(parent.y + siblingCount * (height + 48)),
        };
      }
    }

    if (doc.nodes.length === 0) {
      return { x: 80, y: 80 };
    }

    const col = doc.nodes.length % 3;
    const row = Math.floor(doc.nodes.length / 3);
    return {
      x: 80 + col * (Math.max(width, 460) + 80),
      y: 80 + row * (Math.max(height, 360) + 80),
    };
  }

  public addWebpage(params: {
    workspace?: string;
    url: string;
    title?: string;
    x?: number;
    y?: number;
    width?: number;
    height?: number;
    parentNodeId?: string;
    side?: 'left' | 'right';
    edgeLabel?: string;
    mode?: 'live' | 'reader';
    summary?: string;
    markdown?: string;
  }): { doc: TabulaCanvasDocument; node: LinkCanvasNode; edge?: TabulaCanvasEdge } {
    const clean = sanitizeWorkspaceName(params.workspace ?? this.activeWorkspace);
    const doc = this.load(clean);
    const width = params.width ?? DEFAULT_WEBPAGE_WIDTH;
    const height = params.height ?? DEFAULT_WEBPAGE_HEIGHT;
    const side = params.side ?? 'right';
    const pos =
      params.x !== undefined && params.y !== undefined
        ? { x: Math.round(params.x), y: Math.round(params.y) }
        : this.computeNextPosition(doc, width, height, params.parentNodeId, side);

    const parsedHost = (() => {
      try {
        return new URL(params.url).hostname;
      } catch {
        return params.url;
      }
    })();

    const node: LinkCanvasNode = {
      id: makeId('web'),
      type: 'link',
      url: params.url,
      x: pos.x,
      y: pos.y,
      width,
      height,
      tabula: {
        title: params.title?.trim() || parsedHost,
        mode: params.mode ?? 'live',
        frozen: false,
        summary: params.summary,
        markdown: params.markdown,
        fetchedAt: params.markdown ? new Date().toISOString() : undefined,
      },
    };

    const nextNodes: TabulaCanvasNode[] = [...doc.nodes, node];
    const nextEdges: TabulaCanvasEdge[] = [...doc.edges];
    let createdEdge: TabulaCanvasEdge | undefined;

    if (params.parentNodeId && doc.nodes.some((n) => n.id === params.parentNodeId)) {
      createdEdge = {
        id: makeId('edge'),
        fromNode: params.parentNodeId,
        fromSide: side,
        toNode: node.id,
        toSide: side === 'left' ? 'right' : 'left',
        toEnd: 'arrow',
        label: params.edgeLabel?.trim() || undefined,
      };
      nextEdges.push(createdEdge);
    }

    const updated = this.save(clean, { nodes: nextNodes, edges: nextEdges });
    return { doc: updated, node, edge: createdEdge };
  }

  public addNote(params: {
    workspace?: string;
    content: string;
    title?: string;
    x?: number;
    y?: number;
    width?: number;
    height?: number;
    color?: CanvasColor;
    parentNodeId?: string;
    edgeLabel?: string;
  }): { doc: TabulaCanvasDocument; node: TextCanvasNode; edge?: TabulaCanvasEdge } {
    const clean = sanitizeWorkspaceName(params.workspace ?? this.activeWorkspace);
    const doc = this.load(clean);
    const width = params.width ?? DEFAULT_NOTE_WIDTH;
    const height = params.height ?? DEFAULT_NOTE_HEIGHT;
    const pos =
      params.x !== undefined && params.y !== undefined
        ? { x: Math.round(params.x), y: Math.round(params.y) }
        : this.computeNextPosition(doc, width, height, params.parentNodeId);

    const node: TextCanvasNode = {
      id: makeId('note'),
      type: 'text',
      text: params.content,
      x: pos.x,
      y: pos.y,
      width,
      height,
      color: params.color,
      tabula: params.title ? { title: params.title } : undefined,
    };

    const nextNodes: TabulaCanvasNode[] = [...doc.nodes, node];
    const nextEdges: TabulaCanvasEdge[] = [...doc.edges];
    let createdEdge: TabulaCanvasEdge | undefined;

    if (params.parentNodeId && doc.nodes.some((n) => n.id === params.parentNodeId)) {
      createdEdge = {
        id: makeId('edge'),
        fromNode: params.parentNodeId,
        fromSide: 'right',
        toNode: node.id,
        toSide: 'left',
        toEnd: 'arrow',
        label: params.edgeLabel?.trim() || undefined,
      };
      nextEdges.push(createdEdge);
    }

    const updated = this.save(clean, { nodes: nextNodes, edges: nextEdges });
    return { doc: updated, node, edge: createdEdge };
  }

  public addCodeRef(params: {
    workspace?: string;
    file: string;
    title?: string;
    subpath?: string;
    snippet?: string;
    language?: string;
    startLine?: number;
    endLine?: number;
    x?: number;
    y?: number;
    parentNodeId?: string;
    edgeLabel?: string;
  }): { doc: TabulaCanvasDocument; node: FileCanvasNode; edge?: TabulaCanvasEdge } {
    const clean = sanitizeWorkspaceName(params.workspace ?? this.activeWorkspace);
    const doc = this.load(clean);
    const width = DEFAULT_CODE_WIDTH;
    const height = DEFAULT_CODE_HEIGHT;
    const pos =
      params.x !== undefined && params.y !== undefined
        ? { x: Math.round(params.x), y: Math.round(params.y) }
        : this.computeNextPosition(doc, width, height, params.parentNodeId);

    const node: FileCanvasNode = {
      id: makeId('code'),
      type: 'file',
      file: params.file,
      subpath: params.subpath,
      x: pos.x,
      y: pos.y,
      width,
      height,
      tabula: {
        title: params.title?.trim() || path.basename(params.file),
        snippet: params.snippet,
        language: params.language,
        startLine: params.startLine,
        endLine: params.endLine,
      },
    };

    const nextNodes: TabulaCanvasNode[] = [...doc.nodes, node];
    const nextEdges: TabulaCanvasEdge[] = [...doc.edges];
    let createdEdge: TabulaCanvasEdge | undefined;

    if (params.parentNodeId && doc.nodes.some((n) => n.id === params.parentNodeId)) {
      createdEdge = {
        id: makeId('edge'),
        fromNode: params.parentNodeId,
        fromSide: 'right',
        toNode: node.id,
        toSide: 'left',
        toEnd: 'arrow',
        label: params.edgeLabel?.trim() || undefined,
      };
      nextEdges.push(createdEdge);
    }

    const updated = this.save(clean, { nodes: nextNodes, edges: nextEdges });
    return { doc: updated, node, edge: createdEdge };
  }

  public connectNodes(params: {
    workspace?: string;
    fromNodeId: string;
    toNodeId: string;
    label?: string;
  }): { doc: TabulaCanvasDocument; edge: TabulaCanvasEdge } {
    const clean = sanitizeWorkspaceName(params.workspace ?? this.activeWorkspace);
    const doc = this.load(clean);

    const hasFrom = doc.nodes.some((n) => n.id === params.fromNodeId);
    const hasTo = doc.nodes.some((n) => n.id === params.toNodeId);
    if (!hasFrom || !hasTo) {
      throw new Error(
        `Cannot connect nodes: missing ${!hasFrom ? params.fromNodeId : params.toNodeId} in workspace "${clean}".`,
      );
    }

    const existing = doc.edges.find(
      (e) => e.fromNode === params.fromNodeId && e.toNode === params.toNodeId,
    );
    if (existing) {
      const updatedEdges = doc.edges.map((e) =>
        e.id === existing.id ? { ...e, label: params.label ?? e.label } : e,
      );
      const updated = this.save(clean, { nodes: doc.nodes, edges: updatedEdges });
      return { doc: updated, edge: updatedEdges.find((e) => e.id === existing.id)! };
    }

    const edge: TabulaCanvasEdge = {
      id: makeId('edge'),
      fromNode: params.fromNodeId,
      fromSide: 'right',
      toNode: params.toNodeId,
      toSide: 'left',
      toEnd: 'arrow',
      label: params.label?.trim() || undefined,
    };

    const updated = this.save(clean, {
      nodes: doc.nodes,
      edges: [...doc.edges, edge],
    });
    return { doc: updated, edge };
  }

  public updateNodeMeta(
    workspace: string | undefined,
    nodeId: string,
    patch: Partial<NonNullable<TabulaCanvasNode['tabula']>>,
  ): TabulaCanvasDocument {
    const clean = sanitizeWorkspaceName(workspace ?? this.activeWorkspace);
    const doc = this.load(clean);
    const nextNodes = doc.nodes.map((node) =>
      node.id === nodeId
        ? { ...node, tabula: { ...node.tabula, ...patch } }
        : node,
    );
    return this.save(clean, { nodes: nextNodes, edges: doc.edges });
  }

  public autoLayout(
    workspace?: string,
    direction: LayoutDirection = 'LR',
  ): TabulaCanvasDocument {
    const clean = sanitizeWorkspaceName(workspace ?? this.activeWorkspace);
    const doc = this.load(clean);
    const laidOut = autoLayoutCanvas(doc, direction);
    return this.save(clean, { nodes: laidOut.nodes, edges: laidOut.edges });
  }

  public buildAgentContext(params: {
    workspace?: string;
    selectedNodeIds?: string[];
    includeContent?: boolean;
    maxCharsPerNode?: number;
  }): AgentContextPayload {
    const clean = sanitizeWorkspaceName(params.workspace ?? this.activeWorkspace);
    const doc = this.load(clean);
    const includeContent = params.includeContent ?? true;
    const maxChars = params.maxCharsPerNode ?? 3500;
    const filterSet =
      params.selectedNodeIds && params.selectedNodeIds.length > 0
        ? new Set(params.selectedNodeIds)
        : null;

    const pickedNodes = filterSet
      ? doc.nodes.filter((n) => filterSet.has(n.id))
      : doc.nodes;
    const pickedIds = new Set(pickedNodes.map((n) => n.id));

    const nodes: AgentContextNode[] = pickedNodes.map((node) => {
      if (node.type === 'link') {
        const content = includeContent
          ? (node.tabula?.markdown || node.tabula?.summary || '').slice(0, maxChars)
          : undefined;
        return {
          id: node.id,
          kind: 'webpage',
          title: node.tabula?.title || node.url,
          position: { x: node.x, y: node.y },
          url: node.url,
          summary: node.tabula?.summary,
          content: content || undefined,
        };
      }
      if (node.type === 'text') {
        return {
          id: node.id,
          kind: 'note',
          title: node.tabula?.title || 'Note',
          position: { x: node.x, y: node.y },
          content: node.text.slice(0, maxChars),
        };
      }
      if (node.type === 'file') {
        return {
          id: node.id,
          kind: 'code',
          title: node.tabula?.title || path.basename(node.file),
          position: { x: node.x, y: node.y },
          file: node.file,
          subpath: node.subpath,
          content: node.tabula?.snippet?.slice(0, maxChars),
        };
      }
      return {
        id: node.id,
        kind: 'group',
        title: node.label || 'Group',
        position: { x: node.x, y: node.y },
      };
    });

    const edges = doc.edges
      .filter((e) => pickedIds.has(e.fromNode) && pickedIds.has(e.toNode))
      .map((e) => ({
        from: e.fromNode,
        to: e.toNode,
        label: e.label,
      }));

    return {
      workspace: clean,
      totalNodes: doc.nodes.length,
      includedNodes: nodes.length,
      nodes,
      edges,
    };
  }
}
