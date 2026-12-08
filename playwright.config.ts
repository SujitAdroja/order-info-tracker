import path from "node:path";
import { defineConfig, devices } from "@playwright/test";
import webpush from "web-push";

const PORT = 3100;
const baseURL = `http://localhost:${PORT}`;
const SHADOW_PORT = 3101;
/** Phase 7E: the app with EMAIL_AI_SHADOW=true (email-ai-shadow.spec.ts). */
export const SHADOW_URL = `http://localhost:${SHADOW_PORT}`;
export const MAGIC_LINK_DIR = path.join(
  __dirname,
  "test-results",
  "magic-links",
);

/** Test-only secrets, independent of whatever is in `.env`. */
export const E2E_SECRETS = {
  INBOUND_WEBHOOK_USER: "e2e-postmark",
  INBOUND_WEBHOOK_PASSWORD: "e2e-inbound-password",
  CRON_SECRET: "e2e-cron-secret",
  DATA_ENCRYPTION_KEY: Buffer.alloc(32, 42).toString("base64"),
  INBOUND_DOMAIN: "in.keeptrack.app",
  RESEND_WEBHOOK_SECRET: `whsec_${Buffer.alloc(32, 7).toString("base64")}`,
  // Only the local mock below ever sees this key.
  RESEND_API_KEY: "re_e2e_mock",
};

/** Throwaway VAPID keys for the test server (pushes only reach the local mock). */
const vapid = webpush.generateVAPIDKeys();

export const MOCK_RESEND_URL = "http://localhost:3199";
export const MOCK_GOOGLE_URL = "http://localhost:3198";
export const MOCK_NVIDIA_URL = "http://localhost:3197";

export default defineConfig({
  testDir: "./tests/e2e",
  // Runs against `next dev` (on-demand compiles), so keep it serial with roomy timeouts.
  fullyParallel: false,
  workers: 1,
  timeout: 120_000, // cold dev-mode compiles can take ~45s on first hit
  expect: { timeout: 15_000 },
  forbidOnly: !!process.env.CI,
  retries: process.env.CI ? 2 : 0,
  reporter: process.env.CI ? "github" : "list",
  use: { baseURL, trace: "on-first-retry" },
  projects: [
    { name: "mobile-chrome", use: { ...devices["Pixel 7"] } },
    { name: "desktop-chrome", use: { ...devices["Desktop Chrome"] } },
  ],
  webServer: [
    {
      command: "node tests/e2e/mocks/resend-api.mjs",
      url: MOCK_RESEND_URL,
      reuseExistingServer: !process.env.CI,
      timeout: 10_000,
    },
    {
      command: "node tests/e2e/mocks/google-api.mjs",
      url: MOCK_GOOGLE_URL,
      reuseExistingServer: !process.env.CI,
      timeout: 10_000,
    },
    {
      command: "node tests/e2e/mocks/nvidia-api.mjs",
      url: MOCK_NVIDIA_URL,
      reuseExistingServer: !process.env.CI,
      timeout: 10_000,
    },
    {
      command: `npx next dev --port ${PORT}`,
      url: baseURL,
      reuseExistingServer: !process.env.CI,
      timeout: 120_000,
      env: appEnv(baseURL, ".next-e2e"),
    },
    {
      // Phase 7E: the same app in AI shadow mode, for email-ai-shadow.spec.ts.
      command: `npx next dev --port ${SHADOW_PORT}`,
      url: SHADOW_URL,
      reuseExistingServer: !process.env.CI,
      timeout: 120_000,
      env: {
        ...appEnv(SHADOW_URL, ".next-e2e-shadow"),
        EMAIL_AI_SHADOW: "true",
      },
    },
  ],
});

/** The app server's environment (the shadow server adds one flag). */
function appEnv(url: string, distDir: string): Record<string, string> {
  return {
    NEXT_DIST_DIR: distDir,
    AUTH_URL: url,
    // Magic links are written here instead of emailed (dev/test only).
    E2E_MAGIC_LINK_DIR: MAGIC_LINK_DIR,
    ...E2E_SECRETS,
    RESEND_API_BASE_URL: MOCK_RESEND_URL,
    // Connected email runs its real OAuth flow against a local mock.
    GMAIL_OAUTH_CLIENT_ID: "e2e-gmail-client.apps.example",
    GMAIL_OAUTH_CLIENT_SECRET: "e2e-gmail-secret",
    GOOGLE_OAUTH_AUTHORIZE_URL: `${MOCK_GOOGLE_URL}/o/oauth2/v2/auth`,
    GOOGLE_OAUTH_BASE_URL: MOCK_GOOGLE_URL,
    GMAIL_API_BASE_URL: MOCK_GOOGLE_URL,
    VAPID_PUBLIC_KEY: vapid.publicKey,
    VAPID_PRIVATE_KEY: vapid.privateKey,
    VAPID_SUBJECT: "mailto:e2e@example.test",
    // Every test signs up from localhost.
    SIGNIN_IP_LIMIT_PER_HOUR: "100000",
    // AI reading goes to a local mock (Phase 7): it answers only emails
    // marked "[ai:…]" and refuses the rest, so every other test runs the
    // rule-based path as before. Never a real provider, never money.
    ANTHROPIC_API_KEY: "",
    EMAIL_AI_PROVIDER: "nvidia",
    NVIDIA_API_KEY: "e2e-nvidia-key",
    NVIDIA_BASE_URL: `${MOCK_NVIDIA_URL}/v1`,
    NVIDIA_MODEL: "e2e/mock-model",
    NVIDIA_STRUCTURED_OUTPUT: "json_schema",
    VERCEL_ENV: "",
    LLM_DAILY_USER_CAP: "100000",
    LLM_DAILY_GLOBAL_CAP: "100000",
    EMAIL_AI_SHADOW: "false",
  };
}
