#!/usr/bin/env python3
"""Pack application files into one data file + JSON index for the page loader.

usage: pack_app.py APPDIR OUTDIR [--gzip] [--name NAME] [--split MB]

Writes OUTDIR/NAME.json ({data, size, files:[{p,o,s}], encoding?, csize?, parts?}) and the
data file: NAME.data, or with --gzip NAME.data.gz (the page decompresses it with
DecompressionStream; a server that already strips the gzip encoding is fine too).
--split MB cuts the data file into pieces of at most MB megabytes (NAME.data.gz.000, ...),
listed in "parts", for hosts with a file size limit (GitHub: 100 MB); the page joins them.
"""
import io, json, os, sys, zlib

argv = sys.argv[1:]
name = 'app'
if '--name' in argv:
    i = argv.index('--name'); name = argv[i + 1]; del argv[i:i + 2]
split = 0
if '--split' in argv:
    i = argv.index('--split'); split = int(float(argv[i + 1]) * 1024 * 1024); del argv[i:i + 2]
args = [a for a in argv if not a.startswith('--')]
src, out = args[0], args[1]
use_gzip = '--gzip' in argv
os.makedirs(out, exist_ok=True)

data, files, off = io.BytesIO(), [], 0
for root, dirs, names in os.walk(src):
    dirs.sort()
    for n in sorted(names):
        full = os.path.join(root, n)
        rel = os.path.relpath(full, src).replace(os.sep, '/')
        b = open(full, 'rb').read()
        data.write(b)
        files.append({'p': rel, 'o': off, 's': len(b)})
        off += len(b)

raw = data.getvalue()
index = {'size': off, 'files': files}
if use_gzip:
    comp = zlib.compressobj(9, zlib.DEFLATED, 31)          # gzip container
    gz = comp.compress(raw) + comp.flush()
    open(os.path.join(out, name + '.data.gz'), 'wb').write(gz)
    index.update({'data': name + '.data.gz', 'encoding': 'gzip', 'csize': len(gz)})
else:
    open(os.path.join(out, name + '.data'), 'wb').write(raw)
    index['data'] = name + '.data'
if split:
    path = os.path.join(out, index['data'])
    blob = open(path, 'rb').read()
    os.remove(path)
    index['parts'] = []
    for k in range(0, len(blob), split):
        part = '%s.%03d' % (index['data'], k // split)
        open(os.path.join(out, part), 'wb').write(blob[k:k + split])
        index['parts'].append(part)
json.dump(index, open(os.path.join(out, name + '.json'), 'w'), separators=(',', ':'))
print(f'{len(files)} files, {off} bytes' + (f', {index["csize"]} compressed' if use_gzip else ''))
