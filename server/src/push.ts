import webpush from 'web-push';
import { pool } from './db';

// VAPID config: push is optional. When the keys are absent every push path
// degrades to a no-op instead of failing boot or requests.
let vapidConfigured: boolean | null = null;

export function getVapidPublicKey(): string | null {
  const pub = process.env.VAPID_PUBLIC_KEY;
  const priv = process.env.VAPID_PRIVATE_KEY;
  if (!pub || !priv) {
    vapidConfigured = false;
    return null;
  }
  vapidConfigured = true;
  return pub;
}

interface PushPayload {
  title: string;
  body: string;
  url?: string;
}

interface SubscriptionRow {
  id: number;
  endpoint: string;
  p256dh: string;
  auth: string;
}

function ensureConfigured(): void {
  if (vapidConfigured == null) getVapidPublicKey();
  if (!vapidConfigured || !process.env.VAPID_PUBLIC_KEY || !process.env.VAPID_PRIVATE_KEY) {
    throw new Error('push not configured');
  }
  webpush.setVapidDetails(
    'mailto:admin@heroes.org.za',
    process.env.VAPID_PUBLIC_KEY,
    process.env.VAPID_PRIVATE_KEY
  );
}

// Delivers to every subscription the user has registered (one per browser).
// Expired endpoints (404/410) are pruned. Returns how many deliveries succeeded.
export async function sendPushToUser(userId: number, payload: PushPayload): Promise<number> {
  let subs: SubscriptionRow[];
  try {
    ensureConfigured();
  } catch {
    return 0;
  }
  try {
    const res = await pool.query(
      'SELECT id, endpoint, p256dh, auth FROM push_subscriptions WHERE user_id = $1',
      [userId]
    );
    subs = res.rows as SubscriptionRow[];
  } catch (err) {
    console.error('[push] subscription lookup failed:', err);
    return 0;
  }
  if (subs.length === 0) return 0;

  let delivered = 0;
  await Promise.all(
    subs.map(async (sub) => {
      try {
        await webpush.sendNotification(
          { endpoint: sub.endpoint, keys: { p256dh: sub.p256dh, auth: sub.auth } },
          JSON.stringify(payload)
        );
        delivered += 1;
      } catch (err: unknown) {
        const statusCode =
          typeof err === 'object' && err !== null && 'statusCode' in err && typeof err.statusCode === 'number'
            ? err.statusCode
            : undefined;
        if (statusCode === 404 || statusCode === 410) {
          try {
            await pool.query('DELETE FROM push_subscriptions WHERE id = $1', [sub.id]);
          } catch (delErr) {
            console.error('[push] failed to prune stale subscription:', delErr);
          }
        } else {
          const message = err instanceof Error ? err.message : String(err);
          console.error(`[push] delivery failed (${statusCode ?? 'no status'}):`, message);
        }
      }
    })
  );
  return delivered;
}
