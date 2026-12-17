import { useState, type FormEvent } from "react";
import { addDays, capitalize, dateLabel, money, printReceipt, todayISO, currency, useApp, useLoad, type ReceiptData } from "../api";
import { Badge, DataTable, Field, Modal, Panel, Select, StatCard, Tabs } from "../ui";
import type { Student } from "./Students";

type Structure = { id: number; name: string; category: string; grade: string; term: string; year: number; amountCents: number; dueDate: string; invoiceCount: number };
type Invoice = { id: number; studentId: number; description: string; amountCents: number; dueDate: string; category: string; admissionNo: string; firstName: string; lastName: string; className: string; paidCents: number };
type Payment = { id: number; receiptNo: string; amountCents: number; paidOn: string; method: string; reference: string; admissionNo: string; firstName: string; lastName: string; description: string; receivedBy: string };
type Balance = { studentId: number; admissionNo: string; firstName: string; lastName: string; className: string; guardianName: string; guardianPhone: string; billedCents: number; paidCents: number; balanceCents: number; arrearsCents: number };

const TABS = ["Invoices", "Balances & arrears", "Payments & receipts", "Fee structures"] as const;
const CATEGORIES = ["tuition", "transport", "boarding", "lunch", "activity", "other"].map((c) => ({ value: c, label: capitalize(c) }));
const METHODS = [["cash", "Cash"], ["mpesa", "M-Pesa"], ["bank", "Bank transfer"], ["cheque", "Cheque"], ["other", "Other"]].map(([value, label]) => ({ value, label }));
const termOptions = ["Term 1", "Term 2", "Term 3"].map((t) => ({ value: t, label: t }));

