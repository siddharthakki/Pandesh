/**
 * The Core process's inference coordinator, for code that is a module singleton and cannot take it by injection
 * (the Pi engine). Set once by the API server; absent in contexts without one (then nothing is gated).
 */
import type { InferenceCoordinator } from './inferenceCoordinator';

let active: InferenceCoordinator | undefined;

export function setActiveInferenceCoordinator(coordinator: InferenceCoordinator | undefined): void {
  active = coordinator;
}

export function getActiveInferenceCoordinator(): InferenceCoordinator | undefined {
  return active;
}
