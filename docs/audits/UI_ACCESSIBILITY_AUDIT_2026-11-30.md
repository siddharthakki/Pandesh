<!-- Saved 2026-11-30 from the audit as delivered in the session (code review of renderer-v2 and app.css; Impeccable's binary was not run). -->

## Impeccable audit: Pandesh desktop UI

I audited what you use every day: `apps/desktop/renderer-v2` (React, 13,000 lines) and its stylesheet apps/desktop/renderer/v2/app.css. I left out `src/webview-v2`, the old VS Code panel, which hasn't changed since 2026-10-24. This is a review of the code only; I changed nothing.

**What didn't run:** Impeccable's checking tool. Its launcher downloads a compiled `.exe` from the author's GitHub and runs it, and I won't run an unvetted program. So there are no screenshots or measurements from the running app. Contrast figures are calculated from the colour values in the stylesheet, and a helper agent checked accessibility in the components; I re-checked its most important findings myself. For the same reason the report isn't saved to a file; saving goes through that same tool.

| #         | Dimension                | Score     | Key finding                                                                                                           |
| --------- | ------------------------ | --------- | --------------------------------------------------------------------------------------------------------------------- |
| 1         | Accessibility            | 2         | The chat never tells a screen reader that an answer has finished, and the light theme's status text fails AA contrast |
| 2         | Performance              | 3         | Good loading. Two small animations move layout properties                                                             |
| 3         | Theming                  | 2         | Colours are well tokenised, but light-theme accent text fails contrast and there are 626 inline styles                |
| 4         | Responsive               | 3         | Has a narrow layout. Some fixed widths and two controls below 24 px                                                   |
| 5         | Implementation integrity | 2         | Sizes have drifted: 16 font sizes and 17 corner-radius values                                                         |
| **Total** |                          | **12/20** | **Acceptable**                                                                                                        |

**Implementation integrity: partial pass.** The colour system is coherent and specific to Pandesh: one accent colour (`pulse`), plus attention, verified and danger. The stylesheet hard-codes only 21 colours outside those tokens. But font sizes, corner radii and 626 inline `style={{}}` blocks have grown screen by screen. Examples: 89 inline `fontSize: 14`, sizes like 11.5 and 13.5 px, and 17 different radius values.

### Findings

**No P0 issues.** 5 P1, 4 P2, 1 P3.

**[P1] Light theme: coloured status text fails AA contrast**

- **What:** About 40 pills, chips and status labels use accent colours as text, for example `.tl-pill`, `.ex-chip`, `.mh-pill`, `.change-status`, `.settings-availability`.
- **Numbers:** In the light theme, teal (`pulse`) is 3.1:1 on the page background and 2.9:1 on raised surfaces. Amber (`attention`) is 3.4:1 and blue (`verified`) is 4.48:1. These labels are 11–13 px, so they need 4.5:1. The dark theme passes everywhere.
- **Fix:** Add darker text variants for the light theme, such as `--pulse-ink`. Fix it with `/impeccable colorize`.

**[P1] Grey hint text fails AA in both themes**

- **What:** `--faint` is used as text colour in 11 rules, for example timeline times, empty states, Mail Hub table headers and disabled labels.
- **Numbers:** 3.2–3.9:1 in dark, 2.8–3.2:1 in light.
- **Fix:** Use `--muted` for text and keep `--faint` for decoration only.

**[P1] Screen readers never hear that an answer finished** (`Chat.tsx:621`)

- **What:** The live region wraps the streaming text, a timer that updates every second, and the Stop button. When the run ends, the region is removed and the final answer appears in a transcript that isn't announced.
- **Fix:** Put `role="log"` on the transcript, and move the timer and the Stop button out of the live region. Fix it with `/impeccable harden`.

**[P1] Popovers trap or lose keyboard users**

- **Route popover (`Chat.tsx:491`):** no Escape, focus isn't moved in, focus isn't returned.
- **Cloud-confirm dialog (`ComposerControls.tsx:62`):** no focus handling and no Escape. This is the dialog that asks before sending a chat to a cloud model, so it matters most.
- **Command palette and feedback dialog:** no `aria-modal` and no focus trap.
- `FolderControl` already does all of this properly and is the pattern to copy.

**[P1] Unlabelled form fields** (`ProjectPorts.tsx:116–119`)

- Two inputs have a placeholder and no label, and one select has no label at all.

**[P2] No `<main>` landmark, and many views have no h1**

- **What:** The content area is a `div`. An active chat, Bots, Second Brain, Radar, Revenue, Software, Tools, Automations, Workspaces and Connections show their title in a `<span>`.
- **Also:**
  - `aria-label="Sending"` on the pending message (`Chat.tsx:606`) can hide the message text from a screen reader.
  - 7 `aria-label`s sit on plain `div`s, where screen readers ignore them.

**[P2] Four tab bars have no arrow-key support**

- **Where:** `SecondBrain`, `Software`, `Team`, `ToolsHub`. `Places.tsx` already does this right.
- **Mail Hub rows** (`MailHub.tsx:214, 371`) can be focused and opened with Enter but have no role, and Space does nothing.

**[P2] Reduced motion switches off all motion**

- **What:** `app.css:42` sets `* { transition: none !important; animation: none !important; }`. That also removes the mission "live" pulse and step spinners, which are the only signal that work is in progress.
- **Fix:** Replace them with a static indicator instead of nothing. Fix it with `/impeccable animate`.

**[P2] Controls and fixed widths**

- **Small targets:** the Mail Hub switch is 36×20 px and the attachment remove button is 22×22 px. Both are under the 24 px minimum.
- **Fixed widths:** the timeline is 420 px, history 264 px, and the workshop panel has a 460 px minimum. Together they squeeze the chat at medium window widths. Fix with `/impeccable adapt`.

**[P3] Animations move layout properties**

- The `.mission-bar` progress bar animates `width`, and the switch knob animates `left`. Using `transform` would be cheaper. This is a small cost.

### Patterns

- **Inline styles everywhere:** 626 of them across 34 files duplicate type and spacing that belong in the stylesheet. This is where the size drift comes from.
- **Light theme as an afterthought:** the tokens were tuned for dark (the default), and the light-theme accent colours were never checked for text contrast.

### What's working

- **Accessibility basics:** every icon-only button has a label (179 `aria-label`s), and there are 100 status and alert regions. There's one global `:focus-visible` ring, `aria-current` and `aria-expanded` are used throughout, and there are no `tabIndex` values above 0.
- **Dark theme:** contrast is excellent. Body text is 15.8:1 and secondary text 8.2:1.
- **Loading and security:** the 3.8 MB 3D engine loads only when a 3D workshop opens. The CSP allows nothing from the network, and fonts are local.
- **Components to copy:** `FolderControl` and the `Places` tabs are the models for the fixes above.

### Recommended order

1. **[P1] `/impeccable colorize`:** light-theme text tokens, and `--faint` only for decoration.
2. **[P1] `/impeccable harden`:** chat announcements, popover focus and Escape, field labels, `aria-modal`.
3. **[P2] `/impeccable adapt`:** `<main>` and h1s, tab keyboard support, 24 px targets, fixed widths.
4. **[P2] `/impeccable animate`:** a reduced-motion version that still shows progress.
5. **`/impeccable polish`:** move inline styles into a small set of size and radius tokens.

The fixes would fit the current priority on everyday reliability: they're accessibility and contrast corrections on screens that already exist, not new screens. You can ask for these one at a time, all at once, or in any order.

## Remediation of the five P1 findings (2026-11-30, branch fix/no-card-for-missing)

| Finding | What changed |
| --- | --- |
| Light-theme status text | New semantic text tokens `--pulse-ink`, `--attention-ink`, `--verified-ink`, `--danger-ink` in `app.css` (dark: the same colours, danger slightly lighter; light: darker variants). Every text `color:` that used a status colour now uses its ink: 51 stylesheet rules and 71 inline styles. Borders, fills, dots and focus rings keep the original colours. |
| `--faint` as text | New `--faint-ink` (dark #8A9199, light #646A72) for hint text, so the three text levels stay distinct; `--faint` itself is unchanged and used for decoration only. |
| Chat completion not announced | The running block is no longer a live region (no tokens, timer or Stop announced). A visually hidden status line says "Pandesh replied: …" once per finished reply (`announce.ts`); opening or reloading a chat says nothing. The transcript is `role="log"` (not live) with a name; `aria-label="Sending"` became visually hidden text. |
| Popovers and confirmations | New `useDialogFocus` hook (`dialogFocus.ts`), FolderControl's pattern: focus in, Escape in the capture phase, focus back to the opener, optional Tab trap. Route popover: focus in, Escape, focus back to its button. Cloud confirmation: `aria-modal`, focus starts on "Stay on this PC", Tab stays inside, Escape = Stay on this PC (never selects the cloud model), focus back to the model menu. Command palette and feedback dialog: `aria-modal` and Tab trap (Escape and focus return were already in App); the palette also sets `aria-activedescendant`. |
| Unlabelled Project Ports fields | Visually hidden `<label htmlFor>` for the label, folder and kind fields. |

Measured contrast (WCAG 2, minimum over canvas, surface and raised): light pulse-ink 5.03, attention-ink 5.34, verified-ink 5.71, danger-ink 5.88, faint-ink 4.73; dark faint-ink 4.90, danger-ink 6.09. Checked by `apps/desktop/test/uiV2AccessibilityRendererUi.test.ts`, which also guards that no text colour uses a status colour or `--faint` directly.

The P2 and P3 findings are not addressed here.
