/**
 * Apps Script receiver for a private Sheet.
 * Script properties: RESEARCH_RELAY_KEY, RESEARCH_SPREADSHEET_ID and RESEARCH_ADMIN_KEY.
 */
const RESEARCH_TAB = 'ثبت پژوهش';
const DISCLOSURE_VERSION = 1;
const HEADERS = ['کد ثبت', 'شناسهٔ پژوهشی تصادفی', 'روز نسبی مسیر', 'دستهٔ محرک', 'شدت ثبت‌شده', 'نوع رخداد'];
const SITUATIONS = ['CONTEXT_REPORTED', 'URGE', 'TRIGGER_ENCOUNTERED', 'NEAR_SLIP', 'RESISTED_PRESSURE', 'LAPSE'];
const TRIGGERS = ['loneliness', 'fatigue', 'stress', 'boredom', 'online', 'hunger', 'anger', 'none'];
const OPAQUE_ID = /^[a-f0-9]{32}$/;
const INSTALLATION_KEY = /^[a-f0-9]{64}$/;
const ENROLLMENTS_PER_DAY = 3000;
const ROWS_PER_DAY = 20000;

function verifyResearchDestination() {
  const spreadsheetId = PropertiesService.getScriptProperties().getProperty('RESEARCH_SPREADSHEET_ID');
  if (!spreadsheetId) throw new Error('Research destination is missing.');
  const sheet = SpreadsheetApp.openById(spreadsheetId).getSheetByName(RESEARCH_TAB);
  if (!sheet || !hasResearchHeaders(sheet)) throw new Error('Research destination headers do not match.');
  console.log('Research destination verified. Data rows: ' + (sheet.getLastRow() - 1));
}

function hasResearchHeaders(sheet) {
  return sheet.getLastRow() > 0 &&
    JSON.stringify(sheet.getRange(1, 1, 1, HEADERS.length).getValues()[0]) === JSON.stringify(HEADERS);
}

function doPost(e) {
  const settings = PropertiesService.getScriptProperties();
  const input = e?.postData?.contents;
  const secret = settings.getProperty('RESEARCH_RELAY_KEY');
  const spreadsheetId = settings.getProperty('RESEARCH_SPREADSHEET_ID');
  try {
    if (!input || input.length > 24000 || !spreadsheetId) return response('rejected');
    let request;
    try { request = JSON.parse(input); } catch (_) { return response('rejected'); }
    if (!request || typeof request !== 'object') return response('rejected');
    if (request.operation === 'admin') return response(researchAdmin(request, settings, spreadsheetId));
    if (!secret || secret.length < 43) return response('retry');
    if (request.operation === 'enroll') {
      if (typeof request.installation_key !== 'string' || !INSTALLATION_KEY.test(request.installation_key)) {
        return response('rejected');
      }
      return response(withResearchLock(() => {
        if (settings.getProperty('RESEARCH_ENABLED') !== 'true') return 'paused';
        if (!chargeResearchBudget(settings, 'enrollments', 1, ENROLLMENTS_PER_DAY)) return 'throttled';
        const digest = Utilities.computeHmacSha256Signature(
          'research-installation-v1:' + request.installation_key, secret, Utilities.Charset.UTF_8
        );
        const participant = Array.from(digest.slice(0, 16), byte => (byte & 255).toString(16).padStart(2, '0')).join('');
        return { status: 'enrolled', participant_id: participant, token: deviceToken(participant, secret) };
      }));
    }
    if (request.operation === 'upload') {
      if (typeof request.participant_id !== 'string' || !OPAQUE_ID.test(request.participant_id) ||
          typeof request.token !== 'string' || !sameSignature(deviceToken(request.participant_id, secret), request.token)) {
        return response('rejected');
      }
      const { disclosure_version, participant_id, events } = request;
      const now = Date.now();
      const rows = researchRows({ disclosure_version, participant_id, events, issued_at: now }, now);
      if (!rows) return response('rejected');
      return response(withResearchLock(() => {
        if (settings.getProperty('RESEARCH_ENABLED') !== 'true') return 'paused';
        return appendResearchRows(rows, spreadsheetId, RESEARCH_TAB, settings);
      }));
    }
    return response(receiveResearchRequest(input, secret, spreadsheetId, RESEARCH_TAB, settings));
  } catch (_) {
    return response('retry');
  }
}

function deviceToken(participant, secret) {
  return researchSignature('research-writer-v1:' + participant, secret);
}

function researchSignature(value, secret) {
  return Utilities.base64EncodeWebSafe(
    Utilities.computeHmacSha256Signature(value, secret, Utilities.Charset.UTF_8)
  );
}

