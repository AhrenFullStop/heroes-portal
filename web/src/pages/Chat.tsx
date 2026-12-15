import { useEffect, useRef, useState } from 'react';
import { AnimatePresence, motion } from 'motion/react';
import { Send, CheckCircle2, Mic, Flame, RotateCcw, ChevronDown } from 'lucide-react';
import { api } from '../api';
import { buzz } from '../panels/shared';
import { PANEL_REGISTRY, type PanelId } from '../panels';
import { setGoalDeepLink } from '../panels/PathPanel';
import type { ChatMessage, StreakInfo } from '../../../shared/types';

interface Turn extends ChatMessage {
  pending?: boolean;
  failed?: boolean;
}

const QUICK_ACTIONS: { label: string; action: 'checkin' | 'goal' | 'money' | 'coach' }[] = [
  { label: 'Log check-in', action: 'checkin' },
  { label: 'Add a goal', action: 'goal' },
  { label: 'Money check-in', action: 'money' },
  { label: 'Talk to my coach', action: 'coach' },
];

const MILESTONES = [3, 7, 14, 21, 30];

function fmtElapsed(total: number) {
  return `${Math.floor(total / 60)}:${String(total % 60).padStart(2, '0')}`;
}

interface ChatProps {
  userName: string;
  panel: PanelId | null;
  onPanelDismiss: () => void;
  onOpenPanel: (id: PanelId) => void;
}

