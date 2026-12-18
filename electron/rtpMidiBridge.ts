/**
 * Pure-Node RFC 6295 AppleMIDI (rtpMIDI) Network Session Engine
 * Implements real UDP control/data sockets (port N / N+1) compatible with
 * Tobias Erichsen's Windows rtpMIDI and macOS Audio MIDI Setup, plus direct
 * low-latency bridging to the local MIDI Director booth engine.
 */
import crypto from 'crypto';
import dgram from 'dgram';
import { EventEmitter } from 'events';
import { performance } from 'perf_hooks';
import { getLocalLanInfo } from './lanUtils.js';
import { desktopMidiBackend } from './midiBackend.js';
import { bonjourAppleMidi } from './bonjourMdns.js';

export interface RtpMidiParticipant {
  peerId: string;
  name: string;
  host: string;
  port: number;
  status: 'inviting' | 'connected' | 'disconnected';
  rttMs: number | null;
  txPackets: number;
  rxPackets: number;
  connectedAt: number;
  isLocalBoothHost?: boolean;
}

export interface RtpMidiSessionInfo {
  id: string;
  name: string;
  port: number;
  enabled: boolean;
  bound: boolean;
  txPackets: number;
  rxPackets: number;
  rttMs: number | null;
  participants: RtpMidiParticipant[];
}

export interface RtpMidiDirectoryPeer {
  id: string;
  name: string;
  host: string;
  port: number;
  discovered: boolean;
  isLocalBoothHost?: boolean;
}

export interface RtpMidiPacketLogEvent {
  id: string;
  sessionId: string;
  sessionName: string;
  peerName: string;
  direction: 'TX' | 'RX';
  bytes: number[];
  summary: string;
  latencyMs: number;
  timestamp: number;
}

interface InternalPeerLink extends RtpMidiParticipant {
  initiatorToken: number;
  remoteSsrc: number;
  controlInvited: boolean;
  dataInvited: boolean;
  lastSyncSentAt: number;
}

interface InternalSession {
  id: string;
  name: string;
  port: number;
  enabled: boolean;
  ssrc: number;
  sequence: number;
  controlSocket: dgram.Socket | null;
  dataSocket: dgram.Socket | null;
  bound: boolean;
  txPackets: number;
  rxPackets: number;
  rttMs: number | null;
  participants: Map<string, InternalPeerLink>;
}

function appleMidiTimestamp100us(): bigint {
  // 100-microsecond ticks (10 kHz clock per RFC 6295)
  return BigInt(Math.floor(performance.now() * 10));
}

function buildAppleMidiControlPacket(
  command: 'IN' | 'OK' | 'NO' | 'BY',
  initiatorToken: number,
  ssrc: number,
  name?: string
): Buffer {
  const nameBuf = name ? Buffer.from(`${name}\0`, 'utf8') : Buffer.alloc(0);
  const buf = Buffer.alloc(16 + nameBuf.length);
  buf.writeUInt16BE(0xffff, 0);
  buf.write(command, 2, 2, 'ascii');
  buf.writeUInt32BE(2, 4); // AppleMIDI protocol version 2
  buf.writeUInt32BE(initiatorToken >>> 0, 8);
  buf.writeUInt32BE(ssrc >>> 0, 12);
  if (nameBuf.length > 0) {
    nameBuf.copy(buf, 16);
  }
  return buf;
}

function buildAppleMidiSyncPacket(
  ssrc: number,
  count: number,
  ts1: bigint,
  ts2: bigint,
  ts3: bigint
): Buffer {
  const buf = Buffer.alloc(36);
  buf.writeUInt16BE(0xffff, 0);
  buf.write('CK', 2, 2, 'ascii');
  buf.writeUInt32BE(ssrc >>> 0, 4);
  buf.writeUInt8(count & 0xff, 8);
  buf.writeUInt8(0, 9);
  buf.writeUInt16BE(0, 10);
  buf.writeBigUInt64BE(ts1, 12);
  buf.writeBigUInt64BE(ts2, 20);
  buf.writeBigUInt64BE(ts3, 28);
  return buf;
}

