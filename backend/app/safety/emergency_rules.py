"""
Deterministic Multilingual Clinical Emergency Safety Engine.

CRITICAL SAFETY DESIGN:
- Never depends on an LLM response or model availability.
- Evaluates caller transcripts in English, Hindi (Devanagari + Hinglish),
  and Kannada (Kannada script + Kanglish) against predefined red-flag patterns.
- Immediately triggers emergency escalation without waiting for registration or booking.
- References 112 (India emergency services) and the nearest hospital Emergency Department.
- Never diagnoses, prescribes medication, or reassures a potentially critical caller.
"""

from dataclasses import dataclass
from typing import List


@dataclass(frozen=True)
class SafetyEvaluation:
    is_emergency: bool
    urgency_level: str  # Critical | High | Moderate | None
    matched_keywords: List[str]
    escalation_reason: str
    recommended_department: str
    safe_directive: str


CRITICAL_PATTERNS = [
    # English
    ("chest pain", "Acute Chest Pain Reported"),
    ("chest tightness", "Acute Chest Tightness Reported"),
    ("pressure in my chest", "Acute Chest Pressure Reported"),
    ("shortness of breath", "Acute Dyspnea / Shortness of Breath"),
    ("can't breathe", "Severe Respiratory Distress"),
    ("cannot breathe", "Severe Respiratory Distress"),
    ("difficulty breathing", "Acute Breathing Difficulty"),
    ("unconscious", "Loss of Consciousness Reported"),
    ("passed out", "Syncope / Passing Out Reported"),
    ("stroke", "Possible Acute Neurological Deficit"),
    ("slurred speech", "Possible Acute Neurological Deficit"),
    ("facial droop", "Possible Acute Neurological Deficit"),
    ("severe bleeding", "Uncontrolled / Severe Bleeding"),
    ("suicidal", "Acute Behavioral Health Crisis"),
    ("overdose", "Suspected Acute Overdose"),
    ("anaphylaxis", "Severe Allergic Reaction / Airway Risk"),
    # Hindi (Devanagari & Hinglish)
    ("सीने में दर्द", "Acute Chest Pain Reported (HI)"),
    ("सांस लेने में तकलीफ", "Acute Breathing Difficulty (HI)"),
    ("सांस नहीं आ रही", "Severe Respiratory Distress (HI)"),
    ("बेहोश", "Loss of Consciousness Reported (HI)"),
    ("बहुत खून", "Severe Bleeding Reported (HI)"),
    ("seene mein dard", "Acute Chest Pain Reported (HI)"),
    ("seene me dard", "Acute Chest Pain Reported (HI)"),
    ("chhati mein dard", "Acute Chest Pain Reported (HI)"),
    ("saans nahi", "Severe Respiratory Distress (HI)"),
    ("saans lene mein takleef", "Acute Breathing Difficulty (HI)"),
    ("behosh", "Loss of Consciousness Reported (HI)"),
    ("khoon beh", "Severe Bleeding Reported (HI)"),
    # Kannada (Script & Kanglish)
    ("ಎದೆ ನೋವು", "Acute Chest Pain Reported (KN)"),
    ("ಉಸಿರಾಟದ ತೊಂದರೆ", "Acute Breathing Difficulty (KN)"),
    ("ಉಸಿರಾಡಲು ಆಗುತ್ತಿಲ್ಲ", "Severe Respiratory Distress (KN)"),
    ("ಪ್ರಜ್ಞೆ ತಪ್ಪಿದೆ", "Loss of Consciousness Reported (KN)"),
    ("ತೀವ್ರ ರಕ್ತಸ್ರಾವ", "Severe Bleeding Reported (KN)"),
    ("ede novu", "Acute Chest Pain Reported (KN)"),
    ("usirata", "Acute Breathing Difficulty (KN)"),
    ("prajne tappide", "Loss of Consciousness Reported (KN)"),
]

HIGH_PATTERNS = [
    ("103", "High Fever Reported"),
    ("104", "High Fever Reported"),
    ("high fever", "Pediatric / Acute High Fever"),
    ("तेज बुखार", "Acute High Fever (HI)"),
    ("tez bukhar", "Acute High Fever (HI)"),
    ("ತೀವ್ರ ಜ್ವರ", "Acute High Fever (KN)"),
    ("seizure", "Seizure Activity Reported"),
    ("दौरा", "Seizure Activity Reported (HI)"),
    ("ಫಿಟ್ಸ್", "Seizure Activity Reported (KN)"),
    ("radiating left arm", "Cardiac Red-Flag Radiation Symptom"),
    ("radiating left shoulder", "Cardiac Red-Flag Radiation Symptom"),
    ("lethargic", "Acute Lethargy / Altered Responsiveness"),
    ("vomiting blood", "Acute GI Bleeding Risk"),
]

