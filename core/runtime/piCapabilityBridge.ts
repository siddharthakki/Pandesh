/**
 * The governed Core capability surface, made reachable by the chat agent.
 *
 * Port Manager, System Management, Intelligence Scout, the browser/computer
 * surface and the Hermes specialist surface were all registered in the shared
 * `GovernedCapabilityRegistry`, but the live chat engine (Pi) builds its own
 * tool list and only bridged the connector and memory capabilities. The
 * result was a capability that existed in Core and was unreachable from a
 * conversation: "check my setup" could not call `port_check_setup`, a watch
 * could not be created, and no skill could be invoked.
 *
 * This module is that route and nothing more. It exposes the selected
 * capabilities' definitions verbatim and dispatches through the same
 * `dispatchCapability` fabric the connectors and memory use, so:
 *   - read-only calls never need an approval,
 *   - consequential calls inherit the existing 'mutation' approval envelope,
 *   - the redaction projection still runs before the approval summary and the
 *     durable evidence are written,
 *   - one approval authority, one evidence store, no second runtime.
 */
import type { NetworkDrive } from './networkPlaces';
import type { CoreDatabase } from '../db/connection';
import type { CapabilityDispatchResult } from '../shared/wireTypes';
import { dispatchCapability } from '../domain/capabilityDispatch';
import type { GovernedCapabilityRegistry } from './governedCapability';
import { buildCapabilityBrief } from './capabilityBrief';
import { groupsForText } from './chatToolSelection';
import { asksWhatIsInFront } from './screenClaims';
import { BUILD_WEB_REQUEST } from './makeIntent';
import type { CapabilityInventory } from './capabilityInventory';
import { appNamedForWork } from './appNames';
import type { PublicWebFacts } from '../domain/publicWebRead';
import { pictureEdit } from '../shared/pictureWishes';

export interface PiCapabilityBridge {
  /**
   * `deferred` definitions belong to chat capabilities the request did not point at: they are executable, but the
   * chat engine offers them only when the model asks for their group (request_tools).
   */
  definitions: Array<{ name: string; description: string; parameters: any; consequential: boolean; capabilityId?: string; deferred?: boolean }>;
  dispatch(toolName: string, args: Record<string, unknown>, resultRoomChars?: number): Promise<CapabilityDispatchResult>;
  /**
   * The honest, current capability brief: what this build can really do and
   * what is unavailable right now, with the reason. It is built from the
   * registry - the one authority that can execute - so it never lists a
   * capability that has no working tool behind it.
   */
  brief: string;
}

/**
 * The capabilities the chat surface deliberately exposes.
 *
 * This is an explicit allowlist, not "everything the registry owns": the
 * chat model already has the workspace, connector and memory surfaces, and a
 * 27B local model is measurably worse at choosing between a large undirected
 * tool list. Each id below is a capability whose tools the Pandesh system
 * prompt already instructs the model to use, or a capability that is useless
 * without a conversational route.
 *
 * The list grows in deliberate steps, and the capability brief travels with
 * it: a larger list is only safe when the model is told what is in it and
 * what is not.
 */
export const CHAT_CAPABILITY_IDS = [
  // The bounded operator set. This is deliberately NOT every capability the
  // registry owns: a live turn with the previous 20-capability list produced
  // 149 tools and ~29k prompt tokens, and the local model answered with one
  // token and no tool call. The same model answered a plain greeting, so the
  // limit is the tool surface, not the model call. These ten cover the
  // acceptance workflows (documents, ComfyUI, phone, plan, wish, browser,
  // research) plus honest capability reporting.
  'image-studio',
  'picture-edit',
  'filesystem',
  'document-tools',
  'household',
  'plan',
  'wish',
  'browser',
  'research',
  'capability-inventory',
  'ollama-management',
  'weather',
] as const;

