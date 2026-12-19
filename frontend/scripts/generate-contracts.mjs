// Read-only extraction from the inspected backend baseline. No backend code is executed.
import ts from 'typescript';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { readFileSync, writeFileSync } from 'node:fs';
import { execFileSync } from 'node:child_process';

const frontend = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..');
const reviewedWorktree=process.argv.includes('--reviewed-worktree');
const root = path.resolve(process.argv.slice(2).find(arg=>!arg.startsWith('--')) ?? path.join(frontend, '../../WarmGrid_Backend_Integration/backend'));
const baseline = '07e9e1801cc870d1dec2f5dd7a5db1ce2a76fadc';
const git = (...args) => execFileSync('git', ['-c', `safe.directory=${path.dirname(root).replaceAll('\\', '/')}`, '-C', path.dirname(root), ...args], { encoding: 'utf8' }).trim();
if (git('rev-parse', 'HEAD') !== baseline) throw new Error('Review backend baseline before regenerating contracts');
const config = ts.readConfigFile(path.join(root, 'tsconfig.json'), ts.sys.readFile);
const parsed = ts.parseJsonConfigFileContent(config.config, ts.sys, root);
const roots = ['models/entities.ts', 'auth/types.ts', 'auth/demo-identities.ts', 'integrations/dashboard-dto.ts', 'integrations/ai/contracts.ts',
  ...['management', 'donations', 'allocations', 'deliveries', 'dashboard', 'ai'].map(s => `validators/${s}.ts`),
  ...['management-service', 'donation-service', 'allocation-service', 'delivery-service', 'ai-service', 'auth/service'].map(s => s.includes('/') ? `${s}.ts` : `services/${s}.ts`)];
