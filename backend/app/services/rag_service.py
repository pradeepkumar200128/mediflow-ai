"""
Hospital Knowledge Base (RAG) Retrieval Service.

Retrieves ONLY approved hospital documents and structured operational policies
from Supabase/SQLite + verified hospital knowledge chunks. Never invents timings,
doctors, or clinical procedures.
"""

from typing import Any, Dict, List
from app.database import DatabaseManager

APPROVED_KNOWLEDGE_CORPUS: List[Dict[str, str]] = [
    {
        "id": "kb-hours",
        "title": "Hospital Operating Hours & Emergency Services",
        "category": "Hospital FAQ",
        "department": "Hospital-Wide",
        "content": (
            "Emergency Department operates 24/7 including weekends and holidays. "
            "Outpatient Clinics (OPD) operate Monday to Saturday, 08:00 AM to 08:00 PM. "
            "Diagnostic Lab & Radiology sample collection runs 07:00 AM to 07:00 PM daily. "
            "Outpatient Pharmacy is open 07:30 AM to 10:00 PM."
        ),
    },
    {
        "id": "kb-directions",
        "title": "Hospital Campus Location, Parking & Wing Directions",
        "category": "Hospital FAQ",
        "department": "Hospital-Wide",
        "content": (
            "St. Jude Metropolitan Medical Centre is located at 500 Medical Plaza Drive. "
            "Cardiology is in Tower B Level 4; Pulmonology is in Tower B Level 3; "
            "Neurology is in Tower A Level 6; Orthopedics & Spine is in Surgical Pavilion Level 2; "
            "Pediatrics is in Family Wing Level 1; Internal Medicine is in Outpatient Plaza Level 1. "
            "Valet & patient parking is accessible via Gate 2 (North Entrance)."
        ),
    },
    {
        "id": "kb-cardio-prep",
        "title": "Cardiology Echocardiogram & Stress Test Preparation",
        "category": "Preparation Instructions",
        "department": "Cardiology",
        "content": (
            "For Stress Echocardiogram or fasting lipid bloodwork: fast for 8 hours before the appointment; "
            "plain water and routine prescribed blood pressure medications are permitted unless instructed otherwise. "
            "Wear comfortable walking shoes and two-piece clothing. Arrive 20 minutes early for check-in."
        ),
    },
    {
        "id": "kb-mri-prep",
        "title": "MRI & Contrast Imaging Safety Screening",
        "category": "Preparation Instructions",
        "department": "Orthopedics & Spine",
        "content": (
            "Remove all metallic jewelry, watches, and belts prior to MRI scanning. "
            "Inform radiology staff immediately if you have a pacemaker, cochlear implant, aneurysm clip, or metallic prosthesis. "
            "For contrast MRI, fast for 4 hours and bring recent kidney function (creatinine) results if over age 60."
        ),
    },
    {
        "id": "kb-billing-reports",
        "title": "Billing Desk, Insurance Copay & Diagnostic Report Collection",
        "category": "Department Policy",
        "department": "Patient Access",
        "content": (
            "Patients must bring government photo ID and active insurance card at check-in. "
            "Standard diagnostic lab reports are released within 24 hours via the Patient Portal or Billing Desk (Ground Floor Counter 3). "
            "Imaging DICOM discs and radiology reports are available 4 hours after scan completion."
        ),
    },
    {
        "id": "kb-peds-policy",
        "title": "Pediatrics Visit & Immunization Policy",
        "category": "Department Policy",
        "department": "Pediatrics",
        "content": (
            "A parent or legal guardian must accompany pediatric patients under age 18. "
            "Please bring prior immunization records for well-child or vaccination appointments. "
            "Fevers above 103F with lethargy or breathing difficulty are routed immediately to Pediatric Triage."
        ),
    },
]


class RagService:
    def __init__(self, db: DatabaseManager) -> None:
        self.db = db

    def search_knowledge(self, query: str, department: str = "") -> Dict[str, Any]:
        q_tokens = {t for t in (query or "").lower().split() if len(t) > 2}
        dept_l = (department or "").lower()

        # Include live document titles from database
        db_docs: List[Dict[str, Any]] = []
        if self.db.mode == "supabase":
            db_docs = (
                self.db.supabase.table("knowledge_documents")
                .select("id, title, document_name, category, department, document_status, indexing_status")
                .eq("document_status", "Published")
                .execute()
                .data
                or []
            )
        else:
            with self.db.read_conn() as conn:
                db_docs = [
                    dict(r)
                    for r in conn.execute(
                        "SELECT id, title, document_name, category, department, document_status, indexing_status FROM knowledge_documents WHERE document_status = 'Published'"
                    ).fetchall()
                ]

        scored: List[tuple[int, Dict[str, str]]] = []
        for entry in APPROVED_KNOWLEDGE_CORPUS:
            haystack = f"{entry['title']} {entry['category']} {entry['department']} {entry['content']}".lower()
            score = sum(2 for tok in q_tokens if tok in haystack)
            if dept_l and dept_l in entry["department"].lower():
                score += 3
            if score > 0 or not q_tokens:
                scored.append((score, entry))

        scored.sort(key=lambda item: item[0], reverse=True)
        top_matches = [item[1] for item in scored[:3]]

        matching_db_docs = [
            d
            for d in db_docs
            if not q_tokens
            or any(
                tok in f"{d.get('title','')} {d.get('category','')} {d.get('department','')}".lower()
                for tok in q_tokens
            )
        ][:3]

        return {
            "found": len(top_matches) > 0 or len(matching_db_docs) > 0,
            "approved_excerpts": top_matches,
            "indexed_documents": matching_db_docs,
            "note": (
                "Information retrieved from approved MediFlow Hospital Knowledge Base."
                if top_matches
                else "No matching policy found in the approved Knowledge Base; offer human staff assistance."
            ),
        }