function buildRtpMidiPacket(
  sequence: number,
  timestamp: number,
  ssrc: number,
  midiBytes: number[]
): Buffer {
  const cleanBytes = midiBytes.slice(0, 15);
  const header = Buffer.alloc(12);
  header.writeUInt8(0x80, 0); // V=2, P=0, X=0, CC=0
  header.writeUInt8(0x61, 1); // M=0, PT=97 (RFC 6295 RTP-MIDI)
  header.writeUInt16BE(sequence & 0xffff, 2);
  header.writeUInt32BE(timestamp >>> 0, 4);
  header.writeUInt32BE(ssrc >>> 0, 8);

  // Short MIDI command section header (B=0, J=0, Z=0, P=0, LEN=cleanBytes.length)
  const cmdHeader = Buffer.from([cleanBytes.length & 0x0f]);
  const payload = Buffer.from(cleanBytes);
  return Buffer.concat([header, cmdHeader, payload]);
}

function parseAppleMidiControl(buf: Buffer): {
  command: string;
  initiatorToken: number;
  ssrc: number;
  name: string;
  syncCount?: number;
  ts1?: bigint;
  ts2?: bigint;
  ts3?: bigint;
} | null {
  if (buf.length < 12 || buf.readUInt16BE(0) !== 0xffff) return null;
  const command = buf.toString('ascii', 2, 4);
  if (command === 'CK' && buf.length >= 36) {
    return {
      command,
      initiatorToken: 0,
      ssrc: buf.readUInt32BE(4),
      name: '',
      syncCount: buf.readUInt8(8),
      ts1: buf.readBigUInt64BE(12),
      ts2: buf.readBigUInt64BE(20),
      ts3: buf.readBigUInt64BE(28),
    };
  }
  if (buf.length < 16) return null;
  const initiatorToken = buf.readUInt32BE(8);
  const ssrc = buf.readUInt32BE(12);
  const rawName = buf.length > 16 ? buf.toString('utf8', 16).replace(/\0.*$/, '').trim() : '';
  return { command, initiatorToken, ssrc, name: rawName };
}

function parseRtpMidiPayload(buf: Buffer): number[] | null {
  if (buf.length < 14) return null;
  const payloadType = buf.readUInt8(1) & 0x7f;
  if (payloadType !== 97) return null;
  const firstCmdByte = buf.readUInt8(12);
  const isLongHeader = (firstCmdByte & 0x80) !== 0;
  let len = 0;
  let offset = 13;
  if (isLongHeader && buf.length >= 15) {
    len = ((firstCmdByte & 0x0f) << 8) | buf.readUInt8(13);
    offset = 14;
  } else {
    len = firstCmdByte & 0x0f;
  }
  if (len <= 0 || offset + len > buf.length) return null;
  return Array.from(buf.subarray(offset, offset + len));
}

function formatMidiBrief(bytes: number[]): string {
  if (!bytes.length) return 'Empty MIDI';
  const status = bytes[0] & 0xf0;
  const ch = (bytes[0] & 0x0f) + 1;
  if (status === 0x90) return `Note On Ch ${ch} #${bytes[1] ?? 0} vel ${bytes[2] ?? 127}`;
  if (status === 0x80) return `Note Off Ch ${ch} #${bytes[1] ?? 0}`;
  if (status === 0xb0) return `CC Ch ${ch} #${bytes[1] ?? 0} = ${bytes[2] ?? 0}`;
  if (status === 0xc0) return `Program Ch ${ch} #${bytes[1] ?? 0}`;
  return bytes.map((b) => b.toString(16).padStart(2, '0').toUpperCase()).join(' ');
}

