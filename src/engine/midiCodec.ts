import { MidiMessageType, MidiPort, PatchRoute, RouteFilterConfig } from '../types/midi';

export const DEFAULT_ROUTE_FILTER: RouteFilterConfig = {
  sourceChannel: 'all',
  targetChannel: 'preserve',
  allowNotes: true,
  allowCC: true,
  allowPC: true,
  allowSysEx: true,
  allowClock: false,
  delayMs: 0,
  velocityScale: 1,
};

const NOTE_NAMES = ['C', 'C#', 'D', 'D#', 'E', 'F', 'F#', 'G', 'G#', 'A', 'A#', 'B'];

export function midiNoteToName(noteNumber: number): string {
  const clamped = Math.max(0, Math.min(127, Math.round(noteNumber)));
  const octave = Math.floor(clamped / 12) - 1;
  return `${NOTE_NAMES[clamped % 12]}${octave}`;
}

export function formatHexBytes(bytes: number[]): string {
  return bytes
    .map((b) => Math.max(0, Math.min(255, Math.round(b))).toString(16).toUpperCase().padStart(2, '0'))
    .join(' ');
}

export function formatTimestampMs(date: Date = new Date()): string {
  const hh = String(date.getHours()).padStart(2, '0');
  const mm = String(date.getMinutes()).padStart(2, '0');
  const ss = String(date.getSeconds()).padStart(2, '0');
  const ms = String(date.getMilliseconds()).padStart(3, '0');
  return `${hh}:${mm}:${ss}.${ms}`;
}

export function encodeMidiBytes(
  type: MidiMessageType,
  channel: number,
  data1: number,
  data2: number
): number[] {
  const ch = Math.max(0, Math.min(15, channel - 1));
  const d1 = Math.max(0, Math.min(127, Math.round(data1)));
  const d2 = Math.max(0, Math.min(127, Math.round(data2)));

  switch (type) {
    case 'Note On':
      return [0x90 | ch, d1, d2];
    case 'Note Off':
      return [0x80 | ch, d1, d2];
    case 'Control Change':
      return [0xb0 | ch, d1, d2];
    case 'Program Change':
      return [0xc0 | ch, d1];
    case 'MSC Cue': {
      // Standard MIDI Show Control GO command: F0 7F 7F 02 7F 01 <cue digits> F7
      const cueAscii = String(d1).split('').map((c) => c.charCodeAt(0));
      return [0xf0, 0x7f, 0x7f, 0x02, 0x7f, 0x01, ...cueAscii, 0xf7];
    }
    case 'SysEx':
      return [0xf0, 0x43, 0x10, 0x3e, d1, d2, 0xf7];
    case 'Clock':
      return [0xf8];
    default:
      return [0x90 | ch, d1, d2];
  }
}

