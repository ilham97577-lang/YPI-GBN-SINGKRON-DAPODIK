export type UnitCode = 'SMKS' | 'SMPS' | 'SDS';
export type RoleCode =
  | 'SUPER_ADMIN'
  | 'ADMIN_SMKS'
  | 'ADMIN_SMKS_UNIT'
  | 'ADMIN_SMPS'
  | 'ADMIN_SDS'
  | 'OPERATOR_SMKS'
  | 'OPERATOR_SMPS'
  | 'OPERATOR_SDS';
export type PortalTab = 'super_admin' | 'panel_guru' | 'kontrol_ujian' | 'portal_siswa';

export interface UnitDefinition {
  code: UnitCode;
  name: string;
  headTitle: string;
  headName: string;
  headIdLabel: 'NIY.' | 'NIP.';
  headNiy: string;
  classes: Record<string, string[]>;
}

export interface RoleDefinition {
  code: RoleCode;
  label: string;
  shortLabel: string;
  unit: UnitCode | null;
  staffUnit: 'ALL' | 'SMKS' | 'SMPS' | 'SDS';
  isGlobal: boolean;
  canEdit: boolean;
  canResetDelete: boolean;
  desc: string;
}

export type FeatureKey =
  | 'studentPortal'
  | 'questionInput'
  | 'excelImport'
  | 'studentResultScore'
  | 'operatorEdit'
  | 'kontrolPid';

export type DisabledFeaturesMap = Record<FeatureKey, boolean>;

export type PgkScoringMode = 'full' | 'partial' | 'none';
export type BsScoringMode = 'proportional' | 'all_or_nothing';

export const DEFAULT_PGK_SCORING_MODE: PgkScoringMode = 'full';
export const DEFAULT_BS_SCORING_MODE: BsScoringMode = 'proportional';

export interface ExamSettings {
  id: string;
  globalPracticeLocked: boolean;
  autoLockPracticeInExamWindow: boolean;
  examBrowserMode: boolean;
  maxViolations: number;
  unitLocks: Record<UnitCode, boolean>;
  unitPracticeLocked: Record<UnitCode, boolean>;
  unitExamBrowser: Record<UnitCode, boolean>;
  broadcastMessage: string;
  broadcastTarget: 'ALL' | UnitCode;
  waNotifyEnabled?: boolean;
  waNotifyNumber?: string;
  waWebhookUrl?: string;
  disabledFeatures?: Partial<DisabledFeaturesMap>;
  patentedBroadcast?: boolean;
  patentedWaConfig?: boolean;
  patentedGlobalPolicy?: boolean;
  pgkScoringMode?: PgkScoringMode;
  bsScoringMode?: BsScoringMode;
  classTargets?: Record<string, number>;
  updatedBy?: string;
}

export interface QuestionInputNotice {
  id: number;
  unit: UnitCode;
  kelas: string;
  subject: string;
  actionLabel: string;
  count: number;
  actor: string;
  sampleText?: string;
  targetPhone: string;
  waLink: string;
  message: string;
  webhookSent?: boolean;
  createdAtStr: string;
}

export interface Subject {
  id: string;
  unit: UnitCode;
  key: string;
  kelas: string;
  subject: string;
  teacherName: string;
  durationMin: number;
  kkm: number;
  questionCount: number;
  open: boolean;
  practiceLocked: boolean;
  extraMin: number;
  forced: boolean;
  forcedAt: number;
  shuffleQuestions: boolean;
  shuffleOptions: boolean;
  isCustom: boolean;
  patented?: boolean;
  patentedBy?: string;
  patentedAt?: number;
  updatedBy?: string;
}

export type QuestionType = 'pg' | 'pg_kompleks' | 'benar_salah';

export interface Question {
  id: string;
  subjectId: string;
  text: string;
  options: string[];
  answer: number;
  order: number;
  questionType?: QuestionType;
  correctAnswers?: number[];
  explanation?: string;
  externalId?: string;
  questionImageUrl?: string;
  optionImages?: string[];
  weight?: number;
  source?: string;
  mediaSignature?: string;
  questionHash?: string;
  archived?: boolean;
  archivedAt?: number;
  archivedBy?: string;
  canonicalQuestionId?: string;
  archiveReason?: string;
  patented?: boolean;
  patentedBy?: string;
  patentedAt?: number;
  updatedBy?: string;
}

