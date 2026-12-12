const express = require("express");
const fs = require("fs");
const path = require("path");

const app = express();
const PORT = process.env.PORT || 3000;
const DB_FILE = path.join(__dirname, "data", "db.json");
const CATS = ["Transport", "Stay", "Food", "Activities", "Shopping", "Other"];
const CURRENCIES = ["₹", "$", "€", "£"];
const DEF_PEOPLE = ["Alice", "Bob"];

const defaults = () => ({
  trip: { dest: "", days: 5, people: DEF_PEOPLE, budget: 30000, cur: "₹" },
  plan: Object.fromEntries(CATS.map(c => [c, 0])),
  expenses: []
});

// ---- tiny JSON-file database ----
function readDB() {
  try { return JSON.parse(fs.readFileSync(DB_FILE, "utf8")); }
  catch { return defaults(); }
}
function writeDB(db) {
  fs.mkdirSync(path.dirname(DB_FILE), { recursive: true });
  fs.writeFileSync(DB_FILE, JSON.stringify(db, null, 2));
}

const num = v => Math.max(0, Number(v) || 0);

app.use(express.json());
app.use(express.static(path.join(__dirname, "public")));

// ---- API ----
// Get everything
function computeBalances(db) {
  const people = Array.isArray(db.trip.people) ? db.trip.people : DEF_PEOPLE;
  const totalSpent = db.expenses.reduce((s, e) => s + e.amt, 0);
  const share = totalSpent / people.length;
  const paidBy = {};
  people.forEach(p => { paidBy[p] = 0; });
  db.expenses.forEach(e => { if (people.includes(e.paidBy)) paidBy[e.paidBy] += e.amt; });
  const balances = {};
  people.forEach(p => { balances[p] = paidBy[p] - share; });
  const creditors = []; const debtors = [];
  people.forEach(p => { if (balances[p] > 0) creditors.push([p, balances[p]]); });
  people.forEach(p => { if (balances[p] < 0) debtors.push([p, -balances[p]]); });
  const transfers = [];
  let ci = 0; let di = 0;
  while (ci < creditors.length && di < debtors.length) {
    const [cp, cc] = creditors[ci]; const [dp, dc] = debtors[di];
    const amount = Math.min(cc, dc);
    if (amount > 0) transfers.push({ from: dp, to: cp, amount });
    creditors[ci][1] -= amount; debtors[di][1] -= amount;
    if (creditors[ci][1] === 0) ci++; if (debtors[di][1] === 0) di++;
  }
  return { totalSpent, share, balances, transfers };
}

app.get("/api/data", (req, res) => {
  const db = readDB();
  const balances = computeBalances(db);
  res.json({ ...db, balances });
});

app.get("/api/summary", (req, res) => {
  const db = readDB();
  const balances = computeBalances(db);
  const totalSpent = db.expenses.reduce((s, e) => s + e.amt, 0);
  const remain = num(db.trip.budget) - totalSpent;
  const categoryTotals = Object.values(db.plan).reduce((a, c) => a + c, 0);
  res.json({ totalSpent, remain, categoryTotals, ...balances });
});

// Validate trip input
function validateTrip(b) {
  if (!CURRENCIES.includes(b.cur)) return { error: "Invalid currency." };
  if (b.days !== undefined && (typeof b.days !== "number" || b.days < 1)) return { error: "Days must be above 0." };
  if (b.budget !== undefined && (typeof b.budget !== "number" || b.budget < 0)) return { error: "Budget must be above 0." };
  return null;
}

// Update trip details
app.put("/api/trip", (req, res) => {
  const b = req.body || {};
  const valErr = validateTrip(b);
  if (valErr) return res.status(400).json({ error: valErr.error });
  const db = readDB();
  let people = b.people;
  if (people) {
    if (Array.isArray(b.people)) people = b.people;
    else people = [String(b.people || "").slice(0, 80)].filter(Boolean);
  } else {
    people = db.trip.people;
    if (!Array.isArray(people)) people = DEF_PEOPLE;
  }
  db.trip = {
    dest: String(b.dest || "").slice(0, 80),
    days: Math.max(1, num(b.days)),
    people,
    budget: num(b.budget),
    cur: b.cur
  };
  writeDB(db);
  res.json(db.trip);
});

// Update planned amounts per category
app.put("/api/plan", (req, res) => {
  const db = readDB();
  for (const c of CATS) if (req.body && c in req.body) db.plan[c] = num(req.body[c]);
  writeDB(db);
  res.json(db.plan);
});

// Add expense
app.post("/api/expenses", (req, res) => {
  const { cat, note, amt, paidBy } = req.body || {};
  if (!CATS.includes(cat)) return res.status(400).json({ error: "Unknown category." });
  if (!num(amt)) return res.status(400).json({ error: "Amount must be above 0." });
  const db = readDB();
  const people = db.trip.people || DEF_PEOPLE;
  const paid = String(paidBy || people[0] || "").trim();
  if (!people.includes(paid)) paid = people[0] || "";
  const expense = { id: Date.now(), cat, note: String(note || "").slice(0, 100), amt: num(amt), paidBy: paid };
  db.expenses.push(expense);
  writeDB(db);
  res.status(201).json(expense);
});

// Delete expense
app.delete("/api/expenses/:id", (req, res) => {
  const db = readDB();
  const before = db.expenses.length;
  db.expenses = db.expenses.filter(e => String(e.id) !== req.params.id);
  if (db.expenses.length === before) return res.status(404).json({ error: "Expense not found." });
  writeDB(db);
  res.json({ ok: true });
});

// Edit expense
app.put("/api/expenses/:id", (req, res) => {
  const { cat, note, amt, paidBy, date } = req.body || {};
  if (cat && !CATS.includes(cat)) return res.status(400).json({ error: "Unknown category." });
  if (amt !== undefined && !num(amt)) return res.status(400).json({ error: "Amount must be above 0." });
  if (date !== undefined && typeof date !== "string") return res.status(400).json({ error: "Date must be a string." });
  const db = readDB();
  const idx = db.expenses.findIndex(e => String(e.id) === req.params.id);
  if (idx === -1) return res.status(404).json({ error: "Expense not found." });
  if (cat) db.expenses[idx].cat = cat;
  if (note !== undefined) db.expenses[idx].note = String(note || "").slice(0, 100);
  if (amt !== undefined) db.expenses[idx].amt = num(amt);
  if (paidBy !== undefined) db.expenses[idx].paidBy = String(paidBy || "").slice(0, 80);
  if (date !== undefined) db.expenses[idx].date = String(date || "").slice(0, 100);
  writeDB(db);
  res.json(db.expenses[idx]);
});

// Reset all data
app.delete("/api/reset", (req, res) => {
  writeDB(defaults());
  res.json({ ok: true });
});

// Export CSV
app.get("/api/export", (req, res) => {
  const rows = [["Category", "Description", "Amount", "Paid By", "Date"]];
  readDB().expenses.forEach(e => {
    const note = e.note || "";
    // Protect against formula injection: prefix = with == so Excel treats as text
    const safeNote = note.startsWith("=") ? "=" + note : note;
    rows.push([e.cat, `"${safeNote.replace(/"/g, '""')}"`, e.amt, e.paidBy || "", e.date || ""]);
  });
  res.type("text/csv").attachment("trip-expenses.csv").send(rows.map(r => r.join(",")).join("\n"));
});

app.listen(PORT, () => console.log(`Travel Budget Planner running at http://localhost:${PORT}`));
