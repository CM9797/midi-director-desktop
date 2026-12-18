import React, { useMemo, useState } from 'react';
import {
  Download,
  Pause,
  Play,
  Search,
  Send,
  Trash2,
} from 'lucide-react';
import { MidiMessageType, MidiPacketLog, MidiPort } from '../types/midi';
import { encodeMidiBytes, midiNoteToName } from '../engine/midiCodec';

interface MonitorViewProps {
  ports: MidiPort[];
  logs: MidiPacketLog[];
  paused: boolean;
  onTogglePause: () => void;
  onClearLogs: () => void;
  onInjectMidi: (sourceId: string, bytes: number[], summary?: string) => void;
}

export const MonitorView: React.FC<MonitorViewProps> = ({
  ports,
  logs,
  paused,
  onTogglePause,
  onClearLogs,
  onInjectMidi,
}) => {
  const [searchQuery, setSearchQuery] = useState('');
  const [directionFilter, setDirectionFilter] = useState<'ALL' | 'IN' | 'OUT' | 'FAN'>('ALL');
  const [typeFilter, setTypeFilter] = useState<'ALL' | MidiMessageType>('ALL');

  // Bench MIDI Packet Injector state
  const inputPorts = useMemo(
    () => ports.filter((p) => p.direction === 'input' || p.direction === 'duplex'),
    [ports]
  );
  const [injectSourceId, setInjectSourceId] = useState(inputPorts[0]?.id || '');
  const [injectType, setInjectType] = useState<MidiMessageType>('Note On');
  const [injectChannel, setInjectChannel] = useState(1);
  const [injectD1, setInjectD1] = useState(60);
  const [injectD2, setInjectD2] = useState(127);

  const filteredLogs = useMemo(() => {
    const q = searchQuery.trim().toLowerCase();
    return logs.filter((log) => {
      if (directionFilter !== 'ALL' && log.direction !== directionFilter) return false;
      if (typeFilter !== 'ALL' && log.type !== typeFilter) return false;
      if (!q) return true;
      return (
        log.sourcePortName.toLowerCase().includes(q) ||
        log.destinationPortName.toLowerCase().includes(q) ||
        log.summary.toLowerCase().includes(q) ||
        log.rawHex.toLowerCase().includes(q)
      );
    });
  }, [directionFilter, logs, searchQuery, typeFilter]);

  const handleInject = (e: React.FormEvent) => {
    e.preventDefault();
    const targetSrc = injectSourceId || inputPorts[0]?.id;
    if (!targetSrc) return;
    const bytes = encodeMidiBytes(injectType, injectChannel, injectD1, injectD2);
    onInjectMidi(targetSrc, bytes);
  };

  const handleExportCsv = () => {
    const headers = [
      'Timestamp',
      'Direction',
      'Source',
      'Destination',
      'Channel',
      'Type',
      'Summary',
      'Raw Hex',
      'Latency (ms)',
    ];
    const rows = filteredLogs.map((l) => [
      l.timestamp,
      l.direction,
      `"${l.sourcePortName.replace(/"/g, '""')}"`,
      `"${l.destinationPortName.replace(/"/g, '""')}"`,
      l.channel ?? '',
      l.type,
      `"${l.summary.replace(/"/g, '""')}"`,
      `"${l.rawHex}"`,
      l.latencyMs.toFixed(1),
    ]);
    const csv = [headers.join(','), ...rows.map((r) => r.join(','))].join('\n');
    const blob = new Blob([csv], { type: 'text/csv;charset=utf-8;' });
    const url = URL.createObjectURL(blob);
    const a = document.createElement('a');
    a.href = url;
    a.download = `midi-director-trace-${Date.now()}.csv`;
    a.click();
    URL.revokeObjectURL(url);
  };

  return (
    <div className="space-y-6">
      <div className="flex flex-col gap-3 sm:flex-row sm:items-end sm:justify-between">
        <div>
          <h1 className="font-display text-2xl font-semibold tracking-tight text-slate-50">
            Live MIDI Packet Monitor &amp; Bench Injector
          </h1>
          <p className="mt-1 text-sm text-slate-400 max-w-2xl">
            Inspect millisecond-accurate MIDI notes, CC, Program Changes, and MSC Show Control hex
            frames across every local loopback and Wi-Fi rtpMIDI bus.
          </p>
        </div>

        <div className="flex flex-wrap items-center gap-2">
          <button
            type="button"
            onClick={onTogglePause}
            className={`inline-flex items-center gap-1.5 rounded-lg border px-3.5 py-2 text-xs font-medium transition-colors whitespace-nowrap shrink-0 ${
              paused
                ? 'border-amber-500/50 bg-amber-500/15 text-amber-300'
                : 'border-slate-700 bg-surface text-slate-200 hover:border-slate-600'
            }`}
          >
            {paused ? <Play className="h-3.5 w-3.5" /> : <Pause className="h-3.5 w-3.5" />}
            <span>{paused ? 'Resume Capture' : 'Pause Capture'}</span>
          </button>

          <button
            type="button"
            onClick={handleExportCsv}
            disabled={filteredLogs.length === 0}
            className="inline-flex items-center gap-1.5 rounded-lg border border-slate-700 bg-surface px-3.5 py-2 text-xs font-medium text-slate-200 hover:border-cyan-500/60 hover:text-cyan-300 transition-colors disabled:opacity-40 whitespace-nowrap shrink-0"
          >
            <Download className="h-3.5 w-3.5" />
            <span>Download CSV</span>
          </button>

          <button
            type="button"
            onClick={onClearLogs}
            className="inline-flex items-center gap-1.5 rounded-lg border border-slate-800 bg-surface px-3 py-2 text-xs font-medium text-slate-400 hover:text-rose-300 hover:border-rose-500/40 transition-colors whitespace-nowrap shrink-0"
          >
            <Trash2 className="h-3.5 w-3.5" />
            <span>Clear</span>
          </button>
        </div>
      </div>

      {/* Commissioning Bench MIDI Injector */}
      <form
        onSubmit={handleInject}
        className="rounded-xl border border-slate-800 bg-surface p-5"
      >
        <div className="flex items-center justify-between mb-3">
          <h2 className="font-display text-sm font-semibold text-slate-100">
            Commissioning MIDI Packet Injector
          </h2>
          <span className="text-xs font-mono text-slate-500">
            Preview Note: {injectType === 'Note On' ? midiNoteToName(injectD1) : `#${injectD1}`}
          </span>
        </div>

        <div className="grid grid-cols-2 md:grid-cols-12 gap-3 items-end">
          <div className="col-span-2 md:col-span-3">
            <label htmlFor="inj-src" className="block text-xs font-medium text-slate-400 mb-1">
              Simulate From Source
            </label>
            <select
              id="inj-src"
              value={injectSourceId || inputPorts[0]?.id || ''}
              onChange={(e) => setInjectSourceId(e.target.value)}
              className="w-full rounded-lg border border-slate-700/80 bg-canvas px-3 py-2 text-xs text-slate-100 focus:border-cyan-500 focus:outline-none"
            >
              {inputPorts.map((p) => (
                <option key={p.id} value={p.id}>
                  {p.name}
                </option>
              ))}
            </select>
          </div>

          <div className="col-span-2 md:col-span-3">
            <label htmlFor="inj-type" className="block text-xs font-medium text-slate-400 mb-1">
              Message Type
            </label>
            <select
              id="inj-type"
              value={injectType}
              onChange={(e) => setInjectType(e.target.value as MidiMessageType)}
              className="w-full rounded-lg border border-slate-700/80 bg-canvas px-3 py-2 text-xs text-slate-100 focus:border-cyan-500 focus:outline-none"
            >
              <option value="Note On">Note On (Lighting / Slide Trigger)</option>
              <option value="Control Change">Control Change (CC)</option>
              <option value="Program Change">Program Change (Mixer Scene)</option>
              <option value="MSC Cue">MSC GO Cue (Theater / Lighting)</option>
              <option value="SysEx">SysEx Snapshot</option>
              <option value="Clock">MIDI Clock Pulse</option>
            </select>
          </div>

          <div className="col-span-1 md:col-span-1">
            <label htmlFor="inj-ch" className="block text-xs font-medium text-slate-400 mb-1">
              Ch
            </label>
            <input
              id="inj-ch"
              type="number"
              min={1}
              max={16}
              value={injectChannel}
              onChange={(e) => setInjectChannel(Number(e.target.value))}
              className="w-full rounded-lg border border-slate-700/80 bg-canvas px-2.5 py-2 text-xs font-mono tabular-nums text-slate-100 focus:border-cyan-500 focus:outline-none"
            />
          </div>

          <div className="col-span-1 md:col-span-1">
            <label htmlFor="inj-d1" className="block text-xs font-medium text-slate-400 mb-1">
              Data 1
            </label>
            <input
              id="inj-d1"
              type="number"
              min={0}
              max={127}
              value={injectD1}
              onChange={(e) => setInjectD1(Number(e.target.value))}
              className="w-full rounded-lg border border-slate-700/80 bg-canvas px-2.5 py-2 text-xs font-mono tabular-nums text-slate-100 focus:border-cyan-500 focus:outline-none"
            />
          </div>

          <div className="col-span-1 md:col-span-1">
            <label htmlFor="inj-d2" className="block text-xs font-medium text-slate-400 mb-1">
              Data 2
            </label>
            <input
              id="inj-d2"
              type="number"
              min={0}
              max={127}
              value={injectD2}
              onChange={(e) => setInjectD2(Number(e.target.value))}
              className="w-full rounded-lg border border-slate-700/80 bg-canvas px-2.5 py-2 text-xs font-mono tabular-nums text-slate-100 focus:border-cyan-500 focus:outline-none"
            />
          </div>

          <div className="col-span-2 md:col-span-3">
            <button
              type="submit"
              className="w-full inline-flex items-center justify-center gap-1.5 rounded-lg bg-cyan-500 px-4 py-2 text-xs font-semibold text-slate-950 hover:bg-cyan-400 transition-colors whitespace-nowrap shrink-0"
            >
              <Send className="h-3.5 w-3.5" />
              <span>Send Through Matrix</span>
            </button>
          </div>
        </div>
      </form>

      {/* Filter Bar + High-Density Packet Table */}
      <section className="rounded-xl border border-slate-800 bg-surface overflow-hidden">
        <div className="flex flex-col gap-3 md:flex-row md:items-center md:justify-between border-b border-slate-800 px-5 py-3.5">
          <div className="relative flex-1 max-w-sm">
            <Search className="pointer-events-none absolute left-3 top-1/2 -translate-y-1/2 h-3.5 w-3.5 text-slate-500" />
            <input
              type="text"
              value={searchQuery}
              onChange={(e) => setSearchQuery(e.target.value)}
              placeholder="Search port, hex bytes, or cue..."
              className="w-full rounded-lg border border-slate-800 bg-canvas pl-8 pr-3 py-1.5 text-xs text-slate-200 placeholder:text-slate-500 focus:border-cyan-500 focus:outline-none"
            />
          </div>

          <div className="flex flex-wrap items-center gap-2">
            <div className="inline-flex items-center rounded-lg border border-slate-800 bg-canvas p-0.5">
              {(['ALL', 'IN', 'OUT', 'FAN'] as const).map((dir) => (
                <button
                  key={dir}
                  type="button"
                  onClick={() => setDirectionFilter(dir)}
                  className={`rounded-md px-2.5 py-1 text-xs font-medium transition-colors whitespace-nowrap shrink-0 ${
                    directionFilter === dir
                      ? 'bg-slate-800 text-cyan-300'
                      : 'text-slate-400 hover:text-slate-200'
                  }`}
                >
                  {dir}
                </button>
              ))}
            </div>

            <select
              aria-label="Filter by MIDI message type"
              value={typeFilter}
              onChange={(e) => setTypeFilter(e.target.value as 'ALL' | MidiMessageType)}
              className="rounded-lg border border-slate-800 bg-canvas px-2.5 py-1.5 text-xs text-slate-300 focus:border-cyan-500 focus:outline-none"
            >
              <option value="ALL">All Message Types</option>
              <option value="Note On">Note On</option>
              <option value="Control Change">Control Change</option>
              <option value="Program Change">Program Change</option>
              <option value="MSC Cue">MSC Cue</option>
              <option value="SysEx">SysEx</option>
              <option value="Clock">Clock</option>
            </select>
          </div>
        </div>

        <div className="max-h-[460px] overflow-auto">
          <table className="w-full text-left border-collapse">
            <thead className="sticky top-0 z-10 bg-chrome border-b border-slate-800 text-xs text-slate-400">
              <tr>
                <th className="px-4 py-2.5 font-medium">Timestamp</th>
                <th className="px-3 py-2.5 font-medium">Dir</th>
                <th className="px-3 py-2.5 font-medium">Path (Source &rarr; Dest)</th>
                <th className="px-3 py-2.5 font-medium">Ch</th>
                <th className="px-3 py-2.5 font-medium">Decoded Event</th>
                <th className="px-3 py-2.5 font-medium">Raw Hex</th>
                <th className="px-4 py-2.5 font-medium text-right">Latency</th>
              </tr>
            </thead>
            <tbody className="divide-y divide-slate-800/60 font-mono text-xs tabular-nums">
              {filteredLogs.map((log) => (
                <tr key={log.id} className="hover:bg-slate-900/50 transition-colors">
                  <td className="px-4 py-2 text-slate-500 whitespace-nowrap">
                    {log.timestamp}
                  </td>
                  <td className="px-3 py-2 whitespace-nowrap">
                    <span
                      className={`font-semibold ${
                        log.direction === 'IN'
                          ? 'text-cyan-400'
                          : log.direction === 'FAN'
                          ? 'text-emerald-400'
                          : 'text-amber-300'
                      }`}
                    >
                      {log.direction}
                    </span>
                  </td>
                  <td className="px-3 py-2 font-sans text-slate-200 whitespace-nowrap">
                    {log.sourcePortName} <span className="text-slate-600">&rarr;</span>{' '}
                    {log.destinationPortName}
                  </td>
                  <td className="px-3 py-2 text-slate-400">
                    {log.channel !== null ? log.channel : 'SYS'}
                  </td>
                  <td className="px-3 py-2 font-sans text-slate-200">
                    {log.summary}
                    {log.transformed && (
                      <span className="ml-2 text-[11px] font-mono text-amber-400">
                        [Mapped]
                      </span>
                    )}
                  </td>
                  <td className="px-3 py-2 text-cyan-300/90 whitespace-nowrap">
                    {log.rawHex}
                  </td>
                  <td className="px-4 py-2 text-right text-slate-400 whitespace-nowrap">
                    {log.latencyMs.toFixed(1)} ms
                  </td>
                </tr>
              ))}
              {filteredLogs.length === 0 && (
                <tr>
                  <td
                    colSpan={7}
                    className="px-5 py-12 text-center font-sans text-xs text-slate-500"
                  >
                    No MIDI packets captured yet. Use the Bench Injector above, fire a Show Macro,
                    or plug in a USB MIDI controller to inspect live hex traffic.
                  </td>
                </tr>
              )}
            </tbody>
          </table>
        </div>
      </section>
    </div>
  );
};
