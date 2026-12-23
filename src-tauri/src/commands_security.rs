use crate::db::{open_library_db, open_readonly_library_db, AppState};
use crate::models::HiddenLockStatus;
use chrono::Utc;
use rusqlite::{params, Connection};
use serde::{Deserialize, Serialize};
use serde_json::json;
use sha2::{Digest, Sha256};
use tauri::State;

const HIDDEN_AUTH_PREF_KEY: &str = "hidden_vault_auth";
const PBKDF2_ITERS: u32 = 100_000;

#[derive(Debug, Clone, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct HiddenVaultAuthRecord {
    pub has_passcode: bool,
    pub salt_hex: String,
    pub hash_hex: String,
    pub auto_lock_on_leave: bool,
}

impl Default for HiddenVaultAuthRecord {
    fn default() -> Self {
        Self {
            has_passcode: false,
            salt_hex: String::new(),
            hash_hex: String::new(),
            auto_lock_on_leave: true,
        }
    }
}

fn hmac_sha256(key: &[u8], data: &[u8]) -> [u8; 32] {
    let mut k_block = [0u8; 64];
    if key.len() > 64 {
        let h = Sha256::digest(key);
        k_block[..32].copy_from_slice(&h);
    } else {
        k_block[..key.len()].copy_from_slice(key);
    }
    let mut ipad = [0x36u8; 64];
    let mut opad = [0x5cu8; 64];
    for i in 0..64 {
        ipad[i] ^= k_block[i];
        opad[i] ^= k_block[i];
    }
    let mut inner = Sha256::new();
    inner.update(ipad);
    inner.update(data);
    let inner_digest = inner.finalize();

    let mut outer = Sha256::new();
    outer.update(opad);
    outer.update(inner_digest);
    let out = outer.finalize();
    let mut res = [0u8; 32];
    res.copy_from_slice(&out);
    res
}

pub fn pbkdf2_hmac_sha256_hex(passcode: &str, salt_hex: &str, iters: u32) -> String {
    let mut msg = Vec::with_capacity(salt_hex.len() + 4);
    msg.extend_from_slice(salt_hex.as_bytes());
    msg.extend_from_slice(&1u32.to_be_bytes());
    let mut u = hmac_sha256(passcode.as_bytes(), &msg);
    let mut t = u;
    for _ in 1..iters.max(1) {
        u = hmac_sha256(passcode.as_bytes(), &u);
        for (ti, ui) in t.iter_mut().zip(u.iter()) {
            *ti ^= *ui;
        }
    }
    t.iter().map(|b| format!("{b:02x}")).collect()
}

fn constant_time_eq_hex(a: &str, b: &str) -> bool {
    let ab = a.as_bytes();
    let bb = b.as_bytes();
    if ab.len() != bb.len() || ab.is_empty() {
        return false;
    }
    let mut diff = 0u8;
    for (x, y) in ab.iter().zip(bb.iter()) {
        diff |= x ^ y;
    }
    diff == 0
}

pub fn load_vault_auth(conn: &Connection) -> HiddenVaultAuthRecord {
    conn.query_row(
        "SELECT value_json FROM app_preferences WHERE pref_key = ?1",
        [HIDDEN_AUTH_PREF_KEY],
        |r| r.get::<_, String>(0),
    )
    .ok()
    .and_then(|s| serde_json::from_str(&s).ok())
    .unwrap_or_default()
}

pub fn save_vault_auth(conn: &Connection, rec: &HiddenVaultAuthRecord) -> Result<(), String> {
    let json_s = serde_json::to_string(rec).map_err(|e| e.to_string())?;
    let now = Utc::now().timestamp_millis();
    conn.execute(
        "INSERT OR REPLACE INTO app_preferences (pref_key, value_json, updated_at) VALUES (?1, ?2, ?3)",
        params![HIDDEN_AUTH_PREF_KEY, json_s, now],
    )
    .map_err(|e| e.to_string())?;
    Ok(())
}

