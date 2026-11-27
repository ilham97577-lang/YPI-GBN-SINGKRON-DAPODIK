import { initializeApp, deleteApp } from 'firebase/app';
import {
  collection,
  doc,
  getDocs,
  getFirestore,
  orderBy,
  query,
  serverTimestamp,
  setDoc,
  updateDoc,
  where,
  writeBatch,
  type WriteBatch,
} from 'firebase/firestore';
import * as XLSX from 'xlsx';
import {
  db,
  handleFirestoreError,
  LEGACY_SMK_CONFIG,
  OperationType,
} from '../firebase';
import {
  clampInt,
  clampStr,
  gradeFromBank,
  isValidMediaUrl,
  keyOf,
  OPT_KEYS,
  type Question,
  type QuestionType,
  sanitizeMediaUrl,
  type Subject,
  toSubjectId,
  UNITS,
  type UnitCode,
} from '../types';

export async function commitOpsChunked(ops: Array<(batch: WriteBatch) => void>): Promise<void> {
  for (let i = 0; i < ops.length; i += 10) {
    const b = writeBatch(db);
    ops.slice(i, i + 10).forEach((fn) => fn(b));
    await b.commit();
  }
}

export async function importLegacyUnitSubjects(
  targetUnit: UnitCode,
  existingSubjects: Subject[],
  actorId: string
): Promise<number> {
  const classKeys = Object.keys(UNITS[targetUnit]?.classes || {});
  if (!classKeys.length) return 0;

  const legApp = initializeApp(LEGACY_SMK_CONFIG, `legacy_${targetUnit}_${Date.now()}`);
  try {
    const legDb = getFirestore(legApp, LEGACY_SMK_CONFIG.firestoreDatabaseId);
    const seenDocs = new Map<string, Record<string, unknown>>();

    const byKelas = await getDocs(
      query(collection(legDb, 'subjects'), where('kelas', 'in', classKeys))
    );
    byKelas.docs.forEach((d) => {
      const data = d.data() as Record<string, unknown>;
      const docUnit = String(data.unit || 'SMKS').toUpperCase();
      if (targetUnit === 'SMKS' || docUnit === targetUnit || !data.unit) {
        seenDocs.set(d.id, data);
      }
    });

    if (targetUnit !== 'SMKS') {
      try {
        const byUnit = await getDocs(
          query(collection(legDb, 'subjects'), where('unit', '==', targetUnit))
        );
        byUnit.docs.forEach((d) => {
          seenDocs.set(d.id, d.data() as Record<string, unknown>);
        });
      } catch {
        // Legacy DB may not have unit index on older deployments
      }
    }

    let count = 0;
    for (const [legId, data] of seenDocs.entries()) {
      const kelas = clampStr(data.kelas, 20);
      const subjectName = clampStr(data.subject, 140);
      if (!kelas || !subjectName) continue;
      const newSid = toSubjectId(targetUnit, kelas, subjectName);
      const existingSubj = existingSubjects.find((x) => x.id === newSid);

      const qSnap = await getDocs(
        query(collection(legDb, 'subjects', legId, 'questions'), where('order', '>=', 0), orderBy('order', 'asc'))
      );
      const qDocs = qSnap.docs
        .map((qd) => qd.data())
        .filter((q) => Array.isArray(q.options) && q.options.length >= 2)
        .slice(0, 500);

      try {
        if (existingSubj) {
          await updateDoc(doc(db, 'subjects', newSid), {
            teacherName: clampStr(data.teacherName || '', 120),
            durationMin: clampInt(data.durationMin || 60, 1, 360),
            kkm: clampInt(data.kkm ?? 75, 0, 100),
            questionCount: clampInt(qDocs.length, 0, 500),
            open: Boolean(data.open),
            practiceLocked: Boolean(data.practiceLocked),
            extraMin: clampInt(data.extraMin || 0, 0, 300),
            forced: false,
            forcedAt: 0,
            shuffleQuestions: data.shuffleQuestions !== false,
            shuffleOptions: data.shuffleOptions !== false,
            updatedBy: actorId,
            updatedAt: serverTimestamp(),
          });
        } else {
          await setDoc(doc(db, 'subjects', newSid), {
            unit: targetUnit,
            key: keyOf(targetUnit, kelas, subjectName),
            kelas,
            subject: subjectName,
            teacherName: clampStr(data.teacherName || '', 120),
            durationMin: clampInt(data.durationMin || 60, 1, 360),
            kkm: clampInt(data.kkm ?? 75, 0, 100),
            questionCount: clampInt(qDocs.length, 0, 500),
            open: Boolean(data.open),
            practiceLocked: Boolean(data.practiceLocked),
            extraMin: clampInt(data.extraMin || 0, 0, 300),
            forced: false,
            forcedAt: 0,
            shuffleQuestions: data.shuffleQuestions !== false,
            shuffleOptions: data.shuffleOptions !== false,
            isCustom: false,
            updatedBy: actorId,
            updatedAt: serverTimestamp(),
          });
        }
      } catch (err) {
        handleFirestoreError(err, OperationType.WRITE, `subjects/${newSid}`);
      }

      const oldQs = await getDocs(
        query(collection(db, 'subjects', newSid, 'questions'), where('subjectId', '==', newSid))
      );
      if (!oldQs.empty) {
        await commitOpsChunked(oldQs.docs.map((qd) => (b) => b.delete(qd.ref)));
      }
      if (qDocs.length) {
        await commitOpsChunked(
          qDocs.map((q, idx) => (b) =>
            b.set(doc(db, 'subjects', newSid, 'questions', `imp_${idx + 1}`), {
              subjectId: newSid,
              text: clampStr(q.text, 2000),
              options: (q.options as unknown[]).slice(0, 6).map((o) => clampStr(o, 500)),
              answer: clampInt(q.answer, 0, Math.min(6, q.options.length) - 1),
              order: clampInt(idx, 0, 1000),
              updatedBy: actorId,
              createdAt: serverTimestamp(),
              updatedAt: serverTimestamp(),
            })
          )
        );
      }
      count++;
    }
    return count;
  } finally {
    await deleteApp(legApp).catch(() => {});
  }
}

export async function importLegacySmkSubjects(
  existingSubjects: Subject[],
  actorId: string
): Promise<number> {
  return importLegacyUnitSubjects('SMKS', existingSubjects, actorId);
}

interface UnitBackupQuestion {
  id?: string;
  externalId?: string;
  text: string;
  options: string[];
  answer: number;
  questionType?: QuestionType;
  correctAnswers?: number[];
  explanation?: string;
  questionImageUrl?: string;
  optionImages?: string[];
  weight?: number;
  source?: string;
}

interface UnitBackupEntry {
  kelas: string;
  subject: string;
  teacherName?: string;
  durationMin?: number;
  kkm?: number;
  open?: boolean;
  practiceLocked?: boolean;
  shuffleQuestions?: boolean;
  shuffleOptions?: boolean;
  questions: UnitBackupQuestion[];
}

export async function exportUnitSubjectsBackupJson(
  targetUnit: UnitCode,
  existingSubjects: Subject[]
): Promise<number> {
  const unitSubjs = existingSubjects.filter((s) => (s.unit || 'SMKS') === targetUnit);
  const items: UnitBackupEntry[] = [];
  for (const s of unitSubjs) {
    const qSnap = await getDocs(
      query(collection(db, 'subjects', s.id, 'questions'), where('subjectId', '==', s.id))
    );
    const qs: UnitBackupQuestion[] = qSnap.docs
      .map((d) => ({ id: d.id, ...(d.data() as Omit<Question, 'id'>) }))
      .filter((q) => !q.archived && Array.isArray(q.options) && q.options.length >= 2)
      .sort((a, b) => (a.order ?? 0) - (b.order ?? 0))
      .map((q) => {
        const out: UnitBackupQuestion = {
          id: q.id,
          text: clampStr(q.text, 2000),
          options: q.options.slice(0, 6).map((o) => clampStr(o, 500)),
          answer: clampInt(q.answer, 0, Math.min(6, q.options.length) - 1),
          questionType: q.questionType || 'pg',
        };
        if (Array.isArray(q.correctAnswers) && q.correctAnswers.length) {
          out.correctAnswers = q.correctAnswers;
        }
        if (q.explanation) out.explanation = clampStr(q.explanation, 2000);
        if (q.externalId) out.externalId = clampStr(q.externalId, 64);
        if (q.questionImageUrl && isValidMediaUrl(q.questionImageUrl)) {
          out.questionImageUrl = sanitizeMediaUrl(q.questionImageUrl);
        }
        if (Array.isArray(q.optionImages) && q.optionImages.some(Boolean)) {
          out.optionImages = q.optionImages.slice(0, 6).map((u) => sanitizeMediaUrl(u));
        }
        if (typeof q.weight === 'number' && q.weight > 0) out.weight = q.weight;
        if (q.source) out.source = clampStr(q.source, 200);
        return out;
      });
    items.push({
      kelas: s.kelas,
      subject: s.subject,
      teacherName: s.teacherName || '',
      durationMin: clampInt(s.durationMin || 60, 1, 360),
      kkm: clampInt(s.kkm ?? 75, 0, 100),
      open: Boolean(s.open),
      practiceLocked: Boolean(s.practiceLocked),
      shuffleQuestions: s.shuffleQuestions !== false,
      shuffleOptions: s.shuffleOptions !== false,
      questions: qs,
    });
  }
  const dateTag = new Date().toISOString().slice(0, 10);
  const payload = {
    schema: 'tka-yayasan-gbn-unit-backup-v2',
    unit: targetUnit,
    exportedAt: new Date().toISOString(),
    subjects: items,
  };
  triggerBlobDownload(
    JSON.stringify(payload, null, 2),
    `cadangan_bank_soal_${targetUnit.toLowerCase()}_${dateTag}.json`,
    'application/json;charset=utf-8'
  );
  return items.length;
}

