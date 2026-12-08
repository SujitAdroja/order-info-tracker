import { z } from "zod";

/**
 * Server environment, validated with zod.
 *
 * Validation is lazy (on first access) so `next build` can run without
 * production secrets. Variables for later phases are optional for now and
 * get tightened when those phases land.
 */

const optionalString = z
  .string()
  .trim()
  .transform((v) => (v === "" ? undefined : v))
  .optional();

const intFromString = (fallback: number) =>
  z.coerce.number().int().positive().default(fallback);

export const envSchema = z
  .object({
    NODE_ENV: z
      .enum(["development", "test", "production"])
      .default("development"),

    // Database
    DATABASE_URL: z.url({ protocol: /^postgres(ql)?$/ }),

    // Auth.js
    AUTH_SECRET: z.string().min(32, "AUTH_SECRET must be at least 32 chars"),
    AUTH_URL: optionalString.pipe(z.url().optional()),
    AUTH_GOOGLE_ID: optionalString,
    AUTH_GOOGLE_SECRET: optionalString,

    // Outbound email (magic links now, reminder fallback later)
    RESEND_API_KEY: optionalString,
    EMAIL_FROM: z.string().min(3).default("KeepTrack <no-reply@keeptrack.app>"),

    // Inbound email
    INBOUND_DOMAIN: z
      .string()
      .regex(/^[a-z0-9.-]+\.[a-z]{2,}$/i, "INBOUND_DOMAIN must be a hostname")
      .default("in.keeptrack.app"),
    // Resend inbound (default): webhook signing secret + Receiving API.
    RESEND_WEBHOOK_SECRET: optionalString,
    RESEND_API_BASE_URL: optionalString
      .pipe(z.url().optional())
      .transform((v) => v ?? "https://api.resend.com"),
    // Postmark inbound (alternative): Basic auth on the webhook URL.
    INBOUND_WEBHOOK_USER: optionalString,
    INBOUND_WEBHOOK_PASSWORD: optionalString,

    // Connected email (Gmail import): optional; hidden unless both are set.
    // Separate from AUTH_GOOGLE_*: signing in with Google never reads mail.
    GMAIL_OAUTH_CLIENT_ID: optionalString,
    GMAIL_OAUTH_CLIENT_SECRET: optionalString,
    // Overridable for tests (a local mock of Google).
    GOOGLE_OAUTH_AUTHORIZE_URL: optionalString
      .pipe(z.url().optional())
      .transform((v) => v ?? "https://accounts.google.com/o/oauth2/v2/auth"),
    GOOGLE_OAUTH_BASE_URL: optionalString
      .pipe(z.url().optional())
      .transform((v) => v ?? "https://oauth2.googleapis.com"),
    GMAIL_API_BASE_URL: optionalString
      .pipe(z.url().optional())
      .transform((v) => v ?? "https://gmail.googleapis.com"),

    // LLM (Phase 3+)
    ANTHROPIC_API_KEY: optionalString,
    // Haiku tier per the plan (Section 3). Overridable without a code change.
    LLM_PARSE_MODEL: z
      .string()
      .trim()
      .transform((v) => v || "claude-haiku-5-5")
      .default("claude-haiku-5-5"),
    LLM_DAILY_USER_CAP: intFromString(30),
    LLM_DAILY_GLOBAL_CAP: intFromString(2000),

    // Phase 7: AI email understanding (docs/AI_EMAIL_UNDERSTANDING_PLAN.md §5).
    // Unset → Claude when ANTHROPIC_API_KEY is set, otherwise off.
    EMAIL_AI_PROVIDER: optionalString.pipe(
      z.enum(["anthropic", "nvidia", "groq", "none"]).optional(),
    ),
    // Phase 7E: "true" = the AI reads emails but only records what it would
    // have done (email_ai_shadow); the rules decide every outcome.
    EMAIL_AI_SHADOW: optionalString.transform((v) => v === "true"),
    NVIDIA_API_KEY: optionalString,
    NVIDIA_BASE_URL: optionalString
      .pipe(z.url().optional())
      .transform((v) => v ?? "https://integrate.api.nvidia.com/v1"),
    NVIDIA_MODEL: optionalString,
    NVIDIA_STRUCTURED_OUTPUT: optionalString
      .pipe(z.enum(["json_schema", "json_object"]).optional())
      // json_object by default: in 7D, Nemotron under schema-constrained
      // decoding looped until the token limit on half the emails; with
      // json_object (schema in the prompt, answer validated) it didn't.
      .transform((v) => v ?? "json_object"),
    // Reasoning models (e.g. Nemotron) think before answering by default,
    // which is slow and unneeded for extraction. "off" asks the model not to
    // (chat_template_kwargs.enable_thinking=false); "default" sends nothing,
    // for models that reject that option.
    NVIDIA_THINKING: optionalString
      .pipe(z.enum(["off", "default"]).optional())
      .transform((v) => v ?? "off"),
    // The free NVIDIA trial forbids production use and personal data (plan
    // §2). Only "true" after a paid plan's terms allow both.
    NVIDIA_PRODUCTION_ALLOWED: optionalString.transform((v) => v === "true"),
    // Groq API (OpenAI-compatible); the production provider (D1). Free tier ≈ 4 emails/minute.
    GROQ_API_KEY: optionalString,
    GROQ_BASE_URL: optionalString
      .pipe(z.url().optional())
      .transform((v) => v ?? "https://api.groq.com/openai/v1"),
    GROQ_MODEL: optionalString,
    GROQ_STRUCTURED_OUTPUT: optionalString
      .pipe(z.enum(["json_schema", "json_object"]).optional())
      .transform((v) => v ?? "json_object"),
    // Sent as reasoning_effort for reasoning models ("none" on Qwen3, "low"
    // on GPT-OSS); unset sends nothing.
    GROQ_REASONING_EFFORT: optionalString,
    // Vercel sets this: "production" | "preview" | "development".
    VERCEL_ENV: optionalString,

    // Encryption (Phase 3+). 32 bytes, base64.
    DATA_ENCRYPTION_KEY: optionalString.pipe(
      z
        .string()
        .refine(
          (v) => Buffer.from(v, "base64").length === 32,
          "DATA_ENCRYPTION_KEY must be 32 bytes, base64-encoded",
        )
        .optional(),
    ),

    // Push (Phase 5)
    VAPID_PUBLIC_KEY: optionalString,
    VAPID_PRIVATE_KEY: optionalString,
    VAPID_SUBJECT: optionalString.pipe(
      z
        .string()
        .regex(
          /^(mailto:|https:\/\/)/,
          "VAPID_SUBJECT must be a mailto: or https:// URL",
        )
        .optional(),
    ),

    // EC-SEC-04: sign-in emails per network per hour (tests raise it).
    SIGNIN_IP_LIMIT_PER_HOUR: intFromString(20),

    // Cron + errors
    CRON_SECRET: optionalString,
    // Only during a key change: the old key, so data not yet re-encrypted
    // stays readable (docs/OPERATIONS.md → "Changing the encryption key").
    DATA_ENCRYPTION_KEY_PREVIOUS: optionalString.pipe(
      z
        .string()
        .refine(
          (v) => Buffer.from(v, "base64").length === 32,
          "DATA_ENCRYPTION_KEY_PREVIOUS must be 32 bytes, base64-encoded",
        )
        .optional(),
    ),
    SENTRY_DSN: optionalString,
    // Shown on the Privacy/Terms pages (set before inviting other people).
    CONTACT_EMAIL: optionalString.pipe(z.email().optional()),

    // Dev/test only: write magic links to this folder instead of sending.
    E2E_MAGIC_LINK_DIR: optionalString,
  })
  .superRefine((env, ctx) => {
    const googlePair = [env.AUTH_GOOGLE_ID, env.AUTH_GOOGLE_SECRET];
    if (googlePair.filter(Boolean).length === 1) {
      ctx.addIssue({
        code: "custom",
        path: ["AUTH_GOOGLE_ID"],
        message: "Set both AUTH_GOOGLE_ID and AUTH_GOOGLE_SECRET, or neither",
      });
    }
    const gmailPair = [
      env.GMAIL_OAUTH_CLIENT_ID,
      env.GMAIL_OAUTH_CLIENT_SECRET,
    ];
    if (gmailPair.filter(Boolean).length === 1) {
      ctx.addIssue({
        code: "custom",
        path: ["GMAIL_OAUTH_CLIENT_ID"],
        message:
          "Set both GMAIL_OAUTH_CLIENT_ID and GMAIL_OAUTH_CLIENT_SECRET, or neither",
      });
    }
    if (env.NODE_ENV === "production") {
      const postmark = Boolean(
        env.INBOUND_WEBHOOK_USER && env.INBOUND_WEBHOOK_PASSWORD,
      );
      if (!env.RESEND_WEBHOOK_SECRET && !postmark) {
        ctx.addIssue({
          code: "custom",
          path: ["RESEND_WEBHOOK_SECRET"],
          message:
            "Inbound email needs RESEND_WEBHOOK_SECRET (Resend) or INBOUND_WEBHOOK_USER/PASSWORD (Postmark) in production",
        });
      }
      for (const key of [
        "DATA_ENCRYPTION_KEY",
        "CRON_SECRET",
        "VAPID_PUBLIC_KEY",
        "VAPID_PRIVATE_KEY",
        "VAPID_SUBJECT",
      ] as const) {
        if (!env[key]) {
          ctx.addIssue({
            code: "custom",
            path: [key],
            message: `${key} is required in production`,
          });
        }
      }
      if (!env.RESEND_API_KEY) {
        ctx.addIssue({
          code: "custom",
          path: ["RESEND_API_KEY"],
          message: "RESEND_API_KEY is required in production (magic links)",
        });
      }
      if (env.E2E_MAGIC_LINK_DIR) {
        ctx.addIssue({
          code: "custom",
          path: ["E2E_MAGIC_LINK_DIR"],
          message: "E2E_MAGIC_LINK_DIR must not be set in production",
        });
      }
    }
  });

