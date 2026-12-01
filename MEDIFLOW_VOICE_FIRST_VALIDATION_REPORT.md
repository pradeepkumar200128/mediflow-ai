# MediFlow AI — Voice-First Live Conversation & Spoken Patient Journey Validation Report

**Workspace:** `d:\mediflow ai`  
**Live Voice Model:** `gemini-2.5-flash-native-audio-preview-12-2025` (`google-genai` SDK v3.6.1, `v1beta` Bidirectional Live API)  
**Frontend URL:** `http://localhost:5173/app/live-voice`  
**Backend Relay & API:** `http://127.0.0.1:8000` (`WS /api/v1/voice/live`, REST `/api/v1/...`, live Supabase Postgres)  

---

## 1. Live Voice Architecture

MediFlow AI prioritizes **live bidirectional spoken voice** as the primary intake and booking channel while keeping typed input optional inside the same conversation:

- **Browser Capture (`src/services/voiceClient.ts`):**
  - Captures live microphone audio via `navigator.mediaDevices.getUserMedia({ audio: { channelCount: 1, echoCancellation: true, noiseSuppression: true, autoGainControl: true } })`.
  - Uses an **`AudioWorkletNode`** (`mediflow-pcm-capture` loaded cleanly via Blob URL) with an automatic `ScriptProcessorNode` fallback, connected to a muted zero-gain `GainNode` (`gain = 0`) so microphone audio never feeds back into local speakers.
  - Downsamples browser native audio (typically 48kHz/44.1kHz) cleanly to **16kHz 16-bit little-endian mono PCM** and streams frames continuously over `WS /api/v1/voice/live`.
- **Bidirectional FastAPI Relay & Gemini Live Engine (`backend/app/voice/gemini_live.py`, `backend/app/api/voice.py`):**
  - Connects cleanly to Gemini Live (`client.aio.live.connect`) with `Modality.AUDIO`, `input_audio_transcription`, `output_audio_transcription`, and `RealtimeInputConfig(AutomaticActivityDetection(disabled=False, start_of_speech_sensitivity=START_SENSITIVITY_HIGH, end_of_speech_sensitivity=END_SENSITIVITY_HIGH, prefix_padding_ms=100, silence_duration_ms=800), activity_handling=START_OF_ACTIVITY_INTERRUPTS)`.
  - Runs an outer `while not stop_event.is_set():` loop around `live_session.receive()` so the relay handles unlimited spoken turns until disconnect or explicit session end, offloading tool execution, escalation checks, and turn transcript persistence to background `asyncio.to_thread(...)` tasks so audio latency is never blocked.
- **Browser Playback (`src/services/voiceClient.ts`):**
  - Decodes incoming **24kHz 16-bit PCM** base64 chunks into WebAudio `AudioBufferSourceNode` instances scheduled cleanly (`Math.max(ctx.currentTime + 0.015, nextPlayTime)`), keeping microphone capture active during AI speech so patient barge-in works immediately. On server `state: interrupted`, flushes all active `AudioBufferSourceNode`s synchronously.
- **Voice + Text Unified Conversation (`src/pages/LiveVoicePage.tsx`):**
  - Both spoken PCM turns and optional typed turns (`{ type: "text", text }`) operate on the exact same `conversation_id`, `VoiceSessionContext`, `patient_journeys` state, and Supabase `conversation_messages` log.

---

## 2. Actual Audio Pipeline Verification

