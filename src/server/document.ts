import type { ParsedDocument } from '../shared/types.js';
import {
  DocumentParseError,
  documentForPrompt,
  documentOutline,
  parseDocument,
  type DocumentUploadInput,
} from '../shared/document.js';
import { HttpError } from './errors.js';
import { newId, saveDocument, saveUploadOriginal } from './storage.js';

export type UploadInput = DocumentUploadInput;

export async function parseUpload(input: UploadInput): Promise<ParsedDocument> {
  let doc: ParsedDocument;
  try {
    doc = await parseDocument(input, {
      id: newId('doc'),
      createdAt: new Date().toISOString(),
    });
  } catch (error) {
    if (error instanceof DocumentParseError) throw new HttpError(error.status, error.message);
    throw error;
  }

  saveUploadOriginal(doc.id, input.filename, input.bytes);
  saveDocument(doc);
  return doc;
}

export { documentForPrompt, documentOutline };
