/**
 * Smart Booth Application Recognition Catalog & Plain-English Status Helpers
 * Shared across UI views so cryptic driver strings (e.g. "loopMIDI Port 1", "IAC Bus")
 * display recognizable app names, categories, and volunteer-friendly status lines.
 */
import { MidiPort, PatchRoute } from '../types/midi';

export type RecognizedAppId =
  | 'qlc-plus'
  | 'worshiptools-presenter'
  | 'worshiptools-prime'
  | 'propresenter'
  | 'obs-studio'
  | 'fl-studio'
  | 'ableton-live'
  | 'qlab'
  | 'lighting-console'
  | 'audio-mixer'
  | 'video-switcher'
  | 'virtual-cable'
  | 'hardware-controller';

export interface RecognizedAppInfo {
  id: RecognizedAppId;
  displayName: string;
  shortBadge: string;
  category: 'lighting' | 'slides' | 'tracks' | 'video' | 'audio' | 'utility' | 'hardware';
  processNames: string[];
  matchKeywords: string[];
  defaultRole: string;
  suggestedDirection: 'source' | 'destination' | 'both';
}

export interface DetectedWindowsApp {
  appId: RecognizedAppId;
  displayName: string;
  shortBadge: string;
  category: RecognizedAppInfo['category'];
  processName: string;
  running: boolean;
}

