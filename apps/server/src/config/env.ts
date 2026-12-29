import { z } from 'zod';

const BooleanStringSchema = z
  .enum(['true', 'false', '1', '0'])
  .optional()
  .default('false')
  .transform((v) => v === 'true' || v === '1');

export const EnvSchema = z.object({
  NODE_ENV: z.enum(['development', 'production', 'test']).default('development'),
  HOST: z.string().min(1).default('0.0.0.0'),
  PORT: z.coerce.number().int().min(1).max(65535).default(3001),
  APP_SECRET: z
    .string()
    .min(32, 'APP_SECRET must be at least 32 characters long for AES-256-GCM key derivation'),
  DB_PATH: z.string().min(1).default('./data/calvora.db'),
  COOKIE_SECURE: BooleanStringSchema,
  SESSION_TTL_DAYS: z.coerce.number().int().min(1).max(365).default(30),
  CORS_ORIGIN: z.string().optional().default(''),
});

export type Env = z.infer<typeof EnvSchema>;
export type EnvConfig = Env;

export function loadEnv(source: Record<string, string | undefined> = process.env): Env {
  const parsed = EnvSchema.safeParse(source);
  if (!parsed.success) {
    const issues = parsed.error.issues
      .map((i) => `${i.path.join('.') || 'env'}: ${i.message}`)
      .join('; ');
    throw new Error(`Invalid environment configuration: ${issues}`);
  }
  return parsed.data;
}
