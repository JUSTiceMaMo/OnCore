/** Provider contracts. Implementations live in llm.ts / tts.ts / asr.ts. */

export interface ChatMessage {
  role: 'system' | 'user' | 'assistant';
  content: string;
}

export interface ChatOptions {
  model?: string;
  temperature?: number;
  maxTokens?: number;
  /** Ask the endpoint for a JSON object when supported. */
  json?: boolean;
  timeoutMs?: number;
}

export interface LlmProvider {
  readonly id: string;
  readonly model: string;
  readonly isMock: boolean;
  chat(messages: ChatMessage[], options?: ChatOptions): Promise<string>;
}

export interface TtsResult {
  fileName: string;
  filePath: string;
  mime: string;
  voice: string;
  cached: boolean;
}

export interface TtsProvider {
  readonly id: string;
  readonly voice: string;
  synthesize(text: string): Promise<TtsResult>;
}

export interface AsrSegment {
  startSec: number;
  endSec: number;
  text: string;
}

export interface AsrResult {
  text: string;
  language?: string;
  segments?: AsrSegment[];
}

export interface AsrProvider {
  readonly id: string;
  readonly capabilities: { streaming: boolean; serverSide: boolean };
  /** Server-side providers implement this; browser ASR runs in the client. */
  transcribe?(
    audio: Uint8Array,
    mime: string,
    options?: { language?: string },
  ): Promise<AsrResult>;
}
