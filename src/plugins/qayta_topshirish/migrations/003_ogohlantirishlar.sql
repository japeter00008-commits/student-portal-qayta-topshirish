-- Guruh va individual talabalarga alohida ogohlantirish yuborish jadvali
CREATE TABLE IF NOT EXISTS qayta_topshirish_ogohlantirishlar (
  id          SERIAL PRIMARY KEY,
  guruh       VARCHAR(50),
  student_id  INT REFERENCES users(id) ON DELETE CASCADE,
  fan_id      INT REFERENCES qayta_topshirish_fanlar(id) ON DELETE SET NULL,
  matn        TEXT NOT NULL CHECK (char_length(matn) BETWEEN 1 AND 1000),
  created_by  INT REFERENCES users(id) ON DELETE SET NULL,
  created_at  TIMESTAMPTZ NOT NULL DEFAULT NOW(),
  CHECK (guruh IS NOT NULL OR student_id IS NOT NULL)
);

CREATE INDEX IF NOT EXISTS ix_qt_ogoh_guruh   ON qayta_topshirish_ogohlantirishlar(guruh);
CREATE INDEX IF NOT EXISTS ix_qt_ogoh_student ON qayta_topshirish_ogohlantirishlar(student_id);
