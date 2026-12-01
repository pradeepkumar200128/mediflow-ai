/**
 * MediFlow AI — Real-Time Browser WebAudio + Gemini Live WebSocket Client
 *
 * - Captures microphone audio via navigator.mediaDevices.getUserMedia
 * - Downsamples input to 16kHz 16-bit PCM little-endian for Gemini Live API
 * - Plays incoming 24kHz 16-bit PCM little-endian chunks seamlessly
 * - Supports instant barge-in audio buffer flush on 'interrupted'
 * - Emits genuine RMS audio levels (no fake waveform simulation when disconnected)
 */

import { supabaseService } from '@/services/supabaseService';

export type MicPermissionState = 'unknown' | 'granted' | 'denied' | 'unavailable';

export interface ConversationStatePayload {
  conversation_state: string;
  patient_type?: string | null;
  detected_intent?: string;
  language?: string;
  verified_patient_id?: string | null;
  verified_patient_name?: string | null;
  verified_mrn?: string | null;
  collected_info?: Record<string, unknown>;
  completed_actions?: string[];
}

export interface VoiceClientCallbacks {
  onStateChange: (state: string) => void;
  onSessionStarted: (conversationId: string, model: string, resumed?: boolean) => void;
  onConversationState?: (payload: ConversationStatePayload) => void;
  onTranscript: (
    speaker: 'patient' | 'ai',
    text: string,
    meta?: { language?: string; intent?: string; turnId?: string; isPartial?: boolean }
  ) => void;
  onToolCall: (name: string, args: Record<string, unknown>) => void;
  onToolResult: (payload: {
    name: string;
    result: Record<string, unknown>;
    patient_id?: string;
    patient_name?: string;
    mrn?: string;
  }) => void;
  onEscalation: (payload: { directive: string; escalation?: Record<string, unknown> }) => void;
  onAudioLevel: (level: number) => void;
  onError: (code: string, message: string) => void;
  onClose: () => void;
}

function downsampleTo16kPcm(input: Float32Array, inputSampleRate: number): Int16Array {
  const targetRate = 16000;
  if (inputSampleRate === targetRate) {
    const out = new Int16Array(input.length);
    for (let i = 0; i < input.length; i++) {
      const s = Math.max(-1, Math.min(1, input[i]));
      out[i] = s < 0 ? s * 0x8000 : s * 0x7fff;
    }
    return out;
  }
  const ratio = inputSampleRate / targetRate;
  const newLen = Math.floor(input.length / ratio);
  const result = new Int16Array(newLen);
  let offsetResult = 0;
  let offsetBuffer = 0;
  while (offsetResult < result.length) {
    const nextOffsetBuffer = Math.round((offsetResult + 1) * ratio);
    let accum = 0;
    let count = 0;
    for (let i = offsetBuffer; i < nextOffsetBuffer && i < input.length; i++) {
      accum += input[i];
      count++;
    }
    const avg = count > 0 ? accum / count : 0;
    const s = Math.max(-1, Math.min(1, avg));
    result[offsetResult] = s < 0 ? s * 0x8000 : s * 0x7fff;
    offsetResult++;
    offsetBuffer = nextOffsetBuffer;
  }
  return result;
}

function int16ToBase64(pcm: Int16Array): string {
  const bytes = new Uint8Array(pcm.buffer);
  let binary = '';
  for (let i = 0; i < bytes.byteLength; i++) {
    binary += String.fromCharCode(bytes[i]);
  }
  return btoa(binary);
}

function base64PcmToFloat32(b64: string): Float32Array {
  const bin = atob(b64);
  const bytes = new Uint8Array(bin.length);
  for (let i = 0; i < bin.length; i++) {
    bytes[i] = bin.charCodeAt(i);
  }
  const int16 = new Int16Array(bytes.buffer);
  const float32 = new Float32Array(int16.length);
  for (let i = 0; i < int16.length; i++) {
    float32[i] = int16[i] / 32768;
  }
  return float32;
}