const program = ts.createProgram(roots.map(f => path.join(root, 'src', f)), { ...parsed.options, typeRoots: [path.join(root, 'node_modules/@types')] });
const diagnostics = ts.getPreEmitDiagnostics(program);
if (diagnostics.length) throw new Error(ts.formatDiagnosticsWithColorAndContext(diagnostics.slice(0, 8), { getCanonicalFileName: f => f, getCurrentDirectory: () => root, getNewLine: () => '\n' }));
const checker = program.getTypeChecker();
const declarations = new Map(), names = new Map();
function source(file) {
  const full = path.join(root, 'src', file), content = readFileSync(full, 'utf8');
  if (!reviewedWorktree && content.replaceAll('\r\n', '\n').trim() !== git('show', `${baseline}:backend/src/${file}`).replaceAll('\r\n', '\n').trim()) throw new Error(`Unreviewed backend changes: ${file}`);
  return program.getSourceFile(full);
}
function exports(file) { const s = source(file); return [s, checker.getExportsOfModule(checker.getSymbolAtLocation(s))]; }
function add(name, type, from) {
  if (declarations.has(name)) name = `Engine${name}`;
  declarations.set(name, { type, from });
  if (!names.has(type.id) && (type.flags & ts.TypeFlags.Object || type.isUnion() && !(type.flags & ts.TypeFlags.Boolean))) names.set(type.id, name);
}
function property(type, name, at) { const p = type.getProperty(name); if (!p) throw new Error(`Missing ${name}`); return checker.getTypeOfSymbolAtLocation(p, at); }
function method(file, className, methodName, name, unwrap) {
  const [s, symbols] = exports(file), symbol = symbols.find(e => e.name === className);
  const fn = property(checker.getDeclaredTypeOfSymbol(symbol), methodName, s);
  let type = checker.getAwaitedType(checker.getReturnTypeOfSignature(fn.getCallSignatures()[0]));
  if (unwrap) type = property(type, unwrap, s);
  add(name, type, `${file}#${className}.${methodName}`);
}
for (const [file, selected] of [['models/entities.ts', ['User', 'Organization']], ['auth/types.ts', ['AuthContext']], ['auth/demo-identities.ts', ['DemoIdentityId']]]) {
  const [, symbols] = exports(file);
  for (const s of symbols.filter(s => selected.includes(s.name))) add(s.name, checker.getDeclaredTypeOfSymbol(s), file);
}
for (const file of ['integrations/dashboard-dto.ts', 'integrations/ai/contracts.ts']) {
  const [s, symbols] = exports(file);
  for (const symbol of symbols) {
    if (file.includes('/ai/') && (!symbol.declarations?.some(d => ts.isTypeAliasDeclaration(d)) || /^(Success_|AIInput|AIOutput|AIOperation|Shelter$|CollectionCentre$)/.test(symbol.name))) continue;
    if (file.includes('dashboard') && (!symbol.name.endsWith('Schema') || symbol.name === 'pageSchema')) continue;
    const type = file.includes('dashboard') ? property(checker.getTypeOfSymbolAtLocation(symbol, s), '_output', s) : checker.getDeclaredTypeOfSymbol(symbol);
    add(file.includes('dashboard') ? symbol.name[0].toUpperCase() + symbol.name.slice(1).replace(/Schema$/, '') : symbol.name, type, file);
  }
}
for (const group of ['management', 'donations', 'allocations', 'deliveries', 'dashboard', 'ai']) {
  const file = `validators/${group}.ts`, [s, symbols] = exports(file);
  for (const symbol of symbols) {
    const type = checker.getTypeOfSymbolAtLocation(symbol, s);
    if (!type.getProperty('_input')) continue;
    if (['versionSchema', 'idempotencyKeySchema'].includes(symbol.name)) continue;
    const query = /Query|listManagement|analysisQuery|weatherQuery/.test(symbol.name);
    const name = symbol.name[0].toUpperCase() + symbol.name.slice(1).replace(/Schema$/, '') + (query ? 'Params' : 'Body');
    add(name, property(type, query ? '_output' : '_input', s), file);
  }
}
for (const [className, file, mapping] of [
  ['ManagementService', 'management-service', { getShelter: 'Shelter', listShelters: 'ShelterPage', shortages: 'ShelterShortages', getCentre: 'CollectionCentre', listCentres: 'CollectionCentrePage', centreInventory: 'CentreInventory' }],
  ['DonationService', 'donation-service', { get: 'Donation', list: 'DonationPage', inventory: 'InventoryPage', summary: 'InventorySummary', movements: 'InventoryMovementPage', eligibleCentres: 'EligibleCentrePage' }],
  ['AllocationService', 'allocation-service', { get: 'Allocation', list: 'AllocationPage', validate: 'AllocationValidation' }],
  ['DeliveryService', 'delivery-service', { get: 'Delivery', list: 'DeliveryPage', history: 'DeliveryHistoryPage', alternatives: 'DeliveryAlternativesPage', volunteer: 'Volunteer', volunteers: 'VolunteerPage' }],
  ['AIService', 'ai-service', { health: 'AIHealth', capabilities: 'BackendAICapabilities', weather: 'WeatherResponse', risk: 'RiskResponse', demand: 'DemandResponse', allocation: 'AIRecommendation', compareAllocation: 'AllocationComparison', simulate: 'SimulationResponse', reallocate: 'ReallocationResponse', explain: 'ExplanationResponse', assistant: 'AssistantResponse' }],
]) for (const [m, name] of Object.entries(mapping)) method(`services/${file}.ts`, className, m, name);
method('auth/service.ts', 'AuthService', 'demoLogin', 'DemoLogin');
// Serialize structural types with named references, retaining optional/null fields.
function render(t, current, stack = new Set()) {
  if (t.flags & ts.TypeFlags.Boolean) return 'boolean';
  if (names.has(t.id) && t.id !== current) return names.get(t.id);
  if (t.flags & ts.TypeFlags.Any) throw new Error('Unexpected any in backend contract');
  if (t.isUnion()) return t.types.map(x => render(x, current, stack)).join(' | ');
  if (t.isIntersection()) return t.types.map(x => `(${render(x, current, stack)})`).join(' & ');
  if (checker.isTupleType(t)) return `[${checker.getTypeArguments(t).map(x => render(x, current, stack)).join(', ')}]`;
  if (checker.isArrayType(t) || t.symbol?.name === 'ReadonlyArray') return `Array<${render(checker.getTypeArguments(t)[0], current, stack)}>`;
  if (!(t.flags & ts.TypeFlags.Object)) return checker.typeToString(t);
  if (stack.has(t.id)) throw new Error('Unnamed recursive backend contract');
  const next = new Set(stack).add(t.id);
  const fields = checker.getPropertiesOfType(t).map(p => `${JSON.stringify(p.name)}${p.flags & ts.SymbolFlags.Optional ? '?' : ''}: ${render(checker.getTypeOfSymbolAtLocation(p, p.valueDeclaration ?? p.declarations?.[0] ?? program.getSourceFile(path.join(root, 'src/models/entities.ts'))), current, next)};`);
  for (const index of checker.getIndexInfosOfType(t)) fields.push(`[key: ${render(index.keyType, current, next)}]: ${render(index.type, current, next)};`);
  return `{ ${fields.join(' ')} }`;
}
const text = [...declarations].map(([name, {type, from}]) => { try { return `/** ${from} */\nexport type ${name} = ${render(type, type.id)};`; } catch (e) { throw new Error(`Cannot serialize ${name}`, { cause: e }); } }).join('\n\n');
const formatted = ts.createPrinter({ newLine: ts.NewLineKind.LineFeed }).printFile(ts.createSourceFile('contracts.ts', text, ts.ScriptTarget.Latest, true, ts.ScriptKind.TS));
writeFileSync(path.join(frontend, 'src/types/contracts.ts'), `// Generated by scripts/generate-contracts.mjs from backend ${baseline}${reviewedWorktree ? ' + reviewed Phase 11.5B worktree' : ''}.\n// Type declarations only; backend validators remain authoritative.\n\n${formatted}`);
console.log(`Generated ${declarations.size} contract types from ${baseline}`);
