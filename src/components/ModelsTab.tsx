import { useState, useEffect } from "react";
import { Card, CardContent, CardDescription, CardHeader, CardTitle } from "@/components/ui/card";
import { Table, TableBody, TableCell, TableHead, TableHeader, TableRow } from "@/components/ui/table";
import { Button } from "@/components/ui/button";
import { Badge } from "@/components/ui/badge";
import { Select, SelectContent, SelectItem, SelectTrigger, SelectValue } from "@/components/ui/select";
import { Alert, AlertDescription } from "@/components/ui/alert";
import { api } from "@/integrations/api/client";
import { useToast } from "@/hooks/use-toast";
import { Save, RefreshCw, Cpu, Coins, AlertTriangle } from "lucide-react";
import { useWorkspace } from "@/hooks/useWorkspace";
interface ModelSetting {
  id: string;
  action_key: string;
  action_name: string;
  model_name: string;
  api_endpoint: string;
  api_provider: string;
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
interface ModelsTabProps {
  workspaceId?: string;
}

// Available models by provider
const OPENAI_MODELS = [{
  value: "gpt-5.1-codex-max",
  label: "gpt-5.1-codex-max",
  description: "Responses API"
}, {
  value: "gpt-5-mini",
  label: "gpt-5-mini",
  description: "Chat API"
}];
const DEEPSEEK_MODELS = [{
  value: "deepseek-chat",
  label: "deepseek-chat",
  description: "Non-thinking"
}, {
  value: "deepseek-reasoner",
  label: "deepseek-reasoner",
  description: "Thinking"
}];
const GOOGLE_MODELS = [{
  value: "gemini-3-pro-preview",
  label: "gemini-3-pro-preview",
  description: "Pro preview"
}, {
  value: "gemini-3-flash-preview",
  label: "gemini-3-flash-preview",
  description: "Flash preview"
}];
const ANTHROPIC_MODELS = [{
  value: "claude-sonnet-4-5",
  label: "Claude Sonnet 4.5",
  description: "Balanced reasoning"
}, {
  value: "claude-opus-4-5",
  label: "Claude Opus 4.5",
  description: "Highest accuracy"
}];

// Models that require Responses API (only work with OpenAI)
const CODEX_MODELS = ["gpt-5.1-codex-max"];

// Embedding model - fixed, cannot be changed
const EMBEDDING_MODEL = "text-embedding-3-large";
const EMBEDDING_ACTION_KEY = "documentation_embeddings";
const GOOGLE_ENDPOINT_TEMPLATE = "https://generativelanguage.googleapis.com/v1beta/models/{model}:generateContent";
const ANTHROPIC_ENDPOINT = "https://api.anthropic.com/v1/messages";
const OPENAI_EMBEDDINGS_ENDPOINT = "https://api.openai.com/v1/embeddings";

// Default AI actions that should exist for each workspace
const DEFAULT_ACTIONS = [{
  action_key: "daily_summary",
  action_name: "Суммаризация дня",
  default_model: "deepseek-reasoner",
  default_provider: "deepseek"
}, {
  action_key: "commits_chat",
  action_name: "Чат о коммитах",
  default_model: "deepseek-reasoner",
  default_provider: "deepseek"
}, {
  action_key: "code_verification",
  action_name: "Верификация кода задач",
  default_model: "deepseek-reasoner",
  default_provider: "deepseek"
}, {
  action_key: "continue_verification",
  action_name: "Продолжение верификации кода",
  default_model: "deepseek-reasoner",
  default_provider: "deepseek"
}, {
  action_key: "task_completion_estimation",
  action_name: "Оценка времени выполнения задачи",
  default_model: "deepseek-reasoner",
  default_provider: "deepseek"
}, {
  action_key: "task_hours_estimation",
  action_name: "Оценка задач",
  default_model: "deepseek-reasoner",
  default_provider: "deepseek"
}, {
  action_key: "commit_hours_estimation",
  action_name: "Оценка часов коммитов",
  default_model: "deepseek-reasoner",
  default_provider: "deepseek"
}, {
  action_key: "documentation_chat",
  action_name: "Чат по документации",
  default_model: "deepseek-reasoner",
  default_provider: "deepseek"
}, {
  action_key: "documentation_query_expansion",
  action_name: "Расширение запроса документации",
  default_model: "deepseek-reasoner",
  default_provider: "deepseek"
}, {
  action_key: "documentation_generation",
  action_name: "Обновление документации",
  default_model: "deepseek-reasoner",
  default_provider: "deepseek"
}, {
  action_key: "documentation_embeddings",
  action_name: "Индексация документации",
  default_model: EMBEDDING_MODEL,
  default_provider: "openai"
}, {
  action_key: "tasks_knowledge_chat",
  action_name: "База знаний задач",
  default_model: "deepseek-reasoner",
  default_provider: "deepseek"
}, {
  action_key: "task_help_chat",
  action_name: "Помощник по задаче",
  default_model: "deepseek-reasoner",
  default_provider: "deepseek"
}, {
  action_key: "creation_space",
  action_name: "Creation Space",
  default_model: "deepseek-reasoner",
  default_provider: "deepseek"
}, {
  action_key: "problem_solver",
  action_name: "Problem Solver",
  default_model: "deepseek-reasoner",
  default_provider: "deepseek"
}, {
  action_key: "file_finder",
  action_name: "AI поиск и оценка",
  default_model: "deepseek-reasoner",
  default_provider: "deepseek"
}, {
  action_key: "file_upload_verification",
  action_name: "Верификация загруженных файлов",
  default_model: "deepseek-reasoner",
  default_provider: "deepseek"
}, {
  action_key: "file_upload_estimation",
  action_name: "Оценка времени загрузки файлов",
  default_model: "deepseek-reasoner",
  default_provider: "deepseek"
}];
const getDefaultModelForProvider = (provider: string) => {
  switch (provider) {
    case "deepseek":
      return DEEPSEEK_MODELS.find(model => model.value === "deepseek-reasoner")?.value ?? DEEPSEEK_MODELS[0].value;
    case "google":
      return GOOGLE_MODELS[1]?.value ?? GOOGLE_MODELS[0].value;
    case "anthropic":
      return ANTHROPIC_MODELS[0].value;
    default:
      return OPENAI_MODELS[1]?.value ?? OPENAI_MODELS[0].value;
  }
};
const getApiEndpointForProvider = (provider: string) => {
  switch (provider) {
    case "deepseek":
      return "https://api.deepseek.com/chat/completions";
    case "google":
      return GOOGLE_ENDPOINT_TEMPLATE;
    case "anthropic":
      return ANTHROPIC_ENDPOINT;
    default:
      return "https://api.openai.com/v1/chat/completions";
  }
};
const getProviderLabel = (provider: string) => {
  switch (provider) {
    case "deepseek":
      return "DeepSeek";
    case "google":
      return "Google";
    case "anthropic":
      return "Anthropic";
    default:
      return "OpenAI";
  }
};
export const ModelsTab = ({ workspaceId }: ModelsTabProps) => {
  const [models, setModels] = useState<ModelSetting[]>([]);
  const [editedModels, setEditedModels] = useState<Record<string, {
    model_name?: string;
    api_provider?: string;
  }>>({});
  const [tokenUsage, setTokenUsage] = useState<TokenUsageSummary[]>([]);
  const [isLoading, setIsLoading] = useState(true);
  const [isSaving, setIsSaving] = useState<string | null>(null);
  const {
    toast
  } = useToast();
  const { currentWorkspaceId, loading: workspaceLoading } = useWorkspace();
  const activeWorkspaceId = workspaceId ?? currentWorkspaceId;
  const isWorkspaceLoading = workspaceId ? false : workspaceLoading;
  const [isCreatingDefaults, setIsCreatingDefaults] = useState(false);
  useEffect(() => {
    if (!isWorkspaceLoading && activeWorkspaceId) {
      setModels([]);
      setTokenUsage([]);
      setEditedModels({});
      fetchModels(activeWorkspaceId);
      fetchTokenUsage(activeWorkspaceId);
    }
  }, [activeWorkspaceId, isWorkspaceLoading]);
  const fetchModels = async (workspaceIdOverride?: string) => {
    const workspaceIdToUse = workspaceIdOverride ?? activeWorkspaceId;
    if (!workspaceIdToUse) return;
    setIsLoading(true);
    try {
      const data = await api.get<ModelSetting[]>(`/ai-model-settings?workspace_id=${workspaceIdToUse}`);
      setModels(data || []);
    } catch (error) {
      console.error("Error fetching models:", error);
      toast({
        variant: "destructive",
        title: "Ошибка",
        description: "Не удалось загрузить настройки моделей"
      });
    } finally {
      setIsLoading(false);
    }
  };
  const fetchTokenUsage = async (workspaceIdOverride?: string) => {
    const workspaceIdToUse = workspaceIdOverride ?? activeWorkspaceId;
    if (!workspaceIdToUse) return;
    try {
      const now = new Date();
      const firstDay = new Date(now.getFullYear(), now.getMonth(), 1).toISOString();
      const lastDay = new Date(now.getFullYear(), now.getMonth() + 1, 0, 23, 59, 59).toISOString();
      const data = await api.get<{
        action_key: string;
        model_name: string;
        prompt_tokens: number;
        completion_tokens: number;
        total_tokens: number;
      }[]>(`/token-usage?workspace_id=${workspaceIdToUse}&from=${firstDay}&to=${lastDay}`);
      const aggregated: Record<string, TokenUsageSummary> = {};
      (data || []).forEach(log => {
        const key = log.action_key;
        if (!aggregated[key]) {
          aggregated[key] = {
            action_key: key,
            model_name: log.model_name,
            total_prompt_tokens: 0,
            total_completion_tokens: 0,
            total_tokens: 0,
            request_count: 0
          };
        }
        aggregated[key].total_prompt_tokens += log.prompt_tokens || 0;
        aggregated[key].total_completion_tokens += log.completion_tokens || 0;
        aggregated[key].total_tokens += log.total_tokens || 0;
        aggregated[key].request_count += 1;
      });
      setTokenUsage(Object.values(aggregated));
    } catch (error) {
      console.error("Error fetching token usage:", error);
    }
  };
  const createDefaultSettings = async () => {
    if (!activeWorkspaceId) return;
    setIsCreatingDefaults(true);
    try {
      const settingsToCreate = DEFAULT_ACTIONS.map(action => ({
        workspace_id: activeWorkspaceId,
        action_key: action.action_key,
        action_name: action.action_name,
        model_name: action.default_model,
        api_provider: action.default_provider,
        api_endpoint: action.action_key === EMBEDDING_ACTION_KEY ? OPENAI_EMBEDDINGS_ENDPOINT : getApiEndpointForProvider(action.default_provider)
      }));
      await api.post("/ai-model-settings/bulk", {
        items: settingsToCreate
      });
      toast({
        title: "Успешно",
        description: "Настройки моделей по умолчанию созданы"
      });
      fetchModels();
    } catch (error) {
      console.error("Error creating default settings:", error);
      toast({
        variant: "destructive",
        title: "Ошибка",
        description: "Не удалось создать настройки моделей"
      });
    } finally {
      setIsCreatingDefaults(false);
    }
  };

  const syncMissingActions = async () => {
    if (!activeWorkspaceId) return;
    const existingKeys = new Set(models.map(m => m.action_key));
    const missingActions = DEFAULT_ACTIONS.filter(a => !existingKeys.has(a.action_key));
    
    if (missingActions.length === 0) {
      toast({
        title: "Всё актуально",
        description: "Все действия уже добавлены"
      });
      return;
    }

    setIsCreatingDefaults(true);
    try {
      const settingsToCreate = missingActions.map(action => ({
        workspace_id: activeWorkspaceId,
        action_key: action.action_key,
        action_name: action.action_name,
        model_name: action.default_model,
        api_provider: action.default_provider,
        api_endpoint: action.action_key === EMBEDDING_ACTION_KEY ? OPENAI_EMBEDDINGS_ENDPOINT : getApiEndpointForProvider(action.default_provider)
      }));
      await api.post("/ai-model-settings/bulk", {
        items: settingsToCreate
      });
      toast({
        title: "Успешно",
        description: `Добавлено ${missingActions.length} действий: ${missingActions.map(a => a.action_name).join(", ")}`
      });
      fetchModels();
    } catch (error) {
      console.error("Error syncing missing actions:", error);
      toast({
        variant: "destructive",
        title: "Ошибка",
        description: "Не удалось добавить недостающие действия"
      });
    } finally {
      setIsCreatingDefaults(false);
    }
  };

  const getMissingActionsCount = () => {
    const existingKeys = new Set(models.map(m => m.action_key));
    return DEFAULT_ACTIONS.filter(a => !existingKeys.has(a.action_key)).length;
  };
  const handleProviderChange = (actionKey: string, value: string) => {
    const currentModel = editedModels[actionKey]?.model_name || models.find(m => m.action_key === actionKey)?.model_name;
    const isCodexModel = CODEX_MODELS.includes(currentModel || "");
    const availableModels = getAvailableModels(value);
    const hasValidModel = availableModels.some(model => model.value === currentModel);

    // If switching to DeepSeek and current model is codex, auto-switch to deepseek-chat
    let newModel = editedModels[actionKey]?.model_name;
    if (value !== "openai" && isCodexModel || !hasValidModel) {
      newModel = getDefaultModelForProvider(value);
    } else if (!newModel) {
      newModel = currentModel;
    }
    setEditedModels(prev => ({
      ...prev,
      [actionKey]: {
        ...prev[actionKey],
        api_provider: value,
        ...(newModel ? {
          model_name: newModel
        } : {})
      }
    }));
  };
  const handleModelChange = (actionKey: string, value: string) => {
    setEditedModels(prev => ({
      ...prev,
      [actionKey]: {
        ...prev[actionKey],
        model_name: value
      }
    }));
  };
  const saveModel = async (model: ModelSetting) => {
    const edits = editedModels[model.action_key];
    if (!edits) return;
    const newModelName = edits.model_name ?? model.model_name;
    const newProvider = edits.api_provider ?? model.api_provider;

    // Validate: codex models only work with OpenAI
    if (newProvider !== "openai" && CODEX_MODELS.includes(newModelName)) {
      toast({
        variant: "destructive",
        title: "Ошибка",
        description: "Модели codex работают только с OpenAI"
      });
      return;
    }
    if (newModelName === model.model_name && newProvider === model.api_provider) {
      return;
    }
    setIsSaving(model.action_key);
    try {
      const updateData: any = {
        updated_at: new Date().toISOString()
      };
      if (edits.model_name) updateData.model_name = edits.model_name;
      if (edits.api_provider) {
        updateData.api_provider = edits.api_provider;
        updateData.api_endpoint = getApiEndpointForProvider(edits.api_provider);
      }
      await api.patch(`/ai-model-settings/${model.id}`, updateData);
      toast({
        title: "Сохранено",
        description: `Настройки для "${model.action_name}" обновлены`
      });
      setEditedModels(prev => {
        const updated = {
          ...prev
        };
        delete updated[model.action_key];
        return updated;
      });
      fetchModels();
    } catch (error) {
      console.error("Error saving model:", error);
      toast({
        variant: "destructive",
        title: "Ошибка",
        description: "Не удалось сохранить настройки модели"
      });
    } finally {
      setIsSaving(null);
    }
  };
  const getTotalTokens = () => tokenUsage.reduce((sum, u) => sum + u.total_tokens, 0);
  const getTotalRequests = () => tokenUsage.reduce((sum, u) => sum + u.request_count, 0);
  const formatNumber = (num: number) => new Intl.NumberFormat("ru-RU").format(num);
  const getModelBadgeColor = (model: string, provider: string) => {
    if (provider === "deepseek") return "bg-emerald-500/20 text-emerald-400 border-emerald-500/30";
    if (provider === "google") return "bg-amber-500/20 text-amber-400 border-amber-500/30";
    if (provider === "anthropic") return "bg-indigo-500/20 text-indigo-400 border-indigo-500/30";
    if (model.includes("codex")) return "bg-purple-500/20 text-purple-400 border-purple-500/30";
    return "bg-blue-500/20 text-blue-400 border-blue-500/30";
  };
  const getProviderBadgeColor = (provider: string) => {
    if (provider === "deepseek") return "bg-emerald-500/20 text-emerald-400 border-emerald-500/30";
    if (provider === "google") return "bg-amber-500/20 text-amber-400 border-amber-500/30";
    if (provider === "anthropic") return "bg-indigo-500/20 text-indigo-400 border-indigo-500/30";
    return "bg-blue-500/20 text-blue-400 border-blue-500/30";
  };
  const getAvailableModels = (provider: string) => {
    switch (provider) {
      case "deepseek":
        return DEEPSEEK_MODELS;
      case "google":
        return GOOGLE_MODELS;
      case "anthropic":
        return ANTHROPIC_MODELS;
      default:
        return OPENAI_MODELS;
    }
  };
  const hasIncompatibleSelection = (actionKey: string, currentProvider: string, currentModel: string) => {
    const editedProvider = editedModels[actionKey]?.api_provider || currentProvider;
    const editedModel = editedModels[actionKey]?.model_name || currentModel;
    return editedProvider !== "openai" && CODEX_MODELS.includes(editedModel);
  };
  if (isLoading) {
    return <div className="flex items-center justify-center py-12">
        <div className="text-center">
          <div className="animate-spin rounded-full h-8 w-8 border-b-2 border-primary mx-auto mb-4"></div>
          <p className="text-muted-foreground">Загрузка настроек моделей...</p>
        </div>
      </div>;
  }
  return <div className="space-y-6">
      {/* Info about available models */}
      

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
              Prompt: {formatNumber(tokenUsage.reduce((s, u) => s + u.total_prompt_tokens, 0))} | Completion:{" "}
              {formatNumber(tokenUsage.reduce((s, u) => s + u.total_completion_tokens, 0))}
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
              Среднее: {getTotalRequests() > 0 ? formatNumber(Math.round(getTotalTokens() / getTotalRequests())) : 0}{" "}
              токенов/запрос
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
              OpenAI: {models.filter(m => (m.api_provider || "openai") === "openai").length} | DeepSeek:{" "}
              {models.filter(m => m.api_provider === "deepseek").length} | Google:{" "}
              {models.filter(m => m.api_provider === "google").length} | Anthropic:{" "}
              {models.filter(m => m.api_provider === "anthropic").length}
            </p>
          </CardContent>
        </Card>
      </div>

      {/* Model Settings Table */}
      <Card>
        <CardHeader>
          <div className="flex items-center justify-between">
            <div>
              <CardTitle className="flex items-center gap-2">
                <Cpu className="h-5 w-5" />
                Настройки моделей
              </CardTitle>
              <CardDescription>Управление моделями для различных действий в системе</CardDescription>
            </div>
            {models.length > 0 && getMissingActionsCount() > 0 && (
              <Button 
                variant="outline" 
                size="sm" 
                onClick={syncMissingActions}
                disabled={isCreatingDefaults}
              >
                {isCreatingDefaults ? (
                  <RefreshCw className="h-4 w-4 mr-2 animate-spin" />
                ) : (
                  <Cpu className="h-4 w-4 mr-2" />
                )}
                Добавить недостающие ({getMissingActionsCount()})
              </Button>
            )}
          </div>
        </CardHeader>
        <CardContent>
          {models.length === 0 ? <div className="flex flex-col items-center justify-center py-12 text-center">
              <Cpu className="h-12 w-12 text-muted-foreground mb-4" />
              <h3 className="text-lg font-medium mb-2">Настройки моделей не найдены</h3>
              <p className="text-muted-foreground mb-4 max-w-md">
                Для этого workspace ещё не настроены AI модели. Создайте настройки по умолчанию для начала работы.
              </p>
              <Button onClick={createDefaultSettings} disabled={isCreatingDefaults}>
                {isCreatingDefaults ? <>
                    <RefreshCw className="h-4 w-4 mr-2 animate-spin" />
                    Создание...
                  </> : <>
                    <Cpu className="h-4 w-4 mr-2" />
                    Создать настройки по умолчанию
                  </>}
              </Button>
            </div> : <Table>
              <TableHeader>
                <TableRow>
                  <TableHead>Действие</TableHead>
                  <TableHead>Текущий провайдер</TableHead>
                  <TableHead>Текущая модель</TableHead>
                  <TableHead>Новый провайдер</TableHead>
                  <TableHead>Новая модель</TableHead>
                  <TableHead className="w-24">Сохранить</TableHead>
                </TableRow>
              </TableHeader>
              <TableBody>
                {models.map(model => {
              const currentProvider = editedModels[model.action_key]?.api_provider || model.api_provider || "openai";
              const currentModel = editedModels[model.action_key]?.model_name || model.model_name;
              const availableModels = getAvailableModels(currentProvider);
              const isIncompatible = hasIncompatibleSelection(model.action_key, model.api_provider || "openai", model.model_name);
              return <TableRow key={model.id} className={isIncompatible ? "bg-destructive/10" : ""}>
                      <TableCell className="font-medium">
                        {model.action_name}
                        {isIncompatible && <div className="flex items-center gap-1 text-destructive text-xs mt-1">
                            <AlertTriangle className="h-3 w-3" />
                            Codex не поддерживается этим провайдером
                          </div>}
                      </TableCell>
                      <TableCell>
                        <Badge variant="outline" className={getProviderBadgeColor(model.api_provider || "openai")}>
                          {getProviderLabel(model.api_provider || "openai")}
                        </Badge>
                      </TableCell>
                      <TableCell>
                        <Badge variant="outline" className={getModelBadgeColor(model.model_name, model.api_provider || "openai")}>
                          {model.model_name}
                        </Badge>
                      </TableCell>
                      <TableCell>
                        {model.action_key === EMBEDDING_ACTION_KEY ? <Badge variant="outline" className="bg-amber-500/20 text-amber-400 border-amber-500/30">
                            OpenAI (фикс.)
                          </Badge> : <Select value={currentProvider} onValueChange={value => handleProviderChange(model.action_key, value)}>
                            <SelectTrigger className="w-[130px]">
                              <SelectValue />
                            </SelectTrigger>
                            <SelectContent>
                              <SelectItem value="openai">OpenAI</SelectItem>
                              <SelectItem value="deepseek">DeepSeek</SelectItem>
                              <SelectItem value="google">Google</SelectItem>
                              <SelectItem value="anthropic">Anthropic</SelectItem>
                            </SelectContent>
                          </Select>}
                      </TableCell>
                      <TableCell>
                        {model.action_key === EMBEDDING_ACTION_KEY ? <Badge variant="outline" className="bg-amber-500/20 text-amber-400 border-amber-500/30">
                            {EMBEDDING_MODEL}
                          </Badge> : <Select value={currentModel} onValueChange={value => handleModelChange(model.action_key, value)}>
                            <SelectTrigger className="w-[200px]">
                              <SelectValue />
                            </SelectTrigger>
                            <SelectContent>
                              {availableModels.map(m => <SelectItem key={m.value} value={m.value}>
                                  <div className="flex flex-col">
                                    <span>{m.label}</span>
                                    <span className="text-xs text-muted-foreground">{m.description}</span>
                                  </div>
                                </SelectItem>)}
                            </SelectContent>
                          </Select>}
                      </TableCell>
                      <TableCell>
                        <Button size="sm" variant="outline" onClick={() => saveModel(model)} disabled={isSaving === model.action_key || !editedModels[model.action_key] || isIncompatible || editedModels[model.action_key]?.model_name === model.model_name && editedModels[model.action_key]?.api_provider === model.api_provider}>
                          {isSaving === model.action_key ? <RefreshCw className="h-4 w-4 animate-spin" /> : <Save className="h-4 w-4" />}
                        </Button>
                      </TableCell>
                    </TableRow>;
            })}
              </TableBody>
            </Table>}
        </CardContent>
      </Card>

      {/* Token Usage by Action */}
      {tokenUsage.length > 0 && <Card>
          <CardHeader>
            <CardTitle className="flex items-center gap-2">
              <Coins className="h-5 w-5" />
              Использование токенов по действиям
            </CardTitle>
            <CardDescription>Статистика за текущий месяц</CardDescription>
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
                {tokenUsage.sort((a, b) => b.total_tokens - a.total_tokens).map(usage => {
              const actionName = models.find(m => m.action_key === usage.action_key)?.action_name || usage.action_key;
              const provider = models.find(m => m.action_key === usage.action_key)?.api_provider || "openai";
              return <TableRow key={usage.action_key}>
                        <TableCell className="font-medium">{actionName}</TableCell>
                        <TableCell>
                          <Badge variant="outline" className={getModelBadgeColor(usage.model_name, provider)}>
                            {usage.model_name}
                          </Badge>
                        </TableCell>
                        <TableCell className="text-right">{formatNumber(usage.request_count)}</TableCell>
                        <TableCell className="text-right">{formatNumber(usage.total_prompt_tokens)}</TableCell>
                        <TableCell className="text-right">{formatNumber(usage.total_completion_tokens)}</TableCell>
                        <TableCell className="text-right font-medium">{formatNumber(usage.total_tokens)}</TableCell>
                      </TableRow>;
            })}
              </TableBody>
            </Table>
          </CardContent>
        </Card>}
    </div>;
};
