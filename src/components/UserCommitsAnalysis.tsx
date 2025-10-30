import { useState, useEffect } from 'react';
import { Card, CardContent, CardDescription, CardHeader, CardTitle } from '@/components/ui/card';
import { Button } from '@/components/ui/button';
import { ScrollArea } from '@/components/ui/scroll-area';
import { Select, SelectContent, SelectItem, SelectTrigger, SelectValue } from '@/components/ui/select';
import { Label } from '@/components/ui/label';
import { supabase } from '@/integrations/supabase/client';
import { useToast } from '@/hooks/use-toast';
import { Loader2, GitBranch, FolderGit2 } from 'lucide-react';

interface Message {
  role: 'user' | 'assistant';
  content: string;
}

interface Repository {
  name: string;
  full_name: string;
}

interface Branch {
  name: string;
}

export const UserCommitsAnalysis = () => {
  const [messages, setMessages] = useState<Message[]>([]);
  const [isLoading, setIsLoading] = useState(false);
  const [isLoadingRepos, setIsLoadingRepos] = useState(false);
  const [isLoadingBranches, setIsLoadingBranches] = useState(false);
  const [repositories, setRepositories] = useState<Repository[]>([]);
  const [branches, setBranches] = useState<Branch[]>([]);
  const [selectedRepo, setSelectedRepo] = useState<string>('');
  const [selectedBranch, setSelectedBranch] = useState<string>('');
  const [showAnalysis, setShowAnalysis] = useState(false);
  const { toast } = useToast();

  useEffect(() => {
    fetchRepositories();
  }, []);

  useEffect(() => {
    if (selectedRepo) {
      fetchBranches(selectedRepo);
    } else {
      setBranches([]);
      setSelectedBranch('');
    }
  }, [selectedRepo]);


  const fetchRepositories = async () => {
    setIsLoadingRepos(true);
    try {
      const { data, error } = await supabase.functions.invoke('get-org-repositories', {
        body: { org: 'The-BM-AI' },
      });

      if (error) throw error;

      if (data.error) {
        toast({
          variant: 'destructive',
          title: 'Ошибка',
          description: data.error,
        });
        return;
      }

      setRepositories(data.repositories || []);
    } catch (error) {
      console.error('Error fetching repositories:', error);
      toast({
        variant: 'destructive',
        title: 'Ошибка',
        description: 'Не удалось загрузить репозитории',
      });
    } finally {
      setIsLoadingRepos(false);
    }
  };

  const fetchBranches = async (repo: string) => {
    setIsLoadingBranches(true);
    try {
      const { data, error } = await supabase.functions.invoke('get-github-branches', {
        body: { repo },
      });

      if (error) throw error;

      if (data.error) {
        toast({
          variant: 'destructive',
          title: 'Ошибка',
          description: data.error,
        });
        return;
      }

      setBranches(data.branches || []);
      if (data.branches && data.branches.length > 0) {
        setSelectedBranch(data.branches[0].name);
      }
    } catch (error) {
      console.error('Error fetching branches:', error);
      toast({
        variant: 'destructive',
        title: 'Ошибка',
        description: 'Не удалось загрузить ветки',
      });
    } finally {
      setIsLoadingBranches(false);
    }
  };

  const analyzeBranchCommits = async () => {
    if (!selectedRepo || !selectedBranch) {
      toast({
        variant: 'destructive',
        title: 'Ошибка',
        description: 'Выберите репозиторий и ветку',
      });
      return;
    }

    setShowAnalysis(true);
    setMessages([]);
    setIsLoading(true);

    try {
      const { data, error } = await supabase.functions.invoke('analyze-user-commits', {
        body: { 
          repo: selectedRepo,
          branch: selectedBranch,
          timezoneOffsetMinutes: new Date().getTimezoneOffset(),
        },
      });

      if (error) throw error;

      if (data.error) {
        toast({
          variant: 'destructive',
          title: 'Ошибка',
          description: data.error,
        });
        return;
      }

      setMessages([
        {
          role: 'user',
          content: `Проанализировать все коммиты за сегодня в репозитории ${selectedRepo}, ветка ${selectedBranch}`,
        },
        {
          role: 'assistant',
          content: data.analysis,
        },
      ]);
    } catch (error) {
      console.error('Error analyzing commits:', error);
      toast({
        variant: 'destructive',
        title: 'Ошибка',
        description: 'Не удалось проанализировать коммиты',
      });
    } finally {
      setIsLoading(false);
    }
  };


  return (
    <div className="space-y-6">
      <Card>
        <CardHeader>
          <CardTitle className="flex items-center gap-2">
            <FolderGit2 className="w-5 h-5" />
            Что сделали?
          </CardTitle>
          <CardDescription>
            Выберите репозиторий и ветку для анализа всех коммитов за сегодня
          </CardDescription>
        </CardHeader>
        <CardContent className="space-y-4">
          <div className="grid grid-cols-1 md:grid-cols-2 gap-4">
            <div className="space-y-2">
              <Label htmlFor="repository">Репозиторий</Label>
              <Select
                value={selectedRepo}
                onValueChange={setSelectedRepo}
                disabled={isLoadingRepos}
              >
                <SelectTrigger id="repository">
                  <SelectValue placeholder="Выберите репозиторий" />
                </SelectTrigger>
                <SelectContent>
                  {repositories.map((repo) => (
                    <SelectItem key={repo.full_name} value={repo.full_name}>
                      {repo.name}
                    </SelectItem>
                  ))}
                </SelectContent>
              </Select>
            </div>

            <div className="space-y-2">
              <Label htmlFor="branch" className="flex items-center gap-2">
                <GitBranch className="w-4 h-4" />
                Ветка
              </Label>
              <Select
                value={selectedBranch}
                onValueChange={setSelectedBranch}
                disabled={!selectedRepo || isLoadingBranches}
              >
                <SelectTrigger id="branch">
                  <SelectValue placeholder="Выберите ветку" />
                </SelectTrigger>
                <SelectContent>
                  {branches.map((branch) => (
                    <SelectItem key={branch.name} value={branch.name}>
                      {branch.name}
                    </SelectItem>
                  ))}
                </SelectContent>
              </Select>
            </div>
          </div>

          <Button 
            onClick={analyzeBranchCommits}
            disabled={!selectedRepo || !selectedBranch || isLoading}
            className="w-full"
          >
            {isLoading ? (
              <>
                <Loader2 className="w-4 h-4 mr-2 animate-spin" />
                Анализирую...
              </>
            ) : (
              'Проанализировать коммиты'
            )}
          </Button>
        </CardContent>
      </Card>

      {showAnalysis && (
        <Card>
          <CardHeader>
            <CardTitle>Анализ коммитов</CardTitle>
            <CardDescription>
              {selectedRepo} / {selectedBranch}
            </CardDescription>
          </CardHeader>
          <CardContent>
            <ScrollArea className="h-[600px] pr-4">
              {isLoading ? (
                <div className="flex items-center justify-center py-12">
                  <Loader2 className="w-8 h-8 animate-spin text-primary" />
                  <p className="ml-4 text-muted-foreground">Анализирую коммиты...</p>
                </div>
              ) : (
                <div className="space-y-4">
                  {messages.map((message, index) => (
                    <div
                      key={index}
                      className={`p-4 rounded-lg ${
                        message.role === 'user'
                          ? 'bg-primary/10 ml-12'
                          : 'bg-muted mr-12'
                      }`}
                    >
                      <div className="font-semibold mb-2">
                        {message.role === 'user' ? 'Запрос' : 'GPT-5 Анализ'}
                      </div>
                      <div className="whitespace-pre-wrap">{message.content}</div>
                    </div>
                  ))}
                </div>
              )}
            </ScrollArea>
          </CardContent>
        </Card>
      )}
    </div>
  );
};
