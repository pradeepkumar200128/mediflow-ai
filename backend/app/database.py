import json
import sqlite3
import threading
import uuid
from contextlib import contextmanager
from datetime import datetime, timezone
from typing import Any, Dict, Generator, Optional

from app.config import get_settings

try:
    import httpx
    from supabase import Client, create_client
    from supabase.client import ClientOptions
except ImportError:  # pragma: no cover
    Client = Any  # type: ignore
    create_client = None  # type: ignore
    ClientOptions = None  # type: ignore
    httpx = None  # type: ignore


def utc_now_iso() -> str:
    return datetime.now(timezone.utc).strftime("%Y-%m-%d %H:%M:%S")


def today_date_iso() -> str:
    return datetime.now(timezone.utc).strftime("%Y-%m-%d")


class DatabaseManager:
    """
    Unified database manager supporting:
    1. Live Supabase PostgreSQL via service-role client (server-side only).
    2. Transactional SQLite repository when SUPABASE_URL is not configured yet.
    """

    def __init__(self, sqlite_path: Optional[str] = None) -> None:
        self.settings = get_settings()
        self.sqlite_path = sqlite_path or self.settings.local_db_path
        self._lock = threading.RLock()
        self._supabase_client: Optional[Client] = None
        self._memory_conn: Optional[sqlite3.Connection] = None

        if self.settings.is_supabase_configured and create_client is not None and sqlite_path is None:
            opts = (
                ClientOptions(
                    postgrest_client_timeout=30,
                    httpx_client=httpx.Client(http2=False, timeout=30.0),
                )
                if ClientOptions is not None and httpx is not None
                else None
            )
            self._supabase_client = (
                create_client(
                    self.settings.supabase_url,
                    self.settings.supabase_service_role_key,
                    options=opts,
                )
                if opts is not None
                else create_client(
                    self.settings.supabase_url,
                    self.settings.supabase_service_role_key,
                )
            )
        else:
            self._init_sqlite()

    @property
    def mode(self) -> str:
        return "supabase" if self._supabase_client is not None else "sqlite"

    @property
    def supabase(self) -> Client:
        if self._supabase_client is None:
            raise RuntimeError("Supabase client is not configured.")
        return self._supabase_client

    def _connect_sqlite(self) -> sqlite3.Connection:
        if self.sqlite_path == ":memory:":
            if self._memory_conn is None:
                self._memory_conn = sqlite3.connect(":memory:", check_same_thread=False)
                self._memory_conn.row_factory = sqlite3.Row
                self._memory_conn.execute("PRAGMA foreign_keys = ON;")
            return self._memory_conn
        conn = sqlite3.connect(self.sqlite_path, check_same_thread=False)
        conn.row_factory = sqlite3.Row
        conn.execute("PRAGMA foreign_keys = ON;")
        return conn

    @contextmanager
    def transaction(self) -> Generator[sqlite3.Connection, None, None]:
        with self._lock:
            conn = self._connect_sqlite()
            try:
                conn.execute("BEGIN IMMEDIATE;")
                yield conn
                conn.commit()
            except Exception:
                conn.rollback()
                raise
            finally:
                if self.sqlite_path != ":memory:":
                    conn.close()

    @contextmanager
    def read_conn(self) -> Generator[sqlite3.Connection, None, None]:
        with self._lock:
            conn = self._connect_sqlite()
            try:
                yield conn
            finally:
                if self.sqlite_path != ":memory:":
                    conn.close()

    def _init_sqlite(self) -> None:
        with self.transaction() as conn:
            conn.executescript(
                """
                CREATE TABLE IF NOT EXISTS profiles (
                    id TEXT PRIMARY KEY,
                    full_name TEXT NOT NULL,
                    email TEXT UNIQUE NOT NULL,
                    phone TEXT,
                    role TEXT NOT NULL,
                    department TEXT,
                    avatar_url TEXT,
                    created_at TEXT NOT NULL
                );

                CREATE TABLE IF NOT EXISTS departments (
                    id TEXT PRIMARY KEY,
                    department_name TEXT NOT NULL UNIQUE,
                    description TEXT NOT NULL DEFAULT '',
                    location TEXT NOT NULL DEFAULT '',
                    contact_number TEXT NOT NULL DEFAULT '',
                    created_at TEXT NOT NULL
                );

                CREATE TABLE IF NOT EXISTS doctors (
                    id TEXT PRIMARY KEY,
                    profile_id TEXT,
                    full_name TEXT NOT NULL,
                    specialization TEXT NOT NULL,
                    department_id TEXT NOT NULL REFERENCES departments(id),
                    experience TEXT NOT NULL DEFAULT '10+ years',
                    consultation_duration INTEGER NOT NULL DEFAULT 30,
                    availability_status TEXT NOT NULL DEFAULT 'Available',
                    room TEXT NOT NULL DEFAULT 'Suite 100',
                    languages TEXT NOT NULL DEFAULT '["English"]',
                    daily_capacity INTEGER NOT NULL DEFAULT 14,
                    schedule_summary TEXT NOT NULL DEFAULT 'Mon-Fri · 09:00 AM - 05:00 PM',
                    created_at TEXT NOT NULL
                );

                CREATE TABLE IF NOT EXISTS patients (
                    id TEXT PRIMARY KEY,
                    profile_id TEXT,
                    patient_code TEXT NOT NULL UNIQUE,
                    full_name TEXT NOT NULL,
                    date_of_birth TEXT NOT NULL,
                    gender TEXT NOT NULL,
                    phone TEXT NOT NULL,
                    email TEXT,
                    address TEXT NOT NULL DEFAULT '',
                    emergency_contact TEXT NOT NULL DEFAULT '',
                    preferred_language TEXT NOT NULL DEFAULT 'English',
                    insurance_provider TEXT NOT NULL DEFAULT 'Self-Pay',
                    insurance_member_id TEXT NOT NULL DEFAULT '',
                    primary_department TEXT NOT NULL DEFAULT 'Internal Medicine',
                    verification_status TEXT NOT NULL DEFAULT 'Pending Verification',
                    created_at TEXT NOT NULL,
                    updated_at TEXT NOT NULL
                );

                CREATE TABLE IF NOT EXISTS appointments (
                    id TEXT PRIMARY KEY,
                    patient_id TEXT NOT NULL REFERENCES patients(id) ON DELETE CASCADE,
                    doctor_id TEXT NOT NULL REFERENCES doctors(id),
                    department_id TEXT NOT NULL REFERENCES departments(id),
                    appointment_date TEXT NOT NULL,
                    appointment_time TEXT NOT NULL,
                    appointment_type TEXT NOT NULL DEFAULT 'New Consultation',
                    appointment_status TEXT NOT NULL DEFAULT 'scheduled',
                    booking_source TEXT NOT NULL DEFAULT 'Front Desk',
                    notes TEXT NOT NULL DEFAULT '',
                    created_at TEXT NOT NULL,
                    updated_at TEXT NOT NULL
                );

                CREATE UNIQUE INDEX IF NOT EXISTS uq_doctor_active_slot
                    ON appointments (doctor_id, appointment_date, appointment_time)
                    WHERE appointment_status NOT IN ('cancelled', 'no_show');

                CREATE TABLE IF NOT EXISTS conversations (
                    id TEXT PRIMARY KEY,
                    patient_id TEXT REFERENCES patients(id) ON DELETE SET NULL,
                    anonymous_caller_ref TEXT,
                    identity_verified INTEGER NOT NULL DEFAULT 0,
                    conversation_channel TEXT NOT NULL DEFAULT 'voice_ai',
                    language TEXT NOT NULL DEFAULT 'English',
                    intent TEXT NOT NULL DEFAULT 'General Reception',
                    conversation_status TEXT NOT NULL DEFAULT 'active',
                    started_at TEXT NOT NULL,
                    ended_at TEXT,
                    summary TEXT NOT NULL DEFAULT ''
                );

                CREATE TABLE IF NOT EXISTS conversation_messages (
                    id TEXT PRIMARY KEY,
                    conversation_id TEXT NOT NULL REFERENCES conversations(id) ON DELETE CASCADE,
                    speaker TEXT NOT NULL,
                    message_content TEXT NOT NULL,
                    timestamp TEXT NOT NULL,
                    metadata TEXT NOT NULL DEFAULT '{}'
                );

                CREATE TABLE IF NOT EXISTS patient_journeys (
                    id TEXT PRIMARY KEY,
                    patient_id TEXT NOT NULL REFERENCES patients(id) ON DELETE CASCADE,
                    appointment_id TEXT REFERENCES appointments(id) ON DELETE SET NULL,
                    current_stage TEXT NOT NULL DEFAULT 'first_contact',
                    journey_status TEXT NOT NULL DEFAULT 'On Track',
                    created_at TEXT NOT NULL,
                    updated_at TEXT NOT NULL
                );

                CREATE TABLE IF NOT EXISTS journey_events (
                    id TEXT PRIMARY KEY,
                    journey_id TEXT NOT NULL REFERENCES patient_journeys(id) ON DELETE CASCADE,
                    stage TEXT NOT NULL,
                    event_description TEXT NOT NULL,
                    event_status TEXT NOT NULL DEFAULT 'completed',
                    actor TEXT NOT NULL DEFAULT 'System',
                    created_at TEXT NOT NULL
                );

                CREATE TABLE IF NOT EXISTS emergency_escalations (
                    id TEXT PRIMARY KEY,
                    patient_id TEXT REFERENCES patients(id) ON DELETE SET NULL,
                    conversation_id TEXT REFERENCES conversations(id) ON DELETE SET NULL,
                    urgency_level TEXT NOT NULL,
                    escalation_reason TEXT NOT NULL,
                    trigger_keywords TEXT NOT NULL DEFAULT '[]',
                    call_summary TEXT NOT NULL,
                    escalation_status TEXT NOT NULL DEFAULT 'Active',
                    assigned_staff_id TEXT,
                    assigned_staff_name TEXT NOT NULL DEFAULT 'Unassigned · Triage Pool',
                    department TEXT NOT NULL DEFAULT 'Emergency Triage',
                    resolution_notes TEXT,
                    created_at TEXT NOT NULL,
                    acknowledged_at TEXT,
                    resolved_at TEXT
                );

                CREATE TABLE IF NOT EXISTS notifications (
                    id TEXT PRIMARY KEY,
                    patient_id TEXT REFERENCES patients(id) ON DELETE SET NULL,
                    notification_type TEXT NOT NULL,
                    title TEXT NOT NULL,
                    message TEXT NOT NULL,
                    delivery_status TEXT NOT NULL DEFAULT 'unread',
                    route TEXT NOT NULL DEFAULT '/app',
                    created_at TEXT NOT NULL
                );

                CREATE TABLE IF NOT EXISTS knowledge_documents (
                    id TEXT PRIMARY KEY,
                    document_name TEXT NOT NULL,
                    title TEXT NOT NULL,
                    document_type TEXT NOT NULL,
                    category TEXT NOT NULL DEFAULT 'Department Policy',
                    department TEXT NOT NULL DEFAULT 'Hospital-Wide',
                    file_size TEXT NOT NULL DEFAULT '1.0 MB',
                    storage_path TEXT NOT NULL,
                    document_status TEXT NOT NULL DEFAULT 'Published',
                    indexing_status TEXT NOT NULL DEFAULT 'Indexed',
                    chunk_count INTEGER NOT NULL DEFAULT 0,
                    uploaded_by TEXT,
                    uploaded_by_name TEXT NOT NULL DEFAULT 'Hospital Admin',
                    created_at TEXT NOT NULL,
                    updated_at TEXT NOT NULL
                );

                CREATE TABLE IF NOT EXISTS audit_logs (
                    id TEXT PRIMARY KEY,
                    actor_id TEXT,
                    actor_name TEXT NOT NULL DEFAULT 'System',
                    actor_type TEXT NOT NULL DEFAULT 'System',
                    category TEXT NOT NULL DEFAULT 'System',
                    action TEXT NOT NULL,
                    resource_type TEXT NOT NULL,
                    resource_id TEXT NOT NULL,
                    action_details TEXT NOT NULL DEFAULT '{}',
                    status TEXT NOT NULL DEFAULT 'Success',
                    latency_ms INTEGER,
                    created_at TEXT NOT NULL
                );

                CREATE TRIGGER IF NOT EXISTS trg_audit_logs_no_update
                BEFORE UPDATE ON audit_logs
                BEGIN
                    SELECT RAISE(ABORT, 'Audit logs are immutable and cannot be modified.');
                END;

                CREATE TRIGGER IF NOT EXISTS trg_audit_logs_no_delete
                BEFORE DELETE ON audit_logs
                BEGIN
                    SELECT RAISE(ABORT, 'Audit logs are immutable and cannot be deleted.');
                END;

                CREATE TABLE IF NOT EXISTS patient_checkins (
                    id TEXT PRIMARY KEY,
                    patient_id TEXT NOT NULL REFERENCES patients(id) ON DELETE CASCADE,
                    appointment_id TEXT NOT NULL UNIQUE REFERENCES appointments(id) ON DELETE CASCADE,
                    doctor_id TEXT NOT NULL REFERENCES doctors(id),
                    department_id TEXT NOT NULL REFERENCES departments(id),
                    journey_id TEXT REFERENCES patient_journeys(id) ON DELETE SET NULL,
                    arrival_time TEXT NOT NULL,
                    checkin_status TEXT NOT NULL DEFAULT 'Checked In',
                    verified_by_staff_id TEXT,
                    verified_by_staff_name TEXT NOT NULL DEFAULT 'Reception Desk',
                    notes TEXT NOT NULL DEFAULT '',
                    created_at TEXT NOT NULL,
                    updated_at TEXT NOT NULL
                );

                CREATE TABLE IF NOT EXISTS queue_entries (
                    id TEXT PRIMARY KEY,
                    checkin_id TEXT REFERENCES patient_checkins(id) ON DELETE SET NULL,
                    patient_id TEXT NOT NULL REFERENCES patients(id) ON DELETE CASCADE,
                    appointment_id TEXT REFERENCES appointments(id) ON DELETE SET NULL,
                    doctor_id TEXT NOT NULL REFERENCES doctors(id),
                    department_id TEXT NOT NULL REFERENCES departments(id),
                    token_number TEXT NOT NULL,
                    queue_date TEXT NOT NULL,
                    priority_level TEXT NOT NULL DEFAULT 'Normal',
                    priority_reason TEXT NOT NULL DEFAULT '',
                    queue_status TEXT NOT NULL DEFAULT 'waiting',
                    assigned_room TEXT NOT NULL DEFAULT '',
                    called_at TEXT,
                    consultation_started_at TEXT,
                    completed_at TEXT,
                    created_at TEXT NOT NULL,
                    updated_at TEXT NOT NULL
                );

                CREATE UNIQUE INDEX IF NOT EXISTS uq_active_queue_patient_doctor_day
                    ON queue_entries (patient_id, doctor_id, queue_date)
                    WHERE queue_status IN ('waiting', 'called', 'in_consultation');

                CREATE TABLE IF NOT EXISTS billing_records (
                    id TEXT PRIMARY KEY,
                    bill_code TEXT NOT NULL UNIQUE,
                    patient_id TEXT NOT NULL REFERENCES patients(id) ON DELETE CASCADE,
                    appointment_id TEXT REFERENCES appointments(id) ON DELETE SET NULL,
                    journey_id TEXT REFERENCES patient_journeys(id) ON DELETE SET NULL,
                    total_amount REAL NOT NULL DEFAULT 0,
                    amount_paid REAL NOT NULL DEFAULT 0,
                    outstanding_amount REAL NOT NULL DEFAULT 0,
                    payment_status TEXT NOT NULL DEFAULT 'Bill Pending',
                    payment_date TEXT,
                    transaction_reference TEXT NOT NULL DEFAULT '',
                    updated_by_name TEXT NOT NULL DEFAULT 'Billing Desk',
                    notes TEXT NOT NULL DEFAULT '',
                    created_at TEXT NOT NULL,
                    updated_at TEXT NOT NULL
                );

                CREATE TABLE IF NOT EXISTS lab_reports (
                    id TEXT PRIMARY KEY,
                    patient_id TEXT NOT NULL REFERENCES patients(id) ON DELETE CASCADE,
                    doctor_id TEXT REFERENCES doctors(id) ON DELETE SET NULL,
                    department_id TEXT REFERENCES departments(id) ON DELETE SET NULL,
                    journey_id TEXT REFERENCES patient_journeys(id) ON DELETE SET NULL,
                    test_name TEXT NOT NULL,
                    report_status TEXT NOT NULL DEFAULT 'Test Requested',
                    document_name TEXT NOT NULL DEFAULT '',
                    storage_path TEXT NOT NULL DEFAULT '',
                    confidential INTEGER NOT NULL DEFAULT 1,
                    requested_at TEXT NOT NULL,
                    updated_by_name TEXT NOT NULL DEFAULT 'Laboratory Desk',
                    notes TEXT NOT NULL DEFAULT '',
                    created_at TEXT NOT NULL,
                    updated_at TEXT NOT NULL
                );
                """
            )
            self._seed_sqlite_if_empty(conn)

    def _seed_sqlite_if_empty(self, conn: sqlite3.Connection) -> None:
        count = conn.execute("SELECT COUNT(*) FROM departments").fetchone()[0]
        if count > 0:
            return

        now = utc_now_iso()
        today = today_date_iso()

        departments = [
            ("dept-card", "Cardiology", "Interventional cardiology & cardiac imaging.", "Tower B · Level 4", "ext. 4410", now),
            ("dept-neuro", "Neurology", "Cerebrovascular & headache medicine.", "Tower A · Level 6", "ext. 6120", now),
            ("dept-ortho", "Orthopedics & Spine", "Sports medicine & joint reconstruction.", "Surgical Pavilion · Level 2", "ext. 2290", now),
            ("dept-peds", "Pediatrics", "General pediatrics & urgent febrile care.", "Family Wing · Level 1", "ext. 1140", now),
            ("dept-pulm", "Pulmonology", "Pulmonary hypertension & asthma care.", "Tower B · Level 3", "ext. 3380", now),
            ("dept-genmed", "Internal Medicine", "Preventive & chronic adult care.", "Outpatient Plaza · Level 1", "ext. 1080", now),
        ]
        conn.executemany(
            "INSERT INTO departments (id, department_name, description, location, contact_number, created_at) VALUES (?, ?, ?, ?, ?, ?)",
            departments,
        )

        doctors = [
            ("doc-1", "Dr. Elena Rostova", "Interventional Cardiology & Arrhythmia", "dept-card", "14 yrs", 30, "Available", "Suite 402-B", json.dumps(["English", "Russian", "Spanish"]), 14, "Mon–Fri · 08:30 AM – 04:30 PM", now),
            ("doc-2", "Dr. Marcus Vance", "Cerebrovascular & Headache Medicine", "dept-neuro", "16 yrs", 45, "In Consultation", "Suite 614-A", json.dumps(["English", "French"]), 12, "Mon–Thu · 09:00 AM – 05:00 PM", now),
            ("doc-3", "Dr. Priya Nair", "Sports Medicine & Joint Reconstruction", "dept-ortho", "11 yrs", 30, "Available", "Suite 208-S", json.dumps(["English", "Hindi", "Malayalam"]), 16, "Mon–Fri · 08:00 AM – 04:00 PM", now),
            ("doc-4", "Dr. Samuel Okafor", "General & Developmental Pediatrics", "dept-peds", "12 yrs", 30, "Available", "Suite 112-F", json.dumps(["English", "Yoruba"]), 18, "Mon–Sat · 08:30 AM – 05:30 PM", now),
            ("doc-5", "Dr. Hannah Lindqvist", "Pulmonary Hypertension & Asthma Care", "dept-pulm", "15 yrs", 30, "On Rounds", "Suite 319-B", json.dumps(["English", "Swedish"]), 12, "Tue–Fri · 09:00 AM – 04:30 PM", now),
            ("doc-6", "Dr. David Chen", "Preventive & Chronic Care Medicine", "dept-genmed", "9 yrs", 30, "Available", "Suite 104-P", json.dumps(["English", "Mandarin", "Cantonese"]), 20, "Mon–Fri · 08:00 AM – 05:00 PM", now),
            ("doc-7", "Dr. Ananya Kulkarni", "Non-Invasive Cardiac Imaging & Evening Clinic", "dept-card", "10 yrs", 30, "Available", "Suite 406-B", json.dumps(["English", "Kannada", "Hindi"]), 14, "Mon–Sat · 02:00 PM – 08:00 PM", now),
            ("doc-8", "Dr. Vikramaditya Rao", "Evening Urgent Care & Night OPD Medicine", "dept-genmed", "12 yrs", 30, "Available", "Suite 108-P", json.dumps(["English", "Kannada", "Telugu", "Hindi"]), 16, "Daily · 04:00 PM – 08:00 PM", now),
            ("doc-9", "Dr. Meera Subramanian", "After-School & Evening Pediatrics", "dept-peds", "11 yrs", 30, "Available", "Suite 115-F", json.dumps(["English", "Tamil", "Kannada"]), 14, "Mon–Sat · 03:00 PM – 08:00 PM", now),
            ("doc-10", "Dr. Rohan Deshmukh", "Evening Orthopedics & Fracture Clinic", "dept-ortho", "13 yrs", 30, "Available", "Suite 212-S", json.dumps(["English", "Hindi", "Marathi"]), 14, "Tue–Sun · 01:00 PM – 08:00 PM", now),
            ("doc-11", "Dr. Sofia Al-Mansoor", "Early Morning Neuro-Migraine & Epilepsy Clinic", "dept-neuro", "10 yrs", 30, "Available", "Suite 618-A", json.dumps(["English", "Arabic"]), 14, "Mon–Fri · 07:30 AM – 01:30 PM", now),
            ("doc-12", "Dr. Kabir Malhotra", "Sleep Apnea & Night Respiratory Care", "dept-pulm", "12 yrs", 30, "Available", "Suite 322-B", json.dumps(["English", "Hindi", "Punjabi"]), 14, "Mon–Sat · 12:00 PM – 08:00 PM", now),
        ]
        conn.executemany(
            """INSERT INTO doctors (id, full_name, specialization, department_id, experience, consultation_duration, availability_status, room, languages, daily_capacity, schedule_summary, created_at)
               VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)""",
            doctors,
        )

        patients = [
            ("pat-101", "MRN-884920", "Clara Morales", "1978-04-14", "Female", "+1 (415) 890-3321", "clara.morales@example.org", "742 Cedar Ridge Ave, San Francisco, CA", "Mateo Morales · +1 (415) 890-1190", "Spanish", "Blue Shield Select PPO", "BS-9940218", "Cardiology", "Verified", now, now),
            ("pat-102", "MRN-884955", "Arthur Pendelton", "1956-09-22", "Male", "+1 (415) 302-7748", "a.pendelton@example.org", "1920 Pacific Heights Blvd, San Francisco, CA", "Eleanor Pendelton · +1 (415) 302-7749", "English", "Medicare Advantage Plus", "MC-4412098", "Pulmonology", "Verified", now, now),
            ("pat-103", "MRN-885012", "Aarav Sharma", "1991-01-08", "Male", "+1 (650) 412-9084", "aarav.sharma@example.org", "88 Embarcadero Way, San Francisco, CA", "Neha Sharma · +1 (650) 412-9085", "Hindi", "Aetna Open Choice", "AE-7741203", "Orthopedics & Spine", "Verified", now, now),
            ("pat-104", "MRN-885104", "Mei-Ling Zhou", "1985-07-19", "Female", "+1 (415) 774-2201", "meiling.zhou@example.org", "510 Clement St, San Francisco, CA", "Wei Zhou · +1 (415) 774-2202", "Mandarin", "Cigna HealthSpring", "CG-3309145", "Neurology", "Verified", now, now),
            ("pat-105", "MRN-885148", "Liam Gallagher-Hayes", "2018-03-11", "Male", "+1 (415) 609-4418", "parent.hayes@example.org", "304 Sunset Blvd, San Francisco, CA", "Claire Hayes · +1 (415) 609-4418", "English", "UnitedHealthcare Choice Plus", "UH-6120987", "Pediatrics", "Pending Verification", now, now),
            ("pat-106", "MRN-885289", "Julian Mercer", "1994-06-03", "Male", "+1 (415) 991-0234", "j.mercer@example.org", "445 Valencia St, San Francisco, CA", "Pending on file", "English", "Anthem Blue Cross", "AB-8820134", "Internal Medicine", "Unverified", now, now),
        ]
        conn.executemany(
            """INSERT INTO patients (id, patient_code, full_name, date_of_birth, gender, phone, email, address, emergency_contact, preferred_language, insurance_provider, insurance_member_id, primary_department, verification_status, created_at, updated_at)
               VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)""",
            patients,
        )

        appointments = [
            ("apt-1001", "pat-101", "doc-1", "dept-card", today, "10:30 AM", "Follow-Up", "rescheduled", "MediFlow Voice AI", "Echocardiogram review; fasting confirmed in Spanish.", now, now),
            ("apt-1002", "pat-103", "doc-3", "dept-ortho", today, "11:00 AM", "Diagnostic Review", "checked_in", "MediFlow Voice AI", "Right knee MRI imaging attached.", now, now),
            ("apt-1003", "pat-104", "doc-2", "dept-neuro", today, "01:30 PM", "Follow-Up", "confirmed", "MediFlow Voice AI", "Mandarin pre-visit check-in complete.", now, now),
            ("apt-1004", "pat-106", "doc-6", "dept-genmed", today, "03:15 PM", "New Consultation", "confirmed", "MediFlow Voice AI", "New patient annual physical.", now, now),
        ]
        conn.executemany(
            """INSERT INTO appointments (id, patient_id, doctor_id, department_id, appointment_date, appointment_time, appointment_type, appointment_status, booking_source, notes, created_at, updated_at)
               VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)""",
            appointments,
        )

        journeys = [
            ("jrn-1", "pat-101", "apt-1001", "pre_visit", "On Track", now, now),
            ("jrn-2", "pat-102", None, "appointment_booking", "Escalated", now, now),
            ("jrn-3", "pat-103", "apt-1002", "hospital_checkin", "On Track", now, now),
            ("jrn-4", "pat-104", "apt-1003", "completed", "Completed", now, now),
        ]
        conn.executemany(
            """INSERT INTO patient_journeys (id, patient_id, appointment_id, current_stage, journey_status, created_at, updated_at)
               VALUES (?, ?, ?, ?, ?, ?, ?)""",
            journeys,
        )

        events = [
            ("je-1", "jrn-1", "first_contact", "Inbound Spanish voice call answered.", "completed", "MediFlow Voice AI", now),
            ("je-2", "jrn-1", "verification", "Verified via DOB + SMS token.", "completed", "MediFlow Voice AI", now),
            ("je-3", "jrn-1", "appointment_booking", "Rescheduled with Dr. Elena Rostova at 10:30 AM.", "completed", "MediFlow Voice AI", now),
            ("je-4", "jrn-1", "pre_visit", "Cardiology 8-hour fasting protocol sent.", "active", "RAG Engine", now),
            ("je-5", "jrn-2", "appointment_booking", "Suspended routine booking due to chest tightness red flag.", "escalated", "Safety Engine", now),
        ]
        conn.executemany(
            """INSERT INTO journey_events (id, journey_id, stage, event_description, event_status, actor, created_at)
               VALUES (?, ?, ?, ?, ?, ?, ?)""",
            events,
        )

        conv_id = "conv-9921"
        conn.execute(
            """INSERT INTO conversations (id, patient_id, identity_verified, conversation_channel, language, intent, conversation_status, started_at, summary)
               VALUES (?, ?, 1, 'voice_ai', 'Spanish', 'Appointment Reschedule & Fasting Prep', 'active', ?, ?)""",
            (conv_id, "pat-101", now, "Verified Clara Morales and rescheduled Cardiology echocardiogram to 10:30 AM."),
        )
        conn.executemany(
            """INSERT INTO conversation_messages (id, conversation_id, speaker, message_content, timestamp, metadata)
               VALUES (?, ?, ?, ?, ?, ?)""",
            [
                ("cm-1", conv_id, "ai", "Good afternoon, St. Jude Metropolitan Medical Centre. How may I assist you?", now, "{}"),
                ("cm-2", conv_id, "patient", "Hola, necesito cambiar mi cita de cardiología con la Dra. Rostova para las 10:30 AM.", now, "{}"),
                ("cm-3", conv_id, "ai", "Listo, su cita ha sido reprogramada para las 10:30 AM en la Suite 402-B.", now, "{}"),
            ],
        )

        conn.executemany(
            """INSERT INTO emergency_escalations (id, patient_id, conversation_id, urgency_level, escalation_reason, trigger_keywords, call_summary, escalation_status, assigned_staff_name, department, created_at)
               VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)""",
            [
                ("esc-901", "pat-102", None, "Critical", "Acute Chest Tightness & Dyspnea Detected", json.dumps(["chest tightness", "shortness of breath"]), "70yo Pulmonology patient reported chest tightness and dyspnea at rest. Safety Engine initiated immediate warm handoff.", "Active", "Charge Nurse R. Alvarez, RN", "Pulmonology / ED Triage", now),
                ("esc-902", "pat-105", None, "High", "Pediatric High Fever (103.8F) with Lethargy", json.dumps(["103.8 fever", "lethargic"]), "Parent reported 103.8F fever lasting 18 hours. Routed to Pediatric Triage.", "Acknowledged", "Nurse K. Patel, RN", "Pediatrics", now),
            ],
        )

        conn.executemany(
            """INSERT INTO notifications (id, patient_id, notification_type, title, message, delivery_status, route, created_at)
               VALUES (?, ?, ?, ?, ?, ?, ?, ?)""",
            [
                ("notif-1", "pat-102", "emergency", "Critical Escalation · Arthur Pendelton", "Chest tightness detected during voice call. Charge Nurse assigned.", "unread", "/app/escalations", now),
                ("notif-2", "pat-101", "appointment", "Appointment Rescheduled · Clara Morales", "Moved Cardiology follow-up to 10:30 AM (Suite 402-B).", "read", "/app/appointments", now),
            ],
        )

        conn.executemany(
            """INSERT INTO knowledge_documents (id, document_name, title, document_type, category, department, file_size, storage_path, document_status, indexing_status, chunk_count, uploaded_by_name, created_at, updated_at)
               VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)""",
            [
                ("doc-kb-1", "cardiology_prep_protocol_v4.pdf", "Cardiology Pre-Visit & Echocardiogram Fasting Guidelines", "PDF", "Preparation Instructions", "Cardiology", "1.4 MB", "rag/cardiology_prep_protocol_v4.pdf", "Published", "Indexed", 48, "Dr. Elena Rostova", now, now),
                ("doc-kb-2", "clinical_safety_redflag_policy.pdf", "Emergency Symptom Escalation & Red-Flag Matrix", "PDF", "Department Policy", "Hospital-Wide", "2.8 MB", "rag/clinical_safety_redflag_policy.pdf", "Published", "Indexed", 112, "Chief Medical Safety Officer", now, now),
            ],
        )

        conn.execute(
            """INSERT INTO audit_logs (id, actor_id, actor_name, actor_type, category, action, resource_type, resource_id, action_details, status, latency_ms, created_at)
               VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)""",
            ("aud-501", "safety-engine", "Safety Engine v2.4", "Safety Engine", "Staff Handoff", "Triggered Priority-1 Emergency Escalation", "escalation", "esc-901", json.dumps({"patient_id": "pat-102", "keywords": ["chest tightness", "dyspnea"]}), "Escalated", 145, now),
        )

        # Synthetic seed check-in, queue, billing & lab report records for prompt 7 operational readiness
        conn.execute(
            """INSERT INTO patient_checkins (id, patient_id, appointment_id, doctor_id, department_id, journey_id, arrival_time, checkin_status, verified_by_staff_name, notes, created_at, updated_at)
               VALUES (?, ?, ?, ?, ?, ?, ?, 'Checked In', 'Receptionist Maya Lin', ?, ?, ?)""",
            ("chk-101", "pat-103", "apt-1002", "doc-3", "dept-ortho", "jrn-3", now, "Arrived 15 mins prior for MRI review.", now, now),
        )
        conn.execute(
            """INSERT INTO queue_entries (id, checkin_id, patient_id, appointment_id, doctor_id, department_id, token_number, queue_date, priority_level, priority_reason, queue_status, assigned_room, created_at, updated_at)
               VALUES (?, ?, ?, ?, ?, ?, ?, ?, 'Normal', '', 'waiting', 'Suite 208-S', ?, ?)""",
            ("q-101", "chk-101", "pat-103", "apt-1002", "doc-3", "dept-ortho", "ORT-001", today, now, now),
        )
        conn.executemany(
            """INSERT INTO billing_records (id, bill_code, patient_id, appointment_id, journey_id, total_amount, amount_paid, outstanding_amount, payment_status, payment_date, transaction_reference, updated_by_name, notes, created_at, updated_at)
               VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)""",
            [
                ("bill-101", "INV-2026-1001", "pat-101", "apt-1001", "jrn-1", 240.0, 240.0, 0.0, "Paid", now, "TXN-DEMO-88412", "Billing Desk", "Cardiology Echocardiogram co-pay settled.", now, now),
                ("bill-102", "INV-2026-1002", "pat-103", "apt-1002", "jrn-3", 380.0, 150.0, 230.0, "Partially Paid", now, "TXN-DEMO-88490", "Billing Desk", "Orthopedic consultation + MRI deposit.", now, now),
            ],
        )
        conn.executemany(
            """INSERT INTO lab_reports (id, patient_id, doctor_id, department_id, journey_id, test_name, report_status, document_name, storage_path, confidential, requested_at, updated_by_name, notes, created_at, updated_at)
               VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, 1, ?, ?, ?, ?, ?)""",
            [
                ("rep-101", "pat-101", "doc-1", "dept-card", "jrn-1", "12-Lead ECG & Lipid Panel", "Report Ready", "ecg_lipid_pat101.pdf", "reports/ecg_lipid_pat101.pdf", now, "Lab Tech R. Patel", "Available for cardiology physician review.", now, now),
                ("rep-102", "pat-103", "doc-3", "dept-ortho", "jrn-3", "Right Knee MRI (3T)", "Processing", "", "", now, "Radiology Desk", "Imaging acquisition complete; radiologist QA in progress.", now, now),
            ],
        )


_default_db: Optional[DatabaseManager] = None


def get_db() -> DatabaseManager:
    global _default_db
    if _default_db is None:
        _default_db = DatabaseManager()
    return _default_db


def new_id(prefix: str = "") -> str:
    uid = uuid.uuid4().hex[:10]
    return f"{prefix}-{uid}" if prefix else uid


def new_uuid() -> str:
    return str(uuid.uuid4())


def safe_uuid(val: Optional[str]) -> Optional[str]:
    if not val:
        return None
    try:
        return str(uuid.UUID(str(val)))
    except (ValueError, TypeError):
        return None
