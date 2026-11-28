package com.nitroledger.app;

import android.os.Build;

import com.getcapacitor.JSArray;
import com.getcapacitor.JSObject;
import com.getcapacitor.Plugin;
import com.getcapacitor.PluginCall;
import com.getcapacitor.PluginMethod;
import com.getcapacitor.annotation.CapacitorPlugin;

import org.json.JSONArray;
import org.json.JSONObject;

import java.io.BufferedInputStream;
import java.io.ByteArrayOutputStream;
import java.io.IOException;
import java.io.InputStream;
import java.io.OutputStream;
import java.net.DatagramPacket;
import java.net.DatagramSocket;
import java.net.HttpURLConnection;
import java.net.InetSocketAddress;
import java.net.InterfaceAddress;
import java.net.SocketTimeoutException;
import java.net.URL;
import java.net.Inet4Address;
import java.net.InetAddress;
import java.net.NetworkInterface;
import java.net.ServerSocket;
import java.net.Socket;
import java.nio.charset.StandardCharsets;
import java.util.ArrayList;
import java.util.Collections;
import java.util.HashMap;
import java.util.HashSet;
import java.util.List;
import java.util.Map;
import java.util.Set;
import java.util.concurrent.CountDownLatch;
import java.util.concurrent.ExecutorService;
import java.util.concurrent.Executors;
import java.util.concurrent.TimeUnit;
import java.util.concurrent.atomic.AtomicInteger;

/**
 * 局域网同步的「接收端」。
 *
 * 手机 / 平板开一个小 HTTP 服务，同一个 WiFi 下的另一台设备直接连过来：
 *   GET  /a9/ping  → 对面有多少单
 *   GET  /a9/data  → 完整备份 JSON
 *   POST /a9/data?mode=merge|replace  → 把数据推过来
 *
 * 数据本身由 WebView 里的 JS 处理（它才有 localStorage），原生层只做搬运：
 * 收到 POST 时通知 JS，JS 处理完调 respond 回包。
 */
@CapacitorPlugin(name = "LanSync")
public class LanSyncPlugin extends Plugin {

    private static final int READ_TIMEOUT_MS = 20000;
    private static final int RESPOND_TIMEOUT_MS = 15000;

    private ServerSocket server;
    private Thread acceptThread;
    private final ExecutorService pool = Executors.newCachedThreadPool();
    private volatile String payload = "{}";
    private final AtomicInteger seq = new AtomicInteger(0);
    private final Map<Integer, Pending> pending = Collections.synchronizedMap(new HashMap<Integer, Pending>());

    /* UDP 自动发现：接收端在 8767 上应答探针，发送端广播扫一遍 */
    private static final int UDP_PORT = 8767;
    private static final String UDP_PROBE = "A9-DISCOVER?1";
    private DatagramSocket udp;
    private Thread udpThread;

    private static class Pending {
        CountDownLatch latch = new CountDownLatch(1);
        volatile String body = "{}";
        volatile int status = 200;
    }

    /* ───────────── 对外方法 ───────────── */

    @PluginMethod
    public void start(PluginCall call) {
        if (server != null && !server.isClosed()) {
            call.resolve(descOf(server.getLocalPort()));
            return;
        }

        int want = call.getInt("port", 8766);
        ServerSocket ss = null;
        for (int i = 0; i < 12; i++) {
            try {
                ss = new ServerSocket(want + i);
                break;
            } catch (IOException ignore) {
                // 端口被占用，试下一个
            }
        }
        if (ss == null) {
            call.reject("端口都被占用了，换个网络试试");
            return;
        }
        server = ss;
        acceptThread = new Thread(new Runnable() {
            @Override
            public void run() {
                acceptLoop();
            }
        }, "a9-lan-accept");
        acceptThread.setDaemon(true);
        acceptThread.start();
        startUdp();

        call.resolve(descOf(ss.getLocalPort()));
    }

    @PluginMethod
    public void stop(PluginCall call) {
        try {
            if (server != null) server.close();
        } catch (IOException ignore) { }
        server = null;
        pending.clear();
        stopUdp();
        JSObject r = new JSObject();
        r.put("ok", true);
        call.resolve(r);
    }

