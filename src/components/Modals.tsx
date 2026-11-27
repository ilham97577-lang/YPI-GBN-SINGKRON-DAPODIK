import React, { useEffect, useMemo, useState } from 'react';
import {
  collection,
  deleteDoc,
  doc,
  getDoc,
  getDocs,
  query,
  serverTimestamp,
  setDoc,
  updateDoc,
  where,
} from 'firebase/firestore';
import { signInWithPopup, signInWithRedirect, signOut, type User } from 'firebase/auth';
import {
  auth,
  browserPopupRedirectResolver,
  db,
  googleProvider,
  handleFirestoreError,
  OperationType,
  translateGoogleAuthError,
} from '../firebase';
import {
  BOOTSTRAP_SUPER_ADMIN_EMAILS,
  clampInt,
  clampStr,
  evaluateQuestionScore,
  gradeFromBank,
  isBootstrapEmail,
  OPT_KEYS,
  ROLES,
  safeRemoveSessionStorage,
  safeSetSessionStorage,
  toEmailDocId,
  type ExamSession,
  type ExamSettings,
  type Question,
  type RoleCode,
  type StaffAccount,
} from '../types';
import { ImageZoomModal } from './MediaManager';
import {
  buildPortalHtmlFile,
  buildStandaloneHtmlForTab,
  copyTextUniversal,
  downloadKioskBat,
  fetchAllSourceStatus,
  fetchSavedAllSourceHtml,
  fetchStandaloneHtmlTemplate,
  FIREBASE_HOSTING_ORIGIN,
  getAllPortalHtmlDescriptors,
  getLatestSharedOrigin,
  getPortalOrigin,
  SHARED_PORTAL_ORIGIN,
  triggerBlobDownload,
  type AllSourceSavedFileInfo,
} from '../utils/tkaActions';
import { downloadDapodikExeBuilder } from '../utils/dapodikExeGenerator';

interface KoreksiModalProps {
  session: ExamSession | null;
  withLog: boolean;
  isRealSuperAdmin?: boolean;
  examSettings?: ExamSettings | null;
  onClose: () => void;
  onLog: (unit: 'ALL' | 'SMKS' | 'SMPS' | 'SDS', action: string, detail: string) => Promise<void>;
  onToast: (msg: string, isErr?: boolean) => void;
}

