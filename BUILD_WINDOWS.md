# Building the Windows installer (.exe)

This produces `Rajamani Rice Mill POS_0.1.0_x64-setup.exe`, a normal Windows installer.
Build on a **Windows 10/11 64-bit** PC. All commands are for **PowerShell**, run from the project folder.

The installer contains three parts:

| Part | Built from | Becomes |
|---|---|---|
| Screens (UI) | `src/` | bundled into the app |
| Desktop shell + direct printing | `src-tauri/` | `Rajamani Rice Mill POS.exe` |
| Data service (SQLite, license check, USB backup) | `backend/app.py` | `rajamani-api.exe`, started automatically by the app |

`licensor/` is **not** part of the build and must never be copied to a customer's PC.

---

## 1. Install the tools (once per build PC)

1. **Python 3.12, 64-bit** from python.org. In the installer, tick *Add python.exe to PATH*.
   Python 3.10 or newer is required.
2. **Node.js 20 LTS or newer** from nodejs.org.
3. **Microsoft C++ Build Tools** from visualstudio.microsoft.com/visual-cpp-build-tools.
   In the installer, choose the **Desktop development with C++** workload.
4. **Rust** from rustup.rs. Accept the default (`stable-x86_64-pc-windows-msvc`).
5. **WebView2 Runtime**: already present on Windows 10/11. If not, install the Evergreen runtime from Microsoft.

Close and reopen PowerShell, then check:

```powershell
py -3 --version     # 3.10 or newer
node --version      # v20 or newer
cargo --version
```

## 2. Get the project and install dependencies

```powershell
cd C:\path\to\posmini
py -3 -m venv .venv
.\.venv\Scripts\Activate.ps1
python -m pip install --upgrade pip
python -m pip install -r backend\requirements.txt pyinstaller
npm install
```

If PowerShell refuses to run `Activate.ps1`, run
`Set-ExecutionPolicy -Scope CurrentUser RemoteSigned` once, then try again.

`backend\requirements.txt` installs:
- `cryptography`: encrypts and decrypts USB backups.
- `tzdata`: Windows has no built-in time-zone data. Without it the data service crashes at start with
  `No time zone found with key Asia/Kolkata`.

## 3. Build the data service (`rajamani-api.exe`)

With the `.venv` still active:

```powershell
python backend\package_windows.py
```

This creates `src-tauri\binaries\rajamani-api-x86_64-pc-windows-msvc.exe`.
Run it again every time `backend\app.py` changes.

Quick check: run that exe and open http://127.0.0.1:8765/health in a browser. It should show `{"ok": true, ...}`.
Close it with Ctrl+C before continuing.

## 4. Create the app icons (once)

The build needs `src-tauri\icons\icon.ico`. Generate all icon sizes from a square PNG logo, at least 512×512 (1024×1024 is best):

```powershell
npx tauri icon C:\path\to\logo.png
```

## 5. Build the installer

```powershell
npm run tauri build
```

The first build takes 5–15 minutes (Rust compiles everything); later builds are faster.

Output:

```
src-tauri\target\release\bundle\nsis\Rajamani Rice Mill POS_0.1.0_x64-setup.exe
```

That single setup file is what you give to the customer.

## 6. Test before handing over

Install the setup exe on a clean PC, or on the build PC, and check each item:

- [ ] App opens and shows **License required**.
- [ ] Upload a license made with the licensor (section 7): the POS opens.
- [ ] Set the PC clock 1 day wrong while online: the POS locks with the correct GMT time. Fix the clock and click **Try again**.
- [ ] **Settings → Printers**: for driverless TVS RP 4230 printing, pick it under *Direct USB — ESC/POS* (needs WinUSB via Zadig once) and press *Print test page*. Both Windows printers are also listed. Choose the 4-inch and A4 printers and save.
- [ ] Make a bill, then print the **4-inch** and **A4** copies. They print directly with no dialog. Check paper size and margins.
- [ ] **Backup**: insert a pen drive, click *Refresh drives*, create a backup, then restore it with the same password.

Customer data is stored in `%LOCALAPPDATA%\RajamaniRiceMillPOS\`: the database, `license.lic`, `license.seen`, and the restore safety copies. Uninstalling the app does not delete this folder.

## 7. Issuing licenses (on your PC only, never the customer's)

The licensor uses the private key in `licensor\private_key.pem`. **Keep a safe backup of this file.**
Without it, no new license can be made for installed copies. Anyone who has it can make licenses.

```powershell
.\.venv\Scripts\Activate.ps1
python licensor\licensor.py serve        # browser form at http://127.0.0.1:8790
# or
python licensor\licensor.py issue --customer "Shop name" --days 365
```

Give the customer the `.lic` file. They upload it on the license screen, or later under **Settings → License** to renew.

**A license file is single-use.** When it is installed in the app:
- the license is locked to that PC, so copying the app's data folder to another PC does not carry the license over;
- the `.lic` file that was picked is **deleted**.

Make one license file per PC. A copy of the file made *before* installing can still be used on another PC, so send each file only to the shop it is for.
If Windows on a PC is reinstalled, that PC needs a new license file.

If you ever run `licensor.py init` again, it makes a **new** key pair. You must then paste the new public key into
`LICENSE_PUBLIC_KEY` in `backend\app.py` and rebuild (steps 3 and 5). Licenses made with the old key stop working.

---

## Troubleshooting

| Problem | Fix |
|---|---|
| `resource path binaries/rajamani-api-x86_64-pc-windows-msvc.exe doesn't exist` | Run step 3 first. |
| `icons/icon.ico not found` | Run step 4. |
| `link.exe not found` / MSVC errors | Install the C++ Build Tools workload (step 1.3), then reopen PowerShell. |
| App shows *Cannot reach the POS service* | Another program is using port 8765, or `rajamani-api.exe` was blocked by antivirus. Allow it, then restart the app. |
| `No time zone found with key Asia/Kolkata` | `tzdata` was missing when building. Run `pip install -r backend\requirements.txt`, then repeat steps 3 and 5. |
| Backup says *Backup encryption is unavailable* | `cryptography` was missing when building. Same fix as above. |
| Pen drive not listed under Backup | Only drives Windows reports as *removable* are listed. Most pen drives are; USB hard disks often are not. |
| Print error *Printer "…" is not available* | Switch the printer on, or choose it again in **Settings → Printers**. |
| *Cannot open the USB printer* (direct USB) | Windows bound its own driver to the printer. Run [Zadig](https://zadig.akeo.ie), choose the TVS RP 4230 (Options → List All Devices), install the **WinUSB** driver once, then reopen **Settings → Printers**. |
| Bills open the print dialog instead of printing directly | No printer is selected for that bill size in **Settings → Printers**. |