function researchAdmin(request, settings, spreadsheetId) {
  const key = settings.getProperty('RESEARCH_ADMIN_KEY');
  if (!key || key.length < 43 || typeof request.payload !== 'string' || typeof request.signature !== 'string' ||
      !sameSignature(researchSignature('research-admin-v1:' + request.payload, key), request.signature)) return 'rejected';
  const command = JSON.parse(request.payload);
  if (!command || !['status', 'pause', 'resume'].includes(command.action) ||
      !Number.isSafeInteger(command.issued_at) || Math.abs(Date.now() - command.issued_at) > 90000) return 'rejected';
  return withResearchLock(() => {
    const sheet = SpreadsheetApp.openById(spreadsheetId).getSheetByName(RESEARCH_TAB);
    if (!sheet || !hasResearchHeaders(sheet)) return 'retry';
    if (command.action !== 'status') {
      if (command.issued_at <= Number(settings.getProperty('RESEARCH_ADMIN_LAST_CHANGE') || 0)) return 'rejected';
      settings.setProperties({
        RESEARCH_ADMIN_LAST_CHANGE: String(command.issued_at),
        RESEARCH_ENABLED: String(command.action === 'resume'),
      });
    }
    return settings.getProperty('RESEARCH_ENABLED') === 'true' ? 'enabled' : 'paused';
  });
}

function chargeResearchBudget(settings, category, amount, max) {
  const today = new Date().toISOString().slice(0, 10);
  const key = 'RESEARCH_BUDGET_' + category;
  const [day, rawCount] = (settings.getProperty(key) || '').split(':');
  const count = day === today ? Number(rawCount) : 0;
  if (count + amount > max) return false;
  settings.setProperty(key, today + ':' + (count + amount));
  return true;
}

function withResearchLock(operation) {
  const lock = LockService.getScriptLock();
  if (!lock.tryLock(5000)) return 'retry';
  try { return operation(); } finally { lock.releaseLock(); }
}

function appendResearchRows(rows, spreadsheetId, tabName, settings) {
  const sheet = SpreadsheetApp.openById(spreadsheetId).getSheetByName(tabName);
  if (!sheet || !hasResearchHeaders(sheet)) return 'retry';
  const lastRow = sheet.getLastRow();
  const existing = lastRow === 1 ? new Set() : new Set(sheet.getRange(2, 1, lastRow - 1, 1).getValues().flat());
  const pending = rows.filter(row => {
    if (existing.has(row[0])) return false;
    existing.add(row[0]);
    return true;
  });
  if (pending.length) {
    if (!chargeResearchBudget(settings, 'rows', pending.length, ROWS_PER_DAY)) return 'throttled';
    sheet.getRange(lastRow + 1, 1, pending.length, HEADERS.length).setValues(pending);
    SpreadsheetApp.flush();
  }
  return 'accepted';
}

function receiveResearchRequest(input, secret, spreadsheetId, tabName, settings) {
  try {
    if (!secret || secret.length < 43 || !spreadsheetId || !input || input.length > 24000) return 'rejected';

    const envelope = JSON.parse(input);
    if (typeof envelope.payload !== 'string' || typeof envelope.signature !== 'string') return 'rejected';
    const signature = researchSignature(envelope.payload, secret);
    if (!sameSignature(signature, envelope.signature)) return 'rejected';

    const packet = JSON.parse(envelope.payload);
    const rows = researchRows(packet, Date.now());
    if (!rows) return 'rejected';

    return withResearchLock(() => {
      if (settings.getProperty('RESEARCH_ENABLED') !== 'true') return 'paused';
      return appendResearchRows(rows, spreadsheetId, tabName, settings);
    });
  } catch (_) {
    // Avoid logging request bodies or identifiers.
    return 'retry';
  }
}

function researchRows(packet, now) {
  if (!packet || packet.disclosure_version !== DISCLOSURE_VERSION ||
      typeof packet.participant_id !== 'string' || !OPAQUE_ID.test(packet.participant_id) ||
      !Number.isSafeInteger(packet.issued_at) || Math.abs(now - packet.issued_at) > 300000 ||
      !Array.isArray(packet.events) || packet.events.length < 1 || packet.events.length > 50) return null;
  const allowed = new Set(['event_id', 'relative_day', 'trigger_category', 'recorded_intensity', 'event_kind']);
  for (const event of packet.events) {
    if (!event || Object.keys(event).some(key => !allowed.has(key)) ||
        typeof event.event_id !== 'string' || !OPAQUE_ID.test(event.event_id) ||
        !Number.isSafeInteger(event.relative_day) || event.relative_day < 1 ||
        !SITUATIONS.includes(event.event_kind) ||
        (event.trigger_category !== null && !TRIGGERS.includes(event.trigger_category)) ||
        (event.recorded_intensity !== null && (!Number.isInteger(event.recorded_intensity) ||
            event.recorded_intensity < 0 || event.recorded_intensity > 10))) return null;
  }
  return packet.events.map(event => [
    event.event_id, packet.participant_id, event.relative_day, event.trigger_category, event.recorded_intensity, event.event_kind
  ]);
}

function sameSignature(expected, actual) {
  if (actual.length !== expected.length) return false;
  let difference = 0;
  for (let i = 0; i < expected.length; i++) difference |= expected.charCodeAt(i) ^ actual.charCodeAt(i);
  return difference === 0;
}

function response(status) {
  const body = typeof status === 'string' ? { status } : status;
  return ContentService.createTextOutput(JSON.stringify(body)).setMimeType(ContentService.MimeType.JSON);
}
