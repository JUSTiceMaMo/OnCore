import { useCallback, useEffect, useRef, useState, type DragEvent as ReactDragEvent } from 'react';
import { Link, useNavigate } from 'react-router-dom';
import type { ParsedDocument, SessionSummary } from '../../shared/types';
import { api, ApiError } from '../api';
import { FlowDiagram } from '../components/FlowDiagram';
import { Reveal } from '../components/Reveal';
import { formatBytes, formatDateTime, formatSessionTitle, STATUS_LABEL } from '../utils';
import { STATIC_MODE } from '../staticMode';

const ACCEPT = '.pdf,.pptx,.docx,.md,.markdown,.txt';

const HERO_WAVE = [
  18, 30, 46, 62, 40, 74, 88, 54, 34, 68, 96, 76, 48, 30, 58, 84, 66, 42, 92, 70, 38, 26, 52, 80, 64, 36, 44, 72, 56,
  32, 60, 90, 68, 40, 28, 50, 78, 58, 34, 46, 86, 64, 38, 24, 48, 70, 54, 30,
];

export function HomePage() {
  const navigate = useNavigate();
  const fileInputRef = useRef<HTMLInputElement>(null);

  const [document, setDocument] = useState<ParsedDocument | null>(null);
  const [uploading, setUploading] = useState(false);
  const [uploadError, setUploadError] = useState('');
  const [dragging, setDragging] = useState(false);

  const [prompt, setPrompt] = useState('');
  const [title, setTitle] = useState('');
  const [creating, setCreating] = useState(false);
  const [createError, setCreateError] = useState('');

  const [sessions, setSessions] = useState<SessionSummary[]>([]);
  const [sessionsLoading, setSessionsLoading] = useState(true);
  const [deletingId, setDeletingId] = useState('');
  const [listError, setListError] = useState('');
  const [modelReady, setModelReady] = useState<boolean | null>(null);

  useEffect(() => {
    let alive = true;
    Promise.all([api.listSessions(), api.getConfig()])
      .then(([sessionRes, config]) => {
        if (!alive) return;
        setSessions(sessionRes.sessions);
        setModelReady(config.llm.hasApiKey);
      })
      .catch((error) => {
        if (!alive) return;
        setListError(error instanceof Error ? error.message : '读取本地记录失败');
        setModelReady(true);
      })
      .finally(() => {
        if (alive) setSessionsLoading(false);
      });
    return () => {
      alive = false;
    };
  }, []);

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
    if (!document || creating || modelReady === false) return;
    setCreating(true);
    setCreateError('');
    try {
      const session = await api.createSession({
        documentId: document.id,
        prompt: prompt.trim() || undefined,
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
      `确定删除演练“${formatSessionTitle(item.title)}”吗？${STATIC_MODE ? '当前浏览器' : '本机'}保存的转写、录音与报告将一并删除，且无法恢复。`,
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
    <div className="home-view">
      <section className="home-hero" aria-labelledby="homeTitle">
        <div className="home-hero-copy">
          <p className="home-kicker">OnCore / 汇报演练工作台 / 本地优先</p>
          <h1 className="home-title" id="homeTitle">
            先讲给我听<span className="title-dot">.</span>
          </h1>
          <p className="home-lede">
            <span>唯一知识源：上传文档</span>
            <span>评估维度：内容覆盖 / 结构 / 逻辑 / 流畅度 / 临场应对</span>
          </p>
          <FlowDiagram
            label="演练流程"
            className="home-flow"
            steps={[
              { label: '上传文档', detail: '唯一知识源' },
              { label: '生成问题', detail: '评委 + 评分标准' },
              { label: '逐题作答', detail: '录音或文字' },
              { label: '临场追问', detail: '每主问题 ≤1 次' },
              { label: '统一评分', detail: '分维度 + 综合得分' },
              { label: '评价报告', detail: '时间轴回放' },
            ]}
          />
          <div className="home-cta">
            <button type="button" className="btn btn-primary" onClick={() => scrollToSection('start')}>
              开始演练 <span aria-hidden="true">→</span>
            </button>
            <Link to="/settings" className="btn btn-ghost">
              模型与语音设置
            </Link>
          </div>
          <ul className="home-trust" aria-label="运行特性">
            <li>
              <b>存储</b> {STATIC_MODE ? '当前浏览器 IndexedDB' : '本机 data/ 目录'}
            </li>
            <li>
              <b>输入</b> 录音转写 / 文本
            </li>
            <li>
              <b>输出</b> 评价报告 / 时间轴 / 导出
            </li>
          </ul>
        </div>

        <div className="home-visual" aria-hidden="true">
          <div className="visual-top">
            <span>本地工作台 / ONCORE</span>
            <span>文档 → 问题 → 作答 → 报告</span>
          </div>
          <span className="visual-sweep" aria-hidden="true" />
          <svg className="visual-wave" viewBox="0 0 480 148" preserveAspectRatio="none">
            {HERO_WAVE.map((height, index) => (
              <rect
                key={index}
                x={index * 10 + 2}
                y={74 - height / 2}
                width="5"
                height={height}
                rx="1.4"
                fill={index % 9 === 4 ? '#b63d28' : '#1b1916'}
                opacity={index % 9 === 4 ? 0.85 : 0.72}
                style={{
                  animationDelay: `${(index % 11) * -0.31}s`,
                  animationDuration: `${2.3 + (index % 5) * 0.28}s`,
                }}
              />
            ))}
          </svg>
          <div className="visual-disc">
            <span className="visual-ring" aria-hidden="true" />
            <span className="visual-disc-dot" aria-hidden="true" />
            <strong>OnCore</strong>
            <small>先讲给我听</small>
          </div>
          <div className="visual-foot">
            <span>文档 → 追问 → 评分</span>
            <span>{STATIC_MODE ? '数据只保存在当前浏览器' : '数据只保存在这台设备'}</span>
          </div>
        </div>
      </section>

      <div className="home-workbench">
        <Reveal as="section" className="editorial-panel home-start-panel" id="start" aria-labelledby="startPanelTitle">
          <div className="panel-bar">
            <span className="panel-no">01 /</span>
            <em id="startPanelTitle">上传材料</em>
            <span className="panel-meta">{STATIC_MODE ? '浏览器本地解析' : '本机解析'} / {document ? '已就绪' : '待上传'}</span>
          </div>

          {modelReady === false && (
            <div className="alert alert-warn">
              未检测到模型 API 密钥。请先前往{' '}
              <Link to="/settings" className="text-link">
                模型设置
              </Link>{' '}
              填写，再开始演练。
            </div>
          )}

          <div className="home-split">
            <div className="start-upload">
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
                  aria-label="上传汇报或技术文档"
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
                  <strong>{uploading ? '正在解析文档…' : '选择文件，或将文件拖放到此处'}</strong>
                  <span className="dropzone-desc">
                    <span>格式：PDF / PPTX / DOCX / Markdown / TXT</span>
                    <span>上限：20MB</span>
                  </span>
                  <span className="dropzone-local">
                    {STATIC_MODE ? '解析位置：浏览器本地（不上传服务器）' : '解析与存储：本机（不上传外部服务器）'}
                  </span>
                </div>
              ) : (
                <div className="doc-card">
                  <div className="doc-card-top">
                    <div className="doc-badge" aria-hidden="true">文档</div>
                    <div className="doc-info">
                      <strong className="doc-name" title={document.filename}>{document.filename}</strong>
                      <div className="doc-meta">
                        <span>{formatBytes(document.sizeBytes)}</span>
                        <span>{document.charCount.toLocaleString()} 字符</span>
                        <span>{document.sections.length} 个章节</span>
                        {document.pageCount ? <span>{document.pageCount} 页</span> : null}
                      </div>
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
                  <ol className="doc-sections">
                    {document.sections.slice(0, 6).map((section) => (
                      <li key={section.id}>
                        <b>{String(section.index + 1).padStart(2, '0')}</b>
                        <div>
                          <strong>{section.title || `段落 ${section.index + 1}`}</strong>
                          <span className="section-preview">
                            {section.text.slice(0, 46)}
                            {section.text.length > 46 ? '…' : ''}
                          </span>
                        </div>
                      </li>
                    ))}
                    {document.sections.length > 6 && (
                      <li className="doc-sections-more">还有 {document.sections.length - 6} 个章节未展示</li>
                    )}
                  </ol>
                </div>
              )}

              {uploadError && <div className="alert alert-error">{uploadError}</div>}
            </div>

            <div className="start-details">
              <label className="editorial-field">
                <span>补充说明（可选）</span>
                <textarea
                  className="editorial-textarea"
                  value={prompt}
                  rows={3}
                  maxLength={600}
                  placeholder="示例：技术方案答辩；评委：架构师；重点：选型依据、性能指标、风险。"
                  onChange={(event) => setPrompt(event.target.value)}
                />
                <small>用途：指定场景、听众或评委关注点，用于调整问题与追问方向。</small>
              </label>

              <label className="editorial-field">
                <span>本次演练标题（可选）</span>
                <input
                  type="text"
                  className="editorial-input"
                  value={title}
                  maxLength={60}
                  placeholder={document ? `${document.filename.replace(/\.[^.]+$/, '')} / 演练` : '可留空'}
                  onChange={(event) => setTitle(event.target.value)}
                />
              </label>

              {createError && <div className="alert alert-error">{createError}</div>}

              <button
                type="button"
                className="btn btn-primary btn-large btn-block"
                disabled={!document || creating || modelReady === false}
                onClick={() => void start()}
              >
                {creating ? '正在生成评委与问题…' : '开始演练 →'}
              </button>
              <p className="panel-note auto-note">
                {!document
                  ? '下一步：上传文档。'
                  : modelReady === false
                    ? '下一步：在“模型设置”中配置 API 密钥。'
                    : '就绪：将按文档与补充说明生成评委和评分标准。'}
              </p>
              {modelReady !== false && (
                <p className="panel-hint">
                  <span className={`status-dot ${modelReady ? '' : 'is-warn'}`} aria-hidden="true" />{' '}
                  {modelReady === null ? '正在读取模型配置…' : '模型配置状态：已就绪'}
                </p>
              )}
            </div>
          </div>
        </Reveal>

        <Reveal as="aside" className="editorial-panel home-history-panel" id="history" aria-labelledby="historyPanelTitle" delay={90}>
          <div className="panel-bar">
            <span className="panel-no">02 /</span>
            <em id="historyPanelTitle">最近演练</em>
            <span className="panel-meta">
              {sessionsLoading ? '读取中' : sessions.length > 0 ? `${sessions.length} 次记录` : '暂无记录'}
            </span>
          </div>

          {listError && <div className="alert alert-error">{listError}</div>}
          {sessionsLoading ? (
            <div className="skeleton-block">正在读取本地记录…</div>
          ) : sessions.length === 0 ? (
            <div className="empty-history">
              <span className="empty-index">00</span>
              <h3>暂无演练记录</h3>
              <p>完成“上传 → 作答 → 报告”流程后，将在此列出记录。</p>
              <span className="empty-tip">上传文档 → 逐题作答 → 生成报告</span>
            </div>
          ) : (
            <div className="history-list">
              {sessions.map((item, index) => (
                <div key={item.id} className="history-item" style={{ animationDelay: `${Math.min(index, 8) * 45}ms` }}>
                  <Link
                    to={item.status === 'finished' ? `/sessions/${item.id}/report` : `/sessions/${item.id}`}
                    className="history-link"
                  >
                    <div className="history-main">
                      <strong className="history-title" title={formatSessionTitle(item.title)}>
                        {formatSessionTitle(item.title)}
                      </strong>
                      <span className="history-doc" title={item.documentName}>
                        {item.documentName}
                      </span>
                      <span className="history-sub">
                        <span>场景：{item.scenarioName}</span>
                        <span>{item.turnCount} 轮作答</span>
                      </span>
                    </div>
                    <div className="history-meta">
                      <span className="history-meta-top">
                        <span className={`status-chip status-${item.status}`}>{STATUS_LABEL[item.status]}</span>
                        {typeof item.overallScore === 'number' && (
                          <span className="history-score">{Math.round(item.overallScore)}</span>
                        )}
                      </span>
                      <span className="session-time">{formatDateTime(item.updatedAt)}</span>
                    </div>
                    <span className="row-arrow" aria-hidden="true">→</span>
                  </Link>
                  <button
                    type="button"
                    className="session-delete-btn"
                    onClick={() => void removeSession(item)}
                    disabled={Boolean(deletingId)}
                    aria-label={`删除演练 ${formatSessionTitle(item.title)}`}
                    title="删除演练及本地录音"
                  >
                    {deletingId === item.id ? '删除中…' : '删除'}
                  </button>
                </div>
              ))}
            </div>
          )}
        </Reveal>
      </div>
    </div>
  );
}
