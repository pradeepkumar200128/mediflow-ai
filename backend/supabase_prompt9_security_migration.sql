-- =============================================================================
-- MediFlow AI — Prompt 9: Enterprise Security, RLS & Audit Log Hardening
-- Idempotent PostgreSQL / Supabase RLS audit & policy migration covering all tables.
-- Review and execute inside Supabase Dashboard -> SQL Editor as postgres/owner.
-- =============================================================================

-- Helper function: look up authoritative role cleanly without RLS recursion
CREATE OR REPLACE FUNCTION public.mediflow_actor_role()
RETURNS TEXT
LANGUAGE sql
STABLE
SECURITY DEFINER
SET search_path = public
AS $$
  SELECT COALESCE(
    (SELECT role FROM public.profiles WHERE id = auth.uid() LIMIT 1),
    'patient'
  );
$$;

-- 1. Enable RLS on ALL hospital tables
ALTER TABLE public.profiles ENABLE ROW LEVEL SECURITY;
ALTER TABLE public.patients ENABLE ROW LEVEL SECURITY;
ALTER TABLE public.doctors ENABLE ROW LEVEL SECURITY;
ALTER TABLE public.departments ENABLE ROW LEVEL SECURITY;
ALTER TABLE public.appointments ENABLE ROW LEVEL SECURITY;
ALTER TABLE public.conversations ENABLE ROW LEVEL SECURITY;
ALTER TABLE public.conversation_messages ENABLE ROW LEVEL SECURITY;
ALTER TABLE public.patient_journeys ENABLE ROW LEVEL SECURITY;
ALTER TABLE public.journey_events ENABLE ROW LEVEL SECURITY;
ALTER TABLE public.emergency_escalations ENABLE ROW LEVEL SECURITY;
ALTER TABLE public.notifications ENABLE ROW LEVEL SECURITY;
ALTER TABLE public.knowledge_documents ENABLE ROW LEVEL SECURITY;
ALTER TABLE public.audit_logs ENABLE ROW LEVEL SECURITY;

-- 2. PROFILES: Users may read own profile; Admins read all; prevent ordinary self-role elevation
DROP POLICY IF EXISTS "profiles_select_self_or_admin" ON public.profiles;
CREATE POLICY "profiles_select_self_or_admin" ON public.profiles
  FOR SELECT USING (id = auth.uid() OR public.mediflow_actor_role() IN ('admin', 'supervisor'));

DROP POLICY IF EXISTS "profiles_update_self_safe" ON public.profiles;
CREATE POLICY "profiles_update_self_safe" ON public.profiles
  FOR UPDATE USING (id = auth.uid() OR public.mediflow_actor_role() = 'admin')
  WITH CHECK (id = auth.uid() OR public.mediflow_actor_role() = 'admin');

DROP POLICY IF EXISTS "profiles_insert_self_patient" ON public.profiles;
CREATE POLICY "profiles_insert_self_patient" ON public.profiles
  FOR INSERT WITH CHECK (id = auth.uid() AND role = 'patient');

CREATE OR REPLACE FUNCTION public.prevent_profile_role_escalation()
RETURNS TRIGGER
LANGUAGE plpgsql
SECURITY DEFINER
SET search_path = public
AS $$
BEGIN
  -- Allow server-side postgres/service_role or existing admin, block ordinary users changing role
  IF auth.uid() IS NOT NULL
     AND NEW.role IS DISTINCT FROM OLD.role
     AND public.mediflow_actor_role() <> 'admin' THEN
    RAISE EXCEPTION 'Security violation: users cannot assign or modify their own hospital role.';
  END IF;
  RETURN NEW;
END;
$$;

DROP TRIGGER IF EXISTS trg_prevent_profile_role_escalation ON public.profiles;
CREATE TRIGGER trg_prevent_profile_role_escalation
  BEFORE UPDATE ON public.profiles
  FOR EACH ROW
  EXECUTE FUNCTION public.prevent_profile_role_escalation();

-- 3. DEPARTMENTS & DOCTORS: Authenticated read; Admin/Supervisor write
DROP POLICY IF EXISTS "departments_auth_read" ON public.departments;
CREATE POLICY "departments_auth_read" ON public.departments
  FOR SELECT USING (auth.uid() IS NOT NULL);

