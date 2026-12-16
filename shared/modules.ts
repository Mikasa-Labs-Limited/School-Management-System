export type SchoolRole = "admin" | "principal" | "teacher" | "finance" | "parent";
export type ModuleFieldType = "text" | "textarea" | "number" | "date" | "email" | "tel" | "url" | "student" | "select";

export type ModuleField = {
  key: string;
  label: string;
  type: ModuleFieldType;
  required?: boolean;
  options?: string[];
};

export type SchoolModule = {
  key: string;
  name: string;
  group: string;
  description: string;
  readRoles: SchoolRole[];
  writeRoles: SchoolRole[];
  fields: ModuleField[];
};

const administrators: SchoolRole[] = ["admin", "principal"];
const adminOnly: SchoolRole[] = ["admin"];
const teachingTeam: SchoolRole[] = ["admin", "principal", "teacher"];
const businessTeam: SchoolRole[] = ["admin", "principal", "finance"];
const allStaff: SchoolRole[] = ["admin", "principal", "teacher", "finance"];
const text = (key: string, label: string, required = false): ModuleField => ({ key, label, type: "text", required });
const date = (key: string, label: string, required = false): ModuleField => ({ key, label, type: "date", required });
const number = (key: string, label: string, required = false): ModuleField => ({ key, label, type: "number", required });
const student = (required = false): ModuleField => ({ key: "studentId", label: "Student", type: "student", required });
const select = (key: string, label: string, options: string[], required = false): ModuleField => ({ key, label, type: "select", options, required });