pub fn set_passcode_conn(
    conn: &Connection,
    current_passcode: Option<&str>,
    new_passcode: &str,
    auto_lock_on_leave: Option<bool>,
) -> Result<HiddenVaultAuthRecord, String> {
    let trimmed = new_passcode.trim();
    if trimmed.len() < 4 || trimmed.len() > 64 {
        return Err("Passcode must be between 4 and 64 characters".to_string());
    }
    let cur = load_vault_auth(conn);
    if cur.has_passcode {
        let provided = current_passcode.unwrap_or("").trim();
        let expected = pbkdf2_hmac_sha256_hex(provided, &cur.salt_hex, PBKDF2_ITERS);
        if !constant_time_eq_hex(&expected, &cur.hash_hex) {
            return Err("Current passcode is incorrect".to_string());
        }
    }
    let salt_hex = uuid::Uuid::new_v4().simple().to_string();
    let hash_hex = pbkdf2_hmac_sha256_hex(trimmed, &salt_hex, PBKDF2_ITERS);
    let updated = HiddenVaultAuthRecord {
        has_passcode: true,
        salt_hex,
        hash_hex,
        auto_lock_on_leave: auto_lock_on_leave.unwrap_or(cur.auto_lock_on_leave),
    };
    save_vault_auth(conn, &updated)?;
    Ok(updated)
}

pub fn verify_passcode_conn(conn: &Connection, passcode: &str) -> Result<bool, String> {
    let rec = load_vault_auth(conn);
    if !rec.has_passcode {
        return Err("No FOTOSK passcode has been configured yet".to_string());
    }
    let cand = pbkdf2_hmac_sha256_hex(passcode.trim(), &rec.salt_hex, PBKDF2_ITERS);
    Ok(constant_time_eq_hex(&cand, &rec.hash_hex))
}

pub fn remove_passcode_conn(conn: &Connection, current_passcode: Option<&str>, session_unlocked: bool) -> Result<HiddenVaultAuthRecord, String> {
    let mut rec = load_vault_auth(conn);
    if rec.has_passcode && !session_unlocked {
        let provided = current_passcode.unwrap_or("").trim();
        let cand = pbkdf2_hmac_sha256_hex(provided, &rec.salt_hex, PBKDF2_ITERS);
        if !constant_time_eq_hex(&cand, &rec.hash_hex) {
            return Err("Passcode verification required to remove passcode".to_string());
        }
    }
    rec.has_passcode = false;
    rec.salt_hex.clear();
    rec.hash_hex.clear();
    save_vault_auth(conn, &rec)?;
    Ok(rec)
}

async fn build_lock_status(state: &AppState) -> HiddenLockStatus {
    let rec = open_readonly_library_db(&state.app_support_dir)
        .map(|c| load_vault_auth(&c))
        .unwrap_or_default();
    let bio = state
        .helper
        .call("biometric_status", json!({}))
        .await
        .unwrap_or_else(|_| json!({}));
    let bio_avail = bio
        .get("biometricsAvailable")
        .and_then(|v| v.as_bool())
        .unwrap_or(false);
    let sys_avail = bio
        .get("available")
        .and_then(|v| v.as_bool())
        .unwrap_or(false);
    let default_label = if cfg!(target_os = "macos") {
        "Touch ID / Mac Password"
    } else if cfg!(target_os = "windows") {
        "Windows Hello"
    } else {
        "System Auth"
    };
    let label = bio
        .get("label")
        .and_then(|v| v.as_str())
        .filter(|s| !s.is_empty())
        .unwrap_or(default_label)
        .to_string();

    HiddenLockStatus {
        locked: !state.is_hidden_unlocked(),
        has_passcode: rec.has_passcode,
        biometrics_available: bio_avail,
        system_auth_available: sys_avail,
        auth_label: label,
        auto_lock_on_leave: rec.auto_lock_on_leave,
    }
}

#[tauri::command]
pub async fn security_hidden_status(state: State<'_, AppState>) -> Result<HiddenLockStatus, String> {
    Ok(build_lock_status(&state).await)
}

