import { formatTelegramDisplayName } from './telegramDisplayName.ts';

export interface TelegramWebAppUser {
  id?: number;
  first_name?: string;
  last_name?: string;
  username?: string;
  displayName?: string;
  language_code?: string;
  is_premium?: boolean;
}

interface TelegramHapticFeedback {
  impactOccurred?: (style: 'light' | 'medium' | 'heavy' | 'rigid' | 'soft') => void;
  notificationOccurred?: (type: 'error' | 'success' | 'warning') => void;
  selectionChanged?: () => void;
}

interface TelegramPopupButton {
  id?: string;
  type?: 'default' | 'ok' | 'close' | 'cancel' | 'destructive';
  text?: string;
}

interface TelegramPopupParams {
  title?: string;
  message: string;
  buttons?: TelegramPopupButton[];
}

interface TelegramWebAppInstance {
  initData?: string;
  initDataUnsafe?: {
    user?: TelegramWebAppUser;
    start_param?: string;
  };
  version?: string;
  platform?: string;
  colorScheme?: 'light' | 'dark';
  viewportHeight?: number;
  viewportStableHeight?: number;
  isExpanded?: boolean;
  isActive?: boolean;
  ready?: () => void;
  expand?: () => void;
  disableVerticalSwipes?: () => void;
  setHeaderColor?: (color: string) => void;
  setBackgroundColor?: (color: string) => void;
  openTelegramLink?: (url: string) => void;
  openLink?: (url: string) => void;
  showAlert?: (message: string, callback?: () => void) => void;
  showPopup?: (params: TelegramPopupParams, callback?: (buttonId: string) => void) => void;
  onEvent?: (eventType: string, callback: () => void) => void;
  offEvent?: (eventType: string, callback: () => void) => void;
  HapticFeedback?: TelegramHapticFeedback;
}

declare global {
  interface Window {
    Telegram?: {
      WebApp?: TelegramWebAppInstance;
    };
  }
}

function getTgApp(): TelegramWebAppInstance | null {
  if (typeof window === 'undefined') return null;
  return window.Telegram?.WebApp ?? null;
}

export function isInsideTelegramWebApp(): boolean {
  const tg = getTgApp();
  return Boolean(tg && (tg.initData || tg.initDataUnsafe?.user));
}

export function getTelegramRawInitData(): string {
  return getTgApp()?.initData ?? '';
}

export function getTelegramStartParam(): string {
  return getTgApp()?.initDataUnsafe?.start_param ?? '';
}

export function initTelegramWebApp(): () => void {
  const tg = getTgApp();

  const updateViewportCss = () => {
    const height = tg?.viewportStableHeight || window.innerHeight;
    if (height > 0) {
      document.documentElement.style.setProperty('--tg-viewport-stable-height', `${height}px`);
    }
  };

  updateViewportCss();

  if (tg) {
    try {
      tg.ready?.();
      tg.expand?.();
      tg.disableVerticalSwipes?.();
      tg.setHeaderColor?.('#0b0d14');
      tg.setBackgroundColor?.('#0b0d14');
    } catch {
      // Ignore partial WebApp SDK implementations
    }
    tg.onEvent?.('viewportChanged', updateViewportCss);
  }

  window.addEventListener('resize', updateViewportCss, { passive: true });

  return () => {
    tg?.offEvent?.('viewportChanged', updateViewportCss);
    window.removeEventListener('resize', updateViewportCss);
  };
}

export function getTelegramUser(): {
  id?: number;
  username?: string;
  displayName: string;
  isPremium: boolean;
} | null {
  const user = getTgApp()?.initDataUnsafe?.user;
  if (!user) return null;
  return {
    id: user.id,
    username: user.username?.replace(/[^\w.-]/g, '').slice(0, 32),
    displayName: formatTelegramDisplayName({
      id: user.id,
      firstName: user.first_name,
      lastName: user.last_name,
      username: user.username,
    }),
    isPremium: Boolean(user.is_premium),
  };
}

let previewTelegramId: number | null = null;

export function getOrCreatePreviewTelegramId(): number {
  if (previewTelegramId !== null) return previewTelegramId;
  previewTelegramId = 81000000 + Math.floor(Math.random() * 18999999);
  return previewTelegramId;
}

let telegramHapticsEnabled = true;

export function setTelegramHapticsEnabled(enabled: boolean): void {
  telegramHapticsEnabled = enabled;
}

export function triggerTelegramHaptic(
  kind: 'light' | 'medium' | 'heavy' | 'success' | 'warning' | 'error'
): void {
  if (!telegramHapticsEnabled) return;
  const haptics = getTgApp()?.HapticFeedback;
  if (!haptics) return;
  try {
    if (kind === 'success' || kind === 'warning' || kind === 'error') {
      haptics.notificationOccurred?.(kind);
    } else {
      haptics.impactOccurred?.(kind);
    }
  } catch {
    // Ignore unsupported platform haptics
  }
}

export type TelegramLaunchTarget = 'AUCTIONS' | 'SWARM' | 'DUCKS' | 'TASKS' | 'ARENA' | null;

export function showTelegramAlert(message: string): boolean {
  const tg = getTgApp();
  if (!tg?.showAlert) return false;
  try {
    tg.showAlert(message.slice(0, 200));
    return true;
  } catch {
    return false;
  }
}

