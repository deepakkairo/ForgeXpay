import React, { useEffect, useState } from 'react';
import {
  Cloud,
  Database,
  Upload,
  Trash2,
  ExternalLink,
  Plus,
  FileText,
  QrCode,
  CheckCircle2,
  AlertCircle,
} from 'lucide-react';
import { useAuth } from '../context/AuthContext.tsx';
import { AlertBanner, EmptyState, PageHeader, StatusBadge } from '../components/ui/Primitives.tsx';
import { formatInr } from '../lib/format.ts';
import {
  deleteForgexFile,
  deleteLedgerRecord,
  deleteQrPaymentRecord,
  firebaseConfig,
  saveLedgerRecord,
  subscribeLedgerRecords,
  subscribeQrPaymentRecords,
  subscribeStorageFiles,
  updateLedgerRecord,
  uploadForgexFile,
  type ForgexLedgerRecord,
  type ForgexQrPaymentRecord,
  type ForgexStorageFileRecord,
  type LedgerRecordStatus,
  type LedgerRecordType,
  type StorageFileCategory,
} from '../lib/forgexpay.ts';

function formatBytes(bytes: number): string {
  if (bytes < 1024) return `${bytes} B`;
  if (bytes < 1024 * 1024) return `${(bytes / 1024).toFixed(1)} KB`;
  return `${(bytes / (1024 * 1024)).toFixed(2)} MB`;
}

