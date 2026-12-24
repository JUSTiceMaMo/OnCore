# OnCore — 汇报演练工作台（Rehearsal Workbench）

> 上传一份汇报或技术文档，由 AI 评委像真实领导一样逐题追问。你开口作答、现场转写、自动评分，最后拿到一份覆盖**内容覆盖、结构、逻辑、流畅度、临场应对**的评价报告，并按时间轴回放。

本项目是 local-first、可自托管、可扩展的开源/自用工具：文档、会话、录音和评分都保存在本机；模型、语音与转写通过 Provider 适配器接入；评价体系与场景以 YAML 配置包提供。

## 核心能力

- **唯一知识源**：上传 PDF / PPTX / DOCX / Markdown / TXT，解析成带章节结构的文档，问题、追问与评分只围绕该文档。
- **像真人一样追问**：根据场景生成主问题树；作答后按覆盖度与回答质量决定是否追问（每个主问题最多追问 1 次）。
- **按住说话**：浏览器录音 + Web Speech API 实时转写，同时保留文本输入/修改作为兜底。
- **多维评价报告**：1–5 分量表 + 百分制加权综合分；附带有效语速、内部停顿、相对音量稳定性、按轮次统计并高亮的口头禅、可选实验性语调分析、评审引文、遗漏要点与下一轮练习建议。
- **时间轴回放**：逐轮回看问题、高亮口头禅的回答转写、每轮交付指标、评审意见、遗漏要点与录音。
- **历史趋势**：同一文档 + 同一场景的最近 6 次演练对比综合分、有效语速、口头禅、停顿、音量与语调起伏。
- **无额外原生依赖的声学分析**：浏览器 Web Audio 解码 + 纯 TypeScript PCM 分析，不需要 ffmpeg、Python 或原生模块；分析失败时自动退回文字指标，不阻塞提交。
- **本地保存与可携带**：SQLite（`data/app.db`）+ 每场演练一份 `session.json` 镜像；支持导出 Markdown 报告、会话 JSON 与打印 / 存为 PDF。
- **可回退与清理**：可随时“重答最后一轮”（回退该轮、恢复原问题，已完成场次也可重开）；历史记录可删除整场演练及其本机录音。
- **可配置**：设置页可切换 Mock / OpenAI 兼容模型（DeepSeek）、TTS（本机 edge-tts / 浏览器朗读）、ASR 语言；评价体系与场景是 `config/` 下的 YAML 文件。

## 快速开始

环境要求：Node.js **>= 22.5**（使用内置 `node:sqlite`）；推荐 Chrome / Edge（录音与语音识别）。

```bash
cd OnCore
npm install
npm run dev
```

- 前端：<http://localhost:5173>
- 后端 API：<http://127.0.0.1:8787>

`npm run dev` 会同时启动 Vite 与后端（`tsx watch`）。也可以分开运行：

```bash
npm run dev:server   # 仅后端
npm run dev:web      # 仅前端
```

生产构建：

```bash
npm run build        # typecheck + vite build，产物在 dist/
npm run start        # 后端同时托管 dist/ 与 SPA 回退，访问 http://127.0.0.1:8787
```

> 首次运行无需 API Key：默认 Mock 模式会用本地规则生成问题、追问与评分，用于跑通完整流程。配置 DeepSeek API Key 后自动切换为真实模型。

## 配置模型与语音

### 1. DeepSeek（或任意 OpenAI 兼容接口）

推荐在页面右上角进入 **设置**，选择“OpenAI 兼容 / DeepSeek”，填写 Base URL、模型名与 API Key 后保存。

也可以写入项目根目录的 `.env.local`（已在 `.gitignore` 中）：

```dotenv
LLM_PROVIDER=openai-compatible
LLM_BASE_URL=https://api.deepseek.com
LLM_API_KEY=sk-...
LLM_MODEL=deepseek-flash
LLM_JUDGE_MODEL=deepseek-flash
```

- 页面保存的设置写入 `data/config.json`（文件权限 `600`），优先级高于 `.env` / `.env.local`。
- API Key 不会通过 `GET /api/config` 返回明文，只返回 `hasApiKey` 与脱敏预览。
- **不要把真实 Key 发到聊天、提交到版本库或写入示例文件**，也不要在共享屏幕中显示。

