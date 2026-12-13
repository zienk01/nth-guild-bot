import { z } from 'zod';

function emptyToUndefined(value: unknown): unknown {
  if (typeof value === 'string' && value.trim() === '') {
    return undefined;
  }
  return value;
}

function optionalNonEmptyString() {
  return z.preprocess(emptyToUndefined, z.string().trim().min(1).optional());
}

function parseEnvBoolean(defaultValue: boolean) {
  return z.preprocess((value) => {
    const cleaned = emptyToUndefined(value);
    if (cleaned === undefined) {
      return undefined;
    }
    if (typeof cleaned === 'boolean') {
      return cleaned;
    }
    if (typeof cleaned === 'string') {
      const normalized = cleaned.trim().toLowerCase();
      if (normalized === 'true' || normalized === '1' || normalized === 'yes') {
        return true;
      }
      if (normalized === 'false' || normalized === '0' || normalized === 'no') {
        return false;
      }
    }
    return cleaned;
  }, z.boolean().default(defaultValue));
}

const envSchema = z.object({
  NODE_ENV: z.preprocess(
    emptyToUndefined,
    z.enum(['development', 'test', 'production']).default('development'),
  ),
  LOG_LEVEL: z.preprocess(
    emptyToUndefined,
    z.enum(['fatal', 'error', 'warn', 'info', 'debug', 'trace', 'silent']).default('debug'),
  ),
  DEBUG_HTTP_HOST: z.preprocess(
    emptyToUndefined,
    z.string().trim().min(1).default('127.0.0.1'),
  ),
  DEBUG_HTTP_PORT: z.preprocess(
    emptyToUndefined,
    z.coerce.number().int().min(0).max(65535).default(3099),
  ),
  DEFAULT_TIMEZONE: z.preprocess(
    emptyToUndefined,
    z.string().trim().min(1).default('Asia/Ho_Chi_Minh'),
  ),

  DISCORD_TOKEN: z.preprocess(
    emptyToUndefined,
    z.string({ error: 'DISCORD_TOKEN is required (Discord Bot Token).' }).trim().min(1),
  ),
  DISCORD_CLIENT_ID: z.preprocess(
    emptyToUndefined,
    z.string({ error: 'DISCORD_CLIENT_ID is required (Discord Application ID).' }).trim().min(1),
  ),
  DISCORD_DEV_GUILD_ID: optionalNonEmptyString(),

  DATABASE_URL: z.preprocess(
    emptyToUndefined,
    z
      .string({ error: 'DATABASE_URL is required (PostgreSQL connection URI).' })
      .trim()
      .regex(/^postgres(ql)?:\/\//i, 'DATABASE_URL must start with postgres:// or postgresql://'),
  ),

  GOOGLE_SERVICE_ACCOUNT_EMAIL: optionalNonEmptyString(),
  GOOGLE_PRIVATE_KEY: optionalNonEmptyString(),
  GOOGLE_TEST_SHEET_ID: optionalNonEmptyString(),

  TTS_DEFAULT_VOICE: z.preprocess(
    emptyToUndefined,
    z.string().trim().min(1).default('vi-VN-HoaiMyNeural'),
  ),
  TTS_FALLBACK_ENABLED: parseEnvBoolean(true),

  GEMINI_API_KEY: optionalNonEmptyString(),
  GEMINI_MODEL: z.preprocess(
    emptyToUndefined,
    z.string().trim().min(1).default('gemini-2.5-flash'),
  ),
  CLOUDFLARE_ACCOUNT_ID: optionalNonEmptyString(),
  CLOUDFLARE_API_TOKEN: optionalNonEmptyString(),
  CLOUDFLARE_AI_MODEL: z.preprocess(
    emptyToUndefined,
    z.string().trim().min(1).default('@cf/meta/llama-3.1-8b-instruct'),
  ),

  DISCORD_CLIENT_SECRET: optionalNonEmptyString(),
  AUTH_SECRET: optionalNonEmptyString(),
  NEXT_PUBLIC_APP_URL: optionalNonEmptyString(),
});

export type AppEnv = z.infer<typeof envSchema>;

/**
 * Validate runtime environment variables and apply NTH Guild Bot defaults.
 * Throws a descriptive error listing missing or malformed keys.
 */
export function loadEnv(source: Record<string, string | undefined> = process.env): AppEnv {
  const parsed = envSchema.safeParse(source);
  if (!parsed.success) {
    const details = parsed.error.issues
      .map((issue) => {
        const key = issue.path.length > 0 ? issue.path.join('.') : 'ENV';
        return `  - ${key}: ${issue.message}`;
      })
      .join('\n');
    throw new Error(
      `Invalid environment configuration (Cấu hình biến môi trường không hợp lệ):\n${details}`,
    );
  }
  return parsed.data;
}