export async function importUnitSubjectsBackupJson(
  targetUnit: UnitCode,
  file: File,
  existingSubjects: Subject[],
  actorId: string
): Promise<number> {
  const raw = JSON.parse(await file.text()) as {
    unit?: string;
    subjects?: UnitBackupEntry[];
  };
  const entries = Array.isArray(raw?.subjects) ? raw.subjects : [];
  if (!entries.length) {
    throw new Error('File JSON tidak berisi daftar mata pelajaran yang valid.');
  }
  const validClasses = Object.keys(UNITS[targetUnit]?.classes || {});
  let count = 0;
  for (const item of entries) {
    const kelas = clampStr(item.kelas, 20);
    const subjectName = clampStr(item.subject, 140);
    if (!kelas || !subjectName) continue;
    if (validClasses.length && !validClasses.includes(kelas)) continue;
    const newSid = toSubjectId(targetUnit, kelas, subjectName);
    const existingSubj = existingSubjects.find((x) => x.id === newSid);

    const qDocs = (Array.isArray(item.questions) ? item.questions : [])
      .filter((q) => q && typeof q.text === 'string' && Array.isArray(q.options) && q.options.length >= 2)
      .slice(0, 500);

    if (existingSubj) {
      await updateDoc(doc(db, 'subjects', newSid), {
        teacherName: clampStr(item.teacherName || '', 120),
        durationMin: clampInt(item.durationMin || 60, 1, 360),
        kkm: clampInt(item.kkm ?? 75, 0, 100),
        questionCount: clampInt(qDocs.length, 0, 500),
        open: Boolean(item.open),
        practiceLocked: Boolean(item.practiceLocked),
        extraMin: 0,
        forced: false,
        forcedAt: 0,
        shuffleQuestions: item.shuffleQuestions !== false,
        shuffleOptions: item.shuffleOptions !== false,
        updatedBy: actorId,
        updatedAt: serverTimestamp(),
      });
    } else {
      await setDoc(doc(db, 'subjects', newSid), {
        unit: targetUnit,
        key: keyOf(targetUnit, kelas, subjectName),
        kelas,
        subject: subjectName,
        teacherName: clampStr(item.teacherName || '', 120),
        durationMin: clampInt(item.durationMin || 60, 1, 360),
        kkm: clampInt(item.kkm ?? 75, 0, 100),
        questionCount: clampInt(qDocs.length, 0, 500),
        open: Boolean(item.open),
        practiceLocked: Boolean(item.practiceLocked),
        extraMin: 0,
        forced: false,
        forcedAt: 0,
        shuffleQuestions: item.shuffleQuestions !== false,
        shuffleOptions: item.shuffleOptions !== false,
        isCustom: false,
        updatedBy: actorId,
        updatedAt: serverTimestamp(),
      });
    }

    const oldQs = await getDocs(
      query(collection(db, 'subjects', newSid, 'questions'), where('subjectId', '==', newSid))
    );
    if (!oldQs.empty) {
      await commitOpsChunked(oldQs.docs.map((qd) => (b) => b.delete(qd.ref)));
    }
    if (qDocs.length) {
      await commitOpsChunked(
        qDocs.map((q, idx) => (b) => {
          const docPayload: Record<string, unknown> = {
            subjectId: newSid,
            text: clampStr(q.text, 2000),
            options: q.options.slice(0, 6).map((o) => clampStr(o, 500)),
            answer: clampInt(q.answer, 0, Math.min(6, q.options.length) - 1),
            order: clampInt(idx, 0, 1000),
            questionType: q.questionType || 'pg',
            updatedBy: actorId,
            createdAt: serverTimestamp(),
            updatedAt: serverTimestamp(),
          };
          if (Array.isArray(q.correctAnswers) && q.correctAnswers.length) {
            docPayload.correctAnswers = q.correctAnswers.slice(0, 6);
          }
          if (q.explanation) docPayload.explanation = clampStr(q.explanation, 2000);
          if (q.externalId) docPayload.externalId = clampStr(q.externalId, 64);
          if (q.questionImageUrl && isValidMediaUrl(q.questionImageUrl)) {
            docPayload.questionImageUrl = sanitizeMediaUrl(q.questionImageUrl);
          }
          if (Array.isArray(q.optionImages) && q.optionImages.some(Boolean)) {
            docPayload.optionImages = q.optionImages.slice(0, 6).map((u) => sanitizeMediaUrl(u));
          }
          if (typeof q.weight === 'number' && q.weight >= 0 && q.weight <= 100) {
            docPayload.weight = q.weight;
          }
          if (q.source) docPayload.source = clampStr(q.source, 200);
          b.set(doc(db, 'subjects', newSid, 'questions', q.id || `bak_${idx + 1}`), docPayload);
        })
      );
    }
    count++;
  }
  return count;
}

export const SHARED_PORTAL_ORIGIN = 'https://ais-pre-o5uko6vjvz5ixkh47cytxk-88900774945.asia-northeast1.run.app';
export const DEV_PORTAL_ORIGIN = 'https://ais-dev-o5uko6vjvz5ixkh47cytxk-88900774945.asia-northeast1.run.app';
export const FIREBASE_HOSTING_ORIGIN = 'https://bamboo-temple-hw2pc.web.app';
export const FALLBACK_PORTAL_ORIGIN = SHARED_PORTAL_ORIGIN;

export function getLatestSharedOrigin(): string {
  if (typeof window !== 'undefined' && window.location?.origin) {
    const origin = window.location.origin;
    if (/^https:\/\/ais-pre-/i.test(origin)) {
      return origin;
    }
    if (/^https:\/\/ais-dev-/i.test(origin)) {
      return origin.replace(/^https:\/\/ais-dev-/i, 'https://ais-pre-');
    }
  }
  return SHARED_PORTAL_ORIGIN;
}

export function getPortalOrigin(customOrigin?: string): string {
  const custom = String(customOrigin || '').trim().replace(/\/+$/, '');
  if (custom && /^https?:\/\//i.test(custom)) {
    return custom;
  }
  if (typeof window !== 'undefined' && window.location?.protocol?.startsWith('http')) {
    return window.location.origin;
  }
  return FALLBACK_PORTAL_ORIGIN;
}

export type HtmlPortalTabKey =
  | 'all'
  | 'super_admin'
  | 'panel_guru'
  | 'kontrol_ujian'
  | 'portal_siswa';

export function getPortalTabUrl(
  tab?: HtmlPortalTabKey,
  customOrigin?: string,
  isolated = false
): string {
  const origin = getPortalOrigin(customOrigin);
  if (!tab || tab === 'all') return `${origin}/`;
  return isolated ? `${origin}/?tab=${tab}&isolated=1` : `${origin}/?tab=${tab}`;
}

export interface PortalHtmlDescriptor {
  key: HtmlPortalTabKey;
  filename: string;
  title: string;
  badge: string;
  desc: string;
  url: string;
  isolated?: boolean;
}

export function getAllPortalHtmlDescriptors(customOrigin?: string): PortalHtmlDescriptor[] {
  return [
    {
      key: 'portal_siswa',
      filename: 'portal_siswa_tka.html',
      title: 'Portal Siswa Mandiri (Tanpa Tab Lain)',
      badge: 'PORTAL SISWA MANDIRI',
      desc: 'Tab terpisah khusus peserta ujian tanpa tab lain sehingga kursor siswa tidak bisa berpindah ke tab mana pun.',
      url: getPortalTabUrl('portal_siswa', customOrigin, true),
      isolated: true,
    },
    {
      key: 'kontrol_ujian',
      filename: 'kontrol_ujian_pid_tka.html',
      title: 'Layar Kontrol via PID (Tanpa Tab Lain)',
      badge: 'LAYAR KONTROL PID',
      desc: 'Tab terpisah khusus layar PID / monitor pengawas tanpa tab lain, menampilkan pantauan ujian & nilai real-time.',
      url: getPortalTabUrl('kontrol_ujian', customOrigin, true),
      isolated: true,
    },
    {
      key: 'panel_guru',
      filename: 'panel_guru_tka.html',
      title: 'Panel Guru (Bank Soal & Rekap Nilai)',
      badge: 'GURU · LOGIN',
      desc: 'Langsung membuka tab Panel Guru untuk kelola bank soal, impor Excel, dan cetak rekap nilai TKA.',
      url: getPortalTabUrl('panel_guru', customOrigin),
      isolated: false,
    },
    {
      key: 'super_admin',
      filename: 'super_admin_tka.html',
      title: 'Super Admin (Pusat Kontrol Yayasan)',
      badge: 'SUPER ADMIN',
      desc: 'Langsung membuka tab Pusat Kontrol Portal Yayasan Giat Bangun Negeri (SMKS, SMPS, & SDS) termasuk akses tab Portal Siswa di portal utama.',
      url: getPortalTabUrl('super_admin', customOrigin),
      isolated: false,
    },
    {
      key: 'all',
      filename: 'yayasan_gbn_tka_semua_tab.html',
      title: 'Semua Tab (Portal Utama Terpadu)',
      badge: 'LENGKAP',
      desc: 'Membuka portal utama lengkap berisi semua tab (01 Super Admin, 02 Panel Guru, 03 Kontrol Ujian, & 04 Portal Siswa khusus Super Admin).',
      url: getPortalTabUrl('all', customOrigin),
      isolated: false,
    },
  ];
}

