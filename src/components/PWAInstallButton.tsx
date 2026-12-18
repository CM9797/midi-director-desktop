import React, { useState } from 'react';
import { Download, Share, Smartphone, WifiOff, X } from 'lucide-react';
import { usePWAInstall } from '../hooks/usePWAInstall';

interface PWAInstallButtonProps {
  compact?: boolean;
}

export const PWAInstallButton: React.FC<PWAInstallButtonProps> = ({ compact = false }) => {
  const { isInstallable, isInstalled, isIOS, isAndroid, install } = usePWAInstall();
  const [showGuide, setShowGuide] = useState(false);

  if (isInstalled) return null;

  if (isInstallable) {
    return (
      <button
        type="button"
        onClick={install}
        className={`inline-flex items-center justify-center gap-1.5 rounded-lg bg-cyan-500 font-semibold text-slate-950 hover:bg-cyan-400 transition-colors whitespace-nowrap shrink-0 ${
          compact ? 'px-2.5 py-1.5 text-xs' : 'px-3.5 py-2 text-xs'
        }`}
      >
        <Download className="h-3.5 w-3.5 shrink-0" />
        <span>Install App</span>
      </button>
    );
  }

  return (
    <>
      <button
        type="button"
        onClick={() => setShowGuide(true)}
        className={`inline-flex items-center justify-center gap-1.5 rounded-lg border border-slate-700 bg-surface font-medium text-slate-200 hover:border-cyan-500/60 hover:text-cyan-300 transition-colors whitespace-nowrap shrink-0 ${
          compact ? 'px-2.5 py-1.5 text-xs' : 'px-3.5 py-2 text-xs'
        }`}
      >
        <Smartphone className="h-3.5 w-3.5 text-cyan-400 shrink-0" />
        <span>{isIOS ? 'Add to iPhone' : isAndroid ? 'Install Android App' : 'Install iOS / Android'}</span>
      </button>

      {showGuide && (
        <div
          className="fixed inset-0 z-50 flex items-center justify-center bg-black/70 p-4 backdrop-blur-xs"
          role="dialog"
          aria-modal="true"
          aria-labelledby="pwa-install-guide-title"
          onClick={() => setShowGuide(false)}
        >
          <div
            className="w-full max-w-md rounded-xl border border-slate-800 bg-surface p-6 space-y-4 shadow-2xl"
            onClick={(e) => e.stopPropagation()}
          >
            <div className="flex items-center justify-between">
              <div className="flex items-center gap-2">
                <Smartphone className="h-4 w-4 text-cyan-400" />
                <h3
                  id="pwa-install-guide-title"
                  className="font-display text-base font-semibold text-slate-100"
                >
                  Install MIDI Director on iPhone &amp; Android
                </h3>
              </div>
              <button
                type="button"
                onClick={() => setShowGuide(false)}
                aria-label="Close install instructions"
                className="rounded-lg p-1.5 text-slate-400 hover:bg-slate-800 hover:text-slate-100"
              >
                <X className="h-4 w-4" />
              </button>
            </div>

            <div className="space-y-3 text-xs leading-relaxed text-slate-300">
              <div className="rounded-lg border border-slate-800 bg-well p-3.5 space-y-1.5">
                <p className="font-semibold text-slate-100 flex items-center gap-1.5">
                  <Share className="h-3.5 w-3.5 text-cyan-400" />
                  Apple iPhone &amp; iPad (Safari)
                </p>
                <p className="text-slate-400">
                  1. Open this app link in <strong className="text-slate-200">Safari</strong> on your iPhone or iPad.
                  <br />
                  2. Tap the <strong className="text-slate-200">Share</strong> icon at the bottom bar.
                  <br />
                  3. Scroll down and tap <strong className="text-slate-200">Add to Home Screen</strong>. It launches full-screen like a native iOS app.
                </p>
              </div>

              <div className="rounded-lg border border-slate-800 bg-well p-3.5 space-y-1.5">
                <p className="font-semibold text-slate-100 flex items-center gap-1.5">
                  <Download className="h-3.5 w-3.5 text-cyan-400" />
                  Android Phones &amp; Tablets (Chrome / Edge)
                </p>
                <p className="text-slate-400">
                  1. Open this app link in <strong className="text-slate-200">Chrome</strong> on your Android device.
                  <br />
                  2. Tap the <strong className="text-slate-200">Install App</strong> prompt or tap the <strong className="text-slate-200">⋮ Menu → Install app</strong>.
                  <br />
                  3. Launches full-screen with offline Standalone MIDI support and local PC Remote pairing.
                </p>
              </div>
            </div>

            <button
              type="button"
              onClick={() => setShowGuide(false)}
              className="w-full rounded-lg bg-cyan-500 py-2.5 text-xs font-semibold text-slate-950 hover:bg-cyan-400 transition-colors"
            >
              Got It
            </button>
          </div>
        </div>
      )}
    </>
  );
};

export const OfflineIndicator: React.FC = () => {
  const { isOnline } = usePWAInstall();
  if (isOnline) return null;

  return (
    <div
      role="status"
      className="fixed bottom-4 left-4 z-50 flex items-center gap-2 rounded-lg border border-amber-500/70 bg-surface px-3 py-2 text-xs font-medium text-slate-100 shadow-xl"
    >
      <WifiOff className="h-3.5 w-3.5 text-amber-400 shrink-0" />
      <span>Offline Mode — Simplified Standalone MIDI remains ready.</span>
    </div>
  );
};
