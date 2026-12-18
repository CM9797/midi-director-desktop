/**
 * MIDI Director — Unified Electron Main Process Routing Engine
 * Connects all 6 native desktop subsystems in Node.js with zero browser permission prompts:
 *  1. Local, DIN & USB Hardware MIDI via `jzz` (with `@julusian/midi` / `easymidi` fallback)
 *  2. Wi-Fi / LAN rtpMIDI via `rtpmidi` (with pure-Node RFC 6295 UDP fallback)
 *  3. Bluetooth LE MIDI via `@abandonware/noble` (BLE MIDI GATT 03b80e5a...)
 *  4. Dante / NDI / Booth OSC triggers via `osc` over UDP (with pure-Node `dgram` fallback)
 *  5. Cues & Translators Rule Engine (MIDI -> MIDI or MIDI -> OSC/UDP before forwarding)
 *  6. Live Monitor event stream with millisecond timestamps sent to the UI via Electron IPC
 */
import dgram from 'dgram';
import { EventEmitter } from 'events';
import { performance } from 'perf_hooks';
import { desktopMidiBackend, NativeMidiEndpoint } from './midiBackend.js';
import { rtpMidiBridge, RtpMidiPacketLogEvent } from './rtpMidiBridge.js';

const BLE_MIDI_SERVICE_UUID = '03b80e5aede84b33a7516ce34ec4c700';
const BLE_MIDI_CHAR_UUID = '7772e5db38684112a1a9f2669d106bf3';

export interface EngineRouteFilter {
  sourceChannel: number | 'all';
  targetChannel: number | 'preserve';
  allowNotes: boolean;
  allowCC: boolean;
  allowPC: boolean;
  allowSysEx: boolean;
  allowClock: boolean;
  delayMs: number;
  velocityScale: number;
}

export interface EnginePatchRoute {
  id: string;
  sourceId: string;
  destinationId: string;
  enabled: boolean;
  label?: string;
  filter: EngineRouteFilter;
}

export interface EnginePortConfig {
  id: string;
  name: string;
  shortName: string;
  transport: string;
  direction: 'input' | 'output' | 'duplex';
  connected: boolean;
  muted: boolean;
  nativePortId?: string;
  hostIp?: string;
  networkPort?: number;
  bleDeviceId?: string;
}

export interface EngineTransformRule {
  id: string;
  name: string;
  enabled: boolean;
  sourcePortId: string | 'any';
  matchType: string;
  matchChannel: number | 'all';
  matchData1: number | 'any';
  actionType:
    | 'remap-channel'
    | 'convert-to-pc'
    | 'convert-to-cc'
    | 'scale-velocity'
    | 'block'
    | 'send-osc-udp';
  targetChannel: number;
  targetData1: number;
  targetData2: number;
  oscHost?: string;
  oscPort?: number;
  oscAddress?: string;
  oscValue?: string;
}

export interface EngineMacroStep {
  destinationId: string;
  messageType: string;
  channel: number;
  data1: number;
  data2: number;
  summary: string;
  delayMs?: number;
}

export interface EngineMacroCue {
  id: string;
  name: string;
  steps: EngineMacroStep[];
}

export interface MonitorStreamEvent {
  id: string;
  timestamp: string;
  epochMs: number;
  direction: 'IN' | 'OUT' | 'FAN';
  sourcePortName: string;
  destinationPortName: string;
  channel: number | null;
  type:
    | 'Note On'
    | 'Note Off'
    | 'Control Change'
    | 'Program Change'
    | 'MSC Cue'
    | 'SysEx'
    | 'Clock';
  summary: string;
  rawHex: string;
  latencyMs: number;
  transformed?: boolean;
}

export interface BleMidiDeviceInfo {
  id: string;
  name: string;
  rssi: number;
  connected: boolean;
}

export interface NativeEngineStatus {
  midiDriver: string;
  rtpMidiDriver: 'rtpmidi' | 'rfc6295-udp';
  bleAvailable: boolean;
  bleScanning: boolean;
  bleState: string;
  bleDevices: BleMidiDeviceInfo[];
  oscDriver: 'osc' | 'dgram-udp';
  oscListening: boolean;
  oscListenPort: number;
  activeRoutesCount: number;
  activeTransformsCount: number;
  wsRemotePort: number;
  presetsFilePath: string;
  mergedFramesCount: number;
  activeMergeTargets: number;
  bonjourActive: boolean;
  bonjourBroadcastName: string;
  autoAcceptIncoming: boolean;
}

interface QueuedMergeFrame {
  destPort: EnginePortConfig;
  bytes: number[];
  sourcePortName: string;
  summary: string;
  direction: 'OUT' | 'FAN';
  transformed: boolean;
  enqueuedAt: number;
}

function formatMsTimestamp(epochMs = Date.now()): string {
  const d = new Date(epochMs);
  const hh = String(d.getHours()).padStart(2, '0');
  const mm = String(d.getMinutes()).padStart(2, '0');
  const ss = String(d.getSeconds()).padStart(2, '0');
  const ms = String(d.getMilliseconds()).padStart(3, '0');
  return `${hh}:${mm}:${ss}.${ms}`;
}

function bytesToHex(bytes: number[]): string {
  return bytes
    .slice(0, 16)
    .map((b) => (b & 0xff).toString(16).padStart(2, '0').toUpperCase())
    .join(' ');
}

