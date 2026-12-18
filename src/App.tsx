/**
 * @license
 * SPDX-License-Identifier: Apache-2.0
 */

import React, { useCallback, useEffect, useMemo, useState } from 'react';
import {
  Activity,
  AlertOctagon,
  Briefcase,
  Cable,
  CheckCircle2,
  Cloud,
  Grid2x2,
  HelpCircle,
  KeyRound,
  Lock,
  LogOut,
  Menu,
  Monitor,
  Network,
  Palette,
  Play,
  Plus,
  ShieldAlert,
  ShieldCheck,
  SlidersHorizontal,
  Smartphone,
  Trash2,
  Unlock,
  Wifi,
  X,
  XCircle,
} from 'lucide-react';
import { ConsoleView, HostStateSnapshot, RemoteCommandPayload, RemoteUiRole } from './types/midi';
import { useMidiDirector } from './hooks/useMidiDirector';
import { useCloudAccount } from './hooks/useCloudAccount';
import { useRemoteHostBridge } from './hooks/useRemoteBridge';
import { APP_THEMES } from './data/themes';
import { PatchbayView } from './components/PatchbayView';
import { ConnectionManagerView } from './components/ConnectionManagerView';
import { LoopbackView } from './components/LoopbackView';
import { RtpMidiView } from './components/RtpMidiView';
import { TransformsView } from './components/TransformsView';
import { MonitorView } from './components/MonitorView';
import { ClientPresetsView } from './components/ClientPresetsView';
import { MobileHubView } from './components/MobileHubView';
import { MobileCompanionApp } from './components/MobileCompanionApp';
import { WindowsBoothView } from './components/WindowsBoothView';
import { HelpView } from './components/HelpView';
import { BrandLogo } from './components/BrandLogo';
import { ThemePickerModal } from './components/ThemePickerModal';
import { StarterTemplatesModal } from './components/StarterTemplatesModal';
import { QuickConnectWizardModal } from './components/QuickConnectWizardModal';
import { VirtualCableHelpModal } from './components/VirtualCableHelpModal';
import { HeaderUpdateButton } from './components/AutoUpdatePanel';
import { OfflineIndicator } from './components/PWAInstallButton';
import {
  AppLockScreen,
  CloudErrorBoundary,
  CloudSecurityPanel,
  LoginScreen,
  VerifyEmailScreen,
} from './components/AuthAndLockGate';
import { encodeMidiBytes } from './engine/midiCodec';

const STORAGE_KEY_BOOTH_MODE = 'midi_director_booth_mode_v1';
const SIMPLE_BOOTH_VIEWS: ConsoleView[] = ['patchbay', 'clients', 'mobile', 'windows', 'help'];

const NAV_ITEMS: { id: ConsoleView; label: string; icon: React.ComponentType<{ className?: string }> }[] = [
  { id: 'patchbay', label: 'Patchbay & Setup', icon: Grid2x2 },
  { id: 'connections', label: 'Connection Manager', icon: Network },
  { id: 'loopback', label: 'Local, DIN & USB', icon: Cable },
  { id: 'rtpmidi', label: 'Wi-Fi, BLE, Dante & NDI', icon: Wifi },
  { id: 'transforms', label: 'Cues & Translators', icon: SlidersHorizontal },
  { id: 'monitor', label: 'Live Monitor', icon: Activity },
  { id: 'clients', label: 'Client Presets', icon: Briefcase },
  { id: 'mobile', label: 'Mobile App & Remote', icon: Smartphone },
  { id: 'windows', label: 'Windows & Booth', icon: Monitor },
  { id: 'help', label: 'Help & AI Assistant', icon: HelpCircle },
];

export default function App() {
  return (
    <CloudErrorBoundary>
      <AppWorkspace />
    </CloudErrorBoundary>
  );
}

