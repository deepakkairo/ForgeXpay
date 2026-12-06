import crypto from 'crypto';
import type { Request, Response, NextFunction } from 'express';
import { eq, sql, and } from 'drizzle-orm';
import { adminAuth, firebaseProjectId } from '../lib/firebase-admin.ts';
import { db } from '../db/index.ts';
import {
  users,
  roles,
  userRoleAssignments,
  applicationCredentials,
  connectedApplications,
} from '../db/schema.ts';
import { ensureSystemBootstrapped } from './bootstrap.ts';
import { hashApiKey, decryptSensitive, verifyTotpCode, verifyUserSessionToken } from './crypto.ts';
import { recordAuditLog } from './audit.ts';

export type RoleCode = 'SUPER_ADMIN' | 'FINANCE_ADMIN' | 'ADMIN_HQ' | 'EMPLOYEE' | 'CLIENT';

export interface AuthenticatedUser {
  id: string;
  uid: string;
  email: string;
  displayName: string;
  photoUrl: string | null;
  roles: RoleCode[];
  mfaEnabled: boolean;
  lastReauthAt: Date | null;
}

export interface AuthenticatedApp {
  applicationId: string;
  appCode: string;
  appName: string;
  category: string;
  credentialId: string;
  scopes: string[];
}

export interface AuthRequest extends Request {
  authUser?: AuthenticatedUser;
  authApp?: AuthenticatedApp;
}

// Lightweight sliding-window rate limiter
const rateBuckets = new Map<string, { count: number; resetAt: number }>();

export function rateLimit(windowMs: number, maxRequests: number) {
  return (req: Request, res: Response, next: NextFunction) => {
    const key = `${req.ip || 'unknown'}:${req.baseUrl}${req.path}`;
    const now = Date.now();
    const bucket = rateBuckets.get(key);
    if (!bucket || now > bucket.resetAt) {
      rateBuckets.set(key, { count: 1, resetAt: now + windowMs });
      return next();
    }
    bucket.count += 1;
    if (bucket.count > maxRequests) {
      return res.status(429).json({
        error: 'Too many requests. Please wait before retrying.',
        code: 'RATE_LIMIT_EXCEEDED',
      });
    }
    return next();
  };
}

const BOOTSTRAP_ADMIN_EMAIL = (
  process.env.BOOTSTRAP_ADMIN_EMAIL || 'deepakkairoy7gmska@gmail.com'
)
  .trim()
  .toLowerCase();

export async function ensureUserRoles(
  userId: string,
  options?: { email?: string; emailVerified?: boolean }
): Promise<RoleCode[]> {
  await ensureSystemBootstrapped();

  let assigned = await db
    .select({ code: roles.code })
    .from(userRoleAssignments)
    .innerJoin(roles, eq(userRoleAssignments.roleId, roles.id))
    .where(eq(userRoleAssignments.userId, userId));

  const isVerifiedOwner =
    Boolean(options?.emailVerified) &&
    Boolean(options?.email) &&
    options!.email!.trim().toLowerCase() === BOOTSTRAP_ADMIN_EMAIL;

  if (isVerifiedOwner && !assigned.some((r) => r.code === 'SUPER_ADMIN')) {
    const [superAdminRole] = await db
      .select()
      .from(roles)
      .where(eq(roles.code, 'SUPER_ADMIN'))
      .limit(1);
    if (superAdminRole) {
      await db
        .insert(userRoleAssignments)
        .values({ userId, roleId: superAdminRole.id })
        .onConflictDoNothing();
      assigned = [...assigned, { code: 'SUPER_ADMIN' }];
    }
  }

  // If this user has no roles yet: assign SUPER_ADMIN if no SUPER_ADMIN exists yet, else CLIENT
  if (assigned.length === 0) {
    const existingSuperAdmins = await db
      .select({ id: userRoleAssignments.id })
      .from(userRoleAssignments)
      .innerJoin(roles, eq(userRoleAssignments.roleId, roles.id))
      .where(eq(roles.code, 'SUPER_ADMIN'))
      .limit(1);

    const targetRoleCode: RoleCode = existingSuperAdmins.length === 0 ? 'SUPER_ADMIN' : 'CLIENT';
    const [targetRole] = await db
      .select()
      .from(roles)
      .where(eq(roles.code, targetRoleCode))
      .limit(1);

    if (targetRole) {
      await db
        .insert(userRoleAssignments)
        .values({
          userId,
          roleId: targetRole.id,
        })
        .onConflictDoNothing();
      assigned = [{ code: targetRoleCode }];
    }
  }

  return assigned.map((r) => r.code as RoleCode);
}

