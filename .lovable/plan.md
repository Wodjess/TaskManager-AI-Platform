
# План: Корректная обработка ошибки 429 Too Many Requests

## Проблема

После неудачной проверки задачи, если пользователь пытается запустить проверку снова без перезагрузки страницы:

1. Клиентская проверка cooldown не срабатывает (prop `lastAiVerificationAt` содержит старое значение)
2. Запрос уходит на сервер
3. Сервер возвращает `429 Too Many Requests`
4. Catch блок в `startFileFinder` делает `setStep('method-selection')` вместо показа экрана cooldown
5. Диалог просто закрывается, показывая только toast с ошибкой

При перезагрузке страницы данные задачи обновляются из базы, поэтому клиентская проверка cooldown срабатывает корректно.

## Решение

Обработать ошибку 429 специальным образом в catch блоке `startFileFinder` - вместо возврата на `method-selection` показывать экран результата с сообщением о cooldown.

## Изменения

### Файл: `src/components/TaskSubmissionWizard.tsx`

**Изменить catch блок в функции `startFileFinder` (строки 281-287):**

```typescript
} catch (error: any) {
  console.error('Error starting file finder:', error);
  setIsFindingFiles(false);
  
  // Check if this is a 429 Too Many Requests (cooldown) error
  if (error?.status === 429) {
    // Extract remaining time from error message if available
    const message = error?.message || '';
    const minutesMatch = message.match(/wait (\d+) minutes/);
    const remainingMinutes = minutesMatch ? parseInt(minutesMatch[1]) : 30;
    
    setResultPassed(false);
    setResultData({
      confidence: 0,
      reasoning: `Вы можете делать 1 AI запрос раз в 30 минут. Осталось ${remainingMinutes} мин.`,
      filesFound: [],
      type: 'cooldown'
    });
    setStep('result');
    return;
  }
  
  // For other errors, return to method selection and show toast
  setStep('method-selection');
  const message = error?.response?.data?.detail || error?.message || "Не удалось запустить поиск";
  toast({ variant: "destructive", title: "Ошибка", description: message });
}
```

## Логика работы после исправления

```text
Сценарий: Повторная попытка проверки без перезагрузки страницы

1. Первая проверка завершилась (успешно или нет)
2. Бэкенд обновил task.last_ai_verification_at
3. Пользователь нажимает "Завершить" → "Пусть AI найдет"
4. Клиентская проверка cooldown НЕ срабатывает (старый prop)
5. Запрос уходит на /edge/start-file-finder
6. Сервер проверяет cooldown в базе
7. Сервер возвращает 429 Too Many Requests
8. Catch блок проверяет error.status === 429
9. Показывается экран результата с сообщением о cooldown ✅
```

## Затронутые файлы

| Файл | Изменение |
|------|-----------|
| `src/components/TaskSubmissionWizard.tsx` | Обработка ошибки 429 в catch блоке startFileFinder |

## Преимущества решения

1. **Корректное UX** - пользователь видит экран cooldown вместо закрытия диалога
2. **Минимальные изменения** - только catch блок одной функции
3. **Консистентность** - то же самое поведение что и при клиентской проверке cooldown
4. **Сохранение информации** - пользователь видит сколько минут осталось ждать
