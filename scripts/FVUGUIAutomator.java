import javax.swing.*;
import javax.swing.text.JTextComponent;
import java.awt.*;
import java.awt.event.ActionEvent;
import java.awt.event.ActionListener;
import java.io.*;
import java.lang.reflect.Method;
import java.net.URL;
import java.nio.file.*;
import java.util.ArrayList;
import java.util.Comparator;
import java.util.List;
import java.util.regex.Matcher;
import java.util.regex.Pattern;
import com.tin.headless.HeadlessClassLoader;
import com.tin.headless.SafeOptionPane;

/**
 * FastFVU Central - Govt NSDL/Protean FVU JAR Automation Runner
 *
 * Solves all known blockers in TDS_STANDALONE_FVU_x.y.jar:
 *  1. Stages files with NSDL-compliant short filenames (<=12 chars .txt, <=25 chars .csi, no '_' or spaces).
 *  2. Supplies the exact 6/7 CLI arguments expected by com.tin.FVU.FVU.main(String[] args),
 *     including the exact JAR FVU version (e.g., "1.2") so "Incorrect FVU Version of JAR" never triggers.
 *  3. Runs a background Swing dialog dismisser daemon inside Xvfb so JOptionPane.showMessageDialog()
 *     never blocks headless execution.
 *  4. Falls back to Swing GUI field-population + Validate-button click if CLI mode is rejected by a JAR variant.
 *  5. Copies generated output (.fvu / .err / .html) back to the caller's expected target paths.
 */
public class FVUGUIAutomator {
    private static volatile boolean stopMonitor = false;
    private static final List<String> dialogMessages = new ArrayList<>();

