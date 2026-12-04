-- Qayta topshirish: doskadagi to'liq jarayon uchun kengaytma (idempotent)
-- 1) Talabaning 60 dan past ball olgan fanlari (qarzdorlik)
CREATE TABLE IF NOT EXISTS qayta_topshirish_qarzdorlik (
  id          SERIAL PRIMARY KEY,
  student_id  INT NOT NULL REFERENCES users(id) ON DELETE RESTRICT,
  fan_id      INT NOT NULL REFERENCES qayta_topshirish_fanlar(id) ON DELETE RESTRICT,
  joriy_baho  NUMERIC(5,2) NOT NULL CHECK (joriy_baho >= 0 AND joriy_baho < 60),
  holat       VARCHAR(20) NOT NULL DEFAULT 'ochiq'
              CHECK (holat IN ('ochiq', 'otdi', 'qayta_oqish')),
  izoh        TEXT CHECK (izoh IS NULL OR char_length(izoh) <= 1000),
  created_by  INT REFERENCES users(id) ON DELETE SET NULL,
  created_at  TIMESTAMPTZ NOT NULL DEFAULT NOW(),
  updated_at  TIMESTAMPTZ NOT NULL DEFAULT NOW(),
  UNIQUE (student_id, fan_id)
);

CREATE INDEX IF NOT EXISTS ix_qt_qarzdorlik_student ON qayta_topshirish_qarzdorlik(student_id);
CREATE INDEX IF NOT EXISTS ix_qt_qarzdorlik_holat   ON qayta_topshirish_qarzdorlik(holat);

-- 2) Dekanat e'loni (soat, qayerda, format), 60+ natija, Nazoratchi ogohlantirishi, Student servis (to'lov, dostup)
ALTER TABLE qayta_topshirish_arizalar
  ADD COLUMN IF NOT EXISTS topshirish_vaqti      VARCHAR(20),
  ADD COLUMN IF NOT EXISTS topshirish_joyi       VARCHAR(200),
  ADD COLUMN IF NOT EXISTS topshirish_formati    VARCHAR(30),
  ADD COLUMN IF NOT EXISTS elon_yaratildi        BOOLEAN NOT NULL DEFAULT FALSE,
  ADD COLUMN IF NOT EXISTS natija_holati         VARCHAR(20),
  ADD COLUMN IF NOT EXISTS ogohlantirish_matni   TEXT,
  ADD COLUMN IF NOT EXISTS ogohlantirish_vaqti   TIMESTAMPTZ,
  ADD COLUMN IF NOT EXISTS ogohlantirish_kimdan  INT REFERENCES users(id) ON DELETE SET NULL,
  ADD COLUMN IF NOT EXISTS tolov_holati          VARCHAR(20) NOT NULL DEFAULT 'tolanmagan',
  ADD COLUMN IF NOT EXISTS tolov_summasi         NUMERIC(12,2),
  ADD COLUMN IF NOT EXISTS dostup_ochilgan       BOOLEAN NOT NULL DEFAULT FALSE,
  ADD COLUMN IF NOT EXISTS dostup_ochilgan_vaqt  TIMESTAMPTZ,
  ADD COLUMN IF NOT EXISTS student_servis_izoh   TEXT;

DO $$ BEGIN
  ALTER TABLE qayta_topshirish_arizalar
    ADD CONSTRAINT chk_qt_natija_holati CHECK (natija_holati IS NULL OR natija_holati IN ('otdi', 'qayta_oqish'));
EXCEPTION WHEN duplicate_object THEN NULL; END $$;

DO $$ BEGIN
  ALTER TABLE qayta_topshirish_arizalar
    ADD CONSTRAINT chk_qt_tolov_holati CHECK (tolov_holati IN ('tolanmagan', 'tolangan'));
EXCEPTION WHEN duplicate_object THEN NULL; END $$;
