import {
  collection,
  doc,
  getDoc,
  getDocs,
  query,
  runTransaction,
  serverTimestamp,
  updateDoc,
  where,
} from 'firebase/firestore';
import { db } from '../firebase';
import {
  clampInt,
  clampStr,
  type ExamSession,
  type Question,
  type QuestionType,
  sanitizeMediaUrl,
  type Subject,
  type UnitCode,
} from '../types';

export type QuestionCheckStatus =
  | 'SOAL BARU'
  | 'SOAL SUDAH ADA'
  | 'DUPLIKAT IDENTIK'
  | 'SOAL MIRIP';

export interface QuestionDraftInput {
  id?: string;
  externalId?: string;
  subjectId: string;
  unit: UnitCode;
  subjectName?: string;
  kelas?: string;
  text: string;
  options: string[];
  optionImages?: string[];
  questionImageUrl?: string;
  answer: number;
  questionType?: QuestionType;
  correctAnswers?: number[];
  explanation?: string;
  weight?: number;
  source?: string;
  mediaSignature?: string;
  order?: number;
}

export interface QuestionMatchRef {
  id: string;
  subjectId: string;
  order: number;
  text: string;
  options: string[];
  optionImages?: string[];
  questionImageUrl?: string;
  answer: number;
  questionType: QuestionType;
  correctAnswers?: number[];
  explanation?: string;
  weight?: number;
  source?: string;
  questionHash?: string;
  similarityScore: number;
}

export interface QuestionCheckItem {
  index: number;
  draft: QuestionDraftInput;
  questionType: QuestionType;
  questionHash: string;
  deterministicId: string;
  status: QuestionCheckStatus;
  reason: string;
  matchedRef?: QuestionMatchRef;
  similarityScore: number;
  saved?: boolean;
  savedId?: string;
}

export interface QuestionCheckSummary {
  checked: number;
  baru: number;
  sudahAda: number;
  duplikatIdentik: number;
  soalMirip: number;
  tersimpan: number;
}

export interface DuplicateGroup {
  subjectId: string;
  subjectName: string;
  kelas: string;
  unit: UnitCode;
  questionHash: string;
  questionType: QuestionType;
  canonical: Question;
  duplicates: Question[];
  hasOngoingSession: boolean;
  linkedSessionCount: number;
}

export interface SimilarPair {
  subjectId: string;
  subjectName: string;
  kelas: string;
  unit: UnitCode;
  qA: Question;
  qB: Question;
  similarityScore: number;
}

export interface DedupeScanReport {
  scannedAt: number;
  scopeLabel: string;
  totalSubjects: number;
  totalActiveQuestions: number;
  totalArchivedQuestions: number;
  duplicateGroups: DuplicateGroup[];
  totalDuplicateDocs: number;
  similarPairs: SimilarPair[];
  blockedSubjectsByOngoing: Array<{ subjectId: string; subjectName: string; kelas: string }>;
}

export interface CheckHistoryEntry {
  id: string;
  timestamp: number;
  unit: UnitCode | 'ALL';
  subjectLabel: string;
  action: 'PRE_SAVE_CHECK' | 'SCAN_BANK' | 'CLEANUP_DEDUPE' | 'RESTORE_ARCHIVE';
  summary: string;
  stats: {
    checked?: number;
    baru?: number;
    sudahAda?: number;
    duplikat?: number;
    mirip?: number;
    tersimpan?: number;
    archived?: number;
    restored?: number;
  };
}

export function normalizeQuestionText(raw: string): string {
  let s = String(raw || '').normalize('NFKC');
  // Unify curly quotes, dashes, ellipsis without stripping technical symbols/units/formulas
  s = s
    .replace(/[\u201C\u201D\u201E\u201F]/g, '"')
    .replace(/[\u2018\u2019\u201A\u201B]/g, "'")
    .replace(/[\u2013\u2014\u2212]/g, '-')
    .replace(/\u2026/g, '...')
    .replace(/\r\n|\r|\n/g, ' ')
    .replace(/\s+/g, ' ')
    .trim()
    .toLowerCase();

  // Strip non-semantic punctuation at token boundaries (keep decimals like 3.14, math operators, units)
  s = s
    .replace(/(^|\s)[.,;:?!]+(?=\s|$)/g, ' ')
    .replace(/([a-z0-9°%)\]])[.,;:?!]+(?=\s|$)/gi, '$1')
    .replace(/\s+/g, ' ')
    .trim();
  return s;
}

