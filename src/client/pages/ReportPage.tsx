import { useEffect, useState, type ReactNode } from 'react';
import { Link, useNavigate, useParams } from 'react-router-dom';
import type {
  AudioAggregateMetrics,
  DimensionResult,
  FillerSpan,
  ObjectiveMetrics,
  PracticeSuggestion,
  SessionRecord,
  SpeechTargets,
  TrendPoint,
  TurnAudioAnalysis,
  TurnDeliveryMetrics,
  TurnEvaluation,
} from '../../shared/types';
import {
  DEFAULT_SPEECH_TARGETS,
  FILLER_CATEGORY_LABEL,
  countSpeechUnits,
  scanFillers,
} from '../../shared/speech';
import { api } from '../api';
import { FlowDiagram } from '../components/FlowDiagram';
import { Reveal } from '../components/Reveal';
import { defaultSessionTitle, formatClock, formatDateTime, formatSessionTitle, scoreTone } from '../utils';

type StatusTone = 'good' | 'mid' | 'low' | 'neutral';

const FILLER_CATEGORIES = ['hesitation', 'transition', 'phrase'] as const;

const PRACTICE_METRIC_LABEL: Record<string, string> = {
  rate: '语速',
  pause: '停顿',
  volume: '音量稳定性',
  filler: '口头禅',
  length: '回答展开',
  intonation: '语调（实验）',
  general: '综合',
};

function clamp(value: number, min: number, max: number): number {
  return Math.max(min, Math.min(max, value));
}

function rateStatus(rate: number, targets: SpeechTargets): { label: string; tone: StatusTone } {
  if (rate <= 0) return { label: '暂无数据', tone: 'neutral' };
  const band = Math.max(20, targets.speechRateMax - targets.speechRateMin);
  if (rate >= targets.speechRateMin && rate <= targets.speechRateMax) {
    return { label: '节奏合适', tone: 'good' };
  }
  const outside = rate < targets.speechRateMin ? '偏慢' : '偏快';
  if (rate >= targets.speechRateMin - band * 0.7 && rate <= targets.speechRateMax + band * 0.7) {
    return { label: `略${outside}`, tone: 'mid' };
  }
  return { label: `明显${outside}`, tone: 'low' };
}

function pauseStatus(audio: AudioAggregateMetrics | undefined, targets: SpeechTargets): { label: string; tone: StatusTone } {
  if (!audio) return { label: '暂无数据', tone: 'neutral' };
  if (audio.pauseCount === 0) return { label: '停顿控制良好', tone: 'good' };
  const worst = Math.max(
    audio.longestPauseSec / targets.pauseMaxSec,
    audio.pauseRatio / targets.pauseRatioMaxPct,
  );
  if (worst <= 1) return { label: '停顿控制良好', tone: 'good' };
  if (worst <= 1.5) return { label: '偶有长停顿', tone: 'mid' };
  return { label: '停顿偏长', tone: 'low' };
}

function volumeStatus(audio: AudioAggregateMetrics | undefined, targets: SpeechTargets): { label: string; tone: StatusTone } {
  if (!audio) return { label: '暂无数据', tone: 'neutral' };
  const worst = Math.max(
    audio.volumeStdDb / targets.volumeStdMaxDb,
    audio.volumeRangeDb / targets.volumeRangeMaxDb,
  );
  if (worst <= 1) return { label: '相对稳定', tone: 'good' };
  if (worst <= 1.4) return { label: '略有波动', tone: 'mid' };
  return { label: '波动偏大', tone: 'low' };
}

function fillerStatus(ratio: number, targets: SpeechTargets): { label: string; tone: StatusTone } {
  const max = targets.fillerRatioMaxPer100;
  if (ratio <= max * 0.33) return { label: '控制很好', tone: 'good' };
  if (ratio <= max) return { label: '控制良好', tone: 'good' };
  if (ratio <= max * 2) return { label: '略偏多', tone: 'mid' };
  return { label: '偏多', tone: 'low' };
}

function intonationStatus(
  audio: AudioAggregateMetrics | undefined,
  targets: SpeechTargets,
): { label: string; tone: StatusTone } {
  if (!audio?.intonation) return { label: '暂无数据', tone: 'neutral' };
  return audio.intonation.pitchStdSemitones >= targets.pitchStdMinSemitones
    ? { label: '起伏自然', tone: 'good' }
    : { label: '起伏偏平', tone: 'mid' };
}

function scoreVerdict(score: number): string {
  if (score >= 85) return '分段 85–100：各维度稳定，可用于正式汇报。';
  if (score >= 70) return '分段 70–84：整体达标，优先改进最低分维度。';
  if (score >= 60) return '分段 60–69：基本达标，重点完善结构与证据。';
  return '分段 0–59：未达标，按优先改进项完成下一轮演练。';
}

function ScoreNumber({ value }: { value: number }) {
  const target = Math.round(value);
  const [shown, setShown] = useState(target);

  useEffect(() => {
    const reduceMotion =
      typeof window.matchMedia === 'function' && window.matchMedia('(prefers-reduced-motion: reduce)').matches;
    if (reduceMotion) {
      setShown(target);
      return;
    }
    let frame = 0;
    const startedAt = performance.now();
    const tick = (now: number) => {
      const progress = Math.min(1, (now - startedAt) / 900);
      const eased = 1 - Math.pow(1 - progress, 3);
      setShown(Math.round(target * eased));
      if (progress < 1) frame = window.requestAnimationFrame(tick);
    };
    setShown(0);
    frame = window.requestAnimationFrame(tick);
    return () => window.cancelAnimationFrame(frame);
  }, [target]);

  return <strong className="score-num">{shown}</strong>;
}

