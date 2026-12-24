import { Hono } from 'hono';
import { getDocument } from '../storage.js';
import { parseUpload } from '../document.js';
import { HttpError } from '../errors.js';

export const documentRoutes = new Hono();

function isFile(value: unknown): value is File {
  return (
    typeof value === 'object' &&
    value !== null &&
    typeof (value as File).arrayBuffer === 'function' &&
    typeof (value as File).name === 'string'
  );
}

documentRoutes.post('/documents', async (c) => {
  let body: Record<string, unknown>;
  try {
    body = (await c.req.parseBody()) as Record<string, unknown>;
  } catch (error) {
    throw new HttpError(400, `无法解析上传内容：${error instanceof Error ? error.message : String(error)}`);
  }

  const file = body.file;
  if (!isFile(file)) {
    throw new HttpError(400, '请在 multipart/form-data 中上传名为 file 的文件');
  }
  if (!file.name) throw new HttpError(400, '上传文件缺少文件名');

  const bytes = new Uint8Array(await file.arrayBuffer());
  const document = await parseUpload({
    filename: file.name,
    mime: file.type || '',
    bytes,
  });
  return c.json(document, 201);
});

documentRoutes.get('/documents/:id', (c) => {
  const document = getDocument(c.req.param('id'));
  if (!document) throw new HttpError(404, '找不到该文档');
  return c.json(document);
});
