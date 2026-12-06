type RoleCode = 'SUPER_ADMIN' | 'FINANCE_ADMIN' | 'ADMIN_HQ' | 'EMPLOYEE' | 'CLIENT';

interface Env {
  FIREBASE_PROJECT_ID?: string;
  VITE_FIREBASE_PROJECT_ID?: string;
  SESSION_SIGNING_SECRET?: string;
  BOOTSTRAP_ADMIN_EMAIL?: string;
}

interface PagesContext {
  request: Request;
  env: Env;
  params: Record<string, string | string[] | undefined>;
}

interface EdgeUser {
  id: string;
  uid: string;
  email: string;
  displayName: string;
  photoUrl: string | null;
  roles: RoleCode[];
  mfaEnabled: boolean;
  lastReauthAt: string | null;
}

interface StoredEdgeAccount {
  id: string;
  uid: string;
  email: string;
  displayName: string;
  passwordHash: string;
  roles: RoleCode[];
  createdAt: string;
}

interface JwkEntry extends JsonWebKey {
  kid?: string;
  alg?: string;
  use?: string;
}

const DEFAULT_FIREBASE_PROJECT_ID = 'gen-lang-client-0651420261';
const DEFAULT_ADMIN_EMAIL = 'deepakkairoy7gmska@gmail.com';
const JWKS_URL =
  'https://www.googleapis.com/service_accounts/v1/jwk/securetoken@system.gserviceaccount.com';

const isolateAccounts = new Map<string, StoredEdgeAccount>();
const isolateAccountsById = new Map<string, StoredEdgeAccount>();
let cachedJwks: { keys: JwkEntry[]; expiresAtMs: number } | null = null;
let fallbackSessionSecretBytes: Uint8Array | null = null;

function jsonResponse(body: unknown, status = 200): Response {
  return new Response(JSON.stringify(body), {
    status,
    headers: {
      'Content-Type': 'application/json; charset=utf-8',
      'Cache-Control': 'no-store',
      'X-Content-Type-Options': 'nosniff',
      'Referrer-Policy': 'strict-origin-when-cross-origin',
      'Permissions-Policy': 'camera=(), microphone=(), geolocation=()',
    },
  });
}

function getProjectId(env: Env): string {
  return (
    env.FIREBASE_PROJECT_ID?.trim() ||
    env.VITE_FIREBASE_PROJECT_ID?.trim() ||
    DEFAULT_FIREBASE_PROJECT_ID
  );
}

function getSessionSecretBytes(env: Env): Uint8Array {
  const configured = env.SESSION_SIGNING_SECRET?.trim();
  if (configured) {
    return new TextEncoder().encode(configured);
  }
  if (!fallbackSessionSecretBytes) {
    fallbackSessionSecretBytes = crypto.getRandomValues(new Uint8Array(32));
  }
  return fallbackSessionSecretBytes;
}

function base64UrlToUint8Array(b64url: string): Uint8Array {
  const b64 = b64url.replace(/-/g, '+').replace(/_/g, '/');
  const padded = b64 + '='.repeat((4 - (b64.length % 4)) % 4);
  const raw = atob(padded);
  const bytes = new Uint8Array(raw.length);
  for (let i = 0; i < raw.length; i += 1) {
    bytes[i] = raw.charCodeAt(i);
  }
  return bytes;
}

