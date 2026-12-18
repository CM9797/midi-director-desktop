import { useCallback, useEffect, useRef, useState } from 'react';
import {
  ClientPresetPackage,
  ConnectionManagerSnapshot,
  DiagnosticDestinationStatus,
  ElectronDesktopBridge,
  LiveTelemetryMetrics,
  MidiMessageType,
  MidiPacketLog,
  MidiPort,
  PatchRoute,
  PortTransport,
  RouteFilterConfig,
  RtpMidiBridgeStateSnapshot,
  SharedPresetRecord,
  ShowMacroCue,
  ShowProfile,
  TransformRule,
  WindowsSystemConfig,
} from '../types/midi';
import { DetectedWindowsApp } from '../utils/appRecognition';
import type { QuickConnectCompletionPayload } from '../components/QuickConnectWizardModal';

function getDesktopBridge(): ElectronDesktopBridge | undefined {
  if (typeof window === 'undefined') return undefined;
  return window.midiDirectorAPI || window.midiDirectorDesktop;
}
import {
  DEFAULT_WINDOWS_CONFIG,
  EMPTY_WORKSPACE_PROFILE,
} from '../data/presets';
import {
  DEFAULT_ROUTE_FILTER,
  decodeMidiBytes,
  encodeMidiBytes,
  formatTimestampMs,
} from '../engine/midiCodec';
import { midiConnectionManager } from '../engine/midiConnectionManager';

import { APP_THEMES, AppThemeId } from '../data/themes';

const STORAGE_KEY_PROFILES = 'midi_director_profiles_v3';
const STORAGE_KEY_ACTIVE_PROFILE = 'midi_director_active_profile_v3';
const STORAGE_KEY_DRAFT_WORKSPACE = 'midi_director_draft_workspace_v1';
const STORAGE_KEY_WIN_CONFIG = 'midi_director_win_config_v2';
const STORAGE_KEY_CLIENT_PACKAGES = 'midi_director_client_packages_v2';
const STORAGE_KEY_THEME = 'midi_director_theme_v1';
const STORAGE_KEY_SUPPRESSED_PORTS = 'midi_director_suppressed_ports_v1';

function loadSuppressedPortIds(): string[] {
  try {
    const raw = localStorage.getItem(STORAGE_KEY_SUPPRESSED_PORTS);
    if (!raw) return [];
    const parsed = JSON.parse(raw);
    return Array.isArray(parsed)
      ? parsed.filter((id): id is string => typeof id === 'string' && id.trim().length > 0)
      : [];
  } catch {
    return [];
  }
}

function loadSavedThemeId(): AppThemeId {
  try {
    const saved = localStorage.getItem(STORAGE_KEY_THEME) as AppThemeId | null;
    if (saved && APP_THEMES.some((t) => t.id === saved)) {
      return saved;
    }
  } catch {
    // ignore storage errors
  }
  return 'foh-obsidian';
}

interface WebMidiStatus {
  supported: boolean;
  permission: 'idle' | 'granted' | 'denied' | 'unsupported';
  hardwareInputsCount: number;
  hardwareOutputsCount: number;
}

function loadSavedProfiles(): ShowProfile[] {
  try {
    const raw = localStorage.getItem(STORAGE_KEY_PROFILES);
    if (!raw) return [];
    const parsed = JSON.parse(raw) as ShowProfile[];
    return Array.isArray(parsed) ? parsed : [];
  } catch {
    return [];
  }
}

function loadSavedDraftWorkspace(): ShowProfile {
  try {
    const raw = localStorage.getItem(STORAGE_KEY_DRAFT_WORKSPACE);
    if (!raw) return EMPTY_WORKSPACE_PROFILE;
    const parsed = JSON.parse(raw) as ShowProfile;
    if (parsed && Array.isArray(parsed.ports) && Array.isArray(parsed.routes)) {
      return parsed;
    }
  } catch {
    // ignore storage errors
  }
  return EMPTY_WORKSPACE_PROFILE;
}

function loadSavedWinConfig(): WindowsSystemConfig {
  try {
    const raw = localStorage.getItem(STORAGE_KEY_WIN_CONFIG);
    if (!raw) return DEFAULT_WINDOWS_CONFIG;
    return { ...DEFAULT_WINDOWS_CONFIG, ...JSON.parse(raw) };
  } catch {
    return DEFAULT_WINDOWS_CONFIG;
  }
}

function loadSavedClientPackages(): ClientPresetPackage[] {
  try {
    const raw = localStorage.getItem(STORAGE_KEY_CLIENT_PACKAGES);
    if (!raw) return [];
    const parsed = JSON.parse(raw) as ClientPresetPackage[];
    return Array.isArray(parsed) ? parsed : [];
  } catch {
    return [];
  }
}

export interface MidiCloudSyncAdapter {
  cloudReady: boolean;
  cloudShowPresets: ShowProfile[];
  cloudClientPresets: ClientPresetPackage[];
  cloudActiveProfileId?: string;
  cloudActiveThemeId?: string;
  onSaveShowPreset: (profile: ShowProfile) => Promise<void>;
  onDeleteShowPreset: (profileId: string) => Promise<void>;
  onSaveClientPreset: (pkg: ClientPresetPackage) => Promise<void>;
  onDeleteClientPreset: (pkgId: string) => Promise<void>;
  onSyncPreferences: (prefs: {
    activeProfileId?: string;
    activeThemeId?: AppThemeId;
  }) => Promise<void>;
}

function stripLiveTelemetry(profile: ShowProfile): ShowProfile {
  return {
    ...profile,
    ports: profile.ports.map((p) => ({
      ...p,
      packetsIn: 0,
      packetsOut: 0,
      lastActivityAt: 0,
    })),
    routes: profile.routes.map((r) => ({
      ...r,
      packetCount: 0,
      lastTriggeredAt: 0,
    })),
    transforms: profile.transforms.map((t) => ({
      ...t,
      hits: 0,
    })),
    macros: profile.macros.map((m) => ({
      ...m,
      lastFiredAt: undefined,
    })),
  };
}

