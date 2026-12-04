-- Talaba ogohlantirishni o'qilgan deb belgilashi uchun jadval
CREATE TABLE IF NOT EXISTS qayta_topshirish_ogoh_oqildi (
  ogoh_id     INT NOT NULL REFERENCES qayta_topshirish_ogohlantirishlar(id) ON DELETE CASCADE,
  student_id  INT NOT NULL REFERENCES users(id) ON DELETE CASCADE,
  read_at     TIMESTAMPTZ NOT NULL DEFAULT NOW(),
  PRIMARY KEY (ogoh_id, student_id)
);
