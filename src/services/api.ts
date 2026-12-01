/**
 * MediFlow AI — Unified Backend & Supabase API Layer
 *
 * Integration hierarchy:
 * 1. FastAPI Backend (VITE_API_BASE_URL, e.g., http://localhost:8000/api/v1)
 *    - Enforces RBAC, transactional double-booking prevention, 10-stage journey state machine,
 *      deterministic safety rules, and writes to either Supabase (service role) or local SQLite.
 * 2. Supabase Direct Client (VITE_SUPABASE_URL + VITE_SUPABASE_ANON_KEY)
 *    - Handles Supabase Auth sessions & consolidated Realtime subscriptions.
 * 3. Graceful Local Demonstration Fallback when backend services are offline.
 *
 * Security: Service role key is NEVER stored or referenced in frontend code.
 */

import { isSupabaseConfigured, supabase } from '@/lib/supabase';

export interface BackendIntegrationConfig {
  fastApiBaseUrl: string;
  geminiLiveWsUrl: string;
  supabaseUrl: string;
  supabaseConfigured: boolean;
  mode: 'live' | 'demo';
}

function deriveWsUrlFromApiBase(apiBaseUrl: string): string {
  if (!apiBaseUrl) return '';
  const clean = apiBaseUrl.replace(/\/+$/, '');
  if (clean.startsWith('https://')) {
    return `wss://${clean.slice('https://'.length)}/voice/live`;
  }
  if (clean.startsWith('http://')) {
    return `ws://${clean.slice('http://'.length)}/voice/live`;
  }
  return '';
}

export const getIntegrationConfig = (): BackendIntegrationConfig => {
  const configuredApiBase = (import.meta.env.VITE_API_BASE_URL as string | undefined)?.trim() || '';
  const fastApiBaseUrl = configuredApiBase
    ? configuredApiBase.replace(/\/+$/, '')
    : import.meta.env.DEV
    ? 'http://localhost:8000/api/v1'
    : '';

  const explicitWsUrl = (import.meta.env.VITE_GEMINI_LIVE_WS_URL as string | undefined)?.trim() || '';
  const geminiLiveWsUrl = explicitWsUrl || deriveWsUrlFromApiBase(fastApiBaseUrl);
  const supabaseUrl = (import.meta.env.VITE_SUPABASE_URL as string | undefined)?.trim() || '';

  return {
    fastApiBaseUrl,
    geminiLiveWsUrl,
    supabaseUrl,
    supabaseConfigured: isSupabaseConfigured,
    mode: configuredApiBase || isSupabaseConfigured ? 'live' : 'demo',
  };
};

export interface DashboardOverviewStats {
  total_calls_today: number;
  active_conversations: number;
  avg_call_duration_seconds?: number;
  total_appointments: number;
  confirmed_appointments: number;
  rescheduled_appointments: number;
  cancelled_appointments: number;
  pending_escalations: number;
  resolved_escalations: number;
  journey_completion_rate: number;
  total_journeys: number;
  department_workload: {
    department_id: string;
    department_name: string;
    appointments_count: number;
    utilization_percent: number;
  }[];
  backend_mode: string;
}

async function getAuthHeaders(): Promise<Record<string, string>> {
  const headers: Record<string, string> = {
    'Content-Type': 'application/json',
    'x-demo-role': localStorage.getItem('mediflow-demo-role') || 'supervisor',
  };
  if (supabase) {
    const { data } = await supabase.auth.getSession();
    if (data.session?.access_token) {
      headers['Authorization'] = `Bearer ${data.session.access_token}`;
    }
  }
  return headers;
}

