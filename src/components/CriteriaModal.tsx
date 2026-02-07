import { useEffect, useMemo, useState } from 'react';
import { Dialog, DialogContent, DialogTitle } from '@/components/ui/dialog';
import { ScrollArea } from '@/components/ui/scroll-area';
import { Input } from '@/components/ui/input';
import { Textarea } from '@/components/ui/textarea';
import { Button } from '@/components/ui/button';
import { Select, SelectContent, SelectItem, SelectTrigger, SelectValue } from '@/components/ui/select';
import { useToast } from '@/hooks/use-toast';
import { api } from '@/integrations/api/client';
import type { CriteriaItem } from '@/types/criteria';

interface CriteriaModalProps {
  open: boolean;
  onOpenChange: (open: boolean) => void;
  taskId: string;
  workspaceId?: string | null;
  criteria: CriteriaItem[];
  canEdit: boolean;
  onSaved?: (criteria: CriteriaItem[]) => void;
}

const normalizeCriteria = (items: CriteriaItem[]) => {
  const normalized = items
    .map((item) => ({
      id: typeof item.id === 'string' ? item.id.trim() : '',
      requirement: item.requirement === 'optional' ? 'optional' : 'must',
      text: typeof item.text === 'string' ? item.text.trim() : '',
    }))
    .filter((item) => item.text.length > 0);

  const seen = new Set<string>();
  let counter = 1;
  return normalized.map((item) => {
    let id = item.id;
    while (!id || seen.has(id)) {
      id = `C${counter++}`;
    }
    seen.add(id);
    return { ...item, id };
  });
};

const getNextId = (items: CriteriaItem[]) => {
  const numbers = items
    .map((item) => {
      const match = String(item.id || '').match(/\d+/);
      return match ? Number(match[0]) : 0;
    })
    .filter((value) => Number.isFinite(value));
  const maxValue = numbers.length > 0 ? Math.max(...numbers) : 0;
  return `C${maxValue + 1}`;
};

