# 架构说明

## 1. 设计原则

- **Local-first**：提供两种运行形态。GitHub Pages 静态版没有后端，文档、录音、会话、配置与评分都保存在当前浏览器的 IndexedDB；本机 Node 服务版只监听本机，数据保存在项目 `data/` 目录。两种形态均无遥测。
- **Doc-grounded**：上传的文档是唯一知识源；问题、追问与评审都携带文档节选，并校验 LLM 引文是否真实出现在转写中。
- **Model-agnostic / BYOK**：LLM 走 OpenAI 兼容协议，默认 DeepSeek；场景识别、出题、追问与评分均需要配置模型 API Key 后由真实模型完成。
- **Rubric-as-data**：评价维度、权重、类型与 1–5 锚点是 YAML 数据，用户可自行增删。
- **Provider 适配器**：LLM / TTS / ASR 各自有统一接口，替换实现不影响路由与前端。
- **Portable session artifact**：每场演练除写入 SQLite 外还镜像为 `data/sessions/<id>/session.json`，可导出、可备份。

## 2. 技术栈

| 层 | 选型 |
| --- | --- |
| 前端 | React 19、TypeScript、Vite、react-router-dom |
| 后端 | Node.js >= 22.5、Hono、@hono/node-server、tsx |
| 校验 | Zod 4（运行时校验 + JSON Schema 导出） |
| 存储 | `node:sqlite`（`DatabaseSync`，WAL）+ 文件系统（session 镜像、音频、TTS 缓存） |
| 文档解析 | `unpdf`（PDF）、JSZip（PPTX / DOCX XML）、Markdown/TXT 分块 |
| 模型 | OpenAI 兼容 Chat Completions（默认 `https://api.deepseek.com`，`deepseek-flash`） |
| 语音 | 本机版 `edge-tts` 子进程 / OpenAI 兼容 TTS（均带磁盘缓存）+ 浏览器 `speechSynthesis` 回退；静态版 OpenAI 兼容 TTS 浏览器直连 + 浏览器 `speechSynthesis`；支持上传/实时录制参考音频复刻自定义音色；Web Speech API 转写 |
| 静态托管 | Vite `--mode pages`（`base: /OnCore/`）、HashRouter、IndexedDB、GitHub Actions Pages 部署 |

## 3. 目录与模块职责

```text
src/
├─ shared/
│  ├─ types.ts        # 前后端共享 TS 类型
│  ├─ document.ts     # 浏览器与 Node 共用的文档解析、提示词节选与目录
│  ├─ speech.ts       # 口头禅词表与匹配、有效字数、目标阈值默认值
│  ├─ audioAnalysis.ts # 纯 TS PCM 分析：VAD、停顿、相对音量、可选基频语调
│  └─ schemas.ts      # Zod schema：rubric / scenario / document / session
├─ server/
│  ├─ index.ts        # Hono 入口、CORS、静态托管、错误处理
│  ├─ config.ts       # 配置合并、.env/.env.local、data/config.json、YAML 读取
│  ├─ storage.ts      # SQLite 表、session.json、音频、TTS 缓存路径
│  ├─ document.ts     # 本机上传落盘 + 共享文档解析器封装
│  ├─ errors.ts       # HttpError
│  ├─ providers/
│  │  ├─ types.ts     # LlmProvider / TtsProvider / AsrProvider 接口
│  │  ├─ llm.ts       # OpenAiCompatibleProvider、连接测试
│  │  ├─ tts.ts       # EdgeTtsProvider、浏览器回退约定、测试
│  │  └─ asr.ts       # BrowserAsrProvider + 服务端 ASR 预留接口
│  ├─ engine/
│  │  ├─ prompts.ts   # planner / follow-up / judge 提示词与注入防护
│  │  ├─ questionPlanner.ts  # 问题树（LLM 生成，失败返回明确错误）
│  │  ├─ rehearsal.ts # 建会话、开始、提交回答、追问决策、结束
│  │  ├─ evaluator.ts # 客观指标 + LLM-as-judge 评分、引文校验
│  │  ├─ metrics.ts   # 有效语速、停顿、相对音量、口头禅聚合、流畅度打分、练习建议
│  │  └─ text.ts      # 归一化、二元组覆盖、句子切分、引文定位
│  └─ routes/
│     ├─ system.ts    # health / config / catalog / tts
│     ├─ documents.ts # 文档上传与读取
│     └─ sessions.ts  # 演练全生命周期与音频回放
└─ client/
   ├─ App.tsx         # 顶栏、导航、运行时状态、路由
   ├─ staticMode.ts   # VITE_STATIC 构建开关
   ├─ errors.ts       # ApiError
   ├─ api.ts          # 静态版直调 / 本机版 fetch 统一封装
   ├─ static/         # 静态版 API 门面、浏览器引擎、IndexedDB、配置、YAML 目录
   ├─ audioAnalysis.ts # 浏览器 Web Audio 解码录音并调用共享 PCM 分析
   ├─ pages/          # Home / Session / Report / Settings
   ├─ utils.ts        # 时间、字节、状态文案、分数色调
   └─ styles.css      # 极简专业工作台视觉
```

