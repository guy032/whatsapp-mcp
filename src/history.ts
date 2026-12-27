/**
 * Asking WhatsApp for more than recent history, and knowing when it has all arrived.
 *
 * A phone sends its history once, to a device that has just been linked. What it sends depends on what the device
 * asks for while linking: RECENT covers about three months, and a full sync adds FULL chunks after it. Without a
 * day limit in the request a full sync covers about a year; with a large one, phones have sent about three years
 * (that's their own cap, and only what the phone itself still holds). Baileys asks for the full sync but sends no
 * limits and has no option for them, and by default it throws the FULL chunks away when they come.
 */
import { proto } from '@whiskeysockets/baileys';

const { FULL } = proto.HistorySync.HistorySyncType;

/** Ten years and 2 GB: more than a phone sends, so its own limits decide. Without a size it stops at about 50 MB. */
export const FULL_SYNC_LIMITS = { fullSyncDaysLimit: 3650, fullSyncSizeMbLimit: 2048 };

const asked = new WeakSet<object>();

/**
 * Put the limits into what a new link sends. Baileys builds that message itself, so this adds them where it is
 * encoded. It is only sent when linking: an existing link, and every later connection, is untouched.
 */
export function askForFullHistory(deviceProps: { encode: (m: any, w?: any) => any } = proto.DeviceProps as any) {
  const encode = deviceProps.encode;
  if (asked.has(encode)) return;
  const withLimits = (m: any, w?: any) =>
    encode.call(deviceProps, m?.requireFullSync && m.historySyncConfig ? { ...m, historySyncConfig: { ...m.historySyncConfig, ...FULL_SYNC_LIMITS } } : m, w);
  asked.add(withLimits);
  deviceProps.encode = withLimits;
}

/** After the recent part is in, wait this long without any history before deciding no more is coming now. */
export const FULL_WAIT_MS = 3 * 60_000;
/** A chunk that was announced but not stored by then has failed. */
export const CHUNK_MAX_MS = 60_000;

/** Baileys asks whether to download a chunk. It also asks by type alone, to see what is switched on: that's no chunk. */
export const isChunk = (n: Notice) => Boolean(n.directPath || n.initialHistBootstrapInlinePayload?.length);
type Notice = { syncType?: number | null; directPath?: string | null; initialHistBootstrapInlinePayload?: Uint8Array | null };

/** The history arriving in one session. Chunks that miss it wait at WhatsApp and come with a later pull. */
export class HistoryImport {
  /** Percent of the recent part, and of the full part once any of it came. */
  private recent: number | null = null;
  private full: number | null = null;
  private lastAt = 0;
  /** When the chunk now being downloaded was announced. WhatsApp counts it as delivered, so ending now would lose it. */
  private openAt: number | null = null;

  /** A chunk is about to be downloaded. */
  announced(syncType: number | null | undefined, now = Date.now()) {
    this.openAt = this.lastAt = now;
    if (syncType === FULL) this.full ??= 0;
  }

  stored(syncType: number | null | undefined, progress: number | null | undefined, now = Date.now()) {
    this.openAt = null;
    this.lastAt = now;
    // the largest so far: a chunk of names after the last messages may carry a progress of 0
    if (syncType === FULL) this.full = Math.max(this.full ?? 0, progress ?? 0);
    else if (typeof progress === 'number') this.recent = Math.max(this.recent ?? 0, progress);
  }

  /** Is a chunk halfway in? */
  busy(now = Date.now()) { return this.openAt !== null && now - this.openAt < CHUNK_MAX_MS; }

  /** Is older history arriving in this session? */
  get older() { return this.full !== null; }

  /** For the progress bar. */
  get percent() { return this.full ?? this.recent; }

  /** Has a first link received all it will get for now? */
  complete(now = Date.now()) {
    if (this.busy(now)) return false;
    if (this.recent === 100 && this.full === 100) return true;
    return (this.recent === 100 || this.older) && now - this.lastAt > FULL_WAIT_MS;
  }
}
