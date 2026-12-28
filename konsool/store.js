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
  // The apps that have a page of their own: the HTML's list of every app links to them, until
  // render() replaces it with the cards.
  const pages = new Set([...grid.querySelectorAll('.fallback a')].map((a) => a.getAttribute('href')));

  let entries = [];
  let state = null;     // { apps, appfs } from the badge, after Connect
  let busy = false;
  let category = '';
  let only = '';        // '', 'new', 'ready', 'files', 'installed' or 'updates'
  let by = '';          // a maker's slug prefix ('at.cavac'), from an author's name or ?by=
  let byName = null;    // { maker, name }: the author's name that was pressed, for the chip

  // The same words again are not written again: a screen reader would say them again.
  function say(text, kind) {
    const cls = 'status' + (kind ? ' ' + kind : '');
    if (status.className !== cls) status.className = cls;
    if (status.textContent !== text) status.textContent = text;
  }

  // A card's status line, the same way: an install calls this for every chunk, mostly with the
  // same words ("Writing data.pak…").
  function tell(line, text, kind) {
    const cls = 'line' + (kind ? ' ' + kind : '');
    if (line.className !== cls) line.className = cls;
    if (line.textContent !== text) line.textContent = text;
  }

  // What was in the repository at the previous visit: { at (a time), apps: { slug: version } },
  // or null on a first visit, when nothing is marked. The list of this visit is kept when the page
  // is left (or after 10 s), so the marks stay for this one visit.
  // A visit is this tab's session: the baseline it started with is kept in sessionStorage, so an
  // app's own page and back, or a reload, does not take the marks away.
  const SEEN = 'konsool.seen';
  let seen = null;
  try {
    let raw = sessionStorage.getItem(SEEN);
    if (raw === null) {
      raw = localStorage.getItem(SEEN) || 'null';
      sessionStorage.setItem(SEEN, raw);
    }
    const s = JSON.parse(raw);
    if (s && s.apps && typeof s.apps === 'object') seen = s;
  } catch (_) { /* private mode, or not JSON */ }
  function keepSeen() {
    if (!entries.length) return;   // the list did not load: keep the old one
    const apps = {};
    for (const e of entries) apps[e.slug] = String(e.project.version || '');
    try { localStorage.setItem(SEEN, JSON.stringify({ at: Date.now(), apps })); } catch (_) { /* private mode */ }
  }
  // 'new' (not there at the previous visit), 'updated' (another version) or ''.
  function freshOf(e) {
    if (!seen) return '';
    if (!Object.prototype.hasOwnProperty.call(seen.apps, e.slug)) return 'new';
    return seen.apps[e.slug] !== String(e.project.version || '') ? 'updated' : '';
  }

  // A game that plays only with the files of the original (or ROMs, or story files) on the SD
  // card, as its description says. Checked on the live list (December 2026: 62 of 161): "Bring
  // your own data/ROMs/game", "Bring the free content file", "The game is not included", "Put
  // your story files", "Needs the freeware game data", "Pick a .nes ROM". Not "your own list"
  // (fahrplan) or "Your own Immich photo server", and not "Data included" or "nothing to copy".
  const NEEDS_FILES = /\bbring (your own|the free content)\b|\bis not included\b|\bput your (\w+ )?files\b|\bneeds the (\w+ )*data\b|\bpick an? \S+ ROM\b/i;
  const needsFiles = (e) => NEEDS_FILES.test(e.project.description || '');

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

  // An author field can be a whole credits list (up to 264 characters): on the card only the
  // porter's name ("… - Tanmatsu port by X"), else the first name in it, on one line. More has
  // all of it.
  const SHORT = 40;
  function shortAuthor(author) {
    const a = String(author || '').trim();
    const port = a.match(/\bport by\s+(.+)$/i);
    const s = (port ? port[1] : a.split(' - ')[0]).trim();
    return s.length > SHORT ? s.slice(0, SHORT - 1).trimEnd() + '…' : s;
  }

  // Who made an app, from its slug: the first two parts ("at.cavac", "com.annejan"), as one maker
  // spells their name in several ways. On a code host ("com.github.sebastius") the account is the
  // maker, so three.
  const HOSTS = ['com.github', 'io.github', 'com.gitlab', 'io.gitlab'];
  function makerOf(slug) {
    const parts = String(slug).toLowerCase().split('.');
    return parts.slice(0, HOSTS.includes(parts.slice(0, 2).join('.')) ? 3 : 2).join('.');
  }

  // An author's name finds every app from the same maker (?by=), not the same spelling.
  function makerFinder(e) {
    const b = document.createElement('button');
    b.type = 'button';
    b.className = 'find author';
    b.textContent = shortAuthor(e.project.author);
    const maker = makerOf(e.slug);
    b.title = `Show the apps from ${maker}`;
    b.addEventListener('click', () => { by = maker; byName = { maker, name: b.textContent }; search.value = ''; filter(); search.scrollIntoView({ block: 'nearest' }); });
    return b;
  }

  // The line under an app's name: version, author, what it runs on or what runs on it, where it goes.
  function facts(el, e) {
    el.textContent = '';
    const parts = [];
    const short = (text) => ({ short: text });   // a short part does not break inside
    const v = String(e.project.version || '');
    // "v1.2", but "r2" stays "r2", not "vr2".
    if (v) parts.push(short(/^\d/.test(v) ? 'v' + v : v));
    if (e.project.author) parts.push(makerFinder(e));
    const t = TYPES[e.app.type] || e.app.type;
    if (e.app.type === 'script' && e.app.interpreter) {
      const n = nameOf(e.app.interpreter);
      parts.push(['runs on ', finder(n, n)]);
    } else if (t !== 'app') parts.push(short(t));
    const users = runsOn(e.slug);
    if (users.length) parts.push(finder(`${users.length} app${users.length === 1 ? ' runs' : 's run'} on it`, e.project.name));
    const p = Konsool.places(e.app);
    if (!p.int) parts.push(short('SD card only'));
    if (!p.sd) parts.push(short('internal only'));
    // Said where it is seen, not only in the description: such a game is often 100 MB or more.
    if (needsFiles(e)) parts.push({ short: 'needs your files', own: true });
    // Each part in its own span; konsool.css puts the " · " before every part but the first, so
    // a dot goes along with the part after it and never hangs alone at either end of a line.
    for (const part of parts) {
      const span = document.createElement('span');
      span.className = 'part' + (part.short ? ' short' : '') + (part.own ? ' own' : '');
      span.append(...(part.short ? [part.short] : [].concat(part)));
      el.append(span);
    }
  }

  // A link from an app's metadata, only if it is a web address (no javascript: and the like).
  function webUrl(text) {
    try {
      const u = new URL(String(text || ''));
      return u.protocol === 'https:' || u.protocol === 'http:' ? u : null;
    } catch (_) { return null; }
  }

  // The fold-out: what the repository says about it, and its download's size and README when
  // opened.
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
    if (e.project.author) row('Credits', e.project.author);
    const project = webUrl(e.project.repository_url);
    if (project) row('Project', link(project.href, (project.host + project.pathname).replace(/\/$/, '')));
    row('Metadata', link(`https://github.com/Nicolai-Electronics/app-repository/tree/main/${encodeURIComponent(e.slug)}`, 'in the app repository'));
    el.addEventListener('toggle', () => {
      if (!el.open || size.dataset.done) return;
      size.dataset.done = '1';
      // A README, when the app has one: a link to it, after Project.
      Konsool.readme(e.slug).then((u) => {
        if (!u) return;
        const meta = [...dl.querySelectorAll('dt')].find((dt) => dt.textContent === 'Metadata');
        const dd = row('Readme', link(u, 'README.md'));
        if (meta) meta.before(dd.previousElementSibling, dd);
      }).catch(() => { /* no README to show */ });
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
    // `ask`: the button asks first (its label becomes `ask` until focus leaves it), and acts only
    // when pressed again. No confirm() dialog: it would take the page's focus away.
    const add = (label, cls, fn, ask) => {
      const b = document.createElement('button');
      b.type = 'button';
      b.className = cls;
      b.textContent = label;
      b.disabled = busy || !('usb' in navigator);
      b.addEventListener('click', () => {
        if (ask && !b.dataset.sure) return areYouSure(card, b, label, ask);
        act(card, e, fn);
      });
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
      }, 'Really remove?');
    }
    // What the badge has comes first; without it (or before Connect), whether the app is new or
    // updated since the previous visit.
    const badge = card.querySelector('.badge');
    const fresh = freshOf(e);
    badge.hidden = !have && !fresh;
    if (have) {
      badge.textContent = isNewer(e) ? `${have.version} on your Konsool, newer than the repository's ${e.project.version}`
        : hasUpdate(e) ? `${have.version} installed, ${e.project.version} available` : `installed${where === 'sd' ? ' on SD' : ''}`;
      badge.className = 'badge' + (isNewer(e) ? ' newer' : hasUpdate(e) ? ' update' : '');
    } else if (fresh) {
      badge.textContent = fresh;
      badge.className = 'badge fresh';
    }
  }

  // The first press on Remove: it asks, and says which apps run on this one (an interpreter, as
  // Graceloader is for 14). It is a plain Remove again when focus leaves it, or after 15 s
  // without focus: not on a short timer, as a screen reader needs time to read the line out
  // (WCAG 2.2.1). The line is cleared also when the card's buttons were rebuilt meanwhile.
  function areYouSure(card, b, label, ask) {
    const e = entries.find((x) => x.slug === card.dataset.slug);
    const users = e ? runsOn(e.slug) : [];
    const mine = users.filter(installedOf);
    const line = card.querySelector('.line');
    const warn = users.length ? `${users.length} app${users.length === 1 ? ' runs' : 's run'} on it` +
      (mine.length ? `, ${mine.length} of them on your Konsool` : '') + '. ' : '';
    const text = `${warn}Press again to remove ${e ? e.project.name : 'it'}.`;
    b.dataset.sure = '1';
    b.textContent = ask;
    tell(line, text, users.length ? 'warn' : '');
    let timer;
    const reset = () => {
      clearTimeout(timer);
      b.removeEventListener('blur', reset);
      if (line.textContent === text) tell(line, '');
      if (!b.isConnected || !b.dataset.sure) return;   // rebuilt, or pressed
      delete b.dataset.sure;
      b.textContent = label;
    };
    const wait = () => { timer = setTimeout(() => (document.activeElement === b ? wait() : reset()), 15000); };
    b.addEventListener('blur', reset);
    wait();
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
    return `${e.project.name}${e.project.version ? ' ' + e.project.version : ''} is installed${where === 'sd' ? ' on the SD card' : ''}.`;
  }

  // Run one action against the badge, then look again at what it has.
  async function act(card, e, fn) {
    if (busy) return;
    busy = true;
    renderButtons();
    const line = card.querySelector('.line');
    const progress = card.querySelector('.progress');
    const step = (text, done, total) => {
      tell(line, text);
      progress.hidden = false;
      Konsool.progress(progress, done / (total || 1));
    };
    const had = installedOf(e);
    let bl = null;
    try {
      tell(line, 'Connecting to the Konsool…');
      bl = await Konsool.connect();
      if (!state) {
        state = await Konsool.scan(bl);
        scanned();
        // Install pressed before Connect, and the Konsool has it already: show that, and do not
        // put a second copy on it (or the same one again). Its buttons say what can be done.
        if (!had && installedOf(e)) {
          const have = installedOf(e);
          tell(line, `${e.project.name}${have.version ? ' ' + have.version : ''} is on your Konsool already${have.base.startsWith('/sd') ? ', on the SD card' : ''}.`, 'ok');
          sayState();
          return;
        }
      }
      const msg = await fn(bl, step);
      Konsool.progress(progress, 1);
      state = await Konsool.scan(bl);
      tell(line, msg || 'Done.', 'ok');
      sayState();
    } catch (err) {
      tell(line, Konsool.explain(err), 'error');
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
      // Only #badge-status speaks: the cards' lines are quiet (aria-live off) until the end.
      for (const l of grid.querySelectorAll('.line')) l.setAttribute('aria-live', 'off');
      for (let k = 0; k < todo.length; k++) {
        const e = todo[k];
        const card = grid.querySelector(`[data-slug="${e.slug}"]`);
        const line = card && card.querySelector('.line');
        const progress = card && card.querySelector('.progress');
        try {
          await install(bl, e, state.apps.get(e.slug).base.split('/')[1], (text, done, total) => {
            say(`Updating ${k + 1} of ${todo.length}: ${e.project.name}. ${text}`);
            if (line) tell(line, text);
            if (progress) { progress.hidden = false; Konsool.progress(progress, done / (total || 1)); }
          });
          if (line) tell(line, `Updated to ${e.project.version}.`, 'ok');
        } catch (err) {
          if (err instanceof BadgeLinkError && (err.status === 'Timeout' || err.status === 'Disconnected')) throw err;
          failed.push(e.project.name);
          if (line) tell(line, Konsool.explain(err), 'error');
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
      for (const l of grid.querySelectorAll('.line')) l.removeAttribute('aria-live');
      Konsool.hold(connectButton, false);
      Konsool.hold(updateAll, false);
      busy = false;
      renderButtons();
      // With "updates" on, the list would now be empty: show what is on the Konsool instead.
      if (only === 'updates') setOnly('installed');
      else filter();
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

  // anyCategory: as if no category were picked (to count what the category hides).
  function matches(e, anyCategory) {
    if (category && !anyCategory && !catsOf(e).includes(category)) return false;
    if (by && makerOf(e.slug) !== by) return false;
    if (only === 'new' && !freshOf(e)) return false;
    if (only === 'ready' && needsFiles(e)) return false;
    if (only === 'files' && !needsFiles(e)) return false;
    if (only === 'installed' && !installedOf(e)) return false;
    if (only === 'updates' && !hasUpdate(e)) return false;
    const q = search.value.trim().toLowerCase();
    if (!q) return true;
    const interp = e.app.type === 'script' && e.app.interpreter ? nameOf(e.app.interpreter) : '';
    return [e.project.name, e.project.description, e.project.author, e.slug, interp].some((s) => (s || '').toLowerCase().includes(q));
  }

  // The maker filter (?by=) shows as a pressed chip; pressing it shows every maker again.
  const byBox = $('#by');
  const byButton = byBox.querySelector('button');
  // It says a name, not the slug prefix: the one pressed, or (from ?by=) the first app's author.
  function showMaker() {
    byBox.hidden = !by;
    if (!by) return;
    const first = entries.find((e) => makerOf(e.slug) === by);
    const name = byName && byName.maker === by ? byName.name : (first && shortAuthor(first.project.author)) || by;
    byButton.textContent = `from ${name} ✕`;
    byButton.setAttribute('aria-label', `Apps from ${name} only: press to show every maker's`);
  }
  byButton.addEventListener('click', () => { by = ''; filter(); search.focus(); });

  let shownTimer;
  function filter() {
    let shown = 0;
    for (const card of grid.children) {
      const e = entries.find((x) => x.slug === card.dataset.slug);
      card.hidden = !e || !matches(e);
      if (!card.hidden) shown++;
    }
    // What the category hides, when it hides what was searched for (or everything): a button
    // shows them. Not for a category alone: that it hides the rest is what it is for.
    const none = $('#none');
    const extra = category && (search.value.trim() || !shown) ? entries.filter((e) => matches(e, true)).length - shown : 0;
    none.hidden = extra <= 0;
    none.firstChild.textContent = `${extra} more in other categories.`;
    showMaker();
    // Said once typing stops, not at every letter. "No app matches." only here, once.
    clearTimeout(shownTimer);
    shownTimer = setTimeout(() => {
      $('#shown').textContent = shown === entries.length ? '' : shown ? `${shown} of ${entries.length} apps shown.` : 'No app matches.';
    }, 500);
    syncUrl();
  }
  $('#none button').addEventListener('click', () => { setCategory(''); search.focus(); });

  function setCategory(value) {
    category = value;
    for (const x of cats.children) x.setAttribute('aria-pressed', String(x.dataset.cat === value));
    filter();
  }
  function setOnly(value) {
    only = value;
    for (const x of document.querySelectorAll('#only button')) x.setAttribute('aria-pressed', String(x.dataset.only === value));
    filter();
  }

  // The Show chips: "new since" once there was a previous visit with something new since, "on my
  // Konsool" and "updates" once the badge has been seen; the rest always.
  function showOnly() {
    const box = $('#only');
    const fresh = box.querySelector('[data-only="new"]');
    fresh.hidden = !seen || !entries.some(freshOf);
    if (seen) {
      const at = new Date(seen.at);
      const day = { day: 'numeric', month: 'long' };
      if (at.getFullYear() !== new Date().getFullYear()) day.year = 'numeric';
      fresh.textContent = `new since ${at.toLocaleDateString('en-GB', day)}`;
      fresh.title = 'Apps new or updated since your previous visit';
    }
    for (const b of box.querySelectorAll('[data-only="installed"], [data-only="updates"]')) b.hidden = !state;
    box.hidden = false;
  }

  // The search, the category and the maker live in the address, so a filtered list can be shared:
  // /konsool/?Anne%20Jan%20Brouwer (a search alone, bare), /konsool/?cat=games,
  // /konsool/?cat=games&q=snake, /konsool/?by=at.cavac. replaceState, so Back does not step
  // through every letter.
  // "On my Konsool" and "updates" stay out: they only mean something with your own badge.
  // An app link (#slug) is kept while its card is shown; filtering it away drops it.
  let urlReady = false;  // not before the first load has read the address, #slug included
  function syncUrl() {
    if (!urlReady) return;
    const q = search.value.trim();
    let query = '';
    if (category || by) {
      const params = new URLSearchParams();
      if (category) params.set('cat', category);
      if (by) params.set('by', by);
      if (q) params.set('q', q);
      query = params.toString();
    } else if (q) {
      query = encodeURIComponent(q);  // a search alone: ?Anne%20Jan%20Brouwer
    }
    const lit = hashCard();
    const url = location.pathname + (query ? '?' + query : '') + (lit && !lit.hidden ? location.hash : '');
    if (url !== location.pathname + location.search + location.hash) history.replaceState(null, '', url);
  }

  // Read the search, the category and the maker from the address, before the first filter()
  // writes it back.
  function fromUrl() {
    const params = new URLSearchParams(location.search);
    const keys = [...params.keys()];
    // ?some%20words: one bare term is a search, as if it were ?q=some%20words.
    const bare = keys.length === 1 && !params.get(keys[0]) && !['q', 'cat', 'by'].includes(keys[0]) ? keys[0] : '';
    search.value = params.get('q') || bare;
    const c = (params.get('cat') || '').trim().toLowerCase();
    category = ALIAS[c] || c;
    if (category && !entries.some((e) => catsOf(e).includes(category))) category = '';  // no such category
    by = (params.get('by') || '').trim().toLowerCase();
    if (by && !entries.some((e) => makerOf(e.slug) === by)) by = '';  // no such maker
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
      // The app's own page (konsool/build-pages.py), to share or bookmark, when it has one: an app
      // newer than the pages links to its card. The card keeps its id, so /konsool/#slug still
      // finds it (seek).
      const page = '/konsool/app/' + encodeURIComponent(e.slug) + '/';
      name.href = pages.has(page) ? page : '#' + encodeURIComponent(e.slug);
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
      b.dataset.cat = value;
      b.setAttribute('aria-pressed', String(value === category));
      b.addEventListener('click', () => setCategory(value));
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
    showOnly();
    updateAll.hidden = !updates.length;
    updateAll.textContent = updates.length > 1 ? `Update all ${updates.length}` : 'Update it';
  }

  // The badge has been looked at, by Connect or by an action before it.
  function scanned() {
    connectButton.textContent = 'Look again';
    // Connected once: next time the steps stay folded away.
    try { localStorage.setItem('konsool.connected', '1'); } catch (_) { /* private mode */ }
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
      scanned();
      sayState();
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

  for (const b of document.querySelectorAll('#only button')) b.addEventListener('click', () => setOnly(b.dataset.only));
  search.addEventListener('input', filter);

  try { if (localStorage.getItem('konsool.connected')) $('#howto').open = false; } catch (_) { /* private mode */ }

  if (!('usb' in navigator)) {
    connectButton.disabled = true;
    say('This browser cannot talk to USB devices: Chrome or Edge can. You can still look around.', 'error');
  }

  // The card of the address's #slug, or null.
  function hashCard() {
    let slug = '';
    try { slug = decodeURIComponent(location.hash.slice(1)); } catch (e) { return null; }   // a mangled link
    const card = slug && document.getElementById(slug);
    return card && card.classList.contains('card') ? card : null;
  }

  // /konsool/#slug: that app, found and lit. The filters stay, unless they hide it.
  function seek() {
    const card = hashCard();
    if (!card) return;
    if (card.hidden) {
      search.value = '';
      by = '';
      only = '';
      for (const x of document.querySelectorAll('#only button')) x.setAttribute('aria-pressed', String(x.dataset.only === ''));
      setCategory('');
    }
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
    showOnly();
    seek();
    urlReady = true;
    syncUrl();
    // This visit's list becomes the one the next visit compares with: when the page is left, or
    // after 10 s (a phone may close a tab without pagehide). The marks of this visit stay.
    setTimeout(keepSeen, 10000);
    addEventListener('pagehide', keepSeen);
  }).catch((e) => {
    // The static list in #apps (links to each app's own page) still works: keep it, and say
    // what went wrong above it.
    const text = 'The app repository could not be loaded: ' + Konsool.explain(e);
    let p = grid.querySelector(':scope > p');   // "Loading the app repository…"
    if (!p) grid.prepend(p = document.createElement('p'));
    p.className = 'error';
    p.textContent = text.replace(/\.?$/, '. ') + 'Every app\'s own page below still works.';
    say(text, 'error');
  });
})();
