import React, { useCallback, useEffect, useMemo, useRef, useState } from 'react';
import {
  Activity,
  AlertOctagon,
  ArrowLeft,
  ArrowRight,
  Bluetooth,
  Cable,
  CheckCircle2,
  ChevronDown,
  ChevronUp,
  Clock,
  Download,
  Edit3,
  KeyRound,
  Lock,
  Monitor,
  Moon,
  Network,
  Play,
  Plus,
  RotateCcw,
  Share,
  ShieldAlert,
  Sun,
  Trash2,
  Unlock,
  X,
  Zap,
} from 'lucide-react';
import {
  ClientPresetPackage,
  LiveTelemetryMetrics,
  MidiPacketLog,
  MidiPort,
  RemoteAccessScope,
  RemoteDevicePlatform,
  RemoteUiRole,
  ShowMacroCue,
  ShowProfile,
} from '../types/midi';
import { AppThemeId } from '../data/themes';
import { encodeMidiBytes } from '../engine/midiCodec';
import {
  detectMobilePlatform,
  getDefaultDeviceName,
  useRemoteClientBridge,
} from '../hooks/useRemoteBridge';
import { useRtpMidiClient } from '../hooks/useRtpMidiClient';
import { usePWAInstall } from '../hooks/usePWAInstall';
import { BrandLogo } from './BrandLogo';

type MobileBottomTab = 'sessions' | 'pad' | 'monitor';

interface VolunteerPadButton {
  id: string;
  label: string;
  subtitle: string;
  color: 'emerald' | 'blue' | 'amber' | 'slate';
  messageType: 'Note On' | 'Control Change' | 'Program Change';
  channel: number;
  data1: number;
  data2: number;
}

const VOLUNTEER_PADS_STORAGE_KEY = 'midi-director-rtpmidi-volunteer-pads-v2';

const DEFAULT_VOLUNTEER_PADS: VolunteerPadButton[] = [
  {
    id: 'next-slide',
    label: 'NEXT SLIDE',
    subtitle: 'Advance Cue / Slide',
    color: 'emerald',
    messageType: 'Note On',
    channel: 1,
    data1: 60,
    data2: 127,
  },
  {
    id: 'prev-slide',
    label: 'PREV SLIDE',
    subtitle: 'Step Back 1 Slide',
    color: 'blue',
    messageType: 'Note On',
    channel: 1,
    data1: 61,
    data2: 127,
  },
  {
    id: 'lights-on',
    label: 'LIGHTS ON',
    subtitle: 'House & Stage Full',
    color: 'amber',
    messageType: 'Note On',
    channel: 2,
    data1: 72,
    data2: 127,
  },
  {
    id: 'blackout',
    label: 'BLACKOUT',
    subtitle: 'All Stage Lights Out',
    color: 'slate',
    messageType: 'Note On',
    channel: 2,
    data1: 73,
    data2: 127,
  },
];

function loadVolunteerPads(): VolunteerPadButton[] {
  if (typeof window === 'undefined') return DEFAULT_VOLUNTEER_PADS;
  try {
    const raw = localStorage.getItem(VOLUNTEER_PADS_STORAGE_KEY);
    if (!raw) return DEFAULT_VOLUNTEER_PADS;
    const parsed = JSON.parse(raw);
    if (Array.isArray(parsed) && parsed.length === DEFAULT_VOLUNTEER_PADS.length) {
      return parsed;
    }
  } catch {
    // fallback to defaults
  }
  return DEFAULT_VOLUNTEER_PADS;
}

const PAD_STYLES: Record<
  VolunteerPadButton['color'],
  { base: string; active: string; meta: string }
> = {
  emerald: {
    base: 'border-emerald-400/70 bg-emerald-500/20 text-emerald-50 hover:bg-emerald-500/30',
    active: 'border-emerald-200 bg-emerald-400 text-slate-950 scale-[0.97]',
    meta: 'text-emerald-300',
  },
  blue: {
    base: 'border-sky-400/70 bg-sky-500/20 text-sky-50 hover:bg-sky-500/30',
    active: 'border-sky-200 bg-sky-400 text-slate-950 scale-[0.97]',
    meta: 'text-sky-300',
  },
  amber: {
    base: 'border-amber-400/70 bg-amber-500/20 text-amber-50 hover:bg-amber-500/30',
    active: 'border-amber-200 bg-amber-400 text-slate-950 scale-[0.97]',
    meta: 'text-amber-300',
  },
  slate: {
    base: 'border-orange-400/60 bg-slate-800/95 text-orange-50 hover:bg-slate-800',
    active: 'border-orange-200 bg-orange-400 text-slate-950 scale-[0.97]',
    meta: 'text-orange-300',
  },
};

function renderVolunteerPadIcon(id: string) {
  switch (id) {
    case 'next-slide':
      return <ArrowRight className="h-7 w-7 shrink-0" />;
    case 'prev-slide':
      return <ArrowLeft className="h-7 w-7 shrink-0" />;
    case 'lights-on':
      return <Sun className="h-7 w-7 shrink-0" />;
    case 'blackout':
      return <Moon className="h-7 w-7 shrink-0" />;
    default:
      return <Zap className="h-7 w-7 shrink-0" />;
  }
}

function formatTimeShort(ts: number): string {
  const d = new Date(ts);
  return `${String(d.getHours()).padStart(2, '0')}:${String(d.getMinutes()).padStart(
    2,
    '0'
  )}:${String(d.getSeconds()).padStart(2, '0')}`;
}

interface MobileCompanionAppProps {
  /** If true, renders cleanly inside a desktop phone simulator frame instead of full viewport */
  embeddedPreview?: boolean;
  initialMode?: 'remote' | 'standalone';
  initialRole?: RemoteUiRole;
  initialPairingCode?: string;
  onExitToDesktop?: () => void;
  profiles: ShowProfile[];
  activeProfile: ShowProfile;
  activeProfileId: string;
  onSelectProfile: (id: string) => void;
  showLocked: boolean;
  onToggleShowLock: () => void;
  logs: MidiPacketLog[];
  onClearLogs: () => void;
  activeThemeId: AppThemeId;
  onSelectTheme: (id: AppThemeId) => void;
  clientPackages: ClientPresetPackage[];
  onLoadClientPackage: (pkg: ClientPresetPackage) => void;
  onFireMacro: (macro: ShowMacroCue) => void;
  onFireSourceTest: (sourceId: string, bytes: number[], summary?: string) => void;
  onSendStandalonePadMidi?: (bytes: number[], summary: string) => number | void;
  onFireSimultaneousMultiSource: (sourceIds: string[]) => void;
  onRunPreFlightDiagnostic?: () => void;
  onTriggerPanic: () => void;
  onToggleRoute: (sourceId: string, destinationId: string) => void;
  onTogglePortMute: (portId: string) => void;
  onTogglePortConnected: (portId: string) => void;
  onAddPort: (port: Omit<MidiPort, 'id' | 'packetsIn' | 'packetsOut' | 'lastActivityAt'>) => void;
  onConnectWebMidi: () => void;
  onConnectBluetooth: () => void;
  liveTelemetry?: LiveTelemetryMetrics;
  appLockEnabled?: boolean;
  onLockNow?: () => void;
  cloudSecurityNode?: React.ReactNode;
}

const HOLD_UNLOCK_MS = 3000;

