import { env, type Env } from "@/lib/env";
import { anthropicProvider } from "@/lib/ingest/ai/providers/anthropic";
import { groqProvider } from "@/lib/ingest/ai/providers/groq";
import { nvidiaProvider } from "@/lib/ingest/ai/providers/nvidia";
import type { AIProviderName, EmailAIProvider } from "@/lib/ingest/ai/types";

export type ProviderChoice =
  | { provider: AIProviderName; reason: "configured" | "default" }
  | {
      provider: null;
      reason:
        | "off"
        | "missing_key"
        | "missing_model"
        | "nvidia_trial_not_for_production";
    };

type ConfigEnv = Pick<
  Env,
  | "EMAIL_AI_PROVIDER"
  | "ANTHROPIC_API_KEY"
  | "NVIDIA_API_KEY"
  | "NVIDIA_MODEL"
  | "NVIDIA_PRODUCTION_ALLOWED"
  | "GROQ_API_KEY"
  | "GROQ_MODEL"
  | "VERCEL_ENV"
>;

/**
 * Which AI provider reads emails: decided here and nowhere else (plan §5).
 * Unset EMAIL_AI_PROVIDER keeps today's behaviour (Claude when its key is
 * set). NVIDIA is refused in production unless explicitly allowed, because
 * the free trial forbids production use and personal data (plan §2): a
 * wrong setting falls back to rules only rather than sending real mail.
 */
export function chooseProvider(e: ConfigEnv): ProviderChoice {
  const wanted =
    e.EMAIL_AI_PROVIDER ?? (e.ANTHROPIC_API_KEY ? "anthropic" : "none");
  const reason = e.EMAIL_AI_PROVIDER ? "configured" : "default";
  if (wanted === "none") return { provider: null, reason: "off" };
  if (wanted === "anthropic")
    return e.ANTHROPIC_API_KEY
      ? { provider: "anthropic", reason }
      : { provider: null, reason: "missing_key" };
  if (wanted === "groq") {
    if (!e.GROQ_API_KEY) return { provider: null, reason: "missing_key" };
    if (!e.GROQ_MODEL) return { provider: null, reason: "missing_model" };
    return { provider: "groq", reason };
  }
  if (e.VERCEL_ENV === "production" && !e.NVIDIA_PRODUCTION_ALLOWED)
    return { provider: null, reason: "nvidia_trial_not_for_production" };
  if (!e.NVIDIA_API_KEY) return { provider: null, reason: "missing_key" };
  if (!e.NVIDIA_MODEL) return { provider: null, reason: "missing_model" };
  return { provider: "nvidia", reason };
}

let warned = false;

/**
 * Builds a provider from settings. `apiKey`/`timeoutMs` overrides are for the
 * eval script's measurements and failure drills only.
 */
export function buildProvider(
  name: AIProviderName,
  e: Env,
  o: { apiKey?: string; timeoutMs?: number } = {},
): EmailAIProvider {
  if (name === "anthropic")
    return anthropicProvider({
      apiKey: o.apiKey ?? e.ANTHROPIC_API_KEY!,
      model: e.LLM_PARSE_MODEL,
    });
  if (name === "groq")
    return groqProvider({
      apiKey: o.apiKey ?? e.GROQ_API_KEY!,
      model: e.GROQ_MODEL!,
      baseUrl: e.GROQ_BASE_URL,
      structuredOutput: e.GROQ_STRUCTURED_OUTPUT,
      reasoningEffort: e.GROQ_REASONING_EFFORT,
      timeoutMs: o.timeoutMs,
    });
  return nvidiaProvider({
    apiKey: o.apiKey ?? e.NVIDIA_API_KEY!,
    model: e.NVIDIA_MODEL!,
    baseUrl: e.NVIDIA_BASE_URL,
    structuredOutput: e.NVIDIA_STRUCTURED_OUTPUT,
    thinking: e.NVIDIA_THINKING,
    timeoutMs: o.timeoutMs,
  });
}

/** The configured provider, or null when AI reading is off. */
export function emailAIProvider(e: Env = env()): EmailAIProvider | null {
  const choice = chooseProvider(e);
  if (!choice.provider) {
    if (choice.reason !== "off" && !warned) {
      warned = true;
      console.warn(`[email-ai] disabled: ${choice.reason}`);
    }
    return null;
  }
  return buildProvider(choice.provider, e);
}
