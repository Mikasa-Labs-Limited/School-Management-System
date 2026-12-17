import { Router } from "express";
import { z } from "zod";
import { asyncRoute, intParam, pgCode } from "../auth.js";
import { pool } from "../db.js";
import { allow } from "../permissions.js";

export const libraryRouter = Router();

libraryRouter.get("/books", allow("library", "read"), asyncRoute(async (req, res) => {
  const search = String(req.query.search ?? "").trim().slice(0, 100);
  const result = await pool.query(
    `SELECT b.id, b.isbn, b.title, b.author, b.category, b.copies,
            (b.copies - COUNT(l.id))::int AS available
     FROM books b LEFT JOIN book_loans l ON l.book_id = b.id AND l.returned_on IS NULL
     WHERE $1 = '' OR b.title ILIKE '%' || $1 || '%' OR b.author ILIKE '%' || $1 || '%' OR b.isbn ILIKE '%' || $1 || '%'
     GROUP BY b.id ORDER BY b.title LIMIT 300`,
    [search],
  );
  res.json({ books: result.rows });
}));

const bookSchema = z.object({
  isbn: z.string().trim().max(30).default(""),
  title: z.string().trim().min(1).max(200),
  author: z.string().trim().max(120).default(""),
  category: z.string().trim().max(60).default(""),
  copies: z.number().int().min(1).max(1000).default(1),
});

libraryRouter.post("/books", allow("library", "write"), asyncRoute(async (req, res) => {
  const parsed = bookSchema.safeParse(req.body);
  if (!parsed.success) { res.status(400).json({ error: "Enter a title and a number of copies." }); return; }
  const v = parsed.data;
  const result = await pool.query(
    "INSERT INTO books (isbn, title, author, category, copies) VALUES ($1,$2,$3,$4,$5) RETURNING id",
    [v.isbn, v.title, v.author, v.category, v.copies],
  );
  res.status(201).json({ id: result.rows[0].id });
}));

libraryRouter.get("/loans", allow("library", "read"), asyncRoute(async (req, res) => {
  const status = String(req.query.status ?? "open");
  const result = await pool.query(
    `SELECT l.id, b.title, b.author, s.admission_no AS "admissionNo", s.first_name AS "firstName",
            s.last_name AS "lastName", s.class_name AS "className", l.borrowed_on AS "borrowedOn",
            l.due_on AS "dueOn", l.returned_on AS "returnedOn",
            (l.returned_on IS NULL AND l.due_on < CURRENT_DATE) AS overdue
     FROM book_loans l JOIN books b ON b.id = l.book_id JOIN students s ON s.id = l.student_id
     WHERE ($1 = 'all') OR ($1 = 'open' AND l.returned_on IS NULL)
        OR ($1 = 'overdue' AND l.returned_on IS NULL AND l.due_on < CURRENT_DATE)
     ORDER BY l.returned_on IS NOT NULL, l.due_on LIMIT 300`,
    [status],
  );
  res.json({ loans: result.rows });
}));

const loanSchema = z.object({
  bookId: z.number().int().positive(),
  studentId: z.number().int().positive(),
  dueOn: z.string().date(),
});

libraryRouter.post("/loans", allow("library", "write"), asyncRoute(async (req, res) => {
  const parsed = loanSchema.safeParse(req.body);
  if (!parsed.success) { res.status(400).json({ error: "Choose a book, a student and a due date." }); return; }
  const client = await pool.connect();
  try {
    await client.query("BEGIN");
    const book = await client.query("SELECT copies FROM books WHERE id = $1 FOR UPDATE", [parsed.data.bookId]);
    if (!book.rows[0]) { await client.query("ROLLBACK"); res.status(404).json({ error: "Book was not found." }); return; }
    const out = await client.query("SELECT COUNT(*)::int AS n FROM book_loans WHERE book_id = $1 AND returned_on IS NULL", [parsed.data.bookId]);
    if (out.rows[0].n >= book.rows[0].copies) {
      await client.query("ROLLBACK");
      res.status(409).json({ error: "No copies of this book are available." });
      return;
    }
    const result = await client.query(
      "INSERT INTO book_loans (book_id, student_id, due_on, issued_by) VALUES ($1,$2,$3,$4) RETURNING id",
      [parsed.data.bookId, parsed.data.studentId, parsed.data.dueOn, req.user!.id],
    );
    await client.query("COMMIT");
    res.status(201).json({ id: result.rows[0].id });
  } catch (error) {
    await client.query("ROLLBACK");
    if (pgCode(error) === "23503") { res.status(400).json({ error: "Student or book does not exist." }); return; }
    throw error;
  } finally {
    client.release();
  }
}));

libraryRouter.post("/loans/:id/return", allow("library", "write"), asyncRoute(async (req, res) => {
  const id = intParam(req.params.id);
  if (!id) { res.status(400).json({ error: "Invalid loan." }); return; }
  const result = await pool.query("UPDATE book_loans SET returned_on = CURRENT_DATE WHERE id = $1 AND returned_on IS NULL", [id]);
  if (!result.rowCount) { res.status(404).json({ error: "That loan was not found or is already returned." }); return; }
  res.json({ returned: true });
}));
