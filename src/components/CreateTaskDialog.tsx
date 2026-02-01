import { useState, useEffect, useRef, useCallback } from 'react';
import { Dialog, DialogContent } from '@/components/ui/dialog';
import { Button } from '@/components/ui/button';
import { Input } from '@/components/ui/input';
import { Label } from '@/components/ui/label';
import { Textarea } from '@/components/ui/textarea';
import { Select, SelectContent, SelectItem, SelectTrigger, SelectValue } from '@/components/ui/select';
import { api, getAccessToken } from '@/integrations/api/client';
import { useToast } from '@/hooks/use-toast';
import { ArrowRight, ArrowLeft, Check, Loader2, Upload, X, FileText, File } from 'lucide-react';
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

const MAX_FILES = 10;
const MAX_FILE_SIZE = 50 * 1024 * 1024; // 50MB

const getFileIcon = (filename: string) => {
  const ext = filename.split('.').pop()?.toLowerCase();
  if (['pdf'].includes(ext || '')) return <FileText className="w-4 h-4 text-red-400" />;
  if (['doc', 'docx'].includes(ext || '')) return <FileText className="w-4 h-4 text-blue-400" />;
  if (['xls', 'xlsx'].includes(ext || '')) return <FileText className="w-4 h-4 text-green-400" />;
  if (['png', 'jpg', 'jpeg', 'gif', 'webp'].includes(ext || '')) return <FileText className="w-4 h-4 text-purple-400" />;
  return <File className="w-4 h-4 text-muted-foreground" />;
};

