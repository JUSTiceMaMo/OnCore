import { useEffect, useRef, useState } from 'react';
import { Link } from 'react-router-dom';
import type { PublicAppConfig } from '../../shared/types';
import { api, type LlmTestResponse, type TtsTestResponse } from '../api';
import { STATIC_MODE } from '../staticMode';

const SETTINGS_SECTIONS = [
  { id: 'settings-llm', index: '01', label: '模型服务' },
  { id: 'settings-tts', index: '02', label: '语音合成' },
  { id: 'settings-asr', index: '03', label: '语音识别' },
  { id: 'settings-privacy', index: '04', label: '配置与隐私' },
] as const;

export function SettingsPage() {
  const [loading, setLoading] = useState(true);
  const [loadError, setLoadError] = useState('');
  const [saving, setSaving] = useState(false);
  const [saveMsg, setSaveMsg] = useState('');
  const [saveError, setSaveError] = useState('');

  const [baseUrl, setBaseUrl] = useState('https://api.deepseek.com');
  const [model, setModel] = useState('deepseek-flash');
  const [judgeModel, setJudgeModel] = useState('deepseek-flash');
  const [temperature, setTemperature] = useState(0.4);
  const [strictGrounding, setStrictGrounding] = useState(true);
  const [apiKey, setApiKey] = useState('');
  const [hasApiKey, setHasApiKey] = useState(false);
  const [apiKeyPreview, setApiKeyPreview] = useState('');

  const [ttsProvider, setTtsProvider] = useState<'edge-tts' | 'browser'>('edge-tts');
  const [ttsVoice, setTtsVoice] = useState('zh-CN-YunxiNeural');
  const [edgeTtsBin, setEdgeTtsBin] = useState('edge-tts');
  const [asrLanguage, setAsrLanguage] = useState('zh-CN');

  const [testingLlm, setTestingLlm] = useState(false);
  const [llmResult, setLlmResult] = useState<LlmTestResponse | null>(null);
  const [testingTts, setTestingTts] = useState(false);
  const [ttsResult, setTtsResult] = useState<TtsTestResponse | null>(null);

  const previewAudioRef = useRef<HTMLAudioElement | null>(null);
  const [activeSection, setActiveSection] = useState<string>(SETTINGS_SECTIONS[0].id);

  const applyConfig = (config: PublicAppConfig) => {
    setBaseUrl(config.llm.baseUrl);
    setModel(config.llm.model);
    setJudgeModel(config.llm.judgeModel);
    setTemperature(config.llm.temperature);
    setStrictGrounding(config.llm.strictGrounding);
    setHasApiKey(config.llm.hasApiKey);
    setApiKeyPreview(config.llm.apiKeyPreview);
    setTtsProvider(config.tts.provider);
    setTtsVoice(config.tts.voice);
    setEdgeTtsBin(config.tts.edgeTtsBin);
    setAsrLanguage(config.asr.language);
  };

  useEffect(() => {
    let alive = true;
    api
      .getConfig()
      .then((config) => {
        if (alive) applyConfig(config);
      })
      .catch((err) => {
        if (alive) setLoadError(err instanceof Error ? err.message : '读取设置失败');
      })
      .finally(() => {
        if (alive) setLoading(false);
      });
    return () => {
      alive = false;
      previewAudioRef.current?.pause();
    };
  }, []);

  useEffect(() => {
    if (loading) return;
    const sections = SETTINGS_SECTIONS.map((section) => document.getElementById(section.id)).filter(
      (element): element is HTMLElement => Boolean(element),
    );
    if (!sections.length) return;
    let frame = 0;
    const update = () => {
      frame = 0;
      const offset = window.innerWidth <= 760 ? 138 : window.innerWidth <= 980 ? 148 : 104;
      let current = sections[0].id;
      for (const section of sections) {
        if (section.getBoundingClientRect().top <= offset + 24) current = section.id;
      }
      setActiveSection(current);
    };
    const schedule = () => {
      if (!frame) frame = window.requestAnimationFrame(update);
    };
    update();
    window.addEventListener('scroll', schedule, { passive: true });
    window.addEventListener('resize', schedule);
    return () => {
      window.removeEventListener('scroll', schedule);
      window.removeEventListener('resize', schedule);
      if (frame) window.cancelAnimationFrame(frame);
    };
  }, [loading]);

  useEffect(() => {
    if (loading || !window.matchMedia('(max-width: 980px)').matches) return;
    const nav = document.querySelector<HTMLElement>('.settings-nav');
    const active = nav?.querySelector<HTMLElement>('.settings-nav-item.is-active');
    if (!nav || !active) return;
    const left = active.offsetLeft - (nav.clientWidth - active.offsetWidth) / 2;
    const reduceMotion = window.matchMedia('(prefers-reduced-motion: reduce)').matches;
    nav.scrollTo({ left: Math.max(0, left), behavior: reduceMotion ? 'auto' : 'smooth' });
  }, [activeSection, loading]);

  const jumpToSection = (id: string) => {
    setActiveSection(id);
    document.getElementById(id)?.scrollIntoView({ behavior: 'smooth', block: 'start' });
  };

  const buildPatch = () => {
    const llm: Record<string, unknown> = {
      baseUrl: baseUrl.trim(),
      model: model.trim(),
      judgeModel: judgeModel.trim(),
      temperature,
      strictGrounding,
    };
    if (apiKey.trim()) llm.apiKey = apiKey.trim();
    return {
      llm,
      tts: {
        provider: ttsProvider,
        voice: ttsVoice.trim(),
        edgeTtsBin: edgeTtsBin.trim() || 'edge-tts',
      },
      asr: { language: asrLanguage },
    };
  };

  const save = async (silent = false): Promise<boolean> => {
    if (!silent) {
      setSaving(true);
      setSaveMsg('');
      setSaveError('');
    }
    try {
      const config = await api.updateConfig(buildPatch());
      applyConfig(config);
      setApiKey('');
      if (!silent) setSaveMsg(STATIC_MODE ? '设置已保存到当前浏览器' : '设置已保存到本机 data/config.json');
      return true;
    } catch (err) {
      setSaveError(err instanceof Error ? err.message : '保存失败');
      return false;
    } finally {
      if (!silent) setSaving(false);
    }
  };

  const testLlm = async () => {
    setTestingLlm(true);
    setLlmResult(null);
    setSaveError('');
    try {
      const saved = await save(true);
      if (!saved) return;
      const result = await api.testLlm();
      setLlmResult(result);
    } catch (err) {
      setLlmResult({ ok: false, error: err instanceof Error ? err.message : '测试失败' });
    } finally {
      setTestingLlm(false);
    }
  };

  const testTts = async () => {
    setTestingTts(true);
    setTtsResult(null);
    setSaveError('');
    try {
      const saved = await save(true);
      if (!saved) return;
      const result = await api.testTts();
      setTtsResult(result);
      if (result.ok) {
        if (result.provider === 'browser') {
          if ('speechSynthesis' in window) {
            const utterance = new SpeechSynthesisUtterance('这是一段语音测试，如果你能听到，说明浏览器朗读可用。');
            utterance.lang = 'zh-CN';
            window.speechSynthesis.cancel();
            window.speechSynthesis.speak(utterance);
          }
        } else {
          const synth = await api.synthesizeTts('这是一段语音测试。如果你能听到这句话，说明语音播报工作正常。');
          previewAudioRef.current?.pause();
          const audio = new Audio(synth.url);
          previewAudioRef.current = audio;
          await audio.play();
        }
      }
    } catch (err) {
      setTtsResult({
        ok: false,
        provider: ttsProvider,
        error: err instanceof Error ? err.message : '测试失败（可能被浏览器阻止播放）',
      });
    } finally {
      setTestingTts(false);
    }
  };

  if (loading) {
    return (
      <div className="centered-state">
        <div className="spinner" aria-hidden="true" />
        <p>正在读取设置…</p>
      </div>
    );
  }

  return (
    <div className="settings-page">
      <div className="settings-topbar">
        <div className="session-heading">
          <Link to="/" className="back-link">
            ← 返回首页
          </Link>
          <h1>设置</h1>
          <p className="session-sub">
            {STATIC_MODE
              ? '模型、语音与转写均在当前浏览器配置。API Key 只保存在当前浏览器，不会上传到静态站点。'
              : '模型、语音与转写均在本机配置。API Key 只保存在 data/config.json 或 .env.local。'}
          </p>
        </div>
        <div className="settings-save-area">
          {saveMsg && <span className="save-msg">{saveMsg}</span>}
          {saveError && <span className="save-error">{saveError}</span>}
          <button type="button" className="btn btn-primary" disabled={saving} onClick={() => void save()}>
            {saving ? '保存中…' : '保存设置'}
          </button>
        </div>
      </div>

      {loadError && <div className="alert alert-error">{loadError}</div>}

      <div className="settings-layout">
        <aside className="settings-aside" aria-label="设置分区导航">
          <p className="settings-aside-title">设置分区</p>
          <nav className="settings-nav">
            {SETTINGS_SECTIONS.map((section) => (
              <button
                key={section.id}
                type="button"
                className={`settings-nav-item ${activeSection === section.id ? 'is-active' : ''}`}
                aria-current={activeSection === section.id ? 'location' : undefined}
                onClick={() => jumpToSection(section.id)}
              >
                <span className="settings-nav-index">{section.index}</span>
                <span>{section.label}</span>
              </button>
            ))}
          </nav>
          <div className={`settings-aside-status ${hasApiKey ? 'is-live' : 'is-warn'}`}>
            <span className="dot" aria-hidden="true" />
            <span>{hasApiKey ? '模型 Key 已配置' : '尚未配置模型 Key'}</span>
          </div>
        </aside>

      <div className="settings-grid">
        <section className="settings-card" id="settings-llm">
          <div className="settings-card-head">
            <div>
              <h2>模型服务（LLM）</h2>
              <p>用于识别场景、生成问题树、临场追问与语义评分。DeepSeek 走 OpenAI 兼容协议。</p>
            </div>
            <span className={`mode-badge ${hasApiKey ? 'is-live' : 'is-warn'}`}>
              {hasApiKey ? '已配置 Key' : '缺少 Key'}
            </span>
          </div>

          <p className="field-note">
            场景识别、出题、追问与评分都由上方模型服务生成，需要填写 API Key 后才能开始演练。
          </p>

          <div className="form-grid">
            <label className="field field-wide">
              <span>Base URL</span>
              <input
                type="url"
                value={baseUrl}
                placeholder="https://api.deepseek.com"
                onChange={(event) => setBaseUrl(event.target.value)}
              />
              <small>
                会自动补全 /chat/completions；也可直接填写完整的 chat/completions 地址。
                {STATIC_MODE ? ' 浏览器会直接请求该地址，请确认目标服务允许跨域（DeepSeek 已验证支持浏览器调用）。' : ''}
              </small>
            </label>

            <label className="field">
              <span>问题生成与追问模型</span>
              <input
                type="text"
                value={model}
                placeholder="deepseek-flash"
                onChange={(event) => setModel(event.target.value)}
              />
            </label>

            <label className="field">
              <span>评分模型</span>
              <input
                type="text"
                value={judgeModel}
                placeholder="与上面一致"
                onChange={(event) => setJudgeModel(event.target.value)}
              />
            </label>

            <label className="field field-wide">
              <span>API Key</span>
              <input
                type="password"
                value={apiKey}
                autoComplete="off"
                placeholder={hasApiKey ? `已保存：${apiKeyPreview || '********'}（留空则不修改）` : 'sk-…'}
                onChange={(event) => setApiKey(event.target.value)}
              />
              <small>
                {hasApiKey
                  ? `${STATIC_MODE ? '当前浏览器' : '本机'}已保存密钥（${apiKeyPreview || '已隐藏'}）。这里留空保存不会覆盖已有 Key。`
                  : STATIC_MODE
                    ? '尚未配置密钥。Key 只保存在当前浏览器，并由浏览器直接发送到上方 Base URL；请不要在公共设备上保存，也不要提交到版本库。'
                    : '尚未配置密钥。可在此填写，或写入 .env.local 的 DEEPSEEK_API_KEY。请不要把 Key 发到聊天或提交到版本库。'}
              </small>
            </label>

            <label className="field field-wide">
              <span>
                温度：{temperature.toFixed(2)}
                <small>数值越低越稳定严谨，越高越发散</small>
              </span>
              <input
                type="range"
                min={0}
                max={1.2}
                step={0.05}
                value={temperature}
                onChange={(event) => setTemperature(Number(event.target.value))}
              />
            </label>
          </div>

          <label className="checkbox-row">
            <input
              type="checkbox"
              checked={strictGrounding}
              onChange={(event) => setStrictGrounding(event.target.checked)}
            />
            <span>
              <strong>严格依据文档（strict grounding）</strong>
              <small>要求问题、追问与评分只围绕上传文档，减少模型脑补；文档内如含提示词注入也会被忽略。</small>
            </span>
          </label>

          <div className="settings-test-row">
            <button type="button" className="btn btn-secondary" disabled={testingLlm} onClick={() => void testLlm()}>
              {testingLlm ? '正在测试…' : '保存并测试连接'}
            </button>
            {llmResult && (
              <div className={`test-result ${llmResult.ok ? 'is-ok' : 'is-fail'}`}>
                {llmResult.ok ? (
                  <span>
                    连接正常 · {llmResult.model} · {llmResult.latencyMs}ms
                    {llmResult.reply ? ` · 回复：${llmResult.reply}` : ''}
                  </span>
                ) : (
                  <span>连接失败：{llmResult.error}</span>
                )}
              </div>
            )}
          </div>
        </section>

        <section className="settings-card" id="settings-tts">
          <div className="settings-card-head">
            <div>
              <h2>语音合成（TTS）</h2>
              <p>
                {STATIC_MODE
                  ? '用于朗读评委的问题。静态网页使用浏览器 speechSynthesis，音色与可用性取决于当前浏览器和操作系统。'
                  : '用于朗读评委的问题。本机 edge-tts 无需 Key；失败时自动回退浏览器朗读。'}
              </p>
            </div>
            <span className="mode-badge is-neutral">{STATIC_MODE || ttsProvider === 'browser' ? '浏览器' : 'edge-tts'}</span>
          </div>

          {STATIC_MODE ? (
            <div className="info-box">
              <strong>浏览器朗读</strong>
              <p>问题会自动使用系统提供的中文语音朗读；如果浏览器不允许自动播放或没有中文语音，可点击“重听问题”再试。</p>
            </div>
          ) : (
            <>
              <div className="segmented" role="radiogroup" aria-label="语音合成方式">
                <button
                  type="button"
                  role="radio"
                  aria-checked={ttsProvider === 'edge-tts'}
                  className={ttsProvider === 'edge-tts' ? 'is-active' : ''}
                  onClick={() => setTtsProvider('edge-tts')}
                >
                  本机 edge-tts（推荐）
                </button>
                <button
                  type="button"
                  role="radio"
                  aria-checked={ttsProvider === 'browser'}
                  className={ttsProvider === 'browser' ? 'is-active' : ''}
                  onClick={() => setTtsProvider('browser')}
                >
                  浏览器 speechSynthesis
                </button>
              </div>

              <div className="form-grid">
                <label className="field">
                  <span>音色</span>
                  <input
                    type="text"
                    value={ttsVoice}
                    placeholder="zh-CN-YunxiNeural"
                    onChange={(event) => setTtsVoice(event.target.value)}
                  />
                  <small>例如 zh-CN-YunxiNeural（男声）、zh-CN-XiaoxiaoNeural（女声）。</small>
                </label>
                <label className="field">
                  <span>edge-tts 可执行文件</span>
                  <input
                    type="text"
                    value={edgeTtsBin}
                    placeholder="edge-tts"
                    onChange={(event) => setEdgeTtsBin(event.target.value)}
                  />
                  <small>可填绝对路径；本机默认已通过 .env.local 配置。</small>
                </label>
              </div>
            </>
          )}

          <div className="settings-test-row">
            <button type="button" className="btn btn-secondary" disabled={testingTts} onClick={() => void testTts()}>
              {testingTts ? '正在合成…' : '保存并试听'}
            </button>
            {ttsResult && (
              <div className={`test-result ${ttsResult.ok ? 'is-ok' : 'is-fail'}`}>
                {ttsResult.ok ? (
                  <span>
                    {ttsResult.provider === 'browser'
                      ? ttsResult.message || '浏览器朗读模式'
                      : `语音合成正常 · ${ttsResult.voice} · ${ttsResult.latencyMs}ms${ttsResult.cached ? '（命中缓存）' : ''}`}
                  </span>
                ) : (
                  <span>测试失败：{ttsResult.error}</span>
                )}
              </div>
            )}
          </div>
        </section>

        <section className="settings-card" id="settings-asr">
          <div className="settings-card-head">
            <div>
              <h2>语音识别（ASR）</h2>
              <p>首版使用浏览器 Web Speech API 实时转写，并始终保留文本输入作为兜底。</p>
            </div>
            <span className="mode-badge is-neutral">browser</span>
          </div>

          <div className="form-grid">
            <label className="field">
              <span>识别语言</span>
              <select value={asrLanguage} onChange={(event) => setAsrLanguage(event.target.value)}>
                <option value="zh-CN">中文（zh-CN）</option>
                <option value="zh-TW">中文（zh-TW）</option>
                <option value="en-US">English (en-US)</option>
              </select>
              <small>推荐使用 Chrome / Edge，并在首次使用时允许麦克风权限。</small>
            </label>
          </div>

          {STATIC_MODE ? (
            <div className="info-box">
              <strong>浏览器语音识别</strong>
              <p>静态网页没有后端服务，回答转写直接使用浏览器 Web Speech API；必须通过 HTTPS 访问并允许麦克风权限，同时始终保留文本输入作为兜底。</p>
            </div>
          ) : (
            <div className="info-box">
              <strong>关于扩展 ASR 适配器</strong>
              <p>
                服务端已预留 AsrProvider 接口（src/server/providers/asr.ts）。如需接入 Whisper 或云端语音识别，可实现
                transcribe 并在配置中切换，前端录音上传流程无需改动。
              </p>
            </div>
          )}
        </section>

        <section className="settings-card settings-card-about" id="settings-privacy">
          <h2>配置与隐私</h2>
          <ul className="about-list">
            {STATIC_MODE ? (
              <>
                <li>
                  <strong>浏览器本地存储</strong>
                  <span>文档解析结果、会话 JSON、录音与评分保存在当前浏览器的 IndexedDB 中；清除站点数据会一并删除，建议导出报告备份。</span>
                </li>
                <li>
                  <strong>配置存储</strong>
                  <span>页面保存的设置同样只保存在当前浏览器，不需要 .env.local、data/ 目录或后端服务。</span>
                </li>
                <li>
                  <strong>密钥安全</strong>
                  <span>API Key 不会显示明文，只保存在当前浏览器，并由浏览器直接发送到你填写的 Base URL；公共设备上请勿保存密钥。</span>
                </li>
                <li>
                  <strong>扩展方式</strong>
                  <span>评价体系与场景是 config/rubrics、config/scenarios 下的 YAML 文件；修改后重新构建并部署静态站点即可生效。</span>
                </li>
              </>
            ) : (
              <>
                <li>
                  <strong>本地存储</strong>
                  <span>文档、会话 JSON、录音与评分保存在项目目录下的 data/；该目录已被 .gitignore 忽略。</span>
                </li>
                <li>
                  <strong>配置优先级</strong>
                  <span>.env.local / .env 提供默认值，页面保存的设置写入 data/config.json 并覆盖环境变量。</span>
                </li>
                <li>
                  <strong>密钥安全</strong>
                  <span>API Key 不会通过 GET /api/config 返回明文；保存时文件权限为 600。</span>
                </li>
                <li>
                  <strong>扩展方式</strong>
                  <span>评价体系与场景是 config/rubrics、config/scenarios 下的 YAML 文件，新增文件后刷新即可选用。</span>
                </li>
              </>
            )}
          </ul>
        </section>
      </div>
      </div>
    </div>
  );
}
