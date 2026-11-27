import React, { useEffect, useRef, useState } from 'react';
import {
  Check,
  Copy,
  ImagePlus,
  Images,
  Link2,
  RefreshCw,
  Trash2,
  Upload,
  X,
  ZoomIn,
} from 'lucide-react';
import { auth } from '../firebase';
import { isValidMediaUrl, type UnitCode } from '../types';
import { copyTextUniversal } from '../utils/tkaActions';

export interface MediaMetaItem {
  storedName: string;
  originalName: string;
  mimeType: 'image/jpeg' | 'image/png' | 'image/webp';
  size: number;
  unit: UnitCode;
  url: string;
  uploadedBy: string;
  uploadedAt: string;
}

const MAX_IMAGE_BYTES = 5 * 1024 * 1024;
const ALLOWED_MIME = new Set(['image/jpeg', 'image/jpg', 'image/png', 'image/webp']);

export function validateImageFile(file: File): string | null {
  const nameLower = file.name.toLowerCase();
  const extOk = /\.(jpg|jpeg|png|webp)$/i.test(nameLower);
  const mimeOk = !file.type || ALLOWED_MIME.has(file.type.toLowerCase());
  if (!extOk || !mimeOk) {
    return `Berkas "${file.name}" ditolak. Format gambar yang didukung hanya JPG/JPEG, PNG, dan WEBP.`;
  }
  if (file.size <= 0) {
    return `Berkas "${file.name}" kosong.`;
  }
  if (file.size > MAX_IMAGE_BYTES) {
    return `Ukuran "${file.name}" (${(file.size / 1024 / 1024).toFixed(2)} MB) melebihi batas 5 MB.`;
  }
  return null;
}

function readFileAsDataUrl(file: File): Promise<string> {
  return new Promise((resolve, reject) => {
    const reader = new FileReader();
    reader.onload = () => resolve(String(reader.result || ''));
    reader.onerror = () => reject(new Error(`Gagal membaca file ${file.name}`));
    reader.readAsDataURL(file);
  });
}

async function getAuthBearer(): Promise<string> {
  const user = auth.currentUser;
  if (!user) {
    throw new Error('Anda belum login akun Google pengelola.');
  }
  return user.getIdToken();
}

export async function uploadQuestionMedia(unit: UnitCode, file: File): Promise<MediaMetaItem> {
  const err = validateImageFile(file);
  if (err) throw new Error(err);

  const token = await getAuthBearer();
  const dataUrl = await readFileAsDataUrl(file);
  const resp = await fetch('/api/media/upload', {
    method: 'POST',
    headers: {
      'Content-Type': 'application/json',
      Authorization: `Bearer ${token}`,
    },
    body: JSON.stringify({
      unit,
      filename: file.name,
      dataUrl,
    }),
  });
  const payload = (await resp.json().catch(() => ({}))) as {
    ok?: boolean;
    item?: MediaMetaItem;
    error?: string;
  };
  if (!resp.ok || !payload.item) {
    throw new Error(payload.error || `Gagal mengunggah ${file.name} (HTTP ${resp.status}).`);
  }
  return payload.item;
}

export async function listUnitMedia(unit?: UnitCode): Promise<MediaMetaItem[]> {
  const user = auth.currentUser;
  if (!user) return [];
  const token = await user.getIdToken();
  const qs = unit ? `?unit=${encodeURIComponent(unit)}` : '';
  const resp = await fetch(`/api/media/list${qs}`, {
    headers: { Authorization: `Bearer ${token}` },
  });
  if (!resp.ok) return [];
  const payload = (await resp.json().catch(() => ({}))) as { items?: MediaMetaItem[] };
  return Array.isArray(payload.items) ? payload.items : [];
}

export async function deleteUnitMedia(unit: UnitCode, storedName: string): Promise<void> {
  const token = await getAuthBearer();
  const resp = await fetch(
    `/api/media/${encodeURIComponent(unit)}/${encodeURIComponent(storedName)}`,
    {
      method: 'DELETE',
      headers: { Authorization: `Bearer ${token}` },
    }
  );
  if (!resp.ok) {
    const payload = (await resp.json().catch(() => ({}))) as { error?: string };
    throw new Error(payload.error || `Gagal menghapus media (HTTP ${resp.status}).`);
  }
}

