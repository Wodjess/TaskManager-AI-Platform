-- Create table for group calls
CREATE TABLE public.group_calls (
  id UUID PRIMARY KEY DEFAULT gen_random_uuid(),
  created_by UUID NOT NULL REFERENCES auth.users(id) ON DELETE CASCADE,
  is_active BOOLEAN NOT NULL DEFAULT true,
  created_at TIMESTAMP WITH TIME ZONE NOT NULL DEFAULT now(),
  ended_at TIMESTAMP WITH TIME ZONE
);

-- Enable RLS
ALTER TABLE public.group_calls ENABLE ROW LEVEL SECURITY;

-- RLS policies
CREATE POLICY "Users can view active group calls"
  ON public.group_calls
  FOR SELECT
  USING (is_active = true);

CREATE POLICY "Users can create group calls"
  ON public.group_calls
  FOR INSERT
  WITH CHECK (auth.uid() = created_by);

CREATE POLICY "Creator can end their group calls"
  ON public.group_calls
  FOR UPDATE
  USING (auth.uid() = created_by);

-- Create table for group call participants
CREATE TABLE public.group_call_participants (
  id UUID PRIMARY KEY DEFAULT gen_random_uuid(),
  call_id UUID NOT NULL REFERENCES public.group_calls(id) ON DELETE CASCADE,
  user_id UUID NOT NULL REFERENCES auth.users(id) ON DELETE CASCADE,
  joined_at TIMESTAMP WITH TIME ZONE NOT NULL DEFAULT now(),
  left_at TIMESTAMP WITH TIME ZONE,
  UNIQUE(call_id, user_id)
);

-- Enable RLS
ALTER TABLE public.group_call_participants ENABLE ROW LEVEL SECURITY;

-- RLS policies
CREATE POLICY "Users can view participants of active calls"
  ON public.group_call_participants
  FOR SELECT
  USING (EXISTS (
    SELECT 1 FROM public.group_calls
    WHERE id = call_id AND is_active = true
  ));

CREATE POLICY "Users can join group calls"
  ON public.group_call_participants
  FOR INSERT
  WITH CHECK (auth.uid() = user_id);

CREATE POLICY "Users can leave group calls"
  ON public.group_call_participants
  FOR UPDATE
  USING (auth.uid() = user_id);

-- Enable realtime
ALTER TABLE group_calls REPLICA IDENTITY FULL;
ALTER TABLE group_call_participants REPLICA IDENTITY FULL;

ALTER PUBLICATION supabase_realtime ADD TABLE group_calls;
ALTER PUBLICATION supabase_realtime ADD TABLE group_call_participants;