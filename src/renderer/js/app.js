'use strict';

/* =====================================================================
   Main window behaviour — navigation, chrome, dashboard, shortcuts
   ===================================================================== */

const { el, icon, esc, toast, bindRow, modal, confirmHardDelete } = SamUI;

/** what this round changed — shown on the dashboard so the update is self-documenting */
const CHANGES = [
  /* V38 — استقلالية السنة المالية الجديدة */
  { t: '«الرصيد الافتتاحي» في بطاقة الصنف صار خاصاً بالسنة المعروضة: في سنة «بدون أرصدة» يعرض رصيد الجرد المُدخل، ولا يظهر رصيد إنشاء الصنف من سنة سابقة أبداً — وتعديله لا يمسّ جرد السنة', view: 'items' },
  { t: 'تبديل السنة المعروضة (من منتقي الشريط العلوي أو زر «استعراض» في شاشة السنوات) يطلب الآن كلمة مرور المستخدم الحالي — لا يمكن الدخول لسنة سابقة بالخطأ وإدخال بيانات فيها', view: 'fiscal' },
  { t: 'أيقونة «الجرد» جديدة في القائمة: تعرض أرصدة بداية السنة المعروضة — في سنة «بدون أرصدة» تُدخل وتعدّل أرصدة الجرد من هناك مباشرة، وفي سنة «بالأرصدة» تعرض الأرصدة المنقولة للقراءة', view: 'stocktake' },
  { t: 'زر «تعديل» لكل سنة في «السنوات المالية»: يصحّح الاسم وتاريخي البداية والنهاية (مثلاً سنة فُتحت «2028» وتُصحَّح «2027») — مع فحص تداخل وتحذير بعدد السجلات التي ستختفي أو تظهر خارج النطاق الجديد، دون حذف أو تعديل أي مستند', view: 'fiscal' },
  { t: 'التقارير (اليومي، تقارير المستندات، الذكية) تتحدث فور تبديل السنة المعروضة — لم تعد تحتاج مغادرة الصفحة والعودة إليها', view: 'reports' },
  { t: 'بعد «ترحيل وفتح سنة جديدة» تبدأ السنة الجديدة نظيفة تماماً: شاشة المستندات والإنتاج وحركات لوحة التحكم لا تُظهر أي مستند أو حركة من السنة السابقة', view: 'fiscal' },
  { t: 'الرجوع إلى سنة سابقة يتم من منتقي السنة في شريط العنوان — تعرض مستنداتها وتقاريرها كما كانت، بلا حذف وبلا تغيير في الأرصدة', view: 'fiscal' },
  { t: 'التقارير (اليومي، تقارير المستندات، الذكية) تفتح الآن على «السنة المالية» المعروضة افتراضياً بدل «اليوم» أو «كل الفترات» — و«كل الفترات» يبقى خياراً متاحاً عند الحاجة', view: 'reports' },
  { t: 'دفعات النفخ للغير التي ما زال فيها خام أو منتج مستحق تظهر دائماً حتى لو بدأت في سنة سابقة — عمل جارٍ لا يُخفى', view: 'production' },
  /* V37 — إصدار 0.21.2: استقرار التصاريح والمحدِّث */
  { t: 'التصاريح تُطبع على نصف ورقة A4 عمودية — الورقة تبقى عمودية فلا يدور المحتوى عند الطابعة أبداً، ويُقتطع نصفها لكل تصريح', view: 'transactions' },
  { t: 'خانة الرقم «م» صارت ضئيلة (~9مم) وعمود الصنف يأخذ المساحة المتبقية — لم تعد تأكل سدس الجدول', view: 'transactions' },
  { t: 'كل ما فوق جدول الأصناف مضغوط بعناية (الترويسة، العنوان، البيانات، الملاحظات، التوقيعات) — تصريح بـ6 أسطر يسع في نصف الورقة كاملة بلا ترقية ولا قص', view: 'transactions' },
  { t: 'تذييل بيانات الشركة ووقت الطباعة ملتصق بأسفل نصف الورقة دائماً، وشريط التوقيعات يقع مباشرة تحت جدول الأصناف', view: 'transactions' },
  { t: 'المحدِّث أصبح يسجّل كل خطواته في ملف تشخيصي، ويرفض التثبيت إذا كان ملف التحديث مفقوداً بدل التجميد — وستبدأ التنزيلات القادمة بالتنزيل التفاضلي (أجزاء متغيرة فقط) حيث تدعمه الشبكة', view: 'settings' },
  /* V36 — إصدار 0.21.1: تصاريح الطباعة */
  { t: 'تصاريح الخروج والدخول سُمّيت رسمياً: «تصريح خروج» أو «تصريح دخول» متبوعاً باسم المستند — فاتورة، صرف خام إلى الإنتاج، استلام المنتج التام، إذن خروج، نقل بين المخازن، استلام خام عميل', view: 'transactions' },
  /* V33 — إصدار 0.18.0: الوضع الداكن وشريط التحديث داخل البرنامج */
  { t: 'الوضع الداكن الاحترافي: زر «الوضع الداكن / الوضع الفاتح» في شريط العنوان، إطارات وأيقونات متوهجة، ومقدمة دخول شبحية مرعبة بصورتك واسمك وأصواتها الخاصة — والاختيار محفوظ', view: 'settings' },
  { t: 'شريط التحديث داخل البرنامج: أثناء التحميل يظهر شريط عائم في البرنامج بنسبة مئوية وامتلاء وحجم وسرعة مهما كانت الشاشة التي أنت عليها، وعند التثبيت يتلاشى البرنامج كله بتأثير متوهج ثم يبدأ تثبيت التحديث', view: 'settings' },
  { t: 'المطبوعات والمعاينة: اسم شركتك أعلى يمين الورقة وشعارها في الوسط، وألوان الورق ثابتة لا تتغير بين الوضعين — والخط وحده يصغر ليناسب خلية الجدول دون أن يخرج عن مربّعه', view: 'reports' },
  { t: 'أعمدة التقارير قابلة للترتيب والإخفاء وإعادتها للافتراضي، وتقرير الفئات يعرض تفاصيل حقيقية (وارد وصادر سليم وتالف) عند اختيار «تفصيلي»', view: 'reports' },
  { t: 'النافذة تناسب كل أحجام الشاشات من 1024×768 وأكبر، وأزرار معاينة الطباعة (طباعة / حفظ PDF / إغلاق) تعمل موثوقاً وبزر Escape أيضاً', view: null },
  /* V17.1 — إصدار 0.17.1: صقل التقارير الذكية */
  { t: 'الملخص التنفيذي في التقارير الذكية أصبح أوضح: مؤشرات رئيسية + جملة استنتاج + تنبيهات قصيرة بدل جدول ملخص مزدحم', view: 'reports' },
  { t: 'معاينة/طباعة/PDF التقارير الذكية: صفحة الملخص أصبحت مرتبة وتناسب الورقة (A4/A5) دون JSON للفلاتر ودون تكرار جدول الملخص', view: 'reports' },
  { t: 'إصلاح تداخلات واتجاه نصوص الرسوم (RTL) وإزالة تكرار وسيلة إيضاح الدائرة واختصار التسميات الطويلة داخل الرسوم', view: 'reports' },
  { t: 'جدول تفاصيل التقارير الذكية أوضح عند الطباعة (بدون تقطيع كلمات) مع إبقاء الأرقام المهمة مطبوعة', view: 'reports' },
  { t: 'ترجمة رموز الحالة والجودة ومصدر البيانات إلى عربية مفهومة في الشاشة والطباعة وExcel', view: 'reports' },
  /* V17 — إصدار 0.17.0: كل ما هو جديد في هذا التحديث */
  { t: 'التقارير الذكية: خمسة أقسام تحليلية — مطابقة الإنتاج والتكاليف · العملاء والمبيعات · الأكثر والأقل مبيعاً · الخطط المستقبلية (٣٠/٩٠/٣٦٥ يوماً) · المنتجات الجاهزة — مع قوالب للمنتج والحجم وأدوار الأصناف والأسعار وأهداف التالف، وتصدير PDF وExcel', view: 'reports' },
  { t: 'عمود «الكمية» في كل التقارير يكتب الكمية بوحدة الصنف المدخلة مع الباقي بالوحدة الأساسية (مثل «44 كيس + 10 أمبول»)، وتحته سطر تفصيلي أصغر بكل الوحدات، ويبقى عمود «الإجمالي» رقماً بوحدة الأساس', view: 'reports' },
  { t: 'ملاحظات المستند تظهر الآن في كل التقارير وعلى كل سطر تفصيلي — تقارير المستندات وكشوف الحسابات وحركة المخازن وتقرير الصنف — على الشاشة وفي المعاينة والطباعة وExcel', view: 'reports' },
  { t: 'حُذفت الأعمدة المكررة «الصافي» و«حركة القيمة» من التقارير، وبقيت الكميات الواردة والصادرة والرصيد وقيمة الفواتير واضحة بلا تكرار', view: 'reports' },
  { t: 'تعبئة الصنف تظهر بجانب اسمه في الجداول والتقارير والطباعة (مثل «كيس 150 علبة · كرتون 5500 غطاء»)، وتنسيق موحّد لارتفاعات الصفوف والخطوط وعرض الأعمدة في الشاشة والمعاينة والطباعة', view: 'reports' },
  { t: 'خيارات جديدة في التقارير: «تفصيل كل مخزن» أو «إجمالي المخازن» في تقارير المستندات، و«الإجمالي فقط» أو «الإجمالي مع التفصيل (سليم/تالف — وارد/صادر)» في متبقي المخزون وتقرير الصنف — والاختيار محفوظ', view: 'reports' },
  { t: 'الطباعة: تذييل التقرير لم يعد يغطي آخر سطر، والتصريح الطويل يتحول تلقائياً إلى ورقة A4 كاملة بينما القصير يبقى نصف ورقة', view: 'reports' },
  { t: 'السنة المالية الجديدة تُفتح بخيارين: «بالأرصدة» (ترحيل متبقي كل صنف كما هو) أو «بدون أرصدة» (بداية صفر مع بقاء الأصناف والعملاء والموردين) — والسنة السابقة لا تُمسّ', view: 'fiscal' },
  { t: 'إدخال أرصدة الجرد: جدول الأصناف × المخازن (سليم/تالف) للسنة المفتوحة بدون أرصدة، يُحفظ كرصيد افتتاحي، مع تصدير Excel لأرصدة السنة وزر «مسح الجرد المحفوظ» ونسخة احتياطية تلقائية قبل الترحيل', view: 'fiscal' },
  { t: 'المخزن الافتراضي: مخزن نشط واحد = يُملأ تلقائياً في كل المستندات والإنتاج؛ أكثر من مخزن نشط = الاختيار إلزامي لكل سطر ولا يُحفظ المستند قبل اكتماله مع تنبيه الخانة الناقصة بالأحمر', view: 'transactions' },
  { t: 'ألوان المستندات أوضح: ترويسة المحرر وبطاقات اختيار النوع وقائمة العمليات ونافذة عرض المستند ترتدي لون نوع المستند، وكل النوافذ المنبثقة تناسب كل أحجام الشاشات بلا تمرير أفقي', view: 'transactions' },
  { t: 'لمعان اسم البرنامج «SAM Management System» في شريط العنوان وشاشة الدخول ومقدمة الدخول، ولمعان عنوان المستند طوال بقائه مفتوحاً، ولمعان أيقونة الصفحة المفتوحة في القائمة الجانبية ينتقل معك عند التنقل', view: null },
  { t: 'أصوات نقر أغنى وأقوى مع محرك يمنع التشويش، وشريط «مستوى الأصوات» في الإعدادات بنسبة مئوية وصوت تجريبي أثناء السحب وزر كتم', view: 'settings' },
  { t: 'نظام ألوان موحّد بتباين أعلى في كل الشاشات: نصوص الأزرار والحقول والتلميحات وحدود الحقول وخطوط الجداول أوضح، مع إطار تركيز واضح على الحقول وأزرار التنقل', view: null },
  /* V12 — إصدار 0.15.0 */
  { t: '«الجوهرة الحيّة»: خلفية زمردية تتنفس مع ضوء ذهبي وسماوي يتحرك ببطء، وأوراق وعناوين بلمعة تعبر الشاشة', view: null },
  { t: 'كل شاشة تنبثق الآن في طبقات: العنوان ثم البطاقات واحدة بعد أخرى بحركة ناعمة ثلاثية الأبعاد بدل الظهور المفاجئ', view: null },
  { t: 'أصوات أغنى: نقرة أوضح، نغمة وصول لكل شاشة، ولكل مستند طبقة صوتية إضافية (ورق، هواء، معدن) مع صوت نجاح فيه بريق', view: 'settings' },
  { t: 'قوالب جاهزة نسخة من كل مستندات البرنامج — فواتير ومشتريات ومرتجعات ونقل وإنتاج وتصاريح بوابة وتقارير — وكل خانة فيها قابلة للتعديل والمعاينة والطباعة', view: 'templates' },
  { t: 'مظهر V11: زمردي أعمق وذهب أدفأ، تدرجات حيّة، وبطاقات وأزرار ولوحات أيقونات بتأثير ثلاثي الأبعاد أخف وأفخم', view: null },
  { t: 'لكل مستند صوته: صوت نقرة قصير، وصوت افتتاح مختلف وواضح لكل نوع مستند، مع مفتاح كتم ومستوى صوت محفوظ', view: 'settings' },
  { t: 'أي خطأ أو تنبيه يظهر الآن كبطاقة صغيرة في وسط البرنامج تشرح السبب حتى تصلحه، بدل رسالة عابرة في طرف الشاشة', view: null },
  { t: 'ترقيم المستندات يتبع السنة المالية، والتعديل على مستند سابق يعيد احتساب الرصيد الافتتاحي للسنة التالية', view: 'fiscal' },
  { t: 'إدارة الفترات المالية وترحيل السنة مع احتساب الأرصدة الافتتاحية من سجل الحركة دون تكرار المخزون', view: 'fiscal' },
  { t: 'أرشيف قوالب طباعة قابل للتخصيص — تُحفظ النماذج منفصلة عن المستندات وحركات المخزون', view: 'templates' },
  { t: '«استلام خام عميل» صار مستنداً عادياً: يُفتح في محرّر المستندات نفسه (رقم، عميل، مخزن، أسطر بالكي�� والكرتون) ويُعدَّل ويحذف ويُطبع مثل أي مستند — وتصريح الدخول يُطبع منه', view: 'transactions' },
  { t: 'دفعات العميل صارت مستندات في شاشة العمليات، وبجوارها زر «طباعة تصريح الدخول»', view: 'transactions' },
  { t: 'ورقة الطباعة والمعاينة في التقرير اليومي صارت مثل الشاشة: الأكياس والكراتين لكل مخزن على حدة، وخيارا «إجمالي كل المخازن» و«الصنف مع إجمالي المتبقي لكل المخازن فقط»', view: 'daily' },
  { t: 'التقارير القديمة الأربعة عشر أُلغيت — شاشة واحدة لتقارير المستندات: مبيعات · مشتريات · استلام الإنتاج التام · صرف خام للإنتاج · مرتجع مبيعات · مرتجع مشتريات · استلام خام عميل · حركة المخازن', view: 'reports' },
  { t: '«الكل» خيار ظاهر في كل فلتر — لا حقل فارغ تخمّن معناه', view: 'reports' },
  { t: 'تفصيلي أو ملخّص لكل تقرير، واختيارك محفوظ لكل نوع على حدة', view: 'reports' },
  { t: 'إجماليات لكل شيء بوحدته: ريال يمني · أمبول · علبة · غطاء · كرتون · كيس — لا تُجمع وحدة مع أخرى', view: 'reports' },
  { t: 'قيمة الفاتورة تُقرأ كما كتبتها («412,500» = 412500)، وتُحسب مرة لكل مستند لا مرة لكل سطر، ولا تُحجب عن الورقة أبداً', view: 'reports' },
  { t: 'رقمك الخارجي هو المعروض في التقارير، ومعه علامة «داخلي» إن لم يكن للمستند رقم خارجي', view: 'reports' },
  { t: 'تقرير حركة المخازن: كل حركة على سطر بالتفصيل، أو سطر لكل مخزن بوارد وصادر وصافي الفترة من وإلى', view: 'reports' },
  { t: 'التقرير اليومي: فلاتر نوع المستند والطرف والصنف والفئة وشرائح فترة، وإجماليات بالوحدة على الشاشة والورقة وExcel', view: 'daily' },
  { t: 'لا يظهر صنف لم يتحرك في الفترة المحددة، والرصيد الافتتاحي مطفأ — تظهرهما فقط عندما تطلب ذلك', view: 'daily' },
  { t: 'وضع «الصنف مع إجمالي المتبقي لكل المخازن فقط» يعرض المتبقي فعلاً بالوحدة الأساسية، ومع الكراتين والأكياس حسب اختيارك', view: 'daily' },
  { t: 'المعاينة هي الورقة: هوامش ٥ملم، كتابة وسطية غامقة واضحة، A4 عمودي أو A5 أو أفقي، وما لا يسع الورقة يُسمّى بالعربي بدل أن يتراكب', view: 'reports' },
  { t: 'تصريح دخول خام العميل يظهر في شاشة العمليات، ومربعات إدخال صنفه هي نفسها مربعات «صرف خام إلى الإنتاج» (الكيس والكرتون والكسور) في البرنامج وفي الطباعة', view: 'transactions' },
  { t: 'صرف خام العميل للإنتاج يحمل لوناً مميزاً وعلامة «خامة عميل» في القائمة والتقارير والأرشيف — ليعرف أنه يختلف عن الصرف العادي', view: 'transactions' },
  { t: 'التقرير اليومي: الأكياس والكراتين لكل مخزن على حدة (لا للإجمالي فقط)، وخياران: إظهار إجمالي كل المخازن، أو «الصنف مع إجمالي المتبقي لكل المخازن فقط»', view: 'daily' },
  { t: 'تقارير جديدة مرتّبة: مبيعات اليوم · استلام الإنتاج · حساب العملاء · حساب الموردين · حساب الصنف · تقرير المستندات (كل مستند على سطر، مرتّب برقمك الخارجي)', view: 'reports' },
  { t: 'تبويب واحد لصرف الخام إلى الإنتاج وتبويب واحد لاستلام المنتج التام — والسجل القديم صار تحت الجديد لا besideه', view: 'production' },
  { t: 'صرف الخام يظهر في ترويسة شاشة العمليات — لم يعد محصوراً في شاشة الإنتاج', view: 'transactions' },
  { t: 'أسهم في عرض أي مستند: «السابق» و«التالي» تمشي بين مستنداتك واحداً واحداً', view: 'transactions' },
  { t: 'المستندات مرتّبة بالرقم الخارجي (رقمك أنت) لا بالرقم الداخلي', view: 'transactions' },
  { t: 'صورة الصنف: اضغط عليها فتُعرض كبيرة وواضحة مع اسم الصنف وكوده', view: 'items' },
  { t: 'النفخ للغير صار بأربع خطوات كما في الواقع: استلام خام العميل (برقم دفعة) ← صرف خام إلى الإنتاج ← استلام المنتج التام ← فاتورة مبيعات للعميل فيها أجور النفخ ورقم فاتورته', view: 'production' },
  { t: 'دفعة العميل تتبّع خامته من باب المصنع حتى تسليم العلب: البرنامج يعرف كم علبة خرجت من خامة كل عميل', view: 'production' },
  { t: 'مستند واحد لصرف الخام إلى الإنتاج — اختفى التكرار بين «سند توريد الإنتاج» و«توريد الإنتاج»', view: 'transactions' },
  { t: 'التقرير اليومي صار بفترة: من تاريخ إلى تاريخ، بدل يوم واحد', view: 'daily' },
  { t: 'عمود «إجمالي كل المخازن» في كل تقرير فيه تفصيل مخازن — مجموع كل المخازن لكل صنف', view: 'reports' },
  { t: 'التقارير بلا تذييل توقيع — التقرير ليس مستنداً ولا يُوقَّع', view: 'reports' },
  { t: 'تذييل توقيع مناسب لكل نوع مستند (تصريح الخروج: أمين المخازن والسائق وحارس البوابة · استلام الإنتاج: أمين المخازن ومسؤول الإنتاج والمدير)، وتختاره بنفسك من نافذة الطباعة', view: null },
  { t: 'تصدير Excel في كل الشاشات صار بلا أخطاء: ملفات حقيقية تفتح بأعمدة صحيحة وأرقام صحيحة', view: null },
  { t: 'استعادة البيانات: أيقونة «استعادة» في شريط العنوان، وزر «استعادة من ملف…» في الإعدادات — تسحب ملف البيانات على نافذة البرنامج فيقرأه أولاً، وتأخذ نسخة من بياناتك، ثم يستعيد', view: 'settings' },
  { t: 'فحص التحديث صار يجيب بسرعة: سؤال واحد لـ GitHub بمهلة 18 ثانية — لا يضلّ يبحث بلا توقف، ويقول لك رقم نسختك ورقم الإصدار المنشور', view: 'settings' },
  { t: 'شريط التحديث يتوقّف دائماً: لا خطوط متحرّكة بعد الخطأ، والنسبة ترجع صفراً، والمعاينة تنتهي عند 100٪', view: 'settings' },
  { t: 'الطباعة لم تعد تقطع ربع الصفحة: التقرير والورقة يملآن صفحة A4 كاملة، ومعاينة الطباعة تريك النتيجة قبل الطباعة', view: 'reports' },
  { t: 'كل مربع صار أكبر وأوضح: خط مقروء، حدود واضحة، وزوايا ملوّنة — بلا تمرير يمين وشال', view: null },
  { t: 'التقرير اليومي: وارد وصادر ومتبقي لكل مخزن على حدة، والمتبقي الإجمالي في الأسفل', view: 'daily' },
  { t: 'كل نوع مستند له صفحته المنبثقة ولونه الخاص — تختار النوع من صفحة، والمحرر يلبس لونه', view: 'transactions' },
  { t: 'كل مستند له رقم النظام تلقائي لا يتكرر، وخانة ثانية للرقم القادم من نظام آخر', view: 'transactions' },
  { t: 'مستند جديد: سند توريد الإنتاج — يخفض رصيد المخزن ويصدر تصريح توريد قابل للطباعة', view: 'production' },
  { t: 'كل صفحة وكل مستند قابل للطباعة: من شريط العنوان أو Ctrl+P', view: null },
  { t: 'خط الطباعة صار أوضح وأكبر، والورق أبيض نظيف بلا قصّ على الأطراف', view: 'reports' },
  { t: 'المربعات كلها ظاهرة بلا تحريك الصفحة يميناً وشمالاً، والجداول تمرّر داخل إطارها', view: null }
];

