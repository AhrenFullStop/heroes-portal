import { useEffect, useMemo, useState } from 'react';
import { motion } from 'motion/react';
import { ArrowLeft, CheckCircle2, ChevronRight, ClipboardList, Clock, Dumbbell, Flame, Plus, Share2, Trash2 } from 'lucide-react';
import { api } from '../api';
import type { MoveType, ProgramItem, Workout, WorkoutLog, WorkoutProgram, WorkoutProgramDetail } from '../../../shared/types';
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

/** Explainer emoji per move, matched by keyword (works for seeded titles + custom names). */
const EMOJI_KEYWORDS: Record<string, string> = {
  push: '🙆',
  squat: '🦵',
  plank: '🧘',
  core: '🧘',
  run: '🏃',
  sprint: '🏃',
  stretch: '🤸',
  mobility: '🤸',
};
const DEFAULT_MOVE_EMOJI = '💪';

function moveEmoji(name: string): string {
  const lower = name.trim().toLowerCase();
  for (const [keyword, emoji] of Object.entries(EMOJI_KEYWORDS)) {
    if (lower.includes(keyword)) return emoji;
  }
  return DEFAULT_MOVE_EMOJI;
}

function moveDescription(name: string, workouts: Workout[]): string {
  const w = workouts.find((x) => x.title.trim().toLowerCase() === name.trim().toLowerCase());
  return w?.description || '';
}

interface BuilderRow {
  key: number;
  move: string; // types list id as string, '' = none
  sets: string;
  reps: string;
  day: string;
}
let builderKeySeq = 1;

function parseNumStatic(s: string): number | null {
  if (s.trim() === '') return null;
  const n = Number(s);
  return Number.isFinite(n) && n > 0 ? Math.floor(n) : null;
}