export interface ExamSession {
  id: string;
  unit: UnitCode;
  studentUid: string;
  studentName: string;
  kelas: string;
  subjectId: string;
  subject: string;
  key: string;
  teacherName: string;
  practice: boolean;
  startedAt: number;
  endTime: number;
  baseDurationMs: number;
  extraMin: number;
  answers: Record<string, number | number[]>;
  doubts: Record<string, boolean>;
  status: 'ongoing' | 'submitted' | 'timeout';
  lastSeen: number;
  score: number;
  correct: number;
  wrong: number;
  total: number;
  usedSec: number;
  submittedAt?: number;
  autoSubmit: boolean;
  shuffleQuestions: boolean;
  shuffleOptions: boolean;
  violations: number;
  violationReason: string;
  corrected?: boolean;
  correctedAt?: number;
  correctionNote?: string;
  accepted?: boolean;
  acceptedAt?: number;
  patented?: boolean;
  patentedBy?: string;
  patentedAt?: number;
}

export interface StaffAccount {
  id: string;
  email: string;
  name: string;
  role: RoleCode;
  unit: 'ALL' | 'SMKS' | 'SMPS' | 'SDS';
  active: boolean;
  patented?: boolean;
  patentedBy?: string;
  patentedAt?: number;
}

export interface AdminLog {
  id: string;
  actor: string;
  unit: 'ALL' | UnitCode;
  action: string;
  detail: string;
}

export type DapodikCategory = 'gtk' | 'siswa' | 'rombel' | 'sarpras';
export type DapodikSyncSource = 'webservice' | 'excel' | 'json' | 'manual';

export interface DapodikCounts {
  gtk: number;
  siswa: number;
  rombel: number;
  sarpras: number;
}

export interface DapodikConfig {
  id: string;
  unit: UnitCode;
  npsn: string;
  schoolName: string;
  webServiceUrl: string;
  semesterId: string;
  lastSyncAt: number;
  lastSyncMode: 'webservice' | 'file' | 'manual' | 'none';
  lastSyncBy: string;
  lastSyncMessage: string;
  counts: DapodikCounts;
  updatedBy?: string;
}

export interface DapodikGtk {
  id: string;
  unit: UnitCode;
  externalId: string;
  nama: string;
  nuptk: string;
  nip: string;
  nik: string;
  jenisKelamin: string;
  tempatLahir: string;
  tanggalLahir: string;
  jenisPtk: string;
  jabatan: string;
  statusKepegawaian: string;
  pendidikanTerakhir: string;
  email: string;
  noHp: string;
  syncedAt: number;
  syncSource: DapodikSyncSource;
  updatedBy?: string;
}

export interface DapodikSiswa {
  id: string;
  unit: UnitCode;
  externalId: string;
  nama: string;
  nisn: string;
  nipd: string;
  nik: string;
  jenisKelamin: string;
  tempatLahir: string;
  tanggalLahir: string;
  agama: string;
  namaRombel: string;
  tingkat: string;
  rombelId: string;
  namaAyah: string;
  namaIbu: string;
  statusSiswa: string;
  syncedAt: number;
  syncSource: DapodikSyncSource;
  updatedBy?: string;
}

export interface DapodikRombel {
  id: string;
  unit: UnitCode;
  externalId: string;
  nama: string;
  tingkat: string;
  semesterId: string;
  jenisRombel: string;
  kurikulum: string;
  waliKelas: string;
  jurusan: string;
  ruang: string;
  jumlahSiswa: number;
  syncedAt: number;
  syncSource: DapodikSyncSource;
  updatedBy?: string;
}

export interface DapodikSarpras {
  id: string;
  unit: UnitCode;
  externalId: string;
  kategori: 'Prasarana' | 'Sarana';
  nama: string;
  jenis: string;
  kode: string;
  ruangLokasi: string;
  jumlah: number;
  jumlahLayak: number;
  jumlahRusak: number;
  luasM2: number;
  kondisi: string;
  kepemilikan: string;
  keterangan: string;
  syncedAt: number;
  syncSource: DapodikSyncSource;
  updatedBy?: string;
}

export interface DapodikApiKey {
  id: string;
  unit: UnitCode;
  label: string;
  keyPrefix: string;
  keyHash: string;
  active: boolean;
  lastUsedAt: number;
  createdBy: string;
  updatedBy: string;
}