### 2. 语音合成（TTS）

- 默认 `edge-tts`：本机安装后无需 Key。若 `edge-tts` 不在 `PATH`，在 `.env.local` 中设置：
  ```dotenv
  EDGE_TTS_BIN=/path/to/edge-tts
  ```
  或在设置页填写可执行文件路径，点击“保存并试听”验证。
- 若 edge-tts 不可用，服务端返回 `fallback: "browser"`，前端自动回退到浏览器 `speechSynthesis`。
- 也可在设置页直接选择“浏览器 speechSynthesis”。

### 3. 语音识别（ASR）

首版使用浏览器 Web Speech API（Chrome / Edge），首次使用需允许麦克风权限。识别失败或不支持时，录音仍会保存，文字可在文本框中手动补充后再提交。

服务端已预留 `AsrProvider` 接口（`src/server/providers/asr.ts`），后续可接入 Whisper 或云端转写。

## 使用流程

1. **上传材料**：首页拖拽或点击上传文档（单文件 ≤ 20MB）。页面会展示解析出的章节预览。
2. **选择场景**：如“转正述职演练”“技术方案答辩”，确认对应评价体系与权重。
3. **开始演练**：生成问题树并朗读第一题。按住“按住说话”（或按住空格）作答；松开后音频与转写自动进入文本框，可手动修改。
4. **提交回答**：系统记录回答并决定下一题或追问；若对刚提交的一轮不满意，可点击“重答最后一轮”回退并重新作答。
5. **结束并生成报告**：点击右上角“结束并生成报告”，查看交付表现卡、分维度分数、下一轮练习建议、时间轴回放与历史趋势。
6. **复习与再练**：报告页可导出 Markdown 报告、导出会话 JSON、打印 / 存为 PDF，或用同一材料与场景再练一次；后续同一文档 + 场景的演练会自动进入趋势对比。
7. **管理记录**：首页“最近演练”支持删除整场演练（会同时删除 SQLite 记录、`session.json` 与本地录音，需确认，不可恢复）。

## 表达交付指标

提交带录音的回答时，前端会在本地用 `OfflineAudioContext`（失败时回退 `AudioContext`）把录音解码为 PCM，再运行 `src/shared/audioAnalysis.ts` 中的纯 TypeScript 分析器；结果随回答一起保存到该轮记录，并在生成报告时聚合：

| 指标 | 计算方式 | 说明 |
| --- | --- | --- |
| 有效语速 | 有效字数（CJK 字符 + 英文/数字词元）÷ 有效发声时长 × 60 | 用自适应阈值 VAD 剔除静音与停顿；旧录音或纯文字回答沿用总时长估算或无数据 |
| 停顿 | 统计 ≥0.5 秒的内部停顿次数、最长停顿与占比 | 报告展示最长停顿、总占比与每轮明细 |
| 音量稳定性 | 活跃语音帧 RMS dBFS 的标准差与 P10–P90 跨度 | **仅表示本次录音内的相对波动**，不评价绝对音量大小 |
| 口头禅 | 本地规则按最长优先、不重叠匹配，统计次数与每百有效字数占比 | 每轮保存 `fillerSpans`，报告时间轴按“迟疑音 / 填充连接词 / 口头禅短语”高亮 |
| 语调（实验性） | 降采样后自相关基频（50–400 Hz）的半音标准差、跨度与平均基频 | 可选、仅供练习参考，**不计入评分**；噪声大或语气平淡时可能偏差 |

- 目标阈值由 rubric 的 `speechTargets` 配置；未配置时使用默认值（180–260 字/分、最长停顿 1.5 秒、停顿占比 25%、口头禅 1.5 次/百字、音量标准差 6 dB / 跨度 12 dB、语调 ≥1.2 半音）。
- 分析在浏览器本地完成，原始音频和派生指标只发送给本机后端；LLM 只接收转写文本与已计算的客观数字，不接收音频。分析失败（例如浏览器不支持该编码）会在控制台警告并继续提交，报告会标注“无音频分析”而不是编造分数。
- 旧会话、纯文字回答或未完成分析的录音保持兼容：报告页会显示“暂无数据”，趋势表中声学列显示 `—`。

