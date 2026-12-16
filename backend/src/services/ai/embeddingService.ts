/**
 * Embedding Service.
 *
 * Responsibilities:
 * - Generate text embeddings via Google Gemini embedding REST API
 * - Cache genuine embeddings in the Embedding database table
 * - Write to PostgreSQL pgvector column when extension is available
 * - Prevent unnecessary regenerate operations using content hashing (SHA-256)
 * - NEVER persist deterministic fallback pseudo-vectors as genuine embeddings
 */

import prisma from '../../utils/prisma';
import crypto from 'crypto';
import { logger } from '../../utils/logger';

const EMBEDDING_DIMENSION = 768;

function getGeminiApiKey(): string | undefined {
  return process.env.GEMINI_API_KEY || process.env.GOOGLE_API_KEY;
}

function getEmbeddingModel(): string {
  return process.env.GEMINI_EMBEDDING_MODEL || 'text-embedding-004';
}

function computeHash(text: string): string {
  return crypto.createHash('sha256').update(text.trim()).digest('hex');
}

function isFallbackModel(model: string | null | undefined): boolean {
  if (!model) return false;
  const normalized = model.trim().toLowerCase();
  return normalized === 'fallback' || normalized.startsWith('fallback:');
}

/**
 * Call Gemini embedding API to generate a genuine embedding for text.
 * Returns null if API key is missing, text is empty, or the API fails.
 */
export async function generateEmbedding(text: string): Promise<number[] | null> {
  const trimmed = text.trim();
  if (!trimmed) {
    return null;
  }

  const apiKey = getGeminiApiKey();
  if (!apiKey) {
    logger.warn('[EmbeddingService] GEMINI_API_KEY not set; genuine embedding unavailable');
    return null;
  }

  const embeddingModel = getEmbeddingModel();
  const url = `https://generativelanguage.googleapis.com/v1beta/models/${embeddingModel}:embedContent?key=${apiKey}`;
  const body = {
    model: `models/${embeddingModel}`,
    content: {
      parts: [{ text: trimmed }],
    },
  };

  try {
    const response = await fetch(url, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify(body),
      signal: AbortSignal.timeout(15_000),
    });

    if (!response.ok) {
      const errText = await response.text().catch(() => '');
      logger.error(`[EmbeddingService] API request failed: ${response.status} ${errText.slice(0, 150)}`);
      return null;
    }

    const data = (await response.json()) as any;
    const values: number[] | undefined = data?.embedding?.values;

    if (!values || !Array.isArray(values) || values.length === 0) {
      logger.warn('[EmbeddingService] Received empty embedding values from Gemini');
      return null;
    }

    return values;
  } catch (err) {
    logger.error('[EmbeddingService] Failed to generate embedding via Gemini REST API', {}, err as Error);
    return null;
  }
}

/**
 * Retrieve or generate & cache a genuine embedding for an entity (CANDIDATE or JOB).
 * - Preserves existing valid embeddings matching contentHash.
 * - Never writes fallback pseudo-vectors to the database.
 * - Preserves any existing valid embedding if Gemini is temporarily unavailable.
 */
export async function getOrGenerateEmbedding(
  entityType: 'CANDIDATE' | 'JOB',
  entityId: string,
  text: string
): Promise<number[] | null> {
  const contentHash = computeHash(text);

  const existing = await prisma.embedding.findUnique({
    where: {
      entityType_entityId: {
        entityType,
        entityId,
      },
    },
  });

  if (
    existing &&
    existing.contentHash === contentHash &&
    existing.embedding.length > 0 &&
    !isFallbackModel(existing.model)
  ) {
    return existing.embedding;
  }

  const embeddingValues = await generateEmbedding(text);

  if (!embeddingValues || embeddingValues.length === 0) {
    logger.warn('[EmbeddingService] Skipping DB persistence because genuine embedding was not generated', {
      entityType,
      entityId,
    });
    // Preserve any existing valid embedding if present, even if content changed while Gemini is down
    if (existing && existing.embedding.length > 0 && !isFallbackModel(existing.model)) {
      return existing.embedding;
    }
    return null;
  }

  if (embeddingValues.length !== EMBEDDING_DIMENSION) {
    logger.warn('[EmbeddingService] Unexpected embedding vector dimension', {
      entityType,
      entityId,
      dimensions: embeddingValues.length,
    });
  }

  const embeddingModel = getEmbeddingModel();
  const record = await prisma.embedding.upsert({
    where: {
      entityType_entityId: {
        entityType,
        entityId,
      },
    },
    update: {
      embedding: embeddingValues,
      model: embeddingModel,
      contentHash,
      updatedAt: new Date(),
    },
    create: {
      entityType,
      entityId,
      embedding: embeddingValues,
      model: embeddingModel,
      contentHash,
    },
  });

  // Update pgvector column if vector exists
  const enablePgVector = process.env.ENABLE_PGVECTOR !== 'false';
  const formattedVec = `[${embeddingValues.join(',')}]`;
  try {
    await prisma.$executeRawUnsafe(
      `UPDATE "Embedding" SET "vector" = $1::vector WHERE "id" = $2`,
      formattedVec,
      record.id
    );
  } catch (err) {
    if (enablePgVector) {
      logger.error('[EmbeddingService] Failed to write pgvector vector column', { recordId: record.id }, err as Error);
      throw new Error(`pgvector write failed for embedding record ${record.id}: ${(err as Error).message}`);
    } else {
      logger.warn('[EmbeddingService] pgvector write failed; ENABLE_PGVECTOR=false fallback active', { recordId: record.id });
    }
  }

  return embeddingValues;
}

