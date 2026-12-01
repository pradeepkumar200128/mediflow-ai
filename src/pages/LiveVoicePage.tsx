import React, { useEffect, useMemo, useRef, useState } from 'react';
import { useNavigate } from 'react-router-dom';
import {
  Activity,
  AlertOctagon,
  CheckCircle2,
  Cpu,
  Globe2,
  Mic,
  MicOff,
  Phone,
  PhoneOff,
  Radio,
  RefreshCw,
  ShieldAlert,
  ShieldCheck,
  Sparkles,
  UserCheck,
  Volume2,
  Wifi,
  WifiOff,
} from 'lucide-react';
import { useApp } from '@/context/AppContext';
import { PageHeader } from '@/components/ui/PageHeader';
import { Badge } from '@/components/ui/Badge';
import { Modal } from '@/components/ui/Modal';
import { VoiceState } from '@/types/mediflow';
import { getIntegrationConfig, mediflowApi } from '@/services/api';
import {
  checkMicPermission,
  GeminiLiveVoiceClient,
  MicPermissionState,
} from '@/services/voiceClient';

const BARS = Array.from({ length: 36 }, (_, i) => i);

const FALLBACK_QUICK_PROMPTS = [
  {
    id: 'en-avail',
    label: 'EN · Check Cardiology Slots',
    text: 'I want to check available Cardiology doctor slots today.',
  },
  {
    id: 'hi-book',
    label: 'HI · हिंदी अपॉइंटमेंट',
    text: 'मुझे कार्डियोलॉजी डॉक्टर से अपॉइंटमेंट चाहिए।',
  },
  {
    id: 'kn-book',
    label: 'KN · ಕನ್ನಡ ಅಪಾಯಿಂಟ್‌ಮೆಂಟ್',
    text: 'ನನಗೆ ಕಾರ್ಡಿಯಾಲಜಿ appointment ಬೇಕು.',
  },
  {
    id: 'hi-en-code',
    label: 'HI-EN · Code Switch',
    text: 'Mujhe Dr. Rostova ke saath appointment timing aur fasting prep bataiye.',
  },
  {
    id: 'emg-112',
    label: '112 · Chest Pain Safety',
    text: 'I suddenly have severe chest pain and shortness of breath.',
  },
];

