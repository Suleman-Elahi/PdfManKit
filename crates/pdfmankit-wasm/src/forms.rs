use std::collections::{HashMap, HashSet};

use lopdf::content::Content;
use lopdf::{dictionary, Dictionary, Document, Object, ObjectId, StringFormat};
use serde::{Deserialize, Serialize};

use crate::annotate::escape_pdf_literal;
use crate::error::{PdfError, PdfResult};
use crate::utils::{
    add_image_object, decode_pdf_text_bytes, ensure_page_extgstate, ensure_page_font,
    get_ordered_pages, get_page_content_bytes, hex_to_rgb, inject_page_content,
    load_pdf, make_compressed_stream, obj_to_f32, parse_page_ranges, parse_rect,
    register_page_xobject, save_pdf, to_winansi_bytes,
};

#[derive(Debug, Deserialize)]
pub struct TextAnnotationItem {
    pub page: u32,
    pub x: f32,
    pub y: f32,
    pub text: String,
    #[serde(default = "default_edit_size")]
    pub font_size: f32,
    #[serde(default = "default_edit_font")]
    pub font: String,
    #[serde(default = "default_black")]
    pub color: String,
    #[serde(default)]
    pub bg_color: Option<String>,
    #[serde(default)]
    pub width: Option<f32>,
    #[serde(default)]
    pub height: Option<f32>,
    #[serde(default = "default_full_opacity")]
    pub opacity: f32,
}

#[derive(Debug, Deserialize)]
pub struct ShapeAnnotationItem {
    pub page: u32,
    /// "rect" | "ellipse" | "highlight" | "line" | "arrow"
    pub kind: String,
    pub x: f32,
    pub y: f32,
    pub width: f32,
    pub height: f32,
    #[serde(default = "default_accent")]
    pub color: String,
    #[serde(default)]
    pub fill_color: Option<String>,
    #[serde(default = "default_stroke_width")]
    pub stroke_width: f32,
    #[serde(default)]
    pub filled: bool,
    #[serde(default = "default_full_opacity")]
    pub opacity: f32,
}

#[derive(Debug, Deserialize)]
pub struct ImageAnnotationItem {
    pub page: u32,
    pub x: f32,
    pub y: f32,
    pub width: f32,
    pub height: f32,
    pub image_index: usize,
    #[serde(default = "default_full_opacity")]
    pub opacity: f32,
}

#[derive(Debug, Deserialize)]
pub struct TextEditItem {
    pub page: u32,
    /// Original text block bounding box in PDF points (bottom-left origin)
    pub orig_x: f32,
    pub orig_y: f32,
    pub orig_width: f32,
    pub orig_height: f32,
    /// New left X and baseline Y of line 0 (in PDF points)
    pub x: f32,
    pub baseline_y: f32,
    #[serde(default)]
    pub original_text: String,
    #[serde(default)]
    pub new_text: String,
    #[serde(default = "default_edit_size")]
    pub font_size: f32,
    #[serde(default = "default_edit_font")]
    pub font: String,
    #[serde(default = "default_black")]
    pub color: String,
    #[serde(default = "default_white")]
    pub bg_color: String,
    #[serde(default = "default_true")]
    pub erase_original: bool,
}

#[derive(Debug, Deserialize)]
pub struct InkStrokeItem {
    pub page: u32,
    /// Flat or pair points [[x, y], ...] in PDF page coordinates (origin bottom-left)
    pub points: Vec<[f32; 2]>,
    #[serde(default = "default_black")]
    pub color: String,
    #[serde(default = "default_stroke_width")]
    pub stroke_width: f32,
}

#[derive(Debug, Default, Deserialize)]
pub struct EditPdfOptions {
    #[serde(default)]
    pub texts: Vec<TextAnnotationItem>,
    #[serde(default)]
    pub shapes: Vec<ShapeAnnotationItem>,
    #[serde(default)]
    pub strokes: Vec<InkStrokeItem>,
    #[serde(default)]
    pub images: Vec<ImageAnnotationItem>,
    #[serde(default)]
    pub text_edits: Vec<TextEditItem>,
}

fn default_edit_size() -> f32 { 14.0 }
fn default_edit_font() -> String { "Helvetica".into() }
fn default_black() -> String { "#111827".into() }
fn default_white() -> String { "#ffffff".into() }
fn default_accent() -> String { "#facc15".into() }
fn default_stroke_width() -> f32 { 2.0 }
fn default_full_opacity() -> f32 { 1.0 }
fn default_true() -> bool { true }

/// Multiply two 2D PDF affine matrices (row-vector convention: p' = p * a * b).
fn mul_pdf_matrix(a: [f32; 6], b: [f32; 6]) -> [f32; 6] {
    [
        a[0] * b[0] + a[1] * b[2],
        a[0] * b[1] + a[1] * b[3],
        a[2] * b[0] + a[3] * b[2],
        a[2] * b[1] + a[3] * b[3],
        a[4] * b[0] + a[5] * b[2] + b[4],
        a[4] * b[1] + a[5] * b[3] + b[5],
    ]
}

