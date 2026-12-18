import React from 'react';
import { ArrowRight, Layers, Sparkles, X } from 'lucide-react';
import { ShowProfile } from '../types/midi';
import { STARTER_TEMPLATES } from '../data/presets';

interface StarterTemplatesModalProps {
  showLocked: boolean;
  onLoadTemplate: (template: ShowProfile) => void;
  onClose: () => void;
}

export const StarterTemplatesModal: React.FC<StarterTemplatesModalProps> = ({
  showLocked,
  onLoadTemplate,
  onClose,
}) => {
  return (
    <div
      className="fixed inset-0 z-50 flex items-center justify-center bg-black/75 p-4 backdrop-blur-xs"
      role="dialog"
      aria-modal="true"
      aria-labelledby="starter-templates-title"
      onClick={onClose}
    >
      <div
        className="w-full max-w-2xl max-h-[85vh] flex flex-col rounded-xl border border-slate-800 bg-surface shadow-2xl overflow-hidden"
        onClick={(e) => e.stopPropagation()}
      >
        <div className="flex items-start justify-between gap-4 border-b border-slate-800 px-6 py-4">
          <div className="min-w-0">
            <h2
              id="starter-templates-title"
              className="font-display text-base font-semibold text-slate-50 flex items-center gap-2"
            >
              <Sparkles className="h-4 w-4 text-cyan-400 shrink-0" />
              <span>Browse Starter Templates</span>
            </h2>
            <p className="mt-1 text-xs text-slate-400">
              Optional example booth setups. Templates never load automatically on startup—choose
              one below only if you want a pre-wired example to customize.
            </p>
          </div>
          <button
            type="button"
            onClick={onClose}
            aria-label="Close starter templates"
            className="rounded-lg p-1.5 text-slate-400 hover:bg-slate-800 hover:text-slate-100 shrink-0"
          >
            <X className="h-4 w-4" />
          </button>
        </div>

        <div className="flex-1 overflow-y-auto p-6 space-y-3">
          {STARTER_TEMPLATES.map((template) => {
            const transports = Array.from(new Set(template.ports.map((p) => p.transport)));
            return (
              <div
                key={template.id}
                className="rounded-xl border border-slate-800 bg-well p-4 flex flex-col sm:flex-row sm:items-center justify-between gap-4 hover:border-slate-700 transition-colors"
              >
                <div className="min-w-0 space-y-1.5">
                  <div className="flex items-center gap-2 flex-wrap">
                    <Layers className="h-4 w-4 text-cyan-400 shrink-0" />
                    <h3 className="font-display text-sm font-semibold text-slate-100">
                      {template.name}
                    </h3>
                  </div>
                  <p className="text-[11px] font-medium text-cyan-300/90">{template.venue}</p>
                  <p className="text-xs leading-relaxed text-slate-400">{template.description}</p>
                  <div className="flex flex-wrap items-center gap-x-3 gap-y-1 pt-1 font-mono text-[11px] text-slate-500">
                    <span>{template.ports.length} endpoints</span>
                    <span>·</span>
                    <span>{template.routes.length} routes</span>
                    <span>·</span>
                    <span>{template.macros.length} macros</span>
                    <span>·</span>
                    <span>{transports.join(', ')}</span>
                  </div>
                </div>

                <button
                  type="button"
                  disabled={showLocked}
                  onClick={() => {
                    onLoadTemplate(template);
                    onClose();
                  }}
                  className="inline-flex items-center justify-center gap-1.5 rounded-lg bg-cyan-500 px-4 py-2 text-xs font-semibold text-slate-950 hover:bg-cyan-400 transition-colors disabled:opacity-40 whitespace-nowrap shrink-0 self-start sm:self-center"
                >
                  <span>Load Template</span>
                  <ArrowRight className="h-3.5 w-3.5" />
                </button>
              </div>
            );
          })}
        </div>

        <div className="flex items-center justify-between border-t border-slate-800 px-6 py-3.5 bg-canvas/50">
          <p className="text-[11px] text-slate-500">
            Any loaded template can be edited or deleted anytime.
          </p>
          <button
            type="button"
            onClick={onClose}
            className="rounded-lg border border-slate-700 px-3.5 py-1.5 text-xs font-medium text-slate-300 hover:bg-slate-800"
          >
            Close
          </button>
        </div>
      </div>
    </div>
  );
};
