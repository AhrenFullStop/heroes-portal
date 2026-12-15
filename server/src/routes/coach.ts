import { Router, Request, Response, NextFunction } from 'express';
import { pool, q } from '../db';
import { requireAuth, requireAdmin } from '../auth';
import type { CoachCase, CoachCaseReport } from '../../../shared/types';

export const coachRouter = Router();

coachRouter.use(requireAuth);

// Coach tier gate: coaches and admins. Resolves against the REAL identity so a
// member never gains coach powers (even if an admin is viewing as them).
export function requireCoach(req: Request, res: Response, next: NextFunction): void {
  const role = (req as any).realUser?.role ?? req.user?.role;
  if (role !== 'coach' && role !== 'admin') {
    res.status(403).json({ error: 'Coach access required' });
    return;
  }
  next();
}

// ---- Member side -----------------------------------------------------------

// Member's case + DM thread with their assigned coach (conversations ride
// direct_messages: member <-> coach, no separate inbox surface).
coachRouter.get('/my-cases', async (req: Request, res: Response, next: NextFunction) => {
  try {
    const rows = await q<CoachCase>(
      `SELECT c.id, c.user_id, c.coach_id, u2.display_name AS coach_name, c.status, c.severity,
              c.mood, c.notes, c.created_at::text, c.claimed_at::text, c.closed_at::text
       FROM coach_cases c LEFT JOIN users u2 ON u2.id = c.coach_id
       WHERE c.user_id = $1 ORDER BY c.created_at DESC`,
      [req.user!.id]
    );
    res.json({ cases: rows });
  } catch (err) { next(err); }
});

// Member's DM thread with their assigned coach. Most recent case (any status);
// nothing to show until a coach has claimed it.
coachRouter.get('/thread', async (req: Request, res: Response, next: NextFunction) => {
  try {
    const caseRes = await pool.query<{ coach_id: number | null }>(
      `SELECT coach_id FROM coach_cases
       WHERE user_id = $1 ORDER BY created_at DESC LIMIT 1`,
      [req.user!.id]
    );
    const c = caseRes.rows[0];
    if (!c || c.coach_id == null) {
      res.json({ messages: [] });
      return;
    }
    const msgs = await pool.query<{ id: number; from_user: number; content: string; created_at: string }>(
      `SELECT id, from_user, content, created_at::text
       FROM direct_messages
       WHERE (from_user = $1 AND to_user = $2) OR (from_user = $2 AND to_user = $1)
       ORDER BY created_at ASC LIMIT 200`,
      [req.user!.id, c.coach_id]
    );
    res.json({
      messages: msgs.rows.map(m => ({
        id: m.id,
        direction: m.from_user === req.user!.id ? 'to_coach' : 'from_coach',
        content: m.content,
        created_at: m.created_at,
      })),
    });
  } catch (err) { next(err); }
});

coachRouter.get('/my-case', async (req: Request, res: Response, next: NextFunction) => {
  try {
    const rows = await q<{
      id: number; user_id: number; coach_id: number | null; coach_name: string | null;
      status: string; severity: string | null; mood: string | null; notes: string | null;
    }>(
      `SELECT c.id, c.user_id, c.coach_id, u2.display_name AS coach_name, c.status, c.severity,
              c.mood, c.notes
       FROM coach_cases c LEFT JOIN users u2 ON u2.id = c.coach_id
       WHERE c.user_id = $1 ORDER BY c.created_at DESC LIMIT 1`,
      [req.user!.id]
    );
    res.json({ case: rows[0] ?? null });
  } catch (err) { next(err); }
});

// Member sends a message to their coach over DMs. Find-or-create the case;
// 409 until a coach claims it so no DM is inserted into the void.
coachRouter.post('/messages', async (req: Request, res: Response, next: NextFunction) => {
  try {
    const content = (req.body?.content ?? '').toString().trim();
    if (!content) {
      res.status(400).json({ error: 'content required' });
      return;
    }
    const caseRes = await pool.query<{ id: number; coach_id: number | null }>(
      `SELECT id, coach_id FROM coach_cases
       WHERE user_id = $1 AND status IN ('open','claimed')
       ORDER BY created_at DESC LIMIT 1`,
      [req.user!.id]
    );
    let c = caseRes.rows[0];
    if (!c) {
      const created = await pool.query<{ id: number; coach_id: null }>(
        `INSERT INTO coach_cases (user_id, status, notes)
         VALUES ($1, 'open', 'Member started a coach conversation')
         RETURNING id, coach_id`,
        [req.user!.id]
      );
      c = created.rows[0];
    }
    if (c.coach_id == null) {
      res.status(409).json({
        error: 'no_coach_yet',
        message: 'A coach will pick this up shortly. Check back soon.',
      });
      return;
    }
    const sent = await pool.query<{ id: number; content: string; created_at: string }>(
      `INSERT INTO direct_messages (from_user, to_user, content)
       VALUES ($1, $2, $3)
       RETURNING id, content, created_at::text`,
      [req.user!.id, c.coach_id, content]
    );
    const m = sent.rows[0];
    res.status(201).json({
      id: m.id,
      direction: 'to_coach',
      content: m.content,
      created_at: m.created_at,
    });
  } catch (err) { next(err); }
});