export const LiveVoicePage: React.FC = () => {
  const {
    voiceSession,
    setVoiceSession,
    authSession,
    patients,
    journeys,
    refreshData,
    backendMode,
    addToast,
    appendAuditLog,
    triggerNewEscalation,
    openConfirm,
  } = useApp();
  const navigate = useNavigate();

  const [callActive, setCallActive] = useState(false);
  const [activeConversationId, setActiveConversationId] = useState<string | null>(null);
  const [micMuted, setMicMuted] = useState(false);
  const [micPermission, setMicPermission] = useState<MicPermissionState>('unknown');
  const [selectedLanguage, setSelectedLanguage] = useState<string>('Auto-Detect');
  const [audioLevel, setAudioLevel] = useState<number>(0);
  const [geminiConfigured, setGeminiConfigured] = useState<boolean>(false);
  const [geminiModel, setGeminiModel] = useState<string>(
    'gemini-2.5-flash-native-audio-preview-12-2025'
  );
  const [voiceError, setVoiceError] = useState<string | null>(null);
  const [handoffTriggered, setHandoffTriggered] = useState<boolean>(false);

  const [customUtterance, setCustomUtterance] = useState('');
  const [sendingFallback, setSendingFallback] = useState(false);
  const [escalateModalOpen, setEscalateModalOpen] = useState(false);
  const [escalationReason, setEscalationReason] = useState(
    'Patient reported acute clinical discomfort requiring nurse triage'
  );
  const [escalationDept, setEscalationDept] = useState('Cardiology / ED Triage');

  const clientRef = useRef<GeminiLiveVoiceClient | null>(null);

  // Check Gemini Live status & browser mic permission on mount
  useEffect(() => {
    setVoiceSession((prev) => ({
      ...prev,
      patientId: undefined,
      patientName: 'Unverified Caller',
      mrn: undefined,
      verificationStatus: 'Pending Verification',
      intent: 'General Reception',
      aiSummary: 'Awaiting caller request or date-of-birth verification.',
      state: 'idle',
      durationSeconds: 0,
      transcript: [
        {
          id: 'tr-init',
          speaker: 'system',
          text: 'Voice console initialized. Start Live Voice Session (available for patients and staff) or use Text Receptionist Fallback below.',
          timestamp: new Date().toTimeString().slice(0, 8),
        },
      ],
      toolEvents: [],
    }));
    void checkMicPermission().then(setMicPermission);
    void mediflowApi.voice
      .status()
      .then((res) => {
        if (res.source === 'fastapi' && res.data) {
          setGeminiConfigured(res.data.gemini_configured);
          setGeminiModel(res.data.gemini_live_model);
        }
      })
      .catch(() => {
        setGeminiConfigured(false);
      });

    return () => {
      clientRef.current?.disconnect();
    };
  }, [setVoiceSession, authSession.isAuthenticated]);

  // Duration ticker while live call is active
  useEffect(() => {
    if (!callActive) return;
    const timer = setInterval(() => {
      setVoiceSession((prev) => ({
        ...prev,
        durationSeconds: prev.durationSeconds + 1,
      }));
    }, 1000);
    return () => clearInterval(timer);
  }, [callActive, setVoiceSession]);

  const currentJourneyStage = useMemo(() => {
    if (!voiceSession.patientId) return 'first_contact';
    const matched = journeys.find((j) => j.patientId === voiceSession.patientId);
    if (!matched) return 'verification';
    const active = matched.stages.find((s) => s.status === 'active' || s.status === 'escalated');
    return active?.label || matched.overallStatus;
  }, [journeys, voiceSession.patientId]);

  const formatDuration = (secs: number) => {
    const m = Math.floor(secs / 60);
    const s = secs % 60;
    return `${String(m).padStart(2, '0')}:${String(s).padStart(2, '0')}`;
  };

  const setVoiceState = (state: VoiceState) => {
    setVoiceSession((prev) => ({ ...prev, state }));
  };

  const handleStartLiveVoice = async (forceNew = false) => {
    clientRef.current?.disconnect();
    setVoiceError(null);
    setHandoffTriggered(false);
    setVoiceState('connecting');
    const resumeId = forceNew ? undefined : activeConversationId || undefined;
    if (forceNew) {
      setActiveConversationId(null);
    }

    const config = getIntegrationConfig();
    const client = new GeminiLiveVoiceClient({
      onStateChange: (st) => {
        setVoiceState((st as VoiceState) || 'listening');
      },
      onSessionStarted: (cid, model, resumed) => {
        setActiveConversationId(cid);
        setCallActive(true);
        setMicPermission('granted');
        setVoiceSession((prev) => ({
          ...prev,
          sessionId: `GEMINI-${cid.slice(0, 8).toUpperCase()}`,
          durationSeconds: resumed ? prev.durationSeconds : 0,
          detectedLanguage: selectedLanguage,
          conversationState: resumed ? prev.conversationState : 'greeting',
          transcript: resumed
            ? [
                ...prev.transcript,
                {
                  id: `tr-resume-${Date.now()}`,
                  speaker: 'system',
                  text: `Reconnected to Gemini Live API (${model}) · Conversation ${cid}`,
                  timestamp: new Date().toTimeString().slice(0, 8),
                },
              ]
            : [
                {
                  id: `tr-${Date.now()}`,
                  speaker: 'system',
                  text: `Connected to Gemini Live API (${model}) · Persistent Conversation ${cid}`,
                  timestamp: new Date().toTimeString().slice(0, 8),
                },
              ],
        }));
      },
      onConversationState: (statePayload) => {
        setVoiceSession((prev) => ({
          ...prev,
          conversationState: statePayload.conversation_state || prev.conversationState,
          collectedInfo: statePayload.collected_info || prev.collectedInfo,
          detectedLanguage: statePayload.language || prev.detectedLanguage,
          intent: statePayload.detected_intent || prev.intent,
          patientId: statePayload.verified_patient_id || prev.patientId,
          patientName: statePayload.verified_patient_name || prev.patientName,
          mrn: statePayload.verified_mrn || prev.mrn,
          verificationStatus: statePayload.verified_patient_id ? 'Verified' : prev.verificationStatus,
        }));
      },
      onTranscript: (speaker, text, meta) => {
        const nowTime = new Date().toTimeString().slice(0, 8);
        setVoiceSession((prev) => {
          const turnId = meta?.turnId;
          const existingIdx = turnId
            ? prev.transcript.findIndex((t) => t.turnId === turnId && t.speaker === speaker)
            : -1;
          const nextTranscript = [...prev.transcript];
          if (existingIdx >= 0) {
            nextTranscript[existingIdx] = {
              ...nextTranscript[existingIdx],
              text,
              language: meta?.language || nextTranscript[existingIdx].language,
              isPartial: meta?.isPartial,
              timestamp: nowTime,
            };
          } else {
            nextTranscript.push({
              id: `tr-${turnId || Date.now()}-${Math.random().toString(36).slice(2, 5)}`,
              turnId,
              speaker,
              text,
              timestamp: nowTime,
              language: meta?.language,
              isPartial: meta?.isPartial,
            });
          }
          return {
            ...prev,
            detectedLanguage: meta?.language || prev.detectedLanguage,
            intent: meta?.intent || prev.intent,
            transcript: nextTranscript,
          };
        });
      },
      onToolCall: (name, args) => {
        setVoiceSession((prev) => ({
          ...prev,
          toolEvents: [
            {
              id: `tc-${Date.now()}`,
              toolName: name,
              status: 'running',
              timestamp: new Date().toTimeString().slice(0, 8),
              payloadSummary: JSON.stringify(args).slice(0, 90),
              latencyMs: 0,
            },
            ...prev.toolEvents,
          ],
        }));
      },
      onToolResult: ({ name, result, patient_id, patient_name, mrn }) => {
        if (name === 'create_human_handoff') setHandoffTriggered(true);
        setVoiceSession((prev) => ({
          ...prev,
          patientId: patient_id || prev.patientId,
          patientName: patient_name || prev.patientName,
          mrn: mrn || prev.mrn,
          verificationStatus: patient_id ? 'Verified' : prev.verificationStatus,
          toolEvents: prev.toolEvents.map((t, idx) =>
            idx === 0 && t.toolName === name
              ? {
                  ...t,
                  status: 'error' in result ? 'flagged' : 'completed',
                  payloadSummary: JSON.stringify(result).slice(0, 110),
                  latencyMs: 180,
                }
              : t
          ),
        }));
        if (backendMode !== 'demo') void refreshData();
      },
      onEscalation: ({ directive }) => {
        setHandoffTriggered(true);
        setVoiceState('escalated');
        setVoiceSession((prev) => ({
          ...prev,
          intent: 'Emergency Escalation (112)',
          transcript: [
            ...prev.transcript,
            {
              id: `tr-esc-${Date.now()}`,
              speaker: 'ai',
              text: directive,
              timestamp: new Date().toTimeString().slice(0, 8),
            },
          ],
        }));
        if (backendMode !== 'demo') void refreshData();
      },
      onAudioLevel: (lvl) => setAudioLevel(lvl),
      onError: (code, message) => {
        setVoiceError(`${code}: ${message}`);
        setVoiceState('error');
        setCallActive(false);
        setAudioLevel(0);
      },
      onClose: () => {
        setCallActive(false);
        setAudioLevel(0);
        setVoiceSession((prev) =>
          prev.state === 'escalated' || prev.state === 'error'
            ? prev
            : { ...prev, state: 'completed' }
        );
      },
    });

    clientRef.current = client;
    try {
      await client.connect(config.geminiLiveWsUrl, selectedLanguage, resumeId);
      setCallActive(true);
      setMicPermission('granted');
      addToast({
        title: 'Gemini Live Voice Active',
        description: 'Microphone streaming to Gemini Live API.',
        variant: 'success',
      });
    } catch (err) {
      const msg = err instanceof Error ? err.message : String(err);
      setVoiceError(msg);
      setCallActive(false);
      setAudioLevel(0);
      if (msg.includes('MIC_PERMISSION_DENIED')) setMicPermission('denied');
      if (msg.includes('MIC_NOT_FOUND')) setMicPermission('unavailable');
      setVoiceState('error');
      addToast({
        title: 'Live Audio Unavailable — Retry Available',
        description: `${msg} You can retry voice or send an optional typed turn in the same session.`,
        variant: 'warning',
      });
    }
  };

  const handleEndCall = () => {
    openConfirm({
      title: 'End Voice Session?',
      description:
        'Disconnects the audio stream, saves the conversation summary, and updates Audit History.',
      confirmLabel: 'End Session',
      onConfirm: async () => {
        clientRef.current?.disconnect();
        setCallActive(false);
        setAudioLevel(0);
        setVoiceState('completed');
        if (activeConversationId) {
          try {
            await mediflowApi.voice.endSession(
              activeConversationId,
              voiceSession.aiSummary,
              voiceSession.state === 'escalated' ? 'escalated' : 'completed'
            );
          } catch {
            // ignore
          }
        }
        if (backendMode !== 'demo') void refreshData();
        appendAuditLog({
          category: 'Call Record',
          actor: 'MediFlow Voice AI',
          actorType: 'AI Receptionist',
          action: 'Completed Voice Reception Session',
          target: `${voiceSession.patientName} (${voiceSession.mrn || 'Unverified'})`,
          details: `Duration ${formatDuration(voiceSession.durationSeconds)} · Intent: ${voiceSession.intent}`,
          status: 'Success',
        });
      },
    });
  };

  const handleToggleMute = () => {
    const next = !micMuted;
    setMicMuted(next);
    clientRef.current?.setMuted(next);
  };

  const submitUtterance = async (textToSend: string) => {
    const trimmed = textToSend.trim();
    if (!trimmed) return;
    setCustomUtterance('');

    // If real Gemini Live WebSocket is open, forward text into the live session
    if (clientRef.current?.isConnected()) {
      clientRef.current.sendText(trimmed);
      setVoiceSession((prev) => ({
        ...prev,
        transcript: [
          ...prev.transcript,
          {
            id: `tr-txt-${Date.now()}`,
            speaker: 'patient',
            text: trimmed,
            timestamp: new Date().toTimeString().slice(0, 8),
          },
        ],
      }));
      return;
    }

    // Otherwise execute via secure backend Text Receptionist Fallback
    setSendingFallback(true);
    setVoiceState('processing');
    const nowTime = new Date().toTimeString().slice(0, 8);
    setVoiceSession((prev) => ({
      ...prev,
      transcript: [
        ...prev.transcript,
        {
          id: `tr-p-${Date.now()}`,
          speaker: 'patient',
          text: trimmed,
          timestamp: nowTime,
        },
      ],
    }));

    try {
      const res = await mediflowApi.voice.fallbackTurn({
        utterance: trimmed,
        conversation_id: activeConversationId,
        language: selectedLanguage,
        verified_patient_id: voiceSession.patientId || null,
      });
      if (res.source === 'fastapi' && res.data) {
        const d = res.data;
        setActiveConversationId(d.conversation_id);
        if (d.is_emergency) setHandoffTriggered(true);
        if (d.tool_events?.some((t) => t.tool === 'create_human_handoff')) {
          setHandoffTriggered(true);
        }
        setVoiceSession((prev) => ({
          ...prev,
          sessionId: `FALLBACK-${d.conversation_id.slice(0, 8).toUpperCase()}`,
          detectedLanguage: d.language,
          intent: d.intent,
          state: d.is_emergency ? 'escalated' : 'completed',
          aiSummary: `Language: ${d.language} · Intent: ${d.intent} · Last response persisted to conversation ${d.conversation_id}.`,
          transcript: [
            ...prev.transcript,
            {
              id: `tr-ai-${Date.now()}`,
              speaker: 'ai',
              text: d.reply,
              timestamp: new Date().toTimeString().slice(0, 8),
              language: d.language,
            },
          ],
          toolEvents: [
            ...(d.tool_events || []).map((t, i) => ({
              id: `tool-${Date.now()}-${i}`,
              toolName: t.tool,
              status: (d.is_emergency ? 'flagged' : t.ok ? 'completed' : 'flagged') as
                | 'completed'
                | 'flagged',
              timestamp: new Date().toTimeString().slice(0, 8),
              payloadSummary: t.summary || JSON.stringify(t.result || {}).slice(0, 100),
              latencyMs: 95,
            })),
            ...prev.toolEvents,
          ],
        }));
        if (backendMode !== 'demo') void refreshData();
      } else {
        setVoiceError('Backend offline: unable to process fallback turn.');
        setVoiceState('error');
      }
    } catch (err) {
      setVoiceError(err instanceof Error ? err.message : 'Fallback turn failed.');
      setVoiceState('error');
    } finally {
      setSendingFallback(false);
    }
  };

  const handleConfirmEscalation = async () => {
    setVoiceState('escalated');
    setHandoffTriggered(true);
    await triggerNewEscalation({
      patientId: voiceSession.patientId,
      patientName: voiceSession.patientName,
      mrn: voiceSession.mrn || 'MRN-UNVERIFIED',
      reason: escalationReason,
      department: escalationDept,
      summary: voiceSession.aiSummary,
      severity: 'Critical',
    });
    setEscalateModalOpen(false);
  };

  const stateBadgeConfig: Record<
    VoiceState,
    { label: string; variant: 'teal' | 'navy' | 'amber' | 'emergency' | 'neutral' }
  > = {
    idle: { label: 'Idle · Ready', variant: 'neutral' },
    connecting: { label: 'Connecting to Gemini Live...', variant: 'amber' },
    listening: { label: 'Listening (Live Mic)', variant: 'teal' },
    processing: { label: 'Processing Tools & Safety', variant: 'amber' },
    speaking: { label: 'AI Speaking (24kHz PCM)', variant: 'navy' },
    interrupted: { label: 'Interrupted (Barge-In)', variant: 'amber' },
    reconnecting: { label: 'Reconnecting Stream', variant: 'amber' },
    escalated: { label: 'Escalated · 112 / Staff Handoff', variant: 'emergency' },
    completed: { label: 'Completed · Saved', variant: 'teal' },
    error: { label: 'Connection / Mic Error', variant: 'emergency' },
  };

  const currentBadge = stateBadgeConfig[voiceSession.state] || stateBadgeConfig.idle;
  const isLiveAudioStreaming =
    callActive && (voiceSession.state === 'listening' || voiceSession.state === 'speaking');

  return (
    <div className="space-y-6">
      <PageHeader
        title="Live AI Receptionist"
        subtitle="Real-time multilingual voice reception (English, Hindi, Kannada) with Gemini Live API & deterministic 112 safety guardrails."
        badge={geminiConfigured ? `Gemini Live · ${geminiModel}` : 'Text Fallback Active (Set GEMINI_API_KEY for Live Audio)'}
        actions={
          <>
            <button
              type="button"
              onClick={() => setEscalateModalOpen(true)}
              className="inline-flex items-center gap-1.5 rounded-lg bg-[#D94848] px-3.5 py-2 text-xs font-semibold text-white shadow-subtle transition-colors hover:bg-red-700"
            >
              <ShieldAlert className="h-4 w-4" />
              Human Handoff / Escalate
            </button>
            {callActive ? (
              <button
                type="button"
                onClick={handleEndCall}
                className="inline-flex items-center gap-1.5 rounded-lg border border-line bg-canvas-surface px-3.5 py-2 text-xs font-semibold text-[#D94848] transition-colors hover:bg-red-50 dark:hover:bg-[#D94848]/10"
              >
                <PhoneOff className="h-4 w-4" />
                End Conversation
              </button>
            ) : (
              <div className="flex items-center gap-2">
                {activeConversationId && (
                  <button
                    type="button"
                    onClick={() => void handleStartLiveVoice(true)}
                    className="inline-flex items-center gap-1.5 rounded-lg border border-line bg-canvas-surface px-3 py-2 text-xs font-semibold text-ink-primary transition-colors hover:bg-canvas-subtle"
                  >
                    New Call
                  </button>
                )}
                <button
                  type="button"
                  onClick={() => void handleStartLiveVoice(false)}
                  className="inline-flex items-center gap-1.5 rounded-lg bg-[#159D98] px-3.5 py-2 text-xs font-semibold text-white transition-colors hover:bg-[#11837F]"
                >
                  <Phone className="h-4 w-4" />
                  {activeConversationId ? 'Resume Live Voice' : 'Start Live Voice Call'}
                </button>
              </div>
            )}
          </>
        }
      />

      {voiceError && (
        <div
          role="alert"
          className="flex flex-wrap items-center justify-between gap-3 rounded-xl border border-[#D94848]/45 bg-red-50/70 px-4 py-3 text-xs text-[#B91C1C] dark:bg-[#D94848]/15 dark:text-red-200"
        >
          <span>
            <strong>Voice Notice:</strong> {voiceError} — Optional text input below shares this exact conversation while audio is offline.
          </span>
          <button
            type="button"
            onClick={() => void handleStartLiveVoice(false)}
            className="inline-flex items-center gap-1 rounded-md border border-[#D94848]/40 bg-white/80 px-2.5 py-1 text-[11px] font-semibold text-[#B91C1C]"
          >
            <RefreshCw className="h-3 w-3" />
            Retry Live Voice
          </button>
        </div>
      )}

      {/* Main Split Grid */}
      <div className="grid gap-5 xl:grid-cols-12">
        {/* Left: Voice Stage & Waveform + Controls + Live Transcript */}
        <div className="space-y-5 xl:col-span-8">
          <div className="relative overflow-hidden rounded-2xl border border-line bg-[#142C45] p-6 text-white shadow-elevated">
            <div className="flex flex-wrap items-center justify-between gap-3">
              <div className="flex items-center gap-3">
                <div className="flex h-10 w-10 items-center justify-center rounded-xl bg-white/10 text-[#5EEAD4]">
                  <Radio className="h-5 w-5" />
                </div>
                <div>
                  <div className="flex flex-wrap items-center gap-2">
                    <span className="font-mono text-xs font-bold text-slate-200">
                      {voiceSession.sessionId}
                    </span>
                    <Badge variant={currentBadge.variant} dot>
                      {currentBadge.label}
                    </Badge>
                    {handoffTriggered && (
                      <Badge variant="emergency" dot>
                        Human Handoff Active
                      </Badge>
                    )}
                  </div>
                  <p className="mt-1 flex flex-wrap items-center gap-3 text-xs text-slate-300">
                    <span className="inline-flex items-center gap-1">
                      {callActive ? (
                        <Wifi className="h-3.5 w-3.5 text-[#5EEAD4]" />
                      ) : (
                        <WifiOff className="h-3.5 w-3.5 text-slate-400" />
                      )}
                      {callActive
                        ? 'Live WebSocket Connected'
                        : geminiConfigured
                        ? 'WebSocket Standby (Gemini Ready)'
                        : 'Live Audio Off (Text Fallback Mode)'}
                    </span>
                    <span>·</span>
                    <span>
                      Mic Permission:{' '}
                      <strong className="capitalize text-white">{micPermission}</strong>
                    </span>
                  </p>
                </div>
              </div>

              <div className="text-right">
                <p className="text-[10px] uppercase tracking-wider text-slate-400">Duration</p>
                <p className="font-mono text-lg font-bold text-white tabular-nums-clinical">
                  {formatDuration(voiceSession.durationSeconds)}
                </p>
              </div>
            </div>

            {/* Real Audio-Driven Voice Waveform (Flat when disconnected — no fake animation) */}
            <div className="my-7 flex h-32 flex-col items-center justify-center rounded-xl border border-white/10 bg-[#0E1F31]/65 px-4">
              <div className="flex h-20 w-full items-center justify-center gap-1.5">
                {BARS.map((bar) => {
                  const centerDist = Math.abs(bar - BARS.length / 2) / (BARS.length / 2);
                  const energy = isLiveAudioStreaming && !micMuted ? Math.max(0.08, audioLevel) : 0;
                  const pct =
                    energy > 0
                      ? Math.min(96, Math.max(10, Math.round((1 - centerDist * 0.55) * energy * 100)))
                      : 8;

                  return (
                    <div
                      key={bar}
                      style={{ height: `${pct}%` }}
                      className={`w-1.5 rounded-full transition-all duration-75 ${
                        voiceSession.state === 'escalated'
                          ? 'bg-[#D94848]'
                          : voiceSession.state === 'speaking'
                          ? 'bg-[#5EEAD4]'
                          : isLiveAudioStreaming
                          ? 'bg-[#159D98]'
                          : 'bg-slate-600/50'
                      }`}
                    />
                  );
                })}
              </div>
              <p className="mt-2 text-[10px] font-medium text-slate-400">
                {isLiveAudioStreaming
                  ? micMuted
                    ? 'Microphone muted — audio stream paused'
                    : `Live Audio RMS Level: ${Math.round(audioLevel * 100)}%`
                  : 'Audio waveform inactive while live voice stream is disconnected'}
              </p>
            </div>

            {/* Mic, Language Selector & Audio Controls */}
            <div className="flex flex-wrap items-center justify-between gap-3 border-t border-white/10 pt-4">
              <div className="flex flex-wrap items-center gap-2">
                <button
                  type="button"
                  onClick={handleToggleMute}
                  disabled={!callActive}
                  className={`inline-flex items-center gap-2 rounded-lg px-3.5 py-2 text-xs font-semibold transition-colors ${
                    micMuted
                      ? 'bg-[#D94848] text-white'
                      : 'bg-white/10 text-white hover:bg-white/20'
                  } disabled:opacity-40`}
                >
                  {micMuted ? <MicOff className="h-4 w-4" /> : <Mic className="h-4 w-4" />}
                  {micMuted ? 'Unmute Mic' : 'Mute Mic'}
                </button>

                <div className="flex items-center gap-1.5 rounded-lg bg-white/10 px-2.5 py-1.5 text-xs">
                  <Globe2 className="h-3.5 w-3.5 text-[#5EEAD4]" />
                  <select
                    value={selectedLanguage}
                    onChange={(e) => {
                      const nextLang = e.target.value;
                      setSelectedLanguage(nextLang);
                      clientRef.current?.setLanguage(nextLang);
                    }}
                    aria-label="Conversation language"
                    className="bg-transparent text-xs font-semibold text-white focus:outline-none"
                  >
                    <option value="Auto-Detect" className="text-slate-900">
                      Auto-Detect (EN / HI / KN)
                    </option>
                    <option value="English" className="text-slate-900">
                      English
                    </option>
                    <option value="Hindi" className="text-slate-900">
                      Hindi (हिन्दी)
                    </option>
                    <option value="Kannada" className="text-slate-900">
                      Kannada (ಕನ್ನಡ)
                    </option>
                  </select>
                </div>
              </div>

              <div className="flex items-center gap-2 text-xs text-slate-300">
                <Volume2 className="h-4 w-4 text-[#5EEAD4]" />
                <span>16kHz PCM In · 24kHz PCM Out</span>
              </div>
            </div>
          </div>

          {/* Suggested Real Doctor Matches (from Smart Phonetic/Fuzzy Voice Recognition) */}
          {Array.isArray(voiceSession.collectedInfo?.suggested_doctors) &&
            (voiceSession.collectedInfo?.suggested_doctors as Array<{ doctor_name: string; department_name?: string; confidence?: number }>).length > 0 && (
              <div className="surface-card rounded-xl border border-[#159D98]/40 bg-[#E7F5F2]/40 p-4 dark:bg-[#159D98]/10">
                <p className="text-xs font-bold text-ink-primary">
                  Suggested Real Hospital Doctors (Confirm Verbally or Click)
                </p>
                <div className="mt-2 flex flex-wrap gap-2">
                  {(
                    voiceSession.collectedInfo?.suggested_doctors as Array<{
                      doctor_name: string;
                      department_name?: string;
                    }>
                  ).map((doc) => (
                    <button
                      key={doc.doctor_name}
                      type="button"
                      onClick={() =>
                        void submitUtterance(
                          `Yes, I confirm ${doc.doctor_name}${doc.department_name ? ` from ${doc.department_name}` : ''}.`
                        )
                      }
                      className="inline-flex items-center gap-1.5 rounded-lg border border-[#159D98]/50 bg-canvas-surface px-3 py-1.5 text-xs font-semibold text-ink-primary transition-colors hover:bg-[#159D98] hover:text-white"
                    >
                      <CheckCircle2 className="h-3.5 w-3.5 text-[#159D98]" />
                      {doc.doctor_name}
                      {doc.department_name && (
                        <span className="text-[10px] opacity-75">· {doc.department_name}</span>
                      )}
                    </button>
                  ))}
                </div>
              </div>
            )}

          {/* Optional Text Input (Shares Unified Voice Conversation) */}
          <div className="surface-card rounded-xl p-4">
            <div className="flex flex-wrap items-center justify-between gap-2 pb-3">
              <div>
                <p className="text-xs font-bold text-ink-primary">
                  {callActive
                    ? 'Send Text Alongside Live Voice Session'
                    : 'Text Receptionist Fallback (Persists to Backend & Supabase)'}
                </p>
                <p className="text-[11px] text-ink-secondary">
                  Executes real backend RAG, availability lookup, and deterministic 112 safety checks in English, Hindi, or Kannada.
                </p>
              </div>
              <div className="flex flex-wrap gap-1.5">
                {FALLBACK_QUICK_PROMPTS.map((qp) => (
                  <button
                    key={qp.id}
                    type="button"
                    disabled={sendingFallback}
                    onClick={() => void submitUtterance(qp.text)}
                    className={`rounded-lg border px-2.5 py-1.5 text-[11px] font-semibold transition-colors ${
                      qp.id === 'emg-112'
                        ? 'border-[#D94848]/40 bg-red-50 text-[#B91C1C] hover:bg-red-100 dark:bg-[#D94848]/15 dark:text-red-300'
                        : 'border-line bg-canvas-subtle/60 text-ink-primary hover:bg-canvas-subtle'
                    }`}
                  >
                    {qp.label}
                  </button>
                ))}
              </div>
            </div>

            <form
              onSubmit={(e) => {
                e.preventDefault();
                void submitUtterance(customUtterance);
              }}
              className="flex gap-2"
            >
              <input
                type="text"
                value={customUtterance}
                onChange={(e) => setCustomUtterance(e.target.value)}
                placeholder="Type in English, हिन्दी, or ಕನ್ನಡ (e.g., 'I want to book an appointment' or 'सीने में दर्द है')..."
                className="h-9 flex-1 rounded-lg border border-line bg-canvas px-3 text-xs text-ink-primary placeholder:text-ink-muted focus:border-[#159D98] focus:outline-none"
              />
              <button
                type="submit"
                disabled={sendingFallback}
                className="rounded-lg bg-[#142C45] px-4 py-2 text-xs font-semibold text-white transition-colors hover:bg-[#203D58] disabled:opacity-50"
              >
                {sendingFallback ? 'Processing...' : 'Send Turn'}
              </button>
            </form>
          </div>

          {/* Live Transcription Stream */}
          <div className="surface-card rounded-xl p-5">
            <div className="flex items-center justify-between border-b border-line pb-3">
              <div className="flex items-center gap-2">
                <Sparkles className="h-4 w-4 text-[#159D98]" />
                <h2 className="font-display text-sm font-bold text-ink-primary">
                  Live Multilingual Transcript
                </h2>
              </div>
              <Badge variant="neutral">Persisted in Supabase</Badge>
            </div>

            <div className="mt-4 max-h-80 space-y-2.5 overflow-y-auto pr-1">
              {voiceSession.transcript.map((turn) => (
                <div
                  key={turn.id}
                  className={`rounded-lg border p-3 text-xs ${
                    turn.speaker === 'system'
                      ? 'border-line bg-canvas-subtle/50 font-mono text-[11px] text-ink-secondary'
                      : turn.speaker === 'ai'
                      ? 'border-[#BDE5DF] bg-[#E7F5F2]/60 dark:border-[#159D98]/30 dark:bg-[#159D98]/10'
                      : 'border-line bg-canvas-surface'
                  }`}
                >
                  <div className="flex items-center justify-between gap-2">
                    <span
                      className={`font-bold uppercase tracking-wider text-[10px] ${
                        turn.speaker === 'ai'
                          ? 'text-[#0E7470] dark:text-[#5EEAD4]'
                          : turn.speaker === 'patient'
                          ? 'text-[#142C45] dark:text-sky-300'
                          : 'text-ink-muted'
                      }`}
                    >
                      {turn.speaker === 'ai'
                        ? 'MediFlow AI Receptionist'
                        : turn.speaker === 'patient'
                        ? `Caller · ${voiceSession.patientName}`
                        : 'System Telemetry'}
                    </span>
                    <span className="font-mono text-[10px] text-ink-muted">{turn.timestamp}</span>
                  </div>
                  <p className="mt-1 leading-relaxed text-ink-primary">{turn.text}</p>
                </div>
              ))}
            </div>
          </div>
        </div>

        {/* Right: Identity, Journey Stage, Summary, Tool Activity */}
        <div className="space-y-5 xl:col-span-4">
          <div className="surface-card rounded-xl p-5">
            <div className="flex items-center justify-between border-b border-line pb-3">
              <div className="flex items-center gap-2">
                <UserCheck className="h-4 w-4 text-[#159D98]" />
                <h2 className="font-display text-sm font-bold text-ink-primary">
                  Caller Identity &amp; Journey
                </h2>
              </div>
              <Badge
                variant={voiceSession.verificationStatus === 'Verified' ? 'teal' : 'amber'}
                dot
              >
                {voiceSession.patientId ? 'Verified' : 'Unverified Caller'}
              </Badge>
            </div>

            <dl className="mt-4 space-y-3 text-xs">
              <div className="flex items-center justify-between">
                <dt className="text-ink-secondary">Patient Name</dt>
                <dd className="font-semibold text-ink-primary">
                  {voiceSession.patientId ? voiceSession.patientName : 'Anonymous Caller'}
                </dd>
              </div>
              <div className="flex items-center justify-between">
                <dt className="text-ink-secondary">Medical Record #</dt>
                <dd className="font-mono font-semibold text-ink-primary">
                  {voiceSession.patientId ? voiceSession.mrn : 'Pending Verification'}
                </dd>
              </div>
              <div className="flex items-center justify-between">
                <dt className="text-ink-secondary">Detected Language</dt>
                <dd className="inline-flex items-center gap-1 font-semibold text-ink-primary">
                  <Globe2 className="h-3.5 w-3.5 text-[#159D98]" />
                  {voiceSession.detectedLanguage}
                </dd>
              </div>
              <div className="flex items-center justify-between">
                <dt className="text-ink-secondary">Conversation Step</dt>
                <dd className="rounded bg-canvas-subtle px-2 py-0.5 font-mono text-[11px] font-semibold capitalize text-ink-primary">
                  {(voiceSession.conversationState || 'greeting').replace(/_/g, ' ')}
                </dd>
              </div>
              <div className="flex items-center justify-between">
                <dt className="text-ink-secondary">Journey Stage</dt>
                <dd className="inline-flex items-center gap-1 font-semibold text-[#159D98]">
                  <Activity className="h-3.5 w-3.5" />
                  {currentJourneyStage}
                </dd>
              </div>
              <div className="border-t border-line pt-3">
                <dt className="text-ink-secondary">Classified Intent</dt>
                <dd className="mt-1 font-semibold text-ink-primary">{voiceSession.intent}</dd>
              </div>
              {voiceSession.collectedInfo && Object.keys(voiceSession.collectedInfo).length > 0 && (
                <div className="border-t border-line pt-3">
                  <dt className="text-ink-secondary">Retained Call Context</dt>
                  <dd className="mt-1 space-y-1 text-[11px] text-ink-primary">
                    {typeof voiceSession.collectedInfo.department === 'string' && (
                      <div>Department: <strong>{voiceSession.collectedInfo.department}</strong></div>
                    )}
                    {typeof voiceSession.collectedInfo.doctor === 'string' && (
                      <div>Doctor: <strong>{voiceSession.collectedInfo.doctor}</strong></div>
                    )}
                    {typeof voiceSession.collectedInfo.appointment_date === 'string' && (
                      <div>
                        Slot: <strong>{voiceSession.collectedInfo.appointment_date}</strong>
                        {typeof voiceSession.collectedInfo.appointment_time === 'string' &&
                          ` at ${voiceSession.collectedInfo.appointment_time}`}
                      </div>
                    )}
                    {typeof voiceSession.collectedInfo.booking_id === 'string' && (
                      <div className="font-mono text-[#159D98]">
                        Booking ID: <strong>{voiceSession.collectedInfo.booking_id}</strong>
                      </div>
                    )}
                  </dd>
                </div>
              )}
            </dl>
          </div>

          <div className="surface-card rounded-xl p-5">
            <div className="flex items-center justify-between border-b border-line pb-3">
              <div className="flex items-center gap-2">
                <ShieldCheck className="h-4 w-4 text-[#159D98]" />
                <h2 className="font-display text-sm font-bold text-ink-primary">
                  Session Summary &amp; Handoff
                </h2>
              </div>
              {handoffTriggered && <Badge variant="emergency">Escalated</Badge>}
            </div>
            <p className="mt-3 text-xs leading-relaxed text-ink-secondary">
              {voiceSession.aiSummary}
            </p>
          </div>

          <div className="surface-card rounded-xl p-5">
            <div className="flex items-center justify-between border-b border-line pb-3">
              <div className="flex items-center gap-2">
                <Cpu className="h-4 w-4 text-[#159D98]" />
                <h2 className="font-display text-sm font-bold text-ink-primary">
                  Backend Tool Executions
                </h2>
              </div>
              <span className="text-[11px] font-medium text-ink-secondary">
                {voiceSession.toolEvents.length} calls
              </span>
            </div>

            <div className="mt-3 space-y-2.5">
              {voiceSession.toolEvents.length === 0 ? (
                <p className="py-4 text-center text-xs text-ink-secondary">
                  No backend tools invoked yet in this session.
                </p>
              ) : (
                voiceSession.toolEvents.map((tool) => (
                  <div
                    key={tool.id}
                    className={`rounded-lg border p-3 text-xs ${
                      tool.status === 'flagged'
                        ? 'border-[#D94848]/40 bg-red-50/60 dark:bg-[#D94848]/10'
                        : 'border-line bg-canvas-subtle/40'
                    }`}
                  >
                    <div className="flex items-center justify-between gap-2">
                      <span className="inline-flex items-center gap-1.5 font-mono text-[11px] font-bold text-ink-primary">
                        {tool.status === 'flagged' ? (
                          <AlertOctagon className="h-3.5 w-3.5 text-[#D94848]" />
                        ) : (
                          <CheckCircle2 className="h-3.5 w-3.5 text-[#159D98]" />
                        )}
                        {tool.toolName}()
                      </span>
                      <span className="font-mono text-[10px] text-ink-muted">
                        {tool.latencyMs}ms
                      </span>
                    </div>
                    <p className="mt-1 text-[11px] text-ink-secondary">{tool.payloadSummary}</p>
                  </div>
                ))
              )}
            </div>
          </div>
        </div>
      </div>

      {/* Manual Escalation / Human Handoff Modal */}
      <Modal
        open={escalateModalOpen}
        onClose={() => setEscalateModalOpen(false)}
        title="Escalate Session to Human Staff"
        subtitle="Creates a structured handoff record in the Emergency Escalation Centre."
        footer={
          <>
            <button
              type="button"
              onClick={() => setEscalateModalOpen(false)}
              className="rounded-lg border border-line bg-canvas-surface px-4 py-2 text-xs font-semibold text-ink-primary hover:bg-canvas-subtle"
            >
              Cancel
            </button>
            <button
              type="button"
              onClick={() => void handleConfirmEscalation()}
              className="rounded-lg bg-[#D94848] px-4 py-2 text-xs font-semibold text-white hover:bg-red-700"
            >
              Confirm Staff Handoff
            </button>
          </>
        }
      >
        <div className="space-y-4 text-xs">
          <div>
            <label className="block font-semibold text-ink-primary">Target Department</label>
            <select
              value={escalationDept}
              onChange={(e) => setEscalationDept(e.target.value)}
              className="mt-1.5 h-9 w-full rounded-lg border border-line bg-canvas px-3 text-xs text-ink-primary focus:border-[#159D98] focus:outline-none"
            >
              <option>Cardiology / ED Triage</option>
              <option>Pulmonology / ED Triage</option>
              <option>Pediatrics Triage</option>
              <option>Reception Supervisor Pool</option>
            </select>
          </div>
          <div>
            <label className="block font-semibold text-ink-primary">Handoff Reason</label>
            <textarea
              rows={3}
              value={escalationReason}
              onChange={(e) => setEscalationReason(e.target.value)}
              className="mt-1.5 w-full rounded-lg border border-line bg-canvas p-3 text-xs text-ink-primary focus:border-[#159D98] focus:outline-none"
            />
          </div>
          <button
            type="button"
            onClick={async () => {
              await handleConfirmEscalation();
              navigate('/app/escalations');
            }}
            className="text-xs font-semibold text-[#159D98] hover:underline"
          >
            Confirm and open Emergency Escalation Centre →
          </button>
        </div>
      </Modal>
    </div>
  );
};