export type Env = z.infer<typeof envSchema>;

export function parseEnv(source: Record<string, string | undefined>): Env {
  const result = envSchema.safeParse(source);
  if (!result.success) {
    // Only variable names and messages, never values.
    const issues = result.error.issues
      .map((i) => `  - ${i.path.join(".") || "(root)"}: ${i.message}`)
      .join("\n");
    throw new Error(`Invalid environment variables:\n${issues}`);
  }
  return result.data;
}

let cached: Env | undefined;

export function env(): Env {
  cached ??= parseEnv(process.env);
  return cached;
}

/**
 * The LLM fallback is optional: without a key, emails that no store template
 * can read become a pre-filled "needs review" draft (plan B).
 */
export function llmEnabled(): boolean {
  return Boolean(env().ANTHROPIC_API_KEY);
}

/** Keys that can open stored data: current first, then the previous one. */
export function decryptionKeys(): string[] {
  const e = env();
  return [e.DATA_ENCRYPTION_KEY, e.DATA_ENCRYPTION_KEY_PREVIOUS].filter(
    (k): k is string => Boolean(k),
  );
}

export function googleAuthEnabled(): boolean {
  const e = env();
  return Boolean(e.AUTH_GOOGLE_ID && e.AUTH_GOOGLE_SECRET);
}

/** Connected email (Gmail import) needs its OAuth client and the encryption key. */
export function gmailImportEnabled(): boolean {
  const e = env();
  return Boolean(
    e.GMAIL_OAUTH_CLIENT_ID &&
    e.GMAIL_OAUTH_CLIENT_SECRET &&
    e.DATA_ENCRYPTION_KEY,
  );
}
