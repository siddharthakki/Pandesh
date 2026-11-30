// Preload of the activity office window: exactly two functions, nothing else of the desktop API.
import { contextBridge, ipcRenderer, type IpcRendererEvent } from 'electron';

const EVENT = 'pandesh-office:event';
const REPLAY = 'pandesh-office:replay';

contextBridge.exposeInMainWorld('pandeshOffice', {
  /** Live office events (already mapped and redacted by the host). Returns an unsubscribe function. */
  onEvent(listener: (event: unknown) => void): () => void {
    const handler = (_e: IpcRendererEvent, ev: unknown) => listener(ev);
    ipcRenderer.on(EVENT, handler);
    return () => { ipcRenderer.removeListener(EVENT, handler); };
  },
  /** The last `hours` hours of activity in the office's replay format. */
  replay(hours: number): Promise<unknown> {
    return ipcRenderer.invoke(REPLAY, hours);
  },
});