function DimensionCard({
  dimension,
  index,
  turnNumberById,
}: {
  dimension: DimensionResult;
  index: number;
  turnNumberById: Map<string, number>;
}) {
  const tone = scoreTone(dimension.normalized);
  return (
    <article className={`dim-row tone-${tone} ${tone === 'low' ? 'is-low' : ''}`}>
      <span className="dim-no">{String(index + 1).padStart(2, '0')}</span>
      <div>
        <div className="dim-head">
          <h3 className="dim-name">{dimension.name}</h3>
          <span className="dim-en">
            权重 {Math.round(dimension.weight * 100)}%，折算 {Math.round(dimension.normalized)} / 100
          </span>
          <span className="dim-score">
            {dimension.score.toFixed(1)}
            <small> / {dimension.max}</small>
          </span>
        </div>
        <div className="dim-track" aria-hidden="true">
          <span
            className="dim-fill"
            style={{ width: `${Math.max(0, Math.min(100, dimension.normalized))}%` }}
          />
        </div>
        <p className="dim-comment">{dimension.comment}</p>
        {dimension.evidence.length > 0 && (
          <div className="dim-evidence">
            {dimension.evidence.map((item, evidenceIndex) => {
              const turnNo = turnNumberById.get(item.turnId);
              return (
                <p key={`${item.turnId}-${evidenceIndex}`} className="dim-quote">
                  “{item.quote}”
                  {turnNo !== undefined && <span className="dim-quote-meta">第 {turnNo} 轮</span>}
                </p>
              );
            })}
          </div>
        )}
      </div>
    </article>
  );
}

function DeliveryCard(props: {
  label: string;
  status: { label: string; tone: StatusTone };
  value: string;
  unit?: string;
  target: string;
  children: ReactNode;
}) {
  const { label, status, value, unit, target, children } = props;
  return (
    <article className={`delivery-card tone-${status.tone}`}>
      <div className="delivery-head">
        <span className="delivery-label">{label}</span>
        <span className={`metric-badge tone-${status.tone}`}>{status.label}</span>
      </div>
      <div className="delivery-value">
        <strong>{value}</strong>
        {unit && <span>{unit}</span>}
      </div>
      <p className="delivery-target">{target}</p>
      <div className="delivery-detail">{children}</div>
    </article>
  );
}

function DeliveryCards({ metrics, targets }: { metrics: ObjectiveMetrics; targets: SpeechTargets }) {
  const audio = metrics.audio;
  const rate = metrics.speechRateCharsPerMin;
  const rateState = rateStatus(rate, targets);
  const pauseState = pauseStatus(audio, targets);
  const volumeState = volumeStatus(audio, targets);
  const fillerState = fillerStatus(metrics.fillerRatio, targets);
  const intonation = audio?.intonation ?? null;
  const intonationState = intonationStatus(audio, targets);
  const topFillers = Object.entries(metrics.fillerWords ?? {})
    .sort((a, b) => b[1] - a[1])
    .slice(0, 5);

  return (
    <div className="delivery-grid">
      <DeliveryCard
        label="有效语速"
        status={rateState}
        value={rate > 0 ? String(Math.round(rate)) : '—'}
        unit={rate > 0 ? '字/分钟' : undefined}
        target={`参考 ${targets.speechRateMin}–${targets.speechRateMax} 字/分钟`}
      >
        <ul className="metric-facts">
          {audio ? (
            <>
              <li>口径：有效字数 ÷ 有效发声 {audio.activeSpeechSec} 秒（已剔除停顿）</li>
              <li>
                录音总长 {audio.totalAudioDurationSec} 秒，发声占比 {audio.speechRatio}%
              </li>
            </>
          ) : rate > 0 ? (
            <li>口径：按总作答时长估算（无音频分析数据，仅供参考）</li>
          ) : (
            <li>状态：无可用录音，无法计算有效语速</li>
          )}
        </ul>
      </DeliveryCard>

      <DeliveryCard
        label="停顿"
        status={pauseState}
        value={audio ? String(audio.pauseCount) : '—'}
        unit={audio ? '次内部停顿' : undefined}
        target={`参考 最长 ≤${targets.pauseMaxSec} 秒、占比 ≤${targets.pauseRatioMaxPct}%`}
      >
        {audio ? (
          <ul className="metric-facts">
            <li>最长停顿 {audio.longestPauseSec.toFixed(2)} 秒</li>
            <li>停顿占比 {audio.pauseRatio}%（仅统计 ≥0.5 秒的内部停顿）</li>
          </ul>
        ) : (
          <ul className="metric-facts">
            <li>状态：无音频分析数据（文字作答或旧录音未分析）</li>
          </ul>
        )}
      </DeliveryCard>

      <DeliveryCard
        label="音量稳定性"
        status={volumeState}
        value={audio ? audio.volumeStdDb.toFixed(1) : '—'}
        unit={audio ? 'dB 波动标准差' : undefined}
        target={`参考 ≤${targets.volumeStdMaxDb} dB 标准差 / ≤${targets.volumeRangeMaxDb} dB 跨度`}
      >
        {audio ? (
          <ul className="metric-facts">
            <li>P10–P90 跨度 {audio.volumeRangeDb.toFixed(1)} dB</li>
            <li>口径：本次录音内相对波动；不评价绝对音量</li>
          </ul>
        ) : (
          <ul className="metric-facts">
            <li>状态：无录音数据；指标仅表示录音内相对变化</li>
          </ul>
        )}
      </DeliveryCard>

      <DeliveryCard
        label="口头禅"
        status={fillerState}
        value={String(metrics.fillerCount)}
        unit="次"
        target={`参考 ≤${targets.fillerRatioMaxPer100} 次/百字（按有效字数计）`}
      >
        <ul className="metric-facts">
          <li>密度：约 {metrics.fillerRatio.toFixed(1)} 次/百字</li>
          <li>定位：时间轴按轮次高亮，可逐条回听</li>
        </ul>
        {topFillers.length > 0 ? (
          <div className="filler-breakdown">
            {topFillers.map(([word, count]) => (
              <span key={word} className="filler-chip">
                {word} <em>×{count}</em>
              </span>
            ))}
          </div>
        ) : (
          <p className="delivery-muted">未检测到常见口头禅。</p>
        )}
      </DeliveryCard>

      <DeliveryCard
        label="语调（实验性）"
        status={intonationState}
        value={intonation ? intonation.pitchStdSemitones.toFixed(2) : '—'}
        unit={intonation ? '半音标准差' : undefined}
        target={`参考 ≥${targets.pitchStdMinSemitones} 半音；实验性指标，不计入评分`}
      >
        {intonation ? (
          <ul className="metric-facts">
            <li>
              P10–P90 起伏 {intonation.pitchRangeSemitones.toFixed(2)} 半音，平均基频 {intonation.meanPitchHz} Hz
            </li>
            <li>有声帧占比 {Math.round(intonation.voicedRatio * 100)}%</li>
          </ul>
        ) : (
          <ul className="metric-facts">
            <li>
              {audio
                ? '状态：稳定有声片段不足，无法估计语调'
                : '状态：无音频分析数据（实验性指标，不计入评分）'}
            </li>
          </ul>
        )}
      </DeliveryCard>
    </div>
  );
}