export function buildMediaFilenameMap(items: MediaMetaItem[]): Map<string, string> {
  const map = new Map<string, string>();
  // Older items overwritten by newer ones so newest uploaded wins on exact filename collisions
  const sortedAsc = [...items].sort((a, b) => a.uploadedAt.localeCompare(b.uploadedAt));
  for (const it of sortedAsc) {
    const origLower = it.originalName.trim().toLowerCase();
    const storedLower = it.storedName.trim().toLowerCase();
    if (origLower) {
      map.set(origLower, it.url);
      map.set(origLower.replace(/\.[^.]+$/, ''), it.url);
    }
    if (storedLower) {
      map.set(storedLower, it.url);
      map.set(storedLower.replace(/\.[^.]+$/, ''), it.url);
    }
  }
  return map;
}

interface ImageZoomModalProps {
  src: string | null;
  caption?: string;
  onClose: () => void;
}

export const ImageZoomModal: React.FC<ImageZoomModalProps> = ({ src, caption, onClose }) => {
  useEffect(() => {
    if (!src) return;
    const onKey = (e: KeyboardEvent) => {
      if (e.key === 'Escape') onClose();
    };
    window.addEventListener('keydown', onKey);
    return () => window.removeEventListener('keydown', onKey);
  }, [src, onClose]);

  if (!src) return null;

  return (
    <div
      className="fixed inset-0 z-[120] bg-slate-950/85 backdrop-blur-xs flex items-center justify-center p-3 sm:p-6 no-print"
      onClick={onClose}
      role="dialog"
      aria-modal="true"
      aria-label="Pratinjau Gambar Diperbesar"
    >
      <div
        className="relative max-w-5xl w-full max-h-[92vh] bg-white rounded-2xl border border-slate-200 p-3 sm:p-4 shadow-2xl flex flex-col items-center gap-3"
        onClick={(e) => e.stopPropagation()}
      >
        <div className="w-full flex items-center justify-between gap-2 border-b border-slate-200 pb-2">
          <div className="text-xs sm:text-sm font-bold text-slate-800 truncate">
            {caption || 'Perbesaran Gambar Soal'}
          </div>
          <button
            type="button"
            onClick={onClose}
            className="inline-flex items-center gap-1 px-3 py-1.5 rounded-lg bg-slate-100 hover:bg-slate-200 text-xs font-bold text-slate-800 cursor-pointer shrink-0"
          >
            <X className="w-3.5 h-3.5" />
            <span>Tutup</span>
          </button>
        </div>
        <div className="flex-1 w-full flex items-center justify-center overflow-auto bg-slate-50 rounded-xl p-2 min-h-[200px]">
          <img
            src={src}
            alt={caption || 'Gambar soal'}
            referrerPolicy="no-referrer"
            className="max-w-full max-h-[76vh] w-auto h-auto object-contain rounded-lg"
          />
        </div>
      </div>
    </div>
  );
};

interface QuestionMediaPickerProps {
  unit: UnitCode;
  label: string;
  value: string;
  onChange: (nextUrl: string) => void;
  mediaLibrary: MediaMetaItem[];
  onMediaUploaded: (item: MediaMetaItem) => void;
  onToast: (msg: string, isErr?: boolean) => void;
  compact?: boolean;
  disabled?: boolean;
}

