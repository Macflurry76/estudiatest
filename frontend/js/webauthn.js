import { api } from './api.js';

function base64urlToBuffer(b64url) {
  const pad = '='.repeat((4 - (b64url.length % 4)) % 4);
  const b64 = (b64url + pad).replace(/-/g, '+').replace(/_/g, '/');
  const raw = atob(b64);
  const arr = new Uint8Array(raw.length);
  for (let i = 0; i < raw.length; i++) arr[i] = raw.charCodeAt(i);
  return arr.buffer;
}

function bufferToBase64url(buf) {
  const bytes = new Uint8Array(buf);
  let binary = '';
  for (let i = 0; i < bytes.byteLength; i++) {
    binary += String.fromCharCode(bytes[i]);
  }
  return btoa(binary).replace(/\+/g, '-').replace(/\//g, '_').replace(/=+$/g, '');
}

export function detectDeviceLabel() {
  const ua = navigator.userAgent || '';
  if (/iPhone/i.test(ua)) return 'iPhone (Face ID / Touch ID)';
  if (/iPad/i.test(ua) || (/Macintosh/i.test(ua) && navigator.maxTouchPoints > 1)) return 'iPad (Face ID / Touch ID)';
  if (/Android/i.test(ua)) return 'Móvil / Tablet Android (Huella)';
  if (/Macintosh/i.test(ua)) return 'Mac (Touch ID)';
  if (/Windows/i.test(ua)) return 'Windows (Windows Hello)';
  return 'Dispositivo biométrico';
}

export async function getBiometricSupport() {
  const secure = Boolean(window.isSecureContext);
  const supported = Boolean(window.PublicKeyCredential && navigator.credentials);
  let platformAvailable = false;
  if (secure && supported && typeof window.PublicKeyCredential.isUserVerifyingPlatformAuthenticatorAvailable === 'function') {
    try {
      platformAvailable = await window.PublicKeyCredential.isUserVerifyingPlatformAuthenticatorAvailable();
    } catch {
      platformAvailable = false;
    }
  }
  return { secure, supported, platformAvailable };
}

export async function registerBiometricPasskey(deviceName) {
  const { secure, supported } = await getBiometricSupport();
  if (!secure) {
    throw new Error('Face ID y huella requieren abrir la app mediante HTTPS (por ejemplo, Proxy Inverso de Synology con *.synology.me o Tailscale).');
  }
  if (!supported) {
    throw new Error('Este navegador no soporta autenticación biométrica (WebAuthn).');
  }

  const { challenge_id, options } = await api.webauthnRegisterOptions();

  const publicKey = {
    ...options,
    challenge: base64urlToBuffer(options.challenge),
    user: {
      ...options.user,
      id: base64urlToBuffer(options.user.id),
    },
    excludeCredentials: (options.excludeCredentials || []).map((c) => ({
      ...c,
      id: base64urlToBuffer(c.id),
    })),
  };

  const cred = await navigator.credentials.create({ publicKey });
  if (!cred) {
    throw new Error('Registro biométrico cancelado.');
  }

  const credentialJson = {
    id: cred.id,
    rawId: bufferToBase64url(cred.rawId),
    type: cred.type,
    response: {
      attestationObject: bufferToBase64url(cred.response.attestationObject),
      clientDataJSON: bufferToBase64url(cred.response.clientDataJSON),
    },
  };

  return api.webauthnRegisterVerify({
    challenge_id,
    credential: credentialJson,
    device_name: deviceName || detectDeviceLabel(),
  });
}

export async function loginWithBiometricPasskey() {
  const { secure, supported } = await getBiometricSupport();
  if (!secure || !supported) {
    throw new Error('La autenticación biométrica requiere HTTPS y un navegador compatible.');
  }

  const { challenge_id, options } = await api.webauthnLoginOptions();

  const publicKey = {
    ...options,
    challenge: base64urlToBuffer(options.challenge),
    allowCredentials: (options.allowCredentials || []).map((c) => ({
      ...c,
      id: base64urlToBuffer(c.id),
    })),
  };

  const assertion = await navigator.credentials.get({ publicKey });
  if (!assertion) {
    throw new Error('Autenticación biométrica cancelada.');
  }

  const credentialJson = {
    id: assertion.id,
    rawId: bufferToBase64url(assertion.rawId),
    type: assertion.type,
    response: {
      authenticatorData: bufferToBase64url(assertion.response.authenticatorData),
      clientDataJSON: bufferToBase64url(assertion.response.clientDataJSON),
      signature: bufferToBase64url(assertion.response.signature),
      userHandle: assertion.response.userHandle ? bufferToBase64url(assertion.response.userHandle) : null,
    },
  };

  return api.webauthnLoginVerify({
    challenge_id,
    credential: credentialJson,
  });
}