export function extractMediaSignature(
  text: string,
  explicitSignature?: string,
  questionImageUrl?: string,
  optionImages?: string[]
): string {
  const sigParts: string[] = [];
  if (explicitSignature && explicitSignature.trim()) {
    sigParts.push(explicitSignature.trim());
  }
  const qImg = sanitizeMediaUrl(questionImageUrl);
  if (qImg) sigParts.push(`qimg:${qImg}`);
  if (Array.isArray(optionImages)) {
    optionImages.forEach((raw, idx) => {
      const clean = sanitizeMediaUrl(raw);
      if (clean) sigParts.push(`oimg${idx}:${clean}`);
    });
  }
  const urlMatches = String(text || '').match(/https?:\/\/[^\s"'<>]+/gi) || [];
  urlMatches.forEach((u) => sigParts.push(u.trim()));
  const dataMatches = String(text || '').match(/data:image\/[a-z0-9+.-]+;base64,[a-z0-9+/=]{16,}/gi) || [];
  dataMatches.forEach((d) => sigParts.push(`b64:${d.length}:${d.slice(0, 48)}:${d.slice(-16)}`));
  const imgTagMatches = String(text || '').match(/\[(?:img|gambar|media):[^\]]+\]/gi) || [];
  imgTagMatches.forEach((m) => sigParts.push(m.trim().toLowerCase()));
  return Array.from(new Set(sigParts)).sort().join('|').slice(0, 300);
}

export function resolveEffectiveCorrectAnswers(
  q: Pick<QuestionDraftInput, 'options' | 'answer' | 'questionType' | 'correctAnswers'>
): number[] {
  const qType: QuestionType = q.questionType || 'pg';
  const optLen = Array.isArray(q.options) ? q.options.length : 0;
  if (qType === 'pg_kompleks') {
    const base = Array.isArray(q.correctAnswers) && q.correctAnswers.length ? q.correctAnswers : [q.answer];
    return Array.from(new Set(base.filter((n) => Number.isInteger(n) && n >= 0 && n < optLen))).sort(
      (a, b) => a - b
    );
  }
  if (qType === 'benar_salah') {
    return Array.from({ length: optLen }, (_, idx) =>
      Array.isArray(q.correctAnswers) && q.correctAnswers[idx] !== undefined
        ? Number(q.correctAnswers[idx]) === 1
          ? 1
          : 0
        : idx === q.answer
        ? 1
        : 0
    );
  }
  return [clampInt(q.answer, 0, Math.max(0, optLen - 1))];
}

function normalizeOptionsAndAnswerSignature(q: QuestionDraftInput): string {
  const qType: QuestionType = q.questionType || 'pg';
  const optImgs = Array.isArray(q.optionImages) ? q.optionImages : [];
  const opts = (Array.isArray(q.options) ? q.options : []).slice(0, 6).map((o, i) => {
    const txt = normalizeQuestionText(o);
    const img = sanitizeMediaUrl(optImgs[i]);
    return img ? `${txt}#img:${img}` : txt;
  });
  const eff = resolveEffectiveCorrectAnswers(q);

  if (qType === 'pg_kompleks') {
    const corrSet = new Set(eff);
    const pairs = opts.map((o, idx) => `${o}::${corrSet.has(idx) ? '1' : '0'}`).sort();
    return `pgk[${pairs.join('|')}]`;
  }

  if (qType === 'benar_salah') {
    const pairs = opts.map((o, idx) => `${o}::${eff[idx] === 1 ? 'B' : 'S'}`).sort();
    return `bs[${pairs.join('|')}]`;
  }

  const ansIdx = clampInt(q.answer, 0, Math.max(0, opts.length - 1));
  const pairs = opts.map((o, idx) => `${o}::${idx === ansIdx ? '1' : '0'}`).sort();
  return `pg[${pairs.join('|')}]`;
}

// Pure-JS SHA-256 fallback if Web Crypto is unavailable in insecure contexts
function sha256PureJsHex(input: string): string {
  const bytes = new TextEncoder().encode(input);
  const K = new Uint32Array([
    0x428a2f98, 0x71374491, 0xb5c0fbcf, 0xe9b5dba5, 0x3956c25b, 0x59f111f1, 0x923f82a4, 0xab1c5ed5,
    0xd807aa98, 0x12835b01, 0x243185be, 0x550c7dc3, 0x72be5d74, 0x80deb1fe, 0x9bdc06a7, 0xc19bf174,
    0xe49b69c1, 0xefbe4786, 0x0fc19dc6, 0x240ca1cc, 0x2de92c6f, 0x4a7484aa, 0x5cb0a9dc, 0x76f988da,
    0x983e5152, 0xa831c66d, 0xb00327c8, 0xbf597fc7, 0xc6e00bf3, 0xd5a79147, 0x06ca6351, 0x14292967,
    0x27b70a85, 0x2e1b2138, 0x4d2c6dfc, 0x53380d13, 0x650a7354, 0x766a0abb, 0x81c2c92e, 0x92722c85,
    0xa2bfe8a1, 0xa81a664b, 0xc24b8b70, 0xc76c51a3, 0xd192e819, 0xd6990624, 0xf40e3585, 0x106aa070,
    0x19a4c116, 0x1e376c08, 0x2748774c, 0x34b0bcb5, 0x391c0cb3, 0x4ed8aa4a, 0x5b9cca4f, 0x682e6ff3,
    0x748f82ee, 0x78a5636f, 0x84c87814, 0x8cc70208, 0x90befffa, 0xa4506ceb, 0xbef9a3f7, 0xc67178f2,
  ]);
  const H = new Uint32Array([
    0x6a09e667, 0xbb67ae85, 0x3c6ef372, 0xa54ff53a, 0x510e527f, 0x9b05688c, 0x1f83d9ab, 0x5be0cd19,
  ]);
  const bitLen = bytes.length * 8;
  const paddedLen = Math.ceil((bytes.length + 9) / 64) * 64;
  const padded = new Uint8Array(paddedLen);
  padded.set(bytes);
  padded[bytes.length] = 0x80;
  const dv = new DataView(padded.buffer);
  dv.setUint32(paddedLen - 8, Math.floor(bitLen / 0x100000000), false);
  dv.setUint32(paddedLen - 4, bitLen >>> 0, false);

  const W = new Uint32Array(64);
  const rotr = (x: number, n: number) => (x >>> n) | (x << (32 - n));
  for (let offset = 0; offset < paddedLen; offset += 64) {
    for (let i = 0; i < 16; i++) W[i] = dv.getUint32(offset + i * 4, false);
    for (let i = 16; i < 64; i++) {
      const s0 = rotr(W[i - 15], 7) ^ rotr(W[i - 15], 18) ^ (W[i - 15] >>> 3);
      const s1 = rotr(W[i - 2], 17) ^ rotr(W[i - 2], 19) ^ (W[i - 2] >>> 10);
      W[i] = (W[i - 16] + s0 + W[i - 7] + s1) >>> 0;
    }
    let [a, b, c, d, e, f, g, h] = H;
    for (let i = 0; i < 64; i++) {
      const S1 = rotr(e, 6) ^ rotr(e, 11) ^ rotr(e, 25);
      const ch = (e & f) ^ (~e & g);
      const temp1 = (h + S1 + ch + K[i] + W[i]) >>> 0;
      const S0 = rotr(a, 2) ^ rotr(a, 13) ^ rotr(a, 22);
      const maj = (a & b) ^ (a & c) ^ (b & c);
      const temp2 = (S0 + maj) >>> 0;
      h = g;
      g = f;
      f = e;
      e = (d + temp1) >>> 0;
      d = c;
      c = b;
      b = a;
      a = (temp1 + temp2) >>> 0;
    }
    H[0] = (H[0] + a) >>> 0;
    H[1] = (H[1] + b) >>> 0;
    H[2] = (H[2] + c) >>> 0;
    H[3] = (H[3] + d) >>> 0;
    H[4] = (H[4] + e) >>> 0;
    H[5] = (H[5] + f) >>> 0;
    H[6] = (H[6] + g) >>> 0;
    H[7] = (H[7] + h) >>> 0;
  }
  return Array.from(H)
    .map((v) => v.toString(16).padStart(8, '0'))
    .join('');
}

export async function sha256Hex(input: string): Promise<string> {
  try {
    if (typeof globalThis !== 'undefined' && globalThis.crypto?.subtle) {
      const buf = await globalThis.crypto.subtle.digest('SHA-256', new TextEncoder().encode(input));
      return Array.from(new Uint8Array(buf))
        .map((b) => b.toString(16).padStart(2, '0'))
        .join('');
    }
  } catch {
    // Fallback below
  }
  return sha256PureJsHex(input);
}

export async function computeQuestionHash(q: QuestionDraftInput): Promise<string> {
  const unit = String(q.unit || 'SMKS').trim().toUpperCase();
  const subjectId = String(q.subjectId || '').trim();
  const qType: QuestionType = q.questionType || 'pg';
  const normQ = normalizeQuestionText(q.text);
  const normOptsAns = normalizeOptionsAndAnswerSignature(q);
  const mediaSig = extractMediaSignature(
    q.text,
    q.mediaSignature,
    q.questionImageUrl,
    q.optionImages
  );
  const payload = [unit, subjectId, qType, normQ, normOptsAns, mediaSig].join('\u001f');
  return sha256Hex(payload);
}

export function deterministicQuestionDocId(questionHash: string): string {
  return `qh_${questionHash.slice(0, 24)}`;
}

function buildTokenSet(normText: string): Set<string> {
  return new Set(
    normText
      .split(/\s+/)
      .map((t) => t.trim())
      .filter((t) => t.length > 0)
  );
}

function jaccardSetSimilarity(a: Set<string>, b: Set<string>): number {
  if (!a.size && !b.size) return 1;
  if (!a.size || !b.size) return 0;
  let inter = 0;
  a.forEach((v) => {
    if (b.has(v)) inter++;
  });
  const union = a.size + b.size - inter;
  return union === 0 ? 0 : inter / union;
}

function trigramDiceSimilarity(a: string, b: string): number {
  if (a === b) return 1;
  if (a.length < 3 || b.length < 3) {
    return a === b ? 1 : 0;
  }
  const mapA = new Map<string, number>();
  for (let i = 0; i <= a.length - 3; i++) {
    const g = a.slice(i, i + 3);
    mapA.set(g, (mapA.get(g) || 0) + 1);
  }
  let inter = 0;
  let totalB = 0;
  for (let i = 0; i <= b.length - 3; i++) {
    const g = b.slice(i, i + 3);
    totalB++;
    const cnt = mapA.get(g) || 0;
    if (cnt > 0) {
      inter++;
      mapA.set(g, cnt - 1);
    }
  }
  const totalA = a.length - 2;
  return (2 * inter) / (totalA + totalB);
}

export function computeQuestionSimilarity(
  a: Pick<QuestionDraftInput, 'text' | 'options' | 'optionImages'>,
  b: Pick<QuestionDraftInput, 'text' | 'options' | 'optionImages'>
): { score: number; textScore: number; optionScore: number; sameNormalizedText: boolean } {
  const normA = normalizeQuestionText(a.text);
  const normB = normalizeQuestionText(b.text);
  const sameNormalizedText = Boolean(normA && normA === normB);

  const tokA = buildTokenSet(normA);
  const tokB = buildTokenSet(normB);
  const tokSim = jaccardSetSimilarity(tokA, tokB);
  const triSim = trigramDiceSimilarity(normA, normB);
  const textScore = sameNormalizedText ? 1 : 0.45 * tokSim + 0.55 * triSim;

  const optImgsA = Array.isArray(a.optionImages) ? a.optionImages : [];
  const optImgsB = Array.isArray(b.optionImages) ? b.optionImages : [];
  const optSetA = new Set(
    (a.options || [])
      .map((o, i) => normalizeQuestionText(o) || sanitizeMediaUrl(optImgsA[i]))
      .filter(Boolean)
  );
  const optSetB = new Set(
    (b.options || [])
      .map((o, i) => normalizeQuestionText(o) || sanitizeMediaUrl(optImgsB[i]))
      .filter(Boolean)
  );
  const optionScore = jaccardSetSimilarity(optSetA, optSetB);

  const score = Math.min(1, 0.78 * textScore + 0.22 * optionScore);
  return { score, textScore, optionScore, sameNormalizedText };
}

function toMatchRef(q: Question, similarityScore: number): QuestionMatchRef {
  return {
    id: q.id,
    subjectId: q.subjectId,
    order: q.order ?? 0,
    text: q.text,
    options: q.options || [],
    optionImages: q.optionImages,
    questionImageUrl: q.questionImageUrl,
    answer: q.answer ?? 0,
    questionType: q.questionType || 'pg',
    correctAnswers: q.correctAnswers,
    explanation: q.explanation,
    weight: q.weight,
    source: q.source,
    questionHash: q.questionHash,
    similarityScore,
  };
}

export async function fetchSubjectQuestionsAll(subjectId: string): Promise<Question[]> {
  const snap = await getDocs(
    query(collection(db, 'subjects', subjectId, 'questions'), where('subjectId', '==', subjectId))
  );
  return snap.docs
    .map((d) => ({ id: d.id, ...(d.data() as Omit<Question, 'id'>) }))
    .filter((q) => Array.isArray(q.options) && q.options.length >= 2)
    .sort((a, b) => (a.order ?? 0) - (b.order ?? 0));
}

export async function checkQuestionsAgainstBank(
  drafts: QuestionDraftInput[],
  existingBank: Question[],
  unit: UnitCode
): Promise<{ items: QuestionCheckItem[]; summary: QuestionCheckSummary }> {
  const activeExisting = existingBank.filter((q) => !q.archived);
  const existingHashes = new Map<string, Question>();
  for (const eq of activeExisting) {
    const h =
      eq.questionHash ||
      (await computeQuestionHash({
        id: eq.id,
        subjectId: eq.subjectId,
        unit,
        text: eq.text,
        options: eq.options,
        optionImages: eq.optionImages,
        questionImageUrl: eq.questionImageUrl,
        answer: eq.answer,
        questionType: eq.questionType || 'pg',
        correctAnswers: eq.correctAnswers,
        mediaSignature: eq.mediaSignature,
      }));
    if (!existingHashes.has(h)) existingHashes.set(h, eq);
  }

  // Track seen items inside the same batch so duplicate rows inside one Excel file are caught
  const batchSeenByHash = new Map<string, Question>();
  const batchSeenList: Question[] = [];
  const items: QuestionCheckItem[] = [];

  for (let i = 0; i < drafts.length; i++) {
    const d = drafts[i];
    const qType: QuestionType = d.questionType || 'pg';
    const hash = await computeQuestionHash({ ...d, unit, questionType: qType });
    const detId = deterministicQuestionDocId(hash);

    // 1) Editing an existing doc ID? Check if content collides with *another* doc
    const sameDoc = d.id ? activeExisting.find((eq) => eq.id === d.id) : undefined;
    const hashMatch = existingHashes.get(hash);
    const idMatch = activeExisting.find((eq) => eq.id === detId);
    const batchMatch = batchSeenByHash.get(hash);

    if (sameDoc) {
      // Editing existing doc
      const anotherSameHash = hashMatch && hashMatch.id !== sameDoc.id ? hashMatch : undefined;
      if (anotherSameHash) {
        items.push({
          index: i,
          draft: d,
          questionType: qType,
          questionHash: hash,
          deterministicId: detId,
          status: 'DUPLIKAT IDENTIK',
          reason: `Isi perubahan identik dengan soal lain (#${(anotherSameHash.order ?? 0) + 1}, ID ${anotherSameHash.id}).`,
          matchedRef: toMatchRef(anotherSameHash, 1),
          similarityScore: 1,
        });
        continue;
      }
      // Safe update on existing doc (not treated as duplicate of itself)
      items.push({
        index: i,
        draft: d,
        questionType: qType,
        questionHash: hash,
        deterministicId: detId,
        status: hashMatch?.id === sameDoc.id ? 'SOAL SUDAH ADA' : 'SOAL BARU',
        reason:
          hashMatch?.id === sameDoc.id
            ? `Belum ada perubahan pada soal #${(sameDoc.order ?? 0) + 1} (${sameDoc.id}).`
            : `Pembaruan siap disimpan ke soal #${(sameDoc.order ?? 0) + 1} (${sameDoc.id}).`,
        matchedRef: hashMatch?.id === sameDoc.id ? toMatchRef(sameDoc, 1) : undefined,
        similarityScore: hashMatch?.id === sameDoc.id ? 1 : 0,
      });
      continue;
    }

    if (idMatch) {
      items.push({
        index: i,
        draft: d,
        questionType: qType,
        questionHash: hash,
        deterministicId: detId,
        status: 'SOAL SUDAH ADA',
        reason: `Soal sudah tersimpan di Firebase (#${(idMatch.order ?? 0) + 1}, ID: ${idMatch.id}).`,
        matchedRef: toMatchRef(idMatch, 1),
        similarityScore: 1,
      });
      continue;
    }

    if (hashMatch) {
      items.push({
        index: i,
        draft: d,
        questionType: qType,
        questionHash: hash,
        deterministicId: detId,
        status: 'DUPLIKAT IDENTIK',
        reason: `Identik dengan butir soal #${(hashMatch.order ?? 0) + 1} (${hashMatch.id}) setelah normalisasi teks, opsi, dan kunci.`,
        matchedRef: toMatchRef(hashMatch, 1),
        similarityScore: 1,
      });
      continue;
    }

    if (batchMatch) {
      items.push({
        index: i,
        draft: d,
        questionType: qType,
        questionHash: hash,
        deterministicId: detId,
        status: 'DUPLIKAT IDENTIK',
        reason: `Duplikat dengan baris lain (#${(batchMatch.order ?? 0) + 1}) dalam daftar input ini.`,
        matchedRef: toMatchRef(batchMatch, 1),
        similarityScore: 1,
      });
      continue;
    }

    // 2) Check Tingkat 2 — SOAL MIRIP across existing bank + prior rows in batch
    let bestSimilar: Question | undefined;
    let bestScore = 0;
    let bestReason = '';

    for (const candidate of [...activeExisting, ...batchSeenList]) {
      if (d.id && candidate.id === d.id) continue;
      const sim = computeQuestionSimilarity(d, candidate);
      const isSimilar =
        sim.sameNormalizedText ||
        sim.textScore >= 0.72 ||
        (sim.textScore >= 0.58 && sim.optionScore >= 0.6);

      if (isSimilar && sim.score > bestScore) {
        bestScore = sim.score;
        bestSimilar = candidate;
        bestReason = sim.sameNormalizedText
          ? `Teks pertanyaan sama dengan soal #${(candidate.order ?? 0) + 1} (${candidate.id}), namun opsi/kunci/jenis berbeda (${Math.round(sim.score * 100)}% mirip).`
          : `Kemiripan tinggi (${Math.round(sim.score * 100)}%) dengan soal #${(candidate.order ?? 0) + 1} (${candidate.id}).`;
      }
    }

    const syntheticBatchQ: Question = {
      id: detId,
      subjectId: d.subjectId,
      text: d.text,
      options: d.options,
      optionImages: d.optionImages,
      questionImageUrl: d.questionImageUrl,
      answer: d.answer,
      order: d.order ?? i,
      questionType: qType,
      correctAnswers: d.correctAnswers,
      explanation: d.explanation,
      externalId: d.externalId,
      weight: d.weight,
      source: d.source,
      questionHash: hash,
    };
    batchSeenByHash.set(hash, syntheticBatchQ);
    batchSeenList.push(syntheticBatchQ);

    if (bestSimilar) {
      items.push({
        index: i,
        draft: d,
        questionType: qType,
        questionHash: hash,
        deterministicId: detId,
        status: 'SOAL MIRIP',
        reason: bestReason,
        matchedRef: toMatchRef(bestSimilar, bestScore),
        similarityScore: bestScore,
      });
    } else {
      items.push({
        index: i,
        draft: d,
        questionType: qType,
        questionHash: hash,
        deterministicId: detId,
        status: 'SOAL BARU',
        reason: 'Belum ditemukan di Firebase dan siap disimpan.',
        similarityScore: 0,
      });
    }
  }

  const summary: QuestionCheckSummary = {
    checked: items.length,
    baru: items.filter((x) => x.status === 'SOAL BARU').length,
    sudahAda: items.filter((x) => x.status === 'SOAL SUDAH ADA').length,
    duplikatIdentik: items.filter((x) => x.status === 'DUPLIKAT IDENTIK').length,
    soalMirip: items.filter((x) => x.status === 'SOAL MIRIP').length,
    tersimpan: 0,
  };

  return { items, summary };
}

export async function checkQuestionsAgainstFirebase(
  drafts: QuestionDraftInput[],
  subjectId: string,
  unit: UnitCode
): Promise<{
  items: QuestionCheckItem[];
  summary: QuestionCheckSummary;
  existingBank: Question[];
}> {
  const existingBank = await fetchSubjectQuestionsAll(subjectId);
  const res = await checkQuestionsAgainstBank(drafts, existingBank, unit);
  return { ...res, existingBank };
}

export function buildQuestionDocPayload(
  draft: QuestionDraftInput,
  questionHash: string,
  order: number,
  actorId: string,
  isUpdate: boolean
) {
  const qType: QuestionType = draft.questionType || 'pg';
  const rawOpts = (draft.options || []).slice(0, 6);
  const rawOptImgs = Array.isArray(draft.optionImages) ? draft.optionImages.slice(0, 6) : [];
  const paired: Array<{ txt: string; img: string; origIdx: number }> = [];
  for (let i = 0; i < rawOpts.length; i++) {
    const txt = clampStr(rawOpts[i], 500);
    const img = sanitizeMediaUrl(rawOptImgs[i]);
    if (txt || img) {
      paired.push({ txt, img, origIdx: i });
    }
  }

  const origToNewIdx = new Map<number, number>();
  paired.forEach((p, newIdx) => origToNewIdx.set(p.origIdx, newIdx));

  const cleanOpts = paired.map((p) => p.txt);
  const cleanOptImgs = paired.map((p) => p.img);
  const hasAnyOptImg = cleanOptImgs.some(Boolean);

  // Remap correctAnswers / answer cleanly if any blank middle option was compacted
  let mappedCorrect: number[] | undefined = draft.correctAnswers;
  if (qType === 'benar_salah') {
    mappedCorrect = paired.map((p) =>
      Array.isArray(draft.correctAnswers) && Number(draft.correctAnswers[p.origIdx]) === 1 ? 1 : 0
    );
  } else if (qType === 'pg_kompleks' && Array.isArray(draft.correctAnswers)) {
    mappedCorrect = draft.correctAnswers
      .map((oi) => origToNewIdx.get(oi))
      .filter((x): x is number => x !== undefined);
  }
  const mappedAns = origToNewIdx.get(draft.answer) ?? clampInt(draft.answer, 0, Math.max(0, cleanOpts.length - 1));

  const effCorrect = resolveEffectiveCorrectAnswers({
    options: cleanOpts,
    answer: mappedAns,
    questionType: qType,
    correctAnswers: mappedCorrect,
  });
  const primaryAns =
    qType === 'pg_kompleks'
      ? clampInt(effCorrect[0] ?? 0, 0, Math.max(0, cleanOpts.length - 1))
      : qType === 'benar_salah'
      ? clampInt(Math.max(0, effCorrect.indexOf(1)), 0, Math.max(0, cleanOpts.length - 1))
      : clampInt(mappedAns, 0, Math.max(0, cleanOpts.length - 1));

  const cleanQuestionImg = sanitizeMediaUrl(draft.questionImageUrl);
  const mediaSig = extractMediaSignature(
    draft.text,
    draft.mediaSignature,
    cleanQuestionImg,
    hasAnyOptImg ? cleanOptImgs : undefined
  );
  const cleanExplanation = clampStr(draft.explanation || '', 2000);
  const cleanExternalId = clampStr(draft.externalId || '', 64);
  const cleanSource = clampStr(draft.source || '', 200);
  const parsedWeight = Number(draft.weight);
  const cleanWeight =
    Number.isFinite(parsedWeight) && parsedWeight > 0 ? Math.min(100, parsedWeight) : 1;

  const base: Record<string, unknown> = {
    subjectId: draft.subjectId,
    text: clampStr(draft.text, 2000),
    options: cleanOpts,
    optionImages: hasAnyOptImg ? cleanOptImgs : [],
    questionImageUrl: cleanQuestionImg,
    answer: primaryAns,
    order: clampInt(order, 0, 1000),
    questionType: qType,
    correctAnswers: effCorrect,
    explanation: cleanExplanation,
    externalId: cleanExternalId,
    weight: cleanWeight,
    source: cleanSource,
    mediaSignature: mediaSig,
    questionHash,
    archived: false,
    updatedBy: clampStr(actorId, 128),
    updatedAt: serverTimestamp(),
  };

  if (!isUpdate) {
    base.createdAt = serverTimestamp();
  }
  return base;
}

export async function saveCheckedQuestionAtomically(params: {
  draft: QuestionDraftInput;
  questionHash: string;
  actorId: string;
  orderIfNew: number;
  allowEditExistingId?: string;
  saltVariation?: boolean;
}): Promise<{ saved: boolean; docId: string; alreadyExisted: boolean }> {
  const { draft, questionHash, actorId, orderIfNew, allowEditExistingId, saltVariation } = params;
  const targetDocId = allowEditExistingId
    ? allowEditExistingId
    : saltVariation
    ? `qh_${questionHash.slice(0, 20)}_${Date.now().toString(36).slice(-4)}`
    : deterministicQuestionDocId(questionHash);

  const qRef = doc(db, 'subjects', draft.subjectId, 'questions', targetDocId);
  const subjRef = doc(db, 'subjects', draft.subjectId);

  const result = await runTransaction(db, async (tx) => {
    const existingSnap = await tx.get(qRef);
    const subjSnap = await tx.get(subjRef);

    if (existingSnap.exists() && !allowEditExistingId) {
      const exData = existingSnap.data() as Partial<Question>;
      if (!exData.archived) {
        return { saved: false, docId: targetDocId, alreadyExisted: true };
      }
    }

    const isUpdate = Boolean(existingSnap.exists() && allowEditExistingId);
    const payload = buildQuestionDocPayload(draft, questionHash, orderIfNew, actorId, isUpdate);

    if (isUpdate) {
      tx.update(qRef, payload);
    } else {
      tx.set(qRef, payload);
      if (subjSnap.exists()) {
        const curCount = Number(subjSnap.data()?.questionCount || 0);
        tx.update(subjRef, {
          questionCount: clampInt(curCount + 1, 0, 500),
          updatedBy: clampStr(actorId, 128),
          updatedAt: serverTimestamp(),
        });
      }
    }
    return { saved: true, docId: targetDocId, alreadyExisted: false };
  });

  // Ensure subject questionCount matches exact active count cleanly
  if (result.saved) {
    const allQs = await fetchSubjectQuestionsAll(draft.subjectId);
    const activeCount = allQs.filter((q) => !q.archived).length;
    await updateDoc(subjRef, {
      questionCount: clampInt(activeCount, 0, 500),
      updatedBy: clampStr(actorId, 128),
      updatedAt: serverTimestamp(),
    }).catch(() => {});
  }

  return result;
}

export async function saveCheckedBatchAtomically(params: {
  items: QuestionCheckItem[];
  subjectId: string;
  actorId: string;
  startOrder: number;
  includeSimilarIndices?: Set<number>;
}): Promise<{ savedCount: number; skippedCount: number; updatedItems: QuestionCheckItem[] }> {
  const { items, subjectId, actorId, startOrder, includeSimilarIndices } = params;
  let nextOrder = startOrder;
  let savedCount = 0;
  let skippedCount = 0;
  const updatedItems: QuestionCheckItem[] = [];

  for (const item of items) {
    const shouldSave =
      item.status === 'SOAL BARU' ||
      (item.status === 'SOAL MIRIP' && includeSimilarIndices?.has(item.index));

    if (!shouldSave || item.saved) {
      skippedCount++;
      updatedItems.push(item);
      continue;
    }

    const res = await saveCheckedQuestionAtomically({
      draft: item.draft,
      questionHash: item.questionHash,
      actorId,
      orderIfNew: nextOrder,
      saltVariation: item.status === 'SOAL MIRIP',
    });

    if (res.saved) {
      nextOrder++;
      savedCount++;
      updatedItems.push({ ...item, saved: true, savedId: res.docId });
    } else {
      skippedCount++;
      updatedItems.push({
        ...item,
        status: 'SOAL SUDAH ADA',
        reason: `Sudah ada di Firebase (${res.docId}).`,
      });
    }
  }

  return { savedCount, skippedCount, updatedItems };
}

function chooseCanonicalQuestion(group: Question[]): Question {
  const sorted = [...group].sort((a, b) => {
    const expA = a.explanation?.trim() ? 1 : 0;
    const expB = b.explanation?.trim() ? 1 : 0;
    if (expA !== expB) return expB - expA;

    const ordA = a.order ?? 9999;
    const ordB = b.order ?? 9999;
    if (ordA !== ordB) return ordA - ordB;

    const detA = a.id.startsWith('qh_') ? 0 : 1;
    const detB = b.id.startsWith('qh_') ? 0 : 1;
    if (detA !== detB) return detA - detB;

    return a.id.localeCompare(b.id);
  });
  return sorted[0];
}

export async function scanSubjectsForDuplicates(
  targetSubjects: Subject[],
  sessions: ExamSession[],
  scopeLabel: string
): Promise<DedupeScanReport> {
  const duplicateGroups: DuplicateGroup[] = [];
  const similarPairs: SimilarPair[] = [];
  const blockedSubjectsByOngoing: Array<{ subjectId: string; subjectName: string; kelas: string }> = [];
  let totalActiveQuestions = 0;
  let totalArchivedQuestions = 0;

  for (const subj of targetSubjects) {
    const allQs = await fetchSubjectQuestionsAll(subj.id);
    const activeQs = allQs.filter((q) => !q.archived);
    const archivedQs = allQs.filter((q) => q.archived);
    totalActiveQuestions += activeQs.length;
    totalArchivedQuestions += archivedQs.length;

    const subjSessions = sessions.filter((s) => s.subjectId === subj.id);
    const hasOngoing = subjSessions.some((s) => s.status === 'ongoing');
    const linkedCount = subjSessions.length;

    const byHash = new Map<string, Question[]>();
    for (const q of activeQs) {
      const h =
        q.questionHash ||
        (await computeQuestionHash({
          id: q.id,
          subjectId: subj.id,
          unit: subj.unit || 'SMKS',
          text: q.text,
          options: q.options,
          optionImages: q.optionImages,
          questionImageUrl: q.questionImageUrl,
          answer: q.answer,
          questionType: q.questionType || 'pg',
          correctAnswers: q.correctAnswers,
          mediaSignature: q.mediaSignature,
        }));
      const bucket = byHash.get(h) || [];
      bucket.push({ ...q, questionHash: h });
      byHash.set(h, bucket);
    }

    let subjHasDuplicates = false;
    byHash.forEach((group, hash) => {
      if (group.length > 1) {
        subjHasDuplicates = true;
        const canonical = chooseCanonicalQuestion(group);
        const duplicates = group.filter((g) => g.id !== canonical.id);
        duplicateGroups.push({
          subjectId: subj.id,
          subjectName: subj.subject,
          kelas: subj.kelas,
          unit: subj.unit || 'SMKS',
          questionHash: hash,
          questionType: canonical.questionType || 'pg',
          canonical,
          duplicates,
          hasOngoingSession: hasOngoing,
          linkedSessionCount: linkedCount,
        });
      }
    });

    if (subjHasDuplicates && hasOngoing) {
      blockedSubjectsByOngoing.push({
        subjectId: subj.id,
        subjectName: subj.subject,
        kelas: subj.kelas,
      });
    }

    // Check Tingkat 2 (SOAL MIRIP) pairs among unique representatives in this subject
    const reps = Array.from(byHash.values()).map((g) => g[0]);
    for (let i = 0; i < reps.length; i++) {
      for (let j = i + 1; j < reps.length; j++) {
        const sim = computeQuestionSimilarity(reps[i], reps[j]);
        const isSim =
          sim.sameNormalizedText ||
          sim.textScore >= 0.75 ||
          (sim.textScore >= 0.6 && sim.optionScore >= 0.6);
        if (isSim) {
          similarPairs.push({
            subjectId: subj.id,
            subjectName: subj.subject,
            kelas: subj.kelas,
            unit: subj.unit || 'SMKS',
            qA: reps[i],
            qB: reps[j],
            similarityScore: sim.score,
          });
        }
      }
    }
  }

  return {
    scannedAt: Date.now(),
    scopeLabel,
    totalSubjects: targetSubjects.length,
    totalActiveQuestions,
    totalArchivedQuestions,
    duplicateGroups,
    totalDuplicateDocs: duplicateGroups.reduce((acc, g) => acc + g.duplicates.length, 0),
    similarPairs: similarPairs.sort((a, b) => b.similarityScore - a.similarityScore).slice(0, 60),
    blockedSubjectsByOngoing,
  };
}

export function buildDedupeBackupPayload(report: DedupeScanReport, actorId: string) {
  return {
    schema: 'tka-yayasan-gbn-dedupe-backup-v1',
    createdAt: new Date().toISOString(),
    actorId,
    scopeLabel: report.scopeLabel,
    groupsCount: report.duplicateGroups.length,
    totalDuplicateDocs: report.totalDuplicateDocs,
    groups: report.duplicateGroups.map((g) => ({
      unit: g.unit,
      subjectId: g.subjectId,
      subjectName: g.subjectName,
      kelas: g.kelas,
      questionHash: g.questionHash,
      linkedSessionCount: g.linkedSessionCount,
      canonical: g.canonical,
      archivedCandidates: g.duplicates,
    })),
  };
}

export async function archiveDuplicateGroupsSafely(params: {
  groups: DuplicateGroup[];
  actorId: string;
}): Promise<{ archivedCount: number; skippedOngoingCount: number; affectedSubjects: number }> {
  const { groups, actorId } = params;
  const now = Math.round(Date.now());
  let archivedCount = 0;
  let skippedOngoingCount = 0;
  const touchedSubjects = new Set<string>();

  for (const g of groups) {
    if (g.hasOngoingSession) {
      skippedOngoingCount += g.duplicates.length;
      continue;
    }
    // Never touch docs with differing type or answer key even if passed
    for (const dup of g.duplicates) {
      const typeA = g.canonical.questionType || 'pg';
      const typeB = dup.questionType || 'pg';
      if (typeA !== typeB) continue;

      const keyA = normalizeOptionsAndAnswerSignature({
        subjectId: g.subjectId,
        unit: g.unit,
        text: g.canonical.text,
        options: g.canonical.options,
        answer: g.canonical.answer,
        questionType: typeA,
        correctAnswers: g.canonical.correctAnswers,
      });
      const keyB = normalizeOptionsAndAnswerSignature({
        subjectId: g.subjectId,
        unit: g.unit,
        text: dup.text,
        options: dup.options,
        answer: dup.answer,
        questionType: typeB,
        correctAnswers: dup.correctAnswers,
      });
      if (keyA !== keyB) continue;

      await updateDoc(doc(db, 'subjects', g.subjectId, 'questions', dup.id), {
        archived: true,
        archivedAt: now,
        archivedBy: clampStr(actorId, 128),
        canonicalQuestionId: g.canonical.id,
        archiveReason: 'DUPLIKAT_IDENTIK',
        questionHash: g.questionHash,
        updatedBy: clampStr(actorId, 128),
        updatedAt: serverTimestamp(),
      });
      archivedCount++;
      touchedSubjects.add(g.subjectId);
    }
  }

  for (const sid of touchedSubjects) {
    const allQs = await fetchSubjectQuestionsAll(sid);
    const activeCount = allQs.filter((q) => !q.archived).length;
    await updateDoc(doc(db, 'subjects', sid), {
      questionCount: clampInt(activeCount, 0, 500),
      updatedBy: clampStr(actorId, 128),
      updatedAt: serverTimestamp(),
    });
  }

  return {
    archivedCount,
    skippedOngoingCount,
    affectedSubjects: touchedSubjects.size,
  };
}

export async function restoreArchivedQuestion(params: {
  subjectId: string;
  questionId: string;
  actorId: string;
}): Promise<number> {
  const { subjectId, questionId, actorId } = params;
  const qRef = doc(db, 'subjects', subjectId, 'questions', questionId);
  const snap = await getDoc(qRef);
  if (!snap.exists()) {
    throw new Error('Dokumen soal arsip tidak ditemukan.');
  }
  await updateDoc(qRef, {
    archived: false,
    archivedAt: 0,
    archivedBy: '',
    canonicalQuestionId: '',
    archiveReason: '',
    updatedBy: clampStr(actorId, 128),
    updatedAt: serverTimestamp(),
  });
  const allQs = await fetchSubjectQuestionsAll(subjectId);
  const activeCount = allQs.filter((q) => !q.archived).length;
  await updateDoc(doc(db, 'subjects', subjectId), {
    questionCount: clampInt(activeCount, 0, 500),
    updatedBy: clampStr(actorId, 128),
    updatedAt: serverTimestamp(),
  });
  return activeCount;
}
