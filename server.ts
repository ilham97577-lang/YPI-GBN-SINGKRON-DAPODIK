import express from 'express';
import type { NextFunction, Request, Response } from 'express';
import crypto from 'node:crypto';
import fs from 'node:fs';
import dns from 'node:dns/promises';
import net from 'node:net';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { getApp, getApps, initializeApp } from 'firebase-admin/app';
import { getAuth } from 'firebase-admin/auth';

const __dirname = path.dirname(fileURLToPath(import.meta.url));
const PORT = Number(process.env.PORT || 3000);
const IS_PROD = process.env.NODE_ENV === 'production';

const firebaseConfigPath = path.join(__dirname, 'firebase-applet-config.json');
const firebaseConfig = JSON.parse(fs.readFileSync(firebaseConfigPath, 'utf8')) as {
  projectId: string;
  firestoreDatabaseId?: string;
};

const adminApp = getApps().length
  ? getApp()
  : initializeApp({
      projectId: firebaseConfig.projectId,
    });
const adminAuth = getAuth(adminApp);

const BOOTSTRAP_SUPER_ADMIN_EMAILS = new Set([
  'ernilcellstore@gmail.com',
  'ilham.97577@admin.smk.belajar.id',
  'ilhampholeank@gmail.com',
]);

type StaffRole =
  | 'SUPER_ADMIN'
  | 'ADMIN_SMKS'
  | 'ADMIN_SMKS_UNIT'
  | 'ADMIN_SMPS'
  | 'ADMIN_SDS'
  | 'OPERATOR_SMKS'
  | 'OPERATOR_SMPS'
  | 'OPERATOR_SDS';

type UnitCode = 'SMKS' | 'SMPS' | 'SDS';

interface VerifiedStaff {
  uid: string;
  email: string;
  role: StaffRole;
  unit: 'ALL' | UnitCode;
  isGlobal: boolean;
}

interface VerifiedSuperAdmin extends VerifiedStaff {
  role: 'SUPER_ADMIN';
}

interface MediaMetaItem {
  storedName: string;
  originalName: string;
  mimeType: 'image/jpeg' | 'image/png' | 'image/webp';
  size: number;
  unit: UnitCode;
  url: string;
  uploadedBy: string;
  uploadedAt: string;
}

const VALID_UNITS = new Set<UnitCode>(['SMKS', 'SMPS', 'SDS']);
const VALID_STAFF_ROLES = new Set<StaffRole>([
  'SUPER_ADMIN',
  'ADMIN_SMKS',
  'ADMIN_SMKS_UNIT',
  'ADMIN_SMPS',
  'ADMIN_SDS',
  'OPERATOR_SMKS',
  'OPERATOR_SMPS',
  'OPERATOR_SDS',
]);
const MEDIA_ROOT = path.join(__dirname, 'uploads', 'question-media');
const MAX_MEDIA_BYTES = 5 * 1024 * 1024;

interface AuditEntry {
  timestamp: string;
  actor: string;
  action: string;
  detail: string;
  statusCode: number;
  ip: string;
}

const serverAuditRing: AuditEntry[] = [];

function recordServerAudit(entry: AuditEntry): void {
  serverAuditRing.push(entry);
  if (serverAuditRing.length > 200) {
    serverAuditRing.shift();
  }
}

function toEmailDocId(email: string): string {
  return String(email || '')
    .trim()
    .toLowerCase()
    .replace(/[^a-z0-9]/g, '_')
    .slice(0, 128);
}

function clampAuditStr(val: unknown, max: number): string {
  return String(val ?? '')
    .replace(/[\r\n\t]+/g, ' ')
    .trim()
    .slice(0, max);
}

async function verifyStaffBearer(req: Request): Promise<VerifiedStaff | null> {
  const authHeader = req.headers.authorization || '';
  const match = /^Bearer\s+([A-Za-z0-9\-_.]+)$/.exec(authHeader.trim());
  if (!match) return null;
  const idToken = match[1];
  try {
    const decoded = await adminAuth.verifyIdToken(idToken);
    const email = String(decoded.email || '')
      .trim()
      .toLowerCase();
    if (!email || decoded.email_verified !== true) {
      return null;
    }
    if (BOOTSTRAP_SUPER_ADMIN_EMAILS.has(email)) {
      return { uid: decoded.uid, email, role: 'SUPER_ADMIN', unit: 'ALL', isGlobal: true };
    }
    const dbId = encodeURIComponent(firebaseConfig.firestoreDatabaseId || '(default)');
    const docId = encodeURIComponent(toEmailDocId(email));
    const url = `https://firestore.googleapis.com/v1/projects/${encodeURIComponent(
      firebaseConfig.projectId
    )}/databases/${dbId}/documents/staff_accounts/${docId}`;
    const resp = await fetch(url, {
      method: 'GET',
      headers: {
        Authorization: `Bearer ${idToken}`,
      },
    });
    if (!resp.ok) return null;
    const docJson = (await resp.json()) as {
      fields?: {
        active?: { booleanValue?: boolean };
        role?: { stringValue?: string };
        unit?: { stringValue?: string };
        email?: { stringValue?: string };
      };
    };
    const isActive = docJson.fields?.active?.booleanValue === true;
    const roleVal = (docJson.fields?.role?.stringValue || '') as StaffRole;
    const unitVal = (docJson.fields?.unit?.stringValue || '') as 'ALL' | UnitCode;
    const docEmail = (docJson.fields?.email?.stringValue || '').trim().toLowerCase();
    if (!isActive || !VALID_STAFF_ROLES.has(roleVal)) return null;
    if (docEmail && docEmail !== email) return null;
    if (roleVal === 'SUPER_ADMIN') {
      return { uid: decoded.uid, email, role: 'SUPER_ADMIN', unit: 'ALL', isGlobal: true };
    }
    if (!VALID_UNITS.has(unitVal as UnitCode)) return null;
    return {
      uid: decoded.uid,
      email,
      role: roleVal,
      unit: unitVal,
      isGlobal: false,
    };
  } catch {
    return null;
  }
}

function extractBearerIdToken(req: Request): string {
  const authHeader = req.headers.authorization || '';
  const match = /^Bearer\s+([A-Za-z0-9\-_.]+)$/.exec(authHeader.trim());
  return match ? match[1] : '';
}

async function fetchDapodikApiKeyMetaWithCallerToken(
  keyId: string,
  idToken: string
): Promise<{ unit: UnitCode; keyHash: string; keyPrefix: string; active: boolean } | null> {
  if (!/^[a-zA-Z0-9_-]{4,128}$/.test(keyId) || !idToken) return null;
  try {
    const dbId = encodeURIComponent(firebaseConfig.firestoreDatabaseId || '(default)');
    const url = `https://firestore.googleapis.com/v1/projects/${encodeURIComponent(
      firebaseConfig.projectId
    )}/databases/${dbId}/documents/dapodik_api_keys/${encodeURIComponent(keyId)}`;
    const resp = await fetch(url, {
      method: 'GET',
      headers: {
        Authorization: `Bearer ${idToken}`,
      },
    });
    if (!resp.ok) return null;
    const docJson = (await resp.json()) as {
      fields?: {
        unit?: { stringValue?: string };
        keyHash?: { stringValue?: string };
        keyPrefix?: { stringValue?: string };
        active?: { booleanValue?: boolean };
      };
    };
    const unitVal = String(docJson.fields?.unit?.stringValue || '').toUpperCase() as UnitCode;
    const keyHash = String(docJson.fields?.keyHash?.stringValue || '').toLowerCase();
    const keyPrefix = String(docJson.fields?.keyPrefix?.stringValue || '');
    const active = docJson.fields?.active?.booleanValue === true;
    if (!VALID_UNITS.has(unitVal) || !/^[a-f0-9]{64}$/.test(keyHash)) return null;
    return { unit: unitVal, keyHash, keyPrefix, active };
  } catch {
    return null;
  }
}

async function verifySuperAdminBearer(req: Request): Promise<VerifiedSuperAdmin | null> {
  const staff = await verifyStaffBearer(req);
  if (!staff || staff.role !== 'SUPER_ADMIN') return null;
  return staff as VerifiedSuperAdmin;
}