export const KoreksiModal: React.FC<KoreksiModalProps> = ({
  session,
  withLog,
  isRealSuperAdmin = false,
  examSettings = null,
  onClose,
  onLog,
  onToast,
}) => {
  const [qs, setQs] = useState<Question[]>([]);
  const [loadingQs, setLoadingQs] = useState(false);
  const [answers, setAnswers] = useState<Record<string, number | number[]>>({});
  const [correct, setCorrect] = useState(0);
  const [wrong, setWrong] = useState(0);
  const [total, setTotal] = useState(1);
  const [score, setScore] = useState(0);
  const [statusVal, setStatusVal] = useState<'ongoing' | 'submitted' | 'timeout'>('submitted');
  const [violationsVal, setViolationsVal] = useState(0);
  const [acceptedVal, setAcceptedVal] = useState(false);
  const [note, setNote] = useState('');
  const [finalize, setFinalize] = useState(true);
  const [saving, setSaving] = useState(false);
  const [zoomImg, setZoomImg] = useState<{ src: string; caption: string } | null>(null);
  const examSettingsRef = React.useRef<ExamSettings | null>(examSettings);
  examSettingsRef.current = examSettings;

  useEffect(() => {
    if (!session) return;
    let active = true;
    const initAns = { ...(session.answers || {}) };
    setAnswers(initAns);
    setCorrect(clampInt(session.correct || 0, 0, 500));
    setWrong(clampInt(session.wrong || 0, 0, 500));
    setTotal(clampInt(Math.max(1, session.total || 1), 1, 500));
    setScore(session.score >= 0 ? clampInt(session.score, 0, 100) : 0);
    setStatusVal(session.status || 'submitted');
    setViolationsVal(clampInt(session.violations || 0, 0, 100));
    setAcceptedVal(Boolean(session.accepted));
    setNote(session.correctionNote || '');
    setFinalize(true);
    setQs([]);
    setLoadingQs(true);

    getDocs(
      query(
        collection(db, 'subjects', session.subjectId, 'questions'),
        where('subjectId', '==', session.subjectId)
      )
    )
      .then((snap) => {
        if (!active) return;
        const loaded = snap.docs
          .map((d) => ({ id: d.id, ...(d.data() as Omit<Question, 'id'>) }))
          .filter((q) => Array.isArray(q.options) && q.options.length >= 2)
          .sort((a, b) => (a.order ?? 0) - (b.order ?? 0));
        setQs(loaded);
        if (loaded.length && (session.status === 'ongoing' || session.score < 0)) {
          const g = gradeFromBank(loaded, initAns, examSettingsRef.current);
          setCorrect(g.correct);
          setWrong(g.wrong);
          setTotal(g.total);
          setScore(g.score);
        }
      })
      .catch((err) => {
        if (!active) return;
        handleFirestoreError(err, OperationType.LIST, `subjects/${session.subjectId}/questions`, false);
        onToast(`Gagal memuat butir soal: ${err instanceof Error ? err.message : String(err)}`, true);
      })
      .finally(() => {
        if (active) setLoadingQs(false);
      });

    return () => {
      active = false;
    };
  }, [session, onToast]);

  if (!session) return null;

  const applyRecalc = (nextAnswers: Record<string, number | number[]>) => {
    if (!qs.length) return;
    const g = gradeFromBank(qs, nextAnswers, examSettings);
    setCorrect(g.correct);
    setWrong(g.wrong);
    setTotal(g.total);
    setScore(g.score);
  };

  const handleRecalc = () => {
    if (!qs.length) return;
    applyRecalc(answers);
    onToast('Nilai dihitung ulang dari kunci jawaban.');
  };

  const handleAnswerChange = (idx: number, val: string) => {
    const next = { ...answers };
    if (val === '') delete next[String(idx)];
    else next[String(idx)] = Number(val);
    setAnswers(next);
    applyRecalc(next);
  };

  const handlePgkToggle = (qIdx: number, optIdx: number) => {
    const k = String(qIdx);
    const cur = answers[k];
    const curArr = Array.isArray(cur) ? cur : typeof cur === 'number' ? [cur] : [];
    const nextSet = new Set(curArr);
    if (nextSet.has(optIdx)) nextSet.delete(optIdx);
    else nextSet.add(optIdx);
    const sorted = Array.from(nextSet).sort((a, b) => a - b);
    const next = { ...answers };
    if (sorted.length) next[k] = sorted;
    else delete next[k];
    setAnswers(next);
    applyRecalc(next);
  };

  const handleBsChange = (qIdx: number, stmtIdx: number, len: number, val: -1 | 0 | 1) => {
    const k = String(qIdx);
    const cur = Array.isArray(answers[k]) ? answers[k] : [];
    const nextArr = Array.from({ length: len }, (_, i) =>
      cur[i] === 0 || cur[i] === 1 ? cur[i] : -1
    );
    nextArr[stmtIdx] = val;
    const next = { ...answers };
    if (nextArr.every((v) => v === -1)) delete next[k];
    else next[k] = nextArr;
    setAnswers(next);
    applyRecalc(next);
  };

  const handleSave = async () => {
    setSaving(true);
    const now = Math.round(Date.now());
    const nextStatus =
      statusVal === 'ongoing' && session.status === 'ongoing' && finalize
        ? 'submitted'
        : statusVal;
    const nextScore = nextStatus === 'ongoing' ? -1 : clampInt(score, 0, 100);
    const cleanViol = clampInt(violationsVal, 0, 100);
    try {
      await updateDoc(doc(db, 'sessions', session.id), {
        answers,
        status: nextStatus,
        submittedAt:
          nextStatus === 'ongoing' ? 0 : session.submittedAt && session.submittedAt > 0 ? session.submittedAt : now,
        lastSeen: now,
        score: nextScore,
        correct: clampInt(correct, 0, 500),
        wrong: clampInt(wrong, 0, 500),
        total: clampInt(Math.max(1, total), 1, 500),
        usedSec:
          session.status === 'ongoing' && nextStatus !== 'ongoing'
            ? clampInt(Math.round((now - session.startedAt) / 1000), 0, 86400)
            : clampInt(session.usedSec || 0, 0, 86400),
        autoSubmit: session.status === 'ongoing' && nextStatus !== 'ongoing' ? true : Boolean(session.autoSubmit),
        violations: cleanViol,
        violationReason: cleanViol === 0 ? '' : clampStr(session.violationReason || '', 200),
        corrected: true,
        correctedAt: now,
        correctionNote: clampStr(note, 200),
        accepted: acceptedVal,
        acceptedAt: acceptedVal
          ? clampInt(session.acceptedAt || now, 0, Number.MAX_SAFE_INTEGER)
          : 0,
        updatedAt: serverTimestamp(),
      });
      if (withLog) {
        await onLog(
          session.unit || 'SMKS',
          'Koreksi Sesi & Nilai',
          `${session.studentName} -> Status ${nextStatus}, Nilai ${nextScore}`
        );
      }
      onToast(`Koreksi ${session.studentName} tersimpan.`);
      onClose();
    } catch (err) {
      handleFirestoreError(err, OperationType.UPDATE, `sessions/${session.id}`, false);
      onToast(`Gagal menyimpan koreksi: ${err instanceof Error ? err.message : String(err)}`, true);
    } finally {
      setSaving(false);
    }
  };

  return (
    <div className="fixed inset-0 bg-slate-900/60 flex items-center justify-center p-3 sm:p-4 z-[90] no-print">
      <div className="bg-white border border-slate-200 rounded-2xl p-4 sm:p-5 max-w-2xl w-full max-h-[92vh] flex flex-col shadow-xl">
        <div className="flex items-start justify-between gap-3 border-b border-slate-200 pb-3">
          <div className="min-w-0">
            <h3 className="text-base font-extrabold text-slate-900">Koreksi Jawaban &amp; Nilai Peserta</h3>
            <p className="text-xs text-slate-500 mt-0.5 truncate">
              [{session.unit || 'SMKS'}] {session.studentName} · Kelas {session.kelas} · {session.subject}
            </p>
          </div>
          <button
            type="button"
            onClick={onClose}
            className="px-3 py-1.5 rounded-lg bg-slate-100 border border-slate-200 text-xs font-semibold text-slate-800 hover:bg-slate-200 cursor-pointer shrink-0"
          >
            Tutup
          </button>
        </div>

        <div className="overflow-y-auto my-3 pr-1 space-y-3">
          <div className="grid grid-cols-2 sm:grid-cols-4 gap-2.5">
            <div>
              <label className="block text-xs font-semibold text-slate-700 mb-1">Benar</label>
              <input
                type="number"
                min={0}
                max={500}
                value={correct}
                onChange={(e) => setCorrect(Number(e.target.value))}
                className="w-full px-3 py-2 border border-slate-200 rounded-lg text-sm font-mono"
              />
            </div>
            <div>
              <label className="block text-xs font-semibold text-slate-700 mb-1">Salah</label>
              <input
                type="number"
                min={0}
                max={500}
                value={wrong}
                onChange={(e) => setWrong(Number(e.target.value))}
                className="w-full px-3 py-2 border border-slate-200 rounded-lg text-sm font-mono"
              />
            </div>
            <div>
              <label className="block text-xs font-semibold text-slate-700 mb-1">Total Soal</label>
              <input
                type="number"
                min={1}
                max={500}
                value={total}
                onChange={(e) => setTotal(Number(e.target.value))}
                className="w-full px-3 py-2 border border-slate-200 rounded-lg text-sm font-mono"
              />
            </div>
            <div>
              <label className="block text-xs font-semibold text-slate-700 mb-1">Nilai Akhir (0–100)</label>
              <input
                type="number"
                min={0}
                max={100}
                value={score}
                onChange={(e) => setScore(Number(e.target.value))}
                className="w-full px-3 py-2 border border-slate-200 rounded-lg text-sm font-mono font-extrabold text-indigo-700"
              />
            </div>
          </div>

          <div className="grid grid-cols-1 sm:grid-cols-3 gap-2.5 bg-slate-50 border border-slate-200 rounded-xl p-2.5">
            <div>
              <label className="block text-xs font-semibold text-slate-700 mb-1">Status Sesi</label>
              <select
                value={statusVal}
                onChange={(e) => {
                  const v = e.target.value as 'ongoing' | 'submitted' | 'timeout';
                  setStatusVal(v);
                  if (v === 'ongoing') setFinalize(false);
                }}
                className="w-full px-2.5 py-1.5 border border-slate-200 rounded-lg text-xs bg-white font-semibold"
              >
                <option value="submitted">submitted (Selesai)</option>
                <option value="ongoing">ongoing (Buka Ulang Sesi)</option>
                <option value="timeout">timeout (Habis Waktu)</option>
              </select>
            </div>
            <div>
              <label className="block text-xs font-semibold text-slate-700 mb-1">Jumlah Pelanggaran</label>
              <div className="flex items-center gap-1.5">
                <input
                  type="number"
                  min={0}
                  max={100}
                  value={violationsVal}
                  onChange={(e) => setViolationsVal(Number(e.target.value))}
                  className="w-full px-2.5 py-1.5 border border-slate-200 rounded-lg text-xs font-mono bg-white"
                />
                <button
                  type="button"
                  onClick={() => setViolationsVal(0)}
                  className="px-2 py-1.5 rounded-lg bg-slate-200 text-slate-800 text-[11px] font-bold cursor-pointer shrink-0"
                >
                  0x
                </button>
              </div>
            </div>
            <div className="flex flex-col justify-end gap-1.5 pb-1">
              <label className="inline-flex items-center gap-2 text-xs font-semibold text-slate-700 cursor-pointer">
                <input
                  type="checkbox"
                  checked={acceptedVal}
                  onChange={(e) => setAcceptedVal(e.target.checked)}
                  className="rounded border-slate-300"
                />
                Tandai Diterima Pengawas
              </label>
              {statusVal === 'ongoing' && (
                <label className="inline-flex items-center gap-2 text-xs font-semibold text-indigo-800 cursor-pointer">
                  <input
                    type="checkbox"
                    checked={finalize}
                    onChange={(e) => setFinalize(e.target.checked)}
                    className="rounded border-slate-300"
                  />
                  Selesaikan sesi saat simpan
                </label>
              )}
            </div>
          </div>

          <div className="flex flex-wrap items-center justify-between gap-2">
            <button
              type="button"
              onClick={handleRecalc}
              disabled={!qs.length}
              className="px-3 py-1.5 rounded-lg bg-slate-100 border border-slate-200 text-xs font-semibold text-slate-800 hover:bg-slate-200 disabled:opacity-45 cursor-pointer"
            >
              Hitung Ulang Otomatis dari Kunci Jawaban
            </button>
          </div>

          <div>
            <label className="block text-xs font-semibold text-slate-700 mb-1">Catatan Koreksi</label>
            <input
              type="text"
              maxLength={200}
              value={note}
              onChange={(e) => setNote(e.target.value)}
              placeholder="Catatan koreksi"
              className="w-full px-3 py-2 border border-slate-200 rounded-lg text-sm"
            />
          </div>

          <div className="border border-slate-200 rounded-xl overflow-hidden">
            <div className="px-3 py-2 bg-slate-100 text-xs font-bold text-slate-800 flex justify-between">
              <span>Rincian Jawaban Siswa vs Kunci Bank Soal</span>
              <span className="text-slate-500">{qs.length} soal</span>
            </div>
            <div className="max-h-56 overflow-y-auto divide-y divide-slate-200">
              {loadingQs ? (
                <div className="p-3 text-center text-xs text-slate-500">Memuat butir soal...</div>
              ) : !qs.length ? (
                <div className="p-3 text-center text-xs text-slate-500">Bank soal kosong.</div>
              ) : (
                qs.map((q, idx) => {
                  const chosen = answers[String(idx)];
                  const qType = q.questionType || 'pg';
                  const {
                    answered,
                    correct: isCorrect,
                    fraction: partialScore,
                  } = evaluateQuestionScore(q, chosen, examSettings);
                  const keyLabel =
                    qType === 'pg_kompleks'
                      ? (q.correctAnswers || [q.answer]).map((i) => OPT_KEYS[i] || String(i + 1)).join(', ')
                      : qType === 'benar_salah'
                      ? q.options.map((_, i) => `${OPT_KEYS[i]}:${q.correctAnswers?.[i] === 1 ? 'B' : 'S'}`).join(' ')
                      : OPT_KEYS[q.answer] || '?';
                  const pgkArr = Array.isArray(chosen) ? chosen : typeof chosen === 'number' ? [chosen] : [];
                  const bsArr = Array.isArray(chosen) ? chosen : [];
                  return (
                    <div key={q.id} className="px-3 py-2 text-xs space-y-1.5">
                      <div className="flex items-start justify-between gap-3">
                        <div className="min-w-0 flex-1 space-y-1">
                          <div>
                            <strong className="mr-1">#{idx + 1}</strong>
                            <span className="text-slate-700 break-words">{q.text}</span>
                          </div>
                          {q.questionImageUrl && (
                            <button
                              type="button"
                              onClick={() =>
                                setZoomImg({
                                  src: q.questionImageUrl || '',
                                  caption: `Gambar Soal #${idx + 1}`,
                                })
                              }
                              className="inline-block cursor-zoom-in"
                              title="Perbesar gambar soal"
                            >
                              <img
                                src={q.questionImageUrl}
                                alt={`Soal ${idx + 1}`}
                                referrerPolicy="no-referrer"
                                className="max-h-14 w-auto object-contain rounded border border-slate-200 bg-slate-50"
                              />
                            </button>
                          )}
                        </div>
                        <div className="flex items-center gap-2 shrink-0">
                          <span className="text-slate-500">
                            Kunci: <strong className="text-slate-800">{keyLabel}</strong>
                          </span>
                          {qType === 'pg' ? (
                            <select
                              value={typeof chosen === 'number' ? String(chosen) : ''}
                              onChange={(e) => handleAnswerChange(idx, e.target.value)}
                              className={`px-2 py-1 rounded-md border text-xs font-semibold ${
                                !answered
                                  ? 'bg-slate-50 border-slate-200'
                                  : isCorrect
                                  ? 'bg-green-100 border-green-300 text-green-900'
                                  : 'bg-red-100 border-red-300 text-red-900'
                              }`}
                            >
                              <option value="">Kosong</option>
                              {q.options.map((_, oi) => (
                                <option key={oi} value={String(oi)}>
                                  {OPT_KEYS[oi] || String(oi)}
                                </option>
                              ))}
                            </select>
                          ) : (
                            <span
                              className={`px-2 py-1 rounded-md border text-xs font-semibold ${
                                !answered
                                  ? 'bg-slate-50 border-slate-200 text-slate-600'
                                  : isCorrect
                                  ? 'bg-green-100 border-green-300 text-green-900'
                                  : partialScore > 0
                                  ? 'bg-amber-100 border-amber-300 text-amber-900'
                                  : 'bg-red-100 border-red-300 text-red-900'
                              }`}
                            >
                              {!answered
                                ? 'Kosong'
                                : isCorrect
                                ? 'Benar'
                                : partialScore > 0
                                ? `Parsial (${Math.round(partialScore * 100)}%)`
                                : 'Salah'}
                            </span>
                          )}
                        </div>
                      </div>
                      {qType === 'pg_kompleks' && (
                        <div className="flex flex-wrap items-center gap-1.5 pl-4">
                          {q.options.map((optText, oi) => {
                            const checked = pgkArr.includes(oi);
                            const opImg = q.optionImages?.[oi];
                            return (
                              <label
                                key={oi}
                                className={`inline-flex items-center gap-1 px-2 py-0.5 rounded border text-[11px] font-semibold cursor-pointer ${
                                  checked
                                    ? 'bg-indigo-50 border-indigo-300 text-indigo-800'
                                    : 'bg-white border-slate-200 text-slate-600'
                                }`}
                                title={optText || `Opsi ${OPT_KEYS[oi]}`}
                              >
                                <input
                                  type="checkbox"
                                  checked={checked}
                                  onChange={() => handlePgkToggle(idx, oi)}
                                  className="rounded border-slate-300"
                                />
                                <span>{OPT_KEYS[oi]}</span>
                                {opImg && (
                                  <img
                                    src={opImg}
                                    alt={`Opsi ${OPT_KEYS[oi]}`}
                                    referrerPolicy="no-referrer"
                                    className="w-5 h-5 object-contain rounded"
                                  />
                                )}
                              </label>
                            );
                          })}
                        </div>
                      )}
                      {qType === 'benar_salah' && (
                        <div className="flex flex-wrap items-center gap-2 pl-4">
                          {q.options.map((stmtText, oi) => {
                            const curV = bsArr[oi] === 0 || bsArr[oi] === 1 ? bsArr[oi] : -1;
                            const opImg = q.optionImages?.[oi];
                            return (
                              <div
                                key={oi}
                                className="inline-flex items-center gap-1 px-2 py-0.5 rounded border border-slate-200 bg-slate-50 text-[11px]"
                                title={stmtText || `Pernyataan ${OPT_KEYS[oi]}`}
                              >
                                <span className="font-bold text-slate-700">{OPT_KEYS[oi]}:</span>
                                {opImg && (
                                  <img
                                    src={opImg}
                                    alt={`Pernyataan ${OPT_KEYS[oi]}`}
                                    referrerPolicy="no-referrer"
                                    className="w-5 h-5 object-contain rounded"
                                  />
                                )}
                                <select
                                  value={String(curV)}
                                  onChange={(e) =>
                                    handleBsChange(
                                      idx,
                                      oi,
                                      q.options.length,
                                      Number(e.target.value) as -1 | 0 | 1
                                    )
                                  }
                                  className="px-1 py-0.5 rounded border border-slate-200 bg-white text-[11px] font-semibold"
                                >
                                  <option value="-1">-</option>
                                  <option value="1">Benar</option>
                                  <option value="0">Salah</option>
                                </select>
                              </div>
                            );
                          })}
                        </div>
                      )}
                    </div>
                  );
                })
              )}
            </div>
          </div>
        </div>

        <div className="flex justify-end gap-2 border-t border-slate-200 pt-3">
          <button
            type="button"
            onClick={onClose}
            className="px-4 py-2 rounded-lg bg-slate-100 border border-slate-200 text-xs font-semibold text-slate-800 hover:bg-slate-200 cursor-pointer"
          >
            Batal
          </button>
          <button
            type="button"
            onClick={handleSave}
            disabled={saving}
            className="px-4 py-2 rounded-lg bg-indigo-700 text-white text-xs font-bold hover:bg-indigo-800 disabled:opacity-50 cursor-pointer"
          >
            {saving ? 'Menyimpan...' : 'Simpan Koreksi'}
          </button>
        </div>
      </div>
      <ImageZoomModal
        src={zoomImg?.src || null}
        caption={zoomImg?.caption}
        onClose={() => setZoomImg(null)}
      />
    </div>
  );
};

