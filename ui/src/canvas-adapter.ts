import { MarkerType, type Edge, type Node } from '@xyflow/react';
import type {
  SearchEngineId,
  TabulaCanvasDocument,
  TabulaCanvasEdge,
  TabulaCanvasNode,
} from '../../shared/canvas-types.js';

export interface TabulaNodeCallbacks {
  proxyOrigin: string;
  searchEngine: SearchEngineId;
  onUpdateNode: (id: string, updater: (node: TabulaCanvasNode) => TabulaCanvasNode) => void;
  onDeleteNode: (id: string) => void;
  onExtractPage: (id: string, url: string, forceRefresh?: boolean) => Promise<void>;
  onOpenExternal: (url: string) => void;
  onOpenLocalFile: (file: string, subpath?: string) => void;
  onFocusNode: (id: string) => void;
  onHoverNode: (id: string | null) => void;
  onToggleBookmark: (url: string, title: string) => void;
  isBookmarked: (url: string) => boolean;
  onSetInteracting: (interacting: boolean) => void;
}

export interface TabulaFlowNodeData extends Record<string, unknown> {
  canvasNode: TabulaCanvasNode;
  callbacks: TabulaNodeCallbacks;
  hibernated?: boolean;
  extracting?: boolean;
}

export type TabulaFlowNode = Node<TabulaFlowNodeData>;

export function toFlowNodeType(type: TabulaCanvasNode['type']): string {
  switch (type) {
    case 'link':
      return 'webpage';
    case 'file':
      return 'coderef';
    case 'text':
    case 'group':
    default:
      return 'note';
  }
}

export function documentToFlow(
  doc: TabulaCanvasDocument,
  callbacks: TabulaNodeCallbacks,
): { nodes: TabulaFlowNode[]; edges: Edge[] } {
  const nodes: TabulaFlowNode[] = doc.nodes.map((canvasNode) => ({
    id: canvasNode.id,
    type: toFlowNodeType(canvasNode.type),
    position: { x: canvasNode.x, y: canvasNode.y },
    style: { width: canvasNode.width, height: canvasNode.height },
    data: {
      canvasNode,
      callbacks,
    },
  }));

  const edges: Edge[] = doc.edges.map((edge) => {
    const isLeftOut = edge.fromSide === 'left';
    const isRightIn = edge.toSide === 'right';
    return {
      id: edge.id,
      type: 'default',
      source: edge.fromNode,
      target: edge.toNode,
      sourceHandle: isLeftOut ? 'left-source' : 'right-source',
      targetHandle: isRightIn ? 'right-target' : 'left-target',
      label: edge.label,
      animated: false,
      markerEnd: {
        type: MarkerType.ArrowClosed,
        width: 18,
        height: 18,
        color: '#64748b',
      },
      style: { stroke: '#64748b', strokeWidth: 1.8 },
      labelStyle: { fill: '#e2e8f0', fontSize: 11, fontWeight: 500 },
      labelBgStyle: { fill: '#1e293b', fillOpacity: 0.9 },
    };
  });

  return { nodes, edges };
}

export function flowToDocument(
  nodes: TabulaFlowNode[],
  edges: Edge[],
): Pick<TabulaCanvasDocument, 'nodes' | 'edges'> {
  const canvasNodes: TabulaCanvasNode[] = nodes.map((flowNode) => {
    const base = flowNode.data.canvasNode;
    const width =
      typeof flowNode.measured?.width === 'number'
        ? Math.round(flowNode.measured.width)
        : typeof flowNode.style?.width === 'number'
          ? Math.round(flowNode.style.width)
          : base.width;
    const height =
      typeof flowNode.measured?.height === 'number'
        ? Math.round(flowNode.measured.height)
        : typeof flowNode.style?.height === 'number'
          ? Math.round(flowNode.style.height)
          : base.height;

    return {
      ...base,
      x: Math.round(flowNode.position.x),
      y: Math.round(flowNode.position.y),
      width,
      height,
    };
  });

  const canvasEdges: TabulaCanvasEdge[] = edges.map((edge) => ({
    id: edge.id,
    fromNode: edge.source,
    fromSide: edge.sourceHandle === 'left-source' ? 'left' : 'right',
    toNode: edge.target,
    toSide: edge.targetHandle === 'right-target' ? 'right' : 'left',
    toEnd: 'arrow',
    label: typeof edge.label === 'string' && edge.label.trim() ? edge.label.trim() : undefined,
  }));

  return { nodes: canvasNodes, edges: canvasEdges };
}
