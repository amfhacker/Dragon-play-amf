import { LocalNotificationCategory, LocalNotificationPrefs } from '../types/game.ts';
import {
  isInsideTelegramWebApp,
  isTelegramAppActive,
  showTelegramPopup,
  triggerTelegramHaptic,
} from './telegram.ts';

export type LocalNotificationPermissionState = 'granted' | 'denied' | 'default' | 'unsupported';

export type NotificationTargetTab = 'AUCTIONS' | 'DUCKS' | 'TASKS' | 'ARENA' | 'SWARM';

export interface LocalNotificationInput {
  tag: string;
  title: string;
  body: string;
  category: LocalNotificationCategory;
  targetTab: NotificationTargetTab;
  auctionId?: string;
  renotify?: boolean;
  forceWhenVisible?: boolean;
  dedupeWindowMs?: number;
}

export interface ScheduledLocalNotification {
  id: string;
  tag: string;
  title: string;
  body: string;
  category: LocalNotificationCategory;
  targetTab: NotificationTargetTab;
  auctionId?: string;
  triggerAt: number;
}

const NOTIFIED_TAGS_STORAGE_KEY = 'dragon_notified_tags_v1';
const SCHEDULED_STORAGE_KEY = 'dragon_scheduled_local_notifs_v1';

let swRegistrationPromise: Promise<ServiceWorkerRegistration | null> | null = null;
const inMemoryTimers = new Map<string, ReturnType<typeof setTimeout>>();

export function createDefaultNotificationPrefs(): LocalNotificationPrefs {
  return {
    enabled: true,
    auctions: true,
    feeding: true,
    events: true,
    tasks: true,
  };
}

export function normalizeNotificationPrefs(
  raw?: Partial<LocalNotificationPrefs> | null
): LocalNotificationPrefs {
  const defaults = createDefaultNotificationPrefs();
  if (!raw) return defaults;
  return {
    enabled: raw.enabled ?? defaults.enabled,
    auctions: raw.auctions ?? defaults.auctions,
    feeding: raw.feeding ?? defaults.feeding,
    events: raw.events ?? defaults.events,
    tasks: raw.tasks ?? defaults.tasks,
  };
}

export function getLocalNotificationPermissionState(): LocalNotificationPermissionState {
  if (typeof window === 'undefined' || !('Notification' in window)) {
    return 'unsupported';
  }
  try {
    const perm = Notification.permission;
    if (perm === 'granted' || perm === 'denied' || perm === 'default') {
      return perm;
    }
    return 'unsupported';
  } catch {
    return 'unsupported';
  }
}

export async function registerNotificationServiceWorker(): Promise<ServiceWorkerRegistration | null> {
  if (typeof window === 'undefined' || !('serviceWorker' in navigator)) {
    return null;
  }
  if (!swRegistrationPromise) {
    swRegistrationPromise = navigator.serviceWorker
      .register('/sw.js', { scope: '/' })
      .then(async (reg) => {
        try {
          await navigator.serviceWorker.ready;
        } catch {
          // Ignore readiness timeout
        }
        return reg;
      })
      .catch(() => null);
  }
  return swRegistrationPromise;
}

export async function requestLocalNotificationPermission(): Promise<LocalNotificationPermissionState> {
  await registerNotificationServiceWorker();
  if (typeof window === 'undefined' || !('Notification' in window)) {
    return 'unsupported';
  }
  try {
    const current = Notification.permission;
    if (current === 'granted') {
      return 'granted';
    }
    if (current === 'denied') {
      return 'denied';
    }
    const result = await Notification.requestPermission();
    return result === 'granted' || result === 'denied' || result === 'default'
      ? result
      : 'unsupported';
  } catch {
    return getLocalNotificationPermissionState();
  }
}

export function isAppBackgrounded(): boolean {
  if (typeof document !== 'undefined' && document.visibilityState === 'hidden') {
    return true;
  }
  if (isInsideTelegramWebApp() && !isTelegramAppActive()) {
    return true;
  }
  return false;
}

let notifiedTags: Record<string, number> = {};

function readNotifiedTags(): Record<string, number> {
  const cutoff = Date.now() - 48 * 60 * 60 * 1000;
  notifiedTags = Object.fromEntries(
    Object.entries(notifiedTags).filter(([, ts]) => typeof ts === 'number' && ts > cutoff),
  );
  return { ...notifiedTags };
}