export function FirebaseVaultPage() {
  const { firebaseUser, isSandboxSession, signInWithGoogle } = useAuth();

  const [records, setRecords] = useState<ForgexLedgerRecord[]>([]);
  const [files, setFiles] = useState<ForgexStorageFileRecord[]>([]);
  const [qrHistory, setQrHistory] = useState<ForgexQrPaymentRecord[]>([]);
  const [syncError, setSyncError] = useState<string | null>(null);
  const [actionMsg, setActionMsg] = useState<string | null>(null);

  // New Firestore Record Form
  const [recordType, setRecordType] = useState<LedgerRecordType>('INVOICE');
  const [referenceCode, setReferenceCode] = useState('');
  const [title, setTitle] = useState('');
  const [counterpartyName, setCounterpartyName] = useState('');
  const [amountRupees, setAmountRupees] = useState('');
  const [recordStatus, setRecordStatus] = useState<LedgerRecordStatus>('ACTIVE');
  const [notes, setNotes] = useState('');
  const [savingRecord, setSavingRecord] = useState(false);

  // Firebase Storage Upload Form
  const [fileCategory, setFileCategory] = useState<StorageFileCategory>('PAYMENT_PROOF');
  const [relatedRef, setRelatedRef] = useState('');
  const [selectedFile, setSelectedFile] = useState<File | null>(null);
  const [uploadPct, setUploadPct] = useState<number | null>(null);
  const [uploading, setUploading] = useState(false);

  const canWriteCloud = Boolean(firebaseUser && firebaseUser.emailVerified && !isSandboxSession);

  useEffect(() => {
    if (!firebaseUser || isSandboxSession) {
      setRecords([]);
      setFiles([]);
      setQrHistory([]);
      return;
    }

    setSyncError(null);
    const unsubRecords = subscribeLedgerRecords(
      firebaseUser.uid,
      (items) => setRecords(items),
      (err) => setSyncError(err.message)
    );
    const unsubFiles = subscribeStorageFiles(
      firebaseUser.uid,
      (items) => setFiles(items),
      (err) => setSyncError(err.message)
    );
    const unsubQr = subscribeQrPaymentRecords(
      firebaseUser.uid,
      (items) => setQrHistory(items),
      (err) => setSyncError(err.message)
    );

    return () => {
      unsubRecords();
      unsubFiles();
      unsubQr();
    };
  }, [firebaseUser, isSandboxSession]);

  const handleSaveRecord = async (e: React.FormEvent) => {
    e.preventDefault();
    setSyncError(null);
    setActionMsg(null);

    if (!canWriteCloud) {
      setSyncError('Sign in with a verified Google account to write records to the forgexpay database.');
      return;
    }

    const cleanTitle = title.trim();
    if (!cleanTitle) {
      setSyncError('Enter a title for the record.');
      return;
    }

    const numericRupees = Number(amountRupees || '0');
    if (Number.isNaN(numericRupees) || numericRupees < 0) {
      setSyncError('Enter a valid non-negative INR amount.');
      return;
    }

    const refCode =
      referenceCode.trim() ||
      `FX-${recordType.slice(0, 3)}-${Math.floor(100000 + Math.random() * 900000)}`;

    setSavingRecord(true);
    try {
      await saveLedgerRecord({
        recordType,
        referenceCode: refCode,
        title: cleanTitle,
        counterpartyName: counterpartyName.trim(),
        amountPaise: Math.round(numericRupees * 100),
        status: recordStatus,
        notes: notes.trim(),
      });
      setReferenceCode('');
      setTitle('');
      setCounterpartyName('');
      setAmountRupees('');
      setNotes('');
      setActionMsg(`Saved ${refCode} to Firestore database "${firebaseConfig.firestoreDatabaseId}".`);
    } catch (err) {
      setSyncError(err instanceof Error ? err.message : 'Unable to save Firestore record.');
    } finally {
      setSavingRecord(false);
    }
  };

  const handleUploadFile = async (e: React.FormEvent) => {
    e.preventDefault();
    setSyncError(null);
    setActionMsg(null);

    if (!canWriteCloud) {
      setSyncError('Sign in with a verified Google account to upload files to Firebase Storage.');
      return;
    }
    if (!selectedFile) {
      setSyncError('Choose a file to upload.');
      return;
    }

    setUploading(true);
    setUploadPct(0);
    try {
      const uploaded = await uploadForgexFile(
        selectedFile,
        fileCategory,
        relatedRef.trim() || undefined,
        (pct) => setUploadPct(pct)
      );
      setSelectedFile(null);
      setRelatedRef('');
      setActionMsg(`Uploaded "${uploaded.fileName}" to Firebase Storage (forgexpay).`);
    } catch (err) {
      setSyncError(err instanceof Error ? err.message : 'Firebase Storage upload failed.');
    } finally {
      setUploading(false);
      setUploadPct(null);
    }
  };

  return (
    <div className="space-y-6">
      <PageHeader
        title="Firebase Cloud Data & Storage (forgexpay)"
        description={`Connected to Google Firebase project ${firebaseConfig.projectId} · Firestore database "${firebaseConfig.firestoreDatabaseId}" · Bucket ${firebaseConfig.storageBucket}.`}
      />

      {!firebaseUser || isSandboxSession ? (
        <div className="rounded-xl border border-amber-200 dark:border-amber-900/50 bg-amber-50/70 dark:bg-amber-950/20 p-4 flex flex-col sm:flex-row sm:items-center justify-between gap-4">
          <div className="flex items-start gap-2.5 text-xs text-amber-900 dark:text-amber-200">
            <AlertCircle className="w-4 h-4 shrink-0 mt-0.5" />
            <div>
              <div className="font-semibold">Firebase Authentication Required for Cloud Storage & Sync</div>
              <div className="text-amber-800/90 dark:text-amber-300/80 mt-0.5">
                Sign in with Google to read and write persistent records in the <span className="font-mono">forgexpay</span> database and upload documents to Firebase Storage.
              </div>
            </div>
          </div>
          <button
            type="button"
            onClick={() => void signInWithGoogle()}
            className="px-4 py-2 rounded-lg bg-slate-900 dark:bg-slate-100 text-white dark:text-slate-950 text-xs font-semibold shrink-0 hover:opacity-90"
          >
            Sign in with Google
          </button>
        </div>
      ) : !firebaseUser.emailVerified ? (
        <AlertBanner
          tone="warning"
          message="Verify your email address or sign in with Google to unlock cloud writes in the forgexpay Firestore database and Storage bucket."
        />
      ) : null}

      {syncError && <AlertBanner tone="error" message={syncError} />}
      {actionMsg && (
        <div className="rounded-xl border border-emerald-200 dark:border-emerald-900/60 bg-emerald-50/70 dark:bg-emerald-950/20 px-4 py-3 text-xs text-emerald-800 dark:text-emerald-200 flex items-center gap-2">
          <CheckCircle2 className="w-4 h-4 shrink-0" />
          <span>{actionMsg}</span>
        </div>
      )}

      {/* Connection Summary Strip */}
      <div className="grid grid-cols-1 md:grid-cols-3 gap-4">
        <div className="border border-slate-200 dark:border-slate-800 bg-white dark:bg-[#0D1424] rounded-xl p-4">
          <div className="flex items-center gap-2 text-xs font-medium text-slate-500 dark:text-slate-400">
            <Database className="w-4 h-4 text-indigo-600 dark:text-indigo-400" />
            <span>Firestore Database</span>
          </div>
          <div className="mt-1.5 text-sm font-mono font-bold text-slate-900 dark:text-slate-100">
            {firebaseConfig.firestoreDatabaseId}
          </div>
          <div className="mt-1 text-[11px] text-slate-500 dark:text-slate-400">
            {records.length} ledger records · {qrHistory.length} timed QRs synced
          </div>
        </div>

        <div className="border border-slate-200 dark:border-slate-800 bg-white dark:bg-[#0D1424] rounded-xl p-4">
          <div className="flex items-center gap-2 text-xs font-medium text-slate-500 dark:text-slate-400">
            <Cloud className="w-4 h-4 text-sky-600 dark:text-sky-400" />
            <span>Firebase Storage Bucket</span>
          </div>
          <div className="mt-1.5 text-xs font-mono font-semibold text-slate-900 dark:text-slate-100 truncate">
            {firebaseConfig.storageBucket}
          </div>
          <div className="mt-1 text-[11px] text-slate-500 dark:text-slate-400">
            {files.length} files stored under <span className="font-mono">forgexpay/</span>
          </div>
        </div>

        <div className="border border-slate-200 dark:border-slate-800 bg-white dark:bg-[#0D1424] rounded-xl p-4">
          <div className="flex items-center gap-2 text-xs font-medium text-slate-500 dark:text-slate-400">
            <QrCode className="w-4 h-4 text-emerald-600 dark:text-emerald-400" />
            <span>10-Min QR Cloud History</span>
          </div>
          <div className="mt-1.5 text-sm font-mono font-bold text-slate-900 dark:text-slate-100">
            {qrHistory.filter((q) => q.status === 'ACTIVE' && q.expiresAtMs > Date.now()).length} Active
          </div>
          <div className="mt-1 text-[11px] text-slate-500 dark:text-slate-400">
            Auto-persisted from UPI QR Code Generator
          </div>
        </div>
      </div>

      {/* Forms: Save Record + Upload File */}
      <div className="grid grid-cols-1 lg:grid-cols-12 gap-6 items-start">
        {/* Save Business/Payment Record to forgexpay Firestore */}
        <form
          onSubmit={handleSaveRecord}
          className="lg:col-span-6 border border-slate-200 dark:border-slate-800 bg-white dark:bg-[#0D1424] rounded-xl p-5 space-y-4"
        >
          <div className="flex items-center justify-between">
            <div>
              <h2 className="text-sm font-semibold text-slate-900 dark:text-slate-100">
                Store Data in Firestore ({firebaseConfig.firestoreDatabaseId})
              </h2>
              <p className="text-xs text-slate-500 dark:text-slate-400">
                Persist invoices, customer records, payment notes, and receipts in Google Firebase.
              </p>
            </div>
          </div>

          <div className="grid grid-cols-1 sm:grid-cols-2 gap-3 text-xs">
            <div>
              <label className="block text-[11px] font-medium text-slate-500 mb-1">Record Type</label>
              <select
                value={recordType}
                onChange={(e) => setRecordType(e.target.value as LedgerRecordType)}
                className="forge-input w-full h-9 px-2.5 rounded-lg border border-slate-300 dark:border-slate-700 bg-white dark:bg-slate-950"
              >
                <option value="INVOICE">Invoice</option>
                <option value="PAYMENT_REQUEST">Payment Request</option>
                <option value="PAYMENT_ATTEMPT">Payment Attempt</option>
                <option value="RECEIPT">Receipt</option>
                <option value="CUSTOMER">Customer</option>
                <option value="PROJECT">Project</option>
                <option value="DISPUTE">Dispute</option>
                <option value="NOTE">Ledger Note</option>
              </select>
            </div>

            <div>
              <label className="block text-[11px] font-medium text-slate-500 mb-1">
                Reference Code (optional)
              </label>
              <input
                type="text"
                value={referenceCode}
                onChange={(e) => setReferenceCode(e.target.value)}
                placeholder="Auto-generated if blank"
                className="forge-input w-full h-9 px-2.5 font-mono rounded-lg border border-slate-300 dark:border-slate-700 bg-white dark:bg-slate-950"
              />
            </div>

            <div className="sm:col-span-2">
              <label className="block text-[11px] font-medium text-slate-500 mb-1">Title *</label>
              <input
                type="text"
                required
                value={title}
                onChange={(e) => setTitle(e.target.value)}
                placeholder="e.g. Milestone 2 Settlement — Acme Studio"
                className="forge-input w-full h-9 px-2.5 rounded-lg border border-slate-300 dark:border-slate-700 bg-white dark:bg-slate-950"
              />
            </div>

            <div>
              <label className="block text-[11px] font-medium text-slate-500 mb-1">
                Counterparty / Client
              </label>
              <input
                type="text"
                value={counterpartyName}
                onChange={(e) => setCounterpartyName(e.target.value)}
                placeholder="Client or vendor name"
                className="forge-input w-full h-9 px-2.5 rounded-lg border border-slate-300 dark:border-slate-700 bg-white dark:bg-slate-950"
              />
            </div>

            <div>
              <label className="block text-[11px] font-medium text-slate-500 mb-1">Amount (INR)</label>
              <input
                type="number"
                min="0"
                step="0.01"
                value={amountRupees}
                onChange={(e) => setAmountRupees(e.target.value)}
                placeholder="0.00"
                className="forge-input w-full h-9 px-2.5 font-mono rounded-lg border border-slate-300 dark:border-slate-700 bg-white dark:bg-slate-950"
              />
            </div>

            <div>
              <label className="block text-[11px] font-medium text-slate-500 mb-1">Status</label>
              <select
                value={recordStatus}
                onChange={(e) => setRecordStatus(e.target.value as LedgerRecordStatus)}
                className="forge-input w-full h-9 px-2.5 rounded-lg border border-slate-300 dark:border-slate-700 bg-white dark:bg-slate-950"
              >
                <option value="ACTIVE">ACTIVE</option>
                <option value="PENDING">PENDING</option>
                <option value="VERIFIED">VERIFIED</option>
                <option value="SETTLED">SETTLED</option>
                <option value="DRAFT">DRAFT</option>
              </select>
            </div>

            <div className="sm:col-span-2">
              <label className="block text-[11px] font-medium text-slate-500 mb-1">Notes</label>
              <textarea
                rows={2}
                maxLength={1000}
                value={notes}
                onChange={(e) => setNotes(e.target.value)}
                placeholder="Optional settlement notes, UTR reference, or details..."
                className="forge-input w-full px-2.5 py-2 rounded-lg border border-slate-300 dark:border-slate-700 bg-white dark:bg-slate-950"
              />
            </div>
          </div>

          <button
            type="submit"
            disabled={savingRecord || !canWriteCloud}
            className="w-full inline-flex items-center justify-center gap-2 px-4 py-2.5 rounded-xl bg-indigo-600 text-white text-xs font-semibold hover:bg-indigo-700 disabled:opacity-50"
          >
            <Plus className="w-4 h-4" />
            <span>{savingRecord ? 'Saving to forgexpay...' : 'Save Record to Firebase'}</span>
          </button>
        </form>

        {/* Upload File to Firebase Storage */}
        <form
          onSubmit={handleUploadFile}
          className="lg:col-span-6 border border-slate-200 dark:border-slate-800 bg-white dark:bg-[#0D1424] rounded-xl p-5 space-y-4"
        >
          <div>
            <h2 className="text-sm font-semibold text-slate-900 dark:text-slate-100">
              Upload to Firebase Storage (forgexpay/)
            </h2>
            <p className="text-xs text-slate-500 dark:text-slate-400">
              Store payment screenshots, verified receipts, PDF invoices, or CSV bank statements (up to 25 MB).
            </p>
          </div>

          <div className="grid grid-cols-1 sm:grid-cols-2 gap-3 text-xs">
            <div>
              <label className="block text-[11px] font-medium text-slate-500 mb-1">Category</label>
              <select
                value={fileCategory}
                onChange={(e) => setFileCategory(e.target.value as StorageFileCategory)}
                className="forge-input w-full h-9 px-2.5 rounded-lg border border-slate-300 dark:border-slate-700 bg-white dark:bg-slate-950"
              >
                <option value="PAYMENT_PROOF">Payment Proof / Screenshot</option>
                <option value="RECEIPT">Verified Receipt</option>
                <option value="BANK_STATEMENT">Bank Statement (CSV/PDF)</option>
                <option value="INVOICE_PDF">Invoice PDF</option>
                <option value="DOCUMENT">General Document</option>
              </select>
            </div>

            <div>
              <label className="block text-[11px] font-medium text-slate-500 mb-1">
                Linked Reference (optional)
              </label>
              <input
                type="text"
                maxLength={80}
                value={relatedRef}
                onChange={(e) => setRelatedRef(e.target.value)}
                placeholder="e.g. FXPAY-QR-1029"
                className="forge-input w-full h-9 px-2.5 font-mono rounded-lg border border-slate-300 dark:border-slate-700 bg-white dark:bg-slate-950"
              />
            </div>

            <div className="sm:col-span-2">
              <label className="block text-[11px] font-medium text-slate-500 mb-1">Select File *</label>
              <input
                type="file"
                onChange={(e) => setSelectedFile(e.target.files?.[0] || null)}
                className="block w-full text-xs text-slate-600 dark:text-slate-300 file:mr-3 file:py-2 file:px-3 file:rounded-lg file:border-0 file:text-xs file:font-semibold file:bg-slate-100 dark:file:bg-slate-800 file:text-slate-800 dark:file:text-slate-100 hover:file:bg-slate-200 dark:hover:file:bg-slate-700"
              />
              {selectedFile && (
                <p className="mt-1.5 text-[11px] text-slate-500">
                  Selected: <span className="font-mono">{selectedFile.name}</span> ({formatBytes(selectedFile.size)})
                </p>
              )}
            </div>
          </div>

          {uploadPct !== null && (
            <div className="w-full h-2 rounded-full bg-slate-100 dark:bg-slate-800 overflow-hidden">
              <div
                className="h-full bg-sky-600 transition-all"
                style={{ width: `${uploadPct}%` }}
              />
            </div>
          )}

          <button
            type="submit"
            disabled={uploading || !selectedFile || !canWriteCloud}
            className="w-full inline-flex items-center justify-center gap-2 px-4 py-2.5 rounded-xl bg-slate-900 dark:bg-slate-100 text-white dark:text-slate-950 text-xs font-semibold hover:opacity-90 disabled:opacity-50"
          >
            <Upload className="w-4 h-4" />
            <span>{uploading ? `Uploading (${uploadPct ?? 0}%)...` : 'Upload to Firebase Storage'}</span>
          </button>
        </form>
      </div>

      {/* Stored Firestore Records & Uploaded Storage Files */}
      <div className="grid grid-cols-1 lg:grid-cols-12 gap-6 items-start">
        <div className="lg:col-span-7 border border-slate-200 dark:border-slate-800 bg-white dark:bg-[#0D1424] rounded-xl overflow-hidden">
          <div className="px-5 py-4 border-b border-slate-200 dark:border-slate-800 flex items-center justify-between">
            <h2 className="text-sm font-semibold">Saved Records in {firebaseConfig.firestoreDatabaseId}</h2>
            <span className="text-xs font-mono text-slate-500">{records.length} items</span>
          </div>

          {records.length === 0 ? (
            <div className="p-6">
              <EmptyState
                icon={Database}
                title="No cloud records saved yet"
                description="Use the form above to store invoices, receipts, customers, or notes directly in Firestore."
              />
            </div>
          ) : (
            <div className="divide-y divide-slate-200 dark:divide-slate-800 max-h-[440px] overflow-y-auto">
              {records.map((rec) => (
                <div key={rec.id} className="px-5 py-3.5 flex items-start justify-between gap-4">
                  <div className="min-w-0">
                    <div className="flex flex-wrap items-center gap-2">
                      <span className="font-mono text-xs font-semibold text-slate-900 dark:text-slate-100">
                        {rec.referenceCode}
                      </span>
                      <span className="text-[11px] font-mono text-indigo-600 dark:text-indigo-400">
                        {rec.recordType}
                      </span>
                      <StatusBadge status={rec.status} />
                    </div>
                    <div className="text-xs font-medium text-slate-800 dark:text-slate-200 mt-0.5">
                      {rec.title}
                    </div>
                    {rec.counterpartyName && (
                      <div className="text-[11px] text-slate-500 dark:text-slate-400">
                        {rec.counterpartyName}
                      </div>
                    )}
                    {rec.notes && (
                      <div className="text-[11px] text-slate-500 dark:text-slate-400 mt-1 line-clamp-2">
                        {rec.notes}
                      </div>
                    )}
                  </div>
                  <div className="text-right shrink-0 space-y-1.5">
                    <div className="font-mono text-xs font-bold text-slate-900 dark:text-slate-100">
                      {formatInr(rec.amountPaise)}
                    </div>
                    <div className="flex items-center justify-end gap-1.5">
                      {rec.status !== 'VERIFIED' && rec.status !== 'SETTLED' && (
                        <button
                          type="button"
                          onClick={() => void updateLedgerRecord(rec.id, { status: 'VERIFIED' })}
                          className="text-[11px] font-medium text-emerald-700 dark:text-emerald-400 hover:underline"
                        >
                          Mark Verified
                        </button>
                      )}
                      <button
                        type="button"
                        onClick={() => void deleteLedgerRecord(rec.id)}
                        className="p-1 text-slate-400 hover:text-red-600 dark:hover:text-red-400"
                        title="Delete record"
                        aria-label="Delete record"
                      >
                        <Trash2 className="w-3.5 h-3.5" />
                      </button>
                    </div>
                  </div>
                </div>
              ))}
            </div>
          )}
        </div>

        <div className="lg:col-span-5 border border-slate-200 dark:border-slate-800 bg-white dark:bg-[#0D1424] rounded-xl overflow-hidden">
          <div className="px-5 py-4 border-b border-slate-200 dark:border-slate-800 flex items-center justify-between">
            <h2 className="text-sm font-semibold">Firebase Storage Files</h2>
            <span className="text-xs font-mono text-slate-500">{files.length} files</span>
          </div>

          {files.length === 0 ? (
            <div className="p-6">
              <EmptyState
                icon={FileText}
                title="No files uploaded yet"
                description="Upload payment screenshots, receipts, or bank statements to store them securely in Firebase Storage."
              />
            </div>
          ) : (
            <div className="divide-y divide-slate-200 dark:divide-slate-800 max-h-[440px] overflow-y-auto">
              {files.map((f) => (
                <div key={f.id} className="px-5 py-3.5 flex items-center justify-between gap-3">
                  <div className="min-w-0">
                    <div className="text-xs font-medium text-slate-900 dark:text-slate-100 truncate">
                      {f.fileName}
                    </div>
                    <div className="text-[11px] text-slate-500 dark:text-slate-400 font-mono truncate">
                      {f.category} · {formatBytes(f.sizeBytes)}
                      {f.relatedRef ? ` · ${f.relatedRef}` : ''}
                    </div>
                  </div>
                  <div className="flex items-center gap-1.5 shrink-0">
                    <a
                      href={f.downloadUrl}
                      target="_blank"
                      rel="noopener noreferrer"
                      className="inline-flex items-center gap-1 px-2 py-1 rounded-md border border-slate-200 dark:border-slate-700 text-[11px] font-medium text-slate-700 dark:text-slate-200 hover:bg-slate-50 dark:hover:bg-slate-800"
                    >
                      <ExternalLink className="w-3 h-3" />
                      <span>Open</span>
                    </a>
                    <button
                      type="button"
                      onClick={() => void deleteForgexFile(f)}
                      className="p-1.5 text-slate-400 hover:text-red-600 dark:hover:text-red-400"
                      title="Delete file"
                      aria-label="Delete file"
                    >
                      <Trash2 className="w-3.5 h-3.5" />
                    </button>
                  </div>
                </div>
              ))}
            </div>
          )}
        </div>
      </div>

      {/* 10-Min Timed QR Records Stored in Firestore */}
      {qrHistory.length > 0 && (
        <div className="border border-slate-200 dark:border-slate-800 bg-white dark:bg-[#0D1424] rounded-xl overflow-hidden">
          <div className="px-5 py-3.5 border-b border-slate-200 dark:border-slate-800 flex items-center justify-between">
            <h2 className="text-sm font-semibold">Saved 10-Minute Timed QR Records (Firestore)</h2>
            <span className="text-xs font-mono text-slate-500">{qrHistory.length} QRs</span>
          </div>
          <div className="divide-y divide-slate-200 dark:divide-slate-800">
            {qrHistory.slice(0, 12).map((item) => {
              const expired = item.status === 'EXPIRED' || Date.now() >= item.expiresAtMs;
              return (
                <div key={item.id} className="px-5 py-3 flex items-center justify-between gap-4 text-xs">
                  <div className="min-w-0">
                    <div className="flex items-center gap-2">
                      <span className="font-mono font-semibold">{item.transactionId}</span>
                      <StatusBadge status={expired && item.status === 'ACTIVE' ? 'EXPIRED' : item.status} />
                    </div>
                    <div className="text-[11px] text-slate-500 dark:text-slate-400 truncate">
                      {item.vpa} · Expires {new Date(item.expiresAtMs).toLocaleTimeString()}
                    </div>
                  </div>
                  <div className="flex items-center gap-3 shrink-0">
                    <span className="font-mono font-bold">{formatInr(item.amountPaise)}</span>
                    <button
                      type="button"
                      onClick={() => void deleteQrPaymentRecord(item.id)}
                      className="p-1 text-slate-400 hover:text-red-600 dark:hover:text-red-400"
                      aria-label="Delete QR record"
                    >
                      <Trash2 className="w-3.5 h-3.5" />
                    </button>
                  </div>
                </div>
              );
            })}
          </div>
        </div>
      )}
    </div>
  );
}
