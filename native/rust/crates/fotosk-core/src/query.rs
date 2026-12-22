use serde::Serialize;

const DEG_TO_RAD: f64 = std::f64::consts::PI / 180.0;

pub fn spherical_center_dot(center_lat: f64, center_lon: f64, lat: f64, lon: f64) -> f64 {
    let phi0 = center_lat * DEG_TO_RAD;
    let phi1 = lat * DEG_TO_RAD;
    let d_lambda = (lon - center_lon) * DEG_TO_RAD;
    phi0.sin() * phi1.sin() + phi0.cos() * phi1.cos() * d_lambda.cos()
}

pub fn is_point_visible_on_globe(center_lat: f64, center_lon: f64, zoom: f64, lat: f64, lon: f64) -> bool {
    if !lat.is_finite() || !lon.is_finite() {
        return false;
    }
    if zoom >= 6.0 {
        return true;
    }
    let min_dot = if zoom < 3.0 { 0.14 } else { 0.08 };
    spherical_center_dot(center_lat, center_lon, lat, lon) >= min_dot
}

#[derive(Debug, Clone, Serialize)]
#[serde(rename_all = "camelCase")]
pub struct ParsedSearchQuery {
    pub persons: Vec<String>,
    pub places: Vec<String>,
    pub types: Vec<String>,
    pub years: Vec<i32>,
    pub free_text: String,
    pub has_structured_filters: bool,
}

pub fn parse_structured_search_query(raw: &str) -> ParsedSearchQuery {
    let mut persons = Vec::new();
    let mut places = Vec::new();
    let mut types = Vec::new();
    let mut years = Vec::new();
    let mut free = Vec::new();

    let mut tokens = Vec::new();
    let mut cur = String::new();
    let mut quote: Option<char> = None;
    for ch in raw.trim().chars() {
        match quote {
            Some(q) if ch == q => {
                cur.push(ch);
                quote = None;
            }
            Some(_) => cur.push(ch),
            None if ch == '"' || ch == '\'' => {
                cur.push(ch);
                quote = Some(ch);
            }
            None if ch.is_whitespace() => {
                if !cur.is_empty() {
                    tokens.push(std::mem::take(&mut cur));
                }
            }
            None => cur.push(ch),
        }
    }
    if !cur.is_empty() {
        tokens.push(cur);
    }

    for tok in tokens {
        if let Some((k, v)) = tok.split_once(':') {
            let key = k.to_ascii_lowercase();
            let mut val = v.trim();
            if ((val.starts_with('"') && val.ends_with('"')) || (val.starts_with('\'') && val.ends_with('\''))) && val.len() >= 2 {
                val = val[1..val.len() - 1].trim();
            }
            if val.is_empty() {
                continue;
            }
            match key.as_str() {
                "person" => {
                    persons.push(val.to_string());
                    continue;
                }
                "place" => {
                    places.push(val.to_string());
                    continue;
                }
                "type" => {
                    let norm = match val.to_ascii_lowercase().as_str() {
                        "video" | "videos" => Some("video"),
                        "photo" | "photos" => Some("photo"),
                        "screenshot" | "screenshots" => Some("screenshot"),
                        "receipt" | "receipts" => Some("receipt"),
                        _ => None,
                    };
                    if let Some(n) = norm {
                        if !types.iter().any(|t| t == n) {
                            types.push(n.to_string());
                        }
                        continue;
                    }
                }
                "year" => {
                    if val.len() == 4 && val.bytes().all(|b| b.is_ascii_digit()) {
                        if let Ok(y) = val.parse::<i32>() {
                            if !years.contains(&y) {
                                years.push(y);
                            }
                            continue;
                        }
                    }
                }
                _ => {}
            }
        }
        free.push(tok);
    }

    let has_structured = !persons.is_empty() || !places.is_empty() || !types.is_empty() || !years.is_empty();
    ParsedSearchQuery {
        persons,
        places,
        types,
        years,
        free_text: free.join(" "),
        has_structured_filters: has_structured,
    }
}

const TEMP_DOMAINS: &[&str] = &[
    "10minutemail.com",
    "10minutemail.net",
    "temp-mail.org",
    "tempmail.com",
    "tempmail.plus",
    "mailinator.com",
    "guerrillamail.com",
    "sharklasers.com",
    "yopmail.com",
    "trashmail.com",
    "getnada.com",
    "dispostable.com",
    "maildrop.cc",
    "burnermail.io",
    "mohmal.com",
    "fakeinbox.com",
    "mintemail.com",
    "throwawaymail.com",
    "mailnesia.com",
    "anonaddy.me",
];

const TEMP_SUBSTRS: &[&str] = &[
    "tempmail",
    "temp-mail",
    "10minute",
    "guerrillamail",
    "mailinator",
    "yopmail",
    "trashmail",
    "throwaway",
];

pub fn normalize_email(raw: &str) -> String {
    let trimmed = raw.trim().to_ascii_lowercase();
    let Some((local_raw, domain)) = trimmed.rsplit_once('@') else {
        return trimmed;
    };
    if domain == "gmail.com" || domain == "googlemail.com" {
        let no_plus = local_raw.split('+').next().unwrap_or(local_raw);
        let clean_local = no_plus.replace('.', "");
        return format!("{clean_local}@gmail.com");
    }
    format!("{local_raw}@{domain}")
}

