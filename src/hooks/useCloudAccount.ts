import { useCallback, useEffect, useRef, useState } from 'react';
import {
  User,
  createUserWithEmailAndPassword,
  onAuthStateChanged,
  sendEmailVerification,
  sendPasswordResetEmail,
  signInWithEmailAndPassword,
  signInWithPopup,
  signOut,
  updateProfile,
} from 'firebase/auth';
import {
  collection,
  deleteDoc,
  doc,
  getDoc,
  limit,
  onSnapshot,
  query,
  serverTimestamp,
  setDoc,
  updateDoc,
  where,
  Timestamp,
} from 'firebase/firestore';
import {
  auth,
  db,
  googleProvider,
  handleFirestoreError,
  isFirestoreOfflineError,
  OperationType,
} from '../lib/firebase';
import {
  enrollNativeLockscreen,
  hashConsolePassword,
  isNativeLockscreenAvailable,
  verifyConsolePassword,
  verifyNativeLockscreen,
} from '../lib/appLockCrypto';
import { ClientPresetPackage, SharedPresetRecord, ShowProfile } from '../types/midi';
import { AppThemeId } from '../data/themes';
import { EMPTY_WORKSPACE_PROFILE } from '../data/presets';

const SHARE_CODE_PREFIX_CHARS = 'ABCDEFGHJKLMNPQRSTUVWXYZ23456789';
const SHARE_CODE_SUFFIX_CHARS = '0123456789';

function generateSixCharShareCode(): string {
  const rand = new Uint8Array(6);
  crypto.getRandomValues(rand);
  let p = '';
  for (let i = 0; i < 4; i++) {
    p += SHARE_CODE_PREFIX_CHARS[rand[i] % SHARE_CODE_PREFIX_CHARS.length];
  }
  let s = '';
  for (let i = 4; i < 6; i++) {
    s += SHARE_CODE_SUFFIX_CHARS[rand[i] % SHARE_CODE_SUFFIX_CHARS.length];
  }
  return `${p}-${s}`;
}

export function normalizeSixCharShareCode(raw: string): string {
  const clean = raw.toUpperCase().replace(/[^A-Z0-9]/g, '').slice(0, 6);
  if (clean.length === 6) return `${clean.slice(0, 4)}-${clean.slice(4)}`;
  return clean;
}

export interface CloudUserAccount {
  ownerId: string;
  email: string;
  displayName: string;
  activeProfileId: string;
  activeThemeId: string;
  appLockEnabled: boolean;
  appLockHash: string;
  appLockSalt: string;
  biometricEnabled: boolean;
  biometricCredentialId: string;
  cloudSeeded: boolean;
  createdAt?: Timestamp;
  updatedAt?: Timestamp;
}

/** Recursively strip undefined values so Firestore native Maps/Lists stay strictly valid */
function stripUndefined<T>(value: T): T {
  if (Array.isArray(value)) {
    return value.map((item) => stripUndefined(item)) as unknown as T;
  }
  if (value !== null && typeof value === 'object') {
    if (value instanceof Timestamp) return value;
    const out: Record<string, unknown> = {};
    for (const [k, v] of Object.entries(value as Record<string, unknown>)) {
      if (v !== undefined) {
        out[k] = stripUndefined(v);
      }
    }
    return out as T;
  }
  return value;
}

function sanitizeDocId(raw: string, fallbackPrefix: string): string {
  const clean = raw.replace(/[^a-zA-Z0-9_-]/g, '-').slice(0, 100);
  return clean || `${fallbackPrefix}-${Date.now()}`;
}

