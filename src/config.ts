import { createHash } from 'node:crypto';
import { z } from 'zod';

const schema = z.object({
  BOT_TOKEN: z.string().min(10),
  DATABASE_URL: z.string().min(1),
  ADMIN_IDS: z
    .string()
    .default('')
    .transform((s) =>
      s
        .split(',')
        .map((x) => x.trim())
        .filter(Boolean)
        .map(Number)
        .filter((n) => Number.isFinite(n)),
    ),
  PUBLIC_URL: z
    .string()
    .optional()
    .transform((v) => (v?.trim() ? v.trim().replace(/\/+$/, '') : undefined)),
  TUNNEL_METRICS_URL: z
    .string()
    .optional()
    .transform((v) => (v?.trim() ? v.trim() : undefined)),
  // Sign-up without a QR code (someone just opens the bot). They are active at once, like QR sign-ups.
  OPEN_SIGNUP: z
    .enum(['true', 'false'])
    .default('true')
    .transform((v) => v === 'true'),
  PORT: z.coerce.number().default(9134),
  // Batch years in the Ethiopian calendar, "oldest-newest". The newest is the latest batch shown at sign-up.
  BATCH_YEARS: z
    .string()
    .regex(/^\d{4}-\d{4}$/, 'BATCH_YEARS must look like 2014-2019')
    .default('2014-2019')
    .transform((v) => {
      const [a, b] = v.split('-').map(Number) as [number, number];
      return { min: Math.min(a, b), max: Math.max(a, b) };
    }),
  TIMEZONE: z.string().default('Africa/Addis_Ababa'),
  ADMIN_USERNAME: z.string().trim().min(1).default('admin'),
  ADMIN_PASSWORD: z
    .string()
    .optional()
    .transform((v) => (v?.trim() ? v.trim() : undefined)),
});

const parsed = schema.safeParse(process.env);
if (!parsed.success) {
  console.error('Invalid environment:', parsed.error.flatten().fieldErrors);
  process.exit(1);
}

export const config = {
  ...parsed.data,
  // Derived, stable secret Telegram echoes back on every webhook call.
  WEBHOOK_SECRET: createHash('sha256').update(`wh:${parsed.data.BOT_TOKEN}`).digest('hex').slice(0, 48),
  // Derived HMAC key for browser fallback tokens and web scanner sessions.
  SESSION_SECRET: createHash('sha256')
    .update(`sess:${parsed.data.BOT_TOKEN}:${parsed.data.ADMIN_PASSWORD ?? ''}`)
    .digest('hex'),
};

/** Owners are the IDs in ADMIN_IDS. They can add and remove other admins from inside the bot. */
export const isOwner = (telegramId: number) => config.ADMIN_IDS.includes(telegramId);

/** Resolves PUBLIC_URL from env or an active Cloudflare quick-tunnel sidecar if configured. */
export async function ensurePublicUrl(): Promise<string | undefined> {
  if (config.PUBLIC_URL) return config.PUBLIC_URL;
  if (!config.TUNNEL_METRICS_URL) return undefined;
  try {
    const res = await fetch(config.TUNNEL_METRICS_URL, { signal: AbortSignal.timeout(2000) });
    if (!res.ok) return undefined;
    const data = (await res.json()) as { hostname?: string };
    if (data?.hostname && /^[a-z0-9.-]+$/i.test(data.hostname)) {
      config.PUBLIC_URL = `https://${data.hostname}`;
      return config.PUBLIC_URL;
    }
  } catch {
    /* tunnel may still be connecting */
  }
  return undefined;
}
