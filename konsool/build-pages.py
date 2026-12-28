#!/usr/bin/env python3
"""build-pages.py: a plain page for every app in /konsool/, for search engines and for sharing.

/konsool/ draws its cards with JavaScript, from the app repository (apps.tanmatsu.cloud), so its
HTML has no app in it, and a link to one app (/konsool/#slug) shares the store's own preview.
This fetches the same list konsool.js does and writes, as plain files to copy to the server:

  - konsool/app/<slug>/index.html for every app: its name, icon, description and links, with
    its own title, Open Graph tags and SoftwareApplication JSON-LD; no script needed;
  - in konsool/index.html, between the konsool-apps and konsool-ld markers: a list of every app
    inside #apps (store.js empties #apps when it draws the cards), and WebApplication and
    ItemList JSON-LD;
  - in sitemap.xml, between the konsool-apps markers: every app page.

A file is only written when it changes, and a page's lastmod in the sitemap only moves when its
page does, so a rerun with nothing new changes nothing. Pages of apps that left the repository
are removed.

  python3 konsool/build-pages.py          # the pages, the list and the sitemap
  python3 konsool/build-pages.py --og     # and konsool/og.png, the share image (needs Pillow)

Python 3 and its standard library; Pillow only for --og.
"""

import datetime
import html
import json
import random
import re
import shutil
import sys
import urllib.request
from pathlib import Path

REPO = 'https://apps.tanmatsu.cloud'
TARGETS = ['konsool', 'tanmatsu']   # the same hardware: apps for either one run on it (konsool.js)
SITE = 'https://annejan.com'
ROOT = Path(__file__).resolve().parent.parent
STORE = ROOT / 'konsool' / 'index.html'
APPS = ROOT / 'konsool' / 'app'
SITEMAP = ROOT / 'sitemap.xml'
OG = ROOT / 'konsool' / 'og.png'
# A page this script wrote says so, so a rerun only removes its own pages.
MADE = '<meta name="generator" content="konsool/build-pages.py" />'
# A slug becomes a folder name: only these, so no slug can reach outside konsool/app/.
SLUG = re.compile(r'^[A-Za-z0-9][A-Za-z0-9._-]*$')

TYPES = {'appfs': 'app', 'script': 'script', 'plugin': 'launcher plugin'}
ALIAS = {'demos': 'demo', 'media': 'multimedia', 'event_related': 'event'}   # as store.js
# schema.org's applicationCategory for the repository's categories; the first one known wins.
CATEGORY = {'games': 'GameApplication', 'emulators': 'GameApplication', 'fun': 'EntertainmentApplication',
            'demo': 'MultimediaApplication', 'multimedia': 'MultimediaApplication',
            'communication': 'CommunicationApplication', 'tools': 'UtilitiesApplication',
            'system': 'UtilitiesApplication', 'hardware': 'DeveloperApplication'}
# store.js's NEEDS_FILES: a game that plays only with the original's files on the SD card.
NEEDS_FILES = re.compile(r"\bbring (your own|the free content)\b|\bis not included\b|\bput your (\w+ )?files\b"
                         r"|\bneeds the (\w+ )*data\b|\bpick an? \S+ ROM\b", re.I)
HOSTS = ['com.github', 'io.github', 'com.gitlab', 'io.gitlab']


def get(url):
    req = urllib.request.Request(url, headers={'User-Agent': 'konsool-build-pages/1'})
    with urllib.request.urlopen(req, timeout=30) as r:
        return json.load(r)


def app_for(project):
    """The Konsool's entry in a project's application list, as konsool.js's appFor()."""
    apps = project.get('application') or []
    for t in TARGETS:
        for a in apps:
            if any(str(y).lower() == t for y in a.get('targets') or []):
                return a
    return None


def fetch():
    """The data folder and every app for the Konsool: [{slug, project, app}], by name."""
    data_path = get(REPO + '/v1/information')['data_path']
    seen = {}
    for t in TARGETS:
        for e in get(f'{REPO}/v1/projects?device={t}'):
            seen[e['slug']] = e
    listed = []
    for slug, e in seen.items():
        app = app_for(e['project'])
        if not app:
            continue
        if not SLUG.match(slug):
            print(f'skipped {slug!r}: not a safe folder name', file=sys.stderr)
            continue
        listed.append({'slug': slug, 'project': e['project'], 'app': app})
    listed.sort(key=lambda e: (e['project'].get('name') or e['slug']).casefold())
    return data_path, listed


