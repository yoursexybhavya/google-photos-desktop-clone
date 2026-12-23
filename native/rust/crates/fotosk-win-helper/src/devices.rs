use crate::volumes;
use serde::Serialize;
use serde_json::{json, Value};
use std::collections::{HashMap, HashSet};
use std::path::{Path, PathBuf};
use std::sync::Arc;
use std::time::Duration;

#[derive(Debug, Clone, Serialize)]
#[serde(rename_all = "camelCase")]
pub struct ConnectedDeviceInfo {
    pub device_id: String,
    pub name: String,
    pub kind: String,
    pub transport: String,
    pub requires_unlock: bool,
    pub is_restricted: bool,
    pub item_count: Option<usize>,
    pub mount_path: Option<String>,
    pub hint: Option<String>,
}

const PHONE_SCAN_ROOTS: &[&str] = &[
    "dcim",
    "pictures",
    "movies",
    "download",
    "downloads",
    "documents",
    "screenshots",
];

pub fn is_camera_or_phone_root(folder_name: &str) -> bool {
    let lower = folder_name.trim().to_ascii_lowercase();
    PHONE_SCAN_ROOTS.contains(&lower.as_str())
        || lower.contains("whatsapp")
        || lower.contains("camera")
}

fn categorize_filename(filename: &str, rel_path: &str) -> Option<&'static str> {
    let lower = filename.to_ascii_lowercase();
    let rel_lower = rel_path.to_ascii_lowercase();
    let ext = Path::new(&lower)
        .extension()
        .and_then(|e| e.to_str())
        .unwrap_or("");
    let is_photo = matches!(
        ext,
        "jpg" | "jpeg" | "heic" | "heif" | "png" | "dng" | "raw" | "cr2" | "nef" | "arw" | "orf" | "rw2" | "webp" | "gif" | "tif" | "tiff" | "bmp"
    );
    let is_video = matches!(ext, "mov" | "mp4" | "m4v" | "3gp" | "avi" | "mkv" | "mts" | "webm");
    let is_doc = matches!(ext, "pdf" | "doc" | "docx" | "xls" | "xlsx" | "ppt" | "pptx" | "txt" | "csv" | "rtf");

    if is_photo && (lower.contains("screenshot") || lower.contains("screen_shot") || lower.contains("screen shot") || rel_lower.contains("screenshot")) {
        Some("screenshot")
    } else if is_photo {
        Some("photo")
    } else if is_video {
        Some("video")
    } else if is_doc {
        Some("document")
    } else {
        None
    }
}

fn collect_dcim_volume_devices() -> Vec<ConnectedDeviceInfo> {
    let mut out = Vec::new();
    for vol in volumes::list_volumes_vec() {
        if !vol.is_external {
            continue;
        }
        let dcim = Path::new(&vol.mount_path).join("DCIM");
        if !dcim.is_dir() {
            continue;
        }
        out.push(ConnectedDeviceInfo {
            device_id: format!("vol::{}", vol.mount_path),
            name: format!("{} (Camera/SD)", vol.display_name),
            kind: "mounted_volume".to_string(),
            transport: "usb".to_string(),
            requires_unlock: false,
            is_restricted: false,
            item_count: None,
            mount_path: Some(vol.mount_path),
            hint: None,
        });
    }
    out
}

fn scan_dcim_volume_media(device_id: &str, mount_path: &str) -> Vec<Value> {
    let dcim = Path::new(mount_path).join("DCIM");
    let target = if dcim.is_dir() { dcim } else { PathBuf::from(mount_path) };
    let walked = fotosk_core::walk_watch_root(&target.to_string_lossy(), &target.to_string_lossy());
    walked
        .into_iter()
        .map(|entry| {
            let cat = categorize_filename(&entry.filename, &entry.rel_path).unwrap_or("photo");
            json!({
                "itemId": entry.full_path,
                "deviceId": device_id,
                "filename": entry.filename,
                "relPath": entry.rel_path,
                "uti": Path::new(&entry.filename).extension().and_then(|e| e.to_str()).unwrap_or(""),
                "category": cat,
                "byteSize": entry.size_bytes,
                "creationDateIso": Value::Null,
            })
        })
        .collect()
}

