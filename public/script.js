const CATS = ["Transport","Stay","Food","Activities","Shopping","Other"];
const $ = id => document.getElementById(id);
let state = null;
let chart = null;

function peopleOptions() {
  const people = state?.trip?.people;
  const arr = Array.isArray(people) ? people : ["Alice", "Bob"];
  return arr.map(p => `<option value="${esc(p)}">${esc(p)}</option>`).join("");
}

const DEF_PEOPLE = ["Alice", "Bob"];

function esc(s) {
  return s.replace(/[&<>"']/g, c => ({"&":"&amp;","<":"&lt;",">":"&gt;",'"':"&quot;","'":"&#39;"}[c]));
}

const money = n => state.trip.cur + Math.round(n).toLocaleString();
const num = v => Math.max(0, parseFloat(v) || 0);
const spentIn = c => state.expenses.filter(e => e.cat === c).reduce((s,e) => s + e.amt, 0);
const categoryFilterOptions = () => CATS.map(c => `<button class="catFilter${c === "All" ? " active" : ""}" data-cat="${c}">${c}</button>`).join("");

const debounce = (fn, ms = 400) => { let t; return (...a) => { clearTimeout(t); t = setTimeout(() => fn(...a), ms); }; };

function readTrip(){
  const t = state.trip;
  t.dest = $("dest").value; t.days = Math.max(1, num($("days").value));
  t.people = $("people").value.split(",").map(s => s.trim()).filter(Boolean);
  t.budget = num($("budget").value);
  t.cur = $("currency").value;
}
function writeTrip(){
  const t = state.trip;
  $("dest").value = t.dest; $("days").value = t.days;
  const peopleInput = $("people");
  if (Array.isArray(t.people)) peopleInput.value = t.people.join(",");
  else peopleInput.value = t.people || "";
  $("budget").value = t.budget; $("currency").value = t.cur;
}

const showLoading = () => { $("loading").style.display = "block"; $("error").style.display = "none"; };
const hideLoading = () => { $("loading").style.display = "none"; };
const showError = (msg) => { $("error").textContent = msg; $("error").style.display = "block"; hideLoading(); };
const clearError = () => { $("error").style.display = "none"; };

const savePlan = debounce(() => {
  showLoading();
  api("/api/plan", "PUT", state.plan).then(() => renderAll()).catch(e => { showError(e.message); renderAll(); });
}, 400);
const saveTrip = debounce(() => {
  showLoading();
  api("/api/trip", "PUT", state.trip).then(() => renderAll()).catch(e => { showError(e.message); renderAll(); });
}, 400);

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

  // Render category chart
  const catData = CATS.map(c => {
    const planned = state.plan[c], spent = spentIn(c);
    return { c, spent, planned: planned || 0 };
  });
  renderChart(catData);
}

function renderChart(data) {
  const canvas = $("catChart");
  const ctx = canvas.getContext("2d");
  ctx.clearRect(0, 0, canvas.width, canvas.height);
  const barWidth = 40;
  const gap = 20;
  let x = gap;
  const maxPlanned = Math.max(...data.map(d => d.planned)) || 1;
  const maxSpent = Math.max(...data.map(d => d.spent)) || 1;
  const heightRatio = (canvas.height - 40) / Math.max(maxPlanned, maxSpent);
  
  data.forEach((d, i) => {
    const plannedHeight = d.planned * heightRatio;
    const spentHeight = d.spent * heightRatio;
    const categoryX = x + i * (barWidth + gap);
    
    // Planned bar (light)
    ctx.fillStyle = "#d5e1e8";
    ctx.fillRect(categoryX, canvas.height - plannedHeight, barWidth, plannedHeight);
    
    // Spent bar (primary)
    ctx.fillStyle = "#0e7490";
    ctx.fillRect(categoryX, canvas.height - spentHeight, barWidth, spentHeight);
    
    // Label
    ctx.fillStyle = "#12232e";
    ctx.font = "bold 11px system-ui, sans-serif";
    ctx.textAlign = "center";
    ctx.fillText(d.cat, categoryX + barWidth/2, canvas.height + 15);
    
    // Value text
    ctx.fillStyle = "#12232e";
    ctx.font = "10px system-ui, sans-serif";
    ctx.textAlign = "center";
    ctx.fillText(money(d.spent), categoryX + barWidth/2, canvas.height - spentHeight - 5);
    
    x = categoryX + barWidth + gap;
  });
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
  
  // Render balances summary
  const people = t.people || DEF_PEOPLE;
  const totalSpent = state.expenses.reduce((s, e) => s + e.amt, 0);
  const share = totalSpent / people.length;
  const paidBy = {};
  people.forEach(p => { paidBy[p] = 0; });
  state.expenses.forEach(e => { if (people.includes(e.paidBy)) paidBy[e.paidBy] += e.amt; });
  const balances = {};
  people.forEach(p => { balances[p] = paidBy[p] - share; });
  
  let balancesHTML = `<div style="margin-top:.5rem"><strong>Who owes whom</strong><br>`;
  const creditors = []; const debtors = [];
  people.forEach(p => { if (balances[p] > 0) creditors.push(`${p}: ${money(balances[p])}`); });
  people.forEach(p => { if (balances[p] < 0) debtors.push(`${p}: ${money(-balances[p])}`); });
  balancesHTML += creditors.length ? `<div style="margin:.25rem 0">Owed by: ${creditors.join(", ")}</div>` : "";
  balancesHTML += debtors.length ? `<div style="margin:.25rem 0">Owes: ${debtors.join(", ")}</div>` : "";
  balancesHTML += `</div>`;
  $("balances").innerHTML = balancesHTML;
}

function renderList(filterCat = "All", searchText = ""){
  const filtered = searchText ?
    state.expenses.filter(e => e.note.toLowerCase().includes(searchText.toLowerCase())) :
    state.expenses;
  const toRender = filterCat !== "All" ?
    filtered.filter(e => e.cat === filterCat) :
    filtered;
  
  $("empty").style.display = toRender.length ? "none" : "block";
  $("list").innerHTML = toRender.map(e =>
    `<li><span>${esc(e.note || "Expense")}<br><small>${e.cat}</small></span>
     <span>${money(e.amt)} by ${e.paidBy || "?"} ${e.date ? `(on ${e.date})` : ""} <button data-id="${e.id}" aria-label="Delete expense">✕</button> <button data-id="${e.id}" aria-label="Edit expense">✎</button></span></li>`
  ).join("");
  
  // Category filter buttons
  const catFilters = $("catFilters");
  catFilters.innerHTML = categoryFilterOptions();
  catFilters.querySelectorAll(".catFilter").forEach(b => {
    b.addEventListener("click", () => {
      document.querySelectorAll(".catFilter").forEach(x => x.classList.remove("active"));
      b.classList.add("active");
      renderList(b.dataset.cat, $("expSearch").value);
    });
  });
  
  $("list").querySelectorAll("button").forEach(b => b.addEventListener("click", async () => {
    const id = b.dataset.id;
    if (b.textContent === "✎") {
      try {
        const exp = state.expenses.find(e => String(e.id) === id);
        const newNote = prompt("What for?", exp.note || "");
        const newAmt = prompt("Amount", exp.amt);
        const newPaidBy = prompt("Paid by?", exp.paidBy || "");
        const newDate = prompt("Date (YYYY-MM-DD)", exp.date || "");
        if (newNote === null && newAmt === null && newDate === null) return;
        await api("/api/expenses/" + id, "PUT", {
          cat: exp.cat, note: newNote.trim(), amt: num(newAmt), paidBy: newPaidBy || exp.paidBy, date: newDate || exp.date
        });
        await init();
      } catch (e) { showMsg(e.message); }
    } else {
      try {
        await api("/api/expenses/" + id, "DELETE");
        state.expenses = state.expenses.filter(e => e.id != id);
        renderAll();
      } catch (e) { showMsg(e.message); }
    }
  }));
}

function renderAll(){ renderCats(); renderSummary(); renderList(); }

$("eCat").innerHTML = CATS.map(c => `<option>${c}</option>`).join("");
$("ePaidBy").innerHTML = peopleOptions();
["dest","days","people","budget","currency"].forEach(id =>
  $(id).addEventListener("input", () => { readTrip(); saveTrip(); renderAll(); }));

$("expSearch").addEventListener("input", (e) => { renderList($(".catFilters") ? ".catFilter.active" : "All", e.target.value); });

$("addBtn").addEventListener("click", async () => {
  try {
    showLoading();
    const exp = await api("/api/expenses", "POST", {
      cat: $("eCat").value, note: $("eNote").value.trim(), amt: num($("eAmt").value), paidBy: $("ePaidBy").value || "Alice", date: $("eDate").value || ""
    });
    state.expenses.push(exp);
    $("eNote").value = ""; $("eAmt").value = "";
    renderAll();
    hideLoading();
  } catch (e) { showError(e.message); renderAll(); }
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
  showLoading();
  await api("/api/reset", "DELETE");
  await init();
  hideLoading();
});

async function init(){
  try {
    showLoading();
    state = await api("/api/data");
    writeTrip(); renderAll();
    hideLoading();
  } catch (e) {
    showError("Cannot reach the server. Run `npm start` and open http://localhost:3000");
  }
}
init();
