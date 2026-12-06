import {
  collection,
  deleteDoc,
  doc,
  getDoc,
  getDocFromServer,
  limit,
  onSnapshot,
  query,
  serverTimestamp,
  setDoc,
  Timestamp,
  updateDoc,
  where,
  type Unsubscribe,
} from 'firebase/firestore';
import {
  deleteObject,
  getDownloadURL,
  ref,
  uploadBytesResumable,
} from 'firebase/storage';
import type { User as FirebaseUser } from 'firebase/auth';
import { app, auth, db, storage, firebaseConfig } from './firebase.ts';

export { app, auth, db, storage, firebaseConfig };

export enum OperationType {
  CREATE = 'create',
  UPDATE = 'update',
  DELETE = 'delete',
  LIST = 'list',
  GET = 'get',
  WRITE = 'write',
}

export interface FirestoreErrorInfo {
  error: string;
  operationType: OperationType;
  path: string | null;
  authInfo: {
    userId?: string | null;
    email?: string | null;
    emailVerified?: boolean | null;
    isAnonymous?: boolean | null;
    tenantId?: string | null;
    providerInfo?: {
      providerId?: string | null;
      email?: string | null;
    }[];
  };
}

export function handleFirestoreError(
  error: unknown,
  operationType: OperationType,
  path: string | null
): never {
  const errInfo: FirestoreErrorInfo = {
    error: error instanceof Error ? error.message : String(error),
    authInfo: {
      userId: auth.currentUser?.uid,
      email: auth.currentUser?.email,
      emailVerified: auth.currentUser?.emailVerified,
      isAnonymous: auth.currentUser?.isAnonymous,
      tenantId: auth.currentUser?.tenantId,
      providerInfo:
        auth.currentUser?.providerData?.map((provider) => ({
          providerId: provider.providerId,
          email: provider.email,
        })) || [],
    },
    operationType,
    path,
  };
  console.error('Firestore Error: ', JSON.stringify(errInfo));
  throw new Error(JSON.stringify(errInfo));
}

async function testConnection() {
  try {
    await getDocFromServer(doc(db, 'test', 'connection'));
  } catch (error) {
    if (error instanceof Error && error.message.includes('the client is offline')) {
      console.error('Please check your Firebase configuration.');
    }
  }
}

void testConnection();

// Validation constants synchronized with firebase-blueprint.json
const ID_REGEX = /^[a-zA-Z0-9_-]+$/;
const REF_REGEX = /^[A-Za-z0-9._-]+$/;

function clampString(val: string | undefined, max: number): string {
  return (val ?? '').trim().slice(0, max);
}

function assertValidDocId(id: string, label: string): string {
  const trimmed = id.trim();
  if (!trimmed || trimmed.length > 128 || !ID_REGEX.test(trimmed)) {
    throw new Error(`${label} must match ^[a-zA-Z0-9_-]+$ and be at most 128 characters.`);
  }
  return trimmed;
}

function assertValidRef(refCode: string, label: string, maxLen: number): string {
  const trimmed = refCode.trim();
  if (trimmed.length < 2 || trimmed.length > maxLen || !REF_REGEX.test(trimmed)) {
    throw new Error(`${label} must be 2–${maxLen} characters matching ^[A-Za-z0-9._-]+$.`);
  }
  return trimmed;
}

export type QrPaymentStatus = 'ACTIVE' | 'PAID_REPORTED' | 'VERIFIED' | 'EXPIRED' | 'CANCELLED';

export interface ForgexQrPaymentRecord {
  id: string;
  ownerUid: string;
  transactionId: string;
  vpa: string;
  payeeName: string;
  amountPaise: number;
  amountRupees: string;
  note?: string;
  upiUri: string;
  validityMinutes: number;
  status: QrPaymentStatus;
  reportedUtr?: string;
  expiresAtMs: number;
  createdAt?: Timestamp | null;
  updatedAt?: Timestamp | null;
}

export type LedgerRecordType =
  | 'CUSTOMER'
  | 'PROJECT'
  | 'INVOICE'
  | 'PAYMENT_REQUEST'
  | 'PAYMENT_ATTEMPT'
  | 'RECEIPT'
  | 'DISPUTE'
  | 'BANK_ACCOUNT'
  | 'NOTE';

