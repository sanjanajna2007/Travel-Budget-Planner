const assert = require("node:assert/strict");
const fs = require("node:fs");
const os = require("node:os");
const path = require("node:path");
const { after, test } = require("node:test");

const testDirectory = fs.mkdtempSync(path.join(os.tmpdir(), "travel-budget-auth-"));
process.env.DB_FILE = path.join(testDirectory, "db.json");
fs.writeFileSync(process.env.DB_FILE, JSON.stringify({
  trip: { dest: "Saved legacy trip", days: 5, people: 2, budget: 30000, cur: "₹" },
  plan: { Transport: 1200, Stay: 0, Food: 0, Activities: 0, Shopping: 0, Other: 0 },
  expenses: [{ id: 1, cat: "Transport", note: "Old ticket", amt: 1200 }]
}));

const app = require("../server");
let server;
let origin;
let firstUserCookie;
let secondUserCookie;

after(async () => {
  if (server) await new Promise(resolve => server.close(resolve));
  fs.rmSync(testDirectory, { recursive: true, force: true });
  delete process.env.DB_FILE;
});

async function postJson(route, body, cookie) {
  return fetch(`${origin}${route}`, {
    method: "POST",
    headers: {
      "Content-Type": "application/json",
      ...(cookie ? { Cookie: cookie } : {})
    },
    body: JSON.stringify(body),
    redirect: "manual"
  });
}

async function login(email, password) {
  return postJson("/api/auth/login", { email, password });
}

