package android.content.res;

import android.util.AttributeSet;

public interface XmlResourceParser extends AttributeSet {
    int START_DOCUMENT = 0;
    int END_DOCUMENT = 1;
    int START_TAG = 2;
    int END_TAG = 3;
    int TEXT = 4;

    int next() throws Exception;

    int nextToken() throws Exception;

    String getName();

    String getText();

    int getEventType();

    int getDepth();

    void close();
}