export async function checkMicPermission(): Promise<MicPermissionState> {
  if (typeof navigator === 'undefined' || !navigator.mediaDevices?.getUserMedia) {
    return 'unavailable';
  }
  try {
    if (navigator.permissions?.query) {
      const status = await navigator.permissions.query({ name: 'microphone' as PermissionName });
      if (status.state === 'granted' || status.state === 'denied') {
        return status.state;
      }
    }
  } catch {
    // Safari / some browsers don't support microphone permission query
  }
  return 'unknown';
}

export class GeminiLiveVoiceClient {
  private ws: WebSocket | null = null;
  private stream: MediaStream | null = null;
  private captureCtx: AudioContext | null = null;
  private playbackCtx: AudioContext | null = null;
  private sourceNode: MediaStreamAudioSourceNode | null = null;
  private workletNode: AudioWorkletNode | null = null;
  private workletUrl: string | null = null;
  private processor: ScriptProcessorNode | null = null;
  private monitorGain: GainNode | null = null;
  private nextPlayTime = 0;
  private activeSources: AudioBufferSourceNode[] = [];
  private muted = false;
  private pendingListeningAfterPlayback = false;
  private manualDisconnect = false;
  private wsBaseUrl = '';
  private language = 'Auto-Detect';
  private conversationId: string | null = null;
  private reconnectAttempts = 0;
  private reconnectTimer: number | null = null;
  private sessionNonce = 0;
  private callbacks: VoiceClientCallbacks;

  constructor(callbacks: VoiceClientCallbacks) {
    this.callbacks = callbacks;
  }

  public setMuted(muted: boolean) {
    this.muted = muted;
    if (muted) this.callbacks.onAudioLevel(0);
  }

  public setLanguage(language: string) {
    this.language = language;
    if (this.ws && this.ws.readyState === WebSocket.OPEN) {
      this.ws.send(JSON.stringify({ type: 'language', language }));
    }
  }

  public isConnected(): boolean {
    return this.ws !== null && this.ws.readyState === WebSocket.OPEN;
  }

  public async connect(wsUrl: string, language: string, conversationId?: string): Promise<void> {
    // Prevent duplicate concurrent streams / WebSockets
    if (this.ws || this.stream) {
      this.disconnect();
    }
    this.sessionNonce += 1;
    this.manualDisconnect = false;
    this.wsBaseUrl = wsUrl;
    this.language = language;
    this.conversationId = conversationId || null;
    this.reconnectAttempts = 0;
    this.callbacks.onStateChange('connecting');

    // 1. Request microphone access first so permission denial is caught cleanly
    if (!navigator.mediaDevices?.getUserMedia) {
      throw new Error('NO_MICROPHONE_API: Browser does not support microphone capture.');
    }

    try {
      this.stream = await navigator.mediaDevices.getUserMedia({
        audio: {
          channelCount: 1,
          echoCancellation: true,
          noiseSuppression: true,
          autoGainControl: true,
        },
      });
    } catch (err) {
      const name = err instanceof DOMException ? err.name : '';
      if (name === 'NotAllowedError' || name === 'PermissionDeniedError') {
        throw new Error('MIC_PERMISSION_DENIED: Microphone permission was denied by user or browser.');
      }
      if (name === 'NotFoundError' || name === 'DevicesNotFoundError') {
        throw new Error('MIC_NOT_FOUND: No microphone hardware was detected.');
      }
      throw new Error(`MIC_ERROR: ${err instanceof Error ? err.message : String(err)}`);
    }

    // Initialize capture & playback AudioContexts inside the user-gesture call stack
    await this.prepareAudioContexts();
    await this.openWebSocket(false, this.sessionNonce);
  }

  private async prepareAudioContexts(): Promise<void> {
    const AudioCtx =
      window.AudioContext ||
      (window as unknown as { webkitAudioContext: typeof AudioContext }).webkitAudioContext;
    if (!this.captureCtx || this.captureCtx.state === 'closed') {
      this.captureCtx = new AudioCtx();
    }
    if (this.captureCtx.state === 'suspended') {
      await this.captureCtx.resume();
    }
    if (!this.playbackCtx || this.playbackCtx.state === 'closed') {
      this.playbackCtx = new AudioCtx({ sampleRate: 24000 });
      this.nextPlayTime = this.playbackCtx.currentTime;
    }
    if (this.playbackCtx.state === 'suspended') {
      await this.playbackCtx.resume();
    }
  }

