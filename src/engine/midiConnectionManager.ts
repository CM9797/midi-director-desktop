import {
  ConnectionManagerEvent,
  ConnectionManagerEventKind,
  ConnectionManagerSnapshot,
  MidiPacketLog,
  MidiPort,
  PatchRoute,
  PortTransport,
  SavedRouteBlueprint,
} from '../types/midi';
import {
  decodeMidiBytes,
  detectRouteFeedbackLoop,
  doesMessagePassFilter,
  encodeMidiBytes,
  formatHexBytes,
  formatTimestampMs,
  getCanonicalDeviceKey,
  remapChannelBytes,
} from './midiCodec';

const STORAGE_KEY_ROUTE_BLUEPRINTS = 'midi_director_route_blueprints_v1';
const MAX_MANAGER_EVENTS = 60;
const ECHO_GUARD_WINDOW_MS = 16;

export interface BleGattCharacteristicLike {
  writeValueWithoutResponse?: (data: BufferSource) => Promise<void>;
  writeValue?: (data: BufferSource) => Promise<void>;
}

export interface RoutePacketDelivery {
  routeId: string;
  destinationId: string;
  bytes: number[];
  latencyMs: number;
  log: MidiPacketLog;
}

export interface RouteEvaluationResult {
  deliveries: RoutePacketDelivery[];
  blockedByLoopGuard: number;
  filteredOut: number;
}

export interface Cc123SeverResult {
  channelsSent: number[];
  bytesList: number[][];
  log: MidiPacketLog;
}

export interface HotPlugReconcileResult {
  ports: MidiPort[];
  routes: PatchRoute[];
  connectedNames: string[];
  disconnectedPorts: MidiPort[];
  restoredRoutes: PatchRoute[];
  changed: boolean;
}

/**
 * Centralized MIDI Connection Manager for MIDI Director.
 *
 * Responsibilities:
 * 1. Scans and enumerates all available hardware & virtual MIDI inputs/outputs on launch
 *    (Web MIDI API + native desktop OS MIDI backend) while respecting deleted-device exclusions.
 * 2. Listens for hot-plug connect/disconnect transitions and auto-restores saved routes
 *    by matching both port ID and canonical device fingerprint.
 * 3. Evaluates many-to-many routing with per-route channel remapping and message filtering
 *    (Note, CC, Program Change, Clock, SysEx/MSC) plus velocity scaling & sync delay.
 * 4. Prevents feedback loops when a device is routed to itself (same port OR paired IN->OUT
 *    of the same physical/virtual device OR multi-hop cycles) plus runtime echo suppression.
 * 5. Sends real All Notes Off (CC 123) messages whenever an active route is severed.
 */
export class MidiConnectionManager {
  private snapshot: ConnectionManagerSnapshot = {
    initialized: false,
    scanning: false,
    lastScanAt: null,
    hotPlugSupported: typeof navigator !== 'undefined' && 'requestMIDIAccess' in navigator,
    webMidiPermission:
      typeof navigator !== 'undefined' && 'requestMIDIAccess' in navigator
        ? 'idle'
        : 'unsupported',
    restoredRoutesCount: 0,
    blockedLoopsCount: 0,
    cc123SeverCount: 0,
    events: [],
  };

  private listeners = new Set<(snap: ConnectionManagerSnapshot) => void>();
  private blueprints: SavedRouteBlueprint[] = this.loadBlueprints();
  /** Short-window echo suppression map: `${deviceKey}::${hex}` -> timestampMs */
  private recentEchoMap = new Map<string, number>();
  /** Per-destination serialized FIFO merge queues for true Many-to-One merging */
  private destinationMergeQueues = new Map<
    string,
    { flushing: boolean; tasks: Array<() => void> }
  >();

  private enqueueMergedSend(destId: string, sendTask: () => void) {
    let queue = this.destinationMergeQueues.get(destId);
    if (!queue) {
      queue = { flushing: false, tasks: [] };
      this.destinationMergeQueues.set(destId, queue);
    }
    queue.tasks.push(sendTask);
    if (!queue.flushing) {
      queue.flushing = true;
      const drain = () => {
        const next = queue!.tasks.shift();
        if (next) {
          try {
            next();
          } catch {
            // keep draining remaining queued frames safely
          }
          if (queue!.tasks.length > 0) {
            queueMicrotask(drain);
          } else {
            queue!.flushing = false;
          }
        } else {
          queue!.flushing = false;
        }
      };
      drain();
    }
  }

