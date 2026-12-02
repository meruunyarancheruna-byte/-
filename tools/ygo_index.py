"""Builds the card recognition index in data/ygo/ (used by js/ygoid.js).

    python3 tools/ygo_index.py ART_DIR YGOJSON_CARDS_JSON YGOPRODECK_JSON OUT_DIR [G]

ART_DIR holds YGOPRODeck's cropped artworks, named <image id>.jpg
(https://images.ygoprodeck.com/images/cards_cropped/<id>.jpg). YGOJSON_CARDS_JSON is
aggregate/cards.json from https://github.com/iconmaster5326/YGOJSON (release v1).
YGOPRODECK_JSON is https://db.ygoprodeck.com/api/v7/cardinfo.php (all cards): artworks of
cards that YGOJSON does not have yet are added under the id "p<image id>" with the English
name (js/ygoid.js then reads their text from YGOPRODeck).

Writes OUT_DIR/index.json (card ids and names, and the card of each artwork) and
OUT_DIR/feat.bin (one G x G x 3 int8 colour thumbnail per artwork). Neither the images
nor the card text are kept.
"""
import json, os, sys, time
import numpy as np
from PIL import Image

INNER = 0.06   # trimmed off each side of the art before sampling (same as js/ygoid.js)


def sample(a, x0, y0, x1, y1, G):
    """Mean colour of G x G cells of [x0,x1) x [y0,y1), centred per channel, length 1.
    Same arithmetic as sample() in js/ygoid.js."""
    v = np.zeros((G, G, 3))
    for j in range(G):
        ya = int(np.floor(y0 + (y1 - y0) * j / G)); yb = max(ya + 1, int(np.floor(y0 + (y1 - y0) * (j + 1) / G)))
        for i in range(G):
            xa = int(np.floor(x0 + (x1 - x0) * i / G)); xb = max(xa + 1, int(np.floor(x0 + (x1 - x0) * (i + 1) / G)))
            v[j, i] = a[ya:yb, xa:xb].reshape(-1, 3).mean(0)
    v = (v - v.mean(axis=(0, 1))).ravel()
    return v / (np.linalg.norm(v) or 1)


def art_feature(path, G):
    a = np.asarray(Image.open(path).convert('RGB')).astype(np.float64)
    h, w = a.shape[:2]
    return sample(a, w * INNER, h * INNER, w * (1 - INNER), h * (1 - INNER), G)


def main():
    art_dir, cards_json, ypd_json, out = sys.argv[1:5]
    G = int(sys.argv[5]) if len(sys.argv) > 5 else 12
    cards, rows, feats, seen = [], [], [], set()
    for d in json.load(open(cards_json, encoding='utf-8')):
        if d.get('cardType') == 'skill':
            continue
        t = d.get('text') or {}
        ja, en = (t.get('ja') or {}).get('name', ''), (t.get('en') or {}).get('name', '')
        arts = []
        for im in d.get('images') or []:
            pw = str(im.get('password') or '')
            art = str(im.get('art') or '')
            key = art.rsplit('/', 1)[-1].split('.')[0] if art else pw
            p = os.path.join(art_dir, key + '.jpg')
            if key and key not in seen and os.path.exists(p):
                seen.add(key)
                arts.append(p)
        if not arts:
            continue
        c = len(cards)
        cards.append([d['id'], ja, en])
        for p in arts:
            try:
                feats.append(art_feature(p, G))
            except Exception as e:
                print('skip', p, e, file=sys.stderr)
                continue
            rows.append(c)
    for d in json.load(open(ypd_json, encoding='utf-8'))['data']:
        if d.get('frameType') == 'skill' or d.get('name') == '???':
            continue
        arts = []
        for im in d.get('card_images') or []:
            key = str(im.get('id'))
            p = os.path.join(art_dir, key + '.jpg')
            if key not in seen and os.path.exists(p):
                seen.add(key)
                arts.append(p)
        if not arts:
            continue
        c = len(cards)
        cards.append(['p' + str(d['id']), '', d['name']])
        for p in arts:
            feats.append(art_feature(p, G))
            rows.append(c)
    F = np.stack(feats)
    # Each row scaled to fill -127..127 (js/ygoid.js divides by the row's length again).
    q = np.round(F / np.abs(F).max(axis=1, keepdims=True) * 127).astype(np.int8)
    os.makedirs(out, exist_ok=True)
    q.tofile(os.path.join(out, 'feat.bin'))
    with open(os.path.join(out, 'index.json'), 'w', encoding='utf-8') as f:
        json.dump({'G': G, 'made': time.strftime('%Y-%m-%d'), 'cards': cards, 'rows': rows},
                  f, ensure_ascii=False, separators=(',', ':'))
    print(len(cards), 'cards', len(rows), 'artworks', q.nbytes, 'bytes')


if __name__ == '__main__':
    main()
