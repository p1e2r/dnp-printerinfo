'use strict';
/**
 * Windows transport: talks to the printer through usbprint.sys (the stock
 * "USB Printing Support" device that the official DNP driver sits on top of).
 * No Zadig / WinUSB swap is needed, so normal Windows printing keeps working.
 *
 * Uses koffi (prebuilt FFI, works in Electron main + worker threads, no rebuild).
 */
const { SUPPORTED_IDS } = require('../ids');

let K; // lazily-built bindings

function bindings() {
  if (K) return K;
  const koffi = require('koffi');
  const k32 = koffi.load('kernel32.dll');
  const sapi = koffi.load('setupapi.dll');

  const GUID = koffi.struct('DNP_GUID', {
    Data1: 'uint32',
    Data2: 'uint16',
    Data3: 'uint16',
    Data4: koffi.array('uint8', 8),
  });
  const SP_DEVICE_INTERFACE_DATA = koffi.struct('DNP_SP_DEVICE_INTERFACE_DATA', {
    cbSize: 'uint32',
    InterfaceClassGuid: GUID,
    Flags: 'uint32',
    Reserved: 'uintptr',
  });
  const OVERLAPPED = koffi.struct('DNP_OVERLAPPED', {
    Internal: 'uintptr',
    InternalHigh: 'uintptr',
    Offset: 'uint32',
    OffsetHigh: 'uint32',
    hEvent: 'void *',
  });

  K = {
    koffi,
    GUID,
    SP_DEVICE_INTERFACE_DATA,
    OVERLAPPED,
    SetupDiGetClassDevsW: sapi.func(
      'void * __stdcall SetupDiGetClassDevsW(const DNP_GUID *guid, const char16_t *enumerator, void *hwnd, uint32 flags)'
    ),
    SetupDiEnumDeviceInterfaces: sapi.func(
      'bool __stdcall SetupDiEnumDeviceInterfaces(void *set, void *devinfo, const DNP_GUID *guid, uint32 index, _Inout_ DNP_SP_DEVICE_INTERFACE_DATA *data)'
    ),
    SetupDiGetDeviceInterfaceDetailW: sapi.func(
      'bool __stdcall SetupDiGetDeviceInterfaceDetailW(void *set, DNP_SP_DEVICE_INTERFACE_DATA *data, void *detail, uint32 size, _Out_ uint32 *required, void *devinfo)'
    ),
    SetupDiDestroyDeviceInfoList: sapi.func('bool __stdcall SetupDiDestroyDeviceInfoList(void *set)'),
    CreateFileW: k32.func(
      'void * __stdcall CreateFileW(const char16_t *name, uint32 access, uint32 share, void *sa, uint32 disp, uint32 flags, void *tmpl)'
    ),
    CreateEventW: k32.func('void * __stdcall CreateEventW(void *sa, bool manual, bool initial, void *name)'),
    ResetEvent: k32.func('bool __stdcall ResetEvent(void *h)'),
    ReadFile: k32.func('bool __stdcall ReadFile(void *h, void *buf, uint32 n, void *nread, void *ov)'),
    WriteFile: k32.func('bool __stdcall WriteFile(void *h, void *buf, uint32 n, void *nwritten, void *ov)'),
    GetOverlappedResult: k32.func(
      'bool __stdcall GetOverlappedResult(void *h, void *ov, _Out_ uint32 *n, bool wait)'
    ),
    WaitForSingleObject: k32.func('uint32 __stdcall WaitForSingleObject(void *h, uint32 ms)'),
    CancelIoEx: k32.func('bool __stdcall CancelIoEx(void *h, void *ov)'),
    CloseHandle: k32.func('bool __stdcall CloseHandle(void *h)'),
    GetLastError: k32.func('uint32 __stdcall GetLastError()'),
  };
  return K;
}

// GUID_DEVINTERFACE_USBPRINT {28D78FAD-5A12-11D1-AE5B-0000F803A8C2}
const USBPRINT_GUID = {
  Data1: 0x28d78fad,
  Data2: 0x5a12,
  Data3: 0x11d1,
  Data4: [0xae, 0x5b, 0x00, 0x00, 0xf8, 0x03, 0xa8, 0xc2],
};

const DIGCF_PRESENT = 0x2;
const DIGCF_DEVICEINTERFACE = 0x10;
const GENERIC_READ = 0x80000000;
const GENERIC_WRITE = 0x40000000;
const FILE_SHARE_RW = 0x3;
const OPEN_EXISTING = 3;
const FILE_FLAG_OVERLAPPED = 0x40000000;
const ERROR_IO_PENDING = 997;
const WAIT_OBJECT_0 = 0;

const isInvalid = (k, h) => {
  if (!h) return true;
  const a = k.koffi.address(h);
  return a === 0n || a === 0xffffffffffffffffn || a === 0xffffffffn;
};

