import React, { useEffect, useMemo, useRef, useState } from 'react';
import {
  collection,
  deleteDoc,
  doc,
  onSnapshot,
  query,
  serverTimestamp,
  setDoc,
  updateDoc,
  where,
} from 'firebase/firestore';
import {
  Building2,
  CheckCircle2,
  Cloud,
  CloudOff,
  Copy,
  Database,
  Download,
  ExternalLink,
  Eye,
  EyeOff,
  FileSpreadsheet,
  GraduationCap,
  KeyRound,
  Laptop,
  Layers,
  Link2,
  Lock,
  RefreshCw,
  Search,
  Settings2,
  ShieldCheck,
  Trash2,
  Unlock,
  Upload,
  Users,
} from 'lucide-react';
import { db, handleFirestoreError, OperationType } from '../firebase';
import {
  ALL_UNITS,
  clampInt,
  clampStr,
  safeGetSessionStorage,
  safeSetSessionStorage,
  toClassTargetKey,
  UNITS,
  type DapodikApiKey,
  type DapodikCategory,
  type DapodikConfig,
  type DapodikGtk,
  type DapodikRombel,
  type DapodikSarpras,
  type DapodikSecret,
  type DapodikSiswa,
  type ExamSettings,
  type RoleDefinition,
  type UnitCode,
} from '../types';
import { decryptDapodikCredentials, maskWebServiceUrl } from '../utils/dapodikCrypto';
import {
  callDapodikCloudApi,
  callDapodikServerApi,
  downloadDapodikTemplateExcel,
  exportDapodikToExcel,
  mapDapodikTingkatToUnitKelas,
  normalizeGtkRecords,
  normalizeRombelRecords,
  normalizeSarprasRecords,
  normalizeSiswaRecords,
  parseDapodikImportFile,
  saveDapodikConfig,
  syncDapodikCategoryToFirestore,
} from '../utils/dapodikSync';
import {
  callLocalDapodikBridge,
  downloadDapodikCSharpSource,
  downloadDapodikExeBuilder,
  extractApiKeyPrefix,
  generateDapodikApiKeyPair,
  sha256Hex,
  type DapodikCloudPullPayload,
  type DapodikCloudSessionResponse,
  type LocalBridgeHealthResponse,
} from '../utils/dapodikExeGenerator';
import { commitOpsChunked, copyTextUniversal, getLatestSharedOrigin } from '../utils/tkaActions';
import { DapodikConfigModal, type AppliedDapodikCredentials } from './DapodikConfigModal';
import { UnitLogo } from './UnitLogos';

interface DapodikSyncPanelProps {
  curRole: RoleDefinition;
  fixedUnit?: UnitCode;
  isAuthenticated: boolean;
  isRealSuperAdmin: boolean;
  actorId: string;
  examSettings: ExamSettings | null;
  canManageUnit: (u: UnitCode) => boolean;
  canResetOrDeleteUnit: (u: UnitCode) => boolean;
  denyMsgForUnit: (u: UnitCode) => string;
  onSaveSettings?: (
    overrides: Partial<ExamSettings>,
    logUnit: 'ALL' | UnitCode,
    logTitle: string,
    logDetail: string
  ) => Promise<void>;
  onLog?: (unit: 'ALL' | UnitCode, action: string, detail: string) => Promise<void>;
  onOpenConfirm: (title: string, desc: string, okLabel: string, fn: () => Promise<void>) => void;
  onDeniedAction: (reason: string) => void;
  onToast: (msg: string, isErr?: boolean) => void;
}

type SyncSourceMode = 'cloud_exe' | 'exe_bridge' | 'webservice' | 'file';

interface PendingFileImport {
  fileName: string;
  category: DapodikCategory;
  source: 'excel' | 'json';
  gtk: DapodikGtk[];
  siswa: DapodikSiswa[];
  rombel: DapodikRombel[];
  sarpras: DapodikSarpras[];
}

function formatSyncTime(ms: number): string {
  if (!ms || ms <= 0) return 'Belum pernah sinkron';
  return new Date(ms).toLocaleString('id-ID', {
    day: '2-digit',
    month: 'short',
    year: 'numeric',
    hour: '2-digit',
    minute: '2-digit',
  });
}

