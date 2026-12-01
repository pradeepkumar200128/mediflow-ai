from typing import Any, Dict, List, Literal, Optional
from pydantic import BaseModel, Field


VerificationStatus = Literal["Verified", "Pending Verification", "Unverified"]
AppointmentStatus = Literal[
    "scheduled",
    "confirmed",
    "checked_in",
    "in_consultation",
    "rescheduled",
    "cancelled",
    "completed",
    "no_show",
]
JourneyStage = Literal[
    "first_contact",
    "registration",
    "verification",
    "appointment_booking",
    "pre_visit",
    "hospital_checkin",
    "consultation",
    "billing_reports",
    "post_visit_followup",
    "completed",
    # Prompt 7 12-stage orchestration keys
    "appointment_confirmed",
    "pre_visit_preparation",
    "hospital_arrival",
    "patient_checkin",
    "queue_assignment",
    "waiting_consultation",
    "consultation_in_progress",
    "consultation_completed",
    "billing",
    "reports_documents",
    "follow_up",
    "journey_completed",
]

BillingStatus = Literal[
    "Bill Pending",
    "Bill Generated",
    "Payment Pending",
    "Partially Paid",
    "Paid",
    "Payment Failed",
    "Refund Initiated",
    "Refund Completed",
]

LabReportStatus = Literal[
    "Test Requested",
    "Sample Collection Pending",
    "Sample Collected",
    "Processing",
    "Report Ready",
    "Report Delivered",
]

QueueStatus = Literal[
    "waiting",
    "called",
    "in_consultation",
    "completed",
    "cancelled",
    "no_show",
]

PriorityLevel = Literal["Normal", "Urgent", "Emergency"]


class PatientCreate(BaseModel):
    full_name: str = Field(..., min_length=2, max_length=120)
    date_of_birth: str
    gender: Literal["Female", "Male", "Non-binary", "Other"]
    phone: str = Field(..., min_length=5, max_length=40)
    email: Optional[str] = ""
    address: str = ""
    emergency_contact: str = ""
    preferred_language: str = "English"
    insurance_provider: str = "Self-Pay"
    insurance_member_id: str = ""
    primary_department: str = "Internal Medicine"
    verification_status: VerificationStatus = "Pending Verification"


class PatientUpdate(BaseModel):
    full_name: Optional[str] = Field(default=None, min_length=2, max_length=120)
    date_of_birth: Optional[str] = None
    gender: Optional[Literal["Female", "Male", "Non-binary", "Other"]] = None
    phone: Optional[str] = None
    email: Optional[str] = None
    address: Optional[str] = None
    emergency_contact: Optional[str] = None
    preferred_language: Optional[str] = None
    insurance_provider: Optional[str] = None
    insurance_member_id: Optional[str] = None
    primary_department: Optional[str] = None
    verification_status: Optional[VerificationStatus] = None


class PatientVerifyRequest(BaseModel):
    verification_status: VerificationStatus = "Verified"


class AppointmentCreate(BaseModel):
    patient_id: str
    doctor_id: str
    department_id: Optional[str] = None
    appointment_date: str
    appointment_time: str
    appointment_type: str = "New Consultation"
    booking_source: str = "Front Desk"
    notes: str = ""


class AppointmentReschedule(BaseModel):
    appointment_date: str
    appointment_time: str
    notes: Optional[str] = None


class AppointmentStatusUpdate(BaseModel):
    appointment_status: AppointmentStatus
    notes: Optional[str] = None


class ConversationCreate(BaseModel):
    patient_id: Optional[str] = None
    anonymous_caller_ref: Optional[str] = None
    conversation_channel: str = "voice_ai"
    language: str = "English"
    intent: str = "General Reception"


class ConversationMessageCreate(BaseModel):
    speaker: Literal["patient", "ai", "system", "staff"]
    message_content: str = Field(..., min_length=1)
    metadata: Dict[str, Any] = Field(default_factory=dict)


