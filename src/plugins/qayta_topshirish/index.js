// Plagin: Universitetda fanlardan qayta topshirish uchun ariza, e'lon, nazoratchi va student servis tizimi
const express = require('express');
const db = require('../../db/pool');
const { ah, flash, idParam, notFound, forbidden } = require('../../lib/http');
const { requireRole, canUseBolim, isAdmin } = require('../../middleware/rbac');
const { userScope } = require('../../lib/scope');
const { audit } = require('../../lib/audit');
const opts = require('../../lib/options');
const { today, isYmd } = require('../../lib/time');

const router = express.Router();

const SABAB_TURLARI = [
  { kod: 'qarzdorlik', nomi: 'Akademik qarzdorlik' },
  { kod: 'baho_oshirish', nomi: 'Bahoni oshirish' },
  { kod: 'uzrli_sabab', nomi: 'Uzrli sabab' },
];
const FORMAT_TURLARI = [
  { kod: 'offline', nomi: 'Offline (auditoriyada)' },
  { kod: 'online', nomi: 'Online' },
  { kod: 'test', nomi: 'Test' },
  { kod: 'ogzaki', nomi: "Og'zaki" },
  { kod: 'amaliy', nomi: 'Amaliy' },
];
const SABAB_KODLAR = new Set(SABAB_TURLARI.map((s) => s.kod));
const FORMAT_KODLAR = new Set(FORMAT_TURLARI.map((f) => f.kod));
const STATUS_KODLAR = new Set(['yuborildi', 'tasdiqlandi', 'rad_etildi', 'yakunlandi']);
const NATIJA_KODLAR = new Set(['otdi', 'qayta_oqish']);
const FORMAT_NOMI = Object.fromEntries(FORMAT_TURLARI.map((f) => [f.kod, f.nomi]));

async function getArizaById(id) {
  const { rows: [a] } = await db.query(
    `SELECT a.*,
            f.nomi AS fan_nomi, f.semestr, f.kredit, f.bolim_id AS fan_bolim_id,
            b.nomi AS kafedra_nomi,
            su.ism AS s_ism, su.familiya AS s_familiya, su.ochestva AS s_ochestva, su.phone AS s_phone,
            si.guruh AS s_guruh, si.kurs AS s_kurs, g.fakultet_id AS s_fakultet_id,
            tu.ism AS t_ism, tu.familiya AS t_familiya, tu.ochestva AS t_ochestva,
            nu.ism AS n_ism, nu.familiya AS n_familiya
       FROM qayta_topshirish_arizalar a
       JOIN qayta_topshirish_fanlar f ON f.id = a.fan_id
       JOIN bolimlar b ON b.id = f.bolim_id
       JOIN users su ON su.id = a.student_id
       LEFT JOIN student_info si ON si.user_id = su.id
       LEFT JOIN guruhlar g ON g.nomi = si.guruh
       LEFT JOIN users tu ON tu.id = a.teacher_id
       LEFT JOIN users nu ON nu.id = a.ogohlantirish_kimdan
      WHERE a.id = $1`,
    [id],
  );
  if (a && a.topshirish_formati) a.format_nomi = FORMAT_NOMI[a.topshirish_formati] || a.topshirish_formati;
  return a || null;
}

async function canViewAriza(actor, ariza, req) {
  if (isAdmin(actor) || actor.role === 'nazoratchi' || actor.role === 'student_servis') return true;
  if (actor.role === 'student') return Number(ariza.student_id) === Number(actor.id);
  if (actor.role === 'dekanat') {
    const scope = await userScope(actor, req);
    return Boolean(scope.fakultetId && Number(ariza.s_fakultet_id) === Number(scope.fakultetId));
  }
  if (actor.role === 'teacher') {
    return Number(ariza.teacher_id) === Number(actor.id)
      && ['tasdiqlandi', 'yakunlandi'].includes(ariza.status);
  }
  return false;
}

async function canManageAriza(actor, ariza, req) {
  if (isAdmin(actor)) return true;
  if (actor.role !== 'dekanat') return false;
  const scope = await userScope(actor, req);
  return Boolean(scope.fakultetId && Number(ariza.s_fakultet_id) === Number(scope.fakultetId));
}

async function listTeachersForActor(actor, req) {
  if (isAdmin(actor)) {
    const { rows } = await db.query(
      `SELECT id, familiya, ism, ochestva
         FROM users
        WHERE role = 'teacher' AND status = TRUE
        ORDER BY familiya, ism`,
    );
    return rows;
  }
  const scope = await userScope(actor, req);
  if (!scope.bolimIds.length) return [];
  const { rows } = await db.query(
    `SELECT DISTINCT u.id, u.familiya, u.ism, u.ochestva
       FROM users u
       JOIN xodim_bolim xb ON xb.user_id = u.id
      WHERE u.role = 'teacher' AND u.status = TRUE
        AND xb.bolim_id = ANY($1::bigint[])
      ORDER BY u.familiya, u.ism`,
    [scope.bolimIds],
  );
  return rows;
}

async function listStudentsForActor(actor, req) {
  if (isAdmin(actor) || actor.role === 'teacher') {
    const { rows } = await db.query(
      `SELECT u.id, u.familiya, u.ism, u.ochestva, si.guruh, si.kurs
         FROM users u
         LEFT JOIN student_info si ON si.user_id = u.id
        WHERE u.role = 'student' AND u.status = TRUE
        ORDER BY u.familiya, u.ism`,
    );
    return rows;
  }
  const scope = await userScope(actor, req);
  if (!scope.fakultetId) return [];
  const { rows } = await db.query(
    `SELECT u.id, u.familiya, u.ism, u.ochestva, si.guruh, si.kurs
       FROM users u
       JOIN student_info si ON si.user_id = u.id
       JOIN guruhlar g ON g.nomi = si.guruh
      WHERE u.role = 'student' AND u.status = TRUE AND g.fakultet_id = $1
      ORDER BY u.familiya, u.ism`,
    [scope.fakultetId],
  );
  return rows;
}

async function listGuruhlarForActor(actor, req) {
  if (actor.role === 'dekanat') return opts.managedGuruhlar(actor, req);
  const { rows } = await db.query(
    'SELECT g.*, b.nomi AS fakultet FROM guruhlar g JOIN bolimlar b ON b.id = g.fakultet_id ORDER BY g.nomi',
  );
  return rows;
}

async function activeFanlar() {
  const { rows } = await db.query(
    `SELECT f.id, f.nomi, f.semestr, f.kredit, b.nomi AS kafedra
       FROM qayta_topshirish_fanlar f
       JOIN bolimlar b ON b.id = f.bolim_id
      WHERE f.status = 'faol'
      ORDER BY f.semestr, f.nomi`,
  );
  return rows;
}

async function studentQarzdorlik(studentId) {
  const { rows } = await db.query(
    `SELECT q.*, f.nomi AS fan_nomi, f.semestr, f.kredit, b.nomi AS kafedra
       FROM qayta_topshirish_qarzdorlik q
       JOIN qayta_topshirish_fanlar f ON f.id = q.fan_id
       JOIN bolimlar b ON b.id = f.bolim_id
      WHERE q.student_id = $1 AND q.holat <> 'otdi'
      ORDER BY q.created_at DESC, q.id DESC`,
    [studentId],
  );
  return rows;
}

