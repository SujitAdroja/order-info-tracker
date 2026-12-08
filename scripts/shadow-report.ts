/**
 * Phase 7E: what the AI would have done vs what the rules did, from the
 * email_ai_shadow records (EMAIL_AI_SHADOW=true). Read-only.
 *
 *   npx tsx scripts/shadow-report.ts             last 7 days, DATABASE_URL from .env
 *   npx tsx scripts/shadow-report.ts --days 30
 *   DATABASE_URL=<production url> npx tsx scripts/shadow-report.ts
 *
 * Prints counts only: the records hold no email content.
 */
import "dotenv/config";
import postgres from "postgres";

const argv = process.argv.slice(2);
const daysArg = argv.indexOf("--days");
const days = Math.max(1, Number(daysArg >= 0 ? argv[daysArg + 1] : 7) || 7);

const pct = (a: number, b: number) =>
  b ? `${Math.round((a / b) * 100)}%` : "–";

async function main() {
  const url = process.env.DATABASE_URL;
  if (!url) throw new Error("DATABASE_URL is not set");
  const sql = postgres(url, { max: 1 });
  try {
    const since = sql`now() - make_interval(days => ${days})`;

    const [totals] = await sql<
      {
        n: number;
        answered: number;
        p50: number | null;
        p95: number | null;
      }[]
    >`
      select count(*)::int as n,
             count(*) filter (where error_code is null)::int as answered,
             percentile_disc(0.5) within group (order by ms) filter (where error_code is null) as p50,
             percentile_disc(0.95) within group (order by ms) filter (where error_code is null) as p95
      from email_ai_shadow where created_at >= ${since}`;
    const n = totals!.n;
    console.log(`AI shadow report — last ${days} day(s)\n`);
    if (!n) {
      console.log(
        "No shadow records. Is EMAIL_AI_SHADOW=true with a provider set?",
      );
      return;
    }
    console.log(
      `Emails read by the AI ${n}, answered ${totals!.answered} (${pct(totals!.answered, n)}), ` +
        `latency p50 ${totals!.p50 ?? "–"} ms, p95 ${totals!.p95 ?? "–"} ms`,
    );

    const errors = await sql<{ error_code: string; n: number }[]>`
      select error_code, count(*)::int as n from email_ai_shadow
      where created_at >= ${since} and error_code is not null
      group by 1 order by 2 desc`;
    if (errors.length)
      console.log(
        `Errors: ${errors.map((e) => `${e.error_code}×${e.n}`).join(", ")}`,
      );

    const matrix = await sql<
      { rules: string; ai: string; final: string; n: number }[]
    >`
      select s.rules_outcome as rules, s.ai_outcome as ai, e.status as final,
             count(*)::int as n
      from email_ai_shadow s join inbound_emails e on e.id = s.inbound_email_id
      where s.created_at >= ${since} and s.error_code is null
      group by 1, 2, 3 order by 4 desc`;
    const count = (f: (r: (typeof matrix)[number]) => boolean) =>
      matrix.filter(f).reduce((a, r) => a + r.n, 0);
    const answered = totals!.answered;
    const same = count((r) => r.rules === r.ai);
    console.log(
      `\nSame outcome as the rules: ${same}/${answered} (${pct(same, answered)})`,
    );
    console.log(
      `\nWhere they differ (rules → AI, and what actually happened):`,
    );
    for (const r of matrix.filter((r) => r.rules !== r.ai))
      console.log(
        `  rules ${r.rules.padEnd(7)} → AI ${r.ai.padEnd(7)}  email ended ${r.final.padEnd(12)} ${r.n}`,
      );
    console.log(`
Reading the differences:
  rules process → AI ignore   AI says "not an order". Check: did these become real
                              orders (ended "parsed")? Those would be lost with the AI on.
  rules ignore  → AI process  AI found an order the rules skipped: gained with the AI on.
  rules ignore  → AI review   AI would ask the user about an unclear email.`);

    const [fields] = await sql<
      {
        both: number;
        agree: number;
        ai_only: number;
        rules_only: number;
        totals: number;
        totals_agree: number;
      }[]
    >`
      select
        count(*) filter (where order_number_agrees is not null)::int as both,
        count(*) filter (where order_number_agrees)::int as agree,
        count(*) filter (where ai_found_order_number and not rules_found_order_number)::int as ai_only,
        count(*) filter (where not ai_found_order_number and rules_found_order_number)::int as rules_only,
        count(*) filter (where total_agrees is not null)::int as totals,
        count(*) filter (where total_agrees)::int as totals_agree
      from email_ai_shadow where created_at >= ${since} and error_code is null`;
    const f = fields!;
    console.log(`
Order numbers: both found ${f.both}, same ${f.agree} (${pct(f.agree, f.both)}); only the AI found one ${f.ai_only}; only the rules ${f.rules_only}
Totals: both found ${f.totals}, same ${f.totals_agree} (${pct(f.totals_agree, f.totals)})`);

    const cats = await sql<{ ai_category: string; n: number; conf: number }[]>`
      select ai_category, count(*)::int as n, round(avg(ai_confidence)::numeric, 2)::float as conf
      from email_ai_shadow where created_at >= ${since} and error_code is null
      group by 1 order by 2 desc`;
    console.log(`\nAI categories (avg confidence):`);
    for (const c of cats)
      console.log(
        `  ${c.ai_category.padEnd(22)} ${String(c.n).padStart(5)}  ${c.conf}`,
      );
  } finally {
    await sql.end();
  }
}

main().catch((err: unknown) => {
  console.error(err instanceof Error ? err.message : err);
  process.exit(1);
});
