'use strict';
const P = require('./protocol');

/**
 * A transport is any object with:
 *   write(buf: Buffer): Promise<void>
 *   read(maxLen: number, timeoutMs: number): Promise<Buffer>   // may return fewer bytes
 *   close(): Promise<void>
 *   info: { vid, pid, path, manufacturer?, product?, usbSerial? }
 */
class DnpSession {
  constructor(transport, { timeoutMs = 3000 } = {}) {
    this.t = transport;
    this.timeoutMs = timeoutMs;
    this._pending = Buffer.alloc(0);
    this._chain = Promise.resolve(); // serialise commands — the printer is strictly request/response
  }

  async _readExact(n) {
    const deadline = Date.now() + this.timeoutMs;
    while (this._pending.length < n) {
      const left = deadline - Date.now();
      if (left <= 0) throw new Error(`DNP: timed out waiting for ${n} bytes`);
      const chunk = await this.t.read(Math.max(512, n), left);
      if (chunk && chunk.length) this._pending = Buffer.concat([this._pending, chunk]);
    }
    const out = this._pending.subarray(0, n);
    this._pending = this._pending.subarray(n);
    return Buffer.from(out);
  }

  /** Send one query and return the cleaned ASCII payload. */
  query(arg1, arg2 = '') {
    const run = async () => {
      this._pending = Buffer.alloc(0);
      await this.t.write(P.buildCmd(arg1, arg2));
      const hdr = (await this._readExact(8)).toString('latin1');
      if (!/^\s*\d+\s*$/.test(hdr)) throw new Error(`DNP: bad reply header ${JSON.stringify(hdr)}`);
      const len = parseInt(hdr, 10);
      if (len > 1 << 20) throw new Error(`DNP: absurd reply length ${len}`);
      const body = len ? await this._readExact(len) : Buffer.alloc(0);
      return P.cleanString(body);
    };
    const p = this._chain.then(run, run);
    this._chain = p.catch(() => {});
    return p;
  }

  close() {
    return this.t.close();
  }
}

/**
 * Read everything useful about a DS-RX1 / RX1HS. Individual query failures are
 * collected in `warnings` instead of failing the whole read; only STATUS + FVER
 * are required.
 */
