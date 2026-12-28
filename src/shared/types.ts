/**
 * Shared domain types used by both the server and the web client.
 * Types are kept dependency-free; runtime validation lives in schemas.ts.
 */

export type ProviderKind = 'openai-compatible';

export interface LlmConfig {
  provider: ProviderKind;
  baseUrl: string;
  apiKey: string;
  model: string;
  judgeModel: string;
  temperature: number;
  /** When true (default), answers should rely only on the uploaded document. */
  strictGrounding: boolean;
}

export type TtsProviderKind = 'edge-tts' | 'browser' | 'openai-compatible';

/** A persisted custom voice returned by a voice-cloning provider. */
export interface TtsVoiceProfile {
  id: string;
  name: string;
  /** Provider voice identifier (for SiliconFlow: `speech:...`). */
  uri: string;
  provider: 'openai-compatible';
  createdAt: string;
}

export interface TtsConfig {
  provider: TtsProviderKind;
  voice: string;
  edgeTtsBin: string;
  /** OpenAI-compatible TTS endpoint root, e.g. https://api.siliconflow.cn/v1 */
  baseUrl: string;
  apiKey: string;
  model: string;
  /** Relative or absolute voice-clone endpoint; defaults to /uploads/audio/voice. */
  clonePath: string;
  voiceProfiles: TtsVoiceProfile[];
}

export interface PublicTtsConfig extends Omit<TtsConfig, 'apiKey'> {
  hasApiKey: boolean;
  apiKeyPreview: string;
}

export interface AsrConfig {
  provider: 'browser';
  language: string;
}

export interface AppConfig {
  llm: LlmConfig;
  tts: TtsConfig;
  asr: AsrConfig;
}

export interface PublicAppConfig {
  llm: Omit<LlmConfig, 'apiKey'> & { hasApiKey: boolean; apiKeyPreview: string };
  tts: PublicTtsConfig;
  asr: AsrConfig;
}

export type DimensionType = 'grounded' | 'llm_judge' | 'objective';

/** Reference bands used by delivery cards, practice suggestions and objective scoring. */
export interface SpeechTargets {
  /** Effective speech rate (speech units per minute of active speech). */
  speechRateMin: number;
  speechRateMax: number;
  /** Longest single internal pause. */
  pauseMaxSec: number;
  /** Share of recording spent in internal pauses (percent). */
  pauseRatioMaxPct: number;
  /** Filler words per 100 speech units. */
  fillerRatioMaxPer100: number;
  /** Standard deviation of active-frame volume in dB (relative stability). */
  volumeStdMaxDb: number;
  /** P10-P90 span of active-frame volume in dB. */
  volumeRangeMaxDb: number;
  /** Minimum pitch variation in semitones for a lively (non-monotone) delivery. */
  pitchStdMinSemitones: number;
}

export interface RubricDimension {
  id: string;
  name: string;
  weight: number;
  type: DimensionType;
  description: string;
  /** 1-5 anchor descriptions used by the judge. */
  anchors: Record<string, string>;
  /** Objective metric keys, only for type === 'objective'. */
  metrics?: string[];
}

export interface Rubric {
  id: string;
  name: string;
  source: string;
  version: number;
  description: string;
  dimensions: RubricDimension[];
  /** Optional overrides for the shared default delivery targets. */
  speechTargets?: Partial<SpeechTargets>;
}

export interface ScenarioPersona {
  role: string;
  description: string;
  tone: string;
  followUpStyle: string[];
}

export interface Scenario {
  id: string;
  name: string;
  description: string;
  persona: ScenarioPersona;
  questionCount: number;
  strictGrounding: boolean;
  rubricId: string;
}

export interface DocumentSection {
  id: string;
  index: number;
  title: string;
  text: string;
  pageStart?: number;
  pageEnd?: number;
}

