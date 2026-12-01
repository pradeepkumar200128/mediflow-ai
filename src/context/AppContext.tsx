import React, { createContext, useContext, useEffect, useState, useCallback, useMemo } from 'react';
import {
  Appointment,
  AppointmentStatus,
  AuditLogEntry,
  Department,
  Doctor,
  EmergencyEscalation,
  HospitalNotification,
  HospitalSettings,
  KnowledgeDocument,
  LiveVoiceSession,
  Patient,
  PatientJourney,
  ThemeMode,
  ToastItem,
  VerificationStatus,
} from '@/types/mediflow';
import {
  INITIAL_APPOINTMENTS,
  INITIAL_AUDIT_LOGS,
  INITIAL_DEPARTMENTS,
  INITIAL_DOCTORS,
  INITIAL_DOCUMENTS,
  INITIAL_ESCALATIONS,
  INITIAL_JOURNEYS,
  INITIAL_NOTIFICATIONS,
  INITIAL_PATIENTS,
  INITIAL_SETTINGS,
  INITIAL_VOICE_SESSION,
} from '@/data/demoData';
import { DashboardOverviewStats, mediflowApi } from '@/services/api';
import { supabaseService } from '@/services/supabaseService';

export type StaffRole = 'admin' | 'receptionist' | 'doctor' | 'nurse' | 'supervisor';

export interface AuthSessionState {
  isAuthenticated: boolean;
  userId?: string;
  email?: string;
  fullName?: string;
  role: StaffRole;
}

interface ConfirmOptions {
  title: string;
  description: string;
  confirmLabel?: string;
  variant?: 'default' | 'danger';
  onConfirm: () => void;
}

interface AppContextValue {
  theme: ThemeMode;
  toggleTheme: () => void;
  sidebarCollapsed: boolean;
  setSidebarCollapsed: (v: boolean) => void;
  mobileNavOpen: boolean;
  setMobileNavOpen: (v: boolean) => void;
  hasPhiAccess: boolean;
  setHasPhiAccess: (v: boolean) => void;
  staffRole: StaffRole;
  setStaffRole: (role: StaffRole) => void;
  authSession: AuthSessionState;
  signInWithSupabase: (email: string, password: string) => Promise<void>;
  signUpWithSupabase: (email: string, password: string, fullName: string, role: StaffRole) => Promise<void>;
  signOutFromSupabase: () => Promise<void>;
  resetPasswordWithSupabase: (email: string) => Promise<void>;
  backendMode: 'fastapi-sqlite' | 'fastapi-supabase' | 'demo';
  isLoadingData: boolean;
  dataError: string | null;
  refreshData: () => Promise<void>;
  dashboardStats: DashboardOverviewStats;
  operatorProfile: {
    name: string;
    role: string;
    initials: string;
    shift: string;
  };
  patients: Patient[];
  appointments: Appointment[];
  doctors: Doctor[];
  departments: Department[];
  journeys: PatientJourney[];
  escalations: EmergencyEscalation[];
  documents: KnowledgeDocument[];
  auditLogs: AuditLogEntry[];
  notifications: HospitalNotification[];
  settings: HospitalSettings;
  voiceSession: LiveVoiceSession;
  setVoiceSession: React.Dispatch<React.SetStateAction<LiveVoiceSession>>;
  toasts: ToastItem[];
  addToast: (toast: Omit<ToastItem, 'id'>) => void;
  dismissToast: (id: string) => void;
  confirmState: ConfirmOptions | null;
  openConfirm: (options: ConfirmOptions) => void;
  closeConfirm: () => void;

  // Domain actions
  registerPatient: (
    patient: Omit<Patient, 'id' | 'mrn' | 'conversationHistory' | 'followUpRecords' | 'lastVisit'>
  ) => Promise<Patient | null>;
  updatePatient: (patientId: string, updates: Partial<Patient>) => Promise<void>;
  verifyPatient: (patientId: string, status: VerificationStatus) => Promise<void>;
  createAppointment: (apt: Omit<Appointment, 'id'>) => Promise<Appointment | null>;
  updateAppointment: (id: string, updates: Partial<Appointment>) => Promise<boolean>;
  updateAppointmentStatus: (id: string, status: AppointmentStatus) => Promise<void>;
  advanceJourneyStage: (journeyId: string, stageOrderOrKey: number | string, notes?: string) => Promise<void>;
  escalateJourney: (journeyId: string, reason: string) => void;
  acknowledgeEscalation: (id: string, staffName: string) => Promise<void>;
  resolveEscalation: (id: string, notes: string) => Promise<void>;
  triggerNewEscalation: (payload: {
    patientName: string;
    mrn: string;
    reason: string;
    department: string;
    summary: string;
    severity: 'Critical' | 'High' | 'Moderate';
    patientId?: string;
  }) => Promise<void>;
  uploadKnowledgeDoc: (
    doc: Omit<KnowledgeDocument, 'id' | 'indexingStatus' | 'chunkCount' | 'lastUpdated'>
  ) => Promise<void>;
  reindexKnowledgeDoc: (id: string) => Promise<void>;
  markNotificationRead: (id: string) => Promise<void>;
  markAllNotificationsRead: () => Promise<void>;
  updateSettings: (updates: Partial<HospitalSettings>) => void;
  appendAuditLog: (entry: Omit<AuditLogEntry, 'id' | 'timestamp'>) => void;
}

const AppContext = createContext<AppContextValue | undefined>(undefined);

const formatNowTimestamp = () => {
  const d = new Date();
  const pad = (n: number) => String(n).padStart(2, '0');
  return `${d.getFullYear()}-${pad(d.getMonth() + 1)}-${pad(d.getDate())} ${pad(d.getHours())}:${pad(d.getMinutes())}:${pad(d.getSeconds())}`;
};

const JOURNEY_STAGE_DEFS = [
  { id: 'first_contact' as const, order: 1, label: 'First Contact' },
  { id: 'registration' as const, order: 2, label: 'Registration' },
  { id: 'verification' as const, order: 3, label: 'Patient Verification' },
  { id: 'booking' as const, backendKey: 'appointment_booking', order: 4, label: 'Appointment Booking' },
  { id: 'pre_visit' as const, order: 5, label: 'Pre-Visit Preparation' },
  { id: 'check_in' as const, backendKey: 'hospital_checkin', order: 6, label: 'Hospital Check-In' },
  { id: 'consultation' as const, order: 7, label: 'Consultation' },
  { id: 'billing_reports' as const, order: 8, label: 'Billing / Reports' },
  { id: 'follow_up' as const, backendKey: 'post_visit_followup', order: 9, label: 'Post-Visit Follow-Up' },
] as const;

