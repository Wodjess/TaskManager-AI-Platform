import { useState, useEffect } from "react";
import { Card, CardContent, CardDescription, CardHeader, CardTitle } from "@/components/ui/card";
import { Button } from "@/components/ui/button";
import { Badge } from "@/components/ui/badge";
import { Calendar } from "@/components/ui/calendar";
import { Popover, PopoverContent, PopoverTrigger } from "@/components/ui/popover";
import { ScrollArea } from "@/components/ui/scroll-area";
import { Table, TableBody, TableCell, TableHead, TableHeader, TableRow } from "@/components/ui/table";
import { Progress } from "@/components/ui/progress";
import { Select, SelectContent, SelectItem, SelectTrigger, SelectValue } from "@/components/ui/select";
import { Switch } from "@/components/ui/switch";
import { Label } from "@/components/ui/label";
import { supabase } from "@/integrations/supabase/client";
import { useToast } from "@/hooks/use-toast";
import { useWorkspace } from "@/hooks/useWorkspace";
import { format, addDays } from "date-fns";
import { ru } from "date-fns/locale";
import { CalendarIcon, Play, RefreshCw, FileText, CheckCircle2, XCircle, Clock, Loader2, FileCode, Timer, StopCircle, Settings, Zap } from "lucide-react";
import { cn } from "@/lib/utils";

interface DocumentationUpdateDetail {
  repo?: string;
  branch?: string;
  filename?: string;
  status?: "success" | "error" | "processing" | "scanning" | "found" | "complete";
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
  status?: string;
  total_files?: number;
  current_file?: string;
}
interface QueueItem {
  id: string;
  job_id: string;
  file_path: string;
  repo_name: string;
  branch_name: string;
  status: string;
  error_message?: string;
  created_at: string;
  started_at?: string;
  completed_at?: string;
}
interface JobStatus {
  isRunning: boolean;
  currentFile?: string;
  progress?: number;
  total?: number;
  processedFiles?: DocumentationUpdateDetail[];
  estimatedTime?: string;
}

interface AIWriterSettings {
  id: string;
  days_period: number;
  enabled: boolean;
  updated_at: string;
}