#[cfg(target_os = "windows")]
mod wpd_win {
    use super::*;
    use std::fs::{self, File};
    use std::io::{BufWriter, Write};
    use std::os::windows::ffi::OsStrExt;
    use windows::core::{GUID, PCWSTR, PWSTR};
    use windows::Win32::Devices::PortableDevices::{
        IEnumPortableDeviceObjectIDs, IPortableDevice, IPortableDeviceContent,
        IPortableDeviceKeyCollection, IPortableDeviceManager, IPortableDeviceProperties,
        IPortableDeviceValues, PortableDevice, PortableDeviceKeyCollection,
        PortableDeviceManager, PortableDeviceValues, WPD_CLIENT_MAJOR_VERSION,
        WPD_CLIENT_MINOR_VERSION, WPD_CLIENT_NAME, WPD_CLIENT_REVISION, WPD_CONTENT_TYPE_FOLDER,
        WPD_CONTENT_TYPE_FUNCTIONAL_OBJECT, WPD_DEVICE_OBJECT_ID, WPD_OBJECT_CONTENT_TYPE,
        WPD_OBJECT_NAME, WPD_OBJECT_ORIGINAL_FILE_NAME, WPD_OBJECT_SIZE, WPD_RESOURCE_DEFAULT,
    };
    use windows::Win32::Foundation::S_OK;
    use windows::Win32::System::Com::{
        CoCreateInstance, CoInitializeEx, CoTaskMemFree, IStream, CLSCTX_INPROC_SERVER,
        COINIT_MULTITHREADED,
    };

    const STGM_READ_MODE: u32 = 0;

    fn ensure_com_init() {
        unsafe {
            let _ = CoInitializeEx(None, COINIT_MULTITHREADED);
        }
    }

    fn to_wide(s: &str) -> Vec<u16> {
        std::ffi::OsStr::new(s).encode_wide().chain(std::iter::once(0)).collect()
    }

    unsafe fn pwstr_to_string_and_free(ptr: PWSTR) -> String {
        if ptr.is_null() {
            return String::new();
        }
        let s = ptr.to_string().unwrap_or_default();
        CoTaskMemFree(Some(ptr.0 as *const _));
        s
    }

    fn open_wpd_device(pnp_id: &str) -> Result<IPortableDevice, String> {
        ensure_com_init();
        unsafe {
            let dev: IPortableDevice = CoCreateInstance(&PortableDevice, None, CLSCTX_INPROC_SERVER)
                .map_err(|e| format!("CoCreateInstance PortableDevice: {e}"))?;
            let client_info: IPortableDeviceValues =
                CoCreateInstance(&PortableDeviceValues, None, CLSCTX_INPROC_SERVER)
                    .map_err(|e| format!("CoCreateInstance ClientInfo: {e}"))?;
            let _ = client_info.SetStringValue(&WPD_CLIENT_NAME, windows::core::w!("FOTOSK"));
            let _ = client_info.SetUnsignedIntegerValue(&WPD_CLIENT_MAJOR_VERSION, 1);
            let _ = client_info.SetUnsignedIntegerValue(&WPD_CLIENT_MINOR_VERSION, 0);
            let _ = client_info.SetUnsignedIntegerValue(&WPD_CLIENT_REVISION, 0);
            let wid = to_wide(pnp_id);
            dev.Open(PCWSTR(wid.as_ptr()), &client_info)
                .map_err(|e| format!("WPD Open failed (unlock phone and tap Trust): {e}"))?;
            Ok(dev)
        }
    }

