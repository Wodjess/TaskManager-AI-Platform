import { useState, useEffect } from "react";
import { supabase } from "@/integrations/supabase/client";
import { Button } from "@/components/ui/button";
import { Textarea } from "@/components/ui/textarea";
import { Input } from "@/components/ui/input";
import { Label } from "@/components/ui/label";
import { Card, CardContent, CardDescription, CardHeader, CardTitle } from "@/components/ui/card";
import { toast } from "sonner";
import { Loader2, Save, RefreshCw } from "lucide-react";

interface TestPrompt {
  id: string;
  name: string;
  system_prompt: string;
  is_active: boolean;
  created_at: string;
  updated_at: string;
}

export const TestPromptEditor = () => {
  const [prompt, setPrompt] = useState<TestPrompt | null>(null);
  const [loading, setLoading] = useState(true);
  const [saving, setSaving] = useState(false);
  const [name, setName] = useState("");
  const [systemPrompt, setSystemPrompt] = useState("");

  const loadPrompt = async () => {
    try {
      setLoading(true);
      const { data: { user } } = await supabase.auth.getUser();
      if (!user) {
        toast.error("Необходимо войти в систему");
        return;
      }

      const { data, error } = await supabase
        .from("test_prompts")
        .select("*")
        .eq("user_id", user.id)
        .eq("is_active", true)
        .order("created_at", { ascending: false })
        .limit(1)
        .maybeSingle();

      if (error) throw error;

      if (data) {
        setPrompt(data);
        setName(data.name);
        setSystemPrompt(data.system_prompt);
      }
    } catch (error) {
      console.error("Error loading prompt:", error);
      toast.error("Ошибка загрузки промпта");
    } finally {
      setLoading(false);
    }
  };

  const savePrompt = async () => {
    try {
      setSaving(true);
      const { data: { user } } = await supabase.auth.getUser();
      if (!user) {
        toast.error("Необходимо войти в систему");
        return;
      }

      if (prompt) {
        // Update existing prompt
        const { error } = await supabase
          .from("test_prompts")
          .update({
            name,
            system_prompt: systemPrompt,
            updated_at: new Date().toISOString(),
          })
          .eq("id", prompt.id);

        if (error) throw error;
        toast.success("Промпт успешно обновлен");
      } else {
        // Create new prompt
        const { error } = await supabase
          .from("test_prompts")
          .insert({
            user_id: user.id,
            name,
            system_prompt: systemPrompt,
            is_active: true,
          });

        if (error) throw error;
        toast.success("Промпт успешно создан");
      }

      await loadPrompt();
    } catch (error) {
      console.error("Error saving prompt:", error);
      toast.error("Ошибка сохранения промпта");
    } finally {
      setSaving(false);
    }
  };

  const resetToDefault = () => {
    setName("Default Testing Prompt");
    setSystemPrompt(`Ты опытный DevOps инженер и тестировщик Python кода. Твоя задача:

1. Проанализировать измененные файлы Python проекта
2. Написать comprehensive pytest тесты для всех функций
3. Установить необходимые зависимости
4. Запустить тесты
5. Проанализировать результаты и исправить проблемы если они есть
6. Продолжать выполнять команды пока все тесты не пройдут успешно

ФОРМАТ ОТВЕТА:
Ты должен отвечать в следующем формате:

Для выполнения команды:
COMMAND: <команда>
REASON: <объяснение зачем эта команда>

Для завершения тестирования:
COMPLETE
SUMMARY: <детальное итоговое резюме>
TESTS_PASSED: true/false

ВАЖНО ПРО SUMMARY:
Когда завершаешь тестирование, напиши МАКСИМАЛЬНО ПОДРОБНОЕ резюме (не менее 500 слов), которое должно включать:
- Полное описание всех выполненных шагов и команд
- Детальный анализ кода который был протестирован
- Список всех созданных тестов с объяснением что они проверяют
- Описание всех найденных и исправленных проблем
- Результаты финального запуска тестов с цифрами и метриками
- Рекомендации по дальнейшему улучшению кода и тестов
- Общая оценка качества кода и покрытия тестами

Можешь выполнить только ОДНУ команду или ОДНО завершение за раз.`);
    toast.info("Промпт сброшен к дефолтному");
  };

  useEffect(() => {
    loadPrompt();
  }, []);

  if (loading) {
    return (
      <Card>
        <CardContent className="flex items-center justify-center p-6">
          <Loader2 className="h-6 w-6 animate-spin" />
        </CardContent>
      </Card>
    );
  }

  return (
    <Card>
      <CardHeader>
        <CardTitle>Редактор промпта GPT-5 Codex</CardTitle>
        <CardDescription>
          Настройте системный промпт для автоматического тестирования кода
        </CardDescription>
      </CardHeader>
      <CardContent className="space-y-4">
        <div className="space-y-2">
          <Label htmlFor="prompt-name">Название промпта</Label>
          <Input
            id="prompt-name"
            value={name}
            onChange={(e) => setName(e.target.value)}
            placeholder="Введите название..."
          />
        </div>

        <div className="space-y-2">
          <Label htmlFor="system-prompt">Системный промпт</Label>
          <Textarea
            id="system-prompt"
            value={systemPrompt}
            onChange={(e) => setSystemPrompt(e.target.value)}
            placeholder="Введите системный промпт..."
            className="min-h-[400px] font-mono text-sm"
          />
        </div>

        <div className="flex gap-2">
          <Button onClick={savePrompt} disabled={saving || !name || !systemPrompt}>
            {saving ? (
              <>
                <Loader2 className="mr-2 h-4 w-4 animate-spin" />
                Сохранение...
              </>
            ) : (
              <>
                <Save className="mr-2 h-4 w-4" />
                Сохранить
              </>
            )}
          </Button>
          <Button variant="outline" onClick={resetToDefault}>
            <RefreshCw className="mr-2 h-4 w-4" />
            Сбросить к дефолту
          </Button>
          <Button variant="outline" onClick={loadPrompt} disabled={loading}>
            <RefreshCw className="mr-2 h-4 w-4" />
            Обновить
          </Button>
        </div>

        {prompt && (
          <div className="text-sm text-muted-foreground">
            Последнее обновление: {new Date(prompt.updated_at).toLocaleString('ru-RU')}
          </div>
        )}
      </CardContent>
    </Card>
  );
};
