import React, { useEffect, useState } from 'react';
import { Link, useNavigate } from 'react-router-dom';
import {
  Area,
  AreaChart,
  Bar,
  BarChart,
  CartesianGrid,
  ResponsiveContainer,
  Tooltip,
  XAxis,
  YAxis,
} from 'recharts';
import {
  Activity,
  ArrowUpRight,
  CalendarCheck,
  CalendarClock,
  CheckCircle2,
  ClipboardCheck,
  Clock,
  CreditCard,
  FlaskConical,
  PhoneCall,
  ShieldAlert,
  Stethoscope,
  UserPlus,
  Users,
} from 'lucide-react';
import { useApp } from '@/context/AppContext';
import { PageHeader } from '@/components/ui/PageHeader';
import { Badge } from '@/components/ui/Badge';
import { mediflowApi } from '@/services/api';
import {
  AnalyticsDateRange,
  HospitalAnalyticsOverview,
  StaffOrchestrationOverview,
} from '@/types/mediflow';
import {
  APPOINTMENT_OUTCOMES_WEEKLY,
  CALL_VOLUME_HOURLY,
  JOURNEY_STAGE_DISTRIBUTION,
} from '@/data/demoData';

export const OverviewPage: React.FC = () => {
  const {
    appointments,
    departments,
    doctors,
    authSession,
    patients,
    escalations,
    auditLogs,
    journeys,
    dashboardStats,
    backendMode,
    isLoadingData,
    dataError,
    refreshData,
    acknowledgeEscalation,
    operatorProfile,
  } = useApp();
  const [orchStats, setOrchStats] = useState<StaffOrchestrationOverview | null>(null);
  const [opsRange, setOpsRange] = useState<AnalyticsDateRange>('today');
  const [opsDeptId, setOpsDeptId] = useState('');
  const [opsDocId, setOpsDocId] = useState('');
  const [opsOverview, setOpsOverview] = useState<HospitalAnalyticsOverview | null>(null);

  useEffect(() => {
    if (dataError === 'AUTH_REQUIRED') return;
    let active = true;
    void (async () => {
      try {
        const [orchRes, ovRes] = await Promise.all([
          mediflowApi.orchestration.staffOverview(),
          mediflowApi.analytics.overview({
            date_range: opsRange,
            department_id: opsDeptId || undefined,
            doctor_id: opsDocId || undefined,
          }),
        ]);
        if (active && orchRes.data) {
          setOrchStats(orchRes.data as unknown as StaffOrchestrationOverview);
        }
        if (active && ovRes.data) {
          setOpsOverview(ovRes.data as unknown as HospitalAnalyticsOverview);
        }
      } catch {
        // Offline/demo fallback leaves section gracefully empty without fake counts
      }
    })();
    return () => {
      active = false;
    };
  }, [journeys.length, appointments.length, patients.length, backendMode, authSession.isAuthenticated, dataError, opsRange, opsDeptId, opsDocId]);
  const navigate = useNavigate();

  const activeEscalations = escalations.filter((e) => e.handoffStatus !== 'Resolved');
  const pendingHandoffs = escalations.filter(
    (e) => e.handoffStatus === 'Active' || e.handoffStatus === 'In Handoff'
  ).length;

  const kpis = [
    {
      label: 'Total Calls Today',
      value: String(dashboardStats.total_calls_today),
      delta: backendMode === 'demo' ? 'Synthetic demo call log' : 'Live backend count',
      icon: PhoneCall,
      tone: 'teal',
    },
    {
      label: 'Active Voice Conversations',
      value: String(dashboardStats.active_conversations),
      delta: 'Live duplex audio state',
      icon: Activity,
      tone: 'teal',
    },
    {
      label: 'Appointments Confirmed',
      value: String(dashboardStats.confirmed_appointments),
      delta: `${dashboardStats.total_appointments} total scheduled`,
      icon: CalendarCheck,
      tone: 'navy',
    },
    {
      label: 'Appointments Rescheduled',
      value: String(dashboardStats.rescheduled_appointments),
      delta: `${dashboardStats.cancelled_appointments} cancelled`,
      icon: CalendarClock,
      tone: 'navy',
    },
    {
      label: 'Pending Staff Handoffs',
      value: String(pendingHandoffs),
      delta: `${dashboardStats.resolved_escalations} resolved`,
      icon: UserPlus,
      tone: pendingHandoffs > 0 ? 'amber' : 'teal',
    },
    {
      label: 'Emergency Escalations',
      value: String(dashboardStats.pending_escalations),
      delta: `${escalations.filter((e) => e.severity === 'Critical' && e.handoffStatus !== 'Resolved').length} critical priority`,
      icon: ShieldAlert,
      tone: dashboardStats.pending_escalations > 0 ? 'emergency' : 'teal',
    },
    {
      label: 'Average Call Duration',
      value:
        dashboardStats.avg_call_duration_seconds && dashboardStats.avg_call_duration_seconds > 0
          ? `${Math.floor(dashboardStats.avg_call_duration_seconds / 60)}m ${
              dashboardStats.avg_call_duration_seconds % 60
            }s`
          : backendMode === 'demo'
          ? '2m 19s'
          : '0m 00s',
      delta: 'Computed from conversation logs',
      icon: Clock,
      tone: 'navy',
    },
    {
      label: 'Journey Completion Rate',
      value: `${dashboardStats.journey_completion_rate}%`,
      delta: `${dashboardStats.total_journeys} tracked journeys`,
      icon: CheckCircle2,
      tone: 'teal',
    },
  ];

  const liveJourneyDistribution = React.useMemo(() => {
    if (backendMode === 'demo') return JOURNEY_STAGE_DISTRIBUTION;
    const buckets: Record<string, number> = {
      'First Contact': 0,
      Verification: 0,
      Booked: 0,
      'Pre-Visit': 0,
      'Checked-In': 0,
      Consultation: 0,
      'Follow-Up': 0,
    };
    journeys.forEach((j) => {
      if (j.currentStageOrder <= 2) buckets['First Contact'] += 1;
      else if (j.currentStageOrder === 3) buckets['Verification'] += 1;
      else if (j.currentStageOrder === 4) buckets['Booked'] += 1;
      else if (j.currentStageOrder === 5) buckets['Pre-Visit'] += 1;
      else if (j.currentStageOrder === 6) buckets['Checked-In'] += 1;
      else if (j.currentStageOrder <= 8) buckets['Consultation'] += 1;
      else buckets['Follow-Up'] += 1;
    });
    return Object.entries(buckets).map(([stage, count]) => ({ stage, count }));
  }, [backendMode, journeys]);

  return (
    <div className="space-y-6">
      <PageHeader
        title="Hospital Operations Overview"
        subtitle="Real-time voice AI reception telemetry, department capacity, and patient safety monitoring."
        badge={
          backendMode === 'fastapi-supabase'
            ? 'Supabase Live Connected'
            : backendMode === 'fastapi-sqlite'
            ? 'FastAPI Backend Connected'
            : 'Demo Data · Synthetic Telemetry'
        }
        actions={
          <>
            <button
              type="button"
              onClick={() => void refreshData()}
              disabled={isLoadingData}
              className="inline-flex items-center gap-1.5 rounded-lg border border-line bg-canvas-surface px-3 py-2 text-xs font-semibold text-ink-primary transition-colors hover:bg-canvas-subtle disabled:opacity-50"
            >
              {isLoadingData ? 'Syncing...' : 'Sync Telemetry'}
            </button>
            <Link
              to="/app/live-voice"
              className="inline-flex items-center gap-1.5 rounded-lg bg-[#159D98] px-3.5 py-2 text-xs font-semibold text-white transition-colors hover:bg-[#11837F]"
            >
              <PhoneCall className="h-3.5 w-3.5" />
              Open Live Receptionist
            </Link>
            <Link
              to="/app/appointments"
              className="inline-flex items-center gap-1.5 rounded-lg border border-line bg-canvas-surface px-3.5 py-2 text-xs font-semibold text-ink-primary transition-colors hover:bg-canvas-subtle"
            >
              Schedule Appointment
            </Link>
          </>
        }
      />

      {(dataError === 'AUTH_REQUIRED' || (!authSession.isAuthenticated && dataError?.toLowerCase().includes('authentication'))) ? (
        <div className="flex flex-wrap items-center justify-between gap-3 rounded-xl border border-[#159D98]/40 bg-[#E7F5F2]/80 px-4 py-3 text-xs text-[#142C45] dark:bg-[#159D98]/15 dark:text-slate-100">
          <div>
            <p className="font-semibold">Staff Sign-In Required for Live Production Backend Sync</p>
            <p className="mt-0.5 text-[11px] opacity-85">
              Production mode requires an authenticated Supabase staff session to access live patient records, analytics, and Gemini Voice AI.
            </p>
          </div>
          <button
            type="button"
            onClick={() => window.dispatchEvent(new Event('mediflow:open-auth'))}
            className="shrink-0 rounded-lg bg-[#142C45] px-3.5 py-2 text-xs font-semibold text-white transition-colors hover:bg-[#203D58]"
          >
            Sign In / Create Account
          </button>
        </div>
      ) : dataError ? (
        <div className="rounded-xl border border-[#D94848]/40 bg-red-50/60 px-4 py-3 text-xs text-[#B91C1C] dark:bg-[#D94848]/15 dark:text-red-200">
          Backend sync warning: {dataError}
        </div>
      ) : null}

      {/* 8 KPI Cards */}
      <div className="grid grid-cols-1 gap-3.5 sm:grid-cols-2 lg:grid-cols-4">
        {kpis.map((kpi) => {
          const Icon = kpi.icon;
          const isEmergency = kpi.tone === 'emergency';
          const isAmber = kpi.tone === 'amber';
          const liveJourneyDistribution = React.useMemo(() => {
    if (backendMode === 'demo') return JOURNEY_STAGE_DISTRIBUTION;
    const buckets: Record<string, number> = {
      'First Contact': 0,
      Verification: 0,
      Booked: 0,
      'Pre-Visit': 0,
      'Checked-In': 0,
      Consultation: 0,
      'Follow-Up': 0,
    };
    journeys.forEach((j) => {
      if (j.currentStageOrder <= 2) buckets['First Contact'] += 1;
      else if (j.currentStageOrder === 3) buckets['Verification'] += 1;
      else if (j.currentStageOrder === 4) buckets['Booked'] += 1;
      else if (j.currentStageOrder === 5) buckets['Pre-Visit'] += 1;
      else if (j.currentStageOrder === 6) buckets['Checked-In'] += 1;
      else if (j.currentStageOrder <= 8) buckets['Consultation'] += 1;
      else buckets['Follow-Up'] += 1;
    });
    return Object.entries(buckets).map(([stage, count]) => ({ stage, count }));
  }, [backendMode, journeys]);

  return (
            <div
              key={kpi.label}
              className={`surface-card rounded-xl p-4 shadow-subtle ${
                isEmergency ? 'border-[#D94848]/40' : ''
              }`}
            >
              <div className="flex items-center justify-between">
                <span className="text-xs font-medium text-ink-secondary">{kpi.label}</span>
                <div
                  className={`flex h-8 w-8 items-center justify-center rounded-lg ${
                    isEmergency
                      ? 'bg-red-50 text-[#D94848] dark:bg-[#D94848]/20'
                      : isAmber
                      ? 'bg-amber-50 text-[#E8A23A] dark:bg-[#E8A23A]/20'
                      : 'bg-[#E7F5F2] text-[#159D98] dark:bg-[#159D98]/15'
                  }`}
                >
                  <Icon className="h-4 w-4" />
                </div>
              </div>
              <p
                className={`mt-2 font-display text-2xl font-bold tabular-nums-clinical ${
                  isEmergency ? 'text-[#D94848]' : 'text-ink-primary'
                }`}
              >
                {kpi.value}
              </p>
              <p className="mt-1 text-[11px] font-medium text-ink-secondary">{kpi.delta}</p>
            </div>
          );
        })}
      </div>

      {/* Urgent Escalation Panel + Live Activity Timeline */}
      <div className="grid gap-5 lg:grid-cols-5">
        {/* Urgent Escalations */}
        <div className="surface-card rounded-xl p-5 lg:col-span-3">
          <div className="flex items-center justify-between border-b border-line pb-3.5">
            <div className="flex items-center gap-2">
              <ShieldAlert className="h-4 w-4 text-[#D94848]" />
              <h2 className="font-display text-sm font-bold text-ink-primary">
                Urgent Clinical Escalation Panel
              </h2>
            </div>
            <Link
              to="/app/escalations"
              className="inline-flex items-center gap-1 text-xs font-semibold text-[#159D98] hover:underline"
            >
              Escalation Centre
              <ArrowUpRight className="h-3.5 w-3.5" />
            </Link>
          </div>

          <div className="mt-4 space-y-3">
            {activeEscalations.length === 0 ? (
              <p className="py-6 text-center text-xs text-ink-secondary">
                All urgent escalations have been resolved.
              </p>
            ) : (
              activeEscalations.map((esc) => (
                <div
                  key={esc.id}
                  className={`rounded-xl border p-4 ${
                    esc.severity === 'Critical'
                      ? 'border-[#D94848]/45 bg-red-50/50 dark:bg-[#D94848]/10'
                      : 'border-line bg-canvas-subtle/40'
                  }`}
                >
                  <div className="flex flex-wrap items-start justify-between gap-2">
                    <div>
                      <div className="flex flex-wrap items-center gap-2">
                        <Badge variant={esc.severity === 'Critical' ? 'emergency' : 'amber'} dot>
                          {esc.severity} Priority
                        </Badge>
                        <span className="text-xs font-bold text-ink-primary">
                          {esc.patientName} ({esc.mrn})
                        </span>
                        <span className="text-[11px] text-ink-secondary">· {esc.department}</span>
                      </div>
                      <p className="mt-1.5 text-xs font-semibold text-ink-primary">{esc.reason}</p>
                      <p className="mt-1 text-xs text-ink-secondary line-clamp-2">
                        {esc.callSummary}
                      </p>
                    </div>
                    <div className="flex items-center gap-2">
                      {esc.handoffStatus === 'Active' ? (
                        <button
                          type="button"
                          onClick={() => acknowledgeEscalation(esc.id, operatorProfile.name)}
                          className="rounded-lg bg-[#D94848] px-3 py-1.5 text-xs font-semibold text-white transition-colors hover:bg-red-700"
                        >
                          Acknowledge
                        </button>
                      ) : (
                        <Badge variant="navy">{esc.handoffStatus}</Badge>
                      )}
                      <button
                        type="button"
                        onClick={() => navigate('/app/escalations')}
                        className="rounded-lg border border-line bg-canvas-surface px-2.5 py-1.5 text-xs font-semibold text-ink-primary hover:bg-canvas-subtle"
                      >
                        Inspect
                      </button>
                    </div>
                  </div>
                </div>
              ))
            )}
          </div>
        </div>

        {/* Live Activity Timeline */}
        <div className="surface-card rounded-xl p-5 lg:col-span-2">
          <div className="flex items-center justify-between border-b border-line pb-3.5">
            <h2 className="font-display text-sm font-bold text-ink-primary">
              Live Activity Timeline
            </h2>
            <Link to="/app/audit" className="text-xs font-semibold text-[#159D98] hover:underline">
              Full Audit
            </Link>
          </div>
          <div className="mt-4 space-y-3.5">
            {auditLogs.slice(0, 5).map((log) => (
              <div key={log.id} className="flex gap-3 text-xs">
                <span
                  className={`mt-1.5 h-2 w-2 shrink-0 rounded-full ${
                    log.status === 'Escalated'
                      ? 'bg-[#D94848]'
                      : log.status === 'Warning'
                      ? 'bg-[#E8A23A]'
                      : 'bg-[#159D98]'
                  }`}
                />
                <div className="min-w-0 flex-1">
                  <div className="flex items-center justify-between gap-2">
                    <span className="truncate font-semibold text-ink-primary">{log.action}</span>
                    <span className="shrink-0 font-mono text-[10px] text-ink-muted">
                      {log.timestamp.split(' ')[1]}
                    </span>
                  </div>
                  <p className="mt-0.5 truncate text-ink-secondary">{log.target}</p>
                </div>
              </div>
            ))}
          </div>
        </div>
      </div>

      {/* Charts Row: Call Volume + Appointment Analytics */}
      <div className="grid gap-5 lg:grid-cols-2">
        <div className="surface-card rounded-xl p-5">
          <div className="mb-4 flex items-center justify-between">
            <div>
              <h2 className="font-display text-sm font-bold text-ink-primary">
                Hourly Call Volume &amp; AI Resolution
              </h2>
              <p className="text-xs text-ink-secondary">Inbound calls vs autonomous AI resolution</p>
            </div>
            <Badge variant="teal">Today</Badge>
          </div>
          <div className="h-64">
            <ResponsiveContainer width="100%" height="100%">
              <AreaChart data={CALL_VOLUME_HOURLY}>
                <defs>
                  <linearGradient id="inboundGrad" x1="0" y1="0" x2="0" y2="1">
                    <stop offset="5%" stopColor="#142C45" stopOpacity={0.22} />
                    <stop offset="95%" stopColor="#142C45" stopOpacity={0} />
                  </linearGradient>
                  <linearGradient id="resolvedGrad" x1="0" y1="0" x2="0" y2="1">
                    <stop offset="5%" stopColor="#159D98" stopOpacity={0.28} />
                    <stop offset="95%" stopColor="#159D98" stopOpacity={0} />
                  </linearGradient>
                </defs>
                <CartesianGrid strokeDasharray="3 3" stroke="var(--chart-grid)" vertical={false} />
                <XAxis dataKey="hour" tick={{ fontSize: 11, fill: 'var(--chart-tick)' }} axisLine={false} tickLine={false} />
                <YAxis tick={{ fontSize: 11, fill: 'var(--chart-tick)' }} axisLine={false} tickLine={false} />
                <Tooltip
                  contentStyle={{
                    backgroundColor: 'var(--bg-surface)',
                    borderColor: 'var(--border-default)',
                    borderRadius: '8px',
                    fontSize: '12px',
                  }}
                />
                <Area
                  type="monotone"
                  dataKey="inbound"
                  name="Inbound Calls"
                  stroke="#142C45"
                  strokeWidth={2}
                  fill="url(#inboundGrad)"
                />
                <Area
                  type="monotone"
                  dataKey="aiResolved"
                  name="AI Resolved"
                  stroke="#159D98"
                  strokeWidth={2}
                  fill="url(#resolvedGrad)"
                />
              </AreaChart>
            </ResponsiveContainer>
          </div>
        </div>

        <div className="surface-card rounded-xl p-5">
          <div className="mb-4 flex items-center justify-between">
            <div>
              <h2 className="font-display text-sm font-bold text-ink-primary">
                Weekly Appointment Analytics
              </h2>
              <p className="text-xs text-ink-secondary">Booked, rescheduled, and cancelled slots</p>
            </div>
            <Badge variant="navy">7-Day View</Badge>
          </div>
          <div className="h-64">
            <ResponsiveContainer width="100%" height="100%">
              <BarChart data={APPOINTMENT_OUTCOMES_WEEKLY}>
                <CartesianGrid strokeDasharray="3 3" stroke="var(--chart-grid)" vertical={false} />
                <XAxis dataKey="day" tick={{ fontSize: 11, fill: 'var(--chart-tick)' }} axisLine={false} tickLine={false} />
                <YAxis tick={{ fontSize: 11, fill: 'var(--chart-tick)' }} axisLine={false} tickLine={false} />
                <Tooltip
                  contentStyle={{
                    backgroundColor: 'var(--bg-surface)',
                    borderColor: 'var(--border-default)',
                    borderRadius: '8px',
                    fontSize: '12px',
                  }}
                />
                <Bar dataKey="booked" name="Booked" fill="#159D98" radius={[4, 4, 0, 0]} />
                <Bar dataKey="rescheduled" name="Rescheduled" fill="#203D58" radius={[4, 4, 0, 0]} />
                <Bar dataKey="cancelled" name="Cancelled" fill="#E8A23A" radius={[4, 4, 0, 0]} />
              </BarChart>
            </ResponsiveContainer>
          </div>
        </div>
      </div>

      {/* Bottom Row: Journey Distribution + Department Workload + Recent Interactions */}
      <div className="grid gap-5 lg:grid-cols-3">
        {/* Patient Journey Distribution */}
        <div className="surface-card rounded-xl p-5">
          <div className="mb-3 flex items-center justify-between">
            <h2 className="font-display text-sm font-bold text-ink-primary">
              Patient Journey Distribution
            </h2>
            <Link to="/app/journey" className="text-xs font-semibold text-[#159D98] hover:underline">
              Tracker
            </Link>
          </div>
          <div className="h-56">
            <ResponsiveContainer width="100%" height="100%">
              <BarChart data={liveJourneyDistribution} layout="vertical" margin={{ left: 10 }}>
                <CartesianGrid strokeDasharray="3 3" stroke="var(--chart-grid)" horizontal={false} />
                <XAxis type="number" tick={{ fontSize: 10, fill: 'var(--chart-tick)' }} axisLine={false} tickLine={false} />
                <YAxis
                  dataKey="stage"
                  type="category"
                  width={82}
                  tick={{ fontSize: 11, fill: 'var(--chart-tick)' }}
                  axisLine={false}
                  tickLine={false}
                />
                <Tooltip
                  contentStyle={{
                    backgroundColor: 'var(--bg-surface)',
                    borderColor: 'var(--border-default)',
                    borderRadius: '8px',
                    fontSize: '12px',
                  }}
                />
                <Bar dataKey="count" name="Active Patients" fill="#159D98" radius={[0, 4, 4, 0]} />
              </BarChart>
            </ResponsiveContainer>
          </div>
        </div>

        {/* Department Workload */}
        <div className="surface-card rounded-xl p-5">
          <div className="mb-3 flex items-center justify-between">
            <h2 className="font-display text-sm font-bold text-ink-primary">
              Department Workload
            </h2>
            <Link to="/app/doctors" className="text-xs font-semibold text-[#159D98] hover:underline">
              Departments
            </Link>
          </div>
          <div className="space-y-3">
            {(dashboardStats.department_workload.length > 0
              ? dashboardStats.department_workload
              : departments.map((d) => ({
                  department_id: d.id,
                  department_name: d.name,
                  appointments_count: d.appointmentsToday,
                  utilization_percent: d.utilizationPercent,
                }))
            ).map((dept) => (
              <div key={dept.department_id} className="space-y-1">
                <div className="flex items-center justify-between text-xs">
                  <span className="font-semibold text-ink-primary">{dept.department_name}</span>
                  <span className="text-ink-secondary tabular-nums-clinical">
                    {dept.utilization_percent}% · {dept.appointments_count} active
                  </span>
                </div>
                <div className="h-1.5 overflow-hidden rounded-full bg-canvas-subtle">
                  <div
                    style={{ width: `${dept.utilization_percent}%` }}
                    className={`h-full rounded-full ${
                      dept.utilization_percent >= 90
                        ? 'bg-[#D94848]'
                        : dept.utilization_percent >= 75
                        ? 'bg-[#E8A23A]'
                        : 'bg-[#159D98]'
                    }`}
                  />
                </div>
              </div>
            ))}
          </div>
        </div>

        {/* Recent Patient Interactions */}
        <div className="surface-card rounded-xl p-5">
          <div className="mb-3 flex items-center justify-between">
            <h2 className="font-display text-sm font-bold text-ink-primary">
              Recent Patient Interactions
            </h2>
            <Link to="/app/patients" className="text-xs font-semibold text-[#159D98] hover:underline">
              Directory
            </Link>
          </div>
          <div className="divide-y divide-line">
            {appointments.slice(0, 5).map((apt) => (
              <div key={apt.id} className="flex items-center justify-between gap-2 py-2.5 text-xs">
                <div className="min-w-0">
                  <p className="truncate font-semibold text-ink-primary">{apt.patientName}</p>
                  <p className="truncate text-[11px] text-ink-secondary">
                    {apt.department} · {apt.timeSlot} · {apt.bookedVia}
                  </p>
                </div>
                <Badge
                  variant={
                    apt.status === 'Checked-In' || apt.status === 'Completed'
                      ? 'teal'
                      : apt.status === 'Rescheduled'
                      ? 'amber'
                      : apt.status === 'Cancelled'
                      ? 'emergency'
                      : 'navy'
                  }
                >
                  {apt.status}
                </Badge>
              </div>
            ))}
          </div>
        </div>
      </div>

      {/* Live Hospital Operations Command Centre (Prompt 8) */}
      <div className="surface-card space-y-4 p-5">
        <div className="flex flex-col gap-3 lg:flex-row lg:items-center lg:justify-between">
          <div>
            <div className="flex flex-wrap items-center gap-2">
              <h2 className="text-base font-bold text-ink-primary">
                Hospital Operations Live Metrics
              </h2>
              <Badge variant="teal">Live DB Sync</Badge>
              {opsOverview?.comparisons?.appointments_in_period && (
                <Badge
                  variant={
                    opsOverview.comparisons.appointments_in_period.sufficient_data
                      ? 'navy'
                      : 'neutral'
                  }
                >
                  {opsOverview.comparisons.appointments_in_period.label}
                </Badge>
              )}
            </div>
            <p className="text-xs text-ink-secondary">
              Verified appointment, patient, check-in, queue, consultation, and follow-up telemetry filtered by period, department, and doctor.
            </p>
          </div>
          <div className="flex flex-wrap items-center gap-2">
            <div className="flex rounded-lg border border-line bg-canvas p-0.5">
              {(
                [
                  ['today', 'Today'],
                  ['yesterday', 'Yesterday'],
                  ['7d', '7D'],
                  ['30d', '30D'],
                ] as const
              ).map(([val, lbl]) => (
                <button
                  key={val}
                  type="button"
                  onClick={() => setOpsRange(val)}
                  className={`rounded-md px-2.5 py-1 text-[11px] font-semibold transition-colors ${
                    opsRange === val
                      ? 'bg-[#142C45] text-white dark:bg-[#159D98]'
                      : 'text-ink-secondary hover:text-ink-primary'
                  }`}
                >
                  {lbl}
                </button>
              ))}
            </div>
            <select
              value={opsDeptId}
              onChange={(e) => setOpsDeptId(e.target.value)}
              aria-label="Filter operations by department"
              className="h-8 rounded-lg border border-line bg-canvas px-2 text-xs text-ink-primary"
            >
              <option value="">All Departments</option>
              {departments.map((d) => (
                <option key={d.id} value={d.id}>
                  {d.name}
                </option>
              ))}
            </select>
            <select
              value={opsDocId}
              onChange={(e) => setOpsDocId(e.target.value)}
              aria-label="Filter operations by doctor"
              className="h-8 rounded-lg border border-line bg-canvas px-2 text-xs text-ink-primary"
            >
              <option value="">All Doctors</option>
              {doctors.map((d) => (
                <option key={d.id} value={d.id}>
                  {d.name}
                </option>
              ))}
            </select>
            <Link
              to="/app/analytics"
              className="inline-flex items-center gap-1 rounded-lg bg-[#159D98] px-3 py-1.5 text-xs font-semibold text-white hover:bg-[#11837F]"
            >
              <span>Full Analytics Suite</span>
              <ArrowUpRight className="h-3.5 w-3.5" />
            </Link>
          </div>
        </div>

        <div className="grid grid-cols-2 gap-2.5 sm:grid-cols-4 lg:grid-cols-5">
          {[
            { label: 'Total Registered', value: opsOverview?.metrics.total_patients_registered ?? patients.length },
            { label: 'Visiting Today', value: opsOverview?.metrics.patients_visiting_today ?? 0 },
            {
              label: 'New / Returning',
              value: `${opsOverview?.metrics.new_patients ?? 0} / ${opsOverview?.metrics.returning_patients ?? 0}`,
            },
            { label: 'Scheduled Today', value: opsOverview?.metrics.appointments_scheduled_today ?? 0 },
            { label: 'Confirmed', value: opsOverview?.metrics.confirmed_appointments ?? 0 },
            { label: 'Completed Apts', value: opsOverview?.metrics.completed_appointments ?? 0 },
            {
              label: 'Cancelled / No-Show',
              value: `${opsOverview?.metrics.cancelled_appointments ?? 0} / ${opsOverview?.metrics.no_show_appointments ?? 0}`,
            },
            { label: 'Active Journeys', value: opsOverview?.metrics.active_patient_journeys ?? 0 },
            { label: 'Checked In', value: opsOverview?.metrics.patients_checked_in ?? 0 },
            { label: 'Waiting Consult', value: opsOverview?.metrics.patients_waiting_for_consultation ?? 0 },
            { label: 'Done Consults', value: opsOverview?.metrics.completed_consultations ?? 0 },
            { label: 'Pending Follow-Ups', value: opsOverview?.metrics.pending_followups ?? 0 },
            { label: 'Period Total Apts', value: opsOverview?.metrics.appointments_in_period ?? 0 },
          ].map((item) => (
            <div key={item.label} className="rounded-lg border border-line bg-canvas-subtle/50 p-2.5 tabular-nums-clinical">
              <p className="text-[10px] font-semibold uppercase leading-tight tracking-wider text-ink-secondary">
                {item.label}
              </p>
              <p className="mt-1 text-base font-bold text-ink-primary">{item.value}</p>
            </div>
          ))}
        </div>
      </div>

      {/* Live Hospital Patient Journey Orchestration Panels (Prompt 7) */}
      <div className="space-y-4">
        <div className="flex flex-wrap items-center justify-between gap-2">
          <div>
            <h2 className="text-base font-bold text-ink-primary">
              Hospital Patient Journey & Queue Orchestration
            </h2>
            <p className="text-xs text-ink-secondary">
              Real-time metrics computed directly from live FastAPI & Supabase check-in, queue, billing, report, and follow-up tables.
            </p>
          </div>
          <Link
            to="/app/journey"
            className="inline-flex items-center gap-1.5 rounded-lg bg-[#142C45] px-3 py-1.5 text-xs font-semibold text-white hover:bg-[#203D58]"
          >
            <span>Open Journey Orchestration Desk</span>
            <ArrowUpRight className="h-3.5 w-3.5" />
          </Link>
        </div>

        <div className="grid grid-cols-1 gap-4 md:grid-cols-2 xl:grid-cols-3">
          {/* 1. Patient Journey Overview */}
          <div className="surface-card space-y-3 p-4">
            <div className="flex items-center justify-between">
              <span className="flex items-center gap-2 text-xs font-bold text-ink-primary">
                <Activity className="h-4 w-4 text-[#159D98]" />
                Patient Journey Overview
              </span>
              <Badge variant="teal">12 Stages</Badge>
            </div>
            <div className="grid grid-cols-3 gap-2 text-center text-xs tabular-nums-clinical">
              <div className="rounded-lg bg-canvas-subtle p-2">
                <p className="text-lg font-bold text-ink-primary">
                  {orchStats?.journey_overview.active_journeys ?? journeys.filter((j) => j.overallStatus !== 'Completed').length}
                </p>
                <p className="text-[10px] text-ink-secondary">Active</p>
              </div>
              <div className="rounded-lg bg-canvas-subtle p-2">
                <p className="text-lg font-bold text-[#159D98]">
                  {orchStats?.journey_overview.in_hospital_patients ?? 0}
                </p>
                <p className="text-[10px] text-ink-secondary">In-Hospital</p>
              </div>
              <div className="rounded-lg bg-canvas-subtle p-2">
                <p className="text-lg font-bold text-ink-primary">
                  {orchStats?.journey_overview.completed_journeys ?? journeys.filter((j) => j.overallStatus === 'Completed').length}
                </p>
                <p className="text-[10px] text-ink-secondary">Completed</p>
              </div>
            </div>
          </div>

          {/* 2. Check-In & Consultations Overview */}
          <div className="surface-card space-y-3 p-4">
            <div className="flex items-center justify-between">
              <span className="flex items-center gap-2 text-xs font-bold text-ink-primary">
                <ClipboardCheck className="h-4 w-4 text-[#159D98]" />
                Smart Check-In & Consultations
              </span>
              <Link to="/app/journey" className="text-[11px] font-semibold text-[#159D98] hover:underline">
                Check-In Desk
              </Link>
            </div>
            <div className="grid grid-cols-4 gap-2 text-center text-xs tabular-nums-clinical">
              <div className="rounded-lg bg-canvas-subtle p-2">
                <p className="text-base font-bold text-ink-primary">{orchStats?.checkin_overview.today_arrivals ?? 0}</p>
                <p className="text-[10px] text-ink-secondary">Arrivals</p>
              </div>
              <div className="rounded-lg bg-canvas-subtle p-2">
                <p className="text-base font-bold text-amber-600">{orchStats?.checkin_overview.pending_checkins ?? 0}</p>
                <p className="text-[10px] text-ink-secondary">Pending</p>
              </div>
              <div className="rounded-lg bg-canvas-subtle p-2">
                <p className="text-base font-bold text-[#159D98]">{orchStats?.consultations_overview.in_progress ?? 0}</p>
                <p className="text-[10px] text-ink-secondary">In Consult</p>
              </div>
              <div className="rounded-lg bg-canvas-subtle p-2">
                <p className="text-base font-bold text-ink-primary">{orchStats?.consultations_overview.completed ?? 0}</p>
                <p className="text-[10px] text-ink-secondary">Done</p>
              </div>
            </div>
          </div>

          {/* 3. Billing, Reports & Follow-Up Summary */}
          <div className="surface-card space-y-3 p-4">
            <div className="flex items-center justify-between">
              <span className="flex items-center gap-2 text-xs font-bold text-ink-primary">
                <CreditCard className="h-4 w-4 text-[#159D98]" />
                Billing, Reports & Follow-Ups
              </span>
              <Badge variant="neutral">Live Totals</Badge>
            </div>
            <div className="grid grid-cols-3 gap-2 text-xs tabular-nums-clinical">
              <div className="rounded-lg bg-canvas-subtle p-2">
                <p className="text-[10px] text-ink-secondary">Outstanding</p>
                <p className="text-sm font-bold text-ink-primary">
                  ₹{orchStats?.billing_overview.total_outstanding_amount ?? 0}
                </p>
                <p className="text-[10px] text-ink-muted">
                  {orchStats?.billing_overview.pending_bills ?? 0} pending
                </p>
              </div>
              <div className="rounded-lg bg-canvas-subtle p-2">
                <p className="flex items-center gap-1 text-[10px] text-ink-secondary">
                  <FlaskConical className="h-3 w-3" /> Reports
                </p>
                <p className="text-sm font-bold text-[#159D98]">
                  {orchStats?.reports_overview.ready ?? 0} Ready
                </p>
                <p className="text-[10px] text-ink-muted">
                  {orchStats?.reports_overview.processing ?? 0} processing
                </p>
              </div>
              <div className="rounded-lg bg-canvas-subtle p-2">
                <p className="flex items-center gap-1 text-[10px] text-ink-secondary">
                  <Users className="h-3 w-3" /> Follow-Ups
                </p>
                <p className="text-sm font-bold text-ink-primary">
                  {orchStats?.followups_overview.upcoming ?? 0} Up
                </p>
                <p className="text-[10px] text-red-600 dark:text-red-400">
                  {orchStats?.followups_overview.overdue ?? 0} overdue
                </p>
              </div>
            </div>
          </div>
        </div>

        {/* Live Doctor Serving & Queue Status Board */}
        {orchStats && orchStats.queue_overview.doctor_queues.length > 0 && (
          <div className="surface-card p-4">
            <div className="mb-3 flex flex-wrap items-center justify-between gap-2">
              <span className="flex items-center gap-2 text-xs font-bold text-ink-primary">
                <Stethoscope className="h-4 w-4 text-[#159D98]" />
                Live Doctor Queue Status ({orchStats.queue_overview.waiting_patients} waiting ·{' '}
                {orchStats.queue_overview.in_consultation} in consultation)
              </span>
              <span className="text-[11px] text-ink-secondary">
                Wait estimates dynamically adjust as tokens are called
              </span>
            </div>
            <div className="grid grid-cols-1 gap-2.5 sm:grid-cols-2 lg:grid-cols-3">
              {orchStats.queue_overview.doctor_queues.map((dq) => (
                <div
                  key={dq.doctor_id}
                  className="flex items-center justify-between rounded-lg border border-line bg-canvas px-3 py-2 text-xs"
                >
                  <div className="min-w-0">
                    <p className="truncate font-semibold text-ink-primary">{dq.doctor_name}</p>
                    <p className="truncate text-[11px] text-ink-secondary">
                      {dq.department_name} · {dq.room}
                    </p>
                  </div>
                  <div className="text-right tabular-nums-clinical">
                    <p className="font-bold text-[#159D98]">
                      {dq.serving_token ? `Serving ${dq.serving_token}` : 'Idle'}
                    </p>
                    <p className="text-[10px] text-ink-secondary">{dq.waiting_count} waiting</p>
                  </div>
                </div>
              ))}
            </div>
          </div>
        )}
      </div>
    </div>
  );
};