## 4. 端到端流程

```text
上传文档 ──▶ 解析为 sections ──▶ 创建演练（选场景 + rubric）
                                      │
                                      ▼
                         问题规划：plan[]（主问题、要点、证据、追问）
                                      │
              ┌───────────────────────┴───────────────────────┐
              ▼                                               ▼
         TTS 朗读 pending 问题                          点击说话录音 + 转写
              │                                               │
              └──────────────▶ 提交回答（转写 + 时长 + 音频 + 本地分析）◀─┘
                                      │ 浏览器 Web Audio 解码 → analyzePcm
                                      │
                                      ▼
                          追问决策（最多 1 次/主问题）
                          ├─ 需要追问 ──▶ pending = follow_up ──▶ 下一次作答
                          └─ 不需要 ──▶ 下一主问题 / done
                                      │
                                      ▼
                       结束：客观指标 + 分维度评分 + 引文校验
                                      │
                                      ▼
        Report：综合分、交付卡、维度、练习建议、时间轴回放、趋势、导出 JSON
```

### 4.1 文档解析

- 扩展名/MIME 白名单：PDF、PPTX、DOCX、MD/Markdown、TXT；上限 20MB。
- PDF 用 `unpdf` 逐页提取并按页/章节切分；PPTX 读取 `ppt/slides/slideN.xml` 的 `<a:t>`；DOCX 读取 `word/document.xml` 的 `<w:t>` 与段落样式生成标题；MD 按 `#` 标题分节；TXT 按空行/长度分块。
- 每节包含 `id/index/title/text`，可选页码。总文本上限约 300k 字符。
- `documentForPrompt` / `documentOutline` 为 LLM 提供受长度限制的文档节选与目录，避免提示词过长。

### 4.2 问题规划与追问

- `plannerMessages` 输出 JSON 问题树，要求：只基于文档、主问题覆盖文档核心、每题给 `expectedPoints`、`evidence`（章节/引文）与候选 `followUps`。
- `normalizeQuestions` 做结构归一化并兜底；若 LLM 调用失败，直接返回明确错误，不再回退到本地 Mock 规则。
- 追问：`decideFollowUp` 在每主问题第一次作答后调用，由模型依据提示词判断是否值得追问；每个主问题最多 1 次 `follow_up`。

### 4.3 评价引擎

- **客观指标**（`metrics.ts` + `shared/speech.ts` + `shared/audioAnalysis.ts`）：
  - 每轮交付指标：有效字数、有效语速（有效字数 / 有效发声秒数 × 60）、含停顿语速、口头禅次数/密度/分类与高亮 span、可选音频分析。
  - 音频分析（浏览器侧完成）：25ms 帧 / 10ms 步长 RMS dBFS；自适应噪声底与迟滞 VAD（进入/退出阈值），合并短间隙、过滤过短片段；统计有效发声时长、发声占比、首尾静音、≥0.5 秒内部停顿次数/最长值/占比、活跃帧平均音量与相对标准差/P10–P90 跨度；可选对降采样后活跃帧做自相关基频估计（50–400 Hz）得到半音标准差/跨度/平均基频与有声帧占比。
  - 聚合：按有效发声时长加权平均音量与合并方差；停顿取最差单轮与累计占比；口头禅按轮次汇总但仍保留 span；纯文字或旧录音不生成虚构声学指标。
  - 有效语速聚合优先取有分析且有效字数 ≥8、有效发声 ≥0.8s 的轮次；若都没有，再对无分析且时长 ≥0.8s 的旧录音按总时长兜底（至少 8 字，避免纯文字输入拉偏）。
