import dagre from '@dagrejs/dagre';
import type { TabulaCanvasDocument } from '../shared/canvas-types.js';

export type LayoutDirection = 'LR' | 'TB';

export function autoLayoutCanvas(
  doc: TabulaCanvasDocument,
  direction: LayoutDirection = 'LR',
): TabulaCanvasDocument {
  if (doc.nodes.length === 0) {
    return doc;
  }

  const graph = new dagre.graphlib.Graph();
  graph.setDefaultEdgeLabel(() => ({}));
  graph.setGraph({
    rankdir: direction,
    nodesep: 64,
    ranksep: 100,
    edgesep: 32,
    marginx: 40,
    marginy: 40,
  });

  for (const node of doc.nodes) {
    graph.setNode(node.id, {
      width: Math.max(220, node.width || 420),
      height: Math.max(120, node.height || 300),
    });
  }

  const nodeIds = new Set(doc.nodes.map((n) => n.id));
  for (const edge of doc.edges) {
    if (nodeIds.has(edge.fromNode) && nodeIds.has(edge.toNode)) {
      graph.setEdge(edge.fromNode, edge.toNode);
    }
  }

  dagre.layout(graph);

  const nextNodes = doc.nodes.map((node) => {
    const pos = graph.node(node.id);
    if (!pos) return node;
    const width = Math.max(220, node.width || 420);
    const height = Math.max(120, node.height || 300);
    return {
      ...node,
      x: Math.round(pos.x - width / 2),
      y: Math.round(pos.y - height / 2),
    };
  });

  const nextEdges = doc.edges.map((edge) => ({
    ...edge,
    fromSide: direction === 'LR' ? ('right' as const) : ('bottom' as const),
    toSide: direction === 'LR' ? ('left' as const) : ('top' as const),
  }));

  return {
    ...doc,
    nodes: nextNodes,
    edges: nextEdges,
  };
}
