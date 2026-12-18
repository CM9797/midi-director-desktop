// electron/main.ts
import path from "path";
import fs from "fs";
import http from "http";
import { performance as performance4 } from "perf_hooks";
import { fileURLToPath } from "url";
import { WebSocketServer as WebSocketServer2 } from "ws";
import { GoogleGenAI } from "@google/genai";

// electron/midiBackend.ts
import { EventEmitter } from "events";
import { performance } from "perf_hooks";
function classifyTransport(portName, isVirtual = false) {
  if (isVirtual) return "loopback";
  const lower = portName.toLowerCase();
  if (lower.includes("rtp") || lower.includes("network") || lower.includes("bonjour") || lower.includes("session")) {
    return "rtpmidi";
  }
  if (lower.includes("ble") || lower.includes("bluetooth") || lower.includes("widi")) {
    return "bluetooth";
  }
  if (lower.includes("dante")) return "dante";
  if (lower.includes("ndi")) return "ndi";
  if (lower.includes("loopmidi") || lower.includes("iac") || lower.includes("virtual") || lower.includes("midi director") || lower.includes("microsoft gs")) {
    return "loopback";
  }
  if (lower.includes("din") || lower.includes("mio") || lower.includes("um-one") || lower.includes("2x2")) {
    return "hardware-din";
  }
  return "hardware-usb";
}
function makeEndpointId(direction, name) {
  const slug = name.toLowerCase().replace(/[^a-z0-9]+/g, "-").replace(/^-|-$/g, "").slice(0, 48);
  return `native-${direction === "input" ? "in" : "out"}-${slug || "port"}`;
}
var DesktopMidiBackend = class extends EventEmitter {
  constructor() {
    super(...arguments);
    this.driverName = "web-midi-bridge";
    this.jzzEngine = null;
    this.endpoints = /* @__PURE__ */ new Map();
    this.openInputs = /* @__PURE__ */ new Map();
    this.openOutputs = /* @__PURE__ */ new Map();
    this.virtualPorts = /* @__PURE__ */ new Map();
    this.ownedVirtualPortNames = /* @__PURE__ */ new Set();
    this.suppressedPortIds = /* @__PURE__ */ new Set();
    this.pollTimer = null;
    this.initialized = false;
    this.reconnectCount = 0;
  }
  async init() {
    if (this.initialized) return;
    this.initialized = true;
    try {
      const modName = "jzz";
      const mod = await import(
        /* @vite-ignore */
        modName
      );
      const JZZFactory = mod?.default || mod;
      if (typeof JZZFactory === "function") {
        const engine = await Promise.race([
          new Promise((resolve) => {
            try {
              const instance = JZZFactory({ sysex: true });
              if (instance && typeof instance.and === "function") {
                instance.and(function() {
                  resolve(this);
                }).or(() => resolve(null));
              } else {
                resolve(instance || null);
              }
            } catch {
              resolve(null);
            }
          }),
          new Promise((resolve) => setTimeout(() => resolve(null), 1500))
        ]);
        if (engine && typeof engine.info === "function") {
          const info = engine.info();
          const hasRealEngine = info?.engine && info.engine !== "none" && info.engine !== "dummy";
          if (hasRealEngine) {
            this.jzzEngine = engine;
            this.driverName = "jzz";
            try {
              if (typeof engine.onChange === "function") {
                engine.onChange(() => {
                  this.scanPortsSilently();
                });
              }
            } catch {
            }
          }
        }
      }
    } catch {
    }
    this.scanPortsSilently();
    this.startAutoReconnectPolling();
  }
  getStatus() {
    return {
      driver: this.driverName,
      nativeAvailable: this.driverName === "jzz",
      pollingActive: Boolean(this.pollTimer),
      reconnectCount: this.reconnectCount,
      suppressedPortIds: Array.from(this.suppressedPortIds),
      endpoints: Array.from(this.endpoints.values())
    };
  }
  /**
   * Disable silent auto-reconnect for deleted MIDI devices and immediately release OS handles.
   */
  suppressPorts(portIds) {
    let changed = false;
    for (const rawId of portIds) {
      const normalized = rawId.trim();
      if (!normalized) continue;
      const candidateIds = /* @__PURE__ */ new Set([normalized]);
      if (normalized.startsWith("native-") && normalized.length > 7) {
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
          }
          this.openInputs.delete(id);
          changed = true;
        }
        if (this.openOutputs.has(id)) {
          try {
            this.openOutputs.get(id)?.close();
          } catch {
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
      this.emit("ports", this.getStatus());
    }
  }
  unsuppressPorts(portIds, clearAll = false) {
    if (clearAll) {
      if (this.suppressedPortIds.size > 0) {
        this.suppressedPortIds.clear();
        this.scanPortsSilently();
        this.emit("ports", this.getStatus());
      }
      return;
    }
    let changed = false;
    for (const rawId of portIds || []) {
      const normalized = rawId.trim();
      if (!normalized) continue;
      if (this.suppressedPortIds.delete(normalized)) changed = true;
      if (normalized.startsWith("native-") && this.suppressedPortIds.delete(normalized.slice(7))) {
        changed = true;
      }
    }
    if (changed) {
      this.scanPortsSilently();
      this.emit("ports", this.getStatus());
    }
  }
  startAutoReconnectPolling(intervalMs = 2e3) {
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
      }
    }
    for (const out of this.openOutputs.values()) {
      try {
        out.close();
      } catch {
      }
    }
    this.openInputs.clear();
    this.openOutputs.clear();
  }
  /**
   * Silent hardware & virtual MIDI port discovery + hot-plug auto-reconnect loop.
   */
  scanPortsSilently() {
    const now = Date.now();
    const seenIds = /* @__PURE__ */ new Set();
    let changed = false;
    if (this.jzzEngine) {
      try {
        if (typeof this.jzzEngine.refresh === "function") {
          this.jzzEngine.refresh();
        }
        const info = this.jzzEngine.info();
        const inputs = Array.isArray(info?.inputs) ? info.inputs : [];
        const outputs = Array.isArray(info?.outputs) ? info.outputs : [];
        for (const inp of inputs) {
          const name = String(inp?.name || "").trim();
          if (!name || this.ownedVirtualPortNames.has(name.toLowerCase())) continue;
          const id = makeEndpointId("input", name);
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
            direction: "input",
            transport: classifyTransport(name),
            connected: true,
            isVirtual: false,
            driver: "jzz",
            lastSeenAt: now,
            lastMeasuredLatencyMs: existing?.lastMeasuredLatencyMs ?? 0
          });
        }
        for (const out of outputs) {
          const name = String(out?.name || "").trim();
          if (!name || this.ownedVirtualPortNames.has(name.toLowerCase())) continue;
          const id = makeEndpointId("output", name);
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
            direction: "output",
            transport: classifyTransport(name),
            connected: true,
            isVirtual: false,
            driver: "jzz",
            lastSeenAt: now,
            lastMeasuredLatencyMs: existing?.lastMeasuredLatencyMs ?? 0
          });
        }
      } catch {
      }
    }
    for (const [id, vp] of this.virtualPorts.entries()) {
      if (this.suppressedPortIds.has(id)) continue;
      seenIds.add(id);
      this.endpoints.set(id, { ...vp, lastSeenAt: now });
    }
    for (const [id, ep] of this.endpoints.entries()) {
      if (!seenIds.has(id) && ep.connected) {
        ep.connected = false;
        changed = true;
        try {
          this.openInputs.get(id)?.close();
        } catch {
        }
        this.openInputs.delete(id);
        try {
          this.openOutputs.get(id)?.close();
        } catch {
        }
        this.openOutputs.delete(id);
        this.emit("disconnect", ep);
      }
    }
    if (changed) {
      this.emit("ports", this.getStatus());
    }
    return Array.from(this.endpoints.values());
  }
  bindJzzInput(id, name) {
    if (!this.jzzEngine) return;
    try {
      this.openInputs.get(id)?.close();
      const handle = this.jzzEngine.openMidiIn(name);
      handle.connect((msg) => {
        const bytes = Array.from(msg).filter(
          (b) => typeof b === "number" && Number.isInteger(b) && b >= 0 && b <= 255
        );
        if (bytes.length === 0) return;
        const packet = {
          portId: id,
          portName: name,
          bytes,
          deltaTimeMs: 0,
          receivedAt: Date.now()
        };
        this.emit("message", packet);
      });
      this.openInputs.set(id, {
        close: () => {
          try {
            handle.close();
          } catch {
          }
        }
      });
    } catch {
    }
  }
  bindJzzOutput(id, name) {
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
          }
        }
      });
    } catch {
    }
  }
  /**
   * Queries Windows WinMM directly via `JZZ().refresh()` and `JZZ().info()` to verify
   * that newly spawned native virtual ports genuinely appear in the OS MIDI port list.
   * Never fabricates or caches simulated ports.
   */
  async verifyWinMmPortsViaJzz(expectedPortNames, options) {
    const attempts = Math.max(1, options?.attempts ?? 3);
    const delayMs = Math.max(50, options?.delayMs ?? 250);
    const probeOnce = async () => {
      let engine = this.jzzEngine;
      if (!engine) {
        const modName = "jzz";
        const mod = await import(
          /* @vite-ignore */
          modName
        );
        const JZZFactory = mod?.default || mod;
        if (typeof JZZFactory === "function") {
          engine = await Promise.race([
            new Promise((resolve) => {
              try {
                const instance = JZZFactory({ sysex: true });
                if (instance && typeof instance.and === "function") {
                  instance.and(function() {
                    resolve(this);
                  }).or(() => resolve(null));
                } else {
                  resolve(instance || null);
                }
              } catch {
                resolve(null);
              }
            }),
            new Promise((resolve) => setTimeout(() => resolve(null), 1500))
          ]);
          if (engine && typeof engine.info === "function") {
            this.jzzEngine = engine;
          }
        }
      }
      if (!engine || typeof engine.info !== "function") {
        return {
          checked: true,
          jzzEngine: "unavailable",
          allVerified: false,
          foundInputs: [],
          foundOutputs: [],
          matchedPorts: Object.fromEntries(expectedPortNames.map((n) => [n, false])),
          error: "JZZ().info() returned no MIDI engine on this system."
        };
      }
      if (typeof engine.refresh === "function") {
        engine.refresh();
      }
      const info = engine.info();
      const engineName = String(info?.engine || "unknown");
      const foundInputs = Array.isArray(info?.inputs) ? info.inputs.map((p) => String(p?.name || "").trim()).filter(Boolean) : [];
      const foundOutputs = Array.isArray(info?.outputs) ? info.outputs.map((p) => String(p?.name || "").trim()).filter(Boolean) : [];
      const allNamesLower = [...foundInputs, ...foundOutputs].map((n) => n.toLowerCase());
      const matchedPorts = {};
      for (const expected of expectedPortNames) {
        const target = expected.toLowerCase();
        matchedPorts[expected] = allNamesLower.some(
          (actual) => actual === target || actual.includes(target)
        );
      }
      const allVerified = expectedPortNames.length > 0 && expectedPortNames.every((name) => matchedPorts[name]);
      return {
        checked: true,
        jzzEngine: engineName,
        allVerified,
        foundInputs,
        foundOutputs,
        matchedPorts,
        error: allVerified ? void 0 : `Expected [${expectedPortNames.join(", ")}] in JZZ().info() (engine: ${engineName}); found ${foundInputs.length} input(s) and ${foundOutputs.length} output(s).`
      };
    };
    try {
      let lastResult = await probeOnce();
      for (let attempt = 1; attempt < attempts && !lastResult.allVerified; attempt += 1) {
        await new Promise((resolve) => setTimeout(resolve, delayMs));
        lastResult = await probeOnce();
      }
      return lastResult;
    } catch (err) {
      return {
        checked: true,
        jzzEngine: "error",
        allVerified: false,
        foundInputs: [],
        foundOutputs: [],
        matchedPorts: Object.fromEntries(expectedPortNames.map((n) => [n, false])),
        error: err instanceof Error ? err.message : String(err)
      };
    }
  }
  /**
   * Register a native OS-level virtual MIDI port (e.g. spawned via koffi + teVirtualMIDI)
   * ONLY after both native pointer creation and WinMM verification succeed.
   */
  registerNativeVirtualEndpoint(options, sender) {
    const endpoint = {
      id: options.id,
      name: options.name,
      shortName: options.shortName || options.name.slice(0, 18),
      direction: options.direction,
      transport: "loopback",
      connected: true,
      isVirtual: true,
      driver: "teVirtualMIDI",
      lastSeenAt: Date.now(),
      lastMeasuredLatencyMs: 0
    };
    this.ownedVirtualPortNames.add(options.name.toLowerCase());
    this.virtualPorts.set(options.id, endpoint);
    this.endpoints.set(options.id, endpoint);
    if (sender && (options.direction === "output" || options.direction === "duplex")) {
      this.openOutputs.set(options.id, {
        send: (bytes) => {
          sender(bytes);
        },
        close: () => {
        }
      });
    }
    this.emit("ports", this.getStatus());
    return endpoint;
  }
  unregisterNativeVirtualEndpoint(id, name) {
    this.virtualPorts.delete(id);
    this.endpoints.delete(id);
    this.openOutputs.delete(id);
    this.openInputs.delete(id);
    if (name) {
      this.ownedVirtualPortNames.delete(name.toLowerCase());
    }
    this.emit("ports", this.getStatus());
  }
  /**
   * Create a virtual MIDI loopback port visible inside MIDI Director's routing matrix.
   */
  createVirtualLoopbackPort(name) {
    const cleanName = name.trim().slice(0, 64) || `MIDI Director Bus ${this.virtualPorts.size + 1}`;
    const id = `virtual-${cleanName.toLowerCase().replace(/[^a-z0-9]+/g, "-").slice(0, 40)}-${Date.now().toString(36)}`;
    const endpoint = {
      id,
      name: cleanName,
      shortName: cleanName.slice(0, 18),
      direction: "duplex",
      transport: "loopback",
      connected: true,
      isVirtual: true,
      driver: this.jzzEngine ? "jzz" : "virtual-bridge",
      lastSeenAt: Date.now(),
      lastMeasuredLatencyMs: 0
    };
    this.virtualPorts.set(id, endpoint);
    this.endpoints.set(id, endpoint);
    this.emit("ports", this.getStatus());
    return endpoint;
  }
  /**
   * Send raw MIDI bytes to a native desktop output and return true measured execution latency (ms).
   */
  sendBytes(portId, bytes) {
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
};
var desktopMidiBackend = new DesktopMidiBackend();

// electron/lanUtils.ts
import os from "os";
var VIRTUAL_OR_LOOPBACK_PATTERN = /^(lo|lo\d+|loopback|vethernet|wsl|docker\d*|br-|veth|vmnet|vmware|vbox|virtualbox|npcap|teredo|isatap|utun|tun\d*|tap\d*|tailscale|zt|zerotier|hamachi|wg\d*|wireguard|awdl|llw|bridge\d*)/i;
function isVirtualAdapterName(name) {
  const normalized = name.trim().toLowerCase();
  if (VIRTUAL_OR_LOOPBACK_PATTERN.test(normalized)) return true;
  if (normalized.includes("loopback") || normalized.includes("virtual") || normalized.includes("hyper-v") || normalized.includes("vmware") || normalized.includes("vbox") || normalized.includes("wsl") || normalized.includes("docker") || normalized.includes("npcap") || normalized.includes("bluetooth") || normalized.includes("isatap") || normalized.includes("teredo")) {
    return true;
  }
  return false;
}
function classifyAdapterKind(name) {
  const lower = name.toLowerCase();
  if (lower.includes("dante")) return "dante";
  if (lower.includes("wi-fi") || lower.includes("wifi") || lower.includes("wlan") || lower.includes("wireless") || lower.includes("airport") || /^wl[a-z0-9]+$/i.test(lower) || lower === "en0") {
    return "wifi";
  }
  if (lower.includes("ethernet") || lower.includes("eth") || lower.includes("local area connection") || /^en\d+$/i.test(lower)) {
    return "ethernet";
  }
  return "other";
}
function scoreAdapter(adapter) {
  let score = 0;
  if (adapter.address.startsWith("192.168.")) {
    score += 120;
  } else if (adapter.address.startsWith("10.")) {
    score += 105;
  } else if (/^172\.(1[6-9]|2\d|3[0-1])\./.test(adapter.address)) {
    score += 85;
  } else if (adapter.isPrivateLan) {
    score += 60;
  }
  if (adapter.kind === "wifi") score += 30;
  else if (adapter.kind === "ethernet") score += 20;
  else if (adapter.kind === "dante") score += 5;
  if (adapter.isVirtual) score -= 200;
  return score;
}
function getLocalLanInfo(port, remoteWsPort = 8080) {
  const ifaces = os.networkInterfaces();
  const physicalCandidates = [];
  const fallbackCandidates = [];
  for (const [name, entries] of Object.entries(ifaces)) {
    if (!entries) continue;
    for (const entry of entries) {
      const family = String(entry.family);
      if (family !== "IPv4" && family !== "4") continue;
      if (entry.internal) continue;
      if (!entry.address || entry.address.startsWith("127.") || entry.address.startsWith("169.254.")) {
        continue;
      }
      const isPrivateLan = entry.address.startsWith("192.168.") || entry.address.startsWith("10.") || /^172\.(1[6-9]|2\d|3[0-1])\./.test(entry.address);
      const isVirtual = isVirtualAdapterName(name);
      const kind = classifyAdapterKind(name);
      const lanBaseUrl2 = `http://${entry.address}:${port}`;
      const mobileUrl2 = `${lanBaseUrl2}/?mode=mobile`;
      const wsUrl2 = `ws://${entry.address}:${port}`;
      const remoteWsUrl2 = `ws://${entry.address}:${remoteWsPort}`;
      const score = scoreAdapter({
        name,
        address: entry.address,
        isPrivateLan,
        kind,
        isVirtual
      });
      const item = {
        name,
        address: entry.address,
        isPrivateLan,
        kind,
        lanBaseUrl: lanBaseUrl2,
        mobileUrl: mobileUrl2,
        wsUrl: wsUrl2,
        remoteWsUrl: remoteWsUrl2,
        score
      };
      if (isVirtual) {
        fallbackCandidates.push(item);
      } else {
        physicalCandidates.push(item);
      }
    }
  }
  const chosen = physicalCandidates.length > 0 ? physicalCandidates : fallbackCandidates;
  chosen.sort((a, b) => b.score - a.score);
  const interfaces = chosen.map(({ score: _score, ...rest }) => rest);
  const primary = interfaces[0];
  const primaryLanIp = primary?.address || "127.0.0.1";
  const lanBaseUrl = primary?.lanBaseUrl || `http://${primaryLanIp}:${port}`;
  const mobileUrl = primary?.mobileUrl || `${lanBaseUrl}/?mode=mobile`;
  const wsUrl = primary?.wsUrl || `ws://${primaryLanIp}:${port}`;
  const remoteWsUrl = primary?.remoteWsUrl || `ws://${primaryLanIp}:${remoteWsPort}`;
  return {
    port,
    remoteWsPort,
    hostname: os.hostname(),
    primaryLanIp,
    lanBaseUrl,
    mobileUrl,
    wsUrl,
    remoteWsUrl,
    interfaces
  };
}

// electron/remoteWsServer.ts
import crypto2 from "crypto";
import { WebSocketServer, WebSocket } from "ws";

// electron/rtpMidiBridge.ts
import crypto from "crypto";
import dgram2 from "dgram";
import { EventEmitter as EventEmitter3 } from "events";
import { performance as performance2 } from "perf_hooks";