/// Structurally scrubs text operators in a page content stream that fall inside any edited text block.
/// Returns the set of indices into `page_edits` that had at least one matching operator scrubbed.
fn scrub_edited_text_blocks(
    doc: &mut Document,
    page_id: ObjectId,
    page_edits: &[&TextEditItem],
) -> PdfResult<HashSet<usize>> {
    let mut scrubbed_edits = HashSet::new();
    let active_edits: Vec<(usize, &TextEditItem)> = page_edits
        .iter()
        .enumerate()
        .filter(|(_, e)| e.erase_original)
        .map(|(i, e)| (i, *e))
        .collect();
    if active_edits.is_empty() {
        return Ok(scrubbed_edits);
    }

    let raw = get_page_content_bytes(doc, page_id);
    let Ok(mut content) = Content::decode(&raw) else {
        return Ok(scrubbed_edits);
    };

    let mut ctm: [f32; 6] = [1.0, 0.0, 0.0, 1.0, 0.0, 0.0];
    let mut ctm_stack: Vec<[f32; 6]> = Vec::new();
    let mut tm: [f32; 6] = [1.0, 0.0, 0.0, 1.0, 0.0, 0.0];
    let mut tlm: [f32; 6] = [1.0, 0.0, 0.0, 1.0, 0.0, 0.0];
    let mut tl: f32 = 0.0;
    let mut modified = false;

    for op in &mut content.operations {
        match op.operator.as_str() {
            "q" => ctm_stack.push(ctm),
            "Q" => {
                if let Some(prev) = ctm_stack.pop() {
                    ctm = prev;
                }
            }
            "cm" if op.operands.len() >= 6 => {
                let m = [
                    obj_to_f32(&op.operands[0]).unwrap_or(1.0),
                    obj_to_f32(&op.operands[1]).unwrap_or(0.0),
                    obj_to_f32(&op.operands[2]).unwrap_or(0.0),
                    obj_to_f32(&op.operands[3]).unwrap_or(1.0),
                    obj_to_f32(&op.operands[4]).unwrap_or(0.0),
                    obj_to_f32(&op.operands[5]).unwrap_or(0.0),
                ];
                ctm = mul_pdf_matrix(m, ctm);
            }
            "BT" => {
                tm = [1.0, 0.0, 0.0, 1.0, 0.0, 0.0];
                tlm = tm;
            }
            "TL" if !op.operands.is_empty() => {
                tl = obj_to_f32(&op.operands[0]).unwrap_or(tl);
            }
            "Tm" if op.operands.len() >= 6 => {
                tm = [
                    obj_to_f32(&op.operands[0]).unwrap_or(1.0),
                    obj_to_f32(&op.operands[1]).unwrap_or(0.0),
                    obj_to_f32(&op.operands[2]).unwrap_or(0.0),
                    obj_to_f32(&op.operands[3]).unwrap_or(1.0),
                    obj_to_f32(&op.operands[4]).unwrap_or(0.0),
                    obj_to_f32(&op.operands[5]).unwrap_or(0.0),
                ];
                tlm = tm;
            }
            "Td" | "TD" if op.operands.len() >= 2 => {
                let dx = obj_to_f32(&op.operands[0]).unwrap_or(0.0);
                let dy = obj_to_f32(&op.operands[1]).unwrap_or(0.0);
                if op.operator == "TD" {
                    tl = -dy;
                }
                let tr = [1.0, 0.0, 0.0, 1.0, dx, dy];
                tlm = mul_pdf_matrix(tr, tlm);
                tm = tlm;
            }
            "T*" => {
                let tr = [1.0, 0.0, 0.0, 1.0, 0.0, -tl];
                tlm = mul_pdf_matrix(tr, tlm);
                tm = tlm;
            }
            "Tj" | "'" | "\"" => {
                if op.operator == "'" || op.operator == "\"" {
                    let tr = [1.0, 0.0, 0.0, 1.0, 0.0, -tl];
                    tlm = mul_pdf_matrix(tr, tlm);
                    tm = tlm;
                }
                let trm = mul_pdf_matrix(tm, ctm);
                let gx = trm[4];
                let gy = trm[5];

                let mut matched_idx = None;
                for &(idx, edit) in &active_edits {
                    let y_pad_bottom = (edit.font_size * 0.35).clamp(2.5, 8.0);
                    let y_pad_top = 3.5;
                    if gx >= edit.orig_x - 4.0
                        && gx <= edit.orig_x + edit.orig_width + 4.0
                        && gy >= edit.orig_y - y_pad_bottom
                        && gy <= edit.orig_y + edit.orig_height + y_pad_top
                    {
                        matched_idx = Some(idx);
                        break;
                    }
                }

                if let Some(idx) = matched_idx {
                    if let Some(Object::String(bytes_vec, _)) = op.operands.last_mut() {
                        if !bytes_vec.is_empty() {
                            bytes_vec.clear();
                            modified = true;
                            scrubbed_edits.insert(idx);
                        }
                    }
                }
            }
            "TJ" => {
                let trm = mul_pdf_matrix(tm, ctm);
                let gx = trm[4];
                let gy = trm[5];

                let mut matched_idx = None;
                for &(idx, edit) in &active_edits {
                    let y_pad_bottom = (edit.font_size * 0.35).clamp(2.5, 8.0);
                    let y_pad_top = 3.5;
                    if gx >= edit.orig_x - 4.0
                        && gx <= edit.orig_x + edit.orig_width + 4.0
                        && gy >= edit.orig_y - y_pad_bottom
                        && gy <= edit.orig_y + edit.orig_height + y_pad_top
                    {
                        matched_idx = Some(idx);
                        break;
                    }
                }

                if let Some(idx) = matched_idx {
                    if let Some(Object::Array(items)) = op.operands.first_mut() {
                        if !items.is_empty() {
                            items.clear();
                            modified = true;
                            scrubbed_edits.insert(idx);
                        }
                    }
                }
            }
            _ => {}
        }
    }

    if modified {
        if let Ok(encoded) = content.encode() {
            let stream = make_compressed_stream(dictionary! {}, &encoded)?;
            let sid = doc.add_object(stream);
            if let Ok(pdict) = doc.get_dictionary_mut(page_id) {
                pdict.set("Contents", Object::Reference(sid));
            }
        }
    }

    Ok(scrubbed_edits)
}

