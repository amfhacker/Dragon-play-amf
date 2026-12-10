import type { V2SessionStatus } from '../session/v2Session.ts';

interface V2TelegramGateProps {
  status: V2SessionStatus;
  onRetry: () => void | Promise<void>;
}

export function V2TelegramGate({ status, onRetry }: V2TelegramGateProps) {
  const checking = status === 'checking';

  return (
    <main className="v2-gate" dir="rtl" aria-live="polite">
      <div className="v2-mark">DRAGON <span>×</span> AMF</div>
      <section className="v2-gate-card">
        <div className="v2-dragon" aria-hidden="true">🐉</div>
        <span className="v2-kicker">TELEGRAM · V2</span>
        <h1>{checking ? 'جارٍ التحقق من جلستك' : 'تعذر التحقق من Telegram'}</h1>
        <p>
          {checking
            ? 'نربط جلستك الآمنة بحساب اللاعب قبل تحميل بيانات V2.'
            : 'افتح اللعبة من Telegram وتحقق من اتصالك، ثم أعد المحاولة.'}
        </p>
        {!checking && (
          <button type="button" onClick={() => void onRetry()}>
            إعادة المحاولة
          </button>
        )}
      </section>
    </main>
  );
}