/**
 * Selects a small, targeted capability set based on the user's current request.
 * Keeps prompt payload bounded (~2-5k tokens instead of ~29k), preventing
 * small/local model overload and empty responses.
 */
/** Wording that points at a Bot: its name, "bot", recurring monitoring, or Pandesh's own health and code. */
export const BOT_INTENT = /\b(?:bots?|inbox assistant|pc manager|ai scout|pandesh engineer|engineer|automations?|every (?:morning|evening|night|day|week|weekday|monday|tuesday|wednesday|thursday|friday|saturday|sunday)|each (?:morning|evening|day|week)|daily|weekly|monitor(?:ing)?\s+(?:my|the|our|all|any|this|these|installed|new|for|local|software|updates?|email|e-mail|inbox)|keep an eye on|keep track of|follow new|watch for|recurring|routines?)\b|\b(?:why is|why does|what(?:'s| is) wrong with|what(?:'s| is) missing (?:for|in)|which features)\b[^.?!]{0,60}\bpandesh\b|\bpandesh\b[^.?!]{0,40}\b(?:slow|broken|fail(?:s|ed|ing)?|crash\w*|source code|codebase|commits?|architecture)\b/i;

/** What the standard Bots are responsible for: mail, this PC's software, AI releases, Pandesh itself. */
export const BOT_TOPIC = /\b(?:e-?mails?|mail|inbox|gmail|software|programs?|apps?|updates?|upgrades?|installed|disk space|ai (?:models?|releases?|news|tools?)|local (?:ai|models?)|new models?|llms?|3090|gpu|pandesh|bots?)\b/i;

/** True when recurring or delegated work in a Bot's area is asked for: the Bot tools then own it, not the household routines. */
export function isBotRequest(text: string): boolean {
  return BOT_INTENT.test(text) && BOT_TOPIC.test(text);
}