const VIEW_TITLE = {
  dashboard: 'لوحة التحكم',
  items: 'الأصناف',
  warehouses: 'المخازن',
  parties: 'العملاء والموردين',
  transactions: 'العمليات',
  production: 'الإنتاج',
  stocktake: 'الجرد',
  daily: 'التقرير اليومي',
  reports: 'تقارير المستندات',
  templates: 'قوالب الطباعة',
  fiscal: 'السنوات المالية',
  settings: 'الإعدادات'
};
/**
 * screens that borrow another screen's permission.
 * the daily report is part of «التقارير» — whoever may see the reports
 * may see the daily report, with no new checkbox in the user screen.
 */
const PERM_SCREEN = { daily: 'reports', templates: 'reports', stocktake: 'fiscal' };
const permScreen = (view) => PERM_SCREEN[view] || view;
const LOADERS = {
  items: () => window.SamItems && window.SamItems.load(),
  warehouses: () => window.SamWarehouses && window.SamWarehouses.load(),
  parties: () => window.SamParties && window.SamParties.load(),
  transactions: () => window.SamDocs && window.SamDocs.load(),
  production: () => window.SamProd && window.SamProd.load(),
  stocktake: () => window.SamStocktake && window.SamStocktake.load(),
  daily: () => window.SamDaily && window.SamDaily.load(),
  reports: () => {
    if (window.SamSmartReports && window.SamSmartReports.state.active) return window.SamSmartReports.load();
    return window.SamDocReports && window.SamDocReports.load();
  },
  templates: () => window.SamTemplates && window.SamTemplates.load(),
  fiscal: () => window.SamFiscal && window.SamFiscal.load(),
  settings: () => SamSettings.showTab('general'),
  dashboard: () => loadDashboard()
};
/** Ctrl+N target per screen */
const NEW_ACTIONS = {
  items: () => window.SamItems && window.SamItems.openForm(null),
  warehouses: () => window.SamWarehouses && window.SamWarehouses.openForm(null),
  parties: () => window.SamParties && window.SamParties.openForm(null),
  transactions: () => window.SamDocs && window.SamDocs.openEditor(null),
  production: () => window.SamProd && window.SamProd.newFromTab(),
  daily: () => window.SamDaily && window.SamDaily.run(),
  reports: () => window.SamSmartReports && window.SamSmartReports.state.active
    ? window.SamSmartReports.run()
    : window.SamDocReports && window.SamDocReports.run()
};