export function useMidiDirector(cloudSync?: MidiCloudSyncAdapter) {
  const [profiles, setProfiles] = useState<ShowProfile[]>(loadSavedProfiles);
  const [draftWorkspace, setDraftWorkspace] = useState<ShowProfile>(loadSavedDraftWorkspace);
  const [clientPackages, setClientPackages] = useState<ClientPresetPackage[]>(
    loadSavedClientPackages
  );
  const [activeProfileId, setActiveProfileIdState] = useState<string>(() => {
    try {
      return localStorage.getItem(STORAGE_KEY_ACTIVE_PROFILE) || '';
    } catch {
      return '';
    }
  });
  const [winConfig, setWinConfig] = useState<WindowsSystemConfig>(loadSavedWinConfig);
  const [activeThemeId, setActiveThemeId] = useState<AppThemeId>(loadSavedThemeId);
  const [logs, setLogs] = useState<MidiPacketLog[]>([]);
  const [monitorPaused, setMonitorPaused] = useState(false);
  const [showLocked, setShowLocked] = useState(false);
  const [rehearsalPulse, setRehearsalPulse] = useState(false);
  const [toastMessage, setToastMessage] = useState<{
    text: string;
    tone: 'info' | 'warning' | 'danger' | 'success';
  } | null>(null);

  const [webMidiStatus, setWebMidiStatus] = useState<WebMidiStatus>(() => ({
    supported: typeof navigator !== 'undefined' && 'requestMIDIAccess' in navigator,
    permission:
      typeof navigator !== 'undefined' && 'requestMIDIAccess' in navigator
        ? 'idle'
        : 'unsupported',
    hardwareInputsCount: 0,
    hardwareOutputsCount: 0,
  }));

  const [diagnosticVerified, setDiagnosticVerified] = useState<
    Record<string, DiagnosticDestinationStatus>
  >({});

  const [liveTelemetry, setLiveTelemetry] = useState<LiveTelemetryMetrics>(() => ({
    avgMeasuredLatencyMs: null,
    lastMeasuredLatencyMs: null,
    totalRoutedPackets: 0,
    packetsPerSec: 0,
    backendDriver: 'connecting',
    backendConnected: false,
    nativeEndpointsCount: 0,
    silentReconnectCount: 0,
    lastPollAt: null,
    offlineCachePath: '.mididirector-cache/profiles.json',
    offlineCachedAt: null,
    isOnline: typeof navigator !== 'undefined' ? navigator.onLine : true,
    pendingCloudSync: false,
  }));

  const [connectionManagerState, setConnectionManagerState] = useState<ConnectionManagerSnapshot>(
    () => midiConnectionManager.getSnapshot()
  );
  const [runningApps, setRunningApps] = useState<DetectedWindowsApp[]>([]);
  const [rtpBridgeState, setRtpBridgeState] = useState<RtpMidiBridgeStateSnapshot | null>(null);
  const [suppressedPortIds, setSuppressedPortIds] = useState<string[]>(loadSuppressedPortIds);
  const suppressedPortsRef = useRef<Set<string>>(new Set(suppressedPortIds));
  suppressedPortsRef.current = new Set(suppressedPortIds);
  const midiWsRef = useRef<WebSocket | null>(null);

  useEffect(() => {
    return midiConnectionManager.subscribe(setConnectionManagerState);
  }, []);

  // Poll running Windows booth apps (QLC+, Presenter, ProPresenter, OBS, DAWs, loopMIDI)
  // and subscribe to live zero-config Bonjour rtpMIDI discovery state
  useEffect(() => {
    let active = true;
    const bridge = getDesktopBridge();

    const refreshRunningApps = async () => {
      try {
        if (bridge?.getRunningBoothApps) {
          const apps = await bridge.getRunningBoothApps();
          if (active && Array.isArray(apps)) setRunningApps(apps as DetectedWindowsApp[]);
          return;
        }
        const res = await fetch('/api/running-apps');
        if (res.ok) {
          const data = (await res.json()) as { apps?: DetectedWindowsApp[] };
          if (active && Array.isArray(data.apps)) setRunningApps(data.apps);
        }
      } catch {
        // ignore outside desktop / offline
      }
    };

    const refreshRtpState = async () => {
      try {
        if (bridge?.getRtpMidiState) {
          const snap = await bridge.getRtpMidiState();
          if (active && snap) setRtpBridgeState(snap);
        }
      } catch {
        // ignore outside Electron
      }
    };

    refreshRunningApps();
    refreshRtpState();
    const pollTimer = window.setInterval(refreshRunningApps, 12_000);

    const unsubRtp = bridge?.onRtpMidiState?.((snap) => {
      if (active && snap) setRtpBridgeState(snap);
    });
    const unsubBonjour = bridge?.onBonjourDiscovered?.((peer) => {
      if (!active || !peer) return;
      refreshRtpState();
    });

    return () => {
      active = false;
      window.clearInterval(pollTimer);
      unsubRtp?.();
      unsubBonjour?.();
    };
  }, []);

  const midiAccessRef = useRef<MIDIAccess | null>(null);
  const bleDevicesRef = useRef<
    Map<
      string,
      {
        id: string;
        name?: string;
        gatt?: {
          connected: boolean;
          disconnect?: () => void;
          connect: () => Promise<{
            getPrimaryService: (uuid: string) => Promise<{
              getCharacteristic: (uuid: string) => Promise<{
                writeValueWithoutResponse?: (data: BufferSource) => Promise<void>;
                writeValue?: (data: BufferSource) => Promise<void>;
              }>;
            }>;
          }>;
        };
      }
    >
  >(new Map());
  const bleCharacteristicsRef = useRef<
    Map<
      string,
      {
        writeValueWithoutResponse?: (data: BufferSource) => Promise<void>;
        writeValue?: (data: BufferSource) => Promise<void>;
      }
    >
  >(new Map());
  const latencySamplesRef = useRef<number[]>([]);
  const packetTimestampsRef = useRef<number[]>([]);
  const pendingOfflineProfilesRef = useRef<Map<string, ShowProfile>>(new Map());
  const diagnosticClearTimerRef = useRef<number | null>(null);
  const offlineWriteTimerRef = useRef<number | null>(null);
  const offlineHydratedRef = useRef(false);

  const activeSavedProfile = profiles.find((p) => p.id === activeProfileId) || null;
  const activeProfile = activeSavedProfile || draftWorkspace;

  const activeProfileRef = useRef(activeProfile);
  activeProfileRef.current = activeProfile;
  const profilesRef = useRef(profiles);
  profilesRef.current = profiles;
  const activeProfileIdRef = useRef(activeProfileId);
  activeProfileIdRef.current = activeProfileId;

  // Keep saved route blueprints updated so hot-plug reconnects auto-restore saved routes
  useEffect(() => {
    if (activeProfile.ports.length > 0 || activeProfile.routes.length > 0) {
      midiConnectionManager.syncSavedRouteBlueprints(activeProfile.ports, activeProfile.routes);
    }
  }, [activeProfile.ports, activeProfile.routes]);

  const monitorPausedRef = useRef(monitorPaused);
  monitorPausedRef.current = monitorPaused;

  const toastTimerRef = useRef<number | null>(null);
  const cloudSyncRef = useRef<MidiCloudSyncAdapter | undefined>(cloudSync);
  cloudSyncRef.current = cloudSync;

  const cloudSaveTimerRef = useRef<number | null>(null);
  const lastCloudProfileIdRef = useRef<string | undefined>(undefined);
  const lastCloudThemeIdRef = useRef<string | undefined>(undefined);

  const recordMeasuredTelemetry = useCallback((latencyMs: number, packetIncrement = 1) => {
    const safeMs = Number(Math.max(0.05, latencyMs).toFixed(2));
    const now = Date.now();
    latencySamplesRef.current = [...latencySamplesRef.current.slice(-29), safeMs];
    const avg =
      latencySamplesRef.current.reduce((sum, v) => sum + v, 0) /
      latencySamplesRef.current.length;

    const cutoff = now - 5000;
    const recent = packetTimestampsRef.current.filter((t) => t >= cutoff);
    for (let i = 0; i < packetIncrement; i++) recent.push(now);
    packetTimestampsRef.current = recent;

    setLiveTelemetry((prev) => ({
      ...prev,
      lastMeasuredLatencyMs: safeMs,
      avgMeasuredLatencyMs: Number(avg.toFixed(2)),
      totalRoutedPackets: prev.totalRoutedPackets + packetIncrement,
      packetsPerSec: Number((recent.length / 5).toFixed(1)),
    }));
  }, []);

  useEffect(() => {
    return () => {
      if (cloudSaveTimerRef.current) {
        window.clearTimeout(cloudSaveTimerRef.current);
      }
    };
  }, []);

  // Hydrate Show Presets from Firestore in real time (preserving live local LED counters)
  useEffect(() => {
    if (!cloudSync?.cloudReady) return;
    if (cloudSync.cloudShowPresets.length === 0) return;
    setProfiles((prev) => {
      const prevById = new Map(prev.map((p) => [p.id, p]));
      return cloudSync.cloudShowPresets.map((cloudProf) => {
        const existing = prevById.get(cloudProf.id);
        if (!existing) return cloudProf;
        const prevPorts = new Map(existing.ports.map((p) => [p.id, p]));
        const prevRoutes = new Map(existing.routes.map((r) => [r.id, r]));
        return {
          ...cloudProf,
          ports: cloudProf.ports.map((p) => {
            const old = prevPorts.get(p.id);
            return old
              ? {
                  ...p,
                  packetsIn: old.packetsIn,
                  packetsOut: old.packetsOut,
                  lastActivityAt: old.lastActivityAt,
                }
              : p;
          }),
          routes: cloudProf.routes.map((r) => {
            const old = prevRoutes.get(r.id);
            return old
              ? {
                  ...r,
                  packetCount: old.packetCount,
                  lastTriggeredAt: old.lastTriggeredAt,
                }
              : r;
          }),
        };
      });
    });
  }, [cloudSync?.cloudReady, cloudSync?.cloudShowPresets]);

  // Hydrate Client Presets from Firestore in real time
  useEffect(() => {
    if (!cloudSync?.cloudReady) return;
    if (cloudSync.cloudClientPresets.length > 0) {
      setClientPackages(cloudSync.cloudClientPresets);
    }
  }, [cloudSync?.cloudReady, cloudSync?.cloudClientPresets]);

  // Hydrate cloud active show & theme preferences across devices
  useEffect(() => {
    if (!cloudSync?.cloudReady) return;
    if (
      cloudSync.cloudActiveProfileId &&
      cloudSync.cloudActiveProfileId !== lastCloudProfileIdRef.current
    ) {
      lastCloudProfileIdRef.current = cloudSync.cloudActiveProfileId;
      setActiveProfileIdState(cloudSync.cloudActiveProfileId);
    }
    if (
      cloudSync.cloudActiveThemeId &&
      cloudSync.cloudActiveThemeId !== lastCloudThemeIdRef.current &&
      APP_THEMES.some((t) => t.id === cloudSync.cloudActiveThemeId)
    ) {
      lastCloudThemeIdRef.current = cloudSync.cloudActiveThemeId;
      setActiveThemeId(cloudSync.cloudActiveThemeId as AppThemeId);
    }
  }, [
    cloudSync?.cloudReady,
    cloudSync?.cloudActiveProfileId,
    cloudSync?.cloudActiveThemeId,
  ]);

  const scheduleCloudProfileSave = useCallback((profile: ShowProfile) => {
    const cleanSnapshot = stripLiveTelemetry(profile);
    const isOnlineNow = typeof navigator === 'undefined' ? true : navigator.onLine;
    const adapter = cloudSyncRef.current;

    if (!isOnlineNow || !adapter?.cloudReady) {
      pendingOfflineProfilesRef.current.set(cleanSnapshot.id, cleanSnapshot);
      setLiveTelemetry((prev) => ({
        ...prev,
        isOnline: isOnlineNow,
        pendingCloudSync: true,
      }));
      return;
    }

    if (cloudSaveTimerRef.current) {
      window.clearTimeout(cloudSaveTimerRef.current);
    }
    cloudSaveTimerRef.current = window.setTimeout(() => {
      cloudSyncRef.current
        ?.onSaveShowPreset(cleanSnapshot)
        .then(() => {
          pendingOfflineProfilesRef.current.delete(cleanSnapshot.id);
          setLiveTelemetry((prev) => ({
            ...prev,
            pendingCloudSync: pendingOfflineProfilesRef.current.size > 0,
          }));
        })
        .catch(() => {
          pendingOfflineProfilesRef.current.set(cleanSnapshot.id, cleanSnapshot);
          setLiveTelemetry((prev) => ({ ...prev, pendingCloudSync: true }));
        });
    }, 400);
  }, []);

  const setActiveProfileId = useCallback((id: string) => {
    setActiveProfileIdState(id);
    lastCloudProfileIdRef.current = id;
    if (cloudSyncRef.current?.cloudReady) {
      cloudSyncRef.current.onSyncPreferences({ activeProfileId: id }).catch(() => {
        // handled inside useCloudAccount
      });
    }
  }, []);

  const notify = useCallback(
    (text: string, tone: 'info' | 'warning' | 'danger' | 'success' = 'info') => {
      setToastMessage({ text, tone });
      if (toastTimerRef.current) window.clearTimeout(toastTimerRef.current);
      toastTimerRef.current = window.setTimeout(() => {
        setToastMessage(null);
      }, 3600);
    },
    []
  );

  // Persist profiles, draft workspace & config to localStorage
  useEffect(() => {
    try {
      localStorage.setItem(STORAGE_KEY_PROFILES, JSON.stringify(profiles));
    } catch {
      // ignore quota errors
    }
  }, [profiles]);

  useEffect(() => {
    try {
      localStorage.setItem(
        STORAGE_KEY_DRAFT_WORKSPACE,
        JSON.stringify(stripLiveTelemetry(draftWorkspace))
      );
    } catch {
      // ignore quota errors
    }
  }, [draftWorkspace]);

  useEffect(() => {
    try {
      localStorage.setItem(STORAGE_KEY_ACTIVE_PROFILE, activeProfileId);
    } catch {
      // ignore
    }
  }, [activeProfileId]);

  useEffect(() => {
    try {
      localStorage.setItem(STORAGE_KEY_WIN_CONFIG, JSON.stringify(winConfig));
    } catch {
      // ignore
    }
    if (typeof document !== 'undefined') {
      document.documentElement.classList.toggle(
        'ultra-light',
        Boolean(winConfig.ultraLightLegacyMode)
      );
    }
  }, [winConfig]);

  useEffect(() => {
    try {
      localStorage.setItem(STORAGE_KEY_CLIENT_PACKAGES, JSON.stringify(clientPackages));
    } catch {
      // ignore
    }
  }, [clientPackages]);

  // Offline-First Local Disk JSON Cache (%APPDATA%/MidiDirector/presets.json in Electron, /api/offline-cache in web)
  useEffect(() => {
    let active = true;
    const bridge = getDesktopBridge();
    const loadPromise = bridge?.loadPresetsFromDisk
      ? bridge.loadPresetsFromDisk()
      : fetch('/api/offline-cache').then((res) => (res.ok ? res.json() : null));

    loadPromise
      .then((payload) => {
        if (!active) return;
        offlineHydratedRef.current = true;
        // eslint-disable-next-line @typescript-eslint/no-explicit-any
        const p = payload as any;
        if (p?.filePath) {
          setLiveTelemetry((prev) => ({
            ...prev,
            offlineCachePath: p.filePath,
            offlineCachedAt: p.data?.cachedAt || prev.offlineCachedAt,
          }));
        }
        if (p?.exists && p.data && p.data.schema === 'midi-director-offline-cache-v2') {
          if (Array.isArray(p.data.profiles) && p.data.profiles.length > 0) {
            setProfiles((prev) => (prev.length === 0 ? p.data.profiles : prev));
          }
          if (Array.isArray(p.data.clientPackages) && p.data.clientPackages.length > 0) {
            setClientPackages((prev) => (prev.length === 0 ? p.data.clientPackages : prev));
          }
          if (
            typeof p.data.activeProfileId === 'string' &&
            p.data.activeProfileId &&
            p.data.winConfig?.launchMinimizedAutoLoadLast !== false
          ) {
            setActiveProfileIdState(p.data.activeProfileId);
          }
        }
      })
      .catch(() => {
        offlineHydratedRef.current = true;
      });
    return () => {
      active = false;
    };
  }, []);

  // Offline-First Local Disk JSON Cache: persist debounced snapshot to %APPDATA%/MidiDirector/presets.json
  useEffect(() => {
    if (!offlineHydratedRef.current) return;
    if (offlineWriteTimerRef.current) {
      window.clearTimeout(offlineWriteTimerRef.current);
    }
    offlineWriteTimerRef.current = window.setTimeout(() => {
      const snapshotPayload = {
        schema: 'midi-director-offline-cache-v2',
        activeProfileId,
        profiles: profiles.map(stripLiveTelemetry),
        clientPackages,
        winConfig,
      };
      const bridge = getDesktopBridge();
      const savePromise = bridge?.savePresetsToDisk
        ? bridge.savePresetsToDisk(snapshotPayload)
        : fetch('/api/offline-cache', {
            method: 'POST',
            headers: { 'Content-Type': 'application/json' },
            body: JSON.stringify(snapshotPayload),
          }).then((res) => (res.ok ? res.json() : null));

      savePromise
        .then((result) => {
          if (result?.cachedAt) {
            setLiveTelemetry((prev) => ({
              ...prev,
              offlineCachedAt: result.cachedAt,
              offlineCachePath: result.filePath || prev.offlineCachePath,
            }));
          }
        })
        .catch(() => {
          // silently retain localStorage copy
        });
    }, 900);
    return () => {
      if (offlineWriteTimerRef.current) {
        window.clearTimeout(offlineWriteTimerRef.current);
      }
    };
  }, [activeProfileId, clientPackages, profiles, winConfig]);

  // Sync active Patchbay ports, routes, Cues & Translators into Electron Main Process Routing Engine
  useEffect(() => {
    const bridge = getDesktopBridge();
    if (!bridge?.syncRoutingWorkspace) return;
    bridge
      .syncRoutingWorkspace({
        ports: activeProfile.ports,
        routes: activeProfile.routes,
        transforms: activeProfile.transforms,
        macros: activeProfile.macros,
      })
      .catch(() => {
        // ignore outside Electron
      });
  }, [activeProfile.ports, activeProfile.routes, activeProfile.transforms, activeProfile.macros]);

  // Online/Offline listener: flush queued offline profile edits to Firestore automatically when Wi-Fi returns
  useEffect(() => {
    const flushPending = () => {
      const online = navigator.onLine;
      setLiveTelemetry((prev) => ({ ...prev, isOnline: online }));
      if (!online || !cloudSyncRef.current?.cloudReady) return;
      const queued = Array.from(pendingOfflineProfilesRef.current.values());
      if (queued.length === 0) return;
      Promise.all(
        queued.map((prof) =>
          cloudSyncRef.current?.onSaveShowPreset(prof).then(() => {
            pendingOfflineProfilesRef.current.delete(prof.id);
          })
        )
      )
        .then(() => {
          setLiveTelemetry((prev) => ({
            ...prev,
            pendingCloudSync: pendingOfflineProfilesRef.current.size > 0,
          }));
        })
        .catch(() => {
          // keep queued for next online window
        });
    };

    window.addEventListener('online', flushPending);
    window.addEventListener('offline', flushPending);
    flushPending();
    return () => {
      window.removeEventListener('online', flushPending);
      window.removeEventListener('offline', flushPending);
    };
  }, [cloudSync?.cloudReady]);

  // Sync Electron Desktop startup & system tray settings when running in Electron
  useEffect(() => {
    const desktopBridge = getDesktopBridge();
    if (desktopBridge?.setStartupSettings) {
      desktopBridge
        .setStartupSettings({
          launchMinimizedOnStartup: Boolean(
            winConfig.launchMinimizedAutoLoadLast ||
              (winConfig.startWithWindows && winConfig.launchMinimizedToTray)
          ),
          autoLoadLastProfile: Boolean(winConfig.launchMinimizedAutoLoadLast),
        })
        .catch(() => {
          // ignore outside Electron
        });
    }
  }, [
    winConfig.launchMinimizedAutoLoadLast,
    winConfig.launchMinimizedToTray,
    winConfig.startWithWindows,
  ]);

  // Apply active theme tokens, light/dark class, and single-color SVG favicon accent
  useEffect(() => {
    const theme = APP_THEMES.find((t) => t.id === activeThemeId) || APP_THEMES[0];
    try {
      localStorage.setItem(STORAGE_KEY_THEME, theme.id);
    } catch {
      // ignore
    }
    if (typeof document !== 'undefined') {
      document.documentElement.dataset.theme = theme.id;
      document.documentElement.classList.toggle('dark', theme.mode === 'dark');

      const favicon = document.querySelector<HTMLLinkElement>('link[rel="icon"]');
      if (favicon) {
        const fillEncoded = encodeURIComponent(theme.swatches.accentSoft);
        favicon.href = `data:image/svg+xml,%3Csvg xmlns='http://www.w3.org/2000/svg' viewBox='0 0 32 32'%3E%3Cdefs%3E%3Cmask id='m'%3E%3Crect width='32' height='32' rx='7' fill='white'/%3E%3Cpath d='M5.2 22.5V9.5H8.2L11.4 15.8L14.6 9.5H17.5V22.5H15V14.2L12.2 19.6H10.6L7.8 14.2V22.5H5.2Z' fill='black'/%3E%3Cpath d='M19.4 9.5H23.1C26.5 9.5 28.4 11.7 28.4 16C28.4 20.3 26.5 22.5 23.1 22.5H19.4V9.5ZM22 11.8V20.2H23C24.9 20.2 25.8 18.9 25.8 16C25.8 13.1 24.9 11.8 23 11.8H22Z' fill='black'/%3E%3C/mask%3E%3C/defs%3E%3Crect width='32' height='32' rx='7' fill='${fillEncoded}' mask='url(%23m)'/%3E%3C/svg%3E`;
      }
    }
  }, [activeThemeId]);

  const selectTheme = useCallback(
    (themeId: AppThemeId) => {
      const theme = APP_THEMES.find((t) => t.id === themeId);
      if (!theme) return;
      setActiveThemeId(theme.id);
      lastCloudThemeIdRef.current = theme.id;
      if (cloudSyncRef.current?.cloudReady) {
        cloudSyncRef.current.onSyncPreferences({ activeThemeId: theme.id }).catch(() => {
          // handled inside useCloudAccount
        });
      }
      notify(`Theme applied: ${theme.name} (${theme.niche})`, 'info');
    },
    [notify]
  );

  // Auto-load integrator client preset if opened from a shared #preset=... link
  useEffect(() => {
    if (typeof window === 'undefined') return;
    const hash = window.location.hash;
    if (!hash.startsWith('#preset=')) return;
    try {
      const encoded = hash.slice('#preset='.length);
      const jsonStr = decodeURIComponent(escape(atob(decodeURIComponent(encoded))));
      const pkg = JSON.parse(jsonStr) as ClientPresetPackage;
      if (pkg && pkg.profile && Array.isArray(pkg.profile.ports)) {
        const importedProfile: ShowProfile = {
          ...pkg.profile,
          id: `client-link-${Date.now()}`,
          name: `${pkg.clientName} (${pkg.venueRoom})`,
        };
        setProfiles((prev) => [...prev, importedProfile]);
        setActiveProfileId(importedProfile.id);
        if (pkg.lockOnClientLoad) {
          setShowLocked(true);
        }
        window.history.replaceState(null, '', window.location.pathname + window.location.search);
        notify(
          `Loaded client preset for "${pkg.clientName}" by ${pkg.integratorCompany}${
            pkg.lockOnClientLoad ? ' (Show Lock armed)' : ''
          }`,
          'success'
        );
      }
    } catch {
      // ignore malformed hash
    }
  }, [notify]);

  const updateCurrentProfile = useCallback(
    (updater: (profile: ShowProfile) => ShowProfile, persistToCloud = false) => {
      const currentId = activeProfileIdRef.current;
      const hasSaved = Boolean(currentId && profilesRef.current.some((p) => p.id === currentId));
      if (!hasSaved) {
        setDraftWorkspace((prev) => updater(prev));
        return;
      }
      setProfiles((prev) =>
        prev.map((p) => {
          if (p.id !== currentId) return p;
          const next = updater(p);
          if (persistToCloud) {
            scheduleCloudProfileSave(next);
          }
          return next;
        })
      );
    },
    [scheduleCloudProfileSave]
  );

  const appendLogs = useCallback((entries: MidiPacketLog[]) => {
    if (monitorPausedRef.current || entries.length === 0) return;
    setLogs((prev) => [...entries, ...prev].slice(0, 250));
  }, []);

  /**
   * Core routing dispatch engine: receives MIDI bytes from any source port,
   * applies transform rules, evaluates all enabled fan-out routes, sends real
   * bytes to attached Web MIDI hardware outputs, updates port/route LEDs, and logs.
   */
  const dispatchMidiFromSource = useCallback(
    (
      sourceId: string,
      rawBytes: number[],
      customSummary?: string
    ) => {
      const profile = activeProfileRef.current;
      const sourcePort = profile.ports.find((p) => p.id === sourceId);
      if (!sourcePort || !sourcePort.connected || sourcePort.muted) return;

      const dispatchStart = performance.now();
      const decoded = decodeMidiBytes(rawBytes);
      const now = Date.now();
      const ts = formatTimestampMs(new Date(now));

      // Apply global Transform Rules
      let effectiveType: MidiMessageType = decoded.type;
      let effectiveChannel: number | null = decoded.channel;
      let effectiveD1 = decoded.data1;
      let effectiveD2 = decoded.data2;
      let transformed = false;
      const hitRuleIds: string[] = [];

      for (const rule of profile.transforms) {
        if (!rule.enabled) continue;
        if (rule.sourcePortId !== 'any' && rule.sourcePortId !== sourceId) continue;
        if (rule.matchType !== effectiveType) continue;
        if (
          rule.matchChannel !== 'all' &&
          effectiveChannel !== null &&
          rule.matchChannel !== effectiveChannel
        ) {
          continue;
        }
        if (rule.matchData1 !== 'any' && rule.matchData1 !== effectiveD1) continue;

        hitRuleIds.push(rule.id);

        if (rule.actionType === 'block') {
          const blockMs = Number(Math.max(0.05, performance.now() - dispatchStart).toFixed(2));
          appendLogs([
            {
              id: `log-${now}-${Math.random().toString(36).slice(2, 7)}`,
              timestamp: ts,
              epochMs: now,
              direction: 'IN',
              sourcePortName: sourcePort.shortName,
              destinationPortName: 'Blocked by Filter',
              channel: effectiveChannel,
              type: effectiveType,
              summary: `${customSummary || decoded.summary} (Filtered)`,
              rawHex: decoded.rawHex,
              latencyMs: blockMs,
              transformed: true,
            },
          ]);
          return;
        }

        transformed = true;
        if (rule.actionType === 'send-osc-udp') {
          const oscPayload = {
            host: rule.oscHost || '127.0.0.1',
            port: rule.oscPort || 8000,
            address: rule.oscAddress || '/midi/cue',
            args:
              rule.oscValue && rule.oscValue.trim() !== ''
                ? [Number.isNaN(Number(rule.oscValue)) ? rule.oscValue.trim() : Number(rule.oscValue)]
                : [effectiveD2],
            sourceLabel: `${sourcePort.shortName} · ${rule.name}`,
          };
          const bridge = getDesktopBridge();
          if (bridge?.sendOscUdp) {
            bridge.sendOscUdp(oscPayload).catch(() => {});
          } else {
            fetch('/api/osc/send', {
              method: 'POST',
              headers: { 'Content-Type': 'application/json' },
              body: JSON.stringify(oscPayload),
            }).catch(() => {});
            appendLogs([
              {
                id: `osc-${now}-${Math.random().toString(36).slice(2, 6)}`,
                timestamp: ts,
                epochMs: now,
                direction: 'OUT',
                sourcePortName: `${sourcePort.shortName} · ${rule.name}`,
                destinationPortName: `OSC ${oscPayload.host}:${oscPayload.port}`,
                channel: null,
                type: 'MSC Cue',
                summary: `OSC TX ${oscPayload.address} ${JSON.stringify(oscPayload.args)}`,
                rawHex: 'OSC UDP',
                latencyMs: Number(Math.max(0.1, performance.now() - dispatchStart).toFixed(2)),
                transformed: true,
              },
            ]);
          }
        } else if (rule.actionType === 'remap-channel') {
          effectiveChannel = rule.targetChannel;
        } else if (rule.actionType === 'convert-to-pc') {
          effectiveType = 'Program Change';
          effectiveChannel = rule.targetChannel;
          effectiveD1 = rule.targetData1;
          effectiveD2 = 0;
        } else if (rule.actionType === 'convert-to-cc') {
          effectiveType = 'Control Change';
          effectiveChannel = rule.targetChannel;
          effectiveD1 = rule.targetData1;
          effectiveD2 = rule.targetData2;
        } else if (rule.actionType === 'scale-velocity' && effectiveType === 'Note On') {
          effectiveD2 = Math.max(1, Math.min(127, rule.targetData2));
        }
      }

      // Find all enabled outgoing fan-out routes from sourceId
      const outgoingRoutes = profile.routes.filter(
        (r) => r.enabled && r.sourceId === sourceId
      );

      const ingressLatencyMs = Number(Math.max(0.05, performance.now() - dispatchStart).toFixed(2));
      const logBatch: MidiPacketLog[] = [
        {
          id: `log-in-${now}-${Math.random().toString(36).slice(2, 7)}`,
          timestamp: ts,
          epochMs: now,
          direction: 'IN',
          sourcePortName: sourcePort.shortName,
          destinationPortName:
            outgoingRoutes.length > 1
              ? `${outgoingRoutes.length} Destinations`
              : outgoingRoutes.length === 1
              ? profile.ports.find((p) => p.id === outgoingRoutes[0].destinationId)
                  ?.shortName || 'Unpatched'
              : 'Unpatched',
          channel: effectiveChannel,
          type: effectiveType,
          summary: customSummary || decoded.summary,
          rawHex: decoded.rawHex,
          latencyMs: ingressLatencyMs,
          transformed,
        },
      ];

      const touchedDestIds = new Set<string>();
      const touchedRouteIds = new Set<string>();
      const measuredByPort = new Map<string, number>();

      const evaluation = midiConnectionManager.evaluateAndDeliverRoutes({
        sourcePort,
        ports: profile.ports,
        routes: profile.routes,
        rawBytes,
        effectiveType,
        effectiveChannel,
        effectiveD1,
        effectiveD2,
        transformed,
        customSummary,
        autoMuteLoopbackStorm: winConfig.autoMuteLoopbackStorm,
        midiAccess: midiAccessRef.current,
        bleCharacteristics: bleCharacteristicsRef.current,
      });

      for (const delivery of evaluation.deliveries) {
        measuredByPort.set(delivery.destinationId, delivery.latencyMs);
        touchedDestIds.add(delivery.destinationId);
        touchedRouteIds.add(delivery.routeId);
        logBatch.push(delivery.log);
      }

      const totalElapsedMs = Number(Math.max(0.05, performance.now() - dispatchStart).toFixed(2));
      recordMeasuredTelemetry(totalElapsedMs, Math.max(1, touchedDestIds.size));
      appendLogs(logBatch);

      // Update live counters, measured latency, and activity timestamps
      updateCurrentProfile((curr) => ({
        ...curr,
        ports: curr.ports.map((p) => {
          if (p.id === sourceId) {
            return {
              ...p,
              packetsIn: p.packetsIn + 1,
              latencyMs: ingressLatencyMs,
              lastActivityAt: now,
            };
          }
          if (touchedDestIds.has(p.id)) {
            return {
              ...p,
              packetsOut: p.packetsOut + 1,
              latencyMs: measuredByPort.get(p.id) ?? totalElapsedMs,
              lastActivityAt: now,
            };
          }
          return p;
        }),
        routes: curr.routes.map((r) =>
          touchedRouteIds.has(r.id)
            ? { ...r, packetCount: r.packetCount + 1, lastTriggeredAt: now }
            : r
        ),
        transforms:
          hitRuleIds.length > 0
            ? curr.transforms.map((t) =>
                hitRuleIds.includes(t.id) ? { ...t, hits: t.hits + 1 } : t
              )
            : curr.transforms,
      }));
    },
    [appendLogs, recordMeasuredTelemetry, updateCurrentProfile, winConfig.autoMuteLoopbackStorm]
  );

  /**
   * Sends real All Notes Off (CC 123) to destination port(s) whenever active routes are severed
   * (disabled, deleted, muted, disconnected, or hot-plug unplugged).
   */
  const flushAllNotesOffForRoutes = useCallback(
    (routesToSever: PatchRoute[], reason: string, portsSnapshot?: MidiPort[]) => {
      const ports = portsSnapshot || activeProfileRef.current.ports;
      const portById = new Map(ports.map((p) => [p.id, p]));
      const severLogs: MidiPacketLog[] = [];

      const bridge = getDesktopBridge();
      for (const route of routesToSever) {
        if (!route.enabled) continue;
        if (bridge?.severRouteAllNotesOff) {
          bridge.severRouteAllNotesOff(route, reason).catch(() => {});
        }
        const srcPort = portById.get(route.sourceId);
        const dstPort = portById.get(route.destinationId);
        const result = midiConnectionManager.sendAllNotesOffForRoute(
          route,
          srcPort,
          dstPort,
          reason,
          {
            midiAccess: midiAccessRef.current,
            bleCharacteristics: bleCharacteristicsRef.current,
          }
        );
        if (result) {
          severLogs.push(result.log);
        }
      }

      if (severLogs.length > 0) {
        appendLogs(severLogs);
      }
      return severLogs.length;
    },
    [appendLogs]
  );

  /**
   * Direct destination fire (used by Multi-Destination Show Macros & Panic All Notes Off)
   */
  const fireMacroCue = useCallback(
    (macro: ShowMacroCue) => {
      const profile = activeProfileRef.current;
      const now = Date.now();
      const ts = formatTimestampMs(new Date(now));
      const newLogs: MidiPacketLog[] = [];
      const touchedDestIds = new Set<string>();
      const bridge = getDesktopBridge();
      if (bridge?.fireMacroNative) {
        bridge.fireMacroNative(macro).catch(() => {});
      }

      for (const step of macro.steps) {
        const destPort = profile.ports.find((p) => p.id === step.destinationId);
        if (!destPort || !destPort.connected || destPort.muted) continue;

        const bytes = encodeMidiBytes(
          step.messageType,
          step.channel,
          step.data1,
          step.data2
        );
        const decoded = decodeMidiBytes(bytes);

        if (destPort.isWebMidiHardware && destPort.webMidiId && midiAccessRef.current) {
          const hwOut = midiAccessRef.current.outputs.get(destPort.webMidiId);
          if (hwOut) {
            try {
              hwOut.send(bytes, step.delayMs ? performance.now() + step.delayMs : undefined);
            } catch {
              // ignore
            }
          }
        }

        touchedDestIds.add(destPort.id);
        newLogs.push({
          id: `macro-${now}-${step.destinationId}-${Math.random().toString(36).slice(2, 6)}`,
          timestamp: ts,
          epochMs: now,
          direction: 'FAN',
          sourcePortName: `Macro · ${macro.hotkey}`,
          destinationPortName: destPort.shortName,
          channel: decoded.channel,
          type: step.messageType,
          summary: step.summary,
          rawHex: decoded.rawHex,
          latencyMs: Number((destPort.latencyMs + (step.delayMs || 0)).toFixed(1)),
        });
      }

      appendLogs(newLogs);

      updateCurrentProfile((curr) => ({
        ...curr,
        ports: curr.ports.map((p) =>
          touchedDestIds.has(p.id)
            ? { ...p, packetsOut: p.packetsOut + 1, lastActivityAt: now }
            : p
        ),
        macros: curr.macros.map((m) =>
          m.id === macro.id ? { ...m, lastFiredAt: now } : m
        ),
      }));

      notify(`Fired "${macro.name}" across ${touchedDestIds.size} destinations`, 'success');
    },
    [appendLogs, notify, updateCurrentProfile]
  );

  /**
   * Broadcast MIDI Panic (CC 123 All Notes Off + CC 120 All Sound Off) to every connected output
   */
  const triggerMidiPanic = useCallback(() => {
    const bridge = getDesktopBridge();
    if (bridge?.triggerMidiPanicNative) {
      bridge.triggerMidiPanicNative().catch(() => {});
    }
    const profile = activeProfileRef.current;
    const now = Date.now();
    const ts = formatTimestampMs(new Date(now));
    const outputPorts = profile.ports.filter(
      (p) => (p.direction === 'output' || p.direction === 'duplex') && p.connected
    );

    const panicLogs: MidiPacketLog[] = [];
    for (const port of outputPorts) {
      const cc123 = encodeMidiBytes('Control Change', 1, 123, 0);
      if (port.isWebMidiHardware && port.webMidiId && midiAccessRef.current) {
        const hwOut = midiAccessRef.current.outputs.get(port.webMidiId);
        if (hwOut) {
          for (let ch = 0; ch < 16; ch++) {
            try {
              hwOut.send([0xb0 | ch, 123, 0]);
              hwOut.send([0xb0 | ch, 120, 0]);
            } catch {
              // ignore
            }
          }
        }
      }
      if (port.isNativeDesktopPort && port.nativePortId) {
        for (let ch = 0; ch < 16; ch++) {
          fetch('/api/midi/send', {
            method: 'POST',
            headers: { 'Content-Type': 'application/json' },
            body: JSON.stringify({ portId: port.nativePortId, bytes: [0xb0 | ch, 123, 0] }),
          }).catch(() => {});
          fetch('/api/midi/send', {
            method: 'POST',
            headers: { 'Content-Type': 'application/json' },
            body: JSON.stringify({ portId: port.nativePortId, bytes: [0xb0 | ch, 120, 0] }),
          }).catch(() => {});
        }
      }
      panicLogs.push({
        id: `panic-${now}-${port.id}`,
        timestamp: ts,
        epochMs: now,
        direction: 'FAN',
        sourcePortName: 'MIDI Panic Bus',
        destinationPortName: port.shortName,
        channel: null,
        type: 'Control Change',
        summary: 'All Notes Off (CC 123) + All Sound Off (CC 120) · Ch 1–16',
        rawHex: decodeMidiBytes(cc123).rawHex,
        latencyMs: port.latencyMs,
      });
    }

    appendLogs(panicLogs);
    recordMeasuredTelemetry(0.15, Math.max(1, outputPorts.length));
    notify(`MIDI Panic sent to ${outputPorts.length} active outputs`, 'danger');
  }, [appendLogs, notify, recordMeasuredTelemetry]);

  /**
   * Pre-Flight Diagnostic Check ("Fire Test Show Cue"):
   * Sends a safe, non-destructive MIDI diagnostic ping (CC 127 val 0 on Ch 16)
   * across every active route and visually highlights every verified destination badge green.
   */
  const runPreFlightDiagnostic = useCallback(() => {
    const profile = activeProfileRef.current;
    const activeRoutes = profile.routes.filter((r) => r.enabled);
    if (activeRoutes.length === 0) {
      notify('No active routes enabled yet. Connect a sender to a destination first.', 'warning');
      return { verifiedCount: 0, routeCount: 0 };
    }

    const diagStart = performance.now();
    const now = Date.now();
    const ts = formatTimestampMs(new Date(now));
    // Safe non-destructive MIDI diagnostic ping (Ch 16 CC 127 value 0)
    const pingBytes = [0xbf, 0x7f, 0x00];
    const pingHex = 'BF 7F 00';

    const verifiedMap: Record<string, DiagnosticDestinationStatus> = {};
    const diagLogs: MidiPacketLog[] = [];
    const touchedSources = new Set<string>();
    const touchedRoutes = new Set<string>();
    const routeCountsByDest = new Map<string, number>();

    for (const route of activeRoutes) {
      const srcPort = profile.ports.find((p) => p.id === route.sourceId);
      const destPort = profile.ports.find((p) => p.id === route.destinationId);
      if (!srcPort || !destPort || !srcPort.connected || !destPort.connected || destPort.muted) {
        continue;
      }

      const hopStart = performance.now();
      if (destPort.isWebMidiHardware && destPort.webMidiId && midiAccessRef.current) {
        const hwOut = midiAccessRef.current.outputs.get(destPort.webMidiId);
        if (hwOut) {
          try {
            hwOut.send(pingBytes);
          } catch {
            continue;
          }
        }
      } else if (destPort.isNativeDesktopPort && destPort.nativePortId) {
        fetch('/api/midi/send', {
          method: 'POST',
          headers: { 'Content-Type': 'application/json' },
          body: JSON.stringify({ portId: destPort.nativePortId, bytes: pingBytes }),
        }).catch(() => {
          // non-blocking desktop send
        });
      }

      const hopMs = Number(Math.max(0.08, performance.now() - hopStart).toFixed(2));
      touchedSources.add(srcPort.id);
      touchedRoutes.add(route.id);
      const nextCount = (routeCountsByDest.get(destPort.id) || 0) + 1;
      routeCountsByDest.set(destPort.id, nextCount);

      verifiedMap[destPort.id] = {
        portId: destPort.id,
        verifiedAt: now,
        latencyMs: hopMs,
        routeCount: nextCount,
      };

      diagLogs.push({
        id: `diag-${now}-${route.id}-${Math.random().toString(36).slice(2, 6)}`,
        timestamp: ts,
        epochMs: now,
        direction: 'FAN',
        sourcePortName: srcPort.shortName,
        destinationPortName: destPort.shortName,
        channel: 16,
        type: 'Control Change',
        summary: 'Pre-Flight Diagnostic Ping (Safe Non-Destructive CC 127)',
        rawHex: pingHex,
        latencyMs: hopMs,
      });
    }

    const verifiedCount = Object.keys(verifiedMap).length;
    const totalMs = Number(Math.max(0.08, performance.now() - diagStart).toFixed(2));

    setDiagnosticVerified(verifiedMap);
    if (diagnosticClearTimerRef.current) {
      window.clearTimeout(diagnosticClearTimerRef.current);
    }
    diagnosticClearTimerRef.current = window.setTimeout(() => {
      setDiagnosticVerified({});
    }, 10_000);

    if (diagLogs.length > 0) {
      appendLogs(diagLogs);
      recordMeasuredTelemetry(totalMs, diagLogs.length);
      updateCurrentProfile((curr) => ({
        ...curr,
        ports: curr.ports.map((p) => {
          if (verifiedMap[p.id]) {
            return {
              ...p,
              packetsOut: p.packetsOut + verifiedMap[p.id].routeCount,
              latencyMs: verifiedMap[p.id].latencyMs,
              lastActivityAt: now,
            };
          }
          if (touchedSources.has(p.id)) {
            return {
              ...p,
              packetsIn: p.packetsIn + 1,
              lastActivityAt: now,
            };
          }
          return p;
        }),
        routes: curr.routes.map((r) =>
          touchedRoutes.has(r.id)
            ? { ...r, packetCount: r.packetCount + 1, lastTriggeredAt: now }
            : r
        ),
      }));
      notify(
        `Pre-Flight Diagnostic OK: ${verifiedCount} destination(s) verified green across ${touchedRoutes.size} active route(s) (${totalMs} ms)`,
        'success'
      );
    } else {
      notify(
        'Pre-Flight Diagnostic skipped: all active route destinations are disconnected or muted.',
        'warning'
      );
    }

    return { verifiedCount, routeCount: touchedRoutes.size };
  }, [appendLogs, notify, recordMeasuredTelemetry, updateCurrentProfile]);

  /**
   * Silent Auto-Reconnect Polling & Native Node.js Desktop MIDI Bridge (/ws/midi):
   * Connects to real OS MIDI endpoints exposed by server.ts / Electron without ever
   * throwing intrusive popup dialogs when USB or network endpoints reconnect.
   */
  useEffect(() => {
    let active = true;
    let ws: WebSocket | null = null;
    let reconnectTimer: number | null = null;

    const applyBackendStatus = (status: {
      driver?: string;
      endpoints?: {
        id: string;
        name: string;
        direction: 'input' | 'output' | 'duplex';
        transport: PortTransport;
        connected: boolean;
        isVirtual: boolean;
      }[];
      silentReconnects?: number;
      lastPollAt?: number;
    }) => {
      if (!active || !status) return;
      const endpoints = Array.isArray(status.endpoints) ? status.endpoints : [];
      const activeEndpoints = endpoints.filter(
        (ep) =>
          !suppressedPortsRef.current.has(`native-${ep.id}`) &&
          !suppressedPortsRef.current.has(ep.id)
      );
      setLiveTelemetry((prev) => ({
        ...prev,
        backendDriver: status.driver || prev.backendDriver,
        backendConnected: true,
        nativeEndpointsCount: activeEndpoints.length,
        silentReconnectCount: status.silentReconnects ?? prev.silentReconnectCount,
        lastPollAt: status.lastPollAt || Date.now(),
      }));

      if (activeEndpoints.length > 0 || activeProfileRef.current.ports.some((p) => p.isNativeDesktopPort)) {
        const mappedNative: MidiPort[] = activeEndpoints.map((ep) => ({
          id: `native-${ep.id}`,
          name: ep.name,
          shortName: ep.name.slice(0, 18),
          transport: ep.transport,
          direction: ep.direction,
          role: ep.isVirtual
            ? 'Native Virtual MIDI Loopback Port'
            : `Native Desktop OS MIDI (${status.driver || 'node'})`,
          connected: ep.connected,
          muted: false,
          isNativeDesktopPort: true,
          nativePortId: ep.id,
          latencyMs: 0,
          packetsIn: 0,
          packetsOut: 0,
          lastActivityAt: 0,
        }));

        let severedOnDisconnect: PatchRoute[] = [];
        let snapshotBeforeDisconnect: MidiPort[] = [];
        updateCurrentProfile((curr) => {
          const reconciled = midiConnectionManager.reconcileHotPlugPorts(
            curr.ports,
            curr.routes,
            mappedNative,
            'native',
            suppressedPortsRef.current
          );
          if (reconciled.disconnectedPorts.length > 0) {
            const discIds = new Set(reconciled.disconnectedPorts.map((p) => p.id));
            severedOnDisconnect = curr.routes.filter(
              (r) => r.enabled && discIds.has(r.sourceId)
            );
            snapshotBeforeDisconnect = curr.ports;
          }
          return reconciled.changed
            ? { ...curr, ports: reconciled.ports, routes: reconciled.routes }
            : curr;
        });
        if (severedOnDisconnect.length > 0) {
          flushAllNotesOffForRoutes(
            severedOnDisconnect,
            'Native Hot-Plug Disconnect',
            snapshotBeforeDisconnect
          );
        }
      }
    };

    const connectMidiSocket = () => {
      if (!active) return;
      try {
        const proto = window.location.protocol === 'https:' ? 'wss:' : 'ws:';
        ws = new WebSocket(`${proto}//${window.location.host}/ws/midi`);
        midiWsRef.current = ws;
        ws.onopen = () => {
          const suppressedList = Array.from(suppressedPortsRef.current);
          if (suppressedList.length > 0 && ws && ws.readyState === WebSocket.OPEN) {
            try {
              ws.send(JSON.stringify({ type: 'midi:suppress', portIds: suppressedList }));
            } catch {
              // ignore transient socket errors
            }
          }
        };
        ws.onmessage = (evt) => {
          try {
            const msg = JSON.parse(evt.data);
            if (msg.type === 'midi:ports' && msg.status) {
              applyBackendStatus(msg.status);
            } else if (msg.type === 'midi:message' && msg.packet?.bytes) {
              const incomingId = `native-${msg.packet.portId}`;
              if (
                !suppressedPortsRef.current.has(incomingId) &&
                !suppressedPortsRef.current.has(String(msg.packet.portId))
              ) {
                dispatchMidiFromSource(incomingId, msg.packet.bytes);
              }
            }
          } catch {
            // ignore malformed frames silently
          }
        };
        ws.onclose = () => {
          if (midiWsRef.current === ws) midiWsRef.current = null;
          if (!active) return;
          setLiveTelemetry((prev) => ({ ...prev, backendConnected: false }));
          reconnectTimer = window.setTimeout(connectMidiSocket, 2000);
        };
        ws.onerror = () => {
          // silent auto-reconnect, no popup dialogs
        };
      } catch {
        reconnectTimer = window.setTimeout(connectMidiSocket, 2000);
      }
    };

    connectMidiSocket();

    // Continuous 2-second silent auto-reconnect polling for unplugged/replugged USB & BLE MIDI devices
    const silentPollTimer = window.setInterval(() => {
      if (!active) return;
      fetch('/api/midi/ports')
        .then((res) => (res.ok ? res.json() : null))
        .then((status) => {
          if (status) applyBackendStatus(status);
        })
        .catch(() => {
          // silent retry on next poll
        });

      // Silently re-bind any replugged Web MIDI USB/hardware ports mid-service via centralized Connection Manager
      const access = midiAccessRef.current;
      if (access) {
        const enumerated = midiConnectionManager.enumerateWebMidiPorts(
          access,
          suppressedPortsRef.current,
          (portId, bytes) => dispatchMidiFromSource(portId, bytes)
        );

        setWebMidiStatus((prev) => ({
          ...prev,
          hardwareInputsCount: enumerated.inputsCount,
          hardwareOutputsCount: enumerated.outputsCount,
        }));

        let reconnectedCount = 0;
        let severedRoutes: PatchRoute[] = [];
        let snapshotPorts: MidiPort[] = [];
        updateCurrentProfile((curr) => {
          const reconciled = midiConnectionManager.reconcileHotPlugPorts(
            curr.ports,
            curr.routes,
            enumerated.ports,
            'webmidi',
            suppressedPortsRef.current
          );
          reconnectedCount = reconciled.connectedNames.length;
          if (reconciled.disconnectedPorts.length > 0) {
            const discIds = new Set(reconciled.disconnectedPorts.map((p) => p.id));
            severedRoutes = curr.routes.filter((r) => r.enabled && discIds.has(r.sourceId));
            snapshotPorts = curr.ports;
          }
          return reconciled.changed
            ? { ...curr, ports: reconciled.ports, routes: reconciled.routes }
            : curr;
        });

        if (severedRoutes.length > 0) {
          flushAllNotesOffForRoutes(severedRoutes, 'USB Hot-Plug Disconnect', snapshotPorts);
        }

        if (reconnectedCount > 0) {
          setLiveTelemetry((prev) => ({
            ...prev,
            silentReconnectCount: prev.silentReconnectCount + reconnectedCount,
            lastPollAt: Date.now(),
          }));
        }
      }

      // Silently re-bind any dropped Bluetooth LE MIDI peripherals mid-service (skipping deleted devices)
      bleDevicesRef.current.forEach((bleDevice, portId) => {
        if (suppressedPortsRef.current.has(portId) || suppressedPortsRef.current.has(bleDevice.id)) {
          return;
        }
        if (bleDevice.gatt && !bleDevice.gatt.connected) {
          bleDevice.gatt
            .connect()
            .then((server) =>
              server
                .getPrimaryService('03b80e5a-ede8-4b33-a751-6ce34ec4c700')
                .then((svc) => svc.getCharacteristic('7772e5db-3868-4112-a1a9-f2669d106bf3'))
            )
            .then((char) => {
              if (suppressedPortsRef.current.has(portId)) return;
              bleCharacteristicsRef.current.set(portId, char);
              updateCurrentProfile((curr) => ({
                ...curr,
                ports: curr.ports.map((p) => (p.id === portId ? { ...p, connected: true } : p)),
              }));
              setLiveTelemetry((prev) => ({
                ...prev,
                silentReconnectCount: prev.silentReconnectCount + 1,
                lastPollAt: Date.now(),
              }));
            })
            .catch(() => {
              // Silent retry on next 2-second poll
            });
        }
      });
    }, 2000);

    // Electron Preload IPC Listeners (Native jzz Ports, Millisecond Live Monitor Stream, Translator Hits, Tray Panic)
    const desktopBridge = getDesktopBridge();
    const unsubNativePorts = desktopBridge?.onNativeMidiPorts?.((status) => {
      // eslint-disable-next-line @typescript-eslint/no-explicit-any
      applyBackendStatus(status as any);
    });
    const unsubMonitor = desktopBridge?.onMonitorEvent?.((logEvent) => {
      appendLogs([logEvent]);
    });
    const unsubTransformHit = desktopBridge?.onTransformHit?.(({ ruleId }) => {
      updateCurrentProfile((curr) => ({
        ...curr,
        transforms: curr.transforms.map((t) =>
          t.id === ruleId ? { ...t, hits: t.hits + 1 } : t
        ),
      }));
    });
    const unsubTrayPanic = desktopBridge?.onTrayPanic?.(() => {
      triggerMidiPanic();
    });

    if (desktopBridge?.getNativeMidiPorts) {
      desktopBridge
        .getNativeMidiPorts()
        .then((status) => {
          // eslint-disable-next-line @typescript-eslint/no-explicit-any
          if (status) applyBackendStatus(status as any);
        })
        .catch(() => {});
    }

    return () => {
      active = false;
      if (reconnectTimer) window.clearTimeout(reconnectTimer);
      window.clearInterval(silentPollTimer);
      unsubNativePorts?.();
      unsubMonitor?.();
      unsubTransformHit?.();
      unsubTrayPanic?.();
      try {
        ws?.close();
      } catch {
        // ignore
      }
    };
  }, [appendLogs, dispatchMidiFromSource, flushAllNotesOffForRoutes, triggerMidiPanic, updateCurrentProfile]);

  /**
   * Centralized MIDI Connection Manager scan & hot-plug subscription:
   * Enumerates all available hardware & virtual MIDI inputs/outputs and binds
   * real-time hot-plug connect/disconnect + saved-route auto-restoration.
   */
  const connectWebMidi = useCallback(
    async (silentOnLaunch = false) => {
      // Zero browser MIDI permission prompts in Electron Desktop: Main Process jzz + auto-approved Electron Web MIDI
      const bridge = getDesktopBridge();
      if (bridge?.isElectron && bridge.rescanNativeMidiPorts) {
        try {
          const status = (await bridge.rescanNativeMidiPorts()) as {
            driver?: string;
            nativeAvailable?: boolean;
            endpoints?: { direction?: string }[];
          } | null;
          const endpoints = Array.isArray(status?.endpoints) ? status.endpoints : [];
          const inputsCount = endpoints.filter(
            (e) => e.direction === 'input' || e.direction === 'duplex'
          ).length;
          const outputsCount = endpoints.filter(
            (e) => e.direction === 'output' || e.direction === 'duplex'
          ).length;

          // If Node-level jzz found hardware ports directly, use them and return immediately.
          // Otherwise fall through to Electron's auto-approved Web MIDI (zero permission popups).
          if (status?.nativeAvailable && endpoints.length > 0) {
            setWebMidiStatus({
              supported: true,
              permission: 'granted',
              hardwareInputsCount: inputsCount,
              hardwareOutputsCount: outputsCount,
            });
            midiConnectionManager.recordEvent(
              'scan',
              silentOnLaunch ? 'Native Main Process Scan' : 'Manual Native Scan',
              `Electron Main Process (${status.driver || 'jzz'}) scanned ${inputsCount} input(s) and ${outputsCount} output(s) with zero prompts.`
            );
            if (!silentOnLaunch) {
              notify(
                `Scanned ${inputsCount} native input(s) and ${outputsCount} output(s) via Electron (${status.driver || 'jzz'}).`,
                'success'
              );
            }
            return;
          }
        } catch {
          // fall through to zero-prompt Electron Web MIDI
        }
      }

      const { access, permission } = await midiConnectionManager.requestWebMidiAccess();

      if (!access) {
        setWebMidiStatus({
          supported: permission !== 'unsupported',
          permission,
          hardwareInputsCount: 0,
          hardwareOutputsCount: 0,
        });
        if (!silentOnLaunch) {
          notify(
            permission === 'unsupported'
              ? 'Web MIDI API is not available in this browser environment.'
              : 'Web MIDI permission declined. Virtual loopback, Wi-Fi rtpMIDI, Bluetooth, Dante, and NDI remain active.',
            'warning'
          );
        }
        return;
      }

      midiAccessRef.current = access;

      const syncHardwarePorts = (showStatusToast = false, triggerLabel = 'Scan') => {
        const enumerated = midiConnectionManager.enumerateWebMidiPorts(
          access,
          suppressedPortsRef.current,
          (portId, bytes) => dispatchMidiFromSource(portId, bytes)
        );

        setWebMidiStatus({
          supported: true,
          permission: 'granted',
          hardwareInputsCount: enumerated.inputsCount,
          hardwareOutputsCount: enumerated.outputsCount,
        });

        let severedOnUnplug: PatchRoute[] = [];
        let portsBeforeUnplug: MidiPort[] = [];
        let restoredCount = 0;

        updateCurrentProfile((curr) => {
          const reconciled = midiConnectionManager.reconcileHotPlugPorts(
            curr.ports,
            curr.routes,
            enumerated.ports,
            'webmidi',
            suppressedPortsRef.current
          );
          restoredCount = reconciled.restoredRoutes.length;
          if (reconciled.disconnectedPorts.length > 0) {
            const discIds = new Set(reconciled.disconnectedPorts.map((p) => p.id));
            severedOnUnplug = curr.routes.filter((r) => r.enabled && discIds.has(r.sourceId));
            portsBeforeUnplug = curr.ports;
          }
          return reconciled.changed
            ? { ...curr, ports: reconciled.ports, routes: reconciled.routes }
            : curr;
        });

        if (severedOnUnplug.length > 0) {
          flushAllNotesOffForRoutes(
            severedOnUnplug,
            'Hot-Plug Device Unplugged',
            portsBeforeUnplug
          );
        }

        if (triggerLabel === 'Launch Scan' || triggerLabel === 'Manual Scan') {
          midiConnectionManager.recordEvent(
            'scan',
            `${triggerLabel} Complete`,
            `Enumerated ${enumerated.inputsCount} input(s) and ${enumerated.outputsCount} output(s) via Web MIDI.`
          );
        }

        if (restoredCount > 0) {
          notify(
            `Hot-plug restored ${restoredCount} saved MIDI route(s) automatically.`,
            'success'
          );
        } else if (showStatusToast) {
          if (enumerated.ports.length > 0) {
            notify(
              `Scanned ${enumerated.inputsCount} MIDI input(s) and ${enumerated.outputsCount} output(s).`,
              'success'
            );
          } else {
            notify(
              'MIDI Connection Manager ready — no active hardware/virtual Web MIDI ports detected yet.',
              'info'
            );
          }
        }
      };

      syncHardwarePorts(!silentOnLaunch, silentOnLaunch ? 'Launch Scan' : 'Manual Scan');
      access.onstatechange = () => syncHardwarePorts(false, 'Hot-Plug');
    },
    [dispatchMidiFromSource, flushAllNotesOffForRoutes, notify, updateCurrentProfile]
  );

  // Requirement (1): Automatically scan & list all available hardware & virtual MIDI inputs/outputs on launch
  const autoScanStartedRef = useRef(false);
  useEffect(() => {
    if (autoScanStartedRef.current) return;
    autoScanStartedRef.current = true;
    connectWebMidi(true).catch(() => {
      // silent fallback if browser requires user gesture
    });
  }, [connectWebMidi]);

  /**
   * Pair real Bluetooth LE MIDI peripherals via browser Web Bluetooth API
   * using the standard MIDI-over-BLE GATT Service UUID (03B80E5A-EDE8-4B33-A751-6CE34EC4C700)
   */
  const connectBluetoothMidi = useCallback(async () => {
    const bridge = getDesktopBridge();
    if (bridge?.isElectron && bridge.startBleScan) {
      try {
        const res = await bridge.startBleScan();
        notify(res.message, res.ok ? 'success' : 'info');
      } catch {
        notify('Native BLE MIDI scan unavailable on this Bluetooth adapter.', 'info');
      }
      return;
    }

    const navWithBt = navigator as Navigator & {
      bluetooth?: {
        requestDevice: (opts: {
          filters?: { services: string[] }[];
          acceptAllDevices?: boolean;
          optionalServices?: string[];
        }) => Promise<{
          id: string;
          name?: string;
          gatt?: {
            connected: boolean;
            disconnect?: () => void;
            connect: () => Promise<{
              getPrimaryService: (uuid: string) => Promise<{
                getCharacteristic: (uuid: string) => Promise<{
                  writeValueWithoutResponse?: (data: BufferSource) => Promise<void>;
                  writeValue?: (data: BufferSource) => Promise<void>;
                }>;
              }>;
            }>;
          };
        }>;
      };
    };

    if (!navWithBt.bluetooth) {
      notify(
        'Web Bluetooth scanner requires Chrome/Edge over HTTPS — you can still pair any BLE MIDI device manually below.',
        'info'
      );
      return;
    }

    try {
      const device = await navWithBt.bluetooth.requestDevice({
        filters: [{ services: ['03b80e5a-ede8-4b33-a751-6ce34ec4c700'] }],
      });
      const label = device.name || 'Bluetooth LE MIDI Device';
      const portId = `ble-live-${device.id}`;
      // Explicit user pairing via OS chooser re-enables auto-reconnect for this specific BLE device
      if (suppressedPortsRef.current.has(portId) || suppressedPortsRef.current.has(device.id)) {
        const nextSet = new Set(suppressedPortsRef.current);
        nextSet.delete(portId);
        nextSet.delete(device.id);
        const nextArr = Array.from(nextSet);
        suppressedPortsRef.current = nextSet;
        setSuppressedPortIds(nextArr);
        try {
          localStorage.setItem(STORAGE_KEY_SUPPRESSED_PORTS, JSON.stringify(nextArr));
        } catch {
          // ignore
        }
      }
      bleDevicesRef.current.set(portId, device);

      if (device.gatt) {
        try {
          const gattServer = await device.gatt.connect();
          const service = await gattServer.getPrimaryService('03b80e5a-ede8-4b33-a751-6ce34ec4c700');
          const characteristic = await service.getCharacteristic(
            '7772e5db-3868-4112-a1a9-f2669d106bf3'
          );
          bleCharacteristicsRef.current.set(portId, characteristic);
        } catch {
          // Will silently auto-reconnect on the 2-second poll
        }
      }

      const newBlePort: MidiPort = {
        id: portId,
        name: `${label} (BLE)`,
        shortName: label.slice(0, 16),
        transport: 'bluetooth',
        direction: 'duplex',
        role: 'Live Bluetooth LE MIDI Peripheral (GATT 03B80E5A)',
        connected: true,
        muted: false,
        latencyMs: 5.8,
        signalStrengthDbm: -52,
        bleDeviceId: device.id,
        packetsIn: 0,
        packetsOut: 0,
        lastActivityAt: Date.now(),
      };
      updateCurrentProfile((curr) => {
        if (curr.ports.some((p) => p.id === newBlePort.id)) return curr;
        return { ...curr, ports: [...curr.ports, newBlePort] };
      }, true);
      notify(`Paired Bluetooth LE MIDI device "${label}"`, 'success');
    } catch {
      notify('Bluetooth pairing canceled or no BLE MIDI device selected.', 'info');
    }
  }, [notify, updateCurrentProfile]);

  /**
   * Direct Standalone Pad MIDI Broadcast:
   * Fires MIDI directly out to every connected WebMIDI output & paired Bluetooth LE MIDI device
   * (without needing a desktop booth PC), plus logs to Live Monitor and triggers routed ports.
   */
  const sendStandalonePadMidi = useCallback(
    (bytes: number[], summary: string) => {
      const start = performance.now();
      let hardwareSent = 0;

      // 1. Send directly to every open non-deleted WebMIDI hardware output
      if (midiAccessRef.current) {
        for (const out of midiAccessRef.current.outputs.values()) {
          if (suppressedPortsRef.current.has(`webmidi-out-${out.id}`)) continue;
          if (out.state === 'connected') {
            try {
              out.send(bytes);
              hardwareSent += 1;
            } catch {
              // ignore transient USB write errors
            }
          }
        }
      }

      // 2. Send directly to every paired Bluetooth LE MIDI characteristic (BLE-MIDI 2-byte header + payload)
      if (bleCharacteristicsRef.current.size > 0) {
        const blePacket = new Uint8Array([0x80, 0x80, ...bytes]);
        for (const char of bleCharacteristicsRef.current.values()) {
          const writer = char.writeValueWithoutResponse || char.writeValue;
          if (writer) {
            writer.call(char, blePacket).catch(() => {
              // silent retry handled by 2s BLE poll
            });
            hardwareSent += 1;
          }
        }
      }

      // 3. Also route through active profile if a sender exists
      const profile = activeProfileRef.current;
      const firstSender = profile.ports.find(
        (p) => (p.direction === 'input' || p.direction === 'duplex') && p.connected && !p.muted
      );
      if (firstSender) {
        dispatchMidiFromSource(firstSender.id, bytes, summary);
      } else {
        const now = Date.now();
        const decoded = decodeMidiBytes(bytes);
        const latencyMs = Number(Math.max(0.1, performance.now() - start).toFixed(2));
        appendLogs([
          {
            id: `pad-${now}-${Math.random().toString(36).slice(2, 6)}`,
            timestamp: formatTimestampMs(new Date(now)),
            epochMs: now,
            direction: 'OUT',
            sourcePortName: 'Standalone Pad',
            destinationPortName: hardwareSent > 0 ? `${hardwareSent} Hardware Out` : 'Local MIDI Bus',
            channel: decoded.channel,
            type: decoded.type,
            summary,
            rawHex: decoded.rawHex,
            latencyMs,
          },
        ]);
        recordMeasuredTelemetry(latencyMs, 1);
      }

      return hardwareSent;
    },
    [appendLogs, dispatchMidiFromSource, recordMeasuredTelemetry]
  );

  /**
   * Simultaneous Many-to-Many Merge & Fan-Out Burst:
   * Fires cues from multiple sender devices at the exact same instant so users can verify
   * multi-device merging into one or multiple destinations simultaneously.
   */
  const dispatchSimultaneousMultiSource = useCallback(
    (sourceIds: string[]) => {
      const profile = activeProfileRef.current;
      const validIds = sourceIds.filter((id) =>
        profile.ports.some((p) => p.id === id && p.connected && !p.muted)
      );
      if (validIds.length === 0) {
        notify('Select at least one connected sender to run a simultaneous multi-device test.', 'warning');
        return;
      }

      const uniqueDestinations = new Set<string>();
      validIds.forEach((srcId, idx) => {
        const port = profile.ports.find((p) => p.id === srcId);
        if (!port) return;
        const outgoing = profile.routes.filter((r) => r.enabled && r.sourceId === srcId);
        outgoing.forEach((r) => uniqueDestinations.add(r.destinationId));
        const bytes = encodeMidiBytes('Note On', (idx % 4) + 1, 60 + idx * 2, 120);
        dispatchMidiFromSource(
          srcId,
          bytes,
          `Simultaneous Multi-Source Merge (${port.shortName})`
        );
      });

      notify(
        `Simultaneous burst: ${validIds.length} senders merged into ${uniqueDestinations.size} destination(s) at once`,
        'success'
      );
    },
    [dispatchMidiFromSource, notify]
  );

  /**
   * Toggle a matrix crosspoint route between sourceId and destinationId.
   * - Blocks self-loops (same port OR same physical/virtual device IN->OUT) and cycles
   * - Automatically sends All Notes Off (CC 123) whenever an active route is severed
   */
  const toggleMatrixRoute = useCallback(
    (sourceId: string, destinationId: string) => {
      if (showLocked) {
        notify('Show Lock is armed — unlock in the sidebar before changing patchbay routes.', 'warning');
        return;
      }

      const currProfile = activeProfileRef.current;
      const existing = currProfile.routes.find(
        (r) => r.sourceId === sourceId && r.destinationId === destinationId
      );

      // If turning ON or creating a new route, strictly prevent feedback loops first
      const willEnable = existing ? !existing.enabled : true;
      if (willEnable) {
        const loopCheck = midiConnectionManager.checkFeedbackLoop(
          sourceId,
          destinationId,
          currProfile.routes,
          currProfile.ports,
          true
        );
        if (loopCheck.blocked) {
          notify(loopCheck.reason, 'danger');
          return;
        }
      } else if (existing && existing.enabled) {
        // Requirement (5): Send All Notes Off (CC 123) whenever an active route is severed
        flushAllNotesOffForRoutes([existing], 'Route Severed');
      }

      updateCurrentProfile((curr) => {
        const target = curr.routes.find(
          (r) => r.sourceId === sourceId && r.destinationId === destinationId
        );

        if (target) {
          const nextEnabled = !target.enabled;
          return {
            ...curr,
            routes: curr.routes.map((r) =>
              r.id === target.id
                ? { ...r, enabled: nextEnabled, loopWarning: false }
                : r
            ),
          };
        }

        const newRoute: PatchRoute = {
          id: `rt-${Date.now()}-${Math.random().toString(36).slice(2, 5)}`,
          sourceId,
          destinationId,
          enabled: true,
          filter: { ...DEFAULT_ROUTE_FILTER },
          packetCount: 0,
          lastTriggeredAt: 0,
          loopWarning: false,
        };
        return { ...curr, routes: [...curr.routes, newRoute] };
      }, true);
    },
    [flushAllNotesOffForRoutes, notify, showLocked, updateCurrentProfile]
  );

  /**
   * Explicitly sever & delete a route while immediately sending All Notes Off (CC 123)
   */
  const severRoute = useCallback(
    (routeId: string) => {
      if (showLocked) {
        notify('Show Lock is armed — unlock before severing routes.', 'warning');
        return;
      }
      const route = activeProfileRef.current.routes.find((r) => r.id === routeId);
      if (!route) return;
      if (route.enabled) {
        flushAllNotesOffForRoutes([route], 'Route Deleted');
      }
      updateCurrentProfile(
        (curr) => ({
          ...curr,
          routes: curr.routes.filter((r) => r.id !== routeId),
        }),
        true
      );
      notify('Route severed — All Notes Off (CC 123) sent to destination.', 'info');
    },
    [flushAllNotesOffForRoutes, notify, showLocked, updateCurrentProfile]
  );

  const updateRouteFilter = useCallback(
    (routeId: string, filter: RouteFilterConfig, label?: string) => {
      if (showLocked) {
        notify('Show Lock is armed — unlock before modifying route filters.', 'warning');
        return;
      }
      updateCurrentProfile(
        (curr) => ({
          ...curr,
          routes: curr.routes.map((r) =>
            r.id === routeId ? { ...r, filter, label: label ?? r.label } : r
          ),
        }),
        true
      );
      notify('Route filter and channel mapping updated.', 'success');
    },
    [notify, showLocked, updateCurrentProfile]
  );

  const addPort = useCallback(
    (port: Omit<MidiPort, 'id' | 'packetsIn' | 'packetsOut' | 'lastActivityAt'>) => {
      if (showLocked) {
        notify('Show Lock is armed — unlock before adding new ports.', 'warning');
        return;
      }
      const created: MidiPort = {
        ...port,
        id: `port-${Date.now()}-${Math.random().toString(36).slice(2, 5)}`,
        packetsIn: 0,
        packetsOut: 0,
        lastActivityAt: 0,
      };
      updateCurrentProfile(
        (curr) => ({
          ...curr,
          ports: [...curr.ports, created],
        }),
        true
      );
      notify(`Created ${created.name}`, 'success');
    },
    [notify, showLocked, updateCurrentProfile]
  );

  const togglePortMute = useCallback(
    (portId: string) => {
      const currProfile = activeProfileRef.current;
      const targetPort = currProfile.ports.find((p) => p.id === portId);
      if (targetPort && !targetPort.muted) {
        const affected = currProfile.routes.filter(
          (r) => r.enabled && (r.sourceId === portId || r.destinationId === portId)
        );
        if (affected.length > 0) {
          flushAllNotesOffForRoutes(affected, `Port Muted (${targetPort.shortName})`);
        }
      }
      updateCurrentProfile(
        (curr) => ({
          ...curr,
          ports: curr.ports.map((p) =>
            p.id === portId ? { ...p, muted: !p.muted } : p
          ),
        }),
        true
      );
    },
    [flushAllNotesOffForRoutes, updateCurrentProfile]
  );

  const togglePortConnected = useCallback(
    (portId: string) => {
      if (showLocked) {
        notify('Show Lock is armed — unlock before disconnecting ports.', 'warning');
        return;
      }
      const currProfile = activeProfileRef.current;
      const targetPort = currProfile.ports.find((p) => p.id === portId);
      if (targetPort && targetPort.connected) {
        const affected = currProfile.routes.filter(
          (r) => r.enabled && (r.sourceId === portId || r.destinationId === portId)
        );
        if (affected.length > 0) {
          flushAllNotesOffForRoutes(affected, `Port Disconnected (${targetPort.shortName})`);
        }
      }
      updateCurrentProfile(
        (curr) => ({
          ...curr,
          ports: curr.ports.map((p) =>
            p.id === portId ? { ...p, connected: !p.connected } : p
          ),
        }),
        true
      );
    },
    [flushAllNotesOffForRoutes, notify, showLocked, updateCurrentProfile]
  );

  const disableAutoReconnectForPorts = useCallback((portsToSuppress: MidiPort[]) => {
    if (portsToSuppress.length === 0) return;

    const nextSet = new Set(suppressedPortsRef.current);
    const nativeIdsToSuppress: string[] = [];

    for (const port of portsToSuppress) {
      nextSet.add(port.id);

      if (port.nativePortId) {
        nextSet.add(port.nativePortId);
        nativeIdsToSuppress.push(port.nativePortId);
      } else if (port.isNativeDesktopPort) {
        nativeIdsToSuppress.push(port.id);
      }

      // Immediately detach Web MIDI hardware input listener so it cannot fire or auto-reconnect
      if (port.isWebMidiHardware && port.webMidiId && midiAccessRef.current) {
        const hwIn = midiAccessRef.current.inputs.get(port.webMidiId);
        if (hwIn) {
          hwIn.onmidimessage = null;
        }
      }

      // Disconnect and remove Bluetooth LE MIDI device from the 2-second auto-reconnect map
      if (port.bleDeviceId) {
        nextSet.add(port.bleDeviceId);
      }
      const bleDev = bleDevicesRef.current.get(port.id);
      if (bleDev) {
        try {
          if (bleDev.gatt?.connected) {
            bleDev.gatt.disconnect?.();
          }
        } catch {
          // ignore disconnect errors
        }
        bleDevicesRef.current.delete(port.id);
      }
      bleCharacteristicsRef.current.delete(port.id);
    }

    const nextArr = Array.from(nextSet);
    suppressedPortsRef.current = nextSet;
    setSuppressedPortIds(nextArr);
    try {
      localStorage.setItem(STORAGE_KEY_SUPPRESSED_PORTS, JSON.stringify(nextArr));
    } catch {
      // ignore storage errors
    }

    // Notify Node.js / Electron desktop MIDI backend to stop polling & release OS handles
    const backendIds = nativeIdsToSuppress.length > 0
      ? nativeIdsToSuppress
      : portsToSuppress.map((p) => p.id);
    const bridge = getDesktopBridge();
    if (bridge?.suppressNativePorts) {
      bridge.suppressNativePorts(backendIds).catch(() => {});
    }
    if (midiWsRef.current && midiWsRef.current.readyState === WebSocket.OPEN) {
      try {
        midiWsRef.current.send(JSON.stringify({ type: 'midi:suppress', portIds: backendIds }));
      } catch {
        // fallback to HTTP below
      }
    }
    fetch('/api/midi/suppress', {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ portIds: backendIds }),
    }).catch(() => {
      // ignore offline/browser-only errors
    });
  }, []);

  const restoreDeletedAutoReconnect = useCallback(() => {
    suppressedPortsRef.current = new Set();
    setSuppressedPortIds([]);
    try {
      localStorage.removeItem(STORAGE_KEY_SUPPRESSED_PORTS);
    } catch {
      // ignore
    }
    if (midiWsRef.current && midiWsRef.current.readyState === WebSocket.OPEN) {
      try {
        midiWsRef.current.send(JSON.stringify({ type: 'midi:unsuppress', clearAll: true }));
      } catch {
        // ignore
      }
    }
    fetch('/api/midi/unsuppress', {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ clearAll: true }),
    }).catch(() => {
      // ignore
    });
    notify('Re-enabled auto-reconnect for previously deleted MIDI devices.', 'success');
  }, [notify]);

  const deletePort = useCallback(
    (portId: string) => {
      if (showLocked) {
        notify('Show Lock is armed — unlock before removing MIDI devices.', 'warning');
        return;
      }
      const removedPort = activeProfileRef.current.ports.find((p) => p.id === portId);
      const affectedRoutes = activeProfileRef.current.routes.filter(
        (r) => r.sourceId === portId || r.destinationId === portId
      );
      const removedRoutesCount = affectedRoutes.length;

      // Send CC 123 All Notes Off before severing routes attached to the deleted device
      if (affectedRoutes.length > 0) {
        flushAllNotesOffForRoutes(
          affectedRoutes,
          `Device Deleted (${removedPort?.shortName || portId})`
        );
      }

      if (removedPort) {
        disableAutoReconnectForPorts([removedPort]);
      }

      updateCurrentProfile(
        (curr) => ({
          ...curr,
          ports: curr.ports.filter((p) => p.id !== portId),
          routes: curr.routes.filter(
            (r) => r.sourceId !== portId && r.destinationId !== portId
          ),
          transforms: curr.transforms.filter((t) => t.sourcePortId !== portId),
          macros: curr.macros.map((m) => ({
            ...m,
            steps: m.steps.filter((s) => s.destinationId !== portId),
          })),
        }),
        true
      );
      setDiagnosticVerified((prev) => {
        if (!prev[portId]) return prev;
        const next = { ...prev };
        delete next[portId];
        return next;
      });
      notify(
        removedPort
          ? `Deleted "${removedPort.name}"${
              removedRoutesCount > 0 ? ` and ${removedRoutesCount} attached route(s) (CC 123 sent)` : ''
            } — auto-reconnect disabled.`
          : 'MIDI device removed — auto-reconnect disabled.',
        'info'
      );
    },
    [disableAutoReconnectForPorts, flushAllNotesOffForRoutes, notify, showLocked, updateCurrentProfile]
  );

  const clearAllPorts = useCallback(
    (keepDetectedHardware = false) => {
      if (showLocked) {
        notify('Show Lock is armed — unlock before clearing devices.', 'warning');
        return;
      }
      const removedPorts = keepDetectedHardware
        ? activeProfileRef.current.ports.filter(
            (p) => !p.isWebMidiHardware && !p.isNativeDesktopPort
          )
        : activeProfileRef.current.ports;
      const removedIdSet = new Set(removedPorts.map((p) => p.id));
      const severedRoutes = activeProfileRef.current.routes.filter(
        (r) => r.enabled && (removedIdSet.has(r.sourceId) || removedIdSet.has(r.destinationId))
      );
      if (severedRoutes.length > 0) {
        flushAllNotesOffForRoutes(severedRoutes, 'Workspace Cleared');
      }
      if (removedPorts.length > 0) {
        disableAutoReconnectForPorts(removedPorts);
      }

      updateCurrentProfile(
        (curr) => {
          const keptPorts = keepDetectedHardware
            ? curr.ports.filter((p) => p.isWebMidiHardware || p.isNativeDesktopPort)
            : [];
          const keptIds = new Set(keptPorts.map((p) => p.id));
          return {
            ...curr,
            ports: keptPorts,
            routes: curr.routes.filter(
              (r) => keptIds.has(r.sourceId) && keptIds.has(r.destinationId)
            ),
            transforms: curr.transforms.filter(
              (t) => t.sourcePortId === 'any' || keptIds.has(t.sourcePortId)
            ),
            macros: curr.macros
              .map((m) => ({
                ...m,
                steps: m.steps.filter((s) => keptIds.has(s.destinationId)),
              }))
              .filter((m) => m.steps.length > 0),
          };
        },
        true
      );
      setDiagnosticVerified({});
      notify(
        keepDetectedHardware
          ? 'Cleared all sample devices — real detected hardware ports kept.'
          : 'Cleared all MIDI devices and routes (CC 123 sent) — auto-reconnect disabled.',
        'success'
      );
    },
    [disableAutoReconnectForPorts, flushAllNotesOffForRoutes, notify, showLocked, updateCurrentProfile]
  );

  const addTransformRule = useCallback(
    (rule: Omit<TransformRule, 'id' | 'hits'>) => {
      if (showLocked) {
        notify('Show Lock is armed — unlock before editing transform rules.', 'warning');
        return;
      }
      updateCurrentProfile(
        (curr) => ({
          ...curr,
          transforms: [
            ...curr.transforms,
            {
              ...rule,
              id: `tr-${Date.now()}`,
              hits: 0,
            },
          ],
        }),
        true
      );
      notify(`Added transform rule "${rule.name}"`, 'success');
    },
    [notify, showLocked, updateCurrentProfile]
  );

  const toggleTransformRule = useCallback(
    (ruleId: string) => {
      if (showLocked) {
        notify('Show Lock is armed — unlock before toggling rules.', 'warning');
        return;
      }
      updateCurrentProfile(
        (curr) => ({
          ...curr,
          transforms: curr.transforms.map((t) =>
            t.id === ruleId ? { ...t, enabled: !t.enabled } : t
          ),
        }),
        true
      );
    },
    [notify, showLocked, updateCurrentProfile]
  );

  const deleteTransformRule = useCallback(
    (ruleId: string) => {
      if (showLocked) {
        notify('Show Lock is armed — unlock before deleting rules.', 'warning');
        return;
      }
      updateCurrentProfile(
        (curr) => ({
          ...curr,
          transforms: curr.transforms.filter((t) => t.id !== ruleId),
        }),
        true
      );
    },
    [notify, showLocked, updateCurrentProfile]
  );

  const createCustomProfile = useCallback(
    (name: string, venue: string, startBlank = false) => {
      const base = activeProfileRef.current;
      const nextProfile: ShowProfile = startBlank
        ? {
            id: `show-${Date.now()}`,
            name: name.trim() || 'My Booth Rig',
            venue: venue.trim() || 'Empty Workspace · Add Real Devices',
            description: 'Clean blank workspace with zero sample devices.',
            ports: [],
            routes: [],
            transforms: [],
            macros: [],
          }
        : {
            ...base,
            id: `show-${Date.now()}`,
            name: name.trim() || 'Untitled Booth Show',
            venue: venue.trim() || 'Custom Production Rig',
            description: 'Custom saved booth snapshot.',
          };
      setProfiles((prev) => [...prev, nextProfile]);
      setActiveProfileId(nextProfile.id);
      if (cloudSyncRef.current?.cloudReady) {
        cloudSyncRef.current.onSaveShowPreset(stripLiveTelemetry(nextProfile)).catch(() => {
          // handled inside useCloudAccount
        });
      }
      notify(
        startBlank
          ? `Created empty show profile "${nextProfile.name}"`
          : `Saved new show profile "${nextProfile.name}" to cloud`,
        'success'
      );
    },
    [notify, setActiveProfileId]
  );

  const deleteProfile = useCallback(
    (profileId: string) => {
      if (showLocked) {
        notify('Show Lock is armed — unlock before deleting show profiles.', 'warning');
        return;
      }
      const target = profiles.find((p) => p.id === profileId);
      if (!target) return;

      const remaining = profiles.filter((p) => p.id !== profileId);
      pendingOfflineProfilesRef.current.delete(profileId);

      if (cloudSyncRef.current?.cloudReady) {
        cloudSyncRef.current.onDeleteShowPreset(profileId).catch(() => {
          // handled inside useCloudAccount
        });
      }

      if (remaining.length === 0) {
        setProfiles([]);
        setActiveProfileId('');
        setDraftWorkspace(EMPTY_WORKSPACE_PROFILE);
        notify(`Deleted "${target.name}" — workspace is now completely empty.`, 'info');
      } else {
        setProfiles(remaining);
        if (activeProfileRef.current.id === profileId) {
          setActiveProfileId(remaining[0].id);
        }
        notify(`Deleted show profile "${target.name}".`, 'info');
      }
      setDiagnosticVerified({});
    },
    [notify, profiles, setActiveProfileId, showLocked]
  );

  const loadStarterTemplate = useCallback(
    (template: ShowProfile) => {
      if (showLocked) {
        notify('Show Lock is armed — unlock before loading a starter template.', 'warning');
        return;
      }
      const cloned: ShowProfile = {
        ...JSON.parse(JSON.stringify(template)),
        id: `tpl-${template.id}-${Date.now().toString(36)}`,
      };
      setProfiles((prev) => [...prev, cloned]);
      setActiveProfileId(cloned.id);
      if (cloudSyncRef.current?.cloudReady) {
        cloudSyncRef.current.onSaveShowPreset(stripLiveTelemetry(cloned)).catch(() => {
          // handled inside useCloudAccount
        });
      }
      notify(`Loaded starter template "${cloned.name}"`, 'success');
    },
    [notify, setActiveProfileId, showLocked]
  );

  const startEmptyWorkspace = useCallback(() => {
    if (showLocked) {
      notify('Show Lock is armed — unlock before resetting to an empty workspace.', 'warning');
      return;
    }
    const activeRoutes = activeProfileRef.current.routes.filter((r) => r.enabled);
    if (activeRoutes.length > 0) {
      flushAllNotesOffForRoutes(activeRoutes, 'Workspace Reset');
    }
    if (activeProfileRef.current.ports.length > 0) {
      disableAutoReconnectForPorts(activeProfileRef.current.ports);
    }
    const existingIds = profiles.map((p) => p.id);
    pendingOfflineProfilesRef.current.clear();
    setProfiles([]);
    setActiveProfileId('');
    setDraftWorkspace(EMPTY_WORKSPACE_PROFILE);
    setDiagnosticVerified({});

    if (cloudSyncRef.current?.cloudReady) {
      for (const oldId of existingIds) {
        cloudSyncRef.current.onDeleteShowPreset(oldId).catch(() => {});
      }
    }
    notify('Cleared all presets & devices (CC 123 sent) — auto-reconnect disabled.', 'success');
  }, [disableAutoReconnectForPorts, flushAllNotesOffForRoutes, notify, profiles, setActiveProfileId, showLocked]);

  const exportShowJson = useCallback(() => {
    const payload = {
      schema: 'midi-director-show-v1',
      exportedAt: new Date().toISOString(),
      windowsConfig: winConfig,
      profile: activeProfileRef.current,
    };
    const blob = new Blob([JSON.stringify(payload, null, 2)], {
      type: 'application/json',
    });
    const url = URL.createObjectURL(blob);
    const a = document.createElement('a');
    a.href = url;
    a.download = `${activeProfileRef.current.id}.mididirector.json`;
    a.click();
    URL.revokeObjectURL(url);
    notify('Exported booth show file (.mididirector.json)', 'success');
  }, [notify, winConfig]);

  const importShowJson = useCallback(
    (jsonText: string) => {
      try {
        const parsed = JSON.parse(jsonText);
        // Support both standalone show files and AV Integrator ClientPresetPackage files
        const targetProfile = parsed.clientPackage?.profile || parsed.profile;
        if (!targetProfile || !Array.isArray(targetProfile.ports)) {
          notify('Invalid MIDI Director preset file format.', 'danger');
          return;
        }
        const pkgMeta: ClientPresetPackage | undefined = parsed.clientPackage;
        const imported: ShowProfile = {
          ...targetProfile,
          id: `imported-${Date.now()}`,
          name: pkgMeta
            ? `${pkgMeta.clientName} — ${pkgMeta.venueRoom}`
            : `${targetProfile.name} (Imported)`,
        };
        setProfiles((prev) => [...prev, imported]);
        setActiveProfileId(imported.id);
        if (cloudSyncRef.current?.cloudReady) {
          cloudSyncRef.current.onSaveShowPreset(stripLiveTelemetry(imported)).catch(() => {
            // handled inside useCloudAccount
          });
        }
        if (pkgMeta) {
          const createdPkg: ClientPresetPackage = {
            ...pkgMeta,
            id: `pkg-${Date.now()}`,
            profile: stripLiveTelemetry(imported),
          };
          setClientPackages((prev) => [createdPkg, ...prev]);
          if (cloudSyncRef.current?.cloudReady) {
            cloudSyncRef.current.onSaveClientPreset(createdPkg).catch(() => {
              // handled inside useCloudAccount
            });
          }
          if (pkgMeta.lockOnClientLoad) {
            setShowLocked(true);
          }
        }
        if (parsed.windowsConfig) {
          setWinConfig((prev) => ({ ...prev, ...parsed.windowsConfig }));
        }
        notify(
          pkgMeta
            ? `Loaded integrator preset for "${pkgMeta.clientName}"${
                pkgMeta.lockOnClientLoad ? ' (Show Lock armed)' : ''
              }`
            : `Imported show "${imported.name}"`,
          'success'
        );
      } catch {
        notify('Could not parse JSON preset file.', 'danger');
      }
    },
    [notify, setActiveProfileId]
  );

  const saveClientPackage = useCallback(
    (meta: Omit<ClientPresetPackage, 'id' | 'createdAt' | 'profile'>) => {
      const snapshot: ClientPresetPackage = {
        ...meta,
        id: `pkg-${Date.now()}`,
        createdAt: new Date().toISOString(),
        profile: stripLiveTelemetry(
          JSON.parse(JSON.stringify(activeProfileRef.current)) as ShowProfile
        ),
      };
      setClientPackages((prev) => [snapshot, ...prev]);
      if (cloudSyncRef.current?.cloudReady) {
        cloudSyncRef.current.onSaveClientPreset(snapshot).catch(() => {
          // handled inside useCloudAccount
        });
      }
      notify(`Saved client preset package for "${snapshot.clientName}" to cloud`, 'success');
    },
    [notify]
  );

  const loadClientPackage = useCallback(
    (pkg: ClientPresetPackage) => {
      const cloned: ShowProfile = {
        ...JSON.parse(JSON.stringify(pkg.profile)),
        id: `loaded-${pkg.id}-${Date.now()}`,
        name: `${pkg.clientName} · ${pkg.venueRoom}`,
      };
      setProfiles((prev) => [...prev, cloned]);
      setActiveProfileId(cloned.id);
      if (cloudSyncRef.current?.cloudReady) {
        cloudSyncRef.current.onSaveShowPreset(stripLiveTelemetry(cloned)).catch(() => {
          // handled inside useCloudAccount
        });
      }
      if (pkg.lockOnClientLoad) {
        setShowLocked(true);
      }
      notify(
        `Loaded "${pkg.clientName}" preset${pkg.lockOnClientLoad ? ' with Show Lock armed' : ''}`,
        'success'
      );
    },
    [notify, setActiveProfileId]
  );

  const deleteClientPackage = useCallback(
    (pkgId: string) => {
      setClientPackages((prev) => prev.filter((p) => p.id !== pkgId));
      if (cloudSyncRef.current?.cloudReady) {
        cloudSyncRef.current.onDeleteClientPreset(pkgId).catch(() => {
          // handled inside useCloudAccount
        });
      }
      notify('Client preset removed from cloud library.', 'info');
    },
    [notify]
  );

  const downloadClientPackage = useCallback(
    (pkg: ClientPresetPackage) => {
      const payload = {
        schema: 'midi-director-client-package-v1',
        exportedAt: new Date().toISOString(),
        windowsConfig: pkg.includeWindowsStartup ? winConfig : undefined,
        clientPackage: pkg,
        profile: pkg.profile,
      };
      const slug = pkg.clientName
        .toLowerCase()
        .replace(/[^a-z0-9]+/g, '-')
        .replace(/^-|-$/g, '');
      const blob = new Blob([JSON.stringify(payload, null, 2)], {
        type: 'application/json',
      });
      const url = URL.createObjectURL(blob);
      const a = document.createElement('a');
      a.href = url;
      a.download = `${slug || 'client'}.mididirector.json`;
      a.click();
      URL.revokeObjectURL(url);
      notify(`Downloaded client preset file for "${pkg.clientName}"`, 'success');
    },
    [notify, winConfig]
  );

  const copyClientShareLink = useCallback(
    async (pkg: ClientPresetPackage) => {
      try {
        const compact: ClientPresetPackage = {
          ...pkg,
          profile: {
            ...pkg.profile,
            ports: pkg.profile.ports.map((p) => ({
              ...p,
              packetsIn: 0,
              packetsOut: 0,
              lastActivityAt: 0,
            })),
            routes: pkg.profile.routes.map((r) => ({
              ...r,
              packetCount: 0,
              lastTriggeredAt: 0,
            })),
          },
        };
        const encoded = encodeURIComponent(
          btoa(unescape(encodeURIComponent(JSON.stringify(compact))))
        );
        const shareUrl = `${window.location.origin}${window.location.pathname}#preset=${encoded}`;
        await navigator.clipboard.writeText(shareUrl);
        notify(`Copied 1-click setup link for "${pkg.clientName}"`, 'success');
      } catch {
        notify('Could not access clipboard — use Download File instead.', 'warning');
      }
    },
    [notify]
  );

  const attachShareCodeToPackage = useCallback(
    (pkgId: string, shareCode: string) => {
      setClientPackages((prev) =>
        prev.map((pkg) => (pkg.id === pkgId ? { ...pkg, shareCode } : pkg))
      );
    },
    []
  );

  /**
   * Import a 6-character Firestore Shared Preset after the user maps its logical
   * device roles (e.g. "Playback Rig", "Lighting Console") to actual local MIDI ports.
   */
  const importRemappedPreset = useCallback(
    (shared: SharedPresetRecord, portMapping: Record<string, string>) => {
      const currentPorts = activeProfileRef.current.ports;
      const resolvedPorts: MidiPort[] = [...currentPorts];
      const existingIds = new Set(resolvedPorts.map((p) => p.id));
      const finalIdMap = new Map<string, string>();

      for (const logicalPort of shared.profile.ports) {
        const selectedTarget = portMapping[logicalPort.id];
        if (selectedTarget && selectedTarget !== '__create_virtual__' && existingIds.has(selectedTarget)) {
          finalIdMap.set(logicalPort.id, selectedTarget);
        } else {
          // Create a local virtual port preserving the preset's logical device role
          const newId = existingIds.has(logicalPort.id)
            ? `${logicalPort.id}-${Date.now().toString(36)}`
            : logicalPort.id;
          existingIds.add(newId);
          finalIdMap.set(logicalPort.id, newId);
          resolvedPorts.push({
            ...logicalPort,
            id: newId,
            packetsIn: 0,
            packetsOut: 0,
            latencyMs: 0,
            lastActivityAt: 0,
          });
        }
      }

      const remappedRoutes: PatchRoute[] = [];
      const seenPairs = new Set<string>();
      for (const route of shared.profile.routes) {
        const mappedSrc = finalIdMap.get(route.sourceId);
        const mappedDst = finalIdMap.get(route.destinationId);
        if (!mappedSrc || !mappedDst || mappedSrc === mappedDst) continue;
        const pairKey = `${mappedSrc}->${mappedDst}`;
        if (seenPairs.has(pairKey)) continue;
        seenPairs.add(pairKey);
        remappedRoutes.push({
          ...route,
          id: `rt-remap-${Date.now()}-${Math.random().toString(36).slice(2, 6)}`,
          sourceId: mappedSrc,
          destinationId: mappedDst,
          packetCount: 0,
          lastTriggeredAt: 0,
        });
      }

      const remappedTransforms: TransformRule[] = shared.profile.transforms.map((t) => ({
        ...t,
        id: `tr-remap-${Date.now()}-${Math.random().toString(36).slice(2, 5)}`,
        sourcePortId:
          t.sourcePortId === 'any' ? 'any' : finalIdMap.get(t.sourcePortId) || 'any',
        hits: 0,
      }));

      const remappedMacros: ShowMacroCue[] = shared.profile.macros.map((m) => ({
        ...m,
        id: `mc-remap-${Date.now()}-${Math.random().toString(36).slice(2, 5)}`,
        lastFiredAt: undefined,
        steps: m.steps
          .map((s) => {
            const mappedDest = finalIdMap.get(s.destinationId);
            return mappedDest ? { ...s, destinationId: mappedDest } : null;
          })
          .filter((s): s is ShowMacroCue['steps'][number] => s !== null),
      }));

      const importedProfile: ShowProfile = {
        id: `shared-${shared.shareCode.toLowerCase()}-${Date.now()}`,
        name: `${shared.clientName} (${shared.shareCode})`,
        venue: shared.venueRoom || shared.profile.venue || 'Imported Shared Preset',
        description:
          shared.commissioningNotes ||
          shared.profile.description ||
          `Imported from share code ${shared.shareCode}`,
        ports: resolvedPorts,
        routes: remappedRoutes,
        transforms: remappedTransforms,
        macros: remappedMacros,
      };

      setProfiles((prev) => [...prev, importedProfile]);
      setActiveProfileId(importedProfile.id);
      scheduleCloudProfileSave(importedProfile);

      if (shared.lockOnClientLoad) {
        setShowLocked(true);
      }

      notify(
        `Applied preset ${shared.shareCode} ("${shared.clientName}") with ${remappedRoutes.length} remapped route(s)`,
        'success'
      );
    },
    [notify, scheduleCloudProfileSave, setActiveProfileId]
  );

  // Optional live rehearsal pulse generator so TDs can verify multi-destination routing under real load
  useEffect(() => {
    if (!rehearsalPulse) return;
    const cues: {
      type: MidiMessageType;
      ch: number;
      d1: number;
      d2: number;
      summary: string;
    }[] = [
      { type: 'Note On', ch: 1, d1: 48, d2: 118, summary: 'Chorus 1 Slide Cue' },
      { type: 'MSC Cue', ch: 2, d1: 14, d2: 1, summary: 'MSC GO Lighting Cue 14' },
      { type: 'Program Change', ch: 1, d1: 6, d2: 0, summary: 'Recall Mixer Scene 07' },
      { type: 'Control Change', ch: 3, d1: 22, d2: 127, summary: 'Broadcast Cam 3 Cut' },
      { type: 'Note On', ch: 2, d1: 60, d2: 100, summary: 'Bridge Haze & Strobe Hit' },
    ];
    let stepIdx = 0;

    const timer = window.setInterval(() => {
      const profile = activeProfileRef.current;
      const inputSources = profile.ports.filter(
        (p) => (p.direction === 'input' || p.direction === 'duplex') && p.connected && !p.muted
      );
      if (inputSources.length === 0) return;

      // Prefer a source that actually has active routes
      const routedSources = inputSources.filter((src) =>
        profile.routes.some((r) => r.enabled && r.sourceId === src.id)
      );
      const pool = routedSources.length > 0 ? routedSources : inputSources;
      const src = pool[stepIdx % pool.length];
      const cue = cues[stepIdx % cues.length];
      stepIdx += 1;

      const bytes = encodeMidiBytes(cue.type, cue.ch, cue.d1, cue.d2);
      dispatchMidiFromSource(src.id, bytes, cue.summary);
    }, 1800);

    return () => window.clearInterval(timer);
  }, [dispatchMidiFromSource, rehearsalPulse]);

  const rescanMidiDevices = useCallback(async () => {
    const bridge = getDesktopBridge();
    if (bridge?.isElectron && bridge.rescanNativeMidiPorts) {
      await connectWebMidi(false);
      return;
    }
    await connectWebMidi(false);
    fetch('/api/midi/ports')
      .then((res) => (res.ok ? res.json() : null))
      .then((status) => {
        if (status?.endpoints) {
          midiConnectionManager.recordEvent(
            'scan',
            'Native OS MIDI Scan',
            `Backend (${status.driver || 'node'}) reported ${status.endpoints.length} native endpoint(s).`
          );
        }
      })
      .catch(() => {
        // ignore if backend unreachable
      });
  }, [connectWebMidi]);

  const clearConnectionEvents = useCallback(() => {
    midiConnectionManager.clearEvents();
  }, []);

  const triggerBonjourWifiScan = useCallback(async () => {
    const bridge = getDesktopBridge();
    if (bridge?.triggerBonjourScan) {
      try {
        await bridge.triggerBonjourScan();
        const snap = await bridge.getRtpMidiState?.();
        if (snap) setRtpBridgeState(snap);
        notify('Scanning booth Wi-Fi for AppleMIDI / iPad Prime devices via Bonjour...', 'info');
        return;
      } catch {
        // fall through
      }
    }
    notify('Wi-Fi Bonjour listener active as "Midi Director" on UDP 5004.', 'info');
  }, [notify]);

  const setRtpAutoAccept = useCallback(
    async (enabled: boolean) => {
      const bridge = getDesktopBridge();
      if (bridge?.setRtpAutoAccept) {
        try {
          const snap = await bridge.setRtpAutoAccept(enabled);
          if (snap) setRtpBridgeState(snap);
        } catch {
          // ignore outside Electron
        }
      } else {
        setRtpBridgeState((prev) =>
          prev
            ? { ...prev, autoAcceptIncoming: enabled }
            : {
                boothLanHost: {
                  name: winConfig.broadcastDeviceName || 'Midi Director',
                  host: '127.0.0.1',
                  port: 5004,
                },
                bonjourActive: true,
                bonjourBroadcastName: winConfig.broadcastDeviceName || 'Midi Director',
                autoAcceptIncoming: enabled,
                sessions: [],
                directoryPeers: [],
              }
        );
      }
      notify(
        enabled
          ? 'Auto-Accept Incoming Wi-Fi / iPad rtpMIDI Sessions enabled.'
          : 'Auto-Accept Incoming Wi-Fi Sessions paused.',
        'info'
      );
    },
    [notify, winConfig.broadcastDeviceName]
  );

  const createBuiltInVirtualCable = useCallback(
    (busName: string) => {
      const cleaned = busName.trim() || 'QLC+ Virtual MIDI Cable';
      addPort({
        name: cleaned,
        shortName: cleaned.slice(0, 16),
        transport: 'loopback',
        direction: 'duplex',
        role: 'Built-in Virtual MIDI Cable · Local PC App Bus',
        connected: true,
        muted: false,
        latencyMs: 0.2,
        autoMuteOnLoop: true,
      });
      const bridge = getDesktopBridge();
      if (!bridge?.isElectron) {
        fetch('/api/midi/virtual-port', {
          method: 'POST',
          headers: { 'Content-Type': 'application/json' },
          body: JSON.stringify({ name: cleaned }),
        }).catch(() => {});
      }
    },
    [addPort]
  );

  /**
   * Completes the 3-step Quick Connect Wizard: creates/reuses selected Sources & Destinations,
   * connects all non-looping Many-to-One / Many-to-Many routes, saves immediately to disk
   * (%APPDATA%/MidiDirector/presets.json), and optionally arms Show Lock.
   */
  const applyQuickConnectWizard = useCallback(
    (payload: QuickConnectCompletionPayload) => {
      const current = activeProfileRef.current;
      const nextPorts: MidiPort[] = [...current.ports];
      const existingById = new Map(nextPorts.map((p) => [p.id, p]));
      const existingByLowerName = new Map(nextPorts.map((p) => [p.name.toLowerCase(), p]));

      const ensurePort = (
        target: QuickConnectCompletionPayload['sources'][number],
        roleHint: 'source' | 'destination'
      ): MidiPort => {
        if (target.existingPortId && existingById.has(target.existingPortId)) {
          return existingById.get(target.existingPortId)!;
        }
        const byName = existingByLowerName.get(target.name.toLowerCase());
        if (byName) return byName;

        const newPort: MidiPort = {
          id: `qc-${roleHint}-${Date.now()}-${Math.random().toString(36).slice(2, 6)}`,
          name: target.name,
          shortName: (target.shortName || target.name).slice(0, 16),
          transport: target.transport,
          direction: 'duplex',
          role: target.role,
          hostIp: target.hostIp,
          networkPort: target.networkPort,
          connected: true,
          muted: false,
          latencyMs: target.transport === 'rtpmidi' ? 1.2 : 0.3,
          packetsIn: 0,
          packetsOut: 0,
          lastActivityAt: 0,
          autoMuteOnLoop: target.transport === 'loopback',
        };
        nextPorts.push(newPort);
        existingById.set(newPort.id, newPort);
        existingByLowerName.set(newPort.name.toLowerCase(), newPort);
        return newPort;
      };

      const sourcePorts = payload.sources.map((s) => ensurePort(s, 'source'));
      const destPorts = payload.destinations.map((d) => ensurePort(d, 'destination'));

      const nextRoutes: PatchRoute[] = [...current.routes];
      let addedRoutesCount = 0;

      for (const src of sourcePorts) {
        for (const dst of destPorts) {
          if (src.id === dst.id) continue;
          const loopCheck = midiConnectionManager.checkFeedbackLoop(
            src.id,
            dst.id,
            nextRoutes,
            nextPorts,
            false
          );
          if (loopCheck.blocked) continue;

          const existingIdx = nextRoutes.findIndex(
            (r) => r.sourceId === src.id && r.destinationId === dst.id
          );
          if (existingIdx >= 0) {
            nextRoutes[existingIdx] = { ...nextRoutes[existingIdx], enabled: true };
            addedRoutesCount += 1;
          } else {
            nextRoutes.push({
              id: `rt-qc-${Date.now()}-${Math.random().toString(36).slice(2, 6)}`,
              sourceId: src.id,
              destinationId: dst.id,
              enabled: true,
              label: `${src.shortName} -> ${dst.shortName}`,
              filter: { ...DEFAULT_ROUTE_FILTER },
              packetCount: 0,
              lastTriggeredAt: 0,
              loopWarning: false,
            });
            addedRoutesCount += 1;
          }
        }
      }

      const savedProfile: ShowProfile = {
        id: `qc-show-${Date.now()}`,
        name: payload.setupName,
        venue: payload.venueName,
        description: `Quick Connect setup: ${sourcePorts.map((s) => s.shortName).join(' + ')} -> ${destPorts.map((d) => d.shortName).join(', ')}`,
        ports: nextPorts,
        routes: nextRoutes,
        transforms: current.transforms,
        macros: current.macros,
      };

      setProfiles((prev) => [...prev, savedProfile]);
      setActiveProfileId(savedProfile.id);
      scheduleCloudProfileSave(savedProfile);

      if (payload.lockAfterSave) {
        setShowLocked(true);
      }

      notify(
        `Saved "${savedProfile.name}" with ${addedRoutesCount} live route(s)${
          payload.lockAfterSave ? ' & Show Lock armed' : ''
        }`,
        'success'
      );
    },
    [notify, scheduleCloudProfileSave, setActiveProfileId]
  );

  return {
    profiles,
    activeProfile,
    activeProfileId,
    setActiveProfileId,
    winConfig,
    setWinConfig,
    activeThemeId,
    selectTheme,
    logs,
    clearLogs: () => setLogs([]),
    monitorPaused,
    setMonitorPaused,
    showLocked,
    setShowLocked,
    rehearsalPulse,
    setRehearsalPulse,
    webMidiStatus,
    liveTelemetry,
    connectionManagerState,
    runningApps,
    rtpBridgeState,
    diagnosticVerified,
    connectWebMidi,
    rescanMidiDevices,
    triggerBonjourWifiScan,
    setRtpAutoAccept,
    createBuiltInVirtualCable,
    applyQuickConnectWizard,
    clearConnectionEvents,
    connectBluetoothMidi,
    sendStandalonePadMidi,
    dispatchMidiFromSource,
    dispatchSimultaneousMultiSource,
    fireMacroCue,
    triggerMidiPanic,
    runPreFlightDiagnostic,
    toggleMatrixRoute,
    severRoute,
    updateRouteFilter,
    addPort,
    togglePortMute,
    togglePortConnected,
    deletePort,
    clearAllPorts,
    suppressedPortsCount: suppressedPortIds.length,
    restoreDeletedAutoReconnect,
    addTransformRule,
    toggleTransformRule,
    deleteTransformRule,
    createCustomProfile,
    deleteProfile,
    loadStarterTemplate,
    startEmptyWorkspace,
    exportShowJson,
    importShowJson,
    importRemappedPreset,
    clientPackages,
    saveClientPackage,
    loadClientPackage,
    deleteClientPackage,
    downloadClientPackage,
    copyClientShareLink,
    attachShareCodeToPackage,
    notify,
    toastMessage,
    dismissToast: () => setToastMessage(null),
  };
}
