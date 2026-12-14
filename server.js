
const express = require("express");
const fs = require("fs");
const path = require("path");
const crypto = require("crypto");
const { promisify } = require("util");

const app = express();

// ================= CONFIGURATION =================

const PORT = process.env.PORT || 3000;
const DB_FILE = process.env.DB_FILE || path.join(__dirname, "data", "db.json");

const CATS = ["Transport", "Stay", "Food", "Activities", "Shopping", "Other"];
const CURRENCIES = ["₹", "$", "€", "£"];
const DEF_PEOPLE = ["Alice", "Bob"];

const SESSION_COOKIE = "travel_session";
const SESSION_DURATION = 24 * 60 * 60 * 1000;
const REMEMBERED_SESSION_DURATION = 30 * 24 * 60 * 60 * 1000;

const scrypt = promisify(crypto.scrypt);

const cookieOptions = {
  httpOnly: true,
  sameSite: "lax",
  secure: process.env.NODE_ENV === "production",
  path: "/"
};

// ================= DATABASE =================

function defaults() {
  return {
    trip: {
      dest: "",
      days: 5,
      people: [...DEF_PEOPLE],
      budget: 30000,
      cur: "₹"
    },
    plan: Object.fromEntries(CATS.map(c => [c, 0])),
    expenses: []
  };
}

function isRecord(value) {
  return value !== null &&
    typeof value === "object" &&
    !Array.isArray(value);
}

function readDB() {
  if (!fs.existsSync(DB_FILE)) {
    return {
      users: {},
      sessions: {},
      accounts: {},
      legacyData: null
    };
  }

  const stored = JSON.parse(fs.readFileSync(DB_FILE, "utf8"));

  if (
    isRecord(stored.users) &&
    isRecord(stored.sessions) &&
    isRecord(stored.accounts)
  ) {
    return {
      ...stored,
      legacyData: stored.legacyData || null
    };
  }

  const oldData =
    isRecord(stored) &&
    isRecord(stored.trip) &&
    isRecord(stored.plan) &&
    Array.isArray(stored.expenses)
      ? stored
      : null;

  return {
    users: {},
    sessions: {},
    accounts: {},
    legacyData: oldData
  };
}

function writeDB(db) {
  fs.mkdirSync(path.dirname(DB_FILE), { recursive: true });

  const tempFile = DB_FILE + ".tmp";

  fs.writeFileSync(tempFile, JSON.stringify(db, null, 2));
  fs.renameSync(tempFile, DB_FILE);
}

// ================= HELPERS =================

const num = value => {
  const number = Number(value);
  return Number.isFinite(number) ? Math.max(0, number) : 0;
};

const emailIsValid = email =>
  typeof email === "string" &&
  email.length <= 254 &&
  /^[^\s@]+@[^\s@]+\.[^\s@]+$/.test(email);

const sessionHash = token =>
  crypto.createHash("sha256").update(token).digest("hex");

function normalizeAccount(account) {
  const base = defaults();

  if (!isRecord(account)) return base;

  const trip = isRecord(account.trip) ? account.trip : {};
  const plan = isRecord(account.plan) ? account.plan : {};

  return {
    trip: {
      dest: String(trip.dest || ""),
      days: Math.max(1, num(trip.days) || 5),
      people: Array.isArray(trip.people) && trip.people.length
        ? trip.people
        : [...DEF_PEOPLE],
      budget: num(trip.budget),
      cur: CURRENCIES.includes(trip.cur) ? trip.cur : "₹"
    },
    plan: Object.fromEntries(
      CATS.map(category => [category, num(plan[category])])
    ),
    expenses: Array.isArray(account.expenses)
      ? account.expenses
      : []
  };
}

// ================= SECURITY =================

if (process.env.NODE_ENV === "production") {
  app.set("trust proxy", 1);
}

app.use(express.json({ limit: "10kb" }));

app.use("/api", (req, res, next) => {
  res.set("Cache-Control", "no-store");

  if (["GET", "HEAD", "OPTIONS"].includes(req.method)) {
    return next();
  }

  const origin = req.get("origin");

  if (!origin) return next();

  try {
    const requestOrigin = new URL(origin).origin;
    const serverOrigin = `${req.protocol}://${req.get("host")}`;

    if (requestOrigin !== serverOrigin) {
      return res.status(403).json({
        error: "Request origin is not allowed."
      });
    }
  } catch {
    return res.status(403).json({
      error: "Invalid request origin."
    });
  }

  next();
});

