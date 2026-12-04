/**
 * 04-12-2026 — Loading entries now live in SQL (Supabase "Report_portal").
 * This keeps the LOADING_REPORT tab in this Google Sheet as a full copy, every 5 minutes:
 *   1. SQL -> Sheet : new / edited / deleted app entries are written into LOADING_REPORT.
 *   2. Sheet -> SQL : rows a supervisor corrects by hand in LOADING_REPORT (UPDATED_AT newer) go back to SQL.
 *   3. STAGE_TIME and CUSTOMER_MASTER are copied to SQL only when they change (for the app's Gap report / customer list).
 * The Report Portal, STAGE_TIME formulas and every other script keep reading this Sheet as before.
 * Setup once: Script Property LOADING_SQL_SYNC = sync code, then run installLoadingSqlMirror().
 */
const LSQL_URL_ = 'https://fxzsammdgsqkxvdbuxon.supabase.co/rest/v1/rpc/';
const LSQL_KEY_ = 'sb_publishable_7YQroJfwJ2ViFTjOkXQKBQ_Cxid8PEy';

function lsqlRpc_(fn, body) {
  const code = PropertiesService.getScriptProperties().getProperty('LOADING_SQL_SYNC');
  if (!code) throw new Error('Set Script Property LOADING_SQL_SYNC first.');
  const res = UrlFetchApp.fetch(LSQL_URL_ + fn, { method: 'post', contentType: 'application/json', muteHttpExceptions: true,
    headers: { apikey: LSQL_KEY_ }, payload: JSON.stringify(Object.assign({ p_code: code }, body)) });
  const status = res.getResponseCode(), text = res.getContentText();
  if (status >= 300) throw new Error('SQL ' + fn + ' ' + status + ': ' + text.slice(0, 300));
  return JSON.parse(text);
}
function lsqlStamp_(v, tz) { return v instanceof Date ? Utilities.formatDate(v, tz, 'yyyy-MM-dd HH:mm:ss') : String(v || '').trim(); }
function lsqlHash_(obj) { return Utilities.base64Encode(Utilities.computeDigest(Utilities.DigestAlgorithm.MD5, JSON.stringify(obj))); }