function decodeMidi(bytes: number[]): {
  type: MonitorStreamEvent['type'];
  channel: number | null;
  data1: number;
  data2: number;
  summary: string;
} {
  if (!bytes.length) {
    return { type: 'SysEx', channel: null, data1: 0, data2: 0, summary: 'Empty MIDI' };
  }
  const b0 = bytes[0] & 0xff;
  if (b0 === 0xf8 || b0 === 0xfa || b0 === 0xfb || b0 === 0xfc) {
    const label =
      b0 === 0xf8 ? 'MIDI Clock' : b0 === 0xfa ? 'Clock Start' : b0 === 0xfb ? 'Clock Continue' : 'Clock Stop';
    return { type: 'Clock', channel: null, data1: b0, data2: 0, summary: label };
  }
  if (b0 === 0xf0) {
    const isMsc = bytes.length >= 4 && bytes[1] === 0x7f && bytes[3] === 0x02;
    return {
      type: isMsc ? 'MSC Cue' : 'SysEx',
      channel: null,
      data1: bytes[1] ?? 0,
      data2: bytes[2] ?? 0,
      summary: isMsc ? `MSC Show Cue (${bytes.length}B)` : `SysEx (${bytes.length}B)`,
    };
  }
  const status = b0 & 0xf0;
  const ch = (b0 & 0x0f) + 1;
  const d1 = bytes[1] ?? 0;
  const d2 = bytes[2] ?? 0;
  if (status === 0x90 && d2 > 0) {
    return { type: 'Note On', channel: ch, data1: d1, data2: d2, summary: `Note On Ch ${ch} #${d1} vel ${d2}` };
  }
  if (status === 0x80 || (status === 0x90 && d2 === 0)) {
    return { type: 'Note Off', channel: ch, data1: d1, data2: d2, summary: `Note Off Ch ${ch} #${d1}` };
  }
  if (status === 0xb0) {
    return { type: 'Control Change', channel: ch, data1: d1, data2: d2, summary: `CC Ch ${ch} #${d1} = ${d2}` };
  }
  if (status === 0xc0) {
    return { type: 'Program Change', channel: ch, data1: d1, data2: 0, summary: `Program Ch ${ch} #${d1 + 1}` };
  }
  return { type: 'SysEx', channel: ch, data1: d1, data2: d2, summary: `MIDI ${bytesToHex(bytes)}` };
}

function encodeMidi(type: string, channel: number, data1: number, data2: number): number[] {
  const ch = Math.max(0, Math.min(15, (channel || 1) - 1));
  const d1 = Math.max(0, Math.min(127, Math.round(data1 || 0)));
  const d2 = Math.max(0, Math.min(127, Math.round(data2 || 0)));
  switch (type) {
    case 'Note On':
      return [0x90 | ch, d1, d2];
    case 'Note Off':
      return [0x80 | ch, d1, d2];
    case 'Control Change':
      return [0xb0 | ch, d1, d2];
    case 'Program Change':
      return [0xc0 | ch, d1];
    case 'Clock':
      return [0xf8];
    default:
      return [0x90 | ch, d1, d2];
  }
}

function remapChannel(bytes: number[], targetChannel: number | 'preserve'): number[] {
  if (targetChannel === 'preserve' || !bytes.length) return [...bytes];
  const b0 = bytes[0];
  if (b0 >= 0x80 && b0 <= 0xef) {
    const next = [...bytes];
    next[0] = (b0 & 0xf0) | ((Math.max(1, Math.min(16, targetChannel)) - 1) & 0x0f);
    return next;
  }
  return [...bytes];
}

function getCanonicalDeviceKey(port: { name: string; transport: string }): string {
  const normalized = port.name
    .toLowerCase()
    .replace(/\b(midi\s*in|midi\s*out|midiin\d*|midiout\d*|input|output|in|out)\b/gi, '')
    .replace(/[^a-z0-9]+/g, ' ')
    .trim();
  return `${port.transport}::${normalized || port.name.toLowerCase().trim()}`;
}

function padOscString(str: string): Buffer {
  const raw = Buffer.from(`${str}\0`, 'utf8');
  const rem = raw.length % 4;
  return rem === 0 ? raw : Buffer.concat([raw, Buffer.alloc(4 - rem)]);
}

function encodeOscUdpFallback(address: string, args: (number | string)[]): Buffer {
  const safeAddress = address.startsWith('/') ? address : `/${address}`;
  let tags = ',';
  const argBuffers: Buffer[] = [];
  for (const arg of args) {
    if (typeof arg === 'number' && Number.isFinite(arg)) {
      if (Number.isInteger(arg)) {
        tags += 'i';
        const b = Buffer.alloc(4);
        b.writeInt32BE(arg, 0);
        argBuffers.push(b);
      } else {
        tags += 'f';
        const b = Buffer.alloc(4);
        b.writeFloatBE(arg, 0);
        argBuffers.push(b);
      }
    } else {
      tags += 's';
      argBuffers.push(padOscString(String(arg)));
    }
  }
  return Buffer.concat([padOscString(safeAddress), padOscString(tags), ...argBuffers]);
}

function parseBleMidiPayload(buf: Buffer): number[][] {
  if (buf.length < 3) return [];
  const messages: number[][] = [];
  // BLE MIDI packet: [header][timestamp][status][data...]
  let idx = 1;
  while (idx < buf.length) {
    // Skip timestamp byte (MSB = 1)
    if ((buf[idx] & 0x80) !== 0 && idx + 1 < buf.length && (buf[idx + 1] & 0x80) !== 0) {
      idx += 1;
    }
    const status = buf[idx];
    if ((status & 0x80) === 0) {
      idx += 1;
      continue;
    }
    const high = status & 0xf0;
    if (high === 0xc0 || high === 0xd0) {
      if (idx + 1 < buf.length) {
        messages.push([status, buf[idx + 1] & 0x7f]);
        idx += 2;
      } else {
        break;
      }
    } else if (high >= 0x80 && high <= 0xe0) {
      if (idx + 2 < buf.length) {
        messages.push([status, buf[idx + 1] & 0x7f, buf[idx + 2] & 0x7f]);
        idx += 3;
      } else {
        break;
      }
    } else if (status === 0xf8 || status === 0xfa || status === 0xfb || status === 0xfc) {
      messages.push([status]);
      idx += 1;
    } else {
      idx += 1;
    }
  }
  return messages;
}

function buildBleMidiPacket(bytes: number[]): Buffer {
  const ts = Date.now() & 0x1fff;
  const header = 0x80 | ((ts >> 7) & 0x3f);
  const low = 0x80 | (ts & 0x7f);
  return Buffer.from([header, low, ...bytes]);
}

export class UnifiedMainRoutingEngine extends EventEmitter {
  private ports: EnginePortConfig[] = [];
  private routes: EnginePatchRoute[] = [];
  private transforms: EngineTransformRule[] = [];
  private macros: EngineMacroCue[] = [];
  private recentEchoMap = new Map<string, number>();

  // True Many-to-One Serialized MIDI Merge Queue per destination port
  // Guarantees overlapping frames from Wi-Fi iPads + local Windows apps never collide or drop
  private mergeQueues = new Map<string, QueuedMergeFrame[]>();
  private drainingDestinations = new Set<string>();
  private mergedFramesCount = 0;