test("registration, private planner data, session access and logout", async () => {
  server = app.listen(0);
  await new Promise(resolve => server.once("listening", resolve));
  origin = `http://127.0.0.1:${server.address().port}`;

  const unauthenticated = await fetch(`${origin}/api/data`);
  assert.equal(unauthenticated.status, 401);
  const unauthenticatedPlanUpdate = await fetch(`${origin}/api/plan`, {
    method: "PUT",
    headers: { "Content-Type": "application/json" },
    body: JSON.stringify({ Food: 500 })
  });
  assert.equal(unauthenticatedPlanUpdate.status, 401);
  for (const page of ["/login.html", "/register.html"]) {
    assert.equal((await fetch(`${origin}${page}`)).status, 200);
  }
  const protectedPage = await fetch(origin, { redirect: "manual" });
  assert.equal(protectedPage.status, 302);
  assert.equal(protectedPage.headers.get("location"), "/login.html");
  assert.equal((await fetch(`${origin}/index.html`, { redirect: "manual" })).status, 302);

  const invalid = await postJson("/api/auth/register", {
    name: "First User",
    email: "not-an-email",
    password: "Very secure 123!",
    confirmPassword: "Very secure 123!"
  });
  assert.equal(invalid.status, 400);

  const password = "Very secure 123!";
  const mismatched = await postJson("/api/auth/register", {
    name: "First User",
    email: "first@example.com",
    password,
    confirmPassword: "a different password"
  });
  assert.equal(mismatched.status, 400);

  const registration = await postJson("/api/auth/register", {
    name: "First User",
    email: "First@example.com",
    password,
    confirmPassword: password
  });
  assert.equal(registration.status, 201);
  const stored = fs.readFileSync(process.env.DB_FILE, "utf8");
  assert.equal(stored.includes(password), false);
  const userRecord = JSON.parse(stored).users["first@example.com"];
  assert.ok(userRecord.passwordSalt);
  assert.ok(userRecord.passwordHash);

  const duplicate = await postJson("/api/auth/register", {
    name: "Someone Else",
    email: "FIRST@example.com",
    password,
    confirmPassword: password
  });
  assert.equal(duplicate.status, 409);

  const wrongPassword = await login("first@example.com", "wrong password");
  assert.equal(wrongPassword.status, 401);

  const firstLogin = await login("FIRST@example.com", password);
  assert.equal(firstLogin.status, 200);
  assert.match(firstLogin.headers.get("set-cookie"), /HttpOnly/i);
  firstUserCookie = firstLogin.headers.get("set-cookie").split(";")[0];
  assert.match(firstLogin.headers.get("set-cookie"), /Max-Age=43200/i);
  const dashboard = await fetch(origin, {
    headers: { Cookie: firstUserCookie },
    redirect: "manual"
  });
  assert.equal(dashboard.status, 200);
  assert.match(dashboard.headers.get("cache-control"), /no-store/i);
  assert.equal((await fetch(`${origin}/index.html`, {
    headers: { Cookie: firstUserCookie }
  })).status, 200);
  const profile = await fetch(`${origin}/api/auth/me`, { headers: { Cookie: firstUserCookie } });
  assert.deepEqual(await profile.json(), { name: "First User", email: "first@example.com" });

  const firstDataResponse = await fetch(`${origin}/api/data`, { headers: { Cookie: firstUserCookie } });
  const firstData = await firstDataResponse.json();
  assert.equal(firstData.trip.dest, "Saved legacy trip");
  assert.equal(firstData.expenses.length, 1);
  const tripUpdate = await fetch(`${origin}/api/trip`, {
    method: "PUT",
    headers: { "Content-Type": "application/json", Cookie: firstUserCookie },
    body: JSON.stringify({ dest: "Kyoto", days: 4, people: 1, budget: 9000, cur: "₹" })
  });
  assert.equal(tripUpdate.status, 200);
  const planUpdate = await fetch(`${origin}/api/plan`, {
    method: "PUT",
    headers: { "Content-Type": "application/json", Cookie: firstUserCookie },
    body: JSON.stringify({ Food: 1800 })
  });
  assert.equal((await planUpdate.json()).Food, 1800);
  const expenseResponse = await postJson("/api/expenses", {
    cat: "Food",
    note: "Dinner",
    amt: 500
  }, firstUserCookie);
  assert.equal(expenseResponse.status, 201);
  const firstExpense = await expenseResponse.json();

  const [secondRegistration, thirdRegistration] = await Promise.all([
    postJson("/api/auth/register", {
      name: "Second User",
      email: "second@example.com",
      password,
      confirmPassword: password
    }),
    postJson("/api/auth/register", {
      name: "Third User",
      email: "third@example.com",
      password,
      confirmPassword: password
    })
  ]);
  assert.equal(secondRegistration.status, 201);
  assert.equal(thirdRegistration.status, 201);
  const concurrentDuplicateResults = await Promise.all([
    postJson("/api/auth/register", {
      name: "Race User",
      email: "race@example.com",
      password,
      confirmPassword: password
    }),
    postJson("/api/auth/register", {
      name: "Race User",
      email: "race@example.com",
      password,
      confirmPassword: password
    })
  ]);
  assert.deepEqual(concurrentDuplicateResults.map(response => response.status).sort(), [201, 409]);
  const secondLogin = await postJson("/api/auth/login", {
    email: "second@example.com",
    password,
    rememberMe: true
  });
  assert.equal(secondLogin.status, 200);
  assert.match(secondLogin.headers.get("set-cookie"), /Max-Age=2592000/i);
  secondUserCookie = secondLogin.headers.get("set-cookie").split(";")[0];
  const secondDataResponse = await fetch(`${origin}/api/data`, { headers: { Cookie: secondUserCookie } });
  const secondData = await secondDataResponse.json();
  assert.equal(secondData.trip.dest, "");
  assert.equal(secondData.expenses.length, 0);

  const csv = await fetch(`${origin}/api/export`, { headers: { Cookie: firstUserCookie } });
  assert.match(await csv.text(), /Dinner/);
  const secondCsv = await fetch(`${origin}/api/export`, { headers: { Cookie: secondUserCookie } });
  assert.doesNotMatch(await secondCsv.text(), /Dinner/);
  const otherUserDelete = await fetch(`${origin}/api/expenses/${firstExpense.id}`, {
    method: "DELETE",
    headers: { Cookie: secondUserCookie }
  });
  assert.equal(otherUserDelete.status, 404);
  const secondTripUpdate = await fetch(`${origin}/api/trip`, {
    method: "PUT",
    headers: { "Content-Type": "application/json", Cookie: secondUserCookie },
    body: JSON.stringify({ dest: "Oslo", days: 3, people: 1, budget: 2000, cur: "€" })
  });
  assert.equal(secondTripUpdate.status, 200);
  const secondReset = await fetch(`${origin}/api/reset`, {
    method: "DELETE",
    headers: { Cookie: secondUserCookie }
  });
  assert.equal(secondReset.status, 200);
  const resetData = await fetch(`${origin}/api/data`, { headers: { Cookie: secondUserCookie } });
  assert.equal((await resetData.json()).trip.dest, "");

  const logout = await postJson("/api/auth/logout", {}, secondUserCookie);
  assert.equal(logout.status, 200);
  const afterLogout = await fetch(`${origin}/api/data`, { headers: { Cookie: secondUserCookie } });
  assert.equal(afterLogout.status, 401);

  const firstDataAfterSecondLogout = await fetch(`${origin}/api/data`, {
    headers: { Cookie: firstUserCookie }
  });
  const preservedFirstData = await firstDataAfterSecondLogout.json();
  assert.equal(preservedFirstData.trip.dest, "Kyoto");
  assert.equal(preservedFirstData.plan.Food, 1800);
  const firstExpenseDelete = await fetch(`${origin}/api/expenses/${firstExpense.id}`, {
    method: "DELETE",
    headers: { Cookie: firstUserCookie }
  });
  assert.equal(firstExpenseDelete.status, 200);
});
