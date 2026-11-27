import {
  collection,
  doc,
  getDocs,
  query,
  serverTimestamp,
  setDoc,
  where,
} from 'firebase/firestore';
import * as XLSX from 'xlsx';
import { auth, db, handleFirestoreError, OperationType } from '../firebase';
import {
  clampInt,
  clampStr,
  UNITS,
  type DapodikCategory,
  type DapodikConfig,
  type DapodikCounts,
  type DapodikGtk,
  type DapodikRombel,
  type DapodikSarpras,
  type DapodikSiswa,
  type DapodikSyncSource,
  type UnitCode,
} from '../types';
import { commitOpsChunked } from './tkaActions';

function safeExternalId(raw: unknown, fallbackPrefix: string, idx: number): string {
  const cleaned = String(raw ?? '')
    .trim()
    .replace(/[^a-zA-Z0-9_-]+/g, '_')
    .replace(/^_+|_+$/g, '')
    .slice(0, 96);
  if (cleaned) return cleaned;
  return `${fallbackPrefix}_${idx + 1}`;
}

function stableHash(str: string): string {
  let h = 2166136261;
  for (let i = 0; i < str.length; i++) {
    h ^= str.charCodeAt(i);
    h = Math.imul(h, 16777619);
  }
  return (h >>> 0).toString(36);
}

function pickStr(row: Record<string, unknown>, keys: string[]): string {
  for (const k of keys) {
    if (k in row && row[k] !== undefined && row[k] !== null && String(row[k]).trim() !== '') {
      return String(row[k]).trim();
    }
  }
  const lowerMap = new Map<string, unknown>();
  for (const [rk, rv] of Object.entries(row)) {
    lowerMap.set(rk.trim().toLowerCase().replace(/\s+/g, '_'), rv);
  }
  for (const k of keys) {
    const lk = k.trim().toLowerCase().replace(/\s+/g, '_');
    const v = lowerMap.get(lk);
    if (v !== undefined && v !== null && String(v).trim() !== '') {
      return String(v).trim();
    }
  }
  return '';
}

function pickNum(row: Record<string, unknown>, keys: string[], fallback = 0): number {
  const s = pickStr(row, keys).replace(/,/g, '.');
  const n = Number(s);
  return Number.isFinite(n) ? n : fallback;
}

export function normalizeGender(raw: string): string {
  const s = String(raw || '').trim().toUpperCase();
  if (!s) return '';
  if (s === 'L' || s.startsWith('LAKI') || s === 'M' || s === 'MALE') return 'L';
  if (s === 'P' || s.startsWith('PEREMPUAN') || s === 'W' || s === 'F' || s === 'FEMALE') return 'P';
  return clampStr(raw, 16);
}

export function mapDapodikTingkatToUnitKelas(unit: UnitCode, rawTingkat: string, rawRombel = ''): string {
  const validClasses = Object.keys(UNITS[unit]?.classes || {});
  const t = String(rawTingkat || '').trim().toUpperCase();
  const r = String(rawRombel || '').trim().toUpperCase();

  const candidates: string[] = [];
  if (t) candidates.push(t);
  const numMatch = /\b(12|11|10|9|8|7|6|5|4|3|2|1)\b/.exec(t || r);
  if (numMatch) {
    const n = numMatch[1];
    const romanMap: Record<string, string> = {
      '1': 'I',
      '2': 'II',
      '3': 'III',
      '4': 'IV',
      '5': 'V',
      '6': 'VI',
      '7': 'VII',
      '8': 'VIII',
      '9': 'IX',
      '10': 'X',
      '11': 'XI',
      '12': 'XII',
    };
    if (romanMap[n]) candidates.push(romanMap[n]);
  }
  const romMatch = /\b(XII|XI|X|IX|VIII|VII|VI|V|IV|III|II|I)\b/.exec(r || t);
  if (romMatch) candidates.push(romMatch[1]);

  for (const c of candidates) {
    if (validClasses.includes(c)) return c;
  }
  return clampStr(rawTingkat, 24);
}