// ---- Coach side ------------------------------------------------------------

const coachGate = requireCoach;

// List open cases + cases claimed by me.
coachRouter.get('/cases', coachGate, async (req: Request, res: Response, next: NextFunction) => {
  try {
    const open = await q<(CoachCase & { member_name: string; username: string })>(
      `SELECT c.id, c.user_id, u.display_name AS member_name, u.username, c.coach_id,
              c.status, c.severity, c.mood, c.notes, c.created_at::text, c.claimed_at::text, c.closed_at::text
       FROM coach_cases c JOIN users u ON u.id = c.user_id
       WHERE c.status = 'open'
       ORDER BY c.created_at ASC`
    );
    const mine = await q<(CoachCase & { member_name: string; username: string })>(
      `SELECT c.id, c.user_id, u.display_name AS member_name, u.username, c.coach_id,
              c.status, c.severity, c.mood, c.notes, c.created_at::text, c.claimed_at::text, c.closed_at::text
       FROM coach_cases c JOIN users u ON u.id = c.user_id
       WHERE c.coach_id = $1 AND c.status IN ('claimed','closed')
       ORDER BY c.claimed_at DESC`,
      [req.user!.id]
    );
    res.json({ open, mine });
  } catch (err) { next(err); }
});

// Claim an open case (first coach to claim owns it).
coachRouter.post('/cases/:id/claim', coachGate, async (req: Request, res: Response, next: NextFunction) => {
  try {
    const r = await pool.query(
      `UPDATE coach_cases SET coach_id = $1, status = 'claimed', claimed_at = now()
       WHERE id = $2 AND status = 'open' RETURNING id`,
      [req.user!.id, Number(req.params.id)]
    );
    if (r.rows.length === 0) { res.status(409).json({ error: 'Case already claimed or closed' }); return; }
    res.json({ ok: true });
  } catch (err) { next(err); }
});

// File a case report (mood board): severity, mood, notes. Visible to admins immediately.
coachRouter.post('/cases/:id/report', coachGate, async (req: Request, res: Response, next: NextFunction) => {
  try {
    const severity = (req.body?.severity ?? '').toString();
    const mood = (req.body?.mood ?? '').toString().trim() || null;
    const notes = (req.body?.notes ?? '').toString().trim() || null;
    if (!['low', 'medium', 'high', 'critical'].includes(severity)) {
      res.status(400).json({ error: 'severity must be low|medium|high|critical' }); return;
    }
    const owned = await pool.query(
      'SELECT id FROM coach_cases WHERE id = $1 AND coach_id = $2',
      [Number(req.params.id), req.user!.id]
    );
    if (owned.rows.length === 0) { res.status(404).json({ error: 'Case not yours' }); return; }
    await pool.query(
      'UPDATE coach_cases SET severity = $1, mood = $2, notes = $3 WHERE id = $4',
      [severity, mood, notes, Number(req.params.id)]
    );
    res.json({ ok: true });
  } catch (err) { next(err); }
});

// Close a case.
coachRouter.post('/cases/:id/close', coachGate, async (req: Request, res: Response, next: NextFunction) => {
  try {
    const r = await pool.query(
      `UPDATE coach_cases SET status = 'closed', closed_at = now()
       WHERE id = $1 AND coach_id = $2 AND status = 'claimed' RETURNING id`,
      [Number(req.params.id), req.user!.id]
    );
    if (r.rows.length === 0) { res.status(404).json({ error: 'Case not open for you' }); return; }
    res.json({ ok: true });
  } catch (err) { next(err); }
});

// ---- Admin side ------------------------------------------------------------

// Reallocate: assign/reassign a case to a coach (or unassign with coach_id null).
coachRouter.patch('/cases/:id/assign', requireAdmin, async (req: Request, res: Response, next: NextFunction) => {
  try {
    const coachId = req.body?.coach_id === null ? null : Number(req.body?.coach_id);
    if (coachId !== null) {
      const c = await pool.query("SELECT id FROM users WHERE id = $1 AND role IN ('coach','admin')", [coachId]);
      if (c.rows.length === 0) { res.status(404).json({ error: 'Coach not found' }); return; }
    }
    const r = await pool.query(
      `UPDATE coach_cases SET coach_id = $1::integer,
              status = CASE WHEN $1::integer IS NULL THEN 'open' ELSE 'claimed' END,
              claimed_at = CASE WHEN $1::integer IS NULL THEN NULL ELSE COALESCE(claimed_at, now()) END
       WHERE id = $2::integer RETURNING id`,
      [coachId, Number(req.params.id)]
    );
    if (r.rows.length === 0) { res.status(404).json({ error: 'Case not found' }); return; }
    res.json({ ok: true });
  } catch (err) { next(err); }
});