export type LedgerRecordStatus =
  | 'DRAFT'
  | 'ACTIVE'
  | 'PENDING'
  | 'VERIFIED'
  | 'SETTLED'
  | 'EXPIRED'
  | 'DISPUTED'
  | 'ARCHIVED';

export interface ForgexLedgerRecord {
  id: string;
  ownerUid: string;
  recordType: LedgerRecordType;
  referenceCode: string;
  title: string;
  counterpartyName?: string;
  amountPaise: number;
  status: LedgerRecordStatus;
  notes?: string;
  attachmentUrl?: string;
  attachmentPath?: string;
  createdAt?: Timestamp | null;
  updatedAt?: Timestamp | null;
}

export type StorageFileCategory =
  | 'RECEIPT'
  | 'PAYMENT_PROOF'
  | 'BANK_STATEMENT'
  | 'INVOICE_PDF'
  | 'DOCUMENT';

export interface ForgexStorageFileRecord {
  id: string;
  ownerUid: string;
  category: StorageFileCategory;
  fileName: string;
  contentType: string;
  sizeBytes: number;
  storagePath: string;
  downloadUrl: string;
  relatedRef?: string;
  createdAt?: Timestamp | null;
}

const STORAGE_CATEGORY_FOLDER: Record<StorageFileCategory, string> = {
  RECEIPT: 'receipt',
  PAYMENT_PROOF: 'payment_proof',
  BANK_STATEMENT: 'bank_statement',
  INVOICE_PDF: 'invoice_pdf',
  DOCUMENT: 'document',
};

/**
 * Syncs authenticated user profile & isolated private PII subcollection into `forgexpay` Firestore.
 */
export async function syncUserToForgexpay(
  fbUser: FirebaseUser,
  options?: { businessName?: string; defaultVpa?: string }
): Promise<void> {
  if (!fbUser.emailVerified) return;
  const uid = assertValidDocId(fbUser.uid, 'User UID');
  const userPath = `users/${uid}`;
  const privatePath = `users/${uid}/private/info`;

  try {
    const userRef = doc(db, 'users', uid);
    const existingSnap = await getDoc(userRef);
    const displayName = clampString(fbUser.displayName || fbUser.email?.split('@')[0] || 'ForgeX User', 120);

    if (!existingSnap.exists()) {
      await setDoc(userRef, {
        uid,
        displayName,
        role: 'CLIENT',
        createdAt: serverTimestamp(),
        updatedAt: serverTimestamp(),
      });
    } else {
      await updateDoc(userRef, {
        displayName,
        updatedAt: serverTimestamp(),
      });
    }

    const privateRef = doc(db, 'users', uid, 'private', 'info');
    const privateSnap = await getDoc(privateRef);
    const email = clampString(fbUser.email || 'user@forgex.local', 160);
    const payload: Record<string, unknown> = {
      uid,
      email,
      updatedAt: serverTimestamp(),
    };
    if (options?.businessName !== undefined) {
      payload.businessName = clampString(options.businessName, 120);
    }
    if (options?.defaultVpa !== undefined) {
      payload.defaultVpa = clampString(options.defaultVpa, 120);
    }

    if (!privateSnap.exists()) {
      await setDoc(privateRef, {
        ...payload,
        createdAt: serverTimestamp(),
      });
    } else {
      await updateDoc(privateRef, payload);
    }
  } catch (error) {
    handleFirestoreError(error, OperationType.WRITE, `${userPath} / ${privatePath}`);
  }
}