export function normalizeGtkRecords(
  rows: Array<Record<string, unknown>>,
  unit: UnitCode,
  syncSource: DapodikSyncSource,
  actorId: string,
  syncedAt = Date.now()
): DapodikGtk[] {
  const out: DapodikGtk[] = [];
  const seenIds = new Set<string>();

  rows.forEach((row, idx) => {
    const nama = clampStr(pickStr(row, ['nama', 'nama_ptk', 'nama_guru', 'nama_lengkap']), 140);
    if (!nama) return;

    const rawId = pickStr(row, ['ptk_id', 'ptk_terdaftar_id', 'id_ptk', 'nuptk', 'nip', 'nik', 'id']);
    const baseExt = safeExternalId(
      rawId || `gtk_${stableHash(`${unit}_${nama}_${pickStr(row, ['nuptk', 'nip', 'tanggal_lahir'])}`)}`,
      'gtk',
      idx
    );
    let externalId = baseExt;
    let suffix = 2;
    while (seenIds.has(externalId)) {
      externalId = `${baseExt.slice(0, 88)}_${suffix++}`;
    }
    seenIds.add(externalId);

    const docId = `${unit}__${externalId}`.slice(0, 128);
    out.push({
      id: docId,
      unit,
      externalId,
      nama,
      nuptk: clampStr(pickStr(row, ['nuptk']), 32),
      nip: clampStr(pickStr(row, ['nip']), 32),
      nik: clampStr(pickStr(row, ['nik']), 32),
      jenisKelamin: normalizeGender(pickStr(row, ['jenis_kelamin', 'jk', 'kelamin', 'l_p'])),
      tempatLahir: clampStr(pickStr(row, ['tempat_lahir', 'tmp_lahir']), 80),
      tanggalLahir: clampStr(pickStr(row, ['tanggal_lahir', 'tgl_lahir']), 32),
      jenisPtk: clampStr(
        pickStr(row, ['jenis_ptk_id_str', 'jenis_ptk', 'jenis']),
        100
      ),
      jabatan: clampStr(
        pickStr(row, ['jabatan_ptk_id_str', 'jabatan', 'tugas_tambahan_jabatan_ptk', 'jabatan_ptk']),
        120
      ),
      statusKepegawaian: clampStr(
        pickStr(row, ['status_kepegawaian_id_str', 'status_kepegawaian', 'status_pegawai']),
        80
      ),
      pendidikanTerakhir: clampStr(
        pickStr(row, ['pendidikan_terakhir', 'jenjang_pendidikan', 'pendidikan']),
        60
      ),
      email: clampStr(pickStr(row, ['email', 'surel']), 120),
      noHp: clampStr(pickStr(row, ['no_hp', 'no_telepon_hp', 'hp', 'telepon', 'telp']), 32),
      syncedAt: clampInt(syncedAt, 0, Number.MAX_SAFE_INTEGER),
      syncSource,
      updatedBy: clampStr(actorId || 'system', 128),
    });
  });

  return out;
}

export function normalizeSiswaRecords(
  rows: Array<Record<string, unknown>>,
  unit: UnitCode,
  syncSource: DapodikSyncSource,
  actorId: string,
  syncedAt = Date.now()
): DapodikSiswa[] {
  const out: DapodikSiswa[] = [];
  const seenIds = new Set<string>();

  rows.forEach((row, idx) => {
    const nama = clampStr(pickStr(row, ['nama', 'nama_siswa', 'nama_peserta_didik', 'nama_lengkap']), 140);
    if (!nama) return;

    const rawId = pickStr(row, ['peserta_didik_id', 'registrasi_id', 'nisn', 'nipd', 'nis', 'nik', 'id']);
    const baseExt = safeExternalId(
      rawId || `pd_${stableHash(`${unit}_${nama}_${pickStr(row, ['nisn', 'nipd', 'tanggal_lahir'])}`)}`,
      'pd',
      idx
    );
    let externalId = baseExt;
    let suffix = 2;
    while (seenIds.has(externalId)) {
      externalId = `${baseExt.slice(0, 88)}_${suffix++}`;
    }
    seenIds.add(externalId);

    const namaRombel = clampStr(
      pickStr(row, ['nama_rombel', 'rombel', 'rombel_saat_ini', 'kelas']),
      80
    );
    const rawTingkat = pickStr(row, ['tingkat_pendidikan_id_str', 'tingkat_pendidikan_id', 'tingkat', 'kelas_tingkat']);
    const tingkat = mapDapodikTingkatToUnitKelas(unit, rawTingkat, namaRombel);

    out.push({
      id: `${unit}__${externalId}`.slice(0, 128),
      unit,
      externalId,
      nama,
      nisn: clampStr(pickStr(row, ['nisn']), 32),
      nipd: clampStr(pickStr(row, ['nipd', 'nis']), 32),
      nik: clampStr(pickStr(row, ['nik']), 32),
      jenisKelamin: normalizeGender(pickStr(row, ['jenis_kelamin', 'jk', 'kelamin', 'l_p'])),
      tempatLahir: clampStr(pickStr(row, ['tempat_lahir', 'tmp_lahir']), 80),
      tanggalLahir: clampStr(pickStr(row, ['tanggal_lahir', 'tgl_lahir']), 32),
      agama: clampStr(pickStr(row, ['agama_id_str', 'agama']), 40),
      namaRombel,
      tingkat,
      rombelId: clampStr(pickStr(row, ['rombongan_belajar_id', 'rombel_id']), 128),
      namaAyah: clampStr(pickStr(row, ['nama_ayah', 'ayah']), 120),
      namaIbu: clampStr(pickStr(row, ['nama_ibu', 'ibu']), 120),
      statusSiswa: clampStr(pickStr(row, ['status_siswa', 'status', 'keaktifan']) || 'Aktif', 40),
      syncedAt: clampInt(syncedAt, 0, Number.MAX_SAFE_INTEGER),
      syncSource,
      updatedBy: clampStr(actorId || 'system', 128),
    });
  });

  return out;
}

