import { useCallback, useEffect, useRef, useState } from 'react';
import { registerSW } from 'virtual:pwa-register';

export interface PWAUpdateState {
  needRefresh: boolean;
  isUpdating: boolean;
  dismissed: boolean;
  applyUpdate: () => Promise<void>;
  dismissUpdate: () => void;
  checkForUpdates: () => Promise<void>;
}

const CHECK_THROTTLE_MS = 60 * 1000;
const PERIODIC_CHECK_MS = 20 * 60 * 1000;

export function usePWAUpdate(): PWAUpdateState {
  const [needRefresh, setNeedRefresh] = useState(false);
  const [isUpdating, setIsUpdating] = useState(false);
  const [dismissed, setDismissed] = useState(false);

  const updateSWRef = useRef<((reloadPage?: boolean) => Promise<void>) | null>(null);
  const registrationRef = useRef<ServiceWorkerRegistration | null>(null);
  const lastCheckAtRef = useRef<number>(0);

  const checkForUpdates = useCallback(async () => {
    const reg = registrationRef.current;
    if (!reg) return;
    if (reg.waiting) {
      setNeedRefresh(true);
      setDismissed(false);
      return;
    }
    if (typeof navigator !== 'undefined' && !navigator.onLine) return;
    const now = Date.now();
    if (now - lastCheckAtRef.current < CHECK_THROTTLE_MS) return;
    lastCheckAtRef.current = now;
    try {
      await reg.update();
      if (reg.waiting) {
        setNeedRefresh(true);
        setDismissed(false);
      }
    } catch {
      // Ignore transient offline or network update check errors
    }
  }, []);

  useEffect(() => {
    if (
      import.meta.env.DEV ||
      typeof window === 'undefined' ||
      !('serviceWorker' in navigator)
    ) {
      return;
    }

    let periodicTimer: number | undefined;

    const updateSW = registerSW({
      immediate: true,
      onNeedRefresh() {
        setNeedRefresh(true);
        setDismissed(false);
      },
      onRegisteredSW(_swUrl, registration) {
        if (!registration) return;
        registrationRef.current = registration;
        if (registration.waiting) {
          setNeedRefresh(true);
          setDismissed(false);
        }
        lastCheckAtRef.current = Date.now();
        void registration.update().catch(() => {});

        periodicTimer = window.setInterval(() => {
          void checkForUpdates();
        }, PERIODIC_CHECK_MS);
      },
    });

    updateSWRef.current = updateSW;

    const handleVisibilityOrFocus = () => {
      if (document.visibilityState === 'visible') {
        void checkForUpdates();
      }
    };

    const handleOnline = () => {
      void checkForUpdates();
    };

    document.addEventListener('visibilitychange', handleVisibilityOrFocus);
    window.addEventListener('focus', handleVisibilityOrFocus);
    window.addEventListener('online', handleOnline);

    return () => {
      if (periodicTimer !== undefined) {
        window.clearInterval(periodicTimer);
      }
      document.removeEventListener('visibilitychange', handleVisibilityOrFocus);
      window.removeEventListener('focus', handleVisibilityOrFocus);
      window.removeEventListener('online', handleOnline);
    };
  }, [checkForUpdates]);

  const applyUpdate = useCallback(async () => {
    setIsUpdating(true);
    setDismissed(false);
    const reloadFallback = window.setTimeout(() => {
      window.location.reload();
    }, 2500);
    try {
      if (updateSWRef.current) {
        await updateSWRef.current(true);
      } else {
        window.location.reload();
      }
    } catch {
      window.clearTimeout(reloadFallback);
      window.location.reload();
    }
  }, []);

  const dismissUpdate = useCallback(() => {
    setDismissed(true);
  }, []);

  return {
    needRefresh,
    isUpdating,
    dismissed,
    applyUpdate,
    dismissUpdate,
    checkForUpdates,
  };
}