    public static void main(String[] args) {
        if (args.length < 3) {
            System.err.println("Usage: java FVUGUIAutomator <txtPath> <errPath> [fvuPath] <csiPathOr0> [fvuVersion]");
            System.exit(1);
        }

        final PrintStream origOut = System.out;
        final PrintStream origErr = System.err;

        // Support both 3-arg legacy signature and 4/5-arg signature
        final String rawTxtPath = args[0];
        final String rawErrPath = args[1];
        final String rawFvuPath;
        final String rawCsiPath;
        final String explicitVersion;

        if (args.length >= 4 && (args[2].toLowerCase().endsWith(".fvu") || args[2].contains(File.separator) || args[2].contains("/"))) {
            rawFvuPath = args[2];
            rawCsiPath = args[3];
            explicitVersion = args.length >= 5 ? args[4] : "";
        } else {
            rawFvuPath = rawErrPath.replaceAll("\\.err$", ".fvu");
            rawCsiPath = args[2];
            explicitVersion = args.length >= 4 ? args[3] : "";
        }

        File origTxtFile = new File(rawTxtPath).getAbsoluteFile();
        File origErrFile = new File(rawErrPath).getAbsoluteFile();
        File origFvuFile = new File(rawFvuPath).getAbsoluteFile();
        File workDir = origErrFile.getParentFile() != null ? origErrFile.getParentFile() : origTxtFile.getParentFile();
        if (workDir == null) workDir = new File(".").getAbsoluteFile();
        workDir.mkdirs();

        // NSDL FVU strictly requires:
        // - Input TXT filename <= 12 chars (including .txt), lowercase .txt, NO '_', space, or special chars
        // - CSI filename <= 25 chars (including .csi), lowercase .csi, NO '_', space, or special chars
        File stagedTxtFile = new File(workDir, "input.txt");
        File stagedErrFile = new File(workDir, "input.err");
        File stagedFvuFile = new File(workDir, "input.fvu");
        File stagedCsiFile = null;

        try {
            if (!origTxtFile.exists()) {
                origErr.println("[FVU Runner] Input .txt file not found: " + origTxtFile.getAbsolutePath());
                System.exit(1);
            }

            if (!origTxtFile.getCanonicalPath().equals(stagedTxtFile.getCanonicalPath())) {
                Files.copy(origTxtFile.toPath(), stagedTxtFile.toPath(), StandardCopyOption.REPLACE_EXISTING);
            }

            // Clean old staged outputs
            safeDelete(stagedErrFile);
            safeDelete(stagedFvuFile);
            safeDelete(new File(workDir, "inputerr.html"));
            safeDelete(new File(workDir, "input.html"));
            safeDelete(new File(workDir, "fvu.log"));
            safeDelete(new File(workDir, "input.fvu.log"));

            // Ensure e-mudhra.cer is present in workDir (Protean JAR looks for it relative to CWD)
            ensureCertificatePresent(workDir, origOut);

            boolean hasCsi = rawCsiPath != null && !rawCsiPath.trim().isEmpty() && !"0".equals(rawCsiPath.trim());
            if (hasCsi) {
                File origCsi = new File(rawCsiPath).getAbsoluteFile();
                if (origCsi.exists() && origCsi.length() > 0) {
                    stagedCsiFile = new File(workDir, "challan.csi");
                    if (!origCsi.getCanonicalPath().equals(stagedCsiFile.getCanonicalPath())) {
                        Files.copy(origCsi.toPath(), stagedCsiFile.toPath(), StandardCopyOption.REPLACE_EXISTING);
                    }
                }
            }

            String fvuVersion = detectJarFvuVersion(explicitVersion);

            final boolean headlessMode = GraphicsEnvironment.isHeadless() || "true".equalsIgnoreCase(System.getProperty("fvu.headless"));
            origOut.println("=========================================================");
            origOut.println("   FastFVU Central - Govt FVU Engine Automation Runner   ");
            origOut.println("=========================================================");
            origOut.println("[FVU Runner] Execution Mode   : " + (headlessMode ? "Pure Headless (No X11/Xvfb)" : "Headful Swing/Xvfb"));
            origOut.println("[FVU Runner] Staged Input TXT : " + stagedTxtFile.getAbsolutePath());
            origOut.println("[FVU Runner] Output Directory : " + workDir.getAbsolutePath());
            origOut.println("[FVU Runner] Staged CSI File  : " + (stagedCsiFile != null ? stagedCsiFile.getAbsolutePath() : "None"));
            origOut.println("[FVU Runner] JAR FVU Version  : " + fvuVersion);

            if (headlessMode) {
                SafeOptionPane.clearMessages();
            } else {
                // Start daemon that auto-dismisses any JOptionPane / JDialog popups from FVU
                startDialogAutoDismisser(origOut);
            }

            // Mode 1: Direct CLI invocation with exact 7 args expected by com.tin.FVU.FVU.main()
            // Note: passing 6 args leaves com.tin.tds.c.u.v uninitialized (null) causing NPE in FVU.u();
            // always pass 7 args with "" as args[6] when no .csi file is supplied.
            final String[] cliArgs = new String[]{
                stagedTxtFile.getAbsolutePath(),
                stagedErrFile.getAbsolutePath(),
                stagedFvuFile.getAbsolutePath(),
                "0",
                fvuVersion,
                "0",
                stagedCsiFile != null ? stagedCsiFile.getAbsolutePath() : ""
            };

            origOut.println("[FVU Runner] Invoking com.tin.FVU.FVU.main() with " + cliArgs.length + " CLI arguments...");

            Thread cliThread = new Thread(() -> {
                try {
                    Class<?> fvuClass;
                    if (headlessMode) {
                        URL[] jarUrls = collectJarUrls(origOut);
                        HeadlessClassLoader hcl = new HeadlessClassLoader(jarUrls, FVUGUIAutomator.class.getClassLoader());
                        Thread.currentThread().setContextClassLoader(hcl);
                        fvuClass = Class.forName("com.tin.FVU.FVU", true, hcl);
                    } else {
                        fvuClass = Class.forName("com.tin.FVU.FVU");
                    }
                    Method mainMethod = fvuClass.getMethod("main", String[].class);
                    mainMethod.invoke(null, (Object) cliArgs);
                } catch (Throwable t) {
                    origErr.println("[FVU Runner] CLI invocation note: " + t.getMessage());
                    t.printStackTrace(origErr);
                }
            });
            cliThread.setDaemon(true);
            cliThread.start();

            // Wait up to 45s for CLI mode to produce .fvu or .err
            boolean produced = waitForOutputFiles(workDir, stagedFvuFile, stagedErrFile, cliThread, 45000);

            if (headlessMode) {
                for (String m : SafeOptionPane.getMessages()) {
                    if (!dialogMessages.contains(m)) {
                        dialogMessages.add(m);
                    }
                }
            } else if (!produced || isVersionMismatchError(stagedErrFile)) {
                // Check if version mismatch occurred in .err, and retry with GUI mode if CLI failed
                if (isVersionMismatchError(stagedErrFile)) {
                    origOut.println("[FVU Runner] CLI reported FVU version mismatch; switching to Swing GUI automation mode...");
                    safeDelete(stagedErrFile);
                } else {
                    origOut.println("[FVU Runner] CLI mode did not produce output in time; switching to Swing GUI automation mode...");
                }
                runSwingGuiFallback(stagedTxtFile, workDir, stagedCsiFile, stagedFvuFile, stagedErrFile, origOut, origErr);
            }

            // Copy generated files to the exact requested target filenames
            boolean success = false;
            if (stagedFvuFile.exists() && stagedFvuFile.length() > 0) {
                if (!stagedFvuFile.getCanonicalPath().equals(origFvuFile.getCanonicalPath())) {
                    Files.copy(stagedFvuFile.toPath(), origFvuFile.toPath(), StandardCopyOption.REPLACE_EXISTING);
                }
                origOut.println("[FVU Runner] SUCCESS: Generated .fvu file at " + origFvuFile.getAbsolutePath() + " (" + origFvuFile.length() + " bytes)");
                success = true;
            } else {
                // Check for any .fvu in workDir
                File[] foundFvu = workDir.listFiles((d, name) -> name.toLowerCase().endsWith(".fvu"));
                if (foundFvu != null && foundFvu.length > 0 && foundFvu[0].length() > 0) {
                    Files.copy(foundFvu[0].toPath(), origFvuFile.toPath(), StandardCopyOption.REPLACE_EXISTING);
                    origOut.println("[FVU Runner] SUCCESS: Generated .fvu file at " + origFvuFile.getAbsolutePath());
                    success = true;
                }
            }

            if (!success) {
                File actualErr = stagedErrFile.exists() ? stagedErrFile : findFirstErrFile(workDir);
                if (actualErr != null && actualErr.exists() && actualErr.length() > 0) {
                    if (!actualErr.getCanonicalPath().equals(origErrFile.getCanonicalPath())) {
                        Files.copy(actualErr.toPath(), origErrFile.toPath(), StandardCopyOption.REPLACE_EXISTING);
                    }
                    origOut.println("[FVU Runner] VALIDATION ERRORS: Generated .err file at " + origErrFile.getAbsolutePath());
                } else if (!dialogMessages.isEmpty()) {
                    StringBuilder sb = new StringBuilder();
                    sb.append("1^NA^NA^^^T-FV-DLG^");
                    sb.append(String.join(" | ", dialogMessages).replace('\n', ' ').replace('\r', ' '));
                    sb.append("\n");
                    Files.writeString(origErrFile.toPath(), sb.toString());
                    origOut.println("[FVU Runner] Captured FVU Dialog message into " + origErrFile.getAbsolutePath());
                } else {
                    File fvuLog = new File(workDir, "fvu.log");
                    if (fvuLog.exists() && fvuLog.length() > 0) {
                        origErr.println("[FVU Runner] fvu.log contents:\n" + Files.readString(fvuLog.toPath()));
                    }
                }
            }

        } catch (Throwable t) {
            origErr.println("[FVU Runner] Fatal error: " + t.getMessage());
            t.printStackTrace(origErr);
        } finally {
            stopMonitor = true;
            System.setOut(origOut);
            System.setErr(origErr);
            System.exit(0);
        }
    }

