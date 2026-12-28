import { useEffect, useRef, useState, type ChangeEvent } from 'react';
import { Link } from 'react-router-dom';
import {
  DEFAULT_OPENAI_TTS_VOICE,
  DEFAULT_TTS_BASE_URL,
  DEFAULT_TTS_CLONE_PATH,
  DEFAULT_TTS_MODEL,
  MAX_TTS_VOICE_SAMPLE_BYTES,
  MAX_TTS_VOICE_PROFILES,
} from '../../shared/tts';
import type { PublicAppConfig, TtsProviderKind, TtsVoiceProfile } from '../../shared/types';
import { api, type LlmTestResponse, type TtsTestResponse } from '../api';
import { convertBlobToWav } from '../audioWav';
import { STATIC_MODE } from '../staticMode';
import { formatBytes } from '../utils';

const MAX_VOICE_RECORD_SEC = 30;
const MIN_VOICE_RECORD_SEC = 2;

interface TtsSaveOverrides {
  voice?: string;
  voiceProfiles?: TtsVoiceProfile[];
}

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

  const [ttsProvider, setTtsProvider] = useState<TtsProviderKind>(STATIC_MODE ? 'browser' : 'edge-tts');
  const [ttsVoice, setTtsVoice] = useState(STATIC_MODE ? 'browser-default' : 'zh-CN-YunxiNeural');
  const [edgeTtsBin, setEdgeTtsBin] = useState('edge-tts');
  const [ttsBaseUrl, setTtsBaseUrl] = useState(DEFAULT_TTS_BASE_URL);
  const [ttsModel, setTtsModel] = useState(DEFAULT_TTS_MODEL);
  const [ttsClonePath, setTtsClonePath] = useState(DEFAULT_TTS_CLONE_PATH);
  const [ttsApiKey, setTtsApiKey] = useState('');
  const [ttsHasApiKey, setTtsHasApiKey] = useState(false);
  const [ttsApiKeyPreview, setTtsApiKeyPreview] = useState('');
  const [voiceProfiles, setVoiceProfiles] = useState<TtsVoiceProfile[]>([]);

  const [voiceSample, setVoiceSample] = useState<{ blob: Blob; filename: string } | null>(null);
  const [voicePreviewUrl, setVoicePreviewUrl] = useState('');
  const [voiceTranscript, setVoiceTranscript] = useState('');
  const [voiceName, setVoiceName] = useState('');
  const [recordingVoice, setRecordingVoice] = useState(false);
  const [recordSec, setRecordSec] = useState(0);
  const [cloningVoice, setCloningVoice] = useState(false);
  const [cloneResult, setCloneResult] = useState<{ ok: boolean; message: string } | null>(null);
  const [asrLanguage, setAsrLanguage] = useState('zh-CN');

  const [testingLlm, setTestingLlm] = useState(false);
  const [llmResult, setLlmResult] = useState<LlmTestResponse | null>(null);
  const [testingTts, setTestingTts] = useState(false);
  const [ttsResult, setTtsResult] = useState<TtsTestResponse | null>(null);

  const previewAudioRef = useRef<HTMLAudioElement | null>(null);
  const voiceFileInputRef = useRef<HTMLInputElement | null>(null);
  const voiceMediaRecorderRef = useRef<MediaRecorder | null>(null);
  const voiceStreamRef = useRef<MediaStream | null>(null);
  const voiceChunksRef = useRef<Blob[]>([]);
  const voiceTimerRef = useRef<number | null>(null);
  const voicePreviewUrlRef = useRef('');
  const voiceStartedAtRef = useRef(0);
  const voiceMountedRef = useRef(true);
  const [activeSection, setActiveSection] = useState<string>(SETTINGS_SECTIONS[0].id);

  const applyConfig = (config: PublicAppConfig) => {
    setBaseUrl(config.llm.baseUrl);
    setModel(config.llm.model);
    setJudgeModel(config.llm.judgeModel);
    setTemperature(config.llm.temperature);
    setStrictGrounding(config.llm.strictGrounding);
    setHasApiKey(config.llm.hasApiKey);
    setApiKeyPreview(config.llm.apiKeyPreview);
    setTtsProvider(STATIC_MODE && config.tts.provider === 'edge-tts' ? 'browser' : config.tts.provider);
    setTtsVoice(config.tts.voice);
    setEdgeTtsBin(config.tts.edgeTtsBin);
    setTtsBaseUrl(config.tts.baseUrl || DEFAULT_TTS_BASE_URL);
    setTtsModel(config.tts.model || DEFAULT_TTS_MODEL);
    setTtsClonePath(config.tts.clonePath || DEFAULT_TTS_CLONE_PATH);
    setTtsHasApiKey(config.tts.hasApiKey);
    setTtsApiKeyPreview(config.tts.apiKeyPreview);
    setVoiceProfiles(config.tts.voiceProfiles ?? []);
    setAsrLanguage(config.asr.language);
  };

  useEffect(() => {
    voiceMountedRef.current = true;
    return () => {
      voiceMountedRef.current = false;
      const recorder = voiceMediaRecorderRef.current;
      if (recorder && recorder.state !== 'inactive') {
        try {
          recorder.stop();
        } catch {
          // ignore stop failure during unmount
        }
      }
      voiceMediaRecorderRef.current = null;
      if (voiceTimerRef.current !== null) {
        window.clearInterval(voiceTimerRef.current);
        voiceTimerRef.current = null;
      }
      if (voiceStreamRef.current) {
        voiceStreamRef.current.getTracks().forEach((track) => track.stop());
        voiceStreamRef.current = null;
      }
      if (voicePreviewUrlRef.current) {
        URL.revokeObjectURL(voicePreviewUrlRef.current);
        voicePreviewUrlRef.current = '';
      }
    };
  }, []);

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

  const buildPatch = (overrides: TtsSaveOverrides = {}) => {
    const llm: Record<string, unknown> = {
      baseUrl: baseUrl.trim(),
      model: model.trim(),
      judgeModel: judgeModel.trim(),
      temperature,
      strictGrounding,
    };
    if (apiKey.trim()) llm.apiKey = apiKey.trim();
    const provider: TtsProviderKind = STATIC_MODE && ttsProvider === 'edge-tts' ? 'browser' : ttsProvider;
    let voice = (overrides.voice ?? ttsVoice).trim();
    if (!voice) {
      voice =
        provider === 'openai-compatible'
          ? DEFAULT_OPENAI_TTS_VOICE
          : provider === 'edge-tts'
            ? 'zh-CN-YunxiNeural'
            : 'browser-default';
    }
    const tts: Record<string, unknown> = {
      provider,
      voice,
      edgeTtsBin: edgeTtsBin.trim() || 'edge-tts',
      baseUrl: ttsBaseUrl.trim(),
      model: ttsModel.trim(),
      clonePath: ttsClonePath.trim() || DEFAULT_TTS_CLONE_PATH,
      voiceProfiles: overrides.voiceProfiles ?? voiceProfiles,
    };
    if (ttsApiKey.trim()) tts.apiKey = ttsApiKey.trim();
    return {
      llm,
      tts,
      asr: { language: asrLanguage },
    };
  };

  const save = async (silent = false, overrides: TtsSaveOverrides = {}): Promise<boolean> => {
    if (!silent) {
      setSaving(true);
      setSaveMsg('');
      setSaveError('');
    }
    try {
      const config = await api.updateConfig(buildPatch(overrides));
      applyConfig(config);
      setApiKey('');
      setTtsApiKey('');
      if (!silent) setSaveMsg(STATIC_MODE ? '设置已保存到当前浏览器' : '设置已保存到本机 data/config.json');
      return true;
    } catch (err) {
      setSaveError(err instanceof Error ? err.message : '保存失败');
      return false;
    } finally {
      if (!silent) setSaving(false);
    }
  };

  const selectTtsProvider = (next: TtsProviderKind) => {
    if (next === ttsProvider) return;
    setTtsProvider(next);
    setTtsResult(null);
    setCloneResult(null);
    if (next === 'openai-compatible') {
      if (!ttsBaseUrl.trim()) setTtsBaseUrl(DEFAULT_TTS_BASE_URL);
      if (!ttsModel.trim()) setTtsModel(DEFAULT_TTS_MODEL);
      if (!ttsVoice.trim() || ttsVoice === 'browser-default' || ttsVoice.endsWith('Neural')) {
        setTtsVoice(DEFAULT_OPENAI_TTS_VOICE);
      }
    } else if (next === 'edge-tts') {
      if (
        !ttsVoice.trim() ||
        ttsVoice === 'browser-default' ||
        ttsVoice.startsWith('speech:') ||
        !ttsVoice.endsWith('Neural')
      ) {
        setTtsVoice('zh-CN-YunxiNeural');
      }
    } else {
      setTtsVoice('browser-default');
    }
  };

  const applyVoiceSample = (blob: Blob, filename: string) => {
    if (voicePreviewUrlRef.current) URL.revokeObjectURL(voicePreviewUrlRef.current);
    const url = URL.createObjectURL(blob);
    voicePreviewUrlRef.current = url;
    setVoicePreviewUrl(url);
    setVoiceSample({ blob, filename });
  };

  const voiceSampleError = (blob: Blob): string => {
    if (blob.size <= 0) return '参考音频为空，请重新选择或录制。';
    if (blob.size > MAX_TTS_VOICE_SAMPLE_BYTES) return '参考音频不能超过 10MB，请压缩或截短后重试。';
    return '';
  };

  const stopVoiceRecording = () => {
    const recorder = voiceMediaRecorderRef.current;
    if (recorder && recorder.state !== 'inactive') {
      try {
        recorder.stop();
      } catch {
        // ignore stop failure
      }
    }
  };

  const startVoiceRecording = async () => {
    if (recordingVoice || cloningVoice) return;
    setCloneResult(null);
    if (typeof window !== 'undefined' && window.isSecureContext === false) {
      setCloneResult({ ok: false, message: '实时录音需要通过 HTTPS 或 localhost 访问页面。' });
      return;
    }
    if (
      typeof navigator === 'undefined' ||
      !navigator.mediaDevices?.getUserMedia ||
      typeof MediaRecorder === 'undefined'
    ) {
      setCloneResult({ ok: false, message: '当前浏览器不支持麦克风录音，请改用“上传录音”。' });
      return;
    }
    previewAudioRef.current?.pause();
    try {
      const stream = await navigator.mediaDevices.getUserMedia({
        audio: { echoCancellation: true, noiseSuppression: true, autoGainControl: true },
      });
      if (!voiceMountedRef.current) {
        stream.getTracks().forEach((track) => track.stop());
        return;
      }
      voiceStreamRef.current = stream;
      const mimeCandidates = ['audio/webm;codecs=opus', 'audio/webm', 'audio/mp4', 'audio/ogg;codecs=opus'];
      const mimeType =
        typeof MediaRecorder.isTypeSupported === 'function'
          ? mimeCandidates.find((candidate) => MediaRecorder.isTypeSupported(candidate))
          : undefined;
      let recorder: MediaRecorder;
      try {
        recorder = mimeType ? new MediaRecorder(stream, { mimeType }) : new MediaRecorder(stream);
      } catch {
        recorder = new MediaRecorder(stream);
      }
      voiceChunksRef.current = [];
      recorder.ondataavailable = (event) => {
        if (event.data && event.data.size > 0) voiceChunksRef.current.push(event.data);
      };
      recorder.onstop = () => {
        const duration = (Date.now() - voiceStartedAtRef.current) / 1000;
        const chunks = voiceChunksRef.current;
        voiceChunksRef.current = [];
        const recorded = new Blob(chunks, { type: recorder.mimeType || 'audio/webm' });
        if (voiceTimerRef.current !== null) {
          window.clearInterval(voiceTimerRef.current);
          voiceTimerRef.current = null;
        }
        const activeStream = voiceStreamRef.current;
        voiceStreamRef.current = null;
        if (activeStream) activeStream.getTracks().forEach((track) => track.stop());
        voiceMediaRecorderRef.current = null;
        if (!voiceMountedRef.current) return;
        setRecordingVoice(false);
        setRecordSec(0);
        if (recorded.size === 0 || duration < MIN_VOICE_RECORD_SEC) {
          setCloneResult({ ok: false, message: '录音太短：请至少录制 2 秒清晰的单人说话音频（建议 5–30 秒）。' });
          return;
        }
        const clippedDuration = Math.min(duration, MAX_VOICE_RECORD_SEC);
        void (async () => {
          const converted = await convertBlobToWav(recorded, 24000);
          if (!voiceMountedRef.current) return;
          const invalid = voiceSampleError(converted.blob);
          if (invalid) {
            setCloneResult({ ok: false, message: invalid });
            return;
          }
          const mime = recorder.mimeType || 'audio/webm';
          const ext = mime.includes('mp4') ? 'm4a' : mime.includes('ogg') ? 'ogg' : 'webm';
          const filename = converted.converted ? 'voice-sample.wav' : `voice-sample.${ext}`;
          applyVoiceSample(converted.blob, filename);
          setCloneResult({
            ok: true,
            message: `已录制 ${clippedDuration.toFixed(1)} 秒参考音频${converted.converted ? '（已转为 WAV）' : ''}，可试听后创建音色。`,
          });
        })();
      };
      voiceMediaRecorderRef.current = recorder;
      voiceStartedAtRef.current = Date.now();
      setRecordSec(0);
      recorder.start();
      setRecordingVoice(true);
      voiceTimerRef.current = window.setInterval(() => {
        const elapsed = (Date.now() - voiceStartedAtRef.current) / 1000;
        if (!voiceMountedRef.current) return;
        setRecordSec(Math.min(elapsed, MAX_VOICE_RECORD_SEC));
        if (elapsed >= MAX_VOICE_RECORD_SEC) {
          const current = voiceMediaRecorderRef.current;
          if (current && current.state !== 'inactive') {
            try {
              current.stop();
            } catch {
              // ignore stop failure
            }
          }
        }
      }, 100);
    } catch (error) {
      if (voiceTimerRef.current !== null) {
        window.clearInterval(voiceTimerRef.current);
        voiceTimerRef.current = null;
      }
      const activeStream = voiceStreamRef.current;
      voiceStreamRef.current = null;
      if (activeStream) activeStream.getTracks().forEach((track) => track.stop());
      voiceMediaRecorderRef.current = null;
      if (voiceMountedRef.current) {
        setRecordingVoice(false);
        setRecordSec(0);
      }
      if (!voiceMountedRef.current) return;
      const name = error instanceof DOMException ? error.name : '';
      setCloneResult({
        ok: false,
        message:
          name === 'NotAllowedError'
            ? '麦克风权限被拒绝，请在浏览器地址栏允许麦克风后重试。'
            : `无法打开麦克风：${error instanceof Error ? error.message : '未知错误'}`,
      });
    }
  };

  const handleVoiceFileSelected = (event: ChangeEvent<HTMLInputElement>) => {
    const file = event.target.files?.[0];
    event.target.value = '';
    if (!file) return;
    setCloneResult(null);
    if (file.type && !file.type.startsWith('audio/') && !/\.(wav|mp3|m4a|webm|ogg|flac)$/i.test(file.name)) {
      setCloneResult({ ok: false, message: '请选择音频文件（wav / mp3 / m4a / webm / ogg）。' });
      return;
    }
    const invalid = voiceSampleError(file);
    if (invalid) {
      setCloneResult({ ok: false, message: invalid });
      return;
    }
    applyVoiceSample(file, file.name);
  };

  const cloneVoice = async () => {
    if (cloningVoice) return;
    if (!voiceSample) {
      setCloneResult({ ok: false, message: '请先上传或录制一段参考音频。' });
      return;
    }
    const name = voiceName.trim();
    const text = voiceTranscript.trim();
    if (!name) {
      setCloneResult({ ok: false, message: '请填写音色名称，方便之后在列表中辨认。' });
      return;
    }
    if (!text) {
      setCloneResult({ ok: false, message: '请逐字填写参考音频对应的文字内容（声音复刻通常必需）。' });
      return;
    }
    if (ttsProvider !== 'openai-compatible') {
      setCloneResult({ ok: false, message: '请先把语音合成方式切换为“OpenAI 兼容”，再创建自定义音色。' });
      return;
    }
    setCloningVoice(true);
    setCloneResult(null);
    try {
      const saved = await save(true);
      if (!saved) {
        setCloneResult({ ok: false, message: '保存 TTS 配置失败，请检查上方填写内容。' });
        return;
      }
      const res = await api.cloneTtsVoice({ file: voiceSample.blob, filename: voiceSample.filename, name, text });
      const profile: TtsVoiceProfile = {
        id: `voice_${Date.now().toString(36)}`,
        name: res.name || name,
        uri: res.uri,
        provider: 'openai-compatible',
        createdAt: new Date().toISOString(),
      };
      const nextProfiles = [
        profile,
        ...voiceProfiles.filter((item) => item.uri !== profile.uri),
      ].slice(0, MAX_TTS_VOICE_PROFILES);
      setVoiceProfiles(nextProfiles);
      setTtsVoice(res.uri);
      const persisted = await save(true, { voice: res.uri, voiceProfiles: nextProfiles });
      setCloneResult({
        ok: true,
        message: persisted
          ? `音色“${profile.name}”已创建并设为当前音色，点击“保存并试听”即可试听。`
          : `音色“${profile.name}”已创建并设为当前音色，但配置尚未保存，请手动点击“保存设置”。`,
      });
    } catch (error) {
      setCloneResult({ ok: false, message: error instanceof Error ? error.message : '创建自定义音色失败' });
    } finally {
      if (voiceMountedRef.current) setCloningVoice(false);
    }
  };

  const removeVoiceProfile = (profile: TtsVoiceProfile) => {
    const next = voiceProfiles.filter((item) => item.id !== profile.id);
    setVoiceProfiles(next);
    if (ttsVoice === profile.uri) {
      const fallback = next[0]?.uri || DEFAULT_OPENAI_TTS_VOICE;
      setTtsVoice(fallback);
    }
    setCloneResult({
      ok: true,
      message: `已从本地列表移除“${profile.name}”，点击“保存设置”生效；不会删除服务商端的音色。`,
    });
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
    <div className="settings-view">
      <div className="view-head">
        <div>
          <p className="view-kicker">设置 / 模型与语音配置</p>
          <h1>设置</h1>
          <p className="settings-lede">
            {STATIC_MODE
              ? '模型、语音与转写均在当前浏览器配置。API 密钥只保存在当前浏览器，不会上传到静态站点。'
              : '模型、语音与转写均在本机配置。API 密钥只保存在 data/config.json 或 .env.local。'}
          </p>
        </div>
        <div className="view-head-actions settings-save-area">
          {saveMsg && <span className="settings-result">{saveMsg}</span>}
          {saveError && <span className="settings-result is-warn">{saveError}</span>}
          <button type="button" className="btn btn-primary" disabled={saving} onClick={() => void save()}>
            {saving ? '保存中…' : '保存设置'}
          </button>
        </div>
      </div>

      {loadError && <div className="alert alert-error settings-load-error">{loadError}</div>}

      <div className="settings-layout">
        <aside className="settings-aside" aria-label="设置分区导航">
          <p className="aside-label">设置分区</p>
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
          <div className={`aside-note settings-aside-status ${hasApiKey ? 'is-live' : 'is-warn'}`}>
            <span className={`status-dot ${hasApiKey ? '' : 'is-warn'}`} aria-hidden="true" />
            <span>{hasApiKey ? '模型密钥已配置' : '尚未配置模型密钥'}</span>
          </div>
        </aside>

        <div className="settings-content settings-stack">
          <section className="editorial-panel settings-card" id="settings-llm">
            <div className="panel-bar">
              <span className="panel-no">01 /</span>
              <em>模型服务（LLM）</em>
              <span className={`panel-meta ${hasApiKey ? '' : 'is-warn'}`}>
                {hasApiKey ? '已配置密钥' : '缺少密钥'}
              </span>
            </div>
            <div className="settings-body">
              <p className="settings-intro">
                用于识别场景、生成问题树、临场追问与语义评分。DeepSeek 走 OpenAI 兼容协议。
              </p>
              <p className="panel-note settings-note">
                场景识别、出题、追问与评分都由上方模型服务生成，需要填写 API 密钥后才能开始演练。
              </p>

              <div className="settings-grid settings-grid--flush">
                <label className="editorial-field field-wide">
                  <span>接口地址</span>
                  <input
                    type="url"
                    className="editorial-input"
                    value={baseUrl}
                    placeholder="https://api.deepseek.com"
                    onChange={(event) => setBaseUrl(event.target.value)}
                  />
                  <small>
                    会自动补全 /chat/completions；也可直接填写完整的 chat/completions 地址。
                    {STATIC_MODE
                      ? ' 浏览器会直接请求该地址，请确认目标服务允许跨域（DeepSeek 已验证支持浏览器调用）。'
                      : ''}
                  </small>
                </label>

                <label className="editorial-field">
                  <span>问题生成与追问模型</span>
                  <input
                    type="text"
                    className="editorial-input"
                    value={model}
                    placeholder="deepseek-flash"
                    onChange={(event) => setModel(event.target.value)}
                  />
                </label>

                <label className="editorial-field">
                  <span>评分模型</span>
                  <input
                    type="text"
                    className="editorial-input"
                    value={judgeModel}
                    placeholder="与上面一致"
                    onChange={(event) => setJudgeModel(event.target.value)}
                  />
                </label>

                <label className="editorial-field field-wide">
                  <span>API 密钥</span>
                  <input
                    type="password"
                    className="editorial-input"
                    value={apiKey}
                    autoComplete="off"
                    placeholder={hasApiKey ? `已保存：${apiKeyPreview || '********'}（留空则不修改）` : 'sk-…'}
                    onChange={(event) => setApiKey(event.target.value)}
                  />
                  <small>
                    {hasApiKey
                      ? `${STATIC_MODE ? '当前浏览器' : '本机'}已保存密钥（${apiKeyPreview || '已隐藏'}）。这里留空保存不会覆盖已有密钥。`
                      : STATIC_MODE
                        ? '尚未配置密钥。密钥只保存在当前浏览器，并由浏览器直接发送到上方接口地址；请不要在公共设备上保存，也不要提交到版本库。'
                        : '尚未配置密钥。可在此填写，或写入 .env.local 的 DEEPSEEK_API_KEY。请不要把密钥发到聊天或提交到版本库。'}
                  </small>
                </label>

                <label className="editorial-field field-wide">
                  <span>温度：{temperature.toFixed(2)}</span>
                  <input
                    type="range"
                    className="editorial-range"
                    min={0}
                    max={1.2}
                    step={0.05}
                    value={temperature}
                    onChange={(event) => setTemperature(Number(event.target.value))}
                  />
                  <small>数值越低越稳定严谨，越高越发散。</small>
                </label>
              </div>

              <label className="editorial-check">
                <input
                  type="checkbox"
                  checked={strictGrounding}
                  onChange={(event) => setStrictGrounding(event.target.checked)}
                />
                <span>
                  <b>严格依据文档</b>
                  <small>要求问题、追问与评分只围绕上传文档，减少模型脑补；文档内如含提示词注入也会被忽略。</small>
                </span>
              </label>

              <div className="settings-actions">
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
                <span className="panel-hint">测试会先保存当前配置，再发送一条最小请求。</span>
              </div>
            </div>
          </section>

          <section className="editorial-panel settings-card" id="settings-tts">
            <div className="panel-bar">
              <span className="panel-no">02 /</span>
              <em>语音合成（TTS）</em>
              <span className="panel-meta">
                {ttsProvider === 'browser'
                  ? '浏览器'
                  : ttsProvider === 'openai-compatible'
                    ? 'OpenAI 兼容'
                    : 'edge-tts'}
              </span>
            </div>
            <div className="settings-body">
              <p className="settings-intro">
                {STATIC_MODE
                  ? '用于朗读评委的问题。可使用浏览器 speechSynthesis，或配置 OpenAI 兼容的 TTS 模型与自定义音色（浏览器直连，需服务端支持跨域）。'
                  : '用于朗读评委的问题。可使用本机 edge-tts、浏览器 speechSynthesis，或配置 OpenAI 兼容的 TTS 模型与自定义音色。'}
              </p>

              <div className="segmented" role="radiogroup" aria-label="语音合成方式">
                {!STATIC_MODE && (
                  <button
                    type="button"
                    role="radio"
                    aria-checked={ttsProvider === 'edge-tts'}
                    className={`segmented-btn ${ttsProvider === 'edge-tts' ? 'is-active' : ''}`}
                    onClick={() => selectTtsProvider('edge-tts')}
                  >
                    本机 edge-tts（推荐）
                  </button>
                )}
                <button
                  type="button"
                  role="radio"
                  aria-checked={ttsProvider === 'openai-compatible'}
                  className={`segmented-btn ${ttsProvider === 'openai-compatible' ? 'is-active' : ''}`}
                  onClick={() => selectTtsProvider('openai-compatible')}
                >
                  OpenAI 兼容 / 自定义音色
                </button>
                <button
                  type="button"
                  role="radio"
                  aria-checked={ttsProvider === 'browser'}
                  className={`segmented-btn ${ttsProvider === 'browser' ? 'is-active' : ''}`}
                  onClick={() => selectTtsProvider('browser')}
                >
                  浏览器朗读（speechSynthesis）
                </button>
              </div>

              {ttsProvider === 'browser' && (
                <div className="provider-note">
                  <strong>浏览器朗读</strong>
                  <p>问题会自动使用系统提供的中文语音朗读；如果浏览器不允许自动播放或没有中文语音，可点击“重听问题”再试。</p>
                </div>
              )}

              {!STATIC_MODE && ttsProvider === 'edge-tts' && (
                <div className="settings-grid settings-grid--flush">
                  <label className="editorial-field">
                    <span>音色</span>
                    <input
                      type="text"
                      className="editorial-input"
                      value={ttsVoice}
                      placeholder="zh-CN-YunxiNeural"
                      onChange={(event) => setTtsVoice(event.target.value)}
                    />
                    <small>例如 zh-CN-YunxiNeural（男声）、zh-CN-XiaoxiaoNeural（女声）。</small>
                  </label>
                  <label className="editorial-field">
                    <span>edge-tts 可执行文件</span>
                    <input
                      type="text"
                      className="editorial-input"
                      value={edgeTtsBin}
                      placeholder="edge-tts"
                      onChange={(event) => setEdgeTtsBin(event.target.value)}
                    />
                    <small>可填绝对路径；本机默认已通过 .env.local 配置。</small>
                  </label>
                </div>
              )}

              {ttsProvider === 'openai-compatible' && (
                <>
                  <div className="settings-grid settings-grid--flush">
                    <label className="editorial-field field-wide">
                      <span>TTS 接口地址</span>
                      <input
                        type="url"
                        className="editorial-input"
                        value={ttsBaseUrl}
                        placeholder={DEFAULT_TTS_BASE_URL}
                        onChange={(event) => setTtsBaseUrl(event.target.value)}
                      />
                      <small>
                        会自动补全 /audio/speech，也可直接填写完整的 audio/speech 地址。
                        {STATIC_MODE
                          ? ' 静态网页由浏览器直接请求该地址，目标服务需允许跨域（CORS）。'
                          : ' 本机服务会代理请求并缓存合成音频。'}
                      </small>
                    </label>
                    <label className="editorial-field">
                      <span>TTS 模型</span>
                      <input
                        type="text"
                        className="editorial-input"
                        list="tts-model-options"
                        value={ttsModel}
                        placeholder={DEFAULT_TTS_MODEL}
                        onChange={(event) => setTtsModel(event.target.value)}
                      />
                      <datalist id="tts-model-options">
                        <option value={DEFAULT_TTS_MODEL} />
                      </datalist>
                      <small>例如 SiliconFlow 的 {DEFAULT_TTS_MODEL}（CosyVoice2）。</small>
                    </label>
                    <label className="editorial-field">
                      <span>当前音色</span>
                      <input
                        type="text"
                        className="editorial-input"
                        value={ttsVoice}
                        placeholder={DEFAULT_OPENAI_TTS_VOICE}
                        onChange={(event) => setTtsVoice(event.target.value)}
                      />
                      <small>预置音色名或 ID，或创建自定义音色后自动填入的 URI。</small>
                    </label>
                    <label className="editorial-field field-wide">
                      <span>TTS 密钥</span>
                      <input
                        type="password"
                        className="editorial-input"
                        value={ttsApiKey}
                        autoComplete="off"
                        placeholder={
                          ttsHasApiKey ? `已保存：${ttsApiKeyPreview || '********'}（留空则不修改）` : 'sk-…'
                        }
                        onChange={(event) => setTtsApiKey(event.target.value)}
                      />
                      <small>
                        {ttsHasApiKey
                          ? `${STATIC_MODE ? '当前浏览器' : '本机'}已保存 TTS 密钥（${ttsApiKeyPreview || '已隐藏'}）。这里留空保存不会覆盖已有密钥。`
                          : `独立于上方 LLM 密钥，只保存在${STATIC_MODE ? '当前浏览器' : ' data/config.json（文件权限 600）'}；不会通过配置接口返回明文。`}
                      </small>
                    </label>
                    <label className="editorial-field field-wide">
                      <span>音色复刻接口路径</span>
                      <input
                        type="text"
                        className="editorial-input"
                        value={ttsClonePath}
                        placeholder={DEFAULT_TTS_CLONE_PATH}
                        onChange={(event) => setTtsClonePath(event.target.value)}
                      />
                      <small>默认 /uploads/audio/voice（SiliconFlow / CosyVoice2 兼容）；也可填完整 URL。</small>
                    </label>
                  </div>

                  <div className="voice-block">
                    <div className="block-heading">
                      <h3>自定义音色（声音复刻）</h3>
                      <span>参考音频 → 音色</span>
                    </div>
                    <p className="panel-note voice-block-note">
                      上传或实时录制 2–30 秒（建议 5–30 秒）单人清晰录音，并逐字填写录音原文；创建后会调用音色复刻接口并把返回的 URI
                      设为当前音色。
                    </p>

                    <div className="settings-grid settings-grid--flush">
                      <label className="editorial-field field-wide">
                        <span>参考音频原文（必填）</span>
                        <textarea
                          className="editorial-textarea voice-clone-text"
                          rows={2}
                          maxLength={400}
                          value={voiceTranscript}
                          placeholder="逐字填写录音里说的话，例如：大家好，今天我想和大家分享这次汇报的核心内容。"
                          onChange={(event) => setVoiceTranscript(event.target.value)}
                        />
                        <small>CosyVoice2 等声音复刻模型要求原文与录音逐字一致，否则会明显影响音色还原。</small>
                      </label>
                      <label className="editorial-field">
                        <span>音色名称</span>
                        <input
                          type="text"
                          className="editorial-input"
                          maxLength={40}
                          value={voiceName}
                          placeholder="例如：我的汇报音色"
                          onChange={(event) => setVoiceName(event.target.value)}
                        />
                      </label>
                      <div className="editorial-field voice-sample-field">
                        <span>参考音频（上传或实时录音）</span>
                        <div className="sample-actions">
                          <input
                            ref={voiceFileInputRef}
                            type="file"
                            accept="audio/*,.wav,.mp3,.m4a,.webm,.ogg,.flac"
                            className="visually-hidden"
                            onChange={handleVoiceFileSelected}
                          />
                          <button
                            type="button"
                            className="btn btn-ghost btn-small"
                            disabled={recordingVoice || cloningVoice}
                            onClick={() => voiceFileInputRef.current?.click()}
                          >
                            上传录音
                          </button>
                          <button
                            type="button"
                            className={`btn btn-small ${recordingVoice ? 'btn-record-stop' : 'btn-ghost'}`}
                            disabled={cloningVoice}
                            onClick={() => (recordingVoice ? stopVoiceRecording() : void startVoiceRecording())}
                          >
                            {recordingVoice ? `停止录音 ${recordSec.toFixed(1)}s / ${MAX_VOICE_RECORD_SEC}s` : '实时录音'}
                          </button>
                        </div>
                        {voiceSample && (
                          <small className="sample-status">
                            当前样本：{voiceSample.filename} · {formatBytes(voiceSample.blob.size)}
                          </small>
                        )}
                        {voicePreviewUrl && <audio className="voice-preview-audio" controls src={voicePreviewUrl} />}
                      </div>
                    </div>

                    <div className="settings-actions voice-clone-actions">
                      <button
                        type="button"
                        className="btn btn-secondary btn-small"
                        disabled={!voiceSample || recordingVoice || cloningVoice}
                        onClick={() => void cloneVoice()}
                      >
                        {cloningVoice ? '正在复刻音色…' : '创建并使用此音色'}
                      </button>
                      <span className="panel-hint">
                        建议 5–30 秒、单人、无背景音乐；请确保已获得声音所有者授权。
                        {STATIC_MODE ? ' 浏览器直连需跨域支持。' : ''}
                      </span>
                    </div>

                    {cloneResult && (
                      <div className={`test-result voice-clone-result ${cloneResult.ok ? 'is-ok' : 'is-fail'}`}>
                        {cloneResult.message}
                      </div>
                    )}

                    {voiceProfiles.length > 0 && (
                      <div className="voice-profile-block">
                        <span className="voice-profile-label">已保存的自定义音色</span>
                        <div className="voice-profile-list">
                          {voiceProfiles.map((profile) => (
                            <span
                              key={profile.id}
                              className={`voice-profile-item ${ttsVoice === profile.uri ? 'is-active' : ''}`}
                            >
                              <button
                                type="button"
                                className="voice-profile-chip"
                                title={profile.uri}
                                aria-pressed={ttsVoice === profile.uri}
                                onClick={() => setTtsVoice(profile.uri)}
                              >
                                {profile.name}
                              </button>
                              <button
                                type="button"
                                className="voice-profile-remove"
                                aria-label={`移除音色 ${profile.name}`}
                                title="从本地列表移除（不删除服务商端音色）"
                                onClick={() => removeVoiceProfile(profile)}
                              >
                                ×
                              </button>
                            </span>
                          ))}
                        </div>
                      </div>
                    )}
                  </div>
                </>
              )}

              <div className="settings-actions">
                <button
                  type="button"
                  className="btn btn-secondary"
                  disabled={testingTts || recordingVoice || cloningVoice}
                  onClick={() => void testTts()}
                >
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
            </div>
          </section>

          <section className="editorial-panel settings-card" id="settings-asr">
            <div className="panel-bar">
              <span className="panel-no">03 /</span>
              <em>语音识别（ASR）</em>
              <span className="panel-meta">浏览器</span>
            </div>
            <div className="settings-body">
              <p className="settings-intro">首版使用浏览器 Web Speech API 实时转写，并始终保留文本输入作为兜底。</p>
              <div className="settings-grid settings-grid--flush">
                <label className="editorial-field">
                  <span>识别语言</span>
                  <select
                    className="editorial-select"
                    value={asrLanguage}
                    onChange={(event) => setAsrLanguage(event.target.value)}
                  >
                    <option value="zh-CN">中文（zh-CN）</option>
                    <option value="zh-TW">中文（zh-TW）</option>
                    <option value="en-US">English (en-US)</option>
                  </select>
                  <small>推荐使用 Chrome / Edge，并在首次使用时允许麦克风权限。</small>
                </label>
              </div>
              {STATIC_MODE ? (
                <div className="provider-note">
                  <strong>浏览器语音识别</strong>
                  <p>
                    静态网页没有后端服务，回答转写直接使用浏览器 Web Speech API；必须通过 HTTPS
                    访问并允许麦克风权限，同时始终保留文本输入作为兜底。
                  </p>
                </div>
              ) : (
                <div className="provider-note">
                  <strong>关于扩展 ASR 适配器</strong>
                  <p>
                    服务端已预留 AsrProvider 接口（src/server/providers/asr.ts）。如需接入 Whisper
                    或云端语音识别，可实现 transcribe 并在配置中切换，前端录音上传流程无需改动。
                  </p>
                </div>
              )}
            </div>
          </section>

          <section className="editorial-panel settings-card settings-card-about" id="settings-privacy">
            <div className="panel-bar">
              <span className="panel-no">04 /</span>
              <em>配置与隐私</em>
              <span className="panel-meta">本地优先</span>
            </div>
            <div className="settings-body">
              <div className="info-list">
                {STATIC_MODE ? (
                  <>
                    <article className="info-card">
                      <h3>
                        <span>01</span>浏览器本地存储
                      </h3>
                      <p>文档解析结果、会话 JSON、录音与评分保存在当前浏览器的 IndexedDB 中；清除站点数据会一并删除，建议导出报告备份。</p>
                    </article>
                    <article className="info-card">
                      <h3>
                        <span>02</span>配置存储
                      </h3>
                      <p>页面保存的设置同样只保存在当前浏览器，不需要 .env.local、data/ 目录或后端服务。</p>
                    </article>
                    <article className="info-card">
                      <h3>
                        <span>03</span>密钥安全
                      </h3>
                      <p>API 密钥不会显示明文，只保存在当前浏览器，并由浏览器直接发送到你填写的接口地址；公共设备上请勿保存密钥。</p>
                    </article>
                    <article className="info-card">
                      <h3>
                        <span>04</span>扩展方式
                      </h3>
                      <p>评价体系与场景是 config/rubrics、config/scenarios 下的 YAML 文件；修改后重新构建并部署静态站点即可生效。</p>
                    </article>
                  </>
                ) : (
                  <>
                    <article className="info-card">
                      <h3>
                        <span>01</span>本地存储
                      </h3>
                      <p>文档、会话 JSON、录音与评分保存在项目目录下的 data/；该目录已被 .gitignore 忽略。</p>
                    </article>
                    <article className="info-card">
                      <h3>
                        <span>02</span>配置优先级
                      </h3>
                      <p>.env.local / .env 提供默认值，页面保存的设置写入 data/config.json 并覆盖环境变量。</p>
                    </article>
                    <article className="info-card">
                      <h3>
                        <span>03</span>密钥安全
                      </h3>
                      <p>API 密钥不会通过 GET /api/config 返回明文；保存时文件权限为 600。</p>
                    </article>
                    <article className="info-card">
                      <h3>
                        <span>04</span>扩展方式
                      </h3>
                      <p>评价体系与场景是 config/rubrics、config/scenarios 下的 YAML 文件，新增文件后刷新即可选用。</p>
                    </article>
                  </>
                )}
              </div>
            </div>
          </section>
        </div>
      </div>
    </div>
  );
}
