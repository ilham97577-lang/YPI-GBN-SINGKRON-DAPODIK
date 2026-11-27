import React, { useCallback, useEffect, useMemo, useRef, useState } from 'react';
import { deleteDoc, doc, serverTimestamp, updateDoc } from 'firebase/firestore';
import { Volume2, VolumeX } from 'lucide-react';
import { db } from '../firebase';
import {
  clampInt,
  fmtTime,
  isResetDisabledWindow,
  safeGetStorage,
  safeSetStorage,
  UNITS,
  type ExamSession,
  type ExamSettings,
  type RoleDefinition,
  type Subject,
  type UnitCode,
} from '../types';
import { downloadKioskBat } from '../utils/tkaActions';
import { PidPerformanceDashboard } from './PidPerformanceDashboard';
import { UnitLogo, YayasanLogo } from './UnitLogos';

interface KontrolUjianPortalProps {
  subjects: Subject[];
  sessions: ExamSession[];
  examSettings: ExamSettings | null;
  curRole: RoleDefinition;
  isAuthenticated: boolean;
  isRealSuperAdmin: boolean;
  isIsolatedMode?: boolean;
  canManageUnit: (u: UnitCode) => boolean;
  canResetOrDeleteUnit: (u: UnitCode) => boolean;
  denyMsgForUnit: (u: UnitCode) => string;
  onSaveSettings: (
    overrides: Partial<ExamSettings>,
    logUnit: 'ALL' | UnitCode,
    logTitle: string,
    logDetail: string
  ) => Promise<void>;
  onOpenKoreksi: (s: ExamSession, withLog: boolean) => void;
  onTerimaSession: (s: ExamSession, withLog: boolean) => Promise<void>;
  onDeniedAction: (reason: string) => void;
  onToast: (msg: string, isErr?: boolean) => void;
}

