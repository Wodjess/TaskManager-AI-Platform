import React, { useCallback, useState, useEffect } from 'react';
import {
  ReactFlow,
  Controls,
  Background,
  addEdge,
  useNodesState,
  useEdgesState,
  type Node,
  type Edge,
  type Connection,
  type NodeChange,
  type EdgeChange,
  MiniMap,
  Panel,
  Handle,
  Position,
} from '@xyflow/react';
import '@xyflow/react/dist/style.css';
import { Card, CardContent, CardDescription, CardHeader, CardTitle } from '@/components/ui/card';
import { Button } from '@/components/ui/button';
import { Input } from '@/components/ui/input';
import { Textarea } from '@/components/ui/textarea';
import { Dialog, DialogContent, DialogDescription, DialogHeader, DialogTitle, DialogTrigger } from '@/components/ui/dialog';
import { Label } from '@/components/ui/label';
import { Plus, X, Edit, ChevronDown, ChevronUp } from 'lucide-react';
import { Badge } from '@/components/ui/badge';

interface TaskCanvasProps {
  canvasNodes?: any[];
  canvasEdges?: any[];
  isEditable?: boolean;
  onCanvasChange?: (nodes: Node[], edges: Edge[]) => void;
}

interface NodeData {
  label: string;
  description?: string;
}

// Компонент кастомной ноды
const CustomNode = ({ data, selected, id }: { data: NodeData; selected: boolean; id: string }) => {
  const [isExpanded, setIsExpanded] = useState(false);

  return (
    <>
      <Handle
        type="target"
        position={Position.Left}
        style={{
          background: 'hsl(var(--primary))',
          border: '2px solid hsl(var(--background))',
          width: '8px',
          height: '8px',
        }}
      />
      <Handle
        type="source"
        position={Position.Right}
        style={{
          background: 'hsl(var(--primary))',
          border: '2px solid hsl(var(--background))',
          width: '8px',
          height: '8px',
        }}
      />
      
      <Card className={`min-w-48 shadow-lg cursor-pointer transition-all bg-card border-border ${
        selected ? 'ring-2 ring-primary' : ''
      }`}>
        <CardHeader className="pb-2">
          <div className="flex items-center justify-between">
            <CardTitle className="text-sm font-medium text-card-foreground">{data.label}</CardTitle>
            {data.description && (
              <Button
                variant="ghost"
                size="sm"
                className="p-1 h-auto"
                onClick={(e) => {
                  e.stopPropagation();
                  setIsExpanded(!isExpanded);
                }}
              >
                {isExpanded ? (
                  <ChevronUp className="w-3 h-3" />
                ) : (
                  <ChevronDown className="w-3 h-3" />
                )}
              </Button>
            )}
          </div>
        </CardHeader>
        {data.description && isExpanded && (
          <CardContent className="pt-0">
            <p className="text-xs text-muted-foreground whitespace-pre-wrap">
              {data.description}
            </p>
          </CardContent>
        )}
      </Card>
    </>
  );
};

const nodeTypes = {
  custom: CustomNode,
};