| Pipeline Stage | Verification Status | Observed Evidence |
| :--- | :--- | :--- |
| Browser `getUserMedia` + Permissions | Verified (Chrome CDP) | Granted mic sets `Mic Permission: granted`; denied mic surfaces `[role="alert"]` `MIC_PERMISSION_DENIED` + `Retry Live Voice` button (`task-883`). |
| `AudioWorkletNode` 48kHz -> 16kHz PCM Capture | Verified (Chrome CDP + FastAPI logs) | Chrome CDP streamed `1364`-byte 16kHz PCM frames (`2048` 48kHz samples downsampled by 3) continuously to `WS /api/v1/voice/live` (`task-841.log`, `task-883`). |
| Duplicate Audio Prevention & Teardown | Verified (Code Inspection + Chrome CDP) | `GeminiLiveVoiceClient.connect()` tears down any active WS/stream first and stamps connections with an incremental `sessionNonce`; `cleanupAudio()` disconnects `sourceNode`, `workletNode`, `processor`, `monitorGain`, revokes Blob URL, and closes `AudioContext`s. |
| 24kHz PCM Playback & RMS Waveform | Verified (Chrome CDP + Live WS PCM) | Browser rendered `Live Audio RMS Level` while receiving `180KB–1.1MB` 24kHz PCM response streams across turns (`task-760`, `task-883`, `task-943`). |
| VAD Turn Detection & Barge-In Interruption | Verified (Live WS PCM) | Baseline silence + `AutomaticActivityDetection` committed clean turn boundaries; speaking mid-AI-response emitted `states: ['interrupted', 'listening']` and continued into the next turn (`task-973`). |
| No Silent Fallback on Mic/WS Errors | Verified (Chrome CDP) | On mic denial, UI stayed visibly in error/notice state with `Retry Live Voice` (`task-883`) while keeping optional typed chat available on the same session ID. |

---

## 3. Section 8 Mandatory Browser & Audio Test Matrix (Honest Reporting)

> **Methodology Transparency:** Automated agent test harnesses do not contain physical human vocal cords or a physical room microphone. Therefore, real-browser DOM + WebAudio `getUserMedia`/`AudioWorkletNode` tests were conducted in **Google Chrome (headless CDP)** using Chrome's `--use-fake-ui-for-media-stream --use-fake-device-for-media-stream --use-file-for-fake-audio-capture=<wav>` media pipeline and `Browser.setPermission`, while full multi-turn booking, phonetic variations, corrections, returning-patient DOB verification, barge-in, and Hindi/Kannada dialogues were exercised through **automated real 16kHz spoken PCM streaming** directly against `ws://127.0.0.1:8000/api/v1/voice/live` (live Gemini Live API + live Supabase).