/// 14a. Edit PDF (In-place existing text block editing, free-positioned text boxes, shapes, images, and freehand vector ink)
pub fn edit_pdf(
    bytes: &[u8],
    options: &EditPdfOptions,
    images: &[&[u8]],
) -> PdfResult<Vec<u8>> {
    let mut doc = load_pdf(bytes)?;
    let pages_map = doc.get_pages();

    // Pre-embed any uploaded image assets once so they can be placed on multiple pages without duplication
    let mut embedded_images: Vec<Option<(ObjectId, u32, u32)>> = Vec::with_capacity(images.len());
    for img_bytes in images {
        if img_bytes.is_empty() {
            embedded_images.push(None);
        } else {
            embedded_images.push(Some(add_image_object(&mut doc, img_bytes)?));
        }
    }

    // Group appended overlay operations by page
    let mut page_ops: HashMap<u32, String> = HashMap::new();

    // 1. Existing PDF text block edits: structurally scrub originals from content streams, fallback-patch if needed, and render new text
    let mut edits_by_page: HashMap<u32, Vec<&TextEditItem>> = HashMap::new();
    for edit in &options.text_edits {
        edits_by_page.entry(edit.page).or_default().push(edit);
    }
    for (page_num, page_edits) in edits_by_page {
        let Some(&pid) = pages_map.get(&page_num) else {
            continue;
        };
        let scrubbed_set = scrub_edited_text_blocks(&mut doc, pid, &page_edits)?;
        let entry = page_ops.entry(page_num).or_default();

        for (idx, edit) in page_edits.iter().enumerate() {
            // Paint background cover patch if scrubbing couldn't locate the original stream ops (e.g. nested Form XObject)
            // OR when caller explicitly supplies a non-transparent bg_color and didn't scrub
            let needs_patch = edit.erase_original
                && !scrubbed_set.contains(&idx)
                && !edit.bg_color.eq_ignore_ascii_case("transparent")
                && !edit.bg_color.trim().is_empty();
            if needs_patch {
                let [br, bg, bb] = hex_to_rgb(&edit.bg_color);
                entry.push_str(&format!(
                    "q\n{br:.4} {bg:.4} {bb:.4} rg {:.3} {:.3} {:.3} {:.3} re f\nQ\n",
                    edit.orig_x - 1.5,
                    edit.orig_y - 1.5,
                    edit.orig_width + 3.0,
                    edit.orig_height + 3.0
                ));
            }

            if !edit.new_text.is_empty() {
                let font_name = ensure_page_font(&mut doc, pid, &edit.font)?;
                let [r, g, b] = hex_to_rgb(&edit.color);
                let fsize = edit.font_size.clamp(5.0, 144.0);
                for (line_idx, line) in edit.new_text.lines().enumerate() {
                    let ly = edit.baseline_y - (line_idx as f32 * fsize * 1.25);
                    let esc = escape_pdf_literal(&to_winansi_bytes(line));
                    entry.push_str(&format!(
                        "q\n{r:.4} {g:.4} {b:.4} rg\nBT\n/{font_name} {fsize:.2} Tf\n1 0 0 1 {:.3} {ly:.3} Tm\n({esc}) Tj\nET\nQ\n",
                        edit.x
                    ));
                }
            }
        }
    }

    // 2. Embedded images
    for item in &options.images {
        let Some(&pid) = pages_map.get(&item.page) else {
            continue;
        };
        let Some(Some((img_id, _, _))) = embedded_images.get(item.image_index) else {
            continue;
        };
        let w = item.width.abs().max(1.0);
        let h = item.height.abs().max(1.0);
        let xname = register_page_xobject(&mut doc, pid, "PMKImg", *img_id)?;
        let alpha = item.opacity.clamp(0.05, 1.0);
        let entry = page_ops.entry(item.page).or_default();
        if alpha < 0.995 {
            let gs_name = ensure_page_extgstate(
                &mut doc,
                pid,
                &format!("PMKGS_I{}", (alpha * 100.0) as u32),
                dictionary! {
                    "Type" => "ExtGState",
                    "ca" => Object::Real(alpha as f64),
                    "CA" => Object::Real(alpha as f64),
                },
            )?;
            entry.push_str(&format!(
                "q\n/{gs_name} gs\n{w:.3} 0 0 {h:.3} {:.3} {:.3} cm\n/{xname} Do\nQ\n",
                item.x, item.y
            ));
        } else {
            entry.push_str(&format!(
                "q\n{w:.3} 0 0 {h:.3} {:.3} {:.3} cm\n/{xname} Do\nQ\n",
                item.x, item.y
            ));
        }
    }

    // 3. Vector shapes (rect, ellipse, highlight, line, arrow)
    for shape in &options.shapes {
        let Some(&pid) = pages_map.get(&shape.page) else {
            continue;
        };
        let [sr, sg, sb] = hex_to_rgb(&shape.color);
        let [fr, fg, fb] = shape
            .fill_color
            .as_deref()
            .map(hex_to_rgb)
            .unwrap_or([sr, sg, sb]);
        let op_alpha = if shape.kind == "highlight" {
            shape.opacity.clamp(0.1, 0.55)
        } else {
            shape.opacity.clamp(0.05, 1.0)
        };
        let gs_name = ensure_page_extgstate(
            &mut doc,
            pid,
            &format!("PMKGS_E{}", (op_alpha * 100.0) as u32),
            dictionary! {
                "Type" => "ExtGState",
                "ca" => Object::Real(op_alpha as f64),
                "CA" => Object::Real(op_alpha as f64),
            },
        )?;
        let entry = page_ops.entry(shape.page).or_default();
        match shape.kind.as_str() {
            "highlight" => {
                entry.push_str(&format!(
                    "q\n/{gs_name} gs\n{sr:.4} {sg:.4} {sb:.4} rg {:.3} {:.3} {:.3} {:.3} re f\nQ\n",
                    shape.x, shape.y, shape.width, shape.height
                ));
            }
            "line" => {
                entry.push_str(&format!(
                    "q\n/{gs_name} gs\n{:.2} w 1 J {sr:.4} {sg:.4} {sb:.4} RG {:.3} {:.3} m {:.3} {:.3} l S\nQ\n",
                    shape.stroke_width.max(0.5),
                    shape.x,
                    shape.y,
                    shape.x + shape.width,
                    shape.y + shape.height
                ));
            }
            "arrow" => {
                let x1 = shape.x;
                let y1 = shape.y;
                let x2 = shape.x + shape.width;
                let y2 = shape.y + shape.height;
                let sw = shape.stroke_width.max(0.75);
                let dx = x2 - x1;
                let dy = y2 - y1;
                let len = (dx * dx + dy * dy).sqrt().max(1.0);
                let ux = dx / len;
                let uy = dy / len;
                let head_len = (sw * 4.5).clamp(8.0, len * 0.45);
                let head_w = head_len * 0.55;
                let bx = x2 - ux * head_len;
                let by = y2 - uy * head_len;
                let px = -uy * head_w;
                let py = ux * head_w;
                entry.push_str(&format!(
                    "q\n/{gs_name} gs\n{sw:.2} w 1 J 1 j {sr:.4} {sg:.4} {sb:.4} RG {sr:.4} {sg:.4} {sb:.4} rg                      {x1:.3} {y1:.3} m {bx:.3} {by:.3} l S                      {x2:.3} {y2:.3} m {:.3} {:.3} l {:.3} {:.3} l h f\nQ\n",
                    bx + px,
                    by + py,
                    bx - px,
                    by - py
                ));
            }
            "ellipse" => {
                let cx = shape.x + shape.width * 0.5;
                let cy = shape.y + shape.height * 0.5;
                let rx = shape.width.abs() * 0.5;
                let ry = shape.height.abs() * 0.5;
                let k = 0.55228475_f32;
                let kx = rx * k;
                let ky = ry * k;
                let paint = if shape.filled { "B" } else { "S" };
                entry.push_str(&format!(
                    "q\n/{gs_name} gs\n{:.2} w {sr:.4} {sg:.4} {sb:.4} RG {fr:.4} {fg:.4} {fb:.4} rg                      {:.3} {:.3} m                      {:.3} {:.3} {:.3} {:.3} {:.3} {:.3} c                      {:.3} {:.3} {:.3} {:.3} {:.3} {:.3} c                      {:.3} {:.3} {:.3} {:.3} {:.3} {:.3} c                      {:.3} {:.3} {:.3} {:.3} {:.3} {:.3} c h {paint}\nQ\n",
                    shape.stroke_width.max(0.5),
                    cx + rx, cy,
                    cx + rx, cy + ky, cx + kx, cy + ry, cx, cy + ry,
                    cx - kx, cy + ry, cx - rx, cy + ky, cx - rx, cy,
                    cx - rx, cy - ky, cx - kx, cy - ry, cx, cy - ry,
                    cx + kx, cy - ry, cx + rx, cy - ky, cx + rx, cy,
                ));
            }
            _ => {
                let paint = if shape.filled { "B" } else { "S" };
                entry.push_str(&format!(
                    "q\n/{gs_name} gs\n{:.2} w {sr:.4} {sg:.4} {sb:.4} RG {fr:.4} {fg:.4} {fb:.4} rg {:.3} {:.3} {:.3} {:.3} re {paint}\nQ\n",
                    shape.stroke_width.max(0.5),
                    shape.x,
                    shape.y,
                    shape.width,
                    shape.height
                ));
            }
        }
    }

    // 4. Freehand ink strokes
    for stroke in &options.strokes {
        if stroke.points.len() < 2 || !pages_map.contains_key(&stroke.page) {
            continue;
        }
        let [r, g, b] = hex_to_rgb(&stroke.color);
        let entry = page_ops.entry(stroke.page).or_default();
        entry.push_str(&format!(
            "q\n{:.2} w 1 J 1 j {r:.4} {g:.4} {b:.4} RG\n{:.3} {:.3} m\n",
            stroke.stroke_width.max(0.5),
            stroke.points[0][0],
            stroke.points[0][1]
        ));
        for pt in &stroke.points[1..] {
            entry.push_str(&format!("{:.3} {:.3} l\n", pt[0], pt[1]));
        }
        entry.push_str("S\nQ\n");
    }

    // 5. Added text boxes
    for item in &options.texts {
        let Some(&pid) = pages_map.get(&item.page) else {
            continue;
        };
        if item.text.is_empty() {
            continue;
        }
        let font_name = ensure_page_font(&mut doc, pid, &item.font)?;
        let [r, g, b] = hex_to_rgb(&item.color);
        let fsize = item.font_size.clamp(6.0, 144.0);
        let alpha = item.opacity.clamp(0.05, 1.0);
        let gs_prefix = if alpha < 0.995 {
            let gs_name = ensure_page_extgstate(
                &mut doc,
                pid,
                &format!("PMKGS_T{}", (alpha * 100.0) as u32),
                dictionary! {
                    "Type" => "ExtGState",
                    "ca" => Object::Real(alpha as f64),
                    "CA" => Object::Real(alpha as f64),
                },
            )?;
            format!("/{gs_name} gs\n")
        } else {
            String::new()
        };

        let entry = page_ops.entry(item.page).or_default();
        if let Some(ref bg) = item.bg_color {
            if !bg.is_empty() && !bg.eq_ignore_ascii_case("transparent") {
                let [br, bg_g, bb] = hex_to_rgb(bg);
                let lines_count = item.text.lines().count().max(1) as f32;
                let bw = item.width.unwrap_or(160.0);
                let bh = item.height.unwrap_or(lines_count * fsize * 1.25 + 6.0);
                let by = item.y + fsize * 0.85 - bh;
                entry.push_str(&format!(
                    "q\n{gs_prefix}{br:.4} {bg_g:.4} {bb:.4} rg {:.3} {:.3} {:.3} {:.3} re f\nQ\n",
                    item.x - 3.0,
                    by,
                    bw + 6.0,
                    bh
                ));
            }
        }
        for (line_idx, line) in item.text.lines().enumerate() {
            let ly = item.y - (line_idx as f32 * fsize * 1.25);
            let esc = escape_pdf_literal(&to_winansi_bytes(line));
            entry.push_str(&format!(
                "q\n{gs_prefix}{r:.4} {g:.4} {b:.4} rg\nBT\n/{font_name} {fsize:.2} Tf\n1 0 0 1 {:.3} {ly:.3} Tm\n({esc}) Tj\nET\nQ\n",
                item.x
            ));
        }
    }

    for (page_num, ops) in page_ops {
        if let Some(&pid) = pages_map.get(&page_num) {
            inject_page_content(&mut doc, pid, ops.as_bytes(), false)?;
        }
    }

    save_pdf(&mut doc)
}

