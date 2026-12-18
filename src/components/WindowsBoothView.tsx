import React, { useEffect, useRef, useState } from 'react';
import {
  AlertTriangle,
  Cable,
  Check,
  CheckCircle2,
  ChevronDown,
  ChevronUp,
  Copy,
  Cpu,
  Download,
  FileArchive,
  FileCode2,
  FolderDown,
  FolderUp,
  HardDrive,
  Monitor,
  Palette,
  RefreshCw,
  Shield,
  Wifi,
  WifiOff,
} from 'lucide-react';
import {
  LiveTelemetryMetrics,
  VirtualMidiStatusSnapshot,
  WindowsSystemConfig,
} from '../types/midi';
import { APP_THEMES, AppThemeId } from '../data/themes';
import { generateWindowsRegistryScript } from '../engine/midiCodec';
import { AutoUpdateSettingsCard } from './AutoUpdatePanel';

const IMG_FOH_HERO = '/src/assets/images/foh_booth_hero_1797385216700.jpg';
const IMG_TOPOLOGY = '/src/assets/images/network_topology_diagram_1797385219613.jpg';
const IMG_WIN_TRAY = '/src/assets/images/windows_tray_footprint_1797385217373.jpg';

interface WindowsBoothViewProps {
  winConfig: WindowsSystemConfig;
  activeThemeId: AppThemeId;
  activeRoutesCount: number;
  activePortsCount: number;
  liveTelemetry: LiveTelemetryMetrics;
  onSelectTheme: (themeId: AppThemeId) => void;
  onUpdateWinConfig: (updater: (prev: WindowsSystemConfig) => WindowsSystemConfig) => void;
  onExportShowJson: () => void;
  onImportShowJson: (jsonText: string) => void;
  cloudSecurityNode?: React.ReactNode;
}

