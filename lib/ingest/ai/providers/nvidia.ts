import {
  chatCompletionsProvider,
  type StructuredOutput,
} from "@/lib/ingest/ai/providers/openai-compatible";
import type { EmailAIProvider } from "@/lib/ingest/ai/types";

/**
 * NVIDIA API (OpenAI-compatible; see openai-compatible.ts).
 *
 * The free NVIDIA API trial is for testing with synthetic emails only (no
 * production, no personal data): see provider-config.ts and plan §2.
 */

export { parseJsonContent } from "@/lib/ingest/ai/providers/openai-compatible";
export type NvidiaStructuredOutput = StructuredOutput;

export function nvidiaProvider(opts: {
  apiKey: string;
  model: string;
  baseUrl: string;
  structuredOutput: StructuredOutput;
  /** "off": ask reasoning models not to think first (much faster). */
  thinking?: "off" | "default";
  fetch?: typeof fetch;
  timeoutMs?: number;
}): EmailAIProvider {
  const { thinking = "off", ...rest } = opts;
  return chatCompletionsProvider({
    ...rest,
    name: "nvidia",
    extraBody:
      thinking === "off"
        ? { chat_template_kwargs: { enable_thinking: false } }
        : undefined,
  });
}
