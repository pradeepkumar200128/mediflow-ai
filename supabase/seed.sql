-- MediFlow AI — Synthetic Demonstration Seed Data
-- Safe synthetic hospital records for St. Jude Metropolitan Medical Centre

INSERT INTO public.departments (id, department_name, description, location, contact_number)
VALUES
  ('11111111-1111-1111-1111-111111111101', 'Cardiology', 'Interventional cardiology, non-invasive imaging, and arrhythmia clinic.', 'Tower B · Level 4', 'ext. 4410'),
  ('11111111-1111-1111-1111-111111111102', 'Neurology', 'Cerebrovascular care, migraine clinic, and neurodiagnostics.', 'Tower A · Level 6', 'ext. 6120'),
  ('11111111-1111-1111-1111-111111111103', 'Orthopedics & Spine', 'Sports medicine, joint reconstruction, and spine surgery.', 'Surgical Pavilion · Level 2', 'ext. 2290'),
  ('11111111-1111-1111-1111-111111111104', 'Pediatrics', 'General pediatrics, acute febrile triage, and developmental care.', 'Family Wing · Level 1', 'ext. 1140'),
  ('11111111-1111-1111-1111-111111111105', 'Pulmonology', 'Asthma care, COPD management, and pulmonary hypertension.', 'Tower B · Level 3', 'ext. 3380'),
  ('11111111-1111-1111-1111-111111111106', 'Internal Medicine', 'Primary adult medicine, preventive physicals, and chronic care.', 'Outpatient Plaza · Level 1', 'ext. 1080')
ON CONFLICT (department_name) DO NOTHING;

INSERT INTO public.doctors (id, full_name, specialization, department_id, experience, consultation_duration, availability_status, room, languages, daily_capacity, schedule_summary)
VALUES
  ('22222222-2222-2222-2222-222222222201', 'Dr. Elena Rostova', 'Interventional Cardiology & Arrhythmia', '11111111-1111-1111-1111-111111111101', '14 years', 30, 'Available', 'Suite 402-B', ARRAY['English','Russian','Spanish'], 14, 'Mon-Fri · 08:30 AM - 04:30 PM'),
  ('22222222-2222-2222-2222-222222222202', 'Dr. Marcus Vance', 'Cerebrovascular & Headache Medicine', '11111111-1111-1111-1111-111111111102', '16 years', 45, 'In Consultation', 'Suite 614-A', ARRAY['English','French'], 12, 'Mon-Thu · 09:00 AM - 05:00 PM'),
  ('22222222-2222-2222-2222-222222222203', 'Dr. Priya Nair', 'Sports Medicine & Joint Reconstruction', '11111111-1111-1111-1111-111111111103', '11 years', 30, 'Available', 'Suite 208-S', ARRAY['English','Hindi','Malayalam'], 16, 'Mon-Fri · 08:00 AM - 04:00 PM'),
  ('22222222-2222-2222-2222-222222222204', 'Dr. Samuel Okafor', 'General & Developmental Pediatrics', '11111111-1111-1111-1111-111111111104', '12 years', 30, 'Available', 'Suite 112-F', ARRAY['English','Yoruba'], 18, 'Mon-Sat · 08:30 AM - 05:30 PM'),
  ('22222222-2222-2222-2222-222222222205', 'Dr. Hannah Lindqvist', 'Pulmonary Hypertension & Asthma Care', '11111111-1111-1111-1111-111111111105', '15 years', 30, 'On Rounds', 'Suite 319-B', ARRAY['English','Swedish'], 12, 'Tue-Fri · 09:00 AM - 04:30 PM'),
  ('22222222-2222-2222-2222-222222222206', 'Dr. David Chen', 'Preventive & Chronic Care Medicine', '11111111-1111-1111-1111-111111111106', '9 years', 30, 'Available', 'Suite 104-P', ARRAY['English','Mandarin','Cantonese'], 20, 'Mon-Fri · 08:00 AM - 05:00 PM'),
  ('22222222-2222-2222-2222-222222222207', 'Dr. Ananya Kulkarni', 'Non-Invasive Cardiac Imaging & Evening Clinic', '11111111-1111-1111-1111-111111111101', '10 years', 30, 'Available', 'Suite 406-B', ARRAY['English','Kannada','Hindi'], 14, 'Mon-Sat · 02:00 PM - 08:00 PM'),
  ('22222222-2222-2222-2222-222222222208', 'Dr. Vikramaditya Rao', 'Evening Urgent Care & Night OPD Medicine', '11111111-1111-1111-1111-111111111106', '12 years', 30, 'Available', 'Suite 108-P', ARRAY['English','Kannada','Telugu','Hindi'], 16, 'Daily · 04:00 PM - 08:00 PM'),
  ('22222222-2222-2222-2222-222222222209', 'Dr. Meera Subramanian', 'After-School & Evening Pediatrics', '11111111-1111-1111-1111-111111111104', '11 years', 30, 'Available', 'Suite 115-F', ARRAY['English','Tamil','Kannada'], 14, 'Mon-Sat · 03:00 PM - 08:00 PM'),
  ('22222222-2222-2222-2222-222222222210', 'Dr. Rohan Deshmukh', 'Evening Orthopedics & Fracture Clinic', '11111111-1111-1111-1111-111111111103', '13 years', 30, 'Available', 'Suite 212-S', ARRAY['English','Hindi','Marathi'], 14, 'Tue-Sun · 01:00 PM - 08:00 PM'),
  ('22222222-2222-2222-2222-222222222211', 'Dr. Sofia Al-Mansoor', 'Early Morning Neuro-Migraine & Epilepsy Clinic', '11111111-1111-1111-1111-111111111102', '10 years', 30, 'Available', 'Suite 618-A', ARRAY['English','Arabic'], 14, 'Mon-Fri · 07:30 AM - 01:30 PM'),
  ('22222222-2222-2222-2222-222222222212', 'Dr. Kabir Malhotra', 'Sleep Apnea & Night Respiratory Care', '11111111-1111-1111-1111-111111111105', '12 years', 30, 'Available', 'Suite 322-B', ARRAY['English','Hindi','Punjabi'], 14, 'Mon-Sat · 12:00 PM - 08:00 PM')