function canStaffAccessUnit(staff: VerifiedStaff, unit: UnitCode): boolean {
  return staff.isGlobal || staff.unit === unit;
}

function detectImageSignature(
  buf: Buffer
): { ext: '.jpg' | '.png' | '.webp'; mimeType: 'image/jpeg' | 'image/png' | 'image/webp' } | null {
  if (buf.length >= 3 && buf[0] === 0xff && buf[1] === 0xd8 && buf[2] === 0xff) {
    return { ext: '.jpg', mimeType: 'image/jpeg' };
  }
  if (
    buf.length >= 8 &&
    buf[0] === 0x89 &&
    buf[1] === 0x50 &&
    buf[2] === 0x4e &&
    buf[3] === 0x47 &&
    buf[4] === 0x0d &&
    buf[5] === 0x0a &&
    buf[6] === 0x1a &&
    buf[7] === 0x0a
  ) {
    return { ext: '.png', mimeType: 'image/png' };
  }
  if (
    buf.length >= 12 &&
    buf.subarray(0, 4).toString('ascii') === 'RIFF' &&
    buf.subarray(8, 12).toString('ascii') === 'WEBP'
  ) {
    return { ext: '.webp', mimeType: 'image/webp' };
  }
  return null;
}

function getMimeByFilename(filename: string): 'image/jpeg' | 'image/png' | 'image/webp' | null {
  const lower = filename.toLowerCase();
  if (lower.endsWith('.jpg') || lower.endsWith('.jpeg')) return 'image/jpeg';
  if (lower.endsWith('.png')) return 'image/png';
  if (lower.endsWith('.webp')) return 'image/webp';
  return null;
}

function ensureUnitMediaDir(unit: UnitCode): string {
  const dir = path.resolve(MEDIA_ROOT, unit);
  fs.mkdirSync(dir, { recursive: true });
  return dir;
}

function readUnitMediaMeta(unit: UnitCode): MediaMetaItem[] {
  const dir = ensureUnitMediaDir(unit);
  const metaPath = path.join(dir, '.meta.json');
  const existingOnDisk = new Set(
    fs
      .readdirSync(dir)
      .filter((f) => f !== '.meta.json' && getMimeByFilename(f) !== null)
  );

  let parsed: MediaMetaItem[] = [];
  if (fs.existsSync(metaPath)) {
    try {
      const raw = JSON.parse(fs.readFileSync(metaPath, 'utf8')) as { items?: MediaMetaItem[] };
      if (Array.isArray(raw?.items)) {
        parsed = raw.items.filter((it) => it && existingOnDisk.has(it.storedName));
      }
    } catch {
      parsed = [];
    }
  }

  const indexedNames = new Set(parsed.map((it) => it.storedName));
  for (const diskFile of existingOnDisk) {
    if (!indexedNames.has(diskFile)) {
      const mimeType = getMimeByFilename(diskFile) || 'image/png';
      const st = fs.statSync(path.join(dir, diskFile));
      parsed.push({
        storedName: diskFile,
        originalName: diskFile,
        mimeType,
        size: st.size,
        unit,
        url: `/media/${unit}/${diskFile}`,
        uploadedBy: 'system',
        uploadedAt: st.mtime.toISOString(),
      });
    }
  }
  return parsed.sort((a, b) => b.uploadedAt.localeCompare(a.uploadedAt));
}

function writeUnitMediaMeta(unit: UnitCode, items: MediaMetaItem[]): void {
  const dir = ensureUnitMediaDir(unit);
  const metaPath = path.join(dir, '.meta.json');
  fs.writeFileSync(metaPath, JSON.stringify({ items }, null, 2), 'utf8');
}

function sanitizeFilenameSegment(rawName: string): string {
  const base = path.basename(String(rawName || 'gambar')).replace(/\.[^.]+$/, '');
  const cleaned = base
    .toLowerCase()
    .replace(/[^a-z0-9_-]+/g, '_')
    .replace(/^_+|_+$/g, '')
    .slice(0, 64);
  return cleaned || 'gambar';
}

function isPrivateOrLoopbackIp(rawIp: string): boolean {
  let ip = String(rawIp || '').trim().toLowerCase();
  if (ip.startsWith('::ffff:')) {
    ip = ip.slice(7);
  }
  const kind = net.isIP(ip);
  if (kind === 4) {
    const parts = ip.split('.').map((p) => Number(p));
    if (parts.length !== 4 || parts.some((n) => !Number.isInteger(n) || n < 0 || n > 255)) return true;
    const [a, b] = parts;
    if (a === 0 || a === 10 || a === 127) return true;
    if (a === 169 && b === 254) return true;
    if (a === 172 && b >= 16 && b <= 31) return true;
    if (a === 192 && b === 168) return true;
    if (a === 100 && b >= 64 && b <= 127) return true;
    if (a >= 224) return true;
    return false;
  }
  if (kind === 6) {
    if (ip === '::' || ip === '::1') return true;
    if (ip.startsWith('fc') || ip.startsWith('fd')) return true;
    if (ip.startsWith('fe8') || ip.startsWith('fe9') || ip.startsWith('fea') || ip.startsWith('feb')) return true;
    if (ip.startsWith('ff')) return true;
    return false;
  }
  return true;
}

async function assertSafeDapodikBaseUrl(rawUrl: string): Promise<URL> {
  const trimmed = String(rawUrl || '').trim().replace(/\/+$/, '');
  if (!trimmed || trimmed.length > 300) {
    throw new Error('URL WebService Dapodik tidak boleh kosong dan maksimal 300 karakter.');
  }
  let parsed: URL;
  try {
    parsed = new URL(trimmed);
  } catch {
    throw new Error('Format URL WebService Dapodik tidak valid. Contoh: https://dapodik-sekolah.domain.sch.id');
  }
  if (parsed.protocol !== 'https:' && parsed.protocol !== 'http:') {
    throw new Error('Protokol URL harus HTTP atau HTTPS.');
  }
  if (parsed.username || parsed.password) {
    throw new Error('URL tidak boleh menyertakan username atau password.');
  }
  const host = parsed.hostname.toLowerCase();
  if (
    !host ||
    host === 'localhost' ||
    host.endsWith('.localhost') ||
    host.endsWith('.local') ||
    host.endsWith('.internal') ||
    host === 'metadata.google.internal'
  ) {
    throw new Error(
      'Alamat lokal/localhost tidak dapat diakses langsung oleh server cloud. Gunakan domain publik / Cloudflare Tunnel / ngrok HTTPS, atau unggah file ekspor Excel/JSON Dapodik.'
    );
  }
  if (net.isIP(host)) {
    if (isPrivateOrLoopbackIp(host)) {
      throw new Error(
        'Alamat IP jaringan lokal (127.0.0.1 / 10.x / 172.16.x / 192.168.x) tidak dapat dijangkau dari server cloud. Gunakan HTTPS Tunnel atau fitur Impor File Excel/JSON Dapodik.'
      );
    }
  } else {
    let resolved: Array<{ address: string }>;
    try {
      resolved = await dns.lookup(host, { all: true });
    } catch {
      throw new Error(`Nama host "${host}" tidak dapat ditemukan (DNS gagal). Periksa kembali URL WebService Dapodik.`);
    }
    if (!resolved.length || resolved.some((entry) => isPrivateOrLoopbackIp(entry.address))) {
      throw new Error(
        'Host WebService Dapodik mengarah ke alamat IP privat atau terlarang. Gunakan tunnel HTTPS publik atau Impor File Excel/JSON Dapodik.'
      );
    }
  }
  return parsed;
}

