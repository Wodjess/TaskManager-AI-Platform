-- Migration: Add show_salary column to kpi_settings

ALTER TABLE public.kpi_settings
ADD COLUMN IF NOT EXISTS show_salary BOOLEAN NOT NULL DEFAULT TRUE;

COMMENT ON COLUMN public.kpi_settings.show_salary IS 
  'When false, only hours are displayed in KPI, salary calculations are hidden';
