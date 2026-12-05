const byId = id => document.getElementById(id);
const messageForm = byId("message-form");
const releaseForm = byId("release-form");
const ruleForm = byId("rule-form");
const confirmDialog = byId("confirm-dialog");
const ruleDialog = byId("rule-dialog");
const status = byId("operator-status");
const date = new Intl.DateTimeFormat("fa-IR", { dateStyle: "medium", timeStyle: "short" });
const number = new Intl.NumberFormat("fa-IR");
const labels = {
  notification: "انتشار اعلان گوشی و داشبورد", announcement: "انتشار بنر برنامه", update: "اعلام نسخهٔ جدید",
  stop_notification: "توقف اعلان گوشی و بنر آن", stop_announcement: "توقف همهٔ بنرها",
  stop_update: "توقف اعلام نسخه", save_rule: "ثبت قاعدهٔ اعلان", toggle_rule: "تغییر وضعیت قاعده",
  delete_rule: "حذف قاعده", status: "بررسی اتصال پژوهش", pause: "توقف دریافت پژوهش", resume: "فعال‌سازی دریافت پژوهش",
};
const errors = {
  github_login: "ابتدا در محیط خصوصی خود با حساب گیت‌هاب وارد شو.",
  github_permissions: "حساب این محیط اجازهٔ اجرای این فرمان را ندارد.",
  github_error: "در ارتباط با گیت‌هاب خطایی رخ داد. دوباره تلاش کن.",
  conflict: "تنظیمات در جای دیگری تغییر کرده. نسخهٔ تازه را مرور و دوباره تأیید کن.",
  validation: "ورودی‌ها را بررسی کن. ساعت، بازهٔ زمانی و کد نسخه باید معتبر باشند.",
  size: "حجم تنظیمات از سقف مجاز بیشتر است.",
  session: "نشست پایان یافته. دوباره وارد پنل شو.",
};
let state;
let pending;
let busy = false;

function showStatus(text, tone = "") {
  status.textContent = text;
  status.dataset.tone = tone;
}

async function api(path, payload) {
  const options = { cache: "no-store", signal: AbortSignal.timeout(45000) };
  if (payload) {
    options.method = "POST";
    options.headers = { "Content-Type": "application/json" };
    options.body = JSON.stringify(payload);
  }
  const response = await fetch(path, options);
  const data = await response.json();
  if (!response.ok) throw new Error(data.error);
  return data;
}

function editingControls() {
  document.querySelectorAll(".publish").forEach(button => { button.disabled = !state?.can_publish || busy; });
  showMessageState();
  byId("stop-release").disabled = !state?.can_publish || busy || !state.config.update;
}

function isActive(config) {
  return Boolean(config?.active) && (!config.expires_at || Date.parse(config.expires_at) > Date.now());
}

function showMessageState() {
  const mode = messageForm.elements.operation.value;
  const notification = mode === "notification";
  byId("phase-field").hidden = !notification;
  byId("phase-compatibility").hidden = !notification || messageForm.elements.phase.value === "0";
  const config = state?.config;
  const active = notification ? config?.broadcast_notification : config?.announcements?.find(isActive);
  byId("current-message").textContent = isActive(active) ? "پیام فعال «" + active.title + "»" : "پیام فعالی برای این نوع وجود ندارد.";
  byId("stop-message").disabled = !state?.can_publish || busy || !isActive(active);
}

function ruleDescription(rule) {
  if (rule.trigger === "daily") return "هر روز از ساعت " + rule.daily_time + " به وقت گوشی";
  if (rule.trigger === "inactivity") return "پس از " + number.format(rule.inactive_days) + " روز غیبت";
  const option = [...ruleForm.elements.event_kind.options].find(item => item.value === rule.event_kind);
  return "پس از ثبت «" + (option?.textContent || rule.event_kind) + "»";
}

function button(text, action) {
  const element = document.createElement("button");
  element.type = "button";
  element.className = "button quiet compact publish";
  element.textContent = text;
  element.addEventListener("click", action);
  return element;
}

