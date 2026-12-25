#include <jni.h>
#include <stdio.h>
#include <stdlib.h>
#include "neutts.h"

typedef struct {
    neutts_model *model;
    neutts_voice *voices[2];
} Speech;

static void destroy(Speech *s) {
    if (!s) return;
    for (int i = 0; i < 2; i++) if (s->voices[i]) neutts_voice_close(s->voices[i]);
    if (s->model) neutts_model_close(s->model);
    free(s);
}

JNIEXPORT jlong JNICALL SPEECH_OPEN(JNIEnv *env, jclass cls, jstring folder) {
    const char *root = (*env)->GetStringUTFChars(env, folder, NULL);
    if (!root) return 0;
    Speech *s = calloc(1, sizeof(Speech));
    char data[1024], backbone[1024], decoder[1024], path[1024], transcript[4096];
    snprintf(data, sizeof data, "%s/neutts-data", root);
    snprintf(backbone, sizeof backbone, "%s/neutts-backbone-q8_0.gguf", root);
    snprintf(decoder, sizeof decoder, "%s/neutts-decoder-q8_0.gguf", root);
    neutts_options options = neutts_options_default();
    options.data_dir = data;
    options.telemetry = 0;
    if (!s || neutts_model_open(backbone, decoder, &options, &s->model) != NEUTTS_OK) goto fail;
    for (int i = 0; i < 2; i++) {
        const char *name = i ? "Ren" : "Hiyori";
        snprintf(path, sizeof path, "%s/%s.txt", root, name);
        FILE *file = fopen(path, "rb");
        if (!file) goto fail;
        size_t n = fread(transcript, 1, sizeof transcript, file);
        fclose(file);
        if (!n || n >= sizeof transcript) goto fail;
        transcript[n] = 0;
        snprintf(path, sizeof path, "%s/%s.mtv", root, name);
        if (neutts_voice_open(s->model, path, transcript, "en", &s->voices[i]) != NEUTTS_OK) goto fail;
    }
    (*env)->ReleaseStringUTFChars(env, folder, root);
    return (jlong)s;
fail:
    (*env)->ReleaseStringUTFChars(env, folder, root);
    destroy(s);
    return 0;
}

JNIEXPORT void JNICALL SPEECH_CLOSE(JNIEnv *env, jclass cls, jlong handle) {
    destroy((Speech *)handle);
}

JNIEXPORT jfloatArray JNICALL SPEECH_RENDER(JNIEnv *env, jclass cls, jlong handle, jboolean ren,
                                            jbyteArray text, jstring language, jint seed) {
    Speech *s = (Speech *)handle;
    if (!s) return NULL;
    // Java passes standard UTF-8 with a trailing NUL, including for supplementary characters.
    jbyte *bytes = (*env)->GetByteArrayElements(env, text, NULL);
    if (!bytes) return NULL;
    const char *code = (*env)->GetStringUTFChars(env, language, NULL);
    if (!code) {
        (*env)->ReleaseByteArrayElements(env, text, bytes, JNI_ABORT);
        return NULL;
    }
    neutts_audio *audio = NULL;
    neutts_status status = neutts_synthesize(s->model, s->voices[ren ? 1 : 0], (const char *)bytes, code, seed, &audio);
    (*env)->ReleaseStringUTFChars(env, language, code);
    (*env)->ReleaseByteArrayElements(env, text, bytes, JNI_ABORT);
    jfloatArray result = NULL;
    if (status == NEUTTS_OK && audio && !neutts_audio_cut_short(audio)) {
        size_t n = 0;
        const float *samples = neutts_audio_samples(audio, &n);
        if (samples && n && n <= 30 * 24000) {
            result = (*env)->NewFloatArray(env, n);
            if (result) (*env)->SetFloatArrayRegion(env, result, 0, n, samples);
        }
    }
    if (audio) neutts_audio_free(audio);
    return result;
}