function loadingSqlMirror() {
  const lock = LockService.getScriptLock();
  if (!lock.tryLock(25000)) return 'busy';
  const log = [];
  try {
    loadingWebReady_();
    const ss = loadingWebSS_(), tz = ss.getSpreadsheetTimeZone(), props = PropertiesService.getScriptProperties();
    const off = Utilities.formatDate(new Date(), tz, 'XXX');
    const sheet = loadingWebRequireTable_(ss, LOADING_LOG_WEB_TABLES.report);

    // 1. SQL -> Sheet
    const pulled = lsqlRpc_('loading_sync_pull', { p_since: props.getProperty('LSQL_PULL_SINCE') || null });
    let last = sheet.getLastRow(), raw = last > 1 ? sheet.getRange(2, 1, last - 1, 15).getValues() : [];
    const pos = new Map(); raw.forEach((r, i) => { if (r[11]) pos.set(String(r[11]), i + 2); });
    const deletedIds = loadingWebDeletedItemIds_(), justWritten = new Set(), removeRows = [];
    let wrote = 0;
    (pulled.rows || []).forEach(row => {
      const id = String(row.id), at = Utilities.formatDate(new Date(row.updatedAt), tz, 'yyyy-MM-dd HH:mm:ss'), rowNo = pos.get(id);
      if (row.deleted) { if (rowNo) removeRows.push(rowNo); if (deletedIds.indexOf(id) < 0) deletedIds.push(id); justWritten.add(id); return; }
      if (rowNo && lsqlStamp_(raw[rowNo - 2][14], tz) >= at) return;           // Sheet already same or newer
      const h = { id: row.loadingId, date: row.date, shift: row.shift, incharge: row.incharge, helperCount: row.helperCount };
      const item = { id: id, customer: row.customer, start: row.start, end: row.end, vehicleNo: row.vehicleNo, vehicleFeet: row.vehicleFeet, remarks: row.remarks };
      const target = rowNo || (sheet.getLastRow() + 1);
      if (target > sheet.getMaxRows()) sheet.insertRowsAfter(sheet.getMaxRows(), Math.max(100, target - sheet.getMaxRows()));
      sheet.getRange(target, 1, 1, 15).setValues([loadingWebRow_(h, item, at)]);
      if (!rowNo) pos.set(id, target);
      justWritten.add(id); wrote++;
    });
    removeRows.sort((a, b) => b - a).forEach(r => sheet.deleteRow(r));
    props.setProperty('LOADING_WEB_DELETED_ITEM_IDS', JSON.stringify(deletedIds.slice(-3000)));
    props.setProperty('LSQL_PULL_SINCE', pulled.serverTime);
    log.push('to sheet ' + wrote + ', removed ' + removeRows.length);

    // 2. Sheet -> SQL (hand corrections and anything never sent)
    const cursor = props.getProperty('LSQL_PUSH_CURSOR') || '';
    last = sheet.getLastRow();
    const rawNow = last > 1 ? sheet.getRange(2, 1, last - 1, 15).getValues() : [];
    const norm = loadingWebReadRows_(sheet, LOADING_LOG_WEB_TABLES.report, tz);
    let maxStamp = cursor; const push = [];
    norm.forEach((r, i) => {
      const id = String(r.ENTRY_ID || ''); if (!id || justWritten.has(id)) return;
      const stamp = lsqlStamp_(rawNow[i] && rawNow[i][14], tz);
      if (stamp && stamp <= cursor) return;
      if (!/^\d{4}-\d{2}-\d{2}$/.test(r.DATE)) return;                        // invalid date: leave in Sheet for correction
      if (stamp > maxStamp) maxStamp = stamp;
      push.push({ id: id, loadingId: r.SHIFT_ID, date: r.DATE, shift: r.SHIFT, incharge: r['LOADING INCHARGE'], helperCount: Number(r['HELPER COUNT']) || 0,
        customer: r.CUSTOMER, start: r['LOADING START'], end: r['LOADING END'], vehicleNo: r['VEHICLE NO'], vehicleFeet: r['VEHICLE FEET'],
        remarks: r.REMARKS, check: r.CHECK, updatedAt: stamp ? stamp.replace(' ', 'T') + off : new Date().toISOString() });
    });
    // deletions made by the old Sheet app
    const sentDel = new Set(JSON.parse(props.getProperty('LSQL_DELETES_SENT') || '[]'));
    const newDel = deletedIds.filter(id => !sentDel.has(id) && !justWritten.has(id) && !pos.has(id));
    newDel.forEach(id => push.push({ id: id, date: '2000-01-01', shift: 'DAY', incharge: '-', deleted: true, updatedAt: new Date().toISOString() }));
    let sent = 0;
    for (let k = 0; k < push.length; k += 150) sent += lsqlRpc_('loading_sync_push', { p_rows: push.slice(k, k + 150) }).written || 0;
    if (maxStamp) props.setProperty('LSQL_PUSH_CURSOR', maxStamp);
    if (newDel.length || !props.getProperty('LSQL_DELETES_SENT')) props.setProperty('LSQL_DELETES_SENT', JSON.stringify([...sentDel, ...newDel, ...deletedIds.filter(id => justWritten.has(id))].slice(-3000)));
    log.push('to SQL ' + sent + '/' + push.length);

    // 3. STAGE_TIME + CUSTOMER_MASTER, only when changed
    const stageSheet = ss.getSheetByName('STAGE_TIME');
    if (stageSheet) {
      const stage = loadingWebReadRows_(stageSheet, LOADING_LOG_WEB_TABLES.stage, tz).filter(r => r['Invoice Number'] || r['Item Code'] || r['Item Name']).map(r => ({
        key: [r.Date, r['Invoice Number'], r['Item Code'], r['Item Name']].map(v => String(v || '').trim().toLowerCase()).join('|'),
        date: /^\d{4}-\d{2}-\d{2}$/.test(r.Date) ? r.Date : '', customerName: r['Customer Name'], itemName: r['Item Name'], itemCode: r['Item Code'],
        invoiceNumber: r['Invoice Number'], oqcEnd: r['OQC End'], loadingEnd: r['Loading End'], invoiceTime: r['Invoice Time'], gateOutTime: r['Gate Out Time'],
        gap1: r['GAP-1 (Production and Loading)'], gap2: r['GAP-2 (Loading and Billing)'], gap3: r['GAP-3 (Billing and Gate Out)'] }));
      const hash = lsqlHash_(stage);
      if (hash !== props.getProperty('LSQL_STAGE_HASH')) { lsqlRpc_('loading_sync_stage', { p_rows: stage, p_from: null }); props.setProperty('LSQL_STAGE_HASH', hash); log.push('stage ' + stage.length); }
    }
    const customerSheet = ss.getSheetByName('CUSTOMER_MASTER');
    if (customerSheet && customerSheet.getLastRow() > 1) {
      const names = [...new Set(customerSheet.getRange(2, 1, customerSheet.getLastRow() - 1, 1).getDisplayValues().flat().map(v => String(v).trim()).filter(Boolean))].sort();
      const hash = lsqlHash_(names);
      if (hash !== props.getProperty('LSQL_CUSTOMER_HASH')) { lsqlRpc_('loading_sync_customers', { p_names: names }); props.setProperty('LSQL_CUSTOMER_HASH', hash); log.push('customers ' + names.length); }
    }
    SpreadsheetApp.flush();
    props.setProperty('LSQL_LAST_RUN', new Date().toISOString() + ' | ' + log.join(' | '));
    console.log(log.join(' | '));
    return log.join(' | ');
  } catch (err) {
    PropertiesService.getScriptProperties().setProperty('LSQL_LAST_ERROR', new Date().toISOString() + ' ' + err.message);
    throw err;
  } finally { lock.releaseLock(); }
}

/** Run once from the editor: creates the 5-minute copy trigger and does the first full copy. */
function installLoadingSqlMirror() {
  ScriptApp.getProjectTriggers().filter(t => t.getHandlerFunction() === 'loadingSqlMirror').forEach(t => ScriptApp.deleteTrigger(t));
  ScriptApp.newTrigger('loadingSqlMirror').timeBased().everyMinutes(5).create();
  return loadingSqlMirror();
}
