import React, { useCallback, useEffect, useMemo, useState } from 'react';
import {
  Activity,
  AlertTriangle,
  ArrowRight,
  CalendarClock,
  CheckCircle2,
  ClipboardCheck,
  Clock,
  CreditCard,
  Download,
  FileText,
  FlaskConical,
  RefreshCw,
  Search,
  ShieldAlert,
  Stethoscope,
  Upload,
  UserCheck,
  Users,
} from 'lucide-react';
import { useApp } from '@/context/AppContext';
import { EmptyState, PageHeader } from '@/components/ui/PageHeader';
import { Badge } from '@/components/ui/Badge';
import { mediflowApi } from '@/services/api';
import { PatientJourney } from '@/types/mediflow';

type JourneyTab = 'timeline' | 'checkin_queue' | 'billing_reports' | 'followups' | 'patient_view';

const BILLING_STATUSES = [
  'Bill Pending',
  'Bill Generated',
  'Payment Pending',
  'Partially Paid',
  'Paid',
  'Payment Failed',
  'Refund Initiated',
  'Refund Completed',
] as const;

const REPORT_STATUSES = [
  'Test Requested',
  'Sample Collection Pending',
  'Sample Collected',
  'Processing',
  'Report Ready',
  'Report Delivered',
] as const;

const formatTs = (val?: string | null) => {
  if (!val) return 'Pending';
  if (val.length <= 20 && !val.includes('T')) return val;
  const dt = new Date(val);
  if (Number.isNaN(dt.getTime())) return val;
  return dt.toLocaleString([], {
    month: 'short',
    day: '2-digit',
    hour: '2-digit',
    minute: '2-digit',
  });
};

