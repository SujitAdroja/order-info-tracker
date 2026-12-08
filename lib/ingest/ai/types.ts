/**
 * Phase 7 provider contract (docs/AI_EMAIL_UNDERSTANDING_PLAN.md §5). Every
 * AI vendor implements EmailAIProvider; nothing outside lib/ingest/ai knows
 * which one is in use.
 */

export type AIProviderName = "anthropic" | "nvidia" | "groq";

/** What a provider is given: already redacted, never the raw email. */
export type EmailUnderstandingInput = {
  /** Redacted plain-text body (see lib/ingest/redact.ts). */
  text: string;
  subject: string;
  senderDomain: string | null;
  /** YYYY-MM-DD when known. */
  emailDate: string | null;
};

/** The two prompt parts every provider sends (lib/ingest/ai/prompt.ts). */
export type EmailPrompt = { system: string; user: string };

/**
 * A provider's raw answer. `output` is unvalidated (understand-email.ts
 * checks it); `refused` means the model declined to answer.
 */
export type ProviderResponse = { output: unknown; refused: boolean };

export interface EmailAIProvider {
  readonly name: AIProviderName;
  readonly model: string;
  understandEmail(prompt: EmailPrompt): Promise<ProviderResponse>;
}

/** Shared with the existing LLM fallback (lib/ingest/llm.ts). */
export type AIErrorCode =
  | "llm_disabled"
  | "llm_timeout"
  | "llm_unavailable"
  | "llm_invalid_output"
  | "llm_refused"
  | "llm_auth"
  | "llm_error";

/** Thrown by providers; `retryable` decides whether the email is tried later. */
export class AIProviderError extends Error {
  constructor(
    readonly code: AIErrorCode,
    readonly retryable: boolean,
    readonly status?: number,
  ) {
    super(code);
    this.name = "AIProviderError";
  }
}
