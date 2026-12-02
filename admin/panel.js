const repo = "hosiinabaszadeh84/hakem-zehn-website";
const workflowApi = `https://api.github.com/repos/${repo}/actions/workflows/`;
const sheetStorageKey = "hakem-admin-private-sheet";
const pageSize = 20;
const maxBytes = 5 * 1024 * 1024;
const headers = ["کد ثبت", "شناسهٔ پژوهشی تصادفی", "روز نسبی مسیر", "دستهٔ محرک", "شدت ثبت‌شده", "نوع رخداد"];
const identifier = /^[a-f0-9]{32}$/;
const kinds = new Map([
  ["CONTEXT_REPORTED", "گزارش موقعیت"], ["URGE", "وسوسه"], ["TRIGGER_ENCOUNTERED", "برخورد با محرک"],
  ["NEAR_SLIP", "نزدیک به لغزش"], ["RESISTED_PRESSURE", "مقاومت در برابر فشار"], ["LAPSE", "لغزش"],
]);
const triggers = new Map([
  ["loneliness", "تنهایی"], ["fatigue", "خستگی"], ["stress", "استرس"], ["boredom", "بی‌حوصلگی"],
  ["online", "محتوای آنلاین"], ["hunger", "گرسنگی"], ["anger", "عصبانیت"], ["none", "بدون محرک"],
]);
const counts = new Intl.NumberFormat("fa-IR");
const decimals = new Intl.NumberFormat("fa-IR", { maximumFractionDigits: 1 });
const dates = new Intl.DateTimeFormat("fa-IR", { dateStyle: "medium", timeStyle: "short", timeZone: "Asia/Tehran" });
const byId = id => document.getElementById(id);
let sheet;
let records = [];
let page = 1;
let importSequence = 0;

function parseSheetUrl(value) {
  try {
    const url = new URL(value);
    if (url.origin !== "https://docs.google.com" || url.username || url.password) return null;
    const match = url.pathname.match(/^\/spreadsheets\/d\/([\w-]{10,120})(?:\/(?:edit|view|preview|export))?\/?$/);
    if (!match) return null;
    const gid = new URLSearchParams(url.hash.slice(1)).get("gid") || url.searchParams.get("gid");
    const validGid = /^\d{1,15}$/.test(gid || "") ? gid : "";
    const base = `https://docs.google.com/spreadsheets/d/${match[1]}`;
    return {
      href: base + "/edit" + (validGid ? "#gid=" + validGid : ""),
      csv: base + "/export?format=csv" + (validGid ? "&gid=" + validGid : ""),
    };
  } catch {
    return null;
  }
}

function storageGet(storage, key) {
  try { return window[storage].getItem(key); } catch { return null; }
}

function storageSet(storage, key, value) {
  try {
    if (value) window[storage].setItem(key, value);
    else window[storage].removeItem(key);
  } catch { /* The link still works during the current page view. */ }
}

function showSheet(link) {
  sheet = link;
  byId("sheet-status").textContent = sheet ? "لینک شیت برای این صفحه آماده است." : "لینک شیت برای این مرورگر تنظیم نشده.";
  byId("sheet-open").hidden = !sheet;
  byId("sheet-download").hidden = !sheet;
  byId("sheet-settings").textContent = sheet ? "ویرایش لینک" : "تنظیم لینک شیت";
  if (sheet) {
    byId("sheet-open").href = sheet.href;
    byId("sheet-download").href = sheet.csv;
  } else {
    byId("sheet-open").removeAttribute("href");
    byId("sheet-download").removeAttribute("href");
  }
}

const linkFromFragment = parseSheetUrl(new URLSearchParams(location.hash.slice(1)).get("sheet"));
if (linkFromFragment) {
  storageSet("sessionStorage", sheetStorageKey, linkFromFragment.href);
  history.replaceState(null, "", location.pathname + location.search);
}
showSheet(linkFromFragment || parseSheetUrl(storageGet("sessionStorage", sheetStorageKey)) ||
  parseSheetUrl(storageGet("localStorage", sheetStorageKey)));

const sheetDialog = byId("sheet-dialog");
byId("sheet-settings").addEventListener("click", () => {
  byId("sheet-link-input").value = sheet?.href || "";
  byId("sheet-remember").checked = Boolean(storageGet("localStorage", sheetStorageKey));
  byId("sheet-remove").hidden = !sheet;
  byId("sheet-error").hidden = true;
  sheetDialog.showModal();
});
byId("sheet-cancel").addEventListener("click", () => sheetDialog.close());
byId("sheet-form").addEventListener("submit", event => {
  event.preventDefault();
  const parsed = parseSheetUrl(byId("sheet-link-input").value.trim());
  if (!parsed) {
    byId("sheet-error").textContent = "آدرس کامل یک شیت در docs.google.com را وارد کن.";
    byId("sheet-error").hidden = false;
    byId("sheet-link-input").focus();
    return;
  }
  storageSet("sessionStorage", sheetStorageKey, parsed.href);
  storageSet("localStorage", sheetStorageKey, byId("sheet-remember").checked ? parsed.href : null);
  showSheet(parsed);
  sheetDialog.close();
});
byId("sheet-remove").addEventListener("click", () => {
  storageSet("sessionStorage", sheetStorageKey, null);
  storageSet("localStorage", sheetStorageKey, null);
  showSheet(null);
  sheetDialog.close();
});

