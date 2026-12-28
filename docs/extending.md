# 扩展指南

项目把「模型、语音合成、语音识别、评价体系、场景」都做成可替换层。大多数扩展不需要改前端。

> 运行形态说明：**GitHub Pages 静态版**没有 Node 后端，模型与 OpenAI 兼容 TTS 在设置页配置并由浏览器直接请求（需目标服务允许 CORS，TTS 失败会回退浏览器 `speechSynthesis`），ASR 使用 Web Speech API；修改 `config/` 下 YAML 后需重新运行 `npm run build:pages`。下文中的 `.env.local`、Provider 适配器和 `src/server/` 扩展适用于本机 Node 服务版。

## 1. 接入新的 LLM（OpenAI 兼容）

如果目标服务兼容 `/chat/completions`（DeepSeek、OpenAI、Ollama、vLLM、LiteLLM 网关等）：

1. 在设置页或 `.env.local` 填写：
   ```dotenv
   LLM_PROVIDER=openai-compatible
   LLM_BASE_URL=https://your-endpoint.example.com/v1
   LLM_API_KEY=...
   LLM_MODEL=your-model
   LLM_JUDGE_MODEL=your-judge-model   # 留空或与上面一致也可以
   ```
2. `OpenAiCompatibleProvider` 会自动补全 `/chat/completions`；如果已经填写完整路径则直接使用。
3. 点击设置页“保存并测试连接”，确认延迟与回复正常。

差异点：
- 若模型不支持 `response_format: { type: "json_object" }`，`OpenAiCompatibleProvider` 会在 400 时自动去掉该参数重试一次；代码中还使用宽松 JSON 解析（`parseJsonLoose`）容忍代码块包裹。
- 若服务要求非 Bearer 认证或特殊请求体，复制 `src/server/providers/llm.ts` 中的 `OpenAiCompatibleProvider` 新建一个 `LlmProvider` 实现，并在 `createLlmProvider` 中注册。

### 自定义 LlmProvider

接口定义（`src/server/providers/types.ts`）：

```ts
export interface LlmProvider {
  readonly id: string;
  readonly model: string;
  readonly isMock: boolean;
  chat(messages: ChatMessage[], options?: ChatOptions): Promise<string>;
}
```

要求：
- `chat` 返回原始文本；对 `json: true` 的调用，引擎会自行解析 JSON 并在解析失败时回退。
- Mock 模式的 `isMock` 为 `true`、`chat` 抛出错误，由 `questionPlanner` / `rehearsal` / `evaluator` 走本地规则。
- 建议设置超时（默认 45s）并抛出可读的错误信息。

## 2. 添加评价维度或新评价体系

评价体系是 `config/rubrics/*.yaml`，无需改代码。

### 维度类型

| type | 评分方式 | 需要的字段 |
| --- | --- | --- |
| `grounded` | 文档要点覆盖 + 评审模型核对 | `anchors`，建议提供 `description` |
| `llm_judge` | 评审模型按 anchors 评分 | `anchors` 必须覆盖 1–5 档 |
| `objective` | 本地规则（当前用于流畅度） | `metrics` 仅作说明；`scoreFluency` 综合有效语速、停顿、相对音量、口头禅与完整度 |

- `weight` 是 0–1 的相对权重，综合分按 `Σ(weight) ` 自动归一化，不必严格加总为 1。
- `speechTargets` 可在 rubric 根部覆盖交付指标目标（未填字段使用默认值）：
  ```yaml
  speechTargets:
    speechRateMin: 180          # 有效语速下限（字/分钟）
    speechRateMax: 260          # 有效语速上限
    pauseMaxSec: 1.5            # 单次最长内部停顿参考
    pauseRatioMaxPct: 25        # 停顿总时长占录音时长上限
    fillerRatioMaxPer100: 1.5   # 每百有效字数的口头禅上限
    volumeStdMaxDb: 6           # 活跃语音相对音量标准差上限
    volumeRangeMaxDb: 12        # P10–P90 相对音量跨度上限
    pitchStdMinSemitones: 1.2   # 语调起伏参考下限（实验性，不计分）
  ```
  其中 `speechRateMax <= speechRateMin` 时服务端会把上限修正为下限 + 40；非法或非正数回退默认值。音量指标始终是同一段录音内的相对变化，不随阈值变成绝对音量评价。