export const SCHOOL_MODULES: SchoolModule[] = [
  {
    key: "admissions", name: "Admissions & inquiries", group: "Students", description: "Track prospective families, visits, interviews, offers, and waitlists.",
    readRoles: administrators, writeRoles: administrators,
    fields: [text("studentFirstName", "Prospective student's first name", true), text("studentLastName", "Prospective student's last name", true), text("admissionNo", "Admission number"), text("className", "Allocated class / stream"), text("guardianName", "Parent / guardian", true), { key: "guardianEmail", label: "Email", type: "email" }, { key: "guardianPhone", label: "Phone", type: "tel" }, text("grade", "Applying for grade", true), select("stage", "Stage", ["Inquiry", "Campus tour", "Interview", "Offer made", "Waitlisted", "Enrolled", "Declined"], true), date("followUpDate", "Next follow-up")],
  },
  {
    key: "staff", name: "Teachers & staff", group: "Academics", description: "Staff directory, departments, subjects, and assigned classes.",
    readRoles: allStaff, writeRoles: administrators,
    fields: [text("fullName", "Full name", true), { key: "email", label: "Email", type: "email" }, { key: "phone", label: "Phone", type: "tel" }, text("jobTitle", "Job title", true), text("department", "Department"), text("subjects", "Subjects"), text("assignedClasses", "Assigned classes"), select("employmentStatus", "Status", ["Active", "On leave", "Former"], true)],
  },
  {
    key: "classes", name: "Classes & streams", group: "Academics", description: "Class groups, capacity, and class teacher assignments.",
    readRoles: allStaff, writeRoles: administrators,
    fields: [text("grade", "Grade / level", true), text("stream", "Stream / class", true), number("capacity", "Capacity"), text("classTeacher", "Class teacher")],
  },
  {
    key: "subjects", name: "Subjects", group: "Academics", description: "Subject catalogue and teacher assignments.",
    readRoles: allStaff, writeRoles: administrators,
    fields: [text("subjectCode", "Subject code"), text("name", "Subject", true), text("grade", "Grade"), text("teacher", "Assigned teacher"), number("weeklyLessons", "Lessons per week")],
  },
  {
    key: "timetable", name: "Timetable", group: "Academics", description: "Lesson schedule with teacher, room, and class conflict checks.",
    readRoles: allStaff, writeRoles: teachingTeam,
    fields: [text("className", "Class / stream", true), text("subject", "Subject", true), text("teacher", "Teacher", true), text("room", "Room / lab", true), select("day", "Day", ["Monday", "Tuesday", "Wednesday", "Thursday", "Friday", "Saturday"], true), text("startTime", "Start time (HH:MM)", true), text("endTime", "End time (HH:MM)", true)],
  },
  {
    key: "assessments", name: "Exams & CBC", group: "Academics", description: "Continuous assessment, CBC rubric ratings, marks, and report-card evidence.",
    readRoles: teachingTeam, writeRoles: teachingTeam,
    fields: [student(true), text("subject", "Subject", true), text("assessment", "Assessment / strand", true), select("term", "Term", ["Term 1", "Term 2", "Term 3"], true), number("score", "Score (%)"), select("cbcLevel", "CBC level", ["Exceeding expectations", "Meeting expectations", "Approaching expectations", "Below expectations"]), { key: "feedback", label: "Teacher feedback", type: "textarea" }],
  },
  {
    key: "learning", name: "Homework & learning", group: "Academics", description: "Assignments, study resources, quizzes, due dates, and submissions.",
    readRoles: teachingTeam, writeRoles: teachingTeam,
    fields: [text("className", "Class / stream", true), text("subject", "Subject", true), select("kind", "Activity type", ["Homework", "Assignment", "Quiz", "Study material"], true), date("dueDate", "Due date"), { key: "resourceUrl", label: "Resource / submission URL", type: "url" }, { key: "instructions", label: "Instructions", type: "textarea" }],
  },
  {
    key: "lesson-plans", name: "Lesson plans & schemes", group: "Academics", description: "Weekly lesson planning, syllabus coverage, and department approvals.",
    readRoles: teachingTeam, writeRoles: teachingTeam,
    fields: [text("teacher", "Teacher", true), text("className", "Class", true), text("subject", "Subject", true), text("week", "Week / dates", true), number("coveragePercent", "Syllabus covered (%)"), select("approval", "HOD approval", ["Draft", "Submitted", "Approved", "Changes requested"], true), { key: "plan", label: "Plan / notes", type: "textarea" }],
  },
  {
    key: "transport", name: "Transport & fleet", group: "Student life", description: "Routes, vehicle details, transport assignments, and fee tracking.",
    readRoles: allStaff, writeRoles: administrators,
    fields: [student(), text("route", "Route", true), text("vehicle", "Bus / vehicle"), text("driver", "Driver"), text("pickupPoint", "Pickup point"), number("monthlyFee", "Monthly fee"), date("inspectionDue", "Inspection due")],
  },
  {
    key: "boarding", name: "Boarding & dorms", group: "Student life", description: "Boarding allocation, dorms, rooms, beds, and leave / exeat records.",
    readRoles: allStaff, writeRoles: administrators,
    fields: [student(), text("dormitory", "Dormitory", true), text("room", "Room"), text("bed", "Bed"), select("recordType", "Record type", ["Allocation", "Roll call", "Exeat / leave"], true), date("date", "Date"), date("returnDate", "Expected return")],
  },
  {
    key: "library", name: "Library", group: "Student life", description: "Book catalogue, loans, due dates, returns, and overdue tracking.",
    readRoles: allStaff, writeRoles: administrators,
    fields: [text("isbn", "ISBN"), text("bookTitle", "Book title", true), text("author", "Author"), number("copies", "Copies available"), student(), select("recordType", "Record type", ["Catalogue", "Borrowed", "Returned", "Lost"], true), date("borrowedOn", "Borrowed on"), date("dueDate", "Due date"), date("returnedOn", "Returned on")],
  },
  {
    key: "communications", name: "Announcements & messages", group: "Community", description: "Parent notices, SMS queue, audience, delivery status, and appointment notes.",
    readRoles: allStaff, writeRoles: administrators,
    fields: [text("audience", "Audience", true), select("channel", "Channel", ["In-app", "SMS", "Email"], true), date("sendOn", "Send date"), select("deliveryStatus", "Delivery status", ["Draft", "Queued", "Sent", "Failed"], true), { key: "message", label: "Message", type: "textarea", required: true }],
  },
  {
    key: "fee-structures", name: "Fee structures", group: "Finance", description: "Set class and term fee heads and apply them to matching students.",
    readRoles: businessTeam, writeRoles: businessTeam,
    fields: [text("grade", "Grade / level", true), text("className", "Class / stream"), select("voteHead", "Fee head", ["Tuition", "Transport", "Boarding", "Meals", "Activities", "Other"], true), text("term", "Term / academic period", true), number("amount", "Amount", true), date("dueDate", "Due date", true)],
  },
  {
    key: "accounting", name: "Accounting & expenses", group: "Finance", description: "Expense and petty-cash records for budgets and reconciliation.",
    readRoles: businessTeam, writeRoles: businessTeam,
    fields: [text("accountCode", "Chart of accounts code"), text("category", "Expense category", true), text("payee", "Payee / supplier"), number("amount", "Amount", true), date("transactionDate", "Date", true), text("reference", "Receipt / bank reference"), select("reconciliation", "Reconciliation", ["Pending", "Reconciled"], true)],
  },
  {
    key: "procurement", name: "Procurement & stores", group: "Finance", description: "Supplier register, requisitions, LPOs, stock, and issue tracking.",
    readRoles: businessTeam, writeRoles: businessTeam,
    fields: [text("item", "Item / service", true), text("supplier", "Supplier"), text("lpoNumber", "LPO number"), number("quantity", "Quantity"), number("unitCost", "Unit cost"), select("status", "Status", ["Requested", "Approved", "Ordered", "Received", "Issued"], true), date("requiredBy", "Required by")],
  },
  {
    key: "bursaries", name: "Bursaries & refunds", group: "Finance", description: "Discounts, scholarships, waivers, refunds, and approval workflows.",
    readRoles: businessTeam, writeRoles: businessTeam,
    fields: [student(true), select("requestType", "Request type", ["Bursary", "Scholarship", "Discount", "Refund", "Credit note"], true), number("amount", "Amount", true), text("reason", "Reason", true), select("approval", "Approval", ["Pending", "Approved", "Declined", "Processed"], true), text("approvedBy", "Approved by")],
  },
  {
    key: "payroll", name: "Payroll & compliance", group: "Finance", description: "Salary runs, allowances, deductions, and payslip references.",
    readRoles: adminOnly, writeRoles: adminOnly,
    fields: [text("staffName", "Staff member", true), text("payPeriod", "Pay period", true), number("grossPay", "Gross pay", true), number("paye", "PAYE"), number("nssf", "NSSF"), number("sha", "SHA"), number("housingLevy", "Housing levy"), number("netPay", "Net pay", true), select("status", "Status", ["Draft", "Approved", "Paid"], true)],
  },
  {
    key: "health", name: "Health & sick bay", group: "Student life", description: "Restricted medical profiles, clinic visits, medication, referrals, and alerts.",
    readRoles: teachingTeam, writeRoles: teachingTeam,
    fields: [student(true), select("recordType", "Record type", ["Medical profile", "Clinic visit", "Medication", "Referral"], true), text("allergies", "Allergies"), text("bloodGroup", "Blood group"), date("visitDate", "Visit date"), text("symptoms", "Symptoms / notes"), select("guardianAlert", "Parent notification", ["No alert", "In-app alert", "SMS alert"], true)],
  },
  {
    key: "visitors", name: "Visitors & gate passes", group: "Student life", description: "Visitor sign-in, late arrivals, verified pickups, and boarding exeat.",
    readRoles: administrators, writeRoles: teachingTeam,
    fields: [text("visitorName", "Visitor / authorized adult", true), { key: "phone", label: "Phone", type: "tel" }, student(), select("passType", "Pass type", ["Visitor", "Late arrival", "Early pickup", "Boarding exeat"], true), date("date", "Date", true), text("verifiedBy", "Verified by"), text("idCheck", "ID / PIN verification")],
  },
  {
    key: "discipline", name: "Discipline & pastoral care", group: "Student life", description: "Merit/demerit records, incidents, suspensions, and follow-up.",
    readRoles: teachingTeam, writeRoles: teachingTeam,
    fields: [student(true), select("recordType", "Record type", ["Merit", "Demerit", "Incident", "Suspension"], true), date("date", "Date", true), text("points", "Points"), text("action", "Action / follow-up"), { key: "notes", label: "Incident notes", type: "textarea" }],
  },
  {
    key: "counseling", name: "Guidance & counseling", group: "Student life", description: "Confidential counseling records available only to administrators and principals.",
    readRoles: administrators, writeRoles: administrators,
    fields: [student(true), date("date", "Session date", true), text("counselor", "Counselor"), select("followUp", "Follow-up", ["Not required", "Scheduled", "Referred"], true), { key: "notes", label: "Confidential notes", type: "textarea" }],
  },
  {
    key: "catering", name: "Catering & dining", group: "Student life", description: "Meal plans, dietary restrictions, headcounts, and meal verification.",
    readRoles: allStaff, writeRoles: administrators,
    fields: [student(), select("recordType", "Record type", ["Meal plan", "Dietary restriction", "Headcount", "Meal verification"], true), text("dietaryNeeds", "Dietary needs"), date("date", "Date"), number("headcount", "Headcount"), number("mealFee", "Meal fee")],
  },
  {
    key: "assets", name: "Assets & facilities", group: "Operations", description: "Tagged assets, check-outs, maintenance requests, and hostel repairs.",
    readRoles: allStaff, writeRoles: administrators,
    fields: [text("assetTag", "Barcode / QR tag"), text("assetName", "Asset / issue", true), text("location", "Location"), text("assignedTo", "Assigned to"), select("recordType", "Record type", ["Asset", "Checkout", "Maintenance ticket"], true), date("reportedOn", "Reported on"), select("status", "Status", ["Available", "In use", "Needs repair", "Resolved"], true), number("purchaseCost", "Purchase cost")],
  },
  {
    key: "clearance", name: "Clearance & rollover", group: "Students", description: "Transfer / year-end clearances and promotion / rollover approvals.",
    readRoles: administrators, writeRoles: administrators,
    fields: [student(true), select("recordType", "Record type", ["Clearance", "Promotion", "Transfer"], true), text("academicYear", "Academic year", true), text("nextClass", "Next grade / stream"), select("libraryClearance", "Library", ["Pending", "Cleared"], true), select("labClearance", "Lab", ["Pending", "Cleared"], true), select("sportsClearance", "Sports", ["Pending", "Cleared"], true), select("boardingClearance", "Boarding", ["Pending", "Cleared"], true), select("financeClearance", "Finance", ["Pending", "Cleared"], true)],
  },
  {
    key: "alumni", name: "Alumni", group: "Community", description: "Graduates, contact records, transcript requests, and donations.",
    readRoles: administrators, writeRoles: administrators,
    fields: [text("fullName", "Full name", true), text("graduationYear", "Graduation year"), { key: "email", label: "Email", type: "email" }, { key: "phone", label: "Phone", type: "tel" }, select("recordType", "Record type", ["Alumni profile", "Transcript request", "Donation"], true), number("donationAmount", "Donation amount")],
  },
  {
    key: "activities", name: "Clubs, sports & trips", group: "Community", description: "Club and team rosters, trips, consent, events, and competition results.",
    readRoles: teachingTeam, writeRoles: teachingTeam,
    fields: [text("activity", "Club / team / trip", true), student(), text("coach", "Teacher / coach"), select("recordType", "Record type", ["Club", "Sports team", "Trip", "Competition"], true), date("eventDate", "Event date"), select("consent", "Parent consent", ["Required", "Requested", "Received", "Not required"], true), text("result", "Result / outcome")],
  },
  {
    key: "exports", name: "Certificates & compliance exports", group: "Administration", description: "Certificate requests, bulk document runs, and regulator export batches.",
    readRoles: administrators, writeRoles: administrators,
    fields: [select("documentType", "Document type", ["ID card", "Leaving certificate", "Recommendation", "Fee reminder", "NEMIS / KEMIS export", "Exam registration"], true), text("academicYear", "Academic year"), student(), select("status", "Status", ["Requested", "Generated", "Submitted", "Accepted", "Rejected"], true), date("requestedOn", "Requested on")],
  },
  {
    key: "appointments", name: "Appointments & escalation", group: "Community", description: "Parent-teacher bookings and scheduled absence / arrears escalation rules.",
    readRoles: administrators, writeRoles: administrators,
    fields: [student(), text("contactName", "Parent / teacher", true), select("recordType", "Type", ["Appointment", "Absence alert", "Fee reminder"], true), date("date", "Date", true), text("time", "Time"), text("triggerDays", "Escalation days"), select("status", "Status", ["Scheduled", "Sent", "Completed", "Cancelled"], true)],
  },
  {
    key: "reports", name: "Reports & exports", group: "Administration", description: "Operational exports for fees, attendance, exams, students, and statutory returns.",
    readRoles: allStaff, writeRoles: administrators,
    fields: [select("reportType", "Report type", ["Students", "Fees", "Attendance", "Exams & CBC", "Staff", "Inventory", "NEMIS / KEMIS"], true), date("fromDate", "From"), date("toDate", "To"), select("format", "Format", ["CSV", "PDF"], true), date("generatedOn", "Generated on")],
  },
  {
    key: "system-governance", name: "Campuses, privacy & backups", group: "Administration", description: "Campus settings, access reviews, backup/restore checks, and data retention.",
    readRoles: adminOnly, writeRoles: adminOnly,
    fields: [select("recordType", "Control type", ["Campus", "Access review", "Backup verification", "Retention review", "Offline sync"], true), text("name", "Name / reference", true), date("reviewDate", "Date"), select("status", "Status", ["Planned", "In progress", "Verified", "Action required"], true), { key: "notes", label: "Notes", type: "textarea" }],
  },
];