function renderRules() {
  const list = byId("rule-list");
  const rules = state?.config.notification_rules || [];
  list.replaceChildren();
  if (!rules.length) {
    const empty = document.createElement("p");
    empty.className = "empty";
    empty.textContent = "هنوز قاعده‌ای ثبت نشده.";
    list.append(empty);
    return;
  }
  for (const rule of rules) {
    const row = document.createElement("article");
    row.className = "rule-row";
    const description = document.createElement("div");
    const heading = document.createElement("h3");
    heading.textContent = rule.title;
    const expired = Date.parse(rule.expires_at) <= Date.now();
    const summary = document.createElement("p");
    summary.textContent = [ruleDescription(rule), expired ? "پایان‌یافته" : rule.active ? "فعال" : "متوقف", "تا " + date.format(new Date(rule.expires_at))].join("، ");
    const actions = document.createElement("div");
    actions.className = "buttons";
    actions.append(
      button("ویرایش", () => editRule(rule)),
      button(rule.active ? "توقف" : "فعال‌سازی", () => openPreview({ operation: "toggle_rule", id: rule.id }, rule.title)),
      button("حذف", () => openPreview({ operation: "delete_rule", id: rule.id }, rule.title)),
    );
    if (expired && !rule.active) actions.children[1].hidden = true;
    description.append(heading, summary);
    row.append(description, actions);
    list.append(row);
  }
}

function render() {
  renderRules();
  editingControls();
  const update = state?.config.update;
  byId("current-release").textContent = update
    ? "اعلام فعال برای نسخهٔ " + update.latest_version_name + "، کد " + number.format(update.latest_version_code)
    : "اعلام به‌روزرسانی فعالی وجود ندارد.";
  if (state?.preview) showStatus("محیط آزمایشی. تغییرات فقط تا زمان اجرای همین پنل در حافظه می‌مانند.", "warning");
  else if (state?.can_publish) showStatus("تنظیمات برنامه از گیت‌هاب دریافت شد.", "success");
  else showStatus("تنظیمات در حالت مشاهده‌اند. برای انتشار، گیت‌هاب را در محیط خصوصی وصل کن.", "warning");
}

async function load() {
  try {
    state = await api("/api/state");
    render();
  } catch (error) {
    showStatus(errors[error.message] || "بارگذاری پنل انجام نشد. صفحه را دوباره باز کن.", "failure");
  }
}

function normalizedNumber(value) {
  return Number(value.replace(/[۰-۹]/g, digit => "۰۱۲۳۴۵۶۷۸۹".indexOf(digit)).replace(/[٠-٩]/g, digit => "٠١٢٣٤٥٦٧٨٩".indexOf(digit)));
}

function valuesFrom(form) {
  const values = Object.fromEntries(new FormData(form));
  for (const key of ["phase", "version_code", "inactive_days"]) {
    if (values[key] !== undefined) values[key] = normalizedNumber(values[key]);
  }
  for (const key of ["starts_at", "expires_at"]) {
    if (values[key]) values[key] = new Date(values[key]).toISOString();
  }
  return values;
}

function openPreview(values, title = values.title || "", research = false) {
  pending = { values: { ...values, revision: state?.revision }, research };
  byId("confirm-title").textContent = labels[values.operation || values.action];
  const preview = byId("confirm-preview");
  preview.replaceChildren();
  for (const line of [title, values.message, values.version_name, values.trigger ? ruleDescription(values) : ""]) {
    if (!line) continue;
    const paragraph = document.createElement("p");
    paragraph.textContent = line;
    preview.append(paragraph);
  }
  const description = document.createElement("p");
  description.className = "hint";
  description.textContent = state?.preview ? "نتیجه فقط در پیش‌نمایش ثبت می‌شود."
    : research ? "فرمان برای اجرا در گیت‌هاب ثبت می‌شود."
    : "تنظیمات در گیت‌هاب ثبت می‌شوند و با دریافت تنظیمات تازه به دستگاه‌ها می‌رسند.";
  preview.append(description);
  byId("confirm-error").hidden = true;
  byId("confirm-publish").disabled = false;
  confirmDialog.showModal();
}

