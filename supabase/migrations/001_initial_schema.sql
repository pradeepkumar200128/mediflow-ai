-- MediFlow AI — Supabase PostgreSQL Schema
-- Migration 001: Core Tables, Enums, Constraints, and Indexes

CREATE EXTENSION IF NOT EXISTS "pgcrypto";

-- A. profiles
CREATE TABLE IF NOT EXISTS public.profiles (
  id UUID PRIMARY KEY REFERENCES auth.users(id) ON DELETE CASCADE,
  full_name TEXT NOT NULL,
  email TEXT UNIQUE NOT NULL,
  phone TEXT,
  role TEXT NOT NULL CHECK (role IN ('admin', 'receptionist', 'doctor', 'nurse', 'supervisor', 'patient')),
  department TEXT,
  avatar_url TEXT,
  created_at TIMESTAMPTZ NOT NULL DEFAULT NOW()
);

CREATE INDEX IF NOT EXISTS idx_profiles_role ON public.profiles(role);

-- D. departments
CREATE TABLE IF NOT EXISTS public.departments (
  id UUID PRIMARY KEY DEFAULT gen_random_uuid(),
  department_name TEXT NOT NULL UNIQUE,
  description TEXT NOT NULL DEFAULT '',
  location TEXT NOT NULL DEFAULT '',
  contact_number TEXT NOT NULL DEFAULT '',
  created_at TIMESTAMPTZ NOT NULL DEFAULT NOW()
);

-- C. doctors
CREATE TABLE IF NOT EXISTS public.doctors (
  id UUID PRIMARY KEY DEFAULT gen_random_uuid(),
  profile_id UUID REFERENCES public.profiles(id) ON DELETE SET NULL,
  full_name TEXT NOT NULL,
  specialization TEXT NOT NULL,
  department_id UUID NOT NULL REFERENCES public.departments(id) ON DELETE RESTRICT,
  experience TEXT NOT NULL DEFAULT '10+ years',
  consultation_duration INTEGER NOT NULL DEFAULT 30 CHECK (consultation_duration > 0 AND consultation_duration <= 180),
  availability_status TEXT NOT NULL DEFAULT 'Available' CHECK (availability_status IN ('Available', 'In Consultation', 'On Rounds', 'Off Duty')),
  room TEXT NOT NULL DEFAULT 'Suite 100',
  languages TEXT[] NOT NULL DEFAULT ARRAY['English'],
  daily_capacity INTEGER NOT NULL DEFAULT 14,
  schedule_summary TEXT NOT NULL DEFAULT 'Mon-Fri · 09:00 AM - 05:00 PM',
  created_at TIMESTAMPTZ NOT NULL DEFAULT NOW()
);

CREATE INDEX IF NOT EXISTS idx_doctors_department ON public.doctors(department_id);

-- B. patients
CREATE TABLE IF NOT EXISTS public.patients (
  id UUID PRIMARY KEY DEFAULT gen_random_uuid(),
  profile_id UUID REFERENCES public.profiles(id) ON DELETE SET NULL,
  patient_code TEXT NOT NULL UNIQUE,
  full_name TEXT NOT NULL,
  date_of_birth DATE NOT NULL,
  gender TEXT NOT NULL CHECK (gender IN ('Female', 'Male', 'Non-binary', 'Other')),
  phone TEXT NOT NULL,
  email TEXT,
  address TEXT NOT NULL DEFAULT '',
  emergency_contact TEXT NOT NULL DEFAULT '',
  preferred_language TEXT NOT NULL DEFAULT 'English',
  insurance_provider TEXT NOT NULL DEFAULT 'Self-Pay',
  insurance_member_id TEXT NOT NULL DEFAULT '',
  primary_department TEXT NOT NULL DEFAULT 'Internal Medicine',
  verification_status TEXT NOT NULL DEFAULT 'Pending Verification' CHECK (verification_status IN ('Verified', 'Pending Verification', 'Unverified')),
  created_at TIMESTAMPTZ NOT NULL DEFAULT NOW(),
  updated_at TIMESTAMPTZ NOT NULL DEFAULT NOW()
);

