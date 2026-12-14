/**
 * Disk check before any download (first-run setup). A download needs its own size plus a margin of 10% or 2 GB,
 * whichever is larger, so a model never fills the drive it is stored on.
 */
export const MIN_MARGIN_BYTES = 2 * 1024 ** 3;

export function requiredWithMargin(downloadBytes: number): number {
  return downloadBytes + Math.max(MIN_MARGIN_BYTES, Math.ceil(downloadBytes * 0.1));
}

export interface DiskVerdict { ok: boolean; requiredBytes: number; freeBytes: number | null; reason?: string }

const gb = (b: number) => `${(b / 1024 ** 3).toFixed(1)} GB`;

/** `freeBytes` null = the drive could not be read: that never authorizes a download. */
export function checkDiskForDownload(freeBytes: number | null, downloadBytes: number): DiskVerdict {
  const requiredBytes = requiredWithMargin(downloadBytes);
  if (freeBytes === null || !Number.isFinite(freeBytes) || freeBytes <= 0) {
    return { ok: false, requiredBytes, freeBytes: null, reason: `Pandesh could not read how much free space this drive has, so it will not start a ${gb(downloadBytes)} download. Check the drive and try again.` };
  }
  if (freeBytes < requiredBytes) {
    return { ok: false, requiredBytes, freeBytes, reason: `This model is about ${gb(downloadBytes)} and Pandesh keeps a safety margin, so it needs ${gb(requiredBytes)} free. Only ${gb(freeBytes)} are free. Free some space, or pick a smaller model.` };
  }
  return { ok: true, requiredBytes, freeBytes };
}
