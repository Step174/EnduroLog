#!/usr/bin/env python3
# -*- coding: utf-8 -*-
"""
EnduroLog — локальный сервер раздачи APK (HTTP + FTP) по домашней Wi-Fi сети.

Что делает:
  1. Определяет локальный IPv4-адрес ПК в LAN (тот, что доступен телефону по Wi-Fi).
  2. Поднимает HTTP-сервер на 0.0.0.0:8080 с мобильной страницей-списком *.apk
     из папки releases/ (новые версии сверху: размер, время сборки, кнопка «СКАЧАТЬ APK»).
  3. Если доступен пакет pyftpdlib — параллельно FTP на порту 2121
     (логин enduro / пароль 1234, корень releases/, пассивный режим).
  4. Генерирует QR-код на http://<IP>:8080/ (в консоль + releases/qr_download.png).

Запуск:  py -3 serve_apk.py            (или python serve_apk.py)
Опции:   --ip 192.168.31.222  --http 8080  --ftp 2121  --no-ftp  --no-qr

Зависимости: только стандартная библиотека. pyftpdlib и segno опциональны
(ставятся через:  py -3 -m pip install pyftpdlib segno ).
"""

import os
import re
import sys
import html
import time
import socket
import argparse
import threading
import subprocess
from datetime import datetime

HERE = os.path.dirname(os.path.abspath(__file__))
RELEASES = os.path.join(HERE, "releases")

# Диазон пассивных портов FTP (нужен для работы пассивного режима через файрвол).
FTP_PASSIVE_PORTS = (21200, 21210)


# --------------------------------------------------------------------------- #
#  Определение IP                                                             #
# --------------------------------------------------------------------------- #
def detect_lan_ip():
    """Возвращает IPv4-адрес интерфейса с маршрутом по умолчанию (доступен из LAN)."""
    s = socket.socket(socket.AF_INET, socket.SOCK_DGRAM)
    try:
        s.connect(("8.8.8.8", 80))          # пакет реально не отправляется
        ip = s.getsockname()[0]
        if not ip.startswith("127."):
            return ip
    except Exception:
        pass
    finally:
        s.close()
    # Фолбэк: первый приватный адрес из списка интерфейсов.
    for c in candidate_ips():
        if c.startswith(("192.168.", "10.", "172.")):
            return c
    return "127.0.0.1"


def candidate_ips():
    ips = []
    try:
        for info in socket.getaddrinfo(socket.gethostname(), None, socket.AF_INET):
            ip = info[4][0]
            if ip not in ips and not ip.startswith("127."):
                ips.append(ip)
    except Exception:
        pass
    return ips


# --------------------------------------------------------------------------- #
#  Работа с файлами релизов                                                   #
# --------------------------------------------------------------------------- #
def version_key(name):
    """Ключ сортировки: сначала по семантической версии из имени, затем по mtime."""
    m = re.findall(r"\d+", name)
    nums = tuple(int(x) for x in m[:4]) if m else (0,)
    try:
        mt = os.path.getmtime(os.path.join(RELEASES, name))
    except OSError:
        mt = 0
    return (nums, mt)


def list_apks():
    if not os.path.isdir(RELEASES):
        return []
    files = [f for f in os.listdir(RELEASES) if f.lower().endswith(".apk")]
    files.sort(key=version_key, reverse=True)   # новые сверху
    out = []
    for f in files:
        p = os.path.join(RELEASES, f)
        st = os.stat(p)
        out.append({"name": f, "size": st.st_size, "mtime": st.st_mtime})
    return out


def human_size(n):
    if n >= 1024 * 1024:
        return "%.2f МБ" % (n / 1024.0 / 1024.0)
    if n >= 1024:
        return "%.1f КБ" % (n / 1024.0)
    return "%d Б" % n