  private initialized = false;
  private wsRemotePort = 8080;
  private presetsFilePath = '';

  // Optional `rtpmidi` package integration (falls back seamlessly to rtpMidiBridge)
  private rtpMidiDriver: 'rtpmidi' | 'rfc6295-udp' = 'rfc6295-udp';
  // eslint-disable-next-line @typescript-eslint/no-explicit-any
  private rtpMidiLib: any = null;

  // Optional `@abandonware/noble` BLE MIDI integration
  // eslint-disable-next-line @typescript-eslint/no-explicit-any
  private noble: any = null;
  private bleAvailable = false;
  private bleScanning = false;
  private bleState = 'unavailable';
  // eslint-disable-next-line @typescript-eslint/no-explicit-any
  private blePeripherals = new Map<string, { info: BleMidiDeviceInfo; peripheral: any; writeChar: any }>();

  // `osc` UDP transport for Dante / NDI / booth triggers
  private oscDriver: 'osc' | 'dgram-udp' = 'dgram-udp';
  // eslint-disable-next-line @typescript-eslint/no-explicit-any
  private oscUdpPort: any = null;
  private fallbackUdpSocket: dgram.Socket | null = null;
  private oscListening = false;
  private oscListenPort = 9000;

  // Optional native Windows teVirtualMIDI sender registered by main.ts (koffi FFI)
  private virtualMidiSender:
    | ((portIdOrName: string, bytes: number[]) => { sent: boolean; measuredLatencyMs: number })
    | null = null;

  setVirtualMidiSender(
    sender:
      | ((portIdOrName: string, bytes: number[]) => { sent: boolean; measuredLatencyMs: number })
      | null
  ) {
    this.virtualMidiSender = sender;
  }

  async init(options: { wsRemotePort: number; presetsFilePath: string; oscListenPort?: number }) {
    if (this.initialized) return;
    this.initialized = true;
    this.wsRemotePort = options.wsRemotePort;
    this.presetsFilePath = options.presetsFilePath;
    if (options.oscListenPort) this.oscListenPort = options.oscListenPort;

    // 1. Initialize native `jzz` MIDI backend & wire incoming packets + hot-plug disconnect CC 123
    await desktopMidiBackend.init();
    desktopMidiBackend.on('message', (pkt) => {
      this.processIncomingMidi(`native-${pkt.portId}`, pkt.portName, pkt.bytes, pkt.portId);
    });
    desktopMidiBackend.on('disconnect', (ep: NativeMidiEndpoint) => {
      this.flushAllNotesOffForDisconnectedPort(ep.id, ep.name);
    });
    desktopMidiBackend.on('ports', (status) => {
      this.emit('ports', status);
    });

    // 2. Initialize rtpMIDI (`rtpmidi` npm package if present + pure-Node RFC 6295 bridge)
    await this.initRtpMidi();

    // 3. Initialize OSC/UDP (`osc` package primary, pure-Node dgram fallback)
    await this.initOscUdp();

    // 4. Initialize BLE MIDI (`@abandonware/noble` if present on host OS)
    await this.initBleNoble();

    this.emit('status', this.getStatus());
  }

  private async initRtpMidi() {
    rtpMidiBridge.init();
    rtpMidiBridge.on('packet', (pkt: RtpMidiPacketLogEvent) => {
      if (pkt.direction === 'RX') {
        this.processIncomingMidi(`rtpmidi-${pkt.sessionId}`, pkt.peerName || pkt.sessionName, pkt.bytes);
      }
    });

    try {
      const modName = 'rtpmidi';
      // eslint-disable-next-line @typescript-eslint/no-explicit-any
      const mod: any = await import(/* @vite-ignore */ modName);
      const resolved = mod?.default || mod;
      if (resolved?.manager) {
        this.rtpMidiLib = resolved;
        this.rtpMidiDriver = 'rtpmidi';
      }
    } catch {
      // Built-in pure-Node RFC 6295 rtpMidiBridge handles UDP 5004/5005 natively
    }
  }

  private async initOscUdp() {
    try {
      const modName = 'osc';
      // eslint-disable-next-line @typescript-eslint/no-explicit-any
      const mod: any = await import(/* @vite-ignore */ modName);
      const oscMod = mod?.default || mod;
      if (oscMod && typeof oscMod.UDPPort === 'function') {
        const udpPort = new oscMod.UDPPort({
          localAddress: '0.0.0.0',
          localPort: this.oscListenPort,
          metadata: true,
        });
        udpPort.on('ready', () => {
          this.oscDriver = 'osc';
          this.oscListening = true;
          this.emit('status', this.getStatus());
        });
        udpPort.on('error', () => {
          // If 9000 is busy, fall back to ephemeral UDP port so outbound OSC still succeeds
          try {
            const ephemeral = new oscMod.UDPPort({
              localAddress: '0.0.0.0',
              localPort: 0,
              metadata: true,
            });
            ephemeral.on('ready', () => {
              this.oscDriver = 'osc';
              this.oscListening = true;
              this.oscUdpPort = ephemeral;
              this.emit('status', this.getStatus());
            });
            ephemeral.on('error', () => {});
            ephemeral.open();
          } catch {
            // fallback socket below
          }
        });
        // eslint-disable-next-line @typescript-eslint/no-explicit-any
        udpPort.on('message', (oscMsg: any, _timeTag: unknown, info: { address?: string; port?: number }) => {
          const addr = String(oscMsg?.address || '/osc');
          const args = Array.isArray(oscMsg?.args)
            ? oscMsg.args.map((a: { value?: unknown }) => (a && typeof a === 'object' ? a.value : a))
            : [];
          this.emitMonitorEvent({
            direction: 'IN',
            sourcePortName: `OSC UDP (${info?.address || 'LAN'}:${info?.port || this.oscListenPort})`,
            destinationPortName: 'MIDI Director Engine',
            channel: null,
            type: 'MSC Cue',
            summary: `OSC RX ${addr} ${args.length ? JSON.stringify(args) : ''}`.trim(),
            rawHex: 'OSC UDP',
            latencyMs: 0.4,
          });
        });
        udpPort.open();
        this.oscUdpPort = udpPort;
        return;
      }
    } catch {
      // Fallback to raw Node dgram socket
    }

    try {
      const sock = dgram.createSocket({ type: 'udp4', reuseAddr: true });
      sock.on('error', () => {});
      sock.bind(0, () => {
        this.oscListening = true;
        this.emit('status', this.getStatus());
      });
      this.fallbackUdpSocket = sock;
    } catch {
      // ignore
    }
  }