def short_author(author, short=40):
    """store.js's shortAuthor(): the porter's name ("… port by X"), else the first name, one line."""
    a = str(author or '').strip()
    port = re.search(r'\bport by\s+(.+)$', a, re.I)
    s = (port.group(1) if port else a.split(' - ')[0]).strip()
    return s[:short - 1].rstrip() + '…' if len(s) > short else s


def maker_of(slug):
    """store.js's makerOf(): who made an app, from its slug, for /konsool/?by=."""
    parts = slug.lower().split('.')
    return '.'.join(parts[:3 if '.'.join(parts[:2]) in HOSTS else 2])


def cats_of(e):
    out = []
    for c in e['project'].get('categories') or []:
        k = str(c).strip().lower()
        k = ALIAS.get(k, k)
        if k and k not in out:
            out.append(k)
    return out


def web_url(text):
    """A link from an app's metadata, only if it is a web address."""
    t = str(text or '').strip()
    return t if re.match(r'^https?://[^\s"<>]+$', t) else None


def icon_url(data_path, e):
    icon = e['project'].get('icon') or {}
    f = icon.get('64x64') or icon.get('32x32') or icon.get('16x16')
    return (f'{REPO}{data_path}/{e["slug"]}/{f}', 64 if icon.get('64x64') else 32 if icon.get('32x32') else 16) if f else (None, 0)


def page_url(slug):
    return f'/konsool/app/{slug}/'


def clip(text, n):
    """At most n characters, cut at a word."""
    t = ' '.join(str(text or '').split())
    if len(t) <= n:
        return t
    return t[:n - 1].rsplit(' ', 1)[0].rstrip(' ,;:-') + '…'


def ld(obj, indent='    '):
    """JSON-LD as a <script>: no "<" in it, so no text can close the script early ("</") or
    make its </script> not count ("<!--<script")."""
    text = json.dumps(obj, ensure_ascii=False, indent=2).replace('<', '\\u003c')
    body = '\n'.join(indent + '  ' + line for line in text.splitlines())
    return f'{indent}<script type="application/ld+json">\n{body}\n{indent}</script>'


def facts(e, names):
    """The line under the name, as the card's: version, author, kind, where it goes, files."""
    p, a = e['project'], e['app']
    esc = html.escape
    parts = []
    v = str(p.get('version') or '')
    if v:
        parts.append(esc('v' + v if v[:1].isdigit() else v))
    if p.get('author'):
        maker = maker_of(e['slug'])
        parts.append(f'<a href="/konsool/?by={esc(maker)}" title="The apps from {esc(maker)}">{esc(short_author(p["author"]))}</a>')
    t = TYPES.get(a.get('type'), a.get('type') or '')
    if a.get('type') == 'script' and a.get('interpreter'):
        n = a['interpreter']
        parts.append(f'runs on <a href="{page_url(n)}">{esc(names[n])}</a>' if n in names else esc(f'runs on {n}'))
    elif t != 'app':
        parts.append(esc(t))
    internal = not (a.get('external_only') and not a.get('internal_only'))
    if not internal:
        parts.append('SD card only')
    if a.get('internal_only'):
        parts.append('internal only')
    if NEEDS_FILES.search(p.get('description') or ''):
        parts.append('<span class="own">needs your files</span>')
    return ''.join(f'<span class="part">{x}</span>' for x in parts)


