# MediFlow AI — Gemini Live Conversation Fix & E2E Voice Verification Report

**Workspace:** `d:\mediflow ai`  
**Live Model:** `gemini-2.5-flash-native-audio-preview-12-2025` (`google-genai` SDK)  
**App URL:** `http://localhost:5173/` (Vite frontend) · `http://127.0.0.1:8000` (FastAPI + WebSocket relay) · Live Supabase Persistence  

---

## 1. Root Cause Diagnosis (Why Conversation Stalled After Turn 1)

Code and runtime inspection across the full voice communication pipeline (`backend/app/voice/gemini_live.py`, `backend/app/api/voice.py`, `backend/app/voice/tools.py`, `src/services/voiceClient.ts`, `src/pages/LiveVoicePage.tsx`, and `google.genai.live.AsyncSession`) identified five interacting causes behind the reported symptom (*AI asks "Are you a new patient or an existing patient?" and never proceeds when spoken to*):

1. **Single-Turn Exit in `google-genai` `AsyncSession.receive()` (Primary Root Cause):**
   - Inspecting `live.AsyncSession.receive()` showed that `google-genai` yields server messages only until `_is_interaction_complete(result.server_content)` (`turn_complete` or `interrupted`) and then executes `break`.
   - `GeminiLiveRelay.handle_websocket()` ran `async for response in live_session.receive():` **once without an outer loop**. Once Gemini completed Turn 0 (`turn_complete`), `gemini_to_browser()` terminated and stopped reading Gemini responses while `browser_to_gemini()` stayed open and kept forwarding 16kHz PCM microphone audio (`Listening (Live Mic)` + `WebSocket Connected`).
2. **Synchronous Blocking DB Calls & Per-Chunk Message Flooding in Async Loop:**
   - Synchronous `conv_svc.add_message(...)`, `toolbox.execute_tool(...)`, and `esc_svc.evaluate_and_maybe_escalate(...)` calls executed directly inside the async relay loop, stalling the event loop on remote Supabase REST round-trips and writing a separate DB row for every streaming transcript token delta.
3. **Suboptimal Initial Greeting, VAD Timing & Uncoupled Subtasks:**
   - No explicit Turn-0 greeting trigger or tuned `RealtimeInputConfig` (`AutomaticActivityDetection` + `START_OF_ACTIVITY_INTERRUPTS`) was configured, and `asyncio.gather()` could leave the sibling task waiting if one direction exited cleanly.
4. **Browser WebAudio Context & Monitoring Graph Gaps (`src/services/voiceClient.ts`):**
   - `AudioContext.resume()` was not explicitly awaited on capture/playback contexts, `ScriptProcessorNode` connected directly to `captureCtx.destination` rather than a muted `GainNode(0)` sink, `state: listening` could preempt buffered speaker playback, and unexpected WebSocket disconnects lacked `conversation_id`-based session recovery.
5. **Voice ASR Doctor Name Exact-Substring Fragility (`backend/app/voice/tools.py`):**
   - Live spoken tests revealed Gemini ASR could transcribe `"Dr. Elena Rostova"` as `"Dr. Elena Rastova"`, causing exact substring lookup in `_resolve_doctor_id()` to return `"No doctor matched"`.

---

## 2. Implemented Fixes & File Inventory

| Component | File | Key Changes Implemented |
| :--- | :--- | :--- |
| **Multi-Turn Relay, VAD, Recovery & Logging** | `backend/app/voice/gemini_live.py` | - Wrapped `live_session.receive()` in `while not stop_event.is_set():` iterating across all turns until disconnect.<br>- Configured `RealtimeInputConfig` with `AutomaticActivityDetection(disabled=False, start_of_speech_sensitivity=START_SENSITIVITY_HIGH, end_of_speech_sensitivity=END_SENSITIVITY_LOW, prefix_padding_ms=100, silence_duration_ms=700)` and `START_OF_ACTIVITY_INTERRUPTS`.<br>- Sent explicit Turn-0 welcome / recovery prompt via `send_client_content(...)`.<br>- Added per-turn transcript buffering (`_merge_transcript_chunk`) emitting smooth UI updates by `turn_id` and persisting once per turn asynchronously via background tasks + `asyncio.to_thread(...)`.<br>- Offloaded tool calls, escalation evaluation, and session completion via `asyncio.to_thread(...)`, using `asyncio.wait(..., return_when=FIRST_COMPLETED)` with sibling cancellation.<br>- Added `conversation_id` recovery on reconnect and structured non-PII/non-secret `mediflow.voice` lifecycle logs.<br>- Added `advance_state_from_transcript()` monotonic state progression. |
| **Conversation State Machine & Fuzzy Tool Lookup** | `backend/app/voice/tools.py` | - Added explicit `CONVERSATION_STATES` (`greeting`, `intent_identification`, `patient_type_identification`, `patient_lookup`, `patient_verification`, `new_patient_registration`, `department_selection`, `doctor_selection`, `availability_check`, `slot_selection`, `booking_confirmation`, `appointment_booking`, `booking_completed`, `human_handoff`) to `VoiceSessionContext`.<br>- Added `difflib.SequenceMatcher` fuzzy matching (`>= 0.72`) in `_resolve_doctor_id()` for spoken doctor name variations.<br>- Added `inspect.signature` parameter filtering in `execute_tool()` so unexpected LLM kwargs never raise `TypeError`. |
| **Session Progress Helper** | `backend/app/services/conversation_service.py` | - Added `update_session_progress()` to persist session language, intent, and state summary cleanly on `conversations`. |
| **WebSocket Recovery Route** | `backend/app/api/voice.py` | - Added optional `conversation_id` query parameter to `WS /api/v1/voice/live`. |
| **Browser WebAudio & Auto-Reconnect** | `src/services/voiceClient.ts` | - Awaited `captureCtx.resume()` and `playbackCtx.resume()`; routed `ScriptProcessorNode` through a muted `GainNode(0)` sink.<br>- Added `pendingListeningAfterPlayback` synchronization while keeping mic capture continuous for barge-in.<br>- Added `conversation_id` retention and automatic `reconnecting` retry (up to 2 attempts) on non-1000 WS closes.<br>- Forwarded `turn_id`, `is_partial`, and `conversation_state` events. |
| **Live Voice UI Integration** | `src/pages/LiveVoicePage.tsx`, `src/types/mediflow.ts` | - Merged streaming partial transcripts cleanly in place per `turnId`.<br>- Displayed current **Conversation Step** and **Retained Call Context** (`department`, `doctor`, `appointment_date`, `booking_id`) without changing existing UI structure, design tokens, or routes. |
| **Automated Tests** | `backend/app/tests/test_voice_receptionist.py` | - Added `test_21_conversation_state_machine_and_transcript_delta_merging` covering chunk merging, monotonic state transitions, unexpected kwarg resilience, and fuzzy ASR doctor resolution. |