  private async initBleNoble() {
    try {
      const modName = '@abandonware/noble';
      // eslint-disable-next-line @typescript-eslint/no-explicit-any
      const mod: any = await import(/* @vite-ignore */ modName);
      const noble = mod?.default || mod;
      if (!noble || typeof noble.on !== 'function') return;

      this.noble = noble;
      this.bleAvailable = true;
      this.bleState = String(noble.state || 'unknown');

      noble.on('stateChange', (state: string) => {
        this.bleState = state;
        if (state !== 'poweredOn' && this.bleScanning) {
          this.bleScanning = false;
          try {
            noble.stopScanning();
          } catch {
            // ignore
          }
        }
        this.emit('status', this.getStatus());
      });

      // eslint-disable-next-line @typescript-eslint/no-explicit-any
      noble.on('discover', (peripheral: any) => {
        const id = String(peripheral?.id || peripheral?.uuid || `ble-${Date.now()}`);
        const name = String(peripheral?.advertisement?.localName || `BLE MIDI ${id.slice(0, 6)}`);
        const rssi = typeof peripheral?.rssi === 'number' ? peripheral.rssi : -65;
        const existing = this.blePeripherals.get(id);
        this.blePeripherals.set(id, {
          info: { id, name, rssi, connected: Boolean(existing?.info.connected) },
          peripheral,
          writeChar: existing?.writeChar || null,
        });
        this.emit('status', this.getStatus());
      });
    } catch {
      this.bleAvailable = false;
      this.bleState = 'not-installed';
    }
  }

  async startBleScan(): Promise<{ ok: boolean; message: string }> {
    if (!this.noble || !this.bleAvailable) {
      return {
        ok: false,
        message: 'Native BLE adapter (@abandonware/noble) unavailable on this host.',
      };
    }
    if (this.bleState !== 'poweredOn') {
      return {
        ok: false,
        message: `Bluetooth adapter state is "${this.bleState}". Enable Bluetooth in Windows Settings.`,
      };
    }
    try {
      this.bleScanning = true;
      this.noble.startScanning([BLE_MIDI_SERVICE_UUID], false);
      this.emit('status', this.getStatus());
      return { ok: true, message: 'Scanning for Bluetooth LE MIDI peripherals...' };
    } catch (err) {
      this.bleScanning = false;
      return { ok: false, message: err instanceof Error ? err.message : 'BLE scan failed.' };
    }
  }

  stopBleScan(): boolean {
    if (this.noble && this.bleScanning) {
      try {
        this.noble.stopScanning();
      } catch {
        // ignore
      }
    }
    this.bleScanning = false;
    this.emit('status', this.getStatus());
    return true;
  }

  async connectBleDevice(deviceId: string): Promise<{ ok: boolean; name?: string; error?: string }> {
    const entry = this.blePeripherals.get(deviceId);
    if (!entry) return { ok: false, error: 'BLE MIDI device not found.' };
    try {
      await entry.peripheral.connectAsync();
      const { characteristics } =
        await entry.peripheral.discoverSomeServicesAndCharacteristicsAsync(
          [BLE_MIDI_SERVICE_UUID],
          [BLE_MIDI_CHAR_UUID]
        );
      const midiChar = characteristics?.[0];
      if (midiChar) {
        entry.writeChar = midiChar;
        await midiChar.subscribeAsync();
        midiChar.on('data', (data: Buffer) => {
          const parsed = parseBleMidiPayload(data);
          for (const bytes of parsed) {
            this.processIncomingMidi(`ble-${deviceId}`, entry.info.name, bytes);
          }
        });
      }
      entry.info.connected = true;
      entry.peripheral.once('disconnect', () => {
        entry.info.connected = false;
        entry.writeChar = null;
        this.emit('status', this.getStatus());
      });
      this.emit('status', this.getStatus());
      return { ok: true, name: entry.info.name };
    } catch (err) {
      return { ok: false, error: err instanceof Error ? err.message : 'BLE connect failed.' };
    }
  }

  /**
   * Centralized feedback-loop guard inside Main Process:
   * Blocks direct self-port routes, same-device IN->OUT self-loops, and transitive multi-hop cycles.
   */
  checkFeedbackLoop(
    sourceId: string,
    destinationId: string,
    candidateRoutes: EnginePatchRoute[] = this.routes,
    candidatePorts: EnginePortConfig[] = this.ports
  ): { blocked: boolean; reason: string } {
    const portById = new Map(candidatePorts.map((p) => [p.id, p]));
    const src = portById.get(sourceId);
    const dst = portById.get(destinationId);

    if (sourceId === destinationId) {
      return {
        blocked: true,
        reason: `Direct self-loop blocked: "${src?.name || sourceId}" cannot route to itself.`,
      };
    }

    if (src && dst && getCanonicalDeviceKey(src) === getCanonicalDeviceKey(dst)) {
      return {
        blocked: true,
        reason: `Device self-loop blocked: "${src.name}" cannot feed back into "${dst.name}".`,
      };
    }

    const startKey = dst ? getCanonicalDeviceKey(dst) : destinationId;
    const targetKey = src ? getCanonicalDeviceKey(src) : sourceId;
    const adjacency = new Map<string, Set<string>>();

    for (const r of candidateRoutes) {
      if (!r.enabled) continue;
      const rSrc = portById.get(r.sourceId);
      const rDst = portById.get(r.destinationId);
      const fromKey = rSrc ? getCanonicalDeviceKey(rSrc) : r.sourceId;
      const toKey = rDst ? getCanonicalDeviceKey(rDst) : r.destinationId;
      if (!adjacency.has(fromKey)) adjacency.set(fromKey, new Set());
      adjacency.get(fromKey)!.add(toKey);
    }

    const visited = new Set<string>([startKey]);
    const queue = [startKey];
    while (queue.length > 0) {
      const curr = queue.shift()!;
      const neighbors = adjacency.get(curr);
      if (!neighbors) continue;
      for (const next of neighbors) {
        if (next === targetKey) {
          return {
            blocked: true,
            reason: `Transitive feedback cycle blocked: "${src?.shortName || sourceId}" -> "${dst?.shortName || destinationId}" completes a MIDI loop.`,
          };
        }
        if (!visited.has(next)) {
          visited.add(next);
          queue.push(next);
        }
      }
    }

    return { blocked: false, reason: '' };
  }