export async function saveQrPaymentRecord(input: {
  transactionId: string;
  vpa: string;
  payeeName: string;
  amountPaise: number;
  amountRupees: string;
  note?: string;
  upiUri: string;
  expiresAtMs: number;
}): Promise<ForgexQrPaymentRecord> {
  const currentUser = auth.currentUser;
  if (!currentUser) {
    throw new Error('Sign in with Firebase to save QR payments in the forgexpay database.');
  }
  const ownerUid = assertValidDocId(currentUser.uid, 'Owner UID');
  const transactionId = assertValidRef(input.transactionId, 'Transaction ID', 64);
  const qrId = assertValidDocId(transactionId.replace(/[^a-zA-Z0-9_-]/g, '_'), 'QR ID');
  const path = `qrPayments/${qrId}`;

  const docPayload: Record<string, unknown> = {
    ownerUid,
    transactionId,
    vpa: clampString(input.vpa, 120),
    payeeName: clampString(input.payeeName, 120),
    amountPaise: Math.round(input.amountPaise),
    amountRupees: clampString(input.amountRupees, 20),
    upiUri: clampString(input.upiUri, 512),
    validityMinutes: 10,
    status: 'ACTIVE' as QrPaymentStatus,
    expiresAtMs: Math.round(input.expiresAtMs),
    createdAt: serverTimestamp(),
    updatedAt: serverTimestamp(),
  };

  if (input.note && input.note.trim()) {
    docPayload.note = clampString(input.note, 120);
  }

  try {
    await setDoc(doc(db, 'qrPayments', qrId), docPayload);
    return {
      id: qrId,
      ownerUid,
      transactionId,
      vpa: docPayload.vpa as string,
      payeeName: docPayload.payeeName as string,
      amountPaise: docPayload.amountPaise as number,
      amountRupees: docPayload.amountRupees as string,
      note: docPayload.note as string | undefined,
      upiUri: docPayload.upiUri as string,
      validityMinutes: 10,
      status: 'ACTIVE',
      expiresAtMs: docPayload.expiresAtMs as number,
    };
  } catch (error) {
    handleFirestoreError(error, OperationType.CREATE, path);
  }
}

export async function updateQrPaymentStatus(
  qrId: string,
  status: 'EXPIRED' | 'CANCELLED' | 'PAID_REPORTED',
  reportedUtr?: string
): Promise<void> {
  const safeId = assertValidDocId(qrId, 'QR ID');
  const path = `qrPayments/${safeId}`;
  try {
    const patch: Record<string, unknown> = {
      status,
      updatedAt: serverTimestamp(),
    };
    if (status === 'PAID_REPORTED') {
      patch.reportedUtr = clampString(reportedUtr || '', 64);
    }
    await updateDoc(doc(db, 'qrPayments', safeId), patch);
  } catch (error) {
    handleFirestoreError(error, OperationType.UPDATE, path);
  }
}

export async function deleteQrPaymentRecord(qrId: string): Promise<void> {
  const safeId = assertValidDocId(qrId, 'QR ID');
  const path = `qrPayments/${safeId}`;
  try {
    await deleteDoc(doc(db, 'qrPayments', safeId));
  } catch (error) {
    handleFirestoreError(error, OperationType.DELETE, path);
  }
}

export function subscribeQrPaymentRecords(
  ownerUid: string,
  onData: (items: ForgexQrPaymentRecord[]) => void,
  onError?: (err: Error) => void
): Unsubscribe {
  const safeUid = assertValidDocId(ownerUid, 'Owner UID');
  const path = 'qrPayments';
  const q = query(
    collection(db, path),
    where('ownerUid', '==', safeUid),
    limit(50)
  );
  return onSnapshot(
    q,
    (snapshot) => {
      const items: ForgexQrPaymentRecord[] = snapshot.docs
        .map((d) => ({
          id: d.id,
          ...(d.data() as Omit<ForgexQrPaymentRecord, 'id'>),
        }))
        .sort((a, b) => {
          const at = a.createdAt?.toMillis?.() ?? a.expiresAtMs ?? 0;
          const bt = b.createdAt?.toMillis?.() ?? b.expiresAtMs ?? 0;
          return bt - at;
        });
      onData(items);
    },
    (error) => {
      try {
        handleFirestoreError(error, OperationType.LIST, path);
      } catch (wrapped) {
        if (onError) onError(wrapped as Error);
      }
    }
  );
}