    private static void ensureCertificatePresent(File workDir, PrintStream origOut) {
        File targetCer = new File(workDir, "e-mudhra.cer");
        if (targetCer.exists() && targetCer.length() > 0) return;
        String cp = System.getProperty("java.class.path", "");
        String sep = File.pathSeparator;
        List<File> candidates = new ArrayList<>();
        candidates.add(new File("fvu-tool/e-mudhra.cer"));
        candidates.add(new File("e-mudhra.cer"));
        for (String entry : cp.split(Pattern.quote(sep))) {
            if (entry == null || entry.trim().isEmpty()) continue;
            File f = new File(entry);
            File dir = f.isDirectory() ? f : f.getParentFile();
            if (dir != null) {
                candidates.add(new File(dir, "e-mudhra.cer"));
            }
        }
        for (File src : candidates) {
            if (src.exists() && src.isFile() && src.length() > 0) {
                try {
                    Files.copy(src.toPath(), targetCer.toPath(), StandardCopyOption.REPLACE_EXISTING);
                    origOut.println("[FVU Runner] Copied e-mudhra.cer from " + src.getAbsolutePath());
                    return;
                } catch (IOException ignored) {}
            }
        }
    }

    private static URL[] collectJarUrls(PrintStream origOut) {
        List<URL> urls = new ArrayList<>();
        String cp = System.getProperty("java.class.path", "");
        String sep = File.pathSeparator;
        for (String entry : cp.split(Pattern.quote(sep))) {
            if (entry == null || entry.trim().isEmpty()) continue;
            File f = new File(entry.trim());
            if (f.exists() && f.isFile() && entry.toLowerCase().endsWith(".jar")) {
                try {
                    urls.add(f.toURI().toURL());
                } catch (Exception ignored) {}
            }
        }
        File defaultFvuDir = new File("fvu-tool");
        if (urls.isEmpty() && defaultFvuDir.isDirectory()) {
            File[] jars = defaultFvuDir.listFiles((d, name) -> name.toLowerCase().endsWith(".jar"));
            if (jars != null) {
                for (File jar : jars) {
                    try {
                        urls.add(jar.toURI().toURL());
                    } catch (Exception ignored) {}
                }
            }
        }
        origOut.println("[FVU Runner] Loaded " + urls.size() + " JARs into HeadlessClassLoader");
        return urls.toArray(new URL[0]);
    }

