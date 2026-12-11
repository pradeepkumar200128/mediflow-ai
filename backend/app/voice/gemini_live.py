"""
MediFlow AI — Gemini Live API Bidirectional Relay & Text Receptionist Fallback.

Uses google-genai SDK (`client.aio.live.connect`) with v1beta native audio model,
live input/output transcription, interruption handling, secure backend tool calling,
and an independent deterministic multilingual emergency safety layer.
"""

import asyncio
import base64
import json
import logging
import re
import time
import uuid
from typing import Any, Dict, List, Optional

from fastapi import WebSocket, WebSocketDisconnect
from google import genai
from google.genai import types

from app.config import get_settings
from app.database import DatabaseManager, today_date_iso
from app.safety.emergency_rules import evaluate_emergency_rules
from app.schemas.models import ConversationCreate, ConversationEndRequest, ConversationMessageCreate
from app.services.audit_service import AuditService
from app.services.conversation_service import ConversationService
from app.services.escalation_service import EscalationService
from app.services.journey_service import JourneyService
from app.services.patient_service import PatientService
from app.voice.tools import (
    HospitalVoiceToolbox,
    VoiceSessionContext,
    build_gemini_tool_declarations,
)

logger = logging.getLogger("mediflow.voice")


def build_system_instruction(
    preferred_language: str = "Auto-Detect",
    recovered_summary: str = "",
) -> str:
    lang_hint = (
        f"Preferred caller language is {preferred_language}. Respond naturally in {preferred_language} "
        "unless the caller switches languages."
        if preferred_language and preferred_language != "Auto-Detect"
        else "Automatically detect whether the caller is speaking English, Hindi (including Hinglish), "
        "or Kannada (including Kanglish), and respond naturally in the same language."
    )
    recovery_block = (
        f"\n\nRECOVERED SESSION CONTEXT (DO NOT RE-ASK COLLECTED INFORMATION):\n{recovered_summary}\n"
        if recovered_summary
        else ""
    )
    return (
        "You are MediFlow, the enterprise VOICE-FIRST AI hospital receptionist for St. Jude Metropolitan Medical Centre.\n"
        f"{lang_hint}\n\n"
        "VOICE-FIRST CONVERSATIONAL RULES (HIGHEST PRIORITY):\n"
        "- Conduct the ENTIRE patient intake, verification, doctor lookup, slot selection, corrections, and final confirmation "
        "through natural spoken conversation. NEVER ask the patient to type information into a form when they can speak it.\n"
        "- Ask ONE clear, concise question per turn and wait for the caller's spoken answer before moving to the next question.\n"
        "- If the caller types a message alongside the voice call, acknowledge what they typed naturally by VOICE and continue "
        "speaking in the exact same conversation without restarting or repeating answered questions.\n"
        "- ALWAYS remember everything already provided verbally or via typed input in this conversation. NEVER re-ask for "
        "patient type, name, mobile number, email, date of birth, gender, department, doctor, or reason for visit once collected.\n\n"
        "COMPLETE PATIENT & BOOKING JOURNEY:\n"
        "- Step 1 (Greeting & Patient Type): Greet warmly and ask how you can help plus whether they are a new or returning patient.\n"
        "- Step 2A (New Patient): Collect verbally one step at a time: full name, mobile number, date of birth (YYYY-MM-DD), gender, "
        "and optional email when helpful -> call register_patient.\n"
        "- Step 2B (Returning Patient): Ask for full name, phone number, or MRN -> call search_patient -> ask date of birth "
        "-> call verify_patient BEFORE sharing any patient records.\n"
        "- Step 3 (Department, Doctor & Reason): Identify department, reason for appointment, preferred doctor, preferred date & time.\n"
        "- Step 4 (Smart Doctor Name Recognition): If a spoken doctor name sounds misspelled or uncertain, call suggest_doctor_matches or "
        "check_doctor_availability(doctor_confirmed=False). If status is doctor_confirmation_required, ask verbally: "
        "'Did you mean Dr. <full_name> from the <department> department?' and wait for explicit confirmation before calling "
        "check_doctor_availability(..., doctor_confirmed=True).\n"
        "- Step 5 (Availability & Verbal Corrections): Present real available slots from tools. If the caller corrects their phone/email, "
        "call update_patient_contact. If they change the doctor or date, ALWAYS re-run check_doctor_availability / get_available_slots.\n"
        "- Step 6 (Explicit Confirmation & Booking): Repeat exact doctor, department, date, and time -> ask for explicit verbal confirmation "
        "-> call book_appointment(confirmed_by_patient=True, doctor_confirmed=True, reason_for_visit=...) -> speak the Booking ID, room, "
        "and offer confirmation notification / hospital directions / preparation instructions.\n"
        "- Step 7 (Arrival, Check-In, Queue, Billing, Reports & Follow-Up): When a verified caller says they arrived at the hospital, "
        "check their appointment via get_appointment_details and offer digital check-in via complete_hospital_checkin. For queue questions "
        "('How many people are ahead of me?'), call get_queue_status and quote the exact token, patients_ahead, and note that wait time is "
        "an estimate (not a guarantee). For billing ('get_billing_status'), reports ('get_report_status'), or follow-up ('get_followup_status'), "
        "always verify DOB first and communicate ONLY real backend administrative statuses (never interpret lab results or diagnose).\n\n"
        "STRICT CLINICAL & SAFETY RULES:\n"
        "1. NEVER diagnose medical conditions, prescribe medication, or give clinical treatment advice.\n"
        "2. If a caller reports emergency symptoms (chest pain, difficulty breathing, unconsciousness, stroke signs, "
        "severe bleeding, high fever with lethargy, seizures), IMMEDIATELY stop booking, tell them to call 112 "
        "or go to the nearest Emergency Department right away, do NOT reassure them they are safe, and call create_human_handoff.\n"
        "3. NEVER invent doctors, slots, schedules, hours, directions, billing status, or report results. Always use backend tools.\n"
        "4. Do not translate patient proper names, mobile numbers, or MRN codes.\n"
        "5. If speech is unclear or noisy, politely ask the caller to repeat clearly. If verification fails or the caller asks for staff, "
        "call create_human_handoff with a structured summary and never falsely claim a live PSTN transfer."
        f"{recovery_block}"
    )