function writeNotifiedTag(tag: string): void {
  notifiedTags = { ...readNotifiedTags(), [tag]: Date.now() };
}

function wasRecentlyNotified(tag: string, windowMs: number): boolean {
  const tags = readNotifiedTags();
  const prev = tags[tag];
  if (!prev) return false;
  return Date.now() - prev < windowMs;
}

let scheduledQueue: ScheduledLocalNotification[] = [];

function readScheduledQueue(): ScheduledLocalNotification[] {
  return [...scheduledQueue];
}

function writeScheduledQueue(items: ScheduledLocalNotification[]): void {
  scheduledQueue = items.slice(0, 60);
}

export function isCategoryAllowed(
  prefs: LocalNotificationPrefs | undefined,
  category: LocalNotificationCategory
): boolean {
  const safe = normalizeNotificationPrefs(prefs);
  if (!safe.enabled) return false;
  return Boolean(safe[category]);
}

async function showBrowserOrSwNotification(payload: {
  tag: string;
  title: string;
  body: string;
  targetTab: NotificationTargetTab;
  auctionId?: string;
  renotify?: boolean;
}): Promise<boolean> {
  const perm = getLocalNotificationPermissionState();
  if (perm !== 'granted') return false;

  const reg = await registerNotificationServiceWorker();
  if (reg) {
    try {
      if (reg.active) {
        reg.active.postMessage({
          type: 'SHOW_NOTIFICATION',
          payload,
        });
        return true;
      }
      const notifOptions: NotificationOptions & { renotify?: boolean } = {
        body: payload.body,
        tag: payload.tag,
        renotify: Boolean(payload.renotify),
        dir: 'rtl',
        lang: 'ar',
        data: {
          targetTab: payload.targetTab,
          auctionId: payload.auctionId || '',
        },
      };
      await reg.showNotification(payload.title, notifOptions);
      return true;
    } catch {
      // Fall back to window.Notification constructor
    }
  }

  try {
    const notif = new Notification(payload.title, {
      body: payload.body,
      tag: payload.tag,
      dir: 'rtl',
      lang: 'ar',
    });
    notif.onclick = () => {
      try {
        window.focus();
      } catch {
        // Ignore
      }
      notif.close();
    };
    return true;
  } catch {
    return false;
  }
}

export async function sendLocalNotification(
  input: LocalNotificationInput,
  prefs?: LocalNotificationPrefs,
  onNavigate?: (targetTab: NotificationTargetTab, auctionId?: string) => void
): Promise<{ delivered: boolean; channel: 'OS' | 'TG_POPUP' | 'NONE' }> {
  if (!isCategoryAllowed(prefs, input.category)) {
    return { delivered: false, channel: 'NONE' };
  }

  const dedupeMs = input.dedupeWindowMs ?? 60 * 60 * 1000;
  if (!input.renotify && wasRecentlyNotified(input.tag, dedupeMs)) {
    return { delivered: false, channel: 'NONE' };
  }

  const backgrounded = isAppBackgrounded();
  if (!backgrounded && !input.forceWhenVisible) {
    return { delivered: false, channel: 'NONE' };
  }

  const deliveredOs = await showBrowserOrSwNotification({
    tag: input.tag,
    title: input.title,
    body: input.body,
    targetTab: input.targetTab,
    auctionId: input.auctionId,
    renotify: input.renotify,
  });

  if (deliveredOs) {
    writeNotifiedTag(input.tag);
    triggerTelegramHaptic('warning');
    return { delivered: true, channel: 'OS' };
  }

  // Fallback for Telegram Mini App WebViews without Notification API permission
  if (input.forceWhenVisible || isInsideTelegramWebApp()) {
    const shownPopup = showTelegramPopup(
      {
        title: input.title,
        message: input.body,
        buttons: [
          { id: 'open', type: 'default', text: 'فتح القسم' },
          { id: 'close', type: 'close', text: 'إغلاق' },
        ],
      },
      (buttonId) => {
        if (buttonId === 'open') {
          onNavigate?.(input.targetTab, input.auctionId);
        }
      }
    );
    if (shownPopup) {
      writeNotifiedTag(input.tag);
      triggerTelegramHaptic('warning');
      return { delivered: true, channel: 'TG_POPUP' };
    }
  }

  return { delivered: false, channel: 'NONE' };
}

