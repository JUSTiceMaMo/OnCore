import type {
  AppConfig,
  EvidenceRef,
  ParsedDocument,
  PlannedQuestion,
  Rubric,
  Scenario,
} from '../../shared/types.js';
import { createLlmProvider, parseJsonLoose } from '../providers/llm.js';
import { plannerMessages } from './prompts.js';
import { splitSentences, truncateText } from './text.js';

export interface PlanResult {
  plan: PlannedQuestion[];
  provider: string;
  model?: string;
  warning?: string;
}

interface RawQuestion {
  text?: unknown;
  focus?: unknown;
  expectedPoints?: unknown;
  evidence?: unknown;
  followUps?: unknown;
}

interface SentenceRef {
  text: string;
  sectionId: string;
  sectionTitle: string;
  page?: number;
}

function toStringArray(value: unknown, max: number): string[] {
  if (!Array.isArray(value)) return [];
  return value
    .filter((item): item is string => typeof item === 'string' && item.trim().length > 0)
    .map((item) => item.trim())
    .slice(0, max);
}

function collectSentences(document: ParsedDocument): SentenceRef[] {
  const seen = new Set<string>();
  const refs: SentenceRef[] = [];
  for (const section of document.sections) {
    const sentences = splitSentences(section.text);
    const source = sentences.length > 0 ? sentences : [section.text];
    for (const sentence of source) {
      const clean = truncateText(sentence, 140);
      if (clean.length < 8 || seen.has(clean)) continue;
      seen.add(clean);
      refs.push({
        text: clean,
        sectionId: section.id,
        sectionTitle: section.title,
        page: section.pageStart,
      });
    }
  }
  return refs;
}

function pickRefs(
  refs: SentenceRef[],
  predicate: (ref: SentenceRef) => boolean,
  count: number,
  used: Set<string>,
  fallbackOffset = 0,
): SentenceRef[] {
  const chosen: SentenceRef[] = [];
  for (const ref of refs) {
    if (chosen.length >= count) break;
    if (!used.has(ref.text) && predicate(ref)) {
      chosen.push(ref);
      used.add(ref.text);
    }
  }
  if (chosen.length < count) {
    for (let index = fallbackOffset; index < refs.length && chosen.length < count; index += 1) {
      const ref = refs[index];
      if (!used.has(ref.text)) {
        chosen.push(ref);
        used.add(ref.text);
      }
    }
  }
  return chosen;
}

function evidenceOf(refs: SentenceRef[]): EvidenceRef[] {
  return refs.map((ref) => ({
    sectionId: ref.sectionId,
    sectionTitle: ref.sectionTitle,
    page: ref.page,
    quote: truncateText(ref.text, 120),
  }));
}

function pointsOf(refs: SentenceRef[]): string[] {
  return refs.map((ref) => truncateText(ref.text, 80));
}

