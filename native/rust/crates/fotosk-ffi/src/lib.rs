use std::ffi::CStr;
use std::os::raw::c_char;
use std::slice;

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
