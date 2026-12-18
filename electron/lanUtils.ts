/**
 * Shared Node.js LAN IPv4 Network Interface Discovery for MIDI Director
 * Used by both Electron main process (IPC) and Express/WebSocket backend (/api/lan-info).
 */
import os from 'os';

export type NetworkAdapterKind = 'wifi' | 'ethernet' | 'dante' | 'other';

export interface DetectedLanAdapter {
  name: string;
  address: string;
  isPrivateLan: boolean;
  kind: NetworkAdapterKind;
  lanBaseUrl: string;
  mobileUrl: string;
  wsUrl: string;
  remoteWsUrl: string;
}

export interface DetectedLanHostInfo {
  port: number;
  remoteWsPort: number;
  hostname: string;
  primaryLanIp: string;
  lanBaseUrl: string;
  mobileUrl: string;
  wsUrl: string;
  remoteWsUrl: string;
  interfaces: DetectedLanAdapter[];
}

const VIRTUAL_OR_LOOPBACK_PATTERN =
  /^(lo|lo\d+|loopback|vethernet|wsl|docker\d*|br-|veth|vmnet|vmware|vbox|virtualbox|npcap|teredo|isatap|utun|tun\d*|tap\d*|tailscale|zt|zerotier|hamachi|wg\d*|wireguard|awdl|llw|bridge\d*)/i;

function isVirtualAdapterName(name: string): boolean {
  const normalized = name.trim().toLowerCase();
  if (VIRTUAL_OR_LOOPBACK_PATTERN.test(normalized)) return true;
  if (
    normalized.includes('loopback') ||
    normalized.includes('virtual') ||
    normalized.includes('hyper-v') ||
    normalized.includes('vmware') ||
    normalized.includes('vbox') ||
    normalized.includes('wsl') ||
    normalized.includes('docker') ||
    normalized.includes('npcap') ||
    normalized.includes('bluetooth') ||
    normalized.includes('isatap') ||
    normalized.includes('teredo')
  ) {
    return true;
  }
  return false;
}

function classifyAdapterKind(name: string): NetworkAdapterKind {
  const lower = name.toLowerCase();
  if (lower.includes('dante')) return 'dante';
  if (
    lower.includes('wi-fi') ||
    lower.includes('wifi') ||
    lower.includes('wlan') ||
    lower.includes('wireless') ||
    lower.includes('airport') ||
    /^wl[a-z0-9]+$/i.test(lower) ||
    lower === 'en0'
  ) {
    return 'wifi';
  }
  if (
    lower.includes('ethernet') ||
    lower.includes('eth') ||
    lower.includes('local area connection') ||
    /^en\d+$/i.test(lower)
  ) {
    return 'ethernet';
  }
  return 'other';
}

function scoreAdapter(adapter: {
  name: string;
  address: string;
  isPrivateLan: boolean;
  kind: NetworkAdapterKind;
  isVirtual: boolean;
}): number {
  let score = 0;

  if (adapter.address.startsWith('192.168.')) {
    score += 120;
  } else if (adapter.address.startsWith('10.')) {
    score += 105;
  } else if (/^172\.(1[6-9]|2\d|3[0-1])\./.test(adapter.address)) {
    score += 85;
  } else if (adapter.isPrivateLan) {
    score += 60;
  }

  if (adapter.kind === 'wifi') score += 30;
  else if (adapter.kind === 'ethernet') score += 20;
  else if (adapter.kind === 'dante') score += 5;

  if (adapter.isVirtual) score -= 200;

  return score;
}

export function getLocalLanInfo(port: number, remoteWsPort = 8080): DetectedLanHostInfo {
  const ifaces = os.networkInterfaces();
  const physicalCandidates: (DetectedLanAdapter & { score: number })[] = [];
  const fallbackCandidates: (DetectedLanAdapter & { score: number })[] = [];

  for (const [name, entries] of Object.entries(ifaces)) {
    if (!entries) continue;
    for (const entry of entries) {
      const family = String(entry.family);
      if (family !== 'IPv4' && family !== '4') continue;
      if (entry.internal) continue;
      if (!entry.address || entry.address.startsWith('127.') || entry.address.startsWith('169.254.')) {
        continue;
      }

      const isPrivateLan =
        entry.address.startsWith('192.168.') ||
        entry.address.startsWith('10.') ||
        /^172\.(1[6-9]|2\d|3[0-1])\./.test(entry.address);

      const isVirtual = isVirtualAdapterName(name);
      const kind = classifyAdapterKind(name);
      const lanBaseUrl = `http://${entry.address}:${port}`;
      const mobileUrl = `${lanBaseUrl}/?mode=mobile`;
      const wsUrl = `ws://${entry.address}:${port}`;
      const remoteWsUrl = `ws://${entry.address}:${remoteWsPort}`;
      const score = scoreAdapter({
        name,
        address: entry.address,
        isPrivateLan,
        kind,
        isVirtual,
      });

      const item = {
        name,
        address: entry.address,
        isPrivateLan,
        kind,
        lanBaseUrl,
        mobileUrl,
        wsUrl,
        remoteWsUrl,
        score,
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

  const interfaces: DetectedLanAdapter[] = chosen.map(({ score: _score, ...rest }) => rest);
  const primary = interfaces[0];
  const primaryLanIp = primary?.address || '127.0.0.1';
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
    interfaces,
  };
}
