import React, { useEffect, useRef, useState } from 'react';
import { Button } from '@astryxdesign/core/Button';
import { Card } from '@astryxdesign/core/Card';
import { Banner } from '@astryxdesign/core/Banner';
import { Play, Trash2, Upload } from 'lucide-react';
import type { FormFieldInfo, PdfMetadata, UploadedFile } from '../types';
import type { ToolPanelProps } from './OrganizeTools';
import { DropZone } from '../components/DropZone';
import { DrawingCanvas, type StrokeData } from '../components/DrawingCanvas';
import { InteractivePdfEditor } from '../components/InteractivePdfEditor';
import { PdfPreview, type PdfOverlayRect } from '../components/PdfPreview';
import { downloadBytes, pdfEngine } from '../worker/client';

export function EditAndStampTools({
  toolId,
  initialFile,
  onOutputReady,
  onFileChange,
  output,
}: ToolPanelProps) {
  const [files, setFiles] = useState<UploadedFile[]>(initialFile ? [initialFile] : []);
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const [previewPage, setPreviewPage] = useState(1);

  // Edit PDF state
  const [editTexts, setEditTexts] = useState<
    Array<{ page: number; x: number; y: number; text: string; font_size: number; color: string }>
  >([]);
  const [editShapes, setEditShapes] = useState<
    Array<{ page: number; kind: 'rect' | 'highlight' | 'line'; x: number; y: number; width: number; height: number; color: string }>
  >([]);
  const [newText, setNewText] = useState('Approved by PdfManKit');
  const [newTextSize, setNewTextSize] = useState(14);
  const [newTextColor, setNewTextColor] = useState('#1e3a8a');
  const [editClickMode, setEditClickMode] = useState<'text' | 'highlight' | 'rect'>('text');
  const [editInkStrokes, setEditInkStrokes] = useState<StrokeData[]>([]);

  // Sign PDF state
  const [signTab, setSignTab] = useState<'draw' | 'type' | 'upload'>('draw');
  const [typedSig, setTypedSig] = useState('Alex Rivera');
  const [sigColor, setSigColor] = useState('#1e3a8a');
  const [signerName, setSignerName] = useState('Alex Rivera');
  const [signDate, setSignDate] = useState(() => new Date().toISOString().slice(0, 10));
  const [signRange, setSignRange] = useState('last');
  const [sigBox, setSigBox] = useState({ x: 350, y: 80, width: 185, height: 64 });
  const [sigBorder, setSigBorder] = useState(false);
  const [uploadedSigBytes, setUploadedSigBytes] = useState<Uint8Array | null>(null);
  const sigPngGetterRef = useRef<(() => Promise<Uint8Array>) | null>(null);

  // Fill Form state
  const [formFields, setFormFields] = useState<FormFieldInfo[]>([]);
  const [formValues, setFormValues] = useState<Record<string, string>>({});
  const [flattenAfterFill, setFlattenAfterFill] = useState(false);
  const [useOxideFlatten, setUseOxideFlatten] = useState(false);

  // Redact state
  const [redactEngine, setRedactEngine] = useState<'core' | 'oxide'>('oxide');
  const [redactTerms, setRedactTerms] = useState('SECRET-2026-ALPHA');
  const [redactRects, setRedactRects] = useState<
    Array<{ page: number; x: number; y: number; width: number; height: number; label: string }>
  >([]);
  const [redactLabel, setRedactLabel] = useState('REDACTED');
  const [redactColor, setRedactColor] = useState('#000000');
  const [redactStripMeta, setRedactStripMeta] = useState(true);

  // Watermark state
  const [wmKind, setWmKind] = useState<'text' | 'image'>('text');
  const [wmText, setWmText] = useState('CONFIDENTIAL');
  const [wmSize, setWmSize] = useState(48);
  const [wmColor, setWmColor] = useState('#4f46e5');
  const [wmOpacity, setWmOpacity] = useState(0.25);
  const [wmAngle, setWmAngle] = useState(45);
  const [wmPos, setWmPos] = useState('center');
  const [wmLayer, setWmLayer] = useState<'over' | 'under'>('over');
  const [wmImageBytes, setWmImageBytes] = useState<Uint8Array | null>(null);
  const [wmScale, setWmScale] = useState(0.4);
  const [pageRange, setPageRange] = useState('all');

  // Page numbers
  const [pnTemplate, setPnTemplate] = useState('Page {page} of {total}');
  const [pnStart, setPnStart] = useState(1);
  const [pnPos, setPnPos] = useState('bottom_center');
  const [pnSize, setPnSize] = useState(10.5);
  const [pnColor, setPnColor] = useState('#334155');
  const [pnSkipFirst, setPnSkipFirst] = useState(false);

  // Bates numbering
  const [batesPrefix, setBatesPrefix] = useState('CASE-2026-');
  const [batesSuffix, setBatesSuffix] = useState('');
  const [batesStart, setBatesStart] = useState(1);
  const [batesDigits, setBatesDigits] = useState(6);
  const [batesPos, setBatesPos] = useState('bottom_right');
  const [batesSubLabel, setBatesSubLabel] = useState('CONFIDENTIAL');
  const [batesColor, setBatesColor] = useState('#0f172a');

  // Headers & Footers
  const [hf, setHf] = useState({
    header_left: 'PdfManKit Document',
    header_center: '',
    header_right: '{date}',
    footer_left: 'Confidential',
    footer_center: 'Page {page} of {total}',
    footer_right: '',
    draw_divider: true,
    skip_first_page: false,
    date_text: new Date().toISOString().slice(0, 10),
    title_text: 'Report',
  });

  // Metadata
  const [meta, setMeta] = useState<PdfMetadata>({
    title: '',
    author: '',
    subject: '',
    keywords: '',
    creator: '',
    producer: '',
    creation_date: '',
    mod_date: '',
    custom: {},
    strip_all: false,
    strip_xmp: true,
  });

  // Invert colours
  const [invertMode, setInvertMode] = useState<'blend' | 'deep'>('blend');
  const [invertBg, setInvertBg] = useState('#0b0f19');

  useEffect(() => {
    if (initialFile) setFiles([initialFile]);
  }, [initialFile?.id]);

  // Auto-load form fields or metadata when a PDF is loaded
  useEffect(() => {
    const f = files[0];
    if (!f) return;
    if (toolId === 'fill-form') {
      pdfEngine
        .inspectFormFields(f.bytes)
        .then((list) => {
          setFormFields(list);
          const init: Record<string, string> = {};
          for (const field of list) init[field.name] = field.value;
          setFormValues(init);
        })
        .catch(() => setFormFields([]));
    } else if (toolId === 'edit-metadata') {
      pdfEngine
        .getMetadata(f.bytes)
        .then((m) => setMeta((prev) => ({ ...prev, ...m, strip_all: false })))
        .catch(() => {});
    }
  }, [files[0]?.id, toolId]);

  const addRawFiles = async (list: File[]) => {
    setError(null);
    const f = list[0];
    if (!f) return;
    const buf = new Uint8Array(await f.arrayBuffer());
    let pageCount: number | undefined;
    try {
      pageCount = (await pdfEngine.inspectPdf(buf)).page_count;
    } catch {}
    const uploaded: UploadedFile = { id: `${Date.now()}`, name: f.name, bytes: buf, size: buf.length, pageCount };
    setFiles([uploaded]);
    onFileChange?.(uploaded);
  };

  const loadSample = async () => {
    setError(null);
    const withForm = toolId === 'fill-form' || toolId === 'flatten';
    const bytes = await pdfEngine.createSamplePdf(3, withForm);
    const uploaded: UploadedFile = {
      id: `sample-${Date.now()}`,
      name: withForm ? 'sample-form.pdf' : 'sample-document.pdf',
      bytes,
      size: bytes.length,
      pageCount: 3,
    };
    setFiles([uploaded]);
    onFileChange?.(uploaded);
  };

  const runTool = async () => {
    if (!files[0]) {
      setError('Upload a PDF or load the Sample PDF first.');
      return;
    }
    setBusy(true);
    setError(null);
    try {
      const pdf = files[0].bytes;
      const base = files[0].name.replace(/\.pdf$/i, '');

      switch (toolId) {
        case 'edit-pdf': {
          // Map freehand ink pad strokes into bottom of current preview page
          const mappedStrokes = editInkStrokes.map((s) => ({
            page: previewPage,
            color: s.color,
            stroke_width: s.stroke_width,
            points: s.points.map(([x, y]) => [60 + x * 0.9, 260 - y * 0.9]),
          }));
          const out = await pdfEngine.editPdf(pdf, {
            texts: editTexts,
            shapes: editShapes,
            strokes: mappedStrokes,
          });
          onOutputReady({ bytes: out, filename: `${base}-edited.pdf`, mimeType: 'application/pdf', message: 'Applied annotations & ink strokes' });
          break;
        }
        case 'sign-pdf': {
          let sigImg: Uint8Array | undefined;
          if (signTab === 'draw' && sigPngGetterRef.current) {
            const png = await sigPngGetterRef.current();
            if (png.length > 0) sigImg = png;
          } else if (signTab === 'upload' && uploadedSigBytes) {
            sigImg = uploadedSigBytes;
          }
          const out = await pdfEngine.signPdf(
            pdf,
            {
              page_range: signRange,
              ...sigBox,
              typed_signature: signTab === 'type' ? typedSig : '',
              color: sigColor,
              signer_name: signerName,
              date_text: signDate,
              show_border: sigBorder,
            },
            sigImg
          );
          onOutputReady({ bytes: out, filename: `${base}-signed.pdf`, mimeType: 'application/pdf', message: 'Signed PDF cleanly' });
          break;
        }
        case 'fill-form': {
          let out = await pdfEngine.fillPdfForm(pdf, {
            values: formValues,
            flatten: flattenAfterFill && !useOxideFlatten,
          });
          let note = flattenAfterFill ? 'Filled & flattened form' : 'Filled form fields';
          if (flattenAfterFill && useOxideFlatten) {
            const flat = await pdfEngine.flattenPdfOxide(out);
            out = flat.data;
            note = `Filled & flattened${flat.warnings.length ? ` (${flat.warnings.length} note${flat.warnings.length === 1 ? '' : 's'})` : ''}`;
          }
          onOutputReady({
            bytes: out,
            filename: `${base}-filled.pdf`,
            mimeType: 'application/pdf',
            message: note,
          });
          break;
        }
        case 'flatten': {
          const out = await pdfEngine.flattenPdf(pdf);
          onOutputReady({ bytes: out, filename: `${base}-flattened.pdf`, mimeType: 'application/pdf', message: 'Flattened all form fields & annotations' });
          break;
        }
        case 'redact': {
          const terms = redactTerms
            .split('\n')
            .map((t) => t.trim())
            .filter(Boolean);
          if (terms.length === 0 && redactRects.length === 0) {
            throw new Error('Draw at least one redaction box on the preview or enter text terms to redact.');
          }
          if (redactEngine === 'oxide') {
            const res = await pdfEngine.redactPdfDestructive(pdf, {
              terms,
              rects: redactRects,
              fillColor: redactColor,
              scrubMetadata: redactStripMeta,
              caseInsensitive: true,
            });
            onOutputReady({
              bytes: res.data,
              filename: `${base}-redacted.pdf`,
              mimeType: 'application/pdf',
              message: `Permanently redacted ${res.stats.regions} region(s) & removed ${res.stats.glyphs_removed} text fragment(s)`,
            });
          } else {
            const out = await pdfEngine.redactPdf(pdf, {
              rects: redactRects,
              text_terms: terms,
              fill_color: redactColor,
              strip_metadata: redactStripMeta,
            });
            onOutputReady({ bytes: out, filename: `${base}-redacted.pdf`, mimeType: 'application/pdf', message: `Redacted ${redactRects.length} region(s) & ${terms.length} term(s)` });
          }
          break;
        }
        case 'watermark': {
          const out = await pdfEngine.addWatermark(
            pdf,
            {
              kind: wmKind,
              text: wmText,
              font_size: wmSize,
              color: wmColor,
              opacity: wmOpacity,
              angle: wmAngle,
              position: wmPos,
              layer: wmLayer,
              image_scale: wmScale,
              page_range: pageRange,
            },
            wmKind === 'image' ? wmImageBytes ?? undefined : undefined
          );
          onOutputReady({ bytes: out, filename: `${base}-watermarked.pdf`, mimeType: 'application/pdf', message: 'Watermark applied' });
          break;
        }
        case 'page-numbers': {
          const out = await pdfEngine.addPageNumbers(pdf, {
            template: pnTemplate,
            start_number: pnStart,
            position: pnPos,
            font_size: pnSize,
            color: pnColor,
            skip_first_page: pnSkipFirst,
            page_range: pageRange,
          });
          onOutputReady({ bytes: out, filename: `${base}-numbered.pdf`, mimeType: 'application/pdf', message: 'Page numbers added' });
          break;
        }
        case 'bates-numbering': {
          const out = await pdfEngine.addBatesNumbering(pdf, {
            prefix: batesPrefix,
            suffix: batesSuffix,
            start_number: batesStart,
            digits: batesDigits,
            position: batesPos,
            sub_label: batesSubLabel,
            color: batesColor,
            page_range: pageRange,
          });
          onOutputReady({ bytes: out, filename: `${base}-bates.pdf`, mimeType: 'application/pdf', message: 'Bates numbers stamped' });
          break;
        }
        case 'headers-footers': {
          const out = await pdfEngine.addHeadersFooters(pdf, {
            ...hf,
            page_range: pageRange,
          });
          onOutputReady({ bytes: out, filename: `${base}-headers-footers.pdf`, mimeType: 'application/pdf', message: 'Headers & footers added' });
          break;
        }
        case 'edit-metadata': {
          const out = await pdfEngine.editMetadata(pdf, meta);
          onOutputReady({
            bytes: out,
            filename: `${base}-metadata.pdf`,
            mimeType: 'application/pdf',
            message: meta.strip_all ? 'Stripped all PDF metadata' : 'Updated PDF metadata',
          });
          break;
        }
        case 'invert-colours': {
          const out = await pdfEngine.invertPdfColours(pdf, {
            mode: invertMode,
            page_range: pageRange,
            background_hex: invertBg,
          });
          onOutputReady({ bytes: out, filename: `${base}-inverted.pdf`, mimeType: 'application/pdf', message: `Inverted colours (${invertMode} mode)` });
          break;
        }
      }
    } catch (e: any) {
      setError(e?.message || String(e));
    } finally {
      setBusy(false);
    }
  };

  // Overlay rectangles to display on preview canvas for Redact / Sign / Edit
  const overlays: PdfOverlayRect[] =
    toolId === 'redact'
      ? redactRects.map((r) => ({ ...r, color: 'rgba(15, 23, 42, 0.85)' }))
      : toolId === 'sign-pdf'
      ? [{ page: previewPage, ...sigBox, color: 'rgba(79, 70, 229, 0.20)', label: 'Signature Box' }]
      : toolId === 'edit-pdf'
      ? editShapes.map((s) => ({
          page: s.page,
          x: s.x,
          y: s.y,
          width: s.width,
          height: s.height,
          color: s.kind === 'highlight' ? 'rgba(250, 204, 21, 0.45)' : 'rgba(59, 130, 246, 0.22)',
          label: s.kind,
        }))
      : [];

  if (toolId === 'edit-pdf') {
    return (
      <InteractivePdfEditor
        initialFile={initialFile}
        onOutputReady={onOutputReady}
        onFileChange={onFileChange}
        output={output}
      />
    );
  }

  return (
    <div className="grid grid-cols-1 lg:grid-cols-12 gap-6 items-start">
      <div className="lg:col-span-5 space-y-5">
        <DropZone
          files={files}
          onFilesAdded={addRawFiles}
          onRemove={() => {
            setFiles([]);
            onFileChange?.(null);
          }}
          onLoadSample={loadSample}
          sampleLabel={toolId === 'fill-form' || toolId === 'flatten' ? 'Load Sample Form PDF' : 'Load Sample PDF'}
        />

        <Card padding={4}>
        <div className="space-y-4">
          {toolId === 'sign-pdf' && (
            <div className="space-y-3">
              <div className="grid grid-cols-3 gap-1.5">
                {([['draw', 'Draw Pad'], ['type', 'Type Script'], ['upload', 'Upload PNG']] as const).map(([t, lbl]) => (
                  <button
                    key={t}
                    type="button"
                    onClick={() => setSignTab(t)}
                    className={`py-1.5 rounded-lg border text-xs font-semibold ${
                      signTab === t ? 'border-blue-ring bg-blue-subtle text-blue-vivid' : 'border-border text-primary'
                    }`}
                  >
                    {lbl}
                  </button>
                ))}
              </div>

              {signTab === 'draw' && (
                <DrawingCanvas
                  height={150}
                  onChange={(_, getPng) => {
                    sigPngGetterRef.current = getPng;
                  }}
                />
              )}

              {signTab === 'type' && (
                <div className="space-y-2">
                  <input
                    type="text"
                    value={typedSig}
                    onChange={(e) => setTypedSig(e.target.value)}
                    placeholder="Your signature text"
                    className="w-full px-3 py-2 rounded-lg border border-border text-lg italic font-serif"
                  />
                  <label className="flex items-center gap-2 text-xs text-secondary">
                    Ink Color
                    <input type="color" value={sigColor} onChange={(e) => setSigColor(e.target.value)} />
                  </label>
                </div>
              )}

              {signTab === 'upload' && (
                <label className="flex flex-col items-center justify-center p-4 rounded-xl border-2 border-dashed border-border-strong cursor-pointer hover:border-indigo-400 text-xs text-secondary">
                  <Upload className="w-5 h-5 text-indigo-500 mb-1" />
                  {uploadedSigBytes ? `Loaded signature (${uploadedSigBytes.length} bytes)` : 'Upload PNG or JPEG signature'}
                  <input
                    type="file"
                    accept="image/png,image/jpeg"
                    className="hidden"
                    onChange={async (e) => {
                      const f = e.target.files?.[0];
                      if (f) setUploadedSigBytes(new Uint8Array(await f.arrayBuffer()));
                    }}
                  />
                </label>
              )}

              <div className="grid grid-cols-2 gap-2">
                <label className="text-xs">
                  <span className="text-secondary">Signer Name</span>
                  <input type="text" value={signerName} onChange={(e) => setSignerName(e.target.value)} className="mt-1 w-full px-2.5 py-1.5 rounded-lg border border-border" />
                </label>
                <label className="text-xs">
                  <span className="text-secondary">Date Stamp</span>
                  <input type="text" value={signDate} onChange={(e) => setSignDate(e.target.value)} className="mt-1 w-full px-2.5 py-1.5 rounded-lg border border-border font-mono" />
                </label>
              </div>
              <div className="grid grid-cols-3 gap-2">
                <label className="text-xs">
                  <span className="text-secondary">Pages</span>
                  <input type="text" value={signRange} onChange={(e) => setSignRange(e.target.value)} className="mt-1 w-full px-2 py-1.5 rounded-lg border border-border font-mono" />
                </label>
                <label className="text-xs">
                  <span className="text-secondary">X (pt)</span>
                  <input type="number" value={sigBox.x} onChange={(e) => setSigBox((b) => ({ ...b, x: Number(e.target.value) }))} className="mt-1 w-full px-2 py-1.5 rounded-lg border border-border font-mono" />
                </label>
                <label className="text-xs">
                  <span className="text-secondary">Y (pt)</span>
                  <input type="number" value={sigBox.y} onChange={(e) => setSigBox((b) => ({ ...b, y: Number(e.target.value) }))} className="mt-1 w-full px-2 py-1.5 rounded-lg border border-border font-mono" />
                </label>
              </div>
              <p className="text-[11px] text-secondary">Tip: Click directly on the PDF preview to reposition the signature box.</p>
              <label className="flex items-center gap-2 text-xs text-primary">
                <input type="checkbox" checked={sigBorder} onChange={(e) => setSigBorder(e.target.checked)} className="accent-indigo-600" />
                Show subtle border frame around signature
              </label>
            </div>
          )}

          {toolId === 'fill-form' && (
            <div className="space-y-3">
              <div className="flex items-center justify-between">
                <span className="text-xs font-semibold text-primary">Detected Form Fields ({formFields.length})</span>
              </div>
              {formFields.length === 0 ? (
                <p className="text-xs text-secondary bg-muted border border-border rounded-lg p-3">
                  No fillable fields detected yet. Upload a fillable PDF or click <strong>Load Sample Form PDF</strong> above.
                </p>
              ) : (
                <div className="space-y-2.5 max-h-72 overflow-y-auto pr-1">
                  {formFields.map((field) => (
                    <div key={field.name} className="space-y-1">
                      <label className="flex items-center justify-between text-xs">
                        <span className="font-medium text-primary">{field.name}</span>
                        <span className="font-mono text-[10px] px-1.5 py-0.5 rounded bg-muted text-secondary">{field.field_type}</span>
                      </label>
                      {field.field_type === 'Checkbox' ? (
                        <label className="flex items-center gap-2 text-xs text-primary">
                          <input
                            type="checkbox"
                            checked={['true', 'yes', 'on', '1'].includes((formValues[field.name] || '').toLowerCase())}
                            onChange={(e) => setFormValues((v) => ({ ...v, [field.name]: e.target.checked ? 'true' : 'false' }))}
                            className="accent-indigo-600"
                          />
                          Checked
                        </label>
                      ) : field.options.length > 0 ? (
                        <select
                          value={formValues[field.name] || ''}
                          onChange={(e) => setFormValues((v) => ({ ...v, [field.name]: e.target.value }))}
                          className="w-full px-2.5 py-1.5 rounded-lg border border-border text-xs bg-surface"
                        >
                          <option value="">Select…</option>
                          {field.options.map((opt) => (
                            <option key={opt} value={opt}>{opt}</option>
                          ))}
                        </select>
                      ) : (
                        <input
                          type="text"
                          value={formValues[field.name] || ''}
                          onChange={(e) => setFormValues((v) => ({ ...v, [field.name]: e.target.value }))}
                          placeholder={`Enter ${field.name}`}
                          className="w-full px-2.5 py-1.5 rounded-lg border border-border text-xs"
                        />
                      )}
                    </div>
                  ))}
                </div>
              )}
              <label className="flex items-center gap-2 text-xs text-primary pt-1">
                <input
                  type="checkbox"
                  checked={flattenAfterFill}
                  onChange={(e) => setFlattenAfterFill(e.target.checked)}
                  className="accent-indigo-600"
                />
                Flatten form after filling (make non-editable)
              </label>
              {flattenAfterFill && (
                <label className="flex items-center gap-2 text-xs text-secondary pl-5">
                  <input
                    type="checkbox"
                    checked={useOxideFlatten}
                    onChange={(e) => setUseOxideFlatten(e.target.checked)}
                    className="accent-indigo-600"
                  />
                  Use high-fidelity form &amp; annotation flattening
                </label>
              )}
              {files[0] && (
                <div className="flex flex-wrap gap-2 pt-1">
                  <Button
                    label="Export form data"
                    variant="secondary"
                    size="sm"
                    isDisabled={busy}
                    onClick={async () => {
                      setBusy(true);
                      setError(null);
                      try {
                        const res = await pdfEngine.exportFormData(files[0].bytes, 'xfdf');
                        downloadBytes(
                          res.data,
                          `${files[0].name.replace(/\.pdf$/i, '')}-form.xfdf`,
                          'application/vnd.adobe.xfdf'
                        );
                      } catch (e: any) {
                        setError(e?.message || String(e));
                      } finally {
                        setBusy(false);
                      }
                    }}
                  />
                  <Button
                    label="Export compact form data"
                    variant="secondary"
                    size="sm"
                    isDisabled={busy}
                    onClick={async () => {
                      setBusy(true);
                      setError(null);
                      try {
                        const res = await pdfEngine.exportFormData(files[0].bytes, 'fdf');
                        downloadBytes(
                          res.data,
                          `${files[0].name.replace(/\.pdf$/i, '')}-form.fdf`,
                          'application/vnd.fdf'
                        );
                      } catch (e: any) {
                        setError(e?.message || String(e));
                      } finally {
                        setBusy(false);
                      }
                    }}
                  />
                </div>
              )}
            </div>
          )}

          {toolId === 'flatten' && (
            <p className="text-xs text-secondary">
              Permanently bakes all interactive AcroForm fields, checkboxes, and page annotations into static vector page content and removes <code className="font-mono">/AcroForm</code> and <code className="font-mono">/Annots</code>.
            </p>
          )}

          {toolId === 'redact' && (
            <div className="space-y-3">
              <div className="grid grid-cols-2 gap-1.5">
                {([
                  ['oxide', 'Permanent redaction'],
                  ['core', 'PdfManKit Core'],
                ] as const).map(([eng, lbl]) => (
                  <button
                    key={eng}
                    type="button"
                    onClick={() => setRedactEngine(eng)}
                    className={`py-1.5 rounded-lg border text-xs font-semibold ${
                      redactEngine === eng
                        ? 'border-blue-ring bg-blue-subtle text-blue-vivid'
                        : 'border-border text-primary'
                    }`}
                  >
                    {lbl}
                  </button>
                ))}
              </div>
              <p className="text-xs text-secondary">
                <strong>Drag boxes</strong> directly on the PDF preview and/or list terms below. <strong>Permanent redaction</strong> finds the text even inside encoded fonts and removes it from the document.
              </p>
              <label className="block text-xs">
                <span className="font-semibold text-primary">Text Terms to Scrub (one per line)</span>
                <textarea
                  rows={3}
                  value={redactTerms}
                  onChange={(e) => setRedactTerms(e.target.value)}
                  className="mt-1 w-full px-3 py-2 rounded-lg border border-border font-mono text-xs"
                  placeholder="SECRET-2026-ALPHA"
                />
              </label>
              <div className="grid grid-cols-2 gap-2">
                <label className="text-xs">
                  <span className="text-secondary">Box Label</span>
                  <input type="text" value={redactLabel} onChange={(e) => setRedactLabel(e.target.value)} className="mt-1 w-full px-2.5 py-1.5 rounded-lg border border-border text-xs" />
                </label>
                <label className="text-xs">
                  <span className="text-secondary">Box Color</span>
                  <input type="color" value={redactColor} onChange={(e) => setRedactColor(e.target.value)} className="mt-1 w-full h-8 rounded border border-border" />
                </label>
              </div>
              {redactRects.length > 0 && (
                <div className="space-y-1 max-h-28 overflow-y-auto">
                  {redactRects.map((r, i) => (
                    <div key={i} className="flex items-center justify-between text-[11px] font-mono px-2 py-1 rounded bg-muted border border-border">
                      <span>p.{r.page} [{r.x}, {r.y}, {r.width}×{r.height}]</span>
                      <button onClick={() => setRedactRects((p) => p.filter((_, idx) => idx !== i))} className="text-rose-600">
                        <Trash2 className="w-3 h-3" />
                      </button>
                    </div>
                  ))}
                </div>
              )}
              <label className="flex items-center gap-2 text-xs text-primary">
                <input type="checkbox" checked={redactStripMeta} onChange={(e) => setRedactStripMeta(e.target.checked)} className="accent-indigo-600" />
                Also strip document metadata
              </label>
            </div>
          )}

          {toolId === 'watermark' && (
            <div className="space-y-3">
              <div className="grid grid-cols-2 gap-2">
                {(['text', 'image'] as const).map((k) => (
                  <button
                    key={k}
                    type="button"
                    onClick={() => setWmKind(k)}
                    className={`py-1.5 rounded-lg border text-xs font-semibold capitalize ${
                      wmKind === k ? 'border-blue-ring bg-blue-subtle text-blue-vivid' : 'border-border text-primary'
                    }`}
                  >
                    {k} Watermark
                  </button>
                ))}
              </div>
              {wmKind === 'text' ? (
                <>
                  <input type="text" value={wmText} onChange={(e) => setWmText(e.target.value)} className="w-full px-3 py-2 rounded-lg border border-border text-sm font-semibold" />
                  <div className="grid grid-cols-2 gap-2">
                    <label className="text-xs">
                      <span className="text-secondary">Font Size ({wmSize}pt)</span>
                      <input type="range" min={14} max={110} value={wmSize} onChange={(e) => setWmSize(Number(e.target.value))} className="mt-1 w-full accent-indigo-600" />
                    </label>
                    <label className="text-xs">
                      <span className="text-secondary">Color</span>
                      <input type="color" value={wmColor} onChange={(e) => setWmColor(e.target.value)} className="mt-1 w-full h-8 rounded border border-border" />
                    </label>
                  </div>
                </>
              ) : (
                <div className="space-y-2">
                  <label className="flex flex-col items-center p-4 rounded-xl border-2 border-dashed border-border-strong cursor-pointer text-xs text-secondary">
                    <Upload className="w-4 h-4 text-indigo-500 mb-1" />
                    {wmImageBytes ? `Loaded image (${wmImageBytes.length} bytes)` : 'Upload PNG/JPEG watermark logo'}
                    <input
                      type="file"
                      accept="image/png,image/jpeg"
                      className="hidden"
                      onChange={async (e) => {
                        const f = e.target.files?.[0];
                        if (f) setWmImageBytes(new Uint8Array(await f.arrayBuffer()));
                      }}
                    />
                  </label>
                  <label className="block text-xs">
                    <span className="text-secondary">Image Scale ({Math.round(wmScale * 100)}% of page width)</span>
                    <input type="range" min={0.1} max={0.9} step={0.05} value={wmScale} onChange={(e) => setWmScale(Number(e.target.value))} className="mt-1 w-full accent-indigo-600" />
                  </label>
                </div>
              )}
              <div className="grid grid-cols-2 gap-2">
                <label className="text-xs">
                  <span className="text-secondary">Opacity ({Math.round(wmOpacity * 100)}%)</span>
                  <input type="range" min={0.05} max={1} step={0.05} value={wmOpacity} onChange={(e) => setWmOpacity(Number(e.target.value))} className="mt-1 w-full accent-indigo-600" />
                </label>
                <label className="text-xs">
                  <span className="text-secondary">Angle ({wmAngle}°)</span>
                  <input type="range" min={-90} max={90} value={wmAngle} onChange={(e) => setWmAngle(Number(e.target.value))} className="mt-1 w-full accent-indigo-600" />
                </label>
              </div>
              <div className="grid grid-cols-2 gap-2">
                <label className="text-xs">
                  <span className="text-secondary">Position</span>
                  <select value={wmPos} onChange={(e) => setWmPos(e.target.value)} className="mt-1 w-full px-2.5 py-2 rounded-lg border border-border bg-surface">
                    <option value="center">Center</option>
                    <option value="tile">Tiled Grid</option>
                    <option value="top_left">Top Left</option>
                    <option value="top_right">Top Right</option>
                    <option value="bottom_left">Bottom Left</option>
                    <option value="bottom_right">Bottom Right</option>
                  </select>
                </label>
                <label className="text-xs">
                  <span className="text-secondary">Layer</span>
                  <select value={wmLayer} onChange={(e) => setWmLayer(e.target.value as any)} className="mt-1 w-full px-2.5 py-2 rounded-lg border border-border bg-surface">
                    <option value="over">Over Page Content</option>
                    <option value="under">Behind Page Content</option>
                  </select>
                </label>
              </div>
            </div>
          )}

          {toolId === 'page-numbers' && (
            <div className="space-y-3">
              <label className="block text-xs">
                <span className="font-semibold text-primary">Format Template</span>
                <input type="text" value={pnTemplate} onChange={(e) => setPnTemplate(e.target.value)} className="mt-1 w-full px-3 py-2 rounded-lg border border-border font-mono" />
              </label>
              <div className="grid grid-cols-2 gap-2">
                <label className="text-xs">
                  <span className="text-secondary">Position</span>
                  <select value={pnPos} onChange={(e) => setPnPos(e.target.value)} className="mt-1 w-full px-2.5 py-2 rounded-lg border border-border bg-surface">
                    <option value="bottom_center">Bottom Center</option>
                    <option value="bottom_right">Bottom Right</option>
                    <option value="bottom_left">Bottom Left</option>
                    <option value="top_center">Top Center</option>
                    <option value="top_right">Top Right</option>
                    <option value="top_left">Top Left</option>
                  </select>
                </label>
                <label className="text-xs">
                  <span className="text-secondary">Start Number</span>
                  <input type="number" min={1} value={pnStart} onChange={(e) => setPnStart(Number(e.target.value))} className="mt-1 w-full px-2.5 py-2 rounded-lg border border-border font-mono" />
                </label>
              </div>
              <div className="grid grid-cols-2 gap-2">
                <label className="text-xs">
                  <span className="text-secondary">Font Size</span>
                  <input type="number" value={pnSize} onChange={(e) => setPnSize(Number(e.target.value))} className="mt-1 w-full px-2.5 py-1.5 rounded-lg border border-border font-mono" />
                </label>
                <label className="text-xs">
                  <span className="text-secondary">Color</span>
                  <input type="color" value={pnColor} onChange={(e) => setPnColor(e.target.value)} className="mt-1 w-full h-8 rounded border border-border" />
                </label>
              </div>
              <label className="flex items-center gap-2 text-xs text-primary">
                <input type="checkbox" checked={pnSkipFirst} onChange={(e) => setPnSkipFirst(e.target.checked)} className="accent-indigo-600" />
                Skip numbering on cover/first page
              </label>
            </div>
          )}

          {toolId === 'bates-numbering' && (
            <div className="space-y-3">
              <div className="grid grid-cols-2 gap-2">
                <label className="text-xs">
                  <span className="text-secondary">Prefix</span>
                  <input type="text" value={batesPrefix} onChange={(e) => setBatesPrefix(e.target.value)} className="mt-1 w-full px-2.5 py-1.5 rounded-lg border border-border font-mono" />
                </label>
                <label className="text-xs">
                  <span className="text-secondary">Suffix</span>
                  <input type="text" value={batesSuffix} onChange={(e) => setBatesSuffix(e.target.value)} className="mt-1 w-full px-2.5 py-1.5 rounded-lg border border-border font-mono" />
                </label>
              </div>
              <div className="grid grid-cols-2 gap-2">
                <label className="text-xs">
                  <span className="text-secondary">Start Number</span>
                  <input type="number" min={0} value={batesStart} onChange={(e) => setBatesStart(Number(e.target.value))} className="mt-1 w-full px-2.5 py-1.5 rounded-lg border border-border font-mono" />
                </label>
                <label className="text-xs">
                  <span className="text-secondary">Zero-Pad Digits</span>
                  <input type="number" min={1} max={12} value={batesDigits} onChange={(e) => setBatesDigits(Number(e.target.value))} className="mt-1 w-full px-2.5 py-1.5 rounded-lg border border-border font-mono" />
                </label>
              </div>
              <div className="rounded-lg bg-muted border border-border px-3 py-2 text-xs font-mono text-primary">
                Preview: <strong>{batesPrefix}{String(batesStart).padStart(batesDigits, '0')}{batesSuffix}</strong>
              </div>
              <div className="grid grid-cols-2 gap-2">
                <label className="text-xs">
                  <span className="text-secondary">Position</span>
                  <select value={batesPos} onChange={(e) => setBatesPos(e.target.value)} className="mt-1 w-full px-2.5 py-2 rounded-lg border border-border bg-surface">
                    <option value="bottom_right">Bottom Right</option>
                    <option value="bottom_left">Bottom Left</option>
                    <option value="bottom_center">Bottom Center</option>
                    <option value="top_right">Top Right</option>
                    <option value="top_left">Top Left</option>
                  </select>
                </label>
                <label className="text-xs">
                  <span className="text-secondary">Sub-Label</span>
                  <input type="text" value={batesSubLabel} onChange={(e) => setBatesSubLabel(e.target.value)} className="mt-1 w-full px-2.5 py-2 rounded-lg border border-border" />
                </label>
              </div>
              <label className="flex items-center gap-2 text-xs text-secondary">
                Stamp Color
                <input type="color" value={batesColor} onChange={(e) => setBatesColor(e.target.value)} />
              </label>
            </div>
          )}

          {toolId === 'headers-footers' && (
            <div className="space-y-3">
              <p className="text-[11px] text-secondary">
                Use tokens <code className="font-mono">{'{page}'}</code>, <code className="font-mono">{'{total}'}</code>, <code className="font-mono">{'{date}'}</code>, <code className="font-mono">{'{title}'}</code>.
              </p>
              <div className="space-y-1.5">
                <p className="text-xs font-semibold text-primary">Header (Left / Center / Right)</p>
                <div className="grid grid-cols-3 gap-1.5">
                  <input value={hf.header_left} onChange={(e) => setHf({ ...hf, header_left: e.target.value })} placeholder="Left" className="px-2 py-1.5 rounded-lg border border-border text-xs" />
                  <input value={hf.header_center} onChange={(e) => setHf({ ...hf, header_center: e.target.value })} placeholder="Center" className="px-2 py-1.5 rounded-lg border border-border text-xs" />
                  <input value={hf.header_right} onChange={(e) => setHf({ ...hf, header_right: e.target.value })} placeholder="Right" className="px-2 py-1.5 rounded-lg border border-border text-xs" />
                </div>
              </div>
              <div className="space-y-1.5">
                <p className="text-xs font-semibold text-primary">Footer (Left / Center / Right)</p>
                <div className="grid grid-cols-3 gap-1.5">
                  <input value={hf.footer_left} onChange={(e) => setHf({ ...hf, footer_left: e.target.value })} placeholder="Left" className="px-2 py-1.5 rounded-lg border border-border text-xs" />
                  <input value={hf.footer_center} onChange={(e) => setHf({ ...hf, footer_center: e.target.value })} placeholder="Center" className="px-2 py-1.5 rounded-lg border border-border text-xs" />
                  <input value={hf.footer_right} onChange={(e) => setHf({ ...hf, footer_right: e.target.value })} placeholder="Right" className="px-2 py-1.5 rounded-lg border border-border text-xs" />
                </div>
              </div>
              <div className="flex flex-wrap gap-4 pt-1">
                <label className="flex items-center gap-1.5 text-xs text-primary">
                  <input type="checkbox" checked={hf.draw_divider} onChange={(e) => setHf({ ...hf, draw_divider: e.target.checked })} className="accent-indigo-600" />
                  Divider lines
                </label>
                <label className="flex items-center gap-1.5 text-xs text-primary">
                  <input type="checkbox" checked={hf.skip_first_page} onChange={(e) => setHf({ ...hf, skip_first_page: e.target.checked })} className="accent-indigo-600" />
                  Skip page 1
                </label>
              </div>
            </div>
          )}

          {toolId === 'edit-metadata' && (
            <div className="space-y-2.5">
              {(
                [
                  ['title', 'Title'],
                  ['author', 'Author'],
                  ['subject', 'Subject'],
                  ['keywords', 'Keywords'],
                  ['creator', 'Creator'],
                  ['producer', 'Producer'],
                ] as const
              ).map(([key, label]) => (
                <label key={key} className="block text-xs">
                  <span className="text-secondary font-medium">{label}</span>
                  <input
                    type="text"
                    disabled={!!meta.strip_all}
                    value={(meta as any)[key] || ''}
                    onChange={(e) => setMeta((m) => ({ ...m, [key]: e.target.value }))}
                    className="mt-0.5 w-full px-2.5 py-1.5 rounded-lg border border-border disabled:bg-muted"
                  />
                </label>
              ))}
              <div className="pt-2 space-y-1.5 border-t border-border">
                <label className="flex items-center gap-2 text-xs text-primary">
                  <input type="checkbox" checked={!!meta.strip_xmp} onChange={(e) => setMeta((m) => ({ ...m, strip_xmp: e.target.checked }))} className="accent-indigo-600" />
                  Remove extended metadata
                </label>
                <label className="flex items-center gap-2 text-xs text-rose-700 font-medium">
                  <input type="checkbox" checked={!!meta.strip_all} onChange={(e) => setMeta((m) => ({ ...m, strip_all: e.target.checked }))} className="accent-rose-600" />
                  Scrub ALL metadata (Privacy Mode)
                </label>
              </div>
            </div>
          )}

          {toolId === 'invert-colours' && (
            <div className="space-y-3">
              <div className="grid grid-cols-2 gap-2">
                <button
                  type="button"
                  onClick={() => setInvertMode('blend')}
                  className={`p-2.5 rounded-lg border text-left ${
                    invertMode === 'blend' ? 'border-blue-ring bg-blue-subtle' : 'border-border'
                  }`}
                >
                  <p className="text-xs font-semibold text-primary">Blend Difference</p>
                  <p className="text-[11px] text-secondary">Fast universal inversion of text, vectors &amp; images</p>
                </button>
                <button
                  type="button"
                  onClick={() => setInvertMode('deep')}
                  className={`p-2.5 rounded-lg border text-left ${
                    invertMode === 'deep' ? 'border-blue-ring bg-blue-subtle' : 'border-border'
                  }`}
                >
                  <p className="text-xs font-semibold text-primary">Deep Rewrite</p>
                  <p className="text-[11px] text-secondary">Rewrites PDF color ops &amp; inverts raster pixels</p>
                </button>
              </div>
              {invertMode === 'deep' && (
                <label className="flex items-center gap-2 text-xs text-secondary">
                  Dark Background Tint
                  <input type="color" value={invertBg} onChange={(e) => setInvertBg(e.target.value)} />
                </label>
              )}
              <label className="block text-xs">
                <span className="text-secondary">Page Range</span>
                <input type="text" value={pageRange} onChange={(e) => setPageRange(e.target.value)} className="mt-1 w-full px-2.5 py-1.5 rounded-lg border border-border font-mono" />
              </label>
            </div>
          )}

          {error && <Banner status="error" title="Error" description={error} />}

          <Button
            label={busy ? 'Processing...' : 'Apply & Generate PDF'}
            variant="primary"
            size="md"
            width="100%"
            isLoading={busy}
            isDisabled={busy || files.length === 0}
            icon={<Play className="w-4 h-4" />}
            onClick={runTool}
          />
        </div>
        </Card>
      </div>

      {/* Right Interactive Preview */}
      <div className="lg:col-span-7">
        <PdfPreview
          bytes={output?.mimeType === 'application/pdf' ? output.bytes : files[0]?.bytes ?? null}
          title={
            output
              ? `Output: ${output.filename}`
              : toolId === 'redact'
              ? 'Drag on page to add Redaction Box'
              : toolId === 'sign-pdf'
              ? 'Click on page to place Signature Box'
              : files[0]?.name || 'PDF Preview'
          }
          controlledPage={previewPage}
          onPageChange={setPreviewPage}
          overlayRects={output ? [] : overlays}
          interactiveRectMode={!output && toolId === 'redact'}
          onAddRect={(r) => setRedactRects((prev) => [...prev, { ...r, label: redactLabel }])}
          onPageClick={
            !output && toolId === 'sign-pdf'
              ? ({ x, y }) =>
                  setSigBox((b) => ({
                    ...b,
                    x: Math.max(0, Math.round(x - b.width / 2)),
                    y: Math.max(0, Math.round(y - b.height / 2)),
                  }))
              : undefined
          }
        />
      </div>
    </div>
  );
}
