/// <reference types="node" />
/**
 * Optional, explicitly invoked CLI backfill script to encrypt legacy plaintext
 * SmtpAccount.password records using AES-256-GCM (`enc:v1:`).
 *
 * Usage:
 *   Dry-run (no writes):
 *     npx ts-node --project tsconfig.json --transpile-only src/scripts/encryptSmtpPasswords.ts --dry-run
 *   Apply encryption:
 *     npx ts-node --project tsconfig.json --transpile-only src/scripts/encryptSmtpPasswords.ts
 *
 * Safety:
 * - Never executes automatically at server startup.
 * - Never prints passwords, keys, or decrypted credentials.
 * - Idempotent: skips already encrypted `enc:v1:` records.
 * - Atomic: applies updates inside `prisma.$transaction`.
 */

import 'dotenv/config';
import prisma from '../utils/prisma';
import { encryptSecret, isEncryptedSecret, validateSmtpEncryptionKey } from '../utils/crypto';

interface BackfillSummary {
  totalScanned: number;
  requiringEncryption: number;
  encrypted: number;
  skipped: number;
  dryRun: boolean;
}

export async function runSmtpPasswordBackfill(dryRun: boolean): Promise<BackfillSummary> {
  if (!dryRun) {
    validateSmtpEncryptionKey();
  }

  const accounts = await prisma.smtpAccount.findMany({
    select: {
      id: true,
      password: true,
    },
  });

  const toEncrypt = accounts.filter(
    (acc) => typeof acc.password === 'string' && acc.password.length > 0 && !isEncryptedSecret(acc.password)
  );
  const skippedCount = accounts.length - toEncrypt.length;

  if (dryRun || toEncrypt.length === 0) {
    return {
      totalScanned: accounts.length,
      requiringEncryption: toEncrypt.length,
      encrypted: 0,
      skipped: skippedCount,
      dryRun,
    };
  }

  const encryptedCount = await prisma.$transaction(async (tx) => {
    let updated = 0;
    for (const acc of toEncrypt) {
      const ciphertext = encryptSecret(acc.password);
      // Conditional update ensures concurrent updates to the same account are not overwritten
      const result = await tx.smtpAccount.updateMany({
        where: {
          id: acc.id,
          password: acc.password,
        },
        data: {
          password: ciphertext,
        },
      });
      updated += result.count;
    }
    return updated;
  });

  return {
    totalScanned: accounts.length,
    requiringEncryption: toEncrypt.length,
    encrypted: encryptedCount,
    skipped: skippedCount,
    dryRun,
  };
}

async function main() {
  const dryRun = process.argv.includes('--dry-run');
  const summary = await runSmtpPasswordBackfill(dryRun);

  console.log(
    JSON.stringify({
      event: 'smtp_password_backfill_complete',
      dryRun: summary.dryRun,
      totalScanned: summary.totalScanned,
      requiringEncryption: summary.requiringEncryption,
      encrypted: summary.encrypted,
      skipped: summary.skipped,
    })
  );
}

if (require.main === module) {
  main()
    .catch((err) => {
      console.error('[SMTP Backfill Error]', err instanceof Error ? err.message : 'Unexpected error');
      process.exit(1);
    })
    .finally(async () => {
      await prisma.$disconnect();
    });
}
