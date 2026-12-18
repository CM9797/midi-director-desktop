import React, { useState } from 'react';
import {
  CheckCircle2,
  Cloud,
  Eye,
  EyeOff,
  Fingerprint,
  KeyRound,
  Lock,
  LogOut,
  Mail,
  RefreshCw,
  ShieldAlert,
  ShieldCheck,
  Smartphone,
  Unlock,
} from 'lucide-react';
import { BrandLogo } from './BrandLogo';
import { CloudUserAccount } from '../hooks/useCloudAccount';

// ============================================================================
// REACT ERROR BOUNDARY (Required for Firestore Error Surface & Recovery)
// ============================================================================
interface ErrorBoundaryState {
  hasError: boolean;
  message: string;
}

export class CloudErrorBoundary extends React.Component<
  { children: React.ReactNode },
  ErrorBoundaryState
> {
  constructor(props: { children: React.ReactNode }) {
    super(props);
    this.state = { hasError: false, message: '' };
  }

  static getDerivedStateFromError(error: Error): ErrorBoundaryState {
    return {
      hasError: true,
      message: error?.message || 'An unexpected cloud sync error occurred.',
    };
  }

  render() {
    if (this.state.hasError) {
      let friendly = this.state.message;
      try {
        const parsed = JSON.parse(this.state.message) as { error?: string; path?: string };
        if (parsed.error) {
          friendly = `${parsed.error}${parsed.path ? ` (${parsed.path})` : ''}`;
        }
      } catch {
        // plain string message
      }
      return (
        <div className="min-h-screen bg-canvas text-slate-100 flex items-center justify-center p-6">
          <div className="w-full max-w-md rounded-xl border border-rose-500/50 bg-surface p-6 space-y-4 shadow-2xl">
            <div className="flex items-start gap-3">
              <ShieldAlert className="h-5 w-5 text-rose-400 shrink-0 mt-0.5" />
              <div>
                <h1 className="font-display text-base font-semibold text-slate-100">
                  Cloud Sync Interruption
                </h1>
                <p className="mt-1 text-xs leading-relaxed text-slate-400">{friendly}</p>
              </div>
            </div>
            <button
              type="button"
              onClick={() => window.location.reload()}
              className="w-full rounded-lg bg-cyan-500 py-2.5 text-xs font-semibold text-slate-950 hover:bg-cyan-400 transition-colors"
            >
              Reload Console
            </button>
          </div>
        </div>
      );
    }
    return this.props.children;
  }
}

// ============================================================================
// EMAIL LOGIN SCREEN (Desktop & Mobile)
// ============================================================================
interface LoginScreenProps {
  isMobileMode?: boolean;
  authError: string;
  authBusy: boolean;
  onClearError: () => void;
  onSignInWithGoogle: () => Promise<void>;
  onSignInWithEmail: (email: string, password: string) => Promise<void>;
  onSignUpWithEmail: (email: string, password: string, displayName: string) => Promise<void>;
  onSendPasswordReset: (email: string) => Promise<boolean>;
}

