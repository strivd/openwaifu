#include <jni.h>
#include <string.h>

#include "../../plugin/transport/openwaifu.h"

typedef struct {
    JNIEnv *env;
    jobject consumer;
    jmethodID accept;
} Updates;

static jbyteArray bytes(JNIEnv *env, const char *json) {
    jsize len = (jsize)strlen(json);
    jbyteArray result = (*env)->NewByteArray(env, len);
    if (result) (*env)->SetByteArrayRegion(env, result, 0, len, (const jbyte *)json);
    return result;
}

// openwaifu_call_stream invokes callbacks synchronously on this JNI thread.
static void update(void *context, const char *json) {
    Updates *updates = context;
    JNIEnv *env = updates->env;
    if ((*env)->ExceptionCheck(env)) return;
    jbyteArray frame = bytes(env, json);
    if (!frame) return;
    if (!(*env)->ExceptionCheck(env))
        (*env)->CallVoidMethod(env, updates->consumer, updates->accept, frame);
    (*env)->DeleteLocalRef(env, frame);
}

// Use byte arrays to preserve standard UTF-8, including non-BMP characters.
JNIEXPORT jbyteArray JNICALL
OPENWAIFU_EXCHANGE(JNIEnv *env, jclass clazz, jbyteArray path, jbyteArray host, jbyteArray request,
                   jobject consumer) {
    jbyteArray args[] = { path, host, request };
    jbyte *strings[3] = { NULL, NULL, NULL };
    jbyteArray result = NULL;
    Updates updates = { env, consumer, NULL };
    if (consumer) {
        jclass cls = (*env)->GetObjectClass(env, consumer);
        if (!cls) return NULL;
        updates.accept = (*env)->GetMethodID(env, cls, "accept", "(Ljava/lang/Object;)V");
        (*env)->DeleteLocalRef(env, cls);
        if (!updates.accept) return NULL;
    }
    for (int i = 0; i < 3; i++) {
        strings[i] = (*env)->GetByteArrayElements(env, args[i], NULL);
        if (!strings[i]) goto cleanup;
    }
    char *json = openwaifu_call_stream((char *)strings[0], (char *)strings[1], (char *)strings[2],
                                       consumer ? update : NULL, &updates);
    if (json) {
        if (!(*env)->ExceptionCheck(env)) result = bytes(env, json);
        openwaifu_free(json);
    }
cleanup:
    for (int i = 0; i < 3; i++) {
        if (strings[i]) (*env)->ReleaseByteArrayElements(env, args[i], strings[i], JNI_ABORT);
    }
    return result;
}
