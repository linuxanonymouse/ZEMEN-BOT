import { randomBytes } from 'node:crypto';
import { eq } from 'drizzle-orm';
import QRCode from 'qrcode';
import { config } from '../config.js';
import { db } from '../db/client.js';
import { students, type Student } from '../db/schema.js';

/** Generates an unguessable 128-bit URL-safe token for a member's personal QR pass. */
export function newMemberToken(): string {
  return randomBytes(16).toString('base64url');
}

/** Ensures a student has a persistent memberToken (backfilling older rows on demand). */
export async function ensureMemberToken(student: Pick<Student, 'id' | 'memberToken'>): Promise<string> {
  if (student.memberToken) return student.memberToken;
  const token = newMemberToken();
  const [updated] = await db
    .update(students)
    .set({ memberToken: token })
    .where(eq(students.id, student.id))
    .returning({ memberToken: students.memberToken });
  return updated?.memberToken ?? token;
}

/** Payload encoded in a student's personal QR code. Opens /scanner?token=... when scanned by a phone camera. */
export function memberQrPayload(token: string): string {
  return config.PUBLIC_URL ? `${config.PUBLIC_URL}/scanner?token=${encodeURIComponent(token)}` : `CCA:${token}`;
}

/** Renders a member QR code as a PNG buffer (for Telegram bot) and/or Data URL (for Mini App / web). */
export async function renderMemberQr(token: string) {
  const payload = memberQrPayload(token);
  const opts = {
    width: 512,
    margin: 2,
    color: { dark: '#062B13', light: '#FFFFFF' },
  };
  const [png, dataUrl] = await Promise.all([QRCode.toBuffer(payload, opts), QRCode.toDataURL(payload, opts)]);
  return { payload, png, dataUrl };
}

/**
 * Extracts a member token from a scanned QR payload (full URL, CCA:<token>, or bare token).
 * Also returns numeric Telegram ID if the admin typed a numeric ID manually.
 */
export function parseScanInput(raw: string): { kind: 'token'; token: string } | { kind: 'telegramId'; telegramId: number } | null {
  const s = raw.trim();
  if (!s) return null;

  // URL form: https://.../scanner?token=XXXX
  if (/^https?:\/\//i.test(s)) {
    try {
      const u = new URL(s);
      const t = u.searchParams.get('token')?.trim();
      if (t && /^[A-Za-z0-9_-]{16,64}$/.test(t)) return { kind: 'token', token: t };
    } catch {
      return null;
    }
  }

  // Prefixed form: CCA:XXXX
  if (s.toUpperCase().startsWith('CCA:')) {
    const t = s.slice(4).trim();
    if (/^[A-Za-z0-9_-]{16,64}$/.test(t)) return { kind: 'token', token: t };
  }

  // Numeric Telegram ID fallback for manual lookup
  if (/^\d{5,15}$/.test(s)) {
    return { kind: 'telegramId', telegramId: Number(s) };
  }

  // Raw token
  if (/^[A-Za-z0-9_-]{16,64}$/.test(s)) return { kind: 'token', token: s };
  return null;
}
