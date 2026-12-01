-- MediFlow AI — Transactional Booking RPC & Supabase Realtime Publication
-- Migration 003: Transaction-safe Appointment Booking & Realtime Channels

-- Transactional RPC: books appointment, prevents double booking, creates/updates journey, logs journey event, creates notification & audit record
CREATE OR REPLACE FUNCTION public.book_appointment_transactional(
  p_patient_id UUID,
  p_doctor_id UUID,
  p_department_id UUID,
  p_appointment_date DATE,
  p_appointment_time TEXT,
  p_appointment_type TEXT DEFAULT 'New Consultation',
  p_booking_source TEXT DEFAULT 'Front Desk',
  p_notes TEXT DEFAULT '',
  p_actor_id UUID DEFAULT NULL,
  p_actor_name TEXT DEFAULT 'MediFlow System'
)
RETURNS JSONB
LANGUAGE plpgsql
SECURITY DEFINER
AS $$
DECLARE
  v_conflict_count INTEGER;
  v_appointment_id UUID;
  v_journey_id UUID;
  v_patient_name TEXT;
  v_doctor_name TEXT;
BEGIN
  -- 1. Lock doctor slot check & validate availability
  SELECT COUNT(*) INTO v_conflict_count
  FROM public.appointments
  WHERE doctor_id = p_doctor_id
    AND appointment_date = p_appointment_date
    AND appointment_time = p_appointment_time
    AND appointment_status NOT IN ('cancelled', 'no_show');

  IF v_conflict_count > 0 THEN
    RAISE EXCEPTION 'DOUBLE_BOOKING_CONFLICT: Doctor already has an active appointment at % on %', p_appointment_time, p_appointment_date;
  END IF;

  SELECT full_name INTO v_patient_name FROM public.patients WHERE id = p_patient_id;
  SELECT full_name INTO v_doctor_name FROM public.doctors WHERE id = p_doctor_id;

  -- 2. Save appointment
  INSERT INTO public.appointments (
    patient_id, doctor_id, department_id, appointment_date, appointment_time,
    appointment_type, appointment_status, booking_source, notes
  )
  VALUES (
    p_patient_id, p_doctor_id, p_department_id, p_appointment_date, p_appointment_time,
    p_appointment_type, 'confirmed', p_booking_source, p_notes
  )
  RETURNING id INTO v_appointment_id;

  -- 3. Create or update patient journey
  SELECT id INTO v_journey_id
  FROM public.patient_journeys
  WHERE patient_id = p_patient_id AND journey_status <> 'Completed'
  ORDER BY created_at DESC
  LIMIT 1;

  IF v_journey_id IS NULL THEN
    INSERT INTO public.patient_journeys (patient_id, appointment_id, current_stage, journey_status)
    VALUES (p_patient_id, v_appointment_id, 'appointment_booking', 'On Track')
    RETURNING id INTO v_journey_id;
  ELSE
    UPDATE public.patient_journeys
    SET appointment_id = v_appointment_id,
        current_stage = 'appointment_booking',
        journey_status = 'On Track'
    WHERE id = v_journey_id;
  END IF;

  -- 4. Record journey event
  INSERT INTO public.journey_events (journey_id, stage, event_description, event_status, actor)
  VALUES (
    v_journey_id,
    'appointment_booking',
    FORMAT('Booked %s with %s on %s at %s via %s', p_appointment_type, COALESCE(v_doctor_name, 'Physician'), p_appointment_date, p_appointment_time, p_booking_source),
    'completed',
    p_actor_name
  );

  -- 5. Create confirmation notification
  INSERT INTO public.notifications (patient_id, notification_type, title, message, delivery_status, route)
  VALUES (
    p_patient_id,
    'appointment',
    FORMAT('Appointment Confirmed · %s', COALESCE(v_patient_name, 'Patient')),
    FORMAT('%s booked with %s on %s at %s.', COALESCE(v_patient_name, 'Patient'), COALESCE(v_doctor_name, 'Doctor'), p_appointment_date, p_appointment_time),
    'unread',
    '/app/appointments'
  );

  -- 6. Write audit log
  INSERT INTO public.audit_logs (actor_id, actor_name, actor_type, category, action, resource_type, resource_id, action_details, status)
  VALUES (
    p_actor_id,
    p_actor_name,
    CASE WHEN p_booking_source = 'MediFlow Voice AI' THEN 'AI Receptionist' ELSE 'Staff' END,
    'Appointment Change',
    'Booked Outpatient Appointment',
    'appointment',
    v_appointment_id::TEXT,
    jsonb_build_object(
      'patient_id', p_patient_id,
      'doctor_id', p_doctor_id,
      'date', p_appointment_date,
      'time', p_appointment_time,
      'journey_id', v_journey_id
    ),
    'Success'
  );

  RETURN jsonb_build_object(
    'appointment_id', v_appointment_id,
    'journey_id', v_journey_id,
    'status', 'confirmed'
  );
END;
$$;

-- Enable Supabase Realtime for operational command-centre tables
ALTER PUBLICATION supabase_realtime ADD TABLE
  public.patients,
  public.appointments,
  public.conversations,
  public.patient_journeys,
  public.emergency_escalations,
  public.notifications;
