import { useEffect, useMemo, useRef, useState } from 'react';
import { Link, useNavigate, useParams } from 'react-router-dom';
import type { PendingQuestion, SessionRecord } from '../../shared/types';
import { api, ApiError } from '../api';
import { analyzeRecordedAudio } from '../audioAnalysis';
import { formatClock } from '../utils';
import { STATIC_MODE } from '../staticMode';

interface SpeechRecognitionAlternativeLike {
  transcript: string;
}
interface SpeechRecognitionResultLike {
  isFinal: boolean;
  0?: SpeechRecognitionAlternativeLike;
  length: number;
}
interface SpeechRecognitionEventLike {
  resultIndex: number;
  results: {
    length: number;
    [index: number]: SpeechRecognitionResultLike;
  };
}
interface SpeechRecognitionLike {
  lang: string;
  continuous: boolean;
  interimResults: boolean;
  phrases?: unknown[];
  onresult: ((event: SpeechRecognitionEventLike) => void) | null;
  onerror: ((event: { error?: string }) => void) | null;
  onend: (() => void) | null;
  start: () => void;
  stop: () => void;
  abort: () => void;
}
type SpeechRecognitionCtor = new () => SpeechRecognitionLike;
interface SpeechRecognitionPhraseCtor {
  new (phrase: string, boost?: number): unknown;
}

function getSpeechRecognition(): SpeechRecognitionCtor | null {
  if (typeof window === 'undefined') return null;
  const w = window as unknown as {
    SpeechRecognition?: SpeechRecognitionCtor;
    webkitSpeechRecognition?: SpeechRecognitionCtor;
  };
  return w.SpeechRecognition ?? w.webkitSpeechRecognition ?? null;
}

function getSpeechRecognitionPhrase(): SpeechRecognitionPhraseCtor | null {
  if (typeof window === 'undefined') return null;
  const w = window as unknown as { SpeechRecognitionPhrase?: SpeechRecognitionPhraseCtor };
  return typeof w.SpeechRecognitionPhrase === 'function' ? w.SpeechRecognitionPhrase : null;
}

/**
 * Contextual biasing (Chrome 139+): tell the recognizer which domain terms are
 * likely to appear in the answer so it prefers them over acoustically similar
 * words. Older browsers simply ignore this.
 */
function applyContextPhrases(recognizer: SpeechRecognitionLike, terms: string[]): void {
  const PhraseCtor = getSpeechRecognitionPhrase();
  if (!PhraseCtor) return;
  const unique = Array.from(
    new Set(
      terms
        .map((term) => term.replace(/\s+/g, ' ').trim())
        .filter((term) => term.length >= 2 && term.length <= 30),
    ),
  ).slice(0, 24);
  if (unique.length === 0) return;
  try {
    recognizer.phrases = unique.map((term) => new PhraseCtor(term, 5));
  } catch {
    // ignore: feature is experimental and optional
  }
}

function errorText(error: unknown, fallback: string): string {
  if (error instanceof ApiError || error instanceof Error) return error.message;
  return fallback;
}

