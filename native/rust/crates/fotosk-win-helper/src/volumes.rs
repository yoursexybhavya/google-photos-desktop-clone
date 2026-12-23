use serde::Serialize;
use serde_json::{json, Value};
use std::collections::HashMap;
use std::path::Path;
use std::sync::Arc;
use std::time::Duration;

#[derive(Debug, Clone, Serialize)]
#[serde(rename_all = "camelCase")]
pub struct VolumeMetadata {
    pub volume_id: String,
    pub display_name: String,
    pub fs_type: String,
    pub is_external: bool,
    pub is_read_only: bool,
    pub mount_path: String,
    pub total_bytes: Option<i64>,
    pub free_bytes: Option<i64>,
    pub volume_u_r_l_path: String,
    pub relative_root_path: String,
}

impl VolumeMetadata {
    pub fn to_value(&self) -> Value {
        json!({
            "volumeId": self.volume_id,
            "displayName": self.display_name,
            "fsType": self.fs_type,
            "isExternal": self.is_external,
            "isReadOnly": self.is_read_only,
            "mountPath": self.mount_path,
            "totalBytes": self.total_bytes,
            "freeBytes": self.free_bytes,
            "volumeURLPath": self.volume_u_r_l_path,
            "relativeRootPath": self.relative_root_path,
        })
    }
}

/// Extracts uppercase UUID from `\\?\Volume{GUID}\` or trims slashes cleanly.
pub fn normalize_win_guid(raw: &str) -> String {
    if let (Some(start), Some(end)) = (raw.find('{'), raw.find('}')) {
        if end > start + 1 {
            return raw[start + 1..end].to_ascii_uppercase();
        }
    }
    raw.trim_matches(['\\', '/']).to_string()
}

/// Computes forward-slash relative path inside `mount_path` (case-insensitive for Windows drive letters).
pub fn compute_relative_root(mount_path: &str, target_path: &str) -> String {
    let norm_mount = mount_path.replace('\\', "/");
    let clean_mount = norm_mount.trim_end_matches('/');
    let norm_target = target_path.replace('\\', "/");
    let clean_target = norm_target.trim_end_matches('/');

    if clean_mount.is_empty() {
        return clean_target.trim_start_matches('/').to_string();
    }
    if clean_target.eq_ignore_ascii_case(clean_mount) {
        return String::new();
    }
    let mount_prefix = format!("{clean_mount}/");
    if clean_target.len() > mount_prefix.len()
        && clean_target[..mount_prefix.len()].eq_ignore_ascii_case(&mount_prefix)
    {
        return clean_target[mount_prefix.len()..].to_string();
    }
    clean_target.trim_start_matches('/').to_string()
}

#[cfg(target_os = "windows")]
mod win_impl {
    use super::*;
    use std::os::windows::ffi::OsStrExt;
    use windows::core::PCWSTR;
    use windows::Win32::Foundation::CloseHandle;
    use windows::Win32::Storage::FileSystem::{
        BusTypeMmc, BusTypeSd, BusTypeUsb, CreateFileW, GetDiskFreeSpaceExW, GetDriveTypeW,
        GetLogicalDriveStringsW, GetVolumeInformationW, GetVolumeNameForVolumeMountPointW,
        FILE_SHARE_READ, FILE_SHARE_WRITE, OPEN_EXISTING,
    };
    use windows::Win32::System::IO::DeviceIoControl;
    use windows::Win32::System::Ioctl::{
        PropertyStandardQuery, StorageDeviceProperty, IOCTL_STORAGE_QUERY_PROPERTY,
        STORAGE_DEVICE_DESCRIPTOR, STORAGE_PROPERTY_QUERY,
    };

    const DRIVE_REMOVABLE: u32 = 2;
    const DRIVE_FIXED: u32 = 3;
    const FILE_READ_ONLY_VOLUME_FLAG: u32 = 0x0008_0000;

    fn to_wide(s: &str) -> Vec<u16> {
        std::ffi::OsStr::new(s).encode_wide().chain(std::iter::once(0)).collect()
    }

    fn from_wide_z(buf: &[u16]) -> String {
        let len = buf.iter().position(|&c| c == 0).unwrap_or(buf.len());
        String::from_utf16_lossy(&buf[..len])
    }

    fn norm_drive_root(raw: &str) -> String {
        let bytes = raw.as_bytes();
        if bytes.len() >= 2 && bytes[1] == b':' {
            format!("{}:\\", (bytes[0] as char).to_ascii_uppercase())
        } else if raw.ends_with('\\') {
            raw.to_string()
        } else {
            format!("{raw}\\")
        }
    }

