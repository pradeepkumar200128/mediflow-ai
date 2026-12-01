-- MediFlow AI — Supabase Row Level Security (RLS)
-- Migration 002: Role-Based Access Control across all tables

-- Helper to fetch current authenticated user's hospital role
CREATE OR REPLACE FUNCTION public.get_user_role()
RETURNS TEXT AS $$
  SELECT role FROM public.profiles WHERE id = auth.uid();
$$ LANGUAGE sql STABLE SECURITY DEFINER;

CREATE OR REPLACE FUNCTION public.is_hospital_staff()
RETURNS BOOLEAN AS $$
  SELECT COALESCE(public.get_user_role() IN ('admin', 'receptionist', 'doctor', 'nurse', 'supervisor'), FALSE);
$$ LANGUAGE sql STABLE SECURITY DEFINER;

-- Enable RLS on every table
ALTER TABLE public.profiles ENABLE ROW LEVEL SECURITY;
ALTER TABLE public.departments ENABLE ROW LEVEL SECURITY;
ALTER TABLE public.doctors ENABLE ROW LEVEL SECURITY;
ALTER TABLE public.patients ENABLE ROW LEVEL SECURITY;
ALTER TABLE public.appointments ENABLE ROW LEVEL SECURITY;
ALTER TABLE public.conversations ENABLE ROW LEVEL SECURITY;
ALTER TABLE public.conversation_messages ENABLE ROW LEVEL SECURITY;
ALTER TABLE public.patient_journeys ENABLE ROW LEVEL SECURITY;
ALTER TABLE public.journey_events ENABLE ROW LEVEL SECURITY;
ALTER TABLE public.emergency_escalations ENABLE ROW LEVEL SECURITY;
ALTER TABLE public.notifications ENABLE ROW LEVEL SECURITY;
ALTER TABLE public.knowledge_documents ENABLE ROW LEVEL SECURITY;
ALTER TABLE public.audit_logs ENABLE ROW LEVEL SECURITY;

-- PROFILES: Staff can view profiles; users can view own profile; only admin can manage roles
CREATE POLICY profiles_self_or_staff_read ON public.profiles
  FOR SELECT USING (id = auth.uid() OR public.is_hospital_staff());

CREATE POLICY profiles_admin_write ON public.profiles
  FOR ALL USING (public.get_user_role() = 'admin')
  WITH CHECK (public.get_user_role() = 'admin');

-- DEPARTMENTS & DOCTORS: Readable by authenticated users; writable by admin/supervisor
CREATE POLICY departments_read ON public.departments
  FOR SELECT USING (auth.role() = 'authenticated');

CREATE POLICY departments_admin_manage ON public.departments
  FOR ALL USING (public.get_user_role() IN ('admin', 'supervisor'))
  WITH CHECK (public.get_user_role() IN ('admin', 'supervisor'));

CREATE POLICY doctors_read ON public.doctors
  FOR SELECT USING (auth.role() = 'authenticated');

CREATE POLICY doctors_admin_manage ON public.doctors
  FOR ALL USING (public.get_user_role() IN ('admin', 'supervisor'))
  WITH CHECK (public.get_user_role() IN ('admin', 'supervisor'));

-- PATIENTS: Staff can read; admin & receptionist can create/update; patients can ONLY read their own record
CREATE POLICY patients_staff_or_self_read ON public.patients
  FOR SELECT USING (
    public.is_hospital_staff()
    OR profile_id = auth.uid()
  );

CREATE POLICY patients_staff_insert ON public.patients
  FOR INSERT WITH CHECK (
    public.get_user_role() IN ('admin', 'receptionist', 'supervisor')
  );

CREATE POLICY patients_staff_update ON public.patients
  FOR UPDATE USING (
    public.get_user_role() IN ('admin', 'receptionist', 'nurse', 'doctor', 'supervisor')
  )
  WITH CHECK (
    public.get_user_role() IN ('admin', 'receptionist', 'nurse', 'doctor', 'supervisor')
  );

-- APPOINTMENTS: Staff can read; admin/receptionist/doctor can manage; patients see ONLY their own appointments
CREATE POLICY appointments_read ON public.appointments
  FOR SELECT USING (
    public.is_hospital_staff()
    OR EXISTS (
      SELECT 1 FROM public.patients p WHERE p.id = appointments.patient_id AND p.profile_id = auth.uid()
    )
  );

