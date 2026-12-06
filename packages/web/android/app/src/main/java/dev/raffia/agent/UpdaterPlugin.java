package dev.raffia.agent;

import android.app.DownloadManager;
import android.content.ActivityNotFoundException;
import android.content.Context;
import android.content.Intent;
import android.database.Cursor;
import android.net.Uri;
import android.os.Build;
import android.os.Environment;
import android.os.Handler;
import android.os.Looper;
import android.provider.Settings;

import androidx.core.content.FileProvider;

import com.getcapacitor.JSObject;
import com.getcapacitor.Plugin;
import com.getcapacitor.PluginCall;
import com.getcapacitor.PluginMethod;
import com.getcapacitor.annotation.CapacitorPlugin;

import java.io.File;

/**
 * Updates of the phone app (web side: src/mobileUpdate.ts).
 * download(): fetches the release APK with Android's download manager into the app's own folder
 * (no storage permission needed) and reports progress. install(): opens Android's "Install this update?"
 * screen; when "install unknown apps" is off for Raffia it opens that settings page instead.
 * Android never installs silently for apps outside the Play Store: the last tap is the user's.
 */
@CapacitorPlugin(name = "RaffiaUpdater")
public class UpdaterPlugin extends Plugin {
    private static final String DIR = "updates";
    private static final long POLL_MS = 500;

    private final Handler handler = new Handler(Looper.getMainLooper());
    private long downloadId = -1;
    private PluginCall pending;
    private File target;

    @PluginMethod
    public void download(PluginCall call) {
        String url = call.getString("url", "");
        String name = call.getString("fileName", "raffia-update.apk");
        String title = call.getString("title", "Raffia Agent");
        // Only release assets from GitHub (the download manager follows the redirect to its file host)
        if (url == null || !url.startsWith("https://github.com/") || !url.toLowerCase().endsWith(".apk")) {
            call.reject("Invalid update link");
            return;
        }
        if (name == null || !name.matches("[A-Za-z0-9._-]+\\.apk")) name = "raffia-update.apk";
        Context ctx = getContext();
        DownloadManager dm = (DownloadManager) ctx.getSystemService(Context.DOWNLOAD_SERVICE);
        if (dm == null) {
            call.reject("Download manager not available");
            return;
        }
        stopRunning(dm);

        File dir = new File(ctx.getExternalFilesDir(Environment.DIRECTORY_DOWNLOADS), DIR);
        if (!dir.exists() && !dir.mkdirs()) {
            call.reject("Cannot create the download folder");
            return;
        }
        // Old update files are not needed any more
        File[] old = dir.listFiles();
        if (old != null) for (File f : old) f.delete();
        target = new File(dir, name);

        DownloadManager.Request req = new DownloadManager.Request(Uri.parse(url));
        req.setTitle(title);
        req.setMimeType("application/vnd.android.package-archive");
        req.setNotificationVisibility(DownloadManager.Request.VISIBILITY_VISIBLE);
        req.setDestinationUri(Uri.fromFile(target));
        try {
            downloadId = dm.enqueue(req);
        } catch (Exception e) {
            call.reject(e.getMessage() != null ? e.getMessage() : "Download failed");
            return;
        }
        call.setKeepAlive(true);
        pending = call;
        handler.postDelayed(this::poll, POLL_MS);
    }