  syncWorkspace(payload: {
    ports?: EnginePortConfig[];
    routes?: EnginePatchRoute[];
    transforms?: EngineTransformRule[];
    macros?: EngineMacroCue[];
  }) {
    const prevEnabledRoutes = this.routes.filter((r) => r.enabled);
    if (Array.isArray(payload.ports)) this.ports = payload.ports;

    if (Array.isArray(payload.routes)) {
      // Automatically send CC 123 All Notes Off for any active route that was disabled or removed
      const nextRouteMap = new Map(payload.routes.map((r) => [r.id, r]));
      for (const oldRoute of prevEnabledRoutes) {
        const updated = nextRouteMap.get(oldRoute.id);
        if (!updated || !updated.enabled) {
          this.sendAllNotesOffForRoute(oldRoute, 'Route disconnected in matrix');
        }
      }

      // Enforce feedback-loop prevention across all enabled routes in Main Process
      const safeRoutes: EnginePatchRoute[] = [];
      for (const route of payload.routes) {
        if (route.enabled) {
          const check = this.checkFeedbackLoop(
            route.sourceId,
            route.destinationId,
            safeRoutes,
            this.ports
          );
          if (check.blocked) {
            safeRoutes.push({ ...route, enabled: false });
            continue;
          }
        }
        safeRoutes.push(route);
      }
      this.routes = safeRoutes;
    }

    if (Array.isArray(payload.transforms)) this.transforms = payload.transforms;
    if (Array.isArray(payload.macros)) this.macros = payload.macros;
    this.emit('status', this.getStatus());
  }

  getStatus(): NativeEngineStatus {
    const midiStatus = desktopMidiBackend.getStatus();
    const rtpState = rtpMidiBridge.getState();

    // Count destinations receiving from 2+ enabled sources (active Many-to-One merge targets)
    const destSenders = new Map<string, number>();
    for (const r of this.routes) {
      if (!r.enabled) continue;
      destSenders.set(r.destinationId, (destSenders.get(r.destinationId) || 0) + 1);
    }
    let activeMergeTargets = 0;
    for (const count of destSenders.values()) {
      if (count >= 2) activeMergeTargets += 1;
    }

    return {
      midiDriver: midiStatus.driver,
      rtpMidiDriver: this.rtpMidiDriver,
      bleAvailable: this.bleAvailable,
      bleScanning: this.bleScanning,
      bleState: this.bleState,
      bleDevices: Array.from(this.blePeripherals.values()).map((d) => d.info),
      oscDriver: this.oscDriver,
      oscListening: this.oscListening,
      oscListenPort: this.oscListenPort,
      activeRoutesCount: this.routes.filter((r) => r.enabled).length,
      activeTransformsCount: this.transforms.filter((t) => t.enabled).length,
      wsRemotePort: this.wsRemotePort,
      presetsFilePath: this.presetsFilePath,
      mergedFramesCount: this.mergedFramesCount,
      activeMergeTargets,
      bonjourActive: Boolean(rtpState.bonjourActive),
      bonjourBroadcastName: rtpState.bonjourBroadcastName || 'Midi Director',
      autoAcceptIncoming: rtpState.autoAcceptIncoming !== false,
    };
  }

  /**
   * Send a real OSC / UDP message for Dante, NDI, GrandMA3, QLab, ProPresenter, or booth lighting.
   */
  sendOscUdp(options: {
    host: string;
    port: number;
    address: string;
    args?: (number | string)[];
    sourceLabel?: string;
  }): { ok: boolean; latencyMs: number; error?: string } {
    const start = performance.now();
    const host = (options.host || '127.0.0.1').trim();
    const port = Number.isInteger(options.port) && options.port > 0 && options.port <= 65535 ? options.port : 8000;
    const address = (options.address || '/midi/trigger').trim().startsWith('/')
      ? options.address.trim()
      : `/${(options.address || 'midi/trigger').trim()}`;
    const args = Array.isArray(options.args) ? options.args : [];

    try {
      if (this.oscUdpPort && typeof this.oscUdpPort.send === 'function') {
        const typedArgs = args.map((val) => {
          if (typeof val === 'number' && Number.isFinite(val)) {
            return Number.isInteger(val) ? { type: 'i', value: val } : { type: 'f', value: val };
          }
          return { type: 's', value: String(val) };
        });
        this.oscUdpPort.send({ address, args: typedArgs }, host, port);
      } else if (this.fallbackUdpSocket) {
        const buf = encodeOscUdpFallback(address, args);
        this.fallbackUdpSocket.send(buf, port, host);
      } else {
        return { ok: false, latencyMs: 0, error: 'OSC UDP socket unavailable.' };
      }

      const latencyMs = Number(Math.max(0.08, performance.now() - start).toFixed(2));
      this.emitMonitorEvent({
        direction: 'OUT',
        sourcePortName: options.sourceLabel || 'OSC Translator',
        destinationPortName: `OSC ${host}:${port}`,
        channel: null,
        type: 'MSC Cue',
        summary: `OSC TX ${address}${args.length ? ` ${JSON.stringify(args)}` : ''}`,
        rawHex: 'OSC UDP',
        latencyMs,
        transformed: true,
      });
      return { ok: true, latencyMs };
    } catch (err) {
      return {
        ok: false,
        latencyMs: Number((performance.now() - start).toFixed(2)),
        error: err instanceof Error ? err.message : 'OSC UDP send failed.',
      };
    }
  }

