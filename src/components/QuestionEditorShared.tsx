import React, { useRef, useState } from 'react';
import {
  AlertTriangle,
  CheckCircle2,
  FileSpreadsheet,
  Images,
  RefreshCw,
  XCircle,
} from 'lucide-react';
import {
  clampInt,
  OPT_KEYS,
  type QuestionType,
  sanitizeMediaUrl,
  type UnitCode,
} from '../types';
import {
  exportExcelTemplate,
  type ExcelRowIssue,
  type ParsedExcelQuestion,
} from '../utils/tkaActions';
import {
  BatchMediaUploader,
  ImageZoomModal,
  type MediaMetaItem,
  QuestionMediaPicker,
} from './MediaManager';

export interface UnifiedQuestionFormProps {
  unit: UnitCode;
  sectionLabel: string;
  targetLabel: string;
  editQId: string | null;
  qExternalId: string;
  setQExternalId: (v: string) => void;
  qType: QuestionType;
  setQType: (v: QuestionType) => void;
  qText: string;
  setQText: (v: string) => void;
  qImageUrl: string;
  setQImageUrl: (v: string) => void;
  qOpts: string[];
  setQOpts: (v: string[]) => void;
  qOptImages: string[];
  setQOptImages: (v: string[]) => void;
  useFiveOpts: boolean;
  setUseFiveOpts: (v: boolean) => void;
  qAns: number;
  setQAns: (v: number) => void;
  qCorrectAnswers: number[];
  setQCorrectAnswers: React.Dispatch<React.SetStateAction<number[]>>;
  qExplanation: string;
  setQExplanation: (v: string) => void;
  qWeight: number;
  setQWeight: (v: number) => void;
  qSource: string;
  setQSource: (v: string) => void;
  mediaLibrary: MediaMetaItem[];
  onMediaUploaded: (item: MediaMetaItem) => void;
  savingQ: boolean;
  checkBusy: boolean;
  effectiveEditDeny: string;
  onSave: () => void | Promise<void>;
  onCancelEdit: () => void;
  onToast: (msg: string, isErr?: boolean) => void;
}

