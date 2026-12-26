import zipfile
h = zipfile.ZipFile('releases/EnduroLog_v1.2.10-beta.apk').read('assets/index.html').decode('utf-8','ignore')
c = zipfile.ZipFile('releases/EnduroLog_v1.2.10-beta.apk').read('assets/style.css').decode('utf-8','ignore')
print('v1.2.10:', 'v1.2.10-beta' in h)
print('garage id renamed:', 'id="garageUpcomingPanel"' in h)
print('maint block upcoming-work:', 'class="panel upcoming-work" id="upcomingPanel"' in h)
print('title updated:', 'ПРЕДСТОЯЩИЕ РАБОТЫ (РЕГЛАМЕНТ)' in h)
print('count id=upcomingPanel (should be 1):', h.count('id="upcomingPanel"'))
print('css upcoming-work block:', '.upcoming-work { display:block; }' in c)