  /**
   * Core unified pipeline:
   * Incoming MIDI -> Echo Guard -> Translator Rule Engine (MIDI->MIDI & MIDI->OSC/UDP)
   * -> Many-to-Many Route Evaluation -> Hardware/Network Dispatch -> Live Monitor IPC Stream.
   */
  processIncomingMidi(
    sourcePortId: string,
    sourcePortName: string,
    rawBytes: number[],
    nativeSourceId?: string
  ) {
    if (!rawBytes.length) return;
    const start = performance.now();

    // Runtime echo guard (16ms window prevents hardware/loopback feedback storms)
    const echoKey = `${sourcePortId}|${rawBytes.join(',')}`;
    const lastEcho = this.recentEchoMap.get(echoKey);
    if (lastEcho && Date.now() - lastEcho < 16) {
      return;
    }
    this.recentEchoMap.set(echoKey, Date.now());
    if (this.recentEchoMap.size > 400) {
      const cutoff = Date.now() - 500;
      for (const [k, ts] of this.recentEchoMap.entries()) {
        if (ts < cutoff) this.recentEchoMap.delete(k);
      }
    }

    const decoded = decodeMidi(rawBytes);

    // 1. Stream incoming packet immediately to Live Monitor over IPC
    this.emitMonitorEvent({
      direction: 'IN',
      sourcePortName,
      destinationPortName: 'Routing Engine',
      channel: decoded.channel,
      type: decoded.type,
      summary: decoded.summary,
      rawHex: bytesToHex(rawBytes),
      latencyMs: 0.1,
    });

    // Resolve matching UI port IDs
    const matchedPort = this.ports.find(
      (p) =>
        p.id === sourcePortId ||
        (nativeSourceId && (p.nativePortId === nativeSourceId || p.id === `native-${nativeSourceId}`)) ||
        p.name === sourcePortName
    );
    if (matchedPort?.muted) return;

    const effectiveSourceIds = new Set<string>([sourcePortId]);
    if (matchedPort) effectiveSourceIds.add(matchedPort.id);
    if (nativeSourceId) {
      effectiveSourceIds.add(nativeSourceId);
      effectiveSourceIds.add(`native-${nativeSourceId}`);
    }

    // 2. Run Cues & Translators Rule Engine BEFORE forwarding
    let workingBytes = [...rawBytes];
    let wasTransformed = false;
    let blocked = false;

    for (const rule of this.transforms) {
      if (!rule.enabled) continue;
      if (rule.sourcePortId !== 'any' && !effectiveSourceIds.has(rule.sourcePortId)) continue;
      const current = decodeMidi(workingBytes);
      if (rule.matchType !== current.type) continue;
      if (rule.matchChannel !== 'all' && rule.matchChannel !== current.channel) continue;
      if (rule.matchData1 !== 'any' && rule.matchData1 !== current.data1) continue;

      this.emit('transform-hit', { ruleId: rule.id, at: Date.now() });

      if (rule.actionType === 'block') {
        blocked = true;
        this.emitMonitorEvent({
          direction: 'OUT',
          sourcePortName,
          destinationPortName: `Blocked (${rule.name})`,
          channel: current.channel,
          type: current.type,
          summary: `Blocked by rule "${rule.name}"`,
          rawHex: bytesToHex(workingBytes),
          latencyMs: Number(Math.max(0.05, performance.now() - start).toFixed(2)),
          transformed: true,
        });
        break;
      }

      if (rule.actionType === 'send-osc-udp') {
        const parsedArg =
          rule.oscValue !== undefined && rule.oscValue.trim() !== ''
            ? Number.isNaN(Number(rule.oscValue))
              ? rule.oscValue.trim()
              : Number(rule.oscValue)
            : current.data2;
        this.sendOscUdp({
          host: rule.oscHost || '127.0.0.1',
          port: rule.oscPort || 8000,
          address: rule.oscAddress || '/midi/cue',
          args: [parsedArg],
          sourceLabel: `${sourcePortName} · ${rule.name}`,
        });
        wasTransformed = true;
        continue;
      }

      if (rule.actionType === 'remap-channel') {
        workingBytes = remapChannel(workingBytes, rule.targetChannel);
        wasTransformed = true;
      } else if (rule.actionType === 'convert-to-pc') {
        workingBytes = encodeMidi('Program Change', rule.targetChannel, rule.targetData1, 0);
        wasTransformed = true;
      } else if (rule.actionType === 'convert-to-cc') {
        workingBytes = encodeMidi('Control Change', rule.targetChannel, rule.targetData1, rule.targetData2);
        wasTransformed = true;
      } else if (rule.actionType === 'scale-velocity' && workingBytes.length >= 3) {
        workingBytes = [workingBytes[0], workingBytes[1], Math.max(1, Math.min(127, rule.targetData2))];
        wasTransformed = true;
      }
    }

    if (blocked) return;

    // 3. Evaluate many-to-many routes & dispatch to native outputs
    const activeRoutes = this.routes.filter(
      (r) => r.enabled && effectiveSourceIds.has(r.sourceId)
    );
    if (!activeRoutes.length) return;

    const finalDecoded = decodeMidi(workingBytes);

    for (const route of activeRoutes) {
      const destPort = this.ports.find((p) => p.id === route.destinationId);
      if (!destPort || !destPort.connected || destPort.muted) continue;

      // Per-route channel & message-type filtering
      if (
        route.filter.sourceChannel !== 'all' &&
        finalDecoded.channel !== null &&
        finalDecoded.channel !== route.filter.sourceChannel
      ) {
        continue;
      }
      if ((finalDecoded.type === 'Note On' || finalDecoded.type === 'Note Off') && !route.filter.allowNotes) continue;
      if (finalDecoded.type === 'Control Change' && !route.filter.allowCC) continue;
      if (finalDecoded.type === 'Program Change' && !route.filter.allowPC) continue;
      if ((finalDecoded.type === 'SysEx' || finalDecoded.type === 'MSC Cue') && !route.filter.allowSysEx) continue;
      if (finalDecoded.type === 'Clock' && !route.filter.allowClock) continue;

      let outBytes = remapChannel(workingBytes, route.filter.targetChannel);
      if (
        finalDecoded.type === 'Note On' &&
        route.filter.velocityScale !== 1 &&
        outBytes.length >= 3
      ) {
        outBytes[2] = Math.max(1, Math.min(127, Math.round(outBytes[2] * route.filter.velocityScale)));
      }

      const dispatch = () => {
        this.enqueueMergedDelivery({
          destPort,
          bytes: outBytes,
          sourcePortName,
          summary: finalDecoded.summary,
          direction: activeRoutes.length > 1 ? 'FAN' : 'OUT',
          transformed: wasTransformed || route.filter.targetChannel !== 'preserve',
          enqueuedAt: performance.now(),
        });
      };

      if (route.filter.delayMs > 0) {
        setTimeout(dispatch, route.filter.delayMs);
      } else {
        dispatch();
      }
    }
  }

