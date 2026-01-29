-- Migration: Add working hours columns to kpi_settings table
-- These columns define the work day boundaries for penalty calculations

ALTER TABLE public.kpi_settings
ADD COLUMN IF NOT EXISTS work_start_hour INTEGER NOT NULL DEFAULT 12,
ADD COLUMN IF NOT EXISTS work_end_hour INTEGER NOT NULL DEFAULT 20;

COMMENT ON COLUMN public.kpi_settings.work_start_hour IS 
  'Start of working day (0-23), e.g. 12 = 12:00';
COMMENT ON COLUMN public.kpi_settings.work_end_hour IS 
  'End of working day (1-24), e.g. 20 = 20:00';