interface DapodikCloudSession {
  sessionId: string;
  unit: UnitCode;
  keyId: string;
  keyPrefix: string;
  keyHash: string;
  ownerUid: string;
  ownerEmail: string;
  createdAt: number;
  expiresAt: number;
  lastExeSeenAt: number;
  exeInfo?: {
    machineName: string;
    dapoUrl: string;
    npsn: string;
    semesterId: string;
    dapoTokenConfigured: boolean;
  };
  pendingRequest?: {
    requestId: string;
    entities: string[];
    semesterId: string;
    requestedAt: number;
    requestedBy: string;
  } | null;
  latestPush?: {
    pushId: string;
    requestId: string;
    pushedAt: number;
    npsn: string;
    schoolName: string;
    semesterId: string;
    gtk: Array<Record<string, unknown>>;
    siswa: Array<Record<string, unknown>>;
    rombel: Array<Record<string, unknown>>;
    prasarana: Array<Record<string, unknown>>;
    sarana: Array<Record<string, unknown>>;
    warnings: string[];
  } | null;
}

const DAPODIK_CLOUD_SESSION_TTL_MS = 2 * 60 * 60 * 1000;
const DAPODIK_EXE_CONNECTED_WINDOW_MS = 25 * 1000;
const dapodikCloudSessions = new Map<string, DapodikCloudSession>();

function pruneDapodikCloudSessions(): void {
  const now = Date.now();
  for (const [id, sess] of dapodikCloudSessions.entries()) {
    if (sess.expiresAt <= now) {
      dapodikCloudSessions.delete(id);
    }
  }
  if (dapodikCloudSessions.size > 100) {
    const oldest = Array.from(dapodikCloudSessions.values()).sort(
      (a, b) => a.createdAt - b.createdAt
    );
    for (let i = 0; i < oldest.length - 100; i++) {
      dapodikCloudSessions.delete(oldest[i].sessionId);
    }
  }
}

function sha256HexServer(raw: string): string {
  return crypto.createHash('sha256').update(raw, 'utf8').digest('hex');
}

function timingSafeHexEquals(a: string, b: string): boolean {
  if (!/^[a-f0-9]{64}$/i.test(a) || !/^[a-f0-9]{64}$/i.test(b)) return false;
  const bufA = Buffer.from(a.toLowerCase(), 'hex');
  const bufB = Buffer.from(b.toLowerCase(), 'hex');
  return bufA.length === bufB.length && crypto.timingSafeEqual(bufA, bufB);
}

function findCloudSessionByApiKey(rawKey: string): DapodikCloudSession | null {
  pruneDapodikCloudSessions();
  const cleanKey = String(rawKey || '').trim();
  if (cleanKey.length < 12 || cleanKey.length > 256) return null;
  const candidateHash = sha256HexServer(cleanKey);
  let matched: DapodikCloudSession | null = null;
  for (const sess of dapodikCloudSessions.values()) {
    if (timingSafeHexEquals(candidateHash, sess.keyHash)) {
      if (!matched || sess.createdAt > matched.createdAt) {
        matched = sess;
      }
    }
  }
  return matched;
}

function sanitizeDapodikRowArray(raw: unknown, maxRows = 6000): Array<Record<string, unknown>> {
  if (!Array.isArray(raw)) return [];
  const out: Array<Record<string, unknown>> = [];
  for (let i = 0; i < Math.min(raw.length, maxRows); i++) {
    const item = raw[i];
    if (item && typeof item === 'object' && !Array.isArray(item)) {
      out.push(item as Record<string, unknown>);
    }
  }
  return out;
}

async function fetchDapodikEndpoint(
  baseUrl: URL,
  endpointPath: string,
  token: string
): Promise<{ ok: boolean; status: number; rows: Array<Record<string, unknown>>; raw?: Record<string, unknown>; error?: string }> {
  const basePath = baseUrl.pathname.replace(/\/+$/, '');
  const normalizedEndpoint = endpointPath.startsWith('/') ? endpointPath : `/${endpointPath}`;
  const effectivePath =
    basePath && basePath !== '/' && !normalizedEndpoint.toLowerCase().startsWith(basePath.toLowerCase())
      ? `${basePath}${normalizedEndpoint}`
      : normalizedEndpoint;
  const target = new URL(effectivePath, `${baseUrl.origin}/`);
  try {
    const resp = await fetch(target.toString(), {
      method: 'GET',
      redirect: 'manual',
      headers: {
        Authorization: `Bearer ${token}`,
        Accept: 'application/json',
      },
      signal: AbortSignal.timeout(20000),
    });
    if (resp.status >= 300 && resp.status < 400) {
      return { ok: false, status: resp.status, rows: [], error: 'Server Dapodik melakukan pengalihan URL (redirect) yang tidak diizinkan.' };
    }
    const text = await resp.text();
    let json: unknown = null;
    try {
      json = JSON.parse(text);
    } catch {
      return {
        ok: false,
        status: resp.status,
        rows: [],
        error: resp.ok
          ? 'Respons WebService Dapodik bukan JSON yang valid.'
          : `WebService Dapodik mengembalikan HTTP ${resp.status}.`,
      };
    }
    if (!resp.ok) {
      const msg =
        json && typeof json === 'object' && 'message' in json
          ? String((json as { message?: unknown }).message || '')
          : `HTTP ${resp.status}`;
      return { ok: false, status: resp.status, rows: [], error: msg || `HTTP ${resp.status}` };
    }
    if (Array.isArray(json)) {
      return { ok: true, status: resp.status, rows: json.filter((x): x is Record<string, unknown> => Boolean(x && typeof x === 'object')) };
    }
    if (json && typeof json === 'object') {
      const rec = json as Record<string, unknown>;
      if ((rec.success === false || rec.status === false) && rec.message) {
        return { ok: false, status: resp.status, rows: [], error: String(rec.message) };
      }
      const list = Array.isArray(rec.rows)
        ? rec.rows
        : Array.isArray(rec.data)
        ? rec.data
        : [];
      return {
        ok: true,
        status: resp.status,
        rows: list.filter((x): x is Record<string, unknown> => Boolean(x && typeof x === 'object')),
        raw: rec,
      };
    }
    return { ok: true, status: resp.status, rows: [] };
  } catch (err) {
    return {
      ok: false,
      status: 502,
      rows: [],
      error: err instanceof Error ? err.message : 'Koneksi ke WebService Dapodik gagal.',
    };
  }
}

function getStandaloneHtmlPath(): string {
  return path.join(__dirname, 'server-assets', 'portal_tka_standalone.html');
}

function getAllSourceDir(): string {
  return path.join(__dirname, 'server-assets', 'all-source');
}

const ALL_SOURCE_ALLOWED_FILES = new Set([
  'portal_siswa_tka.html',
  'kontrol_ujian_pid_tka.html',
  'panel_guru_tka.html',
  'super_admin_tka.html',
  'yayasan_gbn_tka_semua_tab.html',
]);

function buildForbiddenHtml(): string {
  return `<!doctype html>
<html lang="id">
<head>
  <meta charset="UTF-8" />
  <meta name="viewport" content="width=device-width, initial-scale=1.0" />
  <title>403 Akses Ditolak — Portal Terpadu TKA</title>
  <style>
    body { margin:0; min-height:100vh; display:flex; align-items:center; justify-content:center; font-family:system-ui,-apple-system,Segoe UI,Roboto,sans-serif; background:#0f172a; color:#f8fafc; padding:24px; }
    .card { max-width:460px; width:100%; background:#1e293b; border:1px solid #334155; border-radius:16px; padding:24px; text-align:center; }
    h1 { margin:0 0 8px; font-size:20px; color:#fca5a5; }
    p { margin:0 0 16px; font-size:13px; line-height:1.6; color:#cbd5e1; }
    a { display:inline-block; padding:10px 18px; border-radius:10px; background:#0f766e; color:#fff; text-decoration:none; font-size:13px; font-weight:700; }
  </style>
</head>
<body>
  <div class="card">
    <h1>403 · Akses Ditolak</h1>
    <p>Halaman atau berkas yang diminta dilindungi dan tidak tersedia untuk akses publik maupun peran non-Super Admin.</p>
    <a href="/">Kembali ke Beranda Portal</a>
  </div>
</body>
</html>`;
}

