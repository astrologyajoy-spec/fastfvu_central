package com.tin.headless;

import java.io.File;
import java.net.URI;

public class SafeDesktop {
    private static final SafeDesktop INSTANCE = new SafeDesktop();

    public static boolean isDesktopSupported() {
        return false;
    }

    public static SafeDesktop getDesktop() {
        return INSTANCE;
    }

    public void browse(URI uri) {}
    public void open(File file) {}
}