  subscribe(listener: (snap: ConnectionManagerSnapshot) => void): () => void {
    this.listeners.add(listener);
    listener(this.snapshot);
    return () => {
      this.listeners.delete(listener);
    };
  }

  getSnapshot(): ConnectionManagerSnapshot {
    return this.snapshot;
  }

  private emit(patch?: Partial<ConnectionManagerSnapshot>) {
    if (patch) {
      this.snapshot = { ...this.snapshot, ...patch };
    }
    for (const listener of this.listeners) {
      listener(this.snapshot);
    }
  }

  recordEvent(
    kind: ConnectionManagerEventKind,
    title: string,
    detail: string,
    extra?: { deviceName?: string; channels?: number[] }
  ) {
    const now = Date.now();
    const evt: ConnectionManagerEvent = {
      id: `cm-${now}-${Math.random().toString(36).slice(2, 6)}`,
      timestamp: formatTimestampMs(new Date(now)),
      epochMs: now,
      kind,
      title,
      detail,
      deviceName: extra?.deviceName,
      channels: extra?.channels,
    };
    const nextEvents = [evt, ...this.snapshot.events].slice(0, MAX_MANAGER_EVENTS);
    this.emit({ events: nextEvents });
  }

  clearEvents() {
    this.emit({ events: [] });
  }

  markInitialized(permission: ConnectionManagerSnapshot['webMidiPermission']) {
    this.emit({
      initialized: true,
      scanning: false,
      lastScanAt: Date.now(),
      webMidiPermission: permission,
    });
  }

  setScanning(scanning: boolean) {
    this.emit({ scanning });
  }

  /**
   * Automatically scans available browser Web MIDI inputs/outputs on launch,
   * trying SysEx first and gracefully falling back to standard MIDI if SysEx is blocked.
   */
  async requestWebMidiAccess(): Promise<{
    access: MIDIAccess | null;
    permission: ConnectionManagerSnapshot['webMidiPermission'];
    sysexEnabled: boolean;
  }> {
    if (typeof navigator === 'undefined' || !('requestMIDIAccess' in navigator)) {
      this.markInitialized('unsupported');
      return { access: null, permission: 'unsupported', sysexEnabled: false };
    }

    this.setScanning(true);
    try {
      const access = await navigator.requestMIDIAccess({ sysex: true });
      this.markInitialized('granted');
      return { access, permission: 'granted', sysexEnabled: true };
    } catch {
      try {
        const access = await navigator.requestMIDIAccess({ sysex: false });
        this.markInitialized('granted');
        return { access, permission: 'granted', sysexEnabled: false };
      } catch {
        this.markInitialized('denied');
        return { access: null, permission: 'denied', sysexEnabled: false };
      }
    }
  }

  /**
   * Classifies a Web MIDI port's transport type from its OS driver name.
   */
  classifyWebMidiTransport(name: string): {
    transport: PortTransport;
    connector?: 'USB-MIDI' | '5-Pin DIN';
  } {
    const lower = name.toLowerCase();
    if (
      lower.includes('loopmidi') ||
      lower.includes('iac') ||
      lower.includes('virtual') ||
      lower.includes('midi director') ||
      lower.includes('thru')
    ) {
      return { transport: 'loopback' };
    }
    if (lower.includes('rtp') || lower.includes('network') || lower.includes('bonjour')) {
      return { transport: 'rtpmidi' };
    }
    if (lower.includes('ble') || lower.includes('bluetooth') || lower.includes('widi')) {
      return { transport: 'bluetooth' };
    }
    if (lower.includes('dante')) {
      return { transport: 'dante' };
    }
    if (lower.includes('ndi')) {
      return { transport: 'ndi' };
    }
    if (
      lower.includes('din') ||
      lower.includes('mio') ||
      lower.includes('um-one') ||
      lower.includes('2x2')
    ) {
      return { transport: 'hardware-din', connector: '5-Pin DIN' };
    }
    return { transport: 'hardware-usb', connector: 'USB-MIDI' };
  }

