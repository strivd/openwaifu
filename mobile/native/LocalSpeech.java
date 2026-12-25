package com.strivd.openwaifu;

import android.content.Context;
import android.content.res.AssetManager;
import java.io.File;
import java.io.IOException;
import java.io.InputStream;
import java.nio.charset.StandardCharsets;
import java.nio.file.Files;
import java.nio.file.StandardCopyOption;

// Only the synthesis worker touches the native model and its two voice handles.
final class LocalSpeech {
    static final int RATE = 24000;
    private long engine;
    private String preparedVoice, preparedText, preparedLanguage;
    private Clip prepared;

    private static native long open(String directory);
    private static native float[] render(long handle, boolean ren, byte[] text, String language, int seed);
    private static native void close(long handle);

    LocalSpeech(Context context) throws IOException {
        System.loadLibrary("openwaifu_speech");
        engine = open(modelDirectory(context).getAbsolutePath());
        if (engine == 0) throw new IOException("Cannot load NeuTTS");
    }

    // NeuTTS memory maps files. Extract once per APK update and mark complete only
    // after every file is in place. The app's code cache is excluded from backup.
    private static synchronized File modelDirectory(Context context) throws IOException {
        File root = new File(context.getCodeCacheDir(), "NeuTTS");
        File stamp = new File(root, "installed");
        String version = context.getApplicationInfo().sourceDir;
        if (!stamp.isFile() || !version.equals(new String(Files.readAllBytes(stamp.toPath()), StandardCharsets.UTF_8))) {
            copyAssets(context.getAssets(), "LocalSpeech", root);
            Files.write(stamp.toPath(), version.getBytes(StandardCharsets.UTF_8));
        }
        return root;
    }

    private static void copyAssets(AssetManager assets, String path, File destination) throws IOException {
        String[] files = assets.list(path);
        if (files == null) throw new IOException("Missing " + path);
        if (files.length == 0) {
            try (InputStream in = assets.open(path)) {
                Files.copy(in, destination.toPath(), StandardCopyOption.REPLACE_EXISTING);
            }
        } else {
            Files.createDirectories(destination.toPath());
            for (String file : files) copyAssets(assets, path + "/" + file, new File(destination, file));
        }
    }

    void release() { close(engine); engine = 0; }

    // Hold one validated, silent clip on the model worker. Only a matching
    // first part of a committed multi-part reply can consume it.
    void prepareDraft(String voice, String text, String language) {
        if (!("Hiyori".equals(voice) || "Ren".equals(voice)) || text == null || text.isEmpty() ||
                text.length() > 168 || text.indexOf('\n') >= 0) return;
        prepared = generate(voice, text, language, false);
        preparedLanguage = language;
        preparedText = text;
        preparedVoice = voice;
    }

    Clip takeOpening(String voice, String text, String language) {
        Clip result = voice.equals(preparedVoice) && text.equals(preparedText) && language.equals(preparedLanguage) ? prepared : null;
        prepared = null;
        preparedText = preparedVoice = preparedLanguage = null;
        return result;
    }

    Clip generate(String voice, String text, String language, boolean retry) {
        if (!"Hiyori".equals(voice) && !"Ren".equals(voice)) return null;
        int digits = 0;
        for (int i = 0; i < text.length(); i++) if (Character.isDigit(text.charAt(i))) digits++;
        boolean dense = "zh".equals(language) || "ja".equals(language) || "ko".equals(language);
        double seconds = Math.min(26, Math.max(4, 2 + text.length() * (dense ? .48 : .14) + digits * .3));
        byte[] input = (text + "\0").getBytes(StandardCharsets.UTF_8);
        return Clip.checked(render(engine, "Ren".equals(voice), input, language, retry ? 17 : 42), text, (int) (seconds * RATE));
    }

    static final class Clip {
        final short[] samples;
        final int spoken;

        private Clip(int length, int spoken) {
            this.samples = new short[length];
            this.spoken = spoken;
        }

        // Inspect 10 ms windows before playing a sentence. Preserve internal
        // pauses but reject silence, broken or runaway output, and clipping.
        static Clip checked(float[] input, String text, int limit) {
            if (input == null || input.length > limit) return null;
            int window = RATE / 100, first = -1, last = 0, voiced = 0, clipped = 0;
            for (int start = 0; start < input.length; start += window) {
                int end = Math.min(input.length, start + window);
                double energy = 0;
                for (int i = start; i < end; i++) {
                    float v = input[i];
                    if (!Float.isFinite(v)) return null;
                    if (Math.abs(v) >= 1) clipped++;
                    energy += v * v;
                }
                if (energy > (end - start) * .003 * .003) {
                    if (first < 0) first = start;
                    else if (start - last > 150 * window) return null;
                    last = end;
                    voiced++;
                }
            }
            if (voiced < 5 || clipped > input.length / 100) return null;
            int start = Math.max(0, first - 6 * window);
            int end = text.length() - 1;
            while (end > 0 && "”’\"')]}»".indexOf(text.charAt(end)) >= 0) end--;
            int pause = end >= 0 && ".?!…！？。؟।".indexOf(text.charAt(end)) >= 0 ? 16 : 8;
            int length = last - start + pause * window;
            Clip clip = new Clip(length, last - start);
            int n = Math.min(length, input.length - start);
            for (int i = 0; i < n; i++) {
                float gain = Math.min(1f, Math.min(i, n - 1 - i) / (window * .5f));
                clip.samples[i] = (short) (32767 * gain * Math.max(-1, Math.min(1, input[start + i])));
            }
            return clip;
        }
    }
}
