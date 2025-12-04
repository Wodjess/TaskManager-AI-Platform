import { useState, useEffect } from 'react';
import { useNavigate } from 'react-router-dom';
import { Card, CardContent, CardDescription, CardHeader, CardTitle } from '@/components/ui/card';
import { Button } from '@/components/ui/button';
import { Badge } from '@/components/ui/badge';
import { Calendar } from '@/components/ui/calendar';
import { Popover, PopoverContent, PopoverTrigger } from '@/components/ui/popover';
import { ScrollArea } from '@/components/ui/scroll-area';
import { Table, TableBody, TableCell, TableHead, TableHeader, TableRow } from '@/components/ui/table';
import { supabase } from '@/integrations/supabase/client';
import { useAuth } from '@/hooks/useAuth';
import { useUserRole } from '@/hooks/useUserRole';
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
  ArrowLeft,
  Loader2
} from 'lucide-react';
import { cn } from '@/lib/utils';

interface DocumentationUpdateDetail {
  repo?: string;
  branch?: string;
  filename?: string;
  status?: 'success' | 'error' | 'processing';
  error_message?: string;
  error?: string;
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
}

const AdminDocumentation = () => {
  const navigate = useNavigate();
  const { user, loading: authLoading } = useAuth();
  const { isAdmin, loading: roleLoading } = useUserRole(user);
  const { toast } = useToast();

  const [updates, setUpdates] = useState<DocumentationUpdate[]>([]);
  const [selectedDate, setSelectedDate] = useState<Date>(new Date());
  const [isLoading, setIsLoading] = useState(true);
  const [isRunning, setIsRunning] = useState(false);
  const [jobStatus, setJobStatus] = useState<JobStatus>({ isRunning: false });
  const [selectedLog, setSelectedLog] = useState<DocumentationUpdate | null>(null);

  useEffect(() => {
    if (!authLoading && !user) {
      navigate('/auth');
    }
  }, [user, authLoading, navigate]);

  useEffect(() => {
    // Only redirect after both auth and role loading are complete
    if (!authLoading && !roleLoading && user && !isAdmin) {
      navigate('/');
    }
  }, [isAdmin, authLoading, roleLoading, user, navigate]);

  useEffect(() => {
    if (!authLoading && !roleLoading && isAdmin) {
      fetchUpdates();
      checkJobStatus();
    }
  }, [isAdmin, authLoading, roleLoading]);

  // Poll for job status every 5 seconds when running
  useEffect(() => {
    if (!jobStatus.isRunning) return;
    
    const interval = setInterval(() => {
      checkJobStatus();
    }, 5000);

    return () => clearInterval(interval);
  }, [jobStatus.isRunning]);

  const fetchUpdates = async () => {
    try {
      const { data, error } = await supabase
        .from('documentation_updates')
        .select('*')
        .order('run_date', { ascending: false })
        .limit(50);

      if (error) throw error;
      
      // Transform data to match our interface
      const transformedData: DocumentationUpdate[] = (data || []).map(item => ({
        ...item,
        details: Array.isArray(item.details) ? item.details as DocumentationUpdateDetail[] : null,
      }));
      
      setUpdates(transformedData);
    } catch (error) {
      console.error('Error fetching updates:', error);
      toast({
        variant: "destructive",
        title: "Ошибка",
        description: "Не удалось загрузить логи обновлений",
      });
    } finally {
      setIsLoading(false);
    }
  };

  const checkJobStatus = async () => {
    try {
      // Check for recent running jobs (within last 30 minutes)
      const thirtyMinutesAgo = new Date(Date.now() - 30 * 60 * 1000).toISOString();
      
      const { data, error } = await supabase
        .from('documentation_updates')
        .select('*')
        .gte('created_at', thirtyMinutesAgo)
        .order('created_at', { ascending: false })
        .limit(1);

      if (error) throw error;

      if (data && data.length > 0) {
        const lastUpdate = data[0];
        const details = Array.isArray(lastUpdate.details) 
          ? (lastUpdate.details as Array<{ status?: string; filename?: string }>) 
          : [];
        
        // Check if it's a "started" entry (files_processed = 0 and no details with success/error)
        const isStillRunning = lastUpdate.files_processed === 0 && 
          (details.length === 0 || details.some((d) => d.status === 'processing'));
        
        if (isStillRunning) {
          const currentFile = details.find((d) => d.status === 'processing')?.filename;
          setJobStatus({
            isRunning: true,
            currentFile,
            progress: lastUpdate.files_success + lastUpdate.files_error,
            total: lastUpdate.files_processed || undefined,
          });
          return;
        }
      }
      
      setJobStatus({ isRunning: false });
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
        throw new Error('Failed to start documentation update');
      }

      toast({
        title: "Обновление запущено",
        description: `Поиск коммитов за ${format(selectedDate, 'dd.MM.yyyy', { locale: ru })}`,
      });

      // Start polling for status
      setTimeout(() => {
        checkJobStatus();
        fetchUpdates();
      }, 2000);
    } catch (error) {
      console.error('Error starting update:', error);
      toast({
        variant: "destructive",
        title: "Ошибка",
        description: "Не удалось запустить обновление документации",
      });
      setJobStatus({ isRunning: false });
    } finally {
      setIsRunning(false);
    }
  };

  if (authLoading || roleLoading) {
    return (
      <div className="min-h-screen flex items-center justify-center bg-background">
        <Loader2 className="w-8 h-8 animate-spin text-primary" />
      </div>
    );
  }

  if (!user || !isAdmin) {
    return null;
  }

  return (
    <div className="min-h-screen bg-background">
      <header className="border-b bg-card">
        <div className="container mx-auto px-4 py-4">
          <div className="flex items-center gap-4">
            <Button variant="ghost" size="icon" onClick={() => navigate('/')}>
              <ArrowLeft className="w-5 h-5" />
            </Button>
            <div>
              <h1 className="text-xl font-semibold">AI Технический Писатель</h1>
              <p className="text-sm text-muted-foreground">Мониторинг и управление</p>
            </div>
          </div>
        </div>
      </header>

      <main className="container mx-auto px-4 py-8 space-y-6">
        {/* Status Card */}
        <Card>
          <CardHeader>
            <CardTitle className="flex items-center gap-2">
              <Clock className="w-5 h-5" />
              Статус
            </CardTitle>
          </CardHeader>
          <CardContent>
            <div className="flex items-center gap-4">
              {jobStatus.isRunning ? (
                <>
                  <Badge variant="default" className="animate-pulse">
                    <Loader2 className="w-3 h-3 mr-1 animate-spin" />
                    Выполняется
                  </Badge>
                  {jobStatus.currentFile && (
                    <span className="text-sm text-muted-foreground">
                      Обрабатывается: <code className="bg-muted px-1 rounded">{jobStatus.currentFile}</code>
                    </span>
                  )}
                  {jobStatus.progress !== undefined && jobStatus.total !== undefined && (
                    <span className="text-sm text-muted-foreground">
                      ({jobStatus.progress}/{jobStatus.total})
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
            <div className="flex items-center gap-4">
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
                    <TableHead>Действия</TableHead>
                  </TableRow>
                </TableHeader>
                <TableBody>
                  {updates.map((update) => (
                    <TableRow key={update.id}>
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
                        <Button 
                          variant="ghost" 
                          size="sm"
                          onClick={() => setSelectedLog(update)}
                        >
                          Подробнее
                        </Button>
                      </TableCell>
                    </TableRow>
                  ))}
                </TableBody>
              </Table>
            )}
          </CardContent>
        </Card>

        {/* Log Details Dialog */}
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
                    {selectedLog.details.map((detail: any, index: number) => (
                      <div 
                        key={index}
                        className={cn(
                          "p-3 rounded-lg border",
                          detail.status === 'success' ? "bg-green-50 border-green-200 dark:bg-green-950/20 dark:border-green-900" :
                          detail.status === 'error' ? "bg-red-50 border-red-200 dark:bg-red-950/20 dark:border-red-900" :
                          "bg-muted"
                        )}
                      >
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
      </main>
    </div>
  );
};

export default AdminDocumentation;
