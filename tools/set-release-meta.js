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
  `الإصدار **v${VERSION}** (V34) — مستندات منظمة وواجهة متكيفة مع كل أحجام الشاشات، وترحيل سنوي بسيط بصلاحية مستقلة، مع الحفاظ على كل مزايا 0.18.x.`,
  '',
  '## الملفات',
  '- `SAM-Setup-' + VERSION + '.exe` — المثبّت الكامل (NSIS) مع اختصار سطح المكتب. **هذا ما يفعّل التحديث التلقائي.**',
  '- `SAM-Setup-' + VERSION + '.exe.blockmap` + `latest.yml` — ملفات التحديث التلقائي (electron-updater).',
  '- `SAM-Portable-' + VERSION + '.exe` — نسخة محمولة بلا تثبيت (لا تتلقى تحديثات تلقائية).',
  '',
  '## الجديد في هذا الإصدار (V34)',
  '### المستندات: عرض محفوظ ومحرر جديد',
  '- **عرض أي مستند محفوظ:** يظهر كاملاً ومنظماً؛ اسم الصنف واضح في كل سطر مع عمودي الوحدة والملاحظة وصفوف مضغوطة ورأس مرتب، في الوضعين الفاتح والداكن.',
  '- **محرر مستند جديد:** الحقول العلوية مضغوطة في شبكة مرتبة، وجدول الأسطر يأخذ المساحة المتبقية، وعمود الصنف متوازن لا يبتلع الشاشة، وقائمة البحث عن الصنف محدودة العرض والارتفاع، وزر حذف السطر صغير.',
  '### تكيف الشاشات والجداول',
  '- **الأساس 1024×768:** تخطيط متجاوب لكل الأحجام، بما فيها الشاشات العريضة القصيرة والطويلة، مع تمرير أفقي للجداول بدل ضغط الأعمدة.',
  '- **نهاية كسر الكلمات حرفاً حرفاً:** أعمدة الاسم والعميل والمخازن تلفّ على الكلمات الكاملة وتظهر مقروءة.',
  '### السنوات المالية والترحيل السنوي',
  '- **سنة نشطة واحدة:** أُزيلت شاشة إعداد الفترات المعقدة والسنة المستقبلية الجاهزة، ويبقى زر واحد «فتح سنة جديدة بالترحيل».',
  '- **معاينة قبل التنفيذ:** تعرض أرصدة نهاية السنة ومخزون الشركة ومواد العملاء منفصلين، مع خيارين مستقلين لترحيل كل منهما أو فتحه صفراً.',
  '- **حماية كاملة:** نسخة احتياطية تلقائية قبل أي ترحيل أو حذف، والسنة السابقة تبقى كاملة للعرض والتقارير والطباعة.',
  '- **حذف السنة الخالية بالخطأ:** زر آمن يحذف أحدث سنة خالية تماماً فقط (مثل 2027 التجريبية) ويعيد السابقة نشطة، ويشرح سبب المنع إن وُجدت مستندات.',
  '- **صلاحية مستقلة:** «السنوات المالية» صارت صلاحية يمنحها الأدمن من شاشة المستخدمين، وتُخفى الشاشة ومحدد السنة عن باقي المستخدمين مع منع عمليات الترحيل والحذف في الخلفية.',
  '### الوضع الداكن',
  '- إصلاح تباين بطاقة السنة الحالية وشريط أزرار النوافذ وبقايا اللوحات الفاتحة، مع بقاء ألوان الورق في المعاينة والطباعة أصلية كما كانت.',
  '',
  '## ما بقي من 0.18.x',
  '- الوضع الداكن بإطارات وأيقونات متوهجة ومقدمة دخول شبحية، وشريط تحديث عائم بنسبة مئوية وتأثير تلاشٍ عند التثبيت، وترويسة الورقة باسم الشركة أعلى اليمين والشعار في الوسط، وتقارير الفئات بالتفاصيل وترتيب الأعمدة.',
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