export const LoginScreen: React.FC<LoginScreenProps> = ({
  isMobileMode = false,
  authError,
  authBusy,
  onClearError,
  onSignInWithGoogle,
  onSignInWithEmail,
  onSignUpWithEmail,
  onSendPasswordReset,
}) => {
  const [tab, setTab] = useState<'signin' | 'signup'>('signin');
  const [email, setEmail] = useState('');
  const [password, setPassword] = useState('');
  const [displayName, setDisplayName] = useState('');
  const [showPw, setShowPw] = useState(false);
  const [resetSentMsg, setResetSentMsg] = useState('');

  const handleSubmit = async (e: React.FormEvent) => {
    e.preventDefault();
    if (!email.trim() || !password) return;
    if (tab === 'signin') {
      await onSignInWithEmail(email, password);
    } else {
      await onSignUpWithEmail(email, password, displayName);
    }
  };

  return (
    <div className="min-h-screen bg-canvas text-slate-100 flex items-center justify-center p-4">
      <div className="w-full max-w-md rounded-2xl border border-slate-800 bg-surface p-6 sm:p-7 space-y-5 shadow-2xl">
        <div className="flex items-center justify-between border-b border-slate-800 pb-4">
          <BrandLogo />
          <span className="font-mono text-[11px] text-slate-400">
            {isMobileMode ? 'Mobile App' : 'Booth Console'}
          </span>
        </div>

        <div className="space-y-1">
          <h1 className="font-display text-lg font-semibold text-slate-100">
            Sign in with your email account
          </h1>
          <p className="text-xs leading-relaxed text-slate-400">
            Your presets sync automatically to the cloud across your local PC and mobile devices,
            with Firebase built-in account emails and in-app remote verification codes.
          </p>
        </div>

        {authError && (
          <div className="flex items-start gap-2 rounded-lg border border-rose-500/50 bg-well p-3 text-xs text-rose-300">
            <ShieldAlert className="h-4 w-4 shrink-0 mt-0.5" />
            <span>{authError}</span>
          </div>
        )}

        {resetSentMsg && (
          <div className="flex items-start gap-2 rounded-lg border border-emerald-500/50 bg-well p-3 text-xs text-emerald-300">
            <CheckCircle2 className="h-4 w-4 shrink-0 mt-0.5" />
            <span>{resetSentMsg}</span>
          </div>
        )}

        {/* Primary 1-Click Verified Email Login */}
        <button
          type="button"
          disabled={authBusy}
          onClick={onSignInWithGoogle}
          className="w-full inline-flex items-center justify-center gap-2.5 rounded-lg bg-cyan-500 px-4 py-2.5 text-sm font-semibold text-slate-950 hover:bg-cyan-400 transition-colors disabled:opacity-60"
        >
          <Mail className="h-4 w-4 shrink-0" />
          <span>{authBusy ? 'Signing in...' : 'Continue with Google Email'}</span>
        </button>

        <div className="flex items-center gap-3 text-[11px] text-slate-500">
          <div className="h-px flex-1 bg-slate-800" />
          <span>or email &amp; password</span>
          <div className="h-px flex-1 bg-slate-800" />
        </div>

        {/* Email & Password Form */}
        <div className="grid grid-cols-2 gap-1 rounded-lg border border-slate-800 bg-canvas p-1">
          <button
            type="button"
            onClick={() => {
              setTab('signin');
              onClearError();
            }}
            className={`rounded-md py-1.5 text-xs font-semibold transition-colors ${
              tab === 'signin' ? 'bg-surface text-cyan-400' : 'text-slate-400 hover:text-slate-200'
            }`}
          >
            Sign In
          </button>
          <button
            type="button"
            onClick={() => {
              setTab('signup');
              onClearError();
            }}
            className={`rounded-md py-1.5 text-xs font-semibold transition-colors ${
              tab === 'signup' ? 'bg-surface text-cyan-400' : 'text-slate-400 hover:text-slate-200'
            }`}
          >
            Create Account
          </button>
        </div>

        <form onSubmit={handleSubmit} className="space-y-3">
          {tab === 'signup' && (
            <div>
              <label htmlFor="auth-name" className="block text-xs font-medium text-slate-300 mb-1">
                Operator / Booth Name
              </label>
              <input
                id="auth-name"
                type="text"
                value={displayName}
                onChange={(e) => setDisplayName(e.target.value)}
                placeholder="e.g., Main Sanctuary FOH"
                maxLength={100}
                className="w-full rounded-lg border border-slate-700 bg-canvas px-3 py-2 text-sm text-slate-100 placeholder:text-slate-500 focus:border-cyan-500 focus:outline-none"
              />
            </div>
          )}

          <div>
            <label htmlFor="auth-email" className="block text-xs font-medium text-slate-300 mb-1">
              Email Address
            </label>
            <input
              id="auth-email"
              type="email"
              required
              autoComplete="email"
              value={email}
              onChange={(e) => setEmail(e.target.value)}
              placeholder="you@church-or-venue.org"
              className="w-full rounded-lg border border-slate-700 bg-canvas px-3 py-2 text-sm text-slate-100 placeholder:text-slate-500 focus:border-cyan-500 focus:outline-none"
            />
          </div>

          <div>
            <label htmlFor="auth-pw" className="block text-xs font-medium text-slate-300 mb-1">
              Password
            </label>
            <div className="relative">
              <input
                id="auth-pw"
                type={showPw ? 'text' : 'password'}
                required
                minLength={6}
                autoComplete={tab === 'signin' ? 'current-password' : 'new-password'}
                value={password}
                onChange={(e) => setPassword(e.target.value)}
                placeholder="••••••••"
                className="w-full rounded-lg border border-slate-700 bg-canvas pl-3 pr-10 py-2 text-sm text-slate-100 placeholder:text-slate-500 focus:border-cyan-500 focus:outline-none"
              />
              <button
                type="button"
                onClick={() => setShowPw((v) => !v)}
                aria-label={showPw ? 'Hide password' : 'Show password'}
                className="absolute right-2.5 top-1/2 -translate-y-1/2 text-slate-400 hover:text-slate-200"
              >
                {showPw ? <EyeOff className="h-4 w-4" /> : <Eye className="h-4 w-4" />}
              </button>
            </div>
          </div>

          <button
            type="submit"
            disabled={authBusy}
            className="w-full rounded-lg border border-cyan-500/50 bg-cyan-500/15 py-2.5 text-xs font-semibold text-cyan-300 hover:bg-cyan-500/25 transition-colors disabled:opacity-60"
          >
            {tab === 'signin' ? 'Sign In with Email' : 'Create Email Account'}
          </button>

          {tab === 'signin' && (
            <div className="text-right">
              <button
                type="button"
                disabled={authBusy || !email.trim()}
                onClick={async () => {
                  setResetSentMsg('');
                  const ok = await onSendPasswordReset(email);
                  if (ok) {
                    setResetSentMsg(
                      `Password reset link sent to ${email.trim()} via Firebase Auth.`
                    );
                  }
                }}
                className="text-[11px] text-slate-400 hover:text-cyan-300 disabled:opacity-45"
              >
                Forgot password? Email reset link
              </button>
            </div>
          )}
        </form>

        <div className="flex items-center justify-between pt-2 border-t border-slate-800/80 text-[11px] text-slate-500">
          <span className="inline-flex items-center gap-1">
            <Cloud className="h-3.5 w-3.5 text-cyan-400" />
            Cloud Sync Enabled
          </span>
          <span className="inline-flex items-center gap-1">
            <Lock className="h-3.5 w-3.5 text-cyan-400" />
            Desktop &amp; Mobile Lock
          </span>
        </div>
      </div>
    </div>
  );
};

