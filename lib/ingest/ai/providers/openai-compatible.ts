import { emailUnderstandingJsonSchema } from "@/lib/ingest/ai/schema";
import {
  AIProviderError,
  type AIProviderName,
  type EmailAIProvider,
  type EmailPrompt,
} from "@/lib/ingest/ai/types";

/**
 * Shared adapter for OpenAI-compatible chat completions APIs (NVIDIA, Groq),
 * with plain fetch: no new dependency. Structured output support differs per
 * model, so the mode is configurable: "json_schema" (constrained decoding) or
 * "json_object" (any valid JSON; the schema is then given in the prompt).
 * Either way the answer is validated by understand-email.ts, never trusted.
 */

export type StructuredOutput = "json_schema" | "json_object";

const TIMEOUT_MS = 20_000;

export function chatCompletionsProvider(opts: {
  name: AIProviderName;
  apiKey: string;
  model: string;
  baseUrl: string;
  structuredOutput: StructuredOutput;
  /** Vendor-specific request fields (e.g. how a reasoning model thinks). */
  extraBody?: Record<string, unknown>;
  fetch?: typeof fetch;
  timeoutMs?: number;
}): EmailAIProvider {
  const doFetch = opts.fetch ?? fetch;
  const url = `${opts.baseUrl.replace(/\/+$/, "")}/chat/completions`;

  return {
    name: opts.name,
    model: opts.model,
    async understandEmail({ system, user }: EmailPrompt) {
      const schema = emailUnderstandingJsonSchema();
      const body = {
        model: opts.model,
        temperature: 0,
        max_tokens: 4000,
        stream: false,
        messages: [
          {
            role: "system",
            content:
              opts.structuredOutput === "json_object"
                ? `${system}\n\nThe JSON must match this JSON Schema exactly:\n${JSON.stringify(schema)}`
                : system,
          },
          { role: "user", content: user },
        ],
        response_format:
          opts.structuredOutput === "json_schema"
            ? {
                type: "json_schema",
                json_schema: {
                  name: "email_understanding",
                  schema,
                  strict: true,
                },
              }
            : { type: "json_object" },
        ...opts.extraBody,
      };

      const controller = new AbortController();
      const timer = setTimeout(
        () => controller.abort(),
        opts.timeoutMs ?? TIMEOUT_MS,
      );
      let res: Response;
      try {
        res = await doFetch(url, {
          method: "POST",
          headers: {
            authorization: `Bearer ${opts.apiKey}`,
            "content-type": "application/json",
            accept: "application/json",
          },
          body: JSON.stringify(body),
          signal: controller.signal,
        });
      } catch (error) {
        throw controller.signal.aborted ||
          (error instanceof Error && error.name === "AbortError")
          ? new AIProviderError("llm_timeout", true)
          : new AIProviderError("llm_unavailable", true);
      } finally {
        clearTimeout(timer);
      }

      if (!res.ok) throw statusError(res.status);

      let json: unknown;
      try {
        json = await res.json();
      } catch {
        throw new AIProviderError("llm_invalid_output", false);
      }
      const choice = (
        json as {
          choices?: {
            finish_reason?: string | null;
            message?: { content?: string | null; refusal?: string | null };
          }[];
        }
      )?.choices?.[0];
      if (!choice?.message)
        throw new AIProviderError("llm_invalid_output", false);
      if (choice.message.refusal) return { output: null, refused: true };
      // Cut off mid-answer: the JSON can't be complete.
      if (choice.finish_reason === "length")
        return { output: null, refused: false };
      return {
        output: parseJsonContent(choice.message.content),
        refused: false,
      };
    },
  };
}

function statusError(status: number): AIProviderError {
  if (status === 401 || status === 403)
    return new AIProviderError("llm_auth", false, status);
  if (status === 408) return new AIProviderError("llm_timeout", true, status);
  if (status === 429 || status >= 500)
    return new AIProviderError("llm_unavailable", true, status);
  return new AIProviderError("llm_error", false, status);
}

/**
 * The message text as JSON, allowing a leading <think>…</think> block (some
 * reasoning models put it in the answer) and a ```json fence; null if it
 * isn't JSON.
 */
export function parseJsonContent(content: string | null | undefined): unknown {
  if (!content) return null;
  const trimmed = content.replace(/^\s*<think>[\s\S]*?<\/think>/i, "").trim();
  const fenced = /^```(?:json)?\s*([\s\S]*?)\s*```$/i.exec(trimmed);
  try {
    return JSON.parse(fenced ? fenced[1] : trimmed);
  } catch {
    return null;
  }
}
