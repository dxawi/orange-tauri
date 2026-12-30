package android.os;

import java.util.ArrayList;
import java.util.HashMap;
import java.util.Map;
import java.util.Set;

public class Bundle {
    private final Map<String, Object> map = new HashMap<>();

    public Bundle() {
    }

    public Bundle(Bundle b) {
        if (b != null) map.putAll(b.map);
    }

    public void putString(String key, String value) { map.put(key, value); }
    public String getString(String key) { Object v = map.get(key); return v == null ? null : String.valueOf(v); }
    public String getString(String key, String def) { String v = getString(key); return v == null ? def : v; }
    public void putInt(String key, int value) { map.put(key, value); }
    public int getInt(String key) { return getInt(key, 0); }
    public int getInt(String key, int def) { Object v = map.get(key); return v instanceof Number ? ((Number) v).intValue() : def; }
    public void putLong(String key, long value) { map.put(key, value); }
    public long getLong(String key) { return getLong(key, 0L); }
    public long getLong(String key, long def) { Object v = map.get(key); return v instanceof Number ? ((Number) v).longValue() : def; }
    public void putBoolean(String key, boolean value) { map.put(key, value); }
    public boolean getBoolean(String key) { return getBoolean(key, false); }
    public boolean getBoolean(String key, boolean def) { Object v = map.get(key); return v instanceof Boolean ? (Boolean) v : def; }
    public void putFloat(String key, float value) { map.put(key, value); }
    public float getFloat(String key, float def) { Object v = map.get(key); return v instanceof Number ? ((Number) v).floatValue() : def; }
    public void putDouble(String key, double value) { map.put(key, value); }
    public double getDouble(String key, double def) { Object v = map.get(key); return v instanceof Number ? ((Number) v).doubleValue() : def; }
    public void putStringArrayList(String key, ArrayList<String> value) { map.put(key, value); }
    @SuppressWarnings("unchecked")
    public ArrayList<String> getStringArrayList(String key) { Object v = map.get(key); return v instanceof ArrayList ? (ArrayList<String>) v : null; }
    public void putParcelable(String key, Parcelable value) { map.put(key, value); }
    @SuppressWarnings("unchecked")
    public <T extends Parcelable> T getParcelable(String key) { return (T) map.get(key); }
    public void putSerializable(String key, java.io.Serializable value) { map.put(key, value); }
    public java.io.Serializable getSerializable(String key) { Object v = map.get(key); return v instanceof java.io.Serializable ? (java.io.Serializable) v : null; }
    public Object get(String key) { return map.get(key); }
    public boolean containsKey(String key) { return map.containsKey(key); }
    public void remove(String key) { map.remove(key); }
    public void clear() { map.clear(); }
    public int size() { return map.size(); }
    public boolean isEmpty() { return map.isEmpty(); }
    public Set<String> keySet() { return map.keySet(); }
}
