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
} from 'firebase/firestore';
import { db, handleFirestoreError, OperationType } from '../firebase';
import {
  buildPerm,
  clampInt,
  clampStr,
  fmtTime,
  gradeFromBank,
  isPracticeEffectivelyLocked,
  isQuestionAnswerCorrect,
  isResetDisabledWindow,
  isUnitLockedByAdmin,
  keyOf,
  OPT_KEYS,
  safeGetStorage,
  safeRemoveStorage,
  safeSetStorage,
  UNITS,
  type ExamSession,
  type ExamSettings,
  type Question,
  type QuestionType,
  type Subject,
  type UnitCode,
} from '../types';
import { ZoomIn } from 'lucide-react';
import { ImageZoomModal } from './MediaManager';
import { UnitLogo, YayasanLogo } from './UnitLogos';

interface PortalSiswaProps {
  subjects: Subject[];
  subjectsLoaded: boolean;
  examSettings: ExamSettings | null;
  studentDeviceId: string;
  isActivePortal: boolean;
  onExamModeChange: (inExam: boolean) => void;
  onToast: (msg: string, isErr?: boolean) => void;
}

type SiswaView = 'reg' | 'exam' | 'result';

function getStoredSessionIds(): string[] {
  try {
    const raw = safeGetStorage('tka_student_session_ids');
    if (!raw) return [];
    const parsed = JSON.parse(raw);
    return Array.isArray(parsed) ? parsed.filter((x): x is string => typeof x === 'string') : [];
  } catch {
    return [];
  }
}

function addStoredSessionId(sid: string): void {
  const existing = getStoredSessionIds();
  if (!existing.includes(sid)) {
    const next = [sid, ...existing].slice(0, 20);
    safeSetStorage('tka_student_session_ids', JSON.stringify(next));
  }
}

