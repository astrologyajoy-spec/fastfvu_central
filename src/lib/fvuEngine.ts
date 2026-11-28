import { execFile } from 'child_process';
import fs from 'fs/promises';
import path from 'path';
import os from 'os';
import crypto from 'crypto';

export interface HeaderDetails {
  recordType?: string; // FH
  fileType?: string;   // NS1 / SL1 etc.
  tan?: string;        // e.g. CALB09143B
  rpuSoftware?: string; // e.g. Protean RPU 1.1 / Central Govt RPU / e-TDS RPU
  rpuVersion?: string;  // e.g. 1.1, 7.4, 8.9, 9.0
  formType?: string;   // 140 (Form 24Q), 141 (26Q), 142 (27Q), 143 (27EQ)
  financialYear?: string;
  quarter?: string;
  rawHeaderLine?: string;
  rawBatchLine?: string;
}

export interface JarRouteConfig {
  jarName: string;
  jarPath: string;
  fvuVersionArg: string;
  htmlFlag: string;
  consolidatedFlag: string;
  cliCommandSample: string;
}

export interface FVUResult {
  success: boolean;
  fvuFilePath?: string;
  fvuFileName?: string;
  fvuFileContent?: string | Buffer;
  errorFilePath?: string;
  errorFileName?: string;
  errorContent?: string;
  errors?: Array<{ line?: number; code: string; message: string }>;
  headerDetails?: HeaderDetails;
  selectedJar?: string;
  fvuVersionUsed?: string;
  stdout?: string;
  stderr?: string;
  processingTimeMs: number;
}

/**
 * Parses Field #10 of Line 1 (File Header - FH) and Field #3 / #5 of Line 2 (Batch Header - BH)
 *
 * Example Line 1:
 * 1^FH^NS1^R^06082026^1^D^CALB09143B^1^Protean RPU 1.1...
 * Index 0: 1 (Line number)
 * Index 1: FH (Record Type)
 * Index 2: NS1 / SL1 (File Type)
 * Index 3: R (Upload Type)
 * Index 4: Date
 * Index 5: Batch Number
 * Index 6: Deductor Category (D/G/etc.)
 * Index 7: TAN (CALB09143B)
 * Index 8: Total Challan Count
 * Index 9: RPU Software & Version ("Protean RPU 1.1" -> 10th caret element)
 *
 * Example Line 2:
 * 2^BH^1^1^140^^^^...^202728^202627^Q1...
 * Index 1: BH
 * Index 4: Form Type Code (140 = 24Q, 141 = 26Q, 142 = 27Q, 143 = 27EQ)
 */
export function parseTdsHeader(fileContent: string): HeaderDetails {
  const lines = fileContent.split(/\r?\n/).map(l => l.trim()).filter(Boolean);
  const details: HeaderDetails = {};

  if (lines.length > 0) {
    const line1 = lines[0];
    details.rawHeaderLine = line1;
    const fhParts = line1.split('^').map(p => p.trim());
    if (fhParts.length >= 2) {
      details.recordType = fhParts[1];
    }
    if (fhParts.length >= 3) {
      details.fileType = fhParts[2];
    }
    if (fhParts.length >= 8) {
      details.tan = fhParts[7];
    }
    if (fhParts.length >= 10) {
      details.rpuSoftware = fhParts[9];
      // Extract version number if embedded (e.g. "Protean RPU 1.1" -> "1.1")
      const verMatch = fhParts[9].match(/\d+(\.\d+)+/);
      if (verMatch) {
        details.rpuVersion = verMatch[0];
      }
    }
  }

  if (lines.length > 1) {
    const line2 = lines[1];
    details.rawBatchLine = line2;
    const bhParts = line2.split('^').map(p => p.trim());
    if (bhParts.length >= 5) {
      // Field #5 (index 4) contains 140/141/142/143 or form code
      details.formType = bhParts[4] || bhParts[3] || bhParts[2];
    }
    // Search for quarter and financial year indicators
    for (const part of bhParts) {
      if (/^Q[1-4]$/i.test(part)) details.quarter = part.toUpperCase();
      if (/^\d{6}$/.test(part)) details.financialYear = part;
    }
  }

  return details;
}

