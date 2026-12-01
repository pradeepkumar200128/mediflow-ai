# MediFlow AI — Real-Time Voice Receptionist Architecture

## 1. End-to-End Architecture Flow
```text
Patient Microphone (16kHz PCM mono)
       │
       ▼ (WebAudio ScriptProcessor + RMS Level Meter)
LiveVoicePage.tsx + GeminiLiveVoiceClient (src/services/voiceClient.ts)
       │
       ▼ (WS /api/v1/voice/live)
FastAPI GeminiLiveRelay (backend/app/voice/gemini_live.py)
       ├──► Gemini Live API (v1beta · gemini-2.5-flash-native-audio-preview-12-2025)
       │         ├── Input/Output Audio Transcriptions
       │         ├── Native 24kHz PCM Audio Response + Interruption Handling
       │         └── Function Calling (24 Hospital Tools)
       ├──► Deterministic Safety Engine (backend/app/safety/emergency_rules.py)
       │         └── Independent EN/HI/KN red-flag scan → 112 directive + escalation
       └──► HospitalVoiceToolbox (backend/app/voice/tools.py)
                 └── FastAPI Services → Supabase PostgreSQL + Realtime
```

## 2. Backend Endpoints (`backend/app/api/voice.py`)
- `GET /api/v1/voice/status`: Reports `gemini_configured`, `gemini_live_model`, `supported_languages`, `fallback_available`, and `database_mode`.
- `WS /api/v1/voice/live?language=...`: Bidirectional WebSocket relay streaming 16kHz PCM audio in, 24kHz PCM audio out, transcripts, tool call events, interruptions, and emergency escalations.
- `POST /api/v1/voice/fallback-turn`: Deterministic + backend-tool text fallback when Gemini Live API or microphone hardware is unavailable.
- `POST /api/v1/voice/conversations/{conversation_id}/recover`: Recovers conversation message history and active `patient_journeys` context on reconnect.

## 3. Secure 24-Tool Inventory (`backend/app/voice/tools.py`)
- **Patient Tools**: `search_patient`, `register_patient`, `verify_patient`, `get_patient_details` (DOB verification enforced before PHI disclosure).
- **Appointment Tools**: `check_doctor_availability`, `get_available_slots`, `book_appointment` (requires `confirmed_by_patient=True`), `reschedule_appointment`, `cancel_appointment`, `get_appointment_details`.
- **Hospital Info & RAG Tools**: `get_doctor_information`, `get_department_information`, `get_hospital_hours`, `get_hospital_directions`, `search_hospital_knowledge`.
- **Patient Journey Tools**: `get_patient_journey`, `update_patient_journey`, `get_queue_status` *(mock token queue from live appointment)*, `get_billing_status` *(mock RCM)*, `get_report_status` *(mock LIS)*.
- **Notification Tools**: `send_appointment_confirmation`, `send_preparation_reminder`.
- **Human Handoff Tools**: `create_human_handoff`, `get_escalation_status`.

## 4. Multilingual & Deterministic Safety Support
- **Languages**: English, Hindi (Devanagari + Hinglish), Kannada (Kannada script + Kanglish).
- **10 Voice UI States**: `idle`, `connecting`, `listening`, `processing`, `speaking`, `interrupted`, `reconnecting`, `escalated`, `completed`, `error`.
- **Safety Priority**: Every incoming transcript is checked by `evaluate_emergency_rules()` independently of Gemini. Red flags immediately trigger an escalation record, notify staff on the dashboard, halt booking, and direct callers to **112** / nearest Emergency Department without diagnosing or prescribing.
