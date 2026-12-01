# MediFlow AI — Complete System Integration & Production Deployment Guide

This document covers full-stack system integration status, Vercel (Frontend) + Render (Persistent FastAPI + Gemini Live WebSocket Backend) + Supabase + Gemini Live production setup, environment variables, and verified pre-deployment checks.

---

## 1. Final System Integration Matrix

| Workflow Domain | Implemented Components | Verification Status | Evidence / Notes |
|---|---|---|---|
| **Patient Registration & Verification** | `PatientsPage`, `patients.py`, `patient_service.py`, `HospitalVoiceToolbox` (`search_patient`, `register_patient`, `verify_patient`) | **Verified** | Tested in `test_mediflow_backend.py`, `test_voice_receptionist.py`, and live Supabase (`9` patients). |
| **Appointments, Doctor Search & Availability** | `AppointmentsPage`, `DoctorsPage`, `appointments.py`, `departments.py`, fuzzy doctor match (`suggest_doctor_matches`) | **Verified** | Double-booking guard, doctor/date availability, reschedule, and cancel tested via `pytest` and live Supabase (`6` doctors, `6` departments, `4` appointments). |
| **Gemini Live Voice & Text Hybrid Receptionist** | `LiveVoicePage`, `voiceClient.ts` (`16kHz` PCM capture, `24kHz` PCM playback, barge-in), `voice.py` (`WS /api/v1/voice/live`), `gemini_live.py`, `tools.py` | **Verified** | Continuous WebSocket session, conversation persistence, context recovery, English/Hindi/Kannada fallback turn tested (`200 OK` live Supabase tool execution). `GEMINI_API_KEY` confirmed configured in `backend/.env`. |
| **12-Stage Patient Journey & Check-In / Queue / Billing / Reports / Follow-Ups** | `JourneyPage`, `journeys.py`, `orchestration.py`, `orchestration_service.py`, `documents.py` | **Verified** | Full state transitions, digital check-in, doctor queue token assignment, billing tracking, private report upload/download, and follow-up scheduling tested (`test_orchestration.py`, `test_security.py`). |
| **Hospital Operations Dashboard & Analytics** | `OverviewPage`, `AnalyticsPage`, `analytics.py`, `analytics_service.py` | **Verified** | KPI cards, doctor/department/queue/financial/12-stage flow analytics, AI insights refresh, CSV/PDF exports verified via `test_analytics.py`, live API, and browser QA. |
| **Security, RBAC, Privacy & Admin Audit Console** | `AuditHistoryPage`, `security.py`, `auth.py`, `auth_routes.py`, `audit.py`, `PRIVACY_AND_COMPLIANCE_DPDP.md` | **Verified** | `test_security.py` (`20/20`), live `403` RBAC enforcement, PII masking (`***-***-9598`), secret scrubbing, `0`-console-error browser QA (`/app/audit`, `79` live audited records). |
| **Hospital Knowledge Base & RAG** | `KnowledgeBasePage`, `knowledge.py`, `rag_service.py` | **Verified (Code & Tests)** | RAG indexing & tool search tested (`test_voice_receptionist.py`); cloud Supabase currently has `0` seeded rows (`knowledge_docs: 0`) until sample docs are uploaded/seeded. |
| **Emergency Escalation & Human Handoff** | `EscalationsPage`, `escalations.py`, `emergency_rules.py`, `create_human_handoff` voice tool | **Verified** | Deterministic keyword triage + escalation acknowledge/resolve lifecycle verified (`test_mediflow_backend.py`, `test_voice_receptionist.py`). |
| **Supabase RLS Database Policies** | `supabase/migrations/001..003`, `backend/supabase_prompt7_migration.sql`, `backend/supabase_prompt9_security_migration.sql` | **Partial (Manual SQL Step Pending)** | Anonymous REST queries (`patients`, `audit_logs`) already return `[]`. Tightened Prompt 9 RLS policies, role-elevation triggers, immutable audit triggers, and `lab-reports-private` storage bucket rules must be executed in Supabase Dashboard **SQL Editor**. |
| **External SMS / WhatsApp Gateway** | Not configured | **Not Implemented** | Notifications are stored as in-app notification records (`notifications` table). No Twilio/WhatsApp API credentials or sender integration exist; not claimed as live SMS delivery. |

---

## 2. Architecture for Production Deployment

