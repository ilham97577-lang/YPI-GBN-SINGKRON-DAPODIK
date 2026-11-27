import { deleteDoc, doc, getDoc, serverTimestamp, setDoc, updateDoc } from 'firebase/firestore';
import { db, handleFirestoreError, OperationType } from '../firebase';
import { clampInt, clampStr, type DapodikSecret, type UnitCode } from '../types';

export const DAPODIK_PBKDF2_ITERATIONS = 150000;

export function isWebCryptoAvailable(): boolean {
  return (
    typeof window !== 'undefined' &&
    Boolean(window.crypto?.subtle) &&
    typeof window.crypto.getRandomValues === 'function'
  );
}

function bytesToBase64(bytes: Uint8Array): string {
  let binary = '';
  for (let i = 0; i < bytes.length; i++) {
    binary += String.fromCharCode(bytes[i]);
  }
  return btoa(binary);
}

function base64ToBytes(b64: string): Uint8Array {
  const binary = atob(String(b64 || '').trim());
  const bytes = new Uint8Array(binary.length);
  for (let i = 0; i < binary.length; i++) {
    bytes[i] = binary.charCodeAt(i);
  }
  return bytes;
}

function toArrayBuffer(bytes: Uint8Array): ArrayBuffer {
  const copy = new Uint8Array(bytes.byteLength);
  copy.set(bytes);
  return copy.buffer;
}

export function validateWebServiceUrl(rawUrl: string): string {
  const trimmed = String(rawUrl || '').trim();
  if (!trimmed) {
    throw new Error('URL Web Service Dapodik wajib diisi.');
  }
  if (trimmed.length > 400) {
    throw new Error('URL Web Service maksimal 400 karakter.');
  }
  let parsed: URL;
  try {
    parsed = new URL(trimmed);
  } catch {
    throw new Error('Format URL Web Service tidak valid (contoh: https://dapodik.sekolah.sch.id atau http://localhost:5774).');
  }
  if (parsed.protocol !== 'http:' && parsed.protocol !== 'https:') {
    throw new Error('URL Web Service hanya boleh menggunakan protokol http:// atau https://.');
  }
  return parsed.toString().replace(/\/+$/, '');
}

export function maskWebServiceUrl(rawUrl: string): string {
  const trimmed = String(rawUrl || '').trim();
  if (!trimmed) return '';
  try {
    const parsed = new URL(trimmed);
    const host = parsed.hostname || '';
    const port = parsed.port ? `:${parsed.port}` : '';
    const hostParts = host.split('.');
    const maskedHost =
      hostParts.length >= 2 && !/^\d+\.\d+\.\d+\.\d+$/.test(host)
        ? `${hostParts[0].slice(0, 3)}***${hostParts.length > 2 ? `.${hostParts.slice(-2).join('.')}` : `.${hostParts[hostParts.length - 1]}`}`
        : host === 'localhost' || host === '127.0.0.1'
        ? host
        : `${host.slice(0, 6)}***`;
    return clampStr(`${parsed.protocol}//${maskedHost}${port}`, 120);
  } catch {
    return clampStr(`${trimmed.slice(0, 14)}***`, 120);
  }
}

export function maskApiToken(rawToken: string): string {
  const clean = String(rawToken || '').trim();
  if (!clean) return '';
  if (clean.length <= 6) return `${clean.slice(0, 2)}••••`;
  return clampStr(`${clean.slice(0, 4)}••••${clean.slice(-3)}`, 24);
}

async function deriveAesKeyFromPassphrase(
  passphrase: string,
  salt: Uint8Array,
  iterations: number
): Promise<CryptoKey> {
  if (!isWebCryptoAvailable()) {
    throw new Error('Fitur enkripsi browser (Web Crypto API) tidak tersedia pada peramban ini. Gunakan HTTPS atau peramban modern.');
  }
  const encoder = new TextEncoder();
  const keyMaterial = await window.crypto.subtle.importKey(
    'raw',
    toArrayBuffer(encoder.encode(passphrase)),
    'PBKDF2',
    false,
    ['deriveKey']
  );
  return window.crypto.subtle.deriveKey(
    {
      name: 'PBKDF2',
      salt: toArrayBuffer(salt),
      iterations,
      hash: 'SHA-256',
    },
    keyMaterial,
    { name: 'AES-GCM', length: 256 },
    false,
    ['encrypt', 'decrypt']
  );
}

export interface EncryptedDapodikPayload {
  alg: 'AES-256-GCM';
  kdf: 'PBKDF2-SHA256';
  iterations: number;
  salt: string;
  urlIv: string;
  encryptedUrl: string;
  tokenIv: string;
  encryptedToken: string;
  urlHint: string;
  tokenPrefix: string;
}

