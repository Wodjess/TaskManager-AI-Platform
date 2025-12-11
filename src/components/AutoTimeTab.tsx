import { useState, useEffect } from "react";
import { supabase } from "@/integrations/supabase/client";
import { Button } from "@/components/ui/button";
import { Card, CardContent, CardDescription, CardHeader, CardTitle } from "@/components/ui/card";
import { Switch } from "@/components/ui/switch";
import { Input } from "@/components/ui/input";
import { Label } from "@/components/ui/label";
import { Table, TableBody, TableCell, TableHead, TableHeader, TableRow } from "@/components/ui/table";
import { useToast } from "@/hooks/use-toast";
import { CalendarIcon, Clock, Play, RefreshCw, User } from "lucide-react";
import { Calendar } from "@/components/ui/calendar";
import { Popover, PopoverContent, PopoverTrigger } from "@/components/ui/popover";
import { cn } from "@/lib/utils";
import { format } from "date-fns";
import { ru } from "date-fns/locale";

interface Profile {
  user_id: string;
  username: string | null;
  full_name: string | null;
  gitlab_username: string | null;
  auto_time_enabled: boolean;
}

interface EstimationResult {
  userId: string;
  username: string;
  status: string;
  hours?: number;
  reasoning?: string;
  commitsCount?: number;
  error?: string;
  reason?: string;
}