/** Enumerate usbprint device interfaces that look like DNP RX1/RX1HS. */
function enumerate({ includeAllDnp = false } = {}) {
  const k = bindings();
  const set = k.SetupDiGetClassDevsW(USBPRINT_GUID, null, null, DIGCF_PRESENT | DIGCF_DEVICEINTERFACE);
  if (isInvalid(k, set)) return [];
  const out = [];
  const ptrSize = k.koffi.sizeof('void *');
  try {
    for (let i = 0; ; i++) {
      const data = { cbSize: k.koffi.sizeof(k.SP_DEVICE_INTERFACE_DATA), InterfaceClassGuid: USBPRINT_GUID, Flags: 0, Reserved: 0 };
      if (!k.SetupDiEnumDeviceInterfaces(set, null, USBPRINT_GUID, i, data)) break;
      const req = [0];
      k.SetupDiGetDeviceInterfaceDetailW(set, data, null, 0, req, null);
      if (!req[0]) continue;
      const detail = Buffer.alloc(req[0] + 2);
      detail.writeUInt32LE(ptrSize === 8 ? 8 : 6, 0); // sizeof(SP_DEVICE_INTERFACE_DETAIL_DATA_W)
      if (!k.SetupDiGetDeviceInterfaceDetailW(set, data, detail, req[0], req, null)) continue;
      let path = detail.toString('utf16le', 4);
      const nul = path.indexOf('\0');
      if (nul >= 0) path = path.slice(0, nul);

      const m = /vid_([0-9a-f]{4})&pid_([0-9a-f]{4})/i.exec(path);
      if (!m) continue;
      const vid = parseInt(m[1], 16);
      const pid = parseInt(m[2], 16);
      const known = SUPPORTED_IDS.find((d) => d.vid === vid && d.pid === pid);
      if (!known && !(includeAllDnp && (vid === 0x1343 || vid === 0x1452))) continue;
      out.push({ path, vid, pid, family: known ? known.family : 'unknown', transport: 'usbprint' });
    }
  } finally {
    k.SetupDiDestroyDeviceInfoList(set);
  }
  return out;
}

class WindowsUsbPrintTransport {
  constructor(dev) {
    const k = bindings();
    this.k = k;
    this.info = { ...dev };
    this.h = k.CreateFileW(
      dev.path,
      GENERIC_READ | GENERIC_WRITE,
      FILE_SHARE_RW,
      null,
      OPEN_EXISTING,
      FILE_FLAG_OVERLAPPED,
      null
    );
    if (isInvalid(k, this.h)) {
      throw new Error(`DNP: CreateFile failed (Win32 error ${k.GetLastError()}) for ${dev.path}`);
    }
    this.ev = k.CreateEventW(null, true, false, null);
    this.ov = k.koffi.alloc(k.OVERLAPPED, 1);
    this.buf = k.koffi.alloc('uint8', 4096);
  }

  async _io(kind, n, timeoutMs) {
    const k = this.k;
    k.ResetEvent(this.ev);
    k.koffi.encode(this.ov, k.OVERLAPPED, { Internal: 0, InternalHigh: 0, Offset: 0, OffsetHigh: 0, hEvent: this.ev });
    const fn = kind === 'read' ? k.ReadFile : k.WriteFile;
    const ok = fn(this.h, this.buf, n, null, this.ov);
    if (!ok) {
      const err = k.GetLastError();
      // err 0 = last-error got clobbered; fall through and let the wait decide
      if (err !== ERROR_IO_PENDING && err !== 0) throw new Error(`DNP: ${kind} failed (Win32 error ${err})`);
      // Wait off the JS thread so Electron's main loop never blocks.
      const w = await new Promise((res, rej) =>
        k.WaitForSingleObject.async(this.ev, Math.max(1, timeoutMs), (e, r) => (e ? rej(e) : res(r)))
      );
      if (w !== WAIT_OBJECT_0) {
        k.CancelIoEx(this.h, this.ov);
        const tmp = [0];
        k.GetOverlappedResult(this.h, this.ov, tmp, true); // reap the cancelled I/O before reusing buffers
        if (kind === 'read') return 0;
        throw new Error('DNP: write timed out');
      }
    }
    const got = [0];
    if (!k.GetOverlappedResult(this.h, this.ov, got, false)) {
      throw new Error(`DNP: ${kind} result failed (Win32 error ${k.GetLastError()})`);
    }
    return got[0];
  }

  async write(data) {
    const k = this.k;
    k.koffi.encode(this.buf, k.koffi.array('uint8', data.length), Array.from(data));
    const n = await this._io('write', data.length, 3000);
    if (n !== data.length) throw new Error(`DNP: short write ${n}/${data.length}`);
  }

  async read(maxLen, timeoutMs) {
    const n = await this._io('read', Math.min(maxLen, 4096), timeoutMs);
    if (!n) return Buffer.alloc(0);
    return Buffer.from(this.k.koffi.decode(this.buf, 'uint8', n));
  }

  async close() {
    const k = this.k;
    if (this.h) k.CloseHandle(this.h);
    if (this.ev) k.CloseHandle(this.ev);
    if (this.ov) k.koffi.free(this.ov);
    if (this.buf) k.koffi.free(this.buf);
    this.h = this.ev = this.ov = this.buf = null;
  }
}

module.exports = { enumerate, open: (dev) => new WindowsUsbPrintTransport(dev) };