export const CriteriaModal = ({
  open,
  onOpenChange,
  taskId,
  workspaceId,
  criteria,
  canEdit,
  onSaved,
}: CriteriaModalProps) => {
  const { toast } = useToast();
  const [draft, setDraft] = useState<CriteriaItem[]>([]);
  const [isSaving, setIsSaving] = useState(false);

  useEffect(() => {
    if (open) {
      setDraft(criteria.map((item) => ({ ...item })));
    }
  }, [open, criteria]);

  const hasCriteria = draft.length > 0;
  const canSave = canEdit && Boolean(workspaceId) && Boolean(taskId);
  const isReadOnly = !canEdit;

  const handleAdd = () => {
    const newId = getNextId(draft);
    setDraft((prev) => [
      ...prev,
      { id: newId, requirement: 'must', text: '' },
    ]);
  };

  const handleUpdate = (index: number, patch: Partial<CriteriaItem>) => {
    setDraft((prev) =>
      prev.map((item, idx) => (idx === index ? { ...item, ...patch } : item))
    );
  };

  const handleRemove = (index: number) => {
    setDraft((prev) => prev.filter((_, idx) => idx !== index));
  };

  const normalizedPreview = useMemo(() => normalizeCriteria(draft), [draft]);

  const handleSave = async () => {
    if (!canSave) return;
    setIsSaving(true);
    try {
      const normalized = normalizeCriteria(draft);
      await api.post('/tasks/update', {
        workspace_uuid: workspaceId,
        task_id: taskId,
        patch: {
          file_finder_criteria: normalized,
        },
      });

      toast({
        title: 'Успешно',
        description: 'Критерии обновлены',
      });
      onSaved?.(normalized);
      onOpenChange(false);
    } catch (error) {
      console.error('Error updating criteria:', error);
      toast({
        title: 'Ошибка',
        description: 'Не удалось обновить критерии',
        variant: 'destructive',
      });
    } finally {
      setIsSaving(false);
    }
  };

  return (
    <Dialog open={open} onOpenChange={onOpenChange}>
      {isReadOnly ? (
        <DialogContent className="w-[80vw] max-w-3xl p-0">
          <div className="flex items-center justify-between border-b border-border px-6 py-4">
            <div>
              <DialogTitle className="text-lg">Критерии проверки</DialogTitle>
              <div className="text-xs text-muted-foreground">
                Проверь, что задача соответствует каждому пункту
              </div>
            </div>
            <div className="text-xs text-muted-foreground">
              {draft.length > 0 ? `${draft.length} шт.` : '—'}
            </div>
          </div>

          <div className="px-6 py-5">
            <div className="rounded-lg border bg-muted/30 p-4">
              <div className="flex items-center justify-between mb-3">
                <h3 className="text-sm font-semibold">Список критериев</h3>
                <span className="text-xs text-muted-foreground">
                  {draft.length > 0 ? `${draft.length} шт.` : '—'}
                </span>
              </div>
              <ScrollArea className="h-[55vh] pr-2">
                <div className="space-y-3">
                  {hasCriteria ? (
                    draft.map((criterion, index) => (
                      <div
                        key={`${criterion.id}-${index}`}
                        className="flex items-start gap-4 rounded-md border bg-background/60 px-4 py-3"
                      >
                        <span className="text-xs font-mono text-muted-foreground shrink-0">
                          {criterion.id}
                        </span>
                        <span className="text-base leading-relaxed">{criterion.text}</span>
                      </div>
                    ))
                  ) : (
                    <div className="rounded-lg border border-dashed border-border bg-background/60 px-4 py-6 text-center text-sm text-muted-foreground">
                      Критерии пока не сформированы.
                    </div>
                  )}
                </div>
              </ScrollArea>
            </div>

            <div className="mt-6 flex justify-end">
              <Button variant="outline" onClick={() => onOpenChange(false)}>
                Закрыть
              </Button>
            </div>
          </div>
        </DialogContent>
      ) : (
        <DialogContent className="w-[85vw] max-w-4xl p-0">
          <div className="flex items-center justify-between border-b border-border px-6 py-4">
            <div>
              <DialogTitle className="text-lg">Критерии проверки</DialogTitle>
              <div className="text-xs text-muted-foreground">
                Чек-лист требований для автоматической проверки задачи
              </div>
            </div>
          </div>

          <div className="px-6 py-5">
            <ScrollArea className="max-h-[60vh] pr-4">
              <div className="space-y-4">
                {!hasCriteria && (
                  <div className="rounded-lg border border-dashed border-border bg-muted/40 px-4 py-6 text-center text-sm text-muted-foreground">
                    Критерии пока не сформированы.
                  </div>
                )}

                {hasCriteria && (
                  <div className="space-y-3">
                    {draft.map((item, index) => (
                      <div
                        key={`${item.id}-${index}`}
                        className="rounded-xl border border-border bg-card px-4 py-3"
                      >
                        <div className="flex flex-col gap-3 md:flex-row md:items-start">
                          <div className="w-full md:w-24">
                            <div className="text-xs text-muted-foreground mb-1">ID</div>
                            <Input
                              value={item.id}
                              onChange={(e) => handleUpdate(index, { id: e.target.value })}
                              disabled={!canEdit}
                            />
                          </div>
                          <div className="w-full md:w-44">
                            <div className="text-xs text-muted-foreground mb-1">Тип</div>
                            <Select
                              value={item.requirement}
                              onValueChange={(value) =>
                                handleUpdate(index, {
                                  requirement: value === 'optional' ? 'optional' : 'must',
                                })
                              }
                              disabled={!canEdit}
                            >
                              <SelectTrigger>
                                <SelectValue />
                              </SelectTrigger>
                              <SelectContent>
                                <SelectItem value="must">Обязательный</SelectItem>
                                <SelectItem value="optional">Опциональный</SelectItem>
                              </SelectContent>
                            </Select>
                          </div>
                          <div className="flex-1">
                            <div className="text-xs text-muted-foreground mb-1">Формулировка</div>
                            <Textarea
                              value={item.text}
                              onChange={(e) => handleUpdate(index, { text: e.target.value })}
                              disabled={!canEdit}
                              rows={2}
                            />
                          </div>
                          {canEdit && (
                            <div className="pt-6">
                              <Button
                                variant="ghost"
                                size="sm"
                                onClick={() => handleRemove(index)}
                              >
                                Удалить
                              </Button>
                            </div>
                          )}
                        </div>
                      </div>
                    ))}
                  </div>
                )}
              </div>
            </ScrollArea>

            {canEdit && (
              <div className="mt-4 flex flex-wrap items-center gap-3">
                <Button variant="outline" onClick={handleAdd}>
                  Добавить критерий
                </Button>
                {draft.length > 0 && normalizedPreview.length === 0 && (
                  <div className="text-xs text-muted-foreground">
                    Заполните хотя бы один критерий перед сохранением.
                  </div>
                )}
              </div>
            )}

            <div className="mt-6 flex justify-end gap-2">
              <Button variant="outline" onClick={() => onOpenChange(false)}>
                Закрыть
              </Button>
              {canEdit && (
                <Button onClick={handleSave} disabled={isSaving || !workspaceId || !taskId}>
                  {isSaving ? 'Сохранение...' : 'Сохранить'}
                </Button>
              )}
            </div>
          </div>
        </DialogContent>
      )}
    </Dialog>
  );
};
