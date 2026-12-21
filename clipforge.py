"""CLIPFORGE 2.0 entry point.

The original PySide6 form was replaced by the shared web UI (see frontend/):
one animated interface serving PC, phone browser/PWA and the Android app,
all backed by server.py + core.py. This module just launches the PC app.
Legacy engine code lives in core.py; the old UI is superseded by frontend/.
Run:  python clipforge.py
"""
from desktop import main

if __name__ == "__main__":
    raise SystemExit(main())
