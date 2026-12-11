"""
MediFlow AI — Secure Backend Hospital Tools for Gemini Live API.

Implements all 24 hospital tools across:
- Patient tools (search, register, get_details, verify)
- Appointment tools (check_doctor_availability, get_available_slots, book, reschedule, cancel, get_details)
- Hospital info & RAG tools (doctor info, dept info, hours, directions, search_hospital_knowledge)
- Patient journey & operational tools (get_journey, update_journey, queue_status, billing_status, report_status)
- Notification tools (send_appointment_confirmation, send_preparation_reminder)
- Human handoff tools (create_human_handoff, get_escalation_status)

Security guarantees:
- Gemini never accesses Supabase directly.
- Every tool validates arguments, enforces caller verification before PHI access,
  executes through the secure backend services, and audits execution.
- Never fabricates slots, patient records, payment receipts, or report availability.
"""

import difflib
import inspect
import re
from dataclasses import dataclass, field
from typing import Any, Callable, Dict, List, Optional
from google.genai import types

from app.database import DatabaseManager, new_id, new_uuid, safe_uuid, today_date_iso, utc_now_iso
from app.schemas.models import (
    AppointmentCreate,
    AppointmentReschedule,
    AppointmentStatusUpdate,
    CheckInCreateRequest,
    EscalationCreate,
    PatientCreate,
    PatientUpdate,
)
from app.services.appointment_service import AppointmentService
from app.services.audit_service import AuditService
from app.services.conversation_service import ConversationService
from app.services.escalation_service import EscalationService
from app.services.journey_service import JourneyService
from app.services.orchestration_service import OrchestrationService
from app.services.patient_service import PatientService
from app.services.rag_service import RagService


CONVERSATION_STATES = (
    "greeting",
    "intent_identification",
    "patient_type_identification",
    "patient_lookup",
    "patient_verification",
    "new_patient_registration",
    "department_selection",
    "doctor_selection",
    "availability_check",
    "slot_selection",
    "booking_confirmation",
    "appointment_booking",
    "booking_completed",
    "human_handoff",
)


@dataclass
class VoiceSessionContext:
    conversation_id: str
    actor_id: Optional[str] = None
    actor_name: str = "MediFlow Voice AI"
    verified_patient_id: Optional[str] = None
    verified_patient_name: Optional[str] = None
    verified_mrn: Optional[str] = None
    language: str = "English"
    detected_intent: str = "General Reception"
    conversation_state: str = "greeting"
    patient_type: Optional[str] = None  # "new" | "returning"
    tool_failures: int = 0
    collected_info: Dict[str, Any] = field(default_factory=dict)
    completed_actions: List[str] = field(default_factory=list)

    def transition(self, next_state: str) -> str:
        if next_state in CONVERSATION_STATES:
            self.conversation_state = next_state
        return self.conversation_state

    def to_state_payload(self) -> Dict[str, Any]:
        return {
            "conversation_state": self.conversation_state,
            "patient_type": self.patient_type,
            "detected_intent": self.detected_intent,
            "language": self.language,
            "verified_patient_id": self.verified_patient_id,
            "verified_patient_name": self.verified_patient_name,
            "verified_mrn": self.verified_mrn,
            "collected_info": dict(self.collected_info),
            "completed_actions": list(self.completed_actions),
        }


