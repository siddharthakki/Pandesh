#!/usr/bin/env node
// node scripts/fetch-ocr-models.mjs
//
// Fetches (once) PP-OCRv6 medium, which core/runtime/ppOcr.ts reads scans with, into ./models/pp-ocrv6-medium/.
// Build-time only: the packaged app never downloads anything.
//
//   Source : https://huggingface.co/PaddlePaddle (PP-OCRv6_medium_det_onnx, PP-OCRv6_medium_rec_onnx), fixed revisions
//   Model  : PaddlePaddle PP-OCRv6 medium, Apache-2.0
//   Result : about 139 MB. Every file is checked against the SHA-256 below; a mismatch aborts.
import { createHash } from 'node:crypto';
import fs from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';

const dir = path.join(path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..'), 'models', 'pp-ocrv6-medium');
const DET = 'https://huggingface.co/PaddlePaddle/PP-OCRv6_medium_det_onnx/resolve/61323801669c338b7891481ec7bac61ce31b576a';
const REC = 'https://huggingface.co/PaddlePaddle/PP-OCRv6_medium_rec_onnx/resolve/50c7eacafc52fa7bcf4194e8cd08e46f8558504b';
const FILES = [
  ['det.onnx', `${DET}/inference.onnx`, 'eb13b44b25bb36f89528b68720af8a61d9cf381176107f465db1757b65d086e1'],
  ['rec.onnx', `${REC}/inference.onnx`, '9c09abf0957f7968c7586464b7397b84ad2387a0497a351af40e9acc71b673ba'],
  ['rec.yml', `${REC}/inference.yml`, '991b700facf5b50a7de193468207d5f4255b538dde0d312ae3b7c7a9b6873129'],
];
const good = (file, sum) => fs.existsSync(file) && createHash('sha256').update(fs.readFileSync(file)).digest('hex') === sum;

fs.mkdirSync(dir, { recursive: true });
for (const [name, url, sum] of FILES) {
  const file = path.join(dir, name);
  if (good(file, sum)) { console.log(`[fetch-ocr-models] ${name} is there and verified`); continue; }
  console.log(`[fetch-ocr-models] downloading ${name} ...`);
  const res = await fetch(url); if (!res.ok) throw new Error(`HTTP ${res.status} for ${url}`);
  const part = `${file}.part`; fs.writeFileSync(part, Buffer.from(await res.arrayBuffer()));
  if (!good(part, sum)) { fs.rmSync(part, { force: true }); throw new Error(`${name} does not match its checksum`); }
  fs.renameSync(part, file);
}
fs.writeFileSync(path.join(dir, 'NOTICE.txt'), 'PP-OCRv6 medium (text detection and text recognition), Copyright PaddlePaddle Authors, Apache License 2.0\nhttps://huggingface.co/PaddlePaddle  https://www.apache.org/licenses/LICENSE-2.0\nThe files are unchanged; inference.onnx is stored here as det.onnx and rec.onnx.\n');
