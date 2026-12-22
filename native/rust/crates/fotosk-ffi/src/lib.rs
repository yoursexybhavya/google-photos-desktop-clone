use fotosk_core::{ClipTokenizer, ContactSheetTile};
use std::collections::HashMap;
use std::ffi::CStr;
use std::os::raw::c_char;
use std::slice;
use std::sync::{Mutex, OnceLock};

static TOKENIZER_CACHE: OnceLock<Mutex<HashMap<String, ClipTokenizer>>> = OnceLock::new();

#[no_mangle]
pub extern "C" fn fotosk_xxh3_128_hex(
    ptr: *const u8,
    len: usize,
    out_buf: *mut c_char,
    out_cap: usize,
) -> bool {
    if out_buf.is_null() || out_cap < 33 {
        return false;
    }
    let data = if ptr.is_null() || len == 0 {
        &[][..]
    } else {
        unsafe { slice::from_raw_parts(ptr, len) }
    };
    let hex = fotosk_core::xxh3_128_hex_str(data);
    let bytes = hex.as_bytes();
    unsafe {
        std::ptr::copy_nonoverlapping(bytes.as_ptr(), out_buf as *mut u8, bytes.len());
        *out_buf.add(bytes.len()) = 0;
    }
    true
}

#[no_mangle]
pub extern "C" fn fotosk_partial_xxh3_path(
    path_cstr: *const c_char,
    out_buf: *mut c_char,
    out_cap: usize,
) -> bool {
    if path_cstr.is_null() || out_buf.is_null() || out_cap < 33 {
        return false;
    }
    let Ok(path) = unsafe { CStr::from_ptr(path_cstr) }.to_str() else {
        return false;
    };
    let Some(hex) = fotosk_core::compute_partial_xxh3(path) else {
        return false;
    };
    let bytes = hex.as_bytes();
    if bytes.len() + 1 > out_cap {
        return false;
    }
    unsafe {
        std::ptr::copy_nonoverlapping(bytes.as_ptr(), out_buf as *mut u8, bytes.len());
        *out_buf.add(bytes.len()) = 0;
    }
    true
}

#[no_mangle]
pub extern "C" fn fotosk_dct_phash64_gray32(ptr: *const u8, len: usize) -> i64 {
    if ptr.is_null() || len < 32 * 32 {
        return 0;
    }
    let pixels = unsafe { slice::from_raw_parts(ptr, len) };
    fotosk_core::compute_dct_phash64_gray32(pixels)
}

#[no_mangle]
pub extern "C" fn fotosk_pixels_differ(path_a: *const c_char, path_b: *const c_char) -> bool {
    if path_a.is_null() || path_b.is_null() {
        return true;
    }
    let Ok(a) = unsafe { CStr::from_ptr(path_a) }.to_str() else {
        return true;
    };
    let Ok(b) = unsafe { CStr::from_ptr(path_b) }.to_str() else {
        return true;
    };
    fotosk_core::pixels_differ_files(a, b)
}

#[no_mangle]
pub extern "C" fn fotosk_clip_tokenize(
    tokenizer_json_path: *const c_char,
    text: *const c_char,
    out_ids: *mut i32,
    cap: usize,
) -> usize {
    if tokenizer_json_path.is_null() || text.is_null() || out_ids.is_null() || cap == 0 {
        return 0;
    }
    let Ok(tok_path) = unsafe { CStr::from_ptr(tokenizer_json_path) }.to_str() else {
        return 0;
    };
    let Ok(query) = unsafe { CStr::from_ptr(text) }.to_str() else {
        return 0;
    };
    let cache = TOKENIZER_CACHE.get_or_init(|| Mutex::new(HashMap::new()));
    let Ok(mut map) = cache.lock() else {
        return 0;
    };
    if !map.contains_key(tok_path) {
        let Ok(tok) = ClipTokenizer::from_file(tok_path) else {
            return 0;
        };
        map.insert(tok_path.to_string(), tok);
    }
    let Some(tok) = map.get(tok_path) else {
        return 0;
    };
    let ids = tok.encode(query);
    let n = ids.len().min(cap);
    let out = unsafe { slice::from_raw_parts_mut(out_ids, n) };
    out.copy_from_slice(&ids[..n]);
    n
}

#[no_mangle]
pub extern "C" fn fotosk_compose_contact_sheet(
    tiles_json: *const c_char,
    out_path: *const c_char,
) -> i32 {
    if tiles_json.is_null() || out_path.is_null() {
        return -1;
    }
    let Ok(raw_json) = unsafe { CStr::from_ptr(tiles_json) }.to_str() else {
        return -1;
    };
    let Ok(out) = unsafe { CStr::from_ptr(out_path) }.to_str() else {
        return -1;
    };
    let Ok(tiles) = serde_json::from_str::<Vec<ContactSheetTile>>(raw_json) else {
        return -1;
    };
    match fotosk_core::compose_contact_sheet(&tiles, out) {
        Ok(res) => res.tile_count as i32,
        Err(_) => -1,
    }
}
