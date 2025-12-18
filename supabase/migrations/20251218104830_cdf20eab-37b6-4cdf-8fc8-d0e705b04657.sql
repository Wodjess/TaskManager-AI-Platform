-- Drop old insecure RLS policy
DROP POLICY IF EXISTS "Authenticated users can read documentation embeddings" 
ON public.documentation_embeddings;

-- Create workspace-isolated RLS policy for SELECT
CREATE POLICY "Workspace members can read their documentation"
ON public.documentation_embeddings
FOR SELECT
USING (
  is_super_admin(auth.uid()) 
  OR is_workspace_member(auth.uid(), workspace_id)
);

-- Update match_documents function to support workspace filtering
CREATE OR REPLACE FUNCTION public.match_documents(
  query_embedding_text text,
  match_threshold double precision DEFAULT 0.5,
  match_count integer DEFAULT 15,
  p_workspace_id uuid DEFAULT NULL
)
RETURNS TABLE(file_path text, content text, similarity double precision)
LANGUAGE plpgsql
SECURITY DEFINER
SET search_path = public
AS $$
DECLARE
  query_vec vector(1536);
BEGIN
  query_vec := query_embedding_text::vector;
  
  RETURN QUERY
  SELECT
    de.file_path,
    de.content,
    1 - (de.embedding <=> query_vec) AS similarity
  FROM documentation_embeddings de
  WHERE 1 - (de.embedding <=> query_vec) > match_threshold
    AND (p_workspace_id IS NULL OR de.workspace_id = p_workspace_id)
  ORDER BY de.embedding <=> query_vec
  LIMIT match_count;
END;
$$;

-- Drop old unique constraint if exists
ALTER TABLE public.documentation_embeddings 
DROP CONSTRAINT IF EXISTS documentation_embeddings_file_path_key;

-- Add new unique constraint on file_path + workspace_id
ALTER TABLE public.documentation_embeddings 
ADD CONSTRAINT documentation_embeddings_file_path_workspace_key 
UNIQUE (file_path, workspace_id);