function HighlightedTranscript({ text, spans }: { text: string; spans: FillerSpan[] }) {
  const validSpans = [...spans]
    .filter((span) => span.start >= 0 && span.end <= text.length && span.end > span.start)
    .sort((a, b) => a.start - b.start);
  if (validSpans.length === 0) return <>{text}</>;

  const nodes: ReactNode[] = [];
  let cursor = 0;
  for (const span of validSpans) {
    if (span.start < cursor) continue;
    if (span.start > cursor) nodes.push(text.slice(cursor, span.start));
    nodes.push(
      <mark
        key={`${span.start}-${span.end}`}
        className={`filler-mark filler-${span.category}`}
        title={`${FILLER_CATEGORY_LABEL[span.category]}：${span.word}`}
      >
        {text.slice(span.start, span.end)}
      </mark>,
    );
    cursor = span.end;
  }
  if (cursor < text.length) nodes.push(text.slice(cursor));
  return <>{nodes}</>;
}

function TurnAudio({ sessionId, file }: { sessionId: string; file: string }) {
  const [src, setSrc] = useState('');
  const [failed, setFailed] = useState(false);

  useEffect(() => {
    let alive = true;
    setSrc('');
    setFailed(false);
    api
      .getAudioSource(sessionId, file)
      .then((url) => {
        if (alive) setSrc(url);
      })
      .catch(() => {
        if (alive) setFailed(true);
      });
    return () => {
      alive = false;
    };
  }, [sessionId, file]);

  if (failed) return <p className="no-audio">录音加载失败，仅保留文字转写。</p>;
  if (!src) return <p className="no-audio">正在加载录音…</p>;
  return <audio className="turn-audio" controls preload="none" src={src} />;
}

function turnRateTone(rate: number, targets: SpeechTargets): StatusTone {
  return rateStatus(rate, targets).tone;
}

function turnFillerTone(ratio: number, targets: SpeechTargets): StatusTone {
  return fillerStatus(ratio, targets).tone;
}

function turnPauseTone(audio: TurnAudioAnalysis, targets: SpeechTargets): StatusTone {
  if (audio.pauseCount === 0) return 'good';
  const worst = Math.max(
    audio.longestPauseSec / targets.pauseMaxSec,
    audio.pauseRatio / targets.pauseRatioMaxPct,
  );
  if (worst <= 1) return 'good';
  if (worst <= 1.5) return 'mid';
  return 'low';
}

function turnVolumeTone(audio: TurnAudioAnalysis, targets: SpeechTargets): StatusTone {
  const worst = Math.max(
    audio.volumeStdDb / targets.volumeStdMaxDb,
    audio.volumeRangeDb / targets.volumeRangeMaxDb,
  );
  if (worst <= 1) return 'good';
  if (worst <= 1.4) return 'mid';
  return 'low';
}

