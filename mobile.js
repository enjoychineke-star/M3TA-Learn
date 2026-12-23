// @ts-check
/**
 * M3taLearn Mobile Client Engine
 * - Offline detection & UI banner
 * - Outbox synchronization queue (flushes when connectivity resumes)
 * - Push notification registration (Android & iOS)
 * - Home screen install prompt handling
 */
(() => {
  'use strict';

  const shared = /** @type {any} */ (Reflect.get(window, 'M3Config'));
  const CONFIG = shared || { apiBase: '' };

  // 1. Service Worker Registration
  if ('serviceWorker' in navigator && (window.location.protocol === 'https:' || window.location.hostname === 'localhost' || window.location.hostname === '127.0.0.1')) {
    window.addEventListener('load', () => {
      navigator.serviceWorker
        .register('/sw.js')
        .then((reg) => {
          console.log('[M3taMobile] Service worker registered with scope:', reg.scope);
          initPushNotifications(reg);
        })
        .catch((err) => {
          console.warn('[M3taMobile] Service worker registration failed:', err);
        });
    });
  }

  // 2. Offline / Online Connectivity Indicator
  function updateOnlineStatus() {
    let banner = document.getElementById('offline-banner');
    if (!navigator.onLine) {
      if (!banner) {
        banner = document.createElement('div');
        banner.id = 'offline-banner';
        banner.className = 'notice notice--warning';
        banner.style.cssText = 'position: fixed; top: 0; left: 0; right: 0; z-index: 9999; text-align: center; padding: 8px 16px; font-size: 0.875rem; border-radius: 0; background: #e09f3e; color: #000; font-weight: 500; box-shadow: 0 2px 8px rgba(0,0,0,0.4);';
        banner.innerHTML = '⚡ <strong>Offline Mode Active:</strong> You can continue studying, taking cached quizzes, and reviewing flashcards. Your progress will sync automatically when you reconnect.';
        document.body.prepend(banner);
      }
      banner.hidden = false;
    } else {
      if (banner) {
        banner.hidden = true;
      }
      // Reconnected: Flush outbox queue
      flushOutboxQueue();
    }
  }

  window.addEventListener('online', updateOnlineStatus);
  window.addEventListener('offline', updateOnlineStatus);
  document.addEventListener('DOMContentLoaded', updateOnlineStatus);

  // 3. Client Offline Outbox Synchronization Queue
  const OUTBOX_KEY = 'm3ta_mobile_outbox';

  function getOutbox() {
    try {
      const raw = localStorage.getItem(OUTBOX_KEY);
      return raw ? JSON.parse(raw) : { focusMarks: [] };
    } catch {
      return { focusMarks: [] };
    }
  }

  function saveOutbox(outbox) {
    try {
      localStorage.setItem(OUTBOX_KEY, JSON.stringify(outbox));
    } catch (err) {
      console.warn('[M3taMobile] Failed to persist outbox:', err);
    }
  }

  /** Queue a focus mark action if offline */
  window.queueOfflineFocusMark = function (topicId, done) {
    const outbox = getOutbox();
    outbox.focusMarks = outbox.focusMarks.filter((m) => m.topicId !== topicId);
    outbox.focusMarks.push({
      topicId,
      done,
      markedAt: new Date().toISOString(),
    });
    saveOutbox(outbox);
    if (navigator.onLine) {
      flushOutboxQueue();
    }
  };

  async function flushOutboxQueue() {
    const outbox = getOutbox();
    if (!outbox.focusMarks || outbox.focusMarks.length === 0) return;

    try {
      const csrf = document.querySelector('meta[name="csrf-token"]');
      const headers = { 'Content-Type': 'application/json' };
      if (csrf instanceof HTMLMetaElement && csrf.content) {
        headers['X-CSRF-Token'] = csrf.content;
      }

      const res = await fetch(`${CONFIG.apiBase}/api/sync/batch`, {
        method: 'POST',
        headers,
        body: JSON.stringify(outbox),
        credentials: 'same-origin',
      });

      if (res.ok) {
        console.log('[M3taMobile] Successfully flushed outbox queue');
        localStorage.removeItem(OUTBOX_KEY);
      }
    } catch (err) {
      console.warn('[M3taMobile] Outbox flush deferred:', err);
    }
  }

  // 4. Push Notification Registration
  async function initPushNotifications(registration) {
    if (!('Notification' in window) || Notification.permission === 'denied') {
      return;
    }

    // Auto-prompt permission if granted or prompted on settings page
    if (Notification.permission === 'granted') {
      registerDeviceWithBackend(registration);
    }
  }

  async function registerDeviceWithBackend(registration) {
    try {
      let sub = await registration.pushManager.getSubscription();
      if (!sub) {
        // Can be subscribed with applicationServerKey in production
        return;
      }

      const platform = /iPhone|iPad|iPod/i.test(navigator.userAgent) ? 'ios' : /Android/i.test(navigator.userAgent) ? 'android' : 'web';
      const deviceToken = btoa(JSON.stringify(sub));

      const csrf = document.querySelector('meta[name="csrf-token"]');
      const headers = { 'Content-Type': 'application/json' };
      if (csrf instanceof HTMLMetaElement && csrf.content) {
        headers['X-CSRF-Token'] = csrf.content;
      }

      await fetch(`${CONFIG.apiBase}/api/notifications/push-tokens`, {
        method: 'POST',
        headers,
        body: JSON.stringify({
          deviceToken,
          platform,
          deviceName: navigator.userAgent.slice(0, 80),
          appVersion: '1.0.0',
        }),
        credentials: 'same-origin',
      });
      console.log('[M3taMobile] Push device token registered with backend');
    } catch (err) {
      console.warn('[M3taMobile] Failed to register push token:', err);
    }
  }

  // Export to window for page usage
  Reflect.set(window, 'M3taMobile', {
    flushOutboxQueue,
    isOnline: () => navigator.onLine,
  });
})();
