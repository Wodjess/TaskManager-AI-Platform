-- Enable Row Level Security on tasks table
ALTER TABLE public.tasks ENABLE ROW LEVEL SECURITY;

-- Also ensure workspaces table has RLS enabled  
ALTER TABLE public.workspaces ENABLE ROW LEVEL SECURITY;