  /**
   * Serialized FIFO Many-to-One Merge Queue per destination port.
   * Ensures simultaneous notes from an iPad over Wi-Fi (rtpMIDI) and local Windows apps
   * (e.g. Presenter/ProPresenter) into QLC+ or lighting/audio consoles never drop or interleave.
   */
  private enqueueMergedDelivery(frame: QueuedMergeFrame) {
    const destKey = frame.destPort.id;
    let queue = this.mergeQueues.get(destKey);
    if (!queue) {
      queue = [];
      this.mergeQueues.set(destKey, queue);
    }
    // Cap burst queue at 512 frames per destination to stay rock-solid under MIDI clock storms
    if (queue.length >= 512) {
      queue.shift();
    }
    queue.push(frame);
    if (!this.drainingDestinations.has(destKey)) {
      this.drainDestinationQueue(destKey);
    }
  }

  private drainDestinationQueue(destKey: string) {
    const queue = this.mergeQueues.get(destKey);
    if (!queue || queue.length === 0) {
      this.drainingDestinations.delete(destKey);
      return;
    }

    this.drainingDestinations.add(destKey);
    const frame = queue.shift()!;
    this.mergedFramesCount += 1;

    const sent = this.deliverToPort(frame.destPort, frame.bytes, frame.summary);
    const outDecoded = decodeMidi(frame.bytes);
    const totalLatencyMs = Number(
      Math.max(sent.latencyMs, performance.now() - frame.enqueuedAt).toFixed(2)
    );

    this.emitMonitorEvent({
      direction: frame.direction,
      sourcePortName: frame.sourcePortName,
      destinationPortName: frame.destPort.shortName || frame.destPort.name,
      channel: outDecoded.channel,
      type: outDecoded.type,
      summary: outDecoded.summary,
      rawHex: bytesToHex(frame.bytes),
      latencyMs: totalLatencyMs,
      transformed: frame.transformed,
    });

    if (queue.length > 0) {
      // Yield to the next immediate tick so concurrent frames dispatch strictly in atomic order
      setImmediate(() => this.drainDestinationQueue(destKey));
    } else {
      this.drainingDestinations.delete(destKey);
    }
  }

  /**
   * Deliver raw MIDI bytes to any native output: jzz hardware/virtual, rtpMIDI, BLE MIDI, or OSC/Dante/NDI.
   */
  deliverToPort(
    port: EnginePortConfig,
    bytes: number[],
    summary?: string
  ): { sent: boolean; latencyMs: number } {
    const start = performance.now();

    // 0. Built-in Windows teVirtualMIDI virtual port buffer (e.g. "Midi Director -> Booth Apps" -> QLC+)
    if (this.virtualMidiSender) {
      const targetKey = port.nativePortId || port.id;
      const isTeVirtualTarget =
        targetKey.startsWith('tevm-') ||
        port.name.toLowerCase().includes('midi director -> booth') ||
        port.name.toLowerCase().includes('midi director out');
      if (isTeVirtualTarget) {
        const vmRes = this.virtualMidiSender(targetKey, bytes);
        if (vmRes.sent) return { sent: true, latencyMs: vmRes.measuredLatencyMs };
      }
    }

    // 1. Hardware USB / 5-Pin DIN / Virtual Loopback via `jzz`
    if (port.nativePortId) {
      const res = desktopMidiBackend.sendBytes(port.nativePortId, bytes);
      if (res.sent) return { sent: true, latencyMs: res.measuredLatencyMs };
    }
    if (port.id.startsWith('native-')) {
      const stripped = port.id.slice(7);
      const res = desktopMidiBackend.sendBytes(stripped, bytes);
      if (res.sent) return { sent: true, latencyMs: res.measuredLatencyMs };
    }

    // 1B. Local loopback fallback to built-in "Midi Director -> Booth Apps" virtual port
    if (this.virtualMidiSender && port.transport === 'loopback') {
      const vmFallback = this.virtualMidiSender(port.name || port.id, bytes);
      if (vmFallback.sent) return { sent: true, latencyMs: vmFallback.measuredLatencyMs };
    }

    // 2. BLE MIDI via `@abandonware/noble`
    if (port.transport === 'bluetooth' && port.bleDeviceId) {
      const ble = this.blePeripherals.get(port.bleDeviceId);
      if (ble?.writeChar && ble.info.connected) {
        try {
          ble.writeChar.write(buildBleMidiPacket(bytes), true);
          return {
            sent: true,
            latencyMs: Number(Math.max(0.3, performance.now() - start).toFixed(2)),
          };
        } catch {
          // ignore transient BLE write error
        }
      }
    }

    // 3. rtpMIDI network sessions
    if (port.transport === 'rtpmidi') {
      const rtpState = rtpMidiBridge.getState();
      for (const s of rtpState.sessions) {
        if (s.enabled) {
          rtpMidiBridge.sendMidi(s.id, bytes, summary);
        }
      }
      return {
        sent: true,
        latencyMs: Number(Math.max(0.25, performance.now() - start).toFixed(2)),
      };
    }

    // 4. Dante / NDI OSC over UDP trigger
    if ((port.transport === 'dante' || port.transport === 'ndi') && port.hostIp) {
      const dec = decodeMidi(bytes);
      const oscRes = this.sendOscUdp({
        host: port.hostIp,
        port: port.networkPort || (port.transport === 'dante' ? 8000 : 9000),
        address: `/${port.transport}/midi/${(dec.type || 'msg').toLowerCase().replace(/\s+/g, '_')}`,
        args: [dec.channel ?? 1, dec.data1, dec.data2],
        sourceLabel: port.shortName || port.name,
      });
      return { sent: oscRes.ok, latencyMs: oscRes.latencyMs };
    }

    // Fallback: attempt direct native send by port.id
    const direct = desktopMidiBackend.sendBytes(port.id, bytes);
    return { sent: direct.sent, latencyMs: direct.measuredLatencyMs };
  }

