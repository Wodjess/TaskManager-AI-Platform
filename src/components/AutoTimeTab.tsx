import { useState, useEffect } from "react";
import { supabase } from "@/integrations/supabase/client";
import { Button } from "@/components/ui/button";
import { Card, CardContent, CardDescription, CardHeader, CardTitle } from "@/components/ui/card";
import { Switch } from "@/components/ui/switch";
import { Input } from "@/components/ui/input";
import { Label } from "@/components/ui/label";
import { Table, TableBody, TableCell, TableHead, TableHeader, TableRow } from "@/components/ui/table";
import { useToast } from "@/hooks/use-toast";
import { Calendar, Clock, Play, RefreshCw, User } from "lucide-react";
import { format } from "date-fns";
import { ru } from "date-fns/locale";

interface Profile {
  user_id: string;
  username: string | null;
  full_name: string | null;
  github_username: string | null;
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
  const { toast } = useToast();

  useEffect(() => {
    fetchProfiles();
  }, []);

  const fetchProfiles = async () => {
    try {
      const { data, error } = await supabase
        .from("profiles")
        .select("user_id, username, full_name, github_username, auto_time_enabled")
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

  const updateGithubUsername = async (userId: string, githubUsername: string) => {
    try {
      const { error } = await supabase
        .from("profiles")
        .update({ github_username: githubUsername } as any)
        .eq("user_id", userId);

      if (error) throw error;

      setProfiles(prev =>
        prev.map(p =>
          p.user_id === userId ? { ...p, github_username: githubUsername } : p
        )
      );

      toast({ title: "GitHub username сохранен" });
    } catch (error) {
      console.error("Error updating github username:", error);
      toast({
        variant: "destructive",
        title: "Ошибка",
        description: "Не удалось сохранить GitHub username",
      });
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

  const enabledCount = profiles.filter(p => p.auto_time_enabled && p.github_username).length;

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
            <div className="flex items-center gap-2">
              <Calendar className="h-4 w-4 text-muted-foreground" />
              <Input
                type="date"
                value={selectedDate}
                onChange={e => setSelectedDate(e.target.value)}
                className="w-40"
              />
            </div>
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
                  <TableHead>GitHub Username</TableHead>
                  <TableHead className="text-center">Авто Время</TableHead>
                </TableRow>
              </TableHeader>
              <TableBody>
                {profiles.map(profile => (
                  <TableRow key={profile.user_id}>
                    <TableCell>
                      <div>
                        <div className="font-medium">{profile.full_name || "—"}</div>
                        <div className="text-sm text-muted-foreground">{profile.username}</div>
                      </div>
                    </TableCell>
                    <TableCell>
                      <Input
                        placeholder="github-username"
                        value={profile.github_username || ""}
                        onChange={e => {
                          // Update local state immediately
                          setProfiles(prev =>
                            prev.map(p =>
                              p.user_id === profile.user_id
                                ? { ...p, github_username: e.target.value }
                                : p
                            )
                          );
                        }}
                        onBlur={e => {
                          if (e.target.value !== profile.github_username) {
                            updateGithubUsername(profile.user_id, e.target.value);
                          }
                        }}
                        className="max-w-[200px]"
                      />
                    </TableCell>
                    <TableCell className="text-center">
                      <Switch
                        checked={profile.auto_time_enabled}
                        onCheckedChange={checked => toggleAutoTime(profile.user_id, checked)}
                        disabled={!profile.github_username}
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
