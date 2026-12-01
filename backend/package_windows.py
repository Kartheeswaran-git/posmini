"""Build the Python database service as the Windows Tauri sidecar.

Run on Windows after installing requirements and PyInstaller:
    py -3 -m pip install -r backend/requirements.txt pyinstaller
    py -3 backend/package_windows.py
"""
from pathlib import Path
import shutil
import subprocess
import sys

root = Path(__file__).resolve().parents[1]
backend = root / "backend"
target = root / "src-tauri" / "binaries"

subprocess.run([sys.executable, "-m", "PyInstaller", "--noconfirm", "--clean", "--onefile", "--collect-all", "tzdata", "--name", "rajamani-api", str(backend / "app.py")], cwd=backend, check=True)
target.mkdir(exist_ok=True)
source = backend / "dist" / "rajamani-api.exe"
destination = target / "rajamani-api-x86_64-pc-windows-msvc.exe"
shutil.copy2(source, destination)
print(f"Created Tauri sidecar: {destination}")
