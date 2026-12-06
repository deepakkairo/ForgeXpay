import fs from 'fs';
import http from 'http';
import path from 'path';
import { describe, it, expect } from 'vitest';
import vercelApp from '../../../api/index.ts';
import { onRequest as cloudflareOnRequest } from '../../../functions/api/[[path]].ts';

describe('Deployment entrypoints (Vercel, Cloudflare Pages, GitHub Pages)', () => {
  it('verifies vercel.json and GitHub workflow configuration', () => {
    const vercelConfig = JSON.parse(
      fs.readFileSync(path.resolve(process.cwd(), 'vercel.json'), 'utf8')
    ) as {
      outputDirectory: string;
      functions: Record<string, { includeFiles?: string }>;
      rewrites: Array<{ source: string; destination: string }>;
    };
    expect(vercelConfig.outputDirectory).toBe('dist');
    expect(vercelConfig.functions['api/index.ts']?.includeFiles).toContain('firebase-applet-config.json');
    expect(vercelConfig.rewrites.some((r) => r.source === '/api/(.*)' && r.destination === '/api')).toBe(
      true
    );
    expect(vercelConfig.rewrites.some((r) => r.destination === '/index.html')).toBe(true);

    const ghPagesWorkflow = fs.readFileSync(
      path.resolve(process.cwd(), '.github/workflows/static.yml'),
      'utf8'
    );
    expect(ghPagesWorkflow).toContain('npm run build');
    expect(ghPagesWorkflow).toContain('path: "./dist"');
    expect(ghPagesWorkflow).not.toContain("path: '.'");
  });

  it('serves Express API routes from Vercel api/index.ts without 404s', async () => {
    const srv = http.createServer(vercelApp);
    await new Promise<void>((resolve) => srv.listen(0, '127.0.0.1', () => resolve()));
    try {
      const addr = srv.address();
      if (!addr || typeof addr === 'string') throw new Error('Expected TCP port');
      const baseUrl = `http://127.0.0.1:${addr.port}`;

      const healthRes = await fetch(`${baseUrl}/api/v1/health`);
      expect(healthRes.status).toBe(200);
      const healthBody = (await healthRes.json()) as { status: string; service: string };
      expect(healthBody.status).toBe('HEALTHY');
      expect(healthBody.service).toBe('ForgeX 4XPay');

      const unauthMe = await fetch(`${baseUrl}/api/v1/me`);
      expect(unauthMe.status).toBe(401);

      const unknownApi = await fetch(`${baseUrl}/api/non-existent-route`);
      expect(unknownApi.status).toBe(404);
      expect(unknownApi.headers.get('content-type')).toContain('application/json');
    } finally {
      await new Promise<void>((resolve) => srv.close(() => resolve()));
    }
  });

  it('handles Cloudflare Pages edge API routes with fail-closed auth and RBAC', async () => {
    const env = {
      FIREBASE_PROJECT_ID: 'gen-lang-client-0651420261',
      SESSION_SIGNING_SECRET: 'test-edge-secret-32-bytes-minimum-value',
    };

    const callEdge = (urlPath: string, init?: RequestInit) =>
      cloudflareOnRequest({
        request: new Request(`https://forgexpay.pages.dev${urlPath}`, init),
        env,
        params: {},
      });

    const healthRes = await callEdge('/api/v1/health');
    expect(healthRes.status).toBe(200);
    const healthJson = (await healthRes.json()) as { status: string; edgeRuntime: boolean };
    expect(healthJson.status).toBe('HEALTHY');
    expect(healthJson.edgeRuntime).toBe(true);

    const unauthMe = await callEdge('/api/v1/me');
    expect(unauthMe.status).toBe(401);

    const signupRes = await callEdge('/api/v1/auth/signup', {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({
        displayName: 'Edge Client',
        email: 'edge-client@example.com',
        password: 'StrongPassword123',
      }),
    });
    expect(signupRes.status).toBe(201);
    const signupJson = (await signupRes.json()) as {
      token: string;
      user: { email: string; roles: string[] };
    };
    expect(signupJson.user.email).toBe('edge-client@example.com');
    expect(signupJson.user.roles).toEqual(['CLIENT']);

    const meRes = await callEdge('/api/v1/me', {
      headers: { Authorization: `Bearer ${signupJson.token}` },
    });
    expect(meRes.status).toBe(200);

    const adminForbidden = await callEdge('/api/v1/overview', {
      headers: { Authorization: `Bearer ${signupJson.token}` },
    });
    expect(adminForbidden.status).toBe(403);

    const clientAllowed = await callEdge('/api/v1/client/portal', {
      headers: { Authorization: `Bearer ${signupJson.token}` },
    });
    expect(clientAllowed.status).toBe(200);
  });
});