export const UnifiedQuestionForm: React.FC<UnifiedQuestionFormProps> = ({
  unit,
  sectionLabel,
  targetLabel,
  editQId,
  qExternalId,
  setQExternalId,
  qType,
  setQType,
  qText,
  setQText,
  qImageUrl,
  setQImageUrl,
  qOpts,
  setQOpts,
  qOptImages,
  setQOptImages,
  useFiveOpts,
  setUseFiveOpts,
  qAns,
  setQAns,
  qCorrectAnswers,
  setQCorrectAnswers,
  qExplanation,
  setQExplanation,
  qWeight,
  setQWeight,
  qSource,
  setQSource,
  mediaLibrary,
  onMediaUploaded,
  savingQ,
  checkBusy,
  effectiveEditDeny,
  onSave,
  onCancelEdit,
  onToast,
}) => {
  const optLabels = useFiveOpts ? OPT_KEYS.slice(0, 5) : OPT_KEYS.slice(0, 4);

  return (
    <div className="bg-white border border-slate-200 rounded-2xl p-4 space-y-3 shadow-sm">
      <div className="flex flex-wrap items-center justify-between gap-2">
        <div>
          <h3 className="text-sm font-extrabold text-slate-900">{sectionLabel}</h3>
          <p className="text-xs text-slate-500">
            Target aktif: <strong>{targetLabel}</strong>
          </p>
        </div>
        <div className="flex flex-wrap items-center gap-3">
          <select
            value={qType}
            onChange={(e) => {
              const nt = e.target.value as QuestionType;
              setQType(nt);
              if (nt === 'pg_kompleks') {
                setQCorrectAnswers([clampInt(qAns, 0, 4)]);
              } else if (nt === 'benar_salah') {
                setQCorrectAnswers([1, 0, 0, 0, 0]);
              }
            }}
            className="px-2.5 py-1.5 border border-slate-200 rounded-lg text-xs font-bold bg-white"
          >
            <option value="pg">Pilihan Ganda Biasa (PGB)</option>
            <option value="pg_kompleks">Pilihan Ganda Kompleks (PGK)</option>
            <option value="benar_salah">Pernyataan Benar / Salah (BS)</option>
          </select>
          <label className="inline-flex items-center gap-2 text-xs font-semibold text-slate-700 cursor-pointer">
            <input
              type="checkbox"
              checked={useFiveOpts}
              onChange={(e) => setUseFiveOpts(e.target.checked)}
            />
            {qType === 'benar_salah' ? '5 Pernyataan (A–E)' : 'Aktifkan Opsi E (5 Opsi)'}
          </label>
        </div>
      </div>

      <div className="grid grid-cols-1 sm:grid-cols-3 gap-2.5">
        <div>
          <label className="block text-[11px] font-semibold text-slate-600 mb-1">
            ID Soal (Opsional)
          </label>
          <input
            type="text"
            maxLength={64}
            value={qExternalId}
            onChange={(e) => setQExternalId(e.target.value)}
            placeholder="Misal: SMKS-ELK-001"
            className="w-full px-3 py-1.5 border border-slate-200 rounded-lg text-xs"
          />
        </div>
        <div>
          <label className="block text-[11px] font-semibold text-slate-600 mb-1">
            Bobot Nilai Soal
          </label>
          <input
            type="number"
            min={0.5}
            max={100}
            step={0.5}
            value={qWeight}
            onChange={(e) => setQWeight(Math.max(0.5, Math.min(100, Number(e.target.value) || 1)))}
            className="w-full px-3 py-1.5 border border-slate-200 rounded-lg text-xs"
          />
        </div>
        <div>
          <label className="block text-[11px] font-semibold text-slate-600 mb-1">
            Sumber Soal (Opsional)
          </label>
          <input
            type="text"
            maxLength={200}
            value={qSource}
            onChange={(e) => setQSource(e.target.value)}
            placeholder="Misal: Modul TKA / Bank Soal Produktif"
            className="w-full px-3 py-1.5 border border-slate-200 rounded-lg text-xs"
          />
        </div>
      </div>

      <div>
        <label className="block text-xs font-semibold text-slate-700 mb-1">Teks Pertanyaan</label>
        <textarea
          rows={3}
          value={qText}
          onChange={(e) => setQText(e.target.value)}
          placeholder="Ketik pertanyaan soal di sini..."
          className="w-full px-3 py-2 border border-slate-200 rounded-lg text-sm"
        />
      </div>

      <div className="rounded-xl border border-slate-200 bg-slate-50/50 p-3">
        <QuestionMediaPicker
          unit={unit}
          label="Gambar Pertanyaan (Opsional · JPG / PNG / WEBP)"
          value={qImageUrl}
          onChange={setQImageUrl}
          mediaLibrary={mediaLibrary}
          onMediaUploaded={onMediaUploaded}
          onToast={onToast}
          disabled={Boolean(effectiveEditDeny)}
        />
      </div>

      <div
        className={`grid grid-cols-1 sm:grid-cols-2 ${
          useFiveOpts ? 'lg:grid-cols-5' : 'lg:grid-cols-4'
        } gap-2.5`}
      >
        {optLabels.map((lbl, idx) => (
          <div key={lbl} className="rounded-xl border border-slate-200 bg-white p-2.5">
            <label className="block text-xs font-semibold text-slate-700 mb-1">
              {qType === 'benar_salah' ? `Pernyataan ${lbl}` : `Pilihan ${lbl}`}
            </label>
            <input
              type="text"
              value={qOpts[idx] || ''}
              onChange={(e) => {
                const next = [...qOpts];
                next[idx] = e.target.value;
                setQOpts(next);
              }}
              placeholder={
                qType === 'benar_salah'
                  ? `Teks pernyataan ${lbl}...`
                  : `Teks opsi ${lbl} (atau kosong jika gambar)`
              }
              className="w-full px-2.5 py-1.5 border border-slate-200 rounded-lg text-xs"
            />
            <QuestionMediaPicker
              unit={unit}
              label={`Gambar ${qType === 'benar_salah' ? 'Pernyataan' : 'Opsi'} ${lbl}`}
              value={qOptImages[idx] || ''}
              onChange={(url) => {
                const next = [...qOptImages];
                while (next.length < 5) next.push('');
                next[idx] = url;
                setQOptImages(next);
              }}
              mediaLibrary={mediaLibrary}
              onMediaUploaded={onMediaUploaded}
              onToast={onToast}
              compact
              disabled={Boolean(effectiveEditDeny)}
            />
          </div>
        ))}
      </div>

      <div>
        <label className="block text-xs font-semibold text-slate-700 mb-1">Pembahasan (Opsional)</label>
        <textarea
          rows={2}
          maxLength={2000}
          value={qExplanation}
          onChange={(e) => setQExplanation(e.target.value)}
          placeholder="Tuliskan penjelasan/pembahasan jawaban benar jika diperlukan..."
          className="w-full px-3 py-2 border border-slate-200 rounded-lg text-xs bg-slate-50/70"
        />
      </div>

      <div className="flex flex-wrap items-end gap-3 pt-1">
        {qType === 'pg' && (
          <div>
            <label className="block text-xs font-semibold text-slate-700 mb-1">Kunci Jawaban Benar</label>
            <select
              value={qAns}
              onChange={(e) => setQAns(Number(e.target.value))}
              className="px-3 py-2 border border-slate-200 rounded-lg text-sm bg-white font-semibold"
            >
              {optLabels.map((lbl, idx) => (
                <option key={lbl} value={idx}>
                  Opsi {lbl}
                </option>
              ))}
            </select>
          </div>
        )}

        {qType === 'pg_kompleks' && (
          <div>
            <label className="block text-xs font-semibold text-slate-700 mb-1">
              Kunci Jawaban Benar PGK (Pilih &ge;1)
            </label>
            <div className="flex flex-wrap gap-2">
              {optLabels.map((lbl, idx) => {
                const checked = qCorrectAnswers.includes(idx);
                return (
                  <label
                    key={lbl}
                    className={`inline-flex items-center gap-1.5 px-2.5 py-1.5 rounded-lg border text-xs font-bold cursor-pointer ${
                      checked
                        ? 'bg-emerald-50 border-emerald-400 text-emerald-900'
                        : 'bg-white border-slate-200 text-slate-700'
                    }`}
                  >
                    <input
                      type="checkbox"
                      checked={checked}
                      onChange={(e) => {
                        setQCorrectAnswers((prev) =>
                          e.target.checked
                            ? Array.from(new Set([...prev, idx])).sort((a, b) => a - b)
                            : prev.filter((x) => x !== idx)
                        );
                      }}
                    />
                    <span>{lbl}</span>
                  </label>
                );
              })}
            </div>
          </div>
        )}

        {qType === 'benar_salah' && (
          <div>
            <label className="block text-xs font-semibold text-slate-700 mb-1">
              Kunci Benar / Salah per Pernyataan
            </label>
            <div className="flex flex-wrap gap-2">
              {optLabels.map((lbl, idx) => {
                const val = qCorrectAnswers[idx] === 1 ? 1 : 0;
                return (
                  <div
                    key={lbl}
                    className="inline-flex items-center gap-1 px-2 py-1 rounded-lg border border-slate-200 bg-slate-50 text-xs"
                  >
                    <span className="font-bold text-slate-700">{lbl}:</span>
                    <select
                      value={val}
                      onChange={(e) => {
                        const v: 0 | 1 = Number(e.target.value) === 1 ? 1 : 0;
                        setQCorrectAnswers((prev) => {
                          const next = Array.from({ length: 5 }, (_, k) => (prev[k] === 1 ? 1 : 0));
                          next[idx] = v;
                          return next;
                        });
                      }}
                      className="bg-white border border-slate-200 rounded px-1.5 py-0.5 font-semibold"
                    >
                      <option value={1}>Benar</option>
                      <option value={0}>Salah</option>
                    </select>
                  </div>
                );
              })}
            </div>
          </div>
        )}

        <button
          type="button"
          disabled={savingQ || checkBusy}
          onClick={() => void onSave()}
          className={`px-4 py-2 rounded-lg text-xs font-bold bg-teal-700 text-white hover:bg-teal-800 disabled:opacity-50 cursor-pointer h-[38px] ${
            effectiveEditDeny ? 'role-locked' : ''
          }`}
        >
          {checkBusy
            ? 'Memeriksa Firebase...'
            : savingQ
            ? 'Menyimpan...'
            : editQId
            ? 'Periksa & Simpan Edit ke Firebase'
            : 'SIMPAN KE FIREBASE'}
        </button>

        {editQId && (
          <button
            type="button"
            onClick={onCancelEdit}
            className="px-4 py-2 rounded-lg text-xs font-bold bg-slate-100 border border-slate-200 text-slate-800 cursor-pointer h-[38px]"
          >
            Batal Edit
          </button>
        )}
      </div>
    </div>
  );
};

