'use strict';

/**
 * tools/set-release-meta.js — updates the published GitHub Release title and
 * Arabic notes. Uses the git-stored credential for this request only and never
 * prints or stores it.
 */
const { execFileSync } = require('child_process');
const https = require('https');

const OWNER = 'sam734739366-oss';
const REPO = 'sam-management-system';

function token() {
  if (process.env.GH_TOKEN) return process.env.GH_TOKEN.trim();
  const out = execFileSync('git', ['credential', 'fill'], {
    input: 'protocol=https\nhost=github.com\n\n', encoding: 'utf8', timeout: 30000
  });
  const m = /^password=(.+)$/m.exec(out);
  if (!m) throw new Error('no github credential');
  return m[1].trim();
}

function req(method, url, body, tok) {
  return new Promise((resolve, reject) => {
    const data = body ? JSON.stringify(body) : null;
    const u = new URL(url);
    const r = https.request({
      hostname: u.hostname,
      path: u.pathname + u.search,
      method,
      headers: {
        'User-Agent': 'sam-management-system-publisher',
        'Authorization': 'token ' + tok,
        'Accept': 'application/vnd.github+json',
        ...(data ? { 'Content-Type': 'application/json', 'Content-Length': Buffer.byteLength(data) } : {})
      }
    }, (res) => {
      let buf = '';
      res.on('data', (c) => (buf += c));
      res.on('end', () => resolve({ status: res.statusCode, body: buf }));
    });
    r.on('error', reject);
    if (data) r.write(data);
    r.end();
  });
}

const VERSION = require('../package.json').version;
const TAG = `v${VERSION}`;

const notes = [
  `الإصدار **v${VERSION}** — تقارير ذكية مبسّطة بثلاثة تبويبات، تباين واضح في الوضع الداكن، نوافذ داخلية بشريط مهام وأزرار Windows، وأصوات أعلى.`,
  '',
  '## الملفات',
  '- `SAM-Setup-' + VERSION + '.exe` — المثبّت الكامل (NSIS) مع اختصار سطح المكتب. **هذا ما يفعّل التحديث التلقائي.**',
  '- `SAM-Setup-' + VERSION + '.exe.blockmap` + `latest.yml` — ملفات التحديث التلقائي (electron-updater).',
  '- `SAM-Portable-' + VERSION + '.exe` — نسخة محمولة بلا تثبيت (لا تتلقى تحديثات تلقائية).',
  '',
  '## الجديد في هذا الإصدار',
  '- **تقارير ذكية مبسّطة:** ثلاثة تبويبات فقط — «حركة الأصناف»، «العملاء والمبيعات»، «سلة العملاء» — كل تبويب بفلاتره الخاصة، وأُزيل زر «PDF للكل» الزائد.',
  '- **سلة العملاء محسّنة:** عمودان متقابلان «أصناف السلة» و«كميات السلة» — كل صنف بسطر مستقل في الشاشة والطباعة وPDF وExcel، وبلا التفاف أو التصاق أسماء.',
  '- **وضع داكن واضح:** مسح شامل لألوان التقارير الذكية وكل النوافذ المنبثقة — نص فاتح على خلفيات داكنة في كل الأقسام والجداول والرسوم، بينما تبقى أوراق الطباعة وPDF بيضاء دائماً.',
  '- **نوافذ Windows حقيقية:** زرا «–» و«✕» في رأس كل نافذة منبثقة، وشريط مهام داخلي يتبدّل بين النوافذ المفتوحة — ولم يعد الشريط يغطي أزرار أسفل النوافذ مثل «حفظ».',
  '- **أصوات أعلى:** نقرات الواجهة ومقدمة الدخول أُعليت أكثر في الوضعين الفاتح والداكن.',
  '- **اتساق الورق:** كل أوراق التقرير الواحد تخرج على نفس مقاس A4/A5 ونفس الاتجاه — لا صفحات عمودية وأفقية مختلطة.',
  '',
  '## ما بقي من الإصدارات السابقة',
  '- **0.21.2:** تصاريح الطباعة على نصف ورقة A4 عمودية ثابتة مع تحويل تلقائي للتصاريح الطويلة.',
  '- **0.21.0 (V35):** مربع الإجماليات الموحد على كل التقارير، تقرير «الإجماليات» المستقل، وعمود «الافتتاحي» الاختياري.',
  '- **0.20.0 (V34.5):** رصيد التاريخ في التقرير اليومي ووضع «كل الفترات»، مربع أسطر بسعة 6 أسطر، وقوائم منسدلة أوضح.',
  '- **0.19.0 (V34):** مستندات منظمة بعرض مطابق للمحفوظ، محرر مستند بحقول مضغوطة، تكيف كامل مع كل أحجام الشاشات، سنوات مالية بصلاحية مستقلة وترحيل سنوي.',
  '- **0.18.x:** الوضع الداكن، شريط تحديث عائم، ترويسة ورقة باسم الشركة والشعار، وتقارير الفئات بالتفاصيل.',
  '',
  '## التحديث من الإصدار السابق',
  '- من داخل البرنامج: افتح نافذة التحديث من أيقونة التحديث بجانب الإصدار في شريط العنوان (أو من الإعدادات) ⇒ «فحص التحديثات» ⇒ «تحميل التحديث» ⇒ «تثبيت وإعادة التشغيل».',
  '- أو ثبّت `SAM-Setup-' + VERSION + '.exe` فوق النسخة القديمة مباشرة؛ لا حاجة لحذف البيانات.',
  '',
  '## ملاحظات',
  '- الملفات غير موقّعة رقمياً؛ قد يعرض Windows SmartScreen تحذيراً. من «خصائص» الملف يمكنك اختيار **Unblock** ثم تشغيله.',
  '- قاعدة البيانات في `%APPDATA%\\SAM Management System\\sam.db` ويمكن تغيير المسار من الإعدادات.'
].join('\n');

(async () => {
  const tok = token();
  const found = await req('GET', `https://api.github.com/repos/${OWNER}/${REPO}/releases/tags/${TAG}`, null, tok);
  if (found.status !== 200) throw new Error('release lookup failed: ' + found.status);
  const id = JSON.parse(found.body).id;
  const res = await req('PATCH', `https://api.github.com/repos/${OWNER}/${REPO}/releases/${id}`, {
    name: `SAM Management System ${TAG}`,
    body: notes,
    draft: false,
    prerelease: false
  }, tok);
  console.log('PATCH release ->', res.status, res.status === 200 ? 'ok' : res.body.slice(0, 200));
  const j = JSON.parse(res.body);
  console.log('title:', j.name);
  console.log('url:', j.html_url);
  console.log('assets:', (j.assets || []).length);
})().catch((e) => { console.error(e.message); process.exit(1); });
