//! Talks to a USB thermal receipt printer (e.g. TVS RP 4230) directly over its
//! bulk-OUT endpoint, sending raw ESC/POS bytes. No printer driver or spooler is
//! involved. The printer is identified by "vid:pid" in hex (e.g. "0525:a700").
//!
//! Windows note: libusb can only open a device that is bound to WinUSB (or
//! libusbK). If Windows has bound its own USB printing driver, bind WinUSB once
//! with Zadig; Linux/macOS need no setup.

use std::time::Duration;

use rusb::{Device, Direction, GlobalContext, TransferType, UsbContext};
use serde::Serialize;

const PRINTER_CLASS: u8 = 0x07;
const WRITE_TIMEOUT: Duration = Duration::from_secs(5);
const CHUNK: usize = 4096;

#[derive(Serialize)]
pub struct UsbPrinter {
    /// "vid:pid" in lowercase hex.
    id: String,
    name: String,
}

struct Endpoint {
    interface: u8,
    setting: u8,
    address: u8,
}

/// Finds the first printer-class interface that has a bulk-OUT endpoint.
fn printer_endpoint(device: &Device<GlobalContext>) -> Option<Endpoint> {
    let config = device.active_config_descriptor().or_else(|_| device.config_descriptor(0)).ok()?;
    for interface in config.interfaces() {
        for descriptor in interface.descriptors() {
            if descriptor.class_code() != PRINTER_CLASS {
                continue;
            }
            for endpoint in descriptor.endpoint_descriptors() {
                if endpoint.direction() == Direction::Out && endpoint.transfer_type() == TransferType::Bulk {
                    return Some(Endpoint {
                        interface: descriptor.interface_number(),
                        setting: descriptor.setting_number(),
                        address: endpoint.address(),
                    });
                }
            }
        }
    }
    None
}

fn parse_id(id: &str) -> Result<(u16, u16), String> {
    let invalid = || format!("\"{id}\" is not a valid USB printer id");
    let (vid, pid) = id.split_once(':').ok_or_else(invalid)?;
    Ok((u16::from_str_radix(vid, 16).map_err(|_| invalid())?, u16::from_str_radix(pid, 16).map_err(|_| invalid())?))
}

fn describe(device: &Device<GlobalContext>, vid: u16, pid: u16) -> String {
    let product = device
        .open()
        .ok()
        .and_then(|handle| {
            let descriptor = device.device_descriptor().ok()?;
            handle.read_product_string_ascii(&descriptor).ok()
        })
        .filter(|name| !name.trim().is_empty());
    match product {
        Some(name) => format!("{} (USB {vid:04x}:{pid:04x})", name.trim()),
        None => format!("USB printer {vid:04x}:{pid:04x}"),
    }
}

fn list() -> Result<Vec<UsbPrinter>, String> {
    let devices = GlobalContext::default().devices().map_err(|error| format!("Could not scan USB devices: {error}"))?;
    let mut printers = Vec::new();
    for device in devices.iter() {
        let Ok(descriptor) = device.device_descriptor() else { continue };
        if printer_endpoint(&device).is_none() {
            continue;
        }
        let (vid, pid) = (descriptor.vendor_id(), descriptor.product_id());
        printers.push(UsbPrinter { id: format!("{vid:04x}:{pid:04x}"), name: describe(&device, vid, pid) });
    }
    Ok(printers)
}

fn send(id: &str, data: &[u8]) -> Result<(), String> {
    let (vid, pid) = parse_id(id)?;
    let devices = GlobalContext::default().devices().map_err(|error| format!("Could not scan USB devices: {error}"))?;
    let device = devices
        .iter()
        .find(|device| device.device_descriptor().map(|d| d.vendor_id() == vid && d.product_id() == pid).unwrap_or(false))
        .ok_or("The USB printer is not connected. Check the cable and that it is switched on.")?;
    let endpoint = printer_endpoint(&device).ok_or("This USB device has no printer interface")?;
    let mut handle = device.open().map_err(|error| match error {
        rusb::Error::Access | rusb::Error::NotSupported => "Cannot open the USB printer. On Windows, bind the WinUSB driver to it once with Zadig (see Settings → Printers).".to_string(),
        other => format!("Could not open the USB printer: {other}"),
    })?;
    // Not supported on every platform (e.g. Windows); the claim below reports real problems.
    let _ = handle.set_auto_detach_kernel_driver(true);
    handle
        .claim_interface(endpoint.interface)
        .map_err(|error| format!("Could not claim the USB printer (is another program using it?): {error}"))?;
    let _ = handle.set_alternate_setting(endpoint.interface, endpoint.setting);
    let result = data.chunks(CHUNK).try_for_each(|chunk| {
        let mut sent = 0;
        while sent < chunk.len() {
            sent += handle.write_bulk(endpoint.address, &chunk[sent..], WRITE_TIMEOUT)?;
        }
        Ok::<(), rusb::Error>(())
    });
    let _ = handle.release_interface(endpoint.interface);
    result.map_err(|error| match error {
        rusb::Error::Timeout => "The printer did not respond (out of paper or cover open?)".to_string(),
        other => format!("USB write failed: {other}"),
    })
}

#[tauri::command]
pub async fn list_usb_printers() -> Result<Vec<UsbPrinter>, String> {
    tauri::async_runtime::spawn_blocking(list).await.map_err(|error| error.to_string())?
}

#[tauri::command]
pub async fn usb_print(printer: String, data: Vec<u8>) -> Result<(), String> {
    tauri::async_runtime::spawn_blocking(move || send(&printer, &data)).await.map_err(|error| error.to_string())?
}
