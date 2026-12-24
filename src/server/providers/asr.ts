import type { AppConfig } from '../../shared/types.js';
import type { AsrProvider } from './types.js';

/**
 * Browser ASR runs in the client via the Web Speech API (`webkitSpeechRecognition`).
 * The server stores the final transcript and audio recording. To add local Whisper
 * or a cloud ASR later, implement `AsrProvider.transcribe` and switch on config.
 */
export class BrowserAsrProvider implements AsrProvider {
  readonly id = 'browser';
  readonly capabilities = { streaming: true, serverSide: false };
}

export function createAsrProvider(_config: AppConfig): AsrProvider {
  return new BrowserAsrProvider();
}
