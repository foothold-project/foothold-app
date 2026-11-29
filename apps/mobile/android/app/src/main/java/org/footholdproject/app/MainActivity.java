package org.footholdproject.app;

import android.graphics.Color;
import android.os.Build;
import android.os.Bundle;
import android.view.WindowManager;
import android.webkit.PermissionRequest;
import android.webkit.WebView;
import androidx.activity.OnBackPressedCallback;
import androidx.core.graphics.Insets;
import androidx.core.view.ViewCompat;
import androidx.core.view.WindowCompat;
import androidx.core.view.WindowInsetsCompat;
import androidx.core.view.WindowInsetsControllerCompat;
import com.getcapacitor.BridgeActivity;
import com.getcapacitor.BridgeWebChromeClient;
import com.getcapacitor.WebViewListener;

public class MainActivity extends BridgeActivity {
    @Override
    protected void onCreate(Bundle state) {
        super.onCreate(state);
        RemoteClient remote = new RemoteClient(bridge);
        bridge.setWebViewClient(remote);
        bridge.getWebView().setWebChromeClient(new BridgeWebChromeClient(bridge) {
            @Override
            public void onPermissionRequest(PermissionRequest request) {
                if (!remote.allowsCapture(request.getOrigin().toString()) || request.getResources().length == 0) {
                    request.deny();
                    return;
                }
                for (String resource : request.getResources()) {
                    if (!PermissionRequest.RESOURCE_AUDIO_CAPTURE.equals(resource)
                        && !PermissionRequest.RESOURCE_VIDEO_CAPTURE.equals(resource)) {
                        request.deny();
                        return;
                    }
                }
                super.onPermissionRequest(request);
            }
        });
        configureEdgeToEdge();
        getWindow().addFlags(WindowManager.LayoutParams.FLAG_KEEP_SCREEN_ON);
        getOnBackPressedDispatcher().addCallback(this, new OnBackPressedCallback(true) {
            @Override
            public void handleOnBackPressed() {
                // The app exits an active drive from its own end-control button.
            }
        });
    }

    private void configureEdgeToEdge() {
        WindowCompat.setDecorFitsSystemWindows(getWindow(), false);
        if (Build.VERSION.SDK_INT >= Build.VERSION_CODES.P) {
            WindowManager.LayoutParams attrs = getWindow().getAttributes();
            attrs.layoutInDisplayCutoutMode = Build.VERSION.SDK_INT >= Build.VERSION_CODES.R
                ? WindowManager.LayoutParams.LAYOUT_IN_DISPLAY_CUTOUT_MODE_ALWAYS
                : WindowManager.LayoutParams.LAYOUT_IN_DISPLAY_CUTOUT_MODE_SHORT_EDGES;
            getWindow().setAttributes(attrs);
        }
        var decor = getWindow().getDecorView();
        decor.setBackgroundColor(Color.rgb(19, 25, 31));
        ViewCompat.setOnApplyWindowInsetsListener(decor, (view, insets) -> {
            view.setPadding(0, 0, 0, insets.getInsets(WindowInsetsCompat.Type.ime()).bottom);
            sendCutoutInsets(insets);
            return insets;
        });
        bridge.addWebViewListener(new WebViewListener() {
            @Override
            public void onPageCommitVisible(WebView view, String url) {
                var insets = ViewCompat.getRootWindowInsets(decor);
                if (insets != null) sendCutoutInsets(insets);
            }
        });
        ViewCompat.requestApplyInsets(decor);
    }

    private void sendCutoutInsets(WindowInsetsCompat windowInsets) {
        Insets area = windowInsets.getInsets(WindowInsetsCompat.Type.displayCutout());
        float density = getResources().getDisplayMetrics().density;
        String script = "var r=document.documentElement;if(r){";
        String[] sides = {"left", "top", "right", "bottom"};
        int[] pixels = {area.left, area.top, area.right, area.bottom};
        for (int i = 0; i < sides.length; i++) {
            script += "r.style.setProperty('--safe-area-inset-" + sides[i] + "','" + Math.round(pixels[i] / density) + "px');";
        }
        bridge.getWebView().evaluateJavascript(script + "}", null);
    }

    @Override
    public void onResume() {
        super.onResume();
        enterImmersive();
    }

    @Override
    public void onWindowFocusChanged(boolean hasFocus) {
        super.onWindowFocusChanged(hasFocus);
        if (hasFocus) enterImmersive();
    }

    private void enterImmersive() {
        WindowInsetsControllerCompat bars = WindowCompat.getInsetsController(getWindow(), getWindow().getDecorView());
        bars.setSystemBarsBehavior(WindowInsetsControllerCompat.BEHAVIOR_SHOW_TRANSIENT_BARS_BY_SWIPE);
        bars.hide(WindowInsetsCompat.Type.systemBars());
    }
}