export function buildAuthenticatedUser(
  dbUser: {
    id: string;
    uid: string;
    email: string;
    displayName: string;
    photoUrl: string | null;
    mfaEnabled: boolean;
    lastReauthAt: Date | null;
  },
  roleCodes: RoleCode[]
): AuthenticatedUser {
  return {
    id: dbUser.id,
    uid: dbUser.uid,
    email: dbUser.email,
    displayName: dbUser.displayName,
    photoUrl: dbUser.photoUrl,
    roles: roleCodes,
    mfaEnabled: dbUser.mfaEnabled,
    lastReauthAt: dbUser.lastReauthAt,
  };
}

const FIREBASE_JWKS_URL =
  'https://www.googleapis.com/service_accounts/v1/jwk/securetoken@system.gserviceaccount.com';
let cachedJwks: { keys: Array<crypto.JsonWebKey & { kid?: string }>; expiresAtMs: number } | null =
  null;

async function fetchFirebaseJwks(): Promise<Array<crypto.JsonWebKey & { kid?: string }>> {
  if (cachedJwks && Date.now() < cachedJwks.expiresAtMs) {
    return cachedJwks.keys;
  }
  const res = await fetch(FIREBASE_JWKS_URL);
  if (!res.ok) {
    throw new Error(`Failed to fetch Firebase JWKS (${res.status})`);
  }
  const cacheControl = res.headers.get('cache-control') || '';
  const maxAgeMatch = cacheControl.match(/max-age=(\d+)/i);
  const maxAgeSec = maxAgeMatch ? Number(maxAgeMatch[1]) : 3600;
  const body = (await res.json()) as { keys?: Array<crypto.JsonWebKey & { kid?: string }> };
  const keys = Array.isArray(body.keys) ? body.keys : [];
  cachedJwks = {
    keys,
    expiresAtMs: Date.now() + Math.max(60, maxAgeSec) * 1000,
  };
  return keys;
}

async function verifyFirebaseIdTokenWithJwks(token: string): Promise<{
  uid: string;
  email?: string;
  email_verified?: boolean;
  name?: string;
  picture?: string;
  firebase?: { sign_in_provider?: string };
}> {
  const parts = token.split('.');
  if (parts.length !== 3) {
    throw new Error('Malformed JWT token.');
  }
  const [headerB64, payloadB64, sigB64] = parts;
  const header = JSON.parse(Buffer.from(headerB64, 'base64url').toString('utf8')) as {
    alg?: string;
    kid?: string;
  };
  if (header.alg !== 'RS256' || !header.kid) {
    throw new Error('Invalid Firebase JWT header.');
  }

  let keys = await fetchFirebaseJwks();
  let jwk = keys.find((k) => k.kid === header.kid);
  if (!jwk) {
    cachedJwks = null;
    keys = await fetchFirebaseJwks();
    jwk = keys.find((k) => k.kid === header.kid);
  }
  if (!jwk) {
    throw new Error('Matching Firebase public key not found.');
  }

  const publicKey = crypto.createPublicKey({ key: jwk, format: 'jwk' });
  const isValid = crypto.verify(
    'RSA-SHA256',
    Buffer.from(`${headerB64}.${payloadB64}`),
    publicKey,
    Buffer.from(sigB64, 'base64url')
  );
  if (!isValid) {
    throw new Error('Invalid Firebase JWT signature.');
  }

  const payload = JSON.parse(Buffer.from(payloadB64, 'base64url').toString('utf8')) as {
    aud?: string;
    iss?: string;
    sub?: string;
    exp?: number;
    iat?: number;
    auth_time?: number;
    email?: string;
    email_verified?: boolean;
    name?: string;
    picture?: string;
    firebase?: { sign_in_provider?: string };
  };

  const nowSec = Math.floor(Date.now() / 1000);
  if (payload.aud !== firebaseProjectId) {
    throw new Error('Firebase ID token audience mismatch.');
  }
  if (payload.iss !== `https://securetoken.google.com/${firebaseProjectId}`) {
    throw new Error('Firebase ID token issuer mismatch.');
  }
  if (typeof payload.sub !== 'string' || payload.sub.length === 0 || payload.sub.length > 128) {
    throw new Error('Firebase ID token missing subject.');
  }
  if (typeof payload.exp !== 'number' || payload.exp <= nowSec - 60) {
    throw new Error('Firebase ID token expired.');
  }
  if (typeof payload.iat !== 'number' || payload.iat > nowSec + 300) {
    throw new Error('Firebase ID token issued-at invalid.');
  }
  if (typeof payload.auth_time === 'number' && payload.auth_time > nowSec + 300) {
    throw new Error('Firebase ID token auth_time invalid.');
  }

  return {
    uid: payload.sub,
    email: payload.email,
    email_verified: payload.email_verified,
    name: payload.name,
    picture: payload.picture,
    firebase: payload.firebase,
  };
}

