import { useState } from 'react';
import { Dialog, DialogContent, DialogDescription, DialogFooter, DialogHeader, DialogTitle } from '@/components/ui/dialog';
import { Button } from '@/components/ui/button';
import { Input } from '@/components/ui/input';
import { Label } from '@/components/ui/label';
import { ScrollArea } from '@/components/ui/scroll-area';
import { Badge } from '@/components/ui/badge';
import { useToast } from '@/hooks/use-toast';
import { supabase } from '@/integrations/supabase/client';
import { GitCommit, Loader2, CheckCircle2, XCircle, ExternalLink } from 'lucide-react';
import { format } from 'date-fns';

interface Commit {
  sha: string;
  message: string;
  author: string;
  date: string;
  url: string;
}

interface CommitSelectorProps {
  open: boolean;
  onOpenChange: (open: boolean) => void;
  taskId: string;
  taskTitle: string;
  taskDescription: string;
  onSuccess: () => void;
}

const CommitSelector = ({ open, onOpenChange, taskId, taskTitle, taskDescription, onSuccess }: CommitSelectorProps) => {
  const [repo, setRepo] = useState('');
  const [branch, setBranch] = useState('main');
  const [commits, setCommits] = useState<Commit[]>([]);
  const [selectedCommit, setSelectedCommit] = useState<string | null>(null);
  const [isLoadingCommits, setIsLoadingCommits] = useState(false);
  const [isVerifying, setIsVerifying] = useState(false);
  const [verificationResult, setVerificationResult] = useState<any>(null);
  const { toast } = useToast();

  const fetchCommits = async () => {
    if (!repo.trim()) {
      toast({
        variant: "destructive",
        title: "Ошибка",
        description: "Введите репозиторий в формате owner/repo"
      });
      return;
    }

    setIsLoadingCommits(true);
    setCommits([]);
    setSelectedCommit(null);
    setVerificationResult(null);

    try {
      const { data, error } = await supabase.functions.invoke('get-github-commits', {
        body: { repo, branch }
      });

      if (error) throw error;

      if (data.error) {
        throw new Error(data.error);
      }

      setCommits(data.commits || []);
      
      if (data.commits.length === 0) {
        toast({
          title: "Коммиты не найдены",
          description: "В этом репозитории нет коммитов"
        });
      }
    } catch (error) {
      console.error('Error fetching commits:', error);
      toast({
        variant: "destructive",
        title: "Ошибка загрузки коммитов",
        description: error instanceof Error ? error.message : "Не удалось загрузить коммиты"
      });
    } finally {
      setIsLoadingCommits(false);
    }
  };

  const verifyCommit = async () => {
    if (!selectedCommit) return;

    setIsVerifying(true);
    setVerificationResult(null);

    try {
      const { data, error } = await supabase.functions.invoke('verify-code-with-ai', {
        body: {
          repo,
          commitSha: selectedCommit,
          taskDescription: `${taskTitle}\n\n${taskDescription || 'Нет описания'}`
        }
      });

      if (error) throw error;

      if (data.error) {
        throw new Error(data.error);
      }

      setVerificationResult(data);

      if (data.passed) {
        // Update task with commit info and mark as code review passed
        const { error: updateError } = await supabase
          .from('tasks')
          .update({
            github_repo: repo,
            commit_sha: selectedCommit,
            code_review_passed: true,
            status: 'completed',
            completed_at: new Date().toISOString()
          })
          .eq('id', taskId);

        if (updateError) throw updateError;

        toast({
          title: "✅ Проверка пройдена!",
          description: "Код соответствует требованиям задачи. Задача завершена."
        });

        onSuccess();
        onOpenChange(false);
      } else {
        toast({
          variant: "destructive",
          title: "❌ Проверка не пройдена",
          description: "Код не полностью соответствует требованиям задачи"
        });
      }
    } catch (error) {
      console.error('Error verifying commit:', error);
      toast({
        variant: "destructive",
        title: "Ошибка проверки",
        description: error instanceof Error ? error.message : "Не удалось проверить код"
      });
    } finally {
      setIsVerifying(false);
    }
  };

  return (
    <Dialog open={open} onOpenChange={onOpenChange}>
      <DialogContent className="max-w-3xl max-h-[80vh]">
        <DialogHeader>
          <DialogTitle>Выберите коммит для проверки</DialogTitle>
          <DialogDescription>
            Задача: {taskTitle}
          </DialogDescription>
        </DialogHeader>

        <div className="space-y-4">
          <div className="grid grid-cols-3 gap-4">
            <div className="col-span-2">
              <Label htmlFor="repo">Репозиторий (owner/repo)</Label>
              <Input
                id="repo"
                placeholder="username/repository"
                value={repo}
                onChange={(e) => setRepo(e.target.value)}
                disabled={isLoadingCommits}
              />
            </div>
            <div>
              <Label htmlFor="branch">Ветка</Label>
              <Input
                id="branch"
                placeholder="main"
                value={branch}
                onChange={(e) => setBranch(e.target.value)}
                disabled={isLoadingCommits}
              />
            </div>
          </div>

          <Button 
            onClick={fetchCommits} 
            disabled={isLoadingCommits}
            className="w-full"
          >
            {isLoadingCommits ? (
              <>
                <Loader2 className="mr-2 h-4 w-4 animate-spin" />
                Загрузка коммитов...
              </>
            ) : (
              <>
                <GitCommit className="mr-2 h-4 w-4" />
                Загрузить коммиты
              </>
            )}
          </Button>

          {commits.length > 0 && (
            <ScrollArea className="h-[300px] border rounded-md p-4">
              <div className="space-y-2">
                {commits.map((commit) => (
                  <div
                    key={commit.sha}
                    className={`p-3 border rounded-lg cursor-pointer transition-colors ${
                      selectedCommit === commit.sha
                        ? 'border-primary bg-primary/10'
                        : 'hover:bg-muted'
                    }`}
                    onClick={() => setSelectedCommit(commit.sha)}
                  >
                    <div className="flex items-start justify-between gap-2">
                      <div className="flex-1 min-w-0">
                        <p className="font-medium text-sm truncate">{commit.message}</p>
                        <div className="flex items-center gap-2 mt-1 text-xs text-muted-foreground">
                          <span>{commit.author}</span>
                          <span>•</span>
                          <span>{format(new Date(commit.date), 'dd.MM.yyyy HH:mm')}</span>
                        </div>
                        <code className="text-xs text-muted-foreground block mt-1">
                          {commit.sha.substring(0, 7)}
                        </code>
                      </div>
                      <a
                        href={commit.url}
                        target="_blank"
                        rel="noopener noreferrer"
                        onClick={(e) => e.stopPropagation()}
                        className="text-muted-foreground hover:text-foreground"
                      >
                        <ExternalLink className="h-4 w-4" />
                      </a>
                    </div>
                  </div>
                ))}
              </div>
            </ScrollArea>
          )}

          {verificationResult && (
            <div className={`p-4 border rounded-lg ${
              verificationResult.passed ? 'border-green-500 bg-green-500/10' : 'border-red-500 bg-red-500/10'
            }`}>
              <div className="flex items-start gap-3">
                {verificationResult.passed ? (
                  <CheckCircle2 className="h-5 w-5 text-green-500 shrink-0 mt-0.5" />
                ) : (
                  <XCircle className="h-5 w-5 text-red-500 shrink-0 mt-0.5" />
                )}
                <div className="flex-1">
                  <div className="flex items-center gap-2 mb-2">
                    <h4 className="font-semibold">
                      {verificationResult.passed ? 'Проверка пройдена' : 'Проверка не пройдена'}
                    </h4>
                    <Badge variant="outline">
                      Уверенность: {verificationResult.confidence}%
                    </Badge>
                  </div>
                  <p className="text-sm mb-2">{verificationResult.feedback}</p>
                  {verificationResult.issues && verificationResult.issues.length > 0 && (
                    <div className="mt-2">
                      <p className="text-sm font-medium mb-1">Обнаруженные проблемы:</p>
                      <ul className="list-disc list-inside text-sm space-y-1">
                        {verificationResult.issues.map((issue: string, idx: number) => (
                          <li key={idx}>{issue}</li>
                        ))}
                      </ul>
                    </div>
                  )}
                </div>
              </div>
            </div>
          )}
        </div>

        <DialogFooter>
          <Button variant="outline" onClick={() => onOpenChange(false)}>
            Отмена
          </Button>
          <Button
            onClick={verifyCommit}
            disabled={!selectedCommit || isVerifying}
          >
            {isVerifying ? (
              <>
                <Loader2 className="mr-2 h-4 w-4 animate-spin" />
                Проверка кода...
              </>
            ) : (
              'Проверить код'
            )}
          </Button>
        </DialogFooter>
      </DialogContent>
    </Dialog>
  );
};

export default CommitSelector;