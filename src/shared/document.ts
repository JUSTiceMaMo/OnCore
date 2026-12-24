/**
 * Browser-safe document parsing helpers shared by the Node server and the
 * client-only GitHub Pages build. No Node built-ins may be imported here.
 */
import JSZip from 'jszip';
import { extractText } from 'unpdf';
import type { DocumentSection, ParsedDocument } from './types.js';

export const MAX_DOC_CHARS = 300_000;
export const MAX_UPLOAD_BYTES = 20 * 1024 * 1024;

export interface DocumentUploadInput {
  filename: string;
  mime: string;
  bytes: Uint8Array;
}

export class DocumentParseError extends Error {
  status: number;
  constructor(status: number, message: string) {
    super(message);
    this.name = 'DocumentParseError';
    this.status = status;
  }
}

function extname(filename: string): string {
  const base = filename.split(/[\\/]/).pop() ?? '';
  const dot = base.lastIndexOf('.');
  return dot > 0 ? base.slice(dot).toLowerCase() : '';
}

function baseName(filename: string, ext: string): string {
  const base = filename.split(/[\\/]/).pop() ?? '';
  if (ext && base.toLowerCase().endsWith(ext)) return base.slice(0, -ext.length);
  const dot = base.lastIndexOf('.');
  return dot > 0 ? base.slice(0, dot) : base;
}