export const DapodikSyncPanel: React.FC<DapodikSyncPanelProps> = ({
  curRole,
  fixedUnit,
  isAuthenticated,
  isRealSuperAdmin,
  actorId,
  examSettings,
  canManageUnit,
  canResetOrDeleteUnit,
  denyMsgForUnit,
  onSaveSettings,
  onLog,
  onOpenConfirm,
  onDeniedAction,
  onToast,
}) => {
  const [selectedUnit, setSelectedUnit] = useState<UnitCode>(() => {
    if (fixedUnit) return fixedUnit;
    if (!curRole.isGlobal && curRole.unit) return curRole.unit;
    return 'SMKS';
  });

  const activeUnit: UnitCode = fixedUnit
    ? fixedUnit
    : !curRole.isGlobal && curRole.unit
    ? curRole.unit
    : selectedUnit;

  const unitAllowed = canManageUnit(activeUnit);
  const unitDeleteAllowed = canResetOrDeleteUnit(activeUnit);
  const unitDeny = denyMsgForUnit(activeUnit);

  // Live Firestore states
  const [configDoc, setConfigDoc] = useState<DapodikConfig | null>(null);
  const [secretDoc, setSecretDoc] = useState<DapodikSecret | null>(null);
  const [gtkList, setGtkList] = useState<DapodikGtk[]>([]);
  const [siswaList, setSiswaList] = useState<DapodikSiswa[]>([]);
  const [rombelList, setRombelList] = useState<DapodikRombel[]>([]);
  const [sarprasList, setSarprasList] = useState<DapodikSarpras[]>([]);
  const [apiKeys, setApiKeys] = useState<DapodikApiKey[]>([]);
  const [loadingData, setLoadingData] = useState(false);

  // Sync form state
  const [syncMode, setSyncMode] = useState<SyncSourceMode>('cloud_exe');
  const [configModalOpen, setConfigModalOpen] = useState(false);
  const [quickUnlockPass, setQuickUnlockPass] = useState('');
  const [unlockingSecret, setUnlockingSecret] = useState(false);
  const [wsUrlInput, setWsUrlInput] = useState('');
  const [npsnInput, setNpsnInput] = useState('');
  const [semesterInput, setSemesterInput] = useState('20261');
  const [wsTokenInput, setWsTokenInput] = useState(() =>
    safeGetSessionStorage(`tka_dapodik_tok_${activeUnit}`)
  );
  const [showToken, setShowToken] = useState(false);
  const [syncWriteMode, setSyncWriteMode] = useState<'upsert' | 'replace'>('upsert');
  const [selectedEntities, setSelectedEntities] = useState<Record<DapodikCategory, boolean>>({
    gtk: true,
    siswa: true,
    rombel: true,
    sarpras: true,
  });

  // Cloud Server Relay (.EXE <-> Server Cloud) state
  const [selectedCloudKeyId, setSelectedCloudKeyId] = useState('');
  const [cloudSession, setCloudSession] = useState<DapodikCloudSessionResponse | null>(null);
  const [activatingCloud, setActivatingCloud] = useState(false);
  const [preparingCloudExe, setPreparingCloudExe] = useState(false);
  const [requestingCloudSync, setRequestingCloudSync] = useState(false);
  const [consumingCloudPush, setConsumingCloudPush] = useState(false);
  const [cloudResult, setCloudResult] = useState<{ ok: boolean; msg: string } | null>(null);
  const lastIngestedPushIdRef = useRef('');
  const consumingPushLockRef = useRef(false);
  const cloudSessionKeyIdRef = useRef('');
  const cloudAutoAttemptedRef = useRef('');

  // Bridge EXE & Kunci API state
  const [apiKeyLabel, setApiKeyLabel] = useState('Laptop Operator Dapodik');
  const [creatingKey, setCreatingKey] = useState(false);
  const [freshGeneratedKey, setFreshGeneratedKey] = useState<{
    rawKey: string;
    keyPrefix: string;
    label: string;
  } | null>(null);
  const [pasteRawKey, setPasteRawKey] = useState('');
  const [registeringPastedKey, setRegisteringPastedKey] = useState(false);
  const [bridgeApiKeyInput, setBridgeApiKeyInput] = useState(() =>
    safeGetSessionStorage(`tka_dapodik_apikey_${activeUnit}`)
  );
  const [showBridgeKey, setShowBridgeKey] = useState(false);
  const [testingBridge, setTestingBridge] = useState(false);
  const [syncingBridge, setSyncingBridge] = useState(false);
  const [bridgeResult, setBridgeResult] = useState<{ ok: boolean; msg: string } | null>(null);

  const [testingWs, setTestingWs] = useState(false);
  const [syncingWs, setSyncingWs] = useState(false);
  const [savingCfg, setSavingCfg] = useState(false);
  const [testResult, setTestResult] = useState<{ ok: boolean; msg: string } | null>(null);

  // File import state
  const fileInputRef = useRef<HTMLInputElement | null>(null);
  const [fileCategory, setFileCategory] = useState<DapodikCategory>('siswa');
  const [fileWriteMode, setFileWriteMode] = useState<'upsert' | 'replace'>('upsert');
  const [parsingFile, setParsingFile] = useState(false);
  const [savingFile, setSavingFile] = useState(false);
  const [pendingImport, setPendingImport] = useState<PendingFileImport | null>(null);

  // Explorer state
  const [activeCategory, setActiveCategory] = useState<DapodikCategory>('gtk');
  const [searchText, setSearchText] = useState('');
  const [filterSecondary, setFilterSecondary] = useState('');
  const [filterSarprasKat, setFilterSarprasKat] = useState<'all' | 'Prasarana' | 'Sarana'>('all');
  const [applyingTargets, setApplyingTargets] = useState(false);

  // Load token & API key from sessionStorage when unit changes
  useEffect(() => {
    setWsUrlInput('');
    setWsTokenInput(safeGetSessionStorage(`tka_dapodik_tok_${activeUnit}`));
    setBridgeApiKeyInput(safeGetSessionStorage(`tka_dapodik_apikey_${activeUnit}`));
    setQuickUnlockPass('');
    setConfigModalOpen(false);
    setTestResult(null);
    setBridgeResult(null);
    setCloudResult(null);
    setCloudSession(null);
    setSelectedCloudKeyId('');
    lastIngestedPushIdRef.current = '';
    cloudSessionKeyIdRef.current = '';
    cloudAutoAttemptedRef.current = '';
    setFreshGeneratedKey(null);
    setPendingImport(null);
    setSearchText('');
    setFilterSecondary('');
  }, [activeUnit]);

  // Attach Firestore listeners only when staff is authenticated and authorized for activeUnit
  useEffect(() => {
    if (!isAuthenticated || !unitAllowed) {
      setConfigDoc(null);
      setSecretDoc(null);
      setGtkList([]);
      setSiswaList([]);
      setRombelList([]);
      setSarprasList([]);
      setApiKeys([]);
      setLoadingData(false);
      return;
    }

    setLoadingData(true);
    let pending = 7;
    const doneOne = () => {
      pending--;
      if (pending <= 0) setLoadingData(false);
    };

    const unsubCfg = onSnapshot(
      doc(db, 'dapodik_configs', activeUnit),
      (snap) => {
        if (snap.exists()) {
          const data = { id: snap.id, ...(snap.data() as Omit<DapodikConfig, 'id'>) };
          setConfigDoc(data);
          if (data.webServiceUrl && !data.webServiceUrl.includes('***')) {
            setWsUrlInput((prev) => prev || data.webServiceUrl);
          }
          setNpsnInput((prev) => prev || data.npsn || '');
          setSemesterInput((prev) => (prev && prev !== '20261' ? prev : data.semesterId || '20261'));
        } else {
          setConfigDoc(null);
        }
        doneOne();
      },
      (err) => {
        handleFirestoreError(err, OperationType.GET, `dapodik_configs/${activeUnit}`, false);
        doneOne();
      }
    );

    const unsubSecret = onSnapshot(
      doc(db, 'dapodik_secrets', activeUnit),
      (snap) => {
        if (snap.exists()) {
          const data = { id: snap.id, ...(snap.data() as Omit<DapodikSecret, 'id'>) };
          setSecretDoc(data);
          if (data.npsn) setNpsnInput((prev) => prev || data.npsn);
          if (data.semesterId) {
            setSemesterInput((prev) => (prev && prev !== '20261' ? prev : data.semesterId));
          }
        } else {
          setSecretDoc(null);
        }
        doneOne();
      },
      (err) => {
        handleFirestoreError(err, OperationType.GET, `dapodik_secrets/${activeUnit}`, false);
        doneOne();
      }
    );

    const unsubGtk = onSnapshot(
      query(collection(db, 'dapodik_gtk'), where('unit', '==', activeUnit)),
      (snap) => {
        setGtkList(
          snap.docs
            .map((d) => ({ id: d.id, ...(d.data() as Omit<DapodikGtk, 'id'>) }))
            .sort((a, b) => a.nama.localeCompare(b.nama))
        );
        doneOne();
      },
      (err) => {
        handleFirestoreError(err, OperationType.LIST, 'dapodik_gtk', false);
        doneOne();
      }
    );

    const unsubSiswa = onSnapshot(
      query(collection(db, 'dapodik_siswa'), where('unit', '==', activeUnit)),
      (snap) => {
        setSiswaList(
          snap.docs
            .map((d) => ({ id: d.id, ...(d.data() as Omit<DapodikSiswa, 'id'>) }))
            .sort((a, b) => a.namaRombel.localeCompare(b.namaRombel) || a.nama.localeCompare(b.nama))
        );
        doneOne();
      },
      (err) => {
        handleFirestoreError(err, OperationType.LIST, 'dapodik_siswa', false);
        doneOne();
      }
    );

    const unsubRombel = onSnapshot(
      query(collection(db, 'dapodik_rombel'), where('unit', '==', activeUnit)),
      (snap) => {
        setRombelList(
          snap.docs
            .map((d) => ({ id: d.id, ...(d.data() as Omit<DapodikRombel, 'id'>) }))
            .sort((a, b) => a.tingkat.localeCompare(b.tingkat) || a.nama.localeCompare(b.nama))
        );
        doneOne();
      },
      (err) => {
        handleFirestoreError(err, OperationType.LIST, 'dapodik_rombel', false);
        doneOne();
      }
    );

    const unsubSarpras = onSnapshot(
      query(collection(db, 'dapodik_sarpras'), where('unit', '==', activeUnit)),
      (snap) => {
        setSarprasList(
          snap.docs
            .map((d) => ({ id: d.id, ...(d.data() as Omit<DapodikSarpras, 'id'>) }))
            .sort((a, b) => a.kategori.localeCompare(b.kategori) || a.nama.localeCompare(b.nama))
        );
        doneOne();
      },
      (err) => {
        handleFirestoreError(err, OperationType.LIST, 'dapodik_sarpras', false);
        doneOne();
      }
    );

    const unsubApiKeys = onSnapshot(
      query(collection(db, 'dapodik_api_keys'), where('unit', '==', activeUnit)),
      (snap) => {
        setApiKeys(
          snap.docs
            .map((d) => ({ id: d.id, ...(d.data() as Omit<DapodikApiKey, 'id'>) }))
            .sort((a, b) => (b.lastUsedAt || 0) - (a.lastUsedAt || 0) || a.label.localeCompare(b.label))
        );
        doneOne();
      },
      (err) => {
        handleFirestoreError(err, OperationType.LIST, 'dapodik_api_keys', false);
        doneOne();
      }
    );

    return () => {
      unsubCfg();
      unsubSecret();
      unsubGtk();
      unsubSiswa();
      unsubRombel();
      unsubSarpras();
      unsubApiKeys();
    };
  }, [isAuthenticated, unitAllowed, activeUnit]);

  const counts = useMemo(
    () => ({
      gtk: gtkList.length,
      siswa: siswaList.length,
      rombel: rombelList.length,
      sarpras: sarprasList.length,
    }),
    [gtkList.length, siswaList.length, rombelList.length, sarprasList.length]
  );

  const secondaryOptions = useMemo(() => {
    if (activeCategory === 'gtk') {
      return Array.from(new Set(gtkList.map((g) => g.jenisPtk).filter(Boolean))).sort();
    }
    if (activeCategory === 'siswa') {
      return Array.from(new Set(siswaList.map((s) => s.namaRombel || s.tingkat).filter(Boolean))).sort();
    }
    if (activeCategory === 'rombel') {
      return Array.from(new Set(rombelList.map((r) => r.tingkat).filter(Boolean))).sort();
    }
    return Array.from(new Set(sarprasList.map((s) => s.kondisi).filter(Boolean))).sort();
  }, [activeCategory, gtkList, siswaList, rombelList, sarprasList]);

  const filteredRows = useMemo(() => {
    const q = searchText.trim().toLowerCase();
    if (activeCategory === 'gtk') {
      return gtkList.filter((g) => {
        if (filterSecondary && g.jenisPtk !== filterSecondary) return false;
        if (!q) return true;
        return (
          g.nama.toLowerCase().includes(q) ||
          g.nuptk.toLowerCase().includes(q) ||
          g.nip.toLowerCase().includes(q) ||
          g.jenisPtk.toLowerCase().includes(q) ||
          g.jabatan.toLowerCase().includes(q)
        );
      });
    }
    if (activeCategory === 'siswa') {
      return siswaList.filter((s) => {
        if (filterSecondary && (s.namaRombel || s.tingkat) !== filterSecondary) return false;
        if (!q) return true;
        return (
          s.nama.toLowerCase().includes(q) ||
          s.nisn.toLowerCase().includes(q) ||
          s.nipd.toLowerCase().includes(q) ||
          s.namaRombel.toLowerCase().includes(q)
        );
      });
    }
    if (activeCategory === 'rombel') {
      return rombelList.filter((r) => {
        if (filterSecondary && r.tingkat !== filterSecondary) return false;
        if (!q) return true;
        return (
          r.nama.toLowerCase().includes(q) ||
          r.waliKelas.toLowerCase().includes(q) ||
          r.jurusan.toLowerCase().includes(q) ||
          r.kurikulum.toLowerCase().includes(q)
        );
      });
    }
    return sarprasList.filter((s) => {
      if (filterSarprasKat !== 'all' && s.kategori !== filterSarprasKat) return false;
      if (filterSecondary && s.kondisi !== filterSecondary) return false;
      if (!q) return true;
      return (
        s.nama.toLowerCase().includes(q) ||
        s.jenis.toLowerCase().includes(q) ||
        s.kode.toLowerCase().includes(q) ||
        s.ruangLokasi.toLowerCase().includes(q)
      );
    });
  }, [activeCategory, gtkList, siswaList, rombelList, sarprasList, searchText, filterSecondary, filterSarprasKat]);

  const handleApplyCredentialsFromModal = (creds: AppliedDapodikCredentials) => {
    setWsUrlInput(creds.webServiceUrl);
    setWsTokenInput(creds.apiToken);
    if (creds.npsn) setNpsnInput(creds.npsn);
    if (creds.semesterId) setSemesterInput(creds.semesterId);
    if (creds.apiToken) {
      safeSetSessionStorage(`tka_dapodik_tok_${activeUnit}`, creds.apiToken);
    }
    setTestResult(null);
  };

  const handleQuickUnlockSecret = async () => {
    if (!secretDoc) return;
    if (!quickUnlockPass) {
      onToast('Masukkan sandi enkripsi untuk membuka URL & Token Dapodik.', true);
      return;
    }
    setUnlockingSecret(true);
    try {
      const decrypted = await decryptDapodikCredentials(secretDoc, quickUnlockPass);
      setWsUrlInput(decrypted.webServiceUrl);
      setWsTokenInput(decrypted.apiToken);
      if (secretDoc.npsn) setNpsnInput(secretDoc.npsn);
      if (secretDoc.semesterId) setSemesterInput(secretDoc.semesterId);
      safeSetSessionStorage(`tka_dapodik_tok_${activeUnit}`, decrypted.apiToken);
      setQuickUnlockPass('');
      setTestResult({
        ok: true,
        msg: 'Kredensial Web Service berhasil didekripsi dan siap dipakai sinkronisasi.',
      });
      onToast(`Kredensial Dapodik ${activeUnit} dibuka & siap dipakai.`);
    } catch (err) {
      const msg = err instanceof Error ? err.message : String(err);
      setTestResult({ ok: false, msg });
      onToast(msg, true);
    } finally {
      setUnlockingSecret(false);
    }
  };

  const handleSaveConfigOnly = async () => {
    if (!unitAllowed) return onDeniedAction(unitDeny);
    setSavingCfg(true);
    try {
      await saveDapodikConfig(
        activeUnit,
        {
          npsn: clampStr(npsnInput, 16),
          webServiceUrl: secretDoc
            ? secretDoc.urlHint || maskWebServiceUrl(wsUrlInput)
            : clampStr(wsUrlInput, 300),
          semesterId: clampStr(semesterInput || '20261', 16),
          counts,
        },
        configDoc,
        actorId
      );
      onToast(`Konfigurasi Dapodik ${activeUnit} disimpan.`);
    } catch (err) {
      onToast(`Gagal menyimpan konfigurasi: ${err instanceof Error ? err.message : String(err)}`, true);
    } finally {
      setSavingCfg(false);
    }
  };

  const handleTestConnection = async () => {
    if (!unitAllowed) return onDeniedAction(unitDeny);
    setTestingWs(true);
    setTestResult(null);
    try {
      const res = await callDapodikServerApi<{ ok: boolean; schoolName?: string; message: string }>(
        '/api/dapodik/test',
        {
          unit: activeUnit,
          baseUrl: wsUrlInput.trim(),
          npsn: npsnInput.trim(),
          token: wsTokenInput.trim(),
        }
      );
      setTestResult({ ok: true, msg: res.message });
      onToast(res.message);
    } catch (err) {
      const msg = err instanceof Error ? err.message : String(err);
      setTestResult({ ok: false, msg });
      onToast(msg, true);
    } finally {
      setTestingWs(false);
    }
  };

  const handleSyncWebService = async () => {
    if (!unitAllowed) return onDeniedAction(unitDeny);
    if (syncWriteMode === 'replace' && !unitDeleteAllowed) {
      return onDeniedAction(`Operator tidak diizinkan menimpa/menghapus data lama ${activeUnit}`);
    }
    const chosenEntities = (Object.keys(selectedEntities) as DapodikCategory[]).filter(
      (k) => selectedEntities[k]
    );
    if (!chosenEntities.length) {
      onToast('Pilih minimal satu kategori data (GTK, Siswa, Rombel, atau Sarpras).', true);
      return;
    }

    setSyncingWs(true);
    setTestResult(null);
    try {
      const data = await callDapodikServerApi<{
        ok: boolean;
        schoolName: string;
        gtk: Array<Record<string, unknown>>;
        siswa: Array<Record<string, unknown>>;
        rombel: Array<Record<string, unknown>>;
        prasarana: Array<Record<string, unknown>>;
        sarana: Array<Record<string, unknown>>;
        warnings: string[];
      }>('/api/dapodik/sync', {
        unit: activeUnit,
        baseUrl: wsUrlInput.trim(),
        npsn: npsnInput.trim(),
        token: wsTokenInput.trim(),
        semesterId: semesterInput.trim(),
        entities: chosenEntities,
      });

      const now = Date.now();
      const nextCounts = { ...counts };
      const summaryParts: string[] = [];

      if (chosenEntities.includes('gtk')) {
        const normalized = normalizeGtkRecords(data.gtk || [], activeUnit, 'webservice', actorId, now);
        const res = await syncDapodikCategoryToFirestore(activeUnit, 'gtk', normalized, syncWriteMode);
        if (syncWriteMode === 'replace') nextCounts.gtk = res.saved;
        summaryParts.push(`GTK: ${res.saved}`);
      }
      if (chosenEntities.includes('siswa')) {
        const normalized = normalizeSiswaRecords(data.siswa || [], activeUnit, 'webservice', actorId, now);
        const res = await syncDapodikCategoryToFirestore(activeUnit, 'siswa', normalized, syncWriteMode);
        if (syncWriteMode === 'replace') nextCounts.siswa = res.saved;
        summaryParts.push(`Siswa: ${res.saved}`);
      }
      if (chosenEntities.includes('rombel')) {
        const normalized = normalizeRombelRecords(
          data.rombel || [],
          activeUnit,
          'webservice',
          actorId,
          now,
          semesterInput.trim()
        );
        const res = await syncDapodikCategoryToFirestore(activeUnit, 'rombel', normalized, syncWriteMode);
        if (syncWriteMode === 'replace') nextCounts.rombel = res.saved;
        summaryParts.push(`Rombel: ${res.saved}`);
      }
      if (chosenEntities.includes('sarpras')) {
        const combined = [
          ...normalizeSarprasRecords(data.prasarana || [], activeUnit, 'webservice', actorId, now, 'Prasarana'),
          ...normalizeSarprasRecords(data.sarana || [], activeUnit, 'webservice', actorId, now, 'Sarana'),
        ];
        const res = await syncDapodikCategoryToFirestore(activeUnit, 'sarpras', combined, syncWriteMode);
        if (syncWriteMode === 'replace') nextCounts.sarpras = res.saved;
        summaryParts.push(`Sarpras: ${res.saved}`);
      }

      const msg = summaryParts.join(' · ') + (data.warnings?.length ? ` (${data.warnings.join('; ')})` : '');
      await saveDapodikConfig(
        activeUnit,
        {
          npsn: clampStr(npsnInput, 16),
          schoolName: clampStr(data.schoolName || configDoc?.schoolName || UNITS[activeUnit].name, 140),
          webServiceUrl: secretDoc
            ? secretDoc.urlHint || maskWebServiceUrl(wsUrlInput)
            : clampStr(wsUrlInput, 300),
          semesterId: clampStr(semesterInput || '20261', 16),
          lastSyncAt: now,
          lastSyncMode: 'webservice',
          lastSyncBy: actorId,
          lastSyncMessage: clampStr(msg, 300),
          counts: nextCounts,
        },
        configDoc,
        actorId
      );

      if (onLog) {
        await onLog(activeUnit, 'Sinkron Dapodik WebService', `${activeUnit} · ${msg}`);
      }
      setTestResult({ ok: true, msg: `Sinkronisasi selesai: ${msg}` });
      onToast(`Sinkronisasi Dapodik ${activeUnit} berhasil (${msg}).`);
    } catch (err) {
      const msg = err instanceof Error ? err.message : String(err);
      setTestResult({ ok: false, msg });
      onToast(msg, true);
    } finally {
      setSyncingWs(false);
    }
  };

  const portalOriginForExe = useMemo(() => {
    if (typeof window !== 'undefined' && /^ais-dev-/i.test(window.location?.hostname || '')) {
      return getLatestSharedOrigin();
    }
    return typeof window !== 'undefined' && window.location?.origin?.startsWith('http')
      ? window.location.origin
      : getLatestSharedOrigin();
  }, []);

  const handleCreateApiKey = async () => {
    if (!unitAllowed) return onDeniedAction(unitDeny);
    const cleanLabel = clampStr(apiKeyLabel.trim() || 'Komputer Operator Dapodik', 80);
    setCreatingKey(true);
    try {
      const pair = await generateDapodikApiKeyPair();
      const keyId = `dpk_${Date.now()}_${Math.random().toString(36).slice(2, 7)}`;
      await setDoc(doc(db, 'dapodik_api_keys', keyId), {
        unit: activeUnit,
        label: cleanLabel,
        keyPrefix: pair.keyPrefix,
        keyHash: pair.keyHash,
        active: true,
        lastUsedAt: 0,
        createdBy: actorId,
        updatedBy: actorId,
        createdAt: serverTimestamp(),
        updatedAt: serverTimestamp(),
      });
      setFreshGeneratedKey({
        rawKey: pair.rawKey,
        keyPrefix: pair.keyPrefix,
        label: cleanLabel,
      });
      setBridgeApiKeyInput(pair.rawKey);
      safeSetSessionStorage(`tka_dapodik_apikey_${activeUnit}`, pair.rawKey);
      if (onLog) {
        await onLog(activeUnit, 'Buat Kunci API Dapodik', `${activeUnit} · ${cleanLabel} (${pair.keyPrefix})`);
      }
      onToast(`Kunci API baru (${pair.keyPrefix}) dibuat & disimpan ter-hash.`);
    } catch (err) {
      handleFirestoreError(err, OperationType.CREATE, 'dapodik_api_keys', false);
      onToast(`Gagal membuat Kunci API: ${err instanceof Error ? err.message : String(err)}`, true);
    } finally {
      setCreatingKey(false);
    }
  };

  const handleRegisterPastedKey = async () => {
    if (!unitAllowed) return onDeniedAction(unitDeny);
    const raw = pasteRawKey.trim();
    if (raw.length < 12) {
      onToast('Tempel Kunci API minimal 12 karakter (misalnya dari aplikasi EXE).', true);
      return;
    }
    setRegisteringPastedKey(true);
    try {
      const keyHash = await sha256Hex(raw);
      const existing = apiKeys.find((k) => k.keyHash === keyHash);
      if (existing) {
        setBridgeApiKeyInput(raw);
        safeSetSessionStorage(`tka_dapodik_apikey_${activeUnit}`, raw);
        setPasteRawKey('');
        onToast(`Kunci API tersebut sudah terdaftar sebagai "${existing.label}".`);
        return;
      }
      const keyPrefix = extractApiKeyPrefix(raw);
      const cleanLabel = clampStr(apiKeyLabel.trim() || 'Kunci dari EXE Windows', 80);
      const keyId = `dpk_${Date.now()}_${Math.random().toString(36).slice(2, 7)}`;
      await setDoc(doc(db, 'dapodik_api_keys', keyId), {
        unit: activeUnit,
        label: cleanLabel,
        keyPrefix,
        keyHash,
        active: true,
        lastUsedAt: 0,
        createdBy: actorId,
        updatedBy: actorId,
        createdAt: serverTimestamp(),
        updatedAt: serverTimestamp(),
      });
      setBridgeApiKeyInput(raw);
      safeSetSessionStorage(`tka_dapodik_apikey_${activeUnit}`, raw);
      setPasteRawKey('');
      if (onLog) {
        await onLog(activeUnit, 'Daftarkan Kunci API Dapodik', `${activeUnit} · ${cleanLabel} (${keyPrefix})`);
      }
      onToast(`Kunci API (${keyPrefix}) berhasil didaftarkan untuk ${activeUnit}.`);
    } catch (err) {
      handleFirestoreError(err, OperationType.CREATE, 'dapodik_api_keys', false);
      onToast(`Gagal mendaftarkan Kunci API: ${err instanceof Error ? err.message : String(err)}`, true);
    } finally {
      setRegisteringPastedKey(false);
    }
  };

  const handleToggleApiKeyActive = async (keyDoc: DapodikApiKey) => {
    if (!unitAllowed) return onDeniedAction(unitDeny);
    try {
      await updateDoc(doc(db, 'dapodik_api_keys', keyDoc.id), {
        active: !keyDoc.active,
        updatedBy: actorId,
        updatedAt: serverTimestamp(),
      });
      onToast(`Kunci API ${keyDoc.keyPrefix} ${!keyDoc.active ? 'diaktifkan' : 'dinonaktifkan'}.`);
    } catch (err) {
      handleFirestoreError(err, OperationType.UPDATE, `dapodik_api_keys/${keyDoc.id}`, false);
      onToast('Gagal mengubah status Kunci API.', true);
    }
  };

  const handleDeleteApiKey = (keyDoc: DapodikApiKey) => {
    if (!unitAllowed) return onDeniedAction(unitDeny);
    if (!unitDeleteAllowed) return onDeniedAction(`Operator tidak diizinkan menghapus Kunci API ${activeUnit}`);
    onOpenConfirm(
      `Hapus Kunci API "${keyDoc.label}"?`,
      `Aplikasi EXE yang menggunakan kunci ${keyDoc.keyPrefix} tidak lagi diizinkan menyinkronkan data ke ${activeUnit}.`,
      'Hapus Kunci API',
      async () => {
        try {
          await deleteDoc(doc(db, 'dapodik_api_keys', keyDoc.id));
          if (onLog) {
            await onLog(activeUnit, 'Hapus Kunci API Dapodik', `${keyDoc.label} (${keyDoc.keyPrefix})`);
          }
          onToast(`Kunci API ${keyDoc.keyPrefix} dihapus.`);
        } catch (err) {
          handleFirestoreError(err, OperationType.DELETE, `dapodik_api_keys/${keyDoc.id}`, false);
          onToast('Gagal menghapus Kunci API.', true);
        }
      }
    );
  };

  const handleTestBridge = async () => {
    if (!unitAllowed) return onDeniedAction(unitDeny);
    const keyVal = bridgeApiKeyInput.trim();
    if (keyVal.length < 12) {
      onToast('Masukkan Kunci API Portal TKA terlebih dahulu sebelum menguji Bridge EXE.', true);
      return;
    }
    setTestingBridge(true);
    setBridgeResult(null);
    try {
      const keyHash = await sha256Hex(keyVal);
      const registered = apiKeys.find((k) => k.keyHash === keyHash);
      if (apiKeys.length > 0 && (!registered || !registered.active)) {
        throw new Error(
          registered && !registered.active
            ? `Kunci API "${registered.label}" sedang NONAKTIF. Aktifkan di daftar kunci atau buat kunci baru.`
            : 'Kunci API belum terdaftar di portal unit ini. Klik "Buat Kunci API Baru" atau "Daftarkan Kunci dari EXE".'
        );
      }

      const health = await callLocalDapodikBridge<LocalBridgeHealthResponse>('/health', keyVal);
      await callLocalDapodikBridge<{ ok: boolean; unit: string; npsn: string }>(
        '/verify-key',
        keyVal,
        {}
      );
      const statusParts = [
        `Bridge EXE aktif (${health.unit || activeUnit})`,
        health.npsn ? `NPSN ${health.npsn}` : 'NPSN belum diisi di EXE',
        health.dapoTokenConfigured ? 'Token Dapodik siap' : 'Token Dapodik belum diisi di EXE',
      ];
      setBridgeResult({
        ok: true,
        msg: statusParts.join(' · '),
      });
      onToast('Bridge EXE Lokal & Kunci API terverifikasi.');
    } catch (err) {
      const msg = err instanceof Error ? err.message : String(err);
      setBridgeResult({ ok: false, msg });
      onToast(msg, true);
    } finally {
      setTestingBridge(false);
    }
  };

  const handleSyncViaBridge = async () => {
    if (!unitAllowed) return onDeniedAction(unitDeny);
    if (syncWriteMode === 'replace' && !unitDeleteAllowed) {
      return onDeniedAction(`Operator tidak diizinkan menimpa/menghapus data lama ${activeUnit}`);
    }
    const keyVal = bridgeApiKeyInput.trim();
    if (keyVal.length < 12) {
      onToast('Masukkan Kunci API Portal TKA yang sama dengan di aplikasi EXE Windows.', true);
      return;
    }
    const chosenEntities = (Object.keys(selectedEntities) as DapodikCategory[]).filter(
      (k) => selectedEntities[k]
    );
    if (!chosenEntities.length) {
      onToast('Pilih minimal satu kategori data (GTK, Siswa, Rombel, atau Sarpras).', true);
      return;
    }

    setSyncingBridge(true);
    setBridgeResult(null);
    try {
      const keyHash = await sha256Hex(keyVal);
      const matchedKey = apiKeys.find((k) => k.keyHash === keyHash);
      if (apiKeys.length > 0 && (!matchedKey || !matchedKey.active)) {
        throw new Error(
          matchedKey && !matchedKey.active
            ? `Kunci API "${matchedKey.label}" sedang NONAKTIF.`
            : 'Kunci API tidak cocok dengan daftar Kunci API aktif unit ini.'
        );
      }

      const data = await callLocalDapodikBridge<{
        ok: boolean;
        schoolName?: string;
        npsn?: string;
        semesterId?: string;
        gtk?: Array<Record<string, unknown>>;
        siswa?: Array<Record<string, unknown>>;
        rombel?: Array<Record<string, unknown>>;
        prasarana?: Array<Record<string, unknown>>;
        sarana?: Array<Record<string, unknown>>;
        warnings?: string[];
      }>('/sync', keyVal, {
        unit: activeUnit,
        semesterId: semesterInput.trim(),
        entities: chosenEntities,
      });

      const totalPulled =
        (data.gtk?.length || 0) +
        (data.siswa?.length || 0) +
        (data.rombel?.length || 0) +
        (data.prasarana?.length || 0) +
        (data.sarana?.length || 0);

      if (totalPulled === 0 && data.warnings?.length) {
        throw new Error(`Dapodik lokal mengembalikan peringatan: ${data.warnings.join('; ')}`);
      }

      const now = Date.now();
      const nextCounts = { ...counts };
      const summaryParts: string[] = [];

      if (chosenEntities.includes('gtk')) {
        const normalized = normalizeGtkRecords(data.gtk || [], activeUnit, 'webservice', actorId, now);
        const res = await syncDapodikCategoryToFirestore(activeUnit, 'gtk', normalized, syncWriteMode);
        if (syncWriteMode === 'replace') nextCounts.gtk = res.saved;
        summaryParts.push(`GTK: ${res.saved}`);
      }
      if (chosenEntities.includes('siswa')) {
        const normalized = normalizeSiswaRecords(data.siswa || [], activeUnit, 'webservice', actorId, now);
        const res = await syncDapodikCategoryToFirestore(activeUnit, 'siswa', normalized, syncWriteMode);
        if (syncWriteMode === 'replace') nextCounts.siswa = res.saved;
        summaryParts.push(`Siswa: ${res.saved}`);
      }
      if (chosenEntities.includes('rombel')) {
        const normalized = normalizeRombelRecords(
          data.rombel || [],
          activeUnit,
          'webservice',
          actorId,
          now,
          clampStr(data.semesterId || semesterInput || '20261', 16)
        );
        const res = await syncDapodikCategoryToFirestore(activeUnit, 'rombel', normalized, syncWriteMode);
        if (syncWriteMode === 'replace') nextCounts.rombel = res.saved;
        summaryParts.push(`Rombel: ${res.saved}`);
      }
      if (chosenEntities.includes('sarpras')) {
        const combined = [
          ...normalizeSarprasRecords(data.prasarana || [], activeUnit, 'webservice', actorId, now, 'Prasarana'),
          ...normalizeSarprasRecords(data.sarana || [], activeUnit, 'webservice', actorId, now, 'Sarana'),
        ];
        const res = await syncDapodikCategoryToFirestore(activeUnit, 'sarpras', combined, syncWriteMode);
        if (syncWriteMode === 'replace') nextCounts.sarpras = res.saved;
        summaryParts.push(`Sarpras: ${res.saved}`);
      }

      const msg = summaryParts.join(' · ') + (data.warnings?.length ? ` (${data.warnings.join('; ')})` : '');
      await saveDapodikConfig(
        activeUnit,
        {
          npsn: clampStr(data.npsn || npsnInput, 16),
          schoolName: clampStr(data.schoolName || configDoc?.schoolName || UNITS[activeUnit].name, 140),
          webServiceUrl: clampStr(wsUrlInput || 'http://localhost:5774', 300),
          semesterId: clampStr(data.semesterId || semesterInput || '20261', 16),
          lastSyncAt: now,
          lastSyncMode: 'webservice',
          lastSyncBy: actorId,
          lastSyncMessage: clampStr(`Bridge EXE: ${msg}`, 300),
          counts: nextCounts,
        },
        configDoc,
        actorId
      );

      if (matchedKey) {
        await updateDoc(doc(db, 'dapodik_api_keys', matchedKey.id), {
          lastUsedAt: now,
          updatedBy: actorId,
          updatedAt: serverTimestamp(),
        }).catch(() => {});
      }

      if (onLog) {
        await onLog(activeUnit, 'Sinkron Dapodik Bridge EXE', `${activeUnit} · ${msg}`);
      }
      setBridgeResult({ ok: true, msg: `Sinkronisasi Bridge EXE selesai: ${msg}` });
      onToast(`Sinkronisasi via EXE ${activeUnit} berhasil (${msg}).`);
    } catch (err) {
      const msg = err instanceof Error ? err.message : String(err);
      setBridgeResult({ ok: false, msg });
      onToast(msg, true);
    } finally {
      setSyncingBridge(false);
    }
  };

  const activeCloudKeys = useMemo(() => apiKeys.filter((k) => k.active), [apiKeys]);

  const isDevPreviewHost = useMemo(
    () => typeof window !== 'undefined' && /^ais-dev-/i.test(window.location?.hostname || ''),
    []
  );

  // Auto-select first active API key when unit keys load
  useEffect(() => {
    if (!activeCloudKeys.length) {
      if (selectedCloudKeyId) setSelectedCloudKeyId('');
      return;
    }
    if (!selectedCloudKeyId || !activeCloudKeys.some((k) => k.id === selectedCloudKeyId)) {
      setSelectedCloudKeyId(activeCloudKeys[0].id);
    }
  }, [activeCloudKeys, selectedCloudKeyId]);

  const handleActivateCloudSession = async (explicitKeyId?: string, silent = false) => {
    if (!unitAllowed) {
      if (!silent) onDeniedAction(unitDeny);
      return;
    }
    const keyId = explicitKeyId || selectedCloudKeyId || activeCloudKeys[0]?.id || '';
    if (!keyId) {
      if (!silent) {
        onToast('Buat atau aktifkan Kunci API Portal TKA terlebih dahulu sebelum mengaktifkan Server Cloud.', true);
      }
      return;
    }
    setActivatingCloud(true);
    if (!silent) setCloudResult(null);
    try {
      const session = await callDapodikCloudApi<DapodikCloudSessionResponse>(
        'POST',
        '/api/dapodik/cloud-session',
        { unit: activeUnit, keyId }
      );
      cloudSessionKeyIdRef.current = keyId;
      lastIngestedPushIdRef.current = '';
      setCloudSession(session);
      if (!silent) {
        onToast(`Saluran Server Cloud ${activeUnit} aktif (${session.keyPrefix}).`);
      }
    } catch (err) {
      const msg = err instanceof Error ? err.message : String(err);
      if (!silent) {
        setCloudResult({ ok: false, msg });
        onToast(msg, true);
      }
    } finally {
      setActivatingCloud(false);
    }
  };

  // Auto-open Cloud Relay session when on cloud_exe tab with an active key
  useEffect(() => {
    if (
      syncMode !== 'cloud_exe' ||
      !isAuthenticated ||
      !unitAllowed ||
      !selectedCloudKeyId ||
      cloudSession ||
      activatingCloud ||
      isDevPreviewHost
    ) {
      return;
    }
    const attemptSignature = `${activeUnit}:${selectedCloudKeyId}`;
    if (cloudAutoAttemptedRef.current === attemptSignature) return;
    cloudAutoAttemptedRef.current = attemptSignature;
    void handleActivateCloudSession(selectedCloudKeyId, true);
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [syncMode, isAuthenticated, unitAllowed, activeUnit, selectedCloudKeyId, cloudSession, activatingCloud, isDevPreviewHost]);

  const handleCloseCloudSession = async () => {
    if (!cloudSession) return;
    const sid = cloudSession.sessionId;
    setCloudSession(null);
    cloudSessionKeyIdRef.current = '';
    try {
      await callDapodikCloudApi<{ ok: boolean }>(
        'DELETE',
        `/api/dapodik/cloud-session/${encodeURIComponent(sid)}`
      );
      setCloudResult({ ok: true, msg: 'Saluran Server Cloud diputuskan.' });
    } catch {
      // Session may already be expired
    }
  };

  const handleConsumeCloudPush = async (sessionId: string) => {
    if (consumingPushLockRef.current) return;
    consumingPushLockRef.current = true;
    setConsumingCloudPush(true);
    try {
      const pullRes = await callDapodikCloudApi<{
        ok: boolean;
        hasData: boolean;
        push: DapodikCloudPullPayload | null;
      }>('GET', `/api/dapodik/cloud-pull?sessionId=${encodeURIComponent(sessionId)}`);

      if (!pullRes.hasData || !pullRes.push) return;
      const push = pullRes.push;
      lastIngestedPushIdRef.current = push.pushId;

      const totalPulled =
        (push.gtk?.length || 0) +
        (push.siswa?.length || 0) +
        (push.rombel?.length || 0) +
        (push.prasarana?.length || 0) +
        (push.sarana?.length || 0);

      if (totalPulled === 0 && push.warnings?.length) {
        await callDapodikCloudApi('POST', '/api/dapodik/cloud-ack', {
          sessionId,
          pushId: push.pushId,
        }).catch(() => {});
        throw new Error(`PC Sekolah tidak mengirim data: ${push.warnings.join('; ')}`);
      }

      const now = Date.now();
      const nextCounts = { ...counts };
      const summaryParts: string[] = [];

      const shouldSaveGtk = (push.gtk?.length || 0) > 0 || (Boolean(push.requestId) && selectedEntities.gtk);
      const shouldSaveSiswa = (push.siswa?.length || 0) > 0 || (Boolean(push.requestId) && selectedEntities.siswa);
      const shouldSaveRombel = (push.rombel?.length || 0) > 0 || (Boolean(push.requestId) && selectedEntities.rombel);
      const shouldSaveSarpras =
        (push.prasarana?.length || 0) + (push.sarana?.length || 0) > 0 ||
        (Boolean(push.requestId) && selectedEntities.sarpras);

      const effectiveWriteMode: 'upsert' | 'replace' =
        syncWriteMode === 'replace' && unitDeleteAllowed ? 'replace' : 'upsert';

      if (shouldSaveGtk) {
        const normalized = normalizeGtkRecords(push.gtk || [], activeUnit, 'webservice', actorId, now);
        const res = await syncDapodikCategoryToFirestore(activeUnit, 'gtk', normalized, effectiveWriteMode);
        if (effectiveWriteMode === 'replace') nextCounts.gtk = res.saved;
        summaryParts.push(`GTK: ${res.saved}`);
      }
      if (shouldSaveSiswa) {
        const normalized = normalizeSiswaRecords(push.siswa || [], activeUnit, 'webservice', actorId, now);
        const res = await syncDapodikCategoryToFirestore(activeUnit, 'siswa', normalized, effectiveWriteMode);
        if (effectiveWriteMode === 'replace') nextCounts.siswa = res.saved;
        summaryParts.push(`Siswa: ${res.saved}`);
      }
      if (shouldSaveRombel) {
        const normalized = normalizeRombelRecords(
          push.rombel || [],
          activeUnit,
          'webservice',
          actorId,
          now,
          clampStr(push.semesterId || semesterInput || '20261', 16)
        );
        const res = await syncDapodikCategoryToFirestore(activeUnit, 'rombel', normalized, effectiveWriteMode);
        if (effectiveWriteMode === 'replace') nextCounts.rombel = res.saved;
        summaryParts.push(`Rombel: ${res.saved}`);
      }
      if (shouldSaveSarpras) {
        const combined = [
          ...normalizeSarprasRecords(push.prasarana || [], activeUnit, 'webservice', actorId, now, 'Prasarana'),
          ...normalizeSarprasRecords(push.sarana || [], activeUnit, 'webservice', actorId, now, 'Sarana'),
        ];
        const res = await syncDapodikCategoryToFirestore(activeUnit, 'sarpras', combined, effectiveWriteMode);
        if (effectiveWriteMode === 'replace') nextCounts.sarpras = res.saved;
        summaryParts.push(`Sarpras: ${res.saved}`);
      }

      const msg =
        (summaryParts.length ? summaryParts.join(' · ') : '0 baris') +
        (push.warnings?.length ? ` (${push.warnings.join('; ')})` : '');

      await saveDapodikConfig(
        activeUnit,
        {
          npsn: clampStr(push.npsn || npsnInput, 16),
          schoolName: clampStr(push.schoolName || configDoc?.schoolName || UNITS[activeUnit].name, 140),
          webServiceUrl: secretDoc
            ? secretDoc.urlHint || maskWebServiceUrl(wsUrlInput)
            : clampStr(wsUrlInput || 'http://localhost:5774', 300),
          semesterId: clampStr(push.semesterId || semesterInput || '20261', 16),
          lastSyncAt: now,
          lastSyncMode: 'webservice',
          lastSyncBy: actorId,
          lastSyncMessage: clampStr(`Server Cloud (.EXE): ${msg}`, 300),
          counts: nextCounts,
        },
        configDoc,
        actorId
      );

      const usedKeyId = cloudSessionKeyIdRef.current || selectedCloudKeyId;
      if (usedKeyId) {
        await updateDoc(doc(db, 'dapodik_api_keys', usedKeyId), {
          lastUsedAt: now,
          updatedBy: actorId,
          updatedAt: serverTimestamp(),
        }).catch(() => {});
      }

      await callDapodikCloudApi('POST', '/api/dapodik/cloud-ack', {
        sessionId,
        pushId: push.pushId,
      }).catch(() => {});

      setCloudSession((prev) => (prev ? { ...prev, latestPushMeta: null, pendingRequest: null } : prev));

      if (onLog) {
        await onLog(activeUnit, 'Sinkron Dapodik Server Cloud', `${activeUnit} · ${msg}`);
      }
      setCloudResult({ ok: true, msg: `Data diterima langsung dari Server Cloud: ${msg}` });
      onToast(`Sinkronisasi Cloud ${activeUnit} berhasil (${msg}).`);
    } catch (err) {
      const msg = err instanceof Error ? err.message : String(err);
      setCloudResult({ ok: false, msg });
      onToast(msg, true);
    } finally {
      consumingPushLockRef.current = false;
      setConsumingCloudPush(false);
    }
  };

  // Poll active Cloud Relay session every 2.5s
  useEffect(() => {
    if (syncMode !== 'cloud_exe' || !cloudSession?.sessionId || !isAuthenticated || !unitAllowed) {
      return;
    }
    const sid = cloudSession.sessionId;
    let cancelled = false;

    const pollOnce = async () => {
      try {
        const status = await callDapodikCloudApi<DapodikCloudSessionResponse>(
          'GET',
          `/api/dapodik/cloud-status?sessionId=${encodeURIComponent(sid)}`
        );
        if (cancelled) return;
        setCloudSession(status);
        if (
          status.latestPushMeta?.pushId &&
          status.latestPushMeta.pushId !== lastIngestedPushIdRef.current
        ) {
          void handleConsumeCloudPush(sid);
        }
      } catch (err) {
        if (cancelled) return;
        const msg = err instanceof Error ? err.message : String(err);
        if (/tidak ditemukan|kedaluwarsa|404/i.test(msg)) {
          setCloudSession(null);
          cloudSessionKeyIdRef.current = '';
          setCloudResult({
            ok: false,
            msg: 'Sesi saluran Server Cloud kedaluwarsa atau server dimulai ulang. Klik "Aktifkan Saluran Cloud".',
          });
        }
      }
    };

    const timer = window.setInterval(() => {
      void pollOnce();
    }, 2500);

    return () => {
      cancelled = true;
      window.clearInterval(timer);
    };
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [syncMode, cloudSession?.sessionId, isAuthenticated, unitAllowed]);

  const isPublicDapodikUrl = useMemo(() => {
    const trimmed = wsUrlInput.trim();
    if (!/^https?:\/\//i.test(trimmed)) return false;
    try {
      const u = new URL(trimmed);
      const h = u.hostname.toLowerCase();
      if (
        h === 'localhost' ||
        h === '127.0.0.1' ||
        h.endsWith('.local') ||
        h.startsWith('192.168.') ||
        h.startsWith('10.') ||
        /^172\.(1[6-9]|2\d|3[01])\./.test(h)
      ) {
        return false;
      }
      return true;
    } catch {
      return false;
    }
  }, [wsUrlInput]);

  const buildRuntimeExePrefill = (overrideApiKey?: string) => ({
    apiKey: (overrideApiKey ?? freshGeneratedKey?.rawKey ?? bridgeApiKeyInput).trim(),
    dapoUrl: wsUrlInput.trim() || 'http://localhost:5774',
    npsn: npsnInput.trim(),
    semesterId: semesterInput.trim() || '20261',
    dapoToken: wsTokenInput.trim(),
    autoConnectCloud: true,
  });

  const handlePrepareAndDownloadCloudExe = async () => {
    if (!unitAllowed) return onDeniedAction(unitDeny);
    const cleanWebKey = wsTokenInput.trim();
    if (cleanWebKey.length < 4) {
      onToast('Tempel Web Key / Token WebService Dapodik terlebih dahulu (mis. dari menu WebService Dapodik).', true);
      return;
    }
    setPreparingCloudExe(true);
    setCloudResult(null);
    try {
      let rawApiKey = (freshGeneratedKey?.rawKey || bridgeApiKeyInput || '').trim();
      let targetKeyId = '';
      let targetKeyPrefix = '';

      if (rawApiKey.length >= 12) {
        const candidateHash = await sha256Hex(rawApiKey);
        const existingMatch = apiKeys.find((k) => k.keyHash === candidateHash && k.active);
        if (existingMatch) {
          targetKeyId = existingMatch.id;
          targetKeyPrefix = existingMatch.keyPrefix;
        } else {
          rawApiKey = '';
        }
      } else {
        rawApiKey = '';
      }

      if (!rawApiKey) {
        const pair = await generateDapodikApiKeyPair();
        const keyId = `dpk_${Date.now()}_${Math.random().toString(36).slice(2, 7)}`;
        const cleanLabel = clampStr(apiKeyLabel.trim() || `PC Dapodik ${activeUnit}`, 80);
        await setDoc(doc(db, 'dapodik_api_keys', keyId), {
          unit: activeUnit,
          label: cleanLabel,
          keyPrefix: pair.keyPrefix,
          keyHash: pair.keyHash,
          active: true,
          lastUsedAt: 0,
          createdBy: actorId,
          updatedBy: actorId,
          createdAt: serverTimestamp(),
          updatedAt: serverTimestamp(),
        });
        rawApiKey = pair.rawKey;
        targetKeyId = keyId;
        targetKeyPrefix = pair.keyPrefix;
        setFreshGeneratedKey({
          rawKey: pair.rawKey,
          keyPrefix: pair.keyPrefix,
          label: cleanLabel,
        });
        setBridgeApiKeyInput(pair.rawKey);
        safeSetSessionStorage(`tka_dapodik_apikey_${activeUnit}`, pair.rawKey);
        setSelectedCloudKeyId(keyId);
        if (onLog) {
          await onLog(
            activeUnit,
            'Buat Kunci API & Paket EXE Cloud',
            `${activeUnit} · ${cleanLabel} (${pair.keyPrefix})`
          );
        }
      } else if (targetKeyId) {
        setSelectedCloudKeyId(targetKeyId);
      }

      const dapoUrlEffective = wsUrlInput.trim() || 'http://localhost:5774';
      downloadDapodikExeBuilder(
        portalOriginForExe,
        activeUnit,
        buildRuntimeExePrefill(rawApiKey)
      );

      if (targetKeyId && !isDevPreviewHost) {
        await handleActivateCloudSession(targetKeyId, true);
      }

      setCloudResult({
        ok: true,
        msg: `Pembuat .EXE siap-konek Cloud (${targetKeyPrefix || extractApiKeyPrefix(rawApiKey)}) telah diunduh dengan Web Key Dapodik Anda di ${dapoUrlEffective}. Jalankan Buat_PortalTKA_DapodikSync_EXE.bat di PC Dapodik Windows untuk terhubung otomatis.${isDevPreviewHost ? ' Setelah menjalankan .EXE, buka Portal via tombol "Buka Server Cloud Publik" di atas.' : ''}`,
      });
      onToast(
        'Buat_PortalTKA_DapodikSync_EXE.bat siap-konek diunduh! Jalankan di PC Dapodik Windows.'
      );
    } catch (err) {
      const msg = err instanceof Error ? err.message : String(err);
      setCloudResult({ ok: false, msg });
      onToast(msg, true);
    } finally {
      setPreparingCloudExe(false);
    }
  };

  const handleRequestCloudSync = async () => {
    if (!unitAllowed) return onDeniedAction(unitDeny);
    if (!cloudSession) {
      onToast('Aktifkan saluran Server Cloud terlebih dahulu.', true);
      return;
    }
    if (syncWriteMode === 'replace' && !unitDeleteAllowed) {
      return onDeniedAction(`Operator tidak diizinkan menimpa/menghapus data lama ${activeUnit}`);
    }
    const chosenEntities = (Object.keys(selectedEntities) as DapodikCategory[]).filter(
      (k) => selectedEntities[k]
    );
    if (!chosenEntities.length) {
      onToast('Pilih minimal satu kategori data (GTK, Siswa, Rombel, atau Sarpras).', true);
      return;
    }

    setRequestingCloudSync(true);
    setCloudResult(null);
    try {
      await callDapodikCloudApi<{ ok: boolean; requestId: string }>(
        'POST',
        '/api/dapodik/cloud-request',
        {
          sessionId: cloudSession.sessionId,
          semesterId: semesterInput.trim(),
          entities: chosenEntities,
        }
      );
      setCloudResult({
        ok: true,
        msg: 'Perintah tarik data dikirim ke .EXE PC Sekolah melalui Server Cloud. Data akan tersimpan otomatis dalam beberapa detik...',
      });
      onToast('Perintah tarik data dikirim ke .EXE PC Sekolah.');
    } catch (err) {
      const msg = err instanceof Error ? err.message : String(err);
      setCloudResult({ ok: false, msg });
      onToast(msg, true);
    } finally {
      setRequestingCloudSync(false);
    }
  };

  const handleFileChosen = async (e: React.ChangeEvent<HTMLInputElement>) => {
    const file = e.target.files?.[0];
    e.target.value = '';
    if (!file) return;
    if (!unitAllowed) return onDeniedAction(unitDeny);

    setParsingFile(true);
    try {
      const parsed = await parseDapodikImportFile(file, fileCategory, activeUnit, actorId);
      const total =
        parsed.gtk.length + parsed.siswa.length + parsed.rombel.length + parsed.sarpras.length;
      if (!total) {
        onToast(
          `Tidak ditemukan data ${fileCategory.toUpperCase()} yang valid di file "${file.name}". Pastikan kolom sesuai template Dapodik.`,
          true
        );
        setPendingImport(null);
        return;
      }
      setPendingImport({
        fileName: file.name,
        category: fileCategory,
        source: parsed.source === 'json' ? 'json' : 'excel',
        gtk: parsed.gtk,
        siswa: parsed.siswa,
        rombel: parsed.rombel,
        sarpras: parsed.sarpras,
      });
      onToast(`Pratinjau siap: ${total} baris terbaca dari "${file.name}".`);
    } catch (err) {
      onToast(`Gagal membaca file: ${err instanceof Error ? err.message : String(err)}`, true);
      setPendingImport(null);
    } finally {
      setParsingFile(false);
    }
  };

  const handleCommitFileImport = async () => {
    if (!pendingImport) return;
    if (!unitAllowed) return onDeniedAction(unitDeny);
    if (fileWriteMode === 'replace' && !unitDeleteAllowed) {
      return onDeniedAction(`Operator tidak diizinkan menimpa/menghapus data lama ${activeUnit}`);
    }

    setSavingFile(true);
    try {
      const now = Date.now();
      const summaryParts: string[] = [];
      const nextCounts = { ...counts };

      if (pendingImport.gtk.length) {
        const res = await syncDapodikCategoryToFirestore(activeUnit, 'gtk', pendingImport.gtk, fileWriteMode);
        if (fileWriteMode === 'replace') nextCounts.gtk = res.saved;
        summaryParts.push(`GTK: ${res.saved}`);
      }
      if (pendingImport.siswa.length) {
        const res = await syncDapodikCategoryToFirestore(activeUnit, 'siswa', pendingImport.siswa, fileWriteMode);
        if (fileWriteMode === 'replace') nextCounts.siswa = res.saved;
        summaryParts.push(`Siswa: ${res.saved}`);
      }
      if (pendingImport.rombel.length) {
        const res = await syncDapodikCategoryToFirestore(activeUnit, 'rombel', pendingImport.rombel, fileWriteMode);
        if (fileWriteMode === 'replace') nextCounts.rombel = res.saved;
        summaryParts.push(`Rombel: ${res.saved}`);
      }
      if (pendingImport.sarpras.length) {
        const res = await syncDapodikCategoryToFirestore(activeUnit, 'sarpras', pendingImport.sarpras, fileWriteMode);
        if (fileWriteMode === 'replace') nextCounts.sarpras = res.saved;
        summaryParts.push(`Sarpras: ${res.saved}`);
      }

      const msg = `${pendingImport.fileName}: ${summaryParts.join(' · ')}`;
      await saveDapodikConfig(
        activeUnit,
        {
          lastSyncAt: now,
          lastSyncMode: 'file',
          lastSyncBy: actorId,
          lastSyncMessage: clampStr(msg, 300),
          counts: nextCounts,
        },
        configDoc,
        actorId
      );

      if (onLog) {
        await onLog(activeUnit, 'Impor Data Dapodik', `${activeUnit} · ${msg}`);
      }
      if (pendingImport.gtk.length) setActiveCategory('gtk');
      else if (pendingImport.siswa.length) setActiveCategory('siswa');
      else if (pendingImport.rombel.length) setActiveCategory('rombel');
      else if (pendingImport.sarpras.length) setActiveCategory('sarpras');

      setPendingImport(null);
      onToast(`Data Dapodik ${activeUnit} berhasil disimpan (${summaryParts.join(', ')}).`);
    } catch (err) {
      onToast(`Gagal menyimpan data impor: ${err instanceof Error ? err.message : String(err)}`, true);
    } finally {
      setSavingFile(false);
    }
  };

  const handleApplyToExamTargets = async () => {
    if (!onSaveSettings || !isRealSuperAdmin || !curRole.isGlobal) {
      return onDeniedAction('Hanya Super Admin yang dapat memperbarui Target Siswa Ujian global');
    }
    const perKelas: Record<string, number> = {};
    const validClasses = Object.keys(UNITS[activeUnit]?.classes || {});

    if (rombelList.length > 0) {
      rombelList.forEach((r) => {
        const k = mapDapodikTingkatToUnitKelas(activeUnit, r.tingkat, r.nama);
        if (validClasses.includes(k)) {
          perKelas[k] = (perKelas[k] || 0) + (r.jumlahSiswa || 0);
        }
      });
    }
    // Fallback to counting siswa records if rombel jumlahSiswa is 0
    const rombelSum = Object.values(perKelas).reduce((a, b) => a + b, 0);
    if (rombelSum === 0 && siswaList.length > 0) {
      siswaList.forEach((s) => {
        const k = mapDapodikTingkatToUnitKelas(activeUnit, s.tingkat, s.namaRombel);
        if (validClasses.includes(k)) {
          perKelas[k] = (perKelas[k] || 0) + 1;
        }
      });
    }

    const entries = Object.entries(perKelas).filter(([, n]) => n > 0);
    if (!entries.length) {
      onToast(`Belum ada data jumlah siswa per tingkat/rombel untuk ${activeUnit}.`, true);
      return;
    }

    setApplyingTargets(true);
    try {
      const nextTargets = { ...(examSettings?.classTargets || {}) };
      entries.forEach(([kelas, total]) => {
        nextTargets[toClassTargetKey(activeUnit, kelas)] = clampInt(total, 1, 500);
      });
      await onSaveSettings(
        { classTargets: nextTargets },
        activeUnit,
        'Terapkan Target Siswa dari Dapodik',
        entries.map(([k, n]) => `Kls ${k}: ${n}`).join(', ')
      );
    } finally {
      setApplyingTargets(false);
    }
  };

  const handleClearCategory = () => {
    if (!unitAllowed) return onDeniedAction(unitDeny);
    if (!unitDeleteAllowed) return onDeniedAction(`Operator tidak diizinkan menghapus data Dapodik ${activeUnit}`);

    const colName =
      activeCategory === 'gtk'
        ? 'dapodik_gtk'
        : activeCategory === 'siswa'
        ? 'dapodik_siswa'
        : activeCategory === 'rombel'
        ? 'dapodik_rombel'
        : 'dapodik_sarpras';
    const currentDocs =
      activeCategory === 'gtk'
        ? gtkList
        : activeCategory === 'siswa'
        ? siswaList
        : activeCategory === 'rombel'
        ? rombelList
        : sarprasList;

    if (!currentDocs.length) return;

    onOpenConfirm(
      `Hapus Semua Data ${activeCategory.toUpperCase()} (${activeUnit})?`,
      `${currentDocs.length} data ${activeCategory.toUpperCase()} di ${UNITS[activeUnit].name} akan dihapus permanen dari database.`,
      `Hapus ${currentDocs.length} Data`,
      async () => {
        try {
          await commitOpsChunked(currentDocs.map((item) => (b) => b.delete(doc(db, colName, item.id))));
          if (onLog) {
            await onLog(activeUnit, `Hapus Data Dapodik ${activeCategory.toUpperCase()}`, `${currentDocs.length} data`);
          }
          onToast(`${currentDocs.length} data ${activeCategory.toUpperCase()} ${activeUnit} dihapus.`);
        } catch (err) {
          handleFirestoreError(err, OperationType.DELETE, colName, false);
          onToast(`Gagal menghapus data: ${err instanceof Error ? err.message : String(err)}`, true);
        }
      }
    );
  };

  const handleDeleteRow = (rowId: string, label: string) => {
    if (!unitAllowed) return onDeniedAction(unitDeny);
    if (!unitDeleteAllowed) return onDeniedAction(`Operator tidak diizinkan menghapus data Dapodik ${activeUnit}`);
    const colName =
      activeCategory === 'gtk'
        ? 'dapodik_gtk'
        : activeCategory === 'siswa'
        ? 'dapodik_siswa'
        : activeCategory === 'rombel'
        ? 'dapodik_rombel'
        : 'dapodik_sarpras';

    onOpenConfirm(
      `Hapus Data "${label}"?`,
      `Data ini akan dihapus permanen dari arsip Dapodik ${activeUnit}.`,
      'Hapus',
      async () => {
        try {
          await deleteDoc(doc(db, colName, rowId));
          onToast(`Data "${label}" dihapus.`);
        } catch (err) {
          handleFirestoreError(err, OperationType.DELETE, `${colName}/${rowId}`, false);
          onToast(`Gagal menghapus: ${err instanceof Error ? err.message : String(err)}`, true);
        }
      }
    );
  };

  if (!isAuthenticated) {
    return (
      <div className="bg-white border border-slate-200 rounded-2xl p-8 text-center space-y-2.5">
        <div className="w-11 h-11 rounded-xl bg-slate-100 text-slate-700 grid place-items-center mx-auto">
          <Database className="w-5 h-5" />
        </div>
        <h2 className="text-base font-extrabold text-slate-900">Sinkronisasi Data Dapodik</h2>
        <p className="text-xs text-slate-600 max-w-md mx-auto leading-relaxed">
          Data GTK, Siswa, Rombel, dan Sarpras bersifat rahasia satuan pendidikan. Silakan{' '}
          <strong>Login Google</strong> sebagai staf pengelola terlebih dahulu untuk membuka modul Dapodik.
        </p>
      </div>
    );
  }

  return (
    <div className="space-y-4">
      {/* Header & Unit Selector */}
      <div className="bg-white border border-slate-200 rounded-2xl p-4 sm:p-5 flex flex-col lg:flex-row lg:items-center justify-between gap-4">
        <div className="flex items-start gap-3 min-w-0">
          <UnitLogo
            unit={activeUnit}
            className="w-11 h-11 rounded-xl bg-slate-50 border border-slate-200 p-1 shrink-0"
          />
          <div className="min-w-0">
            <h2 className="text-base font-extrabold text-slate-900 leading-snug">
              Sinkronisasi Dapodik — {UNITS[activeUnit].name}
            </h2>
            <div className="flex flex-wrap items-center gap-x-2 gap-y-0.5 text-xs text-slate-500 mt-0.5">
              <span>{configDoc?.npsn ? `NPSN ${configDoc.npsn}` : 'NPSN belum diatur'}</span>
              <span aria-hidden="true">·</span>
              <span>Semester {configDoc?.semesterId || semesterInput || '20261'}</span>
              <span aria-hidden="true">·</span>
              <span>Sinkron terakhir: {formatSyncTime(configDoc?.lastSyncAt || 0)}</span>
            </div>
          </div>
        </div>

        <div className="flex flex-wrap items-center gap-2 shrink-0">
          {!fixedUnit && curRole.isGlobal && (
            <div className="inline-flex items-center gap-1 p-1 bg-slate-100 border border-slate-200 rounded-xl">
              {ALL_UNITS.map((u) => {
                const isAct = activeUnit === u;
                return (
                  <button
                    key={u}
                    type="button"
                    onClick={() => setSelectedUnit(u)}
                    className={`px-3 py-1.5 rounded-lg text-xs font-bold transition-colors cursor-pointer whitespace-nowrap shrink-0 ${
                      isAct
                        ? 'bg-slate-900 text-white shadow-sm'
                        : 'text-slate-600 hover:text-slate-900 hover:bg-white'
                    }`}
                  >
                    {u}
                  </button>
                );
              })}
            </div>
          )}

          <button
            type="button"
            disabled={!unitAllowed}
            onClick={() => setConfigModalOpen(true)}
            className="inline-flex items-center gap-1.5 px-3.5 py-2 rounded-xl border border-slate-300 bg-white hover:bg-slate-50 text-slate-900 text-xs font-bold cursor-pointer whitespace-nowrap shrink-0 transition-colors disabled:opacity-45"
          >
            <Settings2 className="w-3.5 h-3.5 text-teal-700 shrink-0" />
            <span>{secretDoc ? 'Kredensial Terenkripsi' : 'Atur Kredensial API'}</span>
          </button>

          {onSaveSettings && isRealSuperAdmin && curRole.isGlobal && (
            <button
              type="button"
              disabled={applyingTargets || (rombelList.length === 0 && siswaList.length === 0)}
              onClick={() => void handleApplyToExamTargets()}
              className="inline-flex items-center gap-1.5 px-3.5 py-2 rounded-xl bg-teal-700 hover:bg-teal-800 disabled:opacity-45 text-white text-xs font-bold cursor-pointer whitespace-nowrap shrink-0 transition-colors"
            >
              <CheckCircle2 className="w-3.5 h-3.5 shrink-0" />
              <span>{applyingTargets ? 'Menerapkan...' : 'Terapkan ke Target Siswa TKA'}</span>
            </button>
          )}
        </div>
      </div>

      {/* 4 KPI Summary Cards */}
      <div className="grid grid-cols-2 lg:grid-cols-4 gap-3">
        <button
          type="button"
          onClick={() => {
            setActiveCategory('gtk');
            setFilterSecondary('');
          }}
          className={`text-left bg-white border rounded-2xl p-4 transition-colors cursor-pointer ${
            activeCategory === 'gtk'
              ? 'border-teal-600 ring-1 ring-teal-600/20'
              : 'border-slate-200 hover:border-slate-300'
          }`}
        >
          <div className="flex items-center justify-between gap-2 text-slate-500 text-xs font-semibold">
            <span>Data GTK</span>
            <Users className="w-4 h-4 text-teal-700 shrink-0" />
          </div>
          <div className="font-mono tabular-nums text-2xl font-extrabold text-slate-900 mt-1">
            {gtkList.length}
          </div>
          <div className="text-[11px] text-slate-500 mt-1">
            Guru &amp; Tenaga Kependidikan ·{' '}
            {gtkList.filter((g) => g.jenisKelamin === 'L').length} L /{' '}
            {gtkList.filter((g) => g.jenisKelamin === 'P').length} P
          </div>
        </button>

        <button
          type="button"
          onClick={() => {
            setActiveCategory('siswa');
            setFilterSecondary('');
          }}
          className={`text-left bg-white border rounded-2xl p-4 transition-colors cursor-pointer ${
            activeCategory === 'siswa'
              ? 'border-teal-600 ring-1 ring-teal-600/20'
              : 'border-slate-200 hover:border-slate-300'
          }`}
        >
          <div className="flex items-center justify-between gap-2 text-slate-500 text-xs font-semibold">
            <span>Data Siswa</span>
            <GraduationCap className="w-4 h-4 text-indigo-700 shrink-0" />
          </div>
          <div className="font-mono tabular-nums text-2xl font-extrabold text-slate-900 mt-1">
            {siswaList.length}
          </div>
          <div className="text-[11px] text-slate-500 mt-1">
            Peserta Didik · {siswaList.filter((s) => s.jenisKelamin === 'L').length} L /{' '}
            {siswaList.filter((s) => s.jenisKelamin === 'P').length} P
          </div>
        </button>

        <button
          type="button"
          onClick={() => {
            setActiveCategory('rombel');
            setFilterSecondary('');
          }}
          className={`text-left bg-white border rounded-2xl p-4 transition-colors cursor-pointer ${
            activeCategory === 'rombel'
              ? 'border-teal-600 ring-1 ring-teal-600/20'
              : 'border-slate-200 hover:border-slate-300'
          }`}
        >
          <div className="flex items-center justify-between gap-2 text-slate-500 text-xs font-semibold">
            <span>Data Rombel</span>
            <Layers className="w-4 h-4 text-amber-700 shrink-0" />
          </div>
          <div className="font-mono tabular-nums text-2xl font-extrabold text-slate-900 mt-1">
            {rombelList.length}
          </div>
          <div className="text-[11px] text-slate-500 mt-1">
            Total daya tampung:{' '}
            <span className="font-mono tabular-nums font-semibold text-slate-700">
              {rombelList.reduce((acc, r) => acc + (r.jumlahSiswa || 0), 0)}
            </span>{' '}
            siswa
          </div>
        </button>

        <button
          type="button"
          onClick={() => {
            setActiveCategory('sarpras');
            setFilterSecondary('');
          }}
          className={`text-left bg-white border rounded-2xl p-4 transition-colors cursor-pointer ${
            activeCategory === 'sarpras'
              ? 'border-teal-600 ring-1 ring-teal-600/20'
              : 'border-slate-200 hover:border-slate-300'
          }`}
        >
          <div className="flex items-center justify-between gap-2 text-slate-500 text-xs font-semibold">
            <span>Data Sarpras</span>
            <Building2 className="w-4 h-4 text-emerald-700 shrink-0" />
          </div>
          <div className="font-mono tabular-nums text-2xl font-extrabold text-slate-900 mt-1">
            {sarprasList.length}
          </div>
          <div className="text-[11px] text-slate-500 mt-1">
            {sarprasList.filter((s) => s.kategori === 'Prasarana').length} Prasarana ·{' '}
            {sarprasList.filter((s) => s.kategori === 'Sarana').length} Sarana
          </div>
        </button>
      </div>

      {/* Kunci API & Aplikasi Windows (.EXE) Builder */}
      <div className="bg-white border border-slate-200 rounded-2xl p-4 sm:p-5 space-y-4">
        <div className="flex flex-col lg:flex-row lg:items-center justify-between gap-3 border-b border-slate-200 pb-3">
          <div className="flex items-start gap-2.5">
            <div className="w-9 h-9 rounded-xl bg-teal-50 border border-teal-200 text-teal-800 grid place-items-center shrink-0">
              <KeyRound className="w-4 h-4" />
            </div>
            <div>
              <h3 className="text-sm font-extrabold text-slate-900">
                Kunci API &amp; Aplikasi Windows (.EXE) Bridge Dapodik ({activeUnit})
              </h3>
              <p className="text-xs text-slate-500 mt-0.5">
                Buat Kunci API aman untuk menghubungkan <strong>Token Web Service Dapodik</strong> di komputer lokal Windows (<code>http://localhost:5774</code>) ke Portal TKA.
              </p>
            </div>
          </div>

          <div className="flex flex-wrap items-center gap-2 shrink-0">
            <button
              type="button"
              onClick={() => {
                downloadDapodikExeBuilder(portalOriginForExe, activeUnit, buildRuntimeExePrefill());
                if (onLog) {
                  void onLog(activeUnit, 'Unduh Pembuat EXE Dapodik', `Buat_PortalTKA_DapodikSync_EXE.bat (${activeUnit})`);
                }
                onToast('Buat_PortalTKA_DapodikSync_EXE.bat diunduh. Klik 2x di Windows untuk membuat PortalTKA_DapodikSync.exe.');
              }}
              className="inline-flex items-center gap-1.5 px-3.5 py-2 rounded-xl bg-slate-900 hover:bg-slate-800 text-white text-xs font-bold cursor-pointer whitespace-nowrap"
            >
              <Laptop className="w-3.5 h-3.5 shrink-0" />
              <span>Unduh Pembuat .EXE (.bat)</span>
            </button>
            <button
              type="button"
              onClick={() => {
                downloadDapodikCSharpSource(portalOriginForExe, activeUnit, buildRuntimeExePrefill());
                onToast('Kode sumber PortalTKA_DapodikSync.cs berhasil diunduh.');
              }}
              className="inline-flex items-center gap-1.5 px-3 py-2 rounded-xl border border-slate-300 bg-white hover:bg-slate-50 text-slate-800 text-xs font-bold cursor-pointer whitespace-nowrap"
            >
              <Download className="w-3.5 h-3.5 shrink-0" />
              <span>Kode C# (.cs)</span>
            </button>
            <button
              type="button"
              onClick={async () => {
                const cmd =
                  'powershell -NoProfile -ExecutionPolicy Bypass -Command "$d=Join-Path ([Environment]::GetFolderPath(\'Desktop\')) \'PortalTKA_Dapodik\'; New-Item -ItemType Directory -Force -Path $d|Out-Null; $dl=(New-Object -ComObject Shell.Application).NameSpace(\'shell:Downloads\').Self.Path; if(-not $dl -or -not (Test-Path $dl)){$dl=Join-Path $env:USERPROFILE \'Downloads\'}; $f=Get-ChildItem -Path $dl -Filter \'PortalTKA_DapodikSync*.cs\' -ErrorAction SilentlyContinue | Sort-Object LastWriteTime -Descending | Select-Object -First 1; if(-not $f){Write-Host \'Unduh file Kode C# (.cs) terlebih dahulu ke folder Downloads!\'; Read-Host \'Tekan Enter\'; exit 1}; $c=@((Join-Path $env:WINDIR \'Microsoft.NET\\Framework64\\v4.0.30319\\csc.exe\'),(Join-Path $env:WINDIR \'Microsoft.NET\\Framework\\v4.0.30319\\csc.exe\')) | Where-Object {Test-Path $_} | Select-Object -First 1; if(-not $c){Write-Host \'.NET Framework 4.x csc.exe tidak ditemukan.\'; Read-Host \'Tekan Enter\'; exit 1}; $exe=Join-Path $d \'PortalTKA_DapodikSync.exe\'; taskkill /F /IM PortalTKA_DapodikSync.exe 2>$null; & $c /nologo /utf8output /target:winexe /optimize+ (\'/out:\'+$exe) /r:System.Windows.Forms.dll /r:System.Drawing.dll /r:System.Web.Extensions.dll /r:System.Security.dll $f.FullName; if(Test-Path $exe){Start-Process $exe}else{Read-Host \'Kompilasi gagal, tekan Enter\'}"';
                const ok = await copyTextUniversal(cmd);
                onToast(
                  ok
                    ? 'Perintah kompilasi disalin. Unduh "Kode C# (.cs)" lalu tempel di CMD/Win+R Windows.'
                    : 'Gagal menyalin perintah.',
                  !ok
                );
              }}
              className="inline-flex items-center gap-1.5 px-3 py-2 rounded-xl border border-indigo-200 bg-indigo-50 hover:bg-indigo-100 text-indigo-900 text-xs font-bold cursor-pointer whitespace-nowrap"
            >
              <Copy className="w-3.5 h-3.5 shrink-0" />
              <span>Perintah .cs → .EXE</span>
            </button>
          </div>
        </div>

        <div className="grid grid-cols-1 lg:grid-cols-2 gap-3">
          <div className="rounded-xl border border-slate-200 bg-slate-50/70 p-3.5 space-y-2.5">
            <div className="text-xs font-extrabold text-slate-800">
              1. Buat Kunci API Baru di Portal (Tersimpan sebagai Hash SHA-256)
            </div>
            <div className="flex flex-wrap items-center gap-2">
              <input
                type="text"
                maxLength={80}
                value={apiKeyLabel}
                onChange={(e) => setApiKeyLabel(e.target.value)}
                placeholder="Label perangkat (cth: PC Server Dapodik SMKS)"
                className="flex-1 min-w-[200px] px-3 py-2 rounded-xl border border-slate-300 text-xs bg-white focus:border-teal-600"
              />
              <button
                type="button"
                disabled={creatingKey || !unitAllowed}
                onClick={() => void handleCreateApiKey()}
                className="inline-flex items-center gap-1.5 px-3.5 py-2 rounded-xl bg-teal-700 hover:bg-teal-800 text-white text-xs font-bold cursor-pointer whitespace-nowrap disabled:opacity-50"
              >
                <KeyRound className="w-3.5 h-3.5 shrink-0" />
                <span>{creatingKey ? 'Membuat...' : 'Buat Kunci API Baru'}</span>
              </button>
            </div>
            <div className="flex flex-wrap items-center gap-2 pt-1">
              <input
                type="text"
                value={pasteRawKey}
                onChange={(e) => setPasteRawKey(e.target.value)}
                placeholder="Atau tempel Kunci API yang dibuat dari aplikasi .EXE (tka_dpk_...)"
                className="flex-1 min-w-[200px] px-3 py-1.5 rounded-xl border border-slate-300 text-xs font-mono bg-white focus:border-teal-600"
              />
              <button
                type="button"
                disabled={registeringPastedKey || !unitAllowed || pasteRawKey.trim().length < 12}
                onClick={() => void handleRegisterPastedKey()}
                className="px-3 py-1.5 rounded-xl border border-slate-300 bg-white hover:bg-slate-100 text-slate-800 text-xs font-bold cursor-pointer whitespace-nowrap disabled:opacity-45"
              >
                {registeringPastedKey ? 'Mendaftarkan...' : 'Daftarkan Kunci EXE'}
              </button>
            </div>
          </div>

          <div className="rounded-xl border border-indigo-200 bg-indigo-50/50 p-3.5 space-y-2 text-xs text-slate-700 leading-relaxed">
            <div className="font-extrabold text-indigo-950 flex items-center gap-1.5">
              <ShieldCheck className="w-4 h-4 text-indigo-700 shrink-0" />
              <span>Langkah Cepat Koneksi Langsung Server Cloud via .EXE</span>
            </div>
            <ol className="list-decimal pl-4 space-y-1 text-[11px] text-slate-700">
              <li>
                Klik <strong>Unduh Pembuat .EXE (.bat)</strong>, lalu jalankan di komputer Windows server Dapodik (jika muncul Windows SmartScreen, klik <em>More info → Run anyway</em>). Alternatif bila <code>.bat</code> diblokir: unduh <strong>Kode C# (.cs)</strong> lalu salin &amp; jalankan <strong>Perintah .cs → .EXE</strong> di CMD.
              </li>
              <li>
                Buat Kunci API di atas (atau di dalam EXE lalu daftarkan di sini) dan salin ke kolom <em>Kunci API Portal TKA</em> pada EXE.
              </li>
              <li>
                Di EXE, isi <strong>URL Dapodik Lokal</strong> (<code>http://localhost:5774</code>), <strong>NPSN</strong>, dan <strong>Token Web Service Dapodik</strong>, lalu klik <strong>Hubungkan Server Cloud (Auto)</strong> — otomatis terhubung ke portal cloud tanpa buka port router atau diblokir browser.
              </li>
            </ol>
          </div>
        </div>

        {freshGeneratedKey && (
          <div className="rounded-xl border border-emerald-300 bg-emerald-50 p-3.5 space-y-2">
            <div className="flex flex-wrap items-center justify-between gap-2">
              <div className="text-xs font-extrabold text-emerald-950">
                Kunci API Baru Siap Dipakai ({freshGeneratedKey.label}) — Salin &amp; Tempel ke Aplikasi .EXE
              </div>
              <button
                type="button"
                onClick={() => setFreshGeneratedKey(null)}
                className="text-[11px] font-bold text-emerald-800 hover:underline cursor-pointer"
              >
                Tutup Pemberitahuan
              </button>
            </div>
            <div className="flex flex-wrap items-center gap-2">
              <code className="flex-1 min-w-[220px] px-3 py-2 rounded-lg bg-white border border-emerald-200 text-xs font-mono text-slate-900 select-all break-all">
                {freshGeneratedKey.rawKey}
              </code>
              <button
                type="button"
                onClick={async () => {
                  const ok = await copyTextUniversal(freshGeneratedKey.rawKey);
                  onToast(ok ? 'Kunci API disalin ke clipboard.' : 'Gagal menyalin Kunci API.', !ok);
                }}
                className="inline-flex items-center gap-1.5 px-3.5 py-2 rounded-lg bg-emerald-700 hover:bg-emerald-800 text-white text-xs font-bold cursor-pointer whitespace-nowrap"
              >
                <Copy className="w-3.5 h-3.5 shrink-0" />
                <span>Salin Kunci API</span>
              </button>
            </div>
            <p className="text-[11px] text-emerald-900">
              Demi keamanan, kunci mentah ini tidak disimpan di database (hanya hash SHA-256 yang tercatat di Firestore).
            </p>
          </div>
        )}

        {apiKeys.length > 0 && (
          <div className="overflow-x-auto border border-slate-200 rounded-xl">
            <table className="w-full text-left border-collapse text-xs">
              <thead>
                <tr className="bg-slate-50 border-b border-slate-200 text-slate-600 font-bold">
                  <th className="py-2 px-3">Label Perangkat</th>
                  <th className="py-2 px-3">Prefix Kunci</th>
                  <th className="py-2 px-3">Pemakaian Terakhir</th>
                  <th className="py-2 px-3">Status</th>
                  {unitDeleteAllowed && <th className="py-2 px-3 text-right">Hapus</th>}
                </tr>
              </thead>
              <tbody className="divide-y divide-slate-100">
                {apiKeys.map((k) => (
                  <tr key={k.id} className="hover:bg-slate-50/70">
                    <td className="py-2 px-3 font-bold text-slate-900">{k.label}</td>
                    <td className="py-2 px-3 font-mono tabular-nums text-slate-700">{k.keyPrefix}</td>
                    <td className="py-2 px-3 text-slate-600">
                      {k.lastUsedAt ? formatSyncTime(k.lastUsedAt) : 'Belum dipakai'}
                    </td>
                    <td className="py-2 px-3">
                      <button
                        type="button"
                        disabled={!unitAllowed}
                        onClick={() => void handleToggleApiKeyActive(k)}
                        className={`px-2.5 py-1 rounded-md text-[11px] font-bold border cursor-pointer ${
                          k.active
                            ? 'bg-emerald-50 text-emerald-800 border-emerald-200'
                            : 'bg-red-50 text-red-800 border-red-200'
                        }`}
                      >
                        {k.active ? 'AKTIF' : 'NONAKTIF'}
                      </button>
                    </td>
                    {unitDeleteAllowed && (
                      <td className="py-2 px-3 text-right">
                        <button
                          type="button"
                          onClick={() => handleDeleteApiKey(k)}
                          aria-label={`Hapus kunci ${k.label}`}
                          className="p-1.5 rounded-lg text-slate-400 hover:text-red-700 hover:bg-red-50 cursor-pointer"
                        >
                          <Trash2 className="w-3.5 h-3.5" />
                        </button>
                      </td>
                    )}
                  </tr>
                ))}
              </tbody>
            </table>
          </div>
        )}
      </div>

      {/* Sync Source Configuration Panel */}
      <div className="bg-white border border-slate-200 rounded-2xl p-4 sm:p-5 space-y-4">
        <div className="flex flex-col sm:flex-row sm:items-center justify-between gap-3 border-b border-slate-200 pb-3">
          <div>
            <h3 className="text-sm font-extrabold text-slate-900">
              Sumber Pengambilan Data Dapodik ({activeUnit})
            </h3>
            <p className="text-xs text-slate-500 mt-0.5">
              Pilih koneksi langsung ke Server Cloud via .EXE (direkomendasikan), Bridge EXE lokal, WebService API publik, atau impor file Excel/JSON.
            </p>
          </div>
          <div className="inline-flex flex-wrap items-center gap-1 p-1 bg-slate-100 border border-slate-200 rounded-xl shrink-0">
            <button
              type="button"
              onClick={() => setSyncMode('cloud_exe')}
              className={`inline-flex items-center gap-1.5 px-3 py-1.5 rounded-lg text-xs font-bold cursor-pointer whitespace-nowrap transition-colors ${
                syncMode === 'cloud_exe'
                  ? 'bg-white text-slate-900 shadow-sm'
                  : 'text-slate-600 hover:text-slate-900'
              }`}
            >
              <Cloud className="w-3.5 h-3.5 shrink-0 text-teal-700" />
              <span>Koneksi Server Cloud</span>
            </button>
            <button
              type="button"
              onClick={() => setSyncMode('exe_bridge')}
              className={`inline-flex items-center gap-1.5 px-3 py-1.5 rounded-lg text-xs font-bold cursor-pointer whitespace-nowrap transition-colors ${
                syncMode === 'exe_bridge'
                  ? 'bg-white text-slate-900 shadow-sm'
                  : 'text-slate-600 hover:text-slate-900'
              }`}
            >
              <Laptop className="w-3.5 h-3.5 shrink-0" />
              <span>Bridge EXE Lokal</span>
            </button>
            <button
              type="button"
              onClick={() => setSyncMode('webservice')}
              className={`inline-flex items-center gap-1.5 px-3 py-1.5 rounded-lg text-xs font-bold cursor-pointer whitespace-nowrap transition-colors ${
                syncMode === 'webservice'
                  ? 'bg-white text-slate-900 shadow-sm'
                  : 'text-slate-600 hover:text-slate-900'
              }`}
            >
              <Link2 className="w-3.5 h-3.5 shrink-0" />
              <span>WebService API</span>
            </button>
            <button
              type="button"
              onClick={() => setSyncMode('file')}
              className={`inline-flex items-center gap-1.5 px-3 py-1.5 rounded-lg text-xs font-bold cursor-pointer whitespace-nowrap transition-colors ${
                syncMode === 'file'
                  ? 'bg-white text-slate-900 shadow-sm'
                  : 'text-slate-600 hover:text-slate-900'
              }`}
            >
              <FileSpreadsheet className="w-3.5 h-3.5 shrink-0" />
              <span>Impor File Dapodik</span>
            </button>
          </div>
        </div>

        {syncMode === 'cloud_exe' ? (
          <div className="space-y-4">
            {isDevPreviewHost && (
              <div className="rounded-xl border border-amber-300 bg-amber-50 p-3.5 flex flex-col sm:flex-row sm:items-center justify-between gap-3">
                <div className="text-xs text-amber-950 leading-relaxed">
                  <div className="font-extrabold">
                    Anda sedang membuka URL Pratinjau Developer (ais-dev)
                  </div>
                  <p className="text-[11px] text-amber-900 mt-0.5">
                    Aplikasi Windows (.EXE) di komputer sekolah terhubung ke{' '}
                    <strong>Server Cloud Publik (Shared URL)</strong> agar tidak tertahan login pratinjau. Buka portal via URL publik berikut agar terhubung langsung dengan .EXE:
                  </p>
                </div>
                <a
                  href={getLatestSharedOrigin()}
                  target="_blank"
                  rel="noopener noreferrer"
                  className="inline-flex items-center gap-1.5 px-3.5 py-2 rounded-xl bg-amber-700 hover:bg-amber-800 text-white text-xs font-bold whitespace-nowrap shrink-0"
                >
                  <ExternalLink className="w-3.5 h-3.5 shrink-0" />
                  <span>Buka Server Cloud Publik</span>
                </a>
              </div>
            )}

            {/* Quick Connect Box for Dapodik WebService Key */}
            <div className="rounded-xl border border-teal-200 bg-teal-50/40 p-3.5 space-y-3">
              <div className="flex flex-col sm:flex-row sm:items-center justify-between gap-2">
                <div>
                  <div className="text-xs font-extrabold text-teal-950 flex items-center gap-1.5">
                    <KeyRound className="w-3.5 h-3.5 text-teal-700 shrink-0" />
                    <span>Koneksi Cepat via Web Key WebService Dapodik ({activeUnit})</span>
                  </div>
                  <p className="text-[11px] text-slate-600 mt-0.5">
                    Tempel Web Key dari menu <em>Pengaturan &gt; WebService</em> di Dapodik. Sistem akan menyiapkan Kunci API + Pembuat <code>.EXE</code> siap-konek otomatis ke Cloud.
                  </p>
                </div>
                <button
                  type="button"
                  disabled={!unitAllowed}
                  onClick={() => setConfigModalOpen(true)}
                  className="inline-flex items-center gap-1 px-2.5 py-1.5 rounded-lg border border-teal-300 bg-white hover:bg-teal-50 text-teal-900 text-[11px] font-bold cursor-pointer whitespace-nowrap shrink-0 disabled:opacity-45"
                >
                  <Lock className="w-3 h-3 shrink-0" />
                  <span>Simpan Terenkripsi di Firestore</span>
                </button>
              </div>

              <div className="grid grid-cols-1 md:grid-cols-12 gap-2.5 items-end">
                <div className="md:col-span-4">
                  <label className="block text-[11px] font-bold text-slate-700 mb-1">
                    Web Key / Token WebService Dapodik
                  </label>
                  <div className="relative flex items-center">
                    <input
                      type={showToken ? 'text' : 'password'}
                      value={wsTokenInput}
                      onChange={(e) => {
                        const val = e.target.value;
                        setWsTokenInput(val);
                        safeSetSessionStorage(`tka_dapodik_tok_${activeUnit}`, val);
                      }}
                      placeholder="Contoh: 15 karakter token WebService Dapodik"
                      className="w-full pl-3 pr-9 py-2 rounded-xl border border-slate-300 bg-white text-xs font-mono focus:border-teal-600"
                    />
                    <button
                      type="button"
                      onClick={() => setShowToken((v) => !v)}
                      aria-label={showToken ? 'Sembunyikan Web Key' : 'Tampilkan Web Key'}
                      className="absolute right-2 p-1 text-slate-500 hover:text-slate-800 cursor-pointer"
                    >
                      {showToken ? <EyeOff className="w-3.5 h-3.5" /> : <Eye className="w-3.5 h-3.5" />}
                    </button>
                  </div>
                </div>

                <div className="md:col-span-5">
                  <label className="block text-[11px] font-bold text-slate-700 mb-1">
                    URL Dapodik (Lokal PC atau Tunnel HTTPS Publik)
                  </label>
                  <input
                    type="url"
                    value={wsUrlInput}
                    onChange={(e) => setWsUrlInput(e.target.value)}
                    placeholder="http://localhost:5774"
                    className="w-full px-3 py-2 rounded-xl border border-slate-300 bg-white text-xs font-mono focus:border-teal-600"
                  />
                </div>

                <div className="md:col-span-3">
                  <label className="block text-[11px] font-bold text-slate-700 mb-1">
                    NPSN Sekolah (8 Digit)
                  </label>
                  <input
                    type="text"
                    maxLength={8}
                    value={npsnInput}
                    onChange={(e) => setNpsnInput(e.target.value.replace(/\D/g, '').slice(0, 8))}
                    placeholder="4040xxxx"
                    className="w-full px-3 py-2 rounded-xl border border-slate-300 bg-white text-xs font-mono tabular-nums focus:border-teal-600"
                  />
                </div>
              </div>

              <div className="flex flex-wrap items-center gap-2">
                <button
                  type="button"
                  disabled={preparingCloudExe || !unitAllowed || wsTokenInput.trim().length < 4}
                  onClick={() => void handlePrepareAndDownloadCloudExe()}
                  className="inline-flex items-center gap-1.5 px-3.5 py-2 rounded-xl bg-slate-900 hover:bg-slate-800 text-white text-xs font-bold cursor-pointer whitespace-nowrap disabled:opacity-45"
                >
                  <Laptop className="w-3.5 h-3.5 shrink-0" />
                  <span>
                    {preparingCloudExe
                      ? 'Menyiapkan...'
                      : 'Siapkan Kunci & Unduh .EXE Siap Konek Cloud'}
                  </span>
                </button>

                {isPublicDapodikUrl && (
                  <button
                    type="button"
                    disabled={syncingWs || !unitAllowed || wsTokenInput.trim().length < 4 || npsnInput.trim().length !== 8}
                    onClick={() => void handleSyncWebService()}
                    className="inline-flex items-center gap-1.5 px-3.5 py-2 rounded-xl bg-teal-700 hover:bg-teal-800 text-white text-xs font-bold cursor-pointer whitespace-nowrap disabled:opacity-45"
                  >
                    <Cloud className="w-3.5 h-3.5 shrink-0" />
                    <span>{syncingWs ? 'Menarik Data...' : 'Tarik Langsung via Server Cloud'}</span>
                  </button>
                )}

                <span className="text-[11px] text-slate-600">
                  {isPublicDapodikUrl
                    ? 'URL publik terdeteksi: dapat ditarik langsung oleh Server Cloud tanpa perlu membuka .EXE.'
                    : 'Dapodik lokal tidak bisa diakses internet langsung—gunakan tombol "Unduh .EXE Siap Konek Cloud" di PC Dapodik Windows.'}
                </span>
              </div>
            </div>

            <div className="grid grid-cols-1 lg:grid-cols-2 gap-3 items-end">
              <div>
                <label className="block text-xs font-bold text-slate-700 mb-1">
                  Pilih Kunci API Terdaftar ({activeUnit})
                </label>
                {activeCloudKeys.length > 0 ? (
                  <select
                    value={selectedCloudKeyId}
                    onChange={(e) => {
                      setSelectedCloudKeyId(e.target.value);
                      cloudAutoAttemptedRef.current = '';
                      if (cloudSession) {
                        void handleActivateCloudSession(e.target.value);
                      }
                    }}
                    className="w-full px-3 py-2 rounded-xl border border-slate-300 text-xs font-semibold bg-white focus:border-teal-600"
                  >
                    {activeCloudKeys.map((k) => (
                      <option key={k.id} value={k.id}>
                        {k.label} ({k.keyPrefix})
                      </option>
                    ))}
                  </select>
                ) : (
                  <div className="px-3 py-2 rounded-xl border border-amber-200 bg-amber-50 text-xs text-amber-900 flex items-center justify-between gap-2">
                    <span>Belum ada Kunci API aktif untuk {activeUnit}.</span>
                    <button
                      type="button"
                      disabled={creatingKey || !unitAllowed}
                      onClick={() => void handleCreateApiKey()}
                      className="px-2.5 py-1 rounded-lg bg-teal-700 hover:bg-teal-800 text-white text-[11px] font-bold cursor-pointer whitespace-nowrap disabled:opacity-50"
                    >
                      {creatingKey ? 'Membuat...' : 'Buat Kunci API'}
                    </button>
                  </div>
                )}
              </div>

              <div className="grid grid-cols-2 gap-2">
                <div>
                  <label className="block text-xs font-bold text-slate-700 mb-1">Semester ID</label>
                  <input
                    type="text"
                    maxLength={5}
                    value={semesterInput}
                    onChange={(e) => setSemesterInput(e.target.value.replace(/\D/g, '').slice(0, 5))}
                    placeholder="20261"
                    className="w-full px-3 py-2 rounded-xl border border-slate-300 text-xs font-mono tabular-nums focus:border-teal-600"
                  />
                </div>
                <div>
                  <label className="block text-xs font-bold text-slate-700 mb-1">Mode Simpan</label>
                  <select
                    value={syncWriteMode}
                    onChange={(e) => setSyncWriteMode(e.target.value as 'upsert' | 'replace')}
                    className="w-full px-2.5 py-2 rounded-xl border border-slate-300 text-xs font-semibold bg-white"
                  >
                    <option value="upsert">Perbarui / Tambah (Upsert)</option>
                    <option value="replace" disabled={!unitDeleteAllowed}>
                      Timpa Data Unit (Replace)
                    </option>
                  </select>
                </div>
              </div>
            </div>

            <div
              className={`rounded-xl border p-3.5 flex flex-col lg:flex-row lg:items-center justify-between gap-3 ${
                cloudSession?.connected
                  ? 'border-emerald-200 bg-emerald-50/70'
                  : cloudSession
                  ? 'border-indigo-200 bg-indigo-50/60'
                  : 'border-slate-200 bg-slate-50/80'
              }`}
            >
              <div className="space-y-1 min-w-0">
                <div className="text-xs font-extrabold text-slate-900 flex items-center gap-1.5">
                  {cloudSession?.connected ? (
                    <Cloud className="w-4 h-4 text-emerald-700 shrink-0" />
                  ) : (
                    <CloudOff className="w-4 h-4 text-slate-500 shrink-0" />
                  )}
                  <span>
                    {cloudSession?.connected
                      ? `Terhubung Langsung dengan PC Sekolah (${cloudSession.exeInfo?.machineName || 'Windows EXE'})`
                      : cloudSession
                      ? 'Saluran Server Cloud Aktif — Menunggu Sinyal .EXE PC Sekolah'
                      : 'Saluran Server Cloud Belum Diaktifkan'}
                  </span>
                </div>
                <div className="text-[11px] text-slate-600 flex flex-wrap items-center gap-x-2 gap-y-0.5">
                  {cloudSession ? (
                    <>
                      <span className="font-mono">Kunci {cloudSession.keyPrefix}</span>
                      <span aria-hidden="true">·</span>
                      <span>
                        {cloudSession.exeInfo?.npsn
                          ? `NPSN ${cloudSession.exeInfo.npsn}`
                          : 'NPSN belum terbaca'}
                      </span>
                      <span aria-hidden="true">·</span>
                      <span>
                        {cloudSession.connected
                          ? cloudSession.exeInfo?.dapoTokenConfigured
                            ? 'Token WebService Dapodik Siap'
                            : 'Token Dapodik belum diisi di EXE'
                          : 'Buka PortalTKA_DapodikSync.exe lalu klik "Hubungkan Server Cloud (Auto)"'}
                      </span>
                    </>
                  ) : (
                    <span>
                      Aktifkan saluran agar aplikasi .EXE di server Dapodik sekolah dapat mendorong data GTK, Siswa, Rombel, &amp; Sarpras via HTTPS.
                    </span>
                  )}
                </div>
              </div>

              <div className="flex flex-wrap items-center gap-2 shrink-0">
                {cloudSession ? (
                  <>
                    <button
                      type="button"
                      onClick={() => void handleCloseCloudSession()}
                      className="px-3 py-2 rounded-xl border border-slate-300 bg-white hover:bg-slate-50 text-slate-700 text-xs font-bold cursor-pointer whitespace-nowrap"
                    >
                      Putuskan Saluran
                    </button>
                    <button
                      type="button"
                      disabled={
                        requestingCloudSync ||
                        consumingCloudPush ||
                        !unitAllowed ||
                        !cloudSession.connected
                      }
                      onClick={() => void handleRequestCloudSync()}
                      className="inline-flex items-center gap-1.5 px-4 py-2 rounded-xl bg-teal-700 hover:bg-teal-800 text-white text-xs font-bold cursor-pointer whitespace-nowrap disabled:opacity-45"
                    >
                      <RefreshCw
                        className={`w-3.5 h-3.5 shrink-0 ${
                          requestingCloudSync || consumingCloudPush ? 'animate-spin' : ''
                        }`}
                      />
                      <span>
                        {consumingCloudPush
                          ? 'Menyimpan Data Cloud...'
                          : requestingCloudSync
                          ? 'Mengirim Perintah...'
                          : 'Tarik Data dari PC Sekolah via Cloud'}
                      </span>
                    </button>
                  </>
                ) : (
                  <button
                    type="button"
                    disabled={activatingCloud || !unitAllowed || !selectedCloudKeyId}
                    onClick={() => void handleActivateCloudSession()}
                    className="inline-flex items-center gap-1.5 px-4 py-2 rounded-xl bg-slate-900 hover:bg-slate-800 text-white text-xs font-bold cursor-pointer whitespace-nowrap disabled:opacity-45"
                  >
                    <Cloud className="w-3.5 h-3.5 shrink-0" />
                    <span>{activatingCloud ? 'Mengaktifkan...' : 'Aktifkan Saluran Cloud'}</span>
                  </button>
                )}
              </div>
            </div>

            <div className="flex flex-wrap items-center justify-between gap-3 pt-1">
              <div className="flex flex-wrap items-center gap-3 text-xs">
                {(
                  [
                    ['gtk', 'GTK'],
                    ['siswa', 'Siswa'],
                    ['rombel', 'Rombel'],
                    ['sarpras', 'Sarpras'],
                  ] as Array<[DapodikCategory, string]>
                ).map(([key, label]) => (
                  <label key={key} className="inline-flex items-center gap-1.5 cursor-pointer font-semibold text-slate-700">
                    <input
                      type="checkbox"
                      checked={selectedEntities[key]}
                      onChange={(e) =>
                        setSelectedEntities((prev) => ({ ...prev, [key]: e.target.checked }))
                      }
                      className="rounded border-slate-300 text-teal-700"
                    />
                    <span>{label}</span>
                  </label>
                ))}
              </div>
              <span className="text-[11px] text-slate-500">
                Data juga otomatis masuk ke Firestore saat operator menekan{' '}
                <strong>Kirim Langsung ke Server Cloud</strong> di .EXE.
              </span>
            </div>

            {cloudResult && (
              <div
                className={`rounded-xl px-3.5 py-2.5 text-xs border ${
                  cloudResult.ok
                    ? 'bg-emerald-50 border-emerald-200 text-emerald-900'
                    : 'bg-red-50 border-red-200 text-red-900'
                }`}
              >
                {cloudResult.msg}
              </div>
            )}
          </div>
        ) : syncMode === 'exe_bridge' ? (
          <div className="space-y-4">
            <div className="grid grid-cols-1 lg:grid-cols-2 gap-3 items-end">
              <div>
                <label className="block text-xs font-bold text-slate-700 mb-1">
                  Kunci API Bridge EXE (<code>X-TKA-API-Key</code>)
                </label>
                <div className="relative flex items-center">
                  <input
                    type={showBridgeKey ? 'text' : 'password'}
                    value={bridgeApiKeyInput}
                    onChange={(e) => {
                      const val = e.target.value;
                      setBridgeApiKeyInput(val);
                      safeSetSessionStorage(`tka_dapodik_apikey_${activeUnit}`, val);
                    }}
                    placeholder="Tempel Kunci API (tka_dpk_...) yang sama dengan aplikasi EXE"
                    className="w-full pl-3 pr-10 py-2 rounded-xl border border-slate-300 text-xs font-mono focus:border-teal-600"
                  />
                  <button
                    type="button"
                    onClick={() => setShowBridgeKey((v) => !v)}
                    aria-label={showBridgeKey ? 'Sembunyikan kunci' : 'Tampilkan kunci'}
                    className="absolute right-2 p-1 text-slate-500 hover:text-slate-800 cursor-pointer"
                  >
                    {showBridgeKey ? <EyeOff className="w-4 h-4" /> : <Eye className="w-4 h-4" />}
                  </button>
                </div>
              </div>

              <div className="grid grid-cols-2 gap-2">
                <div>
                  <label className="block text-xs font-bold text-slate-700 mb-1">Semester ID</label>
                  <input
                    type="text"
                    maxLength={5}
                    value={semesterInput}
                    onChange={(e) => setSemesterInput(e.target.value.replace(/\D/g, '').slice(0, 5))}
                    placeholder="20261"
                    className="w-full px-3 py-2 rounded-xl border border-slate-300 text-xs font-mono tabular-nums focus:border-teal-600"
                  />
                </div>
                <div>
                  <label className="block text-xs font-bold text-slate-700 mb-1">Mode Simpan</label>
                  <select
                    value={syncWriteMode}
                    onChange={(e) => setSyncWriteMode(e.target.value as 'upsert' | 'replace')}
                    className="w-full px-2.5 py-2 rounded-xl border border-slate-300 text-xs font-semibold bg-white"
                  >
                    <option value="upsert">Perbarui / Tambah (Upsert)</option>
                    <option value="replace" disabled={!unitDeleteAllowed}>
                      Timpa Data Unit (Replace)
                    </option>
                  </select>
                </div>
              </div>
            </div>

            <div className="flex flex-wrap items-center justify-between gap-3 pt-1">
              <div className="flex flex-wrap items-center gap-3 text-xs">
                {(
                  [
                    ['gtk', 'GTK'],
                    ['siswa', 'Siswa'],
                    ['rombel', 'Rombel'],
                    ['sarpras', 'Sarpras'],
                  ] as Array<[DapodikCategory, string]>
                ).map(([key, label]) => (
                  <label key={key} className="inline-flex items-center gap-1.5 cursor-pointer font-semibold text-slate-700">
                    <input
                      type="checkbox"
                      checked={selectedEntities[key]}
                      onChange={(e) =>
                        setSelectedEntities((prev) => ({ ...prev, [key]: e.target.checked }))
                      }
                      className="rounded border-slate-300 text-teal-700"
                    />
                    <span>{label}</span>
                  </label>
                ))}
              </div>

              <div className="flex flex-wrap items-center gap-2 shrink-0">
                <button
                  type="button"
                  disabled={testingBridge || syncingBridge || !unitAllowed}
                  onClick={() => void handleTestBridge()}
                  className="px-3.5 py-2 rounded-xl border border-indigo-200 bg-indigo-50 hover:bg-indigo-100 text-indigo-900 text-xs font-bold cursor-pointer whitespace-nowrap disabled:opacity-50"
                >
                  {testingBridge ? 'Memeriksa...' : 'Cek Bridge (.EXE)'}
                </button>
                <button
                  type="button"
                  disabled={syncingBridge || testingBridge || !unitAllowed}
                  onClick={() => void handleSyncViaBridge()}
                  className="inline-flex items-center gap-1.5 px-4 py-2 rounded-xl bg-teal-700 hover:bg-teal-800 text-white text-xs font-bold cursor-pointer whitespace-nowrap disabled:opacity-50"
                >
                  <RefreshCw className={`w-3.5 h-3.5 shrink-0 ${syncingBridge ? 'animate-spin' : ''}`} />
                  <span>{syncingBridge ? 'Menarik via EXE...' : 'Tarik & Sinkron via EXE'}</span>
                </button>
              </div>
            </div>

            {bridgeResult && (
              <div
                className={`rounded-xl px-3.5 py-2.5 text-xs border ${
                  bridgeResult.ok
                    ? 'bg-emerald-50 border-emerald-200 text-emerald-900'
                    : 'bg-red-50 border-red-200 text-red-900'
                }`}
              >
                {bridgeResult.msg}
              </div>
            )}
          </div>
        ) : syncMode === 'webservice' ? (
          <div className="space-y-4">
            <div className="rounded-xl border border-slate-200 bg-slate-50/80 p-3.5 flex flex-col lg:flex-row lg:items-center justify-between gap-3">
              <div className="min-w-0">
                <div className="text-xs font-extrabold text-slate-900 flex items-center gap-1.5">
                  <Lock className="w-3.5 h-3.5 text-teal-700 shrink-0" />
                  <span>
                    {secretDoc
                      ? 'Kredensial Terenkripsi Tersimpan di Firestore (AES-256-GCM)'
                      : 'Belum Ada Kredensial Web Service Terenkripsi'}
                  </span>
                </div>
                <div className="text-[11px] text-slate-600 mt-0.5 flex flex-wrap items-center gap-x-1.5 gap-y-0.5">
                  {secretDoc ? (
                    <>
                      <span className="font-mono">{secretDoc.urlHint || 'URL terenkripsi'}</span>
                      <span aria-hidden="true">·</span>
                      <span className="font-mono">Token {secretDoc.tokenPrefix || '••••'}</span>
                      <span aria-hidden="true">·</span>
                      <span>
                        {wsTokenInput && wsUrlInput && !wsUrlInput.includes('***')
                          ? 'Terbuka di sesi aktif'
                          : 'Masukkan sandi enkripsi untuk membuka'}
                      </span>
                    </>
                  ) : (
                    <span>
                      Simpan Web Service URL &amp; API Token secara terenkripsi di Firestore agar mudah dipakai lintas perangkat staf.
                    </span>
                  )}
                </div>
              </div>

              <div className="flex flex-wrap items-center gap-2 shrink-0">
                {secretDoc && (!wsTokenInput || !wsUrlInput || wsUrlInput.includes('***')) && (
                  <>
                    <input
                      type="password"
                      value={quickUnlockPass}
                      onChange={(e) => setQuickUnlockPass(e.target.value)}
                      placeholder="Sandi enkripsi..."
                      className="w-40 px-3 py-1.5 rounded-xl border border-slate-300 bg-white text-xs focus:border-teal-600"
                    />
                    <button
                      type="button"
                      disabled={unlockingSecret || !quickUnlockPass}
                      onClick={() => void handleQuickUnlockSecret()}
                      className="inline-flex items-center gap-1.5 px-3 py-1.5 rounded-xl bg-slate-900 hover:bg-slate-800 text-white text-xs font-bold cursor-pointer whitespace-nowrap disabled:opacity-45"
                    >
                      <Unlock className="w-3.5 h-3.5 shrink-0" />
                      <span>{unlockingSecret ? 'Membuka...' : 'Buka Kredensial'}</span>
                    </button>
                  </>
                )}
                <button
                  type="button"
                  disabled={!unitAllowed}
                  onClick={() => setConfigModalOpen(true)}
                  className="inline-flex items-center gap-1.5 px-3 py-1.5 rounded-xl border border-teal-300 bg-teal-50 hover:bg-teal-100 text-teal-900 text-xs font-bold cursor-pointer whitespace-nowrap disabled:opacity-45"
                >
                  <Settings2 className="w-3.5 h-3.5 shrink-0" />
                  <span>{secretDoc ? 'Kelola di Modal' : 'Atur & Enkripsi Kredensial'}</span>
                </button>
              </div>
            </div>

            <div className="grid grid-cols-1 md:grid-cols-2 lg:grid-cols-4 gap-3">
              <div className="lg:col-span-2">
                <label className="block text-xs font-bold text-slate-700 mb-1">
                  URL Server WebService Dapodik
                </label>
                <input
                  type="url"
                  value={wsUrlInput}
                  onChange={(e) => setWsUrlInput(e.target.value)}
                  placeholder="https://dapodik-smks.sekolah.sch.id"
                  className="w-full px-3 py-2 rounded-xl border border-slate-300 text-xs font-mono focus:border-teal-600"
                />
              </div>

              <div>
                <label className="block text-xs font-bold text-slate-700 mb-1">NPSN (8 Digit)</label>
                <input
                  type="text"
                  maxLength={8}
                  value={npsnInput}
                  onChange={(e) => setNpsnInput(e.target.value.replace(/\D/g, '').slice(0, 8))}
                  placeholder="4040xxxx"
                  className="w-full px-3 py-2 rounded-xl border border-slate-300 text-xs font-mono tabular-nums focus:border-teal-600"
                />
              </div>

              <div>
                <label className="block text-xs font-bold text-slate-700 mb-1">Semester ID</label>
                <input
                  type="text"
                  maxLength={5}
                  value={semesterInput}
                  onChange={(e) => setSemesterInput(e.target.value.replace(/\D/g, '').slice(0, 5))}
                  placeholder="20261"
                  className="w-full px-3 py-2 rounded-xl border border-slate-300 text-xs font-mono tabular-nums focus:border-teal-600"
                />
              </div>
            </div>

            <div className="grid grid-cols-1 lg:grid-cols-2 gap-3 items-end">
              <div>
                <label className="block text-xs font-bold text-slate-700 mb-1">
                  Token WebService Dapodik (Bearer Token)
                </label>
                <div className="relative flex items-center">
                  <input
                    type={showToken ? 'text' : 'password'}
                    value={wsTokenInput}
                    onChange={(e) => {
                      const val = e.target.value;
                      setWsTokenInput(val);
                      safeSetSessionStorage(`tka_dapodik_tok_${activeUnit}`, val);
                    }}
                    placeholder="Masukkan token dari menu Pengaturan > WebService Dapodik"
                    className="w-full pl-3 pr-10 py-2 rounded-xl border border-slate-300 text-xs font-mono focus:border-teal-600"
                  />
                  <button
                    type="button"
                    onClick={() => setShowToken((v) => !v)}
                    aria-label={showToken ? 'Sembunyikan token' : 'Tampilkan token'}
                    className="absolute right-2 p-1 text-slate-500 hover:text-slate-800 cursor-pointer"
                  >
                    {showToken ? <EyeOff className="w-4 h-4" /> : <Eye className="w-4 h-4" />}
                  </button>
                </div>
              </div>

              <div className="flex flex-wrap items-center gap-3">
                <div className="flex flex-wrap items-center gap-2.5 text-xs">
                  {(
                    [
                      ['gtk', 'GTK'],
                      ['siswa', 'Siswa'],
                      ['rombel', 'Rombel'],
                      ['sarpras', 'Sarpras'],
                    ] as Array<[DapodikCategory, string]>
                  ).map(([key, label]) => (
                    <label key={key} className="inline-flex items-center gap-1.5 cursor-pointer font-semibold text-slate-700">
                      <input
                        type="checkbox"
                        checked={selectedEntities[key]}
                        onChange={(e) =>
                          setSelectedEntities((prev) => ({ ...prev, [key]: e.target.checked }))
                        }
                        className="rounded border-slate-300 text-teal-700"
                      />
                      <span>{label}</span>
                    </label>
                  ))}
                </div>

                <select
                  value={syncWriteMode}
                  onChange={(e) => setSyncWriteMode(e.target.value as 'upsert' | 'replace')}
                  aria-label="Mode penyimpanan sinkronisasi"
                  className="px-2.5 py-2 rounded-xl border border-slate-300 text-xs font-semibold bg-white"
                >
                  <option value="upsert">Perbarui / Tambah (Upsert)</option>
                  <option value="replace" disabled={!unitDeleteAllowed}>
                    Timpa Semua Data Unit (Replace)
                  </option>
                </select>
              </div>
            </div>

            <div className="flex flex-wrap items-center justify-between gap-3 pt-1">
              <p className="text-[11px] text-slate-500 max-w-2xl">
                Gunakan tombol <strong>Atur Kredensial API</strong> untuk menyimpan URL &amp; Token secara terenkripsi (AES-256-GCM) ke Firestore. Jika server Dapodik berada di jaringan LAN sekolah (127.0.0.1 / 192.168.x.x), gunakan tab <strong>Bridge EXE Lokal</strong>, Cloudflare Tunnel, atau <strong>Impor File Dapodik</strong>.
              </p>

              <div className="flex flex-wrap items-center gap-2 shrink-0">
                <button
                  type="button"
                  disabled={savingCfg || !unitAllowed}
                  onClick={() => void handleSaveConfigOnly()}
                  className="px-3.5 py-2 rounded-xl border border-slate-300 bg-white hover:bg-slate-50 text-slate-800 text-xs font-bold cursor-pointer whitespace-nowrap disabled:opacity-50"
                >
                  {savingCfg ? 'Menyimpan...' : 'Simpan Profil'}
                </button>
                <button
                  type="button"
                  disabled={testingWs || syncingWs || !unitAllowed}
                  onClick={() => void handleTestConnection()}
                  className="px-3.5 py-2 rounded-xl border border-indigo-200 bg-indigo-50 hover:bg-indigo-100 text-indigo-900 text-xs font-bold cursor-pointer whitespace-nowrap disabled:opacity-50"
                >
                  {testingWs ? 'Menguji...' : 'Tes Koneksi'}
                </button>
                <button
                  type="button"
                  disabled={syncingWs || testingWs || !unitAllowed}
                  onClick={() => void handleSyncWebService()}
                  className="inline-flex items-center gap-1.5 px-4 py-2 rounded-xl bg-teal-700 hover:bg-teal-800 text-white text-xs font-bold cursor-pointer whitespace-nowrap disabled:opacity-50"
                >
                  <RefreshCw className={`w-3.5 h-3.5 shrink-0 ${syncingWs ? 'animate-spin' : ''}`} />
                  <span>{syncingWs ? 'Menyinkronkan...' : 'Sinkron Sekarang'}</span>
                </button>
              </div>
            </div>

            {testResult && (
              <div
                className={`rounded-xl px-3.5 py-2.5 text-xs border ${
                  testResult.ok
                    ? 'bg-emerald-50 border-emerald-200 text-emerald-900'
                    : 'bg-red-50 border-red-200 text-red-900'
                }`}
              >
                {testResult.msg}
              </div>
            )}
          </div>
        ) : (
          <div className="space-y-4">
            <div className="grid grid-cols-1 md:grid-cols-3 gap-3 items-end">
              <div>
                <label className="block text-xs font-bold text-slate-700 mb-1">
                  Kategori Data Dapodik
                </label>
                <select
                  value={fileCategory}
                  onChange={(e) => {
                    setFileCategory(e.target.value as DapodikCategory);
                    setPendingImport(null);
                  }}
                  className="w-full px-3 py-2 rounded-xl border border-slate-300 text-xs font-semibold bg-white"
                >
                  <option value="gtk">Data GTK (Guru &amp; Tendik)</option>
                  <option value="siswa">Data Siswa (Peserta Didik)</option>
                  <option value="rombel">Data Rombel (Rombongan Belajar)</option>
                  <option value="sarpras">Data Sarpras (Ruang &amp; Alat)</option>
                </select>
              </div>

              <div>
                <label className="block text-xs font-bold text-slate-700 mb-1">
                  Mode Penyimpanan
                </label>
                <select
                  value={fileWriteMode}
                  onChange={(e) => setFileWriteMode(e.target.value as 'upsert' | 'replace')}
                  className="w-full px-3 py-2 rounded-xl border border-slate-300 text-xs font-semibold bg-white"
                >
                  <option value="upsert">Perbarui / Tambah (Upsert)</option>
                  <option value="replace" disabled={!unitDeleteAllowed}>
                    Timpa Kategori Ini (Replace)
                  </option>
                </select>
              </div>

              <div className="flex flex-wrap items-center gap-2">
                <input
                  ref={fileInputRef}
                  type="file"
                  accept=".xlsx,.xls,.csv,.json"
                  onChange={handleFileChosen}
                  className="hidden"
                />
                <button
                  type="button"
                  disabled={parsingFile || !unitAllowed}
                  onClick={() => fileInputRef.current?.click()}
                  className="inline-flex items-center gap-1.5 px-4 py-2 rounded-xl bg-teal-700 hover:bg-teal-800 text-white text-xs font-bold cursor-pointer whitespace-nowrap disabled:opacity-50"
                >
                  <Upload className="w-3.5 h-3.5 shrink-0" />
                  <span>{parsingFile ? 'Membaca...' : 'Pilih File (.xlsx / .json)'}</span>
                </button>
                <button
                  type="button"
                  onClick={() => downloadDapodikTemplateExcel(fileCategory)}
                  className="inline-flex items-center gap-1.5 px-3 py-2 rounded-xl border border-slate-300 bg-white hover:bg-slate-50 text-slate-800 text-xs font-bold cursor-pointer whitespace-nowrap"
                >
                  <Download className="w-3.5 h-3.5 shrink-0" />
                  <span>Template .xlsx</span>
                </button>
              </div>
            </div>

            <p className="text-[11px] text-slate-500">
              Mendukung file Excel unduhan langsung dari aplikasi Dapodik (Daftar GTK, Daftar Peserta Didik, Daftar Rombel, Daftar Ruang/Sarana) maupun file JSON WebService Dapodik.
            </p>

            {pendingImport && (
              <div className="rounded-xl border border-teal-200 bg-teal-50/70 p-3.5 flex flex-col sm:flex-row sm:items-center justify-between gap-3">
                <div className="text-xs text-slate-800">
                  <div className="font-extrabold text-teal-950">
                    Pratinjau Impor: {pendingImport.fileName}
                  </div>
                  <div className="text-slate-600 mt-0.5 tabular-nums">
                    GTK: <strong>{pendingImport.gtk.length}</strong> · Siswa:{' '}
                    <strong>{pendingImport.siswa.length}</strong> · Rombel:{' '}
                    <strong>{pendingImport.rombel.length}</strong> · Sarpras:{' '}
                    <strong>{pendingImport.sarpras.length}</strong>
                  </div>
                </div>
                <div className="flex items-center gap-2 shrink-0">
                  <button
                    type="button"
                    onClick={() => setPendingImport(null)}
                    className="px-3 py-1.5 rounded-lg border border-slate-300 bg-white text-slate-700 text-xs font-bold cursor-pointer"
                  >
                    Batal
                  </button>
                  <button
                    type="button"
                    disabled={savingFile}
                    onClick={() => void handleCommitFileImport()}
                    className="px-4 py-1.5 rounded-lg bg-teal-700 hover:bg-teal-800 text-white text-xs font-bold cursor-pointer disabled:opacity-50"
                  >
                    {savingFile ? 'Menyimpan...' : 'Simpan ke Database'}
                  </button>
                </div>
              </div>
            )}
          </div>
        )}
      </div>

      {/* Data Explorer Table */}
      <div className="bg-white border border-slate-200 rounded-2xl p-4 sm:p-5 space-y-3.5">
        <div className="flex flex-col lg:flex-row lg:items-center justify-between gap-3">
          <div className="inline-flex flex-wrap items-center gap-1 p-1 bg-slate-100 border border-slate-200 rounded-xl">
            {(
              [
                ['gtk', `GTK (${gtkList.length})`],
                ['siswa', `Siswa (${siswaList.length})`],
                ['rombel', `Rombel (${rombelList.length})`],
                ['sarpras', `Sarpras (${sarprasList.length})`],
              ] as Array<[DapodikCategory, string]>
            ).map(([cat, label]) => {
              const active = activeCategory === cat;
              return (
                <button
                  key={cat}
                  type="button"
                  onClick={() => {
                    setActiveCategory(cat);
                    setFilterSecondary('');
                    setFilterSarprasKat('all');
                  }}
                  className={`px-3 py-1.5 rounded-lg text-xs font-bold cursor-pointer whitespace-nowrap transition-colors ${
                    active
                      ? 'bg-slate-900 text-white shadow-sm'
                      : 'text-slate-600 hover:text-slate-900 hover:bg-white'
                  }`}
                >
                  {label}
                </button>
              );
            })}
          </div>

          <div className="flex flex-wrap items-center gap-2">
            <div className="relative flex-1 sm:w-56">
              <Search className="w-3.5 h-3.5 text-slate-400 absolute left-3 top-1/2 -translate-y-1/2 pointer-events-none" />
              <input
                type="text"
                value={searchText}
                onChange={(e) => setSearchText(e.target.value)}
                placeholder={`Cari ${activeCategory}...`}
                className="w-full pl-8 pr-3 py-1.5 rounded-xl border border-slate-300 text-xs focus:border-teal-600"
              />
            </div>

            {activeCategory === 'sarpras' && (
              <select
                value={filterSarprasKat}
                onChange={(e) => setFilterSarprasKat(e.target.value as 'all' | 'Prasarana' | 'Sarana')}
                className="px-2.5 py-1.5 rounded-xl border border-slate-300 text-xs font-semibold bg-white"
              >
                <option value="all">Semua Kategori</option>
                <option value="Prasarana">Prasarana</option>
                <option value="Sarana">Sarana</option>
              </select>
            )}

            {secondaryOptions.length > 0 && (
              <select
                value={filterSecondary}
                onChange={(e) => setFilterSecondary(e.target.value)}
                className="px-2.5 py-1.5 rounded-xl border border-slate-300 text-xs font-semibold bg-white max-w-[170px]"
              >
                <option value="">
                  {activeCategory === 'gtk'
                    ? 'Semua Jenis PTK'
                    : activeCategory === 'siswa'
                    ? 'Semua Rombel'
                    : activeCategory === 'rombel'
                    ? 'Semua Tingkat'
                    : 'Semua Kondisi'}
                </option>
                {secondaryOptions.map((opt) => (
                  <option key={opt} value={opt}>
                    {opt}
                  </option>
                ))}
              </select>
            )}

            <button
              type="button"
              disabled={filteredRows.length === 0}
              onClick={() => exportDapodikToExcel(activeUnit, activeCategory, filteredRows)}
              className="inline-flex items-center gap-1.5 px-3 py-1.5 rounded-xl border border-slate-300 bg-white hover:bg-slate-50 text-slate-800 text-xs font-bold cursor-pointer whitespace-nowrap disabled:opacity-45"
            >
              <Download className="w-3.5 h-3.5 shrink-0" />
              <span>Ekspor .xlsx</span>
            </button>

            {unitDeleteAllowed && (
              <button
                type="button"
                disabled={filteredRows.length === 0}
                onClick={handleClearCategory}
                className="inline-flex items-center gap-1 px-3 py-1.5 rounded-xl border border-red-200 bg-red-50 hover:bg-red-100 text-red-800 text-xs font-bold cursor-pointer whitespace-nowrap disabled:opacity-45"
              >
                <Trash2 className="w-3.5 h-3.5 shrink-0" />
                <span>Kosongkan</span>
              </button>
            )}
          </div>
        </div>

        {/* Table Content */}
        {loadingData ? (
          <div className="py-10 text-center text-xs text-slate-500">
            Memuat data Dapodik {activeUnit}...
          </div>
        ) : filteredRows.length === 0 ? (
          <div className="py-10 px-4 text-center border border-dashed border-slate-200 rounded-xl bg-slate-50/70 space-y-2">
            <div className="text-sm font-bold text-slate-800">
              Belum ada data {activeCategory.toUpperCase()} untuk {UNITS[activeUnit].name}
            </div>
            <p className="text-xs text-slate-500 max-w-md mx-auto">
              Jalankan sinkronisasi melalui WebService API Dapodik atau unggah file ekspor Excel/JSON dari panel di atas.
            </p>
          </div>
        ) : (
          <div className="overflow-x-auto border border-slate-200 rounded-xl">
            <table className="w-full text-left border-collapse text-xs">
              <thead>
                <tr className="bg-slate-50 border-b border-slate-200 text-slate-600 font-bold">
                  <th className="py-2.5 px-3 w-10">No</th>
                  {activeCategory === 'gtk' && (
                    <>
                      <th className="py-2.5 px-3">Nama GTK</th>
                      <th className="py-2.5 px-3">JK</th>
                      <th className="py-2.5 px-3">NUPTK / NIP</th>
                      <th className="py-2.5 px-3">Jenis PTK</th>
                      <th className="py-2.5 px-3">Status</th>
                      <th className="py-2.5 px-3">Kontak</th>
                    </>
                  )}
                  {activeCategory === 'siswa' && (
                    <>
                      <th className="py-2.5 px-3">Nama Siswa</th>
                      <th className="py-2.5 px-3">JK</th>
                      <th className="py-2.5 px-3">NISN / NIPD</th>
                      <th className="py-2.5 px-3">Rombel</th>
                      <th className="py-2.5 px-3">Tingkat</th>
                      <th className="py-2.5 px-3">Status</th>
                    </>
                  )}
                  {activeCategory === 'rombel' && (
                    <>
                      <th className="py-2.5 px-3">Nama Rombel</th>
                      <th className="py-2.5 px-3">Tingkat</th>
                      <th className="py-2.5 px-3">Wali Kelas</th>
                      <th className="py-2.5 px-3">Kurikulum / Jurusan</th>
                      <th className="py-2.5 px-3">Ruang</th>
                      <th className="py-2.5 px-3 text-right">Siswa</th>
                    </>
                  )}
                  {activeCategory === 'sarpras' && (
                    <>
                      <th className="py-2.5 px-3">Kategori</th>
                      <th className="py-2.5 px-3">Nama Sarpras</th>
                      <th className="py-2.5 px-3">Jenis / Kode</th>
                      <th className="py-2.5 px-3">Lokasi / Ruang</th>
                      <th className="py-2.5 px-3 text-right">Jumlah</th>
                      <th className="py-2.5 px-3 text-right">Luas (m²)</th>
                      <th className="py-2.5 px-3">Kondisi</th>
                    </>
                  )}
                  {unitDeleteAllowed && <th className="py-2.5 px-3 w-12 text-right">Aksi</th>}
                </tr>
              </thead>
              <tbody className="divide-y divide-slate-100">
                {activeCategory === 'gtk' &&
                  (filteredRows as DapodikGtk[]).map((g, idx) => (
                    <tr key={g.id} className="hover:bg-slate-50/80">
                      <td className="py-2 px-3 font-mono tabular-nums text-slate-500">{idx + 1}</td>
                      <td className="py-2 px-3">
                        <div className="font-bold text-slate-900">{g.nama}</div>
                        {g.jabatan && <div className="text-[11px] text-slate-500">{g.jabatan}</div>}
                      </td>
                      <td className="py-2 px-3 font-mono">{g.jenisKelamin || '-'}</td>
                      <td className="py-2 px-3 font-mono tabular-nums text-slate-700">
                        <div>{g.nuptk || '-'}</div>
                        {g.nip && <div className="text-[11px] text-slate-500">NIP {g.nip}</div>}
                      </td>
                      <td className="py-2 px-3 text-slate-700">{g.jenisPtk || '-'}</td>
                      <td className="py-2 px-3 text-slate-700">{g.statusKepegawaian || '-'}</td>
                      <td className="py-2 px-3 text-slate-600">
                        <div className="font-mono tabular-nums">{g.noHp || '-'}</div>
                        {g.email && <div className="text-[11px] text-slate-500 truncate max-w-[160px]">{g.email}</div>}
                      </td>
                      {unitDeleteAllowed && (
                        <td className="py-2 px-3 text-right">
                          <button
                            type="button"
                            onClick={() => handleDeleteRow(g.id, g.nama)}
                            aria-label={`Hapus ${g.nama}`}
                            className="p-1.5 rounded-lg text-slate-400 hover:text-red-700 hover:bg-red-50 cursor-pointer"
                          >
                            <Trash2 className="w-3.5 h-3.5" />
                          </button>
                        </td>
                      )}
                    </tr>
                  ))}

                {activeCategory === 'siswa' &&
                  (filteredRows as DapodikSiswa[]).map((s, idx) => (
                    <tr key={s.id} className="hover:bg-slate-50/80">
                      <td className="py-2 px-3 font-mono tabular-nums text-slate-500">{idx + 1}</td>
                      <td className="py-2 px-3">
                        <div className="font-bold text-slate-900">{s.nama}</div>
                        {(s.tempatLahir || s.tanggalLahir) && (
                          <div className="text-[11px] text-slate-500">
                            {[s.tempatLahir, s.tanggalLahir].filter(Boolean).join(', ')}
                          </div>
                        )}
                      </td>
                      <td className="py-2 px-3 font-mono">{s.jenisKelamin || '-'}</td>
                      <td className="py-2 px-3 font-mono tabular-nums text-slate-700">
                        <div>{s.nisn || '-'}</div>
                        {s.nipd && <div className="text-[11px] text-slate-500">NIPD {s.nipd}</div>}
                      </td>
                      <td className="py-2 px-3 font-semibold text-slate-800">{s.namaRombel || '-'}</td>
                      <td className="py-2 px-3 font-mono text-slate-700">{s.tingkat || '-'}</td>
                      <td className="py-2 px-3 text-slate-700">{s.statusSiswa || 'Aktif'}</td>
                      {unitDeleteAllowed && (
                        <td className="py-2 px-3 text-right">
                          <button
                            type="button"
                            onClick={() => handleDeleteRow(s.id, s.nama)}
                            aria-label={`Hapus ${s.nama}`}
                            className="p-1.5 rounded-lg text-slate-400 hover:text-red-700 hover:bg-red-50 cursor-pointer"
                          >
                            <Trash2 className="w-3.5 h-3.5" />
                          </button>
                        </td>
                      )}
                    </tr>
                  ))}

                {activeCategory === 'rombel' &&
                  (filteredRows as DapodikRombel[]).map((r, idx) => (
                    <tr key={r.id} className="hover:bg-slate-50/80">
                      <td className="py-2 px-3 font-mono tabular-nums text-slate-500">{idx + 1}</td>
                      <td className="py-2 px-3">
                        <div className="font-bold text-slate-900">{r.nama}</div>
                        <div className="text-[11px] text-slate-500">
                          {r.jenisRombel || 'Kelas'} · Smt {r.semesterId || '-'}
                        </div>
                      </td>
                      <td className="py-2 px-3 font-mono font-bold text-slate-800">{r.tingkat || '-'}</td>
                      <td className="py-2 px-3 text-slate-700">{r.waliKelas || '-'}</td>
                      <td className="py-2 px-3 text-slate-700">
                        <div>{r.kurikulum || '-'}</div>
                        {r.jurusan && <div className="text-[11px] text-slate-500">{r.jurusan}</div>}
                      </td>
                      <td className="py-2 px-3 text-slate-700">{r.ruang || '-'}</td>
                      <td className="py-2 px-3 text-right font-mono tabular-nums font-bold text-slate-900">
                        {r.jumlahSiswa}
                      </td>
                      {unitDeleteAllowed && (
                        <td className="py-2 px-3 text-right">
                          <button
                            type="button"
                            onClick={() => handleDeleteRow(r.id, r.nama)}
                            aria-label={`Hapus ${r.nama}`}
                            className="p-1.5 rounded-lg text-slate-400 hover:text-red-700 hover:bg-red-50 cursor-pointer"
                          >
                            <Trash2 className="w-3.5 h-3.5" />
                          </button>
                        </td>
                      )}
                    </tr>
                  ))}

                {activeCategory === 'sarpras' &&
                  (filteredRows as DapodikSarpras[]).map((sp, idx) => (
                    <tr key={sp.id} className="hover:bg-slate-50/80">
                      <td className="py-2 px-3 font-mono tabular-nums text-slate-500">{idx + 1}</td>
                      <td className="py-2 px-3 font-semibold text-slate-700">{sp.kategori}</td>
                      <td className="py-2 px-3">
                        <div className="font-bold text-slate-900">{sp.nama}</div>
                        {sp.keterangan && (
                          <div className="text-[11px] text-slate-500 truncate max-w-[200px]">{sp.keterangan}</div>
                        )}
                      </td>
                      <td className="py-2 px-3 text-slate-700">
                        <div>{sp.jenis || '-'}</div>
                        {sp.kode && <div className="text-[11px] font-mono text-slate-500">{sp.kode}</div>}
                      </td>
                      <td className="py-2 px-3 text-slate-700">{sp.ruangLokasi || '-'}</td>
                      <td className="py-2 px-3 text-right font-mono tabular-nums text-slate-900">
                        <div className="font-bold">{sp.jumlah}</div>
                        {(sp.jumlahLayak > 0 || sp.jumlahRusak > 0) && (
                          <div className="text-[10px] text-slate-500">
                            Layak {sp.jumlahLayak} / Rsk {sp.jumlahRusak}
                          </div>
                        )}
                      </td>
                      <td className="py-2 px-3 text-right font-mono tabular-nums text-slate-700">
                        {sp.luasM2 > 0 ? sp.luasM2 : '-'}
                      </td>
                      <td className="py-2 px-3 text-slate-700">{sp.kondisi || 'Baik'}</td>
                      {unitDeleteAllowed && (
                        <td className="py-2 px-3 text-right">
                          <button
                            type="button"
                            onClick={() => handleDeleteRow(sp.id, sp.nama)}
                            aria-label={`Hapus ${sp.nama}`}
                            className="p-1.5 rounded-lg text-slate-400 hover:text-red-700 hover:bg-red-50 cursor-pointer"
                          >
                            <Trash2 className="w-3.5 h-3.5" />
                          </button>
                        </td>
                      )}
                    </tr>
                  ))}
              </tbody>
            </table>
          </div>
        )}
      </div>

      <DapodikConfigModal
        open={configModalOpen}
        unit={activeUnit}
        actorId={actorId}
        canManage={unitAllowed}
        canDelete={unitDeleteAllowed}
        existingConfig={configDoc}
        existingSecret={secretDoc}
        initialUrl={wsUrlInput}
        initialToken={wsTokenInput}
        initialNpsn={npsnInput}
        initialSemesterId={semesterInput}
        onCredentialsApplied={handleApplyCredentialsFromModal}
        onOpenConfirm={onOpenConfirm}
        onLog={onLog}
        onToast={onToast}
        onClose={() => setConfigModalOpen(false)}
      />
    </div>
  );
};