/* ---------------- navigation ---------------- */
let currentView = 'dashboard';

function go(view) {
  if (!VIEW_TITLE[view]) return false;
  if (SamSession.user && !SamSession.can(permScreen(view), 'view')) {
    toast(`لا تملك صلاحية الدخول إلى «${VIEW_TITLE[view]}»`, 'bad');
    return false;
  }
  const previous = currentView;
  currentView = view;
  document.querySelectorAll('.view').forEach((v) => v.classList.remove('active'));
  const target = document.getElementById(`v-${view}`);
  if (target) {
    /* restart the emergence on every visit and stagger its blocks */
    void target.offsetWidth;
    Array.from(target.children).forEach((child, i) => child.style.setProperty('--i', String(i)));
    target.classList.add('active');
  }
  document.querySelectorAll('.nav-item').forEach((b) => b.classList.toggle('active', b.dataset.view === view));
  document.getElementById('tbTitle').textContent = VIEW_TITLE[view];
  document.getElementById('content').scrollTop = 0;
  if (previous !== view && window.SamSound) window.SamSound.page(view);
  if (LOADERS[view]) LOADERS[view]();
  return true;
}

document.getElementById('nav').addEventListener('click', (e) => {
  const btn = e.target.closest('.nav-item');
  if (!btn) return;
  go(btn.dataset.view);
});

/* ---------------- V11 — the voice of the program ----------------
   Every click and every document has its own voice. The sounds are made
   here with Web Audio, so no sound file and no internet is needed, and
   the installer stays small. Each document kind gets a motif that fits
   its nature: a purchase rises, a return falls back, a gate permit rings
   like a metal gate bell, a transfer glides between the warehouses... */