export const MobileCompanionApp: React.FC<MobileCompanionAppProps> = ({
  embeddedPreview = false,
  initialMode = 'remote',
  initialRole = 'stage',
  initialPairingCode = '',
  onExitToDesktop,
  activeProfile,
  logs,
  onClearLogs,
  onFireSourceTest,
  onSendStandalonePadMidi,
  onTriggerPanic,
  onConnectWebMidi,
  onConnectBluetooth,
  appLockEnabled = false,
  onLockNow,
}) => {
  const detectedPlatform = useMemo(() => detectMobilePlatform(), []);
  const [activeTab, setActiveTab] = useState<MobileBottomTab>(
    initialMode === 'standalone' ? 'pad' : 'sessions'
  );

  // Real RFC 6295 rtpMIDI Session Manager Client (1s silent auto-reconnect)
  const rtpMidi = useRtpMidiClient();
  // Permission-gated Booth PC Remote Control Bridge (for Stage/FOH desktop macros & mutes)
  const remote = useRemoteClientBridge();
  const pwaInstall = usePWAInstall();

  const [installBannerDismissed, setInstallBannerDismissed] = useState(false);

  // New / Edit Session UI state
  const [showNewSessionForm, setShowNewSessionForm] = useState(false);
  const [newSessionName, setNewSessionName] = useState('');
  const [newSessionPort, setNewSessionPort] = useState('5004');
  const [editingSessionId, setEditingSessionId] = useState<string | null>(null);
  const [editSessionName, setEditSessionName] = useState('');
  const [editSessionPort, setEditSessionPort] = useState('5004');

  // Add Manual Peer IP Form state
  const [showAddPeerForm, setShowAddPeerForm] = useState(false);
  const [newPeerName, setNewPeerName] = useState('');
  const [newPeerHost, setNewPeerHost] = useState('');
  const [newPeerPort, setNewPeerPort] = useState('5004');

  // Booth PC Remote Pairing collapsible panel inside Sessions
  const [showRemoteBridgePanel, setShowRemoteBridgePanel] = useState(Boolean(initialPairingCode));
  const [pairingCode, setPairingCode] = useState(initialPairingCode);
  const [platform] = useState<RemoteDevicePlatform>(
    detectedPlatform === 'Web' ? 'iOS' : detectedPlatform
  );
  const [deviceName] = useState(() =>
    getDefaultDeviceName(detectedPlatform === 'Web' ? 'iOS' : detectedPlatform)
  );
  const [requestedScope, setRequestedScope] = useState<RemoteAccessScope>(
    initialRole === 'foh' ? 'full-control' : 'cue-only'
  );

  useEffect(() => {
    if (initialPairingCode) {
      setPairingCode(initialPairingCode);
      setShowRemoteBridgePanel(true);
    }
  }, [initialPairingCode]);

  useEffect(() => {
    setRequestedScope(initialRole === 'foh' ? 'full-control' : 'cue-only');
  }, [initialRole]);

  const autoRequestedCodeRef = useRef<string>('');
  const requestRemoteAccess = remote.requestAccess;

  useEffect(() => {
    if (embeddedPreview) return;
    const cleanCode = initialPairingCode.trim();
    if (!cleanCode || autoRequestedCodeRef.current === cleanCode) return;
    autoRequestedCodeRef.current = cleanCode;
    const targetPlatform = detectedPlatform === 'Web' ? 'iOS' : detectedPlatform;
    requestRemoteAccess({
      pairingCode: cleanCode,
      deviceName: getDefaultDeviceName(targetPlatform),
      platform: targetPlatform,
      requestedScope: initialRole === 'foh' ? 'full-control' : 'cue-only',
    });
  }, [detectedPlatform, embeddedPreview, initialPairingCode, initialRole, requestRemoteAccess]);

  // Simple Volunteer Pad State + 3-Second Hold Settings Lock
  const [pads, setPads] = useState<VolunteerPadButton[]>(loadVolunteerPads);
  const [activePadId, setActivePadId] = useState<string | null>(null);
  const [padFeedback, setPadFeedback] = useState('');
  const [panicArmed, setPanicArmed] = useState(false);
  const [padSettingsUnlocked, setPadSettingsUnlocked] = useState(false);
  const [holdProgressPct, setHoldProgressPct] = useState(0);

  const panicTimerRef = useRef<number | null>(null);
  const flashTimerRef = useRef<number | null>(null);
  const holdStartRef = useRef<number | null>(null);
  const holdRafRef = useRef<number | null>(null);

  useEffect(() => {
    try {
      localStorage.setItem(VOLUNTEER_PADS_STORAGE_KEY, JSON.stringify(pads));
    } catch {
      // ignore storage errors
    }
  }, [pads]);

  useEffect(() => {
    return () => {
      if (panicTimerRef.current) window.clearTimeout(panicTimerRef.current);
      if (flashTimerRef.current) window.clearTimeout(flashTimerRef.current);
      if (holdRafRef.current) window.cancelAnimationFrame(holdRafRef.current);
    };
  }, []);

  const cancelHoldUnlock = useCallback(() => {
    holdStartRef.current = null;
    if (holdRafRef.current !== null) {
      window.cancelAnimationFrame(holdRafRef.current);
      holdRafRef.current = null;
    }
    setHoldProgressPct(0);
  }, []);

  const startHoldUnlock = useCallback(() => {
    if (padSettingsUnlocked) return;
    cancelHoldUnlock();
    holdStartRef.current = performance.now();
    const step = (now: number) => {
      if (holdStartRef.current === null) return;
      const elapsed = now - holdStartRef.current;
      const pct = Math.min(100, (elapsed / HOLD_UNLOCK_MS) * 100);
      setHoldProgressPct(pct);
      if (elapsed >= HOLD_UNLOCK_MS) {
        holdStartRef.current = null;
        holdRafRef.current = null;
        setHoldProgressPct(0);
        setPadSettingsUnlocked(true);
        return;
      }
      holdRafRef.current = window.requestAnimationFrame(step);
    };
    holdRafRef.current = window.requestAnimationFrame(step);
  }, [cancelHoldUnlock, padSettingsUnlocked]);

  const senders = useMemo(
    () => activeProfile.ports.filter((p) => p.direction === 'input' || p.direction === 'duplex'),
    [activeProfile.ports]
  );

  const activeSession = rtpMidi.selectedSession;
  const activeParticipantCount = activeSession
    ? activeSession.participants.filter((p) => p.status === 'connected').length
    : 0;

  const transmitMidiCue = (bytes: number[], label: string) => {
    // 1. Transmit directly over the active RFC 6295 rtpMIDI network session
    rtpMidi.sendRtpMidi(bytes, label, activeSession?.id);

    // 2. Also send via local WebMIDI / Bluetooth LE MIDI for zero-PC standalone reliability
    if (onSendStandalonePadMidi) {
      onSendStandalonePadMidi(bytes, label);
    } else if (senders[0]) {
      onFireSourceTest(senders[0].id, bytes, label);
    }
  };

  const handleTriggerVolunteerPad = (pad: VolunteerPadButton) => {
    const bytes = encodeMidiBytes(pad.messageType, pad.channel, pad.data1, pad.data2);
    const summary = `${pad.label} · Ch ${pad.channel} #${pad.data1}`;
    transmitMidiCue(bytes, summary);

    setActivePadId(pad.id);
    setPadFeedback(
      activeSession
        ? `Sent ${pad.label} over ${activeSession.name} :${activeSession.port}`
        : `Sent ${pad.label} over Local MIDI (no RTP-MIDI session active)`
    );
    if (flashTimerRef.current) window.clearTimeout(flashTimerRef.current);
    flashTimerRef.current = window.setTimeout(() => setActivePadId(null), 240);
  };

  const handleGuardedPanic = () => {
    if (!panicArmed) {
      setPanicArmed(true);
      if (panicTimerRef.current) window.clearTimeout(panicTimerRef.current);
      panicTimerRef.current = window.setTimeout(() => setPanicArmed(false), 3500);
      return;
    }

    if (panicTimerRef.current) window.clearTimeout(panicTimerRef.current);
    setPanicArmed(false);

    // Broadcast All Notes Off (CC 123) + All Sound Off (CC 120) across all 16 channels via rtpMIDI
    for (let ch = 1; ch <= 16; ch++) {
      rtpMidi.sendRtpMidi(
        encodeMidiBytes('Control Change', ch, 123, 0),
        `MIDI PANIC CC 123 Ch ${ch}`,
        activeSession?.id
      );
      rtpMidi.sendRtpMidi(
        encodeMidiBytes('Control Change', ch, 120, 0),
        `MIDI PANIC CC 120 Ch ${ch}`,
        activeSession?.id
      );
    }
    if (remote.status === 'approved') {
      remote.sendCommand({ action: 'midi_panic' });
    }
    onTriggerPanic();
    setPadFeedback('MIDI PANIC transmitted (All Notes & Sound Off across 16 channels)');
  };

  const handleSendTestPing = () => {
    const pingBytes = encodeMidiBytes('Control Change', 16, 127, 1);
    transmitMidiCue(pingBytes, 'rtpMIDI Diagnostic Ping (CC 127)');
  };

  const handleCreateSessionSubmit = (e: React.FormEvent) => {
    e.preventDefault();
    if (!newSessionName.trim()) return;
    rtpMidi.createSession(newSessionName.trim(), Number(newSessionPort) || 5004);
    setNewSessionName('');
    setNewSessionPort(String((Number(newSessionPort) || 5004) + 2));
    setShowNewSessionForm(false);
  };

  const handleSaveSessionEdit = (e: React.FormEvent, id: string) => {
    e.preventDefault();
    rtpMidi.updateSession(id, {
      name: editSessionName.trim() || 'Mobile Session',
      port: Number(editSessionPort) || 5004,
    });
    setEditingSessionId(null);
  };

  const handleAddPeerSubmit = (e: React.FormEvent) => {
    e.preventDefault();
    if (!newPeerHost.trim()) return;
    rtpMidi.addPeer(
      newPeerName.trim() || `rtpMIDI ${newPeerHost.trim()}`,
      newPeerHost.trim(),
      Number(newPeerPort) || 5004
    );
    setNewPeerName('');
    setNewPeerHost('');
    setNewPeerPort('5004');
    setShowAddPeerForm(false);
  };

  const handleRequestRemoteAccess = (e: React.FormEvent) => {
    e.preventDefault();
    if (!pairingCode.trim()) return;
    remote.requestAccess({
      pairingCode: pairingCode.trim(),
      deviceName,
      platform,
      requestedScope,
    });
  };

  const headerStatus = useMemo(() => {
    if (rtpMidi.bridgeStatus === 'connected') {
      const rttLabel =
        rtpMidi.totals.measuredRtt !== null ? ` · ${rtpMidi.totals.measuredRtt} ms` : '';
      return {
        text: `rtpMIDI Live${rttLabel}`,
        color: 'text-emerald-400',
        dot: 'bg-emerald-400',
      };
    }
    return {
      text: 'Reconnecting...',
      color: 'text-amber-400',
      dot: 'bg-amber-400 animate-pulse',
    };
  }, [rtpMidi.bridgeStatus, rtpMidi.totals.measuredRtt]);

  const combinedMonitorRows = useMemo(() => {
    const rtpRows = rtpMidi.packetLogs.map((p) => ({
      id: p.id,
      time: formatTimeShort(p.timestamp),
      direction: p.direction,
      source: p.sessionName,
      target: p.peerName,
      summary: p.summary,
      hex: p.bytes.map((b) => b.toString(16).padStart(2, '0').toUpperCase()).join(' '),
      latencyMs: p.latencyMs,
      epoch: p.timestamp,
    }));
    const localRows = logs.slice(0, 20).map((l) => ({
      id: l.id,
      time: l.timestamp.slice(0, 8),
      direction: l.direction === 'IN' ? ('RX' as const) : ('TX' as const),
      source: l.sourcePortName,
      target: l.destinationPortName,
      summary: l.summary,
      hex: l.rawHex,
      latencyMs: l.latencyMs,
      epoch: l.epochMs,
    }));
    return [...rtpRows, ...localRows].sort((a, b) => b.epoch - a.epoch).slice(0, 60);
  }, [logs, rtpMidi.packetLogs]);

  const containerClass = embeddedPreview
    ? 'relative flex flex-col h-[680px] w-full max-w-[390px] mx-auto rounded-[28px] border-2 border-slate-700 bg-canvas text-slate-100 overflow-hidden shadow-2xl'
    : 'min-h-[100dvh] w-full max-w-[834px] mx-auto bg-canvas text-slate-100 flex flex-col overflow-x-hidden border-x border-slate-800/70';

  return (
    <div className={containerClass}>
      {/* Compact Sticky Mobile Top App Bar (56px max, zero overflow) */}
      <header className="sticky top-0 z-30 shrink-0 h-14 border-b border-slate-800/90 bg-sidebar/95 backdrop-blur-md px-4 flex items-center justify-between gap-2">
        <div className="min-w-0 flex items-center gap-2">
          <BrandLogo compact />
        </div>

        <div className="flex items-center gap-2 shrink-0">
          {/* Live rtpMIDI Network Telemetry Readout */}
          <div className="flex items-center gap-1.5 text-[11px] font-semibold font-mono tabular-nums whitespace-nowrap">
            <span className={`h-2 w-2 rounded-full shrink-0 ${headerStatus.dot}`} />
            <span className={headerStatus.color}>{headerStatus.text}</span>
          </div>

          {!embeddedPreview && appLockEnabled && onLockNow && (
            <button
              type="button"
              onClick={onLockNow}
              aria-label="Lock app"
              className="min-h-[40px] min-w-[40px] inline-flex items-center justify-center rounded-lg border border-slate-700 bg-canvas text-cyan-300 hover:border-cyan-500/60"
            >
              <Lock className="h-4 w-4" />
            </button>
          )}

          {!embeddedPreview && onExitToDesktop && (
            <button
              type="button"
              onClick={onExitToDesktop}
              aria-label="Switch to desktop console"
              className="min-h-[40px] inline-flex items-center gap-1.5 rounded-lg border border-slate-700 bg-canvas px-2.5 text-xs font-medium text-slate-300 hover:border-cyan-500/60 hover:text-cyan-300 whitespace-nowrap"
            >
              <Monitor className="h-3.5 w-3.5 shrink-0" />
              <span className="hidden sm:inline">Desktop</span>
            </button>
          )}
        </div>
      </header>

      {/* Scrollable Main Content (extra bottom clearance for fixed bottom bar) */}
      <main
        className={`flex-1 overflow-y-auto overflow-x-hidden px-4 py-4 space-y-5 ${
          embeddedPreview ? 'pb-4' : 'pb-24'
        }`}
      >
        {/* Guided Install Banner (hidden in embedded preview or once installed) */}
        {!embeddedPreview && !pwaInstall.isInstalled && !installBannerDismissed && (
          <section className="rounded-2xl border border-cyan-500/40 bg-surface p-4 space-y-3">
            <div className="flex items-start justify-between gap-2">
              <div className="min-w-0">
                <h2 className="font-display text-sm font-semibold text-slate-50">
                  Install MIDI Director on This Device
                </h2>
                <p className="mt-0.5 text-xs text-slate-400">
                  {pwaInstall.isIOS
                    ? 'Add to your iPhone or iPad Home Screen for instant full-screen rtpMIDI access.'
                    : 'Install full-screen or download the native Android APK from your booth PC.'}
                </p>
              </div>
              <button
                type="button"
                onClick={() => setInstallBannerDismissed(true)}
                aria-label="Dismiss install banner"
                className="min-h-[40px] min-w-[40px] inline-flex items-center justify-center rounded-lg text-slate-400 hover:bg-slate-800 hover:text-slate-100 shrink-0"
              >
                <X className="h-4 w-4" />
              </button>
            </div>

            {pwaInstall.isInstallable ? (
              <button
                type="button"
                onClick={() => pwaInstall.install()}
                className="w-full min-h-[48px] inline-flex items-center justify-center gap-2 rounded-xl bg-emerald-500 px-4 text-sm font-bold text-slate-950 hover:bg-emerald-400 active:scale-[0.98] transition-transform"
              >
                <Download className="h-4 w-4" />
                <span>Install App (1-Tap)</span>
              </button>
            ) : pwaInstall.isIOS ? (
              <div className="grid grid-cols-2 gap-2.5 text-xs">
                <div className="rounded-xl bg-well px-3 py-2.5 space-y-0.5">
                  <p className="font-semibold text-slate-100 flex items-center gap-1.5">
                    <span className="font-mono text-cyan-400">1.</span>
                    <span>Tap Share</span>
                    <Share className="h-3.5 w-3.5 text-cyan-400 shrink-0" />
                  </p>
                  <p className="text-[11px] text-slate-400">In Safari toolbar</p>
                </div>
                <div className="rounded-xl bg-well px-3 py-2.5 space-y-0.5">
                  <p className="font-semibold text-slate-100">
                    <span className="font-mono text-emerald-400 mr-1">2.</span>
                    Add to Home Screen
                  </p>
                  <p className="text-[11px] text-slate-400">Then tap Add</p>
                </div>
              </div>
            ) : (
              <div className="flex flex-col sm:flex-row gap-2">
                <a
                  href="/downloads/MIDI-Director-Mobile.apk"
                  download="MIDI-Director-Mobile.apk"
                  className="flex-1 min-h-[48px] inline-flex items-center justify-center gap-2 rounded-xl bg-emerald-500 px-4 text-xs font-bold text-slate-950 hover:bg-emerald-400 transition-colors"
                >
                  <Download className="h-4 w-4" />
                  <span>Download Android APK</span>
                </a>
              </div>
            )}
          </section>
        )}

        {/* ================================================================= */}
        {/* TAB 1: RTP-MIDI SESSIONS & DIRECTORY PEERS (TOBIAS ERICHSEN FLOW) */}
        {/* ================================================================= */}
        {activeTab === 'sessions' && (
          <div className="space-y-5">
            {/* Live Session Telemetry Summary */}
            <section className="rounded-2xl border border-slate-800 bg-surface p-4 space-y-3">
              <div className="flex items-center justify-between gap-2">
                <div className="min-w-0">
                  <p className="text-xs text-slate-400">Active rtpMIDI Session</p>
                  <h1 className="font-display text-base font-bold text-slate-50 truncate">
                    {activeSession ? activeSession.name : 'No Active Session'}
                  </h1>
                </div>
                <span className="font-mono tabular-nums text-xs text-cyan-400 shrink-0">
                  {activeSession ? `UDP :${activeSession.port}` : 'Idle'}
                </span>
              </div>

              <div className="grid grid-cols-3 gap-2 border-t border-slate-800/80 pt-3 text-center">
                <div>
                  <p className="text-[11px] text-slate-400">Participants</p>
                  <p className="mt-0.5 font-mono tabular-nums text-lg font-bold text-slate-50">
                    {activeParticipantCount}
                  </p>
                </div>
                <div>
                  <p className="text-[11px] text-slate-400">Latency</p>
                  <p className="mt-0.5 font-mono tabular-nums text-lg font-bold text-emerald-400">
                    {rtpMidi.totals.measuredRtt !== null ? `${rtpMidi.totals.measuredRtt} ms` : '--'}
                  </p>
                </div>
                <div>
                  <p className="text-[11px] text-slate-400">Tx / Rx</p>
                  <p className="mt-0.5 font-mono tabular-nums text-lg font-bold text-cyan-400">
                    {rtpMidi.totals.txPackets}/{rtpMidi.totals.rxPackets}
                  </p>
                </div>
              </div>
            </section>

            {/* MY SESSIONS (Create, Rename, Enable/Disable, Select, Port 5004) */}
            <section className="rounded-2xl border border-slate-800 bg-surface p-4 space-y-3">
              <div className="flex items-center justify-between gap-2">
                <div>
                  <h2 className="font-display text-sm font-bold text-slate-100">My Sessions</h2>
                  <p className="text-xs text-slate-400">
                    AppleMIDI / RFC 6295 local endpoints (default port 5004)
                  </p>
                </div>
                <button
                  type="button"
                  onClick={() => setShowNewSessionForm((v) => !v)}
                  className="min-h-[44px] inline-flex items-center gap-1.5 rounded-xl bg-cyan-500 px-3.5 text-xs font-bold text-slate-950 hover:bg-cyan-400 whitespace-nowrap shrink-0"
                >
                  <Plus className="h-4 w-4" />
                  <span>New</span>
                </button>
              </div>

              {showNewSessionForm && (
                <form
                  onSubmit={handleCreateSessionSubmit}
                  className="rounded-xl border border-slate-700 bg-well p-3 space-y-2.5"
                >
                  <div className="grid grid-cols-1 sm:grid-cols-3 gap-2">
                    <input
                      type="text"
                      required
                      value={newSessionName}
                      onChange={(e) => setNewSessionName(e.target.value)}
                      placeholder="Session name (e.g. Stage iPad)"
                      aria-label="New session name"
                      className="sm:col-span-2 min-h-[48px] rounded-xl border border-slate-700 bg-canvas px-3 text-sm text-slate-100 placeholder:text-slate-500 focus:border-cyan-500 focus:outline-none"
                    />
                    <input
                      type="number"
                      min={1024}
                      max={65530}
                      value={newSessionPort}
                      onChange={(e) => setNewSessionPort(e.target.value)}
                      placeholder="5004"
                      aria-label="Session UDP port"
                      className="min-h-[48px] rounded-xl border border-slate-700 bg-canvas px-3 font-mono text-sm text-slate-100 focus:border-cyan-500 focus:outline-none"
                    />
                  </div>
                  <div className="flex gap-2">
                    <button
                      type="submit"
                      className="flex-1 min-h-[48px] rounded-xl bg-emerald-500 text-xs font-bold text-slate-950 hover:bg-emerald-400"
                    >
                      Create Session
                    </button>
                    <button
                      type="button"
                      onClick={() => setShowNewSessionForm(false)}
                      className="min-h-[48px] rounded-xl border border-slate-700 bg-canvas px-4 text-xs font-semibold text-slate-300"
                    >
                      Cancel
                    </button>
                  </div>
                </form>
              )}

              {rtpMidi.sessions.length === 0 ? (
                <div className="rounded-xl border border-dashed border-slate-700 bg-well p-5 text-center space-y-3">
                  <p className="text-sm font-semibold text-slate-100">
                    No active RTP-MIDI sessions
                  </p>
                  <p className="text-xs leading-relaxed text-slate-400">
                    Tap <strong className="text-slate-200">+ Add Session</strong> to create a local
                    AppleMIDI endpoint, or scan your booth PC QR code to pair.
                  </p>
                  <div className="flex flex-col sm:flex-row gap-2 pt-1">
                    <button
                      type="button"
                      onClick={() => setShowNewSessionForm(true)}
                      className="flex-1 min-h-[48px] inline-flex items-center justify-center gap-1.5 rounded-xl bg-cyan-500 px-4 text-xs font-bold text-slate-950 hover:bg-cyan-400"
                    >
                      <Plus className="h-4 w-4" />
                      <span>Add Session</span>
                    </button>
                    <button
                      type="button"
                      onClick={() => setShowRemoteBridgePanel(true)}
                      className="flex-1 min-h-[48px] inline-flex items-center justify-center gap-1.5 rounded-xl border border-slate-700 bg-canvas px-4 text-xs font-semibold text-slate-200 hover:border-cyan-500/60"
                    >
                      <KeyRound className="h-4 w-4 text-cyan-400" />
                      <span>Pair with Booth PC</span>
                    </button>
                  </div>
                </div>
              ) : (
              <div className="divide-y divide-slate-800/80">
                {rtpMidi.sessions.map((session) => {
                  const isSelected = session.id === activeSession?.id;
                  const isEditing = editingSessionId === session.id;
                  const connectedPeers = session.participants.filter(
                    (p) => p.status === 'connected'
                  ).length;

                  return (
                    <div key={session.id} className="py-3 first:pt-1 last:pb-0 space-y-2">
                      {isEditing ? (
                        <form
                          onSubmit={(e) => handleSaveSessionEdit(e, session.id)}
                          className="space-y-2"
                        >
                          <div className="grid grid-cols-3 gap-2">
                            <input
                              type="text"
                              required
                              value={editSessionName}
                              onChange={(e) => setEditSessionName(e.target.value)}
                              aria-label="Rename session"
                              className="col-span-2 min-h-[48px] rounded-xl border border-slate-700 bg-canvas px-3 text-sm text-slate-100 focus:border-cyan-500 focus:outline-none"
                            />
                            <input
                              type="number"
                              min={1024}
                              max={65530}
                              value={editSessionPort}
                              onChange={(e) => setEditSessionPort(e.target.value)}
                              aria-label="Edit session port"
                              className="min-h-[48px] rounded-xl border border-slate-700 bg-canvas px-3 font-mono text-sm text-slate-100 focus:border-cyan-500 focus:outline-none"
                            />
                          </div>
                          <div className="flex gap-2">
                            <button
                              type="submit"
                              className="flex-1 min-h-[44px] rounded-xl bg-cyan-500 text-xs font-bold text-slate-950"
                            >
                              Save Changes
                            </button>
                            <button
                              type="button"
                              onClick={() => setEditingSessionId(null)}
                              className="min-h-[44px] rounded-xl border border-slate-700 bg-canvas px-4 text-xs font-semibold text-slate-300"
                            >
                              Cancel
                            </button>
                          </div>
                        </form>
                      ) : (
                        <div className="flex items-center justify-between gap-2">
                          <button
                            type="button"
                            onClick={() => rtpMidi.setSelectedSessionId(session.id)}
                            className="flex-1 min-w-0 min-h-[48px] text-left flex flex-col justify-center"
                          >
                            <span
                              className={`text-sm font-semibold truncate ${
                                isSelected ? 'text-cyan-300' : 'text-slate-100'
                              }`}
                            >
                              {session.name}
                            </span>
                            <span className="text-xs text-slate-400 font-mono tabular-nums truncate">
                              Port {session.port} · {connectedPeers} peer(s) ·{' '}
                              {session.enabled ? 'Enabled' : 'Disabled'}
                            </span>
                          </button>

                          <div className="flex items-center gap-1.5 shrink-0">
                            <button
                              type="button"
                              onClick={() =>
                                rtpMidi.updateSession(session.id, { enabled: !session.enabled })
                              }
                              className={`min-h-[44px] rounded-xl border px-3 text-xs font-bold transition-colors whitespace-nowrap ${
                                session.enabled
                                  ? 'border-emerald-500/50 bg-emerald-500/15 text-emerald-300'
                                  : 'border-slate-700 bg-well text-slate-400'
                              }`}
                            >
                              {session.enabled ? 'On' : 'Off'}
                            </button>
                            <button
                              type="button"
                              onClick={() => {
                                setEditingSessionId(session.id);
                                setEditSessionName(session.name);
                                setEditSessionPort(String(session.port));
                              }}
                              aria-label={`Rename ${session.name}`}
                              className="min-h-[44px] min-w-[44px] inline-flex items-center justify-center rounded-xl border border-slate-700 bg-well text-slate-300 hover:text-cyan-300"
                            >
                              <Edit3 className="h-4 w-4" />
                            </button>
                            <button
                              type="button"
                              onClick={() => rtpMidi.deleteSession(session.id)}
                              aria-label={`Delete ${session.name}`}
                              className="min-h-[44px] min-w-[44px] inline-flex items-center justify-center rounded-xl border border-slate-700 bg-well text-slate-400 hover:border-rose-500/50 hover:text-rose-300"
                            >
                              <Trash2 className="h-4 w-4" />
                            </button>
                          </div>
                        </div>
                      )}
                    </div>
                  );
                })}
              </div>
              )}
            </section>

            {/* DIRECTORY / NETWORK PEERS (Auto-Discovered + Manual IP:Port) */}
            <section className="rounded-2xl border border-slate-800 bg-surface p-4 space-y-3">
              <div className="flex items-center justify-between gap-2">
                <div>
                  <h2 className="font-display text-sm font-bold text-slate-100">
                    Directory &amp; Network Peers
                  </h2>
                  <p className="text-xs text-slate-400">
                    LAN rtpMIDI hosts &amp; manual IP endpoints
                  </p>
                </div>
                <button
                  type="button"
                  onClick={() => setShowAddPeerForm((v) => !v)}
                  className="min-h-[44px] inline-flex items-center gap-1.5 rounded-xl border border-cyan-500/50 bg-cyan-500/15 px-3 text-xs font-bold text-cyan-300 hover:bg-cyan-500/25 whitespace-nowrap shrink-0"
                >
                  <Plus className="h-4 w-4" />
                  <span>Add IP</span>
                </button>
              </div>

              {showAddPeerForm && (
                <form
                  onSubmit={handleAddPeerSubmit}
                  className="rounded-xl border border-slate-700 bg-well p-3 space-y-2.5"
                >
                  <input
                    type="text"
                    value={newPeerName}
                    onChange={(e) => setNewPeerName(e.target.value)}
                    placeholder="Peer name (e.g. Church FOH PC or Mac Playback)"
                    aria-label="Peer display name"
                    className="w-full min-h-[48px] rounded-xl border border-slate-700 bg-canvas px-3 text-sm text-slate-100 placeholder:text-slate-500 focus:border-cyan-500 focus:outline-none"
                  />
                  <div className="grid grid-cols-3 gap-2">
                    <input
                      type="text"
                      required
                      value={newPeerHost}
                      onChange={(e) => setNewPeerHost(e.target.value)}
                      placeholder="192.168.1.50"
                      aria-label="Peer IP address"
                      className="col-span-2 min-h-[48px] rounded-xl border border-slate-700 bg-canvas px-3 font-mono text-sm text-slate-100 placeholder:text-slate-500 focus:border-cyan-500 focus:outline-none"
                    />
                    <input
                      type="number"
                      min={1024}
                      max={65534}
                      value={newPeerPort}
                      onChange={(e) => setNewPeerPort(e.target.value)}
                      placeholder="5004"
                      aria-label="Peer UDP port"
                      className="min-h-[48px] rounded-xl border border-slate-700 bg-canvas px-3 font-mono text-sm text-slate-100 focus:border-cyan-500 focus:outline-none"
                    />
                  </div>
                  <div className="flex gap-2">
                    <button
                      type="submit"
                      className="flex-1 min-h-[48px] rounded-xl bg-emerald-500 text-xs font-bold text-slate-950 hover:bg-emerald-400"
                    >
                      Save Peer to Directory
                    </button>
                    <button
                      type="button"
                      onClick={() => setShowAddPeerForm(false)}
                      className="min-h-[48px] rounded-xl border border-slate-700 bg-canvas px-4 text-xs font-semibold text-slate-300"
                    >
                      Cancel
                    </button>
                  </div>
                </form>
              )}

              <div className="divide-y divide-slate-800/80">
                {rtpMidi.directoryPeers.length === 0 ? (
                  <div className="py-3 space-y-2.5 text-xs text-slate-400">
                    <p>
                      No network peers added yet. Tap <strong className="text-slate-200">+ Add IP</strong>{' '}
                      to enter your Windows booth PC or macOS rtpMIDI address.
                    </p>
                    {rtpMidi.boothLanHost && (
                      <button
                        type="button"
                        onClick={() =>
                          rtpMidi.addPeer(
                            rtpMidi.boothLanHost!.name,
                            rtpMidi.boothLanHost!.host,
                            rtpMidi.boothLanHost!.port
                          )
                        }
                        className="w-full min-h-[48px] inline-flex items-center justify-center gap-2 rounded-xl border border-cyan-500/40 bg-cyan-500/10 px-3 text-xs font-semibold text-cyan-300 hover:bg-cyan-500/20"
                      >
                        <Plus className="h-4 w-4 shrink-0" />
                        <span className="truncate">
                          Add Detected Booth PC ({rtpMidi.boothLanHost.host}:
                          {rtpMidi.boothLanHost.port})
                        </span>
                      </button>
                    )}
                  </div>
                ) : (
                  rtpMidi.directoryPeers.map((peer) => {
                    const participant = activeSession?.participants.find(
                      (p) => p.peerId === peer.id
                    );
                    const isConnected = participant?.status === 'connected';
                    const isInviting = participant?.status === 'inviting';

                    return (
                      <div
                        key={peer.id}
                        className="py-3 first:pt-1 last:pb-0 flex items-center justify-between gap-2.5"
                      >
                        <div className="min-w-0 flex-1">
                          <p className="text-sm font-semibold text-slate-100 truncate">
                            {peer.name}
                          </p>
                          <p className="mt-0.5 text-xs text-slate-400 font-mono tabular-nums truncate">
                            {peer.host}:{peer.port}
                            {isConnected
                              ? ` · Connected${
                                  participant?.rttMs !== null ? ` · ${participant.rttMs} ms` : ''
                                }`
                              : isInviting
                              ? ' · Inviting...'
                              : peer.discovered
                              ? ' · Discovered'
                              : ' · Saved'}
                          </p>
                        </div>

                        <div className="flex items-center gap-1.5 shrink-0">
                          <button
                            type="button"
                            disabled={!activeSession}
                            onClick={() =>
                              isConnected || isInviting
                                ? rtpMidi.disconnectPeer(peer.id)
                                : rtpMidi.connectPeer(peer.id)
                            }
                            className={`min-h-[48px] rounded-xl px-4 text-xs font-bold transition-colors whitespace-nowrap disabled:opacity-40 ${
                              isConnected
                                ? 'border border-rose-500/50 bg-rose-500/15 text-rose-200 hover:bg-rose-500/25'
                                : isInviting
                                ? 'border border-amber-500/50 bg-amber-500/15 text-amber-200'
                                : 'bg-emerald-500 text-slate-950 hover:bg-emerald-400'
                            }`}
                          >
                            {isConnected
                              ? 'Disconnect'
                              : isInviting
                              ? 'Cancel'
                              : 'Connect'}
                          </button>
                          <button
                            type="button"
                            onClick={() => rtpMidi.removePeer(peer)}
                            aria-label={`Remove peer ${peer.name}`}
                            className="min-h-[48px] min-w-[44px] inline-flex items-center justify-center rounded-xl border border-slate-700 bg-well text-slate-400 hover:border-rose-500/50 hover:text-rose-300"
                          >
                            <Trash2 className="h-4 w-4" />
                          </button>
                        </div>
                      </div>
                    );
                  })
                )}
              </div>
            </section>

            {/* ACTIVE PARTICIPANTS FOR SELECTED SESSION */}
            {activeSession && activeSession.participants.length > 0 && (
              <section className="rounded-2xl border border-slate-800 bg-surface p-4 space-y-2.5">
                <h2 className="font-display text-sm font-bold text-slate-100">
                  Live Session Participants ({activeSession.participants.length})
                </h2>
                <div className="divide-y divide-slate-800/80">
                  {activeSession.participants.map((part) => (
                    <div
                      key={part.peerId}
                      className="py-2.5 first:pt-0 last:pb-0 flex items-center justify-between gap-2 text-xs"
                    >
                      <div className="min-w-0">
                        <p className="font-semibold text-slate-100 truncate">{part.name}</p>
                        <p className="font-mono tabular-nums text-[11px] text-slate-400">
                          {part.host}:{part.port} · Tx {part.txPackets} / Rx {part.rxPackets}
                        </p>
                      </div>
                      <span
                        className={`font-mono tabular-nums font-bold shrink-0 ${
                          part.status === 'connected' ? 'text-emerald-400' : 'text-amber-400'
                        }`}
                      >
                        {part.status === 'connected'
                          ? part.rttMs !== null
                            ? `${part.rttMs} ms`
                            : 'Live'
                          : 'Inviting'}
                      </span>
                    </div>
                  ))}
                </div>
              </section>
            )}

            {/* OPTIONAL DESKTOP BOOTH REMOTE PAIRING (for Desktop Macro & Mute Control) */}
            <section className="rounded-2xl border border-slate-800 bg-surface overflow-hidden">
              <button
                type="button"
                onClick={() => setShowRemoteBridgePanel((v) => !v)}
                className="w-full min-h-[52px] px-4 py-3 flex items-center justify-between gap-2 text-left"
              >
                <div className="min-w-0">
                  <p className="text-sm font-semibold text-slate-100 flex items-center gap-2">
                    <KeyRound className="h-4 w-4 text-cyan-400 shrink-0" />
                    <span>Booth PC Remote Macros</span>
                  </p>
                  <p className="text-xs text-slate-400 truncate">
                    {remote.status === 'approved'
                      ? `Approved on ${remote.hostName}`
                      : 'Optional 6-character code for desktop show lock & macros'}
                  </p>
                </div>
                {showRemoteBridgePanel ? (
                  <ChevronUp className="h-4 w-4 text-slate-400 shrink-0" />
                ) : (
                  <ChevronDown className="h-4 w-4 text-slate-400 shrink-0" />
                )}
              </button>

              {showRemoteBridgePanel && (
                <div className="border-t border-slate-800 p-4 space-y-3">
                  {remote.status === 'approved' && remote.remoteSnapshot ? (
                    <div className="space-y-3">
                      <div className="flex items-center justify-between gap-2">
                        <p className="text-xs font-semibold text-emerald-300 flex items-center gap-1.5">
                          <CheckCircle2 className="h-4 w-4 shrink-0" />
                          <span>{remote.hostName}</span>
                        </p>
                        <button
                          type="button"
                          onClick={remote.disconnect}
                          className="min-h-[40px] rounded-lg border border-slate-700 bg-canvas px-3 text-xs font-semibold text-slate-300"
                        >
                          Disconnect
                        </button>
                      </div>
                      <div className="grid grid-cols-2 gap-2">
                        {remote.remoteSnapshot.macros.slice(0, 6).map((macro) => (
                          <button
                            key={macro.id}
                            type="button"
                            onClick={() =>
                              remote.sendCommand({ action: 'fire_macro', macroId: macro.id })
                            }
                            className="min-h-[56px] rounded-xl border border-slate-700 bg-well p-3 text-left active:scale-[0.98]"
                          >
                            <p className="font-mono text-[10px] text-cyan-400">{macro.hotkey}</p>
                            <p className="mt-0.5 text-xs font-semibold text-slate-100 truncate">
                              {macro.name}
                            </p>
                          </button>
                        ))}
                      </div>
                    </div>
                  ) : remote.status === 'awaiting_approval' ? (
                    <div className="rounded-xl bg-well p-4 text-center space-y-2.5">
                      <Clock className="h-6 w-6 text-cyan-400 mx-auto" />
                      <p className="text-xs font-semibold text-slate-100">
                        Waiting for Approval on Booth PC
                      </p>
                      <button
                        type="button"
                        onClick={remote.disconnect}
                        className="min-h-[44px] rounded-xl border border-slate-700 bg-canvas px-4 text-xs font-semibold text-slate-300"
                      >
                        Cancel Request
                      </button>
                    </div>
                  ) : (
                    <form onSubmit={handleRequestRemoteAccess} className="space-y-2.5">
                      {remote.statusMessage && (
                        <p className="rounded-xl border border-amber-500/40 bg-well px-3 py-2 text-xs text-amber-300 flex items-center gap-2">
                          <ShieldAlert className="h-4 w-4 shrink-0" />
                          <span>{remote.statusMessage}</span>
                        </p>
                      )}
                      <input
                        type="text"
                        required
                        value={pairingCode}
                        onChange={(e) => setPairingCode(e.target.value.toUpperCase())}
                        placeholder="Booth Code (e.g. K7M-4P9)"
                        aria-label="Booth pairing code"
                        className="w-full min-h-[48px] rounded-xl border border-slate-700 bg-canvas px-3 text-center font-mono text-base font-bold tracking-widest text-slate-100 placeholder:text-slate-600 focus:border-cyan-500 focus:outline-none"
                      />
                      <button
                        type="submit"
                        className="w-full min-h-[48px] rounded-xl bg-cyan-500 text-xs font-bold text-slate-950 hover:bg-cyan-400"
                      >
                        Pair with Booth PC
                      </button>
                    </form>
                  )}
                </div>
              )}
            </section>
          </div>
        )}

        {/* ================================================================= */}
        {/* TAB 2: SIMPLE VOLUNTEER PAD (TRANSMITS OVER ACTIVE RTP-MIDI)      */}
        {/* ================================================================= */}
        {activeTab === 'pad' && (
          <div className="space-y-4">
            {/* Active rtpMIDI Transmission Target Strip */}
            <div className="flex items-center justify-between gap-2 rounded-2xl border border-slate-800 bg-surface px-4 py-3 text-xs">
              <div className="min-w-0">
                <p className="text-slate-400">Transmitting via rtpMIDI</p>
                <p className="font-semibold text-slate-100 truncate">
                  {activeSession
                    ? `${activeSession.name} · Port ${activeSession.port}`
                    : 'No active RTP-MIDI session (Local MIDI only)'}
                </p>
              </div>
              {activeSession ? (
                <span className="font-mono tabular-nums font-bold text-emerald-400 shrink-0">
                  {activeParticipantCount} peer(s)
                </span>
              ) : (
                <button
                  type="button"
                  onClick={() => {
                    setActiveTab('sessions');
                    setShowNewSessionForm(true);
                  }}
                  className="min-h-[40px] rounded-xl border border-cyan-500/50 bg-cyan-500/15 px-3 text-xs font-bold text-cyan-300 whitespace-nowrap shrink-0"
                >
                  + Add Session
                </button>
              )}
            </div>

            {padFeedback && (
              <div className="rounded-xl border border-emerald-500/40 bg-emerald-500/15 px-3.5 py-2.5 text-center text-xs font-semibold text-emerald-200">
                {padFeedback}
              </div>
            )}

            {/* Giant 10-Year-Old-Friendly High-Contrast Buttons */}
            <div className="grid grid-cols-2 gap-3.5">
              {pads.map((pad) => {
                const styles = PAD_STYLES[pad.color];
                const isFlashing = activePadId === pad.id;
                return (
                  <button
                    key={pad.id}
                    type="button"
                    onClick={() => handleTriggerVolunteerPad(pad)}
                    className={`min-h-[124px] flex flex-col items-center justify-center gap-2 rounded-2xl border-2 px-3 py-5 text-center transition-transform select-none touch-manipulation shadow-lg ${
                      isFlashing ? styles.active : styles.base
                    }`}
                  >
                    {renderVolunteerPadIcon(pad.id)}
                    <span className="font-display text-base font-extrabold tracking-wide leading-tight">
                      {pad.label}
                    </span>
                    <span
                      className={`text-[11px] font-medium ${
                        isFlashing ? 'text-slate-900' : 'text-slate-300'
                      }`}
                    >
                      {pad.subtitle}
                    </span>
                    <span
                      className={`font-mono tabular-nums text-[10px] ${
                        isFlashing ? 'text-slate-900 font-bold' : styles.meta
                      }`}
                    >
                      Ch {pad.channel} · #{pad.data1}
                    </span>
                  </button>
                );
              })}
            </div>

            {/* Guarded MIDI PANIC Button */}
            <button
              type="button"
              onClick={handleGuardedPanic}
              className={`w-full min-h-[72px] flex flex-col items-center justify-center gap-1 rounded-2xl border-2 px-4 py-4 transition-transform select-none touch-manipulation ${
                panicArmed
                  ? 'border-rose-200 bg-rose-600 text-white animate-pulse shadow-xl'
                  : 'border-rose-500/80 bg-rose-950/75 text-rose-100 hover:bg-rose-900/80'
              }`}
            >
              <span className="flex items-center gap-2 font-display text-base font-extrabold tracking-wide">
                <AlertOctagon className="h-5 w-5 shrink-0" />
                <span>{panicArmed ? 'TAP AGAIN TO SEND MIDI PANIC' : 'MIDI PANIC'}</span>
              </span>
              <span className="text-[11px] opacity-85">
                {panicArmed
                  ? 'Broadcasts All Notes Off across active rtpMIDI session'
                  : 'Tap once to arm · Tap again to silence all channels'}
              </span>
            </button>

            {/* 3-Second Hold Settings Lock (Volunteer-Proof) */}
            {!padSettingsUnlocked ? (
              <button
                type="button"
                onPointerDown={startHoldUnlock}
                onPointerUp={cancelHoldUnlock}
                onPointerLeave={cancelHoldUnlock}
                onPointerCancel={cancelHoldUnlock}
                onContextMenu={(e) => e.preventDefault()}
                className="relative w-full min-h-[52px] overflow-hidden rounded-2xl border border-slate-700 bg-surface px-4 text-center select-none touch-none"
              >
                <div
                  className="absolute inset-y-0 left-0 bg-cyan-500/25 transition-none"
                  style={{ width: `${holdProgressPct}%` }}
                />
                <span className="relative z-10 flex items-center justify-center gap-2 text-xs font-semibold text-slate-300">
                  <Lock className="h-4 w-4 text-cyan-400 shrink-0" />
                  <span>
                    {holdProgressPct > 0
                      ? `Holding... ${Math.max(
                          0.1,
                          ((100 - holdProgressPct) / 100) * (HOLD_UNLOCK_MS / 1000)
                        ).toFixed(1)}s`
                      : 'Hold 3 Seconds to Edit Pad Notes & USB/BLE MIDI'}
                  </span>
                </span>
              </button>
            ) : (
              <section className="rounded-2xl border border-amber-500/50 bg-surface p-4 space-y-3.5">
                <div className="flex items-center justify-between gap-2">
                  <p className="text-xs font-bold text-amber-200 flex items-center gap-1.5">
                    <Unlock className="h-4 w-4 shrink-0" />
                    <span>Pad Settings Unlocked</span>
                  </p>
                  <div className="flex items-center gap-2">
                    <button
                      type="button"
                      onClick={() => setPads(DEFAULT_VOLUNTEER_PADS)}
                      className="min-h-[40px] inline-flex items-center gap-1 rounded-xl border border-slate-700 bg-well px-2.5 text-xs font-semibold text-slate-300"
                    >
                      <RotateCcw className="h-3.5 w-3.5" />
                      <span>Reset</span>
                    </button>
                    <button
                      type="button"
                      onClick={() => setPadSettingsUnlocked(false)}
                      className="min-h-[40px] inline-flex items-center gap-1 rounded-xl bg-amber-400 px-3 text-xs font-bold text-slate-950"
                    >
                      <Lock className="h-3.5 w-3.5" />
                      <span>Lock</span>
                    </button>
                  </div>
                </div>

                {/* Direct USB / Bluetooth MIDI fallback connectors */}
                <div className="grid grid-cols-2 gap-2">
                  <button
                    type="button"
                    onClick={onConnectBluetooth}
                    className="min-h-[48px] inline-flex items-center justify-center gap-2 rounded-xl border border-slate-700 bg-well px-3 text-xs font-semibold text-slate-100"
                  >
                    <Bluetooth className="h-4 w-4 text-cyan-400" />
                    <span>Pair BLE MIDI</span>
                  </button>
                  <button
                    type="button"
                    onClick={onConnectWebMidi}
                    className="min-h-[48px] inline-flex items-center justify-center gap-2 rounded-xl border border-slate-700 bg-well px-3 text-xs font-semibold text-slate-100"
                  >
                    <Cable className="h-4 w-4 text-emerald-400" />
                    <span>Scan USB MIDI</span>
                  </button>
                </div>

                <div className="space-y-2.5">
                  {pads.map((pad) => (
                    <div
                      key={pad.id}
                      className="rounded-xl border border-slate-800 bg-well p-3 space-y-2"
                    >
                      <input
                        type="text"
                        value={pad.label}
                        maxLength={20}
                        onChange={(e) =>
                          setPads((prev) =>
                            prev.map((p) =>
                              p.id === pad.id ? { ...p, label: e.target.value.toUpperCase() } : p
                            )
                          )
                        }
                        aria-label={`Button label for ${pad.id}`}
                        className="w-full min-h-[44px] rounded-lg border border-slate-700 bg-canvas px-3 text-xs font-bold text-slate-100 focus:border-cyan-500 focus:outline-none"
                      />
                      <div className="grid grid-cols-3 gap-2">
                        <select
                          aria-label={`Message type for ${pad.label}`}
                          value={pad.messageType}
                          onChange={(e) =>
                            setPads((prev) =>
                              prev.map((p) =>
                                p.id === pad.id
                                  ? {
                                      ...p,
                                      messageType: e.target.value as VolunteerPadButton['messageType'],
                                    }
                                  : p
                              )
                            )
                          }
                          className="min-h-[44px] rounded-lg border border-slate-700 bg-canvas px-2 text-xs text-slate-100"
                        >
                          <option value="Note On">Note On</option>
                          <option value="Control Change">CC</option>
                          <option value="Program Change">Program</option>
                        </select>
                        <input
                          type="number"
                          min={1}
                          max={16}
                          value={pad.channel}
                          onChange={(e) =>
                            setPads((prev) =>
                              prev.map((p) =>
                                p.id === pad.id
                                  ? {
                                      ...p,
                                      channel: Math.max(1, Math.min(16, Number(e.target.value) || 1)),
                                    }
                                  : p
                              )
                            )
                          }
                          aria-label={`MIDI channel for ${pad.label}`}
                          className="min-h-[44px] rounded-lg border border-slate-700 bg-canvas px-2.5 font-mono text-xs text-slate-100"
                        />
                        <input
                          type="number"
                          min={0}
                          max={127}
                          value={pad.data1}
                          onChange={(e) =>
                            setPads((prev) =>
                              prev.map((p) =>
                                p.id === pad.id
                                  ? {
                                      ...p,
                                      data1: Math.max(0, Math.min(127, Number(e.target.value) || 0)),
                                    }
                                  : p
                              )
                            )
                          }
                          aria-label={`Note or CC number for ${pad.label}`}
                          className="min-h-[44px] rounded-lg border border-slate-700 bg-canvas px-2.5 font-mono text-xs text-slate-100"
                        />
                      </div>
                    </div>
                  ))}
                </div>
              </section>
            )}
          </div>
        )}

        {/* ================================================================= */}
        {/* TAB 3: LIVE RTP-MIDI MONITOR & NETWORK TELEMETRY                  */}
        {/* ================================================================= */}
        {activeTab === 'monitor' && (
          <div className="space-y-4">
            <section className="grid grid-cols-2 sm:grid-cols-4 gap-2.5">
              <div className="rounded-2xl border border-slate-800 bg-surface p-3.5">
                <p className="text-[11px] text-slate-400">RTT Latency</p>
                <p className="mt-1 font-mono tabular-nums text-lg font-bold text-emerald-400">
                  {rtpMidi.totals.measuredRtt !== null ? `${rtpMidi.totals.measuredRtt} ms` : '--'}
                </p>
              </div>
              <div className="rounded-2xl border border-slate-800 bg-surface p-3.5">
                <p className="text-[11px] text-slate-400">Active Peers</p>
                <p className="mt-1 font-mono tabular-nums text-lg font-bold text-slate-50">
                  {rtpMidi.totals.activeParticipants}
                </p>
              </div>
              <div className="rounded-2xl border border-slate-800 bg-surface p-3.5">
                <p className="text-[11px] text-slate-400">Packets Tx</p>
                <p className="mt-1 font-mono tabular-nums text-lg font-bold text-cyan-400">
                  {rtpMidi.totals.txPackets}
                </p>
              </div>
              <div className="rounded-2xl border border-slate-800 bg-surface p-3.5">
                <p className="text-[11px] text-slate-400">Packets Rx</p>
                <p className="mt-1 font-mono tabular-nums text-lg font-bold text-slate-100">
                  {rtpMidi.totals.rxPackets}
                </p>
              </div>
            </section>

            {/* Quick Diagnostic Controls */}
            <div className="grid grid-cols-2 gap-2.5">
              <button
                type="button"
                onClick={handleSendTestPing}
                className="min-h-[48px] inline-flex items-center justify-center gap-2 rounded-xl bg-cyan-500 px-3 text-xs font-bold text-slate-950 hover:bg-cyan-400 active:scale-[0.98]"
              >
                <Zap className="h-4 w-4" />
                <span>Send Test Ping</span>
              </button>
              <button
                type="button"
                onClick={() => {
                  rtpMidi.clearPacketLogs();
                  onClearLogs();
                }}
                className="min-h-[48px] inline-flex items-center justify-center gap-2 rounded-xl border border-slate-700 bg-surface px-3 text-xs font-semibold text-slate-200 hover:border-rose-500/50 hover:text-rose-300"
              >
                <Trash2 className="h-4 w-4" />
                <span>Clear Stream</span>
              </button>
            </div>

            {/* Real-Time Packet Feed */}
            <section className="rounded-2xl border border-slate-800 bg-surface p-4 space-y-2.5">
              <div className="flex items-center justify-between">
                <h2 className="font-display text-sm font-bold text-slate-100">
                  Live rtpMIDI Stream
                </h2>
                <span className="font-mono tabular-nums text-xs text-slate-400">
                  {combinedMonitorRows.length} events
                </span>
              </div>

              {combinedMonitorRows.length === 0 ? (
                <div className="py-8 text-center text-xs text-slate-400">
                  No packets recorded yet. Tap <strong className="text-slate-200">Send Test Ping</strong>{' '}
                  above or press a button in <strong className="text-slate-200">Simple Pad</strong>.
                </div>
              ) : (
                <div className="divide-y divide-slate-800/80">
                  {combinedMonitorRows.map((row) => (
                    <div key={row.id} className="py-2.5 first:pt-0 last:pb-0 space-y-1">
                      <div className="flex items-center justify-between gap-2 text-xs">
                        <span className="font-semibold text-slate-100 truncate">
                          <span
                            className={`font-mono mr-1.5 ${
                              row.direction === 'TX' ? 'text-cyan-400' : 'text-emerald-400'
                            }`}
                          >
                            {row.direction}
                          </span>
                          {row.source} → {row.target}
                        </span>
                        <span className="font-mono tabular-nums text-[11px] text-emerald-400 shrink-0">
                          {row.latencyMs} ms
                        </span>
                      </div>
                      <div className="flex items-center justify-between gap-2 text-[11px] text-slate-400">
                        <span className="truncate">{row.summary}</span>
                        <span className="font-mono tabular-nums text-slate-500 shrink-0">
                          {row.hex} · {row.time}
                        </span>
                      </div>
                    </div>
                  ))}
                </div>
              )}
            </section>
          </div>
        )}
      </main>

      {/* Fixed Thumb-Friendly Bottom Navigation Bar (min 48px tap targets + safe-area inset) */}
      <nav
        aria-label="Mobile Navigation"
        className={`${
          embeddedPreview ? 'shrink-0' : 'fixed bottom-0 left-1/2 -translate-x-1/2 w-full max-w-[834px] z-40'
        } border-t border-slate-800/90 bg-sidebar/95 backdrop-blur-md px-3 pt-1.5 pb-[max(0.5rem,env(safe-area-inset-bottom))]`}
      >
        <div className="grid grid-cols-3 gap-1.5">
          {(
            [
              { id: 'sessions', label: 'Sessions', icon: Network },
              { id: 'pad', label: 'Simple Pad', icon: Play },
              { id: 'monitor', label: 'Monitor', icon: Activity },
            ] as const
          ).map((tab) => {
            const Icon = tab.icon;
            const active = activeTab === tab.id;
            return (
              <button
                key={tab.id}
                type="button"
                onClick={() => setActiveTab(tab.id)}
                className={`min-h-[52px] flex flex-col items-center justify-center gap-1 rounded-xl text-xs font-semibold transition-colors whitespace-nowrap ${
                  active
                    ? 'bg-cyan-500/15 text-cyan-300'
                    : 'text-slate-400 hover:text-slate-200'
                }`}
              >
                <Icon className="h-5 w-5 shrink-0" />
                <span>{tab.label}</span>
              </button>
            );
          })}
        </div>
      </nav>
    </div>
  );
};