function buildMainQuestions(document: ParsedDocument, scenario: Scenario, count: number): PlannedQuestion[] {
  const refs = collectSentences(document);
  const used = new Set<string>();
  const role = scenario.persona.role || '评委';
  const questions: PlannedQuestion[] = [];

  if (refs.length === 0) {
    const fallbackText = truncateText(document.sections[0]?.text || document.filename, 100);
    refs.push({
      text: fallbackText,
      sectionId: document.sections[0]?.id ?? 'sec_1',
      sectionTitle: document.sections[0]?.title ?? document.filename,
      page: document.sections[0]?.pageStart,
    });
  }

  const overviewRefs = pickRefs(
    refs,
    (ref) => /(结论|目标|成果|核心|总体|总结|通过|完成|亮点)/.test(ref.text),
    3,
    used,
    0,
  );
  questions.push({
    id: 'q_1',
    focus: '整体结构与核心结论',
    text: '请先用一到两分钟，概括这份文档的核心内容和最重要的结论。',
    expectedPoints: pointsOf(overviewRefs),
    evidence: evidenceOf(overviewRefs),
    followUps: [
      '你刚才提到的核心结论，最主要的依据是什么？',
      '如果只保留一个最重要的信息，你会保留哪一个？为什么？',
    ],
  });

  const numericRefs = pickRefs(refs, (ref) => /\d/.test(ref.text), 3, used, 1);
  const hasNumbers = numericRefs.some((ref) => /\d/.test(ref.text));
  questions.push({
    id: 'q_2',
    focus: '关键事实与数据',
    text: hasNumbers
      ? '文档中提到了哪些关键数据或成果？请给出具体数字，并说明它们的口径或来源。'
      : '文档里哪些事实、案例或细节最能支撑你的核心观点？请具体说明。',
    expectedPoints: pointsOf(numericRefs),
    evidence: evidenceOf(numericRefs),
    followUps: [
      hasNumbers ? '这个数字是如何统计或验证的？' : '这个事实来自哪里，能再具体一点吗？',
      '如果对方质疑这个依据，你会怎么回应？',
    ],
  });

  const logicRefs = pickRefs(
    refs,
    (ref) => /(因为|所以|为了|通过|方案|设计|架构|方法|做法|策略|取舍|原因|实现)/.test(ref.text),
    3,
    used,
    2,
  );
  questions.push({
    id: 'q_3',
    focus: '方案逻辑与取舍',
    text: '围绕文档中的核心做法或方案，你为什么这样做？主要考虑了哪些取舍？',
    expectedPoints: pointsOf(logicRefs),
    evidence: evidenceOf(logicRefs),
    followUps: [
      '如果资源或时间减半，你会优先保留什么、砍掉什么？',
      '你如何验证这个方案确实有效？',
    ],
  });

  const riskRefs = pickRefs(
    refs,
    (ref) => /(不足|问题|风险|挑战|改进|优化|下一步|计划|待|困难|限制|依赖|教训)/.test(ref.text),
    3,
    used,
    3,
  );
  questions.push({
    id: 'q_4',
    focus: '不足、风险与改进',
    text: '文档中提到的不足、风险或待改进项有哪些？你准备怎么解决？',
    expectedPoints: pointsOf(riskRefs),
    evidence: evidenceOf(riskRefs),
    followUps: ['造成这个问题的根本原因是什么？', '下一步的验收标准是什么？'],
  });

  const closingRefs = pickRefs(
    refs,
    (ref) => /(下一步|计划|未来|支持|需要|希望|建议|目标)/.test(ref.text),
    2,
    used,
    Math.max(0, refs.length - 2),
  );
  questions.push({
    id: 'q_5',
    focus: '临场收尾与争取支持',
    text: `如果${role}只给你一分钟收尾，你会如何总结重点并争取支持？`,
    expectedPoints: pointsOf(closingRefs),
    evidence: evidenceOf(closingRefs),
    followUps: ['你最希望对方记住哪一点？', '如果对方现场提出反对意见，你会先澄清什么？'],
  });

  // Extra questions for longer sessions, anchored to remaining sections.
  if (count > 5) {
    for (let index = 0; index < document.sections.length && questions.length < count; index += 1) {
      const section = document.sections[index];
      const sentences = splitSentences(section.text).slice(0, 2);
      if (sentences.length === 0) continue;
      const refForSection: SentenceRef[] = sentences.map((sentence) => ({
        text: truncateText(sentence, 140),
        sectionId: section.id,
        sectionTitle: section.title,
        page: section.pageStart,
      }));
      questions.push({
        id: `q_${questions.length + 1}`,
        focus: `章节要点：${truncateText(section.title, 16)}`,
        text: `请具体讲讲文档中“${truncateText(section.title, 28)}”这一部分的关键要点。`,
        expectedPoints: pointsOf(refForSection),
        evidence: evidenceOf(refForSection),
        followUps: ['这部分内容对整体结论有什么影响？', '这里有没有你还没有展开的细节？'],
      });
    }
  }

  // If the document is short, keep generating generic-but-grounded questions.
  while (questions.length < count) {
    const section = document.sections[questions.length % document.sections.length];
    const sentence = truncateText(section.text, 100);
    questions.push({
      id: `q_${questions.length + 1}`,
      focus: '文档细节追问',
      text: `关于“${truncateText(section.title, 28)}”，你能再补充一个文档里的具体细节吗？`,
      expectedPoints: [sentence],
      evidence: [
        { sectionId: section.id, sectionTitle: section.title, page: section.pageStart, quote: sentence },
      ],
      followUps: ['这个细节为什么重要？', '它和你前面讲的内容有什么关系？'],
    });
  }

  return questions.slice(0, count).map((question, index) => ({
    ...question,
    id: `q_${index + 1}`,
    expectedPoints: question.expectedPoints.filter(Boolean),
  }));
}