function TurnMetricChips(props: {
  turnId: string;
  transcript: string;
  durationSec: number;
  stored?: TurnDeliveryMetrics;
  fallbackAnalysis?: TurnAudioAnalysis;
  hasAudioFile: boolean;
  targets: SpeechTargets;
}) {
  const { turnId, transcript, durationSec, stored, fallbackAnalysis, hasAudioFile, targets } = props;
  const scan = stored ? null : scanFillers(transcript);
  const speechUnits = stored?.speechUnits ?? countSpeechUnits(transcript);
  const fillerCount = stored?.fillerCount ?? scan?.count ?? 0;
  const fillerRatio =
    stored?.fillerRatio ?? (speechUnits > 0 ? Math.round((fillerCount / speechUnits) * 1000) / 10 : 0);
  let rate = stored?.speechRateCharsPerMin;
  if (rate === undefined) {
    rate = durationSec >= 0.8 && speechUnits >= 8 ? Math.round((speechUnits / durationSec) * 60) : 0;
  }
  const analysis = stored?.audio ?? fallbackAnalysis;
  const rateWithPauses = stored?.speechRateWithPausesCharsPerMin;

  return (
    <div className="turn-metrics" aria-label={`第 ${turnId} 轮交付指标`}>
      <span className={`metric-chip tone-${turnRateTone(rate, targets)}`}>
        有效语速 {rate > 0 ? `${rate} 字/分` : '—'}
      </span>
      <span className={`metric-chip tone-${turnFillerTone(fillerRatio, targets)}`}>
        口头禅 {fillerCount} 次（{fillerRatio.toFixed(1)}/百字）
      </span>
      {analysis ? (
        <>
          <span className={`metric-chip tone-${turnPauseTone(analysis, targets)}`}>
            停顿 {analysis.pauseCount} 次，最长 {analysis.longestPauseSec.toFixed(2)}s
          </span>
          <span className={`metric-chip tone-${turnVolumeTone(analysis, targets)}`}>
            音量波动 {analysis.volumeStdDb.toFixed(1)} dB
          </span>
          <span className="metric-chip tone-neutral">
            有效发声 {analysis.activeSpeechSec.toFixed(1)}s / {analysis.durationSec.toFixed(1)}s
          </span>
          {analysis.intonation && (
            <span className="metric-chip tone-neutral">
              语调 {analysis.intonation.pitchStdSemitones.toFixed(2)} 半音（实验）
            </span>
          )}
        </>
      ) : (
        <span className="metric-chip tone-neutral">
          {hasAudioFile ? '旧录音未分析' : '文字作答'}
        </span>
      )}
      {rate > 0 && rateWithPauses !== undefined && rateWithPauses > 0 && rateWithPauses !== rate && (
        <span className="metric-chip tone-neutral">含停顿语速 {rateWithPauses} 字/分</span>
      )}
    </div>
  );
}

function PracticePlan({ plan }: { plan?: PracticeSuggestion[] }) {
  if (!plan || plan.length === 0) {
    return (
      <div className="empty-inline">
        <strong>暂无可生成的练习建议</strong>
        <span>旧报告未包含练习建议；可参考上方“优先改进项”完成下一轮演练。</span>
      </div>
    );
  }
  return (
    <div className="practice-grid">
      {plan.map((item, index) => (
        <article key={item.id} className="practice-card">
          <div className="practice-card-head">
            <span className="practice-index">{String(index + 1).padStart(2, '0')}</span>
            <span className="practice-tag">{PRACTICE_METRIC_LABEL[item.metric] ?? item.metric}</span>
          </div>
          <h3>{item.title}</h3>
          <p>{item.detail}</p>
        </article>
      ))}
    </div>
  );
}

function formatShortDate(value: string): string {
  const date = new Date(value);
  if (Number.isNaN(date.getTime())) return '—';
  return `${String(date.getMonth() + 1).padStart(2, '0')}-${String(date.getDate()).padStart(2, '0')}`;
}

function formatTrendDate(value: string): string {
  const date = new Date(value);
  if (Number.isNaN(date.getTime())) return '—';
  return `${formatShortDate(value)} ${String(date.getHours()).padStart(2, '0')}:${String(date.getMinutes()).padStart(2, '0')}`;
}

interface DeltaItem {
  label: string;
  delta: number;
  unit: string;
  mode: 'higher' | 'lower' | 'neutral';
  digits: number;
}

function buildDeltas(previous: TrendPoint, current: TrendPoint): DeltaItem[] {
  const items: DeltaItem[] = [];
  const add = (
    label: string,
    before: number | null,
    after: number | null,
    unit: string,
    mode: DeltaItem['mode'],
    digits: number,
  ) => {
    if (typeof before !== 'number' || typeof after !== 'number') return;
    items.push({ label, delta: after - before, unit, mode, digits });
  };
  add('综合得分', previous.overallScore, current.overallScore, '分', 'higher', 1);
  if (previous.speechRateCharsPerMin > 0 && current.speechRateCharsPerMin > 0) {
    add('有效语速', previous.speechRateCharsPerMin, current.speechRateCharsPerMin, '字/分', 'neutral', 0);
  }
  add('口头禅', previous.fillerRatio, current.fillerRatio, '次/百字', 'lower', 1);
  add('最长停顿', previous.longestPauseSec, current.longestPauseSec, '秒', 'lower', 2);
  add('音量波动', previous.volumeStdDb, current.volumeStdDb, 'dB', 'lower', 1);
  add('语调起伏（实验）', previous.pitchStdSemitones, current.pitchStdSemitones, '半音', 'neutral', 2);
  return items;
}

function TrendChart({ points }: { points: TrendPoint[] }) {
  const width = 560;
  const height = 160;
  const padX = 32;
  const padTop = 26;
  const padBottom = 30;
  const innerW = width - padX * 2;
  const innerH = height - padTop - padBottom;
  const step = Math.max(1, points.length - 1);
  const coords = points.map((point, index) => ({
    x: padX + (index / step) * innerW,
    y: padTop + (1 - clamp(point.overallScore, 0, 100) / 100) * innerH,
    point,
  }));

  return (
    <svg
      viewBox={`0 0 ${width} ${height}`}
      role="img"
      aria-label={`综合得分趋势：${points.map((point) => Math.round(point.overallScore)).join('、')} 分`}
    >
      {[0, 50, 100].map((value) => {
        const y = padTop + (1 - value / 100) * innerH;
        return (
          <g key={value}>
            <line x1={padX} x2={width - padX} y1={y} y2={y} className="trend-grid-line" />
            <text x={padX - 8} y={y + 4} textAnchor="end" className="trend-axis-label">
              {value}
            </text>
          </g>
        );
      })}
      <polyline
        points={coords.map((coord) => `${coord.x.toFixed(1)},${coord.y.toFixed(1)}`).join(' ')}
        className="trend-line"
        pathLength={1}
      />
      {coords.map((coord, index) => (
        <g key={coord.point.sessionId}>
          <circle
            cx={coord.x}
            cy={coord.y}
            r={index === coords.length - 1 ? 5 : 4}
            className={index === coords.length - 1 ? 'trend-dot is-current' : 'trend-dot'}
          />
          <text x={coord.x} y={coord.y - 11} textAnchor="middle" className="trend-point-label">
            {Math.round(coord.point.overallScore)}
          </text>
          <text x={coord.x} y={height - 9} textAnchor="middle" className="trend-axis-label">
            {formatShortDate(coord.point.endedAt)}
          </text>
        </g>
      ))}
    </svg>
  );
}