def app_page(data_path, e, names):
    p, a, slug = e['project'], e['app'], e['slug']
    esc = html.escape
    name = str(p.get('name') or slug)
    about = ' '.join(str(p.get('description') or '').split())
    url = SITE + page_url(slug)
    icon, _ = icon_url(data_path, e)
    # The store's 1200x630 picture: a 64 px icon is below what Facebook, LinkedIn (200 px) and
    # X (144 px) show.
    share = SITE + '/konsool/og.png'
    meta = clip(about or f'{name}, an app for the Konsool', 150)
    meta = meta + ('' if meta.endswith(('.', '!', '?', '…')) else '.') + ' For the Konsool (Tanmatsu): install it from the browser, over USB.'
    project = web_url(p.get('repository_url'))
    author = short_author(p.get('author'))
    cats = cats_of(e)
    if a.get('type') == 'script' and a.get('interpreter'):
        names_it = names.get(a['interpreter'], a['interpreter'])
        meta_kind = f'script, for {names_it}'
    else:
        meta_kind = TYPES.get(a.get('type'), a.get('type') or '')

    data = {
        '@context': 'https://schema.org',
        '@type': 'SoftwareApplication',
        'name': name,
        'url': url,
        'description': about or f'{name}, an app for the Konsool (Tanmatsu).',
        'operatingSystem': 'Tanmatsu',
        'applicationCategory': next((CATEGORY[c] for c in cats if c in CATEGORY), 'Application'),
        'isAccessibleForFree': True,
        'offers': {'@type': 'Offer', 'price': '0', 'priceCurrency': 'EUR'},
    }
    if cats:
        data['keywords'] = ', '.join(cats)
    if p.get('version'):
        data['softwareVersion'] = str(p['version'])
    if author:
        data['author'] = {'@type': 'Person', 'name': author}
    if icon:
        data['image'] = icon
    if project:
        data['codeRepository'] = project
    if p.get('license_type'):
        data['license'] = str(p['license_type'])

    rows = []
    if p.get('author') and str(p['author']).strip() != author:
        rows.append(('Credits', esc(str(p['author']))))
    rows.append(('Kind', esc(meta_kind)))
    if cats:
        rows.append(('Categories', ', '.join(f'<a href="/konsool/?cat={esc(c)}">{esc(c.replace("_", " "))}</a>' for c in cats)))
    rows.append(('License', esc(str(p.get('license_type') or 'not given'))))
    rows.append(('For', esc(', '.join(str(t) for t in a.get('targets') or []))))
    rows.append(('Id', esc(slug)))
    rows.append(('Metadata', f'<a href="https://github.com/Nicolai-Electronics/app-repository/tree/main/{esc(slug)}">in the app repository</a>'))
    dl = '\n'.join(f'          <dt>{t}</dt><dd>{v}</dd>' for t, v in rows)

    ctas = [f'<a class="cta" href="/konsool/#{esc(slug)}">Install from the Konsool store</a>']
    if project:
        ctas.append(f'<a class="cta alt" href="{esc(project)}">Project <span aria-hidden="true">→</span></a>')
    img = f'<img class="icon" src="{esc(icon)}" width="64" height="64" alt="" />' if icon else ''
    twitter = 'summary_large_image'
    og_size = '    <meta property="og:image:width" content="1200" />\n    <meta property="og:image:height" content="630" />\n'
    og_alt = 'App icons from the Konsool app repository'

    return f'''<!DOCTYPE html>
<html lang="en">
  <head>
    <meta charset="utf-8" />
    <meta name="viewport" content="width=device-width, initial-scale=1" />
    <title>{esc(name)} – Konsool apps</title>
    <meta name="description" content="{esc(meta)}" />
    <meta name="theme-color" content="#000000" />
    {MADE}
    <link rel="icon" href="/favicon.ico" sizes="any" />
    <link rel="canonical" href="{esc(url)}" />
    <meta property="og:type" content="website" />
    <meta property="og:url" content="{esc(url)}" />
    <meta property="og:site_name" content="Anne Jan Brouwer" />
    <meta property="og:title" content="{esc(name)} – Konsool apps" />
    <meta property="og:description" content="{esc(meta)}" />
    <meta property="og:image" content="{esc(share)}" />
{og_size}    <meta property="og:image:alt" content="{esc(og_alt)}" />
    <meta name="twitter:card" content="{twitter}" />
{ld(data)}
    <link rel="stylesheet" href="/style.css" />
    <link rel="stylesheet" href="/konsool/konsool.css" />
    <script src="/fx/transit.js" defer></script>
  </head>
  <body class="cv app">
    <div class="page">
      <header>
        <a href="/" id="home" class="fade" title="Home"><img src="/ajb.svg" width="603" height="781" alt="Anne Jan Brouwer – home" /></a>
        <div>
          <h1>{esc(name)}</h1>
          <p class="sub"><a href="/konsool/">Konsool apps</a></p>
        </div>
        <p class="www">annejan.com</p>
      </header>

      <main class="store one">
        <article class="card">
          {img}
          <div class="body">
            <p class="facts">{facts(e, names)}</p>
            <p class="about">{esc(about)}</p>
          </div>
        </article>
        <p class="ctas">{" ".join(ctas)}</p>
        <dl class="about-app">
{dl}
        </dl>
        <p class="made">From the Konsool's app repository (<a href="https://tanmatsu.cloud/">tanmatsu.cloud</a>): the app is its maker's own. <a href="/konsool/">Every app</a>.</p>
      </main>
    </div>
  </body>
</html>
'''


