-- MediFlow AI — Prompt 7: Complete Patient Journey Orchestration Migration
-- Idempotent PostgreSQL + Supabase RLS + Realtime migration.
-- Note: MediFlow backend also functions automatically against existing Supabase tables
-- prior to running this migration and seamlessly adopts these normalized tables once applied.

-- 1. Expand patient_journeys stage check constraint to support both legacy 10-stage and 12-stage keys
DO $$
BEGIN
  IF EXISTS (
    SELECT 1 FROM pg_constraint WHERE conname = 'patient_journeys_current_stage_check'
  ) THEN
    ALTER TABLE public.patient_journeys DROP CONSTRAINT patient_journeys_current_stage_check;
  END IF;
END $$;

ALTER TABLE public.patient_journeys
  ADD CONSTRAINT patient_journeys_current_stage_check CHECK (
    current_stage IN (
      'first_contact', 'registration', 'verification', 'appointment_booking',
      'pre_visit', 'hospital_checkin', 'consultation', 'billing_reports',
      'post_visit_followup', 'completed',
      'appointment_confirmed', 'pre_visit_preparation', 'hospital_arrival',
      'patient_checkin', 'queue_assignment', 'waiting_consultation',
      'consultation_in_progress', 'consultation_completed',
      'billing', 'reports_documents', 'follow_up', 'journey_completed'
    )
  );

-- 2. Smart Hospital Check-In Table
CREATE TABLE IF NOT EXISTS public.patient_checkins (
  id UUID PRIMARY KEY DEFAULT gen_random_uuid(),
  patient_id UUID NOT NULL REFERENCES public.patients(id) ON DELETE CASCADE,
  appointment_id UUID NOT NULL REFERENCES public.appointments(id) ON DELETE CASCADE,
  doctor_id UUID NOT NULL REFERENCES public.doctors(id),
  department_id UUID NOT NULL REFERENCES public.departments(id),
  journey_id UUID REFERENCES public.patient_journeys(id) ON DELETE SET NULL,
  arrival_time TIMESTAMPTZ NOT NULL DEFAULT now(),
  checkin_status TEXT NOT NULL DEFAULT 'Checked In'
    CHECK (checkin_status IN ('Pending Arrival', 'Arrived', 'Checked In', 'Corrected', 'Cancelled')),
  verified_by_staff_id UUID,
  verified_by_staff_name TEXT NOT NULL DEFAULT 'Reception Desk',
  notes TEXT NOT NULL DEFAULT '',
  created_at TIMESTAMPTZ NOT NULL DEFAULT now(),
  updated_at TIMESTAMPTZ NOT NULL DEFAULT now(),
  UNIQUE (appointment_id)
);

-- 3. Intelligent Queue Management Table
CREATE TABLE IF NOT EXISTS public.queue_entries (
  id UUID PRIMARY KEY DEFAULT gen_random_uuid(),
  checkin_id UUID REFERENCES public.patient_checkins(id) ON DELETE SET NULL,
  patient_id UUID NOT NULL REFERENCES public.patients(id) ON DELETE CASCADE,
  appointment_id UUID REFERENCES public.appointments(id) ON DELETE SET NULL,
  doctor_id UUID NOT NULL REFERENCES public.doctors(id),
  department_id UUID NOT NULL REFERENCES public.departments(id),
  token_number TEXT NOT NULL,
  queue_date DATE NOT NULL DEFAULT CURRENT_DATE,
  priority_level TEXT NOT NULL DEFAULT 'Normal' CHECK (priority_level IN ('Normal', 'Urgent', 'Emergency')),
  priority_reason TEXT NOT NULL DEFAULT '',
  queue_status TEXT NOT NULL DEFAULT 'waiting'
    CHECK (queue_status IN ('waiting', 'called', 'in_consultation', 'completed', 'cancelled', 'no_show')),
  assigned_room TEXT NOT NULL DEFAULT '',
  called_at TIMESTAMPTZ,
  consultation_started_at TIMESTAMPTZ,
  completed_at TIMESTAMPTZ,
  created_at TIMESTAMPTZ NOT NULL DEFAULT now(),
  updated_at TIMESTAMPTZ NOT NULL DEFAULT now()
);