ON CONFLICT (id) DO NOTHING;

INSERT INTO public.patients (id, patient_code, full_name, date_of_birth, gender, phone, email, address, emergency_contact, preferred_language, insurance_provider, insurance_member_id, primary_department, verification_status)
VALUES
  ('33333333-3333-3333-3333-333333333301', 'MRN-884920', 'Clara Morales', '1978-04-14', 'Female', '+1 (415) 890-3321', 'clara.morales@example.org', '742 Cedar Ridge Ave, San Francisco, CA', 'Mateo Morales · +1 (415) 890-1190', 'Spanish', 'Blue Shield Select PPO', 'BS-9940218', 'Cardiology', 'Verified'),
  ('33333333-3333-3333-3333-333333333302', 'MRN-884955', 'Arthur Pendelton', '1956-09-22', 'Male', '+1 (415) 302-7748', 'a.pendelton@example.org', '1920 Pacific Heights Blvd, San Francisco, CA', 'Eleanor Pendelton · +1 (415) 302-7749', 'English', 'Medicare Advantage Plus', 'MC-4412098', 'Pulmonology', 'Verified'),
  ('33333333-3333-3333-3333-333333333303', 'MRN-885012', 'Aarav Sharma', '1991-01-08', 'Male', '+1 (650) 412-9084', 'aarav.sharma@example.org', '88 Embarcadero Way, San Francisco, CA', 'Neha Sharma · +1 (650) 412-9085', 'Hindi', 'Aetna Open Choice', 'AE-7741203', 'Orthopedics & Spine', 'Verified'),
  ('33333333-3333-3333-3333-333333333304', 'MRN-885104', 'Mei-Ling Zhou', '1985-07-19', 'Female', '+1 (415) 774-2201', 'meiling.zhou@example.org', '510 Clement St, San Francisco, CA', 'Wei Zhou · +1 (415) 774-2202', 'Mandarin', 'Cigna HealthSpring', 'CG-3309145', 'Neurology', 'Verified'),
  ('33333333-3333-3333-3333-333333333305', 'MRN-885148', 'Liam Gallagher-Hayes', '2018-03-11', 'Male', '+1 (415) 609-4418', 'parent.hayes@example.org', '304 Sunset Blvd, San Francisco, CA', 'Claire Hayes · +1 (415) 609-4418', 'English', 'UnitedHealthcare Choice Plus', 'UH-6120987', 'Pediatrics', 'Pending Verification'),
  ('33333333-3333-3333-3333-333333333306', 'MRN-885289', 'Julian Mercer', '1994-06-03', 'Male', '+1 (415) 991-0234', 'j.mercer@example.org', '445 Valencia St, San Francisco, CA', 'Pending on file', 'English', 'Anthem Blue Cross', 'AB-8820134', 'Internal Medicine', 'Unverified')
ON CONFLICT (patient_code) DO NOTHING;