export function selectCapabilitiesForIntent(requestText?: string): readonly string[] {
  if (!requestText || !requestText.trim()) {
    return [
      'capability-inventory',
      'ollama-management',
      'weather',
      'research',
    ] as const;
  }
  const text = requestText.trim();
  const caps = new Set<string>();

  // Lightweight catalog tools always available
  caps.add('capability-inventory');
  caps.add('ollama-management');

  // Revenue team: the pipeline tools for leads, offers and drafts (core/runtime/revenueCapability.ts).
  if (/\b(?:leads?|prospects?|offers?|outreach|pipeline|revenue|catering|sales|marketing|social[- ]media|instagram|campaign|posts?|kunden|angebot)\b/i.test(text)) {
    caps.add('revenue');
  }

  // The Workshop: 3D models, simulations and pages, and their follow-ups (rotate, pull apart, change a part, export).
  if (/\b(?:3-?d|three[- ]d|workshop|assembl(?:y|ies)|gears?|gearbox|mechanism|mechanical|exploded?|explode|pull (?:it|them|this) apart|put (?:it|them) back|reassembl\w*|turntable|glb|gltf|simulat\w*|queues?|serving counters?|arrival rate|waiting times?|landing pages?|web ?pages?|home ?pages?|page design|mock-?ups?|headings?|contact button|hero section|slide ?shows?|promo(?:tional)? (?:video|clip|reel)s?|reels?|make it (?:vertical|square|landscape|portrait))\b/i.test(text)) {
    caps.add('workshop');
  }

  // Blender: 3D projects, renders and exports (core/runtime/blenderCapability.ts). Creative run cs6 (2026-12-14): the "3d" tool
  // group was chosen for "In Blender, create … chest.blend", but no rule here added the capability, so no Blender tool reached
  // the model and it said it had none.
  if (/\b(?:blender|\.?blend|3-?d|three[- ]d|glb|gltf|fbx|stl|low[- ]?poly|meshes|mesh|keyframes?|turntable|flythrough|rigs?|rigging|game assets?)\b/i.test(text) || groupsForText(text).has('3d')) {
    caps.add('blender');
  }

  // Windows controls: volume, brightness, media keys, playing music or a video (core/runtime/windowsControls.ts).
  if (groupsForText(text).has('controls')) caps.add('windows-controls');
  if (groupsForText(text).has('phone')) caps.add('phone');

  // Media production: narrated videos, slideshows, checking a media file (core/runtime/mediaProduction.ts).
  if (/\b(?:videos?|narrat\w*|voice-?overs?|subtitles?|thumbnails?|youtube|shorts?|reels?|clips?|mp4|media_\w+|faceless|bedtime stor(?:y|ies)|audio file|soundtrack)\b/i.test(text)) {
    caps.add('media-production');
  }

  // My Bots: a Bot named or addressed, recurring monitoring, or a question about Pandesh itself for the Engineer
  // (core/runtime/bots/botCapability.ts).
  if (BOT_INTENT.test(text)) {
    caps.add('bots');
  }

  // Weather intent
  if (/\b(?:weather|forecast|temperature|rain|snow|degrees|celsius|umbrella|climate)\b/i.test(text)) {
    caps.add('weather');
  }

  // Web research / search / prices / shopping
  if (/\b(?:search|google|web|online|prices?|buy|buying|shop|shopping|links?|cheapest|cost|euro|eur|usd|\$|€|find (?:a|an|the)|compare)\b/i.test(text) || /https?:\/\//i.test(text)) {
    caps.add('research');
  }

  // System diagnostics / setup / hardware / processes / ports
  if (/\b(?:diagnostic|diagnose|telemetry|hardware|specs|ram|cpu|gpu|vram|disks?|storage|processes?|services?|ports?|check setup|setup health)\b/i.test(text)) {
    caps.add('system-management');
    caps.add('port-management');
  }

  // Desktop / screen / window inspection
  if (/\b(?:screenshot|screen|desktop|windows?\s+list|active\s+window)\b/i.test(text) || asksWhatIsInFront(text)) {
    caps.add('computer-use');
  }

  // Work done IN a Windows app (task 15, 2026-12-03): Notepad, Calculator, Paint, Office apps, or "operate"/"click" in one.
  if (/\b(?:notepad|calculator|rechner|paint|wordpad|microsoft\s+word|excel|powerpoint|outlook|onenote|snipping\s+tool|operate|click(?:ing)?\s+(?:on|the)|type\s+(?:in|into)|my\s+(?:chrome|browser)|in\s+chrome|(?:using|with)\s+chrome)\b/i.test(text)) {
    caps.add('operator');
  }

  // The same for any other app that is really installed here ("cut the first minute in Audacity").
  if (appNamedForWork(text)) caps.add('operator');

  // Changing a picture that is there (core/runtime/pictureEditCapability.ts).
  if (pictureEdit(text)) caps.add('picture-edit');

  // Image creation / editing / studio
  if (/\b(?:image|photo|picture|artwork|illustration|drawing|render|generate (?:an? )?image|edit (?:the |this )?image)\b/i.test(text)) {
    caps.add('image-studio');
  }

  // Documents / PDF / OCR / reading files
  // Build 256: Word, Excel and PowerPoint files are created here too (create_office_document).
  if (/\b(?:pdf|invoice|document|scan|scanned|ocr|receipt|transcribe|read\s+(?:the|this|a)\s+(?:file|doc|pdf|invoice)|docx|word\s+(?:doc|file)|excel|xlsx|spreadsheets?|budget|powerpoint|pptx|presentation|slide\s*deck|deck)\b/i.test(text)) {
    caps.add('document-tools');
    caps.add('filesystem');
  }

  // Filesystem navigation / files outside workspace
  if (/\b(?:folder|directory|files?|downloads?|documents?|desktop folder|read_file|find_file|locate_file)\b/i.test(text)) {
    caps.add('filesystem');
  }

  // Household / routines / obligations / PC organize. Recurring work in a Bot's area (mail, software, AI releases,
  // Pandesh itself) belongs to the Bot: offering routine_create beside bot_schedule made a small local model create an
  // "obligations" routine for "monitor installed software every day" (live test, 2026-11-17).
  if (!isBotRequest(text) && /\b(?:routine|every (?:week|morning|day)|bills?|obligations?|warrant(?:y|ies)|renewals?|organi[sz]e)\b/i.test(text)) {
    caps.add('household');
    caps.add('pc-organizer');
  }

  // Wish to reality / business
  if (/\b(?:wish|profitable|sell|business|deliverable)\b/i.test(text)) {
    caps.add('wish');
  }

  // Execution plan
  if (/\b(?:plan|step-by-step|phases?)\b/i.test(text)) {
    caps.add('plan');
  }

  // Browser inspection; a page, site or game to build is checked by running it (verify_web_artifact, Build 255).
  if (/\b(?:inspect_page|verify_web_artifact|browse|browser|open\s+site)\b/i.test(text) || BUILD_WEB_REQUEST.test(text)) {
    caps.add('browser');
  }

  // The chat tool groups already know what "current", "news" or "look up" mean: one definition, not a second fallback list.
  const groups = groupsForText(text);
  if (groups.has('web')) caps.add('research');
  if (groups.has('weather')) caps.add('weather');
  // Build 300: the owner's local n8n workflows (core/runtime/n8nCapability.ts), only when n8n or a workflow run is named.
  if (groups.has('n8n')) caps.add('n8n');
  if (groups.has('plugins')) caps.add('plugins');

  return Array.from(caps);
}