DROP POLICY IF EXISTS "departments_admin_write" ON public.departments;
CREATE POLICY "departments_admin_write" ON public.departments
  FOR ALL USING (public.mediflow_actor_role() IN ('admin', 'supervisor'))
  WITH CHECK (public.mediflow_actor_role() IN ('admin', 'supervisor'));

DROP POLICY IF EXISTS "doctors_auth_read" ON public.doctors;
CREATE POLICY "doctors_auth_read" ON public.doctors
  FOR SELECT USING (auth.uid() IS NOT NULL);

DROP POLICY IF EXISTS "doctors_admin_write" ON public.doctors;
CREATE POLICY "doctors_admin_write" ON public.doctors
  FOR ALL USING (public.mediflow_actor_role() IN ('admin', 'supervisor'))
  WITH CHECK (public.mediflow_actor_role() IN ('admin', 'supervisor'));

-- 4. PATIENTS: Staff clinical/intake roles + patient self-access only (no cross-patient access)
DROP POLICY IF EXISTS "patients_staff_select" ON public.patients;
CREATE POLICY "patients_staff_select" ON public.patients
  FOR SELECT USING (
    public.mediflow_actor_role() IN ('admin', 'receptionist', 'doctor', 'nurse', 'supervisor')
    OR profile_id = auth.uid()
  );

DROP POLICY IF EXISTS "patients_intake_insert" ON public.patients;
CREATE POLICY "patients_intake_insert" ON public.patients
  FOR INSERT WITH CHECK (public.mediflow_actor_role() IN ('admin', 'receptionist', 'supervisor'));

DROP POLICY IF EXISTS "patients_staff_update" ON public.patients;
CREATE POLICY "patients_staff_update" ON public.patients
  FOR UPDATE USING (public.mediflow_actor_role() IN ('admin', 'receptionist', 'doctor', 'nurse', 'supervisor'))
  WITH CHECK (public.mediflow_actor_role() IN ('admin', 'receptionist', 'doctor', 'nurse', 'supervisor'));

-- 5. APPOINTMENTS: Staff roles + patient self-read
DROP POLICY IF EXISTS "appointments_role_select" ON public.appointments;
CREATE POLICY "appointments_role_select" ON public.appointments
  FOR SELECT USING (
    public.mediflow_actor_role() IN ('admin', 'receptionist', 'doctor', 'nurse', 'supervisor')
    OR EXISTS (SELECT 1 FROM public.patients pat WHERE pat.id = appointments.patient_id AND pat.profile_id = auth.uid())
  );

DROP POLICY IF EXISTS "appointments_staff_insert" ON public.appointments;
CREATE POLICY "appointments_staff_insert" ON public.appointments
  FOR INSERT WITH CHECK (public.mediflow_actor_role() IN ('admin', 'receptionist', 'doctor', 'supervisor'));

DROP POLICY IF EXISTS "appointments_staff_update" ON public.appointments;
CREATE POLICY "appointments_staff_update" ON public.appointments
  FOR UPDATE USING (public.mediflow_actor_role() IN ('admin', 'receptionist', 'doctor', 'nurse', 'supervisor'))
  WITH CHECK (public.mediflow_actor_role() IN ('admin', 'receptionist', 'doctor', 'nurse', 'supervisor'));

-- 6. CONVERSATIONS & MESSAGES: Staff + verified owner only
DROP POLICY IF EXISTS "conversations_select_scoped" ON public.conversations;
CREATE POLICY "conversations_select_scoped" ON public.conversations
  FOR SELECT USING (
    public.mediflow_actor_role() IN ('admin', 'supervisor', 'receptionist', 'doctor', 'nurse')
    OR (identity_verified = true AND EXISTS (SELECT 1 FROM public.patients pat WHERE pat.id = conversations.patient_id AND pat.profile_id = auth.uid()))
  );

DROP POLICY IF EXISTS "conv_messages_select_scoped" ON public.conversation_messages;
CREATE POLICY "conv_messages_select_scoped" ON public.conversation_messages
  FOR SELECT USING (
    public.mediflow_actor_role() IN ('admin', 'supervisor', 'receptionist', 'doctor', 'nurse')
    OR EXISTS (
      SELECT 1 FROM public.conversations c
      JOIN public.patients pat ON pat.id = c.patient_id
      WHERE c.id = conversation_messages.conversation_id AND c.identity_verified = true AND pat.profile_id = auth.uid()
    )
  );