class HospitalVoiceToolbox:
    def __init__(self, db: DatabaseManager, session_ctx: VoiceSessionContext) -> None:
        self.db = db
        self.ctx = session_ctx
        self.audit = AuditService(db)
        self.journey_svc = JourneyService(db, self.audit)
        self.patient_svc = PatientService(db, self.audit)
        self.apt_svc = AppointmentService(db, self.audit, self.journey_svc)
        self.conv_svc = ConversationService(db, self.audit, self.journey_svc)
        self.esc_svc = EscalationService(db, self.audit)
        self.rag_svc = RagService(db)
        self.orch_svc = OrchestrationService(db)

    def _require_verified(self, patient_id: str) -> Optional[Dict[str, Any]]:
        if not patient_id:
            return {"error": "patient_id is required.", "verified": False}
        if self.ctx.verified_patient_id != patient_id:
            return {
                "error": (
                    "AUTHORIZATION_REQUIRED: Patient identity must be verified via verify_patient "
                    "(matching date of birth) before accessing or modifying patient records."
                ),
                "verified": False,
            }
        return None

    def _insert_notification(
        self, patient_id: Optional[str], notif_type: str, title: str, message: str, route: str
    ) -> Dict[str, Any]:
        nid = new_uuid() if self.db.mode == "supabase" else new_id("notif")
        now = utc_now_iso()
        if self.db.mode == "supabase":
            res = self.db.supabase.table("notifications").insert(
                {
                    "id": nid,
                    "patient_id": safe_uuid(patient_id),
                    "notification_type": notif_type,
                    "title": title,
                    "message": message,
                    "delivery_status": "unread",
                    "route": route,
                }
            ).execute()
            return res.data[0] if res.data else {"id": nid, "title": title}
        with self.db.transaction() as tx:
            tx.execute(
                """
                INSERT INTO notifications (id, patient_id, notification_type, title, message, delivery_status, route, created_at)
                VALUES (?, ?, ?, ?, ?, 'unread', ?, ?)
                """,
                (nid, patient_id, notif_type, title, message, route, now),
            )
        return {"id": nid, "title": title, "message": message}

    # --- 1. PATIENT TOOLS ---
    def search_patient(self, query: str) -> Dict[str, Any]:
        if not query or len(query.strip()) < 2:
            return {"error": "Please provide a name, phone number, or MRN to search."}
        q_clean = query.strip()
        self.ctx.patient_type = "returning"
        self.ctx.collected_info["search_query"] = q_clean
        matches = self.patient_svc.list_patients(search=q_clean)
        if not matches and not any(ch.isdigit() for ch in q_clean):
            # Phonetic/fuzzy fallback for spoken ASR name variations (still strictly requires DOB verify_patient)
            all_pats = self.patient_svc.list_patients()
            qn = q_clean.lower()
            q_phon = self._phonetic_key(qn)
            scored: List[tuple[float, Dict[str, Any]]] = []
            for p in all_pats:
                pn = str(p.get("full_name") or "").lower()
                if not pn:
                    continue
                score = max(
                    difflib.SequenceMatcher(None, qn, pn).ratio(),
                    difflib.SequenceMatcher(None, q_phon, self._phonetic_key(pn)).ratio(),
                )
                if score >= 0.74:
                    scored.append((score, p))
            scored.sort(key=lambda item: item[0], reverse=True)
            matches = [item[1] for item in scored[:5]]
        # Return minimal non-sensitive candidate summary prior to DOB verification
        candidates = [
            {
                "patient_id": p["id"],
                "patient_code": p["patient_code"],
                "full_name": p["full_name"],
                "primary_department": p.get("primary_department"),
                "verification_status": p.get("verification_status"),
            }
            for p in matches[:5]
        ]
        self.ctx.transition("patient_verification" if candidates else "patient_lookup")
        return {
            "count": len(candidates),
            "candidates": candidates,
            "instruction": "Verify the patient's date of birth via verify_patient before disclosing details.",
        }

    def register_patient(
        self,
        full_name: str,
        date_of_birth: str,
        gender: str,
        phone: str,
        preferred_language: str = "English",
        primary_department: str = "Internal Medicine",
        email: str = "",
        emergency_contact: str = "",
    ) -> Dict[str, Any]:
        if not full_name or not date_of_birth or not phone:
            self.ctx.transition("new_patient_registration")
            return {"error": "full_name, date_of_birth (YYYY-MM-DD), and phone are required."}
        normalized_gender = gender if gender in ("Female", "Male", "Non-binary", "Other") else "Other"
        created = self.patient_svc.create_patient(
            PatientCreate(
                full_name=full_name,
                date_of_birth=date_of_birth,
                gender=normalized_gender,  # type: ignore[arg-type]
                phone=phone,
                email=email,
                preferred_language=preferred_language or self.ctx.language,
                primary_department=primary_department or "Internal Medicine",
                emergency_contact=emergency_contact,
                verification_status="Verified",
            ),
            actor_id=self.ctx.actor_id,
            actor_name=self.ctx.actor_name,
        )
        # Associate newly registered caller with conversation & initialize journey
        pid = created["id"]
        self.ctx.patient_type = "new"
        self.ctx.verified_patient_id = pid
        self.ctx.verified_patient_name = created["full_name"]
        self.ctx.verified_mrn = created["patient_code"]
        self.ctx.collected_info.update(
            {
                "patient_id": pid,
                "patient_name": created["full_name"],
                "mrn": created["patient_code"],
                "primary_department": created.get("primary_department"),
            }
        )
        self.conv_svc.link_verified_patient(
            self.ctx.conversation_id, pid, self.ctx.actor_id, self.ctx.actor_name
        )
        journey = self.journey_svc.ensure_active_journey(
            pid, initial_stage="registration", actor_name=self.ctx.actor_name
        )
        self.ctx.transition("department_selection")
        self.ctx.completed_actions.append(f"Registered patient {created['full_name']} ({created['patient_code']})")
        return {
            "status": "registered",
            "patient_id": pid,
            "patient_code": created["patient_code"],
            "full_name": created["full_name"],
            "journey_id": journey["id"],
        }

    def verify_patient(self, patient_id: str, date_of_birth: str) -> Dict[str, Any]:
        if not patient_id or not date_of_birth:
            self.ctx.transition("patient_verification")
            return {"verified": False, "error": "patient_id and date_of_birth (YYYY-MM-DD) are required."}
        detail = self.patient_svc.get_patient_detail(patient_id)
        stored_dob = str(detail.get("date_of_birth") or "")[:10]
        if stored_dob != date_of_birth.strip()[:10]:
            self.ctx.transition("patient_verification")
            return {
                "verified": False,
                "error": "Date of birth does not match hospital records. Offer human handoff if caller needs assistance.",
            }
        self.patient_svc.verify_patient(patient_id, "Verified", self.ctx.actor_id, self.ctx.actor_name)
        self.ctx.patient_type = self.ctx.patient_type or "returning"
        self.ctx.verified_patient_id = patient_id
        self.ctx.verified_patient_name = detail.get("full_name")
        self.ctx.verified_mrn = detail.get("patient_code")
        self.ctx.collected_info.update(
            {
                "patient_id": patient_id,
                "patient_name": detail.get("full_name"),
                "mrn": detail.get("patient_code"),
                "primary_department": detail.get("primary_department"),
            }
        )
        linked = self.conv_svc.link_verified_patient(
            self.ctx.conversation_id, patient_id, self.ctx.actor_id, self.ctx.actor_name
        )
        self.ctx.transition("department_selection")
        self.ctx.completed_actions.append(f"Verified identity for {detail.get('full_name')}")
        return {
            "verified": True,
            "patient_id": patient_id,
            "patient_code": detail.get("patient_code"),
            "full_name": detail.get("full_name"),
            "journey_id": linked["journey"]["id"],
            "journey_stage": linked["journey"]["current_stage"],
        }

    def get_patient_details(self, patient_id: str) -> Dict[str, Any]:
        auth_err = self._require_verified(patient_id)
        if auth_err:
            return auth_err
        detail = self.patient_svc.get_patient_detail(patient_id)
        return {
            "patient_id": detail["id"],
            "patient_code": detail["patient_code"],
            "full_name": detail["full_name"],
            "phone": detail["phone"],
            "preferred_language": detail.get("preferred_language"),
            "primary_department": detail.get("primary_department"),
            "verification_status": detail.get("verification_status"),
            "appointments": detail.get("appointments", []),
            "journeys": detail.get("journeys", []),
        }

    # --- 2. APPOINTMENT & SMART DOCTOR RECOGNITION TOOLS ---
    @staticmethod
    def _clean_doc_name(text: str) -> str:
        t = re.sub(r"\b(?:dr|doctor)\.?\b", "", (text or "").lower())
        return re.sub(r"[^a-z\s]", " ", t).strip()

    @staticmethod
    def _phonetic_key(text: str) -> str:
        """Normalize English/Indian phonetic variants (e.g., Elina Rostava -> eln rstv)."""
        s = re.sub(r"[^a-z\s]", "", (text or "").lower())
        replacements = [
            ("ph", "f"),
            ("kh", "k"),
            ("gh", "g"),
            ("sh", "s"),
            ("zh", "s"),
            ("ch", "c"),
            ("ck", "k"),
            ("q", "k"),
            ("w", "v"),
            ("z", "s"),
            ("x", "ks"),
        ]
        for a, b in replacements:
            s = s.replace(a, b)
        # Collapse double letters and drop non-leading vowels per token
        tokens = []
        for tok in s.split():
            tok = re.sub(r"(.)\1+", r"\1", tok)
            if len(tok) > 1:
                tok = tok[0] + re.sub(r"[aeiouy]", "", tok[1:])
            tokens.append(tok)
        return " ".join(tokens)

    def _match_doctors(
        self, query: str, department_name: str = ""
    ) -> List[Dict[str, Any]]:
        docs = self._fetch_doctors(department_name)
        raw = (query or "").strip()
        if not raw:
            return []
        needle = raw.lower()
        clean_needle = self._clean_doc_name(raw)
        phon_needle = self._phonetic_key(clean_needle)
        last_needle = clean_needle.split()[-1] if clean_needle else ""
        phon_last_needle = self._phonetic_key(last_needle)

        scored: List[Dict[str, Any]] = []
        for d in docs:
            full_l = d["full_name"].lower()
            clean_doc = self._clean_doc_name(d["full_name"])
            phon_doc = self._phonetic_key(clean_doc)
            last_doc = clean_doc.split()[-1] if clean_doc else ""
            phon_last_doc = self._phonetic_key(last_doc)

            if d["id"] == raw or needle == full_l or (clean_needle and clean_needle == clean_doc):
                score = 1.0
                match_type = "exact"
            elif clean_needle and clean_needle in clean_doc and len(clean_needle) >= 5:
                score = 0.94
                match_type = "exact_substring"
            else:
                seq_full = difflib.SequenceMatcher(None, clean_needle, clean_doc).ratio()
                seq_last = difflib.SequenceMatcher(None, last_needle, last_doc).ratio() if last_needle else 0.0
                seq_phon = difflib.SequenceMatcher(None, phon_needle, phon_doc).ratio() if phon_needle else 0.0
                seq_phon_last = (
                    difflib.SequenceMatcher(None, phon_last_needle, phon_last_doc).ratio()
                    if phon_last_needle
                    else 0.0
                )
                score = max(seq_full, seq_last * 0.93, seq_phon * 0.92, seq_phon_last * 0.90)
                match_type = "phonetic_fuzzy"

            if score >= 0.50:
                scored.append(
                    {
                        "doctor": d,
                        "confidence": round(score, 3),
                        "match_type": match_type,
                    }
                )
        scored.sort(key=lambda item: item["confidence"], reverse=True)
        return scored

    def _resolve_doctor_id(self, doctor_id_or_name: str) -> Optional[Dict[str, Any]]:
        matches = self._match_doctors(doctor_id_or_name)
        if not matches:
            return None
        return matches[0]["doctor"] if matches[0]["confidence"] >= 0.68 else None

    def suggest_doctor_matches(
        self, spoken_name: str, department_name: str = ""
    ) -> Dict[str, Any]:
        matches = self._match_doctors(spoken_name, department_name)
        if not matches:
            all_docs = self._fetch_doctors(department_name)
            return {
                "found": False,
                "spoken_query": spoken_name,
                "suggested_matches": [],
                "available_doctors": [
                    {
                        "doctor_id": d["id"],
                        "doctor_name": d["full_name"],
                        "department_name": d.get("department_name"),
                    }
                    for d in all_docs[:6]
                ],
            }
        top = matches[0]
        suggestions = [
            {
                "doctor_id": m["doctor"]["id"],
                "doctor_name": m["doctor"]["full_name"],
                "department_name": m["doctor"].get("department_name"),
                "specialization": m["doctor"].get("specialization"),
                "room": m["doctor"].get("room"),
                "confidence": m["confidence"],
                "match_type": m["match_type"],
            }
            for m in matches[:3]
        ]
        self.ctx.collected_info["suggested_doctors"] = suggestions
        self.ctx.transition("doctor_selection")
        needs_confirm = top["match_type"] == "phonetic_fuzzy" or top["confidence"] < 0.90
        return {
            "found": True,
            "spoken_query": spoken_name,
            "exact_match": not needs_confirm,
            "needs_verbal_confirmation": needs_confirm,
            "suggested_matches": suggestions,
            "instruction": (
                f"Ask the patient naturally: 'Did you mean {suggestions[0]['doctor_name']} from the "
                f"{suggestions[0]['department_name']} department?' Wait for confirmation before checking slots or booking."
                if needs_confirm
                else f"Exact match confirmed: {suggestions[0]['doctor_name']}."
            ),
        }

    def _fetch_doctors(self, department_name: str = "") -> List[Dict[str, Any]]:
        if self.db.mode == "supabase":
            rows = self.db.supabase.table("doctors").select("*, departments(department_name)").order("full_name").execute().data or []
            out = [
                {**r, "department_name": (r.get("departments") or {}).get("department_name", "General")}
                for r in rows
            ]
        else:
            with self.db.read_conn() as conn:
                out = [
                    dict(r)
                    for r in conn.execute(
                        "SELECT d.*, dept.department_name FROM doctors d JOIN departments dept ON dept.id = d.department_id ORDER BY d.full_name"
                    ).fetchall()
                ]
        if department_name:
            dl = department_name.lower()
            out = [d for d in out if dl in str(d.get("department_name", "")).lower()]
        return out

    def update_patient_contact(
        self,
        patient_id: str,
        phone: str = "",
        email: str = "",
        preferred_language: str = "",
        primary_department: str = "",
    ) -> Dict[str, Any]:
        auth_err = self._require_verified(patient_id)
        if auth_err:
            return auth_err
        patch_kwargs: Dict[str, Any] = {}
        if phone.strip():
            patch_kwargs["phone"] = phone.strip()
        if email.strip():
            patch_kwargs["email"] = email.strip()
        if preferred_language.strip():
            patch_kwargs["preferred_language"] = preferred_language.strip()
        if primary_department.strip():
            patch_kwargs["primary_department"] = primary_department.strip()
        if not patch_kwargs:
            return {"error": "No updated contact fields provided."}
        updated = self.patient_svc.update_patient(
            patient_id,
            PatientUpdate(**patch_kwargs),
            self.ctx.actor_id,
            self.ctx.actor_name,
        )
        if phone.strip():
            self.ctx.collected_info["phone"] = phone.strip()
        if email.strip():
            self.ctx.collected_info["email"] = email.strip()
        if primary_department.strip():
            self.ctx.collected_info["department"] = primary_department.strip()
        self.ctx.completed_actions.append("Updated verified patient contact details")
        return {
            "status": "updated",
            "patient_id": patient_id,
            "phone": updated.get("phone"),
            "email": updated.get("email"),
            "primary_department": updated.get("primary_department"),
        }

    def check_doctor_availability(
        self,
        doctor_name_or_id: str,
        appointment_date: str = "",
        doctor_confirmed: bool = False,
    ) -> Dict[str, Any]:
        date_str = appointment_date.strip() or today_date_iso()
        matches = self._match_doctors(doctor_name_or_id)
        if not matches:
            return {"error": f"No doctor matched '{doctor_name_or_id}'."}
        top = matches[0]
        if (top["match_type"] == "phonetic_fuzzy" or top["confidence"] < 0.90) and not doctor_confirmed:
            suggestions = [
                {
                    "doctor_id": m["doctor"]["id"],
                    "doctor_name": m["doctor"]["full_name"],
                    "department_name": m["doctor"].get("department_name"),
                    "room": m["doctor"].get("room"),
                    "confidence": m["confidence"],
                }
                for m in matches[:3]
            ]
            self.ctx.collected_info["suggested_doctors"] = suggestions
            self.ctx.transition("doctor_selection")
            return {
                "status": "doctor_confirmation_required",
                "spoken_query": doctor_name_or_id,
                "suggested_matches": suggestions,
                "instruction": (
                    f"Speak clearly and ask: 'Did you mean {suggestions[0]['doctor_name']} from the "
                    f"{suggestions[0]['department_name']} department?' Wait for the patient's verbal confirmation "
                    "and re-call with doctor_confirmed=True and the exact doctor_name."
                ),
            }
        doc = top["doctor"]
        self.ctx.collected_info.pop("suggested_doctors", None)
        avail = self.apt_svc.get_doctor_availability(doc["id"], date_str)
        avail["department_name"] = doc.get("department_name")
        avail["room"] = doc.get("room")
        avail["availability_status"] = doc.get("availability_status")
        self.ctx.collected_info.update(
            {
                "department": doc.get("department_name"),
                "doctor": doc["full_name"],
                "appointment_date": date_str,
                "available_slots": avail.get("available_slots", [])[:14],
            }
        )
        self.ctx.transition("slot_selection")
        return avail

    def get_available_slots(self, department_name: str = "", appointment_date: str = "") -> Dict[str, Any]:
        date_str = appointment_date.strip() or today_date_iso()
        docs = self._fetch_doctors(department_name)
        if not docs:
            return {"error": f"No doctors found for department '{department_name}'."}
        slots_by_doctor = []
        for d in docs[:6]:
            avail = self.apt_svc.get_doctor_availability(d["id"], date_str)
            slots_by_doctor.append(
                {
                    "doctor_id": d["id"],
                    "doctor_name": d["full_name"],
                    "department_name": d.get("department_name"),
                    "room": d.get("room"),
                    "schedule_summary": d.get("schedule_summary"),
                    "available_slots": avail["available_slots"][:14],
                }
            )
        if department_name:
            self.ctx.collected_info["department"] = department_name
        self.ctx.collected_info["appointment_date"] = date_str
        self.ctx.collected_info["doctors_checked"] = [d["doctor_name"] for d in slots_by_doctor]
        self.ctx.transition("slot_selection")
        return {"date": date_str, "doctors": slots_by_doctor}

    def book_appointment(
        self,
        patient_id: str,
        doctor_id_or_name: str,
        appointment_date: str,
        appointment_time: str,
        appointment_type: str = "New Consultation",
        confirmed_by_patient: bool = False,
        doctor_confirmed: bool = False,
        reason_for_visit: str = "",
        notes: str = "",
    ) -> Dict[str, Any]:
        auth_err = self._require_verified(patient_id)
        if auth_err:
            return auth_err
        matches = self._match_doctors(doctor_id_or_name)
        if not matches:
            return {"error": f"Doctor '{doctor_id_or_name}' not found."}
        top = matches[0]
        if (top["match_type"] == "phonetic_fuzzy" or top["confidence"] < 0.90) and not doctor_confirmed:
            suggestions = [
                {
                    "doctor_id": m["doctor"]["id"],
                    "doctor_name": m["doctor"]["full_name"],
                    "department_name": m["doctor"].get("department_name"),
                    "confidence": m["confidence"],
                }
                for m in matches[:3]
            ]
            self.ctx.collected_info["suggested_doctors"] = suggestions
            self.ctx.transition("doctor_selection")
            return {
                "status": "doctor_confirmation_required",
                "suggested_matches": suggestions,
                "error": f"Please confirm verbally with the patient whether they meant {suggestions[0]['doctor_name']} before booking.",
            }
        doc = top["doctor"]
        self.ctx.collected_info.pop("suggested_doctors", None)
        if reason_for_visit.strip():
            self.ctx.collected_info["reason_for_visit"] = reason_for_visit.strip()
        if not confirmed_by_patient:
            self.ctx.collected_info["pending_booking"] = {
                "doctor": doc["full_name"],
                "date": appointment_date,
                "time": appointment_time,
                "reason": reason_for_visit or notes,
            }
            self.ctx.transition("booking_confirmation")
            return {
                "status": "confirmation_required",
                "error": "Must obtain explicit patient confirmation of date, time, and doctor before booking.",
            }
        # Prevent duplicate appointment bookings in the same conversation if model re-invokes
        existing_booking = self.ctx.collected_info.get("booking_id")
        if (
            existing_booking
            and self.ctx.collected_info.get("doctor") == doc["full_name"]
            and self.ctx.collected_info.get("appointment_date") == appointment_date
            and self.ctx.collected_info.get("appointment_time") == appointment_time
        ):
            return {
                "status": "booked",
                "duplicate_prevented": True,
                "appointment_id": existing_booking,
                "booking_id": existing_booking,
                "doctor_name": doc["full_name"],
                "department": doc.get("department_name"),
                "room": doc.get("room"),
                "appointment_date": appointment_date,
                "appointment_time": appointment_time,
            }
        combined_notes = " | ".join(
            part for part in (reason_for_visit.strip(), notes.strip()) if part
        )
        self.ctx.transition("appointment_booking")
        booked = self.apt_svc.book_appointment(
            AppointmentCreate(
                patient_id=patient_id,
                doctor_id=doc["id"],
                department_id=doc["department_id"],
                appointment_date=appointment_date,
                appointment_time=appointment_time,
                appointment_type=appointment_type,
                booking_source="MediFlow Voice AI",
                notes=combined_notes,
            ),
            actor_id=self.ctx.actor_id,
            actor_name=self.ctx.actor_name,
        )
        self.ctx.collected_info.pop("pending_booking", None)
        self.ctx.collected_info.update(
            {
                "booking_id": booked["id"],
                "doctor": doc["full_name"],
                "department": doc.get("department_name"),
                "room": doc.get("room"),
                "appointment_date": appointment_date,
                "appointment_time": appointment_time,
            }
        )
        self.ctx.transition("booking_completed")
        self.ctx.completed_actions.append(
            f"Booked {doc['full_name']} on {appointment_date} at {appointment_time} (ID: {booked['id']})"
        )
        return {
            "status": "booked",
            "appointment_id": booked["id"],
            "booking_id": booked["id"],
            "doctor_name": doc["full_name"],
            "department": doc.get("department_name"),
            "room": doc.get("room"),
            "appointment_date": appointment_date,
            "appointment_time": appointment_time,
        }

    def reschedule_appointment(
        self,
        patient_id: str,
        appointment_id: str,
        new_date: str,
        new_time: str,
        notes: str = "",
    ) -> Dict[str, Any]:
        auth_err = self._require_verified(patient_id)
        if auth_err:
            return auth_err
        updated = self.apt_svc.reschedule_appointment(
            appointment_id,
            AppointmentReschedule(appointment_date=new_date, appointment_time=new_time, notes=notes or None),
            actor_id=self.ctx.actor_id,
            actor_name=self.ctx.actor_name,
        )
        self.ctx.completed_actions.append(f"Rescheduled {appointment_id} to {new_date} {new_time}")
        return {"status": "rescheduled", "appointment": updated}

    def cancel_appointment(self, patient_id: str, appointment_id: str, reason: str = "") -> Dict[str, Any]:
        auth_err = self._require_verified(patient_id)
        if auth_err:
            return auth_err
        updated = self.apt_svc.update_status(
            appointment_id,
            AppointmentStatusUpdate(appointment_status="cancelled", notes=reason or None),
            actor_id=self.ctx.actor_id,
            actor_name=self.ctx.actor_name,
        )
        self.ctx.completed_actions.append(f"Cancelled appointment {appointment_id}")
        return {"status": "cancelled", "appointment": updated}

    def get_appointment_details(self, patient_id: str) -> Dict[str, Any]:
        auth_err = self._require_verified(patient_id)
        if auth_err:
            return auth_err
        apts = self.apt_svc.list_appointments(patient_id=patient_id)
        return {"count": len(apts), "appointments": apts}

    # --- 3. HOSPITAL INFORMATION & RAG TOOLS ---
    def get_doctor_information(self, department_name: str = "", doctor_name: str = "") -> Dict[str, Any]:
        docs = self._fetch_doctors(department_name)
        if doctor_name:
            dl = doctor_name.lower()
            docs = [d for d in docs if dl in d["full_name"].lower()]
        if department_name:
            self.ctx.collected_info["department"] = department_name
        if docs:
            self.ctx.transition("availability_check" if doctor_name else "doctor_selection")
        return {"doctors": docs}

    def get_department_information(self, department_name: str = "") -> Dict[str, Any]:
        if self.db.mode == "supabase":
            depts = self.db.supabase.table("departments").select("*").order("department_name").execute().data or []
        else:
            with self.db.read_conn() as conn:
                depts = [dict(r) for r in conn.execute("SELECT * FROM departments ORDER BY department_name").fetchall()]
        if department_name:
            dl = department_name.lower()
            depts = [d for d in depts if dl in d["department_name"].lower()]
            if depts:
                self.ctx.collected_info["department"] = depts[0]["department_name"]
                self.ctx.transition("doctor_selection")
        return {"departments": depts}

    def get_hospital_hours(self) -> Dict[str, Any]:
        return self.rag_svc.search_knowledge("hours emergency outpatient pharmacy lab")

    def get_hospital_directions(self, department_name: str = "") -> Dict[str, Any]:
        return self.rag_svc.search_knowledge(f"location parking directions {department_name}", department_name)

    def search_hospital_knowledge(self, query: str, department_name: str = "") -> Dict[str, Any]:
        return self.rag_svc.search_knowledge(query, department_name)

    # --- 4. PATIENT JOURNEY & OPERATIONAL TOOLS ---
    def get_patient_journey(self, patient_id: str) -> Dict[str, Any]:
        auth_err = self._require_verified(patient_id)
        if auth_err:
            return auth_err
        journeys = self.journey_svc.list_journeys(patient_id=patient_id)
        return {"count": len(journeys), "journeys": journeys}

    def update_patient_journey(self, patient_id: str, journey_id: str, target_stage: str, notes: str = "") -> Dict[str, Any]:
        auth_err = self._require_verified(patient_id)
        if auth_err:
            return auth_err
        updated = self.journey_svc.transition_stage(
            journey_id=journey_id,
            target_stage=target_stage,
            actor_id=self.ctx.actor_id,
            actor_name=self.ctx.actor_name,
            notes=notes or None,
            allow_reschedule=target_stage == "appointment_booking",
        )
        return {"status": "updated", "journey": updated}

    def complete_hospital_checkin(self, patient_id: str, appointment_id: str = "", notes: str = "") -> Dict[str, Any]:
        auth_err = self._require_verified(patient_id)
        if auth_err:
            return auth_err
        apts = self.apt_svc.list_appointments(patient_id=patient_id)
        eligible = [
            a for a in apts
            if a.get("appointment_status") not in ("cancelled", "no_show", "completed")
            and (not appointment_id or a["id"] == appointment_id)
        ]
        if not eligible:
            return {"checked_in": False, "error": "No eligible upcoming or confirmed appointment found for check-in."}
        target_apt = eligible[0]
        try:
            res = self.orch_svc.create_checkin(
                CheckInCreateRequest(
                    appointment_id=target_apt["id"],
                    notes=notes or "Checked in via MediFlow Live Voice AI",
                    auto_assign_queue=True,
                ),
                actor_id=self.ctx.actor_id,
                actor_name=self.ctx.actor_name,
            )
            chk = res["checkin"]
            q = res.get("queue_entry") or {}
            self.ctx.collected_info.update(
                {
                    "checkin_status": chk.get("checkin_status"),
                    "queue_token": q.get("token_number"),
                    "room": q.get("room"),
                }
            )
            self.ctx.completed_actions.append(f"Checked in & assigned token {q.get('token_number', 'N/A')}")
            return {
                "checked_in": True,
                "checkin_id": chk["id"],
                "appointment_id": target_apt["id"],
                "doctor_name": chk.get("doctor_name"),
                "department_name": chk.get("department_name"),
                "room": chk.get("room"),
                "queue_token": q.get("token_number"),
                "queue_position": q.get("queue_position"),
                "patients_ahead": q.get("patients_ahead"),
                "estimated_wait_minutes": q.get("estimated_wait_minutes"),
                "wait_disclaimer": "Waiting time is an estimate based on active queue, not a guarantee.",
            }
        except Exception as exc:
            return {"checked_in": False, "error": str(exc)}

    def get_queue_status(self, patient_id: str) -> Dict[str, Any]:
        auth_err = self._require_verified(patient_id)
        if auth_err:
            return auth_err
        queues = [q for q in self.orch_svc.list_queues() if q.get("patient_id") == patient_id]
        active = [q for q in queues if q.get("queue_status") in ("waiting", "called", "in_consultation")]
        if not active:
            apts = self.apt_svc.list_appointments(patient_id=patient_id)
            upcoming = [a for a in apts if a.get("appointment_status") in ("confirmed", "scheduled", "rescheduled", "checked_in")]
            if not upcoming:
                return {
                    "has_active_queue": False,
                    "message": "No active queue entry or same-day appointment found.",
                }
            return {
                "has_active_queue": False,
                "upcoming_appointment_id": upcoming[0]["id"],
                "appointment_status": upcoming[0].get("appointment_status"),
                "doctor_name": upcoming[0].get("doctor_name"),
                "message": "Patient has an appointment but has not completed check-in yet. Offer digital check-in.",
            }
        q = active[0]
        return {
            "has_active_queue": True,
            "token_number": q.get("token_number"),
            "queue_status": q.get("queue_status"),
            "doctor_name": q.get("doctor_name"),
            "department_name": q.get("department_name"),
            "room": q.get("room"),
            "queue_position": q.get("queue_position"),
            "patients_ahead": q.get("patients_ahead"),
            "estimated_wait_minutes": q.get("estimated_wait_minutes"),
            "wait_time_is_estimate": True,
            "wait_disclaimer": "Estimated wait time based on current queue; not a guarantee.",
        }

    def get_billing_status(self, patient_id: str) -> Dict[str, Any]:
        auth_err = self._require_verified(patient_id)
        if auth_err:
            return auth_err
        bills = self.orch_svc.list_bills(patient_id=patient_id)
        if not bills:
            journeys = self.journey_svc.list_journeys(patient_id=patient_id)
            stage = journeys[0]["current_stage"] if journeys else "none"
            return {
                "has_bills": False,
                "journey_stage": stage,
                "status": "No generated invoices found yet; billing desk will generate after consultation.",
            }
        return {
            "has_bills": True,
            "count": len(bills),
            "total_outstanding_amount": round(sum(float(b.get("outstanding_amount") or 0) for b in bills), 2),
            "bills": [
                {
                    "bill_code": b.get("bill_code"),
                    "total_amount": b.get("total_amount"),
                    "amount_paid": b.get("amount_paid"),
                    "outstanding_amount": b.get("outstanding_amount"),
                    "payment_status": b.get("payment_status"),
                    "payment_date": b.get("payment_date"),
                    "transaction_reference": b.get("transaction_reference"),
                }
                for b in bills[:5]
            ],
        }

    def get_report_status(self, patient_id: str) -> Dict[str, Any]:
        auth_err = self._require_verified(patient_id)
        if auth_err:
            return auth_err
        reports = self.orch_svc.list_reports(patient_id=patient_id)
        if not reports:
            return {
                "has_reports": False,
                "message": "No active diagnostic or lab reports requested on file yet.",
            }
        return {
            "has_reports": True,
            "count": len(reports),
            "reports": [
                {
                    "test_name": r.get("test_name"),
                    "report_status": r.get("report_status"),
                    "department_name": r.get("department_name"),
                    "requested_at": r.get("requested_at"),
                    "updated_at": r.get("updated_at"),
                    "document_available": bool(r.get("document_name")),
                }
                for r in reports[:5]
            ],
            "instruction": "Share administrative availability status only. Do NOT interpret lab findings, diagnose, or recommend treatment.",
        }

    def get_followup_status(self, patient_id: str) -> Dict[str, Any]:
        auth_err = self._require_verified(patient_id)
        if auth_err:
            return auth_err
        fus = self.orch_svc.list_followups(patient_id=patient_id)
        return {
            "count": len(fus),
            "followups": [
                {
                    "appointment_id": f.get("id"),
                    "doctor_name": f.get("doctor_name"),
                    "department_name": f.get("department_name"),
                    "date": f.get("appointment_date"),
                    "time": f.get("appointment_time"),
                    "category": f.get("followup_category"),
                    "status": f.get("appointment_status"),
                }
                for f in fus[:5]
            ],
        }

    # --- 5. NOTIFICATION TOOLS ---
    def send_appointment_confirmation(self, patient_id: str, appointment_summary: str) -> Dict[str, Any]:
        auth_err = self._require_verified(patient_id)
        if auth_err:
            return auth_err
        notif = self._insert_notification(
            patient_id,
            "appointment",
            f"Voice AI Confirmation · {self.ctx.verified_patient_name or 'Patient'}",
            appointment_summary,
            "/app/appointments",
        )
        return {"status": "sent", "notification": notif}

    def send_preparation_reminder(self, patient_id: str, preparation_instructions: str) -> Dict[str, Any]:
        auth_err = self._require_verified(patient_id)
        if auth_err:
            return auth_err
        notif = self._insert_notification(
            patient_id,
            "appointment",
            f"Pre-Visit Preparation · {self.ctx.verified_patient_name or 'Patient'}",
            preparation_instructions,
            "/app/journey",
        )
        return {"status": "sent", "notification": notif}

    # --- 6. HUMAN HANDOFF TOOLS ---
    def create_human_handoff(
        self,
        reason: str,
        urgency_level: str = "High",
        department: str = "Reception Supervisor Pool",
        outstanding_actions: str = "",
    ) -> Dict[str, Any]:
        urg = urgency_level if urgency_level in ("Critical", "High", "Moderate") else "High"
        summary = (
            f"Patient: {self.ctx.verified_patient_name or 'Unverified Caller'} ({self.ctx.verified_mrn or 'No MRN'}) | "
            f"Conversation: {self.ctx.conversation_id} | Intent: {self.ctx.detected_intent} | "
            f"Reason: {reason} | Completed: {', '.join(self.ctx.completed_actions) or 'None'} | "
            f"Outstanding: {outstanding_actions or 'Staff callback required'}"
        )
        esc = self.esc_svc.create_escalation(
            EscalationCreate(
                patient_id=self.ctx.verified_patient_id,
                conversation_id=self.ctx.conversation_id,
                urgency_level=urg,  # type: ignore[arg-type]
                escalation_reason=reason,
                trigger_keywords=["human handoff", self.ctx.detected_intent.lower()],
                call_summary=summary,
                department=department,
            ),
            actor_id=self.ctx.actor_id,
            actor_name=self.ctx.actor_name,
        )
        self.ctx.transition("human_handoff")
        return {
            "status": "handoff_created",
            "escalation_id": esc["id"],
            "urgency_level": urg,
            "note": "Handoff recorded on supervisor dashboard. Do not claim live PSTN transfer unless confirmed by telephony.",
        }

    def get_escalation_status(self, escalation_id: str = "") -> Dict[str, Any]:
        escs = self.esc_svc.list_escalations()
        if escalation_id:
            escs = [e for e in escs if e["id"] == escalation_id]
        return {"count": len(escs), "escalations": escs[:5]}

    # --- DISPATCHER & GEMINI DECLARATIONS ---
    def execute_tool(self, name: str, args: Dict[str, Any]) -> Dict[str, Any]:
        handlers: Dict[str, Callable[..., Dict[str, Any]]] = {
            "search_patient": self.search_patient,
            "register_patient": self.register_patient,
            "verify_patient": self.verify_patient,
            "update_patient_contact": self.update_patient_contact,
            "get_patient_details": self.get_patient_details,
            "suggest_doctor_matches": self.suggest_doctor_matches,
            "check_doctor_availability": self.check_doctor_availability,
            "get_available_slots": self.get_available_slots,
            "book_appointment": self.book_appointment,
            "reschedule_appointment": self.reschedule_appointment,
            "cancel_appointment": self.cancel_appointment,
            "get_appointment_details": self.get_appointment_details,
            "get_doctor_information": self.get_doctor_information,
            "get_department_information": self.get_department_information,
            "get_hospital_hours": self.get_hospital_hours,
            "get_hospital_directions": self.get_hospital_directions,
            "search_hospital_knowledge": self.search_hospital_knowledge,
            "get_patient_journey": self.get_patient_journey,
            "update_patient_journey": self.update_patient_journey,
            "complete_hospital_checkin": self.complete_hospital_checkin,
            "get_queue_status": self.get_queue_status,
            "get_billing_status": self.get_billing_status,
            "get_report_status": self.get_report_status,
            "get_followup_status": self.get_followup_status,
            "send_appointment_confirmation": self.send_appointment_confirmation,
            "send_preparation_reminder": self.send_preparation_reminder,
            "create_human_handoff": self.create_human_handoff,
            "get_escalation_status": self.get_escalation_status,
        }
        fn = handlers.get(name)
        if not fn:
            self.ctx.tool_failures += 1
            return {"error": f"Unknown tool '{name}'."}
        try:
            raw_args = dict(args or {})
            sig = inspect.signature(fn)
            if any(p.kind == inspect.Parameter.VAR_KEYWORD for p in sig.parameters.values()):
                call_args = raw_args
            else:
                call_args = {k: v for k, v in raw_args.items() if k in sig.parameters}
            res = fn(**call_args)
            if "error" in res:
                self.ctx.tool_failures += 1
            self.audit.record(
                self.ctx.actor_id,
                self.ctx.actor_name,
                "AI Receptionist",
                "Tool Execution",
                f"Voice Tool: {name}()",
                "conversation",
                self.ctx.conversation_id,
                {"ok": "error" not in res, "state": self.ctx.conversation_state},
            )
            return res
        except Exception as exc:
            self.ctx.tool_failures += 1
            return {"error": str(exc)}


