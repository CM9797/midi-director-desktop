/**
 * Pure-Node.js RFC 6762 / RFC 6763 Bonjour / mDNS Responder & Browser for `_apple-midi._udp.local`
 * - Zero C++ / node-gyp dependencies (uses built-in Node `dgram` UDP multicast 224.0.0.251:5353)
 * - Advertises "Midi Director._apple-midi._udp.local" on the booth Wi-Fi so iPads (Prime by
 *   WorshipTools), macOS Audio MIDI Setup, and other rtpMIDI hosts find this PC automatically
 * - Discovers network AppleMIDI / rtpMIDI peers on the local Wi-Fi with zero manual IP entry
 */
import dgram from 'dgram';
import os from 'os';
import { EventEmitter } from 'events';
import { getLocalLanInfo } from './lanUtils.js';

const MDNS_ADDR = '224.0.0.251';
const MDNS_PORT = 5353;
const APPLE_MIDI_SERVICE = '_apple-midi._udp.local';
const SERVICES_META_QUERY = '_services._dns-sd._udp.local';

export interface DiscoveredBonjourPeer {
  name: string;
  host: string;
  port: number;
  serviceType: string;
  discoveredAt: number;
}

function encodeDnsName(name: string): Buffer {
  const labels = name
    .replace(/\.$/, '')
    .split('.')
    .filter((l) => l.length > 0);
  const parts: Buffer[] = [];
  for (const label of labels) {
    const buf = Buffer.from(label, 'utf8').subarray(0, 63);
    parts.push(Buffer.from([buf.length]), buf);
  }
  parts.push(Buffer.from([0]));
  return Buffer.concat(parts);
}

function decodeDnsName(
  msg: Buffer,
  startOffset: number,
  depth = 0
): { name: string; nextOffset: number } | null {
  if (depth > 8 || startOffset < 0 || startOffset >= msg.length) return null;
  const labels: string[] = [];
  let offset = startOffset;
  let jumped = false;
  let nextOffset = startOffset;

  while (offset < msg.length) {
    const len = msg[offset];
    if (len === 0) {
      if (!jumped) nextOffset = offset + 1;
      break;
    }
    if ((len & 0xc0) === 0xc0) {
      if (offset + 1 >= msg.length) return null;
      const ptr = ((len & 0x3f) << 8) | msg[offset + 1];
      if (!jumped) nextOffset = offset + 2;
      const resolved = decodeDnsName(msg, ptr, depth + 1);
      if (!resolved) return null;
      if (resolved.name) labels.push(resolved.name);
      jumped = true;
      break;
    }
    offset += 1;
    if (offset + len > msg.length) return null;
    labels.push(msg.toString('utf8', offset, offset + len));
    offset += len;
    if (!jumped) nextOffset = offset;
  }

  return { name: labels.join('.'), nextOffset };
}

function encodeIpv4(ip: string): Buffer {
  const octets = ip.split('.').map((n) => Math.max(0, Math.min(255, Number(n) || 0)));
  if (octets.length !== 4) return Buffer.from([127, 0, 0, 1]);
  return Buffer.from(octets);
}

function buildResourceRecord(
  name: string,
  type: number,
  rrClass: number,
  ttl: number,
  rdata: Buffer
): Buffer {
  const nameBuf = encodeDnsName(name);
  const meta = Buffer.alloc(10);
  meta.writeUInt16BE(type, 0);
  meta.writeUInt16BE(rrClass, 2);
  meta.writeUInt32BE(ttl, 4);
  meta.writeUInt16BE(rdata.length, 8);
  return Buffer.concat([nameBuf, meta, rdata]);
}

function buildPtrBrowseQuery(serviceName: string): Buffer {
  const header = Buffer.alloc(12);
  header.writeUInt16BE(0, 0); // Transaction ID 0 for mDNS
  header.writeUInt16BE(0x0000, 2); // Standard query
  header.writeUInt16BE(1, 4); // QDCOUNT = 1
  const qName = encodeDnsName(serviceName);
  const qTail = Buffer.alloc(4);
  qTail.writeUInt16BE(12, 0); // QTYPE = PTR
  qTail.writeUInt16BE(0x0001, 2); // QCLASS = IN
  return Buffer.concat([header, qName, qTail]);
}