interface UnifiedExcelImportCardProps {
  unit: UnitCode;
  sectionLabel: string;
  effectiveEditDeny: string;
  excelDisabledBySa: boolean;
  canDel: boolean;
  mediaLibrary: MediaMetaItem[];
  mediaLoading: boolean;
  canDeleteMedia: boolean;
  onRefreshMedia: () => void;
  onMediaUploaded: (items: MediaMetaItem[]) => void;
  onMediaDeleted: (storedName: string) => void;
  excelFileName: string;
  excelParsedQs: ParsedExcelQuestion[];
  excelErrors: ExcelRowIssue[];
  excelWarnings: ExcelRowIssue[];
  excelMode: 'append' | 'replace';
  setExcelMode: (m: 'append' | 'replace') => void;
  importingExcel: boolean;
  checkBusy: boolean;
  onSelectExcelFile: (file: File) => void | Promise<void>;
  onRematchMedia: () => void | Promise<void>;
  onUpdateParsedRow: (index: number, patch: Partial<ParsedExcelQuestion>) => void;
  onSaveExcel: () => void | Promise<void>;
  onCancelExcel: () => void;
  onDeniedAction: (reason: string) => void;
  onToast: (msg: string, isErr?: boolean) => void;
  guardAction: (denyReason: string, fn: () => void | Promise<void>) => void;
}