export function mockPlan(document: ParsedDocument, scenario: Scenario, count: number): PlannedQuestion[] {
  return buildMainQuestions(document, scenario, count);
}

function normalizeEvidence(raw: unknown, document: ParsedDocument): EvidenceRef[] {
  if (!Array.isArray(raw)) return [];
  const sections = new Map(document.sections.map((section) => [section.id, section]));
  const evidence: EvidenceRef[] = [];
  for (const item of raw) {
    if (!item || typeof item !== 'object') continue;
    const record = item as Record<string, unknown>;
    const quote = typeof record.quote === 'string' ? truncateText(record.quote, 140) : '';
    if (!quote) continue;
    const sectionId = typeof record.sectionId === 'string' ? record.sectionId : undefined;
    const section = sectionId ? sections.get(sectionId) : undefined;
    evidence.push({
      sectionId: section?.id ?? sectionId,
      sectionTitle:
        section?.title ??
        (typeof record.sectionTitle === 'string' ? record.sectionTitle : undefined),
      page: section?.pageStart ?? (typeof record.page === 'number' ? record.page : undefined),
      quote,
    });
    if (evidence.length >= 4) break;
  }
  return evidence;
}

function normalizeQuestions(
  rawQuestions: RawQuestion[] | undefined,
  document: ParsedDocument,
  count: number,
): PlannedQuestion[] {
  if (!Array.isArray(rawQuestions)) return [];
  const questions: PlannedQuestion[] = [];
  for (const raw of rawQuestions) {
    if (!raw || typeof raw !== 'object' || questions.length >= count) continue;
    const text = typeof raw.text === 'string' ? raw.text.trim() : '';
    if (text.length < 4) continue;
    const expectedPoints = toStringArray(raw.expectedPoints, 4);
    const followUps = toStringArray(raw.followUps, 3);
    if (expectedPoints.length === 0) {
      const refs = collectSentences(document).slice(questions.length, questions.length + 2);
      expectedPoints.push(...refs.map((ref) => truncateText(ref.text, 80)));
    }
    if (expectedPoints.length === 0) {
      expectedPoints.push(truncateText(document.sections[0]?.text || document.filename, 80));
    }
    questions.push({
      id: `q_${questions.length + 1}`,
      text,
      focus: typeof raw.focus === 'string' && raw.focus.trim() ? raw.focus.trim() : '综合表达',
      expectedPoints,
      evidence: normalizeEvidence(raw.evidence, document),
      followUps:
        followUps.length > 0
          ? followUps
          : ['能就你刚才提到的关键点再具体说明一下依据吗？'],
    });
  }
  return questions;
}

export async function buildQuestionPlan(params: {
  document: ParsedDocument;
  scenario: Scenario;
  rubric: Rubric;
  config: AppConfig;
}): Promise<PlanResult> {
  const { document, scenario, rubric, config } = params;
  const count = Math.max(1, Math.min(20, scenario.questionCount || 5));
  const llm = createLlmProvider(config);

  if (llm.isMock) {
    return { plan: mockPlan(document, scenario, count), provider: 'mock', model: 'mock' };
  }

  try {
    const raw = await llm.chat(
      plannerMessages({
        document,
        scenario,
        rubric,
        questionCount: count,
        strictGrounding: scenario.strictGrounding ?? config.llm.strictGrounding,
      }),
      { json: true, maxTokens: 4000, timeoutMs: 90_000 },
    );
    const parsed = parseJsonLoose<{ questions?: RawQuestion[] } | RawQuestion[]>(raw);
    const rawQuestions = Array.isArray(parsed) ? parsed : parsed.questions;
    const normalized = normalizeQuestions(rawQuestions, document, count);
    if (normalized.length >= Math.min(2, count)) {
      return { plan: normalized, provider: llm.id, model: llm.model };
    }
    throw new Error(`模型只返回了 ${normalized.length} 个可用问题`);
  } catch (error) {
    const message = error instanceof Error ? error.message : String(error);
    console.warn('[planner] LLM planning failed, falling back to mock:', message);
    return {
      plan: mockPlan(document, scenario, count),
      provider: 'mock-fallback',
      model: 'mock',
      warning: `问题生成调用模型失败，已回退到本地 Mock：${message}`,
    };
  }
}
