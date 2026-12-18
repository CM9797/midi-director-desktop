import React, { useCallback, useEffect, useState } from 'react';
import { createPortal } from 'react-dom';
import {
  AlertCircle,
  CheckCircle2,
  Clock,
  Download,
  Info,
  RefreshCw,
  RotateCcw,
  Settings2,
  ShieldCheck,
  Sparkles,
  X,
} from 'lucide-react';
import { AutoUpdateBehavior, UpdateCheckFrequency } from '../types/midi';

export type UpdateStatusPhase =
  | 'idle'
  | 'checking'
  | 'available'
  | 'downloading'
  | 'downloaded'
  | 'up-to-date'
  | 'no-release'
  | 'error';

export const CHECK_FREQUENCY_OPTIONS: { value: UpdateCheckFrequency; label: string }[] = [
  { value: 'startup', label: 'On App Startup Only' },
  { value: 'hourly', label: 'Every Hour' },
  { value: '6hours', label: 'Every 6 Hours' },
  { value: 'daily', label: 'Once a Day (24 Hours) — Default' },
  { value: 'weekly', label: 'Once a Week' },
  { value: 'manual', label: 'Manual Only (Off)' },
];

export const UPDATE_BEHAVIOR_OPTIONS: {
  value: AutoUpdateBehavior;
  title: string;
  description: string;
}[] = [
  {
    value: 'notify',
    title: 'Notify Me Only',
    description: 'Shows a banner when a new GitHub Release is found so you choose when to download.',
  },
  {
    value: 'exit',
    title: 'Auto-Download & Install on Exit',
    description:
      'Silently downloads updates in the background and installs automatically when Midi Director closes — never interrupts a live show.',
  },
  {
    value: 'immediate',
    title: 'Auto-Download & Install Immediately',
    description: 'Downloads and triggers automatic restart & install once ready when idle.',
  },
];

export interface DesktopUpdaterState {
  isElectron: boolean;
  isPackaged: boolean;
  currentVersion: string;
  latestKnownVersion: string | null;
  lastCheckedAt: string | null;
  phase: UpdateStatusPhase;
  availableVersion: string;
  releaseDate: string;
  releaseNotes: string;
  progressPercent: number;
  bytesPerSecond: number;
  transferredBytes: number;
  totalBytes: number;
  statusMessage: string;
  updateSource: string;
  resolvedLabel: string;
  defaultRepo: string;
  checkFrequency: UpdateCheckFrequency;
  updateBehavior: AutoUpdateBehavior;
}

function formatLastChecked(iso: string | null): string {
  if (!iso) return 'Never';
  const dt = new Date(iso);
  if (Number.isNaN(dt.getTime())) return 'Never';
  return dt.toLocaleString(undefined, {
    month: 'short',
    day: 'numeric',
    hour: 'numeric',
    minute: '2-digit',
  });
}