CREATE UNIQUE INDEX IF NOT EXISTS uq_active_queue_patient_doctor_day
  ON public.queue_entries (patient_id, doctor_id, queue_date)
  WHERE queue_status IN ('waiting', 'called', 'in_consultation');

-- 4. Hospital Billing Status Management Table (No raw cardholder data stored)
CREATE TABLE IF NOT EXISTS public.billing_records (
  id UUID PRIMARY KEY DEFAULT gen_random_uuid(),
  bill_code TEXT NOT NULL UNIQUE,
  patient_id UUID NOT NULL REFERENCES public.patients(id) ON DELETE CASCADE,
  appointment_id UUID REFERENCES public.appointments(id) ON DELETE SET NULL,
  journey_id UUID REFERENCES public.patient_journeys(id) ON DELETE SET NULL,
  total_amount NUMERIC(10, 2) NOT NULL DEFAULT 0,
  amount_paid NUMERIC(10, 2) NOT NULL DEFAULT 0,
  outstanding_amount NUMERIC(10, 2) GENERATED ALWAYS AS (GREATEST(total_amount - amount_paid, 0)) STORED,
  payment_status TEXT NOT NULL DEFAULT 'Bill Pending'
    CHECK (payment_status IN (
      'Bill Pending', 'Bill Generated', 'Payment Pending', 'Partially Paid',
      'Paid', 'Payment Failed', 'Refund Initiated', 'Refund Completed'
    )),
  payment_date TIMESTAMPTZ,
  transaction_reference TEXT NOT NULL DEFAULT '',
  updated_by_name TEXT NOT NULL DEFAULT 'Billing Desk',
  notes TEXT NOT NULL DEFAULT '',
  created_at TIMESTAMPTZ NOT NULL DEFAULT now(),
  updated_at TIMESTAMPTZ NOT NULL DEFAULT now()
);

-- 5. Laboratory & Diagnostic Report Tracking Table
CREATE TABLE IF NOT EXISTS public.lab_reports (
  id UUID PRIMARY KEY DEFAULT gen_random_uuid(),
  patient_id UUID NOT NULL REFERENCES public.patients(id) ON DELETE CASCADE,
  doctor_id UUID REFERENCES public.doctors(id) ON DELETE SET NULL,
  department_id UUID REFERENCES public.departments(id) ON DELETE SET NULL,
  journey_id UUID REFERENCES public.patient_journeys(id) ON DELETE SET NULL,
  test_name TEXT NOT NULL,
  report_status TEXT NOT NULL DEFAULT 'Test Requested'
    CHECK (report_status IN (
      'Test Requested', 'Sample Collection Pending', 'Sample Collected',
      'Processing', 'Report Ready', 'Report Delivered'
    )),
  document_name TEXT NOT NULL DEFAULT '',
  storage_path TEXT NOT NULL DEFAULT '',
  confidential BOOLEAN NOT NULL DEFAULT true,
  requested_at TIMESTAMPTZ NOT NULL DEFAULT now(),
  updated_by_name TEXT NOT NULL DEFAULT 'Laboratory Desk',
  notes TEXT NOT NULL DEFAULT '',
  created_at TIMESTAMPTZ NOT NULL DEFAULT now(),
  updated_at TIMESTAMPTZ NOT NULL DEFAULT now()
);

-- 6. Enable RLS & Role-Based Policies
ALTER TABLE public.patient_checkins ENABLE ROW LEVEL SECURITY;
ALTER TABLE public.queue_entries ENABLE ROW LEVEL SECURITY;
ALTER TABLE public.billing_records ENABLE ROW LEVEL SECURITY;
ALTER TABLE public.lab_reports ENABLE ROW LEVEL SECURITY;

