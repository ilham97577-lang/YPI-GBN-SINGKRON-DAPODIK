import React, { useCallback, useEffect, useRef, useState } from 'react';
import { getRedirectResult, onAuthStateChanged, signOut, type User } from 'firebase/auth';
import {
  collection,
  doc,
  getDocs,
  onSnapshot,
  query,
  serverTimestamp,
  setDoc,
  updateDoc,
  where,
} from 'firebase/firestore';
import {
  auth,
  browserPopupRedirectResolver,
  db,
  getFirebaseUserEmail,
  handleFirestoreError,
  OperationType,
  reconnectFirestoreNetwork,
  testConnection,
  translateGoogleAuthError,
} from './firebase';
import {
  ALL_UNITS,
  buildWaLink,
  buildWaNotifyMessage,
  clampInt,
  clampStr,
  DEFAULT_BS_SCORING_MODE,
  DEFAULT_DISABLED_FEATURES,
  DEFAULT_PGK_SCORING_MODE,
  DEFAULT_WA_NOTIFY_NUMBER,
  formatWaDisplayNumber,
  formatWaPhoneDigits,
  getOrCreateDeviceId,
  gradeFromBank,
  isBootstrapEmail,
  ROLES,
  safeGetSessionStorage,
  safeGetStorage,
  safeRemoveSessionStorage,
  safeSetStorage,
  sanitizeClassTargets,
  SETTINGS_DOC_ID,
  toEmailDocId,
  type AdminLog,
  type BsScoringMode,
  type ExamSession,
  type ExamSettings,
  type PgkScoringMode,
  type PortalTab,
  type Question,
  type QuestionInputNotice,
  type RoleCode,
  type StaffAccount,
  type Subject,
  type UnitCode,
} from './types';
import { BookOpenCheck, Copy, Download, GraduationCap, Lock, MessageCircle, MonitorCheck, ShieldCheck, X } from 'lucide-react';
import { SuperAdminPortal } from './components/SuperAdminPortal';
import { PanelGuruPortal } from './components/PanelGuruPortal';
import { AdminSmksPortal } from './components/AdminSmksPortal';
import { KontrolUjianPortal } from './components/KontrolUjianPortal';
import { PortalSiswa } from './components/PortalSiswa';
import { AkunModal, ConfirmModal, DownloadModal, KoreksiModal, LoginModal } from './components/Modals';
import { LOGO_SMKS_SRC, LOGO_YAYASAN_SRC } from './components/UnitLogos';
import { resolveAssetSrc } from './utils/assetUrl';
import { copyTextUniversal, getLatestSharedOrigin } from './utils/tkaActions';

const CLASSROOM_BG_SRC = '/src/assets/images/classroom_learning_bg_1795496900732.jpg';
const VALID_PORTAL_TABS: PortalTab[] = [
  'super_admin',
  'panel_guru',
  'kontrol_ujian',
  'portal_siswa',
];

function getInitialParam(name: string): string {
  try {
    return new URLSearchParams(window.location.search || '').get(name) || '';
  } catch {
    return '';
  }
}

function getInitialPathPortal(): { tab: PortalTab; isolated: boolean } | null {
  try {
    const p = (window.location.pathname || '').toLowerCase().replace(/\/+$/, '');
    if (p === '/portal-siswa' || p === '/siswa') {
      return { tab: 'portal_siswa', isolated: true };
    }
    if (p === '/kontrol-ujian' || p === '/pid') {
      return { tab: 'kontrol_ujian', isolated: true };
    }
  } catch {
    // Ignore pathname access issues
  }
  return null;
}

function getInitialPortal(): PortalTab {
  const iso = getInitialIsolated();
  const qp = getInitialParam('tab') as PortalTab;
  if (VALID_PORTAL_TABS.includes(qp)) return qp;
  const pathMatch = getInitialPathPortal();
  if (pathMatch) return pathMatch.tab;
  if (typeof window !== 'undefined') {
    const preset = (window as unknown as { __TKA_DEFAULT_TAB__?: string }).__TKA_DEFAULT_TAB__ as PortalTab;
    if (preset && VALID_PORTAL_TABS.includes(preset)) {
      return preset;
    }
  }
  const sp = safeGetStorage('tka_allinone_portal') as PortalTab;
  if (VALID_PORTAL_TABS.includes(sp) && (iso || sp !== 'portal_siswa')) return sp;
  return 'super_admin';
}

function getInitialIsolated(): boolean {
  const qpIso = getInitialParam('isolated') || getInitialParam('standalone') || getInitialParam('kiosk');
  if (qpIso === '1' || qpIso === 'true') return true;
  if (getInitialPathPortal()?.isolated) return true;
  if (typeof window !== 'undefined') {
    const presetIso = (window as unknown as { __TKA_ISOLATED__?: boolean }).__TKA_ISOLATED__;
    if (presetIso === true) return true;
  }
  return false;
}

function getInitialRole(): RoleCode {
  const qr = getInitialParam('role') as RoleCode;
  if (qr && qr !== 'ADMIN_SMKS' && ROLES[qr]) return qr;
  const sr = safeGetStorage('tka_active_role') as RoleCode;
  if (sr && sr !== 'ADMIN_SMKS' && ROLES[sr]) return sr;
  return 'SUPER_ADMIN';
}

interface ToastItem {
  id: number;
  msg: string;
  isErr: boolean;
}

