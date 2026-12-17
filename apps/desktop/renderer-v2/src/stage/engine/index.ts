/**
 * Entry of renderer/v2/stage3d.js: puts the Stage engine on the window, so the main UI bundle can load it on demand
 * (the window's start-up never pays for three.js).
 */
import { createStageEngine } from './stageEngine';
import { createAvatarEngine } from './avatarEngine';

declare global { interface Window { PandeshStage3D?: { createStageEngine: typeof createStageEngine; createAvatarEngine: typeof createAvatarEngine } } }
window.PandeshStage3D = { createStageEngine, createAvatarEngine };