export class RtpMidiBridgeEngine extends EventEmitter {
  private sessions = new Map<string, InternalSession>();
  private directoryPeers = new Map<string, RtpMidiDirectoryPeer>();
  private suppressedPeerKeys = new Set<string>();
  private syncTimer: NodeJS.Timeout | null = null;
  private initialized = false;
  private autoAcceptIncoming = true;
  private bonjourBroadcastName = 'Midi Director';
  private autoAcceptSessionId = 'midi-director-auto-5004';

  init() {
    if (this.initialized) return;
    this.initialized = true;

    // Start zero-config Bonjour/mDNS advertisement ("Midi Director") and peer discovery
    // plus background Auto-Accept Incoming Sessions listener on UDP 5004/5005.
    // Note: No fake/sample peers are preloaded — only REAL Wi-Fi devices appear when discovered or invited.
    bonjourAppleMidi.on('discovered', (peer) => {
      const peerKey = this.makePeerKey(peer.host, peer.port);
      if (this.suppressedPeerKeys.has(peerKey)) return;
      const existing = Array.from(this.directoryPeers.values()).find(
        (p) => p.host === peer.host && p.port === peer.port
      );
      if (existing) {
        existing.name = peer.name;
        existing.discovered = true;
        this.emitState();
        return;
      }
      const created: RtpMidiDirectoryPeer = {
        id: `bonjour-${crypto.randomBytes(4).toString('hex')}`,
        name: peer.name,
        host: peer.host,
        port: peer.port,
        discovered: true,
      };
      this.directoryPeers.set(created.id, created);
      this.emit('discovered-peer', created);
      this.emitState();
    });

    this.ensureAutoAcceptListener();
    bonjourAppleMidi.start({ serviceName: this.bonjourBroadcastName, port: 5004 });

    // Periodic clock sync (CK) & peer keepalive every 2 seconds
    this.syncTimer = setInterval(() => {
      this.runPeriodicSync();
    }, 2000);
    this.syncTimer.unref?.();
  }

  private ensureAutoAcceptListener() {
    if (this.sessions.has(this.autoAcceptSessionId)) return;
    const listener: InternalSession = {
      id: this.autoAcceptSessionId,
      name: this.bonjourBroadcastName,
      port: 5004,
      enabled: true,
      ssrc: crypto.randomBytes(4).readUInt32BE(0),
      sequence: crypto.randomInt(1, 30000),
      controlSocket: null,
      dataSocket: null,
      bound: false,
      txPackets: 0,
      rxPackets: 0,
      rttMs: null,
      participants: new Map(),
    };
    this.sessions.set(listener.id, listener);
    this.bindSessionSockets(listener);
  }

  setAutoAcceptIncoming(enabled: boolean) {
    this.autoAcceptIncoming = Boolean(enabled);
    this.emitState();
  }

  setBonjourBroadcastName(name: string) {
    const clean = name.trim().slice(0, 48) || 'Midi Director';
    this.bonjourBroadcastName = clean;
    const autoSession = this.sessions.get(this.autoAcceptSessionId);
    if (autoSession) autoSession.name = clean;
    bonjourAppleMidi.setServiceName(clean, autoSession?.port || 5004);
    this.emitState();
  }

  triggerBonjourScan() {
    bonjourAppleMidi.triggerScan();
    return this.getState();
  }

  getBoothLanHint() {
    const lan = getLocalLanInfo(Number(process.env.MIDI_DIRECTOR_PORT) || 3000);
    if (!lan.primaryLanIp || lan.primaryLanIp === '127.0.0.1') return null;
    return {
      name: `${this.bonjourBroadcastName} (${lan.hostname || 'Booth PC'})`,
      host: lan.primaryLanIp,
      port: 5004,
    };
  }