export async function encryptDapodikCredentials(params: {
  webServiceUrl: string;
  apiToken: string;
  passphrase: string;
}): Promise<EncryptedDapodikPayload> {
  const cleanUrl = validateWebServiceUrl(params.webServiceUrl);
  const cleanToken = String(params.apiToken || '').trim();
  const cleanPassphrase = String(params.passphrase || '');

  if (cleanToken.length < 4 || cleanToken.length > 400) {
    throw new Error('API Token Dapodik wajib diisi (4 s.d. 400 karakter).');
  }
  if (cleanPassphrase.length < 6) {
    throw new Error('Sandi enkripsi kredensial minimal 6 karakter.');
  }

  const salt = window.crypto.getRandomValues(new Uint8Array(16));
  const urlIv = window.crypto.getRandomValues(new Uint8Array(12));
  const tokenIv = window.crypto.getRandomValues(new Uint8Array(12));
  const iterations = clampInt(DAPODIK_PBKDF2_ITERATIONS, 100000, 1000000);

  const key = await deriveAesKeyFromPassphrase(cleanPassphrase, salt, iterations);
  const encoder = new TextEncoder();

  const [urlCipherBuf, tokenCipherBuf] = await Promise.all([
    window.crypto.subtle.encrypt(
      { name: 'AES-GCM', iv: toArrayBuffer(urlIv) },
      key,
      toArrayBuffer(encoder.encode(cleanUrl))
    ),
    window.crypto.subtle.encrypt(
      { name: 'AES-GCM', iv: toArrayBuffer(tokenIv) },
      key,
      toArrayBuffer(encoder.encode(cleanToken))
    ),
  ]);

  const encryptedUrl = bytesToBase64(new Uint8Array(urlCipherBuf));
  const encryptedToken = bytesToBase64(new Uint8Array(tokenCipherBuf));
  if (encryptedUrl.length > 1000 || encryptedToken.length > 1000) {
    throw new Error('Ukuran kredensial terenkripsi melebihi batas penyimpanan aman.');
  }

  return {
    alg: 'AES-256-GCM',
    kdf: 'PBKDF2-SHA256',
    iterations,
    salt: bytesToBase64(salt),
    urlIv: bytesToBase64(urlIv),
    encryptedUrl,
    tokenIv: bytesToBase64(tokenIv),
    encryptedToken,
    urlHint: maskWebServiceUrl(cleanUrl),
    tokenPrefix: maskApiToken(cleanToken),
  };
}

export async function decryptDapodikCredentials(
  secret: Pick<
    DapodikSecret,
    'alg' | 'kdf' | 'iterations' | 'salt' | 'urlIv' | 'encryptedUrl' | 'tokenIv' | 'encryptedToken'
  >,
  passphrase: string
): Promise<{ webServiceUrl: string; apiToken: string }> {
  const cleanPass = String(passphrase || '');
  if (cleanPass.length < 1) {
    throw new Error('Masukkan sandi enkripsi untuk membuka kredensial Dapodik.');
  }
  if (secret.alg !== 'AES-256-GCM' || secret.kdf !== 'PBKDF2-SHA256') {
    throw new Error('Format enkripsi kredensial tidak dikenali.');
  }

  const salt = base64ToBytes(secret.salt);
  const urlIv = base64ToBytes(secret.urlIv);
  const tokenIv = base64ToBytes(secret.tokenIv);
  const encryptedUrlBytes = base64ToBytes(secret.encryptedUrl);
  const encryptedTokenBytes = base64ToBytes(secret.encryptedToken);
  const iterations = clampInt(secret.iterations || DAPODIK_PBKDF2_ITERATIONS, 100000, 1000000);

  const key = await deriveAesKeyFromPassphrase(cleanPass, salt, iterations);
  const decoder = new TextDecoder();

  try {
    const [urlPlainBuf, tokenPlainBuf] = await Promise.all([
      window.crypto.subtle.decrypt(
        { name: 'AES-GCM', iv: toArrayBuffer(urlIv) },
        key,
        toArrayBuffer(encryptedUrlBytes)
      ),
      window.crypto.subtle.decrypt(
        { name: 'AES-GCM', iv: toArrayBuffer(tokenIv) },
        key,
        toArrayBuffer(encryptedTokenBytes)
      ),
    ]);
    return {
      webServiceUrl: decoder.decode(urlPlainBuf),
      apiToken: decoder.decode(tokenPlainBuf),
    };
  } catch {
    throw new Error('Sandi enkripsi salah atau kredensial terenkripsi tidak dapat didekripsi.');
  }
}

export async function saveEncryptedDapodikSecret(params: {
  unit: UnitCode;
  webServiceUrl: string;
  apiToken: string;
  npsn: string;
  semesterId: string;
  passphrase: string;
  actorId: string;
}): Promise<EncryptedDapodikPayload> {
  const encrypted = await encryptDapodikCredentials({
    webServiceUrl: params.webServiceUrl,
    apiToken: params.apiToken,
    passphrase: params.passphrase,
  });

  const cleanActor = clampStr(params.actorId || 'system', 128);
  const cleanNpsn = clampStr(params.npsn.replace(/\D/g, ''), 16);
  const cleanSemester = clampStr(params.semesterId.replace(/\D/g, '') || '20261', 16);
  const secretRef = doc(db, 'dapodik_secrets', params.unit);

  try {
    const existingSnap = await getDoc(secretRef);
    const mutableFields = {
      alg: encrypted.alg,
      kdf: encrypted.kdf,
      iterations: encrypted.iterations,
      salt: encrypted.salt,
      urlIv: encrypted.urlIv,
      encryptedUrl: encrypted.encryptedUrl,
      tokenIv: encrypted.tokenIv,
      encryptedToken: encrypted.encryptedToken,
      urlHint: encrypted.urlHint,
      tokenPrefix: encrypted.tokenPrefix,
      npsn: cleanNpsn,
      semesterId: cleanSemester,
      configured: true,
      updatedBy: cleanActor,
      updatedAt: serverTimestamp(),
    };

    if (existingSnap.exists()) {
      await updateDoc(secretRef, mutableFields);
    } else {
      await setDoc(secretRef, {
        unit: params.unit,
        ...mutableFields,
        createdBy: cleanActor,
        createdAt: serverTimestamp(),
      });
    }
  } catch (err) {
    handleFirestoreError(err, OperationType.WRITE, `dapodik_secrets/${params.unit}`);
  }

  return encrypted;
}

export async function deleteEncryptedDapodikSecret(unit: UnitCode): Promise<void> {
  try {
    await deleteDoc(doc(db, 'dapodik_secrets', unit));
  } catch (err) {
    handleFirestoreError(err, OperationType.DELETE, `dapodik_secrets/${unit}`);
  }
}