function parseCsv(text) {
  const rows = [];
  let row = [];
  let field = "";
  let quoted = false;
  let closed = false;
  const input = text.replace(/^\uFEFF/, "");
  const pushField = () => { row.push(field); field = ""; closed = false; };
  const pushRow = () => {
    pushField();
    if (row.some(value => value.trim())) rows.push(row);
    row = [];
  };
  for (let index = 0; index < input.length; index++) {
    const char = input[index];
    if (quoted) {
      if (char !== '"') field += char;
      else if (input[index + 1] === '"') { field += '"'; index++; }
      else { quoted = false; closed = true; }
    } else if (char === ",") pushField();
    else if (char === "\r" || char === "\n") {
      if (char === "\r" && input[index + 1] === "\n") index++;
      pushRow();
    } else if (char === '"' && !field && !closed) quoted = true;
    else if (closed || char === '"') throw new Error("ساختار CSV معتبر نیست.");
    else field += char;
  }
  if (quoted) throw new Error("ساختار CSV ناقص است.");
  if (row.length || field || closed) pushRow();
  return rows;
}

function readResearch(text) {
  const [header, ...rows] = parseCsv(text);
  if (!header || header.length !== headers.length || headers.some((label, index) => header[index].trim() !== label)) {
    throw new Error("ستون‌ها با تب «ثبت پژوهش» هم‌خوان نیستند. خروجی CSV همان تب را انتخاب کن.");
  }
  const seen = new Set();
  const valid = [];
  let ignored = 0;
  for (const row of rows) {
    const [id, participant, rawDay, trigger, rawIntensity, kind] = row.map(value => value.trim());
    const day = Number(rawDay);
    const intensity = rawIntensity === "" ? null : Number(rawIntensity);
    if (row.length !== headers.length || !identifier.test(id) || !identifier.test(participant) ||
        !/^\d+$/.test(rawDay) || !Number.isSafeInteger(day) || day < 1 || !kinds.has(kind) ||
        (trigger !== "" && !triggers.has(trigger)) ||
        (intensity !== null && (!/^\d+$/.test(rawIntensity) || intensity < 0 || intensity > 10)) || seen.has(id)) {
      ignored++;
      continue;
    }
    seen.add(id);
    valid.push({ id, participant, day, trigger, intensity, kind });
  }
  return { valid, ignored };
}

function fillOptions(element, choices) {
  for (const [value, label] of choices) element.add(new Option(label, value));
}
fillOptions(byId("kind-filter"), kinds);
fillOptions(byId("trigger-filter"), [...triggers, ["unrecorded", "ثبت نشده"]]);

function cell(value, code = false) {
  const td = document.createElement("td");
  const content = code ? document.createElement("code") : td;
  content.textContent = value;
  if (code) td.append(content);
  return td;
}

function renderChart(rows) {
  const totals = new Map([...kinds.keys()].map(kind => [kind, 0]));
  for (const record of rows) totals.set(record.kind, totals.get(record.kind) + 1);
  const items = [...kinds].map(([kind, label]) => {
    const item = document.createElement("li");
    const name = document.createElement("span");
    name.textContent = label;
    const bar = document.createElement("progress");
    bar.max = Math.max(1, rows.length);
    bar.value = totals.get(kind);
    bar.setAttribute("aria-label", label);
    const count = document.createElement("span");
    count.textContent = counts.format(bar.value);
    item.append(name, bar, count);
    return item;
  });
  byId("chart-bars").replaceChildren(...items);
}

function renderResults() {
  const kind = byId("kind-filter").value;
  const trigger = byId("trigger-filter").value;
  const filtered = records.filter(record =>
    (!kind || record.kind === kind) && (!trigger || (record.trigger || "unrecorded") === trigger));
  const participants = new Set(filtered.map(record => record.participant));
  const values = filtered.flatMap(record => record.intensity === null ? [] : [record.intensity]);
  byId("total-count").textContent = counts.format(filtered.length);
  byId("participant-count").textContent = counts.format(participants.size);
  byId("intensity-average").textContent = values.length
    ? decimals.format(values.reduce((sum, value) => sum + value, 0) / values.length) : "—";
  renderChart(filtered);

  const pages = Math.max(1, Math.ceil(filtered.length / pageSize));
  page = Math.min(page, pages);
  const data = filtered.slice((page - 1) * pageSize, page * pageSize);
  const tableRows = data.map(record => {
    const tr = document.createElement("tr");
    tr.append(cell(counts.format(record.day)), cell(kinds.get(record.kind)), cell(triggers.get(record.trigger) || "—"),
      cell(record.intensity === null ? "—" : counts.format(record.intensity)), cell(record.participant, true), cell(record.id, true));
    return tr;
  });
  if (!tableRows.length) {
    const empty = document.createElement("tr");
    const message = cell("ثبت مطابق فیلترها پیدا نشد.");
    message.colSpan = headers.length;
    empty.append(message);
    tableRows.push(empty);
  }
  byId("record-rows").replaceChildren(...tableRows);
  byId("page-prev").disabled = page <= 1;
  byId("page-next").disabled = page >= pages;
  byId("page-label").textContent = `صفحهٔ ${counts.format(page)} از ${counts.format(pages)}`;
}

