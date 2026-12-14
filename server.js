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
const SESSION_COOKIE = "travel_budget_session";
const SESSION_DURATION = 12 * 60 * 60 * 1000;
const REMEMBERED_SESSION_DURATION = 30 * 24 * 60 * 60 * 1000;
const scrypt = promisify(crypto.scrypt);

const defaults = () => ({
  trip: { dest: "", days: 5, people: 2, budget: 30000, cur: "₹" },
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

app.get("/api/data", requireAuth, (req, res) => res.json(req.auth.db.accounts[req.auth.user.id]));

app.put("/api/trip", requireAuth, (req, res) => {
  const b = req.body || {};
  if (!CURRENCIES.includes(b.cur)) return res.status(400).json({ error: "Invalid currency." });
  const db = req.auth.db;
  const account = db.accounts[req.auth.user.id];
  account.trip = {
    dest: String(b.dest || "").slice(0, 80),
    days: Math.max(1, num(b.days)),
    people: Math.max(1, num(b.people)),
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

app.post("/api/expenses", requireAuth, (req, res) => {
  const { cat, note, amt } = req.body || {};
  if (!CATS.includes(cat)) return res.status(400).json({ error: "Unknown category." });
  if (!num(amt)) return res.status(400).json({ error: "Amount must be above 0." });
  const db = req.auth.db;
  const account = db.accounts[req.auth.user.id];
  const expense = { id: Date.now(), cat, note: String(note || "").slice(0, 100), amt: num(amt) };
  account.expenses.push(expense);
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

app.delete("/api/reset", requireAuth, (req, res) => {
  const db = req.auth.db;
  db.accounts[req.auth.user.id] = defaults();
  writeDB(db);
  res.json({ ok: true });
});

app.get("/api/export", requireAuth, (req, res) => {
  const rows = [["Category", "Description", "Amount"]];
  req.auth.db.accounts[req.auth.user.id].expenses.forEach(e =>
    rows.push([e.cat, `"${e.note.replace(/"/g, '""')}"`, e.amt])
  );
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