    /**
     * 代发 HTTP 请求。
     * 安卓 WebView 的页面是 https://localhost，直接 fetch http://192.168.x.x 属于混合内容，
     * 会被系统拦掉（表现为「连不上」）。这里用原生发请求，彻底绕开这条限制。
     */
    @PluginMethod
    public void request(final PluginCall call) {
        final String url = call.getString("url");
        final String method = call.getString("method", "GET");
        final String body = call.getString("body");
        final int timeout = call.getInt("timeout", 8000);
        if (url == null || url.isEmpty()) {
            call.reject("地址为空");
            return;
        }

        pool.execute(new Runnable() {
            @Override
            public void run() {
                HttpURLConnection conn = null;
                try {
                    conn = (HttpURLConnection) new URL(url).openConnection();
                    conn.setRequestMethod(method);
                    conn.setConnectTimeout(timeout);
                    conn.setReadTimeout(timeout);
                    conn.setInstanceFollowRedirects(true);
                    conn.setRequestProperty("Accept", "application/json");
                    if (body != null && !body.isEmpty()) {
                        conn.setDoOutput(true);
                        conn.setRequestProperty("Content-Type", "application/json; charset=utf-8");
                        byte[] bytes = body.getBytes(StandardCharsets.UTF_8);
                        conn.setFixedLengthStreamingMode(bytes.length);
                        OutputStream os = conn.getOutputStream();
                        os.write(bytes);
                        os.flush();
                        os.close();
                    }
                    int code = conn.getResponseCode();
                    InputStream is = code >= 400 ? conn.getErrorStream() : conn.getInputStream();
                    String text = is == null ? "" : readAll(is);
                    JSObject r = new JSObject();
                    r.put("status", code);
                    r.put("body", text);
                    call.resolve(r);
                } catch (Exception e) {
                    call.reject(e.getMessage() == null ? "请求失败" : e.getMessage());
                } finally {
                    if (conn != null) conn.disconnect();
                }
            }
        });
    }

    /* ───────────── UDP 自动发现 ───────────── */

    private String deviceLabel() {
        String m = Build.MODEL == null ? "" : Build.MODEL.trim();
        return m.isEmpty() ? "安卓设备" : m;
    }

    /** 从当前数据里数一下有多少单、多少客户、待收多少 */
    private String payloadSummaryJson() {
        try {
            JSONObject db = new JSONObject(payload);
            JSONArray arr = db.optJSONArray("orders");
            int n = 0;
            HashSet<String> cust = new HashSet<>();
            double due = 0;
            if (arr != null) {
                for (int i = 0; i < arr.length(); i++) {
                    JSONObject o = arr.optJSONObject(i);
                    if (o == null || o.optLong("trashedAt", 0) > 0) continue;
                    n++;
                    cust.add(o.optString("customer", ""));
                    double left = o.optDouble("amount", 0) + o.optDouble("tip", 0) - o.optDouble("received", 0);
                    if (left > 0) due += left;
                }
            }
            JSONObject r = new JSONObject();
            r.put("orders", n);
            r.put("customers", cust.size());
            r.put("due", Math.round(due * 100) / 100.0);
            return r.toString();
        } catch (Exception e) {
            return "{}";
        }
    }

    private List<String> broadcastTargets() {
        List<String> out = new ArrayList<>();
        out.add("255.255.255.255");
        try {
            for (NetworkInterface ni : Collections.list(NetworkInterface.getNetworkInterfaces())) {
                if (!ni.isUp() || ni.isLoopback()) continue;
                for (InterfaceAddress ia : ni.getInterfaceAddresses()) {
                    InetAddress b = ia.getBroadcast();
                    if (b == null) continue;
                    String s = b.getHostAddress();
                    if (!out.contains(s)) out.add(s);
                }
            }
        } catch (Exception ignore) { }
        return out;
    }