async function verifyFirebaseIdTokenRobust(token: string) {
  try {
    return await adminAuth.verifyIdToken(token);
  } catch (adminErr) {
    return await verifyFirebaseIdTokenWithJwks(token).catch(() => {
      throw adminErr;
    });
  }
}

async function syncUserAndRoles(
  uid: string,
  email: string,
  displayName: string,
  photoUrl: string | null,
  options?: { linkByEmail?: boolean; emailVerified?: boolean }
): Promise<AuthenticatedUser> {
  await ensureSystemBootstrapped();

  const normalizedEmail = email.trim().toLowerCase();
  const resolvedName = displayName.trim() || normalizedEmail.split('@')[0];

  const [byUid] = await db.select().from(users).where(eq(users.uid, uid)).limit(1);
  let dbUser = byUid;

  if (!dbUser && options?.linkByEmail) {
    const [byEmail] = await db
      .select()
      .from(users)
      .where(eq(users.email, normalizedEmail))
      .limit(1);
    if (byEmail) {
      const updated = await db
        .update(users)
        .set({
          uid,
          displayName: byEmail.displayName || resolvedName,
          photoUrl: photoUrl ?? byEmail.photoUrl,
          updatedAt: new Date(),
        })
        .where(eq(users.id, byEmail.id))
        .returning();
      dbUser = updated[0];
    }
  }

  if (!dbUser) {
    const upserted = await db
      .insert(users)
      .values({
        uid,
        email: normalizedEmail,
        displayName: resolvedName,
        photoUrl,
        updatedAt: new Date(),
      })
      .onConflictDoUpdate({
        target: users.uid,
        set: {
          email: normalizedEmail,
          displayName: resolvedName,
          photoUrl,
          updatedAt: new Date(),
        },
      })
      .returning();
    dbUser = upserted[0];
  } else if (byUid) {
    const updated = await db
      .update(users)
      .set({
        email: normalizedEmail,
        displayName: resolvedName,
        photoUrl,
        updatedAt: new Date(),
      })
      .where(eq(users.id, byUid.id))
      .returning();
    dbUser = updated[0];
  }

  const userRoles = await ensureUserRoles(dbUser.id, {
    email: normalizedEmail,
    emailVerified: options?.emailVerified,
  });
  return buildAuthenticatedUser(dbUser, userRoles);
}