#[derive(Debug, Deserialize)]
pub struct SignPdfOptions {
    /// Page range or specific page (e.g. "last", "1", "all")
    #[serde(default = "default_last")]
    pub page_range: String,
    /// Placement box in PDF points (bottom-left origin)
    #[serde(default = "default_sig_x")]
    pub x: f32,
    #[serde(default = "default_sig_y")]
    pub y: f32,
    #[serde(default = "default_sig_w")]
    pub width: f32,
    #[serde(default = "default_sig_h")]
    pub height: f32,
    /// Typed signature text (used when no signature image is provided)
    #[serde(default)]
    pub typed_signature: String,
    #[serde(default = "default_sig_color")]
    pub color: String,
    #[serde(default)]
    pub signer_name: String,
    #[serde(default)]
    pub date_text: String,
    #[serde(default)]
    pub show_border: bool,
}

fn default_last() -> String { "last".into() }
fn default_sig_x() -> f32 { 360.0 }
fn default_sig_y() -> f32 { 72.0 }
fn default_sig_w() -> f32 { 180.0 }
fn default_sig_h() -> f32 { 64.0 }
fn default_sig_color() -> String { "#1e3a8a".into() }

/// 14b. Sign PDF (places drawn/uploaded transparent PNG signature or styled typed signature + metadata caption)
pub fn sign_pdf(
    bytes: &[u8],
    options: &SignPdfOptions,
    signature_image: Option<&[u8]>,
) -> PdfResult<Vec<u8>> {
    let mut doc = load_pdf(bytes)?;
    let ordered = get_ordered_pages(&doc);
    let total = ordered.len() as u32;
    let targets: HashSet<u32> = parse_page_ranges(&options.page_range, total, true)?
        .into_iter()
        .collect();

    let shared_img = if let Some(img_bytes) = signature_image {
        if !img_bytes.is_empty() {
            Some(add_image_object(&mut doc, img_bytes)?)
        } else {
            None
        }
    } else {
        None
    };

    if shared_img.is_none() && options.typed_signature.trim().is_empty() {
        return Err(PdfError::InvalidInput(
            "Provide either a drawn/uploaded signature image or typed signature text".into(),
        ));
    }

    let [r, g, b] = hex_to_rgb(&options.color);

    for (num, pid) in ordered {
        if !targets.contains(&num) {
            continue;
        }
        let mut ops = String::new();
        let x = options.x;
        let y = options.y;
        let w = options.width.max(40.0);
        let h = options.height.max(20.0);

        if options.show_border {
            ops.push_str(&format!(
                "q\n0.75 w 0.65 0.70 0.78 RG {x:.2} {y:.2} {w:.2} {h:.2} re S\nQ\n"
            ));
        }

        if let Some((img_id, iw, ih)) = shared_img {
            let xname = register_page_xobject(&mut doc, pid, "PMKSig", img_id)?;
            let pad = 4.0;
            let avail_w = (w - 2.0 * pad).max(10.0);
            let avail_h = (h - 2.0 * pad).max(10.0);
            let scale = (avail_w / iw.max(1) as f32).min(avail_h / ih.max(1) as f32);
            let dw = iw as f32 * scale;
            let dh = ih as f32 * scale;
            let dx = x + (w - dw) * 0.5;
            let dy = y + (h - dh) * 0.5;
            ops.push_str(&format!(
                "q\n{dw:.3} 0 0 {dh:.3} {dx:.3} {dy:.3} cm\n/{xname} Do\nQ\n"
            ));
        } else {
            let font_name = ensure_page_font(&mut doc, pid, "Times-Italic")?;
            let fsize = (h * 0.48).clamp(14.0, 38.0);
            let esc = escape_pdf_literal(&to_winansi_bytes(options.typed_signature.trim()));
            let ty = y + (h - fsize) * 0.45 + 4.0;
            ops.push_str(&format!(
                "q\n{r:.4} {g:.4} {b:.4} rg\nBT\n/{font_name} {fsize:.2} Tf\n1 0 0.16 1 {:.3} {ty:.3} Tm\n({esc}) Tj\nET\nQ\n",
                x + 8.0
            ));
        }

        // Baseline signature line and optional caption (signer name + date)
        if !options.signer_name.trim().is_empty() || !options.date_text.trim().is_empty() {
            let label_font = ensure_page_font(&mut doc, pid, "Helvetica")?;
            ops.push_str(&format!(
                "q\n0.5 w 0.45 0.50 0.58 RG {x:.2} {:.2} m {:.2} {:.2} l S\nQ\n",
                y - 2.0,
                x + w,
                y - 2.0
            ));
            let mut caption = Vec::new();
            if !options.signer_name.trim().is_empty() {
                caption.push(format!("Signed by: {}", options.signer_name.trim()));
            }
            if !options.date_text.trim().is_empty() {
                caption.push(format!("Date: {}", options.date_text.trim()));
            }
            let cap_str = escape_pdf_literal(&to_winansi_bytes(&caption.join("  |  ")));
            ops.push_str(&format!(
                "q\n0.35 0.40 0.48 rg\nBT\n/{label_font} 8 Tf\n1 0 0 1 {x:.2} {:.2} Tm\n({cap_str}) Tj\nET\nQ\n",
                y - 12.0
            ));
        }

        inject_page_content(&mut doc, pid, ops.as_bytes(), false)?;
    }

    save_pdf(&mut doc)
}

