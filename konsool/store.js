// store.js: /konsool/, every app in the Konsool's app repository, to put on a Konsool from the
// browser. konsool.js does the work; this draws the cards and keeps what the badge has.
'use strict';

(function () {
  const $ = (sel) => document.querySelector(sel);
  const grid = $('#apps');
  const status = $('#badge-status');
  const connectButton = $('#connect');
  const updateAll = $('#update-all');
  const search = $('#search');
  const cats = $('#categories');
  const tpl = $('#app-card');

  let entries = [];
  let state = null;     // { apps, appfs } from the badge, after Connect
  let busy = false;
  let category = '';
  let only = '';        // '', 'installed' or 'updates'

  function say(text, kind) {
    status.className = 'status' + (kind ? ' ' + kind : '');
    status.textContent = text;
  }

  const TYPES = { appfs: 'app', script: 'script', plugin: 'launcher plugin' };

  function installedOf(e) { return state ? state.apps.get(e.slug) || null : null; }
  function hasUpdate(e) {
    const have = installedOf(e);
    return !!have && !!have.version && Konsool.compare(e.project.version, have.version) > 0;
  }
  // The badge has a newer version than the repository (a test build, or a release not merged yet).
  function isNewer(e) {
    const have = installedOf(e);
    return !!have && !!have.version && Konsool.compare(have.version, e.project.version) > 0;
  }

  const nameOf = (slug) => { const x = entries.find((y) => y.slug === slug); return x ? x.project.name : slug; };
  const runsOn = (slug) => entries.filter((x) => x.app.type === 'script' && x.app.interpreter === slug);

  // A word that finds its kind: an author's apps, an interpreter's.
  function finder(text, query) {
    const b = document.createElement('button');
    b.type = 'button';
    b.className = 'find';
    b.textContent = text;
    b.title = `Show ${query}'s apps`;
    b.addEventListener('click', () => { search.value = query; filter(); search.scrollIntoView({ block: 'nearest' }); });
    return b;
  }

  // The line under an app's name: version, author, what it runs on or what runs on it, where it goes.
  function facts(el, e) {
    el.textContent = '';
    const parts = [];
    if (e.project.version) parts.push('v' + e.project.version);
    if (e.project.author) parts.push(finder(e.project.author, e.project.author));
    const t = TYPES[e.app.type] || e.app.type;
    if (e.app.type === 'script' && e.app.interpreter) {
      const n = nameOf(e.app.interpreter);
      parts.push(['runs on ', finder(n, n)]);
    } else if (t !== 'app') parts.push(t);
    const users = runsOn(e.slug);
    if (users.length) parts.push(finder(`${users.length} app${users.length === 1 ? ' runs' : 's run'} on it`, e.project.name));
    const p = Konsool.places(e.app);
    if (!p.int) parts.push('SD card only');
    if (!p.sd) parts.push('internal only');
    parts.forEach((part, i) => {
      if (i) el.append(' · ');
      el.append(...[].concat(part));
    });
  }

  // The fold-out: what the repository says about it, and its download's size when opened.
  function details(el, e) {
    const dl = el.querySelector('dl');
    const row = (term, ...value) => {
      const dt = document.createElement('dt');
      dt.textContent = term;
      const dd = document.createElement('dd');
      dd.append(...value);
      dl.append(dt, dd);
      return dd;
    };
    const link = (href, text) => { const a = document.createElement('a'); a.href = href; a.textContent = text; return a; };
    const lic = e.project.license_type || 'not given';
    const licDd = row('License', lic);
    if (e.project.license_file) {
      Konsool.dataUrl(e.slug, e.project.license_file).then((u) => licDd.append(' (', link(u, 'its text'), ')'));
    }
    const size = row('Download', '…');
    row('Revision', String(e.app.revision || 0));
    row('For', (e.app.targets || []).join(', '));
    row('Kind', e.app.type === 'script' ? `script, for ${nameOf(e.app.interpreter)}` : TYPES[e.app.type] || e.app.type || '');
    row('Id', e.slug);
    row('Source', link(`https://github.com/Nicolai-Electronics/app-repository/tree/main/${encodeURIComponent(e.slug)}`, 'in the app repository'));
    el.addEventListener('toggle', () => {
      if (!el.open || size.dataset.done) return;
      size.dataset.done = '1';
      Konsool.sizes(e).then(({ files, bytes }) => {
        size.textContent = `${bytes < 1024 * 1024 ? Math.max(1, Math.round(bytes / 1024)) + ' KB' : (bytes / 1024 / 1024).toFixed(1) + ' MB'}, ${files} file${files === 1 ? '' : 's'}`;
      }).catch(() => { size.textContent = 'unknown'; });
    });
  }

  // One card's buttons, from what the badge has.
  function actions(card, e) {
    const box = card.querySelector('.actions');
    box.textContent = '';
    const have = installedOf(e);
    const p = Konsool.places(e.app);
    const add = (label, cls, fn) => {
      const b = document.createElement('button');
      b.type = 'button';
      b.className = cls;
      b.textContent = label;
      b.disabled = busy || !('usb' in navigator);
      b.addEventListener('click', () => act(card, e, fn));
      box.append(b);
      return b;
    };
    const where = have ? have.base.split('/')[1] : null;
    if (!have) {
      if (p.int) add('Install', 'install', (bl, step) => install(bl, e, 'int', step));
      if (p.sd) add('Install on SD card', p.int ? 'alt' : 'install', (bl, step) => install(bl, e, 'sd', step));
    } else {
      // Short labels, so three buttons fit in a card; the line above them says which versions.
      if (isNewer(e)) add('Go back', 'alt', (bl, step) => install(bl, e, where, step)).title = `Go back to ${e.project.version}`;
      else if (hasUpdate(e)) add('Update', 'install', (bl, step) => install(bl, e, where, step)).title = `Update to ${e.project.version}`;
      else add('Reinstall', 'alt', (bl, step) => install(bl, e, where, step));
      if (state && Konsool.canStart(e, state)) add('Start', 'start', async (bl) => {
        await Konsool.start(bl, e, state);
        return `${e.project.name} is starting on your Konsool.`;
      });
      add('Remove', 'remove', async (bl, step) => {
        step(`Removing ${e.project.name}…`, 0, 1);
        await Konsool.uninstall(bl, e.slug, have.base);
        return `${e.project.name} is removed.`;
      });
    }
    const badge = card.querySelector('.badge');
    badge.hidden = !have;
    if (have) {
      badge.textContent = isNewer(e) ? `${have.version} on your Konsool, newer than the repository's ${e.project.version}`
        : hasUpdate(e) ? `${have.version} installed, ${e.project.version} available` : `installed${where === 'sd' ? ' on SD' : ''}`;
      badge.className = 'badge' + (isNewer(e) ? ' newer' : hasUpdate(e) ? ' update' : '');
    }
  }

  // Install an app and, as the launcher would offer, the interpreter it runs under if missing.
  async function install(bl, e, where, step) {
    await Konsool.install(bl, e.slug, where, step);
    const interp = e.app.type === 'script' ? e.app.interpreter : null;
    if (interp) {
      const now = await Konsool.scan(bl);
      if (!Konsool.hasInterpreter(interp, now)) {
        const ie = await Konsool.project(interp);
        await Konsool.install(bl, interp, Konsool.places(ie.app).prefer, step);
        return `${e.project.name} is installed, and ${ie.project.name}, which it runs on.`;
      }
    }
    return `${e.project.name} ${e.project.version || ''} is installed${where === 'sd' ? ' on the SD card' : ''}.`;
  }

  // Run one action against the badge, then look again at what it has.
  async function act(card, e, fn) {
    if (busy) return;
    busy = true;
    renderButtons();
    const line = card.querySelector('.line');
    const progress = card.querySelector('.progress');
    const step = (text, done, total) => {
      line.className = 'line';
      line.textContent = text;
      progress.hidden = false;
      Konsool.progress(progress, done / (total || 1));
    };
    let bl = null;
    try {
      line.className = 'line';
      line.textContent = 'Connecting to the Konsool…';
      bl = await Konsool.connect();
      if (!state) state = await Konsool.scan(bl);
      const msg = await fn(bl, step);
      Konsool.progress(progress, 1);
      state = await Konsool.scan(bl);
      line.className = 'line ok';
      line.textContent = msg || 'Done.';
      sayState();
    } catch (err) {
      line.className = 'line error';
      line.textContent = Konsool.explain(err);
    } finally {
      if (bl) {
        try { await bl.close(); } catch (_) { /* gone already */ }
      }
      setTimeout(() => { progress.hidden = true; }, 1500);
      busy = false;
      renderButtons();
    }
  }

  // Every app with an update, one after the other, each where it is now.
  updateAll.addEventListener('click', async () => {
    if (busy || !state) return;
    const todo = entries.filter(hasUpdate);
    if (!todo.length) return;
    busy = true;
    Konsool.hold(connectButton, true);
    Konsool.hold(updateAll, true);
    renderButtons();
    let bl = null;
    const failed = [];
    try {
      say('Connecting to the Konsool…');
      bl = await Konsool.connect();
      for (let k = 0; k < todo.length; k++) {
        const e = todo[k];
        const card = grid.querySelector(`[data-slug="${e.slug}"]`);
        const line = card && card.querySelector('.line');
        const progress = card && card.querySelector('.progress');
        try {
          await install(bl, e, state.apps.get(e.slug).base.split('/')[1], (text, done, total) => {
            say(`Updating ${k + 1} of ${todo.length}: ${e.project.name}. ${text}`);
            if (line) { line.className = 'line'; line.textContent = text; }
            if (progress) { progress.hidden = false; Konsool.progress(progress, done / (total || 1)); }
          });
          if (line) { line.className = 'line ok'; line.textContent = `Updated to ${e.project.version}.`; }
        } catch (err) {
          if (err instanceof BadgeLinkError && (err.status === 'Timeout' || err.status === 'Disconnected')) throw err;
          failed.push(e.project.name);
          if (line) { line.className = 'line error'; line.textContent = Konsool.explain(err); }
        } finally {
          if (progress) setTimeout(() => { progress.hidden = true; }, 1500);
        }
      }
      state = await Konsool.scan(bl);
      sayState();
      if (failed.length) say(`Updated, except ${failed.join(', ')}: see there.`, 'error');
    } catch (err) {
      say(Konsool.explain(err), 'error');
    } finally {
      if (bl) {
        try { await bl.close(); } catch (_) { /* gone already */ }
      }
      Konsool.hold(connectButton, false);
      Konsool.hold(updateAll, false);
      busy = false;
      renderButtons();
      filter();
    }
  });

  // Rebuilding the buttons would drop the keyboard focus: keep it in its card, on the same
  // button if it is still there and can be pressed, else on the card's status line.
  function renderButtons() {
    const was = document.activeElement;
    const card = was && was.closest && was.closest('.actions') ? was.closest('.card') : null;
    const label = card && was.textContent;
    const kind = card && was.className;
    for (const c of grid.children) {
      const e = entries.find((x) => x.slug === c.dataset.slug);
      if (e) actions(c, e);
    }
    if (!card) return;
    const buttons = [...card.querySelectorAll('.actions button')].filter((b) => !b.disabled);
    const same = buttons.find((b) => b.textContent === label) || buttons.find((b) => b.className === kind);
    if (same) same.focus();
    else {
      const line = card.querySelector('.line');
      line.tabIndex = -1;
      line.focus();
    }
  }

  // Categories as the repository spells them, give or take case and spaces.
  const ALIAS = { demos: 'demo', media: 'multimedia', event_related: 'event' };
  const catsOf = (e) => [...new Set((e.project.categories || []).map((c) => { const k = String(c).trim().toLowerCase(); return ALIAS[k] || k; }))];

  function matches(e) {
    if (category && !catsOf(e).includes(category)) return false;
    if (only === 'installed' && !installedOf(e)) return false;
    if (only === 'updates' && !hasUpdate(e)) return false;
    const q = search.value.trim().toLowerCase();
    if (!q) return true;
    const interp = e.app.type === 'script' && e.app.interpreter ? nameOf(e.app.interpreter) : '';
    return [e.project.name, e.project.description, e.project.author, e.slug, interp].some((s) => (s || '').toLowerCase().includes(q));
  }

  let shownTimer;
  function filter() {
    let shown = 0;
    for (const card of grid.children) {
      const e = entries.find((x) => x.slug === card.dataset.slug);
      card.hidden = !e || !matches(e);
      if (!card.hidden) shown++;
    }
    $('#none').hidden = shown > 0;
    // Said once typing stops, not at every letter.
    clearTimeout(shownTimer);
    shownTimer = setTimeout(() => {
      $('#shown').textContent = shown === entries.length ? '' : shown ? `${shown} of ${entries.length} apps shown.` : 'No app matches.';
    }, 500);
    syncUrl();
  }

  // The search and the category live in the address, so a filtered list can be shared:
  // /konsool/?Anne%20Jan%20Brouwer (a search alone, bare), /konsool/?cat=games,
  // /konsool/?cat=games&q=snake. replaceState, so Back does not step through every letter.
  // "On my Konsool" and "updates" stay out: they only mean something with your own badge.
  // An app link (#slug) is kept only while nothing is filtered; filtering again drops it.
  let urlReady = false;  // not before the first load has read the address, #slug included
  function syncUrl() {
    if (!urlReady) return;
    const q = search.value.trim();
    let query = '';
    if (category) {
      const params = new URLSearchParams({ cat: category });
      if (q) params.set('q', q);
      query = params.toString();
    } else if (q) {
      query = encodeURIComponent(q);  // a search alone: ?Anne%20Jan%20Brouwer
    }
    const url = location.pathname + (query ? '?' + query : '') + (query ? '' : location.hash);
    if (url !== location.pathname + location.search + location.hash) history.replaceState(null, '', url);
  }

  // Read the search and the category from the address, before the first filter() writes it back.
  function fromUrl() {
    const params = new URLSearchParams(location.search);
    const keys = [...params.keys()];
    // ?some%20words: one bare term is a search, as if it were ?q=some%20words.
    const bare = keys.length === 1 && !params.get(keys[0]) && !['q', 'cat'].includes(keys[0]) ? keys[0] : '';
    search.value = params.get('q') || bare;
    const c = (params.get('cat') || '').trim().toLowerCase();
    category = ALIAS[c] || c;
    if (category && !entries.some((e) => catsOf(e).includes(category))) category = '';  // no such category
  }

  function render() {
    grid.textContent = '';
    for (const e of entries) {
      const card = tpl.content.firstElementChild.cloneNode(true);
      card.dataset.slug = e.slug;
      const icon = card.querySelector('.icon');
      const url = Konsool.iconUrl(e);
      if (url) {
        icon.src = url;
        icon.alt = '';
      } else icon.remove();
      card.id = e.slug;
      const name = card.querySelector('.name a');
      name.textContent = e.project.name || e.slug;
      name.href = '#' + encodeURIComponent(e.slug);
      facts(card.querySelector('.facts'), e);
      card.querySelector('.about').textContent = e.project.description || '';
      details(card.querySelector('details'), e);
      actions(card, e);
      grid.append(card);
    }
    filter();
  }

  function chips() {
    const counts = new Map();
    for (const e of entries) for (const c of catsOf(e)) counts.set(c, (counts.get(c) || 0) + 1);
    const all = [['', 'all', entries.length], ...[...counts].sort((a, b) => b[1] - a[1]).map(([c, n]) => [c, c, n])];
    cats.textContent = '';
    for (const [value, label, n] of all) {
      const b = document.createElement('button');
      b.type = 'button';
      b.textContent = `${label.replace(/_/g, ' ')} ${n}`;
      b.setAttribute('aria-pressed', String(value === category));
      b.addEventListener('click', () => {
        category = value;
        for (const x of cats.children) x.setAttribute('aria-pressed', String(x === b));
        filter();
      });
      cats.append(b);
    }
  }

  function sayState() {
    if (!state) return;
    const mine = entries.filter(installedOf);
    const updates = entries.filter(hasUpdate);
    const newer = entries.filter(isNewer);
    say(`Your Konsool has ${mine.length} of these app${mine.length === 1 ? '' : 's'}` +
      (updates.length ? `, ${updates.length} with an update: ${updates.map((e) => e.project.name).join(', ')}.` : ', all up to date.') +
      (newer.length ? ` Newer than the repository: ${newer.map((e) => `${e.project.name} ${installedOf(e).version}`).join(', ')}; Update all leaves ${newer.length === 1 ? 'it' : 'them'} alone.` : ''), 'ok');
    $('#only').hidden = false;
    updateAll.hidden = !updates.length;
    updateAll.textContent = updates.length > 1 ? `Update all ${updates.length}` : 'Update it';
  }

  connectButton.addEventListener('click', async () => {
    if (busy) return;
    busy = true;
    Konsool.hold(connectButton, true);
    let bl = null;
    try {
      say('Connecting to the Konsool…');
      bl = await Konsool.connect();
      state = await Konsool.scan(bl, (path) => say(`Looking at ${path}…`));
      connectButton.textContent = 'Look again';
      sayState();
      // Connected once: next time the steps stay folded away.
      try { localStorage.setItem('konsool.connected', '1'); } catch (_) { /* private mode */ }
    } catch (e) {
      say(Konsool.explain(e), 'error');
    } finally {
      if (bl) {
        try { await bl.close(); } catch (_) { /* gone already */ }
      }
      Konsool.hold(connectButton, false);
      busy = false;
      renderButtons();
      filter();
    }
  });

  for (const b of document.querySelectorAll('#only button')) {
    b.addEventListener('click', () => {
      only = b.dataset.only;
      for (const x of document.querySelectorAll('#only button')) x.setAttribute('aria-pressed', String(x === b));
      filter();
    });
  }
  search.addEventListener('input', filter);

  try { if (localStorage.getItem('konsool.connected')) $('#howto').open = false; } catch (_) { /* private mode */ }

  if (!('usb' in navigator)) {
    connectButton.disabled = true;
    say('This browser cannot talk to USB devices: Chrome or Edge can. You can still look around.', 'error');
  }

  // /konsool/#slug: that app, found and lit.
  function seek() {
    let slug = '';
    try { slug = decodeURIComponent(location.hash.slice(1)); } catch (e) { return; }   // a mangled link
    const card = slug && document.getElementById(slug);
    if (!card || !card.classList.contains('card')) return;
    search.value = '';
    category = '';
    only = '';
    for (const x of cats.children) x.setAttribute('aria-pressed', String(x === cats.firstChild));
    for (const x of document.querySelectorAll('#only button')) x.setAttribute('aria-pressed', String(x.dataset.only === ''));
    filter();
    for (const c of grid.querySelectorAll('.card.lit')) c.classList.remove('lit');
    card.classList.add('lit');
    card.scrollIntoView({ block: 'center' });
  }
  addEventListener('hashchange', seek);

  Konsool.list().then((list) => {
    entries = list;
    fromUrl();
    chips();
    render();
    const when = Konsool.updated();
    $('#repo').textContent = `${entries.length} apps` + (when ? `, the repository as of ${when.toLocaleDateString('en-GB', { day: 'numeric', month: 'long', year: 'numeric' })}` : '') + '.';
    seek();
    urlReady = true;
    syncUrl();
  }).catch((e) => {
    grid.textContent = 'The app repository could not be loaded: ' + Konsool.explain(e);
    say(grid.textContent, 'error');
  });
})();