export default function FeesPage() {
  const { api, can, notify, fail } = useApp();
  const canWrite = can("fees", "write");
  const [tab, setTab] = useState<(typeof TABS)[number]>("Invoices");
  const [modal, setModal] = useState<"invoice" | "structure" | null>(null);
  const [payFor, setPayFor] = useState<Invoice | null>(null);
  const [onlyArrears, setOnlyArrears] = useState(true);

  const invoices = useLoad(() => api<{ invoices: Invoice[] }>("/invoices"), []);
  const balances = useLoad(() => api<{ balances: Balance[] }>(`/fees/balances${onlyArrears ? "?arrears=1" : ""}`), [onlyArrears]);
  const payments = useLoad(() => api<{ payments: Payment[] }>("/payments"), []);
  const structures = useLoad(() => api<{ structures: Structure[] }>("/fee-structures"), []);
  const students = useLoad(() => api<{ students: Student[] }>("/students?status=active"), []);
  const reloadAll = () => { invoices.reload(); balances.reload(); payments.reload(); structures.reload(); };

  const inv = invoices.data?.invoices ?? [];
  const billed = inv.reduce((n, i) => n + i.amountCents, 0);
  const paid = inv.reduce((n, i) => n + i.paidCents, 0);
  const overdue = inv.reduce((n, i) => n + (i.dueDate.slice(0, 10) < todayISO() ? Math.max(i.amountCents - i.paidCents, 0) : 0), 0);

  async function createInvoice(e: FormEvent<HTMLFormElement>) {
    e.preventDefault();
    const f = new FormData(e.currentTarget);
    try {
      await api("/invoices", { method: "POST", body: { studentId: Number(f.get("studentId")), description: String(f.get("description")), amountCents: Math.round(Number(f.get("amount")) * 100), dueDate: String(f.get("dueDate")), category: String(f.get("category")), term: String(f.get("term") || "") } });
      notify("Invoice created."); setModal(null); reloadAll();
    } catch (reason) { fail(reason); }
  }
  async function createStructure(e: FormEvent<HTMLFormElement>) {
    e.preventDefault();
    const f = new FormData(e.currentTarget);
    try {
      await api("/fee-structures", { method: "POST", body: { name: String(f.get("name")), category: String(f.get("category")), grade: String(f.get("grade") || ""), term: String(f.get("term")), year: Number(f.get("year")), amountCents: Math.round(Number(f.get("amount")) * 100), dueDate: String(f.get("dueDate")) } });
      notify("Fee structure saved."); setModal(null); structures.reload();
    } catch (reason) { fail(reason); }
  }
  async function generate(s: Structure) {
    if (!window.confirm(`Bill "${s.name}" (${money(s.amountCents)}) to ${s.grade ? s.grade : "all"} students? Students already billed are skipped.`)) return;
    try { const r = await api<{ created: number }>(`/fee-structures/${s.id}/generate`, { method: "POST", body: {} }); notify(`${r.created} invoice${r.created === 1 ? "" : "s"} created.`); reloadAll(); } catch (reason) { fail(reason); }
  }
  async function pay(e: FormEvent<HTMLFormElement>) {
    e.preventDefault();
    if (!payFor) return;
    const f = new FormData(e.currentTarget);
    try {
      const r = await api<{ paymentId: number; receiptNo: string }>(`/invoices/${payFor.id}/payments`, { method: "POST", body: { amountCents: Math.round(Number(f.get("amount")) * 100), method: String(f.get("method")), reference: String(f.get("reference") || "") } });
      notify(`Payment recorded — ${r.receiptNo}.`); setPayFor(null); reloadAll();
      if (window.confirm("Print the receipt now?")) await receipt(r.paymentId);
    } catch (reason) { fail(reason); }
  }
  async function receipt(id: number) {
    try { const r = await api<{ receipt: ReceiptData }>(`/payments/${id}/receipt`); printReceipt(r.receipt); } catch (reason) { fail(reason); }
  }

  return <>
    <div className="stats-grid fee-stats">
      <StatCard label="Billed" value={money(billed)} detail={`${inv.length} invoices`} icon="▤" tone="blue" />
      <StatCard label="Collected" value={money(paid)} detail={billed ? `${Math.round((paid / billed) * 100)}% of billed` : "—"} icon="✓" tone="green" />
      <StatCard label="Outstanding" value={money(billed - paid)} detail="All unpaid balances" icon="◉" tone="amber" />
      <StatCard label="Overdue (arrears)" value={money(overdue)} detail="Past due date" icon="!" tone="purple" />
    </div>
    <Tabs tabs={TABS} value={tab} onChange={setTab} />

    {tab === "Invoices" && <Panel title="Fee invoices" subtitle="Partial payments update the balance." actions={canWrite && <button className="button button-primary" onClick={() => setModal("invoice")}>＋ New invoice</button>}>
      <DataTable rows={inv} rowKey={(i) => i.id} empty="No invoices yet. Create a fee structure and bill a grade, or add a single invoice." cols={[
        { header: "Student", cell: (i) => <div><strong>{i.firstName} {i.lastName}</strong><small>{i.admissionNo} · {i.className}</small></div> },
        { header: "Description", cell: (i) => <div>{i.description}<small>{capitalize(i.category)}</small></div> },
        { header: "Due", cell: (i) => dateLabel(i.dueDate) },
        { header: "Amount", right: true, cell: (i) => money(i.amountCents) },
        { header: "Balance", right: true, cell: (i) => <strong>{money(Math.max(i.amountCents - i.paidCents, 0))}</strong> },
        { header: "Status", cell: (i) => { const b = i.amountCents - i.paidCents; return b <= 0 ? <Badge tone="green">Paid</Badge> : i.paidCents > 0 ? <Badge tone="amber">Partial</Badge> : <Badge tone="red">Unpaid</Badge>; } },
        { header: "", cell: (i) => canWrite && i.amountCents > i.paidCents ? <button className="small-action" onClick={() => setPayFor(i)}>Record payment</button> : null },
      ]} />
    </Panel>}

    {tab === "Balances & arrears" && <Panel title="Student balances" subtitle="Arrears are unpaid amounts past their due date."
      actions={<label className="check"><input type="checkbox" checked={onlyArrears} onChange={(e) => setOnlyArrears(e.target.checked)} /> Only students with arrears</label>}>
      <DataTable rows={balances.data?.balances ?? []} rowKey={(b) => b.studentId} empty="No balances to show." cols={[
        { header: "Student", cell: (b) => <div><strong>{b.firstName} {b.lastName}</strong><small>{b.admissionNo} · {b.className}</small></div> },
        { header: "Guardian", cell: (b) => <div>{b.guardianName}<small>{b.guardianPhone || "No phone"}</small></div> },
        { header: "Billed", right: true, cell: (b) => money(b.billedCents) },
        { header: "Paid", right: true, cell: (b) => money(b.paidCents) },
        { header: "Balance", right: true, cell: (b) => <strong>{money(b.balanceCents)}</strong> },
        { header: "Arrears", right: true, cell: (b) => b.arrearsCents > 0 ? <Badge tone="red">{money(b.arrearsCents)}</Badge> : "—" },
      ]} />
    </Panel>}

    {tab === "Payments & receipts" && <Panel title="Payments" subtitle="Latest 300 payments. Reprint any receipt.">
      <DataTable rows={payments.data?.payments ?? []} rowKey={(p) => p.id} empty="No payments recorded yet." cols={[
        { header: "Receipt", cell: (p) => <span className="admission-pill">{p.receiptNo}</span> },
        { header: "Date", cell: (p) => dateLabel(p.paidOn) },
        { header: "Student", cell: (p) => <div><strong>{p.firstName} {p.lastName}</strong><small>{p.admissionNo}</small></div> },
        { header: "For", cell: (p) => p.description },
        { header: "Method", cell: (p) => <div>{capitalize(p.method)}<small>{p.reference || ""}</small></div> },
        { header: "Amount", right: true, cell: (p) => <strong>{money(p.amountCents)}</strong> },
        { header: "", cell: (p) => <button className="small-action" onClick={() => void receipt(p.id)}>Print receipt</button> },
      ]} />
    </Panel>}

    {tab === "Fee structures" && <Panel title="Fee structures" subtitle="Define a fee once, then bill every student in the grade." actions={canWrite && <button className="button button-primary" onClick={() => setModal("structure")}>＋ New fee structure</button>}>
      <DataTable rows={structures.data?.structures ?? []} rowKey={(s) => s.id} empty="No fee structures yet." cols={[
        { header: "Fee", cell: (s) => <div><strong>{s.name}</strong><small>{capitalize(s.category)}</small></div> },
        { header: "Grade", cell: (s) => s.grade || "All grades" },
        { header: "Term", cell: (s) => `${s.term} ${s.year}` },
        { header: "Due", cell: (s) => dateLabel(s.dueDate) },
        { header: "Amount", right: true, cell: (s) => money(s.amountCents) },
        { header: "Billed to", right: true, cell: (s) => `${s.invoiceCount} students` },
        { header: "", cell: (s) => canWrite ? <button className="small-action" onClick={() => void generate(s)}>Bill students</button> : null },
      ]} />
    </Panel>}

    {modal === "invoice" && <Modal title="New invoice" subtitle="Bill one student." onClose={() => setModal(null)}>
      <form className="form-grid" onSubmit={(e) => void createInvoice(e)}>
        <Field label="Student"><Select name="studentId" required placeholder="Select a student" options={(students.data?.students ?? []).map((s) => ({ value: s.id, label: `${s.admissionNo} · ${s.firstName} ${s.lastName}` }))} /></Field>
        <div className="field-pair"><Field label="Description"><input name="description" required maxLength={120} placeholder="e.g. Uniform" /></Field><Field label="Category"><Select name="category" value="other" options={CATEGORIES} /></Field></div>
        <div className="field-pair"><Field label={`Amount (${currency})`}><input name="amount" type="number" min="1" step="0.01" required /></Field><Field label="Due date"><input name="dueDate" type="date" required defaultValue={addDays(todayISO(), 30)} /></Field></div>
        <div className="modal-actions"><button type="button" className="button button-secondary" onClick={() => setModal(null)}>Cancel</button><button className="button button-primary">Create invoice</button></div>
      </form></Modal>}

    {modal === "structure" && <Modal title="New fee structure" subtitle="Leave grade blank to bill every student." onClose={() => setModal(null)}>
      <form className="form-grid" onSubmit={(e) => void createStructure(e)}>
        <Field label="Fee name"><input name="name" required maxLength={120} placeholder="e.g. Tuition" /></Field>
        <div className="field-pair"><Field label="Category"><Select name="category" value="tuition" options={CATEGORIES} /></Field><Field label="Grade (optional)"><input name="grade" maxLength={40} placeholder="e.g. Grade 4" /></Field></div>
        <div className="field-pair"><Field label="Term"><Select name="term" value="Term 1" options={termOptions} /></Field><Field label="Year"><input name="year" type="number" required defaultValue={new Date().getFullYear()} /></Field></div>
        <div className="field-pair"><Field label={`Amount (${currency})`}><input name="amount" type="number" min="1" step="0.01" required /></Field><Field label="Due date"><input name="dueDate" type="date" required /></Field></div>
        <div className="modal-actions"><button type="button" className="button button-secondary" onClick={() => setModal(null)}>Cancel</button><button className="button button-primary">Save</button></div>
      </form></Modal>}

    {payFor && <Modal title="Record a payment" subtitle={`${payFor.firstName} ${payFor.lastName} · ${payFor.description} · balance ${money(payFor.amountCents - payFor.paidCents)}`} onClose={() => setPayFor(null)}>
      <form className="form-grid" onSubmit={(e) => void pay(e)}>
        <div className="field-pair"><Field label={`Amount (${currency})`}><input name="amount" type="number" min="1" step="0.01" required autoFocus max={(payFor.amountCents - payFor.paidCents) / 100} /></Field><Field label="Method"><Select name="method" value="mpesa" options={METHODS} /></Field></div>
        <Field label="Transaction reference (M-Pesa code, cheque no.)"><input name="reference" maxLength={80} /></Field>
        <div className="modal-actions"><button type="button" className="button button-secondary" onClick={() => setPayFor(null)}>Cancel</button><button className="button button-primary">Save payment</button></div>
      </form></Modal>}
  </>;
}
