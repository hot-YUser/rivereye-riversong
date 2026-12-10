"""twlist.py OUT: build the Taiwan species list from iNaturalist (place 7887, research grade), one line per taxon:
id, scientific name, zh-TW common name (the name used in Taiwan), iconic taxon, rank, observations, ancestor ids,
aliases (tab separated).
Aliases are the names the sound models use for a listed species when it is not iNaturalist's: BirdNET v2.4 follows an
older eBird taxonomy (Streptopelia chinensis for Spilopelia chinensis, Hirundo tahitica for Hirundo javanica). For the
birds, frogs and mammals one of the label lists next to OUT lacks, iNaturalist's other scientific names (and, for birds,
English names) are matched against the labels; a name claimed by two species is dropped.
The API stops at 10,000 results per query, so it asks per iconic taxon. About 50 requests, one per 1.2 s.
Run by deploy.sh inside the rivereye-bio image (standard library only); the result is not committed."""
import json
import os
import sys
import time
import urllib.request

ICONIC = ['Plantae', 'Insecta', 'Aves', 'Actinopterygii', 'Amphibia', 'Reptilia', 'Mammalia', 'Mollusca', 'Arachnida', 'Fungi', 'Animalia', 'Chromista', 'Protozoa']
_PUBLIC_URL = os.environ.get('PUBLIC_URL', '').strip()
UA = {'User-Agent': f'rivereye-bio (+{_PUBLIC_URL})' if _PUBLIC_URL else 'rivereye-bio'}


def get(url):
    for attempt in range(4):
        try:
            with urllib.request.urlopen(urllib.request.Request(url, headers=UA), timeout=60) as r:
                return json.load(r)
        except Exception:
            time.sleep(5 * (attempt + 1))
    raise SystemExit('iNaturalist did not answer: ' + url)


rows = {}
for ic in ICONIC:
    for page in range(1, 21):
        d = get('https://api.inaturalist.org/v1/observations/species_counts?place_id=7887&preferred_place_id=7887'
                '&quality_grade=research&locale=zh-TW&per_page=500&page=%d&iconic_taxa=%s' % (page, ic))
        for x in d.get('results', []):
            t = x['taxon']
            zh = ' '.join((t.get('preferred_common_name') or '').split())
            rows[t['id']] = [str(t['id']), t['name'], zh, t.get('iconic_taxon_name') or ic, t.get('rank', ''), str(x['count']),
                             ','.join(str(a) for a in t.get('ancestor_ids') or []), '']
        if page * 500 >= d.get('total_results', 0) or len(d.get('results', [])) < 500:
            break
        time.sleep(1.2)
    time.sleep(1.2)
if len(rows) < 15000:
    raise SystemExit('too few taxa (%d), keeping the old list' % len(rows))


def labels(name):
    path = os.path.join(os.path.dirname(os.path.abspath(sys.argv[1])), name)
    if not os.path.exists(path):
        return None
    with open(path, encoding='utf-8') as f:
        return [x.strip() for x in f if x.strip()]


birdnet = labels('birdnet_labels.txt')  # Scientific name_English name
perch = labels('perch_v2_labels.txt')   # first line is the label-set name; species have a space, FSD50K classes do not
model_sci = [set(x.split('_')[0] for x in birdnet)] if birdnet else []
if perch:
    model_sci.append(set(x for x in perch[1:] if ' ' in x))
known = set().union(*model_sci)
english = {}
for x in birdnet or []:
    sci, _, en = x.partition('_')
    if sci != en:  # "Dog_Dog", "Engine_Engine": not species
        english.setdefault(en.lower(), set()).add(sci)
valid = set(r[1] for r in rows.values())
todo = [r for r in rows.values() if r[3] in ('Aves', 'Amphibia', 'Mammalia') and r[4] == 'species' and any(r[1] not in m for m in model_sci)]
claims = {}
for i in range(0, len(todo), 30):
    d = get('https://api.inaturalist.org/v1/taxa/%s?all_names=true&per_page=30' % ','.join(r[0] for r in todo[i:i + 30]))
    for t in d.get('results', []):
        mine = set()
        for n in t.get('names') or []:
            if n.get('lexicon') == 'scientific-names' and n.get('name') in known:
                mine.add(n['name'])
            elif n.get('lexicon') == 'english' and t.get('iconic_taxon_name') == 'Aves':  # bird English names are standardized
                mine |= english.get((n.get('name') or '').lower(), set())
        for a in mine - valid:
            claims.setdefault(a, set()).add(t['id'])
    time.sleep(1.2)
aliases = 0
for a, ids in sorted(claims.items()):
    if len(ids) == 1:
        r = rows[next(iter(ids))]
        r[7] = ','.join(filter(None, [r[7], a]))
        aliases += 1
with open(sys.argv[1], 'w', encoding='utf-8') as f:
    f.write('\n'.join('\t'.join(r) for r in rows.values()) + '\n')
print('taxa', len(rows), 'aliases', aliases)
