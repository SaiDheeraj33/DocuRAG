import { createHmac, timingSafeEqual } from 'node:crypto';
import { env } from '../env';

/**
 * Short-lived bearer tokens for the two requests that go from the browser
 * straight to the API host instead of through the web origin: file uploads
 * (too large for the web host's proxy) and the streamed chat reply (which a
 * proxy may buffer). The browser gets a token from the cookie-authenticated
 * `/api/token` route and uses it within a few minutes.
 */

const key = createHmac('sha256', env.BETTER_AUTH_SECRET).update('docurag/api-token/v1').digest();
const sign = (payload: string) => createHmac('sha256', key).update(payload).digest('base64url');

export const TOKEN_TTL_SECONDS = 600;

export function issueToken(userId: string, ttlSeconds = TOKEN_TTL_SECONDS): string {
  const payload = Buffer.from(
    JSON.stringify({ u: userId, e: Math.floor(Date.now() / 1000) + ttlSeconds }),
  ).toString('base64url');
  return `${payload}.${sign(payload)}`;
}

export function verifyToken(token: string): string | null {
  const [payload, signature, extra] = token.split('.');
  if (!payload || !signature || extra !== undefined) return null;
  const expected = Buffer.from(sign(payload));
  const given = Buffer.from(signature);
  if (expected.length !== given.length || !timingSafeEqual(expected, given)) return null;
  try {
    const { u, e } = JSON.parse(Buffer.from(payload, 'base64url').toString('utf8')) as {
      u?: unknown;
      e?: unknown;
    };
    if (typeof u !== 'string' || typeof e !== 'number' || e < Date.now() / 1000) return null;
    return u;
  } catch {
    return null;
  }
}