    private void poll() {
        if (pending == null || downloadId < 0) return;
        DownloadManager dm = (DownloadManager) getContext().getSystemService(Context.DOWNLOAD_SERVICE);
        if (dm == null) {
            finish(null, "Download manager not available");
            return;
        }
        Cursor c = null;
        try {
            c = dm.query(new DownloadManager.Query().setFilterById(downloadId));
            if (c == null || !c.moveToFirst()) {
                finish(null, "Download cancelled");
                return;
            }
            int status = c.getInt(c.getColumnIndexOrThrow(DownloadManager.COLUMN_STATUS));
            long done = c.getLong(c.getColumnIndexOrThrow(DownloadManager.COLUMN_BYTES_DOWNLOADED_SO_FAR));
            long total = c.getLong(c.getColumnIndexOrThrow(DownloadManager.COLUMN_TOTAL_SIZE_BYTES));
            if (status == DownloadManager.STATUS_SUCCESSFUL) {
                finish(target, null);
                return;
            }
            if (status == DownloadManager.STATUS_FAILED) {
                int reason = c.getInt(c.getColumnIndexOrThrow(DownloadManager.COLUMN_REASON));
                dm.remove(downloadId);
                finish(null, "Download failed (" + reason + ")");
                return;
            }
            if (total > 0) {
                JSObject p = new JSObject();
                p.put("percent", (int) Math.min(100, done * 100 / total));
                notifyListeners("progress", p);
            }
        } catch (Exception e) {
            finish(null, e.getMessage() != null ? e.getMessage() : "Download failed");
            return;
        } finally {
            if (c != null) c.close();
        }
        handler.postDelayed(this::poll, POLL_MS);
    }

    private void finish(File file, String error) {
        PluginCall call = pending;
        pending = null;
        downloadId = -1;
        if (call == null) return;
        if (file != null && file.exists()) {
            JSObject r = new JSObject();
            r.put("path", file.getAbsolutePath());
            call.resolve(r);
        } else {
            call.reject(error != null ? error : "Download failed");
        }
        call.release(getBridge());
    }

    private void stopRunning(DownloadManager dm) {
        handler.removeCallbacksAndMessages(null);
        if (downloadId >= 0) dm.remove(downloadId);
        if (pending != null) finish(null, "Download cancelled");
    }

    @PluginMethod
    public void cancel(PluginCall call) {
        DownloadManager dm = (DownloadManager) getContext().getSystemService(Context.DOWNLOAD_SERVICE);
        if (dm != null) stopRunning(dm);
        call.resolve();
    }

    @PluginMethod
    public void install(PluginCall call) {
        Context ctx = getContext();
        String path = call.getString("path", "");
        File dir = new File(ctx.getExternalFilesDir(Environment.DIRECTORY_DOWNLOADS), DIR);
        File file = path == null ? null : new File(path);
        // Only an APK this plugin downloaded
        if (file == null || !file.exists() || !dir.equals(file.getParentFile())) {
            call.reject("The update file is gone; download it again");
            return;
        }
        JSObject r = new JSObject();
        if (Build.VERSION.SDK_INT >= Build.VERSION_CODES.O && !ctx.getPackageManager().canRequestPackageInstalls()) {
            // "Install unknown apps" is off for Raffia: open its switch, the user taps Install again afterwards
            Intent s = new Intent(Settings.ACTION_MANAGE_UNKNOWN_APP_SOURCES, Uri.parse("package:" + ctx.getPackageName()));
            s.addFlags(Intent.FLAG_ACTIVITY_NEW_TASK);
            try {
                ctx.startActivity(s);
            } catch (ActivityNotFoundException ignored) {
                // very old / unusual phones: the install screen below asks itself
            }
            r.put("started", false);
            r.put("needsPermission", true);
            call.resolve(r);
            return;
        }
        Uri uri = FileProvider.getUriForFile(ctx, ctx.getPackageName() + ".fileprovider", file);
        Intent i = new Intent(Intent.ACTION_VIEW);
        i.setDataAndType(uri, "application/vnd.android.package-archive");
        i.addFlags(Intent.FLAG_GRANT_READ_URI_PERMISSION | Intent.FLAG_ACTIVITY_NEW_TASK);
        try {
            ctx.startActivity(i);
        } catch (ActivityNotFoundException e) {
            call.reject("No installer found on this phone");
            return;
        }
        r.put("started", true);
        call.resolve(r);
    }

    @Override
    protected void handleOnDestroy() {
        handler.removeCallbacksAndMessages(null);
        super.handleOnDestroy();
    }
}
