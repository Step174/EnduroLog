import zipfile, re, os
apks = ['dist/EnduroLog_v1.2.3-beta.apk', 'releases/EnduroLog_v1.2.3-beta.apk']
for apk in apks:
    if not os.path.exists(apk):
        print(apk, 'MISSING'); continue
    z = zipfile.ZipFile(apk)
    names = z.namelist()
    h = z.read('assets/index.html').decode('utf-8','ignore')
    c = z.read('assets/style.css').decode('utf-8','ignore')
    a = z.read('assets/app.js').decode('utf-8','ignore')
    ver = re.findall(r'id="aboutVersion">([^<]+)', h)
    print('==', apk, '==')
    print('  assets count:', sum(1 for n in names if n.startswith('assets/')))
    print('  aboutVersion:', ver)
    print('  style 58px speedo:', 'width: 58px; height: 58px' in c)
    print('  style v1.2.3 comment:', 'v1.2.3' in c)
    print('  app buildArrowTail:', 'function buildArrowTail' in a)
    print('  app turn-arrow-tail-casing:', 'turn-arrow-tail-casing' in a)
    print('  app __EL hook:', '__EL_TEST' in a)
    print('  app 1.2.3 refs:', a.count('1.2.3'))
