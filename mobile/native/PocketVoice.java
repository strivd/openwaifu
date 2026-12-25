package com.strivd.openwaifu;

import android.app.ActivityManager;
import android.media.AudioAttributes;
import android.media.AudioFocusRequest;
import android.media.AudioFormat;
import android.media.AudioManager;
import android.media.AudioTrack;
import android.os.Handler;
import android.os.Looper;
import com.getcapacitor.JSArray;
import com.getcapacitor.JSObject;
import com.getcapacitor.Plugin;
import com.getcapacitor.PluginCall;
import com.getcapacitor.PluginMethod;
import com.getcapacitor.annotation.CapacitorPlugin;
import java.io.IOException;
import java.util.ArrayList;
import java.util.concurrent.ExecutorService;
import java.util.concurrent.Executors;

@CapacitorPlugin(name = "PocketVoice")
public final class PocketVoice extends Plugin {
    private static final int RATE = LocalSpeech.RATE;
    private final Handler main = new Handler(Looper.getMainLooper());
    private final ExecutorService worker = Executors.newSingleThreadExecutor();
    private final AudioAttributes attributes = new AudioAttributes.Builder()
        .setUsage(AudioAttributes.USAGE_MEDIA).setContentType(AudioAttributes.CONTENT_TYPE_SPEECH).build();
    private LocalSpeech model;
    private Playback current;
    private boolean paused;
    private boolean keepWarm;

    @Override public void load() {
        ActivityManager.MemoryInfo info = new ActivityManager.MemoryInfo();
        getContext().getSystemService(ActivityManager.class).getMemoryInfo(info);
        keepWarm = info.totalMem >= 3500L * 1024 * 1024;
    }

    // Queue release behind in-flight native calls, including after cancellation.
    private void unload() {
        if (model != null) model.release();
        model = null;
    }
    private final Runnable evict = () -> worker.execute(this::unload);

    private LocalSpeech engine() throws IOException {
        if (model == null) model = new LocalSpeech(getContext());
        return model;
    }

    @PluginMethod public void prepare(PluginCall call) {
        String voice = call.getString("companion"), text = call.getString("text");
        boolean draft = Boolean.TRUE.equals(call.getBoolean("draft"));
        main.post(() -> {
            if (!paused && keepWarm && current == null) {
                main.removeCallbacks(evict);
                worker.execute(() -> {
                    try {
                        LocalSpeech speech = engine();
                        if (draft) speech.prepareDraft(voice, text, language(call.getArray("languages"), 0));
                    } catch (IOException | RuntimeException | LinkageError ignored) {}
                });
                main.postDelayed(evict, 60000);
            }
            call.resolve();
        });
    }

    @PluginMethod public void speak(PluginCall call) {
        String name = call.getString("companion"), text = call.getString("text");
        if (!("Hiyori".equals(name) || "Ren".equals(name)) || text == null || text.trim().isEmpty()) {
            call.reject("Invalid voice or empty reply.");
            return;
        }
        main.post(() -> {
            if (paused) { call.reject("App inactive."); return; }
            stopCurrent();
            main.removeCallbacks(evict);
            current = new Playback(call, name, text.split("\n"));
            current.renderNext();
        });
    }

    @PluginMethod public void stop(PluginCall call) {
        main.post(() -> { stopCurrent(); call.resolve(); });
    }

    @PluginMethod public void append(PluginCall call) {
        String id = call.getString("streamId"), text = call.getString("text");
        main.post(() -> {
            if (current == null || id == null || !id.equals(current.streamId) || text == null) {
                call.reject("Speech stream closed.");
                return;
            }
            current.append(text, call.getArray("languages"), Boolean.TRUE.equals(call.getBoolean("final")));
            call.resolve();
        });
    }

    private void stopCurrent() {
        if (current != null) current.finish(false);
    }

    @Override protected void handleOnResume() { paused = false; }
    @Override protected void handleOnPause() {
        paused = true;
        stopCurrent();
        main.removeCallbacks(evict);
        worker.execute(this::unload);
    }
    @Override protected void handleOnDestroy() {
        handleOnPause();
        worker.shutdown();
    }

    private static String language(JSArray codes, int index) {
        return codes == null ? "en" : codes.optString(index, "en");
    }

    private record Line(String text, String language) {}

