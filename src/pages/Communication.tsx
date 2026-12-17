import { useState, type FormEvent } from "react";
import { dateTimeLabel, useApp, useLoad, type ClassRow } from "../api";
import { Badge, DataTable, Field, Panel, Select, Tabs } from "../ui";

type Announcement = { id: number; title: string; body: string; audience: string; className: string | null; createdBy: string; createdAt: string };
type Sms = { id: number; phone: string; body: string; status: string; providerResponse: string; createdAt: string; firstName: string | null; lastName: string | null };
const TABS = ["Send message", "Announcements", "SMS log"] as const;

export default function CommunicationPage() {
  const { api, notify, fail, user } = useApp();
  const isFinance = user.role === "finance";
  const [tab, setTab] = useState<(typeof TABS)[number]>("Send message");
  const [audience, setAudience] = useState(isFinance ? "arrears" : "all");
  const [classId, setClassId] = useState("");
  const [busy, setBusy] = useState(false);
  const classes = useLoad(() => api<{ classes: ClassRow[] }>("/classes"), []);
  const announcements = useLoad(() => api<{ announcements: Announcement[] }>("/communication/announcements"), []);
  const log = useLoad(() => api<{ messages: Sms[]; gatewayConfigured: boolean }>("/communication/sms-log"), []);

  async function send(e: FormEvent<HTMLFormElement>) {
    e.preventDefault();
    const f = new FormData(e.currentTarget);
    const sms = f.get("sms") === "on", inApp = f.get("inApp") === "on";
    if (!window.confirm("Send this message now?")) return;
    setBusy(true);
    try {
      const r = await api<{ recipients: number; sms: { sent: number; queued: number; failed: number; skipped: number }; inApp: number; gatewayConfigured: boolean }>("/communication/send", { method: "POST", body: { audience, classId: classId ? Number(classId) : null, title: String(f.get("title")), body: String(f.get("body")), sms, inApp } });
      notify(`${r.recipients} families · SMS sent ${r.sms.sent}, queued ${r.sms.queued}, failed ${r.sms.failed}, no valid phone ${r.sms.skipped} · ${r.inApp} in-app.`);
      log.reload();
    } catch (reason) { fail(reason); } finally { setBusy(false); }
  }
  async function announce(e: FormEvent<HTMLFormElement>) {
    e.preventDefault();
    const form = e.currentTarget;
    const f = new FormData(form);
    try {
      const r = await api<{ notified: number }>("/communication/announcements", { method: "POST", body: { title: String(f.get("title")), body: String(f.get("body")), audience: String(f.get("audience")), classId: f.get("classId") ? Number(f.get("classId")) : null, notifyParents: true } });
      notify(`Announcement posted. ${r.notified} parent notification${r.notified === 1 ? "" : "s"} sent.`); form.reset(); announcements.reload();
    } catch (reason) { fail(reason); }
  }

  const gateway = log.data?.gatewayConfigured;
  return <>
    <Tabs tabs={isFinance ? (["Send message", "SMS log"] as const) : TABS} value={tab} onChange={setTab} />
    {gateway === false && <div className="alert alert-warn" role="status"><span>i</span>SMS gateway is not configured, so messages are saved as “queued” and not delivered. Set AT_USERNAME and AT_API_KEY in .env (Africa's Talking) to send real SMS.</div>}

    {tab === "Send message" && <Panel title="Message parents" subtitle="Sends SMS to each guardian's phone and an in-app notification to linked parent logins.">
      <form className="form-grid compose" onSubmit={(e) => void send(e)}>
        <div className="field-pair">
          <Field label="Send to"><Select value={audience} onChange={setAudience} options={[...(isFinance ? [] : [{ value: "all", label: "All parents" }, { value: "class", label: "One class" }]), { value: "arrears", label: "Families with fee arrears" }, ...(isFinance ? [] : [{ value: "absent_today", label: "Parents of students absent today" }])]} /></Field>
          {audience === "class" && <Field label="Class"><Select value={classId} onChange={setClassId} placeholder="Choose class" options={(classes.data?.classes ?? []).map((c) => ({ value: c.id, label: c.name }))} /></Field>}
        </div>
        <Field label="Title (shown in the parent portal)"><input name="title" required maxLength={150} defaultValue={audience === "arrears" ? "Fee reminder" : audience === "absent_today" ? "Absence notice" : ""} key={audience} /></Field>
        <Field label="Message — you can use {student} {guardian} {balance} {school}"><textarea name="body" required rows={4} maxLength={600} key={audience + "b"} defaultValue={audience === "arrears" ? "Dear {guardian}, {student} has an outstanding fee balance of {balance}. Kindly clear it at your earliest convenience. {school}" : audience === "absent_today" ? "Dear {guardian}, {student} was marked absent today. Please let us know the reason. {school}" : ""} /></Field>
        <div className="check-row"><label className="check"><input type="checkbox" name="sms" defaultChecked /> SMS</label><label className="check"><input type="checkbox" name="inApp" defaultChecked /> In-app notification</label></div>
        <div className="modal-actions"><button className="button button-primary" disabled={busy || (audience === "class" && !classId)}>{busy ? "Sending…" : "Send message"}</button></div>
      </form>
    </Panel>}

    {tab === "Announcements" && <>
      <Panel title="Post an announcement" subtitle="Appears in the parent portal and notifies linked parents.">
        <form className="form-grid compose" onSubmit={(e) => void announce(e)}>
          <div className="field-pair"><Field label="Title"><input name="title" required maxLength={150} /></Field><Field label="Audience"><Select name="audience" value="all" options={[{ value: "all", label: "Everyone" }, { value: "parents", label: "Parents" }, { value: "staff", label: "Staff only" }]} /></Field></div>
          <Field label="Class (optional)"><Select name="classId" placeholder="Whole school" options={(classes.data?.classes ?? []).map((c) => ({ value: c.id, label: c.name }))} /></Field>
          <Field label="Message"><textarea name="body" required rows={3} maxLength={2000} /></Field>
          <div className="modal-actions"><button className="button button-primary">Post announcement</button></div>
        </form>
      </Panel>
      <Panel title="Recent announcements">
        <DataTable rows={announcements.data?.announcements ?? []} rowKey={(a) => a.id} empty="No announcements yet." cols={[
          { header: "Title", cell: (a) => <div><strong>{a.title}</strong><small className="wrap">{a.body}</small></div> }, { header: "Audience", cell: (a) => <Badge tone="blue">{a.className ?? a.audience}</Badge> },
          { header: "By", cell: (a) => a.createdBy }, { header: "Posted", cell: (a) => dateTimeLabel(a.createdAt) }]} />
      </Panel></>}

    {tab === "SMS log" && <Panel title="SMS log" subtitle="Latest 200 messages.">
      <DataTable rows={log.data?.messages ?? []} rowKey={(m) => m.id} empty="No SMS sent yet." cols={[
        { header: "When", cell: (m) => dateTimeLabel(m.createdAt) }, { header: "To", cell: (m) => <div>{m.phone}<small>{m.firstName ? `${m.firstName} ${m.lastName}` : ""}</small></div> },
        { header: "Message", cell: (m) => <span className="wrap">{m.body}</span> }, { header: "Status", cell: (m) => <Badge tone={m.status === "sent" ? "green" : m.status === "failed" ? "red" : "amber"}>{m.status}</Badge> }]} />
    </Panel>}
  </>;
}
