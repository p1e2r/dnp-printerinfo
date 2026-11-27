'use strict';
/**
 * DNP DS-RX1 / DS-RX1HS status protocol.
 *
 * Every request is a fixed 32-byte ASCII frame:
 *   ESC 'P' | arg1 (6, space padded) | arg2 (16, space padded) | arg3 (8, len or spaces)
 * Every reply is an 8-byte ASCII decimal length header followed by that many bytes.
 * Payloads are ASCII, usually terminated by <CR> and/or padded with spaces.
 *
 * Only read-only INFO / STATUS / MNT_RD queries are used here — nothing in this
 * module changes printer settings or sends print data.
 */

const FRAME_LEN = 32;

function buildCmd(arg1, arg2 = '') {
  const buf = Buffer.alloc(FRAME_LEN, 0x20);
  buf[0] = 0x1b;
  buf[1] = 0x50;
  buf.write(arg1.slice(0, 6), 2, 'ascii');
  buf.write(arg2.slice(0, 16), 8, 'ascii');
  return buf;
}

/** Trim at first CR, strip NULs and trailing spaces. */
function cleanString(buf) {
  let s = Buffer.isBuffer(buf) ? buf.toString('latin1') : String(buf);
  const cr = s.indexOf('\r');
  if (cr >= 0) s = s.slice(0, cr);
  return s.replace(/\0/g, '').replace(/\s+$/, '');
}

/** atoi() semantics: parse leading integer from an offset, 0 if none. */
function intAt(s, offset = 0) {
  const m = /^\s*([+-]?\d+)/.exec(s.slice(offset));
  return m ? parseInt(m[1], 10) : 0;
}

const STATUS = {
  0: 'Idle',
  1: 'Printing',
  500: 'Cooling Print Head',
  510: 'Cooling Paper Motor',
  900: 'Standby Mode',
  1000: 'Cover Open',
  1010: 'No Scrap Box',
  1100: 'Paper End',
  1200: 'Ribbon End',
  1300: 'Paper Jam',
  1400: 'Ribbon Error',
  1500: 'Paper Definition Error',
  1600: 'Data Error',
  2000: 'Head Voltage Error',
  2010: 'USB Power Supply Error',
  2100: 'Head Position Error',
  2200: 'Power Supply Fan Error',
  2300: 'Cutter Error',
  2400: 'Pinch Roller Error',
  2500: 'Abnormal Head Temperature',
  2600: 'Abnormal Media Temperature',
  2610: 'Abnormal Paper Motor Temperature',
  2700: 'Ribbon Tension Error',
  2800: 'RF-ID Module Error',
  2900: 'RS422 Communication Error',
  3000: 'System Error',
  9999: 'Communication Failure',
};

/**
 * Classify a status code for UI/logic.
 * state: idle | printing | cooling | standby | attention | fault | offline
 */
function describeStatus(code) {
  const text = STATUS[code] || `Unknown Error (${code})`;
  let state;
  if (code === 0) state = 'idle';
  else if (code === 1) state = 'printing';
  else if (code === 500 || code === 510) state = 'cooling';
  else if (code === 900) state = 'standby';
  else if (code === 9999) state = 'offline';
  else if (code >= 1000 && code < 2000) state = 'attention'; // operator can fix (paper, ribbon, cover, jam)
  else state = 'fault'; // hardware error — power-cycle / service
  return {
    code,
    text,
    state,
    // Can a new job be accepted right now (it may queue behind cooling/printing)?
    canPrint: ['idle', 'printing', 'cooling', 'standby'].includes(state),
    error: state === 'attention' || state === 'fault' || state === 'offline',
  };
}

const MEDIA = {
  200: '5x3.5 (L)',
  210: '5x7 (2L)',
  300: '6x4 (PC)',
  310: '6x8 (A5)',
  400: '6x9 (A5W)',
  500: '8x10',
  510: '8x12',
  600: 'A4',
};

// Capacity of a fresh roll for RX1 firmware that can't report MQTY_DEFAULT (< 1.10).
const RX1_LEGACY_CAPACITY = { 210: 350, 300: 700, 310: 350 };

const SENSOR_NAMES = {
  HDT: 'headTemperature',
  MDT: 'mediaTemperature',
  PMK: 'paperMark',
  RML: 'ribbonMarkLeft',
  RMC: 'ribbonMarkRight',
  RMR: 'ribbonMarkCenter',
  PSZ: 'paperSize',
  PNT: 'paperNotch',
  PJM: 'paperJam',
  PED: 'paperEnd',
  PET: 'paperEmpty',
  HDV: 'headVoltage',
  HMD: 'humidity',
  RP1: 'rollPaperEnd1',
  RP2: 'rollPaperEnd2',
  CSR: 'colorSensorRed',
  CSG: 'colorSensorGreen',
  CSB: 'colorSensorBlue',
  DC5: 'usbSupplyVoltage',
};

function parseSensors(s) {
  // Format is "KEY-VAL; KEY-VAL; ..." — also accept ":" / spaces as separators.
  const out = {};
  const re = /([A-Z][A-Z0-9]{2})[\s:-]+([^;\s]+)/g;
  let m;
  while ((m = re.exec(s))) {
    const key = SENSOR_NAMES[m[1]] || m[1];
    out[key] = /^-?\d+$/.test(m[2]) ? parseInt(m[2], 10) : m[2];
  }
  return out;
}

/** "RX1 2.06" / "RX1HS 2.10" → {major, minor}; flash/update mode contains "RW". */
function parseFirmware(fver) {
  if (/RW/.test(fver)) return { major: 0, minor: 0, flashMode: true };
  const m = /(\d+)\.(\d+)/.exec(fver);
  return m
    ? { major: +m[1], minor: +m[2], flashMode: false }
    : { major: 0, minor: 0, flashMode: false };
}

const fwAtLeast = (fw, maj, min) => fw.major > maj || (fw.major === maj && fw.minor >= min);

module.exports = {
  FRAME_LEN,
  buildCmd,
  cleanString,
  intAt,
  STATUS,
  describeStatus,
  MEDIA,
  RX1_LEGACY_CAPACITY,
  parseSensors,
  parseFirmware,
  fwAtLeast,
};