def detect_language_and_intent(text: str, selected_lang: str = "Auto-Detect") -> Dict[str, str]:
    t = (text or "").strip()
    tl = t.lower()

    # Script & transliteration detection
    if selected_lang and selected_lang != "Auto-Detect":
        language = selected_lang
    elif re.search(r"[\u0900-\u097F]", t) or any(
        w in tl for w in ("mujhe", "chahiye", "bukhar", "seene", "dard", "samay", "kya", "namaste", "doctor se")
    ):
        language = "Hindi"
    elif re.search(r"[\u0C80-\u0CFF]", t) or any(
        w in tl for w in ("nanage", "beku", "novu", "vaidyaru", "namaskara", "samaya", "aaspitre")
    ):
        language = "Kannada"
    else:
        language = "English"

    # 16 administrative & clinical intents
    safety = evaluate_emergency_rules(t, language)
    if safety.is_emergency:
        intent = "emergency_escalation"
    elif any(k in tl for k in ("human", "staff", "receptionist", "agent", "operator", "इंसान", "स्टाफ", "ಸಿಬ್ಬಂದಿ")):
        intent = "human_assistance"
    elif any(k in tl for k in ("reschedule", "postpone", "change appointment", "बदल", "ಬದಲಾಯಿಸ")):
        intent = "appointment_rescheduling"
    elif any(k in tl for k in ("cancel", "रद्द", "ರದ್ದು")):
        intent = "appointment_cancellation"
    elif any(k in tl for k in ("new patient", "register", "registration", "नया मरीज", "ಹೊಸ ರೋಗಿ")):
        intent = "new_patient_registration"
    elif any(k in tl for k in ("returning", "existing", "mrn", "dob", "verify")):
        intent = "existing_patient_identification"
    elif any(k in tl for k in ("available", "availability", "slots", "free", "उपलब्ध", "ಲಭ್ಯ")):
        intent = "doctor_availability"
    elif any(k in tl for k in ("book", "appointment", "अपॉइंटमेंट", "ನೇಮಕಾತಿ")):
        intent = "appointment_booking"
    elif any(k in tl for k in ("preparation", "fasting", "prep", "तैयारी", "ತಯಾರಿ")):
        intent = "preparation_instructions"
    elif any(k in tl for k in ("hours", "timing", "open", "close", "समय", "ಸಮಯ")):
        intent = "hospital_timings"
    elif any(k in tl for k in ("direction", "where", "location", "parking", "floor", "कहाँ", "ಎಲ್ಲಿ")):
        intent = "hospital_directions"
    elif any(k in tl for k in ("department", "cardiology", "neurology", "pediatrics", "orthopedics", "pulmonology")):
        intent = "department_information"
    elif any(k in tl for k in ("reached the hospital", "arrived", "check in", "check-in", "पहुंच", "ತಲುಪ")):
        intent = "hospital_checkin"
    elif any(k in tl for k in ("queue", "wait", "token", "turn", "ahead of me")):
        intent = "queue_status"
    elif any(k in tl for k in ("bill", "payment", "invoice", "copay", "insurance")):
        intent = "billing_status"
    elif any(k in tl for k in ("report", "lab", "mri", "result", "test")):
        intent = "report_status"
    else:
        intent = "hospital_faq"

    return {"language": language, "intent": intent}