-- 7. PATIENT JOURNEYS & EVENTS
DROP POLICY IF EXISTS "journeys_select_scoped" ON public.patient_journeys;
CREATE POLICY "journeys_select_scoped" ON public.patient_journeys
  FOR SELECT USING (
    public.mediflow_actor_role() IN ('admin', 'supervisor', 'receptionist', 'doctor', 'nurse')
    OR EXISTS (SELECT 1 FROM public.patients pat WHERE pat.id = patient_journeys.patient_id AND pat.profile_id = auth.uid())
  );

DROP POLICY IF EXISTS "journey_events_select_scoped" ON public.journey_events;
CREATE POLICY "journey_events_select_scoped" ON public.journey_events
  FOR SELECT USING (
    public.mediflow_actor_role() IN ('admin', 'supervisor', 'receptionist', 'doctor', 'nurse')
    OR EXISTS (
      SELECT 1 FROM public.patient_journeys pj
      JOIN public.patients pat ON pat.id = pj.patient_id
      WHERE pj.id = journey_events.journey_id AND pat.profile_id = auth.uid() AND stage NOT LIKE '\_state\_%'
    )
  );

-- 8. ESCALATIONS, NOTIFICATIONS & KNOWLEDGE DOCUMENTS
DROP POLICY IF EXISTS "escalations_staff_only" ON public.emergency_escalations;
CREATE POLICY "escalations_staff_only" ON public.emergency_escalations
  FOR ALL USING (public.mediflow_actor_role() IN ('admin', 'supervisor', 'receptionist', 'doctor', 'nurse'))
  WITH CHECK (public.mediflow_actor_role() IN ('admin', 'supervisor', 'receptionist', 'doctor', 'nurse'));

DROP POLICY IF EXISTS "notifications_staff_only" ON public.notifications;
CREATE POLICY "notifications_staff_only" ON public.notifications
  FOR ALL USING (public.mediflow_actor_role() IN ('admin', 'supervisor', 'receptionist', 'doctor', 'nurse'))
  WITH CHECK (public.mediflow_actor_role() IN ('admin', 'supervisor', 'receptionist', 'doctor', 'nurse'));

DROP POLICY IF EXISTS "kb_read_staff_or_published" ON public.knowledge_documents;
CREATE POLICY "kb_read_staff_or_published" ON public.knowledge_documents
  FOR SELECT USING (
    document_status = 'Published'
    OR public.mediflow_actor_role() IN ('admin', 'supervisor')
  );

DROP POLICY IF EXISTS "kb_admin_supervisor_write" ON public.knowledge_documents;
CREATE POLICY "kb_admin_supervisor_write" ON public.knowledge_documents
  FOR ALL USING (public.mediflow_actor_role() IN ('admin', 'supervisor'))
  WITH CHECK (public.mediflow_actor_role() IN ('admin', 'supervisor'));

-- 9. AUDIT LOGS: Read strictly restricted to Admin/Supervisor; append-only (NO UPDATE/DELETE!)
DROP POLICY IF EXISTS "audit_logs_admin_supervisor_read" ON public.audit_logs;
CREATE POLICY "audit_logs_admin_supervisor_read" ON public.audit_logs
  FOR SELECT USING (public.mediflow_actor_role() IN ('admin', 'supervisor'));

DROP POLICY IF EXISTS "audit_logs_append_only_insert" ON public.audit_logs;
CREATE POLICY "audit_logs_append_only_insert" ON public.audit_logs
  FOR INSERT WITH CHECK (auth.uid() IS NOT NULL);

REVOKE UPDATE, DELETE ON public.audit_logs FROM anon, authenticated;

CREATE OR REPLACE FUNCTION public.prevent_audit_log_mutation()
RETURNS TRIGGER
LANGUAGE plpgsql
AS $$
BEGIN
  RAISE EXCEPTION 'Audit logs are strictly immutable and cannot be modified or deleted.';
END;
$$;

DROP TRIGGER IF EXISTS trg_immutable_audit_logs ON public.audit_logs;
CREATE TRIGGER trg_immutable_audit_logs
  BEFORE UPDATE OR DELETE ON public.audit_logs
  FOR EACH ROW
  EXECUTE FUNCTION public.prevent_audit_log_mutation();

-- 10. Private Storage Bucket for Diagnostic Reports (no anonymous public read)
INSERT INTO storage.buckets (id, name, public)
VALUES ('lab-reports-private', 'lab-reports-private', false)
ON CONFLICT (id) DO UPDATE SET public = false;