export function AutoTimeTab() {
  const [profiles, setProfiles] = useState<Profile[]>([]);
  const [loading, setLoading] = useState(true);
  const [running, setRunning] = useState(false);
  const [selectedDate, setSelectedDate] = useState(format(new Date(), "yyyy-MM-dd"));
  const [results, setResults] = useState<EstimationResult[]>([]);
  const [editingGitlab, setEditingGitlab] = useState<string | null>(null);
  const [gitlabValue, setGitlabValue] = useState("");
  const { toast } = useToast();

  useEffect(() => {
    fetchProfiles();
  }, []);

  const fetchProfiles = async () => {
    try {
      const { data, error } = await supabase
        .from("profiles")
        .select("user_id, username, full_name, gitlab_username, auto_time_enabled")
        .order("full_name");

      if (error) throw error;
      
      // Type assertion since the new columns might not be in generated types yet
      setProfiles((data as unknown as Profile[]) || []);
    } catch (error) {
      console.error("Error fetching profiles:", error);
      toast({
        variant: "destructive",
        title: "Ошибка",
        description: "Не удалось загрузить список сотрудников",
      });
    } finally {
      setLoading(false);
    }
  };

  const toggleAutoTime = async (userId: string, enabled: boolean) => {
    try {
      const { error } = await supabase
        .from("profiles")
        .update({ auto_time_enabled: enabled } as any)
        .eq("user_id", userId);

      if (error) throw error;

      setProfiles(prev =>
        prev.map(p =>
          p.user_id === userId ? { ...p, auto_time_enabled: enabled } : p
        )
      );

      toast({
        title: enabled ? "Авто Время включено" : "Авто Время выключено",
      });
    } catch (error) {
      console.error("Error toggling auto time:", error);
      toast({
        variant: "destructive",
        title: "Ошибка",
        description: "Не удалось изменить настройку",
      });
    }
  };

  const startEditingGitlab = (profile: Profile) => {
    setEditingGitlab(profile.user_id);
    setGitlabValue(profile.gitlab_username || "");
  };

  const saveGitlabUsername = async (userId: string) => {
    try {
      const formattedValue = gitlabValue.trim() || null;
      
      const { error } = await supabase
        .from("profiles")
        .update({ gitlab_username: formattedValue } as any)
        .eq("user_id", userId);

      if (error) throw error;

      setProfiles(prev =>
        prev.map(p =>
          p.user_id === userId ? { ...p, gitlab_username: formattedValue } : p
        )
      );

      toast({
        title: "GitLab Username сохранён",
      });
    } catch (error) {
      console.error("Error saving gitlab username:", error);
      toast({
        variant: "destructive",
        title: "Ошибка",
        description: "Не удалось сохранить GitLab Username",
      });
    } finally {
      setEditingGitlab(null);
    }
  };

  const runEstimation = async (force = false) => {
    setRunning(true);
    setResults([]);

    try {
      const { data, error } = await supabase.functions.invoke("estimate-commit-hours", {
        body: { date: selectedDate, force },
      });

      if (error) throw error;

      if (data.results) {
        setResults(data.results);
      }

      const successCount = data.results?.filter((r: EstimationResult) => r.status === "success").length || 0;
      
      toast({
        title: "Оценка завершена",
        description: `Обработано: ${successCount} сотрудников`,
      });
    } catch (error) {
      console.error("Error running estimation:", error);
      toast({
        variant: "destructive",
        title: "Ошибка",
        description: error instanceof Error ? error.message : "Не удалось запустить оценку",
      });
    } finally {
      setRunning(false);
    }
  };

  const enabledCount = profiles.filter(p => p.auto_time_enabled && p.gitlab_username).length;

  return (
    <div className="space-y-6">
      <Card>
        <CardHeader>
          <CardTitle className="flex items-center gap-2">
            <Clock className="h-5 w-5" />
            Авто Время
          </CardTitle>
          <CardDescription>
            Автоматический подсчёт рабочего времени по коммитам с использованием GPT-5.1-Codex-Max
          </CardDescription>
        </CardHeader>
        <CardContent className="space-y-4">
          <div className="flex flex-wrap items-center gap-4 p-4 bg-muted rounded-lg">
            <Popover>
              <PopoverTrigger asChild>
                <Button variant="outline" className={cn("w-[240px] justify-start text-left font-normal", !selectedDate && "text-muted-foreground")}>
                  <CalendarIcon className="mr-2 h-4 w-4" />
                  {selectedDate ? format(new Date(selectedDate), "dd MMMM yyyy", { locale: ru }) : <span>Выберите дату</span>}
                </Button>
              </PopoverTrigger>
              <PopoverContent className="w-auto p-0" align="start">
                <Calendar
                  mode="single"
                  selected={new Date(selectedDate)}
                  onSelect={date => date && setSelectedDate(format(date, "yyyy-MM-dd"))}
                  disabled={date => date > new Date()}
                  initialFocus
                  className="pointer-events-auto"
                />
              </PopoverContent>
            </Popover>
            <Button onClick={() => runEstimation(false)} disabled={running || enabledCount === 0}>
              {running ? (
                <>
                  <RefreshCw className="mr-2 h-4 w-4 animate-spin" />
                  Анализ...
                </>
              ) : (
                <>
                  <Play className="mr-2 h-4 w-4" />
                  Запустить
                </>
              )}
            </Button>
            <Button variant="outline" onClick={() => runEstimation(true)} disabled={running || enabledCount === 0}>
              <RefreshCw className="mr-2 h-4 w-4" />
              Пересчитать
            </Button>
            <span className="text-sm text-muted-foreground">
              Активных сотрудников: {enabledCount}
            </span>
          </div>

          <div className="text-sm text-muted-foreground space-y-1">
            <p>• Cron: Каждый день в 23:00</p>
            <p>• Модель: GPT-5.1-Codex-Max</p>
            <p>• Расширения: .sh, .py, .cs, .js, .jsx (без лимита) + .ts, .tsx, .json и др. (до 100 строк)</p>
          </div>
        </CardContent>
      </Card>

      <Card>
        <CardHeader>
          <CardTitle className="flex items-center gap-2">
            <User className="h-5 w-5" />
            Сотрудники
          </CardTitle>
        </CardHeader>
        <CardContent>
          {loading ? (
            <div className="flex justify-center p-8">
              <RefreshCw className="h-6 w-6 animate-spin text-muted-foreground" />
            </div>
          ) : (
            <Table>
              <TableHeader>
                <TableRow>
                  <TableHead>Сотрудник</TableHead>
                  <TableHead>GitLab Username</TableHead>
                  <TableHead className="text-center">Авто Время</TableHead>
                </TableRow>
              </TableHeader>
              <TableBody>
                {profiles.map(profile => (
                  <TableRow key={profile.user_id}>
                    <TableCell>
                      <div>
                        <div className="font-medium">{profile.full_name || "—"}</div>
                        <div className="text-sm text-muted-foreground">{profile.username || ""}</div>
                      </div>
                    </TableCell>
                    <TableCell>
                      {editingGitlab === profile.user_id ? (
                        <div className="flex items-center gap-2">
                          <Input
                            value={gitlabValue}
                            onChange={e => setGitlabValue(e.target.value)}
                            placeholder="@Username"
                            className="w-32 h-8"
                            onKeyDown={e => {
                              if (e.key === "Enter") saveGitlabUsername(profile.user_id);
                              if (e.key === "Escape") setEditingGitlab(null);
                            }}
                            autoFocus
                          />
                          <Button size="sm" variant="ghost" onClick={() => saveGitlabUsername(profile.user_id)}>
                            ✓
                          </Button>
                          <Button size="sm" variant="ghost" onClick={() => setEditingGitlab(null)}>
                            ✕
                          </Button>
                        </div>
                      ) : (
                        <span
                          className="text-muted-foreground cursor-pointer hover:text-foreground"
                          onClick={() => startEditingGitlab(profile)}
                          title="Нажмите для редактирования"
                        >
                          {profile.gitlab_username || "— (нажмите для ввода)"}
                        </span>
                      )}
                    </TableCell>
                    <TableCell className="text-center">
                      <Switch
                        checked={profile.auto_time_enabled}
                        onCheckedChange={checked => toggleAutoTime(profile.user_id, checked)}
                        disabled={!profile.gitlab_username}
                      />
                    </TableCell>
                  </TableRow>
                ))}
              </TableBody>
            </Table>
          )}
        </CardContent>
      </Card>

      {results.length > 0 && (
        <Card>
          <CardHeader>
            <CardTitle>Результаты оценки за {format(new Date(selectedDate), "dd MMMM yyyy", { locale: ru })}</CardTitle>
          </CardHeader>
          <CardContent>
            <Table>
              <TableHeader>
                <TableRow>
                  <TableHead>Сотрудник</TableHead>
                  <TableHead>Статус</TableHead>
                  <TableHead>Часы</TableHead>
                  <TableHead>Коммитов</TableHead>
                  <TableHead>Комментарий</TableHead>
                </TableRow>
              </TableHeader>
              <TableBody>
                {results.map(result => (
                  <TableRow key={result.userId}>
                    <TableCell className="font-medium">{result.username}</TableCell>
                    <TableCell>
                      <span
                        className={`inline-flex items-center px-2 py-1 rounded-full text-xs font-medium ${
                          result.status === "success"
                            ? "bg-green-100 text-green-800 dark:bg-green-900/30 dark:text-green-400"
                            : result.status === "skipped"
                            ? "bg-yellow-100 text-yellow-800 dark:bg-yellow-900/30 dark:text-yellow-400"
                            : "bg-red-100 text-red-800 dark:bg-red-900/30 dark:text-red-400"
                        }`}
                      >
                        {result.status === "success" ? "Успешно" : result.status === "skipped" ? "Пропущен" : "Ошибка"}
                      </span>
                    </TableCell>
                    <TableCell>{result.hours !== undefined ? `${result.hours}ч` : "—"}</TableCell>
                    <TableCell>{result.commitsCount ?? "—"}</TableCell>
                    <TableCell className="max-w-xs truncate">
                      {result.reasoning || result.reason || result.error || "—"}
                    </TableCell>
                  </TableRow>
                ))}
              </TableBody>
            </Table>
          </CardContent>
        </Card>
      )}
    </div>
  );
}