export function normalizeRombelRecords(
  rows: Array<Record<string, unknown>>,
  unit: UnitCode,
  syncSource: DapodikSyncSource,
  actorId: string,
  syncedAt = Date.now(),
  defaultSemesterId = ''
): DapodikRombel[] {
  const out: DapodikRombel[] = [];
  const seenIds = new Set<string>();

  rows.forEach((row, idx) => {
    const nama = clampStr(pickStr(row, ['nama', 'nama_rombel', 'rombongan_belajar', 'kelas']), 100);
    if (!nama) return;

    const rawId = pickStr(row, ['rombongan_belajar_id', 'rombel_id', 'id']);
    const baseExt = safeExternalId(
      rawId || `rmb_${stableHash(`${unit}_${nama}_${pickStr(row, ['semester_id', 'tingkat'])}`)}`,
      'rmb',
      idx
    );
    let externalId = baseExt;
    let suffix = 2;
    while (seenIds.has(externalId)) {
      externalId = `${baseExt.slice(0, 88)}_${suffix++}`;
    }
    seenIds.add(externalId);

    const rawTingkat = pickStr(row, ['tingkat_pendidikan_id_str', 'tingkat_pendidikan_id', 'tingkat']);
    const tingkat = mapDapodikTingkatToUnitKelas(unit, rawTingkat, nama);
    const anggota = Array.isArray(row.anggota_rombel) ? row.anggota_rombel.length : 0;
    const rawCount = pickNum(row, ['jumlah_siswa', 'jumlah_pd', 'jml_siswa', 'total_siswa', 'l_p', 'jumlah'], anggota);

    out.push({
      id: `${unit}__${externalId}`.slice(0, 128),
      unit,
      externalId,
      nama,
      tingkat,
      semesterId: clampStr(pickStr(row, ['semester_id', 'semester']) || defaultSemesterId, 16),
      jenisRombel: clampStr(pickStr(row, ['jenis_rombel_str', 'jenis_rombel', 'jenis']) || 'Kelas', 80),
      kurikulum: clampStr(pickStr(row, ['kurikulum_id_str', 'kurikulum']), 120),
      waliKelas: clampStr(pickStr(row, ['ptk_id_str', 'wali_kelas', 'nama_ptk', 'guru_wali']), 140),
      jurusan: clampStr(pickStr(row, ['jurusan_id_str', 'jurusan', 'kompetensi_keahlian', 'program_keahlian']), 120),
      ruang: clampStr(pickStr(row, ['id_ruang_str', 'nama_ruang', 'ruang']), 100),
      jumlahSiswa: clampInt(rawCount, 0, 1000),
      syncedAt: clampInt(syncedAt, 0, Number.MAX_SAFE_INTEGER),
      syncSource,
      updatedBy: clampStr(actorId || 'system', 128),
    });
  });

  return out;
}

