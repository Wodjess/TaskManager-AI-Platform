export const registerPwaServiceWorker = async (): Promise<ServiceWorkerRegistration | null> => {
  if (!('serviceWorker' in navigator)) {
    return null;
  }

  try {
    const registration = await navigator.serviceWorker.register('/sw.js', { scope: '/' });
    return registration;
  } catch (error) {
    console.warn('PWA service worker registration failed:', error);
    return null;
  }
};

export const isStandaloneDisplayMode = (): boolean => {
  if (typeof window === 'undefined') {
    return false;
  }

  const standaloneMatch = window.matchMedia?.('(display-mode: standalone)')?.matches ?? false;
  const iosStandalone = (window.navigator as Navigator & { standalone?: boolean }).standalone ?? false;
  return standaloneMatch || iosStandalone;
};
