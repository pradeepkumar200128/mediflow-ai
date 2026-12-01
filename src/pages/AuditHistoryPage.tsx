import React, { useCallback, useEffect, useMemo, useState } from 'react';
import {
  Activity,
  AlertTriangle,
  Eye,
  History,
  KeyRound,
  Lock,
  RefreshCw,
  Search,
  ShieldAlert,
  ShieldCheck,
  UserCheck,
} from 'lucide-react';
import {
  Bar,
  BarChart,
  CartesianGrid,
  Legend,
  ResponsiveContainer,
  Tooltip,
  XAxis,
  YAxis,
} from 'recharts';
import { useApp } from '@/context/AppContext';
import { EmptyState, PageHeader } from '@/components/ui/PageHeader';
import { Badge } from '@/components/ui/Badge';
import { Modal } from '@/components/ui/Modal';
import { mediflowApi } from '@/services/api';
import { AuditLogEntry } from '@/types/mediflow';

type SecuritySubTab = 'ledger' | 'logins' | 'unauthorized' | 'roles' | 'sensitive';

interface RawAuditRow {
  id: string;
  actor_id?: string;
  actor_name?: string;
  actor_type?: string;
  category?: string;
  action?: string;
  resource_type?: string;
  resource_id?: string;
  action_details?: Record<string, unknown> | string;
  status?: string;
  latency_ms?: number | null;
  created_at?: string;
}

interface SecuritySummaryResponse {
  counts: {
    total_audited: number;
    recent_logins: number;
    failed_logins: number;
    unauthorized_attempts: number;
    role_changes: number;
    sensitive_record_events: number;
    admin_actions: number;
  };
  recent_logins: RawAuditRow[];
  failed_logins: RawAuditRow[];
  unauthorized_attempts: RawAuditRow[];
  role_changes: RawAuditRow[];
  sensitive_record_events: RawAuditRow[];
  admin_actions: RawAuditRow[];
  trends: { date: string; total: number; warnings: number; unauthorized: number }[];
}

function mapRawToEntry(raw: RawAuditRow): AuditLogEntry & { actorRole?: string; eventType?: string } {
  let detailsObj: Record<string, unknown> = {};
  if (typeof raw.action_details === 'string') {
    try {
      detailsObj = JSON.parse(raw.action_details) as Record<string, unknown>;
    } catch {
      detailsObj = { raw: raw.action_details };
    }
  } else if (raw.action_details && typeof raw.action_details === 'object') {
    detailsObj = raw.action_details;
  }

  const validCategories: AuditLogEntry['category'][] = [
    'Call Record',
    'AI Action',
    'Tool Execution',
    'Appointment Change',
    'Staff Handoff',
    'System',
  ];
  const category = validCategories.includes(raw.category as AuditLogEntry['category'])
    ? (raw.category as AuditLogEntry['category'])
    : 'System';

  const validStatuses: AuditLogEntry['status'][] = ['Success', 'Escalated', 'Warning'];
  const status = validStatuses.includes(raw.status as AuditLogEntry['status'])
    ? (raw.status as AuditLogEntry['status'])
    : raw.status === 'Failed'
    ? 'Warning'
    : 'Success';

  const actorTypes: AuditLogEntry['actorType'][] = ['AI Receptionist', 'Staff', 'Safety Engine', 'System'];
  const actorType = actorTypes.includes(raw.actor_type as AuditLogEntry['actorType'])
    ? (raw.actor_type as AuditLogEntry['actorType'])
    : 'System';

  const ts = raw.created_at
    ? new Date(raw.created_at).toLocaleString(undefined, {
        month: 'short',
        day: '2-digit',
        hour: '2-digit',
        minute: '2-digit',
        second: '2-digit',
      })
    : 'N/A';

  return {
    id: String(raw.id || ''),
    timestamp: ts,
    category,
    actor: String(raw.actor_name || raw.actor_id || 'System'),
    actorType,
    action: String(raw.action || ''),
    target: `${String(raw.resource_type || 'system')}${raw.resource_id ? ` · ${raw.resource_id}` : ''}`,
    details: Object.keys(detailsObj).length > 0 ? JSON.stringify(detailsObj, null, 2) : 'No additional payload metadata.',
    status,
    latencyMs: typeof raw.latency_ms === 'number' ? raw.latency_ms : undefined,
    actorRole: typeof detailsObj.actor_role === 'string' ? detailsObj.actor_role : undefined,
    eventType: typeof detailsObj.event_type === 'string' ? detailsObj.event_type : undefined,
  };
}

