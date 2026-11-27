import React, { useCallback, useEffect, useMemo, useRef, useState } from 'react';
import {
  collection,
  deleteDoc,
  doc,
  getDocs,
  onSnapshot,
  query,
  serverTimestamp,
  setDoc,
  updateDoc,
  where,
  writeBatch,
} from 'firebase/firestore';
import { db, handleFirestoreError, OperationType } from '../firebase';
import {
  ALL_UNITS,
  buildWaLink,
  clampInt,
  clampStr,
  DEFAULT_BS_SCORING_MODE,
  DEFAULT_DISABLED_FEATURES,
  DEFAULT_PGK_SCORING_MODE,
  DEFAULT_WA_NOTIFY_NUMBER,
  FEATURE_META,
  fmtTime,
  formatWaDisplayNumber,
  formatWaPhoneDigits,
  gradeFromBank,
  keyOf,
  OPT_KEYS,
  sanitizeMediaUrl,
  toSubjectId,
  UNITS,
  type AdminLog,
  type BsScoringMode,
  type ExamSession,
  type ExamSettings,
  type FeatureKey,
  type PgkScoringMode,
  type Question,
  type QuestionType,
  type RoleDefinition,
  type Subject,
  type UnitCode,
} from '../types';
import {
  Activity,
  BookOpen,
  ClipboardList,
  Database,
  MessageCircle,
  Power,
  SlidersHorizontal,
} from 'lucide-react';
import {
  commitOpsChunked,
  type ExcelRowIssue,
  exportUnitSubjectsBackupJson,
  importLegacyUnitSubjects,
  importUnitSubjectsBackupJson,
  type ParsedExcelQuestion,
  parseSpreadsheetImport,
  triggerBlobDownload,
} from '../utils/tkaActions';
import {
  buildQuestionDocPayload,
  checkQuestionsAgainstBank,
  checkQuestionsAgainstFirebase,
  computeQuestionHash,
  deterministicQuestionDocId,
  type QuestionCheckItem,
  type QuestionCheckSummary,
  type QuestionDraftInput,
  saveCheckedBatchAtomically,
  saveCheckedQuestionAtomically,
} from '../utils/questionDedupe';
import {
  buildMediaFilenameMap,
  ImageZoomModal,
  listUnitMedia,
  type MediaMetaItem,
} from './MediaManager';
import { DapodikSyncPanel } from './DapodikSyncPanel';
import { QuestionCheckPanel } from './QuestionCheckPanel';
import { UnifiedExcelImportCard, UnifiedQuestionForm } from './QuestionEditorShared';
import { UnitLogo, YayasanLogo } from './UnitLogos';

function formatOptionAnswerBadge(q: Question, optIdx: number): { selected: boolean; tag: string } {
  const qt: QuestionType = q.questionType || 'pg';
  if (qt === 'pg_kompleks') {
    const arr = Array.isArray(q.correctAnswers) && q.correctAnswers.length ? q.correctAnswers : [q.answer];
    const selected = arr.includes(optIdx);
    return { selected, tag: selected ? ' ✓' : '' };
  }
  if (qt === 'benar_salah') {
    const isTrue = Array.isArray(q.correctAnswers) ? q.correctAnswers[optIdx] === 1 : optIdx === q.answer;
    return { selected: isTrue, tag: isTrue ? ' [Benar]' : ' [Salah]' };
  }
  const selected = optIdx === q.answer;
  return { selected, tag: selected ? ' ✓' : '' };
}

interface SuperAdminPortalProps {
  subjects: Subject[];
  sessions: ExamSession[];
  adminLogs: AdminLog[];
  examSettings: ExamSettings | null;
  curRole: RoleDefinition;
  isAuthenticated: boolean;
  isRealSuperAdmin: boolean;
  isBootstrapUser: boolean;
  actorId: string;
  canManageUnit: (u: UnitCode) => boolean;
  canResetOrDeleteUnit: (u: UnitCode) => boolean;
  denyMsgForUnit: (u: UnitCode) => string;
  onSaveSettings: (
    overrides: Partial<ExamSettings>,
    logUnit: 'ALL' | UnitCode,
    logTitle: string,
    logDetail: string
  ) => Promise<void>;
  onLog: (unit: 'ALL' | UnitCode, action: string, detail: string) => Promise<void>;
  onNotifyQuestionInput: (payload: {
    unit: UnitCode;
    kelas: string;
    subject: string;
    actionLabel: string;
    count: number;
    sampleText?: string;
  }) => Promise<void> | void;
  onOpenConfirm: (title: string, desc: string, okLabel: string, fn: () => Promise<void>) => void;
  onOpenKoreksi: (s: ExamSession, withLog: boolean) => void;
  onTerimaSession: (s: ExamSession, withLog: boolean) => Promise<void>;
  onDeniedAction: (reason: string) => void;
  onToast: (msg: string, isErr?: boolean) => void;
}

type SaTab = 'kendali' | 'mapel' | 'live' | 'rekap' | 'dapodik';