async function studentOgohlantirishlar(studentId) {
  const { rows } = await db.query(
    `SELECT o.*, f.nomi AS fan_nomi, cu.familiya AS c_familiya, cu.ism AS c_ism,
            (oo.ogoh_id IS NOT NULL) AS oqilgan
       FROM qayta_topshirish_ogohlantirishlar o
       LEFT JOIN qayta_topshirish_fanlar f ON f.id = o.fan_id
       LEFT JOIN users cu ON cu.id = o.created_by
       LEFT JOIN student_info si ON si.user_id = $1
       LEFT JOIN qayta_topshirish_ogoh_oqildi oo ON oo.ogoh_id = o.id AND oo.student_id = $1
      WHERE o.student_id = $1 OR (o.guruh IS NOT NULL AND o.guruh = si.guruh)
      ORDER BY (oo.ogoh_id IS NOT NULL) ASC, o.created_at DESC, o.id DESC
      LIMIT 30`,
    [studentId],
  );
  return rows;
}

async function studentAllowed(actor, studentId, req) {
  const { rows: [s] } = await db.query(
    `SELECT u.id, g.fakultet_id
       FROM users u
       LEFT JOIN student_info si ON si.user_id = u.id
       LEFT JOIN guruhlar g ON g.nomi = si.guruh
      WHERE u.id = $1 AND u.role = 'student' AND u.status = TRUE`,
    [studentId],
  );
  if (!s) return { ok: false, msg: 'Talaba topilmadi yoki faol emas' };
  if (actor.role === 'dekanat') {
    const scope = await userScope(actor, req);
    if (!scope.fakultetId || Number(s.fakultet_id) !== Number(scope.fakultetId)) {
      return { ok: false, msg: 'Tanlangan talaba sizning fakultetingizga tegishli emas' };
    }
  }
  return { ok: true };
}

async function teacherAllowed(actor, teacherId, req) {
  const { rows: [t] } = await db.query(
    "SELECT id FROM users WHERE id = $1 AND role = 'teacher' AND status = TRUE",
    [teacherId],
  );
  if (!t) return { ok: false, msg: "Tanlangan o'qituvchi topilmadi yoki faol emas" };
  if (!isAdmin(actor)) {
    const scope = await userScope(actor, req);
    const { rows: [inScope] } = scope.bolimIds.length
      ? await db.query(
        'SELECT 1 FROM xodim_bolim WHERE user_id = $1 AND bolim_id = ANY($2::bigint[]) LIMIT 1',
        [teacherId, scope.bolimIds],
      )
      : { rows: [] };
    if (!inScope) return { ok: false, msg: "Tanlangan o'qituvchi sizning fakultetingizga tegishli emas" };
  }
  return { ok: true };
}

// 1. GET /qayta_topshirish — Asosiy ro'yxat (rolga qarab filtrlanadi)
router.get('/qayta_topshirish', ah(async (req, res) => {
  const role = req.user.role;
  const status = STATUS_KODLAR.has(req.query.status) ? req.query.status : '';
  const sabab = SABAB_KODLAR.has(req.query.sabab) ? req.query.sabab : '';
  const natija = NATIJA_KODLAR.has(req.query.natija)
    ? req.query.natija
    : (role === 'student_servis' && !req.query.all ? 'qayta_oqish' : '');
  const q = String(req.query.q || '').trim();
  const size = 25;
  const page = Math.max(1, Number.parseInt(req.query.page, 10) || 1);

  const where = [];
  const params = [];
  const addParam = (val) => {
    params.push(val);
    return `$${params.length}`;
  };

  if (role === 'student') {
    where.push(`a.student_id = ${addParam(req.user.id)}`);
  } else if (role === 'dekanat') {
    const scope = await userScope(req.user, req);
    if (!scope.fakultetId) {
      return res.render('qayta_topshirish/index', {
        title: 'Qayta topshirish arizalari',
        arizalar: [],
        qarzdorliklar: [],
        status,
        sabab,
        natija,
        q,
        count: 0,
        page: 1,
        pages: 1,
        prev: null,
        next: null,
        sababTurlari: SABAB_TURLARI,
        isStudent: false,
        isManager: true,
        isTeacher: false,
        isNazoratchi: false,
        isStudentServis: false,
      });
    }
    where.push(`g.fakultet_id = ${addParam(scope.fakultetId)}`);
  } else if (role === 'teacher') {
    where.push(`a.teacher_id = ${addParam(req.user.id)}`);
    where.push("a.status IN ('tasdiqlandi', 'yakunlandi')");
  } else if (!['admin', 'nazoratchi', 'student_servis'].includes(role)) {
    where.push('FALSE');
  }

  if (status) where.push(`a.status = ${addParam(status)}`);
  if (sabab) where.push(`a.sabab_turi = ${addParam(sabab)}`);
  if (natija) where.push(`a.natija_holati = ${addParam(natija)}`);
  if (q) {
    const like = addParam(`%${q}%`);
    where.push(`(f.nomi ILIKE ${like} OR b.nomi ILIKE ${like} OR su.familiya ILIKE ${like} OR su.ism ILIKE ${like} OR si.guruh ILIKE ${like})`);
  }

  const whereSql = where.length ? `WHERE ${where.join(' AND ')}` : '';
  const fromSql = `FROM qayta_topshirish_arizalar a
       JOIN qayta_topshirish_fanlar f ON f.id = a.fan_id
       JOIN bolimlar b ON b.id = f.bolim_id
       JOIN users su ON su.id = a.student_id
       LEFT JOIN student_info si ON si.user_id = su.id
       LEFT JOIN guruhlar g ON g.nomi = si.guruh
       LEFT JOIN users tu ON tu.id = a.teacher_id`;

  const { rows: [{ count }] } = await db.query(
    `SELECT count(*)::int AS count ${fromSql} ${whereSql}`,
    params,
  );
  const pages = Math.max(1, Math.ceil(count / size));
  const curPage = Math.min(page, pages);
  const offset = (curPage - 1) * size;

  const { rows: arizalar } = await db.query(
    `SELECT a.*,
            f.nomi AS fan_nomi, f.semestr, f.kredit,
            b.nomi AS kafedra_nomi,
            su.ism AS s_ism, su.familiya AS s_familiya,
            si.guruh AS s_guruh,
            tu.ism AS t_ism, tu.familiya AS t_familiya
       ${fromSql}
      ${whereSql}
      ORDER BY a.created_at DESC, a.id DESC
      LIMIT ${addParam(size)} OFFSET ${addParam(offset)}`,
    params,
  );

  for (const a of arizalar) {
    if (a.topshirish_formati) a.format_nomi = FORMAT_NOMI[a.topshirish_formati] || a.topshirish_formati;
  }

  const [qarzdorliklar, ogohlantirishlar] = role === 'student'
    ? await Promise.all([studentQarzdorlik(req.user.id), studentOgohlantirishlar(req.user.id)])
    : [[], []];

  res.render('qayta_topshirish/index', {
    title: 'Qayta topshirish',
    arizalar,
    qarzdorliklar,
    ogohlantirishlar,
    status,
    sabab,
    natija,
    q,
    count,
    page: curPage,
    pages,
    prev: curPage > 1 ? curPage - 1 : null,
    next: curPage < pages ? curPage + 1 : null,
    sababTurlari: SABAB_TURLARI,
    isStudent: role === 'student',
    isManager: role === 'admin' || role === 'dekanat',
    isTeacher: role === 'teacher',
    isNazoratchi: role === 'nazoratchi',
    isStudentServis: role === 'student_servis',
    canAddQarzdorlik: ['admin', 'dekanat', 'teacher'].includes(role),
    canWarn: ['nazoratchi', 'dekanat', 'admin'].includes(role),
  });
}));

