import React, { useEffect, useMemo, useState } from 'react';
import {
  Bar,
  BarChart,
  CartesianGrid,
  Cell,
  LabelList,
  ReferenceLine,
  ResponsiveContainer,
  Tooltip,
  XAxis,
  YAxis,
} from 'recharts';
import { BarChart3, SlidersHorizontal, Users } from 'lucide-react';
import {
  ALL_UNITS,
  clampInt,
  sanitizeClassTargets,
  toClassTargetKey,
  UNITS,
  type ExamSession,
  type ExamSettings,
  type Subject,
  type UnitCode,
} from '../types';

interface PidPerformanceDashboardProps {
  sessions: ExamSession[];
  subjects: Subject[];
  examSettings: ExamSettings | null;
  effectiveUnit: string;
  filterKelas: string;
  filterMapel: string;
  isPublicPidReadOnly: boolean;
  globalDeny: string;
  onSaveSettings: (
    overrides: Partial<ExamSettings>,
    logUnit: 'ALL' | UnitCode,
    logTitle: string,
    logDetail: string
  ) => Promise<void>;
  onDeniedAction: (reason: string) => void;
  onToast: (msg: string, isErr?: boolean) => void;
}

type SessionScopeMode = 'all' | 'exam' | 'practice';

interface ClassPerformanceRow {
  key: string;
  unit: UnitCode;
  kelas: string;
  label: string;
  hadirUnik: number;
  selesaiUnik: number;
  ongoingCount: number;
  finishedCount: number;
  gradedCount: number;
  avgScore: number | null;
  chartScore: number;
  minScore: number | null;
  maxScore: number | null;
  avgKkm: number;
  passCount: number;
  passRate: number | null;
  targetSiswa: number;
  hasTarget: boolean;
  attendancePct: number;
  isSelectedClass: boolean;
}

interface CustomTooltipProps {
  active?: boolean;
  payload?: Array<{ payload?: ClassPerformanceRow }>;
}

const ScoreChartTooltip: React.FC<CustomTooltipProps> = ({ active, payload }) => {
  const row = active && payload && payload[0]?.payload ? payload[0].payload : null;
  if (!row) return null;
  return (
    <div className="bg-slate-900 text-slate-50 border border-slate-700 rounded-xl px-3 py-2.5 shadow-lg text-xs space-y-1 max-w-[230px]">
      <div className="font-bold text-white">
        {row.unit} · Kelas {row.kelas}
      </div>
      <div className="flex items-center justify-between gap-4">
        <span className="text-slate-300">Rata-rata Nilai</span>
        <span className="font-mono tabular-nums font-bold text-emerald-300">
          {row.avgScore !== null ? row.avgScore.toFixed(1) : 'Belum ada nilai'}
        </span>
      </div>
      <div className="flex items-center justify-between gap-4">
        <span className="text-slate-300">KKM Acuan</span>
        <span className="font-mono tabular-nums text-slate-200">{row.avgKkm}</span>
      </div>
      {row.gradedCount > 0 && (
        <>
          <div className="flex items-center justify-between gap-4">
            <span className="text-slate-300">Rentang Nilai</span>
            <span className="font-mono tabular-nums text-slate-200">
              {row.minScore} – {row.maxScore}
            </span>
          </div>
          <div className="flex items-center justify-between gap-4">
            <span className="text-slate-300">Tuntas ≥ KKM</span>
            <span className="font-mono tabular-nums text-emerald-300">
              {row.passCount}/{row.gradedCount} ({row.passRate}%)
            </span>
          </div>
        </>
      )}
      <div className="pt-1 border-t border-slate-700/80 text-[11px] text-slate-300 font-mono tabular-nums">
        {row.finishedCount} selesai · {row.ongoingCount} sedang ujian (disensor)
      </div>
    </div>
  );
};

