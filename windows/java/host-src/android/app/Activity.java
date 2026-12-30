package android.app;

import android.content.ComponentName;
import android.content.Context;
import android.content.Intent;
import android.os.Bundle;
import android.view.View;
import android.view.Window;
import android.view.WindowManager;

public class Activity extends Context {
    private final Window window = new Window(this);
    private Intent intent = new Intent();
    private boolean finishing;
    private boolean destroyed;

    protected void onCreate(Bundle savedInstanceState) {
    }

    protected void onStart() {
    }

    protected void onResume() {
    }

    protected void onPause() {
    }

    protected void onStop() {
    }

    protected void onDestroy() {
    }

    public void finish() {
        finishing = true;
        destroyed = true;
    }

    public boolean isFinishing() {
        return finishing;
    }

    public boolean isDestroyed() {
        return destroyed;
    }

    public Window getWindow() {
        return window;
    }

    public WindowManager getWindowManager() {
        return null;
    }

    public void setContentView(View view) {
        window.setContentView(view);
    }

    public void setContentView(int layoutResID) {
    }

    public void setContentView(View view, android.view.ViewGroup.LayoutParams params) {
        window.setContentView(view);
    }

    @SuppressWarnings("unchecked")
    public <T extends View> T findViewById(int id) {
        return null;
    }

    public ComponentName getComponentName() {
        return new ComponentName(getPackageName(), getClass().getName());
    }

    public Intent getIntent() {
        return intent;
    }

    public void setIntent(Intent newIntent) {
        intent = newIntent;
    }

    public int checkSelfPermission(String permission) {
        return android.content.pm.PackageManager.PERMISSION_GRANTED;
    }

    public void requestPermissions(String[] permissions, int requestCode) {
    }

    public void runOnUiThread(Runnable action) {
        if (action != null) new Thread(action, "orange-ui").start();
    }

    public void setTitle(CharSequence title) {
    }

    public void setTitle(int titleId) {
    }

    public void setResult(int resultCode) {
    }

    public void setResult(int resultCode, Intent data) {
    }

    public void startActivityForResult(Intent intent, int requestCode) {
        startActivity(intent);
    }

    public Application getApplication() {
        return ActivityThread.currentApplication();
    }

    public android.content.res.Resources getResources() {
        return super.getResources();
    }
}