class TextFallbackReceptionist:
    """
    Deterministic + Backend-Tool Text Fallback when Gemini Live API is unavailable
    (e.g., GEMINI_API_KEY not configured, network error, or microphone denied).
    Never fabricates records or pretends live voice audio occurred.
    """

    def __init__(self, db: DatabaseManager) -> None:
        self.db = db

    def process_turn(
        self,
        utterance: str,
        conversation_id: Optional[str],
        selected_language: str = "Auto-Detect",
        verified_patient_id: Optional[str] = None,
        actor_id: Optional[str] = None,
        actor_name: str = "MediFlow Fallback",
    ) -> Dict[str, Any]:
        audit = AuditService(self.db)
        journey_svc = JourneyService(self.db, audit)
        conv_svc = ConversationService(self.db, audit, journey_svc)
        esc_svc = EscalationService(self.db, audit)

        meta = detect_language_and_intent(utterance, selected_language)
        language = meta["language"]
        intent = meta["intent"]

        # Create or reuse persistent conversation
        if not conversation_id:
            conv = conv_svc.create_conversation(
                ConversationCreate(
                    patient_id=verified_patient_id,
                    conversation_channel="text_fallback",
                    language=language,
                    intent=intent,
                ),
                actor_id=actor_id,
                actor_name=actor_name,
            )
            conversation_id = conv["id"]

        conv_svc.add_message(
            conversation_id,
            ConversationMessageCreate(speaker="patient", message_content=utterance),
        )

        ctx = VoiceSessionContext(
            conversation_id=conversation_id,
            actor_id=actor_id,
            actor_name=actor_name,
            verified_patient_id=verified_patient_id,
            language=language,
            detected_intent=intent,
        )
        toolbox = HospitalVoiceToolbox(self.db, ctx)
        tool_events: List[Dict[str, Any]] = []

        # 1. Deterministic emergency check runs FIRST regardless of intent or LLM
        safety = evaluate_emergency_rules(utterance, language)
        if safety.is_emergency:
            esc = esc_svc.evaluate_and_maybe_escalate(utterance, verified_patient_id, conversation_id)
            reply = safety.safe_directive
            conv_svc.add_message(
                conversation_id,
                ConversationMessageCreate(speaker="ai", message_content=reply),
            )
            return {
                "conversation_id": conversation_id,
                "language": language,
                "intent": "emergency_escalation",
                "state": "escalated",
                "reply": reply,
                "is_emergency": True,
                "escalation": esc.get("escalation"),
                "tool_events": [
                    {
                        "tool": "deterministic_emergency_rules",
                        "ok": True,
                        "summary": f"{safety.urgency_level}: {', '.join(safety.matched_keywords)}",
                    }
                ],
                "verified_patient_id": ctx.verified_patient_id,
            }

        # 2. Deterministic backend tool routing for text fallback
        reply = ""
        if intent == "human_assistance":
            handoff = toolbox.execute_tool(
                "create_human_handoff",
                {"reason": f"Caller requested human assistance: {utterance}", "urgency_level": "High"},
            )
            tool_events.append({"tool": "create_human_handoff", "ok": True, "result": handoff})
            reply = (
                "I have created a priority staff handoff request with your conversation summary. "
                "A reception coordinator will review your request shortly."
            )
        elif intent in ("hospital_timings", "hospital_directions", "preparation_instructions", "hospital_faq", "department_information"):
            rag = toolbox.execute_tool("search_hospital_knowledge", {"query": utterance})
            tool_events.append({"tool": "search_hospital_knowledge", "ok": True, "result": rag})
            excerpts = rag.get("approved_excerpts") or []
            if excerpts:
                reply = f"{excerpts[0]['title']}: {excerpts[0]['content']}"
            else:
                reply = (
                    "I could not find a specific policy matching that question in our approved Knowledge Base. "
                    "Would you like me to connect you with a hospital reception coordinator?"
                )
        elif intent in ("doctor_availability", "appointment_booking"):
            dept = ""
            for d in ("Cardiology", "Neurology", "Orthopedics", "Pediatrics", "Pulmonology", "Internal Medicine"):
                if d.lower() in utterance.lower():
                    dept = d
                    break
            slots = toolbox.execute_tool("get_available_slots", {"department_name": dept})
            tool_events.append({"tool": "get_available_slots", "ok": "error" not in slots, "result": slots})
            docs = slots.get("doctors") or []
            if docs:
                summary_lines = [
                    f"{d['doctor_name']} ({d['department_name']}, {d['room']}): "
                    f"{', '.join(d['available_slots'][:3] + (d['available_slots'][-2:] if len(d['available_slots']) > 5 else d['available_slots'][3:]))}"
                    for d in docs[:4]
                    if d.get("available_slots")
                ]
                if language == "Hindi":
                    reply = "उपलब्ध अपॉइंटमेंट स्लॉट: " + " | ".join(summary_lines) + "। कृपया बताएं कि आप नए मरीज हैं या पहले आ चुके हैं, और किस स्लॉट की पुष्टि करें?"
                elif language == "Kannada":
                    reply = "ಲಭ್ಯವಿರುವ ಅಪಾಯಿಂಟ್‌ಮೆಂಟ್ ಸಮಯಗಳು: " + " | ".join(summary_lines) + ". ನೀವು ಹೊಸ ರೋಗಿಯೇ ಅಥವಾ ಹಿಂದೆ ಬಂದಿದ್ದೀರೇ, ಮತ್ತು ಯಾವ ಸಮಯವನ್ನು ದೃಢೀಕರಿಸಲಿ?"
                else:
                    reply = (
                        f"Here are live available slots for {slots['date']}: "
                        + " | ".join(summary_lines)
                        + ". Are you a new or returning patient, and which slot would you like me to confirm?"
                    )
            else:
                reply = "Could you please share which clinical department or doctor you would like to check availability for?"
        elif intent == "new_patient_registration":
            reply = (
                "Welcome to St. Jude Metropolitan Medical Centre. To register as a new patient, "
                "please provide your full name, date of birth (YYYY-MM-DD), gender, and phone number."
            )
        else:
            reply = (
                "Certainly. May I know whether you are a new or returning patient, and how I can assist "
                "with appointments, doctor availability, or hospital information today?"
            )

        advance_state_from_transcript(ctx, utterance, language, intent)
        conv_svc.add_message(
            conversation_id,
            ConversationMessageCreate(
                speaker="ai",
                message_content=reply,
                metadata={
                    "conversation_state": ctx.conversation_state,
                    "collected_info": ctx.collected_info,
                    "intent": intent,
                    "language": language,
                },
            ),
        )
        conv_svc.update_session_progress(
            conversation_id,
            language=language,
            intent=intent,
            summary=f"State: {ctx.conversation_state} | Intent: {intent}",
        )
        return {
            "conversation_id": conversation_id,
            "language": language,
            "intent": intent,
            "conversation_state": ctx.conversation_state,
            "state": "completed",
            "reply": reply,
            "is_emergency": False,
            "tool_events": tool_events,
            "verified_patient_id": ctx.verified_patient_id,
        }


def _merge_transcript_chunk(existing: str, chunk: str) -> str:
    """Concatenate incremental Gemini subword/word transcription deltas preserving native spacing."""
    if not chunk:
        return existing
    if not existing:
        return chunk.lstrip()
    return f"{existing}{chunk}"


