// Web-push client helper. Pure state machine: no UI, no prompting.
// - 'default' means the user has not been asked yet; the UI decides when to ask.
// - 'unconfigured' means the server has no VAPID keys yet.

function urlBase64ToUint8Array(base64: string): Uint8Array {
  const padding = '='.repeat((4 - (base64.length % 4)) % 4);
  const norm = (base64 + padding).replace(/-/g, '+').replace(/_/g, '/');
  const raw = atob(norm);
  const out = new Uint8Array(raw.length);
  for (let i = 0; i < raw.length; i += 1) out[i] = raw.charCodeAt(i);
  return out;
}

export type PushEnableResult = 'granted' | 'denied' | 'unsupported' | 'unconfigured';

export async function enablePush(): Promise<PushEnableResult> {
  if (typeof Notification === 'undefined' || !('serviceWorker' in navigator) || !('PushManager' in window)) {
    return 'unsupported';
  }
  const permission = Notification.permission;
  if (permission === 'denied') return 'denied';
  if (permission === 'default') return 'denied'; // neutral: not asked yet, UI decides

  // permission === 'granted'
  try {
    const keyRes = await fetch('/api/push/key');
    const keyBody = (await keyRes.json()) as { key: string | null };
    if (!keyBody.key) return 'unconfigured';
    const applicationServerKey = urlBase64ToUint8Array(keyBody.key);

    const registration = await navigator.serviceWorker.register('/sw.js');
    await navigator.serviceWorker.ready;

    let subscription = await registration.pushManager.getSubscription();
    if (!subscription) {
      subscription = await registration.pushManager.subscribe({
        userVisibleOnly: true,
        applicationServerKey,
      });
    }

    const json = subscription.toJSON() as { endpoint?: string; keys?: { p256dh?: string; auth?: string } };
    if (!json.endpoint || !json.keys?.p256dh || !json.keys.auth) return 'unconfigured';

    await fetch('/api/push/subscribe', {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      credentials: 'include',
      body: JSON.stringify({ endpoint: json.endpoint, keys: { p256dh: json.keys.p256dh, auth: json.keys.auth } }),
    });
    return 'granted';
  } catch {
    return 'unconfigured';
  }
}
