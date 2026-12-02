// Fails when a backend service imports a package its production image does not install.
// The images run `pnpm install --prod`, so a devDependency used at runtime only fails in Azure
// (2026-12-02: the gateway imported kysely and crash-looped on start). Run: node scripts/check-runtime-deps.mjs
import { readdirSync, readFileSync, statSync } from 'node:fs';
import { join } from 'node:path';
import console from 'node:console';
import process from 'node:process';

const ROOTS = ['backend/apps', 'backend/packages'];
// Test helpers and local developer CLIs never run in an image.
const TEST_ONLY =
  /(\.test\.ts|\/testing\.ts|\/load-test\.ts|\/record-fixture\.ts|summarizer\/src\/cli\.ts)$/;
const IMPORT =
  /(?:^|\s)(?:import|export)\s[^'"]*?from\s+'([^'.][^']*)'|import\(\s*'([^'.][^']*)'\s*\)/g;

function files(dir) {
  return readdirSync(dir).flatMap((name) => {
    const path = join(dir, name);
    if (statSync(path).isDirectory()) return name === 'node_modules' ? [] : files(path);
    return path.endsWith('.ts') ? [path] : [];
  });
}

const problems = [];
for (const root of ROOTS) {
  for (const name of readdirSync(root)) {
    const dir = join(root, name);
    let manifest;
    try {
      manifest = JSON.parse(readFileSync(join(dir, 'package.json'), 'utf8'));
    } catch {
      continue;
    }
    const runtime = new Set([
      ...Object.keys(manifest.dependencies ?? {}),
      ...Object.keys(manifest.peerDependencies ?? {}),
    ]);
    for (const file of files(join(dir, 'src'))) {
      if (TEST_ONLY.test(file)) continue;
      for (const match of readFileSync(file, 'utf8').matchAll(IMPORT)) {
        const spec = match[1] ?? match[2];
        if (spec.startsWith('node:')) continue;
        const parts = spec.split('/');
        const pkg = spec.startsWith('@') ? parts.slice(0, 2).join('/') : parts[0];
        if (pkg === manifest.name || runtime.has(pkg)) continue;
        problems.push(
          `${file}: imports '${pkg}', which is not in ${dir}/package.json dependencies`,
        );
      }
    }
  }
}

if (problems.length > 0) {
  console.error(problems.join('\n'));
  process.exit(1);
}
console.log('runtime dependencies: ok');