const TaskCanvas: React.FC<TaskCanvasProps> = ({
  canvasNodes = [],
  canvasEdges = [],
  isEditable = false,
  onCanvasChange,
}) => {
  const [nodes, setNodes, onNodesChange] = useNodesState(canvasNodes);
  const [edges, setEdges, onEdgesChange] = useEdgesState(canvasEdges);
  const [isAddNodeDialogOpen, setIsAddNodeDialogOpen] = useState(false);
  const [newNodeLabel, setNewNodeLabel] = useState('');
  const [newNodeDescription, setNewNodeDescription] = useState('');

  // Обновляем состояние при изменении props
  useEffect(() => {
    if (canvasNodes.length > 0 || canvasEdges.length > 0) {
      setNodes(canvasNodes);
      setEdges(canvasEdges);
    }
  }, [canvasNodes, canvasEdges, setNodes, setEdges]);

  // Уведомляем родительский компонент об изменениях
  useEffect(() => {
    if (isEditable && onCanvasChange) {
      onCanvasChange(nodes, edges);
    }
  }, [nodes, edges, isEditable, onCanvasChange]);

  const onConnect = useCallback(
    (params: Connection) => {
      if (!isEditable) return;
      setEdges((eds) => addEdge({
        ...params,
        type: 'smoothstep',
        style: { stroke: 'hsl(var(--primary))' },
        markerEnd: {
          type: 'arrowclosed',
          color: 'hsl(var(--primary))',
        },
      }, eds));
    },
    [isEditable, setEdges]
  );

  const handleNodesChange = useCallback(
    (changes: NodeChange[]) => {
      if (!isEditable) return;
      onNodesChange(changes);
    },
    [isEditable, onNodesChange]
  );

  const handleEdgesChange = useCallback(
    (changes: EdgeChange[]) => {
      if (!isEditable) return;
      onEdgesChange(changes);
    },
    [isEditable, onEdgesChange]
  );

  const addNode = () => {
    if (!newNodeLabel.trim()) return;

    const newNode: Node = {
      id: `node-${Date.now()}`,
      type: 'custom',
      position: { x: Math.random() * 200 + 50, y: Math.random() * 150 + 50 },
      data: {
        label: newNodeLabel,
        description: newNodeDescription || undefined,
      },
    };

    setNodes((nds) => [...nds, newNode]);
    setNewNodeLabel('');
    setNewNodeDescription('');
    setIsAddNodeDialogOpen(false);
  };

  const deleteSelectedNodes = () => {
    setNodes((nds) => nds.filter((node) => !node.selected));
    setEdges((eds) => eds.filter((edge) => !edge.selected));
  };

  if (!isEditable && nodes.length === 0) {
    return null;
  }

  return (
    <div className="w-full h-64 border rounded-lg relative overflow-hidden bg-background">
      <style dangerouslySetInnerHTML={{
        __html: `
          .react-flow__attribution {
            display: none !important;
          }
          .react-flow__controls {
            background: hsl(var(--card)) !important;
            border: 1px solid hsl(var(--border)) !important;
            border-radius: 8px !important;
          }
          .react-flow__controls-button {
            background: hsl(var(--card)) !important;
            color: hsl(var(--card-foreground)) !important;
            border-bottom: 1px solid hsl(var(--border)) !important;
          }
          .react-flow__controls-button:hover {
            background: hsl(var(--accent)) !important;
          }
          .react-flow__controls-button:last-child {
            border-bottom: none !important;
          }
          .react-flow__minimap {
            background: hsl(var(--card)) !important;
            border: 1px solid hsl(var(--border)) !important;
            border-radius: 8px !important;
          }
          .react-flow__minimap-mask {
            fill: hsl(var(--primary) / 0.2) !important;
            stroke: hsl(var(--primary)) !important;
          }
          .react-flow__minimap-node {
            fill: hsl(var(--muted)) !important;
            stroke: hsl(var(--muted-foreground)) !important;
          }
          .react-flow__edge-path {
            stroke: hsl(var(--primary)) !important;
          }
          .react-flow__connection-path {
            stroke: hsl(var(--primary)) !important;
          }
          .react-flow__handle {
            background: hsl(var(--primary)) !important;
            border: 2px solid hsl(var(--background)) !important;
          }
        `
      }} />
      
      <ReactFlow
        nodes={nodes}
        edges={edges}
        onNodesChange={handleNodesChange}
        onEdgesChange={handleEdgesChange}
        onConnect={onConnect}
        nodeTypes={nodeTypes}
        fitView
        nodesDraggable={isEditable}
        nodesConnectable={isEditable}
        elementsSelectable={isEditable}
        panOnDrag={true}
        zoomOnScroll={true}
        zoomOnPinch={true}
        panOnScroll={false}
        defaultEdgeOptions={{
          type: 'smoothstep',
          style: { stroke: 'hsl(var(--primary))' },
          markerEnd: {
            type: 'arrowclosed',
            color: 'hsl(var(--primary))',
          },
        }}
      >
        <Background color="hsl(var(--muted-foreground))" />
        <Controls showZoom={true} showFitView={true} showInteractive={false} />
        {!isEditable && (
          <MiniMap 
            style={{ width: 80, height: 60 }}
            pannable 
            zoomable
          />
        )}
        {isEditable && (
          <MiniMap 
            style={{ width: 80, height: 60 }}
            pannable 
            zoomable
          />
        )}
        
        {isEditable && (
          <Panel position="top-right" className="space-x-2 mr-24">
            <Dialog open={isAddNodeDialogOpen} onOpenChange={setIsAddNodeDialogOpen}>
              <DialogTrigger asChild>
                <Button size="sm" variant="outline">
                  <Plus className="w-4 h-4 mr-1" />
                  Добавить карточку
                </Button>
              </DialogTrigger>
              <DialogContent>
                <DialogHeader>
                  <DialogTitle>Добавить новую карточку</DialogTitle>
                  <DialogDescription>
                    Создайте новую карточку для canvas
                  </DialogDescription>
                </DialogHeader>
                
                <div className="space-y-4">
                  <div>
                    <Label htmlFor="node-label">Название</Label>
                    <Input
                      id="node-label"
                      value={newNodeLabel}
                      onChange={(e) => setNewNodeLabel(e.target.value)}
                      placeholder="Введите название карточки"
                    />
                  </div>
                  
                  <div>
                    <Label htmlFor="node-description">Описание (необязательно)</Label>
                    <Textarea
                      id="node-description"
                      value={newNodeDescription}
                      onChange={(e) => setNewNodeDescription(e.target.value)}
                      placeholder="Введите описание карточки"
                      rows={3}
                    />
                  </div>
                  
                  <div className="flex justify-end space-x-2">
                    <Button
                      variant="outline"
                      onClick={() => setIsAddNodeDialogOpen(false)}
                    >
                      Отмена
                    </Button>
                    <Button onClick={addNode}>
                      Добавить
                    </Button>
                  </div>
                </div>
              </DialogContent>
            </Dialog>
            
            <Button
              size="sm"
              variant="outline"
              onClick={deleteSelectedNodes}
            >
              <X className="w-4 h-4 mr-1" />
              Удалить выбранные
            </Button>
          </Panel>
        )}
      </ReactFlow>

      {nodes.length === 0 && isEditable && (
        <div className="absolute inset-0 flex items-center justify-center text-muted-foreground pointer-events-none bg-background/90 rounded-lg">
          <div className="text-center">
            <p>Canvas пуст</p>
            <p className="text-sm">Добавьте карточки для начала работы</p>
          </div>
        </div>
      )}
    </div>
  );
};

export default TaskCanvas;