package com.nitroledger.app;

import android.graphics.Color;
import android.os.Bundle;
import android.webkit.WebSettings;
import android.webkit.WebView;

import androidx.core.view.WindowCompat;
import androidx.core.view.WindowInsetsControllerCompat;

import com.getcapacitor.BridgeActivity;

public class MainActivity extends BridgeActivity {

    private static final String BG = "#06080C";

    @Override
    public void onCreate(Bundle savedInstanceState) {
        // 自定义插件必须在 super.onCreate 之前注册，否则不会进入 bridge
        registerPlugin(SaveToAlbumPlugin.class);
        registerPlugin(LanSyncPlugin.class);
        super.onCreate(savedInstanceState);

        // 沉浸式：内容铺到状态栏 / 导航栏下面
        WindowCompat.setDecorFitsSystemWindows(getWindow(), false);
        getWindow().setStatusBarColor(Color.TRANSPARENT);
        getWindow().setNavigationBarColor(Color.TRANSPARENT);

        WindowInsetsControllerCompat controller =
                WindowCompat.getInsetsController(getWindow(), getWindow().getDecorView());
        if (controller != null) {
            // 深色底 → 状态栏图标用白色
            controller.setAppearanceLightStatusBars(false);
            controller.setAppearanceLightNavigationBars(false);
        }

        // WebView 自身底色去掉纯白，避免打开弹层时闪白
        if (getBridge() != null) {
            WebView webView = getBridge().getWebView();
            if (webView != null) {
                webView.setBackgroundColor(Color.parseColor(BG));
                // 当成本地 App：关掉 WebView 的缩放（双指捏合不再放大）
                WebSettings ws = webView.getSettings();
                ws.setSupportZoom(false);
                ws.setBuiltInZoomControls(false);
                ws.setDisplayZoomControls(false);
                ws.setTextZoom(100);
                webView.setInitialScale(0);
            }
        }
    }
}
