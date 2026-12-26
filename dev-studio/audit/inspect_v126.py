import zipfile, re
z = zipfile.ZipFile('releases/EnduroLog_v1.2.6-beta.apk')
h = z.read('assets/index.html').decode('utf-8','ignore')
syms = set(re.findall(r'<symbol id="([^"]+)"', h))
uses = re.findall(r'<use href="#([^"$]+)"', h)
missing = [u for u in set(uses) if u not in syms]
print('index v1.2.6:', 'v1.2.6-beta' in h)
print('symbols:', len(syms), '| html uses:', len(uses), '| missing:', missing)
print('nav-settings new:', 'M19.4 15a1.65' in h)
print('moto new:', 'M5.5 17.5 10 13h3.5l2.5-4.5' in h)
print('edit new:', 'M17 3a2.83 2.83 0 1 1 4 4L7.5 20.5 2 22l1.5-5.5Z' in h)
print('old settings gone:', 'M19.4 12a7.4' not in h)
print('all symbols 1.85:', h.count('stroke-width="1.85"'))
