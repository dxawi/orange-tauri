package android.os;

public class Message {
    public int what;
    public int arg1;
    public int arg2;
    public Object obj;
    private Handler target;

    public static Message obtain() { return new Message(); }
    public static Message obtain(Handler h) { Message m = new Message(); m.target = h; return m; }
    public static Message obtain(Handler h, int what) { Message m = obtain(h); m.what = what; return m; }
    public static Message obtain(Handler h, int what, Object obj) { Message m = obtain(h, what); m.obj = obj; return m; }
    public Handler getTarget() { return target; }
    public void setTarget(Handler target) { this.target = target; }
    public boolean sendToTarget() { return target != null && target.sendMessage(this); }
    public void recycle() {}
}
