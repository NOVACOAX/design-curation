import { createHash, createHmac, timingSafeEqual } from 'node:crypto';
import type { MiddlewareHandler } from 'hono';
import { getCookie } from 'hono/cookie';

export const SESSION_COOKIE = 'dc_session';
export const SESSION_MAX_AGE_S = 31_536_000;
/** Signed media links stay valid for 7 days. */
export const MEDIA_LINK_TTL_S = 604_800;

const hmacHex = (key: string, message: string): string => createHmac('sha256', key).update(message).digest('hex');
const sha256 = (value: string): Buffer => createHash('sha256').update(value).digest();

/** Constant time. Compares SHA-256 digests, so the lengths may differ. */
export function tokensEqual(a: string, b: string): boolean {
  return timingSafeEqual(sha256(a), sha256(b));
}

/** What the `dc_session` cookie holds: an HMAC of a fixed label, so the token itself never sits in a cookie. */
export function sessionValue(token: string): string {
  return hmacHex(token, 'session-v1');
}

export function signMediaPath(relPath: string, exp: number, key: string): string {
  return hmacHex(key, `${relPath}\n${exp}`);
}

export function verifyMediaSignature(
  relPath: string,
  exp: string | undefined,
  sig: string | undefined,
  key: string,
  nowS: number,
): 'ok' | 'expired' | 'invalid' {
  if (!exp || !sig || !/^\d{1,15}$/.test(exp) || !/^[0-9a-f]{64}$/.test(sig)) return 'invalid';
  if (!tokensEqual(sig, signMediaPath(relPath, Number(exp), key))) return 'invalid';
  return nowS > Number(exp) ? 'expired' : 'ok';
}

/** `<base>/media/<encoded segments>`, signed when a key is given. `relPath` is the decoded path under `library/refs/`. */
export function mediaLink(base: string, relPath: string, key: string | null, nowS: number = Math.floor(Date.now() / 1000)): string {
  const url = `${base.replace(/\/+$/, '')}/media/${relPath.split('/').map(encodeURIComponent).join('/')}`;
  if (key === null) return url;
  const exp = nowS + MEDIA_LINK_TTL_S;
  return `${url}?exp=${exp}&sig=${signMediaPath(relPath, exp, key)}`;
}

function hasValidCredentials(token: string, cookie: string | undefined, authorization: string | undefined): boolean {
  if (cookie !== undefined && tokensEqual(cookie, sessionValue(token))) return true;
  const bearer = /^Bearer\s+(.+)$/i.exec(authorization ?? '');
  return bearer !== null && tokensEqual(bearer[1].trim(), token);
}

/** Same decoding as the `/media/*` route: percent-decoded path after `/media/`, or null if malformed. */
function decodedMediaPath(pathname: string): string | null {
  try {
    return decodeURIComponent(pathname.slice('/media/'.length));
  } catch {
    return null;
  }
}

export function authMiddleware(getToken: () => string | null): MiddlewareHandler {
  return async (c, next) => {
    const token = getToken();
    if (token === null) return next();

    const { pathname } = new URL(c.req.url);
    const method = c.req.method;
    if (method === 'GET' && pathname === '/healthz') return c.json({ ok: true });
    // Browsers and the dashboard fetch the manifest and icons without credentials.
    if (method === 'GET' && (pathname === '/manifest.webmanifest' || pathname.startsWith('/icons/'))) return next();
    if ((method === 'GET' && pathname === '/login') || (method === 'POST' && pathname === '/api/session')) return next();

    const isMedia = pathname.startsWith('/media/');
    if (isMedia && (c.req.query('exp') !== undefined || c.req.query('sig') !== undefined)) {
      const rel = decodedMediaPath(pathname);
      const verdict = rel === null
        ? 'invalid'
        : verifyMediaSignature(rel, c.req.query('exp'), c.req.query('sig'), token, Math.floor(Date.now() / 1000));
      if (verdict === 'ok') return next();
      if (verdict === 'expired') return c.json({ error: 'Link expired; call get_ref again for fresh links.' }, 403);
    }

    if (hasValidCredentials(token, getCookie(c, SESSION_COOKIE), c.req.header('authorization'))) return next();

    const apiLike = pathname === '/mcp' || pathname.startsWith('/mcp/') || pathname.startsWith('/api/') || isMedia;
    if (apiLike || method !== 'GET') return c.json({ error: 'Token required' }, 401);
    return c.redirect('/login', 302);
  };
}