#[derive(Debug, Serialize, Deserialize)]
pub struct FormFieldInfo {
    pub name: String,
    /// "Text" | "Checkbox" | "Radio" | "Choice" | "Signature" | "Unknown"
    pub field_type: String,
    pub value: String,
    pub options: Vec<String>,
    pub page: Option<u32>,
    pub rect: Option<[f32; 4]>,
    pub read_only: bool,
}

/// 15a. Inspect AcroForm fields
pub fn inspect_form_fields(bytes: &[u8]) -> PdfResult<Vec<FormFieldInfo>> {
    let doc = load_pdf(bytes)?;
    let page_lookup = build_annot_to_page_map(&doc);
    let mut fields = Vec::new();

    let acro_fields = get_acroform_field_ids(&doc);
    let mut visited = HashSet::new();
    for fid in acro_fields {
        collect_form_fields(&doc, fid, "", None, &page_lookup, &mut visited, &mut fields);
    }

    Ok(fields)
}

fn build_annot_to_page_map(doc: &Document) -> HashMap<ObjectId, u32> {
    let mut map = HashMap::new();
    for (pnum, pid) in get_ordered_pages(doc) {
        if let Ok(pdict) = doc.get_dictionary(pid) {
            if let Ok(annots) = pdict.get(b"Annots") {
                let resolved = match annots {
                    Object::Reference(id) => doc.get_object(*id).ok(),
                    other => Some(other),
                };
                if let Some(Object::Array(arr)) = resolved {
                    for a in arr {
                        if let Ok(aid) = a.as_reference() {
                            map.insert(aid, pnum);
                        }
                    }
                }
            }
        }
    }
    map
}

fn get_acroform_field_ids(doc: &Document) -> Vec<ObjectId> {
    let Ok(cat) = doc.catalog() else {
        return Vec::new();
    };
    let Ok(af_obj) = cat.get(b"AcroForm") else {
        return Vec::new();
    };
    let af_dict = match af_obj {
        Object::Reference(id) => doc.get_dictionary(*id).ok(),
        Object::Dictionary(d) => Some(d),
        _ => None,
    };
    let Some(af) = af_dict else {
        return Vec::new();
    };
    let Ok(fields_obj) = af.get(b"Fields") else {
        return Vec::new();
    };
    let resolved = match fields_obj {
        Object::Reference(id) => doc.get_object(*id).ok(),
        other => Some(other),
    };
    match resolved {
        Some(Object::Array(arr)) => arr.iter().filter_map(|o| o.as_reference().ok()).collect(),
        _ => Vec::new(),
    }
}

fn collect_form_fields(
    doc: &Document,
    id: ObjectId,
    parent_name: &str,
    inherited_ft: Option<&str>,
    page_lookup: &HashMap<ObjectId, u32>,
    visited: &mut HashSet<ObjectId>,
    out: &mut Vec<FormFieldInfo>,
) {
    if !visited.insert(id) {
        return;
    }
    let Ok(dict) = doc.get_dictionary(id) else {
        return;
    };

    let local_name = dict
        .get(b"T")
        .ok()
        .and_then(|o| match o {
            Object::String(b, _) => Some(decode_pdf_text_bytes(b)),
            _ => None,
        })
        .unwrap_or_default();

    let full_name = if parent_name.is_empty() {
        local_name.clone()
    } else if local_name.is_empty() {
        parent_name.to_string()
    } else {
        format!("{parent_name}.{local_name}")
    };

    let own_ft = dict
        .get(b"FT")
        .and_then(|o| o.as_name())
        .ok()
        .map(|n| String::from_utf8_lossy(n).to_string());
    let ft_str = own_ft.as_deref().or(inherited_ft);

    // Check if this node has non-widget child fields in /Kids
    if let Ok(Object::Array(kids)) = dict.get(b"Kids") {
        let kid_ids: Vec<ObjectId> = kids.iter().filter_map(|o| o.as_reference().ok()).collect();
        let has_named_kids = kid_ids.iter().any(|kid| {
            doc.get_dictionary(*kid)
                .map(|kd| kd.has(b"T"))
                .unwrap_or(false)
        });
        if has_named_kids {
            for kid in kid_ids {
                collect_form_fields(doc, kid, &full_name, ft_str, page_lookup, visited, out);
            }
            return;
        }
    }

    if full_name.is_empty() {
        return;
    }

    let flags = dict.get(b"Ff").and_then(|o| o.as_i64()).unwrap_or(0);
    let field_type = match ft_str {
        Some("Tx") => "Text",
        Some("Btn") => {
            if (flags & (1 << 15)) != 0 {
                "Radio"
            } else {
                "Checkbox"
            }
        }
        Some("Ch") => "Choice",
        Some("Sig") => "Signature",
        _ => "Unknown",
    }
    .to_string();

    let value = match dict.get(b"V").ok() {
        Some(Object::String(b, _)) => decode_pdf_text_bytes(b),
        Some(Object::Name(n)) => String::from_utf8_lossy(n).to_string(),
        _ => String::new(),
    };

    let mut options = Vec::new();
    if let Ok(Object::Array(opts)) = dict.get(b"Opt") {
        for item in opts {
            match item {
                Object::String(b, _) => options.push(decode_pdf_text_bytes(b)),
                Object::Array(pair) => {
                    if let Some(Object::String(b, _)) = pair.last() {
                        options.push(decode_pdf_text_bytes(b));
                    }
                }
                _ => {}
            }
        }
    }

    let rect = dict.get(b"Rect").ok().and_then(|o| parse_rect(doc, o));
    let page = page_lookup.get(&id).copied();

    out.push(FormFieldInfo {
        name: full_name,
        field_type,
        value,
        options,
        page,
        rect,
        read_only: (flags & 1) != 0,
    });
}

