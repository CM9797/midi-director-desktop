import React, { useState } from 'react';
import {
  ArrowRight,
  Play,
  Plus,
  SlidersHorizontal,
  Trash2,
  Zap,
} from 'lucide-react';
import { MidiMessageType, MidiPort, ShowMacroCue, TransformRule } from '../types/midi';

interface TransformsViewProps {
  ports: MidiPort[];
  transforms: TransformRule[];
  macros: ShowMacroCue[];
  showLocked: boolean;
  onFireMacro: (macro: ShowMacroCue) => void;
  onAddTransform: (rule: Omit<TransformRule, 'id' | 'hits'>) => void;
  onToggleTransform: (ruleId: string) => void;
  onDeleteTransform: (ruleId: string) => void;
}

export const TransformsView: React.FC<TransformsViewProps> = ({
  ports,
  transforms,
  macros,
  showLocked,
  onFireMacro,
  onAddTransform,
  onToggleTransform,
  onDeleteTransform,
}) => {
  const [ruleName, setRuleName] = useState('');
  const [sourcePortId, setSourcePortId] = useState<string>('any');
  const [matchType, setMatchType] = useState<MidiMessageType>('Note On');
  const [matchChannel, setMatchChannel] = useState<string>('all');
  const [matchData1, setMatchData1] = useState<string>('60');
  const [actionType, setActionType] =
    useState<TransformRule['actionType']>('convert-to-pc');
  const [targetChannel, setTargetChannel] = useState<number>(1);
  const [targetData1, setTargetData1] = useState<number>(10);
  const [targetData2, setTargetData2] = useState<number>(127);
  const [oscHost, setOscHost] = useState<string>('127.0.0.1');
  const [oscPort, setOscPort] = useState<number>(8000);
  const [oscAddress, setOscAddress] = useState<string>('/cue/1/go');
  const [oscValue, setOscValue] = useState<string>('1');

  const handleAddRule = (e: React.FormEvent) => {
    e.preventDefault();
    const cleaned = ruleName.trim();
    if (!cleaned) return;
    onAddTransform({
      name: cleaned,
      enabled: true,
      sourcePortId,
      matchType,
      matchChannel: matchChannel === 'all' ? 'all' : Number(matchChannel),
      matchData1: matchData1.trim() === '' || matchData1 === 'any' ? 'any' : Number(matchData1),
      actionType,
      targetChannel,
      targetData1,
      targetData2,
      ...(actionType === 'send-osc-udp'
        ? {
            oscHost: oscHost.trim() || '127.0.0.1',
            oscPort: Number(oscPort) || 8000,
            oscAddress: oscAddress.trim() || '/cue/1/go',
            oscValue: oscValue.trim(),
          }
        : {}),
    });
    setRuleName('');
  };

  const describeAction = (rule: TransformRule) => {
    switch (rule.actionType) {
      case 'remap-channel':
        return `Remap to Channel ${rule.targetChannel}`;
      case 'convert-to-pc':
        return `Convert to Program Change #${rule.targetData1 + 1} (Ch ${rule.targetChannel})`;
      case 'convert-to-cc':
        return `Convert to CC #${rule.targetData1} Val ${rule.targetData2} (Ch ${rule.targetChannel})`;
      case 'scale-velocity':
        return `Set Fixed Velocity ${rule.targetData2}`;
      case 'send-osc-udp':
        return `OSC UDP ${rule.oscHost || '127.0.0.1'}:${rule.oscPort || 8000} ${rule.oscAddress || '/midi/cue'}${rule.oscValue ? ` (${rule.oscValue})` : ''}`;
      case 'block':
        return 'Block / Drop Packet';
    }
  };

  return (
    <div className="space-y-8">
      <div>
        <h1 className="font-display text-2xl font-semibold tracking-tight text-slate-50">
          Show Cues, Macros &amp; MIDI Translators
        </h1>
        <p className="mt-1 text-sm text-slate-400 max-w-2xl">
          Fire synchronized multi-destination show transitions with a single click, or translate
          incoming MIDI notes into mixer scene recalls, lighting cues, and filtered streams.
        </p>
      </div>

      {/* Section 1: 1-Click Production Show Macros */}
      <section className="space-y-3.5">
        <div className="flex items-center justify-between">
          <div>
            <h2 className="font-display text-lg font-semibold text-slate-100">
              Synchronized Booth Show Macros
            </h2>
            <p className="text-xs text-slate-400">
              Blasts coordinated MIDI cues simultaneously to local apps and Wi-Fi devices.
            </p>
          </div>
          <span className="text-xs text-slate-500">{macros.length} armed cues</span>
        </div>

        {macros.length === 0 ? (
          <div className="rounded-xl border border-dashed border-slate-800 bg-surface p-6 text-center text-xs text-slate-400">
            No show macros configured in this workspace yet. Add MIDI devices or load a saved preset
            to trigger synchronized multi-destination macros.
          </div>
        ) : (
        <div className="grid grid-cols-1 md:grid-cols-2 gap-4">
          {macros.map((macro) => (
            <div
              key={macro.id}
              className="flex flex-col justify-between rounded-xl border border-slate-800 bg-surface p-5"
            >
              <div>
                <div className="flex items-start justify-between gap-3">
                  <div>
                    <h3 className="font-display text-base font-semibold text-slate-50">
                      {macro.name}
                    </h3>
                    <p className="mt-0.5 text-xs text-slate-400">
                      {macro.category} <span aria-hidden="true">·</span> Hotkey{' '}
                      <span className="font-mono text-slate-200">{macro.hotkey}</span>{' '}
                      <span aria-hidden="true">·</span> {macro.steps.length} destinations
                    </p>
                  </div>
                  <button
                    type="button"
                    onClick={() => onFireMacro(macro)}
                    className={`inline-flex items-center gap-1.5 rounded-lg px-3.5 py-2 text-xs font-semibold transition-colors whitespace-nowrap shrink-0 ${
                      macro.category === 'Safety'
                        ? 'bg-rose-500/20 border border-rose-500/50 text-rose-200 hover:bg-rose-500/30'
                        : 'bg-cyan-500 text-slate-950 hover:bg-cyan-400'
                    }`}
                  >
                    <Play className="h-3.5 w-3.5 fill-current" />
                    <span>Fire Cue</span>
                  </button>
                </div>

                <p className="mt-2.5 text-xs leading-relaxed text-slate-400">
                  {macro.description}
                </p>

                <ul className="mt-4 space-y-1.5 border-t border-slate-800/80 pt-3 text-xs">
                  {macro.steps.map((step, idx) => (
                    <li
                      key={`${macro.id}-step-${idx}`}
                      className="flex items-center justify-between gap-2 text-slate-300"
                    >
                      <span className="truncate">{step.summary}</span>
                      <span className="font-mono text-[11px] tabular-nums text-slate-500 shrink-0">
                        {step.messageType}
                        {step.delayMs ? ` · +${step.delayMs}ms` : ''}
                      </span>
                    </li>
                  ))}
                </ul>
              </div>

              {macro.lastFiredAt && (
                <p className="mt-3 pt-2 border-t border-slate-800/60 text-[11px] font-mono text-emerald-400">
                  Last fired at {new Date(macro.lastFiredAt).toLocaleTimeString()}
                </p>
              )}
            </div>
          ))}
        </div>
        )}
      </section>

      {/* Section 2: MIDI-OX Style Data Mapping & Translators */}
      <section className="space-y-4">
        <div className="flex items-center gap-2">
          <SlidersHorizontal className="h-4 w-4 text-cyan-400" />
          <h2 className="font-display text-lg font-semibold text-slate-100">
            MIDI-OX Data Mapping &amp; Translation Rules
          </h2>
        </div>

        {/* Add Transform Rule Form */}
        <form
          onSubmit={handleAddRule}
          className="rounded-xl border border-slate-800 bg-surface p-5 space-y-4"
        >
          <div className="grid grid-cols-1 md:grid-cols-12 gap-3 items-end">
            <div className="md:col-span-4">
              <label htmlFor="tr-name" className="block text-xs font-medium text-slate-300 mb-1.5">
                Rule Name
              </label>
              <input
                id="tr-name"
                type="text"
                required
                disabled={showLocked}
                value={ruleName}
                onChange={(e) => setRuleName(e.target.value)}
                placeholder="e.g., Presenter C3 -> Mixer Scene 04"
                className="w-full rounded-lg border border-slate-700/80 bg-canvas px-3 py-2 text-sm text-slate-100 placeholder:text-slate-500 focus:border-cyan-500 focus:outline-none disabled:opacity-50"
              />
            </div>

            <div className="md:col-span-3">
              <label htmlFor="tr-src" className="block text-xs font-medium text-slate-300 mb-1.5">
                When Message Arrives From
              </label>
              <select
                id="tr-src"
                disabled={showLocked}
                value={sourcePortId}
                onChange={(e) => setSourcePortId(e.target.value)}
                className="w-full rounded-lg border border-slate-700/80 bg-canvas px-3 py-2 text-sm text-slate-100 focus:border-cyan-500 focus:outline-none disabled:opacity-50"
              >
                <option value="any">Any Input Port</option>
                {ports.map((p) => (
                  <option key={p.id} value={p.id}>
                    {p.shortName}
                  </option>
                ))}
              </select>
            </div>

            <div className="md:col-span-2">
              <label htmlFor="tr-type" className="block text-xs font-medium text-slate-300 mb-1.5">
                Match Type
              </label>
              <select
                id="tr-type"
                disabled={showLocked}
                value={matchType}
                onChange={(e) => setMatchType(e.target.value as MidiMessageType)}
                className="w-full rounded-lg border border-slate-700/80 bg-canvas px-3 py-2 text-sm text-slate-100 focus:border-cyan-500 focus:outline-none disabled:opacity-50"
              >
                <option value="Note On">Note On</option>
                <option value="Control Change">Control Change</option>
                <option value="Program Change">Program Change</option>
                <option value="Clock">MIDI Clock</option>
              </select>
            </div>

            <div className="md:col-span-1">
              <label htmlFor="tr-ch" className="block text-xs font-medium text-slate-300 mb-1.5">
                Ch
              </label>
              <select
                id="tr-ch"
                disabled={showLocked}
                value={matchChannel}
                onChange={(e) => setMatchChannel(e.target.value)}
                className="w-full rounded-lg border border-slate-700/80 bg-canvas px-2 py-2 text-sm font-mono text-slate-100 focus:border-cyan-500 focus:outline-none disabled:opacity-50"
              >
                <option value="all">All</option>
                {Array.from({ length: 16 }, (_, i) => i + 1).map((c) => (
                  <option key={c} value={c}>
                    {c}
                  </option>
                ))}
              </select>
            </div>

            <div className="md:col-span-2">
              <label htmlFor="tr-d1" className="block text-xs font-medium text-slate-300 mb-1.5">
                Note / CC # (or any)
              </label>
              <input
                id="tr-d1"
                type="text"
                disabled={showLocked}
                value={matchData1}
                onChange={(e) => setMatchData1(e.target.value)}
                className="w-full rounded-lg border border-slate-700/80 bg-canvas px-3 py-2 text-sm font-mono text-slate-100 focus:border-cyan-500 focus:outline-none disabled:opacity-50"
              />
            </div>
          </div>

          <div className="grid grid-cols-1 md:grid-cols-12 gap-3 items-end border-t border-slate-800/80 pt-4">
            <div className="md:col-span-4">
              <label htmlFor="tr-act" className="block text-xs font-medium text-slate-300 mb-1.5">
                Translation Action
              </label>
              <select
                id="tr-act"
                disabled={showLocked}
                value={actionType}
                onChange={(e) =>
                  setActionType(e.target.value as TransformRule['actionType'])
                }
                className="w-full rounded-lg border border-slate-700/80 bg-canvas px-3 py-2 text-sm text-slate-100 focus:border-cyan-500 focus:outline-none disabled:opacity-50"
              >
                <option value="convert-to-pc">Convert to Program Change (Scene Recall)</option>
                <option value="convert-to-cc">Convert to Control Change (CC)</option>
                <option value="remap-channel">Remap MIDI Channel</option>
                <option value="scale-velocity">Set Fixed Velocity</option>
                <option value="send-osc-udp">Send OSC / UDP Command (Dante / NDI / QLab)</option>
                <option value="block">Block / Filter Out Packet</option>
              </select>
            </div>

            {actionType === 'send-osc-udp' ? (
              <>
                <div className="md:col-span-2">
                  <label htmlFor="tr-osc-host" className="block text-xs font-medium text-slate-300 mb-1.5">
                    Target IP
                  </label>
                  <input
                    id="tr-osc-host"
                    type="text"
                    disabled={showLocked}
                    value={oscHost}
                    onChange={(e) => setOscHost(e.target.value)}
                    placeholder="192.168.1.50"
                    className="w-full rounded-lg border border-slate-700/80 bg-canvas px-3 py-2 text-sm font-mono text-slate-100 focus:border-cyan-500 focus:outline-none"
                  />
                </div>
                <div className="md:col-span-1">
                  <label htmlFor="tr-osc-port" className="block text-xs font-medium text-slate-300 mb-1.5">
                    UDP Port
                  </label>
                  <input
                    id="tr-osc-port"
                    type="number"
                    min={1}
                    max={65535}
                    disabled={showLocked}
                    value={oscPort}
                    onChange={(e) => setOscPort(Number(e.target.value))}
                    className="w-full rounded-lg border border-slate-700/80 bg-canvas px-2 py-2 text-sm font-mono tabular-nums text-slate-100 focus:border-cyan-500 focus:outline-none"
                  />
                </div>
                <div className="md:col-span-2">
                  <label htmlFor="tr-osc-addr" className="block text-xs font-medium text-slate-300 mb-1.5">
                    OSC Address
                  </label>
                  <input
                    id="tr-osc-addr"
                    type="text"
                    disabled={showLocked}
                    value={oscAddress}
                    onChange={(e) => setOscAddress(e.target.value)}
                    placeholder="/cue/1/go"
                    className="w-full rounded-lg border border-slate-700/80 bg-canvas px-3 py-2 text-sm font-mono text-slate-100 focus:border-cyan-500 focus:outline-none"
                  />
                </div>
                <div className="md:col-span-1">
                  <label htmlFor="tr-osc-val" className="block text-xs font-medium text-slate-300 mb-1.5">
                    Arg
                  </label>
                  <input
                    id="tr-osc-val"
                    type="text"
                    disabled={showLocked}
                    value={oscValue}
                    onChange={(e) => setOscValue(e.target.value)}
                    placeholder="1"
                    className="w-full rounded-lg border border-slate-700/80 bg-canvas px-2 py-2 text-sm font-mono text-slate-100 focus:border-cyan-500 focus:outline-none"
                  />
                </div>
              </>
            ) : (
              actionType !== 'block' && (
                <>
                  <div className="md:col-span-2">
                    <label htmlFor="tr-tch" className="block text-xs font-medium text-slate-300 mb-1.5">
                      Out Channel
                    </label>
                    <input
                      id="tr-tch"
                      type="number"
                      min={1}
                      max={16}
                      disabled={showLocked}
                      value={targetChannel}
                      onChange={(e) => setTargetChannel(Number(e.target.value))}
                      className="w-full rounded-lg border border-slate-700/80 bg-canvas px-3 py-2 text-sm font-mono tabular-nums text-slate-100 focus:border-cyan-500 focus:outline-none"
                    />
                  </div>
                  <div className="md:col-span-2">
                    <label htmlFor="tr-td1" className="block text-xs font-medium text-slate-300 mb-1.5">
                      Out Value 1
                    </label>
                    <input
                      id="tr-td1"
                      type="number"
                      min={0}
                      max={127}
                      disabled={showLocked}
                      value={targetData1}
                      onChange={(e) => setTargetData1(Number(e.target.value))}
                      className="w-full rounded-lg border border-slate-700/80 bg-canvas px-3 py-2 text-sm font-mono tabular-nums text-slate-100 focus:border-cyan-500 focus:outline-none"
                    />
                  </div>
                  <div className="md:col-span-2">
                    <label htmlFor="tr-td2" className="block text-xs font-medium text-slate-300 mb-1.5">
                      Out Value 2
                    </label>
                    <input
                      id="tr-td2"
                      type="number"
                      min={0}
                      max={127}
                      disabled={showLocked}
                      value={targetData2}
                      onChange={(e) => setTargetData2(Number(e.target.value))}
                      className="w-full rounded-lg border border-slate-700/80 bg-canvas px-3 py-2 text-sm font-mono tabular-nums text-slate-100 focus:border-cyan-500 focus:outline-none"
                    />
                  </div>
                </>
              )
            )}

            <div className={actionType === 'block' ? 'md:col-span-8 flex justify-end' : 'md:col-span-2'}>
              <button
                type="submit"
                disabled={showLocked}
                className="w-full inline-flex items-center justify-center gap-1.5 rounded-lg bg-cyan-500 px-4 py-2 text-xs font-semibold text-slate-950 hover:bg-cyan-400 transition-colors disabled:opacity-50 whitespace-nowrap shrink-0"
              >
                <Plus className="h-3.5 w-3.5" />
                <span>Add Rule</span>
              </button>
            </div>
          </div>
        </form>

        {/* Active Rules Table */}
        <div className="rounded-xl border border-slate-800 bg-surface overflow-hidden">
          <div className="overflow-x-auto">
            <table className="w-full text-left border-collapse">
              <thead>
                <tr className="border-b border-slate-800 bg-chrome text-xs text-slate-400">
                  <th className="px-5 py-2.5 font-medium">Rule Name</th>
                  <th className="px-4 py-2.5 font-medium">Match Condition</th>
                  <th className="px-4 py-2.5 font-medium">Output Action</th>
                  <th className="px-4 py-2.5 font-medium text-right">Hits</th>
                  <th className="px-5 py-2.5 font-medium text-right">Controls</th>
                </tr>
              </thead>
              <tbody className="divide-y divide-slate-800/70 text-sm">
                {transforms.map((rule) => {
                  const srcName =
                    rule.sourcePortId === 'any'
                      ? 'Any Port'
                      : ports.find((p) => p.id === rule.sourcePortId)?.shortName || 'Port';
                  return (
                    <tr key={rule.id} className="hover:bg-slate-900/40 transition-colors">
                      <td className="px-5 py-3">
                        <p
                          className={`font-medium ${
                            rule.enabled ? 'text-slate-100' : 'text-slate-500 line-through'
                          }`}
                        >
                          {rule.name}
                        </p>
                      </td>
                      <td className="px-4 py-3 text-xs text-slate-300 font-mono">
                        {srcName} · {rule.matchType} · Ch.{rule.matchChannel} · #
                        {rule.matchData1}
                      </td>
                      <td className="px-4 py-3 text-xs text-cyan-300">
                        <span className="inline-flex items-center gap-1.5">
                          <ArrowRight className="h-3 w-3 text-slate-500" />
                          {describeAction(rule)}
                        </span>
                      </td>
                      <td className="px-4 py-3 text-right font-mono text-xs tabular-nums text-slate-400">
                        {rule.hits.toLocaleString()}
                      </td>
                      <td className="px-5 py-3 text-right">
                        <div className="inline-flex items-center gap-1.5">
                          <button
                            type="button"
                            disabled={showLocked}
                            onClick={() => onToggleTransform(rule.id)}
                            className={`rounded-md border px-2.5 py-1 text-xs font-medium transition-colors disabled:opacity-40 whitespace-nowrap shrink-0 ${
                              rule.enabled
                                ? 'border-emerald-500/40 bg-emerald-500/10 text-emerald-300'
                                : 'border-slate-800 bg-well text-slate-400'
                            }`}
                          >
                            {rule.enabled ? 'Enabled' : 'Bypassed'}
                          </button>
                          <button
                            type="button"
                            disabled={showLocked}
                            onClick={() => onDeleteTransform(rule.id)}
                            aria-label={`Delete ${rule.name}`}
                            className="rounded-md border border-slate-800 bg-well p-1.5 text-slate-500 hover:border-rose-500/50 hover:text-rose-400 transition-colors disabled:opacity-40"
                          >
                            <Trash2 className="h-3.5 w-3.5" />
                          </button>
                        </div>
                      </td>
                    </tr>
                  );
                })}
                {transforms.length === 0 && (
                  <tr>
                    <td colSpan={5} className="px-5 py-8 text-center text-xs text-slate-500">
                      <Zap className="mx-auto mb-2 h-4 w-4 text-slate-600" />
                      No MIDI translation rules active. All patched signals pass straight through.
                    </td>
                  </tr>
                )}
              </tbody>
            </table>
          </div>
        </div>
      </section>
    </div>
  );
};