| # | Mandatory Scenario (Prompt Section 8) | Method Used | Result & Observed Evidence |
| :---: | :--- | :--- | :--- |
| **1** | Start a real browser session & grant microphone permission | Automated Chrome Browser (`--use-fake-device-for-media-stream`, CDP) | **PASS** (`task-883` Part A1): Chrome opened `/app/live-voice`, clicked `Start Live Voice Call`, reported `Mic Permission: granted`, `Live WebSocket Connected`, and active `Live Audio RMS Level`. |
| **2** | Speak a complete new-patient registration | Automated WebSocket Spoken 16kHz PCM (`gemini-2.5-flash-native-audio-preview-12-2025`) | **PASS** (`task-760`, `task-888` B1): Spoken name, DOB, gender, mobile collected turn-by-turn -> invoked `register_patient` -> created patient (`MRN-886516`) + `patient_journeys` row in Supabase. |
| **3** | Speak a returning-patient identification | Automated WebSocket Spoken 16kHz PCM | **PASS** (`task-973` B2): Spoken *"Clara Morales"* invoked `search_patient`, AI asked for DOB (`1978-04-14`) before disclosing records, then spoken DOB verified & unlocked Clara Morales' session. Phonetic ASR variant `"Clara Morellis"` also verified in `pytest` (`test_6`). |
| **4** | Speak a mobile number and verify recognition | Automated WebSocket Spoken 16kHz PCM | **PASS** (`task-760`, `task-888`): Spoken `"9876543210"` recognized cleanly into `register_patient(phone="9876543210")` and updated via `s1_fix_phone`. |
| **5** | Speak a misspelled doctor name & confirm suggested match | Automated WebSocket Spoken 16kHz PCM + Unit Test | **PASS** (`task-888` B1 & `test_21`): Spoken `"Dr. Elina Rostava"` triggered `check_doctor_availability` returning `status="doctor_confirmation_required"`; AI asked **verbally**: *"Did you mean Dr. Elena Rostova from the Cardiology department?"* Verbal confirmation (`s1_confirm_doc`) unlocked `check_doctor_availability(..., doctor_confirmed=True)` with real Cardiology slots. |
| **6** | Complete an appointment booking entirely through voice | Automated WebSocket Spoken 16kHz PCM | **PASS** (`task-760`, `task-888` B1): Spoken turns completed greeting -> registration -> phone update -> doctor confirmation -> slot selection -> explicit confirmation -> `book_appointment(confirmed_by_patient=True)` -> Booking ID spoken + confirmed in Supabase `appointments` (`booking_source: MediFlow Voice AI`). |
| **7** | Interrupt the AI while it is speaking (barge-in) | Automated WebSocket Spoken 16kHz PCM | **PASS** (`task-973` B2): After receiving `49,920` bytes of AI speech mid-turn, sending spoken `s2_bargein.wav` triggered `states: ['interrupted', 'listening']` and proceeded to process the interrupting turn. |
| **8** | Correct a previously spoken answer | Automated WebSocket Spoken 16kHz PCM + Unit Test | **PASS** (`task-888` B1 & `test_21`): Spoken *"Actually wait, please update my mobile number to 9876500001"* updated contact context naturally; `update_patient_contact` tool unit-tested in `test_21` (`phone` & `email` persisted). |
| **9** | Switch from voice to typing and back to voice | Automated Chrome Browser (`task-883` A1) + Live WS PCM (`task-943` B3) | **PASS**: Chrome A1 started via mic WAV (`convId: f19764e5-676b-4540-95e9-42891a375d1b`), submitted typed Cardiology prompt mid-call on the **same `convId`**, kept `stillConnected: true`, and received AI spoken response (`aiCount: 3`). Live WS B3 verified typed turn mid-voice in Hindi & Kannada replied in voice. |
| **10** | Test microphone denial and reconnection | Automated Chrome Browser (`Browser.setPermission`, CDP `task-883` A2) | **PASS**: Denying mic showed explicit `MIC_PERMISSION_DENIED` alert banner + `Mic Permission: denied` + `Retry Live Voice` button (no silent fallback). Re-granting + clicking `Retry Live Voice` reconnected cleanly (`wsConnected: true, micGranted: true`). |
| **11** | Long multi-turn conversation without restarting session | Automated WebSocket Spoken 16kHz PCM (`task-888` B1) | **PASS**: 7 consecutive turns (`Turn 0` through `Turn 6` booking completion) executed seamlessly on a single open WebSocket session (`conversation_id: 864fefec-e635-406b-98cd-6b84f464a942`) with `885` mic chunks & `1368` AI audio chunks. |
| **12** | Test English, Hindi & Kannada live voice | Automated WebSocket Spoken 16kHz PCM | **PASS** (`task-760`, `task-943` B3): English completed end-to-end booking; Hindi spoken audio (`नमस्ते, मुझे कार्डियोलॉजी डॉक्टर से अपॉइंटमेंट चाहिए`) received natural Hindi speech + Devanagari reply (`180,480` audio bytes); Kannada spoken audio (`ನಮಸ್ಕಾರ ನನಗೆ ಕಾಡಿಯಲಜಿ ಅಪ್ಪಾಯಿಂಟ್ಮೆಂಟೇಕು`) received natural Kannada speech + script reply (`280,320` audio bytes). |

*Note: Physical human room microphone testing by the end-user on their local audio device remains to be performed directly by speaking into `http://localhost:5173/app/live-voice`.*

---

## 4. Doctor Autocomplete & Smart Phonetic Recognition Summary

