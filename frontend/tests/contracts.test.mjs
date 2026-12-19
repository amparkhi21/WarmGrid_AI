import { test } from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import ts from 'typescript';
import { createApiClient } from '../src/api/client.ts';
import { createServices } from '../src/services/index.ts';

const root = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..');
const fixtures = [['admin-dashboard', 'DashboardResponse'], ['ai-unavailable', 'AiDashboardResponse'], ['risk-dashboard', 'RiskResponse'], ['assistant-en', 'AssistantResponse']];
test('captured backend envelopes satisfy generated contracts at compile time', () => {
  const filename = path.join(root, 'tests/fixture-contracts.virtual.ts');
  const text = `import type * as C from '../src/types/contracts';\nimport type {ApiSuccess} from '../src/types/api';\n` + fixtures.map(([name, type], i) => `const fixture${i}: ApiSuccess<C.${type}> = ${readFileSync(path.join(root, 'tests/fixtures', name + '.json'), 'utf8')};`).join('\n');
  const host = ts.createCompilerHost({}); const read = host.readFile;
  host.readFile = f => path.resolve(f) === filename ? text : read(f);
  const program = ts.createProgram([filename], { strict: true, noEmit: true, skipLibCheck: true, target: ts.ScriptTarget.ES2022, module: ts.ModuleKind.ESNext, moduleResolution: ts.ModuleResolutionKind.Bundler }, host);
  const errors = ts.getPreEmitDiagnostics(program);
  assert.equal(errors.length, 0, ts.formatDiagnosticsWithColorAndContext(errors, { getCanonicalFileName: f => f, getCurrentDirectory: () => root, getNewLine: () => '\n' }));
});
test('captured partial AI results, nulls and warnings survive the transport unchanged', async () => {
  const expected = JSON.parse(readFileSync(path.join(root, 'tests/fixtures/ai-unavailable.json'), 'utf8'));
  const client = createApiClient({ mode: 'api', apiBaseUrl: 'http://127.0.0.1:5000/api/v1', requestTimeoutMs: 1000 }, { fetch: async () => new Response(JSON.stringify(expected)) });
  const actual = await createServices(client).dashboard.intelligence();
  assert.deepEqual(actual.data, expected.data);
  assert.ok(['DISABLED', 'UNAVAILABLE', 'PARTIAL'].includes(actual.data.result.availability));
});