function escapeHtmlAttr(str: string): string {
  return String(str)
    .replace(/&/g, '&amp;')
    .replace(/"/g, '&quot;')
    .replace(/</g, '&lt;')
    .replace(/>/g, '&gt;');
}

export const STANDALONE_HTML_PATH = '/api/all-source/template';

export interface AllSourceSavedFileInfo {
  key: string;
  filename: string;
  title: string;
  isolated: boolean;
  sizeBytes: number;
  sha256?: string;
  updatedAt: string | null;
  ready: boolean;
}

export interface AllSourceStatusResponse {
  authorized: boolean;
  role: string;
  standaloneReady: boolean;
  builtAt: string | null;
  files: AllSourceSavedFileInfo[];
}

export async function fetchAllSourceStatus(idToken?: string): Promise<AllSourceStatusResponse | null> {
  try {
    if (typeof window === 'undefined' || window.location?.protocol === 'file:' || !idToken) {
      return null;
    }
    const res = await fetch(`/api/all-source/status?v=${Date.now()}`, {
      cache: 'no-store',
      headers: {
        Authorization: `Bearer ${idToken}`,
      },
    });
    if (!res.ok) return null;
    return (await res.json()) as AllSourceStatusResponse;
  } catch {
    return null;
  }
}

export async function fetchSavedAllSourceHtml(
  filename: string,
  idToken?: string
): Promise<string | null> {
  try {
    if (typeof window === 'undefined' || window.location?.protocol === 'file:' || !idToken) {
      return null;
    }
    const res = await fetch(`/api/all-source/files/${encodeURIComponent(filename)}?v=${Date.now()}`, {
      cache: 'no-store',
      headers: {
        Authorization: `Bearer ${idToken}`,
      },
    });
    if (!res.ok) return null;
    const text = await res.text();
    if (!text.includes('__TKA_DEFAULT_TAB__')) return null;
    return text;
  } catch {
    return null;
  }
}

export async function fetchStandaloneHtmlTemplate(idToken?: string): Promise<string | null> {
  try {
    if (typeof window === 'undefined' || window.location?.protocol === 'file:' || !idToken) {
      return null;
    }
    const res = await fetch(`${STANDALONE_HTML_PATH}?v=${Date.now()}`, {
      cache: 'no-store',
      headers: {
        Authorization: `Bearer ${idToken}`,
      },
    });
    if (!res.ok) return null;
    const text = await res.text();
    if (!text.includes('__TKA_DEFAULT_TAB__') || !text.includes('__TKA_ISOLATED__')) return null;
    return text;
  } catch {
    return null;
  }
}

export function buildStandaloneHtmlForTab(
  template: string,
  tab: HtmlPortalTabKey,
  isolated = false
): string {
  const targetTab = tab === 'all' ? 'super_admin' : tab;
  let out = template.replace(
    /\/\*__TKA_TAB_START__\*\/"[a-z_]+"\/\*__TKA_TAB_END__\*\//,
    `/*__TKA_TAB_START__*/"${targetTab}"/*__TKA_TAB_END__*/`
  );
  if (/\/\*__TKA_ISO_START__\*\/(?:true|false)\/\*__TKA_ISO_END__\*\//.test(out)) {
    out = out.replace(
      /\/\*__TKA_ISO_START__\*\/(?:true|false)\/\*__TKA_ISO_END__\*\//,
      `/*__TKA_ISO_START__*/${isolated ? 'true' : 'false'}/*__TKA_ISO_END__*/`
    );
  } else if (isolated) {
    out = out.replace(
      'window.__TKA_DEFAULT_TAB__',
      `window.__TKA_ISOLATED__ = true;\n      window.__TKA_DEFAULT_TAB__`
    );
  }
  const titleByTab: Record<HtmlPortalTabKey, string> = {
    portal_siswa: isolated
      ? 'Portal Siswa Mandiri — Yayasan Giat Bangun Negeri'
      : 'Portal Siswa TKA — Yayasan Giat Bangun Negeri',
    kontrol_ujian: isolated
      ? 'Layar Kontrol via PID — Yayasan Giat Bangun Negeri'
      : 'Kontrol Ujian TKA — Yayasan Giat Bangun Negeri',
    panel_guru: 'Panel Guru TKA — Yayasan Giat Bangun Negeri',
    super_admin: 'Super Admin Portal TKA — Yayasan Giat Bangun Negeri',
    all: 'Portal Terpadu TKA — Yayasan Giat Bangun Negeri',
  };
  const nextTitle = titleByTab[tab] || titleByTab.all;
  out = out.replace(/<title>[^<]*<\/title>/i, `<title>${escapeHtmlAttr(nextTitle)}</title>`);
  return out;
}

export function buildPortalHtmlFile(desc: PortalHtmlDescriptor, customOrigin?: string): string {
  const origin = getPortalOrigin(customOrigin);
  const isIsolated = Boolean(desc.isolated);
  const safeTargetUrl = escapeHtmlAttr(desc.url);
  const safeAllUrl = escapeHtmlAttr(`${origin}/`);
  const safeAdminUrl = escapeHtmlAttr(`${origin}/?tab=super_admin`);
  const safeGuruUrl = escapeHtmlAttr(`${origin}/?tab=panel_guru`);
  const safeKontrolUtamaUrl = escapeHtmlAttr(`${origin}/?tab=kontrol_ujian`);
  const safeSiswaUtamaUrl = escapeHtmlAttr(`${origin}/?tab=portal_siswa`);
  const safeKontrolIsolatedUrl = escapeHtmlAttr(`${origin}/?tab=kontrol_ujian&isolated=1`);
  const safeSiswaIsolatedUrl = escapeHtmlAttr(`${origin}/?tab=portal_siswa&isolated=1`);
  const safeTitle = escapeHtmlAttr(desc.title);
  const safeDesc = escapeHtmlAttr(desc.desc);
  const safeBadge = escapeHtmlAttr(desc.badge);
  const tabsSectionHtml = isIsolated
    ? ''
    : `
      <div class="tabs" aria-label="Tautan Tab Portal Lainnya">
        <a class="tab-link ${desc.key === 'super_admin' ? 'active' : ''}" href="${safeAdminUrl}">01 Super Admin</a>
        <a class="tab-link ${desc.key === 'panel_guru' ? 'active' : ''}" href="${safeGuruUrl}">02 Panel Guru</a>
        <a class="tab-link" href="${safeKontrolUtamaUrl}">03 Kontrol Ujian</a>
        <a class="tab-link" href="${safeSiswaUtamaUrl}">04 Portal Siswa (Super Admin)</a>
        <a class="tab-link ${desc.key === 'kontrol_ujian' ? 'active' : ''}" href="${safeKontrolIsolatedUrl}">Layar Kontrol via PID</a>
        <a class="tab-link ${desc.key === 'portal_siswa' ? 'active' : ''}" href="${safeSiswaIsolatedUrl}">Portal Siswa Mandiri</a>
        <a class="tab-link ${desc.key === 'all' ? 'active' : ''}" href="${safeAllUrl}">Semua Tab Portal</a>
      </div>`;

  return `<!doctype html>
<html lang="id">
<head>
  <meta charset="UTF-8" />
  <meta name="viewport" content="width=device-width, initial-scale=1.0, viewport-fit=cover" />
  <meta name="theme-color" content="#0f172a" />
  <title>${safeTitle} — Yayasan Giat Bangun Negeri</title>
  <style>
    *, *::before, *::after { box-sizing: border-box; }
    html, body {
      margin: 0;
      padding: 0;
      min-height: 100%;
      font-family: system-ui, -apple-system, BlinkMacSystemFont, "Segoe UI", Roboto, sans-serif;
      background: #0f172a;
      color: #0f172a;
      -webkit-text-size-adjust: 100%;
      text-size-adjust: 100%;
    }
    body {
      background: linear-gradient(160deg, #0f172a 0%, #134e4a 35%, #f1f5f9 78%, #f8fafc 100%);
      display: flex;
      align-items: center;
      justify-content: center;
      padding: max(16px, env(safe-area-inset-top)) 16px max(24px, env(safe-area-inset-bottom));
    }
    .wrap { width: 100%; max-width: 580px; }
    .card {
      background: #ffffff;
      border: 1px solid #e2e8f0;
      border-radius: 20px;
      padding: 24px;
      box-shadow: 0 24px 48px rgba(15, 23, 42, 0.22);
    }
    .brand {
      text-align: center;
      padding-bottom: 14px;
      border-bottom: 1px solid #e2e8f0;
    }
    .brand-title {
      font-size: 13px;
      font-weight: 800;
      letter-spacing: 0.06em;
      color: #0f766e;
      text-transform: uppercase;
    }
    .badge {
      display: inline-block;
      margin-top: 10px;
      background: #ccfbf1;
      color: #115e59;
      font-size: 11px;
      font-weight: 800;
      letter-spacing: 0.06em;
      padding: 4px 12px;
      border-radius: 999px;
      text-transform: uppercase;
    }
    h1 {
      margin: 10px 0 6px;
      font-size: 20px;
      line-height: 1.3;
      color: #0f172a;
      text-align: center;
    }
    .sub {
      margin: 0;
      font-size: 13px;
      line-height: 1.55;
      color: #475569;
      text-align: center;
    }
    .btn {
      display: flex;
      align-items: center;
      justify-content: center;
      width: 100%;
      min-height: 48px;
      padding: 12px 16px;
      border-radius: 12px;
      font-size: 14px;
      font-weight: 700;
      text-decoration: none;
      text-align: center;
      cursor: pointer;
      border: 1px solid transparent;
      touch-action: manipulation;
      margin-top: 12px;
    }
    .btn-primary { background: #0f766e; color: #ffffff; }
    .btn-primary:hover { background: #115e59; }
    .btn-secondary { background: #f1f5f9; color: #0f172a; border-color: #cbd5e1; }
    .btn-secondary:hover { background: #e2e8f0; }
    .tabs {
      display: grid;
      grid-template-columns: repeat(2, minmax(0, 1fr));
      gap: 8px;
      margin-top: 12px;
    }
    @media (max-width: 440px) {
      .tabs { grid-template-columns: 1fr; }
    }
    .tab-link {
      display: block;
      padding: 11px 12px;
      border-radius: 10px;
      border: 1px solid #cbd5e1;
      background: #f8fafc;
      color: #0f172a;
      font-size: 12px;
      font-weight: 700;
      text-decoration: none;
      text-align: center;
      touch-action: manipulation;
    }
    .tab-link.active {
      background: #ecfdf5;
      border-color: #10b981;
      color: #065f46;
    }
    .url-box {
      margin-top: 14px;
      background: #f8fafc;
      border: 1px dashed #cbd5e1;
      border-radius: 12px;
      padding: 10px 12px;
      font-family: ui-monospace, SFMono-Regular, Menlo, Consolas, monospace;
      font-size: 11px;
      word-break: break-all;
      color: #334155;
    }
    .copy-msg {
      margin-top: 6px;
      font-size: 12px;
      font-weight: 700;
      color: #0f766e;
      min-height: 16px;
      text-align: center;
    }
    .note {
      margin-top: 14px;
      padding: 12px;
      border-radius: 12px;
      background: #fffbeb;
      border: 1px solid #fde68a;
      color: #78350f;
      font-size: 12px;
      line-height: 1.55;
    }
    details { margin-top: 14px; }
    summary { font-size: 12px; font-weight: 700; cursor: pointer; color: #334155; }
    pre {
      margin: 8px 0 0;
      background: #f1f5f9;
      padding: 10px;
      border-radius: 10px;
      font-size: 11px;
      overflow-x: auto;
    }
  </style>
</head>
<body>
  <main class="wrap">
    <section class="card">
      <div class="brand">
        <div class="brand-title">YAYASAN GIAT BANGUN NEGERI · PORTAL TERPADU TKA</div>
        <div class="badge">${safeBadge}</div>
        <h1>${safeTitle}</h1>
        <p class="sub">${safeDesc}</p>
      </div>

      <a class="btn btn-primary" href="${safeTargetUrl}" target="_top">Buka ${safeTitle} Sekarang &rarr;</a>
      ${isIsolated ? '' : `<a class="btn btn-secondary" href="${safeTargetUrl}" target="_blank" rel="noopener noreferrer">Buka di Tab Browser Baru</a>`}
      <button type="button" class="btn btn-secondary" onclick="copyTargetUrl()">Salin Tautan Akses</button>
      <div id="copyStatus" class="copy-msg" aria-live="polite"></div>

      ${tabsSectionHtml}

      <div class="url-box" id="targetUrlBox">${safeTargetUrl}</div>

      <div class="note">
        <strong>Kompatibel di Semua Peramban (Android Chrome, iPhone Safari, Edge, Firefox, Laptop &amp; Tablet):</strong><br />
        Ketuk tombol hijau di atas untuk masuk langsung. Jika file HTML dibuka dari aplikasi File/WhatsApp dan tidak otomatis terbuka, ketuk <strong>Salin Tautan Akses</strong> lalu tempel di Google Chrome atau Safari.
      </div>
    </section>
  </main>
  <script>
    function copyTargetUrl() {
      var text = ${JSON.stringify(desc.url)};
      var status = document.getElementById('copyStatus');
      function done(ok) {
        if (status) status.textContent = ok ? 'Tautan berhasil disalin! Tempel di Safari atau Chrome.' : 'Silakan salin tautan pada kotak di bawah.';
      }
      if (navigator.clipboard && navigator.clipboard.writeText) {
        navigator.clipboard.writeText(text).then(function() { done(true); }).catch(fallbackCopy);
      } else {
        fallbackCopy();
      }
      function fallbackCopy() {
        try {
          var ta = document.createElement('textarea');
          ta.value = text;
          ta.setAttribute('readonly', '');
          ta.style.position = 'fixed';
          ta.style.opacity = '0';
          document.body.appendChild(ta);
          ta.focus();
          ta.select();
          var ok = document.execCommand('copy');
          document.body.removeChild(ta);
          done(Boolean(ok));
        } catch (e) {
          done(false);
        }
      }
    }
  </script>
</body>
</html>`;
}

export async function copyTextUniversal(text: string): Promise<boolean> {
  try {
    if (typeof navigator !== 'undefined' && navigator.clipboard?.writeText) {
      await navigator.clipboard.writeText(text);
      return true;
    }
  } catch {
    // Fallback below
  }
  try {
    const ta = document.createElement('textarea');
    ta.value = text;
    ta.setAttribute('readonly', '');
    ta.style.position = 'fixed';
    ta.style.opacity = '0';
    ta.style.left = '-9999px';
    document.body.appendChild(ta);
    ta.focus();
    ta.select();
    const ok = document.execCommand('copy');
    ta.remove();
    return Boolean(ok);
  } catch {
    return false;
  }
}

export function downloadKioskBat(): void {
  const targetUrl = getPortalTabUrl('portal_siswa', undefined, true);
  const batLines = [
    '@echo off',
    'title ExamBrowser Chrome - Ulangan TKA Yayasan Giat Bangun Negeri',
    `set "EXAM_URL=${targetUrl}"`,
    'taskkill /F /IM chrome.exe >nul 2>&1',
    'timeout /t 1 /nobreak >nul',
    'set "CHROME="',
    'if exist "%ProgramFiles%\\Google\\Chrome\\Application\\chrome.exe" set "CHROME=%ProgramFiles%\\Google\\Chrome\\Application\\chrome.exe"',
    'if exist "%ProgramFiles(x86)%\\Google\\Chrome\\Application\\chrome.exe" set "CHROME=%ProgramFiles(x86)%\\Google\\Chrome\\Application\\chrome.exe"',
    'if exist "%LocalAppData%\\Google\\Chrome\\Application\\chrome.exe" set "CHROME=%LocalAppData%\\Google\\Chrome\\Application\\chrome.exe"',
    'if "%CHROME%"=="" ( echo Google Chrome tidak ditemukan. & pause & exit /b 1 )',
    'start "" "%CHROME%" --kiosk "%EXAM_URL%" --no-first-run --no-default-browser-check --disable-pinch --overscroll-history-navigation=0 --disable-features=TranslateUI',
    'exit /b 0',
  ].join('\r\n');
  triggerBlobDownload(batLines, 'ExamBrowser_Chrome_TKA.bat', 'text/plain;charset=utf-8');
}

export function triggerBlobDownload(content: string, filename: string, mime: string): void {
  const url = URL.createObjectURL(new Blob([content], { type: mime }));
  const a = document.createElement('a');
  a.href = url;
  a.download = filename;
  a.rel = 'noopener noreferrer';
  a.style.display = 'none';
  document.body.appendChild(a);
  a.click();
  setTimeout(() => {
    a.remove();
    URL.revokeObjectURL(url);
  }, 60000);
}

export function exportExcelTemplate(): void {
  const inputSoalAoa = [
    [
      'ID_SOAL',
      'JENIS_SOAL',
      'KELAS',
      'MAPEL',
      'PERTANYAAN',
      'GAMBAR_SOAL',
      'OPSI_A',
      'GAMBAR_OPSI_A',
      'OPSI_B',
      'GAMBAR_OPSI_B',
      'OPSI_C',
      'GAMBAR_OPSI_C',
      'OPSI_D',
      'GAMBAR_OPSI_D',
      'OPSI_E',
      'GAMBAR_OPSI_E',
      'KUNCI_JAWABAN',
      'PEMBAHASAN',
      'BOBOT',
      'SUMBER_SOAL',
    ],
    [
      'SMKS-TKA-001',
      'PGB',
      'X',
      'Matematika',
      'Sebuah resistor memiliki nilai hambatan 470 Ohm dengan toleransi 5%. Jika dirangkai paralel dengan resistor identik, berapakah hambatan penggantinya?',
      '',
      '117,5 Ohm',
      '',
      '235 Ohm',
      '',
      '470 Ohm',
      '',
      '940 Ohm',
      '',
      '1.410 Ohm',
      '',
      'B',
      'Dua resistor identik 470 Ohm dirangkai paralel menghasilkan Rp = 470 / 2 = 235 Ohm.',
      1,
      'Modul TKA SMKS GBN',
    ],
    [
      'SMKS-TKA-002',
      'PGB',
      'X',
      'Dasar Dasar Desain Komunikasi Visual',
      'Perhatikan gambar komponen elektronika berikut. Manakah simbol/komponen yang merupakan KAPASITOR?',
      '',
      'Komponen A',
      'kapasitor.png',
      'Komponen B',
      'resistor.png',
      'Komponen C',
      'dioda.png',
      'Komponen D',
      'induktor.png',
      'Komponen E',
      'transistor.png',
      'A',
      'Kapasitor disimbolkan dua pelat sejajar yang menyimpan muatan listrik.',
      1,
      'Bank Soal Produktif',
    ],
    [
      'SMKS-TKA-003',
      'PGK',
      'XI',
      'Teknik Komputer & HP',
      'Perhatikan gambar blok rangkaian catu daya ponsel berikut. Pernyataan manakah yang BENAR mengenai jalur VBAT dan IC Power? (Pilih semua yang benar)',
      'diagram_ic_power.png',
      'Jalur VBAT menyuplai tegangan utama dari baterai ke IC Power',
      '',
      'IC Power selalu memutus arus layar secara permanen saat baterai penuh',
      '',
      'Kapasitor filter berfungsi meredam riak tegangan pada jalur suplai',
      '',
      'Pengukuran resistansi jalur VBAT dilakukan dengan multimeter pada skala Ohm',
      '',
      'Komponen sekering boleh diganti kawat tembaga tebal permanen',
      '',
      'A,C,D',
      'Jalur VBAT masuk ke IC Power melalui kapasitor filter dan dapat diukur resistansinya memakai multimeter.',
      2,
      'Asesmen Bengkel',
    ],
    [
      'SMKS-TKA-004',
      'BS',
      'XII',
      'Informatika',
      'Cermatilah skenario jaringan komputer lokal (LAN) berikut, lalu tentukan apakah setiap pernyataan pada sheet PERNYATAAN_BS bernilai BENAR atau SALAH.',
      'topologi_lan.png',
      '',
      '',
      '',
      '',
      '',
      '',
      '',
      '',
      '',
      '',
      'LIHAT_PERNYATAAN_BS',
      'Setiap pernyataan pada sheet PERNYATAAN_BS dinilai sesuai protokol TCP/IP dan fungsi switch/router.',
      2,
      'TKA Terpadu',
    ],
  ];

  const pernyataanBsAoa = [
    ['ID_SOAL', 'NO_PERNYATAAN', 'PERNYATAAN', 'GAMBAR_PERNYATAAN', 'KUNCI_JAWABAN'],
    [
      'SMKS-TKA-004',
      1,
      'Switch Layer-2 meneruskan frame berdasarkan alamat MAC tujuan.',
      '',
      'BENAR',
    ],
    [
      'SMKS-TKA-004',
      2,
      'Alamat IP privat kelas C 192.168.1.1 dapat langsung dirutekan di internet publik tanpa NAT.',
      '',
      'SALAH',
    ],
    [
      'SMKS-TKA-004',
      3,
      'Kabel UTP kategori 6 mendukung kecepatan transfer Gigabit Ethernet hingga 100 meter.',
      'kabel_utp_cat6.png',
      'BENAR',
    ],
  ];

  const petunjukAoa = [
    ['PETUNJUK PENGISIAN TEMPLATE INPUT SOAL TKA TERPADU (SATU TEMPLATE UNTUK SEMUA JENIS SOAL)'],
    ['1. SATU FILE TEMPLATE', 'Gunakan hanya satu file Excel ini untuk menginput PGB, PGK, BS, dan soal bergambar sekaligus.'],
    ['2. SHEET INPUT_SOAL', 'Berisi daftar seluruh butir soal (PGB, PGK, BS). Kolom ID_SOAL wajib unik bila diisi (terutama wajib diisi untuk soal BS agar terhubung ke sheet PERNYATAAN_BS).'],
    ['3. JENIS_SOAL = PGB', 'Pilihan Ganda Biasa. Isi OPSI_A s.d. OPSI_D/E (atau GAMBAR_OPSI_A..E). Isi KUNCI_JAWABAN dengan 1 huruf, misal: A, B, C, D, atau E.'],
    ['4. JENIS_SOAL = PGK', 'Pilihan Ganda Kompleks. Peserta dapat memilih lebih dari satu jawaban. Isi KUNCI_JAWABAN dipisah koma, misal: A,C atau A,C,D.'],
    ['5. JENIS_SOAL = BS', 'Pernyataan Benar/Salah. Isi pertanyaan induk di INPUT_SOAL dengan ID_SOAL (misal SMKS-TKA-004), lalu isi daftar pernyataannya pada sheet PERNYATAAN_BS memakai ID_SOAL yang sama dan KUNCI_JAWABAN = BENAR atau SALAH.'],
    ['6. SOAL & OPSI BERGAMBAR', 'Kolom GAMBAR_SOAL, GAMBAR_OPSI_A..E, dan GAMBAR_PERNYATAAN diisi nama file gambar (contoh: kapasitor.png) yang sudah diunggah di Pustaka Media aplikasi, ATAU URL https:// yang valid. Format didukung: JPG/JPEG, PNG, WEBP. Jangan tempel gambar langsung ke sel Excel.'],
    ['7. OPSI HANYA GAMBAR', 'Jika pilihan jawaban hanya berupa gambar (tanpa teks), kolom OPSI_A..E boleh dikosongkan selama GAMBAR_OPSI_A..E terisi.'],
    ['8. BOBOT & SUMBER_SOAL', 'BOBOT bersifat opsional (angka positif, default = 1). SUMBER_SOAL opsional sebagai catatan asal soal.'],
  ];

  try {
    const wb = XLSX.utils.book_new();
    const wsInput = XLSX.utils.aoa_to_sheet(inputSoalAoa);
    wsInput['!cols'] = [
      { wch: 16 }, { wch: 11 }, { wch: 8 }, { wch: 24 }, { wch: 46 }, { wch: 22 },
      { wch: 24 }, { wch: 20 }, { wch: 24 }, { wch: 20 }, { wch: 24 }, { wch: 20 },
      { wch: 24 }, { wch: 20 }, { wch: 24 }, { wch: 20 }, { wch: 18 }, { wch: 34 },
      { wch: 8 }, { wch: 20 },
    ];
    const wsBs = XLSX.utils.aoa_to_sheet(pernyataanBsAoa);
    wsBs['!cols'] = [{ wch: 16 }, { wch: 15 }, { wch: 52 }, { wch: 24 }, { wch: 16 }];
    const wsGuide = XLSX.utils.aoa_to_sheet(petunjukAoa);
    wsGuide['!cols'] = [{ wch: 26 }, { wch: 96 }];

    XLSX.utils.book_append_sheet(wb, wsInput, 'INPUT_SOAL');
    XLSX.utils.book_append_sheet(wb, wsBs, 'PERNYATAAN_BS');
    XLSX.utils.book_append_sheet(wb, wsGuide, 'PETUNJUK');
    XLSX.writeFile(wb, 'TEMPLATE_INPUT_SOAL_TKA_TERPADU.xlsx');
  } catch {
    triggerBlobDownload(
      '\uFEFF' + inputSoalAoa.map((r) => r.join(';')).join('\r\n'),
      'TEMPLATE_INPUT_SOAL_TKA_TERPADU.csv',
      'text/csv;charset=utf-8'
    );
  }
}

export function parseCsvMatrix(txt: string): string[][] {
  const lines = String(txt || '')
    .replace(/^\uFEFF/, '')
    .split(/\r?\n/)
    .filter((l) => l.trim() !== '');
  if (!lines.length) return [];
  const first = lines[0];
  const delim =
    first.split(';').length > first.split(',').length
      ? ';'
      : first.split('\t').length > first.split(',').length
      ? '\t'
      : ',';
  return lines.map((line) => {
    const cells: string[] = [];
    let cur = '';
    let inQ = false;
    for (let i = 0; i < line.length; i++) {
      const ch = line[i];
      if (ch === '"') {
        if (inQ && line[i + 1] === '"') {
          cur += '"';
          i++;
        } else {
          inQ = !inQ;
        }
      } else if (ch === delim && !inQ) {
        cells.push(cur.trim());
        cur = '';
      } else {
        cur += ch;
      }
    }
    cells.push(cur.trim());
    return cells;
  });
}

export interface ParsedExcelQuestion {
  externalId?: string;
  text: string;
  options: string[];
  optionImages?: string[];
  questionImageUrl?: string;
  answer: number;
  questionType?: QuestionType;
  correctAnswers?: number[];
  explanation?: string;
  weight?: number;
  source?: string;
  kelasHint?: string;
  subjectHint?: string;
  mediaRefsUnresolved?: string[];
  rowIndex?: number;
}

export interface ExcelRowIssue {
  sheet: string;
  row: number;
  idSoal?: string;
  severity: 'error' | 'warning';
  message: string;
}

export interface SpreadsheetImportResult {
  questions: ParsedExcelQuestion[];
  errors: ExcelRowIssue[];
  warnings: ExcelRowIssue[];
  detectedFormat: 'terpadu' | 'legacy';
}

export interface MediaLookupOptions {
  mediaByFilename?: Map<string, string>;
  targetKelas?: string;
  targetSubject?: string;
}

function normHeader(v: unknown): string {
  return String(v ?? '')
    .trim()
    .toLowerCase()
    .replace(/[_-]+/g, ' ')
    .replace(/\s+/g, ' ');
}

function normalizeImageFilenameKey(raw: string): string {
  const base = String(raw || '')
    .trim()
    .replace(/\\/g, '/')
    .split('/')
    .pop() || '';
  return base.trim().toLowerCase();
}

function resolveExcelMediaValue(
  rawVal: unknown,
  mediaByFilename?: Map<string, string>
): { url: string; unresolvedRef?: string; error?: string } {
  const raw = String(rawVal ?? '').trim();
  if (!raw) return { url: '' };
  if (/^data:|^javascript:|^vbscript:/i.test(raw)) {
    return {
      url: '',
      error:
        'Kolom gambar tidak boleh berisi base64/skrip mentah. Gunakan nama file yang diunggah di Pustaka Media atau URL HTTPS.',
    };
  }
  if (isValidMediaUrl(raw)) {
    return { url: sanitizeMediaUrl(raw) };
  }
  const key = normalizeImageFilenameKey(raw);
  if (!/\.(jpg|jpeg|png|webp)$/i.test(key)) {
    return {
      url: '',
      error: `Referensi gambar "${raw}" harus berformat .jpg/.jpeg/.png/.webp atau berupa URL https:// yang valid.`,
    };
  }
  if (mediaByFilename) {
    const exact = mediaByFilename.get(key);
    if (exact) return { url: exact };
    const stem = key.replace(/\.[^.]+$/, '');
    const byStem = mediaByFilename.get(stem);
    if (byStem) return { url: byStem };
  }
  return {
    url: '',
    unresolvedRef: key,
  };
}

function parseJenisSoalToken(raw: unknown): QuestionType | 'INVALID' {
  const n = normHeader(raw);
  if (!n || n === 'pg' || n === 'pgb' || n === 'pilihan ganda biasa' || n === 'pilihan ganda') {
    return 'pg';
  }
  if (n === 'pgk' || n === 'pg kompleks' || n === 'pilihan ganda kompleks') {
    return 'pg_kompleks';
  }
  if (n === 'bs' || n === 'benar salah' || n === 'benar/salah' || n === 'pernyataan benar salah') {
    return 'benar_salah';
  }
  return 'INVALID';
}

function parseBsKeyValue(raw: unknown): 0 | 1 | null {
  const s = String(raw ?? '').trim().toUpperCase();
  if (['B', 'BENAR', 'TRUE', 'T', '1', 'YA'].includes(s)) return 1;
  if (['S', 'SALAH', 'FALSE', 'F', '0', 'TIDAK'].includes(s)) return 0;
  return null;
}

interface BsStatementEntry {
  rowNum: number;
  no: number;
  text: string;
  imageRaw: string;
  keyVal: 0 | 1 | null;
}

function parseTerpaduSheets(
  inputRows: unknown[][],
  bsRows: unknown[][],
  options?: MediaLookupOptions
): SpreadsheetImportResult {
  const errors: ExcelRowIssue[] = [];
  const warnings: ExcelRowIssue[] = [];
  const questions: ParsedExcelQuestion[] = [];

  // Map header columns for INPUT_SOAL
  let hRowIdx = 0;
  let colMap = new Map<string, number>();
  for (let r = 0; r < Math.min(inputRows.length, 6); r++) {
    const hdr = (inputRows[r] || []).map(normHeader);
    if (hdr.includes('pertanyaan') && (hdr.includes('jenis soal') || hdr.includes('opsi a') || hdr.includes('id soal'))) {
      hRowIdx = r;
      hdr.forEach((name, idx) => {
        if (name && !colMap.has(name)) colMap.set(name, idx);
      });
      break;
    }
  }

  const getCol = (aliases: string[]): number => {
    for (const a of aliases) {
      const idx = colMap.get(normHeader(a));
      if (idx !== undefined) return idx;
    }
    return -1;
  };

  const cId = getCol(['ID_SOAL', 'ID SOAL', 'ID']);
  const cJenis = getCol(['JENIS_SOAL', 'JENIS SOAL', 'JENIS', 'TIPE SOAL', 'TIPE']);
  const cKelas = getCol(['KELAS']);
  const cMapel = getCol(['MAPEL', 'MATA PELAJARAN']);
  const cTanya = getCol(['PERTANYAAN', 'SOAL', 'TEKS SOAL']);
  const cImgSoal = getCol(['GAMBAR_SOAL', 'GAMBAR SOAL']);
  const cOptCols = [
    { opt: getCol(['OPSI_A', 'OPSI A', 'A']), img: getCol(['GAMBAR_OPSI_A', 'GAMBAR OPSI A', 'GAMBAR_A', 'GAMBAR A']) },
    { opt: getCol(['OPSI_B', 'OPSI B', 'B']), img: getCol(['GAMBAR_OPSI_B', 'GAMBAR OPSI B', 'GAMBAR_B', 'GAMBAR B']) },
    { opt: getCol(['OPSI_C', 'OPSI C', 'C']), img: getCol(['GAMBAR_OPSI_C', 'GAMBAR OPSI C', 'GAMBAR_C', 'GAMBAR C']) },
    { opt: getCol(['OPSI_D', 'OPSI D', 'D']), img: getCol(['GAMBAR_OPSI_D', 'GAMBAR OPSI D', 'GAMBAR_D', 'GAMBAR D']) },
    { opt: getCol(['OPSI_E', 'OPSI E', 'E']), img: getCol(['GAMBAR_OPSI_E', 'GAMBAR OPSI E', 'GAMBAR_E', 'GAMBAR E']) },
    { opt: getCol(['OPSI_F', 'OPSI F', 'F']), img: getCol(['GAMBAR_OPSI_F', 'GAMBAR OPSI F', 'GAMBAR_F', 'GAMBAR F']) },
  ];
  const cKunci = getCol(['KUNCI_JAWABAN', 'KUNCI JAWABAN', 'KUNCI']);
  const cBahasan = getCol(['PEMBAHASAN', 'PENJELASAN']);
  const cBobot = getCol(['BOBOT', 'WEIGHT', 'SKOR']);
  const cSumber = getCol(['SUMBER_SOAL', 'SUMBER SOAL', 'SUMBER']);

  // Parse PERNYATAAN_BS sheet
  const bsStatementsById = new Map<string, BsStatementEntry[]>();
  if (bsRows.length > 1) {
    let bsHdrIdx = 0;
    const bsColMap = new Map<string, number>();
    for (let r = 0; r < Math.min(bsRows.length, 5); r++) {
      const hdr = (bsRows[r] || []).map(normHeader);
      if (hdr.includes('id soal') && hdr.includes('pernyataan')) {
        bsHdrIdx = r;
        hdr.forEach((n, i) => {
          if (n && !bsColMap.has(n)) bsColMap.set(n, i);
        });
        break;
      }
    }
    const bsCId = bsColMap.get('id soal') ?? 0;
    const bsCNo = bsColMap.get('no pernyataan') ?? 1;
    const bsCText = bsColMap.get('pernyataan') ?? 2;
    const bsCImg = bsColMap.get('gambar pernyataan') ?? 3;
    const bsCKey = bsColMap.get('kunci jawaban') ?? bsColMap.get('kunci') ?? 4;

    for (let r = bsHdrIdx + 1; r < bsRows.length; r++) {
      const row = bsRows[r] || [];
      if (row.every((cell) => String(cell ?? '').trim() === '')) continue;
      const idVal = clampStr(row[bsCId], 64).toUpperCase();
      const stmtText = clampStr(row[bsCText], 500);
      const stmtImg = String(row[bsCImg] ?? '').trim();
      const noVal = Number(row[bsCNo] || r - bsHdrIdx);
      const keyParsed = parseBsKeyValue(row[bsCKey]);

      if (!idVal) {
        errors.push({
          sheet: 'PERNYATAAN_BS',
          row: r + 1,
          severity: 'error',
          message: 'Kolom ID_SOAL wajib diisi agar pernyataan terhubung dengan sheet INPUT_SOAL.',
        });
        continue;
      }
      if (!stmtText && !stmtImg) {
        errors.push({
          sheet: 'PERNYATAAN_BS',
          row: r + 1,
          idSoal: idVal,
          severity: 'error',
          message: 'Teks PERNYATAAN atau GAMBAR_PERNYATAAN wajib diisi.',
        });
        continue;
      }
      if (keyParsed === null) {
        errors.push({
          sheet: 'PERNYATAAN_BS',
          row: r + 1,
          idSoal: idVal,
          severity: 'error',
          message: `KUNCI_JAWABAN "${String(row[bsCKey] ?? '')}" harus berupa BENAR atau SALAH.`,
        });
        continue;
      }

      const arr = bsStatementsById.get(idVal) || [];
      arr.push({
        rowNum: r + 1,
        no: Number.isFinite(noVal) ? noVal : arr.length + 1,
        text: stmtText,
        imageRaw: stmtImg,
        keyVal: keyParsed,
      });
      bsStatementsById.set(idVal, arr);
    }
  }

  const consumedBsIds = new Set<string>();
  const seenExternalIds = new Set<string>();

  for (let r = hRowIdx + 1; r < inputRows.length; r++) {
    const row = inputRows[r] || [];
    if (row.every((cell) => String(cell ?? '').trim() === '')) continue;
    const excelRowNum = r + 1;
    const rawId = cId >= 0 ? clampStr(row[cId], 64) : '';
    const normIdKey = rawId.toUpperCase();

    if (normIdKey) {
      if (seenExternalIds.has(normIdKey)) {
        warnings.push({
          sheet: 'INPUT_SOAL',
          row: excelRowNum,
          idSoal: rawId,
          severity: 'warning',
          message: `ID_SOAL "${rawId}" muncul lebih dari satu kali pada sheet INPUT_SOAL.`,
        });
      }
      seenExternalIds.add(normIdKey);
    }

    const qType = parseJenisSoalToken(cJenis >= 0 ? row[cJenis] : '');
    if (qType === 'INVALID') {
      errors.push({
        sheet: 'INPUT_SOAL',
        row: excelRowNum,
        idSoal: rawId,
        severity: 'error',
        message: `JENIS_SOAL "${String(row[cJenis] ?? '')}" tidak dikenali. Gunakan PGB, PGK, atau BS.`,
      });
      continue;
    }

    const text = cTanya >= 0 ? clampStr(row[cTanya], 2000) : '';
    if (!text) {
      errors.push({
        sheet: 'INPUT_SOAL',
        row: excelRowNum,
        idSoal: rawId,
        severity: 'error',
        message: 'Kolom PERTANYAAN wajib diisi.',
      });
      continue;
    }

    const kelasHint = cKelas >= 0 ? clampStr(row[cKelas], 20) : '';
    const subjectHint = cMapel >= 0 ? clampStr(row[cMapel], 140) : '';
    if (
      options?.targetKelas &&
      kelasHint &&
      kelasHint.toLowerCase() !== options.targetKelas.toLowerCase()
    ) {
      warnings.push({
        sheet: 'INPUT_SOAL',
        row: excelRowNum,
        idSoal: rawId,
        severity: 'warning',
        message: `Kolom KELAS="${kelasHint}" berbeda dengan kelas target aktif (${options.targetKelas}).`,
      });
    }
    if (
      options?.targetSubject &&
      subjectHint &&
      subjectHint.toLowerCase() !== options.targetSubject.toLowerCase()
    ) {
      warnings.push({
        sheet: 'INPUT_SOAL',
        row: excelRowNum,
        idSoal: rawId,
        severity: 'warning',
        message: `Kolom MAPEL="${subjectHint}" berbeda dengan mapel target aktif (${options.targetSubject}).`,
      });
    }

    const unresolvedRefs: string[] = [];
    const qImgRes = resolveExcelMediaValue(cImgSoal >= 0 ? row[cImgSoal] : '', options?.mediaByFilename);
    if (qImgRes.error) {
      errors.push({
        sheet: 'INPUT_SOAL',
        row: excelRowNum,
        idSoal: rawId,
        severity: 'error',
        message: `GAMBAR_SOAL: ${qImgRes.error}`,
      });
    } else if (qImgRes.unresolvedRef) {
      unresolvedRefs.push(qImgRes.unresolvedRef);
      warnings.push({
        sheet: 'INPUT_SOAL',
        row: excelRowNum,
        idSoal: rawId,
        severity: 'warning',
        message: `GAMBAR_SOAL "${qImgRes.unresolvedRef}" belum ditemukan di Pustaka Media. Unggah gambar agar muncul pada soal.`,
      });
    }

    const explanation = cBahasan >= 0 ? clampStr(row[cBahasan], 2000) : '';
    const source = cSumber >= 0 ? clampStr(row[cSumber], 200) : '';
    const rawWeight = cBobot >= 0 ? String(row[cBobot] ?? '').trim() : '';
    let weight = 1;
    if (rawWeight !== '') {
      const parsedW = Number(rawWeight.replace(',', '.'));
      if (!Number.isFinite(parsedW) || parsedW <= 0 || parsedW > 100) {
        errors.push({
          sheet: 'INPUT_SOAL',
          row: excelRowNum,
          idSoal: rawId,
          severity: 'error',
          message: `BOBOT "${rawWeight}" tidak valid (harus angka > 0 dan <= 100).`,
        });
        continue;
      }
      weight = parsedW;
    }

    if (qType === 'benar_salah') {
      const linked = normIdKey ? bsStatementsById.get(normIdKey) : undefined;
      if (linked && linked.length) {
        consumedBsIds.add(normIdKey);
        const sortedStmts = [...linked].sort((a, b) => a.no - b.no).slice(0, 6);
        if (linked.length > 6) {
          warnings.push({
            sheet: 'PERNYATAAN_BS',
            row: excelRowNum,
            idSoal: rawId,
            severity: 'warning',
            message: `Soal BS "${rawId}" memiliki ${linked.length} pernyataan; maksimal 6 pernyataan disimpan per soal.`,
          });
        }
        if (sortedStmts.length < 2) {
          errors.push({
            sheet: 'INPUT_SOAL',
            row: excelRowNum,
            idSoal: rawId,
            severity: 'error',
            message: `Soal BS membutuhkan minimal 2 pernyataan pada sheet PERNYATAAN_BS untuk ID_SOAL "${rawId}".`,
          });
          continue;
        }
        const stmtTexts: string[] = [];
        const stmtImgs: string[] = [];
        const stmtKeys: number[] = [];
        for (const st of sortedStmts) {
          const imRes = resolveExcelMediaValue(st.imageRaw, options?.mediaByFilename);
          if (imRes.error) {
            errors.push({
              sheet: 'PERNYATAAN_BS',
              row: st.rowNum,
              idSoal: rawId,
              severity: 'error',
              message: `GAMBAR_PERNYATAAN: ${imRes.error}`,
            });
          } else if (imRes.unresolvedRef) {
            unresolvedRefs.push(imRes.unresolvedRef);
            warnings.push({
              sheet: 'PERNYATAAN_BS',
              row: st.rowNum,
              idSoal: rawId,
              severity: 'warning',
              message: `GAMBAR_PERNYATAAN "${imRes.unresolvedRef}" belum ada di Pustaka Media.`,
            });
          }
          stmtTexts.push(st.text);
          stmtImgs.push(imRes.url || '');
          stmtKeys.push(st.keyVal === 1 ? 1 : 0);
        }
        const firstTrue = Math.max(0, stmtKeys.indexOf(1));
        questions.push({
          externalId: rawId || undefined,
          text,
          options: stmtTexts,
          optionImages: stmtImgs.some(Boolean) ? stmtImgs : undefined,
          questionImageUrl: qImgRes.url || undefined,
          answer: firstTrue,
          questionType: 'benar_salah',
          correctAnswers: stmtKeys,
          explanation,
          weight,
          source: source || undefined,
          kelasHint: kelasHint || undefined,
          subjectHint: subjectHint || undefined,
          mediaRefsUnresolved: unresolvedRefs.length ? unresolvedRefs : undefined,
          rowIndex: excelRowNum,
        });
        continue;
      }

      // Fallback: inline statements from OPSI_A..E + KUNCI_JAWABAN (e.g. B,S,B)
      const rawA = cKunci >= 0 ? String(row[cKunci] ?? '').trim() : '';
      const inlinePairs: Array<{ txt: string; img: string }> = [];
      for (const oc of cOptCols) {
        const txt = oc.opt >= 0 ? clampStr(row[oc.opt], 500) : '';
        const imgRes = resolveExcelMediaValue(oc.img >= 0 ? row[oc.img] : '', options?.mediaByFilename);
        if (imgRes.error) {
          errors.push({
            sheet: 'INPUT_SOAL',
            row: excelRowNum,
            idSoal: rawId,
            severity: 'error',
            message: imgRes.error,
          });
        } else if (imgRes.unresolvedRef) {
          unresolvedRefs.push(imgRes.unresolvedRef);
        }
        if (txt || imgRes.url || imgRes.unresolvedRef) {
          inlinePairs.push({ txt, img: imgRes.url || '' });
        }
      }
      if (inlinePairs.length < 2) {
        errors.push({
          sheet: 'INPUT_SOAL',
          row: excelRowNum,
          idSoal: rawId,
          severity: 'error',
          message: rawId
            ? `Pernyataan BS untuk ID_SOAL "${rawId}" belum ditemukan di sheet PERNYATAAN_BS (minimal 2 pernyataan).`
            : 'Soal BS wajib memiliki ID_SOAL dan minimal 2 baris di sheet PERNYATAAN_BS.',
        });
        continue;
      }
      const tokens = rawA.split(/[,;/\s]+/).map(parseBsKeyValue);
      if (tokens.length < inlinePairs.length || tokens.slice(0, inlinePairs.length).some((v) => v === null)) {
        errors.push({
          sheet: 'INPUT_SOAL',
          row: excelRowNum,
          idSoal: rawId,
          severity: 'error',
          message: 'Kunci BS inline harus berupa daftar BENAR/SALAH untuk setiap pernyataan (misal: B,S,B).',
        });
        continue;
      }
      const keysArr = inlinePairs.map((_, idx) => (tokens[idx] === 1 ? 1 : 0));
      questions.push({
        externalId: rawId || undefined,
        text,
        options: inlinePairs.map((p) => p.txt),
        optionImages: inlinePairs.some((p) => p.img) ? inlinePairs.map((p) => p.img) : undefined,
        questionImageUrl: qImgRes.url || undefined,
        answer: Math.max(0, keysArr.indexOf(1)),
        questionType: 'benar_salah',
        correctAnswers: keysArr,
        explanation,
        weight,
        source: source || undefined,
        kelasHint: kelasHint || undefined,
        subjectHint: subjectHint || undefined,
        mediaRefsUnresolved: unresolvedRefs.length ? unresolvedRefs : undefined,
        rowIndex: excelRowNum,
      });
      continue;
    }

    // PGB or PGK
    const compactedOpts: Array<{ origIdx: number; text: string; imgUrl: string }> = [];
    for (let oi = 0; oi < cOptCols.length; oi++) {
      const oc = cOptCols[oi];
      const oTxt = oc.opt >= 0 ? clampStr(row[oc.opt], 500) : '';
      const oImgRes = resolveExcelMediaValue(oc.img >= 0 ? row[oc.img] : '', options?.mediaByFilename);
      if (oImgRes.error) {
        errors.push({
          sheet: 'INPUT_SOAL',
          row: excelRowNum,
          idSoal: rawId,
          severity: 'error',
          message: `GAMBAR_OPSI_${OPT_KEYS[oi]}: ${oImgRes.error}`,
        });
      } else if (oImgRes.unresolvedRef) {
        unresolvedRefs.push(oImgRes.unresolvedRef);
        warnings.push({
          sheet: 'INPUT_SOAL',
          row: excelRowNum,
          idSoal: rawId,
          severity: 'warning',
          message: `GAMBAR_OPSI_${OPT_KEYS[oi]} "${oImgRes.unresolvedRef}" belum ditemukan di Pustaka Media.`,
        });
      }
      if (oTxt || oImgRes.url || oImgRes.unresolvedRef) {
        compactedOpts.push({ origIdx: oi, text: oTxt, imgUrl: oImgRes.url || '' });
      }
    }

    if (compactedOpts.length < 2) {
      errors.push({
        sheet: 'INPUT_SOAL',
        row: excelRowNum,
        idSoal: rawId,
        severity: 'error',
        message: 'Minimal 2 pilihan jawaban (teks atau gambar opsi) wajib diisi.',
      });
      continue;
    }

    const origToCompactIdx = new Map<number, number>();
    compactedOpts.forEach((entry, compactIdx) => origToCompactIdx.set(entry.origIdx, compactIdx));

    const rawA = cKunci >= 0 ? String(row[cKunci] ?? '').trim() : '';
    if (!rawA) {
      errors.push({
        sheet: 'INPUT_SOAL',
        row: excelRowNum,
        idSoal: rawId,
        severity: 'error',
        message: 'Kolom KUNCI_JAWABAN wajib diisi.',
      });
      continue;
    }

    const optTexts = compactedOpts.map((x) => x.text);
    const optImgs = compactedOpts.map((x) => x.imgUrl);

    if (qType === 'pg_kompleks') {
      const tokens = rawA
        .split(/[,;/\s]+/)
        .map((t) => t.trim().toUpperCase().replace(/[.):]+$/g, ''))
        .filter(Boolean);
      const mappedIdxs: number[] = [];
      let badToken = '';
      for (const tok of tokens) {
        const rawIdx = OPT_KEYS.includes(tok)
          ? OPT_KEYS.indexOf(tok)
          : /^\d+$/.test(tok)
          ? Number(tok) - 1
          : -1;
        const mapped = origToCompactIdx.get(rawIdx);
        if (mapped === undefined) {
          badToken = tok;
          break;
        }
        mappedIdxs.push(mapped);
      }
      const uniq = Array.from(new Set(mappedIdxs)).sort((a, b) => a - b);
      if (badToken || !uniq.length) {
        errors.push({
          sheet: 'INPUT_SOAL',
          row: excelRowNum,
          idSoal: rawId,
          severity: 'error',
          message: `KUNCI_JAWABAN PGK "${rawA}" tidak valid (gunakan huruf opsi dipisah koma, misal A,C,D).`,
        });
        continue;
      }
      if (uniq.length === 1) {
        warnings.push({
          sheet: 'INPUT_SOAL',
          row: excelRowNum,
          idSoal: rawId,
          severity: 'warning',
          message: 'Soal PGK hanya memiliki 1 kunci jawaban; disarankan minimal 2 kunci atau ubah ke PGB.',
        });
      }
      questions.push({
        externalId: rawId || undefined,
        text,
        options: optTexts,
        optionImages: optImgs.some(Boolean) ? optImgs : undefined,
        questionImageUrl: qImgRes.url || undefined,
        answer: uniq[0],
        questionType: 'pg_kompleks',
        correctAnswers: uniq,
        explanation,
        weight,
        source: source || undefined,
        kelasHint: kelasHint || undefined,
        subjectHint: subjectHint || undefined,
        mediaRefsUnresolved: unresolvedRefs.length ? unresolvedRefs : undefined,
        rowIndex: excelRowNum,
      });
      continue;
    }

    // PGB
    const up = rawA
      .toUpperCase()
      .replace(/^(OPSI|PILIHAN|JAWABAN)\s+/i, '')
      .replace(/[.):\s]+$/g, '');
    const rawAnsIdx = OPT_KEYS.includes(up)
      ? OPT_KEYS.indexOf(up)
      : /^\d+$/.test(up)
      ? Number(up) - 1
      : -1;
    let ans = rawAnsIdx >= 0 ? origToCompactIdx.get(rawAnsIdx) ?? -1 : -1;
    if (ans < 0) {
      ans = optTexts.findIndex((o) => o && o.toLowerCase() === rawA.toLowerCase());
    }
    if (ans < 0 || ans >= optTexts.length) {
      errors.push({
        sheet: 'INPUT_SOAL',
        row: excelRowNum,
        idSoal: rawId,
        severity: 'error',
        message: `KUNCI_JAWABAN PGB "${rawA}" tidak cocok dengan opsi yang tersedia.`,
      });
      continue;
    }

    questions.push({
      externalId: rawId || undefined,
      text,
      options: optTexts,
      optionImages: optImgs.some(Boolean) ? optImgs : undefined,
      questionImageUrl: qImgRes.url || undefined,
      answer: ans,
      questionType: 'pg',
      correctAnswers: [ans],
      explanation,
      weight,
      source: source || undefined,
      kelasHint: kelasHint || undefined,
      subjectHint: subjectHint || undefined,
      mediaRefsUnresolved: unresolvedRefs.length ? unresolvedRefs : undefined,
      rowIndex: excelRowNum,
    });
  }

  // Warn about unlinked rows in PERNYATAAN_BS
  bsStatementsById.forEach((arr, idKey) => {
    if (!consumedBsIds.has(idKey)) {
      warnings.push({
        sheet: 'PERNYATAAN_BS',
        row: arr[0]?.rowNum || 2,
        idSoal: idKey,
        severity: 'warning',
        message: `${arr.length} pernyataan untuk ID_SOAL "${idKey}" di sheet PERNYATAAN_BS tidak memiliki soal induk BS di INPUT_SOAL.`,
      });
    }
  });

  return {
    questions,
    errors,
    warnings,
    detectedFormat: 'terpadu',
  };
}

