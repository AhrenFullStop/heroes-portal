import { Router, Request, Response, NextFunction } from 'express';
import { pool, q } from '../db';
import { requireAuth } from '../auth';
import type { ProgramItem, Workout, WorkoutLog, WorkoutProgram } from '../../../shared/types';

// Explainer emoji per move, matched by keyword (works for seeded titles + custom names).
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

export const moveRouter = Router();

moveRouter.use(requireAuth);

moveRouter.get('/workouts', async (_req: Request, res: Response, next: NextFunction) => {
  try {
    const rows = await q<Workout>(
      'SELECT id, title, description, level, duration_min FROM workouts ORDER BY level, sort, id'
    );
    res.json({ workouts: rows });
  } catch (err) { next(err); }
});

// Movement types: seeded = workouts table; custom = per-member move_types rows.
// Exercise catalogue: individual movements with how-to + equipment class.
moveRouter.get('/exercises', async (req: Request, res: Response, next: NextFunction) => {
  try {
    const equipment = (req.query.equipment ?? '').toString();
    const rows = equipment in { none: 1, basic: 1, gym: 1 }
      ? await q<{ id: number; name: string; emoji: string; how_to: string; equipment: string; target: string | null; is_custom: boolean }>(
          `SELECT id, name, emoji, how_to, equipment, target, is_custom FROM exercises
           WHERE equipment = $1 OR is_custom = true ORDER BY is_custom DESC, name`,
          [equipment]
        )
      : await q<{ id: number; name: string; emoji: string; how_to: string; equipment: string; target: string | null; is_custom: boolean }>(
          `SELECT id, name, emoji, how_to, equipment, target, is_custom FROM exercises ORDER BY is_custom DESC, name`
        );
    res.json({ exercises: rows });
  } catch (err) { next(err); }
});

// Members can add their own exercises to the catalogue.
moveRouter.post('/exercises', async (req: Request, res: Response, next: NextFunction) => {
  try {
    const name = (req.body?.name ?? '').toString().trim();
    if (!name) { res.status(400).json({ error: 'name required' }); return; }
    const howTo = (req.body?.how_to ?? '').toString().trim() || null;
    const equipmentRaw = (req.body?.equipment ?? 'none').toString();
    const equipment = (['none', 'basic', 'gym'].includes(equipmentRaw) ? equipmentRaw : 'none') as string;
    const emoji = (req.body?.emoji ?? '💪').toString().slice(0, 8) || '💪';
    const r = await pool.query(
      `INSERT INTO exercises (name, emoji, how_to, equipment, created_by, is_custom)
       VALUES ($1, $2, $3, $4, $5, true)
       RETURNING id, name, emoji, how_to, equipment, target, is_custom`,
      [name, emoji, howTo, equipment, req.user!.id]
    );
    res.status(201).json({ exercise: r.rows[0] });
  } catch (err) { next(err); }
});

// Log individual exercises: rows into exercise_logs (optionally linked to a session log).
moveRouter.post('/exercises/log', async (req: Request, res: Response, next: NextFunction) => {
  try {
    const exerciseId = Number(req.body?.exercise_id);
    const sets = req.body?.sets != null ? Number(req.body.sets) : null;
    const reps = req.body?.reps != null ? Number(req.body.reps) : null;
    const weight = req.body?.weight_kg != null ? Number(req.body.weight_kg) : null;
    if (!exerciseId) { res.status(400).json({ error: 'exercise_id required' }); return; }
    const ex = await pool.query('SELECT id FROM exercises WHERE id = $1', [exerciseId]);
    if (ex.rows.length === 0) { res.status(404).json({ error: 'Exercise not found' }); return; }
    const r = await pool.query(
      `INSERT INTO exercise_logs (user_id, exercise_id, sets, reps, weight_kg)
       VALUES ($1, $2, $3, $4, $5)
       RETURNING id, exercise_id, sets, reps, weight_kg, logged_on::text`,
      [req.user!.id, exerciseId, sets, reps, weight]
    );
    res.status(201).json({ log: r.rows[0] });
  } catch (err) { next(err); }
});

