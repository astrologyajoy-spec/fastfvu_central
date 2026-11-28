package com.tin.headless;

import javax.swing.JMenuBar;
import javax.swing.JPanel;
import java.awt.Component;
import java.awt.Container;
import java.awt.Image;
import java.awt.event.WindowListener;

public class SafeFrame extends JPanel {
    private String title = "";

    public SafeFrame() {
        super();
    }

    public Container getContentPane() {
        return this;
    }

    public void setContentPane(Container c) {}
    public void setTitle(String title) { this.title = title; }
    public String getTitle() { return this.title; }
    public void setIconImage(Image image) {}
    public void setResizable(boolean resizable) {}
    public void setDefaultCloseOperation(int operation) {}
    public void setLocationRelativeTo(Component c) {}
    public void pack() {}
    public void setVisible(boolean b) {}
    public void dispose() {}
    public void setJMenuBar(JMenuBar menubar) {}
    public void addWindowListener(WindowListener l) {}
    public void removeWindowListener(WindowListener l) {}
    public void setState(int state) {}
    public void setExtendedState(int state) {}
}