export const AuditHistoryPage: React.FC = () => {
  const { auditLogs, staffRole, backendMode, addToast } = useApp();
  const canViewSecurity = staffRole === 'admin' || staffRole === 'supervisor';

  const [subTab, setSubTab] = useState<SecuritySubTab>('ledger');
  const [search, setSearch] = useState('');
  const [userFilter, setUserFilter] = useState('');
  const [roleFilter, setRoleFilter] = useState('');
  const [eventTypeFilter, setEventTypeFilter] = useState('');
  const [startDate, setStartDate] = useState('');
  const [endDate, setEndDate] = useState('');
  const [categoryFilter, setCategoryFilter] = useState<'All' | AuditLogEntry['category']>('All');
  const [statusFilter, setStatusFilter] = useState<'All' | AuditLogEntry['status']>('All');
  const [selectedLog, setSelectedLog] = useState<
    (AuditLogEntry & { actorRole?: string; eventType?: string }) | null
  >(null);

  const [loading, setLoading] = useState(false);
  const [apiError, setApiError] = useState<string | null>(null);
  const [summary, setSummary] = useState<SecuritySummaryResponse | null>(null);
  const [serverLogs, setServerLogs] = useState<
    (AuditLogEntry & { actorRole?: string; eventType?: string })[]
  >([]);

  const loadSecurityTelemetry = useCallback(async () => {
    if (!canViewSecurity || backendMode === 'demo') return;
    setLoading(true);
    setApiError(null);
    try {
      const [sumRes, listRes] = await Promise.all([
        mediflowApi.security.summary(200),
        mediflowApi.audit.list({
          category: categoryFilter !== 'All' ? categoryFilter : undefined,
          status: statusFilter !== 'All' ? statusFilter : undefined,
          search: search.trim() || undefined,
          user: userFilter.trim() || undefined,
          role: roleFilter || undefined,
          event_type: eventTypeFilter || undefined,
          start_date: startDate || undefined,
          end_date: endDate || undefined,
          limit: 150,
        }),
      ]);
      if (sumRes.source === 'fastapi' && sumRes.data && typeof sumRes.data === 'object') {
        const s = sumRes.data as unknown as Partial<SecuritySummaryResponse>;
        if (s.counts) {
          setSummary({
            counts: s.counts,
            recent_logins: Array.isArray(s.recent_logins) ? s.recent_logins : [],
            failed_logins: Array.isArray(s.failed_logins) ? s.failed_logins : [],
            unauthorized_attempts: Array.isArray(s.unauthorized_attempts) ? s.unauthorized_attempts : [],
            role_changes: Array.isArray(s.role_changes) ? s.role_changes : [],
            sensitive_record_events: Array.isArray(s.sensitive_record_events) ? s.sensitive_record_events : [],
            admin_actions: Array.isArray(s.admin_actions) ? s.admin_actions : [],
            trends: Array.isArray(s.trends) ? s.trends : [],
          });
        }
      }
      if (listRes.source === 'fastapi' && Array.isArray(listRes.data)) {
        setServerLogs(listRes.data.map((r) => mapRawToEntry(r as unknown as RawAuditRow)));
      }
    } catch (err) {
      const msg = err instanceof Error ? err.message : 'Unable to load security telemetry.';
      setApiError(msg);
      addToast({ title: 'Security Telemetry Error', description: msg, variant: 'error' });
    } finally {
      setLoading(false);
    }
  }, [
    canViewSecurity,
    backendMode,
    categoryFilter,
    statusFilter,
    search,
    userFilter,
    roleFilter,
    eventTypeFilter,
    startDate,
    endDate,
    addToast,
  ]);

  useEffect(() => {
    void loadSecurityTelemetry();
  }, [loadSecurityTelemetry]);

  const activeLogs = useMemo<(AuditLogEntry & { actorRole?: string; eventType?: string })[]>(() => {
    if (backendMode !== 'demo' && summary) {
      if (subTab === 'logins') {
        return [...(summary.recent_logins || []), ...(summary.failed_logins || [])].map(mapRawToEntry);
      }
      if (subTab === 'unauthorized') {
        return (summary.unauthorized_attempts || []).map(mapRawToEntry);
      }
      if (subTab === 'roles') {
        return [...(summary.role_changes || []), ...(summary.admin_actions || [])].map(mapRawToEntry);
      }
      if (subTab === 'sensitive') {
        return (summary.sensitive_record_events || []).map(mapRawToEntry);
      }
      return serverLogs;
    }

    const q = search.trim().toLowerCase();
    const uq = userFilter.trim().toLowerCase();
    return auditLogs.filter((l) => {
      if (subTab === 'unauthorized' && l.status !== 'Warning') return false;
      if (subTab === 'logins' && !l.action.toLowerCase().includes('sign')) return false;
      if (subTab === 'roles' && !l.action.toLowerCase().includes('role') && l.category !== 'System') return false;
      if (subTab === 'sensitive' && !l.target.toLowerCase().includes('pat') && !l.target.toLowerCase().includes('rep')) {
        return false;
      }
      const matchesCat = categoryFilter === 'All' || l.category === categoryFilter;
      const matchesStatus = statusFilter === 'All' || l.status === statusFilter;
      const matchesUser = !uq || l.actor.toLowerCase().includes(uq);
      const matchesQ =
        !q ||
        l.action.toLowerCase().includes(q) ||
        l.actor.toLowerCase().includes(q) ||
        l.target.toLowerCase().includes(q) ||
        l.details.toLowerCase().includes(q);
      return matchesCat && matchesStatus && matchesUser && matchesQ;
    });
  }, [backendMode, summary, subTab, serverLogs, auditLogs, search, userFilter, categoryFilter, statusFilter]);

  if (!canViewSecurity) {
    return (
      <div className="space-y-6">
        <PageHeader
          title="Security & Audit Monitoring"
          subtitle="Restricted enterprise governance console for hospital compliance, access telemetry, and immutable audit inspection."
          badge="RBAC Protected"
        />
        <div className="surface-card rounded-2xl border border-amber-200 bg-amber-50/70 p-8 text-center dark:border-amber-800/40 dark:bg-amber-950/20">
          <div className="mx-auto flex h-12 w-12 items-center justify-center rounded-full bg-amber-100 text-amber-700 dark:bg-amber-900/40 dark:text-amber-300">
            <Lock className="h-6 w-6" />
          </div>
          <h2 className="mt-4 font-display text-base font-bold text-ink-primary">
            403 — Administrator or Supervisor Authorization Required
          </h2>
          <p className="mx-auto mt-2 max-w-lg text-xs leading-relaxed text-ink-secondary">
            Current role (<span className="font-semibold uppercase text-ink-primary">{staffRole}</span>) does not have
            clearance to inspect system-wide security monitoring, failed authentication logs, or immutable audit ledgers.
            Switch to an authorized Administrator or Supervisor account to continue.
          </p>
        </div>
      </div>
    );
  }

  const counts = summary?.counts || {
    total_audited: activeLogs.length,
    recent_logins: 0,
    failed_logins: 0,
    unauthorized_attempts: activeLogs.filter((l) => l.status === 'Warning').length,
    role_changes: 0,
    sensitive_record_events: 0,
    admin_actions: 0,
  };

  return (
    <div className="space-y-6">
      <PageHeader
        title="Security & Audit Monitoring"
        subtitle="Immutable compliance ledger, authentication telemetry, unauthorized access alerts, and sensitive record access history."
        badge="Zero-Trust Governance"
        actions={
          <button
            type="button"
            onClick={() => void loadSecurityTelemetry()}
            disabled={loading}
            className="inline-flex items-center gap-1.5 rounded-lg border border-line bg-canvas-surface px-3 py-1.5 text-xs font-semibold text-ink-primary hover:bg-canvas-subtle disabled:opacity-60"
          >
            <RefreshCw className={`h-3.5 w-3.5 ${loading ? 'animate-spin' : ''}`} />
            Refresh Telemetry
          </button>
        }
      />

      {apiError && (
        <div className="flex items-center gap-2 rounded-xl border border-red-200 bg-red-50 px-4 py-3 text-xs text-red-700">
          <ShieldAlert className="h-4 w-4 shrink-0" />
          <span>{apiError}</span>
        </div>
      )}

      {/* 6 Security KPI Cards */}
      <div className="grid gap-3 sm:grid-cols-2 lg:grid-cols-3 xl:grid-cols-6">
        <div className="surface-card rounded-xl p-3.5">
          <div className="flex items-center justify-between text-[11px] font-semibold text-ink-secondary">
            <span>Recent Logins</span>
            <UserCheck className="h-3.5 w-3.5 text-[#159D98]" />
          </div>
          <p className="mt-1.5 font-display text-2xl font-bold text-ink-primary">{counts.recent_logins}</p>
          <p className="text-[10px] text-ink-muted">Verified sign-ins</p>
        </div>

        <div className="surface-card rounded-xl p-3.5">
          <div className="flex items-center justify-between text-[11px] font-semibold text-ink-secondary">
            <span>Failed / Rejected Auth</span>
            <KeyRound className="h-3.5 w-3.5 text-amber-600" />
          </div>
          <p className="mt-1.5 font-display text-2xl font-bold text-amber-600">{counts.failed_logins}</p>
          <p className="text-[10px] text-ink-muted">Invalid credentials / JWT</p>
        </div>

        <div className="surface-card rounded-xl p-3.5">
          <div className="flex items-center justify-between text-[11px] font-semibold text-ink-secondary">
            <span>Unauthorized (403)</span>
            <ShieldAlert className="h-3.5 w-3.5 text-red-600" />
          </div>
          <p className="mt-1.5 font-display text-2xl font-bold text-red-600">{counts.unauthorized_attempts}</p>
          <p className="text-[10px] text-ink-muted">RBAC &amp; rate-limit blocks</p>
        </div>

        <div className="surface-card rounded-xl p-3.5">
          <div className="flex items-center justify-between text-[11px] font-semibold text-ink-secondary">
            <span>Role Changes</span>
            <AlertTriangle className="h-3.5 w-3.5 text-[#142C45] dark:text-[#23B8B2]" />
          </div>
          <p className="mt-1.5 font-display text-2xl font-bold text-ink-primary">{counts.role_changes}</p>
          <p className="text-[10px] text-ink-muted">Privilege mutations</p>
        </div>

        <div className="surface-card rounded-xl p-3.5">
          <div className="flex items-center justify-between text-[11px] font-semibold text-ink-secondary">
            <span>Sensitive Record Access</span>
            <Eye className="h-3.5 w-3.5 text-[#159D98]" />
          </div>
          <p className="mt-1.5 font-display text-2xl font-bold text-ink-primary">
            {counts.sensitive_record_events}
          </p>
          <p className="text-[10px] text-ink-muted">PHI, reports &amp; billing</p>
        </div>

        <div className="surface-card rounded-xl p-3.5">
          <div className="flex items-center justify-between text-[11px] font-semibold text-ink-secondary">
            <span>Admin Actions</span>
            <ShieldCheck className="h-3.5 w-3.5 text-[#159D98]" />
          </div>
          <p className="mt-1.5 font-display text-2xl font-bold text-ink-primary">{counts.admin_actions}</p>
          <p className="text-[10px] text-ink-muted">Governance &amp; exports</p>
        </div>
      </div>

      {/* Security Event Trend Chart */}
      {summary && Array.isArray(summary.trends) && summary.trends.length > 0 && (
        <div className="surface-card rounded-xl p-4">
          <div className="mb-3 flex flex-wrap items-center justify-between gap-2">
            <div className="flex items-center gap-2">
              <Activity className="h-4 w-4 text-[#159D98]" />
              <h2 className="font-display text-sm font-bold text-ink-primary">
                Daily Security Event &amp; Violation Trend
              </h2>
            </div>
            <div className="flex items-center gap-2">
              <Badge variant="teal">Append-Only Triggers Active</Badge>
              <Badge variant="navy">PII Scrubbing Enabled</Badge>
            </div>
          </div>
          <div className="h-52 w-full">
            <ResponsiveContainer width="100%" height="100%">
              <BarChart data={summary.trends} margin={{ top: 5, right: 16, left: -16, bottom: 0 }}>
                <CartesianGrid strokeDasharray="3 3" stroke="rgba(148, 163, 184, 0.25)" />
                <XAxis dataKey="date" tick={{ fontSize: 11 }} />
                <YAxis allowDecimals={false} tick={{ fontSize: 11 }} />
                <Tooltip />
                <Legend wrapperStyle={{ fontSize: 11 }} />
                <Bar dataKey="total" name="Total Audited Events" fill="#142C45" radius={[4, 4, 0, 0]} />
                <Bar dataKey="warnings" name="Warnings / Escalations" fill="#D97706" radius={[4, 4, 0, 0]} />
                <Bar dataKey="unauthorized" name="Unauthorized (403)" fill="#DC2626" radius={[4, 4, 0, 0]} />
              </BarChart>
            </ResponsiveContainer>
          </div>
        </div>
      )}

      {/* Security Sub-Tabs */}
      <div className="flex flex-wrap gap-1.5 rounded-xl border border-line bg-canvas-subtle/50 p-1.5">
        {(
          [
            { id: 'ledger', label: `Full Audit Ledger (${counts.total_audited})` },
            { id: 'logins', label: `Logins & Failures (${counts.recent_logins + counts.failed_logins})` },
            { id: 'unauthorized', label: `Unauthorized Attempts (${counts.unauthorized_attempts})` },
            { id: 'roles', label: `Role & Admin Changes (${counts.role_changes + counts.admin_actions})` },
            { id: 'sensitive', label: `Sensitive Record Access (${counts.sensitive_record_events})` },
          ] as { id: SecuritySubTab; label: string }[]
        ).map((tab) => (
          <button
            key={tab.id}
            type="button"
            onClick={() => setSubTab(tab.id)}
            className={`rounded-lg px-3 py-1.5 text-xs font-semibold transition-colors ${
              subTab === tab.id
                ? 'bg-[#142C45] text-white shadow-sm'
                : 'text-ink-secondary hover:bg-canvas-surface hover:text-ink-primary'
            }`}
          >
            {tab.label}
          </button>
        ))}
      </div>

      {/* Multi-Criteria Security Filter Bar */}
      <div className="surface-card space-y-3 rounded-xl p-4">
        <div className="grid gap-2.5 md:grid-cols-3 lg:grid-cols-6">
          <div className="relative md:col-span-2">
            <Search className="pointer-events-none absolute left-3 top-1/2 h-3.5 w-3.5 -translate-y-1/2 text-ink-muted" />
            <input
              type="text"
              value={search}
              onChange={(e) => setSearch(e.target.value)}
              placeholder="Search action, target ID, or details..."
              className="h-9 w-full rounded-lg border border-line bg-canvas pl-8 pr-3 text-xs text-ink-primary focus:border-[#159D98] focus:outline-none"
            />
          </div>

          <input
            type="text"
            value={userFilter}
            onChange={(e) => setUserFilter(e.target.value)}
            placeholder="Filter by user / actor ID"
            className="h-9 rounded-lg border border-line bg-canvas px-3 text-xs text-ink-primary focus:border-[#159D98] focus:outline-none"
          />

          <select
            value={roleFilter}
            onChange={(e) => setRoleFilter(e.target.value)}
            aria-label="Filter by role"
            className="h-9 rounded-lg border border-line bg-canvas px-2.5 text-xs text-ink-primary focus:border-[#159D98] focus:outline-none"
          >
            <option value="">All Roles</option>
            <option value="admin">Admin</option>
            <option value="supervisor">Supervisor</option>
            <option value="doctor">Doctor</option>
            <option value="nurse">Nurse</option>
            <option value="receptionist">Receptionist</option>
            <option value="patient">Patient</option>
          </select>

          <select
            value={eventTypeFilter}
            onChange={(e) => setEventTypeFilter(e.target.value)}
            aria-label="Filter by event type"
            className="h-9 rounded-lg border border-line bg-canvas px-2.5 text-xs text-ink-primary focus:border-[#159D98] focus:outline-none"
          >
            <option value="">All Event Types</option>
            <option value="auth_login_success">Login Success</option>
            <option value="auth_login_failed">Login Failed</option>
            <option value="auth_token_rejected">Invalid / Expired Token</option>
            <option value="unauthorized_access">Unauthorized Access (403)</option>
            <option value="role_change">Role Change</option>
            <option value="patient_access">Patient PHI Access</option>
            <option value="report_upload">Report Upload</option>
            <option value="report_access">Report Access / Download</option>
            <option value="rate_limit_triggered">Rate Limit Triggered (429)</option>
          </select>

          <select
            value={statusFilter}
            onChange={(e) => setStatusFilter(e.target.value as 'All' | AuditLogEntry['status'])}
            aria-label="Filter by outcome"
            className="h-9 rounded-lg border border-line bg-canvas px-2.5 text-xs text-ink-primary focus:border-[#159D98] focus:outline-none"
          >
            <option value="All">All Outcomes</option>
            <option value="Success">Success</option>
            <option value="Escalated">Escalated</option>
            <option value="Warning">Warning / Blocked</option>
          </select>
        </div>

        <div className="flex flex-wrap items-center justify-between gap-2 border-t border-line pt-2.5">
          <div className="flex flex-wrap items-center gap-2 text-xs">
            <label className="text-[11px] font-semibold text-ink-secondary">From</label>
            <input
              type="date"
              value={startDate}
              onChange={(e) => setStartDate(e.target.value)}
              className="h-8 rounded-lg border border-line bg-canvas px-2 text-xs text-ink-primary"
            />
            <label className="text-[11px] font-semibold text-ink-secondary">To</label>
            <input
              type="date"
              value={endDate}
              onChange={(e) => setEndDate(e.target.value)}
              className="h-8 rounded-lg border border-line bg-canvas px-2 text-xs text-ink-primary"
            />
            <select
              value={categoryFilter}
              onChange={(e) => setCategoryFilter(e.target.value as 'All' | AuditLogEntry['category'])}
              aria-label="Filter by category"
              className="h-8 rounded-lg border border-line bg-canvas px-2.5 text-xs text-ink-primary"
            >
              <option value="All">All Categories</option>
              <option value="Call Record">Call Record</option>
              <option value="AI Action">AI Action</option>
              <option value="Tool Execution">Tool Execution</option>
              <option value="Appointment Change">Appointment Change</option>
              <option value="Staff Handoff">Staff Handoff</option>
              <option value="System">System</option>
            </select>
          </div>

          <button
            type="button"
            onClick={() => {
              setSearch('');
              setUserFilter('');
              setRoleFilter('');
              setEventTypeFilter('');
              setStartDate('');
              setEndDate('');
              setCategoryFilter('All');
              setStatusFilter('All');
            }}
            className="rounded-lg border border-line bg-canvas px-3 py-1 text-[11px] font-semibold text-ink-secondary hover:text-ink-primary"
          >
            Clear Filters
          </button>
        </div>
      </div>

      {/* Audit Table */}
      <div className="surface-card overflow-hidden rounded-xl">
        {activeLogs.length === 0 ? (
          <div className="p-6">
            <EmptyState
              icon={History}
              title="No matching audit records"
              description="Clear search, date, role, or event-type filters to view the full immutable audit trail."
            />
          </div>
        ) : (
          <div className="overflow-x-auto">
            <table className="w-full text-left text-xs">
              <thead className="border-b border-line bg-canvas-subtle/60 text-[11px] font-semibold uppercase tracking-wider text-ink-secondary">
                <tr>
                  <th className="px-4 py-3">Timestamp</th>
                  <th className="px-4 py-3">Category</th>
                  <th className="px-4 py-3">Actor &amp; Role</th>
                  <th className="px-4 py-3">Action &amp; Target</th>
                  <th className="px-4 py-3">Outcome</th>
                  <th className="px-4 py-3 text-right">Inspect</th>
                </tr>
              </thead>
              <tbody className="divide-y divide-line">
                {activeLogs.map((log) => (
                  <tr key={`${subTab}-${log.id}`} className="hover:bg-canvas-subtle/30">
                    <td className="px-4 py-3.5 font-mono text-[11px] text-ink-secondary whitespace-nowrap">
                      {log.timestamp}
                    </td>
                    <td className="px-4 py-3.5 whitespace-nowrap">
                      <div className="flex flex-col gap-1">
                        <Badge variant="navy">{log.category}</Badge>
                        {log.eventType && (
                          <span className="font-mono text-[10px] text-ink-muted">{log.eventType}</span>
                        )}
                      </div>
                    </td>
                    <td className="px-4 py-3.5">
                      <p className="font-semibold text-ink-primary">{log.actor}</p>
                      <p className="text-[11px] text-ink-secondary">
                        {log.actorType}
                        {log.actorRole ? ` · ${log.actorRole}` : ''}
                      </p>
                    </td>
                    <td className="px-4 py-3.5">
                      <p className="font-semibold text-ink-primary">{log.action}</p>
                      <p className="text-[11px] text-ink-secondary">{log.target}</p>
                    </td>
                    <td className="px-4 py-3.5 whitespace-nowrap">
                      <Badge
                        variant={
                          log.status === 'Success'
                            ? 'teal'
                            : log.status === 'Escalated'
                            ? 'emergency'
                            : 'amber'
                        }
                        dot
                      >
                        {log.status}
                      </Badge>
                    </td>
                    <td className="px-4 py-3.5 text-right">
                      <button
                        type="button"
                        onClick={() => setSelectedLog(log)}
                        className="rounded-md border border-line bg-canvas-surface px-2.5 py-1 text-[11px] font-semibold text-ink-primary hover:bg-canvas-subtle"
                      >
                        Details
                      </button>
                    </td>
                  </tr>
                ))}
              </tbody>
            </table>
          </div>
        )}
      </div>

      {/* Audit Detail Modal */}
      <Modal
        open={Boolean(selectedLog)}
        onClose={() => setSelectedLog(null)}
        title="Audit Event Inspection"
        subtitle={selectedLog ? `${selectedLog.id.toUpperCase()} · ${selectedLog.timestamp}` : ''}
      >
        {selectedLog && (
          <div className="space-y-3 text-xs">
            <div className="grid grid-cols-2 gap-3 rounded-lg border border-line bg-canvas-subtle/40 p-3">
              <div>
                <p className="text-ink-secondary">Actor</p>
                <p className="font-semibold text-ink-primary">
                  {selectedLog.actor} ({selectedLog.actorType}
                  {selectedLog.actorRole ? ` · ${selectedLog.actorRole}` : ''})
                </p>
              </div>
              <div>
                <p className="text-ink-secondary">Category &amp; Event</p>
                <p className="font-semibold text-ink-primary">
                  {selectedLog.category}
                  {selectedLog.eventType ? ` · ${selectedLog.eventType}` : ''}
                </p>
              </div>
              <div>
                <p className="text-ink-secondary">Target Record</p>
                <p className="font-semibold text-ink-primary">{selectedLog.target}</p>
              </div>
              <div>
                <p className="text-ink-secondary">Execution Latency</p>
                <p className="font-mono font-semibold text-ink-primary">
                  {selectedLog.latencyMs ? `${selectedLog.latencyMs} ms` : 'N/A'}
                </p>
              </div>
            </div>
            <div className="rounded-lg border border-line p-3">
              <p className="font-semibold text-ink-primary">Scrubbed Event Payload Summary</p>
              <pre className="mt-1.5 max-h-60 overflow-auto rounded bg-canvas-subtle/60 p-2.5 font-mono text-[11px] leading-relaxed text-ink-secondary">
                {selectedLog.details}
              </pre>
            </div>
          </div>
        )}
      </Modal>
    </div>
  );
};
