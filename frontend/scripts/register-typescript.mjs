// Node 24 test loader using the project's existing TypeScript compiler.
import { registerHooks } from 'node:module';
import { readFileSync } from 'node:fs';
import ts from 'typescript';
registerHooks({
  resolve(specifier, context, next) {
    try { return next(specifier, context); }
    catch (original) {
      if (!specifier.startsWith('.') || /\.(?:mjs|json|css)$/.test(specifier)) throw original;
      for (const extension of ['.ts', '.tsx', '/index.ts']) {
        try { return next(specifier + extension, context); } catch { /* Try the next source extension. */ }
      }
      throw original;
    }
  },
  load(url, context, next) {
    if (!/\.tsx?$/.test(url)) return next(url, context);
    const result = ts.transpileModule(readFileSync(new URL(url), 'utf8'), { fileName: url, compilerOptions: {
      target: ts.ScriptTarget.ES2022, module: ts.ModuleKind.ESNext, jsx: ts.JsxEmit.ReactJSX,
    } });
    return { format: 'module', source: result.outputText, shortCircuit: true };
  },
});