    // At most one sentence playing and one being prepared. A stopped turn
    // can finish computing on the worker but cannot reach the speaker.
    private final class Playback {
        final PluginCall call;
        final String voice;
        final ArrayList<Line> parts = new ArrayList<>();
        String streamId;
        final AudioManager manager = getContext().getSystemService(AudioManager.class);
        final AudioFocusRequest focus = new AudioFocusRequest.Builder(AudioManager.AUDIOFOCUS_GAIN_TRANSIENT_MAY_DUCK)
            .setAudioAttributes(attributes)
            .setOnAudioFocusChangeListener(change -> { if (change < 0) finish(true); }, main).build();
        final Runnable timeout = () -> finish(true);
        final Runnable meter = this::tick;
        volatile boolean stopped;
        boolean focused, failed;
        int index, offset;
        LocalSpeech.Clip playing, ready;
        AudioTrack track;
        final FishAudio fish;
        boolean fetching;
        int position;

        Playback(PluginCall call, String voice, String[] parts) {
            this.call = call;
            this.voice = voice;
            addLines(parts, call.getArray("languages"));
            streamId = call.getString("streamId");
            String reference = call.getString("fishReference");
            fish = reference == null ? null : new FishAudio(reference, Boolean.TRUE.equals(call.getBoolean("fishStreaming")));
        }

        void addLines(String[] lines, JSArray codes) {
            for (int i = 0; i < lines.length; i++) parts.add(new Line(lines[i], language(codes, i)));
        }

        void append(String text, JSArray codes, boolean last) {
            // The worker owns at most one pending render. Start one only
            // when the previous tail was already handed to the player.
            boolean drained = index == parts.size();
            if (last) streamId = null;
            if (!text.isEmpty()) addLines(text.split("\n"), codes);
            if (fish != null) { tickFish(); return; }
            if (!drained) return;
            if (index < parts.size()) renderNext();
            else if (last && playing == null) finish(false);
        }

        void renderNext() {
            if (fish != null) { fetchFish(); return; }
            String text = parts.get(index).text;
            String language = parts.get(index).language;
            boolean opening = index == 0 && (parts.size() > 1 || streamId != null);
            main.removeCallbacks(timeout);
            main.postDelayed(timeout, 35000);
            worker.execute(() -> {
                if (stopped) return;
                LocalSpeech.Clip clip = null;
                try {
                    LocalSpeech speech = engine();
                    if (!stopped && opening) clip = speech.takeOpening(voice, text, language);
                    if (!stopped && clip == null) clip = speech.generate(voice, text, language, false);
                    if (!stopped && clip == null) clip = speech.generate(voice, text, language, true);
                } catch (IOException | RuntimeException | LinkageError ignored) {}
                LocalSpeech.Clip result = clip;
                main.post(() -> {
                    if (stopped) return;
                    ready = result;
                    failed = ready == null;
                    if (playing == null) play();
                });
            });
        }

        void fetchFish() {
            fetching = true;
            String text = parts.get(index).text;
            int start = fish.frames;
            main.removeCallbacks(timeout);
            main.postDelayed(timeout, 35000);
            new Thread(() -> {
                try {
                    OpenWaifuPlugin store = (OpenWaifuPlugin) getBridge().getPlugin("OpenWaifu").getInstance();
                    fish.download(store.fishKey(), text, packet -> main.post(() -> {
                        if (stopped) return;
                        if (fish.frames == start) {
                            notifyListeners("alignment", new JSObject().put("chunk", index).put("offset", (double) start / RATE)
                                .put("content", text).put("segments", new JSArray()));
                        }
                        fish.enqueue(packet);
                        tickFish();
                    }));
                    main.post(() -> {
                        if (stopped) return;
                        fetching = false;
                        JSObject segment = new JSObject().put("text", text).put("start", 0)
                            .put("end", (double) (fish.frames - start) / RATE);
                        notifyListeners("alignment", new JSObject().put("chunk", index).put("offset", (double) start / RATE)
                            .put("segments", new JSArray().put(segment)));
                        index++;
                        tickFish();
                    });
                } catch (Exception error) {
                    main.post(() -> finish(true, position == 0));
                }
            }, "Fish Audio").start();
        }

