import { env, type Env } from "@/lib/env";
import { anthropicProvider } from "@/lib/ingest/ai/providers/anthropic";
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
  if (e.VERCEL_ENV === "production" && !e.NVIDIA_PRODUCTION_ALLOWED)
    return { provider: null, reason: "nvidia_trial_not_for_production" };
  if (!e.NVIDIA_API_KEY) return { provider: null, reason: "missing_key" };
  if (!e.NVIDIA_MODEL) return { provider: null, reason: "missing_model" };
  return { provider: "nvidia", reason };
}

let warned = false;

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
  if (choice.provider === "anthropic")
    return anthropicProvider({
      apiKey: e.ANTHROPIC_API_KEY!,
      model: e.LLM_PARSE_MODEL,
    });
  return nvidiaProvider({
    apiKey: e.NVIDIA_API_KEY!,
    model: e.NVIDIA_MODEL!,
    baseUrl: e.NVIDIA_BASE_URL,
    structuredOutput: e.NVIDIA_STRUCTURED_OUTPUT,
    thinking: e.NVIDIA_THINKING,
  });
}