class ConversationVerifyLink(BaseModel):
    patient_id: str


class ConversationEndRequest(BaseModel):
    summary: Optional[str] = None
    status: Literal["completed", "escalated", "abandoned"] = "completed"


class JourneyTransitionRequest(BaseModel):
    target_stage: JourneyStage
    notes: Optional[str] = None
    allow_reschedule: bool = False


class EscalationCreate(BaseModel):
    patient_id: Optional[str] = None
    conversation_id: Optional[str] = None
    urgency_level: Literal["Critical", "High", "Moderate"] = "High"
    escalation_reason: str = Field(..., min_length=3)
    trigger_keywords: List[str] = Field(default_factory=list)
    call_summary: str = Field(..., min_length=3)
    department: str = "Emergency Triage"


class EscalationAcknowledge(BaseModel):
    assigned_staff_id: Optional[str] = None
    assigned_staff_name: Optional[str] = None


class EscalationResolve(BaseModel):
    resolution_notes: str = Field(..., min_length=3)


class SafetyEvaluateRequest(BaseModel):
    utterance: str
    patient_id: Optional[str] = None
    conversation_id: Optional[str] = None


class KnowledgeDocCreate(BaseModel):
    title: str
    document_name: str
    document_type: Literal["PDF", "DOCX"] = "PDF"
    category: str = "Department Policy"
    department: str = "Hospital-Wide"
    file_size: str = "1.0 MB"
    storage_path: Optional[str] = None


# --- Prompt 7 Orchestration Schemas ---


class CheckInCreateRequest(BaseModel):
    appointment_id: str
    notes: str = ""
    auto_assign_queue: bool = True
    priority_level: PriorityLevel = "Normal"
    priority_reason: str = ""


class CheckInCorrectionRequest(BaseModel):
    doctor_id: Optional[str] = None
    department_id: Optional[str] = None
    checkin_status: Optional[Literal["Pending Arrival", "Arrived", "Checked In", "Corrected", "Cancelled"]] = None
    notes: Optional[str] = None


class QueueCallNextRequest(BaseModel):
    doctor_id: str
    queue_date: Optional[str] = None


class QueueStatusUpdateRequest(BaseModel):
    queue_status: QueueStatus
    notes: Optional[str] = None


class QueueReassignRequest(BaseModel):
    target_doctor_id: str
    priority_level: Optional[PriorityLevel] = None
    priority_reason: Optional[str] = None
    notes: Optional[str] = None


class BillingCreateRequest(BaseModel):
    patient_id: str
    appointment_id: Optional[str] = None
    total_amount: float = Field(..., ge=0)
    amount_paid: float = Field(default=0.0, ge=0)
    payment_status: BillingStatus = "Bill Generated"
    transaction_reference: str = ""
    notes: str = ""


class BillingUpdateRequest(BaseModel):
    total_amount: Optional[float] = Field(default=None, ge=0)
    amount_paid: Optional[float] = Field(default=None, ge=0)
    payment_status: Optional[BillingStatus] = None
    transaction_reference: Optional[str] = None
    notes: Optional[str] = None


class LabReportCreateRequest(BaseModel):
    patient_id: str
    doctor_id: Optional[str] = None
    department_id: Optional[str] = None
    test_name: str = Field(..., min_length=2, max_length=160)
    report_status: LabReportStatus = "Test Requested"
    document_name: str = ""
    notes: str = ""


class LabReportUpdateRequest(BaseModel):
    report_status: Optional[LabReportStatus] = None
    document_name: Optional[str] = None
    storage_path: Optional[str] = None
    notes: Optional[str] = None


class FollowUpScheduleRequest(BaseModel):
    patient_id: str
    doctor_id: str
    department_id: Optional[str] = None
    follow_up_date: str
    follow_up_time: str = "10:00 AM"
    notes: str = "Follow-up consultation"

