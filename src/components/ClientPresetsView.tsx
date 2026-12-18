import React, { useRef, useState } from 'react';
import {
  Briefcase,
  Check,
  CloudUpload,
  Copy,
  Download,
  FileText,
  FolderUp,
  KeyRound,
  Link2,
  Lock,
  Play,
  Plus,
  Search,
  Sparkles,
  Trash2,
} from 'lucide-react';
import { ClientPresetPackage, MidiPort, SharedPresetRecord, ShowProfile } from '../types/midi';
import { DeviceRemappingModal } from './DeviceRemappingModal';

interface ClientPresetsViewProps {
  activeProfile: ShowProfile;
  localPorts: MidiPort[];
  clientPackages: ClientPresetPackage[];
  onSaveClientPackage: (pkg: Omit<ClientPresetPackage, 'id' | 'createdAt' | 'profile'>) => void;
  onLoadClientPackage: (pkg: ClientPresetPackage) => void;
  onDeleteClientPackage: (pkgId: string) => void;
  onDownloadClientPackage: (pkg: ClientPresetPackage) => void;
  onCopyShareLink: (pkg: ClientPresetPackage) => void;
  onImportPackageJson: (jsonText: string) => void;
  onPublishShareCode: (pkg: {
    id?: string;
    clientName: string;
    venueRoom: string;
    integratorCompany: string;
    commissioningNotes: string;
    lockOnClientLoad: boolean;
    profile: ShowProfile;
  }) => Promise<string>;
  onLookupShareCode: (code: string) => Promise<SharedPresetRecord | null>;
  onApplyRemappedPreset: (
    shared: SharedPresetRecord,
    mapping: Record<string, string>
  ) => void;
  onBrowseStarterTemplates?: () => void;
}

