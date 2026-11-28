import fs from 'fs';
import path from 'path';
import { execSync } from 'child_process';

function run() {
  console.log("=========================================================");
  console.log("         FastFVU - Java Execution & Diagnostics          ");
  console.log("=========================================================");

  const workDir = path.join(process.cwd(), 'tmp_job');
  const fileName = process.env.FILE_NAME || 'statement.txt';
  const csiFileName = process.env.CSI_FILE_NAME || null;
  const jarMissing = process.env.JAR_MISSING === 'true';
  const jarPath = process.env.JAR_PATH;
  const manifestMain = process.env.MANIFEST_MAIN || 'com.tin.FVU.FVU'; // Fallback

  const logFilePath = 'java_run.log';
  const statusFilePath = 'status.txt';

  const appendLog = (msg) => {
    console.log(msg);
    fs.appendFileSync(logFilePath, msg + '\n');
  };

  fs.writeFileSync(logFilePath, ''); // Clear existing log

  if (jarMissing || !jarPath) {
    appendLog("Skipping Java execution because JAR file is missing.");
    fs.writeFileSync(statusFilePath, "JAVA_EXEC_FAILED");
    process.exit(0);
  }

  const safeBaseName = fileName.replace(/[^a-zA-Z0-9._-]/g, '_').replace(/\.[^/.]+$/, '');
  const inputPath = path.join(workDir, fileName);
  const errPath = path.join(workDir, `${safeBaseName}.err`);
  const fvuPath = path.join(workDir, `${safeBaseName}.fvu`);
  const csiPath = (csiFileName && csiFileName !== '0') ? path.join(workDir, csiFileName) : '0';

  console.log("\n--- 1. INPUT FILE & CONTENT VALIDATION ---");
  appendLog(`Target Output Directory: ${workDir}`);

  if (fs.existsSync(inputPath)) {
    const stat = fs.statSync(inputPath);
    appendLog(`[OK] Input Text File Name: ${fileName}`);
    appendLog(`[OK] Input Text File Size: ${stat.size} bytes`);
  } else {
    appendLog(`[ERROR] Input Text File does not exist at ${inputPath}`);
  }

  if (csiFileName && csiPath !== '0') {
    if (fs.existsSync(csiPath)) {
      const stat = fs.statSync(csiPath);
      appendLog(`[OK] Input CSI File Name: ${csiFileName}`);
      appendLog(`[OK] Input CSI File Size: ${stat.size} bytes`);
    } else {
      appendLog(`[ERROR] Input CSI File does not exist at ${csiPath}`);
    }
  } else {
    appendLog(`[INFO] No CSI file provided (using '0').`);
  }

  console.log("\n--- 2. JAR PATH & CLASSPATH RESOLUTION ---");
  const jarDir = path.dirname(jarPath);
  
  appendLog(`[INFO] Primary JAR: ${jarPath}`);
  appendLog(`[INFO] Manifest Main-Class detected as: ${manifestMain}`);

  // Build full classpath
  let cpString = '';
  try {
    const files = fs.readdirSync(jarDir);
    const otherJars = files
      .filter(f => f.endsWith('.jar') && path.join(jarDir, f) !== jarPath)
      .map(f => path.join(jarDir, f));
    
    cpString = [jarPath, ...otherJars].join(':') + ':.';
  } catch (err) {
    cpString = jarPath;
  }

  appendLog(`[INFO] Computed Classpath: ${cpString}`);

  // Copy e-mudhra.cer into workDir so Protean FVU JAR finds it in CWD
  const cerSource = path.join(jarDir, 'e-mudhra.cer');
  const cerTarget = path.join(workDir, 'e-mudhra.cer');
  try {
    if (fs.existsSync(cerSource) && !fs.existsSync(cerTarget)) {
      fs.copyFileSync(cerSource, cerTarget);
      appendLog(`[OK] Copied e-mudhra.cer to ${workDir}`);
    }
  } catch (e) {}

  // Compile offline-stubs (ProxyValidator/VersionValidator), headless shims, and FVUGUIAutomator into scripts/classes
  const automatorDir = path.join(process.cwd(), 'scripts');
  const classesDir = path.join(automatorDir, 'classes');
  const automatorJava = path.join(automatorDir, 'FVUGUIAutomator.java');
  const proxyStubJava = path.join(automatorDir, 'offline-stubs', 'com', 'tin', 'tds', 'ProxyValidator.java');
  const versionStubJava = path.join(automatorDir, 'offline-stubs', 'com', 'tin', 'tds', 'VersionValidator.java');
  const headlessDir = path.join(automatorDir, 'headless', 'com', 'tin', 'headless');
  try {
    fs.mkdirSync(classesDir, { recursive: true });
    const headlessJavas = fs.existsSync(headlessDir)
      ? fs.readdirSync(headlessDir).filter(f => f.endsWith('.java')).map(f => path.join(headlessDir, f))
      : [];
    const javaSources = [proxyStubJava, versionStubJava, ...headlessJavas, automatorJava].filter(p => fs.existsSync(p));
    if (javaSources.length > 0) {
      appendLog(`[INFO] Compiling offline stubs, headless shims & GUI Automator into ${classesDir}`);
      execSync(`javac --release 17 -cp "${cpString}" -d "${classesDir}" ${javaSources.map(p => `"${p}"`).join(' ')}`, { stdio: 'pipe' });
      appendLog(`[OK] Compiled offline stubs & FVUGUIAutomator into ${classesDir}.`);
    }
  } catch (err) {
    appendLog(`[NOTE] javac compilation skipped (${err.message}), using pre-compiled scripts/classes.`);
  }

  // Place classesDir FIRST so offline ProxyValidator overrides blocking online check in VersionValidator.jar
  const automatorCp = `${classesDir}:${automatorDir}:.:${cpString}`;

  console.log("\n--- 3. EXECUTING JAVA ENGINE ---");

  const tryExecute = (cmd) => {
    appendLog(`\n[EXEC_CMD] ${cmd}`);
    try {
      // Clean up previous attempts to avoid false positives
      if (fs.existsSync(errPath)) fs.unlinkSync(errPath);
      if (fs.existsSync(fvuPath)) fs.unlinkSync(fvuPath);

      const output = execSync(cmd, { 
        cwd: workDir,
        stdio: 'pipe', 
        timeout: 180000, 
        maxBuffer: 1024 * 1024 * 10 
      });
      if (output && output.length > 0) {
        appendLog(output.toString('utf8'));
      }
    } catch (err) {
      appendLog(`Execution Output/Note: Command executed.`);
      if (err.stdout && err.stdout.length > 0) appendLog(`--- STDOUT ---\n${err.stdout.toString('utf8')}`);
      if (err.stderr && err.stderr.length > 0) appendLog(`--- STDERR ---\n${err.stderr.toString('utf8')}`);
    }

    const fvuCreated = fs.existsSync(fvuPath);
    const errCreated = fs.existsSync(errPath);

    appendLog(`[RESULT_CHECK] .fvu Exists: ${fvuCreated} | .err Exists: ${errCreated}`);

    if (errCreated) {
      try {
        const errContent = fs.readFileSync(errPath, 'utf8');
        appendLog(`\n=========================================================`);
        appendLog(`      TDS/TCS DATA VALIDATION ERROR REPORT (.ERR)        `);
        appendLog(`=========================================================`);
        appendLog(errContent);
        appendLog(`=========================================================\n`);
      } catch (e) {}
    }

    if (fvuCreated) {
      appendLog(`[STAGE: JAVA_EXECUTION_SUCCESS] .fvu File Generated Successfully!`);
      fs.writeFileSync(statusFilePath, "JAVA_EXEC_SUCCESS");
      return { success: true };
    } else if (errCreated) {
      appendLog(`[STAGE: JAVA_EXECUTION_SUCCESS] .err File Generated (Valid Validation Error Report).`);
      fs.writeFileSync(statusFilePath, "JAVA_EXEC_SUCCESS");
      return { success: true };
    }

    return { success: false };
  };

  const versionMatch = path.basename(jarPath).match(/([0-9]+\.[0-9]+)/);
  const fvuVersion = versionMatch ? versionMatch[1] : '1.2';

  appendLog(`\n[INFO] Executing Govt FVU Headless Runner (Detected JAR Version: ${fvuVersion})...`);
  const guiCmd = `java -Djava.awt.headless=true -Dfvu.headless=true -Dfile.encoding=UTF-8 -Dsun.net.client.defaultConnectTimeout=3000 -Dsun.net.client.defaultReadTimeout=3000 -cp "${automatorCp}" FVUGUIAutomator "${inputPath}" "${errPath}" "${fvuPath}" "${csiPath !== '0' ? csiPath : ''}" "${fvuVersion}"`;
  const res = tryExecute(guiCmd);

  if (!res.success) {
    appendLog(`\n[STAGE: JAVA_EXECUTION_FAILURE] Could not generate .fvu or valid .err file.`);
    fs.writeFileSync(statusFilePath, "JAVA_EXEC_FAILED");
  }
}

try {
  run();
} catch (e) {
  console.error("Fatal error running execute-java script:", e);
  fs.writeFileSync('status.txt', "JAVA_EXEC_FAILED");
  process.exit(0);
}
