#ifndef OPENWAIFU_IROH_H
#define OPENWAIFU_IROH_H

#ifdef __cplusplus
extern "C" {
#endif

/* Blocking. Pass UTF-8, NUL-terminated strings. The caller owns the JSON result. */
char *openwaifu_call(const char *path, const char *host, const char *request);
/* Same result ownership. On the calling thread, before this function returns,
   the callback may receive zero or more borrowed UTF-8 JSON update strings.
   Copy each string before returning from the callback. Do not reenter. */
typedef void (*openwaifu_update)(void *context, const char *json);
char *openwaifu_call_stream(const char *path, const char *host, const char *request,
                            openwaifu_update update, void *context);
void openwaifu_free(char *result);

#ifdef __cplusplus
}
#endif
#endif
