-- Fix admin delete permissions for tasks
DROP POLICY IF EXISTS "Admins can delete any task" ON public.tasks;

CREATE POLICY "Admins can delete any task" 
ON public.tasks 
FOR DELETE 
USING (
  EXISTS (
    SELECT 1 FROM public.user_roles 
    WHERE user_id = auth.uid() 
    AND role = 'admin'
  )
);