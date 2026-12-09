import React from 'react';
import { V2TelegramGate } from '../features/telegram/V2TelegramGate';
import { useV2Session } from '../features/session/v2Session';

export function V2App() {
  const { session, retry } = useV2Session();

  if (session.status !== 'verified') return <V2TelegramGate status={session.status} onRetry={retry} />;

  return (
    <main className="v2-shell" dir="rtl">
      <header className="v2-header">
        <div>
          <span className="v2-kicker">DRAGON × AMF</span>
          <h1>الإصدار الجديد</h1>
        </div>
        <span className="v2-version">V2.0.0-alpha.1</span>
      </header>
      <section className="v2-brief-card">
        <span className="v2-status">تم التحقق من Telegram</span>
        <h2>بوابة اللاعب جاهزة</h2>
        <p>هذه مساحة V2 المستقلة. ستُضاف إليها حالة اللاعب المؤكدة والميزات الجديدة دون التأثير على إصدار Legacy.</p>
      </section>
      <section className="v2-roadmap">
        <div><strong>01</strong><span>Telegram Gate</span></div>
        <div><strong>02</strong><span>Player State</span></div>
        <div><strong>03</strong><span>Realtime</span></div>
      </section>
    </main>
  );
}
