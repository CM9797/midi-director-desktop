import React, { useEffect, useState } from 'react';
import QRCode from 'qrcode';
import {
  Check,
  CheckCircle2,
  Copy,
  Download,
  ExternalLink,
  KeyRound,
  Network,
  Radio,
  RefreshCw,
  Share,
  ShieldAlert,
  ShieldCheck,
  ShieldOff,
  SlidersHorizontal,
  Smartphone,
  Wifi,
  X,
  XCircle,
} from 'lucide-react';
import {
  ApprovedRemoteDevice,
  ClientPresetPackage,
  LanHostInfo,
  LiveTelemetryMetrics,
  MidiPacketLog,
  MidiPort,
  PendingPermissionRequest,
  RemoteAccessScope,
  RemoteUiRole,
  RtpMidiBridgeStateSnapshot,
  ShowMacroCue,
  ShowProfile,
} from '../types/midi';
import { AppThemeId } from '../data/themes';
import { usePWAInstall } from '../hooks/usePWAInstall';
import { MobileCompanionApp } from './MobileCompanionApp';

interface MobileHubViewProps {
  hostName: string;
  hostConnected: boolean;
  pairingCode: string;
  pendingRequests: PendingPermissionRequest[];
  approvedDevices: ApprovedRemoteDevice[];
  verificationError: string;
  onClearVerificationError: () => void;
  onApproveRequest: (
    requestId: string,
    scope: RemoteAccessScope,
    verificationCode: string
  ) => void;
  onResendVerificationCode: (requestId: string) => void;
  onDenyRequest: (requestId: string) => void;
  onRevokeDevice: (sessionId: string) => void;
  onRotatePairingCode: () => void;
  onLaunchFullMobileView: () => void;
  // Props forwarded into the live interactive phone preview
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
  cloudSecurityNode?: React.ReactNode;
  rtpState?: RtpMidiBridgeStateSnapshot | null;
  onScanWifi?: () => void;
  onSetAutoAccept?: (enabled: boolean) => void;
}

