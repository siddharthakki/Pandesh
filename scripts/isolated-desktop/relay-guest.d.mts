export function startGuestRelay(o: { requests: string; answers: string; target?: string; port?: number; pollMs?: number; firstByteMs?: number }): Promise<{ url: string; close(): Promise<void> }>;