- 维度 `id` 在同一个 rubric 内唯一；`coverage` / `fluency` 等内置 id 会命中对应的 Mock 启发式，其它 id 会使用通用 Mock 评分。
- 新增 rubric 后，在 `config/scenarios/*.yaml` 中把 `rubricId` 指向新 `id`。
- 用 `npm run export:schemas` 可导出最新 Schema 到 `docs/schemas/`。

### 示例：增加“风险意识”维度

```yaml
  - id: risk_awareness
    name: 风险意识
    weight: 0.10
    type: llm_judge
    description: 是否主动识别方案风险、边界条件与应对措施。
    anchors:
      "1": 完全不提风险，或盲目乐观。
      "2": 只提泛泛风险，没有对应措施。
      "3": 能指出主要风险并给出一般性应对。
      "4": 能结合文档场景说明风险与缓解方案。
      "5": 主动区分高概率/高影响风险，给出验证方式与兜底计划。
```

提示：新增维度会占用评审输出 token 与延迟，建议总维度数控制在 4–7 个。

## 3. 新增演练场景与评委人设

在 `config/scenarios/` 新增 YAML：

```yaml
id: interview-prep
name: 技术面试模拟
description: 模拟面试官围绕项目经历与系统设计逐题追问。
persona:
  role: 高级面试官
  description: 关注技术深度、取舍与边界条件，会连续追问“为什么”。
  tone: 冷静、追问到底
  followUpStyle:
    - 追问方案的备选与取舍
    - 追问容量、延迟与失败场景
    - 要求给出量化指标
questionCount: 6
strictGrounding: true
rubricId: tech-review-v1
```

`persona` 会进入 planner / follow-up / judge 提示词；`questionCount` 决定问题树上限；`strictGrounding` 控制是否允许超出文档的通用追问；`rubricId` 必须存在，否则创建会话会返回 400。

## 4. 扩展 TTS

接口定义：

```ts
export interface TtsProvider {
  readonly id: string;
  readonly voice: string;
  synthesize(text: string): Promise<TtsResult>;
}
```

当前内置实现：
- `EdgeTtsProvider`：通过 `spawn` 调用 edge-tts 可执行文件，把结果缓存为 `data/tts/<sha256(provider:voice:model:text)>.mp3`；路由层会把它暴露为 `/api/tts/<hash>.mp3`。
- `OpenAiCompatibleTtsProvider`：向 `{baseUrl}/audio/speech` 发送 OpenAI 兼容 JSON 请求（`model` / `input` / `voice` / `response_format: "mp3"`），独立 TTS API Key 以 Bearer 传递；同样缓存到 `data/tts/`。共享请求与复刻上传逻辑位于 `src/shared/tts.ts`，静态版浏览器直接复用，无需改前端。
- 自定义音色复刻：`POST /api/tts/clone`（本机）或浏览器直连（静态版）调用 `{baseUrl}/{clonePath}`，multipart 字段为 `file`、`customName`、`text`，默认兼容 SiliconFlow `POST /v1/uploads/audio/voice` 返回 `{ "uri": "speech:..." }`；返回的 URI 会保存进 `config.tts.voiceProfiles` 并可直接作为 `voice` 使用。若接入的服务字段/响应不同，只需调整 `uploadOpenAiCompatibleVoice`（共享）或扩展 Provider。

