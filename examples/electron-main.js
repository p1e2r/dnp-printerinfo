// Drop into the photobooth / print-center Electron main process.
const { ipcMain, BrowserWindow } = require('electron');
const { PrinterMonitor, getAllPrinterInfo } = require('dnp-printerinfo');

const monitor = new PrinterMonitor({ intervalMs: 5000, lowMediaThreshold: 50 });

const broadcast = (ch, payload) =>
  BrowserWindow.getAllWindows().forEach((w) => w.webContents.send(ch, payload));

monitor
  .on('update', (infos) => broadcast('printer:update', infos))
  .on('status', (info, prev) => broadcast('printer:status', { info, prev }))
  .on('lowMedia', (info) => broadcast('printer:lowMedia', info))   // e.g. notify admin.poseyuu.com
  .on('mediaOut', (info) => broadcast('printer:mediaOut', info))   // e.g. disable "Tap to start"
  .on('error', (e) => console.error('[dnp]', e))
  .start();

ipcMain.handle('printer:info', () => monitor.snapshot());
ipcMain.handle('printer:refresh', () => getAllPrinterInfo());

// Before taking payment: only sell if at least one printer can print.
ipcMain.handle('printer:canSell', () => monitor.snapshot().some((p) => p.ready));

module.exports = monitor;
