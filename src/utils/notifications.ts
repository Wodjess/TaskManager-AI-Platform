import { api } from '@/integrations/api/client';

export const requestNotificationPermission = async (): Promise<boolean> => {
  if (!('Notification' in window)) {
    console.log('Browser does not support notifications');
    return false;
  }

  if (Notification.permission === 'granted') {
    return true;
  }

  if (Notification.permission !== 'denied') {
    const permission = await Notification.requestPermission();
    return permission === 'granted';
  }

  return false;
};

export const showNotification = (title: string, options?: NotificationOptions) => {
  if (Notification.permission === 'granted') {
    try {
      new Notification(title, {
        icon: '/favicon.ico',
        badge: '/favicon.ico',
        ...options,
      });
    } catch (error) {
      console.error('Error showing notification:', error);
    }
  }
};

export const isNotificationSupported = (): boolean => {
  return 'Notification' in window && 'serviceWorker' in navigator && 'PushManager' in window;
};

export const getNotificationPermission = (): NotificationPermission => {
  if (!('Notification' in window)) {
    return 'denied';
  }
  return Notification.permission;
};

/**
 * Register the service worker for push notifications
 */
export const registerServiceWorker = async (): Promise<ServiceWorkerRegistration | null> => {
  if (!('serviceWorker' in navigator)) {
    console.log('Service Worker not supported');
    return null;
  }

  try {
    const registration = await navigator.serviceWorker.register('/sw.js', {
      scope: '/',
    });
    console.log('Service Worker registered:', registration.scope);
    return registration;
  } catch (error) {
    console.error('Service Worker registration failed:', error);
    return null;
  }
};

/**
 * Get the VAPID public key from the backend
 */
export const getVapidPublicKey = async (): Promise<string | null> => {
  try {
    const response = await api.get<{ public_key: string | null }>('/push/vapid-public-key');
    return response.public_key;
  } catch (error) {
    console.error('Failed to get VAPID public key:', error);
    return null;
  }
};

/**
 * Convert a base64 URL-safe string to a Uint8Array
 */