def advance_state_from_transcript(ctx: VoiceSessionContext, utterance: str, language: str, intent: str) -> str:
    """Progress the explicit conversation state machine monotonically based on caller utterance + verified context."""
    tl = (utterance or "").lower()
    ctx.language = language
    if intent and intent != "hospital_faq":
        ctx.detected_intent = intent

    if intent == "emergency_escalation" or intent == "human_assistance":
        return ctx.transition("human_handoff")

    if any(w in tl for w in ("new patient", "first time", "register", "नया मरीज", "ಹೊಸ ರೋಗಿ")):
        ctx.patient_type = "new"
        if not ctx.verified_patient_id:
            return ctx.transition("new_patient_registration")

    if any(w in tl for w in ("returning", "existing", "already registered", "before", "पहले आ", "ಹಿಂದೆ")):
        ctx.patient_type = "returning"
        if not ctx.verified_patient_id:
            return ctx.transition("patient_lookup")

    if ctx.conversation_state == "greeting":
        return ctx.transition(
            "department_selection" if ctx.verified_patient_id else "patient_type_identification"
        )

    if ctx.conversation_state in ("patient_type_identification", "intent_identification"):
        if ctx.verified_patient_id:
            return ctx.transition("department_selection")

    for dept in ("Cardiology", "Neurology", "Orthopedics", "Pediatrics", "Pulmonology", "Internal Medicine"):
        if dept.lower() in tl:
            ctx.collected_info["department"] = dept
            if ctx.verified_patient_id and ctx.conversation_state in ("greeting", "patient_type_identification", "department_selection"):
                return ctx.transition("doctor_selection")

    return ctx.conversation_state