    private void startUdp() {
        stopUdp();
        try {
            DatagramSocket ds = new DatagramSocket(null);
            ds.setReuseAddress(true);
            ds.bind(new InetSocketAddress(UDP_PORT));
            ds.setBroadcast(true);
            udp = ds;
            udpThread = new Thread(new Runnable() {
                @Override
                public void run() {
                    byte[] buf = new byte[512];
                    while (udp != null && !udp.isClosed()) {
                        try {
                            DatagramPacket p = new DatagramPacket(buf, buf.length);
                            udp.receive(p);
                            String msg = new String(p.getData(), 0, p.getLength(), StandardCharsets.UTF_8).trim();
                            if (!UDP_PROBE.equals(msg)) continue;
                            int port = (server != null && !server.isClosed()) ? server.getLocalPort() : 8766;
                            String reply = "{\"app\":\"a9\",\"device\":" + JSONObject.quote(deviceLabel())
                                    + ",\"port\":" + port + ",\"summary\":" + payloadSummaryJson() + "}";
                            byte[] out = reply.getBytes(StandardCharsets.UTF_8);
                            udp.send(new DatagramPacket(out, out.length, p.getAddress(), p.getPort()));
                        } catch (Exception e) {
                            if (udp == null || udp.isClosed()) break;
                        }
                    }
                }
            }, "a9-lan-udp");
            udpThread.setDaemon(true);
            udpThread.start();
        } catch (Exception e) {
            /* 端口被占就放弃自动发现，手输地址照样能用 */
            udp = null;
        }
    }

    private void stopUdp() {
        try {
            if (udp != null) udp.close();
        } catch (Exception ignore) { }
        udp = null;
        udpThread = null;
    }

    /** 广播找同一 WiFi 下开着接收的设备 */
    @PluginMethod
    public void discover(final PluginCall call) {
        final int timeout = call.getInt("timeout", 1500);
        pool.execute(new Runnable() {
            @Override
            public void run() {
                DatagramSocket ds = null;
                JSONArray list = new JSONArray();
                HashSet<String> seen = new HashSet<>();
                try {
                    ds = new DatagramSocket();
                    ds.setBroadcast(true);
                    ds.setSoTimeout(200);
                    byte[] probe = UDP_PROBE.getBytes(StandardCharsets.UTF_8);
                    for (String addr : broadcastTargets()) {
                        try {
                            ds.send(new DatagramPacket(probe, probe.length, InetAddress.getByName(addr), UDP_PORT));
                        } catch (Exception ignore) { }
                    }
                    long end = System.currentTimeMillis() + timeout;
                    while (System.currentTimeMillis() < end) {
                        byte[] buf = new byte[1024];
                        DatagramPacket p = new DatagramPacket(buf, buf.length);
                        try {
                            ds.receive(p);
                        } catch (SocketTimeoutException te) {
                            continue;
                        } catch (Exception e) {
                            break;
                        }
                        String ip = p.getAddress().getHostAddress();
                        if (seen.contains(ip)) continue;
                        try {
                            JSONObject o = new JSONObject(new String(p.getData(), 0, p.getLength(), StandardCharsets.UTF_8));
                            if (!"a9".equals(o.optString("app"))) continue;
                            o.put("ip", ip);
                            seen.add(ip);
                            list.put(o);
                        } catch (Exception ignore) { }
                    }
                } catch (Exception e) {
                    /* 没网卡/没权限，返回空列表让用户手输 */
                } finally {
                    if (ds != null) ds.close();
                }
                JSObject r = new JSObject();
                r.put("list", list);
                call.resolve(r);
            }
        });
    }

    private String readAll(InputStream is) throws IOException {
        ByteArrayOutputStream out = new ByteArrayOutputStream();
        byte[] buf = new byte[4096];
        int n;
        while ((n = is.read(buf)) > 0) out.write(buf, 0, n);
        is.close();
        return out.toString("UTF-8");
    }

    @PluginMethod
    public void info(PluginCall call) {
        JSObject r = descOf(server != null && !server.isClosed() ? server.getLocalPort() : 0);
        r.put("running", server != null && !server.isClosed());
        call.resolve(r);
    }

    @PluginMethod
    public void setPayload(PluginCall call) {
        String json = call.getString("json");
        if (json != null) payload = json;
        JSObject r = new JSObject();
        r.put("size", payload.length());
        call.resolve(r);
    }

    @PluginMethod
    public void respond(PluginCall call) {
        int id = call.getInt("requestId", -1);
        Pending p = pending.remove(id);
        if (p == null) {
            JSObject r = new JSObject();
            r.put("ok", false);
            call.resolve(r);
            return;
        }
        p.status = call.getInt("status", 200);
        String body = call.getString("body");
        p.body = body == null ? "{}" : body;
        p.latch.countDown();
        JSObject r = new JSObject();
        r.put("ok", true);
        call.resolve(r);
    }

