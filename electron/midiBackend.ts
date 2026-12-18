import { EventEmitter } from 'events';
import { performance } from 'perf_hooks';

export interface NativeMidiEndpoint {
  id: string;
  name: string;
  shortName: string;
  direction: 'input' | 'output' | 'duplex';
  transport: 'hardware-usb' | 'hardware-din' | 'loopback' | 'rtpmidi' | 'bluetooth' | 'dante' | 'ndi';
  connected: boolean;
  isVirtual: boolean;
  driver: 'jzz' | 'teVirtualMIDI' | 'virtual-bridge';
  lastSeenAt: number;
  lastMeasuredLatencyMs: number;
}

export interface NativeMidiPacketEvent {
  portId: string;
  portName: string;
  bytes: number[];
  deltaTimeMs: number;
  receivedAt: number;
}

interface JzzPortInfo {
  name: string;
  id?: string;
  engine?: string;
  manufacturer?: string;
}

interface JzzMidiStream {
  connect: (cb: (msg: Iterable<number> | ArrayLike<number>) => void) => JzzMidiStream;
  send: (bytes: number[]) => JzzMidiStream;
  close: () => void;
}

interface JzzRoot {
  info: () => { inputs?: JzzPortInfo[]; outputs?: JzzPortInfo[]; engine?: string };
  refresh: () => JzzRoot;
  onChange: (cb: (arg: unknown) => void) => JzzRoot;
  openMidiIn: (name: string) => Promise<JzzMidiStream> & JzzMidiStream;
  openMidiOut: (name: string) => Promise<JzzMidiStream> & JzzMidiStream;
}

function classifyTransport(
  portName: string,
  isVirtual = false
): NativeMidiEndpoint['transport'] {
  if (isVirtual) return 'loopback';
  const lower = portName.toLowerCase();
  if (lower.includes('rtp') || lower.includes('network') || lower.includes('bonjour') || lower.includes('session')) {
    return 'rtpmidi';
  }
  if (lower.includes('ble') || lower.includes('bluetooth') || lower.includes('widi')) {
    return 'bluetooth';
  }
  if (lower.includes('dante')) return 'dante';
  if (lower.includes('ndi')) return 'ndi';
  if (
    lower.includes('loopmidi') ||
    lower.includes('iac') ||
    lower.includes('virtual') ||
    lower.includes('midi director') ||
    lower.includes('microsoft gs')
  ) {
    return 'loopback';
  }
  if (lower.includes('din') || lower.includes('mio') || lower.includes('um-one') || lower.includes('2x2')) {
    return 'hardware-din';
  }
  return 'hardware-usb';
}

function makeEndpointId(direction: 'input' | 'output', name: string): string {
  const slug = name.toLowerCase().replace(/[^a-z0-9]+/g, '-').replace(/^-|-$/g, '').slice(0, 48);
  return `native-${direction === 'input' ? 'in' : 'out'}-${slug || 'port'}`;
}

/**
 * Native Electron Main Process MIDI Backend
 * - Uses pure `jzz` (with zero C++ node-gyp build requirements) as primary Node MIDI engine
 * - Gracefully delegates to Electron's zero-prompt built-in Web MIDI bridge (`web-midi-bridge`)
 *   whenever no Node-level MIDI ports are exposed, so Windows installs cleanly out of the box
 * - Permanently respects deleted-device suppression so removed devices never auto-reconnect
 */
export class DesktopMidiBackend extends EventEmitter {
  private driverName: 'jzz' | 'web-midi-bridge' = 'web-midi-bridge';
  private jzzEngine: JzzRoot | null = null;

  private endpoints = new Map<string, NativeMidiEndpoint>();
  private openInputs = new Map<string, { close: () => void }>();
  private openOutputs = new Map<string, { send: (bytes: number[]) => void; close: () => void }>();
  private virtualPorts = new Map<string, NativeMidiEndpoint>();
  private ownedVirtualPortNames = new Set<string>();
  private suppressedPortIds = new Set<string>();

  private pollTimer: NodeJS.Timeout | null = null;
  private initialized = false;
  private reconnectCount = 0;

