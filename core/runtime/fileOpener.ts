/** How a file is shown on the person's screen. null: the system's own file association (piAgentEngine.ts). Tests put a stand-in here, so a run opens no window. */
export const fileOpener: { open: ((file: string) => void) | null } = { open: null };