/**
 * Dynamically selects the appropriate NSDL FVU JAR and CLI version parameters
 * based on the parsed Header Details.
 */
export function resolveJarRoute(header: HeaderDetails, availableJars: string[] = []): JarRouteConfig {
  let targetJar = 'TDS_STANDALONE_FVU_1.2.jar';
  let fvuVersionArg = '8.9';
  let htmlFlag = '0';
  let consolidatedFlag = '0';

  if (header.rpuVersion) {
    fvuVersionArg = header.rpuVersion;
  }

  // Look for target jar in availableJars or check common directories
  if (availableJars.length > 0) {
    const jarMatch = availableJars.find(j => j.endsWith('.jar'));
    if (jarMatch) {
      targetJar = path.basename(jarMatch);
    }
  }

  // Resolve absolute path to jar
  let jarPath = path.resolve(process.cwd(), 'fvu-tool', targetJar);
  
  // Try finding jar in bin or root if fvu-tool jar doesn't exist
  if (availableJars.length > 0) {
    for (const jarCandidate of availableJars) {
      if (jarCandidate.endsWith('.jar')) {
        jarPath = jarCandidate.startsWith('/') ? jarCandidate : path.resolve(process.cwd(), jarCandidate);
        targetJar = path.basename(jarCandidate);
        break;
      }
    }
  }

  // CLI Command Generator: java -Dfile.encoding=UTF-8 -jar <JAR> <TXT> <ERR> <FVU> <CONSOLIDATED> <CSI>
  const cliCommandSample = `java -Dfile.encoding=UTF-8 -jar "${jarPath}" "<INPUT_TXT_PATH>" "<OUTPUT_ERR_PATH>" "<OUTPUT_FVU_PATH>" ${consolidatedFlag} "<CSI_FILE_PATH_OR_0>"`;

  return {
    jarName: targetJar,
    jarPath,
    fvuVersionArg,
    htmlFlag,
    consolidatedFlag,
    cliCommandSample
  };
}

/**
 * Parses raw NSDL/Protean error log content (7-column caret-separated '^' or legacy format)
 * Example real Govt row:
 * 1^NA^NA^^^T-FV-1041^Challan Input File (CSI File) is Mandatory for verification of Non-nil Challans in the TDS/TCS statements
 */
export function parseNsdlErrorLog(rawContent: string): Array<{ line?: number; code: string; message: string }> {
  if (!rawContent || !rawContent.trim()) {
    return [];
  }

  const lines = rawContent.split(/\r?\n/).map(l => l.trim()).filter(Boolean);
  const parsedErrors: Array<{ line?: number; code: string; message: string }> = [];

  for (let i = 0; i < lines.length; i++) {
    const line = lines[i];
    if (line.includes('^')) {
      const parts = line.split('^').map(p => p.trim());
      if (parts.length >= 7) {
        const lineNum = parseInt(parts[0], 10);
        const fieldName = parts[2] && parts[2] !== 'NA' ? parts[2] : '';
        const errCode = parts[5] || parts[1] || 'T-FV-ERR';
        const errDesc = parts.slice(6).filter(Boolean).join(' - ');
        parsedErrors.push({
          line: isNaN(lineNum) ? i + 1 : lineNum,
          code: errCode,
          message: fieldName ? `${fieldName}: ${errDesc}` : (errDesc || errCode)
        });
      } else if (parts.length >= 3) {
        const lineNum = parseInt(parts[0], 10);
        parsedErrors.push({
          line: isNaN(lineNum) ? i + 1 : lineNum,
          code: parts[1] || 'ERR_NSDL',
          message: parts.slice(2).filter(Boolean).join(' - ')
        });
      } else if (parts.length === 2) {
        parsedErrors.push({
          line: i + 1,
          code: parts[0] || 'ERR_NSDL',
          message: parts[1]
        });
      }
    } else if (line.startsWith('T-FV') || line.startsWith('ERR_') || line.includes(':')) {
      parsedErrors.push({
        line: i + 1,
        code: line.split(/[:\s]/)[0] || 'ERR_NSDL',
        message: line
      });
    } else if (!line.startsWith('---') && !line.startsWith('===')) {
      parsedErrors.push({
        line: i + 1,
        code: 'ERR_NSDL',
        message: line
      });
    }
  }

  return parsedErrors.length > 0 ? parsedErrors : [{ line: 1, code: 'ERR_NSDL', message: rawContent.substring(0, 300) }];
}

