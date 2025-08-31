-- Add RLS policies for admins to manage user roles

-- Allow admins to view all user roles  
CREATE POLICY "Admins can view all user roles"
ON public.user_roles
FOR SELECT
USING (
  EXISTS (
    SELECT 1 FROM public.user_roles admin_roles
    WHERE admin_roles.user_id = auth.uid() 
    AND admin_roles.role = 'admin'
  )
);

-- Allow admins to update user roles
CREATE POLICY "Admins can update user roles"
ON public.user_roles
FOR UPDATE
USING (
  EXISTS (
    SELECT 1 FROM public.user_roles admin_roles
    WHERE admin_roles.user_id = auth.uid() 
    AND admin_roles.role = 'admin'
  )
);

-- Allow admins to insert new user roles
CREATE POLICY "Admins can insert user roles"
ON public.user_roles
FOR INSERT
WITH CHECK (
  EXISTS (
    SELECT 1 FROM public.user_roles admin_roles
    WHERE admin_roles.user_id = auth.uid() 
    AND admin_roles.role = 'admin'
  )
);

-- Allow admins to delete user roles
CREATE POLICY "Admins can delete user roles"
ON public.user_roles
FOR DELETE
USING (
  EXISTS (
    SELECT 1 FROM public.user_roles admin_roles
    WHERE admin_roles.user_id = auth.uid() 
    AND admin_roles.role = 'admin'
  )
);