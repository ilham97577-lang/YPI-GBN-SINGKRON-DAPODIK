import React, { useEffect, useState } from 'react';
import {
  CheckCircle2,
  Eye,
  EyeOff,
  KeyRound,
  Lock,
  ShieldCheck,
  Trash2,
  Unlock,
  Wifi,
  X,
} from 'lucide-react';
import {
  clampStr,
  safeRemoveSessionStorage,
  safeSetSessionStorage,
  UNITS,
  type DapodikConfig,
  type DapodikSecret,
  type UnitCode,
} from '../types';
import {
  decryptDapodikCredentials,
  deleteEncryptedDapodikSecret,
  isWebCryptoAvailable,
  saveEncryptedDapodikSecret,
  validateWebServiceUrl,
} from '../utils/dapodikCrypto';
import { callDapodikServerApi, saveDapodikConfig } from '../utils/dapodikSync';

export interface AppliedDapodikCredentials {
  webServiceUrl: string;
  apiToken: string;
  npsn: string;
  semesterId: string;
}

interface DapodikConfigModalProps {
  open: boolean;
  unit: UnitCode;
  actorId: string;
  canManage: boolean;
  canDelete: boolean;
  existingConfig: DapodikConfig | null;
  existingSecret: DapodikSecret | null;
  initialUrl: string;
  initialToken: string;
  initialNpsn: string;
  initialSemesterId: string;
  onCredentialsApplied: (creds: AppliedDapodikCredentials) => void;
  onOpenConfirm: (title: string, desc: string, okLabel: string, fn: () => Promise<void>) => void;
  onLog?: (unit: 'ALL' | UnitCode, action: string, detail: string) => Promise<void>;
  onToast: (msg: string, isErr?: boolean) => void;
  onClose: () => void;
}

