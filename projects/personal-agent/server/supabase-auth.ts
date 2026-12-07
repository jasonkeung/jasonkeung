import { createHmac, createPublicKey, timingSafeEqual, verify, type KeyObject } from 'node:crypto';
import { z } from 'zod';
import { HttpError } from './http-error.js';

export interface SupabaseAuthConfig {
  url: string;
  anonKey: string;
  ownerId: string;
  jwtSecret?: string;
  fetch?: typeof fetch;
}

const uuid = z.string().regex(/^[0-9a-f]{8}(?:-[0-9a-f]{4}){3}-[0-9a-f]{12}$/i);
const publishableKey = /^sb_publishable_[A-Za-z0-9._-]+$/;
const jwtFormat = /^([A-Za-z0-9_-]+)\.([A-Za-z0-9_-]+)\.([A-Za-z0-9_-]+)$/;
const maxPendingUserRequests = 32;
const algorithm = z.enum(['ES256', 'RS256', 'EdDSA']);
const headerSchema = z.object({
  alg: z.union([algorithm, z.literal('HS256')]),
  kid: z.string().min(1).optional(),
  crit: z.never().optional(),
  b64: z.literal(true).optional(),
});
const claimsSchema = z.object({
  iss: z.string(),
  aud: z.union([z.string(), z.array(z.string())]),
  exp: z.number(),
  nbf: z.number().optional(),
  sub: uuid,
});
const jwksSchema = z.object({ keys: z.array(z.unknown()) });
const jwkSchema = z.object({
  kid: z.string().min(1),
  alg: algorithm.optional(),
  use: z.literal('sig').optional(),
  key_ops: z.array(z.string()).optional(),
  kty: z.enum(['EC', 'RSA', 'OKP']),
  crv: z.string().optional(),
  x: z.string().optional(),
  y: z.string().optional(),
  n: z.string().optional(),
  e: z.string().optional(),
});
const userSchema = z.object({ id: uuid });

function parseSupabaseUrl(raw: string): string {
  let parsed: URL;
  try {
    parsed = new URL(raw);
  } catch {
    throw new Error('SUPABASE_URL must be a valid http(s) URL.');
  }
  if ((parsed.protocol !== 'http:' && parsed.protocol !== 'https:') || parsed.username || parsed.password || parsed.search || parsed.hash) {
    throw new Error('SUPABASE_URL must be an http(s) URL without credentials, query parameters, or fragments.');
  }
  return `${parsed.origin}${parsed.pathname.replace(/\/+$/, '')}`;
}

function validatePublicKey(key: string) {
  if (publishableKey.test(key)) return;
  const parts = jwtFormat.exec(key);
  if (parts) {
    try {
      if (z.object({ role: z.literal('anon') }).safeParse(decode(parts[2])).success) return;
    } catch {
      // Fall through to error.
    }
  }
  throw new Error('SUPABASE_ANON_KEY / SUPABASE_PUBLISHABLE_KEY must be a Supabase publishable key or anon JWT.');
}

export function readSupabaseAuthConfig(env: NodeJS.ProcessEnv): SupabaseAuthConfig | undefined {
  const rawUrl = env.SUPABASE_URL?.trim() ?? '';
  const anonKey = env.SUPABASE_ANON_KEY?.trim() || env.SUPABASE_PUBLISHABLE_KEY?.trim() || '';
  const rawOwnerId = env.PERSONAL_AGENT_OWNER_ID?.trim() || env.SUPABASE_OWNER_ID?.trim() || '';
  const jwtSecret = env.SUPABASE_JWT_SECRET?.trim() || undefined;
  if (!rawUrl && !anonKey && !rawOwnerId && !jwtSecret) return undefined;
  if (!rawUrl || !anonKey || !rawOwnerId) {
    throw new Error('Incomplete Supabase Auth configuration: SUPABASE_URL, SUPABASE_ANON_KEY (or SUPABASE_PUBLISHABLE_KEY), and PERSONAL_AGENT_OWNER_ID (or SUPABASE_OWNER_ID) are all required.');
  }
  const url = parseSupabaseUrl(rawUrl);
  validatePublicKey(anonKey);
  const ownerId = uuid.safeParse(rawOwnerId);
  if (!ownerId.success) {
    throw new Error('PERSONAL_AGENT_OWNER_ID / SUPABASE_OWNER_ID must be a valid UUID.');
  }
  return { url, anonKey, ownerId: ownerId.data, jwtSecret };
}

function decode(part: string): unknown {
  return JSON.parse(Buffer.from(part, 'base64url').toString('utf8'));
}

