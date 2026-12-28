# EnduroLog — Инструкции для AI-агента

## 1. Архитектура проекта
- Offline-first приложение для эндуро-мотоциклов (`ru.endurolog.app`, актуальная база: `v1.2.14-beta`, `versionCode=85`).
- Стек: нативный Java-каркас (`MainActivity`, `AndroidBridge`, `DBHelper`, `TrackRecordingService`, `BetaLogger`) + WebView (`assets/index.html`, `assets/style.css`, `assets/app.js`, MapLibre GL JS).
- Хранение данных: 100% локально в SQLite (`endurolog.db`), без облака.
- Темы оформления: «Полевой день» (основная светлая песочная), «Тактика» (тёмный графит/олива), «Эндуро Оранж» (чёрный/оранжевый).

## 2. Железный пайплайн релиза (после каждого изменения)
Когда пользователь просит собрать APK или завершить задачу с выпуском версии, строго выполни по порядку:

1. **Визуальная проверка UI:**
   - Запусти headless-проверку вёрстки в разрешениях `360x800` и `412x915` (портрет и ландшафт) со скриншотами, убедись в отсутствии наездов элементов и ошибок в консоли.
2. **Версионирование и пакет:**
   - Пакет строго `ru.endurolog.app` (не менять, чтобы сохранялась база `endurolog.db` при обновлении поверх).
   - Увеличь `versionCode` на `+1` и обнови `versionName` (например, `1.2.2-beta`).
3. **Сборка, выравнивание и подпись APK:**
   - Собери релизный APK скриптом `python dev-studio\build_apk.py` — он сам выполняет `aapt2 compile/link -> javac -> d8 -> упаковка -> zipalign -p -f 4 -> apksigner (v1+v2+v3) -> verify --print-certs` и автоматически копирует готовый APK в `releases/`.
   - Ключ: `keystore/endurolog.keystore` (`alias`: `endurolog`, `storepass`: `endurolog123`, `keypass`: `endurolog123`), схемы **v1 + v2 + v3**.
   - Точные команды и проверки — в разделе 3.
4. **Выкладка на сервер раздачи (FTP / локальный Wi-Fi сервер):**
   - Подписанный APK (`EnduroLog_vX.Y.Z-beta.apk`, например `EnduroLog_v1.2.13-beta.apk`) кладётся в `releases/` (это уже делает `build_apk.py`; при ручной сборке — скопировать вручную).
   - Убедись, что запущен `python serve_apk.py` (HTTP 8080 + FTP 2121, корень обоих — `releases/`), и проверь доступность по LAN-IP.
   - В финальном ответе всегда выводи прямую ссылку для скачивания APK и актуальный номер версии.
5. **Пуш в GitHub:**
   - Перед коммитом проверь `git status --short`, чтобы в репозиторий **не попали** `keystore/`, `build/`, `dist/`, `releases/`, `opencode.json` и временные скриншоты.
   - Сделай `git add` только нужных исходников, осмысленный коммит на русском языке с номером версии и выполни `git push`.

## 3. Точные команды сборки, выкладки на FTP/HTTP и пуша в GitHub (как использовалось ранее)

Все команды выполняются из корня проекта `C:\Endurolog` в PowerShell. Python на машине: `python` (3.15.x), Android SDK: `C:\Users\Step\AppData\Local\Android\Sdk` (`build-tools\36.0.0`, `platforms\android-37.0`), JDK берётся из `JAVA_HOME` или Android Studio JBR.

### 3.1. Сборка APK

1. Поднять версию (перед сборкой):
   - `AndroidManifest.xml`: `android:versionCode` строго `+1`, `android:versionName="X.Y.Z-beta"`.
   - `dev-studio/build_apk.py`: `APK_NAME = "EnduroLog_vX.Y.Z-beta.apk"` (строка 23) — имя должно совпадать с `versionName`.
   - Строки версии в `assets/index.html` (`#aboutVersion`), `src/ru/endurolog/app/AndroidBridge.java`, `MainActivity.java`, `BetaLogger.java` — обновить на ту же версию.
2. Собрать (скрипт сам определяет корень проекта, SDK и JDK; чистит и пересоздаёт `build/`):
   ```powershell
   cd C:\Endurolog
   python dev-studio\build_apk.py
   ```
   (эквивалент из папки `dev-studio`: `python build_apk.py`).
3. Результат: `dist\EnduroLog_vX.Y.Z-beta.apk` (подписан) и его автокопия `releases\EnduroLog_vX.Y.Z-beta.apk`; в консоли — `BUILD OK`. Промежуточные файлы: `build\base.apk`, `build\unsigned.apk`, `build\aligned.apk`.
4. Проверка подписи вручную (при необходимости):
   ```powershell
   & "$env:LOCALAPPDATA\Android\Sdk\build-tools\36.0.0\apksigner.bat" verify --verbose --print-certs dist\EnduroLog_vX.Y.Z-beta.apk
   ```
   Ручной поток без скрипта (из `PROJECT_CONTEXT.md`): `zipalign -p -f 4 app-unsigned.apk app-aligned.apk`, затем `apksigner sign --ks keystore/endurolog.keystore --ks-key-alias endurolog --ks-pass pass:endurolog123 --key-pass pass:endurolog123 --out EnduroLog_vX.Y.Z-beta.apk app-aligned.apk`.

