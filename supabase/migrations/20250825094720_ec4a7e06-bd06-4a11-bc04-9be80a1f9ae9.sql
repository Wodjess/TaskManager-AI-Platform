-- Fix existing Nick user's role
UPDATE public.user_roles 
SET role = 'admin' 
WHERE user_id IN (
  SELECT user_id 
  FROM public.profiles 
  WHERE username = 'Nick'
);