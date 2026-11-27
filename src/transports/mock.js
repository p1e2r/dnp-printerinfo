'use strict';
/**
 * Simulated DS-RX1HS for UI work and tests without a printer attached.
 * Mutate `state` to try error states, e.g. mock.state.status = 1100 (Paper End).
 */
const pad = (s, n) => (s + ' '.repeat(n)).slice(0, n);

function defaultState(over = {}) {
  return {
    fver: 'RX1HS 2.10',
    serial: 'RX1HS-DEMO-0001',
    status: 0,
    media: 300, // 6x4 PC
    mqty: 412, // raw value as reported
    mqtyDefault: 700,
    mediaOffset: 0,
    mlot: '37YGP891',
    pqty: 0,
    freeBuffers: 2,
    counters: { COUNTER_LIFE: 18234, COUNTER_A: 1820, COUNTER_B: 288, COUNTER_P: 18234, COUNTER_M: 1022, COUNTER_MATTE: 4031 },
    sensor: 'HDT-025; MDT-027; PMK-000; RML-000; RMC-000; RMR-000; PSZ-001; HMD-048',
    ...over,
  };
}

class MockTransport {
  constructor(state) {
    this.state = defaultState(state);
    this.info = { path: 'mock://rx1hs', vid: 0x1343, pid: 0x0005, transport: 'mock', manufacturer: 'Dai Nippon Printing' };
    this._out = Buffer.alloc(0);
  }

  _reply(a1, a2) {
    const s = this.state;
    const n = (v, w) => String(v).padStart(w, '0');
    switch (`${a1} ${a2}`) {
      case 'INFO FVER': return s.fver;
      case 'STATUS ': return n(s.status, 5);
      case 'INFO SERIAL_NUMBER': return s.serial;
      case 'INFO MEDIA': return `0000${n(s.media, 3)}`;
      case 'INFO MEDIA_OFFSET': return `0000${n(s.mediaOffset, 4)}`;
      case 'INFO MQTY': return `MQTY${n(s.mqty, 4)}`;
      case 'INFO MQTY_DEFAULT': return `MQTY${n(s.mqtyDefault, 4)}`;
      case 'INFO MLOT': return `00${s.mlot}`;
      case 'INFO MEDIA_CLASS': return '00000001';
      case 'MNT_RD MEDIA_ID_SET': return '00000000';
      case 'INFO MCOLOR': return '00\x0a\x0a\x0a\x0a';
      case 'INFO PQTY': return `PQTY${n(s.pqty, 4)}`;
      case 'INFO FREE_PBUFFER': return `FBP${n(s.freeBuffers, 5)}`;
      case 'INFO SENSOR': return s.sensor;
      case 'MNT_RD RIBBON_ID_CODE': return '0000';
      default:
        if (a1 === 'MNT_RD' && a2 in s.counters) {
          return a2 === 'COUNTER_MATTE' ? `0000${n(s.counters[a2], 6)}` : `00${n(s.counters[a2], 8)}`;
        }
        return '';
    }
  }

  async write(buf) {
    const a1 = buf.toString('latin1', 2, 8).trim();
    const a2 = buf.toString('latin1', 8, 24).trim();
    const body = Buffer.from(this._reply(a1, a2) + '\r', 'latin1');
    this._out = Buffer.concat([Buffer.from(pad(String(body.length).padStart(8, '0'), 8)), body]);
  }

  async read(maxLen) {
    // Return in small chunks to exercise reassembly.
    const n = Math.min(maxLen, 5, this._out.length);
    const chunk = this._out.subarray(0, n);
    this._out = this._out.subarray(n);
    return Buffer.from(chunk);
  }

  async close() {}
}

module.exports = { MockTransport, defaultState };
