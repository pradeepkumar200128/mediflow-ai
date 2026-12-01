# MediFlow AI — Privacy, Data Protection & DPDPA Readiness Overview

> **Compliance Notice:** Implementing technical security controls supports organizational compliance efforts under India's **Digital Personal Data Protection Act, 2023 (DPDPA)** and clinical privacy best practices, but **does not constitute legal certification or regulatory compliance** on its own. Legal sign-off, Data Protection Officer (DPO) governance, vendor Data Processing Agreements (DPAs), and clinical deployment audits remain mandatory prior to handling real patient health information (PHI).

---

## 1. Personal & Operational Data Collected

| Data Category | Examples | Lawful Purpose | Storage Location |
|---|---|---|---|
| **Patient Demographics** | Full name, DOB, gender, phone, email, emergency contact, preferred language, MRN | Patient identification, multilingual reception, appointment coordination, emergency contact | Supabase PostgreSQL (`patients`) / local SQLite (`mediflow_local.db`) |
| **Scheduling & Journey Metadata** | Appointments, visit type, check-in timestamps, queue tokens, 12-stage visit progression, follow-up dates | Hospital scheduling, queue coordination, patient visit tracking | `appointments`, `patient_journeys`, `journey_events`, `patient_checkins`, `queue_entries` |
| **Administrative Billing Records** | Invoice code, billed/paid/outstanding totals, payment status, transaction reference *(zero cardholder PAN/CVV)* | Hospital administrative billing tracking | `billing_records` / `_state_billing` events |
| **Diagnostic Report Metadata & Files** | Requested test name, report status, confidential flag, sanitized PDF/DOCX/image attachments | Tracking test readiness & authorized patient/clinician retrieval | `lab_reports` / private server-side `secure_storage/reports/` |
| **Voice & Text Reception Transcripts** | Turn transcripts, detected language & intent *(no raw microphone audio recordings persisted)* | Conversational continuity & escalation handoff | `conversations`, `conversation_messages` |
| **Security & Audit Telemetry** | Actor ID, role, timestamp, action, resource ID, outcome *(credentials/tokens/PII scrubbed)* | Security monitoring, access accountability, incident investigation | Immutable `audit_logs` |

---

## 2. Access Control & Privacy Safeguards

1. **Authentication & Authorization**: Supabase JWT validation (`HS256` / GoTrue introspection) with database-authoritative roles (`admin`, `supervisor`, `receptionist`, `doctor`, `nurse`, `patient`) and anti-self-role-escalation protections (`/auth/sync-profile` + database trigger).
2. **Minimum Necessary Access & Masking**:
   - Patients access only their own records, bills, reports, journeys, and conversations (`403 Forbidden` on cross-patient IDs).
   - Doctors with assigned consultations (`doctor_id`) are scoped to their own appointments, assigned patient records, and assigned reports.
   - Nurses and Doctors receive masked directory contact details (`masked_phone`, `masked_email`, `masked_insurance_member_id`).
   - Gemini AI Analytics sends **zero patient-identifiable PII** (only aggregate facility counts) and Gemini Live Voice gates patient tools behind explicit DOB identity verification (`_require_verified`).
   - Exported analytics CSV/PDF reports exclude patient names, phones, emails, and DOBs.

---

## 3. Consent, Retention, Correction & Deletion Workflows

- **Notice & Consent**: Patients/callers interacting with MediFlow Voice AI should receive explicit facility voice-AI disclosure before demographic collection (configured in system greeting; production deployment requires formal hospital consent banner/script approval).
- **Correction Workflow (Right to Correction / Updating)**: Patients and authorized front-desk staff can correct contact/demographic details (`PATCH /api/v1/patients/{id}`, voice `update_patient_contact`), check-in errors (`PATCH /api/v1/orchestration/checkins/{id}`), or reschedule appointments cleanly with full audit logging.
- **Retention & Erasure Considerations (Right to Erasure)**:
  - **Technical capability**: `patients` cascade relationships support scheduled deletion or anonymization of test/expired records while keeping de-identified `audit_logs` intact (`actor_id` scrubbed/anonymized).
  - **Organizational requirement**: Production medical-record retention timelines (e.g., clinical/tax statutory retention rules under Indian clinical establishments laws) override immediate deletion and must be codified by hospital legal counsel before enabling patient self-deletion.

---

## 4. Security Incident Handling & Remaining Organizational Requirements

1. **Automated Incident Telemetry**: Failed logins, rejected tokens, rate-limit bursts (`429`), and `403` unauthorized access attempts are recorded automatically in immutable `audit_logs` and surfaced in the Admin **Security & Audit Dashboard** (`/app/audit`).
2. **Remaining Non-Code Requirements Prior to Production**:
   - Execute `backend/supabase_prompt9_security_migration.sql` in production Supabase SQL Editor and test RLS with separate authenticated Supabase test users.
   - Rotate any API keys or service-role tokens ever used in local development environments and inject secrets exclusively via secret manager / host environment variables.
   - Set `MEDIFLOW_ENV=production`, enable HTTPS/TLS termination at reverse proxy, configure MFA for `admin`/`supervisor` accounts in Supabase Auth, and execute formal vendor DPAs with Google Cloud / Gemini and Supabase.
