package com.tin.headless;

import java.awt.Component;
import java.util.ArrayList;
import java.util.Collections;
import java.util.List;

public class SafeOptionPane {
    public static final int YES_OPTION = 0;
    public static final int NO_OPTION = 1;
    public static final int CANCEL_OPTION = 2;
    public static final int OK_OPTION = 0;
    public static final int CLOSED_OPTION = -1;
    public static final int YES_NO_OPTION = 0;
    public static final int INFORMATION_MESSAGE = 1;
    public static final int ERROR_MESSAGE = 0;
    public static final int WARNING_MESSAGE = 2;

    private static final List<String> capturedMessages = Collections.synchronizedList(new ArrayList<>());

    public static void clearMessages() {
        capturedMessages.clear();
    }

    public static List<String> getMessages() {
        return new ArrayList<>(capturedMessages);
    }

    private static void record(Object message) {
        if (message == null) return;
        String text = String.valueOf(message).replaceAll("<[^>]+>", " ").replaceAll("\\s+", " ").trim();
        if (!text.isEmpty()) {
            capturedMessages.add(text);
            System.err.println("[FVU Dialog] " + text);
        }
    }

    public static void showMessageDialog(Component parent, Object message) {
        record(message);
    }

    public static void showMessageDialog(Component parent, Object message, String title, int messageType) {
        record(message);
    }

    public static int showConfirmDialog(Component parent, Object message) {
        record(message);
        return YES_OPTION;
    }

    public static int showConfirmDialog(Component parent, Object message, String title, int optionType) {
        record(message);
        return YES_OPTION;
    }

    public static int showConfirmDialog(Component parent, Object message, String title, int optionType, int messageType) {
        record(message);
        return YES_OPTION;
    }
}
