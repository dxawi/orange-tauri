package android.content;

import java.util.ArrayList;
import java.util.List;

public class IntentFilter {
    private final List<String> actions = new ArrayList<>();
    private final List<String> categories = new ArrayList<>();
    private final List<String> schemes = new ArrayList<>();

    public IntentFilter() {
    }

    public IntentFilter(String action) {
        addAction(action);
    }

    public void addAction(String action) {
        if (action != null) actions.add(action);
    }

    public boolean hasAction(String action) {
        return actions.contains(action);
    }

    public int countActions() {
        return actions.size();
    }

    public String getAction(int index) {
        return actions.get(index);
    }

    public void addCategory(String category) {
        if (category != null) categories.add(category);
    }

    public void addDataScheme(String scheme) {
        if (scheme != null) schemes.add(scheme);
    }

    public boolean hasDataScheme(String scheme) {
        return schemes.contains(scheme);
    }

    public void addDataType(String type) {
    }

    public int getPriority() {
        return 0;
    }

    public void setPriority(int priority) {
    }
}