#[tauri::command]
pub async fn security_unlock_biometrics(state: State<'_, AppState>) -> Result<HiddenLockStatus, String> {
    let res = state
        .helper
        .call(
            "authenticate_biometrics",
            json!({ "reason": "Unlock Hidden & Archive in FOTOSK" }),
        )
        .await?;
    if !res.get("verified").and_then(|v| v.as_bool()).unwrap_or(false) {
        return Err("Biometric verification was not completed".to_string());
    }
    if let Ok(mut g) = state.hidden_unlocked.lock() {
        *g = true;
    }
    Ok(build_lock_status(&state).await)
}

#[tauri::command]
pub async fn security_unlock_passcode(state: State<'_, AppState>, passcode: String) -> Result<HiddenLockStatus, String> {
    let app_support = state.app_support_dir.clone();
    let ok = tokio::task::spawn_blocking(move || {
        let conn = open_readonly_library_db(&app_support).map_err(|e| e.to_string())?;
        verify_passcode_conn(&conn, &passcode)
    })
    .await
    .map_err(|e| e.to_string())??;

    if !ok {
        return Err("Incorrect passcode".to_string());
    }
    if let Ok(mut g) = state.hidden_unlocked.lock() {
        *g = true;
    }
    Ok(build_lock_status(&state).await)
}

#[tauri::command]
pub async fn security_set_passcode(
    state: State<'_, AppState>,
    current_passcode: Option<String>,
    new_passcode: String,
    auto_lock_on_leave: Option<bool>,
) -> Result<HiddenLockStatus, String> {
    let app_support = state.app_support_dir.clone();
    tokio::task::spawn_blocking(move || {
        let conn = open_library_db(&app_support).map_err(|e| e.to_string())?;
        set_passcode_conn(&conn, current_passcode.as_deref(), &new_passcode, auto_lock_on_leave)
    })
    .await
    .map_err(|e| e.to_string())??;

    if let Ok(mut g) = state.hidden_unlocked.lock() {
        *g = true;
    }
    Ok(build_lock_status(&state).await)
}

#[tauri::command]
pub async fn security_remove_passcode(
    state: State<'_, AppState>,
    current_passcode: Option<String>,
) -> Result<HiddenLockStatus, String> {
    let app_support = state.app_support_dir.clone();
    let unlocked = state.is_hidden_unlocked();
    tokio::task::spawn_blocking(move || {
        let conn = open_library_db(&app_support).map_err(|e| e.to_string())?;
        remove_passcode_conn(&conn, current_passcode.as_deref(), unlocked)
    })
    .await
    .map_err(|e| e.to_string())??;
    Ok(build_lock_status(&state).await)
}

#[tauri::command]
pub async fn security_lock_hidden(state: State<'_, AppState>) -> Result<HiddenLockStatus, String> {
    if let Ok(mut g) = state.hidden_unlocked.lock() {
        *g = false;
    }
    Ok(build_lock_status(&state).await)
}

#[cfg(test)]
mod tests {
    use super::*;
    use crate::db::open_library_db;

    #[test]
    fn passcode_set_verify_change_and_remove_roundtrip() {
        let dir = std::env::temp_dir().join(format!("fotosk_sec_test_{}", std::process::id()));
        let _ = std::fs::remove_dir_all(&dir);
        let conn = open_library_db(&dir).unwrap();

        set_passcode_conn(&conn, None, "2580", Some(true)).unwrap();
        assert!(verify_passcode_conn(&conn, "2580").unwrap());
        assert!(!verify_passcode_conn(&conn, "0000").unwrap());
        assert!(set_passcode_conn(&conn, Some("9999"), "1357", None).is_err());

        set_passcode_conn(&conn, Some("2580"), "1357", Some(false)).unwrap();
        assert!(verify_passcode_conn(&conn, "1357").unwrap());
        let rec = load_vault_auth(&conn);
        assert!(!rec.auto_lock_on_leave);

        let cleared = remove_passcode_conn(&conn, Some("1357"), false).unwrap();
        assert!(!cleared.has_passcode);
        let _ = std::fs::remove_dir_all(&dir);
    }
}