CREATE INDEX IF NOT EXISTS idx_patients_code ON public.patients(patient_code);
CREATE INDEX IF NOT EXISTS idx_patients_phone ON public.patients(phone);
CREATE INDEX IF NOT EXISTS idx_patients_name ON public.patients USING gin (to_tsvector('english', full_name));

-- E. appointments (with unique partial index preventing doctor double-booking!)
CREATE TABLE IF NOT EXISTS public.appointments (
  id UUID PRIMARY KEY DEFAULT gen_random_uuid(),
  patient_id UUID NOT NULL REFERENCES public.patients(id) ON DELETE CASCADE,
  doctor_id UUID NOT NULL REFERENCES public.doctors(id) ON DELETE RESTRICT,
  department_id UUID NOT NULL REFERENCES public.departments(id) ON DELETE RESTRICT,
  appointment_date DATE NOT NULL,
  appointment_time TEXT NOT NULL,
  appointment_type TEXT NOT NULL DEFAULT 'New Consultation',
  appointment_status TEXT NOT NULL DEFAULT 'scheduled' CHECK (
    appointment_status IN ('scheduled', 'confirmed', 'checked_in', 'in_consultation', 'rescheduled', 'cancelled', 'completed', 'no_show')
  ),
  booking_source TEXT NOT NULL DEFAULT 'Front Desk',
  notes TEXT DEFAULT '',
  created_at TIMESTAMPTZ NOT NULL DEFAULT NOW(),
  updated_at TIMESTAMPTZ NOT NULL DEFAULT NOW()
);

-- Prevent double-booking of active slots for the same doctor, date, and time
CREATE UNIQUE INDEX IF NOT EXISTS uq_doctor_active_slot
  ON public.appointments (doctor_id, appointment_date, appointment_time)
  WHERE appointment_status NOT IN ('cancelled', 'no_show');

CREATE INDEX IF NOT EXISTS idx_appointments_patient ON public.appointments(patient_id);
CREATE INDEX IF NOT EXISTS idx_appointments_date ON public.appointments(appointment_date);
CREATE INDEX IF NOT EXISTS idx_appointments_status ON public.appointments(appointment_status);

-- F. conversations
CREATE TABLE IF NOT EXISTS public.conversations (
  id UUID PRIMARY KEY DEFAULT gen_random_uuid(),
  patient_id UUID REFERENCES public.patients(id) ON DELETE SET NULL,
  anonymous_caller_ref TEXT,
  identity_verified BOOLEAN NOT NULL DEFAULT FALSE,
  conversation_channel TEXT NOT NULL DEFAULT 'voice_ai',
  language TEXT NOT NULL DEFAULT 'English',
  intent TEXT NOT NULL DEFAULT 'General Reception',
  conversation_status TEXT NOT NULL DEFAULT 'active' CHECK (conversation_status IN ('active', 'completed', 'escalated', 'abandoned')),
  started_at TIMESTAMPTZ NOT NULL DEFAULT NOW(),
  ended_at TIMESTAMPTZ,
  summary TEXT DEFAULT ''
);

CREATE INDEX IF NOT EXISTS idx_conversations_patient ON public.conversations(patient_id);
CREATE INDEX IF NOT EXISTS idx_conversations_status ON public.conversations(conversation_status);

-- G. conversation_messages
CREATE TABLE IF NOT EXISTS public.conversation_messages (
  id UUID PRIMARY KEY DEFAULT gen_random_uuid(),
  conversation_id UUID NOT NULL REFERENCES public.conversations(id) ON DELETE CASCADE,
  speaker TEXT NOT NULL CHECK (speaker IN ('patient', 'ai', 'system', 'staff')),
  message_content TEXT NOT NULL,
  timestamp TIMESTAMPTZ NOT NULL DEFAULT NOW(),
  metadata JSONB NOT NULL DEFAULT '{}'::jsonb
);

