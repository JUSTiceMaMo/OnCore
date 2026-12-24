import { mkdirSync, writeFileSync } from 'node:fs';
import { dirname, join } from 'node:path';
import { fileURLToPath } from 'node:url';
import { z } from 'zod';
import {
  parsedDocumentSchema,
  rubricSchema,
  scenarioSchema,
  sessionRecordSchema,
} from '../src/shared/schemas';

const root = join(dirname(fileURLToPath(import.meta.url)), '..');
const outDir = join(root, 'docs', 'schemas');

const exports: Array<{ file: string; title: string; schema: z.ZodType }> = [
  { file: 'rubric.schema.json', title: 'Rehearsal Workbench Rubric', schema: rubricSchema },
  { file: 'scenario.schema.json', title: 'Rehearsal Workbench Scenario', schema: scenarioSchema },
  { file: 'document.schema.json', title: 'Rehearsal Workbench Parsed Document', schema: parsedDocumentSchema },
  { file: 'session.schema.json', title: 'Rehearsal Workbench Session', schema: sessionRecordSchema },
];

mkdirSync(outDir, { recursive: true });

for (const item of exports) {
  const jsonSchema = z.toJSONSchema(item.schema, {
    target: 'draft-2020-12',
    io: 'input',
  });
  const withMeta = {
    $schema: 'https://json-schema.org/draft/2020-12/schema',
    title: item.title,
    ...jsonSchema,
  };
  writeFileSync(join(outDir, item.file), `${JSON.stringify(withMeta, null, 2)}\n`, 'utf8');
  console.log(`wrote docs/schemas/${item.file}`);
}
