/**
 * Send-time messages for a missing model (Priority 6). Engine-neutral: a person may run Ollama, llama-swap, llama.cpp,
 * LM Studio or another local engine, so none of these names a command to type. Each says what is missing and points to the
 * setup wizard (Settings, "Set up Pandesh again"), which can find the engine and pick a model.
 */
const WHERE = 'Open Settings and choose "Set up Pandesh again" to see what is missing.';

/** No engine answered. `looked` is where Pandesh looked, shown so a person who runs an engine elsewhere can tell. */
export function noEngineMessage(looked: string): string {
  return `No model engine is running, so your message was not sent. ${WHERE} (Pandesh looked at ${looked}.)`;
}

/** An engine answered but has nothing Pandesh can chat with. */
export function noModelMessage(): string {
  return `Your model engine is running but has no chat model yet, so your message was not sent. ${WHERE}`;
}

/** The chosen model is not on the engine Pandesh uses. */
export function modelMissingMessage(model: string): string {
  return `The chosen model '${model}' is not available on your model engine right now. ${WHERE}`;
}

export function noVisionModelMessage(): string {
  return `None of your installed models can see images. Choose one that can, or add one to your engine, then try again. ${WHERE}`;
}

/**
 * The Core line of the Health card and the chat banner. A note about the model engine (not running, model missing) may
 * replace Core's own detail only while Core is connected: when Core did not start, its recorded reason stays, because the
 * engine note would blame the wrong thing (production 2026-12-16: Core down, banner said "No model engine is running").
 */
export function coreDetailWithModelNote(coreState: string, current: string | undefined, note: string | undefined): string | undefined {
  return coreState === 'connected' ? note : current;
}
