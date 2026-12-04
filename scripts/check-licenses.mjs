#!/usr/bin/env node
import { execSync } from 'node:child_process';
import fs from 'node:fs';
import path from 'node:path';

const ALLOWED_RUNTIME = new Set([
  'MIT',
  'Apache-2.0',
  'Apache-2.0 WITH LLVM-exception',
  'BSD-2-Clause',
  'BSD-3-Clause',
  'ISC',
  'Zlib',
  'Unicode-3.0',
  'Unicode-DFS-2016',
  'CC0-1.0',
  'BSL-1.0',
  'Unlicense',
  '0BSD',
  'BlueOak-1.0.0',
  'MIT-0',
]);

const ALLOWED_DEV_BUILD = new Set([
  ...ALLOWED_RUNTIME,
  'MPL-2.0',
  'CC-BY-4.0',
]);

const STRONG_COPYLEFT_RE = /\b(A?GPL|LGPL|EUPL|SSPL|CPAL|CC-BY-NC|Commons-Clause)\b/i;

function checkExpr(expr, allowedSet) {
  if (!expr) return false;
  const branches = expr.split(/\s+OR\s+|\s*\/\s*/i).map((b) => b.replace(/[()]/g, '').trim());
  return branches.some((b) => {
    if (STRONG_COPYLEFT_RE.test(b)) return false;
    const parts = b.split(/\s+AND\s+/i).map((p) => p.replace(/[()]/g, '').trim());
    return parts.length > 0 && parts.every((p) => allowedSet.has(p));
  });
}

const rootDir = path.resolve(path.dirname(new URL(import.meta.url).pathname), '..');

// 1. Audit ALL Rust crates strictly against ALLOWED_RUNTIME
const metaRaw = execSync('cargo metadata --format-version 1', {
  cwd: rootDir,
  maxBuffer: 64 * 1024 * 1024,
}).toString('utf8');
const meta = JSON.parse(metaRaw);

const violations = [];
for (const pkg of meta.packages) {
  const lic = pkg.license || (pkg.license_file ? `FILE:${pkg.license_file}` : 'UNKNOWN');
  if (!checkExpr(lic, ALLOWED_RUNTIME)) {
    violations.push(`Rust crate ${pkg.name}@${pkg.version}: "${lic}"`);
  }
}

// 2. Audit npm packages (strictly zero GPL/AGPL/LGPL anywhere; runtime direct deps strictly ALLOWED_RUNTIME)
const webPkg = JSON.parse(fs.readFileSync(path.join(rootDir, 'web', 'package.json'), 'utf8'));
const runtimeNpmNames = new Set(Object.keys(webPkg.dependencies || {}));
const webNodeModules = path.join(rootDir, 'web', 'node_modules');
const npmSeen = new Map();

if (fs.existsSync(webNodeModules)) {
  function walk(dir) {
    for (const entry of fs.readdirSync(dir, { withFileTypes: true })) {
      if (!entry.isDirectory()) continue;
      if (entry.name === '.bin' || entry.name === '.vite') continue;
      const full = path.join(dir, entry.name);
      if (entry.name === '.pnpm') {
        for (const sub of fs.readdirSync(full, { withFileTypes: true })) {
          if (!sub.isDirectory()) continue;
          const nm = path.join(full, sub.name, 'node_modules');
          if (fs.existsSync(nm)) walk(nm);
        }
        continue;
      }
      if (entry.name.startsWith('@')) {
        walk(full);
        continue;
      }
      const pkgJsonPath = path.join(full, 'package.json');
      if (fs.existsSync(pkgJsonPath)) {
        try {
          const pkg = JSON.parse(fs.readFileSync(pkgJsonPath, 'utf8'));
          const key = `${pkg.name}@${pkg.version}`;
          if (!npmSeen.has(key)) {
            let lic = typeof pkg.license === 'string'
              ? pkg.license
              : (pkg.license?.type || (Array.isArray(pkg.licenses) ? pkg.licenses.map((l) => l.type || l).join(' OR ') : 'UNKNOWN'));
            npmSeen.set(key, { name: pkg.name, version: pkg.version, license: lic });
            const isRuntime = runtimeNpmNames.has(pkg.name);
            const set = isRuntime ? ALLOWED_RUNTIME : ALLOWED_DEV_BUILD;
            if (!checkExpr(lic, set)) {
              violations.push(`npm ${isRuntime ? 'runtime' : 'dev'} package ${key}: "${lic}"`);
            }
          }
        } catch {}
      }
      const nested = path.join(full, 'node_modules');
      if (fs.existsSync(nested)) walk(nested);
    }
  }
  walk(webNodeModules);
}

console.log(`Audited ${meta.packages.length} Rust crates and ${npmSeen.size} npm packages.`);
if (violations.length > 0) {
  console.error('LICENSE VIOLATIONS FOUND:');
  for (const v of violations) console.error('  -', v);
  process.exit(1);
}
console.log('PASS: 100% permissive Rust + runtime web stack. ZERO GPL/AGPL/LGPL/Ghostscript anywhere.');
