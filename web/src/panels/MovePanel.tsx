import { useEffect, useMemo, useState } from 'react';
import { motion } from 'motion/react';
import { CheckCircle2, Clock, Dumbbell, Flame, Plus, Share2 } from 'lucide-react';
import { api } from '../api';
import type { MoveType, Workout, WorkoutLog } from '../../../shared/types';
import { buzz, MicroLabel, PanelHeader, PanelMount, PanelState } from './shared';

const inputCls =
  'w-full min-h-11 bg-slate-100 rounded-xl px-3 py-2.5 text-sm text-slate-950 focus:outline-none focus:ring-2 focus:ring-amber-500/60 placeholder:text-slate-400';

function inLast7d(dateStr: string): boolean {
  const t = new Date(`${dateStr}T00:00:00`).getTime();
  if (Number.isNaN(t)) return false;
  const sevenDaysAgo = new Date();
  sevenDaysAgo.setHours(0, 0, 0, 0);
  sevenDaysAgo.setDate(sevenDaysAgo.getDate() - 6);
  return t >= sevenDaysAgo.getTime();
}

function dayKey(d: Date): string {
  const m = String(d.getMonth() + 1).padStart(2, '0');
  const day = String(d.getDate()).padStart(2, '0');
  return `${d.getFullYear()}-${m}-${day}`;
}

function logLabel(l: WorkoutLog, workouts: Workout[], types: MoveType[]): string {
  if (l.move_type_id != null) {
    const t = types.find((x) => x.id === l.move_type_id);
    if (t) return t.name;
  }
  if (l.workout_id != null) {
    const w = workouts.find((x) => x.id === l.workout_id);
    if (w) return w.title;
  }
  return l.note || 'Session';
}

/** Sessions logged per day over the last 30 days, oldest first. */
function perDayCounts(logs: WorkoutLog[]): { date: string; n: number }[] {
  const byDate = new Map<string, number>();
  for (const l of logs) {
    const key = l.done_on.slice(0, 10);
    byDate.set(key, (byDate.get(key) ?? 0) + 1);
  }
  const days: { date: string; n: number }[] = [];
  const today = new Date();
  for (let i = 29; i >= 0; i--) {
    const d = new Date();
    d.setDate(d.getDate() - i);
    d.setHours(0, 0, 0, 0);
    const key = dayKey(d);
    days.push({ date: key, n: byDate.get(key) ?? 0 });
  }
  return days;
}