export interface DapodikSecret {
  id: string;
  unit: UnitCode;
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
  npsn: string;
  semesterId: string;
  configured: boolean;
  createdBy: string;
  updatedBy: string;
  createdAt?: unknown;
  updatedAt?: unknown;
}

export const ALL_UNITS: UnitCode[] = ['SMKS', 'SMPS', 'SDS'];
export const SETTINGS_DOC_ID = 'exam_config';
export const OPT_KEYS = ['A', 'B', 'C', 'D', 'E', 'F'];
export const RESET_LOCK_START_MS = Date.UTC(2026, 10, 28, 17, 0, 0, 0);
export const RESET_LOCK_END_MS = Date.UTC(2026, 11, 15, 16, 59, 59, 999);
export const DEFAULT_WA_NOTIFY_NUMBER = '082291787878';

export const DEFAULT_DISABLED_FEATURES: DisabledFeaturesMap = {
  studentPortal: false,
  questionInput: false,
  excelImport: false,
  studentResultScore: false,
  operatorEdit: false,
  kontrolPid: false,
};

export const FEATURE_META: Array<{ key: FeatureKey; label: string; desc: string }> = [
  {
    key: 'studentPortal',
    label: 'Nonaktifkan Portal Siswa',
    desc: 'Mengunci akses mulai/melanjutkan ujian di Portal Siswa secara global (mode pemeliharaan).',
  },
  {
    key: 'questionInput',
    label: 'Nonaktifkan Input / Edit Soal (Unit/Operator)',
    desc: 'Membekukan input & edit soal bagi Admin Unit/Operator. Super Admin tetap dapat mengelola penuh.',
  },
  {
    key: 'excelImport',
    label: 'Nonaktifkan Impor Excel / CSV (Unit/Operator)',
    desc: 'Menonaktifkan fitur unggah massal soal Excel/CSV untuk non-Super Admin.',
  },
  {
    key: 'studentResultScore',
    label: 'Sembunyikan Skor di Layar Hasil Siswa',
    desc: 'Siswa hanya melihat konfirmasi pengumpulan jawaban tanpa angka nilai/KKM.',
  },
  {
    key: 'operatorEdit',
    label: 'Nonaktifkan Akses Edit Operator & Admin Unit',
    desc: 'Menonaktifkan sementara tombol edit & koreksi bagi Operator & Admin Unit (Super Admin tetap penuh).',
  },
  {
    key: 'kontrolPid',
    label: 'Nonaktifkan Layar PID Kontrol Ujian',
    desc: 'Menampilkan status pemeliharaan pada Layar PID Kontrol Ujian sementara.',
  },
];

export const BOOTSTRAP_SUPER_ADMIN_EMAILS = [
  'ernilcellstore@gmail.com',
  'ilham.97577@admin.smk.belajar.id',
  'ilhampholeank@gmail.com',
];