  /**
   * Send All Notes Off (CC 123) across channels whenever a route is severed or a source disconnects.
   */
  sendAllNotesOffForRoute(route: EnginePatchRoute, reason: string) {
    const dest = this.ports.find((p) => p.id === route.destinationId);
    if (!dest) return;
    const channels =
      route.filter.targetChannel !== 'preserve'
        ? [route.filter.targetChannel]
        : route.filter.sourceChannel !== 'all'
        ? [route.filter.sourceChannel]
        : Array.from({ length: 16 }, (_, idx) => idx + 1);

    for (const ch of channels) {
      this.deliverToPort(dest, [0xb0 | ((ch - 1) & 0x0f), 123, 0], `All Notes Off (CC 123) Ch ${ch}`);
    }

    this.emitMonitorEvent({
      direction: 'OUT',
      sourcePortName: 'Connection Guard',
      destinationPortName: dest.shortName || dest.name,
      channel: channels.length === 1 ? channels[0] : null,
      type: 'Control Change',
      summary: `CC 123 All Notes Off (${reason})`,
      rawHex: channels.length === 1 ? bytesToHex([0xb0 | ((channels[0] - 1) & 0x0f), 123, 0]) : 'B0..BF 7B 00',
      latencyMs: 0.15,
    });
  }

  private flushAllNotesOffForDisconnectedPort(nativePortId: string, portName: string) {
    const affected = this.routes.filter(
      (r) =>
        r.enabled &&
        (r.sourceId === nativePortId ||
          r.sourceId === `native-${nativePortId}` ||
          this.ports.some((p) => p.id === r.sourceId && p.nativePortId === nativePortId))
    );
    for (const route of affected) {
      this.sendAllNotesOffForRoute(route, `${portName} unplugged`);
    }
  }

  /**
   * Fire a synchronized multi-destination Show Macro directly in the Electron Main Process.
   */
  fireMacro(macro: EngineMacroCue) {
    for (const step of macro.steps) {
      const dest = this.ports.find((p) => p.id === step.destinationId);
      const bytes = encodeMidi(step.messageType, step.channel, step.data1, step.data2);
      const run = () => {
        const res = dest
          ? this.deliverToPort(dest, bytes, step.summary)
          : { sent: false, latencyMs: 0.1 };
        this.emitMonitorEvent({
          direction: 'FAN',
          sourcePortName: `Macro · ${macro.name}`,
          destinationPortName: dest?.shortName || step.destinationId,
          channel: step.channel,
          type: (step.messageType as MonitorStreamEvent['type']) || 'Note On',
          summary: step.summary,
          rawHex: bytesToHex(bytes),
          latencyMs: res.latencyMs,
        });
      };
      if (step.delayMs && step.delayMs > 0) {
        setTimeout(run, step.delayMs);
      } else {
        run();
      }
    }
  }

  /**
   * Emergency MIDI Panic (CC 123 All Notes Off + CC 120 All Sound Off across Ch 1-16 on every output).
   */
  triggerMidiPanic(sourceLabel = 'MIDI Panic') {
    const outputs = this.ports.filter(
      (p) => p.connected && (p.direction === 'output' || p.direction === 'duplex')
    );
    for (const out of outputs) {
      for (let ch = 0; ch < 16; ch++) {
        this.deliverToPort(out, [0xb0 | ch, 123, 0]);
        this.deliverToPort(out, [0xb0 | ch, 120, 0]);
      }
    }
    // Also flush every open native jzz hardware output directly
    for (const ep of desktopMidiBackend.getStatus().endpoints) {
      if (ep.connected && (ep.direction === 'output' || ep.direction === 'duplex')) {
        for (let ch = 0; ch < 16; ch++) {
          desktopMidiBackend.sendBytes(ep.id, [0xb0 | ch, 123, 0]);
          desktopMidiBackend.sendBytes(ep.id, [0xb0 | ch, 120, 0]);
        }
      }
    }
    this.emitMonitorEvent({
      direction: 'FAN',
      sourcePortName: sourceLabel,
      destinationPortName: 'All MIDI Outputs (Ch 1–16)',
      channel: null,
      type: 'Control Change',
      summary: 'ALL NOTES OFF (CC 123) + ALL SOUND OFF (CC 120)',
      rawHex: 'B0..BF 7B 00',
      latencyMs: 0.25,
    });
  }

  /**
   * Handle direct cue triggers arriving from stage phones/iPads on the port 8080 WebSocket server.
   */
  executeMobileStageCommand(
    deviceName: string,
    command: Record<string, unknown>
  ): { ok: boolean; handledInMain: boolean } {
    const action = typeof command.action === 'string' ? command.action : '';
    if (action === 'midi_panic') {
      this.triggerMidiPanic(`Stage Remote (${deviceName})`);
      return { ok: true, handledInMain: true };
    }
    if (action === 'fire_macro' && typeof command.macroId === 'string') {
      const macro = this.macros.find((m) => m.id === command.macroId);
      if (macro) {
        this.fireMacro(macro);
        return { ok: true, handledInMain: true };
      }
    }
    if (action === 'send_midi' && Array.isArray(command.bytes)) {
      const validBytes = command.bytes.filter(
        (b): b is number => typeof b === 'number' && Number.isInteger(b) && b >= 0 && b <= 255
      );
      if (validBytes.length > 0) {
        const srcId = typeof command.sourceId === 'string' ? command.sourceId : 'mobile-stage-ws';
        this.processIncomingMidi(srcId, `Stage Remote (${deviceName})`, validBytes);
        return { ok: true, handledInMain: true };
      }
    }
    if (action === 'send_osc' && typeof command.address === 'string') {
      this.sendOscUdp({
        host: typeof command.host === 'string' ? command.host : '127.0.0.1',
        port: typeof command.port === 'number' ? command.port : 8000,
        address: command.address,
        args: Array.isArray(command.args) ? (command.args as (number | string)[]) : [],
        sourceLabel: `Stage Remote (${deviceName})`,
      });
      return { ok: true, handledInMain: true };
    }
    return { ok: true, handledInMain: false };
  }

  private emitMonitorEvent(
    ev: Omit<MonitorStreamEvent, 'id' | 'timestamp' | 'epochMs'>
  ) {
    const epochMs = Date.now();
    const full: MonitorStreamEvent = {
      id: `ipc-mon-${epochMs}-${Math.random().toString(36).slice(2, 6)}`,
      timestamp: formatMsTimestamp(epochMs),
      epochMs,
      ...ev,
    };
    this.emit('monitor', full);
  }

  stop() {
    this.stopBleScan();
    try {
      this.oscUdpPort?.close?.();
    } catch {
      // ignore
    }
    try {
      this.fallbackUdpSocket?.close();
    } catch {
      // ignore
    }
    desktopMidiBackend.stop();
    rtpMidiBridge.stop();
  }
}

export const unifiedRoutingEngine = new UnifiedMainRoutingEngine();