function uint8ArrayToBase64Url(bytes: Uint8Array): string {
  let binary = '';
  for (let i = 0; i < bytes.length; i += 1) {
    binary += String.fromCharCode(bytes[i]);
  }
  return btoa(binary).replace(/\+/g, '-').replace(/\//g, '_').replace(/=+$/g, '');
}

function constantTimeEqual(a: Uint8Array, b: Uint8Array): boolean {
  if (a.length !== b.length) return false;
  let diff = 0;
  for (let i = 0; i < a.length; i += 1) {
    diff |= a[i] ^ b[i];
  }
  return diff === 0;
}

async function hashPasswordEdge(password: string): Promise<string> {
  const salt = crypto.getRandomValues(new Uint8Array(16));
  const keyMaterial = await crypto.subtle.importKey(
    'raw',
    new TextEncoder().encode(password),
    'PBKDF2',
    false,
    ['deriveBits']
  );
  const derived = await crypto.subtle.deriveBits(
    { name: 'PBKDF2', salt, iterations: 100_000, hash: 'SHA-256' },
    keyMaterial,
    256
  );
  return `${uint8ArrayToBase64Url(salt)}:${uint8ArrayToBase64Url(new Uint8Array(derived))}`;
}

async function verifyPasswordEdge(password: string, stored: string): Promise<boolean> {
  const parts = stored.split(':');
  if (parts.length !== 2) return false;
  try {
    const salt = base64UrlToUint8Array(parts[0]);
    const expected = base64UrlToUint8Array(parts[1]);
    const keyMaterial = await crypto.subtle.importKey(
      'raw',
      new TextEncoder().encode(password),
      'PBKDF2',
      false,
      ['deriveBits']
    );
    const derived = new Uint8Array(
      await crypto.subtle.deriveBits(
        { name: 'PBKDF2', salt: salt as BufferSource, iterations: 100_000, hash: 'SHA-256' },
        keyMaterial,
        256
      )
    );
    return constantTimeEqual(derived, expected);
  } catch {
    return false;
  }
}

async function createSessionTokenEdge(
  userId: string,
  uid: string,
  env: Env
): Promise<string> {
  const payload = {
    userId,
    uid,
    exp: Math.floor(Date.now() / 1000) + 7 * 24 * 60 * 60,
  };
  const encoded = uint8ArrayToBase64Url(new TextEncoder().encode(JSON.stringify(payload)));
  const key = await crypto.subtle.importKey(
    'raw',
    getSessionSecretBytes(env) as BufferSource,
    { name: 'HMAC', hash: 'SHA-256' },
    false,
    ['sign']
  );
  const sig = new Uint8Array(
    await crypto.subtle.sign('HMAC', key, new TextEncoder().encode(encoded))
  );
  return `${encoded}.${uint8ArrayToBase64Url(sig)}`;
}

async function verifySessionTokenEdge(
  token: string,
  env: Env
): Promise<{ userId: string; uid: string } | null> {
  const parts = token.split('.');
  if (parts.length !== 2) return null;
  const [encoded, sigB64] = parts;
  try {
    const key = await crypto.subtle.importKey(
      'raw',
      getSessionSecretBytes(env) as BufferSource,
      { name: 'HMAC', hash: 'SHA-256' },
      false,
      ['verify']
    );
    const sigBytes = base64UrlToUint8Array(sigB64);
    const ok = await crypto.subtle.verify(
      'HMAC',
      key,
      sigBytes as BufferSource,
      new TextEncoder().encode(encoded)
    );
    if (!ok) return null;
    const parsed = JSON.parse(new TextDecoder().decode(base64UrlToUint8Array(encoded))) as {
      userId?: string;
      uid?: string;
      exp?: number;
    };
    if (!parsed.userId || !parsed.uid || !parsed.exp) return null;
    if (parsed.exp < Math.floor(Date.now() / 1000)) return null;
    return { userId: parsed.userId, uid: parsed.uid };
  } catch {
    return null;
  }
}

async function getFirebaseJwks(): Promise<JwkEntry[]> {
  if (cachedJwks && Date.now() < cachedJwks.expiresAtMs) {
    return cachedJwks.keys;
  }
  const res = await fetch(JWKS_URL);
  if (!res.ok) {
    throw new Error('Failed to fetch Firebase public JWKS keys.');
  }
  const cacheControl = res.headers.get('cache-control') || '';
  const maxAgeMatch = cacheControl.match(/max-age=(\d+)/i);
  const maxAgeSec = maxAgeMatch ? Number(maxAgeMatch[1]) : 3600;
  const body = (await res.json()) as { keys?: JwkEntry[] };
  const keys = Array.isArray(body.keys) ? body.keys : [];
  cachedJwks = {
    keys,
    expiresAtMs: Date.now() + Math.max(60, maxAgeSec) * 1000,
  };
  return keys;
}

async function verifyFirebaseIdTokenEdge(
  token: string,
  env: Env
): Promise<{
  uid: string;
  email: string;
  emailVerified: boolean;
  displayName: string;
  photoUrl: string | null;
} | null> {
  const parts = token.split('.');
  if (parts.length !== 3) return null;
  const [headerB64, payloadB64, sigB64] = parts;

  try {
    const header = JSON.parse(new TextDecoder().decode(base64UrlToUint8Array(headerB64))) as {
      alg?: string;
      kid?: string;
    };
    if (header.alg !== 'RS256' || !header.kid) return null;

    let keys = await getFirebaseJwks();
    let jwk = keys.find((k) => k.kid === header.kid);
    if (!jwk) {
      cachedJwks = null;
      keys = await getFirebaseJwks();
      jwk = keys.find((k) => k.kid === header.kid);
    }
    if (!jwk) return null;

    const cryptoKey = await crypto.subtle.importKey(
      'jwk',
      jwk,
      { name: 'RSASSA-PKCS1-v1_5', hash: 'SHA-256' },
      false,
      ['verify']
    );

    const sigValid = await crypto.subtle.verify(
      'RSASSA-PKCS1-v1_5',
      cryptoKey,
      base64UrlToUint8Array(sigB64) as BufferSource,
      new TextEncoder().encode(`${headerB64}.${payloadB64}`)
    );
    if (!sigValid) return null;

    const payload = JSON.parse(new TextDecoder().decode(base64UrlToUint8Array(payloadB64))) as {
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
    };

    const projectId = getProjectId(env);
    const nowSec = Math.floor(Date.now() / 1000);
    if (payload.aud !== projectId) return null;
    if (payload.iss !== `https://securetoken.google.com/${projectId}`) return null;
    if (typeof payload.sub !== 'string' || payload.sub.length === 0 || payload.sub.length > 128) {
      return null;
    }
    if (typeof payload.exp !== 'number' || payload.exp <= nowSec) return null;
    if (typeof payload.iat !== 'number' || payload.iat > nowSec + 300) return null;
    if (typeof payload.auth_time === 'number' && payload.auth_time > nowSec + 300) return null;
    if (typeof payload.email !== 'string' || payload.email.trim().length === 0) return null;

    const email = payload.email.trim().toLowerCase();
    return {
      uid: payload.sub,
      email,
      emailVerified: Boolean(payload.email_verified),
      displayName: (payload.name || email.split('@')[0]).trim(),
      photoUrl: typeof payload.picture === 'string' ? payload.picture : null,
    };
  } catch {
    return null;
  }
}

async function authenticateEdgeRequest(
  request: Request,
  env: Env
): Promise<EdgeUser | null> {
  const authHeader = request.headers.get('authorization') || '';
  if (!authHeader.startsWith('Bearer ')) return null;
  const token = authHeader.slice('Bearer '.length).trim();
  if (!token) return null;

  if (token.split('.').length === 2) {
    const session = await verifySessionTokenEdge(token, env);
    if (!session) return null;
    const acc = isolateAccountsById.get(session.userId);
    if (!acc || acc.uid !== session.uid) return null;
    return {
      id: acc.id,
      uid: acc.uid,
      email: acc.email,
      displayName: acc.displayName,
      photoUrl: null,
      roles: acc.roles,
      mfaEnabled: false,
      lastReauthAt: null,
    };
  }

  const fb = await verifyFirebaseIdTokenEdge(token, env);
  if (!fb) return null;
  const adminEmail = (env.BOOTSTRAP_ADMIN_EMAIL || DEFAULT_ADMIN_EMAIL).trim().toLowerCase();
  const roles: RoleCode[] =
    fb.emailVerified && fb.email === adminEmail ? ['SUPER_ADMIN'] : ['CLIENT'];

  return {
    id: `fb_${fb.uid}`,
    uid: fb.uid,
    email: fb.email,
    displayName: fb.displayName,
    photoUrl: fb.photoUrl,
    roles,
    mfaEnabled: false,
    lastReauthAt: null,
  };
}

function hasAllowedRole(user: EdgeUser, allowed: RoleCode[]): boolean {
  return user.roles.some((r) => allowed.includes(r));
}

function buildProfilePayload(user: EdgeUser) {
  return {
    user,
    unreadNotifications: 0,
    activeReceivingConfigured: false,
    activeReceivingSummary: null,
  };
}

export async function onRequest(context: PagesContext): Promise<Response> {
  const { request, env } = context;
  const url = new URL(request.url);
  const method = request.method.toUpperCase();

  if (!url.pathname.startsWith('/api/v1')) {
    return jsonResponse({ error: 'API endpoint not found.' }, 404);
  }

  const subPath = url.pathname.slice('/api/v1'.length) || '/';

  // 1. Public health endpoint
  if (method === 'GET' && subPath === '/health') {
    return jsonResponse({
      status: 'HEALTHY',
      service: 'ForgeX 4XPay',
      timestampUtc: new Date().toISOString(),
      databaseConnected: false,
      edgeRuntime: true,
      activeReceivingAccountConfigured: false,
      encryptionKeyConfigured: false,
      uptimeSeconds: 0,
    });
  }

  // 2. Email/password signup & signin at Edge
  if (method === 'POST' && subPath === '/auth/signup') {
    let body: { displayName?: unknown; email?: unknown; password?: unknown };
    try {
      body = (await request.json()) as typeof body;
    } catch {
      return jsonResponse({ error: 'Invalid JSON request body.' }, 400);
    }
    const displayName = typeof body.displayName === 'string' ? body.displayName.trim() : '';
    const email = typeof body.email === 'string' ? body.email.trim().toLowerCase() : '';
    const password = typeof body.password === 'string' ? body.password : '';

    if (displayName.length < 2 || displayName.length > 120) {
      return jsonResponse(
        { error: 'Enter your full name (at least 2 characters).', code: 'VALIDATION_ERROR' },
        400
      );
    }
    if (!/^[^\s@]+@[^\s@]+\.[^\s@]+$/.test(email) || email.length > 160) {
      return jsonResponse(
        { error: 'Enter a valid email address.', code: 'VALIDATION_ERROR' },
        400
      );
    }
    if (password.length < 6 || password.length > 128) {
      return jsonResponse(
        { error: 'Password must be at least 6 characters long.', code: 'VALIDATION_ERROR' },
        400
      );
    }

    if (isolateAccounts.has(email)) {
      return jsonResponse(
        {
          error: 'An account with this email address already exists. Try signing in instead.',
          code: 'EMAIL_EXISTS',
        },
        409
      );
    }

    const id = crypto.randomUUID();
    const uid = `fxu_${crypto.randomUUID().replace(/-/g, '')}`;
    const passwordHash = await hashPasswordEdge(password);
    const account: StoredEdgeAccount = {
      id,
      uid,
      email,
      displayName,
      passwordHash,
      roles: ['CLIENT'],
      createdAt: new Date().toISOString(),
    };
    isolateAccounts.set(email, account);
    isolateAccountsById.set(id, account);

    const token = await createSessionTokenEdge(id, uid, env);
    const user: EdgeUser = {
      id,
      uid,
      email,
      displayName,
      photoUrl: null,
      roles: account.roles,
      mfaEnabled: false,
      lastReauthAt: null,
    };
    return jsonResponse({ token, ...buildProfilePayload(user) }, 201);
  }

  if (method === 'POST' && subPath === '/auth/signin') {
    let body: { email?: unknown; password?: unknown };
    try {
      body = (await request.json()) as typeof body;
    } catch {
      return jsonResponse({ error: 'Invalid JSON request body.' }, 400);
    }
    const email = typeof body.email === 'string' ? body.email.trim().toLowerCase() : '';
    const password = typeof body.password === 'string' ? body.password : '';
    if (!email || !password) {
      return jsonResponse(
        { error: 'Enter a valid email and password.', code: 'VALIDATION_ERROR' },
        400
      );
    }

    const account = isolateAccounts.get(email);
    if (!account || !(await verifyPasswordEdge(password, account.passwordHash))) {
      return jsonResponse(
        { error: 'The email address or password you entered is incorrect.', code: 'INVALID_CREDENTIALS' },
        401
      );
    }

    const token = await createSessionTokenEdge(account.id, account.uid, env);
    const user: EdgeUser = {
      id: account.id,
      uid: account.uid,
      email: account.email,
      displayName: account.displayName,
      photoUrl: null,
      roles: account.roles,
      mfaEnabled: false,
      lastReauthAt: null,
    };
    return jsonResponse({ token, ...buildProfilePayload(user) });
  }

  // 3. Authenticated routes below
  const user = await authenticateEdgeRequest(request, env);
  if (!user) {
    return jsonResponse({ error: 'Authentication required.', code: 'AUTH_MISSING' }, 401);
  }

  if (method === 'GET' && subPath === '/me') {
    return jsonResponse(buildProfilePayload(user));
  }

  if (method === 'GET' && subPath === '/notifications') {
    return jsonResponse({ notifications: [] });
  }

  if (
    method === 'POST' &&
    (subPath === '/notifications/read-all' || /^\/notifications\/[^/]+\/read$/.test(subPath))
  ) {
    return jsonResponse({ ok: true });
  }

  if (method === 'GET' && subPath === '/client/portal') {
    if (!hasAllowedRole(user, ['SUPER_ADMIN', 'FINANCE_ADMIN', 'ADMIN_HQ', 'CLIENT'])) {
      return jsonResponse({ error: 'Insufficient role permissions.', code: 'FORBIDDEN_ROLE' }, 403);
    }
    return jsonResponse({
      customer: null,
      projects: [],
      paymentRequests: [],
      attempts: [],
      receipts: [],
      disputes: [],
    });
  }

  if (method === 'GET' && subPath === '/employee/projects') {
    if (!hasAllowedRole(user, ['SUPER_ADMIN', 'ADMIN_HQ', 'EMPLOYEE'])) {
      return jsonResponse({ error: 'Insufficient role permissions.', code: 'FORBIDDEN_ROLE' }, 403);
    }
    return jsonResponse({ projects: [] });
  }

  if (method === 'GET' && subPath === '/overview') {
    if (!hasAllowedRole(user, ['SUPER_ADMIN', 'FINANCE_ADMIN', 'ADMIN_HQ'])) {
      return jsonResponse({ error: 'Insufficient role permissions.', code: 'FORBIDDEN_ROLE' }, 403);
    }
    return jsonResponse({
      metrics: {
        totalVerifiedCollectionsPaise: 0,
        totalExpectedPaise: 0,
        totalReportedUnverifiedPaise: 0,
        outstandingBalancePaise: 0,
        outstandingInvoicesCount: 0,
        paymentsAwaitingVerificationCount: 0,
        activeDisputesCount: 0,
        reconciliationExceptionsCount: 0,
        connectedApplicationsCount: 0,
        apiTotalRequests: 0,
        apiFailedRequests: 0,
      },
      activeReceivingAccount: null,
      recentTransactions: [],
    });
  }

  if (method === 'GET' && subPath === '/transactions') {
    if (!hasAllowedRole(user, ['SUPER_ADMIN', 'FINANCE_ADMIN', 'ADMIN_HQ'])) {
      return jsonResponse({ error: 'Insufficient role permissions.', code: 'FORBIDDEN_ROLE' }, 403);
    }
    return jsonResponse({ transactions: [] });
  }

  if (method === 'GET' && subPath === '/payment-requests') {
    if (!hasAllowedRole(user, ['SUPER_ADMIN', 'FINANCE_ADMIN', 'ADMIN_HQ'])) {
      return jsonResponse({ error: 'Insufficient role permissions.', code: 'FORBIDDEN_ROLE' }, 403);
    }
    return jsonResponse({ paymentRequests: [] });
  }

  if (method === 'GET' && subPath === '/customers') {
    if (!hasAllowedRole(user, ['SUPER_ADMIN', 'FINANCE_ADMIN', 'ADMIN_HQ'])) {
      return jsonResponse({ error: 'Insufficient role permissions.', code: 'FORBIDDEN_ROLE' }, 403);
    }
    return jsonResponse({ customers: [] });
  }

  if (method === 'GET' && subPath === '/projects') {
    if (!hasAllowedRole(user, ['SUPER_ADMIN', 'FINANCE_ADMIN', 'ADMIN_HQ'])) {
      return jsonResponse({ error: 'Insufficient role permissions.', code: 'FORBIDDEN_ROLE' }, 403);
    }
    return jsonResponse({ projects: [] });
  }

  if (method === 'GET' && subPath === '/invoices') {
    if (!hasAllowedRole(user, ['SUPER_ADMIN', 'FINANCE_ADMIN', 'ADMIN_HQ'])) {
      return jsonResponse({ error: 'Insufficient role permissions.', code: 'FORBIDDEN_ROLE' }, 403);
    }
    return jsonResponse({ invoices: [] });
  }

  if (method === 'GET' && subPath === '/receipts') {
    if (!hasAllowedRole(user, ['SUPER_ADMIN', 'FINANCE_ADMIN', 'ADMIN_HQ'])) {
      return jsonResponse({ error: 'Insufficient role permissions.', code: 'FORBIDDEN_ROLE' }, 403);
    }
    return jsonResponse({ receipts: [] });
  }

  if (method === 'GET' && subPath === '/disputes') {
    if (!hasAllowedRole(user, ['SUPER_ADMIN', 'FINANCE_ADMIN', 'ADMIN_HQ'])) {
      return jsonResponse({ error: 'Insufficient role permissions.', code: 'FORBIDDEN_ROLE' }, 403);
    }
    return jsonResponse({ disputes: [] });
  }

  if (method === 'GET' && subPath === '/verification-queue') {
    if (!hasAllowedRole(user, ['SUPER_ADMIN', 'FINANCE_ADMIN'])) {
      return jsonResponse({ error: 'Insufficient role permissions.', code: 'FORBIDDEN_ROLE' }, 403);
    }
    return jsonResponse({ queue: [] });
  }

  if (method === 'GET' && subPath === '/reconciliation/matches') {
    if (!hasAllowedRole(user, ['SUPER_ADMIN', 'FINANCE_ADMIN'])) {
      return jsonResponse({ error: 'Insufficient role permissions.', code: 'FORBIDDEN_ROLE' }, 403);
    }
    return jsonResponse({ imports: [], matches: [] });
  }

  if (method === 'GET' && subPath === '/admin/receiving-accounts') {
    if (!hasAllowedRole(user, ['SUPER_ADMIN', 'FINANCE_ADMIN'])) {
      return jsonResponse({ error: 'Insufficient role permissions.', code: 'FORBIDDEN_ROLE' }, 403);
    }
    return jsonResponse({ accounts: [], changeHistory: [] });
  }

  if (method === 'GET' && subPath === '/admin/applications') {
    if (!hasAllowedRole(user, ['SUPER_ADMIN'])) {
      return jsonResponse({ error: 'Insufficient role permissions.', code: 'FORBIDDEN_ROLE' }, 403);
    }
    return jsonResponse({ applications: [] });
  }

  if (method === 'GET' && subPath === '/audit-logs') {
    if (!hasAllowedRole(user, ['SUPER_ADMIN', 'FINANCE_ADMIN'])) {
      return jsonResponse({ error: 'Insufficient role permissions.', code: 'FORBIDDEN_ROLE' }, 403);
    }
    return jsonResponse({ logs: [] });
  }

  if (method === 'GET' && subPath === '/settings') {
    if (!hasAllowedRole(user, ['SUPER_ADMIN', 'FINANCE_ADMIN', 'ADMIN_HQ'])) {
      return jsonResponse({ error: 'Insufficient role permissions.', code: 'FORBIDDEN_ROLE' }, 403);
    }
    return jsonResponse({
      business_profile: {
        legalName: 'ForgeX 4XPay',
        address: '',
        email: '',
        taxRegime: 'UNCONFIGURED',
        gstin: '',
        taxNote: '',
      },
      payment_policy: {
        dualApprovalThresholdPaise: 5000000,
        qrExpiryMinutes: 10,
        maxDisputesPerAttempt: 2,
      },
    });
  }

  if (method === 'GET' && subPath === '/security/users') {
    if (!hasAllowedRole(user, ['SUPER_ADMIN'])) {
      return jsonResponse({ error: 'Insufficient role permissions.', code: 'FORBIDDEN_ROLE' }, 403);
    }
    return jsonResponse({
      users: [
        {
          id: user.id,
          email: user.email,
          displayName: user.displayName,
          mfaEnabled: user.mfaEnabled,
          status: 'ACTIVE',
          roles: user.roles,
          createdAt: new Date().toISOString(),
        },
      ],
      availableRoles: [
        { code: 'SUPER_ADMIN', name: 'Super Admin' },
        { code: 'FINANCE_ADMIN', name: 'Finance Admin' },
        { code: 'ADMIN_HQ', name: 'Admin HQ' },
        { code: 'EMPLOYEE', name: 'Employee' },
        { code: 'CLIENT', name: 'Client' },
      ],
    });
  }

  if (method === 'POST' || method === 'PATCH' || method === 'DELETE') {
    return jsonResponse(
      {
        error:
          'Relational ledger mutations require the Node.js API server (Vercel / Embarko / local server with PostgreSQL). Firebase Auth, the forgexpay Firestore Vault, and the 10-minute UPI QR Generator work natively on Cloudflare Pages.',
        code: 'EDGE_POSTGRES_REQUIRED',
      },
      501
    );
  }

  return jsonResponse({ error: 'API endpoint not found.' }, 404);
}
