export type ThemeMode = 'light' | 'dark';

export type VerificationStatus = 'Verified' | 'Pending Verification' | 'Unverified';

export type AppointmentStatus =
  | 'Confirmed'
  | 'Checked-In'
  | 'In Consultation'
  | 'Completed'
  | 'Rescheduled'
  | 'Cancelled'
  | 'No-Show';

export type JourneyStageId =
  | 'first_contact'
  | 'registration'
  | 'verification'
  | 'booking'
  | 'pre_visit'
  | 'check_in'
  | 'consultation'
  | 'billing_reports'
  | 'follow_up';

export type JourneyStageStatus = 'completed' | 'active' | 'pending' | 'escalated';

export interface JourneyStage {
  id: JourneyStageId;
  order: number;
  label: string;
  status: JourneyStageStatus;
  timestamp?: string;
  actor?: string;
  notes?: string;
}

export interface OrchestrationStage12 {
  id: string;
  order: number;
  label: string;
  status: JourneyStageStatus;
  started_at?: string | null;
  completed_at?: string | null;
  responsible_staff?: string;
  notes?: string;
  patient_visible_progress?: string;
}

export interface PatientJourney {
  id: string;
  patientId: string;
  patientName: string;
  mrn: string;
  department: string;
  doctorName: string;
  overallStatus: 'On Track' | 'Action Required' | 'Escalated' | 'Completed';
  currentStageOrder: number;
  detailedStage?: string;
  detailedStageLabel?: string;
  detailedStageOrder?: number;
  previousStage?: string | null;
  nextStage?: string | null;
  updatedAt: string;
  stages: JourneyStage[];
  stages12?: OrchestrationStage12[];
  statusHistory?: Array<{
    id?: string;
    stage?: string;
    status?: string;
    description?: string;
    responsible_staff?: string;
    timestamp?: string;
  }>;
}

export interface StaffOrchestrationOverview {
  journey_overview: {
    active_journeys: number;
    in_hospital_patients: number;
    completed_journeys: number;
  };
  checkin_overview: {
    today_arrivals: number;
    pending_checkins: number;
    checked_in_patients: number;
  };
  queue_overview: {
    waiting_patients: number;
    called_patients: number;
    in_consultation: number;
    department_queues: Array<{
      department_id: string;
      department_name: string;
      waiting_count: number;
      in_consultation_count: number;
    }>;
    doctor_queues: Array<{
      doctor_id: string;
      doctor_name: string;
      department_name: string;
      room: string;
      serving_token: string | null;
      serving_patient: string | null;
      waiting_count: number;
    }>;
  };
  consultations_overview: {
    in_progress: number;
    completed: number;
  };
  billing_overview: {
    pending_bills: number;
    partially_paid_bills: number;
    completed_payments: number;
    total_outstanding_amount: number;
  };
  reports_overview: {
    processing: number;
    ready: number;
    delivered: number;
  };
  followups_overview: {
    upcoming: number;
    overdue: number;
    completed: number;
  };
}

export interface ConversationSummaryRecord {
  id: string;
  date: string;
  duration: string;
  language: string;
  intent: string;
  summary: string;
  outcome: string;
}

export interface FollowUpRecord {
  id: string;
  date: string;
  channel: 'AI Voice' | 'SMS' | 'Portal' | 'Nurse Call';
  status: 'Scheduled' | 'Completed' | 'Pending';
  note: string;
}

export interface Patient {
  id: string;
  mrn: string;
  fullName: string;
  dateOfBirth: string;
  gender: 'Female' | 'Male' | 'Non-binary';
  phone: string;
  email: string;
  address: string;
  preferredLanguage: string;
  insuranceProvider: string;
  insuranceMemberId: string;
  verificationStatus: VerificationStatus;
  emergencyContact: string;
  primaryDepartment: string;
  lastVisit: string;
  conversationHistory: ConversationSummaryRecord[];
  followUpRecords: FollowUpRecord[];
}

export interface Appointment {
  id: string;
  patientId: string;
  patientName: string;
  mrn: string;
  doctorId: string;
  doctorName: string;
  department: string;
  date: string; // YYYY-MM-DD
  timeSlot: string; // e.g., "09:30 AM"
  durationMinutes: number;
  visitType: 'New Consultation' | 'Follow-Up' | 'Diagnostic Review' | 'Urgent Slot';
  status: AppointmentStatus;
  room: string;
  bookedVia: 'MediFlow Voice AI' | 'Front Desk' | 'Patient Portal';
  notes?: string;
}