const AttendanceChartTooltip: React.FC<CustomTooltipProps> = ({ active, payload }) => {
  const row = active && payload && payload[0]?.payload ? payload[0].payload : null;
  if (!row) return null;
  return (
    <div className="bg-slate-900 text-slate-50 border border-slate-700 rounded-xl px-3 py-2.5 shadow-lg text-xs space-y-1 max-w-[240px]">
      <div className="font-bold text-white">
        {row.unit} · Kelas {row.kelas}
      </div>
      <div className="flex items-center justify-between gap-4">
        <span className="text-slate-300">Kehadiran</span>
        <span className="font-mono tabular-nums font-bold text-emerald-300">
          {row.attendancePct.toFixed(1)}%
        </span>
      </div>
      <div className="flex items-center justify-between gap-4">
        <span className="text-slate-300">Siswa Hadir (Unik)</span>
        <span className="font-mono tabular-nums text-slate-100">
          {row.hasTarget ? `${row.hadirUnik} / ${row.targetSiswa} siswa` : `${row.hadirUnik} siswa`}
        </span>
      </div>
      <div className="flex items-center justify-between gap-4">
        <span className="text-slate-300">Sesi Berlangsung</span>
        <span className="font-mono tabular-nums text-indigo-300">{row.ongoingCount}</span>
      </div>
      <div className="flex items-center justify-between gap-4">
        <span className="text-slate-300">Sesi Selesai</span>
        <span className="font-mono tabular-nums text-emerald-300">{row.finishedCount}</span>
      </div>
      {!row.hasTarget && (
        <div className="pt-1 border-t border-slate-700/80 text-[10px] text-amber-300">
          Target siswa kelas belum diisi — persentase dihitung dari peserta hadir tercatat.
        </div>
      )}
    </div>
  );
};