export function useDesktopUpdater() {
  const [state, setState] = useState<DesktopUpdaterState>({
    isElectron: false,
    isPackaged: false,
    currentVersion: '1.0.0',
    latestKnownVersion: null,
    lastCheckedAt: null,
    phase: 'idle',
    availableVersion: '',
    releaseDate: '',
    releaseNotes: '',
    progressPercent: 0,
    bytesPerSecond: 0,
    transferredBytes: 0,
    totalBytes: 0,
    statusMessage: '',
    updateSource: '',
    resolvedLabel: 'GitHub: YOUR-GITHUB-USERNAME/midi-director-desktop (Default)',
    defaultRepo: 'YOUR-GITHUB-USERNAME/midi-director-desktop',
    checkFrequency: 'daily',
    updateBehavior: 'exit',
  });

  useEffect(() => {
    const api = window.midiDirectorAPI || window.midiDirectorDesktop;
    if (!api?.isElectron) return;

    setState((prev) => ({ ...prev, isElectron: true }));

    const applySettings = (settings: {
      currentVersion?: string;
      isPackaged?: boolean;
      updateSource?: string;
      customFeedUrl?: string;
      resolvedLabel?: string;
      defaultRepo?: string;
      checkFrequency?: UpdateCheckFrequency;
      updateBehavior?: AutoUpdateBehavior;
      lastCheckedAt?: string | null;
      latestKnownVersion?: string | null;
    }) => {
      const savedSource = settings.updateSource ?? settings.customFeedUrl ?? '';
      setState((prev) => ({
        ...prev,
        isElectron: true,
        isPackaged: Boolean(settings.isPackaged),
        currentVersion: settings.currentVersion || prev.currentVersion,
        updateSource: savedSource,
        resolvedLabel: settings.resolvedLabel || prev.resolvedLabel,
        defaultRepo: settings.defaultRepo || prev.defaultRepo,
        checkFrequency: settings.checkFrequency || prev.checkFrequency,
        updateBehavior: settings.updateBehavior || prev.updateBehavior,
        lastCheckedAt:
          settings.lastCheckedAt !== undefined ? settings.lastCheckedAt : prev.lastCheckedAt,
        latestKnownVersion:
          settings.latestKnownVersion !== undefined
            ? settings.latestKnownVersion
            : prev.latestKnownVersion,
      }));
    };

    api.getUpdateSettings?.().then((settings) => {
      if (settings) applySettings(settings);
    });

    const offSettings = api.onUpdateSettingsChanged?.((settings) => {
      if (settings) applySettings(settings);
    });

    const offChecking = api.onCheckingForUpdate?.((info) => {
      setState((prev) => ({
        ...prev,
        phase: 'checking',
        statusMessage: `Checking ${info.sourceLabel || prev.resolvedLabel} for releases...`,
      }));
    });

    const offAvailable = api.onUpdateAvailable?.((info) => {
      const autoDownloading = info.behavior === 'exit' || info.behavior === 'immediate';
      setState((prev) => ({
        ...prev,
        phase: autoDownloading ? 'downloading' : 'available',
        availableVersion: info.version || 'New Release',
        latestKnownVersion: info.version || prev.latestKnownVersion,
        releaseDate: info.releaseDate || '',
        releaseNotes: info.releaseNotes || '',
        lastCheckedAt: info.checkedAt || new Date().toISOString(),
        statusMessage: autoDownloading
          ? `Found Midi Director v${info.version} — downloading quietly in the background...`
          : `New release v${info.version} is available (currently v${info.currentVersion || prev.currentVersion}).`,
      }));
    });

    const offProgress = api.onDownloadProgress?.((prog) => {
      setState((prev) => ({
        ...prev,
        phase: 'downloading',
        progressPercent: Math.min(100, Math.max(0, prog.percent || 0)),
        bytesPerSecond: prog.bytesPerSecond || 0,
        transferredBytes: prog.transferred || 0,
        totalBytes: prog.total || 0,
        statusMessage: `Downloading Midi Director update (${Math.round(prog.percent || 0)}%)...`,
      }));
    });

    const offDownloaded = api.onUpdateDownloaded?.((info) => {
      const ver = info.version || 'Latest';
      const behaviorMsg =
        info.behavior === 'immediate'
          ? `Version ${ver} downloaded — restarting to install automatically...`
          : info.behavior === 'exit'
          ? `Version ${ver} downloaded. It will install automatically when Midi Director closes, or click Restart & Install now.`
          : `Version ${ver} downloaded. Click Restart & Install Update.`;
      setState((prev) => ({
        ...prev,
        phase: 'downloaded',
        availableVersion: ver,
        latestKnownVersion: ver,
        progressPercent: 100,
        statusMessage: behaviorMsg,
      }));
    });

    const offNotAvailable = api.onUpdateNotAvailable?.((info) => {
      const cur = info.currentVersion || '1.0.0';
      const latest = info.version || cur;
      setState((prev) => ({
        ...prev,
        phase: 'up-to-date',
        latestKnownVersion: latest,
        lastCheckedAt: info.checkedAt || new Date().toISOString(),
        statusMessage: `Up to date — Current: v${cur} · Latest GitHub Release: v${latest}.`,
      }));
    });

    const offError = api.onUpdateError?.((err) => {
      const isNotFound = Boolean(err?.isNotFound);
      setState((prev) => ({
        ...prev,
        phase: isNotFound ? 'no-release' : 'error',
        lastCheckedAt: err?.checkedAt || new Date().toISOString(),
        statusMessage:
          err?.message ||
          (isNotFound
            ? 'No published updates found yet — you are on the latest local build.'
            : 'Unable to check for updates right now.'),
      }));
    });

    return () => {
      offSettings?.();
      offChecking?.();
      offAvailable?.();
      offProgress?.();
      offDownloaded?.();
      offNotAvailable?.();
      offError?.();
    };
  }, []);

  const checkForUpdates = useCallback(async () => {
    const api = window.midiDirectorAPI || window.midiDirectorDesktop;
    if (!api?.checkForUpdates) {
      const now = new Date().toISOString();
      setState((prev) => ({
        ...prev,
        phase: 'up-to-date',
        lastCheckedAt: now,
        latestKnownVersion: prev.currentVersion,
        statusMessage:
          'Built-in GitHub Releases auto-updates activate inside the installed Windows desktop app.',
      }));
      return;
    }

    setState((prev) => ({
      ...prev,
      phase: 'checking',
      statusMessage: 'Checking GitHub Releases for the latest Midi Director build...',
    }));

    try {
      const res = await api.checkForUpdates();
      if (res?.isDevMode) {
        setState((prev) => ({
          ...prev,
          phase: 'up-to-date',
          lastCheckedAt: res.checkedAt || new Date().toISOString(),
          latestKnownVersion: res.currentVersion || prev.currentVersion,
          statusMessage:
            res.message || 'Running in developer mode — you are on the latest local build.',
        }));
      } else if (res?.isNotFound) {
        setState((prev) => ({
          ...prev,
          phase: 'no-release',
          lastCheckedAt: res.checkedAt || new Date().toISOString(),
          statusMessage:
            res.message || 'No published updates found yet — you are on the latest local build.',
        }));
      } else if (!res?.ok && res?.error) {
        setState((prev) => ({
          ...prev,
          phase: 'error',
          lastCheckedAt: res.checkedAt || new Date().toISOString(),
          statusMessage: res.error || 'Unable to check for updates right now.',
        }));
      }
    } catch {
      setState((prev) => ({
        ...prev,
        phase: 'error',
        lastCheckedAt: new Date().toISOString(),
        statusMessage: 'Unable to check for updates right now.',
      }));
    }
  }, []);

  const downloadUpdate = useCallback(async () => {
    const api = window.midiDirectorAPI || window.midiDirectorDesktop;
    if (!api?.downloadUpdate) return;
    setState((prev) => ({
      ...prev,
      phase: 'downloading',
      progressPercent: 0,
      statusMessage: 'Starting background download...',
    }));
    const res = await api.downloadUpdate();
    if (!res?.ok && res?.error) {
      setState((prev) => ({
        ...prev,
        phase: 'error',
        statusMessage: res.error || 'Download failed.',
      }));
    }
  }, []);

  const quitAndInstall = useCallback(async () => {
    const api = window.midiDirectorAPI || window.midiDirectorDesktop;
    if (!api?.quitAndInstall) return;
    await api.quitAndInstall();
  }, []);

  const savePreferences = useCallback(
    async (prefs: {
      updateSource?: string;
      checkFrequency?: UpdateCheckFrequency;
      updateBehavior?: AutoUpdateBehavior;
    }): Promise<{ ok: boolean; error?: string }> => {
      const api = window.midiDirectorAPI || window.midiDirectorDesktop;
      if (api?.setUpdatePreferences) {
        const res = await api.setUpdatePreferences(prefs);
        if (res?.ok) {
          setState((prev) => ({
            ...prev,
            phase:
              prefs.updateSource !== undefined && (prev.phase === 'error' || prev.phase === 'no-release')
                ? 'idle'
                : prev.phase,
            updateSource: res.updateSource ?? prev.updateSource,
            resolvedLabel: res.resolvedLabel || prev.resolvedLabel,
            checkFrequency: res.checkFrequency || prev.checkFrequency,
            updateBehavior: res.updateBehavior || prev.updateBehavior,
            lastCheckedAt:
              res.lastCheckedAt !== undefined ? res.lastCheckedAt : prev.lastCheckedAt,
          }));
        }
        return res;
      }

      // Browser preview fallback
      const trimmedSource =
        typeof prefs.updateSource === 'string' ? prefs.updateSource.trim() : undefined;
      setState((prev) => ({
        ...prev,
        updateSource: trimmedSource !== undefined ? trimmedSource : prev.updateSource,
        resolvedLabel:
          trimmedSource !== undefined
            ? trimmedSource
              ? trimmedSource.startsWith('http')
                ? `Server: ${trimmedSource}`
                : `GitHub: ${trimmedSource}`
              : `GitHub: ${prev.defaultRepo} (Default)`
            : prev.resolvedLabel,
        checkFrequency: prefs.checkFrequency || prev.checkFrequency,
        updateBehavior: prefs.updateBehavior || prev.updateBehavior,
      }));
      return { ok: true };
    },
    []
  );

  return {
    state,
    checkForUpdates,
    downloadUpdate,
    quitAndInstall,
    savePreferences,
  };
}