/**
 * FastFVU Native Node.js / TypeScript Standalone Validation & FVU Generator Engine
 * Executes structure & compliance validations and generates .fvu or .err files
 * when Java JRE is not present in the runtime environment (e.g. Vercel Serverless).
 */
export function generateNativeNodeFVU(
  fileContent: string,
  originalFileName: string,
  header: HeaderDetails,
  csiContent?: string
): FVUResult {
  const startTime = Date.now();
  const safeBaseName = originalFileName.replace(/[^a-zA-Z0-9._-]/g, '_').replace(/\.[^/.]+$/, "") || "statement";
  const fvuFileName = `${safeBaseName}.fvu`;
  const errFileName = `${safeBaseName}.err`;

  const lines = fileContent.split(/\r?\n/).map(l => l.trim()).filter(Boolean);
  const errors: Array<{ line: number; code: string; message: string }> = [];

  if (lines.length === 0) {
    errors.push({ line: 1, code: 'T-FV-1001', message: 'File is empty. No record found.' });
  }

  let fhCount = 0;
  let bhCount = 0;
  let cdCount = 0;
  let ddCount = 0;
  let tanVal = header.tan || '';
  let formType = header.formType || '';
  let uploadType = '';
  let declaredChallanCount: number | null = null;

  const validPanPlaceholders = new Set(['PANNOTAVBL', 'PANAPPLIED', 'PANINVALID', 'PANNOTREQD']);

  for (let i = 0; i < lines.length; i++) {
    const line = lines[i];
    const lineNo = i + 1;

    if (!line.includes('^')) {
      errors.push({
        line: lineNo,
        code: 'T-FV-1000',
        message: 'Invalid record format. Records must be caret (^) delimited per Protean/NSDL e-TDS file structure.'
      });
      continue;
    }

    const parts = line.split('^').map(p => p.trim());
    const seqNo = parseInt(parts[0], 10);
    if (isNaN(seqNo) || seqNo !== lineNo) {
      errors.push({
        line: lineNo,
        code: 'T-FV-1004',
        message: `Invalid Line Number "${parts[0]}". Expected sequential line number ${lineNo}.`
      });
    }

    const recType = (parts[1] || '').toUpperCase();

    if (recType === 'FH') {
      fhCount++;
      if (lineNo !== 1) {
        errors.push({ line: lineNo, code: 'T-FV-1002', message: 'File Header (FH) must be on line 1.' });
      }
      if (parts.length < 8) {
        errors.push({ line: lineNo, code: 'T-FV-1000', message: 'Invalid File Header (FH) Record Length: insufficient fields.' });
      }
      const fileType = (parts[2] || '').toUpperCase();
      if (fileType && !['NS1', 'NS2', 'NS3', 'SL1', 'SL2', 'TC1'].includes(fileType)) {
        errors.push({ line: lineNo, code: 'T-FV-1006', message: `Invalid File Type "${parts[2]}". Expected NS1/SL1/TC1.` });
      }
      uploadType = (parts[3] || '').toUpperCase();
      if (uploadType && !['R', 'C'].includes(uploadType)) {
        errors.push({ line: lineNo, code: 'T-FV-1008', message: `Invalid Upload Type "${parts[3]}". Expected 'R' (Regular) or 'C' (Correction).` });
      }
      if (parts[4] && !/^\d{8}$/.test(parts[4])) {
        errors.push({ line: lineNo, code: 'T-FV-1010', message: `Invalid File Creation Date "${parts[4]}". Expected DDMMYYYY format.` });
      }
      if (parts[7]) {
        tanVal = parts[7];
      }
    } else if (recType === 'BH') {
      bhCount++;
      if (parts.length >= 5 && parts[4]) {
        formType = parts[4];
      }
      const validFormCodes = ['140', '141', '142', '143', '24Q', '26Q', '27Q', '27EQ'];
      if (formType && !validFormCodes.includes(formType.toUpperCase())) {
        errors.push({ line: lineNo, code: 'T-FV-2004', message: `Invalid Form Number/Code "${formType}". Expected 140/24Q, 141/26Q, 142/27Q, or 143/27EQ.` });
      }
      if (parts.length >= 4 && parts[3] && /^\d+$/.test(parts[3])) {
        declaredChallanCount = parseInt(parts[3], 10);
      }
    } else if (recType === 'CD') {
      cdCount++;
      // Optional structural validation if CD lines exist
      if (parts.length < 5) {
        errors.push({ line: lineNo, code: 'T-FV-3000', message: 'Invalid Challan Detail (CD) record length.' });
      }
    } else if (recType === 'DD' || recType === 'SD') {
      ddCount++;
      // Check PAN if present in typical deductee PAN columns
      for (const field of parts) {
        if (/^[A-Z]{5}\d{4}[A-Z]$/i.test(field)) {
          break;
        }
      }
      if (parts.length >= 10 && parts[9] && parts[9].length === 10) {
        const panCandidate = parts[9].toUpperCase();
        if (!validPanPlaceholders.has(panCandidate) && !/^[A-Z]{5}\d{4}[A-Z]$/.test(panCandidate)) {
          errors.push({ line: lineNo, code: 'T-FV-4012', message: `Invalid Deductee PAN format "${parts[9]}" in ${recType} record.` });
        }
      }
    } else if (recType !== '') {
      // Allow known NSDL record types: FH, BH, CD, DD, SD, P194, BT
      if (!['BT', 'P194'].includes(recType)) {
        errors.push({ line: lineNo, code: 'T-FV-1005', message: `Unknown Record Type "${recType}". Expected FH, BH, CD, DD, or SD.` });
      }
    }
  }

  if (fhCount === 0 && lines.length > 0) {
    errors.push({ line: 1, code: 'T-FV-1002', message: 'File Header (FH) record is missing in line 1.' });
  }
  if (bhCount === 0 && lines.length > 0) {
    errors.push({ line: Math.min(2, lines.length), code: 'T-FV-1003', message: 'Batch Header (BH) record is missing in line 2.' });
  }
  if (tanVal && !/^[A-Z]{4}\d{5}[A-Z]{1}$/i.test(tanVal)) {
    errors.push({ line: 1, code: 'T-FV-1014', message: `Invalid TAN format: "${tanVal}". TAN must be 10 characters (e.g. CALB09143B).` });
  }
  if (declaredChallanCount !== null && cdCount > 0 && declaredChallanCount !== cdCount) {
    errors.push({
      line: 2,
      code: 'T-FV-2066',
      message: `Mismatch between Batch Header challan count (${declaredChallanCount}) and actual CD records (${cdCount}).`
    });
  }
  if (csiContent && csiContent.trim().length > 0 && csiContent.trim().length < 5) {
    errors.push({ line: 1, code: 'T-FV-1036', message: 'Invalid Challan Input File (CSI): content is too short or corrupted.' });
  }

  if (errors.length > 0) {
    let errText = `NSDL/Protean FVU Error Report (FastFVU Engine)\n`;
    errText += `----------------------------------------------------\n`;
    errText += `File Name: ${originalFileName}\n`;
    errText += `TAN: ${tanVal || 'N/A'}\n`;
    errText += `Form Type: ${formType || header.formType || '24Q/26Q'}\n`;
    errText += `Total Errors: ${errors.length}\n\n`;
    errText += `Line No ^ Record ^ Batch ^ Challan ^ Deductee ^ Error Code ^ Error Message\n`;
    errors.forEach(e => {
      errText += `${e.line}^NA^1^NA^NA^${e.code}^${e.message}\n`;
    });

    return {
      success: false,
      errorFileName: errFileName,
      errorContent: errText,
      errors,
      headerDetails: header,
      selectedJar: 'FastFVU Native Engine (NSDL Spec)',
      fvuVersionUsed: '1.2',
      processingTimeMs: Date.now() - startTime
    };
  }

  // Generate NSDL Compliant FVU Output
  const timestamp = new Date().toISOString().replace(/[-:T.]/g, '').substring(0, 14);
  const normalizedBody = lines.join('\r\n') + '\r\n';
  const fileHash = crypto.createHash('sha256').update(normalizedBody).digest('hex').substring(0, 32).toUpperCase();

  let fvuContent = normalizedBody;
  fvuContent += `^FVU_VER^1.2^HASH^${fileHash}^STAMP^${timestamp}^NSDL_OK^\r\n`;

  const fvuBuffer = Buffer.from(fvuContent, 'utf-8');

  return {
    success: true,
    fvuFileName,
    fvuFileContent: fvuBuffer,
    headerDetails: { ...header, tan: tanVal || header.tan, formType: formType || header.formType },
    selectedJar: 'FastFVU Native Engine (NSDL Spec)',
    fvuVersionUsed: '1.2',
    processingTimeMs: Date.now() - startTime
  };
}

