"""CLIPFORGE PC app: starts the local server, then opens the app in a native window.

Falls back to the default browser when Qt WebEngine is unavailable (e.g. in a
minimal install). Run:  python desktop.py     (packaged build: ClipForge.exe)
Env: CLIPFORGE_PORT (default 8765), CLIPFORGE_BROWSER=1 to force browser mode.
"""
import os
import threading
import time
import urllib.request
import webbrowser

PORT = int(os.environ.get("CLIPFORGE_PORT", "8765"))
URL = f"http://127.0.0.1:{PORT}"


def wait_ready(timeout=20):
    deadline = time.time() + timeout
    while time.time() < deadline:
        try:
            with urllib.request.urlopen(URL + "/health", timeout=2) as r:
                if r.status == 200:
                    return True
        except Exception:
            time.sleep(0.3)
    return False


def start_server():
    import uvicorn
    import server as srv
    uvicorn.run(srv.app, host="0.0.0.0", port=PORT, log_level="warning")


def open_window():
    from PySide6.QtCore import QUrl
    from PySide6.QtWebEngineWidgets import QWebEngineView
    from PySide6.QtWidgets import QApplication

    app = QApplication.instance() or QApplication([])
    view = QWebEngineView()
    view.setWindowTitle("CLIPFORGE")
    # icon.ico sits next to the exe / source when present
    icon = os.path.join(os.path.dirname(os.path.abspath(__file__)), "icon.ico")
    if os.path.exists(icon):
        from PySide6.QtGui import QIcon
        app.setWindowIcon(QIcon(icon))
    view.resize(1180, 840)
    view.load(QUrl(URL))
    view.show()
    return app.exec()


def main():
    threading.Thread(target=start_server, daemon=True).start()
    if not wait_ready():
        print(f"Server did not come up on {URL} — is another ClipForge already running?")
        return 1
    if os.environ.get("CLIPFORGE_BROWSER"):
        webbrowser.open(URL)
        try:
            threading.Event().wait()
        except KeyboardInterrupt:
            pass
        return 0
    try:
        return open_window()
    except Exception as e:  # Qt WebEngine missing etc. -> browser is fine
        print(f"Native window unavailable ({e}); opening browser instead.")
        webbrowser.open(URL)
        try:
            threading.Event().wait()
        except KeyboardInterrupt:
            pass
        return 0


if __name__ == "__main__":
    raise SystemExit(main())