CREATE INDEX IF NOT EXISTS idx_conv_messages_conv ON public.conversation_messages(conversation_id, timestamp);

-- H. patient_journeys
CREATE TABLE IF NOT EXISTS public.patient_journeys (
  id UUID PRIMARY KEY DEFAULT gen_random_uuid(),
  patient_id UUID NOT NULL REFERENCES public.patients(id) ON DELETE CASCADE,
  appointment_id UUID REFERENCES public.appointments(id) ON DELETE SET NULL,
  current_stage TEXT NOT NULL DEFAULT 'first_contact' CHECK (
    current_stage IN (
      'first_contact',
      'registration',
      'verification',
      'appointment_booking',
      'pre_visit',
      'hospital_checkin',
      'consultation',
      'billing_reports',
      'post_visit_followup',
      'completed'
    )
  ),
  journey_status TEXT NOT NULL DEFAULT 'On Track' CHECK (journey_status IN ('On Track', 'Action Required', 'Escalated', 'Completed')),
  created_at TIMESTAMPTZ NOT NULL DEFAULT NOW(),
  updated_at TIMESTAMPTZ NOT NULL DEFAULT NOW()
);

CREATE INDEX IF NOT EXISTS idx_journeys_patient ON public.patient_journeys(patient_id);

-- I. journey_events
CREATE TABLE IF NOT EXISTS public.journey_events (
  id UUID PRIMARY KEY DEFAULT gen_random_uuid(),
  journey_id UUID NOT NULL REFERENCES public.patient_journeys(id) ON DELETE CASCADE,
  stage TEXT NOT NULL,
  event_description TEXT NOT NULL,
  event_status TEXT NOT NULL DEFAULT 'completed' CHECK (event_status IN ('completed', 'active', 'pending', 'escalated', 'skipped')),
  actor TEXT DEFAULT 'System',
  created_at TIMESTAMPTZ NOT NULL DEFAULT NOW()
);

CREATE INDEX IF NOT EXISTS idx_journey_events_journey ON public.journey_events(journey_id, created_at);

-- J. emergency_escalations
CREATE TABLE IF NOT EXISTS public.emergency_escalations (
  id UUID PRIMARY KEY DEFAULT gen_random_uuid(),
  patient_id UUID REFERENCES public.patients(id) ON DELETE SET NULL,
  conversation_id UUID REFERENCES public.conversations(id) ON DELETE SET NULL,
  urgency_level TEXT NOT NULL CHECK (urgency_level IN ('Critical', 'High', 'Moderate')),
  escalation_reason TEXT NOT NULL,
  trigger_keywords TEXT[] NOT NULL DEFAULT ARRAY[]::TEXT[],
  call_summary TEXT NOT NULL,
  escalation_status TEXT NOT NULL DEFAULT 'Active' CHECK (escalation_status IN ('Active', 'Acknowledged', 'In Handoff', 'Resolved')),
  assigned_staff_id UUID REFERENCES public.profiles(id) ON DELETE SET NULL,
  assigned_staff_name TEXT DEFAULT 'Unassigned · Triage Pool',
  department TEXT DEFAULT 'Emergency Triage',
  resolution_notes TEXT,
  created_at TIMESTAMPTZ NOT NULL DEFAULT NOW(),
  acknowledged_at TIMESTAMPTZ,
  resolved_at TIMESTAMPTZ
);

CREATE INDEX IF NOT EXISTS idx_escalations_status ON public.emergency_escalations(escalation_status);

-- K. notifications
CREATE TABLE IF NOT EXISTS public.notifications (
  id UUID PRIMARY KEY DEFAULT gen_random_uuid(),
  patient_id UUID REFERENCES public.patients(id) ON DELETE SET NULL,
  notification_type TEXT NOT NULL CHECK (notification_type IN ('emergency', 'handoff', 'appointment', 'system')),
  title TEXT NOT NULL,
  message TEXT NOT NULL,
  delivery_status TEXT NOT NULL DEFAULT 'unread' CHECK (delivery_status IN ('unread', 'read', 'sent', 'failed')),
  route TEXT DEFAULT '/app',
  created_at TIMESTAMPTZ NOT NULL DEFAULT NOW()
);

