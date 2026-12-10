import { useEffect, useMemo, useState } from 'react';
import { V2TelegramGate } from '../features/telegram/V2TelegramGate.tsx';
import { useV2Session } from '../features/session/v2Session.ts';
import { useV2PlayerState } from '../features/player/v2PlayerState.ts';
import { submitV2Operation } from '../features/operations/v2Operations.ts';
import { V2ApiError } from '../services/v2ApiClient.ts';

const featureCards = [
  { icon: '🐉', title: 'التنانين', detail: 'إدارة مجموعتك وتطويرها', tone: 'gold' },
  { icon: '🥚', title: 'الحضانة', detail: 'بيضك ومواعيد الفقس', tone: 'blue' },
  { icon: '⚔️', title: 'المزاد', detail: 'تداول آمن مؤكد من الخادم', tone: 'purple' },
  { icon: '🏆', title: 'الترتيب', detail: 'مركزك بين اللاعبين', tone: 'green' },
];

function displayName(profile: { first_name?: string | null; username?: string | null }) {
  return profile.first_name || profile.username || 'أيها اللاعب';
}

function syncLabel(status: string) {
  if (status === 'loading') return 'جارٍ جلب الحالة...';
  if (status === 'synced') return 'متزامنة مع الخادم';
  if (status === 'conflict') return 'تعارض إصدار — أعد المزامنة';
  if (status === 'error') return 'تعذر الوصول إلى الخادم';
  return 'لم تتم المزامنة بعد';
}