  /**
   * Builds normalized MidiPort records from live Web MIDI inputs/outputs,
   * skipping any port explicitly deleted by the user (suppressedIds).
   */
  enumerateWebMidiPorts(
    access: MIDIAccess,
    suppressedIds: Set<string>,
    onInputMessage: (portId: string, bytes: number[]) => void
  ): {
    ports: MidiPort[];
    inputsCount: number;
    outputsCount: number;
  } {
    const discovered: MidiPort[] = [];
    let inputsCount = 0;
    let outputsCount = 0;

    for (const inp of access.inputs.values()) {
      const portId = `webmidi-in-${inp.id}`;
      if (suppressedIds.has(portId)) {
        if (inp.onmidimessage) inp.onmidimessage = null;
        continue;
      }
      inputsCount += 1;
      inp.onmidimessage = (evt) => {
        if (evt.data && !suppressedIds.has(portId)) {
          onInputMessage(portId, Array.from(evt.data));
        }
      };

      const { transport, connector } = this.classifyWebMidiTransport(inp.name || '');
      const isVirtual = transport === 'loopback';
      discovered.push({
        id: portId,
        name: inp.name || 'MIDI Input',
        shortName: (inp.name || 'MIDI In').slice(0, 18),
        transport,
        direction: 'input',
        role: isVirtual
          ? `Virtual MIDI Input · ${inp.manufacturer || 'OS Loopback'}`
          : `Hardware MIDI Input · ${inp.manufacturer || 'Class Compliant'}`,
        hardwareConnector: connector,
        connected: inp.state === 'connected',
        muted: false,
        isWebMidiHardware: true,
        webMidiId: inp.id,
        latencyMs: connector === '5-Pin DIN' ? 0.8 : 0.4,
        packetsIn: 0,
        packetsOut: 0,
        lastActivityAt: 0,
      });
    }

    for (const out of access.outputs.values()) {
      const portId = `webmidi-out-${out.id}`;
      if (suppressedIds.has(portId)) continue;
      outputsCount += 1;

      const { transport, connector } = this.classifyWebMidiTransport(out.name || '');
      const isVirtual = transport === 'loopback';
      discovered.push({
        id: portId,
        name: out.name || 'MIDI Output',
        shortName: (out.name || 'MIDI Out').slice(0, 18),
        transport,
        direction: 'output',
        role: isVirtual
          ? `Virtual MIDI Output · ${out.manufacturer || 'OS Loopback'}`
          : `Hardware MIDI Output · ${out.manufacturer || 'Class Compliant'}`,
        hardwareConnector: connector,
        connected: out.state === 'connected',
        muted: false,
        isWebMidiHardware: true,
        webMidiId: out.id,
        latencyMs: connector === '5-Pin DIN' ? 0.8 : 0.4,
        packetsIn: 0,
        packetsOut: 0,
        lastActivityAt: 0,
      });
    }

    return { ports: discovered, inputsCount, outputsCount };
  }

  /**
   * Saves active route blueprints keyed by stable device identity so hot-plugging
   * a USB or virtual device back in automatically restores its saved routes.
   */
  syncSavedRouteBlueprints(ports: MidiPort[], routes: PatchRoute[]) {
    const portById = new Map(ports.map((p) => [p.id, p]));
    const nextBlueprints: SavedRouteBlueprint[] = [];

    for (const route of routes) {
      if (!route.enabled) continue;
      const src = portById.get(route.sourceId);
      const dst = portById.get(route.destinationId);
      if (!src || !dst) continue;
      nextBlueprints.push({
        routeId: route.id,
        sourceId: src.id,
        sourceDeviceKey: `${src.direction}::${getCanonicalDeviceKey(src)}`,
        sourceName: src.name,
        destinationId: dst.id,
        destinationDeviceKey: `${dst.direction}::${getCanonicalDeviceKey(dst)}`,
        destinationName: dst.name,
        filter: { ...route.filter },
        label: route.label,
      });
    }

    this.blueprints = nextBlueprints;
    try {
      localStorage.setItem(STORAGE_KEY_ROUTE_BLUEPRINTS, JSON.stringify(nextBlueprints));
    } catch {
      // ignore storage quota issues
    }
  }