export const UNITS: Record<UnitCode, UnitDefinition> = {
  SMKS: {
    code: 'SMKS',
    name: 'SMKS GIAT BANGUN NEGERI',
    headTitle: 'Kepala Sekolah SMKS Giat Bangun Negeri',
    headName: 'ILHAM S, S.IP., Gr',
    headIdLabel: 'NIY.',
    headNiy: '201901011030',
    classes: {
      X: [
        'Seni Rupa',
        'Pendidikan Agama Islam',
        'PKN',
        'Pembelajaran Berbasis Projek',
        'Bahasa Indonesia',
        'Mulok Bahasa Daerah',
        'Sejarah',
        'PJOK',
        'Bahasa Inggris',
        'Matematika',
        'Projek IPAS',
        'Informatika',
        'Dasar Dasar Desain Komunikasi Visual',
      ],
      XI: [
        'Pendidikan Agama Islam',
        'PKN',
        'Pembelajaran Berbasis Projek',
        'Bahasa Indonesia',
        'Mulok Bahasa Daerah',
        'Sejarah',
        'PJOK',
        'Bahasa Inggris',
        'Matematika',
        'Kreativitas dan Kewirausahaan',
        'Desain Komunikasi Visual',
      ],
      XII: [
        'Pendidikan Agama Islam',
        'PKN',
        'Pembelajaran Berbasis Projek',
        'Bahasa Indonesia',
        'Mulok Bahasa Daerah',
        'Bahasa Inggris',
        'Matematika',
        'Kreativitas dan Kewirausahaan',
        'Desain Komunikasi Visual',
      ],
    },
  },
  SMPS: {
    code: 'SMPS',
    name: 'SMPS GIAT BANGUN NEGERI',
    headTitle: 'Kepala Sekolah SMPS Giat Bangun Negeri',
    headName: 'Sudirman S.Pdi., M.Pd',
    headIdLabel: 'NIP.',
    headNiy: '197606102011011012',
    classes: {
      VII: [
        'Pendidikan Agama Islam',
        'PKN',
        'Bahasa Indonesia',
        'Matematika',
        'IPA',
        'IPS',
        'Bahasa Inggris',
        'Informatika',
        'PJOK',
        'Seni Budaya',
        'Prakarya',
        'Mulok Bahasa Daerah',
      ],
      VIII: [
        'Pendidikan Agama Islam',
        'PKN',
        'Bahasa Indonesia',
        'Matematika',
        'IPA',
        'IPS',
        'Bahasa Inggris',
        'Informatika',
        'PJOK',
        'Seni Budaya',
        'Prakarya',
        'Mulok Bahasa Daerah',
      ],
      IX: [
        'Pendidikan Agama Islam',
        'PKN',
        'Bahasa Indonesia',
        'Matematika',
        'IPA',
        'IPS',
        'Bahasa Inggris',
        'Informatika',
        'PJOK',
        'Seni Budaya',
        'Prakarya',
        'Mulok Bahasa Daerah',
      ],
    },
  },
  SDS: {
    code: 'SDS',
    name: 'SDS GIAT BANGUN NEGERI',
    headTitle: 'Kepala Sekolah SDS Giat Bangun Negeri',
    headName: 'Nurhaema, S.Pd,. M.Pd,. Gr',
    headIdLabel: 'NIP.',
    headNiy: '198704102011012028',
    classes: {
      I: [
        'Pendidikan Agama Islam',
        'PKN',
        'Bahasa Indonesia',
        'Matematika',
        'PJOK',
        'Seni Rupa',
        'Mulok Bahasa Daerah',
      ],
      II: [
        'Pendidikan Agama Islam',
        'PKN',
        'Bahasa Indonesia',
        'Matematika',
        'PJOK',
        'Seni Rupa',
        'Mulok Bahasa Daerah',
      ],
      III: [
        'Pendidikan Agama Islam',
        'PKN',
        'Bahasa Indonesia',
        'Matematika',
        'IPAS',
        'Bahasa Inggris',
        'PJOK',
        'Seni Rupa',
        'Mulok Bahasa Daerah',
      ],
      IV: [
        'Pendidikan Agama Islam',
        'PKN',
        'Bahasa Indonesia',
        'Matematika',
        'IPAS',
        'Bahasa Inggris',
        'PJOK',
        'Seni Rupa',
        'Mulok Bahasa Daerah',
      ],
      V: [
        'Pendidikan Agama Islam',
        'PKN',
        'Bahasa Indonesia',
        'Matematika',
        'IPAS',
        'Bahasa Inggris',
        'PJOK',
        'Seni Rupa',
        'Mulok Bahasa Daerah',
      ],
      VI: [
        'Pendidikan Agama Islam',
        'PKN',
        'Bahasa Indonesia',
        'Matematika',
        'IPAS',
        'Bahasa Inggris',
        'PJOK',
        'Seni Rupa',
        'Mulok Bahasa Daerah',
      ],
    },
  },
};

