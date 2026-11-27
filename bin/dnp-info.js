#!/usr/bin/env node
'use strict';
// dnp-info [--json] [--watch[=ms]] [--serial X] [--mock] [--low N]
const args = process.argv.slice(2);
const flag = (n) => args.find((a) => a === `--${n}` || a.startsWith(`--${n}=`));
const val = (n) => {
  const f = flag(n);
  if (!f) return undefined;
  if (f.includes('=')) return f.split('=')[1];
  const i = args.indexOf(f);
  return args[i + 1] && !args[i + 1].startsWith('--') ? args[i + 1] : undefined;
};
if (flag('mock')) process.env.DNP_MOCK = '1';
if (flag('help') || flag('h')) {
  console.log('Usage: dnp-info [--json] [--watch[=ms]] [--serial SERIAL] [--low N] [--mock] [--list]');
  process.exit(0);
}
const dnp = require('../src');

function show(p) {
  if (p.error) return console.log(`✗ ${p.model} @ ${p.usb.path}\n  ${p.error}\n`);
  const m = p.media || {};
  const bar = m.percent != null ? '█'.repeat(Math.round(m.percent / 5)).padEnd(20, '░') : '';
  console.log(`${p.ready ? '●' : '○'} ${p.model}  S/N ${p.serial}  FW ${p.firmware.version}`);
  console.log(`  Status   ${p.status.text} (${p.status.code}) [${p.status.state}]`);
  console.log(`  Media    ${m.name}  lot ${m.lot || '—'}${m.hsMediaOk === false ? '  ⚠ NOT HS MEDIA' : ''}`);
  console.log(`  Left     ${m.remaining ?? '?'} / ${m.capacity ?? '?'} prints  ${bar} ${m.percent ?? '?'}%${m.low ? '  ⚠ LOW' : ''}`);
  console.log(`  Job      ${p.job.printsRemaining} prints queued, ${p.job.freeBuffers} free buffers`);
  console.log(`  Counters life ${p.counters.life}  A ${p.counters.a}  B ${p.counters.b}  matte ${p.counters.matte}`);
  if (p.sensors) console.log(`  Sensors  head ${p.sensors.headTemperature ?? '?'}°  media ${p.sensors.mediaTemperature ?? '?'}°  humidity ${p.sensors.humidity ?? '?'}%`);
  if (p.warnings && p.warnings.length) console.log(`  Warnings ${p.warnings.join('; ')}`);
  console.log();
}

(async () => {
  if (flag('list')) return console.log(JSON.stringify(dnp.listPrinters(), null, 2));
  const opts = { lowMediaThreshold: val('low') ? +val('low') : 50 };
  const once = async () => {
    let infos = await dnp.getAllPrinterInfo(opts);
    if (val('serial')) infos = infos.filter((p) => p.serial === val('serial'));
    if (flag('json')) console.log(JSON.stringify(infos, null, 2));
    else if (!infos.length) console.log('No DS-RX1 / RX1HS printer found.');
    else infos.forEach(show);
  };
  if (flag('watch')) {
    const ms = +(String(flag('watch')).split('=')[1] || 5000);
    for (;;) {
      if (!flag('json')) console.clear();
      await once();
      await new Promise((r) => setTimeout(r, ms));
    }
  } else await once();
})().catch((e) => {
  console.error(e.message);
  process.exit(1);
});
