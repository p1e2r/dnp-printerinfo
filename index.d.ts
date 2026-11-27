import { EventEmitter } from 'events';

export type PrinterState = 'idle' | 'printing' | 'cooling' | 'standby' | 'attention' | 'fault' | 'offline';

export interface PrinterStatus {
  code: number;
  text: string;
  state: PrinterState;
  /** A job can be accepted now (it may queue behind printing/cooling). */
  canPrint: boolean;
  error: boolean;
}

export interface UsbEndpointInfo {
  vid: number;
  pid: number;
  path: string;
  family?: string;
  transport: 'usbprint' | 'libusb' | 'mock';
}

export interface MediaInfo {
  code: number | null;
  name: string;
  markType: number;
  /** Native prints left on the roll (e.g. 4x6 prints on PC media). */
  remaining: number | null;
  /** Prints on a fresh roll of this media. */
  capacity: number | null;
  percent: number | null;
  low: boolean;
  lowThreshold: number;
  offset: number;
  lot: string | null;
  /** RX1HS only: false = non-HS media loaded, printing will fail. null on plain RX1. */
  hsMediaOk: boolean | null;
  class: number | null;
  id: number | null;
  colorOffset: { y: number; m: number; c: number; l: number } | null;
}

export interface PrinterInfo {
  model: 'DS-RX1' | 'DS-RX1HS' | 'CY' | 'CY-02' | string;
  manufacturer?: string;
  hs?: boolean;
  usb: Partial<UsbEndpointInfo>;
  serial: string | null;
  firmware?: { version: string; major: number; minor: number; flashMode: boolean };
  status: PrinterStatus;
  media?: MediaInfo | null;
  job?: { printsRemaining: number | null; freeBuffers: number | null } | null;
  counters?: { life: number | null; a: number | null; b: number | null; p: number | null; m: number | null; matte: number | null } | null;
  sensors?: Record<string, number | string> | null;
  ribbonId?: string | null;
  /** Booth can sell a print right now: status OK, media left, correct media. */
  ready: boolean;
  /** Set when the printer was found but couldn't be read. */
  error?: string;
  warnings?: string[];
  readAt: string;
}

export interface ReadOptions {
  serial?: string;
  path?: string;
  lowMediaThreshold?: number;
  timeoutMs?: number;
}

export function listPrinters(): UsbEndpointInfo[];
export function getPrinterInfo(opts?: ReadOptions): Promise<PrinterInfo>;
export function getAllPrinterInfo(opts?: ReadOptions): Promise<PrinterInfo[]>;

export class PrinterMonitor extends EventEmitter {
  constructor(opts?: { intervalMs?: number; lowMediaThreshold?: number; timeoutMs?: number });
  start(): this;
  stop(): void;
  poll(): Promise<PrinterInfo[]>;
  snapshot(): PrinterInfo[];
  on(event: 'update', l: (infos: PrinterInfo[]) => void): this;
  on(event: 'status', l: (info: PrinterInfo, prev: PrinterStatus) => void): this;
  on(event: 'lowMedia' | 'mediaOut' | 'attached' | 'detached', l: (info: PrinterInfo) => void): this;
  on(event: 'error', l: (err: Error) => void): this;
}
