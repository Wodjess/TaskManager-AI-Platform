-- Create table for test prompts configuration
CREATE TABLE public.test_prompts (
  id UUID PRIMARY KEY DEFAULT gen_random_uuid(),
  user_id UUID NOT NULL,
  name TEXT NOT NULL DEFAULT 'Default Prompt',
  system_prompt TEXT NOT NULL,
  is_active BOOLEAN DEFAULT true,
  created_at TIMESTAMP WITH TIME ZONE DEFAULT now(),
  updated_at TIMESTAMP WITH TIME ZONE DEFAULT now()
);

-- Enable RLS
ALTER TABLE public.test_prompts ENABLE ROW LEVEL SECURITY;

-- Policies
CREATE POLICY "Users can view their own prompts"
  ON public.test_prompts
  FOR SELECT
  USING (auth.uid() = user_id OR is_admin());

CREATE POLICY "Users can insert their own prompts"
  ON public.test_prompts
  FOR INSERT
  WITH CHECK (auth.uid() = user_id);

CREATE POLICY "Users can update their own prompts"
  ON public.test_prompts
  FOR UPDATE
  USING (auth.uid() = user_id OR is_admin());

CREATE POLICY "Users can delete their own prompts"
  ON public.test_prompts
  FOR DELETE
  USING (auth.uid() = user_id OR is_admin());

-- Trigger for updated_at
CREATE TRIGGER update_test_prompts_updated_at
  BEFORE UPDATE ON public.test_prompts
  FOR EACH ROW
  EXECUTE FUNCTION public.update_updated_at_column();

-- Insert default prompt
INSERT INTO public.test_prompts (user_id, name, system_prompt, is_active)
SELECT 
  id,
  'Default Testing Prompt',
  'Ты опытный DevOps инженер и тестировщик Python кода. Твоя задача:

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

Можешь выполнить только ОДНУ команду или ОДНО завершение за раз.',
  true
FROM auth.users
ON CONFLICT DO NOTHING;