export const QuestionMediaPicker: React.FC<QuestionMediaPickerProps> = ({
  unit,
  label,
  value,
  onChange,
  mediaLibrary,
  onMediaUploaded,
  onToast,
  compact = false,
  disabled = false,
}) => {
  const fileRef = useRef<HTMLInputElement | null>(null);
  const [uploading, setUploading] = useState(false);
  const [showUrlLibrary, setShowUrlLibrary] = useState(false);
  const [urlDraft, setUrlDraft] = useState('');
  const [zoomOpen, setZoomOpen] = useState(false);

  const handleFile = async (e: React.ChangeEvent<HTMLInputElement>) => {
    const file = e.target.files?.[0];
    e.target.value = '';
    if (!file) return;
    setUploading(true);
    try {
      const item = await uploadQuestionMedia(unit, file);
      onMediaUploaded(item);
      onChange(item.url);
      onToast(`Gambar "${item.originalName}" diunggah dan ditautkan.`);
    } catch (err) {
      onToast(err instanceof Error ? err.message : String(err), true);
    } finally {
      setUploading(false);
    }
  };

  const applyUrlDraft = () => {
    const cleaned = urlDraft.trim();
    if (!cleaned) {
      onChange('');
      setShowUrlLibrary(false);
      return;
    }
    if (!isValidMediaUrl(cleaned)) {
      onToast(
        'URL tidak valid. Gunakan tautan https:// atau jalur /media/... (bukan data base64).',
        true
      );
      return;
    }
    onChange(cleaned);
    setUrlDraft('');
    setShowUrlLibrary(false);
  };

  return (
    <div className={compact ? 'mt-1.5 space-y-1.5' : 'space-y-2'}>
      <div className="flex flex-wrap items-center justify-between gap-1.5">
        {!compact && <span className="text-xs font-semibold text-slate-700">{label}</span>}
        <div className="flex flex-wrap items-center gap-1.5">
          <button
            type="button"
            disabled={disabled || uploading}
            onClick={() => fileRef.current?.click()}
            className="inline-flex items-center gap-1 px-2 py-1 rounded-md border border-slate-200 bg-slate-50 hover:bg-slate-100 text-[11px] font-bold text-slate-700 cursor-pointer disabled:opacity-50"
          >
            <ImagePlus className="w-3.5 h-3.5 text-teal-700" />
            <span>
              {uploading ? 'Mengunggah...' : value ? 'Ganti Gambar' : compact ? 'Gambar' : 'Unggah Gambar'}
            </span>
          </button>
          <button
            type="button"
            disabled={disabled}
            onClick={() => {
              setUrlDraft(value || '');
              setShowUrlLibrary((v) => !v);
            }}
            className="inline-flex items-center gap-1 px-2 py-1 rounded-md border border-slate-200 bg-white hover:bg-slate-50 text-[11px] font-semibold text-slate-600 cursor-pointer disabled:opacity-50"
            title="Pilih dari Pustaka Media atau tempel URL gambar"
          >
            <Link2 className="w-3 h-3" />
            <span>{compact ? 'Pustaka' : 'URL / Pustaka Media'}</span>
          </button>
          {value && (
            <button
              type="button"
              disabled={disabled}
              onClick={() => onChange('')}
              className="inline-flex items-center gap-1 px-2 py-1 rounded-md border border-red-200 bg-red-50 hover:bg-red-100 text-[11px] font-bold text-red-700 cursor-pointer"
              title="Hapus gambar dari soal/opsi"
            >
              <X className="w-3 h-3" />
              <span>Hapus</span>
            </button>
          )}
        </div>
        <input
          ref={fileRef}
          type="file"
          accept=".jpg,.jpeg,.png,.webp,image/jpeg,image/png,image/webp"
          onChange={handleFile}
          className="hidden"
        />
      </div>

      {value && (
        <div className="flex items-center gap-2 p-1.5 rounded-lg border border-slate-200 bg-slate-50/80">
          <button
            type="button"
            onClick={() => setZoomOpen(true)}
            className="relative group rounded-md overflow-hidden border border-slate-200 bg-white shrink-0 cursor-pointer"
            title="Klik untuk memperbesar gambar"
          >
            <img
              src={value}
              alt={label}
              referrerPolicy="no-referrer"
              className={`${compact ? 'h-14 w-20' : 'h-24 w-36'} object-contain bg-white`}
            />
            <span className="absolute bottom-1 right-1 bg-slate-900/75 text-white rounded px-1 py-0.5 text-[9px] font-bold inline-flex items-center gap-0.5 opacity-90 group-hover:opacity-100">
              <ZoomIn className="w-2.5 h-2.5" />
            </span>
          </button>
          <div className="min-w-0 flex-1 text-[11px] text-slate-600">
            <div className="font-mono truncate text-slate-800">{value}</div>
            <div className="text-[10px] text-slate-400">Klik thumbnail untuk memperbesar</div>
          </div>
        </div>
      )}

      {showUrlLibrary && (
        <div className="rounded-xl border border-slate-200 bg-slate-50 p-2.5 space-y-2 text-xs">
          <div className="flex gap-1.5">
            <input
              type="url"
              value={urlDraft}
              onChange={(e) => setUrlDraft(e.target.value)}
              placeholder="Tempel URL gambar (https://... atau /media/...)"
              className="flex-1 min-w-0 px-2.5 py-1.5 border border-slate-200 rounded-lg text-xs bg-white"
            />
            <button
              type="button"
              onClick={applyUrlDraft}
              className="px-2.5 py-1.5 rounded-lg bg-teal-700 text-white text-[11px] font-bold cursor-pointer shrink-0"
            >
              Pakai
            </button>
          </div>
          {mediaLibrary.length > 0 && (
            <div className="space-y-1">
              <div className="text-[10px] font-bold uppercase text-slate-500">
                Pustaka Media {unit} ({mediaLibrary.length})
              </div>
              <div className="grid grid-cols-3 sm:grid-cols-4 gap-1.5 max-h-32 overflow-y-auto pr-1">
                {mediaLibrary.slice(0, 24).map((m) => (
                  <button
                    key={m.storedName}
                    type="button"
                    onClick={() => {
                      onChange(m.url);
                      setShowUrlLibrary(false);
                    }}
                    className={`p-1 rounded-lg border text-left cursor-pointer hover:border-teal-500 bg-white ${
                      value === m.url ? 'border-teal-600 ring-1 ring-teal-500' : 'border-slate-200'
                    }`}
                  >
                    <img
                      src={m.url}
                      alt={m.originalName}
                      referrerPolicy="no-referrer"
                      className="w-full h-12 object-contain rounded bg-slate-50"
                    />
                    <div className="text-[10px] truncate text-slate-700 mt-0.5 font-medium">
                      {m.originalName}
                    </div>
                  </button>
                ))}
              </div>
            </div>
          )}
        </div>
      )}

      {zoomOpen && (
        <ImageZoomModal src={value} caption={label} onClose={() => setZoomOpen(false)} />
      )}
    </div>
  );
};

