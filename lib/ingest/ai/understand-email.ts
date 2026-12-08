import { buildEmailPrompt } from "@/lib/ingest/ai/prompt";
import {
  toUnderstanding,
  type EmailUnderstanding,
} from "@/lib/ingest/ai/schema";
import {
  AIProviderError,
  type AIErrorCode,
  type AIProviderName,
  type EmailAIProvider,
  type EmailUnderstandingInput,
} from "@/lib/ingest/ai/types";

export type UnderstandResult =
  | {
      ok: true;
      understanding: EmailUnderstanding;
      provider: AIProviderName;
      model: string;
      ms: number;
    }
  | {
      ok: false;
      error: AIErrorCode;
      retryable: boolean;
      provider: AIProviderName | null;
      ms: number;
    };

/**
 * One email through the configured provider: call, validate, and one more
 * try if the answer doesn't fit the schema (plan §5). Never throws; the
 * caller keeps the rule-based result when this fails. Logs codes only, never
 * the email, the prompt or the answer.
 */
export async function understandEmail(
  input: EmailUnderstandingInput,
  provider: EmailAIProvider | null,
  log: (line: string) => void = (line) => console.info(line),
): Promise<UnderstandResult> {
  const started = Date.now();
  if (!provider)
    return {
      ok: false,
      error: "llm_disabled",
      retryable: false,
      provider: null,
      ms: 0,
    };

  const prompt = buildEmailPrompt(input);
  const done = (r: UnderstandResult) => {
    log(
      `[email-ai] provider=${provider.name} model=${provider.model} ms=${r.ms} ` +
        (r.ok
          ? `result=ok category=${r.understanding.category} orders=${r.understanding.orders.length}`
          : `result=${r.error} retryable=${r.retryable}`),
    );
    return r;
  };

  for (let attempt = 0; attempt < 2; attempt++) {
    try {
      const { output, refused } = await provider.understandEmail(prompt);
      if (refused)
        return done({
          ok: false,
          error: "llm_refused",
          retryable: false,
          provider: provider.name,
          ms: Date.now() - started,
        });
      const understanding = toUnderstanding(output);
      if (understanding)
        return done({
          ok: true,
          understanding,
          provider: provider.name,
          model: provider.model,
          ms: Date.now() - started,
        });
      // Didn't fit the schema: one more try.
    } catch (error) {
      const e =
        error instanceof AIProviderError
          ? error
          : new AIProviderError("llm_error", false);
      if (e.code === "llm_invalid_output" && attempt === 0) continue;
      return done({
        ok: false,
        error: e.code,
        retryable: e.retryable,
        provider: provider.name,
        ms: Date.now() - started,
      });
    }
  }
  return done({
    ok: false,
    error: "llm_invalid_output",
    retryable: false,
    provider: provider.name,
    ms: Date.now() - started,
  });
}
