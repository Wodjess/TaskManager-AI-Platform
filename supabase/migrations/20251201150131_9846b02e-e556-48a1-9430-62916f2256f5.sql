CREATE TABLE public.documentation_embeddings (
  id uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  file_path text NOT NULL UNIQUE,
  file_sha text NOT NULL,
  content text NOT NULL,
  embedding vector(1536) NOT NULL,
  created_at timestamp with time zone NOT NULL DEFAULT now(),
  updated_at timestamp with time zone NOT NULL DEFAULT now()
);

CREATE INDEX documentation_embeddings_embedding_idx 
ON public.documentation_embeddings 
USING ivfflat (embedding vector_cosine_ops)
WITH (lists = 100);

ALTER TABLE public.documentation_embeddings ENABLE ROW LEVEL SECURITY;