  async init(): Promise<void> {
    if (this.initialized) return;
    this.initialized = true;

    // Pure `jzz` engine (no direct `jazz-midi` or `node-gyp` native addon calls)
    try {
      const modName = 'jzz';
      // eslint-disable-next-line @typescript-eslint/no-explicit-any
      const mod: any = await import(/* @vite-ignore */ modName);
      const JZZFactory = mod?.default || mod;
      if (typeof JZZFactory === 'function') {
        const engine = await Promise.race<JzzRoot | null>([
          new Promise<JzzRoot | null>((resolve) => {
            try {
              const instance = JZZFactory({ sysex: true });
              if (instance && typeof instance.and === 'function') {
                instance
                  .and(function (this: JzzRoot) {
                    resolve(this);
                  })
                  .or(() => resolve(null));
              } else {
                resolve(instance || null);
              }
            } catch {
              resolve(null);
            }
          }),
          new Promise<null>((resolve) => setTimeout(() => resolve(null), 1500)),
        ]);

        if (engine && typeof engine.info === 'function') {
          const info = engine.info();
          const hasRealEngine =
            info?.engine && info.engine !== 'none' && info.engine !== 'dummy';
          if (hasRealEngine) {
            this.jzzEngine = engine;
            this.driverName = 'jzz';
            try {
              if (typeof engine.onChange === 'function') {
                engine.onChange(() => {
                  this.scanPortsSilently();
                });
              }
            } catch {
              // Fallback polling below guarantees hot-plug detection
            }
          }
        }
      }
    } catch {
      // Seamless fallback to Electron's auto-approved Web MIDI bridge
    }

    this.scanPortsSilently();
    this.startAutoReconnectPolling();
  }

  getStatus() {
    return {
      driver: this.driverName,
      nativeAvailable: this.driverName === 'jzz',
      pollingActive: Boolean(this.pollTimer),
      reconnectCount: this.reconnectCount,
      suppressedPortIds: Array.from(this.suppressedPortIds),
      endpoints: Array.from(this.endpoints.values()),
    };
  }

  /**
   * Disable silent auto-reconnect for deleted MIDI devices and immediately release OS handles.
   */
  suppressPorts(portIds: string[]) {
    let changed = false;
    for (const rawId of portIds) {
      const normalized = rawId.trim();
      if (!normalized) continue;
      const candidateIds = new Set<string>([normalized]);
      if (normalized.startsWith('native-') && normalized.length > 7) {
        candidateIds.add(normalized.slice(7));
      }
      for (const id of candidateIds) {
        if (!this.suppressedPortIds.has(id)) {
          this.suppressedPortIds.add(id);
          changed = true;
        }
        if (this.openInputs.has(id)) {
          try {
            this.openInputs.get(id)?.close();
          } catch {
            // ignore close errors
          }
          this.openInputs.delete(id);
          changed = true;
        }
        if (this.openOutputs.has(id)) {
          try {
            this.openOutputs.get(id)?.close();
          } catch {
            // ignore close errors
          }
          this.openOutputs.delete(id);
          changed = true;
        }
        if (this.virtualPorts.delete(id)) {
          changed = true;
        }
        if (this.endpoints.delete(id)) {
          changed = true;
        }
      }
    }
    if (changed) {
      this.emit('ports', this.getStatus());
    }
  }

  unsuppressPorts(portIds?: string[], clearAll = false) {
    if (clearAll) {
      if (this.suppressedPortIds.size > 0) {
        this.suppressedPortIds.clear();
        this.scanPortsSilently();
        this.emit('ports', this.getStatus());
      }
      return;
    }
    let changed = false;
    for (const rawId of portIds || []) {
      const normalized = rawId.trim();
      if (!normalized) continue;
      if (this.suppressedPortIds.delete(normalized)) changed = true;
      if (normalized.startsWith('native-') && this.suppressedPortIds.delete(normalized.slice(7))) {
        changed = true;
      }
    }
    if (changed) {
      this.scanPortsSilently();
      this.emit('ports', this.getStatus());
    }
  }

  startAutoReconnectPolling(intervalMs = 2000) {
    if (this.pollTimer) return;
    this.pollTimer = setInterval(() => {
      this.scanPortsSilently();
    }, intervalMs);
    this.pollTimer.unref?.();
  }

