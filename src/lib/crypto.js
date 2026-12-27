const encoder = new TextEncoder();
const decoder = new TextDecoder();

function toHex(bytes) {
  return Array.from(bytes, (b) => b.toString(16).padStart(2, '0')).join('');
}

function fromHex(hex) {
  const clean = hex.length % 2 === 0 ? hex : `0${hex}`;
  const out = new Uint8Array(clean.length / 2);
  for (let i = 0; i < out.length; i++) {
    out[i] = parseInt(clean.slice(i * 2, i * 2 + 2), 16);
  }
  return out;
}

export function generateRandomSecret(byteLength = 24) {
  const bytes = new Uint8Array(byteLength);
  crypto.getRandomValues(bytes);
  return toHex(bytes);
}

// Perbandingan waktu konstan (constant-time) untuk validasi header X-Telegram-Bot-Api-Secret-Token
export function timingSafeEqualStr(a, b) {
  if (typeof a !== 'string' || typeof b !== 'string') return false;
  const aBytes = encoder.encode(a);
  const bBytes = encoder.encode(b);
  if (aBytes.length !== bBytes.length) return false;
  let diff = 0;
  for (let i = 0; i < aBytes.length; i++) {
    diff |= aBytes[i] ^ bBytes[i];
  }
  return diff === 0;
}

// Derivasi secret webhook deterministik untuk Bot Induk dari MOTHER_BOT_TOKEN
export async function deriveMotherWebhookSecret(motherToken) {
  const digest = await crypto.subtle.digest(
    'SHA-256',
    encoder.encode(`mother-wh:${motherToken}`)
  );
  return toHex(new Uint8Array(digest).slice(0, 24));
}

async function importAesKey(secretPhrase) {
  const keyMaterial = await crypto.subtle.digest(
    'SHA-256',
    encoder.encode(secretPhrase)
  );
  return crypto.subtle.importKey(
    'raw',
    keyMaterial,
    { name: 'AES-GCM' },
    false,
    ['encrypt', 'decrypt']
  );
}

// Enkripsi token Bot Anak sebelum disimpan ke D1 (AES-256-GCM bila ENCRYPTION_KEY diset)
export async function encryptBotToken(plainToken, encryptionKey) {
  if (!encryptionKey || !String(encryptionKey).trim()) {
    return `plain:${plainToken}`;
  }
  const key = await importAesKey(String(encryptionKey));
  const iv = new Uint8Array(12);
  crypto.getRandomValues(iv);
  const cipherBuf = await crypto.subtle.encrypt(
    { name: 'AES-GCM', iv },
    key,
    encoder.encode(plainToken)
  );
  return `gcm:${toHex(iv)}:${toHex(new Uint8Array(cipherBuf))}`;
}

export async function decryptBotToken(storedValue, encryptionKey) {
  if (!storedValue) return null;
  if (storedValue.startsWith('plain:')) {
    return storedValue.slice('plain:'.length);
  }
  if (storedValue.startsWith('gcm:')) {
    if (!encryptionKey || !String(encryptionKey).trim()) {
      throw new Error('ENCRYPTION_KEY diperlukan untuk mendekripsi token bot.');
    }
    const [, ivHex, dataHex] = storedValue.split(':');
    const key = await importAesKey(String(encryptionKey));
    const plainBuf = await crypto.subtle.decrypt(
      { name: 'AES-GCM', iv: fromHex(ivHex) },
      key,
      fromHex(dataHex)
    );
    return decoder.decode(plainBuf);
  }
  return storedValue;
}
