import {
  chatCompletionsProvider,
  type StructuredOutput,
} from "@/lib/ingest/ai/providers/openai-compatible";
import type { EmailAIProvider } from "@/lib/ingest/ai/types";

/**
 * Groq API (OpenAI-compatible; see openai-compatible.ts), the production
 * provider (docs/AI_EMAIL_PROGRESS.md D1). Groq's terms: API inputs and
 * outputs are not used for training and not kept by default. The free tier
 * allows about 4 emails a minute per model; past that Groq answers 429, which
 * is "AI busy" (retryable), as for any provider.
 */
export function groqProvider(opts: {
  apiKey: string;
  model: string;
  baseUrl: string;
  structuredOutput: StructuredOutput;
  /**
   * Passed as Groq's `reasoning_effort` when set, for reasoning models
   * (e.g. "none" turns thinking off on Qwen3, "low" on GPT-OSS). Unset sends
   * nothing: other models reject the field.
   */
  reasoningEffort?: string;
  fetch?: typeof fetch;
  timeoutMs?: number;
}): EmailAIProvider {
  const { reasoningEffort, ...rest } = opts;
  return chatCompletionsProvider({
    ...rest,
    name: "groq",
    extraBody: reasoningEffort
      ? { reasoning_effort: reasoningEffort }
      : undefined,
  });
}