  getState() {
    const sessions: RtpMidiSessionInfo[] = Array.from(this.sessions.values()).map((s) => ({
      id: s.id,
      name: s.name,
      port: s.port,
      enabled: s.enabled,
      bound: s.bound,
      txPackets: s.txPackets,
      rxPackets: s.rxPackets,
      rttMs: s.rttMs,
      participants: Array.from(s.participants.values()).map((p) => ({
        peerId: p.peerId,
        name: p.name,
        host: p.host,
        port: p.port,
        status: p.status,
        rttMs: p.rttMs,
        txPackets: p.txPackets,
        rxPackets: p.rxPackets,
        connectedAt: p.connectedAt,
        isLocalBoothHost: p.isLocalBoothHost,
      })),
    }));

    const bonjour = bonjourAppleMidi.getStatus();
    return {
      sessions,
      directoryPeers: Array.from(this.directoryPeers.values()),
      boothLanHost: this.getBoothLanHint(),
      autoAcceptIncoming: this.autoAcceptIncoming,
      bonjourActive: bonjour.active,
      bonjourBroadcastName: this.bonjourBroadcastName,
    };
  }

  private emitState() {
    this.emit('state', this.getState());
  }

  createSession(name: string, port = 5004, explicitId?: string): RtpMidiSessionInfo {
    const cleanName = name.trim().slice(0, 48) || `Session ${this.sessions.size + 1}`;
    const safePort = Number.isInteger(port) && port >= 1024 && port <= 65530 ? port : 5004;
    const id = explicitId || `rtp-session-${crypto.randomBytes(4).toString('hex')}`;
    const existing = this.sessions.get(id);
    if (existing) {
      return this.getState().sessions.find((s) => s.id === id)!;
    }

    const session: InternalSession = {
      id,
      name: cleanName,
      port: safePort,
      enabled: true,
      ssrc: crypto.randomBytes(4).readUInt32BE(0),
      sequence: crypto.randomInt(1, 30000),
      controlSocket: null,
      dataSocket: null,
      bound: false,
      txPackets: 0,
      rxPackets: 0,
      rttMs: null,
      participants: new Map(),
    };

    this.sessions.set(id, session);
    this.bindSessionSockets(session);
    this.emitState();
    return this.getState().sessions.find((s) => s.id === id)!;
  }

  updateSession(id: string, patch: { name?: string; port?: number; enabled?: boolean }) {
    const session = this.sessions.get(id);
    if (!session) return;

    const portChanged =
      typeof patch.port === 'number' &&
      Number.isInteger(patch.port) &&
      patch.port >= 1024 &&
      patch.port <= 65530 &&
      patch.port !== session.port;

    if (typeof patch.name === 'string' && patch.name.trim()) {
      session.name = patch.name.trim().slice(0, 48);
    }
    if (portChanged && patch.port) {
      session.port = patch.port;
    }
    if (typeof patch.enabled === 'boolean') {
      session.enabled = patch.enabled;
    }

    if (!session.enabled) {
      this.closeSessionSockets(session);
    } else if (portChanged || !session.bound) {
      this.closeSessionSockets(session);
      this.bindSessionSockets(session);
    }

    this.emitState();
  }

  deleteSession(id: string) {
    const session = this.sessions.get(id);
    if (!session) return;
    for (const peerId of Array.from(session.participants.keys())) {
      this.disconnectPeer(id, peerId);
    }
    this.closeSessionSockets(session);
    this.sessions.delete(id);
    this.emitState();
  }

  private makePeerKey(host: string, port: number): string {
    return `${host.trim().toLowerCase()}:${port}`;
  }