export interface BuildPiCapabilityBridgeOptions {
  db: CoreDatabase;
  registry: GovernedCapabilityRegistry;
  /** The conversation the turn belongs to — the anchor for the governed call. */
  correlationId: string;
  clientId: string;
  cwd: string;
  actor: string;
  /** The attempt that owns this turn, so the anchor attempt is settled with it. */
  ownerAttemptId?: string;
  /** Tool names already offered by another surface (workspace, connectors, memory). */
  excludeToolNames?: string[];
  /** The live inventory, when the caller already has one: it adds the
   * "installed here but no Pandesh workflow drives it" line to the brief. */
  inventory?: CapabilityInventory | null;
  signal?: AbortSignal;
  /** The turn runs on a local model (dispatch then reads ordinary local files without a card). */
  localModelTurn?: boolean | (() => boolean);
  /** What Core knows before something goes out to the public web; asked again at every call. */
  publicWeb?: () => PublicWebFacts | null;
  /** Network places the person named in this message (networkPlaces.ts). */
  namedPlaces?: () => readonly NetworkDrive[];
  /** The user request text, used to select the small relevant capability set. */
  requestText?: string;
  /**
   * The capability ids this surface offers. Defaults to the bounded chat
   * allowlist. A different surface (or a test proving that a capability the
   * chat list omits is still executable) can name a different set; the brief
   * follows the same set, so what the model is told and what it can call never
   * diverge.
   */
  capabilityIds?: readonly string[];
  /**
   * Capabilities the request did not select that the chat engine may add during the turn. Defaults, for a
   * request-selected set, to the rest of the chat set; an explicit `capabilityIds` defers nothing.
   */
  deferredCapabilityIds?: readonly string[];
}

/** Chat capabilities the intent selection can add beyond the bounded set. */
export const CHAT_EXPANDABLE_CAPABILITY_IDS = [...CHAT_CAPABILITY_IDS, 'plugins', 'system-management', 'port-management', 'computer-use', 'operator', 'pc-organizer', 'revenue', 'workshop', 'media-production', 'bots', 'windows-controls', 'blender', 'phone'] as const;

/**
 * Builds the bridge, or returns undefined when this build's registry owns none
 * of the selected capabilities. It never invents a tool the registry does not own.
 */
