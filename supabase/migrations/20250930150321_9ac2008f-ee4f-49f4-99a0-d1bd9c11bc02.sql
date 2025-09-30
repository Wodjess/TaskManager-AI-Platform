-- Add penalty and bonus percentage columns to profiles table
ALTER TABLE public.profiles
ADD COLUMN penalty_percentage numeric DEFAULT 0 CHECK (penalty_percentage >= 0 AND penalty_percentage <= 100),
ADD COLUMN bonus_percentage numeric DEFAULT 0 CHECK (bonus_percentage >= 0 AND bonus_percentage <= 100);

COMMENT ON COLUMN public.profiles.penalty_percentage IS 'Штраф в процентах от выполненных часов';
COMMENT ON COLUMN public.profiles.bonus_percentage IS 'Награда в процентах от выполненных часов';