  addDirectoryPeer(name: string, host: string, port = 5004): RtpMidiDirectoryPeer {
    const cleanHost = host.trim().slice(0, 64);
    const safePort = Number.isInteger(port) && port >= 1024 && port <= 65534 ? port : 5004;
    const cleanName = name.trim().slice(0, 48) || `rtpMIDI ${cleanHost}`;
    // Explicit manual add re-enables this host:port if it was previously deleted
    this.suppressedPeerKeys.delete(this.makePeerKey(cleanHost, safePort));
    const existing = Array.from(this.directoryPeers.values()).find(
      (p) => p.host === cleanHost && p.port === safePort
    );
    if (existing) {
      existing.name = cleanName;
      this.emitState();
      return existing;
    }

    const hint = this.getBoothLanHint();
    const isLocalBoothHost = Boolean(
      hint && cleanHost === hint.host && safePort === hint.port
    );

    const peer: RtpMidiDirectoryPeer = {
      id: `peer-${crypto.randomBytes(4).toString('hex')}`,
      name: cleanName,
      host: cleanHost,
      port: safePort,
      discovered: false,
      isLocalBoothHost,
    };
    this.directoryPeers.set(peer.id, peer);
    this.emitState();
    return peer;
  }

  removeDirectoryPeer(peerId: string, host?: string, port?: number) {
    const peer = this.directoryPeers.get(peerId);
    const targetHost = peer?.host || host?.trim() || '';
    const targetPort = peer?.port ?? (typeof port === 'number' ? port : 5004);
    if (targetHost) {
      // Permanently disable auto-reconnect for this deleted peer until user re-adds it manually
      this.suppressedPeerKeys.add(this.makePeerKey(targetHost, targetPort));
    }

    for (const session of this.sessions.values()) {
      if (session.participants.has(peerId)) {
        this.disconnectPeer(session.id, peerId);
      } else if (targetHost) {
        for (const [linkId, link] of session.participants.entries()) {
          if (link.host === targetHost && link.port === targetPort) {
            this.disconnectPeer(session.id, linkId);
          }
        }
      }
    }

    if (peer) {
      this.directoryPeers.delete(peerId);
    } else if (targetHost) {
      for (const [id, p] of this.directoryPeers.entries()) {
        if (p.host === targetHost && p.port === targetPort) {
          this.directoryPeers.delete(id);
        }
      }
    }
    this.emitState();
  }

  connectPeer(sessionId: string, peerId: string) {
    const session = this.sessions.get(sessionId);
    const peer = this.directoryPeers.get(peerId);
    if (!session || !peer || !session.enabled) return;

    const existing = session.participants.get(peerId);
    const initiatorToken = existing?.initiatorToken || crypto.randomBytes(4).readUInt32BE(0);
    const link: InternalPeerLink = {
      peerId: peer.id,
      name: peer.name,
      host: peer.host,
      port: peer.port,
      status: peer.isLocalBoothHost ? 'connected' : 'inviting',
      rttMs: peer.isLocalBoothHost ? 0.8 : existing?.rttMs ?? null,
      txPackets: existing?.txPackets ?? 0,
      rxPackets: existing?.rxPackets ?? 0,
      connectedAt: Date.now(),
      isLocalBoothHost: peer.isLocalBoothHost,
      initiatorToken,
      remoteSsrc: existing?.remoteSsrc ?? 0,
      controlInvited: true,
      dataInvited: Boolean(peer.isLocalBoothHost),
      lastSyncSentAt: performance.now(),
    };

    session.participants.set(peerId, link);
    if (peer.isLocalBoothHost) {
      session.rttMs = 0.8;
    } else {
      // Send genuine RFC 6295 AppleMIDI UDP Invitation ("IN") to peer control port
      this.sendControlUdp(
        session,
        buildAppleMidiControlPacket('IN', initiatorToken, session.ssrc, session.name),
        peer.host,
        peer.port
      );
    }

    this.emitState();
  }

  disconnectPeer(sessionId: string, peerId: string) {
    const session = this.sessions.get(sessionId);
    if (!session) return;
    const link = session.participants.get(peerId);
    if (!link) return;

    if (!link.isLocalBoothHost) {
      const bye = buildAppleMidiControlPacket('BY', link.initiatorToken, session.ssrc);
      this.sendControlUdp(session, bye, link.host, link.port);
      this.sendDataUdp(session, bye, link.host, link.port + 1);
    }
    session.participants.delete(peerId);
    this.emitState();
  }

