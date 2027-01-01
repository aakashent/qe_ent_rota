(() => {
  'use strict';

  const config = window.ROTA_CONFIG || {};
  const trustConfig = config.trusts || {};
  const trustOrder = ['QE', 'HGS'];
  const records = { QE: [], HGS: [] };
  const dateIndexes = { QE: null, HGS: null };
  const loadState = { QE: 'loading', HGS: 'loading' };
  let lastFetch = null;
  let installPrompt = null;
  let requestNumber = 0;
  let selectedMonthDate = null;
  let visibleMonthStart = null;
  let lastMonthQuery = '';
  let showAllSearchResults = false;
  let lastSearchMarkup = '';
  let nextDaysSiteFilter = null;
  let calendarPickerOpen = false;

  const $ = (id) => document.getElementById(id);
  const pastFilterKey = 'oncall:hide-past-shifts';
  const hidePast = $('hide-past-shifts');
  hidePast.checked = true;
  try { hidePast.checked = localStorage.getItem(pastFilterKey) !== 'false'; } catch {}

  const ui = {
    network: $('network-state'), updated: $('updated-label'), updatedPill: document.querySelector('.updated-pill'),
    todayLabel: $('today-label'), currentDate: $('current-date-heading'),
    nowList: $('now-rota-list'), monthList: $('month-rota-list'),
    monthGrid: $('month-date-grid'), selectedDateTitle: $('selected-date-title'), dateSectionToggle: $('date-selection-toggle'),
    previousDate: $('previous-date'), nextDate: $('next-date'), nextDaysToggle: $('next-days-toggle'), nextDaysFilter: $('next-days-filter'), nextDaysList: $('next-days-list'),
    calendarMonthLabel: $('calendar-month-label'), calendarMonthText: $('calendar-month-text'), calendarPicker: $('calendar-month-picker'),
    calendarYearSelect: $('calendar-year-select'), calendarMonthOptions: $('calendar-month-options'), calendarToday: $('calendar-today'), calendarPickerClose: $('calendar-picker-close'),
    previousMonth: $('previous-month'), nextMonth: $('next-month'),
    nowTab: $('now-tab'), monthTab: $('month-tab'), nowView: $('now-view'), monthView: $('month-view'),
    search: $('search-input'), clearSearch: $('clear-search'), searchResults: $('search-results'), refresh: $('refresh-button'),
    install: $('install-button'), theme: $('theme-button'), settings: $('settings-button'), settingsDialog: $('settings-dialog'),
    closeSettings: $('close-settings'), cancelSettings: $('cancel-settings'), saveSettings: $('save-settings'), firstSiteSetting: $('first-site-setting'), defaultSiteFilterSetting: $('default-site-filter-setting'),
    qeOpenSetting: $('qe-open-setting'), hgsOpenSetting: $('hgs-open-setting')
  };

  const dateFmt = new Intl.DateTimeFormat('en-GB', { timeZone: config.dateTimeZone || 'Europe/London', weekday: 'long', day: 'numeric', month: 'long', year: 'numeric' });
  const shortDateFmt = new Intl.DateTimeFormat('en-GB', { timeZone: config.dateTimeZone || 'Europe/London', day: 'numeric', month: 'short' });
  const weekdayFmt = new Intl.DateTimeFormat('en-GB', { timeZone: config.dateTimeZone || 'Europe/London', weekday: 'short' });
  const monthFmt = new Intl.DateTimeFormat('en-GB', { timeZone: config.dateTimeZone || 'Europe/London', month: 'long', year: 'numeric' });
  const timeFmt = new Intl.DateTimeFormat('en-GB', { timeZone: config.dateTimeZone || 'Europe/London', hour: '2-digit', minute: '2-digit' });

  function londonDateKey(date = new Date()) {
    const parts = new Intl.DateTimeFormat('en-CA', { timeZone: config.dateTimeZone || 'Europe/London', year: 'numeric', month: '2-digit', day: '2-digit' }).formatToParts(date);
    const part = Object.fromEntries(parts.map((x) => [x.type, x.value]));
    return `${part.year}-${part.month}-${part.day}`;
  }

  function keyToDate(key) {
    const [year, month, day] = key.split('-').map(Number);
    return new Date(Date.UTC(year, month - 1, day, 12));
  }

  function addDays(key, amount) {
    const date = keyToDate(key);
    date.setUTCDate(date.getUTCDate() + amount);
    return date.toISOString().slice(0, 10);
  }

  function monthStart(key) { return `${key.slice(0, 7)}-01`; }

  function monthEnd(key) {
    const [year, month] = key.split('-').map(Number);
    return new Date(Date.UTC(year, month, 0, 12)).toISOString().slice(0, 10);
  }

  function shiftMonth(key, amount) {
    const [year, month] = key.split('-').map(Number);
    return new Date(Date.UTC(year, month - 1 + amount, 1, 12)).toISOString().slice(0, 10);
  }

  function lookaheadEnd(start = todayKey()) {
    const configuredEnd = addDays(start, Math.max(1, Number(config.dateLookaheadDays) || 90));
    const siteEnds = trustOrder.map((trust) => records[trust]
      .filter((row) => row.date >= start
        && (row._hasConsultants ?? (row.consultants.length > 0))
        && (row._hasRegistrars ?? (row.registrars.length > 0)))
      .map((row) => row.date).sort().pop()).filter(Boolean).sort();
    const latestCommon = siteEnds.length === trustOrder.length ? siteEnds[0] : null;
    return latestCommon && latestCommon > configuredEnd ? latestCommon : configuredEnd;
  }

  function calendarRangeStart(end = lookaheadEnd()) {
    const firstDate = trustOrder.flatMap((trust) => records[trust].map((row) => row.date))
      .filter((day) => day <= end).sort()[0];
    return firstDate && firstDate < todayKey() ? firstDate : todayKey();
  }

  function lookaheadMonths(start, end) {
    const [sy, sm] = start.split('-').map(Number);
    const [ey, em] = end.split('-').map(Number);
    return Math.max(1, (ey - sy) * 12 + em - sm + 1);
  }

  function dateKey(value) {
    const raw = String(value ?? '').trim();
    if (!raw) return null;
    let match = raw.match(/^(\d{4})[-/](\d{1,2})[-/](\d{1,2})/);
    if (match) return validKey(+match[1], +match[2], +match[3]);
    match = raw.match(/^(\d{1,2})[/-](\d{1,2})[/-](\d{2,4})$/);
    if (match) return validKey(expandYear(+match[3]), +match[2], +match[1]);
    const monthNames = { jan: 1, feb: 2, mar: 3, apr: 4, may: 5, jun: 6, jul: 7, aug: 8, sep: 9, oct: 10, nov: 11, dec: 12 };
    match = raw.match(/(?:^[A-Za-z]{3,9}\s+)?(\d{1,2})[\s-]+([A-Za-z]{3,9})[\s,-]+(\d{2,4})/);
    if (match) {
      const month = monthNames[match[2].slice(0, 3).toLowerCase()];
      if (month) return validKey(expandYear(+match[3]), month, +match[1]);
    }
    match = raw.match(/^([A-Za-z]{3,9})\s+(\d{1,2}),?\s+(\d{2,4})$/);
    if (match) {
      const month = monthNames[match[1].slice(0, 3).toLowerCase()];
      if (month) return validKey(expandYear(+match[3]), month, +match[2]);
    }
    return null;
  }

  function expandYear(year) { return year < 100 ? 2000 + year : year; }
  function validKey(year, month, day) {
    const date = new Date(Date.UTC(year, month - 1, day, 12));
    if (date.getUTCFullYear() !== year || date.getUTCMonth() !== month - 1 || date.getUTCDate() !== day) return null;
    return `${year}-${String(month).padStart(2, '0')}-${String(day).padStart(2, '0')}`;
  }

  function cacheKey(trust) { return `oncall-rota-v1-${trust}`; }

  function applyCachedTrust(trust) {
    let saved = null;
    try { saved = JSON.parse(localStorage.getItem(cacheKey(trust)) || 'null'); } catch {}
    if (Array.isArray(saved?.rows) && saved.rows.length) {
      records[trust] = saved.rows;
      savedTimes[trust] = Number(saved.savedAt) || null;
      dateIndexes[trust] = null;
      loadState[trust] = 'cached';
    } else {
      records[trust] = [];
      dateIndexes[trust] = null;
      loadState[trust] = 'error';
    }
  }

  function applyFeedTrust(trust, result) {
    if (!result) {
      applyCachedTrust(trust);
      return;
    }
    if (result.status === 'unconfigured') {
      records[trust] = [];
      dateIndexes[trust] = null;
      loadState[trust] = 'unconfigured';
      return;
    }
    if (['fresh', 'fallback'].includes(result.status) && Array.isArray(result.rows) && result.rows.length) {
      records[trust] = result.rows;
      savedTimes[trust] = Date.now();
      dateIndexes[trust] = null;
      loadState[trust] = result.status;
      try { localStorage.setItem(cacheKey(trust), JSON.stringify({ savedAt: savedTimes[trust], rows: result.rows, fallback: result.status === "fallback" })); } catch {}
      return;
    }
    applyCachedTrust(trust);
  }

  async function refreshData() {
    const thisRequest = ++requestNumber;
    setRefreshBusy(true);
    updateFreshness();

    try {
      const response = await fetch(`./api/rota?_=${Date.now()}`, { cache: 'no-store' });
      const feed = await response.json();
      if (!response.ok || !feed?.sites) throw new Error(feed?.error || `Rota feed returned ${response.status}.`);
      if (thisRequest !== requestNumber) return;
      trustOrder.forEach((trust) => applyFeedTrust(trust, feed.sites[trust]));
      lastFetch = Number(feed.generatedAt) || Date.now();
    } catch (error) {
      if (thisRequest !== requestNumber) return;
      trustOrder.forEach((trust) => applyCachedTrust(trust));
      lastFetch = null;
    }
    setRefreshBusy(false);
    render();
  }

  function setRefreshBusy(busy) {
    ui.refresh.disabled = busy;
    ui.refresh.querySelector('span:first-child').classList.toggle('spinning', busy);
    ui.refresh.setAttribute('aria-busy', String(busy));
  }

  function todayKey() { return londonDateKey(new Date()); }
  function londonClock() {
    const parts = new Intl.DateTimeFormat('en-CA', { timeZone: config.dateTimeZone || 'Europe/London', year: 'numeric', month: '2-digit', day: '2-digit', hour: '2-digit', minute: '2-digit', hourCycle: 'h23' }).formatToParts(new Date());
    const part = Object.fromEntries(parts.map((x) => [x.type, x.value]));
    return { day: `${part.year}-${part.month}-${part.day}`, minute: Number(part.hour) * 60 + Number(part.minute) };
  }
  function rotaDay(clock) {
    const dayStart = (Number(config.dayStartHour) || 8) * 60;
    return clock.minute < dayStart ? addDays(clock.day, -1) : clock.day;
  }
  function findOnDate(trust, day) {
    if (!dateIndexes[trust]) dateIndexes[trust] = new Map(records[trust].map((row) => [row.date, row]));
    return dateIndexes[trust].get(day) || null;
  }
  function dateLabel(key) { return dateFmt.format(keyToDate(key)); }
  function shortDate(key) { return shortDateFmt.format(keyToDate(key)); }
  function weekday(key) { return weekdayFmt.format(keyToDate(key)); }

  function safeText(value) { return String(value || '').trim(); }

  const cover = createCoverParser((Number(config.dayStartHour) || 8) * 60, (Number(config.nightStartHour) || 17) * 60);

  function displayTime(value) { return `${String(Math.floor((value % 1440) / 60)).padStart(2, '0')}:${String(value % 60).padStart(2, '0')}`; }

  function namesHtml(value, label = '') {
    const raw = safeText(value);
    if (!raw) return '<span class="role-empty">No entry</span>';
    if (missingRotaValue(raw)) return '<span class="role-empty">—</span>';
    if (raw === cover.check) return '<strong>Check rota entry</strong>';
    const parts = cover.segments(raw, label);
    if (parts.length === 1 && !parts[0].check && parts[0].name === raw) return escapeHtml(raw);
    const shifts = parts.map((p) =>
      `<span class="cover-part"><span class="handover-note">${cover.timing(p)}</span>${escapeHtml(p.name)}</span>`
    ).join('<span class="cover-separator" aria-hidden="true"> · </span>');
    return shifts + `<span class="cover-part"><span class="handover-note">Original entry</span>${escapeHtml(raw)}</span>`;
  }

  function escapeHtml(value) {
    return String(value).replace(/[&<>"']/g, (char) => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;' })[char]);
  }

  function activeAssignments(trust, day, minute) {
    const dayStart = (Number(config.dayStartHour) || 8) * 60;
    const nightStart = (Number(config.nightStartHour) || 17) * 60;
    const sourceDay = minute < dayStart ? addDays(day, -1) : day;
    const row = findOnDate(trust, sourceDay);
    if (!row) return null;
    const slot = minute >= dayStart && minute < nightStart ? 'day' : 'night';
    const timeInRotaDay = minute < dayStart ? minute + 1440 : minute;
    const choose = (roles) => {
      const split = roles.filter((role) => /\b(day|night)\b/i.test(role.label));
      const selected = split.length ? split.filter((role) => new RegExp(`\\b${slot}\\b`, 'i').test(role.label)) : roles;
      return selected.map((role) => ({ label: role.label, value: cover.at(role.value, timeInRotaDay, role.label) })).filter((role) => safeText(role.value));
    };
    return [...choose(row.registrars), ...choose(row.consultants)];
  }

  function findNextHandover(trust, clock) {
    const current = activeAssignments(trust, clock.day, clock.minute);
    if (!current) return { current: [], next: null, ended: true };
    const roleKey = (label) => label.replace(/\s+(day|night)$/i, '');
    const baseline = new Map(current.map((role) => [roleKey(role.label), role]));
    const handovers = new Map();
    let ended = false;
    const maxMinutes = 7 * 24 * 60;
    for (let offset = 1; offset <= maxMinutes; offset += 1) {
      const total = clock.minute + offset;
      const day = addDays(clock.day, Math.floor(total / 1440));
      const minute = total % 1440;
      const next = activeAssignments(trust, day, minute);
      if (!next) { ended = true; break; }
      const nextByLabel = new Map(next.map((role) => [roleKey(role.label), role]));
      for (const [label, role] of baseline) {
        if (!handovers.has(label) && nextByLabel.get(label)?.value !== role.value) handovers.set(label, { day, minute });
      }
      if (handovers.size === baseline.size) break;
    }
    const at = [...handovers.values()].sort((a, b) => a.day.localeCompare(b.day) || a.minute - b.minute)[0] || null;
    const next = at ? activeAssignments(trust, at.day, at.minute) : null;
    const nextByLabel = new Map((next || []).map((role) => [roleKey(role.label), role]));
    const changed = at ? [...handovers.keys()].filter((label) => handovers.get(label).day === at.day && handovers.get(label).minute === at.minute).map((label) => ({ label, value: nextByLabel.get(label)?.value || '' })) : [];
    return { current, next, changed, unchanged: [...baseline.keys()].filter((label) => !changed.some((role) => role.label === label)), at, handovers: Object.fromEntries(handovers), ended };
  }

  function handoverWhen(at, today) {
    const time = displayTime(at.minute);
    if (at.day === today) return `${time} today`;
    if (at.day === addDays(today, 1)) return `${time} tomorrow`;
    return `${time} · ${shortDate(at.day)}`;
  }
  const expanded = {};
  const savedTimes = {};
  const sheet = $('sheet');
  const calendar = $('date-selection-content');
  const sitesShown = () => getNextDaysFilter() === 'BOTH' ? getTrustOrder() : [getNextDaysFilter()];

  function warning(trust) {
    const status = loadState[trust];
    let message = '';
    if (status === 'cached') {
      const stamp = savedTimes[trust] > 0 && savedTimes[trust] < 8640000000000000 ? new Date(savedTimes[trust]) : null;
      const when = stamp ? ' · ' + shortDate(londonDateKey(stamp)) + ' ' + timeFmt.format(stamp) : '';
      message = 'Saved copy' + when + '. Refresh failed. Verify cover before use.';
    } else if (status === 'fallback') message = 'Shorter fallback rota. Check dates and cover.';
    else if (status === 'error' || status === 'unconfigured') message = 'Rota unavailable.';
    return message ? `<div class="warn"><strong>${trust}</strong> ${escapeHtml(message)}</div>` : '';
  }

  function siteHeading(trust) {
    return `<span class="site"><svg aria-hidden="true" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="1.8" stroke-linecap="round" stroke-linejoin="round"><path d="M2 21h20M6 21V4a1 1 0 0 1 1-1h10a1 1 0 0 1 1 1v17M6 9H3v12M18 9h3v12M10 21v-5h4v5M10 8h4m-2-2v4M10 13h.1m3.9 0h.1"/></svg>${trust}</span>`;
  }

  function roleColumns(row) {
    if (!row) return '<p class="muted">No rota entry for this date.</p>';
    const day = displayTime((Number(config.dayStartHour) || 8) * 60);
    const night = displayTime((Number(config.nightStartHour) || 17) * 60);
    return '<div class="columns">' + [['Consultant', row.consultants], ['Registrar', row.registrars]].map(([title, roles]) => {
      const assignments = roles.map(role => {
        const time = /\bnight\b/i.test(role.label) ? night + '–' + day : /\bday\b/i.test(role.label) ? day + '–' + night : '';
        const label = role.label.replace(/\b(registrars?|spr|reg|st[1-8]|consultants?)\b/ig, '').trim();
        return `<div class="assignment"><small>${escapeHtml([label, time].filter(Boolean).join(' · ') || 'Cover')}</small>${namesHtml(role.value, role.label)}</div>`;
      }).join('');
      return `<section><h3>${title}</h3>${assignments || '<small>No column</small>'}</section>`;
    }).join('') + '</div>';
  }

  function nowCard(trust, day, snapshot, today) {
    const row = findOnDate(trust, day);
    const open = (expanded[trust] ??= isInitiallyOpen(trust));
    const isReg = label => /registrar|\bspr\b|\breg\b|\bst[1-8]\b/i.test(label);
    const roles = ['Consultant','Registrar'].map((title, i) => {
      const entries = snapshot.current.filter(role => isReg(role.label) === Boolean(i));
      const content = entries.map(role => {
        const key = role.label.replace(/\s+(day|night)$/i, '');
        const at = snapshot.handovers[key];
        const note = role.value === cover.check ? 'Check original entry' : at ? 'Until ' + handoverWhen(at, today)
          : snapshot.ended ? 'No further entry found' : 'No change found in 7 days';
        return `<b>${missingRotaValue(role.value) ? 'No entry' : namesHtml(role.value, role.label)}</b><small>${escapeHtml(note)}</small>`;
      }).join('');
      return `<span class="role"><span>${title}</span>${content || '<b class="muted">No entry</b>'}</span>`;
    }).join('');
    const change = snapshot.at ? `<div class="next"><svg aria-hidden="true" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="1.8" stroke-linecap="round" stroke-linejoin="round"><path d="M3 7h17l-4-4M21 17H4l4 4"/></svg><div><b>Next change</b> · ${handoverWhen(snapshot.at,today)}
      ${snapshot.changed.map(role => `<strong>${escapeHtml(role.label)}: ${missingRotaValue(role.value) ? 'No entry' : namesHtml(role.value)}</strong>`).join('')}</div></div>` : '';
    const label = trustConfig[trust]?.label || trust;
    return `<article class="card" data-trust="${trust}">
      ${warning(trust)}
      <button class="summary" aria-expanded="${open}" aria-controls="details-${trust}">
        <span class="line">${siteHeading(trust)}<svg class="arrow" aria-hidden="true" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="1.8" stroke-linecap="round" stroke-linejoin="round"><path d="m6 9 6 6 6-6"/></svg></span>
        ${loadState[trust] === 'loading' ? 'Loading…' : !row ? '<span class="muted">No rota entry for this shift.</span>' : '<span class="roles">' + roles + '</span>'}
      </button>
      ${change}
      <div class="extra" id="details-${trust}" ${open ? '' : 'hidden'}>
        <h3>${escapeHtml(label)} · ${weekday(day)} ${shortDate(day)}</h3>
        ${roleColumns(row)}
      </div>
    </article>`;
  }

  function renderNow() {
    const clock = londonClock();
    const day = rotaDay(clock);
    const daytime = day === clock.day && clock.minute < (Number(config.nightStartHour) || 17) * 60;
    ui.currentDate.textContent = ui.nowView.hidden ? (ui.search.value.trim() ? 'Search rota' : 'Next 30 days') : dateLabel(clock.day).replace(/ \d{4}$/, '');
    ui.todayLabel.innerHTML = ui.nowView.hidden ? '' : (daytime ? '<svg aria-hidden="true" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="1.8" stroke-linecap="round" stroke-linejoin="round"><circle cx="12" cy="12" r="4"/><path d="M12 2v2m0 16v2M2 12h2m16 0h2M5 5l1.5 1.5m11 11L19 19M5 19l1.5-1.5m11-11L19 5"/></svg>' : '<svg aria-hidden="true" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="1.8" stroke-linecap="round" stroke-linejoin="round"><path d="M21 13A9 9 0 0 1 11 3a9 9 0 1 0 10 10Z"/></svg>') +
      `${daytime ? 'Day' : 'Night'} cover · ${displayTime(clock.minute)}${day !== clock.day ? ' · ' + shortDate(day) + ' rota' : ''}`;
    const focused = document.activeElement?.closest?.('.summary')?.closest('.card')?.dataset.trust;
    ui.nowList.innerHTML = getTrustOrder().map(trust => nowCard(trust, day, findNextHandover(trust, clock), clock.day)).join('');
    if (focused) ui.nowList.querySelector('[aria-controls="details-' + focused + '"]')?.focus({preventScroll:true});
  }

  ui.nowList.addEventListener('click', event => {
    const button = event.target.closest('.summary');
    if (!button) return;
    const trust = button.closest('.card').dataset.trust;
    expanded[trust] = !expanded[trust];
    button.setAttribute('aria-expanded', String(expanded[trust]));
    $('details-' + trust).hidden = !expanded[trust];
  });

  function renderMonth() {
    const clock = londonClock();
    const today = clock.day;
    const end = lookaheadEnd(today);
    const start = calendarRangeStart(end);
    const query = ui.search.value.trim().toLowerCase();
    if (query !== lastMonthQuery) showAllSearchResults = false;
    lastMonthQuery = query;
    ui.clearSearch.hidden = ui.searchResults.hidden = $('search-options').hidden = !query;
    ui.nextDaysList.hidden = Boolean(query);
    if (!ui.monthView.hidden) ui.currentDate.textContent = query ? 'Search rota' : 'Next 30 days';
    if (query) {
      const first = hidePast.checked ? rotaDay(clock) : start;
      // Overnight cover belongs to the previous row, with minutes measured past midnight.
      const cutoff = first === clock.day ? clock.minute : clock.minute + 1440;
      const matches = [];
      const sites = sitesShown();
      for (let day = first; day <= end; day = addDays(day, 1)) {
        const entries = sites.flatMap(trust => {
          const row = findOnDate(trust, day);
          if (!row) return [];
          const roles = searchRoles(row, hidePast.checked && day === first ? cutoff : null);
          return roles.length ? [{ trust, roles }] : [];
        });
        if (entries.length && dayMatchesSearch(day, query, today, entries)) matches.push({ day, entries });
      }
      renderSearchResults(query, matches);
    }
    ui.nextDaysFilter.querySelectorAll('[data-next-filter]').forEach(button =>
      button.setAttribute('aria-pressed', String(button.dataset.nextFilter === getNextDaysFilter())));
    if (!query) renderNextDays(today, end);
    if (sheet.open) drawDay();
    if (calendar.open) renderMonthGrid(start, end, visibleMonthStart);
  }

  function renderNextDays(start, end) {
    const sites = sitesShown();
    const rows = [];
    for (let day = start; day <= end && rows.length < 30; day = addDays(day, 1)) {
      const label = weekday(day) + ' ' + shortDate(day);
      rows.push(`<button class="paper" data-next-date="${day}" aria-haspopup="dialog">
        <span class="dayhead">${label}<span>${day === start ? 'Today' : ''}</span><svg aria-hidden="true" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="1.8" stroke-linecap="round" stroke-linejoin="round"><path d="m9 6 6 6-6 6"/></svg></span>
        <span class="table"><span></span><small>Consultant</small><small>Registrar</small></span>
        ${sites.map(trust => compactSiteRow(trust, day)).join('')}
      </button>`);
    }
    ui.nextDaysList.innerHTML = rows.join('');
  }

  ui.nextDaysList.addEventListener('click', event => {
    const row = event.target.closest('[data-next-date]');
    if (row) openDay(row.dataset.nextDate);
  });

  function missingRotaValue(value) { return !safeText(value) || /^#N\/A$/i.test(safeText(value)); }

  function compactCoverHtml(value, label = '') {
    const raw = safeText(value);
    if (missingRotaValue(raw)) return '<span class="lookahead-dash">—</span>';
    const parsed = cover.segments(raw, label);
    if (parsed.some(p => p.check)) return `<span>${cover.check}: ${escapeHtml(raw)}</span>`;
    if (parsed.length === 1 && parsed[0].name === raw) return `<span>${escapeHtml(raw)}</span>`;
    return parsed.map(p => `<span class="consultant-period"><span class="consultant-period-time">${cover.timing(p)}</span><span>${escapeHtml(p.name)}</span></span>`).join('');
  }

  function compactConsultantsHtml(roles) {
    const day = roles.find((role) => /\bday\b/i.test(role.label));
    const night = roles.find((role) => /\bnight\b/i.test(role.label));
    if (day && night && roles.length === 2) {
      if (missingRotaValue(day.value) && missingRotaValue(night.value)) return '<span class="lookahead-dash">—</span>';
      if (!missingRotaValue(day.value) && !missingRotaValue(night.value) && safeText(day.value).toLocaleLowerCase('en-GB') === safeText(night.value).toLocaleLowerCase('en-GB')) return compactCoverHtml(day.value);
      return `<span class="consultant-shift"><span class="consultant-shift-label">Day</span>${compactCoverHtml(day.value, day.label)}</span><span class="consultant-shift"><span class="consultant-shift-label">Night</span>${compactCoverHtml(night.value, night.label)}</span>`;
    }
    const usable = roles.filter((role) => safeText(role.value));
    return usable.length ? usable.map((role) => compactCoverHtml(role.value, role.label)).join('') : '<span class="lookahead-dash">—</span>';
  }

  function compactSiteRow(trust, day) {
    const row = findOnDate(trust, day);
    return `<span class="table"><strong class="abbr">${trust}</strong><span>${compactConsultantsHtml(row?.consultants || [])}</span><span>${compactConsultantsHtml(row?.registrars || [])}</span></span>`;
  }

  function drawDay() {
    const today = todayKey();
    const day = selectedMonthDate;
    const end = lookaheadEnd(today);
    const start = calendarRangeStart(end);
    const focus = document.activeElement;
    ui.selectedDateTitle.dateTime = day;
    const [dayName, fullDate] = dateLabel(day).split(', ');
    ui.selectedDateTitle.innerHTML = fullDate ? '<span>' + dayName + '</span>' + fullDate : dayName;
    ui.previousDate.disabled = day <= start;
    ui.nextDate.disabled = day >= end;
    $('go-today').disabled = day === today;
    const nightEnd = displayTime((Number(config.dayStartHour) || 8) * 60);
    ui.monthList.innerHTML = sitesShown().map(trust => `<section>
      <h3 class="section">${siteHeading(trust)}</h3>${roleColumns(findOnDate(trust, day))}
    </section>`).join('') + `<p class="foot">Standard night shift to ${nightEnd} on ${weekday(addDays(day, 1))} ${shortDate(addDays(day, 1))} · UK time</p>`;
    if (focus?.disabled) (ui.previousDate.disabled ? ui.nextDate : ui.previousDate).focus({preventScroll:true});
  }

  function openDay(day) {
    const end = lookaheadEnd();
    if (!day || day > end || day < calendarRangeStart(end)) return;
    selectedMonthDate = day;
    if (calendar.open) calendar.close();
    drawDay();
    if (!sheet.open) sheet.showModal();
    sheet.scrollTop = 0;
  }

  function navigateDate(amount) {
    if (sheet.open) openDay(addDays(selectedMonthDate, amount));
  }

  function chooseDate() {
    if (sheet.open) sheet.close();
    visibleMonthStart = monthStart(selectedMonthDate || todayKey());
    closeCalendarPicker();
    calendar.showModal();
    renderMonth();
    calendar.scrollTop = 0;
  }

  function finishBrowsing() {
    const day = selectedMonthDate;
    sheet.close();
    const selector = ui.search.value.trim() ? '[data-search-date="' + day + '"]' : '[data-next-date="' + day + '"]';
    const row = ui.monthView.querySelector(selector);
    if (row) {
      ui.monthView.querySelector('[aria-current="date"]')?.removeAttribute('aria-current');
      row.setAttribute('aria-current','date');
      row.scrollIntoView({block:'nearest'});
      row.focus({preventScroll:true});
    }
  }

  $('close-day').addEventListener('click', finishBrowsing);
  $('go-today').addEventListener('click', () => openDay(todayKey()));
  $('jump-date').addEventListener('click', chooseDate);
  $('pick-today').addEventListener('click', () => openDay(todayKey()));
  $('close-calendar').addEventListener('click', () => calendar.close());
  sheet.addEventListener('keydown', event => {
    if (event.altKey || event.ctrlKey || event.metaKey || event.shiftKey) return;
    if (!['ArrowLeft','ArrowRight'].includes(event.key)) return;
    event.preventDefault();
    navigateDate(event.key === 'ArrowLeft' ? -1 : 1);
  });
  sheet.addEventListener('cancel', event => { event.preventDefault(); finishBrowsing(); });
  let finger;
  sheet.addEventListener('touchstart', event => {
    finger = event.touches.length === 1 && event.target.closest('#month-rota-list') ? event.touches[0] : null;
  }, {passive:true});
  sheet.addEventListener('touchcancel', () => { finger = null; });
  sheet.addEventListener('touchend', event => {
    const first = finger;
    finger = null;
    if (!first || event.touches.length || first.clientX < 25 || first.clientX > window.innerWidth - 25) return;
    const dx = event.changedTouches[0].clientX - first.clientX;
    const dy = event.changedTouches[0].clientY - first.clientY;
    if (Math.abs(dx) > 55 && Math.abs(dx) > Math.abs(dy) * 1.7) navigateDate(dx < 0 ? 1 : -1);
  }, {passive:true});
  for (const dialog of [sheet, calendar]) dialog.addEventListener('click', event => {
    if (event.target !== dialog) return;
    const b = dialog.getBoundingClientRect();
    if (event.clientX < b.left || event.clientX > b.right || event.clientY < b.top || event.clientY > b.bottom) {
      if (dialog === sheet) finishBrowsing();
      else calendar.close();
    }
  });

  // Match and display the same shifts. Do not change the underlying full-day rota.
  function searchRoles(row, cutoff) {
    const roles = [...row.registrars, ...row.consultants].filter(role => !missingRotaValue(role.value));
    if (cutoff === null) return roles;
    return roles.flatMap(role => {
      const parts = cover.segments(role.value, role.label);
      const remaining = parts.filter(part => part.to > cutoff);
      if (!remaining.length) return [];
      // An unparseable entry may still be relevant. Keep its wording and flag it for checking.
      if (parts.length === 1 && parts[0].check) return [{ ...role, value: cover.check + ': ' + role.value }];
      if (parts.length === 1 && parts[0].name === safeText(role.value)) return [role];
      return remaining.map(part => ({ label: role.label + ' ' + cover.timing(part), value: part.name }));
    });
  }

  function dayMatchesSearch(day, query, start, entries) {
    if (query === 'today') return day === start;
    if (query === 'tomorrow') return day === addDays(start, 1);
    if (dateKey(query) === day) return true;
    const shortNumeric = query.match(/^(\d{1,2})[/-](\d{1,2})$/);
    if (shortNumeric) {
      const date = keyToDate(day);
      return date.getUTCDate() === Number(shortNumeric[1]) && date.getUTCMonth() + 1 === Number(shortNumeric[2]);
    }
    const roles = entries.flatMap(entry => entry.roles).map(role => role.label + ' ' + role.value);
    const text = [dateLabel(day), ...roles].join(' ').toLocaleLowerCase('en-GB');
    return text.includes(query) || query.split(/\s+/).every((term) => text.includes(term));
  }

  function highlightMatch(value, query) {
    const text = String(value || '');
    const terms = query.trim().split(/\s+/).filter(Boolean).sort((a, b) => b.length - a.length);
    if (!terms.length) return escapeHtml(text);
    const pattern = new RegExp(`(${terms.map((term) => term.replace(/[.*+?^${}()|[\]\\]/g, '\\$&')).join('|')})`, 'gi');
    return text.split(pattern).map((part) => terms.some((term) => part.toLocaleLowerCase('en-GB') === term.toLocaleLowerCase('en-GB')) ? `<mark>${escapeHtml(part)}</mark>` : escapeHtml(part)).join('');
  }

  function renderSearchResults(query, matches) {
    const shown = showAllSearchResults ? matches : matches.slice(0, 12);
    const rows = shown.map(({ day, entries }) => {
      const weekend = [0, 6].includes(keyToDate(day).getUTCDay());
      const summaries = entries.map(({ trust, roles }) => {
        return `<span class="search-trust"><strong>${escapeHtml(trust)}:</strong> ${roles.map((role) => `${escapeHtml(role.label)} ${highlightMatch(role.value, query)}`).join(' · ')}</span>`;
      }).filter(Boolean).join(' ');
      return `<button class="search-result${weekend ? ' is-weekend' : ''}" type="button" aria-haspopup="dialog" data-search-date="${day}"><span class="search-result-date">${highlightMatch(dateLabel(day), query)}</span><span class="search-result-roles">${summaries || '<span class="role-empty">Rota entry</span>'}</span></button>`;
    }).join('');
    const more = matches.length > shown.length ? `<button class="search-result-more" type="button" id="show-all-results">Show all ${matches.length} matching dates</button>` : '';
    const count = `${matches.length} match${matches.length === 1 ? '' : 'es'}`;
    if ($('search-count').textContent !== count) $('search-count').textContent = count;
    const empty = hidePast.checked ? 'No current or upcoming shifts found. Turn off “Hide past shifts” to include earlier cover.' : 'No matching rota entries found.';
    const markup = (rows || '<p class="no-results">' + empty + '</p>') + more;
    // Leave focused results alone when the clock ticks but the shifts have not changed.
    if (markup === lastSearchMarkup) return;
    lastSearchMarkup = markup;
    ui.searchResults.innerHTML = markup;
    ui.searchResults.querySelectorAll('[data-search-date]').forEach((button) => {
      button.addEventListener('click', () => {
        openDay(button.dataset.searchDate);
      });
    });
    ui.searchResults.querySelector('#show-all-results')?.addEventListener('click', () => { showAllSearchResults = true; renderMonth(); });
  }

  function renderMonthGrid(rangeStart, rangeEnd, month) {
    const lastDay = monthEnd(month);
    const weekdayOffset = (keyToDate(month).getUTCDay() + 6) % 7;
    const gridStart = addDays(month, -weekdayOffset);
    const gridEndOffset = 6 - ((keyToDate(lastDay).getUTCDay() + 6) % 7);
    const gridEnd = addDays(lastDay, gridEndOffset);
    ui.calendarMonthText.textContent = monthFmt.format(keyToDate(month));
    ui.calendarMonthLabel.setAttribute('aria-expanded', String(calendarPickerOpen));
    ui.calendarPicker.hidden = !calendarPickerOpen;
    renderCalendarMonthPicker(rangeStart, rangeEnd, month);
    const previousStart = shiftMonth(month, -1);
    const nextStart = shiftMonth(month, 1);
    ui.previousMonth.disabled = monthEnd(previousStart) < rangeStart;
    ui.nextMonth.disabled = nextStart > rangeEnd;
    const buttons = [];
    for (let day = gridStart; day <= gridEnd; day = addDays(day, 1)) {
      const insideMonth = day >= month && day <= lastDay;
      const insideRange = day >= rangeStart && day <= rangeEnd;
      const available = insideMonth && insideRange;
      const rowExists = sitesShown().some((trust) => findOnDate(trust, day));
      const selected = day === selectedMonthDate;
      const classes = ['calendar-day'];
      if ([0, 6].includes(keyToDate(day).getUTCDay())) classes.push('is-weekend');
      if (!insideMonth) classes.push('is-outside');
      else if (!insideRange) classes.push('is-unavailable');
      if (selected) classes.push('is-selected');
      if (day === todayKey()) classes.push('is-today');
      const dayNumber = keyToDate(day).getUTCDate();
      const accessible = dateLabel(day) + (rowExists ? '' : '. No rota entry found.');
      buttons.push(`<button class="${classes.join(' ')}" type="button" data-date="${day}" aria-label="${escapeHtml(accessible)}" aria-pressed="${selected}"${available ? '' : ' disabled'}><span>${dayNumber}</span>${rowExists ? '<i class="calendar-dot" aria-hidden="true"></i>' : ''}</button>`);
    }
    ui.monthGrid.innerHTML = buttons.join('');
    ui.monthGrid.querySelectorAll('.calendar-day:not(:disabled)').forEach((button) => {
      button.addEventListener('click', () => {
        openDay(button.dataset.date);
      });
    });
  }

  function availableCalendarMonths(rangeStart, rangeEnd) {
    const months = new Set();
    trustOrder.forEach((trust) => records[trust].forEach((row) => {
      if (row.date >= rangeStart && row.date <= rangeEnd) months.add(monthStart(row.date));
    }));
    return [...months].sort();
  }

  function renderCalendarMonthPicker(rangeStart, rangeEnd, visibleMonth) {
    const available = availableCalendarMonths(rangeStart, rangeEnd);
    const years = [...new Set(available.map((month) => month.slice(0, 4)))];
    const visibleYear = visibleMonth.slice(0, 4);
    const pickerYear = years.includes(visibleYear) ? visibleYear : (years[0] || visibleYear);
    ui.calendarYearSelect.disabled = !years.length;
    ui.calendarYearSelect.innerHTML = years.length
      ? years.map((year) => `<option value="${year}"${year === pickerYear ? ' selected' : ''}>${year}</option>`).join('')
      : '<option value="">No rota data</option>';
    const monthNames = ['Jan', 'Feb', 'Mar', 'Apr', 'May', 'Jun', 'Jul', 'Aug', 'Sep', 'Oct', 'Nov', 'Dec'];
    const currentMonth = monthStart(todayKey());
    ui.calendarMonthOptions.innerHTML = monthNames.map((name, index) => {
      const key = `${pickerYear}-${String(index + 1).padStart(2, '0')}-01`;
      const enabled = available.includes(key);
      const classes = ['calendar-month-option'];
      if (key === currentMonth) classes.push('is-current');
      if (key === visibleMonth) classes.push('is-selected');
      return `<button class="${classes.join(' ')}" type="button" data-picker-month="${key}"${key === currentMonth ? ' aria-current="date"' : ''}${enabled ? '' : ' disabled'}>${name}</button>`;
    }).join('');
  }

  function navigateToMonth(month) {
    visibleMonthStart = month;
    calendarPickerOpen = false;
    renderMonth();
  }

  function navigateToYear(year) {
    const end = lookaheadEnd();
    const start = calendarRangeStart(end);
    const months = availableCalendarMonths(start, end).filter((month) => month.startsWith(`${year}-`));
    if (months.length) {
      visibleMonthStart = months[0];

      calendarPickerOpen = true;
      renderMonth();
    }
  }

  function closeCalendarPicker() {
    calendarPickerOpen = false;
    ui.calendarPicker.hidden = true;
    ui.calendarMonthLabel.setAttribute('aria-expanded', 'false');
  }

  function navigateMonth(amount) {
    visibleMonthStart = shiftMonth(visibleMonthStart, amount);
    calendarPickerOpen = false;
    renderMonth();
  }

  function getTrustOrder() {
    const first = readDisplaySettings()?.first || queryFirstSite() || 'HGS';
    return first === 'QE' ? ['QE', 'HGS'] : ['HGS', 'QE'];
  }

  function getNextDaysFilter() {
    if (nextDaysSiteFilter) return nextDaysSiteFilter;
    const saved = readDisplaySettings();
    nextDaysSiteFilter = saved?.lookaheadFilter || saved?.first || queryFirstSite() || 'BOTH';
    return nextDaysSiteFilter;
  }

  function saveNextDaysFilter(filter) {
    const saved = readDisplaySettings();
    const queryFirst = queryFirstSite();
    const first = filter === 'HGS' || filter === 'QE' ? filter : saved?.first || queryFirst || 'HGS';
    const open = saved?.open || { QE: false, HGS: false };
    const value = { first, open, lookaheadFilter: filter };
    nextDaysSiteFilter = filter;
    try { localStorage.setItem('oncall:display-settings', JSON.stringify(value)); } catch {}
    renderNow();
    renderMonth();
    updateFreshness();
  }

  function queryFirstSite() {
    const first = new URLSearchParams(window.location.search).get('first')?.toUpperCase();
    return first === 'QE' || first === 'HGS' ? first : null;
  }

  function readDisplaySettings() {
    try {
      const value = JSON.parse(localStorage.getItem('oncall:display-settings') || 'null');
      if (!value || !['QE', 'HGS'].includes(value.first)) return null;
      const lookaheadFilter = ['BOTH', 'QE', 'HGS'].includes(value.lookaheadFilter) ? value.lookaheadFilter : value.first;
      return { first: value.first, open: { QE: !!value.open?.QE, HGS: !!value.open?.HGS }, lookaheadFilter };
    } catch { return null; }
  }

  function isInitiallyOpen(trust) {
    const saved = readDisplaySettings();
    return saved ? saved.open[trust] : false;
  }

  function settingsDraft() {
    const saved = readDisplaySettings();
    if (saved) return saved;
    const first = queryFirstSite() || 'HGS';
    return { first, open: { QE: false, HGS: false }, lookaheadFilter: queryFirstSite() || 'BOTH' };
  }

  function openSettings() {
    const draft = settingsDraft();
    ui.firstSiteSetting.value = draft.first;
    ui.defaultSiteFilterSetting.value = draft.lookaheadFilter;
    ui.qeOpenSetting.checked = draft.open.QE;
    ui.hgsOpenSetting.checked = draft.open.HGS;
    ui.theme.value = theme;
    ui.settingsDialog.showModal();
  }

  function saveSettings() {
    const lookaheadFilter = ui.defaultSiteFilterSetting.value;
    const first = lookaheadFilter === 'HGS' || lookaheadFilter === 'QE' ? lookaheadFilter : ui.firstSiteSetting.value;
    const value = { first, open: { QE: ui.qeOpenSetting.checked, HGS: ui.hgsOpenSetting.checked }, lookaheadFilter };
    nextDaysSiteFilter = lookaheadFilter;
    try { localStorage.setItem('oncall:display-settings', JSON.stringify(value)); } catch {}
    setTheme(ui.theme.value);
    trustOrder.forEach(trust => { expanded[trust] = value.open[trust]; });
    ui.settingsDialog.close();
    render();
  }
  function updateFreshness() {
    const warnings = sitesShown().map(warning).join('');
    ui.network.innerHTML = (!navigator.onLine ? '<div class="warn">Offline. Verify cover before use.</div>' : '') + (ui.nowView.hidden ? warnings : '');
    const saved = trustOrder.filter(trust => loadState[trust] === 'cached');
    const partial = trustOrder.some(trust => loadState[trust] !== 'fresh');
    ui.updatedPill.classList.toggle('is-stale', partial || !navigator.onLine);
    const stamp = lastFetch && Number.isFinite(lastFetch) && lastFetch < 8640000000000000 ? timeFmt.format(new Date(lastFetch)) : '';
    ui.updated.textContent = !navigator.onLine ? 'Offline' : saved.length ? saved.join(' & ') + ' saved' :
      trustOrder.some(t => loadState[t] === 'loading') ? 'Checking…' : partial ? 'Check data' : 'Updated ' + stamp;
    $('sheet-warning').innerHTML = warnings;
    $('calendar-warning').innerHTML = warnings;
  }

  function render() {
    renderNow();
    renderMonth();
    updateFreshness();
  }

  function setView(view) {
    const month = view === 'month';
    ui.nowView.hidden = month; ui.monthView.hidden = !month;
    ui.nowTab.setAttribute('aria-pressed', String(!month)); ui.monthTab.setAttribute('aria-pressed', String(month));
    renderNow();
    if (month) renderMonth();
    updateFreshness();
  }

  ui.nowTab.addEventListener('click', () => setView('now'));
  ui.monthTab.addEventListener('click', () => setView('month'));
  ui.previousMonth.addEventListener('click', () => navigateMonth(-1));
  ui.nextMonth.addEventListener('click', () => navigateMonth(1));
  ui.calendarMonthLabel.addEventListener('click', () => {
    calendarPickerOpen = !calendarPickerOpen;
    renderMonth();
  });
  ui.calendarYearSelect.addEventListener('change', () => navigateToYear(ui.calendarYearSelect.value));
  ui.calendarMonthOptions.addEventListener('click', (event) => {
    const button = event.target.closest('[data-picker-month]:not(:disabled)');
    if (button) navigateToMonth(button.dataset.pickerMonth);
  });
  ui.calendarToday.addEventListener('click', () => openDay(todayKey()));
  ui.calendarPickerClose.addEventListener('click', closeCalendarPicker);
  document.addEventListener('click', (event) => {
    if (!calendarPickerOpen || ui.calendarPicker.contains(event.target) || ui.calendarMonthLabel.contains(event.target)) return;
    closeCalendarPicker();
  });
  document.addEventListener('keydown', (event) => {
    if (event.key === 'Escape' && calendarPickerOpen && calendar.open) { event.preventDefault(); closeCalendarPicker(); }
  });
  ui.previousDate.addEventListener('click', () => navigateDate(-1));
  ui.nextDate.addEventListener('click', () => navigateDate(1));
  ui.dateSectionToggle.addEventListener('click', chooseDate);
  ui.nextDaysToggle.addEventListener('click', () => { ui.search.value = ''; renderMonth(); openDay(todayKey()); });
  ui.nextDaysFilter.querySelectorAll('[data-next-filter]').forEach((button) => button.addEventListener('click', () => saveNextDaysFilter(button.dataset.nextFilter)));
  ui.defaultSiteFilterSetting.addEventListener('change', () => {
    if (ui.defaultSiteFilterSetting.value === 'HGS' || ui.defaultSiteFilterSetting.value === 'QE') ui.firstSiteSetting.value = ui.defaultSiteFilterSetting.value;
  });
  ui.firstSiteSetting.addEventListener('change', () => {
    if (ui.defaultSiteFilterSetting.value !== 'BOTH') ui.defaultSiteFilterSetting.value = ui.firstSiteSetting.value;
  });
  ui.refresh.addEventListener('click', refreshData);
  hidePast.addEventListener('change', () => {
    try { localStorage.setItem(pastFilterKey, String(hidePast.checked)); } catch {}
    showAllSearchResults = false;
    renderMonth();
  });
  ui.search.addEventListener('input', renderMonth);
  ui.clearSearch.addEventListener('click', () => { ui.search.value = ''; renderMonth(); ui.search.focus(); });
  ui.settings.addEventListener('click', openSettings);
  ui.closeSettings.addEventListener('click', () => ui.settingsDialog.close());
  ui.cancelSettings.addEventListener('click', () => ui.settingsDialog.close());
  ui.saveSettings.addEventListener('click', saveSettings);
  ui.settingsDialog.addEventListener('click', event => {
    if (event.target !== ui.settingsDialog) return;
    const b = ui.settingsDialog.getBoundingClientRect();
    if (event.clientX < b.left || event.clientX > b.right || event.clientY < b.top || event.clientY > b.bottom) ui.settingsDialog.close();
  });
  const themes = ['auto', 'light', 'dark'];
  let theme = 'auto';
  try { theme = themes.includes(localStorage.getItem('oncall:theme')) ? localStorage.getItem('oncall:theme') : 'auto'; } catch {}
  const themeMeta = document.querySelector('meta[name="theme-color"]');
  const systemDark = window.matchMedia?.('(prefers-color-scheme: dark)');
  function syncThemeMeta() {
    if (!themeMeta) return;
    const dark = theme === 'dark' || (theme === 'auto' && systemDark?.matches);
    themeMeta.content = dark ? '#0e161f' : '#f2f4f8';
  }
  function setTheme(value) {
    theme = value;
    if (theme === 'auto') document.documentElement.removeAttribute('data-theme');
    else document.documentElement.dataset.theme = theme;
    ui.theme.value = theme;
    try { localStorage.setItem('oncall:theme', theme); } catch {}
    syncThemeMeta();
  }
  setTheme(theme);
  systemDark?.addEventListener?.('change', () => { if (theme === 'auto') syncThemeMeta(); });
  window.addEventListener('online', () => { ui.network.textContent = 'Back online'; refreshData(); });
  window.addEventListener('offline', updateFreshness);
  window.addEventListener('focus', () => {
    if (!ui.monthView.hidden && lastMonthQuery && hidePast.checked) renderMonth();
    if (!lastFetch || Date.now() - lastFetch > (Number(config.refreshEveryMs) || 300000)) refreshData();
  });
  window.setInterval(() => {
    if (navigator.onLine) refreshData();
  }, Number(config.refreshEveryMs) || 300000);

  window.addEventListener('beforeinstallprompt', (event) => {
    event.preventDefault(); installPrompt = event; ui.install.hidden = false;
  });
  ui.install.addEventListener('click', async () => {
    if (!installPrompt) return;
    installPrompt.prompt();
    await installPrompt.userChoice;
    installPrompt = null; ui.install.hidden = true;
  });
  window.addEventListener('appinstalled', () => { ui.install.hidden = true; });

  if ('serviceWorker' in navigator && location.protocol.startsWith('http')) {
    window.addEventListener('load', () => navigator.serviceWorker.register('./sw.js').catch(() => {}));
  }

  const savedQuery = new URLSearchParams(window.location.search).get('view');
  setView(savedQuery === 'month' ? 'month' : 'now');
  render();
  refreshData();
  let listDay = todayKey();
  window.setInterval(() => {
    renderNow();
    const today = todayKey();
    if (listDay !== today || (!ui.monthView.hidden && lastMonthQuery && hidePast.checked)) {
      listDay = today;
      renderMonth();
    }
    updateFreshness();
  }, 60000);
})();

// BEGIN timed cover (also embedded in the standalone Scriptable widget)
function createCoverParser(dayStart, nightStart) {
  const cache = new Map();
  const check = 'Check rota entry';
  const clock = String.raw`\d{1,2}(?:[:.]?\d{2})?\s*(?:[ap]m)?`;
  const range = `(${clock})\\s*[-–—]\\s*(${clock})`;
  const beforeName = new RegExp(`^${range}(?:\\s*[:,–—-]\\s*|\\s+)(.+)$`, 'i');
  const afterName = new RegExp(`^(.+?)\\s+${range}$`, 'i');
  const starts = new RegExp(`^(?:after|from|post)\\s+(${clock})(?:\\s*[:,–—-]\\s*|\\s+)(.+)$`, 'i');
  const suffix = new RegExp(`^(.+?)\\s+(after|from|post|until|till|before)\\s+(${clock})(\\s*\\([^()]*\\))?$`, 'i');
  const timed = /\b(?:after|from|until|till|before|then)\b|\bpost\s*\d|\d\s*[-–—]\s*\d|\d[:.]\d|\b\d{3,4}\b|\d\s*[ap]m\b/i;

  // Work in minutes since midnight of the rota date, including the next morning.
  // Bare hours are only allowed in ranges; keep both readings until the other
  // shifts and column boundaries rule out all but one.
  function times(token, isEnd, allowBare) {
    const m = token.trim().match(/^(\d{1,2})(?:[:.]?(\d{2}))?\s*([ap]m)?$/i);
    if (!m) return [];
    const h = Number(m[1]), mins = Number(m[2] || 0);
    if (mins > 59 || h > 23) return [];
    let hours = [h];
    if (m[3]) {
      if (h < 1 || h > 12) return [];
      hours = [h % 12 + (m[3].toLowerCase() === 'pm' ? 12 : 0)];
    } else if (!m[2]) {
      if (!allowBare) return [];
      if (h >= 1 && h <= 12 && !m[1].startsWith('0')) hours = [h % 12, h % 12 + 12];
    }
    return hours.map((hour) => {
      const minute = hour * 60 + mins;
      return minute < dayStart || (isEnd && minute === dayStart) ? minute + 1440 : minute;
    });
  }

  function readPart(part) {
    let m = part.match(beforeName);
    if (m) return { name: m[3], start: times(m[1], false, true), end: times(m[2], true, true) };
    m = part.match(afterName);
    if (m) return { name: m[1], start: times(m[2], false, true), end: times(m[3], true, true) };
    m = part.match(starts);
    if (m) return { name: m[2], start: times(m[1], false, false) };
    m = part.match(suffix);
    if (m) {
      const end = /^(until|till|before)$/i.test(m[2]);
      const name = m[1] + (m[4] ? ' ' + m[4].trim() : '');
      return { name, [end ? 'end' : 'start']: times(m[3], end, false) };
    }
    return { name: part };
  }

  function parse(raw, slot) {
    const start = slot === 'night' ? nightStart : dayStart;
    const end = slot === 'day' ? nightStart : dayStart + 1440;
    const unknown = { name: check, check: true };
    const fallback = [{ ...unknown, from: start, to: end }];
    if (!timed.test(raw)) return [{ name: raw, from: start, to: end }];
    if (raw.length > 1000) return fallback;
    const parts = raw.split(/\s*(?:\/|;|,\s*(?:then\b)?|\bthen\b|\n+)\s*/i).map(readPart);
    if (parts.length > 24 || parts.some(p =>
      !p.name || timed.test(p.name) || !/[a-z]/i.test(p.name) || /\d/.test(p.name)
    )) return fallback;

    // A boundary may be stated on either side. Never infer a split between
    // two untimed names, silently reorder entries or extend an explicit end.
    let options = [[]];
    for (const part of parts) {
      const next = [];
      for (const rows of options) {
        const previous = rows[rows.length - 1];
        if (previous && previous.to === null && !part.start) continue;
        for (const from of part.start || [previous ? previous.to : start]) {
          if (from < start || from >= end) continue;
          if (previous && (from <= previous.from || (previous.to !== null && from < previous.to))) continue;
          for (const to of part.end || [null]) {
            if (to !== null && (to <= from || to > end)) continue;
            const extended = rows.slice();
            if (previous && previous.to === null) extended[extended.length - 1] = { ...previous, to: from };
            extended.push({ name: part.name, from, to });
            next.push(extended);
            if (next.length > 64) return fallback;
          }
        }
      }
      options = next;
    }
    if (options.length !== 1) return fallback;
    const segments = [];
    let cursor = start;
    for (const row of options[0]) {
      if (row.from > cursor) segments.push({ ...unknown, from: cursor, to: row.from });
      cursor = row.to || end;
      segments.push({ ...row, to: cursor });
    }
    if (cursor < end) segments.push({ ...unknown, from: cursor, to: end });
    return segments;
  }

  function segments(value, label = '') {
    const raw = String(value == null ? '' : value).trim();
    const slot = /\bnight\b/i.test(label) ? 'night' : /\bday\b/i.test(label) ? 'day' : 'full';
    const key = slot + ':' + raw;
    if (!cache.has(key)) {
      if (cache.size >= 1024) cache.clear();
      cache.set(key, parse(raw, slot));
    }
    return cache.get(key);
  }

  function at(value, minute, label) {
    const time = minute < dayStart ? minute + 1440 : minute;
    const row = segments(value, label).find(p => p.from <= time && time < p.to);
    return row ? row.name : check;
  }

  function timing(part) {
    const format = n => String(Math.floor(n % 1440 / 60)).padStart(2, '0') + ':' + String(n % 60).padStart(2, '0');
    return format(part.from) + '–' + format(part.to);
  }
  return { segments, at, timing, check };
}
// END timed cover
