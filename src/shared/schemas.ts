import { z } from 'zod';

/** Runtime schemas for on-disk config packs and portable session artifacts. */

export const dimensionTypeSchema = z.enum(['grounded', 'llm_judge', 'objective']);

export const speechTargetsSchema = z.object({
  speechRateMin: z.number().min(1),
  speechRateMax: z.number().min(1),
  pauseMaxSec: z.number().min(0.1),
  pauseRatioMaxPct: z.number().min(1).max(100),
  fillerRatioMaxPer100: z.number().min(0.1),
  volumeStdMaxDb: z.number().min(0.1),
  volumeRangeMaxDb: z.number().min(0.1),
  pitchStdMinSemitones: z.number().min(0.1),
});

export const speechTargetsInputSchema = speechTargetsSchema.partial();

export const rubricDimensionSchema = z.object({
  id: z.string().min(1),
  name: z.string().min(1),
  weight: z.number().min(0).max(1),
  type: dimensionTypeSchema,
  description: z.string().default(''),
  anchors: z.record(z.string(), z.string()).default({}),
  metrics: z.array(z.string()).optional(),
});

export const rubricSchema = z.object({
  id: z.string().min(1),
  name: z.string().min(1),
  source: z.string().default('custom'),
  version: z.number().int().min(1),
  description: z.string().default(''),
  dimensions: z.array(rubricDimensionSchema).min(1),
  speechTargets: speechTargetsInputSchema.optional(),
});

export const scenarioPersonaSchema = z.object({
  role: z.string().min(1),
  description: z.string().default(''),
  tone: z.string().default(''),
  followUpStyle: z.array(z.string()).default([]),
});

export const scenarioSchema = z.object({
  id: z.string().min(1),
  name: z.string().min(1),
  description: z.string().default(''),
  persona: scenarioPersonaSchema,
  questionCount: z.number().int().min(1).max(20).default(5),
  strictGrounding: z.boolean().default(true),
  rubricId: z.string().min(1),
});

export const documentSectionSchema = z.object({
  id: z.string(),
  index: z.number().int().min(0),
  title: z.string(),
  text: z.string(),
  pageStart: z.number().int().min(1).optional(),
  pageEnd: z.number().int().min(1).optional(),
});

export const parsedDocumentSchema = z.object({
  id: z.string(),
  filename: z.string(),
  mime: z.string(),
  sizeBytes: z.number().int().min(0),
  charCount: z.number().int().min(0),
  pageCount: z.number().int().min(0).optional(),
  sections: z.array(documentSectionSchema),
  createdAt: z.string(),
});

export const evidenceRefSchema = z.object({
  sectionId: z.string().optional(),
  sectionTitle: z.string().optional(),
  page: z.number().int().optional(),
  quote: z.string(),
});

export const plannedQuestionSchema = z.object({
  id: z.string(),
  text: z.string().min(1),
  focus: z.string(),
  expectedPoints: z.array(z.string()),
  evidence: z.array(evidenceRefSchema),
  followUps: z.array(z.string()),
});

export const pendingQuestionSchema = z.object({
  id: z.string(),
  kind: z.enum(['main', 'follow_up']),
  planQuestionId: z.string().optional(),
  text: z.string().min(1),
  focus: z.string().optional(),
  expectedPoints: z.array(z.string()),
  followUps: z.array(z.string()).optional(),
});

export const intonationMetricsSchema = z.object({
  meanPitchHz: z.number().min(40).max(500),
  pitchStdSemitones: z.number().min(0).max(48),
  pitchRangeSemitones: z.number().min(0).max(96),
  voicedRatio: z.number().min(0).max(1),
  voicedFrameCount: z.number().int().min(0),
});

export const turnAudioAnalysisSchema = z.object({
  version: z.literal(1),
  method: z.literal('pcm-rms-v1'),
  durationSec: z.number().min(0).max(7200),
  sampleRate: z.number().int().min(1000).max(384000),
  activeSpeechSec: z.number().min(0).max(7200),
  speechRatio: z.number().min(0).max(100),
  pauseCount: z.number().int().min(0).max(100000),
  totalPauseSec: z.number().min(0).max(7200),
  longestPauseSec: z.number().min(0).max(7200),
  pauseRatio: z.number().min(0).max(100),
  leadingSilenceSec: z.number().min(0).max(7200),
  trailingSilenceSec: z.number().min(0).max(7200),
  noiseFloorDbfs: z.number().min(-160).max(10),
  meanVolumeDbfs: z.number().min(-160).max(10),
  volumeRangeDb: z.number().min(0).max(160),
  volumeStdDb: z.number().min(0).max(80),
  intonation: intonationMetricsSchema.optional(),
});

export const turnSchema = z.object({
  id: z.string(),
  index: z.number().int().min(0),
  questionId: z.string(),
  planQuestionId: z.string().optional(),
  kind: z.enum(['main', 'follow_up']),
  question: z.string(),
  expectedPoints: z.array(z.string()),
  transcript: z.string(),
  audioFile: z.string().optional(),
  audioMime: z.string().optional(),
  durationSec: z.number().min(0),
  startedAt: z.string(),
  endedAt: z.string(),
  audioAnalysis: turnAudioAnalysisSchema.optional(),
});

export const reportEvidenceSchema = z.object({
  turnId: z.string(),
  quote: z.string(),
  note: z.string().optional(),
});

