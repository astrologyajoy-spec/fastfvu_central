package com.tin.headless;

import java.io.ByteArrayOutputStream;
import java.io.DataInputStream;
import java.io.DataOutputStream;
import java.io.ByteArrayInputStream;
import java.io.IOException;
import java.io.InputStream;
import java.net.URL;
import java.net.URLClassLoader;
import java.nio.charset.StandardCharsets;

/**
 * Child-first URLClassLoader that:
 * 1. Preserves offline ProxyValidator/VersionValidator stubs from parent classpath.
 * 2. Rewrites only UTF-8 Swing frame/dialog/option-pane references in com.tin.FVU.*
 *    so Govt TDS FVU JAR runs 100% natively in pure headless Java (-Djava.awt.headless=true)
 *    without requiring Xvfb, xauth, or X11 display libraries.
 */
public class HeadlessClassLoader extends URLClassLoader {
    public HeadlessClassLoader(URL[] urls, ClassLoader parent) {
        super(urls, parent);
    }

    @Override
    protected synchronized Class<?> loadClass(String name, boolean resolve) throws ClassNotFoundException {
        Class<?> c = findLoadedClass(name);
        if (c != null) {
            if (resolve) resolveClass(c);
            return c;
        }

        // Keep offline stubs, headless shims, and JDK/system classes from parent
        if (name.equals("com.tin.tds.ProxyValidator")
                || name.equals("com.tin.tds.VersionValidator")
                || name.startsWith("com.tin.headless.")
                || name.startsWith("java.")
                || name.startsWith("javax.")
                || name.startsWith("sun.")
                || name.startsWith("jdk.")
                || name.startsWith("org.ietf.")
                || name.startsWith("org.omg.")
                || name.startsWith("org.w3c.")
                || name.startsWith("org.xml.")) {
            return super.loadClass(name, resolve);
        }

        try {
            if (name.startsWith("com.tin.FVU.")) {
                c = loadPatchedFvuClass(name);
            } else {
                c = findClass(name);
            }
            if (resolve) resolveClass(c);
            return c;
        } catch (ClassNotFoundException e) {
            return super.loadClass(name, resolve);
        }
    }

    private Class<?> loadPatchedFvuClass(String name) throws ClassNotFoundException {
        String path = name.replace('.', '/') + ".class";
        URL url = findResource(path);
        if (url == null) {
            throw new ClassNotFoundException(name);
        }
        try (InputStream is = url.openStream()) {
            byte[] raw = is.readAllBytes();
            byte[] patched = rewriteConstantPool(raw);
            return defineClass(name, patched, 0, patched.length);
        } catch (IOException e) {
            throw new ClassNotFoundException(name, e);
        }
    }

    private static String transformUtf8(String s) {
        if (!s.contains("JFrame") && !s.contains("JDialog") && !s.contains("JOptionPane")
                && !s.contains("Desktop") && !s.contains("java/awt/Window") && !s.contains("java/awt/Frame")) {
            return s;
        }
        String r = s;
        r = r.replace("javax/swing/JFrame", "com/tin/headless/SafeFrame");
        r = r.replace("javax/swing/JDialog", "com/tin/headless/SafeDialog");
        r = r.replace("javax/swing/JOptionPane", "com/tin/headless/SafeOptionPane");
        r = r.replace("java/awt/Desktop", "com/tin/headless/SafeDesktop");
        r = r.replace("(Ljava/awt/Window;", "(Lcom/tin/headless/SafeFrame;");
        r = r.replace("(Ljava/awt/Frame;", "(Lcom/tin/headless/SafeFrame;");
        return r;
    }

    private static byte[] rewriteConstantPool(byte[] raw) throws IOException {
        DataInputStream in = new DataInputStream(new ByteArrayInputStream(raw));
        ByteArrayOutputStream baos = new ByteArrayOutputStream(raw.length + 256);
        DataOutputStream out = new DataOutputStream(baos);

        int magic = in.readInt();
        int minor = in.readUnsignedShort();
        int major = in.readUnsignedShort();
        int cpCount = in.readUnsignedShort();

        out.writeInt(magic);
        out.writeShort(minor);
        out.writeShort(major);
        out.writeShort(cpCount);

        for (int i = 1; i < cpCount; i++) {
            int tag = in.readUnsignedByte();
            out.writeByte(tag);
            switch (tag) {
                case 1: { // Utf8
                    int len = in.readUnsignedShort();
                    byte[] bytes = new byte[len];
                    in.readFully(bytes);
                    String str = new String(bytes, StandardCharsets.UTF_8);
                    String replaced = transformUtf8(str);
                    byte[] outBytes = replaced.equals(str) ? bytes : replaced.getBytes(StandardCharsets.UTF_8);
                    out.writeShort(outBytes.length);
                    out.write(outBytes);
                    break;
                }
                case 3: // Integer
                case 4: // Float
                    copyBytes(in, out, 4);
                    break;
                case 5: // Long
                case 6: // Double
                    copyBytes(in, out, 8);
                    i++; // takes two slots
                    break;
                case 7: // Class
                case 8: // String
                case 16: // MethodType
                case 19: // Module
                case 20: // Package
                    copyBytes(in, out, 2);
                    break;
                case 9:  // Fieldref
                case 10: // Methodref
                case 11: // InterfaceMethodref
                case 12: // NameAndType
                case 17: // Dynamic
                case 18: // InvokeDynamic
                    copyBytes(in, out, 4);
                    break;
                case 15: // MethodHandle
                    copyBytes(in, out, 3);
                    break;
                default:
                    throw new IOException("Unknown constant pool tag: " + tag);
            }
        }

        byte[] rest = in.readAllBytes();
        out.write(rest);
        out.flush();
        return baos.toByteArray();
    }

    private static void copyBytes(DataInputStream in, DataOutputStream out, int count) throws IOException {
        byte[] buf = new byte[count];
        in.readFully(buf);
        out.write(buf);
    }
}
