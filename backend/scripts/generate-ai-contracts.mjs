// Regenerate from a reviewed OpenAPI file or the loopback engine. No dependencies.
import { readFileSync, writeFileSync, mkdirSync } from 'node:fs';
import { createHash } from 'node:crypto';
const input = process.argv[2];
if (!input) throw new Error('Usage: node scripts/generate-ai-contracts.mjs <openapi.json>');
const raw = readFileSync(input, 'utf8').replace(/^\uFEFF/, '');
const spec = JSON.parse(raw), models = spec.components.schemas, emitted = new Set(), pending = new Set(), lines = [];
const quote = JSON.stringify;
function model(name) {
  if (emitted.has(name)) return;
  if (pending.has(name)) throw new Error(`Recursive schema requires review: ${name}`);
  pending.add(name);
  const expression = schema(models[name]);
  lines.push(`export const ${name}Schema = ${expression};\nexport type ${name} = z.infer<typeof ${name}Schema>;`);
  pending.delete(name); emitted.add(name);
}
function schema(s) {
  if (!s) throw new Error('Missing schema');
  if (s.$ref) { const name = s.$ref.split('/').at(-1); model(name); return `${name}Schema`; }
  if (s.const !== undefined) return `z.literal(${quote(s.const)})`;
  if (s.enum) return `z.union([${s.enum.map(v => `z.literal(${quote(v)})`).join(', ')}])`;
  const choices = s.anyOf ?? s.oneOf;
  if (choices) return `z.union([${choices.map(schema).join(', ')}])`;
  let result;
  switch (s.type) {
    case 'null': return 'z.null()';
    case 'boolean': return 'z.boolean()';
    case 'string':
      result = s.format === 'date-time' ? 'z.iso.datetime({ offset: true })' : 'z.string()';
      if (s.minLength !== undefined) result += `.min(${s.minLength})`;
      if (s.maxLength !== undefined) result += `.max(${s.maxLength})`;
      if (s.pattern) result += `.regex(new RegExp(${quote(s.pattern)}))`;
      return result;
    case 'integer': case 'number':
      result = s.type === 'integer' ? 'z.number().int().min(-Number.MAX_SAFE_INTEGER).max(Number.MAX_SAFE_INTEGER)' : 'z.number()';
      if (s.minimum !== undefined) result += `.min(${s.minimum})`;
      if (s.maximum !== undefined) result += `.max(${s.maximum})`;
      if (s.exclusiveMinimum !== undefined) result += `.gt(${s.exclusiveMinimum})`;
      if (s.exclusiveMaximum !== undefined) result += `.lt(${s.exclusiveMaximum})`;
      return result;
    case 'array':
      result = `z.array(${schema(s.items)})`;
      if (s.minItems !== undefined) result += `.min(${s.minItems})`;
      if (s.maxItems !== undefined) result += `.max(${s.maxItems})`;
      return result;
    case 'object':
      if (!s.properties && typeof s.additionalProperties === 'object') return `z.record(z.string(), ${schema(s.additionalProperties)})`;
      result = `z.object({${Object.entries(s.properties ?? {}).map(([key, value]) => `${quote(key)}: ${schema(value)}${s.required?.includes(key) ? '' : '.optional()'}`).join(',\n')}})`;
      return result + (s.additionalProperties === false ? '.strict()' : '.strip()');
    default: throw new Error(`Unsupported schema: ${quote(s)}`);
  }
}
const operations = {
  health: ['get', '/api/v1/health'], capabilities: ['get', '/api/v1/ai/capabilities'],
  weatherCurrent: ['get', '/api/v1/weather/current'], weatherForecast: ['get', '/api/v1/weather/forecast'], weatherBatch: ['post', '/api/v1/weather/batch'],
  risk: ['post', '/api/v1/risk/assess'], riskBatch: ['post', '/api/v1/risk/batch'], riskRanking: ['post', '/api/v1/risk/rank'],
  demand: ['post', '/api/v1/demand/estimate'], demandBatch: ['post', '/api/v1/demand/batch'], demandSummary: ['post', '/api/v1/demand/summary'],
  allocation: ['post', '/api/v1/allocation/batch'], simulation: ['post', '/api/v1/simulation/run'], simulationCompare: ['post', '/api/v1/simulation/compare'],
  reallocation: ['post', '/api/v1/reallocation/recommend'], reallocationBatch: ['post', '/api/v1/reallocation/batch'],
  explainRisk: ['post', '/api/v1/ai/explain/risk'], explainDemand: ['post', '/api/v1/ai/explain/demand'], explainAllocation: ['post', '/api/v1/ai/explain/allocation'],
  explainReallocation: ['post', '/api/v1/ai/explain/reallocation'], assistant: ['post', '/api/v1/ai/assistant'],
};
const entries = Object.entries(operations).map(([name, [method, path]]) => {
  const op = spec.paths[path][method];
  const request = op.requestBody ? schema(op.requestBody.content['application/json'].schema)
    : schema({ type: 'object', properties: Object.fromEntries((op.parameters ?? []).map(p => [p.name, p.schema])), required: (op.parameters ?? []).filter(p => p.required).map(p => p.name), additionalProperties: false });
  const response = schema(op.responses['200'].content['application/json'].schema);
  return `${name}: { method: '${method.toUpperCase()}', path: '${path}', request: ${request}, response: ${response} }`;
});
const output = `// Generated from AI Engine c0b1c1f OpenAPI; do not hand edit.\n// SHA256: ${createHash('sha256').update(raw).digest('hex')}\nimport { z } from 'zod';\n\n${lines.join('\n\n')}\n\nexport const aiContracts = {\n${entries.join(',\n')}\n} as const;\nexport type AIOperation = keyof typeof aiContracts;\nexport type AIInput<K extends AIOperation> = z.infer<(typeof aiContracts)[K]['request']>;\nexport type AIOutput<K extends AIOperation> = z.infer<(typeof aiContracts)[K]['response']>['data'];\n`;
mkdirSync('src/integrations/ai', { recursive: true });
writeFileSync('src/integrations/ai/contracts.ts', output);
console.log(`Generated ${emitted.size} runtime models and ${entries.length} typed operations`);
// Unsupported schema types fail generation, rather than accepting unknown objects.
