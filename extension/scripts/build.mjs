import console from 'node:console';
import { cp, rm } from 'node:fs/promises';
import { resolve } from 'node:path';
import process from 'node:process';
import { fileURLToPath, URL } from 'node:url';
import { build } from 'esbuild';

export const EXTENSION_ROOT = fileURLToPath(new URL('..', import.meta.url));
export const DEV_GATEWAY_URL = 'http://127.0.0.1:8787';
export const STAGING_PRESET = {
  apiUrl: 'https://meetyou-staging-api.bravebay-be9940ed.centralindia.azurecontainerapps.io',
  googleClientId: '189397093016-ghfptods39aies7sbt4hnph78nflc0cl.apps.googleusercontent.com',
  webUrl: 'https://meetyou-staging-web.bravebay-be9940ed.centralindia.azurecontainerapps.io',
};

/**
 * Resolves build settings from CLI flags (`--dev`, `--staging`, `--alpha`) and environment
 * variables (env wins over presets). Throws if required cloud settings are missing.
 */
export function resolveBuildConfig(argv = process.argv.slice(2), env = process.env) {
  const args = new Set(argv);
  const useStaging = args.has('--staging');
  const useDev = args.has('--dev');
  const alpha = args.has('--alpha') || env.MINUTES_ALPHA === '1' || env.MINUTES_ALPHA === 'true';

  const gatewayUrl = env.MINUTES_GATEWAY_URL ?? (useDev ? DEV_GATEWAY_URL : '');
  // MINUTES_AUDIO_CODEC=pcm16 turns off Opus transport (ADR-0003), e.g. to compare CPU in S1-11.
  const audioCodec = env.MINUTES_AUDIO_CODEC === 'pcm16' ? 'pcm16' : 'opus';
  const apiUrl = env.MINUTES_API_URL ?? (useStaging ? STAGING_PRESET.apiUrl : '');
  const googleClientId =
    env.MINUTES_GOOGLE_CLIENT_ID ?? (useStaging ? STAGING_PRESET.googleClientId : '');
  const webUrl = env.MINUTES_WEB_URL ?? (useStaging ? STAGING_PRESET.webUrl : '');

  if (apiUrl !== '' && googleClientId === '') {
    throw new Error('MINUTES_GOOGLE_CLIENT_ID is required with MINUTES_API_URL');
  }
  if (alpha && (apiUrl === '' || googleClientId === '' || webUrl === '')) {
    throw new Error(
      'Alpha builds require MINUTES_API_URL, MINUTES_GOOGLE_CLIENT_ID, and MINUTES_WEB_URL',
    );
  }

  return { gatewayUrl, audioCodec, apiUrl, googleClientId, webUrl, alpha };
}

/** Bundles every extension entry point into `distDir` and copies static `public` assets. */
export async function buildExtension(options = {}) {
  const config = { ...resolveBuildConfig(), ...options };
  const rootDir = config.rootDir ?? EXTENSION_ROOT;
  const distDir = resolve(rootDir, config.distDir ?? 'dist');
  const publicDir = resolve(rootDir, config.publicDir ?? 'public');

  await rm(distDir, { force: true, recursive: true });

  const common = {
    absWorkingDir: rootDir,
    bundle: true,
    target: 'chrome116',
    sourcemap: !config.alpha,
    minifySyntax: config.alpha,
    treeShaking: true,
    outbase: 'src',
    outdir: distDir,
    legalComments: 'none',
    logLevel: 'warning',
    jsx: 'automatic',
    // Bundled fonts imported by page CSS (design-tokens/fonts.css), emitted next to the bundle.
    loader: { '.woff': 'file', '.woff2': 'file' },
    assetNames: 'assets/[name]-[hash]',
    define: {
      // React's production build; the extension never ships its development warnings.
      'process.env.NODE_ENV': JSON.stringify('production'),
      'process.env.ZENO_ALPHA': JSON.stringify(config.alpha ? '1' : '0'),
      __GATEWAY_URL__: JSON.stringify(config.gatewayUrl),
      __AUDIO_CODEC__: JSON.stringify(config.audioCodec),
      __API_URL__: JSON.stringify(config.apiUrl),
      __GOOGLE_CLIENT_ID__: JSON.stringify(config.googleClientId),
      __WEB_URL__: JSON.stringify(config.webUrl),
      __ALPHA_BUILD__: JSON.stringify(config.alpha),
    },
  };

  await build({
    ...common,
    format: 'esm',
    entryPoints: [
      'src/background/service-worker.ts',
      'src/offscreen/index.ts',
      'src/sidepanel/main.tsx',
      'src/onboarding/main.tsx',
    ],
  });

  await build({
    ...common,
    format: 'iife',
    entryPoints: ['src/content/meet-content-script.ts', 'src/offscreen/pcm-worklet.ts'],
  });

  await cp(publicDir, distDir, { recursive: true });
  return { ...config, distDir };
}

if (resolve(process.argv[1] ?? '') === fileURLToPath(import.meta.url)) {
  const built = await buildExtension();
  const mode = built.alpha ? 'alpha' : built.apiUrl !== '' ? 'staging' : 'dev';
  console.log(
    `extension built to dist/ (mode: ${mode}, api: ${built.apiUrl === '' ? 'off' : built.apiUrl}, gateway: ${built.gatewayUrl === '' ? 'off' : built.gatewayUrl}, codec: ${built.audioCodec})`,
  );
}
