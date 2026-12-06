import fs from 'fs';
import path from 'path';
import { fileURLToPath } from 'url';
import { initializeApp, getApps } from 'firebase-admin/app';
import { getAuth } from 'firebase-admin/auth';

function resolveFirebaseProjectId(): string {
  const envProjectId =
    process.env.FIREBASE_PROJECT_ID?.trim() || process.env.VITE_FIREBASE_PROJECT_ID?.trim();
  if (envProjectId) {
    return envProjectId;
  }

  const candidates = [path.resolve(process.cwd(), 'firebase-applet-config.json')];

  if (typeof import.meta?.url === 'string') {
    try {
      const currentDir = path.dirname(fileURLToPath(import.meta.url));
      candidates.push(
        path.resolve(currentDir, '../../firebase-applet-config.json'),
        path.resolve(currentDir, '../firebase-applet-config.json'),
        path.resolve(currentDir, './firebase-applet-config.json')
      );
    } catch {
      // Ignore URL resolution issues in bundled runtimes
    }
  }

  for (const candidate of candidates) {
    try {
      if (fs.existsSync(candidate)) {
        const parsed = JSON.parse(fs.readFileSync(candidate, 'utf8')) as { projectId?: string };
        if (parsed.projectId) {
          return parsed.projectId;
        }
      }
    } catch {
      // Continue trying remaining candidates
    }
  }

  throw new Error(
    'Unable to resolve Firebase projectId. Set FIREBASE_PROJECT_ID or include firebase-applet-config.json.'
  );
}

export const firebaseProjectId = resolveFirebaseProjectId();

if (!getApps().length) {
  initializeApp({
    projectId: firebaseProjectId,
  });
}

export const adminAuth = getAuth();