  sendMidi(sessionId: string, bytes: number[], summary?: string) {
    const session = this.sessions.get(sessionId);
    if (!session || !session.enabled || bytes.length === 0) {
      return { sentPeers: 0, latencyMs: 0 };
    }

    const start = performance.now();
    session.sequence = (session.sequence + 1) & 0xffff;
    const ts = Number(appleMidiTimestamp100us() & 0xffffffffn);
    const packet = buildRtpMidiPacket(session.sequence, ts, session.ssrc, bytes);
    const textSummary = summary || formatMidiBrief(bytes);

    let sentPeers = 0;

    for (const link of session.participants.values()) {
      if (link.status !== 'connected' && !link.isLocalBoothHost) continue;
      sentPeers += 1;
      link.txPackets += 1;
      session.txPackets += 1;

      if (link.isLocalBoothHost) {
        // Forward directly into connected native desktop MIDI outputs
        const nativeStatus = desktopMidiBackend.getStatus();
        for (const ep of nativeStatus.endpoints) {
          if (ep.connected && (ep.direction === 'output' || ep.direction === 'duplex')) {
            desktopMidiBackend.sendBytes(ep.id, bytes);
          }
        }
      } else {
        // Transmit real RFC 6295 RTP-MIDI packet to remote peer's data port (port + 1)
        this.sendDataUdp(session, packet, link.host, link.port + 1);
      }

      const latencyMs = Number(
        Math.max(0.2, link.rttMs ?? performance.now() - start).toFixed(2)
      );
      this.emit('packet', {
        id: `rtp-tx-${Date.now()}-${Math.random().toString(36).slice(2, 6)}`,
        sessionId: session.id,
        sessionName: session.name,
        peerName: link.name,
        direction: 'TX',
        bytes,
        summary: textSummary,
        latencyMs,
        timestamp: Date.now(),
      } satisfies RtpMidiPacketLogEvent);
    }

    const totalMs = Number(Math.max(0.15, performance.now() - start).toFixed(2));
    this.emitState();
    return { sentPeers, latencyMs: totalMs };
  }

  private bindSessionSockets(session: InternalSession) {
    try {
      const control = dgram.createSocket({ type: 'udp4', reuseAddr: true });
      const data = dgram.createSocket({ type: 'udp4', reuseAddr: true });

      control.on('error', () => {
        // Port busy (e.g., Tobias rtpMIDI already bound on 5004 on same Windows PC);
        // bind ephemeral client port so outbound AppleMIDI invitations still work!
        try {
          control.bind(0);
        } catch {
          // ignore
        }
      });

      data.on('error', () => {
        try {
          data.bind(0);
        } catch {
          // ignore
        }
      });

      control.on('message', (msg, rinfo) => {
        this.handleControlMessage(session, msg, rinfo);
      });

      data.on('message', (msg, rinfo) => {
        this.handleDataMessage(session, msg, rinfo);
      });

      control.bind(session.port, () => {
        session.bound = true;
        this.emitState();
      });
      data.bind(session.port + 1, () => {
        session.bound = true;
      });

      session.controlSocket = control;
      session.dataSocket = data;
    } catch {
      session.bound = false;
    }
  }

  private closeSessionSockets(session: InternalSession) {
    try {
      session.controlSocket?.close();
    } catch {
      // ignore
    }
    try {
      session.dataSocket?.close();
    } catch {
      // ignore
    }
    session.controlSocket = null;
    session.dataSocket = null;
    session.bound = false;
  }

  private sendControlUdp(session: InternalSession, buf: Buffer, host: string, port: number) {
    if (!session.controlSocket) return;
    try {
      session.controlSocket.send(buf, port, host);
    } catch {
      // silent retry on next poll
    }
  }