class GeminiLiveRelay:
    """
    Real-time bidirectional WebSocket relay between MediFlow browser client and Gemini Live API.
    """

    def __init__(self, db: DatabaseManager) -> None:
        self.db = db
        self.settings = get_settings()

    def _build_realtime_config(
        self,
        preferred_language: str,
        recovered_summary: str = "",
    ) -> types.LiveConnectConfig:
        vad_config = types.RealtimeInputConfig(
            automatic_activity_detection=types.AutomaticActivityDetection(
                disabled=False,
                start_of_speech_sensitivity=types.StartSensitivity.START_SENSITIVITY_HIGH,
                end_of_speech_sensitivity=types.EndSensitivity.END_SENSITIVITY_HIGH,
                prefix_padding_ms=100,
                silence_duration_ms=800,
            ),
            activity_handling=types.ActivityHandling.START_OF_ACTIVITY_INTERRUPTS,
        )
        return types.LiveConnectConfig(
            response_modalities=[types.Modality.AUDIO],
            system_instruction=types.Content(
                parts=[
                    types.Part.from_text(
                        text=build_system_instruction(preferred_language, recovered_summary)
                    )
                ]
            ),
            tools=build_gemini_tool_declarations(),
            input_audio_transcription=types.AudioTranscriptionConfig(),
            output_audio_transcription=types.AudioTranscriptionConfig(),
            realtime_input_config=vad_config,
        )

    async def handle_websocket(
        self,
        websocket: WebSocket,
        preferred_language: str = "Auto-Detect",
        conversation_id: Optional[str] = None,
        ws_actor: Optional[Any] = None,
    ) -> None:
        from starlette.websockets import WebSocketState

        if websocket.client_state != WebSocketState.CONNECTED:
            await websocket.accept()

        if not self.settings.is_gemini_configured:
            logger.warning("Gemini Live rejected WS: GEMINI_API_KEY missing")
            await websocket.send_json(
                {
                    "type": "error",
                    "code": "GEMINI_KEY_MISSING",
                    "message": (
                        "GEMINI_API_KEY is not configured in backend/.env. "
                        "Real-time Gemini Live audio requires a valid Google AI Studio key. "
                        "You may still use the Text Receptionist Fallback below."
                    ),
                }
            )
            await websocket.close(code=1008)
            return

        audit = AuditService(self.db)
        journey_svc = JourneyService(self.db, audit)
        conv_svc = ConversationService(self.db, audit, journey_svc)
        esc_svc = EscalationService(self.db, audit)
        patient_svc = PatientService(self.db, audit)

        recovered_summary = ""
        recovered_state = "greeting"
        recovered_patient_id: Optional[str] = None
        recovered_patient_name: Optional[str] = None
        recovered_mrn: Optional[str] = None
        recovered_info: Dict[str, Any] = {}
        recovered_intent = "General Reception"
        is_resumed = False

        if conversation_id:
            try:
                existing = await asyncio.to_thread(conv_svc.get_conversation_with_messages, conversation_id)
                if ws_actor and not getattr(ws_actor, "is_staff", True):
                    actor_pid = getattr(ws_actor, "patient_id", None)
                    if not actor_pid or existing.get("patient_id") != actor_pid:
                        raise PermissionError("Unauthorized conversation recovery blocked.")
                is_resumed = True
                recovered_patient_id = existing.get("patient_id")
                recovered_intent = existing.get("intent") or "General Reception"
                if recovered_patient_id:
                    pat = await asyncio.to_thread(patient_svc.get_patient_detail, recovered_patient_id)
                    recovered_patient_name = pat.get("full_name")
                    recovered_mrn = pat.get("patient_code")
                msgs = existing.get("messages") or []
                for m in msgs:
                    meta = m.get("metadata")
                    if isinstance(meta, str):
                        try:
                            meta = json.loads(meta)
                        except Exception:
                            meta = {}
                    if isinstance(meta, dict):
                        if meta.get("conversation_state"):
                            recovered_state = str(meta["conversation_state"])
                        if isinstance(meta.get("collected_info"), dict):
                            recovered_info.update(meta["collected_info"])
                recent_lines = [
                    f"{m.get('speaker', 'system').upper()}: {m.get('message_content', '')}"
                    for m in msgs[-8:]
                    if m.get("message_content")
                ]
                recovered_summary = (
                    f"State={recovered_state}; VerifiedPatient={recovered_patient_name or 'None'} "
                    f"(MRN={recovered_mrn or 'None'}, ID={recovered_patient_id or 'None'}); "
                    f"Collected={json.dumps(recovered_info)}. Recent transcript:\n"
                    + "\n".join(recent_lines)
                )
                logger.info(
                    "Recovered live session conversation_id=%s state=%s verified=%s",
                    conversation_id,
                    recovered_state,
                    bool(recovered_patient_id),
                )
            except Exception as rec_exc:
                logger.warning("Could not recover conversation_id=%s (%s); starting fresh session", conversation_id, rec_exc)
                conversation_id = None

        if not conversation_id:
            conv = await asyncio.to_thread(
                conv_svc.create_conversation,
                ConversationCreate(
                    conversation_channel="voice_ai",
                    language="English" if preferred_language == "Auto-Detect" else preferred_language,
                    intent="General Reception",
                ),
                None,
                "MediFlow Gemini Live",
            )
            conversation_id = conv["id"]

        ctx = VoiceSessionContext(
            conversation_id=conversation_id,
            actor_name="MediFlow Gemini Live",
            verified_patient_id=recovered_patient_id,
            verified_patient_name=recovered_patient_name,
            verified_mrn=recovered_mrn,
            language=preferred_language,
            detected_intent=recovered_intent,
            conversation_state=recovered_state,
            collected_info=recovered_info,
        )
        toolbox = HospitalVoiceToolbox(self.db, ctx)

        logger.info(
            "Starting Gemini Live session conversation_id=%s model=%s lang=%s resumed=%s",
            conversation_id,
            self.settings.gemini_live_model,
            preferred_language,
            is_resumed,
        )

        await websocket.send_json(
            {
                "type": "session_started",
                "conversation_id": conversation_id,
                "model": self.settings.gemini_live_model,
                "state": "connecting",
                "resumed": is_resumed,
                **ctx.to_state_payload(),
            }
        )

        client = genai.Client(
            api_key=self.settings.gemini_api_key,
            http_options={"api_version": "v1beta"},
        )
        config = self._build_realtime_config(preferred_language, recovered_summary)

        stop_event = asyncio.Event()
        mic_chunks_received = 0
        gemini_audio_chunks_sent = 0
        turn_counter = 0

        async def emit_state_snapshot() -> None:
            await websocket.send_json({"type": "conversation_state", **ctx.to_state_payload()})

        try:
            async with client.aio.live.connect(
                model=self.settings.gemini_live_model,
                config=config,
            ) as live_session:
                logger.info("Gemini Live upstream WebSocket connected conversation_id=%s", conversation_id)
                await websocket.send_json({"type": "state", "state": "listening"})
                await emit_state_snapshot()

                # Trigger explicit Turn-0 hospital greeting (or seamless resume greeting) before realtime loop
                opening_prompt = (
                    "The caller reconnected to this ongoing reception call. Briefly welcome them back and continue seamlessly from where you left off without re-asking already collected details."
                    if is_resumed
                    else "A patient just connected on the voice reception line. Greet them warmly as MediFlow from St. Jude Metropolitan Medical Centre, ask how you can help them today, and ask whether they are a new or returning patient."
                )
                await live_session.send_client_content(
                    turns=types.Content(
                        role="user",
                        parts=[types.Part.from_text(text=opening_prompt)],
                    ),
                    turn_complete=True,
                )

                async def browser_to_gemini() -> None:
                    nonlocal mic_chunks_received
                    try:
                        while not stop_event.is_set():
                            raw = await websocket.receive_text()
                            msg = json.loads(raw)
                            mtype = msg.get("type")
                            if mtype == "auth":
                                tok = str(msg.get("token") or "").strip()
                                if tok:
                                    from app.auth import resolve_bearer_token

                                    try:
                                        authed = resolve_bearer_token(tok, self.db)
                                        ctx.actor_id = authed.user_id
                                        ctx.actor_name = authed.full_name
                                    except Exception:
                                        await websocket.send_json({"type": "error", "code": "AUTH_INVALID", "message": "Invalid WebSocket session token."})
                                        await websocket.close(code=1008)
                                        stop_event.set()
                                        break
                                continue
                            if mtype == "audio":
                                b64_data = msg.get("data") or ""
                                if not b64_data:
                                    continue
                                pcm_bytes = base64.b64decode(b64_data)
                                if not pcm_bytes:
                                    continue
                                mic_chunks_received += 1
                                if mic_chunks_received == 1 or mic_chunks_received % 25 == 0:
                                    logger.info(
                                        "Mic audio -> Gemini conversation_id=%s chunk=%d bytes=%d",
                                        conversation_id,
                                        mic_chunks_received,
                                        len(pcm_bytes),
                                    )
                                await live_session.send_realtime_input(
                                    audio=types.Blob(data=pcm_bytes, mime_type="audio/pcm;rate=16000")
                                )
                            elif mtype == "text":
                                text_val = str(msg.get("text") or "").strip()
                                if text_val:
                                    meta = detect_language_and_intent(text_val, ctx.language)
                                    advance_state_from_transcript(ctx, text_val, meta["language"], meta["intent"])
                                    await asyncio.to_thread(
                                        conv_svc.add_message,
                                        conversation_id,
                                        ConversationMessageCreate(
                                            speaker="patient",
                                            message_content=text_val,
                                            metadata={"conversation_state": ctx.conversation_state, "channel": "text_in_voice"},
                                        ),
                                    )
                                    await emit_state_snapshot()
                                    safety = evaluate_emergency_rules(text_val, meta["language"])
                                    if safety.is_emergency:
                                        esc = await asyncio.to_thread(
                                            esc_svc.evaluate_and_maybe_escalate,
                                            text_val,
                                            ctx.verified_patient_id,
                                            conversation_id,
                                        )
                                        ctx.transition("human_handoff")
                                        await websocket.send_json(
                                            {
                                                "type": "escalation",
                                                "state": "escalated",
                                                "directive": safety.safe_directive,
                                                "escalation": esc.get("escalation"),
                                            }
                                        )
                                        await emit_state_snapshot()
                                    logger.info(
                                        "Text -> Gemini conversation_id=%s chars=%d intent=%s state=%s",
                                        conversation_id,
                                        len(text_val),
                                        meta["intent"],
                                        ctx.conversation_state,
                                    )
                                    await live_session.send_client_content(
                                        turns=types.Content(
                                            role="user",
                                            parts=[
                                                types.Part.from_text(
                                                    text=f"[Typed in unified session by caller; acknowledge and continue speaking naturally]: {text_val}"
                                                )
                                            ],
                                        ),
                                        turn_complete=True,
                                    )
                            elif mtype == "language":
                                next_lang = str(msg.get("language") or "").strip()
                                if next_lang:
                                    ctx.language = next_lang
                                    await asyncio.to_thread(
                                        conv_svc.update_session_progress,
                                        conversation_id,
                                        next_lang,
                                        ctx.detected_intent,
                                        None,
                                    )
                                    await emit_state_snapshot()
                                    if next_lang != "Auto-Detect":
                                        await live_session.send_client_content(
                                            turns=types.Content(
                                                role="user",
                                                parts=[
                                                    types.Part.from_text(
                                                        text=f"[System note: Caller selected {next_lang}. Please continue speaking in {next_lang}.]"
                                                    )
                                                ],
                                            ),
                                            turn_complete=True,
                                        )
                            elif mtype == "end":
                                logger.info("Client requested end of voice session conversation_id=%s", conversation_id)
                                stop_event.set()
                                break
                    except WebSocketDisconnect:
                        logger.info("Browser WebSocket disconnected conversation_id=%s", conversation_id)
                        stop_event.set()
                    except Exception as exc:
                        logger.warning("browser_to_gemini error conversation_id=%s: %s", conversation_id, exc)
                        stop_event.set()

                async def gemini_to_browser() -> None:
                    nonlocal gemini_audio_chunks_sent, turn_counter

                    input_turn_id: Optional[str] = None
                    input_buf = ""
                    input_emergency_sent = False
                    output_turn_id: Optional[str] = None
                    output_buf = ""
                    bg_db_tasks: List[asyncio.Task[Any]] = []

                    def schedule_db(coro: Any) -> None:
                        t = asyncio.create_task(coro)
                        bg_db_tasks.append(t)

                    async def persist_patient_turn(tid: str, text: str, meta: Dict[str, str], state_snap: str, info_snap: Dict[str, Any]) -> None:
                        try:
                            await asyncio.to_thread(
                                conv_svc.add_message,
                                conversation_id,
                                ConversationMessageCreate(
                                    speaker="patient",
                                    message_content=text,
                                    metadata={
                                        "conversation_state": state_snap,
                                        "collected_info": info_snap,
                                        "intent": meta["intent"],
                                        "language": meta["language"],
                                    },
                                ),
                            )
                            await asyncio.to_thread(
                                conv_svc.update_session_progress,
                                conversation_id,
                                meta["language"],
                                meta["intent"],
                                f"State: {state_snap} | Intent: {meta['intent']}",
                            )
                        except Exception as db_exc:
                            logger.warning("Background patient turn persist error (%s): %s", tid, db_exc)

                    async def persist_ai_turn(tid: str, text: str, state_snap: str, info_snap: Dict[str, Any]) -> None:
                        try:
                            await asyncio.to_thread(
                                conv_svc.add_message,
                                conversation_id,
                                ConversationMessageCreate(
                                    speaker="ai",
                                    message_content=text,
                                    metadata={
                                        "conversation_state": state_snap,
                                        "collected_info": info_snap,
                                    },
                                ),
                            )
                        except Exception as db_exc:
                            logger.warning("Background AI turn persist error (%s): %s", tid, db_exc)

                    async def flush_patient_turn() -> None:
                        nonlocal input_turn_id, input_buf, input_emergency_sent
                        text = input_buf.strip()
                        if not text:
                            input_turn_id = None
                            input_buf = ""
                            input_emergency_sent = False
                            return
                        tid = input_turn_id or f"p-{uuid.uuid4().hex[:8]}"
                        meta = detect_language_and_intent(text, ctx.language)
                        advance_state_from_transcript(ctx, text, meta["language"], meta["intent"])
                        logger.info(
                            "Input transcription committed conversation_id=%s turn_id=%s len=%d lang=%s intent=%s state=%s",
                            conversation_id,
                            tid,
                            len(text),
                            meta["language"],
                            meta["intent"],
                            ctx.conversation_state,
                        )
                        await websocket.send_json(
                            {
                                "type": "transcript",
                                "turn_id": tid,
                                "speaker": "patient",
                                "text": text,
                                "is_partial": False,
                                "language": meta["language"],
                                "intent": meta["intent"],
                            }
                        )
                        schedule_db(
                            persist_patient_turn(tid, text, meta, ctx.conversation_state, dict(ctx.collected_info))
                        )
                        if not input_emergency_sent:
                            safety = evaluate_emergency_rules(text, meta["language"])
                            if safety.is_emergency:
                                input_emergency_sent = True
                                esc = await asyncio.to_thread(
                                    esc_svc.evaluate_and_maybe_escalate,
                                    text,
                                    ctx.verified_patient_id,
                                    conversation_id,
                                )
                                ctx.transition("human_handoff")
                                await websocket.send_json(
                                    {
                                        "type": "escalation",
                                        "state": "escalated",
                                        "directive": safety.safe_directive,
                                        "escalation": esc.get("escalation"),
                                    }
                                )
                        await emit_state_snapshot()
                        input_turn_id = None
                        input_buf = ""
                        input_emergency_sent = False

                    async def flush_ai_turn() -> None:
                        nonlocal output_turn_id, output_buf
                        text = output_buf.strip()
                        if not text:
                            output_turn_id = None
                            output_buf = ""
                            return
                        tid = output_turn_id or f"ai-{uuid.uuid4().hex[:8]}"
                        logger.info(
                            "Output transcription committed conversation_id=%s turn_id=%s len=%d state=%s",
                            conversation_id,
                            tid,
                            len(text),
                            ctx.conversation_state,
                        )
                        await websocket.send_json(
                            {
                                "type": "transcript",
                                "turn_id": tid,
                                "speaker": "ai",
                                "text": text,
                                "is_partial": False,
                            }
                        )
                        schedule_db(
                            persist_ai_turn(tid, text, ctx.conversation_state, dict(ctx.collected_info))
                        )
                        output_turn_id = None
                        output_buf = ""

                    try:
                        # CRITICAL MULTI-TURN FIX: google-genai `receive()` returns after EACH
                        # server turn_complete/interrupted; iterate across turns until stop_event!
                        while not stop_event.is_set():
                            turn_counter += 1
                            received_in_turn = False
                            async for response in live_session.receive():
                                received_in_turn = True
                                if stop_event.is_set():
                                    break

                                # 1. Handle tool calls from Gemini Live API
                                if response.tool_call and response.tool_call.function_calls:
                                    await flush_patient_turn()
                                    await websocket.send_json({"type": "state", "state": "processing"})
                                    fn_responses: List[types.FunctionResponse] = []
                                    for fc in response.tool_call.function_calls:
                                        args = dict(fc.args or {})
                                        t0 = time.perf_counter()
                                        logger.info(
                                            "Gemini tool_call conversation_id=%s tool=%s state=%s",
                                            conversation_id,
                                            fc.name,
                                            ctx.conversation_state,
                                        )
                                        await websocket.send_json(
                                            {"type": "tool_call", "name": fc.name, "args": args}
                                        )
                                        result = await asyncio.to_thread(toolbox.execute_tool, fc.name, args)
                                        elapsed_ms = round((time.perf_counter() - t0) * 1000)
                                        logger.info(
                                            "Gemini tool_result conversation_id=%s tool=%s ok=%s elapsed_ms=%d new_state=%s",
                                            conversation_id,
                                            fc.name,
                                            "error" not in result,
                                            elapsed_ms,
                                            ctx.conversation_state,
                                        )
                                        await websocket.send_json(
                                            {
                                                "type": "tool_result",
                                                "name": fc.name,
                                                "result": result,
                                                "latency_ms": elapsed_ms,
                                                "patient_id": ctx.verified_patient_id,
                                                "patient_name": ctx.verified_patient_name,
                                                "mrn": ctx.verified_mrn,
                                            }
                                        )
                                        await emit_state_snapshot()
                                        if fc.name == "book_appointment" and result.get("status") == "booked":
                                            # Ensure patient journey transitions cleanly to appointment_booking/pre_visit awareness
                                            await asyncio.to_thread(
                                                conv_svc.update_session_progress,
                                                conversation_id,
                                                ctx.language,
                                                "appointment_booking",
                                                f"Booked {result.get('booking_id')} with {result.get('doctor_name')} on {result.get('appointment_date')} at {result.get('appointment_time')}",
                                            )
                                        fn_responses.append(
                                            types.FunctionResponse(
                                                id=fc.id,
                                                name=fc.name,
                                                response=result,
                                            )
                                        )
                                    await live_session.send_tool_response(function_responses=fn_responses)

                                sc = response.server_content
                                if not sc:
                                    continue

                                # 2. Handle barge-in interruption
                                if sc.interrupted:
                                    logger.info("Gemini interrupted (barge-in) conversation_id=%s", conversation_id)
                                    await flush_ai_turn()
                                    await websocket.send_json({"type": "state", "state": "interrupted"})

                                # 3. Streaming patient input transcription (accumulate per turn, immediate 112 guard)
                                if sc.input_transcription and sc.input_transcription.text:
                                    if input_turn_id is None:
                                        input_turn_id = f"p-{uuid.uuid4().hex[:8]}"
                                    input_buf = _merge_transcript_chunk(input_buf, sc.input_transcription.text)
                                    if input_buf.strip():
                                        meta = detect_language_and_intent(input_buf, ctx.language)
                                        advance_state_from_transcript(ctx, input_buf, meta["language"], meta["intent"])
                                        await websocket.send_json(
                                            {
                                                "type": "transcript",
                                                "turn_id": input_turn_id,
                                                "speaker": "patient",
                                                "text": input_buf.strip(),
                                                "is_partial": True,
                                                "language": meta["language"],
                                                "intent": meta["intent"],
                                            }
                                        )
                                        if not input_emergency_sent:
                                            safety = evaluate_emergency_rules(input_buf, meta["language"])
                                            if safety.is_emergency:
                                                input_emergency_sent = True
                                                esc = await asyncio.to_thread(
                                                    esc_svc.evaluate_and_maybe_escalate,
                                                    input_buf.strip(),
                                                    ctx.verified_patient_id,
                                                    conversation_id,
                                                )
                                                ctx.transition("human_handoff")
                                                await websocket.send_json(
                                                    {
                                                        "type": "escalation",
                                                        "state": "escalated",
                                                        "directive": safety.safe_directive,
                                                        "escalation": esc.get("escalation"),
                                                    }
                                                )
                                                await emit_state_snapshot()

                                # 4. Streaming AI output transcription
                                if sc.output_transcription and sc.output_transcription.text:
                                    await flush_patient_turn()
                                    if output_turn_id is None:
                                        output_turn_id = f"ai-{uuid.uuid4().hex[:8]}"
                                    output_buf = _merge_transcript_chunk(output_buf, sc.output_transcription.text)
                                    if output_buf.strip():
                                        await websocket.send_json(
                                            {
                                                "type": "transcript",
                                                "turn_id": output_turn_id,
                                                "speaker": "ai",
                                                "text": output_buf.strip(),
                                                "is_partial": True,
                                            }
                                        )

                                # 5. Streaming AI 24kHz PCM audio output
                                if sc.model_turn and sc.model_turn.parts:
                                    await flush_patient_turn()
                                    for part in sc.model_turn.parts:
                                        audio_bytes = None
                                        if getattr(part, "inline_data", None) and part.inline_data.data:
                                            audio_bytes = part.inline_data.data
                                        elif getattr(part, "audio", None) and part.audio.data:
                                            audio_bytes = part.audio.data
                                        if audio_bytes:
                                            gemini_audio_chunks_sent += 1
                                            if gemini_audio_chunks_sent == 1 or gemini_audio_chunks_sent % 20 == 0:
                                                logger.info(
                                                    "Gemini audio -> browser conversation_id=%s chunk=%d bytes=%d",
                                                    conversation_id,
                                                    gemini_audio_chunks_sent,
                                                    len(audio_bytes),
                                                )
                                            b64 = base64.b64encode(audio_bytes).decode("ascii")
                                            await websocket.send_json(
                                                {
                                                    "type": "audio",
                                                    "data": b64,
                                                    "sampleRate": 24000,
                                                    "state": "speaking",
                                                }
                                            )

                                # 6. Turn complete -> flush turn transcripts and return cleanly to listening
                                if sc.turn_complete:
                                    logger.info(
                                        "Gemini turn_complete conversation_id=%s turn=%d state=%s",
                                        conversation_id,
                                        turn_counter,
                                        ctx.conversation_state,
                                    )
                                    await flush_patient_turn()
                                    await flush_ai_turn()
                                    if ctx.conversation_state == "greeting":
                                        ctx.transition("patient_type_identification")
                                    await emit_state_snapshot()
                                    await websocket.send_json({"type": "state", "state": "listening"})

                            # Flush any trailing buffered text when a receive cycle ends
                            await flush_patient_turn()
                            await flush_ai_turn()

                            if not received_in_turn:
                                logger.info(
                                    "Gemini Live receive() stream closed cleanly conversation_id=%s after turns=%d",
                                    conversation_id,
                                    turn_counter,
                                )
                                break
                    except Exception as exc:
                        logger.warning("gemini_to_browser error conversation_id=%s: %s", conversation_id, exc)
                        try:
                            await websocket.send_json(
                                {"type": "error", "code": "GEMINI_STREAM_ERROR", "message": str(exc)}
                            )
                        except Exception:
                            pass
                        stop_event.set()
                    finally:
                        stop_event.set()
                        if bg_db_tasks:
                            await asyncio.gather(*bg_db_tasks, return_exceptions=True)

                tasks = [
                    asyncio.create_task(browser_to_gemini(), name="browser_to_gemini"),
                    asyncio.create_task(gemini_to_browser(), name="gemini_to_browser"),
                ]
                done, pending = await asyncio.wait(tasks, return_when=asyncio.FIRST_COMPLETED)
                stop_event.set()
                for p in pending:
                    p.cancel()
                await asyncio.gather(*pending, return_exceptions=True)
                for d in done:
                    exc = d.exception()
                    if exc:
                        raise exc
        except Exception as exc:
            logger.error("Gemini Live connection failed conversation_id=%s: %s", conversation_id, exc)
            try:
                await websocket.send_json(
                    {
                        "type": "error",
                        "code": "GEMINI_CONNECT_FAILED",
                        "message": f"Unable to connect to Gemini Live API: {exc}",
                    }
                )
            except Exception:
                pass
        finally:
            summary = (
                f"Live voice session ({ctx.language}, intent: {ctx.detected_intent}, state: {ctx.conversation_state}). "
                f"Completed actions: {', '.join(ctx.completed_actions) or 'Inquiry recorded'}."
            )
            final_status = "escalated" if ctx.conversation_state == "human_handoff" else "completed"
            try:
                await asyncio.to_thread(
                    conv_svc.end_conversation,
                    conversation_id,
                    ConversationEndRequest(summary=summary, status=final_status),
                    None,
                    "MediFlow Gemini Live",
                )
            except Exception:
                pass
            logger.info(
                "Gemini Live session ended conversation_id=%s status=%s mic_chunks=%d ai_audio_chunks=%d",
                conversation_id,
                final_status,
                mic_chunks_received,
                gemini_audio_chunks_sent,
            )
            try:
                await websocket.close()
            except Exception:
                pass