function getSessionToken(req) {
  const prefix = `${SESSION_COOKIE}=`;

  const cookie = (req.get("cookie") || "")
    .split(";")
    .map(part => part.trim())
    .find(part => part.startsWith(prefix));

  return cookie ? cookie.slice(prefix.length) : "";
}

function requireAuth(req, res, next) {
  try {
    const token = getSessionToken(req);

    if (!token || !/^[a-f0-9]{64}$/.test(token)) {
      return res.status(401).json({
        error: "Please log in to continue."
      });
    }

    const db = readDB();
    const key = sessionHash(token);
    const session = db.sessions[key];

    if (!session || session.expiresAt <= Date.now()) {
      if (session) {
        delete db.sessions[key];
        writeDB(db);
      }

      return res.status(401).json({
        error: "Your session has expired. Please log in again."
      });
    }

    const user = Object.values(db.users)
      .find(item => item.id === session.userId);

    if (!user || !db.accounts[user.id]) {
      return res.status(401).json({
        error: "Please log in again."
      });
    }

    req.auth = {
      db,
      key,
      user
    };

    next();
  } catch (error) {
    next(error);
  }
}

function createSession(db, user, res, rememberMe) {
  const token = crypto.randomBytes(32).toString("hex");

  const duration = rememberMe
    ? REMEMBERED_SESSION_DURATION
    : SESSION_DURATION;

  db.sessions[sessionHash(token)] = {
    userId: user.id,
    expiresAt: Date.now() + duration
  };

  writeDB(db);

  res.cookie(SESSION_COOKIE, token, {
    ...cookieOptions,
    maxAge: duration
  });
}

function getAccount(req) {
  return normalizeAccount(req.auth.db.accounts[req.auth.user.id]);
}

// ================= AUTHENTICATION =================

// Register new user
app.post("/api/auth/register", async (req, res, next) => {
  try {
    const body = req.body || {};

    const name = typeof body.name === "string"
      ? body.name.trim()
      : "";

    const email = typeof body.email === "string"
      ? body.email.trim().toLowerCase()
      : "";

    const password = body.password;

    if (!name || name.length > 100) {
      return res.status(400).json({
        error: "Enter your full name."
      });
    }

    if (!emailIsValid(email)) {
      return res.status(400).json({
        error: "Enter a valid email address."
      });
    }

    if (
      typeof password !== "string" ||
      password.length < 8 ||
      password.length > 128 ||
      Buffer.byteLength(password, "utf8") > 128
    ) {
      return res.status(400).json({
        error: "Password must contain 8 to 128 characters."
      });
    }

    if (password !== body.confirmPassword) {
      return res.status(400).json({
        error: "Passwords do not match."
      });
    }

    const db = readDB();

    if (db.users[email]) {
      return res.status(409).json({
        error: "This email is already registered."
      });
    }

    const salt = crypto.randomBytes(16).toString("hex");

    const passwordHash = await scrypt(password, salt, 64);

    const latestDB = readDB();

    if (latestDB.users[email]) {
      return res.status(409).json({
        error: "This email is already registered."
      });
    }

    const user = {
      id: crypto.randomUUID(),
      name,
      email,
      passwordSalt: salt,
      passwordHash: passwordHash.toString("hex")
    };

    latestDB.users[email] = user;

    latestDB.accounts[user.id] =
      Object.keys(latestDB.users).length === 1 &&
      latestDB.legacyData
        ? normalizeAccount(latestDB.legacyData)
        : defaults();

    if (Object.keys(latestDB.users).length === 1) {
      delete latestDB.legacyData;
    }

    writeDB(latestDB);

    res.status(201).json({
      message: "Account created successfully. Please log in."
    });

  } catch (error) {
    next(error);
  }
});