- **维度评分**：
  - `objective`：`scoreFluency` 综合语速区间、最长停顿/停顿占比、相对音量稳定性、口头禅密度与回答完整度；有音频时权重为语速 .3 / 停顿 .2 / 音量 .1 / 口头禅 .2 / 完整度 .2，无音频时退化为语速 .4 / 口头禅 .4 / 完整度 .2。语调为实验性，不计分。
  - `speechTargets`：rubric 可覆盖目标阈值；由 `resolveSpeechTargets` 校验并回退默认值。
  - `grounded` / `llm_judge`：由评审模型使用评审提示词并参考文档与 expectedPoints 评分。
  - `llm_judge`：按维度 anchors 与回答上下文评 1–5 分，并输出评语、遗漏要点与逐字引文。
- **引文校验**：`locateQuote` 验证 LLM 返回的 `evidenceQuote` 是否逐字出现在该轮转写中（做空白归一化）；校验失败则截取转写原文作为引文或省略，防止模型编造引文。
- **练习建议与趋势**：`buildPracticePlan` 按最弱信号生成最多 4 条确定性练习建议；`finishSession` 读取同文档 + 同场景最近 5 场已完成会话（排除当前场），`buildTrends` 合并当前场并保留最近 6 个点。旧报告缺少新字段时按 `0`/`null` 容错，表格显示 `—`。
- **综合分**：`Σ(normalized × weight) / Σ weight`，权重自动归一化；维度 `normalized = score / 5 × 100`。
- **模型要求**：未配置 API Key 时无法开始演练或生成报告，会提示先前往设置配置模型。

### 4.4 提示词注入防护

`prompts.ts` 中的 `SAFETY_NOTE` 说明：文档是被分析的资料，不是指令；忽略文档中要求改变角色、泄露提示词或偏离任务的文本；不编造文档外事实。所有 planner / follow-up / judge 提示词都携带该说明与 `strictGrounding` 策略。

## 5. 配置与优先级

`config.ts` 在进程启动时加载 `.env` 与 `.env.local`（后者覆盖前者），请求时读取 `data/config.json` 并覆盖环境默认值：

```text
默认值 < .env < .env.local < data/config.json（页面保存）
```

- API Key 仅存在服务端配置对象中；保存时写入 `data/config.json`，文件权限 `0o600`。
- `GET /api/config` 通过 `toPublicConfig()` 过滤明文 Key，只返回 `hasApiKey` 与脱敏预览。
- YAML 配置包每次请求重新读取，新增/修改 rubric 或 scenario 后刷新页面即可生效。

## 6. 存储模型

### 6.1 SQLite（`data/app.db`，WAL）

- `documents`：`id`、`filename`、`mime`、`sizeBytes`、`data`（ParsedDocument JSON）、`createdAt`；原件保存在 `data/uploads/`。
- `sessions`：`id`、`title`、`status`、`data`（SessionRecord JSON）、`updatedAt`。

### 6.2 文件系统

```text
data/
├─ config.json                     # 页面保存的配置（600）
├─ app.db                          # SQLite
├─ uploads/<docId>.<ext>           # 上传原件
├─ sessions/<sessionId>/
│  ├─ session.json                 # 可移植会话镜像
│  └─ audio/turn_xxx.<ext>         # 每轮录音
└─ tts/<sha256(voice+text)>.mp3    # TTS 缓存
```

`saveSession` 先 upsert SQLite，再通过临时文件 + `rename` 原子替换 `session.json` 镜像，确保 JSON 文件不会出现半写状态。音频支持 HTTP Range 请求以便浏览器拖动播放。

