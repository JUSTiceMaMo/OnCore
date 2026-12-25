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

  return (
    <div className="app-shell">
      <div className="utility-strip">
        <div className="utility-strip-inner">
          <span>OnCore — Rehearsal Workbench</span>
          <span className="utility-mid">Doc-grounded · Local-first · Model-agnostic</span>
          <span className="utility-end">
            <span className="accent-square" aria-hidden="true" />
            AI 评委演练
          </span>
        </div>
      </div>
      <header className="app-header">
        <div className="app-header-inner">
          <Link to="/" className="brand" aria-label="OnCore 汇报演练工作台">
            <span className="brand-text">
              <strong>
                oncore<span className="brand-square" aria-hidden="true" />
              </strong>
              <small>汇报演练工作台 · Rehearsal Workbench</small>
            </span>
          </Link>
          <nav className="main-nav" aria-label="主导航">
            <NavLink to="/" end>
              <span className="nav-num">01</span>演练
            </NavLink>
            <NavLink to="/settings">
              <span className="nav-num">02</span>设置
            </NavLink>
          </nav>
          <Link to="/settings" className={`runtime-pill ${live ? 'is-live' : 'is-mock'}`} title="点击前往设置">
            <span className="dot" />
            {runtime ? (live ? `DeepSeek · ${runtime.llmModel}` : 'Mock 模式') : STATIC_MODE ? '读取设置中' : '检查服务中'}
          </Link>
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
        <span>
          {STATIC_MODE
            ? '本地优先 · 你的文档、录音与评分只保存在当前浏览器，不会上传到静态站点'
            : '本地优先 · 你的文档、录音与评分只保存在这台设备上'}
        </span>
        <span className="footer-mono">rehearsal-workbench v0.1</span>
      </footer>
    </div>
  );
}
