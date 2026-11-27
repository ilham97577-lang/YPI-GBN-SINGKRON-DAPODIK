import React, { useEffect, useMemo, useState } from 'react';
import {
  ArchiveRestore,
  CheckCircle2,
  CopyCheck,
  Database,
  Eye,
  History,
  Layers,
  RefreshCw,
  SearchCheck,
  ShieldAlert,
  Sparkles,
  Trash2,
} from 'lucide-react';
import {
  OPT_KEYS,
  safeGetStorage,
  safeSetStorage,
  type ExamSession,
  type Question,
  type Subject,
  type UnitCode,
} from '../types';
import {
  archiveDuplicateGroupsSafely,
  buildDedupeBackupPayload,
  type CheckHistoryEntry,
  type DedupeScanReport,
  type QuestionCheckItem,
  type QuestionCheckSummary,
  restoreArchivedQuestion,
  scanSubjectsForDuplicates,
} from '../utils/questionDedupe';
import { triggerBlobDownload } from '../utils/tkaActions';

interface QuestionCheckPanelProps {
  unit: UnitCode;
  actorId: string;
  canManage: boolean;
  denyReason?: string;
  activeSubject: Subject | null;
  unitSubjects: Subject[];
  sessions: ExamSession[];
  archivedQuestionsInSubject: Question[];
  checkItems: QuestionCheckItem[] | null;
  checkSummary: QuestionCheckSummary | null;
  checkBusy?: boolean;
  saveBusy?: boolean;
  onSaveVariation?: (item: QuestionCheckItem) => Promise<void>;
  onSaveBatchApproved?: (approvedSimilarIndices: Set<number>) => Promise<void>;
  onDismissCheckResult?: () => void;
  onQuestionsChanged?: () => Promise<void> | void;
  onOpenConfirm: (title: string, desc: string, okLabel: string, fn: () => Promise<void>) => void;
  onDeniedAction: (reason: string) => void;
  onToast: (msg: string, isErr?: boolean) => void;
  onLog?: (unit: UnitCode, action: string, detail: string) => Promise<void>;
}

const HISTORY_STORAGE_KEY = (u: UnitCode) => `tka_dedupe_history_v1_${u}`;

function formatAnswersLabel(q: {
  options: string[];
  answer: number;
  questionType?: string;
  correctAnswers?: number[];
}): string {
  const qt = q.questionType || 'pg';
  if (qt === 'pg_kompleks') {
    const arr = Array.isArray(q.correctAnswers) && q.correctAnswers.length ? q.correctAnswers : [q.answer];
    return arr.map((i) => OPT_KEYS[i] || String(i + 1)).join(', ');
  }
  if (qt === 'benar_salah') {
    return (q.options || [])
      .map((_, i) => `${OPT_KEYS[i] || i + 1}:${q.correctAnswers?.[i] === 1 ? 'B' : 'S'}`)
      .join(' ');
  }
  return OPT_KEYS[q.answer] || String((q.answer ?? 0) + 1);
}

function questionTypeLabel(qt?: string): string {
  if (qt === 'pg_kompleks') return 'PG Kompleks';
  if (qt === 'benar_salah') return 'Benar / Salah';
  return 'Pilihan Ganda';
}

