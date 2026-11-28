import React, { useState, useRef } from 'react';
import {
  FileUp,
  FileCheck,
  Download,
  CheckCircle2,
  AlertCircle,
  Loader2,
  FileText,
  ShieldCheck,
  Sparkles,
  Trash2,
  Terminal,
} from 'lucide-react';
import { BACKEND_URL, FVU_VALIDATE_URL } from '../config';

interface ValidationOutput {
  status: 'SUCCESS' | 'FAILED' | 'PENDING';
  message: string;
  fvuFileName?: string;
  errorFileName?: string;
  downloadUrl?: string;
  fileContentBase64?: string;
  errorContent?: string;
  fvuContentPreview?: string;
  fvuVersion?: string;
  selectedJar?: string;
  processingTimeMs?: number;
  headerDetails?: {
    tan?: string;
    formType?: string;
    quarter?: string;
    financialYear?: string;
    rpuSoftware?: string;
  };
  errors?: Array<{ line?: number; code?: string; message?: string }>;
}

const SAMPLE_TXT_CONTENT = [
  '1^FH^NS1^R^02112026^1^D^CALB06485D^1^Protean RPU 1.2^^^^^^^^',
  '2^BH^1^1^140^^^^^^^^CALB06485D^^BJFPM3886B^202728^202627^Q2^BLOCK DEVELOPMENT OFFICE^INDIA^1^DINHATA ROAD^DINHATA ROAD^^COOCHBEHAR^32^736170^TEST@EXAMPLE.COM^91^9563772488^^S^ARINDAM MONDAL^DDO^1^NA^NA^^^32^736170^TEST@EXAMPLE.COM^INDIA^91^9563772488^^390.00^^^^^N^^32^^^^^BJFPM3886B^^^^^^^^^1011710^^^^',
  '3^CD^1^1^1^N^^390.00^0.00^0.00^0.00^390.00^B^^2022804^^00026^^31072026^^390.00^390.00^^0.00^0.00^^^^^',
  '4^DD^1^1^1^O^^AMHPD7142D^CHANDAN DEY^^^^^^1023^^^Y^31072026^39000.00^^^^390.00^390.00^^31072026^1.0000^^^^^^^^^^^^^^^^^',
].join('\n');