// Admin overview: every case with its report, newest first.
coachRouter.get('/cases/all', requireAdmin, async (_req: Request, res: Response, next: NextFunction) => {
  try {
    const rows = await q<(CoachCase & CoachCaseReport)>(
      `SELECT c.id, c.user_id, u.display_name AS member_name, u.username, c.coach_id,
              cu.display_name AS coach_name, c.status, c.severity, c.mood, c.notes,
              c.created_at::text, c.claimed_at::text, c.closed_at::text
       FROM coach_cases c
       JOIN users u ON u.id = c.user_id
       LEFT JOIN users cu ON cu.id = c.coach_id
       ORDER BY c.created_at DESC`
    );
    res.json({ cases: rows });
  } catch (err) { next(err); }
});

// Coach engagement analytics for Eed: per-coach case load, claim-to-close
// turnaround, first-response time (case created -> first coach DM), and DM volume.
coachRouter.get('/analytics', requireAdmin, async (_req: Request, res: Response, next: NextFunction) => {
  try {
    const rows = await q<{
      coach_id: number; coach_name: string; username: string;
      open_cases: number; claimed_cases: number; closed_cases: number;
      avg_turnaround_hours: string | null; avg_first_response_hours: string | null;
      dm_count: number;
    }>(
      `WITH coaches AS (
         SELECT id, display_name, username FROM users WHERE role IN ('coach','admin')
       ),
       stats AS (
         SELECT c.coach_id,
                COUNT(*) FILTER (WHERE c.status = 'open') AS open_cases,
                COUNT(*) FILTER (WHERE c.status = 'claimed') AS claimed_cases,
                COUNT(*) FILTER (WHERE c.status = 'closed') AS closed_cases,
                AVG(EXTRACT(EPOCH FROM (c.closed_at - c.claimed_at)) / 3600)
                  FILTER (WHERE c.status = 'closed' AND c.closed_at IS NOT NULL AND c.claimed_at IS NOT NULL)
                  AS avg_turnaround_hours
         FROM coach_cases c
         WHERE c.coach_id IS NOT NULL
         GROUP BY c.coach_id
       ),
       first_resp AS (
         SELECT cc.coach_id,
                AVG(EXTRACT(EPOCH FROM (dm.first_at - cc.claimed_at)) / 3600) AS avg_first_response_hours
         FROM coach_cases cc
         JOIN LATERAL (
           SELECT MIN(created_at) AS first_at FROM direct_messages
           WHERE from_user = cc.coach_id AND to_user = cc.user_id
         ) dm ON dm.first_at IS NOT NULL
         WHERE cc.coach_id IS NOT NULL AND cc.claimed_at IS NOT NULL
         GROUP BY cc.coach_id
       ),
       dm_vol AS (
         SELECT from_user AS coach_id, COUNT(*) AS dm_count
         FROM direct_messages
         WHERE from_user IN (SELECT id FROM coaches)
         GROUP BY from_user
       )
       SELECT co.id AS coach_id, co.display_name AS coach_name, co.username,
              COALESCE(st.open_cases, 0) AS open_cases,
              COALESCE(st.claimed_cases, 0) AS claimed_cases,
              COALESCE(st.closed_cases, 0) AS closed_cases,
              st.avg_turnaround_hours::text,
              fr.avg_first_response_hours::text,
              COALESCE(v.dm_count, 0) AS dm_count
       FROM coaches co
       LEFT JOIN stats st ON st.coach_id = co.id
       LEFT JOIN first_resp fr ON fr.coach_id = co.id
       LEFT JOIN dm_vol v ON v.coach_id = co.id
       ORDER BY co.display_name`
    );
    res.json({ analytics: rows });
  } catch (err) { next(err); }
});

// Coach list for the admin reallocate picker.
coachRouter.get('/coaches', requireAdmin, async (_req: Request, res: Response, next: NextFunction) => {
  try {
    const rows = await q<{ id: number; display_name: string; username: string }>(
      `SELECT id, display_name, username FROM users WHERE role IN ('coach','admin') ORDER BY display_name`
    );
    res.json({ coaches: rows });
  } catch (err) { next(err); }
});