export function showTelegramPopup(
  params: TelegramPopupParams,
  onSelect?: (buttonId: string) => void
): boolean {
  const tg = getTgApp();
  if (!tg?.showPopup) return false;
  try {
    tg.showPopup(
      {
        title: params.title?.slice(0, 64),
        message: params.message.slice(0, 256),
        buttons: params.buttons,
      },
      onSelect
    );
    return true;
  } catch {
    return false;
  }
}

export function isTelegramAppActive(): boolean {
  const tg = getTgApp();
  if (typeof tg?.isActive === 'boolean') {
    return tg.isActive;
  }
  if (typeof document !== 'undefined') {
    return document.visibilityState !== 'hidden';
  }
  return true;
}

export function subscribeTelegramLifecycle(handlers: {
  onActivated?: () => void;
  onDeactivated?: () => void;
}): () => void {
  const tg = getTgApp();
  const handleActivated = () => handlers.onActivated?.();
  const handleDeactivated = () => handlers.onDeactivated?.();

  try {
    tg?.onEvent?.('activated', handleActivated);
    tg?.onEvent?.('deactivated', handleDeactivated);
  } catch {
    // Ignore older Telegram clients without lifecycle events
  }

  const handleVisibility = () => {
    if (document.visibilityState === 'hidden') {
      handlers.onDeactivated?.();
    } else if (document.visibilityState === 'visible') {
      handlers.onActivated?.();
    }
  };
  const handlePageHide = () => handlers.onDeactivated?.();

  if (typeof document !== 'undefined') {
    document.addEventListener('visibilitychange', handleVisibility);
  }
  if (typeof window !== 'undefined') {
    window.addEventListener('pagehide', handlePageHide);
  }

  return () => {
    try {
      tg?.offEvent?.('activated', handleActivated);
      tg?.offEvent?.('deactivated', handleDeactivated);
    } catch {
      // Ignore cleanup errors
    }
    if (typeof document !== 'undefined') {
      document.removeEventListener('visibilitychange', handleVisibility);
    }
    if (typeof window !== 'undefined') {
      window.removeEventListener('pagehide', handlePageHide);
    }
  };
}

export function getTelegramLaunchTarget(): TelegramLaunchTarget {
  const rawStart = getTelegramStartParam().trim().toLowerCase();
  let queryParam = '';
  if (typeof window !== 'undefined') {
    try {
      const qs = new URLSearchParams(window.location.search);
      queryParam = (
        qs.get('tgWebAppStartParam') ||
        qs.get('startapp') ||
        qs.get('tab') ||
        ''
      )
        .trim()
        .toLowerCase();
    } catch {
      queryParam = '';
    }
  }
  const token = rawStart || queryParam;
  if (!token) return null;
  if (
    token === 'dragon_auctions' ||
    token === 'auctions' ||
    token === 'auction' ||
    token === 'market' ||
    token.startsWith('auc_')
  ) {
    return 'AUCTIONS';
  }
  if (token === 'swarm' || token === 'alliance' || token === 'gods') {
    return 'SWARM';
  }
  if (token === 'ducks' || token === 'feed' || token === 'feeding') {
    return 'DUCKS';
  }
  if (token === 'tasks' || token === 'events' || token === 'missions') {
    return 'TASKS';
  }
  if (token === 'arena' || token === 'tournament') {
    return 'ARENA';
  }
  return null;
}

export function buildTelegramDeepLink(
  target: 'AUCTIONS' | 'SWARM' | 'DUCKS' | 'TASKS' | 'ARENA' = 'AUCTIONS'
): string {
  if (typeof window === 'undefined') return 'https://t.me';
  const paramMap: Record<'AUCTIONS' | 'SWARM' | 'DUCKS' | 'TASKS' | 'ARENA', string> = {
    AUCTIONS: 'dragon_auctions',
    SWARM: 'swarm',
    DUCKS: 'ducks',
    TASKS: 'tasks',
    ARENA: 'arena',
  };
  try {
    const url = new URL(window.location.href);
    url.searchParams.set('tgWebAppStartParam', paramMap[target]);
    return url.toString();
  } catch {
    return window.location.href;
  }
}

export function buildTelegramAuctionDeepLink(): string {
  return buildTelegramDeepLink('AUCTIONS');
}

export function shareViaTelegram(text: string, url: string): boolean {
  const shareUrl = `https://t.me/share/url?url=${encodeURIComponent(url)}&text=${encodeURIComponent(text)}`;
  const tg = getTgApp();
  if (tg?.openTelegramLink) {
    try {
      tg.openTelegramLink(shareUrl);
      return true;
    } catch {
      // Fall through to navigator share / clipboard
    }
  }
  if (typeof navigator !== 'undefined' && typeof navigator.share === 'function') {
    navigator.share({ title: 'DRAGON × AMF', text, url }).catch(() => {});
    return true;
  }
  if (typeof navigator !== 'undefined' && navigator.clipboard?.writeText) {
    navigator.clipboard.writeText(`${text}\n${url}`).catch(() => {});
    return true;
  }
  return false;
}

export function openExternalLink(url: string): void {
  const tg = getTgApp();
  if (url.startsWith('https://t.me/') && tg?.openTelegramLink) {
    tg.openTelegramLink(url);
    return;
  }
  if (tg?.openLink) {
    tg.openLink(url);
    return;
  }
  if (typeof navigator !== 'undefined' && navigator.clipboard?.writeText) {
    navigator.clipboard.writeText(url).catch(() => {});
  }
}