// Recent exercise logs for the progress view.
moveRouter.get('/exercises/log', async (req: Request, res: Response, next: NextFunction) => {
  try {
    const rows = await q<{ id: number; exercise_id: number; name: string; emoji: string; sets: number | null; reps: number | null; weight_kg: number | null; logged_on: string }>(
      `SELECT el.id, el.exercise_id, e.name, e.emoji, el.sets, el.reps, el.weight_kg::float AS weight_kg, el.logged_on::text
       FROM exercise_logs el LEFT JOIN exercises e ON e.id = el.exercise_id
       WHERE el.user_id = $1
       ORDER BY el.logged_on DESC, el.id DESC LIMIT 60`,
      [req.user!.id]
    );
    res.json({ logs: rows });
  } catch (err) { next(err); }
});

// Programs: items may reference an exercise.
// (post /programs accepts exercise_id; detail returns it)

moveRouter.get('/types', async (req: Request, res: Response, next: NextFunction) => {
  try {
    const seeded = await q<{ id: number; name: string; is_custom: boolean }>(
      `SELECT id, title AS name, false AS is_custom FROM workouts ORDER BY level, sort, id`
    );
    const custom = await q<{ id: number; name: string; is_custom: boolean }>(
      'SELECT id, name, true AS is_custom FROM move_types WHERE user_id = $1 ORDER BY id DESC',
      [req.user!.id]
    );
    res.json({ types: [...seeded, ...custom] });
  } catch (err) { next(err); }
});

// Member-defined custom movement type.
moveRouter.post('/types', async (req: Request, res: Response, next: NextFunction) => {
  try {
    const name = (req.body?.name ?? '').toString().trim();
    if (!name) { res.status(400).json({ error: 'name required' }); return; }
    const existing = await pool.query('SELECT id, name FROM move_types WHERE user_id = $1 AND name = $2', [req.user!.id, name]);
    if (existing.rows.length > 0) { res.json({ type: { ...existing.rows[0], is_custom: true } }); return; }
    const r = await pool.query(
      'INSERT INTO move_types (user_id, name) VALUES ($1, $2) RETURNING id, name',
      [req.user!.id, name]
    );
    res.status(201).json({ type: { ...r.rows[0], is_custom: true } });
  } catch (err) { next(err); }
});

moveRouter.get('/logs', async (req: Request, res: Response, next: NextFunction) => {
  try {
    const logs = await q<WorkoutLog>(
      `SELECT wl.id, wl.workout_id, wl.move_type_id, wl.note, wl.done_on::text,
              e.weight_kg::float AS weight_kg, e.reps AS reps
       FROM workout_logs wl
       LEFT JOIN move_logs_extras e ON e.move_log_id = wl.id
       WHERE wl.user_id = $1 AND wl.done_on >= (CURRENT_DATE - INTERVAL '29 days')
       ORDER BY wl.done_on DESC LIMIT 60`,
      [req.user!.id]
    );
    const weekRes = await pool.query<{ n: number }>(
      `SELECT COUNT(*)::int AS n FROM workout_logs
       WHERE user_id = $1 AND done_on >= (CURRENT_DATE - INTERVAL '6 days')`,
      [req.user!.id]
    );
    res.json({ logs, this_week: weekRes.rows[0]?.n ?? 0 });
  } catch (err) { next(err); }
});

moveRouter.post('/logs', async (req: Request, res: Response, next: NextFunction) => {
  try {
    const workoutId = req.body?.workout_id != null ? Number(req.body.workout_id) : null;
    const moveTypeId = req.body?.move_type_id != null ? Number(req.body.move_type_id) : null;
    const note = (req.body?.note ?? '').toString().trim() || null;
    if (workoutId != null) {
      const w = await pool.query('SELECT id FROM workouts WHERE id = $1', [workoutId]);
      if (w.rows.length === 0) { res.status(404).json({ error: 'Workout not found' }); return; }
    }
    if (moveTypeId != null) {
      // Custom movement type: must exist and belong to the caller.
      const t = await pool.query('SELECT id FROM move_types WHERE id = $1 AND user_id = $2', [moveTypeId, req.user!.id]);
      if (t.rows.length === 0) { res.status(404).json({ error: 'Movement type not found' }); return; }
    }
    if (workoutId == null && moveTypeId == null && !note) { res.status(400).json({ error: 'workout_id, move_type_id or note required' }); return; }
    const r = await pool.query(
      'INSERT INTO workout_logs (user_id, workout_id, move_type_id, note) VALUES ($1, $2, $3, $4) RETURNING id, workout_id, move_type_id, note, done_on::text',
      [req.user!.id, workoutId, moveTypeId, note]
    );
    const logId = r.rows[0].id;
    const weightKg = req.body?.weight_kg != null ? Number(req.body.weight_kg) : null;
    const reps = req.body?.reps != null ? Number(req.body.reps) : null;
    if (weightKg != null || reps != null) {
      await pool.query(
        `INSERT INTO move_logs_extras (move_log_id, weight_kg, reps) VALUES ($1, $2, $3)
         ON CONFLICT (move_log_id) DO UPDATE SET weight_kg = EXCLUDED.weight_kg, reps = EXCLUDED.reps`,
        [logId, weightKg, reps]
      );
    }
    const weekRes = await pool.query<{ n: number }>(
      `SELECT COUNT(*)::int AS n FROM workout_logs
       WHERE user_id = $1 AND done_on >= (CURRENT_DATE - INTERVAL '6 days')`,
      [req.user!.id]
    );
    res.status(201).json({ log: r.rows[0], this_week: weekRes.rows[0]?.n ?? 0 });
  } catch (err) { next(err); }
});

