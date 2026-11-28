package com.tin.headless;

import javax.swing.JPanel;
import javax.swing.JRootPane;
import java.awt.Component;
import java.awt.Container;
import java.awt.Dialog;
import java.awt.Font;
import java.awt.event.WindowListener;

public class SafeDialog extends JPanel {
    private final JRootPane rootPane = new JRootPane();
    private String title = "";

    public SafeDialog() {
        super();
    }

    public SafeDialog(SafeFrame owner) {
        super();
    }

    public SafeDialog(SafeFrame owner, String title, Dialog.ModalityType modalityType) {
        super();
        this.title = title;
    }

    public SafeDialog(Component owner, String title, Dialog.ModalityType modalityType) {
        super();
        this.title = title;
    }

    public Container getContentPane() {
        return this;
    }

    @Override
    public JRootPane getRootPane() {
        return rootPane;
    }

    public void setFont(Font f) {
        super.setFont(f);
    }

    public void setTitle(String title) { this.title = title; }
    public String getTitle() { return this.title; }
    public void setSize(int w, int h) { super.setSize(w, h); }
    public void setResizable(boolean r) {}
    public void setDefaultCloseOperation(int op) {}
    public void setLocationRelativeTo(Component c) {}
    public void setModal(boolean b) {}
    public void pack() {}
    public void setVisible(boolean b) {}
    public void dispose() {}
    public void addWindowListener(WindowListener l) {}
    public void removeWindowListener(WindowListener l) {}
}