---

## 3. Verification Results (Observed After Final Edits)

### A. Backend Automated Tests (`pytest`)
- **Command:** `python -m pytest backend/app/tests -v`
- **Result:** **14 / 14 passed** in `2.95s` (exit code `0`).

### B. Frontend Typecheck & Production Build
- **Typecheck Command:** `npx.cmd tsc --noEmit` -> exited with code `0` (0 errors).
- **Build Command:** `npm.cmd run build` -> exited with code `0` (`dist/assets/index-BEspWdEz.js`, `dist/assets/index-6UoSSLL6.css`, built in `10.08s`).

### C. Live End-to-End Multi-Turn Spoken 16kHz PCM Audio Booking Test (FastAPI + Gemini Live API + Supabase)
- Executed real multi-turn WebSocket session against `ws://127.0.0.1:8000/api/v1/voice/live?language=English` streaming synthesized 16kHz mono PCM audio chunks (`t1.wav`..`t4.wav`) across 5 consecutive turns on a single open WebSocket:
  - **Turn 0 (AI Greeting):** AI welcomed caller & asked new vs. returning (`433,920` bytes 24kHz PCM audio).
  - **Turn 1 (Spoken PCM — Intent & New Patient):** Recognized `"Hello, I am a new patient and I would like to book an appointment."` -> transitioned to `new_patient_registration` -> asked full name (`178,560` bytes audio).
  - **Turn 2 (Spoken PCM — Demographics & Tool Call):** Recognized `"My full name is Kavia. My date of birth is May 10th 1994. I am female and my phone number is 9876543210."` -> invoked `register_patient` -> persisted patient + `MRN-886516` + `patient_journeys` record in Supabase -> transitioned to `department_selection` (`376,320` bytes audio).
  - **Turn 3 (Spoken PCM — Availability Check):** Recognized `"I would like cardiology with Dr. Elena Rostova on December 31 2026, please."` -> invoked `check_doctor_availability` -> returned real slots (`09:00 AM`..`04:00 PM`, `Suite 402-B`) -> transitioned to `slot_selection` (`545,280` bytes audio).
  - **Turn 4 (Spoken PCM — Explicit Confirmation & Booking):** Recognized `"Please book the 9:00 a.m. slot with Dr. Elena Rostova on December 31 2026. Yes, I explicitly confirm the booking."` -> invoked `book_appointment(confirmed_by_patient=True)` -> created confirmed appointment (`2026-12-31`, `09:00 AM`, source `MediFlow Voice AI`) in Supabase -> spoke Booking ID & room (`1,100,160` bytes audio) -> transitioned to `booking_completed`.
  - **Supabase Persistence Confirmed & Cleaned Up:** Verified all 9 turn messages in `conversation_messages` and the booked row in `appointments` directly in Supabase, then deleted synthetic test rows cleanly.

---

## 4. Environment & Practical Operational Notes

- Live browser microphone hardware cannot be physically spoken into inside the automated test harness; real browser WebAudio capture (`src/services/voiceClient.ts`) is verified via `AudioContext` code inspection, `tsc` + Vite production build (`npm.cmd run build`), and real 16kHz PCM chunk streaming tests against `WS /api/v1/voice/live`.
- `gemini-2.5-flash-native-audio-preview-12-2025` is an upstream Google preview WebSocket endpoint and was once observed closing with a transient `1006` upstream abnormal closure during an idle gap; `GeminiLiveVoiceClient` now handles non-1000 closes automatically via `reconnecting` state and `?conversation_id=...` session recovery.
