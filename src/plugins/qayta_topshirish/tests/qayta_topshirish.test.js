// Qayta topshirish plagini integratsion va xavfsizlik testlari
const { test, before, after } = require('node:test');
const assert = require('node:assert/strict');
const { pool, createApp, resetDb, login, userId } = require('../../../../tests/helpers');

let app;
before(async () => {
  await resetDb();
  app = createApp();
});
after(() => pool.end());

test('To\'liq jarayon: dekanat fan qo\'shadi -> talaba ariza beradi -> dekanat tasdiqlaydi -> o\'qituvchi baholaydi', async () => {
  const dekan = await login(app, 'dekan_at');
  const talaba1 = await login(app, 'talaba1');
  const talaba2 = await login(app, 'talaba2');
  const dekanIq = await login(app, 'dekan_iq');
  const teacher = await login(app, 'karimova');

  const { rows: [kaf] } = await pool.query("SELECT id FROM bolimlar WHERE nomi = 'Dasturiy injiniring kafedrasi'");
  assert.ok(kaf, 'AT kafedrasi topilmadi');

  // 1. Dekanat yangi fan qo'shadi
  let r = await dekan.get('/qayta_topshirish/fanlar');
  assert.equal(r.status, 200);

  r = await dekan.form('/qayta_topshirish/fanlar', {
    bolim_id: kaf.id,
    nomi: 'Web dasturlash',
    semestr: 5,
    kredit: 4,
    status: 'faol',
  });
  assert.equal(r.status, 302);
  assert.equal(r.headers.location, '/qayta_topshirish/fanlar');

  const { rows: [fan] } = await pool.query("SELECT * FROM qayta_topshirish_fanlar WHERE nomi = 'Web dasturlash'");
  assert.ok(fan);

  // 2. Talaba ariza yuboradi
  r = await talaba1.get('/qayta_topshirish/ariza-berish');
  assert.equal(r.status, 200);
  assert.match(r.text, /Web dasturlash/);

  r = await talaba1.form('/qayta_topshirish/ariza-berish', {
    fan_id: fan.id,
    sabab_turi: 'qarzdorlik',
    izoh: 'Yakuniy nazoratdan qayta topshirish',
  });
  assert.equal(r.status, 302);
  const arizaId = Number(r.headers.location.split('/').pop());
  assert.ok(arizaId > 0);

  // 3. Izolyatsiya: boshqa talaba va boshqa fakultet dekanati ko'ra olmaydi
  assert.equal((await talaba2.get(`/qayta_topshirish/ariza/${arizaId}`)).status, 403);
  assert.equal((await dekanIq.get(`/qayta_topshirish/ariza/${arizaId}`)).status, 403);
  assert.equal((await teacher.get(`/qayta_topshirish/ariza/${arizaId}`)).status, 403);

  // 4. Dekanat (AT) arizani ko'radi va tasdiqlaydi
  r = await dekan.get(`/qayta_topshirish/ariza/${arizaId}`);
  assert.equal(r.status, 200);

  const teacherId = await userId('karimova');
  r = await dekan.form(`/qayta_topshirish/ariza/${arizaId}/status`, {
    status: 'tasdiqlandi',
    teacher_id: teacherId,
    topshirish_sanasi: '2026-12-15',
    dekanat_izoh: '312-xonada soat 10:00 da',
  });
  assert.equal(r.status, 302);

  // 5. O'qituvchi endi arizani ko'radi va baho qo'yadi
  r = await teacher.get('/qayta_topshirish');
  assert.equal(r.status, 200);
  assert.match(r.text, /Web dasturlash/);

  r = await teacher.form(`/qayta_topshirish/ariza/${arizaId}/baho`, {
    baho: '88.5',
    oqituvchi_xulosasi: 'Yaxshi tayyorgarlik',
  });
  assert.equal(r.status, 302);

  const { rows: [updated] } = await pool.query('SELECT * FROM qayta_topshirish_arizalar WHERE id = $1', [arizaId]);
  assert.equal(updated.status, 'yakunlandi');
  assert.equal(Number(updated.baho), 88.5);
  assert.equal(updated.oqituvchi_xulosasi, 'Yaxshi tayyorgarlik');

  // 6. Audit jurnali yozilganini tekshirish
  const { rows: logs } = await pool.query(
    "SELECT amal FROM audit_log WHERE obyekt = 'qayta_topshirish_arizalar' AND obyekt_id = $1",
    [arizaId],
  );
  assert.ok(logs.some((l) => l.amal === 'qayta_topshirish.create'));
  assert.ok(logs.some((l) => l.amal === 'qayta_topshirish.status_update'));
});

