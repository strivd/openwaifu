package com.strivd.openwaifu;

import android.os.Bundle;
import com.getcapacitor.BridgeActivity;

public class MainActivity extends BridgeActivity {
    static volatile boolean resumed;

    @Override public void onResume() {
        super.onResume();
        resumed = true;
        ChatTransfer.stop();
    }

    @Override public void onPause() {
        resumed = false;
        ChatTransfer.background(this);
        super.onPause();
    }

    @Override public void onCreate(Bundle state) {
        registerPlugin(OpenWaifuPlugin.class);
        registerPlugin(PocketHaptics.class);
        registerPlugin(Dictation.class);
        registerPlugin(PocketVoice.class);
        registerPlugin(LaunchScreen.class);
        super.onCreate(state);
    }
}