  private loadBlueprints(): SavedRouteBlueprint[] {
    if (typeof window === 'undefined') return [];
    try {
      const raw = localStorage.getItem(STORAGE_KEY_ROUTE_BLUEPRINTS);
      if (!raw) return [];
      const parsed = JSON.parse(raw);
      return Array.isArray(parsed) ? (parsed as SavedRouteBlueprint[]) : [];
    } catch {
      return [];
    }
  }

  /**
   * Reconciles live scanned hardware/virtual ports against the active profile's ports and routes:
   * - Detects hot-plug connect & disconnect transitions
   * - Preserves existing port IDs and mute/packet stats
   * - Automatically restores saved routes when a hot-plugged device reconnects (even if the OS
   *   assigned a fresh hardware ID to the same device name/direction!)
   */
  reconcileHotPlugPorts(
    currentPorts: MidiPort[],
    currentRoutes: PatchRoute[],
    discoveredPorts: MidiPort[],
    scope: 'webmidi' | 'native',
    suppressedIds: Set<string>
  ): HotPlugReconcileResult {
    const isInScope = (p: MidiPort) =>
      scope === 'webmidi' ? Boolean(p.isWebMidiHardware) : Boolean(p.isNativeDesktopPort);

    const existingScoped = currentPorts.filter(isInScope);
    const nonScoped = currentPorts.filter((p) => !isInScope(p));
    const discoveredById = new Map(discoveredPorts.map((p) => [p.id, p]));
    const discoveredByKey = new Map(
      discoveredPorts.map((p) => [`${p.direction}::${getCanonicalDeviceKey(p)}`, p])
    );

    const nextScoped: MidiPort[] = [];
    const consumedDiscoveredIds = new Set<string>();
    const portIdRemap = new Map<string, string>();
    const connectedNames: string[] = [];
    const disconnectedPorts: MidiPort[] = [];
    let changed = false;

    // 1. Update existing in-scope ports (detect disconnect or hot-plug reconnect)
    for (const prev of existingScoped) {
      if (suppressedIds.has(prev.id) || (prev.nativePortId && suppressedIds.has(prev.nativePortId))) {
        changed = true;
        continue;
      }

      const exactMatch = discoveredById.get(prev.id);
      const keyMatch = !exactMatch
        ? discoveredByKey.get(`${prev.direction}::${getCanonicalDeviceKey(prev)}`)
        : undefined;
      const liveMatch = exactMatch || keyMatch;

      if (liveMatch && liveMatch.connected) {
        consumedDiscoveredIds.add(liveMatch.id);
        if (liveMatch.id !== prev.id) {
          portIdRemap.set(prev.id, liveMatch.id);
          changed = true;
        }
        if (!prev.connected) {
          connectedNames.push(liveMatch.name);
          changed = true;
        }
        nextScoped.push({
          ...prev,
          id: liveMatch.id,
          name: liveMatch.name,
          shortName: liveMatch.shortName,
          webMidiId: liveMatch.webMidiId ?? prev.webMidiId,
          nativePortId: liveMatch.nativePortId ?? prev.nativePortId,
          connected: true,
        });
      } else {
        // Device was unplugged / disappeared: keep port entry offline so its routes stay intact for hot-plug restore
        if (prev.connected) {
          disconnectedPorts.push(prev);
          changed = true;
        }
        nextScoped.push({ ...prev, connected: false });
      }
    }

    // 2. Append any newly connected non-suppressed ports
    for (const disc of discoveredPorts) {
      if (consumedDiscoveredIds.has(disc.id)) continue;
      if (suppressedIds.has(disc.id) || (disc.nativePortId && suppressedIds.has(disc.nativePortId))) {
        continue;
      }
      if (!disc.connected) continue;
      nextScoped.push(disc);
      connectedNames.push(disc.name);
      changed = true;
    }

    const mergedPorts = [...nonScoped, ...nextScoped];
    const mergedPortById = new Map(mergedPorts.map((p) => [p.id, p]));
    const mergedPortByKey = new Map(
      mergedPorts.map((p) => [`${p.direction}::${getCanonicalDeviceKey(p)}`, p])
    );

    // 3. Remap existing route references if OS assigned a new hardware port ID on hot-plug
    let nextRoutes = currentRoutes.map((r) => {
      const mappedSrc = portIdRemap.get(r.sourceId) ?? r.sourceId;
      const mappedDst = portIdRemap.get(r.destinationId) ?? r.destinationId;
      if (mappedSrc !== r.sourceId || mappedDst !== r.destinationId) {
        changed = true;
        return { ...r, sourceId: mappedSrc, destinationId: mappedDst };
      }
      return r;
    });

    // 4. Auto-restore saved route blueprints when matching endpoints reconnect
    const restoredRoutes: PatchRoute[] = [];
    if (connectedNames.length > 0 && this.blueprints.length > 0) {
      for (const bp of this.blueprints) {
        const srcPort =
          mergedPortById.get(bp.sourceId) || mergedPortByKey.get(bp.sourceDeviceKey);
        const dstPort =
          mergedPortById.get(bp.destinationId) || mergedPortByKey.get(bp.destinationDeviceKey);
        if (!srcPort || !dstPort || !srcPort.connected || !dstPort.connected) continue;
        if (
          suppressedIds.has(srcPort.id) ||
          suppressedIds.has(dstPort.id) ||
          detectRouteFeedbackLoop(srcPort.id, dstPort.id, nextRoutes, mergedPorts)
        ) {
          continue;
        }

        const existing = nextRoutes.find(
          (r) => r.sourceId === srcPort.id && r.destinationId === dstPort.id
        );
        if (!existing) {
          const restored: PatchRoute = {
            id: bp.routeId || `rt-restored-${Date.now()}-${Math.random().toString(36).slice(2, 5)}`,
            sourceId: srcPort.id,
            destinationId: dstPort.id,
            enabled: true,
            label: bp.label || `${srcPort.shortName} -> ${dstPort.shortName}`,
            filter: { ...bp.filter },
            packetCount: 0,
            lastTriggeredAt: 0,
            loopWarning: false,
          };
          nextRoutes = [...nextRoutes, restored];
          restoredRoutes.push(restored);
          changed = true;
        } else if (!existing.enabled) {
          const reactivated = { ...existing, enabled: true, loopWarning: false };
          nextRoutes = nextRoutes.map((r) => (r.id === existing.id ? reactivated : r));
          restoredRoutes.push(reactivated);
          changed = true;
        }
      }
    }

    // Record hot-plug telemetry events
    for (const name of connectedNames) {
      this.recordEvent(
        'hotplug-connect',
        'MIDI Device Connected',
        `"${name}" detected via ${scope === 'webmidi' ? 'Web MIDI hot-plug' : 'Native OS MIDI'}.`,
        { deviceName: name }
      );
    }
    for (const discPort of disconnectedPorts) {
      this.recordEvent(
        'hotplug-disconnect',
        'MIDI Device Disconnected',
        `"${discPort.name}" unplugged — routes held for hot-plug auto-restore.`,
        { deviceName: discPort.name }
      );
    }
    if (restoredRoutes.length > 0) {
      this.emit({
        restoredRoutesCount: this.snapshot.restoredRoutesCount + restoredRoutes.length,
      });
      this.recordEvent(
        'route-restored',
        `Auto-Restored ${restoredRoutes.length} Saved Route(s)`,
        restoredRoutes
          .map((r) => {
            const s = mergedPortById.get(r.sourceId)?.shortName || r.sourceId;
            const d = mergedPortById.get(r.destinationId)?.shortName || r.destinationId;
            return `${s} -> ${d}`;
          })
          .join(', ')
      );
    }

    return {
      ports: mergedPorts,
      routes: nextRoutes,
      connectedNames,
      disconnectedPorts,
      restoredRoutes,
      changed,
    };
  }

