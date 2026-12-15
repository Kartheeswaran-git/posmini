mod printing;
mod usb_printer;

#[cfg_attr(mobile, tauri::mobile_entry_point)]
pub fn run() {
    tauri::Builder::default()
        .plugin(tauri_plugin_shell::init())
        .plugin(tauri_plugin_dialog::init())
        .invoke_handler(tauri::generate_handler![printing::print_html, usb_printer::list_usb_printers, usb_printer::usb_print])
        .setup(|app| {
            #[cfg(debug_assertions)]
            {
                let script = std::path::PathBuf::from(env!("CARGO_MANIFEST_DIR"))
                    .join("../backend/app.py");
                let python = if cfg!(target_os = "windows") { "python" } else { "python3" };
                std::process::Command::new(python)
                    .arg(script)
                    .spawn()
                    .map_err(|error| format!("Could not start the local Python service: {error}"))?;
            }

            #[cfg(not(debug_assertions))]
            {
                use tauri_plugin_shell::ShellExt;
                app.shell()
                    .sidecar("rajamani-api")
                    .map_err(|error| format!("Could not find the POS data service: {error}"))?
                    .spawn()
                    .map_err(|error| format!("Could not start the POS data service: {error}"))?;
            }
            Ok(())
        })
        .run(tauri::generate_context!())
        .expect("error while running Rajamani Rice Mill POS");
}