    pub fn list_wpd_devices() -> Vec<ConnectedDeviceInfo> {
        ensure_com_init();
        let mut out = Vec::new();
        unsafe {
            let Ok(mgr): windows::core::Result<IPortableDeviceManager> =
                CoCreateInstance(&PortableDeviceManager, None, CLSCTX_INPROC_SERVER)
            else {
                return out;
            };
            let _ = mgr.RefreshDeviceList();
            let mut count = 0u32;
            if mgr.GetDevices(std::ptr::null_mut(), &mut count).is_err() || count == 0 {
                return out;
            }
            let mut ids = vec![PWSTR::null(); count as usize];
            if mgr.GetDevices(ids.as_mut_ptr(), &mut count).is_err() {
                return out;
            }
            for raw_id in ids.into_iter().take(count as usize) {
                let pnp_id = pwstr_to_string_and_free(raw_id);
                if pnp_id.is_empty() {
                    continue;
                }
                let wpnp = to_wide(&pnp_id);
                let mut name_len = 0u32;
                let _ = mgr.GetDeviceFriendlyName(PCWSTR(wpnp.as_ptr()), PWSTR::null(), &mut name_len);
                let friendly = if name_len > 0 {
                    let mut buf = vec![0u16; name_len as usize];
                    if mgr
                        .GetDeviceFriendlyName(PCWSTR(wpnp.as_ptr()), PWSTR(buf.as_mut_ptr()), &mut name_len)
                        .is_ok()
                    {
                        let end = buf.iter().position(|&c| c == 0).unwrap_or(buf.len());
                        String::from_utf16_lossy(&buf[..end])
                    } else {
                        "Portable Device".to_string()
                    }
                } else {
                    "Portable Device".to_string()
                };

                let restricted = match open_wpd_device(&pnp_id) {
                    Ok(dev) => match dev.Content().and_then(|c| c.EnumObjects(0, WPD_DEVICE_OBJECT_ID, None)) {
                        Ok(en) => {
                            let mut one = [PWSTR::null(); 1];
                            let mut fetched = 0u32;
                            let hr = en.Next(&mut one, &mut fetched);
                            for p in one {
                                let _ = pwstr_to_string_and_free(p);
                            }
                            hr.is_err() || fetched == 0
                        }
                        Err(_) => true,
                    },
                    Err(_) => true,
                };

                let is_apple = friendly.to_ascii_lowercase().contains("iphone")
                    || friendly.to_ascii_lowercase().contains("ipad")
                    || friendly.to_ascii_lowercase().contains("apple");
                out.push(ConnectedDeviceInfo {
                    device_id: format!("wpd::{pnp_id}"),
                    name: if friendly.trim().is_empty() { "Connected Device".to_string() } else { friendly },
                    kind: if is_apple { "ios_usb".to_string() } else { "mounted_volume".to_string() },
                    transport: "wpd-mtp".to_string(),
                    requires_unlock: restricted,
                    is_restricted: restricted,
                    item_count: None,
                    mount_path: None,
                    hint: if restricted {
                        Some("Unlock your phone and tap Trust / Allow file transfer".to_string())
                    } else {
                        None
                    },
                });
            }
        }
        out
    }

    unsafe fn enum_children(content: &IPortableDeviceContent, parent_id: PCWSTR) -> Vec<String> {
        let mut children = Vec::new();
        let Ok(enumerator): windows::core::Result<IEnumPortableDeviceObjectIDs> =
            content.EnumObjects(0, parent_id, None)
        else {
            return children;
        };
        loop {
            let mut batch = [PWSTR::null(); 32];
            let mut fetched = 0u32;
            let hr = enumerator.Next(&mut batch, &mut fetched);
            for p in batch.into_iter().take(fetched as usize) {
                let s = pwstr_to_string_and_free(p);
                if !s.is_empty() {
                    children.push(s);
                }
            }
            if hr != S_OK || fetched == 0 {
                break;
            }
        }
        children
    }

    unsafe fn read_object_meta(
        props: &IPortableDeviceProperties,
        keys: &IPortableDeviceKeyCollection,
        obj_id: &str,
    ) -> Option<(String, GUID, u64)> {
        let wobj = to_wide(obj_id);
        let vals = props.GetValues(PCWSTR(wobj.as_ptr()), keys).ok()?;
        let orig = vals.GetStringValue(&WPD_OBJECT_ORIGINAL_FILE_NAME).ok().map(|p| pwstr_to_string_and_free(p));
        let name = orig.filter(|s| !s.is_empty()).unwrap_or_else(|| {
            vals.GetStringValue(&WPD_OBJECT_NAME)
                .ok()
                .map(|p| pwstr_to_string_and_free(p))
                .unwrap_or_default()
        });
        let ctype = vals.GetGuidValue(&WPD_OBJECT_CONTENT_TYPE).unwrap_or(GUID::zeroed());
        let size = vals.GetUnsignedLargeIntegerValue(&WPD_OBJECT_SIZE).unwrap_or(0);
        Some((name, ctype, size))
    }