  /**
   * Centralized feedback-loop guard: checks direct self-routing, same physical/virtual
   * device IN -> OUT routing, and multi-hop cycles across connected devices.
   */
  checkFeedbackLoop(
    sourceId: string,
    destinationId: string,
    routes: PatchRoute[],
    ports: MidiPort[],
    recordIfBlocked = true
  ): { blocked: boolean; reason: string } {
    const portById = new Map(ports.map((p) => [p.id, p]));
    const src = portById.get(sourceId);
    const dst = portById.get(destinationId);

    if (sourceId === destinationId) {
      const reason = `Direct self-route blocked: "${src?.name || sourceId}" cannot route to itself.`;
      if (recordIfBlocked) this.recordLoopBlock(reason, src?.name);
      return { blocked: true, reason };
    }

    if (src && dst && getCanonicalDeviceKey(src) === getCanonicalDeviceKey(dst)) {
      const reason = `Device self-loop blocked: "${src.name}" input cannot feed back into its own output "${dst.name}".`;
      if (recordIfBlocked) this.recordLoopBlock(reason, src.name);
      return { blocked: true, reason };
    }

    if (detectRouteFeedbackLoop(sourceId, destinationId, routes, ports)) {
      const reason = `Transitive feedback cycle blocked: routing "${src?.shortName || sourceId}" -> "${dst?.shortName || destinationId}" completes a MIDI loop.`;
      if (recordIfBlocked) this.recordLoopBlock(reason, src?.name);
      return { blocked: true, reason };
    }

    return { blocked: false, reason: '' };
  }