function decodeXmlEntities(value: string): string {
  return value
    .replace(/&lt;/g, '<')
    .replace(/&gt;/g, '>')
    .replace(/&quot;/g, '"')
    .replace(/&apos;/g, "'")
    .replace(/&#(\d+);/g, (_, code: string) => String.fromCodePoint(Number(code)))
    .replace(/&#x([0-9a-fA-F]+);/g, (_, code: string) => String.fromCodePoint(parseInt(code, 16)))
    .replace(/&amp;/g, '&');
}

function cleanText(input: string): string {
  return input
    .replace(/\r\n?/g, '\n')
    .replace(/[\u0000-\u0008\u000b\u000c\u000e-\u001f\u007f]/g, ' ')
    .replace(/[ \t]+\n/g, '\n')
    .replace(/\n{3,}/g, '\n\n')
    .trim();
}

function shortTitle(text: string, fallback: string): string {
  const line = text
    .split('\n')
    .map((item) => item.trim())
    .find(Boolean);
  if (!line) return fallback;
  const plain = line.replace(/^#{1,6}\s*/, '').replace(/^[-*•]\s*/, '').trim();
  return plain.length > 42 ? `${plain.slice(0, 42)}…` : plain;
}

interface TextBlock {
  text: string;
  heading?: boolean;
}

function sectionsFromBlocks(blocks: TextBlock[], fallbackTitle: string): DocumentSection[] {
  const raw: { title: string; lines: string[] }[] = [];
  let current: { title: string; lines: string[] } | null = null;

  for (const block of blocks) {
    const text = block.text.trim();
    if (!text) continue;
    if (block.heading) {
      current = { title: text.replace(/^#{1,6}\s*/, '').trim() || fallbackTitle, lines: [] };
      raw.push(current);
    } else {
      if (!current) {
        current = { title: fallbackTitle, lines: [] };
        raw.push(current);
      }
      current.lines.push(text);
    }
  }

  return raw
    .map((item, index) => ({
      title: item.title,
      text: item.lines.join('\n').trim(),
      index,
    }))
    .filter((item) => item.text.length > 0 || item.title.length > 0)
    .map((item) => ({
      id: `sec_${item.index + 1}`,
      index: item.index,
      title: item.title,
      text: item.text || item.title,
    }));
}

function sectionsFromPlainText(text: string, fallbackTitle: string): DocumentSection[] {
  const lines = text.split('\n');
  const hasMarkdownHeadings = lines.some((line) => /^#{1,6}\s+\S/.test(line));
  if (hasMarkdownHeadings) {
    const blocks: TextBlock[] = [];
    for (const line of lines) {
      if (/^#{1,6}\s+\S/.test(line)) {
        blocks.push({ text: line.replace(/^#{1,6}\s+/, ''), heading: true });
      } else if (line.trim()) {
        blocks.push({ text: line });
      }
    }
    const sections = sectionsFromBlocks(blocks, fallbackTitle);
    if (sections.length > 0) return sections;
  }

  // No headings: group paragraphs into chunks so retrieval and quoting stay focused.
  const paragraphs = text
    .split(/\n{2,}/)
    .map((item) => item.trim())
    .filter(Boolean);
  const chunks: string[] = [];
  let buffer = '';
  for (const paragraph of paragraphs) {
    if (buffer && buffer.length + paragraph.length > 1600) {
      chunks.push(buffer.trim());
      buffer = '';
    }
    buffer += `${paragraph}\n\n`;
  }
  if (buffer.trim()) chunks.push(buffer.trim());

  return chunks.map((chunk, index) => ({
    id: `sec_${index + 1}`,
    index,
    title: index === 0 ? shortTitle(chunk, fallbackTitle) : `第 ${index + 1} 部分`,
    text: chunk,
  }));
}

async function parsePdf(bytes: Uint8Array): Promise<{ sections: DocumentSection[]; pageCount: number }> {
  const result = await extractText(new Uint8Array(bytes), { mergePages: false });
  const pages = Array.isArray(result.text) ? result.text : [result.text];
  const sections: DocumentSection[] = [];
  pages.forEach((pageText, index) => {
    const text = cleanText(pageText);
    if (!text) return;
    sections.push({
      id: `sec_${sections.length + 1}`,
      index: sections.length,
      title: shortTitle(text, `第 ${index + 1} 页`),
      text,
      pageStart: index + 1,
      pageEnd: index + 1,
    });
  });
  return { sections, pageCount: result.totalPages };
}

async function parsePptx(bytes: Uint8Array): Promise<{ sections: DocumentSection[]; pageCount: number }> {
  const zip = await JSZip.loadAsync(bytes);
  const slideFiles = Object.keys(zip.files)
    .map((name) => {
      const match = name.match(/^ppt\/slides\/slide(\d+)\.xml$/);
      return match ? { name, number: Number(match[1]) } : null;
    })
    .filter((item): item is { name: string; number: number } => item !== null)
    .sort((a, b) => a.number - b.number);

  const sections: DocumentSection[] = [];
  for (const slide of slideFiles) {
    const xml = await zip.files[slide.name].async('string');
    const paragraphMatches = xml.match(/<a:p(?:\s[^>]*)?>[\s\S]*?<\/a:p>/g) ?? [];
    const paragraphs: string[] = [];
    for (const paragraphXml of paragraphMatches) {
      const textMatches = paragraphXml.match(/<a:t(?:\s[^>]*)?>([\s\S]*?)<\/a:t>/g) ?? [];
      const text = textMatches
        .map((item) => decodeXmlEntities(item.replace(/^<a:t(?:\s[^>]*)?>/, '').replace(/<\/a:t>$/, '')))
        .join('');
      if (text.trim()) paragraphs.push(text.trim());
    }
    const text = cleanText(paragraphs.join('\n'));
    if (!text) continue;
    sections.push({
      id: `sec_${sections.length + 1}`,
      index: sections.length,
      title: shortTitle(text, `幻灯片 ${slide.number}`),
      text,
      pageStart: slide.number,
      pageEnd: slide.number,
    });
  }
  return { sections, pageCount: slideFiles.length };
}

async function parseDocx(bytes: Uint8Array, fallbackTitle: string): Promise<{ sections: DocumentSection[] }> {
  const zip = await JSZip.loadAsync(bytes);
  const documentFile = zip.file('word/document.xml');
  if (!documentFile) throw new DocumentParseError(422, 'DOCX 文件结构异常：缺少 word/document.xml');

  const xml = await documentFile.async('string');
  const paragraphMatches = xml.match(/<w:p(?:\s[^>]*)?>[\s\S]*?<\/w:p>/g) ?? [];
  const blocks: TextBlock[] = [];

  for (const paragraphXml of paragraphMatches) {
    const styleMatch = paragraphXml.match(/<w:pStyle[^>]*w:val="([^"]+)"/);
    const style = styleMatch?.[1] ?? '';
    const isHeading = /^(Heading[1-6]|Title|Subtitle)$/i.test(style);
    const textMatches = paragraphXml.match(/<w:t(?:\s[^>]*)?>([\s\S]*?)<\/w:t>/g) ?? [];
    const text = textMatches
      .map((item) => decodeXmlEntities(item.replace(/^<w:t(?:\s[^>]*)?>/, '').replace(/<\/w:t>$/, '')))
      .join('');
    if (text.trim()) blocks.push({ text: text.trim(), heading: isHeading });
  }

  let sections = sectionsFromBlocks(blocks, fallbackTitle);
  if (sections.length === 0) {
    const fullText = cleanText(blocks.map((block) => block.text).join('\n'));
    sections = sectionsFromPlainText(fullText, fallbackTitle);
  }
  return { sections };
}

function normalizeMime(filename: string, provided: string): string {
  const ext = extname(filename);
  if (ext === '.pdf') return 'application/pdf';
  if (ext === '.pptx') return 'application/vnd.openxmlformats-officedocument.presentationml.presentation';
  if (ext === '.docx') return 'application/vnd.openxmlformats-officedocument.wordprocessingml.document';
  if (ext === '.md' || ext === '.markdown') return 'text/markdown';
  if (ext === '.txt') return 'text/plain';
  return provided || 'application/octet-stream';
}

export interface ParseDocumentMeta {
  id: string;
  createdAt: string;
}

export async function parseDocument(input: DocumentUploadInput, meta: ParseDocumentMeta): Promise<ParsedDocument> {
  if (input.bytes.byteLength > MAX_UPLOAD_BYTES) {
    throw new DocumentParseError(413, `文件过大，当前上限为 ${MAX_UPLOAD_BYTES / 1024 / 1024}MB`);
  }
  if (input.bytes.byteLength === 0) {
    throw new DocumentParseError(400, '文件内容为空');
  }

  const ext = extname(input.filename);
  const mime = normalizeMime(input.filename, input.mime);
  const fallbackTitle = baseName(input.filename, ext) || '未命名文档';
  let sections: DocumentSection[] = [];
  let pageCount: number | undefined;

  try {
    if (ext === '.pdf') {
      const result = await parsePdf(input.bytes);
      sections = result.sections;
      pageCount = result.pageCount;
    } else if (ext === '.pptx') {
      const result = await parsePptx(input.bytes);
      sections = result.sections;
      pageCount = result.pageCount;
    } else if (ext === '.docx') {
      const result = await parseDocx(input.bytes, fallbackTitle);
      sections = result.sections;
    } else if (ext === '.md' || ext === '.markdown' || ext === '.txt') {
      const text = cleanText(new TextDecoder('utf-8').decode(input.bytes));
      sections = sectionsFromPlainText(text, fallbackTitle);
    } else {
      throw new DocumentParseError(415, '暂不支持该文件类型，请上传 PDF、PPTX、DOCX、Markdown 或 TXT');
    }
  } catch (error) {
    if (error instanceof DocumentParseError) throw error;
    throw new DocumentParseError(422, `文档解析失败：${error instanceof Error ? error.message : String(error)}`);
  }

  sections = sections.map((section, index) => ({
    ...section,
    id: `sec_${index + 1}`,
    index,
  }));

  let totalChars = sections.reduce((sum, section) => sum + section.text.length, 0);
  if (totalChars < 20) {
    const hint = ext === '.pdf' ? '（如果是扫描版 PDF，需要 OCR，当前版本尚未接入）' : '';
    throw new DocumentParseError(422, `未能从文档中提取到足够的文字内容${hint}`);
  }

  if (totalChars > MAX_DOC_CHARS) {
    let remaining = MAX_DOC_CHARS;
    const trimmed: DocumentSection[] = [];
    for (const section of sections) {
      if (remaining <= 0) break;
      const text = section.text.slice(0, remaining);
      trimmed.push({ ...section, text });
      remaining -= text.length;
    }
    sections = trimmed;
    totalChars = sections.reduce((sum, section) => sum + section.text.length, 0);
  }

  return {
    id: meta.id,
    filename: input.filename,
    mime,
    sizeBytes: input.bytes.byteLength,
    charCount: totalChars,
    pageCount,
    sections,
    createdAt: meta.createdAt,
  };
}

/** Compact, section-labelled representation used as grounding context for prompts. */
export function documentForPrompt(doc: ParsedDocument, maxChars = 14_000): string {
  const header = `文档：${doc.filename}（${doc.sections.length} 个章节，约 ${doc.charCount} 字）`;
  let output = `${header}\n`;
  for (const section of doc.sections) {
    const pageLabel =
      section.pageStart !== undefined
        ? section.pageEnd !== undefined && section.pageEnd !== section.pageStart
          ? `，第 ${section.pageStart}-${section.pageEnd} 页`
          : `，第 ${section.pageStart} 页`
        : '';
    const block = `\n[${section.id}] ${section.title}${pageLabel}\n${section.text}\n`;
    if (output.length + block.length > maxChars) {
      const remaining = maxChars - output.length;
      if (remaining > 200) output += `${block.slice(0, remaining)}\n…（后文已截断）`;
      break;
    }
    output += block;
  }
  return output;
}

export function documentOutline(doc: ParsedDocument): string {
  return doc.sections
    .map((section) => {
      const page = section.pageStart !== undefined ? `（第 ${section.pageStart} 页）` : '';
      return `- [${section.id}] ${section.title}${page}：${section.text.slice(0, 100).replace(/\s+/g, ' ')}…`;
    })
    .join('\n');
}
