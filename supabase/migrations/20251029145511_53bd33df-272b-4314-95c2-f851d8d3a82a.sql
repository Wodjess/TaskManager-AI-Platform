-- Create table for WebRTC signaling
CREATE TABLE IF NOT EXISTS public.call_signals (
  id UUID NOT NULL DEFAULT gen_random_uuid() PRIMARY KEY,
  caller_id UUID NOT NULL,
  receiver_id UUID NOT NULL,
  signal_type TEXT NOT NULL, -- 'offer', 'answer', 'ice-candidate', 'call-end'
  signal_data JSONB,
  created_at TIMESTAMP WITH TIME ZONE NOT NULL DEFAULT now()
);

-- Enable Row Level Security
ALTER TABLE public.call_signals ENABLE ROW LEVEL SECURITY;

-- Create policies for call signals
CREATE POLICY "Users can insert their own signals"
ON public.call_signals
FOR INSERT
WITH CHECK (auth.uid() = caller_id);

CREATE POLICY "Users can view signals for their calls"
ON public.call_signals
FOR SELECT
USING (auth.uid() = caller_id OR auth.uid() = receiver_id);

-- Create index for faster queries
CREATE INDEX idx_call_signals_receiver ON public.call_signals(receiver_id);
CREATE INDEX idx_call_signals_created ON public.call_signals(created_at DESC);