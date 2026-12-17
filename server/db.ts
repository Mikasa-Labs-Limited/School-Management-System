import pg from "pg";
import bcrypt from "bcryptjs";

const { Pool } = pg;

// Return DATE columns as plain "YYYY-MM-DD" strings so a server running in a non-UTC
// timezone (e.g. a Windows PC in Nairobi) never shifts school dates by a day.
pg.types.setTypeParser(1082, (value: string) => value);

export const pool = new Pool({
  ...(process.env.PGHOST
    ? {
        host: process.env.PGHOST,
        port: Number(process.env.PGPORT ?? 5432),
        database: process.env.PGDATABASE,
        user: process.env.PGUSER,
        password: process.env.PGPASSWORD,
      }
    : { connectionString: process.env.DATABASE_URL }),
  connectionTimeoutMillis: 5000,
});

/**
 * Idempotent schema: safe on a brand-new database and on an existing one that
 * already holds students, attendance, invoices and payments. Nothing is dropped
 * except the old users.role CHECK, which is replaced to allow the "parent" role.
 */
const SCHEMA = `
  CREATE TABLE IF NOT EXISTS users (
    id SERIAL PRIMARY KEY,
    email TEXT NOT NULL UNIQUE,
    password_hash TEXT NOT NULL,
    full_name TEXT NOT NULL,
    role TEXT NOT NULL,
    created_at TIMESTAMPTZ NOT NULL DEFAULT NOW()
  );
  ALTER TABLE users ADD COLUMN IF NOT EXISTS active BOOLEAN NOT NULL DEFAULT TRUE;
  ALTER TABLE users DROP CONSTRAINT IF EXISTS users_role_check;
  ALTER TABLE users ADD CONSTRAINT users_role_check
    CHECK (role IN ('admin', 'principal', 'teacher', 'finance', 'parent'));

  CREATE TABLE IF NOT EXISTS staff (
    id SERIAL PRIMARY KEY,
    user_id INTEGER UNIQUE REFERENCES users(id) ON DELETE SET NULL,
    staff_no TEXT NOT NULL UNIQUE,
    full_name TEXT NOT NULL,
    job_title TEXT NOT NULL DEFAULT 'Teacher',
    phone TEXT NOT NULL DEFAULT '',
    email TEXT NOT NULL DEFAULT '',
    national_id TEXT NOT NULL DEFAULT '',
    tsc_no TEXT NOT NULL DEFAULT '',
    hired_on DATE,
    active BOOLEAN NOT NULL DEFAULT TRUE,
    created_at TIMESTAMPTZ NOT NULL DEFAULT NOW()
  );

  CREATE TABLE IF NOT EXISTS classes (
    id SERIAL PRIMARY KEY,
    name TEXT NOT NULL UNIQUE,
    grade TEXT NOT NULL,
    stream TEXT NOT NULL DEFAULT '',
    class_teacher_id INTEGER REFERENCES staff(id) ON DELETE SET NULL,
    created_at TIMESTAMPTZ NOT NULL DEFAULT NOW()
  );

  CREATE TABLE IF NOT EXISTS students (
    id SERIAL PRIMARY KEY,
    admission_no TEXT NOT NULL UNIQUE,
    first_name TEXT NOT NULL,
    last_name TEXT NOT NULL,
    grade TEXT NOT NULL,
    class_name TEXT NOT NULL,
    guardian_name TEXT NOT NULL,
    guardian_phone TEXT NOT NULL DEFAULT '',
    enrolled_on DATE NOT NULL DEFAULT CURRENT_DATE,
    created_at TIMESTAMPTZ NOT NULL DEFAULT NOW()
  );
  ALTER TABLE students ADD COLUMN IF NOT EXISTS class_id INTEGER REFERENCES classes(id) ON DELETE SET NULL;
  ALTER TABLE students ADD COLUMN IF NOT EXISTS gender TEXT NOT NULL DEFAULT '';
  ALTER TABLE students ADD COLUMN IF NOT EXISTS date_of_birth DATE;
  ALTER TABLE students ADD COLUMN IF NOT EXISTS guardian_email TEXT NOT NULL DEFAULT '';
  ALTER TABLE students ADD COLUMN IF NOT EXISTS guardian_relationship TEXT NOT NULL DEFAULT '';
  ALTER TABLE students ADD COLUMN IF NOT EXISTS address TEXT NOT NULL DEFAULT '';
  ALTER TABLE students ADD COLUMN IF NOT EXISTS status TEXT NOT NULL DEFAULT 'active'
    CHECK (status IN ('applicant', 'active', 'withdrawn', 'graduated'));
  CREATE SEQUENCE IF NOT EXISTS application_seq;
  CREATE INDEX IF NOT EXISTS students_class_idx ON students(class_id);

  CREATE TABLE IF NOT EXISTS parent_students (
    user_id INTEGER NOT NULL REFERENCES users(id) ON DELETE CASCADE,
    student_id INTEGER NOT NULL REFERENCES students(id) ON DELETE CASCADE,
    PRIMARY KEY (user_id, student_id)
  );

  CREATE TABLE IF NOT EXISTS attendance (
    id SERIAL PRIMARY KEY,
    student_id INTEGER NOT NULL REFERENCES students(id) ON DELETE CASCADE,
    attendance_date DATE NOT NULL,
    status TEXT NOT NULL CHECK (status IN ('present', 'absent', 'late')),
    marked_by INTEGER NOT NULL REFERENCES users(id),
    created_at TIMESTAMPTZ NOT NULL DEFAULT NOW(),
    UNIQUE (student_id, attendance_date)
  );
  CREATE INDEX IF NOT EXISTS attendance_date_idx ON attendance(attendance_date);

  CREATE SEQUENCE IF NOT EXISTS receipt_seq;
  CREATE TABLE IF NOT EXISTS fee_structures (
    id SERIAL PRIMARY KEY,
    name TEXT NOT NULL,
    category TEXT NOT NULL DEFAULT 'tuition'
      CHECK (category IN ('tuition', 'transport', 'boarding', 'lunch', 'activity', 'other')),
    grade TEXT NOT NULL DEFAULT '',
    term TEXT NOT NULL,
    year INTEGER NOT NULL,
    amount_cents INTEGER NOT NULL CHECK (amount_cents > 0),
    due_date DATE NOT NULL,
    created_at TIMESTAMPTZ NOT NULL DEFAULT NOW()
  );
  CREATE TABLE IF NOT EXISTS invoices (
    id SERIAL PRIMARY KEY,
    student_id INTEGER NOT NULL REFERENCES students(id) ON DELETE CASCADE,
    description TEXT NOT NULL,
    amount_cents INTEGER NOT NULL CHECK (amount_cents > 0),
    due_date DATE NOT NULL,
    created_at TIMESTAMPTZ NOT NULL DEFAULT NOW()
  );
  ALTER TABLE invoices ADD COLUMN IF NOT EXISTS category TEXT NOT NULL DEFAULT 'tuition';
  ALTER TABLE invoices ADD COLUMN IF NOT EXISTS structure_id INTEGER REFERENCES fee_structures(id) ON DELETE SET NULL;
  ALTER TABLE invoices ADD COLUMN IF NOT EXISTS term TEXT NOT NULL DEFAULT '';
  ALTER TABLE invoices ADD COLUMN IF NOT EXISTS year INTEGER;
  CREATE UNIQUE INDEX IF NOT EXISTS invoices_structure_student_idx ON invoices(structure_id, student_id) WHERE structure_id IS NOT NULL;
  CREATE INDEX IF NOT EXISTS invoices_student_idx ON invoices(student_id);
  CREATE TABLE IF NOT EXISTS payments (
    id SERIAL PRIMARY KEY,
    invoice_id INTEGER NOT NULL REFERENCES invoices(id) ON DELETE CASCADE,
    amount_cents INTEGER NOT NULL CHECK (amount_cents > 0),
    paid_on DATE NOT NULL DEFAULT CURRENT_DATE,
    reference TEXT NOT NULL DEFAULT '',
    received_by INTEGER NOT NULL REFERENCES users(id),
    created_at TIMESTAMPTZ NOT NULL DEFAULT NOW()
  );
  ALTER TABLE payments ADD COLUMN IF NOT EXISTS method TEXT NOT NULL DEFAULT 'cash';
  ALTER TABLE payments ADD COLUMN IF NOT EXISTS receipt_no TEXT NOT NULL
    DEFAULT ('RCT-' || LPAD(nextval('receipt_seq')::text, 6, '0'));
  CREATE UNIQUE INDEX IF NOT EXISTS payments_receipt_idx ON payments(receipt_no);
  CREATE INDEX IF NOT EXISTS payments_invoice_idx ON payments(invoice_id);

  CREATE TABLE IF NOT EXISTS subjects (
    id SERIAL PRIMARY KEY,
    code TEXT NOT NULL UNIQUE,
    name TEXT NOT NULL
  );
  CREATE TABLE IF NOT EXISTS teaching_assignments (
    id SERIAL PRIMARY KEY,
    staff_id INTEGER NOT NULL REFERENCES staff(id) ON DELETE CASCADE,
    subject_id INTEGER NOT NULL REFERENCES subjects(id) ON DELETE CASCADE,
    class_id INTEGER NOT NULL REFERENCES classes(id) ON DELETE CASCADE,
    UNIQUE (staff_id, subject_id, class_id)
  );
  CREATE TABLE IF NOT EXISTS timetable_slots (
    id SERIAL PRIMARY KEY,
    class_id INTEGER NOT NULL REFERENCES classes(id) ON DELETE CASCADE,
    subject_id INTEGER NOT NULL REFERENCES subjects(id) ON DELETE CASCADE,
    staff_id INTEGER REFERENCES staff(id) ON DELETE SET NULL,
    day_of_week INTEGER NOT NULL CHECK (day_of_week BETWEEN 1 AND 7),
    start_time TIME NOT NULL,
    end_time TIME NOT NULL CHECK (end_time > start_time),
    room TEXT NOT NULL DEFAULT ''
  );
  CREATE INDEX IF NOT EXISTS timetable_class_idx ON timetable_slots(class_id, day_of_week);

  CREATE TABLE IF NOT EXISTS grading_scale (
    level TEXT PRIMARY KEY,
    label TEXT NOT NULL,
    min_pct INTEGER NOT NULL,
    max_pct INTEGER NOT NULL,
    points INTEGER NOT NULL
  );
  INSERT INTO grading_scale (level, label, min_pct, max_pct, points) VALUES
    ('EE1', 'Exceeding Expectations', 90, 100, 8),
    ('EE2', 'Exceeding Expectations', 75, 89, 7),
    ('ME1', 'Meeting Expectations', 58, 74, 6),
    ('ME2', 'Meeting Expectations', 41, 57, 5),
    ('AE1', 'Approaching Expectations', 31, 40, 4),
    ('AE2', 'Approaching Expectations', 21, 30, 3),
    ('BE1', 'Below Expectations', 11, 20, 2),
    ('BE2', 'Below Expectations', 0, 10, 1)
  ON CONFLICT (level) DO NOTHING;
  CREATE TABLE IF NOT EXISTS exams (
    id SERIAL PRIMARY KEY,
    name TEXT NOT NULL,
    term TEXT NOT NULL,
    year INTEGER NOT NULL,
    start_date DATE,
    created_at TIMESTAMPTZ NOT NULL DEFAULT NOW(),
    UNIQUE (name, term, year)
  );
  CREATE TABLE IF NOT EXISTS marks (
    id SERIAL PRIMARY KEY,
    exam_id INTEGER NOT NULL REFERENCES exams(id) ON DELETE CASCADE,
    student_id INTEGER NOT NULL REFERENCES students(id) ON DELETE CASCADE,
    subject_id INTEGER NOT NULL REFERENCES subjects(id) ON DELETE CASCADE,
    score NUMERIC(6,2) NOT NULL CHECK (score >= 0),
    out_of INTEGER NOT NULL DEFAULT 100 CHECK (out_of > 0),
    entered_by INTEGER REFERENCES users(id),
    updated_at TIMESTAMPTZ NOT NULL DEFAULT NOW(),
    UNIQUE (exam_id, student_id, subject_id),
    CHECK (score <= out_of)
  );
  CREATE TABLE IF NOT EXISTS report_remarks (
    exam_id INTEGER NOT NULL REFERENCES exams(id) ON DELETE CASCADE,
    student_id INTEGER NOT NULL REFERENCES students(id) ON DELETE CASCADE,
    teacher_remark TEXT NOT NULL DEFAULT '',
    principal_remark TEXT NOT NULL DEFAULT '',
    PRIMARY KEY (exam_id, student_id)
  );

  CREATE TABLE IF NOT EXISTS transport_routes (
    id SERIAL PRIMARY KEY,
    name TEXT NOT NULL UNIQUE,
    description TEXT NOT NULL DEFAULT '',
    vehicle_reg TEXT NOT NULL DEFAULT '',
    driver_name TEXT NOT NULL DEFAULT '',
    driver_phone TEXT NOT NULL DEFAULT '',
    fee_cents INTEGER NOT NULL DEFAULT 0 CHECK (fee_cents >= 0)
  );
  CREATE TABLE IF NOT EXISTS student_transport (
    student_id INTEGER PRIMARY KEY REFERENCES students(id) ON DELETE CASCADE,
    route_id INTEGER NOT NULL REFERENCES transport_routes(id) ON DELETE CASCADE,
    pickup_point TEXT NOT NULL DEFAULT ''
  );

  CREATE TABLE IF NOT EXISTS dorms (
    id SERIAL PRIMARY KEY,
    name TEXT NOT NULL UNIQUE,
    gender TEXT NOT NULL DEFAULT 'mixed' CHECK (gender IN ('boys', 'girls', 'mixed')),
    capacity INTEGER NOT NULL CHECK (capacity > 0),
    fee_cents INTEGER NOT NULL DEFAULT 0 CHECK (fee_cents >= 0)
  );
  CREATE TABLE IF NOT EXISTS student_boarding (
    student_id INTEGER PRIMARY KEY REFERENCES students(id) ON DELETE CASCADE,
    dorm_id INTEGER NOT NULL REFERENCES dorms(id) ON DELETE CASCADE,
    bed_no TEXT NOT NULL DEFAULT ''
  );

  CREATE TABLE IF NOT EXISTS books (
    id SERIAL PRIMARY KEY,
    isbn TEXT NOT NULL DEFAULT '',
    title TEXT NOT NULL,
    author TEXT NOT NULL DEFAULT '',
    category TEXT NOT NULL DEFAULT '',
    copies INTEGER NOT NULL DEFAULT 1 CHECK (copies >= 1)
  );
  CREATE TABLE IF NOT EXISTS book_loans (
    id SERIAL PRIMARY KEY,
    book_id INTEGER NOT NULL REFERENCES books(id) ON DELETE RESTRICT,
    student_id INTEGER NOT NULL REFERENCES students(id) ON DELETE CASCADE,
    borrowed_on DATE NOT NULL DEFAULT CURRENT_DATE,
    due_on DATE NOT NULL,
    returned_on DATE,
    issued_by INTEGER REFERENCES users(id)
  );
  CREATE INDEX IF NOT EXISTS book_loans_open_idx ON book_loans(book_id) WHERE returned_on IS NULL;

  CREATE TABLE IF NOT EXISTS announcements (
    id SERIAL PRIMARY KEY,
    title TEXT NOT NULL,
    body TEXT NOT NULL,
    audience TEXT NOT NULL DEFAULT 'all' CHECK (audience IN ('all', 'parents', 'staff')),
    class_id INTEGER REFERENCES classes(id) ON DELETE SET NULL,
    created_by INTEGER REFERENCES users(id),
    created_at TIMESTAMPTZ NOT NULL DEFAULT NOW()
  );
  CREATE TABLE IF NOT EXISTS notifications (
    id SERIAL PRIMARY KEY,
    user_id INTEGER NOT NULL REFERENCES users(id) ON DELETE CASCADE,
    title TEXT NOT NULL,
    body TEXT NOT NULL,
    read_at TIMESTAMPTZ,
    created_at TIMESTAMPTZ NOT NULL DEFAULT NOW()
  );
  CREATE INDEX IF NOT EXISTS notifications_user_idx ON notifications(user_id, created_at DESC);
  CREATE TABLE IF NOT EXISTS audit_log (
    id BIGSERIAL PRIMARY KEY,
    user_id INTEGER REFERENCES users(id) ON DELETE SET NULL,
    user_name TEXT NOT NULL DEFAULT '',
    action TEXT NOT NULL,
    entity TEXT NOT NULL,
    entity_id INTEGER,
    detail TEXT NOT NULL DEFAULT '',
    ip TEXT NOT NULL DEFAULT '',
    created_at TIMESTAMPTZ NOT NULL DEFAULT NOW()
  );
  CREATE INDEX IF NOT EXISTS audit_log_created_idx ON audit_log(created_at DESC);
  CREATE OR REPLACE FUNCTION audit_log_immutable() RETURNS trigger AS $$
  BEGIN
    RAISE EXCEPTION 'audit_log is append-only';
  END;
  $$ LANGUAGE plpgsql;
  DROP TRIGGER IF EXISTS audit_log_no_change ON audit_log;
  CREATE TRIGGER audit_log_no_change BEFORE UPDATE OR DELETE ON audit_log
    FOR EACH ROW EXECUTE FUNCTION audit_log_immutable();
  CREATE TABLE IF NOT EXISTS sms_log (
    id SERIAL PRIMARY KEY,
    student_id INTEGER REFERENCES students(id) ON DELETE SET NULL,
    phone TEXT NOT NULL,
    body TEXT NOT NULL,
    status TEXT NOT NULL CHECK (status IN ('queued', 'sent', 'failed')),
    provider_response TEXT NOT NULL DEFAULT '',
    sent_by INTEGER REFERENCES users(id),
    created_at TIMESTAMPTZ NOT NULL DEFAULT NOW()
  );
`;

export async function initializeDatabase() {
  await pool.query(SCHEMA);

  const email = process.env.ADMIN_EMAIL;
  const password = process.env.ADMIN_PASSWORD;
  if (!email || !password || password.length < 12) {
    throw new Error("ADMIN_EMAIL and an ADMIN_PASSWORD of at least 12 characters are required.");
  }

  const existing = await pool.query("SELECT id FROM users WHERE email = $1", [email.toLowerCase()]);
  if (existing.rowCount === 0) {
    const hash = await bcrypt.hash(password, 12);
    await pool.query(
      "INSERT INTO users (email, password_hash, full_name, role) VALUES ($1, $2, $3, 'admin')",
      [email.toLowerCase(), hash, "School Administrator"],
    );
  }
}