export default function App() {
  const [teacherId] = useState(() => getOrCreateDeviceId('tka_teacher_device_id', 'guru'));
  const [studentDeviceId] = useState(() => getOrCreateDeviceId('tka_student_device_id', 'dev'));

  const [activePortal, setActivePortal] = useState<PortalTab>(getInitialPortal);
  const [isIsolatedMode] = useState<boolean>(getInitialIsolated);
  const [activeRole, setActiveRole] = useState<RoleCode>(getInitialRole);
  const [currentUser, setCurrentUser] = useState<User | null>(null);
  const [authRole, setAuthRole] = useState<RoleCode | null>(null);
  const [staffName, setStaffName] = useState('');
  const [inStudentExam, setInStudentExam] = useState(false);

  const [examSettings, setExamSettings] = useState<ExamSettings | null>(null);
  const [subjects, setSubjects] = useState<Subject[]>([]);
  const [subjectsLoaded, setSubjectsLoaded] = useState(false);
  const [sessions, setSessions] = useState<ExamSession[]>([]);
  const [adminLogs, setAdminLogs] = useState<AdminLog[]>([]);
  const [staffAccounts, setStaffAccounts] = useState<StaffAccount[]>([]);
  const [, setTickNow] = useState(0);

  // Modals & notifications
  const [toasts, setToasts] = useState<ToastItem[]>([]);
  const [deniedBanner, setDeniedBanner] = useState<string | null>(null);
  const [korTarget, setKorTarget] = useState<{ session: ExamSession; withLog: boolean } | null>(null);
  const [confirmState, setConfirmState] = useState<{
    open: boolean;
    title: string;
    desc: string;
    okLabel: string;
    fn: (() => Promise<void>) | null;
  }>({ open: false, title: '', desc: '', okLabel: 'Konfirmasi', fn: null });
  const [loginModal, setLoginModal] = useState<{
    open: boolean;
    targetRole: RoleCode;
    statusMsg: string;
    statusIsErr: boolean;
  }>({ open: false, targetRole: activeRole, statusMsg: '', statusIsErr: false });
  const [akunModalOpen, setAkunModalOpen] = useState(false);
  const [downloadModalOpen, setDownloadModalOpen] = useState(false);
  const [waNotice, setWaNotice] = useState<QuestionInputNotice | null>(null);

  useEffect(() => {
    try {
      const url = new URL(window.location.href);
      const t = (url.searchParams.get('tab') || '').toLowerCase();
      const a = (url.searchParams.get('all_source') || '').toLowerCase();
      if (t === 'all_source' || a === '1' || a === 'true') {
        url.searchParams.delete('all_source');
        if (t === 'all_source') url.searchParams.delete('tab');
        window.history.replaceState(null, '', url.toString());
      }
    } catch {
      // Ignore history access errors
    }
  }, []);

  const toastTimerRef = useRef(0);
  const deniedTimerRef = useRef<number | undefined>(undefined);
  const unsubStaffDocRef = useRef<(() => void) | null>(null);
  const examSettingsRef = useRef<ExamSettings | null>(null);
  examSettingsRef.current = examSettings;
  const loginTargetRoleRef = useRef<RoleCode>(loginModal.targetRole);
  loginTargetRoleRef.current = loginModal.targetRole;
  const isIsolatedModeRef = useRef<boolean>(isIsolatedMode);
  isIsolatedModeRef.current = isIsolatedMode;

  const showToast = useCallback((msg: string, isErr = false) => {
    const id = ++toastTimerRef.current;
    setToasts((prev) => [...prev.slice(-3), { id, msg, isErr }]);
    window.setTimeout(() => {
      setToasts((prev) => prev.filter((t) => t.id !== id));
    }, 3200);
  }, []);

  const showDeniedAction = useCallback(
    (reason: string) => {
      setDeniedBanner(reason);
      clearTimeout(deniedTimerRef.current);
      deniedTimerRef.current = window.setTimeout(() => setDeniedBanner(null), 2600);
      showToast(`Anda tidak diizinkan: ${reason}`, true);
    },
    [showToast]
  );

  const currentEmail = getFirebaseUserEmail(currentUser);
  const isAuthenticated = Boolean(currentUser && authRole && ROLES[authRole]);
  const isBootstrapUser = Boolean(
    currentEmail && currentUser?.emailVerified && isBootstrapEmail(currentEmail)
  );
  const isRealSuperAdmin = Boolean(authRole === 'SUPER_ADMIN' || isBootstrapUser);
  const curRole = ROLES[activeRole] || ROLES.SUPER_ADMIN;
  const actorId = clampStr(currentEmail ? currentEmail : teacherId, 128);

  const canManageUnit = useCallback(
    (uCode: UnitCode) => {
      if (!isAuthenticated) return false;
      if (isRealSuperAdmin) return curRole.isGlobal || curRole.unit === uCode;
      if (examSettingsRef.current?.disabledFeatures?.operatorEdit) return false;
      return curRole.isGlobal || curRole.unit === uCode;
    },
    [isAuthenticated, isRealSuperAdmin, curRole]
  );

  const canResetOrDeleteUnit = useCallback(
    (uCode: UnitCode) => {
      if (!isAuthenticated) return false;
      if (isRealSuperAdmin && curRole.isGlobal) return true;
      return canManageUnit(uCode) && curRole.canResetDelete;
    },
    [isAuthenticated, isRealSuperAdmin, canManageUnit, curRole]
  );

  const denyMsgForUnit = useCallback(
    (uCode: UnitCode) => {
      if (!isAuthenticated) return 'Silakan klik Login Google terlebih dahulu';
      if (!isRealSuperAdmin && examSettings?.disabledFeatures?.operatorEdit) {
        return 'Akses edit Operator & Admin Unit sedang dinonaktifkan sementara oleh Super Admin';
      }
      if (!canManageUnit(uCode)) return `Tugas Anda khusus ${curRole.unit || 'pusat'} (bukan ${uCode})`;
      return 'Anda tidak memiliki izin';
    },
    [isAuthenticated, isRealSuperAdmin, examSettings, canManageUnit, curRole]
  );

  const logAdminAction = useCallback(
    async (unit: 'ALL' | UnitCode, action: string, detail: string) => {
      if (!isAuthenticated) return;
      try {
        const lid = `log_${Date.now()}_${Math.random().toString(36).slice(2, 7)}`;
        await setDoc(doc(db, 'superadmin_logs', lid), {
          actor: clampStr(
            currentEmail ? `${staffName || curRole.label} (${currentEmail})` : curRole.label,
            128
          ),
          unit: ALL_UNITS.includes(unit as UnitCode) ? unit : 'ALL',
          action: clampStr(action, 120),
          detail: clampStr(detail, 300),
          createdAt: serverTimestamp(),
        });
      } catch {
        // Non-blocking audit write
      }
    },
    [isAuthenticated, currentEmail, staffName, curRole.label]
  );

  const notifyQuestionInput = useCallback(
    async (payload: {
      unit: UnitCode;
      kelas: string;
      subject: string;
      actionLabel: string;
      count: number;
      sampleText?: string;
    }) => {
      const cur = examSettingsRef.current;
      const waEnabled = cur?.waNotifyEnabled !== false;
      const targetPhone = formatWaDisplayNumber(cur?.waNotifyNumber || DEFAULT_WA_NOTIFY_NUMBER);
      const actorLabel = currentEmail
        ? `${staffName || curRole.shortLabel} (${currentEmail})`
        : curRole.shortLabel;
      const message = buildWaNotifyMessage({ ...payload, actor: actorLabel });
      const waLink = buildWaLink(targetPhone, message);

      await logAdminAction(
        payload.unit,
        'Notifikasi Input Soal (WA)',
        `WA ${targetPhone} · Kls ${payload.kelas} · ${payload.subject} · ${payload.actionLabel} (${payload.count} soal)`
      );

      if (!waEnabled) return;

      const webhookUrl = clampStr(cur?.waWebhookUrl || '', 300);
      let webhookSent = false;
      if (webhookUrl && /^https:\/\//i.test(webhookUrl)) {
        try {
          const resp = await fetch(webhookUrl, {
            method: 'POST',
            headers: { 'Content-Type': 'application/json' },
            body: JSON.stringify({
              phone: formatWaPhoneDigits(targetPhone),
              target: formatWaPhoneDigits(targetPhone),
              rawPhone: targetPhone,
              message,
              unit: payload.unit,
              kelas: payload.kelas,
              subject: payload.subject,
              actionLabel: payload.actionLabel,
              count: payload.count,
              actor: actorLabel,
            }),
          });
          webhookSent = resp.ok;
        } catch {
          webhookSent = false;
        }
      }

      const createdAtStr = new Date().toLocaleTimeString('id-ID', {
        hour: '2-digit',
        minute: '2-digit',
        second: '2-digit',
      });

      setWaNotice({
        id: Date.now(),
        unit: payload.unit,
        kelas: payload.kelas,
        subject: payload.subject,
        actionLabel: payload.actionLabel,
        count: payload.count,
        actor: actorLabel,
        sampleText: payload.sampleText,
        targetPhone,
        waLink,
        message,
        webhookSent,
        createdAtStr,
      });
    },
    [currentEmail, staffName, curRole.shortLabel, logAdminAction]
  );

  const buildSettingsPayload = useCallback(
    (overrides: Partial<ExamSettings> = {}) => {
      const cur = examSettingsRef.current;
      return {
        globalPracticeLocked: Boolean(overrides.globalPracticeLocked ?? cur?.globalPracticeLocked ?? false),
        autoLockPracticeInExamWindow: Boolean(
          overrides.autoLockPracticeInExamWindow ?? cur?.autoLockPracticeInExamWindow ?? true
        ),
        examBrowserMode:
          overrides.examBrowserMode !== undefined
            ? Boolean(overrides.examBrowserMode)
            : cur?.examBrowserMode !== false,
        maxViolations: clampInt(overrides.maxViolations ?? cur?.maxViolations ?? 5, 0, 20),
        unitLocks: overrides.unitLocks || cur?.unitLocks || { SMKS: false, SMPS: false, SDS: false },
        unitPracticeLocked:
          overrides.unitPracticeLocked || cur?.unitPracticeLocked || { SMKS: false, SMPS: false, SDS: false },
        unitExamBrowser:
          overrides.unitExamBrowser || cur?.unitExamBrowser || { SMKS: true, SMPS: true, SDS: true },
        broadcastMessage: clampStr(
          overrides.broadcastMessage !== undefined ? overrides.broadcastMessage : cur?.broadcastMessage || '',
          500
        ),
        broadcastTarget: overrides.broadcastTarget || cur?.broadcastTarget || 'ALL',
        waNotifyEnabled:
          overrides.waNotifyEnabled !== undefined
            ? Boolean(overrides.waNotifyEnabled)
            : cur?.waNotifyEnabled !== false,
        waNotifyNumber: clampStr(
          overrides.waNotifyNumber !== undefined
            ? overrides.waNotifyNumber
            : cur?.waNotifyNumber || DEFAULT_WA_NOTIFY_NUMBER,
          30
        ) || DEFAULT_WA_NOTIFY_NUMBER,
        waWebhookUrl: clampStr(
          overrides.waWebhookUrl !== undefined ? overrides.waWebhookUrl : cur?.waWebhookUrl || '',
          300
        ),
        disabledFeatures: {
          ...DEFAULT_DISABLED_FEATURES,
          ...(cur?.disabledFeatures || {}),
          ...(overrides.disabledFeatures || {}),
        },
        patentedBroadcast: Boolean(overrides.patentedBroadcast ?? cur?.patentedBroadcast),
        patentedWaConfig: Boolean(overrides.patentedWaConfig ?? cur?.patentedWaConfig),
        patentedGlobalPolicy: Boolean(overrides.patentedGlobalPolicy ?? cur?.patentedGlobalPolicy),
        pgkScoringMode: (overrides.pgkScoringMode ?? cur?.pgkScoringMode ?? DEFAULT_PGK_SCORING_MODE) as PgkScoringMode,
        bsScoringMode: (overrides.bsScoringMode ?? cur?.bsScoringMode ?? DEFAULT_BS_SCORING_MODE) as BsScoringMode,
        classTargets: sanitizeClassTargets(overrides.classTargets ?? cur?.classTargets ?? {}),
        updatedBy: actorId,
        updatedAt: serverTimestamp(),
      };
    },
    [actorId]
  );

  const buildSettingsPayloadRef = useRef(buildSettingsPayload);
  buildSettingsPayloadRef.current = buildSettingsPayload;

  const saveSettings = useCallback(
    async (
      overrides: Partial<ExamSettings>,
      logUnit: 'ALL' | UnitCode,
      logTitle: string,
      logDetail: string
    ) => {
      if (!isAuthenticated || !isRealSuperAdmin || !curRole.isGlobal) {
        showDeniedAction('Khusus Super Admin yang terlogin untuk mengubah kebijakan global');
        return;
      }
      try {
        await setDoc(doc(db, 'settings', SETTINGS_DOC_ID), buildSettingsPayload(overrides), { merge: true });
        if (logTitle) await logAdminAction(logUnit || 'ALL', logTitle, logDetail || '');
        showToast('Pengaturan diperbarui.');
      } catch (err) {
        handleFirestoreError(err, OperationType.WRITE, `settings/${SETTINGS_DOC_ID}`, false);
        showToast(`Gagal menyimpan pengaturan: ${err instanceof Error ? err.message : String(err)}`, true);
      }
    },
    [isAuthenticated, isRealSuperAdmin, curRole.isGlobal, buildSettingsPayload, logAdminAction, showToast, showDeniedAction]
  );

  const handleTerimaSession = useCallback(
    async (s: ExamSession, withLog: boolean) => {
      if (!canManageUnit(s.unit || 'SMKS')) return;
      const now = Math.round(Date.now());
      try {
        let correct = clampInt(s.correct || 0, 0, 500);
        let wrong = clampInt(s.wrong || 0, 0, 500);
        let total = clampInt(Math.max(1, s.total || 1), 1, 500);
        let score = s.score >= 0 ? clampInt(s.score, 0, 100) : 0;
        if (s.status === 'ongoing' || s.score < 0) {
          const snap = await getDocs(
            query(
              collection(db, 'subjects', s.subjectId, 'questions'),
              where('subjectId', '==', s.subjectId)
            )
          );
          const qs = snap.docs
            .map((d) => ({ id: d.id, ...(d.data() as Omit<Question, 'id'>) }))
            .filter((q) => Array.isArray(q.options) && q.options.length >= 2)
            .sort((a, b) => (a.order ?? 0) - (b.order ?? 0));
          if (qs.length) {
            const g = gradeFromBank(qs, s.answers || {}, examSettingsRef.current);
            correct = g.correct;
            wrong = g.wrong;
            total = g.total;
            score = g.score;
          }
        }
        const nextStatus = s.status === 'ongoing' ? 'submitted' : s.status;
        await updateDoc(doc(db, 'sessions', s.id), {
          status: nextStatus,
          submittedAt: s.submittedAt && s.submittedAt > 0 ? s.submittedAt : now,
          lastSeen: now,
          score,
          correct,
          wrong,
          total,
          usedSec:
            s.status === 'ongoing'
              ? clampInt(Math.round((now - s.startedAt) / 1000), 0, 86400)
              : clampInt(s.usedSec || 0, 0, 86400),
          autoSubmit: s.status === 'ongoing' ? true : Boolean(s.autoSubmit),
          accepted: true,
          acceptedAt: now,
          updatedAt: serverTimestamp(),
        });
        if (withLog) await logAdminAction(s.unit || 'SMKS', 'Terima Sesi Siswa', `${s.studentName} -> Nilai ${score}`);
        showToast(`Hasil ujian ${s.studentName} diterima (Nilai: ${score}).`);
      } catch (err) {
        handleFirestoreError(err, OperationType.UPDATE, `sessions/${s.id}`, false);
        showToast(`Gagal menerima sesi: ${err instanceof Error ? err.message : String(err)}`, true);
      }
    },
    [canManageUnit, isRealSuperAdmin, logAdminAction, showDeniedAction, showToast]
  );

  // Boot connection test + auto network recovery across mobile/desktop sleep/offline switches
  useEffect(() => {
    void testConnection().then((res) => {
      if (res.offline) {
        showToast('Koneksi Firebase terdeteksi offline. Periksa jaringan internet Anda.', true);
      }
    });
    const onOnline = () => {
      void reconnectFirestoreNetwork();
    };
    const onVisibility = () => {
      if (!document.hidden) {
        void reconnectFirestoreNetwork();
      }
    };
    window.addEventListener('online', onOnline);
    document.addEventListener('visibilitychange', onVisibility);
    return () => {
      window.removeEventListener('online', onOnline);
      document.removeEventListener('visibilitychange', onVisibility);
    };
  }, [showToast]);

  const resolveSignedInUser = useCallback(
    (user: User | null, fromManualLogin = false) => {
      if (unsubStaffDocRef.current) {
        unsubStaffDocRef.current();
        unsubStaffDocRef.current = null;
      }
      setCurrentUser(user);
      if (!user) {
        setAuthRole(null);
        setStaffName('');
        setDownloadModalOpen(false);
        setAkunModalOpen(false);
        if (!isIsolatedModeRef.current) {
          setActivePortal((prev) => {
            if (prev === 'portal_siswa') {
              safeSetStorage('tka_allinone_portal', 'super_admin');
              return 'super_admin';
            }
            return prev;
          });
        }
        setActiveRole((prev) => {
          if (prev === 'ADMIN_SMKS') {
            safeSetStorage('tka_active_role', 'SUPER_ADMIN');
            return 'SUPER_ADMIN';
          }
          return prev;
        });
        return;
      }

      const emailLower = getFirebaseUserEmail(user);

      if (!emailLower) {
        safeRemoveSessionStorage('tka_pending_login_role');
        safeRemoveSessionStorage('tka_pending_login_redirect');
        setAuthRole(null);
        setStaffName('');
        setLoginModal((prev) => ({
          ...prev,
          open: true,
          statusMsg: 'Akun Google tidak mengirimkan alamat email. Pilih akun Google lain yang aktif.',
          statusIsErr: true,
        }));
        return;
      }

      if (!user.emailVerified) {
        safeRemoveSessionStorage('tka_pending_login_role');
        safeRemoveSessionStorage('tka_pending_login_redirect');
        setAuthRole(null);
        setStaffName('');
        setLoginModal((prev) => ({
          ...prev,
          open: true,
          statusMsg: `Email akun Google (${emailLower}) belum terverifikasi oleh Google.`,
          statusIsErr: true,
        }));
        return;
      }

      const pendingRole = safeGetSessionStorage('tka_pending_login_role') as RoleCode;
      safeRemoveSessionStorage('tka_pending_login_role');
      safeRemoveSessionStorage('tka_pending_login_redirect');

      if (isBootstrapEmail(emailLower)) {
        const chosenRole =
          pendingRole && ROLES[pendingRole]
            ? pendingRole
            : ROLES[loginTargetRoleRef.current]
            ? loginTargetRoleRef.current
            : 'SUPER_ADMIN';
        setAuthRole('SUPER_ADMIN');
        setStaffName(user.displayName || 'Super Admin');
        setActiveRole(chosenRole);
        safeSetStorage('tka_active_role', chosenRole);
        setLoginModal((prev) => ({ ...prev, open: false, statusMsg: '', statusIsErr: false }));
        if (!isIsolatedModeRef.current && chosenRole === 'ADMIN_SMKS') {
          setActivePortal('panel_guru');
          safeSetStorage('tka_allinone_portal', 'panel_guru');
        }
        showToast(`Masuk sebagai Super Admin (${emailLower}).`);
        return;
      }

      const did = toEmailDocId(emailLower);
      if (fromManualLogin) {
        setLoginModal((prev) => ({
          ...prev,
          statusMsg: `Memeriksa hak akses akun ${emailLower}...`,
          statusIsErr: false,
        }));
      }

      unsubStaffDocRef.current = onSnapshot(
        doc(db, 'staff_accounts', did),
        (snap) => {
          if (snap.exists()) {
            const d = snap.data() as Omit<StaffAccount, 'id'>;
            if (d.active === true && ROLES[d.role]) {
              setAuthRole(d.role);
              setStaffName(d.name || user.displayName || emailLower);
              setActiveRole(d.role);
              safeSetStorage('tka_active_role', d.role);
              setLoginModal((prev) => ({ ...prev, open: false, statusMsg: '', statusIsErr: false }));
              if (!isIsolatedModeRef.current && d.role === 'ADMIN_SMKS') {
                setActivePortal('panel_guru');
                safeSetStorage('tka_allinone_portal', 'panel_guru');
              }
              showToast(`Masuk sebagai ${ROLES[d.role].shortLabel} (${emailLower}).`);
              return;
            }
          }
          setAuthRole(null);
          setStaffName('');
          setLoginModal((prev) => ({
            ...prev,
            open: true,
            statusMsg: `Akun Google (${emailLower}) belum didaftarkan atau dinonaktifkan oleh Super Admin (Bapak Ilham).`,
            statusIsErr: true,
          }));
        },
        (err) => {
          handleFirestoreError(err, OperationType.GET, `staff_accounts/${did}`, false);
          setAuthRole(null);
          setStaffName('');
          const errMsg = `Gagal memverifikasi izin akun (${emailLower}): ${err.message}`;
          setLoginModal((prev) => ({
            ...prev,
            open: true,
            statusMsg: errMsg,
            statusIsErr: true,
          }));
          showToast(errMsg, true);
        }
      );
    },
    [showToast]
  );

  // Auth listener, redirect login completion & staff resolution
  useEffect(() => {
    const wasRedirectPending = safeGetSessionStorage('tka_pending_login_redirect') === '1';

    void getRedirectResult(auth, browserPopupRedirectResolver)
      .then((res) => {
        if (res?.user) {
          resolveSignedInUser(res.user, true);
        } else if (wasRedirectPending && !auth.currentUser) {
          const pendingRole = safeGetSessionStorage('tka_pending_login_role') as RoleCode;
          safeRemoveSessionStorage('tka_pending_login_redirect');
          setLoginModal((prev) => ({
            ...prev,
            open: true,
            targetRole: pendingRole && ROLES[pendingRole] ? pendingRole : prev.targetRole,
            statusMsg:
              `Sesi Redirect Google tidak terbawa oleh pengaturan privasi peramban (umum di Safari ITP / mode privat). Ketuk "Masuk dengan Akun Google" (Popup) atau buka via ${getLatestSharedOrigin()}.`,
            statusIsErr: true,
          }));
        }
      })
      .catch((err) => {
        safeRemoveSessionStorage('tka_pending_login_redirect');
        const { message } = translateGoogleAuthError(err);
        setLoginModal((prev) => ({
          ...prev,
          open: true,
          statusMsg: message,
          statusIsErr: true,
        }));
      });

    const unsubAuth = onAuthStateChanged(auth, (user) => {
      resolveSignedInUser(user, false);
    });
    return () => {
      if (unsubStaffDocRef.current) {
        unsubStaffDocRef.current();
        unsubStaffDocRef.current = null;
      }
      unsubAuth();
    };
  }, [resolveSignedInUser]);

  // Global settings listener
  useEffect(() => {
    const unsubSettings = onSnapshot(
      doc(db, 'settings', SETTINGS_DOC_ID),
      (snap) => {
        if (snap.exists()) {
          setExamSettings({ id: snap.id, ...(snap.data() as Omit<ExamSettings, 'id'>) });
        } else if (isAuthenticated && isRealSuperAdmin) {
          void setDoc(doc(db, 'settings', SETTINGS_DOC_ID), buildSettingsPayloadRef.current()).catch((err) =>
            handleFirestoreError(err, OperationType.WRITE, `settings/${SETTINGS_DOC_ID}`, false)
          );
        }
      },
      (err) => handleFirestoreError(err, OperationType.GET, `settings/${SETTINGS_DOC_ID}`, false)
    );
    return () => unsubSettings();
  }, [isAuthenticated, isRealSuperAdmin]);

  // Global subjects listener
  useEffect(() => {
    const unsubSubjects = onSnapshot(
      query(collection(db, 'subjects'), where('unit', 'in', ALL_UNITS)),
      (snap) => {
        setSubjects(snap.docs.map((d) => ({ id: d.id, ...(d.data() as Omit<Subject, 'id'>) })));
        setSubjectsLoaded(true);
      },
      (err) => {
        handleFirestoreError(err, OperationType.LIST, 'subjects', false);
        showToast(`Gagal memuat mapel: ${err.message}`, true);
      }
    );
    return () => unsubSubjects();
  }, [showToast]);

  // Sessions listener: authenticated staff/superadmin OR login-free Kontrol Ujian (PID)
  useEffect(() => {
    const allowPublicMonitor = activePortal === 'kontrol_ujian';
    if ((!isAuthenticated || !authRole) && !allowPublicMonitor) {
      setSessions([]);
      return;
    }
    const staffUnit = isAuthenticated && authRole ? ROLES[authRole].unit : undefined;
    const q = staffUnit
      ? query(collection(db, 'sessions'), where('unit', '==', staffUnit))
      : query(collection(db, 'sessions'), where('unit', 'in', ALL_UNITS));
    const unsub = onSnapshot(
      q,
      (snap) => {
        setSessions(snap.docs.map((d) => ({ id: d.id, ...(d.data() as Omit<ExamSession, 'id'>) })));
      },
      (err) => {
        handleFirestoreError(err, OperationType.LIST, 'sessions', false);
        showToast(`Gagal memuat sesi: ${err.message}`, true);
      }
    );
    return () => unsub();
  }, [isAuthenticated, authRole, activePortal, showToast]);

  // Super Admin privileged listeners (logs & staff accounts)
  useEffect(() => {
    if (!isRealSuperAdmin) {
      setAdminLogs([]);
      setStaffAccounts([]);
      return;
    }
    const unsubLogs = onSnapshot(
      query(collection(db, 'superadmin_logs'), where('unit', 'in', ['ALL', 'SMKS', 'SMPS', 'SDS'])),
      (snap) => {
        setAdminLogs(snap.docs.map((d) => ({ id: d.id, ...(d.data() as Omit<AdminLog, 'id'>) })).reverse());
      },
      (err) => handleFirestoreError(err, OperationType.LIST, 'superadmin_logs', false)
    );
    const unsubStaff = onSnapshot(
      query(collection(db, 'staff_accounts'), where('unit', 'in', ['ALL', 'SMKS', 'SMPS', 'SDS'])),
      (snap) => {
        setStaffAccounts(snap.docs.map((d) => ({ id: d.id, ...(d.data() as Omit<StaffAccount, 'id'>) })));
      },
      (err) => handleFirestoreError(err, OperationType.LIST, 'staff_accounts', false)
    );
    return () => {
      unsubLogs();
      unsubStaff();
    };
  }, [isRealSuperAdmin]);

  // Live timer refresh for ongoing exam rows
  useEffect(() => {
    if (!sessions.some((s) => s.status === 'ongoing')) return;
    const id = window.setInterval(() => setTickNow((n) => n + 1), 1000);
    return () => clearInterval(id);
  }, [sessions]);

  const switchPortal = (p: PortalTab) => {
    if (isIsolatedMode) return;
    if (p === 'portal_siswa' && !(isAuthenticated && isRealSuperAdmin)) {
      showDeniedAction('Portal Siswa pada portal utama hanya dapat diakses oleh Super Admin');
      setActivePortal('portal_siswa');
      try {
        const url = new URL(window.location.href);
        url.searchParams.set('tab', 'portal_siswa');
        window.history.replaceState(null, '', url.toString());
      } catch {
        // Ignore if history API is restricted
      }
      return;
    }
    setActivePortal(p);
    safeSetStorage('tka_allinone_portal', p);
    try {
      const url = new URL(window.location.href);
      url.searchParams.set('tab', p);
      window.history.replaceState(null, '', url.toString());
    } catch {
      // Ignore if history API is restricted
    }
  };

  const handleRolePillClick = (target: RoleCode) => {
    if (!isAuthenticated) {
      if (target !== 'ADMIN_SMKS') {
        setActiveRole(target);
        safeSetStorage('tka_active_role', target);
      }
      setLoginModal({
        open: true,
        targetRole: target,
        statusMsg:
          target === 'ADMIN_SMKS'
            ? 'Menu Admin SMKS (Input Soal) hanya dapat diakses setelah Login Google dengan akun terdaftar.'
            : '',
        statusIsErr: false,
      });
      return;
    }
    if (!isRealSuperAdmin && authRole && target !== authRole) {
      showDeniedAction(`Peran terkunci sesuai akun Google (${ROLES[authRole].shortLabel})`);
      return;
    }
    setActiveRole(target);
    safeSetStorage('tka_active_role', target);
    if (target === 'ADMIN_SMKS' && !isIsolatedMode) {
      switchPortal('panel_guru');
    }
    showToast(`Beralih ke mode: ${ROLES[target].label}`);
  };

  const isIsolatedPortalSiswa = isIsolatedMode && activePortal === 'portal_siswa';
  const isIsolatedKontrolPid = isIsolatedMode && activePortal === 'kontrol_ujian';
  const hideRoleBar = inStudentExam || isIsolatedPortalSiswa || isIsolatedKontrolPid;

  return (
    <div className="relative min-h-screen flex flex-col text-slate-900">
      {/* Ambient Classroom Teaching & Learning Background */}
      <div
        aria-hidden="true"
        className="fixed inset-0 -z-10 pointer-events-none overflow-hidden bg-slate-100 no-print"
      >
        <img
          src={resolveAssetSrc(CLASSROOM_BG_SRC)}
          alt=""
          referrerPolicy="no-referrer"
          className="w-full h-full object-cover object-center opacity-30 sm:opacity-35 scale-[1.01]"
        />
        <div className="absolute inset-0 bg-gradient-to-b from-slate-50/72 via-slate-50/78 to-slate-100/86 backdrop-blur-[1.5px]" />
      </div>

      {/* Isolated PID Header (Kontrol Ujian Only — Zero Other Tabs, Centered Logos & Title) */}
      {!inStudentExam && isIsolatedKontrolPid && (
        <header className="relative overflow-hidden bg-slate-900 text-slate-50 px-4 sm:px-6 py-4 safe-top border-b border-slate-800 shadow-lg no-print">
          <img
            src={resolveAssetSrc(CLASSROOM_BG_SRC)}
            alt="Suasana kegiatan proses belajar mengajar Yayasan Giat Bangun Negeri"
            referrerPolicy="no-referrer"
            className="absolute inset-0 w-full h-full object-cover object-center opacity-25 pointer-events-none select-none"
          />
          <div
            aria-hidden="true"
            className="absolute inset-0 bg-gradient-to-b from-slate-950/88 via-slate-900/84 to-teal-950/92 pointer-events-none"
          />
          <div className="relative z-10 max-w-[1400px] mx-auto flex items-center justify-center gap-3 sm:gap-6">
            <img
              src={resolveAssetSrc(LOGO_YAYASAN_SRC)}
              alt="Logo Yayasan Giat Bangun Negeri"
              referrerPolicy="no-referrer"
              className="w-12 h-12 sm:w-14 sm:h-14 object-contain bg-white/95 rounded-2xl p-1.5 shadow-md ring-1 ring-white/20 shrink-0"
            />
            <div className="text-center min-w-0 max-w-2xl">
              <div className="font-extrabold text-sm sm:text-xl tracking-wide uppercase text-white leading-tight drop-shadow-sm">
                YAYASAN GIAT BANGUN NEGERI
              </div>
              <div className="font-bold text-[11px] sm:text-sm tracking-wider uppercase text-emerald-300 mt-0.5 leading-snug">
                LAYAR KONTROL VIA PID
              </div>
              <div className="text-[11px] sm:text-xs text-slate-200 mt-1">
                Admin Super &amp; Pengembang Utama <strong className="text-white">(ILHAM S, S.IP., Gr)</strong>
              </div>
            </div>
            <img
              src={resolveAssetSrc(LOGO_SMKS_SRC)}
              alt="Logo SMKS Giat Bangun Negeri"
              referrerPolicy="no-referrer"
              className="w-12 h-12 sm:w-14 sm:h-14 object-contain bg-white/95 rounded-2xl p-1.5 shadow-md ring-1 ring-white/20 shrink-0"
            />
          </div>
        </header>
      )}

      {/* Isolated Portal Siswa Header (Zero Tabs / Zero Navigation) */}
      {!inStudentExam && isIsolatedPortalSiswa && (
        <header className="relative overflow-hidden bg-slate-900 text-slate-50 px-4 sm:px-6 py-4 safe-top border-b border-slate-800 shadow-lg no-print">
          <img
            src={resolveAssetSrc(CLASSROOM_BG_SRC)}
            alt="Suasana kegiatan proses belajar mengajar Yayasan Giat Bangun Negeri"
            referrerPolicy="no-referrer"
            className="absolute inset-0 w-full h-full object-cover object-center opacity-25 pointer-events-none select-none"
          />
          <div
            aria-hidden="true"
            className="absolute inset-0 bg-gradient-to-b from-slate-950/88 via-slate-900/84 to-teal-950/92 pointer-events-none"
          />
          <div className="relative z-10 max-w-[1400px] mx-auto flex items-center justify-center gap-3 sm:gap-6">
            <img
              src={resolveAssetSrc(LOGO_YAYASAN_SRC)}
              alt="Logo Yayasan Giat Bangun Negeri"
              referrerPolicy="no-referrer"
              className="w-12 h-12 sm:w-14 sm:h-14 object-contain bg-white/95 rounded-2xl p-1.5 shadow-md ring-1 ring-white/20 shrink-0"
            />
            <div className="text-center min-w-0 max-w-2xl">
              <div className="font-extrabold text-sm sm:text-xl tracking-wide uppercase text-white leading-tight drop-shadow-sm">
                YAYASAN GIAT BANGUN NEGERI
              </div>
              <div className="font-bold text-[11px] sm:text-sm tracking-wider uppercase text-emerald-300 mt-0.5 leading-snug">
                PORTAL SISWA MANDIRI
              </div>
              <div className="text-[11px] sm:text-xs text-slate-200 mt-1">
                Admin Super &amp; Pengembang Utama <strong className="text-white">(ILHAM S, S.IP., Gr)</strong>
              </div>
            </div>
            <img
              src={resolveAssetSrc(LOGO_SMKS_SRC)}
              alt="Logo SMKS Giat Bangun Negeri"
              referrerPolicy="no-referrer"
              className="w-12 h-12 sm:w-14 sm:h-14 object-contain bg-white/95 rounded-2xl p-1.5 shadow-md ring-1 ring-white/20 shrink-0"
            />
          </div>
        </header>
      )}

      {/* Standard Full Portal Header */}
      {!inStudentExam && !isIsolatedMode && (
        <header className="relative overflow-hidden bg-slate-900 text-slate-50 px-4 sm:px-6 pt-4 pb-4 safe-top border-b border-slate-800 shadow-lg no-print">
          <img
            src={resolveAssetSrc(CLASSROOM_BG_SRC)}
            alt="Suasana kegiatan proses belajar mengajar Yayasan Giat Bangun Negeri"
            referrerPolicy="no-referrer"
            className="absolute inset-0 w-full h-full object-cover object-center opacity-25 pointer-events-none select-none"
          />
          <div
            aria-hidden="true"
            className="absolute inset-0 bg-gradient-to-b from-slate-950/88 via-slate-900/84 to-teal-950/92 pointer-events-none"
          />

          <div className="relative z-10 max-w-[1400px] mx-auto flex flex-col items-center gap-4">
            <div className="w-full flex items-center justify-center gap-3 sm:gap-6">
              <div className="flex items-center gap-1.5 shrink-0">
                <img
                  src={resolveAssetSrc(LOGO_YAYASAN_SRC)}
                  alt="Logo Yayasan Giat Bangun Negeri"
                  referrerPolicy="no-referrer"
                  className="w-12 h-12 sm:w-16 sm:h-16 object-contain bg-white/95 rounded-2xl p-1.5 shadow-md ring-1 ring-white/20"
                />
              </div>

              <div className="text-center min-w-0 max-w-2xl">
                <div className="font-extrabold text-sm sm:text-xl tracking-wide uppercase text-white leading-tight drop-shadow-sm">
                  YAYASAN GIAT BANGUN NEGERI
                </div>
                <div className="font-bold text-[11px] sm:text-sm tracking-wider uppercase text-emerald-300 mt-0.5 leading-snug">
                  PORTAL TERPADU UJI KEMAMPUAN AKADEMIK
                </div>
                <div className="text-[11px] sm:text-xs text-slate-200 mt-1">
                  Admin Super &amp; Pengembang Utama <strong className="text-white">(ILHAM S, S.IP., Gr)</strong>
                </div>
              </div>

              <div className="flex items-center gap-1.5 shrink-0">
                <img
                  src={resolveAssetSrc(LOGO_SMKS_SRC)}
                  alt="Logo SMKS Giat Bangun Negeri"
                  referrerPolicy="no-referrer"
                  className="w-12 h-12 sm:w-16 sm:h-16 object-contain bg-white/95 rounded-2xl p-1.5 shadow-md ring-1 ring-white/20"
                />
              </div>
            </div>

            <div className="w-full max-w-5xl bg-slate-950/60 backdrop-blur-md border border-white/15 rounded-2xl p-1.5 flex flex-col lg:flex-row items-stretch lg:items-center gap-1.5 shadow-xl">
              <nav
                aria-label="Navigasi Portal Utama"
                className="flex-1 grid grid-cols-2 sm:grid-cols-4 gap-1.5"
              >
                {(
                  [
                    ['super_admin', '01', 'Super Admin', ShieldCheck],
                    ['panel_guru', '02', 'Panel Guru', BookOpenCheck],
                    ['kontrol_ujian', '03', 'Kontrol Ujian', MonitorCheck],
                    ['portal_siswa', '04', 'Portal Siswa', GraduationCap],
                  ] as Array<[PortalTab, string, string, React.ComponentType<{ className?: string }>]>
                ).map(([pid, num, label, Icon]) => {
                  const isActive = activePortal === pid;
                  const isSuperAdminRestricted =
                    pid === 'portal_siswa' && !(isAuthenticated && isRealSuperAdmin);
                  return (
                    <button
                      key={pid}
                      type="button"
                      aria-current={isActive ? 'page' : undefined}
                      title={
                        isSuperAdminRestricted
                          ? 'Khusus Super Admin di portal utama (siswa gunakan tab terpisah publik)'
                          : undefined
                      }
                      onClick={() => switchPortal(pid)}
                      className={`group flex items-center justify-center gap-2 px-3 py-2.5 rounded-xl text-xs font-bold transition-all duration-150 cursor-pointer whitespace-nowrap ${
                        isActive
                          ? 'bg-gradient-to-r from-emerald-400 to-teal-300 text-slate-950 shadow-md ring-1 ring-emerald-200/70'
                          : isSuperAdminRestricted
                          ? 'text-slate-300/85 hover:bg-white/10 hover:text-white'
                          : 'text-slate-200 hover:bg-white/10 hover:text-white'
                      }`}
                    >
                      <Icon className={`w-4 h-4 shrink-0 ${isActive ? 'text-slate-950' : 'text-emerald-300/90'}`} />
                      <span className={`font-mono text-[10px] ${isActive ? 'text-slate-800' : 'text-slate-400'}`}>
                        {num}
                      </span>
                      <span className="truncate">{label}</span>
                      {isSuperAdminRestricted && (
                        <Lock
                          className={`w-3.5 h-3.5 shrink-0 ${
                            isActive ? 'text-slate-900' : 'text-amber-300'
                          }`}
                        />
                      )}
                    </button>
                  );
                })}
              </nav>

              {isAuthenticated && isRealSuperAdmin && curRole.isGlobal && (
                <>
                  <div className="hidden lg:block w-px h-7 bg-white/15 shrink-0" aria-hidden="true" />
                  <button
                    type="button"
                    onClick={() => setDownloadModalOpen(true)}
                    className="flex items-center justify-center gap-2 px-4 py-2.5 rounded-xl text-xs font-bold bg-white/10 hover:bg-emerald-500/20 text-emerald-200 hover:text-white border border-emerald-400/35 transition-all duration-150 cursor-pointer whitespace-nowrap shrink-0"
                  >
                    <Download className="w-4 h-4 shrink-0" />
                    <span>ALL SOURCE</span>
                  </button>
                </>
              )}
            </div>
          </div>
        </header>
      )}

      {/* Role Bar */}
      {!hideRoleBar && (
        <div className="bg-slate-800 text-slate-50 px-4 sm:px-6 py-2.5 border-b border-slate-700 no-print">
          <div className="max-w-[1400px] mx-auto flex flex-col lg:flex-row lg:items-center justify-between gap-2.5">
            <div className="text-xs text-slate-300 leading-relaxed">
              {isAuthenticated ? (
                <>
                  <strong className="text-white">{curRole.label}:</strong> {curRole.desc}
                </>
              ) : (
                <>
                  <strong className="text-white">Pratinjau ({curRole.shortLabel}):</strong> Klik{' '}
                  <strong className="text-emerald-300">Login Google</strong> untuk otorisasi akses &amp; simpan perubahan
                </>
              )}
            </div>
            <div className="flex flex-wrap items-center gap-1.5 shrink-0">
              {(
                [
                  'SUPER_ADMIN',
                  'ADMIN_SMKS',
                  'ADMIN_SMKS_UNIT',
                  'ADMIN_SMPS',
                  'ADMIN_SDS',
                  'OPERATOR_SMKS',
                  'OPERATOR_SMPS',
                  'OPERATOR_SDS',
                ] as RoleCode[]
              ).map((code) => {
                const locked =
                  (code === 'ADMIN_SMKS' && !isAuthenticated) ||
                  (isAuthenticated && !isRealSuperAdmin && code !== authRole);
                return (
                  <button
                    key={code}
                    type="button"
                    onClick={() => handleRolePillClick(code)}
                    className={`px-2.5 py-1.5 rounded-lg text-[11px] font-bold border cursor-pointer transition-colors ${
                      locked ? 'role-locked ' : ''
                    }${
                      activeRole === code
                        ? 'bg-emerald-500 text-emerald-950 border-emerald-500'
                        : 'bg-white/10 text-slate-200 border-white/20 hover:bg-white/15'
                    }`}
                  >
                    {ROLES[code].shortLabel}
                  </button>
                );
              })}

              <button
                type="button"
                onClick={async () => {
                  if (currentUser) {
                    try {
                      await signOut(auth);
                      showToast('Anda telah keluar dari akun Google.');
                    } catch {
                      showToast('Gagal keluar akun. Coba muat ulang halaman.', true);
                    }
                  } else {
                    setLoginModal({ open: true, targetRole: activeRole, statusMsg: '', statusIsErr: false });
                  }
                }}
                className={`px-3 py-1.5 rounded-lg text-[11px] font-bold border cursor-pointer transition-colors ${
                  isAuthenticated
                    ? 'bg-white/10 text-slate-200 border-white/20 hover:bg-white/15'
                    : 'bg-indigo-600 text-white border-indigo-500 hover:bg-indigo-700'
                }`}
              >
                {currentUser ? `Keluar (${(currentEmail || 'akun').split('@')[0]})` : 'Login Google'}
              </button>

              {isRealSuperAdmin && (
                <button
                  type="button"
                  onClick={() => setAkunModalOpen(true)}
                  className="px-3 py-1.5 rounded-lg text-[11px] font-bold bg-white/10 text-slate-200 border border-white/20 hover:bg-white/15 cursor-pointer transition-colors"
                >
                  Kelola Akun
                </button>
              )}
            </div>
          </div>
        </div>
      )}

      {/* Main Content */}
      <main className="flex-1 w-full max-w-[1400px] mx-auto px-3 sm:px-5 py-4 safe-bottom">
        {activePortal === 'super_admin' &&
          (isAuthenticated && authRole === 'ADMIN_SMKS' ? (
            <div className="bg-white border border-slate-200 rounded-2xl p-6 text-center space-y-3 shadow-sm">
              <div className="text-sm font-extrabold text-slate-900">
                Akun Admin SMKS — Khusus Input Soal SMKS
              </div>
              <p className="text-xs text-slate-600 max-w-lg mx-auto">
                Peran Anda bertugas khusus menginput dan mengelola bank soal SMKS GIAT BANGUN NEGERI. Silakan masuk ke halaman Input Soal SMKS.
              </p>
              <button
                type="button"
                onClick={() => switchPortal('panel_guru')}
                className="px-4 py-2 rounded-xl bg-teal-700 text-white text-xs font-bold hover:bg-teal-800 cursor-pointer"
              >
                Buka Panel Input Soal SMKS →
              </button>
            </div>
          ) : (
            <SuperAdminPortal
              subjects={subjects}
              sessions={sessions}
              adminLogs={adminLogs}
              examSettings={examSettings}
              curRole={curRole}
              isAuthenticated={isAuthenticated}
              isRealSuperAdmin={isRealSuperAdmin}
              isBootstrapUser={isBootstrapUser}
              actorId={actorId}
              canManageUnit={canManageUnit}
              canResetOrDeleteUnit={canResetOrDeleteUnit}
              denyMsgForUnit={denyMsgForUnit}
              onSaveSettings={saveSettings}
              onLog={logAdminAction}
              onNotifyQuestionInput={notifyQuestionInput}
              onOpenConfirm={(title, desc, okLabel, fn) =>
                setConfirmState({ open: true, title, desc, okLabel, fn })
              }
              onOpenKoreksi={(session, withLog) => setKorTarget({ session, withLog })}
              onTerimaSession={handleTerimaSession}
              onDeniedAction={showDeniedAction}
              onToast={showToast}
            />
          ))}

        {activePortal === 'panel_guru' &&
          (isAuthenticated && curRole.code === 'ADMIN_SMKS' ? (
            <AdminSmksPortal
              subjects={subjects}
              sessions={sessions}
              examSettings={examSettings}
              curRole={curRole}
              isAuthenticated={isAuthenticated}
              isRealSuperAdmin={isRealSuperAdmin}
              actorId={actorId}
              canManageUnit={canManageUnit}
              canResetOrDeleteUnit={canResetOrDeleteUnit}
              denyMsgForUnit={denyMsgForUnit}
              onNotifyQuestionInput={notifyQuestionInput}
              onOpenConfirm={(title, desc, okLabel, fn) =>
                setConfirmState({ open: true, title, desc, okLabel, fn })
              }
              onDeniedAction={showDeniedAction}
              onToast={showToast}
            />
          ) : (
            <PanelGuruPortal
              subjects={subjects}
              sessions={sessions}
              examSettings={examSettings}
              curRole={curRole}
              isAuthenticated={isAuthenticated}
              isRealSuperAdmin={isRealSuperAdmin}
              actorId={actorId}
              canManageUnit={canManageUnit}
              canResetOrDeleteUnit={canResetOrDeleteUnit}
              denyMsgForUnit={denyMsgForUnit}
              onSaveSettings={saveSettings}
              onLog={logAdminAction}
              onNotifyQuestionInput={notifyQuestionInput}
              onOpenConfirm={(title, desc, okLabel, fn) =>
                setConfirmState({ open: true, title, desc, okLabel, fn })
              }
              onOpenKoreksi={(session, withLog) => setKorTarget({ session, withLog })}
              onTerimaSession={handleTerimaSession}
              onDeniedAction={showDeniedAction}
              onToast={showToast}
            />
          ))}

        {activePortal === 'kontrol_ujian' &&
          (isAuthenticated && authRole === 'ADMIN_SMKS' ? (
            <div className="bg-white border border-slate-200 rounded-2xl p-6 text-center space-y-3 shadow-sm">
              <div className="text-sm font-extrabold text-slate-900">
                Akun Admin SMKS — Khusus Input Soal SMKS
              </div>
              <p className="text-xs text-slate-600 max-w-lg mx-auto">
                Tab Kontrol Ujian dikelola oleh Pengawas / Super Admin. Silakan kembali ke Panel Input Soal SMKS.
              </p>
              <button
                type="button"
                onClick={() => switchPortal('panel_guru')}
                className="px-4 py-2 rounded-xl bg-teal-700 text-white text-xs font-bold hover:bg-teal-800 cursor-pointer"
              >
                Buka Panel Input Soal SMKS →
              </button>
            </div>
          ) : (
            <KontrolUjianPortal
              subjects={subjects}
              sessions={sessions}
              examSettings={examSettings}
              curRole={curRole}
              isAuthenticated={isAuthenticated}
              isRealSuperAdmin={isRealSuperAdmin}
              isIsolatedMode={isIsolatedMode}
              canManageUnit={canManageUnit}
              canResetOrDeleteUnit={canResetOrDeleteUnit}
              denyMsgForUnit={denyMsgForUnit}
              onSaveSettings={saveSettings}
              onOpenKoreksi={(session, withLog) => setKorTarget({ session, withLog })}
              onTerimaSession={handleTerimaSession}
              onDeniedAction={showDeniedAction}
              onToast={showToast}
            />
          ))}

        {activePortal === 'portal_siswa' &&
          (isIsolatedPortalSiswa || (isAuthenticated && isRealSuperAdmin) ? (
            <PortalSiswa
              subjects={subjects}
              subjectsLoaded={subjectsLoaded}
              examSettings={examSettings}
              studentDeviceId={studentDeviceId}
              isActivePortal={activePortal === 'portal_siswa'}
              onExamModeChange={setInStudentExam}
              onToast={showToast}
            />
          ) : (
            <div className="bg-white border border-slate-200 rounded-2xl p-6 text-center space-y-3 shadow-sm">
              <div className="inline-flex items-center gap-1.5 px-3 py-1 rounded-full bg-amber-50 border border-amber-200 text-amber-900 text-[11px] font-extrabold">
                <Lock className="w-3.5 h-3.5" />
                <span>KHUSUS SUPER ADMIN</span>
              </div>
              <div className="text-sm font-extrabold text-slate-900">
                Portal Siswa pada Portal Utama — Khusus Super Admin
              </div>
              <p className="text-xs text-slate-600 max-w-lg mx-auto leading-relaxed">
                Tab <strong>04 Portal Siswa</strong> di dalam portal utama hanya dapat diakses oleh Super Admin. Peserta ujian mengakses ujian melalui tautan terpisah khusus siswa yang dibagikan pengawas/admin.
              </p>
              <div className="flex flex-wrap items-center justify-center gap-2">
                {!isAuthenticated && (
                  <button
                    type="button"
                    onClick={() =>
                      setLoginModal({
                        open: true,
                        targetRole: 'SUPER_ADMIN',
                        statusMsg: 'Login Google sebagai Super Admin untuk membuka Portal Siswa di Portal Utama.',
                        statusIsErr: false,
                      })
                    }
                    className="px-4 py-2 rounded-xl bg-indigo-600 text-white text-xs font-bold hover:bg-indigo-700 cursor-pointer"
                  >
                    Login Super Admin
                  </button>
                )}
                <button
                  type="button"
                  onClick={() => switchPortal('super_admin')}
                  className="px-4 py-2 rounded-xl bg-teal-700 text-white text-xs font-bold hover:bg-teal-800 cursor-pointer"
                >
                  Kembali ke 01 Super Admin
                </button>
              </div>
            </div>
          ))}
      </main>

      {/* Access Denied Alert Banner */}
      {deniedBanner && (
        <div
          role="alert"
          className="fixed top-4 right-4 z-[99] max-w-xs bg-red-800 text-white border border-red-200 rounded-xl px-3.5 py-2.5 shadow-xl animate-denied-shake no-print"
        >
          <div className="font-extrabold text-xs">Anda tidak diizinkan</div>
          <div className="text-[11px] text-red-100 mt-0.5">{deniedBanner}</div>
        </div>
      )}

      {/* WhatsApp Question Input Notification Card */}
      {waNotice && !inStudentExam && (
        <aside
          aria-live="polite"
          className="fixed left-4 bottom-4 z-[97] max-w-md w-[calc(100vw-32px)] bg-emerald-950 text-white border border-emerald-400/50 rounded-2xl p-3.5 shadow-2xl no-print"
        >
          <div className="flex items-start justify-between gap-2">
            <div className="flex items-center gap-2 min-w-0">
              <div className="w-8 h-8 rounded-xl bg-emerald-500/20 border border-emerald-400/40 grid place-items-center shrink-0">
                <MessageCircle className="w-4 h-4 text-emerald-300" />
              </div>
              <div className="min-w-0">
                <div className="text-xs font-extrabold text-emerald-300 tracking-wide uppercase">
                  Notifikasi Input Soal → WA {waNotice.targetPhone}
                </div>
                <div className="text-[11px] text-slate-200 truncate">
                  {waNotice.unit} · Kls {waNotice.kelas} · {waNotice.subject} ({waNotice.count} soal)
                </div>
              </div>
            </div>
            <button
              type="button"
              onClick={() => setWaNotice(null)}
              aria-label="Tutup notifikasi WhatsApp"
              className="p-1 rounded-lg bg-white/10 hover:bg-white/20 text-slate-200 cursor-pointer shrink-0"
            >
              <X className="w-3.5 h-3.5" />
            </button>
          </div>
          <div className="mt-2 text-[11px] text-slate-300 leading-relaxed">
            {waNotice.actionLabel} oleh <strong className="text-white">{waNotice.actor}</strong> pada {waNotice.createdAtStr}.
            {waNotice.webhookSent ? ' Webhook otomatis terkirim.' : ' Klik tombol di bawah untuk meneruskan ke WhatsApp.'}
          </div>
          <div className="flex flex-wrap items-center gap-2 mt-2.5">
            <a
              href={waNotice.waLink}
              target="_blank"
              rel="noopener noreferrer"
              className="inline-flex items-center gap-1.5 px-3 py-1.5 rounded-lg bg-emerald-500 hover:bg-emerald-400 text-slate-950 text-xs font-extrabold no-underline"
            >
              <MessageCircle className="w-3.5 h-3.5" />
              <span>Kirim ke WA {waNotice.targetPhone} →</span>
            </a>
            <button
              type="button"
              onClick={async () => {
                const ok = await copyTextUniversal(waNotice.message);
                showToast(ok ? 'Pesan notifikasi WA disalin.' : 'Gagal menyalin pesan.', !ok);
              }}
              className="inline-flex items-center gap-1 px-2.5 py-1.5 rounded-lg bg-white/10 hover:bg-white/20 border border-white/20 text-xs font-bold text-white cursor-pointer"
            >
              <Copy className="w-3.5 h-3.5" />
              <span>Salin Pesan</span>
            </button>
          </div>
        </aside>
      )}

      {/* Toasts */}
      <div className="fixed right-4 bottom-4 z-[98] flex flex-col gap-2 pointer-events-none no-print">
        {toasts.map((t) => (
          <div
            key={t.id}
            className={`px-4 py-2.5 rounded-xl text-xs sm:text-sm font-semibold text-white shadow-lg max-w-xs sm:max-w-sm ${
              t.isErr ? 'bg-red-700' : 'bg-teal-700'
            }`}
          >
            {t.msg}
          </div>
        ))}
      </div>

      {/* Shared Modals */}
      <KoreksiModal
        session={korTarget?.session || null}
        withLog={Boolean(korTarget?.withLog)}
        isRealSuperAdmin={isRealSuperAdmin}
        examSettings={examSettings}
        onClose={() => setKorTarget(null)}
        onLog={logAdminAction}
        onToast={showToast}
      />

      <ConfirmModal
        open={confirmState.open}
        title={confirmState.title}
        desc={confirmState.desc}
        okLabel={confirmState.okLabel}
        onCancel={() => setConfirmState((prev) => ({ ...prev, open: false, fn: null }))}
        onConfirm={async () => {
          const fn = confirmState.fn;
          setConfirmState((prev) => ({ ...prev, open: false, fn: null }));
          if (fn) await fn();
        }}
      />

      <LoginModal
        open={loginModal.open}
        targetRole={loginModal.targetRole}
        statusMsg={loginModal.statusMsg}
        statusIsErr={loginModal.statusIsErr}
        isSignedIn={Boolean(currentUser)}
        isIsolatedMode={isIsolatedMode}
        onClose={() => setLoginModal((prev) => ({ ...prev, open: false }))}
        onTargetRoleChange={(r) => setLoginModal((prev) => ({ ...prev, targetRole: r }))}
        onStatusChange={(statusMsg, statusIsErr) =>
          setLoginModal((prev) => ({ ...prev, statusMsg, statusIsErr }))
        }
        onAuthSuccess={(user) => resolveSignedInUser(user, true)}
      />

      <AkunModal
        open={akunModalOpen}
        staffAccounts={staffAccounts}
        actorId={actorId}
        onLog={logAdminAction}
        onOpenConfirm={(title, desc, okLabel, fn) =>
          setConfirmState({ open: true, title, desc, okLabel, fn })
        }
        onClose={() => setAkunModalOpen(false)}
        onToast={showToast}
      />

      {isAuthenticated && isRealSuperAdmin && curRole.isGlobal && (
        <DownloadModal
          open={downloadModalOpen}
          canAccess={true}
          onLog={logAdminAction}
          onClose={() => setDownloadModalOpen(false)}
          onToast={showToast}
        />
      )}
    </div>
  );
}
