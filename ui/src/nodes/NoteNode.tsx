import React, { useMemo, useState } from 'react';
import { Handle, NodeResizer, Position, type NodeProps } from '@xyflow/react';
import { Edit3, Eye, StickyNote, Trash2 } from 'lucide-react';
import { marked } from 'marked';
import type { TextCanvasNode } from '../../../shared/canvas-types.js';
import type { TabulaFlowNode } from '../canvas-adapter.js';

const COLOR_MAP: Record<string, string> = {
  '1': '#ef4444',
  '2': '#f97316',
  '3': '#eab308',
  '4': '#22c55e',
  '5': '#06b6d4',
  '6': '#a855f7',
};

export const NoteNode: React.FC<NodeProps<TabulaFlowNode>> = ({
  id,
  data,
  selected,
}) => {
  const node = data.canvasNode as TextCanvasNode;
  const { callbacks } = data;
  const [editing, setEditing] = useState(false);

  const accent = (node.color && (COLOR_MAP[node.color] || node.color)) || '#eab308';
  const title = node.tabula?.title || 'Note';

  const renderedHtml = useMemo(() => {
    return marked.parse(node.text || '', { async: false }) as string;
  }, [node.text]);

  return (
    <div
      className={`tabula-node-card ${selected ? 'selected' : ''}`}
      style={{ borderTop: `3px solid ${accent}` }}
    >
      <NodeResizer
        minWidth={220}
        minHeight={140}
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
        <StickyNote size={14} color={accent} />
        <span className="tabula-node-title">{title}</span>
        <button
          type="button"
          className={`tabula-icon-btn ${editing ? 'active' : ''}`}
          title={editing ? 'Preview Markdown' : 'Edit Markdown'}
          onClick={() => setEditing((v) => !v)}
        >
          {editing ? <Eye size={13} /> : <Edit3 size={13} />}
        </button>
        <button
          type="button"
          className="tabula-icon-btn"
          title="Delete note"
          onClick={() => callbacks.onDeleteNode(id)}
        >
          <Trash2 size={13} />
        </button>
      </div>

      <div className="tabula-node-body nodrag nowheel">
        {editing ? (
          <textarea
            className="tabula-note-textarea"
            value={node.text}
            autoFocus
            onChange={(e) => {
              const nextText = e.target.value;
              callbacks.onUpdateNode(id, (prev) =>
                prev.type === 'text' ? { ...prev, text: nextText } : prev,
              );
            }}
          />
        ) : (
          <div
            className="tabula-reader"
            onDoubleClick={() => setEditing(true)}
            dangerouslySetInnerHTML={{ __html: renderedHtml }}
          />
        )}
      </div>
    </div>
  );
};