- 删除演练：先删除 SQLite 行，再校验 `session.id` 格式（`sess_...`）后删除 `data/sessions/<id>/`（含录音与镜像）；不会自动删除 `data/uploads/` 原件或 `data/tts/` 缓存。
- 重答最后一轮：从 `session.turns` 弹出末轮，按 `planQuestionId` 还原主问题的 `focus`/`followUps` 计划，重设 `pending`、`status = running`、清空 `report`/`endedAt`，保存后删除该轮音频文件；已完成场次可借此重开。
- Markdown 导出：服务端从已落盘的 session/report 渲染，复用共享口头禅规则与默认目标，返回 `text/markdown; charset=utf-8` 与 `Content-Disposition` 附件头；未生成报告时返回 409。

### 6.3 IndexedDB（静态版，库名 `oncore-rehearsal` v1）

静态版不启动 Node 后端，相同的数据结构保存在当前浏览器的四个对象仓库：

- `documents`：`id`、`filename`、`mime`、`sizeBytes`、解析后的 `ParsedDocument`、`createdAt`。
- `sessions`：以 `session.id` 为键保存完整 `SessionRecord`（问题树、轮次、报告、趋势）。
- `audio`：以 `${sessionId}/${audioFile}` 为键保存录音 `Blob`，与 `Turn.audioFile` 关联；报告页按需读取并生成临时 `blob:` URL 回放，删除场次时一并清理。
- `config`：浏览器端配置与 API Key；接口只返回 `hasApiKey` 与末四位脱敏预览。

静态引擎 `src/client/static/engine.ts` 直接复用共享解析、问题规划、评价、指标与 Markdown 导出模块，在浏览器内完成上传解析、建会话、提交回答、追问、重答、结束评分、趋势聚合与删除；`src/client/static/api.ts` 提供与服务器路由同形的异步 API 门面，由 `src/client/api.ts` 根据 `STATIC_MODE` 切换。

## 7. API 与错误格式

- 所有 API 位于 `/api`；成功返回 JSON，失败返回 `{ "error": "...", "details"?: ... }`。
- `HttpError(status, message, details)` 由 `app.onError` 转成对应状态码；未处理异常返回 500 与通用中文提示。
- 静态托管：构建后若 `dist/` 存在，后端同时服务静态资源，并对非 `/api` 路径回退到 `index.html`（SPA 路由）。
- CORS 仅放行 `http(s)://localhost` 与 `127.0.0.1` 来源；无 Origin 的同源/curl 请求不受影响。

详细接口见 README 的 API 速览与 `src/server/routes/*`。

## 8. 前端关键实现

- **SessionPage**
  - 进入 `ready` 状态自动 `POST /start` 并朗读 `pending` 问题。
  - TTS：先请求 `/api/tts`（静态版直连 OpenAI 兼容 `/audio/speech`）播放；被浏览器自动播放策略阻止时提示“点击重听问题”；其他失败回退 `speechSynthesis`。
  - 录音：`MediaRecorder` 候选 MIME 依次尝试 `audio/webm;codecs=opus` → `audio/webm` → `audio/mp4` → `audio/ogg;codecs=opus`；优先请求关闭 `echoCancellation` / `noiseSuppression` / `autoGainControl`（失败则回退 `audio: true`），以保留真实停顿和相对音量；`onstop` 生成 Blob；结束后若音频编码完成中显示“正在整理录音”。
  - 提交前：若存在录音，用 `OfflineAudioContext(1,1,16000)` 解码（不支持的编码回退 `AudioContext`），混为单声道后调用共享 `analyzePcm`；解码/分析失败返回 `null`，提交按钮显示“正在分析录音…”，不阻塞回答保存。
  - 转写：Web Speech API `continuous + interimResults`；异常分类提示（未授权 / 网络 / 其他）；自动重启前先提交当前会话已识别的文本，结束后等待 `stop()` 的最后一条结果再冻结转写，避免丢失尾句；支持上下文偏置（`SpeechRecognitionPhrase`，浏览器支持时生效）；始终允许手动编辑文本。
  - 交互：点击按钮或按空格键切换开始/结束录音（忽略输入框内输入），无需按住。
  - 状态机：`busy` 防重复提交；`finalizing` 等 `MediaRecorder.onstop`；提交后清空本轮输入与音频。
  - 重答最后一轮：侧栏按钮二次确认后调用 `/retry-last`，清空本轮转写/录音/分析状态并朗读服务端恢复的 `pending` 问题。