export async function requireUserAuth(req: AuthRequest, res: Response, next: NextFunction) {
  const authHeader = req.headers.authorization;
  if (!authHeader || !authHeader.startsWith('Bearer ')) {
    return res.status(401).json({ error: 'Authentication required.', code: 'AUTH_MISSING' });
  }
  const token = authHeader.slice('Bearer '.length).trim();

  // 1. Check signed server-issued session token (two dot-separated parts)
  if (token.split('.').length === 2) {
    const session = verifyUserSessionToken(token);
    if (!session) {
      return res.status(401).json({ error: 'Invalid or expired session token.', code: 'AUTH_INVALID' });
    }
    try {
      const [dbUser] = await db
        .select()
        .from(users)
        .where(and(eq(users.id, session.userId), eq(users.uid, session.uid)))
        .limit(1);

      if (!dbUser || dbUser.status !== 'ACTIVE') {
        return res.status(401).json({ error: 'Account session is no longer active.', code: 'AUTH_INVALID' });
      }
      const userRoles = await ensureUserRoles(dbUser.id, { email: dbUser.email });
      req.authUser = buildAuthenticatedUser(dbUser, userRoles);
      return next();
    } catch (err) {
      console.error('Session token verification error:', err);
      return res.status(401).json({ error: 'Unable to validate session.', code: 'AUTH_INVALID' });
    }
  }

  // 2. Otherwise verify Firebase ID token (three-part JWT)
  try {
    const decoded = await verifyFirebaseIdTokenRobust(token);
    if (!decoded.email) {
      return res.status(401).json({ error: 'Authenticated account must include an email address.' });
    }
    const emailVerified = Boolean(
      decoded.email_verified || decoded.firebase?.sign_in_provider === 'google.com'
    );
    req.authUser = await syncUserAndRoles(
      decoded.uid,
      decoded.email,
      decoded.name || decoded.email.split('@')[0],
      decoded.picture || null,
      { linkByEmail: emailVerified, emailVerified }
    );
    return next();
  } catch (err) {
    console.error('Firebase token verification error:', err);
    return res.status(401).json({ error: 'Invalid or expired authentication token.', code: 'AUTH_INVALID' });
  }
}

/**
 * Supports either Firebase User Auth (checked against allowedRoles)
 * OR Server-to-Server Connected Application API Key via `X-4XPay-API-Key` (checked against requiredScopes).
 */
export function requireAuthOrApiKey(options: {
  allowedRoles?: RoleCode[];
  requiredScopes?: string[];
}) {
  return async (req: AuthRequest, res: Response, next: NextFunction) => {
    const apiKey = req.headers['x-4xpay-api-key'];
    if (typeof apiKey === 'string' && apiKey.trim().length > 0) {
      try {
        await ensureSystemBootstrapped();
        const keyHash = hashApiKey(apiKey.trim());
        const found = await db
          .select({
            cred: applicationCredentials,
            app: connectedApplications,
          })
          .from(applicationCredentials)
          .innerJoin(
            connectedApplications,
            eq(applicationCredentials.applicationId, connectedApplications.id)
          )
          .where(eq(applicationCredentials.keyHash, keyHash))
          .limit(1);

        if (found.length === 0) {
          await recordAuditLog({
            actorEmail: 'api-key-unknown',
            actorRole: 'API_CLIENT',
            action: 'API_KEY_AUTH',
            resourceType: 'API_ENDPOINT',
            resourceId: req.path,
            ipAddress: req.ip,
            userAgent: req.headers['user-agent'],
            status: 'DENIED',
          });
          return res.status(401).json({ error: 'Invalid API key.', code: 'API_KEY_INVALID' });
        }

        const { cred, app } = found[0];
        if (cred.isRevoked || !app.isActive || (cred.expiresAt && cred.expiresAt < new Date())) {
          await db
            .update(applicationCredentials)
            .set({ failureCount: sql`${applicationCredentials.failureCount} + 1` })
            .where(eq(applicationCredentials.id, cred.id));
          return res.status(403).json({
            error: 'API credential is revoked, expired, or application is disabled.',
            code: 'API_KEY_DISABLED',
          });
        }

        const requiredScopes = options.requiredScopes || [];
        const hasScopes = requiredScopes.every(
          (s) => cred.scopesJson.includes('*') || cred.scopesJson.includes(s)
        );
        if (!hasScopes) {
          await db
            .update(applicationCredentials)
            .set({ failureCount: sql`${applicationCredentials.failureCount} + 1` })
            .where(eq(applicationCredentials.id, cred.id));
          await recordAuditLog({
            actorEmail: app.appCode,
            actorRole: 'API_CLIENT',
            sourceAppId: app.id,
            action: 'API_SCOPE_DENIED',
            resourceType: 'API_ENDPOINT',
            resourceId: req.path,
            newState: { requiredScopes, grantedScopes: cred.scopesJson },
            ipAddress: req.ip,
            status: 'DENIED',
          });
          return res.status(403).json({
            error: 'Insufficient API key scope for this operation.',
            code: 'API_SCOPE_FORBIDDEN',
          });
        }

        await db
          .update(applicationCredentials)
          .set({
            requestCount: sql`${applicationCredentials.requestCount} + 1`,
            lastUsedAt: new Date(),
          })
          .where(eq(applicationCredentials.id, cred.id));

        req.authApp = {
          applicationId: app.id,
          appCode: app.appCode,
          appName: app.name,
          category: app.category,
          credentialId: cred.id,
          scopes: cred.scopesJson,
        };
        return next();
      } catch (err) {
        console.error('API key auth failure:', err);
        return res.status(500).json({ error: 'Authentication verification failed.' });
      }
    }

    // Fallback to User Firebase Auth
    return requireUserAuth(req, res, async () => {
      if (options.allowedRoles && options.allowedRoles.length > 0) {
        const userRoles = req.authUser?.roles || [];
        const permitted = userRoles.some((r) => options.allowedRoles!.includes(r));
        if (!permitted) {
          await recordAuditLog({
            actorUserId: req.authUser?.id,
            actorEmail: req.authUser?.email,
            actorRole: userRoles.join(','),
            action: 'RBAC_DENIED',
            resourceType: 'API_ENDPOINT',
            resourceId: `${req.method} ${req.path}`,
            newState: { allowedRoles: options.allowedRoles },
            ipAddress: req.ip,
            userAgent: req.headers['user-agent'],
            status: 'DENIED',
          });
          return res.status(403).json({
            error: 'You do not have permission to perform this action.',
            code: 'FORBIDDEN_ROLE',
          });
        }
      }
      return next();
    });
  };
}

