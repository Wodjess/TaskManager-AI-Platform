-- Drop the overly permissive policy
DROP POLICY IF EXISTS "Anyone can view kpi settings" ON public.kpi_settings;

-- Create new policy that restricts SELECT to admins only
CREATE POLICY "Admins can view kpi settings" 
ON public.kpi_settings 
FOR SELECT 
USING (is_admin());