async function apiRequest<T>(
  endpoint: string,
  options?: RequestInit
): Promise<{ ok: boolean; data?: T; source: 'fastapi' | 'demo'; error?: string }> {
  const config = getIntegrationConfig();
  if (!config.fastApiBaseUrl) {
    return { ok: true, source: 'demo' };
  }

  try {
    const headers = await getAuthHeaders();
    const response = await fetch(`${config.fastApiBaseUrl}${endpoint}`, {
      ...options,
      headers: {
        ...headers,
        ...options?.headers,
      },
    });

    if (!response.ok) {
      let detail = response.statusText;
      try {
        const errJson = (await response.json()) as { detail?: string };
        if (errJson.detail) detail = errJson.detail;
      } catch {
        // ignore JSON parse error
      }
      throw new Error(detail);
    }

    const data = (await response.json()) as T;
    return { ok: true, data, source: 'fastapi' };
  } catch (err) {
    // Re-throw explicit HTTP domain errors (e.g., 409 conflict, 400 invalid journey, 403 RBAC)
    const msg = err instanceof Error ? err.message : String(err);
    const isNetworkOffline =
      err instanceof TypeError ||
      msg.includes('Failed to fetch') ||
      msg.includes('NetworkError') ||
      msg.includes('ECONNREFUSED');

    if (!isNetworkOffline) {
      throw err;
    }
    return { ok: true, source: 'demo' };
  }
}