#[derive(Debug, Deserialize)]
pub struct FillFormOptions {
    pub values: HashMap<String, String>,
    #[serde(default)]
    pub flatten: bool,
}

/// 15b. Fill PDF Form (updates AcroForm field values, synthesizes clean /AP /N appearances, optionally flattens)
pub fn fill_pdf_form(bytes: &[u8], options: &FillFormOptions) -> PdfResult<Vec<u8>> {
    let mut doc = load_pdf(bytes)?;
    let root_ids = get_acroform_field_ids(&doc);
    let mut visited = HashSet::new();

    for fid in root_ids {
        fill_field_recursive(&mut doc, fid, "", None, &options.values, &mut visited)?;
    }

    // Set NeedAppearances so viewers also know appearances were updated
    if let Ok(cat_id) = doc.trailer.get(b"Root").and_then(|o| o.as_reference()) {
        let af_ref = doc
            .get_dictionary(cat_id)
            .ok()
            .and_then(|c| c.get(b"AcroForm").ok())
            .and_then(|o| o.as_reference().ok());
        if let Some(af_id) = af_ref {
            if let Ok(af_dict) = doc.get_dictionary_mut(af_id) {
                af_dict.set("NeedAppearances", Object::Boolean(true));
            }
        }
    }

    let filled_bytes = save_pdf(&mut doc)?;
    if options.flatten {
        flatten_pdf(&filled_bytes)
    } else {
        Ok(filled_bytes)
    }
}

fn fill_field_recursive(
    doc: &mut Document,
    id: ObjectId,
    parent_name: &str,
    inherited_ft: Option<&str>,
    values: &HashMap<String, String>,
    visited: &mut HashSet<ObjectId>,
) -> PdfResult<()> {
    if !visited.insert(id) {
        return Ok(());
    }
    let dict_clone = match doc.get_dictionary(id) {
        Ok(d) => d.clone(),
        Err(_) => return Ok(()),
    };

    let local_name = dict_clone
        .get(b"T")
        .ok()
        .and_then(|o| match o {
            Object::String(b, _) => Some(decode_pdf_text_bytes(b)),
            _ => None,
        })
        .unwrap_or_default();

    let full_name = if parent_name.is_empty() {
        local_name
    } else if local_name.is_empty() {
        parent_name.to_string()
    } else {
        format!("{parent_name}.{local_name}")
    };

    let own_ft = dict_clone
        .get(b"FT")
        .and_then(|o| o.as_name())
        .ok()
        .map(|n| String::from_utf8_lossy(n).to_string());
    let ft_str = own_ft.as_deref().or(inherited_ft).map(|s| s.to_string());

    if let Ok(Object::Array(kids)) = dict_clone.get(b"Kids") {
        let kid_ids: Vec<ObjectId> = kids.iter().filter_map(|o| o.as_reference().ok()).collect();
        let has_named_kids = kid_ids.iter().any(|kid| {
            doc.get_dictionary(*kid)
                .map(|kd| kd.has(b"T"))
                .unwrap_or(false)
        });
        if has_named_kids {
            for kid in kid_ids {
                fill_field_recursive(doc, kid, &full_name, ft_str.as_deref(), values, visited)?;
            }
            return Ok(());
        }
    }

    let Some(new_val) = values.get(&full_name) else {
        return Ok(());
    };

    let rect = dict_clone
        .get(b"Rect")
        .ok()
        .and_then(|o| parse_rect(doc, o))
        .unwrap_or([0.0, 0.0, 120.0, 20.0]);
    let rw = (rect[2] - rect[0]).abs().max(10.0);
    let rh = (rect[3] - rect[1]).abs().max(10.0);

    match ft_str.as_deref() {
        Some("Btn") => {
            let checked = matches!(
                new_val.trim().to_ascii_lowercase().as_str(),
                "true" | "yes" | "1" | "on" | "checked"
            );
            let on_state = detect_checkbox_on_state(doc, &dict_clone).unwrap_or_else(|| "Yes".into());
            let state_name = if checked { on_state.clone() } else { "Off".into() };

            // Build simple crisp checkbox appearance
            let ap_ops = if checked {
                format!(
                    "q\n1 1 1 rg 0 0 {rw:.2} {rh:.2} re f\n\
                     0.15 0.35 0.85 RG 1.8 w 1 J 1 j\n\
                     {:.2} {:.2} m {:.2} {:.2} l {:.2} {:.2} l S\nQ\n",
                    rw * 0.2,
                    rh * 0.5,
                    rw * 0.42,
                    rh * 0.25,
                    rw * 0.82,
                    rh * 0.78
                )
            } else {
                format!("q\n1 1 1 rg 0 0 {rw:.2} {rh:.2} re f\nQ\n")
            };
            let ap_id = build_appearance_form(doc, rw, rh, &ap_ops, None)?;

            if let Ok(d) = doc.get_dictionary_mut(id) {
                d.set("V", Object::Name(state_name.as_bytes().to_vec()));
                d.set("AS", Object::Name(state_name.as_bytes().to_vec()));
                let mut n_dict = Dictionary::new();
                n_dict.set(state_name.as_bytes(), Object::Reference(ap_id));
                d.set("AP", dictionary! { "N" => Object::Dictionary(n_dict) });
            }
        }
        _ => {
            let font_id = doc.add_object(dictionary! {
                "Type" => "Font",
                "Subtype" => "Type1",
                "BaseFont" => "Helvetica",
                "Encoding" => "WinAnsiEncoding",
            });
            let fsize = (rh * 0.62).clamp(8.0, 14.0);
            let ty = ((rh - fsize) * 0.5).max(2.0);
            let esc = escape_pdf_literal(&to_winansi_bytes(new_val));
            let ap_ops = format!(
                "/Tx BMC\nq\n0 0 {rw:.2} {rh:.2} re W n\n\
                 BT\n/Helv {fsize:.2} Tf\n0.08 0.10 0.14 rg\n\
                 1 0 0 1 3 {ty:.2} Tm\n({esc}) Tj\nET\nQ\nEMC\n"
            );
            let ap_id = build_appearance_form(doc, rw, rh, &ap_ops, Some(("Helv", font_id)))?;
            if let Ok(d) = doc.get_dictionary_mut(id) {
                d.set("V", Object::String(to_winansi_bytes(new_val), StringFormat::Literal));
                d.set("AP", dictionary! { "N" => Object::Reference(ap_id) });
            }
        }
    }

    Ok(())
}