#[derive(Debug, Clone, Serialize)]
#[serde(rename_all = "camelCase")]
pub struct EmailCheckResult {
    pub ok: bool,
    pub canonical_email: Option<String>,
    pub domain: Option<String>,
    pub reason: Option<String>,
}

pub fn validate_email_precheck(raw: &str) -> EmailCheckResult {
    let trimmed = raw.trim().to_ascii_lowercase();
    if trimmed.is_empty() || trimmed.len() > 254 {
        return EmailCheckResult {
            ok: false,
            canonical_email: None,
            domain: None,
            reason: Some("Please enter a valid email address.".to_string()),
        };
    }
    let Some((local, domain)) = trimmed.rsplit_once('@') else {
        return EmailCheckResult {
            ok: false,
            canonical_email: None,
            domain: None,
            reason: Some("Enter a real email address (example@domain.com).".to_string()),
        };
    };
    let tld = domain.rsplit('.').next().unwrap_or("");
    if local.is_empty()
        || local.len() > 64
        || !domain.contains('.')
        || tld.len() < 2
        || tld.bytes().all(|b| b.is_ascii_digit())
    {
        return EmailCheckResult {
            ok: false,
            canonical_email: None,
            domain: None,
            reason: Some("Email domain does not appear valid.".to_string()),
        };
    }
    if TEMP_DOMAINS.iter().any(|d| domain == *d || domain.ends_with(&format!(".{d}")))
        || TEMP_SUBSTRS.iter().any(|sub| domain.contains(sub))
    {
        return EmailCheckResult {
            ok: false,
            canonical_email: None,
            domain: None,
            reason: Some("Temporary or disposable email addresses are blocked.".to_string()),
        };
    }
    EmailCheckResult {
        ok: true,
        canonical_email: Some(normalize_email(&trimmed)),
        domain: Some(domain.to_string()),
        reason: None,
    }
}

const SEARCH_STOP_WORDS: &[&str] = &[
    "a", "an", "the", "of", "in", "on", "at", "for", "to", "with", "and", "or", "my", "me",
    "show", "find", "all", "any", "from", "photo", "photos", "pic", "pics", "picture", "pictures",
    "image", "images",
];

/// Builds strict `(exact_and_query, prefix_and_query)` FTS5 MATCH expressions.
/// Multi-word queries require `AND` across content words so `"good morning"` never matches `"baked_goods"` alone.
pub fn build_fts_match_queries(raw: &str) -> (Option<String>, Option<String>) {
    let mut terms = Vec::new();
    for tok in raw.split_whitespace() {
        let clean: String = tok
            .chars()
            .filter(|c| c.is_alphanumeric() || *c == '_' || *c == '-')
            .collect();
        if clean.is_empty() {
            continue;
        }
        let lower = clean.to_ascii_lowercase();
        if !SEARCH_STOP_WORDS.contains(&lower.as_str()) {
            terms.push(clean);
        }
    }
    if terms.is_empty() {
        return (None, None);
    }
    let exact = terms
        .iter()
        .map(|t| format!("\"{t}\""))
        .collect::<Vec<_>>()
        .join(" AND ");
    let prefix = if terms.iter().all(|t| t.chars().count() >= 3) {
        Some(
            terms
                .iter()
                .map(|t| format!("\"{t}\"*"))
                .collect::<Vec<_>>()
                .join(" AND "),
        )
    } else {
        None
    };
    (Some(exact), prefix)
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn globe_visibility_query_parser_and_email_validation() {
        // Jaipur vs opposite side of Earth at low zoom
        assert!(is_point_visible_on_globe(26.9, 75.8, 2.5, 26.91, 75.79));
        assert!(!is_point_visible_on_globe(26.9, 75.8, 2.5, -26.9, -104.2));
        assert!(is_point_visible_on_globe(26.9, 75.8, 8.0, 26.91, 75.79));

        let q = parse_structured_search_query("person:\"Alice Smith\" place:Jaipur type:videos year:2024 sunset");
        assert_eq!(q.persons, vec!["Alice Smith"]);
        assert_eq!(q.places, vec!["Jaipur"]);
        assert_eq!(q.types, vec!["video"]);
        assert_eq!(q.years, vec![2024]);
        assert_eq!(q.free_text, "sunset");
        assert!(q.has_structured_filters);

        assert_eq!(normalize_email("Test.User+tag@gmail.com"), "testuser@gmail.com");
        assert!(!validate_email_precheck("spam@mailinator.com").ok);
        assert!(validate_email_precheck("krishna.dev+test@gmail.com").ok);

        let (ex, px) = build_fts_match_queries("good morning");
        assert_eq!(ex.as_deref(), Some("\"good\" AND \"morning\""));
        assert_eq!(px.as_deref(), Some("\"good\"* AND \"morning\"*"));
        let (sx, _) = build_fts_match_queries("show me sunset photos");
        assert_eq!(sx.as_deref(), Some("\"sunset\""));
    }
}