```text
Browser (HTTPS / WSS)
  │
  ├──► Vercel (Static React + TypeScript + Vite SPA: dist/)
  │      - SPA routing via vercel.json rewrites
  │      - Permissions-Policy: microphone=(self) for Gemini Live mic capture
  │      - Connects to Supabase Auth/Realtime (VITE_SUPABASE_URL + VITE_SUPABASE_ANON_KEY)
  │
  └──► Render Persistent Web Service (Python + FastAPI + Uvicorn)
         - Persistent process required for stateful WS /api/v1/voice/live sessions
         - REST API + WebSocket relay to Google Gemini Live API (GEMINI_API_KEY server-side)
         - Service-role access to Supabase PostgreSQL (SUPABASE_SERVICE_ROLE_KEY server-side)
```

> **Important:** Serverless functions (such as Vercel Serverless Functions or AWS Lambda) cannot sustain bidirectional, multi-minute Gemini Live audio WebSockets. Deploy `backend/` on a persistent Python container host such as **Render Web Services**.

---

## 3. Frontend Production Deployment (Vercel)

### Files Configured
- [vercel.json](file:///d:/mediflow%20ai/vercel.json) — SPA rewrites (`/(.*) -> /index.html`), static asset long-term caching (`/assets/*`), security headers (`X-Content-Type-Options: nosniff`, `X-Frame-Options: DENY`, `Referrer-Policy`), and `Permissions-Policy: microphone=(self)`.
- [vite.config.ts](file:///d:/mediflow%20ai/vite.config.ts) — Rollup vendor chunk splitting (`react`, `charts`, `motion`, `supabase`) keeping every bundle chunk under `500 kB`.
- [src/services/api.ts](file:///d:/mediflow%20ai/src/services/api.ts) — `getIntegrationConfig()` strips trailing slashes from `VITE_API_BASE_URL` and automatically derives `wss://<render-domain>/api/v1/voice/live` when `VITE_GEMINI_LIVE_WS_URL` is omitted (never falls back to `localhost:8000` in production builds).

### Vercel Project Settings
- **Framework Preset:** `Vite`
- **Root Directory:** `.` (repository root)
- **Build Command:** `npm run build`
- **Output Directory:** `dist`
- **Install Command:** `npm install`

### Vercel Environment Variables (Browser-Safe Only)
Configure these in **Vercel Project -> Settings -> Environment Variables** (`Production` & `Preview`):

| Variable | Value / Example | Notes |
|---|---|---|
| `VITE_SUPABASE_URL` | `https://<project-ref>.supabase.co` | Public Supabase project URL |
| `VITE_SUPABASE_ANON_KEY` | `<your-supabase-anon-publishable-key>` | Browser-safe anon key ONLY |
| `VITE_API_BASE_URL` | `https://<your-render-service>.onrender.com/api/v1` | Deployed Render backend `/api/v1` base URL |
| `VITE_GEMINI_LIVE_WS_URL` | *(optional)* `wss://<your-render-service>.onrender.com/api/v1/voice/live` | Automatically derived from `VITE_API_BASE_URL` if left unset |

**Never set** `GEMINI_API_KEY`, `SUPABASE_SERVICE_ROLE_KEY`, or `SUPABASE_JWT_SECRET` in Vercel environment variables.

---

## 4. FastAPI Backend Production Deployment (Render)

### Files Configured
- [render.yaml](file:///d:/mediflow%20ai/render.yaml) — Persistent Python Web Service targeting `rootDir: backend`.
- [backend/requirements.txt](file:///d:/mediflow%20ai/backend/requirements.txt) — Includes `fastapi`, `uvicorn[standard]` (WebSocket + HTTP), `pydantic-settings`, `PyJWT`, `supabase`, `google-genai`, `python-multipart`, `httpx`.
- [backend/app/config.py](file:///d:/mediflow%20ai/backend/app/config.py) — Supports both `ALLOWED_ORIGINS` and `MEDIFLOW_CORS_ORIGINS`, strips trailing slashes, and strips `localhost` / `127.0.0.1` origins when `MEDIFLOW_ENV=production`.
- [backend/app/main.py](file:///d:/mediflow%20ai/backend/app/main.py) — Exposes `/health` (fast liveness check) and `/health/ready` (verifies live Supabase query + Gemini key configuration).

### Render Service Settings
- **Service Type:** `Web Service` (Persistent Python Runtime)
- **Root Directory:** `backend`
- **Python Version:** `3.12.7`
- **Build Command:** `pip install -r requirements.txt`
- **Production Start Command (no `--reload`):**
  ```bash
  uvicorn app.main:app --host 0.0.0.0 --port $PORT --proxy-headers --forwarded-allow-ips="*" --ws-ping-interval 20 --ws-ping-timeout 20
  ```
- **Health Check Path:** `/health`

### Render Environment Variables (Server Secrets)
Configure these in **Render Dashboard -> Environment**:

| Variable | Value / Example |
|---|---|
| `MEDIFLOW_ENV` | `production` |
| `MEDIFLOW_API_PREFIX` | `/api/v1` |
| `ALLOWED_ORIGINS` | `https://<your-vercel-domain>.vercel.app` |
| `SUPABASE_URL` | `https://<project-ref>.supabase.co` |
| `SUPABASE_ANON_KEY` | `<your-supabase-anon-key>` |
| `SUPABASE_SERVICE_ROLE_KEY` | `<your-supabase-service-role-key>` *(Secret)* |
| `SUPABASE_JWT_SECRET` | `<your-supabase-jwt-secret>` *(Secret — Settings -> API -> JWT Secret)* |
| `GEMINI_API_KEY` | `<your-google-ai-studio-gemini-key>` *(Secret)* |
| `GEMINI_LIVE_MODEL` | `gemini-2.5-flash-native-audio-preview-12-2025` |

---

## 5. Supabase Production Configuration Checklist

1. **Apply SQL Migrations (Supabase Dashboard -> SQL Editor):**
   - Ensure base migrations [001_initial_schema.sql](file:///d:/mediflow%20ai/supabase/migrations/001_initial_schema.sql), [002_rls_policies.sql](file:///d:/mediflow%20ai/supabase/migrations/002_rls_policies.sql), [003_functions_and_realtime.sql](file:///d:/mediflow%20ai/supabase/migrations/003_functions_and_realtime.sql), and [supabase_prompt7_migration.sql](file:///d:/mediflow%20ai/backend/supabase_prompt7_migration.sql) are applied.
   - Execute [supabase_prompt9_security_migration.sql](file:///d:/mediflow%20ai/backend/supabase_prompt9_security_migration.sql) to enforce role-escalation triggers, strict per-role/patient/doctor RLS policies, immutable `audit_logs` triggers, and the private `lab-reports-private` storage bucket.
2. **Authentication -> URL Configuration:**
   - **Site URL:** `https://<your-vercel-domain>.vercel.app`
   - **Redirect URLs:**
     - `https://<your-vercel-domain>.vercel.app`
     - `https://<your-vercel-domain>.vercel.app/app`
     - `http://localhost:5173/app` *(optional for local testing)*
3. **Authentication -> Providers -> Email:**
   - Keep Email/Password enabled; enable email confirmations if onboarding non-preverified staff accounts, and verify password reset templates point to `{{ .RedirectTo }}`.
4. **Storage & Realtime:**
   - Confirm bucket `lab-reports-private` stays **Private** (`public = false`) after running `supabase_prompt9_security_migration.sql`.
   - Confirm Realtime is enabled only on required staff dashboard tables (`patients`, `appointments`, `patient_journeys`, `emergency_escalations`, `notifications`) — never grant anonymous `anon` read access to `audit_logs` or `patients`.

---

## 6. Post-Deployment Verification Smoke Tests

Once deployed to **Vercel** + **Render**, verify in order:
1. `GET https://<render-host>/health` -> `200 OK` (`database_mode: "supabase"`, `supabase_configured: true`, `gemini_configured: true`).
2. `GET https://<render-host>/health/ready` -> `200 OK` (`status: "ready"`, `database_check: "supabase_connected"`).
3. Direct browser navigation to `https://<vercel-host>/app/audit` and `https://<vercel-host>/app/live-voice` (hard reload returns `200 OK` SPA instead of `404`).
4. Sign in via Supabase Staff Auth (`Sign In`), confirm JWT Bearer requests return `200`, unauthenticated production API calls return `401`, and `wss://<render-host>/api/v1/voice/live` connects cleanly with microphone audio streaming & interruption.

---

## 7. Local Pre-Deployment Checks Executed

- **Backend Automated Tests (`pytest`):** `PYTHONPATH=backend python -m pytest backend\app\tests -v` -> **`45 passed in 8.50s`** (`0` failed, `0` skipped), covering `test_deployment_readiness.py` (3), `test_security.py` (20), `test_analytics.py` (4), `test_mediflow_backend.py` (7), `test_orchestration.py` (4), and `test_voice_receptionist.py` (7).
- **TypeScript Check:** `npx.cmd tsc --noEmit` -> **`exit 0`**.
- **Production Vite Build:** `npm.cmd run build` -> **`exit 0`** (chunked bundles all `< 500 kB`; zero secrets detected across `dist/assets/*.js`).
- **Simulated Production Env Build (`VITE_API_BASE_URL=https://mediflow-ai-backend.onrender.com/api/v1`):** Built cleanly; confirmed production API URL embedded in bundle.
- **Live FastAPI + Supabase Readiness Check:** `GET /health` -> `200 OK`, `GET /health/ready` -> `200 OK` (`supabase_connected`, `gemini_configured: true`), `POST /api/v1/voice/fallback-turn` -> `200 OK`.
