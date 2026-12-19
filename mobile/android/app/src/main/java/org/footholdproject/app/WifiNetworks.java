package org.footholdproject.app;

import android.Manifest;
import android.app.Activity;
import android.content.BroadcastReceiver;
import android.content.Context;
import android.content.Intent;
import android.content.IntentFilter;
import android.content.pm.PackageManager;
import android.net.wifi.ScanResult;
import android.net.wifi.WifiManager;
import android.os.Handler;
import android.os.Looper;
import android.os.SystemClock;
import androidx.core.content.ContextCompat;
import java.util.function.Consumer;
import org.json.JSONArray;
import org.json.JSONException;
import org.json.JSONObject;

/** Foreground Wi-Fi picker. Uses the existing DOM polling pattern and returns only SSID, signal and lock state. */
final class WifiNetworks {
    static final int REQ = 2742;
    private final Activity activity;
    private final Consumer<String> dispatch;
    private final Handler main = new Handler(Looper.getMainLooper());
    private final WifiManager manager;
    private final Runnable deadline = () -> finish();
    private String seq;
    private String url;
    private boolean asking;
    private boolean listening;
    private final BroadcastReceiver receiver = new BroadcastReceiver() {
        @Override public void onReceive(Context context, Intent intent) {
            if (WifiManager.SCAN_RESULTS_AVAILABLE_ACTION.equals(intent.getAction())) finish();
        }
    };

    WifiNetworks(Activity activity, Consumer<String> dispatch) {
        this.activity = activity;
        this.dispatch = dispatch;
        manager = (WifiManager) activity.getApplicationContext().getSystemService(Context.WIFI_SERVICE);
    }

    void start(String next, String address) {
        if (!next.matches("[a-z0-9-]{1,48}") || next.equals(seq)) return;
        stop();
        seq = next;
        url = address;
        emit(null);
        if (manager == null) {
            emit(new JSONArray());
        } else if (permitted()) {
            scan();
        } else if (!asking) {
            asking = true;
            activity.requestPermissions(new String[]{ Manifest.permission.ACCESS_FINE_LOCATION,
                Manifest.permission.ACCESS_COARSE_LOCATION }, REQ);
        }
    }

    private boolean permitted() {
        return activity.checkSelfPermission(Manifest.permission.ACCESS_FINE_LOCATION)
            == PackageManager.PERMISSION_GRANTED;
    }

    void onPermission() {
        asking = false;
        if (seq == null) return;
        if (permitted()) scan();
        else emit(new JSONArray());
    }

    @SuppressWarnings("deprecation")
    private void scan() {
        try {
            if (manager.isWifiEnabled()) {
                ContextCompat.registerReceiver(activity, receiver,
                    new IntentFilter(WifiManager.SCAN_RESULTS_AVAILABLE_ACTION), ContextCompat.RECEIVER_EXPORTED);
                listening = true;
                if (manager.startScan()) {
                    main.postDelayed(deadline, 8000);
                    return;
                }
            }
        } catch (SecurityException ignored) {
            // The user can still type the network name.
        }
        finish();
    }

    @SuppressWarnings("deprecation")
    private void finish() {
        cancelScan();
        if (seq == null) return;
        JSONArray rows = new JSONArray();
        try {
            long cutoff = (SystemClock.elapsedRealtime() - 120_000) * 1000;
            if (manager.isWifiEnabled()) for (ScanResult result : manager.getScanResults()) {
                if (result.SSID == null || result.SSID.isEmpty() || result.timestamp < cutoff) continue;
                String security = result.capabilities == null ? "" : result.capabilities;
                boolean locked = security.matches(".*(?:WEP|WPA|PSK|SAE|OWE|EAP|WAPI|DPP).*");
                rows.put(new JSONObject().put("ssid", result.SSID).put("locked", locked)
                    .put("signal", WifiManager.calculateSignalLevel(result.level, 101)));
            }
        } catch (SecurityException | JSONException ignored) {
            // Missing permission or disabled location leaves the manual input available.
        }
        emit(rows);
    }

    private void emit(JSONArray rows) {
        try {
            JSONObject detail = new JSONObject().put("seq", seq);
            if (rows != null) detail.put("items", rows);
            dispatch.accept("(function(){var w=document.querySelector('[data-wifi-network-scan]');"
                + "if(location.href===" + JSONObject.quote(url) + "&&w&&w.dataset.wifiNetworkScan==="
                + JSONObject.quote(seq) + ")window.dispatchEvent(new CustomEvent('fh-wifi-networks',{detail:"
                + detail + "}));})()");
        } catch (JSONException ignored) {
            // No native event will fall back to the server scan.
        }
    }

    void stop() {
        cancelScan();
        seq = null;
        url = null;
    }

    private void cancelScan() {
        main.removeCallbacks(deadline);
        if (listening) {
            activity.unregisterReceiver(receiver);
            listening = false;
        }
    }
}
