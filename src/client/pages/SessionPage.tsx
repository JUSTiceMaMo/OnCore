import { useEffect, useMemo, useRef, useState } from 'react';
import { Link, useNavigate, useParams } from 'react-router-dom';
import type { PendingQuestion, SessionRecord } from '../../shared/types';
import { api, ApiError } from '../api';
import { analyzeRecordedAudio } from '../audioAnalysis';
import { FlowDiagram } from '../components/FlowDiagram';
import { formatClock, formatSessionTitle } from '../utils';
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

const WAVE_BARS = [
  18, 34, 52, 68, 44, 76, 90, 58, 36, 72, 96, 80, 50, 32, 60, 86, 70, 46, 92, 74, 40, 28, 54, 82, 66,
  38, 48, 76, 58, 34, 62, 88, 70, 42, 30, 52, 80, 60, 36, 50, 84, 66, 40, 26, 48, 72, 56, 32,
];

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
        <p>正在加载演练…</p>
      </div>
    );
  }

  if (error && !session) {
    return (
      <div className="empty-state editorial-panel">
        <div className="empty-state-body">
          <p className="eyebrow">无法打开</p>
          <h1>无法加载该演练</h1>
          <p>{error}</p>
          <Link className="btn btn-primary" to="/">
            回到首页
          </Link>
        </div>
      </div>
    );
  }

  if (!session) return null;

  if (session.status === 'finished') {
    const score = session.report?.overallScore;
    return (
      <div className="empty-state editorial-panel">
        <div className="empty-state-body">
          <p className="eyebrow">演练已结束</p>
          <h1>该演练已结束</h1>
          <p>
            {formatSessionTitle(session.title)}
            {typeof score === 'number' ? `，综合得分 ${Math.round(score)}` : ''}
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
      </div>
    );
  }

  const isFollowUp = pending?.kind === 'follow_up';

  return (
    <div className="session-page">
      <header className="session-head">
        <div className="session-heading">
          <Link to="/" className="back-link">
            ← 返回首页
          </Link>
          <p className="view-kicker">演练工作台 / 逐题作答</p>
          <h1>{formatSessionTitle(session.title)}</h1>
          <p className="session-sub sub-list">
            <span>场景：{session.scenarioName}</span>
            <span>评委：{session.meta.personaRole}</span>
            <span>材料：{session.documentName}</span>
          </p>
        </div>
        <div className="session-head-right">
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
      </header>

      {(session.meta.plannerWarning || error) && (
        <div className="session-alerts">
          {session.meta.plannerWarning && (
            <div className="alert alert-warn">问题树生成提示：{session.meta.plannerWarning}</div>
          )}
          {error && <div className="alert alert-error">{error}</div>}
        </div>
      )}

      <div className="workspace">
        <aside className="col col-left" aria-label="问题大纲与来源">
          <div className="col-head">
            <h2>01 / 问题大纲</h2>
            <span className="head-count">共 {session.plan.length} 题</span>
          </div>

          <ol className="chapter-list">
            {session.plan.map((question, index) => {
              const answered = session.turns.some((turn) => turn.planQuestionId === question.id);
              const current = pending?.planQuestionId === question.id;
              const stateClass = current ? 'state-current' : answered ? 'state-done' : 'state-pending';
              return (
                <li key={question.id}>
                  <div className={`chapter ${current ? 'is-active' : ''}`}>
                    <span className="chapter-title">
                      <span className="chapter-no">{String(index + 1).padStart(2, '0')} /</span> {question.focus || `问题 ${index + 1}`}
                    </span>
                    <span className={`chapter-state ${stateClass}`}>
                      {current
                        ? isFollowUp
                          ? '追问中'
                          : '当前问题'
                        : answered
                          ? '已回答'
                          : '待提问'}
                    </span>
                    <span className="chapter-folio">{answered ? '✓' : String(index + 1).padStart(2, '0')}</span>
                  </div>
                </li>
              );
            })}
          </ol>

          <div className="source-block">
            <div className="source-label">唯一知识源</div>
            <div className="source-file">{session.documentName}</div>
            <div>场景：{session.scenarioName}</div>
            <div>评委：{session.meta.personaRole}</div>
            <div className="source-legend">
              <span className="lg-done">✓ 已回答</span>
              <span className="lg-current">● 当前</span>
              <span>○ 待提问</span>
            </div>
          </div>
        </aside>

        <main className="col col-center">
          <div className="col-head">
            <h2>02 / 逐题作答</h2>
            <span className="head-meta">{pending ? `第 ${session.turns.length + 1} 轮` : '全部完成'}</span>
          </div>

          {pending ? (
            <>
              <section className="question-frame" ref={questionCardRef} aria-label="当前问题">
                <span className="q-bracket q-bracket-l" aria-hidden="true"></span>
                <span className="q-bracket q-bracket-r" aria-hidden="true"></span>
                <div className="question-label">
                  <span className="q-kicker">评委提问</span>
                  <span className={`q-kind ${isFollowUp ? 'is-followup' : ''}`}>
                    {isFollowUp ? '追问' : '主问题'}
                  </span>
                  {pending.focus && <span className="q-focus">{pending.focus}</span>}
                  <span className="q-progress">剩余 {remainingMain} 个主问题</span>
                </div>
                <p className="question-text">{pending.text}</p>
                <div className="question-foot">
                  <span>
                    {pending.expectedPoints.length > 0
                      ? `要点提示：${pending.expectedPoints.length} 项`
                      : '开放作答'}
                  </span>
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

              <section
                className={`wave-stage ${recording ? 'is-live' : 'is-paused'}`}
                aria-label="录音控制"
              >
                <svg className="wave-svg" viewBox="0 0 600 140" preserveAspectRatio="none" aria-hidden="true">
                  {WAVE_BARS.map((height, index) => (
                    <rect
                      key={index}
                      className={`wave-bar ${index % 8 === 3 ? 'is-accent' : ''}`}
                      x={index * 12.5 + 2}
                      y={70 - height / 2}
                      width="5"
                      height={height}
                      rx="1"
                      style={{ animationDelay: `${(index % 7) * 0.09}s` }}
                    />
                  ))}
                </svg>
                <span className="wave-label wave-label--tl">录音控制 / 本机</span>
                <span className="wave-label wave-label--tr">
                  {recording ? '正在录音' : finalizing || asrFinishing ? '正在处理录音' : '待机'}
                </span>
                <span className="wave-label wave-label--bl">{formatClock(recording ? recordSec : 0)}</span>
                <span className="wave-label wave-label--br">空格键：开始 / 结束</span>
                <div className="wave-core">
                  <span className="ring ring-1" aria-hidden="true"></span>
                  <span className="ring ring-2" aria-hidden="true"></span>
                  <span className="ring ring-3" aria-hidden="true"></span>
                  <button
                    type="button"
                    className={`record-btn ${recording ? '' : 'is-paused'}`}
                    onClick={toggleRecording}
                    aria-pressed={recording}
                    aria-label={recording ? '结束说话' : '开始说话'}
                    disabled={busy || finalizing || asrFinishing}
                  >
                    <span className="rec-state">
                      <span className="rec-dot" aria-hidden="true">●</span>{' '}
                      {recording ? '正在录音' : finalizing || asrFinishing ? '正在处理录音' : '开始说话'}
                    </span>
                    <span className="rec-time">
                      {recording ? formatClock(recordSec) : audioBlob ? `${lastDuration.toFixed(1)} 秒` : formatClock(recordSec)}
                    </span>
                  </button>
                </div>
              </section>

              <section className="transcript-block" aria-label="回答转写">
                <div className="transcript-topline">
                  <span>你的回答 / 实时转写</span>
                  <span>
                    {recording
                      ? `正在聆听 ${formatClock(recordSec)}`
                      : finalizing || asrFinishing
                        ? '正在整理录音…'
                        : audioBlob
                          ? `已录制 ${lastDuration.toFixed(1)} 秒音频`
                          : `${transcript.trim().length} 字，可直接输入`}
                  </span>
                </div>
                <div className="transcript-corners">
                  <textarea
                    className="answer-input"
                    value={transcript}
                    rows={7}
                    aria-label="回答内容"
                    placeholder="点击「开始说话」录音，再次点击结束；转写实时显示，可直接编辑文字。"
                    onChange={(event) => setTranscript(event.target.value)}
                    disabled={recording || busy || finalizing || asrFinishing}
                  />
                </div>
              </section>

              {recordError && <div className="alert alert-error">{recordError}</div>}

              <div className="talk-meta">
                <span>操作：点击圆钮或按空格键开始 / 结束录音</span>
                <span>保存：录音随回答保存 → 本机分析语速 / 停顿 / 音量稳定性</span>
                <span>
                  {asrSupported
                    ? '转写：Web Speech API（推荐 Chrome / Edge；靠近麦克风、降低环境噪音）'
                    : '转写：当前浏览器不支持，改用文本输入'}
                </span>
                {asrWarning && <span className="warn-text">{asrWarning}</span>}
              </div>

              <div className="stage-actions">
                <span className="local-note">
                  本地处理：<span>录音只保存在{STATIC_MODE ? '当前浏览器' : '本机'}</span>
                </span>
                <div className="action-buttons">
                  <button
                    type="button"
                    className="btn btn-primary"
                    onClick={() => void handleSubmit()}
                    disabled={busy || recording || finalizing || asrFinishing || !transcript.trim()}
                  >
                    {analyzing ? '正在分析录音…' : busy ? '正在分析回答…' : '提交回答'}
                  </button>
                </div>
              </div>
            </>
          ) : (
            <section className="completion-card">
              <p className="eyebrow">演练完成</p>
              <h2>所有问题已回答完毕</h2>
              <p className="completion-meta">已完成 {session.turns.length} 轮作答。</p>
              <FlowDiagram
                compact
                label="完成后流程"
                steps={[
                  { label: '全部作答完成' },
                  { label: '生成多维评价报告', detail: '内容 / 结构 / 逻辑 / 表达 / 临场应对' },
                  { label: '回看时间轴', detail: '逐轮问答与录音' },
                ]}
              />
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
                  返回首页
                </Link>
              </div>
            </section>
          )}
        </main>

        <aside className="col col-right" aria-label="演练状态与作答记录">
          <div className="col-head">
            <h2>03 / 演练记录</h2>
            <span className="head-meta">{session.turns.length} 轮作答</span>
          </div>

          <div className="side-panel">
            <div className="eval-grid" aria-label="现场概览">
              <div className="eval-card">
                <span className="eval-label">已作答</span>
                <span className="eval-value">
                  {session.turns.length}
                  <small>轮</small>
                </span>
                <span className="eval-tag">共 {session.plan.length} 题</span>
              </div>
              <div className="eval-card">
                <span className="eval-label">剩余主问题</span>
                <span className="eval-value">
                  {remainingMain}
                  <small>题</small>
                </span>
                <span className={`eval-tag ${remainingMain > 0 ? 'is-warn' : ''}`}>
                  {remainingMain > 0 ? '待完成' : '已答完'}
                </span>
              </div>
              <div className="eval-card">
                <span className="eval-label">已用时</span>
                <span className="eval-value">{formatClock(elapsed)}</span>
                <span className="eval-tag">本次演练</span>
              </div>
            </div>

            <div className="marginalia">
              <svg className="margin-arrow proof-margin" viewBox="0 0 78 62" fill="none" aria-hidden="true">
                <path
                  d="M0 47 C 20 47, 22 16, 50 19"
                  stroke="currentColor"
                  strokeWidth="1.15"
                  strokeDasharray="3 3"
                />
                <path
                  d="M44 13l7 6-8 4"
                  stroke="currentColor"
                  strokeWidth="1.15"
                  strokeLinecap="round"
                  strokeLinejoin="round"
                />
                <path
                  d="M0 53 C 17 53, 22 44, 35 43"
                  stroke="currentColor"
                  strokeWidth="1.15"
                  strokeDasharray="3 3"
                />
              </svg>
              <div className="follow-label">
                {pending ? (isFollowUp ? '当前追问 / 评委' : '当前问题 / 评委') : '本轮完成'}
              </div>
              <p className="follow-text">
                {pending ? pending.focus || pending.text : '所有主问题已回答，可生成评价报告。'}
              </p>
              <div className="note-box">
                <div className="note-flow">
                  <span>主问题</span>
                  <i aria-hidden="true">→</i>
                  <span>追问 ≤1 次</span>
                  <i aria-hidden="true">→</i>
                  <span>统一评分</span>
                  <i aria-hidden="true">→</i>
                  <span>评价报告</span>
                </div>
                <p className="fact-line">
                  存储：文档 / 录音 / 评分 → {STATIC_MODE ? '当前浏览器' : '本机'}
                </p>
              </div>
            </div>

            <div className="side-section">
              <h3 className="side-heading">
                作答记录 <small>{session.turns.length} 轮</small>
              </h3>
              {session.turns.length === 0 ? (
                <p className="side-empty">暂无作答记录。提交当前问题后，将在此按轮次列出。</p>
              ) : (
                <>
                  <ol className="turn-mini-list">
                    {session.turns.map((turn, index) => (
                      <li key={turn.id} className="plan-item">
                        <span className="plan-no">{String(index + 1).padStart(2, '0')}</span>
                        <div>
                          <div className="plan-title">
                            <span className="mini-tag">{turn.kind === 'follow_up' ? '追问' : '主问题'}</span>{' '}
                            <span className="turn-duration">{Math.round(turn.durationSec)}s</span>
                          </div>
                          <p className="plan-detail">
                            {turn.transcript.slice(0, 60)}
                            {turn.transcript.length > 60 ? '…' : ''}
                          </p>
                        </div>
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
            </div>
          </div>
        </aside>
      </div>
    </div>
  );
}
