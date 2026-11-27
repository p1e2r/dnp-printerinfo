'use strict';
const test = require('node:test');
const assert = require('node:assert');
const P = require('../src/protocol');
const { DnpSession, readPrinterInfo, readQuickStatus, MockTransport } = require('../src');

test('command frame is 32 bytes, ESC P + padded args', () => {
  const b = P.buildCmd('INFO', 'SERIAL_NUMBER');
  assert.equal(b.length, 32);
  assert.equal(b[0], 0x1b);
  assert.equal(b.toString('latin1', 1), 'PINFO  SERIAL_NUMBER           ');
});

test('status classification', () => {
  assert.equal(P.describeStatus(0).state, 'idle');
  assert.equal(P.describeStatus(500).canPrint, true);
  assert.equal(P.describeStatus(1100).state, 'attention');
  assert.equal(P.describeStatus(2300).state, 'fault');
  assert.equal(P.describeStatus(9999).state, 'offline');
});

test('full read from simulated RX1HS', async () => {
  const s = new DnpSession(new MockTransport());
  const info = await readPrinterInfo(s);
  assert.equal(info.model, 'DS-RX1HS');
  assert.equal(info.serial, 'RX1HS-DEMO-0001');
  assert.deepEqual([info.firmware.major, info.firmware.minor], [2, 10]);
  assert.equal(info.media.name, '6x4 (PC)');
  assert.equal(info.media.remaining, 413); // RX1 reports one short
  assert.equal(info.media.capacity, 700);
  assert.equal(info.media.percent, 59);
  assert.equal(info.media.hsMediaOk, true);
  assert.equal(info.counters.life, 18234);
  assert.equal(info.counters.matte, 4031);
  assert.equal(info.sensors.headTemperature, 25);
  assert.equal(info.sensors.humidity, 48);
  assert.equal(info.ready, true);
  assert.deepEqual(info.warnings, []);
});

test('legacy RX1: 50-print reserve + capacity table', async () => {
  const s = new DnpSession(new MockTransport({ fver: 'RX1 1.05', mqty: 649, mlot: '' }));
  const info = await readPrinterInfo(s);
  assert.equal(info.model, 'DS-RX1');
  assert.equal(info.media.remaining, 600);
  assert.equal(info.media.capacity, 700);
  assert.equal(info.media.hsMediaOk, null);
});

test('non-HS media in an RX1HS → not ready', async () => {
  const info = await readPrinterInfo(new DnpSession(new MockTransport({ mlot: '' })));
  assert.equal(info.media.hsMediaOk, false);
  assert.equal(info.ready, false);
});

test('paper end + low media', async () => {
  const info = await readPrinterInfo(new DnpSession(new MockTransport({ status: 1100, mqty: 20 })));
  assert.equal(info.status.text, 'Paper End');
  assert.equal(info.media.low, true);
  assert.equal(info.ready, false);
});

test('quick status', async () => {
  const q = await readQuickStatus(new DnpSession(new MockTransport({ status: 1 })));
  assert.equal(q.status.state, 'printing');
  assert.equal(q.remaining, 413);
});

test('monitor emits lowMedia once', async () => {
  process.env.DNP_MOCK = '1';
  const { PrinterMonitor } = require('../src');
  const m = new PrinterMonitor({ lowMediaThreshold: 500 });
  let low = 0, attached = 0;
  m.on('lowMedia', () => low++).on('attached', () => attached++);
  await m.poll();
  await m.poll();
  assert.equal(attached, 1);
  assert.equal(low, 1);
});
