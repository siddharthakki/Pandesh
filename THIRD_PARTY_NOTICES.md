# Third-party notices

Pandesh contains parts of these projects, all under the MIT License. The license text below applies to each.

- **steuer-skill**, https://github.com/neubauerwilli/steuer-skill. Copyright (c) 2026 Willi Neubauer. Used in `core/domain/taxStatement.ts`: column names, matching rule and keyword list, rewritten. A model for the steps in `core/platform/skills/financeSkills.ts`.
- **income-tax**, https://github.com/kt-npm-modules/income-tax. Copyright (c) 2025 Contributors. Used in `core/test/fixtures/bmfIncomeTax.json`: collected answers of the tax calculator of the German Finance Ministry.
- **Skills for Real Engineers**, https://github.com/mattpocock/skills. Copyright (c) 2026 Matt Pocock. A model for the methods in `core/platform/skills/workSkills.ts`, rewritten.
- **Ponytail**, https://github.com/DietrichGebert/ponytail. Copyright (c) 2026 DietrichGebert. A model for "The smallest change that is enough" in the same file, rewritten.

The installed app also carries **PP-OCRv6 medium** (text detection and recognition models), https://huggingface.co/PaddlePaddle. Copyright PaddlePaddle Authors, Apache License 2.0, https://www.apache.org/licenses/LICENSE-2.0, unchanged. `apps/desktop/scripts/ocr-worker.mjs` runs them and follows the steps that PaddleOCR describes for them, written anew.

Permission is hereby granted, free of charge, to any person obtaining a copy
of this software and associated documentation files (the "Software"), to deal
in the Software without restriction, including without limitation the rights
to use, copy, modify, merge, publish, distribute, sublicense, and/or sell
copies of the Software, and to permit persons to whom the Software is
furnished to do so, subject to the following conditions:

The above copyright notice and this permission notice shall be included in all
copies or substantial portions of the Software.

THE SOFTWARE IS PROVIDED "AS IS", WITHOUT WARRANTY OF ANY KIND, EXPRESS OR
IMPLIED, INCLUDING BUT NOT LIMITED TO THE WARRANTIES OF MERCHANTABILITY,
FITNESS FOR A PARTICULAR PURPOSE AND NONINFRINGEMENT. IN NO EVENT SHALL THE
AUTHORS OR COPYRIGHT HOLDERS BE LIABLE FOR ANY CLAIM, DAMAGES OR OTHER
LIABILITY, WHETHER IN AN ACTION OF CONTRACT, TORT OR OTHERWISE, ARISING FROM,
OUT OF OR IN CONNECTION WITH THE SOFTWARE OR THE USE OR OTHER DEALINGS IN THE
SOFTWARE.
