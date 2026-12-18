import React, { useCallback, useEffect, useState } from 'react';
import { createPortal } from 'react-dom';
import {
  AlertCircle,
  CheckCircle2,
  Download,
  Info,
  RefreshCw,
  RotateCcw,
  Settings2,
  ShieldCheck,
  Sparkles,
  X,
} from 'lucide-react';

export type UpdateStatusPhase =
  | 'idle'
  | 'checking'
  | 'available'
  | 'downloading'
  | 'downloaded'
  | 'up-to-date'
  | 'no-release'
  | 'error';

export interface DesktopUpdaterState {
  isElectron: boolean;
  isPackaged: boolean;
  currentVersion: string;
  phase: UpdateStatusPhase;
  availableVersion: string;
  releaseDate: string;
  progressPercent: number;
  bytesPerSecond: number;
  transferredBytes: number;
  totalBytes: number;
  statusMessage: string;
  updateSource: string;
  resolvedLabel: string;
  defaultRepo: string;
}

export function useDesktopUpdater() {
  const [state, setState] = useState<DesktopUpdaterState>({
    isElectron: false,
    isPackaged: false,
    currentVersion: '1.0.0',
    phase: 'idle',
    availableVersion: '',
    releaseDate: '',
    progressPercent: 0,
    bytesPerSecond: 0,
    transferredBytes: 0,
    totalBytes: 0,
    statusMessage: '',
    updateSource: '',
    resolvedLabel: 'GitHub: YOUR-GITHUB-USERNAME/midi-director-desktop (Default)',
    defaultRepo: 'YOUR-GITHUB-USERNAME/midi-director-desktop',
  });

  useEffect(() => {
    const api = window.midiDirectorAPI || window.midiDirectorDesktop;
    if (!api?.isElectron) return;

    setState((prev) => ({ ...prev, isElectron: true }));

    api.getUpdateSettings?.().then((settings) => {
      if (!settings) return;
      const savedSource = settings.updateSource ?? settings.customFeedUrl ?? '';
      setState((prev) => ({
        ...prev,
        isElectron: true,
        isPackaged: Boolean(settings.isPackaged),
        currentVersion: settings.currentVersion || prev.currentVersion,
        updateSource: savedSource,
        resolvedLabel: settings.resolvedLabel || prev.resolvedLabel,
        defaultRepo: settings.defaultRepo || prev.defaultRepo,
      }));
    });

    const offAvailable = api.onUpdateAvailable?.((info) => {
      setState((prev) => ({
        ...prev,
        phase: 'available',
        availableVersion: info.version || 'New Release',
        releaseDate: info.releaseDate || '',
        statusMessage: `Version ${info.version} is ready to download.`,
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
      setState((prev) => ({
        ...prev,
        phase: 'downloaded',
        availableVersion: info.version || prev.availableVersion || 'Latest',
        progressPercent: 100,
        statusMessage: `Version ${info.version || prev.availableVersion} downloaded. Click Restart & Install Update.`,
      }));
    });

    const offNotAvailable = api.onUpdateNotAvailable?.((info) => {
      setState((prev) => ({
        ...prev,
        phase: 'up-to-date',
        statusMessage: `You are running the latest version (v${info.version || prev.currentVersion}).`,
      }));
    });

    const offError = api.onUpdateError?.((err) => {
      const isNotFound = Boolean(err?.isNotFound);
      setState((prev) => ({
        ...prev,
        phase: isNotFound ? 'no-release' : 'error',
        statusMessage:
          err?.message ||
          (isNotFound
            ? 'No published updates found yet — you are on the latest local build.'
            : 'Unable to check for updates right now.'),
      }));
    });

    return () => {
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
      setState((prev) => ({
        ...prev,
        phase: 'up-to-date',
        statusMessage:
          'Built-in auto-updates are active inside the installed Windows app (Midi Director Setup.exe).',
      }));
      return;
    }

    setState((prev) => ({
      ...prev,
      phase: 'checking',
      statusMessage: 'Checking for the latest Midi Director release...',
    }));

    try {
      const res = await api.checkForUpdates();
      if (res?.isDevMode) {
        setState((prev) => ({
          ...prev,
          phase: 'up-to-date',
          statusMessage:
            res.message || 'Running in developer mode — you are on the latest local build.',
        }));
      } else if (res?.isNotFound) {
        setState((prev) => ({
          ...prev,
          phase: 'no-release',
          statusMessage:
            res.message || 'No published updates found yet — you are on the latest local build.',
        }));
      } else if (!res?.ok && res?.error) {
        setState((prev) => ({
          ...prev,
          phase: 'error',
          statusMessage: res.error || 'Unable to check for updates right now.',
        }));
      }
    } catch {
      setState((prev) => ({
        ...prev,
        phase: 'error',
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

  const saveUpdateSource = useCallback(async (rawSource: string) => {
    const trimmed = rawSource.trim();
    const api = window.midiDirectorAPI || window.midiDirectorDesktop;
    const setter = api?.setUpdateSource || api?.setUpdateFeedUrl;
    if (!setter) {
      setState((prev) => ({
        ...prev,
        updateSource: trimmed,
        resolvedLabel: trimmed
          ? trimmed.startsWith('http')
            ? `Server: ${trimmed}`
            : `GitHub: ${trimmed}`
          : `GitHub: ${prev.defaultRepo} (Default)`,
        statusMessage: trimmed
          ? 'Update Source saved.'
          : 'Restored default package.json update repository.',
      }));
      return { ok: true, updateSource: trimmed };
    }
    const res = await setter(trimmed);
    if (res?.ok) {
      setState((prev) => ({
        ...prev,
        phase: prev.phase === 'error' || prev.phase === 'no-release' ? 'idle' : prev.phase,
        updateSource: res.updateSource ?? res.customFeedUrl ?? trimmed,
        resolvedLabel: res.resolvedLabel || prev.resolvedLabel,
        statusMessage: trimmed
          ? `Update Source saved (${res.resolvedLabel || trimmed}).`
          : `Restored default update source (${prev.defaultRepo}).`,
      }));
    }
    return res;
  }, []);

  return {
    state,
    checkForUpdates,
    downloadUpdate,
    quitAndInstall,
    saveUpdateSource,
  };
}

/**
 * Compact header bar update button + quick Update Source modal so operators can
 * check updates or switch the GitHub repo / server URL anytime without rebuilding.
 */
export const HeaderUpdateButton: React.FC = () => {
  const { state, checkForUpdates, downloadUpdate, quitAndInstall, saveUpdateSource } =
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
    const res = await saveUpdateSource(sourceInput);
    if (res && !res.ok && res.error) {
      setSourceFeedback({ ok: false, text: res.error });
    } else {
      setSourceFeedback({
        ok: true,
        text: sourceInput.trim()
          ? 'Update Source saved to %APPDATA%\\MidiDirector\\settings.json.'
          : 'Restored default package.json update source.',
      });
    }
  };

  return (
    <>
      <div className="inline-flex items-center gap-1.5 shrink-0">
        {state.phase === 'downloaded' ? (
          <button
            type="button"
            onClick={quitAndInstall}
            className="inline-flex items-center gap-1.5 rounded-lg bg-emerald-500 px-3 py-2 text-xs font-semibold text-slate-950 hover:bg-emerald-400 transition-colors whitespace-nowrap shrink-0"
            title="Restart Midi Director and install the downloaded update (your presets stay safe)"
          >
            <RotateCcw className="h-3.5 w-3.5" />
            <span>Restart &amp; Install v{state.availableVersion}</span>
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
            onClick={downloadUpdate}
            className="inline-flex items-center gap-1.5 rounded-lg border border-emerald-500/50 bg-emerald-500/15 px-3 py-2 text-xs font-semibold text-emerald-300 hover:bg-emerald-500/25 transition-colors whitespace-nowrap shrink-0"
            title={`Download Midi Director v${state.availableVersion}`}
          >
            <Sparkles className="h-3.5 w-3.5" />
            <span>Download v{state.availableVersion}</span>
          </button>
        ) : (
          <button
            type="button"
            onClick={() => setModalOpen(true)}
            className="hidden sm:inline-flex items-center gap-1.5 rounded-lg border border-slate-700 bg-well px-3 py-2 text-xs font-medium text-slate-300 hover:border-cyan-500/60 hover:text-cyan-300 transition-colors whitespace-nowrap shrink-0"
            title={state.statusMessage || `Midi Director v${state.currentVersion} — Updates & Update Source`}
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
            className="fixed inset-0 z-[100] flex min-h-screen w-screen items-center justify-center bg-black/70 p-4 backdrop-blur-xs"
            role="dialog"
            aria-modal="true"
            aria-labelledby="update-modal-title"
            onClick={(e) => {
              if (e.target === e.currentTarget) setModalOpen(false);
            }}
          >
          <div className="w-full max-w-lg rounded-xl border border-slate-800 bg-surface p-6 space-y-4 shadow-2xl">
            <div className="flex items-start justify-between gap-3 border-b border-slate-800 pb-3.5">
              <div>
                <div className="flex items-center gap-2">
                  <h2 id="update-modal-title" className="font-display text-base font-semibold text-slate-100">
                    Software Updates &amp; Update Source
                  </h2>
                  <span className="rounded-md border border-slate-700 bg-canvas px-2 py-0.5 font-mono text-[11px] text-cyan-300">
                    v{state.currentVersion}
                  </span>
                </div>
                <p className="mt-1 text-xs text-slate-400">
                  Active Source: <span className="font-mono text-slate-200">{state.resolvedLabel}</span>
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

            {state.statusMessage && (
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
                <span className="leading-relaxed">{state.statusMessage}</span>
              </div>
            )}

            <form onSubmit={handleSaveSource} className="space-y-2.5">
              <label
                htmlFor="modal-update-source"
                className="block text-xs font-medium text-slate-200"
              >
                Update Source (GitHub <span className="font-mono">username/repo</span> or Custom{' '}
                <span className="font-mono">https://</span> Server URL)
              </label>
              <div className="flex flex-col sm:flex-row gap-2">
                <input
                  id="modal-update-source"
                  type="text"
                  value={sourceInput}
                  onChange={(e) => setSourceInput(e.target.value)}
                  placeholder="your-username/midi-director-desktop or https://updates.example.com/"
                  className="flex-1 rounded-lg border border-slate-700 bg-canvas px-3 py-2 font-mono text-xs text-slate-100 placeholder:text-slate-500 focus:border-cyan-500 focus:outline-none"
                />
                <button
                  type="submit"
                  className="rounded-lg border border-slate-700 bg-well px-3.5 py-2 text-xs font-semibold text-slate-100 hover:border-cyan-500/60 hover:text-cyan-300 transition-colors whitespace-nowrap shrink-0"
                >
                  Save Source
                </button>
              </div>
              <p className="text-[11px] text-slate-400 leading-relaxed">
                Saved to <span className="font-mono text-slate-300">%APPDATA%\MidiDirector\settings.json</span>{' '}
                so you can point to any GitHub repository or update server anytime without rebuilding.
                Leave blank to use the default <span className="font-mono">package.json</span> target.
              </p>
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
 * Full Desktop Auto-Updater settings card inside the Windows & Booth tab.
 */
export const AutoUpdateSettingsCard: React.FC = () => {
  const { state, checkForUpdates, downloadUpdate, quitAndInstall, saveUpdateSource } =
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
    const res = await saveUpdateSource(sourceInput);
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
    <section className="rounded-xl border border-emerald-500/35 bg-surface p-6 space-y-4">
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
                Built-In Automatic Software Updates
              </h2>
              <span className="rounded-md border border-slate-700 bg-canvas px-2 py-0.5 font-mono text-[11px] text-cyan-300">
                v{state.currentVersion}
              </span>
            </div>
            <p className="mt-0.5 text-xs text-slate-400 max-w-2xl">
              Keep your booth PC up to date in one click with zero terminal windows. Active source:{' '}
              <span className="font-mono text-slate-200">{state.resolvedLabel}</span>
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
            <span>{state.phase === 'checking' ? 'Checking...' : 'Check for Updates'}</span>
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

      {/* Friendly Plain-English Status Banner (zero raw 404 or HTTP header dumps) */}
      {state.statusMessage && state.phase !== 'downloading' && (
        <div
          className={`flex items-center gap-2.5 rounded-lg border px-3.5 py-2.5 text-xs ${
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
            <AlertCircle className="h-4 w-4 text-amber-400 shrink-0" />
          ) : state.phase === 'no-release' ? (
            <Info className="h-4 w-4 text-cyan-400 shrink-0" />
          ) : (
            <CheckCircle2 className="h-4 w-4 text-emerald-400 shrink-0" />
          )}
          <span>{state.statusMessage}</span>
        </div>
      )}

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
            Leave blank to fall back to the default <span className="font-mono">package.json</span>{' '}
            publish target (<span className="font-mono text-slate-300">{state.defaultRepo}</span>).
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