export function cancelScheduledNotification(id: string): void {
  const existing = inMemoryTimers.get(id);
  if (existing) {
    clearTimeout(existing);
    inMemoryTimers.delete(id);
  }
  const queue = readScheduledQueue().filter((item) => item.id !== id);
  writeScheduledQueue(queue);
  if (typeof navigator !== 'undefined' && 'serviceWorker' in navigator) {
    navigator.serviceWorker.ready
      .then((reg) => reg.active?.postMessage({ type: 'CANCEL_NOTIFICATION', id }))
      .catch(() => {});
  }
}

export function scheduleLocalNotification(
  item: ScheduledLocalNotification,
  prefs?: LocalNotificationPrefs,
  onNavigate?: (targetTab: NotificationTargetTab, auctionId?: string) => void
): void {
  if (!isCategoryAllowed(prefs, item.category)) {
    cancelScheduledNotification(item.id);
    return;
  }
  const now = Date.now();
  if (item.triggerAt <= now) {
    return;
  }
  if (wasRecentlyNotified(item.tag, 45 * 60 * 1000)) {
    return;
  }

  const queue = readScheduledQueue();
  const existingItem = queue.find((q) => q.id === item.id);
  if (
    existingItem &&
    Math.abs(existingItem.triggerAt - item.triggerAt) < 10_000 &&
    existingItem.tag === item.tag &&
    inMemoryTimers.has(item.id)
  ) {
    return;
  }

  const nextQueue = [...queue.filter((q) => q.id !== item.id), item];
  writeScheduledQueue(nextQueue);

  const prevTimer = inMemoryTimers.get(item.id);
  if (prevTimer) {
    clearTimeout(prevTimer);
  }

  const delayMs = item.triggerAt - now;
  if (delayMs <= 24 * 60 * 60 * 1000) {
    const timer = setTimeout(() => {
      inMemoryTimers.delete(item.id);
      const after = readScheduledQueue().filter((q) => q.id !== item.id);
      writeScheduledQueue(after);
      void sendLocalNotification(
        {
          tag: item.tag,
          title: item.title,
          body: item.body,
          category: item.category,
          targetTab: item.targetTab,
          auctionId: item.auctionId,
          forceWhenVisible: false,
        },
        prefs,
        onNavigate
      );
    }, delayMs);
    inMemoryTimers.set(item.id, timer);
  }

  if (typeof navigator !== 'undefined' && 'serviceWorker' in navigator) {
    navigator.serviceWorker.ready
      .then((reg) => {
        reg.active?.postMessage({
          type: 'SCHEDULE_NOTIFICATION',
          payload: item,
        });
      })
      .catch(() => {});
  }
}

export async function flushDueScheduledNotifications(
  prefs?: LocalNotificationPrefs,
  onNavigate?: (targetTab: NotificationTargetTab, auctionId?: string) => void
): Promise<number> {
  const now = Date.now();
  const queue = readScheduledQueue();
  if (queue.length === 0) return 0;

  const due: ScheduledLocalNotification[] = [];
  const pending: ScheduledLocalNotification[] = [];

  for (const item of queue) {
    // Discard stale reminders older than 12h
    if (now - item.triggerAt > 12 * 60 * 60 * 1000) {
      continue;
    }
    if (item.triggerAt <= now) {
      due.push(item);
    } else {
      pending.push(item);
    }
  }

  writeScheduledQueue(pending);
  let deliveredCount = 0;

  for (const item of due.slice(0, 4)) {
    const res = await sendLocalNotification(
      {
        tag: item.tag,
        title: item.title,
        body: item.body,
        category: item.category,
        targetTab: item.targetTab,
        auctionId: item.auctionId,
        forceWhenVisible: false,
      },
      prefs,
      onNavigate
    );
    if (res.delivered) {
      deliveredCount += 1;
    }
  }

  return deliveredCount;
}

export function subscribeNotificationNavigation(
  onNavigate: (targetTab: NotificationTargetTab, auctionId?: string) => void
): () => void {
  if (typeof window === 'undefined' || !('serviceWorker' in navigator)) {
    return () => {};
  }
  const handler = (event: MessageEvent) => {
    const data = event.data;
    if (data && data.type === 'NOTIFICATION_NAVIGATE' && data.targetTab) {
      onNavigate(data.targetTab as NotificationTargetTab, data.auctionId);
    }
  };
  navigator.serviceWorker.addEventListener('message', handler);
  return () => {
    navigator.serviceWorker.removeEventListener('message', handler);
  };
}
