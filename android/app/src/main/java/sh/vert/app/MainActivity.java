package sh.vert.app;

import android.os.Bundle;
import android.webkit.WebResourceRequest;
import android.webkit.WebResourceResponse;
import android.webkit.WebView;
import androidx.activity.EdgeToEdge;
import com.getcapacitor.Bridge;
import com.getcapacitor.BridgeActivity;
import com.getcapacitor.BridgeWebViewClient;
import java.util.HashMap;
import java.util.Map;

public class MainActivity extends BridgeActivity {

    @Override
    protected void onCreate(Bundle savedInstanceState) {
        registerPlugin(FileSaverPlugin.class);
        super.onCreate(savedInstanceState);
        EdgeToEdge.enable(this);

        // VERT's wasm engines (ffmpeg multi-thread, wasm-vips, vectorizer) need
        // SharedArrayBuffer, which needs cross-origin isolation. On the web a
        // service worker adds these headers; in the app we add them natively
        // to every locally served file instead.
        final Bridge b = getBridge();
        b.setWebViewClient(
            new BridgeWebViewClient(b) {
                @Override
                public WebResourceResponse shouldInterceptRequest(WebView view, WebResourceRequest request) {
                    WebResourceResponse res = super.shouldInterceptRequest(view, request);
                    if (res != null) {
                        Map<String, String> headers = new HashMap<>();
                        if (res.getResponseHeaders() != null) headers.putAll(res.getResponseHeaders());
                        headers.put("Cross-Origin-Opener-Policy", "same-origin");
                        headers.put("Cross-Origin-Embedder-Policy", "credentialless");
                        headers.put("Cross-Origin-Resource-Policy", "cross-origin");
                        res.setResponseHeaders(headers);
                    }
                    return res;
                }
            }
        );
    }
}
