import type {
  FillerSpan,
  SessionRecord,
  SessionReport,
  Turn,
  TurnDeliveryMetrics,
} from '../../shared/types.js';
import {
  DEFAULT_SPEECH_TARGETS,
  FILLER_CATEGORY_LABEL,
  countSpeechUnits,
  scanFillers,
} from '../../shared/speech.js';

function inline(value: string | undefined | null): string {
  return (value ?? '').replace(/\s+/g, ' ').trim();
}

function cell(value: string | number | null | undefined): string {
  if (value === null || value === undefined || value === '') return '—';
  return String(value).replace(/\|/g, '\\|').replace(/\r?\n/g, '<br>');
}

function formatDate(iso: string | undefined): string {
  if (!iso) return '—';
  const date = new Date(iso);
  if (Number.isNaN(date.getTime())) return iso;
  return date.toLocaleString('zh-CN', { hour12: false });
}

function formatDuration(totalSec: number): string {
  const seconds = Math.max(0, Math.round(totalSec));
  const min = Math.floor(seconds / 60);
  const sec = seconds % 60;
  return `${String(min).padStart(2, '0')}:${String(sec).padStart(2, '0')}`;
}

function fixed(value: number | null | undefined, digits = 1): string {
  return typeof value === 'number' && Number.isFinite(value) ? value.toFixed(digits) : '—';
}

function quoteBlock(text: string): string[] {
  return text
    .trim()
    .split(/\r?\n/)
    .map((line) => `> ${line}`);
}

function renderWithFillers(text: string, spans: FillerSpan[]): string {
  const sorted = [...spans]
    .filter((span) => span.start >= 0 && span.end > span.start && span.end <= text.length)
    .sort((a, b) => a.start - b.start);
  if (sorted.length === 0) return text;
  let output = '';
  let cursor = 0;
  for (const span of sorted) {
    if (span.start < cursor) continue;
    output += text.slice(cursor, span.start);
    output += `**${text.slice(span.start, span.end)}**`;
    cursor = span.end;
  }
  return output + text.slice(cursor);
}

function fillerSummary(words: Record<string, number>): string {
  const entries = Object.entries(words).sort((a, b) => b[1] - a[1]);
  if (entries.length === 0) return '未检测到常见口头禅';
  return entries.map(([word, count]) => `${word} ×${count}`).join('、');
}

function turnDeliveryLines(turn: Turn, metric: TurnDeliveryMetrics | undefined): string[] {
  if (!metric) {
    const scan = scanFillers(turn.transcript);
    const units = countSpeechUnits(turn.transcript);
    const lines = [
      `- 有效字数：${units}；口头禅：${scan.count} 次${scan.count > 0 ? `（${fillerSummary(scan.words)}）` : ''}`,
    ];
    if (turn.durationSec > 0 && units >= 8) {
      const approx = (units / turn.durationSec) * 60;
      lines.push(`- 语速（按录音总时长估算，旧记录无发声时长分析）：${Math.round(approx)} 字/分钟`);
    } else {
      lines.push('- 旧记录或纯文字回答缺少声学分析，因此不展示停顿与相对音量指标。');
    }
    return lines;
  }

  const lines: string[] = [];
  lines.push(
    `- 有效字数：${metric.speechUnits}；有效语速：${Math.round(metric.speechRateCharsPerMin)} 字/分钟；含停顿语速：${Math.round(metric.speechRateWithPausesCharsPerMin)} 字/分钟`,
  );
  lines.push(
    `- 口头禅：${metric.fillerCount} 次（${metric.fillerRatio.toFixed(1)} 次/百字）${metric.fillerCount > 0 ? `：${fillerSummary(metric.fillerWords)}` : ''}`,
  );
  const audio = metric.audio;
  if (audio) {
    lines.push(
      `- 停顿：内部停顿 ${audio.pauseCount} 次，最长 ${audio.longestPauseSec.toFixed(2)} 秒，停顿占比 ${audio.pauseRatio.toFixed(1)}%`,
    );
    lines.push(
      `- 相对音量：标准差 ${audio.volumeStdDb.toFixed(2)} dB，P10–P90 跨度 ${audio.volumeRangeDb.toFixed(2)} dB（仅表示本次录音内相对波动）`,
    );
    lines.push(
      `- 有效发声：${audio.activeSpeechSec.toFixed(2)} 秒（发声占比 ${audio.speechRatio.toFixed(1)}%）；录音时长 ${audio.durationSec.toFixed(2)} 秒`,
    );
    if (audio.intonation) {
      lines.push(
        `- 语调（实验性，不计分）：半音标准差 ${audio.intonation.pitchStdSemitones.toFixed(2)}，跨度 ${audio.intonation.pitchRangeSemitones.toFixed(2)}，平均基频 ${Math.round(audio.intonation.meanPitchHz)} Hz，有声帧占比 ${(audio.intonation.voicedRatio * 100).toFixed(1)}%`,
      );
    }
  } else {
    lines.push('- 本轮没有可用的音频分析数据，仅展示文字指标。');
  }
  return lines;
}

