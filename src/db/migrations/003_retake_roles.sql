-- Nazoratchi va Student servis rollarini users jadvaliga qo'shish (idempotent)
ALTER TABLE users DROP CONSTRAINT IF EXISTS users_role_check;
ALTER TABLE users ADD CONSTRAINT users_role_check
  CHECK (role IN ('admin','dekanat','teacher','tyutor','xodim','nazoratchi','student_servis','student'));