DROP POLICY IF EXISTS "staff_all_checkins" ON public.patient_checkins;
CREATE POLICY "staff_all_checkins" ON public.patient_checkins FOR ALL
  USING (EXISTS (SELECT 1 FROM public.profiles p WHERE p.id = auth.uid() AND p.role IN ('admin','receptionist','doctor','nurse','supervisor')))
  WITH CHECK (EXISTS (SELECT 1 FROM public.profiles p WHERE p.id = auth.uid() AND p.role IN ('admin','receptionist','nurse','supervisor')));

DROP POLICY IF EXISTS "patient_own_checkins" ON public.patient_checkins;
CREATE POLICY "patient_own_checkins" ON public.patient_checkins FOR SELECT
  USING (EXISTS (SELECT 1 FROM public.patients pat WHERE pat.id = patient_checkins.patient_id AND pat.profile_id = auth.uid()));

DROP POLICY IF EXISTS "staff_all_queue" ON public.queue_entries;
CREATE POLICY "staff_all_queue" ON public.queue_entries FOR ALL
  USING (EXISTS (SELECT 1 FROM public.profiles p WHERE p.id = auth.uid() AND p.role IN ('admin','receptionist','doctor','nurse','supervisor')))
  WITH CHECK (EXISTS (SELECT 1 FROM public.profiles p WHERE p.id = auth.uid() AND p.role IN ('admin','receptionist','doctor','nurse','supervisor')));

DROP POLICY IF EXISTS "patient_own_queue" ON public.queue_entries;
CREATE POLICY "patient_own_queue" ON public.queue_entries FOR SELECT
  USING (EXISTS (SELECT 1 FROM public.patients pat WHERE pat.id = queue_entries.patient_id AND pat.profile_id = auth.uid()));

DROP POLICY IF EXISTS "staff_all_billing" ON public.billing_records;
CREATE POLICY "staff_all_billing" ON public.billing_records FOR ALL
  USING (EXISTS (SELECT 1 FROM public.profiles p WHERE p.id = auth.uid() AND p.role IN ('admin','receptionist','supervisor')))
  WITH CHECK (EXISTS (SELECT 1 FROM public.profiles p WHERE p.id = auth.uid() AND p.role IN ('admin','receptionist','supervisor')));

DROP POLICY IF EXISTS "patient_own_billing" ON public.billing_records;
CREATE POLICY "patient_own_billing" ON public.billing_records FOR SELECT
  USING (EXISTS (SELECT 1 FROM public.patients pat WHERE pat.id = billing_records.patient_id AND pat.profile_id = auth.uid()));

DROP POLICY IF EXISTS "staff_all_reports" ON public.lab_reports;
CREATE POLICY "staff_all_reports" ON public.lab_reports FOR ALL
  USING (EXISTS (SELECT 1 FROM public.profiles p WHERE p.id = auth.uid() AND p.role IN ('admin','doctor','nurse','supervisor')))
  WITH CHECK (EXISTS (SELECT 1 FROM public.profiles p WHERE p.id = auth.uid() AND p.role IN ('admin','doctor','nurse','supervisor')));

DROP POLICY IF EXISTS "patient_own_reports" ON public.lab_reports;
CREATE POLICY "patient_own_reports" ON public.lab_reports FOR SELECT
  USING (EXISTS (SELECT 1 FROM public.patients pat WHERE pat.id = lab_reports.patient_id AND pat.profile_id = auth.uid()));

-- 7. Realtime Publication
ALTER PUBLICATION supabase_realtime ADD TABLE public.patient_checkins;
ALTER PUBLICATION supabase_realtime ADD TABLE public.queue_entries;
ALTER PUBLICATION supabase_realtime ADD TABLE public.billing_records;
ALTER PUBLICATION supabase_realtime ADD TABLE public.lab_reports;