function TrendsSection({ trends, sectionNo = '05' }: { trends: TrendPoint[]; sectionNo?: string }) {
  const points = [...trends].sort((a, b) => a.endedAt.localeCompare(b.endedAt));
  const current = points[points.length - 1];
  const previous = points.length > 1 ? points[points.length - 2] : null;
  const deltas = previous && current ? buildDeltas(previous, current) : [];

  return (
    <Reveal as="section" className="report-section" id="trends">
      <div className="section-bar">
        <span className="section-bar-main">
          <span className="section-no">{sectionNo} /</span>
          <span className="section-bar-title">
            历史趋势 <em>同一文档 + 同一场景的最近演练（最多 6 次）</em>
          </span>
        </span>
        <span className="section-bar-meta">声学指标仅统计带音频分析的场次</span>
      </div>
      {points.length <= 1 ? (
        <div className="trend-panel trend-empty">
          <strong>当前为该文档 + 场景的首个统计点</strong>
          <FlowDiagram
            compact
            label="趋势生成条件"
            className="section-flow"
            steps={[
              { label: '当前得分', detail: `${Math.round(current.overallScore)} 分` },
              { label: '同文档 + 同场景再练一次' },
              { label: '显示趋势', detail: '得分 / 语速 / 停顿 / 音量 / 口头禅' },
            ]}
          />
        </div>
      ) : (
        <div className="trend-panel">
          <div className="trend-summary">
            <div className="trend-chart">
              <TrendChart points={points} />
            </div>
            <div className="trend-deltas">
              <h3>本次相比上一次</h3>
              {deltas.length > 0 ? (
                <div className="delta-grid">
                  {deltas.map((item) => {
                    const threshold = 0.5 * 10 ** -item.digits;
                    const flat = Math.abs(item.delta) < threshold;
                    const tone: StatusTone = flat
                      ? 'neutral'
                      : item.mode === 'neutral'
                        ? 'neutral'
                        : (item.mode === 'higher' && item.delta > 0) ||
                            (item.mode === 'lower' && item.delta < 0)
                          ? 'good'
                          : 'low';
                    const arrow = flat ? '→' : item.delta > 0 ? '↑' : '↓';
                    const valueText = flat
                      ? '持平'
                      : `${item.delta > 0 ? '+' : ''}${item.delta.toFixed(item.digits)} ${item.unit}`;
                    return (
                      <div key={item.label} className={`delta-chip tone-${tone}`}>
                        <span>{item.label}</span>
                        <strong>
                          {arrow} {valueText}
                        </strong>
                      </div>
                    );
                  })}
                </div>
              ) : (
                <p className="trend-delta-empty">上一次缺少可对比的声学指标，因此只展示综合得分曲线。</p>
              )}
            </div>
          </div>
          <p className="trend-scroll-hint" aria-hidden="true">
            左右滑动表格，查看全部指标 →
          </p>
          <div
            className="trend-table-wrap"
            role="region"
            aria-label="历史演练数据表（可横向滚动）"
            tabIndex={0}
          >
            <table className="trend-table">
              <thead>
                <tr>
                  <th>场次</th>
                  <th>综合得分</th>
                  <th>有效语速</th>
                  <th>口头禅</th>
                  <th>最长停顿</th>
                  <th>音量波动</th>
                  <th>语调（实验）</th>
                </tr>
              </thead>
              <tbody>
                {points.map((point) => {
                  const isCurrent = point.sessionId === current.sessionId;
                  return (
                    <tr key={point.sessionId} className={isCurrent ? 'is-current' : ''}>
                      <td>
                        <div className="trend-session-cell">
                          <span className="trend-date" title={formatDateTime(point.endedAt)}>
                            {formatTrendDate(point.endedAt)}
                          </span>
                          <span className="trend-title" title={point.title}>
                            {isCurrent ? `本次：${point.title}` : point.title}
                          </span>
                        </div>
                      </td>
                      <td>
                        <strong>{Math.round(point.overallScore)}</strong>
                      </td>
                      <td>
                        {point.speechRateCharsPerMin > 0
                          ? `${Math.round(point.speechRateCharsPerMin)} 字/分`
                          : '—'}
                      </td>
                      <td>{point.fillerRatio.toFixed(1)} 次/百字</td>
                      <td>
                        {point.longestPauseSec === null
                          ? '—'
                          : `${point.longestPauseSec.toFixed(2)} 秒`}
                      </td>
                      <td>
                        {point.volumeStdDb === null
                          ? '—'
                          : `${point.volumeStdDb.toFixed(1)} dB`}
                      </td>
                      <td>
                        {point.pitchStdSemitones === null
                          ? '—'
                          : `${point.pitchStdSemitones.toFixed(2)} 半音`}
                      </td>
                    </tr>
                  );
                })}
              </tbody>
            </table>
          </div>
        </div>
      )}
    </Reveal>
  );
}

