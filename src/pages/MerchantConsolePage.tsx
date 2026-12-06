import React, { useEffect, useState, useCallback, useMemo } from 'react';
import {
  RefreshCw,
  Download,
  ShieldCheck,
  Clock,
  Landmark,
  FileText,
  KeyRound,
  Receipt as ReceiptIcon,
  ArrowUpRight,
  Building2,
} from 'lucide-react';
import { apiRequest } from '../lib/api.ts';
import { formatInr, formatShortDate, formatUtcDateTime } from '../lib/format.ts';
import { useAuth } from '../context/AuthContext.tsx';
import {
  AlertBanner,
  CopyButton,
  DetailDrawer,
  EmptyState,
  MetricCard,
  PageHeader,
  SearchInput,
  SegmentedTabs,
  SkeletonRows,
  StatusBadge,
} from '../components/ui/Primitives.tsx';
import { VerifiedCollectionsChart, AnalyticsTransaction } from '../components/AnalyticsPanel.tsx';

type ConsoleTab = 'overview' | 'transactions' | 'requests' | 'receipts' | 'account';

interface OverviewPayload {
  metrics: {
    totalVerifiedCollectionsPaise: number;
    totalExpectedPaise: number;
    totalReportedUnverifiedPaise: number;
    outstandingBalancePaise: number;
    outstandingInvoicesCount: number;
    paymentsAwaitingVerificationCount: number;
    activeDisputesCount: number;
    reconciliationExceptionsCount: number;
    connectedApplicationsCount: number;
    apiTotalRequests: number;
    apiFailedRequests: number;
  };
  activeReceivingAccount: {
    accountCode: string;
    bankName: string;
    accountNumberMasked: string;
    upiId: string;
    manualCheckAttested: boolean;
  } | null;
}

interface TransactionRow extends AnalyticsTransaction {
  requestRef: string;
  invoiceRef: string;
  projectRef: string;
  projectName: string;
  customerRef: string;
  customerName: string;
  receivingUpiSnapshot: string;
  reportedAmountPaise: number | null;
  customerReportedUtr: string | null;
  verifiedUtr: string | null;
}

interface PaymentRequestRow {
  id: string;
  requestRef: string;
  invoiceRef: string;
  projectRef: string;
  projectName: string;
  customerRef: string;
  customerName: string;
  category: string;
  title: string;
  amountDuePaise: number;
  amountVerifiedPaise: number;
  remainingDuePaise: number;
  status: string;
  createdAt: string;
}

interface ReceiptRow {
  id: string;
  receiptNumber: string;
  paymentRef: string;
  invoiceRef: string;
  projectName: string;
  customerName: string;
  customerRef: string;
  category: string;
  paidAmountPaise: number;
  verifiedUtr: string;
  issuedAt: string;
  pdfDownloadUrl: string;
}

interface BusinessProfileSettings {
  legalName?: string;
  address?: string;
  email?: string;
  taxRegime?: string;
  gstin?: string;
}

interface ConnectedAppRow {
  id: string;
  appCode: string;
  name: string;
  category: string;
  isActive: boolean;
  activeCredentialCount: number;
  totalRequests: number;
  totalFailures: number;
  credentials: Array<{
    id: string;
    label: string;
    keyPrefix: string;
    isRevoked: boolean;
  }>;
}

interface ClientPortalPayload {
  customer: {
    customerRef: string;
    name: string;
    email: string;
    companyName: string;
  } | null;
  projects: Array<{
    id: string;
    projectRef: string;
    name: string;
    totalContractPaise: number;
    verifiedPaidPaise: number;
    outstandingPaise: number;
    status: string;
  }>;
  paymentRequests: Array<{
    id: string;
    requestRef: string;
    title: string;
    category: string;
    amountDuePaise: number;
    remainingDuePaise: number;
    status: string;
  }>;
  attempts: Array<{
    id: string;
    paymentRef: string;
    expectedAmountPaise: number;
    verifiedAmountPaise: number | null;
    status: string;
    receivingUpiId: string;
    verifiedUtr: string | null;
    createdAt: string;
  }>;
  receipts: Array<{
    id: string;
    receiptNumber: string;
    paidAmountPaise: number;
    verifiedUtr: string;
    issuedAt: string;
    pdfDownloadUrl: string;
  }>;
}

interface EmployeeProjectPayload {
  projectRef: string;
  name: string;
  status: string;
  progressPercent: number;
  advanceVerified: boolean;
  milestones: Array<{
    requestRef: string;
    category: string;
    title: string;
    status: string;
    dueDate: string | null;
  }>;
}