export default function Chat({ userName, panel, onPanelDismiss, onOpenPanel }: ChatProps) {
  const [messages, setMessages] = useState<Turn[]>([]);
  const [input, setInput] = useState('');
  const [busy, setBusy] = useState(false);
  const [actionLabels, setActionLabels] = useState<string[]>([]);
  function openGoalEvent(goalId: number) { setGoalDeepLink(goalId); }
  const [actionTargets, setActionTargets] = useState<{ label: string; panel: 'path' | 'money' | 'coach'; goalId: number | null }[]>([]);
  const bottomRef = useRef<HTMLDivElement>(null);
  const sendingRef = useRef(false);

  // Streak strip + milestone toast
  const [streak, setStreak] = useState<StreakInfo | null>(null);
  const milestonesShown = useRef<Set<number>>(new Set());
  const [toast, setToast] = useState<string | null>(null);

  // Voice input
  const [micReady, setMicReady] = useState(
    () =>
      typeof window !== 'undefined' &&
      typeof MediaRecorder !== 'undefined' &&
      !!navigator.mediaDevices?.getUserMedia
  );
  const [recording, setRecording] = useState(false);
  const [elapsed, setElapsed] = useState(0);
  const [transcribing, setTranscribing] = useState(false);
  const recorderRef = useRef<MediaRecorder | null>(null);
  const chunksRef = useRef<Blob[]>([]);
  const mimeRef = useRef<string | undefined>(undefined);
  const timerRef = useRef<ReturnType<typeof setInterval> | null>(null);
  const streamRef = useRef<MediaStream | null>(null);

  async function resetConversation() {
    if (busy) return;
    try {
      navigator.vibrate?.(10);
    } catch { /* desktop */ }
    setMessages([]);
    setActionLabels([]);
    setActionTargets([]);
    milestonesShown.current = new Set();
    try {
      await api.post('/chat/reset');
    } catch {
      // server archive failed - local clear still gives a clean slate visually,
      // but reload to resync rather than silently diverge
      api.get<{ messages: ChatMessage[] }>('/chat')
        .then((res) => setMessages(res.messages.map((m) => ({ ...m, pending: false }))))
        .catch(() => {});
    }
  }

  function refreshStreak() {
    api.get<StreakInfo>('/path/streak').then((s) => {
      setStreak(s);
      const n = s.streak;
      if (MILESTONES.includes(n) && !milestonesShown.current.has(n)) {
        milestonesShown.current.add(n);
        setToast(`${n} days strong, brother`);
        try {
          navigator.vibrate([30, 40, 30]);
        } catch {
          /* vibration unsupported */
        }
        window.setTimeout(() => setToast(null), 3000);
      }
    }).catch(() => {});
  }

  useEffect(() => {
    api.get<{ messages: ChatMessage[] }>('/chat').then((res) => {
      setMessages(res.messages.map((m) => ({ ...m, pending: false })));
    }).catch(() => {});
    refreshStreak();
    return () => {
      if (timerRef.current) clearInterval(timerRef.current);
      streamRef.current?.getTracks().forEach((t) => t.stop());
    };
  }, []);

  useEffect(() => {
    bottomRef.current?.scrollIntoView({ behavior: 'smooth' });
  }, [messages, busy]);

  function stopRecording() {
    if (timerRef.current) {
      clearInterval(timerRef.current);
      timerRef.current = null;
    }
    setRecording(false);
    recorderRef.current?.stop();
  }

  async function toggleRecording() {
    if (recording) {
      stopRecording();
      return;
    }
    try {
      const stream = await navigator.mediaDevices.getUserMedia({ audio: true });
      streamRef.current = stream;
      const mime =
        typeof MediaRecorder.isTypeSupported === 'function' &&
        MediaRecorder.isTypeSupported('audio/webm;codecs=opus')
          ? 'audio/webm;codecs=opus'
          : undefined;
      mimeRef.current = mime;
      const rec = new MediaRecorder(stream, mime ? { mimeType: mime } : undefined);
      chunksRef.current = [];
      rec.ondataavailable = (e) => {
        if (e.data.size > 0) chunksRef.current.push(e.data);
      };
      rec.onstop = () => {
        stream.getTracks().forEach((t) => t.stop());
        streamRef.current = null;
        const blob = new Blob(chunksRef.current, { type: mimeRef.current ?? rec.mimeType ?? 'audio/webm' });
        void transcribeBlob(blob);
      };
      rec.start();
      recorderRef.current = rec;
      setElapsed(0);
      setRecording(true);
      timerRef.current = setInterval(() => setElapsed((s) => s + 1), 1000);
    } catch {
      // Permission denied or device unavailable - hide the mic entirely.
      setMicReady(false);
    }
  }

  async function transcribeBlob(blob: Blob) {
    if (blob.size === 0) return;
    setTranscribing(true);
    try {
      const dataUrl = await new Promise<string>((resolve, reject) => {
        const reader = new FileReader();
        reader.onload = () => resolve(String(reader.result));
        reader.onerror = () => reject(reader.error);
        reader.readAsDataURL(blob);
      });
      const audio = dataUrl.slice(dataUrl.indexOf(',') + 1);
      const res = await api.postVoice(audio, blob.type);
      // Never auto-send: drop the transcript in the input for confirmation/edit.
      setInput(res.transcript ?? '');
    } catch {
      // Transcription failed - leave the input alone, user can type instead.
    } finally {
      setTranscribing(false);
    }
  }

  async function send(text: string) {
    const trimmed = text.trim();
    if (!trimmed || busy || sendingRef.current || recording) return;
    // Same-tick double-tap guard: busy state alone misses two taps in one tick.
    sendingRef.current = true;
    setBusy(true);
    setInput('');
    setActionLabels([]);
    try {
      navigator.vibrate(10);
    } catch {
      /* vibration unsupported */
    }
    const optimistic: Turn = {
      id: -Date.now(),
      role: 'user',
      content: trimmed,
      created_at: new Date().toISOString(),
      failed: false,
    };
    setMessages((m) => [...m, optimistic]);
    try {
      const res = await api.post<{ reply: string; actions: string[]; action_targets?: { label: string; panel: 'path' | 'money' | 'coach'; goalId: number | null }[]; message_id?: number }>('/chat', { message: trimmed });
      setMessages((m) => [
        ...m.map((t) => (t.id === optimistic.id ? { ...t, id: res.message_id ?? t.id, failed: false } : t)),
        {
          id: res.message_id ? -res.message_id : -(Date.now() + 1),
          role: 'assistant',
          content: res.reply,
          created_at: new Date().toISOString(),
        },
      ]);
      setActionLabels(res.actions ?? []);
      setActionTargets(res.action_targets ?? []);
      refreshStreak();
    } catch (err: any) {
      if (err?.status === 401) {
        setMessages((m) => [...m, { id: -Date.now(), role: 'assistant', content: 'Your session expired. Refresh the page.', created_at: new Date().toISOString() }]);
      } else {
        // Not-delivered: mark the optimistic turn failed. Server rolled back its
        // user row, so a retry resends cleanly. No fake assistant bubbles.
        setMessages((m) => m.map((t) => (t.id === optimistic.id ? { ...t, failed: true } : t)));
      }
      setInput(trimmed);
      return;
    } finally {
      sendingRef.current = false;
      setBusy(false);
    }
  }

  const PanelComponent = panel !== null ? PANEL_REGISTRY[panel]?.component : undefined;

  return (
    <div className="flex flex-col h-full max-w-3xl w-full mx-auto">
      {/* Chat header: brand + new conversation */}
      <div className="flex items-center justify-between px-4 pt-3">
        <div className="flex items-center gap-2 min-w-0">
          <img src="/brand/bra-hero-256.jpg" alt="Bra Hero" className="h-9 w-9 rounded-full ring-2 ring-amber-500/40 shrink-0" />
          <span className="font-black tracking-widest text-sm truncate">BRA HERO</span>
        </div>
        <button
          onClick={resetConversation}
          disabled={busy}
          className="flex items-center gap-1.5 text-[10px] font-bold uppercase tracking-wider text-slate-400 hover:text-amber-400 disabled:opacity-40 px-2.5 py-2 rounded-lg min-h-[36px]"
        >
          <RotateCcw size={13} />
          New
        </button>
      </div>

      {/* Feature panel: full-screen sheet with its own nav header (no dead ends) */}
      <AnimatePresence>
        {PanelComponent && (
          <motion.div
            initial={{ opacity: 0, y: 24 }}
            animate={{ opacity: 1, y: 0 }}
            exit={{ opacity: 0, y: 24 }}
            transition={{ duration: 0.2, ease: 'easeOut' }}
            className="fixed inset-0 z-30 bg-slate-950 flex flex-col"
            style={{ paddingBottom: 'var(--tabbar-h, 0px)' }}
          >
            <div className="flex items-center justify-between px-4 py-3 border-b border-slate-800/60">
              <div className="flex items-center gap-2 min-w-0">
                <img src="/brand/bra-hero-256.jpg" alt="" className="h-8 w-8 rounded-full shrink-0" />
                <img src="/brand/wordmark.png" alt="HEROES" className="h-4 w-auto shrink-0" />
              </div>
              <button
                onClick={onPanelDismiss}
                className="flex items-center gap-1.5 text-[10px] font-bold uppercase tracking-wider text-slate-400 hover:text-amber-400 px-2.5 py-2 rounded-lg min-h-[36px]"
              >
                <ChevronDown size={14} />
                Back to chat
              </button>
            </div>
            <div className="flex-1 min-h-0 overflow-y-auto no-scrollbar">
              <PanelComponent onDismiss={onPanelDismiss} />
            </div>
          </motion.div>
        )}
      </AnimatePresence>

      <div className="flex-1 overflow-y-auto px-4 pt-4 pb-2 space-y-4">
        {messages.length === 0 && (
          <div className="text-center pt-10 px-6">
            <img src="/brand/bra-hero-256.jpg" alt="Bra Hero" className="w-16 h-16 rounded-full mx-auto mb-4 ring-2 ring-amber-500/40" />
            <h2 className="font-black text-xl">Bra Hero is listening, {userName.split(' ')[0]}.</h2>
            <p className="text-slate-400 text-sm mt-2 max-w-xs mx-auto">
              Tell me how today went. Or what you're chasing. We'll make a plan together.
            </p>
          </div>
        )}
        {messages.map((m) => (
          <motion.div
            key={m.id}
            initial={{ opacity: 0, y: 8 }}
            animate={{ opacity: 1, y: 0 }}
            onClick={() => {
              const t = m as Turn;
              if (!t.failed) return;
              // Retry: drop the ghost first so resends don't stack "Not delivered" bubbles.
              setMessages((prev) => prev.filter((x) => x.id !== t.id));
              setInput('');
              send(t.content);
            }}
            className={`flex items-start gap-2 ${m.role === 'user' ? 'justify-end' : 'justify-start'} ${((m as Turn).failed) ? 'cursor-pointer' : ''}`}
          >
            {m.role === 'assistant' && (
              <img src="/brand/bra-hero-256.jpg" alt="" className="h-7 w-7 rounded-full shrink-0 mt-1" />
            )}
            <div
              className={`max-w-[85%] rounded-2xl px-4 py-3 text-sm leading-relaxed whitespace-pre-wrap ${
                m.role === 'user'
                  ? (m as Turn).failed
                    ? 'bg-slate-800 text-slate-400 rounded-br-md border border-slate-600 italic'
                    : 'bg-amber-500 text-slate-950 rounded-br-md font-medium'
                  : 'bg-slate-800 text-slate-100 rounded-bl-md'
              }`}
            >
              {(m as Turn).failed ? (
                'Not delivered - tap to retry'
              ) : (
                <>
                  {m.source === 'checkin' && (
                    <span className="block text-[9px] font-black uppercase tracking-wider text-amber-400 mb-1">
                      check-in
                    </span>
                  )}
                  {m.content}
                </>
              )}
            </div>
          </motion.div>
        ))}
        {busy && (
          <div className="flex justify-start">
            <div className="bg-slate-800 rounded-2xl rounded-bl-md px-4 py-3 text-sm text-slate-400">
              <span className="animate-pulse">Bra Hero is thinking…</span>
            </div>
          </div>
        )}
        {actionLabels.length > 0 && !busy && (
          <div className="space-y-1.5 pt-1">
            {actionLabels.map((label, i) => {
              // Goal-shaped actions become shortcuts to the My Goals panel.
              // Server-declared target wins; label heuristic only as a fallback.
              const target = actionTargets.find((t) => t.label === label);
              const goalish = target?.panel === 'path' || /goal|savings goal|commitment/i.test(label);
              const openTarget = () => {
                buzz();
                if (target?.goalId != null) {
                  openGoalEvent(target.goalId);
                  onOpenPanel('path');
                } else if (target?.panel) {
                  onOpenPanel(target.panel);
                } else if (goalish) {
                  onOpenPanel('path');
                }
              };
              return (
                <motion.button
                  key={i}
                  type="button"
                  initial={{ opacity: 0, x: -8 }}
                  animate={{ opacity: 1, x: 0 }}
                  transition={{ delay: i * 0.08 }}
                  onClick={goalish || target ? openTarget : undefined}
                  className={`flex items-center gap-2 text-emerald-400 text-xs bg-emerald-950/30 border border-emerald-900/40 rounded-full px-3 py-1.5 w-fit ${goalish ? 'cursor-pointer hover:border-emerald-500/60 active:scale-95 transition' : ''}`}
                >
                  <CheckCircle2 size={13} />
                  {label}
                  {goalish && <span className="text-[9px] font-black uppercase tracking-wider text-emerald-500/70">view</span>}
                </motion.button>
              );
            })}
          </div>
        )}
        <div ref={bottomRef} />
      </div>

      <div className="px-4 pb-2">
        {/* Streak strip */}
        {streak && (
          <div className="flex items-center gap-2 pb-2 min-w-0">
            <div
              className={`flex items-center gap-1.5 text-xs font-bold shrink-0 ${
                streak.streak > 0 ? 'text-amber-500' : 'text-slate-500'
              }`}
            >
              <Flame size={14} />
              <span className="truncate">{streak.streak}-day streak</span>
            </div>
            {streak.today_done && (
              <div className="flex items-center gap-1 text-[10px] uppercase tracking-wider font-bold text-emerald-400 bg-emerald-950/30 border border-emerald-900/40 rounded-full px-2 py-0.5">
                <CheckCircle2 size={11} />
                today done
              </div>
            )}
          </div>
        )}

        {/* Milestone toast */}
        <AnimatePresence>
          {toast && (
            <motion.div
              key="streak-toast"
              initial={{ opacity: 0, y: -16, x: '-50%' }}
              animate={{ opacity: 1, y: 0, x: '-50%' }}
              exit={{ opacity: 0, y: -16, x: '-50%' }}
              className="fixed top-4 left-1/2 z-50 flex items-center gap-2 bg-amber-500 text-slate-950 text-sm font-black rounded-full px-4 py-2.5 shadow-xl shadow-amber-500/20"
            >
              <Flame size={15} />
              {toast}
            </motion.div>
          )}
        </AnimatePresence>

        <div className="flex gap-2 overflow-x-auto no-scrollbar pb-2">
          {QUICK_ACTIONS.map((qa) => (
            <button
              key={qa.label}
              onClick={() => {
                try { navigator.vibrate?.(10); } catch { /* desktop */ }
                if (qa.action === 'checkin') { setInput('Today was '); }
                else if (qa.action === 'goal') { onOpenPanel('path'); }
                else if (qa.action === 'money') { onOpenPanel('money'); }
                else if (qa.action === 'coach') { onOpenPanel('coach'); }
              }}
              disabled={busy || recording}
              className="whitespace-nowrap text-xs bg-slate-800 hover:bg-slate-700 disabled:opacity-40 border border-slate-700 rounded-full px-3 py-1.5 text-slate-300 transition-colors"
            >
              {qa.label}
            </button>
          ))}
        </div>
        <form
          onSubmit={(e) => {
            e.preventDefault();
            send(input);
          }}
        >
          <div className="flex gap-2 items-center">
            {micReady && (
              <button
                type="button"
                onClick={toggleRecording}
                disabled={busy}
                aria-label={recording ? 'Stop recording' : 'Record a voice message'}
                className={`w-11 h-11 shrink-0 rounded-full flex items-center justify-center border transition-colors active:scale-95 ${
                  recording
                    ? 'bg-red-500/15 text-red-400 border-red-500/60 ring-2 ring-red-500/40 animate-pulse'
                    : 'bg-slate-800 text-slate-300 border-slate-700 hover:bg-slate-700'
                }`}
              >
                <Mic size={18} />
              </button>
            )}
            <input
              value={input}
              onChange={(e) => setInput(e.target.value)}
              placeholder={recording ? 'Listening...' : transcribing ? 'Transcribing…' : 'Type your message…'}
              className="flex-1 min-w-0 bg-slate-900 border border-slate-800 rounded-2xl px-4 py-3 text-[16px] focus:outline-none focus:border-amber-500 placeholder:text-slate-600"
            />
            <button
              type="submit"
              disabled={busy || recording || !input.trim()}
              className="bg-amber-500 disabled:opacity-40 hover:bg-amber-400 text-slate-950 rounded-2xl px-4 transition-colors h-11 flex items-center"
              aria-label="Send"
            >
              <Send size={18} />
            </button>
          </div>
          {recording && (
            <div className="flex items-center gap-2 pt-2 text-red-400">
              <div className="flex items-center gap-1 h-4">
                <span className="wavebar" />
                <span className="wavebar" />
                <span className="wavebar" />
                <span className="wavebar" />
              </div>
              <span className="text-xs font-mono tabular-nums">{fmtElapsed(elapsed)}</span>
              <span className="text-[10px] uppercase tracking-[0.2em] font-bold">Recording</span>
            </div>
          )}
        </form>
      </div>
    </div>
  );
}