export const AIWriterTab = () => {
  const { toast } = useToast();
  const { currentWorkspaceId, loading: workspaceLoading } = useWorkspace();
  const [updates, setUpdates] = useState<DocumentationUpdate[]>([]);
  const [selectedDate, setSelectedDate] = useState<Date>(new Date());
  const [isLoading, setIsLoading] = useState(true);
  const [isRunning, setIsRunning] = useState(false);
  const [isFullScanRunning, setIsFullScanRunning] = useState(false);
  const [jobStatus, setJobStatus] = useState<JobStatus>({ isRunning: false });
  const [selectedLog, setSelectedLog] = useState<DocumentationUpdate | null>(null);
  const [currentJobId, setCurrentJobId] = useState<string | null>(null);
  const [queueItems, setQueueItems] = useState<QueueItem[]>([]);
  const [selectedDays, setSelectedDays] = useState<number>(7);
  
  // Auto-scheduling settings
  const [settings, setSettings] = useState<AIWriterSettings | null>(null);
  const [isSavingSettings, setIsSavingSettings] = useState(false);

  useEffect(() => {
    if (!currentWorkspaceId || workspaceLoading) return;
    fetchUpdates();
    checkJobStatus();
    fetchSettings();
  }, [currentWorkspaceId, workspaceLoading]);

  // Poll for job status every 10 seconds when running
  useEffect(() => {
    if (!jobStatus.isRunning && !currentJobId) return;
    const interval = setInterval(() => {
      checkJobStatus();
      fetchUpdates();
      if (currentJobId) {
        fetchQueueItems(currentJobId);
      }
    }, 10000);
    return () => clearInterval(interval);
  }, [jobStatus.isRunning, currentJobId]);
  const fetchSettings = async () => {
    if (!currentWorkspaceId) return;
    try {
      const { data, error } = await supabase
        .from("ai_writer_settings")
        .select("*")
        .eq("workspace_id", currentWorkspaceId)
        .limit(1)
        .maybeSingle();
      
      if (error) {
        console.error("Error fetching settings:", error);
        return;
      }
      
      // If no settings exist for this workspace, create default
      if (!data) {
        const { data: newSettings, error: createError } = await supabase
          .from("ai_writer_settings")
          .insert({ workspace_id: currentWorkspaceId, enabled: false, days_period: 7 })
          .select()
          .single();
        
        if (!createError && newSettings) {
          setSettings(newSettings as AIWriterSettings);
        }
        return;
      }
      
      setSettings(data as AIWriterSettings);
    } catch (error) {
      console.error("Error fetching settings:", error);
    }
  };

  const updateSettings = async (newDaysPeriod?: number, newEnabled?: boolean) => {
    if (!settings) return;
    
    setIsSavingSettings(true);
    try {
      const updates: Partial<AIWriterSettings> = {};
      if (newDaysPeriod !== undefined) updates.days_period = newDaysPeriod;
      if (newEnabled !== undefined) updates.enabled = newEnabled;

      const { data, error } = await supabase
        .from("ai_writer_settings")
        .update(updates)
        .eq("id", settings.id)
        .select()
        .single();

      if (error) throw error;
      
      if (!data) {
        throw new Error("Нет прав на изменение настроек");
      }

      setSettings(data as AIWriterSettings);
      
      toast({
        title: "Настройки сохранены",
        description: newEnabled === false 
          ? "Автозапуск отключён" 
          : `Автозапуск: каждые ${newDaysPeriod || settings.days_period} дней в 23:30`
      });
    } catch (error) {
      console.error("Error updating settings:", error);
      toast({
        variant: "destructive",
        title: "Ошибка",
        description: error instanceof Error ? error.message : "Не удалось сохранить настройки"
      });
    } finally {
      setIsSavingSettings(false);
    }
  };

  const fetchUpdates = async () => {
    if (!currentWorkspaceId) return;
    try {
      const { data, error } = await supabase
        .from("documentation_updates")
        .select("*")
        .eq("workspace_id", currentWorkspaceId)
        .order("run_date", { ascending: false })
        .limit(50);
      
      if (error) throw error;
      
      const transformedData: DocumentationUpdate[] = (data || []).map(item => ({
        ...item,
        details: Array.isArray(item.details) ? item.details as DocumentationUpdateDetail[] : null
      }));
      setUpdates(transformedData);
    } catch (error) {
      console.error("Error fetching updates:", error);
    } finally {
      setIsLoading(false);
    }
  };
  const fetchQueueItems = async (jobId: string) => {
    if (!currentWorkspaceId) return;
    try {
      const {
        data,
        error
      } = await supabase.from("documentation_queue").select("*").eq("job_id", jobId).eq("workspace_id", currentWorkspaceId).order("created_at", {
        ascending: true
      });
      if (error) throw error;
      setQueueItems(data as QueueItem[] || []);
    } catch (error) {
      console.error("Error fetching queue items:", error);
    }
  };
  const checkJobStatus = async () => {
    if (!currentWorkspaceId) return;
    try {
      // Check for processing jobs - filter by workspace
      const {
        data,
        error
      } = await supabase.from("documentation_updates").select("*").eq("workspace_id", currentWorkspaceId).in("status", ["processing", "scanning"]).order("created_at", {
        ascending: false
      }).limit(1);
      if (error) throw error;
      if (data && data.length > 0) {
        const lastUpdate = data[0];
        setCurrentJobId(lastUpdate.id);

        // Fetch queue items for this job
        const {
          data: queue
        } = await supabase.from("documentation_queue").select("*").eq("job_id", lastUpdate.id);
        const queueData = queue as QueueItem[] || [];
        setQueueItems(queueData);
        const pendingCount = queueData.filter(q => q.status === "pending").length;
        const processingCount = queueData.filter(q => q.status === "processing").length;
        const successCount = queueData.filter(q => q.status === "success").length;
        const errorCount = queueData.filter(q => q.status === "error").length;
        const totalProcessed = successCount + errorCount;
        const totalFiles = queueData.length;

        // Estimate remaining time (2 min per file)
        const remainingFiles = pendingCount + processingCount;
        const remainingMinutes = remainingFiles * 2;
        const hours = Math.floor(remainingMinutes / 60);
        const minutes = remainingMinutes % 60;
        const estimatedTime = hours > 0 ? `~${hours}ч ${minutes}мин` : `~${minutes}мин`;
        const currentFile = lastUpdate.current_file || queueData.find(q => q.status === "processing")?.file_path;
        const processedFiles = queueData.filter(q => q.status === "success" || q.status === "error").map(q => ({
          repo: q.repo_name,
          branch: q.branch_name,
          filename: q.file_path,
          status: q.status as "success" | "error",
          error_message: q.error_message
        }));
        setJobStatus({
          isRunning: true,
          currentFile,
          progress: totalProcessed,
          total: totalFiles,
          processedFiles,
          estimatedTime
        });
        return;
      }
      setJobStatus({
        isRunning: false
      });
      setCurrentJobId(null);
      setQueueItems([]);
    } catch (error) {
      console.error("Error checking job status:", error);
    }
  };
  const [isCancelling, setIsCancelling] = useState(false);
  const handleRunUpdate = async () => {
    setIsRunning(true);
    setJobStatus({
      isRunning: true
    });
    try {
      const {
        data: {
          session
        }
      } = await supabase.auth.getSession();
      if (!session) throw new Error("Не авторизован");
      const dateStr = format(selectedDate, "yyyy-MM-dd");
      const response = await fetch(`https://jlqkeaggabfuqzskadto.supabase.co/functions/v1/update-documentation`, {
        method: "POST",
        headers: {
          "Content-Type": "application/json",
          Authorization: `Bearer ${session.access_token}`
        },
        body: JSON.stringify({
          date: dateStr,
          days: selectedDays
        })
      });
      if (!response.ok) {
        const errorData = await response.json().catch(() => ({}));
        throw new Error(errorData.error || "Failed to start documentation update");
      }
      const result = await response.json();
      if (result.job_id) {
        setCurrentJobId(result.job_id);
        fetchQueueItems(result.job_id);
      }
      toast({
        title: "Обновление запущено",
        description: result.message || `Поиск коммитов за ${selectedDays === 1 ? format(selectedDate, "dd.MM.yyyy", { locale: ru }) : `последние ${selectedDays} дней`}`
      });
      setTimeout(() => {
        checkJobStatus();
        fetchUpdates();
      }, 1000);
    } catch (error) {
      console.error("Error starting update:", error);
      toast({
        variant: "destructive",
        title: "Ошибка",
        description: error instanceof Error ? error.message : "Не удалось запустить обновление документации"
      });
      setJobStatus({
        isRunning: false
      });
      setCurrentJobId(null);
    } finally {
      setIsRunning(false);
    }
  };
  const handleCancelJob = async () => {
    if (!currentJobId && !jobStatus.isRunning) return;
    setIsCancelling(true);
    try {
      // Delete all pending and processing items from queue
      const {
        error: deleteQueueError
      } = await supabase.from("documentation_queue").delete().in("status", ["pending", "processing"]);
      if (deleteQueueError) {
        console.error("Error deleting queue items:", deleteQueueError);
      }

      // Update all running jobs to cancelled
      const {
        error: updateJobError
      } = await supabase.from("documentation_updates").update({
        status: "cancelled"
      }).in("status", ["processing", "scanning"]);
      if (updateJobError) {
        console.error("Error updating job status:", updateJobError);
      }
      toast({
        title: "AI писатель остановлен",
        description: "Все задачи в очереди удалены. Cron job продолжает работать, но очередь пуста."
      });
      setJobStatus({
        isRunning: false
      });
      setCurrentJobId(null);
      setQueueItems([]);
      fetchUpdates();
    } catch (error) {
      console.error("Error cancelling job:", error);
      toast({
        variant: "destructive",
        title: "Ошибка",
        description: "Не удалось отменить задачу"
      });
    } finally {
      setIsCancelling(false);
    }
  };

  const handleFullProjectScan = async () => {
    setIsFullScanRunning(true);
    try {
      const { data: { session } } = await supabase.auth.getSession();
      if (!session) throw new Error("Не авторизован");

      const response = await fetch(`https://jlqkeaggabfuqzskadto.supabase.co/functions/v1/full-project-documentation`, {
        method: "POST",
        headers: {
          "Content-Type": "application/json",
          Authorization: `Bearer ${session.access_token}`
        },
        body: JSON.stringify({})
      });

      if (!response.ok) {
        const errorData = await response.json().catch(() => ({}));
        throw new Error(errorData.error || "Failed to start full project scan");
      }

      const result = await response.json();
      if (result.job_id) {
        setCurrentJobId(result.job_id);
        fetchQueueItems(result.job_id);
      }

      toast({
        title: "Полное сканирование запущено",
        description: "Анализируются все файлы всех репозиториев. Это может занять несколько часов."
      });

      setTimeout(() => {
        checkJobStatus();
        fetchUpdates();
      }, 1000);
    } catch (error) {
      console.error("Error starting full scan:", error);
      toast({
        variant: "destructive",
        title: "Ошибка",
        description: error instanceof Error ? error.message : "Не удалось запустить полное сканирование"
      });
    } finally {
      setIsFullScanRunning(false);
    }
  };

  const progressPercent = jobStatus.total && jobStatus.progress !== undefined ? Math.round(jobStatus.progress / jobStatus.total * 100) : 0;
  const pendingInQueue = queueItems.filter(q => q.status === "pending").length;
  const processingInQueue = queueItems.filter(q => q.status === "processing").length;
  // Calculate next run date based on settings
  const getNextRunDate = () => {
    if (!settings?.enabled) return null;
    const now = new Date();
    const today = new Date(now.getFullYear(), now.getMonth(), now.getDate());
    // Find the next run based on day interval
    const daysSinceEpoch = Math.floor(today.getTime() / (1000 * 60 * 60 * 24));
    const daysUntilNext = settings.days_period - (daysSinceEpoch % settings.days_period);
    const nextRun = addDays(today, daysUntilNext === settings.days_period ? 0 : daysUntilNext);
    nextRun.setHours(23, 30, 0, 0);
    if (nextRun <= now) {
      return addDays(nextRun, settings.days_period);
    }
    return nextRun;
  };

  const nextRunDate = getNextRunDate();

  return (
    <div className="space-y-6">
      {/* Auto-scheduling Settings Card */}
      <Card>
        <CardHeader>
          <CardTitle className="flex items-center gap-2">
            <Settings className="w-5 h-5" />
            Автозапуск
          </CardTitle>
          <CardDescription>
            Настройка автоматического запуска AI Writer по расписанию (cron job в 23:30)
          </CardDescription>
        </CardHeader>
        <CardContent className="space-y-4">
          {settings ? (
            <div className="flex flex-col gap-4">
              <div className="flex items-center justify-between">
                <div className="flex items-center gap-3">
                  <Switch
                    id="auto-enabled"
                    checked={settings.enabled}
                    onCheckedChange={(checked) => updateSettings(undefined, checked)}
                    disabled={isSavingSettings}
                  />
                  <Label htmlFor="auto-enabled" className="font-medium">
                    {settings.enabled ? "Включён" : "Отключён"}
                  </Label>
                </div>
                
                <div className="flex items-center gap-2">
                  <Label className="text-muted-foreground">Период:</Label>
                  <Select
                    value={String(settings.days_period)}
                    onValueChange={(value) => updateSettings(Number(value), undefined)}
                    disabled={isSavingSettings || !settings.enabled}
                  >
                    <SelectTrigger className="w-[120px]">
                      <SelectValue />
                    </SelectTrigger>
                    <SelectContent>
                      <SelectItem value="1">1 день</SelectItem>
                      <SelectItem value="3">3 дня</SelectItem>
                      <SelectItem value="7">7 дней</SelectItem>
                    </SelectContent>
                  </Select>
                </div>
              </div>
              
              
              {isSavingSettings && (
                <div className="flex items-center gap-2 text-sm text-muted-foreground">
                  <Loader2 className="w-3 h-3 animate-spin" />
                  Сохранение...
                </div>
              )}
            </div>
          ) : (
            <div className="flex items-center gap-2 text-muted-foreground">
              <Loader2 className="w-4 h-4 animate-spin" />
              Загрузка настроек...
            </div>
          )}
        </CardContent>
      </Card>

      {/* Status Card */}
      <Card>
        <CardHeader>
          <CardTitle className="flex items-center gap-2">
            <Clock className="w-5 h-5" />
            Статус
          </CardTitle>
        </CardHeader>
        <CardContent className="space-y-4">
          <div className="flex items-center gap-4 flex-wrap">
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
                {jobStatus.estimatedTime && (
                  <Badge variant="outline" className="gap-1">
                    <Timer className="w-3 h-3" />
                    {jobStatus.estimatedTime}
                  </Badge>
                )}
              </>
            ) : (
              <Badge variant="secondary">
                <CheckCircle2 className="w-3 h-3 mr-1" />
                Ожидание
              </Badge>
            )}
          </div>

          {/* Queue info */}
          {jobStatus.isRunning && queueItems.length > 0 && (
            <div className="flex gap-4 text-sm">
              <span className="text-muted-foreground">
                В очереди: <strong>{pendingInQueue}</strong>
              </span>
              {processingInQueue > 0 && (
                <span className="text-blue-600">
                  Обрабатывается: <strong>{processingInQueue}</strong>
                </span>
              )}
            </div>
          )}

          {/* Progress bar */}
          {jobStatus.isRunning && jobStatus.total !== undefined && jobStatus.total > 0 && (
            <div className="space-y-2">
              <Progress value={progressPercent} className="h-2" />
              <p className="text-xs text-muted-foreground">
                Прогресс: {progressPercent}% • Cron запускается каждые 2 минуты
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
                        file.status === "success"
                          ? "bg-green-50 text-green-700 dark:bg-green-950/30 dark:text-green-400"
                          : "bg-red-50 text-red-700 dark:bg-red-950/30 dark:text-red-400"
                      )}
                    >
                      {file.status === "success" ? (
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
            Выберите дату и период для поиска коммитов. Файлы обрабатываются по очереди (1 файл каждые 2 мин).
          </CardDescription>
        </CardHeader>
        <CardContent>
          <div className="flex items-center gap-4 flex-wrap">
            <Popover>
              <PopoverTrigger asChild>
                <Button variant="outline" className={cn("w-[240px] justify-start text-left font-normal", !selectedDate && "text-muted-foreground")}>
                  <CalendarIcon className="mr-2 h-4 w-4" />
                  {selectedDate ? format(selectedDate, "PPP", {
                  locale: ru
                }) : <span>Выберите дату</span>}
                </Button>
              </PopoverTrigger>
              <PopoverContent className="w-auto p-0" align="start">
                <Calendar mode="single" selected={selectedDate} onSelect={date => date && setSelectedDate(date)} disabled={date => date > new Date()} initialFocus />
              </PopoverContent>
            </Popover>

            <Select value={String(selectedDays)} onValueChange={(value) => setSelectedDays(Number(value))}>
              <SelectTrigger className="w-[140px]">
                <SelectValue />
              </SelectTrigger>
              <SelectContent>
                <SelectItem value="1">1 день</SelectItem>
                <SelectItem value="3">3 дня</SelectItem>
                <SelectItem value="7">7 дней</SelectItem>
              </SelectContent>
            </Select>

            <Button onClick={handleRunUpdate} disabled={isRunning || jobStatus.isRunning || isFullScanRunning}>
              {isRunning || jobStatus.isRunning ? <Loader2 className="w-4 h-4 mr-2 animate-spin" /> : <Play className="w-4 h-4 mr-2" />}
              Запустить
            </Button>

            <Button 
              variant="destructive" 
              onClick={handleFullProjectScan} 
              disabled={isRunning || jobStatus.isRunning || isFullScanRunning}
              className="bg-red-600 hover:bg-red-700"
            >
              {isFullScanRunning ? <Loader2 className="w-4 h-4 mr-2 animate-spin" /> : <Zap className="w-4 h-4 mr-2" />}
              Сделать документацию всего проекта
            </Button>

            {jobStatus.isRunning && <Button variant="destructive" onClick={handleCancelJob} disabled={isCancelling}>
                {isCancelling ? <Loader2 className="w-4 h-4 mr-2 animate-spin" /> : <StopCircle className="w-4 h-4 mr-2" />}
                Отменить
              </Button>}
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
          <CardDescription>Последние 50 запусков автоматического обновления документации</CardDescription>
        </CardHeader>
        <CardContent>
          {isLoading ? <div className="flex justify-center py-8">
              <Loader2 className="w-6 h-6 animate-spin text-muted-foreground" />
            </div> : updates.length === 0 ? <div className="text-center py-8 text-muted-foreground">Нет данных об обновлениях</div> : <Table>
              <TableHeader>
                <TableRow>
                  <TableHead>Дата запуска</TableHead>
                  <TableHead>Файлов</TableHead>
                  <TableHead>Успешно</TableHead>
                  <TableHead>Ошибки</TableHead>
                  <TableHead>Статус</TableHead>
                  <TableHead>Действия</TableHead>
                </TableRow>
              </TableHeader>
              <TableBody>
                {updates.map(update => {
              const isCurrentJob = update.id === currentJobId;
              const isProcessing = update.status === "processing" || update.status === "scanning";
              const isComplete = update.status === "complete";
              return <TableRow key={update.id} className={isCurrentJob ? "bg-muted/50" : ""}>
                      <TableCell>{format(new Date(update.run_date), "dd.MM.yyyy HH:mm", {
                    locale: ru
                  })}</TableCell>
                      <TableCell>{update.files_processed || update.total_files || 0}</TableCell>
                      <TableCell>
                        <span className="flex items-center gap-1 text-green-600">
                          <CheckCircle2 className="w-4 h-4" />
                          {update.files_success}
                        </span>
                      </TableCell>
                      <TableCell>
                        <span className={cn("flex items-center gap-1", update.files_error > 0 ? "text-red-600" : "text-muted-foreground")}>
                          <XCircle className="w-4 h-4" />
                          {update.files_error}
                        </span>
                      </TableCell>
                      <TableCell>
                        {isProcessing ? <Badge variant="default" className="animate-pulse">
                            <Loader2 className="w-3 h-3 mr-1 animate-spin" />В процессе
                          </Badge> : isComplete ? <Badge variant="secondary">Завершено</Badge> : update.status === "error" ? <Badge variant="destructive">Ошибка</Badge> : <Badge variant="outline">-</Badge>}
                      </TableCell>
                      <TableCell>
                        <Button variant="ghost" size="sm" onClick={() => setSelectedLog(update)}>
                          Подробнее
                        </Button>
                      </TableCell>
                    </TableRow>;
            })}
              </TableBody>
            </Table>}
        </CardContent>
      </Card>

      {/* Log Details */}
      {selectedLog && <Card>
          <CardHeader>
            <div className="flex items-center justify-between">
              <CardTitle>
                Детали запуска от {format(new Date(selectedLog.run_date), "dd.MM.yyyy HH:mm", {
              locale: ru
            })}
              </CardTitle>
              <Button variant="ghost" size="sm" onClick={() => setSelectedLog(null)}>
                Закрыть
              </Button>
            </div>
          </CardHeader>
          <CardContent>
            <ScrollArea className="h-[400px]">
              {selectedLog.details && selectedLog.details.length > 0 ? <div className="space-y-2">
                  {selectedLog.details.filter(d => d.status === "success" || d.status === "error" || d.status === "complete" || d.status === "found").map((detail, index) => <div key={index} className={cn("p-3 rounded-lg", detail.status === "success" && "bg-green-50 dark:bg-green-950/30", detail.status === "error" && "bg-red-50 dark:bg-red-950/30", (detail.status === "complete" || detail.status === "found") && "bg-blue-50 dark:bg-blue-950/30")}>
                        {detail.status === "complete" || detail.status === "found" ? <div className="flex items-center gap-2">
                            <CheckCircle2 className="w-4 h-4 text-blue-600" />
                            <span className="text-gray-900 dark:text-gray-100">{detail.message}</span>
                          </div> : <div className="space-y-1">
                            <div className="flex items-center gap-2">
                              {detail.status === "success" ? <CheckCircle2 className="w-4 h-4 text-green-600" /> : <XCircle className="w-4 h-4 text-red-600" />}
                              <span className="font-medium text-gray-900 dark:text-gray-100">
                                {detail.repo}/{detail.branch}/{detail.filename}
                              </span>
                            </div>
                            {detail.error_message && <p className="text-sm text-red-600 ml-6">{detail.error_message}</p>}
                          </div>}
                      </div>)}
                </div> : <div className="text-center py-8 text-muted-foreground">Нет подробных данных</div>}
            </ScrollArea>
          </CardContent>
        </Card>}
    </div>
  );
};