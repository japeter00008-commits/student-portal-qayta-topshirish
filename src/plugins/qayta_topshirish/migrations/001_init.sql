-- Qayta topshirish (retake) moduli jadvallari va indekslari
-- Plagin qoidasi: jadvallar qayta_topshirish_ prefiksi bilan boshlanadi
-- va asosiy jadvallar (users, bolimlar, guruhlar) bilan faqat REFERENCES orqali bog'lanadi.

CREATE TABLE IF NOT EXISTS qayta_topshirish_fanlar (
  id        SERIAL PRIMARY KEY,
  bolim_id  INT NOT NULL REFERENCES bolimlar(id) ON DELETE RESTRICT,
  nomi      VARCHAR(200) NOT NULL,
  semestr   INT NOT NULL CHECK (semestr BETWEEN 1 AND 12),
  kredit    INT NOT NULL DEFAULT 3 CHECK (kredit BETWEEN 1 AND 30),
  status    VARCHAR(20) NOT NULL DEFAULT 'faol'
            CHECK (status IN ('faol', 'nofaol'))
);

CREATE TABLE IF NOT EXISTS qayta_topshirish_arizalar (
  id                  SERIAL PRIMARY KEY,
  student_id          INT NOT NULL REFERENCES users(id) ON DELETE RESTRICT,
  fan_id              INT NOT NULL REFERENCES qayta_topshirish_fanlar(id) ON DELETE RESTRICT,
  teacher_id          INT REFERENCES users(id) ON DELETE SET NULL,
  sabab_turi          VARCHAR(50) NOT NULL
                      CHECK (sabab_turi IN ('qarzdorlik', 'baho_oshirish', 'uzrli_sabab')),
  izoh                TEXT CHECK (izoh IS NULL OR char_length(izoh) <= 2000),
  status              VARCHAR(30) NOT NULL DEFAULT 'yuborildi'
                      CHECK (status IN ('yuborildi', 'tasdiqlandi', 'rad_etildi', 'yakunlandi')),
  dekanat_izoh        TEXT CHECK (dekanat_izoh IS NULL OR char_length(dekanat_izoh) <= 2000),
  topshirish_sanasi   DATE,
  baho                NUMERIC(5,2) CHECK (baho IS NULL OR (baho >= 0 AND baho <= 100)),
  oqituvchi_xulosasi  TEXT CHECK (oqituvchi_xulosasi IS NULL OR char_length(oqituvchi_xulosasi) <= 2000),
  created_at          TIMESTAMPTZ NOT NULL DEFAULT NOW(),
  updated_at          TIMESTAMPTZ NOT NULL DEFAULT NOW()
);

CREATE INDEX IF NOT EXISTS ix_qayta_topshirish_arizalar_student ON qayta_topshirish_arizalar(student_id);
CREATE INDEX IF NOT EXISTS ix_qayta_topshirish_arizalar_status  ON qayta_topshirish_arizalar(status);
CREATE INDEX IF NOT EXISTS ix_qayta_topshirish_arizalar_teacher ON qayta_topshirish_arizalar(teacher_id);
CREATE INDEX IF NOT EXISTS ix_qayta_topshirish_fanlar_bolim     ON qayta_topshirish_fanlar(bolim_id);