export const JourneyPage: React.FC = () => {
  const {
    journeys,
    patients,
    doctors,
    departments,
    staffRole,
    advanceJourneyStage,
    escalateJourney,
    triggerNewEscalation,
    addToast,
    refreshData,
  } = useApp();

  const [activeTab, setActiveTab] = useState<JourneyTab>('timeline');
  const [search, setSearch] = useState('');
  const [statusFilter, setStatusFilter] = useState<'All' | PatientJourney['overallStatus']>('All');
  const [selectedJourneyId, setSelectedJourneyId] = useState(journeys[0]?.id || '');
  const [stageNote, setStageNote] = useState('');

  // Orchestration data from live FastAPI + Supabase
  const [candidates, setCandidates] = useState<Record<string, unknown>[]>([]);
  const [checkinQuery, setCheckinQuery] = useState('');
  const [checkins, setCheckins] = useState<Record<string, unknown>[]>([]);
  const [queues, setQueues] = useState<Record<string, unknown>[]>([]);
  const [bills, setBills] = useState<Record<string, unknown>[]>([]);
  const [reports, setReports] = useState<Record<string, unknown>[]>([]);
  const [followups, setFollowups] = useState<Record<string, unknown>[]>([]);
  const [loadingOrch, setLoadingOrch] = useState(false);

  // Check-in & Queue filters / forms
  const [deptFilter, setDeptFilter] = useState('');
  const [docFilter, setDocFilter] = useState('');
  const [priorityChoice, setPriorityChoice] = useState<'Normal' | 'Urgent' | 'Emergency'>('Normal');
  const [priorityReason, setPriorityReason] = useState('');
  const [checkinNotes, setCheckinNotes] = useState('');
  const [editingCheckinId, setEditingCheckinId] = useState<string | null>(null);
  const [correctDocId, setCorrectDocId] = useState('');
  const [correctNotes, setCorrectNotes] = useState('');

  // Queue Reassign
  const [reassignQueueId, setReassignQueueId] = useState<string | null>(null);
  const [reassignDocId, setReassignDocId] = useState('');
  const [reassignPriority, setReassignPriority] = useState<'Normal' | 'Urgent' | 'Emergency'>('Normal');
  const [reassignReason, setReassignReason] = useState('');

  // Billing creation form
  const [newBillPatientId, setNewBillPatientId] = useState('');
  const [newBillTotal, setNewBillTotal] = useState('1500');
  const [newBillPaid, setNewBillPaid] = useState('0');
  const [newBillStatus, setNewBillStatus] = useState<string>('Bill Generated');
  const [newBillTxnRef, setNewBillTxnRef] = useState('');
  const [newBillNotes, setNewBillNotes] = useState('');
  const [editBillId, setEditBillId] = useState<string | null>(null);
  const [editBillPaid, setEditBillPaid] = useState('');
  const [editBillStatus, setEditBillStatus] = useState('');
  const [editBillTxnRef, setEditBillTxnRef] = useState('');

  // Reports creation / upload form
  const [newRepPatientId, setNewRepPatientId] = useState('');
  const [newRepDoctorId, setNewRepDoctorId] = useState('');
  const [newRepTestName, setNewRepTestName] = useState('');
  const [newRepStatus, setNewRepStatus] = useState<string>('Test Requested');
  const [newRepDocName, setNewRepDocName] = useState('');
  const [editRepId, setEditRepId] = useState<string | null>(null);
  const [editRepStatus, setEditRepStatus] = useState('');
  const [editRepDocName, setEditRepDocName] = useState('');
  const [editRepNotes, setEditRepNotes] = useState('');
  const [editRepFile, setEditRepFile] = useState<File | null>(null);

  // Follow-ups form
  const [fuFilter, setFuFilter] = useState<'All' | 'Upcoming' | 'Overdue' | 'Completed'>('All');
  const [fuPatientId, setFuPatientId] = useState('');
  const [fuDoctorId, setFuDoctorId] = useState('');
  const [fuDate, setFuDate] = useState(() => {
    const d = new Date(Date.now() + 7 * 86400000);
    return d.toISOString().slice(0, 10);
  });
  const [fuTime, setFuTime] = useState('10:30 AM');
  const [fuNotes, setFuNotes] = useState('Post-consultation clinical review');

  // Patient Portal Dashboard view
  const [portalPatientId, setPortalPatientId] = useState('');
  const [portalData, setPortalData] = useState<Record<string, unknown> | null>(null);

  const canEscalatePriority =
    staffRole === 'admin' || staffRole === 'supervisor' || staffRole === 'doctor' || staffRole === 'nurse';

  const loadOrchestrationData = useCallback(async () => {
    setLoadingOrch(true);
    try {
      const [candRes, chkRes, qRes, bRes, rRes, fRes] = await Promise.all([
        mediflowApi.orchestration.searchCheckinCandidates(checkinQuery),
        mediflowApi.orchestration.listCheckins(),
        mediflowApi.orchestration.listQueues({
          department_id: deptFilter || undefined,
          doctor_id: docFilter || undefined,
        }),
        mediflowApi.orchestration.listBills(),
        mediflowApi.orchestration.listReports(),
        mediflowApi.orchestration.listFollowups(),
      ]);
      if (candRes.data) setCandidates(candRes.data);
      if (chkRes.data) setCheckins(chkRes.data);
      if (qRes.data) setQueues(qRes.data);
      if (bRes.data) setBills(bRes.data);
      if (rRes.data) setReports(rRes.data);
      if (fRes.data) setFollowups(fRes.data);
    } catch (err) {
      addToast({
        title: 'Failed to load orchestration data',
        description: err instanceof Error ? err.message : 'Unable to fetch workflow records.',
        variant: 'error',
      });
    } finally {
      setLoadingOrch(false);
    }
  }, [checkinQuery, deptFilter, docFilter, addToast]);

  useEffect(() => {
    void loadOrchestrationData();
  }, [loadOrchestrationData]);

  useEffect(() => {
    if (patients.length > 0) {
      if (!newBillPatientId || !patients.some((p) => p.id === newBillPatientId)) {
        setNewBillPatientId(patients[0].id);
      }
      if (!newRepPatientId || !patients.some((p) => p.id === newRepPatientId)) {
        setNewRepPatientId(patients[0].id);
      }
      if (!fuPatientId || !patients.some((p) => p.id === fuPatientId)) {
        setFuPatientId(patients[0].id);
      }
      if (!portalPatientId || !patients.some((p) => p.id === portalPatientId)) {
        setPortalPatientId(patients[0].id);
      }
    }
    if (doctors.length > 0) {
      if (!newRepDoctorId || !doctors.some((d) => d.id === newRepDoctorId)) {
        setNewRepDoctorId(doctors[0].id);
      }
      if (!fuDoctorId || !doctors.some((d) => d.id === fuDoctorId)) {
        setFuDoctorId(doctors[0].id);
      }
    }
  }, [patients, doctors, newBillPatientId, newRepPatientId, fuPatientId, portalPatientId, newRepDoctorId, fuDoctorId]);

  const loadPortal = useCallback(async () => {
    if (!portalPatientId) return;
    try {
      const res = await mediflowApi.orchestration.patientDashboard(portalPatientId);
      if (res.data) setPortalData(res.data);
    } catch (err) {
      addToast({
        title: 'Patient Dashboard Error',
        description: err instanceof Error ? err.message : 'Unable to load patient view.',
        variant: 'error',
      });
    }
  }, [portalPatientId, addToast]);

  useEffect(() => {
    if (activeTab === 'patient_view' && portalPatientId) {
      void loadPortal();
    }
  }, [activeTab, portalPatientId, loadPortal]);

  const filteredJourneys = useMemo(() => {
    const q = search.trim().toLowerCase();
    return journeys.filter((j) => {
      const matchesStatus = statusFilter === 'All' || j.overallStatus === statusFilter;
      const matchesQuery =
        !q ||
        j.patientName.toLowerCase().includes(q) ||
        j.mrn.toLowerCase().includes(q) ||
        j.department.toLowerCase().includes(q);
      return matchesStatus && matchesQuery;
    });
  }, [journeys, search, statusFilter]);

  const selectedJourney =
    journeys.find((j) => j.id === selectedJourneyId) || filteredJourneys[0] || null;

  const activeStages12 = useMemo(() => {
    if (!selectedJourney) return [];
    if (selectedJourney.stages12 && selectedJourney.stages12.length > 0) {
      return selectedJourney.stages12;
    }
    return selectedJourney.stages.map((s) => ({
      id: s.id,
      order: s.order,
      label: s.label,
      status: s.status,
      started_at: s.timestamp,
      completed_at: s.status === 'completed' ? s.timestamp : null,
      responsible_staff: s.actor || 'Care Coordinator',
      notes: s.notes || '',
      patient_visible_progress: `${s.label} — ${s.status}`,
    }));
  }, [selectedJourney]);

  const nextStage12 = useMemo(() => {
    const idx = activeStages12.findIndex((s) => s.status === 'active');
    if (idx >= 0 && idx + 1 < activeStages12.length) return activeStages12[idx + 1];
    return activeStages12.find((s) => s.status === 'pending') || null;
  }, [activeStages12]);

  // Actions
  const handleCheckInCandidate = async (appointmentId: string, patientName: string) => {
    try {
      const res = await mediflowApi.orchestration.createCheckin({
        appointment_id: appointmentId,
        notes: checkinNotes || undefined,
        auto_assign_queue: true,
        priority_level: canEscalatePriority ? priorityChoice : 'Normal',
        priority_reason: canEscalatePriority && priorityChoice !== 'Normal' ? priorityReason || 'Clinical priority' : undefined,
      });
      const qToken = (res.data?.queue_entry as Record<string, unknown> | undefined)?.token_number;
      addToast({
        title: 'Hospital Check-In Complete',
        description: `${patientName} checked in${qToken ? ` · Assigned Queue Token ${String(qToken)}` : ''}.`,
        variant: 'success',
      });
      setCheckinNotes('');
      setPriorityChoice('Normal');
      setPriorityReason('');
      await Promise.all([loadOrchestrationData(), refreshData()]);
    } catch (err) {
      addToast({
        title: 'Check-In Blocked',
        description: err instanceof Error ? err.message : 'Unable to complete check-in.',
        variant: 'error',
      });
    }
  };

  const handleSaveCheckinCorrection = async (checkinId: string) => {
    try {
      await mediflowApi.orchestration.correctCheckin(checkinId, {
        doctor_id: correctDocId || undefined,
        notes: correctNotes || undefined,
      });
      addToast({ title: 'Check-In Updated', description: 'Receptionist correction persisted.', variant: 'success' });
      setEditingCheckinId(null);
      await Promise.all([loadOrchestrationData(), refreshData()]);
    } catch (err) {
      addToast({
        title: 'Correction Failed',
        description: err instanceof Error ? err.message : 'Unable to update check-in.',
        variant: 'error',
      });
    }
  };

  const handleCallNext = async (doctorId: string, doctorName: string) => {
    try {
      const res = await mediflowApi.orchestration.callNextPatient(doctorId);
      addToast({
        title: 'Next Patient Called',
        description: `${doctorName}: Calling Token ${String(res.data?.token_number || '')} (${String(res.data?.patient_name || '')}).`,
        variant: 'success',
      });
      await Promise.all([loadOrchestrationData(), refreshData()]);
    } catch (err) {
      addToast({
        title: 'No Waiting Patients',
        description: err instanceof Error ? err.message : 'Queue is empty for this doctor.',
        variant: 'warning',
      });
    }
  };

  const handleQueueStatus = async (queueId: string, queueStatus: string) => {
    try {
      await mediflowApi.orchestration.updateQueueStatus(queueId, queueStatus);
      addToast({
        title: 'Queue Updated',
        description: `Queue entry transitioned to ${queueStatus.replace(/_/g, ' ')}.`,
        variant: 'success',
      });
      await Promise.all([loadOrchestrationData(), refreshData()]);
    } catch (err) {
      addToast({
        title: 'Queue Update Failed',
        description: err instanceof Error ? err.message : 'Unable to update queue status.',
        variant: 'error',
      });
    }
  };

  const handleReassignQueue = async (queueId: string) => {
    if (!reassignDocId) return;
    try {
      await mediflowApi.orchestration.reassignQueue(queueId, {
        target_doctor_id: reassignDocId,
        priority_level: reassignPriority,
        priority_reason: reassignReason || undefined,
      });
      addToast({ title: 'Queue Reassigned', description: 'Doctor & priority reassignment saved.', variant: 'success' });
      setReassignQueueId(null);
      await Promise.all([loadOrchestrationData(), refreshData()]);
    } catch (err) {
      addToast({
        title: 'Reassignment Blocked',
        description: err instanceof Error ? err.message : 'Not authorized or invalid reassignment.',
        variant: 'error',
      });
    }
  };

  const handleCreateBill = async (e: React.FormEvent) => {
    e.preventDefault();
    if (!newBillPatientId) return;
    try {
      await mediflowApi.orchestration.createBill({
        patient_id: newBillPatientId,
        total_amount: Number(newBillTotal) || 0,
        amount_paid: Number(newBillPaid) || 0,
        payment_status: newBillStatus,
        transaction_reference: newBillTxnRef || undefined,
        notes: newBillNotes || undefined,
      });
      addToast({ title: 'Billing Record Created', description: `Status: ${newBillStatus}`, variant: 'success' });
      setNewBillTxnRef('');
      setNewBillNotes('');
      await Promise.all([loadOrchestrationData(), refreshData()]);
    } catch (err) {
      addToast({
        title: 'Billing Error',
        description: err instanceof Error ? err.message : 'Failed to save billing record.',
        variant: 'error',
      });
    }
  };

  const handleUpdateBill = async (billId: string) => {
    try {
      await mediflowApi.orchestration.updateBill(billId, {
        amount_paid: editBillPaid ? Number(editBillPaid) : undefined,
        payment_status: editBillStatus || undefined,
        transaction_reference: editBillTxnRef || undefined,
      });
      addToast({ title: 'Billing Status Updated', description: `Updated to ${editBillStatus}`, variant: 'success' });
      setEditBillId(null);
      await Promise.all([loadOrchestrationData(), refreshData()]);
    } catch (err) {
      addToast({
        title: 'Billing Update Failed',
        description: err instanceof Error ? err.message : 'Unable to update bill.',
        variant: 'error',
      });
    }
  };

  const handleCreateReport = async (e: React.FormEvent) => {
    e.preventDefault();
    if (!newRepPatientId || !newRepTestName.trim()) return;
    try {
      await mediflowApi.orchestration.createReport({
        patient_id: newRepPatientId,
        doctor_id: newRepDoctorId || undefined,
        test_name: newRepTestName.trim(),
        report_status: newRepStatus,
        document_name: newRepDocName || undefined,
      });
      addToast({ title: 'Lab Report Logged', description: `${newRepTestName} · ${newRepStatus}`, variant: 'success' });
      setNewRepTestName('');
      setNewRepDocName('');
      await Promise.all([loadOrchestrationData(), refreshData()]);
    } catch (err) {
      addToast({
        title: 'Report Error',
        description: err instanceof Error ? err.message : 'Failed to create lab report.',
        variant: 'error',
      });
    }
  };

  const handleUpdateReport = async (reportId: string) => {
    try {
      if (editRepFile) {
        await mediflowApi.documents.uploadReport(reportId, editRepFile);
      }
      await mediflowApi.orchestration.updateReport(reportId, {
        report_status: editRepStatus || undefined,
        document_name: editRepFile ? undefined : editRepDocName || undefined,
        notes: editRepNotes || undefined,
      });
      addToast({ title: 'Report Status Updated', description: `Status: ${editRepStatus}`, variant: 'success' });
      setEditRepId(null);
      setEditRepFile(null);
      await Promise.all([loadOrchestrationData(), refreshData()]);
    } catch (err) {
      addToast({
        title: 'Report Update Failed',
        description: err instanceof Error ? err.message : 'Unable to update report.',
        variant: 'error',
      });
    }
  };

  const handleDownloadReport = async (reportId: string) => {
    try {
      const { blob, filename } = await mediflowApi.documents.downloadReport(reportId);
      const url = URL.createObjectURL(blob);
      const a = document.createElement('a');
      a.href = url;
      a.download = filename;
      document.body.appendChild(a);
      a.click();
      a.remove();
      URL.revokeObjectURL(url);
    } catch (err) {
      addToast({
        title: 'Download Blocked',
        description: err instanceof Error ? err.message : 'Unable to download secure report.',
        variant: 'error',
      });
    }
  };

  const handleScheduleFollowup = async (e: React.FormEvent) => {
    e.preventDefault();
    if (!fuPatientId || !fuDoctorId || !fuDate) return;
    try {
      await mediflowApi.orchestration.scheduleFollowup({
        patient_id: fuPatientId,
        doctor_id: fuDoctorId,
        follow_up_date: fuDate,
        follow_up_time: fuTime,
        notes: fuNotes,
      });
      addToast({
        title: 'Follow-Up Scheduled',
        description: `Follow-up booked for ${fuDate} at ${fuTime}.`,
        variant: 'success',
      });
      await Promise.all([loadOrchestrationData(), refreshData()]);
    } catch (err) {
      addToast({
        title: 'Scheduling Failed',
        description: err instanceof Error ? err.message : 'Unable to schedule follow-up.',
        variant: 'error',
      });
    }
  };

  const filteredFollowups = useMemo(() => {
    if (fuFilter === 'All') return followups;
    return followups.filter((f) => f.followup_category === fuFilter);
  }, [followups, fuFilter]);

  const queueServingDoctors = useMemo(() => {
    return doctors.map((d) => {
      const docQ = queues.filter((q) => q.doctor_id === d.id);
      const serving = docQ.find((q) => q.queue_status === 'in_consultation' || q.queue_status === 'called');
      const waitingCount = docQ.filter((q) => q.queue_status === 'waiting').length;
      return { doctor: d, serving, waitingCount };
    });
  }, [doctors, queues]);

  const tabDefs: Array<{ id: JourneyTab; label: string; icon: React.ReactNode }> = [
    { id: 'timeline', label: '12-Stage Timeline', icon: <Activity className="h-3.5 w-3.5" /> },
    { id: 'checkin_queue', label: 'Smart Check-In & Queue', icon: <UserCheck className="h-3.5 w-3.5" /> },
    { id: 'billing_reports', label: 'Billing & Reports', icon: <CreditCard className="h-3.5 w-3.5" /> },
    { id: 'followups', label: 'Follow-Ups', icon: <CalendarClock className="h-3.5 w-3.5" /> },
    { id: 'patient_view', label: 'Patient Dashboard', icon: <Users className="h-3.5 w-3.5" /> },
  ];

  return (
    <div className="space-y-6">
      <PageHeader
        title="Patient Journey Orchestration"
        subtitle="End-to-end 12-stage hospital pathway, smart check-in, live doctor queues, billing, diagnostic reports, and follow-up coordination."
        actions={
          <div className="flex flex-wrap items-center gap-2">
            <button
              type="button"
              onClick={() => void loadOrchestrationData()}
              className="inline-flex items-center gap-1.5 rounded-lg border border-line bg-canvas-surface px-3 py-1.5 text-xs font-semibold text-ink-primary hover:bg-canvas-subtle"
            >
              <RefreshCw className={`h-3.5 w-3.5 ${loadingOrch ? 'animate-spin' : ''}`} />
              Sync Live DB
            </button>
            <Badge variant="neutral">Role: {staffRole}</Badge>
          </div>
        }
      />

      {/* Orchestration Workspace Navigation Tabs */}
      <div className="flex flex-wrap gap-2 border-b border-line pb-3">
        {tabDefs.map((tab) => {
          const isActive = activeTab === tab.id;
          return (
            <button
              key={tab.id}
              type="button"
              onClick={() => setActiveTab(tab.id)}
              className={`inline-flex items-center gap-2 rounded-lg px-3.5 py-2 text-xs font-semibold transition-colors ${
                isActive
                  ? 'bg-[#142C45] text-white shadow-xs'
                  : 'border border-line bg-canvas-surface text-ink-secondary hover:bg-canvas-subtle hover:text-ink-primary'
              }`}
            >
              {tab.icon}
              <span>{tab.label}</span>
            </button>
          );
        })}
      </div>

      {/* TAB 1: 12-STAGE PERSISTENT TIMELINE */}
      {activeTab === 'timeline' && (
        <>
          <div className="surface-card flex flex-col gap-3 p-4 lg:flex-row lg:items-center lg:justify-between">
            <div className="relative flex-1 max-w-md">
              <Search className="pointer-events-none absolute left-3 top-1/2 h-4 w-4 -translate-y-1/2 text-ink-muted" />
              <input
                type="text"
                value={search}
                onChange={(e) => setSearch(e.target.value)}
                placeholder="Search by patient, MRN, or department..."
                className="h-9 w-full rounded-lg border border-line bg-canvas pl-9 pr-3 text-xs text-ink-primary focus:border-[#159D98] focus:outline-none"
              />
            </div>
            <div className="flex flex-wrap gap-1.5">
              {(['All', 'On Track', 'Action Required', 'Escalated', 'Completed'] as const).map((st) => (
                <button
                  key={st}
                  type="button"
                  onClick={() => setStatusFilter(st)}
                  className={`rounded-lg px-3 py-1.5 text-xs font-semibold transition-colors ${
                    statusFilter === st
                      ? 'bg-[#142C45] text-white'
                      : 'border border-line bg-canvas-subtle text-ink-secondary hover:text-ink-primary'
                  }`}
                >
                  {st}
                </button>
              ))}
            </div>
          </div>

          <div className="grid grid-cols-1 gap-6 xl:grid-cols-12">
            {/* Journey List */}
            <div className="space-y-2.5 xl:col-span-4">
              {filteredJourneys.length === 0 ? (
                <EmptyState
                  icon={Activity}
                  title="No matching journeys"
                  description="Try clearing the search query or filter."
                />
              ) : (
                filteredJourneys.map((journey) => {
                  const active = selectedJourney?.id === journey.id;
                  const s12 = journey.stages12 || [];
                  const currOrder = journey.detailedStageOrder || journey.currentStageOrder;
                  const totalStages = s12.length || journey.stages.length || 12;
                  const activeStageLabel =
                    journey.detailedStageLabel ||
                    s12.find((s) => s.status === 'active')?.label ||
                    journey.stages.find((s) => s.status === 'active')?.label ||
                    'Appointment Confirmed';

                  return (
                    <button
                      key={journey.id}
                      type="button"
                      onClick={() => setSelectedJourneyId(journey.id)}
                      className={`surface-card w-full p-4 text-left transition-all ${
                        active ? 'border-[#159D98] ring-2 ring-[#159D98]/20' : 'hover:border-slate-300'
                      }`}
                    >
                      <div className="flex items-start justify-between gap-2">
                        <div>
                          <p className="text-sm font-bold text-ink-primary">{journey.patientName}</p>
                          <p className="text-[11px] font-medium text-ink-secondary">
                            {journey.mrn} · {journey.department}
                          </p>
                        </div>
                        <Badge
                          variant={
                            journey.overallStatus === 'Escalated'
                              ? 'emergency'
                              : journey.overallStatus === 'Completed'
                              ? 'success'
                              : journey.overallStatus === 'Action Required'
                              ? 'amber'
                              : 'teal'
                          }
                          dot
                        >
                          {journey.overallStatus}
                        </Badge>
                      </div>

                      <div className="mt-3 flex items-center gap-1">
                        {Array.from({ length: totalStages }).map((_, i) => (
                          <div
                            key={i}
                            className={`h-1.5 flex-1 rounded-full ${
                              journey.overallStatus === 'Escalated' && i + 1 === currOrder
                                ? 'bg-[#D94848]'
                                : i + 1 <= currOrder
                                ? 'bg-[#159D98]'
                                : 'bg-slate-200 dark:bg-slate-700'
                            }`}
                          />
                        ))}
                      </div>
                      <div className="mt-2 flex items-center justify-between text-[11px] text-ink-secondary">
                        <span className="truncate font-semibold text-ink-primary">{activeStageLabel}</span>
                        <span className="shrink-0 tabular-nums-clinical">
                          Stage {currOrder}/{totalStages}
                        </span>
                      </div>
                    </button>
                  );
                })
              )}
            </div>

            {/* Selected 12-Stage Detail */}
            <div className="xl:col-span-8">
              {selectedJourney ? (
                <div className="surface-card space-y-5 p-6">
                  <div className="flex flex-col justify-between gap-4 border-b border-line pb-4 sm:flex-row sm:items-center">
                    <div>
                      <div className="flex flex-wrap items-center gap-2">
                        <h2 className="text-lg font-bold text-ink-primary">{selectedJourney.patientName}</h2>
                        <Badge variant="neutral">{selectedJourney.mrn}</Badge>
                        <Badge variant="teal">
                          Stage {selectedJourney.detailedStageOrder || selectedJourney.currentStageOrder} /{' '}
                          {activeStages12.length}
                        </Badge>
                      </div>
                      <p className="mt-1 text-xs text-ink-secondary">
                        {selectedJourney.department} · {selectedJourney.doctorName} · Updated{' '}
                        {formatTs(selectedJourney.updatedAt)}
                      </p>
                      <div className="mt-2 flex flex-wrap gap-2 text-[11px]">
                        <span className="rounded bg-canvas-subtle px-2 py-0.5 text-ink-secondary">
                          Previous: <strong className="text-ink-primary">{selectedJourney.previousStage || 'Start'}</strong>
                        </span>
                        <span className="rounded bg-canvas-subtle px-2 py-0.5 text-ink-secondary">
                          Next: <strong className="text-ink-primary">{selectedJourney.nextStage || 'Journey Completed'}</strong>
                        </span>
                      </div>
                    </div>

                    <div className="flex flex-wrap gap-2">
                      {nextStage12 && selectedJourney.overallStatus !== 'Escalated' && (
                        <button
                          type="button"
                          onClick={() => {
                            void advanceJourneyStage(
                              selectedJourney.id,
                              nextStage12.id,
                              stageNote.trim() || `Completed step and moved to ${nextStage12.label}`
                            );
                            setStageNote('');
                          }}
                          className="inline-flex items-center gap-1.5 rounded-lg bg-[#159D98] px-3 py-1.5 text-xs font-semibold text-white hover:bg-[#11837F]"
                        >
                          <span>Advance to {nextStage12.label}</span>
                          <ArrowRight className="h-3.5 w-3.5" />
                        </button>
                      )}
                      {selectedJourney.overallStatus !== 'Escalated' && (
                        <button
                          type="button"
                          onClick={() => {
                            escalateJourney(selectedJourney.id, 'Flagged for clinical review');
                            void triggerNewEscalation({
                              patientId: selectedJourney.patientId,
                              patientName: selectedJourney.patientName,
                              mrn: selectedJourney.mrn,
                              reason: 'Journey clinical escalation raised by care team',
                              department: selectedJourney.department,
                              summary: `Escalated at stage ${selectedJourney.detailedStageLabel || selectedJourney.currentStageOrder}.`,
                              severity: 'High',
                            });
                          }}
                          className="inline-flex items-center gap-1.5 rounded-lg border border-[#F5C7C7] bg-[#FDECEC] px-3 py-1.5 text-xs font-semibold text-[#B92B2B] hover:bg-[#fbd9d9]"
                        >
                          <ShieldAlert className="h-3.5 w-3.5" />
                          Flag Escalation
                        </button>
                      )}
                    </div>
                  </div>

                  {/* Optional Stage Note */}
                  <div className="flex items-center gap-2">
                    <input
                      type="text"
                      value={stageNote}
                      onChange={(e) => setStageNote(e.target.value)}
                      placeholder="Optional clinical/administrative stage note before transitioning..."
                      className="h-8 flex-1 rounded-lg border border-line bg-canvas px-3 text-xs text-ink-primary focus:border-[#159D98] focus:outline-none"
                    />
                  </div>

                  {/* 12-Stage Visual Timeline */}
                  <div className="space-y-3">
                    {activeStages12.map((stage) => (
                      <div key={stage.id} className="relative flex items-start gap-3">
                        <div
                          className={`mt-0.5 flex h-7 w-7 shrink-0 items-center justify-center rounded-full border text-xs font-bold ${
                            stage.status === 'completed'
                              ? 'border-[#159D98] bg-[#E7F5F2] text-[#0E7470]'
                              : stage.status === 'active'
                              ? 'border-[#159D98] bg-[#159D98] text-white'
                              : stage.status === 'escalated'
                              ? 'border-[#D94848] bg-[#D94848] text-white'
                              : 'border-line bg-canvas-subtle text-ink-muted'
                          }`}
                        >
                          {stage.status === 'completed' ? (
                            <CheckCircle2 className="h-4 w-4" />
                          ) : stage.status === 'escalated' ? (
                            <ShieldAlert className="h-4 w-4" />
                          ) : stage.status === 'active' ? (
                            <Clock className="h-3.5 w-3.5" />
                          ) : (
                            stage.order
                          )}
                        </div>
                        <div className="flex-1 rounded-xl border border-line bg-canvas-subtle/40 px-4 py-3">
                          <div className="flex flex-wrap items-center justify-between gap-2">
                            <div className="flex items-center gap-2">
                              <span className="text-xs font-bold text-ink-primary">
                                {stage.order}. {stage.label}
                              </span>
                              <Badge
                                variant={
                                  stage.status === 'completed'
                                    ? 'success'
                                    : stage.status === 'active'
                                    ? 'teal'
                                    : stage.status === 'escalated'
                                    ? 'emergency'
                                    : 'neutral'
                                }
                              >
                                {stage.status}
                              </Badge>
                            </div>
                            <div className="flex items-center gap-2">
                              {stage.status === 'pending' && (
                                <button
                                  type="button"
                                  onClick={() =>
                                    void advanceJourneyStage(
                                      selectedJourney.id,
                                      stage.id,
                                      stageNote.trim() || `Moved to ${stage.label}`
                                    )
                                  }
                                  className="rounded border border-line bg-canvas px-2 py-0.5 text-[11px] font-semibold text-[#159D98] hover:bg-canvas-subtle"
                                >
                                  Set Active
                                </button>
                              )}
                            </div>
                          </div>

                          <div className="mt-1.5 grid grid-cols-1 gap-1 text-[11px] text-ink-secondary sm:grid-cols-3">
                            <span>Started: {formatTs(stage.started_at)}</span>
                            <span>Completed: {formatTs(stage.completed_at)}</span>
                            <span>Staff: {stage.responsible_staff || 'Care Coordinator'}</span>
                          </div>
                          {stage.patient_visible_progress && (
                            <p className="mt-1 text-[11px] text-[#0E7470] dark:text-[#5EEAD4]">
                              Patient view: {stage.patient_visible_progress}
                            </p>
                          )}
                          {stage.notes && <p className="mt-1 text-xs text-ink-secondary">{stage.notes}</p>}
                        </div>
                      </div>
                    ))}
                  </div>

                  {/* Status History Audit Trail */}
                  {selectedJourney.statusHistory && selectedJourney.statusHistory.length > 0 && (
                    <div className="border-t border-line pt-4">
                      <h3 className="text-xs font-bold uppercase tracking-wider text-ink-secondary">
                        Stage Transition History
                      </h3>
                      <div className="mt-2 max-h-48 space-y-1.5 overflow-y-auto">
                        {selectedJourney.statusHistory.map((ev, idx) => (
                          <div
                            key={ev.id || idx}
                            className="flex items-center justify-between rounded-lg border border-line bg-canvas px-3 py-2 text-[11px]"
                          >
                            <div>
                              <span className="font-semibold text-ink-primary">{ev.stage}</span>
                              <span className="mx-1.5 text-ink-muted">·</span>
                              <span className="text-ink-secondary">{ev.description}</span>
                            </div>
                            <span className="shrink-0 text-ink-muted">
                              {ev.responsible_staff || 'System'} · {formatTs(ev.timestamp)}
                            </span>
                          </div>
                        ))}
                      </div>
                    </div>
                  )}
                </div>
              ) : (
                <EmptyState
                  icon={Activity}
                  title="Select a patient journey"
                  description="Choose a patient on the left to inspect all 12 workflow stages."
                />
              )}
            </div>
          </div>
        </>
      )}

      {/* TAB 2: SMART HOSPITAL CHECK-IN & QUEUE MANAGEMENT */}
      {activeTab === 'checkin_queue' && (
        <div className="space-y-6">
          {/* Smart Check-In Search & Verification */}
          <div className="surface-card space-y-4 p-5">
            <div className="flex flex-col gap-3 sm:flex-row sm:items-center sm:justify-between">
              <div>
                <h2 className="text-sm font-bold text-ink-primary">Smart Digital Hospital Check-In</h2>
                <p className="text-xs text-ink-secondary">
                  Search confirmed appointments by patient name, mobile number, MRN, or appointment ID. Duplicate check-ins are prevented automatically.
                </p>
              </div>
              <div className="relative w-full sm:w-80">
                <Search className="pointer-events-none absolute left-3 top-1/2 h-4 w-4 -translate-y-1/2 text-ink-muted" />
                <input
                  type="text"
                  value={checkinQuery}
                  onChange={(e) => setCheckinQuery(e.target.value)}
                  placeholder="Name, phone, MRN, or Appointment ID..."
                  className="h-9 w-full rounded-lg border border-line bg-canvas pl-9 pr-3 text-xs text-ink-primary focus:border-[#159D98] focus:outline-none"
                />
              </div>
            </div>

            <div className="grid grid-cols-1 gap-3 md:grid-cols-3">
              <div>
                <label className="block text-[11px] font-semibold text-ink-secondary">
                  Queue Priority {canEscalatePriority ? '(Staff Authorized)' : '(Normal only for role)'}
                </label>
                <select
                  value={priorityChoice}
                  onChange={(e) => setPriorityChoice(e.target.value as 'Normal' | 'Urgent' | 'Emergency')}
                  disabled={!canEscalatePriority}
                  className="mt-1 h-8 w-full rounded-lg border border-line bg-canvas px-2 text-xs text-ink-primary disabled:opacity-60"
                >
                  <option value="Normal">Normal</option>
                  {canEscalatePriority && <option value="Urgent">Urgent</option>}
                  {canEscalatePriority && <option value="Emergency">Emergency (Priority Triage)</option>}
                </select>
              </div>
              <div>
                <label className="block text-[11px] font-semibold text-ink-secondary">
                  Priority Justification (when Urgent/Emergency)
                </label>
                <input
                  type="text"
                  value={priorityReason}
                  onChange={(e) => setPriorityReason(e.target.value)}
                  placeholder="e.g., Acute chest discomfort triage"
                  className="mt-1 h-8 w-full rounded-lg border border-line bg-canvas px-2.5 text-xs text-ink-primary"
                />
              </div>
              <div>
                <label className="block text-[11px] font-semibold text-ink-secondary">
                  Check-In Arrival Notes
                </label>
                <input
                  type="text"
                  value={checkinNotes}
                  onChange={(e) => setCheckinNotes(e.target.value)}
                  placeholder="Optional front-desk notes"
                  className="mt-1 h-8 w-full rounded-lg border border-line bg-canvas px-2.5 text-xs text-ink-primary"
                />
              </div>
            </div>

            <div className="overflow-x-auto rounded-xl border border-line">
              <table className="w-full text-left text-xs">
                <thead className="border-b border-line bg-canvas-subtle text-[11px] font-semibold uppercase tracking-wider text-ink-secondary">
                  <tr>
                    <th className="px-3 py-2.5">Patient / MRN</th>
                    <th className="px-3 py-2.5">Doctor & Dept</th>
                    <th className="px-3 py-2.5">Schedule</th>
                    <th className="px-3 py-2.5">Status</th>
                    <th className="px-3 py-2.5 text-right">Action</th>
                  </tr>
                </thead>
                <tbody className="divide-y divide-line">
                  {candidates.length === 0 ? (
                    <tr>
                      <td colSpan={5} className="px-3 py-6 text-center text-ink-secondary">
                        No matching appointments found.
                      </td>
                    </tr>
                  ) : (
                    candidates.slice(0, 8).map((apt) => {
                      const already = Boolean(apt.already_checked_in);
                      const aptStatus = String(apt.appointment_status || '');
                      return (
                        <tr key={String(apt.id)} className="hover:bg-canvas-subtle/40">
                          <td className="px-3 py-2.5">
                            <p className="font-semibold text-ink-primary">{String(apt.patient_name || '')}</p>
                            <p className="text-[11px] text-ink-secondary">
                              {String(apt.mrn || '')} · {String(apt.phone || '')}
                            </p>
                          </td>
                          <td className="px-3 py-2.5">
                            <p className="font-medium text-ink-primary">{String(apt.doctor_name || '')}</p>
                            <p className="text-[11px] text-ink-secondary">
                              {String(apt.department_name || '')} · {String(apt.room || '')}
                            </p>
                          </td>
                          <td className="px-3 py-2.5 tabular-nums-clinical">
                            <p className="font-medium text-ink-primary">{String(apt.appointment_date || '')}</p>
                            <p className="text-[11px] text-ink-secondary">{String(apt.appointment_time || '')}</p>
                          </td>
                          <td className="px-3 py-2.5">
                            <Badge variant={already ? 'success' : 'teal'}>
                              {already ? 'Checked In' : aptStatus}
                            </Badge>
                          </td>
                          <td className="px-3 py-2.5 text-right">
                            <button
                              type="button"
                              onClick={() =>
                                void handleCheckInCandidate(String(apt.id), String(apt.patient_name || 'Patient'))
                              }
                              disabled={already || aptStatus === 'completed' || aptStatus === 'cancelled'}
                              className="inline-flex items-center gap-1 rounded-lg bg-[#159D98] px-3 py-1.5 text-[11px] font-semibold text-white hover:bg-[#11837F] disabled:cursor-not-allowed disabled:opacity-45"
                            >
                              <ClipboardCheck className="h-3.5 w-3.5" />
                              {already ? 'Already Checked In' : 'Check In Patient'}
                            </button>
                          </td>
                        </tr>
                      );
                    })
                  )}
                </tbody>
              </table>
            </div>
          </div>

          {/* Doctor Serving Desk Banners + Call Next Patient */}
          <div className="grid grid-cols-1 gap-4 md:grid-cols-2 lg:grid-cols-3">
            {queueServingDoctors.map(({ doctor, serving, waitingCount }) => (
              <div key={doctor.id} className="surface-card flex flex-col justify-between p-4">
                <div>
                  <div className="flex items-start justify-between gap-2">
                    <div>
                      <p className="text-xs font-bold text-ink-primary">{doctor.name}</p>
                      <p className="text-[11px] text-ink-secondary">
                        {doctor.departmentName} · {doctor.room}
                      </p>
                    </div>
                    <Badge variant={waitingCount > 0 ? 'amber' : 'neutral'}>{waitingCount} Waiting</Badge>
                  </div>
                  <div className="mt-3 rounded-lg border border-line bg-canvas-subtle/60 px-3 py-2">
                    <p className="text-[10px] font-semibold uppercase tracking-wider text-ink-muted">
                      Now Serving
                    </p>
                    {serving ? (
                      <p className="mt-0.5 text-sm font-bold text-[#159D98]">
                        Token {String(serving.token_number)} · {String(serving.patient_name)}
                      </p>
                    ) : (
                      <p className="mt-0.5 text-xs text-ink-secondary">No active patient</p>
                    )}
                  </div>
                </div>
                <button
                  type="button"
                  disabled={waitingCount === 0}
                  onClick={() => void handleCallNext(doctor.id, doctor.name)}
                  className="mt-3 inline-flex w-full items-center justify-center gap-1.5 rounded-lg bg-[#142C45] px-3 py-1.5 text-xs font-semibold text-white hover:bg-[#203D58] disabled:cursor-not-allowed disabled:opacity-40"
                >
                  <Stethoscope className="h-3.5 w-3.5" />
                  Call Next Patient
                </button>
              </div>
            ))}
          </div>

          {/* Live Doctor / Department Queue Table */}
          <div className="surface-card space-y-4 p-5">
            <div className="flex flex-col gap-3 sm:flex-row sm:items-center sm:justify-between">
              <div>
                <h3 className="text-sm font-bold text-ink-primary">Live Department & Doctor Queue</h3>
                <p className="text-[11px] text-amber-700 dark:text-amber-300">
                  Wait times displayed are real-time estimates based on active queue length and average consultation duration — not a clinical guarantee.
                </p>
              </div>
              <div className="flex flex-wrap gap-2">
                <select
                  value={deptFilter}
                  onChange={(e) => setDeptFilter(e.target.value)}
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
                  value={docFilter}
                  onChange={(e) => setDocFilter(e.target.value)}
                  className="h-8 rounded-lg border border-line bg-canvas px-2 text-xs text-ink-primary"
                >
                  <option value="">All Doctors</option>
                  {doctors.map((d) => (
                    <option key={d.id} value={d.id}>
                      {d.name}
                    </option>
                  ))}
                </select>
              </div>
            </div>

            <div className="overflow-x-auto rounded-xl border border-line">
              <table className="w-full text-left text-xs">
                <thead className="border-b border-line bg-canvas-subtle text-[11px] font-semibold uppercase tracking-wider text-ink-secondary">
                  <tr>
                    <th className="px-3 py-2.5">Token</th>
                    <th className="px-3 py-2.5">Patient</th>
                    <th className="px-3 py-2.5">Doctor / Room</th>
                    <th className="px-3 py-2.5">Priority</th>
                    <th className="px-3 py-2.5">Queue Position & Est. Wait</th>
                    <th className="px-3 py-2.5">Status</th>
                    <th className="px-3 py-2.5 text-right">Actions</th>
                  </tr>
                </thead>
                <tbody className="divide-y divide-line">
                  {queues.length === 0 ? (
                    <tr>
                      <td colSpan={7} className="px-3 py-6 text-center text-ink-secondary">
                        No queue entries match the current filter.
                      </td>
                    </tr>
                  ) : (
                    queues.map((q) => {
                      const qStatus = String(q.queue_status || '');
                      const qId = String(q.id || '');
                      const priority = String(q.priority_level || 'Normal');
                      const pos = q.queue_position;
                      const est = Number(q.estimated_wait_minutes || 0);

                      return (
                        <React.Fragment key={qId}>
                          <tr className="hover:bg-canvas-subtle/40">
                            <td className="px-3 py-2.5 font-bold text-[#142C45] dark:text-[#5EEAD4]">
                              {String(q.token_number || '')}
                            </td>
                            <td className="px-3 py-2.5">
                              <p className="font-semibold text-ink-primary">{String(q.patient_name || '')}</p>
                              <p className="text-[11px] text-ink-secondary">{String(q.mrn || '')}</p>
                            </td>
                            <td className="px-3 py-2.5">
                              <p className="font-medium text-ink-primary">{String(q.doctor_name || '')}</p>
                              <p className="text-[11px] text-ink-secondary">
                                {String(q.department_name || '')} · {String(q.room || '')}
                              </p>
                            </td>
                            <td className="px-3 py-2.5">
                              <Badge
                                variant={
                                  priority === 'Emergency'
                                    ? 'emergency'
                                    : priority === 'Urgent'
                                    ? 'amber'
                                    : 'neutral'
                                }
                              >
                                {priority}
                              </Badge>
                            </td>
                            <td className="px-3 py-2.5 tabular-nums-clinical">
                              {pos ? (
                                <>
                                  <span className="font-semibold text-ink-primary">
                                    #{String(pos)} ({String(q.patients_ahead || 0)} ahead)
                                  </span>
                                  <p className="text-[11px] text-ink-secondary">Est. ~{est} min wait</p>
                                </>
                              ) : (
                                <span className="text-ink-secondary">
                                  {qStatus === 'in_consultation' ? 'In room now' : 'Queue finished'}
                                </span>
                              )}
                            </td>
                            <td className="px-3 py-2.5">
                              <Badge
                                variant={
                                  qStatus === 'completed'
                                    ? 'success'
                                    : qStatus === 'in_consultation' || qStatus === 'called'
                                    ? 'teal'
                                    : qStatus === 'no_show'
                                    ? 'emergency'
                                    : 'amber'
                                }
                              >
                                {qStatus.replace(/_/g, ' ')}
                              </Badge>
                            </td>
                            <td className="px-3 py-2.5 text-right">
                              <div className="flex flex-wrap justify-end gap-1.5">
                                {(qStatus === 'waiting' || qStatus === 'called') && (
                                  <button
                                    type="button"
                                    onClick={() => void handleQueueStatus(qId, 'in_consultation')}
                                    className="rounded bg-[#159D98] px-2 py-1 text-[11px] font-semibold text-white hover:bg-[#11837F]"
                                  >
                                    Start Consult
                                  </button>
                                )}
                                {qStatus === 'in_consultation' && (
                                  <button
                                    type="button"
                                    onClick={() => void handleQueueStatus(qId, 'completed')}
                                    className="rounded bg-[#142C45] px-2 py-1 text-[11px] font-semibold text-white hover:bg-[#203D58]"
                                  >
                                    Complete
                                  </button>
                                )}
                                {qStatus === 'waiting' && (
                                  <button
                                    type="button"
                                    onClick={() => void handleQueueStatus(qId, 'no_show')}
                                    className="rounded border border-line px-2 py-1 text-[11px] font-semibold text-ink-secondary hover:bg-canvas-subtle"
                                  >
                                    No-Show
                                  </button>
                                )}
                                {(qStatus === 'waiting' || qStatus === 'called') && (
                                  <button
                                    type="button"
                                    onClick={() => {
                                      setReassignQueueId(reassignQueueId === qId ? null : qId);
                                      setReassignDocId(String(q.doctor_id || doctors[0]?.id || ''));
                                      setReassignPriority((q.priority_level as 'Normal' | 'Urgent' | 'Emergency') || 'Normal');
                                    }}
                                    className="rounded border border-line px-2 py-1 text-[11px] font-semibold text-ink-primary hover:bg-canvas-subtle"
                                  >
                                    Reassign
                                  </button>
                                )}
                              </div>
                            </td>
                          </tr>
                          {reassignQueueId === qId && (
                            <tr className="bg-canvas-subtle/60">
                              <td colSpan={7} className="px-3 py-3">
                                <div className="flex flex-wrap items-end gap-2">
                                  <div>
                                    <label className="block text-[10px] font-semibold text-ink-secondary">
                                      Target Doctor
                                    </label>
                                    <select
                                      value={reassignDocId}
                                      onChange={(e) => setReassignDocId(e.target.value)}
                                      className="mt-0.5 h-8 rounded-lg border border-line bg-canvas px-2 text-xs"
                                    >
                                      {doctors.map((d) => (
                                        <option key={d.id} value={d.id}>
                                          {d.name} ({d.departmentName})
                                        </option>
                                      ))}
                                    </select>
                                  </div>
                                  <div>
                                    <label className="block text-[10px] font-semibold text-ink-secondary">
                                      Priority Level
                                    </label>
                                    <select
                                      value={reassignPriority}
                                      onChange={(e) =>
                                        setReassignPriority(e.target.value as 'Normal' | 'Urgent' | 'Emergency')
                                      }
                                      className="mt-0.5 h-8 rounded-lg border border-line bg-canvas px-2 text-xs"
                                    >
                                      <option value="Normal">Normal</option>
                                      <option value="Urgent">Urgent</option>
                                      <option value="Emergency">Emergency</option>
                                    </select>
                                  </div>
                                  <div className="flex-1 min-w-[160px]">
                                    <label className="block text-[10px] font-semibold text-ink-secondary">
                                      Reason
                                    </label>
                                    <input
                                      type="text"
                                      value={reassignReason}
                                      onChange={(e) => setReassignReason(e.target.value)}
                                      placeholder="Clinical or balancing reason..."
                                      className="mt-0.5 h-8 w-full rounded-lg border border-line bg-canvas px-2 text-xs"
                                    />
                                  </div>
                                  <button
                                    type="button"
                                    onClick={() => void handleReassignQueue(qId)}
                                    className="h-8 rounded-lg bg-[#159D98] px-3 text-xs font-semibold text-white"
                                  >
                                    Confirm Reassign
                                  </button>
                                </div>
                              </td>
                            </tr>
                          )}
                        </React.Fragment>
                      );
                    })
                  )}
                </tbody>
              </table>
            </div>

            {/* Recent Check-Ins with Receptionist Correction */}
            <div className="border-t border-line pt-4">
              <h4 className="text-xs font-bold uppercase tracking-wider text-ink-secondary">
                Recent Digital Check-Ins (Receptionist Corrections)
              </h4>
              <div className="mt-2 space-y-2">
                {checkins.slice(0, 6).map((chk) => {
                  const cid = String(chk.id || '');
                  return (
                    <div
                      key={cid}
                      className="flex flex-wrap items-center justify-between gap-2 rounded-lg border border-line bg-canvas px-3 py-2 text-xs"
                    >
                      <div>
                        <span className="font-semibold text-ink-primary">{String(chk.patient_name || '')}</span>
                        <span className="mx-1.5 text-ink-muted">·</span>
                        <span className="text-ink-secondary">
                          {String(chk.doctor_name || '')} ({String(chk.department_name || '')})
                        </span>
                        <span className="mx-1.5 text-ink-muted">·</span>
                        <span className="text-[11px] text-ink-muted">{formatTs(String(chk.arrival_time || ''))}</span>
                      </div>
                      <div className="flex items-center gap-2">
                        <Badge variant="success">{String(chk.checkin_status || 'Checked In')}</Badge>
                        <button
                          type="button"
                          onClick={() => {
                            setEditingCheckinId(editingCheckinId === cid ? null : cid);
                            setCorrectDocId(String(chk.doctor_id || ''));
                            setCorrectNotes(String(chk.notes || ''));
                          }}
                          className="rounded border border-line px-2 py-0.5 text-[11px] font-semibold text-ink-primary hover:bg-canvas-subtle"
                        >
                          Correct
                        </button>
                      </div>
                      {editingCheckinId === cid && (
                        <div className="mt-2 flex w-full flex-wrap items-center gap-2 border-t border-line pt-2">
                          <select
                            value={correctDocId}
                            onChange={(e) => setCorrectDocId(e.target.value)}
                            className="h-8 rounded-lg border border-line bg-canvas px-2 text-xs"
                          >
                            {doctors.map((d) => (
                              <option key={d.id} value={d.id}>
                                {d.name}
                              </option>
                            ))}
                          </select>
                          <input
                            type="text"
                            value={correctNotes}
                            onChange={(e) => setCorrectNotes(e.target.value)}
                            placeholder="Correction notes..."
                            className="h-8 flex-1 rounded-lg border border-line bg-canvas px-2 text-xs"
                          />
                          <button
                            type="button"
                            onClick={() => void handleSaveCheckinCorrection(cid)}
                            className="h-8 rounded-lg bg-[#142C45] px-3 text-xs font-semibold text-white"
                          >
                            Save Correction
                          </button>
                        </div>
                      )}
                    </div>
                  );
                })}
              </div>
            </div>
          </div>
        </div>
      )}

      {/* TAB 3: BILLING & LAB REPORTS TRACKING */}
      {activeTab === 'billing_reports' && (
        <div className="grid grid-cols-1 gap-6 xl:grid-cols-2">
          {/* Billing Panel */}
          <div className="surface-card space-y-4 p-5">
            <div>
              <h2 className="text-sm font-bold text-ink-primary">Hospital Billing Status Management</h2>
              <p className="text-xs text-ink-secondary">
                Administrative billing tracking across 8 statuses. No sensitive cardholder numbers or CVV are stored.
              </p>
            </div>

            <form onSubmit={(e) => void handleCreateBill(e)} className="grid grid-cols-2 gap-2.5 rounded-xl border border-line bg-canvas-subtle/50 p-3">
              <div className="col-span-2 sm:col-span-1">
                <label className="block text-[10px] font-semibold text-ink-secondary">Patient</label>
                <select
                  value={newBillPatientId}
                  onChange={(e) => setNewBillPatientId(e.target.value)}
                  className="mt-0.5 h-8 w-full rounded-lg border border-line bg-canvas px-2 text-xs"
                >
                  {patients.map((p) => (
                    <option key={p.id} value={p.id}>
                      {p.fullName} ({p.mrn})
                    </option>
                  ))}
                </select>
              </div>
              <div className="col-span-2 sm:col-span-1">
                <label className="block text-[10px] font-semibold text-ink-secondary">Billing Status</label>
                <select
                  value={newBillStatus}
                  onChange={(e) => setNewBillStatus(e.target.value)}
                  className="mt-0.5 h-8 w-full rounded-lg border border-line bg-canvas px-2 text-xs"
                >
                  {BILLING_STATUSES.map((st) => (
                    <option key={st} value={st}>
                      {st}
                    </option>
                  ))}
                </select>
              </div>
              <div>
                <label className="block text-[10px] font-semibold text-ink-secondary">Total Amount (INR)</label>
                <input
                  type="number"
                  min="0"
                  value={newBillTotal}
                  onChange={(e) => setNewBillTotal(e.target.value)}
                  className="mt-0.5 h-8 w-full rounded-lg border border-line bg-canvas px-2 text-xs"
                />
              </div>
              <div>
                <label className="block text-[10px] font-semibold text-ink-secondary">Amount Paid (INR)</label>
                <input
                  type="number"
                  min="0"
                  value={newBillPaid}
                  onChange={(e) => setNewBillPaid(e.target.value)}
                  className="mt-0.5 h-8 w-full rounded-lg border border-line bg-canvas px-2 text-xs"
                />
              </div>
              <input
                type="text"
                value={newBillTxnRef}
                onChange={(e) => setNewBillTxnRef(e.target.value)}
                placeholder="Transaction Reference (e.g., TXN-9981)"
                className="h-8 rounded-lg border border-line bg-canvas px-2 text-xs"
              />
              <button
                type="submit"
                className="h-8 rounded-lg bg-[#159D98] px-3 text-xs font-semibold text-white hover:bg-[#11837F]"
              >
                Create Invoice
              </button>
            </form>

            <div className="space-y-2.5">
              {bills.map((bill) => {
                const bid = String(bill.id || '');
                const st = String(bill.payment_status || '');
                return (
                  <div key={bid} className="rounded-xl border border-line bg-canvas p-3.5 text-xs">
                    <div className="flex flex-wrap items-start justify-between gap-2">
                      <div>
                        <p className="font-bold text-ink-primary">
                          {String(bill.bill_code || bid)} · {String(bill.patient_name || '')}
                        </p>
                        <p className="text-[11px] text-ink-secondary">
                          {String(bill.mrn || '')} · Ref: {String(bill.transaction_reference || 'N/A')}
                        </p>
                      </div>
                      <Badge
                        variant={
                          st === 'Paid' || st === 'Refund Completed'
                            ? 'success'
                            : st === 'Payment Failed'
                            ? 'emergency'
                            : st === 'Partially Paid' || st === 'Refund Initiated'
                            ? 'amber'
                            : 'teal'
                        }
                      >
                        {st}
                      </Badge>
                    </div>
                    <div className="mt-2 grid grid-cols-3 gap-2 rounded-lg bg-canvas-subtle/60 px-2.5 py-2 text-[11px] tabular-nums-clinical">
                      <span>Total: ₹{String(bill.total_amount ?? 0)}</span>
                      <span>Paid: ₹{String(bill.amount_paid ?? 0)}</span>
                      <span className="font-bold text-ink-primary">Due: ₹{String(bill.outstanding_amount ?? 0)}</span>
                    </div>
                    <div className="mt-2 flex items-center justify-between">
                      <span className="text-[10px] text-ink-muted">Updated {formatTs(String(bill.updated_at || ''))}</span>
                      <button
                        type="button"
                        onClick={() => {
                          setEditBillId(editBillId === bid ? null : bid);
                          setEditBillStatus(st);
                          setEditBillPaid(String(bill.amount_paid ?? 0));
                          setEditBillTxnRef(String(bill.transaction_reference || ''));
                        }}
                        className="rounded border border-line px-2 py-0.5 text-[11px] font-semibold text-ink-primary hover:bg-canvas-subtle"
                      >
                        Update Status
                      </button>
                    </div>
                    {editBillId === bid && (
                      <div className="mt-2 grid grid-cols-2 gap-2 border-t border-line pt-2">
                        <select
                          value={editBillStatus}
                          onChange={(e) => setEditBillStatus(e.target.value)}
                          className="h-8 rounded-lg border border-line bg-canvas px-2 text-xs"
                        >
                          {BILLING_STATUSES.map((s) => (
                            <option key={s} value={s}>
                              {s}
                            </option>
                          ))}
                        </select>
                        <input
                          type="number"
                          value={editBillPaid}
                          onChange={(e) => setEditBillPaid(e.target.value)}
                          placeholder="Amount paid"
                          className="h-8 rounded-lg border border-line bg-canvas px-2 text-xs"
                        />
                        <input
                          type="text"
                          value={editBillTxnRef}
                          onChange={(e) => setEditBillTxnRef(e.target.value)}
                          placeholder="Txn ref"
                          className="h-8 rounded-lg border border-line bg-canvas px-2 text-xs"
                        />
                        <button
                          type="button"
                          onClick={() => void handleUpdateBill(bid)}
                          className="h-8 rounded-lg bg-[#142C45] px-3 text-xs font-semibold text-white"
                        >
                          Save Payment Status
                        </button>
                      </div>
                    )}
                  </div>
                );
              })}
            </div>
          </div>

          {/* Reports & Diagnostic Tracking Panel */}
          <div className="surface-card space-y-4 p-5">
            <div>
              <h2 className="text-sm font-bold text-ink-primary">Lab & Diagnostic Reports Tracking</h2>
              <p className="text-xs text-ink-secondary">
                Tracks administrative report availability across 6 stages. Clinical findings are never interpreted automatically.
              </p>
            </div>

            <form onSubmit={(e) => void handleCreateReport(e)} className="grid grid-cols-2 gap-2.5 rounded-xl border border-line bg-canvas-subtle/50 p-3">
              <div className="col-span-2 sm:col-span-1">
                <label className="block text-[10px] font-semibold text-ink-secondary">Patient</label>
                <select
                  value={newRepPatientId}
                  onChange={(e) => setNewRepPatientId(e.target.value)}
                  className="mt-0.5 h-8 w-full rounded-lg border border-line bg-canvas px-2 text-xs"
                >
                  {patients.map((p) => (
                    <option key={p.id} value={p.id}>
                      {p.fullName} ({p.mrn})
                    </option>
                  ))}
                </select>
              </div>
              <div className="col-span-2 sm:col-span-1">
                <label className="block text-[10px] font-semibold text-ink-secondary">Stage</label>
                <select
                  value={newRepStatus}
                  onChange={(e) => setNewRepStatus(e.target.value)}
                  className="mt-0.5 h-8 w-full rounded-lg border border-line bg-canvas px-2 text-xs"
                >
                  {REPORT_STATUSES.map((st) => (
                    <option key={st} value={st}>
                      {st}
                    </option>
                  ))}
                </select>
              </div>
              <input
                type="text"
                required
                value={newRepTestName}
                onChange={(e) => setNewRepTestName(e.target.value)}
                placeholder="Diagnostic test name (e.g., 12-Lead ECG)"
                className="h-8 rounded-lg border border-line bg-canvas px-2 text-xs"
              />
              <button
                type="submit"
                className="h-8 rounded-lg bg-[#142C45] px-3 text-xs font-semibold text-white hover:bg-[#203D58]"
              >
                Log Lab Request
              </button>
            </form>

            <div className="space-y-2.5">
              {reports.map((rep) => {
                const rid = String(rep.id || '');
                const st = String(rep.report_status || '');
                return (
                  <div key={rid} className="rounded-xl border border-line bg-canvas p-3.5 text-xs">
                    <div className="flex flex-wrap items-start justify-between gap-2">
                      <div>
                        <p className="flex items-center gap-1.5 font-bold text-ink-primary">
                          <FlaskConical className="h-3.5 w-3.5 text-[#159D98]" />
                          {String(rep.test_name || '')}
                        </p>
                        <p className="text-[11px] text-ink-secondary">
                          {String(rep.patient_name || '')} ({String(rep.mrn || '')})
                        </p>
                      </div>
                      <div className="flex items-center gap-1.5">
                        {Boolean(rep.confidential) && <Badge variant="neutral">Confidential</Badge>}
                        <Badge
                          variant={
                            st === 'Report Ready' || st === 'Report Delivered'
                              ? 'success'
                              : st === 'Processing' || st === 'Sample Collected'
                              ? 'teal'
                              : 'amber'
                          }
                        >
                          {st}
                        </Badge>
                      </div>
                    </div>
                    {Boolean(rep.document_name) && (
                      <div className="mt-2 flex flex-wrap items-center gap-2">
                        <p className="inline-flex items-center gap-1 rounded bg-canvas-subtle px-2 py-1 text-[11px] font-medium text-ink-primary">
                          <FileText className="h-3 w-3 text-[#159D98]" />
                          {String(rep.document_name)}
                        </p>
                        {Boolean(rep.storage_path) && (
                          <button
                            type="button"
                            onClick={() => void handleDownloadReport(rid)}
                            className="inline-flex items-center gap-1 rounded border border-[#159D98]/40 bg-[#E7F5F2]/60 px-2 py-0.5 text-[11px] font-semibold text-[#0E7470] hover:bg-[#E7F5F2]"
                          >
                            <Download className="h-3 w-3" />
                            Secure Download
                          </button>
                        )}
                      </div>
                    )}
                    <div className="mt-2 flex items-center justify-between">
                      <span className="text-[10px] text-ink-muted">
                        Requested {formatTs(String(rep.requested_at || rep.created_at || ''))}
                      </span>
                      <button
                        type="button"
                        onClick={() => {
                          setEditRepId(editRepId === rid ? null : rid);
                          setEditRepStatus(st);
                          setEditRepDocName(String(rep.document_name || ''));
                          setEditRepNotes(String(rep.notes || ''));
                          setEditRepFile(null);
                        }}
                        className="rounded border border-line px-2 py-0.5 text-[11px] font-semibold text-ink-primary hover:bg-canvas-subtle"
                      >
                        Update / Upload
                      </button>
                    </div>
                    {editRepId === rid && (
                      <div className="mt-2 space-y-2 border-t border-line pt-2">
                        <div className="grid grid-cols-2 gap-2">
                          <select
                            value={editRepStatus}
                            onChange={(e) => setEditRepStatus(e.target.value)}
                            className="h-8 rounded-lg border border-line bg-canvas px-2 text-xs"
                          >
                            {REPORT_STATUSES.map((s) => (
                              <option key={s} value={s}>
                                {s}
                              </option>
                            ))}
                          </select>
                          <label className="flex h-8 cursor-pointer items-center justify-center gap-1.5 rounded-lg border border-dashed border-[#159D98] bg-[#E7F5F2]/60 px-2 text-[11px] font-semibold text-[#0E7470]">
                            <Upload className="h-3.5 w-3.5" />
                            <span className="truncate">{editRepFile?.name || editRepDocName || 'Attach Report File'}</span>
                            <input
                              type="file"
                              accept=".pdf,.png,.jpg,.jpeg,.txt"
                              className="hidden"
                              onChange={(e) => {
                                const f = e.target.files?.[0];
                                if (f) {
                                  setEditRepFile(f);
                                  setEditRepDocName(f.name);
                                }
                              }}
                            />
                          </label>
                        </div>
                        <div className="flex gap-2">
                          <input
                            type="text"
                            value={editRepNotes}
                            onChange={(e) => setEditRepNotes(e.target.value)}
                            placeholder="Staff administrative notes..."
                            className="h-8 flex-1 rounded-lg border border-line bg-canvas px-2 text-xs"
                          />
                          <button
                            type="button"
                            onClick={() => void handleUpdateReport(rid)}
                            className="h-8 rounded-lg bg-[#159D98] px-3 text-xs font-semibold text-white"
                          >
                            Save Report
                          </button>
                        </div>
                      </div>
                    )}
                  </div>
                );
              })}
            </div>
          </div>
        </div>
      )}

      {/* TAB 4: FOLLOW-UP COORDINATION */}
      {activeTab === 'followups' && (
        <div className="grid grid-cols-1 gap-6 xl:grid-cols-12">
          <form onSubmit={(e) => void handleScheduleFollowup(e)} className="surface-card space-y-3 p-5 xl:col-span-4">
            <h2 className="text-sm font-bold text-ink-primary">Schedule Follow-Up Visit</h2>
            <p className="text-xs text-ink-secondary">
              Creates a Follow-Up appointment inside the primary booking table with double-booking validation.
            </p>
            <div>
              <label className="block text-[11px] font-semibold text-ink-secondary">Patient</label>
              <select
                value={fuPatientId}
                onChange={(e) => setFuPatientId(e.target.value)}
                className="mt-1 h-9 w-full rounded-lg border border-line bg-canvas px-2.5 text-xs"
              >
                {patients.map((p) => (
                  <option key={p.id} value={p.id}>
                    {p.fullName} ({p.mrn})
                  </option>
                ))}
              </select>
            </div>
            <div>
              <label className="block text-[11px] font-semibold text-ink-secondary">Consulting Doctor</label>
              <select
                value={fuDoctorId}
                onChange={(e) => setFuDoctorId(e.target.value)}
                className="mt-1 h-9 w-full rounded-lg border border-line bg-canvas px-2.5 text-xs"
              >
                {doctors.map((d) => (
                  <option key={d.id} value={d.id}>
                    {d.name} ({d.departmentName})
                  </option>
                ))}
              </select>
            </div>
            <div className="grid grid-cols-2 gap-2.5">
              <div>
                <label className="block text-[11px] font-semibold text-ink-secondary">Follow-Up Date</label>
                <input
                  type="date"
                  value={fuDate}
                  onChange={(e) => setFuDate(e.target.value)}
                  className="mt-1 h-9 w-full rounded-lg border border-line bg-canvas px-2 text-xs"
                />
              </div>
              <div>
                <label className="block text-[11px] font-semibold text-ink-secondary">Time Slot</label>
                <select
                  value={fuTime}
                  onChange={(e) => setFuTime(e.target.value)}
                  className="mt-1 h-9 w-full rounded-lg border border-line bg-canvas px-2 text-xs"
                >
                  {[
                    '08:00 AM',
                    '09:00 AM',
                    '10:30 AM',
                    '11:30 AM',
                    '02:00 PM',
                    '03:30 PM',
                    '04:30 PM',
                    '05:30 PM',
                    '06:30 PM',
                    '07:30 PM',
                    '08:00 PM',
                  ].map((t) => (
                    <option key={t} value={t}>
                      {t}
                    </option>
                  ))}
                </select>
              </div>
            </div>
            <div>
              <label className="block text-[11px] font-semibold text-ink-secondary">Care Notes</label>
              <textarea
                rows={2}
                value={fuNotes}
                onChange={(e) => setFuNotes(e.target.value)}
                className="mt-1 w-full rounded-lg border border-line bg-canvas p-2 text-xs"
              />
            </div>
            <button
              type="submit"
              className="w-full rounded-lg bg-[#159D98] py-2 text-xs font-semibold text-white hover:bg-[#11837F]"
            >
              Book Follow-Up Appointment
            </button>
          </form>

          <div className="surface-card space-y-4 p-5 xl:col-span-8">
            <div className="flex flex-wrap items-center justify-between gap-2">
              <h2 className="text-sm font-bold text-ink-primary">Follow-Up Care Tracker</h2>
              <div className="flex flex-wrap gap-1.5">
                {(['All', 'Upcoming', 'Overdue', 'Completed'] as const).map((cat) => (
                  <button
                    key={cat}
                    type="button"
                    onClick={() => setFuFilter(cat)}
                    className={`rounded-lg px-3 py-1 text-xs font-semibold ${
                      fuFilter === cat
                        ? 'bg-[#142C45] text-white'
                        : 'border border-line bg-canvas-subtle text-ink-secondary'
                    }`}
                  >
                    {cat}
                  </button>
                ))}
              </div>
            </div>

            <div className="space-y-2.5">
              {filteredFollowups.length === 0 ? (
                <EmptyState
                  icon={CalendarClock}
                  title="No follow-up visits in this category"
                  description="Schedule a follow-up on the left or choose another filter."
                />
              ) : (
                filteredFollowups.map((f) => {
                  const cat = String(f.followup_category || 'Upcoming');
                  return (
                    <div key={String(f.id)} className="flex flex-wrap items-center justify-between gap-3 rounded-xl border border-line bg-canvas px-4 py-3 text-xs">
                      <div>
                        <p className="font-bold text-ink-primary">
                          {String(f.patient_name || '')} ({String(f.mrn || '')})
                        </p>
                        <p className="text-[11px] text-ink-secondary">
                          {String(f.doctor_name || '')} · {String(f.department_name || '')} ·{' '}
                          {String(f.appointment_date || '')} at {String(f.appointment_time || '')}
                        </p>
                        {Boolean(f.notes) && <p className="mt-1 text-[11px] text-ink-muted">{String(f.notes)}</p>}
                      </div>
                      <div className="flex items-center gap-2">
                        <Badge
                          variant={
                            cat === 'Completed' ? 'success' : cat === 'Overdue' ? 'emergency' : 'teal'
                          }
                        >
                          {cat}
                        </Badge>
                      </div>
                    </div>
                  );
                })
              )}
            </div>
          </div>
        </div>
      )}

      {/* TAB 5: PATIENT JOURNEY DASHBOARD (PATIENT-SCOPED VIEW) */}
      {activeTab === 'patient_view' && (
        <div className="space-y-5">
          <div className="surface-card flex flex-wrap items-center justify-between gap-3 p-4">
            <div>
              <h2 className="text-sm font-bold text-ink-primary">Patient Journey View (Live Self-Service Portal Preview)</h2>
              <p className="text-xs text-ink-secondary">
                Displays patient-visible stages, real-time queue token & wait estimate, billing summary, and report readiness.
              </p>
            </div>
            <div className="flex items-center gap-2">
              <select
                value={portalPatientId}
                onChange={(e) => setPortalPatientId(e.target.value)}
                className="h-9 rounded-lg border border-line bg-canvas px-3 text-xs font-semibold text-ink-primary"
              >
                {patients.map((p) => (
                  <option key={p.id} value={p.id}>
                    {p.fullName} ({p.mrn})
                  </option>
                ))}
              </select>
              <button
                type="button"
                onClick={() => void loadPortal()}
                className="h-9 rounded-lg bg-[#142C45] px-3 text-xs font-semibold text-white"
              >
                Refresh View
              </button>
            </div>
          </div>

          {portalData ? (
            <div className="grid grid-cols-1 gap-5 lg:grid-cols-3">
              {/* Summary + Queue */}
              <div className="surface-card space-y-4 p-5">
                <div>
                  <Badge variant="teal">Patient Profile</Badge>
                  <h3 className="mt-2 text-base font-bold text-ink-primary">
                    {String((portalData.patient as Record<string, unknown>)?.full_name || '')}
                  </h3>
                  <p className="text-xs text-ink-secondary">
                    MRN: {String((portalData.patient as Record<string, unknown>)?.patient_code || '')} ·{' '}
                    {String((portalData.patient as Record<string, unknown>)?.primary_department || '')}
                  </p>
                </div>

                <div className="rounded-xl border border-line bg-canvas-subtle/60 p-3.5">
                  <p className="text-[11px] font-semibold uppercase tracking-wider text-ink-muted">
                    Live Queue & Check-In
                  </p>
                  {portalData.queue ? (
                    <div className="mt-1.5 space-y-1 text-xs">
                      <p className="text-base font-bold text-[#159D98]">
                        Token {String((portalData.queue as Record<string, unknown>).token_number || '')}
                      </p>
                      <p className="text-ink-primary">
                        Status: {String((portalData.queue as Record<string, unknown>).queue_status || '').replace(/_/g, ' ')}
                      </p>
                      {Boolean((portalData.queue as Record<string, unknown>).queue_position) && (
                        <p className="text-ink-secondary">
                          Position #{String((portalData.queue as Record<string, unknown>).queue_position)} · Est.{' '}
                          {String((portalData.queue as Record<string, unknown>).estimated_wait_minutes || 0)} mins wait
                        </p>
                      )}
                      <p className="text-[10px] text-amber-700 dark:text-amber-300">
                        Wait time is an estimate only and may vary with clinical urgency.
                      </p>
                    </div>
                  ) : (
                    <p className="mt-1 text-xs text-ink-secondary">
                      {portalData.checkin ? 'Checked in — awaiting queue assignment' : 'Not checked in at hospital yet'}
                    </p>
                  )}
                </div>

                <div className="rounded-xl border border-line bg-canvas-subtle/60 p-3.5 text-xs">
                  <p className="text-[11px] font-semibold uppercase tracking-wider text-ink-muted">
                    Upcoming Appointment
                  </p>
                  {portalData.upcoming_appointment ? (
                    <div className="mt-1.5 space-y-0.5">
                      <p className="font-semibold text-ink-primary">
                        {String((portalData.upcoming_appointment as Record<string, unknown>).doctor_name || '')}
                      </p>
                      <p className="text-ink-secondary">
                        {String((portalData.upcoming_appointment as Record<string, unknown>).appointment_date || '')} at{' '}
                        {String((portalData.upcoming_appointment as Record<string, unknown>).appointment_time || '')}
                      </p>
                    </div>
                  ) : (
                    <p className="mt-1 text-ink-secondary">No upcoming appointments</p>
                  )}
                </div>
              </div>

              {/* Billing & Reports */}
              <div className="surface-card space-y-4 p-5">
                <h3 className="text-sm font-bold text-ink-primary">Billing & Diagnostic Reports</h3>
                <div className="space-y-2">
                  <p className="text-[11px] font-semibold uppercase tracking-wider text-ink-muted">Billing Records</p>
                  {((portalData.bills as Record<string, unknown>[]) || []).length === 0 ? (
                    <p className="text-xs text-ink-secondary">No billing statements yet.</p>
                  ) : (
                    ((portalData.bills as Record<string, unknown>[]) || []).map((b) => (
                      <div key={String(b.id)} className="flex items-center justify-between rounded-lg border border-line p-2.5 text-xs">
                        <div>
                          <p className="font-semibold text-ink-primary">{String(b.bill_code || b.id)}</p>
                          <p className="text-[11px] text-ink-secondary">Outstanding: ₹{String(b.outstanding_amount ?? 0)}</p>
                        </div>
                        <Badge variant={b.payment_status === 'Paid' ? 'success' : 'amber'}>
                          {String(b.payment_status)}
                        </Badge>
                      </div>
                    ))
                  )}
                </div>

                <div className="space-y-2 border-t border-line pt-3">
                  <div className="flex items-center justify-between">
                    <p className="text-[11px] font-semibold uppercase tracking-wider text-ink-muted">Lab Reports</p>
                    <span className="inline-flex items-center gap-1 text-[10px] text-ink-muted">
                      <AlertTriangle className="h-3 w-3" /> Availability only (ask doctor for results)
                    </span>
                  </div>
                  {((portalData.reports as Record<string, unknown>[]) || []).length === 0 ? (
                    <p className="text-xs text-ink-secondary">No lab reports requested.</p>
                  ) : (
                    ((portalData.reports as Record<string, unknown>[]) || []).map((r) => (
                      <div key={String(r.id)} className="flex items-center justify-between rounded-lg border border-line p-2.5 text-xs">
                        <div>
                          <p className="font-semibold text-ink-primary">{String(r.test_name)}</p>
                          {Boolean(r.document_name) && <p className="text-[11px] text-ink-secondary">{String(r.document_name)}</p>}
                        </div>
                        <Badge variant={r.report_status === 'Report Ready' || r.report_status === 'Report Delivered' ? 'success' : 'teal'}>
                          {String(r.report_status)}
                        </Badge>
                      </div>
                    ))
                  )}
                </div>
              </div>

              {/* Patient 12-stage progress */}
              <div className="surface-card space-y-3 p-5">
                <h3 className="text-sm font-bold text-ink-primary">12-Stage Visit Progress</h3>
                {((portalData.journey as Record<string, unknown>)?.stages_12 as Array<Record<string, unknown>> | undefined) ? (
                  <div className="space-y-1.5">
                    {((portalData.journey as Record<string, unknown>).stages_12 as Array<Record<string, unknown>>).map((st) => (
                      <div key={String(st.id)} className="flex items-center justify-between rounded-lg border border-line px-3 py-1.5 text-xs">
                        <span className="font-medium text-ink-primary">
                          {String(st.order)}. {String(st.label)}
                        </span>
                        <Badge
                          variant={
                            st.status === 'completed' ? 'success' : st.status === 'active' ? 'teal' : 'neutral'
                          }
                        >
                          {String(st.status)}
                        </Badge>
                      </div>
                    ))}
                  </div>
                ) : (
                  <p className="text-xs text-ink-secondary">Journey stages will appear once visit begins.</p>
                )}
              </div>
            </div>
          ) : (
            <EmptyState
              icon={Users}
              title="Loading patient dashboard"
              description="Fetching real-time check-in, queue, billing, and report data."
            />
          )}
        </div>
      )}
    </div>
  );
};