// 2. GET /qayta_topshirish/ariza-berish — Talaba ariza to'ldirish formasi
router.get('/qayta_topshirish/ariza-berish', requireRole('student'), ah(async (req, res) => {
  const [fanlar, qarzdorliklar] = await Promise.all([activeFanlar(), studentQarzdorlik(req.user.id)]);
  const presetFanId = req.query.fan_id ? String(req.query.fan_id) : '';
  res.render('qayta_topshirish/form', {
    title: 'Qayta topshirishga ariza berish',
    fanlar,
    qarzdorliklar,
    sababTurlari: SABAB_TURLARI,
    form: { fan_id: presetFanId, sabab_turi: presetFanId ? 'qarzdorlik' : '' },
  });
}));

// 3. POST /qayta_topshirish/ariza-berish — Yangi arizani saqlash
router.post('/qayta_topshirish/ariza-berish', requireRole('student'), ah(async (req, res) => {
  const fanId = Number(req.body.fan_id);
  const sababTuri = String(req.body.sabab_turi || '').trim();
  const izoh = String(req.body.izoh || '').trim() || null;

  const errors = {};
  if (!Number.isSafeInteger(fanId) || fanId <= 0) errors.fan_id = 'Fanni tanlang';
  if (!SABAB_KODLAR.has(sababTuri)) errors.sabab_turi = 'Qayta topshirish sababini tanlang';
  if (izoh && izoh.length > 2000) errors.izoh = 'Izoh 2000 belgidan oshmasligi kerak';

  const again = async (errs) => res.status(400).render('qayta_topshirish/form', {
    title: 'Qayta topshirishga ariza berish',
    fanlar: await activeFanlar(),
    qarzdorliklar: await studentQarzdorlik(req.user.id),
    sababTurlari: SABAB_TURLARI,
    form: { fan_id: req.body.fan_id, sabab_turi: sababTuri, izoh: izoh || '' },
    errors: errs,
  });

  if (Object.keys(errors).length) return again(errors);

  const { rows: [fan] } = await db.query(
    "SELECT id, nomi FROM qayta_topshirish_fanlar WHERE id = $1 AND status = 'faol'",
    [fanId],
  );
  if (!fan) return again({ fan_id: 'Tanlangan fan mavjud emas yoki nofaol' });

  const { rows: dup } = await db.query(
    `SELECT id FROM qayta_topshirish_arizalar
      WHERE student_id = $1 AND fan_id = $2 AND status IN ('yuborildi', 'tasdiqlandi')
      LIMIT 1`,
    [req.user.id, fanId],
  );
  if (dup.length) {
    return again({ _: 'Bu fan bo\'yicha ko\'rib chiqilayotgan faol arizangiz allaqachon mavjud' });
  }

  const { rows: [created] } = await db.query(
    `INSERT INTO qayta_topshirish_arizalar (student_id, fan_id, sabab_turi, izoh)
     VALUES ($1, $2, $3, $4)
     RETURNING id, student_id, fan_id, sabab_turi, status`,
    [req.user.id, fanId, sababTuri, izoh],
  );

  await audit({
    req,
    amal: 'qayta_topshirish.create',
    obyekt: 'qayta_topshirish_arizalar',
    obyektId: created.id,
    yangi: { fan_id: fanId, sabab_turi: sababTuri, izoh },
  });

  flash(req, 'ok', 'Arizangiz muvaffaqiyatli yuborildi');
  res.redirect(`/qayta_topshirish/ariza/${created.id}`);
}));

// 3b. GET/POST /qayta_topshirish/qarzdorlik — 60 dan past fanlarni talaba akkauntiga kiritish
router.get('/qayta_topshirish/qarzdorlik', requireRole('admin', 'dekanat', 'teacher'), ah(async (req, res) => {
  const [students, fanlar] = await Promise.all([
    listStudentsForActor(req.user, req),
    activeFanlar(),
  ]);
  let scopeWhere = '';
  const qParams = [];
  if (req.user.role === 'dekanat') {
    const scope = await userScope(req.user, req);
    if (scope.fakultetId) {
      qParams.push(scope.fakultetId);
      scopeWhere = 'WHERE g.fakultet_id = $1';
    } else {
      scopeWhere = 'WHERE FALSE';
    }
  }
  const { rows: qarzdorliklar } = await db.query(
    `SELECT q.*, f.nomi AS fan_nomi, f.semestr, f.kredit,
            su.familiya AS s_familiya, su.ism AS s_ism, si.guruh AS s_guruh
       FROM qayta_topshirish_qarzdorlik q
       JOIN qayta_topshirish_fanlar f ON f.id = q.fan_id
       JOIN users su ON su.id = q.student_id
       LEFT JOIN student_info si ON si.user_id = su.id
       LEFT JOIN guruhlar g ON g.nomi = si.guruh
      ${scopeWhere}
      ORDER BY q.updated_at DESC, q.id DESC
      LIMIT 100`,
    qParams,
  );
  res.render('qayta_topshirish/qarzdorlik', {
    title: '60 dan past fanlar (qarzdorlik)',
    students,
    fanlar,
    qarzdorliklar,
    form: {},
  });
}));

router.post('/qayta_topshirish/qarzdorlik', requireRole('admin', 'dekanat', 'teacher'), ah(async (req, res) => {
  const studentId = Number(req.body.student_id);
  const fanId = Number(req.body.fan_id);
  const bahoRaw = String(req.body.joriy_baho || '').trim().replace(',', '.');
  const joriyBaho = Number(bahoRaw);
  const izoh = String(req.body.izoh || '').trim() || null;

  if (!Number.isSafeInteger(studentId) || studentId <= 0
    || !Number.isSafeInteger(fanId) || fanId <= 0
    || !bahoRaw || !Number.isFinite(joriyBaho) || joriyBaho < 0 || joriyBaho >= 60) {
    flash(req, 'err', 'Talaba, fan va 60 dan past ball (0–59.99) ni to\'g\'ri kiriting');
    return res.redirect('/qayta_topshirish/qarzdorlik');
  }

  const stCheck = await studentAllowed(req.user, studentId, req);
  if (!stCheck.ok) {
    flash(req, 'err', stCheck.msg);
    return res.redirect('/qayta_topshirish/qarzdorlik');
  }
  const { rows: [fan] } = await db.query("SELECT id FROM qayta_topshirish_fanlar WHERE id = $1 AND status = 'faol'", [fanId]);
  if (!fan) {
    flash(req, 'err', 'Tanlangan fan topilmadi yoki nofaol');
    return res.redirect('/qayta_topshirish/qarzdorlik');
  }

  const rounded = Math.round(joriyBaho * 100) / 100;
  await db.query(
    `INSERT INTO qayta_topshirish_qarzdorlik (student_id, fan_id, joriy_baho, holat, izoh, created_by)
     VALUES ($1, $2, $3, 'ochiq', $4, $5)
     ON CONFLICT (student_id, fan_id) DO UPDATE
       SET joriy_baho = EXCLUDED.joriy_baho,
           holat = 'ochiq',
           izoh = EXCLUDED.izoh,
           updated_at = NOW()`,
    [studentId, fanId, rounded, izoh, req.user.id],
  );

  await audit({
    req,
    amal: 'qayta_topshirish.qarzdorlik_set',
    obyekt: 'qayta_topshirish_qarzdorlik',
    obyektId: fanId,
    yangi: { student_id: studentId, fan_id: fanId, joriy_baho: rounded },
  });

  flash(req, 'ok', 'Qarzdorlik fani talaba akkauntiga biriktirildi');
  res.redirect('/qayta_topshirish/qarzdorlik');
}));