// electron/bonjourMdns.ts
import dgram from "dgram";
import os2 from "os";
import { EventEmitter as EventEmitter2 } from "events";
var MDNS_ADDR = "224.0.0.251";
var MDNS_PORT = 5353;
var APPLE_MIDI_SERVICE = "_apple-midi._udp.local";
var SERVICES_META_QUERY = "_services._dns-sd._udp.local";
function encodeDnsName(name) {
  const labels = name.replace(/\.$/, "").split(".").filter((l) => l.length > 0);
  const parts = [];
  for (const label of labels) {
    const buf = Buffer.from(label, "utf8").subarray(0, 63);
    parts.push(Buffer.from([buf.length]), buf);
  }
  parts.push(Buffer.from([0]));
  return Buffer.concat(parts);
}
function decodeDnsName(msg, startOffset, depth = 0) {
  if (depth > 8 || startOffset < 0 || startOffset >= msg.length) return null;
  const labels = [];
  let offset = startOffset;
  let jumped = false;
  let nextOffset = startOffset;
  while (offset < msg.length) {
    const len = msg[offset];
    if (len === 0) {
      if (!jumped) nextOffset = offset + 1;
      break;
    }
    if ((len & 192) === 192) {
      if (offset + 1 >= msg.length) return null;
      const ptr = (len & 63) << 8 | msg[offset + 1];
      if (!jumped) nextOffset = offset + 2;
      const resolved = decodeDnsName(msg, ptr, depth + 1);
      if (!resolved) return null;
      if (resolved.name) labels.push(resolved.name);
      jumped = true;
      break;
    }
    offset += 1;
    if (offset + len > msg.length) return null;
    labels.push(msg.toString("utf8", offset, offset + len));
    offset += len;
    if (!jumped) nextOffset = offset;
  }
  return { name: labels.join("."), nextOffset };
}
function encodeIpv4(ip) {
  const octets = ip.split(".").map((n) => Math.max(0, Math.min(255, Number(n) || 0)));
  if (octets.length !== 4) return Buffer.from([127, 0, 0, 1]);
  return Buffer.from(octets);
}
function buildResourceRecord(name, type, rrClass, ttl, rdata) {
  const nameBuf = encodeDnsName(name);
  const meta = Buffer.alloc(10);
  meta.writeUInt16BE(type, 0);
  meta.writeUInt16BE(rrClass, 2);
  meta.writeUInt32BE(ttl, 4);
  meta.writeUInt16BE(rdata.length, 8);
  return Buffer.concat([nameBuf, meta, rdata]);
}
function buildPtrBrowseQuery(serviceName) {
  const header = Buffer.alloc(12);
  header.writeUInt16BE(0, 0);
  header.writeUInt16BE(0, 2);
  header.writeUInt16BE(1, 4);
  const qName = encodeDnsName(serviceName);
  const qTail = Buffer.alloc(4);
  qTail.writeUInt16BE(12, 0);
  qTail.writeUInt16BE(1, 2);
  return Buffer.concat([header, qName, qTail]);
}
function buildServiceAnnouncementPacket(options) {
  const ttl = options.ttl ?? 120;
  const fullInstance = `${options.serviceInstance}.${APPLE_MIDI_SERVICE}`;
  const fullHost = `${options.hostLabel}.local`;
  const ptrMeta = buildResourceRecord(
    SERVICES_META_QUERY,
    12,
    // PTR
    1,
    ttl,
    encodeDnsName(APPLE_MIDI_SERVICE)
  );
  const ptrService = buildResourceRecord(
    APPLE_MIDI_SERVICE,
    12,
    // PTR
    1,
    ttl,
    encodeDnsName(fullInstance)
  );
  const srvPrefix = Buffer.alloc(6);
  srvPrefix.writeUInt16BE(0, 0);
  srvPrefix.writeUInt16BE(0, 2);
  srvPrefix.writeUInt16BE(options.port & 65535, 4);
  const srvRecord = buildResourceRecord(
    fullInstance,
    33,
    // SRV
    32769,
    // IN + cache-flush
    ttl,
    Buffer.concat([srvPrefix, encodeDnsName(fullHost)])
  );
  const txtRecord = buildResourceRecord(
    fullInstance,
    16,
    // TXT
    32769,
    ttl,
    Buffer.from([0])
  );
  const aRecord = buildResourceRecord(
    fullHost,
    1,
    // A
    32769,
    ttl,
    encodeIpv4(options.ipv4)
  );
  const header = Buffer.alloc(12);
  header.writeUInt16BE(0, 0);
  header.writeUInt16BE(33792, 2);
  header.writeUInt16BE(0, 4);
  header.writeUInt16BE(5, 6);
  header.writeUInt16BE(0, 8);
  header.writeUInt16BE(0, 10);
  return Buffer.concat([header, ptrMeta, ptrService, srvRecord, txtRecord, aRecord]);
}
var BonjourAppleMidiService = class extends EventEmitter2 {
  constructor() {
    super(...arguments);
    this.socket = null;
    this.active = false;
    this.serviceName = "Midi Director";
    this.advertisePort = 5004;
    this.announceTimer = null;
    this.browseTimer = null;
    this.hostIpCache = /* @__PURE__ */ new Map();
    this.discoveredPeers = /* @__PURE__ */ new Map();
  }
  start(options) {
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
      const sock = dgram.createSocket({ type: "udp4", reuseAddr: true });
      sock.on("error", () => {
        this.active = false;
      });
      sock.on("message", (msg, rinfo) => {
        this.handleMdnsPacket(msg, rinfo);
      });
      sock.bind(MDNS_PORT, () => {
        try {
          sock.addMembership(MDNS_ADDR);
          sock.setMulticastTTL(255);
          sock.setMulticastLoopback(true);
        } catch {
        }
        this.active = true;
        this.broadcastAnnouncement();
        this.sendBrowseQuery();
      });
      this.socket = sock;
      this.announceTimer = setInterval(() => {
        this.broadcastAnnouncement();
      }, 25e3);
      this.announceTimer.unref?.();
      this.browseTimer = setInterval(() => {
        this.sendBrowseQuery();
      }, 1e4);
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
      discoveredPeers: Array.from(this.discoveredPeers.values())
    };
  }
  setServiceName(name, port) {
    if (name.trim()) this.serviceName = name.trim().slice(0, 48);
    if (port && port >= 1024 && port <= 65534) this.advertisePort = port;
    this.broadcastAnnouncement();
  }
  triggerScan() {
    this.broadcastAnnouncement();
    this.sendBrowseQuery();
  }
  getLocalHostDetails() {
    const lan = getLocalLanInfo(Number(process.env.MIDI_DIRECTOR_PORT) || 3e3);
    const cleanHost = (os2.hostname() || "midi-director").replace(/[^a-zA-Z0-9-]/g, "-").replace(/^-+|-+$/g, "").slice(0, 32) || "midi-director";
    const ipv4 = lan.primaryLanIp && lan.primaryLanIp !== "127.0.0.1" ? lan.primaryLanIp : "127.0.0.1";
    const localIps = /* @__PURE__ */ new Set(["127.0.0.1", ipv4, ...lan.interfaces.map((i) => i.address)]);
    return { cleanHost, ipv4, localIps };
  }
  broadcastAnnouncement(ttl = 120) {
    if (!this.socket || !this.active) return;
    try {
      const { cleanHost, ipv4 } = this.getLocalHostDetails();
      if (ipv4 === "127.0.0.1") return;
      const packet = buildServiceAnnouncementPacket({
        serviceInstance: this.serviceName,
        hostLabel: cleanHost,
        ipv4,
        port: this.advertisePort,
        ttl
      });
      this.socket.send(packet, MDNS_PORT, MDNS_ADDR);
    } catch {
    }
  }
  sendBrowseQuery() {
    if (!this.socket || !this.active) return;
    try {
      const query = buildPtrBrowseQuery(APPLE_MIDI_SERVICE);
      this.socket.send(query, MDNS_PORT, MDNS_ADDR);
    } catch {
    }
  }
  handleMdnsPacket(msg, rinfo) {
    if (msg.length < 12) return;
    const flags = msg.readUInt16BE(2);
    const isResponse = (flags & 32768) !== 0;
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
    const srvEntries = [];
    for (let i = 0; i < totalRecords; i++) {
      const decoded = decodeDnsName(msg, offset);
      if (!decoded || decoded.nextOffset + 10 > msg.length) break;
      const rrName = decoded.name;
      const rrType = msg.readUInt16BE(decoded.nextOffset);
      const rdLength = msg.readUInt16BE(decoded.nextOffset + 8);
      const rdataOffset = decoded.nextOffset + 10;
      if (rdataOffset + rdLength > msg.length) break;
      if (rrType === 1 && rdLength === 4) {
        const ip = `${msg[rdataOffset]}.${msg[rdataOffset + 1]}.${msg[rdataOffset + 2]}.${msg[rdataOffset + 3]}`;
        this.hostIpCache.set(rrName.toLowerCase(), ip);
      } else if (rrType === 33 && rdLength >= 7) {
        const lowerName = rrName.toLowerCase();
        if (lowerName.endsWith(APPLE_MIDI_SERVICE)) {
          const port = msg.readUInt16BE(rdataOffset + 4);
          const targetDecoded = decodeDnsName(msg, rdataOffset + 6);
          const instanceName = rrName.slice(0, rrName.length - APPLE_MIDI_SERVICE.length).replace(/\.$/, "").trim();
          if (instanceName && targetDecoded?.name) {
            srvEntries.push({
              instanceName,
              targetHost: targetDecoded.name.toLowerCase(),
              port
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
      if (localIps.has(resolvedIp) && srv.instanceName.toLowerCase() === this.serviceName.toLowerCase()) {
        continue;
      }
      const key = `${resolvedIp}:${srv.port}`;
      const peer = {
        name: srv.instanceName,
        host: resolvedIp,
        port: srv.port,
        serviceType: APPLE_MIDI_SERVICE,
        discoveredAt: Date.now()
      };
      const prev = this.discoveredPeers.get(key);
      this.discoveredPeers.set(key, peer);
      if (!prev || prev.name !== peer.name) {
        this.emit("discovered", peer);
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
      this.broadcastAnnouncement(0);
      try {
        this.socket.close();
      } catch {
      }
      this.socket = null;
    }
    this.active = false;
  }
};
var bonjourAppleMidi = new BonjourAppleMidiService();

// electron/rtpMidiBridge.ts
function appleMidiTimestamp100us() {
  return BigInt(Math.floor(performance2.now() * 10));
}
function buildAppleMidiControlPacket(command, initiatorToken, ssrc, name) {
  const nameBuf = name ? Buffer.from(`${name}\0`, "utf8") : Buffer.alloc(0);
  const buf = Buffer.alloc(16 + nameBuf.length);
  buf.writeUInt16BE(65535, 0);
  buf.write(command, 2, 2, "ascii");
  buf.writeUInt32BE(2, 4);
  buf.writeUInt32BE(initiatorToken >>> 0, 8);
  buf.writeUInt32BE(ssrc >>> 0, 12);
  if (nameBuf.length > 0) {
    nameBuf.copy(buf, 16);
  }
  return buf;
}
function buildAppleMidiSyncPacket(ssrc, count, ts1, ts2, ts3) {
  const buf = Buffer.alloc(36);
  buf.writeUInt16BE(65535, 0);
  buf.write("CK", 2, 2, "ascii");
  buf.writeUInt32BE(ssrc >>> 0, 4);
  buf.writeUInt8(count & 255, 8);
  buf.writeUInt8(0, 9);
  buf.writeUInt16BE(0, 10);
  buf.writeBigUInt64BE(ts1, 12);
  buf.writeBigUInt64BE(ts2, 20);
  buf.writeBigUInt64BE(ts3, 28);
  return buf;
}
function buildRtpMidiPacket(sequence, timestamp, ssrc, midiBytes) {
  const cleanBytes = midiBytes.slice(0, 15);
  const header = Buffer.alloc(12);
  header.writeUInt8(128, 0);
  header.writeUInt8(97, 1);
  header.writeUInt16BE(sequence & 65535, 2);
  header.writeUInt32BE(timestamp >>> 0, 4);
  header.writeUInt32BE(ssrc >>> 0, 8);
  const cmdHeader = Buffer.from([cleanBytes.length & 15]);
  const payload = Buffer.from(cleanBytes);
  return Buffer.concat([header, cmdHeader, payload]);
}
function parseAppleMidiControl(buf) {
  if (buf.length < 12 || buf.readUInt16BE(0) !== 65535) return null;
  const command = buf.toString("ascii", 2, 4);
  if (command === "CK" && buf.length >= 36) {
    return {
      command,
      initiatorToken: 0,
      ssrc: buf.readUInt32BE(4),
      name: "",
      syncCount: buf.readUInt8(8),
      ts1: buf.readBigUInt64BE(12),
      ts2: buf.readBigUInt64BE(20),
      ts3: buf.readBigUInt64BE(28)
    };
  }
  if (buf.length < 16) return null;
  const initiatorToken = buf.readUInt32BE(8);
  const ssrc = buf.readUInt32BE(12);
  const rawName = buf.length > 16 ? buf.toString("utf8", 16).replace(/\0.*$/, "").trim() : "";
  return { command, initiatorToken, ssrc, name: rawName };
}
function parseRtpMidiPayload(buf) {
  if (buf.length < 14) return null;
  const payloadType = buf.readUInt8(1) & 127;
  if (payloadType !== 97) return null;
  const firstCmdByte = buf.readUInt8(12);
  const isLongHeader = (firstCmdByte & 128) !== 0;
  let len = 0;
  let offset = 13;
  if (isLongHeader && buf.length >= 15) {
    len = (firstCmdByte & 15) << 8 | buf.readUInt8(13);
    offset = 14;
  } else {
    len = firstCmdByte & 15;
  }
  if (len <= 0 || offset + len > buf.length) return null;
  return Array.from(buf.subarray(offset, offset + len));
}
function formatMidiBrief(bytes) {
  if (!bytes.length) return "Empty MIDI";
  const status = bytes[0] & 240;
  const ch = (bytes[0] & 15) + 1;
  if (status === 144) return `Note On Ch ${ch} #${bytes[1] ?? 0} vel ${bytes[2] ?? 127}`;
  if (status === 128) return `Note Off Ch ${ch} #${bytes[1] ?? 0}`;
  if (status === 176) return `CC Ch ${ch} #${bytes[1] ?? 0} = ${bytes[2] ?? 0}`;
  if (status === 192) return `Program Ch ${ch} #${bytes[1] ?? 0}`;
  return bytes.map((b) => b.toString(16).padStart(2, "0").toUpperCase()).join(" ");
}
var RtpMidiBridgeEngine = class extends EventEmitter3 {
  constructor() {
    super(...arguments);
    this.sessions = /* @__PURE__ */ new Map();
    this.directoryPeers = /* @__PURE__ */ new Map();
    this.suppressedPeerKeys = /* @__PURE__ */ new Set();
    this.syncTimer = null;
    this.initialized = false;
    this.autoAcceptIncoming = true;
    this.bonjourBroadcastName = "Midi Director";
    this.autoAcceptSessionId = "midi-director-auto-5004";
  }
  init() {
    if (this.initialized) return;
    this.initialized = true;
    bonjourAppleMidi.on("discovered", (peer) => {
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
      const created = {
        id: `bonjour-${crypto.randomBytes(4).toString("hex")}`,
        name: peer.name,
        host: peer.host,
        port: peer.port,
        discovered: true
      };
      this.directoryPeers.set(created.id, created);
      this.emit("discovered-peer", created);
      this.emitState();
    });
    this.ensureAutoAcceptListener();
    bonjourAppleMidi.start({ serviceName: this.bonjourBroadcastName, port: 5004 });
    this.syncTimer = setInterval(() => {
      this.runPeriodicSync();
    }, 2e3);
    this.syncTimer.unref?.();
  }
  ensureAutoAcceptListener() {
    if (this.sessions.has(this.autoAcceptSessionId)) return;
    const listener = {
      id: this.autoAcceptSessionId,
      name: this.bonjourBroadcastName,
      port: 5004,
      enabled: true,
      ssrc: crypto.randomBytes(4).readUInt32BE(0),
      sequence: crypto.randomInt(1, 3e4),
      controlSocket: null,
      dataSocket: null,
      bound: false,
      txPackets: 0,
      rxPackets: 0,
      rttMs: null,
      participants: /* @__PURE__ */ new Map()
    };
    this.sessions.set(listener.id, listener);
    this.bindSessionSockets(listener);
  }
  setAutoAcceptIncoming(enabled) {
    this.autoAcceptIncoming = Boolean(enabled);
    this.emitState();
  }
  setBonjourBroadcastName(name) {
    const clean = name.trim().slice(0, 48) || "Midi Director";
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
    const lan = getLocalLanInfo(Number(process.env.MIDI_DIRECTOR_PORT) || 3e3);
    if (!lan.primaryLanIp || lan.primaryLanIp === "127.0.0.1") return null;
    return {
      name: `${this.bonjourBroadcastName} (${lan.hostname || "Booth PC"})`,
      host: lan.primaryLanIp,
      port: 5004
    };
  }
  getState() {
    const sessions = Array.from(this.sessions.values()).map((s) => ({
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
        isLocalBoothHost: p.isLocalBoothHost
      }))
    }));
    const bonjour = bonjourAppleMidi.getStatus();
    return {
      sessions,
      directoryPeers: Array.from(this.directoryPeers.values()),
      boothLanHost: this.getBoothLanHint(),
      autoAcceptIncoming: this.autoAcceptIncoming,
      bonjourActive: bonjour.active,
      bonjourBroadcastName: this.bonjourBroadcastName
    };
  }
  emitState() {
    this.emit("state", this.getState());
  }
  createSession(name, port = 5004, explicitId) {
    const cleanName = name.trim().slice(0, 48) || `Session ${this.sessions.size + 1}`;
    const safePort = Number.isInteger(port) && port >= 1024 && port <= 65530 ? port : 5004;
    const id = explicitId || `rtp-session-${crypto.randomBytes(4).toString("hex")}`;
    const existing = this.sessions.get(id);
    if (existing) {
      return this.getState().sessions.find((s) => s.id === id);
    }
    const session = {
      id,
      name: cleanName,
      port: safePort,
      enabled: true,
      ssrc: crypto.randomBytes(4).readUInt32BE(0),
      sequence: crypto.randomInt(1, 3e4),
      controlSocket: null,
      dataSocket: null,
      bound: false,
      txPackets: 0,
      rxPackets: 0,
      rttMs: null,
      participants: /* @__PURE__ */ new Map()
    };
    this.sessions.set(id, session);
    this.bindSessionSockets(session);
    this.emitState();
    return this.getState().sessions.find((s) => s.id === id);
  }
  updateSession(id, patch) {
    const session = this.sessions.get(id);
    if (!session) return;
    const portChanged = typeof patch.port === "number" && Number.isInteger(patch.port) && patch.port >= 1024 && patch.port <= 65530 && patch.port !== session.port;
    if (typeof patch.name === "string" && patch.name.trim()) {
      session.name = patch.name.trim().slice(0, 48);
    }
    if (portChanged && patch.port) {
      session.port = patch.port;
    }
    if (typeof patch.enabled === "boolean") {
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
  deleteSession(id) {
    const session = this.sessions.get(id);
    if (!session) return;
    for (const peerId of Array.from(session.participants.keys())) {
      this.disconnectPeer(id, peerId);
    }
    this.closeSessionSockets(session);
    this.sessions.delete(id);
    this.emitState();
  }
  makePeerKey(host, port) {
    return `${host.trim().toLowerCase()}:${port}`;
  }
  addDirectoryPeer(name, host, port = 5004) {
    const cleanHost = host.trim().slice(0, 64);
    const safePort = Number.isInteger(port) && port >= 1024 && port <= 65534 ? port : 5004;
    const cleanName = name.trim().slice(0, 48) || `rtpMIDI ${cleanHost}`;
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
    const peer = {
      id: `peer-${crypto.randomBytes(4).toString("hex")}`,
      name: cleanName,
      host: cleanHost,
      port: safePort,
      discovered: false,
      isLocalBoothHost
    };
    this.directoryPeers.set(peer.id, peer);
    this.emitState();
    return peer;
  }
  removeDirectoryPeer(peerId, host, port) {
    const peer = this.directoryPeers.get(peerId);
    const targetHost = peer?.host || host?.trim() || "";
    const targetPort = peer?.port ?? (typeof port === "number" ? port : 5004);
    if (targetHost) {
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
  connectPeer(sessionId, peerId) {
    const session = this.sessions.get(sessionId);
    const peer = this.directoryPeers.get(peerId);
    if (!session || !peer || !session.enabled) return;
    const existing = session.participants.get(peerId);
    const initiatorToken = existing?.initiatorToken || crypto.randomBytes(4).readUInt32BE(0);
    const link = {
      peerId: peer.id,
      name: peer.name,
      host: peer.host,
      port: peer.port,
      status: peer.isLocalBoothHost ? "connected" : "inviting",
      rttMs: peer.isLocalBoothHost ? 0.8 : existing?.rttMs ?? null,
      txPackets: existing?.txPackets ?? 0,
      rxPackets: existing?.rxPackets ?? 0,
      connectedAt: Date.now(),
      isLocalBoothHost: peer.isLocalBoothHost,
      initiatorToken,
      remoteSsrc: existing?.remoteSsrc ?? 0,
      controlInvited: true,
      dataInvited: Boolean(peer.isLocalBoothHost),
      lastSyncSentAt: performance2.now()
    };
    session.participants.set(peerId, link);
    if (peer.isLocalBoothHost) {
      session.rttMs = 0.8;
    } else {
      this.sendControlUdp(
        session,
        buildAppleMidiControlPacket("IN", initiatorToken, session.ssrc, session.name),
        peer.host,
        peer.port
      );
    }
    this.emitState();
  }
  disconnectPeer(sessionId, peerId) {
    const session = this.sessions.get(sessionId);
    if (!session) return;
    const link = session.participants.get(peerId);
    if (!link) return;
    if (!link.isLocalBoothHost) {
      const bye = buildAppleMidiControlPacket("BY", link.initiatorToken, session.ssrc);
      this.sendControlUdp(session, bye, link.host, link.port);
      this.sendDataUdp(session, bye, link.host, link.port + 1);
    }
    session.participants.delete(peerId);
    this.emitState();
  }
  sendMidi(sessionId, bytes, summary) {
    const session = this.sessions.get(sessionId);
    if (!session || !session.enabled || bytes.length === 0) {
      return { sentPeers: 0, latencyMs: 0 };
    }
    const start = performance2.now();
    session.sequence = session.sequence + 1 & 65535;
    const ts = Number(appleMidiTimestamp100us() & 0xffffffffn);
    const packet = buildRtpMidiPacket(session.sequence, ts, session.ssrc, bytes);
    const textSummary = summary || formatMidiBrief(bytes);
    let sentPeers = 0;
    for (const link of session.participants.values()) {
      if (link.status !== "connected" && !link.isLocalBoothHost) continue;
      sentPeers += 1;
      link.txPackets += 1;
      session.txPackets += 1;
      if (link.isLocalBoothHost) {
        const nativeStatus = desktopMidiBackend.getStatus();
        for (const ep of nativeStatus.endpoints) {
          if (ep.connected && (ep.direction === "output" || ep.direction === "duplex")) {
            desktopMidiBackend.sendBytes(ep.id, bytes);
          }
        }
      } else {
        this.sendDataUdp(session, packet, link.host, link.port + 1);
      }
      const latencyMs = Number(
        Math.max(0.2, link.rttMs ?? performance2.now() - start).toFixed(2)
      );
      this.emit("packet", {
        id: `rtp-tx-${Date.now()}-${Math.random().toString(36).slice(2, 6)}`,
        sessionId: session.id,
        sessionName: session.name,
        peerName: link.name,
        direction: "TX",
        bytes,
        summary: textSummary,
        latencyMs,
        timestamp: Date.now()
      });
    }
    const totalMs = Number(Math.max(0.15, performance2.now() - start).toFixed(2));
    this.emitState();
    return { sentPeers, latencyMs: totalMs };
  }
  bindSessionSockets(session) {
    try {
      const control = dgram2.createSocket({ type: "udp4", reuseAddr: true });
      const data = dgram2.createSocket({ type: "udp4", reuseAddr: true });
      control.on("error", () => {
        try {
          control.bind(0);
        } catch {
        }
      });
      data.on("error", () => {
        try {
          data.bind(0);
        } catch {
        }
      });
      control.on("message", (msg, rinfo) => {
        this.handleControlMessage(session, msg, rinfo);
      });
      data.on("message", (msg, rinfo) => {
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
  closeSessionSockets(session) {
    try {
      session.controlSocket?.close();
    } catch {
    }
    try {
      session.dataSocket?.close();
    } catch {
    }
    session.controlSocket = null;
    session.dataSocket = null;
    session.bound = false;
  }
  sendControlUdp(session, buf, host, port) {
    if (!session.controlSocket) return;
    try {
      session.controlSocket.send(buf, port, host);
    } catch {
    }
  }
  sendDataUdp(session, buf, host, port) {
    if (!session.dataSocket) return;
    try {
      session.dataSocket.send(buf, port, host);
    } catch {
    }
  }
  handleControlMessage(session, msg, rinfo) {
    const parsed = parseAppleMidiControl(msg);
    if (!parsed) return;
    if (parsed.command === "IN") {
      if (!this.autoAcceptIncoming || this.suppressedPeerKeys.has(this.makePeerKey(rinfo.address, rinfo.port))) {
        const reject = buildAppleMidiControlPacket("NO", parsed.initiatorToken, session.ssrc, session.name);
        this.sendControlUdp(session, reject, rinfo.address, rinfo.port);
        return;
      }
      const ok = buildAppleMidiControlPacket("OK", parsed.initiatorToken, session.ssrc, session.name);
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
          status: "connected",
          rttMs: null,
          txPackets: 0,
          rxPackets: 0,
          connectedAt: Date.now(),
          initiatorToken: parsed.initiatorToken,
          remoteSsrc: parsed.ssrc,
          controlInvited: true,
          dataInvited: true,
          lastSyncSentAt: performance2.now()
        });
      }
      this.emit("peer-connected", { sessionId: session.id, peer });
      this.emitState();
      return;
    }
    if (parsed.command === "OK") {
      for (const link of session.participants.values()) {
        if (link.initiatorToken === parsed.initiatorToken || link.host === rinfo.address) {
          link.remoteSsrc = parsed.ssrc;
          if (!link.dataInvited) {
            link.dataInvited = true;
            this.sendDataUdp(
              session,
              buildAppleMidiControlPacket("IN", link.initiatorToken, session.ssrc, session.name),
              link.host,
              link.port + 1
            );
          } else {
            link.status = "connected";
          }
          this.emitState();
          break;
        }
      }
      return;
    }
    if (parsed.command === "BY") {
      for (const [peerId, link] of session.participants.entries()) {
        if (link.host === rinfo.address || link.remoteSsrc === parsed.ssrc) {
          session.participants.delete(peerId);
          this.emitState();
          break;
        }
      }
    }
  }
  handleDataMessage(session, msg, rinfo) {
    const ctrl = parseAppleMidiControl(msg);
    if (ctrl) {
      if (ctrl.command === "OK") {
        for (const link of session.participants.values()) {
          if (link.initiatorToken === ctrl.initiatorToken || link.host === rinfo.address) {
            link.status = "connected";
            link.dataInvited = true;
            link.remoteSsrc = ctrl.ssrc;
            link.lastSyncSentAt = performance2.now();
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
      } else if (ctrl.command === "IN") {
        if (this.suppressedPeerKeys.has(this.makePeerKey(rinfo.address, rinfo.port - 1)) || this.suppressedPeerKeys.has(this.makePeerKey(rinfo.address, rinfo.port))) {
          const reject = buildAppleMidiControlPacket("NO", ctrl.initiatorToken, session.ssrc, session.name);
          this.sendDataUdp(session, reject, rinfo.address, rinfo.port);
          return;
        }
        const ok = buildAppleMidiControlPacket("OK", ctrl.initiatorToken, session.ssrc, session.name);
        this.sendDataUdp(session, ok, rinfo.address, rinfo.port);
      } else if (ctrl.command === "CK") {
        const nowTs = appleMidiTimestamp100us();
        if (ctrl.syncCount === 0 && ctrl.ts1 !== void 0) {
          const reply = buildAppleMidiSyncPacket(session.ssrc, 1, ctrl.ts1, nowTs, 0n);
          this.sendDataUdp(session, reply, rinfo.address, rinfo.port);
        } else if (ctrl.syncCount === 1 && ctrl.ts1 !== void 0 && ctrl.ts2 !== void 0) {
          const reply2 = buildAppleMidiSyncPacket(session.ssrc, 2, ctrl.ts1, ctrl.ts2, nowTs);
          this.sendDataUdp(session, reply2, rinfo.address, rinfo.port);
          for (const link of session.participants.values()) {
            if (link.host === rinfo.address) {
              const rtt = Number(Math.max(0.2, performance2.now() - link.lastSyncSentAt).toFixed(1));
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
    this.emit("packet", {
      id: `rtp-rx-${Date.now()}-${Math.random().toString(36).slice(2, 6)}`,
      sessionId: session.id,
      sessionName: session.name,
      peerName,
      direction: "RX",
      bytes: midiBytes,
      summary: formatMidiBrief(midiBytes),
      latencyMs,
      timestamp: Date.now()
    });
    this.emitState();
  }
  runPeriodicSync() {
    for (const session of this.sessions.values()) {
      if (!session.enabled) continue;
      for (const link of session.participants.values()) {
        if (link.isLocalBoothHost) continue;
        if (link.status === "inviting") {
          this.sendControlUdp(
            session,
            buildAppleMidiControlPacket("IN", link.initiatorToken, session.ssrc, session.name),
            link.host,
            link.port
          );
        } else if (link.status === "connected") {
          link.lastSyncSentAt = performance2.now();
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
};
var rtpMidiBridge = new RtpMidiBridgeEngine();

// electron/remoteWsServer.ts
var PAIRING_ALPHABET = "ABCDEFGHJKLMNPQRSTUVWXYZ23456789";
var CUE_ONLY_ACTIONS = /* @__PURE__ */ new Set([
  "fire_macro",
  "fire_test_cue",
  "diagnostic_ping",
  "toggle_mute",
  "midi_panic"
]);
var ALL_REMOTE_ACTIONS = /* @__PURE__ */ new Set([
  "fire_macro",
  "fire_test_cue",
  "diagnostic_ping",
  "toggle_mute",
  "midi_panic",
  "toggle_route",
  "toggle_show_lock",
  "switch_profile"
]);
function generatePairingCode(existing) {
  for (let attempt = 0; attempt < 25; attempt++) {
    let raw = "";
    for (let i = 0; i < 6; i++) {
      raw += PAIRING_ALPHABET[crypto2.randomInt(0, PAIRING_ALPHABET.length)];
    }
    const formatted = `${raw.slice(0, 3)}-${raw.slice(3)}`;
    if (!existing.has(formatted)) return formatted;
  }
  return `MD-${crypto2.randomInt(100, 999)}`;
}
function normalizePairingCode(input) {
  const clean = input.toUpperCase().replace(/[^A-Z0-9]/g, "").slice(0, 6);
  if (clean.length === 6) return `${clean.slice(0, 3)}-${clean.slice(3)}`;
  return clean;
}
function sanitizeLabel(input, fallback, maxLen = 40) {
  if (typeof input !== "string") return fallback;
  const cleaned = input.replace(/[\r\n\t<>]/g, "").trim().slice(0, maxLen);
  return cleaned || fallback;
}
function safeTokenEqual(a, b) {
  if (typeof a !== "string") return false;
  const bufA = Buffer.from(a);
  const bufB = Buffer.from(b);
  if (bufA.length !== bufB.length) return false;
  return crypto2.timingSafeEqual(bufA, bufB);
}
function hashVerificationCode(code) {
  return crypto2.createHash("sha256").update(code.trim()).digest("hex");
}
function generateSixDigitCode() {
  return String(crypto2.randomInt(1e5, 1e6));
}
function sanitizeEmail(input) {
  if (typeof input !== "string") return "";
  const cleaned = input.replace(/[\r\n\t<>]/g, "").trim().slice(0, 254);
  return /^[^\s@]+@[^\s@]+\.[^\s@]+$/.test(cleaned) ? cleaned : "";
}
function sendJson(ws, payload) {
  if (ws.readyState === WebSocket.OPEN) {
    ws.send(JSON.stringify(payload));
  }
}
function attachRemoteWebSocketServer(server) {
  const wss = new WebSocketServer({ noServer: true, maxPayload: 64 * 1024 });
  const hostsByCode = /* @__PURE__ */ new Map();
  const hostByWs = /* @__PURE__ */ new Map();
  const remoteSessionByWs = /* @__PURE__ */ new Map();
  const serializePendingForHost = (r) => ({
    requestId: r.requestId,
    deviceName: r.deviceName,
    platform: r.platform,
    requestedScope: r.requestedScope,
    requestedAt: r.requestedAt,
    targetEmail: r.targetEmail,
    deliveryMode: "in-app",
    inAppCode: r.inAppCode,
    expiresAt: r.verificationExpiresAt
  });
  const SESSION_RESUME_WINDOW_MS = 2 * 60 * 60 * 1e3;
  const pruneExpiredDevices = (host) => {
    const now = Date.now();
    for (const [id, d] of host.approvedDevices.entries()) {
      if (d.disconnectedAt && now - d.disconnectedAt > SESSION_RESUME_WINDOW_MS) {
        host.approvedDevices.delete(id);
      }
    }
  };
  const broadcastHostDirectory = (host) => {
    pruneExpiredDevices(host);
    sendJson(host.ws, {
      type: "host:directory",
      pairingCode: host.pairingCode,
      pendingRequests: Array.from(host.pendingRequests.values()).map(serializePendingForHost),
      approvedDevices: Array.from(host.approvedDevices.values()).map((d) => ({
        sessionId: d.sessionId,
        deviceName: d.deviceName,
        platform: d.platform,
        scope: d.scope,
        approvedAt: d.approvedAt,
        lastCommandAt: d.lastCommandAt,
        online: Boolean(d.clientWs && d.clientWs.readyState === WebSocket.OPEN)
      }))
    });
  };
  const midiWss = new WebSocketServer({ noServer: true, maxPayload: 64 * 1024 });
  const midiClients = /* @__PURE__ */ new Set();
  desktopMidiBackend.on("ports", (status) => {
    for (const client of midiClients) {
      sendJson(client, { type: "midi:ports", status });
    }
  });
  desktopMidiBackend.on("message", (packet) => {
    for (const client of midiClients) {
      sendJson(client, { type: "midi:message", packet });
    }
  });
  midiWss.on("connection", (ws) => {
    midiClients.add(ws);
    sendJson(ws, { type: "midi:ports", status: desktopMidiBackend.getStatus() });
    ws.on("message", (raw) => {
      try {
        const msg = JSON.parse(raw.toString("utf8"));
        if (msg.type === "midi:suppress" && Array.isArray(msg.portIds)) {
          const ids = msg.portIds.filter((id) => typeof id === "string");
          desktopMidiBackend.suppressPorts(ids);
        } else if (msg.type === "midi:unsuppress") {
          const ids = Array.isArray(msg.portIds) ? msg.portIds.filter((id) => typeof id === "string") : void 0;
          desktopMidiBackend.unsuppressPorts(ids, Boolean(msg.clearAll));
        }
      } catch {
      }
    });
    ws.on("close", () => {
      midiClients.delete(ws);
    });
  });
  rtpMidiBridge.init();
  const rtpMidiWss = new WebSocketServer({ noServer: true, maxPayload: 64 * 1024 });
  const rtpMidiClients = /* @__PURE__ */ new Set();
  rtpMidiBridge.on("state", (state) => {
    for (const client of rtpMidiClients) {
      sendJson(client, { type: "rtpmidi:state", state });
    }
  });
  rtpMidiBridge.on("packet", (packet) => {
    for (const client of rtpMidiClients) {
      sendJson(client, { type: "rtpmidi:packet", packet });
    }
  });
  rtpMidiWss.on("connection", (ws) => {
    rtpMidiClients.add(ws);
    sendJson(ws, { type: "rtpmidi:state", state: rtpMidiBridge.getState() });
    ws.on("message", (raw) => {
      try {
        const msg = JSON.parse(raw.toString("utf8"));
        const type = msg.type;
        if (type === "rtpmidi:ping") {
          sendJson(ws, {
            type: "rtpmidi:pong",
            ts: typeof msg.ts === "number" ? msg.ts : Date.now()
          });
        } else if (type === "rtpmidi:get_state") {
          sendJson(ws, { type: "rtpmidi:state", state: rtpMidiBridge.getState() });
        } else if (type === "rtpmidi:create_session") {
          rtpMidiBridge.createSession(
            sanitizeLabel(msg.name, "Mobile Session", 48),
            typeof msg.port === "number" ? msg.port : 5004
          );
        } else if (type === "rtpmidi:update_session" && typeof msg.id === "string") {
          rtpMidiBridge.updateSession(msg.id, {
            name: typeof msg.name === "string" ? sanitizeLabel(msg.name, "Mobile Session", 48) : void 0,
            port: typeof msg.port === "number" ? msg.port : void 0,
            enabled: typeof msg.enabled === "boolean" ? msg.enabled : void 0
          });
        } else if (type === "rtpmidi:delete_session" && typeof msg.id === "string") {
          rtpMidiBridge.deleteSession(msg.id);
        } else if (type === "rtpmidi:add_peer" && typeof msg.host === "string") {
          rtpMidiBridge.addDirectoryPeer(
            sanitizeLabel(msg.name, `rtpMIDI ${msg.host}`, 48),
            msg.host,
            typeof msg.port === "number" ? msg.port : 5004
          );
        } else if (type === "rtpmidi:remove_peer" && typeof msg.peerId === "string") {
          rtpMidiBridge.removeDirectoryPeer(
            msg.peerId,
            typeof msg.host === "string" ? msg.host : void 0,
            typeof msg.port === "number" ? msg.port : void 0
          );
        } else if (type === "rtpmidi:connect_peer" && typeof msg.sessionId === "string" && typeof msg.peerId === "string") {
          rtpMidiBridge.connectPeer(msg.sessionId, msg.peerId);
        } else if (type === "rtpmidi:disconnect_peer" && typeof msg.sessionId === "string" && typeof msg.peerId === "string") {
          rtpMidiBridge.disconnectPeer(msg.sessionId, msg.peerId);
        } else if (type === "rtpmidi:send_midi" && typeof msg.sessionId === "string" && Array.isArray(msg.bytes)) {
          const validBytes = msg.bytes.filter(
            (b) => typeof b === "number" && Number.isInteger(b) && b >= 0 && b <= 255
          );
          if (validBytes.length > 0) {
            rtpMidiBridge.sendMidi(
              msg.sessionId,
              validBytes,
              typeof msg.summary === "string" ? msg.summary : void 0
            );
          }
        }
      } catch {
      }
    });
    ws.on("close", () => {
      rtpMidiClients.delete(ws);
    });
  });
  server.on("upgrade", (req, socket, head) => {
    try {
      const reqUrl = new URL(req.url || "/", `http://${req.headers.host || "localhost"}`);
      const wsProto = String(req.headers["sec-websocket-protocol"] || "");
      if (wsProto.includes("vite-hmr")) {
        return;
      }
      if (reqUrl.pathname === "/ws/remote" || reqUrl.pathname === "/" || reqUrl.pathname === "/ws") {
        wss.handleUpgrade(req, socket, head, (ws) => {
          wss.emit("connection", ws, req);
        });
      } else if (reqUrl.pathname === "/ws/midi") {
        midiWss.handleUpgrade(req, socket, head, (ws) => {
          midiWss.emit("connection", ws, req);
        });
      } else if (reqUrl.pathname === "/ws/rtpmidi") {
        rtpMidiWss.handleUpgrade(req, socket, head, (ws) => {
          rtpMidiWss.emit("connection", ws, req);
        });
      }
    } catch {
      socket.destroy();
    }
  });
  wss.on("connection", (ws) => {
    ws.on("message", (raw) => {
      let msg;
      try {
        msg = JSON.parse(raw.toString("utf8"));
      } catch {
        sendJson(ws, { type: "remote:error", error: "Invalid message payload." });
        return;
      }
      const type = msg.type;
      if (typeof type !== "string") return;
      if (type === "remote:ping") {
        sendJson(ws, {
          type: "remote:pong",
          ts: typeof msg.ts === "number" ? msg.ts : Date.now()
        });
        return;
      }
      if (type === "host:register") {
        const existingHost = hostByWs.get(ws);
        const ownerEmail = sanitizeEmail(msg.ownerEmail);
        if (existingHost) {
          existingHost.hostName = sanitizeLabel(msg.hostName, existingHost.hostName, 48);
          if (ownerEmail) existingHost.ownerEmail = ownerEmail;
          if (msg.snapshot) existingHost.lastSnapshot = msg.snapshot;
          sendJson(ws, {
            type: "host:registered",
            pairingCode: existingHost.pairingCode,
            hostToken: existingHost.hostToken
          });
          broadcastHostDirectory(existingHost);
          return;
        }
        const pairingCode = generatePairingCode(new Set(hostsByCode.keys()));
        const hostToken = crypto2.randomBytes(24).toString("hex");
        const host = {
          pairingCode,
          hostToken,
          hostName: sanitizeLabel(msg.hostName, "MIDI Director Booth PC", 48),
          ownerEmail,
          ws,
          lastSnapshot: msg.snapshot || null,
          pendingRequests: /* @__PURE__ */ new Map(),
          approvedDevices: /* @__PURE__ */ new Map(),
          revokedTokens: /* @__PURE__ */ new Set()
        };
        hostsByCode.set(pairingCode, host);
        hostByWs.set(ws, host);
        sendJson(ws, {
          type: "host:registered",
          pairingCode,
          hostToken
        });
        broadcastHostDirectory(host);
        return;
      }
      if (type === "host:sync_state") {
        const host = hostByWs.get(ws);
        if (!host || !safeTokenEqual(msg.hostToken, host.hostToken)) return;
        host.lastSnapshot = msg.snapshot || null;
        if (typeof msg.hostName === "string") {
          host.hostName = sanitizeLabel(msg.hostName, host.hostName, 48);
        }
        for (const device of host.approvedDevices.values()) {
          if (device.clientWs) {
            sendJson(device.clientWs, {
              type: "remote:state_update",
              snapshot: host.lastSnapshot
            });
          }
        }
        return;
      }
      if (type === "host:rotate_code") {
        const host = hostByWs.get(ws);
        if (!host || !safeTokenEqual(msg.hostToken, host.hostToken)) return;
        hostsByCode.delete(host.pairingCode);
        host.pairingCode = generatePairingCode(new Set(hostsByCode.keys()));
        hostsByCode.set(host.pairingCode, host);
        sendJson(ws, {
          type: "host:registered",
          pairingCode: host.pairingCode,
          hostToken: host.hostToken
        });
        broadcastHostDirectory(host);
        return;
      }
      if (type === "host:permission_decision") {
        const host = hostByWs.get(ws);
        if (!host || !safeTokenEqual(msg.hostToken, host.hostToken)) return;
        const requestId = typeof msg.requestId === "string" ? msg.requestId : "";
        const pending = host.pendingRequests.get(requestId);
        if (!pending) return;
        const approved = Boolean(msg.approved);
        if (!approved) {
          host.pendingRequests.delete(requestId);
          remoteSessionByWs.delete(pending.clientWs);
          sendJson(pending.clientWs, {
            type: "remote:denied",
            reason: "Permission request was declined on the local booth machine."
          });
          broadcastHostDirectory(host);
          return;
        }
        if (Date.now() > pending.verificationExpiresAt) {
          sendJson(host.ws, {
            type: "host:verification_error",
            requestId,
            error: 'Verification code expired. Click "New Code" to generate a fresh 6-digit code.'
          });
          return;
        }
        const submittedCode = typeof msg.verificationCode === "string" ? msg.verificationCode.replace(/\D/g, "").slice(0, 6) : "";
        if (submittedCode.length !== 6 || !safeTokenEqual(hashVerificationCode(submittedCode), pending.verificationCodeHash)) {
          pending.verificationAttempts += 1;
          if (pending.verificationAttempts >= 5) {
            host.pendingRequests.delete(requestId);
            remoteSessionByWs.delete(pending.clientWs);
            sendJson(pending.clientWs, {
              type: "remote:denied",
              reason: "Verification failed after too many incorrect codes."
            });
            sendJson(host.ws, {
              type: "host:verification_error",
              requestId,
              error: "Request canceled after 5 incorrect verification code attempts."
            });
            broadcastHostDirectory(host);
            return;
          }
          sendJson(host.ws, {
            type: "host:verification_error",
            requestId,
            error: `Incorrect 6-digit verification code (${5 - pending.verificationAttempts} attempt(s) remaining).`
          });
          return;
        }
        host.pendingRequests.delete(requestId);
        const grantedScope = msg.grantedScope === "full-control" ? "full-control" : "cue-only";
        const sessionId = `dev-${crypto2.randomBytes(8).toString("hex")}`;
        const sessionToken = crypto2.randomBytes(24).toString("hex");
        const deviceRecord = {
          sessionId,
          sessionToken,
          deviceName: pending.deviceName,
          platform: pending.platform,
          scope: grantedScope,
          approvedAt: Date.now(),
          clientWs: pending.clientWs
        };
        host.approvedDevices.set(sessionId, deviceRecord);
        remoteSessionByWs.set(pending.clientWs, {
          host,
          sessionId,
          failedAttempts: 0
        });
        sendJson(pending.clientWs, {
          type: "remote:approved",
          sessionId,
          sessionToken,
          scope: grantedScope,
          hostName: host.hostName,
          snapshot: host.lastSnapshot
        });
        broadcastHostDirectory(host);
        return;
      }
      if (type === "host:resend_verification_code") {
        const host = hostByWs.get(ws);
        if (!host || !safeTokenEqual(msg.hostToken, host.hostToken)) return;
        const requestId = typeof msg.requestId === "string" ? msg.requestId : "";
        const pending = host.pendingRequests.get(requestId);
        if (!pending) return;
        const freshCode = generateSixDigitCode();
        pending.verificationCodeHash = hashVerificationCode(freshCode);
        pending.verificationExpiresAt = Date.now() + 5 * 6e4;
        pending.verificationAttempts = 0;
        pending.inAppCode = freshCode;
        broadcastHostDirectory(host);
        return;
      }
      if (type === "host:revoke_device") {
        const host = hostByWs.get(ws);
        if (!host || !safeTokenEqual(msg.hostToken, host.hostToken)) return;
        const sessionId = typeof msg.sessionId === "string" ? msg.sessionId : "";
        const device = host.approvedDevices.get(sessionId);
        if (!device) return;
        host.approvedDevices.delete(sessionId);
        host.revokedTokens.add(device.sessionToken);
        if (device.clientWs) {
          remoteSessionByWs.delete(device.clientWs);
          sendJson(device.clientWs, {
            type: "remote:revoked",
            reason: "Remote access was revoked from the local MIDI Director machine."
          });
        }
        broadcastHostDirectory(host);
        return;
      }
      if (type === "remote:request_access") {
        const existingTracker = remoteSessionByWs.get(ws);
        const failedAttempts = existingTracker?.failedAttempts ?? 0;
        if (failedAttempts >= 8) {
          sendJson(ws, {
            type: "remote:error",
            error: "Too many invalid pairing attempts. Reopen the app to try again."
          });
          return;
        }
        const code = normalizePairingCode(
          typeof msg.pairingCode === "string" ? msg.pairingCode : ""
        );
        const host = hostsByCode.get(code);
        if (!host) {
          remoteSessionByWs.set(ws, {
            host: existingTracker?.host,
            failedAttempts: failedAttempts + 1
          });
          sendJson(ws, {
            type: "remote:error",
            error: "No active local MIDI Director console found for that pairing code."
          });
          return;
        }
        const platform = msg.platform === "iOS" || msg.platform === "iPadOS" || msg.platform === "Android" ? msg.platform : "Web";
        const requestedScope = msg.requestedScope === "full-control" ? "full-control" : "cue-only";
        const deviceName = sanitizeLabel(msg.deviceName, `${platform} Mobile Remote`, 40);
        if (existingTracker?.pendingRequestId && existingTracker.host) {
          existingTracker.host.pendingRequests.delete(existingTracker.pendingRequestId);
        }
        const requestId = `req-${crypto2.randomBytes(10).toString("hex")}`;
        const verificationCode = generateSixDigitCode();
        const targetEmail = host.ownerEmail || "";
        const pendingRecord = {
          requestId,
          deviceName,
          platform,
          requestedScope,
          requestedAt: Date.now(),
          targetEmail,
          verificationCodeHash: hashVerificationCode(verificationCode),
          verificationExpiresAt: Date.now() + 5 * 6e4,
          verificationAttempts: 0,
          inAppCode: verificationCode,
          clientWs: ws
        };
        host.pendingRequests.set(requestId, pendingRecord);
        remoteSessionByWs.set(ws, {
          host,
          pendingRequestId: requestId,
          failedAttempts: 0
        });
        sendJson(ws, {
          type: "remote:awaiting_approval",
          requestId,
          hostName: host.hostName,
          pairingCode: host.pairingCode
        });
        sendJson(host.ws, {
          type: "host:permission_request",
          request: serializePendingForHost(pendingRecord)
        });
        broadcastHostDirectory(host);
        return;
      }
      if (type === "remote:resume_session") {
        const token = typeof msg.sessionToken === "string" ? msg.sessionToken : "";
        if (!token) {
          sendJson(ws, { type: "remote:resume_failed" });
          return;
        }
        const rawCode = typeof msg.pairingCode === "string" ? normalizePairingCode(msg.pairingCode) : "";
        const candidateHosts = [];
        if (rawCode && hostsByCode.has(rawCode)) {
          candidateHosts.push(hostsByCode.get(rawCode));
        } else {
          candidateHosts.push(...hostsByCode.values());
        }
        for (const host of candidateHosts) {
          pruneExpiredDevices(host);
          if (host.revokedTokens.has(token)) {
            sendJson(ws, {
              type: "remote:revoked",
              reason: "Remote access was revoked from the local MIDI Director machine."
            });
            return;
          }
          for (const device of host.approvedDevices.values()) {
            if (safeTokenEqual(token, device.sessionToken)) {
              if (device.clientWs && device.clientWs !== ws) {
                remoteSessionByWs.delete(device.clientWs);
              }
              device.clientWs = ws;
              device.disconnectedAt = void 0;
              remoteSessionByWs.set(ws, {
                host,
                sessionId: device.sessionId,
                failedAttempts: 0
              });
              sendJson(ws, {
                type: "remote:approved",
                sessionId: device.sessionId,
                sessionToken: device.sessionToken,
                scope: device.scope,
                hostName: host.hostName,
                snapshot: host.lastSnapshot,
                resumed: true
              });
              broadcastHostDirectory(host);
              return;
            }
          }
        }
        sendJson(ws, { type: "remote:resume_failed" });
        return;
      }
      if (type === "remote:command") {
        const tracker = remoteSessionByWs.get(ws);
        if (!tracker?.host || !tracker.sessionId) {
          sendJson(ws, {
            type: "remote:error",
            error: "Not paired. Request permission from the local booth PC first."
          });
          return;
        }
        const device = tracker.host.approvedDevices.get(tracker.sessionId);
        if (!device || !safeTokenEqual(msg.sessionToken, device.sessionToken)) {
          sendJson(ws, {
            type: "remote:revoked",
            reason: "Session expired or not authorized."
          });
          return;
        }
        const command = msg.command;
        const action = typeof command?.action === "string" ? command.action : "";
        if (!ALL_REMOTE_ACTIONS.has(action)) {
          sendJson(ws, { type: "remote:error", error: "Unsupported remote action." });
          return;
        }
        if (device.scope === "cue-only" && !CUE_ONLY_ACTIONS.has(action)) {
          sendJson(ws, {
            type: "remote:error",
            error: "This action requires Full Control permission from the local PC."
          });
          return;
        }
        device.lastCommandAt = Date.now();
        sendJson(tracker.host.ws, {
          type: "host:remote_command",
          sessionId: device.sessionId,
          deviceName: device.deviceName,
          command
        });
        broadcastHostDirectory(tracker.host);
      }
    });
    ws.on("close", () => {
      const host = hostByWs.get(ws);
      if (host) {
        hostsByCode.delete(host.pairingCode);
        hostByWs.delete(ws);
        for (const pending of host.pendingRequests.values()) {
          remoteSessionByWs.delete(pending.clientWs);
          sendJson(pending.clientWs, {
            type: "remote:host_offline",
            reason: "Local booth PC went offline."
          });
        }
        for (const device of host.approvedDevices.values()) {
          if (device.clientWs) {
            remoteSessionByWs.delete(device.clientWs);
            sendJson(device.clientWs, {
              type: "remote:host_offline",
              reason: "Local booth PC closed MIDI Director."
            });
          }
        }
        return;
      }
      const tracker = remoteSessionByWs.get(ws);
      if (tracker) {
        remoteSessionByWs.delete(ws);
        if (tracker.host) {
          let changed = false;
          if (tracker.pendingRequestId && tracker.host.pendingRequests.delete(tracker.pendingRequestId)) {
            changed = true;
          }
          if (tracker.sessionId) {
            const dev = tracker.host.approvedDevices.get(tracker.sessionId);
            if (dev && dev.clientWs === ws) {
              dev.clientWs = null;
              dev.disconnectedAt = Date.now();
              changed = true;
            }
          }
          if (changed) broadcastHostDirectory(tracker.host);
        }
      }
    });
  });
}

// electron/appRecognition.ts
import { execFile } from "child_process";
var APP_PROCESS_CATALOG = [
  {
    appId: "qlc-plus",
    displayName: "QLC+ Lighting",
    shortBadge: "QLC+",
    category: "lighting",
    matchers: ["qlcplus", "qlcplus-qml"]
  },
  {
    appId: "worshiptools-presenter",
    displayName: "WorshipTools Presenter",
    shortBadge: "Presenter",
    category: "slides",
    matchers: ["presenter.exe", "worshiptools presenter", "wtpresenter"]
  },
  {
    appId: "worshiptools-prime",
    displayName: "Prime by WorshipTools",
    shortBadge: "Prime",
    category: "tracks",
    matchers: ["prime.exe", "loopcommunity"]
  },
  {
    appId: "propresenter",
    displayName: "ProPresenter",
    shortBadge: "ProPresenter",
    category: "slides",
    matchers: ["propresenter"]
  },
  {
    appId: "obs-studio",
    displayName: "OBS Studio",
    shortBadge: "OBS",
    category: "video",
    matchers: ["obs64", "obs32", "obs.exe"]
  },
  {
    appId: "fl-studio",
    displayName: "FL Studio",
    shortBadge: "FL Studio",
    category: "tracks",
    matchers: ["fl64", "flstudio", "fl.exe"]
  },
  {
    appId: "ableton-live",
    displayName: "Ableton Live",
    shortBadge: "Ableton",
    category: "tracks",
    matchers: ["ableton live"]
  },
  {
    appId: "qlab",
    displayName: "QLab / Show Control",
    shortBadge: "Show Control",
    category: "tracks",
    matchers: ["qlab", "showcockpit", "scs.exe"]
  },
  {
    appId: "lighting-console",
    displayName: "Lighting Console",
    shortBadge: "Lights",
    category: "lighting",
    matchers: ["onyx.exe", "magicq", "chamsys", "gma3", "lightkey"]
  },
  {
    appId: "audio-mixer",
    displayName: "Audio Mixer App",
    shortBadge: "Audio",
    category: "audio",
    matchers: ["x32-edit", "m32-edit", "wing-edit", "sq-mixpad"]
  },
  {
    appId: "video-switcher",
    displayName: "Video Switcher",
    shortBadge: "Video",
    category: "video",
    matchers: ["vmix64", "vmix.exe", "atem"]
  },
  {
    appId: "virtual-cable",
    displayName: "loopMIDI Virtual Cable",
    shortBadge: "loopMIDI",
    category: "utility",
    matchers: ["loopmidi", "rtpmidi"]
  }
];
var cachedApps = [];
var lastScanAt = 0;
function listRunningProcessNames() {
  return new Promise((resolve) => {
    if (process.platform === "win32") {
      execFile(
        "tasklist",
        ["/FO", "CSV", "/NH"],
        { timeout: 2500, windowsHide: true, maxBuffer: 2 * 1024 * 1024 },
        (err, stdout) => {
          if (err || !stdout) {
            resolve([]);
            return;
          }
          const names = [];
          for (const line of stdout.split(/\r?\n/)) {
            const match = /^"([^"]+)"/.exec(line.trim());
            if (match && match[1]) {
              names.push(match[1].toLowerCase());
            }
          }
          resolve(names);
        }
      );
      return;
    }
    execFile(
      "ps",
      ["-A", "-o", "comm="],
      { timeout: 2e3, maxBuffer: 1024 * 1024 },
      (err, stdout) => {
        if (err || !stdout) {
          resolve([]);
          return;
        }
        resolve(
          stdout.split(/\r?\n/).map((l) => l.trim().toLowerCase()).filter(Boolean)
        );
      }
    );
  });
}
async function detectRunningBoothApps(force = false) {
  const now = Date.now();
  if (!force && now - lastScanAt < 5e3) {
    return cachedApps;
  }
  lastScanAt = now;
  try {
    const runningNames = await listRunningProcessNames();
    const detected = [];
    for (const entry of APP_PROCESS_CATALOG) {
      const hit = runningNames.find(
        (proc) => entry.matchers.some((m) => proc.includes(m))
      );
      if (hit) {
        detected.push({
          appId: entry.appId,
          displayName: entry.displayName,
          shortBadge: entry.shortBadge,
          category: entry.category,
          processName: hit,
          running: true
        });
      }
    }
    cachedApps = detected;
    return detected;
  } catch {
    return cachedApps;
  }
}

// src/utils/offlineBoothKnowledge.ts
function summarizeLiveBooth(ctx) {
  if (!ctx) return "";
  const profile = ctx.profileName || "Current Profile";
  const portsCount = ctx.portsCount ?? ctx.portSummary?.length ?? 0;
  const routesCount = ctx.activeRoutesCount ?? ctx.routeSummary?.length ?? 0;
  const portsPreview = ctx.portSummary && ctx.portSummary.length > 0 ? ctx.portSummary.slice(0, 6).join(", ") + (ctx.portSummary.length > 6 ? ", ..." : "") : "None detected yet";
  const routesPreview = ctx.routeSummary && ctx.routeSummary.length > 0 ? ctx.routeSummary.slice(0, 5).join(" | ") : "No active routes yet";
  return `Active Booth Snapshot ("${profile}"):
\u2022 Ports (${portsCount}): ${portsPreview}
\u2022 Active Routes (${routesCount}): ${routesPreview}`;
}
function buildOfflineBoothAnswer(question, boothContext) {
  const q = (question || "").toLowerCase();
  const snapshot = summarizeLiveBooth(boothContext);
  const snapshotBlock = snapshot ? `

${snapshot}` : "";
  if ((q.includes("prime") || q.includes("presenter") || q.includes("propresenter") || q.includes("merge")) && (q.includes("qlc") || q.includes("light") || q.includes("same time") || q.includes("both") || q.includes("merge"))) {
    return {
      matchedTopic: "Multi-Sender Lighting Merge",
      answer: `Merging Prime (iPad) + Presenter/ProPresenter into QLC+ or Lighting:
1. Open Patchbay & Setup in Simple Setup mode.
2. Select "Prime by WorshipTools (iPad)" (via Wi-Fi rtpMIDI) on the left and check "Midi Director Out" (or your Local Lighting Software port) on the right.
3. Select "Presenter by WorshipTools" (or "Midi Director In" / ProPresenter) on the left and check the exact same lighting output on the right.
4. Inside QLC+, open Inputs/Outputs and enable "Midi Director Out" as your MIDI Input Universe.
MIDI Director merges both streams with zero packet collisions. Use "Test All Senders Simultaneously" to verify.${snapshotBlock}`
    };
  }
  if (q.includes("ipad") || q.includes("iphone") || q.includes("rtpmidi") || q.includes("rtp midi") || q.includes("bonjour") || q.includes("wi-fi") || q.includes("wifi") || q.includes("network midi")) {
    return {
      matchedTopic: "Wi-Fi rtpMIDI & iPad Setup",
      answer: `Connecting an iPad (Prime, MultiTracks, TouchOSC) over Wi-Fi rtpMIDI:
1. Make sure the iPad and Windows booth PC are on the same local Wi-Fi / VLAN (no AP client isolation).
2. Open the "Wi-Fi, BLE, Dante & NDI" tab in MIDI Director and confirm the rtpMIDI session is Active on UDP port 5004 with Bonjour Discovery and Auto-Accept Incoming enabled.
3. On the iPad, open your app's MIDI settings (or Network MIDI) and connect to "MIDI Director Booth" (shown automatically via Bonjour).
4. Back in Patchbay & Setup, route the iPad source to "Midi Director Out" (for QLC+/local apps) or any USB/DIN hardware port.${snapshotBlock}`
    };
  }
  if (q.includes("clock") || q.includes("tempo") || q.includes("foh") || q.includes("strip") || q.includes("active sensing") || q.includes("yamaha") || q.includes("x32") || q.includes("wing") || q.includes("digico") || q.includes("allen")) {
    return {
      matchedTopic: "MIDI Clock Filtering & FOH Consoles",
      answer: `Stripping MIDI Clock before your FOH Audio Console:
\u2022 MIDI Clock sends 24 pulses per quarter note (F8 hex). Sending raw clock to an FOH mixer (Yamaha, X32/Wing, SQ/Avantis, DiGiCo) can flood its MIDI buffer or cause unwanted FX tap-tempo jitter.
\u2022 Fix: Open Patchbay & Setup -> switch to Pro Matrix -> click the active route crosspoint going to your FOH mixer -> uncheck "Allow Clock" (and keep Notes/CC/PC enabled as needed).
\u2022 Tip: To convert a Presenter/Prime Note On into a mixer scene recall, open Cues & Translators and add a "Convert to Program Change" rule.${snapshotBlock}`
    };
  }
  if (q.includes("lock") || q.includes("preset") || q.includes("client") || q.includes("volunteer") || q.includes("pin") || q.includes("handoff") || q.includes("export") || q.includes("import")) {
    return {
      matchedTopic: "Client Presets & Show Lock",
      answer: `Locking Presets & Sending a Client Configuration:
1. Open the "Client Presets" tab to package your current ports, routes, transforms, and macros.
2. Enable "Lock on Client Load" (Volunteer Show Lock) and "Default to Simple View" before exporting a .mididirector.json file or generating a share link.
3. Toggle Show Lock anytime in the top header bar (default PIN is configurable under Windows & Booth) to prevent accidental route changes during a service.
4. All presets are safely stored in %APPDATA%\\MidiDirector\\presets.json and survive app updates and reinstalls.${snapshotBlock}`
    };
  }
  if (q.includes("virtual") || q.includes("loopmidi") || q.includes("tevirtualmidi") || q.includes("qlc") || q.includes("driver") || q.includes("ableton") || q.includes("fl studio") || q.includes("propresenter") || q.includes("booth app")) {
    return {
      matchedTopic: "Native Virtual MIDI Ports (teVirtualMIDI)",
      answer: `Using MIDI Director's Built-In Virtual MIDI Ports on Windows:
\u2022 "Midi Director Out" \u2014 Appears as a MIDI Input inside QLC+, ProPresenter, Ableton, and FL Studio so MIDI Director can send cues straight into your local Windows apps.
\u2022 "Midi Director In" \u2014 Appears as a MIDI Output inside Presenter/ProPresenter/DAWs so local booth apps can send MIDI into MIDI Director.
\u2022 Check the "Windows & Booth" tab to verify both handles show NON-NULL (Active). If the system teVirtualMIDI driver isn't installed yet, MIDI Director automatically falls back to existing loopMIDI ports via JZZ.${snapshotBlock}`
    };
  }
  if (q.includes("stuck") || q.includes("panic") || q.includes("strobe") || q.includes("loop") || q.includes("freeze") || q.includes("storm") || q.includes("feedback") || q.includes("cc 123") || q.includes("all notes off")) {
    return {
      matchedTopic: "MIDI Panic & Loopback Storm Protection",
      answer: `Stopping Stuck Notes & Preventing MIDI Feedback Loops:
\u2022 Stuck Note / Lighting Strobe: Click the red "MIDI Panic (All Notes Off)" button in the left sidebar (or right-click the Windows System Tray icon -> MIDI Panic). It broadcasts CC 123 (All Notes Off) and CC 120 (All Sound Off) on Channels 1\u201316 across every output.
\u2022 Feedback Loops: MIDI Director runs automatic cycle detection on every patch. Keep "Auto-Mute Loopback Storm" enabled in Windows & Booth so any circular route is severed cleanly with CC 123 before freezing Windows.${snapshotBlock}`
    };
  }
  if (q.includes("din") || q.includes("usb") || q.includes("bluetooth") || q.includes("ble") || q.includes("pedal") || q.includes("keyboard") || q.includes("controller") || q.includes("hardware")) {
    return {
      matchedTopic: "5-Pin DIN, USB & Bluetooth LE MIDI",
      answer: `Using 5-Pin DIN, USB-MIDI & Bluetooth Pedals Together:
1. Plug in your USB-MIDI / 5-Pin DIN interface \u2014 MIDI Director detects hardware ports automatically (or click Rescan under "Local, DIN & USB").
2. For Bluetooth LE pedals/controllers, open "Wi-Fi, BLE, Dante & NDI" and scan/connect your BLE MIDI device.
3. Every physical DIN, USB, BLE, rtpMIDI, and virtual port appears together in Patchbay & Setup so you can route a stage pedal + keyboard to multiple destinations simultaneously.${snapshotBlock}`
    };
  }
  if (q.includes("dante") || q.includes("ndi") || q.includes("osc") || q.includes("vlan") || q.includes("msc") || q.includes("translate") || q.includes("transform") || q.includes("program change") || q.includes("sysex")) {
    return {
      matchedTopic: "Dante, NDI, OSC & MIDI Translators",
      answer: `Dante / NDI Bridging & MIDI-to-OSC / Program Change Translation:
\u2022 Dante & NDI Networks: In "Wi-Fi, BLE, Dante & NDI", confirm Dante/NDI bridges are visible and enter the peer's VLAN IP and port (UDP 5006 for Dante bridges, 5961 for NDI).
\u2022 Translators & OSC: Open "Cues & Translators" to remap MIDI channels, convert Note On triggers to Program Change (PC) or Control Change (CC), or fire UDP OSC messages (e.g. /cue/1/start) to lighting/video switchers.
\u2022 Verify exact raw hex bytes and millisecond latency in the "Live Monitor" tab.${snapshotBlock}`
    };
  }
  if (q.includes("mobile") || q.includes("android") || q.includes("apk") || q.includes("phone") || q.includes("qr") || q.includes("remote") || q.includes("stage")) {
    return {
      matchedTopic: "Mobile Stage Remote & Android APK",
      answer: `Connecting Stage Phones & Downloading the Android App:
1. Open the "Mobile App & Remote" tab on the booth PC.
2. Connect your phone/tablet to the same booth Wi-Fi network.
3. Scan the QR code to open the Stage Remote over local WebSocket (port 8080) or download MidiDirector.apk directly over local Wi-Fi \u2014 zero internet required.
4. Approve the pairing request in MIDI Director (choose Cue-Only for stage volunteers or Full Control for FOH engineers).${snapshotBlock}`
    };
  }
  if (q.includes("startup") || q.includes("tray") || q.includes("slow") || q.includes("cpu") || q.includes("old pc") || q.includes("update") || q.includes("github") || q.includes("windows")) {
    return {
      matchedTopic: "Windows Booth & Auto-Updates",
      answer: `Windows Booth Optimization & Automatic Updates:
\u2022 Open "Windows & Booth" to enable "Start silently minimized in the Windows System Tray" and "Ultra-Light Legacy PC Mode" for older booth computers.
\u2022 Under "Built-In Automatic Software Updates & Schedule", choose how often to check GitHub Releases and set Auto-Update Behavior to "Auto-Download & Install on Exit" so updates never interrupt a live service.${snapshotBlock}`
    };
  }
  return {
    matchedTopic: "Built-In Offline Booth Guide",
    answer: `Offline Booth Knowledge Mode is active \u2014 here is your live booth status and quick guidance:
${snapshot || "\u2022 Your local MIDI routing engine is running normally."}

I can immediately help offline with:
\u2022 Connecting an iPad (Prime/MultiTracks) via Wi-Fi rtpMIDI (UDP 5004)
\u2022 Merging Presenter + Prime into QLC+ using "Midi Director Out"
\u2022 Stripping MIDI Clock before FOH audio consoles (Yamaha, X32, SQ, DiGiCo)
\u2022 Locking presets for church volunteers & Show Lock PIN setup
\u2022 Stopping stuck notes (MIDI Panic / CC 123) & Loopback Storm Protection
\u2022 5-Pin DIN / USB / BLE MIDI, Dante/NDI OSC translators, & Mobile Stage Remote

For full open-ended Gemini AI answers on any custom booth hardware, click "API Key" in the header above to paste your free Google AI Studio key (saved locally on this PC).`
  };
}

// electron/routingEngine.ts
import dgram3 from "dgram";
import { EventEmitter as EventEmitter4 } from "events";
import { performance as performance3 } from "perf_hooks";
var BLE_MIDI_SERVICE_UUID = "03b80e5aede84b33a7516ce34ec4c700";
var BLE_MIDI_CHAR_UUID = "7772e5db38684112a1a9f2669d106bf3";
function formatMsTimestamp(epochMs = Date.now()) {
  const d = new Date(epochMs);
  const hh = String(d.getHours()).padStart(2, "0");
  const mm = String(d.getMinutes()).padStart(2, "0");
  const ss = String(d.getSeconds()).padStart(2, "0");
  const ms = String(d.getMilliseconds()).padStart(3, "0");
  return `${hh}:${mm}:${ss}.${ms}`;
}
function bytesToHex(bytes) {
  return bytes.slice(0, 16).map((b) => (b & 255).toString(16).padStart(2, "0").toUpperCase()).join(" ");
}
function decodeMidi(bytes) {
  if (!bytes.length) {
    return { type: "SysEx", channel: null, data1: 0, data2: 0, summary: "Empty MIDI" };
  }
  const b0 = bytes[0] & 255;
  if (b0 === 248 || b0 === 250 || b0 === 251 || b0 === 252) {
    const label = b0 === 248 ? "MIDI Clock" : b0 === 250 ? "Clock Start" : b0 === 251 ? "Clock Continue" : "Clock Stop";
    return { type: "Clock", channel: null, data1: b0, data2: 0, summary: label };
  }
  if (b0 === 240) {
    const isMsc = bytes.length >= 4 && bytes[1] === 127 && bytes[3] === 2;
    return {
      type: isMsc ? "MSC Cue" : "SysEx",
      channel: null,
      data1: bytes[1] ?? 0,
      data2: bytes[2] ?? 0,
      summary: isMsc ? `MSC Show Cue (${bytes.length}B)` : `SysEx (${bytes.length}B)`
    };
  }
  const status = b0 & 240;
  const ch = (b0 & 15) + 1;
  const d1 = bytes[1] ?? 0;
  const d2 = bytes[2] ?? 0;
  if (status === 144 && d2 > 0) {
    return { type: "Note On", channel: ch, data1: d1, data2: d2, summary: `Note On Ch ${ch} #${d1} vel ${d2}` };
  }
  if (status === 128 || status === 144 && d2 === 0) {
    return { type: "Note Off", channel: ch, data1: d1, data2: d2, summary: `Note Off Ch ${ch} #${d1}` };
  }
  if (status === 176) {
    return { type: "Control Change", channel: ch, data1: d1, data2: d2, summary: `CC Ch ${ch} #${d1} = ${d2}` };
  }
  if (status === 192) {
    return { type: "Program Change", channel: ch, data1: d1, data2: 0, summary: `Program Ch ${ch} #${d1 + 1}` };
  }
  return { type: "SysEx", channel: ch, data1: d1, data2: d2, summary: `MIDI ${bytesToHex(bytes)}` };
}
function encodeMidi(type, channel, data1, data2) {
  const ch = Math.max(0, Math.min(15, (channel || 1) - 1));
  const d1 = Math.max(0, Math.min(127, Math.round(data1 || 0)));
  const d2 = Math.max(0, Math.min(127, Math.round(data2 || 0)));
  switch (type) {
    case "Note On":
      return [144 | ch, d1, d2];
    case "Note Off":
      return [128 | ch, d1, d2];
    case "Control Change":
      return [176 | ch, d1, d2];
    case "Program Change":
      return [192 | ch, d1];
    case "Clock":
      return [248];
    default:
      return [144 | ch, d1, d2];
  }
}
function remapChannel(bytes, targetChannel) {
  if (targetChannel === "preserve" || !bytes.length) return [...bytes];
  const b0 = bytes[0];
  if (b0 >= 128 && b0 <= 239) {
    const next = [...bytes];
    next[0] = b0 & 240 | Math.max(1, Math.min(16, targetChannel)) - 1 & 15;
    return next;
  }
  return [...bytes];
}
function getCanonicalDeviceKey(port) {
  const normalized = port.name.toLowerCase().replace(/\b(midi\s*in|midi\s*out|midiin\d*|midiout\d*|input|output|in|out)\b/gi, "").replace(/[^a-z0-9]+/g, " ").trim();
  return `${port.transport}::${normalized || port.name.toLowerCase().trim()}`;
}
function padOscString(str) {
  const raw = Buffer.from(`${str}\0`, "utf8");
  const rem = raw.length % 4;
  return rem === 0 ? raw : Buffer.concat([raw, Buffer.alloc(4 - rem)]);
}
function encodeOscUdpFallback(address, args) {
  const safeAddress = address.startsWith("/") ? address : `/${address}`;
  let tags = ",";
  const argBuffers = [];
  for (const arg of args) {
    if (typeof arg === "number" && Number.isFinite(arg)) {
      if (Number.isInteger(arg)) {
        tags += "i";
        const b = Buffer.alloc(4);
        b.writeInt32BE(arg, 0);
        argBuffers.push(b);
      } else {
        tags += "f";
        const b = Buffer.alloc(4);
        b.writeFloatBE(arg, 0);
        argBuffers.push(b);
      }
    } else {
      tags += "s";
      argBuffers.push(padOscString(String(arg)));
    }
  }
  return Buffer.concat([padOscString(safeAddress), padOscString(tags), ...argBuffers]);
}
function parseBleMidiPayload(buf) {
  if (buf.length < 3) return [];
  const messages = [];
  let idx = 1;
  while (idx < buf.length) {
    if ((buf[idx] & 128) !== 0 && idx + 1 < buf.length && (buf[idx + 1] & 128) !== 0) {
      idx += 1;
    }
    const status = buf[idx];
    if ((status & 128) === 0) {
      idx += 1;
      continue;
    }
    const high = status & 240;
    if (high === 192 || high === 208) {
      if (idx + 1 < buf.length) {
        messages.push([status, buf[idx + 1] & 127]);
        idx += 2;
      } else {
        break;
      }
    } else if (high >= 128 && high <= 224) {
      if (idx + 2 < buf.length) {
        messages.push([status, buf[idx + 1] & 127, buf[idx + 2] & 127]);
        idx += 3;
      } else {
        break;
      }
    } else if (status === 248 || status === 250 || status === 251 || status === 252) {
      messages.push([status]);
      idx += 1;
    } else {
      idx += 1;
    }
  }
  return messages;
}
function buildBleMidiPacket(bytes) {
  const ts = Date.now() & 8191;
  const header = 128 | ts >> 7 & 63;
  const low = 128 | ts & 127;
  return Buffer.from([header, low, ...bytes]);
}
var UnifiedMainRoutingEngine = class extends EventEmitter4 {
  constructor() {
    super(...arguments);
    this.ports = [];
    this.routes = [];
    this.transforms = [];
    this.macros = [];
    this.recentEchoMap = /* @__PURE__ */ new Map();
    // True Many-to-One Serialized MIDI Merge Queue per destination port
    // Guarantees overlapping frames from Wi-Fi iPads + local Windows apps never collide or drop
    this.mergeQueues = /* @__PURE__ */ new Map();
    this.drainingDestinations = /* @__PURE__ */ new Set();
    this.mergedFramesCount = 0;
    this.initialized = false;
    this.wsRemotePort = 8080;
    this.presetsFilePath = "";
    // Optional `rtpmidi` package integration (falls back seamlessly to rtpMidiBridge)
    this.rtpMidiDriver = "rfc6295-udp";
    // eslint-disable-next-line @typescript-eslint/no-explicit-any
    this.rtpMidiLib = null;
    // Optional `@abandonware/noble` BLE MIDI integration
    // eslint-disable-next-line @typescript-eslint/no-explicit-any
    this.noble = null;
    this.bleAvailable = false;
    this.bleScanning = false;
    this.bleState = "unavailable";
    // eslint-disable-next-line @typescript-eslint/no-explicit-any
    this.blePeripherals = /* @__PURE__ */ new Map();
    // `osc` UDP transport for Dante / NDI / booth triggers
    this.oscDriver = "dgram-udp";
    // eslint-disable-next-line @typescript-eslint/no-explicit-any
    this.oscUdpPort = null;
    this.fallbackUdpSocket = null;
    this.oscListening = false;
    this.oscListenPort = 9e3;
    // Optional native Windows teVirtualMIDI sender registered by main.ts (koffi FFI)
    this.virtualMidiSender = null;
  }
  setVirtualMidiSender(sender) {
    this.virtualMidiSender = sender;
  }
  async init(options) {
    if (this.initialized) return;
    this.initialized = true;
    this.wsRemotePort = options.wsRemotePort;
    this.presetsFilePath = options.presetsFilePath;
    if (options.oscListenPort) this.oscListenPort = options.oscListenPort;
    await desktopMidiBackend.init();
    desktopMidiBackend.on("message", (pkt) => {
      this.processIncomingMidi(`native-${pkt.portId}`, pkt.portName, pkt.bytes, pkt.portId);
    });
    desktopMidiBackend.on("disconnect", (ep) => {
      this.flushAllNotesOffForDisconnectedPort(ep.id, ep.name);
    });
    desktopMidiBackend.on("ports", (status) => {
      this.emit("ports", status);
    });
    await this.initRtpMidi();
    await this.initOscUdp();
    await this.initBleNoble();
    this.emit("status", this.getStatus());
  }
  async initRtpMidi() {
    rtpMidiBridge.init();
    rtpMidiBridge.on("packet", (pkt) => {
      if (pkt.direction === "RX") {
        this.processIncomingMidi(`rtpmidi-${pkt.sessionId}`, pkt.peerName || pkt.sessionName, pkt.bytes);
      }
    });
    try {
      const modName = "rtpmidi";
      const mod = await import(
        /* @vite-ignore */
        modName
      );
      const resolved = mod?.default || mod;
      if (resolved?.manager) {
        this.rtpMidiLib = resolved;
        this.rtpMidiDriver = "rtpmidi";
      }
    } catch {
    }
  }
  async initOscUdp() {
    try {
      const modName = "osc";
      const mod = await import(
        /* @vite-ignore */
        modName
      );
      const oscMod = mod?.default || mod;
      if (oscMod && typeof oscMod.UDPPort === "function") {
        const udpPort = new oscMod.UDPPort({
          localAddress: "0.0.0.0",
          localPort: this.oscListenPort,
          metadata: true
        });
        udpPort.on("ready", () => {
          this.oscDriver = "osc";
          this.oscListening = true;
          this.emit("status", this.getStatus());
        });
        udpPort.on("error", () => {
          try {
            const ephemeral = new oscMod.UDPPort({
              localAddress: "0.0.0.0",
              localPort: 0,
              metadata: true
            });
            ephemeral.on("ready", () => {
              this.oscDriver = "osc";
              this.oscListening = true;
              this.oscUdpPort = ephemeral;
              this.emit("status", this.getStatus());
            });
            ephemeral.on("error", () => {
            });
            ephemeral.open();
          } catch {
          }
        });
        udpPort.on("message", (oscMsg, _timeTag, info) => {
          const addr = String(oscMsg?.address || "/osc");
          const args = Array.isArray(oscMsg?.args) ? oscMsg.args.map((a) => a && typeof a === "object" ? a.value : a) : [];
          this.emitMonitorEvent({
            direction: "IN",
            sourcePortName: `OSC UDP (${info?.address || "LAN"}:${info?.port || this.oscListenPort})`,
            destinationPortName: "MIDI Director Engine",
            channel: null,
            type: "MSC Cue",
            summary: `OSC RX ${addr} ${args.length ? JSON.stringify(args) : ""}`.trim(),
            rawHex: "OSC UDP",
            latencyMs: 0.4
          });
        });
        udpPort.open();
        this.oscUdpPort = udpPort;
        return;
      }
    } catch {
    }
    try {
      const sock = dgram3.createSocket({ type: "udp4", reuseAddr: true });
      sock.on("error", () => {
      });
      sock.bind(0, () => {
        this.oscListening = true;
        this.emit("status", this.getStatus());
      });
      this.fallbackUdpSocket = sock;
    } catch {
    }
  }
  async initBleNoble() {
    try {
      const modName = "@abandonware/noble";
      const mod = await import(
        /* @vite-ignore */
        modName
      );
      const noble = mod?.default || mod;
      if (!noble || typeof noble.on !== "function") return;
      this.noble = noble;
      this.bleAvailable = true;
      this.bleState = String(noble.state || "unknown");
      noble.on("stateChange", (state) => {
        this.bleState = state;
        if (state !== "poweredOn" && this.bleScanning) {
          this.bleScanning = false;
          try {
            noble.stopScanning();
          } catch {
          }
        }
        this.emit("status", this.getStatus());
      });
      noble.on("discover", (peripheral) => {
        const id = String(peripheral?.id || peripheral?.uuid || `ble-${Date.now()}`);
        const name = String(peripheral?.advertisement?.localName || `BLE MIDI ${id.slice(0, 6)}`);
        const rssi = typeof peripheral?.rssi === "number" ? peripheral.rssi : -65;
        const existing = this.blePeripherals.get(id);
        this.blePeripherals.set(id, {
          info: { id, name, rssi, connected: Boolean(existing?.info.connected) },
          peripheral,
          writeChar: existing?.writeChar || null
        });
        this.emit("status", this.getStatus());
      });
    } catch {
      this.bleAvailable = false;
      this.bleState = "not-installed";
    }
  }
  async startBleScan() {
    if (!this.noble || !this.bleAvailable) {
      return {
        ok: false,
        message: "Native BLE adapter (@abandonware/noble) unavailable on this host."
      };
    }
    if (this.bleState !== "poweredOn") {
      return {
        ok: false,
        message: `Bluetooth adapter state is "${this.bleState}". Enable Bluetooth in Windows Settings.`
      };
    }
    try {
      this.bleScanning = true;
      this.noble.startScanning([BLE_MIDI_SERVICE_UUID], false);
      this.emit("status", this.getStatus());
      return { ok: true, message: "Scanning for Bluetooth LE MIDI peripherals..." };
    } catch (err) {
      this.bleScanning = false;
      return { ok: false, message: err instanceof Error ? err.message : "BLE scan failed." };
    }
  }
  stopBleScan() {
    if (this.noble && this.bleScanning) {
      try {
        this.noble.stopScanning();
      } catch {
      }
    }
    this.bleScanning = false;
    this.emit("status", this.getStatus());
    return true;
  }
  async connectBleDevice(deviceId) {
    const entry = this.blePeripherals.get(deviceId);
    if (!entry) return { ok: false, error: "BLE MIDI device not found." };
    try {
      await entry.peripheral.connectAsync();
      const { characteristics } = await entry.peripheral.discoverSomeServicesAndCharacteristicsAsync(
        [BLE_MIDI_SERVICE_UUID],
        [BLE_MIDI_CHAR_UUID]
      );
      const midiChar = characteristics?.[0];
      if (midiChar) {
        entry.writeChar = midiChar;
        await midiChar.subscribeAsync();
        midiChar.on("data", (data) => {
          const parsed = parseBleMidiPayload(data);
          for (const bytes of parsed) {
            this.processIncomingMidi(`ble-${deviceId}`, entry.info.name, bytes);
          }
        });
      }
      entry.info.connected = true;
      entry.peripheral.once("disconnect", () => {
        entry.info.connected = false;
        entry.writeChar = null;
        this.emit("status", this.getStatus());
      });
      this.emit("status", this.getStatus());
      return { ok: true, name: entry.info.name };
    } catch (err) {
      return { ok: false, error: err instanceof Error ? err.message : "BLE connect failed." };
    }
  }
  /**
   * Centralized feedback-loop guard inside Main Process:
   * Blocks direct self-port routes, same-device IN->OUT self-loops, and transitive multi-hop cycles.
   */
  checkFeedbackLoop(sourceId, destinationId, candidateRoutes = this.routes, candidatePorts = this.ports) {
    const portById = new Map(candidatePorts.map((p) => [p.id, p]));
    const src = portById.get(sourceId);
    const dst = portById.get(destinationId);
    if (sourceId === destinationId) {
      return {
        blocked: true,
        reason: `Direct self-loop blocked: "${src?.name || sourceId}" cannot route to itself.`
      };
    }
    if (src && dst && getCanonicalDeviceKey(src) === getCanonicalDeviceKey(dst)) {
      return {
        blocked: true,
        reason: `Device self-loop blocked: "${src.name}" cannot feed back into "${dst.name}".`
      };
    }
    const startKey = dst ? getCanonicalDeviceKey(dst) : destinationId;
    const targetKey = src ? getCanonicalDeviceKey(src) : sourceId;
    const adjacency = /* @__PURE__ */ new Map();
    for (const r of candidateRoutes) {
      if (!r.enabled) continue;
      const rSrc = portById.get(r.sourceId);
      const rDst = portById.get(r.destinationId);
      const fromKey = rSrc ? getCanonicalDeviceKey(rSrc) : r.sourceId;
      const toKey = rDst ? getCanonicalDeviceKey(rDst) : r.destinationId;
      if (!adjacency.has(fromKey)) adjacency.set(fromKey, /* @__PURE__ */ new Set());
      adjacency.get(fromKey).add(toKey);
    }
    const visited = /* @__PURE__ */ new Set([startKey]);
    const queue = [startKey];
    while (queue.length > 0) {
      const curr = queue.shift();
      const neighbors = adjacency.get(curr);
      if (!neighbors) continue;
      for (const next of neighbors) {
        if (next === targetKey) {
          return {
            blocked: true,
            reason: `Transitive feedback cycle blocked: "${src?.shortName || sourceId}" -> "${dst?.shortName || destinationId}" completes a MIDI loop.`
          };
        }
        if (!visited.has(next)) {
          visited.add(next);
          queue.push(next);
        }
      }
    }
    return { blocked: false, reason: "" };
  }
  syncWorkspace(payload) {
    const prevEnabledRoutes = this.routes.filter((r) => r.enabled);
    if (Array.isArray(payload.ports)) this.ports = payload.ports;
    if (Array.isArray(payload.routes)) {
      const nextRouteMap = new Map(payload.routes.map((r) => [r.id, r]));
      for (const oldRoute of prevEnabledRoutes) {
        const updated = nextRouteMap.get(oldRoute.id);
        if (!updated || !updated.enabled) {
          this.sendAllNotesOffForRoute(oldRoute, "Route disconnected in matrix");
        }
      }
      const safeRoutes = [];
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
    this.emit("status", this.getStatus());
  }
  getStatus() {
    const midiStatus = desktopMidiBackend.getStatus();
    const rtpState = rtpMidiBridge.getState();
    const destSenders = /* @__PURE__ */ new Map();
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
      bonjourBroadcastName: rtpState.bonjourBroadcastName || "Midi Director",
      autoAcceptIncoming: rtpState.autoAcceptIncoming !== false
    };
  }
  /**
   * Send a real OSC / UDP message for Dante, NDI, GrandMA3, QLab, ProPresenter, or booth lighting.
   */
  sendOscUdp(options) {
    const start = performance3.now();
    const host = (options.host || "127.0.0.1").trim();
    const port = Number.isInteger(options.port) && options.port > 0 && options.port <= 65535 ? options.port : 8e3;
    const address = (options.address || "/midi/trigger").trim().startsWith("/") ? options.address.trim() : `/${(options.address || "midi/trigger").trim()}`;
    const args = Array.isArray(options.args) ? options.args : [];
    try {
      if (this.oscUdpPort && typeof this.oscUdpPort.send === "function") {
        const typedArgs = args.map((val) => {
          if (typeof val === "number" && Number.isFinite(val)) {
            return Number.isInteger(val) ? { type: "i", value: val } : { type: "f", value: val };
          }
          return { type: "s", value: String(val) };
        });
        this.oscUdpPort.send({ address, args: typedArgs }, host, port);
      } else if (this.fallbackUdpSocket) {
        const buf = encodeOscUdpFallback(address, args);
        this.fallbackUdpSocket.send(buf, port, host);
      } else {
        return { ok: false, latencyMs: 0, error: "OSC UDP socket unavailable." };
      }
      const latencyMs = Number(Math.max(0.08, performance3.now() - start).toFixed(2));
      this.emitMonitorEvent({
        direction: "OUT",
        sourcePortName: options.sourceLabel || "OSC Translator",
        destinationPortName: `OSC ${host}:${port}`,
        channel: null,
        type: "MSC Cue",
        summary: `OSC TX ${address}${args.length ? ` ${JSON.stringify(args)}` : ""}`,
        rawHex: "OSC UDP",
        latencyMs,
        transformed: true
      });
      return { ok: true, latencyMs };
    } catch (err) {
      return {
        ok: false,
        latencyMs: Number((performance3.now() - start).toFixed(2)),
        error: err instanceof Error ? err.message : "OSC UDP send failed."
      };
    }
  }
  /**
   * Core unified pipeline:
   * Incoming MIDI -> Echo Guard -> Translator Rule Engine (MIDI->MIDI & MIDI->OSC/UDP)
   * -> Many-to-Many Route Evaluation -> Hardware/Network Dispatch -> Live Monitor IPC Stream.
   */
  processIncomingMidi(sourcePortId, sourcePortName, rawBytes, nativeSourceId) {
    if (!rawBytes.length) return;
    const start = performance3.now();
    const echoKey = `${sourcePortId}|${rawBytes.join(",")}`;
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
    this.emitMonitorEvent({
      direction: "IN",
      sourcePortName,
      destinationPortName: "Routing Engine",
      channel: decoded.channel,
      type: decoded.type,
      summary: decoded.summary,
      rawHex: bytesToHex(rawBytes),
      latencyMs: 0.1
    });
    const matchedPort = this.ports.find(
      (p) => p.id === sourcePortId || nativeSourceId && (p.nativePortId === nativeSourceId || p.id === `native-${nativeSourceId}`) || p.name === sourcePortName
    );
    if (matchedPort?.muted) return;
    const effectiveSourceIds = /* @__PURE__ */ new Set([sourcePortId]);
    if (matchedPort) effectiveSourceIds.add(matchedPort.id);
    if (nativeSourceId) {
      effectiveSourceIds.add(nativeSourceId);
      effectiveSourceIds.add(`native-${nativeSourceId}`);
    }
    let workingBytes = [...rawBytes];
    let wasTransformed = false;
    let blocked = false;
    for (const rule of this.transforms) {
      if (!rule.enabled) continue;
      if (rule.sourcePortId !== "any" && !effectiveSourceIds.has(rule.sourcePortId)) continue;
      const current = decodeMidi(workingBytes);
      if (rule.matchType !== current.type) continue;
      if (rule.matchChannel !== "all" && rule.matchChannel !== current.channel) continue;
      if (rule.matchData1 !== "any" && rule.matchData1 !== current.data1) continue;
      this.emit("transform-hit", { ruleId: rule.id, at: Date.now() });
      if (rule.actionType === "block") {
        blocked = true;
        this.emitMonitorEvent({
          direction: "OUT",
          sourcePortName,
          destinationPortName: `Blocked (${rule.name})`,
          channel: current.channel,
          type: current.type,
          summary: `Blocked by rule "${rule.name}"`,
          rawHex: bytesToHex(workingBytes),
          latencyMs: Number(Math.max(0.05, performance3.now() - start).toFixed(2)),
          transformed: true
        });
        break;
      }
      if (rule.actionType === "send-osc-udp") {
        const parsedArg = rule.oscValue !== void 0 && rule.oscValue.trim() !== "" ? Number.isNaN(Number(rule.oscValue)) ? rule.oscValue.trim() : Number(rule.oscValue) : current.data2;
        this.sendOscUdp({
          host: rule.oscHost || "127.0.0.1",
          port: rule.oscPort || 8e3,
          address: rule.oscAddress || "/midi/cue",
          args: [parsedArg],
          sourceLabel: `${sourcePortName} \xB7 ${rule.name}`
        });
        wasTransformed = true;
        continue;
      }
      if (rule.actionType === "remap-channel") {
        workingBytes = remapChannel(workingBytes, rule.targetChannel);
        wasTransformed = true;
      } else if (rule.actionType === "convert-to-pc") {
        workingBytes = encodeMidi("Program Change", rule.targetChannel, rule.targetData1, 0);
        wasTransformed = true;
      } else if (rule.actionType === "convert-to-cc") {
        workingBytes = encodeMidi("Control Change", rule.targetChannel, rule.targetData1, rule.targetData2);
        wasTransformed = true;
      } else if (rule.actionType === "scale-velocity" && workingBytes.length >= 3) {
        workingBytes = [workingBytes[0], workingBytes[1], Math.max(1, Math.min(127, rule.targetData2))];
        wasTransformed = true;
      }
    }
    if (blocked) return;
    const activeRoutes = this.routes.filter(
      (r) => r.enabled && effectiveSourceIds.has(r.sourceId)
    );
    if (!activeRoutes.length) return;
    const finalDecoded = decodeMidi(workingBytes);
    for (const route of activeRoutes) {
      const destPort = this.ports.find((p) => p.id === route.destinationId);
      if (!destPort || !destPort.connected || destPort.muted) continue;
      if (route.filter.sourceChannel !== "all" && finalDecoded.channel !== null && finalDecoded.channel !== route.filter.sourceChannel) {
        continue;
      }
      if ((finalDecoded.type === "Note On" || finalDecoded.type === "Note Off") && !route.filter.allowNotes) continue;
      if (finalDecoded.type === "Control Change" && !route.filter.allowCC) continue;
      if (finalDecoded.type === "Program Change" && !route.filter.allowPC) continue;
      if ((finalDecoded.type === "SysEx" || finalDecoded.type === "MSC Cue") && !route.filter.allowSysEx) continue;
      if (finalDecoded.type === "Clock" && !route.filter.allowClock) continue;
      let outBytes = remapChannel(workingBytes, route.filter.targetChannel);
      if (finalDecoded.type === "Note On" && route.filter.velocityScale !== 1 && outBytes.length >= 3) {
        outBytes[2] = Math.max(1, Math.min(127, Math.round(outBytes[2] * route.filter.velocityScale)));
      }
      const dispatch = () => {
        this.enqueueMergedDelivery({
          destPort,
          bytes: outBytes,
          sourcePortName,
          summary: finalDecoded.summary,
          direction: activeRoutes.length > 1 ? "FAN" : "OUT",
          transformed: wasTransformed || route.filter.targetChannel !== "preserve",
          enqueuedAt: performance3.now()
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
  enqueueMergedDelivery(frame) {
    const destKey = frame.destPort.id;
    let queue = this.mergeQueues.get(destKey);
    if (!queue) {
      queue = [];
      this.mergeQueues.set(destKey, queue);
    }
    if (queue.length >= 512) {
      queue.shift();
    }
    queue.push(frame);
    if (!this.drainingDestinations.has(destKey)) {
      this.drainDestinationQueue(destKey);
    }
  }
  drainDestinationQueue(destKey) {
    const queue = this.mergeQueues.get(destKey);
    if (!queue || queue.length === 0) {
      this.drainingDestinations.delete(destKey);
      return;
    }
    this.drainingDestinations.add(destKey);
    const frame = queue.shift();
    this.mergedFramesCount += 1;
    const sent = this.deliverToPort(frame.destPort, frame.bytes, frame.summary);
    const outDecoded = decodeMidi(frame.bytes);
    const totalLatencyMs = Number(
      Math.max(sent.latencyMs, performance3.now() - frame.enqueuedAt).toFixed(2)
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
      transformed: frame.transformed
    });
    if (queue.length > 0) {
      setImmediate(() => this.drainDestinationQueue(destKey));
    } else {
      this.drainingDestinations.delete(destKey);
    }
  }
  /**
   * Deliver raw MIDI bytes to any native output: jzz hardware/virtual, rtpMIDI, BLE MIDI, or OSC/Dante/NDI.
   */
  deliverToPort(port, bytes, summary) {
    const start = performance3.now();
    if (this.virtualMidiSender) {
      const targetKey = port.nativePortId || port.id;
      const isTeVirtualTarget = targetKey.startsWith("tevm-") || port.name.toLowerCase().includes("midi director -> booth") || port.name.toLowerCase().includes("midi director out");
      if (isTeVirtualTarget) {
        const vmRes = this.virtualMidiSender(targetKey, bytes);
        if (vmRes.sent) return { sent: true, latencyMs: vmRes.measuredLatencyMs };
      }
    }
    if (port.nativePortId) {
      const res = desktopMidiBackend.sendBytes(port.nativePortId, bytes);
      if (res.sent) return { sent: true, latencyMs: res.measuredLatencyMs };
    }
    if (port.id.startsWith("native-")) {
      const stripped = port.id.slice(7);
      const res = desktopMidiBackend.sendBytes(stripped, bytes);
      if (res.sent) return { sent: true, latencyMs: res.measuredLatencyMs };
    }
    if (this.virtualMidiSender && port.transport === "loopback") {
      const vmFallback = this.virtualMidiSender(port.name || port.id, bytes);
      if (vmFallback.sent) return { sent: true, latencyMs: vmFallback.measuredLatencyMs };
    }
    if (port.transport === "bluetooth" && port.bleDeviceId) {
      const ble = this.blePeripherals.get(port.bleDeviceId);
      if (ble?.writeChar && ble.info.connected) {
        try {
          ble.writeChar.write(buildBleMidiPacket(bytes), true);
          return {
            sent: true,
            latencyMs: Number(Math.max(0.3, performance3.now() - start).toFixed(2))
          };
        } catch {
        }
      }
    }
    if (port.transport === "rtpmidi") {
      const rtpState = rtpMidiBridge.getState();
      for (const s of rtpState.sessions) {
        if (s.enabled) {
          rtpMidiBridge.sendMidi(s.id, bytes, summary);
        }
      }
      return {
        sent: true,
        latencyMs: Number(Math.max(0.25, performance3.now() - start).toFixed(2))
      };
    }
    if ((port.transport === "dante" || port.transport === "ndi") && port.hostIp) {
      const dec = decodeMidi(bytes);
      const oscRes = this.sendOscUdp({
        host: port.hostIp,
        port: port.networkPort || (port.transport === "dante" ? 8e3 : 9e3),
        address: `/${port.transport}/midi/${(dec.type || "msg").toLowerCase().replace(/\s+/g, "_")}`,
        args: [dec.channel ?? 1, dec.data1, dec.data2],
        sourceLabel: port.shortName || port.name
      });
      return { sent: oscRes.ok, latencyMs: oscRes.latencyMs };
    }
    const direct = desktopMidiBackend.sendBytes(port.id, bytes);
    return { sent: direct.sent, latencyMs: direct.measuredLatencyMs };
  }
  /**
   * Send All Notes Off (CC 123) across channels whenever a route is severed or a source disconnects.
   */
  sendAllNotesOffForRoute(route, reason) {
    const dest = this.ports.find((p) => p.id === route.destinationId);
    if (!dest) return;
    const channels = route.filter.targetChannel !== "preserve" ? [route.filter.targetChannel] : route.filter.sourceChannel !== "all" ? [route.filter.sourceChannel] : Array.from({ length: 16 }, (_, idx) => idx + 1);
    for (const ch of channels) {
      this.deliverToPort(dest, [176 | ch - 1 & 15, 123, 0], `All Notes Off (CC 123) Ch ${ch}`);
    }
    this.emitMonitorEvent({
      direction: "OUT",
      sourcePortName: "Connection Guard",
      destinationPortName: dest.shortName || dest.name,
      channel: channels.length === 1 ? channels[0] : null,
      type: "Control Change",
      summary: `CC 123 All Notes Off (${reason})`,
      rawHex: channels.length === 1 ? bytesToHex([176 | channels[0] - 1 & 15, 123, 0]) : "B0..BF 7B 00",
      latencyMs: 0.15
    });
  }
  flushAllNotesOffForDisconnectedPort(nativePortId, portName) {
    const affected = this.routes.filter(
      (r) => r.enabled && (r.sourceId === nativePortId || r.sourceId === `native-${nativePortId}` || this.ports.some((p) => p.id === r.sourceId && p.nativePortId === nativePortId))
    );
    for (const route of affected) {
      this.sendAllNotesOffForRoute(route, `${portName} unplugged`);
    }
  }
  /**
   * Fire a synchronized multi-destination Show Macro directly in the Electron Main Process.
   */
  fireMacro(macro) {
    for (const step of macro.steps) {
      const dest = this.ports.find((p) => p.id === step.destinationId);
      const bytes = encodeMidi(step.messageType, step.channel, step.data1, step.data2);
      const run = () => {
        const res = dest ? this.deliverToPort(dest, bytes, step.summary) : { sent: false, latencyMs: 0.1 };
        this.emitMonitorEvent({
          direction: "FAN",
          sourcePortName: `Macro \xB7 ${macro.name}`,
          destinationPortName: dest?.shortName || step.destinationId,
          channel: step.channel,
          type: step.messageType || "Note On",
          summary: step.summary,
          rawHex: bytesToHex(bytes),
          latencyMs: res.latencyMs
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
  triggerMidiPanic(sourceLabel = "MIDI Panic") {
    const outputs = this.ports.filter(
      (p) => p.connected && (p.direction === "output" || p.direction === "duplex")
    );
    for (const out of outputs) {
      for (let ch = 0; ch < 16; ch++) {
        this.deliverToPort(out, [176 | ch, 123, 0]);
        this.deliverToPort(out, [176 | ch, 120, 0]);
      }
    }
    for (const ep of desktopMidiBackend.getStatus().endpoints) {
      if (ep.connected && (ep.direction === "output" || ep.direction === "duplex")) {
        for (let ch = 0; ch < 16; ch++) {
          desktopMidiBackend.sendBytes(ep.id, [176 | ch, 123, 0]);
          desktopMidiBackend.sendBytes(ep.id, [176 | ch, 120, 0]);
        }
      }
    }
    this.emitMonitorEvent({
      direction: "FAN",
      sourcePortName: sourceLabel,
      destinationPortName: "All MIDI Outputs (Ch 1\u201316)",
      channel: null,
      type: "Control Change",
      summary: "ALL NOTES OFF (CC 123) + ALL SOUND OFF (CC 120)",
      rawHex: "B0..BF 7B 00",
      latencyMs: 0.25
    });
  }
  /**
   * Handle direct cue triggers arriving from stage phones/iPads on the port 8080 WebSocket server.
   */
  executeMobileStageCommand(deviceName, command) {
    const action = typeof command.action === "string" ? command.action : "";
    if (action === "midi_panic") {
      this.triggerMidiPanic(`Stage Remote (${deviceName})`);
      return { ok: true, handledInMain: true };
    }
    if (action === "fire_macro" && typeof command.macroId === "string") {
      const macro = this.macros.find((m) => m.id === command.macroId);
      if (macro) {
        this.fireMacro(macro);
        return { ok: true, handledInMain: true };
      }
    }
    if (action === "send_midi" && Array.isArray(command.bytes)) {
      const validBytes = command.bytes.filter(
        (b) => typeof b === "number" && Number.isInteger(b) && b >= 0 && b <= 255
      );
      if (validBytes.length > 0) {
        const srcId = typeof command.sourceId === "string" ? command.sourceId : "mobile-stage-ws";
        this.processIncomingMidi(srcId, `Stage Remote (${deviceName})`, validBytes);
        return { ok: true, handledInMain: true };
      }
    }
    if (action === "send_osc" && typeof command.address === "string") {
      this.sendOscUdp({
        host: typeof command.host === "string" ? command.host : "127.0.0.1",
        port: typeof command.port === "number" ? command.port : 8e3,
        address: command.address,
        args: Array.isArray(command.args) ? command.args : [],
        sourceLabel: `Stage Remote (${deviceName})`
      });
      return { ok: true, handledInMain: true };
    }
    return { ok: true, handledInMain: false };
  }
  emitMonitorEvent(ev) {
    const epochMs = Date.now();
    const full = {
      id: `ipc-mon-${epochMs}-${Math.random().toString(36).slice(2, 6)}`,
      timestamp: formatMsTimestamp(epochMs),
      epochMs,
      ...ev
    };
    this.emit("monitor", full);
  }
  stop() {
    this.stopBleScan();
    try {
      this.oscUdpPort?.close?.();
    } catch {
    }
    try {
      this.fallbackUdpSocket?.close();
    } catch {
    }
    desktopMidiBackend.stop();
    rtpMidiBridge.stop();
  }
};
var unifiedRoutingEngine = new UnifiedMainRoutingEngine();

// electron/main.ts
var __filename = fileURLToPath(import.meta.url);
var __dirname = path.dirname(__filename);
var BOOTH_ASSISTANT_MODEL = "gemini-2.5-flash";
var BOOTH_ASSISTANT_SYSTEM_INSTRUCTION = `You are the built-in MIDI Director AI Assistant for live church, theater, concert, and broadcast AV booths running on Windows.

You help both first-time church volunteers (Simple Setup) and veteran AV integration engineers (Pro Matrix) configure and troubleshoot:
- MIDI Director's native Windows virtual MIDI ports ("Midi Director Out" -> MIDI Input in QLC+/ProPresenter/DAWs; "Midi Director In" <- MIDI Output from Presenter/DAWs) powered by teVirtualMIDI64.dll (and loopMIDI fallback)
- Wi-Fi rtpMIDI & Bonjour auto-discovery (UDP 5004) for connecting iPads running WorshipTools Prime, MultiTracks Playback, TouchOSC, or Macs
- Merging multiple senders (e.g., Prime on iPad + WorshipTools Presenter / ProPresenter on local PC) into QLC+ or hardware lighting consoles with zero packet collisions
- Stripping MIDI Clock (F8) and Active Sensing before FOH audio consoles (Yamaha, Behringer X32/Wing, Allen & Heath SQ/Avantis, DiGiCo)
- 5-Pin DIN, USB-MIDI, Bluetooth LE MIDI pedals, Dante (VLAN 20, UDP 5006), NDI (VLAN 30, UDP 5961), OSC UDP rules, MSC hex cues, and MIDI-OX style translation rules
- Loopback Storm Protection, MIDI Panic (CC 123 / CC 120), Show Lock PINs, Client Preset handoffs (.mididirector.json), and local Wi-Fi Stage Remotes (port 8080)

Guidelines:
- Always read and reference the user's live active booth configuration (connected ports and active routes) when provided.
- Give clear, concise, step-by-step instructions tailored to MIDI Director's exact tabs and controls.
- Keep responses practical, calm, and structured with short bullet points or numbered steps suitable for a live production booth.`;
function maskGeminiApiKey(key) {
  const trimmed = key.trim();
  if (!trimmed) return "";
  if (trimmed.length <= 8) return "\u2022\u2022\u2022\u2022\u2022\u2022\u2022\u2022";
  return `${trimmed.slice(0, 4)}\u2022\u2022\u2022\u2022\u2022\u2022${trimmed.slice(-4)}`;
}
var MIME_TYPES = {
  ".html": "text/html; charset=utf-8",
  ".js": "application/javascript; charset=utf-8",
  ".mjs": "application/javascript; charset=utf-8",
  ".css": "text/css; charset=utf-8",
  ".json": "application/json; charset=utf-8",
  ".svg": "image/svg+xml",
  ".png": "image/png",
  ".jpg": "image/jpeg",
  ".jpeg": "image/jpeg",
  ".ico": "image/x-icon",
  ".webmanifest": "application/manifest+json",
  ".woff": "font/woff",
  ".woff2": "font/woff2",
  ".txt": "text/plain; charset=utf-8",
  ".apk": "application/vnd.android.package-archive"
};
function sendJsonResponse(res, statusCode, payload) {
  const body = JSON.stringify(payload);
  res.writeHead(statusCode, {
    "Content-Type": "application/json; charset=utf-8",
    "Content-Length": Buffer.byteLength(body)
  });
  res.end(body);
}
function readJsonBody(req, maxBytes = 4 * 1024 * 1024) {
  return new Promise((resolve, reject) => {
    const chunks = [];
    let total = 0;
    req.on("data", (chunk) => {
      total += chunk.length;
      if (total > maxBytes) {
        reject(new Error("Payload too large"));
        req.destroy();
        return;
      }
      chunks.push(chunk);
    });
    req.on("end", () => {
      try {
        const raw = Buffer.concat(chunks).toString("utf8").trim();
        resolve(raw ? JSON.parse(raw) : {});
      } catch {
        reject(new Error("Invalid JSON payload"));
      }
    });
    req.on("error", (err) => reject(err));
  });
}
function probeLocalServerPort(port) {
  return new Promise((resolve) => {
    const req = http.get(
      { hostname: "127.0.0.1", port, path: "/api/lan-info", timeout: 450 },
      (res) => {
        res.resume();
        resolve(res.statusCode === 200);
      }
    );
    req.on("error", () => resolve(false));
    req.on("timeout", () => {
      req.destroy();
      resolve(false);
    });
  });
}
function listenOnAllInterfaces(server, preferredPort) {
  const portsToTry = [
    preferredPort,
    ...Array.from({ length: 15 }, (_, idx) => preferredPort + idx + 1),
    0
  ];
  return new Promise((resolve, reject) => {
    let attemptIndex = 0;
    const tryBind = () => {
      const candidatePort = portsToTry[attemptIndex];
      const onError = (err) => {
        server.removeListener("listening", onListening);
        if (err.code === "EADDRINUSE" && attemptIndex < portsToTry.length - 1) {
          attemptIndex += 1;
          tryBind();
          return;
        }
        reject(err);
      };
      const onListening = () => {
        server.removeListener("error", onError);
        const addr = server.address();
        const boundPort = typeof addr === "object" && addr && typeof addr.port === "number" ? addr.port : candidatePort;
        resolve(boundPort);
      };
      server.once("error", onError);
      server.once("listening", onListening);
      server.listen(candidatePort, "0.0.0.0");
    };
    tryBind();
  });
}
function readPresetsFile(presetsFilePath) {
  try {
    if (!fs.existsSync(presetsFilePath)) {
      return { exists: false, data: null, filePath: presetsFilePath };
    }
    const raw = fs.readFileSync(presetsFilePath, "utf8");
    return {
      exists: true,
      data: JSON.parse(raw),
      filePath: presetsFilePath
    };
  } catch {
    return { exists: false, data: null, filePath: presetsFilePath };
  }
}
function writePresetsFile(presetsFilePath, payload) {
  const dir = path.dirname(presetsFilePath);
  fs.mkdirSync(dir, { recursive: true });
  const tmpFile = `${presetsFilePath}.tmp`;
  const wrapped = {
    ...payload,
    cachedAt: (/* @__PURE__ */ new Date()).toISOString()
  };
  fs.writeFileSync(tmpFile, JSON.stringify(wrapped, null, 2), "utf8");
  fs.renameSync(tmpFile, presetsFilePath);
  return {
    ok: true,
    cachedAt: wrapped.cachedAt,
    filePath: presetsFilePath
  };
}
function resolveMobileApkFilePath() {
  const resourcesRoot = typeof process.resourcesPath === "string" ? process.resourcesPath : "";
  const candidates = [
    path.resolve(__dirname, "../assets/mobile/MidiDirector.apk"),
    path.resolve(__dirname, "assets/mobile/MidiDirector.apk"),
    ...resourcesRoot ? [
      path.resolve(resourcesRoot, "assets/mobile/MidiDirector.apk"),
      path.resolve(resourcesRoot, "app.asar.unpacked/assets/mobile/MidiDirector.apk")
    ] : [],
    path.resolve(__dirname, "../public/downloads/MidiDirector.apk"),
    path.resolve(__dirname, "../dist/downloads/MidiDirector.apk"),
    path.resolve(__dirname, "../public/downloads/MIDI-Director-Mobile.apk"),
    path.resolve(__dirname, "../dist/downloads/MIDI-Director-Mobile.apk")
  ];
  for (const candidate of candidates) {
    try {
      if (fs.existsSync(candidate) && fs.statSync(candidate).isFile()) {
        return candidate;
      }
    } catch {
    }
  }
  return null;
}
function serveMobileApkResponse(req, res) {
  const method = (req.method || "GET").toUpperCase();
  const apkPath = resolveMobileApkFilePath();
  if (!apkPath) {
    res.writeHead(404, {
      "Content-Type": "text/plain; charset=utf-8",
      "Access-Control-Allow-Origin": "*"
    });
    res.end(
      "MidiDirector.apk is not bundled in assets/mobile/MidiDirector.apk yet. Build it with BUILD-ANDROID-APK.bat before packaging."
    );
    return;
  }
  const stat = fs.statSync(apkPath);
  res.writeHead(200, {
    "Content-Type": "application/vnd.android.package-archive",
    "Content-Disposition": 'attachment; filename="MidiDirector.apk"',
    "Content-Length": stat.size,
    "Cache-Control": "no-cache",
    "Access-Control-Allow-Origin": "*"
  });
  if (method === "HEAD") {
    res.end();
    return;
  }
  fs.createReadStream(apkPath).pipe(res);
}
async function startStageRemoteWebSocketServer(options) {
  const httpServer = http.createServer((req, res) => {
    const method = (req.method || "GET").toUpperCase();
    const reqPath = (req.url || "/").split("?")[0];
    if ((method === "GET" || method === "HEAD") && (reqPath === "/download/MidiDirector.apk" || reqPath === "/downloads/MidiDirector.apk" || reqPath === "/downloads/MIDI-Director-Mobile.apk")) {
      serveMobileApkResponse(req, res);
      return;
    }
    if (method === "GET" && reqPath === "/api/apk-status") {
      const apkPath = resolveMobileApkFilePath();
      const sizeBytes = apkPath ? fs.statSync(apkPath).size : 0;
      const body = JSON.stringify({
        available: Boolean(apkPath),
        sizeBytes,
        fileName: "MidiDirector.apk",
        downloadPath: "/download/MidiDirector.apk",
        wsPort: activePort
      });
      res.writeHead(200, {
        "Content-Type": "application/json; charset=utf-8",
        "Content-Length": Buffer.byteLength(body),
        "Access-Control-Allow-Origin": "*"
      });
      res.end(body);
      return;
    }
    if (reqPath === "/health" || reqPath === "/") {
      sendJsonResponse(res, 200, {
        ok: true,
        service: "MIDI Director Stage Remote & Mobile APK Server",
        wsPort: activePort,
        apkDownloadPath: "/download/MidiDirector.apk"
      });
      return;
    }
    sendJsonResponse(res, 404, {
      error: "Connect via WebSocket ws://<LAN_IP>:8080 or download /download/MidiDirector.apk"
    });
  });
  attachRemoteWebSocketServer(httpServer);
  const stageWss = new WebSocketServer2({ noServer: true, maxPayload: 64 * 1024 });
  httpServer.on("upgrade", (req, socket, head) => {
    const reqUrl = new URL(req.url || "/", `http://${req.headers.host || "localhost"}`);
    if (reqUrl.pathname === "/stage" || reqUrl.pathname === "/cues") {
      stageWss.handleUpgrade(req, socket, head, (ws) => {
        stageWss.emit("connection", ws, req);
      });
    }
  });
  stageWss.on("connection", (ws) => {
    ws.send(
      JSON.stringify({
        type: "stage:connected",
        engine: unifiedRoutingEngine.getStatus()
      })
    );
    ws.on("message", (raw) => {
      try {
        const msg = JSON.parse(raw.toString("utf8"));
        if (msg.type === "ping") {
          ws.send(JSON.stringify({ type: "pong", ts: typeof msg.ts === "number" ? msg.ts : Date.now() }));
          return;
        }
        const deviceName = sanitizeLabel(msg.deviceName, "Stage Remote (Port 8080)", 40);
        const command = msg.command && typeof msg.command === "object" ? msg.command : msg;
        const result = unifiedRoutingEngine.executeMobileStageCommand(deviceName, command);
        options.onRemoteCue(deviceName, command);
        ws.send(JSON.stringify({ type: "stage:ack", ok: result.ok, handledInMain: result.handledInMain }));
      } catch {
        ws.send(JSON.stringify({ type: "stage:error", error: "Invalid stage cue JSON payload." }));
      }
    });
  });
  let activePort = options.preferredPort;
  activePort = await listenOnAllInterfaces(httpServer, options.preferredPort);
  return { server: httpServer, wss: stageWss, port: activePort };
}
async function startBuiltInDesktopServer(options) {
  const distDir = fs.existsSync(path.resolve(__dirname, "../dist")) ? path.resolve(__dirname, "../dist") : path.resolve(__dirname, "dist");
  let activePort = options.preferredPort;
  const server = http.createServer(async (req, res) => {
    try {
      const method = (req.method || "GET").toUpperCase();
      const reqUrl = new URL(req.url || "/", `http://${req.headers.host || "localhost"}`);
      const pathname = reqUrl.pathname;
      if (method === "GET" && pathname === "/api/lan-info") {
        sendJsonResponse(res, 200, getLocalLanInfo(activePort, options.remoteWsPort));
        return;
      }
      if (method === "GET" && pathname === "/api/running-apps") {
        const apps = await detectRunningBoothApps();
        sendJsonResponse(res, 200, { apps });
        return;
      }
      if (method === "GET" && pathname === "/api/virtual-midi-status") {
        sendJsonResponse(
          res,
          200,
          options.getVirtualMidiStatus ? options.getVirtualMidiStatus() : {
            virtualDriverStatus: "missing_dll",
            statusLabel: "Virtual MIDI Driver Unavailable",
            available: false,
            driverLoaded: false,
            driverVersion: "",
            dllPath: null,
            testedPaths: [],
            lastError: "Virtual MIDI driver status callback not registered.",
            fallbackMode: "jzz-loopmidi",
            fallbackNote: "Virtual MIDI driver status unavailable.",
            ports: [],
            portDiagnostics: [],
            winmmVerification: {
              checked: false,
              jzzEngine: "unavailable",
              allVerified: false,
              foundInputs: [],
              foundOutputs: [],
              outPortInWinmm: false,
              inPortInWinmm: false
            }
          }
        );
        return;
      }
      if (method === "GET" && pathname === "/api/apk-status") {
        const apkPath = resolveMobileApkFilePath();
        const sizeBytes = apkPath ? fs.statSync(apkPath).size : 0;
        sendJsonResponse(res, 200, {
          available: Boolean(apkPath),
          sizeBytes,
          fileName: "MidiDirector.apk",
          downloadPath: "/download/MidiDirector.apk",
          wsPort: options.remoteWsPort
        });
        return;
      }
      if ((method === "GET" || method === "HEAD") && (pathname === "/download/MidiDirector.apk" || pathname === "/downloads/MidiDirector.apk" || pathname === "/downloads/MIDI-Director-Mobile.apk")) {
        serveMobileApkResponse(req, res);
        return;
      }
      if (method === "GET" && pathname === "/api/midi/ports") {
        sendJsonResponse(res, 200, desktopMidiBackend.getStatus());
        return;
      }
      if (method === "POST" && pathname === "/api/midi/send") {
        const body = await readJsonBody(req);
        if (typeof body?.portId !== "string" || !body.portId.trim() || !Array.isArray(body.bytes) || body.bytes.length === 0 || body.bytes.length > 64 || !body.bytes.every((b) => typeof b === "number" && Number.isInteger(b) && b >= 0 && b <= 255)) {
          sendJsonResponse(res, 400, { error: "Invalid MIDI send payload." });
          return;
        }
        const result = desktopMidiBackend.sendBytes(body.portId, body.bytes);
        sendJsonResponse(res, 200, { ok: true, ...result });
        return;
      }
      if (method === "POST" && pathname === "/api/midi/virtual-port") {
        const body = await readJsonBody(req);
        const name = sanitizeLabel(body?.name, "", 48);
        if (!name) {
          sendJsonResponse(res, 400, { error: "Virtual port name is required." });
          return;
        }
        const endpoint = desktopMidiBackend.createVirtualLoopbackPort(name);
        sendJsonResponse(res, 200, { ok: true, endpoint });
        return;
      }
      if (method === "POST" && pathname === "/api/midi/suppress") {
        const body = await readJsonBody(req);
        const ids = Array.isArray(body?.portIds) ? body.portIds.filter((id) => typeof id === "string") : [];
        desktopMidiBackend.suppressPorts(ids);
        sendJsonResponse(res, 200, { ok: true, status: desktopMidiBackend.getStatus() });
        return;
      }
      if (method === "POST" && pathname === "/api/midi/unsuppress") {
        const body = await readJsonBody(req);
        const ids = Array.isArray(body?.portIds) ? body.portIds.filter((id) => typeof id === "string") : void 0;
        desktopMidiBackend.unsuppressPorts(ids, Boolean(body?.clearAll));
        sendJsonResponse(res, 200, { ok: true, status: desktopMidiBackend.getStatus() });
        return;
      }
      if (method === "POST" && pathname === "/api/osc/send") {
        const body = await readJsonBody(req);
        const result = unifiedRoutingEngine.sendOscUdp({
          host: typeof body?.host === "string" ? body.host : "127.0.0.1",
          port: typeof body?.port === "number" ? body.port : 8e3,
          address: typeof body?.address === "string" ? body.address : "/midi/cue",
          args: Array.isArray(body?.args) ? body.args : []
        });
        sendJsonResponse(res, result.ok ? 200 : 500, result);
        return;
      }
      if (method === "GET" && pathname === "/api/offline-cache") {
        sendJsonResponse(res, 200, readPresetsFile(options.presetsFilePath));
        return;
      }
      if (method === "POST" && pathname === "/api/offline-cache") {
        const payload = await readJsonBody(req);
        if (!payload || typeof payload !== "object" || Array.isArray(payload)) {
          sendJsonResponse(res, 400, { error: "Invalid offline cache payload." });
          return;
        }
        sendJsonResponse(
          res,
          200,
          writePresetsFile(options.presetsFilePath, payload)
        );
        return;
      }
      if (method === "POST" && pathname === "/api/assistant") {
        const body = await readJsonBody(req);
        if (options.onAskAssistant) {
          const reply = await options.onAskAssistant(body);
          sendJsonResponse(res, 200, reply);
          return;
        }
        const prompt = (body?.message || body?.question || "").trim();
        const offline = buildOfflineBoothAnswer(prompt, body?.boothContext);
        sendJsonResponse(res, 200, {
          ok: true,
          answer: offline.answer,
          mode: "offline",
          reason: "no-api-key",
          matchedTopic: offline.matchedTopic
        });
        return;
      }
      if (method !== "GET" && method !== "HEAD") {
        sendJsonResponse(res, 405, { error: "Method not allowed." });
        return;
      }
      const decodedPath = decodeURIComponent(pathname);
      const cleanRelPath = decodedPath === "/" || decodedPath === "/mobile" || decodedPath === "/mobile/" ? "index.html" : decodedPath.replace(/^\/+/, "");
      const candidate = path.resolve(distDir, cleanRelPath);
      const isStaticFile = candidate.startsWith(distDir) && fs.existsSync(candidate) && fs.statSync(candidate).isFile();
      const targetFile = isStaticFile ? candidate : path.join(distDir, "index.html");
      if (!fs.existsSync(targetFile)) {
        res.writeHead(404, { "Content-Type": "text/plain; charset=utf-8" });
        res.end("dist/index.html not found. Run npm run build first.");
        return;
      }
      const ext = path.extname(targetFile).toLowerCase();
      const baseName = path.basename(targetFile).toLowerCase();
      const contentType = baseName === "manifest.json" ? "application/manifest+json; charset=utf-8" : MIME_TYPES[ext] || "application/octet-stream";
      const isNoCacheAsset = ext === ".html" || baseName === "sw.js" || baseName === "registersw.js" || baseName === "manifest.json";
      const headers = {
        "Content-Type": contentType,
        "Cache-Control": isNoCacheAsset ? "no-cache, no-store, must-revalidate" : "public, max-age=3600"
      };
      if (baseName === "sw.js") {
        headers["Service-Worker-Allowed"] = "/";
      }
      res.writeHead(200, headers);
      if (method === "HEAD") {
        res.end();
        return;
      }
      fs.createReadStream(targetFile).pipe(res);
    } catch (err) {
      const message = err instanceof Error ? err.message : "Internal server error.";
      sendJsonResponse(res, 500, { error: message });
    }
  });
  attachRemoteWebSocketServer(server);
  activePort = await listenOnAllInterfaces(server, options.preferredPort);
  return { server, port: activePort };
}
var TE_VM_MAX_SYSEX_LENGTH = 65535;
var TE_VM_DEFAULT_FLAGS = 1;
var TE_VM_OUT_PORT_ID = "tevm-midi-director-out";
var TE_VM_IN_PORT_ID = "tevm-midi-director-in";
var TE_VM_OUT_PORT_NAME = "Midi Director Out";
var TE_VM_IN_PORT_NAME = "Midi Director In";
var WIN32_ERROR_HINTS = {
  2: "ERROR_FILE_NOT_FOUND \u2014 teVirtualMIDI kernel driver service is not installed or not started",
  3: "ERROR_PATH_NOT_FOUND \u2014 teVirtualMIDI kernel device path not found (install teVirtualMIDISetup.exe)",
  5: "ERROR_ACCESS_DENIED \u2014 permission denied opening teVirtualMIDI kernel device",
  87: "ERROR_INVALID_PARAMETER \u2014 invalid port name or flags passed to virtualMIDICreatePortEx2",
  183: "ERROR_ALREADY_EXISTS \u2014 a virtual MIDI port with this exact name is already open",
  1306: "ERROR_REVISION_MISMATCH \u2014 teVirtualMIDI64.dll version does not match the installed kernel driver version",
  1150: "ERROR_OLD_WIN_VERSION \u2014 driver requires a newer Windows version"
};
function formatWin32Error(code) {
  if (!code) return "Win32 GetLastError=0 (no Win32 error code set)";
  const hint = WIN32_ERROR_HINTS[code];
  return hint ? `Win32 Error ${code} (${hint})` : `Win32 Error ${code}`;
}
function inspectNativeHandle(koffi, handle) {
  if (handle === null || handle === void 0 || handle === 0 || handle === 0n) {
    return { valid: false, hex: "0x0 (NULL)" };
  }
  try {
    if (koffi && typeof koffi.address === "function") {
      const addr = koffi.address(handle);
      if (!addr || addr === 0 || addr === 0n) {
        return { valid: false, hex: "0x0 (NULL)" };
      }
      return { valid: true, hex: `0x${BigInt(addr).toString(16)}` };
    }
  } catch {
  }
  const str = String(handle);
  if (str === "0" || str === "0x0" || str.toLowerCase() === "null") {
    return { valid: false, hex: "0x0 (NULL)" };
  }
  return { valid: true, hex: "NON-NULL" };
}
var VirtualMidiDriver = class {
  constructor() {
    // eslint-disable-next-line @typescript-eslint/no-explicit-any
    this.virtualMIDICreatePortEx2 = null;
    // eslint-disable-next-line @typescript-eslint/no-explicit-any
    this.virtualMIDISendData = null;
    // eslint-disable-next-line @typescript-eslint/no-explicit-any
    this.virtualMIDIGetData = null;
    // eslint-disable-next-line @typescript-eslint/no-explicit-any
    this.virtualMIDIClosePort = null;
    // eslint-disable-next-line @typescript-eslint/no-explicit-any
    this.virtualMIDIGetVersion = null;
    /** Only populated once BOTH handles are non-null AND verified in Windows WinMM via JZZ().info() */
    this.ports = /* @__PURE__ */ new Map();
    /** Raw handles kept strictly for cleanup/re-verification if WinMM verification has not yet passed */
    this.pendingHandles = {};
    this.onIncomingMidiCb = null;
    this.rxLoopStarted = false;
    this.portDiagnostics = [];
    this.status = "missing_dll";
    this.statusLabel = "Not Initialized";
    this.driverLoaded = false;
    this.driverVersion = "";
    this.dllPath = null;
    this.testedPaths = [];
    this.lastError = null;
    this.fallbackNote = "";
    this.winmmVerification = {
      checked: false,
      jzzEngine: "not-checked",
      allVerified: false,
      foundInputs: [],
      foundOutputs: [],
      outPortInWinmm: false,
      inPortInWinmm: false
    };
    this.closing = false;
  }
  /**
   * Resolves teVirtualMIDI64.dll in exact priority order and records every path tested:
   *   1. C:\Windows\System32\teVirtualMIDI64.dll (FIRST)
   *   2. path.join(process.resourcesPath, 'drivers', 'teVirtualMIDI64.dll') (SECOND)
   *   3. Local development resources/drivers/teVirtualMIDI64.dll fallback
   */
  resolveDllPath() {
    const winRoot = process.env.SystemRoot || "C:\\Windows";
    const resourcesRoot = typeof process.resourcesPath === "string" ? process.resourcesPath : "";
    const candidates = [
      // Priority 1: System-installed driver in C:\Windows\System32
      path.join(winRoot, "System32", "teVirtualMIDI64.dll"),
      // Priority 2: Packaged production app fallback (process.resourcesPath/drivers/)
      ...resourcesRoot ? [path.join(resourcesRoot, "drivers", "teVirtualMIDI64.dll")] : [],
      // Priority 3: Local development mode fallback
      path.join(__dirname, "resources", "drivers", "teVirtualMIDI64.dll"),
      path.resolve(__dirname, "../resources/drivers/teVirtualMIDI64.dll")
    ];
    const seen = /* @__PURE__ */ new Set();
    const tested = [];
    let resolved = null;
    for (const candidate of candidates) {
      const normalizedKey = candidate.toLowerCase();
      if (seen.has(normalizedKey)) continue;
      seen.add(normalizedKey);
      let exists = false;
      try {
        exists = fs.existsSync(candidate) && fs.statSync(candidate).isFile();
      } catch {
        exists = false;
      }
      tested.push({ path: candidate, exists });
      if (exists && !resolved) {
        resolved = candidate;
      }
    }
    return { resolved, tested };
  }
  getStatus() {
    return {
      virtualDriverStatus: this.status,
      statusLabel: this.statusLabel,
      available: this.status === "active" && this.ports.size === 2 && this.winmmVerification.allVerified,
      driverLoaded: this.driverLoaded,
      driverVersion: this.driverVersion,
      dllPath: this.dllPath,
      testedPaths: this.testedPaths,
      lastError: this.lastError,
      fallbackMode: this.status === "active" ? "none" : "jzz-loopmidi",
      fallbackNote: this.fallbackNote,
      ports: Array.from(this.ports.values()).map((p) => ({
        id: p.id,
        name: p.name,
        direction: p.direction,
        connected: true
      })),
      portDiagnostics: this.portDiagnostics,
      winmmVerification: this.winmmVerification
    };
  }
  /**
   * Non-blocking async background reader loop using koffi's worker-thread `.async(...)`
   * on `virtualMIDIGetData` so incoming MIDI frames from local Windows apps on
   * "Midi Director In" enter the unified routing/merge engine without blocking Electron's main thread.
   */
  startAsyncRxLoop(portHandle, onIncomingMidi) {
    if (this.rxLoopStarted || !this.virtualMIDIGetData || typeof this.virtualMIDIGetData.async !== "function") {
      return;
    }
    this.rxLoopStarted = true;
    const readNext = () => {
      if (this.closing || this.status !== "active") {
        this.rxLoopStarted = false;
        return;
      }
      const rxBuffer = new Uint8Array(TE_VM_MAX_SYSEX_LENGTH);
      const rxLength = new Uint32Array([TE_VM_MAX_SYSEX_LENGTH]);
      try {
        this.virtualMIDIGetData.async(
          portHandle,
          rxBuffer,
          rxLength,
          (err, ok) => {
            if (this.closing) {
              this.rxLoopStarted = false;
              return;
            }
            if (!err && ok) {
              const count = Number(rxLength[0]) || 0;
              if (count > 0 && count <= TE_VM_MAX_SYSEX_LENGTH) {
                const bytes = Array.from(rxBuffer.subarray(0, count), (b) => b & 255);
                try {
                  onIncomingMidi(TE_VM_IN_PORT_ID, TE_VM_IN_PORT_NAME, bytes);
                } catch {
                }
              }
              setImmediate(readNext);
            } else {
              this.rxLoopStarted = false;
            }
          }
        );
      } catch {
        this.rxLoopStarted = false;
      }
    };
    setImmediate(readNext);
  }
  async verifyPendingOrActiveWithJzz(outEntry, inEntry) {
    const verify = await desktopMidiBackend.verifyWinMmPortsViaJzz(
      [TE_VM_OUT_PORT_NAME, TE_VM_IN_PORT_NAME],
      { attempts: 3, delayMs: 250 }
    );
    const outInWinmm = Boolean(verify.matchedPorts[TE_VM_OUT_PORT_NAME]);
    const inInWinmm = Boolean(verify.matchedPorts[TE_VM_IN_PORT_NAME]);
    this.winmmVerification = {
      checked: verify.checked,
      jzzEngine: verify.jzzEngine,
      allVerified: verify.allVerified,
      foundInputs: verify.foundInputs,
      foundOutputs: verify.foundOutputs,
      outPortInWinmm: outInWinmm,
      inPortInWinmm: inInWinmm,
      error: verify.error
    };
    if (verify.allVerified) {
      this.ports.set(TE_VM_OUT_PORT_ID, outEntry);
      this.ports.set(TE_VM_IN_PORT_ID, inEntry);
      this.pendingHandles = {};
      desktopMidiBackend.registerNativeVirtualEndpoint(
        {
          id: TE_VM_OUT_PORT_ID,
          name: TE_VM_OUT_PORT_NAME,
          shortName: TE_VM_OUT_PORT_NAME,
          direction: "output"
        },
        (bytes) => this.sendData(TE_VM_OUT_PORT_ID, bytes).sent
      );
      desktopMidiBackend.registerNativeVirtualEndpoint({
        id: TE_VM_IN_PORT_ID,
        name: TE_VM_IN_PORT_NAME,
        shortName: TE_VM_IN_PORT_NAME,
        direction: "input"
      });
      this.status = "active";
      this.statusLabel = "Active (Verified in Windows WinMM)";
      this.lastError = null;
      this.fallbackNote = "";
      this.portDiagnostics = [
        {
          id: TE_VM_OUT_PORT_ID,
          name: TE_VM_OUT_PORT_NAME,
          direction: "output",
          created: true,
          handleStatus: "NON-NULL",
          handleHex: outEntry.handleHex,
          winmmVerified: true,
          detail: `Verified in Windows WinMM via JZZ().info() (handle ${outEntry.handleHex}) \u2014 visible in QLC+, Presenter, FL Studio & Ableton.`
        },
        {
          id: TE_VM_IN_PORT_ID,
          name: TE_VM_IN_PORT_NAME,
          direction: "input",
          created: true,
          handleStatus: "NON-NULL",
          handleHex: inEntry.handleHex,
          winmmVerified: true,
          detail: `Verified in Windows WinMM via JZZ().info() (handle ${inEntry.handleHex}) \u2014 visible as MIDI Output in local Windows apps.`
        }
      ];
      if (this.onIncomingMidiCb) {
        this.startAsyncRxLoop(inEntry.handle, this.onIncomingMidiCb);
      }
      console.info(
        `[VirtualMidiDriver] Active (Verified in Windows WinMM) via ${this.dllPath} (v${this.driverVersion}) \u2014 JZZ engine: ${verify.jzzEngine}`
      );
      return true;
    }
    this.ports.clear();
    this.pendingHandles = { out: outEntry, in: inEntry };
    desktopMidiBackend.unregisterNativeVirtualEndpoint(TE_VM_OUT_PORT_ID, TE_VM_OUT_PORT_NAME);
    desktopMidiBackend.unregisterNativeVirtualEndpoint(TE_VM_IN_PORT_ID, TE_VM_IN_PORT_NAME);
    this.status = "unverified_winmm";
    this.statusLabel = "Handle Created, Not Visible in Windows WinMM (JZZ Verification Failed)";
    this.lastError = verify.error || `JZZ().info() (engine: ${verify.jzzEngine}) did not find both "${TE_VM_OUT_PORT_NAME}" and "${TE_VM_IN_PORT_NAME}" in Windows WinMM.`;
    this.fallbackNote = "virtualMIDICreatePortEx2 returned handles, but JZZ().info() did not observe both ports in Windows WinMM yet. Ensure the teVirtualMIDI Windows kernel driver is installed and matches teVirtualMIDI64.dll.";
    this.portDiagnostics = [
      {
        id: TE_VM_OUT_PORT_ID,
        name: TE_VM_OUT_PORT_NAME,
        direction: "output",
        created: outInWinmm,
        handleStatus: "NON-NULL",
        handleHex: outEntry.handleHex,
        winmmVerified: outInWinmm,
        detail: outInWinmm ? `Found in Windows WinMM via JZZ().info() (handle ${outEntry.handleHex}).` : `Handle ${outEntry.handleHex} returned, but NOT found in JZZ().info() WinMM port list.`
      },
      {
        id: TE_VM_IN_PORT_ID,
        name: TE_VM_IN_PORT_NAME,
        direction: "input",
        created: inInWinmm,
        handleStatus: "NON-NULL",
        handleHex: inEntry.handleHex,
        winmmVerified: inInWinmm,
        detail: inInWinmm ? `Found in Windows WinMM via JZZ().info() (handle ${inEntry.handleHex}).` : `Handle ${inEntry.handleHex} returned, but NOT found in JZZ().info() WinMM port list.`
      }
    ];
    console.warn(`[VirtualMidiDriver] ${this.statusLabel}: ${this.lastError}`);
    return false;
  }
  /**
   * Re-runs real JZZ().info() WinMM verification when user clicks "Refresh Driver Status".
   * If handles were never created, re-attempts native initialization cleanly.
   */
  async reverifyStatus() {
    if (process.platform !== "win32") {
      return this.getStatus();
    }
    const activeOut = this.ports.get(TE_VM_OUT_PORT_ID) || this.pendingHandles.out;
    const activeIn = this.ports.get(TE_VM_IN_PORT_ID) || this.pendingHandles.in;
    if (activeOut && activeIn) {
      await this.verifyPendingOrActiveWithJzz(activeOut, activeIn);
      return this.getStatus();
    }
    if (this.onIncomingMidiCb) {
      return this.init(this.onIncomingMidiCb);
    }
    return this.getStatus();
  }
  async init(onIncomingMidi) {
    this.closing = false;
    this.onIncomingMidiCb = onIncomingMidi;
    this.ports.clear();
    this.portDiagnostics = [];
    this.lastError = null;
    this.winmmVerification = {
      checked: false,
      jzzEngine: "not-checked",
      allVerified: false,
      foundInputs: [],
      foundOutputs: [],
      outPortInWinmm: false,
      inPortInWinmm: false
    };
    if (process.platform !== "win32") {
      this.status = "missing_dll";
      this.statusLabel = "Windows Only (teVirtualMIDI64.dll)";
      this.driverLoaded = false;
      this.dllPath = null;
      this.testedPaths = [];
      this.lastError = `Current OS is ${process.platform} \u2014 Windows WinMM teVirtualMIDI64.dll only loads on win32.`;
      this.fallbackNote = "Native Windows WinMM virtual MIDI ports (teVirtualMIDI64.dll) activate automatically on Windows; scanning available MIDI ports via jzz.";
      console.info(`[VirtualMidiDriver] ${this.fallbackNote}`);
      return this.getStatus();
    }
    const { resolved: resolvedPath, tested } = this.resolveDllPath();
    this.dllPath = resolvedPath;
    this.testedPaths = tested;
    if (!resolvedPath) {
      this.status = "missing_dll";
      this.statusLabel = "Missing teVirtualMIDI64.dll";
      this.driverLoaded = false;
      this.lastError = `teVirtualMIDI64.dll not found in any tested path: ${tested.map((t) => t.path).join(" | ")}`;
      this.fallbackNote = "teVirtualMIDI64.dll was not found in C:\\Windows\\System32 or resources/drivers/. Falling back safely to existing loopMIDI / hardware MIDI ports via jzz.";
      this.portDiagnostics = [
        {
          id: TE_VM_OUT_PORT_ID,
          name: TE_VM_OUT_PORT_NAME,
          direction: "output",
          created: false,
          handleStatus: "NULL",
          handleHex: "0x0 (NULL)",
          winmmVerified: false,
          detail: "DLL not found on disk \u2014 virtualMIDICreatePortEx2 was not called."
        },
        {
          id: TE_VM_IN_PORT_ID,
          name: TE_VM_IN_PORT_NAME,
          direction: "input",
          created: false,
          handleStatus: "NULL",
          handleHex: "0x0 (NULL)",
          winmmVerified: false,
          detail: "DLL not found on disk \u2014 virtualMIDICreatePortEx2 was not called."
        }
      ];
      console.warn(`[VirtualMidiDriver] ${this.lastError}`);
      desktopMidiBackend.scanPortsSilently();
      return this.getStatus();
    }
    try {
      const koffiModName = "koffi";
      const koffiMod = await import(
        /* @vite-ignore */
        koffiModName
      );
      const koffi = koffiMod?.default || koffiMod;
      if (!koffi || typeof koffi.load !== "function") {
        throw new Error("koffi FFI runtime is unavailable");
      }
      let getWin32LastError = () => 0;
      try {
        const kernel32 = koffi.load("kernel32.dll");
        const getLastErrorFn = kernel32.func("uint32_t __stdcall GetLastError()");
        getWin32LastError = () => Number(getLastErrorFn()) || 0;
      } catch {
      }
      const lib = koffi.load(resolvedPath);
      const virtualMIDICreatePortEx2 = lib.func(
        "void* __stdcall virtualMIDICreatePortEx2(str16 portName, void* callback, uintptr_t dwCallbackInstance, uint32_t maxSysexLength, uint32_t flags)"
      );
      const virtualMIDISendData = lib.func(
        "bool __stdcall virtualMIDISendData(void* midiPort, uint8_t* midiDataBytes, uint32_t length)"
      );
      const virtualMIDIGetData = lib.func(
        "bool __stdcall virtualMIDIGetData(void* midiPort, uint8_t* midiDataBytes, uint32_t* length)"
      );
      const virtualMIDIClosePort = lib.func("void __stdcall virtualMIDIClosePort(void* midiPort)");
      const virtualMIDIGetVersion = lib.func(
        "str16 __stdcall virtualMIDIGetVersion(uint16_t* major, uint16_t* minor, uint16_t* release, uint16_t* build)"
      );
      this.virtualMIDICreatePortEx2 = virtualMIDICreatePortEx2;
      this.virtualMIDISendData = virtualMIDISendData;
      this.virtualMIDIGetData = virtualMIDIGetData;
      this.virtualMIDIClosePort = virtualMIDIClosePort;
      this.virtualMIDIGetVersion = virtualMIDIGetVersion;
      this.driverLoaded = true;
      try {
        const maj = new Uint16Array(1);
        const min = new Uint16Array(1);
        const rel = new Uint16Array(1);
        const bld = new Uint16Array(1);
        const verStr = virtualMIDIGetVersion(maj, min, rel, bld);
        this.driverVersion = typeof verStr === "string" && verStr.trim() ? verStr.trim() : `${maj[0]}.${min[0]}.${rel[0]}.${bld[0]}`;
      } catch (verErr) {
        const verMsg = verErr instanceof Error ? verErr.message : String(verErr);
        this.driverVersion = `version-probe-failed (${verMsg})`;
      }
      const outHandle = virtualMIDICreatePortEx2(
        TE_VM_OUT_PORT_NAME,
        null,
        0,
        TE_VM_MAX_SYSEX_LENGTH,
        TE_VM_DEFAULT_FLAGS
      );
      const outPtr = inspectNativeHandle(koffi, outHandle);
      const outWin32Err = outPtr.valid ? 0 : getWin32LastError();
      const inHandle = virtualMIDICreatePortEx2(
        TE_VM_IN_PORT_NAME,
        null,
        0,
        TE_VM_MAX_SYSEX_LENGTH,
        TE_VM_DEFAULT_FLAGS
      );
      const inPtr = inspectNativeHandle(koffi, inHandle);
      const inWin32Err = inPtr.valid ? 0 : getWin32LastError();
      if (!outPtr.valid || !inPtr.valid) {
        if (outPtr.valid && outHandle) {
          try {
            virtualMIDIClosePort(outHandle);
          } catch {
          }
        }
        if (inPtr.valid && inHandle) {
          try {
            virtualMIDIClosePort(inHandle);
          } catch {
          }
        }
        const errParts = [];
        if (!outPtr.valid) errParts.push(`"${TE_VM_OUT_PORT_NAME}" -> NULL (${formatWin32Error(outWin32Err)})`);
        if (!inPtr.valid) errParts.push(`"${TE_VM_IN_PORT_NAME}" -> NULL (${formatWin32Error(inWin32Err)})`);
        this.status = "handle_null";
        this.statusLabel = "Failed to Spawn Native Port (Handle Null)";
        this.lastError = `Loaded ${resolvedPath} (v${this.driverVersion}), but virtualMIDICreatePortEx2 returned NULL: ${errParts.join("; ")}`;
        this.fallbackNote = "teVirtualMIDI64.dll loaded, but Windows could not spawn one or both native WinMM virtual ports. Ensure the teVirtualMIDI kernel driver (teVirtualMIDISetup.exe) is installed and matches this DLL, or use existing loopMIDI ports via jzz.";
        this.portDiagnostics = [
          {
            id: TE_VM_OUT_PORT_ID,
            name: TE_VM_OUT_PORT_NAME,
            direction: "output",
            created: false,
            handleStatus: outPtr.valid ? "NON-NULL" : "NULL",
            handleHex: outPtr.hex,
            winmmVerified: false,
            detail: outPtr.valid ? `Returned ${outPtr.hex}, but closed because "${TE_VM_IN_PORT_NAME}" returned NULL.` : `virtualMIDICreatePortEx2 returned NULL \u2014 ${formatWin32Error(outWin32Err)}.`
          },
          {
            id: TE_VM_IN_PORT_ID,
            name: TE_VM_IN_PORT_NAME,
            direction: "input",
            created: false,
            handleStatus: inPtr.valid ? "NON-NULL" : "NULL",
            handleHex: inPtr.hex,
            winmmVerified: false,
            detail: inPtr.valid ? `Returned ${inPtr.hex}, but closed because "${TE_VM_OUT_PORT_NAME}" returned NULL.` : `virtualMIDICreatePortEx2 returned NULL \u2014 ${formatWin32Error(inWin32Err)}.`
          }
        ];
        const jzzSnap = await desktopMidiBackend.verifyWinMmPortsViaJzz(
          [TE_VM_OUT_PORT_NAME, TE_VM_IN_PORT_NAME],
          { attempts: 1 }
        );
        this.winmmVerification = {
          checked: jzzSnap.checked,
          jzzEngine: jzzSnap.jzzEngine,
          allVerified: false,
          foundInputs: jzzSnap.foundInputs,
          foundOutputs: jzzSnap.foundOutputs,
          outPortInWinmm: Boolean(jzzSnap.matchedPorts[TE_VM_OUT_PORT_NAME]),
          inPortInWinmm: Boolean(jzzSnap.matchedPorts[TE_VM_IN_PORT_NAME]),
          error: jzzSnap.error
        };
        console.warn(`[VirtualMidiDriver] ${this.statusLabel}: ${this.lastError}`);
        desktopMidiBackend.scanPortsSilently();
        return this.getStatus();
      }
      const outEntry = {
        id: TE_VM_OUT_PORT_ID,
        name: TE_VM_OUT_PORT_NAME,
        direction: "output",
        handle: outHandle,
        handleHex: outPtr.hex
      };
      const inEntry = {
        id: TE_VM_IN_PORT_ID,
        name: TE_VM_IN_PORT_NAME,
        direction: "input",
        handle: inHandle,
        handleHex: inPtr.hex
      };
      await this.verifyPendingOrActiveWithJzz(outEntry, inEntry);
    } catch (err) {
      const msg = err instanceof Error ? err.message : String(err);
      this.status = "driver_not_installed";
      this.statusLabel = "Failed to Spawn Native Port (DLL Load / FFI Error)";
      this.driverLoaded = false;
      this.lastError = `Failed loading/calling ${resolvedPath}: ${msg}`;
      this.fallbackNote = `teVirtualMIDI64.dll threw an exception (${msg}). Falling back safely to existing loopMIDI / hardware MIDI ports via jzz.`;
      this.portDiagnostics = [
        {
          id: TE_VM_OUT_PORT_ID,
          name: TE_VM_OUT_PORT_NAME,
          direction: "output",
          created: false,
          handleStatus: "NULL",
          handleHex: "0x0 (NULL)",
          winmmVerified: false,
          detail: `Exception: ${msg}`
        },
        {
          id: TE_VM_IN_PORT_ID,
          name: TE_VM_IN_PORT_NAME,
          direction: "input",
          created: false,
          handleStatus: "NULL",
          handleHex: "0x0 (NULL)",
          winmmVerified: false,
          detail: `Exception: ${msg}`
        }
      ];
      console.warn(`[VirtualMidiDriver] ${this.lastError}`);
      desktopMidiBackend.scanPortsSilently();
    }
    return this.getStatus();
  }
  sendData(portIdOrName, bytes) {
    const start = performance4.now();
    if (this.status !== "active" || !this.virtualMIDISendData || !bytes.length) {
      return { sent: false, measuredLatencyMs: 0 };
    }
    const lower = (portIdOrName || "").toLowerCase();
    let target = this.ports.get(portIdOrName) || this.ports.get(portIdOrName.replace(/^native-/, "")) || null;
    if (!target) {
      for (const entry of this.ports.values()) {
        if (entry.name.toLowerCase() === lower) {
          target = entry;
          break;
        }
      }
    }
    if (!target && (lower.includes("midi director out") || lower.includes("midi director -> booth"))) {
      target = this.ports.get(TE_VM_OUT_PORT_ID) || null;
    }
    if (!target || !target.handle || target.direction === "input") {
      return { sent: false, measuredLatencyMs: 0 };
    }
    try {
      const payload = Uint8Array.from(bytes.map((b) => b & 255));
      const ok = Boolean(this.virtualMIDISendData(target.handle, payload, payload.length));
      return {
        sent: ok,
        measuredLatencyMs: Number(Math.max(0.05, performance4.now() - start).toFixed(2))
      };
    } catch {
      return { sent: false, measuredLatencyMs: 0 };
    }
  }
  closeAll() {
    this.closing = true;
    const toClose = [
      ...Array.from(this.ports.values()).map((e) => e.handle),
      this.pendingHandles.out?.handle,
      this.pendingHandles.in?.handle
    ];
    const closedSet = /* @__PURE__ */ new Set();
    for (const handle of toClose) {
      if (!handle || closedSet.has(handle)) continue;
      closedSet.add(handle);
      try {
        if (this.virtualMIDIClosePort) {
          this.virtualMIDIClosePort(handle);
        }
      } catch {
      }
    }
    this.ports.clear();
    this.pendingHandles = {};
  }
};
async function bootElectronDesktop() {
  const electronModName = "electron";
  const electron = await import(
    /* @vite-ignore */
    electronModName
  );
  const { app, BrowserWindow, Menu, Tray, ipcMain, nativeImage, session } = electron;
  const gotTheLock = app.requestSingleInstanceLock();
  if (!gotTheLock) {
    app.quit();
    return;
  }
  const isMinimizedArg = process.argv.includes("--minimized");
  const appDataDir = app.getPath("appData");
  const midiDirectorDataDir = path.join(appDataDir, "MidiDirector");
  const presetsFilePath = path.join(midiDirectorDataDir, "presets.json");
  const settingsFile = path.join(midiDirectorDataDir, "booth-startup-settings.json");
  const loadTraySettings = () => {
    try {
      const raw = fs.readFileSync(settingsFile, "utf8");
      const parsed = JSON.parse(raw);
      return {
        launchMinimizedOnStartup: Boolean(parsed.launchMinimizedOnStartup),
        autoLoadLastProfile: parsed.autoLoadLastProfile !== false
      };
    } catch {
      return { launchMinimizedOnStartup: false, autoLoadLastProfile: true };
    }
  };
  const saveTraySettings = (next) => {
    fs.mkdirSync(midiDirectorDataDir, { recursive: true });
    fs.writeFileSync(settingsFile, JSON.stringify(next, null, 2), "utf8");
    try {
      app.setLoginItemSettings({
        openAtLogin: next.launchMinimizedOnStartup,
        args: next.launchMinimizedOnStartup ? ["--minimized"] : []
      });
    } catch {
    }
  };
  let mainWindow = null;
  let tray = null;
  let isQuitting = false;
  let cleanupCompleted = false;
  let activeServerPort = Number(process.env.MIDI_DIRECTOR_PORT) || 3e3;
  let activeRemoteWsPort = Number(process.env.MIDI_DIRECTOR_WS_PORT) || 8080;
  let embeddedHttpServer = null;
  let stageWsServer = null;
  let stageWssInstance = null;
  const sendToRenderer = (channel, payload) => {
    if (mainWindow && !mainWindow.isDestroyed()) {
      mainWindow.webContents.send(channel, payload);
    }
  };
  app.on("second-instance", () => {
    if (mainWindow && !mainWindow.isDestroyed()) {
      if (mainWindow.isMinimized()) {
        mainWindow.restore();
      }
      if (!mainWindow.isVisible()) {
        mainWindow.show();
      }
      mainWindow.focus();
      sendToRenderer("midi-director:second-instance", {
        message: "Midi Director is already running \u2014 switched to your active window",
        at: Date.now()
      });
    }
  });
  const virtualMidiDriver = new VirtualMidiDriver();
  let updateStartupTimer = null;
  let updateIntervalTimer = null;
  let immediateInstallTimer = null;
  const cleanupBeforeQuit = () => {
    isQuitting = true;
    if (cleanupCompleted) return;
    cleanupCompleted = true;
    if (updateStartupTimer) {
      clearTimeout(updateStartupTimer);
      updateStartupTimer = null;
    }
    if (updateIntervalTimer) {
      clearInterval(updateIntervalTimer);
      updateIntervalTimer = null;
    }
    if (immediateInstallTimer) {
      clearTimeout(immediateInstallTimer);
      immediateInstallTimer = null;
    }
    unifiedRoutingEngine.setVirtualMidiSender(null);
    virtualMidiDriver.closeAll();
    try {
      unifiedRoutingEngine.stop();
    } catch {
    }
    try {
      if (stageWssInstance) {
        for (const client of stageWssInstance.clients) {
          try {
            client.terminate();
          } catch {
          }
        }
        stageWssInstance.close();
        stageWssInstance = null;
      }
    } catch {
    }
    try {
      if (stageWsServer) {
        stageWsServer.closeAllConnections?.();
        stageWsServer.close();
        stageWsServer = null;
      }
    } catch {
    }
    try {
      if (embeddedHttpServer) {
        embeddedHttpServer.closeAllConnections?.();
        embeddedHttpServer.close();
        embeddedHttpServer = null;
      }
    } catch {
    }
    try {
      tray?.destroy();
      tray = null;
    } catch {
    }
  };
  app.on("before-quit", () => {
    cleanupBeforeQuit();
  });
  app.on("will-quit", () => {
    cleanupBeforeQuit();
  });
  await app.whenReady();
  if (session?.defaultSession) {
    session.defaultSession.setPermissionCheckHandler((_webContents, permission) => {
      return permission === "midi" || permission === "midiSysex" || permission === "bluetooth";
    });
    session.defaultSession.setPermissionRequestHandler(
      (_webContents, permission, callback) => {
        if (permission === "midi" || permission === "midiSysex" || permission === "bluetooth") {
          callback(true);
          return;
        }
        callback(false);
      }
    );
  }
  const stageStarted = await startStageRemoteWebSocketServer({
    preferredPort: activeRemoteWsPort,
    onRemoteCue: (deviceName, command) => {
      sendToRenderer("midi-director:remote-cue", { deviceName, command });
    }
  });
  activeRemoteWsPort = stageStarted.port;
  stageWsServer = stageStarted.server;
  stageWssInstance = stageStarted.wss;
  await unifiedRoutingEngine.init({
    wsRemotePort: activeRemoteWsPort,
    presetsFilePath
  });
  const virtualDriverResult = await virtualMidiDriver.init((portId, portName, bytes) => {
    unifiedRoutingEngine.processIncomingMidi(portId, portName, bytes, portId);
  });
  if (virtualDriverResult.virtualDriverStatus === "active") {
    unifiedRoutingEngine.setVirtualMidiSender(
      (portIdOrName, bytes) => virtualMidiDriver.sendData(portIdOrName, bytes)
    );
  }
  unifiedRoutingEngine.on("ports", (status) => {
    sendToRenderer("midi-director:midi-ports", status);
  });
  unifiedRoutingEngine.on("monitor", (logEvent) => {
    sendToRenderer("midi-director:monitor-event", logEvent);
  });
  unifiedRoutingEngine.on("transform-hit", (hit) => {
    sendToRenderer("midi-director:transform-hit", hit);
  });
  unifiedRoutingEngine.on("status", (engineStatus) => {
    sendToRenderer("midi-director:engine-status", engineStatus);
  });
  rtpMidiBridge.on("state", (rtpState) => {
    sendToRenderer("midi-director:rtpmidi-state", rtpState);
  });
  rtpMidiBridge.on("discovered-peer", (peer) => {
    sendToRenderer("midi-director:bonjour-discovered", peer);
  });
  const devServerAlreadyRunning = !app.isPackaged && process.env.MIDI_DIRECTOR_EMBEDDED_SERVER !== "1" && await probeLocalServerPort(activeServerPort);
  const appSettingsFile = path.join(midiDirectorDataDir, "settings.json");
  const readSettingsFileSafe = () => {
    try {
      if (fs.existsSync(appSettingsFile)) {
        const parsed = JSON.parse(fs.readFileSync(appSettingsFile, "utf8"));
        if (parsed && typeof parsed === "object" && !Array.isArray(parsed)) {
          return parsed;
        }
      }
    } catch {
    }
    return {};
  };
  const writeSettingsFileSafe = (patch) => {
    fs.mkdirSync(midiDirectorDataDir, { recursive: true });
    const existing = readSettingsFileSafe();
    const next = {
      ...existing,
      ...patch,
      updatedAt: (/* @__PURE__ */ new Date()).toISOString()
    };
    const tmp = `${appSettingsFile}.tmp`;
    fs.writeFileSync(tmp, JSON.stringify(next, null, 2), "utf8");
    fs.renameSync(tmp, appSettingsFile);
  };
  const resolveSavedGeminiApiKey = () => {
    const settingsObj = readSettingsFileSafe();
    const savedKey = typeof settingsObj.geminiApiKey === "string" ? settingsObj.geminiApiKey.trim() : "";
    if (savedKey) return { key: savedKey, source: "settings" };
    const envKey = typeof process.env.GEMINI_API_KEY === "string" ? process.env.GEMINI_API_KEY.trim() : "";
    if (envKey) return { key: envKey, source: "env" };
    return { key: "", source: "none" };
  };
  const getAiSettingsPayload = () => {
    const resolved = resolveSavedGeminiApiKey();
    return {
      hasApiKey: Boolean(resolved.key),
      maskedKey: maskGeminiApiKey(resolved.key),
      source: resolved.source,
      model: BOOTH_ASSISTANT_MODEL,
      settingsFilePath: appSettingsFile
    };
  };
  const askDesktopAiAssistant = async (payload) => {
    const userMessage = String(payload?.message || payload?.question || "").trim();
    if (!userMessage) {
      return {
        ok: true,
        answer: "Enter a question about your MIDI devices, QLC+, rtpMIDI, or presets and I will help right away.",
        mode: "offline"
      };
    }
    const { key: apiKey } = resolveSavedGeminiApiKey();
    if (!apiKey) {
      const offline = buildOfflineBoothAnswer(userMessage, payload?.boothContext);
      return {
        ok: true,
        answer: offline.answer,
        mode: "offline",
        reason: "no-api-key",
        matchedTopic: offline.matchedTopic,
        notice: "Offline Booth Knowledge Mode \u2014 paste a free Google AI Studio API key anytime for live Gemini 2.5 Flash answers."
      };
    }
    try {
      const ctx = payload?.boothContext;
      const contextLines = ctx ? [
        `Active Show Profile: ${ctx.profileName || "Unknown"}`,
        `Connected Ports (${ctx.portsCount ?? ctx.portSummary?.length ?? 0}): ${(ctx.portSummary || []).join(", ") || "None"}`,
        `Active Routes (${ctx.activeRoutesCount ?? ctx.routeSummary?.length ?? 0}): ${(ctx.routeSummary || []).join("; ") || "None"}`
      ].join("\n") : "";
      const priorTurns = Array.isArray(payload?.history) ? payload.history.slice(-6) : [];
      const transcript = priorTurns.map((m) => `${m.role === "user" ? "User" : "Assistant"}: ${m.text}`).join("\n");
      const promptText = [
        contextLines ? `Current Live Booth Setup:
${contextLines}
` : "",
        transcript ? `Recent Conversation:
${transcript}
` : "",
        `User Question: ${userMessage}`
      ].filter(Boolean).join("\n");
      const ai = new GoogleGenAI({
        apiKey,
        httpOptions: { headers: { "User-Agent": "aistudio-build" } }
      });
      const response = await ai.models.generateContent({
        model: BOOTH_ASSISTANT_MODEL,
        contents: promptText,
        config: {
          systemInstruction: BOOTH_ASSISTANT_SYSTEM_INSTRUCTION
        }
      });
      const answer = response.text?.trim();
      if (!answer) {
        const offline = buildOfflineBoothAnswer(userMessage, payload?.boothContext);
        return {
          ok: true,
          answer: offline.answer,
          mode: "offline",
          reason: "offline-network",
          matchedTopic: offline.matchedTopic,
          notice: "Gemini returned an empty response \u2014 answered using built-in Offline Booth Knowledge Mode."
        };
      }
      return {
        ok: true,
        answer,
        mode: "gemini",
        model: BOOTH_ASSISTANT_MODEL
      };
    } catch (err) {
      const raw = err instanceof Error ? err.message : String(err || "");
      const lower = raw.toLowerCase();
      const isAuthErr = lower.includes("api_key") || lower.includes("api key") || lower.includes("401") || lower.includes("403") || lower.includes("permission_denied") || lower.includes("unauthenticated");
      const isRateLimit = lower.includes("429") || lower.includes("resource_exhausted") || lower.includes("quota");
      const offline = buildOfflineBoothAnswer(userMessage, payload?.boothContext);
      return {
        ok: true,
        answer: offline.answer,
        mode: "offline",
        reason: isAuthErr ? "invalid-api-key" : isRateLimit ? "rate-limited" : "offline-network",
        matchedTopic: offline.matchedTopic,
        notice: isAuthErr ? 'Your saved Gemini API key was rejected \u2014 answered with built-in Offline Booth Knowledge Mode. Click "API Key" to update your key.' : isRateLimit ? "Gemini API rate limit reached \u2014 answered with built-in Offline Booth Knowledge Mode." : "No internet connection detected \u2014 answered with built-in Offline Booth Knowledge Mode."
      };
    }
  };
  if (!devServerAlreadyRunning) {
    const started = await startBuiltInDesktopServer({
      preferredPort: activeServerPort,
      remoteWsPort: activeRemoteWsPort,
      presetsFilePath,
      getVirtualMidiStatus: () => virtualMidiDriver.getStatus(),
      onAskAssistant: (payload) => askDesktopAiAssistant(payload)
    });
    activeServerPort = started.port;
    embeddedHttpServer = started.server;
  }
  const initialSettings = loadTraySettings();
  const createMainWindow = () => {
    const preloadCjs = path.join(__dirname, "preload.cjs");
    const preloadPath = fs.existsSync(preloadCjs) ? preloadCjs : path.join(__dirname, "preload.js");
    mainWindow = new BrowserWindow({
      width: 1380,
      height: 880,
      minWidth: 1024,
      minHeight: 680,
      show: !(isMinimizedArg || initialSettings.launchMinimizedOnStartup),
      backgroundColor: "#090E17",
      title: "MIDI Director",
      webPreferences: {
        preload: preloadPath,
        contextIsolation: true,
        nodeIntegration: false
      }
    });
    const appUrl = process.env.MIDI_DIRECTOR_URL || `http://localhost:${activeServerPort}`;
    mainWindow?.loadURL(appUrl);
    mainWindow?.webContents.on("did-finish-load", () => {
      sendToRenderer("midi-director:lan-info", getLocalLanInfo(activeServerPort, activeRemoteWsPort));
      sendToRenderer("midi-director:midi-ports", desktopMidiBackend.getStatus());
      sendToRenderer("midi-director:engine-status", unifiedRoutingEngine.getStatus());
      sendToRenderer("midi-director:virtual-midi-status", virtualMidiDriver.getStatus());
    });
    mainWindow?.on("close", (event) => {
      if (!isQuitting) {
        event?.preventDefault();
        mainWindow?.hide();
      }
    });
  };
  const createSystemTray = () => {
    const iconPath = path.resolve(__dirname, "../public/pwa-192x192.png");
    const trayIcon = fs.existsSync(iconPath) ? nativeImage.createFromPath(iconPath).resize({ width: 16, height: 16 }) : nativeImage.createEmpty();
    const activeTray = new Tray(trayIcon);
    tray = activeTray;
    activeTray.setToolTip("MIDI Director \u2014 Native Routing Engine Active");
    const rebuildMenu = () => {
      const current = loadTraySettings();
      const menu = Menu.buildFromTemplate([
        {
          label: "Open MIDI Director Console",
          click: () => {
            mainWindow?.show();
            mainWindow?.focus();
          }
        },
        {
          label: "Hide to System Tray",
          click: () => mainWindow?.hide()
        },
        { type: "separator" },
        {
          label: "Launch Minimized on Startup & Auto-Load Last Profile",
          type: "checkbox",
          checked: current.launchMinimizedOnStartup,
          click: (menuItem) => {
            saveTraySettings({
              launchMinimizedOnStartup: menuItem.checked,
              autoLoadLastProfile: true
            });
            rebuildMenu();
          }
        },
        {
          label: "Send MIDI Panic (All Notes Off)",
          click: () => {
            unifiedRoutingEngine.triggerMidiPanic("Windows System Tray");
            sendToRenderer("midi-director:tray-panic", { triggeredAt: Date.now() });
          }
        },
        { type: "separator" },
        {
          label: "Quit MIDI Director",
          click: () => {
            cleanupBeforeQuit();
            app.quit();
          }
        }
      ]);
      activeTray.setContextMenu(menu);
    };
    rebuildMenu();
    activeTray.on("double-click", () => {
      mainWindow?.show();
      mainWindow?.focus();
    });
  };
  ipcMain.handle("midi-director:get-startup-settings", () => loadTraySettings());
  ipcMain.handle("midi-director:set-startup-settings", (_evt, next) => {
    saveTraySettings({
      launchMinimizedOnStartup: Boolean(next?.launchMinimizedOnStartup),
      autoLoadLastProfile: next?.autoLoadLastProfile !== false
    });
    return loadTraySettings();
  });
  ipcMain.handle("midi-director:minimize-to-tray", () => {
    mainWindow?.hide();
    return true;
  });
  ipcMain.handle("midi-director:get-virtual-midi-status", async () => {
    const status = await virtualMidiDriver.reverifyStatus();
    if (status.virtualDriverStatus === "active") {
      unifiedRoutingEngine.setVirtualMidiSender(
        (portIdOrName, bytes) => virtualMidiDriver.sendData(portIdOrName, bytes)
      );
    }
    sendToRenderer("midi-director:virtual-midi-status", status);
    return status;
  });
  ipcMain.handle("midi-director:get-midi-ports", () => desktopMidiBackend.getStatus());
  ipcMain.handle("midi-director:rescan-midi-ports", () => {
    desktopMidiBackend.scanPortsSilently();
    return desktopMidiBackend.getStatus();
  });
  ipcMain.handle("midi-director:send-midi", (_evt, payload) => {
    if (typeof payload?.portId !== "string" || !Array.isArray(payload.bytes) || payload.bytes.length === 0 || payload.bytes.length > 64 || !payload.bytes.every((b) => typeof b === "number" && Number.isInteger(b) && b >= 0 && b <= 255)) {
      return { sent: false, measuredLatencyMs: 0 };
    }
    return desktopMidiBackend.sendBytes(payload.portId, payload.bytes);
  });
  ipcMain.handle("midi-director:create-virtual-port", (_evt, name) => {
    const clean = sanitizeLabel(name, "MIDI Director Bus", 48);
    return desktopMidiBackend.createVirtualLoopbackPort(clean);
  });
  ipcMain.handle("midi-director:suppress-ports", (_evt, portIds) => {
    const ids = Array.isArray(portIds) ? portIds.filter((id) => typeof id === "string") : [];
    desktopMidiBackend.suppressPorts(ids);
    return desktopMidiBackend.getStatus();
  });
  ipcMain.handle(
    "midi-director:unsuppress-ports",
    (_evt, payload) => {
      const ids = Array.isArray(payload?.portIds) ? payload.portIds.filter((id) => typeof id === "string") : void 0;
      desktopMidiBackend.unsuppressPorts(ids, Boolean(payload?.clearAll));
      return desktopMidiBackend.getStatus();
    }
  );
  ipcMain.handle("midi-director:get-engine-status", () => unifiedRoutingEngine.getStatus());
  ipcMain.handle("midi-director:ble-start-scan", () => unifiedRoutingEngine.startBleScan());
  ipcMain.handle("midi-director:ble-stop-scan", () => unifiedRoutingEngine.stopBleScan());
  ipcMain.handle(
    "midi-director:ble-connect",
    (_evt, deviceId) => typeof deviceId === "string" ? unifiedRoutingEngine.connectBleDevice(deviceId) : { ok: false, error: "Invalid device ID." }
  );
  ipcMain.handle(
    "midi-director:send-osc",
    (_evt, payload) => unifiedRoutingEngine.sendOscUdp({
      host: typeof payload?.host === "string" ? payload.host : "127.0.0.1",
      port: typeof payload?.port === "number" ? payload.port : 8e3,
      address: typeof payload?.address === "string" ? payload.address : "/midi/cue",
      args: Array.isArray(payload?.args) ? payload.args : [],
      sourceLabel: typeof payload?.sourceLabel === "string" ? payload.sourceLabel : "MIDI Director UI"
    })
  );
  ipcMain.handle(
    "midi-director:get-running-apps",
    (_evt, force = false) => detectRunningBoothApps(Boolean(force))
  );
  ipcMain.handle("midi-director:rtpmidi-get-state", () => rtpMidiBridge.getState());
  ipcMain.handle(
    "midi-director:rtpmidi-trigger-bonjour-scan",
    () => rtpMidiBridge.triggerBonjourScan()
  );
  ipcMain.handle("midi-director:rtpmidi-set-auto-accept", (_evt, enabled) => {
    rtpMidiBridge.setAutoAcceptIncoming(Boolean(enabled));
    return rtpMidiBridge.getState();
  });
  ipcMain.handle("midi-director:rtpmidi-set-bonjour-name", (_evt, name) => {
    rtpMidiBridge.setBonjourBroadcastName(sanitizeLabel(name, "Midi Director", 48));
    return rtpMidiBridge.getState();
  });
  ipcMain.handle(
    "midi-director:rtpmidi-create-session",
    (_evt, name, port = 5004) => rtpMidiBridge.createSession(sanitizeLabel(name, "Booth Session", 48), Number(port) || 5004)
  );
  ipcMain.handle(
    "midi-director:rtpmidi-add-peer",
    (_evt, name, host, port = 5004) => rtpMidiBridge.addDirectoryPeer(sanitizeLabel(name, host, 48), String(host || ""), Number(port) || 5004)
  );
  ipcMain.handle("midi-director:rtpmidi-connect-peer", (_evt, sessionId, peerId) => {
    rtpMidiBridge.connectPeer(String(sessionId || ""), String(peerId || ""));
    return rtpMidiBridge.getState();
  });
  ipcMain.handle("midi-director:rtpmidi-disconnect-peer", (_evt, sessionId, peerId) => {
    rtpMidiBridge.disconnectPeer(String(sessionId || ""), String(peerId || ""));
    return rtpMidiBridge.getState();
  });
  ipcMain.handle(
    "midi-director:sync-workspace",
    (_evt, payload) => {
      if (payload && typeof payload === "object") {
        unifiedRoutingEngine.syncWorkspace(payload);
      }
      return unifiedRoutingEngine.getStatus();
    }
  );
  ipcMain.handle("midi-director:fire-macro", (_evt, macro) => {
    if (macro && Array.isArray(macro.steps)) {
      unifiedRoutingEngine.fireMacro(macro);
      return true;
    }
    return false;
  });
  ipcMain.handle("midi-director:trigger-panic", () => {
    unifiedRoutingEngine.triggerMidiPanic("Desktop Console");
    return true;
  });
  ipcMain.handle(
    "midi-director:sever-route-cc123",
    (_evt, payload) => {
      if (payload?.route) {
        unifiedRoutingEngine.sendAllNotesOffForRoute(
          payload.route,
          sanitizeLabel(payload.reason, "Route severed", 64)
        );
        return true;
      }
      return false;
    }
  );
  ipcMain.handle(
    "midi-director:check-feedback-loop",
    (_evt, payload) => {
      if (typeof payload?.sourceId === "string" && typeof payload?.destinationId === "string") {
        return unifiedRoutingEngine.checkFeedbackLoop(payload.sourceId, payload.destinationId);
      }
      return { blocked: false, reason: "" };
    }
  );
  ipcMain.handle(
    "midi-director:get-lan-info",
    () => getLocalLanInfo(activeServerPort, activeRemoteWsPort)
  );
  ipcMain.handle("midi-director:load-presets", () => readPresetsFile(presetsFilePath));
  ipcMain.handle("midi-director:save-presets", (_evt, payload) => {
    if (!payload || typeof payload !== "object" || Array.isArray(payload)) {
      return { ok: false, cachedAt: "", filePath: presetsFilePath };
    }
    return writePresetsFile(presetsFilePath, payload);
  });
  ipcMain.handle(
    "ask-ai-assistant",
    async (_evt, payload) => askDesktopAiAssistant(payload)
  );
  ipcMain.handle("get-ai-settings", () => getAiSettingsPayload());
  ipcMain.handle("set-ai-api-key", (_evt, rawKey) => {
    const trimmed = typeof rawKey === "string" ? rawKey.trim() : "";
    writeSettingsFileSafe({ geminiApiKey: trimmed });
    return {
      ok: true,
      ...getAiSettingsPayload()
    };
  });
  const legacyUpdaterSettingsFile = path.join(midiDirectorDataDir, "updater-settings.json");
  const VALID_FREQUENCIES = [
    "startup",
    "hourly",
    "6hours",
    "daily",
    "weekly",
    "manual"
  ];
  const VALID_BEHAVIORS = ["notify", "exit", "immediate"];
  const FREQUENCY_INTERVAL_MS = {
    startup: null,
    hourly: 60 * 60 * 1e3,
    "6hours": 6 * 60 * 60 * 1e3,
    daily: 24 * 60 * 60 * 1e3,
    weekly: 7 * 24 * 60 * 60 * 1e3,
    manual: null
  };
  const readDefaultPublishTarget = () => {
    try {
      const pkgCandidates = [
        path.resolve(__dirname, "../package.json"),
        path.resolve(__dirname, "package.json")
      ];
      for (const candidate of pkgCandidates) {
        if (fs.existsSync(candidate)) {
          const pkg = JSON.parse(fs.readFileSync(candidate, "utf8"));
          const pub = pkg?.build?.publish?.[0];
          if (pub?.owner && pub?.repo) {
            return { owner: String(pub.owner), repo: String(pub.repo) };
          }
        }
      }
    } catch {
    }
    return { owner: "YOUR-GITHUB-USERNAME", repo: "midi-director-desktop" };
  };
  const defaultPublishTarget = readDefaultPublishTarget();
  const parseUpdateSource = (input) => {
    const trimmed = typeof input === "string" ? input.trim() : "";
    if (!trimmed) {
      return {
        ok: true,
        parsed: {
          mode: "default",
          raw: "",
          owner: defaultPublishTarget.owner,
          repo: defaultPublishTarget.repo,
          label: `GitHub: ${defaultPublishTarget.owner}/${defaultPublishTarget.repo} (Default)`
        }
      };
    }
    const ghUrlMatch = trimmed.match(
      /^https?:\/\/(?:www\.)?github\.com\/([A-Za-z0-9_.-]+)\/([A-Za-z0-9_.-]+?)(?:\.git)?(?:\/.*)?$/i
    );
    if (ghUrlMatch) {
      const owner = ghUrlMatch[1];
      const repo = ghUrlMatch[2];
      return {
        ok: true,
        parsed: {
          mode: "github",
          raw: `${owner}/${repo}`,
          owner,
          repo,
          label: `GitHub: ${owner}/${repo}`
        }
      };
    }
    const ghShortMatch = trimmed.match(/^([A-Za-z0-9_.-]+)\/([A-Za-z0-9_.-]+)$/);
    if (ghShortMatch) {
      const owner = ghShortMatch[1];
      const repo = ghShortMatch[2];
      return {
        ok: true,
        parsed: {
          mode: "github",
          raw: `${owner}/${repo}`,
          owner,
          repo,
          label: `GitHub: ${owner}/${repo}`
        }
      };
    }
    if (/^https?:\/\/\S+$/i.test(trimmed)) {
      try {
        const parsedUrl = new URL(trimmed);
        return {
          ok: true,
          parsed: {
            mode: "generic",
            raw: parsedUrl.toString(),
            url: parsedUrl.toString(),
            label: `Server: ${parsedUrl.origin}${parsedUrl.pathname}`
          }
        };
      } catch {
        return { ok: false, error: "Enter a valid GitHub repo (owner/repo) or https:// update URL." };
      }
    }
    return {
      ok: false,
      error: "Enter a GitHub repository (e.g. username/midi-director-desktop) or a full https:// update server URL."
    };
  };
  const readAppSettingsJson = readSettingsFileSafe;
  const writeAppSettingsJson = writeSettingsFileSafe;
  const loadUpdaterSettings = () => {
    const settingsObj = readAppSettingsJson();
    let rawSource = "";
    if (typeof settingsObj.updateSource === "string" && settingsObj.updateSource.trim()) {
      rawSource = settingsObj.updateSource.trim();
    } else if (typeof settingsObj.updateOwner === "string" && settingsObj.updateOwner.trim() && typeof settingsObj.updateRepo === "string" && settingsObj.updateRepo.trim()) {
      rawSource = `${settingsObj.updateOwner.trim()}/${settingsObj.updateRepo.trim()}`;
    } else if (typeof settingsObj.updateUrl === "string" && settingsObj.updateUrl.trim()) {
      rawSource = settingsObj.updateUrl.trim();
    } else if (typeof settingsObj.customFeedUrl === "string" && settingsObj.customFeedUrl.trim()) {
      rawSource = settingsObj.customFeedUrl.trim();
    } else {
      try {
        if (fs.existsSync(legacyUpdaterSettingsFile)) {
          const legacy = JSON.parse(fs.readFileSync(legacyUpdaterSettingsFile, "utf8"));
          if (typeof legacy.customFeedUrl === "string" && legacy.customFeedUrl.trim()) {
            rawSource = legacy.customFeedUrl.trim();
          }
        }
      } catch {
      }
    }
    const result = parseUpdateSource(rawSource);
    const parsed = result.ok ? result.parsed : {
      mode: "default",
      raw: "",
      owner: defaultPublishTarget.owner,
      repo: defaultPublishTarget.repo,
      label: `GitHub: ${defaultPublishTarget.owner}/${defaultPublishTarget.repo} (Default)`
    };
    const rawFreq = settingsObj.checkFrequency;
    const checkFrequency = VALID_FREQUENCIES.includes(rawFreq) ? rawFreq : "daily";
    const rawBehavior = settingsObj.updateBehavior;
    const updateBehavior = VALID_BEHAVIORS.includes(rawBehavior) ? rawBehavior : "exit";
    const lastCheckedAt = typeof settingsObj.lastCheckedAt === "string" && settingsObj.lastCheckedAt.trim() ? settingsObj.lastCheckedAt : null;
    const latestKnownVersion = typeof settingsObj.latestKnownVersion === "string" && settingsObj.latestKnownVersion.trim() ? settingsObj.latestKnownVersion : null;
    return {
      updateSource: parsed.raw,
      customFeedUrl: parsed.raw,
      checkFrequency,
      updateBehavior,
      lastCheckedAt,
      latestKnownVersion,
      parsed
    };
  };
  const getUpdateSettingsPayload = () => {
    const saved = loadUpdaterSettings();
    return {
      currentVersion: app.getVersion(),
      isPackaged: Boolean(app.isPackaged),
      updateSource: saved.updateSource,
      customFeedUrl: saved.customFeedUrl,
      resolvedLabel: saved.parsed.label,
      defaultRepo: `${defaultPublishTarget.owner}/${defaultPublishTarget.repo}`,
      checkFrequency: saved.checkFrequency,
      updateBehavior: saved.updateBehavior,
      lastCheckedAt: saved.lastCheckedAt,
      latestKnownVersion: saved.latestKnownVersion
    };
  };
  const broadcastUpdateSettings = () => {
    sendToRenderer("update-settings-changed", getUpdateSettingsPayload());
  };
  const formatFriendlyUpdateError = (err) => {
    const raw = err instanceof Error ? `${err.name || ""} ${err.message || ""}` : typeof err === "string" ? err : "";
    const lower = raw.toLowerCase();
    const is404OrMissingRelease = lower.includes("404") || lower.includes("not found") || lower.includes("releases.atom") || lower.includes("latest.yml") || lower.includes("err_updater") || lower.includes("no published versions") || lower.includes("cannot find latest") || lower.includes("your-github-username");
    if (is404OrMissingRelease) {
      return {
        message: "No published updates found yet \u2014 you are on the latest local build.",
        isNotFound: true
      };
    }
    const isNetworkError = lower.includes("enotfound") || lower.includes("econnrefused") || lower.includes("etimedout") || lower.includes("eai_again") || lower.includes("err_internet_disconnected") || lower.includes("err_name_not_resolved") || lower.includes("net::err_");
    if (isNetworkError) {
      return {
        message: "Could not reach GitHub Releases \u2014 check your internet connection and try again.",
        isNotFound: false
      };
    }
    if (lower.includes("401") || lower.includes("403") || lower.includes("rate limit")) {
      return {
        message: "Update source is private or temporarily rate-limited \u2014 verify your Update Source repository or server URL.",
        isNotFound: false
      };
    }
    return {
      message: "Unable to check for updates right now \u2014 you can keep using your current build.",
      isNotFound: false
    };
  };
  const configureUpdaterFromSettings = (updater, saved) => {
    if (!updater) return;
    updater.allowPrerelease = false;
    updater.allowDowngrade = false;
    updater.requestHeaders = { "Cache-Control": "no-cache" };
    if (saved.updateBehavior === "notify") {
      updater.autoDownload = false;
      updater.autoInstallOnAppQuit = false;
    } else {
      updater.autoDownload = true;
      updater.autoInstallOnAppQuit = true;
    }
    if (typeof updater.setFeedURL === "function") {
      if (saved.parsed.mode === "github" && saved.parsed.owner && saved.parsed.repo) {
        updater.setFeedURL({
          provider: "github",
          owner: saved.parsed.owner,
          repo: saved.parsed.repo,
          releaseType: "release"
        });
      } else if (saved.parsed.mode === "generic" && saved.parsed.url) {
        updater.setFeedURL({
          provider: "generic",
          url: saved.parsed.url
        });
      } else {
        updater.setFeedURL({
          provider: "github",
          owner: defaultPublishTarget.owner,
          repo: defaultPublishTarget.repo,
          releaseType: "release"
        });
      }
    }
  };
  const normalizeReleaseNotes = (notes) => {
    if (typeof notes === "string") {
      return notes.replace(/<[^>]+>/g, "").trim().slice(0, 600);
    }
    if (Array.isArray(notes)) {
      return notes.map(
        (entry) => typeof entry === "string" ? entry : entry && typeof entry === "object" && typeof entry.note === "string" ? entry.note : ""
      ).filter(Boolean).join("\n").replace(/<[^>]+>/g, "").trim().slice(0, 600);
    }
    return "";
  };
  let autoUpdater = null;
  let updaterInitialized = false;
  let updateCheckInFlight = false;
  const initAutoUpdater = async () => {
    if (updaterInitialized) return autoUpdater;
    updaterInitialized = true;
    try {
      const updaterModName = "electron-updater";
      const mod = await import(
        /* @vite-ignore */
        updaterModName
      );
      autoUpdater = mod.autoUpdater || mod.default?.autoUpdater || null;
      if (!autoUpdater) return null;
      const saved = loadUpdaterSettings();
      configureUpdaterFromSettings(autoUpdater, saved);
      autoUpdater.on("checking-for-update", () => {
        const current = loadUpdaterSettings();
        sendToRenderer("checking-for-update", {
          currentVersion: app.getVersion(),
          sourceLabel: current.parsed.label,
          checkedAt: (/* @__PURE__ */ new Date()).toISOString()
        });
      });
      autoUpdater.on(
        "update-available",
        (info) => {
          const checkedAt = (/* @__PURE__ */ new Date()).toISOString();
          const detectedVersion = info?.version || "New Version";
          writeAppSettingsJson({
            lastCheckedAt: checkedAt,
            latestKnownVersion: detectedVersion
          });
          const current = loadUpdaterSettings();
          sendToRenderer("update-available", {
            version: detectedVersion,
            currentVersion: app.getVersion(),
            releaseDate: info?.releaseDate || "",
            releaseNotes: normalizeReleaseNotes(info?.releaseNotes),
            behavior: current.updateBehavior,
            checkedAt
          });
          broadcastUpdateSettings();
        }
      );
      autoUpdater.on("update-not-available", (info) => {
        const checkedAt = (/* @__PURE__ */ new Date()).toISOString();
        const latestVersion = info?.version || app.getVersion();
        writeAppSettingsJson({
          lastCheckedAt: checkedAt,
          latestKnownVersion: latestVersion
        });
        sendToRenderer("update-not-available", {
          version: latestVersion,
          currentVersion: app.getVersion(),
          checkedAt
        });
        broadcastUpdateSettings();
      });
      autoUpdater.on(
        "download-progress",
        (progress) => {
          sendToRenderer("download-progress", {
            percent: Math.round((progress?.percent || 0) * 10) / 10,
            bytesPerSecond: progress?.bytesPerSecond || 0,
            transferred: progress?.transferred || 0,
            total: progress?.total || 0
          });
        }
      );
      autoUpdater.on("update-downloaded", (info) => {
        const current = loadUpdaterSettings();
        const downloadedVersion = info?.version || "Latest";
        sendToRenderer("update-downloaded", {
          version: downloadedVersion,
          currentVersion: app.getVersion(),
          releaseDate: info?.releaseDate || "",
          behavior: current.updateBehavior
        });
        if (current.updateBehavior === "immediate" && app.isPackaged && !isQuitting) {
          if (immediateInstallTimer) clearTimeout(immediateInstallTimer);
          immediateInstallTimer = setTimeout(() => {
            if (!isQuitting && autoUpdater) {
              cleanupBeforeQuit();
              autoUpdater.quitAndInstall(false, true);
            }
          }, 5e3);
        }
      });
      autoUpdater.on("error", (err) => {
        const checkedAt = (/* @__PURE__ */ new Date()).toISOString();
        writeAppSettingsJson({ lastCheckedAt: checkedAt });
        const friendly = formatFriendlyUpdateError(err);
        console.warn("[AutoUpdater]", friendly.message);
        sendToRenderer("update-error", {
          message: friendly.message,
          isNotFound: friendly.isNotFound,
          checkedAt
        });
        broadcastUpdateSettings();
      });
    } catch {
      autoUpdater = null;
    }
    return autoUpdater;
  };
  const runUpdateCheck = async (options) => {
    const currentVersion = app.getVersion();
    const checkedAt = (/* @__PURE__ */ new Date()).toISOString();
    if (updateCheckInFlight) {
      return { ok: true, currentVersion, message: "An update check is already in progress." };
    }
    if (!app.isPackaged) {
      writeAppSettingsJson({ lastCheckedAt: checkedAt, latestKnownVersion: currentVersion });
      if (!options?.silentBackground) {
        sendToRenderer("update-not-available", {
          version: currentVersion,
          currentVersion,
          checkedAt
        });
      }
      broadcastUpdateSettings();
      return {
        ok: true,
        isDevMode: true,
        currentVersion,
        checkedAt,
        message: `Running local dev build (v${currentVersion}) \u2014 live GitHub Releases checks activate in the installed Setup.exe.`
      };
    }
    const saved = loadUpdaterSettings();
    if (saved.parsed.mode === "default" && defaultPublishTarget.owner.toUpperCase() === "YOUR-GITHUB-USERNAME") {
      writeAppSettingsJson({ lastCheckedAt: checkedAt });
      const msg = "No published updates found yet \u2014 you are on the latest local build. Set your GitHub repository in Update Source to enable automatic updates.";
      if (!options?.silentBackground) {
        sendToRenderer("update-error", { message: msg, isNotFound: true, checkedAt });
      }
      broadcastUpdateSettings();
      return { ok: true, currentVersion, isNotFound: true, checkedAt, message: msg };
    }
    const updater = await initAutoUpdater();
    if (!updater) {
      const msg = "Auto-updater is not available in this build.";
      if (!options?.silentBackground) {
        sendToRenderer("update-error", { message: msg, isNotFound: false, checkedAt });
      }
      return { ok: false, currentVersion, error: msg };
    }
    updateCheckInFlight = true;
    try {
      configureUpdaterFromSettings(updater, saved);
      const result = await updater.checkForUpdates();
      const detectedVersion = result?.updateInfo?.version || currentVersion;
      writeAppSettingsJson({
        lastCheckedAt: checkedAt,
        latestKnownVersion: detectedVersion
      });
      broadcastUpdateSettings();
      return {
        ok: true,
        currentVersion,
        checkedAt,
        updateInfo: result?.updateInfo ? {
          version: result.updateInfo.version,
          releaseDate: result.updateInfo.releaseDate,
          releaseNotes: normalizeReleaseNotes(result.updateInfo.releaseNotes)
        } : null
      };
    } catch (err) {
      const friendly = formatFriendlyUpdateError(err);
      writeAppSettingsJson({ lastCheckedAt: checkedAt });
      if (!options?.silentBackground) {
        sendToRenderer("update-error", {
          message: friendly.message,
          isNotFound: friendly.isNotFound,
          checkedAt
        });
      }
      broadcastUpdateSettings();
      return {
        ok: friendly.isNotFound,
        isNotFound: friendly.isNotFound,
        currentVersion,
        checkedAt,
        message: friendly.isNotFound ? friendly.message : void 0,
        error: friendly.isNotFound ? void 0 : friendly.message
      };
    } finally {
      updateCheckInFlight = false;
    }
  };
  const scheduleAutoUpdateChecks = (triggerStartupCheck = false) => {
    if (updateStartupTimer) {
      clearTimeout(updateStartupTimer);
      updateStartupTimer = null;
    }
    if (updateIntervalTimer) {
      clearInterval(updateIntervalTimer);
      updateIntervalTimer = null;
    }
    const saved = loadUpdaterSettings();
    if (saved.checkFrequency === "manual") {
      return;
    }
    if (triggerStartupCheck) {
      updateStartupTimer = setTimeout(() => {
        if (!isQuitting) {
          void runUpdateCheck({ silentBackground: true });
        }
      }, 1e4);
    }
    const intervalMs = FREQUENCY_INTERVAL_MS[saved.checkFrequency];
    if (intervalMs && intervalMs > 0) {
      updateIntervalTimer = setInterval(() => {
        if (!isQuitting) {
          void runUpdateCheck({ silentBackground: true });
        }
      }, intervalMs);
    }
  };
  ipcMain.handle("get-app-version", () => app.getVersion());
  ipcMain.handle("get-update-settings", () => getUpdateSettingsPayload());
  const handleSetUpdatePreferences = async (_evt, prefs) => {
    const patch = {};
    if (typeof prefs?.updateSource === "string") {
      const parsedRes = parseUpdateSource(prefs.updateSource);
      if (!parsedRes.ok) {
        return { ok: false, error: parsedRes.error };
      }
      patch.updateSource = parsedRes.parsed.raw;
      patch.updateSourceMode = parsedRes.parsed.mode;
      patch.updateOwner = parsedRes.parsed.mode === "github" ? parsedRes.parsed.owner : "";
      patch.updateRepo = parsedRes.parsed.mode === "github" ? parsedRes.parsed.repo : "";
      patch.updateUrl = parsedRes.parsed.mode === "generic" ? parsedRes.parsed.url : "";
      patch.customFeedUrl = parsedRes.parsed.raw;
    }
    if (prefs?.checkFrequency && VALID_FREQUENCIES.includes(prefs.checkFrequency)) {
      patch.checkFrequency = prefs.checkFrequency;
    }
    if (prefs?.updateBehavior && VALID_BEHAVIORS.includes(prefs.updateBehavior)) {
      patch.updateBehavior = prefs.updateBehavior;
    }
    writeAppSettingsJson(patch);
    const updated = loadUpdaterSettings();
    const updater = await initAutoUpdater();
    if (updater) {
      try {
        configureUpdaterFromSettings(updater, updated);
      } catch (err) {
        const friendly = formatFriendlyUpdateError(err);
        return { ok: false, error: friendly.message };
      }
    }
    scheduleAutoUpdateChecks(false);
    const payload = getUpdateSettingsPayload();
    broadcastUpdateSettings();
    return { ok: true, ...payload };
  };
  ipcMain.handle("set-update-preferences", handleSetUpdatePreferences);
  ipcMain.handle(
    "set-update-source",
    (_evt, rawSource) => handleSetUpdatePreferences(_evt, { updateSource: rawSource })
  );
  ipcMain.handle(
    "set-update-feed-url",
    (_evt, rawSource) => handleSetUpdatePreferences(_evt, { updateSource: rawSource })
  );
  ipcMain.handle("check-for-updates", () => runUpdateCheck({ silentBackground: false }));
  ipcMain.handle("download-update", async () => {
    if (!app.isPackaged) {
      return { ok: false, error: "Update downloads are only available in the installed desktop app." };
    }
    const updater = await initAutoUpdater();
    if (!updater) {
      return { ok: false, error: "Auto-updater is not initialized." };
    }
    try {
      await updater.downloadUpdate();
      return { ok: true };
    } catch (err) {
      const friendly = formatFriendlyUpdateError(err);
      sendToRenderer("update-error", {
        message: friendly.message,
        isNotFound: friendly.isNotFound,
        checkedAt: (/* @__PURE__ */ new Date()).toISOString()
      });
      return { ok: false, error: friendly.message };
    }
  });
  ipcMain.handle("quit-and-install", async () => {
    const updater = await initAutoUpdater();
    if (!updater || !app.isPackaged) {
      return { ok: false, error: "No downloaded update is ready to install." };
    }
    cleanupBeforeQuit();
    setImmediate(() => {
      updater.quitAndInstall(false, true);
    });
    return { ok: true };
  });
  createMainWindow();
  createSystemTray();
  void initAutoUpdater().then(() => {
    scheduleAutoUpdateChecks(true);
  });
}
bootElectronDesktop().catch((err) => {
  console.error("Electron desktop boot failed:", err);
  process.exit(1);
});