export async function saveLedgerRecord(input: {
  recordType: LedgerRecordType;
  referenceCode: string;
  title: string;
  counterpartyName?: string;
  amountPaise: number;
  status: LedgerRecordStatus;
  notes?: string;
  attachmentUrl?: string;
  attachmentPath?: string;
}): Promise<string> {
  const currentUser = auth.currentUser;
  if (!currentUser) {
    throw new Error('Sign in with Firebase to store records in forgexpay.');
  }
  const ownerUid = assertValidDocId(currentUser.uid, 'Owner UID');
  const referenceCode = assertValidRef(input.referenceCode, 'Reference Code', 80);
  const recordId = assertValidDocId(
    `${input.recordType.toLowerCase()}_${Date.now()}_${Math.random().toString(36).slice(2, 7)}`,
    'Record ID'
  );
  const path = `paymentRecords/${recordId}`;

  const payload: Record<string, unknown> = {
    ownerUid,
    recordType: input.recordType,
    referenceCode,
    title: clampString(input.title, 160),
    amountPaise: Math.max(0, Math.round(input.amountPaise)),
    status: input.status,
    createdAt: serverTimestamp(),
    updatedAt: serverTimestamp(),
  };

  if (input.counterpartyName?.trim()) {
    payload.counterpartyName = clampString(input.counterpartyName, 120);
  }
  if (input.notes?.trim()) {
    payload.notes = clampString(input.notes, 1000);
  }
  if (input.attachmentUrl?.trim()) {
    payload.attachmentUrl = clampString(input.attachmentUrl, 1024);
  }
  if (input.attachmentPath?.trim()) {
    payload.attachmentPath = clampString(input.attachmentPath, 512);
  }

  try {
    await setDoc(doc(db, 'paymentRecords', recordId), payload);
    return recordId;
  } catch (error) {
    handleFirestoreError(error, OperationType.CREATE, path);
  }
}

export async function updateLedgerRecord(
  recordId: string,
  updates: {
    title?: string;
    counterpartyName?: string;
    amountPaise?: number;
    status?: LedgerRecordStatus;
    notes?: string;
  }
): Promise<void> {
  const safeId = assertValidDocId(recordId, 'Record ID');
  const path = `paymentRecords/${safeId}`;
  const patch: Record<string, unknown> = {
    updatedAt: serverTimestamp(),
  };
  if (updates.title !== undefined) patch.title = clampString(updates.title, 160);
  if (updates.counterpartyName !== undefined) {
    patch.counterpartyName = clampString(updates.counterpartyName, 120);
  }
  if (updates.amountPaise !== undefined) {
    patch.amountPaise = Math.max(0, Math.round(updates.amountPaise));
  }
  if (updates.status !== undefined) patch.status = updates.status;
  if (updates.notes !== undefined) patch.notes = clampString(updates.notes, 1000);

  try {
    await updateDoc(doc(db, 'paymentRecords', safeId), patch);
  } catch (error) {
    handleFirestoreError(error, OperationType.UPDATE, path);
  }
}

export async function deleteLedgerRecord(recordId: string): Promise<void> {
  const safeId = assertValidDocId(recordId, 'Record ID');
  const path = `paymentRecords/${safeId}`;
  try {
    await deleteDoc(doc(db, 'paymentRecords', safeId));
  } catch (error) {
    handleFirestoreError(error, OperationType.DELETE, path);
  }
}

export function subscribeLedgerRecords(
  ownerUid: string,
  onData: (items: ForgexLedgerRecord[]) => void,
  onError?: (err: Error) => void
): Unsubscribe {
  const safeUid = assertValidDocId(ownerUid, 'Owner UID');
  const path = 'paymentRecords';
  const q = query(
    collection(db, path),
    where('ownerUid', '==', safeUid),
    limit(100)
  );
  return onSnapshot(
    q,
    (snapshot) => {
      const items: ForgexLedgerRecord[] = snapshot.docs
        .map((d) => ({
          id: d.id,
          ...(d.data() as Omit<ForgexLedgerRecord, 'id'>),
        }))
        .sort((a, b) => {
          const at = a.createdAt?.toMillis?.() ?? 0;
          const bt = b.createdAt?.toMillis?.() ?? 0;
          return bt - at;
        });
      onData(items);
    },
    (error) => {
      try {
        handleFirestoreError(error, OperationType.LIST, path);
      } catch (wrapped) {
        if (onError) onError(wrapped as Error);
      }
    }
  );
}