// 3c. GET/POST /qayta_topshirish/elon — Dekanat tomonidan E'lon yaratish (guruh yoki alohida talaba)
router.get('/qayta_topshirish/elon', requireRole('admin', 'dekanat'), ah(async (req, res) => {
  const [guruhlar, students, fanlar, teachers] = await Promise.all([
    listGuruhlarForActor(req.user, req),
    listStudentsForActor(req.user, req),
    activeFanlar(),
    listTeachersForActor(req.user, req),
  ]);
  res.render('qayta_topshirish/elon', {
    title: "Qayta topshirish e'loni yaratish",
    guruhlar,
    students,
    fanlar,
    teachers,
    formatTurlari: FORMAT_TURLARI,
    form: { topshirish_sanasi: today() },
  });
}));

router.post('/qayta_topshirish/elon', requireRole('admin', 'dekanat'), ah(async (req, res) => {
  const guruh = String(req.body.guruh || '').trim() || null;
  const studentId = req.body.student_id ? Number(req.body.student_id) : null;
  const fanId = Number(req.body.fan_id);
  const teacherId = Number(req.body.teacher_id);
  const sana = String(req.body.topshirish_sanasi || '').trim();
  const vaqt = String(req.body.topshirish_vaqti || '').trim();
  const joy = String(req.body.topshirish_joyi || '').trim();
  const format = String(req.body.topshirish_formati || '').trim();
  const izoh = String(req.body.dekanat_izoh || '').trim() || null;

  const hasStudent = Number.isSafeInteger(studentId) && studentId > 0;
  if ((!guruh && !hasStudent)
    || !Number.isSafeInteger(fanId) || fanId <= 0
    || !Number.isSafeInteger(teacherId) || teacherId <= 0
    || !isYmd(sana) || !vaqt || !joy || !FORMAT_KODLAR.has(format)) {
    flash(req, 'err', "Guruh yoki talaba hamda fan, o'qituvchi, sana, soat, qayerda, format maydonlarini to'ldiring");
    return res.redirect('/qayta_topshirish/elon');
  }

  const tCheck = await teacherAllowed(req.user, teacherId, req);
  if (!tCheck.ok) {
    flash(req, 'err', tCheck.msg);
    return res.redirect('/qayta_topshirish/elon');
  }
  const { rows: [fan] } = await db.query("SELECT id FROM qayta_topshirish_fanlar WHERE id = $1 AND status = 'faol'", [fanId]);
  if (!fan) {
    flash(req, 'err', 'Tanlangan fan topilmadi yoki nofaol');
    return res.redirect('/qayta_topshirish/elon');
  }

  if (guruh) {
    const { rows: [g] } = await db.query('SELECT nomi, fakultet_id FROM guruhlar WHERE nomi = $1', [guruh]);
    if (!g) {
      flash(req, 'err', 'Tanlangan guruh topilmadi');
      return res.redirect('/qayta_topshirish/elon');
    }
    if (req.user.role === 'dekanat') {
      const scope = await userScope(req.user, req);
      if (!scope.fakultetId || Number(g.fakultet_id) !== Number(scope.fakultetId)) {
        flash(req, 'err', 'Tanlangan guruh sizning fakultetingizga tegishli emas');
        return res.redirect('/qayta_topshirish/elon');
      }
    }
    const { rows: inserted } = await db.query(
      `INSERT INTO qayta_topshirish_arizalar
         (student_id, fan_id, teacher_id, sabab_turi, status, topshirish_sanasi,
          topshirish_vaqti, topshirish_joyi, topshirish_formati, elon_yaratildi, dekanat_izoh)
       SELECT u.id, $2, $3, 'qarzdorlik', 'tasdiqlandi', $4, $5, $6, $7, TRUE, $8
         FROM users u
         JOIN student_info si ON si.user_id = u.id
        WHERE u.role = 'student' AND u.status = TRUE AND si.guruh = $1
       RETURNING id`,
      [guruh, fanId, teacherId, sana, vaqt, joy, format, izoh],
    );
    if (!inserted.length) {
      flash(req, 'err', `${guruh} guruhida faol talabalar topilmadi`);
      return res.redirect('/qayta_topshirish/elon');
    }
    await audit({
      req,
      amal: 'qayta_topshirish.elon_group_create',
      obyekt: 'qayta_topshirish_arizalar',
      obyektId: inserted[0].id,
      yangi: { guruh, count: inserted.length, fan_id: fanId, sana, vaqt, joy, format },
    });
    flash(req, 'ok', `${guruh} guruhidagi ${inserted.length} ta talaba uchun e'lon yaratildi`);
    return res.redirect('/qayta_topshirish');
  }

  const stCheck = await studentAllowed(req.user, studentId, req);
  if (!stCheck.ok) {
    flash(req, 'err', stCheck.msg);
    return res.redirect('/qayta_topshirish/elon');
  }

  const { rows: [created] } = await db.query(
    `INSERT INTO qayta_topshirish_arizalar
       (student_id, fan_id, teacher_id, sabab_turi, status, topshirish_sanasi,
        topshirish_vaqti, topshirish_joyi, topshirish_formati, elon_yaratildi, dekanat_izoh)
     VALUES ($1, $2, $3, 'qarzdorlik', 'tasdiqlandi', $4, $5, $6, $7, TRUE, $8)
     RETURNING id`,
    [studentId, fanId, teacherId, sana, vaqt, joy, format, izoh],
  );

  await audit({
    req,
    amal: 'qayta_topshirish.elon_create',
    obyekt: 'qayta_topshirish_arizalar',
    obyektId: created.id,
    yangi: { student_id: studentId, fan_id: fanId, sana, vaqt, joy, format },
  });

  flash(req, 'ok', "E'lon yaratildi va talaba akkauntiga yuborildi");
  res.redirect(`/qayta_topshirish/ariza/${created.id}`);
}));

