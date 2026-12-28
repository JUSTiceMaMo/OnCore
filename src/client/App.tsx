import { useEffect, useState } from 'react';
import { Link, NavLink, Route, Routes, useLocation } from 'react-router-dom';
import { api } from './api';
import { HomePage } from './pages/HomePage';
import { SessionPage } from './pages/SessionPage';
import { ReportPage } from './pages/ReportPage';
import { SettingsPage } from './pages/SettingsPage';
import { STATIC_MODE } from './staticMode';

const REVEAL_SELECTOR = [
  '.panel',
  '.history-section',
  '.question-card',
  '.answer-card',
  '.side-card',
  '.completion-card',
  '.report-hero',
  '.metric-strip',
  '.dimension-card',
  '.feedback-card',
  '.timeline-item',
  '.delivery-card',
  '.practice-card',
  '.trend-panel',
  '.report-notes',
  '.settings-card',
  '.empty-state',
].join(', ');

export function App() {
  const [runtime, setRuntime] = useState<{ llmProvider: string; llmModel: string; llmConfigured: boolean } | null>(null);
  const [scrolled, setScrolled] = useState(false);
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
    const onScroll = () => setScrolled(window.scrollY > 10);
    onScroll();
    window.addEventListener('scroll', onScroll, { passive: true });
    return () => window.removeEventListener('scroll', onScroll);
  }, []);

  // Organic scroll-reveal: elements fade/lift in as they enter the viewport.
  useEffect(() => {
    const reduced = window.matchMedia?.('(prefers-reduced-motion: reduce)').matches ?? false;
    if (reduced || typeof IntersectionObserver === 'undefined') return;
    const io = new IntersectionObserver(
      (entries) => {
        entries.forEach((entry) => {
          if (entry.isIntersecting) {
            entry.target.classList.add('is-visible');
            io.unobserve(entry.target);
          }
        });
      },
      { threshold: 0.06, rootMargin: '0px 0px -6% 0px' },
    );
    const register = (el: Element) => {
      const target = el as HTMLElement;
      if (target.dataset.reveal === '1') return;
      target.dataset.reveal = '1';
      target.classList.add('reveal-item');
      io.observe(target);
    };
    const scan = (root: ParentNode) => {
      root.querySelectorAll(REVEAL_SELECTOR).forEach(register);
    };
    scan(document);
    const rootEl = document.getElementById('root');
    const mo = new MutationObserver((mutations) => {
      mutations.forEach((mutation) => {
        mutation.addedNodes.forEach((node) => {
          if (node.nodeType !== 1) return;
          const el = node as Element;
          if (el.matches(REVEAL_SELECTOR)) register(el);
          scan(el);
        });
      });
    });
    if (rootEl) mo.observe(rootEl, { childList: true, subtree: true });
    return () => {
      io.disconnect();
      mo.disconnect();
    };
  }, [location.pathname]);

  const live = Boolean(runtime?.llmConfigured);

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
          <span className="announce-dot" aria-hidden="true">✦</span>
          <span>
            {STATIC_MODE
              ? '本地优先 · 文档、录音和评分只保存在当前浏览器'
              : '本地优先 · 文档、录音和评分只保存在这台设备'}
          </span>
          <span className="utility-sep" aria-hidden="true">·</span>
          <span className="utility-mid">你好，我是 OnCore — 先讲给我听</span>
        </div>
      </div>
      <header className={`app-header ${scrolled ? 'is-scrolled' : ''}`}>
        <div className="app-header-inner">
          <Link to="/" className="brand" aria-label="OnCore 汇报演练工作台">
            <span className="logo-mark" aria-hidden="true">
              <svg viewBox="0 0 24 24" width="18" height="18" fill="currentColor" aria-hidden="true">
                <path d="M5 18.5C5 11 10 5 19.5 4.5 19 14 13.5 19 6.5 19c-1 0-1.5-.2-1.5-.5z" />
              </svg>
            </span>
            <span className="brand-text">
              <strong>
                oncore<span className="logo-dot">.</span>
              </strong>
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
            <Link to="/settings" className={`runtime-pill ${live ? 'is-live' : 'is-warn'}`} title="点击前往设置">
              <span className="dot" />
              {runtime ? (live ? runtime.llmModel : '未配置模型') : STATIC_MODE ? '读取设置中' : '检查服务中'}
            </Link>
            <Link to="/" className="header-cta" onClick={scrollToStart} aria-label="开始演练">
              <span className="header-cta-label">开始演练</span>
              <span aria-hidden="true">→</span>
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
        <span>
          {STATIC_MODE
            ? 'OnCore · 先讲给我听，陪你练好每一次开口 · 数据只保存在当前浏览器'
            : 'OnCore · 先讲给我听，陪你练好每一次开口'}
        </span>
        <span className="footer-mono">rehearsal-workbench v0.1</span>
      </footer>
    </div>
  );
}