const formatFileSize = (bytes: number) => {
  if (bytes < 1024) return `${bytes} B`;
  if (bytes < 1024 * 1024) return `${(bytes / 1024).toFixed(1)} KB`;
  return `${(bytes / (1024 * 1024)).toFixed(1)} MB`;
};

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
  
  // File upload state
  const [files, setFiles] = useState<File[]>([]);
  const [isDragging, setIsDragging] = useState(false);
  const fileInputRef = useRef<HTMLInputElement>(null);
  
  const { toast } = useToast();
  const closeTimeoutRef = useRef<NodeJS.Timeout | null>(null);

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
        setCreatedTaskInfo(null);
        setFiles([]);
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

  const handleFileSelect = useCallback((fileList: FileList | null) => {
    if (!fileList) return;
    
    const newFiles: File[] = [];
    for (let i = 0; i < fileList.length; i++) {
      const file = fileList[i];
      
      if (file.size > MAX_FILE_SIZE) {
        toast({
          variant: "destructive",
          title: "Файл слишком большой",
          description: `${file.name} превышает лимит в 50MB`,
        });
        continue;
      }
      
      if (files.length + newFiles.length >= MAX_FILES) {
        toast({
          variant: "destructive",
          title: "Слишком много файлов",
          description: `Максимум ${MAX_FILES} файлов`,
        });
        break;
      }
      
      if (files.some(f => f.name === file.name && f.size === file.size)) {
        continue;
      }
      
      newFiles.push(file);
    }
    
    setFiles(prev => [...prev, ...newFiles]);
  }, [files, toast]);

  const handleDragOver = useCallback((e: React.DragEvent) => {
    e.preventDefault();
    setIsDragging(true);
  }, []);

  const handleDragLeave = useCallback((e: React.DragEvent) => {
    e.preventDefault();
    setIsDragging(false);
  }, []);

  const handleDrop = useCallback((e: React.DragEvent) => {
    e.preventDefault();
    setIsDragging(false);
    handleFileSelect(e.dataTransfer.files);
  }, [handleFileSelect]);

  const removeFile = useCallback((index: number) => {
    setFiles(prev => prev.filter((_, i) => i !== index));
  }, []);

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
      // If we have files, use the multipart endpoint
      if (files.length > 0) {
        const formData = new FormData();
        formData.append('workspace_uuid', workspace.id);
        formData.append('title', title);
        formData.append('description', description || '');
        formData.append('priority', priority);
        formData.append('deadline', deadline ? new Date(deadline).toISOString() : '');
        formData.append('assigned_to', assignedTo || '');
        formData.append('estimate_on_completion', 'false');
        
        files.forEach(file => {
          formData.append('files', file);
        });

        const RAW_API_URL = import.meta.env.VITE_API_URL || 'https://dev.swifttask.ru/api/v1';
        const API_URL = RAW_API_URL.replace(/^['"]+|['"]+$/g, '');
        
        // Use AbortController for timeout handling (120 seconds for large files)
        const controller = new AbortController();
        const timeoutId = setTimeout(() => controller.abort(), 120000);
        
        try {
          const response = await fetch(`${API_URL}/tasks/create-with-attachments`, {
            method: 'POST',
            headers: {
              'Authorization': `Bearer ${getAccessToken()}`,
            },
            body: formData,
            signal: controller.signal,
          });
          
          clearTimeout(timeoutId);

          if (!response.ok) {
            const errorData = await response.json().catch(() => ({}));
            throw new Error(errorData.detail || 'Ошибка сервера при создании задачи');
          }
        } catch (fetchError: any) {
          clearTimeout(timeoutId);
          
          if (fetchError.name === 'AbortError') {
            throw new Error('Превышено время ожидания (2 минуты). Попробуйте загрузить меньше файлов или файлы меньшего размера.');
          }
          
          // More descriptive network errors
          if (fetchError.message === 'Failed to fetch') {
            throw new Error('Ошибка сети. Проверьте подключение к интернету и попробуйте снова.');
          }
          
          throw fetchError;
        }
      } else {
        // No files, use regular endpoint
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

      setCreatedTaskInfo({ title, assignee });
      setStep(2);
      onTaskCreated();

      closeTimeoutRef.current = setTimeout(() => {
        onOpenChange(false);
      }, 3000);

    } catch (error: any) {
      console.error('Error creating task:', error);
      toast({
        variant: "destructive",
        title: "Ошибка создания задачи",
        description: error?.message || "Не удалось создать задачу",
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
              <h2 className="text-2xl font-bold text-center mb-6">Создать новую задачу</h2>
              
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

            {/* Step 2: Details + Files */}
            <div 
              className="w-full flex-shrink-0 p-6 flex flex-col"
              style={{ minWidth: '100%' }}
            >
              <StepIndicator />
              <h2 className="text-2xl font-bold text-center mb-6">Параметры задачи</h2>
              
              <div className="flex-1 space-y-4 overflow-y-auto">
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

                {/* File Upload Section */}
                <div className="space-y-2 pt-2">
                  <Label className="flex items-center gap-2">
                    <Upload className="w-4 h-4" />
                    Прикрепить файлы (необязательно)
                  </Label>
                  
                  <div
                    className={cn(
                      "border-2 border-dashed rounded-lg p-4 text-center cursor-pointer transition-colors",
                      isDragging 
                        ? "border-primary bg-primary/5" 
                        : "border-muted-foreground/30 hover:border-primary/50"
                    )}
                    onDragOver={handleDragOver}
                    onDragLeave={handleDragLeave}
                    onDrop={handleDrop}
                    onClick={() => fileInputRef.current?.click()}
                  >
                    <input
                      ref={fileInputRef}
                      type="file"
                      multiple
                      className="hidden"
                      onChange={(e) => handleFileSelect(e.target.files)}
                    />
                    <Upload className="w-8 h-8 mx-auto mb-2 text-muted-foreground" />
                    <p className="text-sm text-muted-foreground">
                      Перетащите файлы сюда или нажмите для выбора
                    </p>
                    <p className="text-xs text-muted-foreground mt-1">
                      До {MAX_FILES} файлов, макс. 50MB каждый
                    </p>
                  </div>

                  {/* File List */}
                  {files.length > 0 && (
                    <div className="space-y-2 mt-3">
                      {files.map((file, index) => (
                        <div 
                          key={`${file.name}-${index}`}
                          className="flex items-center justify-between p-2 bg-muted/50 rounded-lg"
                        >
                          <div className="flex items-center gap-2 min-w-0 flex-1">
                            {getFileIcon(file.name)}
                            <span className="text-sm truncate">{file.name}</span>
                            <span className="text-xs text-muted-foreground shrink-0">
                              ({formatFileSize(file.size)})
                            </span>
                          </div>
                          <Button
                            size="sm"
                            variant="ghost"
                            className="h-6 w-6 p-0 shrink-0"
                            onClick={(e) => {
                              e.stopPropagation();
                              removeFile(index);
                            }}
                          >
                            <X className="w-4 h-4" />
                          </Button>
                        </div>
                      ))}
                    </div>
                  )}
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
                      {files.length > 0 ? 'Загрузка...' : 'Создание...'}
                    </>
                  ) : (
                    'Создать'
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
                <h2 className="text-2xl font-bold text-center mb-2">Задача создана!</h2>
                {createdTaskInfo && (
                  <div className="text-center space-y-2 mt-4">
                    <p className="text-lg font-medium text-foreground">
                      "{createdTaskInfo.title}"
                    </p>
                    <p className="text-muted-foreground">
                      Исполнитель: {createdTaskInfo.assignee}
                    </p>
                    {files.length > 0 && (
                      <p className="text-sm text-muted-foreground">
                        Прикреплено файлов: {files.length}
                      </p>
                    )}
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