export function normalizeSarprasRecords(
  rows: Array<Record<string, unknown>>,
  unit: UnitCode,
  syncSource: DapodikSyncSource,
  actorId: string,
  syncedAt = Date.now(),
  defaultKategori: 'Prasarana' | 'Sarana' = 'Prasarana'
): DapodikSarpras[] {
  const out: DapodikSarpras[] = [];
  const seenIds = new Set<string>();

  rows.forEach((row, idx) => {
    const nama = clampStr(
      pickStr(row, ['nama', 'nama_ruang', 'nama_prasarana', 'nama_sarana', 'nama_alat', 'jenis_sarana_id_str']),
      140
    );
    if (!nama) return;

    const rawKat = pickStr(row, ['kategori', 'tipe']).toLowerCase();
    const hasSaranaSignal = Boolean(
      row.id_sarana || row.sarana_id || row.jenis_sarana_id_str || row.jumlah_layak !== undefined || rawKat.includes('sarana') && !rawKat.includes('prasarana')
    );
    const hasPrasaranaSignal = Boolean(
      row.id_ruang || row.prasarana_id || row.jenis_prasarana_id_str || row.luas_tapak !== undefined || row.panjang !== undefined || rawKat.includes('prasarana')
    );
    const kategori: 'Prasarana' | 'Sarana' =
      rawKat === 'sarana'
        ? 'Sarana'
        : rawKat === 'prasarana'
        ? 'Prasarana'
        : hasSaranaSignal && !hasPrasaranaSignal
        ? 'Sarana'
        : hasPrasaranaSignal
        ? 'Prasarana'
        : defaultKategori;

    const rawId = pickStr(row, ['id_ruang', 'prasarana_id', 'id_sarana', 'sarana_id', 'kode_ruang', 'kode_sarana', 'kode', 'id']);
    const prefix = kategori === 'Prasarana' ? 'prs' : 'srn';
    const baseExt = safeExternalId(
      rawId || `${prefix}_${stableHash(`${unit}_${kategori}_${nama}_${pickStr(row, ['kode_ruang', 'nama_ruang'])}`)}`,
      prefix,
      idx
    );
    let externalId = baseExt;
    let suffix = 2;
    while (seenIds.has(externalId)) {
      externalId = `${baseExt.slice(0, 88)}_${suffix++}`;
    }
    seenIds.add(externalId);

    const panjang = pickNum(row, ['panjang'], 0);
    const lebar = pickNum(row, ['lebar'], 0);
    const luasRaw = pickNum(row, ['luas_tapak', 'luas', 'luas_m2'], panjang > 0 && lebar > 0 ? panjang * lebar : 0);
    const luasM2 = Math.max(0, Math.min(1000000, Math.round(luasRaw * 100) / 100));

    const jumlah = clampInt(
      pickNum(row, ['jumlah', 'jumlah_total', 'qty'], kategori === 'Prasarana' ? 1 : 0),
      0,
      100000
    );
    const jumlahLayak = clampInt(
      pickNum(row, ['jumlah_layak', 'layak', 'baik'], jumlah),
      0,
      100000
    );
    const jumlahRusak = clampInt(
      pickNum(row, ['jumlah_rusak', 'rusak'], Math.max(0, jumlah - jumlahLayak)),
      0,
      100000
    );

    out.push({
      id: `${unit}__${externalId}`.slice(0, 128),
      unit,
      externalId,
      kategori,
      nama,
      jenis: clampStr(
        pickStr(row, ['jenis_prasarana_id_str', 'jenis_sarana_id_str', 'jenis_prasarana', 'jenis_sarana', 'jenis']),
        120
      ),
      kode: clampStr(pickStr(row, ['kode_ruang', 'kode_sarana', 'kode', 'registrasi']), 64),
      ruangLokasi: clampStr(
        pickStr(row, ['nama_ruang', 'ruang_lokasi', 'lokasi', 'bangunan', 'lantai_ke']),
        120
      ),
      jumlah,
      jumlahLayak,
      jumlahRusak,
      luasM2,
      kondisi: clampStr(
        pickStr(row, ['kondisi', 'kondisi_ruang', 'status_kondisi']) || (jumlahRusak > 0 ? 'Sebagian Rusak' : 'Baik'),
        60
      ),
      kepemilikan: clampStr(pickStr(row, ['kepemilikan_id_str', 'kepemilikan', 'status_kepemilikan']) || 'Milik', 80),
      keterangan: clampStr(pickStr(row, ['keterangan', 'spesifikasi', 'catatan']), 300),
      syncedAt: clampInt(syncedAt, 0, Number.MAX_SAFE_INTEGER),
      syncSource,
      updatedBy: clampStr(actorId || 'system', 128),
    });
  });

  return out;
}

const DAPODIK_HEADER_HINTS = [
  'nama',
  'nuptk',
  'nip',
  'nik',
  'nisn',
  'nipd',
  'rombel',
  'tingkat',
  'kurikulum',
  'wali kelas',
  'jenis ptk',
  'prasarana',
  'sarana',
  'kondisi',
  'kode ruang',
];

