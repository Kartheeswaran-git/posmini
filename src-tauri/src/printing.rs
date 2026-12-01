//! Prints invoice HTML straight to a named printer, without a dialog or a
//! visible window. The HTML is loaded into a hidden window and printed with
//! WebView2's print API (Windows only).

use std::sync::mpsc::{self, Sender};
use std::time::{Duration, SystemTime, UNIX_EPOCH};

use tauri::{webview::PageLoadEvent, AppHandle, WebviewUrl, WebviewWindow, WebviewWindowBuilder};

type Outcome = Result<(), String>;

#[tauri::command]
pub async fn print_html(app: AppHandle, html: String, printer: String) -> Outcome {
    let (done, finished) = mpsc::channel::<Outcome>();
    let stamp = SystemTime::now().duration_since(UNIX_EPOCH).map(|d| d.as_nanos()).unwrap_or_default();
    let url = format!("data:text/html;charset=utf-8,{}", percent_encode(&html))
        .parse()
        .map_err(|error| format!("Could not prepare the print: {error}"))?;
    let window = WebviewWindowBuilder::new(&app, format!("print-{stamp}"), WebviewUrl::External(url))
        .visible(false)
        .on_page_load(move |window, payload| {
            if payload.event() == PageLoadEvent::Finished {
                start_print(&window, &printer, done.clone());
            }
        })
        .build()
        .map_err(|error| format!("Could not prepare the print: {error}"))?;
    let outcome = tauri::async_runtime::spawn_blocking(move || {
        finished
            .recv_timeout(Duration::from_secs(60))
            .unwrap_or_else(|_| Err("The printer did not respond".into()))
    })
    .await
    .map_err(|error| error.to_string())?;
    let _ = window.destroy();
    outcome
}

fn percent_encode(text: &str) -> String {
    text.bytes()
        .map(|b| if b.is_ascii_alphanumeric() || b"-_.~".contains(&b) { (b as char).to_string() } else { format!("%{b:02X}") })
        .collect()
}

#[cfg(windows)]
fn start_print(window: &WebviewWindow, printer: &str, done: Sender<Outcome>) {
    let printer = printer.to_string();
    let on_error = done.clone();
    let result = window.with_webview(move |webview| {
        if let Err(error) = unsafe { print_webview(&webview, printer, done.clone()) } {
            let _ = done.send(Err(format!("Printing failed: {error}")));
        }
    });
    if let Err(error) = result {
        let _ = on_error.send(Err(format!("Printing failed: {error}")));
    }
}

#[cfg(windows)]
unsafe fn print_webview(webview: &tauri::webview::PlatformWebview, printer: String, done: Sender<Outcome>) -> windows::core::Result<()> {
    use webview2_com::{Microsoft::Web::WebView2::Win32::*, PrintCompletedHandler};
    use windows::core::{Interface, HSTRING};

    let core = webview.controller().CoreWebView2()?.cast::<ICoreWebView2_16>()?;
    let settings = webview.environment().cast::<ICoreWebView2Environment6>()?.CreatePrintSettings()?;
    // Page size comes from the printer's own paper; margins come from the invoice's CSS @page rule.
    settings.SetShouldPrintHeaderAndFooter(false)?;
    settings.SetShouldPrintBackgrounds(true)?;
    settings.SetMarginTop(0.0)?;
    settings.SetMarginBottom(0.0)?;
    settings.SetMarginLeft(0.0)?;
    settings.SetMarginRight(0.0)?;
    let settings2 = settings.cast::<ICoreWebView2PrintSettings2>()?;
    settings2.SetPrinterName(&HSTRING::from(printer.as_str()))?;
    settings2.SetMediaSize(COREWEBVIEW2_PRINT_MEDIA_SIZE_DEFAULT)?;

    let handler = PrintCompletedHandler::create(Box::new(move |result, status| {
        let outcome = match result {
            Err(error) => Err(format!("Printing failed: {error}")),
            Ok(()) if status == COREWEBVIEW2_PRINT_STATUS_SUCCEEDED => Ok(()),
            Ok(()) if status == COREWEBVIEW2_PRINT_STATUS_PRINTER_UNAVAILABLE => Err(format!("Printer \"{printer}\" is not available. Check it is switched on, or choose another printer in Settings.")),
            Ok(()) => Err("The print job failed".into()),
        };
        let _ = done.send(outcome);
        Ok(())
    }));
    core.Print(&settings, &handler)
}

#[cfg(not(windows))]
fn start_print(_: &WebviewWindow, _: &str, done: Sender<Outcome>) {
    let _ = done.send(Err("Direct printing to a chosen printer works in the Windows app only".into()));
}
