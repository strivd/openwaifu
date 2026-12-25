package com.strivd.openwaifu;

import android.os.VibrationEffect;
import android.os.Vibrator;
import com.getcapacitor.Plugin;
import com.getcapacitor.PluginCall;
import com.getcapacitor.PluginMethod;
import com.getcapacitor.annotation.CapacitorPlugin;

@CapacitorPlugin(name = "PocketHaptics")
public final class PocketHaptics extends Plugin {
    @PluginMethod public void ready(PluginCall call) {
        try {
            Vibrator vibrator = getContext().getSystemService(Vibrator.class);
            if (vibrator != null && vibrator.hasVibrator())
                vibrator.vibrate(VibrationEffect.createOneShot(18, VibrationEffect.DEFAULT_AMPLITUDE));
        } catch (RuntimeException ignored) { /* Feedback is optional. */ }
        call.resolve();
    }
}
