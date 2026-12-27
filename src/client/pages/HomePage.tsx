import { useCallback, useEffect, useMemo, useRef, useState, type DragEvent as ReactDragEvent } from 'react';
import { Link, useNavigate } from 'react-router-dom';
import type { ParsedDocument, Rubric, Scenario, SessionSummary } from '../../shared/types';
import { api, ApiError } from '../api';
import { formatBytes, formatDateTime, STATUS_LABEL } from '../utils';
import { STATIC_MODE } from '../staticMode';

const ACCEPT = '.pdf,.pptx,.docx,.md,.markdown,.txt';

export function HomePage() {
  const navigate = useNavigate();
  const fileInputRef = useRef<HTMLInputElement>(null);
  const [scenarios, setScenarios] = useState<Scenario[]>([]);
  const [rubrics, setRubrics] = useState<Rubric[]>([]);
  const [catalogLoading, setCatalogLoading] = useState(true);
  const [catalogError, setCatalogError] = useState('');

  const [document, setDocument] = useState<ParsedDocument | null>(null);
  const [uploading, setUploading] = useState(false);
  const [uploadError, setUploadError] = useState('');
  const [dragging, setDragging] = useState(false);

  const [scenarioId, setScenarioId] = useState('');
  const [title, setTitle] = useState('');
  const [creating, setCreating] = useState(false);
  const [createError, setCreateError] = useState('');

  const [sessions, setSessions] = useState<SessionSummary[]>([]);
  const [sessionsLoading, setSessionsLoading] = useState(true);
  const [deletingId, setDeletingId] = useState('');
  const [listError, setListError] = useState('');

  useEffect(() => {
    let alive = true;
    Promise.all([api.getCatalog(), api.listSessions()])
      .then(([catalog, sessionRes]) => {
        if (!alive) return;
        setScenarios(catalog.scenarios);
        setRubrics(catalog.rubrics);
        setScenarioId((prev) => prev || catalog.scenarios[0]?.id || '');
        setSessions(sessionRes.sessions);
      })
      .catch((error) => {
        if (!alive) return;
        setCatalogError(error instanceof Error ? error.message : '加载配置包失败');
      })
      .finally(() => {
        if (!alive) return;
        setCatalogLoading(false);
        setSessionsLoading(false);
      });
    return () => {
      alive = false;
    };
  }, []);

  const selectedScenario = useMemo(
    () => scenarios.find((item) => item.id === scenarioId) ?? null,
    [scenarios, scenarioId],
  );
  const selectedRubric = useMemo(
    () => rubrics.find((item) => item.id === selectedScenario?.rubricId) ?? null,
    [rubrics, selectedScenario],
  );

  const handleFile = useCallback(async (file: File | undefined | null) => {
    if (!file) return;
    setUploading(true);
    setUploadError('');
    try {
      const parsed = await api.uploadDocument(file);
      setDocument(parsed);
    } catch (error) {
      setUploadError(error instanceof Error ? error.message : '上传或解析失败');
    } finally {
      setUploading(false);
      if (fileInputRef.current) fileInputRef.current.value = '';
    }
  }, []);

  const onDrop = (event: ReactDragEvent<HTMLDivElement>) => {
    event.preventDefault();
    setDragging(false);
    const file = event.dataTransfer.files?.[0];
    void handleFile(file);
  };

  const start = async () => {
    if (!document || !selectedScenario || creating) return;
    setCreating(true);
    setCreateError('');
    try {
      const session = await api.createSession({
        documentId: document.id,
        scenarioId: selectedScenario.id,
        title: title.trim() || undefined,
      });
      navigate(`/sessions/${session.id}`);
    } catch (error) {
      setCreateError(error instanceof ApiError || error instanceof Error ? error.message : '创建演练失败');
      setCreating(false);
    }
  };

  const removeSession = async (item: SessionSummary) => {
    if (deletingId) return;
    const confirmed = window.confirm(
      `确定删除演练“${item.title}”吗？${STATIC_MODE ? '当前浏览器' : '本机'}保存的转写、录音与报告将一并删除，且无法恢复。`,
    );
    if (!confirmed) return;
    setDeletingId(item.id);
    setListError('');
    try {
      await api.deleteSession(item.id);
      setSessions((previous) => previous.filter((session) => session.id !== item.id));
    } catch (error) {
      setListError(error instanceof Error ? error.message : '删除演练失败');
    } finally {
      setDeletingId('');
    }
  };

  const scrollToSection = (id: string) => {
    window.document.getElementById(id)?.scrollIntoView({ behavior: 'smooth', block: 'start' });
  };

  return (
    <div className="home-page">
      <section className="hero">
        <div className="hero-glow hero-glow--1" aria-hidden="true" />
        <div className="hero-glow hero-glow--2" aria-hidden="true" />
        <div className="hero-grid">
          <div className="hero-copy">
            <p className="eyebrow">OnCore · 汇报演练工作台</p>
            <h1 className="hero-title">
              你好，我是 <em className="hero-em">OnCore</em>
              <br />
              先讲给我听.
            </h1>
            <p className="hero-lede">你说，我来听。哪里没讲清，我会直接问。</p>
            <div className="hero-cta">
              <button type="button" className="btn btn-primary" onClick={() => scrollToSection('start')}>
                开始演练 <span aria-hidden="true">→</span>
              </button>
              <Link to="/settings" className="btn btn-ghost">
                模型设置
              </Link>
            </div>
            <ul className="hero-trust">
              <li>上传文档，逐题追问</li>
              <li>开口作答，自动评分</li>
              <li>时间轴回放与历史趋势</li>
            </ul>
          </div>

          <div className="hero-stage">
            <div className="badge-spin" aria-hidden="true">
              <svg viewBox="0 0 120 120">
                <defs>
                  <path id="badgePath" d="M60,60 m-44,0 a44,44 0 1,1 88,0 a44,44 0 1,1 -88,0" />
                </defs>
                <text fontFamily="system-ui, sans-serif" fontSize="8" fontWeight="600" letterSpacing=".9" fill="#233D2C">
                  <textPath href="#badgePath">DOC-GROUNDED · REHEARSAL WORKBENCH · ONCORE ·</textPath>
                </text>
              </svg>
              <span className="badge-core" aria-hidden="true">
                <svg viewBox="0 0 24 24" width="26" height="26" fill="currentColor">
                  <path d="M5 18.5C5 11 10 5 19.5 4.5 19 14 13.5 19 6.5 19c-1 0-1.5-.2-1.5-.5z" />
                </svg>
              </span>
            </div>

            <svg className="hero-art" viewBox="0 0 560 600" role="img" aria-label="OnCore 汇报演练插画">
              <defs>
                <linearGradient id="blobG" x1="0" y1="1" x2="1" y2="0">
                  <stop offset="0" stopColor="#94A880" />
                  <stop offset=".55" stopColor="#BAC5A5" />
                  <stop offset="1" stopColor="#DDD6B5" />
                </linearGradient>
                <linearGradient id="micG" x1="0" y1="0" x2="1" y2="1">
                  <stop offset="0" stopColor="#4F6B54" />
                  <stop offset="1" stopColor="#233D2C" />
                </linearGradient>
                <path id="leaf" d="M0 0 C 20 -22, 52 -22, 72 0 C 52 22, 20 22, 0 0 Z" />
              </defs>

              <g className="hero-blob">
                <path
                  d="M92 316 C 82 196, 182 78, 306 84 C 430 90, 512 178, 494 306 C 476 434, 366 540, 246 526 C 146 514, 102 424, 92 316 Z"
                  fill="url(#blobG)"
                />
                <path
                  d="M126 420 C 176 384, 372 372, 458 430 C 452 492, 366 556, 268 554 C 186 552, 128 492, 126 420 Z"
                  fill="#FAF6EC"
                  opacity=".28"
                />
              </g>

              <circle cx="428" cy="172" r="44" fill="#C96F4A" className="hero-sun" />
              <circle cx="428" cy="172" r="44" fill="none" stroke="#FAF6EC" strokeOpacity=".35" strokeDasharray="2 6" />
              <ellipse cx="286" cy="514" rx="118" ry="17" fill="#233D2C" opacity=".16" />

              <g className="sprig sprig-left">
                <path d="M214 500 C 186 426, 200 342, 246 258" fill="none" stroke="#4F6B54" strokeWidth="4" strokeLinecap="round" />
                <use href="#leaf" transform="translate(200 456) rotate(-52) scale(1.85)" fill="#5F7C63" />
                <use href="#leaf" transform="translate(206 404) rotate(34) scale(1.9)" fill="#7E9273" />
                <use href="#leaf" transform="translate(208 360) rotate(-48) scale(1.65)" fill="#6C8769" />
                <use href="#leaf" transform="translate(222 312) rotate(36) scale(1.6)" fill="#8FA37E" />
                <use href="#leaf" transform="translate(236 274) rotate(-42) scale(1.25)" fill="#5F7C63" />
              </g>
              <g className="sprig sprig-right">
                <path d="M362 500 C 392 430, 410 348, 438 270" fill="none" stroke="#4F6B54" strokeWidth="4" strokeLinecap="round" />
                <use href="#leaf" transform="translate(368 458) rotate(-24) scale(1.8)" fill="#8FA37E" />
                <use href="#leaf" transform="translate(386 408) rotate(50) scale(1.8)" fill="#6C8769" />
                <use href="#leaf" transform="translate(400 358) rotate(-26) scale(1.55)" fill="#7E9273" />
                <use href="#leaf" transform="translate(416 312) rotate(52) scale(1.45)" fill="#9CAF88" />
                <use href="#leaf" transform="translate(432 278) rotate(4) scale(1.1)" fill="#5F7C63" />
              </g>

              <g fill="none" strokeLinecap="round">
                <path className="wave" d="M196 236 C 172 254, 172 288, 196 306" stroke="#C96F4A" strokeWidth="6" />
                <path className="wave wave-delay-1" d="M166 212 C 130 244, 130 298, 166 330" stroke="#C96F4A" strokeWidth="4" opacity=".7" />
                <path className="wave wave-delay-2" d="M364 236 C 388 254, 388 288, 364 306" stroke="#C96F4A" strokeWidth="6" />
                <path className="wave wave-delay-3" d="M394 212 C 430 244, 430 298, 394 330" stroke="#C96F4A" strokeWidth="4" opacity=".7" />
              </g>

              <g className="hero-mic">
                <rect x="250" y="150" width="60" height="128" rx="30" fill="url(#micG)" />
                <rect x="263" y="166" width="12" height="86" rx="6" fill="#fff" opacity=".18" />
                <path d="M218 262 a62 62 0 0 0 124 0" fill="none" stroke="#233D2C" strokeWidth="10" strokeLinecap="round" />
                <line x1="280" y1="326" x2="280" y2="376" stroke="#233D2C" strokeWidth="10" strokeLinecap="round" />
                <line x1="236" y1="380" x2="324" y2="380" stroke="#233D2C" strokeWidth="10" strokeLinecap="round" />
              </g>

              <g className="hero-label" transform="translate(196 438)">
                <rect width="168" height="62" rx="18" fill="#FAF6EC" opacity=".96" />
                <text x="84" y="27" textAnchor="middle" fontFamily="Georgia, serif" fontSize="24" fontWeight="600" letterSpacing="-.5" fill="#233D2C">
                  OnCore
                </text>
                <text x="84" y="46" textAnchor="middle" fontFamily="system-ui, sans-serif" fontSize="9.5" letterSpacing="2" fill="#7A6B4F">
                  先讲给我听
                </text>
                <circle cx="146" cy="16" r="4" fill="#C96F4A" />
              </g>
            </svg>

            <div className="chip chip-one">
              <span className="chip-ic" aria-hidden="true">
                <svg viewBox="0 0 24 24" width="18" height="18" fill="none" stroke="currentColor" strokeWidth="2" strokeLinecap="round">
                  <path d="M12 3v18M7 8v8M17 8v8M3 11v2M21 11v2" />
                </svg>
              </span>
              <span>
                <strong>220 字/分</strong>
                <span className="chip-sub">有效语速</span>
              </span>
            </div>
            <div className="chip chip-two">
              <span className="chip-ic" aria-hidden="true">
                <svg viewBox="0 0 24 24" width="18" height="18" fill="none" stroke="currentColor" strokeWidth="2" strokeLinecap="round" strokeLinejoin="round">
                  <path d="M21 11.5a8.5 8.5 0 0 1-12.3 7.6L3 21l1.9-5.7A8.5 8.5 0 1 1 21 11.5z" />
                </svg>
              </span>
              <span>
                <strong>追问 1/1</strong>
                <span className="chip-sub">每个问题最多追问一次</span>
              </span>
            </div>
          </div>
        </div>
      </section>

      <div className="marquee-band" aria-hidden="true">
        <div className="marquee-track">
          {[0, 1].map((half) => (
            <div className="marquee-half" key={half}>
              {['上传文档', '逐题追问', '开口作答', '即时评分', '时间轴回放', '历史趋势'].map((item) => (
                <span className="m-group" key={item}>
                  <span className="m-item">{item}</span>
                  <span className="m-leaf">✦</span>
                </span>
              ))}
            </div>
          ))}
        </div>
      </div>

      {catalogError && <div className="alert alert-error">{catalogError}</div>}

      <div className="home-grid" id="start">
        <section className="panel">
          <div className="panel-head">
            <span className="step-index">01</span>
            <div>
              <h2>上传材料</h2>
              <p>把要讲的文档给我。</p>
            </div>
          </div>

          <input
            ref={fileInputRef}
            type="file"
            accept={ACCEPT}
            className="visually-hidden"
            onChange={(event) => void handleFile(event.target.files?.[0])}
          />

          {!document ? (
            <div
              className={`dropzone ${dragging ? 'is-dragging' : ''} ${uploading ? 'is-busy' : ''}`}
              onDragOver={(event) => {
                event.preventDefault();
                setDragging(true);
              }}
              onDragLeave={() => setDragging(false)}
              onDrop={onDrop}
              role="button"
              tabIndex={0}
              onClick={() => !uploading && fileInputRef.current?.click()}
              onKeyDown={(event) => {
                if (event.key === 'Enter' || event.key === ' ') {
                  event.preventDefault();
                  if (!uploading) fileInputRef.current?.click();
                }
              }}
            >
              <span className="dropzone-icon" aria-hidden="true">
                <svg viewBox="0 0 24 24" width="26" height="26" fill="none" stroke="currentColor" strokeWidth="1.6">
                  <path d="M12 16V4m0 0L7.5 8.5M12 4l4.5 4.5" strokeLinecap="round" strokeLinejoin="round" />
                  <path d="M4.5 15.5v2.25A2.25 2.25 0 0 0 6.75 20h10.5a2.25 2.25 0 0 0 2.25-2.25V15.5" strokeLinecap="round" />
                </svg>
              </span>
              <strong>{uploading ? '正在解析文档…' : '点击选择，或把文件拖到这里'}</strong>
              <span className="dropzone-hint">
                支持 PDF、PPTX、DOCX、Markdown、TXT · 单文件不超过 20MB
                {STATIC_MODE ? ' · 在浏览器本地解析，不会上传到服务器' : ''}
              </span>
            </div>
          ) : (
            <div className="doc-card">
              <div className="doc-card-top">
                <div className="doc-badge" aria-hidden="true">DOC</div>
                <div className="doc-meta">
                  <strong className="doc-name" title={document.filename}>{document.filename}</strong>
                  <span>
                    {formatBytes(document.sizeBytes)} · {document.charCount.toLocaleString()} 字符 ·{' '}
                    {document.sections.length} 个章节
                    {document.pageCount ? ` · ${document.pageCount} 页` : ''}
                  </span>
                </div>
                <button
                  type="button"
                  className="btn btn-ghost btn-small"
                  onClick={() => {
                    setDocument(null);
                    setUploadError('');
                  }}
                >
                  更换文件
                </button>
              </div>
              <ol className="section-list">
                {document.sections.slice(0, 6).map((section) => (
                  <li key={section.id}>
                    <span className="section-title">{section.title || `段落 ${section.index + 1}`}</span>
                    <span className="section-preview">
                      {section.text.slice(0, 46)}
                      {section.text.length > 46 ? '…' : ''}
                    </span>
                  </li>
                ))}
                {document.sections.length > 6 && (
                  <li className="section-more">还有 {document.sections.length - 6} 个章节未展示</li>
                )}
              </ol>
            </div>
          )}

          {uploadError && <div className="alert alert-error">{uploadError}</div>}
        </section>

        <section className="panel">
          <div className="panel-head">
            <span className="step-index">02</span>
            <div>
              <h2>选择场景</h2>
              <p>挑一个最像你要面对的场景。</p>
            </div>
          </div>

          {catalogLoading ? (
            <div className="skeleton-block">正在加载场景与评价体系…</div>
          ) : (
            <div className="scenario-list" role="radiogroup" aria-label="演练场景">
              {scenarios.map((scenario) => {
                const active = scenario.id === scenarioId;
                return (
                  <button
                    key={scenario.id}
                    type="button"
                    role="radio"
                    aria-checked={active}
                    className={`scenario-option ${active ? 'is-active' : ''}`}
                    onClick={() => setScenarioId(scenario.id)}
                  >
                    <span className="radio-dot" aria-hidden="true" />
                    <span className="scenario-body">
                      <span className="scenario-title-row">
                        <strong>{scenario.name}</strong>
                        <span className="tag">{scenario.persona.role}</span>
                      </span>
                      <span className="scenario-desc">{scenario.description}</span>
                      <span className="scenario-foot">
                        {scenario.questionCount} 个主问题 · 每个主问题最多追问 1 次
                      </span>
                    </span>
                  </button>
                );
              })}
            </div>
          )}

          {selectedRubric && (
            <div className="rubric-preview">
              <div className="rubric-head">
                <span>评价体系</span>
                <strong>{selectedRubric.name}</strong>
                <small>v{selectedRubric.version}</small>
              </div>
              <div className="weight-row">
                {selectedRubric.dimensions.map((dim) => (
                  <span key={dim.id} className="weight-chip" title={dim.description}>
                    {dim.name}
                    <b>{Math.round(dim.weight * 100)}%</b>
                  </span>
                ))}
              </div>
            </div>
          )}

          <label className="field">
            <span>本次演练标题（可选）</span>
            <input
              type="text"
              value={title}
              maxLength={60}
              placeholder={selectedScenario ? `${selectedScenario.name} · ${document?.filename ?? '我的材料'}` : ''}
              onChange={(event) => setTitle(event.target.value)}
            />
          </label>

          {createError && <div className="alert alert-error">{createError}</div>}

          <button
            type="button"
            className="btn btn-primary btn-large btn-block"
            disabled={!document || !selectedScenario || creating}
            onClick={() => void start()}
          >
            {creating ? '正在生成问题树…' : '开始演练 →'}
          </button>
          {!document && <p className="field-note">先给我一份文档。</p>}
        </section>
      </div>

      <section className="history-section" id="history">
        <div className="section-head-row">
          <div>
            <h2>最近演练</h2>
            <p>练过的，都在这儿。</p>
          </div>
        </div>

        {listError && <div className="alert alert-error">{listError}</div>}
        {sessionsLoading ? (
          <div className="skeleton-block">正在读取本地记录…</div>
        ) : sessions.length === 0 ? (
          <div className="empty-inline">
            <strong>还没有演练记录</strong>
            <span>给我一份文档，开始第一次练习。</span>
          </div>
        ) : (
          <div className="session-list">
            {sessions.map((item) => (
              <div key={item.id} className="session-row">
                <Link
                  to={item.status === 'finished' ? `/sessions/${item.id}/report` : `/sessions/${item.id}`}
                  className="session-row-link"
                >
                  <div className="session-row-main">
                    <strong>{item.title}</strong>
                    <span>
                      {item.scenarioName} · {item.documentName} · {item.turnCount} 轮作答
                    </span>
                  </div>
                  <div className="session-row-meta">
                    <span className={`status-chip status-${item.status}`}>{STATUS_LABEL[item.status]}</span>
                    {typeof item.overallScore === 'number' && (
                      <span className="session-score">{Math.round(item.overallScore)}</span>
                    )}
                    <span className="session-time">{formatDateTime(item.updatedAt)}</span>
                    <span className="row-arrow" aria-hidden="true">→</span>
                  </div>
                </Link>
                <button
                  type="button"
                  className="session-delete-btn"
                  onClick={() => void removeSession(item)}
                  disabled={Boolean(deletingId)}
                  aria-label={`删除演练 ${item.title}`}
                  title="删除演练及本地录音"
                >
                  {deletingId === item.id ? '删除中…' : '删除'}
                </button>
              </div>
            ))}
          </div>
        )}
      </section>
    </div>
  );
}