let soundCtx = null;
let soundNoiseBuffer = null;
let soundBus = null;
const soundOn = () => window.localStorage.getItem('sam.ui.sounds') !== '0';
/* V31 — the sounds open at full strength; the slider in Settings lowers
   them (or brings them back up) whenever the user wants. */
const SOUND_DEFAULT = 1;
const soundLevel = () => {
  const stored = window.localStorage.getItem('sam.ui.sound.level');
  if (stored == null || stored === '') return SOUND_DEFAULT;
  const raw = Number(stored);
  return Number.isFinite(raw) && raw >= 0 && raw <= 1 ? raw : SOUND_DEFAULT;
};
/* V31 — every voice feeds ONE master bus: a gain stage into a soft
   compressor/limiter. The voices can therefore be much louder and richer
   without ever clipping or crackling, and the volume slider scales them all. */
const SFX_GAIN = 4.8;
function audio() {
  if (!soundOn()) return null;
  try {
    const AC = window.AudioContext || window.webkitAudioContext;
    if (!AC) return null;
    if (!soundCtx) soundCtx = new AC();
    if (soundCtx.state === 'suspended') soundCtx.resume().catch(() => {});
    return soundCtx;
  } catch (e) { return null; }
}
function bus(ctx) {
  if (soundBus && soundBus.ctx === ctx) return soundBus.in;
  const input = ctx.createGain();
  input.gain.value = 1;
  const comp = ctx.createDynamicsCompressor();
  comp.threshold.value = -9;
  comp.knee.value = 8;
  comp.ratio.value = 6;
  comp.attack.value = 0.002;
  comp.release.value = 0.16;
  const makeup = ctx.createGain();
  makeup.gain.value = 1.15;
  input.connect(comp).connect(makeup).connect(ctx.destination);
  soundBus = { ctx, in: input };
  return input;
}
function connectOut(ctx, node, pan) {
  const out = bus(ctx);
  if (pan != null && ctx.createStereoPanner) {
    const p = ctx.createStereoPanner();
    p.pan.value = Math.max(-1, Math.min(1, pan));
    node.connect(p).connect(out);
  } else {
    node.connect(out);
  }
}
function tone(freq, opts) {
  const ctx = audio();
  if (!ctx) return;
  const o = opts || {};
  const t0 = ctx.currentTime + (o.at || 0);
  const dur = Math.max(0.04, o.dur || 0.18);
  const peak = Math.max(0.0001, (o.gain == null ? 0.09 : o.gain) * SFX_GAIN * soundLevel());
  const osc = ctx.createOscillator();
  const gain = ctx.createGain();
  osc.type = o.type || 'sine';
  osc.frequency.setValueAtTime(Math.max(30, freq), t0);
  if (o.to) osc.frequency.exponentialRampToValueAtTime(Math.max(30, o.to), t0 + dur);
  gain.gain.setValueAtTime(0.0001, t0);
  gain.gain.exponentialRampToValueAtTime(peak, t0 + Math.min(o.attack || 0.018, dur * 0.3));
  gain.gain.exponentialRampToValueAtTime(0.0001, t0 + dur);
  osc.connect(gain);
  connectOut(ctx, gain, o.pan);
  osc.start(t0);
  osc.stop(t0 + dur + 0.04);
}
function noise(opts) {
  const ctx = audio();
  if (!ctx) return;
  const o = opts || {};
  const t0 = ctx.currentTime + (o.at || 0);
  const dur = Math.max(0.05, o.dur || 0.2);
  if (!soundNoiseBuffer) {
    soundNoiseBuffer = ctx.createBuffer(1, Math.floor(ctx.sampleRate * 0.6), ctx.sampleRate);
    const data = soundNoiseBuffer.getChannelData(0);
    for (let i = 0; i < data.length; i++) data[i] = Math.random() * 2 - 1;
  }
  const src = ctx.createBufferSource();
  src.buffer = soundNoiseBuffer;
  const filter = ctx.createBiquadFilter();
  filter.type = o.filter || 'bandpass';
  filter.frequency.setValueAtTime(Math.max(80, o.freq || 1200), t0);
  if (o.to) filter.frequency.exponentialRampToValueAtTime(Math.max(80, o.to), t0 + dur);
  filter.Q.value = o.q == null ? 0.9 : o.q;
  const gain = ctx.createGain();
  const peak = Math.max(0.0001, (o.gain == null ? 0.05 : o.gain) * SFX_GAIN * soundLevel());
  gain.gain.setValueAtTime(0.0001, t0);
  gain.gain.exponentialRampToValueAtTime(peak, t0 + Math.min(0.02, dur * 0.25));
  gain.gain.exponentialRampToValueAtTime(0.0001, t0 + dur);
  src.connect(filter).connect(gain);
  connectOut(ctx, gain, o.pan);
  src.start(t0);
  src.stop(t0 + dur + 0.04);
}
/* [frequency, start, duration, waveform, gain] — a different motif for
   every document kind, so the ear knows which document is opening. */