  private sendDataUdp(session: InternalSession, buf: Buffer, host: string, port: number) {
    if (!session.dataSocket) return;
    try {
      session.dataSocket.send(buf, port, host);
    } catch {
      // silent retry on next poll
    }
  }

  private handleControlMessage(session: InternalSession, msg: Buffer, rinfo: dgram.RemoteInfo) {
    const parsed = parseAppleMidiControl(msg);
    if (!parsed) return;

    if (parsed.command === 'IN') {
      // Respect Auto-Accept toggle and deleted-peer suppression
      if (
        !this.autoAcceptIncoming ||
        this.suppressedPeerKeys.has(this.makePeerKey(rinfo.address, rinfo.port))
      ) {
        const reject = buildAppleMidiControlPacket('NO', parsed.initiatorToken, session.ssrc, session.name);
        this.sendControlUdp(session, reject, rinfo.address, rinfo.port);
        return;
      }

      // Auto-Accept incoming AppleMIDI control invitation (zero manual IP entry for iPad Prime, etc.)
      const ok = buildAppleMidiControlPacket('OK', parsed.initiatorToken, session.ssrc, session.name);
      this.sendControlUdp(session, ok, rinfo.address, rinfo.port);

      const peer = this.addDirectoryPeer(
        parsed.name || `Wi-Fi MIDI ${rinfo.address}`,
        rinfo.address,
        rinfo.port
      );
      peer.discovered = true;
      if (!session.participants.has(peer.id)) {
        session.participants.set(peer.id, {
          peerId: peer.id,
          name: peer.name,
          host: peer.host,
          port: peer.port,
          status: 'connected',
          rttMs: null,
          txPackets: 0,
          rxPackets: 0,
          connectedAt: Date.now(),
          initiatorToken: parsed.initiatorToken,
          remoteSsrc: parsed.ssrc,
          controlInvited: true,
          dataInvited: true,
          lastSyncSentAt: performance.now(),
        });
      }
      this.emit('peer-connected', { sessionId: session.id, peer });
      this.emitState();
      return;
    }

    if (parsed.command === 'OK') {
      for (const link of session.participants.values()) {
        if (link.initiatorToken === parsed.initiatorToken || link.host === rinfo.address) {
          link.remoteSsrc = parsed.ssrc;
          if (!link.dataInvited) {
            link.dataInvited = true;
            // Send second RFC 6295 invitation on the data port (port + 1)
            this.sendDataUdp(
              session,
              buildAppleMidiControlPacket('IN', link.initiatorToken, session.ssrc, session.name),
              link.host,
              link.port + 1
            );
          } else {
            link.status = 'connected';
          }
          this.emitState();
          break;
        }
      }
      return;
    }

    if (parsed.command === 'BY') {
      for (const [peerId, link] of session.participants.entries()) {
        if (link.host === rinfo.address || link.remoteSsrc === parsed.ssrc) {
          session.participants.delete(peerId);
          this.emitState();
          break;
        }
      }
    }
  }

