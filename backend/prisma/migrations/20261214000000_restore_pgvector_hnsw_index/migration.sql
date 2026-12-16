-- Restore HNSW cosine similarity index on Embedding.vector
-- (Previously dropped by 20260918211127_souvik when Prisma detected drift on the Unsupported vector index)
-- Forward-only and non-destructive: preserves all existing Embedding and JobMatch records.

CREATE EXTENSION IF NOT EXISTS vector;

CREATE INDEX IF NOT EXISTS "Embedding_vector_cosine_idx"
  ON "Embedding"
  USING hnsw (vector vector_cosine_ops);