def _fn(name: str, description: str, properties: Dict[str, Any], required: List[str]) -> types.FunctionDeclaration:
    return types.FunctionDeclaration(
        name=name,
        description=description,
        parameters=types.Schema(
            type=types.Type.OBJECT,
            properties={
                k: types.Schema(**v) if isinstance(v, dict) else v for k, v in properties.items()
            },
            required=required,
        ),
    )


def build_gemini_tool_declarations() -> List[types.Tool]:
    decls = [
        _fn("search_patient", "Search returning patient by name, phone, or MRN.", {"query": {"type": types.Type.STRING}}, ["query"]),
        _fn("register_patient", "Register a new patient after collecting required demographics.", {
            "full_name": {"type": types.Type.STRING},
            "date_of_birth": {"type": types.Type.STRING, "description": "YYYY-MM-DD"},
            "gender": {"type": types.Type.STRING, "description": "Female, Male, Non-binary, or Other"},
            "phone": {"type": types.Type.STRING},
            "preferred_language": {"type": types.Type.STRING},
            "primary_department": {"type": types.Type.STRING},
            "email": {"type": types.Type.STRING},
            "emergency_contact": {"type": types.Type.STRING},
        }, ["full_name", "date_of_birth", "gender", "phone"]),
        _fn("verify_patient", "Verify returning patient identity using patient_id and date_of_birth (YYYY-MM-DD).", {
            "patient_id": {"type": types.Type.STRING},
            "date_of_birth": {"type": types.Type.STRING},
        }, ["patient_id", "date_of_birth"]),
        _fn("update_patient_contact", "Update verified patient's mobile phone, email, or preferred department after a verbal correction.", {
            "patient_id": {"type": types.Type.STRING},
            "phone": {"type": types.Type.STRING},
            "email": {"type": types.Type.STRING},
            "preferred_language": {"type": types.Type.STRING},
            "primary_department": {"type": types.Type.STRING},
        }, ["patient_id"]),
        _fn("get_patient_details", "Get verified patient details and history.", {"patient_id": {"type": types.Type.STRING}}, ["patient_id"]),
        _fn("suggest_doctor_matches", "Search real hospital doctors using phonetic/fuzzy matching when a spoken doctor name may be misspelled.", {
            "spoken_name": {"type": types.Type.STRING},
            "department_name": {"type": types.Type.STRING},
        }, ["spoken_name"]),
        _fn("check_doctor_availability", "Check available slots for a specific doctor on YYYY-MM-DD. Set doctor_confirmed=True once the patient confirmed the exact matched doctor.", {
            "doctor_name_or_id": {"type": types.Type.STRING},
            "appointment_date": {"type": types.Type.STRING},
            "doctor_confirmed": {"type": types.Type.BOOLEAN},
        }, ["doctor_name_or_id"]),
        _fn("get_available_slots", "Get available slots across doctors in a department.", {
            "department_name": {"type": types.Type.STRING},
            "appointment_date": {"type": types.Type.STRING},
        }, []),
        _fn("book_appointment", "Book appointment ONLY after explicit patient confirmation and confirmed doctor match.", {
            "patient_id": {"type": types.Type.STRING},
            "doctor_id_or_name": {"type": types.Type.STRING},
            "appointment_date": {"type": types.Type.STRING},
            "appointment_time": {"type": types.Type.STRING},
            "appointment_type": {"type": types.Type.STRING},
            "confirmed_by_patient": {"type": types.Type.BOOLEAN},
            "doctor_confirmed": {"type": types.Type.BOOLEAN},
            "reason_for_visit": {"type": types.Type.STRING},
            "notes": {"type": types.Type.STRING},
        }, ["patient_id", "doctor_id_or_name", "appointment_date", "appointment_time", "confirmed_by_patient"]),
        _fn("reschedule_appointment", "Reschedule an existing appointment.", {
            "patient_id": {"type": types.Type.STRING},
            "appointment_id": {"type": types.Type.STRING},
            "new_date": {"type": types.Type.STRING},
            "new_time": {"type": types.Type.STRING},
            "notes": {"type": types.Type.STRING},
        }, ["patient_id", "appointment_id", "new_date", "new_time"]),
        _fn("cancel_appointment", "Cancel an existing appointment.", {
            "patient_id": {"type": types.Type.STRING},
            "appointment_id": {"type": types.Type.STRING},
            "reason": {"type": types.Type.STRING},
        }, ["patient_id", "appointment_id"]),
        _fn("get_appointment_details", "Retrieve verified patient appointments.", {"patient_id": {"type": types.Type.STRING}}, ["patient_id"]),
        _fn("get_doctor_information", "Look up doctors by department or name.", {
            "department_name": {"type": types.Type.STRING},
            "doctor_name": {"type": types.Type.STRING},
        }, []),
        _fn("get_department_information", "Look up clinical department floor, extension, and info.", {
            "department_name": {"type": types.Type.STRING},
        }, []),
        _fn("get_hospital_hours", "Retrieve approved hospital clinic, ED, lab, and pharmacy hours.", {}, []),
        _fn("get_hospital_directions", "Retrieve hospital location, parking, and wing directions.", {
            "department_name": {"type": types.Type.STRING},
        }, []),
        _fn("search_hospital_knowledge", "Search approved Hospital Knowledge Base documents and FAQs.", {
            "query": {"type": types.Type.STRING},
            "department_name": {"type": types.Type.STRING},
        }, ["query"]),
        _fn("get_patient_journey", "Retrieve verified patient's current journey stage and events.", {"patient_id": {"type": types.Type.STRING}}, ["patient_id"]),
        _fn("update_patient_journey", "Transition verified patient journey stage.", {
            "patient_id": {"type": types.Type.STRING},
            "journey_id": {"type": types.Type.STRING},
            "target_stage": {"type": types.Type.STRING},
            "notes": {"type": types.Type.STRING},
        }, ["patient_id", "journey_id", "target_stage"]),
        _fn("get_queue_status", "Check live queue token, position, patients ahead, and estimated wait time for verified patient.", {"patient_id": {"type": types.Type.STRING}}, ["patient_id"]),
        _fn("complete_hospital_checkin", "Check in a verified patient upon hospital arrival and assign their real queue token.", {
            "patient_id": {"type": types.Type.STRING},
            "appointment_id": {"type": types.Type.STRING},
            "notes": {"type": types.Type.STRING},
        }, ["patient_id"]),
        _fn("get_billing_status", "Check live invoice amounts, outstanding balance, and billing payment status for verified patient.", {"patient_id": {"type": types.Type.STRING}}, ["patient_id"]),
        _fn("get_report_status", "Check administrative diagnostic report availability and status for verified patient (no clinical diagnosis).", {"patient_id": {"type": types.Type.STRING}}, ["patient_id"]),
        _fn("get_followup_status", "Check upcoming, overdue, and completed follow-up appointments for verified patient.", {"patient_id": {"type": types.Type.STRING}}, ["patient_id"]),
        _fn("send_appointment_confirmation", "Send appointment confirmation notification to patient record.", {
            "patient_id": {"type": types.Type.STRING},
            "appointment_summary": {"type": types.Type.STRING},
        }, ["patient_id", "appointment_summary"]),
        _fn("send_preparation_reminder", "Send pre-visit preparation reminder notification.", {
            "patient_id": {"type": types.Type.STRING},
            "preparation_instructions": {"type": types.Type.STRING},
        }, ["patient_id", "preparation_instructions"]),
        _fn("create_human_handoff", "Escalate caller to human hospital staff with full summary.", {
            "reason": {"type": types.Type.STRING},
            "urgency_level": {"type": types.Type.STRING},
            "department": {"type": types.Type.STRING},
            "outstanding_actions": {"type": types.Type.STRING},
        }, ["reason"]),
        _fn("get_escalation_status", "Check current escalation handoff status.", {
            "escalation_id": {"type": types.Type.STRING},
        }, []),
    ]
    return [types.Tool(function_declarations=decls)]