// 3d. GET/POST /qayta_topshirish/ogohlantirishlar — Guruh yoki alohida talabaga ogohlantirish yuborish
router.get('/qayta_topshirish/ogohlantirishlar', requireRole('nazoratchi', 'dekanat', 'admin'), ah(async (req, res) => {
  const [guruhlar, students, fanlar] = await Promise.all([
    listGuruhlarForActor(req.user, req),
    listStudentsForActor(req.user, req),
    activeFanlar(),
  ]);

  let scopeWhere = '';
  const params = [];
  if (req.user.role === 'dekanat') {
    const scope = await userScope(req.user, req);
    if (scope.fakultetId) {
      params.push(scope.fakultetId);
      scopeWhere = 'WHERE COALESCE(gg.fakultet_id, sg.fakultet_id) = $1';
    } else {
      scopeWhere = 'WHERE FALSE';
    }
  }

  const { rows: ogohlantirishlar } = await db.query(
    `SELECT o.*, f.nomi AS fan_nomi,
            su.familiya AS s_familiya, su.ism AS s_ism, si.guruh AS s_guruh,
            cu.familiya AS c_familiya, cu.ism AS c_ism
       FROM qayta_topshirish_ogohlantirishlar o
       LEFT JOIN qayta_topshirish_fanlar f ON f.id = o.fan_id
       LEFT JOIN users su ON su.id = o.student_id
       LEFT JOIN student_info si ON si.user_id = su.id
       LEFT JOIN guruhlar sg ON sg.nomi = si.guruh
       LEFT JOIN guruhlar gg ON gg.nomi = o.guruh
       LEFT JOIN users cu ON cu.id = o.created_by
      ${scopeWhere}
      ORDER BY o.created_at DESC, o.id DESC
      LIMIT 100`,
    params,
  );

  res.render('qayta_topshirish/ogohlantirishlar', {
    title: 'Guruh va talabalarga ogohlantirish',
    guruhlar,
    students,
    fanlar,
    ogohlantirishlar,
  });
}));

router.post('/qayta_topshirish/ogohlantirishlar', requireRole('nazoratchi', 'dekanat', 'admin'), ah(async (req, res) => {
  const guruh = String(req.body.guruh || '').trim() || null;
  const studentId = req.body.student_id ? Number(req.body.student_id) : null;
  const fanId = req.body.fan_id ? Number(req.body.fan_id) : null;
  const matn = String(req.body.matn || '').trim();

  if (!guruh && !studentId) {
    flash(req, 'err', 'Guruhni yoki alohida talabani tanlang');
    return res.redirect('/qayta_topshirish/ogohlantirishlar');
  }
  if (!matn || matn.length > 1000) {
    flash(req, 'err', 'Ogohlantirish matnini kiriting (maks. 1000 belgi)');
    return res.redirect('/qayta_topshirish/ogohlantirishlar');
  }
  if (studentId) {
    const stCheck = await studentAllowed(req.user, studentId, req);
    if (!stCheck.ok) {
      flash(req, 'err', stCheck.msg);
      return res.redirect('/qayta_topshirish/ogohlantirishlar');
    }
  }
  if (guruh) {
    const { rows: [g] } = await db.query('SELECT nomi, fakultet_id FROM guruhlar WHERE nomi = $1', [guruh]);
    if (!g) {
      flash(req, 'err', 'Tanlangan guruh topilmadi');
      return res.redirect('/qayta_topshirish/ogohlantirishlar');
    }
    if (req.user.role === 'dekanat') {
      const scope = await userScope(req.user, req);
      if (!scope.fakultetId || Number(g.fakultet_id) !== Number(scope.fakultetId)) {
        flash(req, 'err', 'Tanlangan guruh sizning fakultetingizga tegishli emas');
        return res.redirect('/qayta_topshirish/ogohlantirishlar');
      }
    }
  }

  const { rows: [created] } = await db.query(
    `INSERT INTO qayta_topshirish_ogohlantirishlar (guruh, student_id, fan_id, matn, created_by)
     VALUES ($1, $2, $3, $4, $5)
     RETURNING id`,
    [guruh, studentId, fanId, matn, req.user.id],
  );

  await audit({
    req,
    amal: 'qayta_topshirish.group_ogohlantirish',
    obyekt: 'qayta_topshirish_ogohlantirishlar',
    obyektId: created.id,
    yangi: { guruh, student_id: studentId, fan_id: fanId, matn },
  });

  flash(req, 'ok', 'Ogohlantirish yuborildi');
  res.redirect('/qayta_topshirish/ogohlantirishlar');
}));

// 4. GET /qayta_topshirish/ariza/:id — Ariza / E'lon tafsilotlari kartochkasi
router.get('/qayta_topshirish/ariza/:id', ah(async (req, res) => {
  const id = idParam(req.params.id);
  const ariza = await getArizaById(id);
  if (!ariza) throw notFound('Ariza topilmadi');
  if (!(await canViewAriza(req.user, ariza, req))) throw forbidden();

  const canManage = (await canManageAriza(req.user, ariza, req)) && ariza.status !== 'yakunlandi';
  const canGrade = req.user.role === 'teacher'
    && Number(ariza.teacher_id) === Number(req.user.id)
    && ariza.status === 'tasdiqlandi';
  const canCancel = req.user.role === 'student'
    && Number(ariza.student_id) === Number(req.user.id)
    && ariza.status === 'yuborildi';
  const canWarn = ['nazoratchi', 'dekanat', 'admin'].includes(req.user.role);
  const canServis = ['student_servis', 'admin', 'dekanat'].includes(req.user.role)
    && ariza.natija_holati === 'qayta_oqish';

  const teachers = canManage ? await listTeachersForActor(req.user, req) : [];
  const topshirishSanasiVal = ariza.topshirish_sanasi
    ? (ariza.topshirish_sanasi instanceof Date
      ? today(ariza.topshirish_sanasi)
      : String(ariza.topshirish_sanasi).slice(0, 10))
    : '';

  res.render('qayta_topshirish/show', {
    title: `Ariza #${ariza.id}`,
    ariza,
    topshirishSanasiVal,
    formatTurlari: FORMAT_TURLARI,
    canManage,
    canGrade,
    canCancel,
    canWarn,
    canServis,
    teachers,
    isStudent: req.user.role === 'student',
  });
}));

