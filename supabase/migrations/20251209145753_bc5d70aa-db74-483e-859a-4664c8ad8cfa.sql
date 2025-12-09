-- Create a security definer function that returns hours_multiplier
-- This allows users to get the multiplied value without seeing the multiplier itself
CREATE OR REPLACE FUNCTION public.get_hours_multiplier()
RETURNS numeric
LANGUAGE sql
STABLE
SECURITY DEFINER
SET search_path = public
AS $$
  SELECT COALESCE(
    (SELECT hours_multiplier FROM public.kpi_settings ORDER BY updated_at DESC LIMIT 1),
    1
  )
$$;