function extractRowsFromWorksheet(ws: XLSX.WorkSheet): Array<Record<string, unknown>> {
  const matrix = XLSX.utils.sheet_to_json<unknown[]>(ws, { header: 1, defval: '' });
  if (!matrix.length) return [];

  let headerRowIdx = 0;
  let bestScore = -1;
  const limit = Math.min(matrix.length, 15);

  for (let i = 0; i < limit; i++) {
    const row = Array.isArray(matrix[i]) ? matrix[i] : [];
    const cells = row.map((c) => String(c || '').trim().toLowerCase()).filter(Boolean);
    if (cells.length < 2) continue;
    let score = 0;
    for (const c of cells) {
      if (DAPODIK_HEADER_HINTS.some((h) => c.includes(h))) score += 2;
      else if (c.length <= 32) score += 0.2;
    }
    if (score > bestScore) {
      bestScore = score;
      headerRowIdx = i;
    }
  }

  const headerRow = (Array.isArray(matrix[headerRowIdx]) ? matrix[headerRowIdx] : []).map((h, idx) => {
    const s = String(h ?? '').trim();
    return s || `col_${idx + 1}`;
  });

  const out: Array<Record<string, unknown>> = [];
  for (let r = headerRowIdx + 1; r < matrix.length; r++) {
    const cells = Array.isArray(matrix[r]) ? matrix[r] : [];
    const obj: Record<string, unknown> = {};
    let hasValue = false;
    for (let c = 0; c < headerRow.length; c++) {
      const val = cells[c];
      if (val !== undefined && val !== null && String(val).trim() !== '') {
        hasValue = true;
      }
      obj[headerRow[c]] = val ?? '';
    }
    if (hasValue) out.push(obj);
  }
  return out;
}

export async function parseDapodikImportFile(
  file: File,
  category: DapodikCategory,
  unit: UnitCode,
  actorId: string
): Promise<{
  source: DapodikSyncSource;
  gtk: DapodikGtk[];
  siswa: DapodikSiswa[];
  rombel: DapodikRombel[];
  sarpras: DapodikSarpras[];
}> {
  const lowerName = (file.name || '').toLowerCase();
  const now = Date.now();

  if (lowerName.endsWith('.json')) {
    const rawText = await file.text();
    const parsed = JSON.parse(rawText) as unknown;
    const extractArr = (obj: unknown): Array<Record<string, unknown>> => {
      if (Array.isArray(obj)) return obj.filter((x): x is Record<string, unknown> => Boolean(x && typeof x === 'object'));
      if (obj && typeof obj === 'object') {
        const rec = obj as Record<string, unknown>;
        if (Array.isArray(rec.rows)) return extractArr(rec.rows);
        if (Array.isArray(rec.data)) return extractArr(rec.data);
      }
      return [];
    };

    if (parsed && typeof parsed === 'object' && !Array.isArray(parsed)) {
      const bundle = parsed as Record<string, unknown>;
      const hasMulti =
        'gtk' in bundle || 'siswa' in bundle || 'peserta_didik' in bundle || 'rombel' in bundle || 'prasarana' in bundle || 'sarana' in bundle || 'sarpras' in bundle;
      if (hasMulti) {
        const gtkRows = extractArr(bundle.gtk);
        const siswaRows = extractArr(bundle.siswa ?? bundle.peserta_didik);
        const rombelRows = extractArr(bundle.rombel ?? bundle.rombongan_belajar);
        const prasRows = extractArr(bundle.prasarana);
        const sarRows = extractArr(bundle.sarana);
        const combinedSarpras = extractArr(bundle.sarpras);
        return {
          source: 'json',
          gtk: normalizeGtkRecords(gtkRows, unit, 'json', actorId, now),
          siswa: normalizeSiswaRecords(siswaRows, unit, 'json', actorId, now),
          rombel: normalizeRombelRecords(rombelRows, unit, 'json', actorId, now),
          sarpras: [
            ...normalizeSarprasRecords(prasRows, unit, 'json', actorId, now, 'Prasarana'),
            ...normalizeSarprasRecords(sarRows, unit, 'json', actorId, now, 'Sarana'),
            ...normalizeSarprasRecords(combinedSarpras, unit, 'json', actorId, now, 'Prasarana'),
          ],
        };
      }
    }

    const rows = extractArr(parsed);
    return {
      source: 'json',
      gtk: category === 'gtk' ? normalizeGtkRecords(rows, unit, 'json', actorId, now) : [],
      siswa: category === 'siswa' ? normalizeSiswaRecords(rows, unit, 'json', actorId, now) : [],
      rombel: category === 'rombel' ? normalizeRombelRecords(rows, unit, 'json', actorId, now) : [],
      sarpras: category === 'sarpras' ? normalizeSarprasRecords(rows, unit, 'json', actorId, now) : [],
    };
  }

  const buf = await file.arrayBuffer();
  const wb = XLSX.read(buf, { type: 'array' });
  const firstSheetName = wb.SheetNames[0];
  if (!firstSheetName) {
    throw new Error('Berkas Excel/CSV kosong atau tidak memiliki lembar kerja.');
  }
  const rows = extractRowsFromWorksheet(wb.Sheets[firstSheetName]);
  if (!rows.length) {
    throw new Error('Tidak ditemukan baris data yang valid pada berkas Dapodik.');
  }

  return {
    source: 'excel',
    gtk: category === 'gtk' ? normalizeGtkRecords(rows, unit, 'excel', actorId, now) : [],
    siswa: category === 'siswa' ? normalizeSiswaRecords(rows, unit, 'excel', actorId, now) : [],
    rombel: category === 'rombel' ? normalizeRombelRecords(rows, unit, 'excel', actorId, now) : [],
    sarpras: category === 'sarpras' ? normalizeSarprasRecords(rows, unit, 'excel', actorId, now) : [],
  };
}