export const ROLES: Record<RoleCode, RoleDefinition> = {
  SUPER_ADMIN: {
    code: 'SUPER_ADMIN',
    label: 'Super Admin (Pusat Kontrol — ILHAM S, S.IP., Gr)',
    shortLabel: 'Super Admin (Pusat Kontrol)',
    unit: null,
    staffUnit: 'ALL',
    isGlobal: true,
    canEdit: true,
    canResetDelete: true,
    desc: 'Akses penuh Pusat Kontrol Yayasan: SMKS, SMPS & SDS (Kelola, Edit, Koreksi, Reset, Hapus)',
  },
  ADMIN_SMKS: {
    code: 'ADMIN_SMKS',
    label: 'Admin SMKS (Khusus Input Soal SMKS GBN)',
    shortLabel: 'Admin SMKS (Input Soal)',
    unit: 'SMKS',
    staffUnit: 'SMKS',
    isGlobal: false,
    canEdit: true,
    canResetDelete: false,
    desc: 'Bertugas khusus menginput, mengedit, dan mengimpor soal mata pelajaran SMKS GIAT BANGUN NEGERI',
  },
  ADMIN_SMKS_UNIT: {
    code: 'ADMIN_SMKS_UNIT',
    label: 'Admin SMKS Unit (Seluruh Tab SMKS GBN)',
    shortLabel: 'Admin SMKS',
    unit: 'SMKS',
    staffUnit: 'SMKS',
    isGlobal: false,
    canEdit: true,
    canResetDelete: true,
    desc: 'Mengelola seluruh tab & fitur SMKS GIAT BANGUN NEGERI (termasuk Reset & Hapus unit SMKS)',
  },
  ADMIN_SMPS: {
    code: 'ADMIN_SMPS',
    label: 'Admin SMPS (Seluruh Tab SMPS GBN)',
    shortLabel: 'Admin SMPS',
    unit: 'SMPS',
    staffUnit: 'SMPS',
    isGlobal: false,
    canEdit: true,
    canResetDelete: true,
    desc: 'Mengelola seluruh tab & fitur SMPS GIAT BANGUN NEGERI (termasuk Reset & Hapus unit SMPS)',
  },
  ADMIN_SDS: {
    code: 'ADMIN_SDS',
    label: 'Admin SDS (Seluruh Tab SDS GBN)',
    shortLabel: 'Admin SDS',
    unit: 'SDS',
    staffUnit: 'SDS',
    isGlobal: false,
    canEdit: true,
    canResetDelete: true,
    desc: 'Mengelola seluruh tab & fitur SDS GIAT BANGUN NEGERI (termasuk Reset & Hapus unit SDS)',
  },
  OPERATOR_SMKS: {
    code: 'OPERATOR_SMKS',
    label: 'Operator SMKS (Edit & Koreksi SMKS)',
    shortLabel: 'Operator SMKS',
    unit: 'SMKS',
    staffUnit: 'SMKS',
    isGlobal: false,
    canEdit: true,
    canResetDelete: false,
    desc: 'Akses edit & koreksi portal SMKS GBN (TIDAK diizinkan menghapus atau mereset)',
  },
  OPERATOR_SMPS: {
    code: 'OPERATOR_SMPS',
    label: 'Operator SMPS (Edit & Koreksi SMPS)',
    shortLabel: 'Operator SMPS',
    unit: 'SMPS',
    staffUnit: 'SMPS',
    isGlobal: false,
    canEdit: true,
    canResetDelete: false,
    desc: 'Akses edit & koreksi portal SMPS GBN (TIDAK diizinkan menghapus atau mereset)',
  },
  OPERATOR_SDS: {
    code: 'OPERATOR_SDS',
    label: 'Operator SDS (Edit & Koreksi SDS)',
    shortLabel: 'Operator SDS',
    unit: 'SDS',
    staffUnit: 'SDS',
    isGlobal: false,
    canEdit: true,
    canResetDelete: false,
    desc: 'Akses edit & koreksi portal SDS GBN (TIDAK diizinkan menghapus atau mereset)',
  },
};

export function fmtTime(sec: number): string {
  const s0 = Math.max(0, Math.floor(sec || 0));
  const m = Math.floor(s0 / 60);
  const s = s0 % 60;
  return `${m < 10 ? '0' : ''}${m}:${s < 10 ? '0' : ''}${s}`;
}

export function clampStr(v: unknown, max: number): string {
  return String(v || '').trim().slice(0, max);
}

export function clampInt(v: unknown, min: number, max: number): number {
  return Math.max(min, Math.min(max, Math.round(Number(v) || 0)));
}

export function toSubjectId(u: UnitCode, k: string, m: string): string {
  return `${u}__${k}__${m}`
    .replace(/[^a-zA-Z0-9]+/g, '_')
    .replace(/^_+|_+$/g, '')
    .slice(0, 128);
}

export function keyOf(u: UnitCode, k: string, m: string): string {
  return `${u}||${k}||${m}`.slice(0, 200);
}

export function isBootstrapEmail(email: string): boolean {
  return BOOTSTRAP_SUPER_ADMIN_EMAILS.includes(String(email || '').trim().toLowerCase());
}

export function toEmailDocId(email: string): string {
  return String(email || '')
    .trim()
    .toLowerCase()
    .replace(/[^a-z0-9]/g, '_')
    .slice(0, 128);
}

export function isResetDisabledWindow(nowMs = Date.now()): boolean {
  return nowMs >= RESET_LOCK_START_MS && nowMs <= RESET_LOCK_END_MS;
}