interface ConfirmModalProps {
  open: boolean;
  title: string;
  desc: string;
  okLabel: string;
  onCancel: () => void;
  onConfirm: () => Promise<void> | void;
}

export const ConfirmModal: React.FC<ConfirmModalProps> = ({
  open,
  title,
  desc,
  okLabel,
  onCancel,
  onConfirm,
}) => {
  const [busy, setBusy] = useState(false);
  if (!open) return null;

  return (
    <div className="fixed inset-0 bg-slate-900/60 flex items-center justify-center p-4 z-[95] no-print">
      <div className="bg-white border border-slate-200 rounded-2xl p-5 max-w-md w-full shadow-xl">
        <h3 className="text-base font-extrabold text-slate-900">{title}</h3>
        <p className="text-xs sm:text-sm text-slate-600 mt-1.5">{desc}</p>
        <div className="flex justify-end gap-2 mt-5">
          <button
            type="button"
            onClick={onCancel}
            disabled={busy}
            className="px-4 py-2 rounded-lg bg-slate-100 border border-slate-200 text-xs font-semibold text-slate-800 cursor-pointer"
          >
            Batal
          </button>
          <button
            type="button"
            disabled={busy}
            onClick={async () => {
              setBusy(true);
              try {
                await onConfirm();
              } finally {
                setBusy(false);
              }
            }}
            className="px-4 py-2 rounded-lg bg-red-600 text-white text-xs font-bold hover:bg-red-700 disabled:opacity-50 cursor-pointer"
          >
            {busy ? 'Memproses...' : okLabel || 'Konfirmasi'}
          </button>
        </div>
      </div>
    </div>
  );
};

interface LoginModalProps {
  open: boolean;
  targetRole: RoleCode;
  statusMsg: string;
  statusIsErr: boolean;
  isSignedIn: boolean;
  isIsolatedMode?: boolean;
  onClose: () => void;
  onTargetRoleChange: (r: RoleCode) => void;
  onStatusChange: (msg: string, isErr: boolean) => void;
  onAuthSuccess: (user: User) => void;
}