export default function MovePanel({ onDismiss }: { onDismiss?: () => void }) {
  const [workouts, setWorkouts] = useState<Workout[]>([]);
  const [logs, setLogs] = useState<WorkoutLog[]>([]);
  const [types, setTypes] = useState<MoveType[]>([]);
  const [loaded, setLoaded] = useState(false);
  const [error, setError] = useState(false);
  const [loggedIds, setLoggedIds] = useState<Set<number>>(new Set());

  // Custom-movement logging
  const [selectedTypeId, setSelectedTypeId] = useState<number | null>(null);
  const [weight, setWeight] = useState('');
  const [reps, setReps] = useState('');
  const [loggingMove, setLoggingMove] = useState(false);

  // "+ custom" inline type creation
  const [showCustomInput, setShowCustomInput] = useState(false);
  const [newTypeName, setNewTypeName] = useState('');
  const [addingType, setAddingType] = useState(false);

  // Share-to-Circle prompt after a log
  const [sharePrompt, setSharePrompt] = useState<{ message: string } | null>(null);
  const [sharing, setSharing] = useState(false);

  useEffect(() => {
    let alive = true;
    Promise.all([
      api.get<{ workouts: Workout[] }>('/move/workouts'),
      api.get<{ logs: WorkoutLog[]; this_week: number }>('/move/logs?limit=30'),
      api.get<{ types: MoveType[] }>('/move/types'),
    ])
      .then(([w, l, t]) => {
        if (!alive) return;
        setWorkouts(w.workouts);
        setLogs(l.logs);
        setTypes(t.types);
        setLoaded(true);
      })
      .catch(() => {
        if (alive) {
          setError(true);
          setLoaded(true);
        }
      });
    return () => {
      alive = false;
    };
  }, []);

  // Weekly count, computed client-side from the last 7 days of logs.
  const weekCount = logs.filter((l) => inLast7d(l.done_on)).length;

  const dayCounts = useMemo(() => perDayCounts(logs), [logs]);
  const recent = logs.slice(0, 8);

  function offerShare(label: string, weightKg: number | null, repsN: number | null) {
    const bits: string[] = [];
    if (weightKg != null) bits.push(`${weightKg}kg`);
    if (repsN != null) bits.push(`x${repsN}`);
    setSharePrompt({
      message: bits.length ? `Logged: ${label} — ${bits.join(' ')}` : `Logged: ${label}`,
    });
  }

  function parseNum(s: string): number | null {
    if (s.trim() === '') return null;
    const n = Number(s);
    return Number.isFinite(n) && n > 0 ? n : null;
  }

  async function createCustomType(e: React.FormEvent) {
    e.preventDefault();
    const name = newTypeName.trim();
    if (addingType || !name) return;
    buzz();
    setAddingType(true);
    try {
      const r = await api.post<{ type: MoveType }>('/move/types', { name });
      setTypes((ts) => [...ts, r.type]);
      setSelectedTypeId(r.type.id);
      setNewTypeName('');
      setShowCustomInput(false);
    } catch {
      // Type creation is best-effort; the picker stays usable.
    } finally {
      setAddingType(false);
    }
  }

  async function logMovement() {
    if (loggingMove || selectedTypeId == null) return;
    buzz();
    setLoggingMove(true);
    const weightKg = parseNum(weight);
    const repsN = parseNum(reps);
    const body: Record<string, unknown> = { move_type_id: selectedTypeId };
    if (weightKg != null) body.weight_kg = weightKg;
    if (repsN != null) body.reps = repsN;
    try {
      const r = await api.post<{ log: WorkoutLog; this_week: number }>('/move/logs', body);
      setLogs((ls) => [r.log, ...ls]);
      const t = types.find((x) => x.id === selectedTypeId);
      offerShare(t ? t.name : 'Session', weightKg, repsN);
      setWeight('');
      setReps('');
    } catch {
      // Leave the inputs as-is so the member can retry.
    } finally {
      setLoggingMove(false);
    }
  }

  async function logWorkout(w: Workout) {
    if (loggedIds.has(w.id)) return;
    buzz(10);
    setLoggedIds((s) => new Set(s).add(w.id));
    try {
      const r = await api.post<{ log: WorkoutLog; this_week: number }>('/move/logs', {
        workout_id: w.id,
      });
      setLogs((ls) => [r.log, ...ls]);
      offerShare(w.title, null, null);
    } catch {
      setLoggedIds((s) => {
        const next = new Set(s);
        next.delete(w.id);
        return next;
      });
    }
  }

  async function shareToCircle() {
    if (!sharePrompt || sharing) return;
    buzz();
    setSharing(true);
    try {
      await api.post<{ post: unknown }>('/circle/posts', { content: sharePrompt.message });
      setSharePrompt(null);
    } catch {
      // Keep the prompt up so the member can retry or dismiss.
    } finally {
      setSharing(false);
    }
  }

  // ---- 30-day line chart geometry ----
  const maxDay = Math.max(...dayCounts.map((d) => d.n), 1);
  const chartPts = dayCounts.map((d, i) => {
    const x = (i / (dayCounts.length - 1)) * 100;
    const y = 26 - (d.n / maxDay) * 22;
    return { x, y, n: d.n };
  });
  const linePath = chartPts.map((p, i) => `${i === 0 ? 'M' : 'L'}${p.x.toFixed(2)},${p.y.toFixed(2)}`).join(' ');

  return (
    <PanelMount className="h-full overflow-y-auto px-4 pt-4 pb-8 space-y-4">
      <PanelHeader icon={Dumbbell} label="Move" onDismiss={onDismiss} />

      {/* This-week banner */}
      <div className="bg-white rounded-2xl px-4 py-4 text-slate-950 shadow-lg shadow-black/20 flex items-center gap-4">
        <div className="w-12 h-12 rounded-2xl bg-amber-500 flex items-center justify-center shrink-0">
          <Flame size={22} className="text-slate-950" />
        </div>
        <div>
          <div className="text-2xl font-black leading-none">
            {weekCount}
            <span className="text-sm font-bold text-slate-400 ml-1">this week</span>
          </div>
          <MicroLabel>{weekCount === 1 ? 'session logged' : 'sessions logged'}</MicroLabel>
        </div>
      </div>

      {/* Share-to-Circle prompt (non-blocking, one per log action) */}
      {sharePrompt && (
        <motion.div
          initial={{ opacity: 0, y: 6 }}
          animate={{ opacity: 1, y: 0 }}
          className="bg-white rounded-2xl p-4 text-slate-950 shadow-lg shadow-black/20"
        >
          <div className="flex items-start gap-2">
            <Share2 size={16} className="text-amber-500 mt-0.5 shrink-0" />
            <p className="text-sm font-bold flex-1">Share this with the Circle?</p>
          </div>
          <p className="text-xs text-slate-500 mt-1">{sharePrompt.message}</p>
          <div className="flex gap-2 mt-3">
            <button
              type="button"
              onClick={shareToCircle}
              disabled={sharing}
              className="min-h-11 px-4 rounded-xl bg-amber-500 text-slate-950 text-sm font-black hover:bg-amber-400 transition-colors disabled:opacity-40"
            >
              {sharing ? 'Sharing…' : 'Share'}
            </button>
            <button
              type="button"
              onClick={() => setSharePrompt(null)}
              className="min-h-11 px-4 rounded-xl bg-slate-100 text-slate-600 text-sm font-bold hover:bg-slate-200 transition-colors"
            >
              Not now
            </button>
          </div>
        </motion.div>
      )}

      {/* Log a movement: type picker + optional strength extras */}
      {loaded && types.length > 0 && (
        <div className="bg-white rounded-2xl p-4 text-slate-950 shadow-lg shadow-black/20 space-y-2">
          <MicroLabel>Log a movement</MicroLabel>
          <div className="flex gap-2">
            <select
              value={selectedTypeId ?? ''}
              onChange={(e) => setSelectedTypeId(e.target.value === '' ? null : Number(e.target.value))}
              aria-label="Movement type"
              className={`${inputCls} flex-1 min-w-0`}
            >
              <option value="">Choose a movement…</option>
              {types.map((t) => (
                <option key={t.id} value={t.id}>
                  {t.name}
                  {t.is_custom ? ' (custom)' : ''}
                </option>
              ))}
            </select>
            <button
              type="button"
              onClick={() => {
                buzz();
                setShowCustomInput((v) => !v);
              }}
              aria-expanded={showCustomInput}
              className="min-h-11 px-3 rounded-xl bg-slate-100 text-slate-600 text-sm font-bold hover:bg-slate-200 transition-colors flex items-center gap-1 shrink-0"
            >
              <Plus size={14} />
              custom
            </button>
          </div>

          {showCustomInput && (
            <form onSubmit={createCustomType} className="flex gap-2">
              <input
                value={newTypeName}
                onChange={(e) => setNewTypeName(e.target.value)}
                placeholder="e.g. Bench press"
                maxLength={60}
                aria-label="New movement type name"
                className={`${inputCls} flex-1 min-w-0`}
              />
              <button
                type="submit"
                disabled={addingType || !newTypeName.trim()}
                className="min-h-11 px-4 rounded-xl bg-amber-500 text-slate-950 text-sm font-black hover:bg-amber-400 transition-colors disabled:opacity-40 shrink-0"
              >
                {addingType ? '…' : 'Add'}
              </button>
            </form>
          )}

          <div className="grid grid-cols-2 gap-2">
            <input
              inputMode="decimal"
              value={weight}
              onChange={(e) => setWeight(e.target.value.replace(/[^0-9.]/g, ''))}
              placeholder="Weight (kg) — optional"
              aria-label="Weight in kilograms"
              className={inputCls}
            />
            <input
              inputMode="numeric"
              value={reps}
              onChange={(e) => setReps(e.target.value.replace(/[^0-9]/g, ''))}
              placeholder="Reps — optional"
              aria-label="Repetitions"
              className={inputCls}
            />
          </div>

          <button
            type="button"
            onClick={logMovement}
            disabled={loggingMove || selectedTypeId == null}
            className="w-full min-h-12 rounded-xl bg-amber-500 text-slate-950 text-sm font-black hover:bg-amber-400 transition-colors disabled:opacity-40"
          >
            {loggingMove ? 'Logging…' : 'Log it'}
          </button>
        </div>
      )}

      {!loaded ? (
        <PanelState busy>Loading workouts…</PanelState>
      ) : error ? (
        <PanelState>Could not load your move data. Try again.</PanelState>
      ) : workouts.length === 0 ? (
        <PanelState>No workouts listed yet.</PanelState>
      ) : (
        <div className="space-y-3">
          {workouts.map((w) => {
            const logged = loggedIds.has(w.id);
            return (
              <motion.div
                layout
                key={w.id}
                className={`bg-white rounded-2xl p-4 text-slate-950 shadow-lg shadow-black/20 ${
                  logged ? 'ring-2 ring-amber-500' : ''
                }`}
              >
                <div className="flex items-start justify-between gap-3">
                  <div className="min-w-0">
                    <div className="flex items-center gap-2 flex-wrap">
                      <span className="font-bold text-sm">{w.title}</span>
                      <span
                        className={`text-[9px] font-bold uppercase tracking-widest px-2 py-0.5 rounded-full ${
                          w.level === 'gym' ? 'bg-sky-100 text-sky-700' : 'bg-slate-200 text-slate-600'
                        }`}
                      >
                        {w.level}
                      </span>
                    </div>
                    <div className="flex items-center gap-1 text-[11px] text-slate-500 mt-0.5">
                      <Clock size={11} />
                      {w.duration_min} min
                    </div>
                    {w.description && (
                      <p className="text-xs text-slate-600 leading-relaxed mt-1.5">{w.description}</p>
                    )}
                  </div>

                  <button
                    type="button"
                    onClick={() => logWorkout(w)}
                    disabled={logged}
                    className={`min-h-11 min-w-11 px-3 rounded-xl text-sm font-black shrink-0 transition-colors flex items-center gap-1.5 ${
                      logged
                        ? 'bg-emerald-100 text-emerald-700'
                        : 'bg-amber-500 text-slate-950 hover:bg-amber-400'
                    }`}
                  >
                    {logged ? (
                      <>
                        <CheckCircle2 size={16} />
                        Logged
                      </>
                    ) : (
                      'Log it'
                    )}
                  </button>
                </div>
              </motion.div>
            );
          })}
        </div>
      )}

      {/* Progress: 30-day chart + recent logs */}
      {loaded && !error && logs.length > 0 && (
        <div className="bg-white rounded-2xl p-4 text-slate-950 shadow-lg shadow-black/20 space-y-3">
          <MicroLabel>Last 30 days</MicroLabel>
          <svg
            viewBox="0 0 100 30"
            className="w-full h-12"
            role="img"
            aria-label="Sessions logged per day, last 30 days"
            preserveAspectRatio="none"
          >
            <line x1="0" y1="26" x2="100" y2="26" className="stroke-slate-200" strokeWidth="0.5" />
            <path d={linePath} fill="none" className="stroke-amber-500" strokeWidth="1.5" strokeLinejoin="round" />
            {chartPts.map(
              (p, i) =>
                p.n > 0 && <circle key={i} cx={p.x} cy={p.y} r="1.2" className="fill-amber-500" />
            )}
          </svg>

          <div>
            <MicroLabel>Recent</MicroLabel>
            <ul className="mt-1.5 space-y-1.5">
              {recent.map((l) => {
                const label = logLabel(l, workouts, types);
                const bits: string[] = [];
                if (l.weight_kg != null) bits.push(`${l.weight_kg}kg`);
                if (l.reps != null) bits.push(`x${l.reps}`);
                return (
                  <li key={l.id} className="flex items-center justify-between gap-2 text-sm">
                    <span className="font-bold truncate">
                      {label}
                      {bits.length > 0 && (
                        <span className="text-slate-500 font-normal"> — {bits.join(' ')}</span>
                      )}
                    </span>
                    <span className="text-[11px] text-slate-400 shrink-0">{l.done_on.slice(0, 10)}</span>
                  </li>
                );
              })}
            </ul>
          </div>
        </div>
      )}
    </PanelMount>
  );
}
