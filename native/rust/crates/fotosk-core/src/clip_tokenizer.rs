use std::collections::HashMap;
use std::fs;

/// Pure-Rust CLIP BPE tokenizer matching MobileCLIP-S2 `tokenizer.json`.
pub struct ClipTokenizer {
    pub sot_token_id: i32,
    pub eot_token_id: i32,
    pub context_length: usize,
    pub byte_encoder: HashMap<u8, String>,
    pub encoder: HashMap<String, i32>,
    pub bpe_ranks: HashMap<(String, String), usize>,
}

impl ClipTokenizer {
    pub fn from_file(path: &str) -> Result<Self, String> {
        let raw = fs::read_to_string(path).map_err(|e| format!("read tokenizer failed: {e}"))?;
        let json: serde_json::Value =
            serde_json::from_str(&raw).map_err(|e| format!("parse tokenizer failed: {e}"))?;

        let sot_token_id = json.get("sotTokenId").and_then(|v| v.as_i64()).unwrap_or(49406) as i32;
        let eot_token_id = json.get("eotTokenId").and_then(|v| v.as_i64()).unwrap_or(49407) as i32;
        let context_length = json.get("contextLength").and_then(|v| v.as_u64()).unwrap_or(77) as usize;

        let mut byte_encoder = HashMap::new();
        if let Some(obj) = json.get("byteEncoder").and_then(|v| v.as_object()) {
            for (k, v) in obj {
                if let (Ok(b), Some(s)) = (k.parse::<u8>(), v.as_str()) {
                    byte_encoder.insert(b, s.to_string());
                }
            }
        }

        let mut encoder = HashMap::new();
        if let Some(obj) = json.get("encoder").and_then(|v| v.as_object()) {
            for (k, v) in obj {
                if let Some(id) = v.as_i64() {
                    encoder.insert(k.clone(), id as i32);
                }
            }
        }

        let mut bpe_ranks = HashMap::new();
        if let Some(merges) = json.get("merges").and_then(|v| v.as_array()) {
            for (idx, pair) in merges.iter().enumerate() {
                if let Some(arr) = pair.as_array() {
                    if arr.len() == 2 {
                        if let (Some(a), Some(b)) = (arr[0].as_str(), arr[1].as_str()) {
                            bpe_ranks.insert((a.to_string(), b.to_string()), idx);
                        }
                    }
                }
            }
        }

        Ok(Self {
            sot_token_id,
            eot_token_id,
            context_length,
            byte_encoder,
            encoder,
            bpe_ranks,
        })
    }

    fn split_clip_tokens(text: &str) -> Vec<String> {
        let lower = text
            .split_whitespace()
            .collect::<Vec<_>>()
            .join(" ")
            .to_lowercase();
        let mut out = Vec::new();
        let chars: Vec<char> = lower.chars().collect();
        let mut i = 0usize;
        while i < chars.len() {
            let c = chars[i];
            if c.is_whitespace() {
                i += 1;
                continue;
            }
            if c == '\'' && i + 1 < chars.len() {
                let n = chars[i + 1];
                if matches!(n, 's' | 't' | 'm' | 'd') {
                    out.push(format!("'{n}"));
                    i += 2;
                    continue;
                }
                if i + 2 < chars.len() {
                    let two = format!("{}{}", chars[i + 1], chars[i + 2]);
                    if matches!(two.as_str(), "re" | "ve" | "ll") {
                        out.push(format!("'{two}"));
                        i += 3;
                        continue;
                    }
                }
            }
            if c.is_alphabetic() {
                let start = i;
                while i < chars.len() && chars[i].is_alphabetic() {
                    i += 1;
                }
                out.push(chars[start..i].iter().collect());
            } else if c.is_numeric() {
                out.push(c.to_string());
                i += 1;
            } else {
                let start = i;
                while i < chars.len() && !chars[i].is_whitespace() && !chars[i].is_alphabetic() && !chars[i].is_numeric() {
                    i += 1;
                }
                out.push(chars[start..i].iter().collect());
            }
        }
        out
    }

    fn bpe(&self, token: &str) -> Vec<String> {
        if token.is_empty() {
            return Vec::new();
        }
        let mut word: Vec<String> = token.chars().map(|c| c.to_string()).collect();
        if let Some(last) = word.last_mut() {
            last.push_str("</w>");
        }
        if word.len() <= 1 {
            return word;
        }
        while word.len() > 1 {
            let mut best_idx: Option<usize> = None;
            let mut best_rank = usize::MAX;
            for i in 0..(word.len() - 1) {
                let key = (word[i].clone(), word[i + 1].clone());
                if let Some(&rank) = self.bpe_ranks.get(&key) {
                    if rank < best_rank {
                        best_rank = rank;
                        best_idx = Some(i);
                    }
                }
            }
            let Some(idx) = best_idx else { break };
            let merged = format!("{}{}", word[idx], word[idx + 1]);
            word.splice(idx..=idx + 1, [merged]);
        }
        word
    }

    pub fn encode(&self, text: &str) -> Vec<i32> {
        let mut ids = vec![self.sot_token_id];
        for tok in Self::split_clip_tokens(text) {
            let mut mapped = String::new();
            for b in tok.as_bytes() {
                if let Some(ch) = self.byte_encoder.get(b) {
                    mapped.push_str(ch);
                }
            }
            for piece in self.bpe(&mapped) {
                if let Some(&id) = self.encoder.get(&piece) {
                    ids.push(id);
                }
            }
        }
        if ids.len() >= self.context_length.saturating_sub(1) {
            ids.truncate(self.context_length.saturating_sub(1));
        }
        ids.push(self.eot_token_id);
        while ids.len() < self.context_length {
            ids.push(0);
        }
        ids
    }
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn encodes_text_into_fixed_77_bpe_tokens() {
        let dir = std::env::temp_dir().join(format!("fotosk_tok_test_{}", std::process::id()));
        let _ = fs::remove_dir_all(&dir);
        fs::create_dir_all(&dir).unwrap();
        let tok_path = dir.join("tokenizer.json");
        let json = serde_json::json!({
            "sotTokenId": 49406,
            "eotTokenId": 49407,
            "contextLength": 77,
            "byteEncoder": { "97": "a", "98": "b", "115": "s", "117": "u", "110": "n" },
            "encoder": { "s": 98, "u": 99, "su": 100, "n</w>": 101, "sun</w>": 200, "a</w>": 12 },
            "merges": [["s", "u"], ["su", "n</w>"]]
        });
        fs::write(&tok_path, json.to_string()).unwrap();

        let tok = ClipTokenizer::from_file(&tok_path.to_string_lossy()).expect("from_file");
        let out = tok.encode("Sun");
        assert_eq!(out.len(), 77);
        assert_eq!(out[0], 49406);
        assert_eq!(out[1], 200);
        assert_eq!(out[2], 49407);
        assert_eq!(out[3], 0);

        let _ = fs::remove_dir_all(&dir);
    }
}
