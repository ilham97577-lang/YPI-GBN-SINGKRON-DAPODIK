import crypto from 'crypto';
import fs from 'fs';
import path from 'path';
import { execSync } from 'child_process';

const root = path.resolve(import.meta.dirname, '..');
const outDir = path.join(root, 'dist-standalone');
const serverAssetsDir = path.join(root, 'server-assets');
const allSourceDir = path.join(serverAssetsDir, 'all-source');
fs.mkdirSync(serverAssetsDir, { recursive: true });
fs.mkdirSync(allSourceDir, { recursive: true });
const targetHtmlPath = path.join(serverAssetsDir, 'portal_tka_standalone.html');

execSync('npx vite build --config vite.standalone.config.ts --logLevel error', {
  cwd: root,
  stdio: 'inherit',
  env: { ...process.env, NODE_ENV: 'production' },
});

const jsPath = path.join(outDir, 'bundle.js');
const cssPath = path.join(outDir, 'bundle.css');
const jsRaw = fs.readFileSync(jsPath, 'utf8');
const cssRaw = fs.existsSync(cssPath) ? fs.readFileSync(cssPath, 'utf8') : '';

function toDataUri(relPath, mime) {
  const full = path.join(root, relPath);
  if (!fs.existsSync(full)) return '';
  const b64 = fs.readFileSync(full).toString('base64');
  return `data:${mime};base64,${b64}`;
}

const inlineAssets = {
  '/assets/aistudio/LOGO_YAYASAN_62d48ace.png': toDataUri('public/assets/aistudio/LOGO_YAYASAN_62d48ace.png', 'image/png'),
  '/assets/aistudio/LOGO_SMKS_9381e9c1.png': toDataUri('public/assets/aistudio/LOGO_SMKS_9381e9c1.png', 'image/png'),
  '/assets/aistudio/tutwuri_handayani__7d82a6f3.png': toDataUri('public/assets/aistudio/tutwuri_handayani__7d82a6f3.png', 'image/png'),
  '/src/assets/images/classroom_learning_bg_1795496900732.jpg': toDataUri('src/assets/images/classroom_learning_bg_1795496900732.jpg', 'image/jpeg'),
};

const faviconUri = inlineAssets['/assets/aistudio/LOGO_YAYASAN_62d48ace.png'];
const safeCss = cssRaw.replace(/<\/style/gi, '<\\/style');
const safeJs = jsRaw.replace(/<\/script/gi, '<\\/script');

const html = `<!doctype html>
<html lang="id">
  <head>
    <meta charset="UTF-8" />
    <meta http-equiv="X-UA-Compatible" content="IE=edge" />
    <meta name="viewport" content="width=device-width, initial-scale=1.0, viewport-fit=cover" />
    <meta name="theme-color" content="#0f172a" />
    <meta name="mobile-web-app-capable" content="yes" />
    <meta name="apple-mobile-web-app-capable" content="yes" />
    <meta name="apple-mobile-web-app-status-bar-style" content="black-translucent" />
    ${faviconUri ? `<link rel="icon" type="image/png" href="${faviconUri}" />` : ''}
    <title>Portal Terpadu TKA — Yayasan Giat Bangun Negeri</title>
    <link rel="preconnect" href="https://fonts.googleapis.com" />
    <link rel="preconnect" href="https://fonts.gstatic.com" crossorigin />
    <link
      href="https://fonts.googleapis.com/css2?family=JetBrains+Mono:wght@500;700;800&family=Plus+Jakarta+Sans:wght@400;500;600;700;800&display=swap"
      rel="stylesheet"
      media="print"
      onload="this.media='all'"
    />
    <style>${safeCss}</style>
    <script>
      if (!Object.hasOwn) {
        Object.hasOwn = function (obj, prop) {
          return Object.prototype.hasOwnProperty.call(obj, prop);
        };
      }
      if (!String.prototype.replaceAll) {
        String.prototype.replaceAll = function (search, replacement) {
          if (search instanceof RegExp) return this.replace(search, replacement);
          return this.split(String(search)).join(String(replacement));
        };
      }
      if (!Array.prototype.at) {
        Array.prototype.at = function (n) {
          n = Math.trunc(n) || 0;
          if (n < 0) n += this.length;
          if (n < 0 || n >= this.length) return undefined;
          return this[n];
        };
      }
      window.__TKA_DEFAULT_TAB__ = /*__TKA_TAB_START__*/"super_admin"/*__TKA_TAB_END__*/;
      window.__TKA_ISOLATED__ = /*__TKA_ISO_START__*/false/*__TKA_ISO_END__*/;
      window.__TKA_INLINE_ASSETS__ = ${JSON.stringify(inlineAssets)};
      window.__TKA_BOOTED__ = false;
      window.addEventListener('error', function (ev) {
        if (window.__TKA_BOOTED__) return;
        var root = document.getElementById('root');
        if (root && root.getAttribute('data-mounted') !== '1') {
          var msg = (ev && ev.message) ? String(ev.message) : 'Peramban tidak mendukung skrip modern atau memblokir file lokal.';
          root.innerHTML = '<div style="min-height:100vh;display:flex;align-items:center;justify-content:center;padding:24px;font-family:system-ui,-apple-system,Segoe UI,Roboto,sans-serif;background:#f8fafc;color:#0f172a;"><div style="max-width:460px;background:#fff;border:1px solid #fecaca;border-radius:16px;padding:20px;text-align:center;"><div style="font-weight:800;font-size:15px;color:#991b1b;">Gagal Memuat Halaman di Peramban Ini</div><p style="font-size:13px;color:#475569;margin-top:8px;line-height:1.5;">Buka file HTML ini langsung menggunakan <strong>Google Chrome, Safari, Microsoft Edge, atau Firefox</strong> (jangan dibuka lewat pratinjau WhatsApp/File Manager).</p><div style="margin-top:10px;font-size:11px;color:#64748b;word-break:break-word;">Detail: ' + msg.replace(/</g, '&lt;') + '</div></div></div>';
        }
      });
    </script>
  </head>
  <body>
    <div id="root">
      <div style="min-height:100vh;display:flex;align-items:center;justify-content:center;padding:24px;font-family:system-ui,-apple-system,Segoe UI,Roboto,sans-serif;background:#f8fafc;color:#0f172a;text-align:center;">
        <div>
          <div style="font-weight:800;font-size:16px;">YAYASAN GIAT BANGUN NEGERI</div>
          <div style="font-size:13px;color:#475569;margin-top:6px;">Memuat Portal Terpadu TKA...</div>
        </div>
      </div>
    </div>
    <noscript>
      <div style="padding:20px;text-align:center;font-family:sans-serif;background:#fef2f2;color:#991b1b;">
        Aktifkan JavaScript di peramban Anda untuk menjalankan Portal Terpadu TKA Yayasan Giat Bangun Negeri.
      </div>
    </noscript>
    <script>${safeJs}</script>
  </body>
</html>
`;