# --------------------------------------------------------------------------- #
#  HTML-страница                                                              #
# --------------------------------------------------------------------------- #
PAGE = """<!doctype html>
<html lang="ru"><head><meta charset="utf-8">
<meta name="viewport" content="width=device-width, initial-scale=1, viewport-fit=cover">
<title>EnduroLog — APK</title>
<style>
  :root {{ --bg:#121211; --card:#1c1c1a; --fg:#f2efe9; --mut:#9a978f; --acc:#E85D04; --acc2:#0091FF; }}
  * {{ box-sizing:border-box; }}
  body {{ margin:0; background:var(--bg); color:var(--fg);
          font-family:-apple-system,"Segoe UI",Roboto,Arial,sans-serif; padding:16px 14px 40px; }}
  h1 {{ font-size:20px; margin:6px 4px 2px; letter-spacing:.3px; }}
  .sub {{ color:var(--mut); font-size:13px; margin:0 4px 16px; }}
  .card {{ background:var(--card); border:1px solid #2a2a27; border-radius:14px;
           padding:14px; margin:0 0 12px; }}
  .fname {{ font-weight:700; font-size:15px; word-break:break-all; }}
  .meta {{ color:var(--mut); font-size:12px; margin:6px 0 12px; display:flex; gap:14px; flex-wrap:wrap; }}
  .badge {{ display:inline-block; background:#241a12; color:var(--acc); border:1px solid #3a2817;
            font-size:11px; padding:2px 8px; border-radius:999px; margin-left:6px; }}
  a.btn {{ display:block; text-align:center; text-decoration:none; color:#fff; font-weight:800;
           font-size:16px; padding:14px; border-radius:12px;
           background:linear-gradient(90deg,var(--acc),#ff7d2f); }}
  a.btn:active {{ transform:scale(.99); }}
  .top a.btn {{ background:linear-gradient(90deg,var(--acc2),#33b1ff); }}
  .empty {{ text-align:center; color:var(--mut); padding:40px 0; }}
  footer {{ color:var(--mut); font-size:11px; text-align:center; margin-top:22px; line-height:1.6; }}
</style></head><body>
  <h1>🏍 EnduroLog — сборка APK</h1>
  <p class="sub">Скачивание по Wi-Fi · {ip}:{port} · обновлено {now}</p>
  {body}
  <footer>HTTP · {ip}:{http} &nbsp;|&nbsp; FTP · {ip}:{ftp} (enduro / 1234)<br>QR сохранён в releases/qr_download.png</footer>
</body></html>"""


def render_page(ip, http_port, ftp_port):
    apks = list_apks()
    if not apks:
        body = '<div class="empty">Нет APK в папке releases/.<br>Соберите APK и скопируйте его сюда.</div>'
    else:
        rows = []
        for i, a in enumerate(apks):
            badge = '<span class="badge">свежая</span>' if i == 0 else ""
            rows.append(
                '<div class="card%s">'
                '<div class="fname">%s%s</div>'
                '<div class="meta"><span>⬇ %s</span><span>🕒 %s</span></div>'
                '<a class="btn" href="/file/%s">СКАЧАТЬ APK</a></div>'
                % (" top" if i == 0 else "", html.escape(a["name"]), badge,
                   human_size(a["size"]),
                   datetime.fromtimestamp(a["mtime"]).strftime("%d.%m.%Y %H:%M"),
                   a["name"].replace("/", "%2F"))
            )
        body = "\n".join(rows)
    return PAGE.format(ip=ip, port=http_port, http=http_port,
                       ftp=ftp_port if ftp_port else "—",
                       now=datetime.now().strftime("%H:%M:%S"), body=body)


# --------------------------------------------------------------------------- #
#  HTTP-сервер                                                                #
# --------------------------------------------------------------------------- #
def start_http(ip, port):
    from http.server import BaseHTTPRequestHandler, ThreadingHTTPServer
    from urllib.parse import unquote

    class H(BaseHTTPRequestHandler):
        server_version = "EnduroLog-APK/1.0"

        def log_message(self, fmt, *args):
            sys.stdout.write("[http] %s - %s\n" % (self.address_string(), fmt % args))

        def _send(self, code, ctype, data, extra=None):
            if isinstance(data, str):
                data = data.encode("utf-8")
            self.send_response(code)
            self.send_header("Content-Type", ctype)
            self.send_header("Content-Length", str(len(data)))
            self.send_header("Cache-Control", "no-store")
            for k, v in (extra or {}).items():
                self.send_header(k, v)
            self.end_headers()
            if self.command != "HEAD":
                self.wfile.write(data)

        def do_HEAD(self):
            self.do_GET()

        def do_GET(self):
            path = unquote(self.path.split("?")[0])
            if path in ("/", "/index.html"):
                self._send(200, "text/html; charset=utf-8",
                           render_page(ip, port, getattr(self.server, "ftp_port", None)))
                return
            if path == "/qr_download.png" and os.path.isfile(os.path.join(RELEASES, "qr_download.png")):
                with open(os.path.join(RELEASES, "qr_download.png"), "rb") as fh:
                    self._send(200, "image/png", fh.read())
                return
            if path.startswith("/file/"):
                name = path[len("/file/"):]
                if "/" in name or "\\" in name or ".." in name:
                    self._send(400, "text/plain; charset=utf-8", "bad name")
                    return
                fp = os.path.join(RELEASES, name)
                if not os.path.isfile(fp):
                    self._send(404, "text/plain; charset=utf-8", "not found")
                    return
                with open(fp, "rb") as fh:
                    self._send(200, "application/vnd.android.package-archive", fh.read(),
                               {"Content-Disposition": 'attachment; filename="%s"' % name})
                return
            self._send(404, "text/plain; charset=utf-8", "not found")

    httpd = ThreadingHTTPServer(("0.0.0.0", port), H)
    httpd.daemon_threads = True
    t = threading.Thread(target=httpd.serve_forever, daemon=True)
    t.start()
    return httpd