export function MerchantConsolePage() {
  const { profile, hasAnyRole, activeReceivingSummary } = useAuth();
  const isAdminStaff = hasAnyRole('SUPER_ADMIN', 'FINANCE_ADMIN', 'ADMIN_HQ');
  const isSuperAdmin = hasAnyRole('SUPER_ADMIN');
  const isClient = !isAdminStaff && hasAnyRole('CLIENT');

  const [tab, setTab] = useState<ConsoleTab>('overview');
  const [loading, setLoading] = useState(true);
  const [error, setError] = useState<string | null>(null);

  const [overview, setOverview] = useState<OverviewPayload | null>(null);
  const [transactions, setTransactions] = useState<TransactionRow[]>([]);
  const [requests, setRequests] = useState<PaymentRequestRow[]>([]);
  const [receipts, setReceipts] = useState<ReceiptRow[]>([]);
  const [businessProfile, setBusinessProfile] = useState<BusinessProfileSettings | null>(null);
  const [connectedApps, setConnectedApps] = useState<ConnectedAppRow[]>([]);

  const [clientData, setClientData] = useState<ClientPortalPayload | null>(null);
  const [employeeProjects, setEmployeeProjects] = useState<EmployeeProjectPayload[]>([]);

  const [txStatusFilter, setTxStatusFilter] = useState('ALL');
  const [query, setQuery] = useState('');
  const [selectedTx, setSelectedTx] = useState<TransactionRow | null>(null);

  const load = useCallback(async () => {
    setLoading(true);
    setError(null);
    try {
      if (isAdminStaff) {
        const [ovRes, txRes, reqRes, rcRes, settingsRes, appsRes] = await Promise.allSettled([
          apiRequest<OverviewPayload>('/overview'),
          apiRequest<{ transactions: TransactionRow[] }>('/transactions?status=ALL'),
          apiRequest<{ paymentRequests: PaymentRequestRow[] }>('/payment-requests'),
          apiRequest<{ receipts: ReceiptRow[] }>('/receipts'),
          isSuperAdmin
            ? apiRequest<{ business_profile?: BusinessProfileSettings }>('/settings')
            : Promise.resolve(null),
          isSuperAdmin
            ? apiRequest<{ applications: ConnectedAppRow[] }>('/admin/applications')
            : Promise.resolve(null),
        ]);

        if (ovRes.status === 'fulfilled') setOverview(ovRes.value);
        else throw ovRes.reason;

        if (txRes.status === 'fulfilled') setTransactions(txRes.value.transactions);
        if (reqRes.status === 'fulfilled') setRequests(reqRes.value.paymentRequests);
        if (rcRes.status === 'fulfilled') setReceipts(rcRes.value.receipts);
        if (settingsRes.status === 'fulfilled' && settingsRes.value?.business_profile) {
          setBusinessProfile(settingsRes.value.business_profile);
        }
        if (appsRes.status === 'fulfilled' && appsRes.value?.applications) {
          setConnectedApps(appsRes.value.applications);
        }
      } else if (isClient) {
        const res = await apiRequest<ClientPortalPayload>('/client/portal');
        setClientData(res);
      } else {
        const res = await apiRequest<{ projects: EmployeeProjectPayload[] }>('/employee/projects');
        setEmployeeProjects(res.projects);
      }
    } catch (err) {
      setError(err instanceof Error ? err.message : 'Unable to load Merchant Console data.');
    } finally {
      setLoading(false);
    }
  }, [isAdminStaff, isSuperAdmin, isClient]);

  useEffect(() => {
    void load();
  }, [load]);

  const filteredTransactions = useMemo(() => {
    const q = query.trim().toLowerCase();
    return transactions.filter((tx) => {
      if (txStatusFilter !== 'ALL' && tx.status !== txStatusFilter) return false;
      if (!q) return true;
      return (
        tx.paymentRef.toLowerCase().includes(q) ||
        tx.customerName.toLowerCase().includes(q) ||
        tx.invoiceRef.toLowerCase().includes(q) ||
        tx.projectName.toLowerCase().includes(q) ||
        (tx.verifiedUtr || '').toLowerCase().includes(q) ||
        (tx.customerReportedUtr || '').toLowerCase().includes(q)
      );
    });
  }, [transactions, txStatusFilter, query]);

  const exportRealTransactionsCsv = () => {
    const csvCell = (val: unknown) => `"${String(val ?? '').replace(/"/g, '""')}"`;
    const header = [
      'Payment Ref',
      'Customer',
      'Invoice Ref',
      'Project',
      'Category',
      'Expected INR',
      'Verified INR',
      'Status',
      'UTR',
      'Created UTC',
    ].join(',');
    const lines = filteredTransactions.map((tx) =>
      [
        csvCell(tx.paymentRef),
        csvCell(tx.customerName),
        csvCell(tx.invoiceRef),
        csvCell(tx.projectName),
        csvCell(tx.category),
        csvCell((tx.expectedAmountPaise / 100).toFixed(2)),
        csvCell(tx.verifiedAmountPaise !== null ? (tx.verifiedAmountPaise / 100).toFixed(2) : ''),
        csvCell(tx.status),
        csvCell(tx.verifiedUtr || tx.customerReportedUtr || ''),
        csvCell(tx.createdAt),
      ].join(',')
    );
    const blob = new Blob([[header, ...lines].join('\n')], { type: 'text/csv;charset=utf-8;' });
    const url = URL.createObjectURL(blob);
    const a = document.createElement('a');
    a.href = url;
    a.download = `forgex-4xpay-transactions.csv`;
    a.click();
    URL.revokeObjectURL(url);
  };

  if (loading) {
    return (
      <div className="space-y-6">
        <PageHeader
          title="Merchant Console"
          description="Live collections, UPI receiving account summary, payment requests, and verified receipts synced directly from your 4XPay backend."
        />
        <SkeletonRows rows={6} />
      </div>
    );
  }

  // Scoped Client Merchant View (real /client/portal data only)
  if (isClient) {
    const totalVerifiedPaise = (clientData?.receipts || []).reduce(
      (sum, r) => sum + r.paidAmountPaise,
      0
    );
    const totalOutstandingPaise = (clientData?.projects || []).reduce(
      (sum, p) => sum + p.outstandingPaise,
      0
    );

    return (
      <div className="space-y-6">
        <PageHeader
          kicker={clientData?.customer?.companyName || profile?.displayName || 'Client Account'}
          title="Merchant Console — Client Billing Summary"
          description="Live account balances, active payment requests, and verified payment receipts."
          actions={
            <button
              type="button"
              onClick={() => void load()}
              className="inline-flex items-center gap-1.5 px-3 py-2 text-xs font-medium rounded-lg border border-slate-200 dark:border-slate-700 bg-white dark:bg-slate-900 hover:bg-slate-50 dark:hover:bg-slate-800"
            >
              <RefreshCw className="w-3.5 h-3.5" />
              <span>Refresh</span>
            </button>
          }
        />

        {error && <AlertBanner tone="error" message={error} />}

        <div className="grid grid-cols-1 sm:grid-cols-3 gap-4">
          <MetricCard
            label="Verified Paid"
            value={formatInr(totalVerifiedPaise)}
            subtext={`${clientData?.receipts.length || 0} verified receipts`}
            icon={ShieldCheck}
            tone="success"
          />
          <MetricCard
            label="Outstanding Balance"
            value={formatInr(totalOutstandingPaise)}
            subtext={`${clientData?.projects.length || 0} linked projects`}
            icon={Clock}
            tone={totalOutstandingPaise > 0 ? 'warning' : 'default'}
          />
          <MetricCard
            label="Payment Attempts"
            value={clientData?.attempts.length || 0}
            subtext={`${clientData?.paymentRequests.length || 0} active requests`}
            icon={FileText}
          />
        </div>

        <div className="border border-slate-200 dark:border-slate-800 bg-white dark:bg-[#0D1424] rounded-xl overflow-hidden">
          <div className="px-5 py-3.5 border-b border-slate-200 dark:border-slate-800 flex items-center justify-between">
            <h2 className="text-sm font-semibold">Recent Payment Attempts</h2>
            <span className="text-xs font-mono text-slate-500">
              {clientData?.customer?.email || profile?.email}
            </span>
          </div>
          {!clientData?.attempts.length ? (
            <EmptyState
              icon={FileText}
              title="No payment attempts yet"
              description="Live payment attempts for your account will appear here once initiated."
            />
          ) : (
            <div className="overflow-x-auto">
              <table className="w-full text-xs">
                <thead className="bg-slate-50 dark:bg-slate-900/60 border-b border-slate-200 dark:border-slate-800 text-slate-500">
                  <tr>
                    <th className="py-2.5 px-4 text-left font-medium">Payment Ref</th>
                    <th className="py-2.5 px-4 text-left font-medium">Receiving UPI</th>
                    <th className="py-2.5 px-4 text-right font-medium">Amount</th>
                    <th className="py-2.5 px-4 text-left font-medium">Status</th>
                    <th className="py-2.5 px-4 text-right font-medium">Date</th>
                  </tr>
                </thead>
                <tbody className="divide-y divide-slate-200 dark:divide-slate-800">
                  {clientData.attempts.map((a) => (
                    <tr key={a.id}>
                      <td className="py-3 px-4 font-mono font-semibold text-indigo-600 dark:text-indigo-400">
                        {a.paymentRef}
                      </td>
                      <td className="py-3 px-4 font-mono text-slate-600 dark:text-slate-300">
                        {a.receivingUpiId}
                      </td>
                      <td className="py-3 px-4 text-right font-mono tabular-nums font-semibold">
                        {formatInr(a.verifiedAmountPaise ?? a.expectedAmountPaise)}
                      </td>
                      <td className="py-3 px-4">
                        <StatusBadge status={a.status} />
                      </td>
                      <td className="py-3 px-4 text-right font-mono text-slate-500">
                        {formatShortDate(a.createdAt)}
                      </td>
                    </tr>
                  ))}
                </tbody>
              </table>
            </div>
          )}
        </div>
      </div>
    );
  }

  // Scoped Employee View (real /employee/projects data only)
  if (!isAdminStaff) {
    return (
      <div className="space-y-6">
        <PageHeader
          title="Merchant Console — Project Payment Summary"
          description="Live project advance and milestone payment status synced from the ForgeX 4XPay backend."
          actions={
            <button
              type="button"
              onClick={() => void load()}
              className="inline-flex items-center gap-1.5 px-3 py-2 text-xs font-medium rounded-lg border border-slate-200 dark:border-slate-700 bg-white dark:bg-slate-900 hover:bg-slate-50 dark:hover:bg-slate-800"
            >
              <RefreshCw className="w-3.5 h-3.5" />
              <span>Refresh</span>
            </button>
          }
        />
        {error && <AlertBanner tone="error" message={error} />}
        {employeeProjects.length === 0 ? (
          <EmptyState
            icon={FileText}
            title="No assigned projects yet"
            description="Assigned projects and verified milestone statuses appear here automatically."
          />
        ) : (
          <div className="grid grid-cols-1 md:grid-cols-2 gap-4">
            {employeeProjects.map((proj) => (
              <div
                key={proj.projectRef}
                className="border border-slate-200 dark:border-slate-800 bg-white dark:bg-[#0D1424] rounded-xl p-5 space-y-3"
              >
                <div className="flex items-start justify-between gap-3">
                  <div>
                    <div className="text-xs font-mono text-indigo-600 dark:text-indigo-400">
                      {proj.projectRef}
                    </div>
                    <h3 className="text-sm font-semibold text-slate-900 dark:text-slate-100 mt-0.5">
                      {proj.name}
                    </h3>
                  </div>
                  <StatusBadge status={proj.status} />
                </div>
                <div className="text-xs text-slate-500">
                  Progress: <span className="font-mono font-semibold">{proj.progressPercent}%</span> ·{' '}
                  {proj.advanceVerified ? 'Advance Verified' : 'Advance Pending'}
                </div>
              </div>
            ))}
          </div>
        )}
      </div>
    );
  }

  // Admin / Finance / HQ Live Merchant Console
  const metrics = overview?.metrics;
  const activeAccount = overview?.activeReceivingAccount || activeReceivingSummary;

  return (
    <div className="space-y-6">
      <PageHeader
        kicker={businessProfile?.legalName || profile?.displayName || 'ForgeX 4XPay'}
        title="Merchant Console"
        description="Real-time ledger collections, UPI receiving account, payment requests, and verified receipts from your ForgeX 4XPay backend."
        actions={
          <button
            type="button"
            onClick={() => void load()}
            className="inline-flex items-center gap-1.5 px-3 py-2 text-xs font-medium rounded-lg border border-slate-200 dark:border-slate-700 bg-white dark:bg-slate-900 hover:bg-slate-50 dark:hover:bg-slate-800 transition-colors"
          >
            <RefreshCw className="w-3.5 h-3.5" />
            <span>Refresh Data</span>
          </button>
        }
      />

      {error && <AlertBanner tone="error" message={error} />}

      <SegmentedTabs
        value={tab}
        onChange={(v) => setTab(v as ConsoleTab)}
        options={[
          { id: 'overview', label: 'Overview' },
          { id: 'transactions', label: 'Transactions', count: transactions.length },
          { id: 'requests', label: 'Payment Requests', count: requests.length },
          { id: 'receipts', label: 'Receipts', count: receipts.length },
          { id: 'account', label: 'Account & API' },
        ]}
      />

      {tab === 'overview' && (
        <div className="space-y-6">
          <div className="grid grid-cols-1 sm:grid-cols-2 xl:grid-cols-4 gap-4">
            <MetricCard
              label="Verified Collections"
              value={formatInr(metrics?.totalVerifiedCollectionsPaise ?? 0)}
              subtext={`Of ${formatInr(metrics?.totalExpectedPaise ?? 0)} total expected`}
              icon={ShieldCheck}
              tone="success"
            />
            <MetricCard
              label="Awaiting Verification"
              value={formatInr(metrics?.totalReportedUnverifiedPaise ?? 0)}
              subtext={`${metrics?.paymentsAwaitingVerificationCount ?? 0} reported payment(s)`}
              icon={Clock}
              tone={(metrics?.paymentsAwaitingVerificationCount ?? 0) > 0 ? 'warning' : 'default'}
            />
            <MetricCard
              label="Outstanding Balance"
              value={formatInr(metrics?.outstandingBalancePaise ?? 0)}
              subtext={`${metrics?.outstandingInvoicesCount ?? 0} open invoice(s)`}
              icon={FileText}
            />
            <MetricCard
              label="Connected Applications"
              value={metrics?.connectedApplicationsCount ?? 0}
              subtext={`${metrics?.apiTotalRequests ?? 0} API requests logged`}
              icon={KeyRound}
              tone="indigo"
            />
          </div>

          <div className="border border-slate-200 dark:border-slate-800 bg-white dark:bg-[#0D1424] rounded-xl p-5 flex flex-col sm:flex-row sm:items-center justify-between gap-4">
            <div className="flex items-start gap-3">
              <div className="w-9 h-9 rounded-lg bg-slate-100 dark:bg-slate-800 text-slate-700 dark:text-slate-200 flex items-center justify-center shrink-0">
                <Landmark className="w-4 h-4" />
              </div>
              <div>
                <div className="text-xs font-medium text-slate-500 dark:text-slate-400">
                  Active UPI Receiving Account
                </div>
                {activeAccount ? (
                  <div className="mt-1 flex flex-wrap items-center gap-x-3 gap-y-1 text-sm font-semibold text-slate-900 dark:text-slate-100">
                    <span className="font-mono">{activeAccount.upiId}</span>
                    <span className="text-xs font-normal text-slate-500">
                      {activeAccount.accountCode}
                      {'bankName' in activeAccount && activeAccount.bankName
                        ? ` · ${activeAccount.bankName}`
                        : ''}
                      {'accountNumberMasked' in activeAccount && activeAccount.accountNumberMasked
                        ? ` (${activeAccount.accountNumberMasked})`
                        : ''}
                    </span>
                  </div>
                ) : (
                  <div className="mt-1 text-sm text-slate-600 dark:text-slate-300">
                    No active receiving UPI account configured yet.
                  </div>
                )}
              </div>
            </div>
            {activeAccount && <CopyButton value={activeAccount.upiId} label="Copy UPI ID" />}
          </div>

          <VerifiedCollectionsChart transactions={transactions} />

          <div className="border border-slate-200 dark:border-slate-800 bg-white dark:bg-[#0D1424] rounded-xl overflow-hidden">
            <div className="px-5 py-3.5 border-b border-slate-200 dark:border-slate-800 flex items-center justify-between">
              <h2 className="text-sm font-semibold">Recent Live Transactions</h2>
              <button
                type="button"
                onClick={() => setTab('transactions')}
                className="inline-flex items-center gap-1 text-xs font-medium text-indigo-600 dark:text-indigo-400 hover:underline"
              >
                <span>View all</span>
                <ArrowUpRight className="w-3.5 h-3.5" />
              </button>
            </div>
            {transactions.length === 0 ? (
              <EmptyState
                icon={FileText}
                title="No transactions recorded yet"
                description="Transactions appear here once a payment attempt is initiated for an invoice or payment request."
              />
            ) : (
              <div className="overflow-x-auto">
                <table className="w-full text-xs">
                  <thead className="bg-slate-50 dark:bg-slate-900/60 border-b border-slate-200 dark:border-slate-800 text-slate-500">
                    <tr>
                      <th className="py-2.5 px-4 text-left font-medium">Payment Ref</th>
                      <th className="py-2.5 px-4 text-left font-medium">Customer</th>
                      <th className="py-2.5 px-4 text-left font-medium">Invoice / Project</th>
                      <th className="py-2.5 px-4 text-right font-medium">Amount</th>
                      <th className="py-2.5 px-4 text-left font-medium">Status</th>
                      <th className="py-2.5 px-4 text-right font-medium">Created</th>
                    </tr>
                  </thead>
                  <tbody className="divide-y divide-slate-200 dark:divide-slate-800">
                    {transactions.slice(0, 6).map((tx) => (
                      <tr
                        key={tx.id}
                        onClick={() => setSelectedTx(tx)}
                        className="hover:bg-slate-50 dark:hover:bg-slate-900/40 cursor-pointer transition-colors"
                      >
                        <td className="py-3 px-4 font-mono font-semibold text-indigo-600 dark:text-indigo-400">
                          {tx.paymentRef}
                        </td>
                        <td className="py-3 px-4 font-medium text-slate-900 dark:text-slate-100">
                          {tx.customerName}
                        </td>
                        <td className="py-3 px-4 text-slate-600 dark:text-slate-400">
                          <span className="font-mono">{tx.invoiceRef}</span> · {tx.projectName}
                        </td>
                        <td className="py-3 px-4 text-right font-mono tabular-nums font-semibold">
                          {formatInr(tx.verifiedAmountPaise ?? tx.expectedAmountPaise)}
                        </td>
                        <td className="py-3 px-4">
                          <StatusBadge status={tx.status} />
                        </td>
                        <td className="py-3 px-4 text-right font-mono text-slate-500">
                          {formatShortDate(tx.createdAt)}
                        </td>
                      </tr>
                    ))}
                  </tbody>
                </table>
              </div>
            )}
          </div>
        </div>
      )}

      {tab === 'transactions' && (
        <div className="space-y-4">
          <div className="flex flex-col lg:flex-row lg:items-center justify-between gap-3">
            <SegmentedTabs
              value={txStatusFilter}
              onChange={setTxStatusFilter}
              options={[
                { id: 'ALL', label: 'All', count: transactions.length },
                { id: 'VERIFIED', label: 'Verified' },
                { id: 'PAYMENT_REPORTED', label: 'Reported' },
                { id: 'VERIFICATION_PENDING', label: 'Pending Check' },
                { id: 'AWAITING_PAYMENT', label: 'Awaiting Payment' },
              ]}
            />
            <div className="flex flex-wrap items-center gap-2">
              <SearchInput
                value={query}
                onChange={setQuery}
                placeholder="Search payment ref, customer, UTR..."
              />
              <button
                type="button"
                disabled={filteredTransactions.length === 0}
                onClick={exportRealTransactionsCsv}
                className="inline-flex items-center gap-1.5 px-3 py-2 text-xs font-medium rounded-lg border border-slate-200 dark:border-slate-700 bg-white dark:bg-slate-900 hover:bg-slate-50 dark:hover:bg-slate-800 disabled:opacity-50"
              >
                <Download className="w-3.5 h-3.5" />
                <span>Export CSV</span>
              </button>
            </div>
          </div>

          {filteredTransactions.length === 0 ? (
            <EmptyState
              icon={FileText}
              title={
                transactions.length === 0
                  ? 'No transactions recorded yet'
                  : 'No matching transactions'
              }
              description="Only real backend payment attempts are listed here."
            />
          ) : (
            <div className="border border-slate-200 dark:border-slate-800 bg-white dark:bg-[#0D1424] rounded-xl overflow-hidden">
              <div className="overflow-x-auto">
                <table className="w-full text-xs">
                  <thead className="bg-slate-50 dark:bg-slate-900/60 border-b border-slate-200 dark:border-slate-800 text-slate-500">
                    <tr>
                      <th className="py-2.5 px-4 text-left font-medium">Payment Ref</th>
                      <th className="py-2.5 px-4 text-left font-medium">Customer</th>
                      <th className="py-2.5 px-4 text-left font-medium">Receiving UPI</th>
                      <th className="py-2.5 px-4 text-left font-medium">UTR Reference</th>
                      <th className="py-2.5 px-4 text-right font-medium">Amount</th>
                      <th className="py-2.5 px-4 text-left font-medium">Status</th>
                      <th className="py-2.5 px-4 text-right font-medium">Created</th>
                    </tr>
                  </thead>
                  <tbody className="divide-y divide-slate-200 dark:divide-slate-800">
                    {filteredTransactions.map((tx) => (
                      <tr
                        key={tx.id}
                        onClick={() => setSelectedTx(tx)}
                        className="hover:bg-slate-50 dark:hover:bg-slate-900/40 cursor-pointer transition-colors"
                      >
                        <td className="py-3 px-4 font-mono font-semibold text-indigo-600 dark:text-indigo-400">
                          {tx.paymentRef}
                        </td>
                        <td className="py-3 px-4">
                          <div className="font-medium text-slate-900 dark:text-slate-100">
                            {tx.customerName}
                          </div>
                          <div className="text-[11px] font-mono text-slate-500">
                            {tx.invoiceRef}
                          </div>
                        </td>
                        <td className="py-3 px-4 font-mono text-slate-600 dark:text-slate-300">
                          {tx.receivingUpiSnapshot || '—'}
                        </td>
                        <td className="py-3 px-4 font-mono text-slate-600 dark:text-slate-300">
                          {tx.verifiedUtr || tx.customerReportedUtr || '—'}
                        </td>
                        <td className="py-3 px-4 text-right font-mono tabular-nums font-semibold">
                          {formatInr(tx.verifiedAmountPaise ?? tx.expectedAmountPaise)}
                        </td>
                        <td className="py-3 px-4">
                          <StatusBadge status={tx.status} />
                        </td>
                        <td className="py-3 px-4 text-right font-mono text-slate-500">
                          {formatShortDate(tx.createdAt)}
                        </td>
                      </tr>
                    ))}
                  </tbody>
                </table>
              </div>
            </div>
          )}
        </div>
      )}

      {tab === 'requests' && (
        <div className="border border-slate-200 dark:border-slate-800 bg-white dark:bg-[#0D1424] rounded-xl overflow-hidden">
          {requests.length === 0 ? (
            <EmptyState
              icon={FileText}
              title="No payment requests yet"
              description="Payment requests created for projects or invoices will appear here."
            />
          ) : (
            <div className="overflow-x-auto">
              <table className="w-full text-xs">
                <thead className="bg-slate-50 dark:bg-slate-900/60 border-b border-slate-200 dark:border-slate-800 text-slate-500">
                  <tr>
                    <th className="py-2.5 px-4 text-left font-medium">Request Ref</th>
                    <th className="py-2.5 px-4 text-left font-medium">Title / Project</th>
                    <th className="py-2.5 px-4 text-left font-medium">Customer</th>
                    <th className="py-2.5 px-4 text-right font-medium">Amount Due</th>
                    <th className="py-2.5 px-4 text-right font-medium">Remaining</th>
                    <th className="py-2.5 px-4 text-left font-medium">Status</th>
                  </tr>
                </thead>
                <tbody className="divide-y divide-slate-200 dark:divide-slate-800">
                  {requests.map((r) => (
                    <tr key={r.id}>
                      <td className="py-3 px-4 font-mono font-semibold text-indigo-600 dark:text-indigo-400">
                        {r.requestRef}
                      </td>
                      <td className="py-3 px-4">
                        <div className="font-medium text-slate-900 dark:text-slate-100">
                          {r.title}
                        </div>
                        <div className="text-[11px] text-slate-500">
                          {r.projectName} · {r.category}
                        </div>
                      </td>
                      <td className="py-3 px-4 text-slate-600 dark:text-slate-300">
                        {r.customerName}
                      </td>
                      <td className="py-3 px-4 text-right font-mono tabular-nums">
                        {formatInr(r.amountDuePaise)}
                      </td>
                      <td className="py-3 px-4 text-right font-mono tabular-nums font-semibold">
                        {formatInr(r.remainingDuePaise)}
                      </td>
                      <td className="py-3 px-4">
                        <StatusBadge status={r.status} />
                      </td>
                    </tr>
                  ))}
                </tbody>
              </table>
            </div>
          )}
        </div>
      )}

      {tab === 'receipts' && (
        <div className="border border-slate-200 dark:border-slate-800 bg-white dark:bg-[#0D1424] rounded-xl overflow-hidden">
          {receipts.length === 0 ? (
            <EmptyState
              icon={ReceiptIcon}
              title="No verified receipts issued yet"
              description="Receipts are issued strictly after bank-credit verification in Finance HQ."
            />
          ) : (
            <div className="overflow-x-auto">
              <table className="w-full text-xs">
                <thead className="bg-slate-50 dark:bg-slate-900/60 border-b border-slate-200 dark:border-slate-800 text-slate-500">
                  <tr>
                    <th className="py-2.5 px-4 text-left font-medium">Receipt No</th>
                    <th className="py-2.5 px-4 text-left font-medium">Customer</th>
                    <th className="py-2.5 px-4 text-left font-medium">Verified UTR</th>
                    <th className="py-2.5 px-4 text-right font-medium">Paid Amount</th>
                    <th className="py-2.5 px-4 text-right font-medium">Issued</th>
                    <th className="py-2.5 px-4 text-right font-medium">PDF</th>
                  </tr>
                </thead>
                <tbody className="divide-y divide-slate-200 dark:divide-slate-800">
                  {receipts.map((rc) => (
                    <tr key={rc.id}>
                      <td className="py-3 px-4 font-mono font-semibold text-emerald-700 dark:text-emerald-400">
                        {rc.receiptNumber}
                      </td>
                      <td className="py-3 px-4">{rc.customerName}</td>
                      <td className="py-3 px-4 font-mono">{rc.verifiedUtr}</td>
                      <td className="py-3 px-4 text-right font-mono tabular-nums font-semibold">
                        {formatInr(rc.paidAmountPaise)}
                      </td>
                      <td className="py-3 px-4 text-right font-mono text-slate-500">
                        {formatShortDate(rc.issuedAt)}
                      </td>
                      <td className="py-3 px-4 text-right">
                        <a
                          href={rc.pdfDownloadUrl}
                          download
                          className="inline-flex items-center gap-1 px-2.5 py-1 rounded-lg bg-indigo-600 text-white hover:bg-indigo-700 font-semibold"
                        >
                          <Download className="w-3 h-3" />
                          <span>PDF</span>
                        </a>
                      </td>
                    </tr>
                  ))}
                </tbody>
              </table>
            </div>
          )}
        </div>
      )}

      {tab === 'account' && (
        <div className="grid grid-cols-1 lg:grid-cols-2 gap-5">
          <div className="border border-slate-200 dark:border-slate-800 bg-white dark:bg-[#0D1424] rounded-xl p-5 space-y-3">
            <div className="flex items-center gap-2 text-sm font-semibold text-slate-900 dark:text-slate-100">
              <Building2 className="w-4 h-4 text-indigo-600 dark:text-indigo-400" />
              <span>Workspace Business Profile</span>
            </div>
            <div className="text-xs space-y-2.5 pt-1">
              <div className="flex justify-between gap-4 py-1.5 border-b border-slate-100 dark:border-slate-800">
                <span className="text-slate-500">Signed-In Operator</span>
                <span className="font-medium text-right">
                  {profile?.displayName} ({profile?.email})
                </span>
              </div>
              <div className="flex justify-between gap-4 py-1.5 border-b border-slate-100 dark:border-slate-800">
                <span className="text-slate-500">Assigned Roles</span>
                <span className="font-mono text-right">{profile?.roles.join(', ')}</span>
              </div>
              {isSuperAdmin && (
                <>
                  <div className="flex justify-between gap-4 py-1.5 border-b border-slate-100 dark:border-slate-800">
                    <span className="text-slate-500">Legal Entity</span>
                    <span className="font-medium text-right">
                      {businessProfile?.legalName || 'Not configured'}
                    </span>
                  </div>
                  <div className="flex justify-between gap-4 py-1.5 border-b border-slate-100 dark:border-slate-800">
                    <span className="text-slate-500">Billing Contact Email</span>
                    <span className="font-mono text-right">
                      {businessProfile?.email || 'Not configured'}
                    </span>
                  </div>
                  <div className="flex justify-between gap-4 py-1.5 border-b border-slate-100 dark:border-slate-800">
                    <span className="text-slate-500">Tax Regime / GSTIN</span>
                    <span className="font-mono text-right">
                      {[businessProfile?.taxRegime, businessProfile?.gstin]
                        .filter(Boolean)
                        .join(' · ') || 'Not configured'}
                    </span>
                  </div>
                  <div className="flex justify-between gap-4 py-1.5">
                    <span className="text-slate-500">Registered Address</span>
                    <span className="text-right max-w-xs">
                      {businessProfile?.address || 'Not configured'}
                    </span>
                  </div>
                </>
              )}
            </div>
          </div>

          <div className="border border-slate-200 dark:border-slate-800 bg-white dark:bg-[#0D1424] rounded-xl p-5 space-y-3">
            <div className="flex items-center gap-2 text-sm font-semibold text-slate-900 dark:text-slate-100">
              <KeyRound className="w-4 h-4 text-indigo-600 dark:text-indigo-400" />
              <span>Connected Ecosystem Applications</span>
            </div>
            {!isSuperAdmin ? (
              <p className="text-xs text-slate-500 dark:text-slate-400">
                API key prefixes and connected application credentials are restricted to Super Admin users.
              </p>
            ) : connectedApps.length === 0 ? (
              <p className="text-xs text-slate-500 dark:text-slate-400">
                No connected ecosystem applications registered yet. Register applications in Connected Apps &amp; API Keys.
              </p>
            ) : (
              <div className="space-y-2.5">
                {connectedApps.map((app) => (
                  <div
                    key={app.id}
                    className="p-3 rounded-lg border border-slate-200 dark:border-slate-800 flex items-center justify-between gap-3 text-xs"
                  >
                    <div>
                      <div className="font-semibold text-slate-900 dark:text-slate-100">
                        {app.name}{' '}
                        <span className="font-mono text-[11px] text-slate-500">
                          ({app.appCode})
                        </span>
                      </div>
                      <div className="text-[11px] text-slate-500 mt-0.5">
                        {app.activeCredentialCount} active key(s) · {app.totalRequests} requests
                      </div>
                    </div>
                    <StatusBadge status={app.isActive ? 'ACTIVE' : 'INACTIVE'} />
                  </div>
                ))}
              </div>
            )}
          </div>
        </div>
      )}

      <DetailDrawer
        open={Boolean(selectedTx)}
        onClose={() => setSelectedTx(null)}
        title={selectedTx?.paymentRef || 'Transaction Details'}
        subtitle={
          selectedTx ? `${selectedTx.customerName} · ${selectedTx.projectName}` : undefined
        }
        headerBadge={selectedTx ? <StatusBadge status={selectedTx.status} /> : undefined}
        footer={
          selectedTx && (
            <CopyButton
              value={selectedTx.verifiedUtr || selectedTx.paymentRef}
              label={selectedTx.verifiedUtr ? 'Copy UTR' : 'Copy Payment Ref'}
            />
          )
        }
      >
        {selectedTx && (
          <div className="space-y-4 text-xs">
            <div className="p-4 rounded-xl border border-slate-200 dark:border-slate-800 space-y-2">
              <div className="flex justify-between">
                <span className="text-slate-500">Invoice Ref</span>
                <span className="font-mono font-semibold">{selectedTx.invoiceRef}</span>
              </div>
              <div className="flex justify-between">
                <span className="text-slate-500">Request Ref</span>
                <span className="font-mono">{selectedTx.requestRef}</span>
              </div>
              <div className="flex justify-between">
                <span className="text-slate-500">Expected Amount</span>
                <span className="font-mono font-semibold">
                  {formatInr(selectedTx.expectedAmountPaise)}
                </span>
              </div>
              <div className="flex justify-between">
                <span className="text-slate-500">Verified Amount</span>
                <span className="font-mono font-semibold text-emerald-700 dark:text-emerald-400">
                  {selectedTx.verifiedAmountPaise !== null
                    ? formatInr(selectedTx.verifiedAmountPaise)
                    : 'Not yet verified'}
                </span>
              </div>
              <div className="flex justify-between">
                <span className="text-slate-500">Verified UTR</span>
                <span className="font-mono">{selectedTx.verifiedUtr || '—'}</span>
              </div>
              <div className="flex justify-between">
                <span className="text-slate-500">Customer Reported UTR</span>
                <span className="font-mono">{selectedTx.customerReportedUtr || '—'}</span>
              </div>
              <div className="flex justify-between">
                <span className="text-slate-500">Created UTC</span>
                <span className="font-mono">{formatUtcDateTime(selectedTx.createdAt)}</span>
              </div>
            </div>
          </div>
        )}
      </DetailDrawer>
    </div>
  );
}