export const ClientPresetsView: React.FC<ClientPresetsViewProps> = ({
  activeProfile,
  localPorts,
  clientPackages,
  onSaveClientPackage,
  onLoadClientPackage,
  onDeleteClientPackage,
  onDownloadClientPackage,
  onCopyShareLink,
  onImportPackageJson,
  onPublishShareCode,
  onLookupShareCode,
  onApplyRemappedPreset,
  onBrowseStarterTemplates,
}) => {
  const fileInputRef = useRef<HTMLInputElement | null>(null);
  const [clientName, setClientName] = useState('');
  const [venueRoom, setVenueRoom] = useState('');
  const [integratorCompany, setIntegratorCompany] = useState('');
  const [supportContact, setSupportContact] = useState('');
  const [commissioningNotes, setCommissioningNotes] = useState('');
  const [lockOnClientLoad, setLockOnClientLoad] = useState(true);
  const [defaultSimpleView, setDefaultSimpleView] = useState(true);
  const [includeWindowsStartup, setIncludeWindowsStartup] = useState(true);
  const [copiedId, setCopiedId] = useState<string | null>(null);
  const [copiedHandoffId, setCopiedHandoffId] = useState<string | null>(null);
  const [copiedShareCode, setCopiedShareCode] = useState<string | null>(null);

  // 6-character Firestore Share Code state
  const [lookupCode, setLookupCode] = useState('');
  const [lookupBusy, setLookupBusy] = useState(false);
  const [lookupError, setLookupError] = useState('');
  const [remappingPreset, setRemappingPreset] = useState<SharedPresetRecord | null>(null);
  const [publishingId, setPublishingId] = useState<string | null>(null);
  const [activePublishedCode, setActivePublishedCode] = useState<string>('');
  const [publishError, setPublishError] = useState<string>('');

  const handleLookupCode = async (e: React.FormEvent) => {
    e.preventDefault();
    if (!lookupCode.trim()) return;
    setLookupError('');
    setLookupBusy(true);
    try {
      const found = await onLookupShareCode(lookupCode.trim());
      if (!found) {
        setLookupError(`No cloud preset found for code "${lookupCode.trim().toUpperCase()}".`);
      } else {
        setRemappingPreset(found);
      }
    } catch (err: unknown) {
      setLookupError(err instanceof Error ? err.message : 'Unable to look up share code.');
    } finally {
      setLookupBusy(false);
    }
  };

  const handlePublishCode = async (pkg: {
    id?: string;
    clientName: string;
    venueRoom: string;
    integratorCompany: string;
    commissioningNotes: string;
    lockOnClientLoad: boolean;
    profile: ShowProfile;
  }) => {
    const key = pkg.id || '__active__';
    setPublishError('');
    setPublishingId(key);
    try {
      const code = await onPublishShareCode(pkg);
      if (key === '__active__') {
        setActivePublishedCode(code);
      }
    } catch (err: unknown) {
      setPublishError(err instanceof Error ? err.message : 'Unable to publish share code.');
    } finally {
      setPublishingId(null);
    }
  };

  const handleCreate = (e: React.FormEvent) => {
    e.preventDefault();
    if (!clientName.trim()) return;
    onSaveClientPackage({
      clientName: clientName.trim(),
      venueRoom: venueRoom.trim() || 'Main Auditorium / Booth',
      integratorCompany: integratorCompany.trim() || 'AV Systems Integrator',
      supportContact: supportContact.trim() || 'Contact your AV integrator for support',
      commissioningNotes:
        commissioningNotes.trim() ||
        'Pre-configured routing matrix tested at commissioning. Keep Show Lock armed during live services.',
      lockOnClientLoad,
      defaultSimpleView,
      includeWindowsStartup,
    });
    setClientName('');
    setVenueRoom('');
    setCommissioningNotes('');
  };

  const handleCopyHandoffSheet = async (pkg: ClientPresetPackage) => {
    const activeRoutes = pkg.profile.routes.filter((r) => r.enabled);
    const lines = [
      `MIDI DIRECTOR — CLIENT COMMISSIONING HANDOFF`,
      `Client / Organization: ${pkg.clientName}`,
      `Room / System: ${pkg.venueRoom}`,
      `Prepared By: ${pkg.integratorCompany} (${pkg.supportContact})`,
      `Created: ${new Date(pkg.createdAt).toLocaleDateString()}`,
      ``,
      `COMMISSIONING NOTES:`,
      pkg.commissioningNotes,
      ``,
      `CONFIGURED ENDPOINTS (${pkg.profile.ports.length}):`,
      ...pkg.profile.ports.map(
        (p) =>
          `- ${p.name} [${p.transport}]${p.hostIp ? ` (${p.hostIp}:${p.networkPort ?? 5004})` : ''}`
      ),
      ``,
      `ACTIVE ROUTING PATHS (${activeRoutes.length}):`,
      ...activeRoutes.map((r) => {
        const src = pkg.profile.ports.find((p) => p.id === r.sourceId)?.shortName || r.sourceId;
        const dst =
          pkg.profile.ports.find((p) => p.id === r.destinationId)?.shortName || r.destinationId;
        return `- ${src} -> ${dst}${r.label ? ` (${r.label})` : ''}`;
      }),
      ``,
      `CLIENT INSTRUCTIONS:`,
      `1. Open MIDI Director on your booth PC.`,
      `2. Open the shared setup link or import the attached .mididirector.json file.`,
      pkg.lockOnClientLoad
        ? `3. Show Lock will engage automatically so volunteers cannot accidentally unpatch routes.`
        : `3. Verify your connections in Simple Setup mode and arm Show Lock before showtime.`,
    ].join('\n');

    try {
      await navigator.clipboard.writeText(lines);
      setCopiedHandoffId(pkg.id);
      window.setTimeout(() => setCopiedHandoffId(null), 2200);
    } catch {
      // ignore clipboard restriction
    }
  };

  const handleFileChange = (e: React.ChangeEvent<HTMLInputElement>) => {
    const file = e.target.files?.[0];
    if (!file) return;
    const reader = new FileReader();
    reader.onload = () => {
      if (typeof reader.result === 'string') {
        onImportPackageJson(reader.result);
      }
    };
    reader.readAsText(file);
    e.target.value = '';
  };

  return (
    <div className="space-y-6">
      <div className="flex flex-col gap-3 sm:flex-row sm:items-end sm:justify-between">
        <div>
          <h1 className="font-display text-2xl font-semibold tracking-tight text-slate-50">
            AV Integrator Client Presets &amp; Delivery
          </h1>
          <p className="mt-1 text-sm text-slate-400 max-w-2xl">
            Build turnkey MIDI routing packages for churches, theaters, and venues—then send clients
            a one-click setup link, a portable preset file, or a commissioning handoff sheet.
          </p>
        </div>

        <div className="flex flex-wrap items-center gap-2 shrink-0">
          {onBrowseStarterTemplates && (
            <button
              type="button"
              onClick={onBrowseStarterTemplates}
              className="inline-flex items-center gap-1.5 rounded-lg border border-slate-700 bg-surface px-3.5 py-2 text-xs font-medium text-slate-300 hover:border-cyan-500/60 hover:text-cyan-300 transition-colors whitespace-nowrap shrink-0"
            >
              <Sparkles className="h-3.5 w-3.5" />
              <span>Browse Starter Templates</span>
            </button>
          )}
          <button
            type="button"
            onClick={() => fileInputRef.current?.click()}
            className="inline-flex items-center gap-1.5 rounded-lg border border-slate-700 bg-surface px-3.5 py-2 text-xs font-medium text-slate-200 hover:border-cyan-500/60 hover:text-cyan-300 transition-colors whitespace-nowrap shrink-0"
          >
            <FolderUp className="h-3.5 w-3.5" />
            <span>Import Client Preset File</span>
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

      {/* 6-Character Cloud Share Code Import & Publish Bar */}
      <section className="grid grid-cols-1 lg:grid-cols-2 gap-4">
        <form
          onSubmit={handleLookupCode}
          className="rounded-xl border border-slate-800 bg-surface p-5 space-y-3"
        >
          <div className="flex items-center gap-2">
            <KeyRound className="h-4 w-4 text-cyan-400 shrink-0" />
            <h2 className="font-display text-sm font-semibold text-slate-100">
              Import Preset by 6-Character Share Code
            </h2>
          </div>
          <p className="text-xs text-slate-400">
            Enter a code from another engineer or integrator (e.g.{' '}
            <span className="font-mono text-slate-200">MIDI-94</span>). You&apos;ll map logical
            device roles to your local MIDI ports before routes are applied.
          </p>
          <div className="flex items-center gap-2">
            <input
              type="text"
              value={lookupCode}
              onChange={(e) => {
                setLookupCode(e.target.value.toUpperCase());
                if (lookupError) setLookupError('');
              }}
              placeholder="MIDI-94"
              maxLength={7}
              aria-label="6-character share code"
              className="flex-1 rounded-lg border border-slate-700 bg-canvas px-3.5 py-2 font-mono text-sm font-semibold tracking-widest text-cyan-300 placeholder:text-slate-600 focus:border-cyan-500 focus:outline-none"
            />
            <button
              type="submit"
              disabled={lookupBusy || !lookupCode.trim()}
              className="inline-flex items-center gap-1.5 rounded-lg bg-cyan-500 px-4 py-2 text-xs font-semibold text-slate-950 hover:bg-cyan-400 transition-colors whitespace-nowrap disabled:opacity-50"
            >
              <Search className="h-3.5 w-3.5" />
              <span>{lookupBusy ? 'Looking up...' : 'Import & Remap'}</span>
            </button>
          </div>
          {lookupError && <p className="text-xs text-rose-300">{lookupError}</p>}
        </form>

        <div className="rounded-xl border border-slate-800 bg-surface p-5 space-y-3">
          <div className="flex items-center justify-between gap-2">
            <div className="flex items-center gap-2">
              <CloudUpload className="h-4 w-4 text-cyan-400 shrink-0" />
              <h2 className="font-display text-sm font-semibold text-slate-100">
                Quick-Publish Active Profile to Cloud Code
              </h2>
            </div>
            {activePublishedCode && (
              <button
                type="button"
                onClick={() => {
                  navigator.clipboard?.writeText(activePublishedCode).catch(() => {});
                  setCopiedShareCode(activePublishedCode);
                  window.setTimeout(() => setCopiedShareCode(null), 2000);
                }}
                className="inline-flex items-center gap-1.5 rounded-md border border-emerald-500/40 bg-emerald-500/15 px-2.5 py-1 font-mono text-xs font-bold text-emerald-300"
              >
                <span>{activePublishedCode}</span>
                {copiedShareCode === activePublishedCode ? (
                  <Check className="h-3 w-3" />
                ) : (
                  <Copy className="h-3 w-3" />
                )}
              </button>
            )}
          </div>
          <p className="text-xs text-slate-400">
            Generate a 6-character Firestore code for{' '}
            <strong className="text-slate-200">{activeProfile.name}</strong> so any booth PC can
            pull and remap it instantly—zero email setup required.
          </p>
          <div className="flex items-center justify-between gap-2">
            <button
              type="button"
              disabled={publishingId === '__active__'}
              onClick={() =>
                handlePublishCode({
                  clientName: activeProfile.name,
                  venueRoom: activeProfile.venue,
                  integratorCompany: integratorCompany.trim() || 'MIDI Director Booth',
                  commissioningNotes:
                    commissioningNotes.trim() || activeProfile.description,
                  lockOnClientLoad,
                  profile: activeProfile,
                })
              }
              className="inline-flex items-center gap-1.5 rounded-lg border border-cyan-500/50 bg-cyan-500/15 px-3.5 py-2 text-xs font-semibold text-cyan-300 hover:bg-cyan-500/25 transition-colors whitespace-nowrap disabled:opacity-50"
            >
              <CloudUpload className="h-3.5 w-3.5" />
              <span>
                {publishingId === '__active__'
                  ? 'Publishing...'
                  : 'Generate 6-Char Share Code'}
              </span>
            </button>
            {publishError && <p className="text-xs text-rose-300 truncate">{publishError}</p>}
          </div>
        </div>
      </section>

      {/* Package Current Booth Setup for a Client */}
      <section className="rounded-xl border border-slate-800 bg-surface p-6 space-y-5">
        <div className="flex flex-col gap-1 sm:flex-row sm:items-center sm:justify-between border-b border-slate-800 pb-4">
          <div className="flex items-center gap-2.5">
            <Briefcase className="h-4 w-4 text-cyan-400 shrink-0" />
            <div>
              <h2 className="font-display text-base font-semibold text-slate-100">
                Create Client Delivery Package From Current Routing
              </h2>
              <p className="text-xs text-slate-400">
                Snapshots{' '}
                <span className="font-medium text-slate-200">{activeProfile.name}</span> (
                {activeProfile.ports.length} ports ·{' '}
                {activeProfile.routes.filter((r) => r.enabled).length} active routes ·{' '}
                {activeProfile.macros.length} macros) into a ready-to-send client preset.
              </p>
            </div>
          </div>
        </div>

        <form onSubmit={handleCreate} className="space-y-4">
          <div className="grid grid-cols-1 md:grid-cols-2 lg:grid-cols-4 gap-3.5">
            <div>
              <label htmlFor="cl-name" className="block text-xs font-medium text-slate-300 mb-1.5">
                Client / Organization Name
              </label>
              <input
                id="cl-name"
                type="text"
                required
                value={clientName}
                onChange={(e) => setClientName(e.target.value)}
                placeholder="e.g., Grace Community Church"
                className="w-full rounded-lg border border-slate-700/80 bg-canvas px-3 py-2 text-sm text-slate-100 placeholder:text-slate-500 focus:border-cyan-500 focus:outline-none"
              />
            </div>

            <div>
              <label htmlFor="cl-room" className="block text-xs font-medium text-slate-300 mb-1.5">
                Venue / Room
              </label>
              <input
                id="cl-room"
                type="text"
                value={venueRoom}
                onChange={(e) => setVenueRoom(e.target.value)}
                placeholder="e.g., Main Sanctuary FOH"
                className="w-full rounded-lg border border-slate-700/80 bg-canvas px-3 py-2 text-sm text-slate-100 placeholder:text-slate-500 focus:border-cyan-500 focus:outline-none"
              />
            </div>

            <div>
              <label htmlFor="cl-int" className="block text-xs font-medium text-slate-300 mb-1.5">
                Integrator Company
              </label>
              <input
                id="cl-int"
                type="text"
                value={integratorCompany}
                onChange={(e) => setIntegratorCompany(e.target.value)}
                placeholder="e.g., Skyline AV Systems"
                className="w-full rounded-lg border border-slate-700/80 bg-canvas px-3 py-2 text-sm text-slate-100 placeholder:text-slate-500 focus:border-cyan-500 focus:outline-none"
              />
            </div>

            <div>
              <label htmlFor="cl-sup" className="block text-xs font-medium text-slate-300 mb-1.5">
                Support Phone / Email
              </label>
              <input
                id="cl-sup"
                type="text"
                value={supportContact}
                onChange={(e) => setSupportContact(e.target.value)}
                placeholder="e.g., support@skylineav.com"
                className="w-full rounded-lg border border-slate-700/80 bg-canvas px-3 py-2 text-sm text-slate-100 placeholder:text-slate-500 focus:border-cyan-500 focus:outline-none"
              />
            </div>
          </div>

          <div>
            <label htmlFor="cl-notes" className="block text-xs font-medium text-slate-300 mb-1.5">
              Commissioning &amp; Volunteer Notes (Displayed to Client)
            </label>
            <textarea
              id="cl-notes"
              rows={2}
              value={commissioningNotes}
              onChange={(e) => setCommissioningNotes(e.target.value)}
              placeholder="e.g., Prime iPad on Stage Wi-Fi 5GHz triggers Onyx Lighting Scenes 1-12 and Dante Rivage Snapshot recalls. Leave Show Lock ON during Sunday service."
              className="w-full rounded-lg border border-slate-700/80 bg-canvas px-3 py-2 text-sm text-slate-100 placeholder:text-slate-500 focus:border-cyan-500 focus:outline-none"
            />
          </div>

          <div className="flex flex-col gap-3 lg:flex-row lg:items-center lg:justify-between border-t border-slate-800/80 pt-4">
            <div className="flex flex-wrap items-center gap-5 text-xs text-slate-300">
              <label className="inline-flex items-center gap-2 cursor-pointer">
                <input
                  type="checkbox"
                  checked={lockOnClientLoad}
                  onChange={(e) => setLockOnClientLoad(e.target.checked)}
                  className="h-3.5 w-3.5 accent-cyan-500"
                />
                <span>Auto-arm Show Lock on client PC (Volunteer-Safe)</span>
              </label>

              <label className="inline-flex items-center gap-2 cursor-pointer">
                <input
                  type="checkbox"
                  checked={defaultSimpleView}
                  onChange={(e) => setDefaultSimpleView(e.target.checked)}
                  className="h-3.5 w-3.5 accent-cyan-500"
                />
                <span>Open in Simple Setup for volunteers</span>
              </label>

              <label className="inline-flex items-center gap-2 cursor-pointer">
                <input
                  type="checkbox"
                  checked={includeWindowsStartup}
                  onChange={(e) => setIncludeWindowsStartup(e.target.checked)}
                  className="h-3.5 w-3.5 accent-cyan-500"
                />
                <span>Include silent Windows tray startup config</span>
              </label>
            </div>

            <button
              type="submit"
              className="inline-flex items-center justify-center gap-1.5 rounded-lg bg-cyan-500 px-4 py-2 text-xs font-semibold text-slate-950 hover:bg-cyan-400 transition-colors whitespace-nowrap shrink-0"
            >
              <Plus className="h-3.5 w-3.5" />
              <span>Save Client Preset Package</span>
            </button>
          </div>
        </form>
      </section>

      {/* Saved Client Packages Library */}
      <section className="space-y-3">
        <div className="flex items-center justify-between">
          <h2 className="font-display text-base font-semibold text-slate-100">
            Client Preset Library ({clientPackages.length})
          </h2>
          <span className="text-xs text-slate-500">
            Send via direct share link, downloadable .json file, or text handoff sheet
          </span>
        </div>

        <div className="grid grid-cols-1 lg:grid-cols-2 gap-4">
          {clientPackages.map((pkg) => {
            const activeCount = pkg.profile.routes.filter((r) => r.enabled).length;
            return (
              <div
                key={pkg.id}
                className="flex flex-col justify-between rounded-xl border border-slate-800 bg-surface p-5 space-y-4"
              >
                <div>
                  <div className="flex items-start justify-between gap-3">
                    <div>
                      <h3 className="font-display text-base font-semibold text-slate-50">
                        {pkg.clientName}
                      </h3>
                      <p className="mt-0.5 text-xs text-slate-400">
                        {pkg.venueRoom} <span aria-hidden="true">·</span> {pkg.integratorCompany}
                      </p>
                    </div>
                    <button
                      type="button"
                      onClick={() => onDeleteClientPackage(pkg.id)}
                      aria-label={`Delete preset for ${pkg.clientName}`}
                      className="rounded-md p-1.5 text-slate-500 hover:bg-slate-800 hover:text-rose-400 transition-colors"
                    >
                      <Trash2 className="h-3.5 w-3.5" />
                    </button>
                  </div>

                  <p className="mt-2.5 text-xs leading-relaxed text-slate-400">
                    {pkg.commissioningNotes}
                  </p>

                  <div className="mt-3 flex flex-wrap items-center gap-x-3 gap-y-1 text-xs text-slate-400 font-mono tabular-nums">
                    <span>{pkg.profile.ports.length} ports</span>
                    <span aria-hidden="true">·</span>
                    <span>{activeCount} routes</span>
                    <span aria-hidden="true">·</span>
                    <span>{pkg.supportContact}</span>
                    {pkg.lockOnClientLoad && (
                      <>
                        <span aria-hidden="true">·</span>
                        <span className="inline-flex items-center gap-1 text-amber-300 font-sans">
                          <Lock className="h-3 w-3" /> Volunteer Lock
                        </span>
                      </>
                    )}
                  </div>
                </div>

                <div className="flex flex-wrap items-center gap-2 border-t border-slate-800/80 pt-3.5">
                  <button
                    type="button"
                    onClick={() => onLoadClientPackage(pkg)}
                    className="inline-flex items-center gap-1.5 rounded-lg bg-cyan-500 px-3 py-1.5 text-xs font-semibold text-slate-950 hover:bg-cyan-400 transition-colors whitespace-nowrap shrink-0"
                  >
                    <Play className="h-3 w-3 fill-current" />
                    <span>Load in Console</span>
                  </button>

                  <button
                    type="button"
                    disabled={publishingId === pkg.id}
                    onClick={() =>
                      handlePublishCode({
                        id: pkg.id,
                        clientName: pkg.clientName,
                        venueRoom: pkg.venueRoom,
                        integratorCompany: pkg.integratorCompany,
                        commissioningNotes: pkg.commissioningNotes,
                        lockOnClientLoad: pkg.lockOnClientLoad,
                        profile: pkg.profile,
                      })
                    }
                    className="inline-flex items-center gap-1.5 rounded-lg border border-cyan-500/40 bg-cyan-500/10 px-3 py-1.5 text-xs font-semibold text-cyan-300 hover:bg-cyan-500/20 transition-colors whitespace-nowrap shrink-0 disabled:opacity-50"
                  >
                    <CloudUpload className="h-3 w-3" />
                    <span>
                      {publishingId === pkg.id
                        ? 'Publishing...'
                        : pkg.shareCode
                        ? `Code: ${pkg.shareCode}`
                        : 'Publish 6-Char Code'}
                    </span>
                  </button>

                  {pkg.shareCode && (
                    <button
                      type="button"
                      onClick={() => {
                        navigator.clipboard?.writeText(pkg.shareCode!).catch(() => {});
                        setCopiedShareCode(pkg.shareCode!);
                        window.setTimeout(() => setCopiedShareCode(null), 2000);
                      }}
                      className="inline-flex items-center gap-1 rounded-lg border border-emerald-500/40 bg-emerald-500/15 px-2.5 py-1.5 font-mono text-xs font-bold text-emerald-300 whitespace-nowrap shrink-0"
                    >
                      {copiedShareCode === pkg.shareCode ? (
                        <Check className="h-3 w-3" />
                      ) : (
                        <Copy className="h-3 w-3" />
                      )}
                      <span>{pkg.shareCode}</span>
                    </button>
                  )}

                  <button
                    type="button"
                    onClick={() => {
                      onCopyShareLink(pkg);
                      setCopiedId(pkg.id);
                      window.setTimeout(() => setCopiedId(null), 2200);
                    }}
                    className="inline-flex items-center gap-1.5 rounded-lg border border-slate-700 bg-well px-3 py-1.5 text-xs font-medium text-slate-200 hover:border-cyan-500/60 hover:text-cyan-300 transition-colors whitespace-nowrap shrink-0"
                  >
                    {copiedId === pkg.id ? (
                      <Check className="h-3 w-3 text-emerald-400" />
                    ) : (
                      <Link2 className="h-3 w-3" />
                    )}
                    <span>{copiedId === pkg.id ? 'Link Copied' : 'Copy Client Link'}</span>
                  </button>

                  <button
                    type="button"
                    onClick={() => onDownloadClientPackage(pkg)}
                    className="inline-flex items-center gap-1.5 rounded-lg border border-slate-700 bg-well px-3 py-1.5 text-xs font-medium text-slate-200 hover:border-cyan-500/60 hover:text-cyan-300 transition-colors whitespace-nowrap shrink-0"
                  >
                    <Download className="h-3 w-3" />
                    <span>Download File</span>
                  </button>

                  <button
                    type="button"
                    onClick={() => handleCopyHandoffSheet(pkg)}
                    className="inline-flex items-center gap-1.5 rounded-lg border border-slate-800 bg-well px-3 py-1.5 text-xs font-medium text-slate-300 hover:border-slate-600 hover:text-slate-100 transition-colors whitespace-nowrap shrink-0"
                  >
                    {copiedHandoffId === pkg.id ? (
                      <Check className="h-3 w-3 text-emerald-400" />
                    ) : (
                      <FileText className="h-3 w-3" />
                    )}
                    <span>
                      {copiedHandoffId === pkg.id ? 'Handoff Copied' : 'Copy Handoff Sheet'}
                    </span>
                  </button>
                </div>
              </div>
            );
          })}
        </div>
      </section>

      {remappingPreset && (
        <DeviceRemappingModal
          sharedPreset={remappingPreset}
          localPorts={localPorts}
          onCancel={() => setRemappingPreset(null)}
          onConfirm={(shared, mapping) => {
            onApplyRemappedPreset(shared, mapping);
            setRemappingPreset(null);
            setLookupCode('');
          }}
        />
      )}
    </div>
  );
};