  stop() {
    if (this.pollTimer) {
      clearInterval(this.pollTimer);
      this.pollTimer = null;
    }
    for (const inp of this.openInputs.values()) {
      try {
        inp.close();
      } catch {
        // ignore close errors
      }
    }
    for (const out of this.openOutputs.values()) {
      try {
        out.close();
      } catch {
        // ignore close errors
      }
    }
    this.openInputs.clear();
    this.openOutputs.clear();
  }

  /**
   * Silent hardware & virtual MIDI port discovery + hot-plug auto-reconnect loop.
   */
  scanPortsSilently(): NativeMidiEndpoint[] {
    const now = Date.now();
    const seenIds = new Set<string>();
    let changed = false;

    if (this.jzzEngine) {
      try {
        if (typeof this.jzzEngine.refresh === 'function') {
          this.jzzEngine.refresh();
        }
        const info = this.jzzEngine.info();
        const inputs = Array.isArray(info?.inputs) ? info.inputs : [];
        const outputs = Array.isArray(info?.outputs) ? info.outputs : [];

        for (const inp of inputs) {
          const name = String(inp?.name || '').trim();
          if (!name || this.ownedVirtualPortNames.has(name.toLowerCase())) continue;
          const id = makeEndpointId('input', name);
          if (this.suppressedPortIds.has(id)) continue;
          seenIds.add(id);
          const existing = this.endpoints.get(id);
          if (!existing || !existing.connected) {
            changed = true;
            if (existing && !existing.connected) {
              this.reconnectCount += 1;
            }
            this.bindJzzInput(id, name);
          }
          this.endpoints.set(id, {
            id,
            name,
            shortName: name.slice(0, 18),
            direction: 'input',
            transport: classifyTransport(name),
            connected: true,
            isVirtual: false,
            driver: 'jzz',
            lastSeenAt: now,
            lastMeasuredLatencyMs: existing?.lastMeasuredLatencyMs ?? 0,
          });
        }

        for (const out of outputs) {
          const name = String(out?.name || '').trim();
          if (!name || this.ownedVirtualPortNames.has(name.toLowerCase())) continue;
          const id = makeEndpointId('output', name);
          if (this.suppressedPortIds.has(id)) continue;
          seenIds.add(id);
          const existing = this.endpoints.get(id);
          if (!existing || !existing.connected) {
            changed = true;
            if (existing && !existing.connected) {
              this.reconnectCount += 1;
            }
            this.bindJzzOutput(id, name);
          }
          this.endpoints.set(id, {
            id,
            name,
            shortName: name.slice(0, 18),
            direction: 'output',
            transport: classifyTransport(name),
            connected: true,
            isVirtual: false,
            driver: 'jzz',
            lastSeenAt: now,
            lastMeasuredLatencyMs: existing?.lastMeasuredLatencyMs ?? 0,
          });
        }
      } catch {
        // Keep polling cleanly on transient OS audio/MIDI bus changes
      }
    }

    // Keep user-created virtual loopback ports active unless suppressed
    for (const [id, vp] of this.virtualPorts.entries()) {
      if (this.suppressedPortIds.has(id)) continue;
      seenIds.add(id);
      this.endpoints.set(id, { ...vp, lastSeenAt: now });
    }

    // Silently mark disconnected endpoints offline and clean handles
    for (const [id, ep] of this.endpoints.entries()) {
      if (!seenIds.has(id) && ep.connected) {
        ep.connected = false;
        changed = true;
        try {
          this.openInputs.get(id)?.close();
        } catch {
          // ignore
        }
        this.openInputs.delete(id);
        try {
          this.openOutputs.get(id)?.close();
        } catch {
          // ignore
        }
        this.openOutputs.delete(id);
        this.emit('disconnect', ep);
      }
    }

    if (changed) {
      this.emit('ports', this.getStatus());
    }
    return Array.from(this.endpoints.values());
  }

  private bindJzzInput(id: string, name: string) {
    if (!this.jzzEngine) return;
    try {
      this.openInputs.get(id)?.close();
      const handle = this.jzzEngine.openMidiIn(name);
      handle.connect((msg) => {
        const bytes = Array.from(msg).filter(
          (b): b is number => typeof b === 'number' && Number.isInteger(b) && b >= 0 && b <= 255
        );
        if (bytes.length === 0) return;
        const packet: NativeMidiPacketEvent = {
          portId: id,
          portName: name,
          bytes,
          deltaTimeMs: 0,
          receivedAt: Date.now(),
        };
        this.emit('message', packet);
      });
      this.openInputs.set(id, {
        close: () => {
          try {
            handle.close();
          } catch {
            // ignore
          }
        },
      });
    } catch {
      // ignore busy device silently
    }
  }