// 5. POST /qayta_topshirish/ariza/:id/status — Dekanat/Admin tasdiqlash (e'lon bilan) yoki rad etish
router.post('/qayta_topshirish/ariza/:id/status', requireRole('dekanat', 'admin'), ah(async (req, res) => {
  const id = idParam(req.params.id);
  const ariza = await getArizaById(id);
  if (!ariza) throw notFound('Ariza topilmadi');
  if (!(await canManageAriza(req.user, ariza, req))) throw forbidden();

  if (ariza.status === 'yakunlandi') {
    flash(req, 'err', 'Yakunlangan ariza holatini o\'zgartirib bo\'lmaydi');
    return res.redirect(`/qayta_topshirish/ariza/${id}`);
  }

  const newStatus = String(req.body.status || '').trim();
  const dekanatIzoh = String(req.body.dekanat_izoh || '').trim() || null;
  const teacherIdRaw = req.body.teacher_id ? Number(req.body.teacher_id) : null;
  const sana = String(req.body.topshirish_sanasi || '').trim() || null;
  const vaqt = String(req.body.topshirish_vaqti || '').trim() || null;
  const joy = String(req.body.topshirish_joyi || '').trim() || null;
  const formatRaw = String(req.body.topshirish_formati || '').trim() || null;

  if (!['tasdiqlandi', 'rad_etildi'].includes(newStatus)) {
    flash(req, 'err', 'Noto\'g\'ri holat tanlandi');
    return res.redirect(`/qayta_topshirish/ariza/${id}`);
  }

  if (dekanatIzoh && dekanatIzoh.length > 2000) {
    flash(req, 'err', 'Izoh 2000 belgidan oshmasligi kerak');
    return res.redirect(`/qayta_topshirish/ariza/${id}`);
  }

  let teacherId = null;
  let topshirishSanasi = null;
  let topshirishVaqti = null;
  let topshirishJoyi = null;
  let topshirishFormati = null;
  let elonYaratildi = false;

  if (newStatus === 'tasdiqlandi') {
    if (!Number.isSafeInteger(teacherIdRaw) || teacherIdRaw <= 0) {
      flash(req, 'err', 'Tasdiqlash uchun qabul qiluvchi o\'qituvchini tanlang');
      return res.redirect(`/qayta_topshirish/ariza/${id}`);
    }
    const { rows: [t] } = await db.query(
      "SELECT id FROM users WHERE id = $1 AND role = 'teacher' AND status = TRUE",
      [teacherIdRaw],
    );
    if (!t) {
      flash(req, 'err', 'Tanlangan o\'qituvchi topilmadi yoki faol emas');
      return res.redirect(`/qayta_topshirish/ariza/${id}`);
    }
    if (!isAdmin(req.user)) {
      const scope = await userScope(req.user, req);
      const { rows: [inScope] } = scope.bolimIds.length
        ? await db.query(
          'SELECT 1 FROM xodim_bolim WHERE user_id = $1 AND bolim_id = ANY($2::bigint[]) LIMIT 1',
          [teacherIdRaw, scope.bolimIds],
        )
        : { rows: [] };
      if (!inScope) {
        flash(req, 'err', 'Tanlangan o\'qituvchi sizning fakultetingizga tegishli emas');
        return res.redirect(`/qayta_topshirish/ariza/${id}`);
      }
    }
    if (!sana || !isYmd(sana)) {
      flash(req, 'err', 'Qayta topshirish sanasini to\'g\'ri kiriting');
      return res.redirect(`/qayta_topshirish/ariza/${id}`);
    }
    if (formatRaw && !FORMAT_KODLAR.has(formatRaw)) {
      flash(req, 'err', 'Noto\'g\'ri format tanlandi');
      return res.redirect(`/qayta_topshirish/ariza/${id}`);
    }
    teacherId = teacherIdRaw;
    topshirishSanasi = sana;
    topshirishVaqti = vaqt;
    topshirishJoyi = joy;
    topshirishFormati = formatRaw;
    elonYaratildi = true;
  } else if (!dekanatIzoh) {
    flash(req, 'err', 'Rad etish sababini ko\'rsatish majburiy');
    return res.redirect(`/qayta_topshirish/ariza/${id}`);
  }

  await db.query(
    `UPDATE qayta_topshirish_arizalar
        SET status = $1,
            teacher_id = $2,
            topshirish_sanasi = $3,
            topshirish_vaqti = $4,
            topshirish_joyi = $5,
            topshirish_formati = $6,
            elon_yaratildi = $7,
            dekanat_izoh = $8,
            updated_at = NOW()
      WHERE id = $9`,
    [newStatus, teacherId, topshirishSanasi, topshirishVaqti, topshirishJoyi, topshirishFormati, elonYaratildi, dekanatIzoh, id],
  );

  await audit({
    req,
    amal: 'qayta_topshirish.status_update',
    obyekt: 'qayta_topshirish_arizalar',
    obyektId: id,
    eski: { status: ariza.status, teacher_id: ariza.teacher_id, topshirish_sanasi: ariza.topshirish_sanasi },
    yangi: { status: newStatus, teacher_id: teacherId, topshirish_sanasi: topshirishSanasi, vaqt: topshirishVaqti, joy: topshirishJoyi, format: topshirishFormati },
  });

  flash(req, 'ok', newStatus === 'tasdiqlandi' ? "Ariza tasdiqlandi va e'lon chiqarildi" : 'Ariza rad etildi');
  res.redirect(`/qayta_topshirish/ariza/${id}`);
}));

// 6. POST /qayta_topshirish/ariza/:id/baho — O'qituvchi baho va xulosa kiritishi (60↑ o'tdi / <60 qayta o'qish)
router.post('/qayta_topshirish/ariza/:id/baho', requireRole('teacher'), ah(async (req, res) => {
  const id = idParam(req.params.id);
  const ariza = await getArizaById(id);
  if (!ariza) throw notFound('Ariza topilmadi');

  if (Number(ariza.teacher_id) !== Number(req.user.id)) throw forbidden();
  if (ariza.status !== 'tasdiqlandi') {
    flash(req, 'err', 'Faqat tasdiqlangan arizaga baho qo\'yish mumkin');
    return res.redirect(`/qayta_topshirish/ariza/${id}`);
  }

  const bahoRaw = String(req.body.baho || '').trim().replace(',', '.');
  const baho = Number(bahoRaw);
  const xulosa = String(req.body.oqituvchi_xulosasi || '').trim() || null;

  if (!bahoRaw || !Number.isFinite(baho) || baho < 0 || baho > 100) {
    flash(req, 'err', 'Ball 0 dan 100 gacha bo\'lgan son bo\'lishi kerak');
    return res.redirect(`/qayta_topshirish/ariza/${id}`);
  }
  if (xulosa && xulosa.length > 2000) {
    flash(req, 'err', 'Xulosa 2000 belgidan oshmasligi kerak');
    return res.redirect(`/qayta_topshirish/ariza/${id}`);
  }

  const roundedBaho = Math.round(baho * 100) / 100;
  const natijaHolati = roundedBaho >= 60 ? 'otdi' : 'qayta_oqish';

  await db.query(
    `UPDATE qayta_topshirish_arizalar
        SET baho = $1,
            natija_holati = $2,
            oqituvchi_xulosasi = $3,
            status = 'yakunlandi',
            updated_at = NOW()
      WHERE id = $4`,
    [roundedBaho, natijaHolati, xulosa, id],
  );

  await db.query(
    `UPDATE qayta_topshirish_qarzdorlik
        SET holat = $1, updated_at = NOW()
      WHERE student_id = $2 AND fan_id = $3`,
    [natijaHolati, ariza.student_id, ariza.fan_id],
  );

  await audit({
    req,
    amal: 'qayta_topshirish.status_update',
    obyekt: 'qayta_topshirish_arizalar',
    obyektId: id,
    eski: { status: ariza.status, baho: ariza.baho },
    yangi: { status: 'yakunlandi', baho: roundedBaho, natija_holati: natijaHolati, oqituvchi_xulosasi: xulosa },
  });

  flash(req, 'ok', natijaHolati === 'otdi'
    ? "Natija saqlandi: Talaba 60+ ball bilan o'tdi"
    : "Natija saqlandi: 60 dan past — Qayta o'qishga (Student servis) yuborildi");
  res.redirect(`/qayta_topshirish/ariza/${id}`);
}));

