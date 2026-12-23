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
  `الإصدار **v${VERSION}** — تحديث صيانة يضم مزايا 0.18.0 كاملة: الوضع الداكن الاحترافي، وشريط تحديث داخل البرنامج يتوهج عند التثبيت، ومطبوعات أثبت ألواناً وأدقّ مقاساً.`,
  '',
  '## الملفات',
  '- `SAM-Setup-' + VERSION + '.exe` — المثبّت الكامل (NSIS) مع اختصار سطح المكتب. **هذا ما يفعّل التحديث التلقائي.**',
  '- `SAM-Setup-' + VERSION + '.exe.blockmap` + `latest.yml` — ملفات التحديث التلقائي (electron-updater).',
  '- `SAM-Portable-' + VERSION + '.exe` — نسخة محمولة بلا تثبيت (لا تتلقى تحديثات تلقائية).',
  '',
  '## الجديد في هذا الإصدار (0.18.1)',
  '- **نفس كود 0.18.0** برقم إصدار أحدث، ليصل التحديث التلقائي داخل البرنامج إلى من ثبّت 0.18.0 ويجرّب شريط التحميل وتأثير التلاشي من داخل البرنامج.',
  '### شريط التحديث داخل البرنامج وتأثير التثبيت',
  '- **إصلاح اختفاء الشريط:** اكتُشف أن شريط التقدم كان يختبئ طوال التحميل بسبب تعارض اسم داخلي مع عنصر «جارٍ التحميل» في البرنامج — أُصلح، فيظهر الشريط الآن في نافذة التحديث وفي الإعدادات أثناء التحميل فعلاً.',
  '- **شريط عائم داخل البرنامج:** أثناء الفحص والتحميل يظهر شريط فوق شريط الحالة بنسبة مئوية كبيرة وامتلاء يملأ المسار وحجم منزّل وسرعة، مهما كانت الشاشة المفتوحة. عند توفر تحديث يعرض زر «عرض التحديث»، وعند الاكتمال «تثبيت وإعادة التشغيل»، وعند الخطأ «إعادة المحاولة».',
  '- **تأثير تلاشٍ مذهل عند التثبيت:** البرنامج كله يتلاشى ببطء مع ضبابية وتوهج خلف شعار الشركة (الشبح في الداكن، والأيقونة في الفاتح) مع شرارات صاعدة وشريط كامل مضيء، ثم يبدأ تثبيت التحديث وإعادة التشغيل تلقائياً.',
  '',
  '### الوضع الداكن والمطبوعات',
  '- **وضع داكن احترافي:** زر تبديل في شريط العنوان، إطارات وأيقونات متوهجة بلون كل بطاقة، مقدمة دخول شبحية مرعبة بصورة الشعار وأصواته، والاختيار محفوظ.',
  '- **ورق ثابت الألوان:** ألوان المعاينة والطباعة أصلية فاتحة في الوضعين مهما كان وضع الشاشة، والخط وحده يصغر (درجات حسب عدد الأعمدة + تصغير تلقائي للخلية الفائضة) ليناسب مربّعه دون تغيير أي لون.',
  '- **ترويسة الورقة:** اسم الشركة أعلى اليمين وشعارها في وسط الورقة تماماً، ورقم المستند والتاريخ على اليسار.',
  '- **تقارير أدق:** ترتيب/إخفاء أعمدة التقارير فعلياً مع زر استعادة الافتراضي، وتفاصيل حقيقية في تقرير الفئات (وارد وصادر، سليم وتالف) عند اختيار «تفصيلي».',
  '- **مقاس موحّد:** النافذة تناسب 1024×768 فأصغر، وأزرار معاينة الطباعة (طباعة/حفظ PDF/إغلاق وEscape) تعمل موثوقاً.',
  '',
  '## دليل الاستخدام',
  '- حُدّث قسم «التحديث والاختصارات» ليشرح الشريط العائم داخل البرنامج وتأثير تلاشي التثبيت خطوة بخطوة.',
  '- أُضيفت ملاحظات هذا الإصدار إلى بطاقة «ما الذي تغيّر» في لوحة التحكم.',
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