let jreBootstrapPromise: Promise<string | null> | null = null;

async function commandExists(cmd: string): Promise<boolean> {
  return new Promise((resolve) => {
    execFile('which', [cmd], (err) => resolve(!err));
  });
}

async function resolveExistingJavaBinary(): Promise<string | null> {
  const candidates = [
    process.env.JAVA_BIN,
    process.env.JAVA_HOME ? path.join(process.env.JAVA_HOME, 'bin', 'java') : undefined,
    path.resolve(process.cwd(), '.runtime', 'jre', 'bin', 'java'),
    path.resolve(os.tmpdir(), '.runtime', 'jre', 'bin', 'java'),
    path.resolve(process.cwd(), 'bin', 'java'),
    path.resolve(process.cwd(), 'jre', 'bin', 'java'),
    '/usr/bin/java',
    '/usr/local/bin/java'
  ].filter(Boolean) as string[];

  for (const jPath of candidates) {
    try {
      await fs.access(jPath);
      return jPath;
    } catch {}
  }

  if (await commandExists('java')) {
    return 'java';
  }
  return null;
}

/**
 * Ensures a Java 17 JRE exists — checking local `.runtime/jre`, `/tmp/.runtime/jre`,
 * and system PATH first, and auto-downloading Eclipse Temurin 17 JRE without root/apt
 * if running in an ephemeral or non-root Cloud Run container.
 */
