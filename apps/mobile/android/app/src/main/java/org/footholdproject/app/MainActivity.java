package org.footholdproject.app;

import android.content.Intent;
import android.graphics.Color;
import android.net.Uri;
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
    /** 앱 열기 QR 조각: <24자 합류 코드>.<43자 일회용 키>[.<로봇 id>] (웹 linkinvite.ts LINK 와 같은 꼴) */
    static final java.util.regex.Pattern LINK = java.util.regex.Pattern.compile("[A-Za-z0-9_-]{24}\\.[A-Za-z0-9_-]{43}(\\.[A-Za-z0-9_-]{1,64})?");
    private RemoteClient remote;

    @Override
    protected void onCreate(Bundle state) {
        super.onCreate(state);
        remote = new RemoteClient(bridge);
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
        openLink(getIntent());
    }

    @Override
    protected void onNewIntent(Intent intent) {
        super.onNewIntent(intent);
        openLink(intent);
    }

    /** foothold://link#<조각> (FIX-LIST 0131 7). 서버 화면이 열려 있으면 그 화면 주소 조각만 #/link/… 로 바꾸고(linkinvite 가 읽고 지움),
     *  시작 화면이면 ?link= 로 넘겨 서버를 열 때 붙인다. 꼴이 아니면 버림. 조각은 저장 · 기록하지 않는다 */
    static String linkOf(Uri u) {
        if (u == null || !"foothold".equals(u.getScheme()) || !"link".equals(u.getHost())) return null;
        String f = u.getEncodedFragment();
        return f != null && LINK.matcher(f).matches() ? f : null;
    }

    private void openLink(Intent intent) {
        if (remote == null) return;   // Capacitor BridgeActivity.load 가 super.onCreate 안에서 onNewIntent 를 부른다. onCreate 끝의 openLink(getIntent()) 가 맡는다
        String f = intent == null ? null : linkOf(intent.getData());
        if (intent != null) intent.setData(null);
        if (f == null) return;
        String server = remote.server();
        if (server != null && RemoteClient.allowed(bridge.getWebView().getUrl(), server)) {
            bridge.getWebView().evaluateJavascript("location.hash='#/link/" + f + "'", null);
        } else {
            bridge.getWebView().loadUrl(bridge.getLocalUrl() + "/?link=" + f);
        }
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
