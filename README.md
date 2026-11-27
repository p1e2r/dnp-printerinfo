# dnp-printerinfo

Read-only info/status driver for **DNP DS-RX1 and DS-RX1HS** (and the Citizen CY / CY-02 rebadges) for the photobooth and print-center.

It only *reads* — no print data, no settings changes. Printing still goes through the normal DNP Windows driver.

## What you get

| Field | Example |
|---|---|
| `model` | `DS-RX1HS` (firmware ≥ 2.00) / `DS-RX1` |
| `serial`, `firmware.version` | `RX1HS 2.10` |
| `status` | `{ code: 1100, text: 'Paper End', state: 'attention', canPrint: false }` |
| `media.name` | `6x4 (PC)`, `6x8 (A5)`, `5x7 (2L)` |
| `media.remaining` / `capacity` / `percent` | `413 / 700 / 59` (native-size prints, reserve already subtracted) |
| `media.low` | `true` at ≤ `lowMediaThreshold` (default 50) |
| `media.hsMediaOk` | `false` if non-HS media is loaded in an RX1HS (prints would fail) |
| `job` | prints still queued in the printer, free buffers |
| `counters` | lifetime, A, B, P, M, matte |
| `sensors` | head/media temperature, humidity, … |
| `ready` | one flag: OK to take a guest's payment |

Status states: `idle`, `printing`, `cooling`, `standby` (all can print) · `attention` (cover open, paper/ribbon end, jam — staff can fix) · `fault` (hardware error — power-cycle) · `offline`.

## Use

```js
const { getAllPrinterInfo, PrinterMonitor } = require('dnp-printerinfo');

const printers = await getAllPrinterInfo();          // every attached RX1/RX1HS

const mon = new PrinterMonitor({ intervalMs: 5000, lowMediaThreshold: 50 })
  .on('update', (infos) => {/* push to UI / admin panel */})
  .on('lowMedia', (p) => {/* warn staff */})
  .on('mediaOut', (p) => {/* stop selling */})
  .on('status', (p, prev) => {/* log changes */})
  .start();
```

Electron wiring (main + preload) is in `examples/`. Types in `index.d.ts`.

## CLI

```
npx dnp-info            # human readable
npx dnp-info --json     # for scripts / admin panel
npx dnp-info --watch    # live, every 5 s
npx dnp-info --mock     # simulated RX1HS, no printer needed
npx dnp-info --list     # just enumerate USB devices
```

Set `DNP_MOCK=1` to run the whole booth against the simulator.

## How it talks to the printer

- **Windows (booth):** opens the printer's `usbprint.sys` interface (`GUID_DEVINTERFACE_USBPRINT`, VID `0x1343` PID `0x0005`) with overlapped I/O through [koffi](https://koffi.dev) — prebuilt, no `electron-rebuild`, and **no Zadig/WinUSB swap**, so the official DNP driver keeps printing.
- **macOS / Linux (dev):** libusb via the `usb` package.
- Protocol: 32-byte `ESC P` frames (`STATUS`, `INFO FVER`, `INFO MQTY`, `MNT_RD COUNTER_LIFE`, …), replies are an 8-digit ASCII length + payload. Query table, status codes and media codes follow the public documentation of the DNP protocol in Gutenprint's `backend_dnpds40` (re-implemented here, no code copied).

## Notes

- Poll every 3–10 s. Queries are serialised per printer; avoid hammering it mid-print.
- If DNP's own *Status Monitor* / Hot Folder tool is also polling the same printer, replies can collide — close it, or let this be the only poller.
- `remaining` matches what DNP's tools show: the RX1 reports one less than real and keeps a 50-print reserve (RX1HS reports its reserve via `MEDIA_OFFSET`); both are corrected for you.

MIT © Andrew Suryanto