export const MobileHubView: React.FC<MobileHubViewProps> = ({
  hostName,
  hostConnected,
  pairingCode,
  pendingRequests,
  approvedDevices,
  verificationError,
  onClearVerificationError,
  onApproveRequest,
  onResendVerificationCode,
  onDenyRequest,
  onRevokeDevice,
  onRotatePairingCode,
  onLaunchFullMobileView,
  profiles,
  activeProfile,
  activeProfileId,
  onSelectProfile,
  showLocked,
  onToggleShowLock,
  logs,
  onClearLogs,
  activeThemeId,
  onSelectTheme,
  clientPackages,
  onLoadClientPackage,
  onFireMacro,
  onFireSourceTest,
  onFireSimultaneousMultiSource,
  onRunPreFlightDiagnostic,
  onTriggerPanic,
  onToggleRoute,
  onTogglePortMute,
  onTogglePortConnected,
  onAddPort,
  onConnectWebMidi,
  onConnectBluetooth,
  liveTelemetry,
  cloudSecurityNode,
  rtpState,
  onScanWifi,
  onSetAutoAccept,
}) => {
  const [qrDataUrl, setQrDataUrl] = useState<string>('');
  const [androidApkQrDataUrl, setAndroidApkQrDataUrl] = useState<string>('');
  const [qrTargetMode, setQrTargetMode] = useState<'web-ios' | 'android-apk'>('web-ios');
  const [apkStatus, setApkStatus] = useState<{
    available: boolean;
    sizeBytes: number;
    fileName: string;
    downloadPath: string;
  } | null>(null);
  const [copiedCode, setCopiedCode] = useState(false);
  const [copiedLink, setCopiedLink] = useState(false);
  const [requestCodes, setRequestCodes] = useState<Record<string, string>>({});
  const [qrRole, setQrRole] = useState<RemoteUiRole>('stage');
  const [lanInfo, setLanInfo] = useState<LanHostInfo | null>(null);
  const [selectedAdapterIp, setSelectedAdapterIp] = useState<string>('');
  const [useLanIpForQr, setUseLanIpForQr] = useState(true);
  const [refreshingAdapters, setRefreshingAdapters] = useState(false);
  const [installModalPlatform, setInstallModalPlatform] = useState<'apple' | 'android' | null>(
    null
  );
  const pwaInstall = usePWAInstall();

  const fetchApkStatus = async () => {
    try {
      const res = await fetch('/api/apk-status');
      if (res.ok) {
        const data = await res.json();
        setApkStatus(data);
      }
    } catch {
      // ignore offline probe errors
    }
  };

  const applyLanInfo = (info: LanHostInfo | null) => {
    if (!info) return;
    setLanInfo(info);
    setSelectedAdapterIp((prev) => {
      if (prev && info.interfaces.some((iface) => iface.address === prev)) {
        return prev;
      }
      return info.interfaces[0]?.address || info.primaryLanIp || '';
    });
  };

  const fetchLanInfo = async () => {
    setRefreshingAdapters(true);
    try {
      const desktopBridge = window.midiDirectorAPI || window.midiDirectorDesktop;

      if (desktopBridge?.getLanInfo) {
        const ipcInfo = await desktopBridge.getLanInfo();
        if (ipcInfo && ipcInfo.port) {
          applyLanInfo(ipcInfo);
          return;
        }
      }

      const res = await fetch('/api/lan-info');
      if (res.ok) {
        const apiInfo = (await res.json()) as LanHostInfo;
        applyLanInfo(apiInfo);
      }
    } catch {
      // fallback to current browser origin
    } finally {
      setRefreshingAdapters(false);
    }
  };

  useEffect(() => {
    let active = true;
    const desktopBridge = window.midiDirectorAPI || window.midiDirectorDesktop;

    const unsubscribe = desktopBridge?.onLanInfo?.((info) => {
      if (active) applyLanInfo(info);
    });

    fetchLanInfo();
    fetchApkStatus();

    return () => {
      active = false;
      unsubscribe?.();
    };
  }, []);

  const activeAdapter =
    lanInfo?.interfaces.find((iface) => iface.address === selectedAdapterIp) ||
    lanInfo?.interfaces[0] ||
    null;

  const activeLanIp = activeAdapter?.address || lanInfo?.primaryLanIp || '';
  const hasLocalLanIp = Boolean(activeLanIp && activeLanIp !== '127.0.0.1');
  const activePort = lanInfo?.port || 3000;
  const activeRemoteWsPort = lanInfo?.remoteWsPort || 8080;
  const activeLanBaseUrl = hasLocalLanIp ? `http://${activeLanIp}:${activePort}` : '';
  const activeWsBaseUrl =
    useLanIpForQr && hasLocalLanIp
      ? `ws://${activeLanIp}:${activeRemoteWsPort}`
      : typeof window !== 'undefined'
      ? `${window.location.protocol === 'https:' ? 'wss:' : 'ws:'}//${window.location.host}`
      : '';

  const baseOrigin =
    typeof window !== 'undefined'
      ? useLanIpForQr && hasLocalLanIp
        ? activeLanBaseUrl
        : `${window.location.origin}${window.location.pathname === '/' ? '' : window.location.pathname}`
      : '';

  const mobilePairUrl = baseOrigin
    ? `${baseOrigin}/?mode=mobile&role=${qrRole}${
        pairingCode ? `&pair=${encodeURIComponent(pairingCode)}` : ''
      }`
    : '';

  // Native Android .APK served directly by the desktop PC's port 8080 Wi-Fi server
  const androidApkUrl =
    useLanIpForQr && hasLocalLanIp
      ? `http://${activeLanIp}:${activeRemoteWsPort}/download/MidiDirector.apk`
      : baseOrigin
      ? `${baseOrigin}/download/MidiDirector.apk`
      : '/download/MidiDirector.apk';

  const activeMainQrUrl = qrTargetMode === 'android-apk' ? androidApkUrl : mobilePairUrl;
  const activeMainQrImage = qrTargetMode === 'android-apk' ? androidApkQrDataUrl : qrDataUrl;

  const formatAdapterLabel = (iface: LanHostInfo['interfaces'][number]) => {
    const kindTag =
      iface.kind === 'wifi'
        ? 'Wi-Fi'
        : iface.kind === 'ethernet'
        ? 'Ethernet'
        : iface.kind === 'dante'
        ? 'Dante'
        : 'LAN';
    return `${iface.name} (${kindTag}) — ${iface.address}`;
  };

  useEffect(() => {
    if (!mobilePairUrl) return;
    let active = true;
    QRCode.toDataURL(mobilePairUrl, {
      width: 220,
      margin: 2,
      color: {
        dark: '#090E17',
        light: '#FFFFFF',
      },
    })
      .then((url) => {
        if (active) setQrDataUrl(url);
      })
      .catch(() => {
        if (active) setQrDataUrl('');
      });
    return () => {
      active = false;
    };
  }, [mobilePairUrl]);

  useEffect(() => {
    if (!androidApkUrl) return;
    let active = true;
    QRCode.toDataURL(androidApkUrl, {
      width: 220,
      margin: 2,
      color: {
        dark: '#090E17',
        light: '#FFFFFF',
      },
    })
      .then((url) => {
        if (active) setAndroidApkQrDataUrl(url);
      })
      .catch(() => {
        if (active) setAndroidApkQrDataUrl('');
      });
    return () => {
      active = false;
    };
  }, [androidApkUrl]);

  const handleCopyCode = async () => {
    if (!pairingCode) return;
    try {
      await navigator.clipboard.writeText(pairingCode);
      setCopiedCode(true);
      window.setTimeout(() => setCopiedCode(false), 2000);
    } catch {
      // ignore clipboard errors
    }
  };

  const handleCopyLink = async (overrideUrl?: string) => {
    const target = overrideUrl || activeMainQrUrl;
    if (!target) return;
    try {
      await navigator.clipboard.writeText(target);
      setCopiedLink(true);
      window.setTimeout(() => setCopiedLink(false), 2000);
    } catch {
      // ignore clipboard errors
    }
  };

  return (
    <div className="space-y-7">
      {/* Header */}
      <div className="flex flex-col gap-3 sm:flex-row sm:items-end sm:justify-between">
        <div>
          <h1 className="font-display text-2xl font-semibold tracking-tight text-slate-50">
            Android &amp; Apple Mobile Companion
          </h1>
          <p className="mt-1 text-sm text-slate-400 max-w-2xl">
            Install MIDI Director natively on iPhone, iPad, or Android. Operate in{' '}
            <strong className="text-slate-200">Permission-Gated Remote Mode</strong> to control
            this booth PC only after you approve the request here, or switch to{' '}
            <strong className="text-slate-200">Simplified Standalone Mode</strong> for pocket MIDI
            routing anywhere.
          </p>
        </div>

        <div className="flex flex-wrap items-center gap-2 shrink-0">
          <button
            type="button"
            onClick={() => setInstallModalPlatform('apple')}
            className="inline-flex items-center gap-1.5 rounded-lg border border-slate-700 bg-surface px-3.5 py-2 text-xs font-semibold text-slate-100 hover:border-cyan-500/60 hover:text-cyan-300 transition-colors whitespace-nowrap shrink-0"
          >
            <Smartphone className="h-3.5 w-3.5 text-cyan-400 shrink-0" />
            <span>iOS / iPadOS Safari PWA</span>
          </button>
          <button
            type="button"
            onClick={() => setInstallModalPlatform('android')}
            className="inline-flex items-center gap-1.5 rounded-lg border border-emerald-500/50 bg-emerald-500/10 px-3.5 py-2 text-xs font-semibold text-emerald-300 hover:bg-emerald-500/20 transition-colors whitespace-nowrap shrink-0"
          >
            <Download className="h-3.5 w-3.5 text-emerald-400 shrink-0" />
            <span>Download Android .APK</span>
          </button>
          <button
            type="button"
            onClick={onLaunchFullMobileView}
            className="inline-flex items-center gap-1.5 rounded-lg bg-cyan-500 px-3.5 py-2 text-xs font-semibold text-slate-950 hover:bg-cyan-400 transition-colors whitespace-nowrap shrink-0"
          >
            <ExternalLink className="h-3.5 w-3.5" />
            <span>Open Full-Screen Mobile UI</span>
          </button>
        </div>
      </div>

      {/* Main Split: Left = Local Host Pairing & Access Control, Right = Live Interactive Mobile App */}
      <div className="grid grid-cols-1 xl:grid-cols-12 gap-6 items-start">
        <div className="xl:col-span-7 space-y-6">
          {/* Zero-Config Stage Connection Options: PWA Remote OR Native Wi-Fi rtpMIDI Bonjour */}
          <section className="rounded-xl border border-slate-800 bg-surface p-5 space-y-4">
            <div className="flex flex-wrap items-center justify-between gap-2 border-b border-slate-800 pb-3">
              <div className="flex items-center gap-2">
                <Wifi className="h-4 w-4 text-cyan-400 shrink-0" />
                <h2 className="font-display text-base font-semibold text-slate-100">
                  Stage iPad, iPhone &amp; Android Connection Options
                </h2>
              </div>
              <span className="text-xs text-emerald-400 font-medium">
                Zero Manual IP Required
              </span>
            </div>

            <div className="grid grid-cols-1 md:grid-cols-2 gap-3.5">
              {/* Option A: Install Lightweight Remote PWA */}
              <div className="rounded-xl border border-slate-800 bg-well p-4 space-y-2.5">
                <div className="flex items-center gap-2">
                  <Smartphone className="h-4 w-4 text-cyan-400 shrink-0" />
                  <h3 className="text-xs font-semibold text-slate-100">
                    1. Install Midi Director Remote PWA
                  </h3>
                </div>
                <p className="text-xs leading-relaxed text-slate-400">
                  Scan the local LAN QR code below on any iPad, iPhone, or Android tablet and tap{' '}
                  <strong className="text-slate-200">Add to Home Screen</strong> to install the
                  lightweight stage remote app directly over Wi-Fi.
                </p>
                <div className="flex flex-wrap items-center gap-2 pt-1">
                  <button
                    type="button"
                    onClick={() => setInstallModalPlatform('apple')}
                    className="rounded-lg border border-slate-700 bg-canvas px-2.5 py-1.5 text-[11px] font-medium text-cyan-300 hover:border-cyan-500/60"
                  >
                    iOS / iPadOS Guide
                  </button>
                  <button
                    type="button"
                    onClick={() => setInstallModalPlatform('android')}
                    className="rounded-lg border border-slate-700 bg-canvas px-2.5 py-1.5 text-[11px] font-medium text-emerald-300 hover:border-emerald-500/60"
                  >
                    Android PWA / APK
                  </button>
                </div>
              </div>

              {/* Option B: Native Wi-Fi rtpMIDI (Bonjour / mDNS Auto-Discovery) */}
              <div className="rounded-xl border border-cyan-500/35 bg-cyan-500/5 p-4 space-y-2.5">
                <div className="flex items-center justify-between gap-2">
                  <div className="flex items-center gap-2 min-w-0">
                    <Radio className="h-4 w-4 text-emerald-400 shrink-0" />
                    <h3 className="text-xs font-semibold text-slate-100 truncate">
                      2. Native Wi-Fi rtpMIDI (Bonjour)
                    </h3>
                  </div>
                  <span className="font-mono text-[11px] text-emerald-400 shrink-0">UDP 5004</span>
                </div>
                <p className="text-xs leading-relaxed text-slate-400">
                  Broadcasting as{' '}
                  <strong className="text-slate-100">
                    &ldquo;{rtpState?.bonjourBroadcastName || 'Midi Director'}&rdquo;
                  </strong>
                  . Open <strong className="text-slate-200">Prime by WorshipTools</strong> or
                  AppleMIDI on your iPad and tap it—sessions auto-accept with zero IP typing.
                </p>
                <div className="flex flex-wrap items-center gap-2 pt-1">
                  {onSetAutoAccept && (
                    <button
                      type="button"
                      onClick={() => onSetAutoAccept(!(rtpState?.autoAcceptIncoming ?? true))}
                      className={`rounded-lg border px-2.5 py-1.5 text-[11px] font-semibold transition-colors whitespace-nowrap ${
                        rtpState?.autoAcceptIncoming ?? true
                          ? 'border-emerald-500/50 bg-emerald-500/15 text-emerald-300'
                          : 'border-slate-700 bg-canvas text-slate-400'
                      }`}
                    >
                      Auto-Accept: {(rtpState?.autoAcceptIncoming ?? true) ? 'ON' : 'OFF'}
                    </button>
                  )}
                  {onScanWifi && (
                    <button
                      type="button"
                      onClick={onScanWifi}
                      className="inline-flex items-center gap-1 rounded-lg border border-slate-700 bg-canvas px-2.5 py-1.5 text-[11px] font-medium text-slate-200 hover:border-cyan-500/60 hover:text-cyan-300 whitespace-nowrap"
                    >
                      <RefreshCw className="h-3 w-3" />
                      <span>Scan Wi-Fi Devices</span>
                    </button>
                  )}
                </div>
                {rtpState && rtpState.directoryPeers.length > 0 && (
                  <p className="text-[11px] text-cyan-300">
                    Discovered: {rtpState.directoryPeers.map((p) => p.name).join(' · ')}
                  </p>
                )}
              </div>
            </div>
          </section>

          {/* Pairing Code & QR Card */}
          <section className="rounded-xl border border-slate-800 bg-surface p-6 space-y-5">
            <div className="flex items-center justify-between gap-3 border-b border-slate-800 pb-3.5">
              <div className="flex items-center gap-2">
                <KeyRound className="h-4 w-4 text-cyan-400 shrink-0" />
                <h2 className="font-display text-base font-semibold text-slate-100">
                  Local Booth Host Pairing ({hostName})
                </h2>
              </div>
              <span
                className={`font-mono text-xs ${
                  hostConnected ? 'text-emerald-400' : 'text-amber-400'
                }`}
              >
                {hostConnected ? 'Remote Bridge Ready' : 'Connecting Bridge...'}
              </span>
            </div>

            {/* Local Wi-Fi LAN Companion Server & Network Adapter Selector */}
            <div className="rounded-lg border border-slate-800 bg-well px-3.5 py-3 space-y-2.5 text-xs">
              <div className="flex flex-wrap items-center justify-between gap-2">
                <div className="flex items-center gap-2 min-w-0">
                  <Wifi className="h-3.5 w-3.5 text-cyan-400 shrink-0" />
                  <span className="text-slate-300 truncate">
                    Local Wi-Fi Server:{' '}
                    <strong className="font-mono text-cyan-300">
                      {activeLanBaseUrl || (lanInfo ? lanInfo.lanBaseUrl : 'Detecting LAN IP...')}
                    </strong>
                    {hasLocalLanIp && (
                      <span className="ml-2 text-[11px] text-slate-400">
                        · Stage WS:{' '}
                        <strong className="font-mono text-emerald-300">
                          ws://{activeLanIp}:{lanInfo?.remoteWsPort || 8080}
                        </strong>
                      </span>
                    )}
                  </span>
                </div>
                <div className="inline-flex items-center rounded-md border border-slate-700 bg-canvas p-0.5 text-[11px]">
                  <button
                    type="button"
                    onClick={() => setUseLanIpForQr(true)}
                    className={`rounded px-2 py-0.5 font-medium transition-colors ${
                      useLanIpForQr
                        ? 'bg-cyan-500 text-slate-950'
                        : 'text-slate-400 hover:text-slate-200'
                    }`}
                  >
                    Same Wi-Fi LAN IP
                  </button>
                  <button
                    type="button"
                    onClick={() => setUseLanIpForQr(false)}
                    className={`rounded px-2 py-0.5 font-medium transition-colors ${
                      !useLanIpForQr
                        ? 'bg-cyan-500 text-slate-950'
                        : 'text-slate-400 hover:text-slate-200'
                    }`}
                  >
                    Current Host URL
                  </button>
                </div>
              </div>

              {/* Network Adapter Dropdown (Wi-Fi vs Ethernet / Dante) */}
              <div className="flex flex-wrap items-center gap-2 pt-1 border-t border-slate-800/80">
                <label
                  htmlFor="lan-adapter-select"
                  className="inline-flex items-center gap-1.5 text-[11px] font-medium text-slate-400 shrink-0"
                >
                  <Network className="h-3.5 w-3.5 text-cyan-400 shrink-0" />
                  <span>Network Adapter:</span>
                </label>
                <select
                  id="lan-adapter-select"
                  value={activeLanIp}
                  onChange={(e) => {
                    setSelectedAdapterIp(e.target.value);
                    setUseLanIpForQr(true);
                  }}
                  disabled={!lanInfo || lanInfo.interfaces.length === 0}
                  className="flex-1 min-w-[200px] rounded-md border border-slate-700 bg-canvas px-2.5 py-1.5 font-mono text-[11px] text-slate-100 focus:border-cyan-500 focus:outline-none disabled:opacity-60"
                >
                  {lanInfo && lanInfo.interfaces.length > 0 ? (
                    lanInfo.interfaces.map((iface) => (
                      <option key={`${iface.name}-${iface.address}`} value={iface.address}>
                        {formatAdapterLabel(iface)}
                      </option>
                    ))
                  ) : (
                    <option value="127.0.0.1">
                      {lanInfo ? 'No external Wi-Fi/Ethernet IPv4 detected' : 'Scanning adapters...'}
                    </option>
                  )}
                </select>
                <button
                  type="button"
                  onClick={fetchLanInfo}
                  disabled={refreshingAdapters}
                  title="Re-scan PC Wi-Fi & Ethernet network adapters"
                  className="inline-flex items-center gap-1 rounded-md border border-slate-700 bg-canvas px-2 py-1.5 text-[11px] font-medium text-slate-300 hover:border-cyan-500/60 hover:text-cyan-300 transition-colors shrink-0 disabled:opacity-50"
                >
                  <RefreshCw className={`h-3 w-3 ${refreshingAdapters ? 'animate-spin' : ''}`} />
                  <span>Refresh</span>
                </button>
              </div>
            </div>

            {/* QR Target Mode Switcher: Apple iOS / rtpMIDI Web App vs Direct Android APK Download */}
            <div className="grid grid-cols-1 sm:grid-cols-2 gap-2.5">
              <button
                type="button"
                onClick={() => setQrTargetMode('android-apk')}
                className={`flex items-start gap-2.5 rounded-xl border p-3 text-left transition-colors ${
                  qrTargetMode === 'android-apk'
                    ? 'border-emerald-500 bg-emerald-500/12'
                    : 'border-slate-800 bg-well hover:border-slate-700'
                }`}
              >
                <Download
                  className={`h-4 w-4 mt-0.5 shrink-0 ${
                    qrTargetMode === 'android-apk' ? 'text-emerald-400' : 'text-slate-400'
                  }`}
                />
                <div>
                  <p className="text-xs font-semibold text-slate-100">
                    Native Android .APK Download QR
                  </p>
                  <p className="mt-0.5 text-[11px] text-slate-400">
                    Scans straight to <span className="font-mono text-emerald-300">:8080/download/MidiDirector.apk</span> over local booth Wi-Fi.
                  </p>
                </div>
              </button>

              <button
                type="button"
                onClick={() => setQrTargetMode('web-ios')}
                className={`flex items-start gap-2.5 rounded-xl border p-3 text-left transition-colors ${
                  qrTargetMode === 'web-ios'
                    ? 'border-cyan-500 bg-cyan-500/12'
                    : 'border-slate-800 bg-well hover:border-slate-700'
                }`}
              >
                <Smartphone
                  className={`h-4 w-4 mt-0.5 shrink-0 ${
                    qrTargetMode === 'web-ios' ? 'text-cyan-400' : 'text-slate-400'
                  }`}
                />
                <div>
                  <p className="text-xs font-semibold text-slate-100">
                    Apple iOS / iPadOS &amp; Web rtpMIDI QR
                  </p>
                  <p className="mt-0.5 text-[11px] text-slate-400">
                    Launches full-screen rtpMIDI &amp; Simple Pad with 1-tap Add to Home Screen prompt.
                  </p>
                </div>
              </button>
            </div>

            {qrTargetMode === 'web-ios' && (
              <div className="grid grid-cols-2 gap-2">
                <button
                  type="button"
                  onClick={() => setQrRole('stage')}
                  className={`flex items-center justify-center gap-1.5 rounded-lg border py-2 text-xs font-semibold transition-colors ${
                    qrRole === 'stage'
                      ? 'border-cyan-500 bg-cyan-500/15 text-cyan-300'
                      : 'border-slate-800 bg-well text-slate-400'
                  }`}
                >
                  <Radio className="h-3.5 w-3.5 shrink-0" />
                  <span>Stage / Volunteer Mode</span>
                </button>
                <button
                  type="button"
                  onClick={() => setQrRole('foh')}
                  className={`flex items-center justify-center gap-1.5 rounded-lg border py-2 text-xs font-semibold transition-colors ${
                    qrRole === 'foh'
                      ? 'border-cyan-500 bg-cyan-500/15 text-cyan-300'
                      : 'border-slate-800 bg-well text-slate-400'
                  }`}
                >
                  <SlidersHorizontal className="h-3.5 w-3.5 shrink-0" />
                  <span>FOH / Admin Mode</span>
                </button>
              </div>
            )}

            <div className="flex flex-col sm:flex-row items-center sm:items-start gap-6">
              {/* Scannable QR Code + Clickable URL Underneath */}
              <div className="shrink-0 w-48 space-y-2 text-center">
                <div className="inline-block rounded-xl border border-slate-700 bg-white p-2.5 shadow-sm">
                  {activeMainQrImage ? (
                    <img
                      src={activeMainQrImage}
                      alt={
                        qrTargetMode === 'android-apk'
                          ? 'QR code for direct Android APK download'
                          : 'QR code for Apple iOS and Web mobile rtpMIDI app'
                      }
                      className="h-40 w-40 block"
                    />
                  ) : (
                    <div className="h-40 w-40 flex items-center justify-center text-xs text-slate-500">
                      Generating QR...
                    </div>
                  )}
                </div>
                <p
                  className={`font-mono text-[10px] uppercase tracking-wider ${
                    qrTargetMode === 'android-apk' ? 'text-emerald-400' : 'text-cyan-400'
                  }`}
                >
                  {qrTargetMode === 'android-apk'
                    ? 'Direct Android .APK'
                    : qrRole === 'stage'
                    ? 'iOS / Web · Stage Pad'
                    : 'iOS / Web · FOH Admin'}
                </p>
                {activeMainQrUrl && (
                  <a
                    href={activeMainQrUrl}
                    target="_blank"
                    rel="noopener noreferrer"
                    className="block rounded-md border border-slate-800 bg-canvas px-2 py-1.5 font-mono text-[10px] leading-snug text-cyan-300 hover:border-cyan-500/60 hover:text-cyan-200 underline decoration-cyan-500/40 break-all transition-colors"
                    title="Open link"
                  >
                    {activeMainQrUrl}
                  </a>
                )}
              </div>

              {/* Pairing Code & Actions */}
              <div className="flex-1 w-full space-y-3.5">
                <div>
                  <p className="text-xs font-medium text-slate-400">
                    One-Time Booth Pairing Code
                  </p>
                  <div className="mt-1.5 flex items-center gap-2">
                    <div className="flex-1 rounded-lg border border-slate-700 bg-canvas px-4 py-2.5 font-mono text-xl font-bold tracking-[0.2em] text-cyan-400 text-center">
                      {pairingCode || '--- ---'}
                    </div>
                    <button
                      type="button"
                      onClick={handleCopyCode}
                      className="rounded-lg border border-slate-700 bg-well p-2.5 text-slate-300 hover:border-cyan-500/60 hover:text-cyan-300 transition-colors"
                      title="Copy pairing code"
                      aria-label="Copy pairing code"
                    >
                      {copiedCode ? (
                        <Check className="h-4 w-4 text-emerald-400" />
                      ) : (
                        <Copy className="h-4 w-4" />
                      )}
                    </button>
                    <button
                      type="button"
                      onClick={onRotatePairingCode}
                      className="rounded-lg border border-slate-700 bg-well p-2.5 text-slate-300 hover:border-cyan-500/60 hover:text-cyan-300 transition-colors"
                      title="Generate new pairing code"
                      aria-label="Generate new pairing code"
                    >
                      <RefreshCw className="h-4 w-4" />
                    </button>
                  </div>
                </div>

                {qrTargetMode === 'android-apk' ? (
                  <p className="text-xs leading-relaxed text-slate-400">
                    Point any Android phone or tablet camera at the QR code to immediately download{' '}
                    <strong className="font-mono text-emerald-300">MidiDirector.apk</strong>{' '}
                    directly from this PC over local booth Wi-Fi — no app store or scripts needed.{' '}
                    {apkStatus?.available ? (
                      <span className="text-emerald-300 font-semibold">
                        APK bundled &amp; ready ({(apkStatus.sizeBytes / (1024 * 1024)).toFixed(1)} MB).
                      </span>
                    ) : (
                      <span className="text-slate-300">
                        You can also switch to the <strong className="text-cyan-300">iOS / Web QR</strong> for instant zero-install Chrome or Safari stage control.
                      </span>
                    )}
                  </p>
                ) : (
                  <p className="text-xs leading-relaxed text-slate-400">
                    Scan on any iPhone, iPad, or Android on the same Wi-Fi network—opens the
                    mobile <strong className="text-slate-200">Safari / Chrome PWA</strong> remote
                    immediately with zero login required over{' '}
                    <span className="font-mono text-cyan-300">{activeWsBaseUrl}</span>.
                  </p>
                )}

                <div className="flex flex-wrap items-center gap-2">
                  <button
                    type="button"
                    onClick={() => handleCopyLink()}
                    className="inline-flex items-center gap-1.5 rounded-lg border border-slate-700 bg-well px-3 py-1.5 text-xs font-medium text-slate-200 hover:border-cyan-500/60 hover:text-cyan-300 transition-colors whitespace-nowrap"
                  >
                    {copiedLink ? (
                      <Check className="h-3.5 w-3.5 text-emerald-400" />
                    ) : (
                      <Copy className="h-3.5 w-3.5" />
                    )}
                    <span>
                      {copiedLink
                        ? 'Copied Link'
                        : qrTargetMode === 'android-apk'
                        ? 'Copy APK Wi-Fi Link'
                        : 'Copy Mobile App URL'}
                    </span>
                  </button>
                  {activeMainQrUrl && (
                    <a
                      href={activeMainQrUrl}
                      download={qrTargetMode === 'android-apk' ? 'MidiDirector.apk' : undefined}
                      target={qrTargetMode === 'android-apk' ? undefined : '_blank'}
                      rel={qrTargetMode === 'android-apk' ? undefined : 'noopener noreferrer'}
                      className={`inline-flex items-center gap-1.5 rounded-lg px-3 py-1.5 text-xs font-semibold transition-colors whitespace-nowrap ${
                        qrTargetMode === 'android-apk'
                          ? 'bg-emerald-500 text-slate-950 hover:bg-emerald-400'
                          : 'border border-slate-700 bg-well text-cyan-300 hover:border-cyan-500/60 hover:text-cyan-200'
                      }`}
                    >
                      {qrTargetMode === 'android-apk' ? (
                        <Download className="h-3.5 w-3.5" />
                      ) : (
                        <ExternalLink className="h-3.5 w-3.5" />
                      )}
                      <span>
                        {qrTargetMode === 'android-apk' ? 'Download Android .APK' : 'Open Link'}
                      </span>
                    </a>
                  )}
                </div>
              </div>
            </div>
          </section>

          {/* Pending Permission Requests Queue */}
          <section className="rounded-xl border border-slate-800 bg-surface p-6 space-y-4">
            <div className="flex items-center justify-between border-b border-slate-800 pb-3">
              <div className="flex items-center gap-2">
                <ShieldAlert className="h-4 w-4 text-amber-400 shrink-0" />
                <h2 className="font-display text-base font-semibold text-slate-100">
                  Incoming Permission Requests ({pendingRequests.length})
                </h2>
              </div>
              <span className="text-xs text-slate-400">Mandatory Local Approval</span>
            </div>

            {pendingRequests.length === 0 ? (
              <p className="text-xs text-slate-400 py-2">
                No pending requests. Try tapping{' '}
                <strong className="text-slate-200">Request Permission from Local PC</strong> on the
                live mobile companion preview on the right (or on your phone) to test the real-time
                approval workflow.
              </p>
            ) : (
              <div className="space-y-3">
                {pendingRequests.map((req) => {
                  const codeVal = requestCodes[req.requestId] || '';
                  const isReady = codeVal.trim().length === 6;
                  return (
                    <div
                      key={req.requestId}
                      className="rounded-xl border border-amber-500/50 bg-well p-4 space-y-3"
                    >
                      <div className="flex items-start justify-between gap-3">
                        <div>
                          <p className="text-sm font-semibold text-slate-100">
                            {req.deviceName}{' '}
                            <span className="font-normal text-slate-400">· {req.platform}</span>
                          </p>
                          <p className="mt-0.5 text-xs text-slate-400">
                            Requesting:{' '}
                            <strong className="text-slate-200">
                              {req.requestedScope === 'full-control'
                                ? 'Full Booth Control'
                                : 'Cue & Mute Only'}
                            </strong>
                          </p>
                        </div>
                      </div>

                      {/* In-App 6-Digit Verification Code Box */}
                      <div className="rounded-lg border border-slate-800 bg-canvas p-3 space-y-2.5">
                        <div className="flex items-center justify-between gap-2">
                          <div className="flex items-center gap-1.5 min-w-0">
                            <KeyRound className="h-3.5 w-3.5 text-cyan-400 shrink-0" />
                            <span className="text-[11px] text-slate-300 truncate">
                              In-App Verification Code
                              {req.targetEmail ? ` · ${req.targetEmail}` : ''}
                            </span>
                          </div>
                          <div className="flex items-center gap-1.5 shrink-0">
                            <span className="font-mono text-sm font-bold tracking-[0.2em] text-cyan-400">
                              {req.inAppCode}
                            </span>
                            <button
                              type="button"
                              onClick={() => {
                                navigator.clipboard?.writeText(req.inAppCode).catch(() => {});
                                setRequestCodes((prev) => ({
                                  ...prev,
                                  [req.requestId]: req.inAppCode,
                                }));
                              }}
                              className="rounded border border-slate-700 bg-surface px-2 py-0.5 text-[10px] font-medium text-slate-300 hover:border-cyan-500/60 hover:text-cyan-300"
                              title="Copy and fill 6-digit code"
                            >
                              Copy
                            </button>
                          </div>
                        </div>

                        <div className="flex items-center gap-2">
                          <input
                            type="text"
                            inputMode="numeric"
                            maxLength={6}
                            value={codeVal}
                            onChange={(e) => {
                              const digits = e.target.value.replace(/\D/g, '').slice(0, 6);
                              setRequestCodes((prev) => ({ ...prev, [req.requestId]: digits }));
                              if (verificationError) onClearVerificationError();
                            }}
                            placeholder="Confirm 6-digit code above"
                            aria-label="6-digit in-app verification code"
                            className="flex-1 rounded-lg border border-slate-700 bg-surface px-3 py-1.5 font-mono text-sm tracking-[0.2em] text-slate-100 placeholder:tracking-normal placeholder:font-sans placeholder:text-xs placeholder:text-slate-500 focus:border-cyan-500 focus:outline-none"
                          />
                          <button
                            type="button"
                            onClick={() => onResendVerificationCode(req.requestId)}
                            className="rounded-lg border border-slate-700 bg-surface px-2.5 py-1.5 text-[11px] font-medium text-slate-300 hover:border-cyan-500/60 hover:text-cyan-300 whitespace-nowrap shrink-0"
                          >
                            New Code
                          </button>
                        </div>

                        {verificationError && (
                          <p className="text-[11px] text-rose-300">{verificationError}</p>
                        )}
                      </div>

                      <div className="flex flex-wrap items-center gap-2">
                        <button
                          type="button"
                          disabled={!isReady}
                          onClick={() => onApproveRequest(req.requestId, 'cue-only', codeVal)}
                          className="inline-flex items-center gap-1.5 rounded-lg bg-cyan-500 px-3 py-1.5 text-xs font-semibold text-slate-950 hover:bg-cyan-400 whitespace-nowrap disabled:opacity-45"
                        >
                          <CheckCircle2 className="h-3.5 w-3.5" />
                          <span>Verify &amp; Approve Cue/Mute</span>
                        </button>
                        <button
                          type="button"
                          disabled={!isReady}
                          onClick={() => onApproveRequest(req.requestId, 'full-control', codeVal)}
                          className="inline-flex items-center gap-1.5 rounded-lg border border-cyan-500/50 bg-cyan-500/15 px-3 py-1.5 text-xs font-semibold text-cyan-300 hover:bg-cyan-500/25 whitespace-nowrap disabled:opacity-45"
                        >
                          <ShieldCheck className="h-3.5 w-3.5" />
                          <span>Verify &amp; Approve Full Control</span>
                        </button>
                        <button
                          type="button"
                          onClick={() => onDenyRequest(req.requestId)}
                          className="inline-flex items-center gap-1.5 rounded-lg border border-rose-500/40 bg-rose-500/10 px-3 py-1.5 text-xs font-semibold text-rose-300 hover:bg-rose-500/20 whitespace-nowrap"
                        >
                          <XCircle className="h-3.5 w-3.5" />
                          <span>Deny</span>
                        </button>
                      </div>
                    </div>
                  );
                })}
              </div>
            )}
          </section>

          {/* Approved Remote Devices */}
          <section className="rounded-xl border border-slate-800 bg-surface p-6 space-y-4">
            <div className="flex items-center justify-between border-b border-slate-800 pb-3">
              <div className="flex items-center gap-2">
                <Smartphone className="h-4 w-4 text-cyan-400 shrink-0" />
                <h2 className="font-display text-base font-semibold text-slate-100">
                  Authorized Mobile Devices ({approvedDevices.length})
                </h2>
              </div>
              <span className="text-xs text-slate-400">Instant Revoke</span>
            </div>

            {approvedDevices.length === 0 ? (
              <p className="text-xs text-slate-400 py-2">
                No phones or tablets are currently paired to this booth PC.
              </p>
            ) : (
              <div className="divide-y divide-slate-800/80">
                {approvedDevices.map((dev) => (
                  <div
                    key={dev.sessionId}
                    className="flex items-center justify-between gap-3 py-3 first:pt-0 last:pb-0"
                  >
                    <div className="min-w-0">
                      <p className="text-sm font-semibold text-slate-100 truncate">
                        {dev.deviceName}{' '}
                        <span className="text-xs font-normal text-slate-400">· {dev.platform}</span>
                      </p>
                      <p className="text-xs text-slate-400">
                        {dev.scope === 'full-control'
                          ? 'Full Booth Control'
                          : 'Cue & Mute Only (Volunteer Safe)'}
                      </p>
                    </div>
                    <button
                      type="button"
                      onClick={() => onRevokeDevice(dev.sessionId)}
                      className="inline-flex items-center gap-1.5 rounded-lg border border-rose-500/40 bg-rose-500/10 px-3 py-1.5 text-xs font-semibold text-rose-300 hover:bg-rose-500/20 whitespace-nowrap shrink-0"
                    >
                      <ShieldOff className="h-3.5 w-3.5" />
                      <span>Revoke</span>
                    </button>
                  </div>
                ))}
              </div>
            )}
          </section>
        </div>

        {/* Right Column: Live Interactive Native Phone Companion */}
        <div className="xl:col-span-5 space-y-3">
          <div className="flex items-center justify-between px-1">
            <div>
              <p className="font-display text-sm font-semibold text-slate-100">
                Live Mobile App Preview (iOS / Android)
              </p>
              <p className="text-xs text-slate-400">
                Test both Permission-Gated Remote PC and Simplified Standalone right here.
              </p>
            </div>
          </div>

          <MobileCompanionApp
            embeddedPreview
            initialMode="remote"
            initialRole={qrRole}
            initialPairingCode={pairingCode}
            profiles={profiles}
            activeProfile={activeProfile}
            activeProfileId={activeProfileId}
            onSelectProfile={onSelectProfile}
            showLocked={showLocked}
            onToggleShowLock={onToggleShowLock}
            logs={logs}
            onClearLogs={onClearLogs}
            activeThemeId={activeThemeId}
            onSelectTheme={onSelectTheme}
            clientPackages={clientPackages}
            onLoadClientPackage={onLoadClientPackage}
            onFireMacro={onFireMacro}
            onFireSourceTest={onFireSourceTest}
            onFireSimultaneousMultiSource={onFireSimultaneousMultiSource}
            onRunPreFlightDiagnostic={onRunPreFlightDiagnostic}
            onTriggerPanic={onTriggerPanic}
            onToggleRoute={onToggleRoute}
            onTogglePortMute={onTogglePortMute}
            onTogglePortConnected={onTogglePortConnected}
            onAddPort={onAddPort}
            onConnectWebMidi={onConnectWebMidi}
            onConnectBluetooth={onConnectBluetooth}
            liveTelemetry={liveTelemetry}
            cloudSecurityNode={cloudSecurityNode}
          />
        </div>
      </div>

      {/* Platform-Specific PWA Install Modal: Apple (iOS/iPadOS) & Android */}
      {installModalPlatform && (
        <div
          className="fixed inset-0 z-50 flex items-center justify-center bg-black/75 p-4 backdrop-blur-xs"
          role="dialog"
          aria-modal="true"
          aria-labelledby="mobile-pwa-modal-title"
          onClick={() => setInstallModalPlatform(null)}
        >
          <div
            className="w-full max-w-lg rounded-xl border border-slate-800 bg-surface p-6 space-y-5 shadow-2xl max-h-[92vh] overflow-y-auto"
            onClick={(e) => e.stopPropagation()}
          >
            <div className="flex items-start justify-between gap-3 border-b border-slate-800 pb-3.5">
              <div>
                <h2
                  id="mobile-pwa-modal-title"
                  className="font-display text-base font-semibold text-slate-50"
                >
                  {installModalPlatform === 'apple'
                    ? 'Install MIDI Director on Apple (iOS / iPadOS)'
                    : 'Install MIDI Director on Android'}
                </h2>
                <p className="mt-0.5 text-xs text-slate-400">
                  Hosted directly from your booth PC over local Wi-Fi — standalone full-screen app
                  with zero App Store or Play Store required.
                </p>
              </div>
              <button
                type="button"
                onClick={() => setInstallModalPlatform(null)}
                aria-label="Close mobile install dialog"
                className="rounded-lg p-1.5 text-slate-400 hover:bg-slate-800 hover:text-slate-100 shrink-0"
              >
                <X className="h-4 w-4" />
              </button>
            </div>

            {/* Platform Switcher */}
            <div className="grid grid-cols-2 gap-1 rounded-lg border border-slate-800 bg-canvas p-1 text-xs">
              <button
                type="button"
                onClick={() => setInstallModalPlatform('apple')}
                className={`rounded-md py-1.5 font-semibold transition-colors ${
                  installModalPlatform === 'apple'
                    ? 'bg-cyan-500 text-slate-950'
                    : 'text-slate-400 hover:text-slate-200'
                }`}
              >
                Apple (iPhone / iPad)
              </button>
              <button
                type="button"
                onClick={() => setInstallModalPlatform('android')}
                className={`rounded-md py-1.5 font-semibold transition-colors ${
                  installModalPlatform === 'android'
                    ? 'bg-emerald-500 text-slate-950'
                    : 'text-slate-400 hover:text-slate-200'
                }`}
              >
                Android Phone / Tablet
              </button>
            </div>

            {/* Live Scannable QR Code + Direct Local LAN URL + Adapter Selector */}
            <div className="flex flex-col sm:flex-row items-center sm:items-start gap-5 rounded-xl border border-slate-800 bg-well p-4">
              <div className="shrink-0 w-44 text-center space-y-1.5">
                <div className="inline-block rounded-xl border border-slate-700 bg-white p-2 shadow-sm">
                  {(installModalPlatform === 'android' ? androidApkQrDataUrl : qrDataUrl) ? (
                    <img
                      src={installModalPlatform === 'android' ? androidApkQrDataUrl : qrDataUrl}
                      alt={
                        installModalPlatform === 'android'
                          ? 'Scan QR code to download MIDI-Director-Mobile.apk'
                          : 'Scan QR code to launch MIDI Director on iOS / iPadOS'
                      }
                      className="h-36 w-36 block"
                    />
                  ) : (
                    <div className="h-36 w-36 flex items-center justify-center text-xs text-slate-500">
                      Generating QR...
                    </div>
                  )}
                </div>
                <p
                  className={`font-mono text-[10px] uppercase tracking-wider ${
                    installModalPlatform === 'android' ? 'text-emerald-400' : 'text-cyan-400'
                  }`}
                >
                  {installModalPlatform === 'android'
                    ? 'Direct .APK Download'
                    : 'iOS / iPadOS Full-Screen App'}
                </p>
                {(installModalPlatform === 'android' ? androidApkUrl : mobilePairUrl) && (
                  <a
                    href={installModalPlatform === 'android' ? androidApkUrl : mobilePairUrl}
                    target="_blank"
                    rel="noopener noreferrer"
                    className="block font-mono text-[10px] text-cyan-300 hover:text-cyan-200 underline decoration-cyan-500/40 break-all"
                  >
                    {installModalPlatform === 'android' ? androidApkUrl : mobilePairUrl}
                  </a>
                )}
              </div>

              <div className="flex-1 w-full space-y-3 min-w-0">
                {lanInfo && lanInfo.interfaces.length > 0 && (
                  <div>
                    <label
                      htmlFor="modal-lan-adapter-select"
                      className="block text-[11px] font-medium text-slate-400 mb-1"
                    >
                      Host PC Network Adapter
                    </label>
                    <select
                      id="modal-lan-adapter-select"
                      value={activeLanIp}
                      onChange={(e) => {
                        setSelectedAdapterIp(e.target.value);
                        setUseLanIpForQr(true);
                      }}
                      className="w-full rounded-lg border border-slate-700 bg-canvas px-2.5 py-1.5 font-mono text-[11px] text-slate-100 focus:border-cyan-500 focus:outline-none"
                    >
                      {lanInfo.interfaces.map((iface) => (
                        <option key={`modal-${iface.name}-${iface.address}`} value={iface.address}>
                          {formatAdapterLabel(iface)}
                        </option>
                      ))}
                    </select>
                  </div>
                )}

                <div>
                  <div className="flex items-center justify-between gap-2 mb-1">
                    <span className="text-[11px] font-medium text-slate-400">
                      {installModalPlatform === 'android'
                        ? 'Direct Local Wi-Fi APK URL'
                        : 'Direct Local Wi-Fi iOS URL'}
                    </span>
                    <button
                      type="button"
                      onClick={() => setUseLanIpForQr((v) => !v)}
                      className="text-[10px] font-medium text-cyan-400 hover:underline"
                    >
                      {useLanIpForQr ? 'Switch to Current Host' : 'Use Booth LAN IP'}
                    </button>
                  </div>
                  <div className="flex items-center gap-1.5">
                    <a
                      href={
                        (installModalPlatform === 'android' ? androidApkUrl : mobilePairUrl) || '#'
                      }
                      target="_blank"
                      rel="noopener noreferrer"
                      className="flex-1 rounded-lg border border-slate-700 bg-canvas px-2.5 py-2 font-mono text-[11px] text-cyan-300 hover:border-cyan-500/60 underline decoration-cyan-500/40 truncate"
                    >
                      {installModalPlatform === 'android' ? androidApkUrl : mobilePairUrl}
                    </a>
                    <button
                      type="button"
                      onClick={() =>
                        handleCopyLink(
                          installModalPlatform === 'android' ? androidApkUrl : mobilePairUrl
                        )
                      }
                      className="inline-flex items-center gap-1 rounded-lg border border-slate-700 bg-surface px-2.5 py-2 text-xs font-medium text-slate-200 hover:border-cyan-500/60 hover:text-cyan-300 shrink-0"
                    >
                      {copiedLink ? (
                        <Check className="h-3.5 w-3.5 text-emerald-400" />
                      ) : (
                        <Copy className="h-3.5 w-3.5" />
                      )}
                      <span>{copiedLink ? 'Copied' : 'Copy'}</span>
                    </button>
                  </div>
                </div>

                {installModalPlatform === 'android' && (
                  <div className="flex items-center justify-between gap-2 rounded-lg border border-slate-800 bg-canvas px-3 py-2 text-[11px]">
                    <span className="text-slate-300">
                      APK Status:{' '}
                      <strong
                        className={
                          apkStatus?.available ? 'text-emerald-400' : 'text-amber-300'
                        }
                      >
                        {apkStatus?.available
                          ? `Ready (${(apkStatus.sizeBytes / (1024 * 1024)).toFixed(1)} MB)`
                          : 'Not yet compiled on this PC'}
                      </strong>
                    </span>
                    <button
                      type="button"
                      onClick={fetchApkStatus}
                      className="text-cyan-400 hover:underline font-medium shrink-0"
                    >
                      Re-check
                    </button>
                  </div>
                )}
              </div>
            </div>

            {/* Platform-Specific Instructions: Apple iOS/iPadOS + Capacitor Xcode Kit vs Android Direct APK */}
            {installModalPlatform === 'apple' ? (
              <div className="space-y-3 text-xs">
                <div className="rounded-xl border border-slate-800 bg-canvas p-4 space-y-2.5">
                  <p className="font-semibold text-slate-100 flex items-center gap-2">
                    <Share className="h-4 w-4 text-cyan-400 shrink-0" />
                    <span>1-Tap Install on iPhone &amp; iPad (Safari Full-Screen App)</span>
                  </p>
                  <ol className="space-y-2 text-slate-300 leading-relaxed">
                    <li>
                      <strong className="text-cyan-300">1.</strong> Connect iPhone/iPad to the booth
                      Wi-Fi and scan the QR code above with the <strong className="text-slate-100">Camera</strong>.
                    </li>
                    <li>
                      <strong className="text-cyan-300">2.</strong> Tap the{' '}
                      <strong className="text-slate-100">Share</strong> icon in Safari →{' '}
                      <strong className="text-slate-100">Add to Home Screen</strong> →{' '}
                      <strong className="text-slate-100">Add</strong>.
                    </li>
                    <li>
                      <strong className="text-cyan-300">3.</strong> Launches full-screen with
                      native rtpMIDI session management, Simple Volunteer Pad, and offline caching.
                    </li>
                  </ol>
                </div>

                <div className="rounded-xl border border-slate-800 bg-canvas p-4 space-y-2">
                  <p className="font-semibold text-slate-100">
                    Native Wi-Fi rtpMIDI for WorshipTools Prime &amp; iPad MIDI Apps
                  </p>
                  <p className="text-slate-400 leading-relaxed">
                    Midi Director automatically broadcasts over Apple Bonjour (UDP 5004) as{' '}
                    <strong className="text-slate-200">&ldquo;Midi Director&rdquo;</strong>. Open
                    Prime or any iOS MIDI app on the same Wi-Fi and select it directly—zero IP
                    addresses required.
                  </p>
                </div>
              </div>
            ) : (
              <div className="rounded-xl border border-slate-800 bg-canvas p-4 space-y-3 text-xs">
                <p className="font-semibold text-slate-100 flex items-center gap-2">
                  <Download className="h-4 w-4 text-emerald-400 shrink-0" />
                  <span>Direct Native Android .APK Install (Over Local Booth Wi-Fi)</span>
                </p>

                <div className="flex flex-wrap gap-2">
                  <a
                    href={androidApkUrl || '/download/MidiDirector.apk'}
                    download="MidiDirector.apk"
                    className="flex-1 inline-flex items-center justify-center gap-2 rounded-lg bg-emerald-500 px-3 py-2.5 text-xs font-bold text-slate-950 hover:bg-emerald-400 transition-colors"
                  >
                    <Download className="h-4 w-4" />
                    <span>Download Android .APK (MidiDirector.apk)</span>
                  </a>
                </div>

                {pwaInstall.isInstallable && (
                  <button
                    type="button"
                    onClick={() => pwaInstall.install()}
                    className="w-full inline-flex items-center justify-center gap-2 rounded-lg border border-cyan-500/50 bg-cyan-500/10 py-2 text-xs font-semibold text-cyan-300 hover:bg-cyan-500/20"
                  >
                    <Smartphone className="h-4 w-4" />
                    <span>Or Install Instant Web App (1-Tap Chrome PWA)</span>
                  </button>
                )}

                <ol className="space-y-2 text-slate-300 leading-relaxed">
                  <li>
                    <strong className="text-emerald-300">1.</strong> Connect your Android phone or
                    tablet to the same booth Wi-Fi as this Windows PC.
                  </li>
                  <li>
                    <strong className="text-emerald-300">2.</strong> Point the Android camera at
                    the QR code above to download{' '}
                    <strong className="font-mono text-emerald-300">MidiDirector.apk</strong>{' '}
                    directly from <span className="font-mono text-slate-200">:8080/download/MidiDirector.apk</span>.
                  </li>
                  <li>
                    <strong className="text-emerald-300">3.</strong> Tap the downloaded file to
                    install (allow &ldquo;Install unknown apps&rdquo; once if prompted) and launch
                    Midi Director Remote natively.
                  </li>
                </ol>
              </div>
            )}

            <div className="flex items-center justify-end gap-2 pt-1">
              <button
                type="button"
                onClick={() => setInstallModalPlatform(null)}
                className="rounded-lg bg-cyan-500 px-4 py-2 text-xs font-semibold text-slate-950 hover:bg-cyan-400 transition-colors"
              >
                Done
              </button>
            </div>
          </div>
        </div>
      )}
    </div>
  );
};