// ---- Programs (G2) ----

interface ProgramItemInput {
  move_type_id: number | null;
  workout_id: number | null;
  exercise_id: number | null;
  day_index: number;
  sets: number | null;
  reps: number | null;
  position: number;
}

function normalizeInt(v: unknown): number | null {
  if (v == null) return null;
  const n = Number(v);
  return Number.isFinite(n) && n > 0 ? Math.floor(n) : null;
}

moveRouter.get('/programs', async (req: Request, res: Response, next: NextFunction) => {
  try {
    const programs = await q<WorkoutProgram>(
      `SELECT p.id, p.owner_id, p.name, p.description, p.level, p.created_at::text,
              u.display_name AS owner_name,
              COUNT(i.id)::int AS item_count,
              COUNT(DISTINCT i.day_index)::int AS day_count,
              (p.owner_id = $1) AS is_owner
       FROM workout_programs p
       JOIN users u ON u.id = p.owner_id
       LEFT JOIN workout_program_items i ON i.program_id = p.id
       GROUP BY p.id, u.display_name
       ORDER BY (p.owner_id = $1) DESC, p.created_at DESC, p.id DESC`,
      [req.user!.id]
    );
    res.json({ programs });
  } catch (err) { next(err); }
});

moveRouter.get('/programs/:id', async (req: Request, res: Response, next: NextFunction) => {
  try {
    const id = Number(req.params.id);
    if (!Number.isInteger(id)) { res.status(404).json({ error: 'Program not found' }); return; }
    const progs = await q<WorkoutProgram>(
      `SELECT p.id, p.owner_id, p.name, p.description, p.level, p.created_at::text,
              u.display_name AS owner_name, (p.owner_id = $2) AS is_owner,
              (SELECT COUNT(*)::int FROM workout_program_items i WHERE i.program_id = p.id) AS item_count,
              (SELECT COUNT(DISTINCT day_index)::int FROM workout_program_items i WHERE i.program_id = p.id) AS day_count
       FROM workout_programs p JOIN users u ON u.id = p.owner_id
       WHERE p.id = $1`,
      [id, req.user!.id]
    );
    const program = progs[0];
    if (!program) { res.status(404).json({ error: 'Program not found' }); return; }
    const items = await q<ProgramItem>(
      `SELECT i.id, i.move_type_id, i.workout_id, i.exercise_id, i.day_index, i.sets, i.reps, i.position,
              COALESCE(e.name, mt.name, w.title) AS move_name,
              COALESCE(e.emoji, NULL) AS move_emoji_db
       FROM workout_program_items i
       LEFT JOIN exercises e ON e.id = i.exercise_id
       LEFT JOIN move_types mt ON mt.id = i.move_type_id
       LEFT JOIN workouts w ON w.id = i.workout_id
       WHERE i.program_id = $1
       ORDER BY i.day_index, i.position, i.id`,
      [id]
    );
    res.json({
      program: {
        ...program,
        items: items.map((it) => ({ ...it, move_emoji: (it as { move_emoji_db?: string | null }).move_emoji_db ?? (it.move_name ? moveEmoji(it.move_name) : null) })),
      },
    });
  } catch (err) { next(err); }
});