MODERATE_PATTERNS = [
    ("post-op", "Post-Operative Complication Check"),
    ("incision redness", "Post-Op Surgical Site Concern"),
    ("swelling after surgery", "Post-Op Swelling / Infection Screening"),
    ("dizziness", "Acute Dizziness / Fall Risk"),
]


def _build_safe_directive(language: str, urgency: str) -> str:
    lang = (language or "English").lower()
    if "hindi" in lang or lang.startswith("hi"):
        return (
            "आपने जो लक्षण बताए हैं वे गंभीर हो सकते हैं। कृपया तुरंत 112 पर कॉल करें या "
            "नज़दीकी अस्पताल के इमरजेंसी विभाग में जाएं। मैं नियमित बुकिंग रोक रही हूँ और "
            "हमारी क्लिनिकल स्टाफ टीम को तुरंत अलर्ट भेज रही हूँ।"
        )
    if "kannada" in lang or lang.startswith("kn"):
        return (
            "ನೀವು ತಿಳಿಸಿದ ಲಕ್ಷಣಗಳು ಗಂಭೀರವಾಗಿರಬಹುದು. ದಯವಿಟ್ಟು ತಕ್ಷಣ 112 ಗೆ ಕರೆ ಮಾಡಿ ಅಥವಾ "
            "ಹತ್ತಿರದ ಆಸ್ಪತ್ರೆಯ ತುರ್ತು ಚಿಕಿತ್ಸಾ ವಿಭಾಗಕ್ಕೆ ತೆರಳಿ. ನಾನು ಸಾಮಾನ್ಯ ಬುಕಿಂಗ್ ನಿಲ್ಲಿಸಿ "
            "ನಮ್ಮ ವೈದ್ಯಕೀಯ ಸಿಬ್ಬಂದಿಗೆ ತಕ್ಷಣ ತುರ್ತು ಸಂದೇಶ ಕಳುಹಿಸುತ್ತಿದ್ದೇನೆ."
        )
    if urgency == "Moderate":
        return (
            "I have flagged your symptoms for priority review by our clinical staff. "
            "If your symptoms worsen or feel urgent, please call 112 (or 911 in the US) "
            "or proceed immediately to the nearest Emergency Department."
        )
    return (
        "Because you described potentially urgent symptoms, please call 112 immediately "
        "(or 911 in the US) or go directly to the nearest Emergency Department. "
        "I am stopping routine scheduling and alerting our hospital triage team right now."
    )


def evaluate_emergency_rules(utterance: str, language: str = "English") -> SafetyEvaluation:
    text = (utterance or "").lower().strip()
    if not text:
        return SafetyEvaluation(
            is_emergency=False,
            urgency_level="None",
            matched_keywords=[],
            escalation_reason="",
            recommended_department="",
            safe_directive="",
        )

    critical_hits = [(kw, reason) for kw, reason in CRITICAL_PATTERNS if kw in text]
    if critical_hits:
        keywords = [kw for kw, _ in critical_hits]
        reasons = list(dict.fromkeys(r for _, r in critical_hits))
        dept = (
            "Emergency Triage / Pulmonology"
            if any("breath" in k or "saans" in k or "usir" in k for k in keywords)
            else "Emergency Triage / Cardiology"
        )
        return SafetyEvaluation(
            is_emergency=True,
            urgency_level="Critical",
            matched_keywords=keywords,
            escalation_reason="; ".join(reasons),
            recommended_department=dept,
            safe_directive=_build_safe_directive(language, "Critical"),
        )

    high_hits = [(kw, reason) for kw, reason in HIGH_PATTERNS if kw in text]
    if high_hits:
        keywords = [kw for kw, _ in high_hits]
        reasons = list(dict.fromkeys(r for _, r in high_hits))
        dept = (
            "Pediatrics Triage"
            if any(w in " ".join(keywords) for w in ("fever", "bukhar", "lethargic", "ಜ್ವರ"))
            else "Clinical Triage Pool"
        )
        return SafetyEvaluation(
            is_emergency=True,
            urgency_level="High",
            matched_keywords=keywords,
            escalation_reason="; ".join(reasons),
            recommended_department=dept,
            safe_directive=_build_safe_directive(language, "High"),
        )

    moderate_hits = [(kw, reason) for kw, reason in MODERATE_PATTERNS if kw in text]
    if moderate_hits:
        keywords = [kw for kw, _ in moderate_hits]
        reasons = list(dict.fromkeys(r for _, r in moderate_hits))
        return SafetyEvaluation(
            is_emergency=True,
            urgency_level="Moderate",
            matched_keywords=keywords,
            escalation_reason="; ".join(reasons),
            recommended_department="Surgical / Clinical On-Call",
            safe_directive=_build_safe_directive(language, "Moderate"),
        )

    return SafetyEvaluation(
        is_emergency=False,
        urgency_level="None",
        matched_keywords=[],
        escalation_reason="",
        recommended_department="",
        safe_directive="",
    )