export interface ParsedDocument {
  id: string;
  filename: string;
  mime: string;
  sizeBytes: number;
  charCount: number;
  pageCount?: number;
  sections: DocumentSection[];
  createdAt: string;
}

export interface EvidenceRef {
  sectionId?: string;
  sectionTitle?: string;
  page?: number;
  quote: string;
}

export interface PlannedQuestion {
  id: string;
  text: string;
  focus: string;
  expectedPoints: string[];
  evidence: EvidenceRef[];
  followUps: string[];
}

export interface PendingQuestion {
  id: string;
  kind: 'main' | 'follow_up';
  planQuestionId?: string;
  text: string;
  focus?: string;
  expectedPoints: string[];
  followUps?: string[];
}

export interface IntonationMetrics {
  meanPitchHz: number;
  /** Variation around the turn median pitch, in semitones. */
  pitchStdSemitones: number;
  /** P90-P10 pitch span in semitones. */
  pitchRangeSemitones: number;
  /** Share of tested active frames that yielded a voiced pitch (0-1). */
  voicedRatio: number;
  voicedFrameCount: number;
}

/**
 * Acoustic analysis performed in the browser on the recorded PCM.
 * All volume fields are relative to the recording's own gain and must not be
 * interpreted as absolute loudness.
 */
export interface TurnAudioAnalysis {
  version: 1;
  method: 'pcm-rms-v1';
  durationSec: number;
  sampleRate: number;
  activeSpeechSec: number;
  /** activeSpeechSec / durationSec, percent. */
  speechRatio: number;
  /** Internal silences >= 0.5s between speech segments. */
  pauseCount: number;
  totalPauseSec: number;
  longestPauseSec: number;
  /** totalPauseSec / durationSec, percent. */
  pauseRatio: number;
  leadingSilenceSec: number;
  trailingSilenceSec: number;
  noiseFloorDbfs: number;
  meanVolumeDbfs: number;
  volumeRangeDb: number;
  volumeStdDb: number;
  /** Optional, experimental; absent when not enough voiced frames were found. */
  intonation?: IntonationMetrics;
}

export interface Turn {
  id: string;
  index: number;
  questionId: string;
  planQuestionId?: string;
  kind: 'main' | 'follow_up';
  question: string;
  expectedPoints: string[];
  transcript: string;
  audioFile?: string;
  audioMime?: string;
  durationSec: number;
  startedAt: string;
  endedAt: string;
  /** Browser-side acoustic analysis for this recording, when available. */
  audioAnalysis?: TurnAudioAnalysis;
}

export interface ReportEvidence {
  turnId: string;
  quote: string;
  note?: string;
}

export interface DimensionResult {
  dimensionId: string;
  name: string;
  weight: number;
  /** Score on the rubric's 1-5 anchor scale. */
  score: number;
  max: number;
  /** 0-100 normalized score. */
  normalized: number;
  comment: string;
  evidence: ReportEvidence[];
}

export interface TurnEvaluation {
  turnId: string;
  score: number;
  max: number;
  comment: string;
  missingPoints: string[];
  evidenceQuote?: string;
}

export type FillerCategory = 'hesitation' | 'transition' | 'phrase';

export interface FillerSpan {
  /** Inclusive UTF-16 start offset in the turn transcript. */
  start: number;
  /** Exclusive UTF-16 end offset in the turn transcript. */
  end: number;
  word: string;
  category: FillerCategory;
}

export interface TurnDeliveryMetrics {
  turnId: string;
  speechUnits: number;
  /** Effective rate: speech units per minute of active speech. */
  speechRateCharsPerMin: number;
  /** Speech units per minute of full recording duration (includes pauses). */
  speechRateWithPausesCharsPerMin: number;
  fillerCount: number;
  /** Fillers per 100 speech units. */
  fillerRatio: number;
  fillerWords: Record<string, number>;
  fillerSpans: FillerSpan[];
  audio?: TurnAudioAnalysis;
}