  private recordLoopBlock(reason: string, deviceName?: string) {
    this.emit({ blockedLoopsCount: this.snapshot.blockedLoopsCount + 1 });
    this.recordEvent('loop-blocked', 'Feedback Loop Prevented', reason, { deviceName });
  }

  /**
   * Runtime echo guard: prevents a packet just sent out to a device from
   * bouncing straight back into the routing graph within 16ms.
   */
  isRuntimeEcho(sourcePort: MidiPort, rawBytes: number[]): boolean {
    const now = performance.now();
    const key = `${getCanonicalDeviceKey(sourcePort)}::${formatHexBytes(rawBytes)}`;
    const sentAt = this.recentEchoMap.get(key);
    if (sentAt !== undefined && now - sentAt < ECHO_GUARD_WINDOW_MS) {
      return true;
    }
    return false;
  }

  private markOutboundForEchoGuard(destPort: MidiPort, outBytes: number[]) {
    const now = performance.now();
    const key = `${getCanonicalDeviceKey(destPort)}::${formatHexBytes(outBytes)}`;
    this.recentEchoMap.set(key, now);
    if (this.recentEchoMap.size > 256) {
      for (const [k, ts] of this.recentEchoMap.entries()) {
        if (now - ts > ECHO_GUARD_WINDOW_MS * 4) {
          this.recentEchoMap.delete(k);
        }
      }
    }
  }

  /**
   * Low-level raw MIDI packet transmit across Web MIDI, Native Desktop OS, and BLE MIDI.
   */
  sendRawToPort(
    destPort: MidiPort,
    bytes: number[],
    options: {
      midiAccess: MIDIAccess | null;
      bleCharacteristics: Map<string, BleGattCharacteristicLike>;
      delayMs?: number;
    }
  ): boolean {
    if (!destPort.connected) return false;
    this.markOutboundForEchoGuard(destPort, bytes);

    if (destPort.isWebMidiHardware && destPort.webMidiId && options.midiAccess) {
      const hwOut = options.midiAccess.outputs.get(destPort.webMidiId);
      if (hwOut) {
        try {
          hwOut.send(
            bytes,
            options.delayMs && options.delayMs > 0
              ? performance.now() + options.delayMs
              : undefined
          );
          return true;
        } catch {
          return false;
        }
      }
    }

    if (destPort.isNativeDesktopPort && destPort.nativePortId) {
      const portId = destPort.nativePortId;
      const dispatchNative = () => {
        const bridge =
          typeof window !== 'undefined'
            ? window.midiDirectorAPI || window.midiDirectorDesktop
            : undefined;
        if (bridge?.sendNativeMidi) {
          bridge.sendNativeMidi(portId, bytes).catch(() => {
            // non-blocking IPC send
          });
          return;
        }
        fetch('/api/midi/send', {
          method: 'POST',
          headers: { 'Content-Type': 'application/json' },
          body: JSON.stringify({ portId, bytes }),
        }).catch(() => {
          // non-blocking desktop send
        });
      };
      if (options.delayMs && options.delayMs > 0) {
        window.setTimeout(dispatchNative, options.delayMs);
      } else {
        dispatchNative();
      }
      return true;
    }

    const bleChar = options.bleCharacteristics.get(destPort.id);
    if (bleChar) {
      const writer = bleChar.writeValueWithoutResponse || bleChar.writeValue;
      if (writer) {
        const blePacket = new Uint8Array([0x80, 0x80, ...bytes]);
        writer.call(bleChar, blePacket).catch(() => {
          // ignore transient BLE errors
        });
        return true;
      }
    }

    return true;
  }

