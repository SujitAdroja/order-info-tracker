/**
 * Phase 7D: run the email AI over labelled emails and score it.
 *
 *   npx tsx scripts/eval-email-ai.ts                 check the set + rules baseline (free, no AI)
 *   npx tsx scripts/eval-email-ai.ts --yes           call the configured provider on every case
 *   npx tsx scripts/eval-email-ai.ts --yes --provider anthropic
 *   npx tsx scripts/eval-email-ai.ts --yes --only refund
 *   npx tsx scripts/eval-email-ai.ts --yes --drills  failure drills (bad key, timeout)
 *   npx tsx scripts/eval-email-ai.ts --yes --timeout-ms 90000   measure past the 20 s app limit (NVIDIA)
 *   npx tsx scripts/eval-email-ai.ts --set private --yes --provider anthropic
 *
 * Calls cost money (Claude) or trial quota (NVIDIA), so nothing is sent
 * without --yes. The synthetic set lives in tests/fixtures/ai-eval/; your own
 * labelled emails go in the git-ignored .eval-private/ and are refused for
 * NVIDIA (the trial forbids personal data, docs/AI_EMAIL_UNDERSTANDING_PLAN.md §2).
 * Results go to .eval-results/ (git-ignored) and hold no email text.
 */
import "dotenv/config";
import { mkdir, readdir, readFile, writeFile } from "node:fs/promises";
import path from "node:path";
import Anthropic from "@anthropic-ai/sdk";
import { env, type Env } from "@/lib/env";
import {
  evalFileSchema,
  formatReport,
  rulesOutcome,
  scoreCase,
  senderDomain,
  summarize,
  type EvalCase,
} from "@/lib/ingest/ai/eval";
import {
  chooseProvider,
  emailAIProvider,
} from "@/lib/ingest/ai/provider-config";
import { anthropicProvider } from "@/lib/ingest/ai/providers/anthropic";
import { nvidiaProvider } from "@/lib/ingest/ai/providers/nvidia";
import type { EmailAIProvider } from "@/lib/ingest/ai/types";
import {
  understandEmail,
  type UnderstandResult,
} from "@/lib/ingest/ai/understand-email";
import { redact } from "@/lib/ingest/redact";

const ROOT = process.cwd(); // run from the project root
const SETS = {
  synthetic: path.join(ROOT, "tests/fixtures/ai-eval"),
  private: path.join(ROOT, ".eval-private"),
} as const;

type Args = {
  yes: boolean;
  set: keyof typeof SETS;
  provider: "anthropic" | "nvidia" | undefined;
  only: string | undefined;
  concurrency: number;
  drills: boolean;
  timeoutMs: number | undefined;
};

function parseArgs(argv: string[]): Args {
  const value = (flag: string) => {
    const i = argv.indexOf(flag);
    return i >= 0 ? argv[i + 1] : undefined;
  };
  const set = value("--set") ?? "synthetic";
  if (set !== "synthetic" && set !== "private")
    throw new Error(`--set must be synthetic or private`);
  const provider = value("--provider");
  if (provider && provider !== "anthropic" && provider !== "nvidia")
    throw new Error(`--provider must be anthropic or nvidia`);
  return {
    yes: argv.includes("--yes"),
    set,
    provider: provider as Args["provider"],
    only: value("--only"),
    concurrency: Math.max(1, Number(value("--concurrency") ?? 2) || 2),
    drills: argv.includes("--drills"),
    timeoutMs: value("--timeout-ms")
      ? Number(value("--timeout-ms"))
      : undefined,
  };
}

