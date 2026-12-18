import React, { useEffect, useMemo, useState } from 'react';
import {
  ArrowLeft,
  ArrowRight,
  Cable,
  Check,
  Laptop,
  Lightbulb,
  Lock,
  Music,
  Plus,
  RefreshCw,
  Sliders,
  Tv,
  Unlock,
  Usb,
  Wifi,
  X,
  Zap,
} from 'lucide-react';
import { MidiPort, PortTransport, RtpMidiBridgeStateSnapshot } from '../types/midi';
import {
  DetectedWindowsApp,
  getFriendlyPortName,
  recognizePortApp,
} from '../utils/appRecognition';

export interface QuickConnectPresetTarget {
  key: string;
  existingPortId?: string;
  name: string;
  shortName: string;
  transport: PortTransport;
  role: string;
  hostIp?: string;
  networkPort?: number;
  category?: string;
  badge?: string;
  isLiveRunning?: boolean;
  isDiscoveredWifi?: boolean;
  lastActivityAt?: number;
}

export interface QuickConnectCompletionPayload {
  setupName: string;
  venueName: string;
  sources: QuickConnectPresetTarget[];
  destinations: QuickConnectPresetTarget[];
  lockAfterSave: boolean;
}

interface QuickConnectWizardModalProps {
  ports: MidiPort[];
  runningApps: DetectedWindowsApp[];
  rtpState: RtpMidiBridgeStateSnapshot | null;
  onScanWifi: () => void;
  onScanHardware: () => void;
  onComplete: (payload: QuickConnectCompletionPayload) => void;
  onClose: () => void;
}

const COMMON_SOURCES: Omit<QuickConnectPresetTarget, 'key'>[] = [
  {
    name: 'Prime by WorshipTools (iPad)',
    shortName: 'Prime iPad',
    transport: 'rtpmidi',
    role: 'Wi-Fi Auto-Discovered iPad · Backing Tracks & Cues',
    networkPort: 5004,
    category: 'tracks',
    badge: 'Prime iPad',
  },
  {
    name: 'WorshipTools Presenter',
    shortName: 'WT Presenter',
    transport: 'loopback',
    role: 'Local Windows PC App · Lyric Slides & Automation',
    category: 'slides',
    badge: 'Presenter',
  },
  {
    name: 'ProPresenter',
    shortName: 'ProPresenter',
    transport: 'loopback',
    role: 'Local Windows PC App · Slides & Stage Cues',
    category: 'slides',
    badge: 'ProPresenter',
  },
  {
    name: 'Ableton Live / FL Studio',
    shortName: 'DAW Tracks',
    transport: 'loopback',
    role: 'Local PC Backing Tracks & MIDI Triggers',
    category: 'tracks',
    badge: 'DAW',
  },
  {
    name: 'QLab / Show Control',
    shortName: 'Show Control',
    transport: 'rtpmidi',
    role: 'Theater Show Control Sequencer (Wi-Fi / LAN)',
    networkPort: 5004,
    category: 'tracks',
    badge: 'Show Control',
  },
];

const COMMON_DESTINATIONS: Omit<QuickConnectPresetTarget, 'key'>[] = [
  {
    name: 'QLC+ Lighting',
    shortName: 'QLC+ Lights',
    transport: 'loopback',
    role: 'Windows Lighting Software · Stage & House DMX',
    category: 'lighting',
    badge: 'QLC+',
  },
  {
    name: 'WorshipTools Presenter',
    shortName: 'WT Presenter',
    transport: 'loopback',
    role: 'Slides & Lyric Automation Receiver',
    category: 'slides',
    badge: 'Presenter',
  },
  {
    name: 'ProPresenter',
    shortName: 'ProPresenter',
    transport: 'loopback',
    role: 'Slide & Lower-Third Receiver',
    category: 'slides',
    badge: 'ProPresenter',
  },
  {
    name: 'OBS Studio',
    shortName: 'OBS Studio',
    transport: 'loopback',
    role: 'Livestream Camera Scene Switching',
    category: 'video',
    badge: 'OBS',
  },
  {
    name: 'Lighting Console (DMX / Onyx / Lightkey)',
    shortName: 'Lighting Desk',
    transport: 'rtpmidi',
    role: 'Network / Local Lighting Console',
    networkPort: 5004,
    category: 'lighting',
    badge: 'Lights',
  },
  {
    name: 'Audio Mixer (X32 / SQ / Wing / Yamaha)',
    shortName: 'Audio Mixer',
    transport: 'hardware-usb',
    role: 'Sound Board Scenes & Mute Groups',
    category: 'audio',
    badge: 'Audio',
  },
];

