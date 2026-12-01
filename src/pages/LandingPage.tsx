import React, { useState } from 'react';
import { Link, useNavigate } from 'react-router-dom';
import { motion } from 'framer-motion';
import {
  Activity,
  ArrowRight,
  AudioWaveform,
  Building2,
  CalendarCheck,
  CheckCircle2,
  ChevronRight,
  Clock,
  FileText,
  Globe2,
  HeartPulse,
  Lock,
  Mic,
  Moon,
  PhoneCall,
  ShieldAlert,
  ShieldCheck,
  Sparkles,
  Stethoscope,
  Sun,
  UserCheck,
  Users,
} from 'lucide-react';
import { BrandLogo } from '@/components/ui/BrandLogo';
import { Badge } from '@/components/ui/Badge';
import { useApp } from '@/context/AppContext';

const JOURNEY_STEPS = [
  { num: '01', title: 'First Contact', desc: 'Sub-second voice answer with empathetic multilingual intake.' },
  { num: '02', title: 'Registration', desc: 'Structured demographic & insurance capture directly into EHR.' },
  { num: '03', title: 'Verification', desc: 'DOB, MRN, and OTP identity validation before PHI access.' },
  { num: '04', title: 'Booking', desc: 'Real-time physician slot matching across hospital departments.' },
  { num: '05', title: 'Pre-Visit Prep', desc: 'RAG-grounded fasting, imaging, and arrival instructions.' },
  { num: '06', title: 'Check-In', desc: 'Automated arrival confirmation and suite routing.' },
  { num: '07', title: 'Consultation', desc: 'Doctor brief synced with pre-visit intake context.' },
  { num: '08', title: 'Billing / Reports', desc: 'Invoice clarity and diagnostic report status notifications.' },
  { num: '09', title: 'Follow-Up', desc: 'Scheduled post-visit recovery and adherence outreach.' },
];

const LANGUAGES_PREVIEW = [
  {
    code: 'EN',
    name: 'English',
    native: 'English (US)',
    samplePatient: '“I need to reschedule my Cardiology echocardiogram with Dr. Rostova and confirm fasting rules.”',
    sampleAi: '“Confirmed for 10:30 AM in Suite 402-B. Please fast for 8 hours prior, water permitted.”',
    latency: '310 ms',
  },
  {
    code: 'ES',
    name: 'Spanish',
    native: 'Español',
    samplePatient: '“Necesito cambiar mi cita de cardiología con la Dra. Rostova y saber si debo ir en ayunas.”',
    sampleAi: '“Confirmado a las 10:30 AM en la Suite 402-B. El protocolo indica 8 horas de ayuno solo con agua.”',
    latency: '340 ms',
  },
  {
    code: 'HI',
    name: 'Hindi',
    native: 'हिन्दी',
    samplePatient: '“क्या मैं आज डॉ. नायर के साथ अपनी घुटने की एमआरआई समीक्षा का समय देख सकता हूँ?”',
    sampleAi: '“डॉ. प्रिया नायर के पास आज सुबह 11:00 बजे सूट 208-S में समय उपलब्ध है। क्या मैं बुक कर दूँ?”',
    latency: '365 ms',
  },
  {
    code: 'ZH',
    name: 'Mandarin',
    native: '中文 (普通话)',
    samplePatient: '“我想确认一下下午一点半与万斯医生的神经科复诊是否需要提前办理登记。”',
    sampleAi: '“您的复诊已确认，请提前15分钟到达A座614室完成神经科诊前登记。”',
    latency: '355 ms',
  },
  {
    code: 'AR',
    name: 'Arabic',
    native: 'العربية',
    samplePatient: '“أود الاستفسار عن نتيجة فحص الجهد القلبي والفاتورة الخاصة بزيارتي الأخيرة.”',
    sampleAi: '“تم التحقق من هويتك. التقرير متاح الآن في ملفك، وتم إرسال نسخة الفاتورة المعتمدة.”',
    latency: '370 ms',
  },
];