function renderReportBody(session: SessionRecord, report: SessionReport): string[] {
  const targets = report.speechTargets ?? DEFAULT_SPEECH_TARGETS;
  const audio = report.metrics.audio;
  const turnMetricById = new Map<string, TurnDeliveryMetrics>();
  (report.turnMetrics ?? []).forEach((metric) => turnMetricById.set(metric.turnId, metric));
  const turnEvalById = new Map(report.turnEvaluations.map((evaluation) => [evaluation.turnId, evaluation]));
  const turnIndexById = new Map(session.turns.map((turn, index) => [turn.id, index + 1]));
  const lines: string[] = [];

  lines.push(
    '## 基本信息',
    '',
    '| 项目 | 内容 |',
    '| --- | --- |',
    `| 场景 | ${cell(session.scenarioName)} |`,
    `| 评价体系 | ${cell(`${session.rubricName}（v${report.rubricVersion}）`)} |`,
    `| 材料 | ${cell(session.documentName)} |`,
    `| 开始时间 | ${cell(formatDate(session.startedAt))} |`,
    `| 结束时间 | ${cell(formatDate(session.endedAt))} |`,
    `| 报告生成 | ${cell(formatDate(report.generatedAt))} |`,
    `| 评审来源 | ${cell(`${report.judgeProvider}${report.judgeModel ? ` / ${report.judgeModel}` : ''}`)} |`,
    '',
  );

  lines.push(
    '## 客观指标',
    '',
    '| 指标 | 数值 |',
    '| --- | --- |',
    `| 作答轮数 | ${report.metrics.answerCount} |`,
    `| 回答总时长 | ${formatDuration(report.metrics.totalAnswerDurationSec)}（${report.metrics.totalAnswerDurationSec.toFixed(1)} 秒） |`,
    `| 有效语速 | ${report.metrics.speechRateCharsPerMin > 0 ? `${Math.round(report.metrics.speechRateCharsPerMin)} 字/分钟` : '—'} |`,
    `| 口头禅 | ${report.metrics.fillerCount} 次 / ${report.metrics.fillerRatio.toFixed(1)} 次每百字 |`,
    `| 平均回答 | ${Math.round(report.metrics.avgAnswerChars)} 字 |`,
    `| 音频分析覆盖 | ${audio ? `${audio.audioTurnCount} / ${audio.recordedTurnCount} 轮录音` : '暂无音频分析'} |`,
    '',
  );

  lines.push(
    '## 交付表现',
    '',
    '| 指标 | 本次结果 | 参考目标 |',
    '| --- | --- | --- |',
    `| 有效语速 | ${report.metrics.speechRateCharsPerMin > 0 ? `${Math.round(report.metrics.speechRateCharsPerMin)} 字/分钟` : '—'} | ${targets.speechRateMin}–${targets.speechRateMax} 字/分钟 |`,
    `| 停顿 | ${
      audio
        ? `${audio.pauseCount} 次，最长 ${audio.longestPauseSec.toFixed(2)} 秒，占比 ${audio.pauseRatio.toFixed(1)}%`
        : '暂无音频分析'
    } | 最长 ≤ ${targets.pauseMaxSec} 秒，占比 ≤ ${targets.pauseRatioMaxPct}% |`,
    `| 音量稳定性（相对） | ${
      audio
        ? `标准差 ${audio.volumeStdDb.toFixed(2)} dB，P10–P90 跨度 ${audio.volumeRangeDb.toFixed(2)} dB`
        : '暂无音频分析'
    } | 标准差 ≤ ${targets.volumeStdMaxDb} dB，跨度 ≤ ${targets.volumeRangeMaxDb} dB |`,
    `| 口头禅 | ${report.metrics.fillerCount} 次，${report.metrics.fillerRatio.toFixed(1)} 次/百字 | ≤ ${targets.fillerRatioMaxPer100} 次/百字 |`,
    `| 语调（实验性） | ${
      audio?.intonation
        ? `半音标准差 ${audio.intonation.pitchStdSemitones.toFixed(2)}，跨度 ${audio.intonation.pitchRangeSemitones.toFixed(2)}，平均基频 ${Math.round(audio.intonation.meanPitchHz)} Hz`
        : '暂无数据'
    } | 仅作练习参考，不计入评分 |`,
    '',
  );

  lines.push('**说明**', '');
  if (audio) {
    lines.push(
      `- 音频分析显示有效发声 ${audio.activeSpeechSec.toFixed(2)} 秒（发声占比 ${audio.speechRatio.toFixed(1)}%），停顿总时长 ${audio.totalPauseSec.toFixed(2)} 秒。`,
      `- 音量指标只描述本次录音内的相对波动，不代表绝对音量大小；不同录音之间不比较音量数值。`,
      '- 语调为可选实验性指标，受环境噪声与录音质量影响，不参与综合得分。',
      '',
    );
  } else {
    lines.push(
      '- 本次没有可用的音频分析数据（可能是纯文字作答、旧会话未保存分析或浏览器未能解码录音）；因此不生成停顿、相对音量与语调结论。',
      '',
    );
  }

  lines.push('## 分维度评价', '');
  for (const dimension of report.dimensions) {
    lines.push(
      `### ${inline(dimension.name)} — ${dimension.score.toFixed(1)} / ${dimension.max}（权重 ${Math.round(dimension.weight * 100)}%，折算 ${Math.round(dimension.normalized)} / 100）`,
      '',
      dimension.comment.trim(),
      '',
    );
    for (const evidence of dimension.evidence) {
      const turnIndex = turnIndexById.get(evidence.turnId);
      lines.push(...quoteBlock(evidence.quote), '', turnIndex ? `—— 第 ${turnIndex} 轮` : '', '');
    }
  }

  lines.push('## 做得好的地方', '');
  if (report.strengths.length > 0) {
    for (const strength of report.strengths) lines.push(`- ${inline(strength)}`);
  } else {
    lines.push('- 暂无');
  }
  lines.push('', '## 优先改进', '');
  if (report.improvements.length > 0) {
    for (const improvement of report.improvements) lines.push(`- ${inline(improvement)}`);
  } else {
    lines.push('- 暂无');
  }
  lines.push('');

  lines.push('## 下一轮练习建议', '');
  if (report.practicePlan && report.practicePlan.length > 0) {
    report.practicePlan.forEach((item, index) => {
      lines.push(`${index + 1}. **${inline(item.title)}**：${inline(item.detail)}`);
    });
  } else {
    lines.push('暂无结构化练习建议。');
  }
  lines.push('');

  lines.push('## 逐轮回顾', '');
  for (const turn of session.turns) {
    const metric = turnMetricById.get(turn.id);
    const evaluation = turnEvalById.get(turn.id);
    const fillerSpans = metric?.fillerSpans ?? scanFillers(turn.transcript).spans;
    lines.push(
      `### 第 ${turn.index + 1} 轮 · ${turn.kind === 'follow_up' ? '追问' : '主问题'}`,
      '',
      `**问题**：${inline(turn.question)}`,
      '',
      '**回答**',
      '',
      renderWithFillers(turn.transcript, fillerSpans),
      '',
      '**交付指标**',
      '',
      ...turnDeliveryLines(turn, metric),
      '',
    );
    if (evaluation) {
      lines.push(`**本轮评审**：${evaluation.score.toFixed(1)} / ${evaluation.max} — ${inline(evaluation.comment)}`, '');
      if (evaluation.evidenceQuote) {
        lines.push(...quoteBlock(evaluation.evidenceQuote), '');
      }
      if (evaluation.missingPoints.length > 0) {
        lines.push('**遗漏要点**：', '');
        for (const point of evaluation.missingPoints) lines.push(`- ${inline(point)}`);
        lines.push('');
      }
    }
    if (turn.audioFile) {
      lines.push(`录音文件：\`${turn.audioFile}\`（保存在本地会话目录）`, '');
    }
  }

  if (report.trends && report.trends.length > 0) {
    lines.push(
      '## 历史趋势（同文档 + 同场景）',
      '',
      '| 场次 | 日期 | 综合得分 | 有效语速 | 口头禅/百字 | 最长停顿 | 音量波动 | 语调起伏（实验） |',
      '| --- | --- | --- | --- | --- | --- | --- | --- |',
    );
    for (const point of report.trends) {
      const current = point.sessionId === session.id ? '（本次）' : '';
      lines.push(
        `| ${cell(`${point.title}${current}`)} | ${cell(formatDate(point.endedAt))} | ${Math.round(point.overallScore)} | ${
          point.speechRateCharsPerMin > 0 ? `${Math.round(point.speechRateCharsPerMin)} 字/分` : '—'
        } | ${point.fillerRatio.toFixed(1)} | ${
          point.longestPauseSec === null ? '—' : `${point.longestPauseSec.toFixed(2)} 秒`
        } | ${point.volumeStdDb === null ? '—' : `${point.volumeStdDb.toFixed(2)} dB`} | ${
          point.pitchStdSemitones === null ? '—' : `${point.pitchStdSemitones.toFixed(2)} 半音`
        } |`,
      );
    }
    lines.push('');
  }

  if (report.notes.length > 0) {
    lines.push('## 评分说明', '');
    for (const note of report.notes) lines.push(`- ${inline(note)}`);
    lines.push('');
  }

  return lines;
}

/** Render a finished session report as a self-contained Markdown document. */
export function renderSessionMarkdown(session: SessionRecord): string {
  const report = session.report;
  if (!report) throw new Error('Session has no report');
  const lines: string[] = [
    `# ${inline(session.title)} · 演练评价报告`,
    '',
    `> 综合得分：**${report.overallScore.toFixed(1)} / 100**`,
    '',
    ...renderReportBody(session, report),
  ];
  return `${lines.join('\n').trimEnd()}\n`;
}