export function getDapodikCollectionName(category: DapodikCategory): string {
  switch (category) {
    case 'gtk':
      return 'dapodik_gtk';
    case 'siswa':
      return 'dapodik_siswa';
    case 'rombel':
      return 'dapodik_rombel';
    case 'sarpras':
      return 'dapodik_sarpras';
  }
}

export async function syncDapodikCategoryToFirestore(
  unit: UnitCode,
  category: DapodikCategory,
  records: Array<DapodikGtk | DapodikSiswa | DapodikRombel | DapodikSarpras>,
  mode: 'upsert' | 'replace'
): Promise<{ saved: number; deleted: number }> {
  const colName = getDapodikCollectionName(category);
  const incomingIds = new Set(records.map((r) => r.id));

  const ops: Array<(batch: import('firebase/firestore').WriteBatch) => void> = records.map((rec) => {
    const { id: _ignored, ...rest } = rec;
    return (b) => {
      b.set(doc(db, colName, rec.id), {
        ...rest,
        updatedAt: serverTimestamp(),
      });
    };
  });

  let deleted = 0;
  if (mode === 'replace') {
    const existingSnap = await getDocs(query(collection(db, colName), where('unit', '==', unit)));
    existingSnap.docs.forEach((d) => {
      if (!incomingIds.has(d.id)) {
        deleted++;
        ops.push((b) => b.delete(d.ref));
      }
    });
  }

  if (ops.length) {
    try {
      await commitOpsChunked(ops);
    } catch (err) {
      handleFirestoreError(err, OperationType.WRITE, colName);
    }
  }

  return { saved: records.length, deleted };
}

export async function saveDapodikConfig(
  unit: UnitCode,
  patch: Partial<Omit<DapodikConfig, 'id' | 'unit'>>,
  existing: DapodikConfig | null,
  actorId: string
): Promise<void> {
  const counts: DapodikCounts = {
    gtk: clampInt(patch.counts?.gtk ?? existing?.counts?.gtk ?? 0, 0, 100000),
    siswa: clampInt(patch.counts?.siswa ?? existing?.counts?.siswa ?? 0, 0, 100000),
    rombel: clampInt(patch.counts?.rombel ?? existing?.counts?.rombel ?? 0, 0, 100000),
    sarpras: clampInt(patch.counts?.sarpras ?? existing?.counts?.sarpras ?? 0, 0, 100000),
  };

  const payload = {
    unit,
    npsn: clampStr(patch.npsn ?? existing?.npsn ?? '', 16),
    schoolName: clampStr(patch.schoolName ?? existing?.schoolName ?? UNITS[unit].name, 140),
    webServiceUrl: clampStr(patch.webServiceUrl ?? existing?.webServiceUrl ?? '', 300),
    semesterId: clampStr(patch.semesterId ?? existing?.semesterId ?? '20261', 16),
    lastSyncAt: clampInt(patch.lastSyncAt ?? existing?.lastSyncAt ?? 0, 0, Number.MAX_SAFE_INTEGER),
    lastSyncMode: patch.lastSyncMode ?? existing?.lastSyncMode ?? 'none',
    lastSyncBy: clampStr(patch.lastSyncBy ?? existing?.lastSyncBy ?? '', 128),
    lastSyncMessage: clampStr(patch.lastSyncMessage ?? existing?.lastSyncMessage ?? '', 300),
    counts,
    updatedBy: clampStr(actorId || 'system', 128),
    updatedAt: serverTimestamp(),
  };

  try {
    await setDoc(doc(db, 'dapodik_configs', unit), payload, { merge: true });
  } catch (err) {
    handleFirestoreError(err, OperationType.WRITE, `dapodik_configs/${unit}`);
  }
}