    fn walk_wpd_recursive(
        content: &IPortableDeviceContent,
        props: &IPortableDeviceProperties,
        keys: &IPortableDeviceKeyCollection,
        device_id: &str,
        parent_id: PCWSTR,
        prefix: &str,
        depth: u32,
        out: &mut Vec<Value>,
    ) {
        if depth > 6 {
            return;
        }
        let ids = unsafe { enum_children(content, parent_id) };
        for oid in ids {
            let Some((name, ctype, size)) = (unsafe { read_object_meta(props, keys, &oid) }) else {
                continue;
            };
            if name.is_empty() || name.starts_with('.') {
                continue;
            }
            let rel = if prefix.is_empty() { name.clone() } else { format!("{prefix}/{name}") };
            let is_container = ctype == WPD_CONTENT_TYPE_FOLDER || ctype == WPD_CONTENT_TYPE_FUNCTIONAL_OBJECT;
            if is_container {
                if depth == 1 && !is_camera_or_phone_root(&name) {
                    continue;
                }
                let woid = to_wide(&oid);
                walk_wpd_recursive(content, props, keys, device_id, PCWSTR(woid.as_ptr()), &rel, depth + 1, out);
            } else if let Some(cat) = categorize_filename(&name, &rel) {
                out.push(json!({
                    "itemId": oid,
                    "deviceId": device_id,
                    "filename": name,
                    "relPath": rel,
                    "uti": Path::new(&name).extension().and_then(|e| e.to_str()).unwrap_or(""),
                    "category": cat,
                    "byteSize": size,
                    "creationDateIso": Value::Null,
                }));
            }
        }
    }

    pub fn scan_wpd_media(device_id: &str, pnp_id: &str) -> Result<Vec<Value>, String> {
        let dev = open_wpd_device(pnp_id)?;
        unsafe {
            let content = dev.Content().map_err(|e| format!("WPD Content: {e}"))?;
            let props = content.Properties().map_err(|e| format!("WPD Properties: {e}"))?;
            let keys: IPortableDeviceKeyCollection =
                CoCreateInstance(&PortableDeviceKeyCollection, None, CLSCTX_INPROC_SERVER)
                    .map_err(|e| format!("KeyCollection: {e}"))?;
            let _ = keys.Add(&WPD_OBJECT_NAME);
            let _ = keys.Add(&WPD_OBJECT_ORIGINAL_FILE_NAME);
            let _ = keys.Add(&WPD_OBJECT_CONTENT_TYPE);
            let _ = keys.Add(&WPD_OBJECT_SIZE);

            let mut out = Vec::new();
            walk_wpd_recursive(&content, &props, &keys, device_id, WPD_DEVICE_OBJECT_ID, "", 0, &mut out);
            Ok(out)
        }
    }

    pub fn download_wpd_item(
        pnp_id: &str,
        object_id: &str,
        dest_dir: &str,
        dest_filename: &str,
    ) -> Result<(String, u64), String> {
        let dev = open_wpd_device(pnp_id)?;
        fs::create_dir_all(dest_dir).map_err(|e| e.to_string())?;
        let final_path = Path::new(dest_dir).join(dest_filename);
        let tmp_path = final_path.with_extension(format!("{}.wpd.part", std::process::id()));

        unsafe {
            let content = dev.Content().map_err(|e| format!("WPD Content: {e}"))?;
            let res = content.Transfer().map_err(|e| format!("WPD Transfer: {e}"))?;
            let woid = to_wide(object_id);
            let mut opt_buf = 256 * 1024u32;
            let mut stream_opt: Option<IStream> = None;
            res.GetStream(
                PCWSTR(woid.as_ptr()),
                &WPD_RESOURCE_DEFAULT,
                STGM_READ_MODE,
                &mut opt_buf,
                &mut stream_opt,
            )
            .map_err(|e| format!("WPD GetStream failed: {e}"))?;
            let stream = stream_opt.ok_or_else(|| "WPD returned empty stream".to_string())?;

            let buf_cap = (opt_buf as usize).clamp(64 * 1024, 1024 * 1024);
            let mut buf = vec![0u8; buf_cap];
            let file = File::create(&tmp_path).map_err(|e| format!("create tmp failed: {e}"))?;
            let mut writer = BufWriter::new(file);
            let mut total = 0u64;

            loop {
                let mut read = 0u32;
                let hr = stream.Read(buf.as_mut_ptr() as *mut _, buf.len() as u32, Some(&mut read));
                if hr.is_err() {
                    let _ = fs::remove_file(&tmp_path);
                    return Err(format!("WPD stream read error: {hr:?}"));
                }
                if read == 0 {
                    break;
                }
                writer.write_all(&buf[..read as usize]).map_err(|e| {
                    let _ = fs::remove_file(&tmp_path);
                    format!("write error: {e}")
                })?;
                total += read as u64;
            }
            writer.flush().map_err(|e| {
                let _ = fs::remove_file(&tmp_path);
                format!("flush error: {e}")
            })?;
            drop(writer);
            fs::rename(&tmp_path, &final_path).map_err(|e| {
                let _ = fs::remove_file(&tmp_path);
                format!("rename failed: {e}")
            })?;
            Ok((final_path.to_string_lossy().to_string(), total))
        }
    }
}