export const LoginModal: React.FC<LoginModalProps> = ({
  open,
  targetRole,
  statusMsg,
  statusIsErr,
  isSignedIn,
  isIsolatedMode = false,
  onClose,
  onTargetRoleChange,
  onStatusChange,
  onAuthSuccess,
}) => {
  const [emailHint, setEmailHint] = useState('');
  const [busy, setBusy] = useState(false);
  const [showRedirectBtn, setShowRedirectBtn] = useState(false);
  const [showExternalOriginLink, setShowExternalOriginLink] = useState(false);
  const [copiedMsg, setCopiedMsg] = useState('');

  if (!open) return null;
  const info = ROLES[targetRole] || ROLES.SUPER_ADMIN;
  const proto = typeof window !== 'undefined' ? window.location?.protocol || '' : '';
  const isFileProto = proto !== 'http:' && proto !== 'https:';
  const ua = typeof navigator !== 'undefined' ? navigator.userAgent || '' : '';
  const maxTouchPoints = typeof navigator !== 'undefined' ? navigator.maxTouchPoints || 0 : 0;
  const isMobileOrTablet =
    /Android|webOS|iPhone|iPad|iPod|BlackBerry|IEMobile|Opera Mini/i.test(ua) ||
    (/Macintosh/i.test(ua) && maxTouchPoints > 1);
  const isInAppWebView =
    /FBAN|FBAV|Instagram|Line\/|WhatsApp|Telegram|BytedanceWebview|Musical_ly|TikTok|GSA\/|Snapchat|MicroMessenger|wv\)/i.test(
      ua
    );
  const isEmbeddedFrame =
    typeof window !== 'undefined' &&
    (() => {
      try {
        return window.self !== window.top;
      } catch {
        return true;
      }
    })();

  const currentHttpsUrl =
    !isFileProto && typeof window !== 'undefined' ? window.location.href : SHARED_PORTAL_ORIGIN;
  const externalBrowserUrl = showExternalOriginLink || isFileProto ? SHARED_PORTAL_ORIGIN : currentHttpsUrl;
  const canUseRedirectDirectly = !isFileProto && !isEmbeddedFrame;
  const shouldShowRedirectButton = canUseRedirectDirectly && (showRedirectBtn || isMobileOrTablet);

  const buildGoogleParams = () => {
    const hint = emailHint.trim();
    const params: Record<string, string> = { prompt: 'select_account' };
    if (hint) params.login_hint = hint;
    googleProvider.setCustomParameters(params);
  };

  const handleCopyPortalLink = async (urlToCopy: string) => {
    const ok = await copyTextUniversal(urlToCopy);
    setCopiedMsg(
      ok
        ? 'Tautan portal disalin! Tempel di Google Chrome / Safari.'
        : `Salin tautan ini: ${urlToCopy}`
    );
  };

  const handleGoogleSignIn = async () => {
    if (isFileProto) {
      setShowExternalOriginLink(true);
      onStatusChange(
        `Login Google hanya bisa dijalankan melalui alamat web https:// (${SHARED_PORTAL_ORIGIN}), tidak dari file lokal (${proto || 'file:'}).`,
        true
      );
      return;
    }

    // Call signInWithPopup synchronously in click stack before any await (required by iOS/iPadOS/macOS Safari)
    buildGoogleParams();
    safeSetSessionStorage('tka_pending_login_role', targetRole);
    safeRemoveSessionStorage('tka_pending_login_redirect');
    const popupPromise = signInWithPopup(auth, googleProvider, browserPopupRedirectResolver);

    setBusy(true);
    setCopiedMsg('');
    onStatusChange('', false);
    try {
      const cred = await popupPromise;
      if (cred?.user) {
        onAuthSuccess(cred.user);
      }
    } catch (err) {
      const { message, suggestRedirect, suggestExternalOrigin } = translateGoogleAuthError(
        err,
        SHARED_PORTAL_ORIGIN
      );
      if (suggestRedirect) setShowRedirectBtn(true);
      if (suggestExternalOrigin) setShowExternalOriginLink(true);
      onStatusChange(message, true);
    } finally {
      setBusy(false);
    }
  };

  const handleGoogleRedirect = async () => {
    if (isFileProto) {
      setShowExternalOriginLink(true);
      onStatusChange(
        `Login Google membutuhkan alamat https:// (${SHARED_PORTAL_ORIGIN}).`,
        true
      );
      return;
    }
    if (isEmbeddedFrame) {
      setShowExternalOriginLink(true);
      onStatusChange(
        'Halaman ini sedang dibuka di dalam frame pratinjau. Klik "Buka di Tab Browser Penuh" agar Login Google dapat dilanjutkan.',
        true
      );
      return;
    }
    setBusy(true);
    setCopiedMsg('');
    onStatusChange('Mengalihkan ke halaman Login Google...', false);
    buildGoogleParams();
    safeSetSessionStorage('tka_pending_login_role', targetRole);
    safeSetSessionStorage('tka_pending_login_redirect', '1');
    try {
      await signInWithRedirect(auth, googleProvider, browserPopupRedirectResolver);
    } catch (err) {
      safeRemoveSessionStorage('tka_pending_login_redirect');
      const { message, suggestExternalOrigin } = translateGoogleAuthError(err, SHARED_PORTAL_ORIGIN);
      if (suggestExternalOrigin) setShowExternalOriginLink(true);
      onStatusChange(message, true);
      setBusy(false);
    }
  };

  return (
    <div className="fixed inset-0 bg-slate-900/60 flex items-center justify-center p-4 z-[90] no-print">
      <div className="bg-white border border-slate-200 rounded-2xl p-5 max-w-md w-full shadow-xl modal-panel flex flex-col overscroll-contain">
        <div className="flex items-start justify-between gap-2 border-b border-slate-200 pb-3">
          <div>
            <h3 className="text-base font-extrabold text-slate-900">
              {isIsolatedMode ? 'Login Pengawas PID (Google)' : 'Login Pengelola TKA (Google)'}
            </h3>
            <p className="text-xs text-slate-500 mt-0.5">
              Pilih peran Anda lalu masuk dengan akun Google terdaftar.
            </p>
          </div>
          <button
            type="button"
            onClick={onClose}
            className="px-2.5 py-1.5 rounded-lg bg-slate-100 border border-slate-200 text-xs font-semibold text-slate-800 cursor-pointer shrink-0"
          >
            Tutup
          </button>
        </div>

        <div className="overflow-y-auto my-3 space-y-3">
          {isFileProto && (
            <div className="rounded-xl p-3 text-xs bg-red-50 border border-red-200 text-red-900 space-y-2">
              <div className="font-semibold">
                File dibuka secara lokal (<code>{proto || 'file:'}</code>). Buka portal melalui alamat web{' '}
                <code>https://</code> agar Login Google berfungsi di semua perangkat.
              </div>
              <div className="flex flex-wrap gap-1.5">
                <a
                  href={SHARED_PORTAL_ORIGIN}
                  target="_blank"
                  rel="noopener noreferrer"
                  className="inline-flex items-center px-2.5 py-1.5 rounded-lg bg-red-700 text-white text-[11px] font-bold hover:bg-red-800 no-underline"
                >
                  Buka Web Resmi →
                </a>
                <button
                  type="button"
                  onClick={() => handleCopyPortalLink(SHARED_PORTAL_ORIGIN)}
                  className="px-2.5 py-1.5 rounded-lg bg-white border border-red-300 text-red-900 text-[11px] font-bold cursor-pointer"
                >
                  Salin Link Web Resmi
                </button>
              </div>
            </div>
          )}

          {isInAppWebView && (
            <div className="rounded-xl p-3 text-xs bg-amber-50 border border-amber-200 text-amber-950 space-y-2">
              <div>
                <strong>Peramban In-App Terdeteksi:</strong> Aplikasi seperti WhatsApp/Telegram/Instagram memblokir Login Google (<em>disallowed_useragent</em>). Buka tautan portal di{' '}
                <strong>Google Chrome / Safari</strong>.
              </div>
              <div className="flex flex-wrap gap-1.5">
                <a
                  href={externalBrowserUrl}
                  target="_blank"
                  rel="noopener noreferrer"
                  className="inline-flex items-center px-2.5 py-1.5 rounded-lg bg-amber-700 text-white text-[11px] font-bold hover:bg-amber-800 no-underline"
                >
                  Buka di Chrome / Safari →
                </a>
                <button
                  type="button"
                  onClick={() => handleCopyPortalLink(externalBrowserUrl)}
                  className="px-2.5 py-1.5 rounded-lg bg-white border border-amber-300 text-amber-950 text-[11px] font-bold cursor-pointer"
                >
                  Salin Link Portal
                </button>
              </div>
            </div>
          )}

          <div>
            <label htmlFor="selLoginRole" className="block text-xs font-semibold text-slate-700 mb-1">
              Pilih Peran Login
            </label>
            <select
              id="selLoginRole"
              value={targetRole}
              onChange={(e) => {
                onTargetRoleChange(e.target.value as RoleCode);
                onStatusChange('', false);
              }}
              className="w-full px-3 py-2 border border-slate-200 rounded-lg text-sm bg-white"
            >
              <option value="SUPER_ADMIN">Super Admin (Pusat Kontrol — ILHAM S, S.IP., Gr)</option>
              <option value="ADMIN_SMKS">Admin SMKS (Khusus Input Soal SMKS GBN)</option>
              <option value="ADMIN_SMKS_UNIT">Admin SMKS Unit (Seluruh Tab SMKS GBN)</option>
              <option value="ADMIN_SMPS">Admin SMPS (Seluruh Tab SMPS GBN)</option>
              <option value="ADMIN_SDS">Admin SDS (Seluruh Tab SDS GBN)</option>
              <option value="OPERATOR_SMKS">Operator SMKS (Edit &amp; Koreksi SMKS)</option>
              <option value="OPERATOR_SMPS">Operator SMPS (Edit &amp; Koreksi SMPS)</option>
              <option value="OPERATOR_SDS">Operator SDS (Edit &amp; Koreksi SDS)</option>
            </select>
          </div>

          <div className="rounded-xl p-3 text-xs bg-teal-50 border border-teal-200 text-teal-900">
            <strong>{info.label}:</strong> {info.desc}
          </div>

          <div>
            <label htmlFor="inpLoginEmailHint" className="block text-xs font-semibold text-slate-700 mb-1">
              Email Google Terdaftar (Opsional)
            </label>
            <input
              id="inpLoginEmailHint"
              type="email"
              inputMode="email"
              autoComplete="email"
              autoCapitalize="none"
              spellCheck={false}
              maxLength={120}
              value={emailHint}
              onChange={(e) => setEmailHint(e.target.value)}
              placeholder="contoh: admin.smks@gmail.com"
              className="w-full px-3 py-2 border border-slate-200 rounded-lg text-sm"
            />
          </div>

          {statusMsg && (
            <div
              className={`rounded-xl p-3 text-xs border leading-relaxed space-y-2 ${
                statusIsErr
                  ? 'bg-red-50 border-red-200 text-red-800 font-semibold'
                  : 'bg-teal-50 border-teal-200 text-teal-900'
              }`}
            >
              <div>{statusMsg}</div>
              {(showExternalOriginLink || (statusIsErr && isEmbeddedFrame)) && !isFileProto && (
                <div className="flex flex-wrap gap-1.5 pt-1">
                  <a
                    href={externalBrowserUrl}
                    target="_blank"
                    rel="noopener noreferrer"
                    className="inline-flex items-center px-2.5 py-1.5 rounded-lg bg-slate-900 text-white text-[11px] font-bold hover:bg-slate-800 no-underline"
                  >
                    Buka di Tab Browser Penuh →
                  </a>
                  <button
                    type="button"
                    onClick={() => handleCopyPortalLink(externalBrowserUrl)}
                    className="px-2.5 py-1.5 rounded-lg bg-white border border-slate-300 text-slate-800 text-[11px] font-bold cursor-pointer"
                  >
                    Salin Link
                  </button>
                </div>
              )}
            </div>
          )}

          {copiedMsg && (
            <div className="rounded-lg px-3 py-2 text-[11px] font-semibold bg-emerald-50 border border-emerald-200 text-emerald-900">
              {copiedMsg}
            </div>
          )}
        </div>

        <div className="flex flex-wrap justify-end gap-2 border-t border-slate-200 pt-3">
          {isSignedIn && (
            <button
              type="button"
              onClick={async () => {
                try {
                  await signOut(auth);
                  onStatusChange('', false);
                } catch {
                  onStatusChange('Gagal keluar sesi saat ini. Coba muat ulang halaman.', true);
                }
              }}
              className="px-3.5 py-2 rounded-lg bg-slate-100 border border-slate-200 text-xs font-semibold text-slate-800 cursor-pointer"
            >
              Keluar / Ganti Akun
            </button>
          )}
          {shouldShowRedirectButton && (
            <button
              type="button"
              disabled={busy}
              onClick={handleGoogleRedirect}
              className="px-3.5 py-2 rounded-lg bg-indigo-50 border border-indigo-200 text-indigo-900 text-xs font-bold hover:bg-indigo-100 disabled:opacity-50 cursor-pointer"
            >
              Login Mode Redirect (HP/Tablet)
            </button>
          )}
          <button
            type="button"
            disabled={busy}
            onClick={handleGoogleSignIn}
            className="px-4 py-2 rounded-lg bg-teal-700 text-white text-xs font-bold hover:bg-teal-800 disabled:opacity-50 cursor-pointer"
          >
            {busy ? 'Menghubungkan...' : 'Masuk dengan Akun Google'}
          </button>
        </div>
      </div>
    </div>
  );
};