function importMessage(text, failed = false) {
  const message = byId("import-message");
  message.textContent = text;
  message.dataset.tone = failed ? "failure" : "";
  message.hidden = !text;
}

byId("import-button").addEventListener("click", () => byId("import-file").click());
byId("import-file").addEventListener("change", async event => {
  const [file] = event.target.files;
  event.target.value = "";
  if (!file) return;
  const sequence = ++importSequence;
  try {
    if (file.size > maxBytes) throw new Error("فایل از ۵ مگابایت بزرگ‌تر است. یک خروجی کوچک‌تر انتخاب کن.");
    const incoming = readResearch(await file.text());
    if (sequence !== importSequence) return;
    records = incoming.valid;
    page = 1;
    byId("kind-filter").value = "";
    byId("trigger-filter").value = "";
    byId("empty-data").hidden = true;
    byId("results").hidden = false;
    renderResults();
    const ignored = incoming.ignored ? ` ${counts.format(incoming.ignored)} ردیف نامعتبر یا تکراری کنار گذاشته شد.` : "";
    importMessage(`${counts.format(records.length)} ثبت از فایل خوانده شد.${ignored}`);
  } catch (error) {
    if (sequence === importSequence) importMessage(error.message || "خواندن فایل ممکن نشد.", true);
  }
});
byId("clear-data").addEventListener("click", () => {
  importSequence++;
  records = [];
  byId("results").hidden = true;
  byId("empty-data").hidden = false;
  byId("record-rows").replaceChildren();
  byId("chart-bars").replaceChildren();
  for (const id of ["total-count", "participant-count", "intensity-average", "page-label"]) byId(id).textContent = "";
  importMessage("");
  byId("import-button").focus();
});
for (const id of ["kind-filter", "trigger-filter"]) {
  byId(id).addEventListener("change", () => { page = 1; renderResults(); });
}
byId("page-prev").addEventListener("click", () => { page--; renderResults(); });
byId("page-next").addEventListener("click", () => { page++; renderResults(); });

async function loadWorkflow(name, prefix) {
  const status = byId(prefix + "-run");
  const details = byId(prefix + "-last");
  status.dataset.tone = "";
  details.hidden = true;
  try {
    const reply = await fetch(workflowApi + name + "/runs?branch=main&per_page=1",
      { credentials: "omit", signal: AbortSignal.timeout(8500) });
    if (!reply.ok) throw new Error("GitHub unavailable");
    const { workflow_runs: runs } = await reply.json();
    const run = runs?.[0];
    if (!run) {
      status.textContent = "برای این جریان هنوز اجرایی ثبت نشده.";
      return;
    }
    const completed = run.status === "completed";
    const success = run.conclusion === "success";
    const pending = run.status === "queued" || run.status === "requested" || run.status === "waiting";
    const state = completed ? (success ? "موفق" : run.conclusion === "cancelled" ? "لغو شده" : "ناموفق")
      : pending ? "در صف" : "در حال اجرا";
    const time = new Date(run.created_at);
    status.dataset.tone = completed ? (success ? "success" : "failure") : "warning";
    status.textContent = "آخرین اجرا " + state + (Number.isFinite(time.valueOf()) ? "، " + dates.format(time) : "");
    if (Number.isSafeInteger(run.id) && run.id > 0) {
      details.href = `https://github.com/${repo}/actions/runs/${run.id}`;
      details.hidden = false;
    }
  } catch {
    status.dataset.tone = "warning";
    status.textContent = "خواندن وضعیت ممکن نشد. جزئیات را در گیت‌هاب بررسی کن.";
  }
}

const refresh = byId("refresh-runs");
async function refreshRuns() {
  refresh.disabled = true;
  refresh.textContent = "در حال تازه‌سازی…";
  await Promise.all([loadWorkflow("hakem-research-admin.yml", "research"), loadWorkflow("hakem-cloud-admin.yml", "notice")]);
  refresh.disabled = false;
  refresh.textContent = "تازه‌سازی وضعیت";
}
refresh.addEventListener("click", refreshRuns);
refreshRuns();
