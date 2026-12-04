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
