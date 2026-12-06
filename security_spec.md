# ForgeX 4XPay (`forgexpay`) Firestore Security Specification

## 1. Data Invariants
1. **Default-Deny Catch-All**: All paths not explicitly matched in `/databases/{database}/documents` are denied.
2. **Identity & Email Verification**: Every mutation requires `request.auth != null && request.auth.token.email_verified == true`.
3. **Owner Binding**: Every user-owned document (`qrPayments`, `paymentRecords`, `storageFiles`, `users/{userId}`, `users/{userId}/private/{docId}`) enforces `ownerUid == request.auth.uid` (or `uid == request.auth.uid`) on creation and forbids changing ownership on update.
4. **Privilege Isolation & No Self-Escalation**: Creating a `/users/{userId}` document restricts `role` to `'CLIENT'` unless the caller is already an admin; users cannot mutate their own `role` or write to `/admins/{adminId}`.
5. **PII Isolation**: User email, business name, and default VPA live in `/users/{userId}/private/{docId}` gated by `get(/databases/$(database)/documents/users/$(userId)).data.uid == request.auth.uid` and strict owner/admin read rules.
6. **Terminal State Locking**: `qrPayments` documents reaching `'VERIFIED'` or `'EXPIRED'` and `paymentRecords` reaching `'VERIFIED'` or `'SETTLED'` cannot be mutated by non-admins.
7. **Temporal Integrity & Path Hardening**: Every single-document target checks `isValidId()` (`^[a-zA-Z0-9_\-]+$`, `<= 128` chars), `createdAt == request.time` on create, `updatedAt == request.time` on update, and immutable `createdAt`.
8. **Zero-Trust Queries**: `allow list` rules strictly evaluate `resource.data.ownerUid == request.auth.uid` with zero `get()`/`exists()` lookups inside `allow list`.

## 2. The "Dirty Dozen" Adversarial Payloads
1. **Anonymous Write**: Unauthenticated write to `/qrPayments/qr_1` -> `PERMISSION_DENIED`.
2. **Unverified Email Write**: Authenticated user with `email_verified: false` creating `/paymentRecords/rec_1` -> `PERMISSION_DENIED`.
3. **Identity Spoofing**: User A sets `ownerUid: "user_b"` on `/qrPayments/qr_2` -> `PERMISSION_DENIED`.
4. **Role Self-Escalation**: Non-admin user registers `/users/{uid}` with `role: "SUPER_ADMIN"` -> `PERMISSION_DENIED`.
5. **Admin Registry Tampering**: Non-admin writes `/admins/{uid}` -> `PERMISSION_DENIED`.
6. **Ghost / Shadow Field Injection**: Update `/qrPayments/qr_1` including extra field `isVerified: true` -> `PERMISSION_DENIED`.
7. **ID Poisoning**: Creating `/paymentRecords/../../bad$id` or 200-char ID -> `PERMISSION_DENIED`.
8. **Oversized String / DoW Attack**: Creating `/paymentRecords/rec_3` with a 5,000-character `notes` string -> `PERMISSION_DENIED`.
9. **Client Timestamp Forgery**: Creating `/qrPayments/qr_4` with a backdated `createdAt` not equal to `request.time` -> `PERMISSION_DENIED`.
10. **Terminal State Bypass**: Owner tries to change `status: "ACTIVE"` on an already `"EXPIRED"` or `"VERIFIED"` QR payment -> `PERMISSION_DENIED`.
11. **PII Cross-User Read**: User B calls `get` on `/users/user_a/private/info` -> `PERMISSION_DENIED`.
12. **Blanket Collection Scrape**: User A runs an unfiltered `list` query on `/qrPayments` without `where('ownerUid', '==', uid)` -> `PERMISSION_DENIED`.
