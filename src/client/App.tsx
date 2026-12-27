import { useEffect, useState } from 'react';
import { Link, NavLink, Route, Routes } from 'react-router-dom';
import { api } from './api';
import { HomePage } from './pages/HomePage';
import { SessionPage } from './pages/SessionPage';
import { ReportPage } from './pages/ReportPage';
import { SettingsPage } from './pages/SettingsPage';
import { STATIC_MODE } from './staticMode';

export function App() {
  const [runtime, setRuntime] = useState<{ llmProvider: string; llmModel: string } | null>(null);

  useEffect(() => {
    let alive = true;
    api
      .health()
      .then((res) => {
        if (alive) setRuntime({ llmProvider: res.runtime.llmProvider, llmModel: res.runtime.llmModel });
      })
      .catch(() => undefined);
    return () => {
      alive = false;
    };
  }, []);

  const live = runtime?.llmProvider === 'openai-compatible';

  const scrollToStart = () => {
    if (window.location.hash === '#/' || window.location.hash === '' || window.location.hash === '#') {
      window.setTimeout(() => {
        document.getElementById('start')?.scrollIntoView({ behavior: 'smooth', block: 'start' });
      }, 60);
    }
  };

  return (
    <div className="app-shell">
      <div className="utility-strip">
        <div className="utility-strip-inner">
          <span className="utility-dot" aria-hidden="true" />
          <span className="utility-note">
            {STATIC_MODE
              ? '本地优先 · 文档、录音和评分只保存在当前浏览器'
              : '本地优先 · 文档、录音和评分只保存在这台设备'}
          </span>
        </div>
      </div>
      <header className="app-header">
        <div className="app-header-inner">
          <Link to="/" className="brand" aria-label="OnCore 汇报演练工作台">
            <span className="brand-text">
              <strong>OnCore</strong>
              <small>汇报演练工作台</small>
            </span>
          </Link>
          <nav className="main-nav" aria-label="主导航">
            <NavLink to="/" end>
              演练
            </NavLink>
            <NavLink to="/settings">设置</NavLink>
          </nav>
          <div className="header-actions">
            <Link to="/settings" className={`runtime-pill ${live ? 'is-live' : 'is-mock'}`} title="点击前往设置">
              <span className="dot" />
              {runtime ? (live ? `DeepSeek · ${runtime.llmModel}` : 'Mock 模式') : STATIC_MODE ? '读取设置中' : '检查服务中'}
            </Link>
            <Link to="/" className="header-cta" onClick={scrollToStart}>
              开始演练 <span aria-hidden="true">→</span>
            </Link>
          </div>
        </div>
      </header>
      <main className="app-main">
        <Routes>
          <Route path="/" element={<HomePage />} />
          <Route path="/sessions/:sessionId" element={<SessionPage />} />
          <Route path="/sessions/:sessionId/report" element={<ReportPage />} />
          <Route path="/settings" element={<SettingsPage />} />
          <Route
            path="*"
            element={
              <section className="empty-state">
                <h1>页面不存在</h1>
                <p>请返回首页继续。</p>
                <Link className="btn btn-primary" to="/">
                  回到首页
                </Link>
              </section>
            }
          />
        </Routes>
      </main>
      <footer className="app-footer">
        <span>OnCore · 陪你练好每一次开口</span>
        <span className="footer-mono">rehearsal-workbench v0.1</span>
      </footer>
    </div>
  );
}
