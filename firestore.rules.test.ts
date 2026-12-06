import fs from 'fs';
import path from 'path';
import { describe, it, expect } from 'vitest';

const rulesPath = path.resolve(process.cwd(), 'firestore.rules');
const blueprintPath = path.resolve(process.cwd(), 'firebase-blueprint.json');
const rulesText = fs.readFileSync(rulesPath, 'utf8');
const blueprint = JSON.parse(fs.readFileSync(blueprintPath, 'utf8')) as {
  entities: Record<string, { properties: Record<string, { maxLength?: number; pattern?: string }> }>;
  firestore: Record<string, { schema: { $ref: string } }>;
};

describe('ForgeX 4XPay (forgexpay) Firestore Rules & Dirty Dozen Invariants', () => {
  it('enforces rules_version = 2 and default-deny catch-all first', () => {
    expect(rulesText).toContain("rules_version = '2';");
    expect(rulesText).toContain('match /{document=**} {\n      allow read, write: if false;\n    }');
  });

  it('covers every collection declared in firebase-blueprint.json', () => {
    for (const collectionPath of Object.keys(blueprint.firestore)) {
      const topSegment = collectionPath.split('/').filter(Boolean)[0];
      expect(rulesText).toContain(`match /${topSegment}/`);
    }
  });

  it('enforces email_verified, isValidId, request.time timestamps, and zero blanket list reads', () => {
    expect(rulesText).toContain('request.auth.token.email_verified == true');
    expect(rulesText).toContain("id.matches('^[a-zA-Z0-9_\\\\-]+$')");
    expect(rulesText).toContain('incoming().createdAt == request.time');
    expect(rulesText).toContain('incoming().updatedAt == request.time');
    expect(rulesText).not.toMatch(/allow list:\s*if\s*isSignedIn\(\)\s*;/);
    expect(rulesText).toContain('allow list: if isSignedIn() && resource.data.ownerUid == request.auth.uid;');
  });

  it('enforces terminal state locking and affectedKeys allowlists on qrPayments and paymentRecords', () => {
    expect(rulesText).toContain("existing().status != 'VERIFIED'");
    expect(rulesText).toContain("existing().status != 'EXPIRED'");
    expect(rulesText).toContain("existing().status != 'SETTLED'");
    expect(rulesText).toContain('incoming().validityMinutes == 10');
    expect(rulesText).toContain('affectedKeys().hasOnly(');
  });

  it('blocks Dirty Dozen role self-escalation and PII cross-user access', () => {
    expect(rulesText).toContain("(incoming().role == 'CLIENT' || isAdmin())");
    expect(rulesText).toContain('incoming().role == existing().role');
    expect(rulesText).toContain('match /private/{docId}');
    expect(rulesText).toContain('allow list: if false;');
  });
});
