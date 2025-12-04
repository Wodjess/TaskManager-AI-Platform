import { useState, useEffect } from 'react';
import { Card, CardContent, CardDescription, CardHeader, CardTitle } from '@/components/ui/card';
import { Button } from '@/components/ui/button';
import { Badge } from '@/components/ui/badge';
import { Calendar } from '@/components/ui/calendar';
import { Popover, PopoverContent, PopoverTrigger } from '@/components/ui/popover';
import { ScrollArea } from '@/components/ui/scroll-area';
import { Table, TableBody, TableCell, TableHead, TableHeader, TableRow } from '@/components/ui/table';
import { Progress } from '@/components/ui/progress';
import { supabase } from '@/integrations/supabase/client';
import { useToast } from '@/hooks/use-toast';
import { format } from 'date-fns';
import { ru } from 'date-fns/locale';
import { 
  CalendarIcon, 
  Play, 
  RefreshCw, 
  FileText, 
  CheckCircle2, 
  XCircle, 
  Clock,
  Loader2,
  FileCode
} from 'lucide-react';
import { cn } from '@/lib/utils';

interface DocumentationUpdateDetail {
  repo?: string;
  branch?: string;
  filename?: string;
  status?: 'success' | 'error' | 'processing' | 'scanning' | 'found' | 'complete';
  error_message?: string;
  error?: string;
  message?: string;
  currentFile?: string;
}

interface DocumentationUpdate {
  id: string;
  run_date: string;
  files_processed: number;
  files_success: number;
  files_error: number;
  details: DocumentationUpdateDetail[] | null;
  created_at: string;
}

interface JobStatus {
  isRunning: boolean;
  currentFile?: string;
  progress?: number;
  total?: number;
  processedFiles?: DocumentationUpdateDetail[];
}