export interface AudioAggregateMetrics {
  /** Turns with a saved recording. */
  recordedTurnCount: number;
  /** Turns whose recording was successfully analyzed. */
  audioTurnCount: number;
  totalAudioDurationSec: number;
  activeSpeechSec: number;
  speechRatio: number;
  pauseCount: number;
  totalPauseSec: number;
  longestPauseSec: number;
  pauseRatio: number;
  /** Relative loudness of active speech, dBFS. */
  meanVolumeDbfs: number;
  volumeRangeDb: number;
  volumeStdDb: number;
  intonation: IntonationMetrics | null;
}

export interface ObjectiveMetrics {
  answerCount: number;
  totalAnswerDurationSec: number;
  totalChars: number;
  /** Effective speech rate when audio analysis exists; fallback duration-based otherwise. */
  speechRateCharsPerMin: number;
  fillerCount: number;
  /** Fillers per 100 speech units. */
  fillerRatio: number;
  fillerWords: Record<string, number>;
  avgAnswerChars: number;
  /** Acoustic aggregate; absent for transcription-only sessions or old reports. */
  audio?: AudioAggregateMetrics;
}

export interface PracticeSuggestion {
  id: string;
  metric: 'rate' | 'pause' | 'volume' | 'filler' | 'length' | 'intonation' | 'general';
  title: string;
  detail: string;
}

export interface TrendPoint {
  sessionId: string;
  title: string;
  endedAt: string;
  overallScore: number;
  speechRateCharsPerMin: number;
  fillerRatio: number;
  pauseCount: number | null;
  longestPauseSec: number | null;
  volumeStdDb: number | null;
  pitchStdSemitones: number | null;
  hasAudioAnalysis: boolean;
}

export interface SessionReport {
  overallScore: number;
  dimensions: DimensionResult[];
  turnEvaluations: TurnEvaluation[];
  strengths: string[];
  improvements: string[];
  metrics: ObjectiveMetrics;
  generatedAt: string;
  judgeProvider: string;
  judgeModel?: string;
  rubricId: string;
  rubricVersion: number;
  notes: string[];
  /** Per-turn delivery metrics and filler highlight spans (new in Phase 2). */
  turnMetrics?: TurnDeliveryMetrics[];
  practicePlan?: PracticeSuggestion[];
  /** Same document + scenario history, including the current session last. */
  trends?: TrendPoint[];
  /** Effective targets used when this report was generated. */
  speechTargets?: SpeechTargets;
}

export interface SessionMeta {
  plannerProvider: string;
  plannerModel?: string;
  plannerWarning?: string;
  strictGrounding: boolean;
  personaRole: string;
  /** Scenario snapshot resolved by AI or config, kept so custom scenarios stay runnable. */
  scenarioSnapshot?: Scenario;
  /** User-provided hint used to auto-detect the scenario. */
  scenarioPrompt?: string;
  /** Why the scenario was chosen. */
  scenarioReason?: string;
  /** True when the scenario was auto-detected instead of explicitly selected. */
  scenarioAuto?: boolean;
}

export interface SessionRecord {
  id: string;
  title: string;
  scenarioId: string;
  scenarioName: string;
  rubricId: string;
  rubricName: string;
  documentId: string;
  documentName: string;
  status: 'ready' | 'running' | 'finished';
  createdAt: string;
  updatedAt: string;
  startedAt?: string;
  endedAt?: string;
  plan: PlannedQuestion[];
  pending: PendingQuestion | null;
  turns: Turn[];
  report?: SessionReport;
  meta: SessionMeta;
}

export interface SessionSummary {
  id: string;
  title: string;
  scenarioName: string;
  documentName: string;
  status: SessionRecord['status'];
  createdAt: string;
  updatedAt: string;
  turnCount: number;
  overallScore?: number;
}

export interface NextQuestionResult {
  done: boolean;
  nextQuestion: PendingQuestion | null;
  reason?: string;
}
