#ifndef FOTOSK_FFI_H
#define FOTOSK_FFI_H
#include <stdbool.h>
#include <stddef.h>
#include <stdint.h>

bool fotosk_xxh3_128_hex(const uint8_t *ptr, size_t len, char *out_buf, size_t out_cap);
bool fotosk_partial_xxh3_path(const char *path_cstr, char *out_buf, size_t out_cap);
int64_t fotosk_dct_phash64_gray32(const uint8_t *ptr, size_t len);
bool fotosk_pixels_differ(const char *path_a, const char *path_b);
size_t fotosk_clip_tokenize(const char *tokenizer_json_path, const char *text, int32_t *out_ids, size_t cap);
int32_t fotosk_compose_contact_sheet(const char *tiles_json, const char *out_path);
#endif