export const KNOWN_BOOTH_APPS: RecognizedAppInfo[] = [
  {
    id: 'qlc-plus',
    displayName: 'QLC+ Lighting',
    shortBadge: 'QLC+',
    category: 'lighting',
    processNames: ['qlcplus.exe', 'qlcplus-qml.exe'],
    matchKeywords: ['qlc+', 'qlcplus', 'qlc plus', 'qlc '],
    defaultRole: 'DMX Stage & House Lighting Control',
    suggestedDirection: 'destination',
  },
  {
    id: 'worshiptools-presenter',
    displayName: 'WorshipTools Presenter',
    shortBadge: 'Presenter',
    category: 'slides',
    processNames: ['presenter.exe', 'worshiptools presenter.exe', 'wtpresenter.exe'],
    matchKeywords: ['worshiptools presenter', 'wt presenter', 'presenter'],
    defaultRole: 'Lyrics, Slides & Service Automation',
    suggestedDirection: 'both',
  },
  {
    id: 'worshiptools-prime',
    displayName: 'Prime by WorshipTools (iPad)',
    shortBadge: 'Prime iPad',
    category: 'tracks',
    processNames: ['prime.exe', 'loopcommunity.exe'],
    matchKeywords: ['prime', 'ipad', 'worshiptools', 'multitrack', 'playback'],
    defaultRole: 'Wi-Fi Backing Tracks & Cue Automation',
    suggestedDirection: 'source',
  },
  {
    id: 'propresenter',
    displayName: 'ProPresenter',
    shortBadge: 'ProPresenter',
    category: 'slides',
    processNames: ['propresenter.exe', 'propresenter7.exe'],
    matchKeywords: ['propresenter', 'pro7', 'pro 7', 'renewed vision'],
    defaultRole: 'Slides, Lower Thirds & Stage Display',
    suggestedDirection: 'both',
  },
  {
    id: 'obs-studio',
    displayName: 'OBS Studio',
    shortBadge: 'OBS',
    category: 'video',
    processNames: ['obs64.exe', 'obs32.exe', 'obs.exe'],
    matchKeywords: ['obs', 'obs studio', 'livestream', 'stream'],
    defaultRole: 'Livestream Scene Switching & Recording',
    suggestedDirection: 'destination',
  },
  {
    id: 'fl-studio',
    displayName: 'FL Studio',
    shortBadge: 'FL Studio',
    category: 'tracks',
    processNames: ['fl64.exe', 'fl.exe', 'flstudio.exe'],
    matchKeywords: ['fl studio', 'fl64', 'fruity'],
    defaultRole: 'DAW MIDI Sequencing & Backing Tracks',
    suggestedDirection: 'both',
  },
  {
    id: 'ableton-live',
    displayName: 'Ableton Live',
    shortBadge: 'Ableton',
    category: 'tracks',
    processNames: ['ableton live 12 suite.exe', 'ableton live 11 suite.exe', 'ableton live.exe', 'live.exe'],
    matchKeywords: ['ableton', 'live 11', 'live 12'],
    defaultRole: 'Live Click, Tracks & Automated Cues',
    suggestedDirection: 'source',
  },
  {
    id: 'qlab',
    displayName: 'QLab / Show Control',
    shortBadge: 'Show Control',
    category: 'tracks',
    processNames: ['qlab.exe', 'showcockpit.exe', 'scs.exe'],
    matchKeywords: ['qlab', 'show control', 'scs', 'cue trigger', 'timecode'],
    defaultRole: 'Theater Cue Sequencing & Show Control',
    suggestedDirection: 'source',
  },
  {
    id: 'lighting-console',
    displayName: 'Lighting Console',
    shortBadge: 'Lights',
    category: 'lighting',
    processNames: ['onyx.exe', 'chamsys.exe', 'magicq.exe', 'gma3.exe', 'ma3.exe', 'lightkey.exe'],
    matchKeywords: ['grandma', 'ma3', 'onyx', 'lightkey', 'chamsys', 'magicq', 'dmx', 'lighting', 'lights', 'vista'],
    defaultRole: 'Stage & House Lighting Desk',
    suggestedDirection: 'destination',
  },
  {
    id: 'audio-mixer',
    displayName: 'Audio Console / Mixer',
    shortBadge: 'Audio',
    category: 'audio',
    processNames: ['x32-edit.exe', 'm32-edit.exe', 'wing-edit.exe', 'sq-mixpad.exe'],
    matchKeywords: ['x32', 'm32', 'wing', 'yamaha', 'rivage', 'sq-', 'allen', 'behringer', 'mixer', 'audio', 'sound', 'dante'],
    defaultRole: 'Sound Board Scenes & Mute Groups',
    suggestedDirection: 'destination',
  },
  {
    id: 'video-switcher',
    displayName: 'Video Switcher',
    shortBadge: 'Video',
    category: 'video',
    processNames: ['vmix64.exe', 'vmix.exe', 'atem.exe'],
    matchKeywords: ['vmix', 'tricaster', 'atem', 'ndi', 'switcher', 'camera', 'video'],
    defaultRole: 'Camera Cuts & Broadcast Graphics',
    suggestedDirection: 'destination',
  },
  {
    id: 'virtual-cable',
    displayName: 'Virtual MIDI Cable',
    shortBadge: 'PC Cable',
    category: 'utility',
    processNames: ['loopmidi.exe', 'rtpmidi.exe'],
    matchKeywords: ['loopmidi', 'iac', 'midi director bus', 'virtual', 'loopback'],
    defaultRole: 'Windows Virtual MIDI Cable',
    suggestedDirection: 'both',
  },
];

/**
 * Match a MIDI port name (including cryptic driver strings like "loopMIDI Port 1")
 * against known booth applications and currently running Windows apps.
 */
export function recognizePortApp(
  port: Pick<MidiPort, 'name' | 'shortName' | 'transport' | 'role'>,
  runningApps: DetectedWindowsApp[] = []
): RecognizedAppInfo | null {
  const haystack = `${port.name} ${port.shortName} ${port.role || ''}`.toLowerCase();

  for (const app of KNOWN_BOOTH_APPS) {
    if (app.id === 'virtual-cable') continue;
    if (app.matchKeywords.some((kw) => haystack.includes(kw))) {
      return app;
    }
  }

  // If this is a generic Windows virtual loopback cable (e.g., "loopMIDI Port 1")
  // and a single recognizable booth app is currently running on the PC, surface that hint!
  if (
    port.transport === 'loopback' ||
    haystack.includes('loopmidi') ||
    haystack.includes('iac')
  ) {
    const activeKnown = runningApps.find(
      (a) => a.running && a.appId !== 'virtual-cable'
    );
    if (activeKnown) {
      const match = KNOWN_BOOTH_APPS.find((k) => k.id === activeKnown.appId);
      if (match) return match;
    }
    return KNOWN_BOOTH_APPS.find((k) => k.id === 'virtual-cable') || null;
  }

  return null;
}