const BACKEND_TO_ORDER: Record<string, number> = {
  first_contact: 1,
  registration: 2,
  verification: 3,
  appointment_booking: 4,
  pre_visit: 5,
  hospital_checkin: 6,
  consultation: 7,
  billing_reports: 8,
  post_visit_followup: 9,
  completed: 10,
};

const JOURNEY_STAGE_KEYS = [
  'first_contact',
  'registration',
  'verification',
  'appointment_booking',
  'pre_visit',
  'hospital_checkin',
  'consultation',
  'billing_reports',
  'post_visit_followup',
  'completed',
] as const;

const mapBackendStatusToUi = (status: string): AppointmentStatus => {
  const normalized = (status || '').toLowerCase();
  if (normalized === 'checked_in') return 'Checked-In';
  if (normalized === 'in_consultation') return 'In Consultation';
  if (normalized === 'rescheduled') return 'Rescheduled';
  if (normalized === 'cancelled') return 'Cancelled';
  if (normalized === 'completed') return 'Completed';
  if (normalized === 'no_show') return 'No-Show';
  return 'Confirmed';
};

const mapUiStatusToBackend = (status: AppointmentStatus): string => {
  switch (status) {
    case 'Checked-In':
      return 'checked_in';
    case 'In Consultation':
      return 'in_consultation';
    case 'Rescheduled':
      return 'rescheduled';
    case 'Cancelled':
      return 'cancelled';
    case 'Completed':
      return 'completed';
    case 'No-Show':
      return 'no_show';
    default:
      return 'confirmed';
  }
};