const DOC_SOUND = {
  purchase: [[392, 0, .16, 'triangle', .10], [523.25, .09, .18, 'sine', .09], [659.25, .18, .30, 'sine', .08]],
  sale: [[783.99, 0, .12, 'sine', .09], [659.25, .08, .14, 'sine', .09], [523.25, .16, .28, 'triangle', .08]],
  sale_return: [[523.25, 0, .13, 'triangle', .08], [493.88, .10, .13, 'triangle', .08], [440, .20, .28, 'sine', .09]],
  purchase_return: [[329.63, 0, .16, 'triangle', .10], [293.66, .12, .20, 'sine', .09], [246.94, .24, .34, 'sine', .08]],
  transfer: [[440, 0, .16, 'sine', .07], [554.37, .12, .18, 'sine', .08], [659.25, .24, .26, 'sine', .07]],
  prod_receipt: [[196, 0, .18, 'sine', .11], [392, .08, .20, 'triangle', .08], [587.33, .20, .34, 'sine', .08]],
  prod_issue: [[220, 0, .10, 'square', .05], [220, .12, .10, 'square', .05], [329.63, .26, .32, 'triangle', .08]],
  tolling_in: [[261.63, 0, .30, 'sine', .10], [392, .05, .40, 'sine', .07], [523.25, .10, .48, 'sine', .05]],
  gate_in: [[880, 0, .22, 'triangle', .08], [1174.66, .04, .34, 'sine', .06], [1318.51, .08, .42, 'sine', .05]],
  gate_out: [[1046.5, 0, .16, 'square', .05], [783.99, .08, .18, 'triangle', .07], [659.25, .18, .32, 'sine', .08]],
  adjustment: [[392, 0, .08, 'square', .05], [392, .13, .08, 'square', .05], [523.25, .28, .28, 'sine', .08]],
  production_report: [[523.25, 0, .14, 'sine', .08], [659.25, .10, .16, 'sine', .07], [783.99, .20, .32, 'sine', .06]],
  waste_report: [[233.08, 0, .20, 'sawtooth', .04], [207.65, .15, .22, 'sawtooth', .04], [155.56, .32, .42, 'sine', .07]],
  customer_raw: [[349.23, 0, .18, 'sine', .08], [440, .12, .20, 'sine', .07], [523.25, .24, .32, 'sine', .06]],
  default: [[392, 0, .15, 'triangle', .08], [523.25, .10, .18, 'sine', .07], [659.25, .22, .32, 'sine', .06]]
};
const DOC_SOUND_ALIAS = {
  exit_permit: 'gate_out',
  tolling_permit: 'gate_in',
  general: 'default'
};
document.addEventListener('click', (e) => {
  if (!soundOn()) return;
  const hit = e.target.closest('.btn, .tab, .nav-item, .dr-kind, .dr-chip, .dr-seg button, .kl-tile, .ready-card, .ready-chip');
  if (!hit) return;
  if (hit.id === 'btnToggleUiSound') return;
  window.SamSound.click();
}, true);
window.SamSound = {
  /* V33 — in dark mode the same actions get eerie "ghost" voices (low moans,
     whispers, creaks, distant knocks). Light mode keeps the original clean UI. */
  _dark() { return !!(window.SamTheme && window.SamTheme.isDark()) || document.documentElement.dataset.theme === 'dark'; },
  _ghostTone(freq, o) {
    const ctx = audio(); if (!ctx) return;
    const opt = o || {}; const t0 = ctx.currentTime + (opt.at || 0); const dur = Math.max(0.06, opt.dur || 0.35);
    const peak = Math.max(0.0001, (opt.gain == null ? 0.06 : opt.gain) * SFX_GAIN * soundLevel());
    const osc = ctx.createOscillator(); const g = ctx.createGain();
    osc.type = opt.type || 'sine'; osc.frequency.setValueAtTime(Math.max(25, freq), t0);
    if (opt.to) osc.frequency.exponentialRampToValueAtTime(Math.max(25, opt.to), t0 + dur);
    // slow ghost vibrato
    const lfo = ctx.createOscillator(); const lfg = ctx.createGain();
    lfo.type = 'sine'; lfo.frequency.value = opt.vib || 4.5; lfg.gain.value = opt.vibDepth || Math.max(2, freq * 0.04);
    lfo.connect(lfg).connect(osc.frequency);
    g.gain.setValueAtTime(0.0001, t0);
    g.gain.exponentialRampToValueAtTime(peak, t0 + Math.min(opt.attack || 0.08, dur * 0.35));
    g.gain.exponentialRampToValueAtTime(0.0001, t0 + dur);
    osc.connect(g); connectOut(ctx, g, opt.pan); lfo.start(t0); osc.start(t0); lfo.stop(t0 + dur + 0.05); osc.stop(t0 + dur + 0.05);
  },
  _whisper(o) {
    const ctx = audio(); if (!ctx) return;
    const opt = o || {}; const t0 = ctx.currentTime + (opt.at || 0); const dur = Math.max(0.08, opt.dur || 0.5);
    const n = ctx.createBufferSource(); if (!soundNoiseBuffer) { soundNoiseBuffer = ctx.createBuffer(1, Math.floor(ctx.sampleRate * 0.6), ctx.sampleRate); const d = soundNoiseBuffer.getChannelData(0); for (let i = 0; i < d.length; i++) d[i] = Math.random() * 2 - 1; }
    n.buffer = soundNoiseBuffer;
    const bp = ctx.createBiquadFilter(); bp.type = 'bandpass'; bp.frequency.setValueAtTime(opt.freq || 900, t0); bp.frequency.exponentialRampToValueAtTime(Math.max(120, opt.to || 320), t0 + dur); bp.Q.value = opt.q || 7;
    const g = ctx.createGain(); const peak = Math.max(0.0001, (opt.gain == null ? 0.04 : opt.gain) * SFX_GAIN * soundLevel());
    g.gain.setValueAtTime(0.0001, t0); g.gain.exponentialRampToValueAtTime(peak, t0 + 0.06); g.gain.exponentialRampToValueAtTime(0.0001, t0 + dur);
    n.connect(bp).connect(g); connectOut(ctx, g, opt.pan); n.start(t0); n.stop(t0 + dur + 0.05);
  },
  click() {
    if (!soundOn()) return;
    try {
      if (this._dark()) {
        // creepy click: hollow knock + whisper tail
        this._ghostTone(78, { dur: .16, type: 'sine', gain: .12, to: 38, attack: .005, vib: 0, pan: (Math.random() - .5) * .25 });
        this._ghostTone(156, { dur: .12, type: 'triangle', gain: .035, to: 92, attack: .01, vib: 6, vibDepth: 5, pan: -.1 });
        this._whisper({ dur: .18, freq: 1400, to: 260, gain: .028, q: 9, pan: .12 });
        return;
      }
      const j = 0.94 + Math.random() * 0.12;
      const pan = (Math.random() - 0.5) * 0.18;
      tone(1760 * j, { dur: .055, type: 'sine', gain: .17, to: 1160 * j, attack: .003, pan });
      tone(3520 * j, { dur: .034, type: 'sine', gain: .06, to: 2340 * j, attack: .002, pan: pan * -1 });
      tone(520 * j, { dur: .075, type: 'triangle', gain: .15, to: 310 * j, attack: .003, pan: pan * .5 });
      tone(168, { dur: .09, type: 'sine', gain: .095, to: 96, attack: .004 });
      noise({ dur: .05, freq: 5200, gain: .05, q: 2.4, pan: pan * -1 });
      noise({ dur: .05, freq: 1400, to: 520, gain: .024, q: .8 });
    } catch (e) { /* sound is optional */ }
  },
  page(view) {
    if (!soundOn()) return;
    try {
      if (this._dark()) {
        const key = String(view || '');
        const base = (key === 'settings' || key === 'fiscal') ? 110 : (key === 'reports' || key === 'daily') ? 130.8 : 146.8;
        this._whisper({ dur: .55, freq: 700, to: 180, gain: .03, q: 6, pan: -.15 });
        this._ghostTone(base, { dur: .7, type: 'sine', gain: .05, to: base * 0.75, attack: .1, vib: 4.2, vibDepth: 7, pan: -.2 });
        this._ghostTone(base * 1.5, { dur: .6, type: 'sine', gain: .028, at: .12, to: base * 1.2, attack: .12, vib: 5.2, vibDepth: 6, pan: .2 }); // tritone-ish unease
        this._ghostTone(base * 2.02, { dur: .45, type: 'triangle', gain: .012, at: .22, to: base * 1.6, attack: .1, vib: 5.8, vibDepth: 4, pan: 0 });
        return;
      }
      const key = String(view || '');
      const base = (key === 'settings' || key === 'fiscal') ? 493.88
        : (key === 'reports' || key === 'daily' || key === 'templates') ? 587.33
        : (key === 'production' || key === 'transactions') ? 554.37
        : 523.25;
      noise({ dur: .28, freq: 640, to: 2600, gain: .014, q: .55 });
      tone(base, { dur: .32, type: 'sine', gain: .045, at: .02, pan: -0.12 });
      tone(base * 1.5, { dur: .36, type: 'sine', gain: .03, at: .1, pan: 0.16 });
      tone(base * 2, { dur: .32, type: 'sine', gain: .014, at: .18, pan: -0.2 });
    } catch (e) { /* sound is optional */ }
  },
  open(kind) {
    if (!soundOn()) return;
    try {
      if (this._dark()) {
        const key = DOC_SOUND[kind] ? kind : (DOC_SOUND_ALIAS[kind] || 'default');
        const bases = { purchase:[110,164.8,146.8], sale:[146.8,110,98], sale_return:[123.5,116.5,98], purchase_return:[98,87.3,73.4],
          transfer:[130.8,155.6,116.5], prod_receipt:[82.4,123.5,110], prod_issue:[92.5,87.3,69.3], tolling_in:[130.8,196,155.6],
          gate_in:[174.6,233.1,185], gate_out:[185,138.6,123.5], adjustment:[110,110,146.8], production_report:[130.8,155.6,116.5],
          waste_report:[73.4,69.3,55], customer_raw:[116.5,138.6,110], default:[110,146.8,130.8] };
        const seq = bases[key] || bases.default;
        seq.forEach((f, i) => this._ghostTone(f, { at: i * 0.16, dur: 0.42, type: i === 1 ? 'triangle' : 'sine', gain: 0.05 - i * 0.008, to: f * (i === 2 ? 0.72 : 0.9), vib: 4 + i, vibDepth: 5 + i, pan: i === 0 ? -.2 : i === 1 ? .18 : 0 }));
        this._whisper({ dur: .55, freq: key === 'gate_out' ? 1600 : 900, to: 180, gain: .03, q: 8, at: .05, pan: .1 });
        if (/gate|transfer/.test(key)) this._ghostTone(62, { at: .05, dur: .45, type: 'sine', gain: .06, to: 40, vib: 0, attack: .01 });
        return;
      }
      const key = DOC_SOUND[kind] ? kind : (DOC_SOUND_ALIAS[kind] || 'default');
      (DOC_SOUND[key] || DOC_SOUND.default).forEach(([f, at, dur, type, gain], i) => {
        tone(f, { at, dur, type, gain, pan: i % 3 === 0 ? -0.16 : i % 3 === 1 ? 0.14 : 0 });
      });
      tone(key === 'waste_report' ? 98 : 130.81, { dur: .52, type: 'sine', gain: .026, at: .01 });
      if (/purchase|sale|adjustment/.test(key)) {
        noise({ dur: .2, freq: 1900, to: 780, gain: .012, q: .6 });
      }
      if (/prod_|tolling/.test(key)) {
        noise({ dur: .26, freq: 2400, to: 700, gain: .009, q: .5 });
      }
      if (key === 'transfer') noise({ dur: .34, freq: 480, to: 2600, gain: .032, q: .7 });
      if (key === 'gate_in' || key === 'gate_out') noise({ dur: .16, freq: 3200, gain: .022, q: 1.3 });
      if (key === 'production_report') noise({ dur: .2, freq: 1700, to: 900, gain: .018, q: .7 });
    } catch (e) { /* sound is optional */ }
  },
  paper() {
    if (!soundOn()) return;
    try {
      if (this._dark()) { this._whisper({ dur: .45, freq: 1200, to: 220, gain: .03, q: 6 }); this._ghostTone(92, { dur: .25, type: 'triangle', gain: .02, to: 70, vib: 5, vibDepth: 3 }); return; }
      noise({ dur: .24, freq: 2100, to: 640, gain: .024, q: .45 });
      tone(660, { dur: .06, type: 'triangle', gain: .018, to: 500, pan: .12 });
    } catch (e) { /* sound is optional */ }
  },
  ok() {
    if (this._dark()) { this._ghostTone(130.8, { dur: .3, type: 'sine', gain: .05, to: 110, vib: 4, vibDepth: 4 }); this._ghostTone(196, { at: .12, dur: .35, type: 'sine', gain: .035, to: 164.8, vib: 4.5, vibDepth: 4 }); this._whisper({ at: .05, dur: .3, freq: 800, to: 260, gain: .018, q: 5 }); return; }
    tone(523.25, { dur: .12, type: 'sine', gain: .09 });
    tone(783.99, { at: .1, dur: .22, type: 'sine', gain: .09 });
    tone(1046.5, { at: .2, dur: .3, type: 'sine', gain: .055 });
    tone(1567.98, { at: .3, dur: .18, type: 'sine', gain: .03, pan: .18 });
    tone(2093, { at: .38, dur: .22, type: 'sine', gain: .018, pan: -.18 });
  },
  error() {
    if (this._dark()) { this._whisper({ dur: .35, freq: 500, to: 120, gain: .045, q: 4, filter: 'lowpass' }); this._ghostTone(73.4, { dur: .5, type: 'sawtooth', gain: .05, to: 55, vib: 6, vibDepth: 8 }); this._ghostTone(69.3, { at: .1, dur: .55, type: 'sine', gain: .04, to: 51.9, vib: 5, vibDepth: 7 }); return; }
    noise({ dur: .16, freq: 320, gain: .03, q: .6, filter: 'lowpass' });
    tone(196, { dur: .18, type: 'sawtooth', gain: .05, to: 146.83 });
    tone(146.83, { at: .12, dur: .3, type: 'sine', gain: .06 });
  },
  get on() { return soundOn(); },
  get volume() { return soundLevel(); },
  set volume(value) {
    const n = Math.max(0, Math.min(1, Number(value) || 0));
    window.localStorage.setItem('sam.ui.sound.level', String(n));
  },
  toggle() {
    const next = !soundOn();
    window.localStorage.setItem('sam.ui.sounds', next ? '1' : '0');
    if (next) window.SamSound.ok();
    return next;
  }
};