fn detect_checkbox_on_state(doc: &Document, field_dict: &Dictionary) -> Option<String> {
    let ap = match field_dict.get(b"AP").ok()? {
        Object::Dictionary(d) => d,
        Object::Reference(id) => doc.get_dictionary(*id).ok()?,
        _ => return None,
    };
    let n = match ap.get(b"N").ok()? {
        Object::Dictionary(d) => d,
        Object::Reference(id) => doc.get_dictionary(*id).ok()?,
        _ => return None,
    };
    for (k, _) in n.iter() {
        if k != b"Off" {
            return Some(String::from_utf8_lossy(k).to_string());
        }
    }
    None
}

fn build_appearance_form(
    doc: &mut Document,
    w: f32,
    h: f32,
    ops: &str,
    font: Option<(&str, ObjectId)>,
) -> PdfResult<ObjectId> {
    let mut resources = Dictionary::new();
    if let Some((name, fid)) = font {
        let mut fonts = Dictionary::new();
        fonts.set(name.as_bytes(), Object::Reference(fid));
        resources.set("Font", Object::Dictionary(fonts));
    }
    let dict = dictionary! {
        "Type" => "XObject",
        "Subtype" => "Form",
        "FormType" => 1,
        "BBox" => vec![
            Object::Real(0.0),
            Object::Real(0.0),
            Object::Real(w as f64),
            Object::Real(h as f64),
        ],
        "Resources" => Object::Dictionary(resources),
    };
    let stream = make_compressed_stream(dict, ops.as_bytes())?;
    Ok(doc.add_object(stream))
}

#[derive(Debug, Deserialize)]
pub struct RedactRect {
    pub page: u32,
    pub x: f32,
    pub y: f32,
    pub width: f32,
    pub height: f32,
    #[serde(default)]
    pub label: String,
}

#[derive(Debug, Default, Deserialize)]
pub struct RedactOptions {
    #[serde(default)]
    pub rects: Vec<RedactRect>,
    /// Case-insensitive literal text terms to scrub from PDF content streams
    #[serde(default)]
    pub text_terms: Vec<String>,
    #[serde(default = "default_redact_color")]
    pub fill_color: String,
    #[serde(default)]
    pub strip_metadata: bool,
}

fn default_redact_color() -> String { "#000000".into() }

/// 16. Redact PDF (True structural content-stream scrubbing + opaque redaction overlays)
pub fn redact_pdf(bytes: &[u8], options: &RedactOptions) -> PdfResult<Vec<u8>> {
    let mut doc = load_pdf(bytes)?;
    let ordered = get_ordered_pages(&doc);
    let [fr, fg, fb] = hex_to_rgb(&options.fill_color);

    let lower_terms: Vec<String> = options
        .text_terms
        .iter()
        .map(|s| s.trim().to_lowercase())
        .filter(|s| !s.is_empty())
        .collect();

    for (page_num, pid) in ordered {
        let page_rects: Vec<&RedactRect> = options
            .rects
            .iter()
            .filter(|r| r.page == page_num)
            .collect();

        if page_rects.is_empty() && lower_terms.is_empty() {
            continue;
        }

        // Phase 1: Scrub matching text and text inside redaction rectangles from the content stream
        let raw = get_page_content_bytes(&doc, pid);
        if let Ok(mut content) = Content::decode(&raw) {
            let mut tx = 0.0f32;
            let mut ty = 0.0f32;
            let mut modified = false;

            for op in &mut content.operations {
                match op.operator.as_str() {
                    "Tm" if op.operands.len() >= 6 => {
                        tx = obj_to_f32(&op.operands[4]).unwrap_or(tx);
                        ty = obj_to_f32(&op.operands[5]).unwrap_or(ty);
                    }
                    "Td" | "TD" if op.operands.len() >= 2 => {
                        tx += obj_to_f32(&op.operands[0]).unwrap_or(0.0);
                        ty += obj_to_f32(&op.operands[1]).unwrap_or(0.0);
                    }
                    "Tj" | "'" | "\"" => {
                        let in_rect = page_rects.iter().any(|r| {
                            tx >= r.x - 4.0
                                && tx <= r.x + r.width + 4.0
                                && ty >= r.y - 4.0
                                && ty <= r.y + r.height + 4.0
                        });
                        if let Some(Object::String(bytes_vec, _)) = op.operands.last_mut() {
                            let decoded = decode_pdf_text_bytes(bytes_vec);
                            let mut should_scrub = in_rect;
                            let mut scrubbed = decoded.clone();
                            if !in_rect && !lower_terms.is_empty() {
                                for term in &lower_terms {
                                    if scrubbed.to_lowercase().contains(term) {
                                        should_scrub = true;
                                        scrubbed = replace_case_insensitive(&scrubbed, term, "[REDACTED]");
                                    }
                                }
                            } else if in_rect {
                                scrubbed.clear();
                            }
                            if should_scrub {
                                *bytes_vec = to_winansi_bytes(&scrubbed);
                                modified = true;
                            }
                        }
                    }
                    "TJ" => {
                        let in_rect = page_rects.iter().any(|r| {
                            tx >= r.x - 4.0
                                && tx <= r.x + r.width + 4.0
                                && ty >= r.y - 4.0
                                && ty <= r.y + r.height + 4.0
                        });
                        if let Some(Object::Array(items)) = op.operands.first_mut() {
                            let combined: String = items
                                .iter()
                                .filter_map(|it| match it {
                                    Object::String(b, _) => Some(decode_pdf_text_bytes(b)),
                                    _ => None,
                                })
                                .collect();
                            let term_hit = lower_terms
                                .iter()
                                .any(|t| combined.to_lowercase().contains(t));
                            if in_rect {
                                items.clear();
                                modified = true;
                            } else if term_hit {
                                let mut scrubbed = combined;
                                for t in &lower_terms {
                                    scrubbed = replace_case_insensitive(&scrubbed, t, "[REDACTED]");
                                }
                                *items = vec![Object::String(
                                    to_winansi_bytes(&scrubbed),
                                    StringFormat::Literal,
                                )];
                                modified = true;
                            }
                        }
                    }
                    _ => {}
                }
            }

            if modified {
                if let Ok(encoded) = content.encode() {
                    let stream = make_compressed_stream(dictionary! {}, &encoded)?;
                    let sid = doc.add_object(stream);
                    if let Ok(pdict) = doc.get_dictionary_mut(pid) {
                        pdict.set("Contents", Object::Reference(sid));
                    }
                }
            }
        }

        // Phase 2: Draw solid opaque redaction rectangles over target regions
        if !page_rects.is_empty() {
            let font_name = ensure_page_font(&mut doc, pid, "Helvetica-Bold")?;
            let mut box_ops = String::new();
            for rect in &page_rects {
                box_ops.push_str(&format!(
                    "q\n{fr:.4} {fg:.4} {fb:.4} rg {:.3} {:.3} {:.3} {:.3} re f\n",
                    rect.x, rect.y, rect.width, rect.height
                ));
                if !rect.label.trim().is_empty() {
                    let fsize = (rect.height * 0.5).clamp(7.0, 14.0);
                    let esc = escape_pdf_literal(&to_winansi_bytes(rect.label.trim()));
                    let ly = rect.y + (rect.height - fsize) * 0.45;
                    box_ops.push_str(&format!(
                        "1 1 1 rg BT /{font_name} {fsize:.2} Tf 1 0 0 1 {:.3} {ly:.3} Tm ({esc}) Tj ET\n",
                        rect.x + 4.0
                    ));
                }
                box_ops.push_str("Q\n");
            }
            inject_page_content(&mut doc, pid, box_ops.as_bytes(), false)?;
        }
    }

    if options.strip_metadata {
        doc.trailer.remove(b"Info");
        if let Ok(cat_id) = doc.trailer.get(b"Root").and_then(|o| o.as_reference()) {
            if let Ok(cat) = doc.get_dictionary_mut(cat_id) {
                cat.remove(b"Metadata");
            }
        }
        doc.prune_objects();
    }

    save_pdf(&mut doc)
}

