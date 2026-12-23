(() => {
  const KEY = 'starish.loading-log.v1';
  const $ = (selector, root = document) => root.querySelector(selector);
  const $$ = (selector, root = document) => [...root.querySelectorAll(selector)];
  const todayISO = () => new Intl.DateTimeFormat('en-CA', { timeZone: 'Asia/Kolkata', year: 'numeric', month: '2-digit', day: '2-digit' }).format(new Date());
  const DEFAULT_INCHARGES = ['AJAY', 'DILIP', 'MANTU', 'VAMSI'];
  const displayIncharge = name => String(name ?? '').trim().toUpperCase() === 'AJEET' ? 'AJAY' : String(name ?? '').trim();
  const uid = () => crypto.randomUUID ? crypto.randomUUID().slice(0, 8) : `${Date.now().toString(36)}${Math.random().toString(36).slice(2, 6)}`;
  const escapeHtml = value => String(value ?? '').replace(/[&<>"']/g, c => ({'&':'&amp;','<':'&lt;','>':'&gt;','"':'&quot;',"'":'&#39;'}[c]));
  let state;
  try { state = JSON.parse(localStorage.getItem(KEY)) || { headers: [], items: [] }; } catch { state = { headers: [], items: [] }; }
  // Close a shift left open since before yesterday (entries stay saved)
  try { const y = new Date(); y.setDate(y.getDate() - 1); const yISO = `${y.getFullYear()}-${String(y.getMonth() + 1).padStart(2, '0')}-${String(y.getDate()).padStart(2, '0')}`;
    if (state.activeShift && String(state.activeShift.date || '').slice(0, 10) < yISO) { state.activeShift = null; localStorage.setItem(KEY, JSON.stringify(state)); } } catch (_) {}
  if (!Array.isArray(state.headers) || !Array.isArray(state.items)) state = { headers: [], items: [], stageRows: [] };
  if (!Array.isArray(state.stageRows)) state.stageRows = [];
  if (!Array.isArray(state.inchargeNames)) state.inchargeNames = [];
  if (!Array.isArray(state.customerNames)) state.customerNames = [];
  if (!Array.isArray(state.deletedItemIds)) state.deletedItemIds = [];
  if (!Array.isArray(state.pendingSaves)) state.pendingSaves = [];
  const SQL = window.LOADING_SQL && window.LOADING_SQL.url && window.LOADING_SQL.key ? window.LOADING_SQL : null;
  const apiUrl = SQL ? 'sql' : String(window.LOADING_API_URL || '').trim();
  // 04-12-2026: data now lives in SQL (Supabase Report_portal). server gets a copy every 5 minutes.
  if (SQL && !state.sqlMode) { state.sqlMode = true; state.sqlDeletedConfirmed = [...(state.deletedItemIds || [])]; state.sqlKnownIds = []; state.sqlSince = null; }
  if (!Array.isArray(state.sqlDeletedConfirmed)) state.sqlDeletedConfirmed = [];
  if (!Array.isArray(state.sqlKnownIds)) state.sqlKnownIds = [];
  const CODE_KEY = 'starish.loading.code';
  function appCode() {
    let code = ''; try { code = localStorage.getItem(CODE_KEY) || ''; } catch {}
    if (!code) { code = String(prompt('Loading app code dalein (supervisor se poochein):') || '').trim(); if (code) try { localStorage.setItem(CODE_KEY, code); } catch {} }
    if (!code) throw new Error('App code is required.');
    return code;
  }
  async function rpc(fn, body) {
    const ctrl = new AbortController(), timer = setTimeout(() => ctrl.abort(), 20000);
    try {
      const res = await fetch(`${SQL.url}/rest/v1/rpc/${fn}`, { method: 'POST', signal: ctrl.signal, headers: { apikey: SQL.key, 'Content-Type': 'application/json' }, body: JSON.stringify({ p_code: appCode(), ...body }) });
      const text = await res.text(); let data = null; try { data = JSON.parse(text); } catch {}
      if (!res.ok) {
        const msg = (data && (data.message || data.error)) || text || `Server error ${res.status}`;
        if (/Wrong app code/i.test(msg)) { try { localStorage.removeItem(CODE_KEY); } catch {} throw new Error('Wrong app code. Refresh and enter the correct code.'); }
        throw new Error(msg);
      }
      return data;
    } catch (error) { if (error.name === 'AbortError') throw new Error('Server is taking too long. Check internet.'); throw error; }
    finally { clearTimeout(timer); }
  }
  async function sqlSave(header, items) { return rpc('loading_save', { p_header: header, p_items: items || [] }); }

  let currentDetailLoadingId = null;
  let currentDetailHeaderIds = [];
  let editingItemId = null;
  let editingHeaderId = null;

  function persist() { localStorage.setItem(KEY, JSON.stringify(state)); }
  function queueSave(header, items) {
    const previous = state.pendingSaves.find(row => row.header.id === header.id);
    const combined = new Map((previous?.items || []).map(row => [row.id,row]));
    items.forEach(row => combined.set(row.id,row));
    state.pendingSaves = state.pendingSaves.filter(row => row.header.id !== header.id);
    state.pendingSaves.push({header:{...header},items:[...combined.values()]});
    persist();
  }
  function clearQueuedSave(id) { state.pendingSaves = state.pendingSaves.filter(row => row.header.id !== id); }
  function saveMatches(remote, header, items) {
    const saved = (remote.headers || []).find(row => row.id === header.id);
    if (!saved || saved.date !== header.date || String(saved.shift).toUpperCase() !== String(header.shift).toUpperCase() || displayIncharge(saved.incharge).toUpperCase() !== displayIncharge(header.incharge).toUpperCase() || Number(saved.helperCount) !== Number(header.helperCount)) return false;
    return items.every(item => {
      const found = (remote.items || []).find(row => row.id === item.id);
      return found && ['customer','vehicleNo','vehicleFeet','remarks'].every(key => String(found[key] || '').trim() === String(item[key] || '').trim()) && normalizeClock(found.start) === normalizeClock(item.start) && normalizeClock(found.end) === normalizeClock(item.end);
    });
  }
  function mergeById(localRows, remoteRows) {
    const merged = new Map();
    (localRows || []).forEach(row => { if (row && row.id) merged.set(String(row.id), row); });
    (remoteRows || []).forEach(row => {
      if (!row || !row.id) return;
      const id = String(row.id);
      merged.set(id, { ...(merged.get(id) || {}), ...row });
    });
    return [...merged.values()];
  }
  function normalizeClock(value) {
    const match = String(value || '').trim().match(/(?:^|[ T])(\d{1,2}):(\d{2})(?::\d{2})?\s*(AM|PM)?$/i);
    if (!match) return String(value || '');
    let h = Number(match[1]);
    if (match[3]) h = h % 12 + (match[3].toUpperCase() === 'PM' ? 12 : 0);
    return h < 24 && Number(match[2]) < 60 ? String(h).padStart(2, '0') + ':' + match[2] : String(value || '');
  }
  state.items = state.items.map(row => ({ ...row, start: normalizeClock(row.start), end: normalizeClock(row.end) }));
  function mergeSheetData(data) {
    const sqlSince = data.serverTime || state.sqlSince, customersVer = data.customersVer !== undefined ? data.customersVer : state.customersVer;
    const merged = mergeSheetDataInner(data);
    state.sqlSince = sqlSince; state.customersVer = customersVer;
    if (data.items) state.sqlKnownIds = [...new Set([...(state.sqlKnownIds || []), ...data.items.map(row => String(row.id))])].slice(-5000);
    return merged;
  }
  function mergeSheetDataInner(data) {
    data.items = (data.items || []).map(row => ({ ...row, start: normalizeClock(row.start), end: normalizeClock(row.end) }));
    const local = state;
    const pendingHeaders = state.pendingSaves.map(row => row.header);
    const pendingItems = state.pendingSaves.flatMap(row => row.items);
    const deletedItemIds = [...new Set([...(local.deletedItemIds || []), ...(data.deletedItemIds || [])].map(String))];
    const deleted = new Set(deletedItemIds);
    const stageKey = row => [row.date, row.invoiceNumber, row.itemCode, row.itemName].map(value => String(value || '').trim().toLowerCase()).join('|');
    const stageRows = new Map();
    (local.stageRows || []).forEach(row => stageRows.set(stageKey(row), row));
    (data.stageRows || []).forEach(row => stageRows.set(stageKey(row), { ...(stageRows.get(stageKey(row)) || {}), ...row }));
    state = {
      ...local,
      headers: mergeById(mergeById(local.headers, data.headers), pendingHeaders),
      items: mergeById(mergeById(local.items, data.items), pendingItems).filter(row => !deleted.has(String(row.id))),
      deletedItemIds,
      stageRows: [...stageRows.values()],
      customerNames: [...new Map([...(local.customerNames || []), ...(data.customerNames || [])].map(name => [String(name).trim().toLowerCase(), String(name).trim()])).values()].filter(Boolean),
      activeShift: local.activeShift ? pendingHeaders.find(row => row.id === local.activeShift.id) || (data.headers || []).find(row => row.id === local.activeShift.id) || local.activeShift : null
    };
    // A shift left open for more than a day is closed automatically (its vehicles stay saved).
    if (state.activeShift && state.activeShift.date) {
      const y = new Date(); y.setDate(y.getDate() - 1);
      const yISO = `${y.getFullYear()}-${String(y.getMonth() + 1).padStart(2, '0')}-${String(y.getDate()).padStart(2, '0')}`;
      if (String(state.activeShift.date).slice(0, 10) < yISO) { state.activeShift = null; try { persist(); } catch (_) {} }
    }
    return state;
  }
  function inchargeNames() {
    const all = [...DEFAULT_INCHARGES, ...state.inchargeNames, ...state.headers.map(h => h.incharge).filter(Boolean)];
    const unique = new Map();
    all.forEach(name => { const clean = String(name || '').trim(); if (clean && clean.toUpperCase() !== 'AJEET' && !unique.has(clean.toUpperCase())) unique.set(clean.toUpperCase(), clean.toUpperCase()); });
    return [...unique.values()].sort((a,b) => a.localeCompare(b));
  }
  function refreshInchargeOptions() {
    $('#inchargeOptions').innerHTML = inchargeNames().map(name => `<option value="${escapeHtml(name)}"></option>`).join('');
  }
  function customerNames() {
    const all = [...state.customerNames, ...state.items.map(row => row.customer), ...state.stageRows.map(row => row.customerName)];
    const unique = new Map();
    all.forEach(name => { const clean = String(name || '').trim().replace(/\s+/g, ' '); const key = clean.toLocaleLowerCase(); if (clean && !unique.has(key)) unique.set(key, clean); });
    return [...unique.values()].sort((a,b) => a.localeCompare(b));
  }
  function refreshCustomerOptions() {
    const options = $('#customerOptions');
    if (options) options.innerHTML = customerNames().map(name => `<option value="${escapeHtml(name)}"></option>`).join('');
  }
  let storageNoteTimer = null;
  function setStorageStatus(title, detail) {
    // Normal "connected" status hides itself after 3 s; problems stay visible.
    const ok = /^Connected to server/i.test(title);
    clearTimeout(storageNoteTimer);
    $$('.storage-note').forEach(note => { note.hidden = false; note.innerHTML = `<span>ⓘ</span><div><b>${escapeHtml(title)}</b><small>${escapeHtml(detail)}</small></div>`; });
    if (ok) storageNoteTimer = setTimeout(() => $$('.storage-note').forEach(note => { note.hidden = true; }), 3000);
  }
  async function loadSheetData() {
    if (!SQL) return Promise.reject(new Error('Server connection is not configured.'));
    const res = await rpc('loading_load', { p_since: state.sqlSince || null, p_days: 60, p_customers_ver: state.customersVer || null });
    const headers = new Map(), items = [], deletedItemIds = [];
    (res.rows || []).forEach(r => {
      if (r.deleted) { deletedItemIds.push(String(r.id)); return; }
      if (!headers.has(r.loadingId)) headers.set(r.loadingId, { id: r.loadingId, date: r.date, shift: r.shift, incharge: r.incharge, helperCount: Number(r.helperCount) || 0, createdAt: r.date });
      items.push({ id: r.id, loadingId: r.loadingId, customer: r.customer, start: r.start, end: r.end, totalHours: r.totalHours === null ? null : Number(r.totalHours), vehicleNo: r.vehicleNo, vehicleFeet: r.vehicleFeet, remarks: r.remarks, check: r.check });
    });
    return { ok: true, headers: [...headers.values()], items, deletedItemIds, customerNames: res.customers || [], customersVer: res.customersVer, serverTime: res.serverTime };
  }
  async function loadStageRows() {
    if (!SQL) return;
    const to = $('#gapTo').value || todayISO();
    const fromDate = new Date(`${to}T00:00:00`); fromDate.setDate(fromDate.getDate() - 30);
    const from = $('#gapFrom').value || fromDate.toISOString().slice(0, 10);
    const key = `${from}|${to}`;
    if (state.stageKey === key && state.stageLoadedAt && Date.now() - state.stageLoadedAt < 300000) return;
    $('#gapSummary').textContent = 'Loading gap report…';
    try { const res = await rpc('loading_stage_rows', { p_from: from, p_to: to }); state.stageRows = res.stageRows || []; state.stageKey = key; state.stageLoadedAt = Date.now(); persist(); }
    catch (error) { showToast(error.message); }
    renderGaps();
  }
  async function retryActiveShiftEntries(remote) {
    const active = state.activeShift;
    if (active) {
      const remoteIds = new Set([...(remote.items || []).map(row => String(row.id)), ...(state.sqlKnownIds || [])]);
      const missing = state.items.filter(item => item.loadingId === active.id && !remoteIds.has(String(item.id)));
      if (missing.length) queueSave(active, missing);
    }
    let count = 0;
    for (const request of [...state.pendingSaves]) {
      const deleted = new Set(state.deletedItemIds.map(String));
      const items = request.items.filter(item => !deleted.has(String(item.id)));
      if (request.items.length && !items.length) { clearQueuedSave(request.header.id); continue; }
      if (!saveMatches(remote, request.header, items)) {
        await sqlSave(request.header, items);
        remote = await loadSheetData();
        if (!saveMatches(remote, request.header, items)) throw new Error('Pending save/edit not yet confirmed. Changes stay saved on this phone and will retry.');
      }
      count += items.length;
      clearQueuedSave(request.header.id);
      mergeSheetData(remote);
      persist();
    }
    return count;
  }
  async function retryPendingDeletes(remote) {
    if (!SQL) return 0;
    const done = new Set([...(remote.deletedItemIds || []), ...(state.sqlDeletedConfirmed || [])].map(String));
    const pending = (state.deletedItemIds || []).map(String).filter(id => !done.has(id));
    for (const itemId of pending) { await rpc('loading_delete', { p_entry_id: itemId }); state.sqlDeletedConfirmed.push(itemId); }
    if (pending.length) persist();
    return pending.length;
  }
  async function syncFromSheet() {
    setStorageStatus('Connecting to server…', 'Loading recent entries.');
    try {
      const data = await loadSheetData();
      const savedNames = state.inchargeNames || [];
      mergeSheetData(data);
      const deletedCount = await retryPendingDeletes(data);
      const recoveredCount = await retryActiveShiftEntries(data);
      state.inchargeNames = savedNames;
      persist(); renderHome();
      refreshInchargeOptions();
      refreshCustomerOptions();
      const readyText = state.customerNames.length ? `${state.customerNames.length} customer names ready.` : 'CUSTOMER_MASTER has no customer names yet.';
      const updates = [deletedCount ? `${deletedCount} deletion${deletedCount === 1 ? '' : 's'} synced.` : '', recoveredCount ? `${recoveredCount} pending vehicle entr${recoveredCount === 1 ? 'y was' : 'ies were'} saved.` : ''].filter(Boolean).join(' ');
      setStorageStatus('Connected to server.', `${updates ? updates + ' ' : ''}${readyText} Loading entries sync across authorized devices.`);
    } catch (error) {
      setStorageStatus('server sync is unavailable.', `${error.message} Entries currently stay in this browser.`);
    }
  }
  function hoursBetween(start, end) {
    if (!start || !end) return null;
    const [sh, sm] = normalizeClock(start).split(':').map(Number), [eh, em] = normalizeClock(end).split(':').map(Number);
    let minutes = eh * 60 + em - (sh * 60 + sm);
    if (minutes < 0) minutes += 1440;
    return minutes / 60;
  }
  function durationText(hours) {
    if (hours === null || !Number.isFinite(hours)) return '—';
    const minutes = Math.round(hours * 60);
    return `${Math.floor(minutes / 60)}h ${String(minutes % 60).padStart(2, '0')}m`;
  }
  function showToast(message) { const el = $('#toast'); el.textContent = message; el.classList.add('show'); setTimeout(() => el.classList.remove('show'), 2600); }
  function navigate(view) {
    $$('.view').forEach(el => el.classList.toggle('active', el.id === `${view}View`));
    $$('.nav-item').forEach(el => el.classList.toggle('selected', el.dataset.view === view));
    if (view === 'home') renderHome();
    if (view === 'reports') renderReports();
    if (view === 'gaps') { renderGaps(); loadStageRows(); }
    window.scrollTo({ top: 0, behavior: 'smooth' });
  }
  function addVehicleRow(data = {}) {
    const index = $('#vehicleRows').children.length + 1;
    const row = document.createElement('div');
    row.className = 'vehicle-row';
    row.innerHTML = `<div class="vehicle-row-head"><strong>Vehicle ${index}</strong><button class="remove-row" type="button">Remove</button></div>
      <div class="vehicle-fields">
        <label>Customer<input class="customer" list="customerOptions" placeholder="Search or enter customer name" value="${escapeHtml(data.customer)}" autocomplete="off" required /><small class="customer-search-hint">Type to search the customer list</small></label>
        <label>Vehicle number<input class="vehicle" placeholder="KA 00 AA 0000" value="${escapeHtml(data.vehicleNo)}" required /></label>
        <label>Vehicle feet / type<input class="feet" list="feetOptions" placeholder="22 FEET" value="${escapeHtml(data.vehicleFeet)}" /></label>
        <label>Loading start<input class="start" type="time" value="${escapeHtml(data.start)}" required /></label>
        <label>Loading end<input class="end" type="time" value="${escapeHtml(data.end)}" required /></label>
        <div class="duration-cell"><small>Total loading time</small><b class="duration">${durationText(hoursBetween(data.start, data.end))}</b></div>
        <label>Remarks<input class="remarks" placeholder="Optional" value="${escapeHtml(data.remarks)}" /></label>
      </div>`;
    $('#vehicleRows').append(row);
    row.addEventListener('input', e => { if (e.target.matches('.start,.end')) $('.duration', row).textContent = durationText(hoursBetween($('.start', row).value, $('.end', row).value)); });
    $('.remove-row', row).addEventListener('click', () => { if ($('#vehicleRows').children.length === 1) return showToast('At least one vehicle row is required.'); row.remove(); renumberRows(); });
  }
  function renumberRows() { $$('.vehicle-row-head strong').forEach((el, i) => el.textContent = `Vehicle ${i + 1}`); }
  function openNew() {
    $('#loadingForm').reset(); $('#vehicleRows').replaceChildren(); addVehicleRow();
    refreshInchargeOptions();
    if (state.activeShift && state.activeShift.date !== todayISO()) {
      if (!confirm(`Active shift date ${fmtDate(state.activeShift.date)} hai. Isi purani shift mein vehicle add karna hai? Cancel se aaj ki nayi shift shuru hogi.`)) { state.activeShift = null; persist(); }
    }
    if (state.activeShift) {
      setActiveShiftMode(true);
    } else {
      $('#loadingDate').value = todayISO();
      setActiveShiftMode(false);
    }
    navigate('new');
  }
  function setActiveShiftMode(active) {
    const shift = state.activeShift;
    ['#loadingDate', '#shift', '#incharge', '#helperCount'].forEach(selector => {
      const field = $(selector);
      field.required = !active;
      field.disabled = active;
    });
    $('#shiftDetailsCard').classList.toggle('hidden', active);
    $('#activeShiftNote').classList.toggle('hidden', !active);
    $('#addVehicleButton').classList.toggle('hidden', active);
    $('#finishShiftFormButton').classList.toggle('hidden', !active);
    $('#formHeading').textContent = active ? 'Add vehicle' : 'New loading entry';
    $('#saveLoadingButton').textContent = active ? 'Save vehicle & add next' : 'Save shift & vehicles';
    if (active && shift) {
      $('#activeShiftNote').textContent = `Adding vehicles to ${displayIncharge(shift.incharge)} · ${String(shift.shift).toUpperCase()} SHIFT · ${fmtDate(shift.date)} · ${shift.helperCount} helpers`;
    } else {
      $('#activeShiftNote').textContent = '';
    }
  }
  function finishActiveShift() {
    if (!state.activeShift) return;
    const name = displayIncharge(state.activeShift.incharge);
    if (!confirm(`Finish ${name}'s shift? Saved vehicle entries will remain in the report. The next loading entry will ask for shift details.`)) return;
    state.activeShift = null;
    persist();
    setActiveShiftMode(false);
    renderHome();
    navigate('home');
    showToast('Shift finished. Start a new shift to enter details again.');
  }
  function allRows() {
    const headers = new Map(state.headers.map(h => [h.id, h]));
    return state.items.map(item => ({ ...item, header: headers.get(item.loadingId) })).filter(row => row.header);
  }
  function shiftGroupKey(header) {
    return `${header.date}|${String(header.shift || '').trim().toUpperCase()}|${displayIncharge(header.incharge).trim().toUpperCase()}`;
  }
  function groupedShifts() {
    const sorted = [...state.headers].sort((a, b) => `${b.date}${b.createdAt || ''}`.localeCompare(`${a.date}${a.createdAt || ''}`));
    const groups = new Map();
    sorted.forEach(header => {
      const key = shiftGroupKey(header);
      if (!groups.has(key)) groups.set(key, { key, header, headers: [] });
      groups.get(key).headers.push(header);
    });
    const usedIds = new Set(state.items.map(row => row.loadingId));
    return [...groups.values()].filter(group => group.headers.some(row => usedIds.has(row.id)));
  }
  function fmtDate(value) { if (!value) return '—'; return new Date(`${value}T00:00:00`).toLocaleDateString('en-IN', { day: '2-digit', month: 'short', year: 'numeric' }); }
  function renderHome() {
    $('#todayLabel').textContent = new Date().toLocaleDateString('en-IN', { weekday: 'long', day: 'numeric', month: 'long', year: 'numeric' }).toUpperCase();
    const today = todayISO(), todays = allRows().filter(r => r.header.date === today), todayHours = todays.reduce((a, r) => a + (Number(r.totalHours) || 0), 0);
    const metrics = [
      ['Vehicles today', todays.length, 'Vehicles logged', '▣'],
      ['Loading hours today', durationText(todayHours), 'Total recorded time', '◷'],
      ['Shift entries today', new Set(todays.map(r => shiftGroupKey(r.header))).size, 'Day and night shifts', '◫'],
      ['All-time entries', state.items.length, 'Vehicle records saved', '↗']
    ];
    $('#metrics').innerHTML = metrics.map(([label, value, hint, icon]) => `<article class="metric-card"><div class="metric-top">${label}<span class="metric-icon">${icon}</span></div><div class="metric-value">${value}</div><div class="metric-hint">${hint}</div></article>`).join('');
    const activeCard = $('#activeShiftCard');
    if (state.activeShift) {
      const shift = state.activeShift, group = groupedShifts().find(row => row.key === shiftGroupKey(shift));
      const ids = new Set((group?.headers || [shift]).map(row => row.id));
      const count = state.items.filter(item => ids.has(item.loadingId)).length;
      $('#activeShiftLabel').textContent = `${displayIncharge(shift.incharge)} · ${String(shift.shift).toUpperCase()} SHIFT · ${fmtDate(shift.date)}`;
      $('#activeShiftCount').textContent = `${count} vehicle${count === 1 ? '' : 's'} saved · ${shift.helperCount} helpers`;
      activeCard.classList.remove('hidden');
    } else activeCard.classList.add('hidden');
    const latest = groupedShifts().slice(0, 6);
    const list = $('#recentList');
    if (!latest.length) { list.innerHTML = '<div class="empty-state">No loading entries yet. Tap <b>New loading</b> to record the first shift.</div>'; return; }
    list.innerHTML = latest.map(group => {
      const h = group.header, ids = new Set(group.headers.map(row => row.id));
      const items = state.items.filter(i => ids.has(i.loadingId)), total = items.reduce((a, i) => a + (Number(i.totalHours) || 0), 0);
      const helperCounts = [...new Set(group.headers.map(row => Number(row.helperCount) || 0))].sort((a,b) => a-b);
      const helpers = helperCounts.length > 1 ? `${helperCounts[0]}–${helperCounts.at(-1)} helpers` : `${helperCounts[0] || 0} helpers`;
      return `<article class="record-card" data-loading-id="${escapeHtml(h.id)}" role="button" tabindex="0" aria-label="View ${items.length} vehicles for ${escapeHtml(displayIncharge(h.incharge))}, ${fmtDate(h.date)}"><div class="record-date">${fmtDate(h.date)}<small>${escapeHtml(h.shift)} SHIFT · ${items.length} vehicle${items.length === 1 ? '' : 's'}</small></div><div class="record-meta">${escapeHtml(displayIncharge(h.incharge))}<small>Loading incharge</small></div><div class="record-meta">${helpers}<small>${durationText(total)} loading time</small></div><div class="record-count">${items.length}<small>VEHICLES · TAP FOR DETAILS</small></div></article>`;
    }).join('');
    $$('.record-card[data-loading-id]', list).forEach(card => {
      const open = () => showLoadingDetails(card.dataset.loadingId);
      card.addEventListener('click', open);
      card.addEventListener('keydown', event => { if (event.key === 'Enter' || event.key === ' ') { event.preventDefault(); open(); } });
    });
  }
  function showLoadingDetails(id) {
    const header = state.headers.find(row => row.id === id);
    if (!header) return;
    const groupHeaders = state.headers.filter(row => shiftGroupKey(row) === shiftGroupKey(header));
    const groupIds = new Set(groupHeaders.map(row => row.id));
    const vehicles = state.items.filter(item => groupIds.has(item.loadingId));
    const total = vehicles.reduce((sum, item) => sum + (Number(item.totalHours) || 0), 0);
    currentDetailLoadingId = id;
    currentDetailHeaderIds = groupHeaders.map(row => row.id);
    $('#loadingDetailsTitle').textContent = `${displayIncharge(header.incharge)} · ${fmtDate(header.date)}`;
    $('#loadingDetailsSummary').textContent = `${String(header.shift || '').toUpperCase()} SHIFT · ${vehicles.length} vehicles · ${durationText(total)} total loading time${groupHeaders.length > 1 ? ` · ${groupHeaders.length} saved shift records combined` : ''}`;
    const activeInGroup = groupHeaders.some(row => row.id === state.activeShift?.id);
    $('#addVehicleToShiftButton').textContent = activeInGroup ? '＋ Add another vehicle' : '＋ Add vehicle to this shift';
    $('#loadingDetailsList').innerHTML = vehicles.length ? vehicles.map((item, index) => `<article class="loading-detail-card"><div class="loading-detail-head"><strong>Vehicle ${index + 1}</strong><b>${escapeHtml(item.vehicleNo || '—')}</b></div><div class="loading-detail-customer">${escapeHtml(item.customer || '—')}</div><div class="loading-detail-grid"><span>Type<strong>${escapeHtml(item.vehicleFeet || '—')}</strong></span><span>Loading start<strong>${escapeHtml(item.start || '—')}</strong></span><span>Loading end<strong>${escapeHtml(item.end || '—')}</strong></span><span>Duration<strong>${durationText(item.totalHours === null ? null : Number(item.totalHours))}</strong></span></div>${item.remarks ? `<p class="loading-detail-remarks">Remarks: ${escapeHtml(item.remarks)}</p>` : ''}${item.check && item.check !== 'OK' ? `<p class="loading-detail-remarks">⚠ ${escapeHtml(item.check)}</p>` : ''}<div class="loading-detail-actions"><button class="secondary-button edit-vehicle-button" type="button" data-item-id="${escapeHtml(item.id)}">Edit this vehicle</button><button class="delete-vehicle-button" type="button" data-item-id="${escapeHtml(item.id)}">Delete</button></div></article>`).join('') : '<div class="empty-state">No vehicle details saved for this shift.</div>';
    $$('.edit-vehicle-button', $('#loadingDetailsList')).forEach(button => button.addEventListener('click', () => openEditVehicle(button.dataset.itemId)));
    if (!$('#loadingDetailsDialog').open) $('#loadingDetailsDialog').showModal();
  }
  function filteredRows() {
    const from = $('#filterFrom').value, to = $('#filterTo').value, shift = $('#filterShift').value, incharge = $('#filterIncharge').value.trim().toLowerCase();
    return allRows().filter(r => (!from || r.header.date >= from) && (!to || r.header.date <= to) && (!shift || r.header.shift === shift) && (!incharge || displayIncharge(r.header.incharge).toLowerCase().includes(incharge))).sort((a,b) => `${b.header.date}${b.start}`.localeCompare(`${a.header.date}${a.start}`));
  }
  function renderReports() {
    const rows = filteredRows();
    const hours = rows.reduce((a, r) => a + (Number(r.totalHours) || 0), 0);
    $('#reportSummary').textContent = `${rows.length} vehicle${rows.length === 1 ? '' : 's'} · ${new Set(rows.map(r => shiftGroupKey(r.header))).size} shift entries · ${durationText(hours)} total loading time`;
    $('#reportRows').innerHTML = rows.map(r => `<tr><td>${fmtDate(r.header.date)}<br><span class="muted">${escapeHtml(r.header.shift)}</span></td><td>${escapeHtml(displayIncharge(r.header.incharge))}</td><td>${escapeHtml(r.customer)}</td><td>${escapeHtml(r.start)}</td><td>${escapeHtml(r.end)}</td><td>${durationText(r.totalHours === null ? null : Number(r.totalHours))}</td><td>${escapeHtml(r.vehicleNo)}</td><td>${escapeHtml(r.vehicleFeet || '—')}</td><td>${r.header.helperCount}</td><td>${escapeHtml(r.remarks || '—')}</td><td><button class="table-edit-button" type="button" data-loading-id="${escapeHtml(r.loadingId)}">Details / edit</button></td></tr>`).join('');
    $$('.table-edit-button', $('#reportRows')).forEach(button => button.addEventListener('click', () => showLoadingDetails(button.dataset.loadingId)));
    $('#reportEmpty').classList.toggle('hidden', rows.length > 0);
    $('.table-wrap').classList.toggle('hidden', rows.length === 0);
    return rows;
  }
  function openEditVehicle(id) {
    const item = state.items.find(row => row.id === id);
    if (!item) return showToast('Vehicle entry nahi mili.');
    editingItemId = id;
    $('#editCustomer').value = item.customer || '';
    refreshCustomerOptions();
    $('#editVehicleNo').value = item.vehicleNo || '';
    $('#editVehicleFeet').value = item.vehicleFeet || '';
    $('#editStart').value = item.start || '';
    $('#editEnd').value = item.end || '';
    $('#editRemarks').value = item.remarks || '';
    $('#editVehicleStatus').textContent = apiUrl ? 'Changes will be saved to the server.' : 'Changes will be saved on this device only.';
    $('#loadingDetailsDialog').close();
    $('#editVehicleDialog').showModal();
  }
  async function deleteVehicleEntry(id) {
    const item = state.items.find(row => String(row.id) === String(id));
    if (!item) return showToast('Vehicle entry nahi mili.');
    if (!confirm(`Delete vehicle ${item.vehicleNo || ''}? This entry will be removed from this app.`)) return;
    state.items = state.items.filter(row => String(row.id) !== String(id));
    state.deletedItemIds = [...new Set([...(state.deletedItemIds || []), String(id)])];
    persist(); renderHome(); renderReports();
    if (currentDetailLoadingId) showLoadingDetails(currentDetailLoadingId);
    showToast('Entry is deleted from this phone. Syncing delete…');
    if (!apiUrl) return;
    try {
      await retryPendingDeletes({ deletedItemIds: [] });
      renderHome(); renderReports();
      if (currentDetailLoadingId) showLoadingDetails(currentDetailLoadingId);
      showToast('Vehicle entry deleted and synced.');
    } catch (error) {
      setStorageStatus('Delete is waiting for server sync.', `${error.message} Entry is deleted from this phone; pending delete will retry when the connector is ready.`);
      showToast('Deleted on this phone. Server sync will retry.');
    }
  }
  function openEditShift() {
    const header = state.headers.find(row => row.id === currentDetailLoadingId);
    if (!header) return showToast('Shift entry nahi mili.');
    editingHeaderId = header.id;
    $('#editShiftDate').value = header.date || '';
    $('#editShiftName').value = String(header.shift || 'DAY').toUpperCase();
    $('#editShiftIncharge').value = displayIncharge(header.incharge);
    $('#editShiftHelpers').value = Number(header.helperCount) || 0;
    $('#editShiftStatus').textContent = apiUrl ? 'Changes will be saved to the server.' : 'Changes will be saved on this device only.';
    $('#loadingDetailsDialog').close();
    $('#editShiftDialog').showModal();
  }
  async function saveEditedVehicle(event) {
    event.preventDefault();
    const index = state.items.findIndex(row => row.id === editingItemId), oldItem = state.items[index];
    if (!oldItem) return showToast('Vehicle entry nahi mili.');
    const updated = { ...oldItem, customer: $('#editCustomer').value.trim(), vehicleNo: $('#editVehicleNo').value.trim().toUpperCase(), vehicleFeet: $('#editVehicleFeet').value.trim().toUpperCase(), start: $('#editStart').value, end: $('#editEnd').value, remarks: $('#editRemarks').value.trim() };
    if (!updated.customer || !updated.vehicleNo || !updated.start || !updated.end) return showToast('Required fields fill karein.');
    if (!confirmEntryTimes([updated])) return;
    updated.totalHours = Number(hoursBetween(updated.start, updated.end).toFixed(2));
    const submit = $('#editVehicleForm button[type="submit"]'); submit.disabled = true;
    let synced = !apiUrl;
    const header = state.headers.find(row => row.id === updated.loadingId);
    if (apiUrl) queueSave(header, [updated]);
    try {
      if (apiUrl) {
        await sqlSave(header, [updated]);
        const remote = await loadSheetData();
        const saved = (remote.items || []).find(row => row.id === updated.id);
        if (!saved || saved.vehicleNo !== updated.vehicleNo || saved.start !== updated.start || saved.end !== updated.end || saved.customer !== updated.customer) throw new Error('Edited entry could not be confirmed in the server.');
        clearQueuedSave(header.id);
        mergeSheetData(remote);
        synced = true;
      } else state.items[index] = updated;
    } catch (error) {
      state.items[index] = updated;
      setStorageStatus('Edit could not be confirmed in server.', `${error.message} The edited entry is saved only in this browser.`);
    }
    persist(); refreshCustomerOptions(); renderHome(); renderReports();
    $('#editVehicleDialog').close();
    if (currentDetailLoadingId) showLoadingDetails(currentDetailLoadingId);
    showToast(synced ? 'Vehicle entry updated.' : 'Updated on this device only; Server sync needs checking.');
    submit.disabled = false;
  }
  async function saveEditedShift(event) {
    event.preventDefault();
    const header = state.headers.find(row => row.id === editingHeaderId);
    if (!header) return showToast('Shift entry nahi mili.');
    const updated = { ...header, date: $('#editShiftDate').value, shift: $('#editShiftName').value, incharge: $('#editShiftIncharge').value.trim(), helperCount: Number($('#editShiftHelpers').value) };
    if (!updated.date || !updated.shift || !updated.incharge || updated.helperCount < 0) return showToast('Shift ki required details fill karein.');
    const affectedIds = currentDetailHeaderIds.length ? currentDetailHeaderIds : [header.id];
    const originalHeaders = affectedIds.map(id => state.headers.find(row => row.id === id)).filter(Boolean);
    const updates = originalHeaders.map(row => ({ ...row, date: updated.date, shift: updated.shift, incharge: updated.incharge, helperCount: updated.helperCount }));
    const submit = $('#editShiftForm button[type="submit"]'); submit.disabled = true;
    let synced = !apiUrl;
    if (apiUrl) updates.forEach(row => queueSave(row, []));
    try {
      if (apiUrl) {
        for (const row of updates) await sqlSave(row, []);
        const remote = await loadSheetData();
        const savedHeaders = (remote.headers || []).filter(row => affectedIds.includes(row.id));
        if (savedHeaders.length !== updates.length || savedHeaders.some(saved => saved.date !== updated.date || String(saved.shift).toUpperCase() !== updated.shift || displayIncharge(saved.incharge).toUpperCase() !== displayIncharge(updated.incharge).toUpperCase() || Number(saved.helperCount) !== updated.helperCount)) throw new Error('Edited shift could not be confirmed in the server.');
        updates.forEach(row => clearQueuedSave(row.id));
        mergeSheetData(remote);
        synced = true;
      } else updates.forEach(row => { state.headers[state.headers.findIndex(existing => existing.id === row.id)] = row; });
    } catch (error) {
      updates.forEach(row => { state.headers[state.headers.findIndex(existing => existing.id === row.id)] = row; });
      setStorageStatus('Edit could not be confirmed in server.', `${error.message} Shift changes are saved only in this browser.`);
    }
    if (state.activeShift && affectedIds.includes(state.activeShift.id)) state.activeShift = updates.find(row => row.id === state.activeShift.id) || updated;
    state.inchargeNames = [...new Set([...(state.inchargeNames || []), displayIncharge(updated.incharge)])];
    persist(); refreshInchargeOptions(); renderHome(); renderReports();
    $('#editShiftDialog').close();
    showLoadingDetails(updated.id);
    showToast(synced ? 'Shift details updated.' : 'Updated on this device only; Server sync needs checking.');
    submit.disabled = false;
  }
  function filteredStageRows() {
    const from = $('#gapFrom').value, to = $('#gapTo').value, query = $('#gapSearch').value.trim().toLowerCase();
    return state.stageRows.filter(r => (!from || r.date >= from) && (!to || r.date <= to) && (!query || `${r.customerName} ${r.invoiceNumber} ${r.itemName} ${r.itemCode}`.toLowerCase().includes(query)))
      .sort((a, b) => `${b.date}${b.invoiceNumber}`.localeCompare(`${a.date}${a.invoiceNumber}`));
  }
  function prettyStamp(value) {
    if (!value) return '—';
    const match = String(value).match(/^(\d{4})-(\d{2})-(\d{2})(?:\s+(\d{2}:\d{2})(?::\d{2})?)?$/);
    if (!match) return String(value);
    return `${match[3]}-${match[2]}-${match[1]}${match[4] ? ` ${match[4]}` : ''}`;
  }
  function renderGaps() {
    const rows = filteredStageRows();
    $('#gapSummary').textContent = `${rows.length} product rows · ${new Set(rows.map(r => r.invoiceNumber).filter(Boolean)).size} invoices`;
    const from = $('#gapFrom').value, to = $('#gapTo').value;
    $('#printPeriod').textContent = from || to ? `Period: ${from ? fmtDate(from) : 'All dates'} – ${to ? fmtDate(to) : 'All dates'}` : 'Period: All dates';
    $('#gapRows').innerHTML = rows.map(r => `<tr><td>${fmtDate(r.date)}</td><td>${escapeHtml(r.customerName)}</td><td>${escapeHtml(r.itemName)}</td><td>${escapeHtml(r.itemCode)}</td><td>${escapeHtml(r.invoiceNumber)}</td><td>${escapeHtml(prettyStamp(r.oqcEnd))}</td><td class="print-hide">${escapeHtml(prettyStamp(r.loadingEnd))}</td><td class="print-hide">${escapeHtml(prettyStamp(r.invoiceTime))}</td><td class="print-hide">${escapeHtml(prettyStamp(r.gateOutTime))}</td><td>${escapeHtml(r.gap1 || '—')}</td><td>${escapeHtml(r.gap2 || '—')}</td><td>${escapeHtml(r.gap3 || '—')}</td></tr>`).join('');
    $('#gapEmpty').classList.toggle('hidden', rows.length > 0);
    $('.gap-report .table-wrap').classList.toggle('hidden', rows.length === 0);
    return rows;
  }
  function csvCell(value) { return `"${String(value ?? '').replaceAll('"', '""')}"`; }
  function download(filename, text, type) { const a = document.createElement('a'); a.href = URL.createObjectURL(new Blob([text], { type })); a.download = filename; a.click(); setTimeout(() => URL.revokeObjectURL(a.href), 1000); }
  function downloadCSV() {
    const rows = filteredRows(), headings = ['DATE','SHIFT','LOADING INCHARGE','HELPER COUNT','CUSTOMER','LOADING START','LOADING END','TOTAL HRS','VEHICLE NO','VEHICLE FEET','REMARKS'];
    const data = rows.map(r => [r.header.date,r.header.shift,displayIncharge(r.header.incharge),r.header.helperCount,r.customer,r.start,r.end,Number(r.totalHours).toFixed(2),r.vehicleNo,r.vehicleFeet,r.remarks]);
    download(`loading-report-${todayISO()}.csv`, [headings,...data].map(row => row.map(csvCell).join(',')).join('\r\n'), 'text/csv;charset=utf-8');
  }
  function confirmEntryTimes(rows) {
    const suspicious = rows.filter(row => row.end < row.start || hoursBetween(row.start, row.end) > 8);
    return !suspicious.length || confirm(suspicious.map(row => `${row.vehicleNo}: ${row.start} → ${row.end} (${durationText(hoursBetween(row.start, row.end))})`).join('\n') + '\nEnd time agle din ka hai ya duration 8 ghante se zyada hai. AM/PM aur timings check ki hain?');
  }
  async function saveForm(event) {
    event.preventDefault();
    const continuing = Boolean(state.activeShift);
    const date = continuing ? state.activeShift.date : $('#loadingDate').value;
    const shift = continuing ? state.activeShift.shift : $('#shift').value;
    const incharge = continuing ? state.activeShift.incharge : $('#incharge').value.trim();
    const helperCount = continuing ? state.activeShift.helperCount : Number($('#helperCount').value);
    const rows = $$('.vehicle-row').map(row => ({ customer: $('.customer',row).value.trim(), vehicleNo: $('.vehicle',row).value.trim().toUpperCase(), vehicleFeet: $('.feet',row).value.trim().toUpperCase(), start: $('.start',row).value, end: $('.end',row).value, remarks: $('.remarks',row).value.trim() }));
    if ((!continuing && (!date || !shift || !incharge || helperCount < 0)) || rows.some(r => !r.customer || !r.vehicleNo || !r.start || !r.end)) return showToast('Please complete all required fields.');
    if (!confirmEntryTimes(rows)) return;
    const header = state.activeShift || { id: uid(), date, shift, incharge, helperCount, createdAt: new Date().toISOString() };
    const items = rows.map(r => ({ id: uid(), loadingId: header.id, ...r, totalHours: Number(hoursBetween(r.start,r.end).toFixed(2)) }));
    if (!state.headers.some(row => row.id === header.id)) state.headers.push(header);
    const existingItemIds = new Set(state.items.map(row => row.id));
    state.items.push(...items.filter(item => !existingItemIds.has(item.id)));
    state.inchargeNames = [...new Set([...(state.inchargeNames || []), incharge])];
    state.activeShift = header;
    if (apiUrl) queueSave(header,items);
    persist();
    const saveButton = $('#loadingForm button[type="submit"]');
    saveButton.disabled = true;
    saveButton.textContent = 'Saving…';
    if (apiUrl) {
      setStorageStatus('Saving to server…', 'Waiting for the server to confirm the entry.');
      try {
        const shiftItems = state.pendingSaves.find(row => row.header.id === header.id)?.items || items;
        await sqlSave(header, shiftItems);
        const remote = await loadSheetData();
        if (!saveMatches(remote,header,shiftItems)) throw new Error('The vehicle entry was not found in the server after saving.');
        clearQueuedSave(header.id);
        mergeSheetData(remote);
        persist(); renderHome();
        refreshInchargeOptions();
        refreshCustomerOptions();
        setStorageStatus('Connected to server.', 'Entries are saved on the server and copied to the Google Sheet every 5 minutes.');
        $('#vehicleRows').replaceChildren(); addVehicleRow(); setActiveShiftMode(true); showToast('Vehicle saved to the server. Add the next vehicle.');
      } catch (error) {
        state.activeShift = header; persist(); renderHome(); refreshCustomerOptions();
        setStorageStatus('server save could not be confirmed.', `${error.message} This entry and other vehicles in this shift remain saved in this browser. The next save will retry this shift.`);
        $('#vehicleRows').replaceChildren(); addVehicleRow(); setActiveShiftMode(true); showToast('Saved in this browser. The next save will retry this shift to server.');
      } finally { saveButton.disabled = false; saveButton.textContent = state.activeShift ? 'Save vehicle & add next' : 'Save shift & vehicles'; }
      return;
    }
    renderHome(); refreshCustomerOptions();
    $('#vehicleRows').replaceChildren(); addVehicleRow(); setActiveShiftMode(true); showToast('Vehicle saved. Add the next vehicle; shift details are saved.');
    saveButton.disabled = false;
  }
  $('#newLoadingButton').addEventListener('click', openNew);
  $('#continueShiftButton').addEventListener('click', openNew);
  $('#finishShiftHomeButton').addEventListener('click', finishActiveShift);
  $('#finishShiftFormButton').addEventListener('click', finishActiveShift);
  $('#addVehicleToShiftButton').addEventListener('click', () => {
    const header = state.headers.find(row => row.id === currentDetailLoadingId);
    if (!header) return showToast('Shift entry nahi mili.');
    const sameGroup = state.activeShift && currentDetailHeaderIds.includes(state.activeShift.id);
    if (state.activeShift && !sameGroup && !confirm('Aap ek purani shift mein vehicle add kar rahe hain. Maujooda active shift ki entries saved rahengi; continue karein?')) return;
    state.activeShift = sameGroup ? state.activeShift : header; persist(); $('#loadingDetailsDialog').close(); openNew();
  });
  $('#editShiftDetailsButton').addEventListener('click', openEditShift);
  $('#editVehicleForm').addEventListener('submit', saveEditedVehicle);
  $('#loadingDetailsList').addEventListener('click', event => {
    const button = event.target.closest('.delete-vehicle-button');
    if (button) deleteVehicleEntry(button.dataset.itemId);
  });
  $('#editShiftForm').addEventListener('submit', saveEditedShift);
  $('#cancelEditVehicle').addEventListener('click', () => $('#editVehicleDialog').close());
  $('#cancelEditShift').addEventListener('click', () => $('#editShiftDialog').close());
  $('#addInchargeButton').addEventListener('click', () => {
    const entered = prompt('Naye loading incharge ka naam likhen:');
    const name = String(entered || '').trim().toUpperCase();
    if (!name) return;
    if (name === 'AJEET') return showToast('AJAY select karein.');
    if (!inchargeNames().includes(name)) state.inchargeNames.push(name);
    persist(); refreshInchargeOptions(); $('#incharge').value = name;
    showToast('Incharge added. It will sync to other devices after a loading entry is saved to the server.');
  });
  $('#addVehicleButton').addEventListener('click', () => addVehicleRow());
  $('#loadingForm').addEventListener('submit', saveForm);
  $$('[data-view]').forEach(el => el.addEventListener('click', () => { const view = el.dataset.view; if (view === 'new') openNew(); else navigate(view); }));
  ['filterFrom','filterTo','filterShift','filterIncharge'].forEach(id => $(`#${id}`).addEventListener('input', renderReports));
  $('#clearFilters').addEventListener('click', () => { ['filterFrom','filterTo','filterShift','filterIncharge'].forEach(id => $(`#${id}`).value = ''); renderReports(); });
  $('#csvButton').addEventListener('click', downloadCSV);
  ['gapFrom','gapTo','gapSearch'].forEach(id => $(`#${id}`).addEventListener('input', renderGaps));
  ['gapFrom','gapTo'].forEach(id => $(`#${id}`).addEventListener('change', loadStageRows));
  $('#clearGapFilters').addEventListener('click', () => { ['gapFrom','gapTo','gapSearch'].forEach(id => $(`#${id}`).value = ''); renderGaps(); });
  $('#printGapReport').addEventListener('click', () => {
    if (!renderGaps().length) return showToast('No product rows to include in this PDF.');
    const oldTitle = document.title; document.title = `Stage-Gap-Report-${todayISO()}`;
    window.addEventListener('afterprint', () => { document.title = oldTitle; }, { once: true });
    window.print();
  });
  const dialog = $('#backupDialog');
  $('#backupButton').addEventListener('click', () => dialog.showModal());
  $('#downloadBackup').addEventListener('click', () => download(`loading-log-backup-${todayISO()}.json`, JSON.stringify({ format: 'starish-loading-log-v1', ...state }, null, 2), 'application/json'));
  $('#restoreFile').addEventListener('change', async event => {
    const file = event.target.files[0]; if (!file) return;
    try {
      const imported = JSON.parse(await file.text());
      if (!Array.isArray(imported.headers) || !Array.isArray(imported.items) || imported.headers.some(h => !h.id || !h.date || !h.shift) || imported.items.some(i => !i.id || !i.loadingId || !i.vehicleNo)) throw new Error('The file does not have the expected loading log format.');
      const replace = confirm(`Replace the ${state.items.length} records saved in this browser with ${imported.items.length} records from the backup?`);
      if (!replace) return;
      state = { headers: imported.headers, items: imported.items, stageRows: imported.stageRows || [], customerNames: imported.customerNames || [], inchargeNames: imported.inchargeNames || [] }; persist(); refreshCustomerOptions(); renderHome(); $('#backupStatus').textContent = 'Backup restored.'; showToast('Backup restored successfully.');
    } catch (error) { $('#backupStatus').textContent = error.message || 'Could not read backup.'; }
    event.target.value = '';
  });
  $('#loadingDate').value = todayISO(); addVehicleRow(); refreshCustomerOptions(); renderHome();
  if (SQL) document.addEventListener('visibilitychange', () => { if (!document.hidden) syncFromSheet(); });
  if (apiUrl) syncFromSheet(); else setStorageStatus('server sync is not configured.', 'Records are saved in this browser until the server connector is set up.');
})();


