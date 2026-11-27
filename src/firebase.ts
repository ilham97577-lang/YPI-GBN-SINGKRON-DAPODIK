import { initializeApp } from 'firebase/app';
import {
  browserLocalPersistence,
  browserPopupRedirectResolver,
  browserSessionPersistence,
  getAuth,
  GoogleAuthProvider,
  indexedDBLocalPersistence,
  initializeAuth,
  inMemoryPersistence,
  type Auth,
} from 'firebase/auth';
import {
  doc,
  enableNetwork,
  getDocFromServer,
  getFirestore,
  initializeFirestore,
  type Firestore,
} from 'firebase/firestore';
import firebaseConfig from '../firebase-applet-config.json';

export const app = initializeApp(firebaseConfig);

function createFirestoreInstance(): Firestore {
  const isNonHttpProtocol =
    typeof window !== 'undefined' && !/^https?:$/i.test(window.location?.protocol || '');
  const settings = isNonHttpProtocol
    ? { experimentalForceLongPolling: true }
    : { experimentalAutoDetectLongPolling: true };
  try {
    return initializeFirestore(app, settings, firebaseConfig.firestoreDatabaseId);
  } catch {
    return getFirestore(app, firebaseConfig.firestoreDatabaseId);
  }
}

function createAuthInstance(): Auth {
  try {
    return initializeAuth(app, {
      persistence: [
        indexedDBLocalPersistence,
        browserLocalPersistence,
        browserSessionPersistence,
        inMemoryPersistence,
      ],
      popupRedirectResolver: browserPopupRedirectResolver,
    });
  } catch {
    return getAuth(app);
  }
}

export const db: Firestore = createFirestoreInstance();
export const auth: Auth = createAuthInstance();
try {
  auth.languageCode = 'id';
} catch {
  // Ignore if auth instance restricts setting languageCode
}

export const googleProvider = new GoogleAuthProvider();
googleProvider.addScope('email');
googleProvider.addScope('profile');
googleProvider.setCustomParameters({ prompt: 'select_account' });

export function getFirebaseUserEmail(
  user: { email?: string | null; providerData?: Array<{ email?: string | null } | null> } | null | undefined
): string {
  if (!user) return '';
  const raw = user.email || user.providerData?.find((p) => Boolean(p?.email))?.email || '';
  return String(raw).trim().toLowerCase();
}

export function translateGoogleAuthError(
  err: unknown,
  officialOrigin = 'https://bamboo-temple-hw2pc.web.app'
): { message: string; suggestRedirect: boolean; suggestExternalOrigin: boolean } {
  const code =
    typeof err === 'object' && err !== null && 'code' in err
      ? String((err as { code?: unknown }).code || '')
      : '';
  const msg = err instanceof Error ? err.message : String(err || 'Gagal masuk dengan akun Google.');
  const host = typeof window !== 'undefined' ? window.location.hostname : '';

  if (code === 'auth/popup-blocked' || msg.includes('popup-blocked')) {
    return {
      message:
        'Popup login Google diblokir peramban. Izinkan pop-up untuk situs ini atau ketuk "Login Mode Redirect (HP/Tablet)" di bawah.',
      suggestRedirect: true,
      suggestExternalOrigin: false,
    };
  }
  if (
    code === 'auth/popup-closed-by-user' ||
    code === 'auth/user-cancelled' ||
    msg.includes('popup-closed-by-user') ||
    msg.includes('user-cancelled')
  ) {
    return {
      message:
        'Jendela login Google ditutup sebelum selesai. Ketuk "Masuk dengan Akun Google" lagi atau gunakan "Login Mode Redirect".',
      suggestRedirect: true,
      suggestExternalOrigin: false,
    };
  }
  if (code === 'auth/cancelled-popup-request' || msg.includes('cancelled-popup-request')) {
    return {
      message: 'Permintaan popup sebelumnya dibatalkan. Ketuk "Masuk dengan Akun Google" satu kali lagi.',
      suggestRedirect: false,
      suggestExternalOrigin: false,
    };
  }
  if (code === 'auth/unauthorized-domain' || msg.includes('unauthorized-domain')) {
    return {
      message: `Domain "${host || 'saat ini'}" belum terdaftar di Firebase Authorized Domains. Buka via domain resmi (${officialOrigin}) agar Login Google berjalan normal.`,
      suggestRedirect: false,
      suggestExternalOrigin: true,
    };
  }
  if (code === 'auth/operation-not-allowed' || msg.includes('operation-not-allowed')) {
    return {
      message: 'Provider Google Sign-In belum aktif di Firebase Authentication > Sign-in method.',
      suggestRedirect: false,
      suggestExternalOrigin: false,
    };
  }
  if (
    code === 'auth/operation-not-supported-in-this-environment' ||
    code === 'auth/web-storage-unsupported' ||
    msg.includes('operation-not-supported') ||
    msg.includes('web-storage-unsupported')
  ) {
    return {
      message:
        'Peramban memblokir penyimpanan sesi popup (umum terjadi di mode privat / browser in-app / file lokal). Gunakan "Login Mode Redirect" atau buka lewat Chrome / Safari di alamat HTTPS resmi.',
      suggestRedirect: true,
      suggestExternalOrigin: true,
    };
  }
  if (code === 'auth/network-request-failed' || msg.includes('network-request-failed')) {
    return {
      message: 'Koneksi ke server Google gagal. Periksa jaringan internet lalu coba lagi.',
      suggestRedirect: false,
      suggestExternalOrigin: false,
    };
  }
  if (code === 'auth/too-many-requests' || msg.includes('too-many-requests')) {
    return {
      message: 'Terlalu banyak percobaan login. Tunggu sebentar lalu coba masuk kembali.',
      suggestRedirect: false,
      suggestExternalOrigin: false,
    };
  }
  if (
    code === 'auth/credential-already-in-use' ||
    code === 'auth/account-exists-with-different-credential'
  ) {
    return {
      message: 'Akun Google ini sudah terhubung dengan sesi lain. Klik Keluar lalu coba masuk kembali.',
      suggestRedirect: false,
      suggestExternalOrigin: false,
    };
  }
  return { message: msg, suggestRedirect: true, suggestExternalOrigin: false };
}

