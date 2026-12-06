import express from 'express';
import dotenv from 'dotenv';
import { apiRouter } from './routes.ts';

dotenv.config();

export function createApiApp() {
  const app = express();

  app.set('trust proxy', 1);

  // Security headers (iframe-compatible for AI Studio preview, Vercel, Cloudflare)
  app.use((_req, res, next) => {
    res.setHeader('X-Content-Type-Options', 'nosniff');
    res.setHeader('Referrer-Policy', 'strict-origin-when-cross-origin');
    res.setHeader('Permissions-Policy', 'camera=(), microphone=(), geolocation=()');
    next();
  });

  app.use(express.json({ limit: '4mb' }));

  // Mount versioned ForgeX 4XPay REST API
  app.use('/api/v1', apiRouter);

  // Sanitized API error fallback
  app.use('/api', (_req, res) => {
    res.status(404).json({ error: 'API endpoint not found.' });
  });

  return app;
}
