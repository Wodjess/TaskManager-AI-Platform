-- Add safety_score column to profiles table
ALTER TABLE public.profiles 
ADD COLUMN safety_score numeric DEFAULT 0,
ADD COLUMN safety_score_last_updated timestamp with time zone DEFAULT now();

-- Create function to auto-increment safety scores monthly
CREATE OR REPLACE FUNCTION public.increment_monthly_safety_scores()
RETURNS void
LANGUAGE plpgsql
SECURITY DEFINER
SET search_path TO 'public'
AS $$
BEGIN
  UPDATE public.profiles
  SET 
    safety_score = safety_score + 25,
    safety_score_last_updated = now()
  WHERE 
    safety_score_last_updated < (now() - interval '1 month');
END;
$$;

-- RLS policies for safety_score
CREATE POLICY "Admins can update safety scores"
ON public.profiles
FOR UPDATE
USING (is_admin())
WITH CHECK (is_admin());