function getCategoryIcon(category?: string, transport?: PortTransport) {
  if (transport === 'rtpmidi') return <Wifi className="h-4 w-4 text-cyan-400 shrink-0" />;
  if (transport === 'hardware-usb' || transport === 'hardware-din') {
    return <Usb className="h-4 w-4 text-amber-400 shrink-0" />;
  }
  switch (category) {
    case 'lighting':
      return <Lightbulb className="h-4 w-4 text-amber-300 shrink-0" />;
    case 'video':
      return <Tv className="h-4 w-4 text-violet-400 shrink-0" />;
    case 'audio':
      return <Sliders className="h-4 w-4 text-emerald-400 shrink-0" />;
    case 'tracks':
      return <Music className="h-4 w-4 text-cyan-300 shrink-0" />;
    default:
      return <Laptop className="h-4 w-4 text-emerald-400 shrink-0" />;
  }
}

export const QuickConnectWizardModal: React.FC<QuickConnectWizardModalProps> = ({
  ports,
  runningApps,
  rtpState,
  onScanWifi,
  onScanHardware,
  onComplete,
  onClose,
}) => {
  const [step, setStep] = useState<1 | 2 | 3>(1);
  const [selectedSourceKeys, setSelectedSourceKeys] = useState<string[]>([]);
  const [selectedDestKeys, setSelectedDestKeys] = useState<string[]>([]);
  const [setupName, setSetupName] = useState('Sunday Morning Booth');
  const [venueName, setVenueName] = useState('Main Auditorium');
  const [lockAfterSave, setLockAfterSave] = useState(true);
  const [scanning, setScanning] = useState(false);
  const [nowTick, setNowTick] = useState(() => Date.now());

  // Re-evaluate green live-signal flashes whenever incoming MIDI packets arrive
  const latestActivity = useMemo(
    () => ports.reduce((max, p) => Math.max(max, p.lastActivityAt || 0), 0),
    [ports]
  );

  useEffect(() => {
    if (!latestActivity) return;
    setNowTick(Date.now());
    const t = window.setTimeout(() => setNowTick(Date.now()), 1800);
    return () => window.clearTimeout(t);
  }, [latestActivity]);

  // Build unified candidate sources from real ports, Bonjour Wi-Fi peers, running Windows apps, and quick presets
  const sourceCandidates = useMemo<QuickConnectPresetTarget[]>(() => {
    const list: QuickConnectPresetTarget[] = [];
    const seenNames = new Set<string>();

    // 1. Existing real/configured MIDI input/duplex ports (with live signal flash support!)
    for (const p of ports) {
      if (p.direction === 'output') continue;
      const app = recognizePortApp(p, runningApps);
      const friendly = getFriendlyPortName(p, runningApps);
      seenNames.add(p.name.toLowerCase());
      list.push({
        key: `port:${p.id}`,
        existingPortId: p.id,
        name: friendly,
        shortName: app?.shortBadge || p.shortName,
        transport: p.transport,
        role: p.role,
        hostIp: p.hostIp,
        networkPort: p.networkPort,
        category: app?.category,
        badge: app?.shortBadge,
        isDiscoveredWifi: p.transport === 'rtpmidi',
        lastActivityAt: p.lastActivityAt,
      });
    }

    // 2. Live Bonjour/mDNS auto-discovered Wi-Fi peers (e.g., iPad Prime)
    for (const peer of rtpState?.directoryPeers || []) {
      if (seenNames.has(peer.name.toLowerCase())) continue;
      seenNames.add(peer.name.toLowerCase());
      list.push({
        key: `bonjour:${peer.host}:${peer.port}`,
        name: peer.name,
        shortName: peer.name.slice(0, 16),
        transport: 'rtpmidi',
        role: `Auto-Discovered Wi-Fi Device (${peer.host})`,
        hostIp: peer.host,
        networkPort: peer.port,
        category: 'tracks',
        badge: 'Wi-Fi Auto',
        isDiscoveredWifi: true,
      });
    }

    // 3. Currently running Windows booth apps that can send MIDI cues
    for (const app of runningApps) {
      if (!app.running || app.appId === 'virtual-cable' || app.appId === 'qlc-plus') continue;
      if (seenNames.has(app.displayName.toLowerCase())) continue;
      seenNames.add(app.displayName.toLowerCase());
      list.push({
        key: `running-src:${app.appId}`,
        name: app.displayName,
        shortName: app.shortBadge,
        transport: 'loopback',
        role: `Running on This PC (${app.processName})`,
        category: app.category,
        badge: app.shortBadge,
        isLiveRunning: true,
      });
    }

    // 4. Common quick-add booth sources if not already listed
    for (const preset of COMMON_SOURCES) {
      if (seenNames.has(preset.name.toLowerCase())) continue;
      list.push({
        key: `preset-src:${preset.shortName}`,
        ...preset,
      });
    }

    return list;
  }, [ports, rtpState?.directoryPeers, runningApps]);

  // Build unified candidate destinations
  const destinationCandidates = useMemo<QuickConnectPresetTarget[]>(() => {
    const list: QuickConnectPresetTarget[] = [];
    const seenNames = new Set<string>();

    for (const p of ports) {
      if (p.direction === 'input') continue;
      const app = recognizePortApp(p, runningApps);
      const friendly = getFriendlyPortName(p, runningApps);
      seenNames.add(p.name.toLowerCase());
      list.push({
        key: `port:${p.id}`,
        existingPortId: p.id,
        name: friendly,
        shortName: app?.shortBadge || p.shortName,
        transport: p.transport,
        role: p.role,
        hostIp: p.hostIp,
        networkPort: p.networkPort,
        category: app?.category,
        badge: app?.shortBadge,
      });
    }

    for (const app of runningApps) {
      if (!app.running || app.appId === 'virtual-cable') continue;
      if (seenNames.has(app.displayName.toLowerCase())) continue;
      seenNames.add(app.displayName.toLowerCase());
      list.push({
        key: `running-dst:${app.appId}`,
        name: app.displayName,
        shortName: app.shortBadge,
        transport: 'loopback',
        role: `Running on This PC (${app.processName})`,
        category: app.category,
        badge: app.shortBadge,
        isLiveRunning: true,
      });
    }

    for (const preset of COMMON_DESTINATIONS) {
      if (seenNames.has(preset.name.toLowerCase())) continue;
      list.push({
        key: `preset-dst:${preset.shortName}`,
        ...preset,
      });
    }

    return list;
  }, [ports, runningApps]);

  const toggleSource = (key: string) => {
    setSelectedSourceKeys((prev) =>
      prev.includes(key) ? prev.filter((k) => k !== key) : [...prev, key]
    );
  };

  const toggleDest = (key: string) => {
    setSelectedDestKeys((prev) =>
      prev.includes(key) ? prev.filter((k) => k !== key) : [...prev, key]
    );
  };

  const chosenSources = useMemo(
    () => sourceCandidates.filter((c) => selectedSourceKeys.includes(c.key)),
    [sourceCandidates, selectedSourceKeys]
  );

  const chosenDests = useMemo(
    () =>
      destinationCandidates.filter(
        (c) =>
          selectedDestKeys.includes(c.key) &&
          !selectedSourceKeys.includes(c.key)
      ),
    [destinationCandidates, selectedDestKeys, selectedSourceKeys]
  );

  const handleRescan = () => {
    setScanning(true);
    onScanWifi();
    onScanHardware();
    window.setTimeout(() => setScanning(false), 900);
  };

  const handleFinish = () => {
    if (chosenSources.length === 0 || chosenDests.length === 0) return;
    onComplete({
      setupName: setupName.trim() || 'Booth Quick Setup',
      venueName: venueName.trim() || 'Main Room',
      sources: chosenSources,
      destinations: chosenDests,
      lockAfterSave,
    });
    onClose();
  };

  return (
    <div
      className="fixed inset-0 z-50 flex items-center justify-center bg-black/75 p-4 backdrop-blur-xs"
      role="dialog"
      aria-modal="true"
      aria-labelledby="quick-connect-title"
      onClick={onClose}
    >
      <div
        className="w-full max-w-3xl max-h-[88vh] flex flex-col rounded-xl border border-slate-800 bg-surface shadow-2xl overflow-hidden"
        onClick={(e) => e.stopPropagation()}
      >
        {/* Header */}
        <div className="flex items-start justify-between gap-4 border-b border-slate-800 px-6 py-4">
          <div className="min-w-0">
            <h2
              id="quick-connect-title"
              className="font-display text-lg font-semibold text-slate-50 flex items-center gap-2"
            >
              <Zap className="h-4 w-4 text-cyan-400 shrink-0" />
              <span>Quick Connect Setup Wizard</span>
            </h2>
            <p className="mt-0.5 text-xs text-slate-400">
              Connect your iPad, booth PC apps, and lighting or audio in 3 easy steps—no IP addresses
              or channel math needed.
            </p>
          </div>
          <button
            type="button"
            onClick={onClose}
            aria-label="Close Quick Setup Wizard"
            className="rounded-lg p-1.5 text-slate-400 hover:bg-slate-800 hover:text-slate-100 shrink-0"
          >
            <X className="h-4 w-4" />
          </button>
        </div>

        {/* 3-Step Indicator Bar */}
        <div className="grid grid-cols-3 border-b border-slate-800 bg-canvas/60 text-xs">
          {[
            { num: 1 as const, label: '1. Pick Sources' },
            { num: 2 as const, label: '2. Pick Destinations' },
            { num: 3 as const, label: '3. Auto-Save & Lock' },
          ].map((s) => {
            const active = step === s.num;
            const done = step > s.num;
            return (
              <button
                key={s.num}
                type="button"
                onClick={() => {
                  if (s.num === 1 || (s.num === 2 && chosenSources.length > 0) || (s.num === 3 && chosenSources.length > 0 && chosenDests.length > 0)) {
                    setStep(s.num);
                  }
                }}
                className={`flex items-center justify-center gap-2 py-3 px-3 font-semibold border-b-2 transition-colors whitespace-nowrap ${
                  active
                    ? 'border-cyan-400 text-cyan-300 bg-cyan-500/5'
                    : done
                    ? 'border-emerald-500/70 text-emerald-300'
                    : 'border-transparent text-slate-500'
                }`}
              >
                {done && <Check className="h-3.5 w-3.5 text-emerald-400 shrink-0" />}
                <span>{s.label}</span>
              </button>
            );
          })}
        </div>

        {/* Body */}
        <div className="flex-1 overflow-y-auto p-6 space-y-5">
          {step === 1 && (
            <>
              <div className="flex flex-col sm:flex-row sm:items-center justify-between gap-3">
                <div>
                  <h3 className="text-sm font-semibold text-slate-100">
                    What is SENDING cues? (Select one or more)
                  </h3>
                  <p className="text-xs text-slate-400 mt-0.5">
                    Press a button or play a cue on your iPad or controller—its card will flash green
                    automatically so you never have to guess port names.
                  </p>
                </div>
                <button
                  type="button"
                  onClick={handleRescan}
                  className="inline-flex items-center gap-1.5 rounded-lg border border-slate-700 bg-canvas px-3 py-1.5 text-xs font-medium text-slate-200 hover:border-cyan-500/60 hover:text-cyan-300 whitespace-nowrap shrink-0"
                >
                  <RefreshCw className={`h-3.5 w-3.5 ${scanning ? 'animate-spin' : ''}`} />
                  <span>Scan Wi-Fi &amp; USB</span>
                </button>
              </div>

              {/* Zero-Config Bonjour Status Strip */}
              <div className="rounded-lg border border-slate-800 bg-well px-4 py-2.5 flex flex-wrap items-center justify-between gap-2 text-xs">
                <div className="flex items-center gap-2 text-slate-300">
                  <Wifi className="h-3.5 w-3.5 text-cyan-400 shrink-0" />
                  <span>
                    Broadcasting on Wi-Fi as{' '}
                    <strong className="text-slate-100">
                      {rtpState?.bonjourBroadcastName || 'Midi Director'}
                    </strong>
                  </span>
                </div>
                <span className="text-emerald-400 font-medium">
                  Auto-Accept Incoming iPad / Wi-Fi Sessions: ON
                </span>
              </div>

              <div className="grid grid-cols-1 sm:grid-cols-2 gap-3">
                {sourceCandidates.map((item) => {
                  const selected = selectedSourceKeys.includes(item.key);
                  const liveFlash =
                    Boolean(item.lastActivityAt) && nowTick - (item.lastActivityAt || 0) < 1800;

                  return (
                    <button
                      key={item.key}
                      type="button"
                      onClick={() => toggleSource(item.key)}
                      className={`text-left rounded-xl border p-4 transition-all ${
                        liveFlash
                          ? 'border-emerald-400 bg-emerald-500/15 ring-1 ring-emerald-400/50'
                          : selected
                          ? 'border-cyan-400 bg-cyan-500/10'
                          : 'border-slate-800 bg-well hover:border-slate-700'
                      }`}
                    >
                      <div className="flex items-start justify-between gap-2">
                        <div className="flex items-center gap-2.5 min-w-0">
                          {getCategoryIcon(item.category, item.transport)}
                          <span className="text-sm font-semibold text-slate-100 truncate">
                            {item.name}
                          </span>
                        </div>
                        <span
                          className={`flex h-5 w-5 items-center justify-center rounded-md border shrink-0 ${
                            selected
                              ? 'border-cyan-400 bg-cyan-500 text-slate-950'
                              : 'border-slate-700 bg-canvas'
                          }`}
                        >
                          {selected && <Check className="h-3.5 w-3.5 stroke-[3]" />}
                        </span>
                      </div>

                      <div className="mt-2 flex flex-wrap items-center gap-x-2 gap-y-1 text-xs text-slate-400">
                        {liveFlash ? (
                          <span className="font-semibold text-emerald-300">
                            Signal Detected! (Active Now)
                          </span>
                        ) : item.isLiveRunning ? (
                          <span className="text-emerald-400 font-medium">Running on This PC</span>
                        ) : item.isDiscoveredWifi ? (
                          <span className="text-cyan-300">Auto-Discovered on Wi-Fi</span>
                        ) : (
                          <span>{item.role}</span>
                        )}
                      </div>
                    </button>
                  );
                })}
              </div>
            </>
          )}

          {step === 2 && (
            <>
              <div>
                <h3 className="text-sm font-semibold text-slate-100">
                  Where should those cues GO? (Select one or more)
                </h3>
                <p className="text-xs text-slate-400 mt-0.5">
                  Pick QLC+ Lighting, Presenter, OBS, or your sound board. Selecting multiple sources
                  in Step 1 automatically merges them cleanly into your chosen destination.
                </p>
              </div>

              {chosenSources.length >= 2 && (
                <div className="rounded-lg border border-emerald-500/35 bg-emerald-500/10 px-4 py-3 text-xs text-emerald-200">
                  <strong>Simultaneous MIDI Merge Active:</strong> All {chosenSources.length}{' '}
                  selected sources ({chosenSources.map((s) => s.shortName).join(' + ')}) will merge
                  into each destination below with zero dropped or colliding notes.
                </div>
              )}

              <div className="grid grid-cols-1 sm:grid-cols-2 gap-3">
                {destinationCandidates
                  .filter((c) => !selectedSourceKeys.includes(c.key))
                  .map((item) => {
                    const selected = selectedDestKeys.includes(item.key);
                    return (
                      <button
                        key={item.key}
                        type="button"
                        onClick={() => toggleDest(item.key)}
                        className={`text-left rounded-xl border p-4 transition-all ${
                          selected
                            ? 'border-cyan-400 bg-cyan-500/10'
                            : 'border-slate-800 bg-well hover:border-slate-700'
                        }`}
                      >
                        <div className="flex items-start justify-between gap-2">
                          <div className="flex items-center gap-2.5 min-w-0">
                            {getCategoryIcon(item.category, item.transport)}
                            <span className="text-sm font-semibold text-slate-100 truncate">
                              {item.name}
                            </span>
                          </div>
                          <span
                            className={`flex h-5 w-5 items-center justify-center rounded-md border shrink-0 ${
                              selected
                                ? 'border-cyan-400 bg-cyan-500 text-slate-950'
                                : 'border-slate-700 bg-canvas'
                            }`}
                          >
                            {selected && <Check className="h-3.5 w-3.5 stroke-[3]" />}
                          </span>
                        </div>
                        <p className="mt-2 text-xs text-slate-400">
                          {item.isLiveRunning ? (
                            <span className="text-emerald-400 font-medium">
                              Running on This PC · Ready
                            </span>
                          ) : (
                            item.role
                          )}
                        </p>
                      </button>
                    );
                  })}
              </div>
            </>
          )}

          {step === 3 && (
            <div className="space-y-5">
              <div>
                <h3 className="text-sm font-semibold text-slate-100">
                  Review, Auto-Save to PC &amp; Lock for Showtime
                </h3>
                <p className="text-xs text-slate-400 mt-0.5">
                  Your routing saves locally to{' '}
                  <span className="font-mono text-slate-300">
                    %APPDATA%\MidiDirector\presets.json
                  </span>{' '}
                  so it reloads automatically next week even without internet.
                </p>
              </div>

              {/* Visual Connection Summary */}
              <div className="rounded-xl border border-slate-800 bg-well p-4 space-y-3">
                <p className="text-xs font-medium text-slate-400">
                  Connections Ready to Activate ({chosenSources.length * chosenDests.length} route
                  {chosenSources.length * chosenDests.length === 1 ? '' : 's'})
                </p>
                <div className="flex flex-col sm:flex-row sm:items-center gap-3">
                  <div className="flex-1 space-y-1.5">
                    {chosenSources.map((s) => (
                      <div
                        key={s.key}
                        className="flex items-center gap-2 rounded-lg border border-slate-800 bg-canvas px-3 py-2 text-xs font-medium text-slate-100"
                      >
                        {getCategoryIcon(s.category, s.transport)}
                        <span className="truncate">{s.name}</span>
                      </div>
                    ))}
                  </div>
                  <div className="flex items-center justify-center text-cyan-400 shrink-0">
                    <ArrowRight className="h-5 w-5" />
                  </div>
                  <div className="flex-1 space-y-1.5">
                    {chosenDests.map((d) => (
                      <div
                        key={d.key}
                        className="flex items-center gap-2 rounded-lg border border-emerald-500/35 bg-emerald-500/10 px-3 py-2 text-xs font-medium text-emerald-100"
                      >
                        {getCategoryIcon(d.category, d.transport)}
                        <span className="truncate">{d.name}</span>
                      </div>
                    ))}
                  </div>
                </div>
              </div>

              <div className="grid grid-cols-1 sm:grid-cols-2 gap-4">
                <div>
                  <label
                    htmlFor="wizard-setup-name"
                    className="block text-xs font-medium text-slate-300 mb-1.5"
                  >
                    Booth Preset Name
                  </label>
                  <input
                    id="wizard-setup-name"
                    type="text"
                    value={setupName}
                    onChange={(e) => setSetupName(e.target.value)}
                    placeholder="e.g., Sunday Morning Service"
                    className="w-full rounded-lg border border-slate-700 bg-canvas px-3 py-2 text-sm text-slate-100 focus:border-cyan-500 focus:outline-none"
                  />
                </div>
                <div>
                  <label
                    htmlFor="wizard-venue-name"
                    className="block text-xs font-medium text-slate-300 mb-1.5"
                  >
                    Room / Venue Label
                  </label>
                  <input
                    id="wizard-venue-name"
                    type="text"
                    value={venueName}
                    onChange={(e) => setVenueName(e.target.value)}
                    placeholder="e.g., Main Sanctuary or Community Stage"
                    className="w-full rounded-lg border border-slate-700 bg-canvas px-3 py-2 text-sm text-slate-100 focus:border-cyan-500 focus:outline-none"
                  />
                </div>
              </div>

              {/* Lock Route Toggle */}
              <button
                type="button"
                onClick={() => setLockAfterSave((v) => !v)}
                className={`w-full flex items-center justify-between gap-4 rounded-xl border p-4 text-left transition-colors ${
                  lockAfterSave
                    ? 'border-amber-500/50 bg-amber-500/10'
                    : 'border-slate-800 bg-well hover:border-slate-700'
                }`}
              >
                <div className="flex items-start gap-3">
                  {lockAfterSave ? (
                    <Lock className="h-5 w-5 text-amber-400 shrink-0 mt-0.5" />
                  ) : (
                    <Unlock className="h-5 w-5 text-slate-400 shrink-0 mt-0.5" />
                  )}
                  <div>
                    <p className="text-sm font-semibold text-slate-100">
                      Lock Route (Prevent Accidental Edits)
                    </p>
                    <p className="mt-0.5 text-xs text-slate-400">
                      Recommended for Sunday mornings and live theater—volunteers can run cues and
                      hit Panic safely without accidentally unplugging a route.
                    </p>
                  </div>
                </div>
                <span
                  className={`rounded-lg px-3 py-1 text-xs font-semibold shrink-0 ${
                    lockAfterSave
                      ? 'bg-amber-500 text-slate-950'
                      : 'bg-slate-800 text-slate-300'
                  }`}
                >
                  {lockAfterSave ? 'Locked ON' : 'Unlocked'}
                </span>
              </button>
            </div>
          )}
        </div>

        {/* Footer Actions */}
        <div className="flex items-center justify-between gap-3 border-t border-slate-800 bg-canvas/60 px-6 py-4">
          {step > 1 ? (
            <button
              type="button"
              onClick={() => setStep((s) => (s === 3 ? 2 : 1))}
              className="inline-flex items-center gap-1.5 rounded-lg border border-slate-700 px-4 py-2 text-xs font-medium text-slate-200 hover:bg-slate-800 whitespace-nowrap"
            >
              <ArrowLeft className="h-3.5 w-3.5" />
              <span>Back</span>
            </button>
          ) : (
            <span className="text-xs text-slate-400">
              {chosenSources.length} source{chosenSources.length === 1 ? '' : 's'} selected
            </span>
          )}

          <div className="flex items-center gap-2.5">
            {step === 1 && (
              <button
                type="button"
                disabled={chosenSources.length === 0}
                onClick={() => setStep(2)}
                className="inline-flex items-center gap-1.5 rounded-lg bg-cyan-500 px-5 py-2 text-xs font-semibold text-slate-950 hover:bg-cyan-400 transition-colors disabled:opacity-40 whitespace-nowrap"
              >
                <span>Next: Pick Destinations</span>
                <ArrowRight className="h-3.5 w-3.5" />
              </button>
            )}
            {step === 2 && (
              <button
                type="button"
                disabled={chosenDests.length === 0}
                onClick={() => setStep(3)}
                className="inline-flex items-center gap-1.5 rounded-lg bg-cyan-500 px-5 py-2 text-xs font-semibold text-slate-950 hover:bg-cyan-400 transition-colors disabled:opacity-40 whitespace-nowrap"
              >
                <span>Next: Save &amp; Lock</span>
                <ArrowRight className="h-3.5 w-3.5" />
              </button>
            )}
            {step === 3 && (
              <button
                type="button"
                onClick={handleFinish}
                className="inline-flex items-center gap-1.5 rounded-lg bg-emerald-500 px-5 py-2 text-xs font-semibold text-slate-950 hover:bg-emerald-400 transition-colors whitespace-nowrap"
              >
                <Check className="h-4 w-4 stroke-[2.5]" />
                <span>{lockAfterSave ? 'Save, Connect & Lock' : 'Save & Connect'}</span>
              </button>
            )}
          </div>
        </div>
      </div>
    </div>
  );
};