export interface Doctor {
  id: string;
  name: string;
  credentials: string;
  specialization: string;
  departmentId: string;
  departmentName: string;
  room: string;
  languages: string[];
  availabilityStatus: 'Available' | 'In Consultation' | 'On Rounds' | 'Off Duty';
  dailyCapacity: number;
  bookedToday: number;
  scheduleSummary: string;
  availableSlots: string[];
  avatarInitials: string;
}

export interface Department {
  id: string;
  name: string;
  floor: string;
  headOfDepartment: string;
  extension: string;
  activeDoctors: number;
  appointmentsToday: number;
  utilizationPercent: number;
  avgWaitMinutes: number;
  status: 'Normal Load' | 'High Demand' | 'Critical Triage';
}

export type EscalationSeverity = 'Critical' | 'High' | 'Moderate';
export type EscalationStatus = 'Active' | 'Acknowledged' | 'In Handoff' | 'Resolved';

export interface EmergencyEscalation {
  id: string;
  patientId: string;
  patientName: string;
  mrn: string;
  maskedPhone: string;
  fullPhone: string;
  maskedEmail: string;
  severity: EscalationSeverity;
  reason: string;
  triggerKeywords: string[];
  callSummary: string;
  escalatedAt: string;
  elapsedMinutes: number;
  assignedStaff: string;
  handoffStatus: EscalationStatus;
  department: string;
  callSessionId: string;
  resolutionNotes?: string;
}

export type DocumentCategory =
  | 'Department Policy'
  | 'Doctor Information'
  | 'Preparation Instructions'
  | 'Hospital FAQ';

export interface KnowledgeDocument {
  id: string;
  title: string;
  fileName: string;
  fileType: 'PDF' | 'DOCX';
  fileSize: string;
  category: DocumentCategory;
  department: string;
  documentStatus: 'Published' | 'Draft' | 'Archived';
  indexingStatus: 'Indexed' | 'Indexing' | 'Failed';
  chunkCount: number;
  lastUpdated: string;
  updatedBy: string;
}

export interface AuditLogEntry {
  id: string;
  timestamp: string;
  category: 'Call Record' | 'AI Action' | 'Appointment Change' | 'Staff Handoff' | 'Tool Execution' | 'System';
  actor: string;
  actorType: 'AI Receptionist' | 'Staff' | 'Safety Engine' | 'System';
  action: string;
  target: string;
  details: string;
  status: 'Success' | 'Escalated' | 'Warning';
  latencyMs?: number;
}

export interface HospitalNotification {
  id: string;
  title: string;
  description: string;
  timestamp: string;
  type: 'emergency' | 'handoff' | 'appointment' | 'system';
  read: boolean;
  route?: string;
}

export type VoiceState =
  | 'idle'
  | 'connecting'
  | 'listening'
  | 'processing'
  | 'speaking'
  | 'interrupted'
  | 'reconnecting'
  | 'escalated'
  | 'completed'
  | 'error';

export interface TranscriptTurn {
  id: string;
  turnId?: string;
  speaker: 'patient' | 'ai' | 'system';
  text: string;
  timestamp: string;
  language?: string;
  isPartial?: boolean;
}

export interface ToolExecutionEvent {
  id: string;
  toolName: string;
  status: 'completed' | 'running' | 'flagged';
  timestamp: string;
  payloadSummary: string;
  latencyMs: number;
}

export interface LiveVoiceSession {
  sessionId: string;
  patientId?: string;
  patientName: string;
  mrn?: string;
  verificationStatus: VerificationStatus;
  detectedLanguage: string;
  intent: string;
  conversationState?: string;
  collectedInfo?: Record<string, unknown>;
  durationSeconds: number;
  aiSummary: string;
  state: VoiceState;
  transcript: TranscriptTurn[];
  toolEvents: ToolExecutionEvent[];
}

export interface ToastItem {
  id: string;
  title: string;
  description?: string;
  variant: 'success' | 'info' | 'warning' | 'error';
}

export interface HospitalSettings {
  hospitalName: string;
  facilityCode: string;
  timezone: string;
  defaultLanguage: string;
  supportedLanguages: string[];
  aiVoiceModel: string;
  autoEscalationThreshold: 'Strict (Recommended)' | 'Balanced';
  requireDobVerification: boolean;
  piiMaskingInLogs: boolean;
  fastApiEndpoint: string;
  supabaseProjectRef: string;
}

export type AnalyticsDateRange = 'today' | 'yesterday' | '7d' | '30d' | 'custom';

export interface AnalyticsFilterParams {
  date_range: AnalyticsDateRange;
  start_date?: string;
  end_date?: string;
  department_id?: string;
  doctor_id?: string;
}

export interface PeriodComparison {
  previous_value: number | null;
  delta: number | null;
  delta_percent: number | null;
  sufficient_data: boolean;
  label: string;
}

