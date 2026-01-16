import { useState, useEffect, useRef, useCallback } from 'react';
import { Dialog, DialogContent } from '@/components/ui/dialog';
import { Button } from '@/components/ui/button';
import { Input } from '@/components/ui/input';
import { Label } from '@/components/ui/label';
import { Textarea } from '@/components/ui/textarea';
import { Select, SelectContent, SelectItem, SelectTrigger, SelectValue } from '@/components/ui/select';
import { api } from '@/integrations/api/client';
import { useToast } from '@/hooks/use-toast';
import { ArrowRight, ArrowLeft, Check, Loader2 } from 'lucide-react';
import ReactMarkdown from 'react-markdown';
import remarkGfm from 'remark-gfm';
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

interface CreateTaskDialogProps {
  open: boolean;
  onOpenChange: (open: boolean) => void;
  users: User[];
  workspace: Workspace | null;
  onTaskCreated: () => void;
}

const CreateTaskDialog = ({ 
  open, 
  onOpenChange, 
  users, 
  workspace, 
  onTaskCreated 
}: CreateTaskDialogProps) => {
  const [step, setStep] = useState(0);
  const [title, setTitle] = useState('');
  const [description, setDescription] = useState('');
  const [priority, setPriority] = useState('5');
  const [deadline, setDeadline] = useState('');
  const [assignedTo, setAssignedTo] = useState('');
  const [isLoading, setIsLoading] = useState(false);
  const [createdTaskInfo, setCreatedTaskInfo] = useState<{ title: string; assignee: string } | null>(null);
  
  const { toast } = useToast();
  const closeTimeoutRef = useRef<NodeJS.Timeout | null>(null);

  // Reset form when dialog closes
  useEffect(() => {
    if (!open) {
      // Clear any pending timeout
      if (closeTimeoutRef.current) {
        clearTimeout(closeTimeoutRef.current);
        closeTimeoutRef.current = null;
      }
      // Reset form after animation
      setTimeout(() => {
        setStep(0);
        setTitle('');
        setDescription('');
        setPriority('5');
        setDeadline('');
        setAssignedTo('');
        setCreatedTaskInfo(null);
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

  // Toggle checkbox in description
  const toggleCheckbox = useCallback((lineIndex: number, checked: boolean) => {
    const lines = description.split('\n');
    const line = lines[lineIndex];
    
    if (checked) {
      // Unchecked -> Checked
      lines[lineIndex] = line.replace(/- \[ \]/, '- [x]');
    } else {
      // Checked -> Unchecked
      lines[lineIndex] = line.replace(/- \[x\]/i, '- [ ]');
    }
    
    setDescription(lines.join('\n'));
  }, [description]);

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

  const handleCreate = async () => {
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
      await api.post('/tasks/create', {
        workspace_uuid: workspace.id,
        title,
        description: description || null,
        priority: parseInt(priority),
        deadline: deadline ? new Date(deadline).toISOString() : null,
        assigned_to: assignedTo || null,
      });

      const assignee = assignedTo 
        ? users.find(u => u.id === assignedTo)?.full_name || 'Неизвестный'
        : 'Не назначен';

      setCreatedTaskInfo({ title, assignee });
      setStep(2);
      onTaskCreated();

      // Auto-close after 3 seconds
      closeTimeoutRef.current = setTimeout(() => {
        onOpenChange(false);
      }, 3000);

    } catch (error) {
      console.error('Error creating task:', error);
      toast({
        variant: "destructive",
        title: "Ошибка",
        description: "Не удалось создать задачу",
      });
    } finally {
      setIsLoading(false);
    }
  };

  // Custom markdown renderer with interactive checkboxes
  const renderMarkdownPreview = () => {
    if (!description.trim()) return null;

    // Find checkbox line indices
    const lines = description.split('\n');
    let checkboxIndex = 0;

    return (
      <div className="mt-4 p-4 rounded-lg border border-border bg-muted/30">
        <Label className="text-xs text-muted-foreground mb-2 block">Превью</Label>
        <div className="text-sm leading-relaxed prose prose-sm dark:prose-invert max-w-none">
          <ReactMarkdown
            remarkPlugins={[remarkGfm]}
            components={{
              // Interactive checkboxes
              input: ({ checked, node, ...props }) => {
                // Find the current checkbox line index
                const currentIndex = checkboxIndex;
                checkboxIndex++;
                
                // Find the actual line index in the description
                let lineIdx = -1;
                let foundCount = 0;
                for (let i = 0; i < lines.length; i++) {
                  if (/- \[[ x]\]/i.test(lines[i])) {
                    if (foundCount === currentIndex) {
                      lineIdx = i;
                      break;
                    }
                    foundCount++;
                  }
                }

                return (
                  <input
                    type="checkbox"
                    checked={checked}
                    onChange={() => {
                      if (lineIdx !== -1) {
                        toggleCheckbox(lineIdx, !checked);
                      }
                    }}
                    className="mr-2 accent-primary cursor-pointer h-4 w-4"
                  />
                );
              },
              // Links
              a: ({ href, children }) => (
                <a 
                  href={href} 
                  target="_blank" 
                  rel="noopener noreferrer" 
                  className="text-primary hover:underline"
                >
                  {children}
                </a>
              ),
              // Code
              code: ({ children, className }) => {
                const isInline = !className;
                if (isInline) {
                  return (
                    <code className="bg-primary/10 text-primary px-1.5 py-0.5 rounded font-mono text-sm">
                      {children}
                    </code>
                  );
                }
                return (
                  <code className="block bg-muted p-2 rounded font-mono text-sm overflow-x-auto">
                    {children}
                  </code>
                );
              },
              // Lists
              ul: ({ children }) => (
                <ul className="list-disc list-outside ml-4 space-y-1 my-2">
                  {children}
                </ul>
              ),
              ol: ({ children }) => (
                <ol className="list-decimal list-outside ml-4 space-y-1 my-2">
                  {children}
                </ol>
              ),
              li: ({ children }) => (
                <li className="text-foreground leading-relaxed">{children}</li>
              ),
              // Paragraphs
              p: ({ children }) => (
                <p className="mb-2 last:mb-0 text-foreground">{children}</p>
              ),
              // Headers
              h1: ({ children }) => (
                <h1 className="text-xl font-bold mb-2 text-foreground">{children}</h1>
              ),
              h2: ({ children }) => (
                <h2 className="text-lg font-semibold mb-2 text-foreground">{children}</h2>
              ),
              h3: ({ children }) => (
                <h3 className="text-base font-semibold mb-1 text-foreground">{children}</h3>
              ),
              // Blockquote
              blockquote: ({ children }) => (
                <blockquote className="border-l-4 border-primary/50 pl-4 italic text-muted-foreground my-2">
                  {children}
                </blockquote>
              ),
              // Strong/Bold
              strong: ({ children }) => (
                <strong className="font-bold text-foreground">{children}</strong>
              ),
              // Emphasis/Italic
              em: ({ children }) => (
                <em className="italic">{children}</em>
              ),
            }}
          >
            {description}
          </ReactMarkdown>
        </div>
      </div>
    );
  };

  // Step indicators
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
      <DialogContent className="max-w-2xl p-0 overflow-hidden">
        <div className="relative overflow-hidden">
          <div 
            className="flex transition-transform duration-300 ease-out"
            style={{ transform: `translateX(-${step * 100}%)` }}
          >
            {/* Step 1: Basic Info */}
            <div 
              className="w-full flex-shrink-0 p-6"
              style={{ 
                minWidth: '100%',
                visibility: step === 0 ? 'visible' : 'hidden',
                height: step === 0 ? 'auto' : 0,
                overflow: step === 0 ? 'visible' : 'hidden'
              }}
            >
              <StepIndicator />
              <h2 className="text-2xl font-bold text-center mb-6">Создать новую задачу</h2>
              
              <div className="space-y-4">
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

                <div className="space-y-2">
                  <Label htmlFor="description">
                    Описание 
                    <span className="text-xs text-muted-foreground ml-2">
                      (поддерживает Markdown)
                    </span>
                  </Label>
                  <Textarea
                    id="description"
                    value={description}
                    onChange={(e) => setDescription(e.target.value)}
                    placeholder="Введите описание задачи. Используйте - [ ] для чекбоксов"
                    className="min-h-[120px] font-mono text-sm"
                  />
                  {renderMarkdownPreview()}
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
              className="w-full flex-shrink-0 p-6"
              style={{ 
                minWidth: '100%',
                visibility: step === 1 ? 'visible' : 'hidden',
                height: step === 1 ? 'auto' : 0,
                overflow: step === 1 ? 'visible' : 'hidden'
              }}
            >
              <StepIndicator />
              <h2 className="text-2xl font-bold text-center mb-6">Параметры задачи</h2>
              
              <div className="space-y-4">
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
                <Button onClick={handleCreate} disabled={isLoading} className="gap-2">
                  {isLoading ? (
                    <>
                      <Loader2 className="w-4 h-4 animate-spin" />
                      Создание...
                    </>
                  ) : (
                    'Создать'
                  )}
                </Button>
              </div>
            </div>

            {/* Step 3: Success */}
            <div 
              className="w-full flex-shrink-0 p-6"
              style={{ 
                minWidth: '100%',
                visibility: step === 2 ? 'visible' : 'hidden',
                height: step === 2 ? 'auto' : 0,
                overflow: step === 2 ? 'visible' : 'hidden'
              }}
            >
              <StepIndicator />
              <div className="flex flex-col items-center justify-center py-8">
                <div className="w-16 h-16 rounded-full bg-primary/10 flex items-center justify-center mb-4">
                  <Check className="w-8 h-8 text-primary" />
                </div>
                <h2 className="text-2xl font-bold text-center mb-2">Задача создана!</h2>
                {createdTaskInfo && (
                  <div className="text-center space-y-2 mt-4">
                    <p className="text-lg font-medium text-foreground">
                      "{createdTaskInfo.title}"
                    </p>
                    <p className="text-muted-foreground">
                      Исполнитель: {createdTaskInfo.assignee}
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

export default CreateTaskDialog;
