-- Add canvas data to tasks table for React Flow functionality
ALTER TABLE public.tasks 
ADD COLUMN canvas_nodes JSONB DEFAULT NULL,
ADD COLUMN canvas_edges JSONB DEFAULT NULL;