export function useCloudAccount() {
  const [user, setUser] = useState<User | null>(null);
  const [authReady, setAuthReady] = useState(false);
  const [account, setAccount] = useState<CloudUserAccount | null>(null);
  const [accountLoaded, setAccountLoaded] = useState(false);

  const [cloudShowPresets, setCloudShowPresets] = useState<ShowProfile[]>([]);
  const [cloudClientPresets, setCloudClientPresets] = useState<ClientPresetPackage[]>([]);
  const [cloudSyncing, setCloudSyncing] = useState(false);
  const [lastSyncedAt, setLastSyncedAt] = useState<number | null>(null);

  const [isAppLocked, setIsAppLocked] = useState(false);
  const [lockscreenSupported, setLockscreenSupported] = useState(false);
  const [authError, setAuthError] = useState<string>('');
  const [authBusy, setAuthBusy] = useState(false);

  const initializedLockForUidRef = useRef<string | null>(null);
  const presetTimestampsRef = useRef<Map<string, Timestamp>>(new Map());
  const clientTimestampsRef = useRef<Map<string, Timestamp>>(new Map());

  useEffect(() => {
    isNativeLockscreenAvailable().then(setLockscreenSupported).catch(() => setLockscreenSupported(false));
  }, []);

  // 1. Subscribe to Firebase Auth state
  useEffect(() => {
    const unsub = onAuthStateChanged(auth, (nextUser) => {
      setUser(nextUser);
      setAuthReady(true);
      if (!nextUser) {
        setAccount(null);
        setAccountLoaded(false);
        setCloudShowPresets([]);
        setCloudClientPresets([]);
        setIsAppLocked(false);
        initializedLockForUidRef.current = null;
        presetTimestampsRef.current.clear();
        clientTimestampsRef.current.clear();
      }
    });
    return unsub;
  }, []);

  // 2. Ensure users/{uid} exists & subscribe to live account settings
  useEffect(() => {
    if (!authReady || !user) return;
    const uid = user.uid;
    const userDocPath = `users/${uid}`;
    const userRef = doc(db, 'users', uid);

    let active = true;

    const ensureAccountDoc = async () => {
      try {
        const snap = await getDoc(userRef);
        if (!active) return;
        if (!snap.exists()) {
          if (!user.emailVerified) {
            setAccountLoaded(true);
            return;
          }
          const initialDoc = {
            ownerId: uid,
            email: (user.email || '').slice(0, 254),
            displayName: (user.displayName || user.email?.split('@')[0] || 'Booth Operator').slice(
              0,
              100
            ),
            activeProfileId: '',
            activeThemeId: 'foh-obsidian',
            appLockEnabled: false,
            appLockHash: '',
            appLockSalt: '',
            biometricEnabled: false,
            biometricCredentialId: '',
            cloudSeeded: true,
            createdAt: serverTimestamp(),
            updatedAt: serverTimestamp(),
          };
          await setDoc(userRef, initialDoc);
        }
      } catch (err) {
        if (isFirestoreOfflineError(err)) {
          setAccountLoaded(true);
          return;
        }
        handleFirestoreError(err, OperationType.WRITE, userDocPath);
      }
    };

    ensureAccountDoc();

    const unsubAccount = onSnapshot(
      userRef,
      (snap) => {
        if (!active) return;
        if (snap.exists()) {
          const data = snap.data() as CloudUserAccount;
          setAccount(data);
          setAccountLoaded(true);
          // Enforce lock screen on initial login/boot when password protection is enabled
          if (initializedLockForUidRef.current !== uid) {
            initializedLockForUidRef.current = uid;
            setIsAppLocked(Boolean(data.appLockEnabled));
          }
        } else {
          setAccountLoaded(true);
        }
      },
      (err) => {
        if (isFirestoreOfflineError(err)) {
          setAccountLoaded(true);
          return;
        }
        handleFirestoreError(err, OperationType.GET, userDocPath);
      }
    );

    return () => {
      active = false;
      unsubAccount();
    };
  }, [authReady, user]);

  // 3. Subscribe to cloud-synced Show Presets & Client Presets for this authenticated user
  useEffect(() => {
    if (!authReady || !user || !account) return;
    const uid = user.uid;
    const showPath = `users/${uid}/showPresets`;
    const clientPath = `users/${uid}/clientPresets`;

    const showQuery = query(
      collection(db, 'users', uid, 'showPresets'),
      where('ownerId', '==', uid),
      limit(50)
    );
    const clientQuery = query(
      collection(db, 'users', uid, 'clientPresets'),
      where('ownerId', '==', uid),
      limit(50)
    );

    const unsubShows = onSnapshot(
      showQuery,
      (snap) => {
        const loaded: ShowProfile[] = snap.docs.map((d) => {
          const data = d.data();
          if (data.createdAt instanceof Timestamp) {
            presetTimestampsRef.current.set(d.id, data.createdAt);
          }
          return {
            id: d.id,
            name: String(data.name || 'Untitled Show'),
            venue: String(data.venue || ''),
            description: String(data.description || ''),
            ports: Array.isArray(data.ports) ? data.ports : [],
            routes: Array.isArray(data.routes) ? data.routes : [],
            transforms: Array.isArray(data.transforms) ? data.transforms : [],
            macros: Array.isArray(data.macros) ? data.macros : [],
          };
        });
        setCloudShowPresets(loaded);
        setLastSyncedAt(Date.now());
      },
      (err) => {
        if (isFirestoreOfflineError(err)) return;
        handleFirestoreError(err, OperationType.LIST, showPath);
      }
    );

    const unsubClients = onSnapshot(
      clientQuery,
      (snap) => {
        const loaded: ClientPresetPackage[] = snap.docs.map((d) => {
          const data = d.data();
          if (data.createdAt instanceof Timestamp) {
            clientTimestampsRef.current.set(d.id, data.createdAt);
          }
          return {
            id: d.id,
            clientName: String(data.clientName || 'Client'),
            venueRoom: String(data.venueRoom || ''),
            integratorCompany: String(data.integratorCompany || ''),
            supportContact: String(data.supportContact || ''),
            commissioningNotes: String(data.commissioningNotes || ''),
            lockOnClientLoad: Boolean(data.lockOnClientLoad),
            defaultSimpleView: Boolean(data.defaultSimpleView),
            includeWindowsStartup: Boolean(data.includeWindowsStartup),
            createdAt:
              data.createdAt instanceof Timestamp
                ? data.createdAt.toDate().toISOString()
                : new Date().toISOString(),
            profile: (data.profile || EMPTY_WORKSPACE_PROFILE) as ShowProfile,
          };
        });
        setCloudClientPresets(loaded);
        setLastSyncedAt(Date.now());
      },
      (err) => {
        if (isFirestoreOfflineError(err)) return;
        handleFirestoreError(err, OperationType.LIST, clientPath);
      }
    );

    return () => {
      unsubShows();
      unsubClients();
    };
  }, [authReady, user, account?.ownerId]);

  // New accounts start completely blank (zero auto-seeded sample presets or demo devices).

  // ===========================================================================
  // AUTH ACTIONS
  // ===========================================================================
  const signInWithGoogle = useCallback(async () => {
    setAuthError('');
    setAuthBusy(true);
    try {
      await signInWithPopup(auth, googleProvider);
    } catch (err: unknown) {
      const msg = err instanceof Error ? err.message : 'Google sign-in failed.';
      if (!msg.includes('popup-closed-by-user')) {
        setAuthError(msg);
      }
    } finally {
      setAuthBusy(false);
    }
  }, []);

  const signInWithEmail = useCallback(async (email: string, password: string) => {
    setAuthError('');
    setAuthBusy(true);
    try {
      await signInWithEmailAndPassword(auth, email.trim(), password);
    } catch (err: unknown) {
      const code = (err as { code?: string })?.code || '';
      if (code === 'auth/operation-not-allowed') {
        setAuthError(
          'Email/Password sign-in is not enabled in Firebase Console yet. Use "Continue with Google" above, or enable Email/Password under Firebase Console → Authentication → Sign-in method.'
        );
      } else if (code === 'auth/invalid-credential' || code === 'auth/wrong-password' || code === 'auth/user-not-found') {
        setAuthError('Invalid email or password.');
      } else {
        setAuthError(err instanceof Error ? err.message : 'Unable to sign in.');
      }
    } finally {
      setAuthBusy(false);
    }
  }, []);

  const signUpWithEmail = useCallback(
    async (email: string, password: string, displayName: string) => {
      setAuthError('');
      setAuthBusy(true);
      try {
        const cred = await createUserWithEmailAndPassword(auth, email.trim(), password);
        if (displayName.trim()) {
          await updateProfile(cred.user, { displayName: displayName.trim().slice(0, 100) });
        }
        await sendEmailVerification(cred.user);
      } catch (err: unknown) {
        const code = (err as { code?: string })?.code || '';
        if (code === 'auth/operation-not-allowed') {
          setAuthError(
            'Email/Password sign-up is not enabled in Firebase Console yet. Use "Continue with Google" above (instant & verified), or enable Email/Password in Firebase Console → Authentication → Sign-in method.'
          );
        } else if (code === 'auth/email-already-in-use') {
          setAuthError('An account with this email already exists. Switch to Sign In.');
        } else if (code === 'auth/weak-password') {
          setAuthError('Password must be at least 6 characters.');
        } else {
          setAuthError(err instanceof Error ? err.message : 'Unable to create account.');
        }
      } finally {
        setAuthBusy(false);
      }
    },
    []
  );

  const resendAuthVerificationEmail = useCallback(async () => {
    if (!auth.currentUser) return;
    await sendEmailVerification(auth.currentUser);
  }, []);

  const sendPasswordReset = useCallback(async (email: string) => {
    setAuthError('');
    setAuthBusy(true);
    try {
      await sendPasswordResetEmail(auth, email.trim());
      return true;
    } catch (err: unknown) {
      const code = (err as { code?: string })?.code || '';
      if (code === 'auth/invalid-email') {
        setAuthError('Enter a valid email address first to send a password reset email.');
      } else {
        setAuthError(err instanceof Error ? err.message : 'Unable to send password reset email.');
      }
      return false;
    } finally {
      setAuthBusy(false);
    }
  }, []);

  const refreshAuthUser = useCallback(async () => {
    if (!auth.currentUser) return;
    await auth.currentUser.reload();
    setUser(auth.currentUser);
  }, []);

  const signOutAccount = useCallback(async () => {
    await signOut(auth);
  }, []);

  // ===========================================================================
  // CLOUD PRESET SYNC WRITES
  // ===========================================================================
  const saveShowPresetToCloud = useCallback(
    async (profile: ShowProfile) => {
      const current = auth.currentUser;
      if (!current || !current.emailVerified) return;
      const docId = sanitizeDocId(profile.id, 'show');
      const path = `users/${current.uid}/showPresets/${docId}`;
      const ref = doc(db, 'users', current.uid, 'showPresets', docId);
      setCloudSyncing(true);
      try {
        const existingCreatedAt = presetTimestampsRef.current.get(docId);
        const payloadFields = {
          name: (profile.name || 'Untitled Show').slice(0, 120),
          venue: (profile.venue || '').slice(0, 160),
          description: (profile.description || '').slice(0, 500),
          ports: stripUndefined(profile.ports.slice(0, 64)),
          routes: stripUndefined(profile.routes.slice(0, 256)),
          transforms: stripUndefined(profile.transforms.slice(0, 128)),
          macros: stripUndefined(profile.macros.slice(0, 64)),
          updatedAt: serverTimestamp(),
        };
        if (existingCreatedAt) {
          await updateDoc(ref, payloadFields);
        } else {
          await setDoc(ref, {
            ownerId: current.uid,
            ...payloadFields,
            createdAt: serverTimestamp(),
          });
        }
        setLastSyncedAt(Date.now());
      } catch (err) {
        if (isFirestoreOfflineError(err)) return;
        handleFirestoreError(err, OperationType.WRITE, path);
      } finally {
        setCloudSyncing(false);
      }
    },
    []
  );

  const deleteShowPresetFromCloud = useCallback(async (profileId: string) => {
    const current = auth.currentUser;
    if (!current || !current.emailVerified) return;
    const docId = sanitizeDocId(profileId, 'show');
    const path = `users/${current.uid}/showPresets/${docId}`;
    try {
      await deleteDoc(doc(db, 'users', current.uid, 'showPresets', docId));
      presetTimestampsRef.current.delete(docId);
    } catch (err) {
      if (isFirestoreOfflineError(err)) return;
      handleFirestoreError(err, OperationType.DELETE, path);
    }
  }, []);

  const saveClientPresetToCloud = useCallback(async (pkg: ClientPresetPackage) => {
    const current = auth.currentUser;
    if (!current || !current.emailVerified) return;
    const docId = sanitizeDocId(pkg.id, 'pkg');
    const path = `users/${current.uid}/clientPresets/${docId}`;
    const ref = doc(db, 'users', current.uid, 'clientPresets', docId);
    setCloudSyncing(true);
    try {
      const existingCreatedAt = clientTimestampsRef.current.get(docId);
      const fields = {
        clientName: (pkg.clientName || 'Client').slice(0, 120),
        venueRoom: (pkg.venueRoom || '').slice(0, 120),
        integratorCompany: (pkg.integratorCompany || '').slice(0, 120),
        supportContact: (pkg.supportContact || '').slice(0, 160),
        commissioningNotes: (pkg.commissioningNotes || '').slice(0, 1000),
        lockOnClientLoad: Boolean(pkg.lockOnClientLoad),
        defaultSimpleView: Boolean(pkg.defaultSimpleView),
        includeWindowsStartup: Boolean(pkg.includeWindowsStartup),
        profile: stripUndefined(pkg.profile),
        updatedAt: serverTimestamp(),
      };
      if (existingCreatedAt) {
        await updateDoc(ref, fields);
      } else {
        await setDoc(ref, {
          ownerId: current.uid,
          ...fields,
          createdAt: serverTimestamp(),
        });
      }
      setLastSyncedAt(Date.now());
    } catch (err) {
      if (isFirestoreOfflineError(err)) return;
      handleFirestoreError(err, OperationType.WRITE, path);
    } finally {
      setCloudSyncing(false);
    }
  }, []);

  const deleteClientPresetFromCloud = useCallback(async (pkgId: string) => {
    const current = auth.currentUser;
    if (!current || !current.emailVerified) return;
    const docId = sanitizeDocId(pkgId, 'pkg');
    const path = `users/${current.uid}/clientPresets/${docId}`;
    try {
      await deleteDoc(doc(db, 'users', current.uid, 'clientPresets', docId));
      clientTimestampsRef.current.delete(docId);
    } catch (err) {
      if (isFirestoreOfflineError(err)) return;
      handleFirestoreError(err, OperationType.DELETE, path);
    }
  }, []);

  const syncPreferencesToCloud = useCallback(
    async (prefs: { activeProfileId?: string; activeThemeId?: AppThemeId }) => {
      const current = auth.currentUser;
      if (!current || !current.emailVerified) return;
      const path = `users/${current.uid}`;
      const updatePayload: Record<string, unknown> = { updatedAt: serverTimestamp() };
      if (prefs.activeProfileId !== undefined) {
        updatePayload.activeProfileId = prefs.activeProfileId.slice(0, 128);
      }
      if (prefs.activeThemeId) {
        updatePayload.activeThemeId = prefs.activeThemeId.slice(0, 40);
      }
      try {
        await updateDoc(doc(db, 'users', current.uid), updatePayload);
      } catch (err) {
        if (isFirestoreOfflineError(err)) return;
        handleFirestoreError(err, OperationType.UPDATE, path);
      }
    },
    []
  );

  // ===========================================================================
  // 6-CHARACTER PRESET SHARING (/sharedPresets/{shareCode})
  // ===========================================================================
  const publishSharedPreset = useCallback(
    async (pkg: {
      clientName: string;
      venueRoom: string;
      integratorCompany: string;
      commissioningNotes: string;
      lockOnClientLoad: boolean;
      profile: ShowProfile;
    }): Promise<string> => {
      const current = auth.currentUser;
      if (!current || !current.emailVerified) {
        throw new Error('Sign in with a verified email account to publish a 6-character share code.');
      }

      // Generate a unique 6-char code formatted XXXX-XX (e.g., MIDI-94)
      let shareCode = generateSixCharShareCode();
      for (let attempt = 0; attempt < 5; attempt++) {
        const candidateRef = doc(db, 'sharedPresets', shareCode);
        const existingSnap = await getDoc(candidateRef);
        if (!existingSnap.exists()) break;
        shareCode = generateSixCharShareCode();
      }

      const path = `sharedPresets/${shareCode}`;
      const cleanProfile: ShowProfile = {
        ...pkg.profile,
        ports: pkg.profile.ports.slice(0, 64).map((p) => ({
          ...p,
          packetsIn: 0,
          packetsOut: 0,
          lastActivityAt: 0,
          latencyMs: 0,
        })),
        routes: pkg.profile.routes.slice(0, 256).map((r) => ({
          ...r,
          packetCount: 0,
          lastTriggeredAt: 0,
        })),
        transforms: pkg.profile.transforms.slice(0, 128).map((t) => ({
          ...t,
          hits: 0,
        })),
        macros: pkg.profile.macros.slice(0, 64).map((m) => ({
          ...m,
          lastFiredAt: undefined,
        })),
      };

      setCloudSyncing(true);
      try {
        await setDoc(doc(db, 'sharedPresets', shareCode), {
          shareCode,
          ownerId: current.uid,
          clientName: (pkg.clientName || pkg.profile.name || 'Shared Preset').slice(0, 120),
          venueRoom: (pkg.venueRoom || pkg.profile.venue || 'Production Booth').slice(0, 120),
          integratorCompany: (pkg.integratorCompany || 'MIDI Director Integrator').slice(0, 120),
          commissioningNotes: (pkg.commissioningNotes || '').slice(0, 1000),
          lockOnClientLoad: Boolean(pkg.lockOnClientLoad),
          profile: stripUndefined(cleanProfile),
          createdAt: serverTimestamp(),
        });
        setLastSyncedAt(Date.now());
        return shareCode;
      } catch (err) {
        handleFirestoreError(err, OperationType.WRITE, path);
        throw err;
      } finally {
        setCloudSyncing(false);
      }
    },
    []
  );

  const fetchSharedPresetByCode = useCallback(
    async (rawCode: string): Promise<SharedPresetRecord | null> => {
      const current = auth.currentUser;
      if (!current) {
        throw new Error('Sign in to look up a 6-character cloud preset code.');
      }
      const code = normalizeSixCharShareCode(rawCode);
      if (!/^[A-Z0-9]{4}-[A-Z0-9]{2}$/.test(code)) {
        throw new Error('Enter a valid 6-character preset code (example: MIDI-94).');
      }
      const path = `sharedPresets/${code}`;
      try {
        const snap = await getDoc(doc(db, 'sharedPresets', code));
        if (!snap.exists()) return null;
        const data = snap.data();
        return {
          shareCode: String(data.shareCode || code),
          ownerId: String(data.ownerId || ''),
          clientName: String(data.clientName || 'Shared Client Preset'),
          venueRoom: String(data.venueRoom || ''),
          integratorCompany: String(data.integratorCompany || ''),
          commissioningNotes: String(data.commissioningNotes || ''),
          lockOnClientLoad: Boolean(data.lockOnClientLoad),
          profile: data.profile as ShowProfile,
          createdAt:
            data.createdAt instanceof Timestamp
              ? data.createdAt.toDate().toISOString()
              : undefined,
        };
      } catch (err) {
        handleFirestoreError(err, OperationType.GET, path);
        return null;
      }
    },
    []
  );

  // ===========================================================================
  // DESKTOP & MOBILE PASSWORD PROTECTION + NATIVE DEVICE LOCKSCREEN (WEBAUTHN)
  // ===========================================================================
  const setConsoleLockPassword = useCallback(async (newPassword: string) => {
    const current = auth.currentUser;
    if (!current || !current.emailVerified) {
      throw new Error('Sign in with a verified email account first.');
    }
    if (newPassword.length < 4) {
      throw new Error('Console password must be at least 4 characters.');
    }
    const { hashHex, saltHex } = await hashConsolePassword(newPassword);
    const path = `users/${current.uid}`;
    try {
      await updateDoc(doc(db, 'users', current.uid), {
        appLockEnabled: true,
        appLockHash: hashHex,
        appLockSalt: saltHex,
        updatedAt: serverTimestamp(),
      });
    } catch (err) {
      handleFirestoreError(err, OperationType.UPDATE, path);
    }
  }, []);

  const disableConsoleLockPassword = useCallback(
    async (currentPassword: string) => {
      const current = auth.currentUser;
      if (!current || !account) return false;
      const ok = await verifyConsolePassword(
        currentPassword,
        account.appLockSalt,
        account.appLockHash
      );
      if (!ok) return false;
      const path = `users/${current.uid}`;
      try {
        await updateDoc(doc(db, 'users', current.uid), {
          appLockEnabled: false,
          appLockHash: '',
          appLockSalt: '',
          biometricEnabled: false,
          biometricCredentialId: '',
          updatedAt: serverTimestamp(),
        });
        setIsAppLocked(false);
        return true;
      } catch (err) {
        handleFirestoreError(err, OperationType.UPDATE, path);
      }
    },
    [account]
  );

  const toggleNativeLockscreen = useCallback(
    async (enable: boolean) => {
      const current = auth.currentUser;
      if (!current || !current.emailVerified) {
        throw new Error('Sign in with a verified email first.');
      }
      const path = `users/${current.uid}`;
      if (!enable) {
        try {
          await updateDoc(doc(db, 'users', current.uid), {
            biometricEnabled: false,
            biometricCredentialId: '',
            updatedAt: serverTimestamp(),
          });
          return;
        } catch (err) {
          handleFirestoreError(err, OperationType.UPDATE, path);
        }
      }

      const credId = await enrollNativeLockscreen(
        current.uid,
        current.email || 'operator@mididirector.local'
      );
      try {
        await updateDoc(doc(db, 'users', current.uid), {
          biometricEnabled: true,
          biometricCredentialId: credId.slice(0, 256),
          updatedAt: serverTimestamp(),
        });
      } catch (err) {
        handleFirestoreError(err, OperationType.UPDATE, path);
      }
    },
    []
  );

  const unlockWithPassword = useCallback(
    async (candidate: string) => {
      if (!account) return false;
      const ok = await verifyConsolePassword(candidate, account.appLockSalt, account.appLockHash);
      if (ok) {
        setIsAppLocked(false);
      }
      return ok;
    },
    [account]
  );

  const unlockWithDeviceLockscreen = useCallback(async () => {
    if (!account) return false;
    const ok = await verifyNativeLockscreen(account.biometricCredentialId || undefined);
    if (ok) {
      setIsAppLocked(false);
    }
    return ok;
  }, [account]);

  const lockAppNow = useCallback(() => {
    if (account?.appLockEnabled) {
      setIsAppLocked(true);
    }
  }, [account?.appLockEnabled]);

  return {
    user,
    authReady,
    account,
    accountLoaded,
    cloudShowPresets,
    cloudClientPresets,
    cloudSyncing,
    lastSyncedAt,
    isAppLocked,
    lockscreenSupported,
    authError,
    authBusy,
    clearAuthError: () => setAuthError(''),
    signInWithGoogle,
    signInWithEmail,
    signUpWithEmail,
    sendPasswordReset,
    resendAuthVerificationEmail,
    refreshAuthUser,
    signOutAccount,
    saveShowPresetToCloud,
    deleteShowPresetFromCloud,
    saveClientPresetToCloud,
    deleteClientPresetFromCloud,
    syncPreferencesToCloud,
    publishSharedPreset,
    fetchSharedPresetByCode,
    setConsoleLockPassword,
    disableConsoleLockPassword,
    toggleNativeLockscreen,
    unlockWithPassword,
    unlockWithDeviceLockscreen,
    lockAppNow,
  };
}