interface AkunModalProps {
  open: boolean;
  staffAccounts: StaffAccount[];
  actorId: string;
  onLog?: (unit: 'ALL' | 'SMKS' | 'SMPS' | 'SDS', action: string, detail: string) => Promise<void>;
  onOpenConfirm?: (title: string, desc: string, okLabel: string, fn: () => Promise<void>) => void;
  onClose: () => void;
  onToast: (msg: string, isErr?: boolean) => void;
}

export const AkunModal: React.FC<AkunModalProps> = ({
  open,
  staffAccounts,
  actorId,
  onLog,
  onOpenConfirm,
  onClose,
  onToast,
}) => {
  const [email, setEmail] = useState('');
  const [name, setName] = useState('');
  const [role, setRole] = useState<RoleCode>('ADMIN_SMPS');
  const [busy, setBusy] = useState(false);

  if (!open) return null;

  const handleSaveStaff = async () => {
    const cleanEmail = clampStr(email, 120).toLowerCase();
    const cleanName = clampStr(name, 120);
    if (!cleanEmail || !/^[^\s@]+@[^\s@]+\.[^\s@]+$/.test(cleanEmail) || !cleanName || !ROLES[role]) {
      onToast('Lengkapi email Google yang valid, nama lengkap, dan peran.', true);
      return;
    }
    if (isBootstrapEmail(cleanEmail)) {
      onToast('Akun Super Admin utama sudah aktif permanen.', true);
      return;
    }
    const did = toEmailDocId(cleanEmail);
    setBusy(true);
    try {
      const ref = doc(db, 'staff_accounts', did);
      const ex = await getDoc(ref);
      if (ex.exists()) {
        await updateDoc(ref, {
          name: cleanName,
          role,
          unit: ROLES[role].staffUnit,
          active: true,
          updatedBy: actorId,
          updatedAt: serverTimestamp(),
        });
      } else {
        await setDoc(ref, {
          email: cleanEmail,
          name: cleanName,
          role,
          unit: ROLES[role].staffUnit,
          active: true,
          createdBy: actorId,
          createdAt: serverTimestamp(),
          updatedBy: actorId,
          updatedAt: serverTimestamp(),
        });
      }
      setEmail('');
      setName('');
      onToast(`Akun ${cleanEmail} disimpan sebagai ${ROLES[role].shortLabel}.`);
    } catch (err) {
      handleFirestoreError(err, OperationType.WRITE, `staff_accounts/${did}`, false);
      onToast(`Gagal menyimpan akun: ${err instanceof Error ? err.message : String(err)}`, true);
    } finally {
      setBusy(false);
    }
  };

  return (
    <div className="fixed inset-0 bg-slate-900/60 flex items-center justify-center p-3 sm:p-4 z-[90] no-print">
      <div className="bg-white border border-slate-200 rounded-2xl p-4 sm:p-5 max-w-3xl w-full max-h-[92vh] flex flex-col shadow-xl">
        <div className="flex items-start justify-between gap-2 border-b border-slate-200 pb-3">
          <div>
            <h3 className="text-base font-extrabold text-slate-900">
              Kelola Akun Login Pengelola (Super Admin)
            </h3>
            <p className="text-xs text-slate-500 mt-0.5">
              Daftarkan akun Google Admin SMKS (Input Soal), Admin SMKS Unit / SMPS / SDS (Satuan Pendidikan), atau Operator SMKS/SMPS/SDS (akses edit tanpa hapus).
            </p>
          </div>
          <button
            type="button"
            onClick={onClose}
            className="px-3 py-1.5 rounded-lg bg-slate-100 border border-slate-200 text-xs font-semibold text-slate-800 cursor-pointer shrink-0"
          >
            Tutup
          </button>
        </div>

        <div className="overflow-y-auto my-3 space-y-3">
          <div className="grid grid-cols-1 sm:grid-cols-4 gap-2.5 items-end">
            <div>
              <label className="block text-xs font-semibold text-slate-700 mb-1">Email Google</label>
              <input
                type="email"
                maxLength={120}
                value={email}
                onChange={(e) => setEmail(e.target.value)}
                placeholder="contoh@gmail.com"
                className="w-full px-3 py-2 border border-slate-200 rounded-lg text-sm"
              />
            </div>
            <div>
              <label className="block text-xs font-semibold text-slate-700 mb-1">Nama Lengkap</label>
              <input
                type="text"
                maxLength={120}
                value={name}
                onChange={(e) => setName(e.target.value)}
                placeholder="Nama Admin / Operator"
                className="w-full px-3 py-2 border border-slate-200 rounded-lg text-sm"
              />
            </div>
            <div>
              <label className="block text-xs font-semibold text-slate-700 mb-1">Peran</label>
              <select
                value={role}
                onChange={(e) => setRole(e.target.value as RoleCode)}
                className="w-full px-3 py-2 border border-slate-200 rounded-lg text-sm bg-white"
              >
                <option value="ADMIN_SMKS">Admin SMKS (Input Soal)</option>
                <option value="ADMIN_SMKS_UNIT">Admin SMKS (Satuan Pendidikan)</option>
                <option value="ADMIN_SMPS">Admin SMPS</option>
                <option value="ADMIN_SDS">Admin SDS</option>
                <option value="OPERATOR_SMKS">Operator SMKS</option>
                <option value="OPERATOR_SMPS">Operator SMPS</option>
                <option value="OPERATOR_SDS">Operator SDS</option>
                <option value="SUPER_ADMIN">Super Admin</option>
              </select>
            </div>
            <button
              type="button"
              disabled={busy}
              onClick={handleSaveStaff}
              className="px-4 py-2 rounded-lg bg-teal-700 text-white text-xs font-bold hover:bg-teal-800 disabled:opacity-50 cursor-pointer h-[38px]"
            >
              {busy ? 'Menyimpan...' : '+ Simpan Akun'}
            </button>
          </div>

          <div className="overflow-x-auto border border-slate-200 rounded-xl">
            <table className="w-full text-xs sm:text-sm border-collapse">
              <thead>
                <tr className="bg-slate-100 text-slate-600 text-left text-[11px] uppercase">
                  <th className="px-3 py-2.5">Nama</th>
                  <th className="px-3 py-2.5">Email</th>
                  <th className="px-3 py-2.5">Peran</th>
                  <th className="px-3 py-2.5">Unit</th>
                  <th className="px-3 py-2.5">Status</th>
                  <th className="px-3 py-2.5 text-right">Aksi</th>
                </tr>
              </thead>
              <tbody className="divide-y divide-slate-200">
                {BOOTSTRAP_SUPER_ADMIN_EMAILS.map((bEmail, bIdx) => (
                  <tr key={bEmail} className="bg-emerald-50/70">
                    <td className="px-3 py-2 font-bold text-slate-900">
                      {bIdx === 0 ? 'Super Admin Utama' : 'ILHAM S, S.IP., Gr (Developer)'}
                    </td>
                    <td className="px-3 py-2 font-mono text-xs">{bEmail}</td>
                    <td className="px-3 py-2 font-bold">Super Admin</td>
                    <td className="px-3 py-2 font-semibold">ALL</td>
                    <td className="px-3 py-2 font-bold text-emerald-700">PERMANEN</td>
                    <td className="px-3 py-2 text-right text-slate-500">Pengendali Utama</td>
                  </tr>
                ))}
                {staffAccounts.map((acc) => {
                  const isSelf = isBootstrapEmail(acc.email);
                  return (
                    <tr key={acc.id}>
                      <td className="px-3 py-2 font-semibold">{acc.name}</td>
                      <td className="px-3 py-2 font-mono text-xs">{acc.email}</td>
                      <td className="px-3 py-2">
                        <select
                          disabled={isSelf}
                          value={ROLES[acc.role] ? acc.role : 'OPERATOR_SMPS'}
                          onChange={async (e) => {
                            const nr = e.target.value as RoleCode;
                            try {
                              await updateDoc(doc(db, 'staff_accounts', acc.id), {
                                role: nr,
                                unit: ROLES[nr].staffUnit,
                                updatedBy: actorId,
                                updatedAt: serverTimestamp(),
                              });
                              onToast(`Peran ${acc.email} diperbarui.`);
                            } catch (err) {
                              handleFirestoreError(err, OperationType.UPDATE, `staff_accounts/${acc.id}`, false);
                              onToast('Gagal mengubah peran.', true);
                            }
                          }}
                          className="px-2 py-1 border border-slate-200 rounded-md text-xs bg-white"
                        >
                          <option value="ADMIN_SMKS">Admin SMKS (Input Soal)</option>
                          <option value="ADMIN_SMKS_UNIT">Admin SMKS (Satuan Pendidikan)</option>
                          <option value="ADMIN_SMPS">Admin SMPS</option>
                          <option value="ADMIN_SDS">Admin SDS</option>
                          <option value="OPERATOR_SMKS">Operator SMKS</option>
                          <option value="OPERATOR_SMPS">Operator SMPS</option>
                          <option value="OPERATOR_SDS">Operator SDS</option>
                          <option value="SUPER_ADMIN">Super Admin</option>
                        </select>
                      </td>
                      <td className="px-3 py-2 font-bold">{acc.unit}</td>
                      <td className="px-3 py-2">
                        <button
                          type="button"
                          disabled={isSelf}
                          onClick={async () => {
                            try {
                              await updateDoc(doc(db, 'staff_accounts', acc.id), {
                                active: !acc.active,
                                updatedBy: actorId,
                                updatedAt: serverTimestamp(),
                              });
                              onToast('Status akun diperbarui.');
                            } catch (err) {
                              handleFirestoreError(err, OperationType.UPDATE, `staff_accounts/${acc.id}`, false);
                              onToast('Gagal memperbarui status.', true);
                            }
                          }}
                          className={`px-2.5 py-1 rounded-md text-xs font-bold cursor-pointer ${
                            acc.active
                              ? 'bg-green-100 text-green-800 border border-green-200'
                              : 'bg-red-100 text-red-800 border border-red-200'
                          }`}
                        >
                          {acc.active ? 'AKTIF' : 'NONAKTIF'}
                        </button>
                      </td>
                      <td className="px-3 py-2 text-right">
                        {!isSelf && (
                          <div className="inline-flex items-center gap-1.5">
                            <button
                              type="button"
                              onClick={async () => {
                                try {
                                  await deleteDoc(doc(db, 'staff_accounts', acc.id));
                                  onToast(`Akun ${acc.email} dihapus.`);
                                } catch (err) {
                                  handleFirestoreError(err, OperationType.DELETE, `staff_accounts/${acc.id}`, false);
                                  onToast('Gagal menghapus akun.', true);
                                }
                              }}
                              className="px-2.5 py-1 rounded-md bg-red-100 text-red-800 border border-red-200 text-xs font-bold cursor-pointer"
                            >
                              Hapus
                            </button>
                          </div>
                        )}
                      </td>
                    </tr>
                  );
                })}
              </tbody>
            </table>
          </div>
        </div>

        <div className="flex justify-end border-t border-slate-200 pt-3">
          <button
            type="button"
            onClick={onClose}
            className="px-4 py-2 rounded-lg bg-slate-100 border border-slate-200 text-xs font-semibold text-slate-800 cursor-pointer"
          >
            Selesai
          </button>
        </div>
      </div>
    </div>
  );
};