def store_list(apps):
    """The list of every app inside #apps, for a reader without the cards (store.js replaces it)."""
    esc = html.escape
    items = '\n'.join(
        f'              <li><a href="{page_url(e["slug"])}">{esc(str(e["project"].get("name") or e["slug"]))}</a>'
        f' <span>{esc(clip(e["project"].get("description"), 90))}</span></li>'
        for e in apps)
    return f'            <ul class="fallback">\n{items}\n            </ul>'


def store_ld(apps):
    store = {
        '@context': 'https://schema.org',
        '@type': 'WebApplication',
        'name': 'Konsool apps',
        'url': SITE + '/konsool/',
        'description': "Every app in the Konsool's (Tanmatsu's) app repository, to install, update or remove from the browser, over USB.",
        'applicationCategory': 'UtilitiesApplication',
        'operatingSystem': 'Chrome, Edge (WebUSB)',
        'browserRequirements': 'WebUSB',
        'image': SITE + '/konsool/og.png',
        'isAccessibleForFree': True,
        'offers': {'@type': 'Offer', 'price': '0', 'priceCurrency': 'EUR'},
        'author': {'@type': 'Person', '@id': SITE + '/#person', 'name': 'Anne Jan Brouwer', 'url': SITE + '/'},
    }
    items = {
        '@context': 'https://schema.org',
        '@type': 'ItemList',
        'name': 'Apps for the Konsool',
        'numberOfItems': len(apps),
        'itemListElement': [{'@type': 'ListItem', 'position': i + 1, 'url': SITE + page_url(e['slug']),
                             'name': str(e['project'].get('name') or e['slug'])} for i, e in enumerate(apps)],
    }
    return ld(store) + '\n' + ld(items)


def between(text, name, inner, indent):
    """text with what is between <!-- name:begin --> and <!-- name:end --> replaced by inner."""
    begin, end = f'<!-- {name}:begin -->', f'<!-- {name}:end -->'
    pattern = re.compile(re.escape(begin) + r'.*?' + re.escape(end), re.S)
    if not pattern.search(text):
        sys.exit(f'{name}: no {begin} … {end} markers')
    return pattern.sub(lambda _: f'{begin}\n{inner}\n{indent}{end}', text, count=1)


def write(path, text):
    """Write only a change, so a rerun keeps the files (and their times) as they were."""
    if path.exists() and path.read_text(encoding='utf-8') == text:
        return False
    path.parent.mkdir(parents=True, exist_ok=True)
    path.write_text(text, encoding='utf-8')
    return True


def sitemap(changed, store_changed, slugs, today):
    text = SITEMAP.read_text(encoding='utf-8')
    old = dict(re.findall(r'<loc>' + re.escape(SITE) + r'/konsool/app/([^/<]+)/</loc><lastmod>([^<]+)</lastmod>', text))
    lines = [f'  <url><loc>{SITE}{page_url(s)}</loc><lastmod>{today if s in changed or s not in old else old[s]}</lastmod><priority>0.4</priority></url>'
             for s in slugs]
    text = between(text, 'konsool-apps', '\n'.join(lines), '  ')
    if store_changed:
        text = re.sub(r'(<loc>' + re.escape(SITE) + r'/konsool/</loc><lastmod>)[^<]+', r'\g<1>' + today, text)
    return write(SITEMAP, text)