// ============================================================================
// UNVERIFIED EMAIL INTERSTITIAL (Only for fresh Email/Password sign-ups)
// ============================================================================
export const VerifyEmailScreen: React.FC<{
  email: string;
  onResend: () => Promise<void>;
  onRefresh: () => Promise<void>;
  onSignOut: () => Promise<void>;
}> = ({ email, onResend, onRefresh, onSignOut }) => {
  const [resent, setResent] = useState(false);

  const handleResend = async () => {
    await onResend();
    setResent(true);
    window.setTimeout(() => setResent(false), 3000);
  };

  return (
    <div className="min-h-screen bg-canvas text-slate-100 flex items-center justify-center p-4">
      <div className="w-full max-w-md rounded-2xl border border-slate-800 bg-surface p-6 space-y-4 shadow-2xl">
        <BrandLogo />
        <div className="space-y-1">
          <h1 className="font-display text-lg font-semibold text-slate-100">
            Verify your email to enable cloud sync
          </h1>
          <p className="text-xs leading-relaxed text-slate-400">
            We sent a verification link to <strong className="text-slate-200">{email}</strong>.
            Open the link in your inbox, then click <strong className="text-slate-200">I Verified My Email</strong>.
          </p>
        </div>

        <div className="flex flex-col gap-2">
          <button
            type="button"
            onClick={onRefresh}
            className="w-full inline-flex items-center justify-center gap-2 rounded-lg bg-cyan-500 py-2.5 text-xs font-semibold text-slate-950 hover:bg-cyan-400"
          >
            <RefreshCw className="h-3.5 w-3.5" />
            <span>I Verified My Email</span>
          </button>
          <button
            type="button"
            onClick={handleResend}
            className="w-full rounded-lg border border-slate-700 bg-well py-2 text-xs font-medium text-slate-200 hover:border-cyan-500/60"
          >
            {resent ? 'Verification Link Resent' : 'Resend Verification Email'}
          </button>
          <button
            type="button"
            onClick={onSignOut}
            className="w-full rounded-lg py-2 text-xs text-slate-400 hover:text-slate-200"
          >
            Switch Account / Sign Out
          </button>
        </div>
      </div>
    </div>
  );
};