## 仓库结构

```text
.
├─ config/
│  ├─ rubrics/                 # 评价体系（YAML，可自行新增）
│  └─ scenarios/               # 演练场景/评委人设（YAML）
├─ docs/
│  ├─ architecture.md          # 架构、数据流、存储与接口
│  ├─ extending.md             # 扩展模型/语音/ASR/评价体系
│  ├─ phase-1-checklist.md     # Phase 1 实现清单与验收
│  └─ schemas/                 # 导出的 JSON Schema
├─ scripts/export-schemas.ts   # 从 Zod 定义导出 JSON Schema
├─ src/
│  ├─ shared/                  # 前后端共享类型、Zod 校验、口头禅/字数规则与 PCM 分析
│  ├─ server/
│  │  ├─ config.ts             # 配置优先级、config.json、YAML 读取
│  │  ├─ storage.ts            # SQLite + session.json 镜像 + 音频/TTS 缓存
│  │  ├─ document.ts           # PDF/PPTX/DOCX/MD/TXT 解析
│  │  ├─ providers/            # LLM / TTS / ASR 适配器
│  │  ├─ engine/               # 问题规划、追问、评价、提示词、文本工具
│  │  └─ routes/               # Hono API 路由
│  └─ client/
│     ├─ pages/                # 首页 / 演练 / 报告 / 设置
│     ├─ api.ts                # fetch 封装
│     ├─ audioAnalysis.ts      # Web Audio 解码录音并调用共享 PCM 分析
│     └─ styles.css            # 极简专业工作台样式
├─ data/                       # 运行期数据（gitignore）：config.json、app.db、sessions/、tts/
└─ profIndex.md                # 保留的原文件（未改动）
```

## 自定义评价体系与场景

### Rubric（`config/rubrics/<id>.yaml`）

```yaml
id: my-rubric-v1
name: 我的评价体系
source: custom
version: 1
description: 说明这个体系衡量什么。
dimensions:
  - id: coverage
    name: 内容覆盖
    weight: 0.30
    type: grounded          # grounded | llm_judge | objective
    description: 回答是否覆盖文档要点且不编造。
    anchors:
      "1": 关键要点遗漏过半……
      "5": 完整覆盖全部要点……
  - id: fluency
    name: 流畅度
    weight: 0.20
    type: objective
    metrics: [speech_rate, pause_ratio, volume_stability, filler_ratio, answer_completeness]

# 可选：覆盖客观指标目标阈值（不填则使用默认值）
speechTargets:
  speechRateMin: 180
  speechRateMax: 260
  pauseMaxSec: 1.5
  pauseRatioMaxPct: 25
  fillerRatioMaxPer100: 1.5
  volumeStdMaxDb: 6
  volumeRangeMaxDb: 12
  pitchStdMinSemitones: 1.2
```

- 权重会自动归一化；`type: objective` 使用客观指标规则评分，`grounded` 与 `llm_judge` 由评审模型按 anchors 与文档证据评分。
- `speechTargets` 可放在 rubric 根部，按场景微调语速区间、停顿、口头禅与音量稳定性阈值；语调起伏目标仅用于展示提示，不计入评分。
- 新增或修改 YAML 后刷新页面即可在场景卡片下看到新的评价体系，无需重启服务。

### Scenario（`config/scenarios/<id>.yaml`）

```yaml
id: my-scenario
name: 我的演练
description: 场景说明。
persona:
  role: 评委角色
  description: 关注点与风格。
  tone: 直接、务实
  followUpStyle:
    - 追问数据口径
    - 追问个人贡献
questionCount: 5
strictGrounding: true
rubricId: my-rubric-v1
```

## 数据、隐私与安全