    private static String detectJarFvuVersion(String explicitVersion) {
        String cp = System.getProperty("java.class.path", "");
        Matcher m = Pattern.compile("TDS_STANDALONE_FVU_([0-9]+\\.[0-9]+)\\.jar", Pattern.CASE_INSENSITIVE).matcher(cp);
        if (m.find()) {
            return m.group(1);
        }
        if (explicitVersion != null && !explicitVersion.trim().isEmpty()) {
            return explicitVersion.trim();
        }
        return "1.2";
    }

    private static void startDialogAutoDismisser(PrintStream origOut) {
        Thread t = new Thread(() -> {
            while (!stopMonitor) {
                try {
                    Thread.sleep(150);
                    Window[] windows = Window.getWindows();
                    for (Window w : windows) {
                        if (w != null && w.isShowing() && (w instanceof JDialog || w instanceof Dialog)) {
                            List<Component> textFields = new ArrayList<>();
                            findTextComponents(w, textFields);
                            if (textFields.size() < 2) {
                                String msg = extractLabelText(w);
                                if (!msg.isEmpty() && !dialogMessages.contains(msg)) {
                                    dialogMessages.add(msg);
                                    origOut.println("[FVU Dialog] " + msg.replace('\n', ' ').replace('\r', ' '));
                                }
                                List<Component> btns = new ArrayList<>();
                                findButtonComponents(w, btns);
                                SwingUtilities.invokeLater(() -> {
                                    for (Component b : btns) {
                                        String txt = getButtonText(b).toLowerCase();
                                        if (txt.isEmpty() || txt.contains("ok") || txt.contains("yes") || txt.contains("close") || txt.contains("continue")) {
                                            clickButton(b);
                                            break;
                                        }
                                    }
                                    w.setVisible(false);
                                    w.dispose();
                                });
                            }
                        }
                    }
                } catch (Throwable ignored) {}
            }
        });
        t.setDaemon(true);
        t.start();
    }

