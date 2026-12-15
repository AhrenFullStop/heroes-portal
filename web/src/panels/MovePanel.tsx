import { useEffect, useMemo, useState } from 'react';
import { motion } from 'motion/react';
import { ArrowLeft, CheckCircle2, ChevronRight, ClipboardList, Clock, Dumbbell, Flame, Plus, Share2, Trash2 } from 'lucide-react';
import { api } from '../api';
import type { Exercise, MoveType, ProgramItem, Workout, WorkoutLog, WorkoutProgram, WorkoutProgramDetail } from '../../../shared/types';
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

/** A recent individual-exercise log from GET /move/exercises/log. */
interface ExerciseLog {
  id: number;
  exercise_id: number;
  name: string;
  emoji: string;
  sets: number | null;
  reps: number | null;
  weight_kg: number | null;
  logged_on: string;
}

const EQUIPMENT_LABELS: Record<Exercise['equipment'], string> = {
  none: 'At home',
  basic: 'Basic kit',
  gym: 'Gym',
};

interface BuilderRow {
  key: number;
  exercise: string; // exercises list id as string, '' = none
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

/** Logged entries (workout sessions + individual exercises) per day over the last 30 days, oldest first. */
function perDayCounts(dates: string[]): { date: string; n: number }[] {
  const byDate = new Map<string, number>();
  for (const d of dates) {
    const key = d.slice(0, 10);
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
  const [exercises, setExercises] = useState<Exercise[]>([]);
  const [exLogs, setExLogs] = useState<ExerciseLog[]>([]);
  const [loaded, setLoaded] = useState(false);
  const [error, setError] = useState(false);
  const [loggedIds, setLoggedIds] = useState<Set<number>>(new Set());

  // Exercise logging (the primary surface): equipment filter + selected exercise
  const [selectedExerciseId, setSelectedExerciseId] = useState<number | null>(null);
  const [weight, setWeight] = useState('');
  const [sets, setSets] = useState('');
  const [reps, setReps] = useState('');
  const [loggingExercise, setLoggingExercise] = useState(false);

  // "+ custom" inline exercise creation
  const [showCustomInput, setShowCustomInput] = useState(false);
  const [newExerciseName, setNewExerciseName] = useState('');
  const [newExerciseHowTo, setNewExerciseHowTo] = useState('');
  const [addingExercise, setAddingExercise] = useState(false);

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
  const [progLevel, setProgLevel] = useState<Exercise['equipment']>('none');
  const [builderRows, setBuilderRows] = useState<BuilderRow[]>([]);
  const [equipmentFilter, setEquipmentFilter] = useState<Exercise['equipment']>('none');
  const [howToExpanded, setHowToExpanded] = useState(false);

  useEffect(() => {
    let alive = true;
    Promise.all([
      api.get<{ workouts: Workout[] }>('/move/workouts'),
      api.get<{ logs: WorkoutLog[]; this_week: number }>('/move/logs?limit=30'),
      api.get<{ types: MoveType[] }>('/move/types'),
      api.get<{ exercises: Exercise[] }>('/move/exercises'),
      api.get<{ logs: ExerciseLog[] }>('/move/exercises/log'),
    ])
      .then(([w, l, t, ex, exl]) => {
        if (!alive) return;
        setWorkouts(w.workouts);
        setLogs(l.logs);
        setTypes(t.types);
        setExercises(ex.exercises);
        setExLogs(exl.logs);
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

  // Exercises available in the picker, filtered by the selected equipment chip.
  const visibleExercises = useMemo(
    () => exercises.filter((e) => e.equipment === equipmentFilter),
    [exercises, equipmentFilter]
  );
  const selectedExercise = exercises.find((e) => e.id === selectedExerciseId) ?? null;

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
    setBuilderRows([{ key: builderKeySeq++, exercise: '', sets: '', reps: '', day: '1' }]);
    setProgName('');
    setProgDesc('');
    setProgLevel('none');
  }

  function updateRow(key: number, patch: Partial<BuilderRow>): void {
    setBuilderRows((rows) => rows.map((r) => (r.key === key ? { ...r, ...patch } : r)));
  }

  function addRow(): void {
    buzz();
    setBuilderRows((rows) => [
      ...rows,
      { key: builderKeySeq++, exercise: '', sets: '', reps: '', day: String(rows.length ? Number(rows[rows.length - 1].day) || 1 : 1) },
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
        const id = Number(r.exercise);
        if (!Number.isFinite(id) || id <= 0) return null;
        return {
          exercise_id: id,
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

  // Weekly count, computed client-side from the last 7 days of both log kinds.
  const weekCount =
    logs.filter((l) => inLast7d(l.done_on)).length + exLogs.filter((l) => inLast7d(l.logged_on)).length;

  const dayCounts = useMemo(
    () => perDayCounts([...logs.map((l) => l.done_on), ...exLogs.map((l) => l.logged_on)]),
    [logs, exLogs]
  );
  const recentEx = exLogs.slice(0, 6);
  const recentSessions = logs.slice(0, 3);

  function offerShare(label: string, bits: string[]) {
    setSharePrompt({
      message: bits.length ? `Logged: ${label} — ${bits.join(' ')}` : `Logged: ${label}`,
    });
  }

  function parseNum(s: string): number | null {
    if (s.trim() === '') return null;
    const n = Number(s);
    return Number.isFinite(n) && n > 0 ? n : null;
  }

  async function createCustomExercise(e: React.FormEvent) {
    e.preventDefault();
    const name = newExerciseName.trim();
    if (addingExercise || !name) return;
    buzz();
    setAddingExercise(true);
    try {
      const r = await api.post<{ exercise: Exercise }>('/move/exercises', {
        name,
        how_to: newExerciseHowTo.trim() || undefined,
        equipment: equipmentFilter,
      });
      setExercises((xs) => [...xs, r.exercise]);
      setSelectedExerciseId(r.exercise.id);
      setNewExerciseName('');
      setNewExerciseHowTo('');
      setShowCustomInput(false);
    } catch {
      // Exercise creation is best-effort; the picker stays usable.
    } finally {
      setAddingExercise(false);
    }
  }

  async function logExercise() {
    if (loggingExercise || selectedExerciseId == null) return;
    buzz();
    setLoggingExercise(true);
    const setsN = parseNum(sets);
    const repsN = parseNum(reps);
    const body: Record<string, unknown> = { exercise_id: selectedExerciseId };
    if (setsN != null) body.sets = setsN;
    if (repsN != null) body.reps = repsN;
    try {
      const r = await api.post<{ log: ExerciseLog }>('/move/exercises/log', body);
      setExLogs((ls) => [r.log, ...ls]);
      const ex = exercises.find((x) => x.id === selectedExerciseId);
      const bits: string[] = [];
      if (setsN != null) bits.push(`${setsN}×${repsN ?? '?'}`);
      const weightKg = parseNum(weight);
      if (weightKg != null) bits.push(`@ ${weightKg}kg`);
      offerShare(ex ? ex.name : 'Exercise', bits);
      setSets('');
      setReps('');
      setWeight('');
    } catch {
      // Leave the inputs as-is so the member can retry.
    } finally {
      setLoggingExercise(false);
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
      offerShare(w.title, []);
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
          <MicroLabel>{weekCount === 1 ? 'log this week' : 'logs this week'}</MicroLabel>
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

      {/* Log an exercise: exercise-first picker + how-to explainer + strength extras */}
      {loaded && exercises.length > 0 && (
        <div className="bg-white rounded-2xl p-4 text-slate-950 shadow-lg shadow-black/20 space-y-2">
          <MicroLabel>Log an exercise</MicroLabel>

          {/* Equipment filter chips: same chip pattern as before, now over the exercise catalogue */}
          <div className="flex gap-1.5">
            {(['none', 'basic', 'gym'] as const).map((eq) => (
              <button
                key={eq}
                type="button"
                onClick={() => {
                  buzz();
                  setEquipmentFilter(eq);
                }}
                aria-pressed={equipmentFilter === eq}
                className={`min-h-8 px-2.5 rounded-full text-[11px] font-bold transition-colors ${
                  equipmentFilter === eq
                    ? 'bg-slate-950 text-white'
                    : 'bg-slate-100 text-slate-600 hover:bg-slate-200'
                }`}
              >
                {EQUIPMENT_LABELS[eq]}
              </button>
            ))}
          </div>

          <div className="flex gap-2">
            <select
              value={selectedExerciseId ?? ''}
              onChange={(e) => {
                buzz();
                setSelectedExerciseId(e.target.value === '' ? null : Number(e.target.value));
                setHowToExpanded(false);
              }}
              aria-label="Exercise"
              className={`${inputCls} flex-1 min-w-0`}
            >
              <option value="">Choose an exercise…</option>
              {visibleExercises.map((ex) => (
                <option key={ex.id} value={ex.id}>
                  {ex.emoji} {ex.name}
                  {ex.is_custom ? ' (custom)' : ''}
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
            <form onSubmit={createCustomExercise} className="space-y-2">
              <input
                value={newExerciseName}
                onChange={(e) => setNewExerciseName(e.target.value)}
                placeholder="e.g. Bench press"
                maxLength={60}
                aria-label="New exercise name"
                className={`${inputCls} flex-1 min-w-0`}
              />
              <input
                value={newExerciseHowTo}
                onChange={(e) => setNewExerciseHowTo(e.target.value)}
                placeholder="How to do it (optional)"
                maxLength={200}
                aria-label="How to do the exercise"
                className={`${inputCls} flex-1 min-w-0`}
              />
              <button
                type="submit"
                disabled={addingExercise || !newExerciseName.trim()}
                className="min-h-11 w-full px-4 rounded-xl bg-amber-500 text-slate-950 text-sm font-black hover:bg-amber-400 transition-colors disabled:opacity-40"
              >
                {addingExercise ? '…' : 'Add exercise'}
              </button>
            </form>
          )}

          {/* Explainer: emoji + how_to for the selected exercise, clamped to 2 lines with a "more" tap */}
          {selectedExercise && (
            <div className="flex items-start gap-3 bg-slate-50 rounded-xl px-3 py-2.5">
              <span className="text-3xl leading-none shrink-0" role="img" aria-label={selectedExercise.name}>
                {selectedExercise.emoji}
              </span>
              <div className="min-w-0">
                <p className="text-sm font-bold truncate">{selectedExercise.name}</p>
                {selectedExercise.how_to && (
                  <p
                    className={`text-[11px] text-slate-500 leading-snug mt-0.5 ${
                      howToExpanded ? '' : 'line-clamp-2'
                    }`}
                  >
                    {selectedExercise.how_to}
                  </p>
                )}
                {selectedExercise.how_to && selectedExercise.how_to.length > 90 && (
                  <button
                    type="button"
                    onClick={() => {
                      buzz();
                      setHowToExpanded((v) => !v);
                    }}
                    className="text-[11px] font-bold text-amber-600 hover:text-amber-700 mt-0.5"
                  >
                    {howToExpanded ? 'less' : 'more'}
                  </button>
                )}
              </div>
            </div>
          )}

          <div className="grid grid-cols-3 gap-2">
            <input
              inputMode="numeric"
              value={sets}
              onChange={(e) => setSets(e.target.value.replace(/[^0-9]/g, ''))}
              placeholder="Sets"
              aria-label="Sets"
              className={inputCls}
            />
            <input
              inputMode="numeric"
              value={reps}
              onChange={(e) => setReps(e.target.value.replace(/[^0-9]/g, ''))}
              placeholder="Reps"
              aria-label="Repetitions"
              className={inputCls}
            />
            <input
              inputMode="decimal"
              value={weight}
              onChange={(e) => setWeight(e.target.value.replace(/[^0-9.]/g, ''))}
              placeholder="kg"
              aria-label="Weight in kilograms"
              className={inputCls}
            />
          </div>

          <button
            type="button"
            onClick={logExercise}
            disabled={loggingExercise || selectedExerciseId == null}
            className="w-full min-h-12 rounded-xl bg-amber-500 text-slate-950 text-sm font-black hover:bg-amber-400 transition-colors disabled:opacity-40"
          >
            {loggingExercise ? 'Logging…' : 'Log it'}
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
                {(['none', 'basic', 'gym'] as const).map((eq) => (
                  <button
                    key={eq}
                    type="button"
                    onClick={() => {
                      buzz();
                      setProgLevel(eq);
                    }}
                    aria-pressed={progLevel === eq}
                    className={`min-h-9 px-3 rounded-xl text-xs font-bold transition-colors ${
                      progLevel === eq ? 'bg-slate-950 text-white' : 'bg-slate-100 text-slate-600 hover:bg-slate-200'
                    }`}
                  >
                    {EQUIPMENT_LABELS[eq]}
                  </button>
                ))}
              </div>

              {builderRows.map((r) => {
                const rowEx = exercises.find((x) => x.id === Number(r.exercise)) ?? null;
                return (
                  <div key={r.key} className="flex gap-1.5 items-center">
                    <select
                      value={r.exercise}
                      onChange={(e) => updateRow(r.key, { exercise: e.target.value })}
                      aria-label="Exercise"
                      className={`${inputCls} min-h-9 flex-1 min-w-0 py-1`}
                    >
                      <option value="">Choose an exercise…</option>
                      {exercises.map((ex) => (
                        <option key={ex.id} value={ex.id}>
                          {ex.emoji} {ex.name}
                          {ex.is_custom ? ' (custom)' : ''}
                        </option>
                      ))}
                    </select>
                    {rowEx && (
                      <span
                        className="text-lg leading-none shrink-0"
                        role="img"
                        aria-label={rowEx.name}
                      >
                        {rowEx.emoji}
                      </span>
                    )}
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
                      aria-label="Remove exercise"
                      className="min-h-9 min-w-9 rounded-xl bg-slate-100 text-slate-500 hover:bg-slate-200 transition-colors flex items-center justify-center disabled:opacity-30 shrink-0"
                    >
                      <Trash2 size={14} />
                    </button>
                  </div>
                );
              })}

              <div className="flex gap-2">
                <button
                  type="button"
                  onClick={addRow}
                  disabled={builderRows.length >= 30}
                  className="min-h-11 px-4 rounded-xl bg-slate-100 text-slate-600 text-sm font-bold hover:bg-slate-200 transition-colors disabled:opacity-40"
                >
                  + Add exercise
                </button>
                <button
                  type="button"
                  onClick={saveProgram}
                  disabled={programBusy || !progName.trim() || builderRows.every((r) => r.exercise === '')}
                  className="flex-1 min-h-11 rounded-xl bg-amber-500 text-slate-950 text-sm font-black hover:bg-amber-400 transition-colors disabled:opacity-40"
                >
                  {programBusy ? 'Saving…' : 'Save program'}
                </button>
              </div>
              <p className="text-[11px] text-slate-400">
                Day numbers group the exercises into training days. Up to 30 exercises.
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
              {[...groupByDay(openProgram.items).entries()].map(([day, items]) => (
                <div key={day} className="bg-slate-50 rounded-xl p-3">
                  <p className="text-[10px] font-bold uppercase tracking-widest text-slate-400">
                    Day {day + 1}
                  </p>
                  <ul className="mt-1.5 space-y-1">
                    {items.map((it) => (
                      <li key={it.id} className="flex items-center gap-2 text-sm">
                        <span
                          className="text-lg leading-none shrink-0"
                          role="img"
                          aria-label={it.move_name ?? 'exercise'}
                        >
                          {it.move_emoji_db ?? it.move_emoji ?? '💪'}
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
      {/* Progress: 30-day chart + recent exercise logs + recent sessions */}
      {loaded && !error && (logs.length > 0 || exLogs.length > 0) && (
        <div className="bg-white rounded-2xl p-4 text-slate-950 shadow-lg shadow-black/20 space-y-3">
          <MicroLabel>Last 30 days</MicroLabel>
          <svg
            viewBox="0 0 100 30"
            className="w-full h-12"
            role="img"
            aria-label="Exercises and sessions logged per day, last 30 days"
            preserveAspectRatio="none"
          >
            <line x1="0" y1="26" x2="100" y2="26" className="stroke-slate-200" strokeWidth="0.5" />
            <path d={linePath} fill="none" className="stroke-amber-500" strokeWidth="1.5" strokeLinejoin="round" />
            {chartPts.map(
              (p, i) =>
                p.n > 0 && <circle key={i} cx={p.x} cy={p.y} r="1.2" className="fill-amber-500" />
            )}
          </svg>

          {recentEx.length > 0 && (
            <div>
              <MicroLabel>Recent exercises</MicroLabel>
              <ul className="mt-1.5 space-y-1.5">
                {recentEx.map((l) => {
                  const bits: string[] = [];
                  if (l.sets != null) bits.push(`${l.sets}×${l.reps ?? '?'}`);
                  if (l.weight_kg != null) bits.push(`@ ${l.weight_kg}kg`);
                  return (
                    <li key={l.id} className="flex items-center justify-between gap-2 text-sm">
                      <span className="font-bold truncate">
                        {l.emoji} {l.name}
                        {bits.length > 0 && (
                          <span className="text-slate-500 font-normal"> — {bits.join(' ')}</span>
                        )}
                      </span>
                      <span className="text-[11px] text-slate-400 shrink-0">{l.logged_on.slice(0, 10)}</span>
                    </li>
                  );
                })}
              </ul>
            </div>
          )}

          {recentSessions.length > 0 && (
            <div>
              <MicroLabel>Recent sessions</MicroLabel>
              <ul className="mt-1.5 space-y-1.5">
                {recentSessions.map((l) => (
                  <li key={l.id} className="flex items-center justify-between gap-2 text-sm">
                    <span className="font-bold truncate">{logLabel(l, workouts, types)}</span>
                    <span className="text-[11px] text-slate-400 shrink-0">{l.done_on.slice(0, 10)}</span>
                  </li>
                ))}
              </ul>
            </div>
          )}
        </div>
      )}
    </PanelMount>
  );
}
