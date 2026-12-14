const express = require("express");
const fs = require("fs");
const path = require("path");
const crypto = require("crypto");
const { promisify } = require("util");

const app = express();
const PORT = process.env.PORT || 3000;
const DB_FILE = process.env.DB_FILE || path.join(__dirname, "data", "db.json");
const CATS = ["Transport", "Stay", "Food", "Activities", "Shopping", "Other"];
const CURRENCIES = ["₹", "$", "€", "£"];
const DEF_PEOPLE = ["Alice", "Bob"];

const defaults = () => ({
  trip: { dest: "", days: 5, people: DEF_PEOPLE, budget: 30000, cur: "₹" },
  plan: Object.fromEntries(CATS.map(c => [c, 0])),
  expenses: []
});

function isRecord(value) {
  return value !== null && typeof value === "object" && !Array.isArray(value);
}

function readDB() {
  if (!fs.existsSync(DB_FILE)) return { users: {}, sessions: {}, accounts: {}, legacyData: null };
  const stored = JSON.parse(fs.readFileSync(DB_FILE, "utf8"));
  if (isRecord(stored.users) && isRecord(stored.sessions) && isRecord(stored.accounts)) {
    return stored;
  }

  const oldData = isRecord(stored) &&
    isRecord(stored.trip) &&
    isRecord(stored.plan) &&
    Array.isArray(stored.expenses)
    ? stored
    : null;
  return { users: {}, sessions: {}, accounts: {}, legacyData: oldData };
}

function writeDB(db) {
  fs.mkdirSync(path.dirname(DB_FILE), { recursive: true });
  fs.writeFileSync(DB_FILE, JSON.stringify(db, null, 2));
}

const num = v => Math.max(0, Number(v) || 0);
const emailIsValid = email =>
  typeof email === "string" &&
  email.length <= 254 &&
  /^[^\s@]+@[^\s@]+\.[^\s@]+$/.test(email);
const sessionHash = token => crypto.createHash("sha256").update(token).digest("hex");
const cookieOptions = {
  httpOnly: true,
  sameSite: "lax",
  secure: process.env.NODE_ENV === "production",
  path: "/"
};

if (process.env.NODE_ENV === "production") app.set("trust proxy", 1);
app.use(express.json({ limit: "10kb" }));
app.use("/api", (req, res, next) => {
  res.set("Cache-Control", "no-store");
  if (["GET", "HEAD", "OPTIONS"].includes(req.method)) return next();
  const origin = req.get("origin");
  if (!origin) return next();
  let requestOrigin;
  try {
    requestOrigin = new URL(origin).origin;
  } catch {
    return res.status(403).json({ error: "Request origin is not allowed." });
  }
  if (requestOrigin !== `${req.protocol}://${req.get("host")}`) {
    return res.status(403).json({ error: "Request origin is not allowed." });
  }
  next();
});

function getSessionToken(req) {
  const prefix = `${SESSION_COOKIE}=`;
  const cookie = (req.get("cookie") || "").split(";").map(part => part.trim())
    .find(part => part.startsWith(prefix));
  return cookie ? cookie.slice(prefix.length) : "";
}

function requireAuth(req, res, next) {
  const token = getSessionToken(req);
  if (!token || !/^[a-f0-9]{64}$/.test(token)) {
    return res.status(401).json({ error: "Please log in to continue." });
  }

  const db = readDB();
  const key = sessionHash(token);
  const session = db.sessions[key];
  if (!session || session.expiresAt <= Date.now()) {
    if (session) {
      delete db.sessions[key];
      writeDB(db);
    }
    return res.status(401).json({ error: "Please log in to continue." });
  }

  const user = Object.values(db.users).find(item => item.id === session.userId);
  if (!user || !db.accounts[user.id]) {
    delete db.sessions[key];
    writeDB(db);
    return res.status(401).json({ error: "Please log in to continue." });
  }

  req.auth = { db, key, user };
  next();
}

function createSession(db, user, res, rememberMe) {
  const token = crypto.randomBytes(32).toString("hex");
  const duration = rememberMe ? REMEMBERED_SESSION_DURATION : SESSION_DURATION;
  db.sessions[sessionHash(token)] = { userId: user.id, expiresAt: Date.now() + duration };
  writeDB(db);
  res.cookie(SESSION_COOKIE, token, {
    ...cookieOptions,
    maxAge: duration
  });
}

