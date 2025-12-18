import { useState, useEffect } from 'react';
import { Button } from './ui/button';
import { Card } from './ui/card';
import { Badge } from './ui/badge';
import { Collapsible, CollapsibleContent, CollapsibleTrigger } from './ui/collapsible';
import { Popover, PopoverContent, PopoverTrigger } from './ui/popover';
import { Calendar } from './ui/calendar';
import { supabase } from '@/integrations/supabase/client';
import { toast } from './ui/use-toast';
import { Loader2, ChevronDown, ChevronUp, RefreshCw, GitCommit, CalendarIcon, MessageCircle } from 'lucide-react';
import { format } from 'date-fns';
import { ru } from 'date-fns/locale';
import { cn } from '@/lib/utils';
import { UserCommitsChat } from './UserCommitsChat';
import { useWorkspace } from '@/hooks/useWorkspace';

interface Commit {
  sha: string;
  message: string;
  repo: string;
  branch: string;
  date: string;
  author_login?: string;
  author_name?: string;
  diff?: string;
}

interface UserSummary {
  username: string;
  full_name: string;
  commits_count: number;
  repos_touched: string[];
  commits: Commit[];
  summary: string;
}

interface DailySummaryData {
  date: string;
  users: UserSummary[];
  users_without_commits: string[];
  unmatched_commits: Commit[];
  cached?: boolean;
  updated_at?: string;
}

