import { useState, type FormEvent } from "react";
import { addDays, dateLabel, todayISO, useApp, useLoad } from "../api";
import { Badge, DataTable, Field, Modal, Panel, Select, Tabs } from "../ui";
import type { Student } from "./Students";

type Book = { id: number; isbn: string; title: string; author: string; category: string; copies: number; available: number };
type Loan = { id: number; title: string; author: string; admissionNo: string; firstName: string; lastName: string; className: string; borrowedOn: string; dueOn: string; returnedOn: string | null; overdue: boolean };
const TABS = ["Books", "Borrowed", "Overdue", "History"] as const;

export default function LibraryPage() {
  const { api, can, notify, fail } = useApp();
  const canWrite = can("library", "write");
  const [tab, setTab] = useState<(typeof TABS)[number]>("Books");
  const [search, setSearch] = useState("");
  const [modal, setModal] = useState<"book" | null>(null);
  const [lend, setLend] = useState<Book | null>(null);
  const status = tab === "Borrowed" ? "open" : tab === "Overdue" ? "overdue" : "all";
  const books = useLoad(() => api<{ books: Book[] }>(`/library/books?search=${encodeURIComponent(search)}`), [search]);
  const loans = useLoad(() => (tab === "Books" ? Promise.resolve(null) : api<{ loans: Loan[] }>(`/library/loans?status=${status}`)), [tab]);
  const students = useLoad(() => (canWrite ? api<{ students: Student[] }>("/students?status=active") : Promise.resolve(null)), [canWrite]);

  async function addBook(e: FormEvent<HTMLFormElement>) {
    e.preventDefault();
    const f = new FormData(e.currentTarget);
    try { await api("/library/books", { method: "POST", body: { title: String(f.get("title")), author: String(f.get("author") || ""), isbn: String(f.get("isbn") || ""), category: String(f.get("category") || ""), copies: Number(f.get("copies") || 1) } }); notify("Book added."); setModal(null); books.reload(); } catch (reason) { fail(reason); }
  }
  async function borrow(e: FormEvent<HTMLFormElement>) {
    e.preventDefault();
    if (!lend) return;
    const f = new FormData(e.currentTarget);
    try { await api("/library/loans", { method: "POST", body: { bookId: lend.id, studentId: Number(f.get("student")), dueOn: String(f.get("dueOn")) } }); notify("Book issued."); setLend(null); books.reload(); loans.reload(); } catch (reason) { fail(reason); }
  }
  async function giveBack(l: Loan) {
    try { await api(`/library/loans/${l.id}/return`, { method: "POST", body: {} }); notify("Book returned."); books.reload(); loans.reload(); } catch (reason) { fail(reason); }
  }

  return <>
    <Tabs tabs={TABS} value={tab} onChange={setTab} />
    {tab === "Books" ? <Panel title="Library catalogue" subtitle={`${books.data?.books.length ?? 0} titles`}
      actions={<><label className="search-field"><span>⌕</span><input value={search} onChange={(e) => setSearch(e.target.value)} placeholder="Title, author or ISBN…" aria-label="Search books" /></label>{canWrite && <button className="button button-primary" onClick={() => setModal("book")}>＋ Add book</button>}</>}>
      <DataTable rows={books.data?.books ?? []} rowKey={(b) => b.id} empty="No books found." cols={[
        { header: "Title", cell: (b) => <div><strong>{b.title}</strong><small>{b.author}</small></div> }, { header: "Category", cell: (b) => b.category || "—" }, { header: "ISBN", cell: (b) => b.isbn || "—" },
        { header: "Available", right: true, cell: (b) => <Badge tone={b.available > 0 ? "green" : "red"}>{b.available} / {b.copies}</Badge> },
        { header: "", cell: (b) => canWrite && b.available > 0 ? <button className="small-action" onClick={() => setLend(b)}>Issue</button> : null }]} />
    </Panel> : <Panel title={tab === "Borrowed" ? "Books currently borrowed" : tab === "Overdue" ? "Overdue books" : "Borrowing history"}>
      <DataTable rows={loans.data?.loans ?? []} rowKey={(l) => l.id} empty={loans.loading ? "Loading…" : "Nothing here."} cols={[
        { header: "Book", cell: (l) => <div><strong>{l.title}</strong><small>{l.author}</small></div> },
        { header: "Borrower", cell: (l) => <div>{l.firstName} {l.lastName}<small>{l.admissionNo} · {l.className}</small></div> },
        { header: "Borrowed", cell: (l) => dateLabel(l.borrowedOn) }, { header: "Due", cell: (l) => dateLabel(l.dueOn) },
        { header: "Status", cell: (l) => l.returnedOn ? <Badge tone="grey">Returned {dateLabel(l.returnedOn)}</Badge> : l.overdue ? <Badge tone="red">Overdue</Badge> : <Badge tone="blue">Borrowed</Badge> },
        { header: "", cell: (l) => canWrite && !l.returnedOn ? <button className="small-action" onClick={() => void giveBack(l)}>Mark returned</button> : null }]} />
    </Panel>}

    {modal === "book" && <Modal title="Add a book" onClose={() => setModal(null)}>
      <form className="form-grid" onSubmit={(e) => void addBook(e)}>
        <Field label="Title"><input name="title" required maxLength={200} /></Field>
        <div className="field-pair"><Field label="Author"><input name="author" maxLength={120} /></Field><Field label="Category"><input name="category" maxLength={60} /></Field></div>
        <div className="field-pair"><Field label="ISBN"><input name="isbn" maxLength={30} /></Field><Field label="Copies"><input name="copies" type="number" min="1" defaultValue={1} /></Field></div>
        <div className="modal-actions"><button type="button" className="button button-secondary" onClick={() => setModal(null)}>Cancel</button><button className="button button-primary">Add book</button></div>
      </form></Modal>}
    {lend && <Modal title="Issue book" subtitle={lend.title} onClose={() => setLend(null)}>
      <form className="form-grid" onSubmit={(e) => void borrow(e)}>
        <Field label="Student"><Select name="student" required placeholder="Select a student" options={(students.data?.students ?? []).map((s) => ({ value: s.id, label: `${s.admissionNo} · ${s.firstName} ${s.lastName}` }))} /></Field>
        <Field label="Due back"><input name="dueOn" type="date" required defaultValue={addDays(todayISO(), 14)} /></Field>
        <div className="modal-actions"><button type="button" className="button button-secondary" onClick={() => setLend(null)}>Cancel</button><button className="button button-primary">Issue book</button></div>
      </form></Modal>}
  </>;
}