export const KontrolUjianPortal: React.FC<KontrolUjianPortalProps> = ({
  subjects,
  sessions,
  examSettings,
  curRole,
  isAuthenticated,
  isRealSuperAdmin,
  isIsolatedMode = false,
  canManageUnit,
  canResetOrDeleteUnit,
  denyMsgForUnit,
  onSaveSettings,
  onOpenKoreksi,
  onTerimaSession,
  onDeniedAction,
  onToast,
}) => {
  const [filterUnit, setFilterUnit] = useState<string>(curRole.isGlobal ? '' : curRole.unit || '');
  const [filterKelas, setFilterKelas] = useState('');
  const [filterMapel, setFilterMapel] = useState('');
  const [filterStatus, setFilterStatus] = useState<'all' | 'ongoing' | 'done'>('all');
  const [searchStudent, setSearchStudent] = useState('');
  const [glassHidden, setGlassHidden] = useState(false);
  const [glassMin, setGlassMin] = useState(false);
  const [showPerfDashboard, setShowPerfDashboard] = useState(true);
  const [soundEnabled, setSoundEnabled] = useState<boolean>(
    () => safeGetStorage('tka_kontrol_violation_sound') !== 'off'
  );
  const [audioUnlocked, setAudioUnlocked] = useState(false);

  const audioCtxRef = useRef<AudioContext | null>(null);
  const lastChimeAtRef = useRef(0);
  const baselineReadyRef = useRef(false);
  const prevEffectiveUnitRef = useRef<string | null>(null);
  const prevViolMapRef = useRef<Map<string, number>>(new Map());

  // Pointer drag state for translucent live box (works on mouse & touch!)
  const glassRef = useRef<HTMLDivElement | null>(null);
  const [glassPos, setGlassPos] = useState<{ left: number; top: number } | null>(null);
  const dragRef = useRef<{ active: boolean; sx: number; sy: number; ol: number; ot: number }>({
    active: false,
    sx: 0,
    sy: 0,
    ol: 0,
    ot: 0,
  });

  const effectiveUnit = curRole.isGlobal ? filterUnit : curRole.unit || '';
  const rawResetLocked = isResetDisabledWindow();
  const resetLocked = rawResetLocked && !isRealSuperAdmin;
  const isSuper = isAuthenticated && isRealSuperAdmin && curRole.isGlobal;
  const isPublicPidReadOnly = isIsolatedMode && !isAuthenticated;
  const globalDeny = !isAuthenticated
    ? 'Silakan klik Login Google terlebih dahulu'
    : isSuper
    ? ''
    : 'Khusus Super Admin (Pusat Kontrol)';
  const pidDisabledBySa = Boolean(examSettings?.disabledFeatures?.kontrolPid) && (isIsolatedMode || !isSuper);

  const guardAction = (denyReason: string, fn: () => void | Promise<void>) => {
    if (denyReason) {
      onDeniedAction(denyReason);
      return;
    }
    void fn();
  };

  const kelasOptions = effectiveUnit
    ? Object.keys(UNITS[effectiveUnit as UnitCode]?.classes || {})
    : ['X', 'XI', 'XII', 'VII', 'VIII', 'IX', 'I', 'II', 'III', 'IV', 'V', 'VI'];

  const mapelOptions = useMemo(() => {
    const names = new Set<string>();
    subjects.forEach((s) => {
      if ((!effectiveUnit || (s.unit || 'SMKS') === effectiveUnit) && (!filterKelas || s.kelas === filterKelas)) {
        names.add(s.subject);
      }
    });
    sessions.forEach((s) => {
      if ((!effectiveUnit || (s.unit || 'SMKS') === effectiveUnit) && (!filterKelas || s.kelas === filterKelas)) {
        names.add(s.subject);
      }
    });
    return Array.from(names).filter(Boolean).sort();
  }, [subjects, sessions, effectiveUnit, filterKelas]);

  const baseSessions = useMemo(
    () => (effectiveUnit ? sessions.filter((s) => (s.unit || 'SMKS') === effectiveUnit) : sessions),
    [sessions, effectiveUnit]
  );

  const getAudioContext = useCallback((): AudioContext | null => {
    if (typeof window === 'undefined') return null;
    const w = window as unknown as {
      AudioContext?: typeof AudioContext;
      webkitAudioContext?: typeof AudioContext;
    };
    const Ctx = w.AudioContext || w.webkitAudioContext;
    if (!Ctx) return null;
    if (!audioCtxRef.current || audioCtxRef.current.state === 'closed') {
      audioCtxRef.current = new Ctx();
    }
    return audioCtxRef.current;
  }, []);

  const unlockAudio = useCallback(async (): Promise<boolean> => {
    try {
      const ctx = getAudioContext();
      if (!ctx) return false;
      if (ctx.state === 'suspended') {
        await ctx.resume();
      }
      const running = ctx.state === 'running';
      setAudioUnlocked(running);
      return running;
    } catch {
      return false;
    }
  }, [getAudioContext]);

  const playViolationChime = useCallback(
    async (force = false) => {
      const nowMs = Date.now();
      if (!force && nowMs - lastChimeAtRef.current < 900) return;
      lastChimeAtRef.current = nowMs;
      try {
        const ctx = getAudioContext();
        if (!ctx) return;
        if (ctx.state === 'suspended') {
          await ctx.resume();
        }
        if (ctx.state !== 'running') {
          setAudioUnlocked(false);
          return;
        }
        setAudioUnlocked(true);

        const t0 = ctx.currentTime + 0.01;
        const notes = [
          { freq: 880, start: 0, dur: 0.16, gain: 0.16 },
          { freq: 1174.66, start: 0.11, dur: 0.24, gain: 0.18 },
        ];
        notes.forEach(({ freq, start, dur, gain }) => {
          const osc = ctx.createOscillator();
          const amp = ctx.createGain();
          osc.type = 'sine';
          osc.frequency.setValueAtTime(freq, t0 + start);
          amp.gain.setValueAtTime(0.0001, t0 + start);
          amp.gain.exponentialRampToValueAtTime(gain, t0 + start + 0.018);
          amp.gain.exponentialRampToValueAtTime(0.0001, t0 + start + dur);
          osc.connect(amp);
          amp.connect(ctx.destination);
          osc.start(t0 + start);
          osc.stop(t0 + start + dur + 0.02);
        });
      } catch {
        // Ignore audio errors on restricted devices
      }
    },
    [getAudioContext]
  );

  // Unlock browser Web Audio on first user interaction when sound alerts are enabled
  useEffect(() => {
    if (!soundEnabled) return;
    const onGesture = () => {
      void unlockAudio();
    };
    window.addEventListener('pointerdown', onGesture, { passive: true });
    window.addEventListener('keydown', onGesture, { passive: true });
    return () => {
      window.removeEventListener('pointerdown', onGesture);
      window.removeEventListener('keydown', onGesture);
    };
  }, [soundEnabled, unlockAudio]);

  useEffect(() => {
    return () => {
      try {
        if (audioCtxRef.current && audioCtxRef.current.state !== 'closed') {
          void audioCtxRef.current.close().catch(() => {});
        }
      } catch {
        // Ignore cleanup errors
      }
    };
  }, []);

  // Reset baseline cleanly if unit filter changes (avoids false chimes on filter switch)
  useEffect(() => {
    if (prevEffectiveUnitRef.current === effectiveUnit) return;
    prevEffectiveUnitRef.current = effectiveUnit;
    baselineReadyRef.current = false;
    prevViolMapRef.current = new Map();
    const timer = window.setTimeout(() => {
      baselineReadyRef.current = true;
    }, 1800);
    return () => clearTimeout(timer);
  }, [effectiveUnit]);

  // Detect new exam violations entering Firestore and play short chime
  useEffect(() => {
    if (pidDisabledBySa) return;
    const currentMap = new Map<string, number>();
    baseSessions.forEach((s) => {
      currentMap.set(s.id, clampInt(s.violations || 0, 0, 100));
    });

    if (!baselineReadyRef.current) {
      prevViolMapRef.current = currentMap;
      if (baseSessions.length > 0) {
        baselineReadyRef.current = true;
      }
      return;
    }

    const newlyViolated: ExamSession[] = [];
    baseSessions.forEach((s) => {
      const curV = clampInt(s.violations || 0, 0, 100);
      const prevV = prevViolMapRef.current.get(s.id) ?? 0;
      if (curV > prevV) {
        newlyViolated.push(s);
      }
    });
    prevViolMapRef.current = currentMap;

    if (newlyViolated.length > 0) {
      const latest = newlyViolated[0];
      const reasonTxt = latest.violationReason ? ` — ${latest.violationReason}` : '';
      onToast(
        newlyViolated.length === 1
          ? `Pelanggaran baru: ${latest.studentName} (${latest.violations || 0}x)${reasonTxt}`
          : `${newlyViolated.length} pelanggaran baru terdeteksi (termasuk ${latest.studentName})`,
        true
      );
      if (soundEnabled) {
        void playViolationChime(false);
      }
    }
  }, [baseSessions, pidDisabledBySa, soundEnabled, playViolationChime, onToast]);

  const filtered = useMemo(() => {
    const q = searchStudent.trim().toLowerCase();
    return sessions
      .filter(
        (s) =>
          (!effectiveUnit || (s.unit || 'SMKS') === effectiveUnit) &&
          (!filterKelas || s.kelas === filterKelas) &&
          (!filterMapel || s.subject === filterMapel) &&
          (filterStatus !== 'ongoing' || s.status === 'ongoing') &&
          (filterStatus !== 'done' || s.status !== 'ongoing') &&
          (!q || (s.studentName || '').toLowerCase().includes(q))
      )
      .sort(
        (a, b) =>
          (a.status === 'ongoing' ? -1 : 1) - (b.status === 'ongoing' ? -1 : 1) ||
          (b.lastSeen || 0) - (a.lastSeen || 0)
      );
  }, [sessions, effectiveUnit, filterKelas, filterMapel, filterStatus, searchStudent]);

  const getScoreInfo = (s: ExamSession) => {
    const answered = Object.keys(s.answers || {}).length;
    if (s.status !== 'ongoing' && s.score >= 0) {
      return {
        answered,
        total: Math.max(1, s.total || 1),
        correct: clampInt(s.correct || 0, 0, 500),
        wrong: clampInt(s.wrong || 0, 0, 500),
        score: clampInt(s.score, 0, 100),
      };
    }
    return {
      answered,
      total: Math.max(1, s.total || 1),
      correct: 0,
      wrong: 0,
      score: null as number | null,
    };
  };

  const glassEntries = useMemo(
    () =>
      filtered
        .map((s) => ({ session: s, info: getScoreInfo(s) }))
        .filter((it) => it.info.answered > 0 || it.session.status !== 'ongoing')
        .sort(
          (a, b) =>
            (a.session.status !== 'ongoing' && b.session.status === 'ongoing' ? -1 : 1) ||
            (b.session.lastSeen || 0) - (a.session.lastSeen || 0)
        ),
    [filtered]
  );

  const onEnt = glassEntries.filter((it) => it.session.status === 'ongoing');
  const finEnt = glassEntries.filter((it) => it.session.status !== 'ongoing');
  let sumScore = 0;
  let rated = 0;
  let maxScore = 0;
  let sumCor = 0;
  let sumTot = 0;
  finEnt.forEach(({ info }) => {
    if (info.score !== null) {
      sumScore += info.score;
      rated++;
      if (info.score > maxScore) maxScore = info.score;
    }
    sumCor += info.correct;
    sumTot += info.total;
  });
  const avgScore = rated ? (sumScore / rated).toFixed(1) : '0';

  const handlePointerDown = (e: React.PointerEvent<HTMLDivElement>) => {
    if ((e.target as HTMLElement)?.closest?.('button')) return;
    const el = glassRef.current;
    if (!el) return;
    const rect = el.getBoundingClientRect();
    dragRef.current = {
      active: true,
      sx: e.clientX,
      sy: e.clientY,
      ol: rect.left,
      ot: rect.top,
    };
    (e.currentTarget as HTMLDivElement).setPointerCapture(e.pointerId);
  };

  const handlePointerMove = (e: React.PointerEvent<HTMLDivElement>) => {
    if (!dragRef.current.active || !glassRef.current) return;
    const w = glassRef.current.offsetWidth;
    const h = glassRef.current.offsetHeight;
    const left = Math.max(0, Math.min(window.innerWidth - w, dragRef.current.ol + (e.clientX - dragRef.current.sx)));
    const top = Math.max(0, Math.min(window.innerHeight - h, dragRef.current.ot + (e.clientY - dragRef.current.sy)));
    setGlassPos({ left, top });
  };

  const handlePointerUp = () => {
    dragRef.current.active = false;
  };

  useEffect(() => {
    const onResize = () => {
      setGlassPos((prev) => {
        if (!prev || !glassRef.current) return prev;
        const maxLeft = Math.max(0, window.innerWidth - glassRef.current.offsetWidth);
        const maxTop = Math.max(0, window.innerHeight - glassRef.current.offsetHeight);
        return {
          left: Math.max(0, Math.min(maxLeft, prev.left)),
          top: Math.max(0, Math.min(maxTop, prev.top)),
        };
      });
    };
    window.addEventListener('resize', onResize);
    window.addEventListener('orientationchange', onResize);
    return () => {
      window.removeEventListener('resize', onResize);
      window.removeEventListener('orientationchange', onResize);
    };
  }, []);

  if (pidDisabledBySa) {
    return (
      <section className="bg-white border border-red-200 rounded-2xl p-6 text-center space-y-2 shadow-sm">
        <div className="text-sm font-extrabold text-red-900">
          Layar Kontrol Ujian / PID Dinonaktifkan Sementara
        </div>
        <p className="text-xs text-slate-600 max-w-lg mx-auto">
          Fitur Layar PID Kontrol Ujian sedang dinonaktifkan oleh Super Admin. Silakan hubungi pengelola pusat untuk mengaktifkan kembali.
        </p>
      </section>
    );
  }

  return (
    <section className="space-y-4">
      <div className="bg-white border border-slate-200 rounded-2xl p-3.5 sm:px-5 flex flex-wrap items-center justify-between gap-3">
        <div className="flex items-center gap-2.5">
          <YayasanLogo className="w-10 h-10 rounded-lg bg-slate-50 p-0.5 border border-slate-200" />
          {effectiveUnit === 'SMKS' && (
            <UnitLogo
              unit="SMKS"
              className="w-10 h-10 rounded-lg bg-slate-50 p-0.5 border border-slate-200"
            />
          )}
          <div>
            <div className="font-extrabold text-sm sm:text-base text-slate-900">
              YAYASAN GIAT BANGUN NEGERI — Kontrol Ujian Real-time
            </div>
            <p className="text-xs text-slate-500">
              Layar Pengawas / Proktor Ujian Semester (TKA) · SMKS, SMPS &amp; SDS
            </p>
          </div>
        </div>
        <div className="flex flex-wrap items-center gap-2">
          <select
            value={effectiveUnit}
            onChange={(e) => {
              if (!curRole.isGlobal && e.target.value !== curRole.unit) {
                onDeniedAction(`Tugas Anda khusus ${curRole.unit}`);
                return;
              }
              setFilterUnit(e.target.value);
              setFilterKelas('');
              setFilterMapel('');
            }}
            className="px-3 py-1.5 border border-slate-200 rounded-lg text-xs font-semibold bg-white"
          >
            <option value="">Semua Satuan Pendidikan</option>
            <option value="SMKS">SMKS GIAT BANGUN NEGERI</option>
            <option value="SMPS">SMPS GIAT BANGUN NEGERI</option>
            <option value="SDS">SDS GIAT BANGUN NEGERI</option>
          </select>
          <div className="inline-flex items-center gap-1">
            <button
              type="button"
              onClick={() => {
                const next = !soundEnabled;
                setSoundEnabled(next);
                safeSetStorage('tka_kontrol_violation_sound', next ? 'on' : 'off');
                if (next) {
                  void playViolationChime(true);
                  onToast('Suara notifikasi pelanggaran diaktifkan.');
                } else {
                  onToast('Suara notifikasi pelanggaran dimatikan.');
                }
              }}
              title={
                soundEnabled
                  ? audioUnlocked
                    ? 'Suara notifikasi pelanggaran aktif (klik untuk mematikan)'
                    : 'Klik atau sentuh layar agar audio peramban aktif'
                  : 'Suara notifikasi pelanggaran mati (klik untuk mengaktifkan)'
              }
              className={`inline-flex items-center gap-1.5 px-3 py-1.5 rounded-lg border text-xs font-bold cursor-pointer transition-colors ${
                soundEnabled
                  ? 'bg-emerald-50 border-emerald-300 text-emerald-900 hover:bg-emerald-100'
                  : 'bg-slate-100 border-slate-200 text-slate-600 hover:bg-slate-200'
              }`}
            >
              {soundEnabled ? (
                <Volume2 className="w-3.5 h-3.5 text-emerald-700 shrink-0" />
              ) : (
                <VolumeX className="w-3.5 h-3.5 text-slate-500 shrink-0" />
              )}
              <span>{soundEnabled ? 'Suara Pelanggaran: ON' : 'Suara Pelanggaran: OFF'}</span>
            </button>
            {soundEnabled && (
              <button
                type="button"
                onClick={() => {
                  void playViolationChime(true);
                  onToast('Tes suara notifikasi pelanggaran diputar.');
                }}
                title="Uji bunyi chime notifikasi & aktifkan audio perangkat"
                className="px-2.5 py-1.5 rounded-lg bg-emerald-600 text-white hover:bg-emerald-700 text-xs font-bold cursor-pointer"
              >
                Tes
              </button>
            )}
          </div>
          <button
            type="button"
            onClick={() => setShowPerfDashboard((v) => !v)}
            className={`px-3 py-1.5 rounded-lg border text-xs font-bold cursor-pointer transition-colors ${
              showPerfDashboard
                ? 'bg-teal-50 border-teal-300 text-teal-900 hover:bg-teal-100'
                : 'bg-slate-100 border-slate-200 text-slate-800 hover:bg-slate-200'
            }`}
          >
            {showPerfDashboard ? 'Sembunyikan Grafik Performa' : 'Tampilkan Grafik Performa'}
          </button>
          <button
            type="button"
            onClick={() => setGlassHidden((v) => !v)}
            className="px-3 py-1.5 rounded-lg bg-slate-100 border border-slate-200 text-xs font-bold text-slate-800 cursor-pointer"
          >
            {glassHidden ? 'Tampilkan Kotak Nilai' : 'Kotak Nilai Transparan'}
          </button>
        </div>
      </div>

      <div
        className={`rounded-xl p-3 text-xs sm:text-sm border ${
          !isPublicPidReadOnly && resetLocked
            ? 'bg-red-50 border-red-200 text-red-900'
            : 'bg-teal-50 border-teal-200 text-teal-900'
        }`}
      >
        {isPublicPidReadOnly ? (
          <div className="text-center leading-relaxed">
            <strong className="tracking-wide">MODE KONTROL PID</strong>{' '}
            <span>
              (Pemantauan peserta ujian, progres soal, pelanggaran, dan akumulasi nilai Yayasan Giat Bangun Negeri tampil secara real-time)
            </span>
          </div>
        ) : resetLocked ? (
          <>
            <strong>Proteksi Ujian Aktif (29-11-2026 s/d 15-12-2026):</strong> Penghapusan sesi yang sudah
            selesai dikunci otomatis.
          </>
        ) : rawResetLocked && isRealSuperAdmin ? (
          <>
            <strong>Mode Super Admin Aktif (Periode Ujian 29-11-2026 s/d 15-12-2026):</strong> Super Admin memiliki akses penuh edit, koreksi, hapus, dan reset tanpa batasan.
          </>
        ) : (
          <>
            <strong>Layar Kontrol Ujian Real-time:</strong> Pemantauan peserta ujian Yayasan Giat Bangun
            Negeri secara penuh.
          </>
        )}
      </div>

      <div className="grid grid-cols-2 sm:grid-cols-4 gap-2.5">
        <div className="bg-white border border-slate-200 rounded-xl p-3">
          <div className="font-mono text-2xl font-extrabold text-indigo-700">
            {baseSessions.filter((s) => s.status === 'ongoing').length}
          </div>
          <div className="text-[11px] font-semibold text-slate-500 mt-0.5">Sedang Ujian</div>
        </div>
        <div className="bg-white border border-slate-200 rounded-xl p-3">
          <div className="font-mono text-2xl font-extrabold text-green-700">
            {baseSessions.filter((s) => s.status !== 'ongoing').length}
          </div>
          <div className="text-[11px] font-semibold text-slate-500 mt-0.5">Selesai</div>
        </div>
        <div className="bg-white border border-slate-200 rounded-xl p-3">
          <div className="font-mono text-2xl font-extrabold text-teal-700">
            {baseSessions.filter((s) => Boolean(s.accepted)).length}
          </div>
          <div className="text-[11px] font-semibold text-slate-500 mt-0.5">Diterima Pengawas</div>
        </div>
        <div className="bg-white border border-slate-200 rounded-xl p-3">
          <div className="font-mono text-2xl font-extrabold text-red-700">
            {baseSessions.filter((s) => (s.violations || 0) > 0).length}
          </div>
          <div className="text-[11px] font-semibold text-slate-500 mt-0.5">Terindikasi Pelanggaran</div>
        </div>
      </div>

      {!isPublicPidReadOnly && (
        <div className="bg-white border border-slate-200 rounded-xl p-3 flex flex-wrap items-center justify-between gap-2.5">
          <button
            type="button"
            onClick={() =>
              guardAction(globalDeny, () =>
                onSaveSettings(
                  { globalPracticeLocked: !examSettings?.globalPracticeLocked },
                  'ALL',
                  'Ubah Kunci Latihan',
                  'Kontrol Ujian'
                )
              )
            }
            className={`px-3.5 py-2 rounded-lg text-xs font-bold cursor-pointer ${
              globalDeny ? 'role-locked ' : ''
            }${examSettings?.globalPracticeLocked ? 'bg-green-600 text-white' : 'bg-amber-600 text-white'}`}
          >
            {examSettings?.globalPracticeLocked ? 'Buka Kunci Latihan Global' : 'Kunci Mode Latihan Global'}
          </button>

          <div className="flex flex-wrap items-center gap-2">
            <button
              type="button"
              onClick={() =>
                guardAction(globalDeny, () =>
                  onSaveSettings(
                    { examBrowserMode: !(examSettings?.examBrowserMode !== false) },
                    'ALL',
                    'ExamBrowser Global',
                    'Kontrol Ujian'
                  )
                )
              }
              className={`px-3 py-2 rounded-lg text-xs font-bold cursor-pointer ${
                globalDeny ? 'role-locked ' : ''
              }${
                examSettings?.examBrowserMode !== false
                  ? 'bg-green-600 text-white'
                  : 'bg-slate-100 border border-slate-200 text-slate-800'
              }`}
            >
              {examSettings?.examBrowserMode !== false ? 'ExamBrowser Aktif' : 'ExamBrowser Nonaktif'}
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
              className={`px-2.5 py-2 border border-slate-200 rounded-lg text-xs bg-white ${
                globalDeny ? 'role-locked' : ''
              }`}
            >
              <option value="1">Batas: 1x Pelanggaran</option>
              <option value="2">Batas: 2x Pelanggaran</option>
              <option value="3">Batas: 3x Pelanggaran</option>
              <option value="5">Batas: 5x Pelanggaran</option>
              <option value="0">Batas: 0 (Kunci Layar Saja)</option>
            </select>

            <button
              type="button"
              onClick={() => guardAction(globalDeny, () => downloadKioskBat())}
              className={`px-3 py-2 rounded-lg text-xs font-bold bg-slate-100 border border-slate-200 text-slate-800 cursor-pointer ${
                globalDeny ? 'role-locked' : ''
              }`}
            >
              Peluncur Kiosk (.bat)
            </button>
          </div>
        </div>
      )}

      {showPerfDashboard && (
        <PidPerformanceDashboard
          sessions={sessions}
          subjects={subjects}
          examSettings={examSettings}
          effectiveUnit={effectiveUnit}
          filterKelas={filterKelas}
          filterMapel={filterMapel}
          isPublicPidReadOnly={isPublicPidReadOnly}
          globalDeny={globalDeny}
          onSaveSettings={onSaveSettings}
          onDeniedAction={onDeniedAction}
          onToast={onToast}
        />
      )}

      <div className="bg-white border border-slate-200 rounded-2xl p-4">
        <div className="flex flex-wrap items-center justify-between gap-2.5">
          <div>
            <h2 className="text-base font-extrabold text-slate-900">Pemantauan Peserta Ujian Real-time</h2>
            <p className="text-xs text-slate-500">
              Nilai disensor selama ujian berlangsung dan otomatis tampil setelah ujian selesai.
              {!isPublicPidReadOnly && (
                <>
                  {' '}
                  Aksi: <strong>Koreksi</strong>, <strong>Terima</strong>
                  {(!isAuthenticated || curRole.canResetDelete) && (
                    <>
                      , atau <strong>Hapus</strong>
                    </>
                  )}
                  {isAuthenticated &&
                    !curRole.canResetDelete &&
                    ' (Mode Operator: hanya akses edit/koreksi, tidak bisa menghapus)'}
                  .
                </>
              )}
            </p>
          </div>
          <div className="flex flex-wrap gap-2">
            <input
              type="search"
              value={searchStudent}
              onChange={(e) => setSearchStudent(e.target.value)}
              placeholder="Cari nama siswa..."
              className="px-3 py-1.5 border border-slate-200 rounded-lg text-xs w-44"
            />
            <select
              value={filterKelas}
              onChange={(e) => {
                setFilterKelas(e.target.value);
                setFilterMapel('');
              }}
              className="px-2.5 py-1.5 border border-slate-200 rounded-lg text-xs bg-white"
            >
              <option value="">Semua Kelas</option>
              {kelasOptions.map((k) => (
                <option key={k} value={k}>
                  Kelas {k}
                </option>
              ))}
            </select>
            <select
              value={filterMapel}
              onChange={(e) => setFilterMapel(e.target.value)}
              className="px-2.5 py-1.5 border border-slate-200 rounded-lg text-xs bg-white max-w-[200px]"
            >
              <option value="">Semua Mapel</option>
              {mapelOptions.map((m) => (
                <option key={m} value={m}>
                  {m}
                </option>
              ))}
            </select>
            <select
              value={filterStatus}
              onChange={(e) => setFilterStatus(e.target.value as 'all' | 'ongoing' | 'done')}
              className="px-2.5 py-1.5 border border-slate-200 rounded-lg text-xs bg-white"
            >
              <option value="all">Semua Status</option>
              <option value="ongoing">Sedang Ujian</option>
              <option value="done">Selesai</option>
            </select>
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
                <th className="px-3 py-2.5">Guru Pengampu</th>
                <th className="px-3 py-2.5">Status</th>
                <th className="px-3 py-2.5">Terjawab</th>
                <th className="px-3 py-2.5">Pelanggaran</th>
                <th className="px-3 py-2.5">Nilai</th>
                <th className="px-3 py-2.5">Sisa/Durasi</th>
                {!isPublicPidReadOnly && <th className="px-3 py-2.5 text-right">Aksi</th>}
              </tr>
            </thead>
            <tbody className="divide-y divide-slate-200">
              {!filtered.length ? (
                <tr>
                  <td colSpan={isPublicPidReadOnly ? 10 : 11} className="px-3 py-7 text-center text-xs text-slate-500">
                    Belum ada peserta ujian sesuai filter.
                  </td>
                </tr>
              ) : (
                filtered.map((s) => {
                  const u = s.unit || 'SMKS';
                  const rem =
                    s.status === 'ongoing'
                      ? Math.max(0, (s.endTime - Date.now()) / 1000)
                      : s.usedSec || 0;
                  const guru = s.teacherName || subjects.find((x) => x.id === s.subjectId)?.teacherName || '-';
                  const viol = s.violations || 0;
                  const info = getScoreInfo(s);
                  const unitOk = canManageUnit(u);
                  const canDel = canResetOrDeleteUnit(u);
                  const delBlk = resetLocked && s.status !== 'ongoing';

                  return (
                    <tr key={s.id}>
                      <td className="px-3 py-2 font-semibold">
                        {s.studentName}
                        {s.practice ? ' (latihan)' : ''}
                      </td>
                      <td className="px-3 py-2 font-bold text-xs">{u}</td>
                      <td className="px-3 py-2">{s.kelas}</td>
                      <td className="px-3 py-2">{s.subject}</td>
                      <td className="px-3 py-2 text-xs text-slate-500">{guru}</td>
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
                        {info.answered}/{s.total}
                      </td>
                      <td
                        className={`px-3 py-2 font-mono font-bold ${
                          viol > 0 ? 'text-red-700' : 'text-slate-500'
                        }`}
                      >
                        {viol}x
                      </td>
                      <td className="px-3 py-2 font-mono">
                        {s.status !== 'ongoing' && s.score >= 0 ? (
                          <strong>{s.score}</strong>
                        ) : (
                          <span className="inline-block px-2 py-0.5 rounded bg-slate-100 text-slate-500 text-[11px] font-bold tracking-widest">
                            •••
                          </span>
                        )}
                      </td>
                      <td className="px-3 py-2 font-mono">{fmtTime(rem)}</td>
                      {!isPublicPidReadOnly && (
                        <td className="px-3 py-2 text-right">
                          <div className="inline-flex items-center gap-1.5">
                            <button
                              type="button"
                              onClick={() => guardAction(unitOk ? '' : denyMsgForUnit(u), () => onOpenKoreksi(s, false))}
                              className={`px-2.5 py-1 rounded-md text-[11px] font-bold bg-indigo-50 text-indigo-900 border border-indigo-200 cursor-pointer ${
                                !unitOk ? 'role-locked' : ''
                              }`}
                            >
                              Koreksi
                            </button>
                            <button
                              type="button"
                              onClick={() => guardAction(unitOk ? '' : denyMsgForUnit(u), () => onTerimaSession(s, false))}
                              className={`px-2.5 py-1 rounded-md text-[11px] font-bold cursor-pointer ${
                                !unitOk ? 'role-locked ' : ''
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
                              onClick={() =>
                                guardAction(unitOk ? '' : denyMsgForUnit(u), async () => {
                                  await updateDoc(doc(db, 'sessions', s.id), {
                                    violations: 0,
                                    violationReason: '',
                                    updatedAt: serverTimestamp(),
                                  });
                                  onToast(`Pelanggaran ${s.studentName} direset.`);
                                })
                              }
                              className={`px-2.5 py-1 rounded-md text-[11px] font-bold bg-slate-100 border border-slate-200 text-slate-800 disabled:opacity-45 cursor-pointer ${
                                !unitOk ? 'role-locked' : ''
                              }`}
                            >
                              Reset Pel
                            </button>
                            {(!isAuthenticated || canDel) && (
                              <button
                                type="button"
                                disabled={canDel && delBlk}
                                onClick={() => {
                                  const deny = !unitOk
                                    ? denyMsgForUnit(u)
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
                      )}
                    </tr>
                  );
                })
              )}
            </tbody>
          </table>
        </div>
      </div>

      {/* Kotak Transparan Nilai Siswa (Responsive + Touch/Mouse Draggable) */}
      {!glassHidden && (
        <aside
          ref={glassRef}
          aria-label="Kotak Transparan Nilai Siswa"
          style={
            glassPos
              ? { left: `${glassPos.left}px`, top: `${glassPos.top}px` }
              : undefined
          }
          className={`fixed z-40 no-print glass-panel border border-white/25 rounded-2xl shadow-2xl text-slate-50 overflow-hidden flex flex-col ${
            glassPos ? '' : 'right-3 bottom-3 sm:right-5 sm:bottom-5'
          } ${
            glassMin
              ? 'w-auto min-w-[260px]'
              : 'w-[calc(100vw-24px)] sm:w-[480px] lg:w-[50vw] lg:min-w-[500px] max-w-[calc(100vw-24px)] max-h-[54vh]'
          }`}
        >
          <div
            onPointerDown={handlePointerDown}
            onPointerMove={handlePointerMove}
            onPointerUp={handlePointerUp}
            onPointerCancel={handlePointerUp}
            title="Seret untuk memindahkan posisi kotak"
            className="flex items-center justify-between gap-2.5 px-3.5 py-3 bg-white/10 border-b border-white/15 cursor-move select-none touch-none"
          >
            <div className="flex items-center gap-2 min-w-0">
              <span className="w-2 h-2 rounded-full bg-emerald-400 shrink-0" />
              <div className="min-w-0">
                <div className="text-xs sm:text-sm font-extrabold truncate">
                  Akumulasi Nilai Peserta Ujian
                </div>
                <div className="text-[11px] text-slate-300 truncate">
                  {finEnt.length > 0
                    ? `${onEnt.length} sedang ujian (disensor) · ${finEnt.length} selesai · Rata² ${avgScore}`
                    : onEnt.length > 0
                    ? `${onEnt.length} sedang ujian (nilai & benar disensor sementara)`
                    : '0 sedang ujian · 0 selesai'}
                </div>
              </div>
            </div>
            <button
              type="button"
              onClick={() => setGlassMin((v) => !v)}
              className="px-2.5 py-1 rounded-md bg-white/15 border border-white/20 text-[11px] font-bold text-white cursor-pointer shrink-0"
            >
              {glassMin ? 'Perbesar' : 'Perkecil'}
            </button>
          </div>

          {!glassMin && (
            <div className="flex flex-col min-h-0 flex-1">
              <div className="grid grid-cols-3 gap-2 px-3.5 py-2.5 bg-white/5 border-b border-white/10">
                <div className="bg-white/10 rounded-lg p-2">
                  <div className="font-mono text-base sm:text-lg font-extrabold text-emerald-300">
                    {finEnt.length > 0 ? avgScore : '•••'}
                  </div>
                  <div className="text-[10px] sm:text-[11px] text-slate-300">Rata² (Ujian Selesai)</div>
                </div>
                <div className="bg-white/10 rounded-lg p-2">
                  <div className="font-mono text-base sm:text-lg font-extrabold text-emerald-300">
                    {finEnt.length > 0 ? maxScore : '•••'}
                  </div>
                  <div className="text-[10px] sm:text-[11px] text-slate-300">Tertinggi (Ujian Selesai)</div>
                </div>
                <div className="bg-white/10 rounded-lg p-2">
                  <div className="font-mono text-base sm:text-lg font-extrabold text-emerald-300">
                    {finEnt.length > 0 ? `${sumCor}/${sumTot}` : '•••'}
                  </div>
                  <div className="text-[10px] sm:text-[11px] text-slate-300">Benar Kumulatif</div>
                </div>
              </div>

              <div className="flex-1 overflow-y-auto px-3 py-2 space-y-1.5 min-h-[140px]">
                {!glassEntries.length ? (
                  <div className="py-6 text-center text-xs text-slate-300">Menunggu peserta ujian...</div>
                ) : (
                  glassEntries.map(({ session: s, info }) => {
                    const isOn = s.status === 'ongoing';
                    const pct = Math.min(100, Math.round((info.answered / info.total) * 100));
                    return (
                      <div
                        key={s.id}
                        className="flex items-center justify-between gap-3 px-3 py-2 rounded-xl bg-white/10 border border-white/15"
                      >
                        <div className="flex-1 min-w-0">
                          <div className="text-xs sm:text-sm font-bold truncate">
                            [{s.unit || 'SMKS'}] {s.studentName}
                            {s.practice ? ' (Latihan)' : ''}
                          </div>
                          <div className="text-[11px] text-slate-300 truncate">
                            {isOn
                              ? `Kls ${s.kelas} · ${s.subject} · Jawab ${info.answered}/${info.total} · Nilai & benar disensor selama ujian`
                              : `Kls ${s.kelas} · ${s.subject} · Jawab ${info.answered}/${info.total} (B:${info.correct} S:${info.wrong})`}
                          </div>
                          <div className="h-1 w-full rounded-full bg-white/20 mt-1.5 overflow-hidden">
                            <span
                              style={{ width: `${pct}%` }}
                              className={`block h-full rounded-full transition-all ${
                                isOn ? 'bg-emerald-400' : 'bg-blue-400'
                              }`}
                            />
                          </div>
                        </div>
                        <div className="text-right shrink-0">
                          {isOn ? (
                            <>
                              <div className="px-2 py-0.5 rounded bg-white/15 text-amber-200 font-mono text-xs font-bold tracking-widest">
                                •••
                              </div>
                              <div className="text-[9px] font-bold text-amber-200 mt-1">DISENSOR</div>
                            </>
                          ) : (
                            <>
                              <div className="font-mono text-lg font-extrabold leading-tight text-blue-300">
                                {info.score ?? 0}
                              </div>
                              <div className="text-[9px] font-bold text-blue-200">SELESAI</div>
                            </>
                          )}
                        </div>
                      </div>
                    );
                  })
                )}
              </div>
            </div>
          )}
        </aside>
      )}
    </section>
  );
};