function updateRuleFields() {
  for (const label of ruleForm.querySelectorAll("[data-trigger]")) {
    label.hidden = label.dataset.trigger !== ruleForm.elements.trigger.value;
    label.querySelector("input,select").disabled = label.hidden;
  }
}

function localTime(value) {
  const time = new Date(value);
  if (!Number.isFinite(time.getTime())) return "";
  return new Date(time.getTime() - time.getTimezoneOffset() * 60000).toISOString().slice(0, 16);
}

let editingId;
function editRule(rule) {
  editingId = rule?.id;
  ruleForm.reset();
  if (rule) {
    for (const key of ["trigger", "title", "daily_time", "inactive_days", "event_kind"]) {
      if (rule[key] !== undefined) ruleForm.elements[key].value = rule[key];
    }
    ruleForm.elements.message.value = rule.body;
    ruleForm.elements.starts_at.value = localTime(rule.starts_at);
    ruleForm.elements.expires_at.value = Date.parse(rule.expires_at) > Date.now() ? localTime(rule.expires_at) : "";
  }
  updateRuleFields();
  ruleDialog.showModal();
}

messageForm.elements.operation.addEventListener("change", showMessageState);
messageForm.elements.phase.addEventListener("change", showMessageState);
messageForm.addEventListener("submit", event => { event.preventDefault(); openPreview(valuesFrom(messageForm)); });
releaseForm.addEventListener("submit", event => { event.preventDefault(); openPreview({ ...valuesFrom(releaseForm), operation: "update" }); });
byId("stop-message").addEventListener("click", () => openPreview({ operation: "stop_" + messageForm.elements.operation.value }));
byId("stop-release").addEventListener("click", () => openPreview({ operation: "stop_update" }));
byId("add-rule").addEventListener("click", () => editRule());
byId("rule-close").addEventListener("click", () => ruleDialog.close());
ruleForm.elements.trigger.addEventListener("change", updateRuleFields);
ruleForm.addEventListener("submit", event => {
  event.preventDefault();
  const values = valuesFrom(ruleForm);
  ruleDialog.close();
  openPreview({ ...values, operation: "save_rule", id: editingId });
});
document.querySelectorAll("[data-research]").forEach(element => {
  element.addEventListener("click", () => openPreview({ action: element.dataset.research }, "", true));
});
for (const id of ["confirm-close", "confirm-cancel"]) {
  byId(id).addEventListener("click", () => { if (!busy) confirmDialog.close(); });
}
confirmDialog.addEventListener("cancel", event => { if (busy) event.preventDefault(); });
byId("confirm-publish").addEventListener("click", async () => {
  if (!pending || busy) return;
  const cause = pending;
  const problem = byId("confirm-error");
  const publish = byId("confirm-publish");
  busy = true;
  publish.disabled = true;
  editingControls();
  problem.hidden = true;
  try {
    const result = await api(cause.research ? "/api/research" : "/api/change", cause.values);
    if (!cause.research) state = result;
    busy = false;
    confirmDialog.close();
    if (!cause.research) render();
    else {
      editingControls();
      byId("refresh-runs").click();
    }
    showStatus(result.preview ? "تغییر آزمایشی ثبت شد." : cause.research ? "فرمان ثبت شد. نتیجهٔ اجرا را در بخش کنترل‌ها تازه‌سازی کن." : "تغییر در گیت‌هاب ثبت شد.", "success");
  } catch (error) {
    busy = false;
    if (error.message === "conflict") await load();
    else publish.disabled = false;
    editingControls();
    problem.textContent = errors[error.message] || "ثبت تغییر انجام نشد. دوباره تلاش کن.";
    problem.hidden = false;
  }
});

editingControls();
load();
