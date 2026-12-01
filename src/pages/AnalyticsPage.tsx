import React, { useCallback, useEffect, useMemo, useState } from 'react';
import { motion } from 'framer-motion';
import {
  Area,
  AreaChart,
  Bar,
  BarChart,
  CartesianGrid,
  Cell,
  Line,
  LineChart,
  ResponsiveContainer,
  Tooltip,
  XAxis,
  YAxis,
} from 'recharts';
import {
  Activity,
  AlertTriangle,
  BarChart3,
  Brain,
  Building2,
  Clock,
  CreditCard,
  Download,
  FileSpreadsheet,
  FileText,
  Lock,
  RefreshCw,
  ShieldAlert,
  Sparkles,
  Stethoscope,
  Users,
} from 'lucide-react';
import { useApp } from '@/context/AppContext';
import { EmptyState, PageHeader } from '@/components/ui/PageHeader';
import { Badge } from '@/components/ui/Badge';
import { mediflowApi } from '@/services/api';
import {
  AiOperationalInsightsResponse,
  AnalyticsDateRange,
  DepartmentAnalyticsResponse,
  DoctorPerformanceRow,
  FinancialAnalyticsResponse,
  HospitalAnalyticsOverview,
  PatientFlowAnalyticsResponse,
  QueueAnalyticsResponse,
} from '@/types/mediflow';

type AnalyticsTab =
  | 'operations'
  | 'doctors'
  | 'departments'
  | 'queues'
  | 'patient_flow'
  | 'financial_ai';

const DATE_PRESETS: Array<{ id: AnalyticsDateRange; label: string }> = [
  { id: 'today', label: 'Today' },
  { id: 'yesterday', label: 'Yesterday' },
  { id: '7d', label: 'Last 7 Days' },
  { id: '30d', label: 'Last 30 Days' },
  { id: 'custom', label: 'Custom Range' },
];

const REPORT_TYPES = [
  { id: 'overview', label: 'Hospital Operations Summary' },
  { id: 'appointments', label: 'Appointments Report (De-identified)' },
  { id: 'departments', label: 'Department Performance Report' },
  { id: 'doctors', label: 'Doctor Performance Report' },
  { id: 'queues', label: 'Queue & Wait-Time Report' },
  { id: 'billing', label: 'Billing Summary (Admin Only)' },
  { id: 'patient_flow', label: '12-Stage Patient Flow Report' },
];