  /**
   * Many-to-many packet router with per-route channel remapping, message filtering
   * (Note, CC, PC, Clock, SysEx/MSC), velocity scaling, sync delay, and feedback guard.
   */
  evaluateAndDeliverRoutes(params: {
    sourcePort: MidiPort;
    ports: MidiPort[];
    routes: PatchRoute[];
    rawBytes: number[];
    effectiveType: ReturnType<typeof decodeMidiBytes>['type'];
    effectiveChannel: number | null;
    effectiveD1: number;
    effectiveD2: number;
    transformed: boolean;
    customSummary?: string;
    autoMuteLoopbackStorm: boolean;
    midiAccess: MIDIAccess | null;
    bleCharacteristics: Map<string, BleGattCharacteristicLike>;
  }): RouteEvaluationResult {
    const {
      sourcePort,
      ports,
      routes,
      rawBytes,
      effectiveType,
      effectiveChannel,
      effectiveD1,
      effectiveD2,
      transformed,
      customSummary,
      autoMuteLoopbackStorm,
      midiAccess,
      bleCharacteristics,
    } = params;

    const deliveries: RoutePacketDelivery[] = [];
    let blockedByLoopGuard = 0;
    let filteredOut = 0;

    if (this.isRuntimeEcho(sourcePort, rawBytes)) {
      return { deliveries, blockedByLoopGuard: 1, filteredOut: 0 };
    }

    const now = Date.now();
    const ts = formatTimestampMs(new Date(now));
    const portById = new Map(ports.map((p) => [p.id, p]));
    const outgoingRoutes = routes.filter((r) => r.enabled && r.sourceId === sourcePort.id);

    for (const route of outgoingRoutes) {
      const destPort = portById.get(route.destinationId);
      if (!destPort || !destPort.connected || destPort.muted) continue;

      // Always block direct self-loops (same port OR same physical/virtual device IN->OUT)
      if (
        route.sourceId === route.destinationId ||
        getCanonicalDeviceKey(sourcePort) === getCanonicalDeviceKey(destPort) ||
        (route.loopWarning && autoMuteLoopbackStorm)
      ) {
        blockedByLoopGuard += 1;
        continue;
      }

      // Per-route channel + message type filter (Note, CC, PC, Clock, SysEx)
      if (!doesMessagePassFilter(effectiveType, effectiveChannel, route.filter)) {
        filteredOut += 1;
        continue;
      }

      const hopStart = performance.now();
      const outChannel =
        route.filter.targetChannel === 'preserve'
          ? effectiveChannel ?? 1
          : route.filter.targetChannel;
      const scaledD2 =
        effectiveType === 'Note On'
          ? Math.max(1, Math.min(127, Math.round(effectiveD2 * route.filter.velocityScale)))
          : effectiveD2;

      const outBytes =
        effectiveType === 'MSC Cue' || effectiveType === 'SysEx' || effectiveType === 'Clock'
          ? rawBytes.slice()
          : transformed || route.filter.velocityScale !== 1
          ? encodeMidiBytes(effectiveType, outChannel, effectiveD1, scaledD2)
          : remapChannelBytes(rawBytes, route.filter.targetChannel);

      const outDecoded = decodeMidiBytes(outBytes);

      this.enqueueMergedSend(destPort.id, () => {
        this.sendRawToPort(destPort, outBytes, {
          midiAccess,
          bleCharacteristics,
          delayMs: route.filter.delayMs,
        });
      });

      const measuredHopMs = Number(
        Math.max(0.05, performance.now() - hopStart + route.filter.delayMs).toFixed(2)
      );

      deliveries.push({
        routeId: route.id,
        destinationId: destPort.id,
        bytes: outBytes,
        latencyMs: measuredHopMs,
        log: {
          id: `log-out-${now}-${route.id}-${Math.random().toString(36).slice(2, 6)}`,
          timestamp: ts,
          epochMs: now,
          direction: outgoingRoutes.length > 1 ? 'FAN' : 'OUT',
          sourcePortName: sourcePort.shortName,
          destinationPortName: destPort.shortName,
          channel: outDecoded.channel,
          type: outDecoded.type,
          summary: customSummary || outDecoded.summary,
          rawHex: outDecoded.rawHex,
          latencyMs: measuredHopMs,
          transformed:
            transformed ||
            route.filter.targetChannel !== 'preserve' ||
            route.filter.velocityScale !== 1,
        },
      });
    }

    return { deliveries, blockedByLoopGuard, filteredOut };
  }