  private async openWebSocket(isReconnect: boolean, nonce: number): Promise<void> {
    if (nonce !== this.sessionNonce) return;
    const sep = this.wsBaseUrl.includes('?') ? '&' : '?';
    let fullUrl = `${this.wsBaseUrl}${sep}language=${encodeURIComponent(this.language)}`;
    if (this.conversationId) {
      fullUrl += `&conversation_id=${encodeURIComponent(this.conversationId)}`;
    }

    await new Promise<void>((resolve, reject) => {
      const ws = new WebSocket(fullUrl);
      this.ws = ws;
      let settled = false;

      ws.onopen = async () => {
        if (nonce !== this.sessionNonce) {
          try {
            ws.close(1000, 'Superseded by newer session');
          } catch {
            // ignore
          }
          return;
        }
        this.reconnectAttempts = 0;
        try {
          const token = await supabaseService.getAccessToken();
          if (ws.readyState === WebSocket.OPEN) {
            if (token) {
              ws.send(JSON.stringify({ type: 'auth', token }));
            } else {
              ws.send(JSON.stringify({ type: 'auth', mode: 'patient' }));
            }
          }
        } catch {
          if (ws.readyState === WebSocket.OPEN) {
            ws.send(JSON.stringify({ type: 'auth', mode: 'patient' }));
          }
        }
        await this.startAudioCapture();
        settled = true;
        resolve();
      };

      ws.onerror = () => {
        if (nonce !== this.sessionNonce) return;
        if (!settled) {
          settled = true;
          reject(new Error('WS_CONNECT_FAILED: Could not connect to voice server WebSocket.'));
        }
      };

      ws.onmessage = (ev) => {
        if (nonce !== this.sessionNonce) return;
        try {
          const msg = JSON.parse(String(ev.data)) as Record<string, unknown>;
          const type = msg.type;
          if (type === 'session_started') {
            this.conversationId = String(msg.conversation_id || '');
            this.callbacks.onSessionStarted(
              this.conversationId,
              String(msg.model || ''),
              Boolean(msg.resumed)
            );
          } else if (type === 'conversation_state') {
            this.callbacks.onConversationState?.(msg as unknown as ConversationStatePayload);
          } else if (type === 'state') {
            const st = String(msg.state || 'listening');
            if (st === 'interrupted') {
              this.pendingListeningAfterPlayback = false;
              this.clearPlaybackQueue();
              this.callbacks.onStateChange(st);
            } else if (st === 'listening' && this.activeSources.length > 0) {
              this.pendingListeningAfterPlayback = true;
            } else {
              this.pendingListeningAfterPlayback = false;
              this.callbacks.onStateChange(st);
            }
          } else if (type === 'transcript') {
            this.callbacks.onTranscript(
              msg.speaker === 'patient' ? 'patient' : 'ai',
              String(msg.text || ''),
              {
                language: msg.language ? String(msg.language) : undefined,
                intent: msg.intent ? String(msg.intent) : undefined,
                turnId: msg.turn_id ? String(msg.turn_id) : undefined,
                isPartial: typeof msg.is_partial === 'boolean' ? msg.is_partial : false,
              }
            );
          } else if (type === 'tool_call') {
            this.callbacks.onToolCall(
              String(msg.name || ''),
              (msg.args as Record<string, unknown>) || {}
            );
          } else if (type === 'tool_result') {
            this.callbacks.onToolResult({
              name: String(msg.name || ''),
              result: (msg.result as Record<string, unknown>) || {},
              patient_id: msg.patient_id ? String(msg.patient_id) : undefined,
              patient_name: msg.patient_name ? String(msg.patient_name) : undefined,
              mrn: msg.mrn ? String(msg.mrn) : undefined,
            });
          } else if (type === 'audio') {
            this.pendingListeningAfterPlayback = false;
            this.callbacks.onStateChange('speaking');
            void this.scheduleAudioChunk(String(msg.data || ''), Number(msg.sampleRate || 24000));
          } else if (type === 'escalation') {
            this.pendingListeningAfterPlayback = false;
            this.clearPlaybackQueue();
            this.callbacks.onEscalation({
              directive: String(msg.directive || ''),
              escalation: msg.escalation as Record<string, unknown> | undefined,
            });
          } else if (type === 'error') {
            this.callbacks.onError(String(msg.code || 'VOICE_ERROR'), String(msg.message || 'Voice error'));
          }
        } catch {
          // ignore malformed frames
        }
      };

      ws.onclose = (ev) => {
        if (nonce !== this.sessionNonce) return;
        if (!this.manualDisconnect && ev.code !== 1000 && this.reconnectAttempts < 2 && this.stream) {
          this.reconnectAttempts += 1;
          this.callbacks.onStateChange('reconnecting');
          this.reconnectTimer = window.setTimeout(() => {
            void this.openWebSocket(true, nonce).catch(() => {
              this.cleanupAudio();
              this.callbacks.onError(
                'WS_RECONNECT_FAILED',
                'Live audio WebSocket disconnected. Click Retry Live Voice to resume the same conversation.'
              );
              this.callbacks.onClose();
            });
          }, 900);
          if (!isReconnect && !settled) {
            settled = true;
            reject(new Error('WS_CLOSED_EARLY: Voice session closed before ready.'));
          }
          return;
        }
        this.cleanupAudio();
        this.callbacks.onClose();
      };
    });
  }

