import { useState, useEffect } from 'react';
import { Card, CardContent, CardDescription, CardHeader, CardTitle } from '@/components/ui/card';
import { Table, TableBody, TableCell, TableHead, TableHeader, TableRow } from '@/components/ui/table';
import { Input } from '@/components/ui/input';
import { Button } from '@/components/ui/button';
import { Badge } from '@/components/ui/badge';
import { supabase } from '@/integrations/supabase/client';
import { useToast } from '@/hooks/use-toast';
import { Save, RefreshCw, Cpu, Coins } from 'lucide-react';

interface ModelSetting {
  id: string;
  action_key: string;
  action_name: string;
  model_name: string;
  api_endpoint: string;
  updated_at: string;
}

interface TokenUsageSummary {
  action_key: string;
  model_name: string;
  total_prompt_tokens: number;
  total_completion_tokens: number;
  total_tokens: number;
  request_count: number;
}

export const ModelsTab = () => {
  const [models, setModels] = useState<ModelSetting[]>([]);
  const [editedModels, setEditedModels] = useState<Record<string, string>>({});
  const [tokenUsage, setTokenUsage] = useState<TokenUsageSummary[]>([]);
  const [isLoading, setIsLoading] = useState(true);
  const [isSaving, setIsSaving] = useState<string | null>(null);
  const { toast } = useToast();

  useEffect(() => {
    fetchModels();
    fetchTokenUsage();
  }, []);

  const fetchModels = async () => {
    try {
      const { data, error } = await supabase
        .from('ai_model_settings')
        .select('*')
        .order('action_name');

      if (error) throw error;
      setModels(data || []);
    } catch (error) {
      console.error('Error fetching models:', error);
      toast({
        variant: 'destructive',
        title: 'Ошибка',
        description: 'Не удалось загрузить настройки моделей',
      });
    } finally {
      setIsLoading(false);
    }
  };

  const fetchTokenUsage = async () => {
    try {
      // Get current month's first and last day
      const now = new Date();
      const firstDay = new Date(now.getFullYear(), now.getMonth(), 1).toISOString();
      const lastDay = new Date(now.getFullYear(), now.getMonth() + 1, 0, 23, 59, 59).toISOString();

      const { data, error } = await supabase
        .from('token_usage_logs')
        .select('action_key, model_name, prompt_tokens, completion_tokens, total_tokens')
        .gte('created_at', firstDay)
        .lte('created_at', lastDay);

      if (error) throw error;

      // Aggregate by action_key
      const aggregated: Record<string, TokenUsageSummary> = {};
      (data || []).forEach((log) => {
        const key = log.action_key;
        if (!aggregated[key]) {
          aggregated[key] = {
            action_key: key,
            model_name: log.model_name,
            total_prompt_tokens: 0,
            total_completion_tokens: 0,
            total_tokens: 0,
            request_count: 0,
          };
        }
        aggregated[key].total_prompt_tokens += log.prompt_tokens || 0;
        aggregated[key].total_completion_tokens += log.completion_tokens || 0;
        aggregated[key].total_tokens += log.total_tokens || 0;
        aggregated[key].request_count += 1;
      });

      setTokenUsage(Object.values(aggregated));
    } catch (error) {
      console.error('Error fetching token usage:', error);
    }
  };

  const handleModelChange = (actionKey: string, newModel: string) => {
    setEditedModels((prev) => ({
      ...prev,
      [actionKey]: newModel,
    }));
  };

  const saveModel = async (model: ModelSetting) => {
    const newModelName = editedModels[model.action_key];
    if (!newModelName || newModelName === model.model_name) {
      return;
    }

    setIsSaving(model.action_key);
    try {
      const { error } = await supabase
        .from('ai_model_settings')
        .update({ model_name: newModelName })
        .eq('id', model.id);

      if (error) throw error;

      toast({
        title: 'Сохранено',
        description: `Модель для "${model.action_name}" обновлена на ${newModelName}`,
      });

      // Clear edited state and refresh
      setEditedModels((prev) => {
        const updated = { ...prev };
        delete updated[model.action_key];
        return updated;
      });
      fetchModels();
    } catch (error) {
      console.error('Error saving model:', error);
      toast({
        variant: 'destructive',
        title: 'Ошибка',
        description: 'Не удалось сохранить настройки модели',
      });
    } finally {
      setIsSaving(null);
    }
  };

  const getTotalTokens = () => {
    return tokenUsage.reduce((sum, u) => sum + u.total_tokens, 0);
  };

  const getTotalRequests = () => {
    return tokenUsage.reduce((sum, u) => sum + u.request_count, 0);
  };

  const formatNumber = (num: number) => {
    return new Intl.NumberFormat('ru-RU').format(num);
  };

  const getModelBadgeColor = (model: string) => {
    if (model.includes('codex')) return 'bg-purple-500/20 text-purple-400 border-purple-500/30';
    if (model.includes('gpt-5')) return 'bg-blue-500/20 text-blue-400 border-blue-500/30';
    if (model.includes('gpt-4')) return 'bg-green-500/20 text-green-400 border-green-500/30';
    return 'bg-muted text-muted-foreground';
  };

  if (isLoading) {
    return (
      <div className="flex items-center justify-center py-12">
        <div className="text-center">
          <div className="animate-spin rounded-full h-8 w-8 border-b-2 border-primary mx-auto mb-4"></div>
          <p className="text-muted-foreground">Загрузка настроек моделей...</p>
        </div>
      </div>
    );
  }

  return (
    <div className="space-y-6">
      {/* Token Usage Summary */}
      <div className="grid grid-cols-1 md:grid-cols-3 gap-4">
        <Card>
          <CardHeader className="pb-2">
            <CardTitle className="text-sm font-medium flex items-center gap-2">
              <Coins className="h-4 w-4 text-yellow-500" />
              Всего токенов за месяц
            </CardTitle>
          </CardHeader>
          <CardContent>
            <div className="text-2xl font-bold">{formatNumber(getTotalTokens())}</div>
            <p className="text-xs text-muted-foreground">
              Prompt: {formatNumber(tokenUsage.reduce((s, u) => s + u.total_prompt_tokens, 0))} | 
              Completion: {formatNumber(tokenUsage.reduce((s, u) => s + u.total_completion_tokens, 0))}
            </p>
          </CardContent>
        </Card>

        <Card>
          <CardHeader className="pb-2">
            <CardTitle className="text-sm font-medium flex items-center gap-2">
              <RefreshCw className="h-4 w-4 text-blue-500" />
              Запросов за месяц
            </CardTitle>
          </CardHeader>
          <CardContent>
            <div className="text-2xl font-bold">{formatNumber(getTotalRequests())}</div>
            <p className="text-xs text-muted-foreground">
              Среднее: {getTotalRequests() > 0 ? formatNumber(Math.round(getTotalTokens() / getTotalRequests())) : 0} токенов/запрос
            </p>
          </CardContent>
        </Card>

        <Card>
          <CardHeader className="pb-2">
            <CardTitle className="text-sm font-medium flex items-center gap-2">
              <Cpu className="h-4 w-4 text-purple-500" />
              Активных моделей
            </CardTitle>
          </CardHeader>
          <CardContent>
            <div className="text-2xl font-bold">{models.length}</div>
            <p className="text-xs text-muted-foreground">
              Уникальных: {new Set(models.map(m => m.model_name)).size}
            </p>
          </CardContent>
        </Card>
      </div>

      {/* Model Settings Table */}
      <Card>
        <CardHeader>
          <CardTitle className="flex items-center gap-2">
            <Cpu className="h-5 w-5" />
            Настройки моделей
          </CardTitle>
          <CardDescription>
            Управление моделями OpenAI для различных действий в системе. Изменения применятся при следующем вызове.
          </CardDescription>
        </CardHeader>
        <CardContent>
          <Table>
            <TableHeader>
              <TableRow>
                <TableHead>Действие</TableHead>
                <TableHead>Текущая модель</TableHead>
                <TableHead>Новая модель</TableHead>
                <TableHead>Endpoint</TableHead>
                <TableHead className="w-24">Действие</TableHead>
              </TableRow>
            </TableHeader>
            <TableBody>
              {models.map((model) => (
                <TableRow key={model.id}>
                  <TableCell className="font-medium">{model.action_name}</TableCell>
                  <TableCell>
                    <Badge variant="outline" className={getModelBadgeColor(model.model_name)}>
                      {model.model_name}
                    </Badge>
                  </TableCell>
                  <TableCell>
                    <Input
                      value={editedModels[model.action_key] ?? model.model_name}
                      onChange={(e) => handleModelChange(model.action_key, e.target.value)}
                      className="max-w-[250px]"
                      placeholder="Введите имя модели"
                    />
                  </TableCell>
                  <TableCell className="text-xs text-muted-foreground max-w-[200px] truncate">
                    {model.api_endpoint.replace('https://api.openai.com', '')}
                  </TableCell>
                  <TableCell>
                    <Button
                      size="sm"
                      variant="outline"
                      onClick={() => saveModel(model)}
                      disabled={
                        isSaving === model.action_key ||
                        !editedModels[model.action_key] ||
                        editedModels[model.action_key] === model.model_name
                      }
                    >
                      {isSaving === model.action_key ? (
                        <RefreshCw className="h-4 w-4 animate-spin" />
                      ) : (
                        <Save className="h-4 w-4" />
                      )}
                    </Button>
                  </TableCell>
                </TableRow>
              ))}
            </TableBody>
          </Table>
        </CardContent>
      </Card>

      {/* Token Usage by Action */}
      {tokenUsage.length > 0 && (
        <Card>
          <CardHeader>
            <CardTitle className="flex items-center gap-2">
              <Coins className="h-5 w-5" />
              Использование токенов по действиям
            </CardTitle>
            <CardDescription>
              Статистика за текущий месяц
            </CardDescription>
          </CardHeader>
          <CardContent>
            <Table>
              <TableHeader>
                <TableRow>
                  <TableHead>Действие</TableHead>
                  <TableHead>Модель</TableHead>
                  <TableHead className="text-right">Запросов</TableHead>
                  <TableHead className="text-right">Prompt</TableHead>
                  <TableHead className="text-right">Completion</TableHead>
                  <TableHead className="text-right">Всего</TableHead>
                </TableRow>
              </TableHeader>
              <TableBody>
                {tokenUsage.sort((a, b) => b.total_tokens - a.total_tokens).map((usage) => {
                  const actionName = models.find(m => m.action_key === usage.action_key)?.action_name || usage.action_key;
                  return (
                    <TableRow key={usage.action_key}>
                      <TableCell className="font-medium">{actionName}</TableCell>
                      <TableCell>
                        <Badge variant="outline" className={getModelBadgeColor(usage.model_name)}>
                          {usage.model_name}
                        </Badge>
                      </TableCell>
                      <TableCell className="text-right">{formatNumber(usage.request_count)}</TableCell>
                      <TableCell className="text-right">{formatNumber(usage.total_prompt_tokens)}</TableCell>
                      <TableCell className="text-right">{formatNumber(usage.total_completion_tokens)}</TableCell>
                      <TableCell className="text-right font-medium">{formatNumber(usage.total_tokens)}</TableCell>
                    </TableRow>
                  );
                })}
              </TableBody>
            </Table>
          </CardContent>
        </Card>
      )}
    </div>
  );
};