export const DailySummary = () => {
  const [loading, setLoading] = useState(false);
  const [data, setData] = useState<DailySummaryData | null>(null);
  const [selectedDate, setSelectedDate] = useState<Date>(new Date());
  const [expandedUsers, setExpandedUsers] = useState<Set<string>>(new Set());
  const [expandedChats, setExpandedChats] = useState<Set<string>>(new Set());
  const { currentWorkspaceId, loading: workspaceLoading } = useWorkspace();

  const toggleUserExpanded = (username: string) => {
    const newExpanded = new Set(expandedUsers);
    if (newExpanded.has(username)) {
      newExpanded.delete(username);
    } else {
      newExpanded.add(username);
    }
    setExpandedUsers(newExpanded);
  };

  const toggleChatExpanded = (username: string) => {
    const newExpanded = new Set(expandedChats);
    if (newExpanded.has(username)) {
      newExpanded.delete(username);
    } else {
      newExpanded.add(username);
    }
    setExpandedChats(newExpanded);
  };

  const loadDailySummary = async (force: boolean = false) => {
    if (!currentWorkspaceId) return;
    
    setLoading(true);
    try {
      const dateStr = format(selectedDate, 'yyyy-MM-dd');
      
      // First check cache from daily_summaries table filtered by workspace
      if (!force) {
        const { data: cachedData, error: cacheError } = await supabase
          .from('daily_summaries')
          .select('summary_data, updated_at')
          .eq('date', dateStr)
          .eq('workspace_id', currentWorkspaceId)
          .maybeSingle();
        
        if (!cacheError && cachedData?.summary_data) {
          const summaryData = cachedData.summary_data as unknown as DailySummaryData;
          setData({
            ...summaryData,
            cached: true,
            updated_at: cachedData.updated_at
          });
          toast({
            title: "Суммаризация загружена",
            description: `Найдено ${summaryData.users?.length || 0} активных сотрудников (из кэша)`,
          });
          setLoading(false);
          return;
        }
      }

      const { data: result, error } = await supabase.functions.invoke('summarize-daily-work', {
        body: { date: dateStr, force, workspaceId: currentWorkspaceId }
      });

      if (error) throw error;

      setData(result);
      toast({
        title: "Суммаризация загружена",
        description: `Найдено ${result.users.length} активных сотрудников`,
      });
    } catch (error) {
      console.error('Error loading daily summary:', error);
      toast({
        title: "Ошибка",
        description: error instanceof Error ? error.message : "Не удалось загрузить суммаризацию",
        variant: "destructive",
      });
    } finally {
      setLoading(false);
    }
  };

  useEffect(() => {
    if (!workspaceLoading && currentWorkspaceId) {
      loadDailySummary(false);
    }
  }, [selectedDate, currentWorkspaceId, workspaceLoading]);

  return (
    <div className="space-y-6">
      <div className="flex items-center gap-4">
        <Popover>
          <PopoverTrigger asChild>
            <Button
              variant="outline"
              className={cn(
                "w-[280px] justify-start text-left font-normal bg-background",
                !selectedDate && "text-muted-foreground"
              )}
            >
              <CalendarIcon className="mr-2 h-4 w-4" />
              {selectedDate ? format(selectedDate, "d MMMM yyyy", { locale: ru }) : <span>Выберите дату</span>}
            </Button>
          </PopoverTrigger>
          <PopoverContent className="w-auto p-0 bg-popover border-border" align="start">
            <Calendar
              mode="single"
              selected={selectedDate}
              onSelect={(date) => date && setSelectedDate(date)}
              disabled={(date) => date > new Date()}
              initialFocus
              className={cn("p-3 pointer-events-auto")}
            />
          </PopoverContent>
        </Popover>
        <Button onClick={() => loadDailySummary(true)} disabled={loading}>
          {loading ? (
            <>
              <Loader2 className="mr-2 h-4 w-4 animate-spin" />
              Загрузка...
            </>
          ) : (
            <>
              <RefreshCw className="mr-2 h-4 w-4" />
              Обновить
            </>
          )}
        </Button>
        {data?.cached !== undefined && (
          <Badge variant={data.cached ? "secondary" : "default"}>
            {data.cached ? '📦 Из кэша' : '✨ Свежие данные'}
          </Badge>
        )}
        {data?.updated_at && (
          <span className="text-sm text-muted-foreground">
            Обновлено: {format(new Date(data.updated_at), "d MMM HH:mm", { locale: ru })}
          </span>
        )}
      </div>

      {data && (
        <div className="space-y-4">
          <div className="flex items-center justify-between">
            <h3 className="text-lg font-semibold">
              Активность за {format(new Date(data.date), 'd MMMM yyyy', { locale: ru })}
            </h3>
            <div className="flex gap-2">
              <Badge variant="outline">
                {data.users.length} активных
              </Badge>
              <Badge variant="secondary">
                {data.users_without_commits.length} без коммитов
              </Badge>
            </div>
          </div>

          {data.users.map((user) => (
            <Card key={user.username} className="p-4">
              <Collapsible
                open={expandedUsers.has(user.username)}
                onOpenChange={() => toggleUserExpanded(user.username)}
              >
                <div className="flex items-start justify-between">
                  <div className="flex-1">
                    <div className="flex items-center gap-2 mb-2">
                      <h4 className="font-semibold">{user.full_name}</h4>
                      <span className="text-sm text-muted-foreground">@{user.username}</span>
                      <Badge variant="default" className="ml-2">
                        <GitCommit className="h-3 w-3 mr-1" />
                        {user.commits_count}
                      </Badge>
                    </div>
                    
                    <div className="flex flex-wrap gap-1 mb-3">
                      {user.repos_touched.map((repo) => (
                        <Badge key={repo} variant="outline" className="text-xs">
                          {repo}
                        </Badge>
                      ))}
                    </div>

                    <p className="text-sm text-muted-foreground mb-2">
                      {user.summary}
                    </p>
                  </div>

                  <CollapsibleTrigger asChild>
                    <Button variant="ghost" size="sm" className="ml-2">
                      {expandedUsers.has(user.username) ? (
                        <ChevronUp className="h-4 w-4" />
                      ) : (
                        <ChevronDown className="h-4 w-4" />
                      )}
                    </Button>
                  </CollapsibleTrigger>
                </div>

                <CollapsibleContent className="mt-4 space-y-2">
                  <h5 className="text-sm font-semibold mb-2">Коммиты:</h5>
                  {user.commits.map((commit) => (
                    <div
                      key={commit.sha}
                      className="text-sm border-l-2 border-muted pl-3 py-1"
                    >
                      <div className="flex items-start gap-2">
                        <code className="text-xs text-muted-foreground">{commit.sha}</code>
                        <span className="text-xs text-muted-foreground">
                          {commit.repo}/{commit.branch}
                        </span>
                      </div>
                      <p className="mt-1">{commit.message.split('\n')[0]}</p>
                    </div>
                  ))}
                </CollapsibleContent>
              </Collapsible>

              <Collapsible
                open={expandedChats.has(user.username)}
                onOpenChange={() => toggleChatExpanded(user.username)}
              >
                <CollapsibleTrigger asChild>
                  <Button variant="outline" size="sm" className="mt-2 w-full">
                    <MessageCircle className="h-4 w-4 mr-2" />
                    Задать вопрос о коммитах
                  </Button>
                </CollapsibleTrigger>
                <CollapsibleContent>
                  <UserCommitsChat
                    username={user.username}
                    fullName={user.full_name}
                    date={data.date}
                    commits={user.commits.map(c => ({
                      sha: c.sha,
                      message: c.message,
                      date: c.date,
                      author: c.author_name || c.author_login || '',
                      repository: c.repo,
                      branch: c.branch,
                      diff: c.diff
                    }))}
                  />
                </CollapsibleContent>
              </Collapsible>
            </Card>
          ))}

          {data.users_without_commits.length > 0 && (
            <Card className="p-4 bg-muted/30">
              <h4 className="font-semibold mb-2">Без коммитов:</h4>
              <div className="flex flex-wrap gap-2">
                {data.users_without_commits.map((username) => (
                  <Badge key={username} variant="secondary">
                    @{username}
                  </Badge>
                ))}
              </div>
            </Card>
          )}

          {data.unmatched_commits && data.unmatched_commits.length > 0 && (
            <Card className="p-4 bg-yellow-50 dark:bg-yellow-950/20">
              <h4 className="font-semibold mb-2 text-yellow-800 dark:text-yellow-200">
                Неопознанные коммиты ({data.unmatched_commits.length}):
              </h4>
              <p className="text-sm text-muted-foreground mb-2">
                Эти коммиты не удалось сопоставить с пользователями в системе
              </p>
              <div className="space-y-1 max-h-40 overflow-y-auto">
                {data.unmatched_commits.map((commit) => (
                  <div key={commit.sha} className="text-xs text-foreground">
                    <code className="text-muted-foreground">{commit.sha}</code> by {commit.author_name || commit.author_login} - {commit.message.split('\n')[0]}
                  </div>
                ))}
              </div>
            </Card>
          )}
        </div>
      )}
    </div>
  );
};
