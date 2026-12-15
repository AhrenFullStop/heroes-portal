import { Router, Request, Response, NextFunction } from 'express';
import { pool, q } from '../db';
import { requireAuth } from '../auth';
import type { Workout, WorkoutLog } from '../../../shared/types';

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
