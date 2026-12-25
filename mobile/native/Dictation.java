package com.strivd.openwaifu;

import android.Manifest;
import android.content.Intent;
import android.os.Build;
import android.os.Bundle;
import android.speech.RecognitionListener;
import android.speech.RecognizerIntent;
import android.speech.SpeechRecognizer;
import com.getcapacitor.JSObject;
import com.getcapacitor.PermissionState;
import com.getcapacitor.Plugin;
import com.getcapacitor.PluginCall;
import com.getcapacitor.PluginMethod;
import com.getcapacitor.annotation.CapacitorPlugin;
import com.getcapacitor.annotation.Permission;
import java.util.List;
import java.util.Locale;

@CapacitorPlugin(name = "PocketDictation", permissions = {
    @Permission(strings = { Manifest.permission.RECORD_AUDIO }, alias = "speechRecognition")
})
public final class Dictation extends Plugin {
    private Session current; // Main thread only.
    private boolean paused;

    @PluginMethod public void start(PluginCall call) {
        String id = call.getString("session");
        if (id == null || getPermissionState("speechRecognition") != PermissionState.GRANTED) {
            call.reject("Microphone permission required.", "permission");
            return;
        }
        Intent intent = new Intent(RecognizerIntent.ACTION_RECOGNIZE_SPEECH)
            .putExtra(RecognizerIntent.EXTRA_LANGUAGE_MODEL, RecognizerIntent.LANGUAGE_MODEL_FREE_FORM)
            .putExtra(RecognizerIntent.EXTRA_CALLING_PACKAGE, getContext().getPackageName())
            .putExtra(RecognizerIntent.EXTRA_LANGUAGE, call.getString("language", Locale.getDefault().toLanguageTag()))
            .putExtra(RecognizerIntent.EXTRA_MAX_RESULTS, 1)
            .putExtra(RecognizerIntent.EXTRA_PARTIAL_RESULTS, true);
        bridge.getWebView().post(() -> {
            close();
            try {
                boolean local = Build.VERSION.SDK_INT >= 31 && SpeechRecognizer.isOnDeviceRecognitionAvailable(getContext());
                if (paused || (!local && !SpeechRecognizer.isRecognitionAvailable(getContext()))) {
                    call.reject("Speech recognition unavailable.", "unavailable");
                    return;
                }
                listen(id, intent, local);
                call.resolve();
            } catch (RuntimeException error) {
                close();
                call.reject("Speech recognition could not start.");
            }
        });
    }

    private void listen(String id, Intent intent, boolean local) {
        current = new Session(id, intent, local);
        current.engine.setRecognitionListener(current);
        current.engine.startListening(intent);
    }

    private void send(String id, String status, String text) {
        notifyListeners("dictation", new JSObject()
            .put("session", id).put("status", status).put("text", text));
    }

    @PluginMethod public void stop(PluginCall call) {
        bridge.getWebView().post(() -> {
            Session session = current;
            if (session != null && session.id.equals(call.getString("session"))) {
                if (call.getBoolean("cancel", false)) close();
                else if (!session.stopping) {
                    session.stopping = true;
                    // End of speech only closes the mic. Results can still change.
                    if (!session.ended) {
                        try { session.engine.stopListening(); }
                        catch (RuntimeException error) { session.finish("error", ""); }
                    }
                    bridge.getWebView().postDelayed(() -> {
                        if (current == session) close();
                    }, 2500);
                }
            }
            call.resolve();
        });
    }

    @Override protected void handleOnResume() { paused = false; }
    @Override protected void handleOnPause() {
        paused = true;
        if (current != null) current.finish("cancelled", "");
    }
    @Override protected void handleOnDestroy() { close(); }

    private void close() {
        Session session = current;
        current = null;
        if (session != null) session.engine.destroy();
    }

    private final class Session implements RecognitionListener {
        final String id;
        final SpeechRecognizer engine;
        final Intent intent;
        final boolean local;
        boolean ready, stopping, ended;

        Session(String id, Intent intent, boolean local) {
            this.id = id;
            this.intent = intent;
            this.local = local;
            engine = local && Build.VERSION.SDK_INT >= 31
                ? SpeechRecognizer.createOnDeviceSpeechRecognizer(getContext())
                : SpeechRecognizer.createSpeechRecognizer(getContext());
        }

        private void emit(String status, String text) {
            if (current == this) send(id, status, text);
        }

        // Some providers omit onReadyForSpeech. Beginning of speech is
        // also positive evidence of capture, unlike startListening() returning.
        @Override public void onReadyForSpeech(Bundle params) { signalReady(); }
        @Override public void onBeginningOfSpeech() { signalReady(); }

        private void signalReady() {
            if (stopping || ended || ready) return;
            ready = true;
            emit("started", "");
        }

        @Override public void onEndOfSpeech() {
            if (ended) return;
            ended = true;
            emit("ended", "");
        }

        private String best(Bundle results) {
            List<String> matches = results == null ? null : results.getStringArrayList(SpeechRecognizer.RESULTS_RECOGNITION);
            return matches == null || matches.isEmpty() ? "" : matches.get(0);
        }

        @Override public void onPartialResults(Bundle results) { emit("partial", best(results)); }
        @Override public void onResults(Bundle results) { finish("final", best(results)); }

        @Override public void onError(int error) {
            if (current != this) return;
            // A local service may be installed without this language. Only
            // fall back before capture, never replay or restart a released hold.
            if (local && !ready && !stopping && !ended && !paused &&
                (error == SpeechRecognizer.ERROR_LANGUAGE_NOT_SUPPORTED ||
                 error == SpeechRecognizer.ERROR_LANGUAGE_UNAVAILABLE)) {
                close();
                try { listen(id, intent, false); }
                catch (RuntimeException failure) {
                    close();
                    send(id, "unavailable", "");
                }
                return;
            }
            switch (error) {
                case SpeechRecognizer.ERROR_NO_MATCH:
                case SpeechRecognizer.ERROR_SPEECH_TIMEOUT: finish("final", ""); break;
                case SpeechRecognizer.ERROR_INSUFFICIENT_PERMISSIONS: finish("permission", ""); break;
                case SpeechRecognizer.ERROR_NETWORK:
                case SpeechRecognizer.ERROR_NETWORK_TIMEOUT: finish("unavailable", ""); break;
                default: finish("error", "");
            }
        }

        private void finish(String status, String text) {
            if (current != this) return;
            emit(status, text);
            close();
        }

        @Override public void onRmsChanged(float rms) {}
        @Override public void onBufferReceived(byte[] buffer) {}
        @Override public void onEvent(int type, Bundle params) {}
    }
}