// ============================================================================
// DESKTOP & MOBILE PASSWORD / NATIVE LOCKSCREEN GATE
// ============================================================================
interface AppLockScreenProps {
  email: string;
  biometricEnabled: boolean;
  lockscreenSupported: boolean;
  isMobileMode?: boolean;
  onUnlockWithPassword: (password: string) => Promise<boolean>;
  onUnlockWithLockscreen: () => Promise<boolean>;
  onSignOut: () => Promise<void>;
}

export const AppLockScreen: React.FC<AppLockScreenProps> = ({
  email,
  biometricEnabled,
  lockscreenSupported,
  isMobileMode = false,
  onUnlockWithPassword,
  onUnlockWithLockscreen,
  onSignOut,
}) => {
  const [password, setPassword] = useState('');
  const [error, setError] = useState('');
  const [busy, setBusy] = useState(false);

  const handlePasswordSubmit = async (e: React.FormEvent) => {
    e.preventDefault();
    setError('');
    setBusy(true);
    try {
      const ok = await onUnlockWithPassword(password);
      if (!ok) {
        setError('Incorrect console password. Try again.');
      } else {
        setPassword('');
      }
    } finally {
      setBusy(false);
    }
  };

  const handleDeviceLockscreen = async () => {
    setError('');
    setBusy(true);
    try {
      const ok = await onUnlockWithLockscreen();
      if (!ok) {
        setError('Device lockscreen verification was canceled.');
      }
    } catch (err: unknown) {
      setError(
        err instanceof Error
          ? err.message
          : 'Could not verify with native device lockscreen. Use your console password below.'
      );
    } finally {
      setBusy(false);
    }
  };

  return (
    <div className="fixed inset-0 z-50 flex items-center justify-center bg-canvas/98 p-4 backdrop-blur-sm">
      <div className="w-full max-w-sm rounded-2xl border border-slate-800 bg-surface p-6 space-y-5 shadow-2xl">
        <div className="flex flex-col items-center text-center space-y-2">
          <div className="flex h-12 w-12 items-center justify-center rounded-xl border border-cyan-500/40 bg-cyan-500/10 text-cyan-400">
            <Lock className="h-6 w-6" />
          </div>
          <BrandLogo compact />
          <div>
            <h1 className="font-display text-base font-semibold text-slate-100">
              {isMobileMode ? 'Mobile App Locked' : 'MIDI Director Console Locked'}
            </h1>
            <p className="text-xs text-slate-400 mt-0.5 truncate max-w-[260px]">{email}</p>
          </div>
        </div>

        {error && (
          <div className="rounded-lg border border-rose-500/50 bg-well px-3 py-2 text-xs text-rose-300 text-center">
            {error}
          </div>
        )}

        {/* Native Phone / OS Lockscreen Verification (Face ID / Touch ID / Android Fingerprint / PIN) */}
        {biometricEnabled && lockscreenSupported && (
          <button
            type="button"
            disabled={busy}
            onClick={handleDeviceLockscreen}
            className="w-full inline-flex items-center justify-center gap-2 rounded-xl bg-cyan-500 py-3 text-xs font-semibold text-slate-950 hover:bg-cyan-400 transition-colors disabled:opacity-60"
          >
            <Fingerprint className="h-4 w-4 shrink-0" />
            <span>Unlock with Device Lockscreen</span>
          </button>
        )}

        {/* Console Password Unlock */}
        <form onSubmit={handlePasswordSubmit} className="space-y-3">
          <div>
            <label htmlFor="unlock-pw" className="block text-xs font-medium text-slate-300 mb-1">
              Console Password
            </label>
            <input
              id="unlock-pw"
              type="password"
              required
              autoFocus={!biometricEnabled}
              value={password}
              onChange={(e) => setPassword(e.target.value)}
              placeholder="Enter console password..."
              className="w-full rounded-lg border border-slate-700 bg-canvas px-3 py-2.5 text-sm text-slate-100 placeholder:text-slate-500 focus:border-cyan-500 focus:outline-none"
            />
          </div>
          <button
            type="submit"
            disabled={busy}
            className={`w-full inline-flex items-center justify-center gap-2 rounded-lg py-2.5 text-xs font-semibold transition-colors disabled:opacity-60 ${
              biometricEnabled && lockscreenSupported
                ? 'border border-cyan-500/50 bg-cyan-500/15 text-cyan-300 hover:bg-cyan-500/25'
                : 'bg-cyan-500 text-slate-950 hover:bg-cyan-400'
            }`}
          >
            <Unlock className="h-3.5 w-3.5" />
            <span>{busy ? 'Verifying...' : 'Unlock with Password'}</span>
          </button>
        </form>

        <div className="pt-2 border-t border-slate-800/80 text-center">
          <button
            type="button"
            onClick={onSignOut}
            className="inline-flex items-center gap-1.5 text-xs text-slate-400 hover:text-slate-200"
          >
            <LogOut className="h-3.5 w-3.5" />
            <span>Sign out &amp; switch email</span>
          </button>
        </div>
      </div>
    </div>
  );
};