export function decodeMidiBytes(data: Uint8Array | number[]): {
  type: MidiMessageType;
  channel: number | null;
  data1: number;
  data2: number;
  summary: string;
  rawHex: string;
} {
  const bytes = Array.from(data);
  const rawHex = formatHexBytes(bytes);
  if (bytes.length === 0) {
    return {
      type: 'SysEx',
      channel: null,
      data1: 0,
      data2: 0,
      summary: 'Empty packet',
      rawHex: '',
    };
  }

  const status = bytes[0];
  if (status === 0xf8 || status === 0xfa || status === 0xfb || status === 0xfc) {
    const clockLabel =
      status === 0xf8
        ? 'MIDI Clock Pulse (24 PPQN)'
        : status === 0xfa
        ? 'MIDI Clock Start (0xFA)'
        : status === 0xfb
        ? 'MIDI Clock Continue (0xFB)'
        : 'MIDI Clock Stop (0xFC)';
    return {
      type: 'Clock',
      channel: null,
      data1: status,
      data2: 0,
      summary: clockLabel,
      rawHex,
    };
  }

  if (status === 0xf0) {
    // Check MIDI Show Control header: F0 7F <dev> 02 <format> <cmd>
    if (bytes[1] === 0x7f && bytes[3] === 0x02) {
      const cmdMap: Record<number, string> = {
        0x01: 'GO',
        0x02: 'STOP',
        0x03: 'RESUME',
        0x04: 'TIMED_GO',
        0x07: 'ALL_OFF',
      };
      const cmdName = cmdMap[bytes[5]] ?? `CMD 0x${(bytes[5] ?? 0).toString(16)}`;
      const cueBytes = bytes.slice(6, bytes.length - 1);
      const cueStr = cueBytes.map((b) => String.fromCharCode(b)).join('');
      return {
        type: 'MSC Cue',
        channel: null,
        data1: Number(cueStr) || 1,
        data2: bytes[5] ?? 1,
        summary: `MSC ${cmdName}${cueStr ? ` Cue #${cueStr}` : ''}`,
        rawHex,
      };
    }
    return {
      type: 'SysEx',
      channel: null,
      data1: bytes[4] ?? 0,
      data2: bytes[5] ?? 0,
      summary: `SysEx Dump (${bytes.length} bytes)`,
      rawHex,
    };
  }

  const command = status & 0xf0;
  const channel = (status & 0x0f) + 1;
  const d1 = bytes[1] ?? 0;
  const d2 = bytes[2] ?? 0;

  if (command === 0x90 && d2 > 0) {
    return {
      type: 'Note On',
      channel,
      data1: d1,
      data2: d2,
      summary: `Note On ${midiNoteToName(d1)} (#${d1}) Vel ${d2}`,
      rawHex,
    };
  }

  if (command === 0x80 || (command === 0x90 && d2 === 0)) {
    return {
      type: 'Note Off',
      channel,
      data1: d1,
      data2: d2,
      summary: `Note Off ${midiNoteToName(d1)} (#${d1})`,
      rawHex,
    };
  }

  if (command === 0xb0) {
    const ccLabel =
      d1 === 123
        ? 'All Notes Off'
        : d1 === 120
        ? 'All Sound Off'
        : d1 === 7
        ? 'Volume'
        : d1 === 1
        ? 'Modulation'
        : `CC #${d1}`;
    return {
      type: 'Control Change',
      channel,
      data1: d1,
      data2: d2,
      summary: `${ccLabel} -> ${d2}`,
      rawHex,
    };
  }

  if (command === 0xc0) {
    return {
      type: 'Program Change',
      channel,
      data1: d1,
      data2: 0,
      summary: `Program Change #${d1 + 1} (0x${d1.toString(16).toUpperCase().padStart(2, '0')})`,
      rawHex,
    };
  }

  return {
    type: 'SysEx',
    channel,
    data1: d1,
    data2: d2,
    summary: `Status 0x${status.toString(16).toUpperCase()} (${d1}, ${d2})`,
    rawHex,
  };
}

/**
 * Derives a canonical device identity so separate OS Input and Output ports
 * belonging to the same hardware interface or virtual loopback bus (e.g.
 * "loopMIDI Port 1 (In)" and "loopMIDI Port 1 (Out)") are recognized as the
 * same physical/virtual device for feedback-loop prevention and hot-plug matching.
 */
export function getCanonicalDeviceKey(port: Pick<MidiPort, 'id' | 'name' | 'transport'>): string {
  const cleanedName = port.name
    .toLowerCase()
    .replace(/\b(midi\s*in|midi\s*out|midiin\d*|midiout\d*|input|output|in|out)\b/gi, ' ')
    .replace(/[()[\]:_-]+/g, ' ')
    .replace(/\s+/g, ' ')
    .trim();
  const base = cleanedName || port.id.toLowerCase();
  return `${port.transport}::${base}`;
}

/**
 * Remaps the MIDI channel nibble on any channel voice message (0x80..0xEF)
 * while leaving System Common / SysEx / Realtime messages (0xF0..0xFF) intact.
 */
export function remapChannelBytes(rawBytes: number[], targetChannel: number | 'preserve'): number[] {
  if (rawBytes.length === 0 || targetChannel === 'preserve') {
    return rawBytes.slice();
  }
  const status = rawBytes[0];
  if (status >= 0x80 && status <= 0xef) {
    const ch = Math.max(0, Math.min(15, targetChannel - 1));
    const next = rawBytes.slice();
    next[0] = (status & 0xf0) | ch;
    return next;
  }
  return rawBytes.slice();
}

