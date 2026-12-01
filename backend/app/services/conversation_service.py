import json
from typing import Any, Dict, List, Optional
from fastapi import HTTPException

from app.database import DatabaseManager, new_id, new_uuid, utc_now_iso
from app.schemas.models import ConversationCreate, ConversationEndRequest, ConversationMessageCreate
from app.services.audit_service import AuditService
from app.services.journey_service import JourneyService


class ConversationService:
    def __init__(
        self, db: DatabaseManager, audit: AuditService, journey_service: JourneyService
    ) -> None:
        self.db = db
        self.audit = audit
        self.journey_service = journey_service

    def create_conversation(
        self, payload: ConversationCreate, actor_id: Optional[str], actor_name: str
    ) -> Dict[str, Any]:
        conv_id = new_uuid() if self.db.mode == "supabase" else new_id("conv")
        now = utc_now_iso()
        verified = bool(payload.patient_id)
        anon_ref = payload.anonymous_caller_ref or (None if verified else new_id("anon"))

        record = {
            "id": conv_id,
            "patient_id": payload.patient_id if verified else None,
            "anonymous_caller_ref": anon_ref,
            "identity_verified": verified,
            "conversation_channel": payload.conversation_channel,
            "language": payload.language,
            "intent": payload.intent,
            "conversation_status": "active",
            "started_at": now,
            "summary": "",
        }

        if self.db.mode == "supabase":
            res = self.db.supabase.table("conversations").insert(record).execute()
            if verified and payload.patient_id:
                self.journey_service.ensure_active_journey(payload.patient_id, "first_contact", actor_name=actor_name)
            return res.data[0]

        with self.db.transaction() as tx:
            tx.execute(
                """
                INSERT INTO conversations (
                    id, patient_id, anonymous_caller_ref, identity_verified, conversation_channel,
                    language, intent, conversation_status, started_at, summary
                ) VALUES (?, ?, ?, ?, ?, ?, ?, 'active', ?, '')
                """,
                (
                    conv_id,
                    record["patient_id"],
                    anon_ref,
                    1 if verified else 0,
                    payload.conversation_channel,
                    payload.language,
                    payload.intent,
                    now,
                ),
            )
            if verified and payload.patient_id:
                self.journey_service.ensure_active_journey(
                    payload.patient_id, "first_contact", actor_name=actor_name, conn=tx
                )
            self.audit.record(
                actor_id, actor_name, "AI Receptionist", "Call Record",
                "Started Conversation Session", "conversation", conv_id,
                {"channel": payload.conversation_channel, "language": payload.language},
                conn=tx,
            )
        return record

    def add_message(self, conversation_id: str, payload: ConversationMessageCreate) -> Dict[str, Any]:
        msg_id = new_uuid() if self.db.mode == "supabase" else new_id("msg")
        now = utc_now_iso()

        if self.db.mode == "supabase":
            res = self.db.supabase.table("conversation_messages").insert(
                {
                    "id": msg_id,
                    "conversation_id": conversation_id,
                    "speaker": payload.speaker,
                    "message_content": payload.message_content,
                    "timestamp": now,
                    "metadata": payload.metadata,
                }
            ).execute()
            return res.data[0]

        with self.db.transaction() as tx:
            conv = tx.execute("SELECT id FROM conversations WHERE id = ?", (conversation_id,)).fetchone()
            if not conv:
                raise HTTPException(status_code=404, detail="Conversation not found")
            tx.execute(
                """
                INSERT INTO conversation_messages (id, conversation_id, speaker, message_content, timestamp, metadata)
                VALUES (?, ?, ?, ?, ?, ?)
                """,
                (msg_id, conversation_id, payload.speaker, payload.message_content, now, json.dumps(payload.metadata)),
            )
        return {
            "id": msg_id,
            "conversation_id": conversation_id,
            "speaker": payload.speaker,
            "message_content": payload.message_content,
            "timestamp": now,
            "metadata": payload.metadata,
        }

    def link_verified_patient(
        self, conversation_id: str, patient_id: str, actor_id: Optional[str], actor_name: str
    ) -> Dict[str, Any]:
        """Associates an initially anonymous call with a verified patient record and recovers/continues their journey."""
        if self.db.mode == "supabase":
            res = (
                self.db.supabase.table("conversations")
                .update({"patient_id": patient_id, "identity_verified": True})
                .eq("id", conversation_id)
                .execute()
            )
            if not res.data:
                raise HTTPException(status_code=404, detail="Conversation not found")
            journey = self.journey_service.ensure_active_journey(patient_id, "verification", actor_name=actor_name)
            return {"conversation": res.data[0], "journey": journey}

        with self.db.transaction() as tx:
            conv = tx.execute("SELECT * FROM conversations WHERE id = ?", (conversation_id,)).fetchone()
            if not conv:
                raise HTTPException(status_code=404, detail="Conversation not found")
            patient = tx.execute("SELECT * FROM patients WHERE id = ?", (patient_id,)).fetchone()
            if not patient:
                raise HTTPException(status_code=404, detail="Patient not found")
            tx.execute(
                "UPDATE conversations SET patient_id = ?, identity_verified = 1 WHERE id = ?",
                (patient_id, conversation_id),
            )
            journey = self.journey_service.ensure_active_journey(
                patient_id, "verification", actor_name=actor_name, conn=tx
            )
            self.audit.record(
                actor_id, actor_name, "AI Receptionist", "AI Action",
                "Verified & Linked Caller Identity", "conversation", conversation_id,
                {"patient_id": patient_id, "journey_id": journey["id"]},
                conn=tx,
            )
            updated_conv = dict(tx.execute("SELECT * FROM conversations WHERE id = ?", (conversation_id,)).fetchone())
            return {"conversation": updated_conv, "journey": journey}

    def end_conversation(
        self, conversation_id: str, payload: ConversationEndRequest, actor_id: Optional[str], actor_name: str
    ) -> Dict[str, Any]:
        now = utc_now_iso()
        if self.db.mode == "supabase":
            res = (
                self.db.supabase.table("conversations")
                .update(
                    {
                        "conversation_status": payload.status,
                        "ended_at": now,
                        "summary": payload.summary or "",
                    }
                )
                .eq("id", conversation_id)
                .execute()
            )
            if not res.data:
                raise HTTPException(status_code=404, detail="Conversation not found")
            return res.data[0]

        with self.db.transaction() as tx:
            conv = tx.execute("SELECT * FROM conversations WHERE id = ?", (conversation_id,)).fetchone()
            if not conv:
                raise HTTPException(status_code=404, detail="Conversation not found")
            tx.execute(
                "UPDATE conversations SET conversation_status = ?, ended_at = ?, summary = ? WHERE id = ?",
                (payload.status, now, payload.summary or conv["summary"], conversation_id),
            )
            self.audit.record(
                actor_id, actor_name, "AI Receptionist", "Call Record",
                f"Ended Conversation ({payload.status})", "conversation", conversation_id,
                {"summary": payload.summary or ""},
                conn=tx,
            )
            return dict(tx.execute("SELECT * FROM conversations WHERE id = ?", (conversation_id,)).fetchone())

    def update_session_progress(
        self,
        conversation_id: str,
        language: Optional[str] = None,
        intent: Optional[str] = None,
        summary: Optional[str] = None,
    ) -> None:
        """Persist non-blocking session language, intent, and state summary updates."""
        updates: Dict[str, Any] = {}
        if language:
            updates["language"] = language
        if intent:
            updates["intent"] = intent
        if summary is not None:
            updates["summary"] = summary
        if not updates:
            return

        if self.db.mode == "supabase":
            self.db.supabase.table("conversations").update(updates).eq("id", conversation_id).execute()
            return

        with self.db.transaction() as tx:
            set_clauses = ", ".join(f"{k} = ?" for k in updates.keys())
            params = list(updates.values()) + [conversation_id]
            tx.execute(f"UPDATE conversations SET {set_clauses} WHERE id = ?", params)

    def get_conversation_with_messages(self, conversation_id: str) -> Dict[str, Any]:
        if self.db.mode == "supabase":
            conv = self.db.supabase.table("conversations").select("*").eq("id", conversation_id).single().execute().data
            if not conv:
                raise HTTPException(status_code=404, detail="Conversation not found")
            msgs = (
                self.db.supabase.table("conversation_messages")
                .select("*")
                .eq("conversation_id", conversation_id)
                .order("timestamp", desc=False)
                .execute()
                .data
                or []
            )
            conv["messages"] = msgs
            return conv

        with self.db.read_conn() as conn:
            row = conn.execute("SELECT * FROM conversations WHERE id = ?", (conversation_id,)).fetchone()
            if not row:
                raise HTTPException(status_code=404, detail="Conversation not found")
            data = dict(row)
            msgs = conn.execute(
                "SELECT * FROM conversation_messages WHERE conversation_id = ? ORDER BY timestamp ASC",
                (conversation_id,),
            ).fetchall()
            data["messages"] = [dict(m) for m in msgs]
            return data

    def list_patient_conversations(self, patient_id: str) -> List[Dict[str, Any]]:
        if self.db.mode == "supabase":
            return (
                self.db.supabase.table("conversations")
                .select("*")
                .eq("patient_id", patient_id)
                .eq("identity_verified", True)
                .order("started_at", desc=True)
                .execute()
                .data
                or []
            )

        with self.db.read_conn() as conn:
            rows = conn.execute(
                "SELECT * FROM conversations WHERE patient_id = ? AND identity_verified = 1 ORDER BY started_at DESC",
                (patient_id,),
            ).fetchall()
            return [dict(r) for r in rows]