export const WindowsBoothView: React.FC<WindowsBoothViewProps> = ({
  winConfig,
  activeThemeId,
  activeRoutesCount,
  activePortsCount,
  liveTelemetry,
  onSelectTheme,
  onUpdateWinConfig,
  onExportShowJson,
  onImportShowJson,
  cloudSecurityNode,
}) => {
  const fileInputRef = useRef<HTMLInputElement | null>(null);
  const [copiedReg, setCopiedReg] = useState(false);
  const [showDeveloperTools, setShowDeveloperTools] = useState(false);
  const [downloadingZip, setDownloadingZip] = useState(false);
  const [imgErrors, setImgErrors] = useState<Record<string, boolean>>({});
  const [virtualDriverInfo, setVirtualDriverInfo] = useState<VirtualMidiStatusSnapshot | null>(null);
  const [refreshingDriverStatus, setRefreshingDriverStatus] = useState(false);

  const loadVirtualDriverStatus = async () => {
    setRefreshingDriverStatus(true);
    try {
      const api = typeof window !== 'undefined' ? window.midiDirectorAPI : undefined;
      if (api?.getVirtualMidiStatus) {
        const snapshot = await api.getVirtualMidiStatus();
        if (snapshot) setVirtualDriverInfo(snapshot);
        return;
      }
      const res = await fetch('/api/virtual-midi-status');
      if (res.ok) {
        const snapshot = (await res.json()) as VirtualMidiStatusSnapshot;
        setVirtualDriverInfo(snapshot);
      }
    } catch {
      // Ignore transient probe errors
    } finally {
      setRefreshingDriverStatus(false);
    }
  };

  useEffect(() => {
    void loadVirtualDriverStatus();
    const api = typeof window !== 'undefined' ? window.midiDirectorAPI : undefined;
    if (!api?.onVirtualMidiStatus) return;
    const unsubscribe = api.onVirtualMidiStatus((snapshot) => {
      if (snapshot) setVirtualDriverInfo(snapshot);
    });
    return () => {
      unsubscribe?.();
    };
  }, []);

  const handleDownloadWindowsKit = async () => {
    setDownloadingZip(true);
    try {
      const res = await fetch('/api/export-windows-project');
      if (!res.ok) throw new Error('Download failed');
      const blob = await res.blob();
      const url = URL.createObjectURL(blob);
      const a = document.createElement('a');
      a.href = url;
      a.download = 'MIDI-Director-Windows-Build-Kit.zip';
      a.click();
      URL.revokeObjectURL(url);
    } catch {
      // fallback direct navigation
      window.location.href = '/api/export-windows-project';
    } finally {
      setDownloadingZip(false);
    }
  };

  const regScript = generateWindowsRegistryScript(
    winConfig.launchMinimizedToTray,
    winConfig.highPriorityMidiThread
  );

  const handleDownloadReg = () => {
    const blob = new Blob([regScript], { type: 'text/plain;charset=utf-8' });
    const url = URL.createObjectURL(blob);
    const a = document.createElement('a');
    a.href = url;
    a.download = 'midi-director-windows-startup.reg';
    a.click();
    URL.revokeObjectURL(url);
  };

  const handleCopyReg = async () => {
    try {
      await navigator.clipboard.writeText(regScript);
      setCopiedReg(true);
      window.setTimeout(() => setCopiedReg(false), 2000);
    } catch {
      // ignore clipboard errors in restricted frames
    }
  };

  const handleFileChange = (e: React.ChangeEvent<HTMLInputElement>) => {
    const file = e.target.files?.[0];
    if (!file) return;
    const reader = new FileReader();
    reader.onload = () => {
      if (typeof reader.result === 'string') {
        onImportShowJson(reader.result);
      }
    };
    reader.readAsText(file);
    e.target.value = '';
  };

  const toggleSetting = (key: keyof WindowsSystemConfig) => {
    onUpdateWinConfig((prev) => ({
      ...prev,
      [key]: !prev[key],
    }));
  };

  return (
    <div className="space-y-8">
      <div className="flex flex-col gap-3 sm:flex-row sm:items-end sm:justify-between">
        <div>
          <h1 className="font-display text-2xl font-semibold tracking-tight text-slate-50">
            Windows Startup, Tray Footprint &amp; Booth Deployment
          </h1>
          <p className="mt-1 text-sm text-slate-400 max-w-2xl">
            Engineered to run silently in the Windows system tray with near-zero CPU and RAM overhead
            so your presentation, audio, and lighting software get every ounce of hardware headroom.
          </p>
        </div>

        <div className="flex flex-wrap items-center gap-2">
          <button
            type="button"
            onClick={onExportShowJson}
            className="inline-flex items-center gap-1.5 rounded-lg bg-cyan-500 px-3.5 py-2 text-xs font-semibold text-slate-950 hover:bg-cyan-400 transition-colors whitespace-nowrap shrink-0"
          >
            <FolderDown className="h-3.5 w-3.5" />
            <span>Export Show File</span>
          </button>

          <button
            type="button"
            onClick={() => fileInputRef.current?.click()}
            className="inline-flex items-center gap-1.5 rounded-lg border border-slate-700 bg-surface px-3.5 py-2 text-xs font-medium text-slate-200 hover:border-cyan-500/60 hover:text-cyan-300 transition-colors whitespace-nowrap shrink-0"
          >
            <FolderUp className="h-3.5 w-3.5" />
            <span>Import Show File</span>
          </button>
          <input
            ref={fileInputRef}
            type="file"
            accept=".json,.mididirector.json"
            onChange={handleFileChange}
            className="hidden"
          />
        </div>
      </div>

      {cloudSecurityNode}

      {/* Built-In Desktop Auto-Updater (electron-updater) */}
      <AutoUpdateSettingsCard />

      {/* Native Windows WinMM Virtual MIDI Driver (teVirtualMIDI) — Real Un-Mocked Status */}
      <section className="rounded-xl border border-slate-800 bg-surface p-6 space-y-4">
        <div className="flex flex-col gap-3 sm:flex-row sm:items-center sm:justify-between border-b border-slate-800 pb-4">
          <div className="flex items-start gap-3">
            <Cable className="h-5 w-5 text-cyan-400 shrink-0 mt-0.5" />
            <div>
              <div className="flex flex-wrap items-center gap-2">
                <h2 className="font-display text-base font-semibold text-slate-50">
                  Native Windows Virtual MIDI Driver (WinMM / teVirtualMIDI64.dll)
                </h2>
                {virtualDriverInfo?.virtualDriverStatus === 'active' &&
                virtualDriverInfo?.winmmVerification?.allVerified ? (
                  <span className="inline-flex items-center gap-1 rounded-md border border-emerald-500/40 bg-emerald-500/15 px-2 py-0.5 font-mono text-[11px] font-semibold text-emerald-300">
                    <CheckCircle2 className="h-3 w-3" />
                    ACTIVE (VERIFIED IN WINDOWS WINMM)
                  </span>
                ) : virtualDriverInfo?.virtualDriverStatus === 'handle_null' ? (
                  <span className="inline-flex items-center gap-1 rounded-md border border-rose-500/50 bg-rose-500/15 px-2 py-0.5 font-mono text-[11px] font-semibold text-rose-300">
                    <AlertTriangle className="h-3 w-3" />
                    FAILED TO SPAWN NATIVE PORT (HANDLE NULL)
                  </span>
                ) : virtualDriverInfo?.virtualDriverStatus === 'unverified_winmm' ? (
                  <span className="inline-flex items-center gap-1 rounded-md border border-amber-500/50 bg-amber-500/15 px-2 py-0.5 font-mono text-[11px] font-semibold text-amber-300">
                    <AlertTriangle className="h-3 w-3" />
                    NOT VERIFIED IN WINDOWS WINMM
                  </span>
                ) : virtualDriverInfo?.virtualDriverStatus === 'driver_not_installed' ? (
                  <span className="inline-flex items-center gap-1 rounded-md border border-rose-500/40 bg-rose-500/15 px-2 py-0.5 font-mono text-[11px] font-semibold text-rose-300">
                    <AlertTriangle className="h-3 w-3" />
                    DLL LOAD / FFI ERROR · FALLBACK
                  </span>
                ) : (
                  <span className="inline-flex items-center gap-1 rounded-md border border-slate-700 bg-well px-2 py-0.5 font-mono text-[11px] font-semibold text-slate-300">
                    <AlertTriangle className="h-3 w-3 text-amber-400" />
                    {virtualDriverInfo?.statusLabel?.toUpperCase() || 'MISSING DLL · LOOPMIDI / JZZ FALLBACK'}
                  </span>
                )}
              </div>
              <p className="mt-1 text-xs text-slate-400 max-w-2xl">
                Calls{' '}
                <span className="font-mono text-slate-200">virtualMIDICreatePortEx2</span> in{' '}
                <span className="font-mono text-slate-200">teVirtualMIDI64.dll</span> via koffi and
                verifies both <span className="font-mono text-slate-200">Midi Director Out</span>{' '}
                and <span className="font-mono text-slate-200">Midi Director In</span> inside
                Windows&apos; real WinMM list via{' '}
                <span className="font-mono text-slate-200">JZZ().info()</span>.
              </p>
            </div>
          </div>

          <button
            type="button"
            disabled={refreshingDriverStatus}
            onClick={() => void loadVirtualDriverStatus()}
            className="inline-flex items-center gap-1.5 rounded-lg border border-slate-700 bg-well px-3 py-2 text-xs font-medium text-slate-300 hover:border-cyan-500/60 hover:text-cyan-300 transition-colors whitespace-nowrap shrink-0 disabled:opacity-60"
          >
            <RefreshCw className={`h-3.5 w-3.5 ${refreshingDriverStatus ? 'animate-spin' : ''}`} />
            <span>Re-Verify WinMM</span>
          </button>
        </div>

        {/* Exact Native Handle & WinMM Verification Readout (zero hardcoded/simulated fallback ports) */}
        {virtualDriverInfo?.portDiagnostics && virtualDriverInfo.portDiagnostics.length > 0 && (
          <div className="grid grid-cols-1 md:grid-cols-2 gap-3 text-xs">
            {virtualDriverInfo.portDiagnostics.map((diag) => {
              const verifiedOk = diag.created && diag.handleStatus === 'NON-NULL' && diag.winmmVerified;
              return (
                <div
                  key={diag.id}
                  className={`rounded-lg border p-3.5 flex items-start justify-between gap-3 ${
                    verifiedOk
                      ? 'border-emerald-500/35 bg-emerald-500/5'
                      : diag.handleStatus === 'NULL'
                      ? 'border-rose-500/40 bg-rose-500/10'
                      : 'border-amber-500/35 bg-amber-500/10'
                  }`}
                >
                  <div className="space-y-1 min-w-0">
                    <p
                      className={`font-mono text-xs font-semibold truncate ${
                        verifiedOk
                          ? 'text-emerald-200'
                          : diag.handleStatus === 'NULL'
                          ? 'text-rose-200'
                          : 'text-amber-200'
                      }`}
                    >
                      {diag.name}
                    </p>
                    <p className="text-[11px] text-slate-300 leading-relaxed">{diag.detail}</p>
                    {diag.handleHex && (
                      <p className="font-mono text-[10px] text-slate-400">
                        Handle: {diag.handleHex} · WinMM:{' '}
                        {diag.winmmVerified ? 'VERIFIED' : 'NOT FOUND'}
                      </p>
                    )}
                  </div>
                  <span
                    className={`font-mono text-[10px] font-semibold uppercase px-1.5 py-0.5 rounded border shrink-0 ${
                      verifiedOk
                        ? 'border-emerald-500/40 bg-emerald-500/15 text-emerald-300'
                        : diag.handleStatus === 'NULL'
                        ? 'border-rose-500/40 bg-rose-500/15 text-rose-300'
                        : 'border-amber-500/40 bg-amber-500/15 text-amber-300'
                    }`}
                  >
                    {verifiedOk ? 'WINMM OK' : diag.handleStatus}
                  </span>
                </div>
              );
            })}
          </div>
        )}

        {/* Exact Error / Failure Diagnostics Box (shown whenever not verified active) */}
        {virtualDriverInfo &&
          !(
            virtualDriverInfo.virtualDriverStatus === 'active' &&
            virtualDriverInfo.winmmVerification?.allVerified
          ) && (
            <div
              className={`rounded-lg border p-4 text-xs space-y-2 ${
                virtualDriverInfo.virtualDriverStatus === 'handle_null' ||
                virtualDriverInfo.virtualDriverStatus === 'driver_not_installed'
                  ? 'border-rose-500/40 bg-rose-500/10'
                  : 'border-amber-500/35 bg-amber-500/10'
              }`}
            >
              <p
                className={`font-semibold ${
                  virtualDriverInfo.virtualDriverStatus === 'handle_null' ||
                  virtualDriverInfo.virtualDriverStatus === 'driver_not_installed'
                    ? 'text-rose-200'
                    : 'text-amber-200'
                }`}
              >
                {virtualDriverInfo.statusLabel || 'Native Virtual MIDI Driver Not Active'}
              </p>
              {virtualDriverInfo.lastError && (
                <p className="font-mono text-[11px] leading-relaxed text-slate-100 break-all bg-black/30 rounded px-2.5 py-1.5 border border-slate-800">
                  {virtualDriverInfo.lastError}
                </p>
              )}
              {virtualDriverInfo.fallbackNote && (
                <p className="text-[11px] leading-relaxed text-slate-300">
                  {virtualDriverInfo.fallbackNote}
                </p>
              )}
            </div>
          )}

        {/* Live JZZ().info() WinMM Port List & Tested DLL Paths */}
        <div className="rounded-lg border border-slate-800 bg-canvas p-3.5 space-y-2 text-[11px] font-mono text-slate-400">
          <div className="flex flex-wrap items-center justify-between gap-2">
            <span>
              Status:{' '}
              <strong className="text-slate-200">
                {virtualDriverInfo?.statusLabel || virtualDriverInfo?.virtualDriverStatus || 'checking...'}
              </strong>
              {virtualDriverInfo?.driverVersion ? ` · DLL v${virtualDriverInfo.driverVersion}` : ''}
            </span>
            <span className="truncate max-w-full">
              DLL Loaded:{' '}
              <strong className="text-slate-200">
                {virtualDriverInfo?.dllPath || 'None'}
              </strong>
            </span>
          </div>

          {virtualDriverInfo?.testedPaths && virtualDriverInfo.testedPaths.length > 0 && (
            <div className="border-t border-slate-800/80 pt-2 space-y-1">
              <p className="text-[10px] uppercase tracking-wider text-slate-500">
                Tested teVirtualMIDI64.dll Paths
              </p>
              {virtualDriverInfo.testedPaths.map((tp) => (
                <div key={tp.path} className="flex items-center justify-between gap-2 text-[11px]">
                  <span className="truncate text-slate-300">{tp.path}</span>
                  <span className={tp.exists ? 'text-emerald-400 shrink-0' : 'text-slate-500 shrink-0'}>
                    {tp.exists ? 'FOUND' : 'MISSING'}
                  </span>
                </div>
              ))}
            </div>
          )}

          {virtualDriverInfo?.winmmVerification?.checked && (
            <div className="border-t border-slate-800/80 pt-2 space-y-1">
              <p className="text-[10px] uppercase tracking-wider text-slate-500">
                JZZ().info() Real Windows WinMM Scan (Engine: {virtualDriverInfo.winmmVerification.jzzEngine})
              </p>
              <p className="text-slate-300 break-words">
                Inputs ({virtualDriverInfo.winmmVerification.foundInputs.length}):{' '}
                {virtualDriverInfo.winmmVerification.foundInputs.length > 0
                  ? virtualDriverInfo.winmmVerification.foundInputs.join(', ')
                  : 'None detected'}
              </p>
              <p className="text-slate-300 break-words">
                Outputs ({virtualDriverInfo.winmmVerification.foundOutputs.length}):{' '}
                {virtualDriverInfo.winmmVerification.foundOutputs.length > 0
                  ? virtualDriverInfo.winmmVerification.foundOutputs.join(', ')
                  : 'None detected'}
              </p>
            </div>
          )}
        </div>
      </section>

      {/* Zero-Terminal Standard Windows Desktop App & Offline Booth Storage */}
      <section className="rounded-xl border border-cyan-500/40 bg-surface p-6 space-y-5">
        <div className="flex flex-col gap-3 lg:flex-row lg:items-center lg:justify-between border-b border-slate-800 pb-4">
          <div className="flex items-start gap-3">
            <FileArchive className="h-5 w-5 text-cyan-400 shrink-0 mt-0.5" />
            <div>
              <h2 className="font-display text-base font-semibold text-slate-50">
                Standard Windows Installer &amp; Zero-Terminal Booth Architecture
              </h2>
              <p className="mt-0.5 text-xs text-slate-400 max-w-2xl">
                Distributed as a single, familiar Windows wizard (
                <span className="font-mono text-slate-200">Midi Director Setup.exe</span>) with
                Desktop &amp; Start Menu shortcuts, a standard Windows uninstaller, and zero
                command-line or PowerShell popups during install, launch, or live shows.
              </p>
            </div>
          </div>

          <button
            type="button"
            onClick={() => setShowDeveloperTools((v) => !v)}
            className="inline-flex items-center gap-1.5 rounded-lg border border-slate-700 bg-well px-3 py-2 text-xs font-medium text-slate-300 hover:border-cyan-500/60 hover:text-cyan-300 transition-colors whitespace-nowrap shrink-0"
          >
            <span>Developer Packaging Kit</span>
            {showDeveloperTools ? (
              <ChevronUp className="h-3.5 w-3.5" />
            ) : (
              <ChevronDown className="h-3.5 w-3.5" />
            )}
          </button>
        </div>

        <div className="grid grid-cols-1 lg:grid-cols-12 gap-5 items-start">
          <div className="lg:col-span-7 space-y-3">
            <div className="grid grid-cols-1 sm:grid-cols-2 gap-3 text-xs">
              <div className="rounded-lg border border-slate-800 bg-well p-3.5 space-y-1">
                <p className="font-semibold text-slate-100 flex items-center gap-1.5">
                  <CheckCircle2 className="h-3.5 w-3.5 text-emerald-400 shrink-0" />
                  <span>Standard Windows Setup Wizard</span>
                </p>
                <p className="text-[11px] text-slate-400 leading-relaxed">
                  Double-click <span className="font-mono text-slate-200">Midi Director Setup.exe</span>{' '}
                  to choose your install folder and create Desktop + Start Menu shortcuts cleanly.
                </p>
              </div>
              <div className="rounded-lg border border-slate-800 bg-well p-3.5 space-y-1">
                <p className="font-semibold text-slate-100 flex items-center gap-1.5">
                  <CheckCircle2 className="h-3.5 w-3.5 text-emerald-400 shrink-0" />
                  <span>Native Windows Uninstaller</span>
                </p>
                <p className="text-[11px] text-slate-400 leading-relaxed">
                  Registered in <strong className="text-slate-200">Settings &rarr; Apps &rarr; Installed Apps</strong>{' '}
                  and Start Menu, while safely preserving your saved presets.
                </p>
              </div>
            </div>

            {/* Native Electron Engine, Local Wi-Fi 0.0.0.0 Server & Firewall Note */}
            <div className="rounded-lg border border-amber-500/35 bg-amber-500/10 p-3.5 text-xs space-y-1">
              <p className="font-semibold text-amber-200 flex items-center gap-1.5">
                <Shield className="h-3.5 w-3.5 text-amber-400 shrink-0" />
                <span>Native Main-Process Engine, Port 8080 Wi-Fi Server &amp; Firewall Note</span>
              </p>
              <p className="text-[11px] leading-relaxed text-slate-300">
                Runs native USB/DIN/loopback MIDI, zero-config Bonjour Wi-Fi rtpMIDI, and OSC UDP
                triggers inside the desktop app with zero browser permission popups and zero hidden
                script windows. On first launch, check{' '}
                <strong className="text-slate-100">Private networks</strong> and click{' '}
                <strong className="text-slate-100">Allow access</strong> in{' '}
                <strong className="text-slate-100">Windows Defender Firewall</strong> so stage
                tablets and Android devices can connect over booth Wi-Fi.
              </p>
            </div>
          </div>

          {/* Live Offline-First Local JSON Cache & Desktop MIDI Driver Card */}
          <div className="lg:col-span-5 space-y-3">
            <div className="rounded-lg border border-slate-800 bg-well p-4 space-y-2 text-xs">
              <div className="flex items-center justify-between">
                <span className="font-semibold text-slate-200 flex items-center gap-1.5">
                  {liveTelemetry.isOnline ? (
                    <Wifi className="h-3.5 w-3.5 text-emerald-400" />
                  ) : (
                    <WifiOff className="h-3.5 w-3.5 text-amber-400" />
                  )}
                  Offline-First Local JSON Cache
                </span>
                <span
                  className={`font-mono text-[11px] ${
                    liveTelemetry.isOnline ? 'text-emerald-400' : 'text-amber-300'
                  }`}
                >
                  {liveTelemetry.isOnline
                    ? liveTelemetry.pendingCloudSync
                      ? 'Syncing...'
                      : 'Disk + Cloud OK'
                    : '100% Offline Active'}
                </span>
              </div>
              <p className="text-[11px] text-slate-400 font-mono truncate">
                Cache: {liveTelemetry.offlineCachePath}
              </p>
              <p className="text-[11px] text-slate-400">
                Desktop MIDI Engine:{' '}
                <strong className="font-mono text-slate-200">{liveTelemetry.backendDriver}</strong> ·{' '}
                {liveTelemetry.nativeEndpointsCount} native port(s) ·{' '}
                {liveTelemetry.silentReconnectCount} silent reconnect(s)
              </p>
            </div>

            {showDeveloperTools && (
              <div className="rounded-lg border border-slate-800 bg-canvas p-4 space-y-2.5 text-xs">
                <p className="font-semibold text-slate-200">
                  Developer / Integrator Source Export
                </p>
                <p className="text-[11px] text-slate-400 leading-relaxed">
                  For developers compiling fresh installers from source: export the build kit ZIP
                  and run <span className="font-mono text-cyan-300">BUILD-WINDOWS-APP.bat</span>{' '}
                  (excluded from the final end-user <span className="font-mono">Setup.exe</span>).
                </p>
                <button
                  type="button"
                  disabled={downloadingZip}
                  onClick={handleDownloadWindowsKit}
                  className="inline-flex items-center justify-center gap-2 rounded-lg bg-cyan-500 px-3.5 py-2 text-xs font-semibold text-slate-950 hover:bg-cyan-400 transition-colors whitespace-nowrap disabled:opacity-60"
                >
                  <Download className="h-3.5 w-3.5" />
                  <span>
                    {downloadingZip ? 'Packing Source ZIP...' : 'Export Developer Source Kit (.zip)'}
                  </span>
                </button>
              </div>
            )}
          </div>
        </div>
      </section>

      {/* Windows Service & Startup Configuration + Lightweight Footprint Visual */}
      <div className="grid grid-cols-1 lg:grid-cols-12 gap-6 items-stretch">
        <section className="lg:col-span-7 rounded-xl border border-slate-800 bg-surface p-6 space-y-5">
          <div className="flex items-center justify-between border-b border-slate-800 pb-3.5">
            <div className="flex items-center gap-2">
              <Monitor className="h-4 w-4 text-cyan-400" />
              <h2 className="font-display text-base font-semibold text-slate-100">
                Windows 11 / 10 Startup &amp; Silent Tray Behavior
              </h2>
            </div>
            <span className="font-mono text-xs tabular-nums text-emerald-400">
              {liveTelemetry.avgMeasuredLatencyMs !== null
                ? `${liveTelemetry.avgMeasuredLatencyMs.toFixed(2)} ms live`
                : 'Tray Ready'}
            </span>
          </div>

          <div className="divide-y divide-slate-800/70">
            {(
              [
                {
                  key: 'launchMinimizedAutoLoadLast' as const,
                  title: 'Launch minimized on startup and auto-load last active profile',
                  desc: 'Starts directly in the Windows System Tray on PC boot and immediately restores your last active MIDI profile from local offline JSON cache with zero operator clicks.',
                },
                {
                  key: 'startWithWindows' as const,
                  title: 'Launch MIDI Director automatically on Windows startup',
                  desc: 'Registers in HKCU\\Software\\Microsoft\\Windows\\CurrentVersion\\Run so booth PCs boot show-ready with zero operator clicks.',
                },
                {
                  key: 'launchMinimizedToTray' as const,
                  title: 'Start silently minimized in the Windows System Tray',
                  desc: 'Runs invisibly in the taskbar notification corner without stealing focus from WorshipTools Presenter, ProPresenter, or lighting apps.',
                },
                {
                  key: 'runAsBackgroundService' as const,
                  title: 'Keep routing engine alive when console window closes',
                  desc: 'Closing the UI hides to the Windows System Tray while preserving 100% of loopback cables, USB/DIN ports, and Wi-Fi rtpMIDI peers.',
                },
                {
                  key: 'ultraLightLegacyMode' as const,
                  title: 'Ultra-Light Legacy PC Mode (20-Year-Old Hardware)',
                  desc: 'Disables GPU blur filters, drop shadows, and UI animations so MIDI Director runs smoothly on older Pentium / Core 2 Duo booth computers with 0% idle CPU.',
                },
                {
                  key: 'highPriorityMidiThread' as const,
                  title: 'Windows MMCSS Real-Time MIDI Thread Priority',
                  desc: 'Prevents video renders or Windows Update background tasks from introducing jitter into lighting or timecode cues.',
                },
                {
                  key: 'autoReconnectPeers' as const,
                  title: 'Auto-reconnect Wi-Fi iPads & rtpMIDI peers on roam',
                  desc: 'Automatically restores Prime iPad and lighting tablet sessions if a stage device wakes from sleep or switches access points.',
                },
                {
                  key: 'autoMuteLoopbackStorm' as const,
                  title: 'Automatic Loopback Storm Circuit Breaker',
                  desc: 'Instantly mutes accidental feedback cycles above threshold so mispatched cables never freeze Windows.',
                },
              ] as const
            ).map((item) => {
              const checked = Boolean(winConfig[item.key]);
              return (
                <div
                  key={item.key}
                  className="flex items-start justify-between gap-4 py-3.5 first:pt-1 last:pb-0"
                >
                  <div>
                    <p className="text-sm font-medium text-slate-100">{item.title}</p>
                    <p className="mt-0.5 text-xs text-slate-400 leading-relaxed">{item.desc}</p>
                  </div>
                  <button
                    type="button"
                    role="switch"
                    aria-checked={checked}
                    aria-label={item.title}
                    onClick={() => toggleSetting(item.key)}
                    className={`relative mt-0.5 inline-flex h-6 w-11 shrink-0 items-center rounded-full border transition-colors ${
                      checked
                        ? 'border-cyan-400 bg-cyan-500'
                        : 'border-slate-700 bg-slate-700/70'
                    }`}
                  >
                    <span
                      className={`inline-block h-4 w-4 rounded-full bg-white transition-transform ${
                        checked ? 'translate-x-5.5' : 'translate-x-1'
                      }`}
                    />
                  </button>
                </div>
              );
            })}
          </div>
        </section>

        {/* Right Column: Windows System Tray Visual + Ready-to-Run Registry Script */}
        <section className="lg:col-span-5 flex flex-col gap-5">
          <div className="rounded-xl border border-slate-800 bg-surface overflow-hidden">
            <div className="relative aspect-video w-full bg-canvas overflow-hidden">
              {!imgErrors.tray ? (
                <img
                  src={IMG_WIN_TRAY}
                  alt="Windows 11 desktop taskbar showing MIDI Director minimalist system tray widget with 0.1% CPU and 12 MB RAM footprint"
                  referrerPolicy="no-referrer"
                  onError={() => setImgErrors((p) => ({ ...p, tray: true }))}
                  className="h-full w-full object-cover"
                />
              ) : (
                <div className="flex h-full w-full flex-col items-center justify-center bg-gradient-to-br from-slate-900 to-canvas p-6 text-center">
                  <Cpu className="h-8 w-8 text-cyan-400 mb-2" />
                  <p className="font-mono text-sm text-slate-200">0.1% CPU · 12 MB RAM</p>
                </div>
              )}
              <div className="absolute inset-x-0 bottom-0 bg-gradient-to-t from-black/85 via-black/45 to-transparent p-4">
                <p className="text-xs font-semibold text-slate-100">
                  Zero-Footprint System Tray Daemon
                </p>
                <p className="text-[11px] font-mono tabular-nums text-slate-300 mt-0.5">
                  {activePortsCount} Ports · {activeRoutesCount} Routes Active · Silent Background Mode
                </p>
              </div>
            </div>
          </div>

          <div className="flex-1 flex flex-col justify-between rounded-xl border border-slate-800 bg-surface p-5 space-y-3">
            <div className="flex items-center justify-between">
              <div className="flex items-center gap-2">
                <FileCode2 className="h-4 w-4 text-cyan-400" />
                <h3 className="font-display text-sm font-semibold text-slate-100">
                  Windows Startup Registry File (.reg)
                </h3>
              </div>
              <div className="flex items-center gap-1.5">
                <button
                  type="button"
                  onClick={handleCopyReg}
                  className="inline-flex items-center gap-1 rounded-md border border-slate-700 bg-canvas px-2.5 py-1 text-xs text-slate-300 hover:border-cyan-500/60 hover:text-cyan-300 transition-colors whitespace-nowrap shrink-0"
                >
                  {copiedReg ? <Check className="h-3 w-3 text-emerald-400" /> : <Copy className="h-3 w-3" />}
                  <span>{copiedReg ? 'Copied' : 'Copy'}</span>
                </button>
                <button
                  type="button"
                  onClick={handleDownloadReg}
                  className="inline-flex items-center gap-1 rounded-md bg-cyan-500 px-2.5 py-1 text-xs font-semibold text-slate-950 hover:bg-cyan-400 transition-colors whitespace-nowrap shrink-0"
                >
                  <Download className="h-3 w-3" />
                  <span>Download .reg</span>
                </button>
              </div>
            </div>

            <pre className="max-h-44 overflow-auto rounded-lg border border-slate-800 bg-canvas p-3 font-mono text-[11px] leading-relaxed text-cyan-200/90">
              {regScript}
            </pre>
          </div>
        </section>
      </div>

      {/* Booth Theme Studio */}
      <section className="rounded-xl border border-slate-800 bg-surface p-6 space-y-4">
        <div className="flex flex-col gap-1 sm:flex-row sm:items-center sm:justify-between border-b border-slate-800 pb-3.5">
          <div className="flex items-center gap-2">
            <Palette className="h-4 w-4 text-cyan-400 shrink-0" />
            <h2 className="font-display text-base font-semibold text-slate-100">
              Console Themes &amp; Booth Presets
            </h2>
          </div>
          <span className="text-xs text-slate-400">
            Zero-CPU CSS tokens · Auto-syncs single-color logo &amp; favicon
          </span>
        </div>

        <div className="grid grid-cols-1 sm:grid-cols-2 lg:grid-cols-4 gap-3">
          {APP_THEMES.map((theme) => {
            const isActive = theme.id === activeThemeId;
            return (
              <button
                key={theme.id}
                type="button"
                onClick={() => onSelectTheme(theme.id)}
                className={`flex flex-col justify-between rounded-xl border p-3.5 text-left transition-colors ${
                  isActive
                    ? 'border-cyan-500 bg-cyan-500/10'
                    : 'border-slate-800 bg-well hover:border-slate-700'
                }`}
              >
                <div className="flex items-start justify-between gap-2 w-full">
                  <div className="min-w-0">
                    <p className="text-[11px] font-medium text-slate-400 truncate">
                      {theme.niche}
                    </p>
                    <p className="mt-0.5 font-display text-sm font-semibold text-slate-100 truncate">
                      {theme.name}
                    </p>
                  </div>
                  <div className="flex items-center gap-1 shrink-0 pt-0.5">
                    <span
                      className="h-3.5 w-3.5 rounded-xs border border-slate-500/35"
                      style={{ backgroundColor: theme.swatches.canvas }}
                    />
                    <span
                      className="h-3.5 w-3.5 rounded-xs border border-slate-500/35"
                      style={{ backgroundColor: theme.swatches.surface }}
                    />
                    <span
                      className="h-3.5 w-3.5 rounded-xs border border-slate-500/35"
                      style={{ backgroundColor: theme.swatches.accent }}
                    />
                  </div>
                </div>

                <p className="mt-2 text-xs leading-relaxed text-slate-400">
                  {theme.tagline}
                </p>

                <div className="mt-3 flex items-center justify-between pt-2 border-t border-slate-800/70 w-full">
                  <span className="font-mono text-[11px] text-slate-500">
                    {theme.mode === 'light' ? 'Light' : 'Dark'} · {theme.swatches.accent}
                  </span>
                  {isActive && (
                    <span className="inline-flex items-center gap-1 text-[11px] font-semibold text-cyan-400">
                      <Check className="h-3 w-3" />
                      Active
                    </span>
                  )}
                </div>
              </button>
            );
          })}
        </div>
      </section>

      {/* Booth Signal Topology & Production Reference Section */}
      <section className="grid grid-cols-1 lg:grid-cols-2 gap-6 items-stretch">
        <div className="rounded-xl border border-slate-800 bg-surface overflow-hidden flex flex-col">
          <div className="relative aspect-video w-full bg-canvas overflow-hidden">
            {!imgErrors.topology ? (
              <img
                src={IMG_TOPOLOGY}
                alt="Isometric technical diagram of MIDI Director local loopback and Wi-Fi rtpMIDI pathways linking digital mixer, presentation PC, DMX lighting console, and iPad"
                referrerPolicy="no-referrer"
                onError={() => setImgErrors((p) => ({ ...p, topology: true }))}
                className="h-full w-full object-cover"
              />
            ) : (
              <div className="flex h-full w-full items-center justify-center bg-slate-900">
                <HardDrive className="h-8 w-8 text-cyan-400" />
              </div>
            )}
          </div>
          <div className="p-5 flex-1 flex flex-col justify-between">
            <div>
              <h2 className="font-display text-base font-semibold text-slate-100">
                Unified Local Loopback + Wi-Fi rtpMIDI Signal Architecture
              </h2>
              <p className="mt-1.5 text-xs leading-relaxed text-slate-400">
                Receive MIDI notes from Prime by WorshipTools on an iPad over Wi-Fi and from
                Presenter by WorshipTools on the same Windows PC simultaneously. MIDI Director merges
                both feeds cleanly into your local DMX lighting software and relays cues right back
                out over Wi-Fi to consoles or backup machines with zero artificial limits.
              </p>
            </div>
            <p className="mt-4 text-xs text-slate-500">
              Replaces loopMIDI · rtpMIDI · MIDI-OX in one lightweight native workflow
            </p>
          </div>
        </div>

        <div className="rounded-xl border border-slate-800 bg-surface overflow-hidden flex flex-col">
          <div className="relative aspect-video w-full bg-canvas overflow-hidden">
            {!imgErrors.hero ? (
              <img
                src={IMG_FOH_HERO}
                alt="Front-of-house church and theater production control booth at night with digital mixing console and dual routing monitors"
                referrerPolicy="no-referrer"
                onError={() => setImgErrors((p) => ({ ...p, hero: true }))}
                className="h-full w-full object-cover"
              />
            ) : (
              <div className="flex h-full w-full items-center justify-center bg-slate-900">
                <Shield className="h-8 w-8 text-cyan-400" />
              </div>
            )}
          </div>
          <div className="p-5 flex-1 flex flex-col justify-between">
            <div>
              <h2 className="font-display text-base font-semibold text-slate-100">
                Built for Volunteer Operators &amp; Veteran Technical Directors
              </h2>
              <p className="mt-1.5 text-xs leading-relaxed text-slate-400">
                Use Simple Setup mode during volunteer onboarding so anyone can connect an iPad or
                presentation app to lights in seconds. Switch to Pro Matrix when commissioning FOH
                consoles, MSC theater cues, channel remapping, or Show Lock protection during live
                broadcasts.
              </p>
            </div>
            <p className="mt-4 text-xs text-slate-500">
              Show Lock · One-Click MIDI Panic (CC 123/120) · Portable JSON Show Files
            </p>
          </div>
        </div>
      </section>
    </div>
  );
};