/**
 * Compact header bar update button + centered Update Settings & Scheduling modal
 * (portaled to document.body so header backdrop-filter never traps fixed positioning).
 */
export const HeaderUpdateButton: React.FC = () => {
  const { state, checkForUpdates, downloadUpdate, quitAndInstall, savePreferences } =
    useDesktopUpdater();
  const [modalOpen, setModalOpen] = useState(false);
  const [sourceInput, setSourceInput] = useState('');
  const [sourceFeedback, setSourceFeedback] = useState<{ ok: boolean; text: string } | null>(null);

  useEffect(() => {
    setSourceInput(state.updateSource);
  }, [state.updateSource]);

  const handleSaveSource = async (e: React.FormEvent) => {
    e.preventDefault();
    setSourceFeedback(null);
    const res = await savePreferences({ updateSource: sourceInput });
    if (res && !res.ok && res.error) {
      setSourceFeedback({ ok: false, text: res.error });
    } else {
      setSourceFeedback({
        ok: true,
        text: sourceInput.trim()
          ? 'Update Source saved to %APPDATA%\\MidiDirector\\settings.json.'
          : 'Restored default package.json GitHub repository.',
      });
    }
  };

  return (
    <>
      <div className="inline-flex items-center gap-1.5 shrink-0">
        {state.phase === 'downloaded' ? (
          <button
            type="button"
            onClick={() => setModalOpen(true)}
            className="inline-flex items-center gap-1.5 rounded-lg bg-emerald-500 px-3 py-2 text-xs font-semibold text-slate-950 hover:bg-emerald-400 transition-colors whitespace-nowrap shrink-0"
            title="Update downloaded — click to restart & install (or install on exit)"
          >
            <RotateCcw className="h-3.5 w-3.5" />
            <span>Install v{state.availableVersion}</span>
          </button>
        ) : state.phase === 'downloading' ? (
          <button
            type="button"
            onClick={() => setModalOpen(true)}
            className="inline-flex items-center gap-2 rounded-lg border border-cyan-500/40 bg-cyan-500/10 px-3 py-1.5 text-xs font-medium text-cyan-200 whitespace-nowrap shrink-0"
            title={state.statusMessage}
          >
            <Download className="h-3.5 w-3.5 animate-bounce text-cyan-400 shrink-0" />
            <span className="font-mono tabular-nums">
              Updating {Math.round(state.progressPercent)}%
            </span>
          </button>
        ) : state.phase === 'available' ? (
          <button
            type="button"
            onClick={() => setModalOpen(true)}
            className="inline-flex items-center gap-1.5 rounded-lg border border-emerald-500/50 bg-emerald-500/15 px-3 py-2 text-xs font-semibold text-emerald-300 hover:bg-emerald-500/25 transition-colors whitespace-nowrap shrink-0"
            title={`Midi Director v${state.availableVersion} is available`}
          >
            <Sparkles className="h-3.5 w-3.5" />
            <span>Update v{state.availableVersion}</span>
          </button>
        ) : (
          <button
            type="button"
            onClick={() => setModalOpen(true)}
            className="hidden sm:inline-flex items-center gap-1.5 rounded-lg border border-slate-700 bg-well px-3 py-2 text-xs font-medium text-slate-300 hover:border-cyan-500/60 hover:text-cyan-300 transition-colors whitespace-nowrap shrink-0"
            title={state.statusMessage || `Midi Director v${state.currentVersion} — Updates & Schedule`}
          >
            <RefreshCw
              className={`h-3.5 w-3.5 ${state.phase === 'checking' ? 'animate-spin text-cyan-400' : ''}`}
            />
            <span>
              {state.phase === 'checking'
                ? 'Checking...'
                : state.phase === 'up-to-date' || state.phase === 'no-release'
                ? `v${state.currentVersion} Up to Date`
                : 'Check for Updates'}
            </span>
          </button>
        )}
      </div>

      {modalOpen &&
        typeof document !== 'undefined' &&
        createPortal(
          <div
            className="fixed inset-0 z-[100] flex min-h-screen w-screen items-center justify-center bg-black/70 p-4 backdrop-blur-xs overflow-y-auto"
            role="dialog"
            aria-modal="true"
            aria-labelledby="update-modal-title"
            onClick={(e) => {
              if (e.target === e.currentTarget) setModalOpen(false);
            }}
          >
            <div className="w-full max-w-xl rounded-xl border border-slate-800 bg-surface p-6 space-y-4 shadow-2xl my-auto">
              <div className="flex items-start justify-between gap-3 border-b border-slate-800 pb-3.5">
                <div>
                  <div className="flex flex-wrap items-center gap-2">
                    <h2
                      id="update-modal-title"
                      className="font-display text-base font-semibold text-slate-100"
                    >
                      Software Updates &amp; Schedule
                    </h2>
                    <span className="rounded-md border border-slate-700 bg-canvas px-2 py-0.5 font-mono text-[11px] text-cyan-300">
                      Current v{state.currentVersion}
                    </span>
                    {state.latestKnownVersion && (
                      <span className="rounded-md border border-slate-800 bg-well px-2 py-0.5 font-mono text-[11px] text-slate-300">
                        Latest v{state.latestKnownVersion}
                      </span>
                    )}
                  </div>
                  <p className="mt-1 text-xs text-slate-400 flex flex-wrap items-center gap-x-3 gap-y-1">
                    <span>
                      Source: <span className="font-mono text-slate-200">{state.resolvedLabel}</span>
                    </span>
                    <span className="inline-flex items-center gap-1 text-slate-400">
                      <Clock className="h-3 w-3 text-slate-500" />
                      Last Checked: <span className="text-slate-200">{formatLastChecked(state.lastCheckedAt)}</span>
                    </span>
                  </p>
                </div>
                <button
                  type="button"
                  onClick={() => setModalOpen(false)}
                  aria-label="Close update dialog"
                  className="rounded-lg p-1.5 text-slate-400 hover:bg-slate-800 hover:text-slate-100"
                >
                  <X className="h-4 w-4" />
                </button>
              </div>

              {state.phase === 'downloading' && (
                <div className="rounded-lg border border-cyan-500/35 bg-canvas p-3.5 space-y-1.5">
                  <div className="flex items-center justify-between text-xs">
                    <span className="font-medium text-cyan-200">{state.statusMessage}</span>
                    <span className="font-mono tabular-nums text-cyan-300">
                      {state.progressPercent.toFixed(1)}%
                    </span>
                  </div>
                  <div className="h-2 w-full overflow-hidden rounded-full bg-slate-800">
                    <div
                      className="h-full rounded-full bg-cyan-400 transition-all duration-200"
                      style={{ width: `${state.progressPercent}%` }}
                    />
                  </div>
                </div>
              )}

              {state.statusMessage && state.phase !== 'downloading' && (
                <div
                  className={`flex items-start gap-2.5 rounded-lg border px-3.5 py-2.5 text-xs ${
                    state.phase === 'error'
                      ? 'border-amber-500/40 bg-amber-500/10 text-amber-200'
                      : state.phase === 'no-release'
                      ? 'border-cyan-500/35 bg-cyan-500/10 text-cyan-100'
                      : state.phase === 'available' || state.phase === 'downloaded'
                      ? 'border-emerald-500/40 bg-emerald-500/10 text-emerald-200'
                      : 'border-slate-800 bg-well text-slate-300'
                  }`}
                >
                  {state.phase === 'error' ? (
                    <AlertCircle className="h-4 w-4 text-amber-400 shrink-0 mt-0.5" />
                  ) : state.phase === 'no-release' ? (
                    <Info className="h-4 w-4 text-cyan-400 shrink-0 mt-0.5" />
                  ) : (
                    <CheckCircle2 className="h-4 w-4 text-emerald-400 shrink-0 mt-0.5" />
                  )}
                  <div className="space-y-1">
                    <p className="leading-relaxed">{state.statusMessage}</p>
                    {state.releaseNotes && (state.phase === 'available' || state.phase === 'downloaded') && (
                      <p className="text-[11px] text-slate-300 whitespace-pre-line">
                        {state.releaseNotes}
                      </p>
                    )}
                  </div>
                </div>
              )}

              {/* Check Frequency + Auto-Update Behavior Controls */}
              <div className="grid grid-cols-1 sm:grid-cols-2 gap-3">
                <div className="space-y-1.5">
                  <label
                    htmlFor="modal-check-frequency"
                    className="block text-xs font-medium text-slate-200"
                  >
                    Check Frequency
                  </label>
                  <select
                    id="modal-check-frequency"
                    value={state.checkFrequency}
                    onChange={(e) =>
                      void savePreferences({
                        checkFrequency: e.target.value as UpdateCheckFrequency,
                      })
                    }
                    className="w-full rounded-lg border border-slate-700 bg-canvas px-3 py-2 text-xs text-slate-100 focus:border-cyan-500 focus:outline-none"
                  >
                    {CHECK_FREQUENCY_OPTIONS.map((opt) => (
                      <option key={opt.value} value={opt.value}>
                        {opt.label}
                      </option>
                    ))}
                  </select>
                </div>

                <div className="space-y-1.5">
                  <label
                    htmlFor="modal-update-behavior"
                    className="block text-xs font-medium text-slate-200"
                  >
                    Auto-Update Behavior
                  </label>
                  <select
                    id="modal-update-behavior"
                    value={state.updateBehavior}
                    onChange={(e) =>
                      void savePreferences({
                        updateBehavior: e.target.value as AutoUpdateBehavior,
                      })
                    }
                    className="w-full rounded-lg border border-slate-700 bg-canvas px-3 py-2 text-xs text-slate-100 focus:border-cyan-500 focus:outline-none"
                  >
                    {UPDATE_BEHAVIOR_OPTIONS.map((opt) => (
                      <option key={opt.value} value={opt.value}>
                        {opt.title}
                      </option>
                    ))}
                  </select>
                </div>
              </div>

              {/* Update Source Override */}
              <form onSubmit={handleSaveSource} className="space-y-2">
                <label
                  htmlFor="modal-update-source"
                  className="block text-xs font-medium text-slate-200"
                >
                  Update Source (GitHub <span className="font-mono">username/repo</span> or Custom{' '}
                  <span className="font-mono">https://</span> URL)
                </label>
                <div className="flex flex-col sm:flex-row gap-2">
                  <input
                    id="modal-update-source"
                    type="text"
                    value={sourceInput}
                    onChange={(e) => setSourceInput(e.target.value)}
                    placeholder="your-username/midi-director-desktop"
                    className="flex-1 rounded-lg border border-slate-700 bg-canvas px-3 py-2 font-mono text-xs text-slate-100 placeholder:text-slate-500 focus:border-cyan-500 focus:outline-none"
                  />
                  <button
                    type="submit"
                    className="rounded-lg border border-slate-700 bg-well px-3.5 py-2 text-xs font-semibold text-slate-100 hover:border-cyan-500/60 hover:text-cyan-300 transition-colors whitespace-nowrap shrink-0"
                  >
                    Save Source
                  </button>
                </div>
                {sourceFeedback && (
                  <p className={`text-[11px] ${sourceFeedback.ok ? 'text-emerald-300' : 'text-amber-300'}`}>
                    {sourceFeedback.text}
                  </p>
                )}
              </form>

              <div className="flex flex-wrap items-center justify-end gap-2 border-t border-slate-800 pt-3.5">
                {state.phase === 'available' && (
                  <button
                    type="button"
                    onClick={downloadUpdate}
                    className="inline-flex items-center gap-1.5 rounded-lg bg-cyan-500 px-3.5 py-2 text-xs font-semibold text-slate-950 hover:bg-cyan-400 transition-colors"
                  >
                    <Download className="h-3.5 w-3.5" />
                    <span>Download v{state.availableVersion}</span>
                  </button>
                )}
                {state.phase === 'downloaded' && (
                  <button
                    type="button"
                    onClick={quitAndInstall}
                    className="inline-flex items-center gap-1.5 rounded-lg bg-emerald-500 px-3.5 py-2 text-xs font-semibold text-slate-950 hover:bg-emerald-400 transition-colors"
                  >
                    <RotateCcw className="h-3.5 w-3.5" />
                    <span>Restart &amp; Install</span>
                  </button>
                )}
                <button
                  type="button"
                  onClick={checkForUpdates}
                  disabled={state.phase === 'checking' || state.phase === 'downloading'}
                  className="inline-flex items-center gap-1.5 rounded-lg bg-cyan-500 px-4 py-2 text-xs font-semibold text-slate-950 hover:bg-cyan-400 transition-colors disabled:opacity-60"
                >
                  <RefreshCw className={`h-3.5 w-3.5 ${state.phase === 'checking' ? 'animate-spin' : ''}`} />
                  <span>{state.phase === 'checking' ? 'Checking...' : 'Check Now'}</span>
                </button>
              </div>
            </div>
          </div>,
          document.body
        )}
    </>
  );
};

/**
 * Full Desktop Auto-Updater & Scheduling settings card inside the Windows & Booth tab.
 */
export const AutoUpdateSettingsCard: React.FC = () => {
  const { state, checkForUpdates, downloadUpdate, quitAndInstall, savePreferences } =
    useDesktopUpdater();
  const [showUpdateSourceEditor, setShowUpdateSourceEditor] = useState(true);
  const [sourceInput, setSourceInput] = useState('');
  const [sourceFeedback, setSourceFeedback] = useState<{ ok: boolean; text: string } | null>(null);

  useEffect(() => {
    setSourceInput(state.updateSource);
  }, [state.updateSource]);

  const handleSaveSource = async (e: React.FormEvent) => {
    e.preventDefault();
    setSourceFeedback(null);
    const res = await savePreferences({ updateSource: sourceInput });
    if (res && !res.ok && res.error) {
      setSourceFeedback({ ok: false, text: res.error });
    } else {
      setSourceFeedback({
        ok: true,
        text: sourceInput.trim()
          ? 'Saved Update Source to %APPDATA%\\MidiDirector\\settings.json.'
          : 'Using default GitHub Releases repository from package.json.',
      });
    }
  };

  const formatMb = (bytes: number) => `${(bytes / (1024 * 1024)).toFixed(1)} MB`;

  return (
    <section className="rounded-xl border border-emerald-500/35 bg-surface p-6 space-y-5">
      <div className="flex flex-col gap-3 sm:flex-row sm:items-center sm:justify-between border-b border-slate-800 pb-4">
        <div className="flex items-start gap-3">
          <RefreshCw
            className={`h-5 w-5 text-emerald-400 shrink-0 mt-0.5 ${
              state.phase === 'checking' ? 'animate-spin' : ''
            }`}
          />
          <div>
            <div className="flex flex-wrap items-center gap-2">
              <h2 className="font-display text-base font-semibold text-slate-50">
                Built-In Automatic Software Updates &amp; Schedule
              </h2>
              <span className="rounded-md border border-slate-700 bg-canvas px-2 py-0.5 font-mono text-[11px] text-cyan-300">
                Current v{state.currentVersion}
              </span>
              {state.latestKnownVersion && (
                <span className="rounded-md border border-slate-800 bg-well px-2 py-0.5 font-mono text-[11px] text-slate-300">
                  Latest GitHub: v{state.latestKnownVersion}
                </span>
              )}
            </div>
            <p className="mt-1 text-xs text-slate-400 max-w-2xl flex flex-wrap items-center gap-x-3 gap-y-1">
              <span>
                Active source: <span className="font-mono text-slate-200">{state.resolvedLabel}</span>
              </span>
              <span className="inline-flex items-center gap-1">
                <Clock className="h-3 w-3 text-slate-500" />
                Last Checked:{' '}
                <strong className="font-medium text-slate-200">
                  {formatLastChecked(state.lastCheckedAt)}
                </strong>
              </span>
            </p>
          </div>
        </div>

        <div className="flex flex-wrap items-center gap-2 shrink-0">
          {state.phase === 'available' && (
            <button
              type="button"
              onClick={downloadUpdate}
              className="inline-flex items-center gap-1.5 rounded-lg bg-cyan-500 px-3.5 py-2 text-xs font-semibold text-slate-950 hover:bg-cyan-400 transition-colors whitespace-nowrap"
            >
              <Download className="h-3.5 w-3.5" />
              <span>Download v{state.availableVersion}</span>
            </button>
          )}

          {state.phase === 'downloaded' && (
            <button
              type="button"
              onClick={quitAndInstall}
              className="inline-flex items-center gap-1.5 rounded-lg bg-emerald-500 px-4 py-2 text-xs font-bold text-slate-950 hover:bg-emerald-400 transition-colors whitespace-nowrap"
            >
              <RotateCcw className="h-3.5 w-3.5" />
              <span>Restart &amp; Install Update</span>
            </button>
          )}

          <button
            type="button"
            onClick={checkForUpdates}
            disabled={state.phase === 'checking' || state.phase === 'downloading'}
            className="inline-flex items-center gap-1.5 rounded-lg border border-slate-700 bg-well px-3.5 py-2 text-xs font-semibold text-slate-100 hover:border-cyan-500/60 hover:text-cyan-300 transition-colors whitespace-nowrap disabled:opacity-60"
          >
            <RefreshCw className={`h-3.5 w-3.5 ${state.phase === 'checking' ? 'animate-spin' : ''}`} />
            <span>{state.phase === 'checking' ? 'Checking...' : 'Check Now'}</span>
          </button>
        </div>
      </div>

      {/* Live Download Progress Bar */}
      {state.phase === 'downloading' && (
        <div className="rounded-lg border border-cyan-500/35 bg-canvas p-4 space-y-2">
          <div className="flex items-center justify-between text-xs">
            <span className="font-medium text-cyan-200">{state.statusMessage}</span>
            <span className="font-mono tabular-nums text-cyan-300">
              {state.progressPercent.toFixed(1)}%
              {state.totalBytes > 0
                ? ` · ${formatMb(state.transferredBytes)} / ${formatMb(state.totalBytes)}`
                : ''}
            </span>
          </div>
          <div className="h-2 w-full overflow-hidden rounded-full bg-slate-800">
            <div
              className="h-full rounded-full bg-cyan-400 transition-all duration-200"
              style={{ width: `${state.progressPercent}%` }}
            />
          </div>
          {state.bytesPerSecond > 0 && (
            <p className="text-[11px] font-mono text-slate-400">
              Speed: {(state.bytesPerSecond / (1024 * 1024)).toFixed(2)} MB/s — you can keep running
              your show while this downloads.
            </p>
          )}
        </div>
      )}

      {/* Friendly Plain-English Status Banner */}
      {state.statusMessage && state.phase !== 'downloading' && (
        <div
          className={`flex items-start gap-2.5 rounded-lg border px-3.5 py-2.5 text-xs ${
            state.phase === 'error'
              ? 'border-amber-500/40 bg-amber-500/10 text-amber-200'
              : state.phase === 'no-release'
              ? 'border-cyan-500/35 bg-cyan-500/10 text-cyan-100'
              : state.phase === 'downloaded' || state.phase === 'available'
              ? 'border-emerald-500/40 bg-emerald-500/10 text-emerald-200'
              : 'border-slate-800 bg-well text-slate-300'
          }`}
        >
          {state.phase === 'error' ? (
            <AlertCircle className="h-4 w-4 text-amber-400 shrink-0 mt-0.5" />
          ) : state.phase === 'no-release' ? (
            <Info className="h-4 w-4 text-cyan-400 shrink-0 mt-0.5" />
          ) : (
            <CheckCircle2 className="h-4 w-4 text-emerald-400 shrink-0 mt-0.5" />
          )}
          <div className="space-y-1">
            <p>{state.statusMessage}</p>
            {state.releaseNotes && (state.phase === 'available' || state.phase === 'downloaded') && (
              <p className="text-[11px] text-slate-300 whitespace-pre-line">{state.releaseNotes}</p>
            )}
          </div>
        </div>
      )}

      {/* Scheduled Background Check Frequency + Silent Auto-Update Behavior */}
      <div className="grid grid-cols-1 lg:grid-cols-12 gap-4 items-start">
        <div className="lg:col-span-4 rounded-lg border border-slate-800 bg-well p-4 space-y-2">
          <label
            htmlFor="booth-update-frequency"
            className="block text-xs font-semibold text-slate-100"
          >
            Automatic Check Frequency
          </label>
          <select
            id="booth-update-frequency"
            value={state.checkFrequency}
            onChange={(e) =>
              void savePreferences({
                checkFrequency: e.target.value as UpdateCheckFrequency,
              })
            }
            className="w-full rounded-lg border border-slate-700 bg-canvas px-3 py-2 text-xs text-slate-100 focus:border-cyan-500 focus:outline-none"
          >
            {CHECK_FREQUENCY_OPTIONS.map((opt) => (
              <option key={opt.value} value={opt.value}>
                {opt.label}
              </option>
            ))}
          </select>
          <p className="text-[11px] text-slate-400 leading-relaxed">
            Runs a quiet background check 10 seconds after launch (unless Manual Only) and repeats
            automatically on your chosen schedule.
          </p>
        </div>

        <div className="lg:col-span-8 rounded-lg border border-slate-800 bg-well p-4 space-y-2.5">
          <p className="text-xs font-semibold text-slate-100">Auto-Update Behavior</p>
          <div className="grid grid-cols-1 md:grid-cols-3 gap-2.5">
            {UPDATE_BEHAVIOR_OPTIONS.map((opt) => {
              const selected = state.updateBehavior === opt.value;
              return (
                <button
                  key={opt.value}
                  type="button"
                  onClick={() => void savePreferences({ updateBehavior: opt.value })}
                  className={`rounded-lg border p-3 text-left transition-colors ${
                    selected
                      ? 'border-cyan-500 bg-cyan-500/10 text-slate-100'
                      : 'border-slate-800 bg-canvas text-slate-300 hover:border-slate-700'
                  }`}
                >
                  <div className="flex items-center justify-between gap-1.5">
                    <span className="text-xs font-semibold">{opt.title}</span>
                    {selected && <CheckCircle2 className="h-3.5 w-3.5 text-cyan-400 shrink-0" />}
                  </div>
                  <p className="mt-1 text-[11px] text-slate-400 leading-relaxed">
                    {opt.description}
                  </p>
                </button>
              );
            })}
          </div>
        </div>
      </div>

      {/* Preset Preservation Guarantee + Update Source Toggle */}
      <div className="flex flex-col gap-3 sm:flex-row sm:items-center sm:justify-between text-xs text-slate-400">
        <div className="flex items-center gap-2">
          <ShieldCheck className="h-4 w-4 text-emerald-400 shrink-0" />
          <span>
            100% Preset-Safe Upgrades · Never deletes{' '}
            <code className="font-mono text-slate-300">%APPDATA%\MidiDirector\presets.json</code>
          </span>
        </div>

        <button
          type="button"
          onClick={() => setShowUpdateSourceEditor((v) => !v)}
          className="inline-flex items-center gap-1.5 text-xs font-medium text-cyan-400 hover:text-cyan-300 self-start sm:self-auto"
        >
          <Settings2 className="h-3.5 w-3.5" />
          <span>{showUpdateSourceEditor ? 'Hide Update Source' : 'Configure Update Source'}</span>
        </button>
      </div>

      {/* Customizable Update Source (GitHub owner/repo or custom HTTPS server URL) */}
      {showUpdateSourceEditor && (
        <form
          onSubmit={handleSaveSource}
          className="rounded-lg border border-slate-800 bg-canvas p-4 space-y-2.5"
        >
          <label htmlFor="custom-update-source" className="block text-xs font-medium text-slate-200">
            Update Source — GitHub Repository (<span className="font-mono">username/repo</span>) or
            Custom Update Server URL (<span className="font-mono">https://...</span>)
          </label>
          <div className="flex flex-col sm:flex-row gap-2">
            <input
              id="custom-update-source"
              type="text"
              value={sourceInput}
              onChange={(e) => setSourceInput(e.target.value)}
              placeholder="e.g. your-username/midi-director-desktop or https://updates.yourchurch.org/midi-director/"
              className="flex-1 rounded-lg border border-slate-700 bg-well px-3 py-2 font-mono text-xs text-slate-100 placeholder:text-slate-500 focus:border-cyan-500 focus:outline-none"
            />
            <button
              type="submit"
              className="rounded-lg bg-cyan-500 px-3.5 py-2 text-xs font-semibold text-slate-950 hover:bg-cyan-400 transition-colors whitespace-nowrap shrink-0"
            >
              Save Update Source
            </button>
          </div>
          <p className="text-[11px] text-slate-400 leading-relaxed">
            Stored in <span className="font-mono text-slate-300">%APPDATA%\MidiDirector\settings.json</span>{' '}
            so you can switch GitHub repos or self-hosted update URLs anytime without rebuilding.
            Leave blank to use the default <span className="font-mono">package.json</span> target (
            <span className="font-mono text-slate-300">{state.defaultRepo}</span>).
          </p>
          {sourceFeedback && (
            <p className={`text-[11px] ${sourceFeedback.ok ? 'text-emerald-300' : 'text-amber-300'}`}>
              {sourceFeedback.text}
            </p>
          )}
        </form>
      )}
    </section>
  );
};