export function V2App() {
  const { session, retry } = useV2Session();
  const { state, syncStatus, lastError, load, applyConfirmedVersion } = useV2PlayerState();
  const [operationStatus, setOperationStatus] = useState<'idle' | 'sending' | 'confirmed' | 'error'>('idle');
  const [dailyStatus, setDailyStatus] = useState<'idle' | 'sending' | 'confirmed' | 'error'>('idle');

  useEffect(() => {
    if (session.status === 'verified') void load();
  }, [session.status, load]);

  const playerName = useMemo(() => state ? displayName(state.profile) : 'أيها اللاعب', [state]);

  async function sendHeartbeat() {
    if (!state || operationStatus === 'sending') return;
    setOperationStatus('sending');
    try {
      const result = await submitV2Operation(
        'player.heartbeat',
        { clientTime: new Date().toISOString(), surface: 'v2-dashboard' },
        state.stateVersion,
      );
      applyConfirmedVersion(result.stateVersion);
      setOperationStatus('confirmed');
      window.setTimeout(() => setOperationStatus('idle'), 1800);
    } catch (error) {
      setOperationStatus('error');
      if (error instanceof V2ApiError && error.payload.code === 'STATE_VERSION_CONFLICT') await load();
    }
  }

  async function claimDailyLogin() {
    if (!state || state.dailyLoginClaimed || dailyStatus === 'sending') return;
    setDailyStatus('sending');
    try {
      const result = await submitV2Operation('mission.daily_login.claim', {}, state.stateVersion);
      applyConfirmedVersion(result.stateVersion);
      await load();
      setDailyStatus('confirmed');
    } catch (error) {
      setDailyStatus('error');
      await load();
    }
  }

  if (session.status !== 'verified') return <V2TelegramGate status={session.status} onRetry={retry} />;

  return (
    <main className="v2-shell" dir="rtl">
      <header className="v2-header">
        <div>
          <span className="v2-kicker">DRAGON × AMF · SERVER-FIRST</span>
          <h1>مرحبًا، {playerName}</h1>
          <p className="v2-subtitle">لوحة اللاعب في الإصدار المستقل V2</p>
        </div>
        <div className="v2-header-meta">
          <span className="v2-version">V2.0.0-alpha.1</span>
          <span className="v2-online-dot"><i /> Telegram موثق</span>
        </div>
      </header>

      <section className="v2-player-banner">
        <div>
          <span className="v2-eyebrow">حالة الحساب</span>
          <h2>{syncLabel(syncStatus)}</h2>
          <p>{lastError ? `رمز النظام: ${lastError}` : 'هذه الواجهة تعرض حالة اللاعب وتختبر اتصال الخادم فقط. مزايا اللعبة ستُفعّل بعد اكتمال مساراتها الخادمية.'}</p>
        </div>
        <div className="v2-version-badge">الإصدار<br /><strong>{state?.stateVersion ?? '—'}</strong></div>
      </section>

      <section className="v2-dashboard-grid">
        <div className="v2-panel v2-panel-wide">
          <div className="v2-panel-heading"><div><span className="v2-eyebrow">ملخص اللاعب</span><h2>مواردك الحالية</h2></div><span className="v2-eyebrow">محفوظة خادميًا</span></div>
          <div className="v2-wallet-grid">
            <div className="v2-wallet-card wallet-amf"><span>AMF</span><strong>—</strong><small>الرصيد الأساسي</small></div>
            <div className="v2-wallet-card wallet-corn"><span>ذرة</span><strong>{state?.wallet.corn.toLocaleString('ar')}</strong><small>موارد التطوير</small></div>
            <div className="v2-wallet-card wallet-stars"><span>نجوم</span><strong>{state?.wallet.stars.toLocaleString('ar')}</strong><small>المكافآت</small></div>
          </div>
          <div className="v2-state-footer"><span>آخر تحديث: {state?.updatedAt ? new Date(state.updatedAt).toLocaleTimeString('ar', { hour: '2-digit', minute: '2-digit' }) : '—'}</span><button type="button" className="v2-text-button" onClick={() => void load()} disabled={syncStatus === 'loading'}>{syncStatus === 'loading' ? 'جارٍ التحديث' : 'تحديث الحالة'}</button></div>
        </div>

        <aside className="v2-panel v2-action-panel">
          <span className="v2-eyebrow">اتصال الخادم</span>
          <h2>نبضة اللاعب</h2>
          <p>اختبر الحفظ المؤكد من الخادم دون تعديل بياناتك المحلية.</p>
          <button type="button" className="v2-primary-button" onClick={() => void sendHeartbeat()} disabled={!state || operationStatus === 'sending'}>
            {operationStatus === 'sending' ? 'جارٍ التأكيد...' : operationStatus === 'confirmed' ? 'تم التأكيد ✓' : operationStatus === 'error' ? 'تعذر التأكيد — أعد المحاولة' : 'إرسال نبضة آمنة'}
          </button>
          <span className="v2-operation-note">لا تعتمد العمليات التنافسية على المتصفح</span>
          <hr />
          <h2>مهمة الدخول اليومية</h2>
          <p>مكافأة المهمة: ١٤٠ ذرة، تُسجّل في محفظتك بعد تأكيد الخادم.</p>
          <button type="button" className="v2-primary-button" onClick={() => void claimDailyLogin()} disabled={!state || state.dailyLoginClaimed || dailyStatus === 'sending'}>
            {state?.dailyLoginClaimed ? 'استلمت مكافأة اليوم' : dailyStatus === 'sending' ? 'جارٍ التحقق...' : dailyStatus === 'confirmed' ? 'تم التأكيد من الخادم ✓' : dailyStatus === 'error' ? 'تعذر الاستلام — حدّث الحالة' : 'استلام مكافأة اليوم'}
          </button>
        </aside>
      </section>

      <section className="v2-feature-section">
        <div className="v2-section-heading"><div><span className="v2-eyebrow">عالمك الجديد</span><h2>أقسام اللعبة</h2></div><span>تفتح تباعًا مع اكتمال V2</span></div>
        <div className="v2-feature-grid">{featureCards.map((feature) => <article className={`v2-feature-card tone-${feature.tone}`} key={feature.title}><span className="v2-feature-icon">{feature.icon}</span><div><h3>{feature.title}</h3><p>{feature.detail}</p></div><span className="v2-lock">قريبًا</span></article>)}</div>
      </section>
    </main>
  );
}