// 6a. POST /qayta_topshirish/ariza/:id/ogohlantirish — Nazoratchi ogohlantirish yuborishi
router.post('/qayta_topshirish/ariza/:id/ogohlantirish', requireRole('nazoratchi', 'dekanat', 'admin'), ah(async (req, res) => {
  const id = idParam(req.params.id);
  const ariza = await getArizaById(id);
  if (!ariza) throw notFound('Ariza topilmadi');
  if (req.user.role === 'dekanat' && !(await canManageAriza(req.user, ariza, req))) throw forbidden();

  const matn = String(req.body.ogohlantirish_matni || '').trim();
  if (!matn || matn.length > 1000) {
    flash(req, 'err', 'Ogohlantirish matnini kiriting (maks. 1000 belgi)');
    return res.redirect(`/qayta_topshirish/ariza/${id}`);
  }

  await db.query(
    `UPDATE qayta_topshirish_arizalar
        SET ogohlantirish_matni = $1,
            ogohlantirish_vaqti = NOW(),
            ogohlantirish_kimdan = $2,
            updated_at = NOW()
      WHERE id = $3`,
    [matn, req.user.id, id],
  );

  await audit({
    req,
    amal: 'qayta_topshirish.ogohlantirish',
    obyekt: 'qayta_topshirish_arizalar',
    obyektId: id,
    yangi: { ogohlantirish_matni: matn },
  });

  flash(req, 'ok', 'Ogohlantirish saqlandi va talabaga ko\'rsatildi');
  res.redirect(`/qayta_topshirish/ariza/${id}`);
}));

// 6c. POST /qayta_topshirish/ariza/:id/servis — Student servis (Qayta o'qish, to'lov, dostup ochish)
router.post('/qayta_topshirish/ariza/:id/servis', requireRole('student_servis', 'admin', 'dekanat'), ah(async (req, res) => {
  const id = idParam(req.params.id);
  const ariza = await getArizaById(id);
  if (!ariza) throw notFound('Ariza topilmadi');
  if (req.user.role === 'dekanat' && !(await canManageAriza(req.user, ariza, req))) throw forbidden();

  if (ariza.natija_holati !== 'qayta_oqish') {
    flash(req, 'err', "Faqat 60 dan past ball olgan (Qayta o'qish) arizalar uchun Student servis amali bajariladi");
    return res.redirect(`/qayta_topshirish/ariza/${id}`);
  }

  const tolovHolati = req.body.tolov_holati === 'tolangan' ? 'tolangan' : 'tolanmagan';
  const summaRaw = String(req.body.tolov_summasi || '').trim();
  const tolovSummasi = summaRaw ? Number(summaRaw) : null;
  const dostupOchish = req.body.dostup_ochilgan === '1' || req.body.dostup_ochilgan === 'true' || req.body.dostup_ochilgan === 'on';
  const servisIzoh = String(req.body.student_servis_izoh || '').trim() || null;

  if (tolovSummasi !== null && (!Number.isFinite(tolovSummasi) || tolovSummasi < 0)) {
    flash(req, 'err', "To'lov summasini to'g'ri kiriting");
    return res.redirect(`/qayta_topshirish/ariza/${id}`);
  }
  if (dostupOchish && tolovHolati !== 'tolangan') {
    flash(req, 'err', "Dostup ochish uchun avval to'lov holatini 'To'langan' qilib tasdiqlang");
    return res.redirect(`/qayta_topshirish/ariza/${id}`);
  }

  await db.query(
    `UPDATE qayta_topshirish_arizalar
        SET tolov_holati = $1,
            tolov_summasi = $2,
            dostup_ochilgan = $3,
            dostup_ochilgan_vaqt = CASE WHEN $3 THEN COALESCE(dostup_ochilgan_vaqt, NOW()) ELSE NULL END,
            student_servis_izoh = $4,
            updated_at = NOW()
      WHERE id = $5`,
    [tolovHolati, tolovSummasi, dostupOchish, servisIzoh, id],
  );

  await audit({
    req,
    amal: 'qayta_topshirish.student_servis',
    obyekt: 'qayta_topshirish_arizalar',
    obyektId: id,
    yangi: { tolov_holati: tolovHolati, tolov_summasi: tolovSummasi, dostup_ochilgan: dostupOchish },
  });

  flash(req, 'ok', dostupOchish
    ? "To'lov tasdiqlandi va Qayta o'qish uchun dostup ochildi"
    : "Student servis ma'lumotlari saqlandi");
  res.redirect(`/qayta_topshirish/ariza/${id}`);
}));

// 6b. POST /qayta_topshirish/ariza/:id/bekor — Talaba hali ko'rilmagan arizasini bekor qiladi
router.post('/qayta_topshirish/ariza/:id/bekor', requireRole('student'), ah(async (req, res) => {
  const id = idParam(req.params.id);
  const ariza = await getArizaById(id);
  if (!ariza) throw notFound('Ariza topilmadi');
  if (Number(ariza.student_id) !== Number(req.user.id)) throw forbidden();

  if (ariza.status !== 'yuborildi') {
    flash(req, 'err', 'Faqat ko\'rib chiqilmagan (yuborildi) arizani bekor qilish mumkin');
    return res.redirect(`/qayta_topshirish/ariza/${id}`);
  }

  await db.query('DELETE FROM qayta_topshirish_arizalar WHERE id = $1', [id]);

  await audit({
    req,
    amal: 'qayta_topshirish.cancel',
    obyekt: 'qayta_topshirish_arizalar',
    obyektId: id,
    eski: { fan_id: ariza.fan_id, sabab_turi: ariza.sabab_turi, status: ariza.status },
  });

  flash(req, 'ok', 'Ariza bekor qilindi');
  res.redirect('/qayta_topshirish');
}));

// 7. GET /qayta_topshirish/fanlar — Fanlar ma'lumotnomasi
router.get('/qayta_topshirish/fanlar', requireRole('admin', 'dekanat'), ah(async (req, res) => {
  const bolimlar = await opts.managedBolimlar(req.user, req);
  const ids = bolimlar.map((b) => b.id);
  const { rows: fanlar } = ids.length
    ? await db.query(
      `SELECT f.*, b.nomi AS bolim_nomi,
              (SELECT count(*)::int FROM qayta_topshirish_arizalar a WHERE a.fan_id = f.id) AS arizalar_soni
         FROM qayta_topshirish_fanlar f
         JOIN bolimlar b ON b.id = f.bolim_id
        WHERE f.bolim_id = ANY($1::bigint[])
        ORDER BY f.semestr, f.nomi`,
      [ids],
    )
    : { rows: [] };

  res.render('qayta_topshirish/fanlar', {
    title: 'Qayta topshirish fanlari',
    fanlar,
    bolimlar,
    form: { kredit: 3, semestr: 1, status: 'faol' },
  });
}));