function AppWorkspace() {
  const initialParams = useMemo(() => {
    if (typeof window === 'undefined') {
      return { mobile: false, isMobileRoute: false, pair: '', role: 'stage' as RemoteUiRole };
    }
    const params = new URLSearchParams(window.location.search);
    const pathname = window.location.pathname.replace(/\/+$/, '') || '/';
    const isMobilePath = pathname === '/mobile';
    const isMobileQuery = params.get('mode') === 'mobile';
    const isStandalonePwa =
      window.matchMedia('(display-mode: standalone)').matches ||
      (window.navigator as unknown as { standalone?: boolean }).standalone === true;
    const isSmallTouchScreen =
      /iphone|ipad|ipod|android/i.test(window.navigator.userAgent) && isStandalonePwa;
    const rawRole = params.get('role');
    const role: RemoteUiRole = rawRole === 'foh' ? 'foh' : 'stage';
    const isMobileRoute = isMobileQuery || isMobilePath;
    return {
      mobile: isMobileRoute || isSmallTouchScreen,
      isMobileRoute,
      pair: params.get('pair') || '',
      role,
    };
  }, []);

  const [mobileAppMode, setMobileAppMode] = useState<boolean>(initialParams.mobile);
  const [boothMode, setBoothMode] = useState<'simple' | 'pro'>(() => {
    try {
      const saved = localStorage.getItem(STORAGE_KEY_BOOTH_MODE);
      return saved === 'pro' ? 'pro' : 'simple';
    } catch {
      return 'simple';
    }
  });
  const [activeView, setActiveView] = useState<ConsoleView>('patchbay');
  const [mobileMenuOpen, setMobileMenuOpen] = useState(false);
  const [saveModalOpen, setSaveModalOpen] = useState(false);
  const [themeModalOpen, setThemeModalOpen] = useState(false);
  const [templatesModalOpen, setTemplatesModalOpen] = useState(false);
  const [quickWizardOpen, setQuickWizardOpen] = useState(false);
  const [virtualCableHelpOpen, setVirtualCableHelpOpen] = useState(false);
  const [newShowName, setNewShowName] = useState('');
  const [newShowVenue, setNewShowVenue] = useState('');
  const [newShowBlank, setNewShowBlank] = useState(false);
  const [confirmDeleteProfileId, setConfirmDeleteProfileId] = useState<string | null>(null);
  const [approvalCode, setApprovalCode] = useState('');

  const handleSetBoothMode = useCallback((mode: 'simple' | 'pro') => {
    setBoothMode(mode);
    try {
      localStorage.setItem(STORAGE_KEY_BOOTH_MODE, mode);
    } catch {
      // ignore storage errors
    }
    if (mode === 'simple') {
      setActiveView((curr) => (SIMPLE_BOOTH_VIEWS.includes(curr) ? curr : 'patchbay'));
    }
  }, []);

  const cloud = useCloudAccount();

  const cloudSyncAdapter = useMemo(
    () => ({
      cloudReady: Boolean(cloud.user && cloud.user.emailVerified && cloud.account),
      cloudShowPresets: cloud.cloudShowPresets,
      cloudClientPresets: cloud.cloudClientPresets,
      cloudActiveProfileId: cloud.account?.activeProfileId,
      cloudActiveThemeId: cloud.account?.activeThemeId,
      onSaveShowPreset: cloud.saveShowPresetToCloud,
      onDeleteShowPreset: cloud.deleteShowPresetFromCloud,
      onSaveClientPreset: cloud.saveClientPresetToCloud,
      onDeleteClientPreset: cloud.deleteClientPresetFromCloud,
      onSyncPreferences: cloud.syncPreferencesToCloud,
    }),
    [
      cloud.user,
      cloud.account,
      cloud.cloudShowPresets,
      cloud.cloudClientPresets,
      cloud.saveShowPresetToCloud,
      cloud.deleteShowPresetFromCloud,
      cloud.saveClientPresetToCloud,
      cloud.deleteClientPresetFromCloud,
      cloud.syncPreferencesToCloud,
    ]
  );

  const director = useMidiDirector(cloudSyncAdapter);
  const { activeProfile } = director;
  const activeTheme =
    APP_THEMES.find((t) => t.id === director.activeThemeId) || APP_THEMES[0];

  // Lightweight state snapshot pushed in real time to approved mobile remotes
  const hostSnapshot: HostStateSnapshot = useMemo(
    () => ({
      hostName: director.winConfig.broadcastDeviceName || 'MIDI Director Booth PC',
      profileId: activeProfile.id,
      profileName: activeProfile.name,
      venue: activeProfile.venue,
      profiles: director.profiles.map((p) => ({ id: p.id, name: p.name, venue: p.venue })),
      showLocked: director.showLocked,
      ports: activeProfile.ports,
      routes: activeProfile.routes,
      macros: activeProfile.macros,
      recentLogs: director.logs.slice(0, 25),
    }),
    [
      activeProfile,
      director.logs,
      director.profiles,
      director.showLocked,
      director.winConfig.broadcastDeviceName,
    ]
  );

  // Execute verified remote commands approved by the local booth PC
  const handleRemoteCommand = useCallback(
    (deviceName: string, command: RemoteCommandPayload) => {
      if (command.action === 'fire_macro') {
        const macro = activeProfile.macros.find((m) => m.id === command.macroId);
        if (macro) {
          director.fireMacroCue(macro);
          director.notify(`${deviceName} fired "${macro.name}"`, 'success');
        }
      } else if (command.action === 'fire_test_cue') {
        director.dispatchMidiFromSource(
          command.sourceId,
          encodeMidiBytes('Note On', command.channel || 1, command.note ?? 60, 127),
          command.label || `Remote Cue from ${deviceName}`
        );
      } else if (command.action === 'diagnostic_ping') {
        director.runPreFlightDiagnostic();
      } else if (command.action === 'midi_panic') {
        director.triggerMidiPanic();
        director.notify(`${deviceName} triggered MIDI Panic`, 'danger');
      } else if (command.action === 'toggle_mute') {
        director.togglePortMute(command.portId);
      } else if (command.action === 'toggle_route') {
        director.toggleMatrixRoute(command.sourceId, command.destinationId);
      } else if (command.action === 'toggle_show_lock') {
        director.setShowLocked((v) => !v);
        director.notify(`${deviceName} toggled Show Lock`, 'warning');
      } else if (command.action === 'switch_profile') {
        if (director.profiles.some((p) => p.id === command.profileId)) {
          director.setActiveProfileId(command.profileId);
          director.notify(`${deviceName} switched active show profile`, 'info');
        }
      }
    },
    [activeProfile.macros, director]
  );

  const remoteHost = useRemoteHostBridge({
    enabled:
      !mobileAppMode &&
      Boolean(cloud.user) &&
      Boolean(cloud.user?.emailVerified) &&
      !cloud.isAppLocked,
    hostName: director.winConfig.broadcastDeviceName || 'MIDI Director Booth PC',
    ownerEmail: cloud.user?.email || '',
    snapshot: hostSnapshot,
    onRemoteCommand: handleRemoteCommand,
    onIncomingRequest: (req) => {
      setApprovalCode('');
      director.notify(
        `${req.deviceName} (${req.platform}) requested remote access — confirm 6-digit in-app code`,
        'warning'
      );
    },
  });

  useEffect(() => {
    if (remoteHost.pendingRequests.length === 0) {
      setApprovalCode('');
    }
  }, [remoteHost.pendingRequests.length]);

  // Display a friendly in-app notice if the user launches the shortcut while Midi Director is already running
  useEffect(() => {
    const api = typeof window !== 'undefined' ? window.midiDirectorAPI : undefined;
    if (!api?.onSecondInstance) return;
    const unsubscribe = api.onSecondInstance((payload) => {
      director.notify(
        payload?.message || 'Midi Director is already running — switched to your active window',
        'info'
      );
    });
    return () => {
      unsubscribe?.();
    };
  }, [director.notify]);

  const securityPanelCompact = cloud.user ? (
    <CloudSecurityPanel
      compact
      email={cloud.user.email || ''}
      account={cloud.account}
      cloudSyncing={cloud.cloudSyncing}
      showPresetsCount={director.profiles.length}
      clientPresetsCount={director.clientPackages.length}
      lockscreenSupported={cloud.lockscreenSupported}
      onSetLockPassword={cloud.setConsoleLockPassword}
      onDisableLockPassword={cloud.disableConsoleLockPassword}
      onToggleNativeLockscreen={cloud.toggleNativeLockscreen}
      onLockNow={cloud.lockAppNow}
      onSignOut={cloud.signOutAccount}
    />
  ) : undefined;

  // 0. Full-Screen Mobile Remote & Companion Mode:
  // Loads immediately over local Wi-Fi (?mode=mobile or /mobile) with ZERO Firebase login required on phones/iPads
  if (mobileAppMode) {
    if (cloud.user && cloud.isAppLocked) {
      return (
        <AppLockScreen
          email={cloud.user.email || ''}
          biometricEnabled={Boolean(cloud.account?.biometricEnabled)}
          lockscreenSupported={cloud.lockscreenSupported}
          isMobileMode
          onUnlockWithPassword={cloud.unlockWithPassword}
          onUnlockWithLockscreen={cloud.unlockWithDeviceLockscreen}
          onSignOut={cloud.signOutAccount}
        />
      );
    }

    return (
      <>
        <MobileCompanionApp
          initialMode={initialParams.pair || initialParams.isMobileRoute ? 'remote' : 'standalone'}
          initialRole={initialParams.role}
          initialPairingCode={initialParams.pair}
          onExitToDesktop={() => {
            setMobileAppMode(false);
            if (typeof window !== 'undefined') {
              const hasMobileUrl =
                window.location.search.includes('mode=mobile') ||
                window.location.pathname.replace(/\/+$/, '') === '/mobile';
              if (hasMobileUrl) {
                window.history.replaceState(null, '', '/');
              }
            }
          }}
          profiles={director.profiles}
          activeProfile={activeProfile}
          activeProfileId={director.activeProfileId}
          onSelectProfile={director.setActiveProfileId}
          showLocked={director.showLocked}
          onToggleShowLock={() => director.setShowLocked((v) => !v)}
          logs={director.logs}
          onClearLogs={director.clearLogs}
          activeThemeId={director.activeThemeId}
          onSelectTheme={director.selectTheme}
          clientPackages={director.clientPackages}
          onLoadClientPackage={director.loadClientPackage}
          onFireMacro={director.fireMacroCue}
          onFireSourceTest={director.dispatchMidiFromSource}
          onSendStandalonePadMidi={director.sendStandalonePadMidi}
          onFireSimultaneousMultiSource={director.dispatchSimultaneousMultiSource}
          onRunPreFlightDiagnostic={director.runPreFlightDiagnostic}
          onTriggerPanic={director.triggerMidiPanic}
          onToggleRoute={director.toggleMatrixRoute}
          onTogglePortMute={director.togglePortMute}
          onTogglePortConnected={director.togglePortConnected}
          onAddPort={director.addPort}
          onConnectWebMidi={() => director.rescanMidiDevices()}
          onConnectBluetooth={director.connectBluetoothMidi}
          liveTelemetry={director.liveTelemetry}
          appLockEnabled={Boolean(cloud.user && cloud.account?.appLockEnabled)}
          onLockNow={cloud.user ? cloud.lockAppNow : undefined}
          cloudSecurityNode={securityPanelCompact}
        />
        <OfflineIndicator />
      </>
    );
  }

  // 1. Auth Initialization Splash (Desktop Console)
  if (!cloud.authReady) {
    return (
      <div className="min-h-screen bg-canvas text-slate-100 flex items-center justify-center p-6">
        <div className="flex flex-col items-center gap-3 text-center">
          <BrandLogo />
          <p className="text-xs text-slate-400">Connecting cloud account &amp; booth presets...</p>
        </div>
      </div>
    );
  }

  // 2. Mandatory Email Account Login (Desktop Console)
  if (!cloud.user) {
    return (
      <LoginScreen
        isMobileMode={false}
        authError={cloud.authError}
        authBusy={cloud.authBusy}
        onClearError={cloud.clearAuthError}
        onSignInWithGoogle={cloud.signInWithGoogle}
        onSignInWithEmail={cloud.signInWithEmail}
        onSignUpWithEmail={cloud.signUpWithEmail}
        onSendPasswordReset={cloud.sendPasswordReset}
      />
    );
  }

  // 3. Email Verification Gate (for fresh Email/Password sign-ups)
  if (!cloud.user.emailVerified) {
    return (
      <VerifyEmailScreen
        email={cloud.user.email || ''}
        onResend={cloud.resendAuthVerificationEmail}
        onRefresh={cloud.refreshAuthUser}
        onSignOut={cloud.signOutAccount}
      />
    );
  }

  // 4. Desktop Password / Native Device Lockscreen Gate
  if (cloud.isAppLocked) {
    return (
      <AppLockScreen
        email={cloud.user.email || ''}
        biometricEnabled={Boolean(cloud.account?.biometricEnabled)}
        lockscreenSupported={cloud.lockscreenSupported}
        isMobileMode={false}
        onUnlockWithPassword={cloud.unlockWithPassword}
        onUnlockWithLockscreen={cloud.unlockWithDeviceLockscreen}
        onSignOut={cloud.signOutAccount}
      />
    );
  }

  const securityPanelDesktop = (
    <CloudSecurityPanel
      email={cloud.user.email || ''}
      account={cloud.account}
      cloudSyncing={cloud.cloudSyncing}
      showPresetsCount={director.profiles.length}
      clientPresetsCount={director.clientPackages.length}
      lockscreenSupported={cloud.lockscreenSupported}
      onSetLockPassword={cloud.setConsoleLockPassword}
      onDisableLockPassword={cloud.disableConsoleLockPassword}
      onToggleNativeLockscreen={cloud.toggleNativeLockscreen}
      onLockNow={cloud.lockAppNow}
      onSignOut={cloud.signOutAccount}
    />
  );

  const currentNavLabel =
    NAV_ITEMS.find((item) => item.id === activeView)?.label || 'Patchbay & Setup';

  const handlePrimaryFireTest = () => {
    // Pre-Flight Diagnostic Check: sends a safe, non-destructive MIDI diagnostic ping
    // across all active routes and highlights every verified destination badge green.
    director.runPreFlightDiagnostic();
  };

  const handleSaveProfileSubmit = (e: React.FormEvent) => {
    e.preventDefault();
    if (!newShowName.trim()) return;
    director.createCustomProfile(newShowName, newShowVenue, newShowBlank);
    setNewShowName('');
    setNewShowVenue('');
    setNewShowBlank(false);
    setSaveModalOpen(false);
  };

  const sidebarContent = (
    <div className="flex h-full flex-col justify-between">
      <div>
        {/* Brand Header */}
        <div className="flex items-center border-b border-slate-800/90 px-5 py-4">
          <BrandLogo />
        </div>

        {/* Active Show Switcher */}
        <div className="border-b border-slate-800/90 px-4 py-3.5 space-y-2">
          <div className="flex items-center justify-between gap-2">
            <label
              htmlFor="show-profile-select"
              className="text-xs font-medium text-slate-400"
            >
              Show Profile
            </label>
            <div className="flex items-center gap-2.5 shrink-0">
              <button
                type="button"
                onClick={() => {
                  setTemplatesModalOpen(true);
                  setMobileMenuOpen(false);
                }}
                className="text-xs font-medium text-slate-400 hover:text-cyan-300 transition-colors whitespace-nowrap"
              >
                Templates
              </button>
              <button
                type="button"
                onClick={() => {
                  setNewShowBlank(false);
                  setSaveModalOpen(true);
                }}
                className="inline-flex items-center gap-1 text-xs font-medium text-cyan-400 hover:text-cyan-300 transition-colors whitespace-nowrap shrink-0"
              >
                <Plus className="h-3 w-3" />
                <span>New / Save</span>
              </button>
            </div>
          </div>
          <div className="flex items-center gap-1.5">
            <select
              id="show-profile-select"
              value={director.activeProfileId}
              onChange={(e) => {
                setConfirmDeleteProfileId(null);
                director.setActiveProfileId(e.target.value);
              }}
              className="flex-1 min-w-0 rounded-lg border border-slate-800 bg-canvas px-2.5 py-2 text-xs font-medium text-slate-100 focus:border-cyan-500 focus:outline-none"
            >
              {director.profiles.length === 0 ? (
                <option value="">No preset loaded (Empty)</option>
              ) : (
                <>
                  {!director.activeProfileId && (
                    <option value="">Empty Workspace (Unsaved)</option>
                  )}
                  {director.profiles.map((prof) => (
                    <option key={prof.id} value={prof.id}>
                      {prof.name}
                    </option>
                  ))}
                </>
              )}
            </select>
            <button
              type="button"
              disabled={director.showLocked || !activeProfile.id}
              onClick={() =>
                setConfirmDeleteProfileId((curr) =>
                  curr === activeProfile.id ? null : activeProfile.id
                )
              }
              aria-label={`Delete show profile ${activeProfile.name}`}
              title={
                activeProfile.id
                  ? `Delete "${activeProfile.name}" preset`
                  : 'No saved preset selected'
              }
              className="rounded-lg border border-slate-800 bg-canvas p-2 text-slate-400 hover:border-rose-500/50 hover:text-rose-400 transition-colors disabled:opacity-40 shrink-0"
            >
              <Trash2 className="h-3.5 w-3.5" />
            </button>
          </div>
          {activeProfile.id && confirmDeleteProfileId === activeProfile.id ? (
            <div className="flex items-center justify-between gap-2 rounded-lg border border-rose-500/50 bg-rose-500/10 px-2.5 py-1.5 text-[11px]">
              <span className="text-rose-200 truncate">Delete preset?</span>
              <div className="flex items-center gap-1.5 shrink-0">
                <button
                  type="button"
                  onClick={() => {
                    director.deleteProfile(activeProfile.id);
                    setConfirmDeleteProfileId(null);
                  }}
                  className="rounded bg-rose-500 px-2 py-0.5 font-semibold text-white hover:bg-rose-400"
                >
                  Delete
                </button>
                <button
                  type="button"
                  onClick={() => setConfirmDeleteProfileId(null)}
                  className="rounded border border-slate-700 px-1.5 py-0.5 text-slate-300 hover:text-white"
                >
                  Cancel
                </button>
              </div>
            </div>
          ) : (
            <p className="text-[11px] text-slate-500 truncate">{activeProfile.venue}</p>
          )}
        </div>

        {/* Primary Workstation Navigation */}
        <nav aria-label="Console Views" className="px-3 py-4 space-y-1">
          {NAV_ITEMS.filter(
            (item) => boothMode === 'pro' || SIMPLE_BOOTH_VIEWS.includes(item.id)
          ).map((item) => {
            const Icon = item.icon;
            const isActive = activeView === item.id;
            return (
              <button
                key={item.id}
                type="button"
                onClick={() => {
                  setActiveView(item.id);
                  setMobileMenuOpen(false);
                }}
                className={`w-full flex items-center justify-between gap-2.5 rounded-lg px-3 py-2.5 text-sm font-medium transition-colors whitespace-nowrap ${
                  isActive
                    ? 'bg-cyan-500/15 text-cyan-300'
                    : 'text-slate-400 hover:bg-slate-800/60 hover:text-slate-100'
                }`}
              >
                <span className="flex items-center gap-2.5 min-w-0">
                  <Icon
                    className={`h-4 w-4 shrink-0 ${
                      isActive ? 'text-cyan-400' : 'text-slate-500'
                    }`}
                  />
                  <span className="truncate">{item.label}</span>
                </span>
                {item.id === 'connections' && activeProfile.routes.filter((r) => r.enabled).length > 0 && (
                  <span className="font-mono text-[11px] tabular-nums text-cyan-400">
                    {activeProfile.routes.filter((r) => r.enabled).length}
                  </span>
                )}
                {item.id === 'monitor' && director.logs.length > 0 && (
                  <span className="font-mono text-[11px] tabular-nums text-slate-500">
                    {director.logs.length}
                  </span>
                )}
                {item.id === 'mobile' &&
                  (remoteHost.pendingRequests.length > 0 ||
                    remoteHost.approvedDevices.length > 0) && (
                    <span
                      className={`font-mono text-[11px] tabular-nums ${
                        remoteHost.pendingRequests.length > 0
                          ? 'text-amber-400 font-semibold'
                          : 'text-emerald-400'
                      }`}
                    >
                      {remoteHost.pendingRequests.length > 0
                        ? `${remoteHost.pendingRequests.length} req`
                        : remoteHost.approvedDevices.length}
                    </span>
                  )}
              </button>
            );
          })}
        </nav>
      </div>

      {/* Bottom Account, Safety, Theme & Live Booth Controls */}
      <div className="border-t border-slate-800/90 p-4 space-y-2.5">
        <div className="flex items-center justify-between gap-2 rounded-lg border border-slate-800 bg-canvas px-3 py-2">
          <button
            type="button"
            onClick={() => {
              setActiveView('windows');
              setMobileMenuOpen(false);
            }}
            className="flex items-center gap-2 min-w-0 text-left group"
            title="Manage cloud sync, app password & lockscreen"
          >
            <Cloud className="h-3.5 w-3.5 text-cyan-400 shrink-0" />
            <div className="min-w-0">
              <p className="text-[11px] font-medium text-slate-200 truncate group-hover:text-cyan-300">
                {cloud.user.email}
              </p>
              <p className="text-[10px] text-slate-500">
                {!director.liveTelemetry.isOnline
                  ? 'Offline · Disk Cached'
                  : cloud.cloudSyncing
                  ? 'Syncing cloud...'
                  : 'Cloud + Disk Synced'}
              </p>
            </div>
          </button>
          <div className="flex items-center gap-1 shrink-0">
            {cloud.account?.appLockEnabled && (
              <button
                type="button"
                onClick={cloud.lockAppNow}
                aria-label="Lock desktop app now"
                title="Lock Console Now"
                className="rounded-md p-1.5 text-cyan-400 hover:bg-slate-800"
              >
                <Lock className="h-3.5 w-3.5" />
              </button>
            )}
            <button
              type="button"
              onClick={cloud.signOutAccount}
              aria-label="Sign out of cloud account"
              title="Sign Out"
              className="rounded-md p-1.5 text-slate-400 hover:bg-slate-800 hover:text-rose-300"
            >
              <LogOut className="h-3.5 w-3.5" />
            </button>
          </div>
        </div>

        <button
          type="button"
          onClick={() => {
            setThemeModalOpen(true);
            setMobileMenuOpen(false);
          }}
          className="w-full flex items-center justify-between gap-2 rounded-lg border border-slate-800 bg-canvas px-3 py-2 text-xs font-medium text-slate-300 hover:border-cyan-500/50 hover:text-slate-100 transition-colors whitespace-nowrap"
        >
          <span className="flex items-center gap-2 min-w-0">
            <Palette className="h-3.5 w-3.5 text-cyan-400 shrink-0" />
            <span className="truncate">{activeTheme.name}</span>
          </span>
          <span
            aria-hidden="true"
            className="h-3 w-3 rounded-xs border border-slate-500/40 shrink-0"
            style={{ backgroundColor: activeTheme.swatches.accent }}
          />
        </button>

        <button
          type="button"
          onClick={() => director.setShowLocked((v) => !v)}
          className={`w-full flex items-center justify-between rounded-lg border px-3 py-2.5 text-xs font-semibold transition-colors whitespace-nowrap ${
            director.showLocked
              ? 'border-amber-500/60 bg-amber-500/15 text-amber-300'
              : 'border-slate-800 bg-canvas text-slate-300 hover:border-slate-700'
          }`}
        >
          <span className="flex items-center gap-2">
            {director.showLocked ? (
              <Lock className="h-3.5 w-3.5 text-amber-400" />
            ) : (
              <Unlock className="h-3.5 w-3.5 text-slate-400" />
            )}
            <span>{director.showLocked ? 'Show Lock: Armed' : 'Show Lock: Off'}</span>
          </span>
          <span className="font-mono text-[11px] text-slate-500">
            {director.showLocked ? 'SAFE' : 'EDIT'}
          </span>
        </button>

        <button
          type="button"
          onClick={director.triggerMidiPanic}
          className="w-full flex items-center justify-center gap-2 rounded-lg border border-rose-500/40 bg-rose-500/10 px-3 py-2.5 text-xs font-semibold text-rose-300 hover:bg-rose-500/20 hover:border-rose-500/60 transition-colors whitespace-nowrap"
        >
          <AlertOctagon className="h-3.5 w-3.5" />
          <span>MIDI Panic (All Notes Off)</span>
        </button>
      </div>
    </div>
  );

  return (
    <div className="min-h-screen bg-canvas text-slate-100 flex">
      {/* Desktop Sidebar */}
      <aside className="hidden lg:block w-64 shrink-0 border-r border-slate-800/90 bg-sidebar sticky top-0 h-screen">
        {sidebarContent}
      </aside>

      {/* Mobile Navigation Drawer */}
      {mobileMenuOpen && (
        <div className="fixed inset-0 z-50 flex lg:hidden">
          <div
            className="fixed inset-0 bg-black/70 backdrop-blur-xs"
            onClick={() => setMobileMenuOpen(false)}
          />
          <aside className="relative z-10 w-72 max-w-[85vw] bg-sidebar border-r border-slate-800 h-full">
            <button
              type="button"
              onClick={() => setMobileMenuOpen(false)}
              aria-label="Close navigation menu"
              className="absolute right-3 top-3.5 rounded-lg p-2 text-slate-400 hover:bg-slate-800 hover:text-slate-100"
            >
              <X className="h-5 w-5" />
            </button>
            {sidebarContent}
          </aside>
        </div>
      )}

      {/* Main Workspace Area */}
      <div className="flex-1 flex flex-col min-w-0">
        {/* Clean 3-Zone Workspace Top Bar */}
        <header className="sticky top-0 z-30 flex items-center justify-between gap-6 border-b border-slate-800/90 bg-canvas/95 px-5 lg:px-8 py-3.5 backdrop-blur-xs">
          <div className="flex items-center gap-3 min-w-0">
            <button
              type="button"
              onClick={() => setMobileMenuOpen(true)}
              aria-label="Open navigation menu"
              className="lg:hidden rounded-lg border border-slate-800 bg-surface p-2 text-slate-300 hover:text-white"
            >
              <Menu className="h-4 w-4" />
            </button>

            <div className="flex items-center gap-2 text-sm min-w-0">
              <span className="font-display font-semibold text-slate-400 whitespace-nowrap hidden sm:inline">
                {activeProfile.name}
              </span>
              <span aria-hidden="true" className="text-slate-600 hidden sm:inline">
                /
              </span>
              <span className="font-medium text-slate-100 truncate">
                {currentNavLabel}
              </span>
            </div>
          </div>

          <div className="flex items-center gap-3 shrink-0">
            {/* Simple Booth Mode vs Pro Engineer Mode Segmented Toggle */}
            <div
              className="inline-flex items-center rounded-lg border border-slate-800 bg-surface p-0.5"
              role="group"
              aria-label="Booth Operator Mode"
            >
              <button
                type="button"
                onClick={() => handleSetBoothMode('simple')}
                className={`rounded-md px-2.5 py-1.5 text-xs font-semibold transition-colors whitespace-nowrap shrink-0 ${
                  boothMode === 'simple'
                    ? 'bg-emerald-500 text-slate-950'
                    : 'text-slate-400 hover:text-slate-100'
                }`}
              >
                Simple Booth Mode
              </button>
              <button
                type="button"
                onClick={() => handleSetBoothMode('pro')}
                className={`rounded-md px-2.5 py-1.5 text-xs font-semibold transition-colors whitespace-nowrap shrink-0 ${
                  boothMode === 'pro'
                    ? 'bg-cyan-500 text-slate-950'
                    : 'text-slate-400 hover:text-slate-100'
                }`}
              >
                Pro Engineer Mode
              </button>
            </div>

            <HeaderUpdateButton />

            <button
              type="button"
              onClick={handlePrimaryFireTest}
              className="inline-flex items-center gap-2 rounded-lg bg-cyan-500 px-4 py-2 text-xs font-semibold text-slate-950 hover:bg-cyan-400 transition-colors whitespace-nowrap shrink-0"
            >
              <Play className="h-3.5 w-3.5 fill-current" />
              <span>Fire Test Show Cue</span>
            </button>
          </div>
        </header>

        {/* Main Viewport */}
        <main className="flex-1 px-5 py-6 lg:px-8 lg:py-7 max-w-[1440px] w-full mx-auto">
          {activeView === 'patchbay' && (
            <PatchbayView
              boothMode={boothMode}
              ports={activeProfile.ports}
              routes={activeProfile.routes}
              runningApps={director.runningApps}
              rtpState={director.rtpBridgeState}
              showLocked={director.showLocked}
              rehearsalPulse={director.rehearsalPulse}
              liveTelemetry={director.liveTelemetry}
              diagnosticVerified={director.diagnosticVerified}
              onToggleRehearsalPulse={() => director.setRehearsalPulse((v) => !v)}
              onToggleRoute={director.toggleMatrixRoute}
              onUpdateRouteFilter={director.updateRouteFilter}
              onTogglePortMute={director.togglePortMute}
              onFireSourceTest={director.dispatchMidiFromSource}
              onFireSimultaneousMultiSource={director.dispatchSimultaneousMultiSource}
              onQuickAddPort={director.addPort}
              onDeletePort={director.deletePort}
              onClearAllPorts={director.clearAllPorts}
              onStartEmptyWorkspace={director.startEmptyWorkspace}
              onScanHardwareMidi={() => director.rescanMidiDevices()}
              onOpenSavedPresets={() => setActiveView('clients')}
              onBrowseStarterTemplates={() => setTemplatesModalOpen(true)}
              onOpenQuickWizard={() => setQuickWizardOpen(true)}
              onOpenVirtualCableHelp={() => setVirtualCableHelpOpen(true)}
              onTriggerPanic={director.triggerMidiPanic}
              onToggleShowLock={() => director.setShowLocked((v) => !v)}
              suppressedPortsCount={director.suppressedPortsCount}
              onRestoreDeletedAutoReconnect={director.restoreDeletedAutoReconnect}
            />
          )}

          {activeView === 'connections' && (
            <ConnectionManagerView
              ports={activeProfile.ports}
              routes={activeProfile.routes}
              showLocked={director.showLocked}
              connectionManagerState={director.connectionManagerState}
              suppressedPortsCount={director.suppressedPortsCount}
              onRescanMidi={director.rescanMidiDevices}
              onAddPort={director.addPort}
              onTogglePortConnected={director.togglePortConnected}
              onTogglePortMute={director.togglePortMute}
              onDeletePort={director.deletePort}
              onRestoreDeletedAutoReconnect={director.restoreDeletedAutoReconnect}
              onToggleRoute={director.toggleMatrixRoute}
              onSeverRoute={director.severRoute}
              onUpdateRouteFilter={director.updateRouteFilter}
              onFireSourceTest={director.dispatchMidiFromSource}
              onClearConnectionEvents={director.clearConnectionEvents}
            />
          )}

          {activeView === 'loopback' && (
            <LoopbackView
              ports={activeProfile.ports}
              showLocked={director.showLocked}
              webMidiSupported={director.webMidiStatus.supported}
              webMidiPermission={director.webMidiStatus.permission}
              hardwareCounts={{
                inputs: director.webMidiStatus.hardwareInputsCount,
                outputs: director.webMidiStatus.hardwareOutputsCount,
              }}
              onConnectWebMidi={() => director.rescanMidiDevices()}
              onAddPort={director.addPort}
              onToggleMute={director.togglePortMute}
              onToggleConnected={director.togglePortConnected}
              onDeletePort={director.deletePort}
              onSendTest={director.dispatchMidiFromSource}
            />
          )}

          {activeView === 'rtpmidi' && (
            <RtpMidiView
              ports={activeProfile.ports}
              showLocked={director.showLocked}
              winConfig={director.winConfig}
              onUpdateWinConfig={director.setWinConfig}
              onConnectBluetooth={director.connectBluetoothMidi}
              onAddPeer={director.addPort}
              onToggleConnected={director.togglePortConnected}
              onDeletePeer={director.deletePort}
              onSendTest={director.dispatchMidiFromSource}
            />
          )}

          {activeView === 'transforms' && (
            <TransformsView
              ports={activeProfile.ports}
              transforms={activeProfile.transforms}
              macros={activeProfile.macros}
              showLocked={director.showLocked}
              onFireMacro={director.fireMacroCue}
              onAddTransform={director.addTransformRule}
              onToggleTransform={director.toggleTransformRule}
              onDeleteTransform={director.deleteTransformRule}
            />
          )}

          {activeView === 'monitor' && (
            <MonitorView
              ports={activeProfile.ports}
              logs={director.logs}
              paused={director.monitorPaused}
              onTogglePause={() => director.setMonitorPaused((v) => !v)}
              onClearLogs={director.clearLogs}
              onInjectMidi={director.dispatchMidiFromSource}
            />
          )}

          {activeView === 'clients' && (
            <ClientPresetsView
              activeProfile={activeProfile}
              localPorts={activeProfile.ports}
              clientPackages={director.clientPackages}
              onSaveClientPackage={director.saveClientPackage}
              onLoadClientPackage={director.loadClientPackage}
              onDeleteClientPackage={director.deleteClientPackage}
              onDownloadClientPackage={director.downloadClientPackage}
              onCopyShareLink={director.copyClientShareLink}
              onImportPackageJson={director.importShowJson}
              onPublishShareCode={async (pkg) => {
                const code = await cloud.publishSharedPreset(pkg);
                if (pkg.id) {
                  director.attachShareCodeToPackage(pkg.id, code);
                }
                director.notify(`Published preset share code ${code} to cloud`, 'success');
                return code;
              }}
              onLookupShareCode={cloud.fetchSharedPresetByCode}
              onApplyRemappedPreset={director.importRemappedPreset}
              onBrowseStarterTemplates={() => setTemplatesModalOpen(true)}
            />
          )}

          {activeView === 'mobile' && (
            <MobileHubView
              hostName={director.winConfig.broadcastDeviceName || 'MIDI Director Booth PC'}
              hostConnected={remoteHost.connected}
              pairingCode={remoteHost.pairingCode}
              pendingRequests={remoteHost.pendingRequests}
              approvedDevices={remoteHost.approvedDevices}
              verificationError={remoteHost.verificationError}
              onClearVerificationError={remoteHost.clearVerificationError}
              onApproveRequest={remoteHost.approveRequest}
              onResendVerificationCode={remoteHost.resendVerificationCode}
              onDenyRequest={remoteHost.denyRequest}
              onRevokeDevice={remoteHost.revokeDevice}
              onRotatePairingCode={remoteHost.rotatePairingCode}
              onLaunchFullMobileView={() => setMobileAppMode(true)}
              profiles={director.profiles}
              activeProfile={activeProfile}
              activeProfileId={director.activeProfileId}
              onSelectProfile={director.setActiveProfileId}
              showLocked={director.showLocked}
              onToggleShowLock={() => director.setShowLocked((v) => !v)}
              logs={director.logs}
              onClearLogs={director.clearLogs}
              activeThemeId={director.activeThemeId}
              onSelectTheme={director.selectTheme}
              clientPackages={director.clientPackages}
              onLoadClientPackage={director.loadClientPackage}
              onFireMacro={director.fireMacroCue}
              onFireSourceTest={director.dispatchMidiFromSource}
              onFireSimultaneousMultiSource={director.dispatchSimultaneousMultiSource}
              onRunPreFlightDiagnostic={director.runPreFlightDiagnostic}
              onTriggerPanic={director.triggerMidiPanic}
              onToggleRoute={director.toggleMatrixRoute}
              onTogglePortMute={director.togglePortMute}
              onTogglePortConnected={director.togglePortConnected}
              onAddPort={director.addPort}
              onConnectWebMidi={() => director.rescanMidiDevices()}
              onConnectBluetooth={director.connectBluetoothMidi}
              liveTelemetry={director.liveTelemetry}
              cloudSecurityNode={securityPanelCompact}
              rtpState={director.rtpBridgeState}
              onScanWifi={director.triggerBonjourWifiScan}
              onSetAutoAccept={director.setRtpAutoAccept}
            />
          )}

          {activeView === 'windows' && (
            <WindowsBoothView
              winConfig={director.winConfig}
              activeThemeId={director.activeThemeId}
              activeRoutesCount={activeProfile.routes.filter((r) => r.enabled).length}
              activePortsCount={activeProfile.ports.filter((p) => p.connected).length}
              liveTelemetry={director.liveTelemetry}
              onSelectTheme={director.selectTheme}
              onUpdateWinConfig={director.setWinConfig}
              onExportShowJson={director.exportShowJson}
              onImportShowJson={director.importShowJson}
              cloudSecurityNode={securityPanelDesktop}
            />
          )}

          {activeView === 'help' && <HelpView activeProfile={activeProfile} />}
        </main>
      </div>

      {/* Save New Show Profile Modal */}
      {saveModalOpen && (
        <div
          className="fixed inset-0 z-50 flex items-center justify-center bg-black/70 p-4 backdrop-blur-xs"
          role="dialog"
          aria-modal="true"
          aria-labelledby="save-show-title"
        >
          <form
            onSubmit={handleSaveProfileSubmit}
            className="w-full max-w-md rounded-xl border border-slate-800 bg-surface p-6 space-y-4 shadow-2xl"
          >
            <div className="flex items-center justify-between">
              <h2 id="save-show-title" className="font-display text-base font-semibold text-slate-100">
                Save Current Routing as Show Profile
              </h2>
              <button
                type="button"
                onClick={() => setSaveModalOpen(false)}
                aria-label="Close save dialog"
                className="rounded-lg p-1.5 text-slate-400 hover:bg-slate-800 hover:text-slate-100"
              >
                <X className="h-4 w-4" />
              </button>
            </div>

            <div>
              <label htmlFor="show-name-in" className="block text-xs font-medium text-slate-300 mb-1.5">
                Show Name
              </label>
              <input
                id="show-name-in"
                type="text"
                required
                value={newShowName}
                onChange={(e) => setNewShowName(e.target.value)}
                placeholder="e.g., Easter Vigil Mainstage"
                className="w-full rounded-lg border border-slate-700 bg-canvas px-3 py-2 text-sm text-slate-100 placeholder:text-slate-500 focus:border-cyan-500 focus:outline-none"
              />
            </div>

            <div>
              <label htmlFor="show-venue-in" className="block text-xs font-medium text-slate-300 mb-1.5">
                Venue / Booth Note
              </label>
              <input
                id="show-venue-in"
                type="text"
                value={newShowVenue}
                onChange={(e) => setNewShowVenue(e.target.value)}
                placeholder="e.g., Youth Auditorium · iPad + Onyx DMX"
                className="w-full rounded-lg border border-slate-700 bg-canvas px-3 py-2 text-sm text-slate-100 placeholder:text-slate-500 focus:border-cyan-500 focus:outline-none"
              />
            </div>

            <label className="flex items-center gap-2 rounded-lg border border-slate-800 bg-canvas px-3 py-2.5 text-xs text-slate-300 cursor-pointer">
              <input
                type="checkbox"
                checked={newShowBlank}
                onChange={(e) => setNewShowBlank(e.target.checked)}
                className="h-3.5 w-3.5 accent-cyan-500"
              />
              <span>Start completely empty (0 sample devices or routes)</span>
            </label>

            <div className="flex items-center justify-end gap-2 pt-2">
              <button
                type="button"
                onClick={() => setSaveModalOpen(false)}
                className="rounded-lg border border-slate-700 px-3.5 py-2 text-xs font-medium text-slate-300 hover:bg-slate-800 whitespace-nowrap shrink-0"
              >
                Cancel
              </button>
              <button
                type="submit"
                className="rounded-lg bg-cyan-500 px-4 py-2 text-xs font-semibold text-slate-950 hover:bg-cyan-400 whitespace-nowrap shrink-0"
              >
                {newShowBlank ? 'Create Empty Profile' : 'Save Show Snapshot'}
              </button>
            </div>
          </form>
        </div>
      )}

      {/* Theme Picker Modal */}
      {themeModalOpen && (
        <ThemePickerModal
          activeThemeId={director.activeThemeId}
          onSelectTheme={director.selectTheme}
          onClose={() => setThemeModalOpen(false)}
        />
      )}

      {/* Optional Browse Starter Templates Modal (never auto-loaded) */}
      {templatesModalOpen && (
        <StarterTemplatesModal
          showLocked={director.showLocked}
          onLoadTemplate={director.loadStarterTemplate}
          onClose={() => setTemplatesModalOpen(false)}
        />
      )}

      {/* 3-Step Volunteer Quick Connect Setup Wizard */}
      {quickWizardOpen && (
        <QuickConnectWizardModal
          ports={activeProfile.ports}
          runningApps={director.runningApps}
          rtpState={director.rtpBridgeState}
          onScanWifi={director.triggerBonjourWifiScan}
          onScanHardware={director.rescanMidiDevices}
          onComplete={director.applyQuickConnectWizard}
          onClose={() => setQuickWizardOpen(false)}
        />
      )}

      {/* 1-Minute Windows Virtual MIDI Cable Guided Setup Modal */}
      {virtualCableHelpOpen && (
        <VirtualCableHelpModal
          onCreateBuiltInBus={director.createBuiltInVirtualCable}
          onRescanPorts={director.rescanMidiDevices}
          onClose={() => setVirtualCableHelpOpen(false)}
        />
      )}

      {/* Mandatory Local Machine Permission Request Approval Modal with 6-Digit Email Code */}
      {remoteHost.pendingRequests.length > 0 && (
        <div
          className="fixed inset-0 z-50 flex items-center justify-center bg-black/75 p-4 backdrop-blur-xs"
          role="dialog"
          aria-modal="true"
          aria-labelledby="remote-permission-title"
        >
          <div className="w-full max-w-md rounded-xl border border-amber-500/60 bg-surface p-6 space-y-4 shadow-2xl">
            <div className="flex items-start gap-3">
              <ShieldAlert className="h-5 w-5 text-amber-400 shrink-0 mt-0.5" />
              <div>
                <h2
                  id="remote-permission-title"
                  className="font-display text-base font-semibold text-slate-100"
                >
                  Remote Control Permission Request
                </h2>
                <p className="mt-1 text-xs leading-relaxed text-slate-400">
                  Confirm the 6-digit in-app verification code below before granting this mobile
                  device remote access to the booth PC.
                </p>
              </div>
            </div>

            {remoteHost.pendingRequests.slice(0, 1).map((req) => {
              const codeReady = approvalCode.trim().length === 6;
              return (
                <div key={req.requestId} className="space-y-4">
                  <div className="rounded-lg border border-slate-800 bg-well p-4 space-y-1.5 text-xs">
                    <p className="text-slate-400">
                      Device:{' '}
                      <strong className="text-slate-100">
                        {req.deviceName} ({req.platform})
                      </strong>
                    </p>
                    <p className="text-slate-400">
                      Requested Level:{' '}
                      <strong className="text-cyan-400">
                        {req.requestedScope === 'full-control'
                          ? 'Full Booth Control (Cues, Patchbay, Show Lock)'
                          : 'Cue & Mute Only (Volunteer Safe)'}
                      </strong>
                    </p>
                  </div>

                  {/* In-App 6-Digit Verification Code Box */}
                  <div className="rounded-lg border border-slate-800 bg-canvas p-3.5 space-y-3">
                    <div className="flex items-center justify-between gap-2">
                      <div className="min-w-0">
                        <p className="flex items-center gap-1.5 text-xs font-medium text-slate-200">
                          <KeyRound className="h-3.5 w-3.5 text-cyan-400 shrink-0" />
                          <span>In-App Verification Code</span>
                        </p>
                        <p className="text-[11px] text-slate-400 truncate">
                          Verified for {req.targetEmail || cloud.user?.email}
                        </p>
                      </div>
                      <div className="flex items-center gap-2 shrink-0">
                        <span className="font-mono text-lg font-bold tracking-[0.2em] text-cyan-400">
                          {req.inAppCode}
                        </span>
                        <button
                          type="button"
                          onClick={() => {
                            navigator.clipboard?.writeText(req.inAppCode).catch(() => {});
                            setApprovalCode(req.inAppCode);
                          }}
                          className="rounded-md border border-slate-700 bg-surface px-2 py-1 text-[11px] font-medium text-slate-300 hover:border-cyan-500/60 hover:text-cyan-300"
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
                        value={approvalCode}
                        onChange={(e) => {
                          setApprovalCode(e.target.value.replace(/\D/g, '').slice(0, 6));
                          if (remoteHost.verificationError) remoteHost.clearVerificationError();
                        }}
                        placeholder="Confirm 6-digit code"
                        aria-label="Confirm 6-digit in-app verification code"
                        className="flex-1 rounded-lg border border-slate-700 bg-surface px-3 py-2 text-center font-mono text-base font-bold tracking-[0.25em] text-slate-100 placeholder:font-sans placeholder:text-xs placeholder:font-normal placeholder:tracking-normal placeholder:text-slate-500 focus:border-cyan-500 focus:outline-none"
                      />
                      <button
                        type="button"
                        onClick={() => remoteHost.resendVerificationCode(req.requestId)}
                        className="rounded-lg border border-slate-700 bg-surface px-3 py-2 text-xs font-medium text-slate-300 hover:border-cyan-500/60 hover:text-cyan-300 whitespace-nowrap shrink-0"
                      >
                        New Code
                      </button>
                    </div>

                    {remoteHost.verificationError && (
                      <p className="text-xs text-rose-300">{remoteHost.verificationError}</p>
                    )}
                  </div>

                  <div className="flex flex-col gap-2">
                    <button
                      type="button"
                      disabled={!codeReady}
                      onClick={() =>
                        remoteHost.approveRequest(req.requestId, 'cue-only', approvalCode)
                      }
                      className="w-full inline-flex items-center justify-center gap-2 rounded-lg bg-cyan-500 py-2.5 text-xs font-semibold text-slate-950 hover:bg-cyan-400 transition-colors disabled:opacity-45"
                    >
                      <CheckCircle2 className="h-4 w-4" />
                      <span>Verify Code &amp; Approve Cue/Mute Only</span>
                    </button>
                    <button
                      type="button"
                      disabled={!codeReady}
                      onClick={() =>
                        remoteHost.approveRequest(req.requestId, 'full-control', approvalCode)
                      }
                      className="w-full inline-flex items-center justify-center gap-2 rounded-lg border border-cyan-500/50 bg-cyan-500/15 py-2.5 text-xs font-semibold text-cyan-300 hover:bg-cyan-500/25 transition-colors disabled:opacity-45"
                    >
                      <ShieldCheck className="h-4 w-4" />
                      <span>Verify Code &amp; Approve Full Booth Control</span>
                    </button>
                    <button
                      type="button"
                      onClick={() => remoteHost.denyRequest(req.requestId)}
                      className="w-full inline-flex items-center justify-center gap-2 rounded-lg border border-rose-500/40 bg-rose-500/10 py-2.5 text-xs font-semibold text-rose-300 hover:bg-rose-500/20 transition-colors"
                    >
                      <XCircle className="h-4 w-4" />
                      <span>Deny Request</span>
                    </button>
                  </div>
                </div>
              );
            })}
          </div>
        </div>
      )}

      <OfflineIndicator />

      {/* Non-intrusive Action Feedback Toast */}
      {director.toastMessage && (
        <div
          role="status"
          className={`fixed bottom-5 right-5 z-50 flex items-center gap-3 rounded-lg border bg-surface px-4 py-3 text-xs font-medium text-slate-100 shadow-2xl ${
            director.toastMessage.tone === 'danger'
              ? 'border-rose-500/70'
              : director.toastMessage.tone === 'warning'
              ? 'border-amber-500/70'
              : director.toastMessage.tone === 'success'
              ? 'border-emerald-500/70'
              : 'border-cyan-500/70'
          }`}
        >
          <span
            aria-hidden="true"
            className={`h-2 w-2 rounded-full shrink-0 ${
              director.toastMessage.tone === 'danger'
                ? 'bg-rose-500'
                : director.toastMessage.tone === 'warning'
                ? 'bg-amber-500'
                : director.toastMessage.tone === 'success'
                ? 'bg-emerald-500'
                : 'bg-cyan-500'
            }`}
          />
          <span>{director.toastMessage.text}</span>
          <button
            type="button"
            onClick={director.dismissToast}
            aria-label="Dismiss notification"
            className="rounded p-0.5 text-slate-400 hover:text-slate-100"
          >
            <X className="h-3.5 w-3.5" />
          </button>
        </div>
      )}
    </div>
  );
}
