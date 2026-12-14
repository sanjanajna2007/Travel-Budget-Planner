const CATS = ["Transport","Stay","Food","Activities","Shopping","Other"];
const $ = id => document.getElementById(id);
let state = null;

// ---- API helper ----
async function api(url, method = "GET", body) {
  const res = await fetch(url, {
    method,
    headers: { "Content-Type": "application/json" },
    body: body ? JSON.stringify(body) : undefined
  });
  const data = await res.json();
  if (!res.ok) throw new Error(data.error || "Request failed");
  return data;
}
const showMsg = t => { $("msg").textContent = t; };

const money = n => state.trip.cur + Math.round(n).toLocaleString();
const num = v => Math.max(0, parseFloat(v) || 0);
const spentIn = c => state.expenses.filter(e => e.cat === c).reduce((s,e) => s + e.amt, 0);
const esc = s => s.replace(/[&<>"']/g, c => ({"&":"&amp;","<":"&lt;",">":"&gt;",'"':"&quot;","'":"&#39;"}[c]));
const debounce = (fn, ms = 400) => { let t; return (...a) => { clearTimeout(t); t = setTimeout(() => fn(...a), ms); }; };

function readTrip(){
  const t = state.trip;
  t.dest = $("dest").value; t.days = Math.max(1, num($("days").value));
  t.people = Math.max(1, num($("people").value)); t.budget = num($("budget").value);
  t.cur = $("currency").value;
}
function writeTrip(){
  const t = state.trip;
  $("dest").value = t.dest; $("days").value = t.days; $("people").value = t.people;
  $("budget").value = t.budget; $("currency").value = t.cur;
}

const savePlan = debounce(() => api("/api/plan", "PUT", state.plan).catch(e => showMsg(e.message)));
const saveTrip = debounce(() => api("/api/trip", "PUT", state.trip).catch(e => showMsg(e.message)));

function renderCats(){
  $("cats").innerHTML = CATS.map(c => {
    const planned = state.plan[c], spent = spentIn(c);
    const pct = planned ? Math.min(100, spent / planned * 100) : (spent ? 100 : 0);
    return `<div class="cat">
      <div class="name">${c}<small>Spent ${money(spent)}</small>
        <div class="mini"><i class="${spent > planned ? "over" : ""}" style="width:${pct}%"></i></div></div>
      <label>Planned <input type="number" min="0" data-cat="${c}" value="${planned}"></label>
      <div>${planned - spent >= 0 ? "Left" : "Over by"}<br><strong>${money(Math.abs(planned - spent))}</strong></div>
    </div>`;
  }).join("");
  $("cats").querySelectorAll("input").forEach(i => i.addEventListener("input", () => {
    state.plan[i.dataset.cat] = num(i.value); savePlan(); renderSummary();
  }));
}

function renderSummary(){
  const t = state.trip;
  const planned = Object.values(state.plan).reduce((a,b) => a + b, 0);
  const spent = state.expenses.reduce((s,e) => s + e.amt, 0);
  const remain = t.budget - spent;
  $("sBudget").textContent = money(t.budget);
  $("sPlanned").textContent = money(planned);
  $("sSpent").textContent = money(spent);
  $("sRemain").textContent = money(remain);
  $("sDay").textContent = money(t.budget / t.days);
  $("sPerson").textContent = money(t.budget / t.people);
  $("remainBox").className = "stat " + (remain < 0 ? "over" : "ok");
  const pct = t.budget ? Math.min(100, spent / t.budget * 100) : 0;
  const bar = $("bar");
  bar.style.width = pct + "%";
  bar.className = spent > t.budget ? "over" : pct >= 80 ? "warn" : "";
  let msg = `You've used ${pct.toFixed(0)}% of your budget.`;
  if (spent > t.budget) msg = `You're over budget by ${money(spent - t.budget)}. Cut a category or raise the total.`;
  else if (planned > t.budget) msg = `Your category plan is ${money(planned - t.budget)} above your total budget.`;
  showMsg(msg);
}

function renderList(){
  $("empty").style.display = state.expenses.length ? "none" : "block";
  $("list").innerHTML = state.expenses.map(e =>
    `<li><span>${esc(e.note || "Expense")}<br><small>${e.cat}</small></span>
     <span>${money(e.amt)} <button data-id="${e.id}" aria-label="Delete expense">✕</button></span></li>`
  ).join("");
  $("list").querySelectorAll("button").forEach(b => b.addEventListener("click", async () => {
    try {
      await api("/api/expenses/" + b.dataset.id, "DELETE");
      state.expenses = state.expenses.filter(e => e.id != b.dataset.id);
      renderAll();
    } catch (e) { showMsg(e.message); }
  }));
}

function renderAll(){ renderCats(); renderSummary(); renderList(); }

$("eCat").innerHTML = CATS.map(c => `<option>${c}</option>`).join("");
["dest","days","people","budget","currency"].forEach(id =>
  $(id).addEventListener("input", () => { readTrip(); saveTrip(); renderAll(); }));

$("addBtn").addEventListener("click", async () => {
  try {
    const exp = await api("/api/expenses", "POST", {
      cat: $("eCat").value, note: $("eNote").value.trim(), amt: num($("eAmt").value)
    });
    state.expenses.push(exp);
    $("eNote").value = ""; $("eAmt").value = "";
    renderAll();
  } catch (e) { showMsg(e.message); }
});

$("csvBtn").addEventListener("click", async () => {
  try {
    const response = await fetch("/api/export");
    if (response.status === 401) return window.location.replace("/login.html");
    if (!response.ok) throw new Error("Could not export your expenses.");
    const url = URL.createObjectURL(await response.blob());
    const link = document.createElement("a");
    link.href = url;
    link.download = "trip-expenses.csv";
    link.click();
    URL.revokeObjectURL(url);
  } catch (e) { showMsg(e.message); }
});

$("resetBtn").addEventListener("click", async () => {
  if (!confirm("Delete your trip, plan and all expenses?")) return;
  try {
    await api("/api/reset", "DELETE");
    await init();
  } catch (e) { showMsg(e.message); }
});

api("/api/auth/me").then(user => {
  $("welcome").textContent = `Signed in as ${user.name}`;
}).catch(e => {
  if (e.message === "Please log in to continue.") window.location.replace("/login.html");
  else showMsg(e.message);
});

$("logoutBtn").addEventListener("click", async () => {
  try {
    await api("/api/auth/logout", "POST");
    window.location.replace("/login.html");
  } catch (e) { showMsg(e.message); }
});

async function init(){
  try {
    state = await api("/api/data");
    writeTrip(); renderAll();
  } catch (e) {
    if (e.message === "Please log in to continue.") {
      window.location.replace("/login.html");
      return;
    }
    document.body.insertAdjacentHTML("afterbegin",
      `<p style="padding:1rem;background:#c0392b;color:#fff">Cannot reach the server. Run <code>npm start</code> and open http://localhost:3000</p>`);
  }
}
init();
// ===== TRIP SHARING FEATURES =====

function getTripDetails() {
    const t = state.trip;

    const spent = state.expenses.reduce(
        (sum, e) => sum + e.amt, 0
    );

    const planned = Object.values(state.plan).reduce(
        (sum, amount) => sum + amount, 0
    );

    let details = `
TRAVEL BUDGET PLANNER
----------------------

Destination: ${t.dest}
Days: ${t.days}
Travelers: ${t.people}
Total Budget: ${money(t.budget)}

Planned Budget: ${money(planned)}
Total Spent: ${money(spent)}
Remaining Budget: ${money(t.budget - spent)}

EXPENSE DETAILS
----------------
`;

    state.expenses.forEach(e => {
        details += `
${e.cat}: ${e.note} - ${money(e.amt)}
`;
    });

    details += `
----------------------
Have a wonderful trip!
`;

    return details;
}


// WhatsApp Sharing
$("shareWhatsAppBtn").addEventListener("click", () => {
    const details = getTripDetails();

    const url = "https://wa.me/?text=" +
        encodeURIComponent(details);

    window.open(url, "_blank");
});


// Email Sharing
$("shareEmailBtn").addEventListener("click", () => {
    const details = getTripDetails();

    const subject = encodeURIComponent("My Travel Plan");

    const body = encodeURIComponent(details);

    window.location.href =
        `mailto:?subject=${subject}&body=${body}`;
});


// Copy Trip Details
$("copyTripBtn").addEventListener("click", async () => {
    const details = getTripDetails();

    try {
        await navigator.clipboard.writeText(details);
        showMsg("Trip details copied successfully!");
    } catch (error) {
        showMsg("Unable to copy. Please check clipboard permissions.");
    }
});