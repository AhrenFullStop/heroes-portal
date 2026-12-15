import { pool } from './db';
import { inferCheckinCadence } from './ai';
import { sendPushToUser } from './push';

// Fire-and-forget cadence inference after a goal is created. Resolves the
// cadence from the model, then writes checkin_days + the first next_checkin_at
// in one UPDATE. Null cadence leaves both NULL: the goal just never gets
// reminders. Never throws (inferCheckinCadence already never throws; the UPDATE
// is guarded too because callers invoke this with .catch).
export async function applyInferredCadence(goalId: number, title: string, steps: string[], userMessage: string | null): Promise<void> {
  try {
    const days = await inferCheckinCadence(title, steps, userMessage);
    if (days === null) return;
    await pool.query(
      `UPDATE goals SET checkin_days = $1::integer, next_checkin_at = now() + ($1::integer * interval '1 day') WHERE id = $2::integer`,
      [days, goalId]
    );
  } catch (err) {
    console.error('[checkin] cadence update failed:', err instanceof Error ? err.message : err);
  }
}

// Claimed rows are already rescheduled (the claim UPDATE advances
// next_checkin_at), so a failed send below only means the member gets the nudge
// next cycle - the row can never double-fire or get stuck.
const CLAIM_DUE = `
  UPDATE goals SET next_checkin_at = now() + (checkin_days || ' days')::interval
  WHERE id IN (
    SELECT id FROM goals
    WHERE status = 'active' AND checkin_days IS NOT NULL AND next_checkin_at IS NOT NULL AND next_checkin_at <= now()
    ORDER BY next_checkin_at
    LIMIT 20
    FOR UPDATE SKIP LOCKED
  )
  RETURNING id, user_id, title, checkin_days`;

async function tick(): Promise<void> {
  const claimed = await pool.query<{ id: number; user_id: number; title: string; checkin_days: number }>(CLAIM_DUE);
  let sent = 0;
  for (const row of claimed.rows) {
    try {
      await pool.query(
        `INSERT INTO chat_messages (user_id, role, content, source) VALUES ($1, 'assistant', $2, 'checkin')`,
        [row.user_id, `Eish, just checking in - how is "${row.title}" going? Stuck on anything?`]
      );
      sent++;
      // Push nudge rides the message (fire-and-forget; delivery is best effort).
      void sendPushToUser(row.user_id, {
        title: 'Bra Hero checking in',
        body: `How is "${row.title}" going?`,
        url: '/',
      }).catch(() => {});
    } catch (err) {
      // Row is already rescheduled; a failed send just delays the nudge.
      console.error('[checkin] send failed for goal', row.id, ':', err instanceof Error ? err.message : err);
    }
  }
  if (claimed.rows.length > 0) {
    console.error(`[checkin] sent ${sent} check-ins`);
  }
}

let running = false;

async function guardedTick(): Promise<void> {
  if (running) return; // Overlapping interval ticks must never double-fire.
  running = true;
  try {
    await tick();
  } catch (err) {
    console.error('[checkin] tick failed:', err instanceof Error ? err.message : err);
  } finally {
    running = false;
  }
}

// Boot-started: no in-memory deadline state survives a restart, every due row
// is claimed from the DB itself via FOR UPDATE SKIP LOCKED.
export function startCheckinScheduler(): void {
  void guardedTick();
  setInterval(guardedTick, 60_000);
}