/**
 * Detects if enabling a route creates a direct self-loop (same port OR same
 * physical/virtual MIDI device In -> Out) or a transitive feedback cycle
 * across duplex ports or paired hardware/virtual device endpoints.
 */
export function detectRouteFeedbackLoop(
  sourceId: string,
  destinationId: string,
  routes: PatchRoute[],
  ports: MidiPort[]
): boolean {
  if (sourceId === destinationId) return true;

  const portById = new Map(ports.map((p) => [p.id, p]));
  const srcPort = portById.get(sourceId);
  const dstPort = portById.get(destinationId);

  if (srcPort && dstPort) {
    // 1. Direct same-device self-loop (e.g. "KeyLab 61 In" -> "KeyLab 61 Out" or "loopMIDI 1 In" -> "loopMIDI 1 Out")
    if (getCanonicalDeviceKey(srcPort) === getCanonicalDeviceKey(dstPort)) {
      return true;
    }
  }

  // 2. Transitive cycle detection over canonical device identities (catches A->B->A across separate IN/OUT port pairs AND duplex ports)
  const sourceDeviceKey = srcPort ? getCanonicalDeviceKey(srcPort) : sourceId;
  const destDeviceKey = dstPort ? getCanonicalDeviceKey(dstPort) : destinationId;

  const adjacency = new Map<string, Set<string>>();
  for (const r of routes) {
    if (!r.enabled) continue;
    const rSrc = portById.get(r.sourceId);
    const rDst = portById.get(r.destinationId);
    const fromKey = rSrc ? getCanonicalDeviceKey(rSrc) : r.sourceId;
    const toKey = rDst ? getCanonicalDeviceKey(rDst) : r.destinationId;
    if (!adjacency.has(fromKey)) adjacency.set(fromKey, new Set());
    adjacency.get(fromKey)!.add(toKey);
  }

  const visited = new Set<string>();
  const queue: string[] = [destDeviceKey];

  while (queue.length > 0) {
    const current = queue.shift()!;
    if (current === sourceDeviceKey) return true;
    if (visited.has(current)) continue;
    visited.add(current);

    const neighbors = adjacency.get(current);
    if (!neighbors) continue;
    for (const nextKey of neighbors) {
      if (!visited.has(nextKey)) {
        queue.push(nextKey);
      }
    }
  }

  return false;
}

export function doesMessagePassFilter(
  type: MidiMessageType,
  channel: number | null,
  filter: RouteFilterConfig
): boolean {
  if (filter.sourceChannel !== 'all' && channel !== null && channel !== filter.sourceChannel) {
    return false;
  }
  if ((type === 'Note On' || type === 'Note Off') && !filter.allowNotes) return false;
  if (type === 'Control Change' && !filter.allowCC) return false;
  if (type === 'Program Change' && !filter.allowPC) return false;
  if ((type === 'SysEx' || type === 'MSC Cue') && !filter.allowSysEx) return false;
  if (type === 'Clock' && !filter.allowClock) return false;
  return true;
}

export function generateWindowsRegistryScript(startMinimized: boolean, highPriority: boolean): string {
  const args = [
    startMinimized ? '--minimized-tray' : '',
    highPriority ? '--realtime-midi' : '',
    '--auto-load-last-show',
  ]
    .filter(Boolean)
    .join(' ');

  return [
    'Windows Registry Editor Version 5.00',
    '',
    '; MIDI Director — Lightweight Windows Startup & Tray Service Registration',
    '; Double-click to enable zero-footprint startup for current FOH Windows account',
    '',
    '[HKEY_CURRENT_USER\\Software\\Microsoft\\Windows\\CurrentVersion\\Run]',
    `"MIDIDirector"="\\"C:\\\\Program Files\\\\MIDI Director\\\\MIDIDirector.exe\\" ${args}"`,
    '',
    '[HKEY_CURRENT_USER\\Software\\MIDIDirector\\Engine]',
    `"StartMinimized"=dword:${startMinimized ? '00000001' : '00000000'}`,
    `"RealtimeThreadPriority"=dword:${highPriority ? '00000001' : '00000000'}`,
    '"LoopbackStormProtection"=dword:00000001',
    '"BonjourDiscovery"=dword:00000001',
    '',
  ].join('\r\n');
}