export const PortalSiswa: React.FC<PortalSiswaProps> = ({
  subjects,
  subjectsLoaded,
  examSettings,
  studentDeviceId,
  isActivePortal,
  onExamModeChange,
  onToast,
}) => {
  const [unit, setUnit] = useState<UnitCode>(() => {
    const su = safeGetStorage('tka_student_unit') as UnitCode;
    return su && UNITS[su] ? su : 'SMKS';
  });
  const [nama, setNama] = useState(() => safeGetStorage('tka_student_name'));
  const [kelas, setKelas] = useState(() => safeGetStorage('tka_student_kelas'));

  const [view, setView] = useState<SiswaView>('reg');
  const [mySessionsMap, setMySessionsMap] = useState<Record<string, ExamSession>>({});
  const [curSubj, setCurSubj] = useState<Subject | null>(null);
  const [curQs, setCurQs] = useState<Question[]>([]);
  const [me, setMe] = useState<ExamSession | null>(null);
  const [curIdx, setCurIdx] = useState(0);
  const [remainingSec, setRemainingSec] = useState(0);
  const [confirmOpen, setConfirmOpen] = useState(false);
  const [emptySubmitMsg, setEmptySubmitMsg] = useState(false);
  const [lockModal, setLockModal] = useState<{ open: boolean; reason: string; count: number; maxV: number }>({
    open: false,
    reason: '',
    count: 0,
    maxV: 5,
  });
  const [isFs, setIsFs] = useState(false);
  const [fsBlocked, setFsBlocked] = useState(false);
  const [zoomImg, setZoomImg] = useState<{ src: string; caption: string } | null>(null);

  const meRef = useRef<ExamSession | null>(null);
  const curQsRef = useRef<Question[]>([]);
  const curSubjRef = useRef<Subject | null>(null);
  const examSettingsRef = useRef<ExamSettings | null>(examSettings);
  const isSubmittingRef = useRef(false);
  const exitingRef = useRef(false);
  const wasFsRef = useRef(false);
  const fsBlockedRef = useRef(false);
  const examEnteredAtRef = useRef(0);
  const lastViolAtRef = useRef(0);
  const lastWarnAtRef = useRef(0);
  const lastExtraMinRef = useRef(0);
  const lastForcedAtRef = useRef(0);
  const restoreAttemptedRef = useRef(false);

  meRef.current = me;
  curQsRef.current = curQs;
  curSubjRef.current = curSubj;
  examSettingsRef.current = examSettings;

  const classKeys = Object.keys(UNITS[unit]?.classes || {});
  const resolvedKelas = classKeys.includes(kelas) ? kelas : '';

  useEffect(() => {
    onExamModeChange(view === 'exam' && isActivePortal);
  }, [view, isActivePortal, onExamModeChange]);

  const isEbEnabled = useCallback(
    (uOvr?: UnitCode) => {
      const u = uOvr || meRef.current?.unit || unit || 'SMKS';
      if (examSettings?.unitExamBrowser?.[u] !== undefined) {
        return examSettings.unitExamBrowser[u] !== false;
      }
      return !examSettings || examSettings.examBrowserMode !== false;
    },
    [examSettings, unit]
  );

  const maxViol = clampInt(examSettings?.maxViolations ?? 5, 0, 20);

  const checkFsElement = () => {
    const docAny = document as Document & {
      webkitFullscreenElement?: Element;
      mozFullScreenElement?: Element;
      msFullscreenElement?: Element;
    };
    return Boolean(
      docAny.fullscreenElement ||
        docAny.webkitFullscreenElement ||
        docAny.mozFullScreenElement ||
        docAny.msFullscreenElement
    );
  };

  const enterFullscreen = useCallback(async () => {
    const el = document.documentElement as HTMLElement & {
      webkitRequestFullscreen?: () => Promise<void> | void;
      mozRequestFullScreen?: () => Promise<void> | void;
      msRequestFullscreen?: () => Promise<void> | void;
    };
    const fsSupported = Boolean(
      el.requestFullscreen || el.webkitRequestFullscreen || el.mozRequestFullScreen || el.msRequestFullscreen
    );
    if (!fsSupported) {
      fsBlockedRef.current = true;
      setFsBlocked(true);
      setIsFs(false);
      return false;
    }
    try {
      if (!checkFsElement()) {
        if (el.requestFullscreen) {
          try {
            await el.requestFullscreen({ navigationUI: 'hide' });
          } catch {
            await el.requestFullscreen();
          }
        } else if (el.webkitRequestFullscreen) {
          await el.webkitRequestFullscreen();
        } else if (el.mozRequestFullScreen) {
          await el.mozRequestFullScreen();
        } else if (el.msRequestFullscreen) {
          await el.msRequestFullscreen();
        }
      }
      const active = checkFsElement();
      if (active) {
        fsBlockedRef.current = false;
        wasFsRef.current = true;
        setFsBlocked(false);
        setIsFs(true);
      }
      return active;
    } catch {
      fsBlockedRef.current = true;
      setFsBlocked(true);
      setIsFs(false);
      return false;
    }
  }, []);

  const exitFullscreen = useCallback(() => {
    exitingRef.current = true;
    setLockModal((prev) => ({ ...prev, open: false }));
    try {
      const docAny = document as Document & {
        webkitExitFullscreen?: () => Promise<void> | void;
        mozCancelFullScreen?: () => Promise<void> | void;
        msExitFullscreen?: () => Promise<void> | void;
      };
      if (checkFsElement()) {
        if (docAny.exitFullscreen) void docAny.exitFullscreen().catch(() => {});
        else if (docAny.webkitExitFullscreen) void docAny.webkitExitFullscreen();
        else if (docAny.mozCancelFullScreen) void docAny.mozCancelFullScreen();
        else if (docAny.msExitFullscreen) void docAny.msExitFullscreen();
      }
    } catch {
      // Ignore
    }
    setIsFs(false);
  }, []);

  const clearSavedSession = (sid?: string) => {
    safeRemoveStorage('tka_active_session_id');
    safeRemoveStorage('tka_active_exam_idx');
    if (sid) safeRemoveStorage(`tka_exam_idx_${sid}`);
  };

  const syncProgress = useCallback((sess: ExamSession) => {
    if (sess.status !== 'ongoing') return;
    updateDoc(doc(db, 'sessions', sess.id), {
      answers: sess.answers,
      doubts: sess.doubts,
      lastSeen: Math.round(Date.now()),
      endTime: Math.round(sess.endTime),
      extraMin: clampInt(sess.extraMin || 0, 0, 300),
      updatedAt: serverTimestamp(),
    }).catch(() => {});
  }, []);

  const submitExam = useCallback(
    async (isTimeout: boolean, autoSubmit: boolean) => {
      const s = meRef.current;
      const qs = curQsRef.current;
      if (!s || s.status !== 'ongoing' || isSubmittingRef.current) return;
      isSubmittingRef.current = true;
      const { correct, wrong, total, score } = gradeFromBank(qs, s.answers, examSettingsRef.current);
      const submittedAt = Math.round(Date.now());
      const usedSec = clampInt(Math.round((submittedAt - s.startedAt) / 1000), 0, 86400);
      const status = isTimeout ? 'timeout' : 'submitted';
      try {
        await updateDoc(doc(db, 'sessions', s.id), {
          answers: s.answers,
          doubts: s.doubts,
          status,
          submittedAt,
          lastSeen: submittedAt,
          score,
          correct: clampInt(correct, 0, 500),
          wrong: clampInt(wrong, 0, 500),
          total,
          usedSec,
          autoSubmit: Boolean(autoSubmit),
          updatedAt: serverTimestamp(),
        });
      } catch (err) {
        handleFirestoreError(err, OperationType.UPDATE, `sessions/${s.id}`, false);
      }
      isSubmittingRef.current = false;
      exitFullscreen();
      clearSavedSession(s.id);
      const finished: ExamSession = { ...s, status, score, correct, wrong, total, usedSec, submittedAt };
      setMe(finished);
      setView('result');
      onToast('Jawaban berhasil dikumpulkan.');
    },
    [exitFullscreen, onToast]
  );

  // Subscribe to student's known session IDs via document get (no collection list needed!)
  useEffect(() => {
    const ids = getStoredSessionIds();
    const activeSid = safeGetStorage('tka_active_session_id');
    if (activeSid && !ids.includes(activeSid)) ids.unshift(activeSid);
    if (!ids.length) return;

    const unsubs = ids.map((sid) =>
      onSnapshot(
        doc(db, 'sessions', sid),
        (snap) => {
          if (!snap.exists()) return;
          const remote = { id: snap.id, ...(snap.data() as Omit<ExamSession, 'id'>) };
          setMySessionsMap((prev) => ({ ...prev, [sid]: remote }));
          if (meRef.current?.id === sid && meRef.current.status === 'ongoing' && remote.status !== 'ongoing' && !isSubmittingRef.current) {
            exitFullscreen();
            clearSavedSession(sid);
            setMe(remote);
            setView('result');
            onToast('Ujian diselesaikan / diterima pengawas.');
          }
        },
        () => {
          // Ignore missing/inaccessible stale session IDs
        }
      )
    );
    return () => unsubs.forEach((u) => u());
  }, [exitFullscreen, onToast, me?.id]);

  // Subscribe to questions for active curSubj
  useEffect(() => {
    if (!curSubj?.id) {
      setCurQs([]);
      return;
    }
    const unsub = onSnapshot(
      query(
        collection(db, 'subjects', curSubj.id, 'questions'),
        where('subjectId', '==', curSubj.id)
      ),
      (snap) => {
        setCurQs(
          snap.docs
            .map((d) => ({ id: d.id, ...(d.data() as Omit<Question, 'id'>) }))
            .filter((q) => !q.archived)
            .sort((a, b) => (a.order ?? 0) - (b.order ?? 0))
        );
      },
      (err) => {
        handleFirestoreError(err, OperationType.LIST, `subjects/${curSubj.id}/questions`, false);
      }
    );
    return () => unsub();
  }, [curSubj?.id]);

  // Countdown & Heartbeat
  useEffect(() => {
    if (view !== 'exam' || !me || me.status !== 'ongoing') return;
    const tick = () => {
      const s = meRef.current;
      if (!s || s.status !== 'ongoing') return;
      const rem = Math.max(0, Math.floor((s.endTime - Date.now()) / 1000));
      setRemainingSec(rem);
      if (rem <= 0) void submitExam(true, false);
    };
    tick();
    const tid = window.setInterval(tick, 1000);
    const hbid = window.setInterval(() => {
      if (meRef.current) syncProgress(meRef.current);
    }, 12000);
    return () => {
      clearInterval(tid);
      clearInterval(hbid);
    };
  }, [view, me?.id, me?.status, submitExam, syncProgress]);

  // React to teacher real-time controls (extraMin, forced submit, close, unitLock)
  useEffect(() => {
    const s = meRef.current;
    const subj = curSubjRef.current;
    if (view !== 'exam' || !s || s.status !== 'ongoing' || !subj) return;
    if (isUnitLockedByAdmin(s.unit || 'SMKS', examSettings)) {
      onToast('Unit dikunci oleh Super Admin.', true);
      void submitExam(false, true);
      return;
    }
    const latest = subjects.find((x) => x.id === subj.id);
    if (!latest) return;
    setCurSubj(latest);
    if (s.practice) {
      if (isPracticeEffectivelyLocked(latest, s.unit, examSettings)) {
        onToast('Latihan dikunci.', true);
        void submitExam(false, true);
      }
      return;
    }
    if ((latest.extraMin || 0) > lastExtraMinRef.current) {
      const diff = latest.extraMin - lastExtraMinRef.current;
      lastExtraMinRef.current = latest.extraMin;
      const updated = { ...s, endTime: Math.round(s.endTime + diff * 60000), extraMin: latest.extraMin };
      setMe(updated);
      syncProgress(updated);
      onToast(`Pengawas menambah +${diff} menit.`);
    }
    if (latest.forced && (latest.forcedAt || 0) > lastForcedAtRef.current && latest.forcedAt >= s.startedAt) {
      lastForcedAtRef.current = latest.forcedAt;
      void submitExam(false, true);
      return;
    }
    if (!latest.open) {
      void submitExam(false, true);
    }
  }, [subjects, examSettings, view, submitExam, syncProgress, onToast]);

  const startExam = useCallback(
    async (subj: Subject, practice: boolean, resumable?: ExamSession) => {
      if (examSettings?.disabledFeatures?.studentPortal) {
        onToast('Portal Siswa sedang dinonaktifkan sementara oleh Super Admin.', true);
        return;
      }
      const u = subj.unit || unit || 'SMKS';
      if (isUnitLockedByAdmin(u, examSettings)) {
        onToast('Portal unit dikunci oleh Super Admin.', true);
        return;
      }
      const cleanNama = clampStr(nama, 120);
      if (!cleanNama) {
        onToast('Isi nama lengkap terlebih dahulu.', true);
        return;
      }
      if (practice && isPracticeEffectivelyLocked(subj, u, examSettings)) {
        onToast('Mode latihan sedang dikunci.', true);
        return;
      }
      safeSetStorage('tka_student_unit', u);
      safeSetStorage('tka_student_name', cleanNama);
      safeSetStorage('tka_student_kelas', resolvedKelas || subj.kelas);

      exitingRef.current = false;
      wasFsRef.current = false;
      examEnteredAtRef.current = Date.now();
      if (isEbEnabled(u)) {
        await enterFullscreen();
      }

      try {
        setCurSubj(subj);
        let sessionObj: ExamSession;
        let startIdx = 0;

        if (resumable) {
          sessionObj = resumable;
          const savedPerSess = Number(safeGetStorage(`tka_exam_idx_${resumable.id}`) || '0');
          startIdx = clampInt(savedPerSess, 0, Math.max(0, (resumable.total || 1) - 1));
        } else {
          const now = Math.round(Date.now());
          const baseMs = clampInt((subj.durationMin || 60) * 60000, 60000, 21600000);
          const extra = clampInt(subj.extraMin || 0, 0, 300);
          const id = `${subj.id}__${studentDeviceId}_${now}`
            .replace(/[^a-zA-Z0-9_-]/g, '_')
            .slice(0, 128);
          const payload = {
            unit: u,
            studentUid: studentDeviceId,
            studentName: cleanNama,
            kelas: subj.kelas,
            subjectId: subj.id,
            subject: subj.subject,
            key: subj.key || keyOf(u, subj.kelas, subj.subject),
            teacherName: clampStr(subj.teacherName || '', 120),
            practice: Boolean(practice),
            startedAt: now,
            endTime: Math.round(now + baseMs + extra * 60000),
            baseDurationMs: baseMs,
            extraMin: extra,
            answers: {},
            doubts: {},
            status: 'ongoing' as const,
            lastSeen: now,
            score: -1,
            correct: 0,
            wrong: 0,
            total: clampInt(Math.max(1, subj.questionCount), 1, 500),
            usedSec: 0,
            autoSubmit: false,
            shuffleQuestions: subj.shuffleQuestions !== false,
            shuffleOptions: subj.shuffleOptions !== false,
            violations: 0,
            violationReason: '',
          };
          await setDoc(doc(db, 'sessions', id), {
            ...payload,
            createdAt: serverTimestamp(),
            updatedAt: serverTimestamp(),
          });
          sessionObj = { id, ...payload };
          addStoredSessionId(id);
          setMySessionsMap((prev) => ({ ...prev, [id]: sessionObj }));
        }

        lastExtraMinRef.current = sessionObj.extraMin || 0;
        lastForcedAtRef.current = subj.forcedAt || 0;
        isSubmittingRef.current = false;
        setMe(sessionObj);
        setCurIdx(startIdx);
        setEmptySubmitMsg(false);
        safeSetStorage('tka_active_session_id', sessionObj.id);
        safeSetStorage('tka_active_exam_idx', String(startIdx));
        safeSetStorage(`tka_exam_idx_${sessionObj.id}`, String(startIdx));
        setView('exam');
      } catch (err) {
        handleFirestoreError(err, OperationType.CREATE, 'sessions', false);
        exitFullscreen();
        onToast(`Gagal memulai: ${err instanceof Error ? err.message : String(err)}`, true);
      }
    },
    [unit, examSettings, nama, resolvedKelas, isEbEnabled, enterFullscreen, studentDeviceId, exitFullscreen, onToast]
  );

  // Restore ongoing session on load
  useEffect(() => {
    if (restoreAttemptedRef.current || !subjectsLoaded) return;
    const sid = safeGetStorage('tka_active_session_id');
    if (!sid) {
      restoreAttemptedRef.current = true;
      return;
    }
    const sess = mySessionsMap[sid];
    if (!sess) return;
    restoreAttemptedRef.current = true;
    const subj = subjects.find((s) => s.id === sess.subjectId);
    if (
      sess.status !== 'ongoing' ||
      !subj ||
      isUnitLockedByAdmin(sess.unit || 'SMKS', examSettings) ||
      (sess.practice && isPracticeEffectivelyLocked(subj, sess.unit, examSettings))
    ) {
      clearSavedSession(sid);
      return;
    }
    void startExam(subj, sess.practice, sess);
  }, [subjectsLoaded, mySessionsMap, subjects, examSettings, startExam]);

  // ExamBrowser Guard Listeners
  const isGuardActive = useCallback(() => {
    const s = meRef.current;
    return Boolean(isActivePortal && view === 'exam' && s && s.status === 'ongoing' && isEbEnabled(s.unit));
  }, [isActivePortal, view, isEbEnabled]);

  const recordViolation = useCallback(
    (reason: string) => {
      const s = meRef.current;
      if (!isGuardActive() || !s || isSubmittingRef.current || exitingRef.current) return;
      const now = Math.round(Date.now());
      if (now - examEnteredAtRef.current < 1500 || now - lastViolAtRef.current < 1500) return;
      lastViolAtRef.current = now;
      const nextV = clampInt((s.violations || 0) + 1, 0, 100);
      const cleanReason = clampStr(reason, 200);
      const updated = { ...s, violations: nextV, violationReason: cleanReason };
      setMe(updated);
      updateDoc(doc(db, 'sessions', s.id), {
        violations: nextV,
        violationReason: cleanReason,
        lastSeen: now,
        updatedAt: serverTimestamp(),
      }).catch(() => {});

      if (maxViol > 0 && nextV >= maxViol) {
        onToast(`Batas pelanggaran (${maxViol}x) tercapai. Ujian dikumpulkan otomatis.`, true);
        void submitExam(false, true);
        return;
      }
      setLockModal({ open: true, reason: cleanReason, count: nextV, maxV: maxViol });
    },
    [isGuardActive, maxViol, onToast, submitExam]
  );

  useEffect(() => {
    const onKey = (e: KeyboardEvent) => {
      if (!isGuardActive()) return;
      const k = (e.key || '').toLowerCase();
      const ctrl = e.ctrlKey || e.metaKey;
      if (
        e.key === 'Escape' ||
        /^f([1-9]|1[0-2])$/i.test(e.key) ||
        (ctrl && ['t', 'n', 'w', 'l', 'r', 'p', 's', 'u', 'c', 'v', 'x', 'a', 'tab'].includes(k)) ||
        (e.altKey && ['d', 'tab', 'f4'].includes(k))
      ) {
        e.preventDefault();
        e.stopPropagation();
        if (Date.now() - lastWarnAtRef.current > 1800) {
          lastWarnAtRef.current = Date.now();
          onToast('Pintasan diblokir selama ujian.', true);
        }
      }
    };
    const prevent = (e: Event) => {
      if (isGuardActive()) e.preventDefault();
    };
    const onBeforeUnload = (e: BeforeUnloadEvent) => {
      if (isGuardActive() && !exitingRef.current) {
        e.preventDefault();
        e.returnValue = '';
      }
    };
    const onVisibility = () => {
      if (isGuardActive() && document.hidden) {
        recordViolation('Berpindah tab atau me-minimize browser');
      }
    };
    let blurTimer: number | undefined;
    const onBlur = () => {
      if (!isGuardActive()) return;
      clearTimeout(blurTimer);
      blurTimer = window.setTimeout(() => {
        if (isGuardActive() && !document.hasFocus() && !exitingRef.current) {
          recordViolation('Meninggalkan jendela ujian / aplikasi lain aktif');
        }
      }, 450);
    };
    const onFsChange = () => {
      const a = checkFsElement();
      setIsFs(a);
      if (a) {
        wasFsRef.current = true;
        fsBlockedRef.current = false;
        setFsBlocked(false);
      } else if (isGuardActive() && wasFsRef.current && !exitingRef.current && !fsBlockedRef.current) {
        recordViolation('Keluar dari mode layar penuh ujian');
      }
    };

    window.addEventListener('keydown', onKey, true);
    ['contextmenu', 'copy', 'cut', 'dragstart'].forEach((evt) =>
      document.addEventListener(evt, prevent, true)
    );
    window.addEventListener('beforeunload', onBeforeUnload);
    document.addEventListener('visibilitychange', onVisibility);
    window.addEventListener('blur', onBlur);
    document.addEventListener('fullscreenchange', onFsChange);
    document.addEventListener('webkitfullscreenchange', onFsChange);
    return () => {
      clearTimeout(blurTimer);
      window.removeEventListener('keydown', onKey, true);
      ['contextmenu', 'copy', 'cut', 'dragstart'].forEach((evt) =>
        document.removeEventListener(evt, prevent, true)
      );
      window.removeEventListener('beforeunload', onBeforeUnload);
      document.removeEventListener('visibilitychange', onVisibility);
      window.removeEventListener('blur', onBlur);
      document.removeEventListener('fullscreenchange', onFsChange);
      document.removeEventListener('webkitfullscreenchange', onFsChange);
    };
  }, [isGuardActive, recordViolation, onToast]);

  const displayItems = useMemo(() => {
    if (!curQs.length) return [];
    const mc = curQs
      .map((q, canonicalIdx) => ({ q, canonicalIdx }))
      .filter((x) => Array.isArray(x.q?.options) && x.q.options.length >= 2);
    const sid = me?.id || 'default';
    const qOrd = me?.shuffleQuestions ? buildPerm(mc.length, `${sid}::order`) : mc.map((_, i) => i);
    return qOrd.map((pi) => ({
      question: mc[pi].q,
      canonicalIdx: mc[pi].canonicalIdx,
      optionOrder: me?.shuffleOptions
        ? buildPerm(mc[pi].q.options.length, `${sid}::q::${mc[pi].q.id || mc[pi].canonicalIdx}`)
        : Array.from({ length: mc[pi].q.options.length }, (_, i) => i),
    }));
  }, [curQs, me?.id, me?.shuffleQuestions, me?.shuffleOptions]);

  const mySessionsList = Object.values(mySessionsMap);
  const unitSubjs = useMemo(
    () =>
      resolvedKelas
        ? subjects
            .filter((s) => (s.unit || 'SMKS') === unit && s.kelas === resolvedKelas)
            .sort((a, b) => a.subject.localeCompare(b.subject))
        : [],
    [subjects, unit, resolvedKelas]
  );

  const portalDisabledByAdmin = Boolean(examSettings?.disabledFeatures?.studentPortal);
  const hideScoreByAdmin = Boolean(examSettings?.disabledFeatures?.studentResultScore);
  const unitBlocked = isUnitLockedByAdmin(unit, examSettings);
  const broadcastMsg = clampStr(examSettings?.broadcastMessage, 500);
  const broadcastTgt = examSettings?.broadcastTarget || 'ALL';
  const showBroadcast = Boolean(broadcastMsg && (broadcastTgt === 'ALL' || broadcastTgt === unit));

  const safeIdx = clampInt(curIdx, 0, Math.max(0, displayItems.length - 1));
  const curItem = displayItems[safeIdx];
  const unansweredIndices = useMemo(
    () =>
      displayItems
        .map((it, i) =>
          isQuestionAnswerCorrect(it.question, me?.answers?.[String(it.canonicalIdx)], examSettings).answered
            ? -1
            : i
        )
        .filter((i) => i !== -1),
    [displayItems, me?.answers, examSettings]
  );
  const answeredCount = displayItems.length - unansweredIndices.length;
  const allAnswered = displayItems.length > 0 && unansweredIndices.length === 0;

  useEffect(() => {
    if (allAnswered && emptySubmitMsg) {
      setEmptySubmitMsg(false);
    }
  }, [allAnswered, emptySubmitMsg]);

  const selectQuestionIdx = (nextIdx: number) => {
    setCurIdx(nextIdx);
    if (me) {
      safeSetStorage('tka_active_exam_idx', String(nextIdx));
      safeSetStorage(`tka_exam_idx_${me.id}`, String(nextIdx));
    }
  };

  return (
    <section className="max-w-5xl mx-auto">
      {view === 'reg' && (
        <div className="bg-white border border-slate-200 rounded-2xl p-4 sm:p-6 space-y-4">
          <div className="flex items-center gap-3">
            <YayasanLogo className="w-11 h-11 sm:w-12 sm:h-12 rounded-xl bg-slate-50 p-1 border border-slate-200" />
            {unit === 'SMKS' && (
              <UnitLogo unit="SMKS" className="w-11 h-11 sm:w-12 sm:h-12 rounded-xl bg-slate-50 p-1 border border-slate-200" />
            )}
            <div className="min-w-0">
              <h2 className="text-lg sm:text-xl font-extrabold text-slate-900">
                {UNITS[unit]?.name || 'YAYASAN GIAT BANGUN NEGERI'} — Portal Siswa
              </h2>
              <p className="text-xs sm:text-sm text-slate-500 mt-0.5">
                Pilih satuan pendidikan, isi nama lengkap dan pilih kelas Anda, lalu klik mata pelajaran yang tersedia.
              </p>
            </div>
          </div>

          {showBroadcast && (
            <div className="rounded-xl p-3 text-xs sm:text-sm border border-sky-200 bg-sky-50 text-sky-900">
              <strong>Pengumuman Resmi Yayasan (Super Admin):</strong> {broadcastMsg}
            </div>
          )}

          {portalDisabledByAdmin && (
            <div className="rounded-xl p-3 text-xs sm:text-sm border border-red-300 bg-red-50 text-red-950 font-bold">
              Portal Siswa sedang dinonaktifkan sementara oleh Super Admin (Mode Pemeliharaan). Peserta belum dapat memulai ujian atau latihan saat ini.
            </div>
          )}

          {unitBlocked && (
            <div className="rounded-xl p-3 text-xs sm:text-sm border border-red-200 bg-red-50 text-red-900 font-semibold">
              Akses portal ujian untuk {UNITS[unit]?.name || unit} sedang dikunci sementara oleh Super Admin.
            </div>
          )}

          {(examSettings?.globalPracticeLocked || examSettings?.unitPracticeLocked?.[unit]) ? (
            <div className="rounded-xl p-3 text-xs sm:text-sm border border-amber-200 bg-amber-50 text-amber-900">
              Mode latihan mandiri dikunci untuk unit ini.
            </div>
          ) : (
            examSettings?.autoLockPracticeInExamWindow &&
            isResetDisabledWindow() && (
              <div className="rounded-xl p-3 text-xs sm:text-sm border border-amber-200 bg-amber-50 text-amber-900">
                Mode latihan dikunci otomatis selama periode Ujian TKA (29-11-2026 s/d 15-12-2026).
              </div>
            )
          )}

          <div className="grid grid-cols-1 sm:grid-cols-3 gap-3">
            <div>
              <label className="block text-xs font-semibold text-slate-700 mb-1">Satuan Pendidikan</label>
              <select
                value={unit}
                onChange={(e) => {
                  const nextU = e.target.value as UnitCode;
                  setUnit(nextU);
                  safeSetStorage('tka_student_unit', nextU);
                }}
                className="w-full px-3 py-2.5 border border-slate-200 rounded-xl text-sm bg-white"
              >
                <option value="SMKS">SMKS GIAT BANGUN NEGERI</option>
                <option value="SMPS">SMPS GIAT BANGUN NEGERI</option>
                <option value="SDS">SDS GIAT BANGUN NEGERI</option>
              </select>
            </div>
            <div>
              <label className="block text-xs font-semibold text-slate-700 mb-1">Nama Lengkap Siswa</label>
              <input
                type="text"
                maxLength={120}
                value={nama}
                onChange={(e) => {
                  setNama(e.target.value);
                  safeSetStorage('tka_student_name', e.target.value);
                }}
                placeholder="Contoh: Ahmad Rizky"
                className="w-full px-3 py-2.5 border border-slate-200 rounded-xl text-sm"
              />
            </div>
            <div>
              <label className="block text-xs font-semibold text-slate-700 mb-1">Kelas</label>
              <select
                value={resolvedKelas}
                onChange={(e) => {
                  setKelas(e.target.value);
                  safeSetStorage('tka_student_kelas', e.target.value);
                }}
                className="w-full px-3 py-2.5 border border-slate-200 rounded-xl text-sm bg-white"
              >
                <option value="">-- Pilih Kelas --</option>
                {classKeys.map((k) => (
                  <option key={k} value={k}>
                    Kelas {k}
                  </option>
                ))}
              </select>
            </div>
          </div>

          {resolvedKelas && (
            <div className="grid grid-cols-1 sm:grid-cols-2 lg:grid-cols-3 gap-3 pt-2">
              {!unitSubjs.length ? (
                <div className="col-span-full text-xs sm:text-sm text-slate-500 py-4">
                  Belum ada mata pelajaran terdaftar untuk {UNITS[unit].name} Kelas {resolvedKelas}.
                </div>
              ) : (
                unitSubjs.map((s) => {
                  const resumable = mySessionsList.find(
                    (x) =>
                      x.subjectId === s.id &&
                      x.status === 'ongoing' &&
                      x.practice === !s.open &&
                      x.endTime > Date.now()
                  );
                  const pracLocked = isPracticeEffectivelyLocked(s, unit, examSettings);
                  const isPracBlk = !s.open && pracLocked;
                  const disabled = portalDisabledByAdmin || unitBlocked || s.questionCount <= 0 || isPracBlk;

                  return (
                    <div
                      key={s.id}
                      className="border border-slate-200 rounded-xl p-4 flex flex-col justify-between gap-3 bg-white"
                    >
                      <div>
                        <div
                          className={`text-xs font-bold ${
                            portalDisabledByAdmin || unitBlocked
                              ? 'text-red-700'
                              : s.open
                              ? 'text-green-600'
                              : isPracBlk
                              ? 'text-amber-700'
                              : 'text-slate-500'
                          }`}
                        >
                          {portalDisabledByAdmin
                            ? 'Portal Dinonaktifkan Sementara'
                            : unitBlocked
                            ? 'Portal Unit Dikunci'
                            : s.open
                            ? 'Tersedia · Ujian Dibuka'
                            : isPracBlk
                            ? 'Belum dibuka · Latihan Dikunci'
                            : 'Belum dibuka · Latihan Tersedia'}
                        </div>
                        <div className="font-bold text-base text-slate-900 mt-1">{s.subject}</div>
                        <div className="text-xs text-slate-500 mt-0.5">
                          Guru Pengampu: {s.teacherName || 'Belum ditentukan'}
                        </div>
                        <div className="text-xs text-slate-500 font-mono mt-0.5">
                          {s.questionCount} soal · {s.durationMin} menit · KKM {s.kkm}
                        </div>
                      </div>
                      <button
                        type="button"
                        disabled={disabled}
                        onClick={() => void startExam(s, !s.open, resumable)}
                        className={`w-full py-2.5 px-4 rounded-xl text-xs sm:text-sm font-bold cursor-pointer disabled:opacity-45 disabled:cursor-not-allowed ${
                          s.open && !isPracBlk && !unitBlocked && !portalDisabledByAdmin
                            ? 'bg-indigo-600 text-white hover:bg-indigo-700'
                            : 'bg-slate-100 border border-slate-200 text-slate-800 hover:bg-slate-200'
                        }`}
                      >
                        {portalDisabledByAdmin
                          ? 'Portal Dinonaktifkan'
                          : unitBlocked
                          ? 'Akses Dikunci'
                          : isPracBlk
                          ? 'Mode Latihan Dikunci'
                          : resumable
                          ? 'Lanjutkan Sesi'
                          : s.open
                          ? 'Mulai Ujian'
                          : 'Coba Latihan'}
                      </button>
                    </div>
                  );
                })
              )}
            </div>
          )}
        </div>
      )}

      {view === 'exam' && me && curSubj && (
        <div className="space-y-4 exam-noselect">
          {isEbEnabled(me.unit) && (
            <div className="bg-slate-900 text-slate-50 rounded-xl px-4 py-2.5 flex flex-wrap items-center justify-between gap-2 text-xs">
              <span className="font-bold">Sesi Ujian Diawasi</span>
              <div className="flex items-center gap-3">
                <span className="font-mono text-amber-300 font-bold">
                  Pelanggaran: {me.violations || 0}
                  {maxViol > 0 ? `/${maxViol}` : ''}
                </span>
                {!isFs && !fsBlocked && (
                  <button
                    type="button"
                    onClick={() => void enterFullscreen()}
                    className="px-3 py-1.5 rounded-lg bg-indigo-600 text-white text-[11px] font-bold cursor-pointer"
                  >
                    Kunci Layar Penuh
                  </button>
                )}
              </div>
            </div>
          )}

          <div className="bg-white border border-slate-200 rounded-2xl p-4">
            <div className="flex flex-wrap items-center justify-between gap-3">
              <div className="min-w-0">
                <h2 className="text-lg font-extrabold text-slate-900">{curSubj.subject}</h2>
                <p className="text-xs text-slate-500">
                  {me.studentName} · {UNITS[me.unit]?.name || me.unit} · Kelas {curSubj.kelas}
                  {curSubj.teacherName ? ` · Guru: ${curSubj.teacherName}` : ''} ·{' '}
                  {me.practice ? 'Latihan' : 'Ujian Dipantau'} · KKM {curSubj.kkm}
                </p>
              </div>
              <div
                className={`font-mono text-2xl sm:text-3xl font-extrabold px-4 py-2 rounded-xl text-white ${
                  remainingSec <= 60 ? 'bg-red-600' : 'bg-slate-900'
                }`}
              >
                {fmtTime(remainingSec)}
              </div>
            </div>
            <div className="text-xs text-slate-500 mt-3 font-mono">
              {answeredCount} dari {displayItems.length} soal terjawab
            </div>
            <div className="h-2 bg-slate-100 rounded-full overflow-hidden mt-2">
              <div
                style={{
                  width: `${displayItems.length ? (answeredCount / displayItems.length) * 100 : 0}%`,
                }}
                className="h-full bg-indigo-600 transition-all"
              />
            </div>
          </div>

          <div className="grid grid-cols-1 lg:grid-cols-[1fr_240px] gap-4 items-start">
            <div className="bg-white border border-slate-200 rounded-2xl p-4 sm:p-5">
              {!curItem ? (
                <div className="text-sm text-slate-500 py-8 text-center">Memuat soal ujian...</div>
              ) : (
                (() => {
                  const qt: QuestionType = curItem.question.questionType || 'pg';
                  const ck = String(curItem.canonicalIdx);
                  const rawAns = me.answers?.[ck];
                  return (
                    <>
                      <div className="flex flex-wrap items-center justify-between gap-2 text-xs font-semibold text-slate-500">
                        <span>
                          Soal {safeIdx + 1} dari {displayItems.length}
                        </span>
                        <span className="px-2 py-0.5 rounded-md bg-slate-100 text-slate-700 text-[11px] font-bold">
                          {qt === 'pg_kompleks'
                            ? 'PG Kompleks (Pilih > 1)'
                            : qt === 'benar_salah'
                            ? 'Benar / Salah per Pernyataan'
                            : 'Pilihan Ganda'}
                        </span>
                      </div>
                      <h3 className="text-base sm:text-lg font-bold text-slate-900 mt-2 mb-3 leading-relaxed">
                        {curItem.question.text}
                      </h3>
                      {curItem.question.questionImageUrl && (
                        <div className="mb-4 rounded-xl border border-slate-200 bg-slate-50/70 p-2.5 flex flex-col items-center">
                          <button
                            type="button"
                            onClick={() =>
                              setZoomImg({
                                src: curItem.question.questionImageUrl || '',
                                caption: `Gambar Soal #${safeIdx + 1}`,
                              })
                            }
                            className="group inline-flex flex-col items-center gap-1.5 max-w-full cursor-zoom-in focus:outline-none focus:ring-2 focus:ring-indigo-500 rounded-lg"
                            title="Klik untuk memperbesar gambar soal"
                          >
                            <img
                              src={curItem.question.questionImageUrl}
                              alt={`Ilustrasi soal ${safeIdx + 1}`}
                              referrerPolicy="no-referrer"
                              className="max-h-72 sm:max-h-96 max-w-full w-auto h-auto object-contain rounded-lg mx-auto"
                            />
                            <span className="inline-flex items-center gap-1 px-2.5 py-1 rounded-md bg-white border border-slate-200 text-[11px] font-bold text-slate-700 group-hover:bg-indigo-50 group-hover:text-indigo-700 group-hover:border-indigo-200 shadow-xs">
                              <ZoomIn className="w-3.5 h-3.5" />
                              Perbesar Gambar
                            </span>
                          </button>
                        </div>
                      )}

                      {qt === 'pg' && (
                        <div className="space-y-2.5">
                          {curItem.optionOrder.map((optIdx, dispIdx) => {
                            const selected = rawAns === optIdx;
                            const optText = curItem.question.options[optIdx] || '';
                            const optImg = curItem.question.optionImages?.[optIdx] || '';
                            const optLabel = OPT_KEYS[dispIdx] || '?';
                            return (
                              <div key={optIdx} className="flex items-stretch gap-2">
                                <button
                                  type="button"
                                  onClick={() => {
                                    const updated: ExamSession = {
                                      ...me,
                                      answers: { ...me.answers, [ck]: optIdx },
                                    };
                                    setMe(updated);
                                    syncProgress(updated);
                                  }}
                                  className={`flex-1 flex items-center gap-3 text-left border rounded-xl px-4 py-3 text-sm transition-colors cursor-pointer min-h-[48px] ${
                                    selected
                                      ? 'border-indigo-600 bg-indigo-50 text-slate-900'
                                      : 'border-slate-200 bg-white hover:bg-slate-50 text-slate-800'
                                  }`}
                                >
                                  <span
                                    className={`w-7 h-7 rounded-full grid place-items-center text-xs font-bold shrink-0 ${
                                      selected ? 'bg-indigo-600 text-white' : 'bg-slate-100 text-slate-700'
                                    }`}
                                  >
                                    {optLabel}
                                  </span>
                                  <div className="flex-1 min-w-0 space-y-2">
                                    {optText && <span className="block break-words">{optText}</span>}
                                    {optImg && (
                                      <img
                                        src={optImg}
                                        alt={`Gambar pilihan ${optLabel}`}
                                        referrerPolicy="no-referrer"
                                        className="max-h-36 sm:max-h-44 max-w-full w-auto h-auto object-contain rounded-lg border border-slate-200 bg-white p-1"
                                      />
                                    )}
                                  </div>
                                </button>
                                {optImg && (
                                  <button
                                    type="button"
                                    onClick={() =>
                                      setZoomImg({
                                        src: optImg,
                                        caption: `Soal #${safeIdx + 1} · Pilihan ${optLabel}`,
                                      })
                                    }
                                    title={`Perbesar gambar pilihan ${optLabel}`}
                                    aria-label={`Perbesar gambar pilihan ${optLabel}`}
                                    className="px-2.5 rounded-xl border border-slate-200 bg-slate-50 hover:bg-indigo-50 hover:border-indigo-200 text-slate-600 hover:text-indigo-700 grid place-items-center shrink-0 cursor-zoom-in"
                                  >
                                    <ZoomIn className="w-4 h-4" />
                                  </button>
                                )}
                              </div>
                            );
                          })}
                        </div>
                      )}

                      {qt === 'pg_kompleks' && (
                        <div className="space-y-2.5">
                          {(() => {
                            const chosenArr = Array.isArray(rawAns)
                              ? rawAns
                              : typeof rawAns === 'number'
                              ? [rawAns]
                              : [];
                            return curItem.optionOrder.map((optIdx, dispIdx) => {
                              const selected = chosenArr.includes(optIdx);
                              const optText = curItem.question.options[optIdx] || '';
                              const optImg = curItem.question.optionImages?.[optIdx] || '';
                              const optLabel = OPT_KEYS[dispIdx] || '?';
                              return (
                                <div key={optIdx} className="flex items-stretch gap-2">
                                  <button
                                    type="button"
                                    onClick={() => {
                                      const nextSet = new Set(chosenArr);
                                      if (nextSet.has(optIdx)) nextSet.delete(optIdx);
                                      else nextSet.add(optIdx);
                                      const sorted = Array.from(nextSet).sort((a, b) => a - b);
                                      const nextAnswers = { ...me.answers };
                                      if (sorted.length) {
                                        nextAnswers[ck] = sorted;
                                      } else {
                                        delete nextAnswers[ck];
                                      }
                                      const updated: ExamSession = {
                                        ...me,
                                        answers: nextAnswers,
                                      };
                                      setMe(updated);
                                      syncProgress(updated);
                                    }}
                                    className={`flex-1 flex items-center gap-3 text-left border rounded-xl px-4 py-3 text-sm transition-colors cursor-pointer min-h-[48px] ${
                                      selected
                                        ? 'border-indigo-600 bg-indigo-50 text-slate-900'
                                        : 'border-slate-200 bg-white hover:bg-slate-50 text-slate-800'
                                    }`}
                                  >
                                    <span
                                      className={`w-7 h-7 rounded-lg grid place-items-center text-xs font-bold shrink-0 border ${
                                        selected
                                          ? 'bg-indigo-600 border-indigo-600 text-white'
                                          : 'bg-slate-100 border-slate-300 text-slate-700'
                                      }`}
                                    >
                                      {selected ? '✓' : optLabel}
                                    </span>
                                    <div className="flex-1 min-w-0 space-y-2">
                                      {optText && <span className="block break-words">{optText}</span>}
                                      {optImg && (
                                        <img
                                          src={optImg}
                                          alt={`Gambar pilihan ${optLabel}`}
                                          referrerPolicy="no-referrer"
                                          className="max-h-36 sm:max-h-44 max-w-full w-auto h-auto object-contain rounded-lg border border-slate-200 bg-white p-1"
                                        />
                                      )}
                                    </div>
                                  </button>
                                  {optImg && (
                                    <button
                                      type="button"
                                      onClick={() =>
                                        setZoomImg({
                                          src: optImg,
                                          caption: `Soal #${safeIdx + 1} · Pilihan ${optLabel}`,
                                        })
                                      }
                                      title={`Perbesar gambar pilihan ${optLabel}`}
                                      aria-label={`Perbesar gambar pilihan ${optLabel}`}
                                      className="px-2.5 rounded-xl border border-slate-200 bg-slate-50 hover:bg-indigo-50 hover:border-indigo-200 text-slate-600 hover:text-indigo-700 grid place-items-center shrink-0 cursor-zoom-in"
                                    >
                                      <ZoomIn className="w-4 h-4" />
                                    </button>
                                  )}
                                </div>
                              );
                            });
                          })()}
                        </div>
                      )}

                      {qt === 'benar_salah' && (
                        <div className="space-y-2.5">
                          {(() => {
                            const optLen = curItem.question.options.length;
                            const rawArr = Array.isArray(rawAns) ? rawAns : [];
                            const bsState = Array.from({ length: optLen }, (_, k) =>
                              rawArr[k] === 0 || rawArr[k] === 1 ? rawArr[k] : -1
                            );
                            return curItem.optionOrder.map((optIdx, dispIdx) => {
                              const curVal = bsState[optIdx];
                              const optText = curItem.question.options[optIdx] || '';
                              const optImg = curItem.question.optionImages?.[optIdx] || '';
                              const optLabel = OPT_KEYS[dispIdx] || '?';
                              const setVal = (val: 0 | 1) => {
                                const nextArr = [...bsState];
                                nextArr[optIdx] = val;
                                const updated: ExamSession = {
                                  ...me,
                                  answers: { ...me.answers, [ck]: nextArr },
                                };
                                setMe(updated);
                                syncProgress(updated);
                              };
                              return (
                                <div
                                  key={optIdx}
                                  className="flex flex-col sm:flex-row sm:items-center justify-between gap-2.5 border border-slate-200 rounded-xl px-4 py-3 bg-white"
                                >
                                  <div className="flex items-start gap-2.5 min-w-0 flex-1">
                                    <span className="w-6 h-6 rounded-full bg-slate-100 text-slate-700 grid place-items-center text-xs font-bold shrink-0">
                                      {optLabel}
                                    </span>
                                    <div className="min-w-0 flex-1 space-y-2">
                                      {optText && (
                                        <span className="text-sm text-slate-800 break-words block">
                                          {optText}
                                        </span>
                                      )}
                                      {optImg && (
                                        <button
                                          type="button"
                                          onClick={() =>
                                            setZoomImg({
                                              src: optImg,
                                              caption: `Soal #${safeIdx + 1} · Pernyataan ${optLabel}`,
                                            })
                                          }
                                          className="group inline-flex flex-col items-start gap-1 cursor-zoom-in"
                                          title="Klik untuk memperbesar gambar pernyataan"
                                        >
                                          <img
                                            src={optImg}
                                            alt={`Gambar pernyataan ${optLabel}`}
                                            referrerPolicy="no-referrer"
                                            className="max-h-32 sm:max-h-40 max-w-full w-auto h-auto object-contain rounded-lg border border-slate-200 bg-slate-50 p-1"
                                          />
                                          <span className="inline-flex items-center gap-1 text-[10px] font-bold text-slate-500 group-hover:text-indigo-700">
                                            <ZoomIn className="w-3 h-3" />
                                            Perbesar
                                          </span>
                                        </button>
                                      )}
                                    </div>
                                  </div>
                                  <div className="flex items-center gap-1.5 shrink-0">
                                    <button
                                      type="button"
                                      onClick={() => setVal(1)}
                                      className={`px-3 py-1.5 rounded-lg text-xs font-bold border cursor-pointer ${
                                        curVal === 1
                                          ? 'bg-emerald-600 border-emerald-600 text-white'
                                          : 'bg-slate-50 border-slate-200 text-slate-700 hover:bg-slate-100'
                                      }`}
                                    >
                                      Benar
                                    </button>
                                    <button
                                      type="button"
                                      onClick={() => setVal(0)}
                                      className={`px-3 py-1.5 rounded-lg text-xs font-bold border cursor-pointer ${
                                        curVal === 0
                                          ? 'bg-red-600 border-red-600 text-white'
                                          : 'bg-slate-50 border-slate-200 text-slate-700 hover:bg-slate-100'
                                      }`}
                                    >
                                      Salah
                                    </button>
                                  </div>
                                </div>
                              );
                            });
                          })()}
                        </div>
                      )}
                    </>
                  );
                })()
              )}

              <div className="flex flex-wrap items-center justify-between gap-2 mt-5 pt-4 border-t border-slate-100">
                <div className="flex flex-wrap gap-2">
                  <button
                    type="button"
                    disabled={safeIdx === 0}
                    onClick={() => selectQuestionIdx(safeIdx - 1)}
                    className="px-3.5 py-2.5 rounded-xl text-xs font-bold bg-slate-100 border border-slate-200 text-slate-800 disabled:opacity-45 cursor-pointer"
                  >
                    Sebelumnya
                  </button>
                  <button
                    type="button"
                    onClick={() => {
                      if (!curItem) return;
                      const ck = String(curItem.canonicalIdx);
                      const nextDoubts = { ...me.doubts };
                      if (nextDoubts[ck]) delete nextDoubts[ck];
                      else nextDoubts[ck] = true;
                      const updated = { ...me, doubts: nextDoubts };
                      setMe(updated);
                      syncProgress(updated);
                    }}
                    className="px-3.5 py-2.5 rounded-xl text-xs font-bold bg-amber-100 border border-amber-200 text-amber-900 cursor-pointer"
                  >
                    Ragu-ragu
                  </button>
                  <button
                    type="button"
                    disabled={safeIdx >= displayItems.length - 1}
                    onClick={() => selectQuestionIdx(safeIdx + 1)}
                    className="px-3.5 py-2.5 rounded-xl text-xs font-bold bg-indigo-600 text-white disabled:opacity-45 cursor-pointer"
                  >
                    Berikutnya
                  </button>
                </div>
                <button
                  type="button"
                  aria-disabled={!allAnswered}
                  onClick={() => {
                    if (!allAnswered) {
                      setEmptySubmitMsg(true);
                      onToast('Masih Ada Jawaban Kosong', true);
                      return;
                    }
                    setEmptySubmitMsg(false);
                    setConfirmOpen(true);
                  }}
                  className={`px-4 py-2.5 rounded-xl text-xs font-bold transition-colors ${
                    allAnswered
                      ? 'bg-green-600 text-white hover:bg-green-700 cursor-pointer'
                      : 'bg-slate-200 text-slate-600 border border-slate-300 hover:bg-slate-300/70 cursor-not-allowed'
                  }`}
                >
                  Selesai &amp; Kumpulkan
                </button>
              </div>
              {emptySubmitMsg && !allAnswered && (
                <div
                  role="alert"
                  className="mt-3 rounded-xl px-3.5 py-2.5 bg-red-50 border border-red-200 text-red-800 flex flex-wrap items-center justify-between gap-2 text-xs font-bold"
                >
                  <span>
                    Masih Ada Jawaban Kosong ({unansweredIndices.length} dari {displayItems.length} soal belum dijawab).
                  </span>
                  {unansweredIndices.length > 0 && (
                    <button
                      type="button"
                      onClick={() => selectQuestionIdx(unansweredIndices[0])}
                      className="px-2.5 py-1 rounded-lg bg-red-700 text-white text-[11px] font-bold hover:bg-red-800 cursor-pointer"
                    >
                      Lihat Soal #{unansweredIndices[0] + 1} →
                    </button>
                  )}
                </div>
              )}
            </div>

            <div className="bg-white border border-slate-200 rounded-2xl p-4">
              <h3 className="text-sm font-extrabold text-slate-900">Navigasi Soal</h3>
              <div className="grid grid-cols-5 gap-1.5 mt-3">
                {displayItems.map((it, i) => {
                  const k = String(it.canonicalIdx);
                  const isDoubt = Boolean(me.doubts?.[k]);
                  const isDone = isQuestionAnswerCorrect(it.question, me.answers?.[k], examSettings).answered;
                  return (
                    <button
                      key={k}
                      type="button"
                      onClick={() => selectQuestionIdx(i)}
                      className={`aspect-square rounded-lg border text-xs font-bold cursor-pointer ${
                        isDoubt
                          ? 'bg-amber-100 border-amber-300 text-amber-900'
                          : isDone
                          ? 'bg-green-100 border-green-300 text-green-900'
                          : 'bg-white border-slate-200 text-slate-700'
                      } ${i === safeIdx ? 'ring-2 ring-indigo-600' : ''}`}
                    >
                      {i + 1}
                    </button>
                  );
                })}
              </div>
            </div>
          </div>
        </div>
      )}

      {view === 'result' && me && (
        <div className="bg-white border border-slate-200 rounded-2xl p-6 text-center space-y-2">
          <h2 className="text-xl font-extrabold text-slate-900">
            {hideScoreByAdmin ? 'Jawaban Berhasil Dikumpulkan' : 'Hasil Ulangan'}
          </h2>
          <p className="text-xs sm:text-sm text-slate-500">
            {me.subject} · Kelas {me.kelas} · {me.studentName}
          </p>
          {hideScoreByAdmin ? (
            <div className="max-w-md mx-auto my-3 rounded-xl bg-amber-50 border border-amber-200 p-4 text-xs sm:text-sm text-amber-950 font-semibold space-y-1">
              <div>Penampilan skor otomatis sedang dinonaktifkan oleh Super Admin.</div>
              <div className="text-xs text-slate-600 font-mono">
                Waktu pengerjaan: {fmtTime(me.usedSec)}
              </div>
            </div>
          ) : (
            <>
              <div className="font-mono text-5xl sm:text-6xl font-extrabold text-slate-900 py-2">
                {me.score >= 0 ? me.score : 0}
              </div>
              {(() => {
                const kkm = curSubj?.kkm ?? 75;
                const passed = (me.score || 0) >= kkm;
                return (
                  <p className={`text-sm font-bold ${passed ? 'text-green-600' : 'text-red-600'}`}>
                    {passed ? `Lulus KKM ${kkm}` : `Belum mencapai KKM ${kkm}`}
                  </p>
                );
              })()}
              <p className="text-xs sm:text-sm text-slate-500 font-mono">
                Benar: {me.correct} · Salah: {me.wrong} · Waktu: {fmtTime(me.usedSec)}
              </p>
              {curQs.some((q) => Boolean(q.explanation)) && (
                <details className="mt-4 max-w-2xl mx-auto text-left bg-slate-50 border border-slate-200 rounded-xl p-3">
                  <summary className="text-xs font-bold text-slate-800 cursor-pointer">
                    Lihat Pembahasan Soal ({curQs.filter((q) => Boolean(q.explanation)).length} butir)
                  </summary>
                  <div className="mt-2.5 space-y-2 max-h-72 overflow-y-auto pr-1">
                    {curQs.map((q, qi) =>
                      q.explanation ? (
                        <div key={q.id} className="bg-white border border-slate-200 rounded-lg p-2.5 text-xs space-y-1.5">
                          <div className="font-bold text-slate-900">
                            {qi + 1}. {q.text}
                          </div>
                          {q.questionImageUrl && (
                            <button
                              type="button"
                              onClick={() =>
                                setZoomImg({
                                  src: q.questionImageUrl || '',
                                  caption: `Gambar Soal #${qi + 1}`,
                                })
                              }
                              className="inline-block cursor-zoom-in"
                            >
                              <img
                                src={q.questionImageUrl}
                                alt={`Gambar soal ${qi + 1}`}
                                referrerPolicy="no-referrer"
                                className="max-h-24 w-auto object-contain rounded border border-slate-200 bg-slate-50"
                              />
                            </button>
                          )}
                          <div className="text-slate-600">
                            <strong>Pembahasan:</strong> {q.explanation}
                          </div>
                        </div>
                      ) : null
                    )}
                  </div>
                </details>
              )}
            </>
          )}
          <div className="pt-4">
            <button
              type="button"
              onClick={() => {
                setMe(null);
                setCurSubj(null);
                setView('reg');
              }}
              className="px-5 py-2.5 rounded-xl text-xs sm:text-sm font-bold bg-indigo-600 text-white hover:bg-indigo-700 cursor-pointer"
            >
              Kembali ke Beranda
            </button>
          </div>
        </div>
      )}

      {/* Modal Konfirmasi Kumpul Siswa */}
      {confirmOpen && (
        <div className="fixed inset-0 bg-slate-900/60 flex items-center justify-center p-4 z-[90]">
          <div className="bg-white border border-slate-200 rounded-2xl p-5 max-w-sm w-full shadow-xl">
            <h3 className="text-base font-extrabold text-slate-900">Kumpulkan Lembar Jawaban?</h3>
            <p className="text-xs sm:text-sm text-slate-600 mt-1.5">
              Jawaban yang sudah dikumpulkan tidak dapat diubah lagi. Pastikan seluruh soal sudah diperiksa.
            </p>
            <div className="flex justify-end gap-2 mt-5">
              <button
                type="button"
                onClick={() => setConfirmOpen(false)}
                className="px-4 py-2 rounded-lg bg-slate-100 border border-slate-200 text-xs font-semibold text-slate-800 cursor-pointer"
              >
                Batal
              </button>
              <button
                type="button"
                onClick={() => {
                  setConfirmOpen(false);
                  void submitExam(false, false);
                }}
                className="px-4 py-2 rounded-lg bg-green-600 text-white text-xs font-bold cursor-pointer"
              >
                Selesai &amp; Kumpulkan
              </button>
            </div>
          </div>
        </div>
      )}

      {/* Modal ExamBrowser Lock Siswa */}
      {lockModal.open && (
        <div className="fixed inset-0 bg-slate-950/95 flex items-center justify-center p-4 z-[95]">
          <div className="bg-white border border-slate-200 rounded-2xl p-5 max-w-sm w-full text-center shadow-2xl">
            <h3 className="text-base font-extrabold text-red-700">Peringatan Keamanan Layar Ujian</h3>
            <p className="text-sm text-slate-800 mt-2.5">Aktivitas terdeteksi: {lockModal.reason}.</p>
            <p className="font-mono text-xs font-bold text-slate-600 mt-1.5">
              Pelanggaran: {lockModal.count}
              {lockModal.maxV > 0 ? `/${lockModal.maxV}` : ''}
            </p>
            {lockModal.maxV > 0 && (
              <p className="text-xs text-slate-500 mt-1.5">
                Jika mencapai {lockModal.maxV} pelanggaran, jawaban otomatis dikumpulkan.
              </p>
            )}
            <button
              type="button"
              onClick={async () => {
                await enterFullscreen();
                setLockModal((prev) => ({ ...prev, open: false }));
              }}
              className="w-full mt-4 py-2.5 rounded-xl bg-indigo-600 text-white text-xs sm:text-sm font-bold cursor-pointer"
            >
              Kembali ke Layar Penuh Ujian
            </button>
          </div>
        </div>
      )}
      <ImageZoomModal
        src={zoomImg?.src || null}
        caption={zoomImg?.caption}
        onClose={() => setZoomImg(null)}
      />
    </section>
  );
};