/**
 * Format a friendly, volunteer-readable label for any MIDI port instead of cryptic driver strings.
 */
export function getFriendlyPortName(
  port: Pick<MidiPort, 'name' | 'shortName' | 'transport' | 'role'>,
  runningApps: DetectedWindowsApp[] = []
): string {
  const lower = port.name.toLowerCase();
  const isCrypticLoopback =
    /^loopmidi\s*port/i.test(port.name.trim()) ||
    /^iac\s*driver/i.test(port.name.trim()) ||
    /^midiin\d|^midiout\d/i.test(port.name.trim());

  if (isCrypticLoopback) {
    const recognized = recognizePortApp(port, runningApps);
    if (recognized && recognized.id !== 'virtual-cable') {
      return `${recognized.displayName} (${port.name})`;
    }
    return `Local PC App Cable (${port.name})`;
  }

  if (lower.includes('microsoft gs wavetable')) {
    return 'Windows Built-In Synth (GS Wavetable)';
  }

  return port.name;
}

/**
 * Generate a plain-English status string for volunteers (replacing technical jargon/error codes).
 */
export function getPlainEnglishPortStatus(
  port: MidiPort,
  routes: PatchRoute[],
  nowMs: number,
  runningApps: DetectedWindowsApp[] = []
): {
  label: string;
  tone: 'active' | 'ready' | 'warning' | 'muted';
} {
  if (port.muted) {
    return { label: 'Paused (Muted) — Tap Unmute to Resume', tone: 'muted' };
  }

  if (!port.connected) {
    if (port.transport === 'rtpmidi') {
      return {
        label: 'Waiting for Wi-Fi Device — Check Same Wi-Fi Network',
        tone: 'warning',
      };
    }
    if (port.transport === 'hardware-usb' || port.transport === 'hardware-din') {
      return {
        label: 'Cable Unplugged — Plug Back In to Auto-Reconnect',
        tone: 'warning',
      };
    }
    return { label: 'Offline — Waiting for App or Cable', tone: 'warning' };
  }

  const recognized = recognizePortApp(port, runningApps);
  const shortTitle = recognized?.shortBadge || port.shortName;
  const recentlyActive = port.lastActivityAt > 0 && nowMs - port.lastActivityAt < 2500;
  const incomingSendersCount = routes.filter(
    (r) => r.enabled && r.destinationId === port.id
  ).length;
  const outgoingTargetsCount = routes.filter(
    (r) => r.enabled && r.sourceId === port.id
  ).length;

  if (recentlyActive) {
    if (port.transport === 'rtpmidi') {
      return {
        label: `${shortTitle} Connected via Wi-Fi — Receiving Notes`,
        tone: 'active',
      };
    }
    if (incomingSendersCount >= 2) {
      return {
        label: `${shortTitle} Receiving Merged Signal (${incomingSendersCount} Sources)`,
        tone: 'active',
      };
    }
    return {
      label: `${shortTitle} Signal Active — Passing Cues`,
      tone: 'active',
    };
  }

  if (incomingSendersCount >= 2) {
    return {
      label: `${shortTitle} Ready — Merging ${incomingSendersCount} Sources Simultaneously`,
      tone: 'ready',
    };
  }

  if (port.transport === 'rtpmidi') {
    return {
      label:
        outgoingTargetsCount > 0
          ? `${shortTitle} Connected via Wi-Fi — Ready for Cues`
          : `${shortTitle} Connected via Wi-Fi`,
      tone: 'ready',
    };
  }

  return {
    label: `${shortTitle} Ready`,
    tone: 'ready',
  };
}

/**
 * Determine whether any virtual loopback MIDI cable is available on this PC.
 */
export function hasVirtualMidiCable(
  ports: MidiPort[],
  runningApps: DetectedWindowsApp[] = []
): boolean {
  if (
    ports.some(
      (p) =>
        p.transport === 'loopback' ||
        /loopmidi|iac|virtual|midi director/i.test(p.name)
    )
  ) {
    return true;
  }
  return runningApps.some((a) => a.appId === 'virtual-cable' && a.running);
}