    fn is_usb_storage_bus(drive_root: &str) -> bool {
        let letter = match drive_root.chars().next() {
            Some(c) if c.is_ascii_alphabetic() => c.to_ascii_uppercase(),
            _ => return false,
        };
        let dev_path = format!(r"\\.\{letter}:");
        let wdev = to_wide(&dev_path);
        unsafe {
            let Ok(handle) = CreateFileW(
                PCWSTR(wdev.as_ptr()),
                0,
                FILE_SHARE_READ | FILE_SHARE_WRITE,
                None,
                OPEN_EXISTING,
                Default::default(),
                None,
            ) else {
                return false;
            };
            if handle.is_invalid() {
                return false;
            }
            let query = STORAGE_PROPERTY_QUERY {
                PropertyId: StorageDeviceProperty,
                QueryType: PropertyStandardQuery,
                AdditionalParameters: [0],
            };
            let mut out_buf = vec![0u8; 512];
            let mut returned = 0u32;
            let ok = DeviceIoControl(
                handle,
                IOCTL_STORAGE_QUERY_PROPERTY,
                Some(&query as *const _ as *const _),
                std::mem::size_of::<STORAGE_PROPERTY_QUERY>() as u32,
                Some(out_buf.as_mut_ptr() as *mut _),
                out_buf.len() as u32,
                Some(&mut returned),
                None,
            )
            .is_ok();
            let _ = CloseHandle(handle);
            if !ok || (returned as usize) < std::mem::size_of::<STORAGE_DEVICE_DESCRIPTOR>() {
                return false;
            }
            let desc = &*(out_buf.as_ptr() as *const STORAGE_DEVICE_DESCRIPTOR);
            desc.BusType == BusTypeUsb || desc.BusType == BusTypeSd || desc.BusType == BusTypeMmc
        }
    }

    pub fn inspect_drive(root: &str, target_path: &str) -> Option<VolumeMetadata> {
        let norm_root = norm_drive_root(root);
        let wroot = to_wide(&norm_root);
        let dtype = unsafe { GetDriveTypeW(PCWSTR(wroot.as_ptr())) };
        if dtype != DRIVE_REMOVABLE && dtype != DRIVE_FIXED {
            return None;
        }

        let mut vol_name_buf = [0u16; 261];
        let mut fs_name_buf = [0u16; 261];
        let mut serial = 0u32;
        let mut max_comp = 0u32;
        let mut flags = 0u32;
        let info_ok = unsafe {
            GetVolumeInformationW(
                PCWSTR(wroot.as_ptr()),
                Some(&mut vol_name_buf),
                Some(&mut serial),
                Some(&mut max_comp),
                Some(&mut flags),
                Some(&mut fs_name_buf),
            )
            .is_ok()
        };
        if !info_ok {
            return None;
        }

        let raw_label = from_wide_z(&vol_name_buf).trim().to_string();
        let display_name = if raw_label.is_empty() {
            norm_root.trim_end_matches('\\').to_string()
        } else {
            raw_label
        };
        let raw_fs = from_wide_z(&fs_name_buf).trim().to_ascii_lowercase();
        let fs_type = if raw_fs.is_empty() { "ntfs".to_string() } else { raw_fs };
        let is_read_only = (flags & FILE_READ_ONLY_VOLUME_FLAG) != 0;

        let mut guid_buf = [0u16; 128];
        let guid_ok = unsafe {
            GetVolumeNameForVolumeMountPointW(PCWSTR(wroot.as_ptr()), &mut guid_buf).is_ok()
        };
        let volume_id = if guid_ok {
            let g = normalize_win_guid(&from_wide_z(&guid_buf));
            if g.is_empty() { format!("winserial::{serial:08X}") } else { g }
        } else if serial != 0 {
            format!("winserial::{serial:08X}")
        } else {
            format!("path:{norm_root}")
        };

        let mut avail = 0u64;
        let mut total = 0u64;
        let mut free = 0u64;
        let (total_bytes, free_bytes) = unsafe {
            if GetDiskFreeSpaceExW(
                PCWSTR(wroot.as_ptr()),
                Some(&mut avail),
                Some(&mut total),
                Some(&mut free),
            )
            .is_ok()
            {
                (Some(total as i64), Some(avail as i64))
            } else {
                (None, None)
            }
        };

        let is_external = dtype == DRIVE_REMOVABLE || is_usb_storage_bus(&norm_root);
        let rel = if target_path.is_empty() {
            String::new()
        } else {
            compute_relative_root(&norm_root, target_path)
        };

        Some(VolumeMetadata {
            volume_id,
            display_name,
            fs_type,
            is_external,
            is_read_only,
            mount_path: norm_root.clone(),
            total_bytes,
            free_bytes,
            volume_u_r_l_path: norm_root,
            relative_root_path: rel,
        })
    }

