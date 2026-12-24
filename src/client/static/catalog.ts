/**
 * Bundled YAML catalog for the client-only build. Vite inlines the raw files at
 * build time, so scenarios and rubrics work offline on GitHub Pages.
 */
import YAML from 'yaml';
import { rubricSchema, scenarioSchema } from '../../shared/schemas.js';
import type { Rubric, Scenario } from '../../shared/types.js';

const rawRubrics = import.meta.glob('/config/rubrics/*.{yaml,yml}', {
  eager: true,
  query: '?raw',
  import: 'default',
}) as Record<string, string>;

const rawScenarios = import.meta.glob('/config/scenarios/*.{yaml,yml}', {
  eager: true,
  query: '?raw',
  import: 'default',
}) as Record<string, string>;

function parseDir<T>(
  files: Record<string, string>,
  schema: { safeParse: (value: unknown) => { success: true; data: unknown } | { success: false; error: { message: string } } },
  label: string,
): T[] {
  return Object.keys(files)
    .sort()
    .map((file) => {
      const raw = YAML.parse(files[file]);
      const result = schema.safeParse(raw);
      if (!result.success) {
        throw new Error(`Invalid ${label} ${file.split('/').pop() ?? file}: ${result.error.message}`);
      }
      return result.data as T;
    });
}

let rubricCache: Rubric[] | null = null;
let scenarioCache: Scenario[] | null = null;

export function listStaticRubrics(): Rubric[] {
  if (!rubricCache) rubricCache = parseDir<Rubric>(rawRubrics, rubricSchema, 'rubric');
  return rubricCache;
}

export function listStaticScenarios(): Scenario[] {
  if (!scenarioCache) scenarioCache = parseDir<Scenario>(rawScenarios, scenarioSchema, 'scenario');
  return scenarioCache;
}

export function findStaticRubric(id: string): Rubric | undefined {
  return listStaticRubrics().find((rubric) => rubric.id === id);
}

export function findStaticScenario(id: string): Scenario | undefined {
  return listStaticScenarios().find((scenario) => scenario.id === id);
}