// 8. POST /qayta_topshirish/fanlar — Yangi fan qo'shish
router.post('/qayta_topshirish/fanlar', requireRole('admin', 'dekanat'), ah(async (req, res) => {
  const d = {
    bolim_id: Number(req.body.bolim_id),
    nomi: String(req.body.nomi || '').trim(),
    semestr: Number(req.body.semestr),
    kredit: Number(req.body.kredit || 3),
    status: req.body.status === 'nofaol' ? 'nofaol' : 'faol',
  };

  const errors = {};
  if (!Number.isSafeInteger(d.bolim_id) || d.bolim_id <= 0) errors.bolim_id = 'Kafedra / bo\'limni tanlang';
  if (!d.nomi) errors.nomi = 'Fan nomini kiriting';
  else if (d.nomi.length > 200) errors.nomi = 'Fan nomi juda uzun (maks. 200 belgi)';
  if (!Number.isSafeInteger(d.semestr) || d.semestr < 1 || d.semestr > 12) {
    errors.semestr = 'Semestr 1 dan 12 gacha bo\'lishi kerak';
  }
  if (!Number.isSafeInteger(d.kredit) || d.kredit < 1 || d.kredit > 30) {
    errors.kredit = 'Kredit 1 dan 30 gacha bo\'lishi kerak';
  }

  if (Object.keys(errors).length) {
    const bolimlar = await opts.managedBolimlar(req.user, req);
    const ids = bolimlar.map((b) => b.id);
    const { rows: fanlar } = ids.length
      ? await db.query(
        `SELECT f.*, b.nomi AS bolim_nomi,
                (SELECT count(*)::int FROM qayta_topshirish_arizalar a WHERE a.fan_id = f.id) AS arizalar_soni
           FROM qayta_topshirish_fanlar f
           JOIN bolimlar b ON b.id = f.bolim_id
          WHERE f.bolim_id = ANY($1::bigint[])
          ORDER BY f.semestr, f.nomi`,
        [ids],
      )
      : { rows: [] };
    return res.status(400).render('qayta_topshirish/fanlar', {
      title: 'Qayta topshirish fanlari',
      fanlar,
      bolimlar,
      form: d,
      errors,
    });
  }

  if (!(await canUseBolim(req.user, d.bolim_id, req))) throw forbidden();

  const { rows: [created] } = await db.query(
    `INSERT INTO qayta_topshirish_fanlar (bolim_id, nomi, semestr, kredit, status)
     VALUES ($1, $2, $3, $4, $5)
     RETURNING id`,
    [d.bolim_id, d.nomi, d.semestr, d.kredit, d.status],
  );

  await audit({
    req,
    amal: 'qayta_topshirish.fan_create',
    obyekt: 'qayta_topshirish_fanlar',
    obyektId: created.id,
    yangi: d,
  });

  flash(req, 'ok', 'Yangi fan muvaffaqiyatli qo\'shildi');
  res.redirect('/qayta_topshirish/fanlar');
}));

// 9. POST /qayta_topshirish/fanlar/:id/toggle — Fan holatini almashtirish (faol <-> nofaol)
router.post('/qayta_topshirish/fanlar/:id/toggle', requireRole('admin', 'dekanat'), ah(async (req, res) => {
  const id = idParam(req.params.id);
  const { rows: [fan] } = await db.query('SELECT * FROM qayta_topshirish_fanlar WHERE id = $1', [id]);
  if (!fan) throw notFound('Fan topilmadi');
  if (!(await canUseBolim(req.user, fan.bolim_id, req))) throw forbidden();

  const nextStatus = fan.status === 'faol' ? 'nofaol' : 'faol';
  await db.query('UPDATE qayta_topshirish_fanlar SET status = $1 WHERE id = $2', [nextStatus, id]);

  await audit({
    req,
    amal: 'qayta_topshirish.fan_toggle',
    obyekt: 'qayta_topshirish_fanlar',
    obyektId: id,
    eski: { status: fan.status },
    yangi: { status: nextStatus },
  });

  flash(req, 'ok', nextStatus === 'faol' ? 'Fan faollashtirildi' : 'Fan nofaol qilindi');
  res.redirect('/qayta_topshirish/fanlar');
}));

// 3e. POST /qayta_topshirish/ogohlantirishlar/:id/oqildi — Talaba ogohlantirishni o'qilgan deb belgilashi
router.post('/qayta_topshirish/ogohlantirishlar/:id/oqildi', requireRole('student'), ah(async (req, res) => {
  const id = idParam(req.params.id);
  const { rows: [o] } = await db.query(
    `SELECT o.id
       FROM qayta_topshirish_ogohlantirishlar o
       LEFT JOIN student_info si ON si.user_id = $2
      WHERE o.id = $1 AND (o.student_id = $2 OR (o.guruh IS NOT NULL AND o.guruh = si.guruh))`,
    [id, req.user.id],
  );
  if (!o) throw notFound('Ogohlantirish topilmadi');
  await db.query(
    'INSERT INTO qayta_topshirish_ogoh_oqildi (ogoh_id, student_id) VALUES ($1, $2) ON CONFLICT DO NOTHING',
    [id, req.user.id],
  );
  res.redirect('/qayta_topshirish');
}));

const nav = [
  {
    href: '/qayta_topshirish',
    label: 'Qayta topshirish',
    roles: ['student', 'dekanat', 'admin', 'teacher', 'nazoratchi', 'student_servis'],
  },
];

async function badgeCount(req) {
  const u = req.user;
  if (!u) return 0;
  if (u.role === 'student') {
    const { rows: [r] } = await db.query(
      `SELECT (
         (SELECT count(*)::int FROM qayta_topshirish_ogohlantirishlar o
            LEFT JOIN student_info si ON si.user_id = $1
            LEFT JOIN qayta_topshirish_ogoh_oqildi oo ON oo.ogoh_id = o.id AND oo.student_id = $1
           WHERE (o.student_id = $1 OR (o.guruh IS NOT NULL AND o.guruh = si.guruh))
             AND oo.ogoh_id IS NULL)
         + (SELECT count(*)::int FROM qayta_topshirish_arizalar WHERE student_id = $1 AND status = 'tasdiqlandi')
         + (SELECT count(*)::int FROM qayta_topshirish_qarzdorlik WHERE student_id = $1 AND holat = 'ochiq')
       ) AS n`,
      [u.id],
    );
    return r ? r.n : 0;
  }
  if (u.role === 'admin') {
    const { rows: [r] } = await db.query("SELECT count(*)::int AS n FROM qayta_topshirish_arizalar WHERE status = 'yuborildi'");
    return r ? r.n : 0;
  }
  if (u.role === 'dekanat') {
    const scope = await userScope(u, req);
    if (!scope.fakultetId) return 0;
    const { rows: [r] } = await db.query(
      `SELECT count(*)::int AS n
         FROM qayta_topshirish_arizalar a
         JOIN student_info si ON si.user_id = a.student_id
         JOIN guruhlar g ON g.nomi = si.guruh
        WHERE a.status = 'yuborildi' AND g.fakultet_id = $1`,
      [scope.fakultetId],
    );
    return r ? r.n : 0;
  }
  if (u.role === 'teacher') {
    const { rows: [r] } = await db.query(
      "SELECT count(*)::int AS n FROM qayta_topshirish_arizalar WHERE teacher_id = $1 AND status = 'tasdiqlandi'",
      [u.id],
    );
    return r ? r.n : 0;
  }
  if (u.role === 'student_servis') {
    const { rows: [r] } = await db.query(
      "SELECT count(*)::int AS n FROM qayta_topshirish_arizalar WHERE natija_holati = 'qayta_oqish' AND dostup_ochilgan = FALSE",
    );
    return r ? r.n : 0;
  }
  if (u.role === 'nazoratchi') {
    const { rows: [r] } = await db.query(
      "SELECT count(*)::int AS n FROM qayta_topshirish_arizalar WHERE status = 'tasdiqlandi' AND ogohlantirish_matni IS NULL",
    );
    return r ? r.n : 0;
  }
  return 0;
}

module.exports = {
  name: 'qayta_topshirish',
  title: 'Qayta topshirish',
  router,
  nav,
  badgeCount,
};