const urlBase64ToUint8Array = (base64String: string): Uint8Array => {
  // Some environments/servers accidentally include quotes or invisible chars in env output.
  // Normalize aggressively so `atob` receives strict Base64.
  const withoutInvisible = base64String
    .trim()
    .replace(/^["']+|["']+$/g, '')
    .replace(/[\s\u200B\u200C\u200D\uFEFF]/g, '')
    // normalize common unicode dash variants to ASCII '-'
    .replace(/[‐‑‒–—−]/g, '-')
    // normalize fullwidth underscore variants to ASCII '_'
    .replace(/[＿﹍﹎]/g, '_');

  const padding = '='.repeat((4 - (withoutInvisible.length % 4)) % 4);
  const base64 = (withoutInvisible + padding)
    .replace(/-/g, '+')
    .replace(/_/g, '/')
    // last resort: strip anything that is not valid Base64
    .replace(/[^A-Za-z0-9+/=]/g, '');

  try {
    const rawData = window.atob(base64);
    const outputArray = new Uint8Array(rawData.length);
    for (let i = 0; i < rawData.length; ++i) outputArray[i] = rawData.charCodeAt(i);
    return outputArray;
  } catch (error) {
    console.error('Failed to decode base64 string:', base64String);
    console.error('Normalized base64 length:', base64.length);
    throw error;
  }
};

/**
 * Subscribe to push notifications
 */
export const subscribeToPushNotifications = async (): Promise<boolean> => {
  if (!isNotificationSupported()) {
    console.log('Push notifications not supported');
    return false;
  }

  try {
    // Register service worker
    const registration = await registerServiceWorker();
    if (!registration) {
      return false;
    }

    // Wait for the service worker to be ready
    await navigator.serviceWorker.ready;

    // Get VAPID public key
    const vapidPublicKey = await getVapidPublicKey();
    if (!vapidPublicKey) {
      console.log('VAPID public key not available');
      return false;
    }

    // Check for existing subscription
    let subscription = await registration.pushManager.getSubscription();

    // If VAPID key changed, the existing subscription can become incompatible.
    // In that case, unsubscribe and re-subscribe with the new key.
    const vapidKeyStorageKey = 'push_vapid_public_key';
    const previousVapidKey = localStorage.getItem(vapidKeyStorageKey);

    if (subscription && previousVapidKey && previousVapidKey !== vapidPublicKey) {
      try {
        await subscription.unsubscribe();
      } catch (e) {
        console.warn('Failed to unsubscribe previous push subscription:', e);
      }
      subscription = null;
    }

    localStorage.setItem(vapidKeyStorageKey, vapidPublicKey);

    // If no subscription exists, create one
    if (!subscription) {
      const applicationServerKey = urlBase64ToUint8Array(vapidPublicKey);

      // WebPush VAPID public keys should decode to 65 bytes (uncompressed P-256).
      if (applicationServerKey.byteLength !== 65) {
        console.warn('Unexpected VAPID public key byte length:', applicationServerKey.byteLength);
      }

      const subscribeOnce = () =>
        registration.pushManager.subscribe({
          userVisibleOnly: true,
          applicationServerKey: applicationServerKey as unknown as BufferSource,
        });

      try {
        subscription = await subscribeOnce();
      } catch (err) {
        const e = err as { name?: string; message?: string };
        console.warn('Initial push subscribe failed:', e?.name, e?.message);

        // Sometimes the browser keeps a stale subscription internally; retry once after clearing it.
        const stale = await registration.pushManager.getSubscription();
        if (stale) {
          try {
            await stale.unsubscribe();
          } catch (unsubscribeErr) {
            console.warn('Failed to unsubscribe stale push subscription:', unsubscribeErr);
          }
        }

        subscription = await subscribeOnce();
      }
    }

    // Get subscription keys
    const p256dh = subscription.getKey('p256dh');
    const auth = subscription.getKey('auth');

    if (!p256dh || !auth) {
      console.error('Failed to get subscription keys');
      return false;
    }

    // Convert keys to base64
    const p256dhBase64 = btoa(String.fromCharCode(...new Uint8Array(p256dh)));
    const authBase64 = btoa(String.fromCharCode(...new Uint8Array(auth)));

    // Send subscription to backend
    await api.post('/push/subscribe', {
      endpoint: subscription.endpoint,
      p256dh: p256dhBase64,
      auth: authBase64,
    });

    console.log('Successfully subscribed to push notifications');
    return true;
  } catch (error) {
    console.error('Failed to subscribe to push notifications:', error);
    return false;
  }
};

/**
 * Unsubscribe from push notifications
 */
export const unsubscribeFromPushNotifications = async (): Promise<boolean> => {
  if (!('serviceWorker' in navigator)) {
    return false;
  }

  try {
    const registration = await navigator.serviceWorker.ready;
    const subscription = await registration.pushManager.getSubscription();

    if (!subscription) {
      return true;
    }

    // Get subscription keys before unsubscribing
    const p256dh = subscription.getKey('p256dh');
    const auth = subscription.getKey('auth');

    if (p256dh && auth) {
      const p256dhBase64 = btoa(String.fromCharCode(...new Uint8Array(p256dh)));
      const authBase64 = btoa(String.fromCharCode(...new Uint8Array(auth)));

      // Remove subscription from backend
      await api.post('/push/unsubscribe', {
        endpoint: subscription.endpoint,
        p256dh: p256dhBase64,
        auth: authBase64,
      });
    }

    // Unsubscribe locally
    await subscription.unsubscribe();

    console.log('Successfully unsubscribed from push notifications');
    return true;
  } catch (error) {
    console.error('Failed to unsubscribe from push notifications:', error);
    return false;
  }
};