export function SessionPage() {
  const { sessionId = '' } = useParams<{ sessionId: string }>();
  const navigate = useNavigate();

  const [session, setSession] = useState<SessionRecord | null>(null);
  const [loading, setLoading] = useState(true);
  const [error, setError] = useState('');
  const [busy, setBusy] = useState(false);
  const [analyzing, setAnalyzing] = useState(false);
  const [retrying, setRetrying] = useState(false);

  const [transcript, setTranscript] = useState('');
  const [recording, setRecording] = useState(false);
  const [finalizing, setFinalizing] = useState(false);
  const [asrFinishing, setAsrFinishing] = useState(false);
  const [recordSec, setRecordSec] = useState(0);
  const [lastDuration, setLastDuration] = useState(0);
  const [audioBlob, setAudioBlob] = useState<Blob | null>(null);
  const [recordError, setRecordError] = useState('');
  const [asrWarning, setAsrWarning] = useState('');
  const [showHints, setShowHints] = useState(false);
  const [elapsed, setElapsed] = useState(0);

  const [ttsState, setTtsState] = useState<'idle' | 'loading' | 'playing'>('idle');
  const [ttsNote, setTtsNote] = useState('');
  const [asrSupported] = useState(() => Boolean(getSpeechRecognition()));

  const audioRef = useRef<HTMLAudioElement | null>(null);
  const recordingRef = useRef(false);
  const mediaRecorderRef = useRef<MediaRecorder | null>(null);
  const streamRef = useRef<MediaStream | null>(null);
  const chunksRef = useRef<Blob[]>([]);
  const recognizerRef = useRef<SpeechRecognitionLike | null>(null);
  const baseTextRef = useRef('');
  // Text finalized across automatic recognizer restarts (Chrome ends a
  // continuous session after silence or ~60s; results reset on restart).
  const committedTextRef = useRef('');
  const finalTextRef = useRef('');
  const interimTextRef = useRef('');
  const asrStoppingRef = useRef(false);
  const asrFatalRef = useRef(false);
  const asrFinalizeTimerRef = useRef<number | null>(null);
  const asrRestartTimerRef = useRef<number | null>(null);
  const recordingStartRef = useRef<number | null>(null);
  const recordStartedAtRef = useRef<string | undefined>(undefined);
  const timerRef = useRef<number | null>(null);
  const questionCardRef = useRef<HTMLDivElement | null>(null);

  const pending: PendingQuestion | null = session?.pending ?? null;

  const remainingMain = useMemo(() => {
    if (!session) return 0;
    return session.plan.filter((q) => !session.turns.some((t) => t.planQuestionId === q.id)).length;
  }, [session]);

  const stopSpeakingInternal = () => {
    if (audioRef.current) {
      audioRef.current.pause();
      audioRef.current.onended = null;
      audioRef.current.onerror = null;
      audioRef.current = null;
    }
    if (typeof window !== 'undefined' && 'speechSynthesis' in window) {
      window.speechSynthesis.cancel();
    }
  };

  const stopSpeaking = () => {
    stopSpeakingInternal();
    setTtsState('idle');
  };

  const fallbackSpeak = (text: string) => {
    if (typeof window === 'undefined' || !('speechSynthesis' in window)) {
      setTtsState('idle');
      setTtsNote('当前环境不支持语音播报，请直接阅读问题文本。');
      return;
    }
    const synth = window.speechSynthesis;
    synth.cancel();
    const utterance = new SpeechSynthesisUtterance(text);
    utterance.lang = 'zh-CN';
    utterance.rate = 1.02;
    const zhVoice = synth.getVoices().find((v) => v.lang.toLowerCase().startsWith('zh'));
    if (zhVoice) utterance.voice = zhVoice;
    utterance.onend = () => setTtsState('idle');
    utterance.onerror = () => setTtsState('idle');
    synth.speak(utterance);
    setTtsState('playing');
  };

  const speak = async (text: string) => {
    const clean = text.trim();
    if (!clean) return;
    stopSpeakingInternal();
    setTtsState('loading');
    setTtsNote('');
    if (STATIC_MODE) {
      fallbackSpeak(clean);
      return;
    }
    try {
      const res = await api.synthesizeTts(clean);
      const audio = new Audio(res.url);
      audioRef.current = audio;
      audio.onended = () => {
        if (audioRef.current === audio) {
          audioRef.current = null;
          setTtsState('idle');
        }
      };
      audio.onerror = () => {
        if (audioRef.current === audio) {
          audioRef.current = null;
          fallbackSpeak(clean);
        }
      };
      await audio.play();
      setTtsState('playing');
    } catch (err) {
      if (err instanceof DOMException && err.name === 'NotAllowedError') {
        setTtsState('idle');
        setTtsNote('浏览器阻止了自动播放，点击“重听问题”即可收听。');
        return;
      }
      fallbackSpeak(clean);
    }
  };

  const clearAsrTimers = () => {
    if (asrFinalizeTimerRef.current !== null) {
      window.clearTimeout(asrFinalizeTimerRef.current);
      asrFinalizeTimerRef.current = null;
    }
    if (asrRestartTimerRef.current !== null) {
      window.clearTimeout(asrRestartTimerRef.current);
      asrRestartTimerRef.current = null;
    }
  };

  const composeTranscript = () =>
    `${baseTextRef.current}${committedTextRef.current}${finalTextRef.current}${interimTextRef.current}`;

  const resetAsrText = () => {
    committedTextRef.current = '';
    finalTextRef.current = '';
    interimTextRef.current = '';
  };

  const clearMedia = () => {
    if (timerRef.current !== null) {
      window.clearInterval(timerRef.current);
      timerRef.current = null;
    }
    clearAsrTimers();
    recordingRef.current = false;
    asrStoppingRef.current = false;
    asrFatalRef.current = false;
    const recognizer = recognizerRef.current;
    recognizerRef.current = null;
    if (recognizer) {
      recognizer.onend = null;
      recognizer.onresult = null;
      recognizer.onerror = null;
      try {
        recognizer.abort();
      } catch {
        // ignore
      }
    }
    resetAsrText();
    const recorder = mediaRecorderRef.current;
    mediaRecorderRef.current = null;
    if (recorder && recorder.state !== 'inactive') {
      recorder.onstop = null;
      recorder.ondataavailable = null;
      try {
        recorder.stop();
      } catch {
        // ignore
      }
    }
    if (streamRef.current) {
      streamRef.current.getTracks().forEach((track) => track.stop());
      streamRef.current = null;
    }
    recordingStartRef.current = null;
    setAsrFinishing(false);
  };

  // Load or start the session once.
  useEffect(() => {
    let alive = true;
    setLoading(true);
    setError('');
    setTranscript('');
    setAudioBlob(null);
    setLastDuration(0);
    setTtsNote('');
    clearMedia();

    (async () => {
      try {
        let loaded = await api.getSession(sessionId);
        if (loaded.status === 'ready') {
          loaded = await api.startSession(sessionId);
        }
        if (!alive) return;
        setSession(loaded);
        if (loaded.pending && loaded.status !== 'finished') {
          void speak(loaded.pending.text);
        }
      } catch (err) {
        if (alive) setError(errorText(err, '加载演练失败'));
      } finally {
        if (alive) setLoading(false);
      }
    })();

    return () => {
      alive = false;
      stopSpeakingInternal();
      clearMedia();
    };
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [sessionId]);

  // Session elapsed timer.
  useEffect(() => {
    if (!session?.startedAt || session.status === 'finished') return;
    const startMs = new Date(session.startedAt).getTime();
    const tick = () => setElapsed(Math.max(0, (Date.now() - startMs) / 1000));
    tick();
    const id = window.setInterval(tick, 1000);
    return () => window.clearInterval(id);
  }, [session?.startedAt, session?.status]);

  // Reset hint visibility when question changes.
  useEffect(() => {
    setShowHints(false);
  }, [pending?.id]);

  const finalizeAsr = () => {
    if (asrFinalizeTimerRef.current !== null) {
      window.clearTimeout(asrFinalizeTimerRef.current);
      asrFinalizeTimerRef.current = null;
    }
    if (asrRestartTimerRef.current !== null) {
      window.clearTimeout(asrRestartTimerRef.current);
      asrRestartTimerRef.current = null;
    }
    const recognizer = recognizerRef.current;
    recognizerRef.current = null;
    asrStoppingRef.current = false;
    if (recognizer) {
      recognizer.onresult = null;
      recognizer.onend = null;
      recognizer.onerror = null;
      try {
        recognizer.abort();
      } catch {
        // ignore
      }
    }
    const combined = composeTranscript();
    resetAsrText();
    setTranscript(combined);
    setAsrFinishing(false);
  };

  const startRecording = async () => {
    if (recordingRef.current || busy || finalizing || asrFinishing) return;
    if (!session || session.status === 'finished' || !session.pending) return;

    setRecordError('');
    setAsrWarning('');
    setTtsNote('');
    stopSpeaking();

    const speechCtor = getSpeechRecognition();
    const hasRecorder = typeof window !== 'undefined' && typeof window.MediaRecorder !== 'undefined';

    if (!speechCtor && !hasRecorder) {
      setRecordError('当前浏览器不支持录音与语音识别，请直接在文本框中输入回答。');
      return;
    }

    clearAsrTimers();
    recordingRef.current = true;
    setRecording(true);
    setAsrFinishing(false);
    setRecordSec(0);
    setAudioBlob(null);
    setLastDuration(0);
    baseTextRef.current = transcript;
    resetAsrText();
    asrStoppingRef.current = false;
    asrFatalRef.current = false;

    let stream: MediaStream | null = null;
    if (hasRecorder) {
      try {
        if (!navigator.mediaDevices?.getUserMedia) throw new Error('mediaDevices unavailable');
        // Disable browser gain/noise processing when available so relative
        // volume stability reflects the speaker rather than the browser DSP.
        const rawConstraints: MediaStreamConstraints = {
          audio: { echoCancellation: false, noiseSuppression: false, autoGainControl: false },
        };
        try {
          stream = await navigator.mediaDevices.getUserMedia(rawConstraints);
        } catch {
          stream = await navigator.mediaDevices.getUserMedia({ audio: true });
        }
      } catch {
        recordingRef.current = false;
        setRecording(false);
        setRecordError('无法访问麦克风。请检查浏览器麦克风权限，或直接用文字输入回答。');
        return;
      }
      if (!recordingRef.current) {
        stream.getTracks().forEach((track) => track.stop());
        return;
      }
      streamRef.current = stream;
    }

    const begin = Date.now();
    recordingStartRef.current = begin;
    recordStartedAtRef.current = new Date().toISOString();
    timerRef.current = window.setInterval(() => {
      if (recordingStartRef.current !== null) {
        setRecordSec((Date.now() - recordingStartRef.current) / 1000);
      }
    }, 100);

    if (stream) {
      try {
        const mimeCandidates = ['audio/webm;codecs=opus', 'audio/webm', 'audio/mp4', 'audio/ogg;codecs=opus'];
        const mimeType = mimeCandidates.find((candidate) => MediaRecorder.isTypeSupported(candidate));
        const recorder = mimeType ? new MediaRecorder(stream, { mimeType }) : new MediaRecorder(stream);
        chunksRef.current = [];
        recorder.ondataavailable = (event) => {
          if (event.data && event.data.size > 0) chunksRef.current.push(event.data);
        };
        recorder.onstop = () => {
          const type = recorder.mimeType || 'audio/webm';
          const blob = new Blob(chunksRef.current, { type });
          chunksRef.current = [];
          if (blob.size > 0) setAudioBlob(blob);
          if (streamRef.current) {
            streamRef.current.getTracks().forEach((track) => track.stop());
            streamRef.current = null;
          }
          setFinalizing(false);
        };
        mediaRecorderRef.current = recorder;
        recorder.start(250);
      } catch {
        if (timerRef.current !== null) {
          window.clearInterval(timerRef.current);
          timerRef.current = null;
        }
        recordingRef.current = false;
        recordingStartRef.current = null;
        setRecording(false);
        stream.getTracks().forEach((track) => track.stop());
        streamRef.current = null;
        setRecordError('当前环境无法启动录音，请改用文字输入回答。');
        return;
      }
    }

    if (speechCtor) {
      try {
        const recognizer = new speechCtor();
        recognizer.lang = 'zh-CN';
        recognizer.continuous = true;
        recognizer.interimResults = true;
        // Bias recognition toward the terms this question is likely to contain.
        applyContextPhrases(recognizer, [
          ...(pending?.expectedPoints ?? []),
          pending?.focus ?? '',
        ]);
        recognizer.onresult = (event) => {
          let finals = '';
          let interim = '';
          const results = event.results;
          for (let i = 0; i < results.length; i += 1) {
            const result = results[i];
            const piece = result?.[0]?.transcript ?? '';
            if (result.isFinal) finals += piece;
            else interim += piece;
          }
          finalTextRef.current = finals;
          interimTextRef.current = interim;
          setTranscript(composeTranscript());
        };
        recognizer.onerror = (event) => {
          const code = event.error ?? '';
          if (code === 'not-allowed' || code === 'service-not-allowed') {
            asrFatalRef.current = true;
            setAsrWarning('浏览器语音识别未获授权，可结束录音后手动补充文字。');
          } else if (code === 'audio-capture') {
            asrFatalRef.current = true;
            setAsrWarning('未检测到可用的麦克风，可结束录音后手动输入文字。');
          } else if (code === 'network') {
            asrFatalRef.current = true;
            setAsrWarning('实时转写服务不可用（网络），可结束录音后手动补充文字。');
          } else if (code && code !== 'no-speech' && code !== 'aborted') {
            setAsrWarning('实时转写暂时中断，可结束录音后手动补充文字。');
          }
        };
        recognizer.onend = () => {
          if (!recordingRef.current || asrStoppingRef.current) return;
          // Chrome resets `results` when a new recognition session starts, so
          // keep what this session already heard before restarting.
          committedTextRef.current += finalTextRef.current + interimTextRef.current;
          finalTextRef.current = '';
          interimTextRef.current = '';
          setTranscript(composeTranscript());
          if (asrFatalRef.current) return;
          asrRestartTimerRef.current = window.setTimeout(() => {
            asrRestartTimerRef.current = null;
            if (!recordingRef.current || asrFatalRef.current || recognizerRef.current !== recognizer) return;
            try {
              recognizer.start();
            } catch {
              // ignore restart errors
            }
          }, 80);
        };
        recognizerRef.current = recognizer;
        recognizer.start();
      } catch {
        setAsrWarning('实时转写不可用，可结束录音后手动补充文字。');
      }
    }
  };

  const stopRecording = () => {
    if (!recordingRef.current) return;
    recordingRef.current = false;
    setRecording(false);

    if (timerRef.current !== null) {
      window.clearInterval(timerRef.current);
      timerRef.current = null;
    }
    const elapsedSec = recordingStartRef.current !== null ? (Date.now() - recordingStartRef.current) / 1000 : 0;
    recordingStartRef.current = null;
    setRecordSec(elapsedSec);
    if (elapsedSec > 0.2) setLastDuration(Math.round(elapsedSec * 10) / 10);

    if (asrRestartTimerRef.current !== null) {
      window.clearTimeout(asrRestartTimerRef.current);
      asrRestartTimerRef.current = null;
    }

    const recognizer = recognizerRef.current;
    if (recognizer) {
      // Let the recognizer flush its last phrase: `stop()` emits the final
      // result and then `onend`; only then freeze the transcript.
      asrStoppingRef.current = true;
      setAsrFinishing(true);
      recognizer.onend = () => finalizeAsr();
      recognizer.onerror = (event) => {
        const code = event.error ?? '';
        if (code && code !== 'no-speech' && code !== 'aborted') {
          setAsrWarning('实时转写已结束，可在文本框中手动补充或修改文字。');
        }
      };
      if (asrFinalizeTimerRef.current !== null) {
        window.clearTimeout(asrFinalizeTimerRef.current);
      }
      asrFinalizeTimerRef.current = window.setTimeout(() => finalizeAsr(), 1200);
      try {
        recognizer.stop();
      } catch {
        finalizeAsr();
      }
    } else {
      const combined = composeTranscript();
      resetAsrText();
      setTranscript(combined);
    }

    const recorder = mediaRecorderRef.current;
    mediaRecorderRef.current = null;
    if (recorder && recorder.state !== 'inactive') {
      setFinalizing(true);
      try {
        recorder.stop();
      } catch {
        setFinalizing(false);
        if (streamRef.current) {
          streamRef.current.getTracks().forEach((track) => track.stop());
          streamRef.current = null;
        }
      }
    } else if (streamRef.current) {
      streamRef.current.getTracks().forEach((track) => track.stop());
      streamRef.current = null;
    }
  };

  const toggleRecording = () => {
    if (busy || finalizing || asrFinishing) return;
    if (recordingRef.current) {
      stopRecording();
    } else {
      void startRecording();
    }
  };
  const toggleRecordingRef = useRef<() => void>(() => undefined);
  toggleRecordingRef.current = toggleRecording;

  // Space bar toggles recording (ignored while typing or when a native
  // control such as the talk button itself already handles Space).
  useEffect(() => {
    const isInteractiveTarget = (target: EventTarget | null) => {
      const el = target as HTMLElement | null;
      if (!el) return false;
      return (
        el.tagName === 'TEXTAREA' ||
        el.tagName === 'INPUT' ||
        el.tagName === 'BUTTON' ||
        el.tagName === 'SELECT' ||
        el.tagName === 'A' ||
        el.isContentEditable
      );
    };
    const onKeyDown = (event: KeyboardEvent) => {
      if (event.code !== 'Space' || event.repeat || isInteractiveTarget(event.target)) return;
      event.preventDefault();
      toggleRecordingRef.current();
    };
    window.addEventListener('keydown', onKeyDown);
    return () => {
      window.removeEventListener('keydown', onKeyDown);
    };
  }, []);

  const handleSubmit = async () => {
    if (!session || busy || recording || finalizing || asrFinishing) return;
    const text = transcript.trim();
    if (!text) {
      setRecordError('还没有回答内容：请点击“开始说话”录音，或直接在文本框中输入。');
      return;
    }
    setBusy(true);
    setError('');
    setRecordError('');
    stopSpeaking();
    let audioAnalysis: Awaited<ReturnType<typeof analyzeRecordedAudio>> = null;
    try {
      if (audioBlob && audioBlob.size > 0) {
        setAnalyzing(true);
        audioAnalysis = await analyzeRecordedAudio(audioBlob);
        setAnalyzing(false);
      }
      const res = await api.submitAnswer(session.id, {
        transcript: text,
        durationSec: lastDuration,
        startedAt: recordStartedAtRef.current,
        audio: audioBlob,
        audioAnalysis,
      });
      setSession(res.session);
      setTranscript('');
      setAudioBlob(null);
      setLastDuration(0);
      baseTextRef.current = '';
      resetAsrText();
      recordStartedAtRef.current = undefined;
      setRecordSec(0);
      if (res.nextQuestion && !res.done) {
        void speak(res.nextQuestion.text);
      }
    } catch (err) {
      setError(errorText(err, '提交回答失败，请重试'));
    } finally {
      setAnalyzing(false);
      setBusy(false);
    }
  };

  const handleFinish = async () => {
    if (!session || busy) return;
    if (session.turns.length === 0) {
      setError('至少完成一轮回答后才能生成评价报告。');
      return;
    }
    if (session.status === 'finished') {
      navigate(`/sessions/${session.id}/report`);
      return;
    }
    if (session.pending && !window.confirm('确定结束本次演练并生成评价报告吗？未完成的问题将不会继续。')) {
      return;
    }
    setBusy(true);
    setError('');
    stopSpeaking();
    try {
      await api.finishSession(session.id);
      navigate(`/sessions/${session.id}/report`);
    } catch (err) {
      setError(errorText(err, '生成报告失败，请重试'));
      setBusy(false);
    }
  };

  const handleRetryLast = async () => {
    if (!session || busy || retrying || recording || finalizing || asrFinishing || session.turns.length === 0) return;
    const confirmed = window.confirm(
      '将移除最后一轮作答（含录音）并回到该问题重新回答，当前未提交的文字也会清空。确定继续吗？',
    );
    if (!confirmed) return;
    setRetrying(true);
    setError('');
    setRecordError('');
    stopSpeaking();
    try {
      const res = await api.retryLastAnswer(session.id);
      setSession(res.session);
      setTranscript('');
      setAudioBlob(null);
      setLastDuration(0);
      setRecordSec(0);
      baseTextRef.current = '';
      resetAsrText();
      recordStartedAtRef.current = undefined;
      setShowHints(false);
      setTtsNote('');
      if (res.session.pending) {
        void speak(res.session.pending.text);
      }
    } catch (err) {
      setError(errorText(err, '重答上一轮失败，请重试'));
    } finally {
      setRetrying(false);
    }
  };

  if (loading) {
    return (
      <div className="centered-state">
        <div className="spinner" aria-hidden="true" />
        <p>正在准备演练现场…</p>
      </div>
    );
  }

  if (error && !session) {
    return (
      <div className="empty-state">
        <h1>无法打开这次演练</h1>
        <p>{error}</p>
        <Link className="btn btn-primary" to="/">
          回到首页
        </Link>
      </div>
    );
  }

  if (!session) return null;

  if (session.status === 'finished') {
    const score = session.report?.overallScore;
    return (
      <div className="empty-state">
        <p className="eyebrow">SESSION FINISHED</p>
        <h1>这次演练已经结束</h1>
        <p>
          {session.title}
          {typeof score === 'number' ? ` · 综合得分 ${Math.round(score)}` : ''}
        </p>
        <div className="button-row">
          <Link className="btn btn-primary" to={`/sessions/${session.id}/report`}>
            查看评价报告
          </Link>
          <Link className="btn btn-secondary" to="/">
            回到首页
          </Link>
        </div>
      </div>
    );
  }

  const isFollowUp = pending?.kind === 'follow_up';

  return (
    <div className="session-page">
      <div className="session-topbar">
        <div className="session-heading">
          <Link to="/" className="back-link">
            ← 返回首页
          </Link>
          <h1>{session.title}</h1>
          <p className="session-sub">
            {session.scenarioName} · 评委：{session.meta.personaRole} · 材料：{session.documentName}
          </p>
        </div>
        <div className="session-topbar-right">
          <div className="timer-chip">
            <span>已用时</span>
            <strong>{formatClock(elapsed)}</strong>
          </div>
          <button
            type="button"
            className="btn btn-secondary"
            onClick={() => void handleFinish()}
            disabled={busy || session.turns.length === 0}
          >
            结束并生成报告
          </button>
        </div>
      </div>

      {session.meta.plannerWarning && (
        <div className="alert alert-warn">问题树生成提示：{session.meta.plannerWarning}</div>
      )}
      {error && <div className="alert alert-error">{error}</div>}

      <div className="session-layout">
        <div className="stage">
          {pending ? (
            <>
              <section className="question-card" ref={questionCardRef}>
                <div className="question-head">
                  <span className={`q-kind ${isFollowUp ? 'is-followup' : ''}`}>
                    {isFollowUp ? '追问' : '主问题'}
                  </span>
                  {pending.focus && <span className="q-focus">{pending.focus}</span>}
                  <span className="q-progress">剩余 {remainingMain} 个主问题</span>
                  <button
                    type="button"
                    className="btn btn-ghost btn-small tts-btn"
                    onClick={() => void speak(pending.text)}
                    disabled={ttsState === 'loading'}
                  >
                    {ttsState === 'loading'
                      ? '正在合成…'
                      : ttsState === 'playing'
                        ? '正在朗读…'
                        : '重听问题'}
                  </button>
                </div>
                <p className="question-text">{pending.text}</p>
                {ttsNote && <p className="tts-note">{ttsNote}</p>}
                {pending.expectedPoints.length > 0 && (
                  <div className="hint-box">
                    <button
                      type="button"
                      className="hint-toggle"
                      onClick={() => setShowHints((value) => !value)}
                    >
                      {showHints ? '收起要点提示' : '查看要点提示（练习时参考）'}
                    </button>
                    {showHints && (
                      <ul>
                        {pending.expectedPoints.map((point, index) => (
                          <li key={index}>{point}</li>
                        ))}
                      </ul>
                    )}
                  </div>
                )}
              </section>

              <section className="answer-card">
                <div className="answer-head">
                  <h2>你的回答</h2>
                  {recording ? (
                    <span className="rec-indicator">
                      <span className="rec-dot" />
                      正在聆听 {formatClock(recordSec)}
                    </span>
                  ) : finalizing || asrFinishing ? (
                    <span className="rec-indicator">正在整理录音…</span>
                  ) : audioBlob ? (
                    <span className="rec-done">已录制 {lastDuration.toFixed(1)} 秒音频</span>
                  ) : null}
                </div>

                <textarea
                  className="answer-input"
                  value={transcript}
                  rows={7}
                  placeholder="点击「开始说话」开始录音，再点一次结束；转写结果会实时出现在这里，也可以直接输入或修改文字。"
                  onChange={(event) => setTranscript(event.target.value)}
                  disabled={recording || busy || finalizing || asrFinishing}
                />

                <div className="answer-toolbar">
                  <button
                    type="button"
                    className={`talk-button ${recording ? 'is-recording' : ''}`}
                    onClick={toggleRecording}
                    aria-pressed={recording}
                    disabled={busy || finalizing || asrFinishing}
                  >
                    <svg viewBox="0 0 24 24" width="20" height="20" fill="none" stroke="currentColor" strokeWidth="1.8" aria-hidden="true">
                      <rect x="9" y="3" width="6" height="11" rx="3" />
                      <path d="M5.5 11a6.5 6.5 0 0 0 13 0M12 17.5V21m-3.5 0h7" strokeLinecap="round" />
                    </svg>
                    {recording ? '结束说话' : finalizing || asrFinishing ? '处理录音…' : '开始说话'}
                  </button>
                  <div className="talk-meta">
                    <span>点击「开始说话」或按空格键开始录音，再点一次结束；录音会随回答一并保存，并在本机分析语速、停顿与音量稳定性。</span>
                    <span>
                      {asrSupported
                        ? '实时语音转写由浏览器提供（推荐 Chrome / Edge，靠近麦克风、减少环境噪音可提高识别准确度）'
                        : '当前浏览器不支持实时转写，请直接输入文字回答'}
                    </span>
                    {asrWarning && <span className="warn-text">{asrWarning}</span>}
                  </div>
                  <button
                    type="button"
                    className="btn btn-primary"
                    onClick={() => void handleSubmit()}
                    disabled={busy || recording || finalizing || asrFinishing || !transcript.trim()}
                  >
                    {analyzing ? '正在分析录音…' : busy ? '评委思考中…' : '提交回答'}
                  </button>
                </div>
                {recordError && <div className="alert alert-error">{recordError}</div>}
              </section>
            </>
          ) : (
            <section className="completion-card">
              <p className="eyebrow">ALL QUESTIONS ANSWERED</p>
              <h2>所有问题已回答完毕</h2>
              <p>
                你一共完成了 {session.turns.length} 轮作答。现在可以生成多维评价报告，并回看每一轮的问答与录音。
              </p>
              <div className="button-row">
                <button
                  type="button"
                  className="btn btn-primary btn-large"
                  onClick={() => void handleFinish()}
                  disabled={busy}
                >
                  {busy ? '正在生成报告…' : '生成评价报告 →'}
                </button>
                <Link className="btn btn-secondary" to="/">
                  稍后再看
                </Link>
              </div>
            </section>
          )}
        </div>

        <aside className="side-panel">
          <section className="side-card">
            <h3>问题进度</h3>
            <ol className="plan-list">
              {session.plan.map((question, index) => {
                const answered = session.turns.some((turn) => turn.planQuestionId === question.id);
                const current = pending?.planQuestionId === question.id;
                return (
                  <li
                    key={question.id}
                    className={`${current ? 'is-current' : ''} ${answered ? 'is-answered' : ''}`}
                  >
                    <span className="plan-num">{answered ? '✓' : index + 1}</span>
                    <div>
                      <strong>{question.focus}</strong>
                      <span>
                        {current
                          ? isFollowUp
                            ? '追问中'
                            : '当前问题'
                          : answered
                            ? '已回答'
                            : '待提问'}
                      </span>
                    </div>
                  </li>
                );
              })}
            </ol>
          </section>

          <section className="side-card">
            <h3>
              作答记录 <small>{session.turns.length} 轮</small>
            </h3>
            {session.turns.length === 0 ? (
              <p className="side-empty">还没有作答记录，先回答当前问题吧。</p>
            ) : (
              <>
                <ol className="turn-mini-list">
                  {session.turns.map((turn) => (
                    <li key={turn.id}>
                      <div>
                        <span className="mini-tag">{turn.kind === 'follow_up' ? '追问' : '主问题'}</span>
                        <span>{Math.round(turn.durationSec)}s</span>
                      </div>
                      <p>
                        {turn.transcript.slice(0, 60)}
                        {turn.transcript.length > 60 ? '…' : ''}
                      </p>
                    </li>
                  ))}
                </ol>
                <button
                  type="button"
                  className="btn btn-ghost btn-small retry-turn-btn"
                  onClick={() => void handleRetryLast()}
                  disabled={busy || retrying || recording || finalizing || asrFinishing}
                >
                  {retrying ? '正在回退…' : '重答最后一轮'}
                </button>
              </>
            )}
          </section>

          <section className="side-card side-note">
            <h3>演练规则</h3>
            <p>
              每个主问题最多追问 1 次；全部作答结束后由评委统一评分。文档、录音与评分只保存在{STATIC_MODE ? '当前浏览器' : '本机'}。
            </p>
          </section>
        </aside>
      </div>
    </div>
  );
}