接入其它云端 TTS 的步骤：
1. 新建实现类，使用 `PATHS.tts` 保存音频并返回 `TtsResult`（`fileName` 必须匹配 `/api/tts/:file` 允许的 `^[a-f0-9]{16,64}\.mp3$`，若输出其它格式需同步调整路由）。
2. 在 `createTtsProvider(config)` 中根据 `config.tts.provider` 返回新实例。
3. 若失败，保持抛出错误即可：`/api/tts` 会返回 `502` 与 `fallback: "browser"`，前端自动改用 `speechSynthesis`。
4. 在 `src/shared/types.ts` 的 `TtsConfig` / `TtsProviderKind`、`src/shared/tts.ts` 的校验逻辑与设置页增加对应选项。

## 5. 扩展 ASR（服务端转写）

首版 ASR 在浏览器完成，服务端只保存录音。接口已为服务端转写预留：

```ts
export interface AsrProvider {
  readonly id: string;
  readonly capabilities: { streaming: boolean; serverSide: boolean };
  transcribe?(
    audio: Uint8Array,
    mime: string,
    options?: { language?: string },
  ): Promise<AsrResult>;
}
```

实现思路：
1. 在 `src/server/providers/asr.ts` 新增类（例如调用 Whisper / 阿里云 / 讯飞），实现 `transcribe`，`capabilities.serverSide = true`。
2. 在 `createAsrProvider` 中注册。
3. 在 `POST /api/sessions/:id/answer` 或新增的 `/api/asr` 路由中，当 `transcript` 为空且上传了音频时调用 `transcribe`，把结果作为该轮转写。
4. 前端保留手动文本兜底，服务端转写失败时不影响提交。

## 6. 新增文档解析格式

`src/server/document.ts` 的 `parseUpload` 按扩展名分发：
- 文本格式：直接编码识别与分块；
- 二进制 Office：目前用 JSZip 读取 XML，可复用该模式解析 XLSX（`xl/sharedStrings.xml` + `xl/worksheets/sheetN.xml`）；
- 扫描版 PDF 需要 OCR，不在当前依赖内，可在解析失败时提示用户先转文字。

新增格式时同时更新：
- `src/server/document.ts` 中的扩展名/MIME 白名单与解析分支；
- `src/client/pages/HomePage.tsx` 的 `ACCEPT` 与提示文案；
- README 的格式说明。

## 7. 新增 API 路由

路由文件位于 `src/server/routes/`，使用 Hono：

```ts
export const myRoutes = new Hono();
myRoutes.get('/my-endpoint', (c) => c.json({ ok: true }));
```

在 `src/server/index.ts` 中通过 `app.route('/api', myRoutes)` 挂载；错误统一 `throw new HttpError(400, '...')`，由 `app.onError` 转换。涉及请求体时建议用 Zod `safeParse` 并返回可读中文错误。

## 8. 前端扩展点

- **新增页面**：在 `src/client/pages/` 新建组件，在 `src/client/App.tsx` 的 `<Routes>` 注册；样式加到 `src/client/styles.css`，尽量使用既有 CSS 变量（`--accent`、`--line`、`--muted` 等）以保持视觉一致。
- **新增 API 调用**：在 `src/client/api.ts` 的 `api` 对象中封装，统一处理错误信息。
- **新增口头禅或声学规则**：口头禅词表/分类在 `src/shared/speech.ts`，PCM 帧长、VAD 阈值、停顿阈值与基频范围在 `src/shared/audioAnalysis.ts`；两者均为前后端共享的纯 TS，修改后报告聚合（`src/server/engine/metrics.ts`）与客户端高亮自动一致。修改 `TurnAudioAnalysis` 等结构时请同步更新 `src/shared/types.ts`、`src/shared/schemas.ts` 并重新运行 `npm run export:schemas`。
- **主题**：`styles.css` 顶部 `:root` 是设计令牌；当前为浅色纸张 + 深墨绿 accent。可在此基础上扩展深色主题（`prefers-color-scheme` + 覆盖变量），避免在组件里写死颜色。
