package android.content;

import java.util.HashMap;
import java.util.Map;
import java.util.Set;

public class ContentValues {
    private final Map<String, Object> values = new HashMap<>();

    public ContentValues() {
    }

    public void put(String key, String value) { values.put(key, value); }
    public void put(String key, Integer value) { values.put(key, value); }
    public void put(String key, Long value) { values.put(key, value); }
    public void put(String key, Boolean value) { values.put(key, value); }
    public void put(String key, Float value) { values.put(key, value); }
    public void put(String key, Double value) { values.put(key, value); }
    public void put(String key, byte[] value) { values.put(key, value); }
    public void putNull(String key) { values.put(key, null); }
    public Object get(String key) { return values.get(key); }
    public String getAsString(String key) { Object v = values.get(key); return v == null ? null : String.valueOf(v); }
    public Integer getAsInteger(String key) { Object v = values.get(key); return v instanceof Number ? ((Number) v).intValue() : null; }
    public boolean containsKey(String key) { return values.containsKey(key); }
    public Set<String> keySet() { return values.keySet(); }
    public int size() { return values.size(); }
    public void clear() { values.clear(); }
    public void remove(String key) { values.remove(key); }
}
