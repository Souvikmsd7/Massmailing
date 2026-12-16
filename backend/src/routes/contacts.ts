import { Response, Router } from 'express';
import { AuthRequest } from '../middleware/auth';
import { uploadCsv } from '../middleware/upload';
import { parseCsvFile, parseManualEmails, detectColumnMapping } from '../services/csvService';
import { logger } from '../utils/logger';
import fs from 'fs';
import path from 'path';

const router = Router();

const CSV_UPLOAD_DIR = path.resolve(process.cwd(), 'uploads', 'csv');
const SAFE_CSV_ID_PATTERN = /^[a-zA-Z0-9._-]+\.csv$/i;

function resolveSafeCsvPath(uploadIdentifier: unknown): string | null {
  if (typeof uploadIdentifier !== 'string') return null;
  const trimmed = uploadIdentifier.trim();
  if (!trimmed || trimmed.includes('/') || trimmed.includes('\\') || trimmed.includes('..')) {
    return null;
  }
  if (!SAFE_CSV_ID_PATTERN.test(trimmed)) {
    return null;
  }

  const resolvedPath = path.resolve(CSV_UPLOAD_DIR, trimmed);
  if (!resolvedPath.startsWith(CSV_UPLOAD_DIR + path.sep)) {
    return null;
  }
  return resolvedPath;
}

// POST /api/contacts/import — upload CSV and parse with column mapping
router.post('/import', uploadCsv, async (req: AuthRequest, res: Response): Promise<void> => {
  try {
    if (!req.file) {
      res.status(400).json({ error: 'No CSV file uploaded' });
      return;
    }

    const uploadId = path.basename(req.file.path);
    const safeFilePath = resolveSafeCsvPath(uploadId);
    if (!safeFilePath) {
      try { fs.unlinkSync(req.file.path); } catch { /* ignore */ }
      res.status(400).json({ error: 'Invalid uploaded CSV filename' });
      return;
    }

    // First pass: get headers
    const content = fs.readFileSync(safeFilePath, 'utf-8');
    const Papa = require('papaparse');
    const preview = Papa.parse(content, { header: true, preview: 1 });
    const headers = preview.meta.fields || [];

    const autoMapping = detectColumnMapping(headers);

    // If mapping is provided in body, use it; otherwise return headers and opaque uploadId
    if (req.body.mapping) {
      try {
        const mapping = JSON.parse(req.body.mapping);
        const result = parseCsvFile(safeFilePath, mapping);

        res.json({
          contacts: result.contacts,
          invalid: result.invalid,
          duplicates: result.duplicates,
          totalRows: result.totalRows,
          validCount: result.contacts.length,
          invalidCount: result.invalid.length,
          duplicateCount: result.duplicates.length,
        });
      } finally {
        if (fs.existsSync(safeFilePath)) {
          fs.unlinkSync(safeFilePath);
        }
      }
    } else {
      // Return headers, auto-detected mapping, and opaque uploadId (also aliased to filePath for web compatibility)
      res.json({
        headers,
        autoMapping,
        uploadId,
        filePath: uploadId,
        message: 'Headers detected. Provide mapping to proceed.',
      });
    }
  } catch (err) {
    if (req.file?.path && fs.existsSync(req.file.path)) {
      try { fs.unlinkSync(req.file.path); } catch { /* ignore */ }
    }
    logger.error('[Contacts] Import error', { userId: req.user?.userId }, err);
    res.status(500).json({ error: 'Failed to parse CSV file' });
  }
});

// POST /api/contacts/parse — parse previously uploaded CSV by validated uploadId
router.post('/parse', async (req: AuthRequest, res: Response): Promise<void> => {
  try {
    const { uploadId, filePath, mapping } = req.body;
    const identifier = uploadId ?? filePath;

    if (!identifier || !mapping) {
      res.status(400).json({ error: 'uploadId and mapping are required' });
      return;
    }

    const safePath = resolveSafeCsvPath(identifier);
    if (!safePath) {
      res.status(400).json({ error: 'Invalid CSV upload identifier' });
      return;
    }

    if (!fs.existsSync(safePath)) {
      res.status(400).json({ error: 'CSV file not found. Please re-upload.' });
      return;
    }

    try {
      const result = parseCsvFile(safePath, mapping);
      res.json({
        contacts: result.contacts,
        invalid: result.invalid,
        duplicates: result.duplicates,
        totalRows: result.totalRows,
        validCount: result.contacts.length,
        invalidCount: result.invalid.length,
        duplicateCount: result.duplicates.length,
      });
    } finally {
      if (fs.existsSync(safePath)) {
        fs.unlinkSync(safePath);
      }
    }
  } catch (err) {
    logger.error('[Contacts] Parse error', { userId: req.user?.userId }, err);
    res.status(500).json({ error: 'Failed to parse CSV' });
  }
});

// POST /api/contacts/validate — validate manual email input
router.post('/validate', async (req: AuthRequest, res: Response): Promise<void> => {
  try {
    const { input } = req.body;
    if (!input || typeof input !== 'string') {
      res.status(400).json({ error: 'input is required' });
      return;
    }

    const result = parseManualEmails(input);
    res.json({
      valid: result.valid,
      invalid: result.invalid,
      validCount: result.valid.length,
      invalidCount: result.invalid.length,
    });
  } catch (err) {
    logger.error('[Contacts] Validate error', { userId: req.user?.userId }, err);
    res.status(500).json({ error: 'Failed to validate emails' });
  }
});

export default router;
