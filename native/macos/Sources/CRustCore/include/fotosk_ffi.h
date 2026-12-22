#ifndef FOTOSK_FFI_H
#define FOTOSK_FFI_H
#include <stdbool.h>
#include <stddef.h>
#include <stdint.h>

bool fotosk_xxh3_128_hex(const uint8_t *ptr, size_t len, char *out_buf, size_t out_cap);
bool fotosk_partial_xxh3_path(const char *path_cstr, char *out_buf, size_t out_cap);
#endif
