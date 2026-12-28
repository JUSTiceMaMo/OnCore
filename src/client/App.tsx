import { useEffect, useRef, useState } from 'react';
import { Link, Route, Routes, useLocation } from 'react-router-dom';
import { api } from './api';
import { HomePage } from './pages/HomePage';
import { SessionPage } from './pages/SessionPage';
import { ReportPage } from './pages/ReportPage';
import { SettingsPage } from './pages/SettingsPage';
import { STATIC_MODE } from './staticMode';

export function App() {
  const [runtime, setRuntime] = useState<{ llmProvider: string; llmModel: string; llmConfigured: boolean } | null>(null);
  const [scrollProgress, setScrollProgress] = useState(0);
  const frameRef = useRef(0);
  const location = useLocation();

  useEffect(() => {
    let alive = true;
    api
      .health()
      .then((res) => {
        if (alive) {
          setRuntime({
            llmProvider: res.runtime.llmProvider,
            llmModel: res.runtime.llmModel,
            llmConfigured: Boolean(res.runtime.llmConfigured),
          });
        }
      })
      .catch(() => undefined);
    return () => {
      alive = false;
    };
  }, []);

  useEffect(() => {
    const update = () => {
      frameRef.current = 0;
      const root = document.documentElement;
      const max = root.scrollHeight - window.innerHeight;
      setScrollProgress(max > 0 ? Math.max(0, Math.min(1, window.scrollY / max)) : 0);
    };
    const schedule = () => {
      if (!frameRef.current) frameRef.current = window.requestAnimationFrame(update);
    };
    update();
    window.addEventListener('scroll', schedule, { passive: true });
    window.addEventListener('resize', schedule);
    const observer = typeof ResizeObserver !== 'undefined' ? new ResizeObserver(schedule) : null;
    observer?.observe(document.body);
    return () => {
      window.removeEventListener('scroll', schedule);
      window.removeEventListener('resize', schedule);
      observer?.disconnect();
      if (frameRef.current) window.cancelAnimationFrame(frameRef.current);
    };
  }, [location.pathname]);

  const live = Boolean(runtime?.llmConfigured);
  const sessionMatch = location.pathname.match(/^\/sessions\/([^/]+)(\/report)?\/?$/);
  const sessionId = sessionMatch?.[1];
  const isReport = Boolean(sessionMatch?.[2]);
  const isHome = location.pathname === '/';
  const isSettings = location.pathname === '/settings';

  const runtimeLabel = runtime
    ? live
      ? `模型 ${runtime.llmModel}`
      : '未配置模型'
    : STATIC_MODE
      ? '读取设置中'
      : '检查服务中';

  return (
    <div className="app-shell">
      <a className="skip-link" href="#main">
        跳到主要内容
      </a>
      <div className="grain" aria-hidden="true" />
      <div className="scroll-progress" aria-hidden="true">
        <span style={{ transform: `scaleX(${scrollProgress})` }} />
      </div>

      <header className="topbar">
        <div className="topbar-inner">
          <Link to="/" className="brand brand-btn" aria-label="OnCore 汇报演练工作台，返回演练首页">
            <svg className="brand-mark" viewBox="0 0 36 36" fill="none" aria-hidden="true">
              <circle cx="18" cy="18" r="14.4" stroke="#1b1916" strokeWidth="1.8" />
              <path d="M18 3.6A14.4 14.4 0 0 1 32.4 18" stroke="#b63d28" strokeWidth="2.3" strokeLinecap="round" />
              <circle cx="18" cy="18" r="4.6" fill="#b63d28" />
              <path d="M5.6 18h3.2l1.5-2.8 2.2 5.8 1.9-4.2 1.3 1.2h2" stroke="#1b1916" strokeWidth="1.35" strokeLinecap="round" strokeLinejoin="round" />
            </svg>
            <span className="brand-name">OnCore</span>
            <span className="brand-meta brand-meta-cn">
              <span className={`status-dot ${live ? '' : 'is-warn'}`} aria-hidden="true" />
              <span>
                汇报演练工作台
                <br />
                {runtimeLabel}
              </span>
            </span>
          </Link>

          <nav className="app-nav" aria-label="主导航">
            <Link to="/" className={`app-nav-item ${isHome ? 'is-active' : ''}`} aria-current={isHome ? 'page' : undefined}>
              <span className="nav-no">01</span> 演练首页
            </Link>
            {sessionId && (
              <Link
                to={`/sessions/${sessionId}`}
                className={`app-nav-item ${!isReport ? 'is-active' : ''}`}
                aria-current={!isReport ? 'page' : undefined}
              >
                <span className="nav-no">02</span> 演练工作台
              </Link>
            )}
            {sessionId && (
              <Link
                to={`/sessions/${sessionId}/report`}
                className={`app-nav-item ${isReport ? 'is-active' : ''}`}
                aria-current={isReport ? 'page' : undefined}
              >
                <span className="nav-no">03</span> 评估报告
              </Link>
            )}
            <Link to="/settings" className={`app-nav-item ${isSettings ? 'is-active' : ''}`} aria-current={isSettings ? 'page' : undefined}>
              <span className="nav-no">04</span> 模型设置
            </Link>
          </nav>

        </div>
      </header>

      <main className="app-main" id="main" tabIndex={-1}>
        <div className="route-stage" key={location.pathname}>
        <Routes>
          <Route path="/" element={<HomePage />} />
          <Route path="/sessions/:sessionId" element={<SessionPage />} />
          <Route path="/sessions/:sessionId/report" element={<ReportPage />} />
          <Route path="/settings" element={<SettingsPage />} />
          <Route
            path="*"
            element={
              <section className="empty-state editorial-panel">
                <div className="empty-state-body">
                  <p className="eyebrow">页面不存在</p>
                  <h1>未找到该页面</h1>
                  <p>当前地址无对应页面，请返回演练首页。</p>
                  <Link className="btn btn-primary" to="/">
                    回到首页
                  </Link>
                </div>
              </section>
            }
          />
        </Routes>
        </div>
      </main>

      <footer className="colophon">
        <div className="colophon-brand">
          <svg viewBox="0 0 36 36" fill="none" aria-hidden="true">
            <circle cx="18" cy="18" r="14.4" stroke="#1b1916" strokeWidth="1.8" />
            <path d="M18 3.6A14.4 14.4 0 0 1 32.4 18" stroke="#b63d28" strokeWidth="2.3" strokeLinecap="round" />
            <circle cx="18" cy="18" r="4.6" fill="#b63d28" />
          </svg>
          <strong>OnCore</strong>
        </div>
        <p>
          <span className="colophon-row">
            <b>本地优先</b>
            <span>存储：{STATIC_MODE ? '当前浏览器（IndexedDB）' : '本机 data/ 目录'}</span>
            <span>流程：文档 → 问题 → 作答 → 评分 → 报告</span>
          </span>
          <span className="colophon-cn">
            <span className="colophon-fact">唯一知识源：上传文档</span>
            <span className="colophon-dims">
              <span>评估维度：</span>
              <span>内容覆盖</span>
              <span aria-hidden="true">/</span>
              <span>结构</span>
              <span aria-hidden="true">/</span>
              <span>逻辑</span>
              <span aria-hidden="true">/</span>
              <span>流畅度</span>
              <span aria-hidden="true">/</span>
              <span>临场应对</span>
            </span>
          </span>
        </p>
        <div className="footer-links">
          <Link className="back-top" to="/settings">
            设置与隐私说明 →
          </Link>
          <button className="back-top" type="button" onClick={() => window.scrollTo({ top: 0, behavior: 'smooth' })}>
            ↑ 返回顶部
          </button>
        </div>
      </footer>
    </div>
  );
}