/* ---------------- V38 — switching the viewed year asks for the password ----
   A stray pick in the title-bar selector could silently drop the user
   into last year and let him type there by mistake, so every manual year
   switch — the selector and the fiscal screen's «استعراض» alike — proves
   the current user's password first. Returns true when the year changed. */
window.SamRequestYearSwitch = async function (yearId, yearName) {
  const pw = SamUI.input({ type: 'password', placeholder: 'كلمة المرور', autocomplete: 'current-password' });
  const body = el('div');
  body.appendChild(el('p', '', `أنت على وشك عرض سنة «${esc(yearName || '')}». أي بيانات تُدخلها بعد التبديل تُسجَّل في هذه السنة.`));
  body.appendChild(el('p', 'sub', 'أدخل كلمة مرورك للتأكيد — يمنع هذا التبديل بالخطأ إلى سنة سابقة.'));
  body.appendChild(pw);
  const ok = await SamUI.form({
    title: 'تأكيد تبديل السنة المالية',
    body,
    submitLabel: 'تأكيد التبديل',
    onSubmit: async () => {
      const res = await sam.auth.verifyPassword(pw.value);
      if (!res || !res.ok) throw new Error((res && res.error) || 'كلمة المرور غير صحيحة');
      await SamDB.call('setFiscalViewYear', Number(yearId));
    }
  });
  if (ok) {
    SamUI.bus.emit();
    /* the report screens do not listen to the data bus — they reload on
       this dedicated event so they repaint the moment the year changes,
       without leaving the page */
    window.dispatchEvent(new CustomEvent('sam-year-changed'));
  }
  return !!ok;
};

async function refreshFiscalYearSelector() {
  const sel = document.getElementById('tbFiscalYear');
  if (!sel) return;
  try {
    const years = await SamDB.call('fiscalYearsList');
    const current = await SamDB.call('fiscalViewYear');
    sel.innerHTML = '';
    years.forEach((y) => {
      const opt = document.createElement('option');
      opt.value = String(y.id);
      opt.textContent = y.name;
      if (current && Number(current.id) === Number(y.id)) opt.selected = true;
      sel.appendChild(opt);
    });
    sel.onchange = async () => {
      try {
        const y = years.find((x) => Number(x.id) === Number(sel.value));
        const switched = await window.SamRequestYearSwitch(Number(sel.value), y ? y.name : '');
        if (switched) {
          toast(`أصبحت السنة المعروضة: ${y ? y.name : ''}`, 'ok');
          if (window.SamFiscal) window.SamFiscal.load();
        }
      } catch (e) { toast(e.message, 'bad'); }
      /* rebuild so a cancelled prompt puts the selector back on the
         year that is really being viewed */
      refreshFiscalYearSelector();
    };
  } catch (e) { /* the screen still works without a year */ }
}
window.SamRefreshYear = refreshFiscalYearSelector;

/* ---------------- V10 — long words fit their boxes ---------------- */
function fitField(el) {
  if (!el || el.nodeType !== 1) return;
  if (el.tagName === 'TEXTAREA') {
    el.style.height = 'auto';
    el.style.height = `${Math.min(240, Math.max(el.scrollHeight + 2, 34))}px`;
    return;
  }
  if (el.tagName !== 'INPUT') return;
  if (['date', 'number', 'checkbox', 'radio', 'file'].includes((el.type || '').toLowerCase())) return;
  el.style.fontSize = '';
  const base = parseFloat(window.getComputedStyle(el).fontSize) || 14;
  let size = base;
  let guard = 0;
  while (el.scrollWidth > el.clientWidth + 1 && size > 10 && guard < 30) {
    size -= 0.5;
    el.style.fontSize = `${size}px`;
    guard += 1;
  }
  if (el.value) el.title = el.value;
}
function fitAllFields(root) {
  (root || document).querySelectorAll('input, textarea').forEach(fitField);
}
document.addEventListener('input', (e) => fitField(e.target), true);
document.addEventListener('change', (e) => fitField(e.target), true);
document.addEventListener('focusin', (e) => fitField(e.target), true);
if (window.MutationObserver) {
  const fieldObserver = new MutationObserver((records) => {
    records.forEach((r) => {
      r.addedNodes.forEach((n) => {
        if (n.nodeType !== 1) return;
        if (n.matches && n.matches('input, textarea')) setTimeout(() => fitField(n), 30);
        if (n.querySelectorAll) n.querySelectorAll('input, textarea').forEach((x) => setTimeout(() => fitField(x), 30));
      });
    });
  });
  fieldObserver.observe(document.body, { childList: true, subtree: true });
}
window.SamFitFields = fitAllFields;

/* global shortcuts: Ctrl+N follows the visible screen, F5 refreshes it,
   Ctrl+P prints the visible screen (every screen in the program is
   printable — the documents have their own print, the screens use the
   screen printer) */
SamUI.pushKeys({
  new: () => {
    const fn = NEW_ACTIONS[currentView];
    if (!fn) return toast('لا توجد شاشة «جديد» هنا', 'warn');
    if (!SamSession.can(currentView, 'add') && currentView !== 'reports' && currentView !== 'daily') return toast('لا تملك صلاحية الإضافة', 'bad');
    fn();
  },
  refresh: () => {
    if (currentView === 'reports' && window.SamSmartReports && window.SamSmartReports.state.active) {
      window.SamSmartReports.run();
      return;
    }
    if (LOADERS[currentView]) LOADERS[currentView]();
  },
  print: () => { if (window.SamPrintScreen) window.SamPrintScreen.print(currentView); }
});

/* ---------------- permissions in the UI ---------------- */
const PERM_BUTTONS = [
  ['#btnAddItem', 'items', 'add'],
  ['#btnSmartSearch', 'items', 'view'],
  ['#btnAddWh', 'warehouses', 'add'],
  ['#btnAddParty', 'parties', 'add'],
  ['#btnNewDoc', 'transactions', 'add'],
  ['#rawGoReport', 'reports', 'view'],
  ['#btnNewIssue', 'production', 'add'],
  ['#btnNewTolling', 'production', 'add'],
  ['#btnNewReceipt', 'production', 'add'],
  ['#btnSaveRouting', 'production', 'edit'],
  ['#btnGoItems', 'items', 'add'],
  ['#btnGoParties', 'parties', 'add'],
  ['#btnAddUser', 'settings', 'manage']
];

function applyPermissions() {
  document.querySelectorAll('.nav-item').forEach((b) => {
    const view = b.dataset.view;
    b.style.display = SamSession.can(permScreen(view), 'view') ? '' : 'none';
  });
  PERM_BUTTONS.forEach(([sel, screen, action]) => {
    const node = document.querySelector(sel);
    if (node) node.style.display = SamSession.can(screen, action) ? '' : 'none';
  });
  /* V34 — the fiscal year selector is part of the fiscal feature: only the
     admin's chosen users see it in the title bar, along with the fiscal page. */
  const yearWrap = document.getElementById('tbYearWrap');
  if (yearWrap) yearWrap.style.display = SamSession.can('fiscal', 'view') ? '' : 'none';
  if (!SamSession.can('dashboard', 'view')) {
    const next = document.querySelector('.nav-item:not([style*="none"])');
    if (next) go(next.dataset.view);
  }
  if (window.SamSettings) SamSettings.applyPermissions();
}