export const DapodikConfigModal: React.FC<DapodikConfigModalProps> = ({
  open,
  unit,
  actorId,
  canManage,
  canDelete,
  existingConfig,
  existingSecret,
  initialUrl,
  initialToken,
  initialNpsn,
  initialSemesterId,
  onCredentialsApplied,
  onOpenConfirm,
  onLog,
  onToast,
  onClose,
}) => {
  const [wsUrl, setWsUrl] = useState('');
  const [apiToken, setApiToken] = useState('');
  const [npsn, setNpsn] = useState('');
  const [semesterId, setSemesterId] = useState('20261');
  const [passphrase, setPassphrase] = useState('');
  const [confirmPassphrase, setConfirmPassphrase] = useState('');
  const [unlockPassphrase, setUnlockPassphrase] = useState('');

  const [showToken, setShowToken] = useState(false);
  const [showPassphrase, setShowPassphrase] = useState(false);
  const [showUnlockPassphrase, setShowUnlockPassphrase] = useState(false);

  const [unlocking, setUnlocking] = useState(false);
  const [testing, setTesting] = useState(false);
  const [saving, setSaving] = useState(false);
  const [statusBanner, setStatusBanner] = useState<{ ok: boolean; msg: string } | null>(null);

  const cryptoSupported = isWebCryptoAvailable();

  useEffect(() => {
    if (!open) return;
    const isLikelyMaskedUrl = initialUrl.includes('***');
    setWsUrl(isLikelyMaskedUrl ? '' : initialUrl || '');
    setApiToken(initialToken || '');
    setNpsn(initialNpsn || existingSecret?.npsn || existingConfig?.npsn || '');
    setSemesterId(
      initialSemesterId || existingSecret?.semesterId || existingConfig?.semesterId || '20261'
    );
    setPassphrase('');
    setConfirmPassphrase('');
    setUnlockPassphrase('');
    setShowToken(false);
    setShowPassphrase(false);
    setShowUnlockPassphrase(false);
    setStatusBanner(null);
  }, [
    open,
    unit,
    initialUrl,
    initialToken,
    initialNpsn,
    initialSemesterId,
    existingSecret,
    existingConfig,
  ]);

  useEffect(() => {
    if (!open) return;
    const handleKey = (e: KeyboardEvent) => {
      if (e.key === 'Escape' && !saving && !testing && !unlocking) {
        onClose();
      }
    };
    window.addEventListener('keydown', handleKey);
    return () => window.removeEventListener('keydown', handleKey);
  }, [open, saving, testing, unlocking, onClose]);

  if (!open) return null;

  const handleUnlockExisting = async () => {
    if (!existingSecret) return;
    if (!unlockPassphrase) {
      setStatusBanner({ ok: false, msg: 'Masukkan sandi enkripsi untuk membuka kredensial.' });
      return;
    }
    setUnlocking(true);
    setStatusBanner(null);
    try {
      const decrypted = await decryptDapodikCredentials(existingSecret, unlockPassphrase);
      const resolvedNpsn = npsn || existingSecret.npsn || existingConfig?.npsn || '';
      const resolvedSem =
        semesterId || existingSecret.semesterId || existingConfig?.semesterId || '20261';

      setWsUrl(decrypted.webServiceUrl);
      setApiToken(decrypted.apiToken);
      setNpsn(resolvedNpsn);
      setSemesterId(resolvedSem);
      setPassphrase(unlockPassphrase);
      setConfirmPassphrase(unlockPassphrase);
      setUnlockPassphrase('');

      safeSetSessionStorage(`tka_dapodik_tok_${unit}`, decrypted.apiToken);
      onCredentialsApplied({
        webServiceUrl: decrypted.webServiceUrl,
        apiToken: decrypted.apiToken,
        npsn: resolvedNpsn,
        semesterId: resolvedSem,
      });

      setStatusBanner({
        ok: true,
        msg: 'Kredensial berhasil didekripsi dan diterapkan ke panel sinkronisasi.',
      });
      onToast(`Kredensial Dapodik ${unit} dibuka & siap dipakai sinkronisasi.`);
    } catch (err) {
      const msg = err instanceof Error ? err.message : String(err);
      setStatusBanner({ ok: false, msg });
      onToast(msg, true);
    } finally {
      setUnlocking(false);
    }
  };

  const handleTestConnection = async () => {
    if (!canManage) {
      setStatusBanner({ ok: false, msg: `Anda tidak memiliki izin mengelola unit ${unit}.` });
      return;
    }
    let cleanUrl = '';
    try {
      cleanUrl = validateWebServiceUrl(wsUrl);
    } catch (err) {
      const msg = err instanceof Error ? err.message : String(err);
      setStatusBanner({ ok: false, msg });
      return;
    }
    const cleanToken = apiToken.trim();
    if (cleanToken.length < 4) {
      setStatusBanner({ ok: false, msg: 'API Token Dapodik wajib diisi untuk tes koneksi.' });
      return;
    }

    setTesting(true);
    setStatusBanner(null);
    try {
      const res = await callDapodikServerApi<{ ok: boolean; schoolName?: string; message: string }>(
        '/api/dapodik/test',
        {
          unit,
          baseUrl: cleanUrl,
          npsn: npsn.trim(),
          token: cleanToken,
        }
      );
      setStatusBanner({ ok: true, msg: res.message });
      onToast(res.message);
    } catch (err) {
      const msg = err instanceof Error ? err.message : String(err);
      setStatusBanner({ ok: false, msg });
      onToast(msg, true);
    } finally {
      setTesting(false);
    }
  };

  const handleSaveEncrypted = async (e: React.FormEvent) => {
    e.preventDefault();
    if (!canManage) {
      setStatusBanner({ ok: false, msg: `Anda tidak memiliki izin mengubah konfigurasi ${unit}.` });
      return;
    }
    if (!cryptoSupported) {
      setStatusBanner({
        ok: false,
        msg: 'Web Crypto API tidak tersedia di peramban ini. Pastikan portal dibuka melalui HTTPS.',
      });
      return;
    }

    let cleanUrl = '';
    try {
      cleanUrl = validateWebServiceUrl(wsUrl);
    } catch (err) {
      setStatusBanner({ ok: false, msg: err instanceof Error ? err.message : String(err) });
      return;
    }

    const cleanToken = apiToken.trim();
    if (cleanToken.length < 4 || cleanToken.length > 400) {
      setStatusBanner({ ok: false, msg: 'API Token wajib diisi (4 s.d. 400 karakter).' });
      return;
    }
    if (passphrase.length < 6) {
      setStatusBanner({
        ok: false,
        msg: 'Buat sandi enkripsi minimal 6 karakter untuk mengunci URL & Token sebelum disimpan ke Firestore.',
      });
      return;
    }
    if (passphrase !== confirmPassphrase) {
      setStatusBanner({ ok: false, msg: 'Konfirmasi sandi enkripsi tidak cocok.' });
      return;
    }

    const cleanNpsn = clampStr(npsn.replace(/\D/g, ''), 16);
    const cleanSemester = clampStr(semesterId.replace(/\D/g, '') || '20261', 16);

    setSaving(true);
    setStatusBanner(null);
    try {
      const encrypted = await saveEncryptedDapodikSecret({
        unit,
        webServiceUrl: cleanUrl,
        apiToken: cleanToken,
        npsn: cleanNpsn,
        semesterId: cleanSemester,
        passphrase,
        actorId,
      });

      await saveDapodikConfig(
        unit,
        {
          npsn: cleanNpsn,
          semesterId: cleanSemester,
          webServiceUrl: encrypted.urlHint,
        },
        existingConfig,
        actorId
      );

      safeSetSessionStorage(`tka_dapodik_tok_${unit}`, cleanToken);
      onCredentialsApplied({
        webServiceUrl: cleanUrl,
        apiToken: cleanToken,
        npsn: cleanNpsn,
        semesterId: cleanSemester,
      });

      if (onLog) {
        await onLog(
          unit,
          'Simpan Kredensial Dapodik Terenkripsi',
          `${unit} · ${encrypted.urlHint} · Token ${encrypted.tokenPrefix}`
        );
      }

      onToast(`Kredensial Dapodik ${unit} dienkripsi AES-256-GCM dan disimpan ke Firestore.`);
      onClose();
    } catch (err) {
      const msg = err instanceof Error ? err.message : String(err);
      setStatusBanner({ ok: false, msg });
      onToast(`Gagal menyimpan kredensial terenkripsi: ${msg}`, true);
    } finally {
      setSaving(false);
    }
  };

  const handleDeleteSecret = () => {
    if (!existingSecret || !canDelete) return;
    onOpenConfirm(
      `Hapus Kredensial Terenkripsi ${unit}?`,
      `Dokumen kredensial terenkripsi Web Service Dapodik untuk ${UNITS[unit].name} (${existingSecret.urlHint}) akan dihapus dari Firestore.`,
      'Hapus Kredensial',
      async () => {
        try {
          await deleteEncryptedDapodikSecret(unit);
          safeRemoveSessionStorage(`tka_dapodik_tok_${unit}`);
          setWsUrl('');
          setApiToken('');
          onCredentialsApplied({
            webServiceUrl: '',
            apiToken: '',
            npsn: existingConfig?.npsn || '',
            semesterId: existingConfig?.semesterId || '20261',
          });
          if (onLog) {
            await onLog(unit, 'Hapus Kredensial Dapodik Terenkripsi', `${unit} · ${existingSecret.urlHint}`);
          }
          onToast(`Kredensial terenkripsi Dapodik ${unit} dihapus.`);
          onClose();
        } catch (err) {
          onToast(
            `Gagal menghapus kredensial: ${err instanceof Error ? err.message : String(err)}`,
            true
          );
        }
      }
    );
  };

  return (
    <div
      className="fixed inset-0 z-50 bg-slate-950/60 backdrop-blur-[2px] flex items-center justify-center p-3 sm:p-5 overflow-y-auto"
      role="dialog"
      aria-modal="true"
      aria-labelledby="dapodik-config-modal-title"
      onClick={(e) => {
        if (e.target === e.currentTarget && !saving && !testing && !unlocking) {
          onClose();
        }
      }}
    >
      <div className="bg-white border border-slate-200 rounded-2xl shadow-2xl w-full max-w-2xl overflow-hidden my-auto">
        {/* Modal Header */}
        <div className="px-5 py-4 border-b border-slate-200 flex items-start justify-between gap-3 bg-slate-50/80">
          <div className="flex items-start gap-3 min-w-0">
            <div className="w-10 h-10 rounded-xl bg-slate-900 text-white grid place-items-center shrink-0">
              <ShieldCheck className="w-5 h-5" />
            </div>
            <div className="min-w-0">
              <h3 id="dapodik-config-modal-title" className="text-sm sm:text-base font-extrabold text-slate-900">
                Konfigurasi Kredensial Dapodik ({unit})
              </h3>
              <p className="text-xs text-slate-500 mt-0.5 leading-relaxed">
                Enkripsi Web Service URL &amp; API Token dengan AES-256-GCM sebelum disimpan ke Firestore — {UNITS[unit].name}
              </p>
            </div>
          </div>
          <button
            type="button"
            disabled={saving || testing || unlocking}
            onClick={onClose}
            aria-label="Tutup dialog konfigurasi Dapodik"
            className="p-1.5 rounded-lg text-slate-500 hover:text-slate-900 hover:bg-slate-200/70 cursor-pointer disabled:opacity-40 shrink-0"
          >
            <X className="w-4 h-4" />
          </button>
        </div>

        <div className="p-5 space-y-4 max-h-[80vh] overflow-y-auto">
          {!cryptoSupported && (
            <div className="rounded-xl border border-red-200 bg-red-50 px-3.5 py-2.5 text-xs text-red-900">
              Browser Anda tidak mengaktifkan Web Crypto API (<code>crypto.subtle</code>). Pastikan portal diakses melalui koneksi HTTPS agar enkripsi kredensial dapat berjalan.
            </div>
          )}

          {/* Existing Encrypted Secret Unlock Card */}
          {existingSecret && (
            <div className="rounded-xl border border-teal-200 bg-teal-50/60 p-3.5 space-y-2.5">
              <div className="flex flex-wrap items-start justify-between gap-2">
                <div>
                  <div className="text-xs font-extrabold text-teal-950 flex items-center gap-1.5">
                    <Lock className="w-3.5 h-3.5 text-teal-700 shrink-0" />
                    <span>Kredensial Terenkripsi Tersimpan di Firestore</span>
                  </div>
                  <div className="text-[11px] text-slate-600 mt-0.5 flex flex-wrap items-center gap-x-1.5 gap-y-0.5 font-mono">
                    <span>{existingSecret.urlHint || 'URL terenkripsi'}</span>
                    <span aria-hidden="true">·</span>
                    <span>Token {existingSecret.tokenPrefix || '••••'}</span>
                    {existingSecret.npsn && (
                      <>
                        <span aria-hidden="true">·</span>
                        <span>NPSN {existingSecret.npsn}</span>
                      </>
                    )}
                    <span aria-hidden="true">·</span>
                    <span>{existingSecret.alg}</span>
                  </div>
                  {existingSecret.updatedBy && (
                    <div className="text-[11px] text-slate-500 mt-0.5">
                      Diperbarui oleh {existingSecret.updatedBy}
                    </div>
                  )}
                </div>

                {canDelete && (
                  <button
                    type="button"
                    onClick={handleDeleteSecret}
                    className="inline-flex items-center gap-1 px-2.5 py-1.5 rounded-lg border border-red-200 bg-white hover:bg-red-50 text-red-700 text-[11px] font-bold cursor-pointer whitespace-nowrap shrink-0"
                  >
                    <Trash2 className="w-3 h-3 shrink-0" />
                    <span>Hapus Kredensial</span>
                  </button>
                )}
              </div>

              <div className="flex flex-wrap items-center gap-2 pt-0.5">
                <div className="relative flex-1 min-w-[200px] flex items-center">
                  <input
                    type={showUnlockPassphrase ? 'text' : 'password'}
                    value={unlockPassphrase}
                    onChange={(e) => setUnlockPassphrase(e.target.value)}
                    placeholder="Masukkan sandi enkripsi untuk membuka URL & Token..."
                    className="w-full pl-3 pr-9 py-2 rounded-xl border border-teal-300 bg-white text-xs focus:border-teal-700"
                  />
                  <button
                    type="button"
                    onClick={() => setShowUnlockPassphrase((v) => !v)}
                    aria-label={showUnlockPassphrase ? 'Sembunyikan sandi' : 'Tampilkan sandi'}
                    className="absolute right-2 p-1 text-slate-500 hover:text-slate-800 cursor-pointer"
                  >
                    {showUnlockPassphrase ? <EyeOff className="w-3.5 h-3.5" /> : <Eye className="w-3.5 h-3.5" />}
                  </button>
                </div>
                <button
                  type="button"
                  disabled={unlocking || !unlockPassphrase || !cryptoSupported}
                  onClick={() => void handleUnlockExisting()}
                  className="inline-flex items-center gap-1.5 px-3.5 py-2 rounded-xl bg-teal-700 hover:bg-teal-800 text-white text-xs font-bold cursor-pointer whitespace-nowrap disabled:opacity-45"
                >
                  <Unlock className="w-3.5 h-3.5 shrink-0" />
                  <span>{unlocking ? 'Membuka...' : 'Buka & Pakai Kredensial'}</span>
                </button>
              </div>
            </div>
          )}

          {/* Credentials Input & Encryption Form */}
          <form id="dapodik-secret-form" onSubmit={handleSaveEncrypted} className="space-y-3.5">
            <div>
              <label htmlFor="dpk-cfg-url" className="block text-xs font-bold text-slate-700 mb-1">
                Web Service URL Dapodik
              </label>
              <input
                id="dpk-cfg-url"
                type="url"
                required
                maxLength={400}
                value={wsUrl}
                onChange={(e) => setWsUrl(e.target.value)}
                placeholder="https://dapodik-sekolah.sch.id atau http://localhost:5774"
                className="w-full px-3 py-2 rounded-xl border border-slate-300 text-xs font-mono focus:border-teal-600"
              />
            </div>

            <div>
              <label htmlFor="dpk-cfg-token" className="block text-xs font-bold text-slate-700 mb-1">
                API Token Web Service Dapodik
              </label>
              <div className="relative flex items-center">
                <input
                  id="dpk-cfg-token"
                  type={showToken ? 'text' : 'password'}
                  required
                  maxLength={400}
                  value={apiToken}
                  onChange={(e) => setApiToken(e.target.value)}
                  placeholder="Token dari menu Pengaturan > WebService Dapodik"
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

            <div className="grid grid-cols-1 sm:grid-cols-2 gap-3">
              <div>
                <label htmlFor="dpk-cfg-npsn" className="block text-xs font-bold text-slate-700 mb-1">
                  NPSN Satuan Pendidikan (8 Digit)
                </label>
                <input
                  id="dpk-cfg-npsn"
                  type="text"
                  maxLength={8}
                  value={npsn}
                  onChange={(e) => setNpsn(e.target.value.replace(/\D/g, '').slice(0, 8))}
                  placeholder="4040xxxx"
                  className="w-full px-3 py-2 rounded-xl border border-slate-300 text-xs font-mono tabular-nums focus:border-teal-600"
                />
              </div>
              <div>
                <label htmlFor="dpk-cfg-sem" className="block text-xs font-bold text-slate-700 mb-1">
                  Semester ID Aktif (5 Digit)
                </label>
                <input
                  id="dpk-cfg-sem"
                  type="text"
                  maxLength={5}
                  value={semesterId}
                  onChange={(e) => setSemesterId(e.target.value.replace(/\D/g, '').slice(0, 5))}
                  placeholder="20261"
                  className="w-full px-3 py-2 rounded-xl border border-slate-300 text-xs font-mono tabular-nums focus:border-teal-600"
                />
              </div>
            </div>

            <div className="rounded-xl border border-slate-200 bg-slate-50 p-3.5 space-y-3">
              <div className="flex items-start gap-2">
                <KeyRound className="w-4 h-4 text-slate-700 shrink-0 mt-0.5" />
                <div>
                  <div className="text-xs font-extrabold text-slate-900">
                    Sandi Enkripsi Kredensial (PBKDF2-SHA256 + AES-256-GCM)
                  </div>
                  <p className="text-[11px] text-slate-600 leading-relaxed mt-0.5">
                    Sandi ini hanya diproses di peramban untuk mengenkripsi URL &amp; Token sebelum dikirim ke Firestore dan tidak pernah disimpan di server maupun log aktivitas.
                  </p>
                </div>
              </div>

              <div className="grid grid-cols-1 sm:grid-cols-2 gap-3">
                <div>
                  <label htmlFor="dpk-cfg-pass" className="block text-xs font-bold text-slate-700 mb-1">
                    Sandi Enkripsi (Min. 6 Karakter)
                  </label>
                  <div className="relative flex items-center">
                    <input
                      id="dpk-cfg-pass"
                      type={showPassphrase ? 'text' : 'password'}
                      required
                      minLength={6}
                      value={passphrase}
                      onChange={(e) => setPassphrase(e.target.value)}
                      placeholder="Buat / masukkan sandi enkripsi"
                      className="w-full pl-3 pr-9 py-2 rounded-xl border border-slate-300 bg-white text-xs focus:border-teal-600"
                    />
                    <button
                      type="button"
                      onClick={() => setShowPassphrase((v) => !v)}
                      aria-label={showPassphrase ? 'Sembunyikan sandi enkripsi' : 'Tampilkan sandi enkripsi'}
                      className="absolute right-2 p-1 text-slate-500 hover:text-slate-800 cursor-pointer"
                    >
                      {showPassphrase ? <EyeOff className="w-3.5 h-3.5" /> : <Eye className="w-3.5 h-3.5" />}
                    </button>
                  </div>
                </div>

                <div>
                  <label htmlFor="dpk-cfg-pass-confirm" className="block text-xs font-bold text-slate-700 mb-1">
                    Ulangi Sandi Enkripsi
                  </label>
                  <input
                    id="dpk-cfg-pass-confirm"
                    type={showPassphrase ? 'text' : 'password'}
                    required
                    minLength={6}
                    value={confirmPassphrase}
                    onChange={(e) => setConfirmPassphrase(e.target.value)}
                    placeholder="Ketik ulang sandi enkripsi"
                    className="w-full px-3 py-2 rounded-xl border border-slate-300 bg-white text-xs focus:border-teal-600"
                  />
                </div>
              </div>
            </div>

            {statusBanner && (
              <div
                className={`rounded-xl px-3.5 py-2.5 text-xs border flex items-start gap-2 ${
                  statusBanner.ok
                    ? 'bg-emerald-50 border-emerald-200 text-emerald-900'
                    : 'bg-red-50 border-red-200 text-red-900'
                }`}
              >
                <CheckCircle2 className="w-4 h-4 shrink-0 mt-0.5" />
                <span>{statusBanner.msg}</span>
              </div>
            )}
          </form>
        </div>

        {/* Modal Footer */}
        <div className="px-5 py-3.5 border-t border-slate-200 bg-slate-50/80 flex flex-wrap items-center justify-between gap-2">
          <button
            type="button"
            disabled={testing || saving || !canManage}
            onClick={() => void handleTestConnection()}
            className="inline-flex items-center gap-1.5 px-3.5 py-2 rounded-xl border border-indigo-200 bg-indigo-50 hover:bg-indigo-100 text-indigo-900 text-xs font-bold cursor-pointer whitespace-nowrap disabled:opacity-45"
          >
            <Wifi className="w-3.5 h-3.5 shrink-0" />
            <span>{testing ? 'Menguji...' : 'Tes Koneksi'}</span>
          </button>

          <div className="flex flex-wrap items-center gap-2">
            <button
              type="button"
              disabled={saving || testing || unlocking}
              onClick={onClose}
              className="px-3.5 py-2 rounded-xl border border-slate-300 bg-white hover:bg-slate-100 text-slate-700 text-xs font-bold cursor-pointer whitespace-nowrap disabled:opacity-45"
            >
              Batal
            </button>
            <button
              type="submit"
              form="dapodik-secret-form"
              disabled={saving || !canManage || !cryptoSupported}
              className="inline-flex items-center gap-1.5 px-4 py-2 rounded-xl bg-teal-700 hover:bg-teal-800 text-white text-xs font-bold cursor-pointer whitespace-nowrap disabled:opacity-45"
            >
              <Lock className="w-3.5 h-3.5 shrink-0" />
              <span>{saving ? 'Mengenkripsi & Menyimpan...' : 'Simpan Terenkripsi'}</span>
            </button>
          </div>
        </div>
      </div>
    </div>
  );
};
