import { createHmac, timingSafeEqual } from 'node:crypto';

export type TelegramUser = { id: number; username?: string; firstName?: string };

/**
 * Verifies Telegram Mini App `initData` (HMAC-SHA256 with key derived from the bot token).
 * Returns the verified user, or null. Identity must ONLY come from here or a bot-signed token.
 */
export function verifyInitData(
  initData: string,
  botToken: string,
  maxAgeSec = 86_400,
  nowMs = Date.now(),
): TelegramUser | null {
  const params = new URLSearchParams(initData);
  const hash = params.get('hash');
  if (!hash || !/^[0-9a-f]{64}$/i.test(hash)) return null;
  params.delete('hash');

  const dataCheckString = [...params.entries()]
    .sort(([a], [b]) => (a < b ? -1 : a > b ? 1 : 0))
    .map(([k, v]) => `${k}=${v}`)
    .join('\n');

  const secret = createHmac('sha256', 'WebAppData').update(botToken).digest();
  const calc = createHmac('sha256', secret).update(dataCheckString).digest();
  const given = Buffer.from(hash, 'hex');
  if (calc.length !== given.length || !timingSafeEqual(calc, given)) return null;

  const authDate = Number(params.get('auth_date'));
  if (!authDate || nowMs / 1000 - authDate > maxAgeSec) return null;

  try {
    const u = JSON.parse(params.get('user') ?? 'null') as { id?: number; username?: string; first_name?: string } | null;
    if (!u || typeof u.id !== 'number') return null;
    return { id: u.id, username: u.username, firstName: u.first_name };
  } catch {
    return null;
  }
}

function signPayload(payload: Record<string, unknown>, keyMaterial: string, prefix: string): string {
  const encoded = Buffer.from(JSON.stringify(payload), 'utf8').toString('base64url');
  const sig = createHmac('sha256', `cc:${prefix}:${keyMaterial}`).update(encoded).digest('base64url');
  return `${prefix}.${encoded}.${sig}`;
}

function verifyPayload<T extends { exp?: number }>(token: string, keyMaterial: string, prefix: string, nowMs = Date.now()): T | null {
  const parts = token.trim().split('.');
  if (parts.length !== 3 || parts[0] !== prefix) return null;
  const [, encoded, sig] = parts;
  if (!encoded || !sig) return null;
  const expected = createHmac('sha256', `cc:${prefix}:${keyMaterial}`).update(encoded).digest('base64url');
  const a = Buffer.from(sig);
  const b = Buffer.from(expected);
  if (a.length !== b.length || !timingSafeEqual(a, b)) return null;
  try {
    const parsed = JSON.parse(Buffer.from(encoded, 'base64url').toString('utf8')) as T;
    if (!parsed || typeof parsed.exp !== 'number' || parsed.exp * 1000 < nowMs) return null;
    return parsed;
  } catch {
    return null;
  }
}

/** Signed browser fallback token issued by the bot so iOS Telegram in-app browser & Safari work seamlessly. */
export function signBrowserToken(
  user: TelegramUser,
  botToken: string,
  ttlSec = 7 * 86_400,
  nowMs = Date.now(),
): string {
  return signPayload(
    {
      id: user.id,
      username: user.username,
      firstName: user.firstName,
      exp: Math.floor(nowMs / 1000) + ttlSec,
    },
    botToken,
    'br',
  );
}

export function verifyBrowserToken(token: string, botToken: string, nowMs = Date.now()): TelegramUser | null {
  const data = verifyPayload<{ id?: number; username?: string; firstName?: string; exp?: number }>(token, botToken, 'br', nowMs);
  if (!data || typeof data.id !== 'number') return null;
  return { id: data.id, username: data.username, firstName: data.firstName };
}

/** Accepts either `tma <initData>` (Mini App) or `bearer <browserToken>` (browser fallback). */
export function resolveAuthHeader(header: string | undefined, botToken: string): TelegramUser | null {
  if (!header) return null;
  if (header.startsWith('tma ')) return verifyInitData(header.slice(4), botToken);
  if (header.startsWith('bearer ') || header.startsWith('Bearer ')) return verifyBrowserToken(header.slice(7), botToken);
  return null;
}

/** Signed session token for the /scanner web login interface. */
export function signScannerToken(username: string, secret: string, ttlSec = 12 * 3600, nowMs = Date.now()): string {
  return signPayload({ u: username, exp: Math.floor(nowMs / 1000) + ttlSec }, secret, 'sc');
}

export function verifyScannerToken(token: string, secret: string, nowMs = Date.now()): { username: string } | null {
  const data = verifyPayload<{ u?: string; exp?: number }>(token, secret, 'sc', nowMs);
  if (!data || typeof data.u !== 'string' || !data.u) return null;
  return { username: data.u };
}
