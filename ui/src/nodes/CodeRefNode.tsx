import React from 'react';
import { Handle, NodeResizer, Position, type NodeProps } from '@xyflow/react';
import { Code2, ExternalLink, Trash2 } from 'lucide-react';
import type { FileCanvasNode } from '../../../shared/canvas-types.js';
import type { TabulaFlowNode } from '../canvas-adapter.js';

export const CodeRefNode: React.FC<NodeProps<TabulaFlowNode>> = ({
  id,
  data,
  selected,
}) => {
  const node = data.canvasNode as FileCanvasNode;
  const { callbacks } = data;
  const title = node.tabula?.title || node.file;

  return (
    <div
      className={`tabula-node-card ${selected ? 'selected' : ''}`}
      style={{ borderTop: '3px solid #10b981' }}
    >
      <NodeResizer
        minWidth={280}
        minHeight={160}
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
        <Code2 size={14} color="#34d399" />
        <span className="tabula-node-title" title={`${node.file}${node.subpath || ''}`}>
          {title}
          {node.subpath ? ` ${node.subpath}` : ''}
        </span>
        <button
          type="button"
          className="tabula-icon-btn"
          title="Open file in host IDE (or copy path)"
          onClick={() => callbacks.onOpenLocalFile(node.file, node.subpath)}
        >
          <ExternalLink size={13} />
        </button>
        <button
          type="button"
          className="tabula-icon-btn"
          title="Delete code reference"
          onClick={() => callbacks.onDeleteNode(id)}
        >
          <Trash2 size={13} />
        </button>
      </div>

      <div className="tabula-url-bar">
        <span
          style={{
            fontSize: 11,
            color: 'var(--tabula-text-muted)',
            overflow: 'hidden',
            textOverflow: 'ellipsis',
            whiteSpace: 'nowrap',
          }}
        >
          {node.file}
          {node.subpath || ''}
        </span>
      </div>

      <div className="tabula-node-body nodrag nowheel">
        <pre className="tabula-code-pre">
          <code>{node.tabula?.snippet || '// Click the open button to view this file in the IDE.'}</code>
        </pre>
      </div>
    </div>
  );
};