export const AnalyticsPage: React.FC = () => {
  const {
    departments,
    doctors,
    patients,
    appointments,
    journeys,
    staffRole,
    backendMode,
    addToast,
  } = useApp();

  const [activeTab, setActiveTab] = useState<AnalyticsTab>('operations');
  const [dateRange, setDateRange] = useState<AnalyticsDateRange>('7d');
  const [customStart, setCustomStart] = useState(() => {
    const d = new Date(Date.now() - 6 * 86400000);
    return d.toISOString().slice(0, 10);
  });
  const [customEnd, setCustomEnd] = useState(() => new Date().toISOString().slice(0, 10));
  const [departmentId, setDepartmentId] = useState('');
  const [doctorId, setDoctorId] = useState('');
  const [selectedDoctorDetailId, setSelectedDoctorDetailId] = useState('');

  const [reportType, setReportType] = useState('overview');
  const [exporting, setExporting] = useState<'csv' | 'pdf' | null>(null);
  const [loading, setLoading] = useState(true);
  const [refreshingInsights, setRefreshingInsights] = useState(false);

  // Domain analytics responses + role-specific restriction messages
  const [overview, setOverview] = useState<HospitalAnalyticsOverview | null>(null);
  const [doctorRows, setDoctorRows] = useState<DoctorPerformanceRow[]>([]);
  const [doctorsError, setDoctorsError] = useState<string | null>(null);
  const [deptData, setDeptData] = useState<DepartmentAnalyticsResponse | null>(null);
  const [queueData, setQueueData] = useState<QueueAnalyticsResponse | null>(null);
  const [flowData, setFlowData] = useState<PatientFlowAnalyticsResponse | null>(null);
  const [flowError, setFlowError] = useState<string | null>(null);
  const [finData, setFinData] = useState<FinancialAnalyticsResponse | null>(null);
  const [finError, setFinError] = useState<string | null>(null);
  const [aiData, setAiData] = useState<AiOperationalInsightsResponse | null>(null);
  const [aiError, setAiError] = useState<string | null>(null);

  const filterParams = useMemo(
    () => ({
      date_range: dateRange,
      start_date: dateRange === 'custom' ? customStart : undefined,
      end_date: dateRange === 'custom' ? customEnd : undefined,
      department_id: departmentId || undefined,
      doctor_id: doctorId || undefined,
    }),
    [dateRange, customStart, customEnd, departmentId, doctorId]
  );

  const fetchAllAnalytics = useCallback(async () => {
    setLoading(true);
    setDoctorsError(null);
    setFlowError(null);
    setFinError(null);
    setAiError(null);

    const results = await Promise.allSettled([
      mediflowApi.analytics.overview(filterParams),
      mediflowApi.analytics.doctors(filterParams),
      mediflowApi.analytics.departments(filterParams),
      mediflowApi.analytics.queues(filterParams),
      mediflowApi.analytics.patientFlow(filterParams),
      mediflowApi.analytics.financial(filterParams),
      mediflowApi.analytics.aiInsights(filterParams),
    ]);

    const [ovR, docR, depR, qR, flR, fnR, aiR] = results;
    if (ovR.status === 'fulfilled' && ovR.value.data) {
      setOverview(ovR.value.data as unknown as HospitalAnalyticsOverview);
    }
    if (docR.status === 'fulfilled' && docR.value.data) {
      const rows = (docR.value.data.doctors as DoctorPerformanceRow[]) || [];
      setDoctorRows(rows);
      if (rows.length > 0 && (!selectedDoctorDetailId || !rows.some((r) => r.doctor_id === selectedDoctorDetailId))) {
        setSelectedDoctorDetailId(rows[0].doctor_id);
      }
    } else if (docR.status === 'rejected') {
      setDoctorRows([]);
      setDoctorsError(docR.reason instanceof Error ? docR.reason.message : 'Restricted to authorized roles.');
    }

    if (depR.status === 'fulfilled' && depR.value.data) {
      setDeptData(depR.value.data as unknown as DepartmentAnalyticsResponse);
    }
    if (qR.status === 'fulfilled' && qR.value.data) {
      setQueueData(qR.value.data as unknown as QueueAnalyticsResponse);
    }
    if (flR.status === 'fulfilled' && flR.value.data) {
      setFlowData(flR.value.data as unknown as PatientFlowAnalyticsResponse);
    } else if (flR.status === 'rejected') {
      setFlowData(null);
      setFlowError(flR.reason instanceof Error ? flR.reason.message : 'Restricted to authorized clinical/supervisory roles.');
    }

    if (fnR.status === 'fulfilled' && fnR.value.data) {
      setFinData(fnR.value.data as unknown as FinancialAnalyticsResponse);
    } else if (fnR.status === 'rejected') {
      setFinData(null);
      setFinError(fnR.reason instanceof Error ? fnR.reason.message : 'Financial analytics are restricted to Admin role.');
    }

    if (aiR.status === 'fulfilled' && aiR.value.data) {
      setAiData(aiR.value.data as unknown as AiOperationalInsightsResponse);
    } else if (aiR.status === 'rejected') {
      setAiData(null);
      setAiError(aiR.reason instanceof Error ? aiR.reason.message : 'AI Insights restricted to Admin and Supervisor roles.');
    }

    setLoading(false);
  }, [filterParams, selectedDoctorDetailId]);

  useEffect(() => {
    setFinData(null);
    setAiData(null);
    setDoctorRows([]);
    setFlowData(null);
    void fetchAllAnalytics();
  }, [fetchAllAnalytics, patients.length, appointments.length, journeys.length, staffRole, backendMode]);

  const handleRefreshInsights = async () => {
    setRefreshingInsights(true);
    try {
      const res = await mediflowApi.analytics.refreshAiInsights(filterParams);
      if (res.data) {
        setAiData(res.data as unknown as AiOperationalInsightsResponse);
        addToast({
          title: 'Operational Insights Refreshed',
          description: res.data.gemini_used
            ? 'Generated fresh suggestions using aggregated non-PHI metrics via Gemini AI.'
            : 'Updated grounded metric insights.',
          variant: 'success',
        });
      }
    } catch (err) {
      addToast({
        title: 'Insights Restricted or Unavailable',
        description: err instanceof Error ? err.message : 'Unable to refresh insights.',
        variant: 'error',
      });
    } finally {
      setRefreshingInsights(false);
    }
  };

  const handleExport = async (fmt: 'csv' | 'pdf', overrideRange?: AnalyticsDateRange) => {
    setExporting(fmt);
    try {
      const { blob, filename } = await mediflowApi.analytics.exportReport({
        report_type: reportType,
        export_format: fmt,
        date_range: overrideRange || dateRange,
        start_date: (overrideRange || dateRange) === 'custom' ? customStart : undefined,
        end_date: (overrideRange || dateRange) === 'custom' ? customEnd : undefined,
        department_id: departmentId || undefined,
        doctor_id: doctorId || undefined,
      });
      const url = URL.createObjectURL(blob);
      const a = document.createElement('a');
      a.href = url;
      a.setAttribute('download', filename);
      document.body.appendChild(a);
      a.click();
      document.body.removeChild(a);
      URL.revokeObjectURL(url);
      addToast({
        title: `${fmt.toUpperCase()} Report Downloaded`,
        description: filename,
        variant: 'success',
      });
    } catch (err) {
      addToast({
        title: 'Export Blocked or Failed',
        description: err instanceof Error ? err.message : 'Unable to export report.',
        variant: 'error',
      });
    } finally {
      setExporting(null);
    }
  };

  const selectedDoctorDetail =
    doctorRows.find((d) => d.doctor_id === selectedDoctorDetailId) || doctorRows[0] || null;

  const tabs: Array<{ id: AnalyticsTab; label: string; icon: React.ReactNode }> = [
    { id: 'operations', label: 'Operations Overview', icon: <BarChart3 className="h-3.5 w-3.5" /> },
    { id: 'doctors', label: 'Doctor Performance', icon: <Stethoscope className="h-3.5 w-3.5" /> },
    { id: 'departments', label: 'Departments & Peaks', icon: <Building2 className="h-3.5 w-3.5" /> },
    { id: 'queues', label: 'Queue & Wait Times', icon: <Clock className="h-3.5 w-3.5" /> },
    { id: 'patient_flow', label: '12-Stage Funnel', icon: <Activity className="h-3.5 w-3.5" /> },
    { id: 'financial_ai', label: 'Financial & AI Insights', icon: <Brain className="h-3.5 w-3.5" /> },
  ];

  const m = overview?.metrics;

  return (
    <div className="space-y-6">
      <PageHeader
        title="Hospital Operations Dashboard & Analytics"
        subtitle="Real-time hospital telemetry, doctor & department performance, queue waiting times, financial billing, 12-stage journey flow, and grounded Gemini insights."
        badge={`Role: ${staffRole} · ${backendMode === 'fastapi-supabase' ? 'Supabase Live' : 'FastAPI Sync'}`}
        actions={
          <div className="flex flex-wrap items-center gap-2">
            <select
              value={reportType}
              onChange={(e) => setReportType(e.target.value)}
              aria-label="Select operational report type"
              className="h-9 rounded-lg border border-line bg-canvas-surface px-2.5 text-xs font-medium text-ink-primary"
            >
              {REPORT_TYPES.map((rt) => (
                <option key={rt.id} value={rt.id}>
                  {rt.label}
                </option>
              ))}
            </select>
            <button
              type="button"
              disabled={exporting !== null}
              onClick={() => void handleExport('csv')}
              className="inline-flex items-center gap-1.5 rounded-lg border border-line bg-canvas-surface px-3 py-2 text-xs font-semibold text-ink-primary hover:bg-canvas-subtle disabled:opacity-50"
            >
              <FileSpreadsheet className="h-3.5 w-3.5 text-[#159D98]" />
              {exporting === 'csv' ? 'Exporting...' : 'Export CSV'}
            </button>
            <button
              type="button"
              disabled={exporting !== null}
              onClick={() => void handleExport('pdf')}
              className="inline-flex items-center gap-1.5 rounded-lg bg-[#142C45] px-3 py-2 text-xs font-semibold text-white hover:bg-[#203D58] disabled:opacity-50"
            >
              <FileText className="h-3.5 w-3.5" />
              {exporting === 'pdf' ? 'Generating PDF...' : 'Export PDF'}
            </button>
          </div>
        }
      />

      {/* Enterprise Filter Bar & Quick Scheduled Report Presets */}
      <div className="surface-card space-y-3 p-4">
        <div className="flex flex-col gap-3 xl:flex-row xl:items-center xl:justify-between">
          <div className="flex flex-wrap items-center gap-1.5">
            {DATE_PRESETS.map((p) => (
              <button
                key={p.id}
                type="button"
                onClick={() => setDateRange(p.id)}
                className={`rounded-lg px-3 py-1.5 text-xs font-semibold transition-colors ${
                  dateRange === p.id
                    ? 'bg-[#142C45] text-white dark:bg-[#159D98]'
                    : 'border border-line bg-canvas text-ink-secondary hover:text-ink-primary'
                }`}
              >
                {p.label}
              </button>
            ))}
            {dateRange === 'custom' && (
              <div className="flex items-center gap-1.5">
                <input
                  type="date"
                  value={customStart}
                  onChange={(e) => setCustomStart(e.target.value)}
                  className="h-8 rounded-lg border border-line bg-canvas px-2 text-xs text-ink-primary"
                />
                <span className="text-xs text-ink-muted">to</span>
                <input
                  type="date"
                  value={customEnd}
                  onChange={(e) => setCustomEnd(e.target.value)}
                  className="h-8 rounded-lg border border-line bg-canvas px-2 text-xs text-ink-primary"
                />
              </div>
            )}
          </div>

          <div className="flex flex-wrap items-center gap-2">
            <select
              value={departmentId}
              onChange={(e) => setDepartmentId(e.target.value)}
              aria-label="Filter analytics by department"
              className="h-8 rounded-lg border border-line bg-canvas px-2.5 text-xs text-ink-primary"
            >
              <option value="">All Departments</option>
              {departments.map((d) => (
                <option key={d.id} value={d.id}>
                  {d.name}
                </option>
              ))}
            </select>

            <select
              value={doctorId}
              onChange={(e) => setDoctorId(e.target.value)}
              aria-label="Filter analytics by doctor"
              className="h-8 rounded-lg border border-line bg-canvas px-2.5 text-xs text-ink-primary"
            >
              <option value="">All Doctors</option>
              {doctors.map((d) => (
                <option key={d.id} value={d.id}>
                  {d.name}
                </option>
              ))}
            </select>

            <button
              type="button"
              onClick={() => void fetchAllAnalytics()}
              className="inline-flex h-8 items-center gap-1.5 rounded-lg border border-line bg-canvas px-3 text-xs font-semibold text-ink-primary hover:bg-canvas-subtle"
            >
              <RefreshCw className={`h-3.5 w-3.5 ${loading ? 'animate-spin' : ''}`} />
              Refresh
            </button>
          </div>
        </div>

        {/* Quick Daily / Weekly / Monthly Report Shortcuts */}
        <div className="flex flex-wrap items-center justify-between gap-2 border-t border-line pt-2.5 text-[11px] text-ink-secondary">
          <span>
            Active Window:{' '}
            <strong className="text-ink-primary">
              {overview?.scope.start_date || '—'} to {overview?.scope.end_date || '—'}
            </strong>{' '}
            (De-identified operational exports exclude patient PHI)
          </span>
          <div className="flex flex-wrap items-center gap-1.5">
            <span className="font-semibold text-ink-muted">Quick Reports:</span>
            <button
              type="button"
              onClick={() => void handleExport('pdf', 'today')}
              className="inline-flex items-center gap-1 rounded border border-line bg-canvas px-2 py-0.5 font-semibold text-ink-primary hover:bg-canvas-subtle"
            >
              <Download className="h-3 w-3" /> Daily PDF
            </button>
            <button
              type="button"
              onClick={() => void handleExport('csv', '7d')}
              className="inline-flex items-center gap-1 rounded border border-line bg-canvas px-2 py-0.5 font-semibold text-ink-primary hover:bg-canvas-subtle"
            >
              <Download className="h-3 w-3" /> Weekly CSV
            </button>
            <button
              type="button"
              onClick={() => void handleExport('pdf', '30d')}
              className="inline-flex items-center gap-1 rounded border border-line bg-canvas px-2 py-0.5 font-semibold text-ink-primary hover:bg-canvas-subtle"
            >
              <Download className="h-3 w-3" /> Monthly PDF
            </button>
          </div>
        </div>
      </div>

      {/* Analytics Tabs */}
      <div className="flex flex-wrap gap-2 border-b border-line pb-3">
        {tabs.map((tab) => {
          const isActive = activeTab === tab.id;
          return (
            <button
              key={tab.id}
              type="button"
              onClick={() => setActiveTab(tab.id)}
              className={`inline-flex items-center gap-2 rounded-lg px-3.5 py-2 text-xs font-semibold transition-colors ${
                isActive
                  ? 'bg-[#142C45] text-white shadow-xs dark:bg-[#159D98]'
                  : 'border border-line bg-canvas-surface text-ink-secondary hover:bg-canvas-subtle hover:text-ink-primary'
              }`}
            >
              {tab.icon}
              <span>{tab.label}</span>
            </button>
          );
        })}
      </div>

      {/* Loading Skeleton */}
      {loading && !overview ? (
        <div className="grid grid-cols-1 gap-4 sm:grid-cols-2 lg:grid-cols-4">
          {Array.from({ length: 8 }).map((_, i) => (
            <div key={i} className="surface-card h-24 animate-pulse rounded-xl bg-canvas-subtle/60 p-4" />
          ))}
        </div>
      ) : (
        <motion.div
          key={activeTab}
          initial={{ opacity: 0, y: 6 }}
          animate={{ opacity: 1, y: 0 }}
          transition={{ duration: 0.18 }}
          className="space-y-6"
        >
          {/* TAB 1: OPERATIONS OVERVIEW */}
          {activeTab === 'operations' && m && (
            <>
              <div className="grid grid-cols-1 gap-4 sm:grid-cols-2 lg:grid-cols-4 xl:grid-cols-5">
                {[
                  { label: 'Total Patients Registered', value: m.total_patients_registered, note: 'Verified + active directory' },
                  { label: 'Patients Visiting Today', value: m.patients_visiting_today, note: 'Checked-in or booked today' },
                  {
                    label: 'New vs Returning Patients',
                    value: `${m.new_patients} / ${m.returning_patients}`,
                    note: 'Period appointment cohort',
                  },
                  { label: 'Appointments Scheduled Today', value: m.appointments_scheduled_today, note: 'All statuses today' },
                  {
                    label: 'Period Appointments',
                    value: m.appointments_in_period,
                    note: overview?.comparisons?.appointments_in_period?.label || '',
                  },
                  { label: 'Confirmed Appointments', value: m.confirmed_appointments, note: 'Confirmed / Scheduled / Rescheduled' },
                  {
                    label: 'Completed Appointments',
                    value: m.completed_appointments,
                    note: overview?.comparisons?.completed_appointments?.label || '',
                  },
                  {
                    label: 'Cancelled Appointments',
                    value: m.cancelled_appointments,
                    note: overview?.comparisons?.cancelled_appointments?.label || '',
                  },
                  { label: 'No-Show Appointments', value: m.no_show_appointments, note: 'Recorded no-shows' },
                  { label: 'Active Patient Journeys', value: m.active_patient_journeys, note: 'In-progress pathways' },
                  {
                    label: 'Patients Checked In',
                    value: m.patients_checked_in,
                    note: overview?.comparisons?.patients_checked_in?.label || '',
                  },
                  { label: 'Waiting for Consultation', value: m.patients_waiting_for_consultation, note: 'Waiting + called tokens' },
                  { label: 'Completed Consultations', value: m.completed_consultations, note: 'Finished consultations' },
                  { label: 'Pending Follow-Ups', value: m.pending_followups, note: 'Upcoming + overdue follow-ups' },
                ].map((card) => (
                  <div key={card.label} className="surface-card rounded-xl p-4 tabular-nums-clinical">
                    <p className="text-[11px] font-semibold text-ink-secondary">{card.label}</p>
                    <p className="mt-1.5 font-display text-2xl font-bold text-ink-primary">{card.value}</p>
                    <p className="mt-1 text-[10px] font-medium text-[#159D98]">{card.note}</p>
                  </div>
                ))}
              </div>

              {/* Department Workload Overview + Hourly Visits Chart */}
              <div className="grid gap-5 lg:grid-cols-2">
                <div className="surface-card rounded-xl p-5">
                  <div className="mb-3 flex items-center justify-between">
                    <div>
                      <h3 className="font-display text-sm font-bold text-ink-primary">
                        Department Appointment Distribution
                      </h3>
                      <p className="text-xs text-ink-secondary">Live filtered period volume by clinical department</p>
                    </div>
                    <Badge variant="teal">Live Query</Badge>
                  </div>
                  <div className="h-64">
                    {deptData && deptData.departments.length > 0 ? (
                      <ResponsiveContainer width="100%" height="100%">
                        <BarChart data={deptData.departments}>
                          <CartesianGrid strokeDasharray="3 3" stroke="var(--chart-grid)" vertical={false} />
                          <XAxis dataKey="department_name" tick={{ fontSize: 10, fill: 'var(--chart-tick)' }} axisLine={false} tickLine={false} />
                          <YAxis allowDecimals={false} tick={{ fontSize: 11, fill: 'var(--chart-tick)' }} axisLine={false} tickLine={false} />
                          <Tooltip />
                          <Bar dataKey="total_appointments" name="Appointments" fill="#159D98" radius={[4, 4, 0, 0]} />
                          <Bar dataKey="consultations_completed" name="Completed" fill="#142C45" radius={[4, 4, 0, 0]} />
                        </BarChart>
                      </ResponsiveContainer>
                    ) : (
                      <EmptyState icon={Building2} title="No department activity" description="Adjust filters to view departmental activity." />
                    )}
                  </div>
                </div>

                <div className="surface-card rounded-xl p-5">
                  <div className="mb-3 flex items-center justify-between">
                    <div>
                      <h3 className="font-display text-sm font-bold text-ink-primary">
                        Cancellation & Attendance Trend
                      </h3>
                      <p className="text-xs text-ink-secondary">Actual daily total vs cancelled & no-show visits</p>
                    </div>
                    <Badge variant="navy">Period History</Badge>
                  </div>
                  <div className="h-64">
                    {deptData && deptData.cancellation_trends.length > 0 ? (
                      <ResponsiveContainer width="100%" height="100%">
                        <LineChart data={deptData.cancellation_trends}>
                          <CartesianGrid strokeDasharray="3 3" stroke="var(--chart-grid)" vertical={false} />
                          <XAxis dataKey="date" tick={{ fontSize: 10, fill: 'var(--chart-tick)' }} axisLine={false} tickLine={false} />
                          <YAxis allowDecimals={false} tick={{ fontSize: 11, fill: 'var(--chart-tick)' }} axisLine={false} tickLine={false} />
                          <Tooltip />
                          <Line type="monotone" dataKey="total" name="Total Apts" stroke="#159D98" strokeWidth={2.5} />
                          <Line type="monotone" dataKey="cancelled" name="Cancelled" stroke="#D94848" strokeWidth={2} />
                        </LineChart>
                      </ResponsiveContainer>
                    ) : (
                      <EmptyState icon={BarChart3} title="Insufficient date points" description="No appointments recorded in the chosen range." />
                    )}
                  </div>
                </div>
              </div>
            </>
          )}

          {/* TAB 2: DOCTOR PERFORMANCE ANALYTICS */}
          {activeTab === 'doctors' && (
            <>
              {doctorsError ? (
                <div className="surface-card flex items-center gap-3 p-6 text-xs text-ink-secondary">
                  <Lock className="h-5 w-5 text-amber-600" />
                  <div>
                    <p className="font-bold text-ink-primary">Doctor Performance Access Restricted</p>
                    <p>{doctorsError}</p>
                  </div>
                </div>
              ) : doctorRows.length === 0 ? (
                <EmptyState icon={Stethoscope} title="No matching doctor records" description="Clear the department or doctor filter." />
              ) : (
                <div className="space-y-6">
                  <div className="grid gap-5 lg:grid-cols-12">
                    <div className="surface-card rounded-xl p-5 lg:col-span-7">
                      <h3 className="font-display text-sm font-bold text-ink-primary">
                        Doctor Workload & Outcomes Comparison
                      </h3>
                      <p className="mb-4 text-xs text-ink-secondary">
                        Scheduled, completed, cancelled, and upcoming consultations per physician
                      </p>
                      <div className="h-72">
                        <ResponsiveContainer width="100%" height="100%">
                          <BarChart data={doctorRows}>
                            <CartesianGrid strokeDasharray="3 3" stroke="var(--chart-grid)" vertical={false} />
                            <XAxis dataKey="doctor_name" tick={{ fontSize: 10, fill: 'var(--chart-tick)' }} axisLine={false} tickLine={false} />
                            <YAxis allowDecimals={false} tick={{ fontSize: 11, fill: 'var(--chart-tick)' }} axisLine={false} tickLine={false} />
                            <Tooltip />
                            <Bar dataKey="appointments_scheduled" name="Scheduled" fill="#142C45" radius={[4, 4, 0, 0]} />
                            <Bar dataKey="completed_consultations" name="Completed" fill="#159D98" radius={[4, 4, 0, 0]} />
                            <Bar dataKey="upcoming_appointments" name="Upcoming" fill="#E8A23A" radius={[4, 4, 0, 0]} />
                          </BarChart>
                        </ResponsiveContainer>
                      </div>
                    </div>

                    {/* Selected Doctor Deep-Dive */}
                    <div className="surface-card space-y-4 rounded-xl p-5 lg:col-span-5">
                      <div className="flex items-center justify-between gap-2">
                        <h3 className="font-display text-sm font-bold text-ink-primary">Selected Doctor Scorecard</h3>
                        <select
                          value={selectedDoctorDetail?.doctor_id || ''}
                          onChange={(e) => setSelectedDoctorDetailId(e.target.value)}
                          className="h-8 rounded-lg border border-line bg-canvas px-2 text-xs text-ink-primary"
                        >
                          {doctorRows.map((d) => (
                            <option key={d.doctor_id} value={d.doctor_id}>
                              {d.doctor_name}
                            </option>
                          ))}
                        </select>
                      </div>
                      {selectedDoctorDetail && (
                        <div className="space-y-3 text-xs">
                          <div className="flex items-center justify-between rounded-lg bg-canvas-subtle/60 p-3">
                            <div>
                              <p className="text-sm font-bold text-ink-primary">{selectedDoctorDetail.doctor_name}</p>
                              <p className="text-[11px] text-ink-secondary">
                                {selectedDoctorDetail.department_name} · {selectedDoctorDetail.room}
                              </p>
                            </div>
                            <Badge variant={selectedDoctorDetail.availability_status === 'Available' ? 'success' : 'amber'}>
                              {selectedDoctorDetail.availability_status}
                            </Badge>
                          </div>
                          <div className="grid grid-cols-2 gap-2.5 tabular-nums-clinical">
                            <div className="rounded-lg border border-line p-2.5">
                              <p className="text-[10px] text-ink-secondary">Scheduled / Upcoming</p>
                              <p className="text-base font-bold text-ink-primary">
                                {selectedDoctorDetail.appointments_scheduled} / {selectedDoctorDetail.upcoming_appointments}
                              </p>
                            </div>
                            <div className="rounded-lg border border-line p-2.5">
                              <p className="text-[10px] text-ink-secondary">Completed / Cancelled / No-Show</p>
                              <p className="text-base font-bold text-ink-primary">
                                {selectedDoctorDetail.completed_consultations} / {selectedDoctorDetail.cancelled_appointments} /{' '}
                                {selectedDoctorDetail.no_show_count}
                              </p>
                            </div>
                            <div className="rounded-lg border border-line p-2.5">
                              <p className="text-[10px] text-ink-secondary">Avg Waiting Time</p>
                              <p className="text-sm font-bold text-[#159D98]">
                                {selectedDoctorDetail.avg_waiting_minutes !== null
                                  ? `${selectedDoctorDetail.avg_waiting_minutes} min`
                                  : 'Insufficient data'}
                              </p>
                              <p className="text-[10px] text-ink-muted">{selectedDoctorDetail.waiting_data_status}</p>
                            </div>
                            <div className="rounded-lg border border-line p-2.5">
                              <p className="text-[10px] text-ink-secondary">Avg Consultation Duration</p>
                              <p className="text-sm font-bold text-ink-primary">
                                {selectedDoctorDetail.avg_consultation_minutes !== null
                                  ? `${selectedDoctorDetail.avg_consultation_minutes} min`
                                  : 'Insufficient data'}
                              </p>
                              <p className="text-[10px] text-ink-muted">{selectedDoctorDetail.consultation_data_status}</p>
                            </div>
                          </div>
                        </div>
                      )}
                    </div>
                  </div>

                  {/* Doctor Performance Table */}
                  <div className="surface-card overflow-hidden rounded-xl">
                    <div className="overflow-x-auto">
                      <table className="w-full text-left text-xs">
                        <thead className="border-b border-line bg-canvas-subtle text-[11px] font-semibold uppercase tracking-wider text-ink-secondary">
                          <tr>
                            <th className="px-4 py-3">Doctor</th>
                            <th className="px-4 py-3">Department</th>
                            <th className="px-4 py-3">Availability</th>
                            <th className="px-4 py-3">Scheduled</th>
                            <th className="px-4 py-3">Completed</th>
                            <th className="px-4 py-3">Cancel / No-Show</th>
                            <th className="px-4 py-3">Workload %</th>
                            <th className="px-4 py-3">Avg Wait</th>
                            <th className="px-4 py-3">Avg Consult</th>
                          </tr>
                        </thead>
                        <tbody className="divide-y divide-line tabular-nums-clinical">
                          {doctorRows.map((d) => (
                            <tr
                              key={d.doctor_id}
                              onClick={() => setSelectedDoctorDetailId(d.doctor_id)}
                              className="cursor-pointer hover:bg-canvas-subtle/40"
                            >
                              <td className="px-4 py-3 font-bold text-ink-primary">{d.doctor_name}</td>
                              <td className="px-4 py-3 text-ink-secondary">{d.department_name}</td>
                              <td className="px-4 py-3">
                                <Badge variant={d.availability_status === 'Available' ? 'success' : 'amber'}>
                                  {d.availability_status}
                                </Badge>
                              </td>
                              <td className="px-4 py-3">{d.appointments_scheduled}</td>
                              <td className="px-4 py-3 font-semibold text-[#159D98]">{d.completed_consultations}</td>
                              <td className="px-4 py-3">
                                {d.cancelled_appointments} / {d.no_show_count}
                              </td>
                              <td className="px-4 py-3">{d.workload_percent}%</td>
                              <td className="px-4 py-3">
                                {d.avg_waiting_minutes !== null ? `${d.avg_waiting_minutes} min` : 'Insufficient data'}
                              </td>
                              <td className="px-4 py-3">
                                {d.avg_consultation_minutes !== null ? `${d.avg_consultation_minutes} min` : 'Insufficient data'}
                              </td>
                            </tr>
                          ))}
                        </tbody>
                      </table>
                    </div>
                  </div>
                </div>
              )}
            </>
          )}

          {/* TAB 3: DEPARTMENT-WISE ANALYTICS */}
          {activeTab === 'departments' && deptData && (
            <div className="space-y-6">
              <div className="grid gap-5 lg:grid-cols-2">
                <div className="surface-card rounded-xl p-5">
                  <h3 className="font-display text-sm font-bold text-ink-primary">
                    Department Comparison (Workload & Volume)
                  </h3>
                  <p className="mb-4 text-xs text-ink-secondary">
                    Appointments vs completed & waiting patients per department
                  </p>
                  <div className="h-64">
                    <ResponsiveContainer width="100%" height="100%">
                      <BarChart data={deptData.departments}>
                        <CartesianGrid strokeDasharray="3 3" stroke="var(--chart-grid)" vertical={false} />
                        <XAxis dataKey="department_name" tick={{ fontSize: 10, fill: 'var(--chart-tick)' }} axisLine={false} tickLine={false} />
                        <YAxis allowDecimals={false} tick={{ fontSize: 11, fill: 'var(--chart-tick)' }} axisLine={false} tickLine={false} />
                        <Tooltip />
                        <Bar dataKey="total_appointments" name="Total Apts" fill="#142C45" radius={[4, 4, 0, 0]} />
                        <Bar dataKey="pending_appointments" name="Pending" fill="#159D98" radius={[4, 4, 0, 0]} />
                        <Bar dataKey="patients_waiting" name="Waiting Queue" fill="#E8A23A" radius={[4, 4, 0, 0]} />
                      </BarChart>
                    </ResponsiveContainer>
                  </div>
                </div>

                <div className="surface-card rounded-xl p-5">
                  <h3 className="font-display text-sm font-bold text-ink-primary">
                    Peak Visiting Hours
                  </h3>
                  <p className="mb-4 text-xs text-ink-secondary">
                    Scheduled visit density across hospital hours
                  </p>
                  <div className="h-64">
                    {deptData.peak_visiting_hours.length > 0 ? (
                      <ResponsiveContainer width="100%" height="100%">
                        <AreaChart data={deptData.peak_visiting_hours}>
                          <CartesianGrid strokeDasharray="3 3" stroke="var(--chart-grid)" vertical={false} />
                          <XAxis dataKey="hour" tick={{ fontSize: 11, fill: 'var(--chart-tick)' }} axisLine={false} tickLine={false} />
                          <YAxis allowDecimals={false} tick={{ fontSize: 11, fill: 'var(--chart-tick)' }} axisLine={false} tickLine={false} />
                          <Tooltip />
                          <Area type="monotone" dataKey="visits" name="Scheduled Visits" stroke="#159D98" fill="#159D98" fillOpacity={0.22} />
                        </AreaChart>
                      </ResponsiveContainer>
                    ) : (
                      <EmptyState icon={Clock} title="No hourly slot data" description="No scheduled appointments in this period." />
                    )}
                  </div>
                </div>
              </div>

              <div className="surface-card overflow-hidden rounded-xl">
                <div className="overflow-x-auto">
                  <table className="w-full text-left text-xs">
                    <thead className="border-b border-line bg-canvas-subtle text-[11px] font-semibold uppercase tracking-wider text-ink-secondary">
                      <tr>
                        <th className="px-4 py-3">Department</th>
                        <th className="px-4 py-3">Total Apts</th>
                        <th className="px-4 py-3">Waiting Now</th>
                        <th className="px-4 py-3">Completed</th>
                        <th className="px-4 py-3">Pending</th>
                        <th className="px-4 py-3">Doctors Available</th>
                        <th className="px-4 py-3">Workload</th>
                        <th className="px-4 py-3">Cancellation Rate</th>
                        <th className="px-4 py-3">Peak Hour</th>
                      </tr>
                    </thead>
                    <tbody className="divide-y divide-line tabular-nums-clinical">
                      {deptData.departments.map((d) => (
                        <tr key={d.department_id} className="hover:bg-canvas-subtle/40">
                          <td className="px-4 py-3 font-bold text-ink-primary">{d.department_name}</td>
                          <td className="px-4 py-3">{d.total_appointments}</td>
                          <td className="px-4 py-3 font-semibold text-amber-600">{d.patients_waiting}</td>
                          <td className="px-4 py-3 text-[#159D98]">{d.consultations_completed}</td>
                          <td className="px-4 py-3">{d.pending_appointments}</td>
                          <td className="px-4 py-3">
                            {d.available_doctors} / {d.total_doctors}
                          </td>
                          <td className="px-4 py-3">{d.workload_percent}%</td>
                          <td className="px-4 py-3">{d.cancellation_rate}%</td>
                          <td className="px-4 py-3">{d.peak_hour_label}</td>
                        </tr>
                      ))}
                    </tbody>
                  </table>
                </div>
              </div>
            </div>
          )}

          {/* TAB 4: QUEUE & WAITING-TIME ANALYTICS */}
          {activeTab === 'queues' && queueData && (
            <div className="space-y-6">
              <div className="grid grid-cols-1 gap-4 sm:grid-cols-2 lg:grid-cols-4">
                <div className="surface-card rounded-xl p-4 tabular-nums-clinical">
                  <p className="text-xs font-medium text-ink-secondary">Current Active Queue Size</p>
                  <p className="mt-1.5 text-2xl font-bold text-ink-primary">{queueData.current_queue_size}</p>
                  <p className="mt-1 text-[11px] text-ink-muted">{queueData.total_queue_entries} entries in period</p>
                </div>
                <div className="surface-card rounded-xl p-4 tabular-nums-clinical">
                  <p className="text-xs font-medium text-ink-secondary">Average Waiting Time</p>
                  <p className="mt-1.5 text-2xl font-bold text-[#159D98]">
                    {queueData.avg_waiting_minutes !== null ? `${queueData.avg_waiting_minutes} min` : 'Insufficient data'}
                  </p>
                  <p className="mt-1 text-[11px] text-ink-muted">{queueData.wait_time_data_status}</p>
                </div>
                <div className="surface-card rounded-xl p-4 tabular-nums-clinical">
                  <p className="text-xs font-medium text-ink-secondary">Queue Completion Rate</p>
                  <p className="mt-1.5 text-2xl font-bold text-ink-primary">
                    {queueData.queue_completion_rate !== null ? `${queueData.queue_completion_rate}%` : 'Insufficient data'}
                  </p>
                  <p className="mt-1 text-[11px] text-ink-muted">Completed vs active entries</p>
                </div>
                <div className="surface-card rounded-xl p-4 tabular-nums-clinical">
                  <p className="text-xs font-medium text-ink-secondary">Emergency Priority Cases</p>
                  <p className="mt-1.5 text-2xl font-bold text-[#D94848]">
                    {queueData.emergency_priority.authorized ? queueData.emergency_priority.count : 'Restricted'}
                  </p>
                  <p className="mt-1 text-[11px] text-ink-muted">
                    {queueData.emergency_priority.authorized
                      ? 'Authorized clinical/supervisory visibility'
                      : queueData.emergency_priority.notice}
                  </p>
                </div>
              </div>

              <div className="grid gap-5 lg:grid-cols-2">
                <div className="surface-card rounded-xl p-5">
                  <h3 className="mb-3 font-display text-sm font-bold text-ink-primary">
                    Patients Waiting by Department & Peak Queue Hours
                  </h3>
                  <div className="h-56">
                    {queueData.waiting_by_department.length > 0 ? (
                      <ResponsiveContainer width="100%" height="100%">
                        <BarChart data={queueData.waiting_by_department}>
                          <CartesianGrid strokeDasharray="3 3" stroke="var(--chart-grid)" vertical={false} />
                          <XAxis dataKey="department" tick={{ fontSize: 10, fill: 'var(--chart-tick)' }} axisLine={false} tickLine={false} />
                          <YAxis allowDecimals={false} tick={{ fontSize: 11, fill: 'var(--chart-tick)' }} axisLine={false} tickLine={false} />
                          <Tooltip />
                          <Bar dataKey="waiting" name="Waiting" fill="#159D98" radius={[4, 4, 0, 0]} />
                        </BarChart>
                      </ResponsiveContainer>
                    ) : (
                      <EmptyState icon={Users} title="No active department queues" description="All departments currently have zero waiting tokens." />
                    )}
                  </div>
                </div>

                <div className="surface-card rounded-xl p-5">
                  <h3 className="mb-3 font-display text-sm font-bold text-ink-primary">
                    Longest Waiting Active Tokens
                  </h3>
                  {queueData.longest_waiting_patients.length === 0 ? (
                    <EmptyState icon={Clock} title="No patients currently waiting" description="Active waiting queue is empty for the selected filter." />
                  ) : (
                    <div className="space-y-2 text-xs">
                      {queueData.longest_waiting_patients.map((w) => (
                        <div key={w.queue_id} className="flex items-center justify-between rounded-lg border border-line bg-canvas px-3 py-2">
                          <div>
                            <p className="font-bold text-ink-primary">
                              Token {w.token_number} · {w.department_name}
                            </p>
                            <p className="text-[11px] text-ink-secondary">{w.doctor_name}</p>
                          </div>
                          <div className="flex items-center gap-2 tabular-nums-clinical">
                            <Badge variant={w.priority_level === 'Emergency' ? 'emergency' : 'neutral'}>
                              {w.priority_level}
                            </Badge>
                            <span className="font-bold text-[#142C45] dark:text-[#5EEAD4]">
                              {w.waiting_minutes} min
                            </span>
                          </div>
                        </div>
                      ))}
                    </div>
                  )}
                </div>
              </div>

              {queueData.emergency_priority.authorized && queueData.emergency_priority.cases.length > 0 && (
                <div className="surface-card space-y-2 border-[#D94848]/40 p-5">
                  <h3 className="flex items-center gap-2 text-sm font-bold text-[#B91C1C] dark:text-red-300">
                    <ShieldAlert className="h-4 w-4" />
                    Emergency-Priority Queue Cases (Authorized Clinical View)
                  </h3>
                  <div className="grid gap-2 sm:grid-cols-2">
                    {queueData.emergency_priority.cases.map((c) => (
                      <div key={c.queue_id} className="rounded-lg border border-red-200 bg-red-50/40 p-3 text-xs dark:border-red-900/50 dark:bg-red-950/20">
                        <p className="font-bold text-ink-primary">
                          {c.token_number} · {c.department_name} ({c.doctor_name})
                        </p>
                        <p className="mt-0.5 text-[11px] text-ink-secondary">
                          Status: {c.queue_status} · Reason: {c.priority_reason || 'Clinical triage'}
                        </p>
                      </div>
                    ))}
                  </div>
                </div>
              )}
            </div>
          )}

          {/* TAB 5: 12-STAGE PATIENT FLOW FUNNEL */}
          {activeTab === 'patient_flow' && (
            <>
              {flowError ? (
                <div className="surface-card flex items-center gap-3 p-6 text-xs text-ink-secondary">
                  <Lock className="h-5 w-5 text-amber-600" />
                  <div>
                    <p className="font-bold text-ink-primary">Patient Flow Analytics Restricted</p>
                    <p>{flowError}</p>
                  </div>
                </div>
              ) : flowData ? (
                <div className="space-y-6">
                  <div className="surface-card flex flex-wrap items-center justify-between gap-3 border-[#159D98]/40 p-4">
                    <div className="flex items-center gap-3">
                      <AlertTriangle className="h-5 w-5 text-amber-600" />
                      <div>
                        <p className="text-xs font-bold uppercase tracking-wider text-ink-secondary">
                          Workflow Bottleneck Monitor
                        </p>
                        <p className="text-sm font-bold text-ink-primary">{flowData.bottleneck.summary}</p>
                      </div>
                    </div>
                    <Badge variant="teal">{flowData.total_journeys} Tracked Journeys</Badge>
                  </div>

                  <div className="surface-card rounded-xl p-5">
                    <h3 className="font-display text-sm font-bold text-ink-primary">
                      12-Stage Hospital Patient Flow Funnel
                    </h3>
                    <p className="mb-4 text-xs text-ink-secondary">
                      Recorded stage progression derived strictly from patient_journeys and journey_events timestamps
                    </p>
                    <div className="h-80">
                      <ResponsiveContainer width="100%" height="100%">
                        <BarChart data={flowData.stages} layout="vertical" margin={{ left: 30 }}>
                          <CartesianGrid strokeDasharray="3 3" stroke="var(--chart-grid)" horizontal={false} />
                          <XAxis type="number" allowDecimals={false} tick={{ fontSize: 11, fill: 'var(--chart-tick)' }} />
                          <YAxis
                            type="category"
                            dataKey="label"
                            width={165}
                            tick={{ fontSize: 11, fill: 'var(--chart-tick)' }}
                          />
                          <Tooltip />
                          <Bar dataKey="reached_count" name="Patients Reached Stage" radius={[0, 4, 4, 0]}>
                            {flowData.stages.map((st) => (
                              <Cell
                                key={st.stage_id}
                                fill={
                                  flowData.bottleneck.stage_id === st.stage_id
                                    ? '#E8A23A'
                                    : st.stage_id === 'journey_completed'
                                    ? '#142C45'
                                    : '#159D98'
                                }
                              />
                            ))}
                          </Bar>
                        </BarChart>
                      </ResponsiveContainer>
                    </div>
                  </div>
                </div>
              ) : (
                <EmptyState icon={Activity} title="No journey records" description="No patient journeys found in the selected window." />
              )}
            </>
          )}

          {/* TAB 6: FINANCIAL ANALYTICS (ADMIN ONLY) & GEMINI AI OPERATIONAL INSIGHTS */}
          {activeTab === 'financial_ai' && (
            <div className="space-y-6">
              {/* FINANCIAL SECTION */}
              <div className="surface-card space-y-4 p-5">
                <div className="flex flex-wrap items-center justify-between gap-2 border-b border-line pb-3">
                  <div>
                    <h3 className="flex items-center gap-2 font-display text-sm font-bold text-ink-primary">
                      <CreditCard className="h-4 w-4 text-[#159D98]" />
                      Administrative Billing & Financial Analytics
                    </h3>
                    <p className="text-[11px] text-amber-700 dark:text-amber-300">
                      {finData?.billing_data_disclaimer ||
                        'Recorded administrative billing data only — not verified bank settlements. No sensitive card numbers or CVV are stored.'}
                    </p>
                  </div>
                  <Badge variant={finError ? 'amber' : 'navy'}>
                    {finError ? 'Admin Role Required' : 'Admin Authorized'}
                  </Badge>
                </div>

                {finError ? (
                  <div className="flex items-center gap-3 rounded-xl border border-line bg-canvas-subtle/60 p-4 text-xs text-ink-secondary">
                    <Lock className="h-5 w-5 text-amber-600" />
                    <div>
                      <p className="font-bold text-ink-primary">Financial Summary Restricted (403 RBAC Enforced)</p>
                      <p>{finError}</p>
                    </div>
                  </div>
                ) : finData ? (
                  <div className="space-y-5">
                    <div className="grid grid-cols-2 gap-3 sm:grid-cols-4">
                      {[
                        { label: 'Total Bills Generated', value: finData.total_bills_generated },
                        { label: 'Total Amount Billed', value: `₹${finData.total_amount_billed}` },
                        { label: 'Payments Received', value: `₹${finData.payments_received}` },
                        { label: 'Outstanding Payments', value: `₹${finData.outstanding_payments}` },
                        { label: 'Partially Paid Bills', value: finData.partially_paid_bills },
                        { label: 'Failed Payments', value: finData.failed_payments },
                        { label: 'Refunds (Count / Amt)', value: `${finData.refunds_count} / ₹${finData.refunds_amount}` },
                        {
                          label: 'Payment Completion Rate',
                          value: finData.payment_completion_rate !== null ? `${finData.payment_completion_rate}%` : 'Insufficient data',
                        },
                      ].map((f) => (
                        <div key={f.label} className="rounded-lg border border-line bg-canvas p-3 tabular-nums-clinical">
                          <p className="text-[10px] font-semibold uppercase text-ink-secondary">{f.label}</p>
                          <p className="mt-1 text-lg font-bold text-ink-primary">{f.value}</p>
                        </div>
                      ))}
                    </div>

                    <div className="grid gap-5 lg:grid-cols-2">
                      <div className="h-60">
                        {finData.revenue_trends_by_date.length > 0 ? (
                          <ResponsiveContainer width="100%" height="100%">
                            <BarChart data={finData.revenue_trends_by_date}>
                              <CartesianGrid strokeDasharray="3 3" stroke="var(--chart-grid)" vertical={false} />
                              <XAxis dataKey="date" tick={{ fontSize: 10, fill: 'var(--chart-tick)' }} />
                              <YAxis tick={{ fontSize: 10, fill: 'var(--chart-tick)' }} />
                              <Tooltip />
                              <Bar dataKey="billed" name="Billed (INR)" fill="#142C45" radius={[4, 4, 0, 0]} />
                              <Bar dataKey="received" name="Received (INR)" fill="#159D98" radius={[4, 4, 0, 0]} />
                            </BarChart>
                          </ResponsiveContainer>
                        ) : (
                          <EmptyState icon={CreditCard} title="No billing entries" description="No billing records in this date range." />
                        )}
                      </div>

                      <div className="overflow-x-auto rounded-xl border border-line">
                        <table className="w-full text-left text-xs">
                          <thead className="border-b border-line bg-canvas-subtle text-[10px] font-semibold uppercase text-ink-secondary">
                            <tr>
                              <th className="px-3 py-2">Department</th>
                              <th className="px-3 py-2">Bills</th>
                              <th className="px-3 py-2">Billed</th>
                              <th className="px-3 py-2">Received</th>
                              <th className="px-3 py-2">Due</th>
                            </tr>
                          </thead>
                          <tbody className="divide-y divide-line tabular-nums-clinical">
                            {finData.department_billing_summary.map((row) => (
                              <tr key={row.department}>
                                <td className="px-3 py-2 font-semibold text-ink-primary">{row.department}</td>
                                <td className="px-3 py-2">{row.bills_count}</td>
                                <td className="px-3 py-2">₹{row.total_billed}</td>
                                <td className="px-3 py-2 text-[#159D98]">₹{row.payments_received}</td>
                                <td className="px-3 py-2 font-bold">₹{row.outstanding}</td>
                              </tr>
                            ))}
                          </tbody>
                        </table>
                      </div>
                    </div>
                  </div>
                ) : (
                  <div className="grid grid-cols-2 gap-3 sm:grid-cols-4">
                    {Array.from({ length: 4 }).map((_, i) => (
                      <div key={i} className="h-16 animate-pulse rounded-lg bg-canvas-subtle/60" />
                    ))}
                  </div>
                )}
              </div>

              {/* GEMINI AI OPERATIONAL INSIGHTS SECTION */}
              <div className="surface-card space-y-4 p-5">
                <div className="flex flex-wrap items-center justify-between gap-3 border-b border-line pb-3">
                  <div>
                    <h3 className="flex items-center gap-2 font-display text-sm font-bold text-ink-primary">
                      <Sparkles className="h-4 w-4 text-[#159D98]" />
                      AI-Powered Operational Insights (Non-PHI Aggregate Analysis)
                    </h3>
                    <p className="text-xs text-ink-secondary">
                      Administrative suggestions derived strictly from aggregated hospital metrics. Zero patient names or clinical advice.
                    </p>
                  </div>
                  <button
                    type="button"
                    disabled={refreshingInsights || Boolean(aiError)}
                    onClick={() => void handleRefreshInsights()}
                    className="inline-flex items-center gap-1.5 rounded-lg bg-[#159D98] px-3.5 py-2 text-xs font-semibold text-white hover:bg-[#11837F] disabled:opacity-50"
                  >
                    <RefreshCw className={`h-3.5 w-3.5 ${refreshingInsights ? 'animate-spin' : ''}`} />
                    {refreshingInsights ? 'Analyzing Metrics...' : 'Refresh Operational Insights'}
                  </button>
                </div>

                {aiError ? (
                  <div className="flex items-center gap-3 rounded-xl border border-line bg-canvas-subtle/60 p-4 text-xs text-ink-secondary">
                    <Lock className="h-5 w-5 text-amber-600" />
                    <p>{aiError}</p>
                  </div>
                ) : aiData ? (
                  <div className="grid gap-4 lg:grid-cols-2">
                    <div className="space-y-2.5">
                      <h4 className="text-xs font-bold uppercase tracking-wider text-ink-secondary">
                        Verified Operational Facts
                      </h4>
                      {aiData.verified_facts.length === 0 ? (
                        <p className="text-xs text-ink-secondary">No active operational anomalies in selected window.</p>
                      ) : (
                        aiData.verified_facts.map((fact, idx) => (
                          <div key={idx} className="rounded-xl border border-line bg-canvas p-3.5 text-xs">
                            <div className="flex items-center justify-between gap-2">
                              <span className="font-bold text-ink-primary">{fact.title}</span>
                              <Badge variant="navy">{fact.source}</Badge>
                            </div>
                            <p className="mt-1.5 text-ink-primary">{fact.statement}</p>
                            <p className="mt-1.5 font-mono text-[10px] text-ink-muted">
                              Metric: {fact.underlying_metric} · {fact.date_range}
                            </p>
                          </div>
                        ))
                      )}
                    </div>

                    <div className="space-y-2.5">
                      <h4 className="text-xs font-bold uppercase tracking-wider text-ink-secondary">
                        AI Operational Suggestions ({aiData.gemini_used ? 'Gemini AI Live' : 'Deterministic Fallback'})
                      </h4>
                      {aiData.ai_suggestions.map((sug, idx) => (
                        <div key={idx} className="rounded-xl border border-[#BDE5DF] bg-[#E7F5F2]/35 p-3.5 text-xs dark:border-[#159D98]/30 dark:bg-[#159D98]/10">
                          <div className="flex items-center justify-between gap-2">
                            <span className="font-bold text-ink-primary">{sug.title}</span>
                            <Badge variant="teal">{sug.source}</Badge>
                          </div>
                          <p className="mt-1.5 text-ink-primary">{sug.statement}</p>
                          <p className="mt-1.5 font-mono text-[10px] text-ink-secondary">
                            Grounded in: {sug.underlying_metric} · {sug.date_range}
                          </p>
                        </div>
                      ))}
                    </div>
                  </div>
                ) : null}
              </div>
            </div>
          )}
        </motion.div>
      )}
    </div>
  );
};