async function startServer() {
  const app = express();
  app.disable('x-powered-by');
  const smallJsonParser = express.json({ limit: '64kb' });
  const mediaJsonParser = express.json({ limit: '10mb' });
  const dapodikPushJsonParser = express.json({ limit: '15mb' });
  app.use((req: Request, res: Response, next: NextFunction) => {
    if (req.path === '/api/media/upload' && req.method === 'POST') {
      mediaJsonParser(req, res, next);
      return;
    }
    if (req.path === '/api/dapodik/cloud-push' && req.method === 'POST') {
      dapodikPushJsonParser(req, res, next);
      return;
    }
    smallJsonParser(req, res, next);
  });

  app.use('/api/dapodik', (req: Request, res: Response, next: NextFunction) => {
    const origin = String(req.headers.origin || '').trim();
    if (
      origin &&
      (/^https:\/\/ais-(dev|pre)-[a-z0-9-]+\.([a-z0-9-]+\.)?run\.app$/i.test(origin) ||
        /^http:\/\/(localhost|127\.0\.0\.1)(:\d+)?$/i.test(origin))
    ) {
      res.setHeader('Access-Control-Allow-Origin', origin);
      res.setHeader('Vary', 'Origin');
      res.setHeader('Access-Control-Allow-Methods', 'GET,POST,DELETE,OPTIONS');
      res.setHeader('Access-Control-Allow-Headers', 'Authorization,Content-Type,X-TKA-API-Key');
    }
    if (req.method === 'OPTIONS') {
      res.status(204).end();
      return;
    }
    next();
  });

  app.get('/api/health', (_req: Request, res: Response) => {
    res.json({ ok: true });
  });

  // Public static serving for validated question/option media (used by unauthenticated student portal & PID)
  const serveMediaHandler = (req: Request, res: Response) => {
    const unitRaw = String(req.params.unit || '').toUpperCase() as UnitCode;
    const filenameRaw = String(req.params.filename || '');
    if (!VALID_UNITS.has(unitRaw) || !/^[a-zA-Z0-9._-]+$/.test(filenameRaw)) {
      res.status(400).json({ error: 'Parameter media tidak valid.' });
      return;
    }
    const mimeType = getMimeByFilename(filenameRaw);
    if (!mimeType) {
      res.status(400).json({ error: 'Format media tidak didukung.' });
      return;
    }
    const unitDir = ensureUnitMediaDir(unitRaw);
    const resolved = path.resolve(unitDir, filenameRaw);
    if (!resolved.startsWith(unitDir + path.sep) || !fs.existsSync(resolved)) {
      res.status(404).json({ error: 'Berkas media tidak ditemukan.' });
      return;
    }
    res.setHeader('Content-Type', mimeType);
    res.setHeader('X-Content-Type-Options', 'nosniff');
    res.setHeader('Cache-Control', 'public, max-age=86400');
    res.sendFile(resolved);
  };
  app.get('/media/:unit/:filename', serveMediaHandler);
  app.get('/api/media/file/:unit/:filename', serveMediaHandler);

  // Authenticated staff middleware for media management
  const requireStaff = async (req: Request, res: Response, next: NextFunction) => {
    const staff = await verifyStaffBearer(req);
    if (!staff) {
      res.status(403).json({
        error: 'Akses ditolak (HTTP 403): Hanya staf pengelola terautentikasi yang dapat mengelola media soal.',
      });
      return;
    }
    res.locals.staff = staff;
    next();
  };

  app.post('/api/media/upload', requireStaff, (req: Request, res: Response) => {
    const staff = res.locals.staff as VerifiedStaff;
    const unitRaw = String(req.body?.unit || '').toUpperCase() as UnitCode;
    if (!VALID_UNITS.has(unitRaw)) {
      res.status(400).json({ error: 'Satuan pendidikan tidak valid.' });
      return;
    }
    if (!canStaffAccessUnit(staff, unitRaw)) {
      res.status(403).json({
        error: `Akses ditolak: Akun Anda tidak berwenang mengunggah media untuk unit ${unitRaw}.`,
      });
      return;
    }

    const originalNameRaw = path.basename(String(req.body?.filename || 'gambar.png')).slice(0, 120);
    const rawData = String(req.body?.dataUrl || req.body?.base64 || '').trim();
    if (!rawData) {
      res.status(400).json({ error: 'Data gambar kosong.' });
      return;
    }

    let b64Payload = rawData;
    const dataPrefixMatch = /^data:image\/(jpeg|jpg|png|webp);base64,(.+)$/i.exec(rawData);
    if (dataPrefixMatch) {
      b64Payload = dataPrefixMatch[2];
    } else if (/^data:/i.test(rawData)) {
      res.status(400).json({ error: 'Format gambar tidak didukung. Gunakan JPG/JPEG, PNG, atau WEBP.' });
      return;
    }

    const buf = Buffer.from(b64Payload, 'base64');
    if (!buf.length) {
      res.status(400).json({ error: 'Payload gambar tidak valid.' });
      return;
    }
    if (buf.length > MAX_MEDIA_BYTES) {
      res.status(413).json({ error: 'Ukuran gambar melebihi batas maksimal 5 MB.' });
      return;
    }

    const sig = detectImageSignature(buf);
    if (!sig) {
      res.status(400).json({
        error: 'Isi berkas bukan gambar JPG/JPEG, PNG, atau WEBP yang valid.',
      });
      return;
    }

    const safeStem = sanitizeFilenameSegment(originalNameRaw);
    const randSuffix = Math.random().toString(36).slice(2, 6);
    const storedName = `${safeStem}-${Date.now().toString(36)}-${randSuffix}${sig.ext}`;
    const unitDir = ensureUnitMediaDir(unitRaw);
    const destPath = path.resolve(unitDir, storedName);
    if (!destPath.startsWith(unitDir + path.sep)) {
      res.status(400).json({ error: 'Nama berkas tidak valid.' });
      return;
    }
    fs.writeFileSync(destPath, buf);

    const item: MediaMetaItem = {
      storedName,
      originalName: originalNameRaw || storedName,
      mimeType: sig.mimeType,
      size: buf.length,
      unit: unitRaw,
      url: `/media/${unitRaw}/${storedName}`,
      uploadedBy: staff.email,
      uploadedAt: new Date().toISOString(),
    };
    const items = readUnitMediaMeta(unitRaw);
    items.unshift(item);
    writeUnitMediaMeta(unitRaw, items);

    recordServerAudit({
      timestamp: item.uploadedAt,
      actor: staff.email,
      action: 'MEDIA_UPLOAD',
      detail: clampAuditStr(`${unitRaw}/${storedName} (${buf.length}B)`, 160),
      statusCode: 200,
      ip: clampAuditStr(req.ip, 64),
    });

    res.json({ ok: true, item });
  });

  app.get('/api/media/list', requireStaff, (req: Request, res: Response) => {
    const staff = res.locals.staff as VerifiedStaff;
    const requestedUnitRaw = String(req.query.unit || '').toUpperCase();
    const targetUnits: UnitCode[] = requestedUnitRaw
      ? VALID_UNITS.has(requestedUnitRaw as UnitCode)
        ? [requestedUnitRaw as UnitCode]
        : []
      : staff.isGlobal
      ? ['SMKS', 'SMPS', 'SDS']
      : [staff.unit as UnitCode];

    if (!targetUnits.length) {
      res.status(400).json({ error: 'Filter unit media tidak valid.' });
      return;
    }

    for (const u of targetUnits) {
      if (!canStaffAccessUnit(staff, u)) {
        res.status(403).json({ error: `Tidak memiliki akses ke pustaka media ${u}.` });
        return;
      }
    }

    const items = targetUnits.flatMap((u) => readUnitMediaMeta(u));
    res.json({ items });
  });

  app.delete('/api/media/:unit/:filename', requireStaff, (req: Request, res: Response) => {
    const staff = res.locals.staff as VerifiedStaff;
    const unitRaw = String(req.params.unit || '').toUpperCase() as UnitCode;
    const filenameRaw = String(req.params.filename || '');
    if (!VALID_UNITS.has(unitRaw) || !/^[a-zA-Z0-9._-]+$/.test(filenameRaw)) {
      res.status(400).json({ error: 'Parameter hapus media tidak valid.' });
      return;
    }
    if (!canStaffAccessUnit(staff, unitRaw)) {
      res.status(403).json({ error: `Tidak berwenang menghapus media unit ${unitRaw}.` });
      return;
    }
    const unitDir = ensureUnitMediaDir(unitRaw);
    const targetPath = path.resolve(unitDir, filenameRaw);
    if (!targetPath.startsWith(unitDir + path.sep)) {
      res.status(400).json({ error: 'Jalur berkas tidak sah.' });
      return;
    }
    if (fs.existsSync(targetPath)) {
      fs.unlinkSync(targetPath);
    }
    const nextItems = readUnitMediaMeta(unitRaw).filter((it) => it.storedName !== filenameRaw);
    writeUnitMediaMeta(unitRaw, nextItems);

    recordServerAudit({
      timestamp: new Date().toISOString(),
      actor: staff.email,
      action: 'MEDIA_DELETE',
      detail: clampAuditStr(`${unitRaw}/${filenameRaw}`, 160),
      statusCode: 200,
      ip: clampAuditStr(req.ip, 64),
    });

    res.json({ ok: true });
  });

  // Dapodik WebService authenticated proxy endpoints (SSRF-guarded, token never persisted)
  app.post('/api/dapodik/test', requireStaff, async (req: Request, res: Response) => {
    const staff = res.locals.staff as VerifiedStaff;
    const unitRaw = String(req.body?.unit || '').toUpperCase() as UnitCode;
    const npsn = String(req.body?.npsn || '').trim();
    const token = String(req.body?.token || '').trim();
    const rawUrl = String(req.body?.baseUrl || '').trim();

    if (!VALID_UNITS.has(unitRaw) || !canStaffAccessUnit(staff, unitRaw)) {
      res.status(403).json({ error: `Akses ditolak untuk unit ${unitRaw || '-'}.` });
      return;
    }
    if (!/^[0-9]{8}$/.test(npsn)) {
      res.status(400).json({ error: 'NPSN harus berupa 8 digit angka.' });
      return;
    }
    if (token.length < 4 || token.length > 256) {
      res.status(400).json({ error: 'Token WebService Dapodik tidak valid.' });
      return;
    }

    let safeUrl: URL;
    try {
      safeUrl = await assertSafeDapodikBaseUrl(rawUrl);
    } catch (err) {
      res.status(400).json({ error: err instanceof Error ? err.message : 'URL Dapodik tidak valid.' });
      return;
    }

    const schoolRes = await fetchDapodikEndpoint(
      safeUrl,
      `/WebService/getSekolah?npsn=${encodeURIComponent(npsn)}`,
      token
    );
    if (!schoolRes.ok) {
      res.status(502).json({
        error: schoolRes.error || 'Gagal terhubung ke WebService Dapodik. Periksa URL, NPSN, dan Token.',
      });
      return;
    }

    const firstRow = schoolRes.rows[0] || {};
    const schoolName = clampAuditStr(firstRow.nama || firstRow.nama_sekolah || '', 140);
    recordServerAudit({
      timestamp: new Date().toISOString(),
      actor: staff.email,
      action: 'DAPODIK_TEST',
      detail: clampAuditStr(`${unitRaw} NPSN=${npsn} host=${safeUrl.hostname}`, 160),
      statusCode: 200,
      ip: clampAuditStr(req.ip, 64),
    });

    res.json({
      ok: true,
      schoolName,
      npsn,
      message: schoolName
        ? `Terhubung ke WebService Dapodik: ${schoolName} (NPSN ${npsn}).`
        : `Koneksi WebService Dapodik berhasil untuk NPSN ${npsn}.`,
    });
  });

  app.post('/api/dapodik/sync', requireStaff, async (req: Request, res: Response) => {
    const staff = res.locals.staff as VerifiedStaff;
    const unitRaw = String(req.body?.unit || '').toUpperCase() as UnitCode;
    const npsn = String(req.body?.npsn || '').trim();
    const token = String(req.body?.token || '').trim();
    const rawUrl = String(req.body?.baseUrl || '').trim();
    const semesterId = String(req.body?.semesterId || '').trim();
    const entitiesRaw = Array.isArray(req.body?.entities) ? req.body.entities : ['gtk', 'siswa', 'rombel', 'sarpras'];
    const validEntities = new Set(['gtk', 'siswa', 'rombel', 'sarpras']);
    const entities = entitiesRaw
      .map((e: unknown) => String(e || '').toLowerCase())
      .filter((e: string) => validEntities.has(e));

    if (!VALID_UNITS.has(unitRaw) || !canStaffAccessUnit(staff, unitRaw)) {
      res.status(403).json({ error: `Akses ditolak untuk unit ${unitRaw || '-'}.` });
      return;
    }
    if (!/^[0-9]{8}$/.test(npsn)) {
      res.status(400).json({ error: 'NPSN harus berupa 8 digit angka.' });
      return;
    }
    if (token.length < 4 || token.length > 256) {
      res.status(400).json({ error: 'Token WebService Dapodik tidak valid.' });
      return;
    }
    if (semesterId && !/^[0-9]{5}$/.test(semesterId)) {
      res.status(400).json({ error: 'Semester ID harus 5 digit angka (contoh: 20261).' });
      return;
    }
    if (!entities.length) {
      res.status(400).json({ error: 'Pilih minimal satu jenis data Dapodik untuk disinkronkan.' });
      return;
    }

    let safeUrl: URL;
    try {
      safeUrl = await assertSafeDapodikBaseUrl(rawUrl);
    } catch (err) {
      res.status(400).json({ error: err instanceof Error ? err.message : 'URL Dapodik tidak valid.' });
      return;
    }

    const qNpsn = `npsn=${encodeURIComponent(npsn)}`;
    const qSem = semesterId ? `&semester_id=${encodeURIComponent(semesterId)}` : '';

    const result: {
      ok: boolean;
      schoolName: string;
      gtk: Array<Record<string, unknown>>;
      siswa: Array<Record<string, unknown>>;
      rombel: Array<Record<string, unknown>>;
      prasarana: Array<Record<string, unknown>>;
      sarana: Array<Record<string, unknown>>;
      warnings: string[];
    } = {
      ok: true,
      schoolName: '',
      gtk: [],
      siswa: [],
      rombel: [],
      prasarana: [],
      sarana: [],
      warnings: [],
    };

    const schoolRes = await fetchDapodikEndpoint(safeUrl, `/WebService/getSekolah?${qNpsn}`, token);
    if (schoolRes.ok && schoolRes.rows[0]) {
      result.schoolName = clampAuditStr(schoolRes.rows[0].nama || schoolRes.rows[0].nama_sekolah || '', 140);
    }

    if (entities.includes('gtk')) {
      const r = await fetchDapodikEndpoint(safeUrl, `/WebService/getGtk?${qNpsn}${qSem}`, token);
      if (r.ok) result.gtk = r.rows;
      else result.warnings.push(`GTK: ${r.error || 'Gagal mengambil data GTK'}`);
    }

    if (entities.includes('siswa')) {
      const r = await fetchDapodikEndpoint(safeUrl, `/WebService/getPesertaDidik?${qNpsn}${qSem}`, token);
      if (r.ok) result.siswa = r.rows;
      else result.warnings.push(`Siswa: ${r.error || 'Gagal mengambil data Siswa'}`);
    }

    if (entities.includes('rombel')) {
      const r = await fetchDapodikEndpoint(safeUrl, `/WebService/getRombonganBelajar?${qNpsn}${qSem}`, token);
      if (r.ok) result.rombel = r.rows;
      else result.warnings.push(`Rombel: ${r.error || 'Gagal mengambil data Rombel'}`);
    }

    if (entities.includes('sarpras')) {
      let pras = await fetchDapodikEndpoint(safeUrl, `/WebService/getPrasarana?${qNpsn}`, token);
      if (!pras.ok && pras.status === 404) {
        pras = await fetchDapodikEndpoint(safeUrl, `/WebService/getRuang?${qNpsn}`, token);
      }
      if (pras.ok) result.prasarana = pras.rows;
      else result.warnings.push(`Prasarana: ${pras.error || 'Gagal mengambil data Prasarana'}`);

      let sar = await fetchDapodikEndpoint(safeUrl, `/WebService/getSarana?${qNpsn}`, token);
      if (!sar.ok && sar.status === 404) {
        sar = await fetchDapodikEndpoint(safeUrl, `/WebService/getAlat?${qNpsn}`, token);
      }
      if (sar.ok) result.sarana = sar.rows;
      else result.warnings.push(`Sarana: ${sar.error || 'Gagal mengambil data Sarana'}`);
    }

    const totalFetched =
      result.gtk.length +
      result.siswa.length +
      result.rombel.length +
      result.prasarana.length +
      result.sarana.length;

    if (totalFetched === 0 && result.warnings.length >= entities.length) {
      res.status(502).json({
        error: result.warnings.join(' | ') || 'Tidak ada data yang berhasil diambil dari WebService Dapodik.',
      });
      return;
    }

    recordServerAudit({
      timestamp: new Date().toISOString(),
      actor: staff.email,
      action: 'DAPODIK_SYNC',
      detail: clampAuditStr(
        `${unitRaw} NPSN=${npsn} gtk=${result.gtk.length} siswa=${result.siswa.length} rombel=${result.rombel.length} sarpras=${result.prasarana.length + result.sarana.length}`,
        160
      ),
      statusCode: 200,
      ip: clampAuditStr(req.ip, 64),
    });

    res.json(result);
  });

  // Direct Cloud Relay: lets Windows PortalTKA_DapodikSync.exe connect outbound over HTTPS to Cloud Server
  app.post('/api/dapodik/cloud-session', requireStaff, async (req: Request, res: Response) => {
    pruneDapodikCloudSessions();
    const staff = res.locals.staff as VerifiedStaff;
    const idToken = extractBearerIdToken(req);
    const unitRaw = String(req.body?.unit || '').toUpperCase() as UnitCode;
    const keyId = String(req.body?.keyId || '').trim();

    if (!VALID_UNITS.has(unitRaw) || !canStaffAccessUnit(staff, unitRaw)) {
      res.status(403).json({ error: `Akses ditolak untuk unit ${unitRaw || '-'}.` });
      return;
    }
    const keyMeta = await fetchDapodikApiKeyMetaWithCallerToken(keyId, idToken);
    if (!keyMeta) {
      res.status(404).json({ error: 'Kunci API tidak ditemukan atau Anda tidak berwenang mengaksesnya.' });
      return;
    }
    if (keyMeta.unit !== unitRaw) {
      res.status(403).json({ error: 'Kunci API bukan milik satuan pendidikan yang dipilih.' });
      return;
    }
    if (!keyMeta.active) {
      res.status(400).json({ error: 'Kunci API berstatus NONAKTIF. Aktifkan terlebih dahulu.' });
      return;
    }

    const now = Date.now();
    // Reuse existing non-expired session for same keyHash & unit if owned by same user
    for (const existing of dapodikCloudSessions.values()) {
      if (
        existing.unit === unitRaw &&
        existing.keyHash === keyMeta.keyHash &&
        existing.ownerUid === staff.uid
      ) {
        existing.expiresAt = now + DAPODIK_CLOUD_SESSION_TTL_MS;
        res.json({
          ok: true,
          sessionId: existing.sessionId,
          unit: existing.unit,
          keyId: existing.keyId,
          keyPrefix: existing.keyPrefix,
          expiresAt: existing.expiresAt,
          connected: Boolean(
            existing.lastExeSeenAt && now - existing.lastExeSeenAt < DAPODIK_EXE_CONNECTED_WINDOW_MS
          ),
          lastExeSeenAt: existing.lastExeSeenAt,
          exeInfo: existing.exeInfo || null,
          pendingRequest: existing.pendingRequest || null,
          hasPendingPush: Boolean(existing.latestPush),
        });
        return;
      }
    }

    const sessionId = `dpcs_${crypto.randomBytes(16).toString('hex')}`;
    const created: DapodikCloudSession = {
      sessionId,
      unit: unitRaw,
      keyId,
      keyPrefix: keyMeta.keyPrefix,
      keyHash: keyMeta.keyHash,
      ownerUid: staff.uid,
      ownerEmail: staff.email,
      createdAt: now,
      expiresAt: now + DAPODIK_CLOUD_SESSION_TTL_MS,
      lastExeSeenAt: 0,
      pendingRequest: null,
      latestPush: null,
    };
    dapodikCloudSessions.set(sessionId, created);

    recordServerAudit({
      timestamp: new Date(now).toISOString(),
      actor: staff.email,
      action: 'DAPODIK_CLOUD_SESSION_OPEN',
      detail: clampAuditStr(`${unitRaw} ${keyMeta.keyPrefix}`, 160),
      statusCode: 200,
      ip: clampAuditStr(req.ip, 64),
    });

    res.json({
      ok: true,
      sessionId: created.sessionId,
      unit: created.unit,
      keyId: created.keyId,
      keyPrefix: created.keyPrefix,
      expiresAt: created.expiresAt,
      connected: false,
      lastExeSeenAt: 0,
      exeInfo: null,
      pendingRequest: null,
      hasPendingPush: false,
    });
  });

  app.delete('/api/dapodik/cloud-session/:sessionId', requireStaff, (req: Request, res: Response) => {
    pruneDapodikCloudSessions();
    const staff = res.locals.staff as VerifiedStaff;
    const sessionId = String(req.params.sessionId || '').trim();
    const sess = dapodikCloudSessions.get(sessionId);
    if (sess) {
      if (!canStaffAccessUnit(staff, sess.unit) || (sess.ownerUid !== staff.uid && !staff.isGlobal)) {
        res.status(403).json({ error: 'Tidak berwenang menutup saluran Cloud ini.' });
        return;
      }
      dapodikCloudSessions.delete(sessionId);
    }
    res.json({ ok: true });
  });

  app.get('/api/dapodik/cloud-status', requireStaff, (req: Request, res: Response) => {
    pruneDapodikCloudSessions();
    const staff = res.locals.staff as VerifiedStaff;
    const sessionId = String(req.query.sessionId || '').trim();
    const sess = dapodikCloudSessions.get(sessionId);
    if (!sess) {
      res.status(404).json({ error: 'Sesi koneksi Server Cloud belum aktif atau telah kedaluwarsa.' });
      return;
    }
    if (!canStaffAccessUnit(staff, sess.unit) || (sess.ownerUid !== staff.uid && !staff.isGlobal)) {
      res.status(403).json({ error: 'Akses sesi Cloud ditolak.' });
      return;
    }
    const now = Date.now();
    res.json({
      ok: true,
      sessionId: sess.sessionId,
      unit: sess.unit,
      keyPrefix: sess.keyPrefix,
      expiresAt: sess.expiresAt,
      connected: Boolean(sess.lastExeSeenAt && now - sess.lastExeSeenAt < DAPODIK_EXE_CONNECTED_WINDOW_MS),
      lastExeSeenAt: sess.lastExeSeenAt,
      exeInfo: sess.exeInfo || null,
      pendingRequest: sess.pendingRequest || null,
      latestPushMeta: sess.latestPush
        ? {
            pushId: sess.latestPush.pushId,
            pushedAt: sess.latestPush.pushedAt,
            npsn: sess.latestPush.npsn,
            schoolName: sess.latestPush.schoolName,
            gtkCount: sess.latestPush.gtk.length,
            siswaCount: sess.latestPush.siswa.length,
            rombelCount: sess.latestPush.rombel.length,
            sarprasCount: sess.latestPush.prasarana.length + sess.latestPush.sarana.length,
          }
        : null,
    });
  });

  app.post('/api/dapodik/cloud-request', requireStaff, (req: Request, res: Response) => {
    pruneDapodikCloudSessions();
    const staff = res.locals.staff as VerifiedStaff;
    const sessionId = String(req.body?.sessionId || '').trim();
    const semesterId = String(req.body?.semesterId || '').trim();
    const entitiesRaw = Array.isArray(req.body?.entities)
      ? req.body.entities
      : ['gtk', 'siswa', 'rombel', 'sarpras'];
    const validEntities = new Set(['gtk', 'siswa', 'rombel', 'sarpras']);
    const entities = entitiesRaw
      .map((e: unknown) => String(e || '').toLowerCase())
      .filter((e: string) => validEntities.has(e));

    const sess = dapodikCloudSessions.get(sessionId);
    if (!sess) {
      res.status(404).json({ error: 'Sesi Server Cloud tidak ditemukan. Aktifkan kembali saluran Cloud.' });
      return;
    }
    if (!canStaffAccessUnit(staff, sess.unit) || (sess.ownerUid !== staff.uid && !staff.isGlobal)) {
      res.status(403).json({ error: 'Akses sesi Cloud ditolak.' });
      return;
    }
    if (!entities.length) {
      res.status(400).json({ error: 'Pilih minimal satu kategori data Dapodik.' });
      return;
    }
    if (semesterId && !/^[0-9]{5}$/.test(semesterId)) {
      res.status(400).json({ error: 'Semester ID harus 5 digit angka.' });
      return;
    }

    const requestId = `dpreq_${crypto.randomBytes(8).toString('hex')}`;
    sess.pendingRequest = {
      requestId,
      entities,
      semesterId,
      requestedAt: Date.now(),
      requestedBy: staff.email,
    };
    sess.expiresAt = Date.now() + DAPODIK_CLOUD_SESSION_TTL_MS;

    res.json({ ok: true, requestId, entities, semesterId });
  });

  app.get('/api/dapodik/cloud-pull', requireStaff, (req: Request, res: Response) => {
    pruneDapodikCloudSessions();
    const staff = res.locals.staff as VerifiedStaff;
    const sessionId = String(req.query.sessionId || '').trim();
    const sess = dapodikCloudSessions.get(sessionId);
    if (!sess) {
      res.status(404).json({ error: 'Sesi Server Cloud tidak ditemukan.' });
      return;
    }
    if (!canStaffAccessUnit(staff, sess.unit) || (sess.ownerUid !== staff.uid && !staff.isGlobal)) {
      res.status(403).json({ error: 'Akses sesi Cloud ditolak.' });
      return;
    }
    if (!sess.latestPush) {
      res.json({ ok: true, hasData: false, push: null });
      return;
    }
    res.json({ ok: true, hasData: true, push: sess.latestPush });
  });

  app.post('/api/dapodik/cloud-ack', requireStaff, (req: Request, res: Response) => {
    pruneDapodikCloudSessions();
    const staff = res.locals.staff as VerifiedStaff;
    const sessionId = String(req.body?.sessionId || '').trim();
    const pushId = String(req.body?.pushId || '').trim();
    const sess = dapodikCloudSessions.get(sessionId);
    if (sess) {
      if (!canStaffAccessUnit(staff, sess.unit) || (sess.ownerUid !== staff.uid && !staff.isGlobal)) {
        res.status(403).json({ error: 'Akses sesi Cloud ditolak.' });
        return;
      }
      if (!pushId || sess.latestPush?.pushId === pushId) {
        sess.latestPush = null;
      }
    }
    res.json({ ok: true });
  });

  // External outbound HTTPS heartbeat from Windows PortalTKA_DapodikSync.exe (authenticated by X-TKA-API-Key)
  app.post('/api/dapodik/cloud-ping', (req: Request, res: Response) => {
    const rawKey = String(req.header('X-TKA-API-Key') || '').trim();
    if (rawKey.length < 12) {
      res.status(401).json({ error: 'Header X-TKA-API-Key wajib diisi.' });
      return;
    }
    const sess = findCloudSessionByApiKey(rawKey);
    if (!sess) {
      res.status(404).json({
        error: 'Saluran Server Cloud di Portal Web belum diaktifkan untuk Kunci API ini. Klik "Aktifkan Saluran Cloud" di tab Sinkron Dapodik Portal Web.',
      });
      return;
    }
    const now = Date.now();
    sess.lastExeSeenAt = now;
    sess.expiresAt = now + DAPODIK_CLOUD_SESSION_TTL_MS;
    sess.exeInfo = {
      machineName: clampAuditStr(req.body?.machineName || 'PC Dapodik Windows', 80),
      dapoUrl: clampAuditStr(req.body?.dapoUrl || '', 160),
      npsn: clampAuditStr(req.body?.npsn || '', 16),
      semesterId: clampAuditStr(req.body?.semesterId || '', 16),
      dapoTokenConfigured: Boolean(req.body?.dapoTokenConfigured),
    };

    res.json({
      ok: true,
      unit: sess.unit,
      keyPrefix: sess.keyPrefix,
      pendingRequest: sess.pendingRequest || null,
    });
  });

  // External outbound HTTPS push from Windows PortalTKA_DapodikSync.exe (authenticated by X-TKA-API-Key)
  app.post('/api/dapodik/cloud-push', (req: Request, res: Response) => {
    const rawKey = String(req.header('X-TKA-API-Key') || '').trim();
    if (rawKey.length < 12) {
      res.status(401).json({ error: 'Header X-TKA-API-Key wajib diisi.' });
      return;
    }
    const sess = findCloudSessionByApiKey(rawKey);
    if (!sess) {
      res.status(404).json({
        error: 'Saluran Server Cloud di Portal Web belum diaktifkan untuk Kunci API ini. Buka Portal TKA Web > Sinkron Dapodik > Koneksi Server Cloud lalu aktifkan saluran.',
      });
      return;
    }

    const npsn = clampAuditStr(req.body?.npsn || sess.exeInfo?.npsn || '', 16);
    const schoolName = clampAuditStr(req.body?.schoolName || '', 140);
    const semesterId = clampAuditStr(req.body?.semesterId || sess.exeInfo?.semesterId || '20261', 16);
    const requestId = clampAuditStr(req.body?.requestId || '', 64);

    const gtk = sanitizeDapodikRowArray(req.body?.gtk);
    const siswa = sanitizeDapodikRowArray(req.body?.siswa);
    const rombel = sanitizeDapodikRowArray(req.body?.rombel);
    const prasarana = sanitizeDapodikRowArray(req.body?.prasarana);
    const sarana = sanitizeDapodikRowArray(req.body?.sarana);
    const warnings = Array.isArray(req.body?.warnings)
      ? req.body.warnings.slice(0, 12).map((w: unknown) => clampAuditStr(w, 160))
      : [];

    const now = Date.now();
    const pushId = `dppush_${crypto.randomBytes(8).toString('hex')}`;
    sess.lastExeSeenAt = now;
    sess.expiresAt = now + DAPODIK_CLOUD_SESSION_TTL_MS;
    if (requestId && sess.pendingRequest?.requestId === requestId) {
      sess.pendingRequest = null;
    } else if (!requestId) {
      sess.pendingRequest = null;
    }
    sess.latestPush = {
      pushId,
      requestId,
      pushedAt: now,
      npsn,
      schoolName,
      semesterId,
      gtk,
      siswa,
      rombel,
      prasarana,
      sarana,
      warnings,
    };

    recordServerAudit({
      timestamp: new Date(now).toISOString(),
      actor: `exe:${sess.keyPrefix}`,
      action: 'DAPODIK_CLOUD_PUSH',
      detail: clampAuditStr(
        `${sess.unit} NPSN=${npsn} gtk=${gtk.length} siswa=${siswa.length} rombel=${rombel.length} sarpras=${prasarana.length + sarana.length}`,
        160
      ),
      statusCode: 200,
      ip: clampAuditStr(req.ip, 64),
    });

    res.json({
      ok: true,
      pushId,
      unit: sess.unit,
      counts: {
        gtk: gtk.length,
        siswa: siswa.length,
        rombel: rombel.length,
        sarpras: prasarana.length + sarana.length,
      },
    });
  });

  // Block direct static/URL access to ALL SOURCE paths and standalone file
  app.use((req: Request, res: Response, next: NextFunction) => {
    const cleanPath = (req.path || '').toLowerCase();
    const qTab = String(req.query.tab || '').toLowerCase();
    const qAllSrc = String(req.query.all_source || '').toLowerCase();
    const directFilename = cleanPath.replace(/^\/+/, '');
    const isDirectAllSourceUrl =
      cleanPath === '/portal_tka_standalone.html' ||
      cleanPath === '/all-source' ||
      cleanPath.startsWith('/all-source/') ||
      cleanPath === '/server-assets' ||
      cleanPath.startsWith('/server-assets/') ||
      ALL_SOURCE_ALLOWED_FILES.has(directFilename) ||
      qTab === 'all_source' ||
      qAllSrc === '1' ||
      qAllSrc === 'true';

    if (isDirectAllSourceUrl) {
      recordServerAudit({
        timestamp: new Date().toISOString(),
        actor: 'anonymous/direct-url',
        action: 'BLOCKED_DIRECT_ALL_SOURCE_URL',
        detail: clampAuditStr(req.originalUrl, 160),
        statusCode: 403,
        ip: clampAuditStr(req.ip, 64),
      });
      res.status(403).type('html').send(buildForbiddenHtml());
      return;
    }
    next();
  });

  // Strict backend protection for ALL SOURCE endpoints (Super Admin only, HTTP 403 otherwise)
  const requireSuperAdmin = async (req: Request, res: Response, next: NextFunction) => {
    const admin = await verifySuperAdminBearer(req);
    if (!admin) {
      recordServerAudit({
        timestamp: new Date().toISOString(),
        actor: 'unauthorized',
        action: 'ALL_SOURCE_DENIED',
        detail: clampAuditStr(`${req.method} ${req.originalUrl}`, 160),
        statusCode: 403,
        ip: clampAuditStr(req.ip, 64),
      });
      res.status(403).json({
        error: 'Forbidden (HTTP 403): Menu ALL SOURCE hanya dapat diakses oleh SUPER ADMIN yang terautentikasi.',
      });
      return;
    }
    res.locals.superAdmin = admin;
    next();
  };

  app.use('/api/all-source', requireSuperAdmin);

  app.get('/api/all-source/status', (_req: Request, res: Response) => {
    const admin = res.locals.superAdmin as VerifiedSuperAdmin;
    const standaloneReady = fs.existsSync(getStandaloneHtmlPath());
    const allSrcDir = getAllSourceDir();
    const manifestPath = path.join(allSrcDir, 'manifest.json');
    let builtAt: string | null = null;
    let files: Array<{
      key: string;
      filename: string;
      title: string;
      isolated: boolean;
      sizeBytes: number;
      sha256?: string;
      updatedAt: string | null;
      ready: boolean;
    }> = [];

    try {
      if (fs.existsSync(manifestPath)) {
        const parsed = JSON.parse(fs.readFileSync(manifestPath, 'utf8')) as {
          builtAt?: string;
          files?: typeof files;
        };
        builtAt = parsed.builtAt || null;
        if (Array.isArray(parsed.files)) {
          files = parsed.files.map((f) => {
            const p = path.join(allSrcDir, path.basename(f.filename || ''));
            const ready = ALL_SOURCE_ALLOWED_FILES.has(f.filename) && fs.existsSync(p);
            const stat = ready ? fs.statSync(p) : null;
            return {
              ...f,
              sizeBytes: stat ? stat.size : f.sizeBytes || 0,
              updatedAt: stat ? stat.mtime.toISOString() : f.updatedAt || builtAt,
              ready,
            };
          });
        }
      }
    } catch {
      files = [];
    }

    if (!files.length) {
      files = Array.from(ALL_SOURCE_ALLOWED_FILES).map((filename) => {
        const p = path.join(allSrcDir, filename);
        const ready = fs.existsSync(p);
        const stat = ready ? fs.statSync(p) : null;
        return {
          key: filename.replace(/\.html$/, ''),
          filename,
          title: filename,
          isolated: filename === 'portal_siswa_tka.html' || filename === 'kontrol_ujian_pid_tka.html',
          sizeBytes: stat ? stat.size : 0,
          updatedAt: stat ? stat.mtime.toISOString() : null,
          ready,
        };
      });
    }

    recordServerAudit({
      timestamp: new Date().toISOString(),
      actor: admin.email,
      action: 'ALL_SOURCE_STATUS',
      detail: `standaloneReady=${standaloneReady}, savedFiles=${files.filter((f) => f.ready).length}`,
      statusCode: 200,
      ip: clampAuditStr(_req.ip, 64),
    });
    res.json({
      authorized: true,
      role: admin.role,
      standaloneReady,
      builtAt,
      files,
    });
  });

  app.get('/api/all-source/files/:filename', (req: Request, res: Response) => {
    const admin = res.locals.superAdmin as VerifiedSuperAdmin;
    const rawName = path.basename(String(req.params.filename || '').trim());
    if (!ALL_SOURCE_ALLOWED_FILES.has(rawName)) {
      res.status(404).json({ error: 'Berkas HTML ALL SOURCE tidak ditemukan.' });
      return;
    }
    const filePath = path.join(getAllSourceDir(), rawName);
    if (!fs.existsSync(filePath)) {
      res.status(404).json({ error: 'Berkas HTML belum dibangun. Jalankan npm run build.' });
      return;
    }
    recordServerAudit({
      timestamp: new Date().toISOString(),
      actor: admin.email,
      action: 'ALL_SOURCE_FILE_DOWNLOAD',
      detail: rawName,
      statusCode: 200,
      ip: clampAuditStr(req.ip, 64),
    });
    res.setHeader('Cache-Control', 'no-store, private');
    res.setHeader('Content-Disposition', `attachment; filename="${rawName}"`);
    res.type('text/html; charset=utf-8');
    res.sendFile(filePath);
  });

  app.get('/api/all-source/template', (req: Request, res: Response) => {
    const admin = res.locals.superAdmin as VerifiedSuperAdmin;
    const filePath = getStandaloneHtmlPath();
    if (!fs.existsSync(filePath)) {
      res.status(404).json({ error: 'Berkas template standalone belum dibangun. Jalankan npm run build.' });
      return;
    }
    recordServerAudit({
      timestamp: new Date().toISOString(),
      actor: admin.email,
      action: 'ALL_SOURCE_TEMPLATE_DOWNLOAD',
      detail: 'portal_tka_standalone.html',
      statusCode: 200,
      ip: clampAuditStr(req.ip, 64),
    });
    res.setHeader('Cache-Control', 'no-store, private');
    res.type('text/html; charset=utf-8');
    res.sendFile(filePath);
  });

  app.post('/api/all-source/audit', (req: Request, res: Response) => {
    const admin = res.locals.superAdmin as VerifiedSuperAdmin;
    const action = clampAuditStr(req.body?.action || 'ALL_SOURCE_ACCESS', 100);
    const detail = clampAuditStr(req.body?.detail || '', 240);
    recordServerAudit({
      timestamp: new Date().toISOString(),
      actor: admin.email,
      action,
      detail,
      statusCode: 200,
      ip: clampAuditStr(req.ip, 64),
    });
    res.json({ recorded: true, recentCount: serverAuditRing.length });
  });

  app.all('/api/all-source/*', (_req: Request, res: Response) => {
    res.status(404).json({ error: 'Endpoint ALL SOURCE tidak ditemukan.' });
  });

  if (!IS_PROD) {
    const { createServer: createViteServer } = await import('vite');
    const vite = await createViteServer({
      server: { middlewareMode: true },
      appType: 'spa',
    });
    app.use(vite.middlewares);
  } else {
    const distDir = path.join(__dirname, 'dist');
    app.use(express.static(distDir));
    app.get('*', (_req: Request, res: Response) => {
      res.sendFile(path.join(distDir, 'index.html'));
    });
  }

  app.listen(PORT, '0.0.0.0', () => {
    console.log(`Portal Terpadu TKA server listening on http://0.0.0.0:${PORT}`);
  });
}

void startServer();