export const PidPerformanceDashboard: React.FC<PidPerformanceDashboardProps> = ({
  sessions,
  subjects,
  examSettings,
  effectiveUnit,
  filterKelas,
  filterMapel,
  isPublicPidReadOnly,
  globalDeny,
  onSaveSettings,
  onDeniedAction,
  onToast,
}) => {
  const [scopeMode, setScopeMode] = useState<SessionScopeMode>('all');
  const [showTargetEditor, setShowTargetEditor] = useState(false);
  const [draftTargets, setDraftTargets] = useState<Record<string, string>>({});
  const [savingTargets, setSavingTargets] = useState(false);

  const unitsInScope: UnitCode[] = useMemo(
    () =>
      effectiveUnit && ALL_UNITS.includes(effectiveUnit as UnitCode)
        ? [effectiveUnit as UnitCode]
        : ALL_UNITS,
    [effectiveUnit]
  );

  // Build ordered (unit, kelas) pairs
  const classPairs = useMemo(() => {
    const pairs: Array<{ unit: UnitCode; kelas: string }> = [];
    const seen = new Set<string>();
    const addPair = (u: UnitCode, k: string) => {
      const cleanK = String(k || '').trim();
      if (!cleanK) return;
      const key = toClassTargetKey(u, cleanK);
      if (seen.has(key)) return;
      seen.add(key);
      pairs.push({ unit: u, kelas: cleanK });
    };

    unitsInScope.forEach((u) => {
      Object.keys(UNITS[u].classes).forEach((k) => addPair(u, k));
      subjects.forEach((s) => {
        if ((s.unit || 'SMKS') === u) addPair(u, s.kelas);
      });
      sessions.forEach((s) => {
        if ((s.unit || 'SMKS') === u) addPair(u, s.kelas);
      });
    });

    return pairs;
  }, [unitsInScope, subjects, sessions]);

  useEffect(() => {
    if (!showTargetEditor) return;
    const init: Record<string, string> = {};
    classPairs.forEach(({ unit, kelas }) => {
      const k = toClassTargetKey(unit, kelas);
      const val = examSettings?.classTargets?.[k];
      init[k] = val && val > 0 ? String(val) : '';
    });
    setDraftTargets(init);
  }, [showTargetEditor, classPairs, examSettings?.classTargets]);

  const scopedSessions = useMemo(() => {
    return sessions.filter((s) => {
      const u = (s.unit || 'SMKS') as UnitCode;
      if (!unitsInScope.includes(u)) return false;
      if (filterMapel && s.subject !== filterMapel) return false;
      if (scopeMode === 'exam' && s.practice) return false;
      if (scopeMode === 'practice' && !s.practice) return false;
      return true;
    });
  }, [sessions, unitsInScope, filterMapel, scopeMode]);

  const rows: ClassPerformanceRow[] = useMemo(() => {
    const savedTargets = examSettings?.classTargets || {};

    return classPairs.map(({ unit, kelas }) => {
      const key = toClassTargetKey(unit, kelas);
      const classSessions = scopedSessions.filter(
        (s) => (s.unit || 'SMKS') === unit && s.kelas === kelas
      );

      const attendingSet = new Set<string>();
      const finishedSet = new Set<string>();
      let ongoingCount = 0;
      let finishedCount = 0;
      const gradedScores: number[] = [];

      classSessions.forEach((s) => {
        const studentKey =
          (s.studentUid && s.studentUid.trim()) ||
          (s.studentName && s.studentName.trim().toLowerCase()) ||
          s.id;
        attendingSet.add(studentKey);

        if (s.status === 'ongoing') {
          ongoingCount++;
        } else {
          finishedCount++;
          finishedSet.add(studentKey);
          if (typeof s.score === 'number' && s.score >= 0) {
            gradedScores.push(clampInt(s.score, 0, 100));
          }
        }
      });

      const matchingSubjects = subjects.filter(
        (sub) =>
          (sub.unit || 'SMKS') === unit &&
          sub.kelas === kelas &&
          (!filterMapel || sub.subject === filterMapel)
      );
      const avgKkm = matchingSubjects.length
        ? Math.round(
            matchingSubjects.reduce((acc, sub) => acc + clampInt(sub.kkm ?? 75, 0, 100), 0) /
              matchingSubjects.length
          )
        : 75;

      const gradedCount = gradedScores.length;
      const avgScore = gradedCount
        ? Math.round((gradedScores.reduce((a, b) => a + b, 0) / gradedCount) * 10) / 10
        : null;
      const minScore = gradedCount ? Math.min(...gradedScores) : null;
      const maxScore = gradedCount ? Math.max(...gradedScores) : null;
      const passCount = gradedScores.filter((sc) => sc >= avgKkm).length;
      const passRate = gradedCount ? Math.round((passCount / gradedCount) * 1000) / 10 : null;

      const hadirUnik = attendingSet.size;
      const selesaiUnik = finishedSet.size;
      const targetSiswa = clampInt(savedTargets[key] ?? 0, 0, 500);
      const hasTarget = targetSiswa > 0;
      const attendancePct = hasTarget
        ? Math.min(100, Math.round((hadirUnik / targetSiswa) * 1000) / 10)
        : hadirUnik > 0
        ? 100
        : 0;

      return {
        key,
        unit,
        kelas,
        label: effectiveUnit ? `Kls ${kelas}` : `${unit} ${kelas}`,
        hadirUnik,
        selesaiUnik,
        ongoingCount,
        finishedCount,
        gradedCount,
        avgScore,
        chartScore: avgScore ?? 0,
        minScore,
        maxScore,
        avgKkm,
        passCount,
        passRate,
        targetSiswa,
        hasTarget,
        attendancePct,
        isSelectedClass: Boolean(filterKelas && filterKelas === kelas),
      };
    });
  }, [classPairs, scopedSessions, subjects, examSettings?.classTargets, effectiveUnit, filterKelas, filterMapel]);

  // Overall KPI metrics across displayed classes
  const summary = useMemo(() => {
    let totalGraded = 0;
    let weightedScoreSum = 0;
    let totalPassed = 0;
    let totalHadirUnik = 0;
    let totalTargetSiswa = 0;
    let classesWithTarget = 0;
    let totalKkmSum = 0;
    let kkmRows = 0;
    let bestClass: ClassPerformanceRow | null = null;

    rows.forEach((r) => {
      totalHadirUnik += r.hadirUnik;
      if (r.hasTarget) {
        totalTargetSiswa += r.targetSiswa;
        classesWithTarget++;
      }
      if (r.avgScore !== null && r.gradedCount > 0) {
        weightedScoreSum += r.avgScore * r.gradedCount;
        totalGraded += r.gradedCount;
        totalPassed += r.passCount;
        totalKkmSum += r.avgKkm * r.gradedCount;
        kkmRows += r.gradedCount;
        if (!bestClass || r.avgScore > (bestClass.avgScore ?? -1)) {
          bestClass = r;
        }
      }
    });

    const overallAvgScore = totalGraded ? weightedScoreSum / totalGraded : null;
    const overallPassRate = totalGraded ? (totalPassed / totalGraded) * 100 : null;
    const referenceKkm = kkmRows ? Math.round(totalKkmSum / kkmRows) : 75;
    const overallAttendancePct =
      totalTargetSiswa > 0
        ? Math.min(100, (totalHadirUnik / totalTargetSiswa) * 100)
        : totalHadirUnik > 0
        ? 100
        : 0;

    return {
      totalGraded,
      totalPassed,
      totalHadirUnik,
      totalTargetSiswa,
      classesWithTarget,
      overallAvgScore,
      overallPassRate,
      referenceKkm,
      overallAttendancePct,
      bestClass: bestClass as ClassPerformanceRow | null,
    };
  }, [rows]);

  const handleSaveTargets = async () => {
    if (globalDeny) {
      onDeniedAction(globalDeny);
      return;
    }
    setSavingTargets(true);
    try {
      const merged: Record<string, number> = { ...(examSettings?.classTargets || {}) };
      classPairs.forEach(({ unit, kelas }) => {
        const k = toClassTargetKey(unit, kelas);
        const val = clampInt(draftTargets[k] ?? 0, 0, 500);
        if (val > 0) {
          merged[k] = val;
        } else {
          delete merged[k];
        }
      });
      await onSaveSettings(
        { classTargets: sanitizeClassTargets(merged) },
        (effectiveUnit as UnitCode) || 'ALL',
        'Target Siswa per Kelas',
        effectiveUnit ? `Pembaruan kuota kelas unit ${effectiveUnit}` : 'Pembaruan kuota kelas seluruh unit'
      );
      setShowTargetEditor(false);
    } catch (err) {
      onToast(`Gagal menyimpan target siswa: ${err instanceof Error ? err.message : String(err)}`, true);
    } finally {
      setSavingTargets(false);
    }
  };

  const hasAnySessions = scopedSessions.length > 0;
  const chartMinWidth = Math.max(420, rows.length * 64);

  return (
    <section
      aria-label="Dasbor Ringkasan Performa Real-time"
      className="bg-white border border-slate-200 rounded-2xl p-4 sm:p-5 space-y-4"
    >
      {/* Header & Controls */}
      <div className="flex flex-col lg:flex-row lg:items-center justify-between gap-3 pb-3 border-b border-slate-200">
        <div>
          <div className="flex items-center gap-2">
            <BarChart3 className="w-4 h-4 text-teal-700 shrink-0" />
            <h2 className="text-base font-extrabold text-slate-900">
              Dasbor Ringkasan Performa Real-time
            </h2>
          </div>
          <p className="text-xs text-slate-500 mt-0.5">
            Visualisasi rata-rata nilai selesai per kelas dan persentase kehadiran siswa secara langsung
            {effectiveUnit ? ` · Unit ${effectiveUnit}` : ' · Seluruh Satuan Pendidikan'}
            {filterMapel ? ` · Mapel ${filterMapel}` : ''}
          </p>
        </div>

        <div className="flex flex-wrap items-center gap-2">
          <div
            role="group"
            aria-label="Filter jenis sesi"
            className="inline-flex items-center gap-1 p-1 bg-slate-100 border border-slate-200 rounded-lg"
          >
            {(
              [
                { id: 'all', label: 'Semua Sesi' },
                { id: 'exam', label: 'Ujian Resmi' },
                { id: 'practice', label: 'Latihan' },
              ] as Array<{ id: SessionScopeMode; label: string }>
            ).map((item) => (
              <button
                key={item.id}
                type="button"
                onClick={() => setScopeMode(item.id)}
                className={`px-2.5 py-1.5 rounded-md text-xs font-semibold whitespace-nowrap shrink-0 cursor-pointer transition-colors ${
                  scopeMode === item.id
                    ? 'bg-white text-slate-900 shadow-xs'
                    : 'text-slate-600 hover:text-slate-900'
                }`}
              >
                {item.label}
              </button>
            ))}
          </div>

          {!isPublicPidReadOnly && (
            <button
              type="button"
              onClick={() => {
                if (globalDeny) {
                  onDeniedAction(globalDeny);
                  return;
                }
                setShowTargetEditor((v) => !v);
              }}
              className={`inline-flex items-center gap-1.5 px-3 py-1.5 rounded-lg border text-xs font-bold whitespace-nowrap shrink-0 cursor-pointer transition-colors ${
                globalDeny
                  ? 'role-locked bg-slate-100 border-slate-200 text-slate-600'
                  : showTargetEditor
                  ? 'bg-teal-700 border-teal-700 text-white'
                  : 'bg-white border-slate-200 text-slate-800 hover:bg-slate-50'
              }`}
            >
              <SlidersHorizontal className="w-3.5 h-3.5 shrink-0" />
              <span>Atur Target Siswa/Kelas</span>
            </button>
          )}
        </div>
      </div>

      {/* Super Admin Target Roster Editor */}
      {showTargetEditor && !isPublicPidReadOnly && (
        <div className="bg-slate-50 border border-slate-200 rounded-xl p-3.5 space-y-3">
          <div className="flex flex-wrap items-center justify-between gap-2">
            <div>
              <div className="text-xs font-extrabold text-slate-900">
                Target Jumlah Siswa Terdaftar per Kelas
              </div>
              <p className="text-[11px] text-slate-500">
                Masukkan jumlah total siswa tiap kelas agar persentase kehadiran di seluruh layar PID terhitung akurat.
              </p>
            </div>
            <div className="flex items-center gap-2">
              <button
                type="button"
                onClick={() => setShowTargetEditor(false)}
                className="px-3 py-1.5 rounded-lg bg-white border border-slate-200 text-xs font-semibold text-slate-700 cursor-pointer"
              >
                Batal
              </button>
              <button
                type="button"
                disabled={savingTargets}
                onClick={handleSaveTargets}
                className="px-3.5 py-1.5 rounded-lg bg-teal-700 text-white text-xs font-bold hover:bg-teal-800 disabled:opacity-50 cursor-pointer"
              >
                {savingTargets ? 'Menyimpan...' : 'Simpan Target'}
              </button>
            </div>
          </div>

          <div className="grid grid-cols-2 sm:grid-cols-3 md:grid-cols-6 gap-2">
            {classPairs.map(({ unit, kelas }) => {
              const k = toClassTargetKey(unit, kelas);
              return (
                <label key={k} className="block bg-white border border-slate-200 rounded-lg p-2">
                  <span className="block text-[11px] font-bold text-slate-700 mb-1">
                    {unit} · Kelas {kelas}
                  </span>
                  <input
                    type="number"
                    min={0}
                    max={500}
                    placeholder="Contoh: 32"
                    value={draftTargets[k] ?? ''}
                    onChange={(e) =>
                      setDraftTargets((prev) => ({
                        ...prev,
                        [k]: e.target.value,
                      }))
                    }
                    className="w-full px-2 py-1 border border-slate-200 rounded-md text-xs font-mono tabular-nums"
                  />
                </label>
              );
            })}
          </div>
        </div>
      )}

      {/* 4-Column Summary KPI Strip (Clean hairline grid) */}
      <div className="grid grid-cols-2 lg:grid-cols-4 border border-slate-200 rounded-xl divide-y lg:divide-y-0 lg:divide-x divide-slate-200 overflow-hidden bg-slate-50/60">
        <div className="p-3.5">
          <div className="text-[11px] font-semibold text-slate-500">Rata-rata Nilai Keseluruhan</div>
          <div className="mt-1 flex items-baseline gap-2">
            <span className="font-mono tabular-nums text-2xl font-extrabold text-slate-900">
              {summary.overallAvgScore !== null ? summary.overallAvgScore.toFixed(1) : '—'}
            </span>
            {summary.overallAvgScore !== null && (
              <span
                className={`text-[11px] font-semibold ${
                  summary.overallAvgScore >= summary.referenceKkm ? 'text-emerald-700' : 'text-amber-700'
                }`}
              >
                {summary.overallAvgScore >= summary.referenceKkm
                  ? `Memenuhi KKM (${summary.referenceKkm})`
                  : `Di bawah KKM (${summary.referenceKkm})`}
              </span>
            )}
          </div>
          <div className="text-[11px] text-slate-500 mt-0.5 font-mono tabular-nums">
            {summary.totalGraded} sesi selesai dinilai
          </div>
        </div>

        <div className="p-3.5">
          <div className="text-[11px] font-semibold text-slate-500">Persentase Kehadiran Siswa</div>
          <div className="mt-1 flex items-baseline gap-2">
            <span className="font-mono tabular-nums text-2xl font-extrabold text-teal-700">
              {summary.overallAttendancePct.toFixed(1)}%
            </span>
            <span className="text-[11px] font-semibold text-slate-600">
              {summary.totalTargetSiswa > 0 ? 'dari target kelas' : 'peserta tercatat'}
            </span>
          </div>
          <div className="text-[11px] text-slate-500 mt-0.5 font-mono tabular-nums">
            {summary.totalTargetSiswa > 0
              ? `${summary.totalHadirUnik} / ${summary.totalTargetSiswa} siswa (${summary.classesWithTarget} kelas bertarget)`
              : `${summary.totalHadirUnik} siswa unik hadir`}
          </div>
        </div>

        <div className="p-3.5">
          <div className="text-[11px] font-semibold text-slate-500">Ketuntasan Nilai (≥ KKM)</div>
          <div className="mt-1 flex items-baseline gap-2">
            <span className="font-mono tabular-nums text-2xl font-extrabold text-emerald-700">
              {summary.overallPassRate !== null ? `${summary.overallPassRate.toFixed(1)}%` : '—'}
            </span>
            {summary.overallPassRate !== null && (
              <span className="text-[11px] font-semibold text-slate-600">tuntas</span>
            )}
          </div>
          <div className="text-[11px] text-slate-500 mt-0.5 font-mono tabular-nums">
            {summary.totalGraded > 0
              ? `${summary.totalPassed} dari ${summary.totalGraded} sesi tuntas`
              : 'Menunggu ujian selesai'}
          </div>
        </div>

        <div className="p-3.5">
          <div className="text-[11px] font-semibold text-slate-500">Kelas Rata-rata Tertinggi</div>
          <div className="mt-1 flex items-baseline gap-2">
            <span className="text-lg sm:text-xl font-extrabold text-slate-900 truncate">
              {summary.bestClass ? `${summary.bestClass.unit} ${summary.bestClass.kelas}` : '—'}
            </span>
            {summary.bestClass && summary.bestClass.avgScore !== null && (
              <span className="font-mono tabular-nums text-sm font-bold text-emerald-700">
                {summary.bestClass.avgScore.toFixed(1)}
              </span>
            )}
          </div>
          <div className="text-[11px] text-slate-500 mt-0.5 font-mono tabular-nums">
            {summary.bestClass
              ? `${summary.bestClass.gradedCount} selesai · ${summary.bestClass.hadirUnik} hadir`
              : 'Belum ada nilai kelas'}
          </div>
        </div>
      </div>

      {/* Empty State vs Data Visualization Charts */}
      {!hasAnySessions ? (
        <div className="border border-dashed border-slate-200 rounded-xl p-8 text-center space-y-2 bg-slate-50/40">
          <Users className="w-7 h-7 text-slate-400 mx-auto" />
          <div className="text-sm font-bold text-slate-800">
            Belum Ada Data Sesi Ujian untuk Divisualisasikan
          </div>
          <p className="text-xs text-slate-500 max-w-md mx-auto">
            Grafik rata-rata nilai per kelas dan persentase kehadiran siswa akan muncul otomatis secara real-time saat peserta mulai mengerjakan ujian.
          </p>
          {scopeMode !== 'all' && (
            <button
              type="button"
              onClick={() => setScopeMode('all')}
              className="mt-1 px-3.5 py-1.5 rounded-lg bg-white border border-slate-200 text-xs font-bold text-slate-800 hover:bg-slate-100 cursor-pointer"
            >
              Tampilkan Semua Sesi
            </button>
          )}
        </div>
      ) : (
        <>
          <div className="grid grid-cols-1 xl:grid-cols-2 gap-4">
            {/* Chart 1: Rata-rata Nilai per Kelas */}
            <div className="border border-slate-200 rounded-xl p-4 bg-white min-w-0">
              <div className="flex flex-wrap items-start justify-between gap-2 mb-3">
                <div>
                  <h3 className="text-sm font-extrabold text-slate-900">Rata-rata Nilai per Kelas</h3>
                  <p className="text-[11px] text-slate-500">
                    Dihitung dari sesi selesai &amp; dinilai · Garis putus-putus = KKM ({summary.referenceKkm})
                  </p>
                </div>
                <div className="flex items-center gap-3 text-[11px] text-slate-600">
                  <span className="inline-flex items-center gap-1.5">
                    <span className="w-2.5 h-2.5 rounded-xs bg-emerald-600 inline-block" />
                    <span>≥ KKM</span>
                  </span>
                  <span className="inline-flex items-center gap-1.5">
                    <span className="w-2.5 h-2.5 rounded-xs bg-amber-500 inline-block" />
                    <span>&lt; KKM</span>
                  </span>
                </div>
              </div>

              <div className="w-full overflow-x-auto">
                <div style={{ minWidth: `${Math.min(chartMinWidth, 560)}px`, height: 256 }}>
                  <ResponsiveContainer width="100%" height="100%">
                    <BarChart data={rows} margin={{ top: 18, right: 12, left: -12, bottom: 4 }}>
                      <CartesianGrid strokeDasharray="3 3" vertical={false} stroke="#e2e8f0" />
                      <XAxis
                        dataKey="label"
                        tick={{ fill: '#475569', fontSize: 11, fontWeight: 600 }}
                        axisLine={{ stroke: '#cbd5e1' }}
                        tickLine={false}
                      />
                      <YAxis
                        domain={[0, 100]}
                        ticks={[0, 25, 50, 75, 100]}
                        tick={{ fill: '#64748b', fontSize: 11 }}
                        axisLine={false}
                        tickLine={false}
                      />
                      <Tooltip content={<ScoreChartTooltip />} cursor={{ fill: 'rgba(15, 23, 42, 0.04)' }} />
                      <ReferenceLine
                        y={summary.referenceKkm}
                        stroke="#0f766e"
                        strokeDasharray="4 4"
                        strokeWidth={1.5}
                      />
                      <Bar dataKey="chartScore" radius={[6, 6, 0, 0]} maxBarSize={42} isAnimationActive={false}>
                        {rows.map((entry) => {
                          const fill =
                            entry.avgScore === null
                              ? '#cbd5e1'
                              : entry.avgScore >= entry.avgKkm
                              ? '#059669'
                              : '#d97706';
                          return (
                            <Cell
                              key={entry.key}
                              fill={fill}
                              stroke={entry.isSelectedClass ? '#0f172a' : 'none'}
                              strokeWidth={entry.isSelectedClass ? 1.5 : 0}
                            />
                          );
                        })}
                        <LabelList
                          dataKey="avgScore"
                          position="top"
                          formatter={(v: unknown) =>
                            typeof v === 'number' ? v.toFixed(1) : '—'
                          }
                          style={{
                            fill: '#0f172a',
                            fontSize: 11,
                            fontWeight: 700,
                            fontFamily: 'JetBrains Mono, monospace',
                          }}
                        />
                      </Bar>
                    </BarChart>
                  </ResponsiveContainer>
                </div>
              </div>
            </div>

            {/* Chart 2: Persentase Kehadiran Siswa per Kelas */}
            <div className="border border-slate-200 rounded-xl p-4 bg-white min-w-0">
              <div className="flex flex-wrap items-start justify-between gap-2 mb-3">
                <div>
                  <h3 className="text-sm font-extrabold text-slate-900">
                    Persentase Kehadiran Siswa per Kelas
                  </h3>
                  <p className="text-[11px] text-slate-500">
                    {summary.classesWithTarget > 0
                      ? 'Rasio siswa unik hadir terhadap target jumlah siswa terdaftar'
                      : 'Basis peserta hadir tercatat (atur Target Siswa/Kelas untuk rasio rombel)'}
                  </p>
                </div>
                <div className="flex items-center gap-3 text-[11px] text-slate-600">
                  <span className="inline-flex items-center gap-1.5">
                    <span className="w-2.5 h-2.5 rounded-xs bg-teal-600 inline-block" />
                    <span>≥ 80%</span>
                  </span>
                  <span className="inline-flex items-center gap-1.5">
                    <span className="w-2.5 h-2.5 rounded-xs bg-amber-500 inline-block" />
                    <span>50–79%</span>
                  </span>
                  <span className="inline-flex items-center gap-1.5">
                    <span className="w-2.5 h-2.5 rounded-xs bg-rose-600 inline-block" />
                    <span>&lt; 50%</span>
                  </span>
                </div>
              </div>

              <div className="w-full overflow-x-auto">
                <div style={{ minWidth: `${Math.min(chartMinWidth, 560)}px`, height: 256 }}>
                  <ResponsiveContainer width="100%" height="100%">
                    <BarChart data={rows} margin={{ top: 18, right: 12, left: -8, bottom: 4 }}>
                      <CartesianGrid strokeDasharray="3 3" vertical={false} stroke="#e2e8f0" />
                      <XAxis
                        dataKey="label"
                        tick={{ fill: '#475569', fontSize: 11, fontWeight: 600 }}
                        axisLine={{ stroke: '#cbd5e1' }}
                        tickLine={false}
                      />
                      <YAxis
                        domain={[0, 100]}
                        ticks={[0, 25, 50, 75, 100]}
                        tickFormatter={(v: number) => `${v}%`}
                        tick={{ fill: '#64748b', fontSize: 11 }}
                        axisLine={false}
                        tickLine={false}
                      />
                      <Tooltip
                        content={<AttendanceChartTooltip />}
                        cursor={{ fill: 'rgba(15, 23, 42, 0.04)' }}
                      />
                      <Bar
                        dataKey="attendancePct"
                        radius={[6, 6, 0, 0]}
                        maxBarSize={42}
                        background={{ fill: '#f1f5f9', radius: 6 }}
                        isAnimationActive={false}
                      >
                        {rows.map((entry) => {
                          const fill =
                            entry.hadirUnik === 0
                              ? '#cbd5e1'
                              : entry.attendancePct >= 80
                              ? '#0d9488'
                              : entry.attendancePct >= 50
                              ? '#d97706'
                              : '#e11d48';
                          return (
                            <Cell
                              key={entry.key}
                              fill={fill}
                              stroke={entry.isSelectedClass ? '#0f172a' : 'none'}
                              strokeWidth={entry.isSelectedClass ? 1.5 : 0}
                            />
                          );
                        })}
                        <LabelList
                          dataKey="attendancePct"
                          position="top"
                          formatter={(v: unknown) =>
                            typeof v === 'number' ? `${Math.round(v)}%` : '0%'
                          }
                          style={{
                            fill: '#0f172a',
                            fontSize: 11,
                            fontWeight: 700,
                            fontFamily: 'JetBrains Mono, monospace',
                          }}
                        />
                      </Bar>
                    </BarChart>
                  </ResponsiveContainer>
                </div>
              </div>
            </div>
          </div>

          {/* Precision Summary Table per Class */}
          <div className="overflow-x-auto border border-slate-200 rounded-xl">
            <table className="w-full text-xs border-collapse">
              <thead>
                <tr className="bg-slate-100 text-slate-600 text-[11px]">
                  <th className="px-3 py-2 text-left font-bold">Unit &amp; Kelas</th>
                  <th className="px-3 py-2 text-right font-bold">Hadir (Unik)</th>
                  <th className="px-3 py-2 text-right font-bold">Target</th>
                  <th className="px-3 py-2 text-right font-bold">Kehadiran</th>
                  <th className="px-3 py-2 text-right font-bold">Sedang Ujian</th>
                  <th className="px-3 py-2 text-right font-bold">Selesai</th>
                  <th className="px-3 py-2 text-right font-bold">Rata² Nilai</th>
                  <th className="px-3 py-2 text-right font-bold">Min–Maks</th>
                  <th className="px-3 py-2 text-right font-bold">Tuntas ≥ KKM</th>
                </tr>
              </thead>
              <tbody className="divide-y divide-slate-200">
                {rows.map((r) => (
                  <tr
                    key={r.key}
                    className={
                      r.isSelectedClass ? 'bg-teal-50/70' : 'hover:bg-slate-50/80 transition-colors'
                    }
                  >
                    <td className="px-3 py-2 font-bold text-slate-900 whitespace-nowrap">
                      {r.unit} · Kelas {r.kelas}
                    </td>
                    <td className="px-3 py-2 text-right font-mono tabular-nums font-semibold text-slate-900">
                      {r.hadirUnik}
                    </td>
                    <td className="px-3 py-2 text-right font-mono tabular-nums text-slate-500">
                      {r.hasTarget ? r.targetSiswa : '—'}
                    </td>
                    <td className="px-3 py-2 text-right font-mono tabular-nums font-bold">
                      <span
                        className={
                          r.hadirUnik === 0
                            ? 'text-slate-400'
                            : r.attendancePct >= 80
                            ? 'text-teal-700'
                            : r.attendancePct >= 50
                            ? 'text-amber-700'
                            : 'text-rose-700'
                        }
                      >
                        {r.attendancePct.toFixed(1)}%
                      </span>
                    </td>
                    <td className="px-3 py-2 text-right font-mono tabular-nums text-indigo-700 font-semibold">
                      {r.ongoingCount}
                    </td>
                    <td className="px-3 py-2 text-right font-mono tabular-nums text-emerald-700 font-semibold">
                      {r.finishedCount}
                    </td>
                    <td className="px-3 py-2 text-right font-mono tabular-nums font-extrabold">
                      {r.avgScore !== null ? (
                        <span className={r.avgScore >= r.avgKkm ? 'text-emerald-700' : 'text-amber-700'}>
                          {r.avgScore.toFixed(1)}
                        </span>
                      ) : (
                        <span className="text-slate-400">—</span>
                      )}
                    </td>
                    <td className="px-3 py-2 text-right font-mono tabular-nums text-slate-600">
                      {r.minScore !== null && r.maxScore !== null ? `${r.minScore}–${r.maxScore}` : '—'}
                    </td>
                    <td className="px-3 py-2 text-right font-mono tabular-nums text-slate-700">
                      {r.passRate !== null ? `${r.passCount}/${r.gradedCount} (${r.passRate}%)` : '—'}
                    </td>
                  </tr>
                ))}
              </tbody>
            </table>
          </div>
        </>
      )}
    </section>
  );
};