fn collect_all_devices() -> Vec<ConnectedDeviceInfo> {
    #[allow(unused_mut)]
    let mut devs = collect_dcim_volume_devices();
    #[cfg(target_os = "windows")]
    {
        devs.extend(wpd_win::list_wpd_devices());
    }
    devs
}

pub fn list_connected_devices() -> Value {
    let devs = collect_all_devices();
    json!({ "devices": devs })
}

pub fn scan_device_media(device_id: &str) -> Result<Value, String> {
    if let Some(mount) = device_id.strip_prefix("vol::") {
        let items = scan_dcim_volume_media(device_id, mount);
        return Ok(json!({ "items": items }));
    }
    #[cfg(target_os = "windows")]
    if let Some(pnp_id) = device_id.strip_prefix("wpd::") {
        let items = wpd_win::scan_wpd_media(device_id, pnp_id)?;
        return Ok(json!({ "items": items }));
    }
    Err(format!("Device not connected or unsupported id: {device_id}"))
}

pub fn download_device_item(
    device_id: &str,
    item_id: &str,
    dest_dir: &str,
    dest_filename: &str,
) -> Result<Value, String> {
    if device_id.starts_with("vol::") {
        let dst_path = Path::new(dest_dir).join(dest_filename);
        let dst_str = dst_path.to_string_lossy().to_string();
        let res = fotosk_core::copy_and_verify_sha256(item_id, &dst_str)?;
        return Ok(json!({
            "savedPath": dst_str,
            "bytesWritten": res.bytes,
        }));
    }
    #[cfg(target_os = "windows")]
    if let Some(pnp_id) = device_id.strip_prefix("wpd::") {
        let (saved, bytes) = wpd_win::download_wpd_item(pnp_id, item_id, dest_dir, dest_filename)?;
        return Ok(json!({
            "savedPath": saved,
            "bytesWritten": bytes,
        }));
    }
    Err(format!("Device not found: {device_id}"))
}

pub fn start_watching(emit: Arc<dyn Fn(Value) + Send + Sync>) -> Value {
    std::thread::spawn(move || {
        let mut last_ids: HashMap<String, ConnectedDeviceInfo> = collect_all_devices()
            .into_iter()
            .map(|d| (d.device_id.clone(), d))
            .collect();

        loop {
            std::thread::sleep(Duration::from_secs(3));
            let current: HashMap<String, ConnectedDeviceInfo> = collect_all_devices()
                .into_iter()
                .map(|d| (d.device_id.clone(), d))
                .collect();

            let cur_keys: HashSet<&String> = current.keys().collect();
            for (did, old) in &last_ids {
                if !cur_keys.contains(did) {
                    emit(json!({
                        "event": "device",
                        "data": {
                            "type": "disconnected",
                            "deviceId": old.device_id,
                            "name": old.name,
                            "requiresUnlock": false,
                        }
                    }));
                }
            }
            for (did, cur) in &current {
                if !last_ids.contains_key(did) {
                    emit(json!({
                        "event": "device",
                        "data": {
                            "type": "connected",
                            "deviceId": cur.device_id,
                            "name": cur.name,
                            "requiresUnlock": cur.requires_unlock,
                        }
                    }));
                }
            }
            last_ids = current;
        }
    });
    json!({ "watching": true })
}