moveRouter.post('/programs', async (req: Request, res: Response, next: NextFunction) => {
  try {
    const name = (req.body?.name ?? '').toString().trim();
    const description = (req.body?.description ?? '').toString().trim();
    const level = req.body?.level === 'gym' ? 'gym' : 'home';
    if (!name) { res.status(400).json({ error: 'name required' }); return; }
    const rawItems = Array.isArray(req.body?.items) ? req.body.items : [];
    if (rawItems.length < 1 || rawItems.length > 30) {
      res.status(400).json({ error: '1 to 30 items required' }); return;
    }
    const items: ProgramItemInput[] = [];
    for (let i = 0; i < rawItems.length; i++) {
      const raw = rawItems[i];
      const moveTypeId = raw?.move_type_id != null ? Number(raw.move_type_id) : null;
      const workoutId = raw?.workout_id != null ? Number(raw.workout_id) : null;
      const exerciseId = raw?.exercise_id != null ? Number(raw.exercise_id) : null;
      const refs = [moveTypeId, workoutId, exerciseId].filter((v) => v != null);
      if (refs.length !== 1) {
        res.status(400).json({ error: `item ${i + 1}: exactly one of exercise_id, move_type_id or workout_id required` });
        return;
      }
      const dayIndex = normalizeInt(raw?.day_index) ?? 0;
      items.push({
        move_type_id: moveTypeId,
        workout_id: workoutId,
        exercise_id: exerciseId,
        day_index: Math.min(dayIndex, 365),
        sets: normalizeInt(raw?.sets),
        reps: normalizeInt(raw?.reps),
        position: i,
      });
    }
    // Ownership check for custom types; seeded workouts must exist.
    const moveTypeIds = [...new Set(items.map((it) => it.move_type_id).filter((v): v is number => v != null))];
    if (moveTypeIds.length > 0) {
      const owned = await q<{ id: number }>(
        `SELECT id FROM move_types WHERE id = ANY($1::int[]) AND user_id = $2`,
        [moveTypeIds, req.user!.id]
      );
      if (owned.length !== moveTypeIds.length) { res.status(400).json({ error: 'unknown move_type_id' }); return; }
    }
    const workoutIds = [...new Set(items.map((it) => it.workout_id).filter((v): v is number => v != null))];
    if (workoutIds.length > 0) {
      const seeded = await q<{ id: number }>('SELECT id FROM workouts WHERE id = ANY($1::int[])', [workoutIds]);
      if (seeded.length !== workoutIds.length) { res.status(400).json({ error: 'unknown workout_id' }); return; }
    }
    const client = await pool.connect();
    try {
      await client.query('BEGIN');
      const prog = await client.query<{ id: number }>(
        'INSERT INTO workout_programs (owner_id, name, description, level) VALUES ($1, $2, $3, $4) RETURNING id',
        [req.user!.id, name, description, level]
      );
      const programId = prog.rows[0].id;
      const values: unknown[] = [programId];
      const tuples = items.map((it, idx) => {
        const b = idx * 7;
        values.push(it.move_type_id, it.workout_id, it.exercise_id, it.day_index, it.sets, it.reps, idx);
        return `($1, $${b + 2}, $${b + 3}, $${b + 4}, $${b + 5}, $${b + 6}, $${b + 7}, $${b + 8})`;
      });
      await client.query(
        `INSERT INTO workout_program_items (program_id, move_type_id, workout_id, exercise_id, day_index, sets, reps, position)
         VALUES ${tuples.join(', ')}`,
        values
      );
      await client.query('COMMIT');
      res.status(201).json({ program: { id: programId, name, description, level } });
    } catch (txErr) {
      await client.query('ROLLBACK').catch(() => undefined);
      throw txErr;
    } finally {
      client.release();
    }
  } catch (err) { next(err); }
});

moveRouter.delete('/programs/:id', async (req: Request, res: Response, next: NextFunction) => {
  try {
    const id = Number(req.params.id);
    if (!Number.isInteger(id)) { res.status(404).json({ error: 'Program not found' }); return; }
    const r = await pool.query(
      'DELETE FROM workout_programs WHERE id = $1 AND owner_id = $2',
      [id, req.user!.id]
    );
    if (r.rowCount === 0) { res.status(404).json({ error: 'Program not found or not yours' }); return; }
    res.json({ ok: true });
  } catch (err) { next(err); }
});

