/**
 * Moves every encrypted value to a new DATA_ENCRYPTION_KEY.
 * Steps and safety notes: docs/OPERATIONS.md → "Changing the encryption key".
 *
 *   DATABASE_URL=… DATA_ENCRYPTION_KEY=<new> DATA_ENCRYPTION_KEY_PREVIOUS=<old> \
 *     npx tsx scripts/rotate-encryption-key.ts          # dry run: counts only
 *   … npx tsx scripts/rotate-encryption-key.ts --apply  # writes
 *
 * Prints counts only, never values. Safe to run again: values already on the
 * new key are left alone.
 */
import "dotenv/config";
import postgres from "postgres";
import {
  checkKeys,
  ENCRYPTED_COLUMNS,
  rotateValue,
  type RotationOutcome,
} from "../lib/key-rotation";

async function main() {
  const apply = process.argv.includes("--apply");
  const url = process.env.DATABASE_URL;
  const current = process.env.DATA_ENCRYPTION_KEY;
  const previous = process.env.DATA_ENCRYPTION_KEY_PREVIOUS;
  const problems = checkKeys(current, previous);
  if (!url) problems.push("DATABASE_URL is not set");
  if (problems.length) {
    console.error(`Not started:\n- ${problems.join("\n- ")}`);
    process.exit(1);
  }
  const sql = postgres(url!, { max: 1 });
  try {
    for (const { table, columns } of ENCRYPTED_COLUMNS) {
      for (const column of columns) {
        const counts: Record<RotationOutcome, number> = {
          current: 0,
          reencrypted: 0,
          unreadable: 0,
        };
        const rows = await sql<{ id: string; v: Buffer }[]>`
          select id, ${sql(column)} as v from ${sql(table)}
          where ${sql(column)} is not null`;
        for (const row of rows) {
          const r = rotateValue(row.v, current!, previous!);
          counts[r.outcome]++;
          if (apply && r.value) {
            // Only if it hasn't changed meanwhile.
            await sql`update ${sql(table)} set ${sql(column)} = ${r.value}
                      where id = ${row.id} and ${sql(column)} = ${row.v}`;
          }
        }
        console.log(
          `${table}.${column}: ${counts.current} already on the new key, ` +
            `${counts.reencrypted} ${apply ? "re-encrypted" : "to re-encrypt"}, ` +
            `${counts.unreadable} unreadable with either key`,
        );
      }
    }
    if (!apply)
      console.log("\nDry run: nothing written. Add --apply to write.");
  } finally {
    await sql.end();
  }
}

main().catch((e) => {
  console.error("Failed:", e instanceof Error ? e.message : "unknown error");
  process.exit(1);
});
