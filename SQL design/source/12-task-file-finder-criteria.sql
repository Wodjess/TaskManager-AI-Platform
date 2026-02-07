-- Migration: Add file_finder_criteria column to tasks table
-- Stores cached criteria for file-finder runs to avoid regenerating on every submission

ALTER TABLE public.tasks
ADD COLUMN IF NOT EXISTS file_finder_criteria JSONB DEFAULT '[]'::jsonb;

COMMENT ON COLUMN public.tasks.file_finder_criteria IS
  'Cached file-finder criteria list: [{id, requirement, text}]';

-- Example structure:
-- [
--   {
--     "id": "C1",
--     "requirement": "must",
--     "text": "Есть API endpoint для загрузки файлов"
--   },
--   {
--     "id": "C2",
--     "requirement": "optional",
--     "text": "Добавлены тесты для валидации"
--   }
-- ]
