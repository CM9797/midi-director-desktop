function bytesToHex(bytes: Uint8Array): string {
  return Array.from(bytes)
    .map((b) => b.toString(16).padStart(2, '0'))
    .join('');
}

function hexToBytes(hex: string): Uint8Array {
  const clean = hex.length % 2 === 0 ? hex : `0${hex}`;
  const out = new Uint8Array(clean.length / 2);
  for (let i = 0; i < out.length; i++) {
    out[i] = parseInt(clean.slice(i * 2, i * 2 + 2), 16);
  }
  return out;
}

function bufferToBase64Url(buf: ArrayBuffer): string {
  const bytes = new Uint8Array(buf);
  let binary = '';
  for (let i = 0; i < bytes.length; i++) {
    binary += String.fromCharCode(bytes[i]);
  }
  return btoa(binary).replace(/\+/g, '-').replace(/\//g, '_').replace(/=+$/, '');
}

function base64UrlToBytes(b64url: string): Uint8Array {
  const pad = '='.repeat((4 - (b64url.length % 4)) % 4);
  const b64 = (b64url + pad).replace(/-/g, '+').replace(/_/g, '/');
  const bin = atob(b64);
  const bytes = new Uint8Array(bin.length);
  for (let i = 0; i < bin.length; i++) {
    bytes[i] = bin.charCodeAt(i);
  }
  return bytes;
}

/**
 * Derive a PBKDF2-SHA256 digest of the console lock password (100,000 iterations).
 */
export async function hashConsolePassword(
  password: string,
  existingSaltHex?: string
): Promise<{ hashHex: string; saltHex: string }> {
  const saltBytes = existingSaltHex
    ? hexToBytes(existingSaltHex)
    : crypto.getRandomValues(new Uint8Array(16));

  const encoder = new TextEncoder();
  const keyMaterial = await crypto.subtle.importKey(
    'raw',
    encoder.encode(password),
    'PBKDF2',
    false,
    ['deriveBits']
  );

  const derivedBits = await crypto.subtle.deriveBits(
    {
      name: 'PBKDF2',
      salt: saltBytes as BufferSource,
      iterations: 100000,
      hash: 'SHA-256',
    },
    keyMaterial,
    256
  );

  return {
    hashHex: bytesToHex(new Uint8Array(derivedBits)),
    saltHex: bytesToHex(saltBytes),
  };
}

export async function verifyConsolePassword(
  candidate: string,
  saltHex: string,
  expectedHashHex: string
): Promise<boolean> {
  if (!candidate || !saltHex || !expectedHashHex) return false;
  const { hashHex } = await hashConsolePassword(candidate, saltHex);
  if (hashHex.length !== expectedHashHex.length) return false;
  let diff = 0;
  for (let i = 0; i < hashHex.length; i++) {
    diff |= hashHex.charCodeAt(i) ^ expectedHashHex.charCodeAt(i);
  }
  return diff === 0;
}

/**
 * Check if the device supports native OS lockscreen verification (iOS Face ID / Touch ID /
 * Passcode, Android Fingerprint / Lockscreen PIN, Windows Hello, macOS Touch ID) via WebAuthn.
 */
export async function isNativeLockscreenAvailable(): Promise<boolean> {
  if (
    typeof window === 'undefined' ||
    !('PublicKeyCredential' in window) ||
    !navigator.credentials
  ) {
    return false;
  }
  try {
    return await PublicKeyCredential.isUserVerifyingPlatformAuthenticatorAvailable();
  } catch {
    return false;
  }
}

/**
 * Enroll the current phone or computer's native OS lockscreen authenticator.
 */
export async function enrollNativeLockscreen(
  uid: string,
  email: string
): Promise<string> {
  if (!('PublicKeyCredential' in window) || !navigator.credentials) {
    throw new Error('Native device lockscreen verification is not supported on this browser.');
  }

  const challenge = crypto.getRandomValues(new Uint8Array(32));
  const userIdBytes = new TextEncoder().encode(uid.slice(0, 64));

  const credential = (await navigator.credentials.create({
    publicKey: {
      challenge,
      rp: {
        name: 'MIDI Director',
        id: window.location.hostname,
      },
      user: {
        id: userIdBytes,
        name: email,
        displayName: email,
      },
      pubKeyCredParams: [
        { alg: -7, type: 'public-key' },
        { alg: -257, type: 'public-key' },
      ],
      authenticatorSelection: {
        authenticatorAttachment: 'platform',
        userVerification: 'required',
        residentKey: 'preferred',
      },
      timeout: 60000,
    },
  })) as PublicKeyCredential | null;

  if (!credential || !credential.rawId) {
    throw new Error('Device lockscreen enrollment was canceled.');
  }

  return bufferToBase64Url(credential.rawId);
}

/**
 * Prompt the phone or computer's native OS lockscreen (Face ID / Fingerprint / Device PIN)
 * to unlock MIDI Director.
 */
export async function verifyNativeLockscreen(credentialId?: string): Promise<boolean> {
  if (!('PublicKeyCredential' in window) || !navigator.credentials) {
    throw new Error('Native device lockscreen verification is unavailable on this browser.');
  }

  const challenge = crypto.getRandomValues(new Uint8Array(32));
  const allowCredentials: PublicKeyCredentialDescriptor[] | undefined = credentialId
    ? [
        {
          id: base64UrlToBytes(credentialId) as BufferSource,
          type: 'public-key',
          transports: ['internal'],
        },
      ]
    : undefined;

  const assertion = await navigator.credentials.get({
    publicKey: {
      challenge,
      rpId: window.location.hostname,
      allowCredentials,
      userVerification: 'required',
      timeout: 60000,
    },
  });

  return Boolean(assertion);
}