export const AIWriterTab = () => {
  const { toast } = useToast();

  const [updates, setUpdates] = useState<DocumentationUpdate[]>([]);
  const [selectedDate, setSelectedDate] = useState<Date>(new Date());
  const [isLoading, setIsLoading] = useState(true);
  const [isRunning, setIsRunning] = useState(false);
  const [jobStatus, setJobStatus] = useState<JobStatus>({ isRunning: false });
  const [selectedLog, setSelectedLog] = useState<DocumentationUpdate | null>(null);
  const [currentJobId, setCurrentJobId] = useState<string | null>(null);

  useEffect(() => {
    fetchUpdates();
    checkJobStatus();
  }, []);

  // Poll for job status every 3 seconds when running
  useEffect(() => {
    if (!jobStatus.isRunning && !currentJobId) return;
    
    const interval = setInterval(() => {
      checkJobStatus();
      fetchUpdates();
    }, 3000);

    return () => clearInterval(interval);
  }, [jobStatus.isRunning, currentJobId]);

  const fetchUpdates = async () => {
    try {
      const { data, error } = await supabase
        .from('documentation_updates')
        .select('*')
        .order('run_date', { ascending: false })
        .limit(50);

      if (error) throw error;
      
      const transformedData: DocumentationUpdate[] = (data || []).map(item => ({
        ...item,
        details: Array.isArray(item.details) ? item.details as DocumentationUpdateDetail[] : null,
      }));
      
      setUpdates(transformedData);
    } catch (error) {
      console.error('Error fetching updates:', error);
    } finally {
      setIsLoading(false);
    }
  };

  const checkJobStatus = async () => {
    try {
      const tenMinutesAgo = new Date(Date.now() - 10 * 60 * 1000).toISOString();
      
      const { data, error } = await supabase
        .from('documentation_updates')
        .select('*')
        .gte('created_at', tenMinutesAgo)
        .order('created_at', { ascending: false })
        .limit(1);

      if (error) throw error;

      if (data && data.length > 0) {
        const lastUpdate = data[0];
        const details = Array.isArray(lastUpdate.details) 
          ? (lastUpdate.details as DocumentationUpdateDetail[]) 
          : [];
        
        // Check if job is still running
        const hasProcessingStatus = details.some(d => 
          d.status === 'processing' || d.status === 'scanning' || d.status === 'found'
        );
        const hasCompleteStatus = details.some(d => d.status === 'complete');
        
        const isStillRunning = hasProcessingStatus && !hasCompleteStatus;
        
        if (isStillRunning) {
          const processingDetail = details.find(d => d.status === 'processing');
          const currentFile = processingDetail?.currentFile;
          
          // Get processed files (success or error)
          const processedFiles = details.filter(d => 
            d.status === 'success' || d.status === 'error'
          );
          
          setJobStatus({
            isRunning: true,
            currentFile,
            progress: lastUpdate.files_success + lastUpdate.files_error,
            total: lastUpdate.files_processed || undefined,
            processedFiles,
          });
          setCurrentJobId(lastUpdate.id);
          return;
        }
      }
      
      setJobStatus({ isRunning: false });
      setCurrentJobId(null);
    } catch (error) {
      console.error('Error checking job status:', error);
    }
  };

  const handleRunUpdate = async () => {
    setIsRunning(true);
    setJobStatus({ isRunning: true });

    try {
      const { data: { session } } = await supabase.auth.getSession();
      if (!session) throw new Error('Не авторизован');

      const dateStr = format(selectedDate, 'yyyy-MM-dd');
      
      const response = await fetch(
        `https://jlqkeaggabfuqzskadto.supabase.co/functions/v1/update-documentation`,
        {
          method: 'POST',
          headers: {
            'Content-Type': 'application/json',
            'Authorization': `Bearer ${session.access_token}`,
          },
          body: JSON.stringify({ date: dateStr }),
        }
      );

      if (!response.ok) {
        const errorData = await response.json().catch(() => ({}));
        throw new Error(errorData.error || 'Failed to start documentation update');
      }

      const result = await response.json();
      if (result.job_id) {
        setCurrentJobId(result.job_id);
      }

      toast({
        title: "Обновление запущено",
        description: `Поиск коммитов за ${format(selectedDate, 'dd.MM.yyyy', { locale: ru })}`,
      });

      setTimeout(() => {
        checkJobStatus();
        fetchUpdates();
      }, 1000);
    } catch (error) {
      console.error('Error starting update:', error);
      toast({
        variant: "destructive",
        title: "Ошибка",
        description: error instanceof Error ? error.message : "Не удалось запустить обновление документации",
      });
      setJobStatus({ isRunning: false });
      setCurrentJobId(null);
    } finally {
      setIsRunning(false);
    }
  };

  const progressPercent = jobStatus.total && jobStatus.progress !== undefined 
    ? Math.round((jobStatus.progress / jobStatus.total) * 100) 
    : 0;

  return (
    <div className="space-y-6">
      {/* Status Card */}
      <Card>
        <CardHeader>
          <CardTitle className="flex items-center gap-2">
            <Clock className="w-5 h-5" />
            Статус
          </CardTitle>
        </CardHeader>
        <CardContent className="space-y-4">
          <div className="flex items-center gap-4">
            {jobStatus.isRunning ? (
              <>
                <Badge variant="default" className="animate-pulse">
                  <Loader2 className="w-3 h-3 mr-1 animate-spin" />
                  Выполняется
                </Badge>
                {jobStatus.progress !== undefined && jobStatus.total !== undefined && (
                  <span className="text-sm text-muted-foreground">
                    {jobStatus.progress}/{jobStatus.total} файлов
                  </span>
                )}
              </>
            ) : (
              <Badge variant="secondary">
                <CheckCircle2 className="w-3 h-3 mr-1" />
                Ожидание
              </Badge>
            )}
          </div>

          {/* Progress bar */}
          {jobStatus.isRunning && jobStatus.total !== undefined && jobStatus.total > 0 && (
            <div className="space-y-2">
              <Progress value={progressPercent} className="h-2" />
              <p className="text-xs text-muted-foreground">
                Прогресс: {progressPercent}%
              </p>
            </div>
          )}

          {/* Current file */}
          {jobStatus.isRunning && jobStatus.currentFile && (
            <div className="p-3 bg-muted rounded-lg">
              <p className="text-xs text-muted-foreground mb-1">Обрабатывается:</p>
              <code className="text-sm break-all">{jobStatus.currentFile}</code>
            </div>
          )}

          {/* Live processed files */}
          {jobStatus.isRunning && jobStatus.processedFiles && jobStatus.processedFiles.length > 0 && (
            <div className="space-y-2">
              <p className="text-sm font-medium flex items-center gap-2">
                <FileCode className="w-4 h-4" />
                Обработанные файлы ({jobStatus.processedFiles.length})
              </p>
              <ScrollArea className="h-[200px] border rounded-lg">
                <div className="p-2 space-y-1">
                  {jobStatus.processedFiles.map((file, index) => (
                    <div 
                      key={index}
                      className={cn(
                        "flex items-center gap-2 p-2 rounded text-sm",
                        file.status === 'success' 
                          ? "bg-green-50 text-green-700 dark:bg-green-950/30 dark:text-green-400" 
                          : "bg-red-50 text-red-700 dark:bg-red-950/30 dark:text-red-400"
                      )}
                    >
                      {file.status === 'success' ? (
                        <CheckCircle2 className="w-4 h-4 flex-shrink-0" />
                      ) : (
                        <XCircle className="w-4 h-4 flex-shrink-0" />
                      )}
                      <span className="truncate flex-1">
                        {file.repo}/{file.branch}/{file.filename}
                      </span>
                    </div>
                  ))}
                </div>
              </ScrollArea>
            </div>
          )}
        </CardContent>
      </Card>

      {/* Control Panel */}
      <Card>
        <CardHeader>
          <CardTitle className="flex items-center gap-2">
            <Play className="w-5 h-5" />
            Запуск обновления
          </CardTitle>
          <CardDescription>
            Выберите дату для поиска коммитов и запустите обновление документации
          </CardDescription>
        </CardHeader>
        <CardContent>
          <div className="flex items-center gap-4 flex-wrap">
            <Popover>
              <PopoverTrigger asChild>
                <Button
                  variant="outline"
                  className={cn(
                    "w-[240px] justify-start text-left font-normal",
                    !selectedDate && "text-muted-foreground"
                  )}
                >
                  <CalendarIcon className="mr-2 h-4 w-4" />
                  {selectedDate ? (
                    format(selectedDate, "PPP", { locale: ru })
                  ) : (
                    <span>Выберите дату</span>
                  )}
                </Button>
              </PopoverTrigger>
              <PopoverContent className="w-auto p-0" align="start">
                <Calendar
                  mode="single"
                  selected={selectedDate}
                  onSelect={(date) => date && setSelectedDate(date)}
                  disabled={(date) => date > new Date()}
                  initialFocus
                />
              </PopoverContent>
            </Popover>

            <Button 
              onClick={handleRunUpdate} 
              disabled={isRunning || jobStatus.isRunning}
            >
              {isRunning || jobStatus.isRunning ? (
                <Loader2 className="w-4 h-4 mr-2 animate-spin" />
              ) : (
                <Play className="w-4 h-4 mr-2" />
              )}
              Запустить
            </Button>

            <Button variant="outline" onClick={() => { fetchUpdates(); checkJobStatus(); }}>
              <RefreshCw className="w-4 h-4 mr-2" />
              Обновить
            </Button>
          </div>
        </CardContent>
      </Card>

      {/* Logs Table */}
      <Card>
        <CardHeader>
          <CardTitle className="flex items-center gap-2">
            <FileText className="w-5 h-5" />
            История обновлений
          </CardTitle>
          <CardDescription>
            Последние 50 запусков автоматического обновления документации
          </CardDescription>
        </CardHeader>
        <CardContent>
          {isLoading ? (
            <div className="flex justify-center py-8">
              <Loader2 className="w-6 h-6 animate-spin text-muted-foreground" />
            </div>
          ) : updates.length === 0 ? (
            <div className="text-center py-8 text-muted-foreground">
              Нет данных об обновлениях
            </div>
          ) : (
            <Table>
              <TableHeader>
                <TableRow>
                  <TableHead>Дата запуска</TableHead>
                  <TableHead>Файлов обработано</TableHead>
                  <TableHead>Успешно</TableHead>
                  <TableHead>Ошибки</TableHead>
                  <TableHead>Статус</TableHead>
                  <TableHead>Действия</TableHead>
                </TableRow>
              </TableHeader>
              <TableBody>
                {updates.map((update) => {
                  const details = update.details || [];
                  const isCurrentJob = update.id === currentJobId;
                  const hasProcessing = details.some(d => 
                    d.status === 'processing' || d.status === 'scanning' || d.status === 'found'
                  );
                  const hasComplete = details.some(d => d.status === 'complete');
                  const isRunningJob = hasProcessing && !hasComplete;

                  return (
                    <TableRow key={update.id} className={isCurrentJob ? "bg-muted/50" : ""}>
                      <TableCell>
                        {format(new Date(update.run_date), "dd.MM.yyyy HH:mm", { locale: ru })}
                      </TableCell>
                      <TableCell>{update.files_processed}</TableCell>
                      <TableCell>
                        <span className="flex items-center gap-1 text-green-600">
                          <CheckCircle2 className="w-4 h-4" />
                          {update.files_success}
                        </span>
                      </TableCell>
                      <TableCell>
                        <span className={cn(
                          "flex items-center gap-1",
                          update.files_error > 0 ? "text-red-600" : "text-muted-foreground"
                        )}>
                          <XCircle className="w-4 h-4" />
                          {update.files_error}
                        </span>
                      </TableCell>
                      <TableCell>
                        {isRunningJob ? (
                          <Badge variant="default" className="animate-pulse">
                            <Loader2 className="w-3 h-3 mr-1 animate-spin" />
                            В процессе
                          </Badge>
                        ) : hasComplete ? (
                          <Badge variant="secondary">Завершено</Badge>
                        ) : (
                          <Badge variant="outline">-</Badge>
                        )}
                      </TableCell>
                      <TableCell>
                        <Button 
                          variant="ghost" 
                          size="sm"
                          onClick={() => setSelectedLog(update)}
                        >
                          Подробнее
                        </Button>
                      </TableCell>
                    </TableRow>
                  );
                })}
              </TableBody>
            </Table>
          )}
        </CardContent>
      </Card>

      {/* Log Details */}
      {selectedLog && (
        <Card>
          <CardHeader>
            <div className="flex items-center justify-between">
              <CardTitle>
                Детали запуска от {format(new Date(selectedLog.run_date), "dd.MM.yyyy HH:mm", { locale: ru })}
              </CardTitle>
              <Button variant="ghost" size="sm" onClick={() => setSelectedLog(null)}>
                Закрыть
              </Button>
            </div>
          </CardHeader>
          <CardContent>
            <ScrollArea className="h-[400px]">
              {selectedLog.details && selectedLog.details.length > 0 ? (
                <div className="space-y-2">
                  {selectedLog.details
                    .filter(d => d.status === 'success' || d.status === 'error' || d.status === 'complete')
                    .map((detail, index) => (
                    <div 
                      key={index}
                      className={cn(
                        "p-3 rounded-lg border",
                        detail.status === 'success' ? "bg-green-50 border-green-200 dark:bg-green-950/20 dark:border-green-900" :
                        detail.status === 'error' ? "bg-red-50 border-red-200 dark:bg-red-950/20 dark:border-red-900" :
                        detail.status === 'complete' ? "bg-blue-50 border-blue-200 dark:bg-blue-950/20 dark:border-blue-900" :
                        "bg-muted"
                      )}
                    >
                      {detail.status === 'complete' ? (
                        <p className="text-sm font-medium">{detail.message}</p>
                      ) : (
                        <div className="flex items-start justify-between">
                          <div className="flex-1">
                            <p className="font-medium text-sm">
                              {detail.repo}/{detail.branch}/{detail.filename}
                            </p>
                            {detail.error_message && (
                              <p className="text-sm text-red-600 mt-1">{detail.error_message}</p>
                            )}
                          </div>
                          <Badge variant={detail.status === 'success' ? 'default' : 'destructive'}>
                            {detail.status === 'success' ? 'Успешно' : 'Ошибка'}
                          </Badge>
                        </div>
                      )}
                    </div>
                  ))}
                </div>
              ) : (
                <p className="text-muted-foreground text-center py-4">
                  Нет детальной информации
                </p>
              )}
            </ScrollArea>
          </CardContent>
        </Card>
      )}
    </div>
  );
};