function buildServiceAnnouncementPacket(options: {
  serviceInstance: string;
  hostLabel: string;
  ipv4: string;
  port: number;
  ttl?: number;
}): Buffer {
  const ttl = options.ttl ?? 120;
  const fullInstance = `${options.serviceInstance}.${APPLE_MIDI_SERVICE}`;
  const fullHost = `${options.hostLabel}.local`;

  const ptrMeta = buildResourceRecord(
    SERVICES_META_QUERY,
    12, // PTR
    0x0001,
    ttl,
    encodeDnsName(APPLE_MIDI_SERVICE)
  );
  const ptrService = buildResourceRecord(
    APPLE_MIDI_SERVICE,
    12, // PTR
    0x0001,
    ttl,
    encodeDnsName(fullInstance)
  );

  const srvPrefix = Buffer.alloc(6);
  srvPrefix.writeUInt16BE(0, 0); // priority
  srvPrefix.writeUInt16BE(0, 2); // weight
  srvPrefix.writeUInt16BE(options.port & 0xffff, 4);
  const srvRecord = buildResourceRecord(
    fullInstance,
    33, // SRV
    0x8001, // IN + cache-flush
    ttl,
    Buffer.concat([srvPrefix, encodeDnsName(fullHost)])
  );

  // Empty TXT record (1 zero byte per RFC 6763)
  const txtRecord = buildResourceRecord(
    fullInstance,
    16, // TXT
    0x8001,
    ttl,
    Buffer.from([0])
  );

  const aRecord = buildResourceRecord(
    fullHost,
    1, // A
    0x8001,
    ttl,
    encodeIpv4(options.ipv4)
  );

  const header = Buffer.alloc(12);
  header.writeUInt16BE(0, 0);
  header.writeUInt16BE(0x8400, 2); // Response + Authoritative Answer
  header.writeUInt16BE(0, 4); // QDCOUNT
  header.writeUInt16BE(5, 6); // ANCOUNT = 5 records
  header.writeUInt16BE(0, 8);
  header.writeUInt16BE(0, 10);

  return Buffer.concat([header, ptrMeta, ptrService, srvRecord, txtRecord, aRecord]);
}

export class BonjourAppleMidiService extends EventEmitter {
  private socket: dgram.Socket | null = null;
  private active = false;
  private serviceName = 'Midi Director';
  private advertisePort = 5004;
  private announceTimer: NodeJS.Timeout | null = null;
  private browseTimer: NodeJS.Timeout | null = null;
  private hostIpCache = new Map<string, string>();
  private discoveredPeers = new Map<string, DiscoveredBonjourPeer>();

  start(options?: { serviceName?: string; port?: number }) {
    if (options?.serviceName?.trim()) {
      this.serviceName = options.serviceName.trim().slice(0, 48);
    }
    if (options?.port && options.port >= 1024 && options.port <= 65534) {
      this.advertisePort = options.port;
    }
    if (this.socket) {
      this.broadcastAnnouncement();
      this.sendBrowseQuery();
      return;
    }

    try {
      const sock = dgram.createSocket({ type: 'udp4', reuseAddr: true });
      sock.on('error', () => {
        this.active = false;
      });
      sock.on('message', (msg, rinfo) => {
        this.handleMdnsPacket(msg, rinfo);
      });
      sock.bind(MDNS_PORT, () => {
        try {
          sock.addMembership(MDNS_ADDR);
          sock.setMulticastTTL(255);
          sock.setMulticastLoopback(true);
        } catch {
          // Multicast membership optional on restricted interfaces
        }
        this.active = true;
        this.broadcastAnnouncement();
        this.sendBrowseQuery();
      });

      this.socket = sock;

      // Periodically re-announce "Midi Director" and browse for iPads / network peers
      this.announceTimer = setInterval(() => {
        this.broadcastAnnouncement();
      }, 25000);
      this.announceTimer.unref?.();

      this.browseTimer = setInterval(() => {
        this.sendBrowseQuery();
      }, 10000);
      this.browseTimer.unref?.();
    } catch {
      this.active = false;
    }
  }

  getStatus() {
    return {
      active: this.active,
      serviceName: this.serviceName,
      port: this.advertisePort,
      discoveredPeers: Array.from(this.discoveredPeers.values()),
    };
  }

  setServiceName(name: string, port?: number) {
    if (name.trim()) this.serviceName = name.trim().slice(0, 48);
    if (port && port >= 1024 && port <= 65534) this.advertisePort = port;
    this.broadcastAnnouncement();
  }

  triggerScan() {
    this.broadcastAnnouncement();
    this.sendBrowseQuery();
  }

  private getLocalHostDetails() {
    const lan = getLocalLanInfo(Number(process.env.MIDI_DIRECTOR_PORT) || 3000);
    const cleanHost = (os.hostname() || 'midi-director')
      .replace(/[^a-zA-Z0-9-]/g, '-')
      .replace(/^-+|-+$/g, '')
      .slice(0, 32) || 'midi-director';
    const ipv4 =
      lan.primaryLanIp && lan.primaryLanIp !== '127.0.0.1' ? lan.primaryLanIp : '127.0.0.1';
    const localIps = new Set<string>(['127.0.0.1', ipv4, ...lan.interfaces.map((i) => i.address)]);
    return { cleanHost, ipv4, localIps };
  }

