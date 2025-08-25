-- Добавляем поле приоритета к таблице tasks
ALTER TABLE public.tasks 
ADD COLUMN priority INTEGER NOT NULL DEFAULT 5 CHECK (priority >= 0 AND priority <= 10);