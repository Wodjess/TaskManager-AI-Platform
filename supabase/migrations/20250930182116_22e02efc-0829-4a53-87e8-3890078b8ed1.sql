-- Create kpi_settings table for storing global KPI configuration
CREATE TABLE IF NOT EXISTS public.kpi_settings (
  id UUID NOT NULL DEFAULT gen_random_uuid() PRIMARY KEY,
  hours_multiplier NUMERIC NOT NULL DEFAULT 1,
  created_at TIMESTAMPTZ NOT NULL DEFAULT now(),
  updated_at TIMESTAMPTZ NOT NULL DEFAULT now()
);

-- Enable RLS
ALTER TABLE public.kpi_settings ENABLE ROW LEVEL SECURITY;

-- RLS Policies: everyone can read, only admins can write
CREATE POLICY "Anyone can view kpi settings"
ON public.kpi_settings FOR SELECT
USING (true);

CREATE POLICY "Admins can insert kpi settings"
ON public.kpi_settings FOR INSERT
WITH CHECK (is_admin());

CREATE POLICY "Admins can update kpi settings"
ON public.kpi_settings FOR UPDATE
USING (is_admin());

CREATE POLICY "Admins can delete kpi settings"
ON public.kpi_settings FOR DELETE
USING (is_admin());

-- Add trigger for updated_at
CREATE TRIGGER update_kpi_settings_updated_at
BEFORE UPDATE ON public.kpi_settings
FOR EACH ROW
EXECUTE FUNCTION public.update_updated_at_column();

-- Insert default settings
INSERT INTO public.kpi_settings (hours_multiplier)
VALUES (1)
ON CONFLICT DO NOTHING;