    private static boolean waitForOutputFiles(File workDir, File fvuFile, File errFile, Thread workerThread, long timeoutMs) throws InterruptedException {
        long start = System.currentTimeMillis();
        long detectedAt = -1;
        long lastSize = -1;
        while (System.currentTimeMillis() - start < timeoutMs) {
            File activeOut = null;
            if (fvuFile.exists() && fvuFile.length() > 0) {
                activeOut = fvuFile;
            } else if (errFile.exists() && errFile.length() > 0) {
                activeOut = errFile;
            } else {
                File anyErr = findFirstErrFile(workDir);
                if (anyErr != null && anyErr.length() > 0) {
                    activeOut = anyErr;
                }
            }

            if (activeOut != null) {
                long curSize = activeOut.length();
                if (detectedAt < 0) {
                    detectedAt = System.currentTimeMillis();
                    lastSize = curSize;
                } else if (curSize == lastSize && (workerThread == null || !workerThread.isAlive() || System.currentTimeMillis() - detectedAt > 900)) {
                    Thread.sleep(250);
                    return true;
                } else {
                    lastSize = curSize;
                }
            } else if (workerThread != null && !workerThread.isAlive() && System.currentTimeMillis() - start > 1500) {
                // CLI thread exited cleanly without producing files -> fall through
                return false;
            }
            Thread.sleep(200);
        }
        return false;
    }

    private static boolean isVersionMismatchError(File errFile) {
        if (!errFile.exists()) return false;
        try {
            String content = Files.readString(errFile.toPath());
            return content.contains("Incorrect FVU Version of JAR");
        } catch (IOException e) {
            return false;
        }
    }

    private static void runSwingGuiFallback(
        File stagedTxtFile, File workDir, File stagedCsiFile,
        File stagedFvuFile, File stagedErrFile,
        PrintStream origOut, PrintStream origErr
    ) throws Exception {
        Thread guiThread = new Thread(() -> {
            try {
                Class<?> fvuClass = Class.forName("com.tin.FVU.FVU");
                Method mainMethod = fvuClass.getMethod("main", String[].class);
                mainMethod.invoke(null, (Object) new String[0]);
            } catch (Throwable t) {
                origErr.println("[FVU Runner GUI Fallback] Error: " + t.getMessage());
            }
        });
        guiThread.setDaemon(true);
        guiThread.start();

        Window mainWindow = null;
        List<Component> textComponents = new ArrayList<>();

        for (int i = 0; i < 100; i++) {
            Thread.sleep(200);
            for (Window w : Window.getWindows()) {
                if (w != null && w.isShowing()) {
                    List<Component> tc = new ArrayList<>();
                    findTextComponents(w, tc);
                    if (tc.size() >= 3) {
                        mainWindow = w;
                        textComponents = tc;
                        break;
                    }
                }
            }
            if (mainWindow != null) break;
        }

        if (mainWindow == null) {
            origErr.println("[FVU Runner GUI Fallback] Main FVU window did not open.");
            return;
        }

        final List<Component> fields = textComponents;
        final Window win = mainWindow;
        SwingUtilities.invokeAndWait(() -> {
            fields.sort(Comparator.comparingInt(c -> {
                try { return c.getLocationOnScreen().y; } catch (Exception e) { return 0; }
            }));
            // Field 0: Input .txt path
            // Field 1: Challan .csi path
            // Field 2: Error/Upload & Statistics Report DIRECTORY path (NOT filename!)
            if (fields.size() >= 3) {
                setTextValue(fields.get(0), stagedTxtFile.getAbsolutePath());
                setTextValue(fields.get(1), stagedCsiFile != null ? stagedCsiFile.getAbsolutePath() : "");
                setTextValue(fields.get(2), workDir.getAbsolutePath());
            }
        });

        Thread.sleep(400);

        List<Component> buttons = new ArrayList<>();
        findButtonComponents(win, buttons);
        Component validateBtn = null;
        for (Component b : buttons) {
            if (getButtonText(b).toLowerCase().contains("validate")) {
                validateBtn = b;
                break;
            }
        }
        if (validateBtn != null) {
            final Component btn = validateBtn;
            SwingUtilities.invokeAndWait(() -> clickButton(btn));
            waitForOutputFiles(workDir, stagedFvuFile, stagedErrFile, null, 45000);
        }
    }