export const AppProvider: React.FC<{ children: React.ReactNode }> = ({ children }) => {
  const [theme, setTheme] = useState<ThemeMode>(() => {
    const saved = localStorage.getItem('mediflow-theme');
    return saved === 'dark' ? 'dark' : 'light';
  });
  const [sidebarCollapsed, setSidebarCollapsed] = useState(false);
  const [mobileNavOpen, setMobileNavOpen] = useState(false);
  const [hasPhiAccess, setHasPhiAccess] = useState(true);
  const [staffRole, setStaffRoleState] = useState<StaffRole>(() => {
    const saved = localStorage.getItem('mediflow-demo-role') as StaffRole | null;
    return saved || 'supervisor';
  });

  const [backendMode, setBackendMode] = useState<'fastapi-sqlite' | 'fastapi-supabase' | 'demo'>('demo');
  const [isLoadingData, setIsLoadingData] = useState(false);
  const [dataError, setDataError] = useState<string | null>(null);
  const [apiOverviewStats, setApiOverviewStats] = useState<DashboardOverviewStats | null>(null);

  const [patients, setPatients] = useState<Patient[]>(INITIAL_PATIENTS);
  const [appointments, setAppointments] = useState<Appointment[]>(INITIAL_APPOINTMENTS);
  const [doctors, setDoctors] = useState<Doctor[]>(INITIAL_DOCTORS);
  const [departments, setDepartments] = useState<Department[]>(INITIAL_DEPARTMENTS);
  const [journeys, setJourneys] = useState<PatientJourney[]>(INITIAL_JOURNEYS);
  const [authSession, setAuthSession] = useState<AuthSessionState>({
    isAuthenticated: false,
    role: 'supervisor',
  });
  const [escalations, setEscalations] = useState<EmergencyEscalation[]>(INITIAL_ESCALATIONS);
  const [documents, setDocuments] = useState<KnowledgeDocument[]>(INITIAL_DOCUMENTS);
  const [auditLogs, setAuditLogs] = useState<AuditLogEntry[]>(INITIAL_AUDIT_LOGS);
  const [notifications, setNotifications] = useState<HospitalNotification[]>(INITIAL_NOTIFICATIONS);
  const [settings, setSettings] = useState<HospitalSettings>(INITIAL_SETTINGS);
  const [voiceSession, setVoiceSession] = useState<LiveVoiceSession>(INITIAL_VOICE_SESSION);
  const [toasts, setToasts] = useState<ToastItem[]>([]);
  const [confirmState, setConfirmState] = useState<ConfirmOptions | null>(null);

  useEffect(() => {
    const root = document.documentElement;
    if (theme === 'dark') {
      root.classList.add('dark');
    } else {
      root.classList.remove('dark');
    }
    localStorage.setItem('mediflow-theme', theme);
  }, [theme]);

  const setStaffRole = useCallback((role: StaffRole) => {
    setStaffRoleState(role);
    localStorage.setItem('mediflow-demo-role', role);
  }, []);

  const toggleTheme = useCallback(() => {
    setTheme((prev) => (prev === 'light' ? 'dark' : 'light'));
  }, []);

  const addToast = useCallback((toast: Omit<ToastItem, 'id'>) => {
    const id = `toast-${Date.now()}-${Math.random().toString(36).slice(2, 6)}`;
    setToasts((prev) => [...prev, { ...toast, id }]);
    setTimeout(() => {
      setToasts((prev) => prev.filter((t) => t.id !== id));
    }, 4200);
  }, []);

  const dismissToast = useCallback((id: string) => {
    setToasts((prev) => prev.filter((t) => t.id !== id));
  }, []);

  const openConfirm = useCallback((options: ConfirmOptions) => {
    setConfirmState(options);
  }, []);

  const closeConfirm = useCallback(() => {
    setConfirmState(null);
  }, []);

  const appendAuditLog = useCallback((entry: Omit<AuditLogEntry, 'id' | 'timestamp'>) => {
    const newEntry: AuditLogEntry = {
      ...entry,
      id: `aud-${Date.now().toString().slice(-5)}`,
      timestamp: formatNowTimestamp(),
    };
    setAuditLogs((prev) => [newEntry, ...prev]);
  }, []);

  const syncAuthState = useCallback(async () => {
    const session = await supabaseService.getSession();
    if (session?.user) {
      const meta = (session.user.user_metadata || {}) as Record<string, string>;
      let role = (meta.role || staffRole || 'receptionist') as StaffRole;
      let fullName = meta.full_name || session.user.email || 'Hospital Staff';
      try {
        const me = await mediflowApi.auth.me();
        if (me.source === 'fastapi' && me.data) {
          if (me.data.role) role = String(me.data.role) as StaffRole;
          if (me.data.full_name) fullName = String(me.data.full_name);
        }
      } catch {
        // ignore if backend unavailable
      }
      setAuthSession({
        isAuthenticated: true,
        userId: session.user.id,
        email: session.user.email,
        fullName,
        role,
      });
      setStaffRoleState(role);
      localStorage.setItem('mediflow-demo-role', role);
    } else {
      setAuthSession((prev) => ({
        isAuthenticated: false,
        role: prev.role,
      }));
    }
  }, [staffRole]);

  const signInWithSupabase = useCallback(
    async (email: string, password: string) => {
      const masked = email.includes('@') ? `${email.slice(0, 2)}***@${email.split('@')[1]}` : 'user';
      try {
        await supabaseService.signInWithPassword(email, password);
        await syncAuthState();
        void mediflowApi.auth
          .recordSecurityEvent({ event_type: 'auth_login_success', email_masked: masked, outcome: 'Success' })
          .catch(() => {});
        addToast({
          title: 'Signed In to MediFlow',
          description: `Authenticated as ${email}`,
          variant: 'success',
        });
      } catch (err) {
        void mediflowApi.auth
          .recordSecurityEvent({
            event_type: 'auth_login_failed',
            email_masked: masked,
            outcome: 'Warning',
            note: 'Invalid login credentials',
          })
          .catch(() => {});
        throw err;
      }
    },
    [syncAuthState, addToast]
  );

  const signUpWithSupabase = useCallback(
    async (email: string, password: string, fullName: string, _role: StaffRole) => {
      const data = await supabaseService.signUp(email, password, fullName, 'patient');
      if (data.session) {
        try {
          await mediflowApi.auth.syncProfile({ full_name: fullName });
        } catch {
          // ignore if email confirmation required first
        }
        await syncAuthState();
        addToast({
          title: 'Account Created',
          description: `${fullName} registered. Privileged staff roles require Administrator assignment.`,
          variant: 'success',
        });
      } else {
        addToast({
          title: 'Verification Email Sent',
          description: 'Please confirm your email address in your inbox, then sign in.',
          variant: 'info',
        });
      }
    },
    [syncAuthState, addToast]
  );

  const signOutFromSupabase = useCallback(async () => {
    const email = authSession.email || '';
    const masked = email.includes('@') ? `${email.slice(0, 2)}***@${email.split('@')[1]}` : 'staff';
    await supabaseService.signOut();
    void mediflowApi.auth
      .recordSecurityEvent({ event_type: 'auth_logout', email_masked: masked, outcome: 'Success' })
      .catch(() => {});
    setAuthSession({ isAuthenticated: false, role: staffRole });
    addToast({
      title: 'Signed Out',
      description: 'Supabase auth session closed.',
      variant: 'info',
    });
  }, [authSession.email, staffRole, addToast]);

  const resetPasswordWithSupabase = useCallback(
    async (email: string) => {
      const masked = email.includes('@') ? `${email.slice(0, 2)}***@${email.split('@')[1]}` : 'user';
      await supabaseService.resetPasswordForEmail(email);
      void mediflowApi.auth
        .recordSecurityEvent({
          event_type: 'auth_password_reset_requested',
          email_masked: masked,
          outcome: 'Success',
        })
        .catch(() => {});
      addToast({
        title: 'Password Recovery Sent',
        description: 'Check your email inbox for the secure Supabase password reset link.',
        variant: 'info',
      });
    },
    [addToast]
  );

  const refreshData = useCallback(async () => {
    setIsLoadingData(true);
    setDataError(null);
    try {
      const health = await mediflowApi.system.health();
      if (health && health.status === 'ok') {
        setBackendMode(health.supabase_configured ? 'fastapi-supabase' : 'fastapi-sqlite');
        const session = await supabaseService.getSession();
        if (health.environment === 'production' && !session?.access_token) {
          setDataError('AUTH_REQUIRED');
          return;
        }

        const [
          patientsRes,
          aptsRes,
          escRes,
          auditRes,
          notifRes,
          docsRes,
          overviewRes,
          doctorsRes,
          deptsRes,
          journeysRes,
        ] = await Promise.all([
          mediflowApi.patients.list(),
          mediflowApi.appointments.list(),
          mediflowApi.escalations.list(),
          mediflowApi.audit.list().catch(() => ({ ok: false, source: 'demo' as const })),
          mediflowApi.notifications.list(),
          mediflowApi.knowledgeBase.list(),
          mediflowApi.system.dashboardOverview(),
          mediflowApi.doctors.list(),
          mediflowApi.departments.list(),
          mediflowApi.journey.list(),
        ]);

        if (patientsRes.source === 'fastapi' && Array.isArray(patientsRes.data)) {
          setPatients(
            patientsRes.data.map((r) => ({
              id: String(r.id),
              mrn: String(r.patient_code || r.mrn || ''),
              fullName: String(r.full_name || ''),
              dateOfBirth: String(r.date_of_birth || ''),
              gender: (r.gender as Patient['gender']) || 'Female',
              phone: String(r.phone || ''),
              email: String(r.email || ''),
              address: String(r.address || ''),
              preferredLanguage: String(r.preferred_language || 'English'),
              insuranceProvider: String(r.insurance_provider || 'Self-Pay'),
              insuranceMemberId: String(r.insurance_member_id || ''),
              verificationStatus: (r.verification_status as VerificationStatus) || 'Pending Verification',
              emergencyContact: String(r.emergency_contact || ''),
              primaryDepartment: String(r.primary_department || 'Internal Medicine'),
              lastVisit: String(r.updated_at || 'Synced').slice(0, 10),
              conversationHistory: [],
              followUpRecords: [],
            }))
          );
        }

        if (deptsRes.source === 'fastapi' && Array.isArray(deptsRes.data) && deptsRes.data.length > 0) {
          setDepartments(
            deptsRes.data.map((d) => {
              const appts = Number(d.appointments_today || 0);
              const util = Math.min(100, Math.max(15, appts * 20));
              return {
                id: String(d.id),
                name: String(d.department_name || ''),
                floor: String(d.location || 'Main Tower'),
                headOfDepartment: String(d.description || 'Department Lead'),
                extension: String(d.contact_number || 'ext. 1000'),
                activeDoctors: Number(d.active_doctors || 1),
                appointmentsToday: appts,
                utilizationPercent: util,
                avgWaitMinutes: Math.max(5, appts * 3 + 5),
                status: util >= 90 ? 'Critical Triage' : util >= 75 ? 'High Demand' : 'Normal Load',
              };
            })
          );
        }

        if (doctorsRes.source === 'fastapi' && Array.isArray(doctorsRes.data) && doctorsRes.data.length > 0) {
          setDoctors(
            doctorsRes.data.map((doc) => {
              const name = String(doc.full_name || 'Physician');
              const initials = name
                .replace(/^Dr\.\s*/i, '')
                .split(' ')
                .map((p) => p[0] || '')
                .join('')
                .slice(0, 2)
                .toUpperCase();
              const nestedDept = (doc.departments as Record<string, unknown> | undefined)?.department_name;
              return {
                id: String(doc.id),
                name,
                credentials: String(doc.experience || 'MD'),
                specialization: String(doc.specialization || ''),
                departmentId: String(doc.department_id || ''),
                departmentName: String(doc.department_name || nestedDept || 'General'),
                room: String(doc.room || 'Suite 100'),
                languages: Array.isArray(doc.languages) ? doc.languages.map(String) : ['English'],
                availabilityStatus: (doc.availability_status as Doctor['availabilityStatus']) || 'Available',
                dailyCapacity: Number(doc.daily_capacity || 14),
                bookedToday: Number(doc.booked_today || 0),
                scheduleSummary: String(doc.schedule_summary || 'Mon–Fri'),
                availableSlots: Array.isArray(doc.available_slots)
                  ? doc.available_slots.map(String)
                  : ['09:30 AM', '11:00 AM', '02:00 PM'],
                avatarInitials: initials || 'MD',
              };
            })
          );
        }

        if (aptsRes.source === 'fastapi' && Array.isArray(aptsRes.data)) {
          setAppointments(
            aptsRes.data.map((a) => ({
              id: String(a.id),
              patientId: String(a.patient_id),
              patientName: String(a.patient_name || 'Patient'),
              mrn: String(a.mrn || ''),
              doctorId: String(a.doctor_id),
              doctorName: String(a.doctor_name || 'Physician'),
              department: String(a.department || 'General'),
              date: String(a.appointment_date),
              timeSlot: String(a.appointment_time),
              durationMinutes: 30,
              visitType: (a.appointment_type as Appointment['visitType']) || 'New Consultation',
              status: mapBackendStatusToUi(String(a.appointment_status)),
              room: String(a.room || 'Suite 100'),
              bookedVia: (a.booking_source as Appointment['bookedVia']) || 'Front Desk',
              notes: String(a.notes || ''),
            }))
          );
        }

        if (journeysRes.source === 'fastapi' && Array.isArray(journeysRes.data)) {
          setJourneys(
            journeysRes.data.map((j) => {
              const stageKey = String(j.current_stage || 'first_contact');
              const order = BACKEND_TO_ORDER[stageKey] || 1;
              const events = Array.isArray(j.events) ? (j.events as Record<string, unknown>[]) : [];
              const overallStatus = (j.journey_status as PatientJourney['overallStatus']) || 'On Track';
              return {
                id: String(j.id),
                patientId: String(j.patient_id),
                patientName: String(j.patient_name || 'Patient'),
                mrn: String(j.mrn || ''),
                department: String(j.department || 'General'),
                doctorName: 'Assigned Physician',
                overallStatus,
                currentStageOrder: Math.min(9, order),
                detailedStage: j.detailed_stage ? String(j.detailed_stage) : undefined,
                detailedStageLabel: j.detailed_stage_label ? String(j.detailed_stage_label) : undefined,
                detailedStageOrder: typeof j.detailed_stage_order === 'number' ? j.detailed_stage_order : undefined,
                previousStage: j.previous_stage ? String(j.previous_stage) : null,
                nextStage: j.next_stage ? String(j.next_stage) : null,
                stages12: Array.isArray(j.stages_12) ? (j.stages_12 as PatientJourney['stages12']) : undefined,
                statusHistory: Array.isArray(j.status_history) ? (j.status_history as PatientJourney['statusHistory']) : undefined,
                updatedAt: String(j.updated_at || '').slice(0, 16).replace('T', ' '),
                stages: JOURNEY_STAGE_DEFS.map((def) => {
                  const matchedEvt = [...events]
                    .reverse()
                    .find((ev) => ev.stage === def.id || ev.stage === (def as { backendKey?: string }).backendKey);
                  let st: 'completed' | 'active' | 'pending' | 'escalated' = 'pending';
                  if (order >= 10 || def.order < order) st = 'completed';
                  else if (def.order === order) st = overallStatus === 'Escalated' ? 'escalated' : 'active';
                  return {
                    id: def.id,
                    order: def.order,
                    label: def.label,
                    status: st,
                    timestamp: matchedEvt?.created_at
                      ? String(matchedEvt.created_at).slice(11, 16)
                      : st === 'completed'
                      ? 'Recorded'
                      : undefined,
                    actor: matchedEvt?.actor ? String(matchedEvt.actor) : undefined,
                    notes: matchedEvt?.event_description ? String(matchedEvt.event_description) : undefined,
                  };
                }),
              };
            })
          );
        }

        if (escRes.source === 'fastapi' && Array.isArray(escRes.data)) {
          setEscalations(
            escRes.data.map((e) => ({
              id: String(e.id),
              patientId: String(e.patient_id || ''),
              patientName: String(e.patient_name || 'Caller'),
              mrn: String(e.mrn || 'MRN-LIVE'),
              maskedPhone: '+1 (415) •••-7748',
              fullPhone: String(e.patient_phone || '+1 (415) 302-7748'),
              maskedEmail: 'patient@•••••.org',
              severity: (e.urgency_level as EmergencyEscalation['severity']) || 'High',
              reason: String(e.escalation_reason || ''),
              triggerKeywords: Array.isArray(e.trigger_keywords) ? e.trigger_keywords.map(String) : [],
              callSummary: String(e.call_summary || ''),
              escalatedAt: String(e.created_at || '').slice(0, 19).replace('T', ' '),
              elapsedMinutes: 5,
              assignedStaff: String(e.assigned_staff_name || 'Unassigned'),
              handoffStatus: (e.escalation_status as EmergencyEscalation['handoffStatus']) || 'Active',
              department: String(e.department || 'Emergency Triage'),
              callSessionId: String(e.conversation_id || 'LIVE-CALL'),
              resolutionNotes: e.resolution_notes ? String(e.resolution_notes) : undefined,
            }))
          );
        }

        if (auditRes.source === 'fastapi' && Array.isArray(auditRes.data)) {
          setAuditLogs(
            auditRes.data.map((l) => ({
              id: String(l.id),
              timestamp: String(l.created_at || '').slice(0, 19).replace('T', ' '),
              category: (l.category as AuditLogEntry['category']) || 'System',
              actor: String(l.actor_name || 'System'),
              actorType: (l.actor_type as AuditLogEntry['actorType']) || 'System',
              action: String(l.action || ''),
              target: `${String(l.resource_type || '')} · ${String(l.resource_id || '')}`,
              details: typeof l.action_details === 'string' ? l.action_details : JSON.stringify(l.action_details || {}),
              status: (l.status as AuditLogEntry['status']) || 'Success',
              latencyMs: typeof l.latency_ms === 'number' ? l.latency_ms : undefined,
            }))
          );
        }

        if (notifRes.source === 'fastapi' && Array.isArray(notifRes.data)) {
          setNotifications(
            notifRes.data.map((n) => ({
              id: String(n.id),
              title: String(n.title || ''),
              description: String(n.message || ''),
              timestamp: String(n.created_at || '').slice(0, 16).replace('T', ' '),
              type: (n.notification_type as HospitalNotification['type']) || 'system',
              read: String(n.delivery_status || 'unread') !== 'unread',
              route: n.route ? String(n.route) : '/app',
            }))
          );
        }

        if (docsRes.source === 'fastapi' && Array.isArray(docsRes.data)) {
          setDocuments(
            docsRes.data.map((d) => ({
              id: String(d.id),
              title: String(d.title || ''),
              fileName: String(d.document_name || ''),
              fileType: (d.document_type as 'PDF' | 'DOCX') || 'PDF',
              fileSize: String(d.file_size || '1.0 MB'),
              category: (d.category as KnowledgeDocument['category']) || 'Department Policy',
              department: String(d.department || 'Hospital-Wide'),
              documentStatus: (d.document_status as KnowledgeDocument['documentStatus']) || 'Published',
              indexingStatus: (d.indexing_status as KnowledgeDocument['indexingStatus']) || 'Indexed',
              chunkCount: Number(d.chunk_count || 0),
              lastUpdated: String(d.updated_at || '').slice(0, 10),
              updatedBy: String(d.uploaded_by_name || 'Admin'),
            }))
          );
        }

        if (overviewRes.source === 'fastapi' && overviewRes.data) {
          setApiOverviewStats(overviewRes.data);
        }
      } else {
        setBackendMode('demo');
      }
    } catch (err) {
      setDataError(err instanceof Error ? err.message : 'Unable to sync backend data.');
    } finally {
      setIsLoadingData(false);
    }
  }, []);

  // Load initial auth session, backend data, and Supabase Realtime
  useEffect(() => {
    void syncAuthState().then(() => refreshData());
    const authSub = supabaseService.onAuthStateChange(() => {
      void syncAuthState().then(() => refreshData());
    });
    const channel = supabaseService.subscribeCommandCentreRealtime(() => {
      void refreshData();
    });
    return () => {
      authSub?.unsubscribe();
      supabaseService.unsubscribeChannel(channel);
    };
  }, [refreshData, syncAuthState]);

  // Real computed dashboard statistics (from FastAPI overview OR live local state)
  const dashboardStats: DashboardOverviewStats = useMemo(() => {
    if (apiOverviewStats && backendMode !== 'demo') {
      return apiOverviewStats;
    }
    const confirmedCount = appointments.filter(
      (a) => a.status === 'Confirmed' || a.status === 'Checked-In' || a.status === 'In Consultation'
    ).length;
    const rescheduledCount = appointments.filter((a) => a.status === 'Rescheduled').length;
    const cancelledCount = appointments.filter((a) => a.status === 'Cancelled').length;
    const pendingEsc = escalations.filter((e) => e.handoffStatus !== 'Resolved').length;
    const resolvedEsc = escalations.filter((e) => e.handoffStatus === 'Resolved').length;
    const completedJourneys = journeys.filter((j) => j.overallStatus === 'Completed').length;
    const journeyPct = journeys.length > 0 ? Math.round((completedJourneys / journeys.length) * 1000) / 10 : 0;

    return {
      total_calls_today: patients.reduce((acc, p) => acc + p.conversationHistory.length, 0) + 1,
      active_conversations: voiceSession.state === 'idle' ? 0 : 1,
      total_appointments: appointments.length,
      confirmed_appointments: confirmedCount,
      rescheduled_appointments: rescheduledCount,
      cancelled_appointments: cancelledCount,
      pending_escalations: pendingEsc,
      resolved_escalations: resolvedEsc,
      journey_completion_rate: journeyPct,
      total_journeys: journeys.length,
      department_workload: departments.map((d) => {
        const count = appointments.filter(
          (a) => a.department === d.name && a.status !== 'Cancelled'
        ).length;
        return {
          department_id: d.id,
          department_name: d.name,
          appointments_count: count,
          utilization_percent: Math.min(100, d.utilizationPercent),
        };
      }),
      backend_mode: 'demo',
    };
  }, [apiOverviewStats, backendMode, appointments, escalations, journeys, patients, voiceSession.state, departments]);

  const registerPatient: AppContextValue['registerPatient'] = useCallback(
    async (payload) => {
      try {
        const apiRes = await mediflowApi.patients.register({
          full_name: payload.fullName,
          date_of_birth: payload.dateOfBirth,
          gender: payload.gender,
          phone: payload.phone,
          email: payload.email,
          address: payload.address,
          emergency_contact: payload.emergencyContact,
          preferred_language: payload.preferredLanguage,
          insurance_provider: payload.insuranceProvider,
          insurance_member_id: payload.insuranceMemberId,
          primary_department: payload.primaryDepartment,
          verification_status: payload.verificationStatus,
        });

        const mrnNum = 885400 + patients.length + 1;
        const newPatient: Patient = {
          ...payload,
          id: String(apiRes.data?.id || `pat-${Date.now()}`),
          mrn: String(apiRes.data?.patient_code || `MRN-${mrnNum}`),
          lastVisit: 'New Registration',
          conversationHistory: [],
          followUpRecords: [],
        };
        setPatients((prev) => [newPatient, ...prev]);
        appendAuditLog({
          category: 'System',
          actor: 'Dr. Jordan Hale (Admin)',
          actorType: 'Staff',
          action: 'Registered New Patient Record',
          target: `${newPatient.fullName} (${newPatient.mrn})`,
          details: `Preferred language: ${newPatient.preferredLanguage} · Dept: ${newPatient.primaryDepartment}`,
          status: 'Success',
        });
        addToast({
          title: 'Patient Registered',
          description: `${newPatient.fullName} assigned ${newPatient.mrn}`,
          variant: 'success',
        });
        return newPatient;
      } catch (err) {
        addToast({
          title: 'Registration Rejected',
          description: err instanceof Error ? err.message : 'Unable to register patient.',
          variant: 'error',
        });
        return null;
      }
    },
    [patients.length, appendAuditLog, addToast]
  );

  const updatePatient: AppContextValue['updatePatient'] = useCallback(
    async (patientId, updates) => {
      try {
        await mediflowApi.patients.update(patientId, {
          full_name: updates.fullName,
          date_of_birth: updates.dateOfBirth,
          gender: updates.gender,
          phone: updates.phone,
          email: updates.email,
          address: updates.address,
          emergency_contact: updates.emergencyContact,
          preferred_language: updates.preferredLanguage,
          insurance_provider: updates.insuranceProvider,
          insurance_member_id: updates.insuranceMemberId,
          primary_department: updates.primaryDepartment,
        });
        setPatients((prev) =>
          prev.map((p) => (p.id === patientId ? { ...p, ...updates } : p))
        );
        appendAuditLog({
          category: 'System',
          actor: 'Reception Coordinator',
          actorType: 'Staff',
          action: 'Updated Patient Demographics',
          target: patientId,
          details: `Updated fields: ${Object.keys(updates).join(', ')}`,
          status: 'Success',
        });
        addToast({
          title: 'Patient Record Updated',
          description: 'Changes persisted cleanly.',
          variant: 'success',
        });
      } catch (err) {
        addToast({
          title: 'Update Failed',
          description: err instanceof Error ? err.message : 'Could not update patient.',
          variant: 'error',
        });
      }
    },
    [appendAuditLog, addToast]
  );

  const verifyPatient = useCallback(
    async (patientId: string, status: VerificationStatus) => {
      try {
        await mediflowApi.patients.verify(patientId, status);
        let targetName = '';
        setPatients((prev) =>
          prev.map((p) => {
            if (p.id === patientId) {
              targetName = `${p.fullName} (${p.mrn})`;
              return { ...p, verificationStatus: status };
            }
            return p;
          })
        );
        appendAuditLog({
          category: 'AI Action',
          actor: 'Reception Verification',
          actorType: 'Staff',
          action: `Updated Identity Verification → ${status}`,
          target: targetName || patientId,
          details: 'Identity verification status updated in patient registry.',
          status: 'Success',
        });
        addToast({
          title: 'Verification Updated',
          description: `${targetName} marked as ${status}`,
          variant: 'info',
        });
      } catch (err) {
        addToast({
          title: 'Verification Error',
          description: err instanceof Error ? err.message : 'Unable to update verification.',
          variant: 'error',
        });
      }
    },
    [appendAuditLog, addToast]
  );

  const createAppointment: AppContextValue['createAppointment'] = useCallback(
    async (apt) => {
      // Client-side pre-check mirroring backend unique slot constraint in demo mode
      const localConflict = appointments.find(
        (existing) =>
          existing.doctorId === apt.doctorId &&
          existing.date === apt.date &&
          existing.timeSlot === apt.timeSlot &&
          existing.status !== 'Cancelled' &&
          existing.status !== 'No-Show'
      );
      if (localConflict && backendMode === 'demo') {
        addToast({
          title: 'Double-Booking Prevented',
          description: `${apt.doctorName} already has an appointment at ${apt.timeSlot} on ${apt.date}.`,
          variant: 'error',
        });
        return null;
      }

      try {
        const apiRes = await mediflowApi.appointments.create({
          patient_id: apt.patientId,
          doctor_id: apt.doctorId,
          appointment_date: apt.date,
          appointment_time: apt.timeSlot,
          appointment_type: apt.visitType,
          booking_source: apt.bookedVia,
          notes: apt.notes || '',
        });

        const newApt: Appointment = {
          ...apt,
          id: String(apiRes.data?.id || `apt-${1020 + appointments.length}`),
        };
        setAppointments((prev) => [newApt, ...prev]);
        appendAuditLog({
          category: 'Appointment Change',
          actor: apt.bookedVia === 'MediFlow Voice AI' ? 'MediFlow Voice AI' : 'Front Desk',
          actorType: apt.bookedVia === 'MediFlow Voice AI' ? 'AI Receptionist' : 'Staff',
          action: 'Booked Outpatient Appointment',
          target: `${newApt.patientName} · ${newApt.doctorName}`,
          details: `${newApt.date} at ${newApt.timeSlot} (${newApt.department})`,
          status: 'Success',
        });
        addToast({
          title: 'Appointment Scheduled',
          description: `${newApt.patientName} with ${newApt.doctorName} at ${newApt.timeSlot}`,
          variant: 'success',
        });
        if (backendMode !== 'demo') void refreshData();
        return newApt;
      } catch (err) {
        addToast({
          title: 'Booking Conflict',
          description: err instanceof Error ? err.message : 'Unable to book slot.',
          variant: 'error',
        });
        return null;
      }
    },
    [appointments, backendMode, appendAuditLog, addToast]
  );

  const updateAppointment = useCallback(
    async (id: string, updates: Partial<Appointment>) => {
      try {
        if (updates.date && updates.timeSlot) {
          await mediflowApi.appointments.reschedule(id, {
            appointment_date: updates.date,
            appointment_time: updates.timeSlot,
            notes: updates.notes,
          });
        }
        setAppointments((prev) =>
          prev.map((a) => (a.id === id ? { ...a, ...updates } : a))
        );
        appendAuditLog({
          category: 'Appointment Change',
          actor: 'Reception Coordinator',
          actorType: 'Staff',
          action: 'Modified Appointment Details',
          target: id.toUpperCase(),
          details: `Updated fields: ${Object.keys(updates).join(', ')}`,
          status: 'Success',
        });
        addToast({
          title: 'Appointment Updated',
          description: 'Schedule changes saved and synced.',
          variant: 'success',
        });
        if (backendMode !== 'demo') void refreshData();
        return true;
      } catch (err) {
        addToast({
          title: 'Reschedule Rejected',
          description: err instanceof Error ? err.message : 'Target slot conflict.',
          variant: 'error',
        });
        return false;
      }
    },
    [appendAuditLog, addToast]
  );

  const updateAppointmentStatus = useCallback(
    async (id: string, status: AppointmentStatus) => {
      try {
        await mediflowApi.appointments.updateStatus(id, mapUiStatusToBackend(status));
        let label = id;
        setAppointments((prev) =>
          prev.map((a) => {
            if (a.id === id) {
              label = `${a.patientName} (${a.timeSlot})`;
              return { ...a, status };
            }
            return a;
          })
        );
        appendAuditLog({
          category: 'Appointment Change',
          actor: 'Reception Coordinator',
          actorType: 'Staff',
          action: `Changed Appointment Status → ${status}`,
          target: label,
          details: `Status transition recorded for ${id.toUpperCase()}.`,
          status: status === 'Cancelled' ? 'Warning' : 'Success',
        });
        addToast({
          title: `Appointment ${status}`,
          description: label,
          variant: status === 'Cancelled' ? 'warning' : 'success',
        });
        if (backendMode !== 'demo') void refreshData();
      } catch (err) {
        addToast({
          title: 'Status Update Failed',
          description: err instanceof Error ? err.message : 'Unable to update status.',
          variant: 'error',
        });
      }
    },
    [appendAuditLog, addToast]
  );

  const advanceJourneyStage = useCallback(
    async (journeyId: string, stageOrderOrKey: number | string, notes?: string) => {
      const isNumeric = typeof stageOrderOrKey === 'number';
      const stageKey = isNumeric
        ? JOURNEY_STAGE_KEYS[stageOrderOrKey - 1] || 'completed'
        : stageOrderOrKey;
      const stageOrder = isNumeric ? stageOrderOrKey : 1;
      try {
        await mediflowApi.journey.transitionStage(
          journeyId,
          stageKey,
          notes || `Progressed to ${stageKey.replace(/_/g, ' ')}`,
          stageKey === 'appointment_booking' || stageKey === 'appointment_confirmed'
        );
        let patientLabel = '';
        if (isNumeric) {
          setJourneys((prev) =>
            prev.map((j) => {
              if (j.id !== journeyId) return j;
              patientLabel = `${j.patientName} (${j.mrn})`;
              const nextStages = j.stages.map((s) => {
                if (s.order < stageOrder) {
                  return { ...s, status: 'completed' as const, timestamp: s.timestamp || 'Completed' };
                }
                if (s.order === stageOrder) {
                  return {
                    ...s,
                    status: stageOrder === 9 ? ('completed' as const) : ('active' as const),
                    timestamp: 'Just now',
                    actor: 'Care Coordinator',
                  };
                }
                return { ...s, status: 'pending' as const };
              });
              return {
                ...j,
                currentStageOrder: stageOrder,
                overallStatus: stageOrder === 9 ? 'Completed' : 'On Track',
                updatedAt: 'Just now',
                stages: nextStages,
              };
            })
          );
        }
        appendAuditLog({
          category: 'System',
          actor: 'Journey State Machine',
          actorType: 'System',
          action: `Advanced Patient Journey to ${stageKey}`,
          target: patientLabel || journeyId,
          details: notes || 'State transition validated and timeline updated.',
          status: 'Success',
        });
        addToast({
          title: 'Journey Stage Updated',
          description: `${patientLabel || 'Patient journey'} progressed to ${stageKey.replace(/_/g, ' ')}`,
          variant: 'success',
        });
        if (backendMode !== 'demo') await refreshData();
      } catch (err) {
        addToast({
          title: 'Invalid Journey Transition',
          description: err instanceof Error ? err.message : 'Stage transition blocked by state machine.',
          variant: 'error',
        });
      }
    },
    [appendAuditLog, addToast, backendMode, refreshData]
  );

  const escalateJourney = useCallback((journeyId: string, reason: string) => {
    setJourneys((prev) =>
      prev.map((j) => {
        if (j.id !== journeyId) return j;
        const nextStages = j.stages.map((s) =>
          s.order === j.currentStageOrder
            ? { ...s, status: 'escalated' as const, notes: reason, actor: 'Safety Engine' }
            : s
        );
        return {
          ...j,
          overallStatus: 'Escalated',
          updatedAt: 'Just now',
          stages: nextStages,
        };
      })
    );
  }, []);

  const acknowledgeEscalation = useCallback(
    async (id: string, staffName: string) => {
      try {
        await mediflowApi.escalations.acknowledge(id, staffName);
        let target = id;
        setEscalations((prev) =>
          prev.map((e) => {
            if (e.id === id) {
              target = `${e.patientName} (${e.mrn})`;
              return {
                ...e,
                handoffStatus: 'Acknowledged',
                assignedStaff: staffName,
              };
            }
            return e;
          })
        );
        appendAuditLog({
          category: 'Staff Handoff',
          actor: staffName,
          actorType: 'Staff',
          action: 'Acknowledged Emergency Escalation',
          target,
          details: `Clinical handoff claimed by ${staffName}.`,
          status: 'Success',
        });
        addToast({
          title: 'Escalation Acknowledged',
          description: `${staffName} assigned to ${target}`,
          variant: 'info',
        });
        if (backendMode !== 'demo') void refreshData();
      } catch (err) {
        addToast({
          title: 'Acknowledgement Failed',
          description: err instanceof Error ? err.message : 'Role permission error.',
          variant: 'error',
        });
      }
    },
    [appendAuditLog, addToast]
  );

  const resolveEscalation = useCallback(
    async (id: string, notes: string) => {
      try {
        await mediflowApi.escalations.resolve(id, notes);
        let target = id;
        setEscalations((prev) =>
          prev.map((e) => {
            if (e.id === id) {
              target = `${e.patientName} (${e.mrn})`;
              return {
                ...e,
                handoffStatus: 'Resolved',
                resolutionNotes: notes,
              };
            }
            return e;
          })
        );
        appendAuditLog({
          category: 'Staff Handoff',
          actor: 'Clinical Triage Lead',
          actorType: 'Staff',
          action: 'Resolved Emergency Escalation',
          target,
          details: notes || 'Patient stabilized and routed appropriately.',
          status: 'Success',
        });
        addToast({
          title: 'Escalation Resolved',
          description: `${target} marked as resolved`,
          variant: 'success',
        });
      } catch (err) {
        addToast({
          title: 'Resolution Failed',
          description: err instanceof Error ? err.message : 'Unable to resolve escalation.',
          variant: 'error',
        });
      }
    },
    [appendAuditLog, addToast]
  );

  const triggerNewEscalation: AppContextValue['triggerNewEscalation'] = useCallback(
    async ({ patientName, mrn, reason, department, summary, severity, patientId }) => {
      await mediflowApi.escalations.create({
        patient_id: patientId || null,
        urgency_level: severity,
        escalation_reason: reason,
        trigger_keywords: ['live voice escalation', 'safety engine'],
        call_summary: summary,
        department,
      });

      const newEsc: EmergencyEscalation = {
        id: `esc-${Date.now().toString().slice(-4)}`,
        patientId: patientId || 'pat-live',
        patientName,
        mrn: mrn || 'MRN-LIVE',
        maskedPhone: '+1 (415) •••-9420',
        fullPhone: '+1 (415) 890-9420',
        maskedEmail: 'l•••••@example.org',
        severity,
        reason,
        triggerKeywords: ['live voice escalation', 'manual clinical flag'],
        callSummary: summary,
        escalatedAt: formatNowTimestamp(),
        elapsedMinutes: 0,
        assignedStaff: 'Unassigned · Triage Pool',
        handoffStatus: 'Active',
        department,
        callSessionId: voiceSession.sessionId,
      };
      setEscalations((prev) => [newEsc, ...prev]);
      setNotifications((prev) => [
        {
          id: `notif-${Date.now()}`,
          title: `${severity} Escalation · ${patientName}`,
          description: reason,
          timestamp: 'Just now',
          type: 'emergency',
          read: false,
          route: '/app/escalations',
        },
        ...prev,
      ]);
      appendAuditLog({
        category: 'Staff Handoff',
        actor: 'Safety Engine / Voice Operator',
        actorType: 'Safety Engine',
        action: `Triggered ${severity} Escalation from Live Voice`,
        target: `${patientName} (${newEsc.mrn})`,
        details: reason,
        status: 'Escalated',
      });
      addToast({
        title: 'Emergency Escalation Activated',
        description: 'Case routed to Emergency Escalation Centre',
        variant: 'error',
      });
      if (backendMode !== 'demo') void refreshData();
    },
    [voiceSession.sessionId, appendAuditLog, addToast]
  );

  const uploadKnowledgeDoc: AppContextValue['uploadKnowledgeDoc'] = useCallback(
    async (doc) => {
      try {
        await mediflowApi.knowledgeBase.uploadDocument({
          title: doc.title,
          document_name: doc.fileName,
          document_type: doc.fileType,
          category: doc.category,
          department: doc.department,
          file_size: doc.fileSize,
        });
        const id = `doc-kb-${Date.now().toString().slice(-4)}`;
        const newDoc: KnowledgeDocument = {
          ...doc,
          id,
          indexingStatus: 'Indexing',
          chunkCount: 0,
          lastUpdated: new Date().toISOString().slice(0, 10),
        };
        setDocuments((prev) => [newDoc, ...prev]);
        appendAuditLog({
          category: 'System',
          actor: doc.updatedBy,
          actorType: 'Staff',
          action: 'Uploaded RAG Knowledge Document',
          target: doc.fileName,
          details: `Category: ${doc.category} · Department: ${doc.department}`,
          status: 'Success',
        });
        addToast({
          title: 'Document Uploaded',
          description: `${doc.fileName} queued for semantic indexing`,
          variant: 'info',
        });

        setTimeout(() => {
          const chunks = Math.floor(22 + Math.random() * 65);
          setDocuments((prev) =>
            prev.map((d) =>
              d.id === id ? { ...d, indexingStatus: 'Indexed', chunkCount: chunks } : d
            )
          );
          addToast({
            title: 'RAG Indexing Complete',
            description: `${doc.fileName} indexed (${chunks} vector chunks)`,
            variant: 'success',
          });
        }, 2000);
      } catch (err) {
        addToast({
          title: 'Upload Restricted',
          description: err instanceof Error ? err.message : 'Admin or Supervisor role required.',
          variant: 'error',
        });
      }
    },
    [appendAuditLog, addToast]
  );

  const reindexKnowledgeDoc = useCallback(
    async (id: string) => {
      try {
        await mediflowApi.knowledgeBase.reindexDocument(id);
        let name = id;
        setDocuments((prev) =>
          prev.map((d) => {
            if (d.id === id) {
              name = d.fileName;
              return { ...d, indexingStatus: 'Indexing' };
            }
            return d;
          })
        );
        setTimeout(() => {
          setDocuments((prev) =>
            prev.map((d) =>
              d.id === id
                ? {
                    ...d,
                    indexingStatus: 'Indexed',
                    lastUpdated: new Date().toISOString().slice(0, 10),
                  }
                : d
            )
          );
          addToast({
            title: 'Re-indexing Complete',
            description: `${name} embeddings refreshed.`,
            variant: 'success',
          });
        }, 1400);
      } catch (err) {
        addToast({
          title: 'Re-index Failed',
          description: err instanceof Error ? err.message : 'Permission required.',
          variant: 'error',
        });
      }
    },
    [addToast]
  );

  const markNotificationRead = useCallback(async (id: string) => {
    setNotifications((prev) => prev.map((n) => (n.id === id ? { ...n, read: true } : n)));
    try {
      await mediflowApi.notifications.markRead(id);
    } catch {
      // ignore offline
    }
  }, []);

  const markAllNotificationsRead = useCallback(async () => {
    setNotifications((prev) => prev.map((n) => ({ ...n, read: true })));
    try {
      await mediflowApi.notifications.markAllRead();
    } catch {
      // ignore offline
    }
  }, []);

  const updateSettings = useCallback(
    (updates: Partial<HospitalSettings>) => {
      setSettings((prev) => ({ ...prev, ...updates }));
      appendAuditLog({
        category: 'System',
        actor: 'Hospital Systems Admin',
        actorType: 'Staff',
        action: 'Updated Platform Configuration',
        target: 'MediFlow Settings',
        details: `Modified keys: ${Object.keys(updates).join(', ')}`,
        status: 'Success',
      });
      addToast({
        title: 'Settings Saved',
        description: 'Hospital command configuration updated.',
        variant: 'success',
      });
    },
    [appendAuditLog, addToast]
  );

  return (
    <AppContext.Provider
      value={{
        theme,
        toggleTheme,
        sidebarCollapsed,
        setSidebarCollapsed,
        mobileNavOpen,
        setMobileNavOpen,
        hasPhiAccess,
        setHasPhiAccess,
        staffRole,
        setStaffRole,
        authSession,
        signInWithSupabase,
        signUpWithSupabase,
        signOutFromSupabase,
        resetPasswordWithSupabase,
        backendMode,
        isLoadingData,
        dataError,
        refreshData,
        dashboardStats,
        operatorProfile: {
          name: authSession.fullName || 'Dr. Jordan Hale',
          role: `${staffRole.charAt(0).toUpperCase() + staffRole.slice(1)} · ${authSession.isAuthenticated ? 'Supabase Auth' : 'Demo Session'}`,
          initials: (authSession.fullName || 'Jordan Hale')
            .split(' ')
            .map((s) => s[0] || '')
            .join('')
            .slice(0, 2)
            .toUpperCase(),
          shift: 'Day Command · 07:00–19:00',
        },
        patients,
        appointments,
        doctors,
        departments,
        journeys,
        escalations,
        documents,
        auditLogs,
        notifications,
        settings,
        voiceSession,
        setVoiceSession,
        toasts,
        addToast,
        dismissToast,
        confirmState,
        openConfirm,
        closeConfirm,
        registerPatient,
        updatePatient,
        verifyPatient,
        createAppointment,
        updateAppointment,
        updateAppointmentStatus,
        advanceJourneyStage,
        escalateJourney,
        acknowledgeEscalation,
        resolveEscalation,
        triggerNewEscalation,
        uploadKnowledgeDoc,
        reindexKnowledgeDoc,
        markNotificationRead,
        markAllNotificationsRead,
        updateSettings,
        appendAuditLog,
      }}
    >
      {children}
    </AppContext.Provider>
  );
};

export const useApp = () => {
  const ctx = useContext(AppContext);
  if (!ctx) throw new Error('useApp must be used inside AppProvider');
  return ctx;
};