export interface HospitalAnalyticsOverview {
  scope: {
    date_range: string;
    start_date: string;
    end_date: string;
    previous_start_date: string | null;
    previous_end_date: string | null;
    department_id?: string | null;
    doctor_id?: string | null;
    actor_role: string;
  };
  metrics: {
    total_patients_registered: number;
    patients_visiting_today: number;
    new_patients: number;
    returning_patients: number;
    appointments_scheduled_today: number;
    appointments_in_period: number;
    confirmed_appointments: number;
    completed_appointments: number;
    cancelled_appointments: number;
    no_show_appointments: number;
    active_patient_journeys: number;
    patients_checked_in: number;
    patients_waiting_for_consultation: number;
    completed_consultations: number;
    pending_followups: number;
  };
  comparisons: Record<string, PeriodComparison>;
  generated_at: string;
  backend_mode: string;
}

export interface DoctorPerformanceRow {
  doctor_id: string;
  doctor_name: string;
  department_id: string;
  department_name: string;
  specialization: string;
  availability_status: string;
  room: string;
  daily_capacity: number;
  appointments_scheduled: number;
  completed_consultations: number;
  cancelled_appointments: number;
  no_show_count: number;
  upcoming_appointments: number;
  workload_percent: number;
  avg_waiting_minutes: number | null;
  waiting_sample_count: number;
  waiting_data_status: string;
  avg_consultation_minutes: number | null;
  consultation_sample_count: number;
  consultation_data_status: string;
}

export interface DepartmentAnalyticsResponse {
  scope: Record<string, unknown>;
  departments: Array<{
    department_id: string;
    department_name: string;
    total_appointments: number;
    patients_waiting: number;
    consultations_completed: number;
    pending_appointments: number;
    cancelled_appointments: number;
    cancellation_rate: number;
    available_doctors: number;
    total_doctors: number;
    workload_percent: number;
    peak_hour_label: string;
  }>;
  peak_visiting_hours: Array<{ hour: string; visits: number }>;
  cancellation_trends: Array<{
    date: string;
    total: number;
    cancelled: number;
    no_show: number;
    cancellation_rate: number;
  }>;
}

export interface QueueAnalyticsResponse {
  scope: Record<string, unknown>;
  current_queue_size: number;
  total_queue_entries: number;
  avg_waiting_minutes: number | null;
  wait_time_data_status: string;
  queue_completion_rate: number | null;
  waiting_by_department: Array<{ department: string; waiting: number }>;
  waiting_by_doctor: Array<{ doctor: string; waiting: number }>;
  longest_waiting_patients: Array<{
    queue_id: string;
    token_number: string;
    department_name: string;
    doctor_name: string;
    priority_level: string;
    queue_status: string;
    waiting_minutes: number;
  }>;
  peak_queue_hours: Array<{ hour: string; entries: number }>;
  emergency_priority: {
    authorized: boolean;
    count: number | null;
    cases: Array<{
      queue_id: string;
      token_number: string;
      department_name: string;
      doctor_name: string;
      priority_reason: string;
      queue_status: string;
    }>;
    notice?: string;
  };
}

export interface FinancialAnalyticsResponse {
  scope: Record<string, unknown>;
  total_bills_generated: number;
  total_amount_billed: number;
  payments_received: number;
  outstanding_payments: number;
  partially_paid_bills: number;
  failed_payments: number;
  refunds_count: number;
  refunds_amount: number;
  payment_completion_rate: number | null;
  revenue_trends_by_date: Array<{ date: string; billed: number; received: number }>;
  department_billing_summary: Array<{
    department: string;
    bills_count: number;
    total_billed: number;
    payments_received: number;
    outstanding: number;
  }>;
  billing_data_disclaimer: string;
}

export interface PatientFlowAnalyticsResponse {
  scope: Record<string, unknown>;
  total_journeys: number;
  stages: Array<{
    stage_id: string;
    order: number;
    label: string;
    reached_count: number;
    currently_active_count: number;
    completed_count: number;
    reach_rate_percent: number;
  }>;
  bottleneck: {
    stage_id: string | null;
    label: string;
    active_patients: number;
    summary: string;
  };
}

export interface AiOperationalInsightsResponse {
  scope: Record<string, unknown>;
  gemini_used: boolean;
  generation_mode: string;
  refreshed: boolean;
  phi_excluded: boolean;
  clinical_advice_excluded: boolean;
  verified_facts: Array<{
    title: string;
    statement: string;
    underlying_metric: string;
    date_range: string;
    source: string;
  }>;
  ai_suggestions: Array<{
    title: string;
    statement: string;
    underlying_metric: string;
    date_range: string;
    source: string;
  }>;
  generated_at: string;
}