export const dimensionResultSchema = z.object({
  dimensionId: z.string(),
  name: z.string(),
  weight: z.number(),
  score: z.number(),
  max: z.number(),
  normalized: z.number(),
  comment: z.string(),
  evidence: z.array(reportEvidenceSchema),
});

export const turnEvaluationSchema = z.object({
  turnId: z.string(),
  score: z.number(),
  max: z.number(),
  comment: z.string(),
  missingPoints: z.array(z.string()),
  evidenceQuote: z.string().optional(),
});

export const fillerSpanSchema = z.object({
  start: z.number().int().min(0),
  end: z.number().int().min(0),
  word: z.string().min(1),
  category: z.enum(['hesitation', 'transition', 'phrase']),
});

export const turnDeliveryMetricsSchema = z.object({
  turnId: z.string(),
  speechUnits: z.number().int().min(0),
  speechRateCharsPerMin: z.number().min(0),
  speechRateWithPausesCharsPerMin: z.number().min(0),
  fillerCount: z.number().int().min(0),
  fillerRatio: z.number().min(0),
  fillerWords: z.record(z.string(), z.number()),
  fillerSpans: z.array(fillerSpanSchema),
  audio: turnAudioAnalysisSchema.optional(),
});

export const audioAggregateMetricsSchema = z.object({
  recordedTurnCount: z.number().int().min(0),
  audioTurnCount: z.number().int().min(0),
  totalAudioDurationSec: z.number().min(0),
  activeSpeechSec: z.number().min(0),
  speechRatio: z.number().min(0).max(100),
  pauseCount: z.number().int().min(0),
  totalPauseSec: z.number().min(0),
  longestPauseSec: z.number().min(0),
  pauseRatio: z.number().min(0).max(100),
  meanVolumeDbfs: z.number(),
  volumeRangeDb: z.number().min(0),
  volumeStdDb: z.number().min(0),
  intonation: intonationMetricsSchema.nullable(),
});

export const objectiveMetricsSchema = z.object({
  answerCount: z.number().int(),
  totalAnswerDurationSec: z.number(),
  totalChars: z.number().int(),
  speechRateCharsPerMin: z.number(),
  fillerCount: z.number().int(),
  fillerRatio: z.number(),
  fillerWords: z.record(z.string(), z.number()),
  avgAnswerChars: z.number(),
  audio: audioAggregateMetricsSchema.optional(),
});

export const practiceSuggestionSchema = z.object({
  id: z.string(),
  metric: z.enum(['rate', 'pause', 'volume', 'filler', 'length', 'intonation', 'general']),
  title: z.string(),
  detail: z.string(),
});

export const trendPointSchema = z.object({
  sessionId: z.string(),
  title: z.string(),
  endedAt: z.string(),
  overallScore: z.number(),
  speechRateCharsPerMin: z.number(),
  fillerRatio: z.number(),
  pauseCount: z.number().int().nullable(),
  longestPauseSec: z.number().nullable(),
  volumeStdDb: z.number().nullable(),
  pitchStdSemitones: z.number().nullable(),
  hasAudioAnalysis: z.boolean(),
});

export const sessionReportSchema = z.object({
  overallScore: z.number(),
  dimensions: z.array(dimensionResultSchema),
  turnEvaluations: z.array(turnEvaluationSchema),
  strengths: z.array(z.string()),
  improvements: z.array(z.string()),
  metrics: objectiveMetricsSchema,
  generatedAt: z.string(),
  judgeProvider: z.string(),
  judgeModel: z.string().optional(),
  rubricId: z.string(),
  rubricVersion: z.number().int(),
  notes: z.array(z.string()),
  turnMetrics: z.array(turnDeliveryMetricsSchema).optional(),
  practicePlan: z.array(practiceSuggestionSchema).optional(),
  trends: z.array(trendPointSchema).optional(),
  speechTargets: speechTargetsSchema.optional(),
});

export const sessionMetaSchema = z.object({
  plannerProvider: z.string(),
  plannerModel: z.string().optional(),
  plannerWarning: z.string().optional(),
  strictGrounding: z.boolean(),
  personaRole: z.string(),
  scenarioSnapshot: scenarioSchema.optional(),
  scenarioPrompt: z.string().optional(),
  scenarioReason: z.string().optional(),
  scenarioAuto: z.boolean().optional(),
});

export const sessionRecordSchema = z.object({
  id: z.string(),
  title: z.string(),
  scenarioId: z.string(),
  scenarioName: z.string(),
  rubricId: z.string(),
  rubricName: z.string(),
  documentId: z.string(),
  documentName: z.string(),
  status: z.enum(['ready', 'running', 'finished']),
  createdAt: z.string(),
  updatedAt: z.string(),
  startedAt: z.string().optional(),
  endedAt: z.string().optional(),
  plan: z.array(plannedQuestionSchema),
  pending: pendingQuestionSchema.nullable(),
  turns: z.array(turnSchema),
  report: sessionReportSchema.optional(),
  meta: sessionMetaSchema,
});

export const sessionSummarySchema = z.object({
  id: z.string(),
  title: z.string(),
  scenarioName: z.string(),
  documentName: z.string(),
  status: z.enum(['ready', 'running', 'finished']),
  createdAt: z.string(),
  updatedAt: z.string(),
  turnCount: z.number().int(),
  overallScore: z.number().optional(),
});