        void tickFish() {
            main.removeCallbacks(meter);
            try {
                if (track == null && fish.frames > 0 && (!fetching || fish.frames >= RATE / 5)) {
                    focused = manager.requestAudioFocus(focus) == AudioManager.AUDIOFOCUS_REQUEST_GRANTED;
                    if (!focused) { finish(true); return; }
                    int mono = AudioFormat.CHANNEL_OUT_MONO, pcm = AudioFormat.ENCODING_PCM_16BIT;
                    track = new AudioTrack.Builder().setAudioAttributes(attributes)
                        .setAudioFormat(new AudioFormat.Builder().setSampleRate(RATE).setChannelMask(mono).setEncoding(pcm).build())
                        .setTransferMode(AudioTrack.MODE_STREAM)
                        .setBufferSizeInBytes(Math.max(AudioTrack.getMinBufferSize(RATE, mono, pcm), RATE / 3)).build();
                    track.play();
                }
                if (track != null) {
                    fish.pump(track);
                    int head = track.getPlaybackHeadPosition();
                    if (head > position) {
                        position = head;
                        main.removeCallbacks(timeout);
                        main.postDelayed(timeout, 35000);
                        notifyListeners("level", new JSObject().put("value", fish.level(position)).put("position", (double) position / RATE));
                    }
                }
                if (!fetching && index < parts.size() && fish.frames - position < 10 * RATE) fetchFish();
                if (position < fish.frames) { main.postDelayed(meter, 40); return; }
                if (fetching) return;
                if (streamId == null) { finish(false); return; }
                main.removeCallbacks(timeout);
                notifyListeners("level", new JSObject().put("value", 0).put("waiting", true).put("position", (double) position / RATE));
            } catch (RuntimeException error) { finish(true); }
        }

        void play() {
            if (failed || (index == parts.size() && streamId == null)) { finish(failed); return; }
            if (streamId != null && ready == null) {
                if (index == parts.size()) main.removeCallbacks(timeout);
                notifyListeners("level", new JSObject().put("value", 0).put("waiting", true)
                    .put("position", (double) offset / RATE));
            }
            if (ready == null) return;
            playing = ready;
            ready = null;
            try {
                if (!focused) focused = manager.requestAudioFocus(focus) == AudioManager.AUDIOFOCUS_REQUEST_GRANTED;
                if (!focused) { finish(true); return; }
                short[] samples = playing.samples;
                track = new AudioTrack.Builder().setAudioAttributes(attributes)
                    .setAudioFormat(new AudioFormat.Builder().setSampleRate(RATE)
                        .setChannelMask(AudioFormat.CHANNEL_OUT_MONO).setEncoding(AudioFormat.ENCODING_PCM_16BIT).build())
                    .setTransferMode(AudioTrack.MODE_STATIC).setBufferSizeInBytes(samples.length * 2).build();
                if (track.write(samples, 0, samples.length) != samples.length) { finish(true); return; }
                JSObject segment = new JSObject().put("text", parts.get(index).text).put("start", 0)
                    .put("end", (double) playing.spoken / RATE);
                notifyListeners("alignment", new JSObject().put("chunk", index).put("offset", (double) offset / RATE)
                    .put("segments", new JSArray().put(segment)));
                track.play();
                main.removeCallbacks(timeout);
                main.postDelayed(timeout, 35000);
                main.postDelayed(meter, 40);
                if (++index < parts.size()) renderNext();
            } catch (RuntimeException error) { finish(true); }
        }

        void tick() {
            if (stopped) return;
            if (fish != null) { tickFish(); return; }
            short[] samples = playing.samples;
            int end = Math.min(samples.length, track.getPlaybackHeadPosition());
            int start = Math.max(0, end - RATE / 20);
            double energy = 0;
            for (int i = start; i < end; i++) {
                double value = samples[i] / 32768.0;
                energy += value * value;
            }
            if (end > start) notifyListeners("level", new JSObject()
                .put("value", Math.min(1, 6 * Math.sqrt(energy / (end - start))))
                .put("position", (double) (offset + end) / RATE));
            if (end < samples.length) { main.postDelayed(meter, 50); return; }
            offset += samples.length;
            closeTrack();
            play();
        }

        void closeTrack() {
            if (track != null) {
                track.release();
                track = null;
            }
            playing = null;
        }

        void finish(boolean error) { finish(error, false); }

        void finish(boolean error, boolean fishUnavailable) {
            if (stopped) return;
            stopped = true;
            current = null;
            if (fish != null) fish.cancel();
            main.removeCallbacks(timeout);
            main.removeCallbacks(meter);
            closeTrack();
            if (focused) manager.abandonAudioFocusRequest(focus);
            main.postDelayed(evict, keepWarm ? 60000 : 0);
            if (error && fish != null) call.reject("Fish Audio unavailable.", fishUnavailable ? "FISH_UNAVAILABLE" : "FISH_INTERRUPTED");
            else if (error) call.reject("Local speech unavailable.");
            else call.resolve();
        }
    }
}