fs.writeFileSync(targetHtmlPath, html, 'utf8');

function escapeHtmlAttr(str) {
  return String(str)
    .replace(/&/g, '&amp;')
    .replace(/"/g, '&quot;')
    .replace(/</g, '&lt;')
    .replace(/>/g, '&gt;');
}

const PORTAL_HTML_SPECS = [
  {
    key: 'portal_siswa',
    targetTab: 'portal_siswa',
    isolated: true,
    filename: 'portal_siswa_tka.html',
    title: 'Portal Siswa Mandiri — Yayasan Giat Bangun Negeri',
  },
  {
    key: 'kontrol_ujian',
    targetTab: 'kontrol_ujian',
    isolated: true,
    filename: 'kontrol_ujian_pid_tka.html',
    title: 'Layar Kontrol via PID — Yayasan Giat Bangun Negeri',
  },
  {
    key: 'panel_guru',
    targetTab: 'panel_guru',
    isolated: false,
    filename: 'panel_guru_tka.html',
    title: 'Panel Guru TKA — Yayasan Giat Bangun Negeri',
  },
  {
    key: 'super_admin',
    targetTab: 'super_admin',
    isolated: false,
    filename: 'super_admin_tka.html',
    title: 'Super Admin Portal TKA — Yayasan Giat Bangun Negeri',
  },
  {
    key: 'all',
    targetTab: 'super_admin',
    isolated: false,
    filename: 'yayasan_gbn_tka_semua_tab.html',
    title: 'Portal Terpadu TKA — Yayasan Giat Bangun Negeri',
  },
];

const builtAt = new Date().toISOString();
const manifestFiles = [];

for (const spec of PORTAL_HTML_SPECS) {
  let variant = html
    .replace(
      /\/\*__TKA_TAB_START__\*\/"[a-z_]+"\/\*__TKA_TAB_END__\*\//,
      `/*__TKA_TAB_START__*/"${spec.targetTab}"/*__TKA_TAB_END__*/`
    )
    .replace(
      /\/\*__TKA_ISO_START__\*\/(?:true|false)\/\*__TKA_ISO_END__\*\//,
      `/*__TKA_ISO_START__*/${spec.isolated ? 'true' : 'false'}/*__TKA_ISO_END__*/`
    )
    .replace(/<title>[^<]*<\/title>/i, `<title>${escapeHtmlAttr(spec.title)}</title>`);

  const outFile = path.join(allSourceDir, spec.filename);
  fs.writeFileSync(outFile, variant, 'utf8');
  const sizeBytes = Buffer.byteLength(variant, 'utf8');
  const sha256 = crypto.createHash('sha256').update(variant).digest('hex');
  manifestFiles.push({
    key: spec.key,
    filename: spec.filename,
    title: spec.title,
    isolated: spec.isolated,
    sizeBytes,
    sha256,
    updatedAt: builtAt,
  });
}

fs.writeFileSync(
  path.join(allSourceDir, 'manifest.json'),
  JSON.stringify({ builtAt, files: manifestFiles }, null, 2),
  'utf8'
);

fs.rmSync(outDir, { recursive: true, force: true });
console.log(
  `Built standalone HTML: ${targetHtmlPath} (${(Buffer.byteLength(html, 'utf8') / 1024).toFixed(1)} KB) + ${manifestFiles.length} ALL SOURCE files in ${allSourceDir}`
);