// Login
app.post("/api/auth/login", async (req, res, next) => {
  try {
    const body = req.body || {};

    const email = typeof body.email === "string"
      ? body.email.trim().toLowerCase()
      : "";

    const password = body.password;

    if (
      !emailIsValid(email) ||
      typeof password !== "string" ||
      password.length > 128
    ) {
      return res.status(400).json({
        error: "Enter a valid email and password."
      });
    }

    const db = readDB();
    const user = db.users[email];

    if (!user) {
      return res.status(401).json({
        error: "Email or password is incorrect."
      });
    }

    const candidate = await scrypt(password, user.passwordSalt, 64);

    const storedHash = Buffer.from(user.passwordHash, "hex");

    if (
      storedHash.length !== candidate.length ||
      !crypto.timingSafeEqual(candidate, storedHash)
    ) {
      return res.status(401).json({
        error: "Email or password is incorrect."
      });
    }

    const latestDB = readDB();
    const currentUser = latestDB.users[email];

    if (
      !currentUser ||
      currentUser.id !== user.id ||
      currentUser.passwordHash !== user.passwordHash
    ) {
      return res.status(401).json({
        error: "Login failed. Please try again."
      });
    }

    createSession(
      latestDB,
      currentUser,
      res,
      body.rememberMe === true
    );

    res.json({
      message: "Login successful.",
      user: {
        name: currentUser.name,
        email: currentUser.email
      }
    });

  } catch (error) {
    next(error);
  }
});

// Current logged-in user
app.get("/api/auth/me", requireAuth, (req, res) => {
  res.json({
    name: req.auth.user.name,
    email: req.auth.user.email
  });
});

// Logout
app.post("/api/auth/logout", (req, res) => {
  const token = getSessionToken(req);
  const db = readDB();

  if (token && /^[a-f0-9]{64}$/.test(token)) {
    delete db.sessions[sessionHash(token)];
    writeDB(db);
  }

  res.clearCookie(SESSION_COOKIE, cookieOptions);

  res.json({
    message: "Logged out successfully."
  });
});

// ================= DASHBOARD =================

function serveDashboard(req, res) {
  const token = getSessionToken(req);

  if (!token || !/^[a-f0-9]{64}$/.test(token)) {
    return res.redirect("/login.html");
  }

  const db = readDB();
  const session = db.sessions[sessionHash(token)];

  const validUser = session &&
    session.expiresAt > Date.now() &&
    Object.values(db.users).some(
      user => user.id === session.userId
    ) &&
    Boolean(db.accounts[session.userId]);

  if (!validUser) {
    return res.redirect("/login.html");
  }

  res.set("Cache-Control", "no-store");

  res.sendFile(path.join(__dirname, "public", "index.html"));
}

app.get("/", serveDashboard);
app.get("/index.html", serveDashboard);

app.use(express.static(path.join(__dirname, "public")));

// ================= EXPENSE CALCULATIONS =================

function computeBalances(account) {
  const people = account.trip.people;
  const totalSpent = account.expenses.reduce(
    (sum, expense) => sum + num(expense.amt),
    0
  );

  const share = people.length ? totalSpent / people.length : 0;

  const paidBy = {};

  people.forEach(person => {
    paidBy[person] = 0;
  });

  account.expenses.forEach(expense => {
    if (people.includes(expense.paidBy)) {
      paidBy[expense.paidBy] += num(expense.amt);
    }
  });

  const balances = {};

  people.forEach(person => {
    balances[person] = paidBy[person] - share;
  });

  const creditors = [];
  const debtors = [];

  people.forEach(person => {
    if (balances[person] > 0.001) {
      creditors.push([person, balances[person]]);
    } else if (balances[person] < -0.001) {
      debtors.push([person, -balances[person]]);
    }
  });

  const transfers = [];

  let ci = 0;
  let di = 0;

  while (ci < creditors.length && di < debtors.length) {
    const [creditor, creditAmount] = creditors[ci];
    const [debtor, debtAmount] = debtors[di];

    const amount = Math.min(creditAmount, debtAmount);

    if (amount > 0) {
      transfers.push({
        from: debtor,
        to: creditor,
        amount: Number(amount.toFixed(2))
      });
    }

    creditors[ci][1] -= amount;
    debtors[di][1] -= amount;

    if (creditors[ci][1] < 0.001) ci++;
    if (debtors[di][1] < 0.001) di++;
  }

  return {
    totalSpent,
    share,
    balances,
    transfers
  };
}