/** Capabilities whose tools ran in this conversation in the last six hours (bounded; never fails the turn). Exported for tests. */
export function recentCapabilityIds(db: CoreDatabase, conversationId: string, registry: { classify(toolName: string): { capabilityId: string } | undefined }, nowMs = Date.now()): string[] {
  try {
    const since = new Date(nowMs - 6 * 3600_000).toISOString();
    const rows = db.all<{ toolName: string }>('SELECT DISTINCT t.toolName AS toolName FROM tool_invocations t JOIN attempts a ON a.id = t.attemptId JOIN requests r ON r.id = a.requestId WHERE r.conversationId = ? AND t.startedAt >= ? LIMIT 60', [conversationId, since]);
    return [...new Set(rows.map((r) => registry.classify(r.toolName)?.capabilityId).filter((x): x is string => Boolean(x)))];
  } catch { return []; }
}

export function buildPiCapabilityBridge(options: BuildPiCapabilityBridgeOptions): PiCapabilityBridge | undefined {
  const { registry } = options;
  const capabilityIds = options.capabilityIds ?? (options.requestText ? selectCapabilitiesForIntent(options.requestText) : CHAT_CAPABILITY_IDS);
  const allowed = new Set<string>(capabilityIds);
  // A follow-up keeps the tools this conversation used recently ("make the wood dark red" after a Blender turn names no
  // Blender word): capabilities whose tools ran in this conversation in the last six hours.
  if (!options.capabilityIds && options.requestText) for (const id of recentCapabilityIds(options.db, options.correlationId, registry)) allowed.add(id);
  const deferredIds = new Set<string>(
    (options.deferredCapabilityIds ?? (options.capabilityIds || !options.requestText ? [] : CHAT_EXPANDABLE_CAPABILITY_IDS))
      .filter((id) => !allowed.has(id)),
  );
  const excluded = new Set(options.excludeToolNames ?? []);
  const definitions = registry.definitions().filter((def) => {
    if (excluded.has(def.name)) return false;
    const owner = registry.classify(def.name)?.capabilityId;
    return owner !== undefined && (allowed.has(owner) || deferredIds.has(owner));
  });
  if (definitions.length === 0) return undefined;
  const brief = buildCapabilityBrief({
    registry,
    exposedCapabilityIds: capabilityIds,
    inventory: options.inventory ?? null,
  });
  return {
    definitions: definitions.map((def) => {
      const capabilityId = registry.classify(def.name)?.capabilityId;
      return {
        name: def.name,
        description: def.description,
        parameters: def.parameters,
        consequential: registry.classify(def.name)?.risk === 'consequential',
        ...(capabilityId ? { capabilityId } : {}),
        ...(capabilityId && deferredIds.has(capabilityId) ? { deferred: true } : {}),
      };
    }),
    brief: brief.text,
    dispatch: (toolName, args, resultRoomChars) => dispatchCapability(options.db, registry, {
      ...(resultRoomChars ? { resultRoomChars } : {}),
      correlationId: options.correlationId,
      // The anchor attempt is NOT owned by the chat attempt: it is the
      // conversation's governed anchor, exactly like the connector and memory
      // bridges. An owned anchor is settled when its owning turn ends, and a
      // settled anchor is never reopened — so the next turn in the same
      // conversation could never reach a capability again.
      scopeIdentity: options.ownerAttemptId ?? options.correlationId,
      toolName,
      arguments: args,
      cwd: options.cwd,
      actor: options.actor,
      clientId: options.clientId,
      ...(options.signal ? { signal: options.signal } : {}),
      ...((typeof options.localModelTurn === 'function' ? options.localModelTurn() : options.localModelTurn) ? { localModelTurn: true } : {}),
      ...(options.publicWeb ? { publicWeb: options.publicWeb() } : {}),
      ...(options.namedPlaces ? { namedPlaces: options.namedPlaces() } : {}),
    }),
  };
}
