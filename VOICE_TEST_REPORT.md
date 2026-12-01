# MediFlow AI — Voice Receptionist Test Report (Prompt 3)

**Date:** 2026-11-30  
**Backend:** Python FastAPI (`google-genai 3.6.1`, Supabase PostgreSQL live + SQLite `:memory:` test mode)  
**Frontend:** React 18 + TypeScript + Vite (`src/services/voiceClient.ts`, `src/pages/LiveVoicePage.tsx`)

---

## 1. Automated Backend & Voice Tool Tests (`pytest`)
Command: `$env:PYTHONPATH="backend"; python -m pytest backend/app/tests/ -v`  
Result: **13 / 13 PASSED in 3.45s**

| Test # | Scenario Tested | Mode | Result |
| :---: | :--- | :--- | :---: |
| 1 | English conversation & intent detection | FastAPI Fallback + DB | PASS |
| 2 | Hindi conversation (`मुझे कार्डियोलॉजी...`) | FastAPI Fallback + DB | PASS |
| 3 | Kannada conversation (`ನನಗೆ ಕಾರ್ಡಿಯಾಲಜಿ appointment ಬೇಕು`) | FastAPI Fallback + DB | PASS |
| 4 | Hindi-English code switching (`Mujhe Dr. Rostova...`) | FastAPI Fallback + DB | PASS |
| 5 | New patient registration via `register_patient` tool | Toolbox + DB | PASS |
| 6 | Returning patient verification (`search_patient` + DOB `verify_patient` + PHI guard) | Toolbox + DB | PASS |
| 7 | Appointment booking (requires `confirmed_by_patient=True` + confirmation notification) | Toolbox + DB | PASS |
| 8 | Appointment rescheduling via `reschedule_appointment` | Toolbox + DB | PASS |
| 9 | Appointment cancellation via `cancel_appointment` | Toolbox + DB | PASS |
| 10 | Doctor availability lookup via `check_doctor_availability` | Toolbox + DB | PASS |
| 11 | Hospital FAQ / RAG retrieval (`get_hospital_hours`, `get_hospital_directions`) | Toolbox + RAG | PASS |
| 12 | Patient journey update via `update_patient_journey` | Toolbox + State Machine | PASS |
| 13 | Conversation memory persistence (`conversations` + `conversation_messages`) | FastAPI + DB | PASS |
| 14 | Conversation recovery (`POST /api/v1/voice/conversations/{id}/recover`) | FastAPI + DB | PASS |
| 15 | Human handoff (`create_human_handoff`) | Toolbox + Escalations | PASS |
| 16 | Emergency red-flag detection (EN, HI, KN + **112** fallback independent of LLM) | Deterministic Safety Engine | PASS |
| 17 | Gemini connection failure / missing `GEMINI_API_KEY` (`GEMINI_KEY_MISSING` on WS) | WebSocket Relay Test | PASS |
| 18 | Supabase failure / offline fallback handling | API Error Guard | PASS |
| 19 | Microphone permission denial / missing device handling | Code Inspection (`voiceClient.ts`) | PARTIAL (no hardware mic in CI) |
| 20 | Tool execution failure handling (unknown tool / missing args / unconfirmed booking) | Toolbox Error Handling | PASS |

---

## 2. Live Hardware & External API Verification
- **Verified Live Against Supabase (`xmxbqjteloypqfzabzmk.supabase.co`):**
  - `GET /api/v1/voice/status` → `{'gemini_configured': True, 'gemini_live_model': 'gemini-2.5-flash-native-audio-preview-12-2025', 'database_mode': 'supabase'}`
  - `POST /api/v1/voice/fallback-turn` in English, Hindi, Kannada, and Hinglish 112 emergency escalation + cleanup.
- **Verified Live Against Google Gemini Live API (`WS /api/v1/voice/live`):**
  - Connected cleanly to `gemini-2.5-flash-native-audio-preview-12-2025` (`v1beta`).
  - Received `session_started` → `state: listening` → `state: processing` → live backend `tool_call` / `tool_result` (`get_hospital_hours()`) → live `output_transcription` (`"Our Emergency Department..."`) → **61,440-byte `24kHz` native PCM audio chunk** (`state: speaking`).
- **Remaining Hardware-Only Test:**
  - Live browser physical microphone capture (`getUserMedia`) and speaker playback require interactive testing in the browser at `http://localhost:5173/app/live-voice`.
  - Known Limitations:
    1. Queue, Billing, and Lab Report tools return structured mock RCM/LIS status derived from live appointments/journeys until external hospital EHR APIs are integrated.
    2. Browser mic capture uses `ScriptProcessorNode` for broad single-bundle compatibility.