// ================= DATA API =================

// Get user data
app.get("/api/data", requireAuth, (req, res) => {
  const account = getAccount(req);

  res.json({
    trip: account.trip,
    plan: account.plan,
    expenses: account.expenses,
    balances: computeBalances(account)
  });
});

// Dashboard summary
app.get("/api/summary", requireAuth, (req, res) => {
  const account = getAccount(req);

  const totalSpent = account.expenses.reduce(
    (sum, expense) => sum + num(expense.amt),
    0
  );

  const remain = account.trip.budget - totalSpent;

  const categoryTotals = Object.values(account.plan)
    .reduce((sum, amount) => sum + num(amount), 0);

  res.json({
    totalSpent,
    remain,
    categoryTotals,
    ...computeBalances(account)
  });
});

// ================= TRIP MANAGEMENT =================

app.put("/api/trip", requireAuth, (req, res) => {
  const body = req.body || {};
  const account = getAccount(req);

  if (
    body.cur !== undefined &&
    !CURRENCIES.includes(body.cur)
  ) {
    return res.status(400).json({
      error: "Invalid currency."
    });
  }

  if (
    body.days !== undefined &&
    (!Number.isInteger(Number(body.days)) ||
      Number(body.days) < 1 ||
      Number(body.days) > 365)
  ) {
    return res.status(400).json({
      error: "Trip duration must be between 1 and 365 days."
    });
  }

  if (
    body.budget !== undefined &&
    (!Number.isFinite(Number(body.budget)) ||
      Number(body.budget) < 0)
  ) {
    return res.status(400).json({
      error: "Enter a valid budget."
    });
  }

  if (body.dest !== undefined) {
    account.trip.dest = String(body.dest).trim().slice(0, 80);
  }

  if (body.days !== undefined) {
    account.trip.days = Number(body.days);
  }

  if (body.budget !== undefined) {
    account.trip.budget = Number(body.budget);
  }

  if (body.cur !== undefined) {
    account.trip.cur = body.cur;
  }

  if (body.people !== undefined) {
    const people = Array.isArray(body.people)
      ? body.people
      : [body.people];

    const cleanedPeople = [...new Set(
      people
        .filter(person => typeof person === "string")
        .map(person => person.trim().slice(0, 80))
        .filter(Boolean)
    )];

    if (!cleanedPeople.length || cleanedPeople.length > 50) {
      return res.status(400).json({
        error: "Enter between 1 and 50 valid travellers."
      });
    }

    account.trip.people = cleanedPeople;
  }

  req.auth.db.accounts[req.auth.user.id] = account;

  writeDB(req.auth.db);

  res.json(account.trip);
});

// ================= BUDGET PLANNING =================

app.put("/api/plan", requireAuth, (req, res) => {
  const account = getAccount(req);

  for (const category of CATS) {
    if (req.body && category in req.body) {
      account.plan[category] = num(req.body[category]);
    }
  }

  req.auth.db.accounts[req.auth.user.id] = account;

  writeDB(req.auth.db);

  res.json(account.plan);
});

// ================= EXPENSE MANAGEMENT =================

// Add expense
app.post("/api/expenses", requireAuth, (req, res) => {
  const { cat, note, amt, paidBy, date } = req.body || {};

  if (!CATS.includes(cat)) {
    return res.status(400).json({
      error: "Select a valid expense category."
    });
  }

  if (
    typeof amt !== "number" ||
    !Number.isFinite(amt) ||
    amt <= 0
  ) {
    return res.status(400).json({
      error: "Enter a valid expense amount."
    });
  }

  const account = getAccount(req);

  const paid = String(
    paidBy || account.trip.people[0] || ""
  ).trim();

  if (!account.trip.people.includes(paid)) {
    return res.status(400).json({
      error: "Select a valid traveller."
    });
  }

  const expense = {
    id: crypto.randomUUID(),
    cat,
    note: String(note || "").trim().slice(0, 100),
    amt,
    paidBy: paid,
    date: date || new Date().toISOString().slice(0, 10)
  };

  account.expenses.push(expense);

  req.auth.db.accounts[req.auth.user.id] = account;

  writeDB(req.auth.db);

  res.status(201).json(expense);
});