- Implemented phonetic consonant-skeleton matching (`_phonetic_key`) + `difflib.SequenceMatcher` + normalized substring scoring (`_match_doctors`) against real live Supabase `doctors` records inside `backend/app/voice/tools.py`.
- Added `suggest_doctor_matches` tool and verbal confirmation gates in `check_doctor_availability` and `book_appointment` so any phonetic/fuzzy match (`match_type == "phonetic_fuzzy"` or confidence `< 0.90`) pauses with `doctor_confirmation_required`, emits clickable real `suggested_doctors` pills in `LiveVoicePage.tsx`, and prompts Gemini to ask: *"Did you mean Dr. `<name>` from the `<department>` department?"* before checking slots or booking.
- Added phonetic fallback to `search_patient` so spoken ASR variations on returning patient surnames (e.g., `"Clara Morellis"` -> `"Clara Morales"`) locate candidate records while preserving strict DOB `verify_patient` enforcement prior to PHI disclosure.

---

## 5. WebSocket Stability, Reconnection & Automated Regression Suite

- **Backend `pytest` (`python -m pytest backend/app/tests -v`):** **14 / 14 passed** in `3.73s` after final code edits.
- **Frontend Typecheck (`npx.cmd tsc --noEmit`):** Exit code `0` (`0` errors).
- **Frontend Vite Production Build (`npm.cmd run build`):** Exit code `0` (`dist/assets/index-9VSxz3Yg.js`, built in `12.97s`).
- **Observed Upstream Preview Model Resilience:** During long preview sessions, `gemini-2.5-flash-native-audio-preview-12-2025` occasionally returned transient upstream WebSocket errors (`1006` / `1007`). Reconnection (`GeminiLiveVoiceClient` auto-retry with `?conversation_id=` up to 2 attempts + manual `Retry Live Voice`) preserves transcript, patient verification, and collected state across reconnects.

---

## 6. Exact Files Changed

- `backend/app/voice/tools.py` — Phonetic `_phonetic_key`, `_match_doctors`, `suggest_doctor_matches`, `update_patient_contact`, phonetic fallback in `search_patient`, verbal doctor confirmation gates & duplicate booking guard in `check_doctor_availability` / `book_appointment`.
- `backend/app/voice/gemini_live.py` — Voice-first `build_system_instruction`, balanced `AutomaticActivityDetection` (`END_SENSITIVITY_HIGH`, `silence_duration_ms=800`), mid-session `language` switch handler, unified `conversation_state` metadata on `TextFallbackReceptionist`, multi-turn `while` loop + background async DB persistence.
- `backend/app/api/voice.py` — `conversation_id` recovery parameter on `WS /api/v1/voice/live`.
- `backend/app/services/conversation_service.py` — `update_session_progress()` helper.
- `src/services/voiceClient.ts` — `AudioWorkletNode` capture + `ScriptProcessorNode` fallback, zero-gain monitor sink, `sessionNonce` duplicate-stream protection, `setLanguage()`, jitter-safe 24kHz PCM scheduling, `reconnecting` recovery, and explicit mic/WS error notices.
- `src/pages/LiveVoicePage.tsx` — Unified `conversation_id` continuity across Start / Resume / Retry / Typed Turn, **New Call** reset button, explicit `[role="alert"]` mic/WS error notice without silent fallback, clickable `suggested_doctors` chips, and live `Conversation Step` / `Retained Call Context` display.
- `src/types/mediflow.ts` — `turnId`, `isPartial`, `conversationState`, and `collectedInfo` types.
- `backend/app/tests/test_voice_receptionist.py` — Extended `test_6` and `test_21` covering phonetic returning-patient lookup, phonetic doctor confirmation workflow, `update_patient_contact`, and duplicate booking prevention.

---

## 7. Remaining Work

1. **Physical Human Microphone Verification:** User smoke-test speaking live into `http://localhost:5173/app/live-voice` over real desktop/mobile hardware (room acoustics / headset echo cancellation & speaker timing).
2. **Real Hospital Telephony & SMS/Email Providers:** Current appointment confirmations write to the hospital `notifications` table (`delivery_status='unread'`); connecting live Twilio PSTN SIP trunking or production SMS/email dispatch remains external to this local workspace.
