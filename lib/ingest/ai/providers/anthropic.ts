import Anthropic from "@anthropic-ai/sdk";
import { zodOutputFormat } from "@anthropic-ai/sdk/helpers/zod";
import { emailUnderstandingSchema } from "@/lib/ingest/ai/schema";
import {
  AIProviderError,
  type EmailAIProvider,
  type EmailPrompt,
} from "@/lib/ingest/ai/types";

/**
 * Claude through the official SDK (already a dependency). Structured output
 * via messages.parse + zodOutputFormat, low effort (a reading task), no
 * tools, 20 s timeout and one SDK retry, as the fallback always had.
 */
export function anthropicProvider(opts: {
  apiKey: string;
  model: string;
  client?: Pick<Anthropic, "messages">;
}): EmailAIProvider {
  const client =
    opts.client ??
    new Anthropic({ apiKey: opts.apiKey, timeout: 20_000, maxRetries: 1 });
  return {
    name: "anthropic",
    model: opts.model,
    async understandEmail({ system, user }: EmailPrompt) {
      try {
        const response = await client.messages.parse({
          model: opts.model,
          max_tokens: 8000,
          system,
          messages: [{ role: "user", content: user }],
          output_config: {
            effort: "low",
            format: zodOutputFormat(emailUnderstandingSchema),
          },
        });
        return {
          output: response.parsed_output ?? null,
          refused: response.stop_reason === "refusal",
        };
      } catch (error) {
        throw toProviderError(error);
      }
    },
  };
}

function toProviderError(error: unknown): AIProviderError {
  if (error instanceof AIProviderError) return error;
  if (error instanceof Anthropic.APIConnectionTimeoutError)
    return new AIProviderError("llm_timeout", true);
  if (
    error instanceof Anthropic.AuthenticationError ||
    error instanceof Anthropic.PermissionDeniedError
  )
    return new AIProviderError("llm_auth", false, error.status);
  if (
    error instanceof Anthropic.RateLimitError ||
    error instanceof Anthropic.InternalServerError ||
    error instanceof Anthropic.APIConnectionError
  )
    return new AIProviderError("llm_unavailable", true);
  if (error instanceof Anthropic.APIError && (error.status ?? 0) >= 500)
    return new AIProviderError("llm_unavailable", true, error.status);
  // The SDK couldn't parse the structured output: treat as invalid output.
  if (
    error instanceof Anthropic.AnthropicError &&
    !(error instanceof Anthropic.APIError)
  )
    return new AIProviderError("llm_invalid_output", false);
  return new AIProviderError("llm_error", false);
}