// Edit expense
app.put("/api/expenses/:id", requireAuth, (req, res) => {
  const account = getAccount(req);

  const index = account.expenses.findIndex(
    expense => String(expense.id) === req.params.id
  );

  if (index === -1) {
    return res.status(404).json({
      error: "Expense not found."
    });
  }

  const body = req.body || {};
  const expense = account.expenses[index];

  if (body.cat !== undefined) {
    if (!CATS.includes(body.cat)) {
      return res.status(400).json({
        error: "Invalid expense category."
      });
    }

    expense.cat = body.cat;
  }

  if (body.amt !== undefined) {
    if (
      typeof body.amt !== "number" ||
      !Number.isFinite(body.amt) ||
      body.amt <= 0
    ) {
      return res.status(400).json({
        error: "Enter a valid amount."
      });
    }

    expense.amt = body.amt;
  }

  if (body.note !== undefined) {
    expense.note = String(body.note).trim().slice(0, 100);
  }

  if (body.paidBy !== undefined) {
    if (!account.trip.people.includes(body.paidBy)) {
      return res.status(400).json({
        error: "Invalid traveller."
      });
    }

    expense.paidBy = body.paidBy;
  }

  if (body.date !== undefined) {
    if (typeof body.date !== "string") {
      return res.status(400).json({
        error: "Invalid date."
      });
    }

    expense.date = body.date.slice(0, 100);
  }

  req.auth.db.accounts[req.auth.user.id] = account;

  writeDB(req.auth.db);

  res.json(expense);
});

// Delete expense
app.delete("/api/expenses/:id", requireAuth, (req, res) => {
  const account = getAccount(req);

  const before = account.expenses.length;

  account.expenses = account.expenses.filter(
    expense => String(expense.id) !== req.params.id
  );

  if (account.expenses.length === before) {
    return res.status(404).json({
      error: "Expense not found."
    });
  }

  req.auth.db.accounts[req.auth.user.id] = account;

  writeDB(req.auth.db);

  res.json({
    message: "Expense deleted successfully."
  });
});

// ================= RESET DATA =================

app.delete("/api/reset", requireAuth, (req, res) => {
  req.auth.db.accounts[req.auth.user.id] = defaults();

  writeDB(req.auth.db);

  res.json({
    message: "Your trip data has been reset."
  });
});

// ================= EXPORT CSV =================

app.get("/api/export", requireAuth, (req, res) => {
  const account = getAccount(req);

  const rows = [
    ["Category", "Description", "Amount", "Paid By", "Date"]
  ];

  function escapeCSV(value) {
    let text = String(value ?? "");

    // Prevent spreadsheet formula injection
    if (/^[\s]*[=+\-@\t\r]/.test(text)) {
      text = "'" + text;
    }

    return `"${text.replace(/"/g, '""')}"`;
  }

  account.expenses.forEach(expense => {
    rows.push([
      expense.cat,
      expense.note || "",
      expense.amt,
      expense.paidBy || "",
      expense.date || ""
    ]);
  });

  const csv = rows
    .map(row => row.map(escapeCSV).join(","))
    .join("\r\n");

  res.type("text/csv; charset=utf-8");

  res.attachment("travel-budget-expenses.csv");

  res.send("\uFEFF" + csv);
});

// ================= ERROR HANDLING =================

app.use((req, res) => {
  res.status(404).json({
    error: "The requested page or API was not found."
  });
});

app.use((error, req, res, next) => {
  console.error("Server error:", error);

  if (res.headersSent) {
    return next(error);
  }

  res.status(500).json({
    error: "An unexpected server error occurred."
  });
});

// ================= START SERVER =================

if (require.main === module) {
  app.listen(PORT, () => {
    console.log("----------------------------------");
    console.log(" Travel Budget Planner");
    console.log("----------------------------------");
    console.log(` Server running at http://localhost:${PORT}`);
    console.log(" Authentication: Enabled");
    console.log(" Expense Management: Enabled");
    console.log(" Account Security: Enabled");
    console.log("----------------------------------");
  });
}

module.exports = app;