export function ReportPage() {
  const { sessionId = '' } = useParams<{ sessionId: string }>();
  const navigate = useNavigate();
  const [session, setSession] = useState<SessionRecord | null>(null);
  const [loading, setLoading] = useState(true);
  const [error, setError] = useState('');
  const [busy, setBusy] = useState(false);
  const [exporting, setExporting] = useState<'md' | 'json' | ''>('');

  useEffect(() => {
    let alive = true;
    setLoading(true);
    setError('');
    api
      .getSession(sessionId)
      .then((loaded) => {
        if (alive) setSession(loaded);
      })
      .catch((err) => {
        if (alive) setError(err instanceof Error ? err.message : '加载报告失败');
      })
      .finally(() => {
        if (alive) setLoading(false);
      });
    return () => {
      alive = false;
    };
  }, [sessionId]);

  const generateReport = async () => {
    if (!session || busy) return;
    setBusy(true);
    setError('');
    try {
      const res = await api.finishSession(session.id);
      setSession(res.session);
    } catch (err) {
      setError(err instanceof Error ? err.message : '生成报告失败');
    } finally {
      setBusy(false);
    }
  };

  const practiceAgain = async () => {
    if (!session || busy) return;
    setBusy(true);
    setError('');
    try {
      const next = await api.createSession({
        documentId: session.documentId,
        prompt: session.meta.scenarioPrompt,
      });
      navigate(`/sessions/${next.id}`);
    } catch (err) {
      setError(err instanceof Error ? err.message : '创建新演练失败');
      setBusy(false);
    }
  };

  const retryLast = async () => {
    if (!session || busy || session.turns.length === 0) return;
    const confirmed = window.confirm(
      '将重新打开本次演练并回到最后一轮问题，当前报告会被清除；重新作答后需要再次生成报告。确定继续吗？',
    );
    if (!confirmed) return;
    setBusy(true);
    setError('');
    try {
      await api.retryLastAnswer(session.id);
      navigate(`/sessions/${session.id}`);
    } catch (err) {
      setError(err instanceof Error ? err.message : '重答最后一轮失败');
      setBusy(false);
    }
  };

  const exportReport = async (kind: 'md' | 'json') => {
    if (!session || exporting) return;
    setExporting(kind);
    setError('');
    try {
      if (kind === 'md') await api.downloadSessionMarkdown(session.id);
      else await api.downloadSessionJson(session.id);
    } catch (err) {
      setError(err instanceof Error ? err.message : '导出失败');
    } finally {
      setExporting('');
    }
  };

  if (loading) {
    return (
      <div className="centered-state">
        <div className="spinner" aria-hidden="true" />
        <p>正在生成评价报告…</p>
      </div>
    );
  }

  if (error && !session) {
    return (
      <div className="empty-state editorial-panel">
        <div className="empty-state-body">
          <p className="eyebrow">无法加载</p>
          <h1>无法加载报告</h1>
          <p>{error}</p>
          <Link className="btn btn-primary" to="/">
            回到首页
          </Link>
        </div>
      </div>
    );
  }

  if (!session) return null;

  const report = session.report;
  const turnEvalById = new Map<string, TurnEvaluation>();
  report?.turnEvaluations.forEach((item) => turnEvalById.set(item.turnId, item));
  const turnMetricById = new Map<string, TurnDeliveryMetrics>();
  (report?.turnMetrics ?? []).forEach((item) => turnMetricById.set(item.turnId, item));
  const turnNumberById = new Map<string, number>();
  session.turns.forEach((turn, index) => turnNumberById.set(turn.id, index + 1));

  if (!report) {
    return (
      <div className="empty-state editorial-panel">
        <div className="empty-state-body">
          <p className="eyebrow">尚未生成报告</p>
          <h1>该演练尚未生成评价报告</h1>
          <p>
            {session.turns.length > 0
              ? `当前已完成 ${session.turns.length} 轮作答，可生成评价报告。`
              : '当前作答记录为 0 轮；至少完成 1 轮回答后可生成报告。'}
          </p>
          {error && <div className="alert alert-error">{error}</div>}
          <div className="button-row">
            {session.turns.length > 0 && (
              <button type="button" className="btn btn-primary" disabled={busy} onClick={() => void generateReport()}>
                {busy ? '正在生成…' : '生成评价报告'}
              </button>
            )}
            <Link className="btn btn-secondary" to={`/sessions/${session.id}`}>
              回到演练
            </Link>
          </div>
        </div>
      </div>
    );
  }

  const totalDuration = report.metrics.totalAnswerDurationSec;
  const targets = report.speechTargets ?? DEFAULT_SPEECH_TARGETS;
  const audio = report.metrics.audio;
  const hasTrends = Boolean(report.trends && report.trends.length > 0);
  const notesNo = hasTrends ? '06' : '05';
  const sessionTitle = formatSessionTitle(session.title);
  const showSessionTitle = sessionTitle !== defaultSessionTitle(session.scenarioName, session.documentName);

  return (
    <div className="report-page">
      <Reveal as="header" className="report-head">
        <div className="session-heading">
          <Link to="/" className="back-link">
            ← 返回首页
          </Link>
          <p className="view-kicker">评估报告 / 综合评分</p>
          <h1>评价报告</h1>
          {showSessionTitle && <p className="report-session-title">{sessionTitle}</p>}
          <p className="session-sub sub-list">
            <span>场景：{session.scenarioName}</span>
            <span>材料：{session.documentName}</span>
          </p>
        </div>
        <div className="report-actions">
          <div className="button-row">
            <button
              type="button"
              className="btn btn-secondary btn-small"
              disabled={Boolean(exporting)}
              onClick={() => void exportReport('md')}
            >
              {exporting === 'md' ? '正在导出…' : '导出 Markdown'}
            </button>
            <button
              type="button"
              className="btn btn-secondary btn-small"
              disabled={Boolean(exporting)}
              onClick={() => void exportReport('json')}
            >
              {exporting === 'json' ? '正在导出…' : '导出会话 JSON'}
            </button>
            <button type="button" className="btn btn-secondary btn-small" onClick={() => window.print()}>
              打印 / 存为 PDF
            </button>
            <button
              type="button"
              className="btn btn-secondary btn-small"
              disabled={busy}
              onClick={() => void retryLast()}
            >
              重答最后一轮
            </button>
            <button
              type="button"
              className="btn btn-secondary btn-small"
              disabled={busy}
              onClick={() => void practiceAgain()}
            >
              用同一材料再练一次
            </button>
            <Link className="btn btn-primary btn-small" to="/">
              新建演练
            </Link>
          </div>
        </div>
      </Reveal>

      {error && (
        <div className="report-alert">
          <div className="alert alert-error">{error}</div>
        </div>
      )}

      <Reveal as="section" className="report-section" id="summary">
        <div className="section-bar">
          <span className="section-bar-main">
            <span className="section-no">01 /</span>
            <span className="section-bar-title">
              综合评分 <em>综合得分与分维度评价</em>
            </span>
          </span>
          <span className="section-bar-meta">评价体系：{session.rubricName}</span>
        </div>

        <div className="report-grid">
          <aside className="report-side">
            <div className="score-sheet">
              <span className="score-kicker">综合得分 / 百分制</span>
              <span className="stamp">报告已生成</span>
              <div className="score-main">
                <ScoreNumber value={report.overallScore} />
                <span className="score-denom">/ 100</span>
              </div>
              <p className="score-note">{scoreVerdict(report.overallScore)}</p>
              <div className="score-meta">
                <span>
                  评价体系 <b>{session.rubricName}</b>
                </span>
                <span>
                  评审 <b>{report.judgeProvider}{report.judgeModel ? ` / ${report.judgeModel}` : ''}</b>
                </span>
                <span>
                  生成于 <b>{formatDateTime(report.generatedAt)}</b>
                </span>
                {audio && (
                  <span>
                    音频分析覆盖 <b>{audio.audioTurnCount}/{audio.recordedTurnCount} 轮录音</b>
                  </span>
                )}
              </div>
            </div>

            <div className="list-block">
              <h4>
                <span>01</span> 优势项
              </h4>
              <ul>
                {report.strengths.map((item, index) => (
                  <li key={index}>{item}</li>
                ))}
              </ul>
            </div>

            <div className="list-block">
              <h4>
                <span>02</span> 优先改进项
              </h4>
              <ul>
                {report.improvements.map((item, index) => (
                  <li key={index}>{item}</li>
                ))}
              </ul>
            </div>
          </aside>

          <div className="report-main">
            <div className="metric-strip report-metric-strip" aria-label="客观指标概览">
              <div className="metric-cell">
                <span className="metric-label">作答轮数</span>
                <span className="metric-value">{report.metrics.answerCount}</span>
              </div>
              <div className="metric-cell">
                <span className="metric-label">回答总时长</span>
                <span className="metric-value">{formatClock(totalDuration)}</span>
              </div>
              <div className="metric-cell">
                <span className="metric-label">有效语速</span>
                <span className="metric-value">
                  {report.metrics.speechRateCharsPerMin > 0
                    ? `${Math.round(report.metrics.speechRateCharsPerMin)} 字/分`
                    : '—'}
                </span>
                <span className="metric-tag">{audio ? '已剔除停顿时长' : '无音频分析'}</span>
              </div>
              <div className="metric-cell">
                <span className="metric-label">口头禅</span>
                <span className="metric-value">{report.metrics.fillerCount} 次</span>
                <span className="metric-tag">{report.metrics.fillerRatio.toFixed(1)} 次/百字</span>
              </div>
              <div className="metric-cell">
                <span className="metric-label">平均回答</span>
                <span className="metric-value">{Math.round(report.metrics.avgAnswerChars)} 字</span>
              </div>
            </div>

            <div className="dim-table">
              <div className="dim-table-head">
                <h3>分维度评价</h3>
                <span>算分路径：1–5 分量表 → 百分制折算 → 权重加权 → 综合得分</span>
              </div>
              {report.dimensions.map((dimension, index) => (
                <DimensionCard
                  key={dimension.dimensionId}
                  dimension={dimension}
                  index={index}
                  turnNumberById={turnNumberById}
                />
              ))}
            </div>
          </div>
        </div>
      </Reveal>

      <Reveal as="section" className="report-section" id="delivery" delay={40}>
        <div className="section-bar">
          <span className="section-bar-main">
            <span className="section-no">02 /</span>
            <span className="section-bar-title">
              交付表现 <em>语速、停顿、音量、口头禅、语调</em>
            </span>
          </span>
          <span className="section-bar-meta">客观指标</span>
        </div>
        <FlowDiagram
          compact
          label="交付指标计算路径"
          className="section-flow"
          steps={[
            { label: '作答录音', detail: '带音频分析的轮次' },
            { label: '音频分析', detail: '发声时长、停顿、音量、语调' },
            { label: '语速 / 停顿 / 音量稳定性 / 口头禅 / 语调', detail: '对照参考区间' },
          ]}
        />
        <p className="fact-line section-fact-line">
          口径：有效语速 = 有效字数 ÷ 发声时长；音量稳定性 = 录音内相对波动（不评价绝对音量）
        </p>
        <DeliveryCards metrics={report.metrics} targets={targets} />
      </Reveal>

      <Reveal as="section" className="report-section" id="practice" delay={80}>
        <div className="section-bar">
          <span className="section-bar-main">
            <span className="section-no">03 /</span>
            <span className="section-bar-title">
              下一轮练习建议 <em>按优先级排列</em>
            </span>
          </span>
          <span className="section-bar-meta">优先级：高 → 低</span>
        </div>
        <FlowDiagram
          compact
          label="练习建议生成路径"
          className="section-flow"
          steps={[
            { label: '最需改善的交付信号' },
            { label: '优先级排序', detail: '高 → 低' },
            { label: '下一轮演练目标' },
          ]}
        />
        <PracticePlan plan={report.practicePlan} />
      </Reveal>

      <Reveal as="section" className="report-section" id="timeline" delay={120}>
        <div className="section-bar">
          <span className="section-bar-main">
            <span className="section-no">04 /</span>
            <span className="section-bar-title">
              时间轴回放 <em>逐轮问答、转写、录音、评审</em>
            </span>
          </span>
          <span className="section-bar-meta">{session.turns.length} 轮作答</span>
        </div>
        <FlowDiagram
          compact
          label="时间轴回放内容"
          className="section-flow"
          steps={[
            { label: '作答轮次', detail: '按回答顺序' },
            { label: '问题 / 转写 / 录音 / 评审', detail: '逐轮对照' },
            { label: '复盘', detail: '口头禅在转写中按类别高亮' },
          ]}
        />
        {report.metrics.fillerCount > 0 && (
          <div className="filler-legend" aria-label="口头禅高亮图例">
            {FILLER_CATEGORIES.map((category) => (
              <span key={category}>
                <i className={`filler-dot filler-${category}`} aria-hidden="true" />
                {FILLER_CATEGORY_LABEL[category]}
              </span>
            ))}
          </div>
        )}
        <div className="timeline">
          {session.turns.map((turn, index) => {
            const evaluation = turnEvalById.get(turn.id);
            const storedMetric = turnMetricById.get(turn.id);
            const fallbackScan = storedMetric ? null : scanFillers(turn.transcript);
            const fillerSpans = storedMetric?.fillerSpans ?? fallbackScan?.spans ?? [];
            return (
              <article key={turn.id} className="timeline-item">
                <div className="timeline-marker">
                  <span>{String(index + 1).padStart(2, '0')}</span>
                </div>
                <div className="timeline-body">
                  <div className="timeline-head">
                    <span className={`q-kind ${turn.kind === 'follow_up' ? 'is-followup' : ''}`}>
                      {turn.kind === 'follow_up' ? '追问' : '主问题'}
                    </span>
                    <span className="timeline-duration">
                      作答 {turn.durationSec.toFixed(1)} 秒
                      {turn.kind === 'follow_up' && turn.planQuestionId
                        ? `，对应主问题 ${session.plan.findIndex((q) => q.id === turn.planQuestionId) + 1}`
                        : ''}
                    </span>
                    {evaluation && (
                      <span className={`turn-score tone-${scoreTone((evaluation.score / evaluation.max) * 100)}`}>
                        本轮 {evaluation.score.toFixed(1)} / {evaluation.max}
                      </span>
                    )}
                  </div>
                  <p className="timeline-question">
                    <span className="label">问题</span>
                    {turn.question}
                  </p>
                  <div className="timeline-answer">
                    <span className="label">回答</span>
                    <p>
                      <HighlightedTranscript text={turn.transcript} spans={fillerSpans} />
                    </p>
                  </div>
                  <TurnMetricChips
                    turnId={turn.id}
                    transcript={turn.transcript}
                    durationSec={turn.durationSec}
                    stored={storedMetric}
                    fallbackAnalysis={turn.audioAnalysis}
                    hasAudioFile={Boolean(turn.audioFile)}
                    targets={targets}
                  />
                  {turn.audioFile ? (
                    <TurnAudio sessionId={session.id} file={turn.audioFile} />
                  ) : (
                    <p className="no-audio">本轮没有保存录音文件，仅保留文字转写。</p>
                  )}
                  {evaluation && (
                    <div className="turn-feedback">
                      <p>{evaluation.comment}</p>
                      {evaluation.evidenceQuote && (
                        <blockquote>
                          <span className="quote-mark" aria-hidden="true">“</span>
                          {evaluation.evidenceQuote}
                          <span className="quote-mark" aria-hidden="true">”</span>
                        </blockquote>
                      )}
                      {evaluation.missingPoints.length > 0 && (
                        <div className="missing-points">
                          <strong>遗漏要点</strong>
                          <ul>
                            {evaluation.missingPoints.map((point, pointIndex) => (
                              <li key={pointIndex}>{point}</li>
                            ))}
                          </ul>
                        </div>
                      )}
                    </div>
                  )}
                </div>
              </article>
            );
          })}
        </div>
      </Reveal>

      {hasTrends && report.trends && <TrendsSection trends={report.trends} />}

      {report.notes.length > 0 && (
        <Reveal as="section" className="report-section report-notes" id="notes" delay={160}>
          <div className="section-bar">
            <span className="section-bar-main">
              <span className="section-no">{notesNo} /</span>
              <span className="section-bar-title">评分说明</span>
            </span>
          </div>
          <ul>
            {report.notes.map((note, index) => (
              <li key={index}>{note}</li>
            ))}
          </ul>
        </Reveal>
      )}
    </div>
  );
}