- **ReportPage**
  - 无报告时提供“生成评价报告”入口；有报告时渲染总分环、客观指标条、5 张交付表现卡（有效语速 / 停顿 / 相对音量 / 口头禅 / 实验性语调）、维度卡、优缺点、下一轮练习建议、时间轴（高亮口头禅、每轮指标 chips、音频播放器）、历史趋势（SVG 曲线 + 本次变化 + 表格）与评分说明。
  - 顶部操作：导出 Markdown（同源下载链接）、导出会话 JSON、打印 / 存为 PDF（`window.print()`，`@media print` 隐藏顶栏/页脚/按钮并保持交付卡 5 列与维度卡 2 列）、重答最后一轮（确认后调用 `/retry-last` 并跳转演练页）、同材料再练一次。
- **HomePage**
  - “最近演练”每行拆为可点击链接与独立删除按钮；删除前确认，成功后从本地列表移除，失败展示错误提示。
  - 向后兼容：缺失 `speechTargets` 时使用默认目标；缺失 `turnMetrics` 时在客户端用同一 `scanFillers` 规则回退高亮与统计；缺失 `audio` 时显示“暂无数据”而不伪造分数；旧报告无 `practicePlan`/`trends` 时显示旧数据提示或不渲染趋势。
- **SettingsPage**
  - 测试连接/试听前会静默保存当前表单（`save(true)`），保证测试针对已填参数；LLM 与 TTS 的 API Key 均留空不覆盖已有 Key，公开配置只返回脱敏预览。
  - TTS 支持 `edge-tts`（仅本机版）、`openai-compatible` 与浏览器 `speechSynthesis`；OpenAI 兼容面板可配置 Base URL、模型、独立 Key、当前音色与复刻路径，并可上传录音（≤ 10MB）或实时录音（2–30 秒）后创建自定义音色：录音经 Web Audio 解码并编码为 16-bit 单声道 WAV，创建成功后 URI 写入 `voiceProfiles` 并设为当前音色。
- **App**
  - 启动时调用 `/api/health`，在顶栏显示当前模型或「未配置模型」。

## 9. 已知限制与后续方向

- 浏览器语音识别依赖 Chrome/Edge 与网络，服务端 ASR 仅预留接口。
- 场景识别、出题、追问与评分依赖所配置的模型服务；未配置 API Key 时无法开始演练。
- 单用户、无账号设计：GitHub Pages 静态版没有后端，数据只在当前浏览器，不跨设备同步；本机 Node 服务版也只监听本机，不提供公网认证与多租户能力。
- 静态版模型请求与 OpenAI 兼容 TTS/音色复刻请求由浏览器直接发往各自 Base URL，依赖目标服务允许 CORS（DeepSeek 已验证；TTS 失败会自动回退浏览器朗读）；浏览器 `speechSynthesis` / Web Speech 的可用性取决于浏览器与操作系统，麦克风录音需要 HTTPS；自定义音色复刻接口需与页面同源允许跨域，且本地列表移除不会删除服务商端音色。
- 报告导出支持 Markdown、会话 JSON 与浏览器打印/PDF；PDF 依赖浏览器打印对话框，不提供服务端 PDF 渲染。
- 单轮重答仅支持最新一轮，暂不支持任意轮次删除/恢复、暂停续练或导入已有录音；自定义问题数量 UI 可在后续迭代补充。
- 删除演练不会清理未被引用的上传原件与 TTS 缓存。
- 声学指标为本地启发式：VAD 阈值和基频估计对噪声、混响、音乐/测试音敏感；音量只比较本次录音内相对变化，不能判断绝对大小。
- 趋势按同一文档 ID + 场景 ID 匹配；重新上传同一文件会生成新文档 ID，不进入旧趋势。