export function parseRowsToQuestions(
  rows: unknown[][],
  options?: MediaLookupOptions
): ParsedExcelQuestion[] {
  // Check if single-sheet CSV/Excel uses the new Terpadu headers
  for (let r = 0; r < Math.min(rows.length, 6); r++) {
    const hdr = (rows[r] || []).map(normHeader);
    if (hdr.includes('jenis soal') || hdr.includes('gambar soal') || hdr.includes('id soal')) {
      return parseTerpaduSheets(rows, [], options).questions;
    }
  }

  let hIdx = -1;
  let tCol = 0;
  let oCols = [1, 2, 3, 4];
  let aCol = 5;
  let typeCol = -1;
  let expCol = -1;
  let imgCol = -1;

  for (let r = 0; r < Math.min(rows.length, 6); r++) {
    const hs = (rows[r] || []).map(normHeader);
    const tc = hs.findIndex((h) =>
      ['pertanyaan', 'soal', 'teks soal', 'question', 'text', 'butir soal'].includes(h)
    );
    if (tc === -1) continue;
    const oc = [
      ['opsi a', 'pilihan a', 'a', 'option a', 'jawaban a'],
      ['opsi b', 'pilihan b', 'b', 'option b', 'jawaban b'],
      ['opsi c', 'pilihan c', 'c', 'option c', 'jawaban c'],
      ['opsi d', 'pilihan d', 'd', 'option d', 'jawaban d'],
      ['opsi e', 'pilihan e', 'e', 'option e', 'jawaban e'],
      ['opsi f', 'pilihan f', 'f', 'option f', 'jawaban f'],
    ]
      .map((al) => hs.findIndex((h) => al.includes(h)))
      .filter((i) => i !== -1);
    const ac = hs.findIndex((h) =>
      ['kunci', 'kunci jawaban', 'jawaban benar', 'jawaban', 'answer', 'key', 'benar'].includes(h)
    );
    if (oc.length >= 2 && ac !== -1) {
      hIdx = r;
      tCol = tc;
      oCols = oc;
      aCol = ac;
      typeCol = hs.findIndex((h) => ['jenis', 'jenis soal', 'tipe', 'tipe soal', 'type'].includes(h));
      expCol = hs.findIndex((h) => ['pembahasan', 'penjelasan', 'explanation'].includes(h));
      imgCol = hs.findIndex((h) => ['gambar soal', 'gambar', 'image'].includes(h));
      break;
    }
  }
  if (hIdx === -1 && rows.length) {
    const r0 = (rows[0] || []).map(normHeader);
    if (r0.some((h) => h === 'pertanyaan' || h === 'soal' || h === 'no' || h === 'nomor')) hIdx = 0;
    if (r0[0] === 'no' || r0[0] === 'nomor') {
      tCol = 1;
      oCols = [2, 3, 4, 5];
      aCol = 6;
    }
  }
  const qs: ParsedExcelQuestion[] = [];
  for (let r = hIdx + 1; r < rows.length; r++) {
    const row = rows[r] || [];
    const text = clampStr(row[tCol], 2000);
    const opts = oCols
      .map((ci) => clampStr(row[ci], 500))
      .filter(Boolean)
      .slice(0, 6);
    const rawA = String(row[aCol] ?? '').trim();
    if (!text || opts.length < 2 || !rawA) continue;

    const rawType = typeCol >= 0 ? normHeader(row[typeCol]) : '';
    let qType: QuestionType = 'pg';
    if (rawType.includes('kompleks') || rawType === 'pgk' || rawType === 'pg kompleks') {
      qType = 'pg_kompleks';
    } else if (rawType.includes('benar') || rawType === 'bs') {
      qType = 'benar_salah';
    }

    const explanation = expCol >= 0 ? clampStr(row[expCol], 2000) : '';
    const qImgRes =
      imgCol >= 0 ? resolveExcelMediaValue(row[imgCol], options?.mediaByFilename) : { url: '' };

    if (qType === 'pg_kompleks' || (rawA.includes(',') && !/^[a-z]$/i.test(rawA))) {
      const tokens = rawA
        .split(/[,;/\s]+/)
        .map((t) => t.trim().toUpperCase())
        .filter(Boolean);
      const idxs = tokens
        .map((t) => (OPT_KEYS.includes(t) ? OPT_KEYS.indexOf(t) : /^\d+$/.test(t) ? Number(t) - 1 : -1))
        .filter((idx) => idx >= 0 && idx < opts.length);
      if (qType === 'benar_salah') {
        const bsArr = opts.map((_, i) => {
          const tok = tokens[i] || '';
          return tok === 'B' || tok === 'BENAR' || tok === '1' || tok === 'T' ? 1 : 0;
        });
        qs.push({
          text,
          options: opts,
          questionImageUrl: qImgRes.url || undefined,
          answer: Math.max(0, bsArr.indexOf(1)),
          questionType: 'benar_salah',
          correctAnswers: bsArr,
          explanation,
          rowIndex: r + 1,
        });
        continue;
      }
      if (idxs.length) {
        const uniq = Array.from(new Set(idxs)).sort((a, b) => a - b);
        qs.push({
          text,
          options: opts,
          questionImageUrl: qImgRes.url || undefined,
          answer: uniq[0],
          questionType: uniq.length > 1 || qType === 'pg_kompleks' ? 'pg_kompleks' : 'pg',
          correctAnswers: uniq,
          explanation,
          rowIndex: r + 1,
        });
        continue;
      }
    }

    if (qType === 'benar_salah') {
      const tokens = rawA.split(/[,;/\s]+/).map((t) => t.trim().toUpperCase());
      const bsArr = opts.map((_, i) => {
        const tok = tokens[i] || '';
        return tok === 'B' || tok === 'BENAR' || tok === '1' || tok === 'T' ? 1 : 0;
      });
      qs.push({
        text,
        options: opts,
        questionImageUrl: qImgRes.url || undefined,
        answer: Math.max(0, bsArr.indexOf(1)),
        questionType: 'benar_salah',
        correctAnswers: bsArr,
        explanation,
        rowIndex: r + 1,
      });
      continue;
    }

    const up = rawA
      .toUpperCase()
      .replace(/^(OPSI|PILIHAN|JAWABAN)\s+/i, '')
      .replace(/[.):\s]+$/g, '');
    let ans = OPT_KEYS.indexOf(up);
    if (ans < 0 || ans >= opts.length) {
      ans = /^\d+$/.test(up)
        ? Number(up) - 1
        : opts.findIndex((o) => o.toLowerCase() === rawA.toLowerCase());
    }
    if (ans >= 0 && ans < opts.length) {
      qs.push({
        text,
        options: opts,
        questionImageUrl: qImgRes.url || undefined,
        answer: ans,
        questionType: 'pg',
        correctAnswers: [ans],
        explanation,
        rowIndex: r + 1,
      });
    }
  }
  return qs;
}