// ============================================================================
// CLOUD SYNC, PASSWORD LOCK & DEVICE LOCKSCREEN SETTINGS PANEL
// ============================================================================
interface CloudSecurityPanelProps {
  compact?: boolean;
  email: string;
  account: CloudUserAccount | null;
  cloudSyncing: boolean;
  showPresetsCount: number;
  clientPresetsCount: number;
  lockscreenSupported: boolean;
  onSetLockPassword: (password: string) => Promise<void>;
  onDisableLockPassword: (currentPassword: string) => Promise<boolean>;
  onToggleNativeLockscreen: (enable: boolean) => Promise<void>;
  onLockNow: () => void;
  onSignOut: () => Promise<void>;
}

export const CloudSecurityPanel: React.FC<CloudSecurityPanelProps> = ({
  compact = false,
  email,
  account,
  cloudSyncing,
  showPresetsCount,
  clientPresetsCount,
  lockscreenSupported,
  onSetLockPassword,
  onDisableLockPassword,
  onToggleNativeLockscreen,
  onLockNow,
  onSignOut,
}) => {
  const [newPassword, setNewPassword] = useState('');
  const [confirmPassword, setConfirmPassword] = useState('');
  const [disableCurrentPw, setDisableCurrentPw] = useState('');
  const [statusMsg, setStatusMsg] = useState('');
  const [errorMsg, setErrorMsg] = useState('');
  const [busy, setBusy] = useState(false);

  const appLockEnabled = Boolean(account?.appLockEnabled);
  const biometricEnabled = Boolean(account?.biometricEnabled);

  const handleSavePassword = async (e: React.FormEvent) => {
    e.preventDefault();
    setErrorMsg('');
    setStatusMsg('');
    if (newPassword.length < 4) {
      setErrorMsg('Password must be at least 4 characters.');
      return;
    }
    if (newPassword !== confirmPassword) {
      setErrorMsg('Passwords do not match.');
      return;
    }
    setBusy(true);
    try {
      await onSetLockPassword(newPassword);
      setNewPassword('');
      setConfirmPassword('');
      setStatusMsg('Desktop & mobile console password protection enabled and synced.');
    } catch (err: unknown) {
      setErrorMsg(err instanceof Error ? err.message : 'Unable to save console password.');
    } finally {
      setBusy(false);
    }
  };

  const handleDisablePassword = async (e: React.FormEvent) => {
    e.preventDefault();
    setErrorMsg('');
    setStatusMsg('');
    setBusy(true);
    try {
      const ok = await onDisableLockPassword(disableCurrentPw);
      if (!ok) {
        setErrorMsg('Current console password is incorrect.');
      } else {
        setDisableCurrentPw('');
        setStatusMsg('Console password lock disabled.');
      }
    } finally {
      setBusy(false);
    }
  };

  const handleBiometricToggle = async () => {
    setErrorMsg('');
    setStatusMsg('');
    setBusy(true);
    try {
      await onToggleNativeLockscreen(!biometricEnabled);
      setStatusMsg(
        !biometricEnabled
          ? 'Native device lockscreen (Face ID / Fingerprint / PIN) enrolled.'
          : 'Native device lockscreen unlock disabled.'
      );
    } catch (err: unknown) {
      setErrorMsg(
        err instanceof Error
          ? err.message
          : 'Could not enroll native device lockscreen on this device.'
      );
    } finally {
      setBusy(false);
    }
  };

  return (
    <section
      className={`rounded-xl border border-slate-800 bg-surface ${
        compact ? 'p-3.5 space-y-3' : 'p-6 space-y-5'
      }`}
    >
      <div className="flex flex-wrap items-center justify-between gap-2 border-b border-slate-800 pb-3">
        <div className="flex items-center gap-2 min-w-0">
          <ShieldCheck className="h-4 w-4 text-cyan-400 shrink-0" />
          <div className="min-w-0">
            <h2 className="font-display text-sm sm:text-base font-semibold text-slate-100 truncate">
              Cloud Account, App Password &amp; Device Lockscreen
            </h2>
            <p className="text-[11px] text-slate-400 truncate">
              {email} · {cloudSyncing ? 'Syncing...' : `${showPresetsCount} Shows · ${clientPresetsCount} Client Presets in Cloud`}
            </p>
          </div>
        </div>

        <div className="flex items-center gap-2 shrink-0">
          {appLockEnabled && (
            <button
              type="button"
              onClick={onLockNow}
              className="inline-flex items-center gap-1.5 rounded-lg border border-cyan-500/50 bg-cyan-500/15 px-3 py-1.5 text-xs font-semibold text-cyan-300 hover:bg-cyan-500/25 whitespace-nowrap"
            >
              <Lock className="h-3.5 w-3.5" />
              <span>Lock Now</span>
            </button>
          )}
          <button
            type="button"
            onClick={onSignOut}
            className="inline-flex items-center gap-1.5 rounded-lg border border-slate-700 bg-well px-3 py-1.5 text-xs font-medium text-slate-300 hover:border-rose-500/50 hover:text-rose-300 whitespace-nowrap"
          >
            <LogOut className="h-3.5 w-3.5" />
            <span>Sign Out</span>
          </button>
        </div>
      </div>

      {statusMsg && (
        <p className="flex items-center gap-2 rounded-lg border border-emerald-500/40 bg-well px-3 py-2 text-xs text-emerald-300">
          <CheckCircle2 className="h-4 w-4 shrink-0" />
          <span>{statusMsg}</span>
        </p>
      )}
      {errorMsg && (
        <p className="flex items-center gap-2 rounded-lg border border-rose-500/40 bg-well px-3 py-2 text-xs text-rose-300">
          <ShieldAlert className="h-4 w-4 shrink-0" />
          <span>{errorMsg}</span>
        </p>
      )}

      <div className={`grid grid-cols-1 ${compact ? '' : 'lg:grid-cols-2'} gap-4`}>
        {/* Password Protection Form */}
        <div className="rounded-xl border border-slate-800 bg-well p-4 space-y-3">
          <div className="flex items-center justify-between gap-2">
            <p className="text-xs font-semibold text-slate-100 flex items-center gap-1.5">
              <KeyRound className="h-3.5 w-3.5 text-cyan-400" />
              Desktop &amp; Mobile App Password
            </p>
            <span
              className={`font-mono text-[11px] ${
                appLockEnabled ? 'text-emerald-400' : 'text-slate-500'
              }`}
            >
              {appLockEnabled ? 'PROTECTED' : 'OFF'}
            </span>
          </div>

          <form onSubmit={handleSavePassword} className="space-y-2">
            <input
              type="password"
              required
              minLength={4}
              value={newPassword}
              onChange={(e) => setNewPassword(e.target.value)}
              placeholder={appLockEnabled ? 'New console password...' : 'Set console password (min 4 chars)...'}
              className="w-full rounded-lg border border-slate-700 bg-canvas px-3 py-2 text-xs text-slate-100 placeholder:text-slate-500 focus:border-cyan-500 focus:outline-none"
            />
            <input
              type="password"
              required
              minLength={4}
              value={confirmPassword}
              onChange={(e) => setConfirmPassword(e.target.value)}
              placeholder="Confirm console password..."
              className="w-full rounded-lg border border-slate-700 bg-canvas px-3 py-2 text-xs text-slate-100 placeholder:text-slate-500 focus:border-cyan-500 focus:outline-none"
            />
            <button
              type="submit"
              disabled={busy}
              className="w-full rounded-lg bg-cyan-500 py-2 text-xs font-semibold text-slate-950 hover:bg-cyan-400 transition-colors disabled:opacity-60"
            >
              {appLockEnabled ? 'Update Console Password' : 'Enable Password Protection'}
            </button>
          </form>

          {appLockEnabled && (
            <form onSubmit={handleDisablePassword} className="flex gap-2 pt-2 border-t border-slate-800">
              <input
                type="password"
                required
                value={disableCurrentPw}
                onChange={(e) => setDisableCurrentPw(e.target.value)}
                placeholder="Current password to disable..."
                className="flex-1 rounded-lg border border-slate-700 bg-canvas px-2.5 py-1.5 text-xs text-slate-100 placeholder:text-slate-500 focus:border-rose-500 focus:outline-none"
              />
              <button
                type="submit"
                disabled={busy}
                className="rounded-lg border border-rose-500/40 bg-rose-500/10 px-3 py-1.5 text-xs font-semibold text-rose-300 hover:bg-rose-500/20 whitespace-nowrap shrink-0"
              >
                Turn Off
              </button>
            </form>
          )}
        </div>

        {/* Native Mobile / Device Lockscreen Unlock */}
        <div className="rounded-xl border border-slate-800 bg-well p-4 flex flex-col justify-between space-y-3">
          <div className="space-y-1.5">
            <div className="flex items-center justify-between gap-2">
              <p className="text-xs font-semibold text-slate-100 flex items-center gap-1.5">
                <Smartphone className="h-3.5 w-3.5 text-cyan-400" />
                Native Device Lockscreen Unlock
              </p>
              <span
                className={`font-mono text-[11px] ${
                  biometricEnabled ? 'text-emerald-400' : 'text-slate-500'
                }`}
              >
                {biometricEnabled ? 'ENROLLED' : 'OFF'}
              </span>
            </div>
            <p className="text-xs leading-relaxed text-slate-400">
              Use your phone&apos;s built-in lockscreen (Apple Face ID / Touch ID / Passcode or
              Android Fingerprint / PIN) or Windows Hello to unlock MIDI Director in one tap while
              keeping your console password as backup.
            </p>
          </div>

          <div className="space-y-2">
            {!appLockEnabled && (
              <p className="text-[11px] text-amber-300">
                Set a Console Password first to enable native device lockscreen unlock.
              </p>
            )}
            <button
              type="button"
              disabled={busy || !appLockEnabled || !lockscreenSupported}
              onClick={handleBiometricToggle}
              className="w-full inline-flex items-center justify-center gap-2 rounded-lg border border-cyan-500/50 bg-cyan-500/15 py-2 text-xs font-semibold text-cyan-300 hover:bg-cyan-500/25 transition-colors disabled:opacity-50"
            >
              <Fingerprint className="h-4 w-4 shrink-0" />
              <span>
                {!lockscreenSupported
                  ? 'Native Lockscreen Unavailable in This Browser'
                  : biometricEnabled
                  ? 'Disable Native Lockscreen Unlock'
                  : 'Enroll Device Lockscreen (Face ID / Fingerprint / PIN)'}
              </span>
            </button>
          </div>
        </div>
      </div>
    </section>
  );
};
