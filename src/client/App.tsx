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
  const [proofOn, setProofOn] = useState(true);
  const [profileOpen, setProfileOpen] = useState(false);
  const profileRef = useRef<HTMLDivElement | null>(null);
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
    setProfileOpen(false);
  }, [location.pathname]);

  useEffect(() => {
    if (!profileOpen) return;
    const onPointerDown = (event: PointerEvent) => {
      if (profileRef.current && !profileRef.current.contains(event.target as Node)) setProfileOpen(false);
    };
    const onKeyDown = (event: KeyboardEvent) => {
      if (event.key === 'Escape') setProfileOpen(false);
    };
    document.addEventListener('pointerdown', onPointerDown);
    document.addEventListener('keydown', onKeyDown);
    return () => {
      document.removeEventListener('pointerdown', onPointerDown);
      document.removeEventListener('keydown', onKeyDown);
    };
  }, [profileOpen]);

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
    <div className={`app-shell ${proofOn ? '' : 'proof-off'}`}>
      <a className="skip-link" href="#main">
        跳到主要内容
      </a>
      <div className="grain" aria-hidden="true" />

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

          <div className="top-actions" aria-label="工具">
            <Link to="/settings" className="tool-btn" title="模型与语音设置" aria-label="模型与语音设置">
              <svg viewBox="0 0 16 16" fill="none" stroke="currentColor" strokeWidth="1.35" aria-hidden="true">
                <circle cx="8" cy="8" r="2.1" />
                <path d="M8 1.8v1.6M8 12.6v1.6M2.1 8h1.6M12.3 8h1.6M3.8 3.8l1.1 1.1M11.1 11.1l1.1 1.1M12.2 3.8l-1.1 1.1M4.9 11.1l-1.1 1.1" strokeLinecap="round" />
              </svg>
              <span className="tool-label">设置</span>
            </Link>
            <button
              className="tool-btn"
              type="button"
              aria-pressed={proofOn}
              title="显示或隐藏批注标记"
              aria-label="显示或隐藏批注标记"
              onClick={() => setProofOn((value) => !value)}
            >
              <svg viewBox="0 0 16 16" fill="none" stroke="currentColor" strokeWidth="1.35" aria-hidden="true">
                <path d="M3 13l.7-2.9L10.8 3l2.2 2.2-7.1 7.1L3 13z" strokeLinejoin="round" />
                <path d="M9.6 4.2l2.2 2.2M3.5 10.8l1.7 1.7" strokeLinecap="round" />
              </svg>
              <span className="tool-label">显示批注</span>
            </button>
            <button
              className="tool-btn"
              type="button"
              title="打印或导出 PDF"
              aria-label="打印或导出 PDF"
              onClick={() => window.print()}
            >
              <svg viewBox="0 0 16 16" fill="none" stroke="currentColor" strokeWidth="1.35" aria-hidden="true">
                <path d="M8 2v8M5 7.2l3 3 3-3M3 12.8h10" strokeLinecap="round" strokeLinejoin="round" />
              </svg>
              <span className="tool-label">导出 PDF</span>
            </button>
            <div className="profile-wrap" ref={profileRef}>
              <button
                className="tool-btn"
                type="button"
                aria-expanded={profileOpen}
                aria-haspopup="dialog"
                title="本地用户与运行状态"
                aria-label="本地用户与运行状态"
                onClick={() => setProfileOpen((value) => !value)}
              >
                <svg viewBox="0 0 16 16" fill="none" stroke="currentColor" strokeWidth="1.35" aria-hidden="true">
                  <circle cx="8" cy="5.4" r="2.3" />
                  <path d="M3.4 13c.5-2.1 2.2-3.2 4.6-3.2s4.1 1.1 4.6 3.2" strokeLinecap="round" />
                </svg>
                <span className="tool-label">个人资料</span>
              </button>
              {profileOpen && (
                <div className="profile-pop" role="dialog" aria-label="个人资料与本地状态">
                  <div className="profile-pop-head">
                    <span className="profile-pop-kicker">本地用户</span>
                    <strong>OnCore 本地工作区</strong>
                  </div>
                  <dl className="profile-pop-list">
                    <div>
                      <dt>模型服务</dt>
                      <dd>{runtime ? (live ? `${runtime.llmProvider} / ${runtime.llmModel}` : '未配置模型') : runtimeLabel}</dd>
                    </div>
                    <div>
                      <dt>数据位置</dt>
                      <dd>{STATIC_MODE ? '当前浏览器（IndexedDB）' : '本机 data/ 目录'}</dd>
                    </div>
                    <div>
                      <dt>隐私方式</dt>
                      <dd>文档、录音与评分仅保存在本地</dd>
                    </div>
                  </dl>
                  <div className="profile-pop-actions">
                    <Link to="/settings" className="btn btn-primary btn-small" onClick={() => setProfileOpen(false)}>
                      打开模型设置 →
                    </Link>
                    <button type="button" className="btn btn-ghost btn-small" onClick={() => setProfileOpen(false)}>
                      关闭
                    </button>
                  </div>
                </div>
              )}
            </div>
          </div>
        </div>
      </header>

      <main className="app-main" id="main" tabIndex={-1}>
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
                  <h1>这里没有可校样的页面</h1>
                  <p>请返回首页继续。</p>
                  <Link className="btn btn-primary" to="/">
                    回到首页
                  </Link>
                </div>
              </section>
            }
          />
        </Routes>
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
          <b>本地优先</b> · 先讲给我听，陪你练好每一次开口 ·{' '}
          {STATIC_MODE ? '文档、录音与评分只保存在当前浏览器' : '文档、录音与评分只保存在这台设备'}
          <br />
          <span className="colophon-cn">上传文档作为唯一知识源，AI 逐题追问；开口作答后生成可回放的校样报告。</span>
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