export const SuperAdminPortal: React.FC<SuperAdminPortalProps> = ({
  subjects,
  sessions,
  adminLogs,
  examSettings,
  curRole,
  isAuthenticated,
  isRealSuperAdmin,
  actorId,
  canManageUnit,
  canResetOrDeleteUnit,
  denyMsgForUnit,
  onSaveSettings,
  onLog,
  onNotifyQuestionInput,
  onOpenConfirm,
  onOpenKoreksi,
  onTerimaSession,
  onDeniedAction,
  onToast,
}) => {
  const [subTab, setSubTab] = useState<SaTab>('kendali');
  const [broadcastInput, setBroadcastInput] = useState<string | null>(null);
  const [broadcastTarget, setBroadcastTarget] = useState<'ALL' | UnitCode | null>(null);

  // WA Notification Config State
  const [waEnabledInput, setWaEnabledInput] = useState<boolean | null>(null);
  const [waNumberInput, setWaNumberInput] = useState<string | null>(null);
  const [waWebhookInput, setWaWebhookInput] = useState<string | null>(null);

  // Tambah mapel state
  const [manualUnit, setManualUnit] = useState<UnitCode>(curRole.unit || 'SMKS');
  const [manualKelas, setManualKelas] = useState('X');
  const [manualSubjectName, setManualSubjectName] = useState('');
  const [manualTeacherName, setManualTeacherName] = useState('');
  const [manualDurasi, setManualDurasi] = useState(60);
  const [manualKkm, setManualKkm] = useState(75);

  // Edit mapel state
  const [editingSubjId, setEditingSubjId] = useState<string | null>(null);
  const [editTeacher, setEditTeacher] = useState('');
  const [editDuration, setEditDuration] = useState(60);
  const [editKkm, setEditKkm] = useState(75);
  const [editExtraMin, setEditExtraMin] = useState(0);
  const [editOpen, setEditOpen] = useState(false);
  const [editPracticeLocked, setEditPracticeLocked] = useState(false);
  const [editShuffleQ, setEditShuffleQ] = useState(true);
  const [editShuffleOpts, setEditShuffleOpts] = useState(true);
  const [savingEditMapel, setSavingEditMapel] = useState(false);

  // Kelola soal inline state
  const [manageSubjId, setManageSubjId] = useState<string | null>(null);
  const [allManageQs, setAllManageQs] = useState<Question[]>([]);
  const [loadingManageQs, setLoadingManageQs] = useState(false);
  const [editQId, setEditQId] = useState<string | null>(null);
  const [qExternalId, setQExternalId] = useState('');
  const [qType, setQType] = useState<QuestionType>('pg');
  const [qText, setQText] = useState('');
  const [qImageUrl, setQImageUrl] = useState('');
  const [qOpts, setQOpts] = useState<string[]>(['', '', '', '', '']);
  const [qOptImages, setQOptImages] = useState<string[]>(['', '', '', '', '']);
  const [useFiveOpts, setUseFiveOpts] = useState(false);
  const [qAns, setQAns] = useState(0);
  const [qCorrectAnswers, setQCorrectAnswers] = useState<number[]>([0]);
  const [qExplanation, setQExplanation] = useState('');
  const [qWeight, setQWeight] = useState(1);
  const [qSource, setQSource] = useState('');
  const [savingQ, setSavingQ] = useState(false);
  const saveLockRef = useRef(false);
  const [mediaLibrary, setMediaLibrary] = useState<MediaMetaItem[]>([]);
  const [mediaLoading, setMediaLoading] = useState(false);
  const [zoomImg, setZoomImg] = useState<{ src: string; caption: string } | null>(null);
  const [checkItems, setCheckItems] = useState<QuestionCheckItem[] | null>(null);
  const [checkSummary, setCheckSummary] = useState<QuestionCheckSummary | null>(null);
  const [checkBusy, setCheckBusy] = useState(false);
  const excelLastFileRef = useRef<File | null>(null);
  const [excelFileName, setExcelFileName] = useState('');
  const [excelParsedQs, setExcelParsedQs] = useState<ParsedExcelQuestion[]>([]);
  const [excelErrors, setExcelErrors] = useState<ExcelRowIssue[]>([]);
  const [excelWarnings, setExcelWarnings] = useState<ExcelRowIssue[]>([]);
  const [excelMode, setExcelMode] = useState<'append' | 'replace'>('append');
  const [importingExcel, setImportingExcel] = useState(false);

  const [filterSubjUnit, setFilterSubjUnit] = useState<string>(curRole.isGlobal ? '' : curRole.unit || '');
  const [filterSubjKelas, setFilterSubjKelas] = useState('');
  const [filterLiveUnit, setFilterLiveUnit] = useState<string>(curRole.isGlobal ? '' : curRole.unit || '');
  const [filterLiveStatus, setFilterLiveStatus] = useState<'all' | 'ongoing' | 'done'>('all');
  const [searchLive, setSearchLive] = useState('');
  const [rekapUnit, setRekapUnit] = useState<string>(curRole.isGlobal ? '' : curRole.unit || '');
  const [busyInitUnit, setBusyInitUnit] = useState<UnitCode | null>(null);
  const [busyImportUnit, setBusyImportUnit] = useState<UnitCode | null>(null);
  const [busyJsonUnit, setBusyJsonUnit] = useState<UnitCode | null>(null);
  const jsonFileInputRef = useRef<HTMLInputElement | null>(null);
  const [pendingJsonUnit, setPendingJsonUnit] = useState<UnitCode>('SMKS');

  const effectiveUnitFilter = curRole.isGlobal ? filterSubjUnit : curRole.unit || '';
  const effectiveLiveUnitFilter = curRole.isGlobal ? filterLiveUnit : curRole.unit || '';
  const effectiveRekapUnitFilter = curRole.isGlobal ? rekapUnit : curRole.unit || '';

  const isSuper = isAuthenticated && isRealSuperAdmin && curRole.isGlobal;
  const globalDeny = !isAuthenticated
    ? 'Silakan klik Login Google terlebih dahulu'
    : isSuper
    ? ''
    : 'Khusus Super Admin (Pusat Kontrol)';

  const curWaEnabled =
    waEnabledInput !== null ? waEnabledInput : examSettings?.waNotifyEnabled !== false;
  const curWaNumber =
    waNumberInput !== null
      ? waNumberInput
      : formatWaDisplayNumber(examSettings?.waNotifyNumber);
  const curWaWebhook =
    waWebhookInput !== null ? waWebhookInput : examSettings?.waWebhookUrl || '';

  const visSubjs = useMemo(
    () => (curRole.isGlobal ? subjects : subjects.filter((s) => (s.unit || 'SMKS') === curRole.unit)),
    [subjects, curRole]
  );
  const visSess = useMemo(
    () => (curRole.isGlobal ? sessions : sessions.filter((s) => (s.unit || 'SMKS') === curRole.unit)),
    [sessions, curRole]
  );

  const manualClasses = Object.keys(UNITS[manualUnit]?.classes || {});
  const resolvedManualKelas = manualClasses.includes(manualKelas) ? manualKelas : manualClasses[0] || '';

  const filterSubjClassKeys = effectiveUnitFilter
    ? Object.keys(UNITS[effectiveUnitFilter as UnitCode]?.classes || {})
    : ['X', 'XI', 'XII', 'VII', 'VIII', 'IX', 'I', 'II', 'III', 'IV', 'V', 'VI'];

  const curBroadcastMsg = broadcastInput !== null ? broadcastInput : examSettings?.broadcastMessage || '';
  const curBroadcastTarget = broadcastTarget !== null ? broadcastTarget : examSettings?.broadcastTarget || 'ALL';

  const managedSubject = useMemo(
    () => (manageSubjId ? subjects.find((s) => s.id === manageSubjId) || null : null),
    [subjects, manageSubjId]
  );
  const managedUnit: UnitCode = managedSubject?.unit || 'SMKS';

  const refreshMedia = useCallback(async () => {
    if (!isAuthenticated || !manageSubjId) {
      setMediaLibrary([]);
      return;
    }
    setMediaLoading(true);
    try {
      const items = await listUnitMedia(managedUnit);
      setMediaLibrary(items);
    } finally {
      setMediaLoading(false);
    }
  }, [isAuthenticated, manageSubjId, managedUnit]);

  useEffect(() => {
    void refreshMedia();
  }, [refreshMedia]);

  const mergeMediaItems = useCallback((items: MediaMetaItem[]) => {
    if (!items.length) return;
    setMediaLibrary((prev) => {
      const map = new Map(prev.map((m) => [m.storedName, m]));
      items.forEach((it) => map.set(it.storedName, it));
      return Array.from(map.values()).sort((a, b) => b.uploadedAt.localeCompare(a.uploadedAt));
    });
  }, []);

  useEffect(() => {
    if (!manageSubjId) {
      setAllManageQs([]);
      return;
    }
    setLoadingManageQs(true);
    const unsub = onSnapshot(
      query(
        collection(db, 'subjects', manageSubjId, 'questions'),
        where('subjectId', '==', manageSubjId)
      ),
      (snap) => {
        setAllManageQs(
          snap.docs
            .map((d) => ({ id: d.id, ...(d.data() as Omit<Question, 'id'>) }))
            .sort((a, b) => (a.order ?? 0) - (b.order ?? 0))
        );
        setLoadingManageQs(false);
      },
      (err) => {
        setLoadingManageQs(false);
        handleFirestoreError(err, OperationType.LIST, `subjects/${manageSubjId}/questions`, false);
        onToast(`Gagal memuat soal: ${err.message}`, true);
      }
    );
    return () => unsub();
  }, [manageSubjId, onToast]);

  const manageQs = useMemo(() => allManageQs.filter((q) => !q.archived), [allManageQs]);
  const archivedManageQs = useMemo(() => allManageQs.filter((q) => Boolean(q.archived)), [allManageQs]);

  const guardAction = (denyReason: string, fn: () => void | Promise<void>) => {
    if (denyReason) {
      onDeniedAction(denyReason);
      return;
    }
    void fn();
  };

  const handleToggleFeature = async (key: FeatureKey, label: string) => {
    if (globalDeny) return onDeniedAction(globalDeny);
    const currentMap = {
      ...DEFAULT_DISABLED_FEATURES,
      ...(examSettings?.disabledFeatures || {}),
    };
    const nextVal = !currentMap[key];
    await onSaveSettings(
      {
        disabledFeatures: {
          ...currentMap,
          [key]: nextVal,
        },
      },
      'ALL',
      nextVal ? 'Nonaktifkan Fitur' : 'Aktifkan Fitur',
      `${label} -> ${nextVal ? 'DINONAKTIFKAN' : 'AKTIF'}`
    );
  };

  const handleSaveWaConfig = async () => {
    if (globalDeny) return onDeniedAction(globalDeny);
    const cleanPhone = clampStr(curWaNumber, 30) || DEFAULT_WA_NOTIFY_NUMBER;
    const cleanHook = clampStr(curWaWebhook, 300);
    if (cleanHook && !/^https:\/\//i.test(cleanHook)) {
      onToast('URL Webhook harus menggunakan protokol HTTPS.', true);
      return;
    }
    await onSaveSettings(
      {
        waNotifyEnabled: curWaEnabled,
        waNotifyNumber: cleanPhone,
        waWebhookUrl: cleanHook,
      },
      'ALL',
      'Konfigurasi Notifikasi WA',
      `WA ${formatWaDisplayNumber(cleanPhone)} (${curWaEnabled ? 'Aktif' : 'Nonaktif'})`
    );
  };

  const handleInitDefaultsForUnit = async (targetUnit: UnitCode) => {
    if (!canManageUnit(targetUnit)) return onDeniedAction(denyMsgForUnit(targetUnit));
    setBusyInitUnit(targetUnit);
    try {
      let created = 0;
      const clsMap = UNITS[targetUnit]?.classes || {};
      for (const k of Object.keys(clsMap)) {
        for (const m of clsMap[k]) {
          const sid = toSubjectId(targetUnit, k, m);
          if (subjects.some((x) => x.id === sid)) continue;
          await setDoc(doc(db, 'subjects', sid), {
            unit: targetUnit,
            key: keyOf(targetUnit, k, m),
            kelas: k,
            subject: m,
            teacherName: '',
            durationMin: 60,
            kkm: 75,
            questionCount: 0,
            open: false,
            practiceLocked: false,
            extraMin: 0,
            forced: false,
            forcedAt: 0,
            shuffleQuestions: true,
            shuffleOptions: true,
            isCustom: false,
            updatedBy: actorId,
            updatedAt: serverTimestamp(),
          });
          created++;
        }
      }
      await onLog(
        targetUnit,
        `Inisialisasi Mapel Default ${targetUnit}`,
        `${created} mapel ${targetUnit} baru dibuat`
      );
      onToast(
        created > 0
          ? `${created} mapel default ${targetUnit} ditambahkan.`
          : `Seluruh mapel default ${targetUnit} sudah tersedia.`
      );
    } catch (err) {
      handleFirestoreError(err, OperationType.WRITE, 'subjects', false);
      onToast(`Gagal: ${err instanceof Error ? err.message : String(err)}`, true);
    } finally {
      setBusyInitUnit(null);
    }
  };

  const handleImportLegacyForUnit = async (targetUnit: UnitCode) => {
    if (!canManageUnit(targetUnit)) return onDeniedAction(denyMsgForUnit(targetUnit));
    if (!canResetOrDeleteUnit(targetUnit)) {
      return onDeniedAction(`Operator tidak diizinkan mengimpor & menimpa data ${targetUnit}`);
    }
    setBusyImportUnit(targetUnit);
    try {
      const count = await importLegacyUnitSubjects(targetUnit, subjects, actorId);
      const unitLabel = targetUnit === 'SMKS' ? 'SMK' : targetUnit;
      await onLog(targetUnit, `Impor Data ${unitLabel} Sebelumnya`, `${count} mapel diimpor`);
      if (count > 0) {
        onToast(`${count} mapel ${targetUnit} berhasil diimpor.`);
      } else {
        onToast(
          `Tidak ditemukan data ${targetUnit} pada server lama. Gunakan Inisialisasi Mapel Default ${targetUnit} atau Impor File JSON.`,
          true
        );
      }
    } catch (err) {
      onToast(`Gagal impor ${targetUnit}: ${err instanceof Error ? err.message : String(err)}`, true);
    } finally {
      setBusyImportUnit(null);
    }
  };

  const handleExportUnitJson = async (targetUnit: UnitCode) => {
    if (!canManageUnit(targetUnit)) return onDeniedAction(denyMsgForUnit(targetUnit));
    setBusyJsonUnit(targetUnit);
    try {
      const count = await exportUnitSubjectsBackupJson(targetUnit, subjects);
      onToast(
        count > 0
          ? `${count} mapel & bank soal ${targetUnit} diekspor ke JSON.`
          : `Belum ada mapel ${targetUnit} untuk dicadangkan.`,
        count === 0
      );
    } catch (err) {
      onToast(`Gagal ekspor JSON ${targetUnit}: ${err instanceof Error ? err.message : String(err)}`, true);
    } finally {
      setBusyJsonUnit(null);
    }
  };

  const handleJsonFileSelected = async (e: React.ChangeEvent<HTMLInputElement>) => {
    const file = e.target.files?.[0];
    e.target.value = '';
    if (!file) return;
    const targetUnit = pendingJsonUnit;
    if (!canManageUnit(targetUnit)) return onDeniedAction(denyMsgForUnit(targetUnit));
    if (!canResetOrDeleteUnit(targetUnit)) {
      return onDeniedAction(`Operator tidak diizinkan memulihkan data JSON ${targetUnit}`);
    }
    setBusyJsonUnit(targetUnit);
    try {
      const count = await importUnitSubjectsBackupJson(targetUnit, file, subjects, actorId);
      await onLog(targetUnit, `Impor Cadangan JSON ${targetUnit}`, `${count} mapel (${file.name})`);
      onToast(`${count} mapel & bank soal ${targetUnit} berhasil diimpor dari file JSON.`);
    } catch (err) {
      onToast(`Gagal impor JSON: ${err instanceof Error ? err.message : String(err)}`, true);
    } finally {
      setBusyJsonUnit(null);
    }
  };

  const handleAddManualSubject = async () => {
    const unit = manualUnit;
    if (!canManageUnit(unit)) return onDeniedAction(denyMsgForUnit(unit));
    const subjectName = clampStr(manualSubjectName, 140);
    const teacherName = clampStr(manualTeacherName, 120);
    const durationMin = clampInt(manualDurasi, 1, 360);
    const kkm = clampInt(manualKkm, 0, 100);
    if (!unit || !resolvedManualKelas || !subjectName) {
      onToast('Lengkapi unit, kelas, dan nama mata pelajaran.', true);
      return;
    }
    const sid = toSubjectId(unit, resolvedManualKelas, subjectName);
    if (subjects.some((s) => s.id === sid)) {
      onToast('Mata pelajaran sudah ada.', true);
      return;
    }
    try {
      await setDoc(doc(db, 'subjects', sid), {
        unit,
        key: keyOf(unit, resolvedManualKelas, subjectName),
        kelas: resolvedManualKelas,
        subject: subjectName,
        teacherName,
        durationMin,
        kkm,
        questionCount: 0,
        open: false,
        practiceLocked: false,
        extraMin: 0,
        forced: false,
        forcedAt: 0,
        shuffleQuestions: true,
        shuffleOptions: true,
        isCustom: true,
        updatedBy: actorId,
        updatedAt: serverTimestamp(),
      });
      await onLog(unit, 'Tambah Mapel', `${subjectName} (Kelas ${resolvedManualKelas})`);
      setManualSubjectName('');
      setManualTeacherName('');
      onToast(`Mapel "${subjectName}" ditambahkan.`);
    } catch (err) {
      handleFirestoreError(err, OperationType.CREATE, `subjects/${sid}`, false);
      onToast(`Gagal menambah mapel: ${err instanceof Error ? err.message : String(err)}`, true);
    }
  };

  const openEditMapel = (s: Subject) => {
    const u = s.unit || 'SMKS';
    if (!canManageUnit(u)) return onDeniedAction(denyMsgForUnit(u));
    setEditingSubjId(s.id);
    setEditTeacher(s.teacherName || '');
    setEditDuration(s.durationMin || 60);
    setEditKkm(s.kkm ?? 75);
    setEditExtraMin(s.extraMin || 0);
    setEditOpen(Boolean(s.open));
    setEditPracticeLocked(Boolean(s.practiceLocked));
    setEditShuffleQ(s.shuffleQuestions !== false);
    setEditShuffleOpts(s.shuffleOptions !== false);
  };

  const handleSaveEditMapel = async () => {
    if (!editingSubjId) return;
    const subj = subjects.find((x) => x.id === editingSubjId);
    if (!subj) return;
    const u = subj.unit || 'SMKS';
    if (!canManageUnit(u)) return onDeniedAction(denyMsgForUnit(u));
    setSavingEditMapel(true);
    try {
      await updateDoc(doc(db, 'subjects', subj.id), {
        teacherName: clampStr(editTeacher, 120),
        durationMin: clampInt(editDuration, 1, 360),
        kkm: clampInt(editKkm, 0, 100),
        extraMin: clampInt(editExtraMin, 0, 300),
        open: Boolean(editOpen),
        practiceLocked: Boolean(editPracticeLocked),
        shuffleQuestions: Boolean(editShuffleQ),
        shuffleOptions: Boolean(editShuffleOpts),
        updatedBy: actorId,
        updatedAt: serverTimestamp(),
      });
      await onLog(u, 'Edit Pengaturan Mapel', `${subj.subject} (Kls ${subj.kelas})`);
      onToast(`Pengaturan "${subj.subject}" disimpan.`);
      setEditingSubjId(null);
    } catch (err) {
      handleFirestoreError(err, OperationType.UPDATE, `subjects/${subj.id}`, false);
      onToast(`Gagal menyimpan: ${err instanceof Error ? err.message : String(err)}`, true);
    } finally {
      setSavingEditMapel(false);
    }
  };

  const openManageQuestions = (s: Subject) => {
    const u = s.unit || 'SMKS';
    if (!canManageUnit(u)) return onDeniedAction(denyMsgForUnit(u));
    setManageSubjId(s.id);
    setEditQId(null);
    setQExternalId('');
    setQType('pg');
    setQText('');
    setQImageUrl('');
    setQOpts(['', '', '', '', '']);
    setQOptImages(['', '', '', '', '']);
    setUseFiveOpts(false);
    setQAns(0);
    setQCorrectAnswers([0]);
    setQExplanation('');
    setQWeight(1);
    setQSource('');
    setExcelFileName('');
    setExcelParsedQs([]);
    setExcelErrors([]);
    setExcelWarnings([]);
    excelLastFileRef.current = null;
    setCheckItems(null);
    setCheckSummary(null);
  };

  const resetQForm = () => {
    setEditQId(null);
    setQExternalId('');
    setQType('pg');
    setQText('');
    setQImageUrl('');
    setQOpts(['', '', '', '', '']);
    setQOptImages(['', '', '', '', '']);
    setUseFiveOpts(false);
    setQAns(0);
    setQCorrectAnswers([0]);
    setQExplanation('');
    setQWeight(1);
    setQSource('');
  };

  const handleSaveManagedQuestion = async () => {
    if (!managedSubject || saveLockRef.current) return;
    const u = managedSubject.unit || 'SMKS';
    if (!canManageUnit(u)) return onDeniedAction(denyMsgForUnit(u));
    if (!isRealSuperAdmin && Boolean(examSettings?.disabledFeatures?.questionInput)) {
      return onDeniedAction('Fitur input & edit soal sedang dinonaktifkan sementara oleh Super Admin');
    }

    const text = clampStr(qText, 2000);
    const activeOptLimit = useFiveOpts ? 5 : 4;
    const paired: Array<{ txt: string; img: string; origIdx: number }> = [];
    for (let i = 0; i < activeOptLimit; i++) {
      const txt = clampStr(qOpts[i], 500);
      const img = sanitizeMediaUrl(qOptImages[i]);
      if (txt || img) paired.push({ txt, img, origIdx: i });
    }
    const options = paired.map((p) => p.txt);
    const optImgs = paired.map((p) => p.img);
    const origToCompact = new Map<number, number>();
    paired.forEach((p, newIdx) => origToCompact.set(p.origIdx, newIdx));

    if (!text || options.length < 2) {
      onToast('Lengkapi teks soal dan minimal 2 pilihan/pernyataan (teks atau gambar).', true);
      return;
    }

    let effCorrect: number[] = [];
    let ans = origToCompact.get(qAns) ?? clampInt(qAns, 0, options.length - 1);
    if (qType === 'pg_kompleks') {
      effCorrect = Array.from(
        new Set(
          qCorrectAnswers
            .map((i) => origToCompact.get(i))
            .filter((i): i is number => i !== undefined)
        )
      ).sort((a, b) => a - b);
      if (!effCorrect.length) {
        onToast('Pilih minimal 1 jawaban benar untuk PG Kompleks.', true);
        return;
      }
      ans = effCorrect[0];
    } else if (qType === 'benar_salah') {
      effCorrect = paired.map((p) => (qCorrectAnswers[p.origIdx] === 1 ? 1 : 0));
      ans = Math.max(0, effCorrect.indexOf(1));
    } else {
      effCorrect = [ans];
    }

    const cleanQImg = sanitizeMediaUrl(qImageUrl);
    const draft: QuestionDraftInput = {
      id: editQId || undefined,
      externalId: clampStr(qExternalId, 64) || undefined,
      subjectId: managedSubject.id,
      unit: u,
      subjectName: managedSubject.subject,
      kelas: managedSubject.kelas,
      text,
      options,
      optionImages: optImgs.some(Boolean) ? optImgs : undefined,
      questionImageUrl: cleanQImg || undefined,
      answer: ans,
      questionType: qType,
      correctAnswers: effCorrect,
      explanation: clampStr(qExplanation, 2000),
      weight: qWeight,
      source: clampStr(qSource, 200) || undefined,
    };

    saveLockRef.current = true;
    setSavingQ(true);
    setCheckBusy(true);
    try {
      const checkRes = await checkQuestionsAgainstFirebase([draft], managedSubject.id, u);
      setCheckBusy(false);
      const item = checkRes.items[0];
      if (!item) return;

      if (item.status === 'SOAL BARU') {
        const nextOrder = manageQs.length ? Math.max(...manageQs.map((q) => q.order || 0)) + 1 : 0;
        const saveRes = await saveCheckedQuestionAtomically({
          draft,
          questionHash: item.questionHash,
          actorId,
          orderIfNew: editQId
            ? manageQs.find((x) => x.id === editQId)?.order ?? nextOrder
            : nextOrder,
          allowEditExistingId: editQId || undefined,
        });
        setCheckItems([{ ...item, saved: saveRes.saved, savedId: saveRes.docId }]);
        setCheckSummary({ ...checkRes.summary, tersimpan: saveRes.saved ? 1 : 0 });

        if (saveRes.saved) {
          await onLog(
            u,
            editQId ? 'Edit Soal' : 'Input Soal',
            `${managedSubject.subject} (Kls ${managedSubject.kelas})`
          );
          await onNotifyQuestionInput({
            unit: u,
            kelas: managedSubject.kelas,
            subject: managedSubject.subject,
            actionLabel: editQId ? 'Edit Butir Soal' : 'Input Butir Soal Baru',
            count: 1,
            sampleText: text,
          });
          onToast(editQId ? 'Pembaruan soal disimpan ke Firebase.' : 'Soal baru lolos pemeriksaan & tersimpan.');
          resetQForm();
        } else {
          onToast(`Soal sudah ada di Firebase (${saveRes.docId}). Penyimpanan ganda dicegah.`, true);
        }
      } else {
        setCheckItems([item]);
        setCheckSummary(checkRes.summary);
        if (item.status === 'SOAL MIRIP') {
          onToast('Terdeteksi soal mirip di Firebase. Periksa perbandingan sebelum menyimpan variasi.', true);
        } else {
          onToast(`${item.status}: Penyimpanan ulang dicegah secara otomatis.`, true);
        }
      }
    } catch (err) {
      handleFirestoreError(err, OperationType.WRITE, `subjects/${managedSubject.id}/questions`, false);
      onToast(`Gagal memeriksa/menyimpan soal: ${err instanceof Error ? err.message : String(err)}`, true);
    } finally {
      setCheckBusy(false);
      setSavingQ(false);
      saveLockRef.current = false;
    }
  };

  const handleSaveSingleVariation = async (item: QuestionCheckItem) => {
    if (!managedSubject || saveLockRef.current || item.saved) return;
    const u = managedSubject.unit || 'SMKS';
    if (!canManageUnit(u)) return onDeniedAction(denyMsgForUnit(u));
    saveLockRef.current = true;
    setSavingQ(true);
    try {
      const nextOrder = manageQs.length ? Math.max(...manageQs.map((q) => q.order || 0)) + 1 : 0;
      const saveRes = await saveCheckedQuestionAtomically({
        draft: item.draft,
        questionHash: item.questionHash,
        actorId,
        orderIfNew: editQId ? manageQs.find((x) => x.id === editQId)?.order ?? nextOrder : nextOrder,
        allowEditExistingId: editQId || undefined,
        saltVariation: !editQId,
      });
      setCheckItems((prev) =>
        prev
          ? prev.map((x) =>
              x.index === item.index ? { ...x, saved: saveRes.saved, savedId: saveRes.docId } : x
            )
          : prev
      );
      setCheckSummary((prev) =>
        prev ? { ...prev, tersimpan: prev.tersimpan + (saveRes.saved ? 1 : 0) } : prev
      );
      if (saveRes.saved) {
        await onLog(u, 'Simpan Variasi Soal', `${managedSubject.subject} (Kls ${managedSubject.kelas})`);
        await onNotifyQuestionInput({
          unit: u,
          kelas: managedSubject.kelas,
          subject: managedSubject.subject,
          actionLabel: 'Simpan Variasi Soal',
          count: 1,
          sampleText: item.draft.text,
        });
        onToast('Variasi soal berhasil disimpan ke Firebase.');
        resetQForm();
      }
    } catch (err) {
      onToast(`Gagal menyimpan variasi soal: ${err instanceof Error ? err.message : String(err)}`, true);
    } finally {
      setSavingQ(false);
      saveLockRef.current = false;
    }
  };

  const parseExcelFileWithMedia = useCallback(
    async (file: File, mediaList: MediaMetaItem[]) => {
      const res = await parseSpreadsheetImport(file, {
        mediaByFilename: buildMediaFilenameMap(mediaList),
        targetKelas: managedSubject?.kelas,
        targetSubject: managedSubject?.subject,
      });
      setExcelFileName(file.name);
      setExcelParsedQs(res.questions);
      setExcelErrors(res.errors);
      setExcelWarnings(res.warnings);
      return res;
    },
    [managedSubject]
  );

  const handleExcelFileSelect = async (file: File) => {
    excelLastFileRef.current = file;
    try {
      const res = await parseExcelFileWithMedia(file, mediaLibrary);
      if (!res.questions.length && !res.errors.length) {
        onToast('Tidak ada butir soal valid yang terbaca dari berkas.', true);
      } else if (res.errors.length > 0) {
        onToast(
          `${res.questions.length} soal valid terbaca, namun ada ${res.errors.length} baris bermasalah.`,
          true
        );
      } else {
        onToast(`${res.questions.length} butir soal siap diperiksa & disimpan ke Firebase.`);
      }
    } catch (err) {
      setExcelParsedQs([]);
      onToast(`Gagal membaca berkas: ${err instanceof Error ? err.message : String(err)}`, true);
    }
  };

  const handleRematchMedia = async () => {
    const fresh = await listUnitMedia(managedUnit);
    setMediaLibrary(fresh);
    if (excelLastFileRef.current) {
      const res = await parseExcelFileWithMedia(excelLastFileRef.current, fresh);
      onToast(
        `Pencocokan ulang selesai: ${res.questions.length} soal valid, ${res.warnings.length} peringatan.`
      );
    }
  };

  const handleConfirmExcelImport = async () => {
    if (!managedSubject || !excelParsedQs.length || saveLockRef.current) return;
    const u = managedSubject.unit || 'SMKS';
    if (!canManageUnit(u)) return onDeniedAction(denyMsgForUnit(u));
    if (!isRealSuperAdmin && Boolean(examSettings?.disabledFeatures?.excelImport)) {
      return onDeniedAction('Fitur impor Excel/CSV sedang dinonaktifkan sementara oleh Super Admin');
    }
    if (excelMode === 'replace' && !canResetOrDeleteUnit(u)) {
      return onDeniedAction('Anda tidak diizinkan mengganti/menghapus soal sebelumnya');
    }

    const toDrafts = (list: ParsedExcelQuestion[]): QuestionDraftInput[] =>
      list.map((q, idx) => ({
        externalId: q.externalId,
        subjectId: managedSubject.id,
        unit: u,
        subjectName: managedSubject.subject,
        kelas: managedSubject.kelas,
        text: q.text,
        options: q.options,
        optionImages: q.optionImages,
        questionImageUrl: q.questionImageUrl,
        answer: q.answer,
        questionType: q.questionType || 'pg',
        correctAnswers: q.correctAnswers,
        explanation: q.explanation,
        weight: q.weight,
        source: q.source,
        order: idx,
      }));

    const executeAppendWithCheck = async () => {
      saveLockRef.current = true;
      setImportingExcel(true);
      setCheckBusy(true);
      try {
        const limit = Math.max(0, 500 - manageQs.length);
        const drafts = toDrafts(excelParsedQs.slice(0, limit));
        const checkRes = await checkQuestionsAgainstFirebase(drafts, managedSubject.id, u);
        setCheckBusy(false);

        const startOrder = manageQs.length ? Math.max(...manageQs.map((q) => q.order || 0)) + 1 : 0;
        const batchRes = await saveCheckedBatchAtomically({
          items: checkRes.items,
          subjectId: managedSubject.id,
          actorId,
          startOrder,
        });
        setCheckItems(batchRes.updatedItems);
        setCheckSummary({ ...checkRes.summary, tersimpan: batchRes.savedCount });

        if (batchRes.savedCount > 0) {
          await onLog(
            u,
            'Impor Excel Soal',
            `${batchRes.savedCount} soal baru ke ${managedSubject.subject} (${checkRes.summary.duplikatIdentik + checkRes.summary.sudahAda} duplikat dilewati)`
          );
          await onNotifyQuestionInput({
            unit: u,
            kelas: managedSubject.kelas,
            subject: managedSubject.subject,
            actionLabel: 'Impor Soal Excel/CSV',
            count: batchRes.savedCount,
            sampleText: batchRes.updatedItems.find((x) => x.saved)?.draft.text,
          });
          onToast(
            `${batchRes.savedCount} soal baru tersimpan. ${
              checkRes.summary.duplikatIdentik + checkRes.summary.sudahAda
            } duplikat/sudah ada dilewati, ${checkRes.summary.soalMirip} soal mirip perlu peninjauan.`
          );
        } else {
          onToast(
            `Tidak ada soal baru yang disimpan (${checkRes.summary.duplikatIdentik + checkRes.summary.sudahAda} sudah ada/duplikat, ${checkRes.summary.soalMirip} soal mirip menunggu konfirmasi).`,
            true
          );
        }
        setExcelFileName('');
        setExcelParsedQs([]);
        setExcelErrors([]);
        setExcelWarnings([]);
        excelLastFileRef.current = null;
      } catch (err) {
        handleFirestoreError(err, OperationType.WRITE, `subjects/${managedSubject.id}/questions`, false);
        onToast(`Gagal impor Excel: ${err instanceof Error ? err.message : String(err)}`, true);
      } finally {
        setCheckBusy(false);
        setImportingExcel(false);
        saveLockRef.current = false;
      }
    };

    const executeReplace = async () => {
      saveLockRef.current = true;
      setImportingExcel(true);
      try {
        const drafts = toDrafts(excelParsedQs.slice(0, 500));
        const intraCheck = await checkQuestionsAgainstBank(drafts, [], u);
        const uniqueItems = intraCheck.items.filter(
          (it) => it.status === 'SOAL BARU' || it.status === 'SOAL MIRIP'
        );

        if (allManageQs.length) {
          await commitOpsChunked(
            allManageQs.map((q) => (b) => b.delete(doc(db, 'subjects', managedSubject.id, 'questions', q.id)))
          );
        }
        const hashes = await Promise.all(
          uniqueItems.map((it) => computeQuestionHash({ ...it.draft, unit: u }))
        );
        await commitOpsChunked(
          uniqueItems.map((it, idx) => (b) => {
            const h = hashes[idx];
            const docId = deterministicQuestionDocId(h);
            b.set(
              doc(db, 'subjects', managedSubject.id, 'questions', docId),
              buildQuestionDocPayload(it.draft, h, idx, actorId, false)
            );
          })
        );
        await updateDoc(doc(db, 'subjects', managedSubject.id), {
          questionCount: clampInt(uniqueItems.length, 0, 500),
          updatedBy: actorId,
          updatedAt: serverTimestamp(),
        });
        setCheckItems(uniqueItems.map((it) => ({ ...it, saved: true })));
        setCheckSummary({ ...intraCheck.summary, tersimpan: uniqueItems.length });
        await onLog(
          u,
          'Impor Excel Soal',
          `${uniqueItems.length} soal mengganti bank soal ${managedSubject.subject}`
        );
        await onNotifyQuestionInput({
          unit: u,
          kelas: managedSubject.kelas,
          subject: managedSubject.subject,
          actionLabel: 'Impor & Ganti Bank Soal',
          count: uniqueItems.length,
          sampleText: uniqueItems[0]?.draft.text,
        });
        onToast(`${uniqueItems.length} soal unik berhasil mengganti bank soal.`);
        setExcelFileName('');
        setExcelParsedQs([]);
        setExcelErrors([]);
        setExcelWarnings([]);
        excelLastFileRef.current = null;
      } catch (err) {
        handleFirestoreError(err, OperationType.WRITE, `subjects/${managedSubject.id}/questions`, false);
        onToast(`Gagal impor Excel: ${err instanceof Error ? err.message : String(err)}`, true);
      } finally {
        setImportingExcel(false);
        saveLockRef.current = false;
      }
    };

    if (excelMode === 'replace' && manageQs.length) {
      onOpenConfirm(
        'Ganti Semua Soal Mapel Ini?',
        `Sebanyak ${manageQs.length} soal lama pada "${managedSubject.subject}" akan diganti dengan soal baru hasil deduplikasi.`,
        'Ganti Soal',
        executeReplace
      );
    } else {
      await executeAppendWithCheck();
    }
  };

  const handleSaveBatchApproved = async (approvedIndices: Set<number>) => {
    if (!managedSubject || !checkItems || saveLockRef.current) return;
    const u = managedSubject.unit || 'SMKS';
    if (!canManageUnit(u)) return onDeniedAction(denyMsgForUnit(u));
    saveLockRef.current = true;
    setSavingQ(true);
    try {
      const startOrder = manageQs.length ? Math.max(...manageQs.map((q) => q.order || 0)) + 1 : 0;
      const res = await saveCheckedBatchAtomically({
        items: checkItems,
        subjectId: managedSubject.id,
        actorId,
        startOrder,
        includeSimilarIndices: approvedIndices,
      });
      setCheckItems(res.updatedItems);
      setCheckSummary((prev) =>
        prev ? { ...prev, tersimpan: prev.tersimpan + res.savedCount } : prev
      );
      if (res.savedCount > 0) {
        await onLog(
          u,
          'Simpan Variasi Soal',
          `${res.savedCount} variasi ke ${managedSubject.subject}`
        );
        await onNotifyQuestionInput({
          unit: u,
          kelas: managedSubject.kelas,
          subject: managedSubject.subject,
          actionLabel: 'Simpan Variasi Soal',
          count: res.savedCount,
          sampleText: res.updatedItems.find((x) => x.saved)?.draft.text,
        });
        onToast(`${res.savedCount} variasi soal berhasil disimpan ke Firebase.`);
      } else {
        onToast('Tidak ada variasi baru yang dipilih untuk disimpan.');
      }
    } catch (err) {
      onToast(`Gagal menyimpan variasi soal: ${err instanceof Error ? err.message : String(err)}`, true);
    } finally {
      setSavingQ(false);
      saveLockRef.current = false;
    }
  };

  const filteredSubjects = useMemo(
    () =>
      subjects
        .filter(
          (s) =>
            (!effectiveUnitFilter || (s.unit || 'SMKS') === effectiveUnitFilter) &&
            (!filterSubjKelas || s.kelas === filterSubjKelas)
        )
        .sort(
          (a, b) =>
            (a.unit || 'SMKS').localeCompare(b.unit || 'SMKS') ||
            a.kelas.localeCompare(b.kelas) ||
            a.subject.localeCompare(b.subject)
        ),
    [subjects, effectiveUnitFilter, filterSubjKelas]
  );

  const filteredLive = useMemo(() => {
    const q = searchLive.trim().toLowerCase();
    return sessions
      .filter(
        (s) =>
          (!effectiveLiveUnitFilter || (s.unit || 'SMKS') === effectiveLiveUnitFilter) &&
          (filterLiveStatus !== 'ongoing' || s.status === 'ongoing') &&
          (filterLiveStatus !== 'done' || s.status !== 'ongoing') &&
          (!q || (s.studentName || '').toLowerCase().includes(q))
      )
      .sort(
        (a, b) =>
          (a.status === 'ongoing' ? -1 : 1) - (b.status === 'ongoing' ? -1 : 1) ||
          (b.lastSeen || 0) - (a.lastSeen || 0)
      );
  }, [sessions, effectiveLiveUnitFilter, filterLiveStatus, searchLive]);

  const rekapList = useMemo(
    () =>
      sessions
        .filter(
          (s) =>
            s.status !== 'ongoing' &&
            (!effectiveRekapUnitFilter || (s.unit || 'SMKS') === effectiveRekapUnitFilter)
        )
        .sort((a, b) => (b.score || 0) - (a.score || 0)),
    [sessions, effectiveRekapUnitFilter]
  );

  const handleExportCsv = () => {
    if (!rekapList.length) {
      onToast('Belum ada hasil untuk diekspor.', true);
      return;
    }
    const rows: Array<Array<string | number>> = [
      ['Unit', 'Kelas', 'Nama', 'Mapel', 'Mode', 'Benar', 'Salah', 'Nilai', 'Waktu'],
    ];
    rekapList.forEach((s) =>
      rows.push([
        s.unit || 'SMKS',
        s.kelas,
        s.studentName,
        s.subject,
        s.practice ? 'Latihan' : 'Ujian',
        s.correct,
        s.wrong,
        s.score,
        fmtTime(s.usedSec),
      ])
    );
    const csv =
      '\uFEFF' + rows.map((r) => r.map((c) => `"${String(c).replace(/"/g, '""')}"`).join(';')).join('\r\n');
    triggerBlobDownload(csv, 'rekap_yayasan_giat_bangun_negeri.csv', 'text/csv;charset=utf-8');
  };

  return (
    <section className="space-y-4">
      <div className="bg-white/95 backdrop-blur-sm border border-slate-200/90 rounded-2xl p-4 sm:px-5 shadow-sm flex flex-col xl:flex-row xl:items-center justify-between gap-3.5">
        <div className="flex items-center gap-3 min-w-0">
          <YayasanLogo className="w-10 h-10 sm:w-11 sm:h-11 shrink-0" />
          <div className="min-w-0">
            <div className="font-extrabold text-sm sm:text-base text-slate-900 leading-snug">
              Pusat Kontrol Portal Yayasan Giat Bangun Negeri Oleh Developer (ILHAM)
            </div>
            <p className="text-xs text-slate-500 mt-0.5">
              Kendali penuh seluruh satuan pendidikan (SMKS, SMPS, SDS), kontrol fitur, notifikasi WA, koreksi, dan reset.
            </p>
          </div>
        </div>
        <div className="w-full xl:w-auto bg-slate-100/90 border border-slate-200 rounded-xl p-1 grid grid-cols-2 sm:inline-grid sm:grid-cols-5 gap-1 shrink-0">
          {(
            [
              ['kendali', 'Kendali Unit', SlidersHorizontal],
              ['mapel', 'Mapel & Soal', BookOpen],
              ['live', 'Pemantauan Live', Activity],
              ['rekap', 'Rekap & Log', ClipboardList],
              ['dapodik', 'Sinkron Dapodik', Database],
            ] as Array<[SaTab, string, React.ComponentType<{ className?: string }>]>
          ).map(([id, label, Icon]) => {
            const active = subTab === id;
            return (
              <button
                key={id}
                type="button"
                onClick={() => setSubTab(id)}
                className={`flex items-center justify-center gap-1.5 px-3 py-2 rounded-lg text-xs font-bold transition-all duration-150 cursor-pointer whitespace-nowrap ${
                  active
                    ? 'bg-slate-900 text-white shadow-sm'
                    : 'text-slate-600 hover:text-slate-900 hover:bg-white'
                }`}
              >
                <Icon className={`w-3.5 h-3.5 shrink-0 ${active ? 'text-emerald-300' : 'text-slate-500'}`} />
                <span>{label}</span>
              </button>
            );
          })}
        </div>
      </div>

      {/* KPI Strip */}
      <div className="grid grid-cols-2 sm:grid-cols-3 lg:grid-cols-6 gap-2.5">
        <div className="bg-white border border-slate-200 rounded-xl p-3">
          <div className="font-mono text-2xl font-extrabold">{curRole.isGlobal ? '3' : `1 (${curRole.unit})`}</div>
          <div className="text-[11px] font-semibold text-slate-500 mt-0.5">Satuan Pendidikan</div>
        </div>
        <div className="bg-white border border-slate-200 rounded-xl p-3">
          <div className="font-mono text-2xl font-extrabold">{visSubjs.length}</div>
          <div className="text-[11px] font-semibold text-slate-500 mt-0.5">Total Mata Pelajaran</div>
        </div>
        <div className="bg-white border border-slate-200 rounded-xl p-3">
          <div className="font-mono text-2xl font-extrabold">
            {visSubjs.reduce((a, s) => a + (s.questionCount || 0), 0)}
          </div>
          <div className="text-[11px] font-semibold text-slate-500 mt-0.5">Total Butir Soal</div>
        </div>
        <div className="bg-white border border-slate-200 rounded-xl p-3">
          <div className="font-mono text-2xl font-extrabold text-indigo-700">
            {visSess.filter((s) => s.status === 'ongoing').length}
          </div>
          <div className="text-[11px] font-semibold text-slate-500 mt-0.5">Sedang Ujian</div>
        </div>
        <div className="bg-white border border-slate-200 rounded-xl p-3">
          <div className="font-mono text-2xl font-extrabold text-green-700">
            {visSess.filter((s) => s.status !== 'ongoing').length}
          </div>
          <div className="text-[11px] font-semibold text-slate-500 mt-0.5">Ujian Selesai</div>
        </div>
        <div className="bg-white border border-slate-200 rounded-xl p-3">
          <div className="font-mono text-2xl font-extrabold text-red-700">
            {visSess.filter((s) => (s.violations || 0) > 0).length}
          </div>
          <div className="text-[11px] font-semibold text-slate-500 mt-0.5">Terindikasi Pelanggaran</div>
        </div>
      </div>

      {/* Tab 1: Kendali Yayasan & Unit */}
      {subTab === 'kendali' && (
        <div className="space-y-4">
          <div className="grid grid-cols-1 lg:grid-cols-3 gap-3.5">
            {ALL_UNITS.map((uCode) => {
              const uInfo = UNITS[uCode];
              const uSubjs = subjects.filter((s) => (s.unit || 'SMKS') === uCode);
              const uSess = sessions.filter((s) => (s.unit || 'SMKS') === uCode);
              const uOngoing = uSess.filter((s) => s.status === 'ongoing');
              const isLocked = Boolean(examSettings?.unitLocks?.[uCode]);
              const isPracLocked = Boolean(examSettings?.unitPracticeLocked?.[uCode]);
              const isEb = !(examSettings?.unitExamBrowser?.[uCode] === false);
              const unitAllowed = canManageUnit(uCode);
              const unitDeny = denyMsgForUnit(uCode);
              const settingsDeny = !isAuthenticated
                ? 'Silakan klik Login Google terlebih dahulu'
                : !unitAllowed
                ? unitDeny
                : !isSuper
                ? 'Khusus Super Admin (Pusat Kontrol)'
                : '';

              return (
                <div
                  key={uCode}
                  className={`bg-white border border-slate-200 rounded-2xl p-4 flex flex-col gap-3 ${
                    isAuthenticated && !unitAllowed ? 'opacity-70' : ''
                  }`}
                >
                  <div className="flex items-start justify-between gap-2 border-b border-slate-200 pb-2.5">
                    <div className="flex items-start gap-2.5 min-w-0">
                      <UnitLogo unit={uCode} className="w-10 h-10 rounded-lg bg-slate-50 p-0.5 border border-slate-200" />
                      <div className="min-w-0">
                        <div className="font-extrabold text-sm text-slate-900">{uInfo.name}</div>
                        <div className="text-xs text-slate-500">
                          Kelas: {Object.keys(uInfo.classes).join(', ')}
                        </div>
                        <div className="text-[11px] text-slate-600 mt-0.5 truncate">
                          Kepsek: {uInfo.headName} ({uInfo.headIdLabel} {uInfo.headNiy})
                        </div>
                      </div>
                    </div>
                    <span
                      className={`text-[10px] font-bold px-2 py-0.5 rounded-md shrink-0 ${
                        isLocked ? 'bg-red-100 text-red-800' : 'bg-green-100 text-green-800'
                      }`}
                    >
                      {isLocked ? 'PORTAL DIKUNCI' : 'PORTAL AKTIF'}
                    </span>
                  </div>

                  <div className="grid grid-cols-2 gap-2 bg-slate-100 rounded-xl p-2.5 text-xs">
                    <div>
                      <strong className="font-mono text-sm block">{uSubjs.length} Mapel</strong>
                      <span className="text-slate-500">{uSubjs.filter((s) => s.open).length} Ujian Dibuka</span>
                    </div>
                    <div>
                      <strong className="font-mono text-sm block">
                        {uSubjs.reduce((a, b) => a + (b.questionCount || 0), 0)} Soal
                      </strong>
                      <span className="text-slate-500">Bank Soal</span>
                    </div>
                    <div>
                      <strong className="font-mono text-sm block">{uOngoing.length} Siswa</strong>
                      <span className="text-slate-500">Sedang Ujian</span>
                    </div>
                    <div>
                      <strong className="font-mono text-sm block">{uSess.length - uOngoing.length} Selesai</strong>
                      <span className="text-slate-500">Total Sesi</span>
                    </div>
                  </div>

                  <div className="flex flex-wrap gap-1.5">
                    <button
                      type="button"
                      onClick={() =>
                        guardAction(settingsDeny, () =>
                          onSaveSettings(
                            {
                              unitLocks: {
                                ...(examSettings?.unitLocks || { SMKS: false, SMPS: false, SDS: false }),
                                [uCode]: !isLocked,
                              },
                            },
                            uCode,
                            !isLocked ? 'Kunci Portal Unit' : 'Buka Portal Unit',
                            uInfo.name
                          )
                        )
                      }
                      className={`px-2.5 py-1.5 rounded-lg text-[11px] font-bold cursor-pointer ${
                        settingsDeny ? 'role-locked ' : ''
                      }${isLocked ? 'bg-green-600 text-white' : 'bg-red-100 text-red-900 border border-red-200'}`}
                    >
                      {isLocked ? 'Buka Akses Portal' : 'Kunci Portal Unit'}
                    </button>

                    <button
                      type="button"
                      onClick={() =>
                        guardAction(settingsDeny, () =>
                          onSaveSettings(
                            {
                              unitPracticeLocked: {
                                ...(examSettings?.unitPracticeLocked || { SMKS: false, SMPS: false, SDS: false }),
                                [uCode]: !isPracLocked,
                              },
                            },
                            uCode,
                            !isPracLocked ? 'Kunci Latihan Unit' : 'Buka Latihan Unit',
                            uInfo.name
                          )
                        )
                      }
                      className={`px-2.5 py-1.5 rounded-lg text-[11px] font-bold cursor-pointer ${
                        settingsDeny ? 'role-locked ' : ''
                      }${isPracLocked ? 'bg-amber-600 text-white' : 'bg-slate-100 text-slate-800 border border-slate-200'}`}
                    >
                      {isPracLocked ? 'Latihan Dikunci' : 'Kunci Latihan Unit'}
                    </button>

                    <button
                      type="button"
                      onClick={() =>
                        guardAction(settingsDeny, () =>
                          onSaveSettings(
                            {
                              unitExamBrowser: {
                                ...(examSettings?.unitExamBrowser || { SMKS: true, SMPS: true, SDS: true }),
                                [uCode]: !isEb,
                              },
                            },
                            uCode,
                            'Ubah ExamBrowser Unit',
                            `${uInfo.name} -> ${!isEb ? 'ON' : 'OFF'}`
                          )
                        )
                      }
                      className={`px-2.5 py-1.5 rounded-lg text-[11px] font-bold cursor-pointer ${
                        settingsDeny ? 'role-locked ' : ''
                      }${isEb ? 'bg-green-100 text-green-900 border border-green-200' : 'bg-slate-100 text-slate-800 border border-slate-200'}`}
                    >
                      {isEb ? 'ExamBrowser: ON' : 'ExamBrowser: OFF'}
                    </button>
                  </div>

                  <div className="flex flex-wrap gap-1.5">
                    <button
                      type="button"
                      onClick={() =>
                        guardAction(unitAllowed ? '' : unitDeny, async () => {
                          if (!uSubjs.length) return;
                          await commitOpsChunked(
                            uSubjs.map((s) => (b) =>
                              b.update(doc(db, 'subjects', s.id), {
                                open: true,
                                forced: false,
                                updatedBy: actorId,
                                updatedAt: serverTimestamp(),
                              })
                            )
                          );
                          await onLog(uCode, 'Buka Semua Ujian', `${uSubjs.length} mapel di ${uInfo.name}`);
                          onToast(`Semua ujian ${uCode} dibuka.`);
                        })
                      }
                      className={`px-2.5 py-1.5 rounded-lg text-[11px] font-bold bg-teal-700 text-white cursor-pointer ${
                        !unitAllowed ? 'role-locked' : ''
                      }`}
                    >
                      Buka Semua Ujian
                    </button>

                    <button
                      type="button"
                      onClick={() =>
                        guardAction(unitAllowed ? '' : unitDeny, async () => {
                          if (!uSubjs.length) return;
                          await commitOpsChunked(
                            uSubjs.map((s) => (b) =>
                              b.update(doc(db, 'subjects', s.id), {
                                open: false,
                                updatedBy: actorId,
                                updatedAt: serverTimestamp(),
                              })
                            )
                          );
                          await onLog(uCode, 'Tutup Semua Ujian', `${uSubjs.length} mapel di ${uInfo.name}`);
                          onToast(`Semua ujian ${uCode} ditutup.`);
                        })
                      }
                      className={`px-2.5 py-1.5 rounded-lg text-[11px] font-bold bg-slate-100 text-slate-800 border border-slate-200 cursor-pointer ${
                        !unitAllowed ? 'role-locked' : ''
                      }`}
                    >
                      Tutup Semua
                    </button>

                    <button
                      type="button"
                      disabled={unitAllowed && curRole.canResetDelete && !uOngoing.length}
                      onClick={() => {
                        const deny = !unitAllowed
                          ? unitDeny
                          : !curRole.canResetDelete
                          ? 'Operator tidak diizinkan kumpul paksa massal'
                          : '';
                        guardAction(deny, async () => {
                          if (!canResetOrDeleteUnit(uCode) || !uOngoing.length) return;
                          const qCache = new Map<string, Question[]>();
                          for (const sid of Array.from(new Set(uOngoing.map((s) => s.subjectId).filter(Boolean)))) {
                            try {
                              const qSnap = await getDocs(
                                query(
                                  collection(db, 'subjects', sid, 'questions'),
                                  where('subjectId', '==', sid)
                                )
                              );
                              qCache.set(
                                sid,
                                qSnap.docs
                                  .map((d) => ({ id: d.id, ...(d.data() as Omit<Question, 'id'>) }))
                                  .filter((q) => Array.isArray(q.options) && q.options.length >= 2)
                                  .sort((a, b) => (a.order ?? 0) - (b.order ?? 0))
                              );
                            } catch {
                              // Skip
                            }
                          }
                          const now = Math.round(Date.now());
                          await commitOpsChunked(
                            uOngoing.map((s) => (b) => {
                              const qs = qCache.get(s.subjectId) || [];
                              let score = s.score >= 0 ? clampInt(s.score, 0, 100) : 0;
                              let correct = clampInt(s.correct || 0, 0, 500);
                              let wrong = clampInt(s.wrong || 0, 0, 500);
                              let total = clampInt(Math.max(1, s.total || 1), 1, 500);
                              if (qs.length) {
                                const g = gradeFromBank(qs, s.answers || {}, examSettings);
                                score = g.score;
                                correct = g.correct;
                                wrong = g.wrong;
                                total = g.total;
                              }
                              b.update(doc(db, 'sessions', s.id), {
                                status: 'submitted',
                                submittedAt: now,
                                lastSeen: now,
                                autoSubmit: true,
                                score,
                                correct,
                                wrong,
                                total,
                                usedSec: clampInt(Math.round((now - s.startedAt) / 1000), 0, 86400),
                                updatedAt: serverTimestamp(),
                              });
                            })
                          );
                          await onLog(uCode, 'Kumpul Paksa Massal', `${uOngoing.length} sesi di ${uInfo.name}`);
                          onToast(`${uOngoing.length} sesi ${uCode} dikumpulkan.`);
                        });
                      }}
                      className={`px-2.5 py-1.5 rounded-lg text-[11px] font-bold bg-indigo-50 text-indigo-900 border border-indigo-200 disabled:opacity-45 cursor-pointer ${
                        !unitAllowed || !curRole.canResetDelete ? 'role-locked' : ''
                      }`}
                    >
                      Kumpul Paksa ({uOngoing.length})
                    </button>
                  </div>
                </div>
              );
            })}
          </div>

          <div className="bg-white border border-slate-200 rounded-2xl p-4 space-y-4">
            <div className="flex flex-wrap items-center justify-between gap-3">
              <div>
                <h2 className="text-base font-extrabold text-slate-900">Kebijakan Global Yayasan &amp; Pengumuman Siaran</h2>
                <p className="text-xs text-slate-500">
                  Pengaturan global berlaku real-time pada SMKS, SMPS, dan SDS di Portal Siswa &amp; Panel Guru.
                </p>
              </div>
            </div>

            {/* Panel Inisialisasi Mapel Default & Impor Data Sebelumnya per Unit (SMKS, SMPS, SDS) */}
            <div className="pt-3 border-t border-slate-200 space-y-2.5">
              <div className="flex flex-wrap items-center justify-between gap-2">
                <div>
                  <h3 className="text-sm font-extrabold text-slate-900">
                    Inisialisasi Mapel Default &amp; Impor Data Sebelumnya (SMKS, SMPS &amp; SDS)
                  </h3>
                  <p className="text-xs text-slate-500">
                    Tambahkan paket mata pelajaran standar atau impor data bank soal sebelumnya pada tiap satuan pendidikan.
                  </p>
                </div>
                <input
                  ref={jsonFileInputRef}
                  type="file"
                  accept=".json,application/json"
                  onChange={handleJsonFileSelected}
                  className="hidden"
                />
              </div>
              <div className="grid grid-cols-1 md:grid-cols-3 gap-3">
                {ALL_UNITS.map((uCode) => {
                  const uInfo = UNITS[uCode];
                  const classNames = Object.keys(uInfo.classes);
                  const uSubjCount = subjects.filter((s) => (s.unit || 'SMKS') === uCode).length;
                  const unitAllowed = canManageUnit(uCode);
                  const unitImportAllowed = unitAllowed && canResetOrDeleteUnit(uCode);
                  const isInitBusy = busyInitUnit === uCode;
                  const isImportBusy = busyImportUnit === uCode;
                  const isJsonBusy = busyJsonUnit === uCode;
                  const legacyLabel =
                    uCode === 'SMKS' ? 'Impor Data SMK Sebelumnya' : `Impor Data ${uCode} Sebelumnya`;

                  return (
                    <div
                      key={uCode}
                      className="rounded-xl border border-slate-200 bg-slate-50/75 p-3 space-y-2.5 flex flex-col justify-between"
                    >
                      <div className="flex items-center justify-between gap-2">
                        <div className="flex items-center gap-2 min-w-0">
                          <UnitLogo
                            unit={uCode}
                            className="w-8 h-8 rounded-lg bg-white p-0.5 border border-slate-200 shrink-0"
                          />
                          <div className="min-w-0">
                            <div className="text-xs font-extrabold text-slate-900 truncate">
                              {uInfo.name}
                            </div>
                            <div className="text-[11px] text-slate-500">
                              Kelas {classNames[0]} – {classNames[classNames.length - 1]} ·{' '}
                              <strong className="text-slate-700">{uSubjCount} mapel</strong>
                            </div>
                          </div>
                        </div>
                      </div>

                      <div className="flex flex-col gap-1.5">
                        <button
                          type="button"
                          disabled={isInitBusy}
                          onClick={() => void handleInitDefaultsForUnit(uCode)}
                          className={`w-full px-3 py-2 rounded-lg text-xs font-bold bg-white border border-slate-300 text-slate-800 hover:bg-slate-100 cursor-pointer text-center ${
                            !unitAllowed ? 'role-locked' : ''
                          }`}
                        >
                          {isInitBusy ? 'Memproses...' : `Inisialisasi Mapel Default ${uCode}`}
                        </button>
                        <button
                          type="button"
                          disabled={isImportBusy}
                          onClick={() => void handleImportLegacyForUnit(uCode)}
                          className={`w-full px-3 py-2 rounded-lg text-xs font-bold bg-indigo-50 border border-indigo-200 text-indigo-900 hover:bg-indigo-100 cursor-pointer text-center ${
                            !unitImportAllowed ? 'role-locked' : ''
                          }`}
                        >
                          {isImportBusy ? 'Mengimpor...' : legacyLabel}
                        </button>
                        <div className="grid grid-cols-2 gap-1.5 pt-0.5">
                          <button
                            type="button"
                            disabled={isJsonBusy}
                            onClick={() => void handleExportUnitJson(uCode)}
                            className={`px-2 py-1.5 rounded-lg text-[11px] font-semibold bg-white border border-slate-200 text-slate-700 hover:bg-slate-100 cursor-pointer ${
                              !unitAllowed ? 'role-locked' : ''
                            }`}
                          >
                            {isJsonBusy ? 'Proses...' : 'Backup .json'}
                          </button>
                          <button
                            type="button"
                            disabled={isJsonBusy}
                            onClick={() => {
                              if (!unitAllowed) return onDeniedAction(denyMsgForUnit(uCode));
                              if (!unitImportAllowed) {
                                return onDeniedAction(`Operator tidak diizinkan memulihkan data ${uCode}`);
                              }
                              setPendingJsonUnit(uCode);
                              jsonFileInputRef.current?.click();
                            }}
                            className={`px-2 py-1.5 rounded-lg text-[11px] font-semibold bg-white border border-slate-200 text-slate-700 hover:bg-slate-100 cursor-pointer ${
                              !unitImportAllowed ? 'role-locked' : ''
                            }`}
                          >
                            Impor File .json
                          </button>
                        </div>
                      </div>
                    </div>
                  );
                })}
              </div>
            </div>

            <div className="flex flex-wrap items-center gap-2.5 pt-3 border-t border-slate-200">
              <button
                type="button"
                onClick={() =>
                  guardAction(globalDeny, () =>
                    onSaveSettings(
                      { globalPracticeLocked: !examSettings?.globalPracticeLocked },
                      'ALL',
                      'Ubah Kunci Latihan Global',
                      'Semua Unit'
                    )
                  )
                }
                className={`px-3.5 py-2 rounded-lg text-xs font-bold cursor-pointer ${
                  globalDeny ? 'role-locked ' : ''
                }${examSettings?.globalPracticeLocked ? 'bg-green-600 text-white' : 'bg-amber-600 text-white'}`}
              >
                {examSettings?.globalPracticeLocked ? 'Buka Kunci Latihan Global' : 'Kunci Mode Latihan Global'}
              </button>

              <button
                type="button"
                onClick={() =>
                  guardAction(globalDeny, () =>
                    onSaveSettings(
                      { examBrowserMode: !(examSettings?.examBrowserMode !== false) },
                      'ALL',
                      'Mode ExamBrowser Global',
                      'Toggle'
                    )
                  )
                }
                className={`px-3.5 py-2 rounded-lg text-xs font-bold cursor-pointer ${
                  globalDeny ? 'role-locked ' : ''
                }${
                  examSettings?.examBrowserMode !== false
                    ? 'bg-green-600 text-white'
                    : 'bg-slate-100 text-slate-800 border border-slate-200'
                }`}
              >
                {examSettings?.examBrowserMode !== false
                  ? 'ExamBrowser Global Aktif'
                  : 'ExamBrowser Global Nonaktif'}
              </button>

              <select
                value={String(clampInt(examSettings?.maxViolations ?? 5, 0, 20))}
                onChange={(e) =>
                  guardAction(globalDeny, () =>
                    onSaveSettings(
                      { maxViolations: Number(e.target.value) },
                      'ALL',
                      'Batas Pelanggaran',
                      `${e.target.value}x`
                    )
                  )
                }
                className={`px-3 py-2 border border-slate-200 rounded-lg text-xs bg-white ${
                  globalDeny ? 'role-locked' : ''
                }`}
              >
                <option value="1">Batas Pelanggaran: 1x</option>
                <option value="2">Batas Pelanggaran: 2x</option>
                <option value="3">Batas Pelanggaran: 3x</option>
                <option value="5">Batas Pelanggaran: 5x</option>
                <option value="0">Batas Pelanggaran: 0 (Kunci Layar Saja)</option>
              </select>

              <label
                className={`inline-flex items-center gap-2 text-xs font-semibold text-slate-700 cursor-pointer ${
                  globalDeny ? 'role-locked' : ''
                }`}
              >
                <input
                  type="checkbox"
                  checked={Boolean(examSettings?.autoLockPracticeInExamWindow)}
                  onChange={(e) =>
                    guardAction(globalDeny, () =>
                      onSaveSettings(
                        { autoLockPracticeInExamWindow: Boolean(e.target.checked) },
                        'ALL',
                        'Auto-Lock Periode Ujian',
                        e.target.checked ? 'Aktif' : 'Nonaktif'
                      )
                    )
                  }
                />
                Kunci otomatis latihan pada jadwal ujian (29 Nov – 15 Des 2026)
              </label>
            </div>

            <div className="grid grid-cols-1 sm:grid-cols-2 gap-3 pt-3 border-t border-slate-200">
              <div>
                <label className="block text-xs font-semibold text-slate-700 mb-1">
                  Metode Penilaian PG Kompleks (PGK)
                </label>
                <select
                  value={examSettings?.pgkScoringMode || DEFAULT_PGK_SCORING_MODE}
                  onChange={(e) => {
                    const mode = e.target.value as PgkScoringMode;
                    guardAction(globalDeny, () =>
                      onSaveSettings(
                        { pgkScoringMode: mode },
                        'ALL',
                        'Metode Penilaian PGK',
                        mode
                      )
                    );
                  }}
                  className={`w-full px-3 py-2 border border-slate-200 rounded-lg text-xs bg-white font-semibold ${
                    globalDeny ? 'role-locked' : ''
                  }`}
                >
                  <option value="full">Skor Penuh (Benar semua &amp; tanpa pilihan salah)</option>
                  <option value="partial">Skor Parsial (Proporsional dikurangi pilihan salah)</option>
                  <option value="none">Ketat / Nol (Harus tepat seluruh kunci, selain itu 0)</option>
                </select>
              </div>
              <div>
                <label className="block text-xs font-semibold text-slate-700 mb-1">
                  Metode Penilaian Pernyataan Benar/Salah (BS)
                </label>
                <select
                  value={examSettings?.bsScoringMode || DEFAULT_BS_SCORING_MODE}
                  onChange={(e) => {
                    const mode = e.target.value as BsScoringMode;
                    guardAction(globalDeny, () =>
                      onSaveSettings(
                        { bsScoringMode: mode },
                        'ALL',
                        'Metode Penilaian BS',
                        mode
                      )
                    );
                  }}
                  className={`w-full px-3 py-2 border border-slate-200 rounded-lg text-xs bg-white font-semibold ${
                    globalDeny ? 'role-locked' : ''
                  }`}
                >
                  <option value="proportional">Proporsional (Berdasarkan jumlah pernyataan benar)</option>
                  <option value="all_or_nothing">Wajib Semua Pernyataan Benar (All or Nothing)</option>
                </select>
              </div>
            </div>

            <div className="grid grid-cols-1 md:grid-cols-12 gap-2.5 pt-3 border-t border-slate-200 items-end">
              <div className="md:col-span-5">
                <label className="block text-xs font-semibold text-slate-700 mb-1">
                  Pengumuman Resmi Super Admin ke Portal Siswa
                </label>
                <input
                  type="text"
                  maxLength={500}
                  value={curBroadcastMsg}
                  onChange={(e) => setBroadcastInput(e.target.value)}
                  placeholder="Contoh: Harap menjaga ketertiban selama TKA berlangsung."
                  className={`w-full px-3 py-2 border border-slate-200 rounded-lg text-sm ${
                    globalDeny ? 'role-locked' : ''
                  }`}
                />
              </div>
              <div className="md:col-span-3">
                <label className="block text-xs font-semibold text-slate-700 mb-1">Target Satuan Pendidikan</label>
                <select
                  value={curBroadcastTarget}
                  onChange={(e) => setBroadcastTarget(e.target.value as 'ALL' | UnitCode)}
                  className={`w-full px-3 py-2 border border-slate-200 rounded-lg text-sm bg-white ${
                    globalDeny ? 'role-locked' : ''
                  }`}
                >
                  <option value="ALL">Semua Satuan Pendidikan</option>
                  <option value="SMKS">SMKS GIAT BANGUN NEGERI</option>
                  <option value="SMPS">SMPS GIAT BANGUN NEGERI</option>
                  <option value="SDS">SDS GIAT BANGUN NEGERI</option>
                </select>
              </div>
              <div className="md:col-span-4 flex flex-wrap gap-2">
                <button
                  type="button"
                  onClick={() =>
                    guardAction(globalDeny, () =>
                      onSaveSettings(
                        {
                          broadcastMessage: clampStr(curBroadcastMsg, 500),
                          broadcastTarget: curBroadcastTarget,
                        },
                        curBroadcastTarget,
                        'Kirim Pengumuman',
                        clampStr(curBroadcastMsg, 200)
                      )
                    )
                  }
                  className={`flex-1 px-3 py-2 rounded-lg text-xs font-bold bg-teal-700 text-white cursor-pointer ${
                    globalDeny ? 'role-locked' : ''
                  }`}
                >
                  Kirim Pengumuman
                </button>
                <button
                  type="button"
                  onClick={() =>
                    guardAction(globalDeny, () => {
                      setBroadcastInput('');
                      setBroadcastTarget('ALL');
                      return onSaveSettings(
                        { broadcastMessage: '', broadcastTarget: 'ALL' },
                        'ALL',
                        'Hapus Pengumuman',
                        'Dibersihkan'
                      );
                    })
                  }
                  className={`px-3 py-2 rounded-lg text-xs font-bold bg-slate-100 border border-slate-200 text-slate-800 cursor-pointer ${
                    globalDeny ? 'role-locked' : ''
                  }`}
                >
                  Hapus
                </button>
              </div>
            </div>
          </div>

          {/* Panel Kontrol Fitur (Aktifkan / Nonaktifkan Fitur — Khusus Super Admin) */}
          <div className="bg-white border border-slate-200 rounded-2xl p-4 space-y-3">
            <div className="flex flex-wrap items-center justify-between gap-2">
              <div className="flex items-center gap-2">
                <div className="w-8 h-8 rounded-xl bg-slate-900 text-emerald-300 grid place-items-center shrink-0">
                  <Power className="w-4 h-4" />
                </div>
                <div>
                  <h2 className="text-base font-extrabold text-slate-900">
                    Panel Kontrol Fitur Portal (Aktifkan / Nonaktifkan)
                  </h2>
                  <p className="text-xs text-slate-500">
                    Super Admin dapat menonaktifkan atau mengaktifkan kembali fitur spesifik secara real-time tanpa kehilangan akses penuh Super Admin.
                  </p>
                </div>
              </div>
              <span className="text-[11px] font-bold px-2.5 py-1 rounded-lg bg-slate-100 text-slate-700 border border-slate-200">
                Super Admin Tetap Bebas Akses Penuh
              </span>
            </div>

            <div className="grid grid-cols-1 md:grid-cols-2 lg:grid-cols-3 gap-3">
              {FEATURE_META.map((feat) => {
                const isOff = Boolean(examSettings?.disabledFeatures?.[feat.key]);
                return (
                  <div
                    key={feat.key}
                    className={`rounded-xl border p-3 flex flex-col justify-between gap-2.5 transition-colors ${
                      isOff
                        ? 'bg-red-50/70 border-red-200'
                        : 'bg-slate-50/70 border-slate-200'
                    }`}
                  >
                    <div>
                      <div className="flex items-center justify-between gap-2">
                        <span className="text-xs font-extrabold text-slate-900">{feat.label}</span>
                        <span
                          className={`text-[10px] font-extrabold px-2 py-0.5 rounded-md shrink-0 ${
                            isOff
                              ? 'bg-red-600 text-white'
                              : 'bg-emerald-100 text-emerald-900'
                          }`}
                        >
                          {isOff ? 'DINONAKTIFKAN' : 'AKTIF'}
                        </span>
                      </div>
                      <p className="text-[11px] text-slate-600 mt-1 leading-relaxed">{feat.desc}</p>
                    </div>
                    <button
                      type="button"
                      onClick={() => handleToggleFeature(feat.key, feat.label)}
                      className={`w-full px-3 py-1.5 rounded-lg text-xs font-bold cursor-pointer ${
                        globalDeny ? 'role-locked ' : ''
                      }${
                        isOff
                          ? 'bg-emerald-600 text-white hover:bg-emerald-700'
                          : 'bg-red-100 text-red-900 border border-red-200 hover:bg-red-200'
                      }`}
                    >
                      {isOff ? 'Aktifkan Kembali Fitur Ini' : 'Nonaktifkan Fitur Ini'}
                    </button>
                  </div>
                );
              })}
            </div>
          </div>

          {/* Konfigurasi Notifikasi WhatsApp Input Soal */}
          <div className="bg-white border border-emerald-200 rounded-2xl p-4 space-y-3">
            <div className="flex flex-wrap items-center justify-between gap-2">
              <div className="flex items-center gap-2">
                <div className="w-8 h-8 rounded-xl bg-emerald-600 text-white grid place-items-center shrink-0">
                  <MessageCircle className="w-4 h-4" />
                </div>
                <div>
                  <h2 className="text-base font-extrabold text-slate-900">
                    Notifikasi WhatsApp Otomatis Penginputan Soal
                  </h2>
                  <p className="text-xs text-slate-500">
                    Setiap input, edit, atau impor soal Excel/CSV memicu kartu kirim cepat ke WhatsApp{' '}
                    <strong className="text-slate-900">{formatWaDisplayNumber(curWaNumber)}</strong> ({formatWaPhoneDigits(curWaNumber)}) + pencatatan log Super Admin.
                  </p>
                </div>
              </div>
              <div className="flex flex-wrap items-center gap-1.5">
                <span
                  className={`text-[10px] font-extrabold px-2.5 py-1 rounded-md ${
                    curWaEnabled
                      ? 'bg-emerald-100 text-emerald-900'
                      : 'bg-slate-200 text-slate-700'
                  }`}
                >
                  {curWaEnabled ? 'NOTIFIKASI WA AKTIF' : 'NOTIFIKASI WA NONAKTIF'}
                </span>
              </div>
            </div>

            <div className="grid grid-cols-1 md:grid-cols-12 gap-3 items-end">
              <div className="md:col-span-3">
                <label className="block text-xs font-semibold text-slate-700 mb-1">
                  Nomor WhatsApp Tujuan
                </label>
                <input
                  type="text"
                  maxLength={30}
                  value={curWaNumber}
                  onChange={(e) => setWaNumberInput(e.target.value)}
                  placeholder="082291787878"
                  className={`w-full px-3 py-2 border border-slate-200 rounded-lg text-sm font-mono ${
                    globalDeny ? 'role-locked' : ''
                  }`}
                />
              </div>
              <div className="md:col-span-4">
                <label className="block text-xs font-semibold text-slate-700 mb-1">
                  URL Webhook Push WA (Opsional · HTTPS)
                </label>
                <input
                  type="url"
                  maxLength={300}
                  value={curWaWebhook}
                  onChange={(e) => setWaWebhookInput(e.target.value)}
                  placeholder="https://... (kosongkan jika menggunakan klik Kirim WA langsung)"
                  className={`w-full px-3 py-2 border border-slate-200 rounded-lg text-sm ${
                    globalDeny ? 'role-locked' : ''
                  }`}
                />
              </div>
              <div className="md:col-span-5 flex flex-wrap items-center gap-2">
                <button
                  type="button"
                  onClick={() =>
                    guardAction(globalDeny, () => {
                      const next = !curWaEnabled;
                      setWaEnabledInput(next);
                    })
                  }
                  className={`px-3 py-2 rounded-lg text-xs font-bold cursor-pointer ${
                    globalDeny ? 'role-locked ' : ''
                  }${
                    curWaEnabled
                      ? 'bg-emerald-100 text-emerald-900 border border-emerald-200'
                      : 'bg-slate-100 text-slate-700 border border-slate-200'
                  }`}
                >
                  {curWaEnabled ? 'Status: Aktif' : 'Status: Nonaktif'}
                </button>
                <button
                  type="button"
                  onClick={handleSaveWaConfig}
                  className={`px-3.5 py-2 rounded-lg text-xs font-bold bg-teal-700 text-white hover:bg-teal-800 cursor-pointer ${
                    globalDeny ? 'role-locked' : ''
                  }`}
                >
                  Simpan Konfigurasi WA
                </button>
                <button
                  type="button"
                  onClick={() =>
                    guardAction(globalDeny, async () => {
                      await onNotifyQuestionInput({
                        unit: 'SMKS',
                        kelas: 'X',
                        subject: 'Uji Coba Notifikasi Input Soal',
                        actionLabel: 'Tes Notifikasi WhatsApp',
                        count: 1,
                        sampleText: 'Pengujian notifikasi otomatis penginputan soal ke WA 082291787878.',
                      });
                    })
                  }
                  className={`px-3 py-2 rounded-lg text-xs font-bold bg-emerald-600 text-white hover:bg-emerald-700 cursor-pointer ${
                    globalDeny ? 'role-locked' : ''
                  }`}
                >
                  Uji Notifikasi WA
                </button>
              </div>
            </div>
          </div>
        </div>
      )}

      {/* Tab 2: Mapel & Bank Soal */}
      {subTab === 'mapel' && (
        <div className="space-y-4">
          <div className="bg-white border border-slate-200 rounded-2xl p-4">
            <h2 className="text-base font-extrabold text-slate-900">
              Tambah Mata Pelajaran (Lintas Satuan Pendidikan)
            </h2>
            <div className="grid grid-cols-1 sm:grid-cols-2 lg:grid-cols-12 gap-2.5 mt-3 items-end">
              <div className="lg:col-span-2">
                <label className="block text-xs font-semibold text-slate-700 mb-1">Satuan Pendidikan</label>
                <select
                  value={manualUnit}
                  onChange={(e) => {
                    const nextU = e.target.value as UnitCode;
                    if (isAuthenticated && !canManageUnit(nextU)) {
                      onDeniedAction(denyMsgForUnit(nextU));
                      return;
                    }
                    setManualUnit(nextU);
                  }}
                  className="w-full px-3 py-2 border border-slate-200 rounded-lg text-sm bg-white"
                >
                  <option value="SMKS">SMKS GIAT BANGUN NEGERI</option>
                  <option value="SMPS">SMPS GIAT BANGUN NEGERI</option>
                  <option value="SDS">SDS GIAT BANGUN NEGERI</option>
                </select>
              </div>
              <div className="lg:col-span-2">
                <label className="block text-xs font-semibold text-slate-700 mb-1">Kelas</label>
                <select
                  value={resolvedManualKelas}
                  onChange={(e) => setManualKelas(e.target.value)}
                  className="w-full px-3 py-2 border border-slate-200 rounded-lg text-sm bg-white"
                >
                  {manualClasses.map((k) => (
                    <option key={k} value={k}>
                      Kelas {k}
                    </option>
                  ))}
                </select>
              </div>
              <div className="lg:col-span-3">
                <label className="block text-xs font-semibold text-slate-700 mb-1">Nama Mata Pelajaran</label>
                <input
                  type="text"
                  maxLength={140}
                  value={manualSubjectName}
                  onChange={(e) => setManualSubjectName(e.target.value)}
                  placeholder="Contoh: IPA Terpadu / Tematik"
                  className="w-full px-3 py-2 border border-slate-200 rounded-lg text-sm"
                />
              </div>
              <div className="lg:col-span-2">
                <label className="block text-xs font-semibold text-slate-700 mb-1">Guru Pengampu</label>
                <input
                  type="text"
                  maxLength={120}
                  value={manualTeacherName}
                  onChange={(e) => setManualTeacherName(e.target.value)}
                  placeholder="Nama Guru"
                  className="w-full px-3 py-2 border border-slate-200 rounded-lg text-sm"
                />
              </div>
              <div className="lg:col-span-1">
                <label className="block text-xs font-semibold text-slate-700 mb-1">Durasi (m)</label>
                <input
                  type="number"
                  min={1}
                  max={360}
                  value={manualDurasi}
                  onChange={(e) => setManualDurasi(Number(e.target.value))}
                  className="w-full px-2.5 py-2 border border-slate-200 rounded-lg text-sm"
                />
              </div>
              <div className="lg:col-span-1">
                <label className="block text-xs font-semibold text-slate-700 mb-1">KKM</label>
                <input
                  type="number"
                  min={0}
                  max={100}
                  value={manualKkm}
                  onChange={(e) => setManualKkm(Number(e.target.value))}
                  className="w-full px-2.5 py-2 border border-slate-200 rounded-lg text-sm"
                />
              </div>
              <div className="lg:col-span-1">
                <button
                  type="button"
                  onClick={handleAddManualSubject}
                  className={`w-full px-3 py-2 rounded-lg text-xs font-bold bg-teal-700 text-white hover:bg-teal-800 cursor-pointer h-[38px] ${
                    !canManageUnit(manualUnit) ? 'role-locked' : ''
                  }`}
                >
                  + Mapel
                </button>
              </div>
            </div>
          </div>

          <div className="bg-white border border-slate-200 rounded-2xl p-4">
            <div className="flex flex-wrap items-center justify-between gap-2">
              <div className="flex flex-wrap items-center gap-2">
                <h2 className="text-base font-extrabold text-slate-900">
                  Daftar Seluruh Mata Pelajaran &amp; Status Ujian
                </h2>
              </div>
              <div className="flex flex-wrap gap-2">
                <select
                  value={effectiveUnitFilter}
                  onChange={(e) => {
                    if (!curRole.isGlobal && e.target.value !== curRole.unit) {
                      onDeniedAction(`Tugas Anda khusus ${curRole.unit}`);
                      return;
                    }
                    setFilterSubjUnit(e.target.value);
                    setFilterSubjKelas('');
                  }}
                  className="px-3 py-1.5 border border-slate-200 rounded-lg text-xs bg-white"
                >
                  <option value="">Semua Unit</option>
                  <option value="SMKS">SMKS</option>
                  <option value="SMPS">SMPS</option>
                  <option value="SDS">SDS</option>
                </select>
                <select
                  value={filterSubjKelas}
                  onChange={(e) => setFilterSubjKelas(e.target.value)}
                  className="px-3 py-1.5 border border-slate-200 rounded-lg text-xs bg-white"
                >
                  <option value="">Semua Kelas</option>
                  {filterSubjClassKeys.map((k) => (
                    <option key={k} value={k}>
                      Kelas {k}
                    </option>
                  ))}
                </select>
              </div>
            </div>

            <div className="overflow-x-auto mt-3 border border-slate-200 rounded-xl">
              <table className="w-full text-xs sm:text-sm border-collapse">
                <thead>
                  <tr className="bg-slate-100 text-slate-600 text-left text-[11px] uppercase">
                    <th className="px-3 py-2.5">Unit</th>
                    <th className="px-3 py-2.5">Kelas</th>
                    <th className="px-3 py-2.5">Mata Pelajaran</th>
                    <th className="px-3 py-2.5">Guru Pengampu</th>
                    <th className="px-3 py-2.5">Soal</th>
                    <th className="px-3 py-2.5">Durasi / KKM</th>
                    <th className="px-3 py-2.5">Status Ujian</th>
                    <th className="px-3 py-2.5 text-right">Aksi</th>
                  </tr>
                </thead>
                <tbody className="divide-y divide-slate-200">
                  {!filteredSubjects.length ? (
                    <tr>
                      <td colSpan={8} className="px-3 py-6 text-center text-xs text-slate-500">
                        Belum ada mata pelajaran.
                      </td>
                    </tr>
                  ) : (
                    filteredSubjects.map((s) => {
                      const u = s.unit || 'SMKS';
                      const unitOk = canManageUnit(u);
                      const canDel = canResetOrDeleteUnit(u);
                      const rowEditDeny = !unitOk ? denyMsgForUnit(u) : '';
                      const allowDeleteSubject = isSuper || ((s.isCustom || u === 'SMPS' || u === 'SDS') && (!isAuthenticated || canDel));
                      return (
                        <tr key={s.id} className="hover:bg-slate-50">
                          <td className="px-3 py-2 font-bold">{u}</td>
                          <td className="px-3 py-2">Kls {s.kelas}</td>
                          <td className="px-3 py-2 font-semibold">
                            <span>{s.subject}</span>
                          </td>
                          <td className="px-3 py-2 text-slate-500 text-xs">{s.teacherName || '-'}</td>
                          <td className="px-3 py-2 font-mono">{s.questionCount || 0}</td>
                          <td className="px-3 py-2 font-mono">
                            {s.durationMin || 60}m / {s.kkm ?? 75}
                          </td>
                          <td className="px-3 py-2">
                            <span
                              className={`text-[10px] font-bold px-2 py-0.5 rounded-md ${
                                s.open ? 'bg-green-100 text-green-800' : 'bg-red-100 text-red-800'
                              }`}
                            >
                              {s.open ? 'DIBUKA' : 'DITUTUP'}
                            </span>
                          </td>
                          <td className="px-3 py-2 text-right">
                            <div className="inline-flex flex-wrap items-center justify-end gap-1.5">
                              <button
                                type="button"
                                onClick={() =>
                                  guardAction(rowEditDeny, async () => {
                                    await updateDoc(doc(db, 'subjects', s.id), {
                                      open: !s.open,
                                      forced: false,
                                      updatedBy: actorId,
                                      updatedAt: serverTimestamp(),
                                    });
                                    await onLog(u, !s.open ? 'Buka Mapel' : 'Tutup Mapel', s.subject);
                                    onToast(`${s.subject}${!s.open ? ' dibuka.' : ' ditutup.'}`);
                                  })
                                }
                                className={`px-2.5 py-1 rounded-md text-[11px] font-bold text-white cursor-pointer ${
                                  rowEditDeny ? 'role-locked ' : ''
                                }${s.open ? 'bg-red-600' : 'bg-green-600'}`}
                              >
                                {s.open ? 'Tutup' : 'Buka'}
                              </button>
                              <button
                                type="button"
                                onClick={() =>
                                  guardAction(rowEditDeny, async () => {
                                    await updateDoc(doc(db, 'subjects', s.id), {
                                      extraMin: clampInt((s.extraMin || 0) + 5, 0, 300),
                                      updatedBy: actorId,
                                      updatedAt: serverTimestamp(),
                                    });
                                    onToast(`Waktu ${s.subject} +5m.`);
                                  })
                                }
                                className={`px-2.5 py-1 rounded-md text-[11px] font-bold bg-slate-100 border border-slate-200 text-slate-800 cursor-pointer ${
                                  rowEditDeny ? 'role-locked' : ''
                                }`}
                              >
                                +5m
                              </button>
                              <button
                                type="button"
                                onClick={() => guardAction(rowEditDeny, () => openEditMapel(s))}
                                className={`px-2.5 py-1 rounded-md text-[11px] font-bold bg-indigo-50 border border-indigo-200 text-indigo-900 cursor-pointer ${
                                  rowEditDeny ? 'role-locked' : ''
                                }`}
                              >
                                Edit
                              </button>
                              <button
                                type="button"
                                onClick={() => openManageQuestions(s)}
                                className={`px-2.5 py-1 rounded-md text-[11px] font-bold bg-teal-700 text-white cursor-pointer ${
                                  !unitOk ? 'role-locked' : ''
                                }`}
                              >
                                Kelola Soal
                              </button>
                              {allowDeleteSubject && (
                                <button
                                  type="button"
                                  onClick={() => {
                                    const deny = !unitOk
                                      ? denyMsgForUnit(u)
                                      : !canDel
                                      ? 'Operator hanya memiliki akses edit, tidak diizinkan menghapus mapel'
                                      : '';
                                    guardAction(deny, () => {
                                      onOpenConfirm(
                                        'Hapus Mata Pelajaran?',
                                        `Mata pelajaran "${s.subject}" (${u} Kelas ${s.kelas}) beserta seluruh butir soalnya akan dihapus permanen.`,
                                        'Ya, Hapus Mapel',
                                        async () => {
                                          const qSnap = await getDocs(
                                            query(
                                              collection(db, 'subjects', s.id, 'questions'),
                                              where('subjectId', '==', s.id)
                                            )
                                          );
                                          if (!qSnap.empty) {
                                            await commitOpsChunked(qSnap.docs.map((qd) => (b) => b.delete(qd.ref)));
                                          }
                                          await deleteDoc(doc(db, 'subjects', s.id));
                                          if (manageSubjId === s.id) setManageSubjId(null);
                                          if (editingSubjId === s.id) setEditingSubjId(null);
                                          await onLog(u, 'Hapus Mapel', `${s.subject} (Kls ${s.kelas})`);
                                          onToast('Mapel dihapus.');
                                        }
                                      );
                                    });
                                  }}
                                  className={`px-2.5 py-1 rounded-md text-[11px] font-bold bg-red-100 border border-red-200 text-red-900 cursor-pointer ${
                                    !canDel ? 'role-locked' : ''
                                  }`}
                                >
                                  Hapus
                                </button>
                              )}
                            </div>
                          </td>
                        </tr>
                      );
                    })
                  )}
                </tbody>
              </table>
            </div>
          </div>

          {/* Inline Edit Mapel Panel */}
          {editingSubjId && (
            <div className="bg-indigo-50/70 border border-indigo-200 rounded-2xl p-4 space-y-3">
              <div className="flex items-center justify-between gap-2">
                <div>
                  <h3 className="text-sm font-extrabold text-indigo-950">
                    Edit Pengaturan Mapel: {subjects.find((x) => x.id === editingSubjId)?.subject}
                  </h3>
                  <p className="text-xs text-indigo-800">
                    Ubah guru pengampu, durasi ujian, KKM, tambahan waktu, status buka/tutup, dan acak soal/opsi.
                  </p>
                </div>
                <button
                  type="button"
                  onClick={() => setEditingSubjId(null)}
                  className="px-3 py-1.5 rounded-lg text-xs font-bold bg-white border border-slate-200 text-slate-700 cursor-pointer"
                >
                  Tutup
                </button>
              </div>
              <div className="grid grid-cols-1 sm:grid-cols-2 lg:grid-cols-4 gap-3">
                <div>
                  <label className="block text-xs font-semibold text-slate-700 mb-1">Guru Pengampu</label>
                  <input
                    type="text"
                    maxLength={120}
                    value={editTeacher}
                    onChange={(e) => setEditTeacher(e.target.value)}
                    className="w-full px-3 py-2 border border-slate-200 rounded-lg text-sm bg-white"
                  />
                </div>
                <div>
                  <label className="block text-xs font-semibold text-slate-700 mb-1">Durasi (menit)</label>
                  <input
                    type="number"
                    min={1}
                    max={360}
                    value={editDuration}
                    onChange={(e) => setEditDuration(Number(e.target.value))}
                    className="w-full px-3 py-2 border border-slate-200 rounded-lg text-sm bg-white"
                  />
                </div>
                <div>
                  <label className="block text-xs font-semibold text-slate-700 mb-1">KKM</label>
                  <input
                    type="number"
                    min={0}
                    max={100}
                    value={editKkm}
                    onChange={(e) => setEditKkm(Number(e.target.value))}
                    className="w-full px-3 py-2 border border-slate-200 rounded-lg text-sm bg-white"
                  />
                </div>
                <div>
                  <label className="block text-xs font-semibold text-slate-700 mb-1">Tambahan Waktu (menit)</label>
                  <input
                    type="number"
                    min={0}
                    max={300}
                    value={editExtraMin}
                    onChange={(e) => setEditExtraMin(Number(e.target.value))}
                    className="w-full px-3 py-2 border border-slate-200 rounded-lg text-sm bg-white"
                  />
                </div>
              </div>
              <div className="flex flex-wrap items-center gap-4 text-xs font-semibold text-slate-800">
                <label className="inline-flex items-center gap-1.5 cursor-pointer">
                  <input type="checkbox" checked={editOpen} onChange={(e) => setEditOpen(e.target.checked)} />
                  Buka Akses Ujian
                </label>
                <label className="inline-flex items-center gap-1.5 cursor-pointer">
                  <input
                    type="checkbox"
                    checked={editPracticeLocked}
                    onChange={(e) => setEditPracticeLocked(e.target.checked)}
                  />
                  Kunci Mode Latihan
                </label>
                <label className="inline-flex items-center gap-1.5 cursor-pointer">
                  <input type="checkbox" checked={editShuffleQ} onChange={(e) => setEditShuffleQ(e.target.checked)} />
                  Acak Urutan Soal
                </label>
                <label className="inline-flex items-center gap-1.5 cursor-pointer">
                  <input
                    type="checkbox"
                    checked={editShuffleOpts}
                    onChange={(e) => setEditShuffleOpts(e.target.checked)}
                  />
                  Acak Pilihan Jawaban
                </label>
                <button
                  type="button"
                  disabled={savingEditMapel}
                  onClick={handleSaveEditMapel}
                  className="ml-auto px-4 py-2 rounded-lg text-xs font-bold bg-indigo-700 text-white hover:bg-indigo-800 cursor-pointer disabled:opacity-50"
                >
                  {savingEditMapel ? 'Menyimpan...' : 'Simpan Pengaturan Mapel'}
                </button>
              </div>
            </div>
          )}

          {/* Inline Question Manager Panel */}
          {managedSubject && (
            <div className="bg-white border-2 border-teal-600/40 rounded-2xl p-4 space-y-4">
              <div className="flex flex-wrap items-center justify-between gap-2 border-b border-slate-200 pb-3">
                <div>
                  <div className="flex flex-wrap items-center gap-2">
                    <h3 className="text-base font-extrabold text-slate-900">
                      Kelola Bank Soal: {managedSubject.subject} ({managedSubject.unit} · Kelas {managedSubject.kelas})
                    </h3>
                  </div>
                  <p className="text-xs text-slate-500">
                    Total aktif saat ini: <strong>{manageQs.length} butir soal</strong>. Setiap penyimpanan melakukan pemeriksaan duplikat ke Firebase &amp; memicu notifikasi WA {formatWaDisplayNumber(curWaNumber)}.
                  </p>
                </div>
                <div className="flex flex-wrap gap-2">
                  {(isSuper || canResetOrDeleteUnit(managedSubject.unit || 'SMKS')) && manageQs.length > 0 && (
                    <button
                      type="button"
                      onClick={() => {
                        const u = managedSubject.unit || 'SMKS';
                        onOpenConfirm(
                          'Hapus Semua Soal?',
                          `Seluruh ${manageQs.length} soal pada "${managedSubject.subject}" akan dihapus permanen.`,
                          'Ya, Hapus Semua Soal',
                          async () => {
                            await commitOpsChunked(
                              allManageQs.map((q) => (b) => b.delete(doc(db, 'subjects', managedSubject.id, 'questions', q.id)))
                            );
                            await updateDoc(doc(db, 'subjects', managedSubject.id), {
                              questionCount: 0,
                              updatedBy: actorId,
                              updatedAt: serverTimestamp(),
                            });
                            await onLog(u, 'Hapus Semua Soal', managedSubject.subject);
                            onToast('Semua soal berhasil dihapus.');
                          }
                        );
                      }}
                      className="px-3 py-1.5 rounded-lg text-xs font-bold bg-red-100 border border-red-200 text-red-900 cursor-pointer"
                    >
                      Hapus Semua Soal
                    </button>
                  )}
                  <button
                    type="button"
                    onClick={() => setManageSubjId(null)}
                    className="px-3 py-1.5 rounded-lg text-xs font-bold bg-slate-100 border border-slate-200 text-slate-700 cursor-pointer"
                  >
                    Tutup Panel Soal
                  </button>
                </div>
              </div>

              <div className="space-y-4">
                <UnifiedQuestionForm
                  unit={managedUnit}
                  sectionLabel={editQId ? 'Edit Butir Soal' : 'Tambah Butir Soal'}
                  targetLabel={`${managedSubject.subject} (${managedUnit} · Kelas ${managedSubject.kelas})`}
                  editQId={editQId}
                  qExternalId={qExternalId}
                  setQExternalId={setQExternalId}
                  qType={qType}
                  setQType={setQType}
                  qText={qText}
                  setQText={setQText}
                  qImageUrl={qImageUrl}
                  setQImageUrl={setQImageUrl}
                  qOpts={qOpts}
                  setQOpts={setQOpts}
                  qOptImages={qOptImages}
                  setQOptImages={setQOptImages}
                  useFiveOpts={useFiveOpts}
                  setUseFiveOpts={setUseFiveOpts}
                  qAns={qAns}
                  setQAns={setQAns}
                  qCorrectAnswers={qCorrectAnswers}
                  setQCorrectAnswers={setQCorrectAnswers}
                  qExplanation={qExplanation}
                  setQExplanation={setQExplanation}
                  qWeight={qWeight}
                  setQWeight={setQWeight}
                  qSource={qSource}
                  setQSource={setQSource}
                  mediaLibrary={mediaLibrary}
                  onMediaUploaded={(item) => mergeMediaItems([item])}
                  savingQ={savingQ}
                  checkBusy={checkBusy}
                  effectiveEditDeny={
                    !canManageUnit(managedUnit)
                      ? denyMsgForUnit(managedUnit)
                      : !isRealSuperAdmin && Boolean(examSettings?.disabledFeatures?.questionInput)
                      ? 'Fitur input & edit soal sedang dinonaktifkan sementara oleh Super Admin'
                      : ''
                  }
                  onSave={handleSaveManagedQuestion}
                  onCancelEdit={resetQForm}
                  onToast={onToast}
                />

                <UnifiedExcelImportCard
                  unit={managedUnit}
                  sectionLabel="Impor Massal Template Excel Terpadu (.xlsx / .csv)"
                  effectiveEditDeny={
                    !canManageUnit(managedUnit)
                      ? denyMsgForUnit(managedUnit)
                      : !isRealSuperAdmin && Boolean(examSettings?.disabledFeatures?.questionInput)
                      ? 'Fitur input & edit soal sedang dinonaktifkan sementara oleh Super Admin'
                      : ''
                  }
                  excelDisabledBySa={!isRealSuperAdmin && Boolean(examSettings?.disabledFeatures?.excelImport)}
                  canDel={isSuper || canResetOrDeleteUnit(managedUnit)}
                  mediaLibrary={mediaLibrary}
                  mediaLoading={mediaLoading}
                  canDeleteMedia={isSuper || canResetOrDeleteUnit(managedUnit)}
                  onRefreshMedia={() => void refreshMedia()}
                  onMediaUploaded={mergeMediaItems}
                  onMediaDeleted={(storedName) =>
                    setMediaLibrary((prev) => prev.filter((m) => m.storedName !== storedName))
                  }
                  excelFileName={excelFileName}
                  excelParsedQs={excelParsedQs}
                  excelErrors={excelErrors}
                  excelWarnings={excelWarnings}
                  excelMode={excelMode}
                  setExcelMode={setExcelMode}
                  importingExcel={importingExcel}
                  checkBusy={checkBusy}
                  onSelectExcelFile={handleExcelFileSelect}
                  onRematchMedia={handleRematchMedia}
                  onUpdateParsedRow={(idx, patch) =>
                    setExcelParsedQs((prev) =>
                      prev.map((row, ri) => (ri === idx ? { ...row, ...patch } : row))
                    )
                  }
                  onSaveExcel={handleConfirmExcelImport}
                  onCancelExcel={() => {
                    setExcelParsedQs([]);
                    setExcelErrors([]);
                    setExcelWarnings([]);
                    setExcelFileName('');
                    excelLastFileRef.current = null;
                  }}
                  onDeniedAction={onDeniedAction}
                  onToast={onToast}
                  guardAction={guardAction}
                />
              </div>

              {/* Panel Deteksi Duplikat & Pembersihan Otomatis */}
              <QuestionCheckPanel
                unit={managedSubject.unit || 'SMKS'}
                actorId={actorId}
                canManage={canManageUnit(managedSubject.unit || 'SMKS')}
                denyReason={denyMsgForUnit(managedSubject.unit || 'SMKS')}
                activeSubject={managedSubject}
                unitSubjects={subjects.filter(
                  (x) => (x.unit || 'SMKS') === (managedSubject.unit || 'SMKS')
                )}
                sessions={sessions}
                archivedQuestionsInSubject={archivedManageQs}
                checkItems={checkItems}
                checkSummary={checkSummary}
                checkBusy={checkBusy}
                saveBusy={savingQ || importingExcel}
                onSaveVariation={handleSaveSingleVariation}
                onSaveBatchApproved={handleSaveBatchApproved}
                onDismissCheckResult={() => {
                  setCheckItems(null);
                  setCheckSummary(null);
                }}
                onOpenConfirm={onOpenConfirm}
                onDeniedAction={onDeniedAction}
                onToast={onToast}
                onLog={onLog}
              />

              {/* Daftar Soal Tersimpan */}
              <div className="border border-slate-200 rounded-xl divide-y divide-slate-200 max-h-96 overflow-y-auto">
                {loadingManageQs ? (
                  <div className="p-4 text-center text-xs text-slate-500">Memuat daftar soal...</div>
                ) : !manageQs.length ? (
                  <div className="p-4 text-center text-xs text-slate-500">Belum ada soal pada mapel ini.</div>
                ) : (
                  manageQs.map((q, idx) => {
                    const u = managedSubject.unit || 'SMKS';
                    const qEditBlocked = !canManageUnit(u)
                      ? denyMsgForUnit(u)
                      : !isRealSuperAdmin && Boolean(examSettings?.disabledFeatures?.questionInput)
                      ? 'Fitur input & edit soal sedang dinonaktifkan sementara oleh Super Admin'
                      : '';
                    const qt: QuestionType = q.questionType || 'pg';
                    return (
                      <div key={q.id} className="p-3 flex flex-col sm:flex-row sm:items-start justify-between gap-2">
                        <div className="min-w-0 text-xs space-y-1.5">
                          <div className="flex flex-wrap items-center gap-1.5 font-bold text-slate-900">
                            <span>
                              {idx + 1}. {q.text}
                            </span>
                            {qt !== 'pg' && (
                              <span className="px-1.5 py-0.5 rounded bg-indigo-50 text-indigo-800 border border-indigo-200 text-[10px] font-bold">
                                {qt === 'pg_kompleks' ? 'PG Kompleks' : 'Benar / Salah'}
                              </span>
                            )}
                            {q.externalId && (
                              <span className="px-1.5 py-0.5 rounded bg-slate-100 text-slate-600 font-mono text-[10px]">
                                {q.externalId}
                              </span>
                            )}
                            {(q.weight ?? 1) !== 1 && (
                              <span className="px-1.5 py-0.5 rounded bg-amber-50 text-amber-800 border border-amber-200 text-[10px] font-bold">
                                Bobot {q.weight}
                              </span>
                            )}
                          </div>
                          {q.questionImageUrl && (
                            <button
                              type="button"
                              onClick={() =>
                                setZoomImg({
                                  src: q.questionImageUrl!,
                                  caption: `Gambar Soal #${idx + 1}`,
                                })
                              }
                              className="inline-block border border-slate-200 rounded-lg p-1 bg-slate-50 hover:border-teal-400 cursor-pointer"
                            >
                              <img
                                src={q.questionImageUrl}
                                alt={`Soal ${idx + 1}`}
                                referrerPolicy="no-referrer"
                                className="max-h-24 w-auto object-contain rounded"
                              />
                            </button>
                          )}
                          <div className="flex flex-wrap gap-2 text-[11px] text-slate-600">
                            {q.options.map((op, oi) => {
                              const badge = formatOptionAnswerBadge(q, oi);
                              const opImg = q.optionImages?.[oi];
                              return (
                                <span
                                  key={oi}
                                  className={`inline-flex items-center gap-1 px-2 py-0.5 rounded ${
                                    badge.selected
                                      ? 'bg-emerald-100 text-emerald-900 font-bold'
                                      : 'bg-slate-100 text-slate-700'
                                  }`}
                                >
                                  <span>
                                    {OPT_KEYS[oi]}. {op || (opImg ? '(Gambar)' : '')}
                                    {badge.tag}
                                  </span>
                                  {opImg && (
                                    <button
                                      type="button"
                                      onClick={() =>
                                        setZoomImg({
                                          src: opImg,
                                          caption: `Soal #${idx + 1} · Opsi ${OPT_KEYS[oi]}`,
                                        })
                                      }
                                      className="border border-slate-200 rounded bg-white p-0.5 cursor-pointer"
                                    >
                                      <img
                                        src={opImg}
                                        alt={`Opsi ${OPT_KEYS[oi]}`}
                                        referrerPolicy="no-referrer"
                                        className="h-6 w-9 object-contain"
                                      />
                                    </button>
                                  )}
                                </span>
                              );
                            })}
                          </div>
                          {q.explanation && (
                            <div className="text-[11px] text-slate-500 italic">
                              Pembahasan: {q.explanation}
                            </div>
                          )}
                        </div>
                        <div className="flex flex-wrap items-center gap-1.5 shrink-0">
                          <button
                            type="button"
                            onClick={() => {
                              if (qEditBlocked) {
                                return onDeniedAction(qEditBlocked);
                              }
                              const existingQt: QuestionType = q.questionType || 'pg';
                              setEditQId(q.id);
                              setQExternalId(q.externalId || '');
                              setQType(existingQt);
                              setQText(q.text);
                              setQImageUrl(q.questionImageUrl || '');
                              setUseFiveOpts(q.options.length >= 5);
                              setQOpts([
                                q.options[0] || '',
                                q.options[1] || '',
                                q.options[2] || '',
                                q.options[3] || '',
                                q.options[4] || '',
                              ]);
                              setQOptImages([
                                q.optionImages?.[0] || '',
                                q.optionImages?.[1] || '',
                                q.optionImages?.[2] || '',
                                q.optionImages?.[3] || '',
                                q.optionImages?.[4] || '',
                              ]);
                              setQAns(clampInt(q.answer, 0, Math.max(0, q.options.length - 1)));
                              if (existingQt === 'pg_kompleks') {
                                setQCorrectAnswers(
                                  Array.isArray(q.correctAnswers) && q.correctAnswers.length
                                    ? q.correctAnswers
                                    : [q.answer]
                                );
                              } else if (existingQt === 'benar_salah') {
                                setQCorrectAnswers(
                                  Array.from({ length: 5 }, (_, i) =>
                                    Array.isArray(q.correctAnswers) && q.correctAnswers[i] !== undefined
                                      ? q.correctAnswers[i]
                                      : i === q.answer
                                      ? 1
                                      : 0
                                  )
                                );
                              } else {
                                setQCorrectAnswers([q.answer]);
                              }
                              setQExplanation(q.explanation || '');
                              setQWeight(q.weight && q.weight > 0 ? q.weight : 1);
                              setQSource(q.source || '');
                            }}
                            className={`px-2.5 py-1 rounded-md text-[11px] font-bold bg-indigo-50 border border-indigo-200 text-indigo-900 cursor-pointer ${
                              qEditBlocked ? 'role-locked' : ''
                            }`}
                          >
                            Edit
                          </button>
                          {(isSuper || canResetOrDeleteUnit(u)) && (
                            <button
                              type="button"
                              onClick={() => {
                                onOpenConfirm(
                                  'Hapus Butir Soal?',
                                  `Butir soal nomor ${idx + 1} pada "${managedSubject.subject}" akan dihapus permanen.`,
                                  'Ya, Hapus Soal',
                                  async () => {
                                    await deleteDoc(doc(db, 'subjects', managedSubject.id, 'questions', q.id));
                                    await updateDoc(doc(db, 'subjects', managedSubject.id), {
                                      questionCount: clampInt(Math.max(0, manageQs.length - 1), 0, 500),
                                      updatedBy: actorId,
                                      updatedAt: serverTimestamp(),
                                    });
                                    await onLog(u, 'Hapus Soal', `${managedSubject.subject} #${idx + 1}`);
                                    if (editQId === q.id) resetQForm();
                                    onToast('Soal dihapus.');
                                  }
                                );
                              }}
                              className="px-2.5 py-1 rounded-md text-[11px] font-bold bg-red-100 border border-red-200 text-red-900 cursor-pointer"
                            >
                              Hapus
                            </button>
                          )}
                        </div>
                      </div>
                    );
                  })
                )}
              </div>

              {zoomImg && (
                <ImageZoomModal
                  src={zoomImg.src}
                  caption={zoomImg.caption}
                  onClose={() => setZoomImg(null)}
                />
              )}
            </div>
          )}
        </div>
      )}

      {/* Tab 3: Pemantauan Real-Time */}
      {subTab === 'live' && (
        <div className="bg-white border border-slate-200 rounded-2xl p-4">
          <div className="flex flex-wrap items-center justify-between gap-2">
            <div>
              <h2 className="text-base font-extrabold text-slate-900">
                Pemantauan Peserta Ujian Lintas Satuan Pendidikan
              </h2>
              <p className="text-xs text-slate-500">
                Intervensi langsung: Koreksi, Terima, Reset Pelanggaran
                {(!isAuthenticated || curRole.canResetDelete)
                  ? ', atau Hapus / Reset sesi peserta kapan saja.'
                  : ' (Mode Operator: hanya akses edit, tidak diizinkan menghapus).'}
              </p>
            </div>
            <div className="flex flex-wrap gap-2">
              <input
                type="search"
                value={searchLive}
                onChange={(e) => setSearchLive(e.target.value)}
                placeholder="Cari nama siswa..."
                className="px-3 py-1.5 border border-slate-200 rounded-lg text-xs w-44"
              />
              <select
                value={effectiveLiveUnitFilter}
                onChange={(e) => {
                  if (!curRole.isGlobal && e.target.value !== curRole.unit) {
                    onDeniedAction(`Tugas Anda khusus ${curRole.unit}`);
                    return;
                  }
                  setFilterLiveUnit(e.target.value);
                }}
                className="px-3 py-1.5 border border-slate-200 rounded-lg text-xs bg-white"
              >
                <option value="">Semua Unit</option>
                <option value="SMKS">SMKS</option>
                <option value="SMPS">SMPS</option>
                <option value="SDS">SDS</option>
              </select>
              <select
                value={filterLiveStatus}
                onChange={(e) => setFilterLiveStatus(e.target.value as 'all' | 'ongoing' | 'done')}
                className="px-3 py-1.5 border border-slate-200 rounded-lg text-xs bg-white"
              >
                <option value="all">Semua Status</option>
                <option value="ongoing">Sedang Ujian</option>
                <option value="done">Selesai</option>
              </select>
              {isSuper && (
                <button
                  type="button"
                  disabled={!filteredLive.length}
                  onClick={() =>
                    onOpenConfirm(
                      'Reset / Hapus Semua Sesi pada Filter Ini?',
                      `Sebanyak ${filteredLive.length} sesi peserta yang sedang ditampilkan akan dihapus permanen. Tindakan ini aktif penuh untuk Super Admin kapan saja.`,
                      'Ya, Reset & Hapus Sesi',
                      async () => {
                        await commitOpsChunked(
                          filteredLive.map((s) => (b) => b.delete(doc(db, 'sessions', s.id)))
                        );
                        await onLog(
                          (effectiveLiveUnitFilter as UnitCode) || 'ALL',
                          'Reset Massal Sesi Live',
                          `${filteredLive.length} sesi dihapus oleh Super Admin`
                        );
                        onToast(`${filteredLive.length} sesi berhasil direset/dihapus.`);
                      }
                    )
                  }
                  className="px-3 py-1.5 rounded-lg text-xs font-bold bg-red-600 text-white hover:bg-red-700 disabled:opacity-45 cursor-pointer"
                >
                  Hapus Sesi Filter Ini ({filteredLive.length})
                </button>
              )}
            </div>
          </div>

          <div className="overflow-x-auto mt-3 border border-slate-200 rounded-xl">
            <table className="w-full text-xs sm:text-sm border-collapse">
              <thead>
                <tr className="bg-slate-100 text-slate-600 text-left text-[11px] uppercase">
                  <th className="px-3 py-2.5">Nama</th>
                  <th className="px-3 py-2.5">Unit</th>
                  <th className="px-3 py-2.5">Kelas</th>
                  <th className="px-3 py-2.5">Mapel</th>
                  <th className="px-3 py-2.5">Status</th>
                  <th className="px-3 py-2.5">Terjawab</th>
                  <th className="px-3 py-2.5">Pelanggaran</th>
                  <th className="px-3 py-2.5">Nilai</th>
                  <th className="px-3 py-2.5">Sisa/Durasi</th>
                  <th className="px-3 py-2.5 text-right">Aksi</th>
                </tr>
              </thead>
              <tbody className="divide-y divide-slate-200">
                {!filteredLive.length ? (
                  <tr>
                    <td colSpan={10} className="px-3 py-6 text-center text-xs text-slate-500">
                      {!isAuthenticated
                        ? 'Masuk dengan Login Google untuk memantau sesi peserta ujian real-time.'
                        : 'Belum ada peserta ujian.'}
                    </td>
                  </tr>
                ) : (
                  filteredLive.map((s) => {
                    const u = s.unit || 'SMKS';
                    const viol = s.violations || 0;
                    const rem =
                      s.status === 'ongoing'
                        ? Math.max(0, (s.endTime - Date.now()) / 1000)
                        : s.usedSec || 0;
                    const unitOk = canManageUnit(u);
                    const canDel = canResetOrDeleteUnit(u);
                    const rowActionDeny = !unitOk ? denyMsgForUnit(u) : '';
                    return (
                      <tr key={s.id} className="hover:bg-slate-50">
                        <td className="px-3 py-2 font-semibold">
                          <span>{s.studentName}</span>
                          {s.practice ? ' (latihan)' : ''}
                        </td>
                        <td className="px-3 py-2 font-bold">{u}</td>
                        <td className="px-3 py-2">{s.kelas}</td>
                        <td className="px-3 py-2">{s.subject}</td>
                        <td className="px-3 py-2">
                          <strong className={s.status === 'ongoing' ? 'text-indigo-700' : 'text-green-700'}>
                            {s.status}
                          </strong>
                          {s.accepted && (
                            <span className="ml-1.5 text-[10px] font-bold px-1.5 py-0.5 rounded bg-green-100 text-green-800">
                              Diterima
                            </span>
                          )}
                        </td>
                        <td className="px-3 py-2 font-mono">
                          {Object.keys(s.answers || {}).length}/{s.total}
                        </td>
                        <td className={`px-3 py-2 font-mono font-bold ${viol > 0 ? 'text-red-700' : 'text-slate-500'}`}>
                          {viol}x
                        </td>
                        <td className="px-3 py-2 font-mono font-extrabold">
                          {s.status === 'ongoing' ? '•••' : s.score >= 0 ? s.score : '-'}
                        </td>
                        <td className="px-3 py-2 font-mono">{fmtTime(rem)}</td>
                        <td className="px-3 py-2 text-right">
                          <div className="inline-flex flex-wrap items-center justify-end gap-1.5">
                            <button
                              type="button"
                              onClick={() => guardAction(unitOk ? '' : denyMsgForUnit(u), () => onOpenKoreksi(s, true))}
                              className={`px-2.5 py-1 rounded-md text-[11px] font-bold bg-indigo-50 text-indigo-900 border border-indigo-200 cursor-pointer ${
                                !unitOk ? 'role-locked' : ''
                              }`}
                            >
                              Koreksi
                            </button>
                            <button
                              type="button"
                              onClick={() =>
                                guardAction(rowActionDeny, () => onTerimaSession(s, true))
                              }
                              className={`px-2.5 py-1 rounded-md text-[11px] font-bold cursor-pointer ${
                                rowActionDeny ? 'role-locked ' : ''
                              }${
                                s.accepted
                                  ? 'bg-green-600 text-white'
                                  : 'bg-green-100 text-green-900 border border-green-200'
                              }`}
                            >
                              Terima
                            </button>
                            <button
                              type="button"
                              disabled={viol === 0 && unitOk}
                              onClick={() => {
                                guardAction(rowActionDeny, async () => {
                                  await updateDoc(doc(db, 'sessions', s.id), {
                                    violations: 0,
                                    violationReason: '',
                                    updatedAt: serverTimestamp(),
                                  });
                                  await onLog(u, 'Reset Pelanggaran', s.studentName);
                                  onToast('Pelanggaran direset.');
                                });
                              }}
                              className={`px-2.5 py-1 rounded-md text-[11px] font-bold bg-slate-100 border border-slate-200 text-slate-800 disabled:opacity-45 cursor-pointer ${
                                rowActionDeny ? 'role-locked' : ''
                              }`}
                            >
                              Reset Pelanggaran
                            </button>
                            {(!isAuthenticated || canDel) && (
                              <button
                                type="button"
                                onClick={() => {
                                  const deny = !unitOk
                                    ? denyMsgForUnit(u)
                                    : !canDel
                                    ? 'Operator hanya memiliki akses edit, tidak diizinkan menghapus sesi'
                                    : '';
                                  guardAction(deny, () => {
                                    onOpenConfirm(
                                      'Hapus Sesi Peserta?',
                                      `Sesi ujian milik "${s.studentName}" (${s.subject}) akan dihapus permanen agar peserta dapat mengulang jika diperlukan.`,
                                      'Ya, Hapus Sesi',
                                      async () => {
                                        await deleteDoc(doc(db, 'sessions', s.id));
                                        await onLog(u, 'Hapus Sesi', `${s.studentName} (${s.subject})`);
                                        onToast('Sesi dihapus.');
                                      }
                                    );
                                  });
                                }}
                                className={`px-2.5 py-1 rounded-md text-[11px] font-bold bg-red-100 border border-red-200 text-red-900 cursor-pointer ${
                                  !canDel ? 'role-locked' : ''
                                }`}
                              >
                                Hapus
                              </button>
                            )}
                          </div>
                        </td>
                      </tr>
                    );
                  })
                )}
              </tbody>
            </table>
          </div>
        </div>
      )}

      {/* Tab 4: Rekap & Log Aktivitas */}
      {subTab === 'rekap' && (
        <div className="space-y-4">
          <div className="bg-white border border-slate-200 rounded-2xl p-4">
            <div className="flex flex-wrap items-center justify-between gap-2">
              <div className="flex flex-wrap items-center gap-2">
                <h2 className="text-base font-extrabold text-slate-900">Rekapitulasi Nilai Lintas Yayasan</h2>
              </div>
              <div className="flex flex-wrap gap-2">
                <select
                  value={effectiveRekapUnitFilter}
                  onChange={(e) => {
                    if (!curRole.isGlobal && e.target.value !== curRole.unit) {
                      onDeniedAction(`Tugas Anda khusus ${curRole.unit}`);
                      return;
                    }
                    setRekapUnit(e.target.value);
                  }}
                  className="px-3 py-1.5 border border-slate-200 rounded-lg text-xs bg-white"
                >
                  <option value="">Semua Unit</option>
                  <option value="SMKS">SMKS</option>
                  <option value="SMPS">SMPS</option>
                  <option value="SDS">SDS</option>
                </select>
                <button
                  type="button"
                  onClick={handleExportCsv}
                  className="px-3.5 py-1.5 rounded-lg text-xs font-bold bg-teal-700 text-white hover:bg-teal-800 cursor-pointer"
                >
                  Ekspor CSV Yayasan
                </button>
                {isSuper && (
                  <button
                    type="button"
                    disabled={!rekapList.length}
                    onClick={() =>
                      onOpenConfirm(
                        'Reset Semua Hasil pada Filter Ini?',
                        `Sebanyak ${rekapList.length} data hasil ujian selesai akan dihapus permanen. Akses reset aktif penuh untuk Super Admin.`,
                        'Ya, Reset Semua Hasil',
                        async () => {
                          await commitOpsChunked(
                            rekapList.map((s) => (b) => b.delete(doc(db, 'sessions', s.id)))
                          );
                          await onLog(
                            (effectiveRekapUnitFilter as UnitCode) || 'ALL',
                            'Reset Massal Hasil Ujian',
                            `${rekapList.length} hasil ujian dihapus`
                          );
                          onToast(`${rekapList.length} hasil ujian direset.`);
                        }
                      )
                    }
                    className="px-3.5 py-1.5 rounded-lg text-xs font-bold bg-red-600 text-white hover:bg-red-700 disabled:opacity-45 cursor-pointer"
                  >
                    Reset Semua Hasil Filter ({rekapList.length})
                  </button>
                )}
              </div>
            </div>

            <div className="overflow-x-auto mt-3 border border-slate-200 rounded-xl">
              <table className="w-full text-xs sm:text-sm border-collapse">
                <thead>
                  <tr className="bg-slate-100 text-slate-600 text-left text-[11px] uppercase">
                    <th className="px-3 py-2.5">No</th>
                    <th className="px-3 py-2.5">Unit</th>
                    <th className="px-3 py-2.5">Kelas</th>
                    <th className="px-3 py-2.5">Nama Siswa</th>
                    <th className="px-3 py-2.5">Mata Pelajaran</th>
                    <th className="px-3 py-2.5">Mode</th>
                    <th className="px-3 py-2.5">Benar</th>
                    <th className="px-3 py-2.5">Salah</th>
                    <th className="px-3 py-2.5">Nilai</th>
                    <th className="px-3 py-2.5">Waktu</th>
                    <th className="px-3 py-2.5 text-right">Aksi</th>
                  </tr>
                </thead>
                <tbody className="divide-y divide-slate-200">
                  {!rekapList.length ? (
                    <tr>
                      <td colSpan={11} className="px-3 py-6 text-center text-xs text-slate-500">
                        Belum ada hasil ujian selesai.
                      </td>
                    </tr>
                  ) : (
                    rekapList.map((s, idx) => {
                      const u = s.unit || 'SMKS';
                      const unitOk = canManageUnit(u);
                      const canDel = canResetOrDeleteUnit(u);
                      return (
                        <tr key={s.id} className="hover:bg-slate-50">
                          <td className="px-3 py-2 font-mono">{idx + 1}</td>
                          <td className="px-3 py-2 font-bold">{u}</td>
                          <td className="px-3 py-2">{s.kelas}</td>
                          <td className="px-3 py-2 font-semibold">
                            <span>{s.studentName}</span>
                          </td>
                          <td className="px-3 py-2">{s.subject}</td>
                          <td className="px-3 py-2">{s.practice ? 'Latihan' : 'Ujian'}</td>
                          <td className="px-3 py-2 font-mono">{s.correct}</td>
                          <td className="px-3 py-2 font-mono">{s.wrong}</td>
                          <td className="px-3 py-2 font-mono font-bold">{s.score}</td>
                          <td className="px-3 py-2 font-mono">{fmtTime(s.usedSec)}</td>
                          <td className="px-3 py-2 text-right">
                            <div className="inline-flex flex-wrap items-center justify-end gap-1.5">
                              <button
                                type="button"
                                onClick={() => guardAction(unitOk ? '' : denyMsgForUnit(u), () => onOpenKoreksi(s, true))}
                                className={`px-2.5 py-1 rounded-md text-[11px] font-bold bg-indigo-50 border border-indigo-200 text-indigo-900 cursor-pointer ${
                                  !unitOk ? 'role-locked' : ''
                                }`}
                              >
                                Koreksi
                              </button>
                              {(isSuper || !isAuthenticated || canDel) && (
                                <button
                                  type="button"
                                  onClick={() => {
                                    const deny = !unitOk
                                      ? denyMsgForUnit(u)
                                      : !canDel
                                      ? 'Operator hanya memiliki akses edit, tidak diizinkan menghapus hasil'
                                      : '';
                                    guardAction(deny, () =>
                                      onOpenConfirm(
                                        'Hapus Hasil Ujian?',
                                        `Hasil ujian "${s.studentName}" (${s.subject}) akan dihapus permanen.`,
                                        'Ya, Hapus Hasil',
                                        async () => {
                                          await deleteDoc(doc(db, 'sessions', s.id));
                                          await onLog(u, 'Hapus Hasil Rekap', `${s.studentName} (${s.subject})`);
                                          onToast('Hasil ujian dihapus.');
                                        }
                                      )
                                    );
                                  }}
                                  className={`px-2.5 py-1 rounded-md text-[11px] font-bold bg-red-100 border border-red-200 text-red-900 cursor-pointer ${
                                    !canDel ? 'role-locked' : ''
                                  }`}
                                >
                                  Hapus
                                </button>
                              )}
                            </div>
                          </td>
                        </tr>
                      );
                    })
                  )}
                </tbody>
              </table>
            </div>
          </div>

          <div className="bg-white border border-slate-200 rounded-2xl p-4">
            <h2 className="text-base font-extrabold text-slate-900">Log Aktivitas &amp; Riwayat Notifikasi WA Soal</h2>
            <div className="overflow-x-auto mt-3 border border-slate-200 rounded-xl">
              <table className="w-full text-xs sm:text-sm border-collapse">
                <thead>
                  <tr className="bg-slate-100 text-slate-600 text-left text-[11px] uppercase">
                    <th className="px-3 py-2.5">Aktor</th>
                    <th className="px-3 py-2.5">Target Unit</th>
                    <th className="px-3 py-2.5">Aksi</th>
                    <th className="px-3 py-2.5">Detail</th>
                    <th className="px-3 py-2.5 text-right">Tindak Lanjut</th>
                  </tr>
                </thead>
                <tbody className="divide-y divide-slate-200">
                  {!isRealSuperAdmin ? (
                    <tr>
                      <td colSpan={5} className="px-3 py-5 text-center text-xs text-slate-500">
                        {isAuthenticated
                          ? 'Log aktivitas lengkap khusus Super Admin Utama.'
                          : 'Masuk sebagai Super Admin untuk melihat log aktivitas.'}
                      </td>
                    </tr>
                  ) : !adminLogs.length ? (
                    <tr>
                      <td colSpan={5} className="px-3 py-5 text-center text-xs text-slate-500">
                        Belum ada aktivitas tercatat.
                      </td>
                    </tr>
                  ) : (
                    adminLogs.slice(0, 50).map((l) => {
                      const actLower = (l.action || '').toLowerCase();
                      const isWaOrQuestion = actLower.includes('wa') || actLower.includes('soal');
                      return (
                        <tr key={l.id}>
                          <td className="px-3 py-2">{l.actor || '-'}</td>
                          <td className="px-3 py-2 font-bold">{l.unit || '-'}</td>
                          <td className="px-3 py-2 font-semibold">{l.action || '-'}</td>
                          <td className="px-3 py-2 text-slate-600">{l.detail || '-'}</td>
                          <td className="px-3 py-2 text-right">
                            {isWaOrQuestion ? (
                              <a
                                href={buildWaLink(
                                  examSettings?.waNotifyNumber,
                                  `*LOG INPUT SOAL TKA*\nAksi: ${l.action}\nUnit: ${l.unit}\nDetail: ${l.detail}\nAktor: ${l.actor}`
                                )}
                                target="_blank"
                                rel="noopener noreferrer"
                                className="inline-flex items-center gap-1 px-2.5 py-1 rounded-md text-[11px] font-bold bg-emerald-600 text-white hover:bg-emerald-700 no-underline"
                              >
                                Kirim WA →
                              </a>
                            ) : (
                              <span className="text-[11px] text-slate-400">—</span>
                            )}
                          </td>
                        </tr>
                      );
                    })
                  )}
                </tbody>
              </table>
            </div>
          </div>
        </div>
      )}
      {subTab === 'dapodik' && (
        <DapodikSyncPanel
          curRole={curRole}
          isAuthenticated={isAuthenticated}
          isRealSuperAdmin={isRealSuperAdmin}
          actorId={actorId}
          examSettings={examSettings}
          canManageUnit={canManageUnit}
          canResetOrDeleteUnit={canResetOrDeleteUnit}
          denyMsgForUnit={denyMsgForUnit}
          onSaveSettings={onSaveSettings}
          onLog={onLog}
          onOpenConfirm={onOpenConfirm}
          onDeniedAction={onDeniedAction}
          onToast={onToast}
        />
      )}
    </section>
  );
};
