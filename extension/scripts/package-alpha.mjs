import { Buffer } from 'node:buffer';
import console from 'node:console';
import { createHash } from 'node:crypto';
import { mkdir, readdir, readFile, writeFile } from 'node:fs/promises';
import { dirname, posix, relative, resolve, sep } from 'node:path';
import process from 'node:process';
import { fileURLToPath } from 'node:url';
import { crc32, deflateRawSync } from 'node:zlib';

import { buildExtension, EXTENSION_ROOT, resolveBuildConfig } from './build.mjs';

const MAX_ENTRIES = 0xffff;
const MAX_BYTES = 0xffffffff;

function dosTime(at) {
  return {
    time: (at.getUTCHours() << 11) | (at.getUTCMinutes() << 5) | Math.floor(at.getUTCSeconds() / 2),
    date: ((at.getUTCFullYear() - 1980) << 9) | ((at.getUTCMonth() + 1) << 5) | at.getUTCDate(),
  };
}

/** Minimal zero-dependency RFC-1951 zip writer for extension bundles (< 4 GB). */
export function createZip(entries, at = new Date()) {
  if (entries.length > MAX_ENTRIES) throw new Error('zip: too many entries');
  const { time, date } = dosTime(at);
  const local = [];
  const central = [];
  let offset = 0;

  for (const entry of entries) {
    const name = Buffer.from(entry.name, 'utf8');
    const deflated = deflateRawSync(entry.data);
    // Keep incompressible assets (woff2, png, small JSON) stored without inflation overhead.
    const stored = deflated.length >= entry.data.length;
    const body = stored ? Buffer.from(entry.data) : deflated;
    const crc = crc32(entry.data);
    if (offset + body.length + 30 + name.length > MAX_BYTES) throw new Error('zip: too large');

    const header = Buffer.alloc(30);
    header.writeUInt32LE(0x04034b50, 0);
    header.writeUInt16LE(20, 4);
    header.writeUInt16LE(0x0800, 6);
    header.writeUInt16LE(stored ? 0 : 8, 8);
    header.writeUInt16LE(time, 10);
    header.writeUInt16LE(date, 12);
    header.writeUInt32LE(crc, 14);
    header.writeUInt32LE(body.length, 18);
    header.writeUInt32LE(entry.data.length, 22);
    header.writeUInt16LE(name.length, 26);
    local.push(header, name, body);

    const record = Buffer.alloc(46);
    record.writeUInt32LE(0x02014b50, 0);
    record.writeUInt16LE(20, 4);
    record.writeUInt16LE(20, 6);
    record.writeUInt16LE(0x0800, 8);
    record.writeUInt16LE(stored ? 0 : 8, 10);
    record.writeUInt16LE(time, 12);
    record.writeUInt16LE(date, 14);
    record.writeUInt32LE(crc, 16);
    record.writeUInt32LE(body.length, 20);
    record.writeUInt32LE(entry.data.length, 24);
    record.writeUInt16LE(name.length, 28);
    record.writeUInt32LE(offset, 42);
    central.push(record, name);

    offset += header.length + name.length + body.length;
  }

  const directory = Buffer.concat(central);
  const end = Buffer.alloc(22);
  end.writeUInt32LE(0x06054b50, 0);
  end.writeUInt16LE(entries.length, 8);
  end.writeUInt16LE(entries.length, 10);
  end.writeUInt32LE(directory.length, 12);
  end.writeUInt32LE(offset, 16);
  return new Uint8Array(Buffer.concat([...local, directory, end]));
}

async function walkFiles(dir) {
  const results = [];
  for (const entry of await readdir(dir, { withFileTypes: true })) {
    const fullPath = resolve(dir, entry.name);
    if (entry.isDirectory()) {
      results.push(...(await walkFiles(fullPath)));
    } else if (entry.isFile()) {
      results.push(fullPath);
    }
  }
  return results;
}

/**
 * Reads `distDir` into deterministic POSIX zip entries, dropping sourcemaps and validating the
 * root `manifest.json` (MV3, version string, and pinned public key).
 */
export async function collectPackagedEntries(distDir) {
  const root = resolve(distDir);
  const paths = (await walkFiles(root)).sort((a, b) => a.localeCompare(b, 'en'));
  const entries = [];
  for (const fullPath of paths) {
    const rel = relative(root, fullPath).split(sep).join(posix.sep);
    if (rel.endsWith('.map')) continue;
    entries.push({ name: rel, data: new Uint8Array(await readFile(fullPath)) });
  }
  entries.sort((a, b) => a.name.localeCompare(b.name, 'en'));

  const manifestEntry = entries.find((entry) => entry.name === 'manifest.json');
  if (manifestEntry === undefined) {
    throw new Error(`manifest.json not found at root of ${root}`);
  }
  const manifest = JSON.parse(Buffer.from(manifestEntry.data).toString('utf8'));
  if (manifest.manifest_version !== 3) {
    throw new Error(`expected manifest_version 3, got ${String(manifest.manifest_version)}`);
  }
  if (typeof manifest.version !== 'string' || manifest.version.trim() === '') {
    throw new Error('manifest.json must define a non-empty version');
  }
  if (typeof manifest.key !== 'string' || manifest.key.trim() === '') {
    throw new Error('manifest.json must define a pinned key for consistent extension IDs');
  }
  return { entries, manifest };
}

function readOutFlag(argv) {
  const idx = argv.indexOf('--out');
  if (idx === -1) return undefined;
  const value = argv[idx + 1];
  if (value === undefined || value.startsWith('--')) {
    throw new Error('--out requires a file path');
  }
  return value;
}

/** Builds an alpha extension bundle (unless `skipBuild`) and packs a tester-ready `.zip`. */
export async function packageAlpha(options = {}) {
  const rootDir = options.rootDir ?? EXTENSION_ROOT;
  const distDir = resolve(rootDir, options.distDir ?? 'dist');
  if (options.skipBuild !== true) {
    await buildExtension({
      ...resolveBuildConfig(options.argv ?? [], options.env),
      alpha: true,
      rootDir,
      distDir,
    });
  }
  const { entries, manifest } = await collectPackagedEntries(distDir);
  const archive = createZip(entries, options.at);
  const outPath = resolve(rootDir, options.outPath ?? `zeno-alpha-v${manifest.version.trim()}.zip`);
  await mkdir(dirname(outPath), { recursive: true });
  await writeFile(outPath, archive);
  const sha256 = createHash('sha256').update(archive).digest('hex');
  return {
    outPath,
    relativeOutPath: relative(rootDir, outPath) || dirname(outPath),
    version: manifest.version.trim(),
    files: entries.length,
    bytes: archive.byteLength,
    sha256,
  };
}

if (resolve(process.argv[1] ?? '') === fileURLToPath(import.meta.url)) {
  const argv = process.argv.slice(2);
  const outPath = readOutFlag(argv);
  const result = await packageAlpha({
    argv,
    skipBuild: argv.includes('--no-build'),
    outPath: outPath === undefined ? undefined : resolve(process.cwd(), outPath),
  });
  const kb = (result.bytes / 1024).toFixed(1);
  console.log(
    `packaged alpha extension: ${result.relativeOutPath} (v${result.version}, ${result.files} files, ${kb} KB, sha256: ${result.sha256})`,
  );
}