export { firebaseConfig, browserPopupRedirectResolver };

export const LEGACY_SMK_CONFIG = {
  projectId: 'polynomial-kaleidoscope-qdrm3',
  appId: '1:596369373344:web:c74c195ea71941e43671c5',
  apiKey: 'AIzaSyDpZsp-ZdsBGlVfgRM3VEaLTWMvbWVbz4c',
  authDomain: 'polynomial-kaleidoscope-qdrm3.firebaseapp.com',
  firestoreDatabaseId: 'ai-studio-edusyncpro-1f3fc309-81ba-4b26-a4f8-6d973f4f5dfe',
  storageBucket: 'polynomial-kaleidoscope-qdrm3.firebasestorage.app',
  messagingSenderId: '596369373344',
};

export enum OperationType {
  CREATE = 'create',
  UPDATE = 'update',
  DELETE = 'delete',
  LIST = 'list',
  GET = 'get',
  WRITE = 'write',
}

export interface FirestoreErrorInfo {
  error: string;
  operationType: OperationType;
  path: string | null;
  authInfo: {
    userId?: string | null;
    email?: string | null;
    emailVerified?: boolean | null;
    isAnonymous?: boolean | null;
    tenantId?: string | null;
    providerInfo?: {
      providerId?: string | null;
      email?: string | null;
    }[];
  };
}

export function buildFirestoreErrorInfo(
  error: unknown,
  operationType: OperationType,
  path: string | null
): FirestoreErrorInfo {
  const user = auth.currentUser;
  return {
    error: error instanceof Error ? error.message : String(error),
    operationType,
    path,
    authInfo: {
      userId: user?.uid ?? null,
      email: user?.email ?? null,
      emailVerified: user?.emailVerified ?? null,
      isAnonymous: user?.isAnonymous ?? null,
      tenantId: user?.tenantId ?? null,
      providerInfo:
        user?.providerData?.map((p) => ({
          providerId: p.providerId,
          email: p.email,
        })) || [],
    },
  };
}

export function handleFirestoreError(
  error: unknown,
  operationType: OperationType,
  path: string | null,
  rethrow = true
): FirestoreErrorInfo {
  const info = buildFirestoreErrorInfo(error, operationType, path);
  const serialized = JSON.stringify(info);
  console.error('Firestore Error:', serialized);
  if (rethrow) {
    throw new Error(serialized);
  }
  return info;
}

export async function testConnection(): Promise<{ ok: boolean; offline: boolean; message?: string }> {
  try {
    await getDocFromServer(doc(db, 'test', 'connection'));
    return { ok: true, offline: false };
  } catch (error) {
    const msg = error instanceof Error ? error.message : String(error);
    const offline = msg.toLowerCase().includes('offline');
    if (offline) {
      console.error('Please check your Firebase configuration.', msg);
    }
    return { ok: !offline, offline, message: msg };
  }
}

export async function reconnectFirestoreNetwork(): Promise<void> {
  try {
    await enableNetwork(db);
  } catch {
    // Ignore transient network recovery errors
  }
}
