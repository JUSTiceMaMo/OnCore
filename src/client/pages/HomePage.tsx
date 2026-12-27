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

  return (
    <div className="home-page">
      <section className="hero">
        <div className="hero-guides" aria-hidden="true">
          <span />
          <span />
          <span />
          <span />
          <span />
          <span />
          <span />
          <span />
          <span />
          <span />
          <span />
          <span />
        </div>
        <p className="eyebrow">DOC-GROUNDED REHEARSAL</p>
        <h1>
          把你的材料，练成一场
          <br />
          经得起追问的汇报<span className="accent">.</span>
        </h1>
        <p className="hero-sub">
          上传你的汇报或技术文档，由 AI 评委像真实领导一样逐题追问。开口作答、现场转写、自动评分，
          最后拿到一份覆盖内容、结构、逻辑、流畅度与临场应对的评价报告，并按时间轴回放。
        </p>
        <div className="hero-steps" aria-label="使用流程">
          <span><b>01</b> 上传唯一知识源</span>
          <span><b>02</b> 开口演练与追问</span>
          <span><b>03</b> 多维报告与回放</span>
        </div>
      </section>

      {catalogError && <div className="alert alert-error">{catalogError}</div>}

      <div className="home-grid">
        <section className="panel">
          <div className="panel-head">
            <span className="step-index">01</span>
            <div>
              <h2>上传汇报材料</h2>
              <p>你的文档是本次演练唯一的事实来源。</p>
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
              <h2>选择演练场景</h2>
              <p>场景决定评委的角色、追问风格与评价体系。</p>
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
          {!document && <p className="field-note">先上传一份文档，再开始生成问题。</p>}
        </section>
      </div>

      <section className="history-section">
        <div className="section-head-row">
          <div>
            <h2>最近演练</h2>
            <p>每次演练都会完整保存在{STATIC_MODE ? '当前浏览器' : '本机'}，可随时继续或回看。</p>
          </div>
        </div>

        {listError && <div className="alert alert-error">{listError}</div>}
        {sessionsLoading ? (
          <div className="skeleton-block">正在读取本地记录…</div>
        ) : sessions.length === 0 ? (
          <div className="empty-inline">
            <strong>还没有演练记录</strong>
            <span>上传一份材料，开始你的第一次开口练习。</span>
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
