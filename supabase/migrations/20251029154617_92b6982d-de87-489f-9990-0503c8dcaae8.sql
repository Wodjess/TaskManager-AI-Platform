-- Create separate table for group call WebRTC signals
CREATE TABLE public.group_call_signals (
  id UUID PRIMARY KEY DEFAULT gen_random_uuid(),
  call_id UUID NOT NULL REFERENCES public.group_calls(id) ON DELETE CASCADE,
  sender_id UUID NOT NULL REFERENCES auth.users(id) ON DELETE CASCADE,
  signal_type TEXT NOT NULL,
  signal_data JSONB,
  created_at TIMESTAMP WITH TIME ZONE NOT NULL DEFAULT now()
);

-- Enable RLS
ALTER TABLE public.group_call_signals ENABLE ROW LEVEL SECURITY;

-- RLS policies - participants can send and receive signals
CREATE POLICY "Participants can insert signals"
  ON public.group_call_signals
  FOR INSERT
  WITH CHECK (
    EXISTS (
      SELECT 1 FROM public.group_call_participants
      WHERE call_id = group_call_signals.call_id
        AND user_id = auth.uid()
        AND left_at IS NULL
    )
  );

CREATE POLICY "Participants can view signals"
  ON public.group_call_signals
  FOR SELECT
  USING (
    EXISTS (
      SELECT 1 FROM public.group_call_participants
      WHERE call_id = group_call_signals.call_id
        AND user_id = auth.uid()
        AND left_at IS NULL
    )
  );

-- Update group_calls UPDATE policy to allow any participant to end empty calls
DROP POLICY IF EXISTS "Creator can end their group calls" ON public.group_calls;

CREATE POLICY "Participants can end empty group calls"
  ON public.group_calls
  FOR UPDATE
  USING (
    -- Either you're the creator, or you're trying to end an empty call
    auth.uid() = created_by OR
    (
      is_active = true AND
      NOT EXISTS (
        SELECT 1 FROM public.group_call_participants
        WHERE call_id = group_calls.id AND left_at IS NULL
      )
    )
  );

-- Enable realtime
ALTER TABLE group_call_signals REPLICA IDENTITY FULL;
ALTER PUBLICATION supabase_realtime ADD TABLE group_call_signals;