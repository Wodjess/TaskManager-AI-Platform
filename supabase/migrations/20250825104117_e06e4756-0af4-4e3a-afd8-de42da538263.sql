-- Добавляем поле дедлайна к таблице tasks
ALTER TABLE public.tasks 
ADD COLUMN deadline TIMESTAMP WITH TIME ZONE;