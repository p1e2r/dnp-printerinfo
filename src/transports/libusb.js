'use strict';
/**
 * macOS / Linux transport via the `usb` (libusb) package — handy for testing on a
 * dev machine. On Windows use the usbprint transport instead; libusb can't open
 * a device bound to the DNP driver.
 */
const { SUPPORTED_IDS } = require('../ids');

function lib() {
  try {
    return require('usb');
  } catch {
    throw new Error("DNP: the optional 'usb' package isn't installed (npm i usb)");
  }
}

function enumerate() {
  const usb = lib();
  return usb
    .getDeviceList()
    .filter((d) =>
      SUPPORTED_IDS.some((s) => s.vid === d.deviceDescriptor.idVendor && s.pid === d.deviceDescriptor.idProduct)
    )
    .map((d) => ({
      path: `usb:${d.busNumber}-${(d.portNumbers || []).join('.')}`,
      vid: d.deviceDescriptor.idVendor,
      pid: d.deviceDescriptor.idProduct,
      family: 'DS-RX1',
      transport: 'libusb',
      _dev: d,
    }));
}

const getString = (dev, idx) =>
  new Promise((res) => (idx ? dev.getStringDescriptor(idx, (e, s) => res(e ? undefined : s)) : res(undefined)));

class LibUsbTransport {
  constructor(entry) {
    this.dev = entry._dev;
    this.info = { path: entry.path, vid: entry.vid, pid: entry.pid, transport: 'libusb' };
    this.dev.open();
    // USB printer class interface (class 7)
    this.iface =
      this.dev.interfaces.find((i) => i.descriptor.bInterfaceClass === 7) || this.dev.interfaces[0];
    try {
      if (process.platform === 'linux' && this.iface.isKernelDriverActive()) {
        this.iface.detachKernelDriver();
        this.reattach = true;
      }
    } catch {}
    this.iface.claim();
    this.out = this.iface.endpoints.find((e) => e.direction === 'out' && e.transferType === 2);
    this.in = this.iface.endpoints.find((e) => e.direction === 'in' && e.transferType === 2);
    if (!this.out || !this.in) throw new Error('DNP: bulk endpoints not found');
  }

  async init() {
    const d = this.dev.deviceDescriptor;
    this.info.manufacturer = await getString(this.dev, d.iManufacturer);
    this.info.product = await getString(this.dev, d.iProduct);
    this.info.usbSerial = await getString(this.dev, d.iSerialNumber);
    return this;
  }

  write(buf) {
    this.out.timeout = 3000;
    return new Promise((res, rej) => this.out.transfer(buf, (e) => (e ? rej(e) : res())));
  }

  read(maxLen, timeoutMs) {
    this.in.timeout = Math.max(1, timeoutMs);
    const len = Math.ceil(maxLen / 512) * 512;
    return new Promise((res, rej) =>
      this.in.transfer(len, (e, data) => {
        if (e && /TIMED_OUT/.test(String(e.message || e))) return res(Buffer.alloc(0));
        return e ? rej(e) : res(data || Buffer.alloc(0));
      })
    );
  }

  async close() {
    await new Promise((res) => this.iface.release(true, () => res()));
    try {
      if (this.reattach) this.iface.attachKernelDriver();
    } catch {}
    this.dev.close();
  }
}

module.exports = {
  enumerate,
  open: (entry) => new LibUsbTransport(entry).init(),
};
