package android.os;

/** 安卓 Parcel 桩：桌面版不做序列化，只占位让引用它的 class 能加载。 */
public class Parcel {
    public static Parcel obtain() { return new Parcel(); }
    public void recycle() {}
    public void writeString(String val) {}
    public String readString() { return null; }
    public void writeInt(int val) {}
    public int readInt() { return 0; }
    public void writeLong(long val) {}
    public long readLong() { return 0L; }
}
