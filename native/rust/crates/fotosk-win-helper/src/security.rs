use serde_json::{json, Value};

#[cfg(windows)]
pub fn biometric_status() -> Value {
    use windows::Security::Credentials::UI::{UserConsentVerifier, UserConsentVerifierAvailability};
    let avail = UserConsentVerifier::CheckAvailabilityAsync()
        .and_then(|op| op.join());
    match avail {
        Ok(UserConsentVerifierAvailability::Available) => json!({
            "available": true,
            "biometricsAvailable": true,
            "biometryType": "windows_hello",
            "label": "Windows Hello (Fingerprint / Face / PIN)"
        }),
        Ok(state) => json!({
            "available": false,
            "biometricsAvailable": false,
            "biometryType": "none",
            "label": "Passcode",
            "statusCode": state.0
        }),
        Err(err) => json!({
            "available": false,
            "biometricsAvailable": false,
            "biometryType": "none",
            "label": "Passcode",
            "error": err.to_string()
        }),
    }
}

#[cfg(not(windows))]
pub fn biometric_status() -> Value {
    json!({
        "available": false,
        "biometricsAvailable": false,
        "biometryType": "none",
        "label": "Passcode"
    })
}

#[cfg(windows)]
pub fn authenticate_biometrics(reason: &str) -> Result<Value, String> {
    use windows::core::HSTRING;
    use windows::Security::Credentials::UI::{UserConsentVerificationResult, UserConsentVerifier};
    let msg = HSTRING::from(if reason.trim().is_empty() {
        "Unlock Hidden & Archive in FOTOSK"
    } else {
        reason
    });
    let res = UserConsentVerifier::RequestVerificationAsync(&msg)
        .and_then(|op| op.join())
        .map_err(|e| format!("Windows Hello prompt failed: {e}"))?;
    if res == UserConsentVerificationResult::Verified {
        Ok(json!({ "verified": true, "method": "windows_hello" }))
    } else {
        Err(format!("Windows Hello verification cancelled or denied (code {})", res.0))
    }
}

#[cfg(not(windows))]
pub fn authenticate_biometrics(_reason: &str) -> Result<Value, String> {
    Err("Windows Hello is only available on Windows".to_string())
}