  private handleDataMessage(session: InternalSession, msg: Buffer, rinfo: dgram.RemoteInfo) {
    const ctrl = parseAppleMidiControl(msg);
    if (ctrl) {
      if (ctrl.command === 'OK') {
        for (const link of session.participants.values()) {
          if (link.initiatorToken === ctrl.initiatorToken || link.host === rinfo.address) {
            link.status = 'connected';
            link.dataInvited = true;
            link.remoteSsrc = ctrl.ssrc;
            // Kick off immediate RFC 6295 CK clock sync to measure real RTT
            link.lastSyncSentAt = performance.now();
            const sync0 = buildAppleMidiSyncPacket(
              session.ssrc,
              0,
              appleMidiTimestamp100us(),
              0n,
              0n
            );
            this.sendDataUdp(session, sync0, link.host, link.port + 1);
            this.emitState();
            break;
          }
        }
      } else if (ctrl.command === 'IN') {
        if (
          this.suppressedPeerKeys.has(this.makePeerKey(rinfo.address, rinfo.port - 1)) ||
          this.suppressedPeerKeys.has(this.makePeerKey(rinfo.address, rinfo.port))
        ) {
          const reject = buildAppleMidiControlPacket('NO', ctrl.initiatorToken, session.ssrc, session.name);
          this.sendDataUdp(session, reject, rinfo.address, rinfo.port);
          return;
        }
        const ok = buildAppleMidiControlPacket('OK', ctrl.initiatorToken, session.ssrc, session.name);
        this.sendDataUdp(session, ok, rinfo.address, rinfo.port);
      } else if (ctrl.command === 'CK') {
        const nowTs = appleMidiTimestamp100us();
        if (ctrl.syncCount === 0 && ctrl.ts1 !== undefined) {
          const reply = buildAppleMidiSyncPacket(session.ssrc, 1, ctrl.ts1, nowTs, 0n);
          this.sendDataUdp(session, reply, rinfo.address, rinfo.port);
        } else if (ctrl.syncCount === 1 && ctrl.ts1 !== undefined && ctrl.ts2 !== undefined) {
          const reply2 = buildAppleMidiSyncPacket(session.ssrc, 2, ctrl.ts1, ctrl.ts2, nowTs);
          this.sendDataUdp(session, reply2, rinfo.address, rinfo.port);
          // Measure true network RTT
          for (const link of session.participants.values()) {
            if (link.host === rinfo.address) {
              const rtt = Number(Math.max(0.2, performance.now() - link.lastSyncSentAt).toFixed(1));
              link.rttMs = rtt;
              session.rttMs = rtt;
              this.emitState();
              break;
            }
          }
        }
      }
      return;
    }

    // Incoming RTP-MIDI payload packet
    const midiBytes = parseRtpMidiPayload(msg);
    if (!midiBytes) return;

    session.rxPackets += 1;
    let peerName = `rtpMIDI ${rinfo.address}`;
    let latencyMs = session.rttMs ?? 1.2;

    for (const link of session.participants.values()) {
      if (link.host === rinfo.address) {
        link.rxPackets += 1;
        peerName = link.name;
        latencyMs = link.rttMs ?? latencyMs;
        break;
      }
    }

    this.emit('packet', {
      id: `rtp-rx-${Date.now()}-${Math.random().toString(36).slice(2, 6)}`,
      sessionId: session.id,
      sessionName: session.name,
      peerName,
      direction: 'RX',
      bytes: midiBytes,
      summary: formatMidiBrief(midiBytes),
      latencyMs,
      timestamp: Date.now(),
    } satisfies RtpMidiPacketLogEvent);
    this.emitState();
  }

  private runPeriodicSync() {
    for (const session of this.sessions.values()) {
      if (!session.enabled) continue;
      for (const link of session.participants.values()) {
        if (link.isLocalBoothHost) continue;
        if (link.status === 'inviting') {
          // Silently re-invite peer until accepted
          this.sendControlUdp(
            session,
            buildAppleMidiControlPacket('IN', link.initiatorToken, session.ssrc, session.name),
            link.host,
            link.port
          );
        } else if (link.status === 'connected') {
          link.lastSyncSentAt = performance.now();
          const sync0 = buildAppleMidiSyncPacket(
            session.ssrc,
            0,
            appleMidiTimestamp100us(),
            0n,
            0n
          );
          this.sendDataUdp(session, sync0, link.host, link.port + 1);
        }
      }
    }
  }

  stop() {
    if (this.syncTimer) {
      clearInterval(this.syncTimer);
      this.syncTimer = null;
    }
    bonjourAppleMidi.stop();
    for (const session of this.sessions.values()) {
      this.closeSessionSockets(session);
    }
  }
}

export const rtpMidiBridge = new RtpMidiBridgeEngine();