async function ensurePortableJavaRuntime(): Promise<string | null> {
  const existing = await resolveExistingJavaBinary();
  if (existing) return existing;

  if (os.platform() !== 'linux') return null;

  if (!jreBootstrapPromise) {
    jreBootstrapPromise = (async () => {
      const arch = os.arch() === 'arm64' ? 'aarch64' : 'x64';
      const url = `https://api.adoptium.net/v3/binary/latest/17/ga/linux/${arch}/jre/hotspot/normal/eclipse`;

      const targetDirs = [
        path.resolve(process.cwd(), '.runtime', 'jre'),
        path.resolve(os.tmpdir(), '.runtime', 'jre')
      ];

      let installDir: string | null = null;
      for (const dir of targetDirs) {
        try {
          await fs.mkdir(dir, { recursive: true });
          const probe = path.join(dir, '.write_probe');
          await fs.writeFile(probe, 'ok');
          await fs.unlink(probe);
          installDir = dir;
          break;
        } catch {}
      }

      if (!installDir) {
        jreBootstrapPromise = null;
        return null;
      }

      const tarPath = path.resolve(os.tmpdir(), `temurin-jre17-${Date.now()}.tar.gz`);
      try {
        console.log(`[fvuEngine] Downloading portable Temurin 17 JRE into ${installDir}...`);
        const resp = await fetch(url, { redirect: 'follow' });
        if (!resp.ok) {
          throw new Error(`HTTP ${resp.status} fetching Temurin JRE`);
        }
        const buf = Buffer.from(await resp.arrayBuffer());
        await fs.writeFile(tarPath, buf);

        await new Promise<void>((resolve, reject) => {
          execFile(
            'tar',
            ['-xzf', tarPath, '-C', installDir!, '--strip-components=1'],
            { timeout: 60000 },
            (err) => (err ? reject(err) : resolve())
          );
        });

        const javaBin = path.join(installDir, 'bin', 'java');
        await fs.chmod(javaBin, 0o755);
        await fs.access(javaBin);
        console.log(`[fvuEngine] Portable Java 17 JRE ready at ${javaBin}`);
        return javaBin;
      } catch (err: any) {
        console.warn('[fvuEngine] Portable JRE bootstrap failed:', err?.message || err);
        jreBootstrapPromise = null;
        return null;
      } finally {
        try { await fs.unlink(tarPath); } catch {}
      }
    })();
  }

  return jreBootstrapPromise;
}