CREATE POLICY appointments_staff_write ON public.appointments
  FOR ALL USING (
    public.get_user_role() IN ('admin', 'receptionist', 'doctor', 'supervisor')
  )
  WITH CHECK (
    public.get_user_role() IN ('admin', 'receptionist', 'doctor', 'supervisor')
  );

-- CONVERSATIONS & MESSAGES: Never expose one patient's conversation to another patient; anonymous calls restricted to staff
CREATE POLICY conversations_read ON public.conversations
  FOR SELECT USING (
    public.is_hospital_staff()
    OR (
      identity_verified = TRUE
      AND EXISTS (
        SELECT 1 FROM public.patients p WHERE p.id = conversations.patient_id AND p.profile_id = auth.uid()
      )
    )
  );

CREATE POLICY conversations_staff_write ON public.conversations
  FOR ALL USING (public.is_hospital_staff())
  WITH CHECK (public.is_hospital_staff());

CREATE POLICY conv_messages_read ON public.conversation_messages
  FOR SELECT USING (
    public.is_hospital_staff()
    OR EXISTS (
      SELECT 1 FROM public.conversations c
      JOIN public.patients p ON p.id = c.patient_id
      WHERE c.id = conversation_messages.conversation_id
        AND c.identity_verified = TRUE
        AND p.profile_id = auth.uid()
    )
  );

CREATE POLICY conv_messages_staff_write ON public.conversation_messages
  FOR ALL USING (public.is_hospital_staff())
  WITH CHECK (public.is_hospital_staff());

-- PATIENT JOURNEYS & EVENTS: Staff access + patient read-only for own journey
CREATE POLICY journeys_read ON public.patient_journeys
  FOR SELECT USING (
    public.is_hospital_staff()
    OR EXISTS (
      SELECT 1 FROM public.patients p WHERE p.id = patient_journeys.patient_id AND p.profile_id = auth.uid()
    )
  );

CREATE POLICY journeys_staff_write ON public.patient_journeys
  FOR ALL USING (public.is_hospital_staff())
  WITH CHECK (public.is_hospital_staff());

CREATE POLICY journey_events_read ON public.journey_events
  FOR SELECT USING (
    public.is_hospital_staff()
    OR EXISTS (
      SELECT 1 FROM public.patient_journeys j
      JOIN public.patients p ON p.id = j.patient_id
      WHERE j.id = journey_events.journey_id AND p.profile_id = auth.uid()
    )
  );

CREATE POLICY journey_events_staff_write ON public.journey_events
  FOR ALL USING (public.is_hospital_staff())
  WITH CHECK (public.is_hospital_staff());

-- EMERGENCY ESCALATIONS: Staff only (nurses, doctors, supervisors, receptionists, admins)
CREATE POLICY escalations_staff_only ON public.emergency_escalations
  FOR ALL USING (public.is_hospital_staff())
  WITH CHECK (public.is_hospital_staff());

-- NOTIFICATIONS: Staff + own patient notifications
CREATE POLICY notifications_read ON public.notifications
  FOR SELECT USING (
    public.is_hospital_staff()
    OR EXISTS (
      SELECT 1 FROM public.patients p WHERE p.id = notifications.patient_id AND p.profile_id = auth.uid()
    )
  );

CREATE POLICY notifications_staff_write ON public.notifications
  FOR ALL USING (public.is_hospital_staff())
  WITH CHECK (public.is_hospital_staff());

-- KNOWLEDGE DOCUMENTS: Staff read; admin/supervisor manage
CREATE POLICY knowledge_staff_read ON public.knowledge_documents
  FOR SELECT USING (public.is_hospital_staff());

CREATE POLICY knowledge_admin_manage ON public.knowledge_documents
  FOR ALL USING (public.get_user_role() IN ('admin', 'supervisor'))
  WITH CHECK (public.get_user_role() IN ('admin', 'supervisor'));

-- AUDIT LOGS: Read-only for supervisor/admin/staff; append via staff or service role
CREATE POLICY audit_staff_read ON public.audit_logs
  FOR SELECT USING (public.get_user_role() IN ('admin', 'supervisor', 'receptionist', 'doctor', 'nurse'));

CREATE POLICY audit_staff_insert ON public.audit_logs
  FOR INSERT WITH CHECK (public.is_hospital_staff());
