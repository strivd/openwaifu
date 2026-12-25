package com.strivd.openwaifu;

import android.os.Build;
import android.view.View;
import android.view.ViewGroup;
import android.widget.ImageView;
import com.getcapacitor.Plugin;
import com.getcapacitor.PluginCall;
import com.getcapacitor.PluginMethod;
import com.getcapacitor.annotation.CapacitorPlugin;

@CapacitorPlugin(name = "LaunchScreen")
public final class LaunchScreen extends Plugin {
    private Runnable dismiss;

    @Override public void load() {
        // Older WebViews make Capacitor pad the whole decor view for system bars.
        // Fill its actual bounds on every layout, including a fold during launch.
        ViewGroup window = (ViewGroup) getActivity().getWindow().getDecorView();
        ImageView art = new ImageView(getActivity());
        art.setScaleType(ImageView.ScaleType.CENTER_CROP);
        art.setImageResource(R.drawable.launch_art);
        View.OnLayoutChangeListener fillWindow = (v, l, t, r, b, ol, ot, or, ob) ->
            art.layout(0, 0, v.getWidth(), v.getHeight());
        window.addOnLayoutChangeListener(fillWindow);
        window.getOverlay().add(art);
        // Fade the system background and glyph together into the full artwork.
        if (Build.VERSION.SDK_INT >= Build.VERSION_CODES.S) {
            getActivity().getSplashScreen().setOnExitAnimationListener(splash ->
                splash.animate().alpha(0f).setDuration(160).withEndAction(splash::remove).start());
        }

        dismiss = () -> {
            if (dismiss == null) return;
            window.removeCallbacks(dismiss);
            dismiss = null;
            art.animate().alpha(0f).setDuration(160).withEndAction(() -> {
                window.removeOnLayoutChangeListener(fillWindow);
                window.getOverlay().remove(art);
            }).start();
        };
        window.postDelayed(dismiss, 5000); // Uncover the WebView even if startup fails.
    }

    @PluginMethod public void hide(PluginCall call) {
        getActivity().runOnUiThread(() -> {
            if (dismiss != null) dismiss.run();
            call.resolve();
        });
    }
}
