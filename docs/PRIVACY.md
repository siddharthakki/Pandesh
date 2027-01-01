# Privacy, safety and local AI

Pandesh is intended to run a large part of your AI assistant workflow **locally on your Windows PC**, with your approval for consequential actions.

## Local model use

When configured to use **Ollama** at a local endpoint (typically `127.0.0.1:11434`), model inference happens through your own local runtime. Other separately configured providers may have different privacy policies or network behavior.

## Connected services

Gmail, Google Calendar, web search, cloud providers and other services can require internet access and external authorization. Do not infer that **everything** stays on-device merely because a local model is enabled. Each integration should disclose the permissions it requests and report denied requests accurately.

## The Android app

The app talks only to the PC it was paired with. Each ability is off until the person switches it on, and can be switched off again there:

- **Notifications** are read only when the chat asks for them. Messages with a code for signing in or paying are left out on the phone itself.
- **Apps** are used only if the person picked them. System settings, installers and password managers cannot be picked, password fields are never
  filled, and a tap that sends, pays, buys or deletes needs a yes each time.
- **The screen** is sent to the PC when the person asks about it with the power button, and only if the app in front allows pictures of itself.
- **"Hey Pandesh"**: when the phone hears a voice, the first two seconds go to the person's own PC, which checks them for the name. Nothing is kept.

- **Updates** come from that PC only, when the person has allowed it in Android. Only apps that are on the phone already, newer and signed with the same
  key are installed; the phone checks the file itself.

What the phone sends is used with the model that is chosen on the PC; the phone tools are not offered to cloud models.

## Memory and durable tasks

Pandesh stores selected conversation, task, schedule and memory information in local application data. Treat exported logs, ZIP files, SQLite databases, screenshots and support bundles as potentially sensitive. Do not upload them to public GitHub issues.

## Action safety

- For destructive/system-affecting operations, explicit approval and evidence-backed outcomes matter.
- The agent must not arbitrarily terminate unrelated processes.
- Approval for one file or action does not grant blanket permission for another.
- The assistant should state when it **cannot** access the relevant source, rather than fabricate a successful result.

## Community and security reports

Share only synthetic test data or carefully redacted screenshots. Remove credentials, email contents, local user paths, API endpoints that identify private resources, and any authorization tokens. For security vulnerabilities see [SECURITY.md](../SECURITY.md).

**Alpha limitation:** v0.1.1 is experimental and not a hardened operating-system sandbox. Back up important data and review every consequential action.