  private bindJzzOutput(id: string, name: string) {
    if (!this.jzzEngine) return;
    try {
      this.openOutputs.get(id)?.close();
      const handle = this.jzzEngine.openMidiOut(name);
      this.openOutputs.set(id, {
        send: (bytes) => handle.send(bytes),
        close: () => {
          try {
            handle.close();
          } catch {
            // ignore
          }
        },
      });
    } catch {
      // ignore busy device silently
    }
  }

  /**
   * Queries Windows WinMM directly via `JZZ().refresh()` and `JZZ().info()` to verify
   * that newly spawned native virtual ports genuinely appear in the OS MIDI port list.
   * Never fabricates or caches simulated ports.
   */
  async verifyWinMmPortsViaJzz(
    expectedPortNames: string[],
    options?: { attempts?: number; delayMs?: number }
  ): Promise<{
    checked: boolean;
    jzzEngine: string;
    allVerified: boolean;
    foundInputs: string[];
    foundOutputs: string[];
    matchedPorts: Record<string, boolean>;
    error?: string;
  }> {
    const attempts = Math.max(1, options?.attempts ?? 3);
    const delayMs = Math.max(50, options?.delayMs ?? 250);

    const probeOnce = async () => {
      let engine = this.jzzEngine;
      if (!engine) {
        const modName = 'jzz';
        // eslint-disable-next-line @typescript-eslint/no-explicit-any
        const mod: any = await import(/* @vite-ignore */ modName);
        const JZZFactory = mod?.default || mod;
        if (typeof JZZFactory === 'function') {
          engine = await Promise.race<JzzRoot | null>([
            new Promise<JzzRoot | null>((resolve) => {
              try {
                const instance = JZZFactory({ sysex: true });
                if (instance && typeof instance.and === 'function') {
                  instance
                    .and(function (this: JzzRoot) {
                      resolve(this);
                    })
                    .or(() => resolve(null));
                } else {
                  resolve(instance || null);
                }
              } catch {
                resolve(null);
              }
            }),
            new Promise<null>((resolve) => setTimeout(() => resolve(null), 1500)),
          ]);
          if (engine && typeof engine.info === 'function') {
            this.jzzEngine = engine;
          }
        }
      }

      if (!engine || typeof engine.info !== 'function') {
        return {
          checked: true,
          jzzEngine: 'unavailable',
          allVerified: false,
          foundInputs: [] as string[],
          foundOutputs: [] as string[],
          matchedPorts: Object.fromEntries(expectedPortNames.map((n) => [n, false])),
          error: 'JZZ().info() returned no MIDI engine on this system.',
        };
      }

      if (typeof engine.refresh === 'function') {
        engine.refresh();
      }
      const info = engine.info();
      const engineName = String(info?.engine || 'unknown');
      const foundInputs = Array.isArray(info?.inputs)
        ? info.inputs.map((p) => String(p?.name || '').trim()).filter(Boolean)
        : [];
      const foundOutputs = Array.isArray(info?.outputs)
        ? info.outputs.map((p) => String(p?.name || '').trim()).filter(Boolean)
        : [];

      const allNamesLower = [...foundInputs, ...foundOutputs].map((n) => n.toLowerCase());
      const matchedPorts: Record<string, boolean> = {};
      for (const expected of expectedPortNames) {
        const target = expected.toLowerCase();
        matchedPorts[expected] = allNamesLower.some(
          (actual) => actual === target || actual.includes(target)
        );
      }

      const allVerified =
        expectedPortNames.length > 0 && expectedPortNames.every((name) => matchedPorts[name]);

      return {
        checked: true,
        jzzEngine: engineName,
        allVerified,
        foundInputs,
        foundOutputs,
        matchedPorts,
        error: allVerified
          ? undefined
          : `Expected [${expectedPortNames.join(', ')}] in JZZ().info() (engine: ${engineName}); found ${foundInputs.length} input(s) and ${foundOutputs.length} output(s).`,
      };
    };

    try {
      let lastResult = await probeOnce();
      for (let attempt = 1; attempt < attempts && !lastResult.allVerified; attempt += 1) {
        await new Promise((resolve) => setTimeout(resolve, delayMs));
        lastResult = await probeOnce();
      }
      return lastResult;
    } catch (err: unknown) {
      return {
        checked: true,
        jzzEngine: 'error',
        allVerified: false,
        foundInputs: [],
        foundOutputs: [],
        matchedPorts: Object.fromEntries(expectedPortNames.map((n) => [n, false])),
        error: err instanceof Error ? err.message : String(err),
      };
    }
  }

