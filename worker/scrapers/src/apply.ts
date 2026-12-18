import type { Db, Stmt } from './db.ts';
import { KINDS, REFRESH_COUNTS, type Unit } from './courses/sync.ts';

// Statements per D1 request. Units are never split across requests.
const BATCH_SIZE = 100;

export interface ApplyResult {
  rowsWritten: number;
  applied: Record<string, number>;
  skipped: Record<string, number>;
}

/**
 * Applies units in KINDS order until `budget` rows have been written. Units
 * left over are counted as skipped; the next run's diff finds them again.
 */
export async function applyUnits(db: Db, units: Unit[], budget: number, batchSize = BATCH_SIZE): Promise<ApplyResult> {
  const ordered = [...units].sort((a, b) => KINDS.indexOf(a.kind) - KINDS.indexOf(b.kind));
  const applied: Record<string, number> = {};
  const skipped: Record<string, number> = {};
  let rowsWritten = 0;
  let refreshCounts = false;
  let batch: Stmt[] = [];
  let batchUnits: Unit[] = [];
  let done = 0;

  const flush = async () => {
    if (!batch.length) return;
    rowsWritten += await db.batch(batch);
    for (const u of batchUnits) {
      applied[u.kind] = (applied[u.kind] ?? 0) + 1;
      if (u.changesCounts) refreshCounts = true;
    }
    done += batchUnits.length;
    console.log(`applied ${done}/${ordered.length} changes, ${rowsWritten} rows written`);
    batch = [];
    batchUnits = [];
  };

  try {
    for (const unit of ordered) {
      if (rowsWritten >= budget) {
        skipped[unit.kind] = (skipped[unit.kind] ?? 0) + 1;
        continue;
      }
      batch.push(...unit.stmts);
      batchUnits.push(unit);
      if (batch.length >= batchSize) await flush();
    }
    await flush();
  } finally {
    // Also after a failed batch: the next run's diff won't include the
    // inserts and deletes that did go through.
    if (refreshCounts) rowsWritten += await db.batch([REFRESH_COUNTS]);
  }
  return { rowsWritten, applied, skipped };
}
