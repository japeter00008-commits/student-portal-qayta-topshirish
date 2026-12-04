// Plagin: Universitetda fanlardan qayta topshirish uchun ariza topshirish tizimi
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
const SABAB_KODLAR = new Set(SABAB_TURLARI.map((s) => s.kod));
const STATUS_KODLAR = new Set(['yuborildi', 'tasdiqlandi', 'rad_etildi', 'yakunlandi']);

async function getArizaById(id) {
  const { rows: [a] } = await db.query(
    `SELECT a.*,
            f.nomi AS fan_nomi, f.semestr, f.kredit, f.bolim_id AS fan_bolim_id,
            b.nomi AS kafedra_nomi,
            su.ism AS s_ism, su.familiya AS s_familiya, su.ochestva AS s_ochestva, su.phone AS s_phone,
            si.guruh AS s_guruh, si.kurs AS s_kurs, g.fakultet_id AS s_fakultet_id,
            tu.ism AS t_ism, tu.familiya AS t_familiya, tu.ochestva AS t_ochestva
       FROM qayta_topshirish_arizalar a
       JOIN qayta_topshirish_fanlar f ON f.id = a.fan_id
       JOIN bolimlar b ON b.id = f.bolim_id
       JOIN users su ON su.id = a.student_id
       LEFT JOIN student_info si ON si.user_id = su.id
       LEFT JOIN guruhlar g ON g.nomi = si.guruh
       LEFT JOIN users tu ON tu.id = a.teacher_id
      WHERE a.id = $1`,
    [id],
  );
  return a || null;
}

async function canViewAriza(actor, ariza, req) {
  if (isAdmin(actor)) return true;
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

// 1. GET /qayta_topshirish — Asosiy ro'yxat (rolga qarab filtrlanadi)
router.get('/qayta_topshirish', ah(async (req, res) => {
  const role = req.user.role;
  const status = STATUS_KODLAR.has(req.query.status) ? req.query.status : '';
  const sabab = SABAB_KODLAR.has(req.query.sabab) ? req.query.sabab : '';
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
        status,
        sabab,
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
      });
    }
    where.push(`g.fakultet_id = ${addParam(scope.fakultetId)}`);
  } else if (role === 'teacher') {
    where.push(`a.teacher_id = ${addParam(req.user.id)}`);
    where.push("a.status IN ('tasdiqlandi', 'yakunlandi')");
  } else if (role !== 'admin') {
    where.push('FALSE');
  }

  if (status) where.push(`a.status = ${addParam(status)}`);
  if (sabab) where.push(`a.sabab_turi = ${addParam(sabab)}`);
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

  res.render('qayta_topshirish/index', {
    title: 'Qayta topshirish arizalari',
    arizalar,
    status,
    sabab,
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
  });
}));

// 2. GET /qayta_topshirish/ariza-berish — Talaba ariza to'ldirish formasi
router.get('/qayta_topshirish/ariza-berish', requireRole('student'), ah(async (req, res) => {
  const fanlar = await activeFanlar();
  res.render('qayta_topshirish/form', {
    title: 'Qayta topshirishga ariza berish',
    fanlar,
    sababTurlari: SABAB_TURLARI,
    form: {},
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

// 4. GET /qayta_topshirish/ariza/:id — Ariza tafsilotlari kartochkasi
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
    canManage,
    canGrade,
    canCancel,
    teachers,
    isStudent: req.user.role === 'student',
  });
}));

// 5. POST /qayta_topshirish/ariza/:id/status — Dekanat/Admin tasdiqlash yoki rad etish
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
    teacherId = teacherIdRaw;
    topshirishSanasi = sana;
  } else if (!dekanatIzoh) {
    flash(req, 'err', 'Rad etish sababini ko\'rsatish majburiy');
    return res.redirect(`/qayta_topshirish/ariza/${id}`);
  }

  await db.query(
    `UPDATE qayta_topshirish_arizalar
        SET status = $1,
            teacher_id = $2,
            topshirish_sanasi = $3,
            dekanat_izoh = $4,
            updated_at = NOW()
      WHERE id = $5`,
    [newStatus, teacherId, topshirishSanasi, dekanatIzoh, id],
  );

  await audit({
    req,
    amal: 'qayta_topshirish.status_update',
    obyekt: 'qayta_topshirish_arizalar',
    obyektId: id,
    eski: {
      status: ariza.status,
      teacher_id: ariza.teacher_id,
      topshirish_sanasi: ariza.topshirish_sanasi,
      dekanat_izoh: ariza.dekanat_izoh,
    },
    yangi: {
      status: newStatus,
      teacher_id: teacherId,
      topshirish_sanasi: topshirishSanasi,
      dekanat_izoh: dekanatIzoh,
    },
  });

  flash(req, 'ok', newStatus === 'tasdiqlandi' ? 'Ariza tasdiqlandi' : 'Ariza rad etildi');
  res.redirect(`/qayta_topshirish/ariza/${id}`);
}));

// 6. POST /qayta_topshirish/ariza/:id/baho — O'qituvchi baho va xulosa kiritishi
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

  await db.query(
    `UPDATE qayta_topshirish_arizalar
        SET baho = $1,
            oqituvchi_xulosasi = $2,
            status = 'yakunlandi',
            updated_at = NOW()
      WHERE id = $3`,
    [roundedBaho, xulosa, id],
  );

  await audit({
    req,
    amal: 'qayta_topshirish.status_update',
    obyekt: 'qayta_topshirish_arizalar',
    obyektId: id,
    eski: { status: ariza.status, baho: ariza.baho },
    yangi: { status: 'yakunlandi', baho: roundedBaho, oqituvchi_xulosasi: xulosa },
  });

  flash(req, 'ok', 'Qayta topshirish natijasi saqlandi va ariza yakunlandi');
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

const nav = [
  {
    href: '/qayta_topshirish',
    label: 'Qayta topshirish',
    roles: ['student', 'dekanat', 'admin', 'teacher'],
  },
];

module.exports = {
  name: 'qayta_topshirish',
  title: 'Qayta topshirish',
  router,
  nav,
};