CREATE INDEX IF NOT EXISTS idx_notifications_status ON public.notifications(delivery_status, created_at DESC);

-- L. knowledge_documents
CREATE TABLE IF NOT EXISTS public.knowledge_documents (
  id UUID PRIMARY KEY DEFAULT gen_random_uuid(),
  document_name TEXT NOT NULL,
  title TEXT NOT NULL,
  document_type TEXT NOT NULL CHECK (document_type IN ('PDF', 'DOCX')),
  category TEXT NOT NULL DEFAULT 'Department Policy',
  department TEXT NOT NULL DEFAULT 'Hospital-Wide',
  file_size TEXT NOT NULL DEFAULT '1.0 MB',
  storage_path TEXT NOT NULL,
  document_status TEXT NOT NULL DEFAULT 'Published' CHECK (document_status IN ('Published', 'Draft', 'Archived')),
  indexing_status TEXT NOT NULL DEFAULT 'Indexing' CHECK (indexing_status IN ('Indexed', 'Indexing', 'Failed')),
  chunk_count INTEGER NOT NULL DEFAULT 0,
  uploaded_by UUID REFERENCES public.profiles(id) ON DELETE SET NULL,
  uploaded_by_name TEXT DEFAULT 'Hospital Admin',
  created_at TIMESTAMPTZ NOT NULL DEFAULT NOW(),
  updated_at TIMESTAMPTZ NOT NULL DEFAULT NOW()
);

-- M. audit_logs
CREATE TABLE IF NOT EXISTS public.audit_logs (
  id UUID PRIMARY KEY DEFAULT gen_random_uuid(),
  actor_id UUID REFERENCES public.profiles(id) ON DELETE SET NULL,
  actor_name TEXT NOT NULL DEFAULT 'System',
  actor_type TEXT NOT NULL DEFAULT 'System',
  category TEXT NOT NULL DEFAULT 'System',
  action TEXT NOT NULL,
  resource_type TEXT NOT NULL,
  resource_id TEXT NOT NULL,
  action_details JSONB NOT NULL DEFAULT '{}'::jsonb,
  status TEXT NOT NULL DEFAULT 'Success',
  latency_ms INTEGER,
  created_at TIMESTAMPTZ NOT NULL DEFAULT NOW()
);

CREATE INDEX IF NOT EXISTS idx_audit_logs_created ON public.audit_logs(created_at DESC);
CREATE INDEX IF NOT EXISTS idx_audit_logs_resource ON public.audit_logs(resource_type, resource_id);

-- Automatic updated_at trigger function
CREATE OR REPLACE FUNCTION public.set_updated_at()
RETURNS TRIGGER AS $$
BEGIN
  NEW.updated_at = NOW();
  RETURN NEW;
END;
$$ LANGUAGE plpgsql;

DROP TRIGGER IF EXISTS trg_patients_updated_at ON public.patients;
CREATE TRIGGER trg_patients_updated_at BEFORE UPDATE ON public.patients
  FOR EACH ROW EXECUTE FUNCTION public.set_updated_at();

DROP TRIGGER IF EXISTS trg_appointments_updated_at ON public.appointments;
CREATE TRIGGER trg_appointments_updated_at BEFORE UPDATE ON public.appointments
  FOR EACH ROW EXECUTE FUNCTION public.set_updated_at();

DROP TRIGGER IF EXISTS trg_journeys_updated_at ON public.patient_journeys;
CREATE TRIGGER trg_journeys_updated_at BEFORE UPDATE ON public.patient_journeys
  FOR EACH ROW EXECUTE FUNCTION public.set_updated_at();

DROP TRIGGER IF EXISTS trg_knowledge_updated_at ON public.knowledge_documents;
CREATE TRIGGER trg_knowledge_updated_at BEFORE UPDATE ON public.knowledge_documents
  FOR EACH ROW EXECUTE FUNCTION public.set_updated_at();