export const LandingPage: React.FC = () => {
  const { theme, toggleTheme } = useApp();
  const navigate = useNavigate();
  const [activeLang, setActiveLang] = useState(0);
  const [previewTab, setPreviewTab] = useState<'command' | 'voice' | 'journey'>('command');

  const currentLang = LANGUAGES_PREVIEW[activeLang];

  return (
    <div className="min-h-screen bg-canvas text-ink-primary">
      {/* 1. Navigation Bar */}
      <header className="sticky top-0 z-40 border-b border-line bg-canvas-surface/85 backdrop-blur-md">
        <div className="mx-auto flex h-16 max-w-7xl items-center justify-between px-4 sm:px-6 lg:px-8">
          <Link to="/" className="focus:outline-none">
            <BrandLogo />
          </Link>

          <nav className="hidden items-center gap-7 text-sm font-medium text-ink-secondary md:flex">
            <a href="#features" className="transition-colors hover:text-ink-primary">
              Platform
            </a>
            <a href="#journey" className="transition-colors hover:text-ink-primary">
              Patient Journey
            </a>
            <a href="#voice-ai" className="transition-colors hover:text-ink-primary">
              Voice AI
            </a>
            <a href="#multilingual" className="transition-colors hover:text-ink-primary">
              Multilingual
            </a>
            <a href="#safety" className="transition-colors hover:text-ink-primary">
              Clinical Safety
            </a>
          </nav>

          <div className="flex items-center gap-2.5">
            <button
              type="button"
              onClick={toggleTheme}
              aria-label="Toggle color theme"
              className="flex h-9 w-9 items-center justify-center rounded-lg border border-line bg-canvas-surface text-ink-secondary transition-colors hover:bg-canvas-subtle hover:text-ink-primary"
            >
              {theme === 'light' ? <Moon className="h-4 w-4" /> : <Sun className="h-4 w-4" />}
            </button>
            <Link
              to="/app/live-voice"
              className="hidden rounded-lg border border-line bg-canvas-surface px-3.5 py-2 text-xs font-semibold text-ink-primary transition-colors hover:bg-canvas-subtle sm:inline-flex"
            >
              View Live Demo
            </Link>
            <Link
              to="/app"
              className="inline-flex items-center gap-1.5 rounded-lg bg-[#142C45] px-4 py-2 text-xs font-semibold text-white shadow-subtle transition-colors hover:bg-[#203D58]"
            >
              Command Centre
              <ArrowRight className="h-3.5 w-3.5" />
            </Link>
          </div>
        </div>
      </header>

      {/* 2-6. Hero Section + Product Dashboard Preview */}
      <section className="relative overflow-hidden border-b border-line bg-gradient-to-b from-canvas-surface via-canvas to-canvas pt-14 pb-20 sm:pt-20 sm:pb-24">
        <div className="mx-auto max-w-7xl px-4 sm:px-6 lg:px-8">
          <div className="mx-auto max-w-3xl text-center">
            <div className="mb-5 inline-flex items-center gap-2 rounded-full border border-[#BDE5DF] bg-[#E7F5F2] px-3.5 py-1 text-xs font-semibold text-[#0E7470] dark:border-[#159D98]/30 dark:bg-[#159D98]/15 dark:text-[#5EEAD4]">
              <ShieldCheck className="h-3.5 w-3.5" />
              Enterprise Hospital Reception &amp; Clinical Orchestration
            </div>
            <h1 className="font-display text-3xl font-bold tracking-tight text-ink-primary sm:text-5xl sm:leading-[1.12]">
              Healthcare conversations.{' '}
              <span className="text-[#159D98]">Intelligent patient journeys.</span>
            </h1>
            <p className="mx-auto mt-5 max-w-2xl text-base leading-relaxed text-ink-secondary sm:text-lg">
              MediFlow AI is an enterprise hospital AI receptionist platform that answers every
              patient call with sub-second voice intelligence, verifies identity, schedules across
              clinical departments, grounds answers in hospital policy, and escalates urgent
              symptoms to clinicians immediately.
            </p>
            <div className="mt-8 flex flex-wrap items-center justify-center gap-3.5">
              <a
                href="#features"
                className="inline-flex items-center gap-2 rounded-lg bg-[#142C45] px-5 py-3 text-sm font-semibold text-white shadow-card transition-colors hover:bg-[#203D58]"
              >
                Explore Platform
                <ArrowRight className="h-4 w-4" />
              </a>
              <button
                type="button"
                onClick={() => navigate('/app')}
                className="inline-flex items-center gap-2 rounded-lg border border-line bg-canvas-surface px-5 py-3 text-sm font-semibold text-ink-primary shadow-subtle transition-colors hover:bg-canvas-subtle"
              >
                <PhoneCall className="h-4 w-4 text-[#159D98]" />
                View Live Demo
              </button>
            </div>
            <div className="mt-7 flex flex-wrap items-center justify-center gap-x-6 gap-y-2 text-xs text-ink-secondary">
              <span className="inline-flex items-center gap-1.5">
                <CheckCircle2 className="h-3.5 w-3.5 text-[#159D98]" />
                HIPAA-Aligned Guardrails
              </span>
              <span className="inline-flex items-center gap-1.5">
                <CheckCircle2 className="h-3.5 w-3.5 text-[#159D98]" />
                9-Stage Patient Journey State Machine
              </span>
              <span className="inline-flex items-center gap-1.5">
                <CheckCircle2 className="h-3.5 w-3.5 text-[#159D98]" />
                Deterministic Safety Escalation
              </span>
            </div>
          </div>

          {/* 6. Premium Product Dashboard Preview */}
          <motion.div
            initial={{ opacity: 0, y: 18 }}
            animate={{ opacity: 1, y: 0 }}
            transition={{ duration: 0.45 }}
            className="mx-auto mt-14 max-w-6xl"
          >
            <div className="glass-panel rounded-2xl p-2 shadow-elevated">
              <div className="overflow-hidden rounded-xl border border-line bg-canvas-surface">
                {/* Preview Browser Bar */}
                <div className="flex flex-wrap items-center justify-between gap-3 border-b border-line bg-canvas-subtle/50 px-4 py-2.5">
                  <div className="flex items-center gap-2">
                    <span className="h-2.5 w-2.5 rounded-full bg-slate-300 dark:bg-slate-600" />
                    <span className="h-2.5 w-2.5 rounded-full bg-slate-300 dark:bg-slate-600" />
                    <span className="h-2.5 w-2.5 rounded-full bg-slate-300 dark:bg-slate-600" />
                    <span className="ml-2 rounded-md border border-line bg-canvas-surface px-2.5 py-0.5 text-[11px] font-medium text-ink-secondary">
                      command.mediflow.health · St. Jude Metropolitan Medical Centre
                    </span>
                  </div>
                  <div className="flex items-center gap-1 rounded-lg border border-line bg-canvas-surface p-0.5">
                    {(['command', 'voice', 'journey'] as const).map((tab) => (
                      <button
                        key={tab}
                        type="button"
                        onClick={() => setPreviewTab(tab)}
                        className={`rounded-md px-2.5 py-1 text-[11px] font-semibold transition-colors ${
                          previewTab === tab
                            ? 'bg-[#142C45] text-white'
                            : 'text-ink-secondary hover:text-ink-primary'
                        }`}
                      >
                        {tab === 'command'
                          ? 'Command Overview'
                          : tab === 'voice'
                          ? 'Live Voice AI'
                          : 'Patient Journey'}
                      </button>
                    ))}
                  </div>
                </div>

                {/* Preview Body */}
                <div className="p-5 sm:p-6">
                  {previewTab === 'command' && (
                    <div className="space-y-5">
                      <div className="grid grid-cols-2 gap-3 sm:grid-cols-4">
                        {[
                          { label: 'Calls Handled Today', value: '342', meta: '+14% vs avg' },
                          { label: 'Active Voice Lines', value: '8', meta: '310ms latency' },
                          { label: 'Appointments Booked', value: '213', meta: '87% conversion' },
                          { label: 'Urgent Escalations', value: '2 Active', meta: 'Avg handoff 42s', alert: true },
                        ].map((kpi) => (
                          <div
                            key={kpi.label}
                            className="rounded-xl border border-line bg-canvas-subtle/35 p-3.5"
                          >
                            <p className="text-[11px] font-medium text-ink-secondary">{kpi.label}</p>
                            <p
                              className={`mt-1 font-display text-xl font-bold tabular-nums-clinical ${
                                kpi.alert ? 'text-[#D94848]' : 'text-ink-primary'
                              }`}
                            >
                              {kpi.value}
                            </p>
                            <p className="mt-1 text-[11px] font-medium text-[#159D98]">{kpi.meta}</p>
                          </div>
                        ))}
                      </div>

                      <div className="grid gap-4 lg:grid-cols-3">
                        <div className="rounded-xl border border-line p-4 lg:col-span-2">
                          <div className="flex items-center justify-between">
                            <span className="text-xs font-semibold text-ink-primary">
                              Live Reception Activity Stream
                            </span>
                            <Badge variant="teal" dot>
                              Demo Telemetry
                            </Badge>
                          </div>
                          <div className="mt-3 divide-y divide-line text-xs">
                            {[
                              {
                                name: 'Clara Morales · Cardiology',
                                action: 'Rescheduled Echocardiogram to 10:30 AM (Spanish)',
                                status: 'Completed',
                                variant: 'teal' as const,
                              },
                              {
                                name: 'Arthur Pendelton · Pulmonology',
                                action: 'Acute chest tightness detected → Routed to Charge Nurse',
                                status: 'Escalated',
                                variant: 'emergency' as const,
                              },
                              {
                                name: 'Mei-Ling Zhou · Neurology',
                                action: 'Pre-visit digital check-in verified (Mandarin)',
                                status: 'Checked-In',
                                variant: 'navy' as const,
                              },
                            ].map((row) => (
                              <div
                                key={row.name}
                                className="flex items-center justify-between gap-3 py-2.5"
                              >
                                <div>
                                  <p className="font-semibold text-ink-primary">{row.name}</p>
                                  <p className="text-ink-secondary">{row.action}</p>
                                </div>
                                <Badge variant={row.variant}>{row.status}</Badge>
                              </div>
                            ))}
                          </div>
                        </div>

                        <div className="rounded-xl border border-line bg-[#142C45] p-4 text-white">
                          <p className="text-[11px] font-semibold uppercase tracking-wider text-[#5EEAD4]">
                            Safety Engine Status
                          </p>
                          <p className="mt-2 font-display text-lg font-bold">
                            100% Red-Flag Capture
                          </p>
                          <p className="mt-1.5 text-xs leading-relaxed text-slate-300">
                            Deterministic clinical keyword and symptom intent verification guards
                            every voice conversation before scheduling proceeds.
                          </p>
                          <Link
                            to="/app/escalations"
                            className="mt-4 inline-flex items-center gap-1.5 text-xs font-semibold text-[#5EEAD4] hover:underline"
                          >
                            Inspect Escalation Centre
                            <ChevronRight className="h-3.5 w-3.5" />
                          </Link>
                        </div>
                      </div>
                    </div>
                  )}

                  {previewTab === 'voice' && (
                    <div className="grid gap-5 lg:grid-cols-5">
                      <div className="flex flex-col justify-between rounded-xl border border-line bg-[#142C45] p-5 text-white lg:col-span-2">
                        <div className="flex items-center justify-between">
                          <Badge variant="teal" dot>
                            Gemini Live Audio
                          </Badge>
                          <span className="text-xs font-mono text-slate-300">02:22</span>
                        </div>
                        <div className="my-6 flex items-center justify-center gap-1.5">
                          {[22, 40, 28, 56, 36, 64, 42, 52, 30, 44, 24].map((h, idx) => (
                            <span
                              key={idx}
                              style={{ height: `${h}px` }}
                              className="w-1.5 rounded-full bg-[#159D98]/90"
                            />
                          ))}
                        </div>
                        <div>
                          <p className="text-xs text-slate-300">Active Caller</p>
                          <p className="font-display text-base font-bold">Clara Morales · MRN-884920</p>
                          <p className="mt-1 text-xs text-[#5EEAD4]">
                            Spanish (es-US) · Verified via DOB
                          </p>
                        </div>
                      </div>
                      <div className="space-y-3 rounded-xl border border-line p-4 lg:col-span-3">
                        <p className="text-xs font-semibold text-ink-primary">
                          Real-Time Tool Execution &amp; Transcript
                        </p>
                        <div className="space-y-2 text-xs">
                          <div className="rounded-lg bg-canvas-subtle p-2.5">
                            <span className="font-semibold text-[#159D98]">Patient (ES):</span>{' '}
                            “Sí, por favor, a las 10:30 AM está perfecto.”
                          </div>
                          <div className="rounded-lg border border-[#BDE5DF] bg-[#E7F5F2]/60 p-2.5 dark:border-[#159D98]/30 dark:bg-[#159D98]/10">
                            <span className="font-semibold text-ink-primary">
                              Tool: reschedule_appointment()
                            </span>{' '}
                            → APT-1001 moved to 10:30 AM · Suite 402-B (264ms)
                          </div>
                          <div className="rounded-lg bg-canvas-subtle p-2.5">
                            <span className="font-semibold text-ink-primary">MediFlow AI (ES):</span>{' '}
                            “Listo, su cita ha sido reprogramada para las 10:30 AM. El protocolo
                            indica ayuno de 8 horas solo con agua.”
                          </div>
                        </div>
                      </div>
                    </div>
                  )}

                  {previewTab === 'journey' && (
                    <div className="space-y-4">
                      <div className="flex items-center justify-between">
                        <div>
                          <p className="text-xs font-semibold text-ink-primary">
                            Clara Morales (MRN-884920) · Cardiology
                          </p>
                          <p className="text-[11px] text-ink-secondary">
                            Stage 5 of 9 active — Pre-Visit Preparation
                          </p>
                        </div>
                        <Link
                          to="/app/journey"
                          className="text-xs font-semibold text-[#159D98] hover:underline"
                        >
                          Open Full Journey Tracker →
                        </Link>
                      </div>
                      <div className="grid grid-cols-3 gap-2 sm:grid-cols-9">
                        {JOURNEY_STEPS.map((st, idx) => (
                          <div
                            key={st.num}
                            className={`rounded-lg border p-2.5 text-left ${
                              idx < 4
                                ? 'border-[#BDE5DF] bg-[#E7F5F2]/70 dark:border-[#159D98]/30 dark:bg-[#159D98]/15'
                                : idx === 4
                                ? 'border-[#159D98] bg-canvas-surface ring-1 ring-[#159D98]'
                                : 'border-line bg-canvas-subtle/40 opacity-75'
                            }`}
                          >
                            <p className="text-[10px] font-bold text-ink-secondary">{st.num}</p>
                            <p className="mt-1 text-[11px] font-semibold leading-tight text-ink-primary">
                              {st.title}
                            </p>
                          </div>
                        ))}
                      </div>
                    </div>
                  )}
                </div>
              </div>
            </div>
          </motion.div>
        </div>
      </section>

      {/* 7. Features Section */}
      <section id="features" className="mx-auto max-w-7xl px-4 py-20 sm:px-6 lg:px-8">
        <div className="max-w-2xl">
          <p className="text-xs font-bold uppercase tracking-widest text-[#159D98]">
            Enterprise Architecture
          </p>
          <h2 className="mt-2 font-display text-2xl font-bold text-ink-primary sm:text-3xl">
            Built for clinical front-desk reliability at hospital scale.
          </h2>
          <p className="mt-3 text-sm leading-relaxed text-ink-secondary sm:text-base">
            Every interaction combines low-latency conversational AI with deterministic hospital
            business rules, EHR verification, and transparent audit logging.
          </p>
        </div>

        <div className="mt-10 grid gap-5 sm:grid-cols-2 lg:grid-cols-3">
          {[
            {
              icon: AudioWaveform,
              title: 'Real-Time Voice Reception',
              desc: 'Natural turn-taking with barge-in support, zero robotic menu trees, and instant intent classification.',
            },
            {
              icon: UserCheck,
              title: 'Identity & Policy Verification',
              desc: 'Multi-factor patient matching via MRN, date of birth, and SMS confirmation prior to disclosing record details.',
            },
            {
              icon: CalendarCheck,
              title: 'Department-Aware Scheduling',
              desc: 'Books, reschedules, and cancels slots against real physician capacities, rooms, and visit duration rules.',
            },
            {
              icon: FileText,
              title: 'Hospital RAG Knowledge Base',
              desc: 'Ingests hospital PDFs and DOCX policies so preparation instructions and FAQs remain strictly grounded.',
            },
            {
              icon: Activity,
              title: '9-Stage Journey Orchestration',
              desc: 'Tracks every patient seamlessly from first inbound call through check-in, billing, and post-visit follow-up.',
            },
            {
              icon: ShieldAlert,
              title: 'Deterministic Safety Escalation',
              desc: 'Detects acute clinical symptoms immediately, halts routine booking, and initiates warm staff handoffs.',
            },
          ].map((feat) => {
            const Icon = feat.icon;
            return (
              <div
                key={feat.title}
                className="surface-card rounded-xl p-6 transition-shadow hover:shadow-card"
              >
                <div className="flex h-10 w-10 items-center justify-center rounded-lg bg-[#E7F5F2] text-[#159D98] dark:bg-[#159D98]/15">
                  <Icon className="h-5 w-5" />
                </div>
                <h3 className="mt-4 font-display text-base font-bold text-ink-primary">
                  {feat.title}
                </h3>
                <p className="mt-2 text-sm leading-relaxed text-ink-secondary">{feat.desc}</p>
              </div>
            );
          })}
        </div>
      </section>

      {/* 8. Patient Journey Workflow Section */}
      <section id="journey" className="border-y border-line bg-canvas-surface py-20">
        <div className="mx-auto max-w-7xl px-4 sm:px-6 lg:px-8">
          <div className="flex flex-col justify-between gap-4 sm:flex-row sm:items-end">
            <div className="max-w-2xl">
              <p className="text-xs font-bold uppercase tracking-widest text-[#159D98]">
                End-to-End Orchestration
              </p>
              <h2 className="mt-2 font-display text-2xl font-bold text-ink-primary sm:text-3xl">
                Nine structured stages from first call to post-visit recovery.
              </h2>
            </div>
            <Link
              to="/app/journey"
              className="inline-flex items-center gap-1.5 text-sm font-semibold text-[#159D98] hover:underline"
            >
              Inspect Live Journey Tracker
              <ArrowRight className="h-4 w-4" />
            </Link>
          </div>

          <div className="mt-10 grid gap-3 sm:grid-cols-3 lg:grid-cols-9">
            {JOURNEY_STEPS.map((step) => (
              <div
                key={step.num}
                className="flex flex-col justify-between rounded-xl border border-line bg-canvas p-4"
              >
                <div>
                  <span className="font-mono text-xs font-bold text-[#159D98]">{step.num}</span>
                  <h3 className="mt-2 font-display text-sm font-bold text-ink-primary">
                    {step.title}
                  </h3>
                  <p className="mt-1.5 text-xs leading-relaxed text-ink-secondary">{step.desc}</p>
                </div>
              </div>
            ))}
          </div>
        </div>
      </section>

      {/* 9. Voice AI Section */}
      <section id="voice-ai" className="mx-auto max-w-7xl px-4 py-20 sm:px-6 lg:px-8">
        <div className="grid items-center gap-10 lg:grid-cols-2">
          <div>
            <p className="text-xs font-bold uppercase tracking-widest text-[#159D98]">
              Live Voice Intelligence
            </p>
            <h2 className="mt-2 font-display text-2xl font-bold text-ink-primary sm:text-3xl">
              Purpose-built voice reception, never a generic text bot.
            </h2>
            <p className="mt-3 text-sm leading-relaxed text-ink-secondary sm:text-base">
              Patients speak naturally while MediFlow AI executes verified hospital tools in
              parallel — looking up physician calendars, confirming insurance rules, and generating
              structured clinical summaries for reception teams.
            </p>
            <div className="mt-6 space-y-3">
              {[
                'Sub-350ms streaming speech response with natural interruption handling',
                'Live tool-execution transparency (verification, slot lookup, RAG retrieval)',
                'One-click supervisor takeover or emergency clinical escalation',
              ].map((item) => (
                <div key={item} className="flex items-start gap-2.5 text-sm text-ink-primary">
                  <CheckCircle2 className="mt-0.5 h-4 w-4 shrink-0 text-[#159D98]" />
                  <span>{item}</span>
                </div>
              ))}
            </div>
            <div className="mt-7">
              <Link
                to="/app/live-voice"
                className="inline-flex items-center gap-2 rounded-lg bg-[#159D98] px-5 py-2.5 text-sm font-semibold text-white transition-colors hover:bg-[#11837F]"
              >
                <Mic className="h-4 w-4" />
                Launch Live AI Receptionist
              </Link>
            </div>
          </div>

          <div className="rounded-2xl border border-line bg-[#142C45] p-6 text-white shadow-elevated">
            <div className="flex items-center justify-between border-b border-white/10 pb-4">
              <div className="flex items-center gap-2.5">
                <span className="h-2.5 w-2.5 rounded-full bg-[#159D98]" />
                <span className="text-xs font-semibold">VOICE SESSION · LIVE-GEMINI-9921</span>
              </div>
              <span className="rounded bg-white/10 px-2 py-0.5 text-[11px] font-medium text-[#5EEAD4]">
                Listening · Spanish (es-US)
              </span>
            </div>

            <div className="my-8 flex h-24 items-center justify-center gap-2">
              {[18, 34, 52, 28, 68, 44, 78, 48, 60, 32, 54, 38, 22].map((height, i) => (
                <div
                  key={i}
                  style={{ height: `${height}%` }}
                  className="w-2 rounded-full bg-gradient-to-t from-[#159D98] to-[#5EEAD4]"
                />
              ))}
            </div>

            <div className="grid grid-cols-2 gap-3 text-xs">
              <div className="rounded-lg bg-white/5 p-3">
                <p className="text-slate-400">Detected Intent</p>
                <p className="mt-1 font-semibold text-white">Reschedule &amp; Prep Query</p>
              </div>
              <div className="rounded-lg bg-white/5 p-3">
                <p className="text-slate-400">Verification State</p>
                <p className="mt-1 font-semibold text-[#5EEAD4]">DOB + SMS Verified</p>
              </div>
            </div>
          </div>
        </div>
      </section>

      {/* 10. Multilingual Support Section */}
      <section id="multilingual" className="border-y border-line bg-canvas-surface py-20">
        <div className="mx-auto max-w-7xl px-4 sm:px-6 lg:px-8">
          <div className="mx-auto max-w-2xl text-center">
            <div className="inline-flex items-center gap-1.5 text-xs font-bold uppercase tracking-widest text-[#159D98]">
              <Globe2 className="h-4 w-4" />
              Equitable Patient Access
            </div>
            <h2 className="mt-2 font-display text-2xl font-bold text-ink-primary sm:text-3xl">
              Automatic language detection with clinical precision.
            </h2>
            <p className="mt-3 text-sm text-ink-secondary">
              Patients converse comfortably in their preferred language while hospital staff receive
              normalized English summaries and audit records.
            </p>
          </div>

          <div className="mt-10 flex flex-wrap justify-center gap-2">
            {LANGUAGES_PREVIEW.map((lang, idx) => (
              <button
                key={lang.code}
                type="button"
                onClick={() => setActiveLang(idx)}
                className={`rounded-lg border px-4 py-2 text-xs font-semibold transition-colors ${
                  activeLang === idx
                    ? 'border-[#142C45] bg-[#142C45] text-white dark:border-[#159D98] dark:bg-[#159D98]'
                    : 'border-line bg-canvas text-ink-primary hover:bg-canvas-subtle'
                }`}
              >
                {lang.name} · {lang.native}
              </button>
            ))}
          </div>

          <div className="mx-auto mt-6 max-w-3xl rounded-xl border border-line bg-canvas p-6">
            <div className="flex items-center justify-between border-b border-line pb-3 text-xs">
              <span className="font-semibold text-ink-primary">
                Live Bilingual Synthesis ({currentLang.native})
              </span>
              <span className="font-mono text-[#159D98]">Avg Response: {currentLang.latency}</span>
            </div>
            <div className="mt-4 space-y-3 text-sm">
              <div className="rounded-lg border border-line bg-canvas-surface p-3.5">
                <p className="text-[11px] font-semibold uppercase tracking-wider text-ink-secondary">
                  Caller Utterance
                </p>
                <p className="mt-1 text-ink-primary">{currentLang.samplePatient}</p>
              </div>
              <div className="rounded-lg border border-[#BDE5DF] bg-[#E7F5F2]/60 p-3.5 dark:border-[#159D98]/30 dark:bg-[#159D98]/10">
                <p className="text-[11px] font-semibold uppercase tracking-wider text-[#0E7470] dark:text-[#5EEAD4]">
                  MediFlow AI Response
                </p>
                <p className="mt-1 text-ink-primary">{currentLang.sampleAi}</p>
              </div>
            </div>
          </div>
        </div>
      </section>

      {/* 11. Hospital Operations Dashboard Preview */}
      <section className="mx-auto max-w-7xl px-4 py-20 sm:px-6 lg:px-8">
        <div className="grid items-center gap-10 lg:grid-cols-2">
          <div className="surface-card rounded-2xl p-5 shadow-card">
            <div className="flex items-center justify-between border-b border-line pb-3">
              <div className="flex items-center gap-2">
                <Building2 className="h-4 w-4 text-[#159D98]" />
                <span className="text-xs font-bold text-ink-primary">
                  Department Capacity &amp; Wait-Time Matrix
                </span>
              </div>
              <Badge variant="navy">Live Operations</Badge>
            </div>
            <div className="mt-4 space-y-3">
              {[
                { dept: 'Cardiology', load: 88, wait: '11m', status: 'High Demand' },
                { dept: 'Neurology', load: 79, wait: '9m', status: 'Normal Load' },
                { dept: 'Orthopedics & Spine', load: 84, wait: '14m', status: 'High Demand' },
                { dept: 'Pediatrics', load: 74, wait: '7m', status: 'Normal Load' },
                { dept: 'Pulmonology', load: 91, wait: '16m', status: 'Critical Triage' },
              ].map((d) => (
                <div key={d.dept} className="space-y-1.5">
                  <div className="flex items-center justify-between text-xs">
                    <span className="font-semibold text-ink-primary">{d.dept}</span>
                    <span className="text-ink-secondary">
                      {d.load}% capacity · {d.wait} avg wait
                    </span>
                  </div>
                  <div className="h-2 overflow-hidden rounded-full bg-canvas-subtle">
                    <div
                      style={{ width: `${d.load}%` }}
                      className={`h-full rounded-full ${
                        d.load >= 90 ? 'bg-[#D94848]' : d.load >= 82 ? 'bg-[#E8A23A]' : 'bg-[#159D98]'
                      }`}
                    />
                  </div>
                </div>
              ))}
            </div>
          </div>

          <div>
            <p className="text-xs font-bold uppercase tracking-widest text-[#159D98]">
              Hospital Command Centre
            </p>
            <h2 className="mt-2 font-display text-2xl font-bold text-ink-primary sm:text-3xl">
              Complete operational visibility for reception leads and medical directors.
            </h2>
            <p className="mt-3 text-sm leading-relaxed text-ink-secondary sm:text-base">
              Monitor real-time call volume, department utilization, pending staff handoffs, no-show
              trends, and RAG document indexing from one unified command console.
            </p>
            <div className="mt-6 grid grid-cols-2 gap-4">
              <div className="rounded-xl border border-line bg-canvas-surface p-4">
                <Clock className="h-4 w-4 text-[#159D98]" />
                <p className="mt-2 font-display text-xl font-bold text-ink-primary">2m 19s</p>
                <p className="text-xs text-ink-secondary">Average AI call resolution</p>
              </div>
              <div className="rounded-xl border border-line bg-canvas-surface p-4">
                <Users className="h-4 w-4 text-[#159D98]" />
                <p className="mt-2 font-display text-xl font-bold text-ink-primary">94.2%</p>
                <p className="text-xs text-ink-secondary">Journey completion rate</p>
              </div>
            </div>
          </div>
        </div>
      </section>

      {/* 12. Safety and Human Escalation Section */}
      <section id="safety" className="border-t border-line bg-[#142C45] py-20 text-white">
        <div className="mx-auto max-w-7xl px-4 sm:px-6 lg:px-8">
          <div className="grid items-center gap-10 lg:grid-cols-2">
            <div>
              <div className="inline-flex items-center gap-2 rounded-full border border-[#D94848]/40 bg-[#D94848]/15 px-3 py-1 text-xs font-semibold text-red-200">
                <HeartPulse className="h-3.5 w-3.5 text-[#D94848]" />
                Patient Safety First
              </div>
              <h2 className="mt-4 font-display text-2xl font-bold sm:text-3xl">
                Deterministic clinical guardrails and instant human handoff.
              </h2>
              <p className="mt-3 text-sm leading-relaxed text-slate-300 sm:text-base">
                MediFlow AI never attempts medical diagnosis. When red-flag symptoms (chest pain,
                dyspnea, pediatric high fever, acute neurological deficits) arise, automated
                scheduling stops immediately and transfers full context to on-duty triage nurses.
              </p>
              <div className="mt-7 flex flex-wrap gap-3">
                <Link
                  to="/app/escalations"
                  className="inline-flex items-center gap-2 rounded-lg bg-[#D94848] px-4 py-2.5 text-xs font-semibold text-white transition-colors hover:bg-red-700"
                >
                  <ShieldAlert className="h-4 w-4" />
                  Open Emergency Escalation Centre
                </Link>
                <Link
                  to="/app/audit"
                  className="inline-flex items-center gap-2 rounded-lg border border-white/20 bg-white/5 px-4 py-2.5 text-xs font-semibold text-white transition-colors hover:bg-white/10"
                >
                  <Lock className="h-4 w-4" />
                  View Immutable Audit Trail
                </Link>
              </div>
            </div>

            <div className="grid gap-4 sm:grid-cols-2">
              {[
                {
                  icon: ShieldAlert,
                  title: 'Zero Clinical Guesswork',
                  desc: 'Strict non-diagnostic boundary enforced at prompt, tool, and safety-engine layers.',
                },
                {
                  icon: Stethoscope,
                  title: 'Warm Nurse Transfer',
                  desc: 'Triage nurses receive live transcript, MRN, trigger keywords, and call audio link.',
                },
                {
                  icon: Lock,
                  title: 'Permission-Gated PHI',
                  desc: 'Sensitive contact fields mask automatically for unauthorized roles in escalation logs.',
                },
                {
                  icon: Sparkles,
                  title: 'Full Tool Traceability',
                  desc: 'Every database lookup, RAG retrieval, and status change is timestamped in Audit History.',
                },
              ].map((card) => {
                const Icon = card.icon;
                return (
                  <div
                    key={card.title}
                    className="rounded-xl border border-white/10 bg-white/5 p-5"
                  >
                    <Icon className="h-5 w-5 text-[#5EEAD4]" />
                    <h3 className="mt-3 font-display text-sm font-bold text-white">
                      {card.title}
                    </h3>
                    <p className="mt-1.5 text-xs leading-relaxed text-slate-300">{card.desc}</p>
                  </div>
                );
              })}
            </div>
          </div>
        </div>
      </section>

      {/* 13. Footer */}
      <footer className="border-t border-line bg-canvas-surface py-12">
        <div className="mx-auto max-w-7xl px-4 sm:px-6 lg:px-8">
          <div className="grid gap-8 sm:grid-cols-2 lg:grid-cols-4">
            <div>
              <BrandLogo />
              <p className="mt-3 text-xs leading-relaxed text-ink-secondary">
                Enterprise AI hospital reception, multilingual intake, and end-to-end patient
                journey orchestration.
              </p>
            </div>
            <div>
              <p className="text-xs font-bold uppercase tracking-wider text-ink-primary">
                Command Modules
              </p>
              <ul className="mt-3 space-y-2 text-xs text-ink-secondary">
                <li>
                  <Link to="/app" className="hover:text-ink-primary">
                    Operations Overview
                  </Link>
                </li>
                <li>
                  <Link to="/app/live-voice" className="hover:text-ink-primary">
                    Live AI Receptionist
                  </Link>
                </li>
                <li>
                  <Link to="/app/appointments" className="hover:text-ink-primary">
                    Appointment Scheduling
                  </Link>
                </li>
                <li>
                  <Link to="/app/journey" className="hover:text-ink-primary">
                    Patient Journey Tracker
                  </Link>
                </li>
              </ul>
            </div>
            <div>
              <p className="text-xs font-bold uppercase tracking-wider text-ink-primary">
                Safety &amp; Governance
              </p>
              <ul className="mt-3 space-y-2 text-xs text-ink-secondary">
                <li>
                  <Link to="/app/escalations" className="hover:text-ink-primary">
                    Emergency Escalation Centre
                  </Link>
                </li>
                <li>
                  <Link to="/app/knowledge-base" className="hover:text-ink-primary">
                    Hospital Knowledge Base (RAG)
                  </Link>
                </li>
                <li>
                  <Link to="/app/audit" className="hover:text-ink-primary">
                    Audit History
                  </Link>
                </li>
                <li>
                  <Link to="/app/analytics" className="hover:text-ink-primary">
                    Analytics &amp; Reports
                  </Link>
                </li>
              </ul>
            </div>
            <div>
              <p className="text-xs font-bold uppercase tracking-wider text-ink-primary">
                Demonstration Environment
              </p>
              <p className="mt-3 text-xs leading-relaxed text-ink-secondary">
                Populated with synthetic hospital data for St. Jude Metropolitan Medical Centre.
                API-ready for Python FastAPI, Gemini Live API, and Supabase.
              </p>
            </div>
          </div>
          <div className="mt-10 flex flex-col items-center justify-between gap-3 border-t border-line pt-6 text-xs text-ink-secondary sm:flex-row">
            <span>© 2026 MediFlow AI Health Technologies. Enterprise Demonstration Build.</span>
            <span>No real PHI or live patient records are stored in this preview.</span>
          </div>
        </div>
      </footer>
    </div>
  );
};