export async function parseSpreadsheetImport(
  file: File,
  options?: MediaLookupOptions
): Promise<SpreadsheetImportResult> {
  if (/\.csv$/i.test(file.name)) {
    const rows = parseCsvMatrix(await file.text());
    for (let r = 0; r < Math.min(rows.length, 6); r++) {
      const hdr = (rows[r] || []).map(normHeader);
      if (hdr.includes('jenis soal') || hdr.includes('gambar soal') || hdr.includes('id soal')) {
        return parseTerpaduSheets(rows, [], options);
      }
    }
    return {
      questions: parseRowsToQuestions(rows, options),
      errors: [],
      warnings: [],
      detectedFormat: 'legacy',
    };
  }

  const wb = XLSX.read(await file.arrayBuffer(), { type: 'array' });
  const sheetNamesLower = new Map<string, string>();
  wb.SheetNames.forEach((n) => sheetNamesLower.set(n.trim().toLowerCase(), n));

  const inputSheetName = sheetNamesLower.get('input_soal') || wb.SheetNames[0];
  const bsSheetName = sheetNamesLower.get('pernyataan_bs');
  const inputRows = XLSX.utils.sheet_to_json(wb.Sheets[inputSheetName], {
    header: 1,
    defval: '',
    blankrows: false,
  }) as unknown[][];
  const bsRows = bsSheetName
    ? (XLSX.utils.sheet_to_json(wb.Sheets[bsSheetName], {
        header: 1,
        defval: '',
        blankrows: false,
      }) as unknown[][])
    : [];

  let isTerpadu = Boolean(sheetNamesLower.has('input_soal') || bsSheetName);
  if (!isTerpadu) {
    for (let r = 0; r < Math.min(inputRows.length, 6); r++) {
      const hdr = (inputRows[r] || []).map(normHeader);
      if (hdr.includes('jenis soal') || hdr.includes('gambar soal') || hdr.includes('id soal')) {
        isTerpadu = true;
        break;
      }
    }
  }

  if (isTerpadu) {
    return parseTerpaduSheets(inputRows, bsRows, options);
  }

  return {
    questions: parseRowsToQuestions(inputRows, options),
    errors: [],
    warnings: [],
    detectedFormat: 'legacy',
  };
}

export async function parseSpreadsheetFile(
  file: File,
  options?: MediaLookupOptions
): Promise<ParsedExcelQuestion[]> {
  const res = await parseSpreadsheetImport(file, options);
  return res.questions;
}

export function gradeQuestionList(qs: Question[], ansMap: Record<string, number | number[]>) {
  return gradeFromBank(qs, ansMap);
}