app.post("/api/auth/register", async (req, res, next) => {
  try {
    const body = req.body || {};
    const name = typeof body.name === "string" ? body.name.trim() : "";
    const email = typeof body.email === "string" ? body.email.trim().toLowerCase() : "";
    const password = body.password;

    if (!name || name.length > 100) {
      return res.status(400).json({ error: "Enter your full name (up to 100 characters)." });
    }
    if (!emailIsValid(email)) {
      return res.status(400).json({ error: "Enter a valid email address." });
    }
    if (typeof password !== "string" || password.length < 8 ||
        password.length > 128 || Buffer.byteLength(password, "utf8") > 128) {
      return res.status(400).json({ error: "Password must be 8 to 128 characters." });
    }
    if (typeof body.confirmPassword !== "string" || password !== body.confirmPassword) {
      return res.status(400).json({ error: "The passwords do not match." });
    }

    if (readDB().users[email]) {
      return res.status(409).json({ error: "An account with that email already exists." });
    }

    const salt = crypto.randomBytes(16).toString("hex");
    const passwordHash = await scrypt(password, salt, 64);
    const db = readDB();
    if (db.users[email]) {
      return res.status(409).json({ error: "An account with that email already exists." });
    }
    const user = {
      id: crypto.randomUUID(),
      name,
      email,
      passwordSalt: salt,
      passwordHash: passwordHash.toString("hex")
    };
    db.users[email] = user;
    db.accounts[user.id] = Object.keys(db.users).length === 1 && db.legacyData
      ? db.legacyData
      : defaults();
    if (Object.keys(db.users).length === 1) delete db.legacyData;
    writeDB(db);

    res.status(201).json({ message: "Your account has been created. You can now log in." });
  } catch (error) {
    next(error);
  }
});

app.post("/api/auth/login", async (req, res, next) => {
  try {
    const body = req.body || {};
    const email = typeof body.email === "string" ? body.email.trim().toLowerCase() : "";
    const password = body.password;
    if (!emailIsValid(email) || typeof password !== "string" || password.length > 128) {
      return res.status(400).json({ error: "Enter a valid email address and password." });
    }

    const db = readDB();
    const user = db.users[email];
    if (!user) return res.status(401).json({ error: "Email or password is incorrect." });

    const candidate = await scrypt(password, user.passwordSalt, 64);
    const storedHash = Buffer.from(user.passwordHash, "hex");
    if (storedHash.length !== candidate.length || !crypto.timingSafeEqual(candidate, storedHash)) {
      return res.status(401).json({ error: "Email or password is incorrect." });
    }

    const latestDB = readDB();
    const currentUser = latestDB.users[email];
    if (!currentUser || currentUser.id !== user.id || currentUser.passwordHash !== user.passwordHash) {
      return res.status(401).json({ error: "Email or password is incorrect." });
    }
    createSession(latestDB, currentUser, res, body.rememberMe === true);
    res.json({ message: "You are now logged in." });
  } catch (error) {
    next(error);
  }
});

app.get("/api/auth/me", requireAuth, (req, res) => {
  res.json({ name: req.auth.user.name, email: req.auth.user.email });
});

app.post("/api/auth/logout", (req, res) => {
  const token = getSessionToken(req);
  const db = readDB();
  const key = token && /^[a-f0-9]{64}$/.test(token) ? sessionHash(token) : "";
  if (key && db.sessions[key]) {
    delete db.sessions[key];
    writeDB(db);
  }
  res.clearCookie(SESSION_COOKIE, cookieOptions);
  res.json({ ok: true });
});

function serveDashboard(req, res) {
  const token = getSessionToken(req);
  const db = token && /^[a-f0-9]{64}$/.test(token) ? readDB() : null;
  const session = db && db.sessions[sessionHash(token)];
  const userExists = session && session.expiresAt > Date.now() &&
    Object.values(db.users).some(user => user.id === session.userId) &&
    Boolean(db.accounts[session.userId]);
  if (!userExists) return res.redirect("/login.html");
  res.set("Cache-Control", "no-store");
  res.sendFile(path.join(__dirname, "public", "index.html"));
}

app.get("/", serveDashboard);
app.get("/index.html", serveDashboard);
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

app.put("/api/trip", requireAuth, (req, res) => {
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
  res.json(account.trip);
});

app.put("/api/plan", requireAuth, (req, res) => {
  const db = req.auth.db;
  const account = db.accounts[req.auth.user.id];
  for (const c of CATS) if (req.body && c in req.body) account.plan[c] = num(req.body[c]);
  writeDB(db);
  res.json(account.plan);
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

app.delete("/api/expenses/:id", requireAuth, (req, res) => {
  const db = req.auth.db;
  const account = db.accounts[req.auth.user.id];
  const before = account.expenses.length;
  account.expenses = account.expenses.filter(e => String(e.id) !== req.params.id);
  if (account.expenses.length === before) return res.status(404).json({ error: "Expense not found." });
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

app.use((error, req, res, next) => {
  console.error(error);
  if (res.headersSent) return next(error);
  res.status(500).json({ error: "An unexpected server error occurred." });
});

if (require.main === module) {
  app.listen(PORT, () => console.log(`Travel Budget Planner running at http://localhost:${PORT}`));
}

module.exports = app;
