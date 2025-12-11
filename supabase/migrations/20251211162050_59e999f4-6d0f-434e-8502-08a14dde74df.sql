-- Drop the overly permissive policy
DROP POLICY IF EXISTS "Service role can manage queue" ON public.documentation_queue;

-- Recreate proper policies for service role operations (INSERT, UPDATE, DELETE)
-- These will only work with service role key, not anon/authenticated users
CREATE POLICY "Service role can insert queue items"
ON public.documentation_queue
FOR INSERT
TO service_role
WITH CHECK (true);

CREATE POLICY "Service role can update queue items"
ON public.documentation_queue
FOR UPDATE
TO service_role
USING (true);

CREATE POLICY "Service role can delete queue items"
ON public.documentation_queue
FOR DELETE
TO service_role
USING (true);