fn replace_case_insensitive(haystack: &str, needle_lower: &str, replacement: &str) -> String {
    if needle_lower.is_empty() {
        return haystack.to_string();
    }
    let lower = haystack.to_lowercase();
    let mut out = String::with_capacity(haystack.len());
    let mut idx = 0;
    while let Some(pos) = lower[idx..].find(needle_lower) {
        let abs = idx + pos;
        if abs <= haystack.len() && abs + needle_lower.len() <= haystack.len() {
            out.push_str(&haystack[idx..abs]);
            out.push_str(replacement);
            idx = abs + needle_lower.len();
        } else {
            break;
        }
    }
    out.push_str(&haystack[idx..]);
    out
}

/// 21. Flatten PDF (bakes interactive AcroForm widgets and annotations into static page content and removes /Annots + /AcroForm)
pub fn flatten_pdf(bytes: &[u8]) -> PdfResult<Vec<u8>> {
    let mut doc = load_pdf(bytes)?;
    let ordered = get_ordered_pages(&doc);

    for (_pnum, pid) in ordered {
        let annot_ids: Vec<ObjectId> = doc
            .get_dictionary(pid)
            .ok()
            .and_then(|d| d.get(b"Annots").ok())
            .and_then(|obj| match obj {
                Object::Array(arr) => Some(arr.clone()),
                Object::Reference(rid) => doc.get_object(*rid).ok().and_then(|o| o.as_array().ok()).cloned(),
                _ => None,
            })
            .unwrap_or_default()
            .iter()
            .filter_map(|o| o.as_reference().ok())
            .collect();

        if annot_ids.is_empty() {
            continue;
        }

        let mut flatten_ops = String::new();
        for aid in annot_ids {
            let Ok(adict) = doc.get_dictionary(aid).cloned() else {
                continue;
            };
            // Skip hidden/no-print annotations
            let flags = adict.get(b"F").and_then(|o| o.as_i64()).unwrap_or(0);
            if (flags & 2) != 0 {
                continue;
            }
            let Some(rect) = adict.get(b"Rect").ok().and_then(|o| parse_rect(&doc, o)) else {
                continue;
            };
            let rw = (rect[2] - rect[0]).abs();
            let rh = (rect[3] - rect[1]).abs();
            if rw < 0.5 || rh < 0.5 {
                continue;
            }

            // Try to find the Normal Appearance Stream (/AP /N)
            let ap_stream_id = resolve_normal_appearance(&doc, &adict);
            if let Some(ap_id) = ap_stream_id {
                let bbox = doc
                    .get_object(ap_id)
                    .ok()
                    .and_then(|o| o.as_stream().ok())
                    .and_then(|s| s.dict.get(b"BBox").ok())
                    .and_then(|o| parse_rect(&doc, o))
                    .unwrap_or([0.0, 0.0, rw, rh]);
                let bw = (bbox[2] - bbox[0]).abs().max(1.0);
                let bh = (bbox[3] - bbox[1]).abs().max(1.0);
                let sx = rw / bw;
                let sy = rh / bh;
                let tx = rect[0] - bbox[0] * sx;
                let ty = rect[1] - bbox[1] * sy;

                let xname = register_page_xobject(&mut doc, pid, "PMKFlat", ap_id)?;
                flatten_ops.push_str(&format!(
                    "q\n{sx:.5} 0 0 {sy:.5} {tx:.3} {ty:.3} cm\n/{xname} Do\nQ\n"
                ));
            } else if let Ok(Object::String(val_bytes, _)) = adict.get(b"V") {
                // Fallback for text fields without /AP
                let val_str = decode_pdf_text_bytes(val_bytes);
                if !val_str.is_empty() {
                    let font_name = ensure_page_font(&mut doc, pid, "Helvetica")?;
                    let fsize = (rh * 0.6).clamp(8.0, 14.0);
                    let esc = escape_pdf_literal(&to_winansi_bytes(&val_str));
                    flatten_ops.push_str(&format!(
                        "q\n0.1 0.1 0.1 rg BT /{font_name} {fsize:.2} Tf 1 0 0 1 {:.3} {:.3} Tm ({esc}) Tj ET\nQ\n",
                        rect[0] + 2.0,
                        rect[1] + (rh - fsize) * 0.4
                    ));
                }
            }
        }

        if !flatten_ops.is_empty() {
            inject_page_content(&mut doc, pid, flatten_ops.as_bytes(), false)?;
        }

        if let Ok(pdict) = doc.get_dictionary_mut(pid) {
            pdict.remove(b"Annots");
        }
    }

    if let Ok(cat_id) = doc.trailer.get(b"Root").and_then(|o| o.as_reference()) {
        if let Ok(cat) = doc.get_dictionary_mut(cat_id) {
            cat.remove(b"AcroForm");
        }
    }

    doc.prune_objects();
    save_pdf(&mut doc)
}

fn resolve_normal_appearance(doc: &Document, annot_dict: &Dictionary) -> Option<ObjectId> {
    let ap_dict = match annot_dict.get(b"AP").ok()? {
        Object::Dictionary(d) => d,
        Object::Reference(id) => doc.get_dictionary(*id).ok()?,
        _ => return None,
    };
    let n_obj = ap_dict.get(b"N").ok()?;
    match n_obj {
        Object::Reference(id) => match doc.get_object(*id).ok()? {
            Object::Stream(_) => Some(*id),
            Object::Dictionary(sub) => {
                let state = annot_dict
                    .get(b"AS")
                    .or_else(|_| annot_dict.get(b"V"))
                    .and_then(|o| o.as_name())
                    .ok()?;
                sub.get(state).and_then(|o| o.as_reference()).ok()
            }
            _ => None,
        },
        Object::Dictionary(sub) => {
            let state = annot_dict
                .get(b"AS")
                .or_else(|_| annot_dict.get(b"V"))
                .and_then(|o| o.as_name())
                .ok()?;
            sub.get(state).and_then(|o| o.as_reference()).ok()
        }
        _ => None,
    }
}
