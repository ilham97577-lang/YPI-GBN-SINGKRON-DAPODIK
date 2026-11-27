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
  clampInt,
  clampStr,
  fmtTime,
  isPracticeEffectivelyLocked,
  isResetDisabledWindow,
  keyOf,
  OPT_KEYS,
  safeGetStorage,
  safeSetStorage,
  sanitizeMediaUrl,
  toSubjectId,
  UNITS,
  type ExamSession,
  type ExamSettings,
  type Question,
  type QuestionType,
  type RoleDefinition,
  type Subject,
  type UnitCode,
} from '../types';
import {
  commitOpsChunked,
  downloadKioskBat,
  type ExcelRowIssue,
  importLegacyUnitSubjects,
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
import { Award, BookOpen, Database, MonitorCheck } from 'lucide-react';
import {
  buildMediaFilenameMap,
  ImageZoomModal,
  listUnitMedia,
  type MediaMetaItem,
} from './MediaManager';
import { DapodikSyncPanel } from './DapodikSyncPanel';
import { QuestionCheckPanel } from './QuestionCheckPanel';
import { UnifiedExcelImportCard, UnifiedQuestionForm } from './QuestionEditorShared';
import { TutWuriLogo, UnitLogo, YayasanLogo } from './UnitLogos';

interface PanelGuruPortalProps {
  subjects: Subject[];
  sessions: ExamSession[];
  examSettings: ExamSettings | null;
  curRole: RoleDefinition;
  isAuthenticated: boolean;
  isRealSuperAdmin: boolean;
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
  onLog?: (unit: 'ALL' | UnitCode, action: string, detail: string) => Promise<void>;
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

type PgTab = 'bank' | 'kontrol' | 'hasil' | 'dapodik';

export const PanelGuruPortal: React.FC<PanelGuruPortalProps> = ({
  subjects,
  sessions,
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
  const [subTab, setSubTab] = useState<PgTab>('bank');
  const [selectedUnit, setSelectedUnit] = useState<UnitCode>(() => {
    const saved = safeGetStorage('tka_panel_unit') as UnitCode;
    return saved && UNITS[saved] ? saved : 'SMKS';
  });

  const activeUnit: UnitCode = !curRole.isGlobal && curRole.unit ? curRole.unit : selectedUnit;

  // Manual subject
  const [manualUnit, setManualUnit] = useState<UnitCode>(activeUnit);
  const [manualKelas, setManualKelas] = useState('X');
  const [manualSubjectName, setManualSubjectName] = useState('');
  const [manualTeacherName, setManualTeacherName] = useState('');
  const [manualDurasi, setManualDurasi] = useState(60);
  const [manualKkm, setManualKkm] = useState(75);

  // Bank soal selection & config
  const [bankKelas, setBankKelas] = useState('X');
  const [bankSubjId, setBankSubjId] = useState('');
  const [cfgGuru, setCfgGuru] = useState('');
  const [cfgDurasi, setCfgDurasi] = useState(60);
  const [cfgKkm, setCfgKkm] = useState(75);
  const [cfgAcakSoal, setCfgAcakSoal] = useState(true);
  const [cfgAcakJawab, setCfgAcakJawab] = useState(true);
  const [cfgLockLatihan, setCfgLockLatihan] = useState(false);

  // Inline teacher inputs
  const [inlineTeachers, setInlineTeachers] = useState<Record<string, string>>({});

  // Questions state
  const [allQs, setAllQs] = useState<Question[]>([]);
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

  // Media library
  const [mediaLibrary, setMediaLibrary] = useState<MediaMetaItem[]>([]);
  const [mediaLoading, setMediaLoading] = useState(false);
  const [zoomImg, setZoomImg] = useState<{ src: string; caption: string } | null>(null);

  // Firebase pre-save check state
  const [checkItems, setCheckItems] = useState<QuestionCheckItem[] | null>(null);
  const [checkSummary, setCheckSummary] = useState<QuestionCheckSummary | null>(null);
  const [checkBusy, setCheckBusy] = useState(false);

  // Excel import preview
  const excelLastFileRef = useRef<File | null>(null);
  const [excelFileName, setExcelFileName] = useState('');
  const [excelParsedQs, setExcelParsedQs] = useState<ParsedExcelQuestion[]>([]);
  const [excelErrors, setExcelErrors] = useState<ExcelRowIssue[]>([]);
  const [excelWarnings, setExcelWarnings] = useState<ExcelRowIssue[]>([]);
  const [excelMode, setExcelMode] = useState<'append' | 'replace'>('append');
  const [importingExcel, setImportingExcel] = useState(false);

  // Kontrol & Hasil filters
  const [ctrlKelas, setCtrlKelas] = useState('X');
  const [resKelas, setResKelas] = useState('');
  const [resMapel, setResMapel] = useState('');
  const [resMode, setResMode] = useState<'all' | 'exam' | 'practice'>('all');
  const [supervisorMap, setSupervisorMap] = useState<Record<UnitCode, string>>(() => ({
    SMKS: safeGetStorage('tka_rekap_pengawas_SMKS'),
    SMPS: safeGetStorage('tka_rekap_pengawas_SMPS'),
    SDS: safeGetStorage('tka_rekap_pengawas_SDS'),
  }));
  const [supervisorNipMap, setSupervisorNipMap] = useState<Record<UnitCode, string>>(() => ({
    SMKS: safeGetStorage('tka_rekap_pengawas_nip_SMKS'),
    SMPS: safeGetStorage('tka_rekap_pengawas_nip_SMPS'),
    SDS: safeGetStorage('tka_rekap_pengawas_nip_SDS'),
  }));
  const [teacherNipMap, setTeacherNipMap] = useState<Record<UnitCode, string>>(() => ({
    SMKS: safeGetStorage('tka_rekap_guru_nip_SMKS'),
    SMPS: safeGetStorage('tka_rekap_guru_nip_SMPS'),
    SDS: safeGetStorage('tka_rekap_guru_nip_SDS'),
  }));
  const [reportPlaceDate, setReportPlaceDate] = useState(() => {
    const saved = safeGetStorage('tka_rekap_tanggal');
    if (saved) return saved;
    const formatted = new Date().toLocaleDateString('id-ID', {
      day: 'numeric',
      month: 'long',
      year: 'numeric',
    });
    return `Poleang Timur, ${formatted}`;
  });

  const unitClasses = Object.keys(UNITS[activeUnit]?.classes || {});
  const resolvedBankKelas = unitClasses.includes(bankKelas) ? bankKelas : unitClasses[0] || '';
  const resolvedCtrlKelas = unitClasses.includes(ctrlKelas) ? ctrlKelas : unitClasses[0] || '';
  const resolvedResKelas = !resKelas || unitClasses.includes(resKelas) ? resKelas : '';

  const manualClasses = Object.keys(UNITS[manualUnit]?.classes || {});
  const resolvedManualKelas = manualClasses.includes(manualKelas) ? manualKelas : manualClasses[0] || '';

  const getUnitSubjects = (unit: UnitCode, kelas: string) => {
    const defaults = (UNITS[unit]?.classes[kelas] || []).slice();
    return subjects
      .filter((s) => (s.unit || 'SMKS') === unit && s.kelas === kelas)
      .sort((a, b) => {
        const ia = defaults.indexOf(a.subject);
        const ib = defaults.indexOf(b.subject);
        if (ia !== -1 && ib !== -1) return ia - ib;
        if (ia !== -1) return -1;
        if (ib !== -1) return 1;
        return a.subject.localeCompare(b.subject);
      });
  };

  const bankSubjectOptions = useMemo(() => {
    const dbSubjs = getUnitSubjects(activeUnit, resolvedBankKelas);
    const defNames = UNITS[activeUnit]?.classes[resolvedBankKelas] || [];
    return dbSubjs.length
      ? dbSubjs.map((s) => ({ id: s.id, name: s.subject }))
      : defNames.map((m) => ({ id: toSubjectId(activeUnit, resolvedBankKelas, m), name: m }));
  }, [subjects, activeUnit, resolvedBankKelas]);

  const resolvedSubjId = bankSubjectOptions.some((x) => x.id === bankSubjId)
    ? bankSubjId
    : bankSubjectOptions[0]?.id || '';

  // Sync config inputs when selected subject changes
  useEffect(() => {
    const s = subjects.find((x) => x.id === resolvedSubjId);
    if (s) {
      setCfgGuru(s.teacherName || '');
      setCfgDurasi(s.durationMin || 60);
      setCfgKkm(s.kkm ?? 75);
      setCfgAcakSoal(s.shuffleQuestions !== false);
      setCfgAcakJawab(s.shuffleOptions !== false);
      setCfgLockLatihan(Boolean(s.practiceLocked));
    } else {
      setCfgGuru('');
      setCfgDurasi(60);
      setCfgKkm(75);
      setCfgAcakSoal(true);
      setCfgAcakJawab(true);
      setCfgLockLatihan(false);
    }
  }, [resolvedSubjId, subjects]);

  const refreshMedia = useCallback(async () => {
    if (!isAuthenticated) {
      setMediaLibrary([]);
      return;
    }
    setMediaLoading(true);
    try {
      const items = await listUnitMedia(activeUnit);
      setMediaLibrary(items);
    } finally {
      setMediaLoading(false);
    }
  }, [isAuthenticated, activeUnit]);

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

  // Watch questions for resolvedSubjId
  useEffect(() => {
    if (!resolvedSubjId) {
      setAllQs([]);
      return;
    }
    const unsub = onSnapshot(
      query(
        collection(db, 'subjects', resolvedSubjId, 'questions'),
        where('subjectId', '==', resolvedSubjId)
      ),
      (snap) => {
        setAllQs(
          snap.docs
            .map((d) => ({ id: d.id, ...(d.data() as Omit<Question, 'id'>) }))
            .sort((a, b) => (a.order ?? 0) - (b.order ?? 0))
        );
      },
      (err) => {
        handleFirestoreError(err, OperationType.LIST, `subjects/${resolvedSubjId}/questions`, false);
        onToast(`Gagal memuat soal: ${err.message}`, true);
      }
    );
    return () => unsub();
  }, [resolvedSubjId, onToast]);

  const curQs = useMemo(() => allQs.filter((q) => !q.archived), [allQs]);
  const archivedQs = useMemo(() => allQs.filter((q) => Boolean(q.archived)), [allQs]);
  const activeUnitSubjects = useMemo(
    () => subjects.filter((s) => (s.unit || 'SMKS') === activeUnit),
    [subjects, activeUnit]
  );

  const rawResetLocked = isResetDisabledWindow();
  const resetLocked = rawResetLocked && !isRealSuperAdmin;
  const unitOk = canManageUnit(activeUnit);
  const canDel = canResetOrDeleteUnit(activeUnit);
  const unitDeny = unitOk ? '' : denyMsgForUnit(activeUnit);
  const selectedSubjObj = useMemo(
    () => subjects.find((x) => x.id === resolvedSubjId) || null,
    [subjects, resolvedSubjId]
  );
  const inputDisabledBySa = !isRealSuperAdmin && Boolean(examSettings?.disabledFeatures?.questionInput);
  const excelDisabledBySa = !isRealSuperAdmin && Boolean(examSettings?.disabledFeatures?.excelImport);
  const questionInputDeny =
    unitDeny ||
    (inputDisabledBySa ? 'Fitur input & edit soal sedang dinonaktifkan sementara oleh Super Admin' : '');
  const excelImportDeny =
    questionInputDeny || (excelDisabledBySa ? 'Fitur impor Excel/CSV sedang dinonaktifkan sementara oleh Super Admin' : '');
  const isSuper = isAuthenticated && isRealSuperAdmin && curRole.isGlobal;
  const globalDeny = !isAuthenticated
    ? 'Silakan klik Login Google terlebih dahulu'
    : isSuper
    ? ''
    : 'Khusus Super Admin (Pusat Kontrol)';

  const guardAction = (denyReason: string, fn: () => void | Promise<void>) => {
    if (denyReason) {
      onDeniedAction(denyReason);
      return;
    }
    void fn();
  };

  const ensureSubjectDocExists = async (sid: string) => {
    if (subjects.some((x) => x.id === sid)) return;
    const label = bankSubjectOptions.find((x) => x.id === sid)?.name || '';
    if (!resolvedBankKelas || !label) throw new Error('Pilih kelas & mapel terlebih dahulu.');
    await setDoc(doc(db, 'subjects', sid), {
      unit: activeUnit,
      key: keyOf(activeUnit, resolvedBankKelas, label),
      kelas: resolvedBankKelas,
      subject: label,
      teacherName: clampStr(cfgGuru, 120),
      durationMin: clampInt(cfgDurasi, 1, 360),
      kkm: clampInt(cfgKkm, 0, 100),
      questionCount: 0,
      open: false,
      practiceLocked: Boolean(cfgLockLatihan),
      extraMin: 0,
      forced: false,
      forcedAt: 0,
      shuffleQuestions: cfgAcakSoal,
      shuffleOptions: cfgAcakJawab,
      isCustom: false,
      updatedBy: actorId,
      updatedAt: serverTimestamp(),
    });
  };

  const handleAddManualSubject = async () => {
    if (!canManageUnit(manualUnit)) return onDeniedAction(denyMsgForUnit(manualUnit));
    const subjectName = clampStr(manualSubjectName, 140);
    const teacherName = clampStr(manualTeacherName, 120);
    const durationMin = clampInt(manualDurasi, 1, 360);
    const kkm = clampInt(manualKkm, 0, 100);
    if (!manualUnit || !resolvedManualKelas || !subjectName) {
      onToast('Lengkapi unit, kelas, dan nama mata pelajaran.', true);
      return;
    }
    const sid = toSubjectId(manualUnit, resolvedManualKelas, subjectName);
    if (subjects.some((s) => s.id === sid)) {
      onToast('Mata pelajaran sudah ada.', true);
      return;
    }
    try {
      await setDoc(doc(db, 'subjects', sid), {
        unit: manualUnit,
        key: keyOf(manualUnit, resolvedManualKelas, subjectName),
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
      setManualSubjectName('');
      setManualTeacherName('');
      if (manualUnit !== activeUnit) {
        setSelectedUnit(manualUnit);
        safeSetStorage('tka_panel_unit', manualUnit);
      }
      setBankKelas(resolvedManualKelas);
      setBankSubjId(sid);
      onToast('Mata pelajaran ditambahkan.');
    } catch (err) {
      handleFirestoreError(err, OperationType.CREATE, `subjects/${sid}`, false);
      onToast(`Gagal: ${err instanceof Error ? err.message : String(err)}`, true);
    }
  };

  const handleSaveCfg = async () => {
    if (unitDeny) return onDeniedAction(unitDeny);
    if (!resolvedSubjId) {
      onToast('Tambah mata pelajaran terlebih dahulu.', true);
      return;
    }
    const existing = subjects.find((x) => x.id === resolvedSubjId);
    const label = bankSubjectOptions.find((x) => x.id === resolvedSubjId)?.name || '';
    try {
      if (existing) {
        await updateDoc(doc(db, 'subjects', resolvedSubjId), {
          teacherName: clampStr(cfgGuru, 120),
          durationMin: clampInt(cfgDurasi, 1, 360),
          kkm: clampInt(cfgKkm, 0, 100),
          practiceLocked: Boolean(cfgLockLatihan),
          shuffleQuestions: cfgAcakSoal,
          shuffleOptions: cfgAcakJawab,
          updatedBy: actorId,
          updatedAt: serverTimestamp(),
        });
      } else {
        await setDoc(doc(db, 'subjects', resolvedSubjId), {
          unit: activeUnit,
          key: keyOf(activeUnit, resolvedBankKelas, label),
          kelas: resolvedBankKelas,
          subject: label,
          teacherName: clampStr(cfgGuru, 120),
          durationMin: clampInt(cfgDurasi, 1, 360),
          kkm: clampInt(cfgKkm, 0, 100),
          questionCount: 0,
          open: false,
          practiceLocked: Boolean(cfgLockLatihan),
          extraMin: 0,
          forced: false,
          forcedAt: 0,
          shuffleQuestions: cfgAcakSoal,
          shuffleOptions: cfgAcakJawab,
          isCustom: false,
          updatedBy: actorId,
          updatedAt: serverTimestamp(),
        });
      }
      onToast('Pengaturan & guru pengampu tersimpan.');
    } catch (err) {
      handleFirestoreError(err, OperationType.WRITE, `subjects/${resolvedSubjId}`, false);
      onToast(`Gagal: ${err instanceof Error ? err.message : String(err)}`, true);
    }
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

  const handleSaveQ = async () => {
    if (questionInputDeny) return onDeniedAction(questionInputDeny);
    if (saveLockRef.current) return;

    const text = clampStr(qText, 2000);
    const activeOptLimit = useFiveOpts ? 5 : 4;
    const paired: Array<{ txt: string; img: string; origIdx: number }> = [];
    for (let i = 0; i < activeOptLimit; i++) {
      const txt = clampStr(qOpts[i], 500);
      const img = sanitizeMediaUrl(qOptImages[i]);
      if (txt || img) paired.push({ txt, img, origIdx: i });
    }
    const opts = paired.map((p) => p.txt);
    const optImgs = paired.map((p) => p.img);
    const origToCompact = new Map<number, number>();
    paired.forEach((p, newIdx) => origToCompact.set(p.origIdx, newIdx));

    if (!text || opts.length < 2) {
      onToast('Isi pertanyaan dan minimal 2 pilihan/pernyataan (teks atau gambar).', true);
      return;
    }
    if (!resolvedSubjId) {
      onToast('Pilih mata pelajaran terlebih dahulu.', true);
      return;
    }

    let effCorrect: number[] = [];
    let ans = origToCompact.get(qAns) ?? clampInt(qAns, 0, opts.length - 1);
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

    const targetSubjectName =
      subjects.find((x) => x.id === resolvedSubjId)?.subject ||
      bankSubjectOptions.find((x) => x.id === resolvedSubjId)?.name ||
      resolvedSubjId;

    const cleanQImg = sanitizeMediaUrl(qImageUrl);
    const draft: QuestionDraftInput = {
      id: editQId || undefined,
      externalId: clampStr(qExternalId, 64) || undefined,
      subjectId: resolvedSubjId,
      unit: activeUnit,
      subjectName: targetSubjectName,
      kelas: resolvedBankKelas,
      text,
      options: opts,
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
      const checkRes = await checkQuestionsAgainstFirebase([draft], resolvedSubjId, activeUnit);
      setCheckBusy(false);
      const item = checkRes.items[0];
      if (!item) return;

      if (item.status === 'SOAL BARU') {
        await ensureSubjectDocExists(resolvedSubjId);
        const nextOrder = curQs.length ? Math.max(...curQs.map((q) => q.order || 0)) + 1 : 0;
        const saveRes = await saveCheckedQuestionAtomically({
          draft,
          questionHash: item.questionHash,
          actorId,
          orderIfNew: editQId
            ? curQs.find((x) => x.id === editQId)?.order ?? nextOrder
            : nextOrder,
          allowEditExistingId: editQId || undefined,
        });
        setCheckItems([{ ...item, saved: saveRes.saved, savedId: saveRes.docId }]);
        setCheckSummary({ ...checkRes.summary, tersimpan: saveRes.saved ? 1 : 0 });

        if (saveRes.saved) {
          void onNotifyQuestionInput({
            unit: activeUnit,
            kelas: resolvedBankKelas,
            subject: targetSubjectName,
            actionLabel: editQId ? `Edit Soal ${activeUnit}` : `Input Soal Baru ${activeUnit}`,
            count: 1,
            sampleText: text,
          });
          onToast(editQId ? 'Soal diperbarui ke Firebase.' : 'Soal baru lolos pemeriksaan & tersimpan.');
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
      handleFirestoreError(err, OperationType.WRITE, `subjects/${resolvedSubjId}/questions`, false);
      onToast(`Gagal memeriksa/menyimpan soal: ${err instanceof Error ? err.message : String(err)}`, true);
    } finally {
      setCheckBusy(false);
      setSavingQ(false);
      saveLockRef.current = false;
    }
  };

  const handleSaveSingleVariation = async (item: QuestionCheckItem) => {
    if (questionInputDeny) return onDeniedAction(questionInputDeny);
    if (saveLockRef.current || item.saved) return;
    saveLockRef.current = true;
    setSavingQ(true);
    try {
      await ensureSubjectDocExists(resolvedSubjId);
      const nextOrder = curQs.length ? Math.max(...curQs.map((q) => q.order || 0)) + 1 : 0;
      const saveRes = await saveCheckedQuestionAtomically({
        draft: item.draft,
        questionHash: item.questionHash,
        actorId,
        orderIfNew: editQId ? curQs.find((x) => x.id === editQId)?.order ?? nextOrder : nextOrder,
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
        const targetSubjectName =
          subjects.find((x) => x.id === resolvedSubjId)?.subject ||
          bankSubjectOptions.find((x) => x.id === resolvedSubjId)?.name ||
          resolvedSubjId;
        void onNotifyQuestionInput({
          unit: activeUnit,
          kelas: resolvedBankKelas,
          subject: targetSubjectName,
          actionLabel: `Variasi Soal ${activeUnit}`,
          count: 1,
          sampleText: item.draft.text,
        });
        onToast('Variasi soal berhasil disimpan ke Firebase.');
        resetQForm();
      }
    } catch (err) {
      onToast(`Gagal menyimpan variasi: ${err instanceof Error ? err.message : String(err)}`, true);
    } finally {
      setSavingQ(false);
      saveLockRef.current = false;
    }
  };

  const parseExcelFileWithMedia = useCallback(
    async (file: File, mediaList: MediaMetaItem[]) => {
      const targetSubjectName =
        subjects.find((x) => x.id === resolvedSubjId)?.subject ||
        bankSubjectOptions.find((x) => x.id === resolvedSubjId)?.name ||
        '';
      const res = await parseSpreadsheetImport(file, {
        mediaByFilename: buildMediaFilenameMap(mediaList),
        targetKelas: resolvedBankKelas,
        targetSubject: targetSubjectName,
      });
      setExcelFileName(file.name);
      setExcelParsedQs(res.questions);
      setExcelErrors(res.errors);
      setExcelWarnings(res.warnings);
      return res;
    },
    [subjects, bankSubjectOptions, resolvedSubjId, resolvedBankKelas]
  );

  const handleExcelFile = async (f: File) => {
    excelLastFileRef.current = f;
    try {
      const res = await parseExcelFileWithMedia(f, mediaLibrary);
      if (!res.questions.length && !res.errors.length) {
        onToast('Tidak ada soal valid ditemukan.', true);
        return;
      }
      if (res.errors.length > 0) {
        onToast(
          `${res.questions.length} soal valid terbaca, namun terdapat ${res.errors.length} baris bermasalah.`,
          true
        );
      } else {
        onToast(`${res.questions.length} soal dibaca dan siap diperiksa sebelum disimpan ke Firebase.`);
      }
    } catch (err) {
      onToast(`Gagal membaca Excel: ${err instanceof Error ? err.message : String(err)}`, true);
    }
  };

  const handleRematchMedia = async () => {
    const fresh = await listUnitMedia(activeUnit);
    setMediaLibrary(fresh);
    if (excelLastFileRef.current) {
      const res = await parseExcelFileWithMedia(excelLastFileRef.current, fresh);
      onToast(
        `Pencocokan ulang selesai: ${res.questions.length} soal valid, ${res.warnings.length} peringatan.`
      );
    }
  };

  const handleSaveExcel = async () => {
    if (excelImportDeny) return onDeniedAction(excelImportDeny);
    if (!excelParsedQs.length || saveLockRef.current) return;
    if (excelMode === 'replace' && !canDel) {
      return onDeniedAction('Operator hanya memiliki akses edit, tidak diizinkan mengganti/menghapus seluruh soal');
    }
    if (!resolvedSubjId) {
      onToast('Pilih mata pelajaran terlebih dahulu.', true);
      return;
    }
    const targetSubjectName =
      subjects.find((x) => x.id === resolvedSubjId)?.subject ||
      bankSubjectOptions.find((x) => x.id === resolvedSubjId)?.name ||
      resolvedSubjId;

    const toDrafts = (list: ParsedExcelQuestion[]): QuestionDraftInput[] =>
      list.map((q, idx) => ({
        externalId: q.externalId,
        subjectId: resolvedSubjId,
        unit: activeUnit,
        subjectName: targetSubjectName,
        kelas: resolvedBankKelas,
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

    const saveAppendWithCheck = async () => {
      saveLockRef.current = true;
      setImportingExcel(true);
      setCheckBusy(true);
      try {
        await ensureSubjectDocExists(resolvedSubjId);
        const limit = Math.max(0, 500 - curQs.length);
        const drafts = toDrafts(excelParsedQs.slice(0, limit));
        const checkRes = await checkQuestionsAgainstFirebase(drafts, resolvedSubjId, activeUnit);
        setCheckBusy(false);

        const startOrder = curQs.length ? Math.max(...curQs.map((q) => q.order || 0)) + 1 : 0;
        const res = await saveCheckedBatchAtomically({
          items: checkRes.items,
          subjectId: resolvedSubjId,
          actorId,
          startOrder,
        });
        setCheckItems(res.updatedItems);
        setCheckSummary({ ...checkRes.summary, tersimpan: res.savedCount });
        if (res.savedCount > 0) {
          void onNotifyQuestionInput({
            unit: activeUnit,
            kelas: resolvedBankKelas,
            subject: targetSubjectName,
            actionLabel: `Impor Excel Soal ${activeUnit}`,
            count: res.savedCount,
            sampleText: res.updatedItems.find((x) => x.saved)?.draft.text,
          });
          onToast(
            `${res.savedCount} soal baru tersimpan. ${
              checkRes.summary.duplikatIdentik + checkRes.summary.sudahAda
            } duplikat/sudah ada dilewati.`
          );
        } else {
          onToast(
            `Tidak ada soal baru tersimpan (${checkRes.summary.duplikatIdentik + checkRes.summary.sudahAda} duplikat/sudah ada, ${checkRes.summary.soalMirip} soal mirip perlu peninjauan).`,
            true
          );
        }
        setExcelParsedQs([]);
        setExcelErrors([]);
        setExcelWarnings([]);
        setExcelFileName('');
        excelLastFileRef.current = null;
      } catch (err) {
        handleFirestoreError(err, OperationType.WRITE, `subjects/${resolvedSubjId}/questions`, false);
        onToast(`Gagal mengimpor soal: ${err instanceof Error ? err.message : String(err)}`, true);
      } finally {
        setCheckBusy(false);
        setImportingExcel(false);
        saveLockRef.current = false;
      }
    };

    const saveReplaceNow = async () => {
      saveLockRef.current = true;
      setImportingExcel(true);
      try {
        await ensureSubjectDocExists(resolvedSubjId);
        const drafts = toDrafts(excelParsedQs.slice(0, 500));
        const intraCheck = await checkQuestionsAgainstBank(drafts, [], activeUnit);
        const uniqueItems = intraCheck.items.filter(
          (it) => it.status === 'SOAL BARU' || it.status === 'SOAL MIRIP'
        );
        if (allQs.length) {
          await commitOpsChunked(
            allQs.map((q) => (b) => b.delete(doc(db, 'subjects', resolvedSubjId, 'questions', q.id)))
          );
        }
        const hashes = await Promise.all(
          uniqueItems.map((it) => computeQuestionHash({ ...it.draft, unit: activeUnit }))
        );
        await commitOpsChunked(
          uniqueItems.map((it, idx) => (b) => {
            const h = hashes[idx];
            const docId = deterministicQuestionDocId(h);
            b.set(
              doc(db, 'subjects', resolvedSubjId, 'questions', docId),
              buildQuestionDocPayload(it.draft, h, idx, actorId, false)
            );
          })
        );
        await updateDoc(doc(db, 'subjects', resolvedSubjId), {
          questionCount: clampInt(uniqueItems.length, 0, 500),
          updatedBy: actorId,
          updatedAt: serverTimestamp(),
        });
        setCheckItems(uniqueItems.map((it) => ({ ...it, saved: true })));
        setCheckSummary({ ...intraCheck.summary, tersimpan: uniqueItems.length });
        void onNotifyQuestionInput({
          unit: activeUnit,
          kelas: resolvedBankKelas,
          subject: targetSubjectName,
          actionLabel: `Impor & Ganti Massal Soal ${activeUnit}`,
          count: uniqueItems.length,
          sampleText: uniqueItems[0]?.draft.text,
        });
        setExcelParsedQs([]);
        setExcelErrors([]);
        setExcelWarnings([]);
        setExcelFileName('');
        excelLastFileRef.current = null;
        onToast(`${uniqueItems.length} soal unik Excel disimpan.`);
      } catch (err) {
        handleFirestoreError(err, OperationType.WRITE, `subjects/${resolvedSubjId}/questions`, false);
        onToast(`Gagal mengimpor soal: ${err instanceof Error ? err.message : String(err)}`, true);
      } finally {
        setImportingExcel(false);
        saveLockRef.current = false;
      }
    };

    if (excelMode === 'replace' && curQs.length) {
      onOpenConfirm('Ganti Semua Soal?', `${curQs.length} soal lama akan diganti.`, 'Ganti Soal', saveReplaceNow);
    } else {
      await saveAppendWithCheck();
    }
  };

  const handleSaveBatchApproved = async (approvedIndices: Set<number>) => {
    if (questionInputDeny) return onDeniedAction(questionInputDeny);
    if (!checkItems || !resolvedSubjId || saveLockRef.current) return;
    saveLockRef.current = true;
    setSavingQ(true);
    try {
      await ensureSubjectDocExists(resolvedSubjId);
      const startOrder = curQs.length ? Math.max(...curQs.map((q) => q.order || 0)) + 1 : 0;
      const res = await saveCheckedBatchAtomically({
        items: checkItems,
        subjectId: resolvedSubjId,
        actorId,
        startOrder,
        includeSimilarIndices: approvedIndices,
      });
      setCheckItems(res.updatedItems);
      setCheckSummary((prev) =>
        prev ? { ...prev, tersimpan: prev.tersimpan + res.savedCount } : prev
      );
      if (res.savedCount > 0) {
        const targetSubjectName =
          subjects.find((x) => x.id === resolvedSubjId)?.subject ||
          bankSubjectOptions.find((x) => x.id === resolvedSubjId)?.name ||
          resolvedSubjId;
        void onNotifyQuestionInput({
          unit: activeUnit,
          kelas: resolvedBankKelas,
          subject: targetSubjectName,
          actionLabel: `Variasi Soal ${activeUnit}`,
          count: res.savedCount,
          sampleText: res.updatedItems.find((x) => x.saved)?.draft.text,
        });
        onToast(`${res.savedCount} variasi soal berhasil disimpan ke Firebase.`);
      }
    } catch (err) {
      onToast(`Gagal menyimpan variasi soal: ${err instanceof Error ? err.message : String(err)}`, true);
    } finally {
      setSavingQ(false);
      saveLockRef.current = false;
    }
  };

  const bankGuruList = useMemo(
    () => getUnitSubjects(activeUnit, resolvedBankKelas),
    [subjects, activeUnit, resolvedBankKelas]
  );

  const ctrlList = useMemo(
    () => getUnitSubjects(activeUnit, resolvedCtrlKelas),
    [subjects, activeUnit, resolvedCtrlKelas]
  );

  const unitLiveSessions = useMemo(
    () =>
      sessions
        .filter((s) => (s.unit || 'SMKS') === activeUnit)
        .slice()
        .sort((a, b) => (b.lastSeen || 0) - (a.lastSeen || 0)),
    [sessions, activeUnit]
  );

  const resMapelOptions = useMemo(() => {
    if (!resolvedResKelas) return [];
    const dbSubjs = getUnitSubjects(activeUnit, resolvedResKelas);
    return dbSubjs.length ? dbSubjs.map((s) => s.subject) : UNITS[activeUnit]?.classes[resolvedResKelas] || [];
  }, [subjects, activeUnit, resolvedResKelas]);

  const filteredFinalSessions = useMemo(
    () =>
      sessions
        .filter(
          (s) =>
            (s.unit || 'SMKS') === activeUnit &&
            s.status !== 'ongoing' &&
            (resMode !== 'exam' || !s.practice) &&
            (resMode !== 'practice' || s.practice) &&
            (!resolvedResKelas || s.kelas === resolvedResKelas) &&
            (!resMapel || s.subject === resMapel)
        )
        .sort((a, b) => (b.score || 0) - (a.score || 0)),
    [sessions, activeUnit, resMode, resolvedResKelas, resMapel]
  );

  const recapGroups = useMemo(() => {
    const groupsMap = new Map<
      string,
      { subjectId: string; kelas: string; subject: string; teacherName: string; kkm: number; sessions: ExamSession[] }
    >();
    filteredFinalSessions.forEach((s) => {
      const subj = subjects.find((x) => x.id === s.subjectId);
      const guru = s.teacherName || subj?.teacherName || '';
      const g = groupsMap.get(s.subjectId);
      if (g) {
        g.sessions.push(s);
        if (!g.teacherName && guru) g.teacherName = guru;
      } else {
        groupsMap.set(s.subjectId, {
          subjectId: s.subjectId,
          kelas: s.kelas,
          subject: s.subject,
          teacherName: guru,
          kkm: subj?.kkm ?? 75,
          sessions: [s],
        });
      }
    });
    const clsOrder = Object.keys(UNITS[activeUnit].classes);
    return Array.from(groupsMap.values()).sort(
      (a, b) => clsOrder.indexOf(a.kelas) - clsOrder.indexOf(b.kelas)
    );
  }, [filteredFinalSessions, subjects, activeUnit]);

  const confirmResetMapel = (kelas: string, subject: string, targetSessions: ExamSession[]) => {
    const deny = !unitOk
      ? denyMsgForUnit(activeUnit)
      : !canDel
      ? 'Operator hanya memiliki akses edit, tidak diizinkan mereset atau menghapus hasil'
      : '';
    if (deny) return onDeniedAction(deny);
    if (resetLocked) {
      onToast('Fitur reset dinonaktifkan 29-11-2026 s/d 15-12-2026.', true);
      return;
    }
    if (!targetSessions.length) return;
    onOpenConfirm(
      `Reset Hasil ${subject} (Kelas ${kelas})?`,
      `${targetSessions.length} hasil akan dihapus permanen.`,
      'Reset Hasil Mapel',
      async () => {
        await commitOpsChunked(targetSessions.map((s) => (b) => b.delete(doc(db, 'sessions', s.id))));
        onToast('Hasil berhasil direset.');
      }
    );
  };

  const handleExportCsv = () => {
    if (!filteredFinalSessions.length) {
      onToast('Belum ada hasil untuk diekspor.', true);
      return;
    }
    const rows: Array<Array<string | number>> = [
      ['Unit', 'Nama', 'Kelas', 'Mapel', 'Guru', 'Mode', 'Benar', 'Salah', 'Nilai', 'Waktu'],
    ];
    filteredFinalSessions.forEach((s) =>
      rows.push([
        s.unit || activeUnit,
        s.studentName,
        s.kelas,
        s.subject,
        s.teacherName || '-',
        s.practice ? 'Latihan' : 'Ujian',
        s.correct,
        s.wrong,
        s.score,
        fmtTime(s.usedSec),
      ])
    );
    const csv =
      '\uFEFF' + rows.map((r) => r.map((c) => `"${String(c).replace(/"/g, '""')}"`).join(';')).join('\r\n');
    triggerBlobDownload(csv, `hasil_tka_${activeUnit}.csv`, 'text/csv;charset=utf-8');
  };

  const ongoingCount = sessions.filter((s) => (s.unit || 'SMKS') === activeUnit && s.status === 'ongoing').length;
  const statsSummary = useMemo(() => {
    let sum = 0;
    let max = 0;
    let min = filteredFinalSessions.length ? 100 : 0;
    let pass = 0;
    filteredFinalSessions.forEach((s) => {
      const sc = Math.max(0, s.score || 0);
      const kkm = subjects.find((x) => x.id === s.subjectId)?.kkm ?? 75;
      sum += sc;
      if (sc > max) max = sc;
      if (sc < min) min = sc;
      if (sc >= kkm) pass++;
    });
    return [
      ['Jumlah Peserta', String(filteredFinalSessions.length)],
      ['Rata-rata', filteredFinalSessions.length ? (sum / filteredFinalSessions.length).toFixed(1) : '0'],
      ['Nilai Tertinggi', String(max)],
      ['Nilai Terendah', String(min)],
      ['Ketuntasan', filteredFinalSessions.length ? `${Math.round((pass / filteredFinalSessions.length) * 100)}%` : '0%'],
    ];
  }, [filteredFinalSessions, subjects]);

  const uInfo = UNITS[activeUnit];

  return (
    <section className="space-y-4">
      <div className="bg-white/95 backdrop-blur-sm border border-slate-200/90 rounded-2xl p-4 sm:px-5 shadow-sm flex flex-col lg:flex-row lg:items-center justify-between gap-3.5 no-print">
        <div className="flex items-center gap-2.5 min-w-0">
          <YayasanLogo className="w-10 h-10 rounded-lg bg-slate-50 p-0.5 border border-slate-200 shrink-0" />
          {activeUnit === 'SMKS' && (
            <UnitLogo unit="SMKS" className="w-10 h-10 rounded-lg bg-slate-50 p-0.5 border border-slate-200 shrink-0" />
          )}
          <div className="min-w-0">
            <div className="font-extrabold text-sm sm:text-base text-slate-900 truncate">
              YAYASAN GIAT BANGUN NEGERI — Panel Guru
            </div>
            <div className="text-xs text-slate-500 truncate">
              Pengelolaan Bank Soal, Pelaksanaan Ujian &amp; Rekap Nilai TKA
            </div>
          </div>
        </div>
        <div className="w-full lg:w-auto bg-slate-100/90 border border-slate-200 rounded-xl p-1 grid grid-cols-2 sm:inline-grid sm:grid-cols-4 gap-1 shrink-0">
          {(
            [
              ['bank', 'Bank Soal & Guru', BookOpen],
              ['kontrol', 'Kontrol Ujian (Live)', MonitorCheck],
              ['hasil', 'Rekap Nilai TKA', Award],
              ['dapodik', 'Data Dapodik', Database],
            ] as Array<[PgTab, string, React.ComponentType<{ className?: string }>]>
          ).map(([id, label, Icon]) => {
            const active = subTab === id;
            return (
              <button
                key={id}
                type="button"
                onClick={() => setSubTab(id)}
                className={`flex items-center justify-center gap-1.5 px-3.5 py-2 rounded-lg text-xs font-bold transition-all duration-150 cursor-pointer whitespace-nowrap ${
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

      <div className="bg-white border border-slate-200 rounded-2xl p-3.5 sm:px-5 flex flex-wrap items-center justify-between gap-3 no-print">
        <div>
          <div className="text-xs font-extrabold text-slate-900">Pilih Satuan Pendidikan yang Dikontrol</div>
          <div className="text-xs text-slate-500">
            {uInfo.name} (Kelas {unitClasses.join(', ')})
          </div>
        </div>
        <div className="flex flex-wrap gap-1.5">
          {(['SMKS', 'SMPS', 'SDS'] as UnitCode[]).map((u) => {
            const allowed = !isAuthenticated || canManageUnit(u);
            return (
              <button
                key={u}
                type="button"
                onClick={() => {
                  if (!allowed) {
                    onDeniedAction(denyMsgForUnit(u));
                    return;
                  }
                  setSelectedUnit(u);
                  setManualUnit(u);
                  safeSetStorage('tka_panel_unit', u);
                }}
                className={`inline-flex items-center gap-2 px-3.5 py-2 rounded-lg text-xs font-bold border cursor-pointer transition-colors ${
                  !allowed ? 'role-locked ' : ''
                }${
                  activeUnit === u
                    ? 'bg-teal-700 text-white border-teal-700'
                    : 'bg-slate-100 text-slate-800 border-slate-200 hover:bg-slate-200'
                }`}
              >
                <UnitLogo unit={u} className="w-5 h-5 rounded bg-white p-0.5" />
                <span>{UNITS[u].name}</span>
              </button>
            );
          })}
        </div>
      </div>

      <div
        className={`rounded-xl p-3 text-xs sm:text-sm border no-print ${
          resetLocked
            ? 'bg-red-50 border-red-200 text-red-900'
            : 'bg-teal-50 border-teal-200 text-teal-900'
        }`}
      >
        {resetLocked ? (
          <>
            <strong>Reset Dinonaktifkan (29-11-2026 s/d 15-12-2026):</strong> Penghapusan hasil ujian
            dikunci otomatis selama periode ujian TKA.
          </>
        ) : rawResetLocked && isRealSuperAdmin ? (
          <>
            <strong>Akses Penuh Super Admin Aktif (Periode 29-11-2026 s/d 15-12-2026):</strong> Super Admin tetap dapat mengedit, koreksi, menonaktifkan fitur, menghapus, dan mereset kapan saja.
          </>
        ) : (
          <>
            <strong>Yayasan Giat Bangun Negeri:</strong> Kelola bank soal, mata pelajaran, kontrol
            ujian, dan rekap nilai untuk SMKS, SMPS, dan SDS.
          </>
        )}
      </div>

      {/* Tab 1: Bank Soal & Guru */}
      {subTab === 'bank' && (
        <div className="space-y-4">
          <div className="bg-white border border-slate-200 rounded-2xl p-4">
            <h2 className="text-base font-extrabold text-slate-900">
              Tambah Mata Pelajaran Baru (Semua Satuan Pendidikan)
            </h2>
            <p className="text-xs text-slate-500">
              Tambahkan mata pelajaran baru untuk SMKS, SMPS, atau SDS Giat Bangun Negeri.
            </p>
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
                <label className="block text-xs font-semibold text-slate-700 mb-1">
                  Nama Mata Pelajaran Baru
                </label>
                <input
                  type="text"
                  maxLength={140}
                  value={manualSubjectName}
                  onChange={(e) => setManualSubjectName(e.target.value)}
                  placeholder="Contoh: Bahasa Arab / IPA / Tematik"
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
                  placeholder="Nama Guru Pengampu"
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

          <div className="bg-white border border-slate-200 rounded-2xl p-4 space-y-3">
            <h2 className="text-base font-extrabold text-slate-900">
              Pengaturan Mata Pelajaran &amp; Guru Pengampu
            </h2>
            <div className="grid grid-cols-1 sm:grid-cols-2 lg:grid-cols-12 gap-2.5 items-end">
              <div className="lg:col-span-2">
                <label className="block text-xs font-semibold text-slate-700 mb-1">Kelas</label>
                <select
                  value={resolvedBankKelas}
                  onChange={(e) => setBankKelas(e.target.value)}
                  className="w-full px-3 py-2 border border-slate-200 rounded-lg text-sm bg-white"
                >
                  {unitClasses.map((k) => (
                    <option key={k} value={k}>
                      Kelas {k}
                    </option>
                  ))}
                </select>
              </div>
              <div className="lg:col-span-3">
                <label className="block text-xs font-semibold text-slate-700 mb-1">Mata Pelajaran</label>
                <select
                  value={resolvedSubjId}
                  onChange={(e) => setBankSubjId(e.target.value)}
                  className="w-full px-3 py-2 border border-slate-200 rounded-lg text-sm bg-white"
                >
                  {!bankSubjectOptions.length ? (
                    <option value="">-- Belum ada mapel (Tambahkan di atas) --</option>
                  ) : (
                    bankSubjectOptions.map((item) => (
                      <option key={item.id} value={item.id}>
                        {item.name}
                      </option>
                    ))
                  )}
                </select>
              </div>
              <div className="lg:col-span-3">
                <label className="block text-xs font-semibold text-slate-700 mb-1">Nama Guru Pengampu</label>
                <input
                  type="text"
                  maxLength={120}
                  value={cfgGuru}
                  onChange={(e) => setCfgGuru(e.target.value)}
                  placeholder="Contoh: Drs. Budi Santoso, M.Pd."
                  className="w-full px-3 py-2 border border-slate-200 rounded-lg text-sm"
                />
              </div>
              <div className="lg:col-span-1">
                <label className="block text-xs font-semibold text-slate-700 mb-1">Durasi (m)</label>
                <input
                  type="number"
                  min={1}
                  max={360}
                  value={cfgDurasi}
                  onChange={(e) => setCfgDurasi(Number(e.target.value))}
                  className="w-full px-2.5 py-2 border border-slate-200 rounded-lg text-sm"
                />
              </div>
              <div className="lg:col-span-1">
                <label className="block text-xs font-semibold text-slate-700 mb-1">KKM</label>
                <input
                  type="number"
                  min={0}
                  max={100}
                  value={cfgKkm}
                  onChange={(e) => setCfgKkm(Number(e.target.value))}
                  className="w-full px-2.5 py-2 border border-slate-200 rounded-lg text-sm"
                />
              </div>
              <div className="lg:col-span-2">
                <button
                  type="button"
                  onClick={handleSaveCfg}
                  className={`w-full px-4 py-2 rounded-lg text-xs font-bold bg-teal-700 text-white hover:bg-teal-800 cursor-pointer h-[38px] ${
                    unitDeny ? 'role-locked' : ''
                  }`}
                >
                  Simpan
                </button>
              </div>
            </div>

            <div className="flex flex-wrap items-center gap-4 pt-1">
              <label className="inline-flex items-center gap-2 text-xs font-semibold text-slate-700 cursor-pointer">
                <input
                  type="checkbox"
                  checked={cfgAcakSoal}
                  onChange={(e) => setCfgAcakSoal(e.target.checked)}
                />
                Acak Urutan Soal
              </label>
              <label className="inline-flex items-center gap-2 text-xs font-semibold text-slate-700 cursor-pointer">
                <input
                  type="checkbox"
                  checked={cfgAcakJawab}
                  onChange={(e) => setCfgAcakJawab(e.target.checked)}
                />
                Acak Pilihan Jawaban
              </label>
              <label className="inline-flex items-center gap-2 text-xs font-semibold text-amber-800 cursor-pointer">
                <input
                  type="checkbox"
                  checked={cfgLockLatihan}
                  onChange={(e) => setCfgLockLatihan(e.target.checked)}
                />
                Kunci Mode Latihan Mapel Ini
              </label>
              <div className="ml-auto flex flex-wrap items-center gap-2">
                <button
                  type="button"
                  onClick={() =>
                    guardAction(unitDeny, async () => {
                      let created = 0;
                      const clsMap = UNITS[activeUnit]?.classes || {};
                      for (const k of Object.keys(clsMap)) {
                        for (const m of clsMap[k]) {
                          const sid = toSubjectId(activeUnit, k, m);
                          if (subjects.some((x) => x.id === sid)) continue;
                          await setDoc(doc(db, 'subjects', sid), {
                            unit: activeUnit,
                            key: keyOf(activeUnit, k, m),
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
                      onToast(
                        created > 0
                          ? `${created} mapel default ${activeUnit} ditambahkan.`
                          : `Seluruh mapel default ${activeUnit} sudah tersedia.`
                      );
                    })
                  }
                  className={`px-3 py-1.5 rounded-lg text-xs font-bold bg-slate-100 border border-slate-200 text-slate-800 hover:bg-slate-200 cursor-pointer ${
                    unitDeny ? 'role-locked' : ''
                  }`}
                >
                  Inisialisasi Mapel Default {activeUnit}
                </button>
                <button
                  type="button"
                  onClick={() =>
                    guardAction(
                      unitDeny || (!canDel ? `Operator tidak diizinkan mengimpor data ${activeUnit}` : ''),
                      () =>
                        onOpenConfirm(
                          `Impor Data Bank Soal ${activeUnit === 'SMKS' ? 'SMK' : activeUnit} Sebelumnya?`,
                          `Mengimpor mapel & soal ${activeUnit} ke database Yayasan.`,
                          `Mulai Impor ${activeUnit}`,
                          async () => {
                            const count = await importLegacyUnitSubjects(activeUnit, subjects, actorId);
                            onToast(
                              count > 0
                                ? `${count} mapel ${activeUnit} berhasil diimpor.`
                                : `Tidak ditemukan data ${activeUnit} pada server lama. Gunakan Inisialisasi Mapel Default ${activeUnit}.`,
                              count === 0
                            );
                          }
                        )
                    )
                  }
                  className={`px-3 py-1.5 rounded-lg text-xs font-bold bg-indigo-50 border border-indigo-200 text-indigo-900 cursor-pointer ${
                    unitDeny || !canDel ? 'role-locked' : ''
                  }`}
                >
                  {activeUnit === 'SMKS'
                    ? 'Impor Data SMK Sebelumnya'
                    : `Impor Data ${activeUnit} Sebelumnya`}
                </button>
              </div>
            </div>
          </div>

          <div className="bg-white border border-slate-200 rounded-2xl p-4">
            <div className="flex flex-wrap items-center justify-between gap-2">
              <div>
                <h3 className="text-sm font-extrabold text-slate-900">
                  Daftar Guru Pengampu — {uInfo.name} (Kelas {resolvedBankKelas})
                </h3>
                <p className="text-xs text-slate-500">
                  Input dan simpan nama guru pengampu per mata pelajaran secara cepat.
                </p>
              </div>
              <div className="text-xs text-slate-500 font-mono">
                {bankGuruList.filter((s) => Boolean(s.teacherName)).length}/{bankGuruList.length} terisi
              </div>
            </div>

            <div className="overflow-x-auto mt-3 border border-slate-200 rounded-xl">
              <table className="w-full text-xs sm:text-sm border-collapse">
                <thead>
                  <tr className="bg-slate-100 text-slate-600 text-left text-[11px] uppercase">
                    <th className="px-3 py-2.5">Mata Pelajaran</th>
                    <th className="px-3 py-2.5">Nama Guru Pengampu</th>
                    <th className="px-3 py-2.5">Soal</th>
                    <th className="px-3 py-2.5">Mode Latihan</th>
                    <th className="px-3 py-2.5 text-right">Aksi</th>
                  </tr>
                </thead>
                <tbody className="divide-y divide-slate-200">
                  {!bankGuruList.length ? (
                    <tr>
                      <td colSpan={5} className="px-3 py-5 text-center text-xs text-slate-500">
                        Belum ada mata pelajaran untuk kelas ini.
                      </td>
                    </tr>
                  ) : (
                    bankGuruList.map((s) => {
                      const locked = isPracticeEffectivelyLocked(s, activeUnit, examSettings);
                      const teacherVal =
                        inlineTeachers[s.id] !== undefined ? inlineTeachers[s.id] : s.teacherName || '';
                      const rowSaveDeny = unitDeny;
                      return (
                        <tr key={s.id}>
                          <td className="px-3 py-2 font-semibold">
                            <span>{s.subject}</span>
                          </td>
                          <td className="px-3 py-2">
                            <input
                              type="text"
                              maxLength={120}
                              value={teacherVal}
                              onChange={(e) =>
                                setInlineTeachers((prev) => ({ ...prev, [s.id]: e.target.value }))
                              }
                              placeholder="Ketik nama guru pengampu..."
                              className="w-full min-w-[180px] px-2.5 py-1.5 border border-slate-200 rounded-lg text-xs"
                            />
                          </td>
                          <td className="px-3 py-2 font-mono">{s.questionCount}</td>
                          <td
                            className={`px-3 py-2 text-xs ${
                              locked ? 'text-amber-700 font-bold' : 'text-slate-500'
                            }`}
                          >
                            {locked ? 'Terkunci' : 'Terbuka'}
                          </td>
                          <td className="px-3 py-2 text-right">
                            <div className="inline-flex items-center gap-1.5">
                              <button
                                type="button"
                                onClick={() =>
                                  guardAction(rowSaveDeny, async () => {
                                    await updateDoc(doc(db, 'subjects', s.id), {
                                      teacherName: clampStr(teacherVal, 120),
                                      durationMin: clampInt(s.durationMin, 1, 360),
                                      kkm: clampInt(s.kkm, 0, 100),
                                      practiceLocked: Boolean(s.practiceLocked),
                                      shuffleQuestions: s.shuffleQuestions !== false,
                                      shuffleOptions: s.shuffleOptions !== false,
                                      updatedBy: actorId,
                                      updatedAt: serverTimestamp(),
                                    });
                                    onToast(`Guru pengampu ${s.subject} disimpan.`);
                                  })
                                }
                                className={`px-2.5 py-1 rounded-md text-[11px] font-bold bg-teal-700 text-white cursor-pointer ${
                                  rowSaveDeny ? 'role-locked' : ''
                                }`}
                              >
                                Simpan
                              </button>
                              {(isSuper || ((s.isCustom || activeUnit === 'SMPS' || activeUnit === 'SDS') &&
                                (!isAuthenticated || canDel))) && (
                                  <button
                                    type="button"
                                    onClick={() => {
                                      const deny = !unitOk
                                        ? denyMsgForUnit(activeUnit)
                                        : !canDel
                                        ? 'Operator hanya memiliki akses edit, tidak diizinkan menghapus mapel'
                                        : '';
                                      guardAction(deny, () =>
                                        onOpenConfirm(
                                          'Hapus Mata Pelajaran?',
                                          `Mapel "${s.subject}" beserta seluruh soalnya akan dihapus.`,
                                          'Hapus Mapel',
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
                                            onToast('Mata pelajaran dihapus.');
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

          <UnifiedExcelImportCard
            unit={activeUnit}
            sectionLabel="Tambah Soal dari Template Excel Terpadu (.xlsx / .csv)"
            effectiveEditDeny={questionInputDeny}
            excelDisabledBySa={excelDisabledBySa}
            canDel={!isAuthenticated || canDel}
            mediaLibrary={mediaLibrary}
            mediaLoading={mediaLoading}
            canDeleteMedia={canDel}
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
            onSelectExcelFile={handleExcelFile}
            onRematchMedia={handleRematchMedia}
            onUpdateParsedRow={(idx, patch) =>
              setExcelParsedQs((prev) =>
                prev.map((row, ri) => (ri === idx ? { ...row, ...patch } : row))
              )
            }
            onSaveExcel={handleSaveExcel}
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

          <UnifiedQuestionForm
            unit={activeUnit}
            sectionLabel={editQId ? 'Edit Soal' : 'Tambah Soal Baru'}
            targetLabel={`${UNITS[activeUnit].name} · Kelas ${resolvedBankKelas} · ${
              bankSubjectOptions.find((x) => x.id === resolvedSubjId)?.name || '-'
            }`}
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
            effectiveEditDeny={questionInputDeny}
            onSave={handleSaveQ}
            onCancelEdit={resetQForm}
            onToast={onToast}
          />

          <QuestionCheckPanel
            unit={activeUnit}
            actorId={actorId}
            canManage={unitOk}
            denyReason={unitDeny}
            activeSubject={selectedSubjObj}
            unitSubjects={activeUnitSubjects}
            sessions={sessions}
            archivedQuestionsInSubject={archivedQs}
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
          />

          <div className="bg-white border border-slate-200 rounded-2xl p-4">
            <h3 className="text-sm font-extrabold text-slate-900">
              Daftar Soal ({curQs.length} butir)
            </h3>
            {!resolvedSubjId ? (
              <p className="text-xs text-slate-500 py-3">Belum ada mata pelajaran untuk kelas ini.</p>
            ) : !curQs.length ? (
              <p className="text-xs text-slate-500 py-3">Belum ada soal untuk mata pelajaran ini.</p>
            ) : (
              <div className="divide-y divide-slate-200 mt-2">
                {curQs.map((q, idx) => {
                  const qt = q.questionType || 'pg';
                  const keyLabel =
                    qt === 'pg_kompleks'
                      ? (Array.isArray(q.correctAnswers) && q.correctAnswers.length ? q.correctAnswers : [q.answer])
                          .map((i) => `${OPT_KEYS[i]}. ${q.options[i] || ''}`)
                          .join(' | ')
                      : qt === 'benar_salah'
                      ? q.options
                          .map((op, i) => `${OPT_KEYS[i]}:${q.correctAnswers?.[i] === 1 ? 'Benar' : 'Salah'} (${op})`)
                          .join(' | ')
                      : `${OPT_KEYS[q.answer]}. ${q.options[q.answer] || ''}`;
                  return (
                  <div key={q.id} className="py-2.5 space-y-1.5">
                    <div className="text-sm font-bold text-slate-900 flex flex-wrap items-center gap-1.5">
                      <span>{idx + 1}. {q.text}</span>
                      {qt !== 'pg' && (
                        <span className="px-2 py-0.5 rounded bg-indigo-50 text-indigo-800 border border-indigo-200 text-[10px] font-bold">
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
                    <div className="text-xs text-slate-500">Kunci: {keyLabel}</div>
                    {Array.isArray(q.optionImages) && q.optionImages.some(Boolean) && (
                      <div className="flex flex-wrap gap-2 pt-0.5">
                        {q.optionImages.map((img, oi) =>
                          img ? (
                            <button
                              key={oi}
                              type="button"
                              onClick={() =>
                                setZoomImg({
                                  src: img,
                                  caption: `Soal #${idx + 1} · Opsi ${OPT_KEYS[oi]}`,
                                })
                              }
                              className="inline-flex items-center gap-1 px-1.5 py-0.5 rounded border border-slate-200 bg-slate-50 text-[11px] text-slate-700 cursor-pointer"
                            >
                              <span className="font-bold">{OPT_KEYS[oi]}.</span>
                              <img
                                src={img}
                                alt={`Opsi ${OPT_KEYS[oi]}`}
                                referrerPolicy="no-referrer"
                                className="h-7 w-10 object-contain"
                              />
                            </button>
                          ) : null
                        )}
                      </div>
                    )}
                    {q.explanation && (
                      <div className="text-[11px] text-slate-500 italic">Pembahasan: {q.explanation}</div>
                    )}
                    <div className="flex flex-wrap gap-2 pt-1">
                      <button
                        type="button"
                        onClick={() =>
                          guardAction(questionInputDeny, () => {
                            const existingQt: QuestionType = q.questionType || 'pg';
                            setEditQId(q.id);
                            setQExternalId(q.externalId || '');
                            setQType(existingQt);
                            setQText(q.text);
                            setQImageUrl(q.questionImageUrl || '');
                            setUseFiveOpts(q.options.length > 4);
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
                          })
                        }
                        className={`px-2.5 py-1 rounded-md text-[11px] font-bold bg-slate-100 border border-slate-200 text-slate-800 cursor-pointer ${
                          questionInputDeny ? 'role-locked' : ''
                        }`}
                      >
                        Edit
                      </button>
                      {(!isAuthenticated || canDel) && (
                        <button
                          type="button"
                          onClick={() => {
                            const deny = !unitOk
                              ? denyMsgForUnit(activeUnit)
                              : !canDel
                              ? 'Operator hanya memiliki akses edit, tidak diizinkan menghapus soal'
                              : '';
                            guardAction(deny, async () => {
                              const b = writeBatch(db);
                              b.delete(doc(db, 'subjects', resolvedSubjId, 'questions', q.id));
                              b.update(doc(db, 'subjects', resolvedSubjId), {
                                questionCount: Math.max(0, curQs.length - 1),
                                updatedBy: actorId,
                                updatedAt: serverTimestamp(),
                              });
                              await b.commit();
                              if (editQId === q.id) resetQForm();
                              onToast('Soal dihapus.');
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
                  </div>
                  );
                })}
              </div>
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

      {/* Tab 2: Kontrol Ujian */}
      {subTab === 'kontrol' && (
        <div className="space-y-4">
          <div className="bg-white border border-slate-200 rounded-2xl p-4 space-y-3">
            <div className="flex flex-wrap items-center justify-between gap-2">
              <div>
                <h2 className="text-base font-extrabold text-slate-900">Penguncian Mode Latihan (Real-time)</h2>
                <p className="text-xs text-slate-500">
                  Kunci mode latihan agar siswa tidak dapat membuka latihan mandiri sebelum atau selama ujian resmi.
                </p>
              </div>
              <button
                type="button"
                onClick={() =>
                  guardAction(globalDeny, () =>
                    onSaveSettings(
                      { globalPracticeLocked: !examSettings?.globalPracticeLocked },
                      'ALL',
                      'Ubah Kunci Latihan',
                      'Panel Guru'
                    )
                  )
                }
                className={`px-3.5 py-2 rounded-lg text-xs font-bold cursor-pointer ${
                  globalDeny ? 'role-locked ' : ''
                }${examSettings?.globalPracticeLocked ? 'bg-green-600 text-white' : 'bg-amber-600 text-white'}`}
              >
                {examSettings?.globalPracticeLocked ? 'Buka Kunci Latihan Global' : 'Kunci Mode Latihan Global'}
              </button>
            </div>
            <div className="flex flex-wrap items-center justify-between gap-2 pt-3 border-t border-slate-200">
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
                        'Auto-Lock Jadwal',
                        e.target.checked ? 'ON' : 'OFF'
                      )
                    )
                  }
                />
                Otomatis kunci mode latihan selama periode ujian (29-11-2026 s/d 15-12-2026)
              </label>
              <div
                className={`text-xs font-semibold ${
                  examSettings?.globalPracticeLocked ? 'text-amber-700' : 'text-green-700'
                }`}
              >
                {examSettings?.globalPracticeLocked
                  ? 'Status Global: Semua Mode Latihan Dikunci'
                  : 'Status Global: Mengikuti Pengaturan Per Mapel'}
              </div>
            </div>
          </div>

          <div className="bg-white border border-slate-200 rounded-2xl p-4 space-y-3">
            <div className="flex flex-wrap items-center justify-between gap-2">
              <div>
                <h2 className="text-base font-extrabold text-slate-900">
                  Mode ExamBrowser (Anti-Minimize &amp; Anti-Tambah Tab)
                </h2>
                <p className="text-xs text-slate-500">
                  Mengunci layar penuh di Portal Siswa agar memblokir perpindahan tab dan pintasan keluar.
                </p>
              </div>
              <button
                type="button"
                onClick={() =>
                  guardAction(globalDeny, () =>
                    onSaveSettings(
                      { examBrowserMode: !(examSettings?.examBrowserMode !== false) },
                      'ALL',
                      'ExamBrowser Global',
                      'Panel Guru'
                    )
                  )
                }
                className={`px-3.5 py-2 rounded-lg text-xs font-bold cursor-pointer ${
                  globalDeny ? 'role-locked ' : ''
                }${
                  examSettings?.examBrowserMode !== false
                    ? 'bg-green-600 text-white'
                    : 'bg-slate-100 border border-slate-200 text-slate-800'
                }`}
              >
                {examSettings?.examBrowserMode !== false
                  ? 'ExamBrowser Aktif (Klik Nonaktifkan)'
                  : 'Aktifkan Mode ExamBrowser'}
              </button>
            </div>
            <div className="flex flex-wrap items-center justify-between gap-2 pt-3 border-t border-slate-200">
              <div className="flex items-center gap-2">
                <span className="text-xs font-semibold text-slate-700">Batas Pelanggaran:</span>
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
                  className={`px-3 py-1.5 border border-slate-200 rounded-lg text-xs bg-white ${
                    globalDeny ? 'role-locked' : ''
                  }`}
                >
                  <option value="1">1x Pelanggaran — Langsung Kumpul</option>
                  <option value="2">2x Pelanggaran — Kumpul Otomatis</option>
                  <option value="3">3x Pelanggaran — Kumpul Otomatis</option>
                  <option value="5">5x Pelanggaran — Kumpul Otomatis</option>
                  <option value="0">0 (Peringatan &amp; Kunci Layar Saja)</option>
                </select>
              </div>
              <button
                type="button"
                onClick={() => guardAction(globalDeny, () => downloadKioskBat())}
                className={`px-3 py-1.5 rounded-lg text-xs font-bold bg-slate-100 border border-slate-200 text-slate-800 cursor-pointer ${
                  globalDeny ? 'role-locked' : ''
                }`}
              >
                Unduh Peluncur Chrome Kiosk (.bat Windows)
              </button>
            </div>
          </div>

          <div className="bg-white border border-slate-200 rounded-2xl p-4">
            <h2 className="text-base font-extrabold text-slate-900">Buka / Tutup Ujian — {uInfo.name}</h2>
            <div className="mt-2 max-w-xs">
              <label className="block text-xs font-semibold text-slate-700 mb-1">Kelas</label>
              <select
                value={resolvedCtrlKelas}
                onChange={(e) => setCtrlKelas(e.target.value)}
                className="w-full px-3 py-2 border border-slate-200 rounded-lg text-sm bg-white"
              >
                {unitClasses.map((k) => (
                  <option key={k} value={k}>
                    Kelas {k}
                  </option>
                ))}
              </select>
            </div>
            <div className="grid grid-cols-1 sm:grid-cols-2 lg:grid-cols-3 gap-3 mt-4">
              {!ctrlList.length ? (
                <div className="text-xs text-slate-500">Belum ada mata pelajaran untuk kelas ini.</div>
              ) : (
                ctrlList.map((s) => {
                  const locked = isPracticeEffectivelyLocked(s, activeUnit, examSettings);
                  return (
                    <div key={s.id} className="border border-slate-200 rounded-xl p-3.5 bg-white space-y-2">
                      <div className="flex justify-between text-[11px] font-bold">
                        <span className={s.open ? 'text-green-600' : 'text-slate-500'}>
                          {s.open ? 'UJIAN DIBUKA' : 'UJIAN DITUTUP'}
                        </span>
                        <span className={locked ? 'text-amber-700' : 'text-slate-500'}>
                          {locked ? 'Latihan Terkunci' : 'Latihan Terbuka'}
                        </span>
                      </div>
                      <div className="font-bold text-sm text-slate-900">{s.subject}</div>
                      <div className="text-xs text-slate-500">
                        Guru: {s.teacherName || 'Belum diisi'} · {s.questionCount} soal · {s.durationMin}m
                        {s.extraMin ? ` (+${s.extraMin}m)` : ''}
                      </div>
                      <div className="flex flex-wrap gap-1.5 pt-1">
                        <button
                          type="button"
                          onClick={() =>
                            guardAction(unitDeny, async () => {
                              await updateDoc(doc(db, 'subjects', s.id), {
                                open: !s.open,
                                forced: false,
                                extraMin: !s.open ? 0 : clampInt(s.extraMin || 0, 0, 300),
                                updatedBy: actorId,
                                updatedAt: serverTimestamp(),
                              });
                              onToast(!s.open ? 'Ujian dibuka.' : 'Ujian ditutup.');
                            })
                          }
                          className={`px-2.5 py-1 rounded-md text-[11px] font-bold text-white cursor-pointer ${
                            unitDeny ? 'role-locked ' : ''
                          }${s.open ? 'bg-red-600' : 'bg-green-600'}`}
                        >
                          {s.open ? 'Tutup' : 'Buka'}
                        </button>
                        <button
                          type="button"
                          onClick={() =>
                            guardAction(unitDeny, async () => {
                              await updateDoc(doc(db, 'subjects', s.id), {
                                extraMin: clampInt((s.extraMin || 0) + 5, 0, 300),
                                updatedBy: actorId,
                                updatedAt: serverTimestamp(),
                              });
                              onToast('Waktu ditambah +5 menit.');
                            })
                          }
                          className={`px-2.5 py-1 rounded-md text-[11px] font-bold bg-slate-100 border border-slate-200 text-slate-800 cursor-pointer ${
                            unitDeny ? 'role-locked' : ''
                          }`}
                        >
                          +5m
                        </button>
                        <button
                          type="button"
                          onClick={() => {
                            const deny = !unitOk
                              ? denyMsgForUnit(activeUnit)
                              : !canDel
                              ? 'Operator tidak diizinkan kumpul paksa massal'
                              : '';
                            guardAction(deny, async () => {
                              await updateDoc(doc(db, 'subjects', s.id), {
                                forced: true,
                                forcedAt: Date.now(),
                                updatedBy: actorId,
                                updatedAt: serverTimestamp(),
                              });
                              onToast('Perintah kumpul dikirim.');
                            });
                          }}
                          className={`px-2.5 py-1 rounded-md text-[11px] font-bold bg-slate-100 border border-slate-200 text-slate-800 cursor-pointer ${
                            !canDel ? 'role-locked' : ''
                          }`}
                        >
                          Kumpulkan
                        </button>
                        <button
                          type="button"
                          onClick={() =>
                            guardAction(unitDeny, async () => {
                              await updateDoc(doc(db, 'subjects', s.id), {
                                practiceLocked: !s.practiceLocked,
                                updatedBy: actorId,
                                updatedAt: serverTimestamp(),
                              });
                              onToast(!s.practiceLocked ? 'Latihan dikunci.' : 'Latihan dibuka.');
                            })
                          }
                          className={`px-2.5 py-1 rounded-md text-[11px] font-bold cursor-pointer ${
                            unitDeny ? 'role-locked ' : ''
                          }${
                            s.practiceLocked
                              ? 'bg-amber-600 text-white'
                              : 'bg-slate-100 border border-slate-200 text-slate-800'
                          }`}
                        >
                          {s.practiceLocked ? 'Buka Latihan' : 'Kunci Latihan'}
                        </button>
                      </div>
                    </div>
                  );
                })
              )}
            </div>
          </div>

          <div className="bg-white border border-slate-200 rounded-2xl p-4">
            <h2 className="text-base font-extrabold text-slate-900">Peserta Ujian Real-time</h2>
            <p className="text-xs text-slate-500 mb-3">
              Gunakan aksi <strong>Koreksi</strong> atau <strong>Terima</strong>
              {(!isAuthenticated || canDel) ? ', atau Hapus pada setiap peserta.' : ' (Mode Operator: hanya akses edit, tidak diizinkan menghapus).'}
            </p>
            <div className="overflow-x-auto border border-slate-200 rounded-xl">
              <table className="w-full text-xs sm:text-sm border-collapse">
                <thead>
                  <tr className="bg-slate-100 text-slate-600 text-left text-[11px] uppercase">
                    <th className="px-3 py-2.5">Nama</th>
                    <th className="px-3 py-2.5">Kelas</th>
                    <th className="px-3 py-2.5">Mapel</th>
                    <th className="px-3 py-2.5">Guru Pengampu</th>
                    <th className="px-3 py-2.5">Status</th>
                    <th className="px-3 py-2.5">Terjawab</th>
                    <th className="px-3 py-2.5">Pelanggaran</th>
                    <th className="px-3 py-2.5">Nilai</th>
                    <th className="px-3 py-2.5">Sisa/Durasi</th>
                    <th className="px-3 py-2.5 text-right">Aksi</th>
                  </tr>
                </thead>
                <tbody className="divide-y divide-slate-200">
                  {!unitLiveSessions.length ? (
                    <tr>
                      <td colSpan={10} className="px-3 py-6 text-center text-xs text-slate-500">
                        {!isAuthenticated
                          ? 'Masuk dengan Login Google untuk melihat peserta ujian.'
                          : `Belum ada peserta ujian untuk ${uInfo.name}.`}
                      </td>
                    </tr>
                  ) : (
                    unitLiveSessions.map((s) => {
                      const rem =
                        s.status === 'ongoing'
                          ? Math.max(0, (s.endTime - Date.now()) / 1000)
                          : s.usedSec || 0;
                      const guru =
                        s.teacherName || subjects.find((x) => x.id === s.subjectId)?.teacherName || '-';
                      const viol = s.violations || 0;
                      const delBlocked = resetLocked && s.status !== 'ongoing';
                      const sessEditDeny = unitDeny;
                      return (
                        <tr key={s.id}>
                          <td className="px-3 py-2 font-semibold">
                            <span>{s.studentName}{s.practice ? ' (latihan)' : ''}</span>
                          </td>
                          <td className="px-3 py-2">{s.kelas}</td>
                          <td className="px-3 py-2">{s.subject}</td>
                          <td className="px-3 py-2 text-slate-500 text-xs">{guru}</td>
                          <td className="px-3 py-2">
                            <span
                              className={`font-bold ${
                                s.status === 'ongoing' ? 'text-indigo-700' : 'text-green-700'
                              }`}
                            >
                              {s.status}
                            </span>
                            {s.accepted && (
                              <span className="ml-1 text-[10px] font-bold px-1.5 py-0.5 rounded bg-green-100 text-green-800">
                                Diterima
                              </span>
                            )}
                            {s.corrected && (
                              <span className="ml-1 text-[10px] font-bold px-1.5 py-0.5 rounded bg-indigo-100 text-indigo-800">
                                Dikoreksi
                              </span>
                            )}
                          </td>
                          <td className="px-3 py-2 font-mono">
                            {Object.keys(s.answers || {}).length}/{s.total}
                          </td>
                          <td
                            className={`px-3 py-2 font-mono font-bold ${
                              viol > 0 ? 'text-red-700' : 'text-slate-500'
                            }`}
                          >
                            {viol}x
                          </td>
                          <td className="px-3 py-2 font-mono font-bold">
                            {s.score >= 0 ? s.score : '-'}
                          </td>
                          <td className="px-3 py-2 font-mono">{fmtTime(rem)}</td>
                          <td className="px-3 py-2 text-right">
                            <div className="inline-flex items-center gap-1.5">
                              <button
                                type="button"
                                onClick={() => guardAction(sessEditDeny, () => onOpenKoreksi(s, false))}
                                className={`px-2.5 py-1 rounded-md text-[11px] font-bold bg-indigo-50 text-indigo-900 border border-indigo-200 cursor-pointer ${
                                  sessEditDeny ? 'role-locked' : ''
                                }`}
                              >
                                Koreksi
                              </button>
                              <button
                                type="button"
                                onClick={() => guardAction(sessEditDeny, () => onTerimaSession(s, false))}
                                className={`px-2.5 py-1 rounded-md text-[11px] font-bold cursor-pointer ${
                                  sessEditDeny ? 'role-locked ' : ''
                                }${
                                  s.accepted
                                    ? 'bg-green-600 text-white'
                                    : 'bg-green-100 text-green-900 border border-green-200'
                                }`}
                              >
                                Terima
                              </button>
                              {(!isAuthenticated || canDel) && (
                                <button
                                  type="button"
                                  disabled={canDel && delBlocked}
                                  onClick={() => {
                                    const deny = !unitOk
                                      ? denyMsgForUnit(activeUnit)
                                      : !canDel
                                      ? 'Operator hanya memiliki akses edit, tidak diizinkan menghapus sesi'
                                      : '';
                                    guardAction(deny, async () => {
                                      await deleteDoc(doc(db, 'sessions', s.id));
                                      onToast('Sesi dihapus.');
                                    });
                                  }}
                                  className={`px-2.5 py-1 rounded-md text-[11px] font-bold bg-red-100 border border-red-200 text-red-900 disabled:opacity-45 cursor-pointer ${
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
        </div>
      )}

      {/* Tab 3: Rekap Nilai */}
      {subTab === 'hasil' && (
        <div className="space-y-4">
          <div className="bg-white border border-slate-200 rounded-2xl p-4 no-print space-y-3">
            <div className="flex flex-wrap items-center justify-between gap-2">
              <div>
                <h2 className="text-base font-extrabold text-slate-900">Rekapitulasi Nilai Per Mata Pelajaran</h2>
                <p className="text-xs text-slate-500">
                  Lembaran rekapan mencantumkan nilai siswa per mata pelajaran dan tanda tangan Kepala Sekolah.
                </p>
              </div>
              <div className="flex flex-wrap gap-2">
                {resolvedResKelas && resMapel && (!isAuthenticated || canDel) && (
                  <button
                    type="button"
                    disabled={canDel && (resetLocked || !filteredFinalSessions.length)}
                    onClick={() => confirmResetMapel(resolvedResKelas, resMapel, filteredFinalSessions)}
                    className={`px-3 py-2 rounded-lg text-xs font-bold bg-red-100 border border-red-200 text-red-900 disabled:opacity-45 cursor-pointer ${
                      !canDel ? 'role-locked' : ''
                    }`}
                  >
                    {resetLocked ? 'Reset Dikunci' : 'Reset Mapel Ini'}
                  </button>
                )}
                <button
                  type="button"
                  onClick={handleExportCsv}
                  className="px-3 py-2 rounded-lg text-xs font-bold bg-slate-100 border border-slate-200 text-slate-800 cursor-pointer"
                >
                  Ekspor CSV
                </button>
                <button
                  type="button"
                  onClick={() => window.print()}
                  className="px-3 py-2 rounded-lg text-xs font-bold bg-teal-700 text-white cursor-pointer"
                >
                  Cetak / PDF
                </button>
              </div>
            </div>

            <div className="grid grid-cols-1 sm:grid-cols-3 gap-2.5">
              <div>
                <label className="block text-xs font-semibold text-slate-700 mb-1">Kelas</label>
                <select
                  value={resolvedResKelas}
                  onChange={(e) => {
                    setResKelas(e.target.value);
                    setResMapel('');
                  }}
                  className="w-full px-3 py-2 border border-slate-200 rounded-lg text-sm bg-white"
                >
                  <option value="">Semua Kelas</option>
                  {unitClasses.map((k) => (
                    <option key={k} value={k}>
                      Kelas {k}
                    </option>
                  ))}
                </select>
              </div>
              <div>
                <label className="block text-xs font-semibold text-slate-700 mb-1">Mapel</label>
                <select
                  disabled={!resolvedResKelas}
                  value={resMapel}
                  onChange={(e) => setResMapel(e.target.value)}
                  className="w-full px-3 py-2 border border-slate-200 rounded-lg text-sm bg-white disabled:opacity-50"
                >
                  <option value="">Semua Mapel</option>
                  {resMapelOptions.map((m) => (
                    <option key={m} value={m}>
                      {m}
                    </option>
                  ))}
                </select>
              </div>
              <div>
                <label className="block text-xs font-semibold text-slate-700 mb-1">Mode</label>
                <select
                  value={resMode}
                  onChange={(e) => setResMode(e.target.value as 'all' | 'exam' | 'practice')}
                  className="w-full px-3 py-2 border border-slate-200 rounded-lg text-sm bg-white"
                >
                  <option value="all">Semua (Ujian &amp; Latihan)</option>
                  <option value="exam">Ujian Resmi Saja</option>
                  <option value="practice">Latihan Mandiri Saja</option>
                </select>
              </div>
            </div>

            <div className="grid grid-cols-1 sm:grid-cols-2 lg:grid-cols-4 gap-2.5 bg-slate-50 border border-slate-200 rounded-xl p-3">
              <div>
                <label className="block text-xs font-bold text-slate-700 mb-1">
                  Nama Pengawas Ujian
                </label>
                <input
                  type="text"
                  maxLength={120}
                  value={supervisorMap[activeUnit] || ''}
                  onChange={(e) => {
                    const val = e.target.value;
                    setSupervisorMap((prev) => ({ ...prev, [activeUnit]: val }));
                    safeSetStorage(`tka_rekap_pengawas_${activeUnit}`, val);
                  }}
                  placeholder="Ketik nama lengkap Pengawas Ujian..."
                  className="w-full px-3 py-2 border border-slate-200 rounded-lg text-sm bg-white"
                />
              </div>
              <div>
                <label className="block text-xs font-semibold text-slate-700 mb-1">
                  NIP / NIY Pengawas (Opsional)
                </label>
                <input
                  type="text"
                  maxLength={60}
                  value={supervisorNipMap[activeUnit] || ''}
                  onChange={(e) => {
                    const val = e.target.value;
                    setSupervisorNipMap((prev) => ({ ...prev, [activeUnit]: val }));
                    safeSetStorage(`tka_rekap_pengawas_nip_${activeUnit}`, val);
                  }}
                  placeholder="Contoh: NIP. 19xxxxxxxxxxxxxx"
                  className="w-full px-3 py-2 border border-slate-200 rounded-lg text-sm bg-white"
                />
              </div>
              <div>
                <label className="block text-xs font-semibold text-slate-700 mb-1">
                  NIP / NIY Guru Pengampu (Opsional)
                </label>
                <input
                  type="text"
                  maxLength={60}
                  value={teacherNipMap[activeUnit] || ''}
                  onChange={(e) => {
                    const val = e.target.value;
                    setTeacherNipMap((prev) => ({ ...prev, [activeUnit]: val }));
                    safeSetStorage(`tka_rekap_guru_nip_${activeUnit}`, val);
                  }}
                  placeholder="Contoh: NIP/NIY. 19xxxxxxxxxxxxxx"
                  className="w-full px-3 py-2 border border-slate-200 rounded-lg text-sm bg-white"
                />
              </div>
              <div>
                <label className="block text-xs font-semibold text-slate-700 mb-1">
                  Tempat &amp; Tanggal Laporan
                </label>
                <input
                  type="text"
                  maxLength={80}
                  value={reportPlaceDate}
                  onChange={(e) => {
                    setReportPlaceDate(e.target.value);
                    safeSetStorage('tka_rekap_tanggal', e.target.value);
                  }}
                  placeholder="Contoh: Poleang Timur, 23 November 2026"
                  className="w-full px-3 py-2 border border-slate-200 rounded-lg text-sm bg-white"
                />
              </div>
            </div>

            <div className="grid grid-cols-2 sm:grid-cols-5 gap-2.5">
              {statsSummary.map(([label, n]) => (
                <div key={label} className="bg-slate-50 border border-slate-200 rounded-xl p-3">
                  <div className="font-mono text-xl font-extrabold text-slate-900">{n}</div>
                  <div className="text-[11px] text-slate-500 mt-0.5">{label}</div>
                </div>
              ))}
            </div>

            {recapGroups.length > 0 && (!isAuthenticated || canDel) && (
              <div className="bg-slate-50 border border-slate-200 rounded-xl p-3.5">
                <div className="text-xs font-extrabold text-slate-700">RESET HASIL PER MATA PELAJARAN</div>
                <div className="text-xs text-slate-500 mt-0.5">
                  {resetLocked
                    ? 'Dinonaktifkan otomatis 29-11-2026 s/d 15-12-2026.'
                    : 'Hapus nilai peserta pada mata pelajaran tertentu agar siswa dapat mengulang ujian.'}
                </div>
                <div className="grid grid-cols-1 sm:grid-cols-2 lg:grid-cols-3 gap-2.5 mt-2.5">
                  {recapGroups.map((grp) => {
                    const avgM = (
                      grp.sessions.reduce((acc, s) => acc + Math.max(0, s.score || 0), 0) / grp.sessions.length
                    ).toFixed(1);
                    return (
                      <div
                        key={grp.subjectId}
                        className="bg-white border border-slate-200 rounded-xl p-2.5 flex items-center justify-between gap-2"
                      >
                        <div className="min-w-0">
                          <div className="text-xs font-bold truncate">
                            Kelas {grp.kelas} · {grp.subject}
                          </div>
                          <div className="text-[11px] text-slate-500">
                            {grp.sessions.length} hasil · Rata-rata {avgM}
                          </div>
                        </div>
                        <button
                          type="button"
                          disabled={canDel && resetLocked}
                          onClick={() => confirmResetMapel(grp.kelas, grp.subject, grp.sessions)}
                          className={`px-2.5 py-1 rounded-md text-[11px] font-bold bg-red-100 border border-red-200 text-red-900 disabled:opacity-45 cursor-pointer shrink-0 ${
                            !canDel ? 'role-locked' : ''
                          }`}
                        >
                          {resetLocked ? 'Dikunci' : 'Reset'}
                        </button>
                      </div>
                    );
                  })}
                </div>
              </div>
            )}
          </div>

          {!recapGroups.length ? (
            <PrintableRecapSheet
              uInfo={uInfo}
              kelas={resolvedResKelas}
              subject={resMapel || 'Semua Mata Pelajaran'}
              teacherName={
                (resolvedResKelas &&
                  resMapel &&
                  subjects.find(
                    (x) => (x.unit || 'SMKS') === activeUnit && x.kelas === resolvedResKelas && x.subject === resMapel
                  )?.teacherName) ||
                ''
              }
              teacherNip={teacherNipMap[activeUnit] || ''}
              supervisorName={supervisorMap[activeUnit] || ''}
              supervisorNip={supervisorNipMap[activeUnit] || ''}
              reportPlaceDate={reportPlaceDate}
              kkm={
                (resolvedResKelas && resMapel
                  ? subjects.find(
                      (x) => (x.unit || 'SMKS') === activeUnit && x.kelas === resolvedResKelas && x.subject === resMapel
                    )?.kkm
                  : undefined) ?? 75
              }
              sessions={[]}
              avgText="0"
              emptyText={
                ongoingCount > 0
                  ? `${ongoingCount} peserta masih Sedang Mengerjakan.`
                  : 'Belum ada hasil ujian selesai.'
              }
            />
          ) : (
            recapGroups.map((grp) => (
              <PrintableRecapSheet
                key={grp.subjectId}
                uInfo={uInfo}
                kelas={grp.kelas}
                subject={grp.subject}
                teacherName={grp.teacherName}
                teacherNip={teacherNipMap[activeUnit] || ''}
                supervisorName={supervisorMap[activeUnit] || ''}
                supervisorNip={supervisorNipMap[activeUnit] || ''}
                reportPlaceDate={reportPlaceDate}
                kkm={grp.kkm}
                sessions={grp.sessions}
                avgText={(
                  grp.sessions.reduce((a, s) => a + Math.max(0, s.score || 0), 0) / grp.sessions.length
                ).toFixed(1)}
                emptyText="Belum ada hasil."
              />
            ))
          )}
        </div>
      )}
      {subTab === 'dapodik' && (
        <DapodikSyncPanel
          curRole={curRole}
          fixedUnit={activeUnit}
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

interface PrintableRecapSheetProps {
  uInfo: (typeof UNITS)[UnitCode];
  kelas: string;
  subject: string;
  teacherName: string;
  teacherNip: string;
  supervisorName: string;
  supervisorNip: string;
  reportPlaceDate: string;
  kkm: number;
  sessions: ExamSession[];
  avgText: string;
  emptyText: string;
}

const PrintableRecapSheet: React.FC<PrintableRecapSheetProps> = ({
  uInfo,
  kelas,
  subject,
  teacherName,
  teacherNip,
  supervisorName,
  supervisorNip,
  reportPlaceDate,
  kkm,
  sessions,
  avgText,
  emptyText,
}) => (
  <div className="bg-white border border-slate-200 rounded-2xl p-4 sm:p-6 print-sheet">
    {/* Kop Surat Standar Laporan TKA Nasional */}
    <div className="grid grid-cols-[52px_1fr_52px] sm:grid-cols-[72px_1fr_72px] print:grid-cols-[72px_1fr_72px] items-center gap-3 border-b-2 border-slate-900 pb-3 mb-4">
      <div className="flex justify-center">
        <YayasanLogo className="w-12 h-12 sm:w-16 sm:h-16" />
      </div>
      <div className="text-center min-w-0">
        {uInfo.code === 'SDS' ? (
          <>
            <div className="text-xs sm:text-sm font-bold tracking-wider uppercase text-slate-800">
              PEMERINTAH KABUPATEN BOMBANA
            </div>
            <div className="text-xs sm:text-sm font-bold tracking-wide uppercase text-slate-800">
              DINAS PENDIDIKAN PEMUDA DAN OLAHRAGA
            </div>
            <div className="text-sm sm:text-base font-extrabold tracking-wide uppercase text-slate-900 mt-0.5">
              SD SWASTA GIAT BANGUN NEGERI
            </div>
            <div className="text-[11px] sm:text-xs text-slate-600 mt-0.5">
              Sekretariat : Jln. Pendidikan, Nomor 20 Kel. Bambaea, Kec. Poleang Timur Kode Pos 93773
            </div>
          </>
        ) : (
          <>
            <div className="text-xs sm:text-sm font-bold tracking-wider uppercase text-slate-700">
              YAYASAN GIAT BANGUN NEGERI
            </div>
            <div className="text-sm sm:text-base font-extrabold tracking-wide uppercase text-slate-900">
              {uInfo.name}
            </div>
          </>
        )}
        <div className="text-xs sm:text-sm font-bold uppercase text-slate-800 mt-1.5">
          LEMBARAN REKAPAN HASIL UJIAN SEMESTER (TKA)
        </div>
        <div className="text-[11px] text-slate-500 mt-0.5">
          Portal Terpadu Uji Kemampuan Akademik · Rekap Nilai Murni Per Mata Pelajaran
        </div>
      </div>
      <div className="flex justify-center">
        {uInfo.code === 'SMKS' ? (
          <UnitLogo unit="SMKS" className="w-12 h-12 sm:w-16 sm:h-16" />
        ) : uInfo.code === 'SDS' || uInfo.code === 'SMPS' ? (
          <TutWuriLogo className="w-12 h-12 sm:w-16 sm:h-16" />
        ) : (
          <div className="w-12 sm:w-16" aria-hidden="true" />
        )}
      </div>
    </div>

    <div className="grid grid-cols-1 sm:grid-cols-3 print:grid-cols-3 gap-2 bg-slate-50 border border-slate-200 rounded-xl p-3 mb-4 text-xs">
      <div>
        <strong>Mata Pelajaran: </strong>
        <span>{subject}</span>
      </div>
      <div>
        <strong>Kelas: </strong>
        <span>{kelas ? `Kelas ${kelas}` : 'Semua Kelas'}</span>
      </div>
      <div>
        <strong>KKM: </strong>
        <span className="font-mono">{kkm}</span>
      </div>
      <div>
        <strong>Guru Pengampu: </strong>
        <span>{teacherName || '-'}</span>
      </div>
      <div>
        <strong>Pengawas Ujian: </strong>
        <span>{supervisorName.trim() || '-'}</span>
      </div>
      <div>
        <strong>Peserta / Rata-rata: </strong>
        <span className="font-mono">
          {sessions.length} siswa · {avgText}
        </span>
      </div>
    </div>

    <div className="overflow-x-auto border border-slate-200 rounded-xl">
      <table className="w-full text-xs sm:text-sm border-collapse">
        <thead>
          <tr className="bg-slate-100 text-slate-600 text-left text-[11px] uppercase">
            <th className="px-3 py-2">No</th>
            <th className="px-3 py-2">Nama Siswa</th>
            <th className="px-3 py-2">Mode</th>
            <th className="px-3 py-2">Benar</th>
            <th className="px-3 py-2">Salah</th>
            <th className="px-3 py-2">Nilai</th>
            <th className="px-3 py-2">KKM</th>
            <th className="px-3 py-2">Ket.</th>
            <th className="px-3 py-2">Waktu</th>
          </tr>
        </thead>
        <tbody className="divide-y divide-slate-200">
          {!sessions.length ? (
            <tr>
              <td colSpan={9} className="px-3 py-5 text-center text-xs text-slate-500">
                {emptyText}
              </td>
            </tr>
          ) : (
            sessions.map((s, idx) => (
              <tr key={s.id}>
                <td className="px-3 py-2 font-mono">{idx + 1}</td>
                <td className="px-3 py-2 font-semibold">{s.studentName}</td>
                <td className="px-3 py-2">{s.practice ? 'Latihan' : 'Ujian Resmi'}</td>
                <td className="px-3 py-2 font-mono">{s.correct}</td>
                <td className="px-3 py-2 font-mono">{s.wrong}</td>
                <td className="px-3 py-2 font-mono font-bold">{s.score}</td>
                <td className="px-3 py-2 font-mono">{kkm}</td>
                <td className="px-3 py-2 font-semibold">{s.score >= kkm ? 'Lulus' : 'Belum'}</td>
                <td className="px-3 py-2 font-mono">{fmtTime(s.usedSec)}</td>
              </tr>
            ))
          )}
        </tbody>
      </table>
    </div>

    {/* Penempatan Tanda Tangan Standar Laporan Rekap TKA Nasional:
        Baris 1 Kiri: Pengawas Ujian | Baris 1 Kanan: Guru Pengampu Mata Pelajaran
        Baris 2 Tengah: Mengetahui, Kepala Sekolah */}
    <div className="mt-6 pt-4 border-t border-dashed border-slate-300 text-xs break-inside-avoid">
      <div className="grid grid-cols-1 sm:grid-cols-2 print:grid-cols-2 gap-6 sm:gap-8 px-1 sm:px-4 print:px-4">
        <div className="sm:justify-self-start print:justify-self-start w-full sm:w-64 print:w-64 text-center">
          <div className="text-transparent select-none" aria-hidden="true">
            &nbsp;
          </div>
          <div className="font-semibold text-slate-700">Pengawas Ujian,</div>
          <div className="h-16" />
          <div className="font-extrabold underline underline-offset-4 text-slate-900">
            {supervisorName.trim() || '........................................'}
          </div>
          <div className="font-mono text-[11px] text-slate-600 mt-0.5">
            {supervisorNip.trim() || 'NIP/NIY. ................................'}
          </div>
        </div>

        <div className="sm:justify-self-end print:justify-self-end w-full sm:w-64 print:w-64 text-center">
          <div className="font-semibold text-slate-700">
            {reportPlaceDate.trim() || 'Poleang Timur, ........................'}
          </div>
          <div className="font-semibold text-slate-700">Guru Pengampu Mata Pelajaran,</div>
          <div className="h-16" />
          <div className="font-extrabold underline underline-offset-4 text-slate-900">
            {teacherName.trim() || '........................................'}
          </div>
          <div className="font-mono text-[11px] text-slate-600 mt-0.5">
            {teacherNip.trim() || 'NIP/NIY. ................................'}
          </div>
        </div>
      </div>

      <div className="mt-6 flex justify-center">
        <div className="w-full sm:w-72 print:w-72 text-center">
          <div className="font-semibold text-slate-700">Mengetahui,</div>
          <div className="font-semibold text-slate-700">{uInfo.headTitle}</div>
          <div className="h-16" />
          <div className="font-extrabold underline underline-offset-4 text-slate-900">{uInfo.headName}</div>
          <div className="font-mono text-[11px] text-slate-600 mt-0.5">
            {uInfo.headIdLabel} {uInfo.headNiy}
          </div>
        </div>
      </div>
    </div>
  </div>
);