  /**
   * Sends an All Notes Off (CC 123, value 0) message to a route's destination port
   * whenever that route is severed (toggled off, muted, device deleted, or hot-plug unplugged).
   */
  sendAllNotesOffForRoute(
    route: PatchRoute,
    sourcePort: MidiPort | undefined,
    destPort: MidiPort | undefined,
    reason: string,
    options: {
      midiAccess: MIDIAccess | null;
      bleCharacteristics: Map<string, BleGattCharacteristicLike>;
    }
  ): Cc123SeverResult | null {
    if (!destPort) return null;

    // Determine exact MIDI channels impacted by this route
    let channels: number[];
    if (route.filter.targetChannel !== 'preserve') {
      channels = [route.filter.targetChannel];
    } else if (route.filter.sourceChannel !== 'all') {
      channels = [route.filter.sourceChannel];
    } else {
      channels = Array.from({ length: 16 }, (_, idx) => idx + 1);
    }

    const bytesList: number[][] = [];
    for (const ch of channels) {
      const msg = [0xb0 | ((ch - 1) & 0x0f), 123, 0];
      bytesList.push(msg);
      if (destPort.connected) {
        this.sendRawToPort(destPort, msg, options);
      }
    }

    const now = Date.now();
    const ts = formatTimestampMs(new Date(now));
    const channelLabel =
      channels.length === 16 ? 'Ch 1–16' : `Ch ${channels.join(', ')}`;
    const firstHex = formatHexBytes(bytesList[0] || [0xb0, 123, 0]);

    const log: MidiPacketLog = {
      id: `cc123-sever-${now}-${route.id}-${Math.random().toString(36).slice(2, 6)}`,
      timestamp: ts,
      epochMs: now,
      direction: 'OUT',
      sourcePortName: sourcePort?.shortName || 'Connection Manager',
      destinationPortName: destPort.shortName,
      channel: channels.length === 1 ? channels[0] : null,
      type: 'Control Change',
      summary: `Route Severed (${reason}) · All Notes Off (CC 123) · ${channelLabel}`,
      rawHex: firstHex,
      latencyMs: destPort.latencyMs || 0.2,
    };

    this.emit({ cc123SeverCount: this.snapshot.cc123SeverCount + 1 });
    this.recordEvent(
      'route-severed-cc123',
      `All Notes Off (CC 123) -> ${destPort.shortName}`,
      `${reason} (${sourcePort?.shortName || 'Route'} -> ${destPort.shortName}) · Sent CC 123 on ${channelLabel}`,
      { deviceName: destPort.name, channels }
    );

    return { channelsSent: channels, bytesList, log };
  }
}

export const midiConnectionManager = new MidiConnectionManager();