export function verifySupabase(config: SupabaseAuthConfig) {
  const issuer = `${config.url}/auth/v1`;
  const fetcher = config.fetch ?? fetch;
  const users = new Map<string, { sub: string; expiresAt: number }>();
  const userRequests = new Map<string, Promise<string | null>>();
  type SigningKey = { alg: z.infer<typeof algorithm>; key: KeyObject };
  let keys = new Map<string, SigningKey>();
  let keysExpireAt = 0;
  let nextKeyFetch = 0;
  let keyRequest: Promise<void> | undefined;

  async function fetchKeys() {
    const response = await fetcher(`${issuer}/.well-known/jwks.json`, {
      signal: AbortSignal.timeout(5000), redirect: 'error',
    });
    if (!response.ok) return;
    const updated = new Map<string, SigningKey>();
    for (const candidate of jwksSchema.parse(await response.json()).keys) {
      const result = jwkSchema.safeParse(candidate);
      if (!result.success) continue;
      const jwk = result.data;
      if (jwk.key_ops && !jwk.key_ops.includes('verify')) continue;
      const alg = jwk.kty === 'RSA' ? 'RS256' :
        jwk.kty === 'EC' && jwk.crv === 'P-256' ? 'ES256' :
          jwk.kty === 'OKP' && (jwk.crv === 'Ed25519' || jwk.crv === 'Ed448') ? 'EdDSA' : undefined;
      if (!alg || (jwk.alg && jwk.alg !== alg)) continue;
      try {
        updated.set(jwk.kid, { alg, key: createPublicKey({ key: jwk, format: 'jwk' }) });
      } catch {
        continue;
      }
    }
    keys = updated;
    keysExpireAt = Date.now() + 300_000;
  }

  async function signingKey(kid: string) {
    if (Date.now() < keysExpireAt && keys.has(kid)) return keys.get(kid);
    if (!keyRequest && Date.now() >= nextKeyFetch) {
      if (Date.now() >= keysExpireAt) keys.clear();
      const cached = keysExpireAt !== 0;
      if (cached) nextKeyFetch = Date.now() + 10_000;
      keyRequest = fetchKeys().finally(() => {
        if (!cached && !keys.has(kid)) nextKeyFetch = Date.now() + 10_000;
        keyRequest = undefined;
      });
    }
    await keyRequest;
    return Date.now() < keysExpireAt ? keys.get(kid) : undefined;
  }

  async function fetchUser(token: string, sub: string, exp: number, hash: string) {
    let response: Response;
    try {
      response = await fetcher(`${issuer}/user`, {
        headers: { apikey: config.anonKey, Authorization: `Bearer ${token}` },
        signal: AbortSignal.timeout(5000), redirect: 'error',
      });
    } catch {
      throw new HttpError(503, 'Authentication service temporarily unavailable.');
    }
    if (response.status >= 500 || response.status === 429) {
      throw new HttpError(503, 'Authentication service temporarily unavailable.');
    }
    if (!response.ok) return null;
    const user = userSchema.parse(await response.json());
    const now = Date.now();
    const expiresAt = Math.min(now + 60_000, exp);
    if (expiresAt <= now || user.id.toLowerCase() !== sub.toLowerCase()) return null;
    for (const [key, entry] of users) {
      if (entry.expiresAt <= now) users.delete(key);
    }
    if (users.size >= 256) {
      const oldest = users.keys().next();
      if (!oldest.done) users.delete(oldest.value);
    }
    users.set(hash, { sub: user.id, expiresAt });
    return user.id;
  }

  return async (token: string, hash: string): Promise<string | null> => {
    const parts = jwtFormat.exec(token);
    if (!parts) return null;
    const [, encodedHeader, encodedClaims, encodedSignature] = parts;
    try {
      const { alg, kid } = headerSchema.parse(decode(encodedHeader));
      const { sub, iss, aud, exp, nbf } = claimsSchema.parse(decode(encodedClaims));
      const now = Date.now();
      if (iss !== issuer || !(Array.isArray(aud) ? aud.includes('authenticated') : aud === 'authenticated') ||
          exp <= now / 1000 || (nbf !== undefined && nbf > now / 1000)) return null;

      const message = Buffer.from(`${encodedHeader}.${encodedClaims}`);
      const signature = Buffer.from(encodedSignature, 'base64url');
      if (signature.toString('base64url') !== encodedSignature) return null;
      if (alg === 'HS256') {
        if (signature.length !== 32) return null;
        if (config.jwtSecret) {
          const expected = createHmac('sha256', config.jwtSecret).update(message).digest();
          return timingSafeEqual(signature, expected) ? sub : null;
        }
        const cached = users.get(hash);
        if (cached && cached.expiresAt > now) return cached.sub;
        const pending = userRequests.get(hash);
        if (pending) return await pending;
        if (userRequests.size >= maxPendingUserRequests) {
          throw new HttpError(503, 'Authentication service temporarily unavailable.');
        }
        const request = fetchUser(token, sub, exp * 1000, hash).finally(() => { userRequests.delete(hash); });
        userRequests.set(hash, request);
        return await request;
      }

      if (!kid) return null;
      const signing = await signingKey(kid);
      if (!signing || signing.alg !== alg || Date.now() >= exp * 1000) return null;
      if (alg === 'ES256') {
        return verify('sha256', message, { key: signing.key, dsaEncoding: 'ieee-p1363' }, signature) ? sub : null;
      }
      return verify(alg === 'EdDSA' ? null : 'sha256', message, signing.key, signature) ? sub : null;
    } catch (error) {
      if (error instanceof HttpError) throw error;
      return null;
    }
  };
}