function fillUserChip() {
  const u = SamSession.user;
  if (!u) return;
  document.getElementById('tbUser').textContent = u.username;
  document.getElementById('tbRole').textContent = u.role === 'admin' ? 'مدير النظام' : 'مستخدم';
  document.getElementById('userChip').title =
    `${u.full_name || u.username} — ${u.role === 'admin' ? 'صلاحيات كاملة' : `الشاشات: ${u.screens.join('، ')}`}`;
  document.querySelector('#userChip .avatar').textContent = (u.full_name || u.username).trim().charAt(0);
}

/* ---------------- dashboard changelog ---------------- */
function renderChanges() {
  const host = document.getElementById('roadmap');
  host.innerHTML = '';
  CHANGES.forEach((c, i) => {
    const li = el('li', 'done');
    li.innerHTML = `<span class="n">${i + 1}</span><span>${esc(c.t)}</span><span class="st">${c.view ? 'افتح الشاشة' : 'جاهز'}</span>`;
    if (c.view) {
      li.style.cursor = 'pointer';
      li.addEventListener('click', () => go(c.view));
    }
    host.appendChild(li);
  });
}

/* ---------------- dashboard ---------------- */
async function loadDashboard() {
  let s;
  try { s = await SamDB.call('summary'); } catch (e) { return toast(e.message, 'bad'); }
  document.getElementById('kpiItems').textContent = SamDB.fmt(s.items);
  document.getElementById('kpiStock').textContent = SamDB.fmt(s.mainPieces);
  document.getElementById('kpiStockNote').textContent =
    `سليم ${SamDB.fmt(s.mainGood)} · تالف ${SamDB.fmt(s.mainDefect)}`
    + (s.customerPieces ? ` · مادة العملاء ${SamDB.fmt(s.customerPieces)}` : '');
  document.getElementById('kpiDocs').textContent = SamDB.fmt(s.todayMoves);
  document.getElementById('kpiAlerts').textContent = SamDB.fmt(s.alerts);
  document.getElementById('sbDb').textContent =
    `الأصناف ${s.items} · المخازن ${s.warehouses} · الأطراف ${s.parties} · الحركات ${s.moves}`;

  SamUI.emptyState('movesEmpty', {
    icon: 'i-swap',
    title: 'لا توجد حركات بعد',
    hint: 'ابدأ من «الأصناف» بإضافة صنف مع رصيده الافتتاحي، أو أنشئ مستند مشتريات.',
    actionLabel: 'إضافة صنف',
    onAction: () => { go('items'); window.SamItems.openForm(null); }
  });
  SamUI.emptyState('alertsEmpty', {
    icon: 'i-check',
    title: 'لا توجد تنبيهات',
    hint: 'كل الأصناف ضمن الحدود المحددة لها.'
  });
  renderMoves();
  renderAlerts();
}

const DOC_AR = {
  opening: 'رصيد افتتاحي', purchase: 'مشتريات', sale: 'مبيعات', sale_return: 'مرتجع مبيعات',
  purchase_return: 'مرتجع مشتريات', transfer: 'نقل بين المخازن',
  /* the documents of the program — the same names the screens carry */
  prod_receipt: 'استلام المنتج التام', prod_issue: 'صرف خام إلى الإنتاج',
  gate_in: 'إذن إدخال', gate_out: 'إذن خروج', adjustment: 'تسوية جرد',
  /* the old production rows — history, kept as they are */
  issue: 'صرف إنتاج (سجل قديم)', receipt: 'استلام إنتاج (سجل قديم)',
  bags: 'أكياس', tolling_in: 'استلام نفخ للغير', tolling_out: 'تسليم نفخ للغير', scrap: 'هدر'
};

async function renderMoves() {
  let rows = [];
  try { rows = await SamDB.call('listRecentMoves', 12); } catch (e) { return toast(e.message, 'bad'); }
  const tb = document.querySelector('#movesTbl tbody');
  tb.innerHTML = '';
  rows.forEach((m, idx) => {
    const tr = el('tr');
    const plus = m.piece_delta >= 0;
    tr.innerHTML = `
      <td class="num">${idx + 1}</td>
      <td>${esc(m.itemCode)} — ${esc(m.itemName)}</td>
      <td>${esc(m.warehouseName)}</td>
      <td>${esc(DOC_AR[m.doc_type] || m.doc_type)} <span class="chip sub">${esc(bucketAr(m.bucket))}</span>${m.is_customer ? ' <span class="chip accent">مادة العميل</span>' : ''}</td>
      <td class="num qty ${plus ? 'plus' : 'minus'}">${plus ? '+' : '−'}${SamDB.fmt(Math.abs(m.piece_delta))}</td>
      <td>${esc(m.move_date || m.created_at)}</td>`;
    bindRow(tr, {
      view: () => viewMove(m),
      del: () => removeMove(m)
    });
    tb.appendChild(tr);
  });
  SamUI.toggleEmpty('movesEmpty', rows.length > 0);
}

function bucketAr(b) {
  return { good: 'سليم', defect: 'تالف' }[b] || b;
}

function viewMove(m) {
  modal({
    title: `حركة المخزون #${m.id}`,
    width: 'min(600px, calc(100vw - 24px))',
    body: `<dl class="info">
      <dt>الصنف</dt><dd>${esc(m.itemCode)} — ${esc(m.itemName)}</dd>
      <dt>المخزن</dt><dd>${esc(m.warehouseName)}</dd>
      <dt>النوع</dt><dd>${esc(DOC_AR[m.doc_type] || m.doc_type)}</dd>
      <dt>الحالة</dt><dd>${esc(bucketAr(m.bucket))}</dd>
      <dt>الكمية (${esc(m.baseUnit || 'حبة')})</dt><dd>${SamDB.fmt(m.piece_delta)}</dd>
      <dt>كراتين</dt><dd>${SamDB.fmt(m.carton_qty)}</dd>
      <dt>أكياس</dt><dd>${SamDB.fmt(m.bag_qty)}</dd>
      <dt>المالك</dt><dd>${m.is_customer ? 'العميل (نفخ للغير)' : 'المصنع'}</dd>
      <dt>رقم المستند</dt><dd>${esc(m.doc_no || '—')}</dd>
      <dt>التاريخ</dt><dd>${esc(m.move_date || m.created_at)}</dd>
      <dt>ملاحظة</dt><dd>${esc(m.note || '—')}</dd>
    </dl>`,
    actions: [
      { label: 'حذف نهائي', value: 'del', kind: 'btn-danger', icon: 'i-trash' },
      { label: 'إغلاق', value: 'close', kind: 'btn-ghost' }
    ]
  }).then((v) => { if (v === 'del') removeMove(m); });
}

async function removeMove(m) {
  const yes = await confirmHardDelete({
    docNo: m.doc_no || `حركة #${m.id}`,
    docType: DOC_AR[m.doc_type] || m.doc_type,
    lines: [{
      item: `${m.itemCode} — ${m.itemName}`,
      wh: m.warehouseName,
      dir: m.piece_delta >= 0 ? 'خصم (عكس زيادة)' : 'إضافة (عكس خصم)',
      qty: SamDB.fmt(Math.abs(m.piece_delta))
    }],
    extra: `<p style="margin-top:10px;font-size:13px">الحذف يعكس أثر الحركة على رصيد «${esc(bucketAr(m.bucket))}» فوراً.</p>`
  });
  if (yes !== 'yes') return;
  try {
    await SamDB.call('deleteMove', m.id);
    toast('تم حذف الحركة نهائياً وعكس أثرها على المخزون', 'ok', 4200);
    SamUI.bus.emit();
    loadDashboard();
  } catch (e) { toast(e.message, 'bad'); }
}

async function renderAlerts() {
  let items = [];
  try { items = await SamDB.call('listItems', ''); } catch (e) { return; }
  const rows = items.filter((i) => i.alertLowGood || i.alertHighDefect);
  const tb = document.querySelector('#alertsTbl tbody');
  tb.innerHTML = '';
  rows.forEach((i) => {
    const tr = el('tr');
    const kind = i.alertLowGood
      ? `<span class="chip bad">جيد ${SamDB.fmt(i.mainStock.good)} تحت الحد ${SamDB.fmt(i.min_good_alert)}</span>`
      : `<span class="chip warn">تالف ${SamDB.fmt(i.mainStock.defect)} تجاوز الحد ${SamDB.fmt(i.max_defect_alert)}</span>`;
    tr.innerHTML = `<td>${esc(i.code)} — ${esc(i.name)}</td>
      <td class="num"><bdi>${SamDB.fmt(i.mainStock.good)}</bdi> / <bdi>${SamDB.fmt(i.mainStock.defect)}</bdi></td>
      <td>${kind}</td>`;
    bindRow(tr, { view: () => go('items'), edit: () => { go('items'); window.SamItems.openForm(i); } });
    tb.appendChild(tr);
  });
  SamUI.toggleEmpty('alertsEmpty', rows.length > 0);
  document.getElementById('alertCount').textContent = rows.length;
}

document.getElementById('btnGoItems').addEventListener('click', () => {
  go('items');
  window.SamItems.openForm(null);
});
document.getElementById('btnGoParties').addEventListener('click', () => {
  go('parties');
  window.SamParties.openForm(null);
});