export async function callDapodikServerApi<T>(
  endpoint: '/api/dapodik/test' | '/api/dapodik/sync',
  body: Record<string, unknown>
): Promise<T> {
  const user = auth.currentUser;
  if (!user) {
    throw new Error('Silakan login dengan akun Google staf terlebih dahulu.');
  }
  const idToken = await user.getIdToken();
  const resp = await fetch(endpoint, {
    method: 'POST',
    headers: {
      'Content-Type': 'application/json',
      Authorization: `Bearer ${idToken}`,
    },
    body: JSON.stringify(body),
  });
  const data = (await resp.json().catch(() => ({}))) as { error?: string } & T;
  if (!resp.ok) {
    throw new Error(data.error || `Gagal menghubungi layanan Dapodik (HTTP ${resp.status}).`);
  }
  return data;
}

export async function callDapodikCloudApi<T>(
  method: 'GET' | 'POST' | 'DELETE',
  pathAndQuery: string,
  body?: Record<string, unknown>
): Promise<T> {
  const user = auth.currentUser;
  if (!user) {
    throw new Error('Silakan login dengan akun Google staf terlebih dahulu.');
  }
  const idToken = await user.getIdToken();
  const headers: Record<string, string> = {
    Authorization: `Bearer ${idToken}`,
  };
  if (method !== 'GET' && body !== undefined) {
    headers['Content-Type'] = 'application/json';
  }
  const resp = await fetch(pathAndQuery, {
    method,
    headers,
    body: method !== 'GET' && body !== undefined ? JSON.stringify(body) : undefined,
  });
  const data = (await resp.json().catch(() => ({}))) as { error?: string } & T;
  if (!resp.ok) {
    throw new Error(
      data.error || `Gagal menghubungi saluran Server Cloud Dapodik (HTTP ${resp.status}).`
    );
  }
  return data;
}

export function exportDapodikToExcel(
  unit: UnitCode,
  category: DapodikCategory,
  rows: Array<DapodikGtk | DapodikSiswa | DapodikRombel | DapodikSarpras>
): void {
  let formatted: Array<Record<string, unknown>> = [];
  if (category === 'gtk') {
    formatted = (rows as DapodikGtk[]).map((r, i) => ({
      No: i + 1,
      Unit: r.unit,
      Nama: r.nama,
      JK: r.jenisKelamin,
      NUPTK: r.nuptk,
      NIP: r.nip,
      NIK: r.nik,
      'Tempat Lahir': r.tempatLahir,
      'Tanggal Lahir': r.tanggalLahir,
      'Jenis PTK': r.jenisPtk,
      Jabatan: r.jabatan,
      'Status Kepegawaian': r.statusKepegawaian,
      Pendidikan: r.pendidikanTerakhir,
      Email: r.email,
      'No HP': r.noHp,
    }));
  } else if (category === 'siswa') {
    formatted = (rows as DapodikSiswa[]).map((r, i) => ({
      No: i + 1,
      Unit: r.unit,
      Nama: r.nama,
      JK: r.jenisKelamin,
      NISN: r.nisn,
      NIPD: r.nipd,
      NIK: r.nik,
      Rombel: r.namaRombel,
      Tingkat: r.tingkat,
      'Tempat Lahir': r.tempatLahir,
      'Tanggal Lahir': r.tanggalLahir,
      Agama: r.agama,
      'Nama Ayah': r.namaAyah,
      'Nama Ibu': r.namaIbu,
      Status: r.statusSiswa,
    }));
  } else if (category === 'rombel') {
    formatted = (rows as DapodikRombel[]).map((r, i) => ({
      No: i + 1,
      Unit: r.unit,
      'Nama Rombel': r.nama,
      Tingkat: r.tingkat,
      Semester: r.semesterId,
      'Jenis Rombel': r.jenisRombel,
      Kurikulum: r.kurikulum,
      'Wali Kelas': r.waliKelas,
      Jurusan: r.jurusan,
      Ruang: r.ruang,
      'Jumlah Siswa': r.jumlahSiswa,
    }));
  } else {
    formatted = (rows as DapodikSarpras[]).map((r, i) => ({
      No: i + 1,
      Unit: r.unit,
      Kategori: r.kategori,
      Nama: r.nama,
      Jenis: r.jenis,
      Kode: r.kode,
      'Ruang/Lokasi': r.ruangLokasi,
      Jumlah: r.jumlah,
      Layak: r.jumlahLayak,
      Rusak: r.jumlahRusak,
      'Luas (m2)': r.luasM2,
      Kondisi: r.kondisi,
      Kepemilikan: r.kepemilikan,
      Keterangan: r.keterangan,
    }));
  }

  const ws = XLSX.utils.json_to_sheet(formatted);
  const wb = XLSX.utils.book_new();
  XLSX.utils.book_append_sheet(wb, ws, category.toUpperCase());
  XLSX.writeFile(wb, `dapodik_${unit.toLowerCase()}_${category}.xlsx`);
}

