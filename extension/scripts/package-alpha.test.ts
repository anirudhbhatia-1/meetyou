import { Buffer } from 'node:buffer';
import { mkdir, mkdtemp, rm, writeFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { inflateRawSync } from 'node:zlib';
import { afterEach, describe, expect, it } from 'vitest';

import { DEV_GATEWAY_URL, resolveBuildConfig, STAGING_PRESET } from './build.mjs';
import { collectPackagedEntries, createZip, packageAlpha } from './package-alpha.mjs';

/** Minimal central-directory reader for test assertions over generated archives. */
function readZip(archive: Uint8Array): Map<string, Uint8Array> {
  const buf = Buffer.from(archive.buffer, archive.byteOffset, archive.byteLength);
  let eocd = -1;
  for (let i = buf.length - 22; i >= 0; i--) {
    if (buf.readUInt32LE(i) === 0x06054b50) {
      eocd = i;
      break;
    }
  }
  expect(eocd).toBeGreaterThanOrEqual(0);
  const count = buf.readUInt16LE(eocd + 10);
  let offset = buf.readUInt32LE(eocd + 16);
  const out = new Map<string, Uint8Array>();

  for (let i = 0; i < count; i++) {
    expect(buf.readUInt32LE(offset)).toBe(0x02014b50);
    const method = buf.readUInt16LE(offset + 10);
    const compressedSize = buf.readUInt32LE(offset + 20);
    const nameLen = buf.readUInt16LE(offset + 28);
    const extraLen = buf.readUInt16LE(offset + 30);
    const commentLen = buf.readUInt16LE(offset + 32);
    const localOffset = buf.readUInt32LE(offset + 42);
    const name = buf.subarray(offset + 46, offset + 46 + nameLen).toString('utf8');
    offset += 46 + nameLen + extraLen + commentLen;

    expect(buf.readUInt32LE(localOffset)).toBe(0x04034b50);
    const localNameLen = buf.readUInt16LE(localOffset + 26);
    const localExtraLen = buf.readUInt16LE(localOffset + 28);
    const dataStart = localOffset + 30 + localNameLen + localExtraLen;
    const raw = buf.subarray(dataStart, dataStart + compressedSize);
    out.set(name, method === 0 ? new Uint8Array(raw) : new Uint8Array(inflateRawSync(raw)));
  }
  return out;
}

describe('alpha build config and packager (S5-01)', () => {
  const dirs: string[] = [];

  afterEach(async () => {
    while (dirs.length > 0) {
      const dir = dirs.pop();
      if (dir !== undefined) await rm(dir, { recursive: true, force: true });
    }
  });

  it('resolves staging, dev, and alpha configs while requiring cloud env in alpha mode', () => {
    expect(resolveBuildConfig(['--dev'], {})).toEqual({
      gatewayUrl: DEV_GATEWAY_URL,
      audioCodec: 'opus',
      apiUrl: '',
      googleClientId: '',
      webUrl: '',
      alpha: false,
    });

    expect(resolveBuildConfig(['--staging', '--alpha'], {})).toEqual({
      gatewayUrl: '',
      audioCodec: 'opus',
      apiUrl: STAGING_PRESET.apiUrl,
      googleClientId: STAGING_PRESET.googleClientId,
      webUrl: STAGING_PRESET.webUrl,
      alpha: true,
    });

    // Explicit env overrides staging preset.
    expect(
      resolveBuildConfig(['--staging', '--alpha'], {
        MINUTES_API_URL: 'https://api.example.com',
        MINUTES_GOOGLE_CLIENT_ID: 'client-123',
        MINUTES_WEB_URL: 'https://app.example.com',
      }).apiUrl,
    ).toBe('https://api.example.com');

    expect(() => resolveBuildConfig(['--alpha'], {})).toThrow(/Alpha builds require/);
  });

  it('excludes sourcemaps, normalizes POSIX paths, and validates manifest.json', async () => {
    const dir = await mkdtemp(join(tmpdir(), 'zeno-alpha-collect-'));
    dirs.push(dir);
    await mkdir(join(dir, 'background'), { recursive: true });
    await writeFile(
      join(dir, 'manifest.json'),
      JSON.stringify({ manifest_version: 3, name: 'Zeno', version: '0.1.0', key: 'abc' }),
    );
    await writeFile(join(dir, 'background', 'service-worker.js'), 'console.log("ok");');
    await writeFile(join(dir, 'background', 'service-worker.js.map'), '{"version":3}');

    const { entries, manifest } = await collectPackagedEntries(dir);
    expect(manifest.version).toBe('0.1.0');
    expect(entries.map((e) => e.name)).toEqual(['background/service-worker.js', 'manifest.json']);

    const archive = createZip(entries, new Date('2026-12-14T12:00:00Z'));
    const extracted = readZip(archive);
    expect([...extracted.keys()]).toEqual(['background/service-worker.js', 'manifest.json']);
    expect(Buffer.from(extracted.get('background/service-worker.js') ?? []).toString('utf8')).toBe(
      'console.log("ok");',
    );
  });

  it('builds a clean alpha zip without sourcemaps or developer tools', async () => {
    const outDir = await mkdtemp(join(tmpdir(), 'zeno-alpha-out-'));
    dirs.push(outDir);
    const outPath = join(outDir, 'zeno-test.zip');
    const distDir = join(outDir, 'dist');

    const result = await packageAlpha({
      argv: ['--staging', '--alpha'],
      distDir,
      outPath,
    });

    expect(result.outPath).toBe(outPath);
    expect(result.sha256).toMatch(/^[0-9a-f]{64}$/);
    const { entries } = await collectPackagedEntries(distDir);
    expect(entries.some((e) => e.name.endsWith('.map'))).toBe(false);
    const panelJs = entries.find((e) => e.name === 'sidepanel/main.js');
    expect(panelJs).toBeDefined();
    const panelCode = Buffer.from(panelJs?.data ?? []).toString('utf8');
    expect(panelCode).not.toContain('Developer details');
    expect(panelCode).not.toContain('Live transcript is off in this build');
  }, 30_000);
});