    private static File findFirstErrFile(File workDir) {
        File[] files = workDir.listFiles((d, name) -> name.toLowerCase().endsWith(".err"));
        return (files != null && files.length > 0) ? files[0] : null;
    }

    private static void safeDelete(File f) {
        if (f != null && f.exists()) {
            try { f.delete(); } catch (Throwable ignored) {}
        }
    }

    private static String extractLabelText(Container c) {
        StringBuilder sb = new StringBuilder();
        for (Component comp : c.getComponents()) {
            if (comp instanceof JLabel) {
                String t = ((JLabel) comp).getText();
                if (t != null && !t.trim().isEmpty()) {
                    sb.append(t.replaceAll("<[^>]+>", " ").trim()).append(" ");
                }
            } else if (comp instanceof JTextArea) {
                String t = ((JTextArea) comp).getText();
                if (t != null && !t.trim().isEmpty()) sb.append(t.trim()).append(" ");
            } else if (comp instanceof Container) {
                String sub = extractLabelText((Container) comp);
                if (!sub.isEmpty()) sb.append(sub).append(" ");
            }
        }
        return sb.toString().trim();
    }

    private static void findTextComponents(Container container, List<Component> result) {
        if (container == null) return;
        for (Component c : container.getComponents()) {
            if (c instanceof JTextComponent || c instanceof TextComponent) result.add(c);
            if (c instanceof Container) findTextComponents((Container) c, result);
        }
    }

    private static void findButtonComponents(Container container, List<Component> result) {
        if (container == null) return;
        for (Component c : container.getComponents()) {
            if (c instanceof AbstractButton || c instanceof Button) result.add(c);
            if (c instanceof Container) findButtonComponents((Container) c, result);
        }
    }

    private static void setTextValue(Component c, String text) {
        if (c instanceof JTextComponent) {
            ((JTextComponent) c).setText(text);
        } else if (c instanceof TextComponent) {
            ((TextComponent) c).setText(text);
        }
    }

    private static String getButtonText(Component c) {
        if (c instanceof AbstractButton) {
            String text = ((AbstractButton) c).getText();
            return text == null ? "" : text;
        } else if (c instanceof Button) {
            String label = ((Button) c).getLabel();
            return label == null ? "" : label;
        }
        return "";
    }

    private static void clickButton(Component c) {
        if (c instanceof AbstractButton) {
            ((AbstractButton) c).doClick();
        } else if (c instanceof Button) {
            Button b = (Button) c;
            for (ActionListener al : b.getActionListeners()) {
                al.actionPerformed(new ActionEvent(b, ActionEvent.ACTION_PERFORMED, b.getActionCommand()));
            }
        }
    }
}