# --------------------------------------------------------------------------- #
#  FTP-сервер (опционально)                                                    #
# --------------------------------------------------------------------------- #
def start_ftp(port):
    try:
        from pyftpdlib.authorizers import DummyAuthorizer
        from pyftpdlib.handlers import FTPHandler
        from pyftpdlib.servers import FTPServer
    except ImportError:
        return None, "pyftpdlib не установлен (py -3 -m pip install pyftpdlib)"

    os.makedirs(RELEASES, exist_ok=True)
    authorizer = DummyAuthorizer()
    authorizer.add_user("enduro", "1234", RELEASES, perm="elradfmwMT")

    class Handler(FTPHandler):
        pass
    handler = Handler
    handler.authorizer = authorizer
    handler.permit_foreign_addresses = True
    handler.passive_ports = range(FTP_PASSIVE_PORTS[0], FTP_PASSIVE_PORTS[1] + 1)

    server = FTPServer(("0.0.0.0", port), handler)
    server.max_cons = 256
    t = threading.Thread(target=server.serve_forever, daemon=True)
    t.start()
    return server, None


# --------------------------------------------------------------------------- #
#  QR-код (опционально)                                                        #
# --------------------------------------------------------------------------- #
def make_qr(url):
    png = os.path.join(RELEASES, "qr_download.png")
    try:
        import segno
        qr = segno.make(url, error="M")
        try:
            qr.save(png, scale=8, border=2)
        except Exception:
            pass
        # ASCII в консоль
        try:
            qr.terminal(compact=True)
        except Exception:
            pass
        return png if os.path.isfile(png) else None
    except ImportError:
        pass
    try:
        import qrcode
        img = qrcode.make(url)
        img.save(png)
        print("QR: " + url)
        return png if os.path.isfile(png) else None
    except ImportError:
        return None


# --------------------------------------------------------------------------- #
def main():
    try:
        sys.stdout.reconfigure(line_buffering=True)
        sys.stderr.reconfigure(line_buffering=True)
    except Exception:
        pass
    ap = argparse.ArgumentParser(description="EnduroLog APK HTTP+FTP server")
    ap.add_argument("--ip", default=None, help="Явно задать IP для ссылки/QR")
    ap.add_argument("--http", type=int, default=8080)
    ap.add_argument("--ftp", type=int, default=2121)
    ap.add_argument("--no-ftp", action="store_true")
    ap.add_argument("--no-qr", action="store_true")
    args = ap.parse_args()

    os.makedirs(RELEASES, exist_ok=True)
    ip = args.ip or detect_lan_ip()
    url = "http://%s:%d/" % (ip, args.http)

    print("=" * 64)
    print(" EnduroLog — сервер раздачи APK")
    print("=" * 64)
    print(" Папка релизов :", RELEASES)
    print(" Локальный IP  :", ip, "(кандидаты:", ", ".join(candidate_ips()) or "-", ")")
    print(" HTTP          :", url)

    try:
        httpd = start_http(ip, args.http)
        httpd.ftp_port = None
    except OSError as e:
        print(" [!] Не удалось занять HTTP-порт %d: %s" % (args.http, e))
        return 1

    if not args.no_ftp:
        ftp_srv, err = start_ftp(args.ftp)
        if ftp_srv:
            httpd.ftp_port = args.ftp
            print(" FTP           : ftp://%s:%d/  (enduro / 1234)" % (ip, args.ftp))
            print("                 пассивные порты: %d-%d" % FTP_PASSIVE_PORTS)
        else:
            print(" FTP           : выключен —", err)
    else:
        print(" FTP           : отключён (--no-ftp)")

    if not args.no_qr:
        png = make_qr(url)
        if png:
            print(" QR-код        :", png, "и в консоли выше")
        else:
            print(" QR-код        : не создан (py -3 -m pip install segno)")

    apks = list_apks()
    print("-" * 64)
    print(" Доступно APK (%d):" % len(apks))
    for a in apks:
        print("   • %-32s %9s  %s" % (a["name"], human_size(a["size"]),
              datetime.fromtimestamp(a["mtime"]).strftime("%d.%m %H:%M")))
    print("=" * 64)
    print(" Открой на телефоне:  " + url)
    print(" Ctrl+C — остановить.")

    try:
        while True:
            time.sleep(1)
    except KeyboardInterrupt:
        print("\nОстановка сервера…")
    return 0


if __name__ == "__main__":
    sys.exit(main())
