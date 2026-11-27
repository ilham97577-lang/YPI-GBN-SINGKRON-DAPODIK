import { clampStr, type UnitCode } from '../types';
import { triggerBlobDownload } from './tkaActions';

export const LOCAL_DAPODIK_BRIDGE_URL = 'http://127.0.0.1:57740';

export interface GeneratedApiKeyPair {
  rawKey: string;
  keyPrefix: string;
  keyHash: string;
}

// Pure-TS SHA-256 fallback when crypto.subtle is unavailable (e.g. file:// standalone HTML)
function sha256FallbackHex(bytes: Uint8Array): string {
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
    0x6a09e667, 0xbb67ae85, 0x3c6ef372, 0xa54ff53a,
    0x510e527f, 0x9b05688c, 0x1f83d9ab, 0x5be0cd19,
  ]);
  const bitLen = bytes.length * 8;
  const paddedLen = Math.ceil((bytes.length + 9) / 64) * 64;
  const padded = new Uint8Array(paddedLen);
  padded.set(bytes);
  padded[bytes.length] = 0x80;
  const view = new DataView(padded.buffer);
  view.setUint32(paddedLen - 4, bitLen >>> 0, false);
  view.setUint32(paddedLen - 8, Math.floor(bitLen / 0x100000000), false);

  const W = new Uint32Array(64);
  const rotr = (n: number, x: number) => (x >>> n) | (x << (32 - n));

  for (let offset = 0; offset < paddedLen; offset += 64) {
    for (let i = 0; i < 16; i++) {
      W[i] = view.getUint32(offset + i * 4, false);
    }
    for (let i = 16; i < 64; i++) {
      const s0 = rotr(7, W[i - 15]) ^ rotr(18, W[i - 15]) ^ (W[i - 15] >>> 3);
      const s1 = rotr(17, W[i - 2]) ^ rotr(19, W[i - 2]) ^ (W[i - 2] >>> 10);
      W[i] = (W[i - 16] + s0 + W[i - 7] + s1) >>> 0;
    }
    let [a, b, c, d, e, f, g, h] = H;
    for (let i = 0; i < 64; i++) {
      const S1 = rotr(6, e) ^ rotr(11, e) ^ rotr(25, e);
      const ch = (e & f) ^ (~e & g);
      const temp1 = (h + S1 + ch + K[i] + W[i]) >>> 0;
      const S0 = rotr(2, a) ^ rotr(13, a) ^ rotr(22, a);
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
    .map((n) => n.toString(16).padStart(8, '0'))
    .join('');
}

export async function sha256Hex(text: string): Promise<string> {
  const bytes = new TextEncoder().encode(text);
  try {
    if (typeof crypto !== 'undefined' && crypto.subtle?.digest) {
      const digest = await crypto.subtle.digest('SHA-256', bytes);
      return Array.from(new Uint8Array(digest))
        .map((b) => b.toString(16).padStart(2, '0'))
        .join('');
    }
  } catch {
    // Fallback below for non-secure file:// context
  }
  return sha256FallbackHex(bytes);
}

export function extractApiKeyPrefix(rawKey: string): string {
  const clean = clampStr(rawKey, 128);
  if (clean.length <= 14) return clean;
  return `${clean.slice(0, 14)}...`;
}

export async function generateDapodikApiKeyPair(): Promise<GeneratedApiKeyPair> {
  const bytes = new Uint8Array(18);
  if (typeof crypto !== 'undefined' && crypto.getRandomValues) {
    crypto.getRandomValues(bytes);
  } else {
    for (let i = 0; i < bytes.length; i++) {
      bytes[i] = Math.floor(Math.random() * 256);
    }
  }
  const hex = Array.from(bytes)
    .map((b) => b.toString(16).padStart(2, '0'))
    .join('');
  const rawKey = `tka_dpk_${hex}`;
  const keyHash = await sha256Hex(rawKey);
  return {
    rawKey,
    keyPrefix: extractApiKeyPrefix(rawKey),
    keyHash,
  };
}

export interface LocalBridgeHealthResponse {
  ok: boolean;
  bridge: string;
  unit: string;
  npsn: string;
  semesterId: string;
  apiKeyConfigured: boolean;
  dapoUrlConfigured: boolean;
  dapoTokenConfigured: boolean;
}

export async function callLocalDapodikBridge<T>(
  endpoint: '/health' | '/verify-key' | '/sync',
  apiKey: string,
  body?: Record<string, unknown>
): Promise<T> {
  const url = `${LOCAL_DAPODIK_BRIDGE_URL}${endpoint}`;
  const method = endpoint === '/health' ? 'GET' : 'POST';
  const headers: Record<string, string> = {};
  if (apiKey.trim()) {
    headers['X-TKA-API-Key'] = apiKey.trim();
  }
  if (method === 'POST') {
    headers['Content-Type'] = 'application/json';
  }

  let res: Response;
  try {
    res = await fetch(url, {
      method,
      headers,
      body: method === 'POST' ? JSON.stringify(body || {}) : undefined,
    });
  } catch {
    throw new Error(
      'Aplikasi Windows PortalTKA_DapodikSync.exe belum berjalan atau Bridge Port 57740 belum diaktifkan.'
    );
  }

  const data = (await res.json().catch(() => ({}))) as { error?: string } & T;
  if (!res.ok) {
    throw new Error(
      data?.error || `Bridge lokal mengembalikan kesalahan HTTP ${res.status}. Periksa Kunci API & Token Dapodik.`
    );
  }
  return data;
}

export interface DapodikCloudExeInfo {
  machineName: string;
  dapoUrl: string;
  npsn: string;
  semesterId: string;
  dapoTokenConfigured: boolean;
}

export interface DapodikCloudPendingRequest {
  requestId: string;
  entities: string[];
  semesterId: string;
  requestedAt: number;
  requestedBy: string;
}

export interface DapodikCloudPushMeta {
  pushId: string;
  pushedAt: number;
  npsn: string;
  schoolName: string;
  gtkCount: number;
  siswaCount: number;
  rombelCount: number;
  sarprasCount: number;
}

export interface DapodikCloudSessionResponse {
  ok: boolean;
  sessionId: string;
  unit: UnitCode;
  keyPrefix: string;
  expiresAt: number;
  connected: boolean;
  lastExeSeenAt: number;
  exeInfo: DapodikCloudExeInfo | null;
  pendingRequest: DapodikCloudPendingRequest | null;
  latestPushMeta?: DapodikCloudPushMeta | null;
}

export interface DapodikCloudPullPayload {
  pushId: string;
  requestId: string;
  pushedAt: number;
  npsn: string;
  schoolName: string;
  semesterId: string;
  gtk: Array<Record<string, unknown>>;
  siswa: Array<Record<string, unknown>>;
  rombel: Array<Record<string, unknown>>;
  prasarana: Array<Record<string, unknown>>;
  sarana: Array<Record<string, unknown>>;
  warnings: string[];
}

function escapeCSharpString(val: string): string {
  return String(val || '')
    .replace(/\\/g, '\\\\')
    .replace(/"/g, '\\"')
    .replace(/\r/g, '')
    .replace(/\n/g, '');
}

function utf8ToBase64(text: string): string {
  const bytes = new TextEncoder().encode(text);
  let bin = '';
  const chunkSize = 0x8000;
  for (let i = 0; i < bytes.length; i += chunkSize) {
    const chunk = bytes.subarray(i, i + chunkSize);
    bin += String.fromCharCode(...Array.from(chunk));
  }
  return btoa(bin);
}

export interface DapodikExePrefill {
  apiKey?: string;
  dapoUrl?: string;
  npsn?: string;
  semesterId?: string;
  dapoToken?: string;
  autoConnectCloud?: boolean;
}

export function buildDapodikSyncCSharpSource(
  portalUrl: string,
  defaultUnit: UnitCode,
  prefill?: DapodikExePrefill
): string {
  const safeUrl = /^https?:\/\//i.test(portalUrl.trim())
    ? portalUrl.trim().replace(/\/+$/, '')
    : 'https://ais-pre-o5uko6vjvz5ixkh47cytxk-88900774945.asia-northeast1.run.app';
  const safeUnit = defaultUnit === 'SMPS' || defaultUnit === 'SDS' ? defaultUnit : 'SMKS';
  const pfApiKey = clampStr(prefill?.apiKey || '', 256);
  const pfDapoUrl = clampStr(prefill?.dapoUrl || '', 300);
  const pfNpsn = clampStr((prefill?.npsn || '').replace(/\D/g, ''), 8);
  const pfSemester = clampStr((prefill?.semesterId || '').replace(/\D/g, ''), 5);
  const pfDapoToken = clampStr(prefill?.dapoToken || '', 400);
  const pfAutoCloud = Boolean(prefill?.autoConnectCloud);

  return `using System;
using System.Collections.Generic;
using System.Diagnostics;
using System.Drawing;
using System.IO;
using System.Net;
using System.Security.Cryptography;
using System.Text;
using System.Threading;
using System.Web.Script.Serialization;
using System.Windows.Forms;

namespace PortalTkaDapodikBridge
{
    public class LocalConfig
    {
        public string PortalUrl { get; set; }
        public string Unit { get; set; }
        public string DapoUrl { get; set; }
        public string Npsn { get; set; }
        public string SemesterId { get; set; }
        public string ApiKeyProtected { get; set; }
        public string DapoTokenProtected { get; set; }
    }

    public class DapoFetchResult
    {
        public bool Ok;
        public int Status;
        public string Error;
        public List<Dictionary<string, object>> Rows = new List<Dictionary<string, object>>();
    }

    public class MainForm : Form
    {
        private TextBox txtPortalUrl;
        private ComboBox cmbUnit;
        private TextBox txtApiKey;
        private CheckBox chkShowApiKey;
        private TextBox txtApiKeyHash;
        private TextBox txtDapoUrl;
        private TextBox txtNpsn;
        private TextBox txtSemester;
        private TextBox txtDapoToken;
        private CheckBox chkShowDapoToken;
        private Button btnGenKey;
        private Button btnCopyKey;
        private Button btnCopyHash;
        private Button btnOpenPortal;
        private Button btnSaveCfg;
        private Button btnTestDapo;
        private Button btnToggleBridge;
        private Button btnExportJson;
        private Button btnToggleCloud;
        private Button btnPushCloudNow;
        private Label lblCloudStatus;
        private Label lblBridgeStatus;
        private TextBox txtLog;

        private HttpListener _listener;
        private Thread _listenerThread;
        private Thread _cloudThread;
        private volatile bool _bridgeRunning = false;
        private volatile bool _cloudRunning = false;
        private volatile bool _cloudPushBusy = false;
        private string _lastHandledRequestId = "";
        private readonly JavaScriptSerializer _json = new JavaScriptSerializer();

        // Thread-safe snapshots of UI configuration so background threads never deadlock on Invoke
        private readonly object _cfgLock = new object();
        private string _snapPortalUrl = "${escapeCSharpString(safeUrl)}";
        private string _snapUnit = "${safeUnit}";
        private string _snapApiKey = "";
        private string _snapDapoUrl = "http://localhost:5774";
        private string _snapNpsn = "";
        private string _snapSemester = "20261";
        private string _snapDapoToken = "";

        public MainForm()
        {
            _json.MaxJsonLength = int.MaxValue;
            InitializeUi();
            LoadSavedConfig();
            ApplyInitialPrefill();
            SyncConfigSnapshot();
            UpdateApiKeyHashPreview();
            this.Shown += delegate
            {
                string pUrl, uVal, aKey, dUrl, npsnV, semV, dTok;
                GetConfigSnapshot(out pUrl, out uVal, out aKey, out dUrl, out npsnV, out semV, out dTok);
                bool shouldAuto = ${pfAutoCloud ? 'true' : 'false'};
                if (shouldAuto && aKey.Length >= 12 && !string.IsNullOrEmpty(dTok))
                {
                    StartCloudConnectInternal(false);
                }
            };
        }

        private void ApplyInitialPrefill()
        {
            string pfApi = "${escapeCSharpString(pfApiKey)}";
            string pfDapoUrl = "${escapeCSharpString(pfDapoUrl)}";
            string pfNpsn = "${escapeCSharpString(pfNpsn)}";
            string pfSem = "${escapeCSharpString(pfSemester)}";
            string pfDapoTok = "${escapeCSharpString(pfDapoToken)}";
            bool changed = false;

            if (!string.IsNullOrEmpty(pfApi)) { txtApiKey.Text = pfApi; changed = true; }
            if (!string.IsNullOrEmpty(pfDapoUrl)) { txtDapoUrl.Text = pfDapoUrl; changed = true; }
            if (!string.IsNullOrEmpty(pfNpsn)) { txtNpsn.Text = pfNpsn; changed = true; }
            if (!string.IsNullOrEmpty(pfSem)) { txtSemester.Text = pfSem; changed = true; }
            if (!string.IsNullOrEmpty(pfDapoTok)) { txtDapoToken.Text = pfDapoTok; changed = true; }

            if (changed)
            {
                SyncConfigSnapshot();
                SaveCurrentConfig();
                AppendLog("Konfigurasi awal dari Portal TKA (Kunci API & Web Key Dapodik) diterapkan.");
            }
        }

        private void SyncConfigSnapshot()
        {
            lock (_cfgLock)
            {
                _snapPortalUrl = (txtPortalUrl.Text ?? "").Trim();
                _snapUnit = cmbUnit.SelectedItem != null ? cmbUnit.SelectedItem.ToString() : "SMKS";
                _snapApiKey = (txtApiKey.Text ?? "").Trim();
                _snapDapoUrl = (txtDapoUrl.Text ?? "").Trim();
                _snapNpsn = (txtNpsn.Text ?? "").Trim();
                _snapSemester = (txtSemester.Text ?? "").Trim();
                _snapDapoToken = (txtDapoToken.Text ?? "").Trim();
            }
        }

        private void GetConfigSnapshot(
            out string portalUrl,
            out string unitVal,
            out string apiKey,
            out string dapoUrl,
            out string npsnVal,
            out string semVal,
            out string dapoToken)
        {
            lock (_cfgLock)
            {
                portalUrl = _snapPortalUrl;
                unitVal = _snapUnit;
                apiKey = _snapApiKey;
                dapoUrl = _snapDapoUrl;
                npsnVal = _snapNpsn;
                semVal = _snapSemester;
                dapoToken = _snapDapoToken;
            }
        }

        private string GetConfigPath()
        {
            string dir = Path.Combine(
                Environment.GetFolderPath(Environment.SpecialFolder.LocalApplicationData),
                "PortalTKA_Dapodik"
            );
            if (!Directory.Exists(dir)) Directory.CreateDirectory(dir);
            return Path.Combine(dir, "config.json");
        }

        private string ProtectSecret(string plain)
        {
            if (string.IsNullOrEmpty(plain)) return "";
            byte[] data = Encoding.UTF8.GetBytes(plain);
            byte[] enc = ProtectedData.Protect(data, null, DataProtectionScope.CurrentUser);
            return Convert.ToBase64String(enc);
        }

        private string UnprotectSecret(string b64)
        {
            if (string.IsNullOrEmpty(b64)) return "";
            try
            {
                byte[] enc = Convert.FromBase64String(b64);
                byte[] dec = ProtectedData.Unprotect(enc, null, DataProtectionScope.CurrentUser);
                return Encoding.UTF8.GetString(dec);
            }
            catch
            {
                return "";
            }
        }

        private void InitializeUi()
        {
            this.Text = "Portal TKA Terpadu - Koneksi Cloud & Bridge Dapodik (.EXE)";
            this.ClientSize = new Size(840, 650);
            this.MinimumSize = new Size(760, 580);
            this.StartPosition = FormStartPosition.CenterScreen;
            this.Font = new Font("Segoe UI", 9F, FontStyle.Regular);
            this.BackColor = Color.FromArgb(248, 250, 252);

            Panel hdr = new Panel();
            hdr.Dock = DockStyle.Top;
            hdr.Height = 58;
            hdr.BackColor = Color.FromArgb(15, 23, 42);
            hdr.Padding = new Padding(16, 8, 16, 8);

            Label lblTitle = new Label();
            lblTitle.Text = "PORTAL TKA TERPADU - KUNCI API & SINKRONISASI DAPODIK";
            lblTitle.ForeColor = Color.White;
            lblTitle.Font = new Font("Segoe UI", 11F, FontStyle.Bold);
            lblTitle.AutoSize = true;
            lblTitle.Location = new Point(16, 8);

            Label lblSub = new Label();
            lblSub.Text = "Yayasan Giat Bangun Negeri | Koneksi Langsung Server Cloud (HTTPS) & Bridge Dapodik Lokal";
            lblSub.ForeColor = Color.FromArgb(148, 163, 184);
            lblSub.Font = new Font("Segoe UI", 8.5F, FontStyle.Regular);
            lblSub.AutoSize = true;
            lblSub.Location = new Point(16, 32);

            hdr.Controls.Add(lblTitle);
            hdr.Controls.Add(lblSub);
            this.Controls.Add(hdr);

            Font normalFont = new Font("Segoe UI", 9F, FontStyle.Regular);
            Font monoFont = new Font("Consolas", 9.5F, FontStyle.Regular);

            // Group 1: Kunci API Portal TKA
            GroupBox grpKey = new GroupBox();
            grpKey.Text = " 1. Pembuat & Pengelola Kunci API Portal TKA ";
            grpKey.Font = new Font("Segoe UI", 9.5F, FontStyle.Bold);
            grpKey.Location = new Point(14, 68);
            grpKey.Size = new Size(812, 182);
            grpKey.Anchor = AnchorStyles.Top | AnchorStyles.Left | AnchorStyles.Right;
            grpKey.BackColor = Color.White;

            Label lUrlPortal = new Label { Text = "URL Portal TKA:", Location = new Point(14, 26), AutoSize = true, Font = normalFont };
            txtPortalUrl = new TextBox { Location = new Point(140, 23), Size = new Size(430, 24), Font = monoFont, Text = "${escapeCSharpString(safeUrl)}" };
            txtPortalUrl.TextChanged += delegate { SyncConfigSnapshot(); };
            Label lUnit = new Label { Text = "Unit:", Location = new Point(580, 26), AutoSize = true, Font = normalFont };
            cmbUnit = new ComboBox { Location = new Point(618, 23), Size = new Size(80, 24), DropDownStyle = ComboBoxStyle.DropDownList, Font = normalFont };
            cmbUnit.Items.AddRange(new object[] { "SMKS", "SMPS", "SDS" });
            cmbUnit.SelectedItem = "${safeUnit}";
            cmbUnit.SelectedIndexChanged += delegate { SyncConfigSnapshot(); };
            btnOpenPortal = new Button { Text = "Buka Portal", Location = new Point(704, 22), Size = new Size(94, 26), Font = normalFont, BackColor = Color.FromArgb(241, 245, 249), ForeColor = Color.FromArgb(15, 23, 42) };
            btnOpenPortal.Click += delegate { OpenPortalBrowser(); };

            Label lApi = new Label { Text = "Kunci API Portal:", Location = new Point(14, 58), AutoSize = true, Font = normalFont };
            txtApiKey = new TextBox { Location = new Point(140, 55), Size = new Size(430, 24), Font = monoFont, UseSystemPasswordChar = true };
            txtApiKey.TextChanged += delegate { SyncConfigSnapshot(); UpdateApiKeyHashPreview(); };
            chkShowApiKey = new CheckBox { Text = "Tampilkan", Location = new Point(580, 58), AutoSize = true, Font = normalFont };
            chkShowApiKey.CheckedChanged += delegate { txtApiKey.UseSystemPasswordChar = !chkShowApiKey.Checked; };

            btnGenKey = new Button { Text = "Buat Kunci API Baru", Location = new Point(140, 86), Size = new Size(160, 28), Font = new Font("Segoe UI", 9F, FontStyle.Bold), BackColor = Color.FromArgb(15, 118, 110), ForeColor = Color.White, FlatStyle = FlatStyle.Flat };
            btnGenKey.Click += delegate { GenerateNewApiKey(); };
            btnCopyKey = new Button { Text = "Salin Kunci API", Location = new Point(308, 86), Size = new Size(128, 28), Font = normalFont, BackColor = Color.FromArgb(241, 245, 249), ForeColor = Color.FromArgb(15, 23, 42) };
            btnCopyKey.Click += delegate { CopySecret(txtApiKey.Text, "Kunci API"); };
            btnCopyHash = new Button { Text = "Salin Hash SHA-256", Location = new Point(444, 86), Size = new Size(146, 28), Font = normalFont, BackColor = Color.FromArgb(241, 245, 249), ForeColor = Color.FromArgb(15, 23, 42) };
            btnCopyHash.Click += delegate { CopySecret(txtApiKeyHash.Text, "Hash SHA-256"); };

            Label lHash = new Label { Text = "Hash SHA-256:", Location = new Point(14, 124), AutoSize = true, Font = normalFont };
            txtApiKeyHash = new TextBox { Location = new Point(140, 121), Size = new Size(658, 24), Font = new Font("Consolas", 8.5F), ReadOnly = true, BackColor = Color.FromArgb(248, 250, 252) };

            Label lApiHint = new Label { Text = "Pastikan URL Portal TKA mengarah ke link publik (https://ais-pre-...), lalu klik Hubungkan Server Cloud di bawah.", Location = new Point(140, 152), AutoSize = true, Font = new Font("Segoe UI", 8.2F), ForeColor = Color.FromArgb(71, 85, 105) };

            grpKey.Controls.AddRange(new Control[] { lUrlPortal, txtPortalUrl, lUnit, cmbUnit, btnOpenPortal, lApi, txtApiKey, chkShowApiKey, btnGenKey, btnCopyKey, btnCopyHash, lHash, txtApiKeyHash, lApiHint });
            this.Controls.Add(grpKey);

            // Group 2: Token Web Service Dapodik
            GroupBox grpDapo = new GroupBox();
            grpDapo.Text = " 2. Konfigurasi Token Web Service Dapodik Lokal ";
            grpDapo.Font = new Font("Segoe UI", 9.5F, FontStyle.Bold);
            grpDapo.Location = new Point(14, 258);
            grpDapo.Size = new Size(812, 134);
            grpDapo.Anchor = AnchorStyles.Top | AnchorStyles.Left | AnchorStyles.Right;
            grpDapo.BackColor = Color.White;

            Label lDapoUrl = new Label { Text = "URL Dapodik Lokal:", Location = new Point(14, 26), AutoSize = true, Font = normalFont };
            txtDapoUrl = new TextBox { Location = new Point(140, 23), Size = new Size(265, 24), Font = monoFont, Text = "http://localhost:5774" };
            txtDapoUrl.TextChanged += delegate { SyncConfigSnapshot(); };
            Label lNpsn = new Label { Text = "NPSN:", Location = new Point(416, 26), AutoSize = true, Font = normalFont };
            txtNpsn = new TextBox { Location = new Point(464, 23), Size = new Size(106, 24), Font = monoFont, MaxLength = 8 };
            txtNpsn.TextChanged += delegate { SyncConfigSnapshot(); };
            Label lSmt = new Label { Text = "Semester:", Location = new Point(584, 26), AutoSize = true, Font = normalFont };
            txtSemester = new TextBox { Location = new Point(654, 23), Size = new Size(86, 24), Font = monoFont, MaxLength = 5, Text = "20261" };
            txtSemester.TextChanged += delegate { SyncConfigSnapshot(); };

            Label lTok = new Label { Text = "Token WebService:", Location = new Point(14, 58), AutoSize = true, Font = normalFont };
            txtDapoToken = new TextBox { Location = new Point(140, 55), Size = new Size(430, 24), Font = monoFont, UseSystemPasswordChar = true };
            txtDapoToken.TextChanged += delegate { SyncConfigSnapshot(); };
            chkShowDapoToken = new CheckBox { Text = "Tampilkan Token", Location = new Point(580, 58), AutoSize = true, Font = normalFont };
            chkShowDapoToken.CheckedChanged += delegate { txtDapoToken.UseSystemPasswordChar = !chkShowDapoToken.Checked; };

            btnSaveCfg = new Button { Text = "Simpan Konfigurasi Lokal", Location = new Point(140, 88), Size = new Size(185, 30), Font = normalFont, BackColor = Color.FromArgb(241, 245, 249), ForeColor = Color.FromArgb(15, 23, 42) };
            btnSaveCfg.Click += delegate { SaveCurrentConfig(); };
            btnTestDapo = new Button { Text = "Tes Koneksi Dapodik", Location = new Point(334, 88), Size = new Size(175, 30), Font = new Font("Segoe UI", 9F, FontStyle.Bold), BackColor = Color.FromArgb(67, 56, 202), ForeColor = Color.White, FlatStyle = FlatStyle.Flat };
            btnTestDapo.Click += delegate { TestDapodikAsync(); };

            grpDapo.Controls.AddRange(new Control[] { lDapoUrl, txtDapoUrl, lNpsn, txtNpsn, lSmt, txtSemester, lTok, txtDapoToken, chkShowDapoToken, btnSaveCfg, btnTestDapo });
            this.Controls.Add(grpDapo);

            // Group 3: Koneksi Langsung Server Cloud & Bridge API
            GroupBox grpBridge = new GroupBox();
            grpBridge.Text = " 3. Koneksi Langsung Server Cloud (HTTPS) & Bridge Lokal (Port 57740) ";
            grpBridge.Font = new Font("Segoe UI", 9.5F, FontStyle.Bold);
            grpBridge.Location = new Point(14, 400);
            grpBridge.Size = new Size(812, 114);
            grpBridge.Anchor = AnchorStyles.Top | AnchorStyles.Left | AnchorStyles.Right;
            grpBridge.BackColor = Color.White;

            btnToggleCloud = new Button { Text = "Hubungkan Server Cloud (Auto)", Location = new Point(14, 24), Size = new Size(230, 32), Font = new Font("Segoe UI", 9F, FontStyle.Bold), BackColor = Color.FromArgb(15, 118, 110), ForeColor = Color.White, FlatStyle = FlatStyle.Flat };
            btnToggleCloud.Click += delegate { ToggleCloudConnect(); };

            btnPushCloudNow = new Button { Text = "Kirim Langsung ke Server Cloud", Location = new Point(252, 24), Size = new Size(235, 32), Font = new Font("Segoe UI", 9F, FontStyle.Bold), BackColor = Color.FromArgb(67, 56, 202), ForeColor = Color.White, FlatStyle = FlatStyle.Flat };
            btnPushCloudNow.Click += delegate { PushDapodikToCloudManualAsync(); };

            lblCloudStatus = new Label { Text = "Cloud: BELUM TERHUBUNG", Location = new Point(498, 31), AutoSize = true, Font = new Font("Segoe UI", 9F, FontStyle.Bold), ForeColor = Color.FromArgb(180, 83, 9) };

            btnToggleBridge = new Button { Text = "Aktifkan Bridge Lokal (Port 57740)", Location = new Point(14, 66), Size = new Size(230, 30), Font = normalFont, BackColor = Color.FromArgb(241, 245, 249), ForeColor = Color.FromArgb(15, 23, 42) };
            btnToggleBridge.Click += delegate { ToggleBridge(); };

            btnExportJson = new Button { Text = "Ekspor GTK/Siswa/Rombel/Sarpras (.json)", Location = new Point(252, 66), Size = new Size(235, 30), Font = normalFont, BackColor = Color.FromArgb(30, 41, 59), ForeColor = Color.White, FlatStyle = FlatStyle.Flat };
            btnExportJson.Click += delegate { ExportAllJsonAsync(); };

            lblBridgeStatus = new Label { Text = "Bridge Lokal: NONAKTIF", Location = new Point(498, 72), AutoSize = true, Font = new Font("Segoe UI", 8.5F, FontStyle.Bold), ForeColor = Color.FromArgb(100, 116, 139) };

            grpBridge.Controls.AddRange(new Control[] { btnToggleCloud, btnPushCloudNow, lblCloudStatus, btnToggleBridge, btnExportJson, lblBridgeStatus });
            this.Controls.Add(grpBridge);

            // Log Box
            txtLog = new TextBox();
            txtLog.Location = new Point(14, 522);
            txtLog.Size = new Size(812, 114);
            txtLog.Anchor = AnchorStyles.Top | AnchorStyles.Bottom | AnchorStyles.Left | AnchorStyles.Right;
            txtLog.Multiline = true;
            txtLog.ReadOnly = true;
            txtLog.ScrollBars = ScrollBars.Vertical;
            txtLog.Font = new Font("Consolas", 8.5F);
            txtLog.BackColor = Color.FromArgb(15, 23, 42);
            txtLog.ForeColor = Color.FromArgb(226, 232, 240);
            this.Controls.Add(txtLog);

            this.FormClosing += delegate { StopCloudConnect(); StopBridge(); };
            AppendLog("Aplikasi siap. Masukkan Kunci API Portal + Token Dapodik, lalu klik 'Hubungkan Server Cloud (Auto)'.");
        }

        private void AppendLog(string msg)
        {
            if (this.IsDisposed) return;
            string line = string.Format("[{0:HH:mm:ss}] {1}", DateTime.Now, msg);
            if (this.InvokeRequired)
            {
                try { this.BeginInvoke((MethodInvoker)delegate { AppendLog(msg); }); } catch { }
                return;
            }
            if (txtLog != null && !txtLog.IsDisposed)
            {
                txtLog.AppendText(line + Environment.NewLine);
            }
        }

        private void UpdateApiKeyHashPreview()
        {
            string raw = (txtApiKey.Text ?? "").Trim();
            if (string.IsNullOrEmpty(raw))
            {
                txtApiKeyHash.Text = "";
                return;
            }
            using (SHA256 sha = SHA256.Create())
            {
                byte[] hash = sha.ComputeHash(Encoding.UTF8.GetBytes(raw));
                StringBuilder sb = new StringBuilder();
                for (int i = 0; i < hash.Length; i++) sb.Append(hash[i].ToString("x2"));
                txtApiKeyHash.Text = sb.ToString();
            }
        }

        private void GenerateNewApiKey()
        {
            byte[] bytes = new byte[18];
            using (RNGCryptoServiceProvider rng = new RNGCryptoServiceProvider())
            {
                rng.GetBytes(bytes);
            }
            StringBuilder sb = new StringBuilder("tka_dpk_");
            for (int i = 0; i < bytes.Length; i++) sb.Append(bytes[i].ToString("x2"));
            txtApiKey.Text = sb.ToString();
            SyncConfigSnapshot();
            UpdateApiKeyHashPreview();
            try
            {
                Clipboard.SetText(txtApiKey.Text);
                AppendLog("Kunci API baru dibuat dan disalin ke clipboard (siap ditempel ke Portal TKA Web).");
            }
            catch
            {
                AppendLog("Kunci API baru dibuat. Gunakan tombol Salin Kunci API untuk menyalin.");
            }
        }

        private void CopySecret(string val, string label)
        {
            string clean = (val ?? "").Trim();
            if (string.IsNullOrEmpty(clean))
            {
                MessageBox.Show(label + " masih kosong.", "Info", MessageBoxButtons.OK, MessageBoxIcon.Information);
                return;
            }
            try
            {
                Clipboard.SetText(clean);
                AppendLog(label + " disalin ke clipboard.");
            }
            catch (Exception ex)
            {
                MessageBox.Show("Gagal menyalin: " + ex.Message, "Error", MessageBoxButtons.OK, MessageBoxIcon.Error);
            }
        }

        private void OpenPortalBrowser()
        {
            string raw = (txtPortalUrl.Text ?? "").Trim();
            Uri u;
            if (!Uri.TryCreate(raw, UriKind.Absolute, out u) || (u.Scheme != Uri.UriSchemeHttp && u.Scheme != Uri.UriSchemeHttps))
            {
                MessageBox.Show("URL Portal TKA harus diawali http:// atau https://", "Validasi URL", MessageBoxButtons.OK, MessageBoxIcon.Warning);
                return;
            }
            Process.Start(new ProcessStartInfo { FileName = u.AbsoluteUri, UseShellExecute = true });
        }

        private void LoadSavedConfig()
        {
            try
            {
                string path = GetConfigPath();
                if (!File.Exists(path)) return;
                string raw = File.ReadAllText(path, Encoding.UTF8);
                LocalConfig cfg = _json.Deserialize<LocalConfig>(raw);
                if (cfg == null) return;
                if (!string.IsNullOrEmpty(cfg.PortalUrl)) txtPortalUrl.Text = cfg.PortalUrl;
                if (!string.IsNullOrEmpty(cfg.Unit) && cmbUnit.Items.Contains(cfg.Unit)) cmbUnit.SelectedItem = cfg.Unit;
                if (!string.IsNullOrEmpty(cfg.DapoUrl)) txtDapoUrl.Text = cfg.DapoUrl;
                if (!string.IsNullOrEmpty(cfg.Npsn)) txtNpsn.Text = cfg.Npsn;
                if (!string.IsNullOrEmpty(cfg.SemesterId)) txtSemester.Text = cfg.SemesterId;
                txtApiKey.Text = UnprotectSecret(cfg.ApiKeyProtected);
                txtDapoToken.Text = UnprotectSecret(cfg.DapoTokenProtected);
                SyncConfigSnapshot();
                AppendLog("Konfigurasi lokal terenkripsi (DPAPI) dimuat.");
            }
            catch (Exception ex)
            {
                AppendLog("Info muat konfigurasi: " + ex.Message);
            }
        }

        private void SaveCurrentConfig()
        {
            try
            {
                SyncConfigSnapshot();
                LocalConfig cfg = new LocalConfig
                {
                    PortalUrl = (txtPortalUrl.Text ?? "").Trim(),
                    Unit = cmbUnit.SelectedItem != null ? cmbUnit.SelectedItem.ToString() : "SMKS",
                    DapoUrl = (txtDapoUrl.Text ?? "").Trim(),
                    Npsn = (txtNpsn.Text ?? "").Trim(),
                    SemesterId = (txtSemester.Text ?? "").Trim(),
                    ApiKeyProtected = ProtectSecret((txtApiKey.Text ?? "").Trim()),
                    DapoTokenProtected = ProtectSecret((txtDapoToken.Text ?? "").Trim())
                };
                File.WriteAllText(GetConfigPath(), _json.Serialize(cfg), Encoding.UTF8);
                AppendLog("Konfigurasi disimpan aman dengan enkripsi Windows DPAPI.");
            }
            catch (Exception ex)
            {
                AppendLog("Gagal menyimpan konfigurasi: " + ex.Message);
            }
        }

        private DapoFetchResult FetchDapodikEndpoint(string baseUrl, string pathAndQuery, string token)
        {
            DapoFetchResult res = new DapoFetchResult();
            try
            {
                Uri baseUri;
                string cleanBase = (baseUrl ?? "").Trim();
                int qIdx = cleanBase.IndexOf('?');
                if (qIdx >= 0) cleanBase = cleanBase.Substring(0, qIdx);
                cleanBase = cleanBase.TrimEnd('/');
                if (cleanBase.EndsWith("/WebService", StringComparison.OrdinalIgnoreCase) &&
                    (pathAndQuery ?? "").TrimStart('/').StartsWith("WebService/", StringComparison.OrdinalIgnoreCase))
                {
                    cleanBase = cleanBase.Substring(0, cleanBase.Length - "/WebService".Length);
                }
                if (!Uri.TryCreate(cleanBase.TrimEnd('/') + "/", UriKind.Absolute, out baseUri) ||
                    (baseUri.Scheme != Uri.UriSchemeHttp && baseUri.Scheme != Uri.UriSchemeHttps))
                {
                    res.Error = "URL Dapodik tidak valid.";
                    return res;
                }
                Uri targetUri = new Uri(baseUri, (pathAndQuery ?? "").TrimStart('/'));
                HttpWebRequest req = (HttpWebRequest)WebRequest.Create(targetUri);
                req.Method = "GET";
                req.Timeout = 20000;
                req.ReadWriteTimeout = 20000;
                req.AllowAutoRedirect = false;
                req.Accept = "application/json";
                req.Headers["Authorization"] = "Bearer " + token;

                using (HttpWebResponse resp = (HttpWebResponse)req.GetResponse())
                {
                    res.Status = (int)resp.StatusCode;
                    using (StreamReader sr = new StreamReader(resp.GetResponseStream(), Encoding.UTF8))
                    {
                        string body = sr.ReadToEnd();
                        string jsonErr = null;
                        res.Rows = ParseDapodikRows(body, out jsonErr);
                        if (!string.IsNullOrEmpty(jsonErr))
                        {
                            res.Ok = false;
                            res.Error = jsonErr;
                            return res;
                        }
                        res.Ok = true;
                    }
                }
            }
            catch (WebException wex)
            {
                HttpWebResponse errResp = wex.Response as HttpWebResponse;
                res.Status = errResp != null ? (int)errResp.StatusCode : 0;
                res.Error = errResp != null
                    ? string.Format("HTTP {0} dari Dapodik ({1})", (int)errResp.StatusCode, wex.Message)
                    : wex.Message;
            }
            catch (Exception ex)
            {
                res.Error = ex.Message;
            }
            return res;
        }

        private List<Dictionary<string, object>> ParseDapodikRows(string jsonBody, out string errorMsg)
        {
            errorMsg = null;
            List<Dictionary<string, object>> list = new List<Dictionary<string, object>>();
            if (string.IsNullOrWhiteSpace(jsonBody)) return list;

            string trimmed = jsonBody.TrimStart();
            if (trimmed.StartsWith("<"))
            {
                errorMsg = "Respons WebService Dapodik berupa HTML, bukan JSON. Periksa URL & Port Dapodik.";
                return list;
            }

            object parsed = _json.DeserializeObject(jsonBody);
            System.Collections.IEnumerable rawEnum = parsed as System.Collections.IEnumerable;
            Dictionary<string, object> dict = parsed as Dictionary<string, object>;
            if (dict != null)
            {
                bool failedFlag = false;
                if (dict.ContainsKey("success") && dict["success"] is bool && !(bool)dict["success"]) failedFlag = true;
                if (dict.ContainsKey("status") && dict["status"] is bool && !(bool)dict["status"]) failedFlag = true;
                if (failedFlag)
                {
                    object m = dict.ContainsKey("message") ? dict["message"] : (dict.ContainsKey("error") ? dict["error"] : null);
                    errorMsg = m != null ? m.ToString() : "WebService Dapodik menolak permintaan (periksa Token & NPSN).";
                    return list;
                }
                if (dict.ContainsKey("rows")) rawEnum = dict["rows"] as System.Collections.IEnumerable;
                else if (dict.ContainsKey("data")) rawEnum = dict["data"] as System.Collections.IEnumerable;
                else rawEnum = null;
            }
            if (rawEnum == null || (rawEnum is string)) return list;

            foreach (object item in rawEnum)
            {
                Dictionary<string, object> row = item as Dictionary<string, object>;
                if (row != null) list.Add(row);
            }
            return list;
        }

        private void TestDapodikAsync()
        {
            string url = (txtDapoUrl.Text ?? "").Trim();
            string npsn = (txtNpsn.Text ?? "").Trim();
            string token = (txtDapoToken.Text ?? "").Trim();
            if (npsn.Length != 8)
            {
                MessageBox.Show("NPSN harus 8 digit angka.", "Validasi", MessageBoxButtons.OK, MessageBoxIcon.Warning);
                return;
            }
            if (string.IsNullOrEmpty(token))
            {
                MessageBox.Show("Masukkan Token WebService Dapodik terlebih dahulu.", "Validasi", MessageBoxButtons.OK, MessageBoxIcon.Warning);
                return;
            }
            SaveCurrentConfig();
            btnTestDapo.Enabled = false;
            AppendLog("Menguji koneksi WebService Dapodik (" + url + ")...");
            Thread t = new Thread(delegate()
            {
                DapoFetchResult r = FetchDapodikEndpoint(url, "/WebService/getSekolah?npsn=" + Uri.EscapeDataString(npsn), token);
                if (!this.IsDisposed)
                {
                    try
                    {
                        this.BeginInvoke((MethodInvoker)delegate
                        {
                            btnTestDapo.Enabled = true;
                            if (r.Ok)
                            {
                                string schoolName = "";
                                if (r.Rows.Count > 0)
                                {
                                    if (r.Rows[0].ContainsKey("nama") && r.Rows[0]["nama"] != null) schoolName = r.Rows[0]["nama"].ToString();
                                    else if (r.Rows[0].ContainsKey("nama_sekolah") && r.Rows[0]["nama_sekolah"] != null) schoolName = r.Rows[0]["nama_sekolah"].ToString();
                                }
                                string msg = string.IsNullOrEmpty(schoolName)
                                    ? "Terhubung ke WebService Dapodik (NPSN " + npsn + ")."
                                    : "Terhubung ke Dapodik: " + schoolName + " (NPSN " + npsn + ").";
                                AppendLog("SUKSES: " + msg);
                                MessageBox.Show(msg, "Koneksi Berhasil", MessageBoxButtons.OK, MessageBoxIcon.Information);
                            }
                            else
                            {
                                AppendLog("GAGAL Tes Dapodik: " + r.Error);
                                MessageBox.Show("Gagal terhubung ke Dapodik:\\n" + r.Error, "Koneksi Gagal", MessageBoxButtons.OK, MessageBoxIcon.Error);
                            }
                        });
                    }
                    catch { }
                }
            });
            t.IsBackground = true;
            t.Start();
        }

        private Dictionary<string, object> PullAllDapodikData(string url, string npsn, string semesterId, string token, List<string> entities)
        {
            string qNpsn = "npsn=" + Uri.EscapeDataString(npsn);
            string qSem = !string.IsNullOrEmpty(semesterId) ? "&semester_id=" + Uri.EscapeDataString(semesterId) : "";
            string schoolName = "";
            List<string> warnings = new List<string>();

            DapoFetchResult school = FetchDapodikEndpoint(url, "/WebService/getSekolah?" + qNpsn, token);
            if (school.Ok && school.Rows.Count > 0)
            {
                object nm = school.Rows[0].ContainsKey("nama") ? school.Rows[0]["nama"] : (school.Rows[0].ContainsKey("nama_sekolah") ? school.Rows[0]["nama_sekolah"] : "");
                schoolName = nm != null ? nm.ToString() : "";
            }
            else if (!school.Ok && !string.IsNullOrEmpty(school.Error))
            {
                warnings.Add("Sekolah: " + school.Error);
            }

            List<Dictionary<string, object>> gtk = new List<Dictionary<string, object>>();
            List<Dictionary<string, object>> siswa = new List<Dictionary<string, object>>();
            List<Dictionary<string, object>> rombel = new List<Dictionary<string, object>>();
            List<Dictionary<string, object>> prasarana = new List<Dictionary<string, object>>();
            List<Dictionary<string, object>> sarana = new List<Dictionary<string, object>>();

            if (entities.Contains("gtk"))
            {
                DapoFetchResult r = FetchDapodikEndpoint(url, "/WebService/getGtk?" + qNpsn + qSem, token);
                if (r.Ok) gtk = r.Rows; else warnings.Add("GTK: " + r.Error);
            }
            if (entities.Contains("siswa"))
            {
                DapoFetchResult r = FetchDapodikEndpoint(url, "/WebService/getPesertaDidik?" + qNpsn + qSem, token);
                if (r.Ok) siswa = r.Rows; else warnings.Add("Siswa: " + r.Error);
            }
            if (entities.Contains("rombel"))
            {
                DapoFetchResult r = FetchDapodikEndpoint(url, "/WebService/getRombonganBelajar?" + qNpsn + qSem, token);
                if (r.Ok) rombel = r.Rows; else warnings.Add("Rombel: " + r.Error);
            }
            if (entities.Contains("sarpras"))
            {
                DapoFetchResult p = FetchDapodikEndpoint(url, "/WebService/getPrasarana?" + qNpsn, token);
                if (!p.Ok && p.Status == 404) p = FetchDapodikEndpoint(url, "/WebService/getRuang?" + qNpsn, token);
                if (p.Ok) prasarana = p.Rows; else warnings.Add("Prasarana: " + p.Error);

                DapoFetchResult s = FetchDapodikEndpoint(url, "/WebService/getSarana?" + qNpsn, token);
                if (!s.Ok && s.Status == 404) s = FetchDapodikEndpoint(url, "/WebService/getAlat?" + qNpsn, token);
                if (s.Ok) sarana = s.Rows; else warnings.Add("Sarana: " + s.Error);
            }

            Dictionary<string, object> payload = new Dictionary<string, object>();
            payload["ok"] = true;
            payload["schoolName"] = schoolName;
            payload["npsn"] = npsn;
            payload["semesterId"] = semesterId;
            payload["gtk"] = gtk;
            payload["siswa"] = siswa;
            payload["rombel"] = rombel;
            payload["prasarana"] = prasarana;
            payload["sarana"] = sarana;
            payload["warnings"] = warnings;
            return payload;
        }

        private void ExportAllJsonAsync()
        {
            string url = (txtDapoUrl.Text ?? "").Trim();
            string npsn = (txtNpsn.Text ?? "").Trim();
            string sem = (txtSemester.Text ?? "").Trim();
            string token = (txtDapoToken.Text ?? "").Trim();
            if (npsn.Length != 8 || string.IsNullOrEmpty(token))
            {
                MessageBox.Show("Pastikan NPSN (8 digit) dan Token WebService Dapodik sudah diisi.", "Validasi", MessageBoxButtons.OK, MessageBoxIcon.Warning);
                return;
            }
            SaveCurrentConfig();
            btnExportJson.Enabled = false;
            AppendLog("Menarik data GTK, Siswa, Rombel, dan Sarpras dari Dapodik lokal...");
            Thread t = new Thread(delegate()
            {
                List<string> ents = new List<string> { "gtk", "siswa", "rombel", "sarpras" };
                Dictionary<string, object> payload = PullAllDapodikData(url, npsn, sem, token, ents);
                if (!this.IsDisposed)
                {
                    try
                    {
                        this.BeginInvoke((MethodInvoker)delegate
                        {
                            btnExportJson.Enabled = true;
                            int cGtk = ((List<Dictionary<string, object>>)payload["gtk"]).Count;
                            int cSiswa = ((List<Dictionary<string, object>>)payload["siswa"]).Count;
                            int cRombel = ((List<Dictionary<string, object>>)payload["rombel"]).Count;
                            int cSarpras = ((List<Dictionary<string, object>>)payload["prasarana"]).Count + ((List<Dictionary<string, object>>)payload["sarana"]).Count;
                            AppendLog(string.Format("Data ditarik -> GTK: {0}, Siswa: {1}, Rombel: {2}, Sarpras: {3}", cGtk, cSiswa, cRombel, cSarpras));
                            SaveFileDialog sfd = new SaveFileDialog();
                            sfd.Filter = "JSON Dapodik (*.json)|*.json";
                            sfd.FileName = string.Format("Dapodik_Sync_{0}_{1:yyyyMMdd_HHmm}.json", npsn, DateTime.Now);
                            if (sfd.ShowDialog() == DialogResult.OK)
                            {
                                File.WriteAllText(sfd.FileName, _json.Serialize(payload), Encoding.UTF8);
                                AppendLog("File JSON tersimpan: " + sfd.FileName);
                            }
                        });
                    }
                    catch { }
                }
            });
            t.IsBackground = true;
            t.Start();
        }

        private static bool SecureEquals(string a, string b)
        {
            byte[] ba = Encoding.UTF8.GetBytes(a ?? "");
            byte[] bb = Encoding.UTF8.GetBytes(b ?? "");
            int diff = ba.Length ^ bb.Length;
            int minLen = Math.Min(ba.Length, bb.Length);
            for (int i = 0; i < minLen; i++) diff |= (ba[i] ^ bb[i]);
            return diff == 0 && ba.Length > 0;
        }

        private bool IsAllowedCorsOrigin(string origin, string configuredPortalUrl)
        {
            if (string.IsNullOrEmpty(origin)) return false;
            if (origin == "null") return true; // standalone local HTML file://
            Uri u;
            if (!Uri.TryCreate(origin, UriKind.Absolute, out u)) return false;
            string host = (u.Host ?? "").ToLowerInvariant();
            if (u.Scheme == "https" && (host.EndsWith(".run.app") || host.EndsWith(".web.app") || host.EndsWith(".firebaseapp.com"))) return true;
            if (u.Scheme == "http" && (host == "localhost" || host == "127.0.0.1")) return true;
            Uri portalUri;
            if (!string.IsNullOrEmpty(configuredPortalUrl) && Uri.TryCreate(configuredPortalUrl, UriKind.Absolute, out portalUri))
            {
                if (string.Equals(u.Scheme, portalUri.Scheme, StringComparison.OrdinalIgnoreCase) &&
                    string.Equals(host, portalUri.Host, StringComparison.OrdinalIgnoreCase) &&
                    u.Port == portalUri.Port)
                {
                    return true;
                }
            }
            return false;
        }

        private void ApplyCorsHeaders(HttpListenerRequest req, HttpListenerResponse resp, string configuredPortalUrl)
        {
            string origin = req.Headers["Origin"];
            if (IsAllowedCorsOrigin(origin, configuredPortalUrl))
            {
                resp.Headers["Access-Control-Allow-Origin"] = origin;
                resp.Headers["Vary"] = "Origin";
            }
            resp.Headers["Access-Control-Allow-Private-Network"] = "true";
            resp.Headers["Access-Control-Allow-Headers"] = "Content-Type, X-TKA-API-Key";
            resp.Headers["Access-Control-Allow-Methods"] = "GET, POST, OPTIONS";
        }

        private void WriteJsonResponse(HttpListenerResponse resp, int status, object data)
        {
            byte[] buf = Encoding.UTF8.GetBytes(_json.Serialize(data));
            resp.StatusCode = status;
            resp.ContentType = "application/json; charset=utf-8";
            resp.ContentLength64 = buf.Length;
            resp.OutputStream.Write(buf, 0, buf.Length);
            resp.OutputStream.Close();
        }

        private void ToggleBridge()
        {
            if (_bridgeRunning)
            {
                StopBridge();
                return;
            }
            string apiKey = (txtApiKey.Text ?? "").Trim();
            if (apiKey.Length < 12)
            {
                MessageBox.Show("Buat atau masukkan Kunci API Portal TKA terlebih dahulu sebelum mengaktifkan Bridge.", "Kunci API Diperlukan", MessageBoxButtons.OK, MessageBoxIcon.Warning);
                return;
            }
            SaveCurrentConfig();
            try
            {
                _listener = new HttpListener();
                _listener.Prefixes.Add("http://127.0.0.1:57740/");
                _listener.Start();
                _bridgeRunning = true;
                btnToggleBridge.Text = "Hentikan Bridge Lokal (57740)";
                btnToggleBridge.BackColor = Color.FromArgb(185, 28, 28);
                btnToggleBridge.ForeColor = Color.White;
                lblBridgeStatus.Text = "Bridge: AKTIF (127.0.0.1:57740)";
                lblBridgeStatus.ForeColor = Color.FromArgb(21, 128, 61);
                AppendLog("Bridge API Lokal AKTIF di http://127.0.0.1:57740 (dilindungi Kunci API).");

                _listenerThread = new Thread(BridgeLoop);
                _listenerThread.IsBackground = true;
                _listenerThread.Start();
            }
            catch (Exception ex)
            {
                AppendLog("Gagal memulai Bridge API Port 57740: " + ex.Message);
                MessageBox.Show("Gagal membuka Port 57740:\\n" + ex.Message, "Error Bridge", MessageBoxButtons.OK, MessageBoxIcon.Error);
                StopBridge();
            }
        }

        private void StopBridge()
        {
            _bridgeRunning = false;
            try { if (_listener != null) _listener.Close(); } catch { }
            _listener = null;
            if (!this.IsDisposed)
            {
                try
                {
                    this.BeginInvoke((MethodInvoker)delegate
                    {
                        btnToggleBridge.Text = "Aktifkan Bridge Lokal (Port 57740)";
                        btnToggleBridge.BackColor = Color.FromArgb(241, 245, 249);
                        btnToggleBridge.ForeColor = Color.FromArgb(15, 23, 42);
                        lblBridgeStatus.Text = "Bridge Lokal: NONAKTIF";
                        lblBridgeStatus.ForeColor = Color.FromArgb(100, 116, 139);
                    });
                }
                catch { }
            }
        }

        private void BridgeLoop()
        {
            while (_bridgeRunning && _listener != null)
            {
                try
                {
                    HttpListenerContext ctx = _listener.GetContext();
                    ThreadPool.QueueUserWorkItem(delegate(object state)
                    {
                        HandleBridgeRequest((HttpListenerContext)state);
                    }, ctx);
                }
                catch
                {
                    if (!_bridgeRunning) break;
                }
            }
        }

        private void HandleBridgeRequest(HttpListenerContext ctx)
        {
            HttpListenerRequest req = ctx.Request;
            HttpListenerResponse resp = ctx.Response;
            try
            {
                string portalUrlCfg;
                string unitVal;
                string expectedKey;
                string dapoUrl;
                string npsnVal;
                string semVal;
                string dapoToken;
                GetConfigSnapshot(out portalUrlCfg, out unitVal, out expectedKey, out dapoUrl, out npsnVal, out semVal, out dapoToken);

                ApplyCorsHeaders(req, resp, portalUrlCfg);
                if (req.HttpMethod == "OPTIONS")
                {
                    resp.StatusCode = 204;
                    resp.Close();
                    return;
                }

                string path = (req.Url != null ? req.Url.AbsolutePath : "/").ToLowerInvariant();

                if (path == "/health" && req.HttpMethod == "GET")
                {
                    Dictionary<string, object> health = new Dictionary<string, object>();
                    health["ok"] = true;
                    health["bridge"] = "PortalTKA_DapodikSync";
                    health["unit"] = unitVal;
                    health["npsn"] = npsnVal;
                    health["semesterId"] = semVal;
                    health["apiKeyConfigured"] = !string.IsNullOrEmpty(expectedKey);
                    health["dapoUrlConfigured"] = !string.IsNullOrEmpty(dapoUrl);
                    health["dapoTokenConfigured"] = !string.IsNullOrEmpty(dapoToken);
                    WriteJsonResponse(resp, 200, health);
                    return;
                }

                string sentKey = (req.Headers["X-TKA-API-Key"] ?? "").Trim();
                if (!SecureEquals(sentKey, expectedKey))
                {
                    AppendLog("Permintaan ditolak (401): Kunci API tidak cocok.");
                    Dictionary<string, object> err = new Dictionary<string, object>();
                    err["error"] = "Kunci API Portal TKA tidak valid atau tidak cocok dengan aplikasi EXE.";
                    WriteJsonResponse(resp, 401, err);
                    return;
                }

                if (path == "/verify-key" && req.HttpMethod == "POST")
                {
                    Dictionary<string, object> ok = new Dictionary<string, object>();
                    ok["ok"] = true;
                    ok["unit"] = unitVal;
                    ok["npsn"] = npsnVal;
                    AppendLog("Verifikasi Kunci API dari browser berhasil (" + unitVal + ").");
                    WriteJsonResponse(resp, 200, ok);
                    return;
                }

                if (path == "/sync" && req.HttpMethod == "POST")
                {
                    if (npsnVal.Length != 8 || string.IsNullOrEmpty(dapoToken) || string.IsNullOrEmpty(dapoUrl))
                    {
                        Dictionary<string, object> bad = new Dictionary<string, object>();
                        bad["error"] = "Pengaturan URL Dapodik, NPSN (8 digit), atau Token WebService di EXE belum lengkap.";
                        WriteJsonResponse(resp, 400, bad);
                        return;
                    }
                    string reqBody = "";
                    using (StreamReader sr = new StreamReader(req.InputStream, Encoding.UTF8)) reqBody = sr.ReadToEnd();
                    List<string> entities = new List<string> { "gtk", "siswa", "rombel", "sarpras" };
                    string reqSem = semVal;
                    if (!string.IsNullOrWhiteSpace(reqBody))
                    {
                        Dictionary<string, object> parsed = _json.DeserializeObject(reqBody) as Dictionary<string, object>;
                        if (parsed != null)
                        {
                            if (parsed.ContainsKey("semesterId") && parsed["semesterId"] != null && !string.IsNullOrWhiteSpace(parsed["semesterId"].ToString()))
                                reqSem = parsed["semesterId"].ToString().Trim();
                            System.Collections.IEnumerable reqEnt = parsed.ContainsKey("entities") ? parsed["entities"] as System.Collections.IEnumerable : null;
                            if (reqEnt != null && !(reqEnt is string))
                            {
                                List<string> chosen = new List<string>();
                                foreach (object item in reqEnt)
                                {
                                    if (item != null) chosen.Add(item.ToString().ToLowerInvariant());
                                }
                                if (chosen.Count > 0) entities = chosen;
                            }
                        }
                    }

                    AppendLog("Sinkronisasi via Bridge API dimulai untuk NPSN " + npsnVal + "...");
                    Dictionary<string, object> syncData = PullAllDapodikData(dapoUrl, npsnVal, reqSem, dapoToken, entities);
                    AppendLog("Sinkronisasi Bridge selesai & dikirim ke Portal TKA Web.");
                    WriteJsonResponse(resp, 200, syncData);
                    return;
                }

                Dictionary<string, object> notFound = new Dictionary<string, object>();
                notFound["error"] = "Endpoint bridge tidak ditemukan.";
                WriteJsonResponse(resp, 404, notFound);
            }
            catch (Exception ex)
            {
                AppendLog("Error Bridge: " + ex.Message);
                try
                {
                    Dictionary<string, object> errObj = new Dictionary<string, object>();
                    errObj["error"] = ex.Message;
                    WriteJsonResponse(resp, 500, errObj);
                }
                catch { }
            }
        }

        private Dictionary<string, object> PostPortalCloudJson(string portalUrl, string apiPath, string apiKey, Dictionary<string, object> payload, out int httpStatus, out string errorMsg)
        {
            httpStatus = 0;
            errorMsg = "";
            try
            {
                Uri baseUri;
                if (!Uri.TryCreate((portalUrl ?? "").Trim(), UriKind.Absolute, out baseUri) ||
                    (baseUri.Scheme != Uri.UriSchemeHttp && baseUri.Scheme != Uri.UriSchemeHttps))
                {
                    errorMsg = "URL Portal TKA tidak valid (harus https://...).";
                    return null;
                }
                if (baseUri.Host.StartsWith("ais-dev-", StringComparison.OrdinalIgnoreCase))
                {
                    errorMsg = "URL Portal memakai host pratinjau ais-dev-. Ganti ke Link Publik (https://ais-pre-...).";
                    return null;
                }
                Uri rootOrigin = new Uri(baseUri.GetLeftPart(UriPartial.Authority) + "/");
                Uri targetUri = new Uri(rootOrigin, (apiPath ?? "").TrimStart('/'));
                HttpWebRequest req = (HttpWebRequest)WebRequest.Create(targetUri);
                req.Method = "POST";
                req.AllowAutoRedirect = false;
                req.Timeout = 30000;
                req.ReadWriteTimeout = 30000;
                req.ContentType = "application/json; charset=utf-8";
                req.Accept = "application/json";
                req.Headers["X-TKA-API-Key"] = apiKey;

                byte[] bodyBytes = Encoding.UTF8.GetBytes(_json.Serialize(payload ?? new Dictionary<string, object>()));
                req.ContentLength = bodyBytes.Length;
                using (Stream reqStream = req.GetRequestStream())
                {
                    reqStream.Write(bodyBytes, 0, bodyBytes.Length);
                }

                using (HttpWebResponse resp = (HttpWebResponse)req.GetResponse())
                {
                    httpStatus = (int)resp.StatusCode;
                    string ctype = (resp.ContentType ?? "").ToLowerInvariant();
                    using (StreamReader sr = new StreamReader(resp.GetResponseStream(), Encoding.UTF8))
                    {
                        string rawText = sr.ReadToEnd();
                        if (httpStatus >= 300 && httpStatus < 400)
                        {
                            errorMsg = "Server Cloud mengarahkan ke halaman login. Pastikan URL Portal menggunakan Link Publik (https://ais-pre-...).";
                            return null;
                        }
                        if (ctype.Contains("text/html") || rawText.TrimStart().StartsWith("<"))
                        {
                            errorMsg = "Respons server berupa halaman HTML login. Pastikan URL Portal menggunakan Link Publik (https://ais-pre-...).";
                            return null;
                        }
                        return _json.DeserializeObject(rawText) as Dictionary<string, object>;
                    }
                }
            }
            catch (WebException wex)
            {
                HttpWebResponse errResp = wex.Response as HttpWebResponse;
                if (errResp != null)
                {
                    httpStatus = (int)errResp.StatusCode;
                    try
                    {
                        using (StreamReader sr = new StreamReader(errResp.GetResponseStream(), Encoding.UTF8))
                        {
                            string errBody = sr.ReadToEnd();
                            Dictionary<string, object> parsedErr = _json.DeserializeObject(errBody) as Dictionary<string, object>;
                            if (parsedErr != null && parsedErr.ContainsKey("error") && parsedErr["error"] != null)
                            {
                                errorMsg = parsedErr["error"].ToString();
                                return null;
                            }
                        }
                    }
                    catch { }
                    errorMsg = string.Format("HTTP {0}: {1}", httpStatus, wex.Message);
                }
                else
                {
                    errorMsg = wex.Message;
                }
                return null;
            }
            catch (Exception ex)
            {
                errorMsg = ex.Message;
                return null;
            }
        }

        private void SetCloudStatusUi(string text, Color color)
        {
            if (this.IsDisposed) return;
            try
            {
                this.BeginInvoke((MethodInvoker)delegate
                {
                    if (!lblCloudStatus.IsDisposed)
                    {
                        lblCloudStatus.Text = text;
                        lblCloudStatus.ForeColor = color;
                    }
                });
            }
            catch { }
        }

        private void ToggleCloudConnect()
        {
            if (_cloudRunning)
            {
                StopCloudConnect();
                return;
            }
            StartCloudConnectInternal(true);
        }

        private void StartCloudConnectInternal(bool interactive)
        {
            if (_cloudRunning) return;
            string portalUrl = (txtPortalUrl.Text ?? "").Trim();
            string apiKey = (txtApiKey.Text ?? "").Trim();
            if (!portalUrl.StartsWith("http://", StringComparison.OrdinalIgnoreCase) && !portalUrl.StartsWith("https://", StringComparison.OrdinalIgnoreCase))
            {
                if (interactive)
                    MessageBox.Show("Isi URL Portal TKA yang valid terlebih dahulu (https://...).", "URL Portal", MessageBoxButtons.OK, MessageBoxIcon.Warning);
                return;
            }
            if (apiKey.Length < 12)
            {
                if (interactive)
                    MessageBox.Show("Buat atau tempel Kunci API Portal TKA terlebih dahulu.", "Kunci API Diperlukan", MessageBoxButtons.OK, MessageBoxIcon.Warning);
                return;
            }
            SaveCurrentConfig();
            _cloudRunning = true;
            btnToggleCloud.Text = "Putuskan Server Cloud";
            btnToggleCloud.BackColor = Color.FromArgb(185, 28, 28);
            btnToggleCloud.ForeColor = Color.White;
            SetCloudStatusUi("Cloud: MENGHUBUNGKAN...", Color.FromArgb(180, 83, 9));
            AppendLog("Menghubungkan ke Server Cloud (" + portalUrl + ")...");

            _cloudThread = new Thread(CloudHeartbeatLoop);
            _cloudThread.IsBackground = true;
            _cloudThread.Start();
        }

        private void StopCloudConnect()
        {
            _cloudRunning = false;
            if (!this.IsDisposed)
            {
                try
                {
                    this.BeginInvoke((MethodInvoker)delegate
                    {
                        btnToggleCloud.Text = "Hubungkan Server Cloud (Auto)";
                        btnToggleCloud.BackColor = Color.FromArgb(15, 118, 110);
                        btnToggleCloud.ForeColor = Color.White;
                        lblCloudStatus.Text = "Cloud: TERPUTUS";
                        lblCloudStatus.ForeColor = Color.FromArgb(180, 83, 9);
                    });
                }
                catch { }
            }
        }

        private void CloudHeartbeatLoop()
        {
            string lastErrorLogged = "";
            while (_cloudRunning)
            {
                try
                {
                    string portalUrl;
                    string unitVal;
                    string apiKey;
                    string dapoUrl;
                    string npsnVal;
                    string semVal;
                    string dapoToken;
                    GetConfigSnapshot(out portalUrl, out unitVal, out apiKey, out dapoUrl, out npsnVal, out semVal, out dapoToken);

                    Dictionary<string, object> pingBody = new Dictionary<string, object>();
                    pingBody["machineName"] = Environment.MachineName;
                    pingBody["dapoUrl"] = dapoUrl;
                    pingBody["npsn"] = npsnVal;
                    pingBody["semesterId"] = semVal;
                    pingBody["dapoTokenConfigured"] = !string.IsNullOrEmpty(dapoToken);

                    int statusCode;
                    string errMsg;
                    Dictionary<string, object> resp = PostPortalCloudJson(portalUrl, "/api/dapodik/cloud-ping", apiKey, pingBody, out statusCode, out errMsg);
                    if (resp != null && resp.ContainsKey("ok") && Convert.ToBoolean(resp["ok"]))
                    {
                        string unitResp = resp.ContainsKey("unit") && resp["unit"] != null ? resp["unit"].ToString() : unitVal;
                        if (lastErrorLogged != "CONNECTED")
                        {
                            AppendLog("TERHUBUNG ke Server Cloud Portal TKA (" + unitResp + "). Siap menerima perintah & mengirim data.");
                            lastErrorLogged = "CONNECTED";
                        }
                        SetCloudStatusUi("Cloud: TERHUBUNG (" + unitResp + ")", Color.FromArgb(21, 128, 61));

                        Dictionary<string, object> pending = resp.ContainsKey("pendingRequest") ? resp["pendingRequest"] as Dictionary<string, object> : null;
                        if (pending != null && !_cloudPushBusy)
                        {
                            string reqId = pending.ContainsKey("requestId") && pending["requestId"] != null ? pending["requestId"].ToString() : "";
                            if (!string.IsNullOrEmpty(reqId) && reqId != _lastHandledRequestId)
                            {
                                _lastHandledRequestId = reqId;
                                List<string> reqEntities = new List<string> { "gtk", "siswa", "rombel", "sarpras" };
                                System.Collections.IEnumerable entEnum = pending.ContainsKey("entities") ? pending["entities"] as System.Collections.IEnumerable : null;
                                if (entEnum != null && !(entEnum is string))
                                {
                                    List<string> parsedEnts = new List<string>();
                                    foreach (object item in entEnum)
                                    {
                                        if (item != null) parsedEnts.Add(item.ToString().ToLowerInvariant());
                                    }
                                    if (parsedEnts.Count > 0) reqEntities = parsedEnts;
                                }
                                string reqSem = pending.ContainsKey("semesterId") && pending["semesterId"] != null && !string.IsNullOrWhiteSpace(pending["semesterId"].ToString())
                                    ? pending["semesterId"].ToString().Trim()
                                    : semVal;

                                AppendLog("Menerima perintah sinkronisasi jarak jauh dari Portal Cloud...");
                                ExecutePushToCloud(portalUrl, apiKey, dapoUrl, npsnVal, reqSem, dapoToken, reqEntities, reqId);
                            }
                        }
                    }
                    else
                    {
                        SetCloudStatusUi("Cloud: MENUNGGU PORTAL", Color.FromArgb(180, 83, 9));
                        if (!string.IsNullOrEmpty(errMsg) && errMsg != lastErrorLogged)
                        {
                            AppendLog("Info Koneksi Cloud: " + errMsg);
                            lastErrorLogged = errMsg;
                        }
                    }
                }
                catch (Exception ex)
                {
                    if (ex.Message != lastErrorLogged)
                    {
                        AppendLog("Error Koneksi Cloud: " + ex.Message);
                        lastErrorLogged = ex.Message;
                    }
                }

                for (int i = 0; i < 25; i++)
                {
                    if (!_cloudRunning) break;
                    Thread.Sleep(100);
                }
            }
        }

        private bool ExecutePushToCloud(string portalUrl, string apiKey, string dapoUrl, string npsnVal, string semVal, string dapoToken, List<string> entities, string requestId)
        {
            if (_cloudPushBusy) return false;
            _cloudPushBusy = true;
            try
            {
                if (npsnVal.Length != 8 || string.IsNullOrEmpty(dapoToken) || string.IsNullOrEmpty(dapoUrl))
                {
                    AppendLog("GAGAL Push Cloud: URL Dapodik, NPSN (8 digit), atau Token WebService belum lengkap.");
                    return false;
                }
                AppendLog("Menarik data Dapodik lokal untuk dikirim ke Server Cloud...");
                Dictionary<string, object> payload = PullAllDapodikData(dapoUrl, npsnVal, semVal, dapoToken, entities);
                payload["requestId"] = requestId ?? "";

                int cGtk = ((List<Dictionary<string, object>>)payload["gtk"]).Count;
                int cSiswa = ((List<Dictionary<string, object>>)payload["siswa"]).Count;
                int cRombel = ((List<Dictionary<string, object>>)payload["rombel"]).Count;
                int cSarpras = ((List<Dictionary<string, object>>)payload["prasarana"]).Count + ((List<Dictionary<string, object>>)payload["sarana"]).Count;

                int statusCode;
                string errMsg;
                Dictionary<string, object> res = PostPortalCloudJson(portalUrl, "/api/dapodik/cloud-push", apiKey, payload, out statusCode, out errMsg);
                if (res != null && res.ContainsKey("ok") && Convert.ToBoolean(res["ok"]))
                {
                    AppendLog(string.Format("SUKSES KIRIM KE CLOUD -> GTK: {0}, Siswa: {1}, Rombel: {2}, Sarpras: {3}", cGtk, cSiswa, cRombel, cSarpras));
                    return true;
                }
                AppendLog("GAGAL mengirim data ke Server Cloud: " + (string.IsNullOrEmpty(errMsg) ? "Respons tidak valid." : errMsg));
                return false;
            }
            finally
            {
                _cloudPushBusy = false;
            }
        }

        private void PushDapodikToCloudManualAsync()
        {
            string portalUrl = (txtPortalUrl.Text ?? "").Trim();
            string apiKey = (txtApiKey.Text ?? "").Trim();
            string dapoUrl = (txtDapoUrl.Text ?? "").Trim();
            string npsnVal = (txtNpsn.Text ?? "").Trim();
            string semVal = (txtSemester.Text ?? "").Trim();
            string dapoToken = (txtDapoToken.Text ?? "").Trim();

            if (apiKey.Length < 12 || npsnVal.Length != 8 || string.IsNullOrEmpty(dapoToken))
            {
                MessageBox.Show("Pastikan Kunci API Portal, NPSN (8 digit), dan Token WebService Dapodik sudah diisi.", "Validasi", MessageBoxButtons.OK, MessageBoxIcon.Warning);
                return;
            }
            SaveCurrentConfig();
            btnPushCloudNow.Enabled = false;
            Thread t = new Thread(delegate()
            {
                List<string> ents = new List<string> { "gtk", "siswa", "rombel", "sarpras" };
                bool ok = ExecutePushToCloud(portalUrl, apiKey, dapoUrl, npsnVal, semVal, dapoToken, ents, "");
                if (!this.IsDisposed)
                {
                    try
                    {
                        this.BeginInvoke((MethodInvoker)delegate
                        {
                            btnPushCloudNow.Enabled = true;
                            if (ok)
                            {
                                MessageBox.Show("Data GTK, Siswa, Rombel & Sarpras berhasil dikirim langsung ke Server Cloud Portal TKA.", "Sinkron Cloud Berhasil", MessageBoxButtons.OK, MessageBoxIcon.Information);
                            }
                            else
                            {
                                MessageBox.Show("Gagal mengirim ke Server Cloud. Periksa Log di bagian bawah jendela aplikasi.", "Sinkron Cloud Gagal", MessageBoxButtons.OK, MessageBoxIcon.Error);
                            }
                        });
                    }
                    catch { }
                }
            });
            t.IsBackground = true;
            t.Start();
        }

        [STAThread]
        public static void Main()
        {
            try
            {
                ServicePointManager.SecurityProtocol = (SecurityProtocolType)3072 | (SecurityProtocolType)768 | SecurityProtocolType.Tls;
            }
            catch { }
            Application.EnableVisualStyles();
            Application.SetCompatibleTextRenderingDefault(false);
            Application.Run(new MainForm());
        }
    }
}
`;
}

export function downloadDapodikExeBuilder(
  portalUrl: string,
  defaultUnit: UnitCode,
  prefill?: DapodikExePrefill
): void {
  const csSource = buildDapodikSyncCSharpSource(portalUrl, defaultUnit, prefill);
  const b64 = utf8ToBase64(csSource);
  const wrappedB64 = b64.match(/.{1,76}/g)?.join('\r\n') || b64;

  const batScript = [
    '@echo off',
    'setlocal EnableExtensions',
    'title Pembuat PortalTKA_DapodikSync.exe - Yayasan Giat Bangun Negeri',
    'set "TKA_BAT_PATH=%~f0"',
    'set "DESKTOP_DIR="',
    'for /f "usebackq delims=" %%D in (`powershell -NoProfile -ExecutionPolicy Bypass -Command "[Environment]::GetFolderPath(\'Desktop\')" 2^>nul`) do set "DESKTOP_DIR=%%D"',
    'if "%DESKTOP_DIR%"=="" set "DESKTOP_DIR=%USERPROFILE%\\Desktop"',
    'set "OUT_DIR=%DESKTOP_DIR%\\PortalTKA_Dapodik"',
    'if not exist "%OUT_DIR%" mkdir "%OUT_DIR%"',
    'if not exist "%OUT_DIR%" (',
    '  echo [GAGAL] Tidak dapat membuat folder output: "%OUT_DIR%"',
    '  pause',
    '  exit /b 1',
    ')',
    'set "TKA_CS_OUT=%OUT_DIR%\\PortalTKA_DapodikSync.cs"',
    'set "TKA_VBS_TMP=%OUT_DIR%\\_tka_extract.vbs"',
    'set "EXE_OUT=%OUT_DIR%\\PortalTKA_DapodikSync.exe"',
    'echo ============================================================',
    'echo  PORTAL TKA TERPADU - PEMBUAT FILE .EXE BRIDGE DAPODIK',
    'echo ============================================================',
    'echo.',
    'echo Folder tujuan: "%OUT_DIR%"',
    'echo.',
    'echo [1/3] Mengekstrak kode sumber PortalTKA_DapodikSync.cs...',
    'if exist "%TKA_CS_OUT%" del /f /q "%TKA_CS_OUT%" >nul 2>&1',
    'if exist "%TKA_VBS_TMP%" del /f /q "%TKA_VBS_TMP%" >nul 2>&1',
    'powershell -NoProfile -ExecutionPolicy Bypass -Command "$raw=[System.IO.File]::ReadAllText($env:TKA_BAT_PATH,[System.Text.Encoding]::UTF8); $s=\'===TKA_CS_B64_\'+\'START===\'; $e=\'===TKA_CS_B64_\'+\'END===\'; $i=$raw.IndexOf($s); if($i -lt 0){exit 2}; $j=$raw.IndexOf($e,$i+$s.Length); if($j -le $i){exit 3}; $b64=($raw.Substring($i+$s.Length,$j-$i-$s.Length) -replace \'\\s+\',\'\'); [System.IO.File]::WriteAllBytes($env:TKA_CS_OUT,[System.Convert]::FromBase64String($b64))"',
    'if not exist "%TKA_CS_OUT%" (',
    '  echo       Mencoba ekstraksi alternatif Windows Script Host...',
    '  >"%TKA_VBS_TMP%" echo Set fso = CreateObject("Scripting.FileSystemObject"^)',
    '  >>"%TKA_VBS_TMP%" echo txt = fso.OpenTextFile(WScript.Arguments(0^), 1, False, 0^).ReadAll',
    '  >>"%TKA_VBS_TMP%" echo s = "===TKA_CS_B64_" ^& "START==="',
    '  >>"%TKA_VBS_TMP%" echo e = "===TKA_CS_B64_" ^& "END==="',
    '  >>"%TKA_VBS_TMP%" echo p1 = InStr(1, txt, s, 1^)',
    '  >>"%TKA_VBS_TMP%" echo p2 = InStr(p1 + Len(s^), txt, e, 1^)',
    '  >>"%TKA_VBS_TMP%" echo b64 = Mid(txt, p1 + Len(s^), p2 - p1 - Len(s^)^)',
    '  >>"%TKA_VBS_TMP%" echo Set dom = CreateObject("MSXML2.DOMDocument.3.0"^)',
    '  >>"%TKA_VBS_TMP%" echo Set el = dom.createElement("b64"^)',
    '  >>"%TKA_VBS_TMP%" echo el.DataType = "bin.base64"',
    '  >>"%TKA_VBS_TMP%" echo el.Text = b64',
    '  >>"%TKA_VBS_TMP%" echo Set stm = CreateObject("ADODB.Stream"^)',
    '  >>"%TKA_VBS_TMP%" echo stm.Type = 1',
    '  >>"%TKA_VBS_TMP%" echo stm.Open',
    '  >>"%TKA_VBS_TMP%" echo stm.Write el.NodeTypedValue',
    '  >>"%TKA_VBS_TMP%" echo stm.SaveToFile WScript.Arguments(1^), 2',
    '  >>"%TKA_VBS_TMP%" echo stm.Close',
    '  cscript //nologo "%TKA_VBS_TMP%" "%TKA_BAT_PATH%" "%TKA_CS_OUT%"',
    '  if exist "%TKA_VBS_TMP%" del /f /q "%TKA_VBS_TMP%" >nul 2>&1',
    ')',
    'if not exist "%TKA_CS_OUT%" (',
    '  echo [GAGAL] Tidak dapat mengekstrak kode sumber C#.',
    '  pause',
    '  exit /b 1',
    ')',
    'set "CSC="',
    'if exist "%WINDIR%\\Microsoft.NET\\Framework64\\v4.0.30319\\csc.exe" set "CSC=%WINDIR%\\Microsoft.NET\\Framework64\\v4.0.30319\\csc.exe"',
    'if "%CSC%"=="" if exist "%WINDIR%\\Microsoft.NET\\Framework\\v4.0.30319\\csc.exe" set "CSC=%WINDIR%\\Microsoft.NET\\Framework\\v4.0.30319\\csc.exe"',
    'if "%CSC%"=="" if exist "%ProgramFiles(x86)%\\MSBuild\\14.0\\Bin\\csc.exe" set "CSC=%ProgramFiles(x86)%\\MSBuild\\14.0\\Bin\\csc.exe"',
    'if "%CSC%"=="" (',
    '  echo [GAGAL] Microsoft .NET Framework 4.x csc.exe tidak ditemukan di komputer ini.',
    '  echo         Pastikan Windows memiliki .NET Framework 4.0/4.5 atau lebih baru.',
    '  pause',
    '  exit /b 1',
    ')',
    'taskkill /F /IM PortalTKA_DapodikSync.exe >nul 2>&1',
    'if exist "%EXE_OUT%" del /f /q "%EXE_OUT%" >nul 2>&1',
    'echo [2/3] Mengompilasi PortalTKA_DapodikSync.exe via Windows .NET...',
    '"%CSC%" /nologo /utf8output /target:winexe /optimize+ /out:"%EXE_OUT%" /r:System.Windows.Forms.dll /r:System.Drawing.dll /r:System.Web.Extensions.dll /r:System.Security.dll "%TKA_CS_OUT%"',
    'if errorlevel 1 (',
    '  echo.',
    '  echo [GAGAL] Proses kompilasi .exe mengalami kesalahan.',
    '  pause',
    '  exit /b 1',
    ')',
    'if not exist "%EXE_OUT%" (',
    '  echo [GAGAL] File .exe tidak terbentuk di "%EXE_OUT%".',
    '  pause',
    '  exit /b 1',
    ')',
    'echo.',
    'echo [3/3] Berhasil! File EXE siap dipakai di:',
    'echo       "%EXE_OUT%"',
    'echo Membuka PortalTKA_DapodikSync.exe...',
    'start "" "%EXE_OUT%"',
    'timeout /t 2 /nobreak >nul 2>&1',
    'exit /b 0',
    '',
    '===TKA_CS_B64_START===',
    wrappedB64,
    '===TKA_CS_B64_END===',
    '',
  ].join('\r\n');

  triggerBlobDownload(batScript, 'Buat_PortalTKA_DapodikSync_EXE.bat', 'text/plain;charset=utf-8');
}

export function downloadDapodikCSharpSource(
  portalUrl: string,
  defaultUnit: UnitCode,
  prefill?: DapodikExePrefill
): void {
  const csSource = buildDapodikSyncCSharpSource(portalUrl, defaultUnit, prefill);
  triggerBlobDownload(csSource, 'PortalTKA_DapodikSync.cs', 'text/plain;charset=utf-8');
}