interface BatchMediaUploaderProps {
  unit: UnitCode;
  mediaLibrary: MediaMetaItem[];
  loading: boolean;
  canDelete?: boolean;
  onRefresh: () => void;
  onMediaUploaded: (items: MediaMetaItem[]) => void;
  onMediaDeleted: (storedName: string) => void;
  onToast: (msg: string, isErr?: boolean) => void;
}

export const BatchMediaUploader: React.FC<BatchMediaUploaderProps> = ({
  unit,
  mediaLibrary,
  loading,
  canDelete = false,
  onRefresh,
  onMediaUploaded,
  onMediaDeleted,
  onToast,
}) => {
  const inputRef = useRef<HTMLInputElement | null>(null);
  const [uploading, setUploading] = useState(false);
  const [uploadProgress, setUploadProgress] = useState('');
  const [copiedName, setCopiedName] = useState<string | null>(null);
  const [zoomItem, setZoomItem] = useState<MediaMetaItem | null>(null);

  const handleMultiUpload = async (e: React.ChangeEvent<HTMLInputElement>) => {
    const files = Array.from(e.target.files || []);
    e.target.value = '';
    if (!files.length) return;

    setUploading(true);
    const uploaded: MediaMetaItem[] = [];
    const failed: string[] = [];
    try {
      for (let i = 0; i < files.length; i++) {
        setUploadProgress(`Mengunggah ${i + 1}/${files.length}: ${files[i].name}`);
        try {
          const item = await uploadQuestionMedia(unit, files[i]);
          uploaded.push(item);
        } catch (err) {
          failed.push(`${files[i].name}: ${err instanceof Error ? err.message : String(err)}`);
        }
      }
      if (uploaded.length) {
        onMediaUploaded(uploaded);
        onToast(`${uploaded.length} gambar berhasil diunggah ke Pustaka Media ${unit}.`);
      }
      if (failed.length) {
        onToast(failed.slice(0, 2).join(' | '), true);
      }
    } finally {
      setUploading(false);
      setUploadProgress('');
    }
  };

  const handleCopyFilename = async (origName: string) => {
    const ok = await copyTextUniversal(origName);
    if (ok) {
      setCopiedName(origName);
      setTimeout(() => setCopiedName(null), 1600);
    }
  };

  const handleDelete = async (item: MediaMetaItem) => {
    try {
      await deleteUnitMedia(unit, item.storedName);
      onMediaDeleted(item.storedName);
      onToast(`Gambar "${item.originalName}" dihapus dari Pustaka Media.`);
    } catch (err) {
      onToast(err instanceof Error ? err.message : String(err), true);
    }
  };

  return (
    <div className="rounded-xl border border-slate-200 bg-slate-50/90 p-3 space-y-2.5">
      <div className="flex flex-wrap items-center justify-between gap-2">
        <div>
          <div className="text-xs font-extrabold text-slate-900 flex items-center gap-1.5">
            <Images className="w-4 h-4 text-teal-700" />
            <span>Pustaka Media Soal {unit} (JPG / PNG / WEBP · Maks 5 MB)</span>
          </div>
          <p className="text-[11px] text-slate-500">
            Unggah gambar soal atau opsi di sini agar referensi nama file di Excel (misal{' '}
            <code className="px-1 rounded bg-white border border-slate-200">kapasitor.png</code>) terhubung otomatis.
          </p>
        </div>
        <div className="flex flex-wrap items-center gap-1.5">
          <button
            type="button"
            onClick={onRefresh}
            disabled={loading}
            className="inline-flex items-center gap-1 px-2.5 py-1.5 rounded-lg border border-slate-200 bg-white text-[11px] font-bold text-slate-700 hover:bg-slate-100 cursor-pointer disabled:opacity-50"
          >
            <RefreshCw className={`w-3.5 h-3.5 ${loading ? 'animate-spin' : ''}`} />
            <span>Segarkan</span>
          </button>
          <button
            type="button"
            disabled={uploading}
            onClick={() => inputRef.current?.click()}
            className="inline-flex items-center gap-1.5 px-3 py-1.5 rounded-lg bg-teal-700 hover:bg-teal-800 text-white text-[11px] font-bold cursor-pointer disabled:opacity-50"
          >
            <Upload className="w-3.5 h-3.5" />
            <span>{uploading ? uploadProgress || 'Mengunggah...' : 'Unggah Banyak Gambar'}</span>
          </button>
          <input
            ref={inputRef}
            type="file"
            multiple
            accept=".jpg,.jpeg,.png,.webp,image/jpeg,image/png,image/webp"
            onChange={handleMultiUpload}
            className="hidden"
          />
        </div>
      </div>

      {mediaLibrary.length === 0 ? (
        <div className="rounded-lg border border-dashed border-slate-300 bg-white p-3 text-center text-[11px] text-slate-500">
          Belum ada file gambar di Pustaka Media unit {unit}. Klik <strong>Unggah Banyak Gambar</strong> sebelum/saat mengimpor Excel bergambar.
        </div>
      ) : (
        <div className="grid grid-cols-2 sm:grid-cols-3 md:grid-cols-5 gap-2 max-h-52 overflow-y-auto pr-1">
          {mediaLibrary.map((m) => (
            <div
              key={m.storedName}
              className="rounded-lg border border-slate-200 bg-white p-1.5 flex flex-col gap-1"
            >
              <button
                type="button"
                onClick={() => setZoomItem(m)}
                className="relative group w-full h-16 bg-slate-50 rounded overflow-hidden flex items-center justify-center cursor-pointer"
                title="Klik untuk memperbesar"
              >
                <img
                  src={m.url}
                  alt={m.originalName}
                  referrerPolicy="no-referrer"
                  className="max-h-full max-w-full object-contain"
                />
              </button>
              <div className="text-[11px] font-semibold text-slate-800 truncate" title={m.originalName}>
                {m.originalName}
              </div>
              <div className="flex items-center justify-between gap-1">
                <button
                  type="button"
                  onClick={() => void handleCopyFilename(m.originalName)}
                  className="inline-flex items-center gap-1 px-1.5 py-0.5 rounded bg-slate-100 hover:bg-slate-200 text-[10px] font-bold text-slate-700 cursor-pointer"
                  title="Salin nama file untuk kolom Excel"
                >
                  {copiedName === m.originalName ? (
                    <>
                      <Check className="w-2.5 h-2.5 text-emerald-700" />
                      <span>Disalin</span>
                    </>
                  ) : (
                    <>
                      <Copy className="w-2.5 h-2.5" />
                      <span>Salin Nama</span>
                    </>
                  )}
                </button>
                {canDelete && (
                  <button
                    type="button"
                    onClick={() => void handleDelete(m)}
                    className="p-1 rounded text-red-600 hover:bg-red-50 cursor-pointer"
                    title="Hapus file gambar"
                  >
                    <Trash2 className="w-3 h-3" />
                  </button>
                )}
              </div>
            </div>
          ))}
        </div>
      )}

      {zoomItem && (
        <ImageZoomModal
          src={zoomItem.url}
          caption={`${zoomItem.originalName} (${Math.round(zoomItem.size / 1024)} KB)`}
          onClose={() => setZoomItem(null)}
        />
      )}
    </div>
  );
};
