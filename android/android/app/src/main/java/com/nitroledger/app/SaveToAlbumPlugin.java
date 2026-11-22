package com.nitroledger.app;

import android.Manifest;
import android.content.ContentResolver;
import android.content.ContentValues;
import android.net.Uri;
import android.os.Build;
import android.os.Environment;
import android.provider.MediaStore;
import android.util.Base64;

import com.getcapacitor.JSObject;
import com.getcapacitor.PermissionState;
import com.getcapacitor.Plugin;
import com.getcapacitor.PluginCall;
import com.getcapacitor.PluginMethod;
import com.getcapacitor.annotation.CapacitorPlugin;
import com.getcapacitor.annotation.Permission;
import com.getcapacitor.annotation.PermissionCallback;

import java.io.OutputStream;

/**
 * 把 base64 图片写进系统相册（Pictures/A9代驾小助手）。
 * 不用第三方插件：Android 10+ 走 MediaStore 无需权限，10 以下才申请写外部存储。
 */
@CapacitorPlugin(
    name = "SaveToAlbum",
    permissions = {
        @Permission(strings = { Manifest.permission.WRITE_EXTERNAL_STORAGE }, alias = "storage")
    }
)
public class SaveToAlbumPlugin extends Plugin {

    private static final String ALBUM = "A9代驾小助手";

    @PluginMethod
    public void save(PluginCall call) {
        if (Build.VERSION.SDK_INT < Build.VERSION_CODES.Q
                && getPermissionState("storage") != PermissionState.GRANTED) {
            requestPermissionForAlias("storage", call, "storageCallback");
            return;
        }
        doSave(call);
    }

    @PermissionCallback
    private void storageCallback(PluginCall call) {
        if (getPermissionState("storage") == PermissionState.GRANTED) {
            doSave(call);
        } else {
            call.reject("没有存储权限，无法保存到相册");
        }
    }

    private void doSave(PluginCall call) {
        String b64 = call.getString("data");
        String filename = call.getString("filename", "A9_" + System.currentTimeMillis() + ".png");
        if (b64 == null || b64.isEmpty()) {
            call.reject("图片数据为空");
            return;
        }
        int comma = b64.indexOf(',');
        if (b64.startsWith("data:") && comma > 0) {
            b64 = b64.substring(comma + 1);
        }

        try {
            byte[] bytes = Base64.decode(b64, Base64.DEFAULT);
            ContentResolver cr = getContext().getContentResolver();
            ContentValues cv = new ContentValues();
            cv.put(MediaStore.MediaColumns.DISPLAY_NAME, filename);
            cv.put(MediaStore.MediaColumns.MIME_TYPE, "image/png");
            if (Build.VERSION.SDK_INT >= Build.VERSION_CODES.Q) {
                cv.put(MediaStore.MediaColumns.RELATIVE_PATH, Environment.DIRECTORY_PICTURES + "/" + ALBUM);
                cv.put(MediaStore.MediaColumns.IS_PENDING, 1);
            }

            Uri uri = cr.insert(MediaStore.Images.Media.EXTERNAL_CONTENT_URI, cv);
            if (uri == null) {
                call.reject("创建相册文件失败（存储空间或权限问题）");
                return;
            }

            OutputStream os = cr.openOutputStream(uri);
            if (os == null) {
                call.reject("写入相册失败");
                return;
            }
            os.write(bytes);
            os.flush();
            os.close();

            if (Build.VERSION.SDK_INT >= Build.VERSION_CODES.Q) {
                ContentValues done = new ContentValues();
                done.put(MediaStore.MediaColumns.IS_PENDING, 0);
                cr.update(uri, done, null, null);
            }

            JSObject ret = new JSObject();
            ret.put("uri", uri.toString());
            ret.put("album", ALBUM);
            call.resolve(ret);
        } catch (Exception e) {
            call.reject(e.getMessage() == null ? "保存到相册失败" : e.getMessage());
        }
    }
}