export async function uploadForgexFile(
  file: File,
  category: StorageFileCategory,
  relatedRef?: string,
  onProgress?: (pct: number) => void
): Promise<ForgexStorageFileRecord> {
  const currentUser = auth.currentUser;
  if (!currentUser) {
    throw new Error('Sign in with Firebase to upload files to Firebase Storage.');
  }
  if (file.size <= 0 || file.size > 25 * 1024 * 1024) {
    throw new Error('File must be between 1 byte and 25 MB.');
  }

  const ownerUid = assertValidDocId(currentUser.uid, 'Owner UID');
  const safeFileName = file.name.replace(/[^a-zA-Z0-9._-]/g, '_').slice(0, 140) || 'document.bin';
  const folder = STORAGE_CATEGORY_FOLDER[category];
  const fileId = assertValidDocId(
    `file_${Date.now()}_${Math.random().toString(36).slice(2, 7)}`,
    'File ID'
  );
  const storagePath = `forgexpay/${ownerUid}/${folder}/${fileId}_${safeFileName}`;
  const storageRef = ref(storage, storagePath);

  const uploadTask = uploadBytesResumable(storageRef, file, {
    contentType: file.type || 'application/octet-stream',
  });

  await new Promise<void>((resolve, reject) => {
    uploadTask.on(
      'state_changed',
      (snap) => {
        if (onProgress && snap.totalBytes > 0) {
          onProgress(Math.round((snap.bytesTransferred / snap.totalBytes) * 100));
        }
      },
      (err) => reject(err),
      () => resolve()
    );
  });

  const downloadUrl = await getDownloadURL(uploadTask.snapshot.ref);
  const firestorePath = `storageFiles/${fileId}`;

  const docPayload: Record<string, unknown> = {
    ownerUid,
    category,
    fileName: clampString(file.name, 180),
    contentType: clampString(file.type || 'application/octet-stream', 120),
    sizeBytes: Math.round(file.size),
    storagePath: clampString(storagePath, 512),
    downloadUrl: clampString(downloadUrl, 1024),
    createdAt: serverTimestamp(),
  };

  if (relatedRef?.trim()) {
    docPayload.relatedRef = clampString(relatedRef, 80);
  }

  try {
    await setDoc(doc(db, 'storageFiles', fileId), docPayload);
    return {
      id: fileId,
      ownerUid,
      category,
      fileName: docPayload.fileName as string,
      contentType: docPayload.contentType as string,
      sizeBytes: docPayload.sizeBytes as number,
      storagePath: docPayload.storagePath as string,
      downloadUrl: docPayload.downloadUrl as string,
      relatedRef: docPayload.relatedRef as string | undefined,
    };
  } catch (error) {
    handleFirestoreError(error, OperationType.CREATE, firestorePath);
  }
}

export function subscribeStorageFiles(
  ownerUid: string,
  onData: (items: ForgexStorageFileRecord[]) => void,
  onError?: (err: Error) => void
): Unsubscribe {
  const safeUid = assertValidDocId(ownerUid, 'Owner UID');
  const path = 'storageFiles';
  const q = query(
    collection(db, path),
    where('ownerUid', '==', safeUid),
    limit(100)
  );
  return onSnapshot(
    q,
    (snapshot) => {
      const items: ForgexStorageFileRecord[] = snapshot.docs
        .map((d) => ({
          id: d.id,
          ...(d.data() as Omit<ForgexStorageFileRecord, 'id'>),
        }))
        .sort((a, b) => {
          const at = a.createdAt?.toMillis?.() ?? 0;
          const bt = b.createdAt?.toMillis?.() ?? 0;
          return bt - at;
        });
      onData(items);
    },
    (error) => {
      try {
        handleFirestoreError(error, OperationType.LIST, path);
      } catch (wrapped) {
        if (onError) onError(wrapped as Error);
      }
    }
  );
}

export async function deleteForgexFile(fileRecord: ForgexStorageFileRecord): Promise<void> {
  const safeId = assertValidDocId(fileRecord.id, 'File ID');
  const path = `storageFiles/${safeId}`;
  try {
    await deleteObject(ref(storage, fileRecord.storagePath)).catch((err) => {
      const code = typeof err === 'object' && err && 'code' in err ? String((err as { code?: unknown }).code) : '';
      if (code !== 'storage/object-not-found') {
        throw err;
      }
    });
    await deleteDoc(doc(db, 'storageFiles', safeId));
  } catch (error) {
    handleFirestoreError(error, OperationType.DELETE, path);
  }
}