export const QuestionCheckPanel: React.FC<QuestionCheckPanelProps> = ({
  unit,
  actorId,
  canManage,
  denyReason,
  activeSubject,
  unitSubjects,
  sessions,
  archivedQuestionsInSubject,
  checkItems,
  checkSummary,
  checkBusy = false,
  saveBusy = false,
  onSaveVariation,
  onSaveBatchApproved,
  onDismissCheckResult,
  onQuestionsChanged,
  onOpenConfirm,
  onDeniedAction,
  onToast,
  onLog,
}) => {
  const [scanBusy, setScanBusy] = useState(false);
  const [cleanBusy, setCleanBusy] = useState(false);
  const [restoreBusyId, setRestoreBusyId] = useState<string | null>(null);
  const [scanReport, setScanReport] = useState<DedupeScanReport | null>(null);
  const [activeSubTab, setActiveSubTab] = useState<'dedupe' | 'archive' | 'history'>('dedupe');
  const [approvedSimilarIndices, setApprovedSimilarIndices] = useState<Set<number>>(new Set());
  const [compareTarget, setCompareTarget] = useState<{
    title: string;
    leftLabel: string;
    leftText: string;
    leftImage?: string;
    leftOptions: string[];
    leftOptionImages?: string[];
    leftKey: string;
    leftType?: string;
    rightLabel: string;
    rightText: string;
    rightImage?: string;
    rightOptions: string[];
    rightOptionImages?: string[];
    rightKey: string;
    rightType?: string;
    scorePct: number;
  } | null>(null);

  const [history, setHistory] = useState<CheckHistoryEntry[]>(() => {
    try {
      const raw = safeGetStorage(HISTORY_STORAGE_KEY(unit), '[]');
      const parsed = JSON.parse(raw);
      return Array.isArray(parsed) ? parsed : [];
    } catch {
      return [];
    }
  });

  useEffect(() => {
    try {
      const raw = safeGetStorage(HISTORY_STORAGE_KEY(unit), '[]');
      const parsed = JSON.parse(raw);
      setHistory(Array.isArray(parsed) ? parsed : []);
    } catch {
      setHistory([]);
    }
    setScanReport(null);
  }, [unit]);

  useEffect(() => {
    setApprovedSimilarIndices(new Set());
  }, [checkItems]);

  const appendHistory = (entry: Omit<CheckHistoryEntry, 'id' | 'timestamp'>) => {
    const item: CheckHistoryEntry = {
      ...entry,
      id: `chk_${Date.now()}_${Math.random().toString(36).slice(2, 6)}`,
      timestamp: Date.now(),
    };
    setHistory((prev) => {
      const next = [item, ...prev].slice(0, 30);
      safeSetStorage(HISTORY_STORAGE_KEY(unit), JSON.stringify(next));
      return next;
    });
  };

  useEffect(() => {
    if (!checkSummary || !checkItems || checkItems.length === 0) return;
    appendHistory({
      unit,
      subjectLabel: activeSubject ? `${activeSubject.kelas} · ${activeSubject.subject}` : unit,
      action: 'PRE_SAVE_CHECK',
      summary: `Diperiksa ${checkSummary.checked} | Baru ${checkSummary.baru} | Sudah Ada ${checkSummary.sudahAda} | Duplikat ${checkSummary.duplikatIdentik} | Mirip ${checkSummary.soalMirip} | Tersimpan ${checkSummary.tersimpan}`,
      stats: {
        checked: checkSummary.checked,
        baru: checkSummary.baru,
        sudahAda: checkSummary.sudahAda,
        duplikat: checkSummary.duplikatIdentik,
        mirip: checkSummary.soalMirip,
        tersimpan: checkSummary.tersimpan,
      },
    });
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [checkSummary?.checked, checkSummary?.tersimpan]);

  const recapTotals = useMemo(() => {
    return history.reduce(
      (acc, h) => {
        acc.checked += h.stats.checked || 0;
        acc.saved += h.stats.tersimpan || 0;
        acc.archived += h.stats.archived || 0;
        acc.restored += h.stats.restored || 0;
        return acc;
      },
      { checked: 0, saved: 0, archived: 0, restored: 0 }
    );
  }, [history]);

  const runScan = async (scope: 'subject' | 'unit') => {
    if (!canManage) {
      return onDeniedAction(denyReason || 'Tidak memiliki izin memindai bank soal unit ini');
    }
    const targets =
      scope === 'subject'
        ? activeSubject
          ? [activeSubject]
          : []
        : unitSubjects;
    if (!targets.length) {
      return onToast('Pilih mata pelajaran terlebih dahulu untuk dipindai.', true);
    }
    setScanBusy(true);
    try {
      const scopeLabel =
        scope === 'subject' && activeSubject
          ? `${unit} · Kls ${activeSubject.kelas} · ${activeSubject.subject}`
          : `Seluruh Bank Soal ${unit} (${targets.length} mapel)`;
      const report = await scanSubjectsForDuplicates(targets, sessions, scopeLabel);
      setScanReport(report);
      appendHistory({
        unit,
        subjectLabel: scopeLabel,
        action: 'SCAN_BANK',
        summary: `Pindai ${report.totalActiveQuestions} soal aktif -> ${report.totalDuplicateDocs} duplikat identik, ${report.similarPairs.length} pasangan mirip`,
        stats: {
          checked: report.totalActiveQuestions,
          duplikat: report.totalDuplicateDocs,
          mirip: report.similarPairs.length,
        },
      });
      if (report.totalDuplicateDocs === 0 && report.similarPairs.length === 0) {
        onToast(`Pemindaian selesai: tidak ditemukan duplikat atau soal mirip (${report.totalActiveQuestions} soal diperiksa).`);
      } else {
        onToast(
          `Ditemukan ${report.totalDuplicateDocs} duplikat identik (${report.duplicateGroups.length} kelompok) & ${report.similarPairs.length} pasangan mirip.`
        );
      }
    } catch (err) {
      onToast(`Gagal memindai bank soal: ${err instanceof Error ? err.message : String(err)}`, true);
    } finally {
      setScanBusy(false);
    }
  };

  const handleCleanupDuplicates = () => {
    if (!canManage) {
      return onDeniedAction(denyReason || 'Tidak memiliki izin membersihkan duplikat unit ini');
    }
    if (!scanReport || scanReport.duplicateGroups.length === 0) {
      return onToast('Jalankan Deteksi Duplikat terlebih dahulu — belum ada kelompok duplikat identik.', true);
    }
    const eligibleGroups = scanReport.duplicateGroups.filter((g) => !g.hasOngoingSession);
    if (!eligibleGroups.length) {
      return onToast(
        'Semua mapel yang memiliki duplikat sedang memiliki sesi ujian berlangsung (ongoing). Tunggu hingga ujian selesai.',
        true
      );
    }
    const countToArchive = eligibleGroups.reduce((acc, g) => acc + g.duplicates.length, 0);
    onOpenConfirm(
      'Bersihkan Duplikat Identik Secara Aman?',
      `Sistem akan mengunduh cadangan JSON terlebih dahulu, mempertahankan 1 dokumen utama per kelompok, lalu mengarsipkan (soft-archive) ${countToArchive} dokumen duplikat identik tanpa menghapus riwayat ujian siswa. Soal mirip tidak akan dihapus.`,
      `Backup & Arsipkan ${countToArchive} Duplikat`,
      async () => {
        setCleanBusy(true);
        try {
          const backup = buildDedupeBackupPayload(scanReport, actorId);
          triggerBlobDownload(
            JSON.stringify(backup, null, 2),
            `backup_deduplikasi_${unit.toLowerCase()}_${new Date().toISOString().slice(0, 10)}.json`,
            'application/json;charset=utf-8'
          );

          const res = await archiveDuplicateGroupsSafely({
            groups: eligibleGroups,
            actorId,
          });

          appendHistory({
            unit,
            subjectLabel: scanReport.scopeLabel,
            action: 'CLEANUP_DEDUPE',
            summary: `Cadangan diunduh & ${res.archivedCount} duplikat diarsipkan pada ${res.affectedSubjects} mapel${res.skippedOngoingCount ? ` (${res.skippedOngoingCount} dilewati karena ujian aktif)` : ''}`,
            stats: {
              archived: res.archivedCount,
              duplikat: scanReport.totalDuplicateDocs,
            },
          });

          if (onLog) {
            await onLog(
              unit,
              'Bersihkan Duplikat Soal',
              `${res.archivedCount} duplikat diarsipkan (${scanReport.scopeLabel})`
            );
          }

          onToast(
            `Berhasil mengarsipkan ${res.archivedCount} soal duplikat identik (cadangan JSON otomatis diunduh).`
          );

          if (onQuestionsChanged) await onQuestionsChanged();
          // Re-scan to refresh report cleanly
          const targets = activeSubject ? [activeSubject] : unitSubjects;
          const refreshed = await scanSubjectsForDuplicates(targets, sessions, scanReport.scopeLabel);
          setScanReport(refreshed);
        } catch (err) {
          onToast(`Gagal membersihkan duplikat: ${err instanceof Error ? err.message : String(err)}`, true);
        } finally {
          setCleanBusy(false);
        }
      }
    );
  };

  const handleRestore = async (q: Question) => {
    if (!canManage) {
      return onDeniedAction(denyReason || 'Tidak memiliki izin memulihkan arsip soal');
    }
    setRestoreBusyId(q.id);
    try {
      const nextCount = await restoreArchivedQuestion({
        subjectId: q.subjectId,
        questionId: q.id,
        actorId,
      });
      appendHistory({
        unit,
        subjectLabel: activeSubject ? `${activeSubject.kelas} · ${activeSubject.subject}` : q.subjectId,
        action: 'RESTORE_ARCHIVE',
        summary: `Soal ${q.id} dipulihkan dari arsip (total aktif kini ${nextCount})`,
        stats: { restored: 1 },
      });
      if (onLog) {
        await onLog(unit, 'Pulihkan Soal Arsip', `Soal ${q.id} dipulihkan ke mapel ${q.subjectId}`);
      }
      onToast(`Soal ${q.id} berhasil dipulihkan ke bank soal aktif.`);
      if (onQuestionsChanged) await onQuestionsChanged();
    } catch (err) {
      onToast(`Gagal memulihkan soal: ${err instanceof Error ? err.message : String(err)}`, true);
    } finally {
      setRestoreBusyId(null);
    }
  };

  const toggleSimilarApproval = (idx: number) => {
    setApprovedSimilarIndices((prev) => {
      const next = new Set(prev);
      if (next.has(idx)) next.delete(idx);
      else next.add(idx);
      return next;
    });
  };

  return (
    <div className="space-y-3">
      {/* Live Pre-Save Firebase Check Status Card */}
      {(checkBusy || saveBusy || (checkItems && checkSummary)) && (
        <div className="bg-white border-2 border-indigo-200 rounded-2xl p-4 shadow-sm space-y-3">
          <div className="flex flex-wrap items-center justify-between gap-2 border-b border-slate-200 pb-2.5">
            <div className="flex items-center gap-2 min-w-0">
              <Database className="w-4 h-4 text-indigo-700 shrink-0" />
              <h4 className="text-sm font-extrabold text-slate-900 truncate">
                {checkBusy
                  ? 'Memeriksa database Firebase...'
                  : saveBusy
                  ? 'Menyimpan ke Firebase...'
                  : 'Hasil Pemeriksaan Soal Firebase'}
              </h4>
            </div>
            {onDismissCheckResult && !checkBusy && !saveBusy && (
              <button
                type="button"
                onClick={onDismissCheckResult}
                className="px-2.5 py-1 rounded-lg bg-slate-100 border border-slate-200 text-[11px] font-bold text-slate-700 hover:bg-slate-200 cursor-pointer"
              >
                Tutup Ringkasan
              </button>
            )}
          </div>

          {checkSummary && (
            <div className="grid grid-cols-2 sm:grid-cols-3 lg:grid-cols-6 gap-2">
              <div className="rounded-xl bg-slate-50 border border-slate-200 px-3 py-2">
                <div className="text-[10px] font-bold uppercase text-slate-500">Diperiksa</div>
                <div className="text-lg font-extrabold text-slate-900 font-mono">{checkSummary.checked}</div>
              </div>
              <div className="rounded-xl bg-emerald-50 border border-emerald-200 px-3 py-2">
                <div className="text-[10px] font-bold uppercase text-emerald-700">Soal Baru</div>
                <div className="text-lg font-extrabold text-emerald-800 font-mono">{checkSummary.baru}</div>
              </div>
              <div className="rounded-xl bg-sky-50 border border-sky-200 px-3 py-2">
                <div className="text-[10px] font-bold uppercase text-sky-700">Sudah Ada</div>
                <div className="text-lg font-extrabold text-sky-800 font-mono">{checkSummary.sudahAda}</div>
              </div>
              <div className="rounded-xl bg-red-50 border border-red-200 px-3 py-2">
                <div className="text-[10px] font-bold uppercase text-red-700">Duplikat Identik</div>
                <div className="text-lg font-extrabold text-red-800 font-mono">
                  {checkSummary.duplikatIdentik}
                </div>
              </div>
              <div className="rounded-xl bg-amber-50 border border-amber-200 px-3 py-2">
                <div className="text-[10px] font-bold uppercase text-amber-800">Soal Mirip</div>
                <div className="text-lg font-extrabold text-amber-900 font-mono">{checkSummary.soalMirip}</div>
              </div>
              <div className="rounded-xl bg-teal-50 border border-teal-200 px-3 py-2">
                <div className="text-[10px] font-bold uppercase text-teal-800">Tersimpan</div>
                <div className="text-lg font-extrabold text-teal-900 font-mono">{checkSummary.tersimpan}</div>
              </div>
            </div>
          )}

          {checkItems && checkItems.length > 0 && (
            <div className="max-h-72 overflow-y-auto space-y-2 pr-1">
              {checkItems.map((item) => {
                const badgeCls =
                  item.status === 'SOAL BARU'
                    ? 'bg-emerald-100 text-emerald-900 border-emerald-300'
                    : item.status === 'SOAL SUDAH ADA'
                    ? 'bg-sky-100 text-sky-900 border-sky-300'
                    : item.status === 'DUPLIKAT IDENTIK'
                    ? 'bg-red-100 text-red-900 border-red-300'
                    : 'bg-amber-100 text-amber-950 border-amber-300';

                return (
                  <div
                    key={`${item.index}_${item.questionHash}`}
                    className="rounded-xl border border-slate-200 bg-slate-50/70 p-2.5 flex flex-col sm:flex-row sm:items-center justify-between gap-2"
                  >
                    <div className="min-w-0 flex-1 space-y-1">
                      <div className="flex flex-wrap items-center gap-1.5">
                        <span className={`px-2 py-0.5 rounded-md border text-[10px] font-extrabold ${badgeCls}`}>
                          {item.status}
                        </span>
                        <span className="px-2 py-0.5 rounded-md bg-slate-200 text-slate-800 text-[10px] font-bold">
                          {questionTypeLabel(item.questionType)}
                        </span>
                        {item.saved && (
                          <span className="px-2 py-0.5 rounded-md bg-teal-700 text-white text-[10px] font-bold">
                            Tersimpan ({item.savedId})
                          </span>
                        )}
                      </div>
                      <div className="text-xs font-semibold text-slate-900 break-words line-clamp-2">
                        #{item.index + 1} · {item.draft.text}
                      </div>
                      <div className="text-[11px] text-slate-600">{item.reason}</div>
                    </div>

                    <div className="flex flex-wrap items-center gap-1.5 shrink-0">
                      {item.matchedRef && (
                        <button
                          type="button"
                          onClick={() =>
                            setCompareTarget({
                              title: `Perbandingan Pemeriksaan — ${item.status}`,
                              leftLabel: 'Soal yang Diinput',
                              leftText: item.draft.text,
                              leftImage: item.draft.questionImageUrl,
                              leftOptions: item.draft.options,
                              leftOptionImages: item.draft.optionImages,
                              leftKey: formatAnswersLabel({
                                options: item.draft.options,
                                answer: item.draft.answer,
                                questionType: item.questionType,
                                correctAnswers: item.draft.correctAnswers,
                              }),
                              leftType: questionTypeLabel(item.questionType),
                              rightLabel: `Referensi Firebase (#${(item.matchedRef!.order ?? 0) + 1} · ${item.matchedRef!.id})`,
                              rightText: item.matchedRef!.text,
                              rightImage: item.matchedRef!.questionImageUrl,
                              rightOptions: item.matchedRef!.options,
                              rightOptionImages: item.matchedRef!.optionImages,
                              rightKey: formatAnswersLabel(item.matchedRef!),
                              rightType: questionTypeLabel(item.matchedRef!.questionType),
                              scorePct: Math.round(item.similarityScore * 100),
                            })
                          }
                          className="inline-flex items-center gap-1 px-2.5 py-1.5 rounded-lg bg-white border border-slate-300 text-[11px] font-bold text-slate-800 hover:bg-slate-100 cursor-pointer"
                        >
                          <Eye className="w-3.5 h-3.5" />
                          <span>Lihat Soal Serupa</span>
                        </button>
                      )}

                      {item.status === 'SOAL MIRIP' && !item.saved && onSaveVariation && checkItems.length === 1 && (
                        <button
                          type="button"
                          disabled={saveBusy}
                          onClick={() => void onSaveVariation(item)}
                          className="inline-flex items-center gap-1 px-2.5 py-1.5 rounded-lg bg-amber-600 text-white text-[11px] font-bold hover:bg-amber-700 disabled:opacity-50 cursor-pointer"
                        >
                          <Sparkles className="w-3.5 h-3.5" />
                          <span>Tetap Simpan Sebagai Variasi Soal</span>
                        </button>
                      )}

                      {item.status === 'SOAL MIRIP' && !item.saved && checkItems.length > 1 && (
                        <label className="inline-flex items-center gap-1.5 px-2.5 py-1.5 rounded-lg bg-amber-50 border border-amber-300 text-[11px] font-bold text-amber-950 cursor-pointer">
                          <input
                            type="checkbox"
                            checked={approvedSimilarIndices.has(item.index)}
                            onChange={() => toggleSimilarApproval(item.index)}
                          />
                          <span>Simpan sebagai variasi</span>
                        </label>
                      )}
                    </div>
                  </div>
                );
              })}
            </div>
          )}

          {checkItems &&
            checkItems.length > 1 &&
            onSaveBatchApproved &&
            checkItems.some(
              (x) => !x.saved && (x.status === 'SOAL BARU' || (x.status === 'SOAL MIRIP' && approvedSimilarIndices.has(x.index)))
            ) && (
              <div className="flex flex-wrap items-center justify-between gap-2 pt-2 border-t border-slate-200">
                <div className="text-xs text-slate-600">
                  Klik tombol di samping untuk menyimpan soal baru
                  {approvedSimilarIndices.size > 0
                    ? ` beserta ${approvedSimilarIndices.size} variasi soal mirip yang disetujui.`
                    : '.'}
                </div>
                <button
                  type="button"
                  disabled={saveBusy}
                  onClick={() => void onSaveBatchApproved(approvedSimilarIndices)}
                  className="px-4 py-2 rounded-xl bg-teal-700 text-white text-xs font-extrabold hover:bg-teal-800 disabled:opacity-50 cursor-pointer"
                >
                  {saveBusy ? 'Menyimpan ke Firebase...' : 'Simpan Soal Lolos Pemeriksaan ke Firebase'}
                </button>
              </div>
            )}
        </div>
      )}

      {/* Main Deduplication & Archive Panel */}
      <div className="bg-white border border-slate-200 rounded-2xl p-4 shadow-sm space-y-3">
        <div className="flex flex-col lg:flex-row lg:items-center justify-between gap-3 border-b border-slate-200 pb-3">
          <div>
            <h3 className="text-sm sm:text-base font-extrabold text-slate-900 flex items-center gap-2">
              <CopyCheck className="w-4 h-4 text-teal-700 shrink-0" />
              <span>Deteksi &amp; Bersihkan Soal Duplikat Firebase</span>
            </h3>
            <p className="text-xs text-slate-500 mt-0.5">
              Pindai duplikat identik dan soal mirip pada bank soal {unit}. Pembersihan menggunakan arsip aman (soft-archive) dengan cadangan otomatis tanpa menghapus riwayat ujian siswa.
            </p>
          </div>
          <div className="flex flex-wrap items-center gap-1.5 shrink-0">
            <button
              type="button"
              disabled={scanBusy || cleanBusy || !activeSubject}
              onClick={() => void runScan('subject')}
              className="inline-flex items-center gap-1.5 px-3 py-2 rounded-xl bg-indigo-50 border border-indigo-200 text-indigo-900 text-xs font-bold hover:bg-indigo-100 disabled:opacity-45 cursor-pointer"
            >
              <SearchCheck className="w-3.5 h-3.5" />
              <span>{scanBusy ? 'Memindai...' : 'Deteksi Duplikat (Mapel Aktif)'}</span>
            </button>
            <button
              type="button"
              disabled={scanBusy || cleanBusy || unitSubjects.length === 0}
              onClick={() => void runScan('unit')}
              className="inline-flex items-center gap-1.5 px-3 py-2 rounded-xl bg-slate-900 text-white text-xs font-bold hover:bg-slate-800 disabled:opacity-45 cursor-pointer"
            >
              <Layers className="w-3.5 h-3.5" />
              <span>{scanBusy ? 'Memindai...' : `Deteksi Bank ${unit} (${unitSubjects.length} Mapel)`}</span>
            </button>
          </div>
        </div>

        {/* Sub-tabs */}
        <div className="flex flex-wrap items-center gap-1.5">
          <button
            type="button"
            onClick={() => setActiveSubTab('dedupe')}
            className={`px-3 py-1.5 rounded-lg text-xs font-bold border cursor-pointer ${
              activeSubTab === 'dedupe'
                ? 'bg-teal-700 text-white border-teal-700'
                : 'bg-slate-50 text-slate-700 border-slate-200 hover:bg-slate-100'
            }`}
          >
            Laporan &amp; Pembersihan
            {scanReport && scanReport.totalDuplicateDocs > 0 ? ` (${scanReport.totalDuplicateDocs})` : ''}
          </button>
          <button
            type="button"
            onClick={() => setActiveSubTab('archive')}
            className={`inline-flex items-center gap-1 px-3 py-1.5 rounded-lg text-xs font-bold border cursor-pointer ${
              activeSubTab === 'archive'
                ? 'bg-teal-700 text-white border-teal-700'
                : 'bg-slate-50 text-slate-700 border-slate-200 hover:bg-slate-100'
            }`}
          >
            <ArchiveRestore className="w-3.5 h-3.5" />
            <span>Arsip &amp; Pemulihan ({archivedQuestionsInSubject.length})</span>
          </button>
          <button
            type="button"
            onClick={() => setActiveSubTab('history')}
            className={`inline-flex items-center gap-1 px-3 py-1.5 rounded-lg text-xs font-bold border cursor-pointer ${
              activeSubTab === 'history'
                ? 'bg-teal-700 text-white border-teal-700'
                : 'bg-slate-50 text-slate-700 border-slate-200 hover:bg-slate-100'
            }`}
          >
            <History className="w-3.5 h-3.5" />
            <span>Riwayat &amp; Rekapitulasi ({history.length})</span>
          </button>
        </div>

        {activeSubTab === 'dedupe' && (
          <div className="space-y-3">
            {!scanReport ? (
              <div className="rounded-xl bg-slate-50 border border-slate-200 p-4 text-xs text-slate-600 text-center">
                Klik <strong>Deteksi Duplikat</strong> untuk memeriksa butir soal yang sama persis maupun hampir mirip di database Firebase.
              </div>
            ) : (
              <>
                <div className="grid grid-cols-2 sm:grid-cols-5 gap-2">
                  <div className="rounded-xl bg-slate-50 border border-slate-200 p-2.5">
                    <div className="text-[10px] font-bold uppercase text-slate-500">Mapel Dipindai</div>
                    <div className="text-base font-extrabold font-mono text-slate-900">{scanReport.totalSubjects}</div>
                  </div>
                  <div className="rounded-xl bg-slate-50 border border-slate-200 p-2.5">
                    <div className="text-[10px] font-bold uppercase text-slate-500">Soal Aktif</div>
                    <div className="text-base font-extrabold font-mono text-slate-900">
                      {scanReport.totalActiveQuestions}
                    </div>
                  </div>
                  <div className="rounded-xl bg-red-50 border border-red-200 p-2.5">
                    <div className="text-[10px] font-bold uppercase text-red-700">Duplikat Identik</div>
                    <div className="text-base font-extrabold font-mono text-red-800">
                      {scanReport.totalDuplicateDocs}
                    </div>
                  </div>
                  <div className="rounded-xl bg-amber-50 border border-amber-200 p-2.5">
                    <div className="text-[10px] font-bold uppercase text-amber-800">Pasangan Mirip</div>
                    <div className="text-base font-extrabold font-mono text-amber-900">
                      {scanReport.similarPairs.length}
                    </div>
                  </div>
                  <div className="rounded-xl bg-indigo-50 border border-indigo-200 p-2.5">
                    <div className="text-[10px] font-bold uppercase text-indigo-700">Sudah Diarsipkan</div>
                    <div className="text-base font-extrabold font-mono text-indigo-900">
                      {scanReport.totalArchivedQuestions}
                    </div>
                  </div>
                </div>

                {scanReport.blockedSubjectsByOngoing.length > 0 && (
                  <div className="rounded-xl bg-amber-50 border border-amber-300 p-3 text-xs text-amber-950 flex items-start gap-2">
                    <ShieldAlert className="w-4 h-4 text-amber-700 shrink-0 mt-0.5" />
                    <div>
                      <strong>Perlindungan Ujian Aktif:</strong> Mapel{' '}
                      {scanReport.blockedSubjectsByOngoing.map((b) => `${b.subjectName} (${b.kelas})`).join(', ')} sedang memiliki sesi ujian berlangsung (<em>ongoing</em>). Pembersihan ditangguhkan sampai sesi ujian selesai agar nomor soal siswa tidak bergeser.
                    </div>
                  </div>
                )}

                {scanReport.duplicateGroups.length > 0 ? (
                  <div className="space-y-2.5">
                    <div className="flex flex-wrap items-center justify-between gap-2 bg-red-50 border border-red-200 rounded-xl p-3">
                      <div className="text-xs text-red-950">
                        <strong>{scanReport.duplicateGroups.length} kelompok duplikat identik</strong> ({scanReport.totalDuplicateDocs} dokumen ganda siap diarsipkan, mempertahankan dokumen utama &amp; menjaga riwayat ujian).
                      </div>
                      <button
                        type="button"
                        disabled={cleanBusy}
                        onClick={handleCleanupDuplicates}
                        className="inline-flex items-center gap-1.5 px-3.5 py-2 rounded-xl bg-red-700 text-white text-xs font-extrabold hover:bg-red-800 disabled:opacity-50 cursor-pointer shrink-0"
                      >
                        <Trash2 className="w-3.5 h-3.5" />
                        <span>{cleanBusy ? 'Membersihkan...' : 'Deteksi & Bersihkan Soal Duplikat'}</span>
                      </button>
                    </div>

                    <div className="max-h-64 overflow-y-auto space-y-2 pr-1">
                      {scanReport.duplicateGroups.map((grp) => (
                        <div
                          key={`${grp.subjectId}_${grp.questionHash}`}
                          className="rounded-xl border border-slate-200 bg-slate-50 p-3 text-xs space-y-1.5"
                        >
                          <div className="flex flex-wrap items-center justify-between gap-2">
                            <div className="font-extrabold text-slate-900">
                              [{grp.unit}] {grp.kelas} · {grp.subjectName} · {questionTypeLabel(grp.questionType)}
                            </div>
                            <div className="flex items-center gap-1.5">
                              {grp.linkedSessionCount > 0 && (
                                <span className="px-2 py-0.5 rounded bg-indigo-100 text-indigo-900 text-[10px] font-bold">
                                  {grp.linkedSessionCount} riwayat sesi aman
                                </span>
                              )}
                              {grp.hasOngoingSession && (
                                <span className="px-2 py-0.5 rounded bg-amber-200 text-amber-950 text-[10px] font-extrabold">
                                  Ujian Ongoing — Dilindungi
                                </span>
                              )}
                            </div>
                          </div>
                          <div className="text-slate-700 break-words">{grp.canonical.text}</div>
                          <div className="flex flex-wrap items-center gap-2 text-[11px]">
                            <span className="inline-flex items-center gap-1 px-2 py-0.5 rounded bg-emerald-100 text-emerald-900 font-bold">
                              <CheckCircle2 className="w-3 h-3" />
                              Pertahankan Utama: {grp.canonical.id} (#{(grp.canonical.order ?? 0) + 1})
                            </span>
                            <span className="px-2 py-0.5 rounded bg-red-100 text-red-900 font-bold">
                              Arsipkan Duplikat: {grp.duplicates.map((d) => `${d.id} (#${(d.order ?? 0) + 1})`).join(', ')}
                            </span>
                          </div>
                        </div>
                      ))}
                    </div>
                  </div>
                ) : (
                  <div className="rounded-xl bg-emerald-50 border border-emerald-200 p-3 text-xs font-semibold text-emerald-900 flex items-center gap-2">
                    <CheckCircle2 className="w-4 h-4 text-emerald-700 shrink-0" />
                    <span>Tidak ditemukan duplikat identik pada cakupan {scanReport.scopeLabel}.</span>
                  </div>
                )}

                {scanReport.similarPairs.length > 0 && (
                  <div className="space-y-2 pt-1">
                    <div className="text-xs font-extrabold text-amber-900">
                      Soal Mirip (Tingkat 2 — Tidak Dihapus Otomatis, Silakan Tinjau):
                    </div>
                    <div className="max-h-56 overflow-y-auto space-y-2 pr-1">
                      {scanReport.similarPairs.map((pair, idx) => (
                        <div
                          key={`${pair.qA.id}_${pair.qB.id}_${idx}`}
                          className="rounded-xl border border-amber-200 bg-amber-50/60 p-2.5 flex flex-col sm:flex-row sm:items-center justify-between gap-2 text-xs"
                        >
                          <div className="min-w-0 flex-1 space-y-0.5">
                            <div className="font-bold text-amber-950">
                              [{pair.unit}] {pair.kelas} · {pair.subjectName} — Kemiripan {Math.round(pair.similarityScore * 100)}%
                            </div>
                            <div className="text-slate-700 truncate">
                              #{(pair.qA.order ?? 0) + 1} ({pair.qA.id}): {pair.qA.text}
                            </div>
                            <div className="text-slate-700 truncate">
                              #{(pair.qB.order ?? 0) + 1} ({pair.qB.id}): {pair.qB.text}
                            </div>
                          </div>
                          <button
                            type="button"
                            onClick={() =>
                              setCompareTarget({
                                title: `Perbandingan Soal Mirip — ${pair.subjectName} (${pair.kelas})`,
                                leftLabel: `Soal A (#${(pair.qA.order ?? 0) + 1} · ${pair.qA.id})`,
                                leftText: pair.qA.text,
                                leftImage: pair.qA.questionImageUrl,
                                leftOptions: pair.qA.options,
                                leftOptionImages: pair.qA.optionImages,
                                leftKey: formatAnswersLabel(pair.qA),
                                leftType: questionTypeLabel(pair.qA.questionType),
                                rightLabel: `Soal B (#${(pair.qB.order ?? 0) + 1} · ${pair.qB.id})`,
                                rightText: pair.qB.text,
                                rightImage: pair.qB.questionImageUrl,
                                rightOptions: pair.qB.options,
                                rightOptionImages: pair.qB.optionImages,
                                rightKey: formatAnswersLabel(pair.qB),
                                rightType: questionTypeLabel(pair.qB.questionType),
                                scorePct: Math.round(pair.similarityScore * 100),
                              })
                            }
                            className="inline-flex items-center gap-1 px-2.5 py-1.5 rounded-lg bg-white border border-amber-300 text-amber-950 text-[11px] font-bold hover:bg-amber-100 cursor-pointer shrink-0"
                          >
                            <Eye className="w-3.5 h-3.5" />
                            <span>Lihat Soal Serupa</span>
                          </button>
                        </div>
                      ))}
                    </div>
                  </div>
                )}
              </>
            )}
          </div>
        )}

        {activeSubTab === 'archive' && (
          <div className="space-y-2">
            {archivedQuestionsInSubject.length === 0 ? (
              <div className="rounded-xl bg-slate-50 border border-slate-200 p-4 text-xs text-slate-500 text-center">
                Belum ada soal arsip pada mata pelajaran aktif ini.
              </div>
            ) : (
              <div className="max-h-72 overflow-y-auto space-y-2 pr-1">
                {archivedQuestionsInSubject.map((aq) => (
                  <div
                    key={aq.id}
                    className="rounded-xl border border-slate-200 bg-slate-50 p-3 flex flex-col sm:flex-row sm:items-center justify-between gap-2 text-xs"
                  >
                    <div className="min-w-0 flex-1 space-y-1">
                      <div className="flex flex-wrap items-center gap-1.5">
                        <span className="px-2 py-0.5 rounded bg-slate-200 text-slate-800 font-mono text-[10px] font-bold">
                          {aq.id}
                        </span>
                        {aq.canonicalQuestionId && (
                          <span className="px-2 py-0.5 rounded bg-indigo-100 text-indigo-900 text-[10px] font-bold">
                            Digabung ke: {aq.canonicalQuestionId}
                          </span>
                        )}
                        {aq.archivedAt ? (
                          <span className="text-[10px] text-slate-500">
                            Diarsipkan {new Date(aq.archivedAt).toLocaleString('id-ID')}
                            {aq.archivedBy ? ` oleh ${aq.archivedBy}` : ''}
                          </span>
                        ) : null}
                      </div>
                      <div className="font-semibold text-slate-900 break-words">{aq.text}</div>
                    </div>
                    <button
                      type="button"
                      disabled={restoreBusyId === aq.id}
                      onClick={() => void handleRestore(aq)}
                      className="inline-flex items-center gap-1.5 px-3 py-1.5 rounded-lg bg-teal-700 text-white text-xs font-bold hover:bg-teal-800 disabled:opacity-50 cursor-pointer shrink-0"
                    >
                      <RefreshCw className={`w-3.5 h-3.5 ${restoreBusyId === aq.id ? 'animate-spin' : ''}`} />
                      <span>{restoreBusyId === aq.id ? 'Memulihkan...' : 'Pulihkan Soal'}</span>
                    </button>
                  </div>
                ))}
              </div>
            )}
          </div>
        )}

        {activeSubTab === 'history' && (
          <div className="space-y-2.5">
            <div className="grid grid-cols-2 sm:grid-cols-4 gap-2">
              <div className="rounded-xl bg-slate-50 border border-slate-200 p-2.5">
                <div className="text-[10px] font-bold uppercase text-slate-500">Total Diperiksa</div>
                <div className="text-base font-extrabold font-mono text-slate-900">{recapTotals.checked}</div>
              </div>
              <div className="rounded-xl bg-emerald-50 border border-emerald-200 p-2.5">
                <div className="text-[10px] font-bold uppercase text-emerald-700">Total Disimpan</div>
                <div className="text-base font-extrabold font-mono text-emerald-800">{recapTotals.saved}</div>
              </div>
              <div className="rounded-xl bg-indigo-50 border border-indigo-200 p-2.5">
                <div className="text-[10px] font-bold uppercase text-indigo-700">Total Diarsipkan</div>
                <div className="text-base font-extrabold font-mono text-indigo-900">{recapTotals.archived}</div>
              </div>
              <div className="rounded-xl bg-teal-50 border border-teal-200 p-2.5">
                <div className="text-[10px] font-bold uppercase text-teal-800">Total Dipulihkan</div>
                <div className="text-base font-extrabold font-mono text-teal-900">{recapTotals.restored}</div>
              </div>
            </div>
            {history.length === 0 ? (
              <div className="rounded-xl bg-slate-50 border border-slate-200 p-4 text-xs text-slate-500 text-center">
                Belum ada riwayat pemeriksaan atau deduplikasi pada sesi ini.
              </div>
            ) : (
              <div className="max-h-60 overflow-y-auto divide-y divide-slate-200 border border-slate-200 rounded-xl">
                {history.map((h) => (
                  <div key={h.id} className="px-3 py-2 text-xs flex flex-col sm:flex-row sm:items-center justify-between gap-1">
                    <div className="min-w-0">
                      <div className="font-bold text-slate-900">{h.subjectLabel}</div>
                      <div className="text-slate-600">{h.summary}</div>
                    </div>
                    <div className="text-[10px] font-mono text-slate-500 shrink-0">
                      {new Date(h.timestamp).toLocaleString('id-ID')}
                    </div>
                  </div>
                ))}
              </div>
            )}
          </div>
        )}
      </div>

      {/* Side-by-Side Comparison Modal */}
      {compareTarget && (
        <div className="fixed inset-0 bg-slate-900/65 flex items-center justify-center p-3 sm:p-4 z-[92] no-print">
          <div className="bg-white border border-slate-200 rounded-2xl p-4 sm:p-5 max-w-3xl w-full max-h-[90vh] flex flex-col shadow-2xl">
            <div className="flex items-start justify-between gap-2 border-b border-slate-200 pb-3">
              <div>
                <h4 className="text-sm sm:text-base font-extrabold text-slate-900">{compareTarget.title}</h4>
                <p className="text-xs text-slate-500 mt-0.5">
                  Skor kemiripan teks &amp; opsi: <strong>{compareTarget.scorePct}%</strong>
                </p>
              </div>
              <button
                type="button"
                onClick={() => setCompareTarget(null)}
                className="px-3 py-1.5 rounded-lg bg-slate-100 border border-slate-200 text-xs font-semibold text-slate-800 cursor-pointer"
              >
                Tutup
              </button>
            </div>
            <div className="overflow-y-auto my-3 grid grid-cols-1 md:grid-cols-2 gap-3">
              <div className="rounded-xl border border-indigo-200 bg-indigo-50/40 p-3 space-y-2 text-xs">
                <div className="font-extrabold text-indigo-900">{compareTarget.leftLabel}</div>
                {compareTarget.leftType && (
                  <span className="inline-block px-2 py-0.5 rounded bg-indigo-100 text-indigo-900 text-[10px] font-bold">
                    {compareTarget.leftType}
                  </span>
                )}
                <div className="font-semibold text-slate-900 break-words">{compareTarget.leftText}</div>
                {compareTarget.leftImage && (
                  <img
                    src={compareTarget.leftImage}
                    alt="Gambar Soal Kiri"
                    referrerPolicy="no-referrer"
                    className="max-h-32 w-auto object-contain rounded border border-indigo-200 bg-white p-1"
                  />
                )}
                <ul className="space-y-1 pl-1">
                  {compareTarget.leftOptions.map((o, idx) => (
                    <li key={idx} className="text-slate-700 space-y-1">
                      <div>
                        <strong>{OPT_KEYS[idx] || idx + 1}.</strong> {o || (compareTarget.leftOptionImages?.[idx] ? '(Gambar)' : '')}
                      </div>
                      {compareTarget.leftOptionImages?.[idx] && (
                        <img
                          src={compareTarget.leftOptionImages[idx]}
                          alt={`Opsi ${OPT_KEYS[idx]}`}
                          referrerPolicy="no-referrer"
                          className="max-h-14 w-auto object-contain rounded border border-slate-200 bg-white p-0.5"
                        />
                      )}
                    </li>
                  ))}
                </ul>
                <div className="text-[11px] font-bold text-indigo-900">Kunci: {compareTarget.leftKey}</div>
              </div>
              <div className="rounded-xl border border-emerald-200 bg-emerald-50/40 p-3 space-y-2 text-xs">
                <div className="font-extrabold text-emerald-900">{compareTarget.rightLabel}</div>
                {compareTarget.rightType && (
                  <span className="inline-block px-2 py-0.5 rounded bg-emerald-100 text-emerald-900 text-[10px] font-bold">
                    {compareTarget.rightType}
                  </span>
                )}
                <div className="font-semibold text-slate-900 break-words">{compareTarget.rightText}</div>
                {compareTarget.rightImage && (
                  <img
                    src={compareTarget.rightImage}
                    alt="Gambar Soal Kanan"
                    referrerPolicy="no-referrer"
                    className="max-h-32 w-auto object-contain rounded border border-emerald-200 bg-white p-1"
                  />
                )}
                <ul className="space-y-1 pl-1">
                  {compareTarget.rightOptions.map((o, idx) => (
                    <li key={idx} className="text-slate-700 space-y-1">
                      <div>
                        <strong>{OPT_KEYS[idx] || idx + 1}.</strong> {o || (compareTarget.rightOptionImages?.[idx] ? '(Gambar)' : '')}
                      </div>
                      {compareTarget.rightOptionImages?.[idx] && (
                        <img
                          src={compareTarget.rightOptionImages[idx]}
                          alt={`Opsi ${OPT_KEYS[idx]}`}
                          referrerPolicy="no-referrer"
                          className="max-h-14 w-auto object-contain rounded border border-slate-200 bg-white p-0.5"
                        />
                      )}
                    </li>
                  ))}
                </ul>
                <div className="text-[11px] font-bold text-emerald-900">Kunci: {compareTarget.rightKey}</div>
              </div>
            </div>
            <div className="flex justify-end border-t border-slate-200 pt-3">
              <button
                type="button"
                onClick={() => setCompareTarget(null)}
                className="px-4 py-2 rounded-lg bg-slate-900 text-white text-xs font-bold cursor-pointer"
              >
                Mengerti
              </button>
            </div>
          </div>
        </div>
      )}
    </div>
  );
};