/* ---------------- window chrome ---------------- */
document.getElementById('btnMin').addEventListener('click', () => sam.win.minimize());
document.getElementById('btnMax').addEventListener('click', () => sam.win.maximize());
document.getElementById('btnClose').addEventListener('click', () => sam.win.close());
sam.on('win:maximized', (max) => {
  document.getElementById('btnMax').title = max ? 'استعادة' : 'تكبير';
});

document.getElementById('btnLogout').addEventListener('click', async () => {
  const v = await modal({
    title: 'تسجيل الخروج',
    body: '<p>سيتم إغلاق الجلسة الحالية والعودة لشاشة الدخول. البيانات محفوظة في قاعدة SQLite.</p>',
    actions: [
      { label: 'خروج', value: 'yes', kind: 'btn-danger', icon: 'i-exit' },
      { label: 'بقاء', value: 'no', kind: 'btn-ghost' }
    ]
  });
  if (v === 'yes') {
    const res = await sam.auth.logout();
    if (!res || !res.ok) sam.nav.toLogin();
  }
});

/* ---------------- the guide + the update window ----------------
   Two small windows that live in the title bar: the "?" opens the guide,
   the update arrow opens the updater. The update button wears the state —
   it turns gold the moment a new version is waiting. */
document.getElementById('btnHelp').addEventListener('click', () => {
  if (window.SamGuide) window.SamGuide.open();
});
document.getElementById('btnUpdate').addEventListener('click', () => {
  if (window.SamUpdateWindow) window.SamUpdateWindow.open();
});

const UPD_TITLES = {
  idle: 'تحديث البرنامج — اضغط للفحص عن الإصدارات المتاحة',
  checking: 'جارٍ فحص الإصدارات…',
  available: 'يتوفر تحديث جديد — اضغط للتحميل',
  'up-to-date': 'أنت على أحدث إصدار',
  downloading: 'جارٍ تحميل التحديث…',
  downloaded: 'التحديث جاهز للتثبيت',
  installing: 'جارٍ التثبيت…',
  error: 'حدث خطأ في التحديث — اضغط للتفاصيل'
};
function paintUpdateBtn(s) {
  const b = document.getElementById('btnUpdate');
  if (!b || !s) return;
  b.classList.toggle('has-update', s.status === 'available' || s.status === 'downloaded');
  b.title = UPD_TITLES[s.status] || UPD_TITLES.idle;
}
sam.on('app:update-state', paintUpdateBtn);
sam.update.state().then((r) => paintUpdateBtn(r && r.ok ? r.data : r)).catch(() => {});

/* ---------------- settings ---------------- */
async function fillSysInfo() {
  const info = await sam.app.info();
  document.getElementById('sysInfo').innerHTML = [
    ['إصدار النظام', `v${info.version}`],
    ['Electron', info.electron],
    ['Chromium', info.chrome],
    ['Node', info.node],
    ['نظام التشغيل', info.platform]
  ].map(([k, v]) => `<dt>${esc(k)}</dt><dd>${esc(v)}</dd>`).join('');

  document.getElementById('dbInfo').innerHTML = [
    ['الملف', info.dbPath || '—'],
    ['المحرك', 'SQLite (better-sqlite3)'],
    ['الجداول', 'items · warehouses · stock_moves · parties · documents · doc_lines · production · tolling · scrap · archive · users'],
    ['وحدة الحساب', 'الوحدة الأساسية لكل صنف (الحبة) — الكرتونة والكيس معلوماتيان']
  ].map(([k, v]) => `<dt>${esc(k)}</dt><dd>${esc(v)}</dd>`).join('');
  document.getElementById('dbInfo').dataset.path = info.dbPath || '';

  document.getElementById('sbVer').textContent = `Electron ${info.electron}`;
  document.getElementById('tbVer').textContent = `v${info.version}`;
}

document.getElementById('btnOpenDbFolder').addEventListener('click', () => {
  const p = document.getElementById('dbInfo').dataset.path;
  if (p) sam.app.openPath(p.replace(/[\\/][^\\/]+$/, ''));
});

/* the restore icon in the title bar — it opens the same window the drag
   and the settings buttons use, so there is ONE way to bring data back */
document.getElementById('btnRestoreData').addEventListener('click', () => {
  if (window.SamRestore) window.SamRestore.pick();
});
document.getElementById('btnReplayIntro').addEventListener('click', () => {
  if (!SamIntro.play({ force: true })) toast('المقدمة معطّلة لهذا الجهاز — فعّلها من نفس القائمة', 'warn');
});
const themeBtn = document.getElementById('btnToggleTheme');
if (themeBtn) {
  if (window.SamTheme && SamTheme.syncButtons) SamTheme.syncButtons();
  themeBtn.addEventListener('click', () => {
    const dark = window.SamTheme ? SamTheme.toggle() : false;
    toast(dark ? 'تم تفعيل الوضع الداكن — الأصوات أصبحت مخيفة 👻' : 'تم تفعيل الوضع الفاتح', 'ok');
  });
}
document.getElementById('btnToggleSound').addEventListener('click', (e) => {
  const muted = SamIntro.toggleMute();
  e.currentTarget.textContent = muted ? 'تشغيل صوت المقدمة' : 'كتم صوت المقدمة';
  toast(muted ? 'تم كتم صوت الحركة التقديمية' : 'تم تشغيل الصوت', 'ok');
});
document.getElementById('btnToggleSound').textContent =
  SamIntro.isMuted() ? 'تشغيل صوت المقدمة' : 'كتم صوت المقدمة';
const uiSoundBtn = document.getElementById('btnToggleUiSound');
if (uiSoundBtn) {
  uiSoundBtn.textContent = window.SamSound.on ? 'كتم أصوات النقر' : 'تشغيل أصوات النقر';
  uiSoundBtn.addEventListener('click', () => {
    const on = window.SamSound.toggle();
    uiSoundBtn.textContent = on ? 'كتم أصوات النقر' : 'تشغيل أصوات النقر';
    toast(on ? 'أصوات النقر مفعّلة' : 'أصوات النقر مكتومة', 'ok');
  });
}
const uiSoundVol = document.getElementById('uiSoundVol');
const uiSoundVal = document.getElementById('uiSoundVal');
if (uiSoundVol) {
  let lastPreview = 0;
  const paintVol = () => {
    const pct = Math.round(Number(uiSoundVol.value) || 0);
    uiSoundVol.style.setProperty('--vol', pct + '%');
    if (uiSoundVal) uiSoundVal.textContent = pct + '%';
  };
  uiSoundVol.value = String(Math.round(window.SamSound.volume * 100));
  paintVol();
  uiSoundVol.addEventListener('input', () => {
    window.SamSound.volume = Number(uiSoundVol.value) / 100;
    paintVol();
    /* a live preview of the new level while dragging — throttled so a fast
       drag plays one clean click instead of a machine-gun burst */
    const now = Date.now();
    if (window.SamSound.on && now - lastPreview > 110) {
      lastPreview = now;
      window.SamSound.click();
    }
  });
  uiSoundVol.addEventListener('change', () => {
    if (window.SamSound.on) window.SamSound.ok();
  });
}

/* ---------------- clock ---------------- */
function tickClock() {
  const now = new Date();
  document.getElementById('tbClock').textContent = now.toLocaleTimeString('ar-EG-u-nu-latn', {
    hour: '2-digit', minute: '2-digit', second: '2-digit', hour12: false
  });
  document.getElementById('greetSub').textContent =
    `أهلاً بك في نظام SAM — ${now.toLocaleDateString('ar-EG-u-nu-latn', { weekday: 'long', day: 'numeric', month: 'long', year: 'numeric' })}`;
}

/* ---------------- boot ---------------- */
(async function boot() {
  try {
    await SamSession.init();
  } catch (e) {
    console.error('session init failed', e);
  }
  if (!SamSession.user) {
    // opened without a session: back to the login screen
    sam.nav.toLogin();
    return;
  }
  fillUserChip();
  applyPermissions();
  /* the company of the customer — its name and its logo on the papers */
  try { if (window.SamCompany) await SamCompany.load(); } catch (e) { /* no settings yet */ }
  await refreshFiscalYearSelector();
  SamUI.bus.on(() => {
    refreshFiscalYearSelector();
    /* V38 — the dashboard counters and the recent-moves list are scoped to
       the viewed year, so they repaint the moment the year changes */
    if (currentView === 'dashboard') loadDashboard();
  });
  fillSysInfo();
  tickClock();
  setInterval(tickClock, 1000);

  // the post-login transition paints over the first screen for ~2 seconds
  const willAnimate = SamIntro.play();
  const startData = () => {
    renderChanges();
    if (SamSession.can('dashboard', 'view')) go('dashboard');
    else {
      const first = SamSession.meta.screens.find((s) => SamSession.can(s.key, 'view'));
      go(first ? first.key : 'settings');
    }
  };
  if (willAnimate) setTimeout(startData, 1700);
  else startData();
})();