function questionTypeTag(qt?: QuestionType) {
  if (qt === 'pg_kompleks') {
    return { label: 'PGK', cls: 'bg-indigo-50 text-indigo-800 border-indigo-200' };
  }
  if (qt === 'benar_salah') {
    return { label: 'BS', cls: 'bg-amber-50 text-amber-900 border-amber-200' };
  }
  return { label: 'PGB', cls: 'bg-teal-50 text-teal-800 border-teal-200' };
}

export const UnifiedExcelImportCard: React.FC<UnifiedExcelImportCardProps> = ({
  unit,
  sectionLabel,
  effectiveEditDeny,
  excelDisabledBySa,
  canDel,
  mediaLibrary,
  mediaLoading,
  canDeleteMedia,
  onRefreshMedia,
  onMediaUploaded,
  onMediaDeleted,
  excelFileName,
  excelParsedQs,
  excelErrors,
  excelWarnings,
  excelMode,
  setExcelMode,
  importingExcel,
  checkBusy,
  onSelectExcelFile,
  onRematchMedia,
  onUpdateParsedRow,
  onSaveExcel,
  onCancelExcel,
  onDeniedAction,
  onToast,
  guardAction,
}) => {
  const fileRef = useRef<HTMLInputElement | null>(null);
  const [showMediaLibrary, setShowMediaLibrary] = useState(false);
  const [zoomImg, setZoomImg] = useState<{ src: string; caption: string } | null>(null);

  const unresolvedCount = excelParsedQs.reduce(
    (acc, q) => acc + (q.mediaRefsUnresolved?.length || 0),
    0
  );

  return (
    <div className="bg-white border border-slate-200 rounded-2xl p-4 shadow-sm space-y-3">
      <div className="flex flex-wrap items-center justify-between gap-3">
        <div>
          <h3 className="text-sm font-extrabold text-slate-900 flex items-center gap-1.5">
            <FileSpreadsheet className="w-4 h-4 text-teal-700" />
            <span>{sectionLabel}</span>
          </h3>
          <p className="text-xs text-slate-500">
            Satu template terpadu untuk <strong>PGB</strong>, <strong>PGK</strong>, <strong>Benar/Salah (BS)</strong>, dan <strong>Soal/Opsi Bergambar</strong> (sheet <code className="text-[11px]">INPUT_SOAL</code> + <code className="text-[11px]">PERNYATAAN_BS</code>).
          </p>
        </div>
        <div className="flex flex-wrap gap-2">
          <button
            type="button"
            onClick={() => setShowMediaLibrary((v) => !v)}
            className={`inline-flex items-center gap-1.5 px-3 py-2 rounded-lg text-xs font-bold border cursor-pointer ${
              showMediaLibrary
                ? 'bg-teal-50 border-teal-400 text-teal-900'
                : 'bg-slate-50 border-slate-200 text-slate-700 hover:bg-slate-100'
            }`}
          >
            <Images className="w-3.5 h-3.5 text-teal-700" />
            <span>Pustaka Media ({mediaLibrary.length})</span>
          </button>
          <button
            type="button"
            onClick={exportExcelTemplate}
            className="px-3 py-2 rounded-lg text-xs font-bold bg-slate-100 border border-slate-200 text-slate-800 hover:bg-slate-200 cursor-pointer"
          >
            Unduh Template Excel Terpadu (.xlsx)
          </button>
          <button
            type="button"
            onClick={() =>
              guardAction(
                effectiveEditDeny ||
                  (excelDisabledBySa
                    ? 'Fitur Impor Excel/CSV sedang dinonaktifkan sementara oleh Super Admin'
                    : ''),
                () => fileRef.current?.click()
              )
            }
            className={`px-3 py-2 rounded-lg text-xs font-bold bg-teal-700 text-white hover:bg-teal-800 cursor-pointer ${
              effectiveEditDeny || excelDisabledBySa ? 'role-locked' : ''
            }`}
          >
            Pilih File Excel / CSV
          </button>
          <input
            ref={fileRef}
            type="file"
            accept=".xlsx,.xls,.csv,.ods"
            onChange={(e) => {
              const f = e.target.files?.[0];
              e.target.value = '';
              if (f) void onSelectExcelFile(f);
            }}
            className="hidden"
          />
        </div>
      </div>

      {showMediaLibrary && (
        <BatchMediaUploader
          unit={unit}
          mediaLibrary={mediaLibrary}
          loading={mediaLoading}
          canDelete={canDeleteMedia}
          onRefresh={onRefreshMedia}
          onMediaUploaded={(items) => {
            onMediaUploaded(items);
          }}
          onMediaDeleted={onMediaDeleted}
          onToast={onToast}
        />
      )}

      {(excelErrors.length > 0 || excelWarnings.length > 0) && (
        <div className="space-y-2">
          {excelErrors.length > 0 && (
            <div className="rounded-xl border border-red-200 bg-red-50 p-3 space-y-1 text-xs text-red-900">
              <div className="font-extrabold flex items-center gap-1.5">
                <XCircle className="w-4 h-4 text-red-700 shrink-0" />
                <span>Ditemukan {excelErrors.length} kesalahan baris Excel yang perlu diperbaiki:</span>
              </div>
              <ul className="list-disc pl-5 max-h-32 overflow-y-auto space-y-0.5 text-[11px]">
                {excelErrors.map((er, i) => (
                  <li key={i}>
                    <strong>
                      [{er.sheet} Baris {er.row}
                      {er.idSoal ? ` · ${er.idSoal}` : ''}]
                    </strong>{' '}
                    {er.message}
                  </li>
                ))}
              </ul>
            </div>
          )}

          {excelWarnings.length > 0 && (
            <div className="rounded-xl border border-amber-200 bg-amber-50 p-3 space-y-1.5 text-xs text-amber-950">
              <div className="flex flex-wrap items-center justify-between gap-2">
                <div className="font-extrabold flex items-center gap-1.5">
                  <AlertTriangle className="w-4 h-4 text-amber-700 shrink-0" />
                  <span>{excelWarnings.length} peringatan pemeriksaan file Excel:</span>
                </div>
                {unresolvedCount > 0 && (
                  <button
                    type="button"
                    onClick={() => void onRematchMedia()}
                    className="inline-flex items-center gap-1 px-2.5 py-1 rounded-lg bg-white border border-amber-300 text-[11px] font-bold text-amber-950 hover:bg-amber-100 cursor-pointer"
                  >
                    <RefreshCw className="w-3 h-3" />
                    <span>Cocokkan Ulang Media</span>
                  </button>
                )}
              </div>
              <ul className="list-disc pl-5 max-h-28 overflow-y-auto space-y-0.5 text-[11px]">
                {excelWarnings.map((w, i) => (
                  <li key={i}>
                    <strong>
                      [{w.sheet} Baris {w.row}
                      {w.idSoal ? ` · ${w.idSoal}` : ''}]
                    </strong>{' '}
                    {w.message}
                  </li>
                ))}
              </ul>
            </div>
          )}
        </div>
      )}

      {excelParsedQs.length > 0 && (
        <div className="pt-2 border-t border-slate-200 space-y-2.5">
          <div className="flex flex-wrap items-center justify-between gap-2">
            <div className="text-xs text-slate-700 font-semibold flex flex-wrap items-center gap-2">
              <CheckCircle2 className="w-4 h-4 text-emerald-600" />
              <span>
                {excelFileName} · <strong>{excelParsedQs.length}</strong> soal valid siap diperiksa &amp; disimpan (dapat diedit langsung di tabel pratinjau)
              </span>
            </div>
            <div className="flex flex-wrap gap-2">
              <select
                value={excelMode}
                onChange={(e) => {
                  const m = e.target.value as 'append' | 'replace';
                  if (m === 'replace' && !canDel) {
                    onDeniedAction('Ganti semua soal hanya diizinkan untuk Admin Unit / Super Admin');
                    return;
                  }
                  setExcelMode(m);
                }}
                className="px-2.5 py-1.5 border border-slate-200 rounded-lg text-xs bg-white"
              >
                <option value="append">Periksa &amp; Tambahkan Soal Baru</option>
                {canDel && <option value="replace">Ganti Semua Soal Mapel Ini</option>}
              </select>
              <button
                type="button"
                disabled={importingExcel || checkBusy}
                onClick={() => void onSaveExcel()}
                className="px-3 py-1.5 rounded-lg text-xs font-bold bg-green-600 text-white hover:bg-green-700 disabled:opacity-50 cursor-pointer"
              >
                {checkBusy
                  ? 'Memeriksa Firebase...'
                  : importingExcel
                  ? 'Menyimpan...'
                  : 'SIMPAN KE FIREBASE'}
              </button>
              <button
                type="button"
                onClick={onCancelExcel}
                className="px-3 py-1.5 rounded-lg text-xs font-bold bg-slate-100 border border-slate-200 text-slate-800 cursor-pointer"
              >
                Batal
              </button>
            </div>
          </div>

          <div className="max-h-80 overflow-auto border border-slate-200 rounded-xl">
            <table className="w-full text-xs border-collapse">
              <thead>
                <tr className="bg-slate-100 text-slate-700 text-left sticky top-0 z-10">
                  <th className="px-2.5 py-2 w-10">No</th>
                  <th className="px-2.5 py-2 w-24">Jenis &amp; Bobot</th>
                  <th className="px-2.5 py-2 min-w-[240px]">Pertanyaan &amp; Gambar</th>
                  <th className="px-2.5 py-2 min-w-[240px]">Pilihan / Pernyataan &amp; Kunci</th>
                </tr>
              </thead>
              <tbody className="divide-y divide-slate-200 bg-white">
                {excelParsedQs.slice(0, 60).map((q, idx) => {
                  const qt = q.questionType || 'pg';
                  const tag = questionTypeTag(qt);
                  const corrArr = Array.isArray(q.correctAnswers) ? q.correctAnswers : [q.answer];
                  return (
                    <tr key={idx} className="align-top">
                      <td className="px-2.5 py-2 font-mono text-slate-600">{idx + 1}</td>
                      <td className="px-2.5 py-2 space-y-1">
                        <span className={`inline-block px-2 py-0.5 rounded border text-[10px] font-extrabold ${tag.cls}`}>
                          {tag.label}
                        </span>
                        {q.externalId && (
                          <div className="text-[10px] font-mono text-slate-500 truncate max-w-[90px]" title={q.externalId}>
                            {q.externalId}
                          </div>
                        )}
                        <label className="block text-[10px] text-slate-500">
                          Bobot:
                          <input
                            type="number"
                            min={0.5}
                            max={100}
                            step={0.5}
                            value={q.weight ?? 1}
                            onChange={(e) =>
                              onUpdateParsedRow(idx, {
                                weight: Math.max(0.5, Math.min(100, Number(e.target.value) || 1)),
                              })
                            }
                            className="ml-1 w-12 px-1 py-0.5 border border-slate-200 rounded text-[11px]"
                          />
                        </label>
                      </td>
                      <td className="px-2.5 py-2 space-y-1.5">
                        <textarea
                          rows={2}
                          value={q.text}
                          onChange={(e) => onUpdateParsedRow(idx, { text: e.target.value })}
                          className="w-full px-2 py-1 border border-slate-200 rounded-md text-xs"
                        />
                        {q.questionImageUrl ? (
                          <div className="flex items-center gap-2">
                            <button
                              type="button"
                              onClick={() =>
                                setZoomImg({
                                  src: q.questionImageUrl!,
                                  caption: `Gambar Soal #${idx + 1}`,
                                })
                              }
                              className="cursor-pointer border border-slate-200 rounded p-0.5 bg-slate-50"
                            >
                              <img
                                src={q.questionImageUrl}
                                alt={`Soal ${idx + 1}`}
                                referrerPolicy="no-referrer"
                                className="h-12 w-20 object-contain"
                              />
                            </button>
                            <button
                              type="button"
                              onClick={() => onUpdateParsedRow(idx, { questionImageUrl: '' })}
                              className="text-[10px] font-bold text-red-700 hover:underline cursor-pointer"
                            >
                              Hapus gambar
                            </button>
                          </div>
                        ) : q.mediaRefsUnresolved?.length ? (
                          <div className="text-[10px] text-amber-800 bg-amber-50 border border-amber-200 rounded px-2 py-1">
                            Media belum terunggah: {q.mediaRefsUnresolved.join(', ')}
                          </div>
                        ) : null}
                        <input
                          type="url"
                          value={q.questionImageUrl || ''}
                          onChange={(e) => {
                            const val = e.target.value.trim();
                            onUpdateParsedRow(idx, {
                              questionImageUrl: val ? sanitizeMediaUrl(val) || val : '',
                            });
                          }}
                          placeholder="URL gambar soal opsional (/media/... atau https://...)"
                          className="w-full px-2 py-1 border border-slate-200 rounded text-[11px] font-mono text-slate-600"
                        />
                      </td>
                      <td className="px-2.5 py-2 space-y-1">
                        {q.options.map((op, oi) => {
                          const opImg = q.optionImages?.[oi] || '';
                          const isKey =
                            qt === 'benar_salah'
                              ? corrArr[oi] === 1
                              : qt === 'pg_kompleks'
                              ? corrArr.includes(oi)
                              : oi === q.answer;
                          const bsTag = qt === 'benar_salah' ? (corrArr[oi] === 1 ? 'BENAR' : 'SALAH') : '';
                          return (
                            <div
                              key={oi}
                              className={`flex items-center gap-1.5 px-1.5 py-0.5 rounded ${
                                qt !== 'benar_salah' && isKey
                                  ? 'bg-emerald-50 text-emerald-900 font-semibold'
                                  : ''
                              }`}
                            >
                              <span className="font-mono text-[11px] font-bold shrink-0">
                                {OPT_KEYS[oi] || oi + 1}.
                              </span>
                              <span className="flex-1 min-w-0 break-words">
                                {op || (opImg ? '(Gambar Opsi)' : '-')}
                              </span>
                              {opImg && (
                                <button
                                  type="button"
                                  onClick={() =>
                                    setZoomImg({
                                      src: opImg,
                                      caption: `Opsi ${OPT_KEYS[oi] || oi + 1} Soal #${idx + 1}`,
                                    })
                                  }
                                  className="cursor-pointer shrink-0 border border-slate-200 rounded bg-white"
                                >
                                  <img
                                    src={opImg}
                                    alt={`Opsi ${OPT_KEYS[oi]}`}
                                    referrerPolicy="no-referrer"
                                    className="h-8 w-12 object-contain"
                                  />
                                </button>
                              )}
                              {qt === 'benar_salah' ? (
                                <span
                                  className={`px-1.5 py-0.5 rounded text-[10px] font-bold shrink-0 ${
                                    corrArr[oi] === 1
                                      ? 'bg-emerald-100 text-emerald-900'
                                      : 'bg-rose-100 text-rose-900'
                                  }`}
                                >
                                  {bsTag}
                                </span>
                              ) : (
                                isKey && <span className="text-[11px] font-extrabold text-emerald-700">✓</span>
                              )}
                            </div>
                          );
                        })}
                      </td>
                    </tr>
                  );
                })}
              </tbody>
            </table>
          </div>
        </div>
      )}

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