export const mediflowApi = {
  system: {
    health: async () => {
      try {
        const base = getIntegrationConfig().fastApiBaseUrl.replace(/\/api\/v1$/, '');
        const res = await fetch(`${base}/health`);
        if (!res.ok) return null;
        return (await res.json()) as {
          status: string;
          environment?: string;
          database_mode: string;
          supabase_configured: boolean;
        };
      } catch {
        return null;
      }
    },
    dashboardOverview: () => apiRequest<DashboardOverviewStats>('/dashboard/overview'),
  },
  voice: {
    status: () =>
      apiRequest<{
        gemini_configured: boolean;
        gemini_live_model: string;
        supported_languages: string[];
        fallback_available: boolean;
        database_mode: string;
      }>('/voice/status'),
    fallbackTurn: (payload: {
      utterance: string;
      conversation_id?: string | null;
      language?: string;
      verified_patient_id?: string | null;
    }) =>
      apiRequest<{
        conversation_id: string;
        language: string;
        intent: string;
        state: string;
        reply: string;
        is_emergency: boolean;
        escalation?: Record<string, unknown> | null;
        tool_events: { tool: string; ok: boolean; summary?: string; result?: Record<string, unknown> }[];
        verified_patient_id?: string | null;
      }>('/voice/fallback-turn', {
        method: 'POST',
        body: JSON.stringify(payload),
      }),
    recoverConversation: (conversationId: string) =>
      apiRequest<{
        conversation: Record<string, unknown>;
        active_journey?: Record<string, unknown> | null;
      }>(`/voice/conversations/${conversationId}/recover`, { method: 'POST' }),
    startSession: (payload: { patient_id?: string; language?: string; intent?: string }) =>
      apiRequest('/conversations', {
        method: 'POST',
        body: JSON.stringify(payload),
      }),
    addMessage: (
      conversationId: string,
      payload: { speaker: 'patient' | 'ai' | 'system' | 'staff'; message_content: string }
    ) =>
      apiRequest(`/conversations/${conversationId}/messages`, {
        method: 'POST',
        body: JSON.stringify(payload),
      }),
    verifyAndLink: (conversationId: string, patientId: string) =>
      apiRequest(`/conversations/${conversationId}/verify-link`, {
        method: 'POST',
        body: JSON.stringify({ patient_id: patientId }),
      }),
    endSession: (conversationId: string, summary: string, status: 'completed' | 'escalated' = 'completed') =>
      apiRequest(`/conversations/${conversationId}/end`, {
        method: 'POST',
        body: JSON.stringify({ summary, status }),
      }),
  },
  patients: {
    list: (search?: string) =>
      apiRequest<Record<string, unknown>[]>(
        `/patients${search ? `?search=${encodeURIComponent(search)}` : ''}`
      ),
    getDetail: (patientId: string) =>
      apiRequest<Record<string, unknown>>(`/patients/${patientId}`),
    register: (payload: Record<string, unknown>) =>
      apiRequest<Record<string, unknown>>('/patients', {
        method: 'POST',
        body: JSON.stringify(payload),
      }),
    update: (patientId: string, payload: Record<string, unknown>) =>
      apiRequest<Record<string, unknown>>(`/patients/${patientId}`, {
        method: 'PATCH',
        body: JSON.stringify(payload),
      }),
    verify: (patientId: string, verificationStatus = 'Verified') =>
      apiRequest<Record<string, unknown>>(`/patients/${patientId}/verify`, {
        method: 'POST',
        body: JSON.stringify({ verification_status: verificationStatus }),
      }),
  },
  departments: {
    list: () => apiRequest<Record<string, unknown>[]>('/departments'),
  },
  doctors: {
    list: () => apiRequest<Record<string, unknown>[]>('/doctors'),
  },
  notifications: {
    list: () => apiRequest<Record<string, unknown>[]>('/notifications'),
    markRead: (notificationId: string) =>
      apiRequest(`/notifications/${notificationId}/read`, { method: 'POST' }),
    markAllRead: () => apiRequest('/notifications/read-all', { method: 'POST' }),
  },
  auth: {
    me: () => apiRequest<Record<string, unknown>>('/auth/me'),
    syncProfile: (payload: { full_name: string; role?: string; department?: string }) =>
      apiRequest<Record<string, unknown>>('/auth/sync-profile', {
        method: 'POST',
        body: JSON.stringify(payload),
      }),
    updateUserRole: (userId: string, role: string, department?: string) =>
      apiRequest<Record<string, unknown>>(`/auth/users/${encodeURIComponent(userId)}/role`, {
        method: 'POST',
        body: JSON.stringify({ role, department }),
      }),
    recordSecurityEvent: (payload: {
      event_type: 'auth_login_success' | 'auth_login_failed' | 'auth_logout' | 'auth_password_reset_requested';
      email_masked?: string;
      outcome?: 'Success' | 'Warning';
      note?: string;
    }) =>
      apiRequest<Record<string, unknown>>('/auth/security-event', {
        method: 'POST',
        body: JSON.stringify(payload),
      }),
  },
  appointments: {
    list: () => apiRequest<Record<string, unknown>[]>('/appointments'),
    availability: (doctorId: string, date: string) =>
      apiRequest<{ available_slots: string[]; booked_slots: string[] }>(
        `/appointments/availability/${doctorId}?date=${encodeURIComponent(date)}`
      ),
    create: (payload: Record<string, unknown>) =>
      apiRequest<Record<string, unknown>>('/appointments', {
        method: 'POST',
        body: JSON.stringify(payload),
      }),
    reschedule: (
      appointmentId: string,
      payload: { appointment_date: string; appointment_time: string; notes?: string }
    ) =>
      apiRequest<Record<string, unknown>>(`/appointments/${appointmentId}/reschedule`, {
        method: 'PATCH',
        body: JSON.stringify(payload),
      }),
    updateStatus: (appointmentId: string, status: string) =>
      apiRequest<Record<string, unknown>>(`/appointments/${appointmentId}/status`, {
        method: 'PATCH',
        body: JSON.stringify({ appointment_status: status }),
      }),
  },
  journey: {
    list: () => apiRequest<Record<string, unknown>[]>('/journeys'),
    transitionStage: (
      journeyId: string,
      targetStage: string,
      notes?: string,
      allowReschedule = false
    ) =>
      apiRequest(`/journeys/${journeyId}/transition`, {
        method: 'POST',
        body: JSON.stringify({
          target_stage: targetStage,
          notes,
          allow_reschedule: allowReschedule,
        }),
      }),
  },
  escalations: {
    list: () => apiRequest<Record<string, unknown>[]>('/escalations'),
    evaluateSafety: (utterance: string, patientId?: string, conversationId?: string) =>
      apiRequest<{
        is_emergency: boolean;
        urgency_level: string;
        matched_keywords: string[];
        escalation_reason: string;
        recommended_department: string;
        safe_directive: string;
      }>('/escalations/evaluate', {
        method: 'POST',
        body: JSON.stringify({
          utterance,
          patient_id: patientId,
          conversation_id: conversationId,
        }),
      }),
    create: (payload: Record<string, unknown>) =>
      apiRequest('/escalations', {
        method: 'POST',
        body: JSON.stringify(payload),
      }),
    acknowledge: (escalationId: string, staffName: string) =>
      apiRequest(`/escalations/${escalationId}/acknowledge`, {
        method: 'POST',
        body: JSON.stringify({ assigned_staff_name: staffName }),
      }),
    resolve: (escalationId: string, resolutionNotes: string) =>
      apiRequest(`/escalations/${escalationId}/resolve`, {
        method: 'POST',
        body: JSON.stringify({ resolution_notes: resolutionNotes }),
      }),
  },
  knowledgeBase: {
    list: () => apiRequest<Record<string, unknown>[]>('/knowledge/documents'),
    uploadDocument: (metadata: Record<string, unknown>) =>
      apiRequest('/knowledge/documents', {
        method: 'POST',
        body: JSON.stringify(metadata),
      }),
    reindexDocument: (documentId: string) =>
      apiRequest(`/knowledge/documents/${documentId}/reindex`, { method: 'POST' }),
  },
  audit: {
    list: (params?: {
      category?: string;
      status?: string;
      search?: string;
      user?: string;
      role?: string;
      event_type?: string;
      start_date?: string;
      end_date?: string;
      limit?: number;
    }) => {
      const sp = new URLSearchParams();
      if (params?.category) sp.set('category', params.category);
      if (params?.status) sp.set('status', params.status);
      if (params?.search) sp.set('search', params.search);
      if (params?.user) sp.set('user', params.user);
      if (params?.role) sp.set('role', params.role);
      if (params?.event_type) sp.set('event_type', params.event_type);
      if (params?.start_date) sp.set('start_date', params.start_date);
      if (params?.end_date) sp.set('end_date', params.end_date);
      if (params?.limit) sp.set('limit', String(params.limit));
      const qs = sp.toString();
      return apiRequest<Record<string, unknown>[]>(`/audit${qs ? `?${qs}` : ''}`);
    },
  },
  security: {
    summary: (limit = 200) => apiRequest<Record<string, unknown>>(`/security/summary?limit=${limit}`),
  },
  documents: {
    uploadReport: async (reportId: string, file: File) => {
      const config = getIntegrationConfig();
      const headers = await getAuthHeaders();
      delete headers['Content-Type'];
      const fd = new FormData();
      fd.append('file', file);
      const res = await fetch(`${config.fastApiBaseUrl}/documents/reports/${encodeURIComponent(reportId)}/upload`, {
        method: 'POST',
        headers,
        body: fd,
      });
      if (!res.ok) {
        const j = (await res.json().catch(() => ({}))) as { detail?: string };
        throw new Error(j.detail || res.statusText);
      }
      return (await res.json()) as Record<string, unknown>;
    },
    downloadReport: async (reportId: string) => {
      const config = getIntegrationConfig();
      const headers = await getAuthHeaders();
      const res = await fetch(`${config.fastApiBaseUrl}/documents/reports/${encodeURIComponent(reportId)}/download`, {
        headers,
      });
      if (!res.ok) {
        const j = (await res.json().catch(() => ({}))) as { detail?: string };
        throw new Error(j.detail || res.statusText);
      }
      const disp = res.headers.get('Content-Disposition') || '';
      const m = /filename="([^"]+)"/.exec(disp);
      return { blob: await res.blob(), filename: m?.[1] || `report-${reportId}.pdf` };
    },
  },
  orchestration: {
    staffOverview: () => apiRequest<Record<string, unknown>>('/orchestration/staff-overview'),
    patientDashboard: (patientId: string) =>
      apiRequest<Record<string, unknown>>(
        `/orchestration/patient-dashboard?patient_id=${encodeURIComponent(patientId)}`
      ),
    searchCheckinCandidates: (q = '') =>
      apiRequest<Record<string, unknown>[]>(
        `/orchestration/checkins/search?q=${encodeURIComponent(q)}`
      ),
    listCheckins: (patientId?: string) =>
      apiRequest<Record<string, unknown>[]>(
        `/orchestration/checkins${patientId ? `?patient_id=${encodeURIComponent(patientId)}` : ''}`
      ),
    createCheckin: (payload: {
      appointment_id: string;
      notes?: string;
      auto_assign_queue?: boolean;
      priority_level?: 'Normal' | 'Urgent' | 'Emergency';
      priority_reason?: string;
    }) =>
      apiRequest<Record<string, unknown>>('/orchestration/checkins', {
        method: 'POST',
        body: JSON.stringify(payload),
      }),
    correctCheckin: (
      checkinId: string,
      payload: { doctor_id?: string; department_id?: string; checkin_status?: string; notes?: string }
    ) =>
      apiRequest<Record<string, unknown>>(`/orchestration/checkins/${checkinId}`, {
        method: 'PATCH',
        body: JSON.stringify(payload),
      }),
    listQueues: (params?: { department_id?: string; doctor_id?: string; queue_date?: string }) => {
      const sp = new URLSearchParams();
      if (params?.department_id) sp.set('department_id', params.department_id);
      if (params?.doctor_id) sp.set('doctor_id', params.doctor_id);
      if (params?.queue_date) sp.set('queue_date', params.queue_date);
      const qs = sp.toString();
      return apiRequest<Record<string, unknown>[]>(`/orchestration/queues${qs ? `?${qs}` : ''}`);
    },
    callNextPatient: (doctorId: string, queueDate?: string) =>
      apiRequest<Record<string, unknown>>('/orchestration/queues/call-next', {
        method: 'POST',
        body: JSON.stringify({ doctor_id: doctorId, queue_date: queueDate }),
      }),
    updateQueueStatus: (queueId: string, queueStatus: string, notes?: string) =>
      apiRequest<Record<string, unknown>>(`/orchestration/queues/${queueId}/status`, {
        method: 'PATCH',
        body: JSON.stringify({ queue_status: queueStatus, notes }),
      }),
    reassignQueue: (
      queueId: string,
      payload: {
        target_doctor_id: string;
        priority_level?: 'Normal' | 'Urgent' | 'Emergency';
        priority_reason?: string;
        notes?: string;
      }
    ) =>
      apiRequest<Record<string, unknown>>(`/orchestration/queues/${queueId}/reassign`, {
        method: 'PATCH',
        body: JSON.stringify(payload),
      }),
    listBills: (patientId?: string) =>
      apiRequest<Record<string, unknown>[]>(
        `/orchestration/billing${patientId ? `?patient_id=${encodeURIComponent(patientId)}` : ''}`
      ),
    createBill: (payload: {
      patient_id: string;
      appointment_id?: string;
      total_amount: number;
      amount_paid?: number;
      payment_status?: string;
      transaction_reference?: string;
      notes?: string;
    }) =>
      apiRequest<Record<string, unknown>>('/orchestration/billing', {
        method: 'POST',
        body: JSON.stringify(payload),
      }),
    updateBill: (
      billId: string,
      payload: {
        total_amount?: number;
        amount_paid?: number;
        payment_status?: string;
        transaction_reference?: string;
        notes?: string;
      }
    ) =>
      apiRequest<Record<string, unknown>>(`/orchestration/billing/${billId}`, {
        method: 'PATCH',
        body: JSON.stringify(payload),
      }),
    listReports: (patientId?: string) =>
      apiRequest<Record<string, unknown>[]>(
        `/orchestration/reports${patientId ? `?patient_id=${encodeURIComponent(patientId)}` : ''}`
      ),
    createReport: (payload: {
      patient_id: string;
      doctor_id?: string;
      department_id?: string;
      test_name: string;
      report_status?: string;
      document_name?: string;
      notes?: string;
    }) =>
      apiRequest<Record<string, unknown>>('/orchestration/reports', {
        method: 'POST',
        body: JSON.stringify(payload),
      }),
    updateReport: (
      reportId: string,
      payload: { report_status?: string; document_name?: string; storage_path?: string; notes?: string }
    ) =>
      apiRequest<Record<string, unknown>>(`/orchestration/reports/${reportId}`, {
        method: 'PATCH',
        body: JSON.stringify(payload),
      }),
    listFollowups: (patientId?: string) =>
      apiRequest<Record<string, unknown>[]>(
        `/orchestration/followups${patientId ? `?patient_id=${encodeURIComponent(patientId)}` : ''}`
      ),
    scheduleFollowup: (payload: {
      patient_id: string;
      doctor_id: string;
      department_id?: string;
      follow_up_date: string;
      follow_up_time?: string;
      notes?: string;
    }) =>
      apiRequest<Record<string, unknown>>('/orchestration/followups', {
        method: 'POST',
        body: JSON.stringify(payload),
      }),
  },
  analytics: {
    _qs: (params: {
      date_range?: string;
      start_date?: string;
      end_date?: string;
      department_id?: string;
      doctor_id?: string;
    }) => {
      const sp = new URLSearchParams();
      if (params.date_range) sp.set('date_range', params.date_range);
      if (params.start_date) sp.set('start_date', params.start_date);
      if (params.end_date) sp.set('end_date', params.end_date);
      if (params.department_id) sp.set('department_id', params.department_id);
      if (params.doctor_id) sp.set('doctor_id', params.doctor_id);
      const s = sp.toString();
      return s ? `?${s}` : '';
    },
    overview: (params: Record<string, string | undefined>) =>
      apiRequest<Record<string, unknown>>(`/analytics/overview${mediflowApi.analytics._qs(params)}`),
    doctors: (params: Record<string, string | undefined>) =>
      apiRequest<Record<string, unknown>>(`/analytics/doctors${mediflowApi.analytics._qs(params)}`),
    departments: (params: Record<string, string | undefined>) =>
      apiRequest<Record<string, unknown>>(`/analytics/departments${mediflowApi.analytics._qs(params)}`),
    queues: (params: Record<string, string | undefined>) =>
      apiRequest<Record<string, unknown>>(`/analytics/queues${mediflowApi.analytics._qs(params)}`),
    financial: (params: Record<string, string | undefined>) =>
      apiRequest<Record<string, unknown>>(`/analytics/financial${mediflowApi.analytics._qs(params)}`),
    patientFlow: (params: Record<string, string | undefined>) =>
      apiRequest<Record<string, unknown>>(`/analytics/patient-flow${mediflowApi.analytics._qs(params)}`),
    aiInsights: (params: Record<string, string | undefined>) =>
      apiRequest<Record<string, unknown>>(`/analytics/ai-insights${mediflowApi.analytics._qs(params)}`),
    refreshAiInsights: (params: Record<string, string | undefined>) =>
      apiRequest<Record<string, unknown>>(`/analytics/ai-insights/refresh${mediflowApi.analytics._qs(params)}`, {
        method: 'POST',
      }),
    exportReport: async (params: {
      report_type: string;
      export_format: 'csv' | 'pdf';
      date_range?: string;
      start_date?: string;
      end_date?: string;
      department_id?: string;
      doctor_id?: string;
    }): Promise<{ blob: Blob; filename: string }> => {
      const config = getIntegrationConfig();
      const headers = await getAuthHeaders();
      const sp = new URLSearchParams();
      sp.set('report_type', params.report_type);
      sp.set('export_format', params.export_format);
      if (params.date_range) sp.set('date_range', params.date_range);
      if (params.start_date) sp.set('start_date', params.start_date);
      if (params.end_date) sp.set('end_date', params.end_date);
      if (params.department_id) sp.set('department_id', params.department_id);
      if (params.doctor_id) sp.set('doctor_id', params.doctor_id);

      const response = await fetch(`${config.fastApiBaseUrl}/analytics/export?${sp.toString()}`, {
        headers,
      });
      if (!response.ok) {
        let detail = response.statusText;
        try {
          const j = (await response.json()) as { detail?: string };
          if (j.detail) detail = j.detail;
        } catch {
          // ignore
        }
        throw new Error(detail);
      }
      const disp = response.headers.get('Content-Disposition') || '';
      const m = /filename="([^"]+)"/.exec(disp);
      const filename =
        m?.[1] || `mediflow-${params.report_type}-${params.date_range || '7d'}.${params.export_format}`;
      const blob = await response.blob();
      return { blob, filename };
    },
  },
};