interface DownloadModalProps {
  open: boolean;
  canAccess: boolean;
  onLog?: (unit: 'ALL' | 'SMKS' | 'SMPS' | 'SDS', action: string, detail: string) => Promise<void>;
  onClose: () => void;
  onToast: (msg: string, isErr?: boolean) => void;
}

export const DownloadModal: React.FC<DownloadModalProps> = ({
  open,
  canAccess,
  onLog,
  onClose,
  onToast,
}) => {
  const isDevPreviewHost =
    typeof window !== 'undefined' && /^ais-dev-/i.test(window.location?.hostname || '');
  const [originMode, setOriginMode] = useState<'current' | 'shared' | 'firebase' | 'custom'>(() =>
    isDevPreviewHost ? 'shared' : 'current'
  );
  const [customOrigin, setCustomOrigin] = useState('');
  const [standaloneTemplate, setStandaloneTemplate] = useState<string | null>(null);
  const [savedFilesMap, setSavedFilesMap] = useState<Record<string, AllSourceSavedFileInfo>>({});
  const [savedBuiltAt, setSavedBuiltAt] = useState<string | null>(null);
  const [loadingStandalone, setLoadingStandalone] = useState(false);

  const sendAllSourceAudit = async (event: string, detail?: string) => {
    try {
      const token = await auth.currentUser?.getIdToken();
      if (token) {
        await fetch('/api/all-source/audit', {
          method: 'POST',
          headers: {
            'Content-Type': 'application/json',
            Authorization: `Bearer ${token}`,
          },
          body: JSON.stringify({ event, detail }),
        }).catch(() => {});
      }
      if (onLog) {
        await onLog('ALL', 'Akses ALL SOURCE', detail || event);
      }
    } catch {
      // Non-blocking audit
    }
  };

  useEffect(() => {
    if (!open || !canAccess) return;
    let active = true;
    setLoadingStandalone(true);
    void (async () => {
      try {
        const token = await auth.currentUser?.getIdToken();
        const [tpl, statusRes] = await Promise.all([
          fetchStandaloneHtmlTemplate(token),
          fetchAllSourceStatus(token),
        ]);
        if (active) {
          setStandaloneTemplate(tpl);
          if (statusRes?.files) {
            const map: Record<string, AllSourceSavedFileInfo> = {};
            statusRes.files.forEach((f) => {
              map[f.filename] = f;
            });
            setSavedFilesMap(map);
            setSavedBuiltAt(statusRes.builtAt || null);
          }
        }
        await sendAllSourceAudit('OPEN_ALL_SOURCE_MODAL', 'Super Admin membuka menu ALL SOURCE');
      } finally {
        if (active) setLoadingStandalone(false);
      }
    })();
    return () => {
      active = false;
    };
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [open, canAccess]);

  const resolvedOrigin = useMemo(() => {
    if (originMode === 'shared') return getLatestSharedOrigin();
    if (originMode === 'firebase') return FIREBASE_HOSTING_ORIGIN;
    if (originMode === 'custom') return getPortalOrigin(customOrigin);
    return getPortalOrigin();
  }, [originMode, customOrigin]);

  const htmlItems = useMemo(
    () => (open && canAccess ? getAllPortalHtmlDescriptors(resolvedOrigin) : []),
    [open, canAccess, resolvedOrigin]
  );

  if (!open || !canAccess) return null;

  const resolveItemHtml = async (item: (typeof htmlItems)[number]): Promise<string> => {
    const saved = savedFilesMap[item.filename];
    if (saved?.ready) {
      const token = await auth.currentUser?.getIdToken();
      const fromServer = await fetchSavedAllSourceHtml(item.filename, token);
      if (fromServer) return fromServer;
    }
    return standaloneTemplate
      ? buildStandaloneHtmlForTab(standaloneTemplate, item.key, Boolean(item.isolated))
      : buildPortalHtmlFile(item, resolvedOrigin);
  };

  const handleDownloadAllHtml = async () => {
    onToast(
      standaloneTemplate
        ? `Mengunduh ${htmlItems.length} file HTML terupdate dari ALL SOURCE...`
        : `Mengunduh ${htmlItems.length} berkas HTML ALL SOURCE...`
    );
    for (let idx = 0; idx < htmlItems.length; idx++) {
      const item = htmlItems[idx];
      const html = await resolveItemHtml(item);
      triggerBlobDownload(html, item.filename, 'text/html;charset=utf-8');
      if (idx < htmlItems.length - 1) {
        await new Promise((r) => window.setTimeout(r, 280));
      }
    }
    void sendAllSourceAudit('DOWNLOAD_ALL_SOURCE_BUNDLE', `Mengunduh paket ${htmlItems.length} file HTML`);
  };

  const handleCopyAllLinks = async () => {
    const lines = [
      `LINK PORTAL TERPADU TKA — YAYASAN GIAT BANGUN NEGERI (${resolvedOrigin})`,
      ...htmlItems.map((item) => `- ${item.badge} (${item.title}): ${item.url}`),
    ].join('\n');
    const ok = await copyTextUniversal(lines);
    if (ok) {
      void sendAllSourceAudit('COPY_ALL_LINKS', resolvedOrigin);
    }
    onToast(
      ok
        ? `Semua ${htmlItems.length} link HTML terbaru berhasil disalin.`
        : 'Gagal menyalin daftar link.',
      !ok
    );
  };

  return (
    <div className="fixed inset-0 bg-slate-900/65 backdrop-blur-[2px] flex items-center justify-center p-3 sm:p-4 z-[90] no-print">
      <div className="bg-white border border-slate-200 rounded-2xl p-4 sm:p-5 max-w-2xl w-full shadow-2xl modal-panel flex flex-col overscroll-contain">
        <div className="flex items-start justify-between gap-2 border-b border-slate-200 pb-3">
          <div>
            <h3 className="text-base font-extrabold text-slate-900">
              ALL SOURCE — Pusat Unduhan &amp; Link HTML Terbaru (Super Admin)
            </h3>
            <p className="text-xs text-slate-500 mt-0.5">
              Unduh berkas <strong>.html mandiri versi terbaru</strong>, salin tautan HTML resmi terbaru, atau buat aplikasi Windows <strong>.EXE Bridge Dapodik</strong>.
            </p>
          </div>
          <button
            type="button"
            onClick={onClose}
            className="px-3 py-1.5 rounded-lg bg-slate-100 border border-slate-200 text-xs font-semibold text-slate-800 cursor-pointer shrink-0"
          >
            Tutup
          </button>
        </div>

        <div className="overflow-y-auto my-3 space-y-2.5 pr-0.5">
          <div
            className={`rounded-xl p-3 text-xs border leading-relaxed ${
              standaloneTemplate
                ? 'bg-emerald-50 border-emerald-200 text-emerald-950'
                : 'bg-amber-50 border-amber-200 text-amber-950'
            }`}
          >
            {loadingStandalone ? (
              <span>Menyiapkan paket HTML aplikasi lengkap (termasuk modul Dapodik &amp; semua tab)...</span>
            ) : standaloneTemplate ? (
              <>
                <strong>Siap Dibuka di Semua Peramban &amp; Perangkat:</strong> Tombol <strong>Download HTML</strong> mengunduh file <code>.html</code> mandiri terbaru. Untuk membuka lewat tautan web (<code>ais-pre-...</code>), pastikan aplikasi di-<strong>Share Publik</strong> di AI Studio atau gunakan Firebase Hosting.
              </>
            ) : (
              <>
                <strong>Mode Tautan Peluncur:</strong> Paket standalone belum termuat; file HTML akan mengarahkan ke alamat web tujuan di bawah.
              </>
            )}
          </div>

          <div className="rounded-xl border border-slate-200 bg-slate-50 p-3 space-y-2">
            <div className="flex flex-wrap items-center justify-between gap-2">
              <div className="text-xs font-extrabold text-slate-800">
                Sumber Alamat Web untuk Link HTML Terbaru
              </div>
              <button
                type="button"
                onClick={() => void handleCopyAllLinks()}
                className="px-2.5 py-1 rounded-lg bg-slate-900 text-white text-[11px] font-bold hover:bg-slate-800 cursor-pointer whitespace-nowrap"
              >
                Salin Semua Link ({htmlItems.length})
              </button>
            </div>
            <div className="grid grid-cols-1 sm:grid-cols-2 gap-2">
              <select
                value={originMode}
                onChange={(e) => setOriginMode(e.target.value as 'current' | 'shared' | 'firebase' | 'custom')}
                className="w-full px-3 py-2 border border-slate-200 rounded-lg text-xs font-semibold bg-white"
              >
                <option value="shared">Shared App Terbaru (ais-pre-...)</option>
                <option value="current">Alamat Browser Saat Ini</option>
                <option value="firebase">Firebase Hosting (bamboo-temple-hw2pc.web.app)</option>
                <option value="custom">Alamat Domain Kustom...</option>
              </select>
              {originMode === 'custom' ? (
                <input
                  type="url"
                  value={customOrigin}
                  onChange={(e) => setCustomOrigin(e.target.value)}
                  placeholder="https://ujian.sekolahanda.sch.id"
                  className="w-full px-3 py-2 border border-slate-200 rounded-lg text-xs font-mono bg-white"
                />
              ) : (
                <div className="px-3 py-2 border border-slate-200 rounded-lg text-[11px] font-mono text-slate-700 bg-white truncate flex items-center select-all">
                  {resolvedOrigin}
                </div>
              )}
            </div>
          </div>

          <div className="flex flex-wrap items-center justify-between gap-2 bg-emerald-50 border border-emerald-200 rounded-xl p-3">
            <div className="text-xs text-emerald-950">
              <strong>Paket Lengkap HTML ({htmlItems.length} Berkas Terupdate Tersimpan di ALL SOURCE):</strong>{' '}
              Termasuk tab terpisah <strong>Portal Siswa Mandiri</strong> &amp; <strong>Layar Kontrol via PID</strong>{' '}
              tanpa tab lain, serta Portal Utama lengkap.
              {savedBuiltAt && (
                <span className="block text-[11px] text-emerald-800 mt-0.5 font-mono">
                  Terakhir dibangun: {new Date(savedBuiltAt).toLocaleString('id-ID')}
                </span>
              )}
            </div>
            <button
              type="button"
              disabled={loadingStandalone}
              onClick={() => void handleDownloadAllHtml()}
              className="px-3.5 py-2 rounded-lg bg-emerald-700 text-white text-xs font-bold hover:bg-emerald-800 disabled:opacity-50 cursor-pointer shrink-0"
            >
              {loadingStandalone ? 'Menyiapkan...' : 'Unduh Semua (.html)'}
            </button>
          </div>

          {htmlItems.map((item) => {
            const savedMeta = savedFilesMap[item.filename];
            const sizeMb = savedMeta?.sizeBytes
              ? `${(savedMeta.sizeBytes / (1024 * 1024)).toFixed(2)} MB`
              : '';
            return (
            <div
              key={item.key}
              className={`flex flex-col sm:flex-row sm:items-center justify-between gap-2.5 rounded-xl p-3 border ${
                item.isolated
                  ? 'border-indigo-300 bg-indigo-50/55'
                  : item.key === 'all'
                  ? 'border-teal-300 bg-teal-50/70'
                  : 'border-slate-200 bg-white'
              }`}
            >
              <div className="min-w-0 flex-1">
                <div className="flex items-center gap-2 flex-wrap">
                  <span
                    className={`text-[10px] font-extrabold tracking-wider uppercase ${
                      item.isolated ? 'text-indigo-800' : 'text-teal-800'
                    }`}
                  >
                    {item.badge}
                  </span>
                  <span className="text-slate-300" aria-hidden="true">·</span>
                  <span className="font-extrabold text-sm text-slate-900">{item.title}</span>
                </div>
                <div className="text-xs text-slate-600 mt-0.5">{item.desc}</div>
                <div className="font-mono text-[10px] text-slate-600 mt-1 truncate select-all">
                  {item.url}
                </div>
                <div className="font-mono text-[10px] text-slate-500 mt-0.5 truncate">
                  {item.filename}{' '}
                  {savedMeta?.ready
                    ? `· Tersimpan di ALL SOURCE${sizeMb ? ` (${sizeMb})` : ''}`
                    : standaloneTemplate
                    ? item.isolated
                      ? '· HTML Mandiri Terisolasi (Tanpa Tab Lain)'
                      : '· HTML Aplikasi Lengkap (Mandiri)'
                    : '· Mode Tautan Peluncur'}
                </div>
              </div>
              <div className="flex flex-wrap items-center gap-1.5 shrink-0">
                <button
                  type="button"
                  disabled={loadingStandalone}
                  onClick={() => {
                    void (async () => {
                      const html = await resolveItemHtml(item);
                      triggerBlobDownload(html, item.filename, 'text/html;charset=utf-8');
                      void sendAllSourceAudit('DOWNLOAD_ALL_SOURCE_FILE', item.filename);
                      onToast(`${item.filename} (versi terbaru) diunduh.`);
                    })();
                  }}
                  className="inline-flex items-center justify-center px-3 py-2 rounded-lg bg-teal-700 text-white text-xs font-bold hover:bg-teal-800 disabled:opacity-50 cursor-pointer whitespace-nowrap"
                >
                  {loadingStandalone ? 'Menyiapkan...' : 'Download HTML'}
                </button>
                <a
                  href={item.url}
                  target="_blank"
                  rel="noopener noreferrer"
                  className="inline-flex items-center justify-center px-3 py-2 rounded-lg bg-indigo-50 border border-indigo-200 text-xs font-bold text-indigo-900 hover:bg-indigo-100 no-underline whitespace-nowrap"
                >
                  Buka Tab ↗
                </a>
                <button
                  type="button"
                  onClick={async () => {
                    const ok = await copyTextUniversal(item.url);
                    onToast(ok ? `Tautan ${item.badge} disalin.` : 'Gagal menyalin tautan.', !ok);
                  }}
                  className="px-3 py-2 rounded-lg bg-slate-100 border border-slate-200 text-xs font-bold text-slate-800 hover:bg-slate-200 cursor-pointer whitespace-nowrap"
                >
                  Salin Link
                </button>
              </div>
            </div>
            );
          })}

          <div className="flex flex-wrap items-center justify-between gap-3 border border-teal-200 bg-teal-50/60 rounded-xl p-3">
            <div className="min-w-[200px] flex-1">
              <div className="font-extrabold text-sm text-slate-900">
                Aplikasi Windows (.EXE) Pembuat Kunci API &amp; Bridge Dapodik
              </div>
              <div className="text-xs text-slate-600 mt-0.5">
                Mengunduh <code>Buat_PortalTKA_DapodikSync_EXE.bat</code> yang mengompilasi <strong>PortalTKA_DapodikSync.exe</strong> langsung di Windows untuk membuat Kunci API &amp; sinkronisasi Token Web Service Dapodik lokal.
              </div>
            </div>
            <button
              type="button"
              onClick={() => {
                downloadDapodikExeBuilder(resolvedOrigin, 'SMKS');
                void sendAllSourceAudit('DOWNLOAD_DAPODIK_EXE_BUILDER', 'Buat_PortalTKA_DapodikSync_EXE.bat');
                onToast('Buat_PortalTKA_DapodikSync_EXE.bat berhasil diunduh.');
              }}
              className="px-3.5 py-2 rounded-lg bg-teal-700 text-white text-xs font-bold hover:bg-teal-800 cursor-pointer shrink-0"
            >
              Unduh Pembuat .EXE
            </button>
          </div>

          <div className="flex flex-wrap items-center justify-between gap-3 border border-slate-200 bg-slate-50 rounded-xl p-3">
            <div className="min-w-[200px] flex-1">
              <div className="font-extrabold text-sm text-slate-900">
                Peluncur ExamBrowser Chrome Kiosk (.bat Windows)
              </div>
              <div className="text-xs text-slate-600 mt-0.5">
                Membuka Portal Siswa langsung dalam mode kiosk layar penuh di Windows PC/Laptop.
              </div>
            </div>
            <button
              type="button"
              onClick={() => {
                downloadKioskBat();
                void sendAllSourceAudit('DOWNLOAD_KIOSK_BAT', 'ExamBrowser_Chrome_TKA.bat');
                onToast('ExamBrowser_Chrome_TKA.bat berhasil diunduh.');
              }}
              className="px-3.5 py-2 rounded-lg bg-indigo-700 text-white text-xs font-bold hover:bg-indigo-800 cursor-pointer shrink-0"
            >
              Unduh .BAT
            </button>
          </div>
        </div>

        <div className="flex justify-end border-t border-slate-200 pt-3">
          <button
            type="button"
            onClick={onClose}
            className="px-4 py-2 rounded-lg bg-slate-100 border border-slate-200 text-xs font-semibold text-slate-800 cursor-pointer"
          >
            Tutup
          </button>
        </div>
      </div>
    </div>
  );
};
