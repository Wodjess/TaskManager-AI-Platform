CREATE OR REPLACE FUNCTION public.match_documents(
  query_embedding_text text,
  match_threshold double precision DEFAULT 0.5,
  match_count integer DEFAULT 15
)
RETURNS TABLE(file_path text, content text, similarity double precision)
LANGUAGE plpgsql
AS $$
DECLARE
  query_vec vector(1536);
BEGIN
  query_vec := query_embedding_text::vector;
  
  RETURN QUERY
  SELECT
    documentation_embeddings.file_path,
    documentation_embeddings.content,
    1 - (documentation_embeddings.embedding <=> query_vec) AS similarity
  FROM documentation_embeddings
  WHERE 1 - (documentation_embeddings.embedding <=> query_vec) > match_threshold
  ORDER BY documentation_embeddings.embedding <=> query_vec
  LIMIT match_count;
END;
$$;