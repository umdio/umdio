import type { Db, Stmt } from './db.ts';
import { KINDS, type Unit } from './courses/sync.ts';

// Statements per write transaction. A unit is never split across two, so a
// failed run leaves no section half-written.
const BATCH_SIZE = 100;

export interface ApplyResult {
  rowsWritten: number;
  applied: Record<string, number>;
}

/** Applies units in KINDS order: professors exist before sections link to them. */
export async function applyUnits(db: Db, units: Unit[], batchSize = BATCH_SIZE): Promise<ApplyResult> {
  const ordered = [...units].sort((a, b) => KINDS.indexOf(a.kind) - KINDS.indexOf(b.kind));
  const applied: Record<string, number> = {};
  let rowsWritten = 0;
  let batch: Stmt[] = [];
  let batchUnits: Unit[] = [];
  let done = 0;

  const flush = async () => {
    if (!batch.length) return;
    rowsWritten += await db.batch(batch);
    for (const u of batchUnits) applied[u.kind] = (applied[u.kind] ?? 0) + 1;
    done += batchUnits.length;
    console.log(`applied ${done}/${ordered.length} changes, ${rowsWritten} rows written`);
    batch = [];
    batchUnits = [];
  };

  for (const unit of ordered) {
    batch.push(...unit.stmts);
    batchUnits.push(unit);
    if (batch.length >= batchSize) await flush();
  }
  await flush();
  return { rowsWritten, applied };
}
