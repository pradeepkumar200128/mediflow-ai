import json
from typing import Any, Dict, List, Optional
from app.database import DatabaseManager, new_id, new_uuid, safe_uuid, utc_now_iso
from app.security import sanitize_log_details


class AuditService:
    def __init__(self, db: DatabaseManager) -> None:
        self.db = db

    def record(
        self,
        actor_id: Optional[str],
        actor_name: str,
        actor_type: str,
        category: str,
        action: str,
        resource_type: str,
        resource_id: str,
        details: Optional[Dict[str, Any]] = None,
        status: str = "Success",
        latency_ms: Optional[int] = None,
        conn: Any = None,
    ) -> Dict[str, Any]:
        safe_details = sanitize_log_details(details)
        entry = {
            "id": new_uuid() if self.db.mode == "supabase" else new_id("aud"),
            "actor_id": safe_uuid(actor_id) if self.db.mode == "supabase" else actor_id,
            "actor_name": actor_name,
            "actor_type": actor_type,
            "category": category,
            "action": action,
            "resource_type": resource_type,
            "resource_id": resource_id,
            "action_details": json.dumps(safe_details),
            "status": status,
            "latency_ms": latency_ms,
            "created_at": utc_now_iso(),
        }

        if self.db.mode == "supabase":
            payload = {**entry, "action_details": safe_details}
            res = self.db.supabase.table("audit_logs").insert(payload).execute()
            return res.data[0] if res.data else payload

        sql = """
            INSERT INTO audit_logs (
                id, actor_id, actor_name, actor_type, category, action,
                resource_type, resource_id, action_details, status, latency_ms, created_at
            ) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)
        """
        params = (
            entry["id"],
            entry["actor_id"],
            entry["actor_name"],
            entry["actor_type"],
            entry["category"],
            entry["action"],
            entry["resource_type"],
            entry["resource_id"],
            entry["action_details"],
            entry["status"],
            entry["latency_ms"],
            entry["created_at"],
        )
        if conn is not None:
            conn.execute(sql, params)
        else:
            with self.db.transaction() as tx:
                tx.execute(sql, params)
        return entry

    def list_logs(
        self,
        category: Optional[str] = None,
        status: Optional[str] = None,
        search: Optional[str] = None,
        user: Optional[str] = None,
        role: Optional[str] = None,
        event_type: Optional[str] = None,
        start_date: Optional[str] = None,
        end_date: Optional[str] = None,
        limit: int = 100,
    ) -> List[Dict[str, Any]]:
        if self.db.mode == "supabase":
            q = self.db.supabase.table("audit_logs").select("*").order("created_at", desc=True).limit(min(limit * 2, 500))
            if category:
                q = q.eq("category", category)
            if status:
                q = q.eq("status", status)
            rows = q.execute().data or []
        else:
            query = "SELECT * FROM audit_logs WHERE 1=1"
            params: List[Any] = []
            if category:
                query += " AND category = ?"
                params.append(category)
            if status:
                query += " AND status = ?"
                params.append(status)
            if search:
                like = f"%{search.lower()}%"
                query += " AND (LOWER(action) LIKE ? OR LOWER(actor_name) LIKE ? OR LOWER(resource_id) LIKE ? OR LOWER(action_details) LIKE ?)"
                params.extend([like, like, like, like])
            query += " ORDER BY created_at DESC LIMIT ?"
            params.append(min(limit * 2, 500))
            with self.db.read_conn() as conn:
                rows = [dict(r) for r in conn.execute(query, params).fetchall()]

        filtered: List[Dict[str, Any]] = []
        for r in rows:
            raw_det = r.get("action_details")
            if isinstance(raw_det, str):
                try:
                    det = json.loads(raw_det)
                except ValueError:
                    det = {}
            elif isinstance(raw_det, dict):
                det = raw_det
            else:
                det = {}

            ts_date = str(r.get("created_at") or "")[:10]
            if start_date and ts_date and ts_date < start_date:
                continue
            if end_date and ts_date and ts_date > end_date:
                continue
            if user and user.lower() not in str(r.get("actor_name") or "").lower() and user.lower() not in str(r.get("actor_id") or "").lower():
                continue
            if role and str(det.get("actor_role") or det.get("role") or "").lower() != role.lower():
                continue
            if event_type and str(det.get("event_type") or "").lower() != event_type.lower() and event_type.lower() not in str(r.get("action") or "").lower():
                continue
            if search:
                sq = search.lower()
                hay = f"{r.get('action', '')} {r.get('actor_name', '')} {r.get('resource_id', '')} {json.dumps(det)}".lower()
                if sq not in hay:
                    continue

            filtered.append({**r, "action_details": sanitize_log_details(det)})
            if len(filtered) >= limit:
                break
        return filtered

    def get_security_summary(self, limit: int = 200) -> Dict[str, Any]:
        logs = self.list_logs(limit=limit)
        login_events = []
        failed_logins = []
        unauthorized_attempts = []
        role_changes = []
        sensitive_record_access = []
        admin_actions = []
        trend_by_date: Dict[str, Dict[str, int]] = {}

        for row in logs:
            det = row.get("action_details") if isinstance(row.get("action_details"), dict) else {}
            ev_type = str(det.get("event_type") or "").lower()
            action_l = str(row.get("action") or "").lower()
            dt = str(row.get("created_at") or "")[:10]
            if dt:
                b = trend_by_date.setdefault(dt, {"date": dt, "total": 0, "warnings": 0, "unauthorized": 0})
                b["total"] += 1
                if row.get("status") in ("Warning", "Escalated", "Failed"):
                    b["warnings"] += 1

            if ev_type == "auth_login_success" or "signed in" in action_l:
                login_events.append(row)
            elif ev_type in ("auth_login_failed", "auth_token_rejected") or "failed login" in action_l or "rejected" in action_l:
                failed_logins.append(row)
            elif ev_type in ("unauthorized_access", "rate_limit_triggered") or "unauthorized" in action_l or "forbidden" in action_l:
                unauthorized_attempts.append(row)
                if dt:
                    trend_by_date[dt]["unauthorized"] += 1
            elif ev_type == "role_change" or "role" in action_l:
                role_changes.append(row)
            elif ev_type in ("patient_access", "patient_update", "report_access", "report_upload") or row.get("resource_type") in ("patient", "lab_report", "billing"):
                sensitive_record_access.append(row)

            if str(det.get("actor_role") or "").lower() == "admin" or ev_type == "admin_config_change" or "admin" in action_l:
                admin_actions.append(row)

        return {
            "counts": {
                "total_audited": len(logs),
                "recent_logins": len(login_events),
                "failed_logins": len(failed_logins),
                "unauthorized_attempts": len(unauthorized_attempts),
                "role_changes": len(role_changes),
                "sensitive_record_events": len(sensitive_record_access),
                "admin_actions": len(admin_actions),
            },
            "recent_logins": login_events[:15],
            "failed_logins": failed_logins[:15],
            "unauthorized_attempts": unauthorized_attempts[:15],
            "role_changes": role_changes[:15],
            "sensitive_record_events": sensitive_record_access[:15],
            "admin_actions": admin_actions[:15],
            "trends": [trend_by_date[k] for k in sorted(trend_by_date.keys())],
        }