### 3.2. Выкладка в `releases/` и раздача по FTP/HTTP (`serve_apk.py`)

- `build_apk.py` уже копирует собранный APK в `releases/`. Отдельной FTP-загрузки в истории нет: FTP-сервер отдаёт ту же папку `releases/` на смартфон. При ручной сборке:
  ```powershell
  Copy-Item dist\EnduroLog_vX.Y.Z-beta.apk releases\EnduroLog_vX.Y.Z-beta.apk -Force
  ```
- Запуск сервера раздачи (использовалось ранее):
  ```powershell
  cd C:\Endurolog
  python serve_apk.py
  ```
- Что поднимается:
  - HTTP: `http://<LAN-IP>:8080/` — страница со списком `*.apk` из `releases/` (новые сверху), прямая ссылка: `http://<LAN-IP>:8080/file/EnduroLog_vX.Y.Z-beta.apk`.
  - FTP: `ftp://<LAN-IP>:2121/`, логин `enduro`, пароль `1234`, корень — `releases/`, пассивные порты `21200-21210` (нужен пакет `pyftpdlib`: `py -3 -m pip install pyftpdlib segno`).
  - IP определяется автоматически (последний LAN-IP: `192.168.31.222`); опции: `python serve_apk.py --ip 192.168.31.222 --http 8080 --ftp 2121 --no-ftp --no-qr`. При наличии `segno`/`qrcode` QR сохраняется в `releases\qr_download.png`.
  - Лог работы сервера ранее писался в `releases\server.log`. Вариант фонового запуска в PowerShell:
    ```powershell
    Start-Process python -ArgumentList 'serve_apk.py' -WorkingDirectory 'C:\Endurolog' -RedirectStandardOutput 'C:\Endurolog\releases\server.log' -RedirectStandardError 'C:\Endurolog\releases\server.err.log' -WindowStyle Hidden
    ```
- Открыть порты в брандмауэре Windows (один раз, PowerShell от администратора):
  ```powershell
  powershell -NoProfile -ExecutionPolicy Bypass -File dev-studio\fw_rules.ps1
  ```
  Правила: TCP 8080, 2121, 21200-21210 (входящие, профиль Any); результат пишется в `%TEMP%\endurolog_fw_result.txt`.
- Проверка доступности: `Invoke-WebRequest http://<LAN-IP>:8080/ -UseBasicParsing` или открыть ссылку на телефоне по Wi-Fi.
- Не путать с `dev-studio\start-studio.bat` (`dev-studio\server.py`): это UI-песочница для разработки на `http://127.0.0.1:8777/`, к раздаче APK отношения не имеет.

### 3.3. Пуш в GitHub

- Репозиторий: `origin = https://github.com/Step174/EnduroLog.git`, ветка `main` (upstream `origin/main` настроен, поэтому хватает `git push`). Локальная подпись коммитов: `EnduroLog Dev <dev@endurolog.local>`.
- `.gitignore` уже исключает: `releases/`, `*.apk`, `*.aab`, `*.log`, `keystore/`, `*.keystore`, `*.jks`, `build/`, `dist/`, `.gradle/`, `.idea/`, `.vscode/`, `__pycache__/`, `*.tmp`, `*.db`, `.qoder-input-images/`, `opencode.json`, `dev-studio/audit/*.png`, `dev-studio/audit/_chrome_profile*/`, `dev-studio/audit/_probe/`.
- Внимание: временные скрипты `dev-studio/audit/inspect_*.py`, `verify_*.js` в `.gitignore` **не входят** — не делать `git add .` вслепую, перечислять файлы явно.
- Проверка и коммит:
  ```powershell
  cd C:\Endurolog
  git status --short
  git add AGENTS.md AndroidManifest.xml assets\app.js assets\index.html assets\style.css dev-studio\build_apk.py src\ru\endurolog\app\AndroidBridge.java src\ru\endurolog\app\MainActivity.java src\ru\endurolog\app\BetaLogger.java
  git status --short
  git commit -m "Release vX.Y.Z-beta: краткое описание изменений"
  git push
  ```
  (список `git add` — по фактически изменённым файлам релиза; проверь `git diff --cached --stat` перед коммитом).
- Первичная настройка репозитория (уже выполнена, для справки):
  ```powershell
  git init
  git config user.name "EnduroLog Dev"
  git config user.email "dev@endurolog.local"
  git branch -M main
  git remote add origin https://github.com/Step174/EnduroLog.git
  git push -u origin main
  ```
  Если upstream не настроен: `git push -u origin main`.
