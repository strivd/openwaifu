package com.strivd.openwaifu;

import android.media.AudioTrack;
import java.io.ByteArrayOutputStream;
import java.io.IOException;
import java.io.InputStream;
import java.io.OutputStream;
import java.net.URL;
import java.nio.ByteBuffer;
import java.nio.ByteOrder;
import java.nio.charset.StandardCharsets;
import java.util.ArrayDeque;
import java.util.function.Consumer;
import javax.net.ssl.HttpsURLConnection;
import org.json.JSONObject;

// One reply at a time. Only the download thread touches the HTTP body.
// The main looper owns the PCM queue, player and playback clock.
final class FishAudio {
    private static final int RATE = 24000;
    private final String reference;
    private final boolean streaming;
    private volatile HttpsURLConnection connection;
    private volatile boolean cancelled;
    private final ArrayDeque<short[]> pending = new ArrayDeque<>();
    private final ArrayDeque<Level> levels = new ArrayDeque<>();
    private int cursor;
    int frames;

    FishAudio(String reference, boolean streaming) {
        this.reference = reference;
        this.streaming = streaming;
    }

    void cancel() {
        cancelled = true;
        HttpsURLConnection http = connection;
        if (http != null) new Thread(http::disconnect, "Cancel Fish Audio").start();
    }

    void download(String key, String text, Consumer<byte[]> receive) throws Exception {
        if (!key.matches("[!-~]{1,512}") || !reference.matches("[a-f0-9]{32}")) throw new IOException();
        byte[] body = new JSONObject().put("text", text).put("reference_id", reference)
            .put("format", "pcm").put("sample_rate", RATE).put("normalize", true)
            .put("latency", "balanced").toString().getBytes(StandardCharsets.UTF_8);
        HttpsURLConnection http = (HttpsURLConnection) new URL("https://api.fish.audio/v1/tts").openConnection();
        connection = http;
        try {
            if (cancelled) return;
            http.setConnectTimeout(15000);
            http.setReadTimeout(25000);
            http.setInstanceFollowRedirects(false);
            http.setUseCaches(false);
            http.setRequestMethod("POST");
            http.setDoOutput(true);
            http.setRequestProperty("Authorization", "Bearer " + key);
            http.setRequestProperty("Content-Type", "application/json");
            http.setRequestProperty("model", "s3-pro-free");
            try (OutputStream out = http.getOutputStream()) { out.write(body); }
            if (http.getResponseCode() != 200) throw new IOException();
            String type = http.getContentType();
            if (type == null || !(type.startsWith("audio/") || type.startsWith("application/octet-stream")))
                throw new IOException();
            try (InputStream input = http.getInputStream()) {
                ByteArrayOutputStream packet = new ByteArrayOutputStream();
                byte[] bytes = new byte[2400];
                int total = 0;
                while (!cancelled) {
                    int n = input.read(bytes, 0, streaming ? bytes.length - packet.size() : bytes.length);
                    if (n < 0) break;
                    total += n;
                    if (total > 90 * RATE * 2) throw new IOException();
                    packet.write(bytes, 0, n);
                    if (streaming && packet.size() == bytes.length) {
                        receive.accept(packet.toByteArray());
                        packet.reset();
                    }
                }
                if (total == 0 || total % 2 != 0) throw new IOException();
                if (!cancelled && packet.size() > 0) receive.accept(packet.toByteArray());
            }
        } finally {
            connection = null;
            http.disconnect();
        }
    }

    private static final class Level {
        final int end;
        final double value;
        Level(int end, double value) { this.end = end; this.value = value; }
    }

    void enqueue(byte[] packet) {
        short[] samples = new short[packet.length / 2];
        ByteBuffer.wrap(packet).order(ByteOrder.LITTLE_ENDIAN).asShortBuffer().get(samples);
        pending.add(samples);
        for (int start = 0; start < samples.length; start += RATE / 20) {
            int end = Math.min(samples.length, start + RATE / 20);
            double energy = 0;
            for (int i = start; i < end; i++) {
                double v = samples[i] / 32768.0;
                energy += v * v;
            }
            levels.add(new Level(frames + end, Math.min(1, 6 * Math.sqrt(energy / (end - start)))));
        }
        frames += samples.length;
    }

    double level(int position) {
        while (!levels.isEmpty() && levels.peek().end <= position) levels.remove();
        return levels.isEmpty() ? 0 : levels.peek().value;
    }

    void pump(AudioTrack track) {
        while (!pending.isEmpty()) {
            short[] samples = pending.peek();
            int n = track.write(samples, cursor, samples.length - cursor, AudioTrack.WRITE_NON_BLOCKING);
            if (n < 0) throw new IllegalStateException();
            cursor += n;
            if (cursor < samples.length) return;
            pending.remove();
            cursor = 0;
        }
    }
}