export function FvuTester() {
  const [txtFile, setTxtFile] = useState<File | null>(null);
  const [csiFile, setCsiFile] = useState<File | null>(null);
  const [isValidating, setIsValidating] = useState(false);
  const [result, setResult] = useState<ValidationOutput | null>(null);
  const [clientError, setClientError] = useState<string | null>(null);

  const txtInputRef = useRef<HTMLInputElement>(null);
  const csiInputRef = useRef<HTMLInputElement>(null);

  const handleLoadSample = () => {
    const sampleTxt = new File([SAMPLE_TXT_CONTENT], 'form24q_sample.txt', { type: 'text/plain' });
    setTxtFile(sampleTxt);
    setCsiFile(null);
    if (csiInputRef.current) csiInputRef.current.value = '';
    setResult(null);
    setClientError(null);
  };

  const handleClearAll = () => {
    setTxtFile(null);
    setCsiFile(null);
    setResult(null);
    setClientError(null);
    if (txtInputRef.current) txtInputRef.current.value = '';
    if (csiInputRef.current) csiInputRef.current.value = '';
  };

  const handleDownload = async (fileName: string) => {
    if (!result) return;

    // 1. Direct base64 download in browser (fastest & most reliable)
    if (result.fileContentBase64) {
      try {
        const byteCharacters = atob(result.fileContentBase64);
        const byteNumbers = new Array(byteCharacters.length);
        for (let i = 0; i < byteCharacters.length; i++) {
          byteNumbers[i] = byteCharacters.charCodeAt(i);
        }
        const blob = new Blob([new Uint8Array(byteNumbers)], { type: 'application/octet-stream' });
        const url = window.URL.createObjectURL(blob);
        const a = document.createElement('a');
        a.href = url;
        a.download = fileName;
        document.body.appendChild(a);
        a.click();
        window.URL.revokeObjectURL(url);
        document.body.removeChild(a);
        return;
      } catch (e) {
        console.warn('Base64 download fallback failed:', e);
      }
    }

    // 2. Fallback to text preview/error content in memory
    const inlineText = result.status === 'SUCCESS' ? result.fvuContentPreview : result.errorContent;
    if (inlineText) {
      const blob = new Blob([inlineText], { type: 'application/octet-stream' });
      const url = window.URL.createObjectURL(blob);
      const a = document.createElement('a');
      a.href = url;
      a.download = fileName;
      document.body.appendChild(a);
      a.click();
      window.URL.revokeObjectURL(url);
      document.body.removeChild(a);
      return;
    }

    // 3. Verified fetch fallback from backend download endpoint (never save JSON errors as .fvu)
    try {
      const downloadEndpoint =
        result.downloadUrl && !result.downloadUrl.startsWith('data:')
          ? result.downloadUrl
          : `${BACKEND_URL}/api/v1/fvu/download?filename=${encodeURIComponent(fileName)}`;
      const res = await fetch(downloadEndpoint);
      const contentType = res.headers.get('content-type') || '';
      if (!res.ok || contentType.includes('application/json')) {
        let errMessage = 'Generated file could not be downloaded. Please re-run validation.';
        if (contentType.includes('application/json')) {
          try {
            const json = await res.json();
            errMessage = json.message || json.error || errMessage;
          } catch {}
        }
        setClientError(errMessage);
        return;
      }
      const blob = await res.blob();
      const url = window.URL.createObjectURL(blob);
      const a = document.createElement('a');
      a.href = url;
      a.download = fileName;
      document.body.appendChild(a);
      a.click();
      window.URL.revokeObjectURL(url);
      document.body.removeChild(a);
    } catch (err: any) {
      setClientError(err?.message || 'Failed to download FVU file.');
    }
  };

  const handleGenerateFvu = async (e: React.FormEvent) => {
    e.preventDefault();
    if (!txtFile) {
      setClientError('Please select a TDS/TCS statement (.txt) file first.');
      return;
    }

    setIsValidating(true);
    setClientError(null);
    setResult(null);

    try {
      const fileContent = await txtFile.text();
      const csiFileContent = csiFile ? await csiFile.text() : null;

      const res = await fetch(FVU_VALIDATE_URL, {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({
          email: 'developer@fastfvu.central',
          fileName: txtFile.name,
          fileContent,
          csiFileName: csiFile ? csiFile.name : null,
          csiFileContent,
          preferLocal: true,
        }),
      });

      const data = await res.json();

      let decodedPreview = '';
      if (data.fileContentBase64) {
        try {
          decodedPreview = atob(data.fileContentBase64);
        } catch {
          decodedPreview = '';
        }
      }

      if (data.status === 'PENDING' || data.pending || data.dispatchedToGithub) {
        setClientError(data.message || 'Validation job is still processing. Please retry in a moment.');
      } else if (!res.ok || data.status === 'FAILED' || data.success === false) {
        setResult({
          status: 'FAILED',
          message: data.message || data.error || 'Validation failed. Review the error report below.',
          errorFileName: data.errorFileName || txtFile.name.replace(/\.[^/.]+$/, '') + '.err',
          downloadUrl: data.downloadUrl,
          fileContentBase64: data.fileContentBase64,
          errorContent: data.errorContent || decodedPreview,
          errors: data.errors || [],
          fvuVersion: data.fvuVersion,
          selectedJar: data.selectedJar,
          processingTimeMs: data.processingTimeMs,
          headerDetails: data.headerDetails,
        });
      } else {
        setResult({
          status: 'SUCCESS',
          message: data.message || 'FVU file generated successfully!',
          fvuFileName: data.fvuFileName || txtFile.name.replace(/\.[^/.]+$/, '') + '.fvu',
          downloadUrl: data.downloadUrl,
          fileContentBase64: data.fileContentBase64,
          fvuContentPreview: data.fvuContentPreview || decodedPreview,
          fvuVersion: data.fvuVersion,
          selectedJar: data.selectedJar,
          processingTimeMs: data.processingTimeMs,
          headerDetails: data.headerDetails,
        });
      }
    } catch (err: any) {
      setClientError(err?.message || 'Network error while generating FVU file.');
    } finally {
      setIsValidating(false);
    }
  };

  return (
    <section id="fvu-tester" className="py-20 bg-slate-950 text-slate-100 border-t border-slate-800/80">
      <div className="max-w-5xl mx-auto px-4 sm:px-6 lg:px-8">
        <div className="text-center max-w-3xl mx-auto mb-12 space-y-3">
          <div className="inline-flex items-center space-x-2 bg-emerald-500/10 border border-emerald-500/20 px-3.5 py-1.5 rounded-full text-xs font-semibold text-emerald-400">
            <ShieldCheck className="w-4 h-4" />
            <span>Direct Local FVU Engine — No External Redirect</span>
          </div>
          <h2 className="text-3xl sm:text-4xl font-extrabold tracking-tight text-white">
            Upload .TXT & .CSI to Generate .FVU
          </h2>
          <p className="text-slate-400 text-base">
            Test TDS/TCS validation and .FVU file generation directly inside this project. Upload your .txt statement and optional .csi challan file below.
          </p>
        </div>

        <div className="bg-slate-900 border border-slate-800 rounded-2xl shadow-2xl overflow-hidden">
          <div className="bg-slate-950/70 px-6 py-4 border-b border-slate-800 flex flex-wrap items-center justify-between gap-3">
            <div className="flex items-center space-x-2 text-xs font-mono text-slate-300">
              <Terminal className="w-4 h-4 text-blue-400" />
              <span>POST /api/fvu/validate</span>
            </div>
            <div className="flex items-center space-x-2">
              <button
                type="button"
                onClick={handleLoadSample}
                className="inline-flex items-center space-x-1.5 text-xs font-medium bg-indigo-500/10 hover:bg-indigo-500/20 text-indigo-300 border border-indigo-500/30 px-3 py-1.5 rounded-lg transition-colors cursor-pointer"
              >
                <Sparkles className="w-3.5 h-3.5" />
                <span>Load Sample 24Q .TXT</span>
              </button>
              {(txtFile || csiFile || result) && (
                <button
                  type="button"
                  onClick={handleClearAll}
                  className="inline-flex items-center space-x-1.5 text-xs font-medium bg-slate-800 hover:bg-slate-700 text-slate-300 px-3 py-1.5 rounded-lg transition-colors cursor-pointer"
                >
                  <Trash2 className="w-3.5 h-3.5" />
                  <span>Reset</span>
                </button>
              )}
            </div>
          </div>

          <form onSubmit={handleGenerateFvu} className="p-6 sm:p-8 space-y-6">
            <div className="grid grid-cols-1 md:grid-cols-2 gap-6">
              {/* TXT Upload */}
              <div>
                <label className="block text-xs font-semibold uppercase tracking-wider text-blue-400 mb-2">
                  1. TDS / TCS Statement File (.txt) <span className="text-red-400">*</span>
                </label>
                <div
                  onClick={() => txtInputRef.current?.click()}
                  className={`border-2 border-dashed rounded-xl p-6 text-center cursor-pointer transition-all ${
                    txtFile
                      ? 'border-blue-500 bg-blue-500/10'
                      : 'border-slate-700 bg-slate-950/40 hover:border-blue-400 hover:bg-slate-800/40'
                  }`}
                >
                  <input
                    ref={txtInputRef}
                    type="file"
                    accept=".txt"
                    onChange={(e) => {
                      if (e.target.files?.[0]) {
                        setTxtFile(e.target.files[0]);
                        setClientError(null);
                      }
                    }}
                    className="hidden"
                  />
                  {txtFile ? (
                    <div className="flex flex-col items-center space-y-1 text-blue-300">
                      <FileCheck className="w-8 h-8 text-blue-400 mb-1" />
                      <span className="font-mono text-sm font-semibold break-all">{txtFile.name}</span>
                      <span className="text-xs text-slate-400">{(txtFile.size / 1024).toFixed(2)} KB</span>
                    </div>
                  ) : (
                    <div className="flex flex-col items-center space-y-2 text-slate-400">
                      <FileUp className="w-8 h-8 text-slate-500" />
                      <span className="text-sm font-medium text-slate-300">Click to select .TXT file</span>
                      <span className="text-xs text-slate-500">Form 24Q / 26Q / 27Q / 27EQ</span>
                    </div>
                  )}
                </div>
              </div>

              {/* CSI Upload */}
              <div>
                <label className="block text-xs font-semibold uppercase tracking-wider text-emerald-400 mb-2">
                  2. Challan Status Inquiry (.csi) <span className="text-slate-500 font-normal">(Optional)</span>
                </label>
                <div
                  onClick={() => csiInputRef.current?.click()}
                  className={`border-2 border-dashed rounded-xl p-6 text-center cursor-pointer transition-all ${
                    csiFile
                      ? 'border-emerald-500 bg-emerald-500/10'
                      : 'border-slate-700 bg-slate-950/40 hover:border-emerald-400 hover:bg-slate-800/40'
                  }`}
                >
                  <input
                    ref={csiInputRef}
                    type="file"
                    accept=".csi"
                    onChange={(e) => {
                      if (e.target.files?.[0]) {
                        setCsiFile(e.target.files[0]);
                      }
                    }}
                    className="hidden"
                  />
                  {csiFile ? (
                    <div className="flex flex-col items-center space-y-1 text-emerald-300">
                      <FileCheck className="w-8 h-8 text-emerald-400 mb-1" />
                      <span className="font-mono text-sm font-semibold break-all">{csiFile.name}</span>
                      <span className="text-xs text-slate-400">{(csiFile.size / 1024).toFixed(2)} KB</span>
                    </div>
                  ) : (
                    <div className="flex flex-col items-center space-y-2 text-slate-400">
                      <FileText className="w-8 h-8 text-slate-500" />
                      <span className="text-sm font-medium text-slate-300">Click to select .CSI file</span>
                      <span className="text-xs text-slate-500">Mandatory for Cash/Bank (&apos;C&apos;) challans</span>
                    </div>
                  )}
                </div>
              </div>
            </div>

            {clientError && (
              <div className="bg-red-950/50 border border-red-800 text-red-300 p-4 rounded-xl flex items-center gap-3 text-sm">
                <AlertCircle className="w-5 h-5 shrink-0 text-red-400" />
                <span>{clientError}</span>
              </div>
            )}

            <button
              type="submit"
              disabled={!txtFile || isValidating}
              className="w-full flex items-center justify-center gap-2 py-3.5 px-6 rounded-xl font-semibold text-white bg-gradient-to-r from-blue-600 to-indigo-600 hover:from-blue-500 hover:to-indigo-500 disabled:from-slate-800 disabled:to-slate-800 disabled:text-slate-500 transition-all shadow-lg shadow-blue-600/20 cursor-pointer"
            >
              {isValidating ? (
                <>
                  <Loader2 className="w-5 h-5 animate-spin" />
                  <span>Validating & Generating .FVU...</span>
                </>
              ) : (
                <>
                  <ShieldCheck className="w-5 h-5" />
                  <span>Validate & Generate .FVU File</span>
                </>
              )}
            </button>
          </form>

          {/* Output Panel */}
          {result && (
            <div className="border-t border-slate-800 bg-slate-950/60 p-6 sm:p-8 space-y-5">
              <div
                className={`p-4 rounded-xl border flex flex-col sm:flex-row items-start sm:items-center justify-between gap-4 ${
                  result.status === 'SUCCESS'
                    ? 'bg-emerald-500/10 border-emerald-500/30 text-emerald-300'
                    : 'bg-red-500/10 border-red-500/30 text-red-300'
                }`}
              >
                <div className="flex items-start gap-3">
                  {result.status === 'SUCCESS' ? (
                    <CheckCircle2 className="w-6 h-6 text-emerald-400 shrink-0 mt-0.5" />
                  ) : (
                    <AlertCircle className="w-6 h-6 text-red-400 shrink-0 mt-0.5" />
                  )}
                  <div>
                    <div className="font-bold text-base">
                      {result.status === 'SUCCESS' ? 'FVU File Generated Successfully!' : 'FVU Validation Failed'}
                    </div>
                    <p className="text-xs opacity-90 mt-0.5">{result.message}</p>
                    <div className="flex flex-wrap gap-3 mt-2 text-[11px] font-mono opacity-80">
                      {result.headerDetails?.tan && <span>TAN: {result.headerDetails.tan}</span>}
                      {result.headerDetails?.formType && <span>Form: {result.headerDetails.formType}</span>}
                      {result.fvuVersion && <span>FVU v{result.fvuVersion}</span>}
                      {result.selectedJar && <span>Engine: {result.selectedJar}</span>}
                      {result.processingTimeMs !== undefined && <span>{result.processingTimeMs}ms</span>}
                    </div>
                  </div>
                </div>

                {result.status === 'SUCCESS' && result.fvuFileName && (
                  <button
                    type="button"
                    onClick={() => handleDownload(result.fvuFileName!)}
                    className="shrink-0 inline-flex items-center gap-2 bg-emerald-600 hover:bg-emerald-500 text-white font-semibold text-xs px-4 py-2.5 rounded-xl shadow-md transition-colors cursor-pointer"
                  >
                    <Download className="w-4 h-4" />
                    <span>Download {result.fvuFileName}</span>
                  </button>
                )}

                {result.status === 'FAILED' && result.errorFileName && (
                  <button
                    type="button"
                    onClick={() => handleDownload(result.errorFileName!)}
                    className="shrink-0 inline-flex items-center gap-2 bg-red-600 hover:bg-red-500 text-white font-semibold text-xs px-4 py-2.5 rounded-xl shadow-md transition-colors cursor-pointer"
                  >
                    <Download className="w-4 h-4" />
                    <span>Download {result.errorFileName}</span>
                  </button>
                )}
              </div>

              {/* Error List */}
              {result.status === 'FAILED' && result.errors && result.errors.length > 0 && (
                <div className="space-y-2">
                  <div className="text-xs font-mono uppercase tracking-wider text-slate-400">
                    Validation Errors ({result.errors.length})
                  </div>
                  <div className="space-y-2 max-h-60 overflow-y-auto pr-1">
                    {result.errors.map((err, idx) => (
                      <div key={idx} className="p-3 rounded-xl bg-red-950/40 border border-red-800/60 text-xs">
                        <div className="flex items-center justify-between font-mono font-semibold text-red-400 mb-1">
                          <span>Line {err.line || idx + 1}</span>
                          <span>{err.code || 'T-FV-ERR'}</span>
                        </div>
                        <div className="text-slate-200">{err.message}</div>
                      </div>
                    ))}
                  </div>
                </div>
              )}

              {/* File Preview */}
              {(result.fvuContentPreview || result.errorContent) && (
                <div className="space-y-2">
                  <div className="text-xs font-mono uppercase tracking-wider text-slate-400">
                    Generated Output Preview ({result.status === 'SUCCESS' ? result.fvuFileName : result.errorFileName})
                  </div>
                  <pre className="bg-slate-900 border border-slate-800 rounded-xl p-4 font-mono text-xs text-slate-200 overflow-x-auto max-h-64 whitespace-pre-wrap">
                    {result.status === 'SUCCESS' ? result.fvuContentPreview : result.errorContent}
                  </pre>
                </div>
              )}
            </div>
          )}
        </div>
      </div>
    </section>
  );
}