export function requireRoles(...allowed: RoleCode[]) {
  return async (req: AuthRequest, res: Response, next: NextFunction) => {
    if (!req.authUser) {
      return res.status(401).json({ error: 'Authentication required.' });
    }
    const permitted = req.authUser.roles.some((r) => allowed.includes(r));
    if (!permitted) {
      await recordAuditLog({
        actorUserId: req.authUser.id,
        actorEmail: req.authUser.email,
        actorRole: req.authUser.roles.join(','),
        action: 'RBAC_DENIED',
        resourceType: 'API_ENDPOINT',
        resourceId: `${req.method} ${req.path}`,
        newState: { requiredRoles: allowed },
        ipAddress: req.ip,
        userAgent: req.headers['user-agent'],
        status: 'DENIED',
      });
      return res.status(403).json({
        error: 'Insufficient role permissions.',
        code: 'FORBIDDEN_ROLE',
      });
    }
    return next();
  };
}

/**
 * Enforces explicit security reauthentication (within 15 minutes) OR valid TOTP MFA code
 * before sensitive receiving bank account mutations.
 */
export async function requireSecurityConfirmation(
  req: AuthRequest,
  res: Response,
  next: NextFunction
) {
  if (!req.authUser) {
    return res.status(401).json({ error: 'User authentication required for sensitive actions.' });
  }
  const [dbUser] = await db
    .select()
    .from(users)
    .where(and(eq(users.id, req.authUser.id)))
    .limit(1);

  if (!dbUser) {
    return res.status(401).json({ error: 'User record not found.' });
  }

  const mfaCode = String(req.headers['x-mfa-code'] || req.body?.mfaCode || '').trim();
  if (dbUser.mfaEnabled && dbUser.mfaSecretEnc) {
    const secret = decryptSensitive(dbUser.mfaSecretEnc);
    if (!mfaCode || !verifyTotpCode(secret, mfaCode)) {
      return res.status(403).json({
        error: 'Valid 6-digit MFA authenticator code is required for this security-sensitive change.',
        code: 'MFA_REQUIRED',
      });
    }
    return next();
  }

  // If MFA is not yet enabled, require explicit confirmation phrase or recent reauth (<= 15 mins)
  const confirmHeader = String(req.headers['x-security-confirm'] || req.body?.securityConfirmation || '').trim();
  const isFreshReauth =
    dbUser.lastReauthAt && Date.now() - dbUser.lastReauthAt.getTime() <= 15 * 60 * 1000;

  if (!isFreshReauth && confirmHeader !== 'CONFIRM_BANK_CHANGE') {
    return res.status(403).json({
      error: 'Security reauthentication confirmation is required before modifying receiving bank accounts.',
      code: 'REAUTH_REQUIRED',
    });
  }

  return next();
}