    pub fn list_volumes_vec() -> Vec<VolumeMetadata> {
        let mut needed = unsafe { GetLogicalDriveStringsW(None) };
        if needed == 0 {
            return Vec::new();
        }
        let mut buf = vec![0u16; (needed as usize) + 2];
        needed = unsafe { GetLogicalDriveStringsW(Some(&mut buf)) };
        if needed == 0 {
            return Vec::new();
        }

        let mut out = Vec::new();
        let mut idx = 0usize;
        while idx < needed as usize {
            let end = buf[idx..].iter().position(|&c| c == 0).unwrap_or(0);
            if end == 0 {
                break;
            }
            let root = String::from_utf16_lossy(&buf[idx..idx + end]);
            if let Some(meta) = inspect_drive(&root, "") {
                out.push(meta);
            }
            idx += end + 1;
        }
        out
    }

    pub fn resolve_volume(path: &str) -> Result<VolumeMetadata, String> {
        if path.trim().is_empty() {
            return Err("Empty path".to_string());
        }
        let abs = std::fs::canonicalize(path)
            .unwrap_or_else(|_| Path::new(path).to_path_buf());
        let abs_str = abs.to_string_lossy().trim_start_matches(r"\\?\").to_string();
        let drive_root = if abs_str.len() >= 2 && abs_str.as_bytes()[1] == b':' {
            norm_drive_root(&abs_str[..2])
        } else {
            return Err("Could not determine Windows drive root".to_string());
        };
        inspect_drive(&drive_root, &abs_str)
            .ok_or_else(|| format!("Volume unavailable at {drive_root}"))
    }
}

#[cfg(not(target_os = "windows"))]
mod host_impl {
    use super::*;

    pub fn list_volumes_vec() -> Vec<VolumeMetadata> {
        Vec::new()
    }

    pub fn resolve_volume(path: &str) -> Result<VolumeMetadata, String> {
        let p = Path::new(path);
        if !p.exists() {
            return Err(format!("Path does not exist: {path}"));
        }
        Ok(VolumeMetadata {
            volume_id: "host::/".to_string(),
            display_name: "Host".to_string(),
            fs_type: "host".to_string(),
            is_external: false,
            is_read_only: false,
            mount_path: "/".to_string(),
            total_bytes: None,
            free_bytes: None,
            volume_u_r_l_path: "/".to_string(),
            relative_root_path: compute_relative_root("/", path),
        })
    }
}

pub fn list_volumes_vec() -> Vec<VolumeMetadata> {
    #[cfg(target_os = "windows")]
    {
        win_impl::list_volumes_vec()
    }
    #[cfg(not(target_os = "windows"))]
    {
        host_impl::list_volumes_vec()
    }
}

pub fn resolve_volume(path: &str) -> Result<Value, String> {
    #[cfg(target_os = "windows")]
    {
        win_impl::resolve_volume(path).map(|m| m.to_value())
    }
    #[cfg(not(target_os = "windows"))]
    {
        host_impl::resolve_volume(path).map(|m| m.to_value())
    }
}

pub fn list_volumes() -> Value {
    let vals: Vec<Value> = list_volumes_vec().into_iter().map(|v| v.to_value()).collect();
    Value::Array(vals)
}

pub fn start_watching(emit: Arc<dyn Fn(Value) + Send + Sync>) -> Value {
    std::thread::spawn(move || {
        let mut last: HashMap<String, VolumeMetadata> = list_volumes_vec()
            .into_iter()
            .filter(|v| v.is_external)
            .map(|v| (v.volume_id.clone(), v))
            .collect();

        loop {
            std::thread::sleep(Duration::from_secs(2));
            let current: HashMap<String, VolumeMetadata> = list_volumes_vec()
                .into_iter()
                .filter(|v| v.is_external)
                .map(|v| (v.volume_id.clone(), v))
                .collect();

            for (vid, old) in &last {
                if !current.contains_key(vid) {
                    emit(json!({
                        "event": "volume",
                        "data": {
                            "type": "unmounted",
                            "volumeId": old.volume_id,
                            "mountPath": old.mount_path,
                            "displayName": old.display_name,
                        }
                    }));
                }
            }
            for (vid, cur) in &current {
                let changed = match last.get(vid) {
                    None => true,
                    Some(prev) => prev.mount_path != cur.mount_path || prev.is_read_only != cur.is_read_only,
                };
                if changed {
                    let mut payload = cur.to_value();
                    if let Some(obj) = payload.as_object_mut() {
                        obj.insert("type".to_string(), json!("mounted"));
                    }
                    emit(json!({ "event": "volume", "data": payload }));
                }
            }
            last = current;
        }
    });
    json!({ "watching": true })
}
