/**
 * "Click Press Me in the window titled X": the window is on the screen already, no app has to be opened for it.
 * (Until 25 December 2026 this pattern had lost its backslashes and never matched; found while reading the engine.)
 */
export const speaksOfAnOpenWindow = (request: string): boolean =>
  /\b(?:click|press|type|enter|select|read)\b/i.test(request)
  && /\b(?:window|dialog|app)\s+(?:titled|named|called)\b|\b(?:in|into|on)\s+the\s+[\w .-]{1,40}\s+(?:window|dialog)\b/i.test(request)
  && !/\b(?:open|launch|start)\b/i.test(request);