  public sendText(text: string) {
    if (this.ws && this.ws.readyState === WebSocket.OPEN) {
      this.ws.send(JSON.stringify({ type: 'text', text }));
    }
  }

  public disconnect() {
    this.manualDisconnect = true;
    if (this.reconnectTimer !== null) {
      window.clearTimeout(this.reconnectTimer);
      this.reconnectTimer = null;
    }
    try {
      if (this.ws && this.ws.readyState === WebSocket.OPEN) {
        this.ws.send(JSON.stringify({ type: 'end' }));
      }
      this.ws?.close(1000, 'Client ended session');
    } catch {
      // ignore
    }
    this.ws = null;
    this.cleanupAudio();
  }

  private handleCapturedFloatFrame(input: Float32Array) {
    if (!this.ws || this.ws.readyState !== WebSocket.OPEN || this.muted) {
      if (this.activeSources.length === 0) {
        this.callbacks.onAudioLevel(0);
      }
      return;
    }
    let sum = 0;
    for (let i = 0; i < input.length; i++) {
      sum += input[i] * input[i];
    }
    const rms = Math.min(1, Math.sqrt(sum / Math.max(1, input.length)) * 4.5);
    if (this.activeSources.length === 0 || rms > 0.08) {
      this.callbacks.onAudioLevel(rms);
    }

    const pcm16 = downsampleTo16kPcm(input, this.captureCtx?.sampleRate || 48000);
    if (pcm16.length > 0) {
      const b64 = int16ToBase64(pcm16);
      this.ws.send(JSON.stringify({ type: 'audio', data: b64 }));
    }
  }

  private async startAudioCapture() {
    if (!this.stream || this.workletNode || this.processor) return;
    await this.prepareAudioContexts();
    if (!this.captureCtx) return;

    this.sourceNode = this.captureCtx.createMediaStreamSource(this.stream);
    this.monitorGain = this.captureCtx.createGain();
    this.monitorGain.gain.value = 0;

    if (typeof AudioWorkletNode !== 'undefined' && this.captureCtx.audioWorklet) {
      try {
        const workletCode = `
          class MediFlowPcmCaptureProcessor extends AudioWorkletProcessor {
            constructor() {
              super();
              this._buf = new Float32Array(2048);
              this._pos = 0;
            }
            process(inputs) {
              const input = inputs[0] && inputs[0][0];
              if (!input) return true;
              for (let i = 0; i < input.length; i++) {
                this._buf[this._pos++] = input[i];
                if (this._pos >= this._buf.length) {
                  this.port.postMessage(this._buf.slice());
                  this._pos = 0;
                }
              }
              return true;
            }
          }
          registerProcessor('mediflow-pcm-capture', MediFlowPcmCaptureProcessor);
        `;
        const blob = new Blob([workletCode], { type: 'application/javascript' });
        this.workletUrl = URL.createObjectURL(blob);
        await this.captureCtx.audioWorklet.addModule(this.workletUrl);
        this.workletNode = new AudioWorkletNode(this.captureCtx, 'mediflow-pcm-capture');
        this.workletNode.port.onmessage = (ev) => {
          this.handleCapturedFloatFrame(ev.data as Float32Array);
        };
        this.sourceNode.connect(this.workletNode);
        this.workletNode.connect(this.monitorGain);
        this.monitorGain.connect(this.captureCtx.destination);
        return;
      } catch {
        if (this.workletUrl) {
          URL.revokeObjectURL(this.workletUrl);
          this.workletUrl = null;
        }
        this.workletNode = null;
      }
    }

    // ScriptProcessorNode fallback for environments without AudioWorklet
    this.processor = this.captureCtx.createScriptProcessor(4096, 1, 1);
    this.processor.onaudioprocess = (event) => {
      this.handleCapturedFloatFrame(event.inputBuffer.getChannelData(0));
    };
    this.sourceNode.connect(this.processor);
    this.processor.connect(this.monitorGain);
    this.monitorGain.connect(this.captureCtx.destination);
  }