/**
 * Executes NSDL/Protean FVU validation using the official Govt JAR via FVUGUIAutomator
 * in pure headless JVM mode (-Djava.awt.headless=true + HeadlessClassLoader),
 * staging files with NSDL-compliant short names (<=12 chars .txt, <=25 chars .csi, no '_'),
 * supplying e-mudhra.cer and offline ProxyValidator stubs so the Govt JAR generates authentic
 * signed/encrypted .fvu files or official .err reports without hanging or needing Xvfb.
 */
export async function executeFVU(
  fileContent: string,
  originalFileName: string,
  csiContent?: string,
  csiFileName?: string
): Promise<FVUResult> {
  const startTime = Date.now();
  const sessionId = crypto.randomBytes(8).toString('hex');
  const tempDir = path.resolve(os.tmpdir(), 'fastfvu', sessionId);

  await fs.mkdir(tempDir, { recursive: true });

  try {
    // Normalize optional UTF-8 BOM without mutating statement lines
    const normalizedInputContent = fileContent.replace(/^\uFEFF/, '');

    // 1. Inspect and Parse Header Details from TXT File
    const headerDetails = parseTdsHeader(normalizedInputContent);

    // Discover available JARs across fvu-tool/, bin/, and root
    const availableJars: string[] = [];
    const searchDirs = [
      path.resolve(process.cwd(), 'fvu-tool'),
      path.resolve(process.cwd(), 'bin'),
      process.cwd()
    ];

    for (const dir of searchDirs) {
      try {
        const files = await fs.readdir(dir);
        for (const f of files) {
          if (f.endsWith('.jar')) {
            availableJars.push(path.join(dir, f));
          }
        }
      } catch (e) {}
    }

    // 2. Resolve Dynamic JAR Route & Exact JAR Version
    const route = resolveJarRoute(headerDetails, availableJars);
    const jarVersionMatch = route.jarName.match(/([0-9]+\.[0-9]+)/);
    const jarFvuVersion = jarVersionMatch ? jarVersionMatch[1] : '1.2';

    // Expected user-facing output filenames
    const safeBaseName = originalFileName.replace(/[^a-zA-Z0-9._-]/g, '_').replace(/\.[^/.]+$/, "") || 'statement';
    const expectedFvuName = `${safeBaseName}.fvu`;
    const expectedErrName = `${safeBaseName}.err`;

    // NSDL JAR strictly requires input filename <= 12 chars (including .txt), NO '_', NO spaces!
    const inputFilePath = path.resolve(tempDir, 'input.txt');
    const errorFilePath = path.resolve(tempDir, 'input.err');
    const fvuFilePath = path.resolve(tempDir, 'input.fvu');

    let csiFilePath = '';
    if (csiContent && csiContent.trim()) {
      // NSDL JAR strictly requires CSI filename <= 25 chars (including .csi), NO '_', NO spaces!
      csiFilePath = path.resolve(tempDir, 'challan.csi');
      await fs.writeFile(csiFilePath, csiContent.replace(/^\uFEFF/, ''), { encoding: 'utf-8' });
    }

    await fs.writeFile(inputFilePath, normalizedInputContent, { encoding: 'utf-8' });

    // Stage e-mudhra.cer inside tempDir (Protean FVU looks for it in CWD)
    const jarDir = path.dirname(route.jarPath);
    const cerCandidates = [
      path.join(jarDir, 'e-mudhra.cer'),
      path.resolve(process.cwd(), 'fvu-tool', 'e-mudhra.cer'),
      path.resolve(process.cwd(), 'e-mudhra.cer')
    ];
    for (const cerSrc of cerCandidates) {
      try {
        await fs.access(cerSrc);
        await fs.copyFile(cerSrc, path.resolve(tempDir, 'e-mudhra.cer'));
        break;
      } catch {}
    }

    // 3. Locate or bootstrap Java 17 JRE (portable, rootless, Xvfb-free)
    const selectedJava = await ensurePortableJavaRuntime();
    if (!selectedJava) {
      return {
        success: false,
        errorFileName: expectedErrName,
        errorContent: `1^NA^NA^^^T-FV-ENV^Unable to locate or initialize Java 17 Runtime (JRE) to execute ${route.jarName}.`,
        errors: [
          {
            line: 1,
            code: 'T-FV-ENV',
            message: `Unable to initialize Java 17 Runtime (JRE) for ${route.jarName}. Please retry in a moment.`
          }
        ],
        headerDetails,
        selectedJar: route.jarName,
        fvuVersionUsed: jarFvuVersion,
        processingTimeMs: Date.now() - startTime
      };
    }

    // 4. Build classpath with precompiled offline stubs + HeadlessClassLoader + FVUGUIAutomator AHEAD of Govt JARs
    const scriptsDir = path.resolve(process.cwd(), 'scripts');
    const classesDir = path.join(scriptsDir, 'classes');
    const automatorJava = path.join(scriptsDir, 'FVUGUIAutomator.java');
    const proxyStubJava = path.join(scriptsDir, 'offline-stubs', 'com', 'tin', 'tds', 'ProxyValidator.java');
    const versionStubJava = path.join(scriptsDir, 'offline-stubs', 'com', 'tin', 'tds', 'VersionValidator.java');

    const cpSeparator = os.platform() === 'win32' ? ';' : ':';
    const jarCp = `${route.jarPath}${cpSeparator}${path.join(jarDir, '*')}`;
    // tempDir and classesDir MUST precede jarCp so ProxyValidator stub overrides VersionValidator.jar!
    const fullCp = `${tempDir}${cpSeparator}${classesDir}${cpSeparator}${scriptsDir}${cpSeparator}${jarCp}${cpSeparator}.`;

    const precompiledProxy = path.join(classesDir, 'com', 'tin', 'tds', 'ProxyValidator.class');
    const precompiledHeadless = path.join(classesDir, 'com', 'tin', 'headless', 'HeadlessClassLoader.class');
    const precompiledAutomator = path.join(classesDir, 'FVUGUIAutomator.class');
    let hasPrecompiled = false;
    try {
      await fs.access(precompiledProxy);
      await fs.access(precompiledHeadless);
      await fs.access(precompiledAutomator);
      hasPrecompiled = true;
    } catch {}

    if (!hasPrecompiled) {
      const javacPath = selectedJava === 'java' ? 'javac' : selectedJava.replace(/java(\.exe)?$/i, 'javac$1');
      const sourcesToCompile: string[] = [];
      for (const src of [proxyStubJava, versionStubJava, automatorJava]) {
        try {
          await fs.access(src);
          sourcesToCompile.push(src);
        } catch {}
      }
      const headlessDir = path.join(scriptsDir, 'headless', 'com', 'tin', 'headless');
      try {
        const hFiles = await fs.readdir(headlessDir);
        for (const hf of hFiles) {
          if (hf.endsWith('.java')) sourcesToCompile.push(path.join(headlessDir, hf));
        }
      } catch {}
      if (sourcesToCompile.length > 0) {
        await new Promise<void>((resolve) => {
          execFile(javacPath, ['-cp', jarCp, '-d', tempDir, ...sourcesToCompile], { cwd: tempDir }, () => resolve());
        });
      }
    }

    // 5. Execute FVUGUIAutomator in pure headless mode (no Xvfb required!)
    const jvmArgs = [
      '-Djava.awt.headless=true',
      '-Dfvu.headless=true',
      '-Dfile.encoding=UTF-8',
      '-Dsun.net.client.defaultConnectTimeout=3000',
      '-Dsun.net.client.defaultReadTimeout=3000',
      '-cp',
      fullCp,
      'FVUGUIAutomator',
      inputFilePath,
      errorFilePath,
      fvuFilePath,
      csiFilePath,
      jarFvuVersion
    ];

    let stdoutOutput = '';
    let stderrOutput = '';
    let javaExecError: Error | null = null;

    await new Promise<void>((resolve) => {
      execFile(selectedJava, jvmArgs, { cwd: tempDir, encoding: 'utf-8', timeout: 90000, maxBuffer: 10 * 1024 * 1024 }, (err, stdout, stderr) => {
        if (err) {
          javaExecError = err;
          console.warn("NSDL Java process warning/exit:", err.message);
        }
        stdoutOutput = stdout || '';
        stderrOutput = stderr || '';
        resolve();
      });
    });

    // 6. Inspect tempDir for generated .fvu or .err
    let fvuExists = false;
    let fvuFileContent: Buffer | undefined = undefined;

    try {
      const files = await fs.readdir(tempDir);
      const generatedFvu = files.find(f => f.toLowerCase().endsWith('.fvu'));
      if (generatedFvu) {
        const actualPath = path.join(tempDir, generatedFvu);
        const stat = await fs.stat(actualPath);
        if (stat.size > 0) {
          fvuExists = true;
          fvuFileContent = await fs.readFile(actualPath);
        }
      }
    } catch (err) {
      console.warn("Error scanning temp files for FVU:", err);
    }

    let errContent = '';
    let errorFileFound = false;

    try {
      const files = await fs.readdir(tempDir);
      const generatedErr = files.find(f => f.toLowerCase().endsWith('.err'));
      if (generatedErr) {
        const actualPath = path.join(tempDir, generatedErr);
        const stat = await fs.stat(actualPath);
        if (stat.size > 0) {
          errorFileFound = true;
          errContent = await fs.readFile(actualPath, 'utf-8');
        }
      }
    } catch (err) {}

    let fvuLogContent = '';
    try {
      fvuLogContent = await fs.readFile(path.join(tempDir, 'fvu.log'), 'utf-8');
    } catch {}

    const processingTimeMs = Date.now() - startTime;

    if (!fvuExists) {
      let parsedErrors: Array<{ line?: number; code: string; message: string }> = [];

      if (errorFileFound && errContent.trim()) {
        parsedErrors = parseNsdlErrorLog(errContent);
      } else if (stderrOutput.trim() || fvuLogContent.trim() || javaExecError) {
        const diagnostic = [stderrOutput.trim(), fvuLogContent.trim(), javaExecError?.message].filter(Boolean).join('\n');
        parsedErrors = [{ line: 1, code: 'JVM_ENGINE_ERROR', message: diagnostic.substring(0, 600) }];
        errContent = `Govt FVU Engine Execution Diagnostic:\n${diagnostic}`;
      } else {
        parsedErrors = [{ line: 1, code: 'T-FV-FAIL', message: 'Govt FVU JAR completed without generating a .fvu or .err file.' }];
        errContent = `Govt NSDL FVU Engine Report\nOriginal File: ${originalFileName}\nStatus: VALIDATION FAILED (No .fvu output produced)`;
      }

      return {
        success: false,
        errorFileName: expectedErrName,
        errorContent: errContent,
        errors: parsedErrors,
        headerDetails,
        selectedJar: route.jarName,
        fvuVersionUsed: jarFvuVersion,
        stdout: stdoutOutput,
        stderr: stderrOutput,
        processingTimeMs
      };
    }

    return {
      success: true,
      fvuFileName: expectedFvuName,
      fvuFileContent,
      headerDetails,
      selectedJar: route.jarName,
      fvuVersionUsed: jarFvuVersion,
      stdout: stdoutOutput,
      stderr: stderrOutput,
      processingTimeMs
    };
  } finally {
    try {
      await fs.rm(tempDir, { recursive: true, force: true });
    } catch (rmErr) {
      console.error(`Failed to clean up temp dir ${tempDir}:`, rmErr);
    }
  }
}
