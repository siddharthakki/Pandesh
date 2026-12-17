// three.js ships without TypeScript types and @types/three is not installed (no new dependency for Build 264).
// The engine's own code stays typed; three.js itself is treated as untyped.
declare module 'three';
declare module 'three/examples/jsm/postprocessing/EffectComposer.js';
declare module 'three/examples/jsm/postprocessing/RenderPass.js';
declare module 'three/examples/jsm/postprocessing/UnrealBloomPass.js';
declare module 'three/examples/jsm/postprocessing/OutputPass.js';
declare module 'three/examples/jsm/loaders/GLTFLoader.js';