    /* ───────────── 服务端实现 ───────────── */

    private void acceptLoop() {
        while (server != null && !server.isClosed()) {
            Socket socket = null;
            try {
                socket = server.accept();
            } catch (IOException e) {
                break;
            }
            final Socket s = socket;
            pool.execute(new Runnable() {
                @Override
                public void run() {
                    handle(s);
                }
            });
        }
    }

    private void handle(Socket socket) {
        try {
            socket.setSoTimeout(READ_TIMEOUT_MS);
            InputStream in = new BufferedInputStream(socket.getInputStream());
            OutputStream out = socket.getOutputStream();

            // 读请求头（逐字节读到 \r\n\r\n，避免缓冲区把 body 吃掉）
            ByteArrayOutputStream headBuf = new ByteArrayOutputStream();
            int b;
            int st = 0;
            while ((b = in.read()) != -1) {
                headBuf.write(b);
                if ((st == 0 && b == '\r') || (st == 1 && b == '\n') || (st == 2 && b == '\r') || (st == 3 && b == '\n')) {
                    st++;
                } else {
                    st = (b == '\r') ? 1 : 0;
                }
                if (st == 4) break;
                if (headBuf.size() > 64 * 1024) break;
            }
            String head = headBuf.toString("UTF-8");
            if (head.isEmpty()) return;

            String[] lines = head.split("\r\n");
            String[] first = lines[0].split(" ");
            String method = first.length > 0 ? first[0] : "GET";
            String path = first.length > 1 ? first[1] : "/";
            String purePath = path.split("\\?")[0];
            String query = path.contains("?") ? path.substring(path.indexOf('?') + 1) : "";

            int contentLength = 0;
            for (int i = 1; i < lines.length; i++) {
                String line = lines[i];
                int colon = line.indexOf(':');
                if (colon < 0) continue;
                String name = line.substring(0, colon).trim().toLowerCase();
                if ("content-length".equals(name)) {
                    try {
                        contentLength = Integer.parseInt(line.substring(colon + 1).trim());
                    } catch (NumberFormatException ignore) { }
                }
            }

            if ("OPTIONS".equalsIgnoreCase(method)) {
                writeHead(out, 204, null);
                return;
            }

            if ("/a9/ping".equals(purePath)) {
                writeJson(out, 200, pingJson().toString());
                return;
            }

            if ("/a9/data".equals(purePath) && "GET".equalsIgnoreCase(method)) {
                writeJson(out, 200, payload);
                return;
            }

            if ("/a9/data".equals(purePath) && "POST".equalsIgnoreCase(method)) {
                byte[] bodyBytes = readBody(in, contentLength);
                String bodyText = new String(bodyBytes, StandardCharsets.UTF_8);
                String mode = query.contains("mode=merge") ? "merge" : "replace";

                int id = seq.incrementAndGet();
                Pending p = new Pending();
                pending.put(id, p);

                JSObject ev = new JSObject();
                ev.put("type", "data");
                ev.put("requestId", id);
                ev.put("body", bodyText);
                ev.put("mode", mode);
                notifyListeners("event", ev);

                boolean done = false;
                try {
                    done = p.latch.await(RESPOND_TIMEOUT_MS, TimeUnit.MILLISECONDS);
                } catch (InterruptedException ignore) { }
                if (!done) {
                    pending.remove(id);
                    writeJson(out, 504, "{\"ok\":false,\"error\":\"对方没有响应\"}");
                } else {
                    writeJson(out, p.status, p.body);
                }
                return;
            }

            writeJson(out, 404, "{\"ok\":false,\"error\":\"not found\"}");
        } catch (IOException ignore) {
            // 连接异常直接断开，不影响其他设备
        } finally {
            try { socket.close(); } catch (IOException ignore) { }
        }
    }

    private byte[] readBody(InputStream in, int length) throws IOException {
        if (length <= 0) return new byte[0];
        byte[] buf = new byte[length];
        int read = 0;
        while (read < length) {
            int n = in.read(buf, read, length - read);
            if (n < 0) break;
            read += n;
        }
        if (read == length) return buf;
        byte[] smaller = new byte[read];
        System.arraycopy(buf, 0, smaller, 0, read);
        return smaller;
    }