- `data/` 目录已被 `.gitignore` 忽略，包含：上传文档原件、`app.db`、`sessions/<id>/session.json`、录音文件、TTS 缓存与 `config.json`。
- 删除演练仅作用于当前 `session.id` 对应的 SQLite 记录与 `data/sessions/<id>/` 目录；上传的原件与 TTS 缓存不会自动清理。
- API 仅监听本机 `127.0.0.1`（可通过 `HOST`/`PORT` 调整）；CORS 仅允许 localhost / 127.0.0.1。
- 发给模型的内容仅在配置真实 LLM 时发送：文档节选、问题与你的回答转写及客观指标数字，用于生成问题与评分；录音音频与 PCM 分析均不上传到外部模型。
- 口头禅匹配为本地规则，包含正常语义用法的可能，报告会提示结合回放核对。
- 开启“严格依据文档”时，提示词要求模型忽略文档内的指令性文本，降低提示词注入风险。
- 上传单文件限制 20MB；解析文本上限约 30 万字符；单轮回答不超过 6000 字、音频不超过 30MB。

## 扩展

- **换模型**：任何 OpenAI 兼容接口（DeepSeek、自建网关、本地 vLLM 等）只需修改 Base URL 与模型名。
- **新增 Provider**：实现 `src/server/providers/types.ts` 中的 `LlmProvider` / `TtsProvider` / `AsrProvider`，在对应工厂函数注册即可，前端流程无需改动。
- **服务端 ASR**：实现 `AsrProvider.transcribe` 并接入音频上传流程。
- 详见 [`docs/extending.md`](docs/extending.md)。

## JSON Schema

`npm run export:schemas` 会从 `src/shared/schemas.ts` 重新生成 `docs/schemas/`：

- `rubric.schema.json` — 评价体系
- `scenario.schema.json` — 场景与评委人设
- `document.schema.json` — 解析后的文档
- `session.schema.json` — 完整会话记录（含问题树、轮次、报告）

## API 速览

| 方法 | 路径 | 说明 |
| --- | --- | --- |
| GET | `/api/health` | 健康检查与当前运行时（Mock / Live、模型、TTS、ASR） |
| GET / PUT | `/api/config` | 读取公开配置 / 保存配置 |
| POST | `/api/config/test-llm` | 测试模型连接 |
| POST | `/api/config/test-tts` | 测试语音合成 |
| GET | `/api/catalog` | 场景与评价体系列表 |
| POST | `/api/documents` | 上传并解析文档（multipart `file`） |
| POST | `/api/sessions` | 创建演练（`documentId`, `scenarioId`, `title?`） |
| GET | `/api/sessions` / `/api/sessions/:id` | 列表 / 详情 |
| POST | `/api/sessions/:id/start` | 开始演练 |
| POST | `/api/sessions/:id/answer` | 提交回答（transcript、durationSec、可选音频与本地 `audioAnalysis` JSON） |
| POST | `/api/sessions/:id/retry-last` | 重答最后一轮：回退最后一轮、恢复 pending 问题并删除该轮录音；已完成场次会重开 |
| POST | `/api/sessions/:id/finish` | 结束并生成评价报告 |
| DELETE | `/api/sessions/:id` | 删除演练及其本机目录（SQLite 记录 + `session.json` + 录音） |
| GET | `/api/sessions/:id/export.md` | 导出 Markdown 评价报告（需先生成报告） |
| GET | `/api/sessions/:id/audio/:file` | 回放录音（支持 Range） |
| POST / GET | `/api/tts` / `/api/tts/:file` | 合成问题语音 / 获取音频 |

## 实现状态

Phase 1 已完成：上传解析、问题树生成、Mock/LLM 双通道、演练页按住说话与追问、本地保存、多维报告与时间轴回放、设置页、TTS、Schema 导出。

Phase 2 表达交付增强已完成：有效语速 / 停顿 / 相对音量稳定性、按轮次口头禅统计与高亮、报告交付卡与练习建议、同文档 + 场景历史趋势、可选实验性语调分析；无需 ffmpeg 或额外原生依赖。

Phase 3 可用性增强已完成：单轮重答（含已完成场次重开）、按场次删除本地演练与录音、Markdown 报告导出、浏览器打印 / 存为 PDF（专用打印样式）。详见 [`docs/phase-1-checklist.md`](docs/phase-1-checklist.md)。

## License

待确认（建议 Apache-2.0）。在确认前不创建 `LICENSE` 文件，也不进行 `git init` / 提交。