export function downloadDapodikTemplateExcel(category: DapodikCategory): void {
  const sampleMap: Record<DapodikCategory, Array<Record<string, unknown>>> = {
    gtk: [
      {
        Nama: 'Ilham S, S.IP., Gr',
        JK: 'L',
        NUPTK: '1234567890123456',
        NIP: '',
        NIK: '7401010101900001',
        'Tempat Lahir': 'Poleang',
        'Tanggal Lahir': '1990-01-01',
        'Jenis PTK': 'Kepala Sekolah',
        Jabatan: 'Kepala Sekolah',
        'Status Kepegawaian': 'GTY/PTY',
        Pendidikan: 'S1',
        Email: 'ilham@sekolah.sch.id',
        'No HP': '082291787878',
      },
    ],
    siswa: [
      {
        Nama: 'Ahmad Pratama',
        JK: 'L',
        NISN: '0081234567',
        NIPD: '2025001',
        NIK: '7401010101080001',
        Rombel: 'X DKV 1',
        Tingkat: 'X',
        'Tempat Lahir': 'Bombana',
        'Tanggal Lahir': '2008-05-12',
        Agama: 'Islam',
        'Nama Ayah': 'Hasan',
        'Nama Ibu': 'Siti',
        Status: 'Aktif',
      },
    ],
    rombel: [
      {
        'Nama Rombel': 'X DKV 1',
        Tingkat: 'X',
        Semester: '20261',
        'Jenis Rombel': 'Kelas',
        Kurikulum: 'Kurikulum Merdeka',
        'Wali Kelas': 'Budi Santoso, S.Pd',
        Jurusan: 'Desain Komunikasi Visual',
        Ruang: 'R.101',
        'Jumlah Siswa': 32,
      },
    ],
    sarpras: [
      {
        Kategori: 'Prasarana',
        Nama: 'Lab Komputer CBT',
        Jenis: 'Ruang Laboratorium Komputer',
        Kode: 'LAB-01',
        'Ruang/Lokasi': 'Gedung Utama Lt. 1',
        Jumlah: 1,
        Layak: 1,
        Rusak: 0,
        'Luas (m2)': 72,
        Kondisi: 'Baik',
        Kepemilikan: 'Milik',
        Keterangan: 'Digunakan untuk Ujian TKA',
      },
      {
        Kategori: 'Sarana',
        Nama: 'Komputer Client CBT',
        Jenis: 'Komputer PC',
        Kode: 'PC-CBT',
        'Ruang/Lokasi': 'Lab Komputer CBT',
        Jumlah: 36,
        Layak: 35,
        Rusak: 1,
        'Luas (m2)': 0,
        Kondisi: 'Baik',
        Kepemilikan: 'Milik',
        Keterangan: '35 unit siap pakai ujian',
      },
    ],
  };

  const ws = XLSX.utils.json_to_sheet(sampleMap[category]);
  const wb = XLSX.utils.book_new();
  XLSX.utils.book_append_sheet(wb, ws, `Template_${category.toUpperCase()}`);
  XLSX.writeFile(wb, `template_dapodik_${category}.xlsx`);
}