const normId = (s: string) => s.replace(/[\s#-]/g, "").toUpperCase();

async function loadSet(dir: string): Promise<EvalCase[]> {
  let files: string[];
  try {
    files = (await readdir(dir)).filter((f) => f.endsWith(".json")).sort();
  } catch {
    throw new Error(`No evaluation set at ${path.relative(ROOT, dir)}/`);
  }
  const cases: EvalCase[] = [];
  const problems: string[] = [];
  for (const f of files) {
    const parsed = evalFileSchema.safeParse(
      JSON.parse(await readFile(path.join(dir, f), "utf8")),
    );
    if (!parsed.success) {
      problems.push(
        ...parsed.error.issues.map(
          (i) => `${f}: ${i.path.join(".")} ${i.message}`,
        ),
      );
      continue;
    }
    cases.push(...parsed.data);
  }
  const seen = new Set<string>();
  for (const c of cases) {
    if (seen.has(c.id)) problems.push(`duplicate id ${c.id}`);
    seen.add(c.id);
    // A label the email doesn't support would score the AI wrong for being right.
    for (const o of c.expect.orders ?? [])
      if (o.order_number && !normId(c.text).includes(normId(o.order_number)))
        problems.push(`${c.id}: order ${o.order_number} isn't in the text`);
  }
  if (problems.length)
    throw new Error(`Evaluation set has problems:\n  ${problems.join("\n  ")}`);
  return cases;
}

function inputFor(c: EvalCase) {
  const domain = senderDomain(c.from);
  return {
    // Same redaction as the real pipeline (process.ts step 6).
    text: redact(c.text, domain),
    subject: c.subject,
    senderDomain: domain,
    emailDate: c.date.slice(0, 10), // YYYY-MM-DD, as parseLooseDate gives
  };
}

async function pool<T, R>(
  items: T[],
  n: number,
  fn: (t: T, i: number) => Promise<R>,
): Promise<R[]> {
  const out = new Array<R>(items.length);
  let next = 0;
  await Promise.all(
    Array.from({ length: Math.min(n, items.length) }, async () => {
      while (next < items.length) {
        const i = next++;
        out[i] = await fn(items[i]!, i);
      }
    }),
  );
  return out;
}

/** Failure drills: a wrong key and an impossible timeout must fail cleanly. */
async function drills(e: Env, name: "anthropic" | "nvidia", c: EvalCase) {
  const quiet = () => {};
  const badKey: EmailAIProvider =
    name === "anthropic"
      ? anthropicProvider({
          apiKey: "sk-ant-invalid-eval-drill",
          model: e.LLM_PARSE_MODEL,
        })
      : nvidiaProvider({
          apiKey: "invalid-eval-drill",
          model: e.NVIDIA_MODEL!,
          baseUrl: e.NVIDIA_BASE_URL,
          structuredOutput: e.NVIDIA_STRUCTURED_OUTPUT,
          thinking: e.NVIDIA_THINKING,
        });
  const slow: EmailAIProvider =
    name === "anthropic"
      ? anthropicProvider({
          apiKey: e.ANTHROPIC_API_KEY!,
          model: e.LLM_PARSE_MODEL,
          client: new Anthropic({
            apiKey: e.ANTHROPIC_API_KEY!,
            timeout: 1,
            maxRetries: 0,
          }),
        })
      : nvidiaProvider({
          apiKey: e.NVIDIA_API_KEY!,
          model: e.NVIDIA_MODEL!,
          baseUrl: e.NVIDIA_BASE_URL,
          structuredOutput: e.NVIDIA_STRUCTURED_OUTPUT,
          thinking: e.NVIDIA_THINKING,
          timeoutMs: 1,
        });
  const checks: [string, EmailAIProvider, string, boolean][] = [
    ["wrong key", badKey, "llm_auth", false],
    ["timeout", slow, "llm_timeout", true],
  ];
  let failed = 0;
  for (const [label, p, code, retryable] of checks) {
    const r = await understandEmail(inputFor(c), p, quiet);
    const pass = !r.ok && r.error === code && r.retryable === retryable;
    if (!pass) failed++;
    console.log(
      `  ${pass ? "✓" : "✗"} ${label}: ${r.ok ? "answered" : `${r.error} retryable=${r.retryable}`} (want ${code} retryable=${retryable})`,
    );
  }
  return failed;
}

async function main() {
  const args = parseArgs(process.argv.slice(2));
  let cases = await loadSet(SETS[args.set]);
  if (args.only) cases = cases.filter((c) => c.id.includes(args.only!));
  if (!cases.length) throw new Error("No cases match.");

  // Free: what the rules alone do with this set.
  const rules = cases.map((c) => ({ c, r: rulesOutcome(c) }));
  const rulesRight = rules.filter(({ c, r }) =>
    c.expect.outcome.includes(r.outcome),
  );
  const rulesLost = rules.filter(
    ({ c, r }) =>
      r.outcome === "ignore" && !c.expect.outcome.includes("ignore"),
  );
  console.log(
    `${cases.length} ${args.set} cases OK. Rules alone: outcome right ` +
      `${rulesRight.length}/${cases.length}, order emails ignored ${rulesLost.length}` +
      (rulesLost.length
        ? ` (${rulesLost.map(({ c }) => c.id).join(", ")})`
        : ""),
  );

  const base = env();
  const e: Env = {
    ...base,
    EMAIL_AI_PROVIDER: args.provider ?? base.EMAIL_AI_PROVIDER,
  };
  const choice = chooseProvider(e);
  if (!choice.provider) {
    console.log(
      `\nNo AI provider (${choice.reason}). Set EMAIL_AI_PROVIDER and its key/model in .env, or pass --provider.`,
    );
    return;
  }
  if (args.set === "private" && choice.provider === "nvidia")
    throw new Error(
      "Refusing: your own emails must not go to the NVIDIA trial (plan §2). Use --provider anthropic.",
    );
  // --timeout-ms is for measuring only: the app always uses 20 s.
  const provider =
    args.timeoutMs && choice.provider === "nvidia"
      ? nvidiaProvider({
          apiKey: e.NVIDIA_API_KEY!,
          model: e.NVIDIA_MODEL!,
          baseUrl: e.NVIDIA_BASE_URL,
          structuredOutput: e.NVIDIA_STRUCTURED_OUTPUT,
          thinking: e.NVIDIA_THINKING,
          timeoutMs: args.timeoutMs,
        })
      : emailAIProvider(e)!;

  if (!args.yes) {
    console.log(
      `\nDry run. With --yes this sends ${cases.length} emails (redacted) to ` +
        `${provider.name} / ${provider.model}` +
        (args.drills ? ", plus 2 failure drills" : "") +
        ".",
    );
    return;
  }

  console.log(`\nCalling ${provider.name} / ${provider.model}…`);
  const quiet = () => {};
  const results: UnderstandResult[] = await pool(
    cases,
    args.concurrency,
    async (c, i) => {
      const r = await understandEmail(inputFor(c), provider, quiet);
      process.stdout.write(
        `  ${i + 1}/${cases.length} ${c.id}: ${r.ok ? r.understanding.category : r.error}\n`,
      );
      return r;
    },
  );
  const scores = cases.map((c, i) => scoreCase(c, results[i]!));
  const report = summarize(cases, scores, results);
  console.log(
    "\n" +
      formatReport(report, {
        provider: provider.name,
        model: provider.model,
        set: args.set,
      }),
  );

  let drillFailures = 0;
  if (args.drills) {
    console.log("\nFailure drills:");
    drillFailures = await drills(e, provider.name, cases[0]!);
  }

  const dir = path.join(ROOT, ".eval-results");
  await mkdir(dir, { recursive: true });
  const file = path.join(
    dir,
    `${new Date().toISOString().replace(/[:.]/g, "-")}-${provider.name}-${args.set}.json`,
  );
  await writeFile(
    file,
    JSON.stringify(
      {
        provider: provider.name,
        model: provider.model,
        set: args.set,
        report,
        scores,
      },
      null,
      2,
    ),
  );
  console.log(`\nSaved ${path.relative(ROOT, file)}`);
  if (drillFailures) process.exitCode = 1;
}

main().catch((err: unknown) => {
  console.error(err instanceof Error ? err.message : err);
  process.exit(1);
});
