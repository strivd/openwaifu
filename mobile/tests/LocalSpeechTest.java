package com.strivd.openwaifu;

import android.content.Context;
import android.os.SystemClock;
import android.util.Log;
import androidx.test.platform.app.InstrumentationRegistry;
import org.junit.Test;
import static org.junit.Assert.*;

public class LocalSpeechTest {
    @Test public void bundledVoicesRenderOffline() throws Exception {
        Context context = InstrumentationRegistry.getInstrumentation().getTargetContext();
        String text = "Hey, you're back! How did the rest of your day go?";
        LocalSpeech speech = new LocalSpeech(context);
        try {
            for (String voice : new String[]{"Hiyori", "Ren", "Hiyori"}) {
                long start = SystemClock.elapsedRealtime();
                LocalSpeech.Clip clip = speech.generate(voice, text, "en", false);
                assertNotNull(voice, clip);
                assertTrue(clip.spoken > LocalSpeech.RATE);
                Log.i("NeuTTSTest", voice + " generated " + clip.spoken + " frames in " +
                        (SystemClock.elapsedRealtime() - start) + " ms");
            }
            speech.prepareDraft("Ren", text, "en");
            assertNull(speech.takeOpening("Hiyori", text, "en"));
            speech.prepareDraft("Hiyori", text, "en");
            assertNotNull(speech.takeOpening("Hiyori", text, "en"));
            assertNull(speech.takeOpening("Hiyori", text, "en"));
            speech.prepareDraft("Ren", text, "en");
            assertNull(speech.takeOpening("Ren", text, "fr"));
            String[][] samples = {
                {"es", "Hola, ¿cómo estás hoy?"}, {"fr", "Bonjour tout le monde !"},
                {"de", "Guten Morgen, wie geht es dir?"}, {"it", "Ciao, come stai oggi?"},
                {"pt", "Olá, como você está?"}, {"ko", "안녕하세요. 오늘 기분이 어때요?"},
                {"zh", "你好，今天过得怎么样？"}, {"ja", "こんにちは、今日はいい天気ですね。"}
            };
            for (String[] sample : samples) {
                LocalSpeech.Clip clip = speech.generate("Hiyori", sample[1], sample[0], false);
                assertNotNull(sample[0], clip);
                assertTrue(sample[0], clip.spoken > LocalSpeech.RATE / 2);
                Log.i("NeuTTSTest", sample[0] + " generated " + clip.spoken + " frames");
            }
        } finally {
            speech.release();
        }
    }
}
