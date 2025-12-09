-- Add policy for admins to update any task
CREATE POLICY "Admins can update any task" 
ON public.tasks 
FOR UPDATE 
USING (is_admin());