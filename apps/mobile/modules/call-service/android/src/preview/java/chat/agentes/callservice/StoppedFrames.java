package chat.agentes.callservice;

import android.app.Activity;
import android.app.Application;
import android.content.ContentProvider;
import android.content.ContentValues;
import android.database.Cursor;
import android.net.Uri;
import android.os.Build;
import android.os.Bundle;
import android.os.Handler;
import android.os.Looper;
import android.util.Log;
import android.view.Choreographer;
import android.view.Choreographer.FrameCallback;
import com.facebook.react.internal.ChoreographerProvider;

/**
 * The preview app's frames on an emulator stop 4 s after its last window went away, as Samsung's One UI stops an app's,
 * and go on as one is back: what a call does then is seen without such a phone (.github/scripts/android-calls.sh). Never
 * in the store's app, and nothing on a real phone.
 */
public final class StoppedFrames extends ContentProvider
    implements ChoreographerProvider.Choreographer, Application.ActivityLifecycleCallbacks {
  private static final long AFTER_MS = 4_000;

  private final Handler main = new Handler(Looper.getMainLooper());
  private final Choreographer android = Choreographer.getInstance();
  private final Runnable stop = this::stop;
  private int windows = 0;
  private boolean stopped = false;
  private FrameCallback waiting;

  @Override
  public boolean onCreate() {
    if (!Build.HARDWARE.equals("ranchu") && !Build.HARDWARE.equals("goldfish")) return true;
    ((Application) getContext().getApplicationContext()).registerActivityLifecycleCallbacks(this);
    CallClock.setFrames(this);
    return true;
  }

  @Override
  public synchronized void postFrameCallback(FrameCallback callback) {
    waiting = callback;
    if (!stopped) android.postFrameCallback(callback);
  }

  @Override
  public synchronized void removeFrameCallback(FrameCallback callback) {
    waiting = null;
    android.removeFrameCallback(callback);
  }

  private synchronized void stop() {
    stopped = true;
    if (waiting != null) android.removeFrameCallback(waiting);
    Log.w("StoppedFrames", "no window: frames stop");
  }

  @Override
  public synchronized void onActivityStarted(Activity activity) {
    windows++;
    main.removeCallbacks(stop);
    if (!stopped) return;
    stopped = false;
    if (waiting != null) android.postFrameCallback(waiting);
    Log.w("StoppedFrames", "a window: frames go on");
  }

  @Override
  public void onActivityStopped(Activity activity) {
    if (--windows == 0) main.postDelayed(stop, AFTER_MS);
  }

  @Override
  public void onActivityCreated(Activity activity, Bundle state) {}

  @Override
  public void onActivityResumed(Activity activity) {}

  @Override
  public void onActivityPaused(Activity activity) {}

  @Override
  public void onActivitySaveInstanceState(Activity activity, Bundle state) {}

  @Override
  public void onActivityDestroyed(Activity activity) {}

  @Override
  public Cursor query(Uri uri, String[] columns, String where, String[] with, String order) {
    return null;
  }

  @Override
  public String getType(Uri uri) {
    return null;
  }

  @Override
  public Uri insert(Uri uri, ContentValues values) {
    return null;
  }

  @Override
  public int delete(Uri uri, String where, String[] with) {
    return 0;
  }

  @Override
  public int update(Uri uri, ContentValues values, String where, String[] with) {
    return 0;
  }
}