async function readPrinterInfo(session, opts = {}) {
  const lowMediaThreshold = opts.lowMediaThreshold ?? 50;
  const warnings = [];
  const q = async (a1, a2, fallback = null) => {
    try {
      return await session.query(a1, a2);
    } catch (e) {
      warnings.push(`${a1} ${a2}: ${e.message}`);
      return fallback;
    }
  };

  const meta = session.t.info || {};
  const fwStr = await session.query('INFO', 'FVER');
  const fw = P.parseFirmware(fwStr);
  const statusCode = P.intAt(await session.query('STATUS', ''));

  const isCitizen = /^CIT/i.test(meta.manufacturer || '');
  const isHS = fwStr.toUpperCase().includes('HS') || P.fwAtLeast(fw, 2, 0);
  const model = isCitizen ? (isHS ? 'CY-02' : 'CY') : isHS ? 'DS-RX1HS' : 'DS-RX1';

  const info = {
    model,
    manufacturer: meta.manufacturer || (isCitizen ? 'CITIZEN SYSTEMS' : 'Dai Nippon Printing'),
    hs: isHS,
    usb: { vid: meta.vid, pid: meta.pid, path: meta.path, transport: meta.transport },
    serial: null,
    firmware: { version: fwStr, major: fw.major, minor: fw.minor, flashMode: fw.flashMode },
    status: P.describeStatus(statusCode),
    media: null,
    job: null,
    counters: null,
    sensors: null,
    ribbonId: null,
    warnings,
    readAt: new Date().toISOString(),
  };

  if (fw.flashMode) {
    warnings.push('Printer is in firmware-update mode; skipping other queries');
    return info;
  }

  info.serial = await q('INFO', 'SERIAL_NUMBER');

  // ---- Media ----
  const mediaRaw = await q('INFO', 'MEDIA', '');
  let mediaCode = mediaRaw ? P.intAt(mediaRaw.slice(4, 7)) : 0;
  const markType = mediaCode & 1;
  if (markType) mediaCode -= 1; // odd codes = same size, alternate mark type

  // RX1 (non-HS) reports MQTY one short and includes a 50-print reserve;
  // RX1HS reports the reserve via MEDIA_OFFSET.
  let offset = 50;
  if (isHS) {
    const r = await q('INFO', 'MEDIA_OFFSET');
    offset = r != null ? P.intAt(r, 4) : 0;
  }

  const mqtyRaw = await q('INFO', 'MQTY');
  let remaining = null;
  if (mqtyRaw != null) {
    remaining = P.intAt(mqtyRaw, 4);
    if (remaining) remaining = Math.max(0, remaining + 1 - offset);
  }

  let capacity = null;
  if (P.fwAtLeast(fw, 1, 10)) {
    const r = await q('INFO', 'MQTY_DEFAULT');
    if (r != null) capacity = Math.max(0, P.intAt(r, 4) - offset);
  }
  if (!capacity) capacity = P.RX1_LEGACY_CAPACITY[mediaCode] || null;

  const lotRaw = await q('INFO', 'MLOT');
  const lot = lotRaw != null ? lotRaw.slice(2).trim() : null;
  const cls = await q('INFO', 'MEDIA_CLASS');
  const mid = await q('MNT_RD', 'MEDIA_ID_SET');
  const mcolor = await q('INFO', 'MCOLOR');

  info.media = {
    code: mediaCode || null,
    name: mediaCode ? P.MEDIA[mediaCode] || `Unknown (${mediaCode})` : 'No media',
    markType,
    remaining, // native prints left on the roll (e.g. 4x6 on PC media)
    capacity, // prints on a fresh roll of this media
    percent: remaining != null && capacity ? Math.min(100, Math.round((remaining / capacity) * 100)) : null,
    low: remaining != null && remaining <= lowMediaThreshold,
    lowThreshold: lowMediaThreshold,
    offset,
    lot,
    // RX1HS only prints on HS media; non-HS media reports no lot code.
    hsMediaOk: isHS ? !!lot : null,
    class: cls != null ? P.intAt(cls, 4) : null,
    id: mid != null ? P.intAt(mid, 4) : null,
    colorOffset:
      mcolor && mcolor.length >= 6
        ? { y: mcolor.charCodeAt(2), m: mcolor.charCodeAt(3), c: mcolor.charCodeAt(4), l: mcolor.charCodeAt(5) }
        : null,
  };

  // ---- Job / buffers ----
  const pqty = await q('INFO', 'PQTY');
  const free = await q('INFO', 'FREE_PBUFFER');
  info.job = {
    printsRemaining: pqty != null ? P.intAt(pqty, 4) : null,
    freeBuffers: free != null ? P.intAt(free, 3) : null,
  };

  // ---- Counters ----
  const c = async (name, off = 2) => {
    const r = await q('MNT_RD', name);
    return r != null ? P.intAt(r, off) : null;
  };
  info.counters = {
    life: await c('COUNTER_LIFE'),
    a: await c('COUNTER_A'),
    b: await c('COUNTER_B'),
    p: await c('COUNTER_P'),
    m: await c('COUNTER_M'),
    matte: await c('COUNTER_MATTE', 4),
  };

  // ---- Sensors / ribbon ----
  const sens = await q('INFO', 'SENSOR');
  info.sensors = sens != null ? P.parseSensors(sens) : null;
  info.ribbonId = await q('MNT_RD', 'RIBBON_ID_CODE');

  // Derived "can the booth sell a print right now?" flag.
  info.ready =
    info.status.canPrint && (remaining == null || remaining > 0) && info.media.hsMediaOk !== false;

  return info;
}

/** Cheap poll: just status + media remaining (2–4 round trips). */
async function readQuickStatus(session) {
  const fw = P.parseFirmware(await session.query('INFO', 'FVER'));
  const status = P.describeStatus(P.intAt(await session.query('STATUS', '')));
  const isHS = P.fwAtLeast(fw, 2, 0);
  let offset = 50;
  if (isHS) offset = P.intAt(await session.query('INFO', 'MEDIA_OFFSET'), 4);
  let remaining = P.intAt(await session.query('INFO', 'MQTY'), 4);
  if (remaining) remaining = Math.max(0, remaining + 1 - offset);
  return { status, remaining, readAt: new Date().toISOString() };
}

module.exports = { DnpSession, readPrinterInfo, readQuickStatus };
