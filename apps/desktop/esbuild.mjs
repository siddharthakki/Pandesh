import * as esbuild from 'esbuild';
import * as path from 'node:path';
import { fileURLToPath } from 'node:url';

const desktopRoot = path.dirname(fileURLToPath(import.meta.url));

async function bundle() {
  await esbuild.build({
    entryPoints: [path.join(desktopRoot, 'src', 'main.ts')],
    bundle: true,
    platform: 'node',
    format: 'cjs',
    target: 'node24',
    outfile: path.join(desktopRoot, 'out', 'main.js'),
    sourcemap: true,
    // @aws-sdk/client-s3: as in esbuild.core.js, only for opening a zip from S3 (unzipper, via exceljs), which Pandesh never does.
    external: ['electron', '@xenova/transformers', 'onnxruntime-web', 'onnxruntime-node', 'sharp', '@aws-sdk/client-s3'],
    logLevel: 'info',
  });
  await esbuild.build({
    entryPoints: [path.join(desktopRoot, 'src', 'preload.ts')],
    bundle: true,
    platform: 'node',
    format: 'cjs',
    target: 'node24',
    outfile: path.join(desktopRoot, 'out', 'preload.js'),
    sourcemap: true,
    external: ['electron'],
    logLevel: 'info',
  });
  // Phase 2 UI (PANDESH_UI_V2): React from the repository's existing
  // dependencies, bundled to one local script so the renderer CSP
  // (script-src 'self', no network) is unchanged.
  await esbuild.build({
    entryPoints: [path.join(desktopRoot, 'renderer-v2', 'src', 'main.tsx')],
    bundle: true,
    platform: 'browser',
    format: 'iife',
    target: 'chrome156',
    jsx: 'automatic',
    // PANDESH_UI_V2_DEV=1: readable development bundle with inline source maps (debugging only).
    minify: process.env.PANDESH_UI_V2_DEV !== '1',
    sourcemap: process.env.PANDESH_UI_V2_DEV === '1' ? 'inline' : false,
    nodePaths: [path.join(desktopRoot, '..', '..', 'node_modules')],
    define: { 'process.env.NODE_ENV': process.env.PANDESH_UI_V2_DEV === '1' ? '"development"' : '"production"' },
    outfile: path.join(desktopRoot, 'renderer', 'v2', 'app.js'),
    logLevel: 'info',
  });
  // The 3D Workshop's engine (Babylon.js, Apache-2.0) is its own script, loaded only when a 3D workshop opens, so the
  // window's start-up never pays for it. Same CSP: a local script, no network; the CC0 studio HDRI is embedded.
  await esbuild.build({
    entryPoints: [path.join(desktopRoot, 'renderer-v2', 'src', 'workshop', 'engine3d', 'index.ts')],
    bundle: true,
    platform: 'browser',
    format: 'iife',
    target: 'chrome156',
    minify: process.env.PANDESH_UI_V2_DEV !== '1',
    sourcemap: process.env.PANDESH_UI_V2_DEV === '1' ? 'inline' : false,
    nodePaths: [path.join(desktopRoot, '..', '..', 'node_modules')],
    loader: { '.hdr': 'base64' },
    define: { 'process.env.NODE_ENV': process.env.PANDESH_UI_V2_DEV === '1' ? '"development"' : '"production"' },
    // Babylon.js is Apache-2.0: keep its licence comments in the shipped script.
    legalComments: 'eof',
    outfile: path.join(desktopRoot, 'renderer', 'v2', 'workshop3d.js'),
    logLevel: 'info',
  });
  // The 3D scene runtime (three.js, MIT): not loaded by the window at all. The host inlines it into a scene page when it
  // serves that page to the sandboxed preview (host/designPreview.ts), so the preview's policy stays "no network".
  await esbuild.build({
    entryPoints: [path.join(desktopRoot, 'renderer-v2', 'src', 'workshop', 'sceneRuntime', 'index.js')],
    bundle: true,
    platform: 'browser',
    format: 'iife',
    target: 'chrome156',
    minify: process.env.PANDESH_UI_V2_DEV !== '1',
    nodePaths: [path.join(desktopRoot, '..', '..', 'node_modules')],
    // three.js is MIT: keep its licence comment in the shipped script.
    legalComments: 'eof',
    outfile: path.join(desktopRoot, 'renderer', 'v2', 'sceneRuntime.js'),
    logLevel: 'info',
  });
  // Build 264 Stage: its three.js engine is its own script, loaded only when the Stage opens (same CSP, no network).
  await esbuild.build({
    entryPoints: [path.join(desktopRoot, 'renderer-v2', 'src', 'stage', 'engine', 'index.ts')],
    bundle: true,
    platform: 'browser',
    format: 'iife',
    target: 'chrome156',
    minify: process.env.PANDESH_UI_V2_DEV !== '1',
    nodePaths: [path.join(desktopRoot, '..', '..', 'node_modules')],
    // three.js is MIT: keep its licence comment in the shipped script.
    legalComments: 'eof',
    outfile: path.join(desktopRoot, 'renderer', 'v2', 'stage3d.js'),
    logLevel: 'info',
  });
  // The desktop panda's page (renderer/v2/companion.html): its own small window, the same bridge and CSP.
  await esbuild.build({
    entryPoints: [path.join(desktopRoot, 'renderer-v2', 'src', 'companion', 'main.tsx')],
    bundle: true,
    platform: 'browser',
    format: 'iife',
    target: 'chrome156',
    jsx: 'automatic',
    minify: process.env.PANDESH_UI_V2_DEV !== '1',
    sourcemap: process.env.PANDESH_UI_V2_DEV === '1' ? 'inline' : false,
    nodePaths: [path.join(desktopRoot, '..', '..', 'node_modules')],
    define: { 'process.env.NODE_ENV': process.env.PANDESH_UI_V2_DEV === '1' ? '"development"' : '"production"' },
    outfile: path.join(desktopRoot, 'renderer', 'v2', 'companion.js'),
    logLevel: 'info',
  });
  // A task capsule's page (renderer/v2/capsule.html): a floating chat window per conversation, the same bridge and CSP.
  await esbuild.build({
    entryPoints: [path.join(desktopRoot, 'renderer-v2', 'src', 'capsule', 'main.tsx')],
    bundle: true,
    platform: 'browser',
    format: 'iife',
    target: 'chrome156',
    jsx: 'automatic',
    minify: process.env.PANDESH_UI_V2_DEV !== '1',
    sourcemap: process.env.PANDESH_UI_V2_DEV === '1' ? 'inline' : false,
    nodePaths: [path.join(desktopRoot, '..', '..', 'node_modules')],
    define: { 'process.env.NODE_ENV': process.env.PANDESH_UI_V2_DEV === '1' ? '"development"' : '"production"' },
    outfile: path.join(desktopRoot, 'renderer', 'v2', 'capsule.js'),
    logLevel: 'info',
  });
  // The Stage on its own page with a scripted demo (renderer/v2/stage-demo.html), for design review.
  await esbuild.build({
    entryPoints: [path.join(desktopRoot, 'renderer-v2', 'src', 'stage', 'demo', 'main.tsx')],
    bundle: true,
    platform: 'browser',
    format: 'iife',
    target: 'chrome156',
    jsx: 'automatic',
    minify: process.env.PANDESH_UI_V2_DEV !== '1',
    nodePaths: [path.join(desktopRoot, '..', '..', 'node_modules')],
    define: { 'process.env.NODE_ENV': '"production"' },
    outfile: path.join(desktopRoot, 'renderer', 'v2', 'stageDemo.js'),
    logLevel: 'info',
  });
}

bundle().catch((err) => {
  console.error(err);
  process.exit(1);
});
