# piHarness: tests on the production execution path

Production chat runs `RuntimeExecutor.runPiAgentLoop` -> `PiAgentEngine.executeAssistantTurn`. The legacy loops
(`runChat` / `runAgentLoop` / `runMissionLoop`) run only when a `ModelBackend` is injected, which production never does.
This harness builds the REAL executor with **no injected backend**, so a test exercises the same path.

```ts
import { createPiHarness, fakeCapability, sequence, OFFER_FAKE_TOOLS, afterToolResult } from './support/piHarness';

const cap = fakeCapability([{ name: 'fake_write', risk: 'consequential' }]);   // tools the model can call
const h = await createPiHarness({
  capabilities: [cap],
  answer: 'reject',                       // how the simulated user answers approval cards: approve | reject | none
  script: sequence([                      // model call N gets step N; a step may be a function that asserts on the call
    OFFER_FAKE_TOOLS,                     // fake tools are hidden until the model asks for their group (production selection rule)
    { tool: { name: 'fake_write', args: { value: 'x' } } },
    (call) => ({ text: `saw ${afterToolResult(call)}` }),
  ]),
});
const turn = await h.run('Save the value x in the project folder');   // runs to a terminal attempt state
await h.close();                                                      // afterEach
```

## What a turn returns (`TurnRecord`)
`status` (attempt lifecycle), `reply` (last assistant message), `outcome` (Core's judged `final_verification_recorded`:
`state`, `cause`, `passed`, `verdict` ...), `events` (all runtime events), `toolRows` (tool journal),
`approvals` (cards, with `toolName`), `modelCalls` (system prompt, messages and offered tool names for each model call).

## Script replies (`ScriptedReply`, in `scriptedOllama.ts`)
`{text}`, `{tool:{name,args}}`, `{tools:[...]}` (several calls at once), `{status:500|429|...}` (HTTP error), `{stall:true}` (headers sent, then
silence until the client drops it; `h.model.aborted` counts drops), `{raw:{...}}` (any message frame). `args` may be a raw string
(a model's malformed arguments). Helpers: `sequence(steps, fallback)`, `always(step)`, `afterToolResult(call)`, `lastUserText(call)`.
A `sequence` counts its calls: build a new one per test.

## How it submits and stops
`h.start(text)` = `createConversation` + `submitRequest` + `executor.execute(attemptId)`, what the desktop host does;
`h.stop(attemptId)` = `POST /v1/attempts/:id/cancel` on a real API server (the chat Stop button's route).

## Facts worth knowing
- One scripted model server is shared per test file (the engine reads the model URL once, when its module loads); each harness
  swaps in its script and clears the recorded calls. Run files in parallel is fine (separate processes).
- Fake tools use the capability id `document-tools` so they belong to the `documents` tool group; the script's first step is
  `request_tools {groups:['documents']}` (`OFFER_FAKE_TOOLS`). Real workspace tools (`read_file`, `write_file`, ...) are offered
  by request text as in production.
- A governed capability's approval card belongs to its own capability attempt; `approvals` finds it through its scope.
- Not covered: a fake clock. The engine and executor use real timers; keep scripts short and waits event-based (`h.waitFor`).
- Always set `KARKEDIKHA_OLLAMA_URL` to a dead address when you run the suite (the harness points the engine at its own server).
