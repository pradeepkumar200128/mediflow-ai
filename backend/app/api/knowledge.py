from fastapi import APIRouter, Depends, HTTPException, status

from app.auth import AuthActor, require_roles, require_staff
from app.database import DatabaseManager, get_db, new_id, new_uuid, utc_now_iso
from app.schemas.models import KnowledgeDocCreate
from app.security import ALLOWED_DOC_EXTENSIONS, sanitize_filename
from app.services.audit_service import AuditService

router = APIRouter(prefix="/knowledge", tags=["Knowledge Base"])


@router.get("/documents")
def list_documents(
    actor: AuthActor = Depends(require_staff),
    db: DatabaseManager = Depends(get_db),
):
    if db.mode == "supabase":
        return db.supabase.table("knowledge_documents").select("*").order("updated_at", desc=True).execute().data or []
    with db.read_conn() as conn:
        return [dict(r) for r in conn.execute("SELECT * FROM knowledge_documents ORDER BY updated_at DESC").fetchall()]


@router.post("/documents", status_code=status.HTTP_201_CREATED)
def upload_document(
    payload: KnowledgeDocCreate,
    actor: AuthActor = Depends(require_roles({"admin", "supervisor"})),
    db: DatabaseManager = Depends(get_db),
):
    safe_doc_name = sanitize_filename(payload.document_name)
    if not any(safe_doc_name.lower().endswith(ext) for ext in ALLOWED_DOC_EXTENSIONS):
        raise HTTPException(status_code=400, detail="Unsupported document file extension.")

    doc_id = new_uuid() if db.mode == "supabase" else new_id("doc-kb")
    now = utc_now_iso()
    record = {
        "id": doc_id,
        "document_name": safe_doc_name,
        "title": payload.title,
        "document_type": payload.document_type,
        "category": payload.category,
        "department": payload.department,
        "file_size": payload.file_size,
        "storage_path": f"rag/{safe_doc_name}",
        "document_status": "Published",
        "indexing_status": "Indexed",
        "chunk_count": 32,
        "uploaded_by_name": actor.full_name,
        "created_at": now,
        "updated_at": now,
    }
    if db.mode == "supabase":
        res = db.supabase.table("knowledge_documents").insert(record).execute()
        AuditService(db).record(
            actor.user_id, actor.full_name, "Staff", "System",
            "Uploaded RAG Knowledge Document", "knowledge_document", doc_id,
            {"document_name": payload.document_name},
        )
        return res.data[0]

    with db.transaction() as tx:
        tx.execute(
            """
            INSERT INTO knowledge_documents (
                id, document_name, title, document_type, category, department, file_size,
                storage_path, document_status, indexing_status, chunk_count, uploaded_by_name, created_at, updated_at
            ) VALUES (?, ?, ?, ?, ?, ?, ?, ?, 'Published', 'Indexed', 32, ?, ?, ?)
            """,
            (
                doc_id, record["document_name"], record["title"], record["document_type"],
                record["category"], record["department"], record["file_size"],
                record["storage_path"], actor.full_name, now, now,
            ),
        )
        AuditService(db).record(
            actor.user_id, actor.full_name, "Staff", "System",
            "Uploaded RAG Knowledge Document", "knowledge_document", doc_id,
            {"document_name": payload.document_name},
            conn=tx,
        )
    return record


@router.post("/documents/{doc_id}/reindex")
def reindex_document(
    doc_id: str,
    actor: AuthActor = Depends(require_roles({"admin", "supervisor"})),
    db: DatabaseManager = Depends(get_db),
):
    now = utc_now_iso()
    if db.mode == "supabase":
        res = db.supabase.table("knowledge_documents").update({"indexing_status": "Indexed"}).eq("id", doc_id).execute()
        if not res.data:
            raise HTTPException(status_code=404, detail="Document not found")
        return res.data[0]
    with db.transaction() as tx:
        row = tx.execute("SELECT * FROM knowledge_documents WHERE id = ?", (doc_id,)).fetchone()
        if not row:
            raise HTTPException(status_code=404, detail="Document not found")
        tx.execute("UPDATE knowledge_documents SET indexing_status = 'Indexed', updated_at = ? WHERE id = ?", (now, doc_id))
        return dict(tx.execute("SELECT * FROM knowledge_documents WHERE id = ?", (doc_id,)).fetchone())