test('RBAC va noto\'g\'ri ID himoyasi', async () => {
  const talaba1 = await login(app, 'talaba1');
  const teacher = await login(app, 'karimova');

  assert.equal((await talaba1.get('/qayta_topshirish/fanlar')).status, 403);
  assert.equal((await teacher.get('/qayta_topshirish/ariza-berish')).status, 403);
  assert.equal((await talaba1.get('/qayta_topshirish/ariza/abc')).status, 404);
  assert.equal((await talaba1.get('/qayta_topshirish/ariza/999999')).status, 404);
});

test('Doskadagi jarayon: 60↓ qarzdorlik -> E\'lon -> <60 Qayta o\'qish -> Nazoratchi -> Student servis', async () => {
  const dekan = await login(app, 'dekan_at');
  const teacher = await login(app, 'karimova');
  const admin = await login(app, 'admin');
  const talaba1Id = await userId('talaba1');
  const teacherId = await userId('karimova');
  const { rows: [fan] } = await pool.query("SELECT id FROM qayta_topshirish_fanlar WHERE status = 'faol' LIMIT 1");
  assert.ok(fan);

  // 1. 60 dan past fan biriktirish
  let r = await dekan.form('/qayta_topshirish/qarzdorlik', {
    student_id: talaba1Id,
    fan_id: fan.id,
    joriy_baho: '45',
    izoh: 'Yakuniy 60 dan past',
  });
  assert.equal(r.status, 302);

  // 2. Dekanat E'lon yaratadi (sana, soat, qayerda, format)
  r = await dekan.form('/qayta_topshirish/elon', {
    student_id: talaba1Id,
    fan_id: fan.id,
    teacher_id: teacherId,
    topshirish_sanasi: '2026-12-20',
    topshirish_vaqti: '14:00',
    topshirish_joyi: '204-xona',
    topshirish_formati: 'offline',
  });
  assert.equal(r.status, 302);
  const elonId = Number(r.headers.location.split('/').pop());

  // 3. O'qituvchi < 60 baho qo'yadi -> qayta_oqish ga o'tadi
  r = await teacher.form(`/qayta_topshirish/ariza/${elonId}/baho`, {
    baho: '42',
    oqituvchi_xulosasi: 'Qayta o\'qishga',
  });
  assert.equal(r.status, 302);

  // 4. Nazoratchi (yoki admin/dekanat) ogohlantirish yuboradi
  r = await admin.form(`/qayta_topshirish/ariza/${elonId}/ogohlantirish`, {
    ogohlantirish_matni: 'Kechikmasdan keling',
  });
  assert.equal(r.status, 302);

  // 5. Student servis: to'lov va dostup ochish
  r = await admin.form(`/qayta_topshirish/ariza/${elonId}/servis`, {
    tolov_holati: 'tolangan',
    tolov_summasi: '500000',
    dostup_ochilgan: '1',
    student_servis_izoh: 'Dostup ochildi',
  });
  assert.equal(r.status, 302);

  const { rows: [row] } = await pool.query('SELECT * FROM qayta_topshirish_arizalar WHERE id = $1', [elonId]);
  assert.equal(row.natija_holati, 'qayta_oqish');
  assert.equal(row.tolov_holati, 'tolangan');
  assert.equal(row.dostup_ochilgan, true);
  assert.equal(row.ogohlantirish_matni, 'Kechikmasdan keling');

  // 6. Guruhga va alohida o'quvchiga alohida ogohlantirish yuborish
  r = await dekan.form('/qayta_topshirish/ogohlantirishlar', {
    guruh: 'AT-21-01',
    matn: 'AT-21-01 guruhi uchun ertaga 10:00 da qayta topshirish',
  });
  assert.equal(r.status, 302);

  r = await dekan.form('/qayta_topshirish/ogohlantirishlar', {
    student_id: talaba1Id,
    matn: 'Shaxsiy ogohlantirish: guvohnoma olib keling',
  });
  assert.equal(r.status, 302);

  const talaba1 = await login(app, 'talaba1');
  r = await talaba1.get('/qayta_topshirish');
  assert.equal(r.status, 200);
  assert.match(r.text, /AT-21-01 guruhi uchun ertaga/);
  assert.match(r.text, /Shaxsiy ogohlantirish/);
  assert.match(r.text, /class="nav-badge"/);

  // 7. Tanlangan bir nechta talaba (student_ids) uchun e'lon yaratish
  const talaba2Id = await userId('talaba2');
  r = await dekan.form('/qayta_topshirish/elon', {
    student_ids: [talaba1Id, talaba2Id],
    fan_id: fan.id,
    teacher_id: teacherId,
    topshirish_sanasi: '2026-12-22',
    topshirish_vaqti: '15:00',
    topshirish_joyi: '305-xona',
    topshirish_formati: 'test',
  });
  assert.equal(r.status, 302);
  assert.equal(r.headers.location, '/qayta_topshirish');
});