export function isPracticeEffectivelyLocked(
  subj: Subject | null | undefined,
  unitFallback: UnitCode,
  settings: ExamSettings | null,
  nowMs = Date.now()
): boolean {
  const u = subj?.unit || unitFallback || 'SMKS';
  if (settings?.globalPracticeLocked) return true;
  if (settings?.unitPracticeLocked?.[u]) return true;
  if (settings?.autoLockPracticeInExamWindow && isResetDisabledWindow(nowMs)) return true;
  return Boolean(subj?.practiceLocked);
}

export function isUnitLockedByAdmin(unit: UnitCode, settings: ExamSettings | null): boolean {
  return Boolean(settings?.unitLocks?.[unit]);
}

export function isValidMediaUrl(raw: unknown): boolean {
  const s = String(raw || '').trim();
  if (!s || s.length > 500) return false;
  if (/^data:|^javascript:|^vbscript:|^blob:/i.test(s)) return false;
  return /^(\/(?:media|assets)\/[^\s"'<>]+|https?:\/\/[^\s"'<>]+)$/i.test(s);
}

export function sanitizeMediaUrl(raw: unknown): string {
  const s = String(raw || '').trim();
  return isValidMediaUrl(s) ? s.slice(0, 500) : '';
}

export interface QuestionEvaluation {
  answered: boolean;
  correct: boolean;
  fraction: number;
  maxWeight: number;
  earnedWeight: number;
}

export function evaluateQuestionScore(
  q: Pick<Question, 'options' | 'answer' | 'questionType' | 'correctAnswers' | 'weight'>,
  choice: number | number[] | undefined,
  settings?: Pick<ExamSettings, 'pgkScoringMode' | 'bsScoringMode'> | null
): QuestionEvaluation {
  const rawWeight = Number(q.weight);
  const weight = Number.isFinite(rawWeight) && rawWeight > 0 ? Math.min(100, rawWeight) : 1;

  if (choice === undefined || choice === null) {
    return { answered: false, correct: false, fraction: 0, maxWeight: weight, earnedWeight: 0 };
  }

  const qType: QuestionType = q.questionType || 'pg';
  const optLen = Array.isArray(q.options) ? q.options.length : 0;
  if (optLen < 2) {
    return { answered: false, correct: false, fraction: 0, maxWeight: weight, earnedWeight: 0 };
  }

  if (qType === 'pg_kompleks') {
    const expected = Array.from(
      new Set(
        (Array.isArray(q.correctAnswers) && q.correctAnswers.length ? q.correctAnswers : [q.answer]).filter(
          (n) => n >= 0 && n < optLen
        )
      )
    ).sort((a, b) => a - b);
    const chosenArr = Array.isArray(choice)
      ? Array.from(new Set(choice.filter((n) => typeof n === 'number' && n >= 0 && n < optLen))).sort(
          (a, b) => a - b
        )
      : typeof choice === 'number'
      ? [choice]
      : [];
    if (!chosenArr.length) {
      return { answered: false, correct: false, fraction: 0, maxWeight: weight, earnedWeight: 0 };
    }
    const isExact =
      expected.length === chosenArr.length && expected.every((val, idx) => val === chosenArr[idx]);
    if (isExact) {
      return { answered: true, correct: true, fraction: 1, maxWeight: weight, earnedWeight: weight };
    }
    const pgkMode: PgkScoringMode = settings?.pgkScoringMode || DEFAULT_PGK_SCORING_MODE;
    if (pgkMode === 'partial' && expected.length > 0) {
      const expSet = new Set(expected);
      let hits = 0;
      let wrongPicks = 0;
      for (const c of chosenArr) {
        if (expSet.has(c)) hits++;
        else wrongPicks++;
      }
      const fraction = Math.max(0, Math.min(1, (hits - wrongPicks) / expected.length));
      return {
        answered: true,
        correct: false,
        fraction,
        maxWeight: weight,
        earnedWeight: weight * fraction,
      };
    }
    return { answered: true, correct: false, fraction: 0, maxWeight: weight, earnedWeight: 0 };
  }

  if (qType === 'benar_salah') {
    const expected = Array.from({ length: optLen }, (_, i) =>
      Array.isArray(q.correctAnswers) && q.correctAnswers[i] !== undefined
        ? Number(q.correctAnswers[i]) === 1
          ? 1
          : 0
        : i === q.answer
        ? 1
        : 0
    );
    const chosenArr = Array.isArray(choice) ? choice : [];
    let answeredCount = 0;
    let hits = 0;
    for (let i = 0; i < optLen; i++) {
      const v = chosenArr[i];
      if (v === 0 || v === 1) {
        answeredCount++;
        if (v === expected[i]) hits++;
      }
    }
    if (answeredCount === 0) {
      return { answered: false, correct: false, fraction: 0, maxWeight: weight, earnedWeight: 0 };
    }
    const bsMode: BsScoringMode = settings?.bsScoringMode || DEFAULT_BS_SCORING_MODE;
    const allCorrect = hits === optLen;
    const fraction =
      bsMode === 'all_or_nothing' ? (allCorrect ? 1 : 0) : hits / Math.max(1, optLen);
    return {
      answered: true,
      correct: allCorrect,
      fraction,
      maxWeight: weight,
      earnedWeight: weight * fraction,
    };
  }

  const chosenNum = Array.isArray(choice) ? choice[0] : choice;
  if (typeof chosenNum !== 'number') {
    return { answered: false, correct: false, fraction: 0, maxWeight: weight, earnedWeight: 0 };
  }
  const isRight = chosenNum === q.answer;
  return {
    answered: true,
    correct: isRight,
    fraction: isRight ? 1 : 0,
    maxWeight: weight,
    earnedWeight: isRight ? weight : 0,
  };
}

export function isQuestionAnswerCorrect(
  q: Pick<Question, 'options' | 'answer' | 'questionType' | 'correctAnswers' | 'weight'>,
  choice: number | number[] | undefined,
  settings?: Pick<ExamSettings, 'pgkScoringMode' | 'bsScoringMode'> | null
): { answered: boolean; correct: boolean } {
  const ev = evaluateQuestionScore(q, choice, settings);
  return { answered: ev.answered, correct: ev.correct };
}

export function gradeFromBank(
  qs: Question[],
  ansMap: Record<string, number | number[]>,
  settings?: Pick<ExamSettings, 'pgkScoringMode' | 'bsScoringMode'> | null
) {
  let correct = 0;
  let wrong = 0;
  let validCount = 0;
  let sumEarned = 0;
  let sumMax = 0;
  qs.forEach((q, i) => {
    if (!Array.isArray(q.options) || q.options.length < 2 || q.archived) return;
    validCount++;
    const ev = evaluateQuestionScore(q, ansMap[String(i)], settings);
    sumEarned += ev.earnedWeight;
    sumMax += ev.maxWeight;
    if (ev.correct || ev.fraction >= 0.999) correct++;
    else if (ev.answered) wrong++;
  });
  const total = clampInt(Math.max(1, validCount || qs.length), 1, 500);
  const score =
    sumMax > 0 ? clampInt(Math.round((sumEarned / sumMax) * 100), 0, 100) : 0;
  return {
    correct: clampInt(correct, 0, 500),
    wrong: clampInt(wrong, 0, 500),
    total,
    score,
  };
}

function fnv1a32(str: string): number {
  let h = 2166136261;
  for (let i = 0; i < str.length; i++) {
    h ^= str.charCodeAt(i);
    h = Math.imul(h, 16777619);
  }
  return h >>> 0;
}

function mulberry32(seed: number) {
  let a = seed >>> 0;
  return () => {
    a = (a + 0x6d2b79f5) | 0;
    let t = Math.imul(a ^ (a >>> 15), 1 | a);
    t = (t + Math.imul(t ^ (t >>> 7), 61 | t)) ^ t;
    return ((t ^ (t >>> 14)) >>> 0) / 4294967296;
  };
}

export function buildPerm(len: number, seed: string): number[] {
  const arr = Array.from({ length: len }, (_, i) => i);
  if (len <= 1) return arr;
  const rng = mulberry32(fnv1a32(seed));
  for (let i = len - 1; i > 0; i--) {
    const j = Math.floor(rng() * (i + 1));
    const tmp = arr[i];
    arr[i] = arr[j];
    arr[j] = tmp;
  }
  return arr;
}

const memoryStorageFallback = new Map<string, string>();

export function safeGetStorage(key: string, fallback = ''): string {
  try {
    const val = window.localStorage.getItem(key);
    if (val !== null) return val;
  } catch {
    // Ignore storage quota or private mode blocks
  }
  return memoryStorageFallback.get(key) ?? fallback;
}

export function safeSetStorage(key: string, val: string): void {
  memoryStorageFallback.set(key, val);
  try {
    window.localStorage.setItem(key, val);
  } catch {
    // Ignore storage quota or private mode blocks
  }
}

export function safeRemoveStorage(key: string): void {
  memoryStorageFallback.delete(key);
  try {
    window.localStorage.removeItem(key);
  } catch {
    // Ignore
  }
}

export function safeGetSessionStorage(key: string, fallback = ''): string {
  try {
    return window.sessionStorage.getItem(key) || fallback;
  } catch {
    return safeGetStorage(key, fallback);
  }
}

export function safeSetSessionStorage(key: string, val: string): void {
  try {
    window.sessionStorage.setItem(key, val);
  } catch {
    // Fallback to localStorage if sessionStorage is restricted
  }
  safeSetStorage(key, val);
}

export function safeRemoveSessionStorage(key: string): void {
  try {
    window.sessionStorage.removeItem(key);
  } catch {
    // Ignore
  }
  safeRemoveStorage(key);
}

export function getOrCreateDeviceId(storageKey: string, prefix: string): string {
  const existing = safeGetStorage(storageKey);
  if (/^[a-zA-Z0-9_-]{8,64}$/.test(existing)) return existing;
  const created = `${prefix}_${Date.now().toString(36)}_${Math.random().toString(36).slice(2, 10)}`;
  safeSetStorage(storageKey, created);
  return created;
}

export function formatWaDisplayNumber(raw?: string): string {
  const cleaned = String(raw || '').replace(/[^0-9+]/g, '').trim();
  return cleaned || DEFAULT_WA_NOTIFY_NUMBER;
}

export function formatWaPhoneDigits(raw?: string): string {
  const digits = String(raw || DEFAULT_WA_NOTIFY_NUMBER).replace(/\D/g, '');
  if (!digits) return '6282291787878';
  if (digits.startsWith('0')) return `62${digits.slice(1)}`;
  if (digits.startsWith('8')) return `62${digits}`;
  return digits;
}

export function buildWaNotifyMessage(payload: {
  unit: UnitCode;
  kelas: string;
  subject: string;
  actionLabel: string;
  count: number;
  actor: string;
  sampleText?: string;
}): string {
  const waktu = new Date().toLocaleString('id-ID', {
    day: '2-digit',
    month: 'short',
    year: 'numeric',
    hour: '2-digit',
    minute: '2-digit',
  });
  const lines = [
    '*NOTIFIKASI PENGINPUTAN SOAL TKA*',
    '*Yayasan Giat Bangun Negeri*',
    `• Satuan Pendidikan: *${payload.unit}* (${UNITS[payload.unit]?.name || payload.unit})`,
    `• Kelas: *${payload.kelas || '-'}*`,
    `• Mata Pelajaran: *${payload.subject || '-'}*`,
    `• Aksi: *${payload.actionLabel}* (${payload.count} butir)`,
    `• Penginput: ${payload.actor || '-'}`,
    `• Waktu: ${waktu}`,
  ];
  if (payload.sampleText) {
    lines.push(`• Cuplikan: "${clampStr(payload.sampleText, 120)}"`);
  }
  return lines.join('\n');
}

export function buildWaLink(phone: string | undefined, message: string): string {
  const digits = formatWaPhoneDigits(phone);
  return `https://wa.me/${digits}?text=${encodeURIComponent(message)}`;
}

export function isFeatureDisabled(settings: ExamSettings | null, key: FeatureKey): boolean {
  return Boolean(settings?.disabledFeatures?.[key]);
}

export function toClassTargetKey(unit: UnitCode, kelas: string): string {
  const cleanUnit = unit === 'SMPS' || unit === 'SDS' ? unit : 'SMKS';
  const cleanKelas = String(kelas || '').trim().replace(/[^A-Za-z0-9_-]/g, '_');
  return `${cleanUnit}__${cleanKelas}`;
}

export function sanitizeClassTargets(raw: unknown): Record<string, number> {
  if (!raw || typeof raw !== 'object' || Array.isArray(raw)) return {};
  const out: Record<string, number> = {};
  for (const [k, v] of Object.entries(raw as Record<string, unknown>)) {
    const cleanKey = String(k || '').trim().slice(0, 60);
    if (!cleanKey) continue;
    const n = clampInt(v, 0, 500);
    if (n > 0) out[cleanKey] = n;
  }
  return out;
}
