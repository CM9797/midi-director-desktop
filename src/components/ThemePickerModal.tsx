import React from 'react';
import { Check, Palette, X } from 'lucide-react';
import { APP_THEMES, AppThemeId } from '../data/themes';

interface ThemePickerModalProps {
  activeThemeId: AppThemeId;
  onSelectTheme: (themeId: AppThemeId) => void;
  onClose: () => void;
}

export const ThemePickerModal: React.FC<ThemePickerModalProps> = ({
  activeThemeId,
  onSelectTheme,
  onClose,
}) => {
  return (
    <div
      className="fixed inset-0 z-50 flex items-center justify-center bg-black/70 p-4 backdrop-blur-xs"
      role="dialog"
      aria-modal="true"
      aria-labelledby="theme-picker-title"
      onClick={onClose}
    >
      <div
        className="w-full max-w-2xl rounded-xl border border-slate-800 bg-surface shadow-2xl overflow-hidden"
        onClick={(e) => e.stopPropagation()}
      >
        <div className="flex items-center justify-between border-b border-slate-800 px-6 py-4">
          <div className="flex items-center gap-2.5">
            <Palette className="h-4 w-4 text-cyan-400 shrink-0" />
            <div>
              <h2
                id="theme-picker-title"
                className="font-display text-base font-semibold text-slate-100"
              >
                Console Appearance &amp; Booth Themes
              </h2>
              <p className="text-xs text-slate-400">
                Zero-overhead CSS themes tailored for every FOH booth, rack room, and stage rig.
              </p>
            </div>
          </div>
          <button
            type="button"
            onClick={onClose}
            aria-label="Close theme selector"
            className="rounded-lg p-2 text-slate-400 hover:bg-slate-800 hover:text-slate-100 transition-colors"
          >
            <X className="h-4 w-4" />
          </button>
        </div>

        <div className="grid grid-cols-1 sm:grid-cols-2 gap-3 p-6 max-h-[72vh] overflow-y-auto">
          {APP_THEMES.map((theme) => {
            const isSelected = theme.id === activeThemeId;
            return (
              <button
                key={theme.id}
                type="button"
                onClick={() => onSelectTheme(theme.id)}
                className={`flex flex-col justify-between rounded-xl border p-4 text-left transition-colors ${
                  isSelected
                    ? 'border-cyan-500 bg-cyan-500/10'
                    : 'border-slate-800 bg-well hover:border-slate-700'
                }`}
              >
                <div className="flex items-start justify-between gap-3 w-full">
                  <div>
                    <p className="text-[11px] font-medium text-slate-400">
                      {theme.niche} <span aria-hidden="true">·</span>{' '}
                      {theme.mode === 'light' ? 'Light' : 'Dark'}
                    </p>
                    <p className="mt-0.5 font-display text-sm font-semibold text-slate-100">
                      {theme.name}
                    </p>
                  </div>

                  {/* Mini hardware swatch strip */}
                  <div className="flex items-center gap-1 shrink-0 pt-0.5">
                    <span
                      className="h-4 w-4 rounded-sm border border-slate-500/35"
                      style={{ backgroundColor: theme.swatches.canvas }}
                      title="Canvas"
                    />
                    <span
                      className="h-4 w-4 rounded-sm border border-slate-500/35"
                      style={{ backgroundColor: theme.swatches.surface }}
                      title="Surface"
                    />
                    <span
                      className="h-4 w-4 rounded-sm border border-slate-500/35"
                      style={{ backgroundColor: theme.swatches.accent }}
                      title="Primary Accent"
                    />
                  </div>
                </div>

                <p className="mt-2 text-xs leading-relaxed text-slate-400">{theme.tagline}</p>

                <div className="mt-3 flex items-center justify-between pt-2 border-t border-slate-800/70 w-full">
                  <span className="font-mono text-[11px] text-slate-500">
                    {theme.swatches.accent}
                  </span>
                  {isSelected ? (
                    <span className="inline-flex items-center gap-1 text-xs font-semibold text-cyan-400">
                      <Check className="h-3.5 w-3.5" />
                      Active
                    </span>
                  ) : (
                    <span className="text-xs text-slate-400">Apply</span>
                  )}
                </div>
              </button>
            );
          })}
        </div>
      </div>
    </div>
  );
};
