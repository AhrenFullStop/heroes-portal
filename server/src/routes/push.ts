import { Router, Request, Response } from 'express';
import { pool } from '../db';
import { requireAuth } from '../auth';
import { getVapidPublicKey } from '../push';

export const pushRouter = Router();

pushRouter.get('/key', requireAuth, (_req: Request, res: Response) => {
  res.json({ key: getVapidPublicKey() });
});

pushRouter.post('/subscribe', requireAuth, async (req: Request, res: Response) => {
  const body = req.body as { endpoint?: unknown; keys?: { p256dh?: unknown; auth?: unknown } };
  const endpoint = typeof body?.endpoint === 'string' ? body.endpoint : null;
  const p256dh = typeof body?.keys?.p256dh === 'string' ? body.keys.p256dh : null;
  const auth = typeof body?.keys?.auth === 'string' ? body.keys.auth : null;
  if (!endpoint || !p256dh || !auth) {
    res.status(400).json({ error: 'endpoint and keys { p256dh, auth } required' });
    return;
  }
  const userId = req.user?.id;
  if (typeof userId !== 'number') {
    res.status(401).json({ error: 'Not logged in' });
    return;
  }
  try {
    await pool.query(
      `INSERT INTO push_subscriptions (user_id, endpoint, p256dh, auth)
       VALUES ($1, $2, $3, $4)
       ON CONFLICT (endpoint) DO UPDATE SET user_id = EXCLUDED.user_id, p256dh = EXCLUDED.p256dh, auth = EXCLUDED.auth`,
      [userId, endpoint, p256dh, auth]
    );
    res.status(201).json({ ok: true });
  } catch (err) {
    console.error('[push] subscribe failed:', err);
    res.status(500).json({ error: 'Subscribe failed' });
  }
});

pushRouter.post('/unsubscribe', requireAuth, async (req: Request, res: Response) => {
  const endpoint = typeof (req.body as { endpoint?: unknown })?.endpoint === 'string'
    ? (req.body as { endpoint: string }).endpoint
    : null;
  if (!endpoint) {
    res.status(400).json({ error: 'endpoint required' });
    return;
  }
  try {
    await pool.query('DELETE FROM push_subscriptions WHERE endpoint = $1', [endpoint]);
    res.json({ ok: true });
  } catch (err) {
    console.error('[push] unsubscribe failed:', err);
    res.status(500).json({ error: 'Unsubscribe failed' });
  }
});