  /**
   * Register a native OS-level virtual MIDI port (e.g. spawned via koffi + teVirtualMIDI)
   * ONLY after both native pointer creation and WinMM verification succeed.
   */
  registerNativeVirtualEndpoint(
    options: {
      id: string;
      name: string;
      shortName?: string;
      direction: 'input' | 'output' | 'duplex';
    },
    sender?: (bytes: number[]) => boolean
  ): NativeMidiEndpoint {
    const endpoint: NativeMidiEndpoint = {
      id: options.id,
      name: options.name,
      shortName: options.shortName || options.name.slice(0, 18),
      direction: options.direction,
      transport: 'loopback',
      connected: true,
      isVirtual: true,
      driver: 'teVirtualMIDI',
      lastSeenAt: Date.now(),
      lastMeasuredLatencyMs: 0,
    };

    this.ownedVirtualPortNames.add(options.name.toLowerCase());
    this.virtualPorts.set(options.id, endpoint);
    this.endpoints.set(options.id, endpoint);

    if (sender && (options.direction === 'output' || options.direction === 'duplex')) {
      this.openOutputs.set(options.id, {
        send: (bytes) => {
          sender(bytes);
        },
        close: () => {},
      });
    }

    this.emit('ports', this.getStatus());
    return endpoint;
  }

  unregisterNativeVirtualEndpoint(id: string, name?: string): void {
    this.virtualPorts.delete(id);
    this.endpoints.delete(id);
    this.openOutputs.delete(id);
    this.openInputs.delete(id);
    if (name) {
      this.ownedVirtualPortNames.delete(name.toLowerCase());
    }
    this.emit('ports', this.getStatus());
  }

  /**
   * Create a virtual MIDI loopback port visible inside MIDI Director's routing matrix.
   */
  createVirtualLoopbackPort(name: string): NativeMidiEndpoint {
    const cleanName = name.trim().slice(0, 64) || `MIDI Director Bus ${this.virtualPorts.size + 1}`;
    const id = `virtual-${cleanName.toLowerCase().replace(/[^a-z0-9]+/g, '-').slice(0, 40)}-${Date.now().toString(36)}`;

    const endpoint: NativeMidiEndpoint = {
      id,
      name: cleanName,
      shortName: cleanName.slice(0, 18),
      direction: 'duplex',
      transport: 'loopback',
      connected: true,
      isVirtual: true,
      driver: this.jzzEngine ? 'jzz' : 'virtual-bridge',
      lastSeenAt: Date.now(),
      lastMeasuredLatencyMs: 0,
    };

    this.virtualPorts.set(id, endpoint);
    this.endpoints.set(id, endpoint);
    this.emit('ports', this.getStatus());
    return endpoint;
  }

  /**
   * Send raw MIDI bytes to a native desktop output and return true measured execution latency (ms).
   */
  sendBytes(portId: string, bytes: number[]): { sent: boolean; measuredLatencyMs: number } {
    const start = performance.now();
    const out = this.openOutputs.get(portId);
    let sent = false;
    if (out) {
      try {
        out.send(bytes);
        sent = true;
      } catch {
        sent = false;
      }
    } else if (this.virtualPorts.has(portId)) {
      sent = true;
    }
    const measuredLatencyMs = Number(Math.max(0.05, performance.now() - start).toFixed(2));
    const ep = this.endpoints.get(portId);
    if (ep) {
      ep.lastMeasuredLatencyMs = measuredLatencyMs;
      ep.lastSeenAt = Date.now();
    }
    return { sent, measuredLatencyMs };
  }
}

export const desktopMidiBackend = new DesktopMidiBackend();
