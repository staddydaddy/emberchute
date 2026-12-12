package com.stables.grill;

import android.os.Bundle;
import androidx.activity.EdgeToEdge;
import androidx.activity.OnBackPressedCallback;
import com.getcapacitor.BridgeActivity;

// EmberChute app for Android (2026-12-11): the bundled web app (www/) in a Capacitor shell, plus
//   GrillPlugin / GrillService: logs a cook and raises alerts from a foreground service while the app is closed.
// The web app talks to the grill through Capacitor's native HTTP (no CORS, plain http on the LAN / Tailscale).
public class MainActivity extends BridgeActivity {
    @Override
    protected void onCreate(Bundle savedInstanceState) {
        registerPlugin(GrillPlugin.class);
        super.onCreate(savedInstanceState);
        EdgeToEdge.enable(this);
        // Back closes an open sheet / returns to the Grill tab before leaving the app.
        getOnBackPressedDispatcher().addCallback(this, new OnBackPressedCallback(true) {
            @Override public void handleOnBackPressed() {
                getBridge().getWebView().evaluateJavascript("window.__back ? window.__back() : false", v -> {
                    if (!"true".equals(v)) { setEnabled(false); getOnBackPressedDispatcher().onBackPressed(); setEnabled(true); }
                });
            }
        });
    }
}
