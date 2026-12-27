"""The licence texts of every package inside the .wasm (run after the build, in this folder)."""
import glob, json, os, subprocess
T = 'wasm32-unknown-unknown'
m = json.loads(subprocess.check_output(['cargo', 'metadata', '--format-version', '1', '--filter-platform', T, '--features', 'simd']))
nodes = {n['id']: n for n in m['resolve']['nodes']}
pk = {p['id']: p for p in m['packages']}
seen, todo = set(), [m['resolve']['root']]
while todo:
    i = todo.pop()
    if i in seen: continue
    seen.add(i)
    todo += [d['pkg'] for d in nodes[i]['deps'] if any(k['kind'] is None for k in d['dep_kinds'])]
seen.discard(m['resolve']['root'])
L = sorted((pk[i] for i in seen), key=lambda p: (p['name'], p['version']))
print('Packages inside sparrow_web_bg.wasm, with their licence texts (made by engine/licences.py).')
print('sparrow and jagua-rs are changed: see engine/patches in the source code of SVG/DXF Nest.\n')
for p in L: print('- %s %s: %s, %s' % (p['name'], p['version'], p['license'], p['repository']))
print('- the Rust standard library: MIT OR Apache-2.0, https://github.com/rust-lang/rust')
for p in L:
    d = os.path.dirname(p['manifest_path'])
    fs = sorted(f for up in (d, os.path.dirname(d) if 'vendor' in d else d) for f in glob.glob(os.path.join(up, '*')) if os.path.basename(f).upper().startswith(('LICENSE', 'LICENCE', 'COPYING', 'NOTICE', 'UNLICENSE')) and os.path.isfile(f))
    print('\n' + '=' * 78 + '\n%s %s (%s)' % (p['name'], p['version'], p['license']))
    if p['authors']: print('Authors: ' + ', '.join(p['authors']))
    for f in dict.fromkeys(fs): print('-' * 78 + '\n' + open(f, encoding='utf8', errors='replace').read().strip())
    if not fs: print('(no licence file in the package)')
