import React, { useCallback, useEffect, useMemo, useRef, useState } from 'react';
import {
  collection,
  doc,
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
  keyOf,
  OPT_KEYS,
  sanitizeMediaUrl,
  type ExamSession,
  type ExamSettings,
  type Question,
  type QuestionType,
  type RoleDefinition,
  type Subject,
  type UnitCode,
  toSubjectId,
  UNITS,
} from '../types';
import {
  commitOpsChunked,
  type ExcelRowIssue,
  type ParsedExcelQuestion,
  parseSpreadsheetImport,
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
import { QuestionCheckPanel } from './QuestionCheckPanel';
import { UnifiedExcelImportCard, UnifiedQuestionForm } from './QuestionEditorShared';
import { UnitLogo, YayasanLogo } from './UnitLogos';

interface AdminSmksPortalProps {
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
  onNotifyQuestionInput: (payload: {
    unit: UnitCode;
    kelas: string;
    subject: string;
    actionLabel: string;
    count: number;
    sampleText?: string;
  }) => Promise<void> | void;
  onOpenConfirm: (title: string, desc: string, okLabel: string, fn: () => Promise<void>) => void;
  onDeniedAction: (reason: string) => void;
  onToast: (msg: string, isErr?: boolean) => void;
}

const SMKS_CLASSES = Object.keys(UNITS.SMKS.classes);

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

export const AdminSmksPortal: React.FC<AdminSmksPortalProps> = ({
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
  onNotifyQuestionInput,
  onOpenConfirm,
  onDeniedAction,
  onToast,
}) => {
  const [selectedKelas, setSelectedKelas] = useState<string>(SMKS_CLASSES[0] || 'X');
  const [selectedSubjId, setSelectedSubjId] = useState<string>('');

  // Tambah mapel baru SMKS
  const [newKelas, setNewKelas] = useState<string>(SMKS_CLASSES[0] || 'X');
  const [newSubjectName, setNewSubjectName] = useState('');
  const [newTeacherName, setNewTeacherName] = useState('');
  const [newDuration, setNewDuration] = useState(60);
  const [newKkm, setNewKkm] = useState(75);

  // Pengaturan ringkas mapel terpilih
  const [cfgGuru, setCfgGuru] = useState('');
  const [cfgDurasi, setCfgDurasi] = useState(60);
  const [cfgKkm, setCfgKkm] = useState(75);
  const [cfgAcakSoal, setCfgAcakSoal] = useState(true);
  const [cfgAcakJawab, setCfgAcakJawab] = useState(true);

  // Input / edit soal
  const [allQs, setAllQs] = useState<Question[]>([]);
  const [loadingQs, setLoadingQs] = useState(false);
  const [searchQ, setSearchQ] = useState('');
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

  // Impor Excel / CSV
  const excelLastFileRef = useRef<File | null>(null);
  const [excelFileName, setExcelFileName] = useState('');
  const [excelParsedQs, setExcelParsedQs] = useState<ParsedExcelQuestion[]>([]);
  const [excelErrors, setExcelErrors] = useState<ExcelRowIssue[]>([]);
  const [excelWarnings, setExcelWarnings] = useState<ExcelRowIssue[]>([]);
  const [excelMode, setExcelMode] = useState<'append' | 'replace'>('append');
  const [importingExcel, setImportingExcel] = useState(false);

  const unitOk = canManageUnit('SMKS');
  const canDel = canResetOrDeleteUnit('SMKS');
  const inputDisabledBySa = !isRealSuperAdmin && Boolean(examSettings?.disabledFeatures?.questionInput);
  const excelDisabledBySa = !isRealSuperAdmin && Boolean(examSettings?.disabledFeatures?.excelImport);
  const unitDeny = !unitOk
    ? !isAuthenticated
      ? 'Silakan Login Google terlebih dahulu (Super Admin atau Admin SMKS)'
      : denyMsgForUnit('SMKS')
    : inputDisabledBySa
    ? 'Fitur input & edit soal sedang dinonaktifkan sementara oleh Super Admin'
    : '';

  const effectiveEditDeny = unitDeny;

  const refreshMedia = useCallback(async () => {
    if (!isAuthenticated) {
      setMediaLibrary([]);
      return;
    }
    setMediaLoading(true);
    try {
      const items = await listUnitMedia('SMKS');
      setMediaLibrary(items);
    } finally {
      setMediaLoading(false);
    }
  }, [isAuthenticated]);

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

  const guardAction = (denyReason: string, fn: () => void | Promise<void>) => {
    if (denyReason) {
      onDeniedAction(denyReason);
      return;
    }
    void fn();
  };

  const subjectOptions = useMemo(() => {
    const defNames = UNITS.SMKS.classes[selectedKelas] || [];
    const dbSubjs = subjects
      .filter((s) => (s.unit || 'SMKS') === 'SMKS' && s.kelas === selectedKelas)
      .sort((a, b) => {
        const ia = defNames.indexOf(a.subject);
        const ib = defNames.indexOf(b.subject);
        if (ia !== -1 && ib !== -1) return ia - ib;
        if (ia !== -1) return -1;
        if (ib !== -1) return 1;
        return a.subject.localeCompare(b.subject);
      });

    const seenIds = new Set<string>();
    const list: Array<{ id: string; name: string; count: number; teacherName: string }> = [];

    dbSubjs.forEach((s) => {
      seenIds.add(s.id);
      list.push({
        id: s.id,
        name: s.subject,
        count: s.questionCount || 0,
        teacherName: s.teacherName || '',
      });
    });

    defNames.forEach((name) => {
      const sid = toSubjectId('SMKS', selectedKelas, name);
      if (!seenIds.has(sid)) {
        seenIds.add(sid);
        list.push({ id: sid, name, count: 0, teacherName: '' });
      }
    });

    return list;
  }, [subjects, selectedKelas]);

  const resolvedSubjId = subjectOptions.some((x) => x.id === selectedSubjId)
    ? selectedSubjId
    : subjectOptions[0]?.id || '';

  const activeSubjectObj = useMemo(
    () => subjects.find((x) => x.id === resolvedSubjId) || null,
    [subjects, resolvedSubjId]
  );

  const smksSubjects = useMemo(
    () => subjects.filter((s) => (s.unit || 'SMKS') === 'SMKS'),
    [subjects]
  );

  useEffect(() => {
    if (activeSubjectObj) {
      setCfgGuru(activeSubjectObj.teacherName || '');
      setCfgDurasi(activeSubjectObj.durationMin || 60);
      setCfgKkm(activeSubjectObj.kkm ?? 75);
      setCfgAcakSoal(activeSubjectObj.shuffleQuestions !== false);
      setCfgAcakJawab(activeSubjectObj.shuffleOptions !== false);
    } else {
      setCfgGuru('');
      setCfgDurasi(60);
      setCfgKkm(75);
      setCfgAcakSoal(true);
      setCfgAcakJawab(true);
    }
  }, [activeSubjectObj, resolvedSubjId]);

  useEffect(() => {
    if (!resolvedSubjId) {
      setAllQs([]);
      return;
    }
    setLoadingQs(true);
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
        setLoadingQs(false);
      },
      (err) => {
        setLoadingQs(false);
        handleFirestoreError(err, OperationType.LIST, `subjects/${resolvedSubjId}/questions`, false);
        onToast(`Gagal memuat soal SMKS: ${err.message}`, true);
      }
    );
    return () => unsub();
  }, [resolvedSubjId, onToast]);

  const curQs = useMemo(() => allQs.filter((q) => !q.archived), [allQs]);
  const archivedQs = useMemo(() => allQs.filter((q) => Boolean(q.archived)), [allQs]);

  const filteredQuestions = useMemo(() => {
    const q = searchQ.trim().toLowerCase();
    if (!q) return curQs;
    return curQs.filter(
      (item) =>
        item.text.toLowerCase().includes(q) ||
        item.options.some((op) => op.toLowerCase().includes(q)) ||
        (item.explanation || '').toLowerCase().includes(q)
    );
  }, [curQs, searchQ]);

  const smksTotalSubjects = smksSubjects.length;
  const smksTotalQuestions = useMemo(
    () => smksSubjects.reduce((acc, s) => acc + (s.questionCount || 0), 0),
    [smksSubjects]
  );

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

  const ensureSmksSubjectDocExists = async (sid: string) => {
    if (subjects.some((x) => x.id === sid)) return;
    const label = subjectOptions.find((x) => x.id === sid)?.name || '';
    if (!selectedKelas || !label) throw new Error('Pilih kelas & mata pelajaran SMKS terlebih dahulu.');
    await setDoc(doc(db, 'subjects', sid), {
      unit: 'SMKS',
      key: keyOf('SMKS', selectedKelas, label),
      kelas: selectedKelas,
      subject: label,
      teacherName: clampStr(cfgGuru, 120),
      durationMin: clampInt(cfgDurasi, 1, 360),
      kkm: clampInt(cfgKkm, 0, 100),
      questionCount: 0,
      open: false,
      practiceLocked: false,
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

  const handleAddSmksSubject = async () => {
    if (unitDeny) return onDeniedAction(unitDeny);
    const subjName = clampStr(newSubjectName, 140);
    const teacherName = clampStr(newTeacherName, 120);
    if (!newKelas || !subjName) {
      onToast('Lengkapi kelas dan nama mata pelajaran SMKS.', true);
      return;
    }
    const sid = toSubjectId('SMKS', newKelas, subjName);
    if (subjects.some((s) => s.id === sid)) {
      onToast('Mata pelajaran SMKS tersebut sudah terdaftar.', true);
      return;
    }
    try {
      await setDoc(doc(db, 'subjects', sid), {
        unit: 'SMKS',
        key: keyOf('SMKS', newKelas, subjName),
        kelas: newKelas,
        subject: subjName,
        teacherName,
        durationMin: clampInt(newDuration, 1, 360),
        kkm: clampInt(newKkm, 0, 100),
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
      setNewSubjectName('');
      setNewTeacherName('');
      setSelectedKelas(newKelas);
      setSelectedSubjId(sid);
      onToast(`Mata pelajaran "${subjName}" (Kelas ${newKelas}) ditambahkan.`);
    } catch (err) {
      handleFirestoreError(err, OperationType.CREATE, `subjects/${sid}`, false);
      onToast(`Gagal menambahkan mapel: ${err instanceof Error ? err.message : String(err)}`, true);
    }
  };

  const handleSaveSubjectCfg = async () => {
    if (effectiveEditDeny) return onDeniedAction(effectiveEditDeny);
    if (!resolvedSubjId) {
      onToast('Pilih mata pelajaran terlebih dahulu.', true);
      return;
    }
    const label = subjectOptions.find((x) => x.id === resolvedSubjId)?.name || '';
    try {
      if (activeSubjectObj) {
        await updateDoc(doc(db, 'subjects', resolvedSubjId), {
          teacherName: clampStr(cfgGuru, 120),
          durationMin: clampInt(cfgDurasi, 1, 360),
          kkm: clampInt(cfgKkm, 0, 100),
          shuffleQuestions: cfgAcakSoal,
          shuffleOptions: cfgAcakJawab,
          updatedBy: actorId,
          updatedAt: serverTimestamp(),
        });
      } else {
        await setDoc(doc(db, 'subjects', resolvedSubjId), {
          unit: 'SMKS',
          key: keyOf('SMKS', selectedKelas, label),
          kelas: selectedKelas,
          subject: label,
          teacherName: clampStr(cfgGuru, 120),
          durationMin: clampInt(cfgDurasi, 1, 360),
          kkm: clampInt(cfgKkm, 0, 100),
          questionCount: 0,
          open: false,
          practiceLocked: false,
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
      onToast('Informasi guru pengampu & pengaturan soal tersimpan.');
    } catch (err) {
      handleFirestoreError(err, OperationType.WRITE, `subjects/${resolvedSubjId}`, false);
      onToast(`Gagal menyimpan: ${err instanceof Error ? err.message : String(err)}`, true);
    }
  };

  const handleSaveQuestion = async () => {
    if (effectiveEditDeny) return onDeniedAction(effectiveEditDeny);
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
      onToast('Isi teks pertanyaan dan minimal 2 pilihan/pernyataan (teks atau gambar).', true);
      return;
    }
    if (!resolvedSubjId) {
      onToast('Pilih mata pelajaran SMKS terlebih dahulu.', true);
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
      activeSubjectObj?.subject ||
      subjectOptions.find((x) => x.id === resolvedSubjId)?.name ||
      resolvedSubjId;

    const cleanQImg = sanitizeMediaUrl(qImageUrl);
    const draft: QuestionDraftInput = {
      id: editQId || undefined,
      externalId: clampStr(qExternalId, 64) || undefined,
      subjectId: resolvedSubjId,
      unit: 'SMKS',
      subjectName: targetSubjectName,
      kelas: selectedKelas,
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
      const checkRes = await checkQuestionsAgainstFirebase([draft], resolvedSubjId, 'SMKS');
      setCheckBusy(false);
      const item = checkRes.items[0];
      if (!item) return;

      if (item.status === 'SOAL BARU') {
        await ensureSmksSubjectDocExists(resolvedSubjId);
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

        const updatedItem: QuestionCheckItem = {
          ...item,
          saved: saveRes.saved,
          savedId: saveRes.docId,
        };
        setCheckItems([updatedItem]);
        setCheckSummary({ ...checkRes.summary, tersimpan: saveRes.saved ? 1 : 0 });

        if (saveRes.saved) {
          void onNotifyQuestionInput({
            unit: 'SMKS',
            kelas: selectedKelas,
            subject: targetSubjectName,
            actionLabel: editQId ? 'Edit Soal SMKS' : 'Input Soal Baru SMKS',
            count: 1,
            sampleText: text,
          });
          onToast(editQId ? 'Pembaruan soal SMKS disimpan ke Firebase.' : 'Soal baru SMKS lolos pemeriksaan & tersimpan.');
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
    if (effectiveEditDeny) return onDeniedAction(effectiveEditDeny);
    if (saveLockRef.current || item.saved) return;
    saveLockRef.current = true;
    setSavingQ(true);
    try {
      await ensureSmksSubjectDocExists(resolvedSubjId);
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
          activeSubjectObj?.subject ||
          subjectOptions.find((x) => x.id === resolvedSubjId)?.name ||
          resolvedSubjId;
        void onNotifyQuestionInput({
          unit: 'SMKS',
          kelas: selectedKelas,
          subject: targetSubjectName,
          actionLabel: 'Simpan Variasi Soal SMKS',
          count: 1,
          sampleText: item.draft.text,
        });
        onToast('Variasi soal SMKS berhasil disimpan ke Firebase.');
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
      const targetSubjectName =
        activeSubjectObj?.subject ||
        subjectOptions.find((x) => x.id === resolvedSubjId)?.name ||
        '';
      const res = await parseSpreadsheetImport(file, {
        mediaByFilename: buildMediaFilenameMap(mediaList),
        targetKelas: selectedKelas,
        targetSubject: targetSubjectName,
      });
      setExcelFileName(file.name);
      setExcelParsedQs(res.questions);
      setExcelErrors(res.errors);
      setExcelWarnings(res.warnings);
      return res;
    },
    [activeSubjectObj, subjectOptions, resolvedSubjId, selectedKelas]
  );

  const handleExcelFile = async (f: File) => {
    excelLastFileRef.current = f;
    try {
      const res = await parseExcelFileWithMedia(f, mediaLibrary);
      if (!res.questions.length && !res.errors.length) {
        onToast('Tidak ada soal valid yang terbaca dari file tersebut.', true);
        return;
      }
      if (res.errors.length > 0) {
        onToast(
          `${res.questions.length} soal valid terbaca, namun terdapat ${res.errors.length} baris bermasalah.`,
          true
        );
      } else {
        onToast(`${res.questions.length} soal siap diperiksa & disimpan ke Firebase.`);
      }
    } catch (err) {
      onToast(`Gagal membaca Excel/CSV: ${err instanceof Error ? err.message : String(err)}`, true);
    }
  };

  const handleRematchMedia = async () => {
    const fresh = await listUnitMedia('SMKS');
    setMediaLibrary(fresh);
    if (excelLastFileRef.current) {
      const res = await parseExcelFileWithMedia(excelLastFileRef.current, fresh);
      onToast(
        `Pencocokan ulang selesai: ${res.questions.length} soal valid, ${res.warnings.length} peringatan.`
      );
    }
  };

  const handleSaveExcel = async () => {
    if (effectiveEditDeny) return onDeniedAction(effectiveEditDeny);
    if (excelDisabledBySa) {
      return onDeniedAction('Fitur Impor Excel/CSV sedang dinonaktifkan sementara oleh Super Admin');
    }
    if (!excelParsedQs.length || saveLockRef.current) return;
    if (excelMode === 'replace' && !canDel) {
      return onDeniedAction('Admin SMKS khusus menambah/mengedit soal; ganti semua soal hanya oleh Super Admin');
    }
    if (!resolvedSubjId) {
      onToast('Pilih mata pelajaran terlebih dahulu.', true);
      return;
    }

    const toDrafts = (list: ParsedExcelQuestion[], targetSubjectName: string): QuestionDraftInput[] =>
      list.map((q, idx) => ({
        externalId: q.externalId,
        subjectId: resolvedSubjId,
        unit: 'SMKS',
        subjectName: targetSubjectName,
        kelas: selectedKelas,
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
        await ensureSmksSubjectDocExists(resolvedSubjId);
        const targetSubjectName =
          activeSubjectObj?.subject ||
          subjectOptions.find((x) => x.id === resolvedSubjId)?.name ||
          resolvedSubjId;
        const limit = Math.max(0, 500 - curQs.length);
        const drafts = toDrafts(excelParsedQs.slice(0, limit), targetSubjectName);

        const checkRes = await checkQuestionsAgainstFirebase(drafts, resolvedSubjId, 'SMKS');
        setCheckBusy(false);

        const startOrder = curQs.length ? Math.max(...curQs.map((q) => q.order || 0)) + 1 : 0;
        const batchRes = await saveCheckedBatchAtomically({
          items: checkRes.items,
          subjectId: resolvedSubjId,
          actorId,
          startOrder,
        });

        setCheckItems(batchRes.updatedItems);
        setCheckSummary({ ...checkRes.summary, tersimpan: batchRes.savedCount });

        if (batchRes.savedCount > 0) {
          void onNotifyQuestionInput({
            unit: 'SMKS',
            kelas: selectedKelas,
            subject: targetSubjectName,
            actionLabel: 'Impor Excel Soal SMKS',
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

    const executeReplace = async () => {
      saveLockRef.current = true;
      setImportingExcel(true);
      try {
        await ensureSmksSubjectDocExists(resolvedSubjId);
        const targetSubjectName =
          activeSubjectObj?.subject ||
          subjectOptions.find((x) => x.id === resolvedSubjId)?.name ||
          resolvedSubjId;
        const drafts = toDrafts(excelParsedQs.slice(0, 500), targetSubjectName);
        const intraCheck = await checkQuestionsAgainstBank(drafts, [], 'SMKS');
        const uniqueItems = intraCheck.items.filter(
          (it) => it.status === 'SOAL BARU' || it.status === 'SOAL MIRIP'
        );

        if (allQs.length) {
          await commitOpsChunked(
            allQs.map((q) => (b) => b.delete(doc(db, 'subjects', resolvedSubjId, 'questions', q.id)))
          );
        }
        const hashes = await Promise.all(
          uniqueItems.map((it) => computeQuestionHash({ ...it.draft, unit: 'SMKS' }))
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
        setCheckSummary({
          ...intraCheck.summary,
          tersimpan: uniqueItems.length,
        });
        void onNotifyQuestionInput({
          unit: 'SMKS',
          kelas: selectedKelas,
          subject: targetSubjectName,
          actionLabel: 'Impor & Ganti Massal Soal SMKS',
          count: uniqueItems.length,
          sampleText: uniqueItems[0]?.draft.text,
        });
        setExcelParsedQs([]);
        setExcelErrors([]);
        setExcelWarnings([]);
        setExcelFileName('');
        excelLastFileRef.current = null;
        onToast(`${uniqueItems.length} soal unik berhasil mengganti bank soal SMKS.`);
      } catch (err) {
        handleFirestoreError(err, OperationType.WRITE, `subjects/${resolvedSubjId}/questions`, false);
        onToast(`Gagal mengimpor soal: ${err instanceof Error ? err.message : String(err)}`, true);
      } finally {
        setImportingExcel(false);
        saveLockRef.current = false;
      }
    };

    if (excelMode === 'replace' && curQs.length) {
      onOpenConfirm(
        'Ganti Semua Soal SMKS?',
        `${curQs.length} soal lama akan diganti dengan soal baru hasil deduplikasi.`,
        'Ganti Soal',
        executeReplace
      );
    } else {
      await executeAppendWithCheck();
    }
  };

  const handleSaveBatchApproved = async (approvedIndices: Set<number>) => {
    if (effectiveEditDeny) return onDeniedAction(effectiveEditDeny);
    if (!checkItems || !resolvedSubjId || saveLockRef.current) return;
    saveLockRef.current = true;
    setSavingQ(true);
    try {
      await ensureSmksSubjectDocExists(resolvedSubjId);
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
          activeSubjectObj?.subject ||
          subjectOptions.find((x) => x.id === resolvedSubjId)?.name ||
          resolvedSubjId;
        void onNotifyQuestionInput({
          unit: 'SMKS',
          kelas: selectedKelas,
          subject: targetSubjectName,
          actionLabel: 'Simpan Variasi Soal SMKS',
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

  const optLabels = useFiveOpts ? ['A', 'B', 'C', 'D', 'E'] : ['A', 'B', 'C', 'D'];

  return (
    <div className="space-y-4">
      {/* Banner Identitas Admin SMKS */}
      <div className="bg-white border border-slate-200 rounded-2xl p-4 sm:p-5 flex flex-wrap items-center justify-between gap-4 shadow-sm">
        <div className="flex items-center gap-3 min-w-0">
          <YayasanLogo className="w-11 h-11" />
          <UnitLogo unit="SMKS" className="w-11 h-11" />
          <div className="min-w-0">
            <div className="text-[11px] font-extrabold tracking-wider uppercase text-teal-700">
              Admin SMKS · Khusus Input &amp; Pengelolaan Bank Soal
            </div>
            <h2 className="text-base sm:text-lg font-extrabold text-slate-900 truncate">
              {UNITS.SMKS.name}
            </h2>
            <p className="text-xs text-slate-500 mt-0.5">
              Menginput, mengedit, dan mengimpor butir soal Kelas X, XI, dan XII SMKS dengan pemeriksaan duplikat Firebase.
            </p>
          </div>
        </div>

        <div className="flex flex-wrap items-center gap-2.5 shrink-0">
          <div className="px-3 py-2 rounded-xl bg-slate-50 border border-slate-200 text-center">
            <div className="text-[10px] font-bold uppercase text-slate-500">Mapel Terdata</div>
            <div className="font-mono text-sm font-extrabold text-slate-900">{smksTotalSubjects}</div>
          </div>
          <div className="px-3 py-2 rounded-xl bg-teal-50 border border-teal-200 text-center">
            <div className="text-[10px] font-bold uppercase text-teal-800">Total Soal SMKS</div>
            <div className="font-mono text-sm font-extrabold text-teal-900">{smksTotalQuestions}</div>
          </div>
        </div>
      </div>

      {/* Status Akses Role */}
      <div
        className={`rounded-2xl p-3.5 text-xs border ${
          unitOk
            ? 'bg-emerald-50 border-emerald-200 text-emerald-950'
            : 'bg-amber-50 border-amber-200 text-amber-950'
        }`}
      >
        {unitOk ? (
          <>
            <strong>Akses Input Soal Aktif ({curRole.shortLabel}):</strong> Anda terotorisasi untuk menambah,
            mengedit, dan mengimpor soal <strong>SMKS GIAT BANGUN NEGERI</strong>.{' '}
            {!isRealSuperAdmin && 'Penghapusan permanen ujian/hasil tetap dikelola oleh Super Admin.'}
          </>
        ) : (
          <>
            <strong>Mode Pratinjau Baca-Saja:</strong> Klik tombol <strong>Login Google</strong> dengan akun{' '}
            <strong>Admin SMKS</strong> yang telah didaftarkan oleh Super Admin (Bapak Ilham) untuk mulai menginput soal.
          </>
        )}
      </div>

      {/* Pilih Kelas & Mapel SMKS */}
      <div className="bg-white border border-slate-200 rounded-2xl p-4 space-y-3 shadow-sm">
        <div className="flex flex-wrap items-center justify-between gap-2">
          <h3 className="text-sm font-extrabold text-slate-900">
            1. Pilih Kelas &amp; Mata Pelajaran SMKS
          </h3>
          <span className="font-mono text-xs font-bold text-teal-800 bg-teal-50 border border-teal-200 px-2.5 py-1 rounded-lg">
            {curQs.length} soal aktif pada mapel ini
          </span>
        </div>

        <div className="grid grid-cols-1 sm:grid-cols-2 lg:grid-cols-12 gap-2.5 items-end">
          <div className="lg:col-span-2">
            <label className="block text-xs font-semibold text-slate-700 mb-1">Kelas SMKS</label>
            <select
              value={selectedKelas}
              onChange={(e) => setSelectedKelas(e.target.value)}
              className="w-full px-3 py-2 border border-slate-200 rounded-lg text-sm bg-white font-semibold"
            >
              {SMKS_CLASSES.map((k) => (
                <option key={k} value={k}>
                  Kelas {k}
                </option>
              ))}
            </select>
          </div>
          <div className="lg:col-span-4">
            <label className="block text-xs font-semibold text-slate-700 mb-1">Mata Pelajaran</label>
            <select
              value={resolvedSubjId}
              onChange={(e) => setSelectedSubjId(e.target.value)}
              className="w-full px-3 py-2 border border-slate-200 rounded-lg text-sm bg-white"
            >
              {subjectOptions.map((opt) => (
                <option key={opt.id} value={opt.id}>
                  {opt.name} ({opt.count} soal)
                </option>
              ))}
            </select>
          </div>
          <div className="lg:col-span-3">
            <label className="block text-xs font-semibold text-slate-700 mb-1">Guru Pengampu</label>
            <input
              type="text"
              maxLength={120}
              value={cfgGuru}
              onChange={(e) => setCfgGuru(e.target.value)}
              placeholder="Nama Guru Mapel SMKS"
              className="w-full px-3 py-2 border border-slate-200 rounded-lg text-sm"
            />
          </div>
          <div className="lg:col-span-1">
            <label className="block text-xs font-semibold text-slate-700 mb-1">Durasi</label>
            <input
              type="number"
              min={1}
              max={360}
              value={cfgDurasi}
              onChange={(e) => setCfgDurasi(Number(e.target.value))}
              className="w-full px-2.5 py-2 border border-slate-200 rounded-lg text-sm"
            />
          </div>
          <div className="lg:col-span-2">
            <button
              type="button"
              onClick={() => void handleSaveSubjectCfg()}
              className={`w-full px-3 py-2 rounded-lg text-xs font-bold bg-teal-700 text-white hover:bg-teal-800 cursor-pointer h-[38px] ${
                effectiveEditDeny ? 'role-locked' : ''
              }`}
            >
              Simpan Info Mapel
            </button>
          </div>
        </div>

        <div className="flex flex-wrap items-center gap-4 pt-1 text-xs">
          <div className="inline-flex items-center gap-1.5">
            <label className="font-semibold text-slate-700">KKM:</label>
            <input
              type="number"
              min={0}
              max={100}
              value={cfgKkm}
              onChange={(e) => setCfgKkm(Number(e.target.value))}
              className="w-16 px-2 py-1 border border-slate-200 rounded-md text-xs font-mono"
            />
          </div>
          <label className="inline-flex items-center gap-2 font-semibold text-slate-700 cursor-pointer">
            <input
              type="checkbox"
              checked={cfgAcakSoal}
              onChange={(e) => setCfgAcakSoal(e.target.checked)}
            />
            Acak Urutan Soal
          </label>
          <label className="inline-flex items-center gap-2 font-semibold text-slate-700 cursor-pointer">
            <input
              type="checkbox"
              checked={cfgAcakJawab}
              onChange={(e) => setCfgAcakJawab(e.target.checked)}
            />
            Acak Pilihan Jawaban
          </label>
        </div>

        <details className="pt-2 border-t border-slate-200">
          <summary className="text-xs font-bold text-slate-700 cursor-pointer hover:text-teal-700">
            + Tambah Mata Pelajaran SMKS Baru (jika belum ada di daftar)
          </summary>
          <div className="grid grid-cols-1 sm:grid-cols-2 lg:grid-cols-12 gap-2.5 items-end mt-2.5">
            <div className="lg:col-span-2">
              <label className="block text-xs font-semibold text-slate-700 mb-1">Kelas</label>
              <select
                value={newKelas}
                onChange={(e) => setNewKelas(e.target.value)}
                className="w-full px-3 py-2 border border-slate-200 rounded-lg text-sm bg-white"
              >
                {SMKS_CLASSES.map((k) => (
                  <option key={k} value={k}>
                    Kelas {k}
                  </option>
                ))}
              </select>
            </div>
            <div className="lg:col-span-4">
              <label className="block text-xs font-semibold text-slate-700 mb-1">Nama Mapel Baru</label>
              <input
                type="text"
                maxLength={140}
                value={newSubjectName}
                onChange={(e) => setNewSubjectName(e.target.value)}
                placeholder="Contoh: Desain Grafis Percetakan"
                className="w-full px-3 py-2 border border-slate-200 rounded-lg text-sm"
              />
            </div>
            <div className="lg:col-span-3">
              <label className="block text-xs font-semibold text-slate-700 mb-1">Guru Pengampu</label>
              <input
                type="text"
                maxLength={120}
                value={newTeacherName}
                onChange={(e) => setNewTeacherName(e.target.value)}
                placeholder="Opsional"
                className="w-full px-3 py-2 border border-slate-200 rounded-lg text-sm"
              />
            </div>
            <div className="lg:col-span-1">
              <label className="block text-xs font-semibold text-slate-700 mb-1">Menit</label>
              <input
                type="number"
                min={1}
                max={360}
                value={newDuration}
                onChange={(e) => setNewDuration(Number(e.target.value))}
                className="w-full px-2 py-2 border border-slate-200 rounded-lg text-sm"
              />
            </div>
            <div className="lg:col-span-1">
              <label className="block text-xs font-semibold text-slate-700 mb-1">KKM</label>
              <input
                type="number"
                min={0}
                max={100}
                value={newKkm}
                onChange={(e) => setNewKkm(Number(e.target.value))}
                className="w-full px-2 py-2 border border-slate-200 rounded-lg text-sm"
              />
            </div>
            <div className="lg:col-span-1">
              <button
                type="button"
                onClick={() => void handleAddSmksSubject()}
                className={`w-full px-3 py-2 rounded-lg text-xs font-bold bg-indigo-700 text-white hover:bg-indigo-800 cursor-pointer h-[38px] ${
                  unitDeny ? 'role-locked' : ''
                }`}
              >
                + Tambah
              </button>
            </div>
          </div>
        </details>
      </div>

      {/* Form Input / Edit Soal */}
      <UnifiedQuestionForm
        unit="SMKS"
        sectionLabel={editQId ? '2. Edit Butir Soal SMKS' : '2. Input Soal Baru SMKS'}
        targetLabel={`Kelas ${selectedKelas} · ${subjectOptions.find((x) => x.id === resolvedSubjId)?.name || '-'}`}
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
        effectiveEditDeny={effectiveEditDeny}
        onSave={handleSaveQuestion}
        onCancelEdit={resetQForm}
        onToast={onToast}
      />

      {/* Impor Soal Excel / CSV */}
      <UnifiedExcelImportCard
        unit="SMKS"
        sectionLabel="3. Impor Massal Soal dari Template Excel Terpadu (.xlsx / .csv)"
        effectiveEditDeny={effectiveEditDeny}
        excelDisabledBySa={excelDisabledBySa}
        canDel={canDel}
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
          setExcelParsedQs((prev) => prev.map((row, ri) => (ri === idx ? { ...row, ...patch } : row)))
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

      {/* Panel Pemeriksaan Duplikat & Pembersihan Aman */}
      <QuestionCheckPanel
        unit="SMKS"
        actorId={actorId}
        canManage={unitOk}
        denyReason={unitDeny}
        activeSubject={activeSubjectObj}
        unitSubjects={smksSubjects}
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

      {/* Daftar Butir Soal Tersimpan */}
      <div className="bg-white border border-slate-200 rounded-2xl p-4 space-y-3 shadow-sm">
        <div className="flex flex-wrap items-center justify-between gap-2">
          <h3 className="text-sm font-extrabold text-slate-900">
            4. Daftar Soal Tersimpan ({curQs.length} butir)
          </h3>
          <input
            type="search"
            value={searchQ}
            onChange={(e) => setSearchQ(e.target.value)}
            placeholder="Cari kata pada soal..."
            className="px-3 py-1.5 border border-slate-200 rounded-lg text-xs w-full sm:w-64"
          />
        </div>

        {loadingQs ? (
          <p className="text-xs text-slate-500 py-3">Memuat daftar soal SMKS...</p>
        ) : !filteredQuestions.length ? (
          <p className="text-xs text-slate-500 py-3">
            {curQs.length
              ? 'Tidak ada soal yang cocok dengan kata pencarian.'
              : 'Belum ada soal untuk mata pelajaran SMKS ini. Gunakan form di atas atau impor Excel.'}
          </p>
        ) : (
          <div className="divide-y divide-slate-200">
            {filteredQuestions.map((q, idx) => {
              const qt = q.questionType || 'pg';
              return (
                <div key={q.id} className="py-3 space-y-1.5">
                  <div className="flex items-start justify-between gap-3">
                    <div className="min-w-0 flex-1 space-y-1.5">
                      <div className="text-sm font-bold text-slate-900 break-words flex flex-wrap items-center gap-1.5">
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
                          title="Klik untuk memperbesar gambar soal"
                        >
                          <img
                            src={q.questionImageUrl}
                            alt={`Gambar soal ${idx + 1}`}
                            referrerPolicy="no-referrer"
                            className="max-h-28 w-auto object-contain rounded"
                          />
                        </button>
                      )}
                      <div className="flex flex-wrap gap-x-4 gap-y-1.5 mt-1 text-xs text-slate-600">
                        {q.options.map((opt, oi) => {
                          const badge = formatOptionAnswerBadge(q, oi);
                          const opImg = q.optionImages?.[oi];
                          return (
                            <div
                              key={oi}
                              className={`inline-flex items-center gap-1.5 ${
                                badge.selected ? 'font-bold text-emerald-700' : ''
                              }`}
                            >
                              <span>
                                {OPT_KEYS[oi]}. {opt || (opImg ? '(Gambar)' : '')}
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
                                    className="h-9 w-12 object-contain"
                                  />
                                </button>
                              )}
                            </div>
                          );
                        })}
                      </div>
                      {q.explanation && (
                        <div className="mt-1 text-[11px] text-slate-500 italic">
                          Pembahasan: {q.explanation}
                        </div>
                      )}
                    </div>
                    <div className="flex flex-wrap items-center gap-1.5 shrink-0">
                      <button
                        type="button"
                        onClick={() =>
                          guardAction(effectiveEditDeny, () => {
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
                            window.scrollTo({ top: 0, behavior: 'smooth' });
                          })
                        }
                        className={`px-2.5 py-1 rounded-md text-[11px] font-bold bg-slate-100 border border-slate-200 text-slate-800 hover:bg-slate-200 cursor-pointer ${
                          effectiveEditDeny ? 'role-locked' : ''
                        }`}
                      >
                        Edit
                      </button>
                      {canDel && (
                        <button
                          type="button"
                          onClick={() =>
                            guardAction(effectiveEditDeny, () =>
                              onOpenConfirm(
                                'Hapus Butir Soal?',
                                `Soal #${idx + 1} akan dihapus permanen dari bank soal.`,
                                'Hapus Soal',
                                async () => {
                                  const b = writeBatch(db);
                                  b.delete(doc(db, 'subjects', resolvedSubjId, 'questions', q.id));
                                  b.update(doc(db, 'subjects', resolvedSubjId), {
                                    questionCount: Math.max(0, curQs.length - 1),
                                    updatedBy: actorId,
                                    updatedAt: serverTimestamp(),
                                  });
                                  await b.commit();
                                  if (editQId === q.id) resetQForm();
                                  onToast('Butir soal dihapus.');
                                }
                              )
                            )
                          }
                          className={`px-2.5 py-1 rounded-md text-[11px] font-bold bg-red-100 border border-red-200 text-red-900 hover:bg-red-200 cursor-pointer ${
                            effectiveEditDeny ? 'role-locked' : ''
                          }`}
                        >
                          Hapus
                        </button>
                      )}
                    </div>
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
  );
};