function groupByDay(items: ProgramItem[]): Map<number, ProgramItem[]> {
  const byDay = new Map<number, ProgramItem[]>();
  for (const it of items) {
    const list = byDay.get(it.day_index);
    if (list) list.push(it);
    else byDay.set(it.day_index, [it]);
  }
  return byDay;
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

  // ---- Programs (G2) ----
  const [programs, setPrograms] = useState<WorkoutProgram[]>([]);
  const [programsLoaded, setProgramsLoaded] = useState(false);
  const [openProgram, setOpenProgram] = useState<WorkoutProgramDetail | null>(null);
  const [programBusy, setProgramBusy] = useState(false);
  const [showBuilder, setShowBuilder] = useState(false);
  const [progName, setProgName] = useState('');
  const [progDesc, setProgDesc] = useState('');
  const [progLevel, setProgLevel] = useState<'home' | 'gym'>('home');
  const [builderRows, setBuilderRows] = useState<BuilderRow[]>([]);
  const [suggestionFilter, setSuggestionFilter] = useState<'home' | 'gym'>('home');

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

  useEffect(() => {
    let alive = true;
    api
      .get<{ programs: WorkoutProgram[] }>('/move/programs')
      .then((r) => {
        if (alive) {
          setPrograms(r.programs);
          setProgramsLoaded(true);
        }
      })
      .catch(() => {
        if (alive) setProgramsLoaded(true);
      });
    return () => {
      alive = false;
    };
  }, []);

  // Equipment-aware suggestions: seeded workouts filtered by level, shown as chips.
  const suggestions = useMemo(
    () => workouts.filter((w) => w.level === suggestionFilter).slice(0, 4),
    [workouts, suggestionFilter]
  );

  function refreshPrograms(): void {
    api
      .get<{ programs: WorkoutProgram[] }>('/move/programs')
      .then((r) => setPrograms(r.programs))
      .catch(() => undefined);
  }

  async function openProgramDetail(id: number): Promise<void> {
    if (programBusy) return;
    buzz();
    setProgramBusy(true);
    try {
      const r = await api.get<{ program: WorkoutProgramDetail }>(`/move/programs/${id}`);
      setOpenProgram(r.program);
      setShowBuilder(false);
    } catch {
      // Keep the list view; the tap just does nothing on failure.
    } finally {
      setProgramBusy(false);
    }
  }

  function startBuilder(): void {
    buzz();
    setOpenProgram(null);
    setShowBuilder(true);
    setBuilderRows([{ key: builderKeySeq++, move: '', sets: '', reps: '', day: '1' }]);
    setProgName('');
    setProgDesc('');
    setProgLevel('home');
  }

  function updateRow(key: number, patch: Partial<BuilderRow>): void {
    setBuilderRows((rows) => rows.map((r) => (r.key === key ? { ...r, ...patch } : r)));
  }

  function addRow(): void {
    buzz();
    setBuilderRows((rows) => [
      ...rows,
      { key: builderKeySeq++, move: '', sets: '', reps: '', day: String(rows.length ? Number(rows[rows.length - 1].day) || 1 : 1) },
    ]);
  }

  function removeRow(key: number): void {
    setBuilderRows((rows) => (rows.length <= 1 ? rows : rows.filter((r) => r.key !== key)));
  }

  async function saveProgram(): Promise<void> {
    if (programBusy) return;
    const name = progName.trim();
    const items = builderRows
      .map((r) => {
        const id = Number(r.move);
        if (!Number.isFinite(id) || id <= 0) return null;
        const t = types.find((x) => x.id === id);
        return {
          move_type_id: t?.is_custom ? id : null,
          workout_id: t && !t.is_custom ? id : null,
          day_index: Math.max(0, (Number(r.day) || 1) - 1),
          sets: parseNumStatic(r.sets),
          reps: parseNumStatic(r.reps),
        };
      })
      .filter((x): x is NonNullable<typeof x> => x !== null);
    if (!name || items.length === 0) return;
    buzz();
    setProgramBusy(true);
    try {
      await api.post<{ program: unknown }>('/move/programs', {
        name,
        description: progDesc.trim(),
        level: progLevel,
        items,
      });
      setShowBuilder(false);
      setBuilderRows([]);
      setProgName('');
      setProgDesc('');
      refreshPrograms();
    } catch {
      // Keep the builder open so the member can retry.
    } finally {
      setProgramBusy(false);
    }
  }

  async function deleteProgram(id: number): Promise<void> {
    if (programBusy) return;
    buzz();
    setProgramBusy(true);
    try {
      await api.del(`/move/programs/${id}`);
      setOpenProgram(null);
      refreshPrograms();
    } catch {
      // List stays as-is on failure.
    } finally {
      setProgramBusy(false);
    }
  }

  function shareProgramToCircle(p: WorkoutProgramDetail): void {
    buzz();
    setSharePrompt({
      message: `Check out my program: ${p.name} — ${p.item_count} moves over ${p.day_count} day${p.day_count === 1 ? '' : 's'}`,
    });
  }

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

      {/* Programs: promoted to the top - it's the primary thing a member builds here */}
      {programsLoaded && programs.length > 0 && (
        <button
          type="button"
          onClick={() => {
            buzz();
            setShowBuilder(false);
            setOpenProgram(null);
            document.getElementById('programs-section')?.scrollIntoView({ behavior: 'smooth', block: 'start' });
          }}
          className="w-full flex items-center gap-3 rounded-2xl bg-violet-500/10 border border-violet-500/40 px-4 py-3 text-left hover:bg-violet-500/15 transition-colors"
        >
          <div className="w-10 h-10 rounded-xl bg-violet-500 flex items-center justify-center shrink-0">
            <ClipboardList size={20} className="text-white" />
          </div>
          <div className="min-w-0 flex-1">
            <div className="text-sm font-black text-violet-200">{programs.length} workout program{programs.length === 1 ? '' : 's'}</div>
            <div className="text-[11px] text-violet-300/70 truncate">
              {programs[0].name}
              {programs.length > 1 ? ` + ${programs.length - 1} more` : ''} · build and share yours
            </div>
          </div>
          <ChevronRight size={16} className="text-violet-300 shrink-0" />
        </button>
      )}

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

          {/* Individual movements - the default surface */}
          <div className="flex items-center gap-2 pt-1">
            <MicroLabel>Log a movement</MicroLabel>
          </div>

          {/* Suggestions: equipment-aware chips above the type picker */}
          {suggestions.length > 0 && (
            <div className="flex items-center gap-2">
              <div className="flex gap-1.5 shrink-0">
                {(['home', 'gym'] as const).map((lv) => (
                  <button
                    key={lv}
                    type="button"
                    onClick={() => {
                      buzz();
                      setSuggestionFilter(lv);
                    }}
                    aria-pressed={suggestionFilter === lv}
                    className={`min-h-8 px-2.5 rounded-full text-[11px] font-bold transition-colors ${
                      suggestionFilter === lv
                        ? 'bg-slate-950 text-white'
                        : 'bg-slate-100 text-slate-600 hover:bg-slate-200'
                    }`}
                  >
                    {lv === 'home' ? 'At home' : 'Gym'}
                  </button>
                ))}
              </div>
              <div className="flex gap-1.5 overflow-x-auto min-w-0">
                {suggestions.map((s) => (
                  <button
                    key={s.id}
                    type="button"
                    onClick={() => {
                      buzz();
                      setSelectedTypeId(s.id);
                    }}
                    className={`min-h-8 px-2.5 rounded-full text-[11px] font-bold whitespace-nowrap transition-colors shrink-0 ${
                      selectedTypeId === s.id
                        ? 'bg-amber-500 text-slate-950'
                        : 'bg-amber-500/10 text-amber-700 hover:bg-amber-500/20'
                    }`}
                  >
                    {moveEmoji(s.title)} {s.title}
                  </button>
                ))}
              </div>
            </div>
          )}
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

          {/* Explainer: large emoji + description for the selected move */}
          {selectedTypeId != null &&
            (() => {
              const t = types.find((x) => x.id === selectedTypeId);
              if (!t) return null;
              const desc = moveDescription(t.name, workouts);
              return (
                <div className="flex items-center gap-3 bg-slate-50 rounded-xl px-3 py-2.5">
                  <span className="text-3xl leading-none shrink-0" role="img" aria-label={t.name}>
                    {moveEmoji(t.name)}
                  </span>
                  <div className="min-w-0">
                    <p className="text-sm font-bold truncate">{t.name}</p>
                    {desc && <p className="text-[11px] text-slate-500 leading-snug">{desc}</p>}
                  </div>
                </div>
              );
            })()}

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
          <div className="flex items-center gap-2 pt-1">
            <MicroLabel>Coached sessions</MicroLabel>
            <span className="text-[10px] text-slate-400">full guided workouts · tap to log one</span>
          </div>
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

      {/* Programs (G2): community list, detail view, builder */}
      <div id="programs-section" />
      {programsLoaded && (
        <div className="bg-white rounded-2xl p-4 text-slate-950 shadow-lg shadow-black/20 space-y-2">
          <div className="flex items-center justify-between gap-2">
            <MicroLabel>Programs</MicroLabel>
            {showBuilder || openProgram ? (
              <button
                type="button"
                onClick={() => {
                  buzz();
                  setShowBuilder(false);
                  setOpenProgram(null);
                }}
                className="min-h-8 px-2.5 rounded-full bg-slate-100 text-slate-600 text-[11px] font-bold hover:bg-slate-200 transition-colors flex items-center gap-1"
              >
                <ArrowLeft size={12} />
                All programs
              </button>
            ) : (
              <button
                type="button"
                onClick={startBuilder}
                className="min-h-8 px-2.5 rounded-full bg-amber-500 text-slate-950 text-[11px] font-black hover:bg-amber-400 transition-colors flex items-center gap-1"
              >
                <Plus size={12} />
                Build a program
              </button>
            )}
          </div>

          {showBuilder ? (
            /* ---- Builder ---- */
            <div className="space-y-2">
              <input
                value={progName}
                onChange={(e) => setProgName(e.target.value)}
                placeholder="Program name (e.g. My 4-week base)"
                maxLength={80}
                aria-label="Program name"
                className={inputCls}
              />
              <input
                value={progDesc}
                onChange={(e) => setProgDesc(e.target.value)}
                placeholder="Description (optional)"
                maxLength={200}
                aria-label="Program description"
                className={inputCls}
              />
              <div className="flex gap-1.5">
                {(['home', 'gym'] as const).map((lv) => (
                  <button
                    key={lv}
                    type="button"
                    onClick={() => {
                      buzz();
                      setProgLevel(lv);
                    }}
                    aria-pressed={progLevel === lv}
                    className={`min-h-9 px-3 rounded-xl text-xs font-bold transition-colors ${
                      progLevel === lv ? 'bg-slate-950 text-white' : 'bg-slate-100 text-slate-600 hover:bg-slate-200'
                    }`}
                  >
                    {lv === 'home' ? 'At home' : 'Gym'}
                  </button>
                ))}
              </div>

              {builderRows.map((r) => (
                <div key={r.key} className="flex gap-1.5 items-center">
                  <select
                    value={r.move}
                    onChange={(e) => updateRow(r.key, { move: e.target.value })}
                    aria-label="Movement"
                    className={`${inputCls} min-h-9 flex-1 min-w-0 py-1`}
                  >
                    <option value="">Choose a move…</option>
                    {types.map((t) => (
                      <option key={t.id} value={t.id}>
                        {t.name}
                        {t.is_custom ? ' (custom)' : ''}
                      </option>
                    ))}
                  </select>
                  <input
                    inputMode="numeric"
                    value={r.sets}
                    onChange={(e) => updateRow(r.key, { sets: e.target.value.replace(/[^0-9]/g, '') })}
                    placeholder="sets"
                    aria-label="Sets"
                    className={`${inputCls} min-h-9 w-14 px-2 py-1`}
                  />
                  <input
                    inputMode="numeric"
                    value={r.reps}
                    onChange={(e) => updateRow(r.key, { reps: e.target.value.replace(/[^0-9]/g, '') })}
                    placeholder="reps"
                    aria-label="Reps"
                    className={`${inputCls} min-h-9 w-14 px-2 py-1`}
                  />
                  <input
                    inputMode="numeric"
                    value={r.day}
                    onChange={(e) => updateRow(r.key, { day: e.target.value.replace(/[^0-9]/g, '') })}
                    placeholder="day"
                    aria-label="Day"
                    className={`${inputCls} min-h-9 w-12 px-2 py-1`}
                  />
                  <button
                    type="button"
                    onClick={() => removeRow(r.key)}
                    disabled={builderRows.length <= 1}
                    aria-label="Remove move"
                    className="min-h-9 min-w-9 rounded-xl bg-slate-100 text-slate-500 hover:bg-slate-200 transition-colors flex items-center justify-center disabled:opacity-30 shrink-0"
                  >
                    <Trash2 size={14} />
                  </button>
                </div>
              ))}

              <div className="flex gap-2">
                <button
                  type="button"
                  onClick={addRow}
                  disabled={builderRows.length >= 30}
                  className="min-h-11 px-4 rounded-xl bg-slate-100 text-slate-600 text-sm font-bold hover:bg-slate-200 transition-colors disabled:opacity-40"
                >
                  + Add move
                </button>
                <button
                  type="button"
                  onClick={saveProgram}
                  disabled={programBusy || !progName.trim() || builderRows.every((r) => r.move === '')}
                  className="flex-1 min-h-11 rounded-xl bg-amber-500 text-slate-950 text-sm font-black hover:bg-amber-400 transition-colors disabled:opacity-40"
                >
                  {programBusy ? 'Saving…' : 'Save program'}
                </button>
              </div>
              <p className="text-[11px] text-slate-400">
                Day numbers group the moves into training days. Up to 30 moves.
              </p>
            </div>
          ) : openProgram ? (
            /* ---- Detail view ---- */
            <div className="space-y-2">
              <div className="flex items-start justify-between gap-2">
                <div className="min-w-0">
                  <p className="text-sm font-black">{openProgram.name}</p>
                  <p className="text-[11px] text-slate-500">
                    by {openProgram.owner_name} · {openProgram.item_count} moves over {openProgram.day_count} day
                    {openProgram.day_count === 1 ? '' : 's'}
                    {openProgram.level === 'gym' ? ' · gym' : ' · at home'}
                  </p>
                </div>
                {openProgram.is_owner && (
                  <button
                    type="button"
                    onClick={() => deleteProgram(openProgram.id)}
                    aria-label="Delete program"
                    className="min-h-9 min-w-9 rounded-xl bg-slate-100 text-slate-500 hover:bg-slate-200 transition-colors flex items-center justify-center shrink-0"
                  >
                    <Trash2 size={14} />
                  </button>
                )}
              </div>
              {openProgram.description && (
                <p className="text-xs text-slate-600 leading-relaxed">{openProgram.description}</p>
              )}

              {[...groupByDay(openProgram.items).entries()].map(([day, items]) => (
                <div key={day} className="bg-slate-50 rounded-xl p-3">
                  <p className="text-[10px] font-bold uppercase tracking-widest text-slate-400">
                    Day {day + 1}
                  </p>
                  <ul className="mt-1.5 space-y-1">
                    {items.map((it) => (
                      <li key={it.id} className="flex items-center gap-2 text-sm">
                        <span className="text-lg leading-none shrink-0" role="img" aria-label={it.move_name ?? 'move'}>
                          {it.move_emoji ?? '💪'}
                        </span>
                        <span className="font-bold truncate min-w-0">
                          {it.move_name ?? 'Move removed'}
                          {(it.sets != null || it.reps != null) && (
                            <span className="text-slate-500 font-normal">
                              {' '}
                              — {it.sets != null ? `${it.sets} sets` : ''}
                              {it.sets != null && it.reps != null ? ' × ' : ''}
                              {it.reps != null ? `${it.reps} reps` : ''}
                            </span>
                          )}
                        </span>
                      </li>
                    ))}
                  </ul>
                </div>
              ))}

              {openProgram.is_owner && (
                <button
                  type="button"
                  onClick={() => shareProgramToCircle(openProgram)}
                  className="w-full min-h-11 rounded-xl bg-amber-500 text-slate-950 text-sm font-black hover:bg-amber-400 transition-colors flex items-center justify-center gap-1.5"
                >
                  <Share2 size={15} />
                  Share to Circle
                </button>
              )}
            </div>
          ) : programs.length === 0 ? (
            <p className="text-xs text-slate-500">
              No programs yet. Build one from your favourite moves and share it with the Circle.
            </p>
          ) : (
            /* ---- List ---- */
            <ul className="space-y-1.5">
              {programs.map((p) => (
                <li key={p.id}>
                  <button
                    type="button"
                    onClick={() => openProgramDetail(p.id)}
                    className="w-full text-left bg-slate-50 hover:bg-slate-100 rounded-xl px-3 py-2.5 transition-colors flex items-center justify-between gap-2"
                  >
                    <div className="min-w-0">
                      <p className="text-sm font-bold truncate">
                        {p.name}
                        {p.is_owner && <span className="text-[10px] text-amber-600 font-black ml-1.5">yours</span>}
                      </p>
                      <p className="text-[11px] text-slate-500 truncate">
                        {p.owner_name} · {p.item_count} moves over {p.day_count} day{p.day_count === 1 ? '' : 's'}
                        {p.level === 'gym' ? ' · gym' : ''}
                      </p>
                    </div>
                    <span className="text-slate-400 text-sm shrink-0">›</span>
                  </button>
                </li>
              ))}
            </ul>
          )}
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
