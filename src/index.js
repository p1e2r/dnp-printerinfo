'use strict';
const { EventEmitter } = require('events');
const { DnpSession, readPrinterInfo, readQuickStatus } = require('./session');
const protocol = require('./protocol');
const { MockTransport } = require('./transports/mock');

function backend() {
  if (process.env.DNP_MOCK === '1') return null;
  return process.platform === 'win32' ? require('./transports/windows') : require('./transports/libusb');
}

/** List attached RX1 / RX1HS printers (no I/O to the printers themselves). */
function listPrinters() {
  const b = backend();
  if (!b) return [{ path: 'mock://rx1hs', vid: 0x1343, pid: 0x0005, family: 'DS-RX1', transport: 'mock' }];
  return b.enumerate().map(({ _dev, ...pub }) => ({ ...pub, _dev }));
}

async function openTransport(dev) {
  if (dev.transport === 'mock') return new MockTransport(dev.mockState);
  return backend().open(dev);
}

async function withSession(dev, fn, opts) {
  const t = await openTransport(dev);
  const s = new DnpSession(t, opts);
  try {
    return await fn(s);
  } finally {
    await s.close().catch(() => {});
  }
}

const strip = (d) => {
  const { _dev, ...rest } = d;
  return rest;
};

/**
 * Full info for one printer.
 * @param {{serial?: string, path?: string, lowMediaThreshold?: number, timeoutMs?: number}} [opts]
 */
async function getPrinterInfo(opts = {}) {
  const all = await getAllPrinterInfo(opts);
  if (!all.length) throw new Error('DNP: no DS-RX1 / RX1HS printer found');
  const match = all.find(
    (p) => (!opts.serial || p.serial === opts.serial) && (!opts.path || p.usb.path === opts.path)
  );
  if (!match) throw new Error(`DNP: printer ${opts.serial || opts.path} not found`);
  return match;
}

/** Full info for every attached printer (for the print-center). Failed printers are reported, not thrown. */
async function getAllPrinterInfo(opts = {}) {
  const out = [];
  for (const dev of listPrinters()) {
    try {
      out.push(await withSession(dev, (s) => readPrinterInfo(s, opts), opts));
    } catch (e) {
      out.push({
        model: dev.family,
        usb: strip(dev),
        serial: null,
        status: protocol.describeStatus(9999),
        ready: false,
        error: e.message,
        readAt: new Date().toISOString(),
      });
    }
  }
  return out;
}

/**
 * Polls printers and emits:
 *   'update'   (infoArray)            every poll
 *   'status'   (info, prevStatus)     when a printer's status code changes
 *   'lowMedia' (info)                 once when remaining drops to/below threshold
 *   'mediaOut' (info)                 once when remaining hits 0 / Paper End / Ribbon End
 *   'attached' (info) / 'detached' (lastInfo)
 *   'error'    (err)
 */
class PrinterMonitor extends EventEmitter {
  constructor({ intervalMs = 5000, lowMediaThreshold = 50, timeoutMs = 3000 } = {}) {
    super();
    this.opts = { intervalMs, lowMediaThreshold, timeoutMs };
    this.last = new Map(); // key -> info
    this._timer = null;
    this._busy = false;
  }

  start() {
    if (this._timer) return this;
    const tick = () => this.poll().catch((e) => this.emit('error', e));
    tick();
    this._timer = setInterval(tick, this.opts.intervalMs);
    return this;
  }

  stop() {
    clearInterval(this._timer);
    this._timer = null;
  }

  snapshot() {
    return [...this.last.values()];
  }

  async poll() {
    if (this._busy) return this.snapshot();
    this._busy = true;
    try {
      const infos = await getAllPrinterInfo(this.opts);
      const seen = new Set();
      for (const info of infos) {
        const key = info.serial || info.usb.path;
        seen.add(key);
        const prev = this.last.get(key);
        if (!prev) this.emit('attached', info);
        if (prev && prev.status.code !== info.status.code) this.emit('status', info, prev.status);
        const rem = info.media && info.media.remaining;
        const prevRem = prev && prev.media ? prev.media.remaining : null;
        const out = rem === 0 || [1100, 1200].includes(info.status.code);
        const prevOut = prev && (prevRem === 0 || [1100, 1200].includes(prev.status.code));
        if (out && !prevOut) this.emit('mediaOut', info);
        else if (info.media && info.media.low && !(prev && prev.media && prev.media.low)) this.emit('lowMedia', info);
        this.last.set(key, info);
      }
      for (const [key, info] of this.last) {
        if (!seen.has(key)) {
          this.last.delete(key);
          this.emit('detached', info);
        }
      }
      this.emit('update', infos);
      return infos;
    } finally {
      this._busy = false;
    }
  }
}

module.exports = {
  listPrinters: () => listPrinters().map(strip),
  getPrinterInfo,
  getAllPrinterInfo,
  PrinterMonitor,
  // lower level
  DnpSession,
  readPrinterInfo,
  readQuickStatus,
  MockTransport,
  protocol,
};
