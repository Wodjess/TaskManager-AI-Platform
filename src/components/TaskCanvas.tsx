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
} from '@xyflow/react';
import '@xyflow/react/dist/style.css';
import { Card, CardContent, CardDescription, CardHeader, CardTitle } from '@/components/ui/card';
import { Button } from '@/components/ui/button';
import { Input } from '@/components/ui/input';
import { Textarea } from '@/components/ui/textarea';
import { Dialog, DialogContent, DialogDescription, DialogHeader, DialogTitle, DialogTrigger } from '@/components/ui/dialog';
import { Label } from '@/components/ui/label';
import { Plus, X, Edit } from 'lucide-react';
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
const CustomNode = ({ data, selected }: { data: NodeData; selected: boolean }) => {
  const [isDialogOpen, setIsDialogOpen] = useState(false);

  return (
    <>
      <Card className={`min-w-48 shadow-lg cursor-pointer transition-all ${
        selected ? 'ring-2 ring-primary' : ''
      }`}>
        <CardHeader className="pb-2">
          <CardTitle className="text-sm font-medium">{data.label}</CardTitle>
        </CardHeader>
        {data.description && (
          <CardContent className="pt-0">
            <Button
              variant="ghost"
              size="sm"
              className="p-0 h-auto text-muted-foreground hover:text-foreground"
              onClick={() => setIsDialogOpen(true)}
            >
              Подробнее
            </Button>
          </CardContent>
        )}
      </Card>

      <Dialog open={isDialogOpen} onOpenChange={setIsDialogOpen}>
        <DialogContent>
          <DialogHeader>
            <DialogTitle>{data.label}</DialogTitle>
          </DialogHeader>
          {data.description && (
            <div className="mt-4">
              <p className="text-sm text-muted-foreground whitespace-pre-wrap">
                {data.description}
              </p>
            </div>
          )}
        </DialogContent>
      </Dialog>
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
      setEdges((eds) => addEdge(params, eds));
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
      position: { x: Math.random() * 300, y: Math.random() * 300 },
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
    <div className="w-full h-64 border rounded-lg relative">
      <ReactFlow
        nodes={nodes}
        edges={edges}
        onNodesChange={handleNodesChange}
        onEdgesChange={handleEdgesChange}
        onConnect={onConnect}
        nodeTypes={nodeTypes}
        fitView
        attributionPosition="bottom-left"
        style={{ pointerEvents: isEditable ? 'auto' : 'none' }}
      >
        <Background />
        <Controls />
        <MiniMap />
        
        {isEditable && (
          <Panel position="top-right" className="space-x-2">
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
        <div className="absolute inset-0 flex items-center justify-center text-muted-foreground pointer-events-none bg-background/50 rounded-lg">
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