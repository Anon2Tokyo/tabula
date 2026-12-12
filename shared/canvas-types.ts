/**
 * Shared JSON Canvas 1.0 compatible types for Tabula.
 * Spec: https://jsoncanvas.org/spec/1.0/
 */

export type CanvasSide = 'top' | 'right' | 'bottom' | 'left';
export type CanvasEnd = 'none' | 'arrow';
export type CanvasColor = '1' | '2' | '3' | '4' | '5' | '6' | string;

export type WebPageViewMode = 'live' | 'reader';

export interface TabulaNodeMeta {
  title?: string;
  mode?: WebPageViewMode;
  frozen?: boolean;
  summary?: string;
  markdown?: string;
  fetchedAt?: string;
  favicon?: string;
  // Code reference extras
  snippet?: string;
  language?: string;
  startLine?: number;
  endLine?: number;
}

export interface CanvasNodeBase {
  id: string;
  type: 'text' | 'file' | 'link' | 'group';
  x: number;
  y: number;
  width: number;
  height: number;
  color?: CanvasColor;
  tabula?: TabulaNodeMeta;
}

export interface TextCanvasNode extends CanvasNodeBase {
  type: 'text';
  text: string;
}

export interface LinkCanvasNode extends CanvasNodeBase {
  type: 'link';
  url: string;
}

export interface FileCanvasNode extends CanvasNodeBase {
  type: 'file';
  file: string;
  subpath?: string;
}

export interface GroupCanvasNode extends CanvasNodeBase {
  type: 'group';
  label?: string;
}

export type TabulaCanvasNode =
  | TextCanvasNode
  | LinkCanvasNode
  | FileCanvasNode
  | GroupCanvasNode;

export interface TabulaCanvasEdge {
  id: string;
  fromNode: string;
  fromSide?: CanvasSide;
  fromEnd?: CanvasEnd;
  toNode: string;
  toSide?: CanvasSide;
  toEnd?: CanvasEnd;
  color?: CanvasColor;
  label?: string;
}

export interface TabulaBookmark {
  id: string;
  url: string;
  title: string;
  createdAt: string;
}

export interface TabulaDocumentMeta {
  workspace: string;
  version: number;
  updatedAt: string;
  bookmarks?: TabulaBookmark[];
}

export interface TabulaCanvasDocument {
  nodes: TabulaCanvasNode[];
  edges: TabulaCanvasEdge[];
  tabula?: TabulaDocumentMeta;
}

export type SearchEngineId = 'google' | 'bing';

export interface TabulaSettings {
  searchEngine: SearchEngineId;
  upstreamProxy: string; // e.g. "http://127.0.0.1:7890", or "" / "none" for direct
}

export interface CanvasSnapshotPayload {
  workspace: string;
  dataDir: string;
  filePath: string;
  proxyOrigin: string;
  workspaces: string[];
  settings: TabulaSettings;
  document: TabulaCanvasDocument;
}

export interface ExtractedPage {
  url: string;
  finalUrl: string;
  title: string;
  byline?: string;
  excerpt: string;
  markdown: string;
  fetchedAt: string;
}

export interface AgentContextNode {
  id: string;
  kind: 'webpage' | 'note' | 'code' | 'group';
  title: string;
  position: { x: number; y: number };
  url?: string;
  file?: string;
  subpath?: string;
  content?: string;
  summary?: string;
}

export interface AgentContextPayload {
  workspace: string;
  totalNodes: number;
  includedNodes: number;
  nodes: AgentContextNode[];
  edges: Array<{
    from: string;
    to: string;
    label?: string;
  }>;
}