  private async scheduleAudioChunk(b64: string, sampleRate: number) {
    if (!b64) return;
    const AudioCtx =
      window.AudioContext ||
      (window as unknown as { webkitAudioContext: typeof AudioContext }).webkitAudioContext;
    if (!this.playbackCtx || this.playbackCtx.state === 'closed') {
      this.playbackCtx = new AudioCtx({ sampleRate });
      this.nextPlayTime = this.playbackCtx.currentTime;
    }
    if (this.playbackCtx.state === 'suspended') {
      await this.playbackCtx.resume();
    }
    const float32 = base64PcmToFloat32(b64);
    let sum = 0;
    for (let i = 0; i < float32.length; i++) {
      sum += float32[i] * float32[i];
    }
    this.callbacks.onAudioLevel(Math.min(1, Math.sqrt(sum / Math.max(1, float32.length)) * 4.2));

    const buffer = this.playbackCtx.createBuffer(1, float32.length, sampleRate);
    buffer.getChannelData(0).set(float32);
    const src = this.playbackCtx.createBufferSource();
    src.buffer = buffer;
    src.connect(this.playbackCtx.destination);

    const startAt = Math.max(this.playbackCtx.currentTime + 0.015, this.nextPlayTime);
    src.start(startAt);
    this.nextPlayTime = startAt + buffer.duration;
    this.activeSources.push(src);
    src.onended = () => {
      this.activeSources = this.activeSources.filter((s) => s !== src);
      if (this.activeSources.length === 0) {
        this.callbacks.onAudioLevel(0);
        if (this.pendingListeningAfterPlayback) {
          this.pendingListeningAfterPlayback = false;
          this.callbacks.onStateChange('listening');
        }
      }
    };
  }

  private clearPlaybackQueue() {
    for (const src of this.activeSources) {
      try {
        src.stop();
      } catch {
        // ignore
      }
    }
    this.activeSources = [];
    if (this.playbackCtx && this.playbackCtx.state !== 'closed') {
      this.nextPlayTime = this.playbackCtx.currentTime;
    }
    this.callbacks.onAudioLevel(0);
  }

  private cleanupAudio() {
    this.clearPlaybackQueue();
    try {
      this.sourceNode?.disconnect();
      if (this.workletNode) {
        this.workletNode.port.onmessage = null;
        this.workletNode.disconnect();
      }
      if (this.workletUrl) {
        URL.revokeObjectURL(this.workletUrl);
      }
      this.processor?.disconnect();
      this.monitorGain?.disconnect();
      if (this.captureCtx && this.captureCtx.state !== 'closed') {
        void this.captureCtx.close();
      }
      if (this.playbackCtx && this.playbackCtx.state !== 'closed') {
        void this.playbackCtx.close();
      }
      this.stream?.getTracks().forEach((t) => t.stop());
    } catch {
      // ignore
    }
    this.sourceNode = null;
    this.workletNode = null;
    this.workletUrl = null;
    this.processor = null;
    this.monitorGain = null;
    this.captureCtx = null;
    this.playbackCtx = null;
    this.stream = null;
    this.callbacks.onAudioLevel(0);
  }
}
