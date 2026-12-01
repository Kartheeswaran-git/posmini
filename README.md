# Rajamani Rice Mill POS

An offline-first Windows POS for rice-mill billing. The Tauri desktop shell hosts a local Python service backed by SQLite; no customer, invoice, or stock data is sent to a cloud service.

## Included workflows

- GST tax invoices with CGST/SGST or interstate IGST, HSN, GSTIN, invoice numbering, and sales register
- 3-inch (80 mm) thermal bill and A4 GST invoice print layouts using the installed Windows print dialog
- Keyboard-wedge barcode scanner support: focus the bill search box and scan
- Purchase entry which updates stock, product catalogue with reorder levels, and low-stock dashboard alerts
- Customer directory, receivables, credit limits, cash/UPI/card/bank payment tracking
- Date-range sales/GST reports and CSV export
- Encrypted USB `.rmbk` backups. Restore is performed only inside this app with the backup password; it creates a safety copy first.

## Run during development

Prerequisites: Node 20+ and Python 3.9+.

```powershell
py -3 -m pip install -r backend/requirements.txt
npm install
```

Start the local POS service in one terminal, then the UI in another:

```powershell
py -3 backend/app.py
npm run dev
```

Open `http://127.0.0.1:1420`. Use `npm run build` to check the production UI bundle.

## Produce the Windows installer

Do this on Windows 10/11 with the Rust stable toolchain and Microsoft C++ Build Tools installed.

```powershell
py -3 -m pip install -r backend/requirements.txt pyinstaller
py -3 backend/package_windows.py
npm install
npm run tauri build
```

The last command creates the NSIS installer under `src-tauri\target\release\bundle\nsis`. The Python packager creates the architecture-named sidecar required by Tauri. For ARM Windows, rename/build the sidecar with Tauri's ARM target triple instead.

## Data and backup safety

Windows data is stored locally at `%LOCALAPPDATA%\RajamaniRiceMillPOS\rajamani_pos.db`. Do not copy the live SQLite/WAL files while the app is open—use **USB Backup**. Backup files contain an encrypted, authenticated database and use the `.rmbk` extension. Keep the chosen backup password safely: without it, the backup cannot be restored.

Printing is routed through Windows, so install/set up the 3-inch thermal printer and A4 printer in Windows first. At print time choose **3-inch thermal bill** or **A4 GST invoice**, then select the matching installed printer.
