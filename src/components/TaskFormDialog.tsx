import { useState, useEffect, useRef } from 'react';
import { Dialog, DialogContent } from '@/components/ui/dialog';
import { Button } from '@/components/ui/button';
import { Input } from '@/components/ui/input';
import { Label } from '@/components/ui/label';
import { Textarea } from '@/components/ui/textarea';
import { Select, SelectContent, SelectItem, SelectTrigger, SelectValue } from '@/components/ui/select';
import { api } from '@/integrations/api/client';
import { useToast } from '@/hooks/use-toast';
import { ArrowRight, ArrowLeft, Check, Loader2 } from 'lucide-react';
import { cn } from '@/lib/utils';

interface User {
  id: string;
  username: string;
  full_name: string;
}

interface Workspace {
  id: string;
  name: string;
}

interface Task {
  id: string;
  title: string;
  description?: string;
  status: 'pending' | 'in_progress' | 'completed';
  priority: number;
  deadline?: string;
  assigned_to?: string;
}

interface TaskFormDialogProps {
  open: boolean;
  onOpenChange: (open: boolean) => void;
  users: User[];
  workspace: Workspace | null;
  onTaskSaved: () => void;
  editTask?: Task | null;
}

const TaskFormDialog = ({ 
  open, 
  onOpenChange, 
  users, 
  workspace, 
  onTaskSaved,
  editTask,
}: TaskFormDialogProps) => {
  const isEditing = !!editTask;
  const [step, setStep] = useState(0);
  const [title, setTitle] = useState('');
  const [description, setDescription] = useState('');
  const [priority, setPriority] = useState('5');
  const [deadline, setDeadline] = useState('');
  const [assignedTo, setAssignedTo] = useState('');
  const [isLoading, setIsLoading] = useState(false);
  const [savedTaskInfo, setSavedTaskInfo] = useState<{ title: string; assignee: string } | null>(null);
  
  const { toast } = useToast();
  const closeTimeoutRef = useRef<NodeJS.Timeout | null>(null);

  // Initialize form when dialog opens with edit task
  useEffect(() => {
    if (open && editTask) {
      setTitle(editTask.title);
      setDescription(editTask.description || '');
      setPriority(editTask.priority.toString());
      setDeadline(editTask.deadline ? formatDatetimeLocal(editTask.deadline) : '');
      setAssignedTo(editTask.assigned_to || '');
    }
  }, [open, editTask]);

  // Reset form when dialog closes
  useEffect(() => {
    if (!open) {
      if (closeTimeoutRef.current) {
        clearTimeout(closeTimeoutRef.current);
        closeTimeoutRef.current = null;
      }
      setTimeout(() => {
        setStep(0);
        setTitle('');
        setDescription('');
        setPriority('5');
        setDeadline('');
        setAssignedTo('');
        setSavedTaskInfo(null);
      }, 300);
    }
  }, [open]);

  // Cleanup timeout on unmount
  useEffect(() => {
    return () => {
      if (closeTimeoutRef.current) {
        clearTimeout(closeTimeoutRef.current);
      }
    };
  }, []);

  const formatDatetimeLocal = (dateString: string) => {
    const date = new Date(dateString);
    const offset = date.getTimezoneOffset();
    const localDate = new Date(date.getTime() - offset * 60 * 1000);
    return localDate.toISOString().slice(0, 16);
  };

  const handleNext = () => {
    if (!title.trim()) {
      toast({
        variant: "destructive",
        title: "Ошибка",
        description: "Введите название задачи",
      });
      return;
    }
    setStep(1);
  };

  const handleBack = () => {
    setStep(0);
  };

  const handleSave = async () => {
    if (!workspace) {
      toast({
        variant: "destructive",
        title: "Ошибка",
        description: "Workspace не найден",
      });
      return;
    }

    setIsLoading(true);

    try {
      if (isEditing && editTask) {
        await api.post('/tasks/update', {
          workspace_uuid: workspace.id,
          task_id: editTask.id,
          patch: {
            title,
            description: description || null,
            priority: parseInt(priority),
            deadline: deadline ? new Date(deadline).toISOString() : null,
            assigned_to: assignedTo || null,
          },
        });
      } else {
        await api.post('/tasks/create', {
          workspace_uuid: workspace.id,
          title,
          description: description || null,
          priority: parseInt(priority),
          deadline: deadline ? new Date(deadline).toISOString() : null,
          assigned_to: assignedTo || null,
        });
      }

      const assignee = assignedTo 
        ? users.find(u => u.id === assignedTo)?.full_name || 'Неизвестный'
        : 'Не назначен';

      setSavedTaskInfo({ title, assignee });
      setStep(2);
      onTaskSaved();

      closeTimeoutRef.current = setTimeout(() => {
        onOpenChange(false);
      }, 3000);

    } catch (error) {
      console.error('Error saving task:', error);
      toast({
        variant: "destructive",
        title: "Ошибка",
        description: isEditing ? "Не удалось обновить задачу" : "Не удалось создать задачу",
      });
    } finally {
      setIsLoading(false);
    }
  };

  const StepIndicator = () => (
    <div className="flex justify-center gap-2 mb-6">
      {[0, 1, 2].map((s) => (
        <div
          key={s}
          className={cn(
            "w-2 h-2 rounded-full transition-all duration-300",
            step === s ? "bg-primary w-6" : "bg-muted-foreground/30"
          )}
        />
      ))}
    </div>
  );

  return (
    <Dialog open={open} onOpenChange={onOpenChange}>
      <DialogContent className="w-[80vw] h-[80vh] max-w-none p-0 overflow-hidden">
        <div className="relative overflow-hidden h-full">
          <div 
            className="flex transition-transform duration-300 ease-out h-full"
            style={{ transform: `translateX(-${step * 100}%)` }}
          >
            {/* Step 1: Basic Info */}
            <div 
              className="w-full flex-shrink-0 p-6 flex flex-col"
              style={{ minWidth: '100%' }}
            >
              <StepIndicator />
              <h2 className="text-2xl font-bold text-center mb-6">
                {isEditing ? 'Редактировать задачу' : 'Создать новую задачу'}
              </h2>
              
              <div className="flex-1 flex flex-col space-y-4 min-h-0">
                <div className="space-y-2">
                  <Label htmlFor="title">Название задачи</Label>
                  <Input
                    id="title"
                    value={title}
                    onChange={(e) => setTitle(e.target.value)}
                    placeholder="Введите название задачи"
                    className="text-lg"
                    autoFocus
                  />
                </div>

                <div className="flex-1 flex flex-col space-y-2 min-h-0">
                  <Label htmlFor="description">Описание</Label>
                  <Textarea
                    id="description"
                    value={description}
                    onChange={(e) => setDescription(e.target.value)}
                    placeholder="Введите описание задачи"
                    className="flex-1 resize-none"
                  />
                </div>
              </div>

              <div className="flex justify-end mt-6">
                <Button onClick={handleNext} className="gap-2">
                  Далее
                  <ArrowRight className="w-4 h-4" />
                </Button>
              </div>
            </div>

            {/* Step 2: Details */}
            <div 
              className="w-full flex-shrink-0 p-6 flex flex-col"
              style={{ minWidth: '100%' }}
            >
              <StepIndicator />
              <h2 className="text-2xl font-bold text-center mb-6">Параметры задачи</h2>
              
              <div className="flex-1 space-y-4">
                <div className="space-y-2">
                  <Label htmlFor="priority">Приоритет (1-10)</Label>
                  <Select value={priority} onValueChange={setPriority}>
                    <SelectTrigger>
                      <SelectValue placeholder="Выберите приоритет" />
                    </SelectTrigger>
                    <SelectContent>
                      {[1, 2, 3, 4, 5, 6, 7, 8, 9, 10].map((p) => (
                        <SelectItem key={p} value={p.toString()}>
                          {p} - {p >= 8 ? 'Высокий' : p >= 5 ? 'Средний' : 'Низкий'}
                        </SelectItem>
                      ))}
                    </SelectContent>
                  </Select>
                </div>

                <div className="space-y-2">
                  <Label htmlFor="deadline">Дедлайн</Label>
                  <Input
                    id="deadline"
                    type="datetime-local"
                    value={deadline}
                    onChange={(e) => setDeadline(e.target.value)}
                  />
                </div>

                <div className="space-y-2">
                  <Label htmlFor="assignee">Исполнитель</Label>
                  <Select value={assignedTo} onValueChange={setAssignedTo}>
                    <SelectTrigger>
                      <SelectValue placeholder="Выберите исполнителя (необязательно)" />
                    </SelectTrigger>
                    <SelectContent>
                      {users.map((user) => (
                        <SelectItem key={user.id} value={user.id}>
                          {user.full_name} ({user.username})
                        </SelectItem>
                      ))}
                    </SelectContent>
                  </Select>
                </div>
              </div>

              <div className="flex justify-between mt-6">
                <Button variant="outline" onClick={handleBack} className="gap-2">
                  <ArrowLeft className="w-4 h-4" />
                  Назад
                </Button>
                <Button onClick={handleSave} disabled={isLoading} className="gap-2">
                  {isLoading ? (
                    <>
                      <Loader2 className="w-4 h-4 animate-spin" />
                      {isEditing ? 'Сохранение...' : 'Создание...'}
                    </>
                  ) : (
                    isEditing ? 'Сохранить' : 'Создать'
                  )}
                </Button>
              </div>
            </div>

            {/* Step 3: Success */}
            <div 
              className="w-full flex-shrink-0 p-6 flex flex-col"
              style={{ minWidth: '100%' }}
            >
              <StepIndicator />
              <div className="flex-1 flex flex-col items-center justify-center">
                <div className="w-16 h-16 rounded-full bg-primary/10 flex items-center justify-center mb-4">
                  <Check className="w-8 h-8 text-primary" />
                </div>
                <h2 className="text-2xl font-bold text-center mb-2">
                  {isEditing ? 'Задача обновлена!' : 'Задача создана!'}
                </h2>
                {savedTaskInfo && (
                  <div className="text-center space-y-2 mt-4">
                    <p className="text-lg font-medium text-foreground">
                      "{savedTaskInfo.title}"
                    </p>
                    <p className="text-muted-foreground">
                      Исполнитель: {savedTaskInfo.assignee}
                    </p>
                  </div>
                )}
                <p className="text-sm text-muted-foreground mt-6">
                  Окно закроется автоматически...
                </p>
              </div>
            </div>
          </div>
        </div>
      </DialogContent>
    </Dialog>
  );
};

export default TaskFormDialog;