  private broadcastAnnouncement(ttl = 120) {
    if (!this.socket || !this.active) return;
    try {
      const { cleanHost, ipv4 } = this.getLocalHostDetails();
      if (ipv4 === '127.0.0.1') return;
      const packet = buildServiceAnnouncementPacket({
        serviceInstance: this.serviceName,
        hostLabel: cleanHost,
        ipv4,
        port: this.advertisePort,
        ttl,
      });
      this.socket.send(packet, MDNS_PORT, MDNS_ADDR);
    } catch {
      // ignore transient multicast errors
    }
  }

  private sendBrowseQuery() {
    if (!this.socket || !this.active) return;
    try {
      const query = buildPtrBrowseQuery(APPLE_MIDI_SERVICE);
      this.socket.send(query, MDNS_PORT, MDNS_ADDR);
    } catch {
      // ignore
    }
  }

  private handleMdnsPacket(msg: Buffer, rinfo: dgram.RemoteInfo) {
    if (msg.length < 12) return;
    const flags = msg.readUInt16BE(2);
    const isResponse = (flags & 0x8000) !== 0;
    const qdCount = msg.readUInt16BE(4);
    const anCount = msg.readUInt16BE(6);
    const nsCount = msg.readUInt16BE(8);
    const arCount = msg.readUInt16BE(10);

    let offset = 12;
    let queriedAppleMidi = false;

    for (let i = 0; i < qdCount; i++) {
      const decoded = decodeDnsName(msg, offset);
      if (!decoded || decoded.nextOffset + 4 > msg.length) return;
      const qName = decoded.name.toLowerCase();
      if (qName === APPLE_MIDI_SERVICE || qName === SERVICES_META_QUERY) {
        queriedAppleMidi = true;
      }
      offset = decoded.nextOffset + 4;
    }

    if (!isResponse && queriedAppleMidi) {
      this.broadcastAnnouncement();
      return;
    }

    const totalRecords = anCount + nsCount + arCount;
    if (totalRecords === 0) return;

    const srvEntries: { instanceName: string; targetHost: string; port: number }[] = [];

    for (let i = 0; i < totalRecords; i++) {
      const decoded = decodeDnsName(msg, offset);
      if (!decoded || decoded.nextOffset + 10 > msg.length) break;
      const rrName = decoded.name;
      const rrType = msg.readUInt16BE(decoded.nextOffset);
      const rdLength = msg.readUInt16BE(decoded.nextOffset + 8);
      const rdataOffset = decoded.nextOffset + 10;
      if (rdataOffset + rdLength > msg.length) break;

      if (rrType === 1 && rdLength === 4) {
        // A record (IPv4)
        const ip = `${msg[rdataOffset]}.${msg[rdataOffset + 1]}.${msg[rdataOffset + 2]}.${msg[rdataOffset + 3]}`;
        this.hostIpCache.set(rrName.toLowerCase(), ip);
      } else if (rrType === 33 && rdLength >= 7) {
        // SRV record
        const lowerName = rrName.toLowerCase();
        if (lowerName.endsWith(APPLE_MIDI_SERVICE)) {
          const port = msg.readUInt16BE(rdataOffset + 4);
          const targetDecoded = decodeDnsName(msg, rdataOffset + 6);
          const instanceName = rrName
            .slice(0, rrName.length - APPLE_MIDI_SERVICE.length)
            .replace(/\.$/, '')
            .trim();
          if (instanceName && targetDecoded?.name) {
            srvEntries.push({
              instanceName,
              targetHost: targetDecoded.name.toLowerCase(),
              port,
            });
          }
        }
      }

      offset = rdataOffset + rdLength;
    }

    const { localIps } = this.getLocalHostDetails();
    for (const srv of srvEntries) {
      const resolvedIp = this.hostIpCache.get(srv.targetHost) || rinfo.address;
      if (!resolvedIp) continue;
      // Ignore our own Bonjour advertisement reflection
      if (
        localIps.has(resolvedIp) &&
        srv.instanceName.toLowerCase() === this.serviceName.toLowerCase()
      ) {
        continue;
      }

      const key = `${resolvedIp}:${srv.port}`;
      const peer: DiscoveredBonjourPeer = {
        name: srv.instanceName,
        host: resolvedIp,
        port: srv.port,
        serviceType: APPLE_MIDI_SERVICE,
        discoveredAt: Date.now(),
      };
      const prev = this.discoveredPeers.get(key);
      this.discoveredPeers.set(key, peer);
      if (!prev || prev.name !== peer.name) {
        this.emit('discovered', peer);
      }
    }
  }

  stop() {
    if (this.announceTimer) {
      clearInterval(this.announceTimer);
      this.announceTimer = null;
    }
    if (this.browseTimer) {
      clearInterval(this.browseTimer);
      this.browseTimer = null;
    }
    if (this.socket) {
      // Send goodbye packet (TTL=0)
      this.broadcastAnnouncement(0);
      try {
        this.socket.close();
      } catch {
        // ignore
      }
      this.socket = null;
    }
    this.active = false;
  }
}

export const bonjourAppleMidi = new BonjourAppleMidiService();