def og(data_path, apps):
    """konsool/og.png: 1200x630, a grid of app icons over the title, in the site's colours."""
    from io import BytesIO
    from PIL import Image, ImageDraw, ImageFont
    W, H, S, GAP, COLS, ROWS = 1200, 630, 96, 24, 9, 3
    with_icon = [e for e in apps if (e['project'].get('icon') or {}).get('64x64')]
    random.Random(4).shuffle(with_icon)   # a fixed mix, so a rerun draws the same picture
    img = Image.new('RGB', (W, H), '#000')
    x0 = (W - (COLS * S + (COLS - 1) * GAP)) // 2
    n = 0
    for e in with_icon:
        if n == COLS * ROWS:
            break
        url, _ = icon_url(data_path, e)
        try:
            req = urllib.request.Request(url, headers={'User-Agent': 'konsool-build-pages/1'})
            with urllib.request.urlopen(req, timeout=30) as r:
                icon = Image.open(BytesIO(r.read())).convert('RGBA')
        except Exception as err:   # one icon less, not no picture
            print(f'{e["slug"]}: {err}', file=sys.stderr)
            continue
        icon = icon.resize((S, S), Image.NEAREST)   # pixel art: no blur
        img.paste(icon, (x0 + (n % COLS) * (S + GAP), 48 + (n // COLS) * (S + GAP)), icon)
        n += 1
    draw = ImageDraw.Draw(img)

    def font(size):
        for f in ('arialbd.ttf', 'Arial_Bold.ttf', 'DejaVuSans-Bold.ttf'):
            try:
                return ImageFont.truetype(f, size)
            except OSError:
                pass
        return ImageFont.load_default(size)

    def spaced(y, text, size, colour, spacing):
        f = font(size)
        widths = [draw.textlength(c, font=f) for c in text]
        x = (W - (sum(widths) + spacing * (len(text) - 1))) / 2
        for c, w in zip(text, widths):
            draw.text((x, y), c, font=f, fill=colour)
            x += w + spacing

    spaced(440, 'KONSOOL APPS', 40, '#fff', 14)
    spaced(500, 'EVERY APP FOR THE TANMATSU, FROM THE BROWSER', 20, '#888', 6)
    spaced(546, 'annejan.com/konsool', 34, '#24cafe', 6)
    img.save(OG, optimize=True)
    print(f'wrote {OG.relative_to(ROOT)}')


def main():
    today = datetime.date.today().isoformat()
    data_path, apps = fetch()
    names = {e['slug']: str(e['project'].get('name') or e['slug']) for e in apps}
    changed = set()
    for e in apps:
        if write(APPS / e['slug'] / 'index.html', app_page(data_path, e, names)):
            changed.add(e['slug'])
    # Pages of apps that are no longer in the repository: only the ones this script made.
    keep = {e['slug'] for e in apps}
    gone = []
    for d in sorted(APPS.iterdir()) if APPS.exists() else []:
        page = d / 'index.html'
        if d.is_dir() and d.name not in keep and page.exists() and MADE in page.read_text(encoding='utf-8'):
            shutil.rmtree(d)
            gone.append(d.name)
    text = STORE.read_text(encoding='utf-8')
    text = between(text, 'konsool-apps', store_list(apps), '            ')
    text = between(text, 'konsool-ld', store_ld(apps), '    ')
    store_changed = write(STORE, text)
    map_changed = sitemap(changed, store_changed, [e['slug'] for e in apps], today)
    print(f'{len(apps)} apps: {len(changed)} pages written, {len(gone)} removed{" (" + ", ".join(gone) + ")" if gone else ""}; '
          f'konsool/index.html {"updated" if store_changed else "unchanged"}; sitemap.xml {"updated" if map_changed else "unchanged"}')
    if '--og' in sys.argv[1:]:
        og(data_path, apps)


if __name__ == '__main__':
    main()