    private JSONObject pingJson() {
        JSONObject out = new JSONObject();
        int orders = 0;
        int customers = 0;
        double due = 0;
        try {
            JSONObject db = new JSONObject(payload);
            JSONArray arr = db.optJSONArray("orders");
            Set<String> names = new HashSet<String>();
            if (arr != null) {
                for (int i = 0; i < arr.length(); i++) {
                    JSONObject o = arr.optJSONObject(i);
                    if (o == null) continue;
                    if (o.optLong("trashedAt", 0) > 0) continue;
                    orders++;
                    String c = o.optString("customer", "");
                    if (c.length() > 0) names.add(c);
                    double left = o.optDouble("amount", 0) + o.optDouble("tip", 0) - o.optDouble("received", 0);
                    if (left > 0) due += left;
                }
            }
            customers = names.size();
        } catch (Exception ignore) { }

        try {
            out.put("ok", true);
            out.put("app", "a9");
            out.put("device", "安卓");
            JSONObject s = new JSONObject();
            s.put("orders", orders);
            s.put("customers", customers);
            s.put("due", Math.round(due * 100) / 100.0);
            out.put("summary", s);
        } catch (Exception ignore) { }
        return out;
    }

    private void writeJson(OutputStream out, int code, String body) throws IOException {
        byte[] bytes = (body == null ? "{}" : body).getBytes(StandardCharsets.UTF_8);
        writeHead(out, code, bytes);
    }

    private void writeHead(OutputStream out, int code, byte[] bytes) throws IOException {
        StringBuilder sb = new StringBuilder();
        sb.append("HTTP/1.1 ").append(code).append(code == 200 ? " OK" : code == 204 ? " No Content" : " OK").append("\r\n");
        sb.append("Content-Type: application/json; charset=utf-8\r\n");
        sb.append("Access-Control-Allow-Origin: *\r\n");
        sb.append("Access-Control-Allow-Methods: GET,POST,OPTIONS\r\n");
        sb.append("Access-Control-Allow-Headers: Content-Type\r\n");
        sb.append("Content-Length: ").append(bytes == null ? 0 : bytes.length).append("\r\n");
        sb.append("Connection: close\r\n\r\n");
        out.write(sb.toString().getBytes(StandardCharsets.UTF_8));
        if (bytes != null && bytes.length > 0) out.write(bytes);
        out.flush();
    }

    /** 本机在局域网里可能的 IPv4 地址：wlan 优先，跳过点对点/移动数据虚拟接口 */
    private java.util.List<String> localIps() {
        java.util.List<String> out = new java.util.ArrayList<String>();
        try {
            for (NetworkInterface nif : Collections.list(NetworkInterface.getNetworkInterfaces())) {
                if (nif == null || !nif.isUp() || nif.isLoopback()) continue;
                String nm = nif.getName() == null ? "" : nif.getName().toLowerCase();
                // p2p(直连) / rmnet,ccmni(移动数据) / tun(VPN) 都不是要给对方连的地址
                if (nm.startsWith("p2p") || nm.startsWith("rmnet") || nm.startsWith("ccmni")
                        || nm.startsWith("dummy") || nm.startsWith("tun") || nm.startsWith("sit")) {
                    continue;
                }
                for (InetAddress addr : Collections.list(nif.getInetAddresses())) {
                    if (!(addr instanceof Inet4Address) || addr.isLoopbackAddress()) continue;
                    String ip = addr.getHostAddress();
                    if (ip == null) continue;
                    boolean priv = ip.startsWith("192.168.") || ip.startsWith("10.")
                            || ip.matches("172\\.(1[6-9]|2[0-9]|3[01])\\..*");
                    if (!priv) continue;
                    if (nm.startsWith("wlan") || nm.startsWith("wl")) {
                        out.add(0, ip);
                    } else {
                        out.add(ip);
                    }
                }
            }
        } catch (Exception ignore) { }
        if (out.isEmpty()) out.add("127.0.0.1");
        return out;
    }

    private JSObject descOf(int port) {
        JSObject r = new JSObject();
        java.util.List<String> ips = localIps();
        r.put("ip", ips.get(0));
        r.put("port", port);
        JSArray arr = new JSArray();
        for (String ip : ips) {
            arr.put(ip);
        }
        r.put("ips", arr);
        return r;
    }
}
