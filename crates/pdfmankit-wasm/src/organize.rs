use std::collections::{HashMap, HashSet};
use std::io::{Cursor, Write};

use image::{ColorType, ImageEncoder};
use lopdf::{dictionary, Dictionary, Document, Object, ObjectId, Stream};
use serde::{Deserialize, Serialize};
use zip::write::SimpleFileOptions;
use zip::{CompressionMethod, ZipWriter};

use crate::error::{PdfError, PdfResult};
use crate::utils::{
    build_subset_pdf, copy_page_into, finalize_pages_tree, get_inherited_attr, get_ordered_pages,
    get_page_box, get_page_content_bytes, get_page_mediabox, get_page_rotation, load_pdf,
    make_compressed_stream, new_empty_document, paper_dimensions, parse_page_ranges, save_pdf,
    wrap_page_content,
};

#[derive(Debug, Serialize, Deserialize)]
pub struct PageSummary {
    pub page_number: u32,
    pub width: f32,
    pub height: f32,
    pub rotation: i32,
}

#[derive(Debug, Serialize, Deserialize)]
pub struct PdfInspectResult {
    pub page_count: u32,
    pub version: String,
    pub file_size: usize,
    pub pages: Vec<PageSummary>,
    pub has_forms: bool,
    pub is_encrypted: bool,
}

pub fn inspect_pdf(bytes: &[u8]) -> PdfResult<PdfInspectResult> {
    let doc = load_pdf(bytes)?;
    let ordered = get_ordered_pages(&doc);
    let mut pages = Vec::with_capacity(ordered.len());
    for (num, pid) in &ordered {
        let b = get_page_box(&doc, *pid);
        let rot = get_page_rotation(&doc, *pid);
        pages.push(PageSummary {
            page_number: *num,
            width: (b[2] - b[0]).abs(),
            height: (b[3] - b[1]).abs(),
            rotation: rot,
        });
    }
    let has_forms = doc
        .catalog()
        .ok()
        .and_then(|c| c.get(b"AcroForm").ok())
        .is_some();
    Ok(PdfInspectResult {
        page_count: ordered.len() as u32,
        version: doc.version.clone(),
        file_size: bytes.len(),
        pages,
        has_forms,
        is_encrypted: doc.is_encrypted(),
    })
}

#[derive(Debug, Default, Deserialize)]
pub struct MergeOptions {
    /// Optional per-file page ranges (same length as files; empty string = all pages).
    #[serde(default)]
    pub page_ranges: Vec<String>,
}

/// 1. Merge PDFs
pub fn merge_pdfs(files: &[&[u8]], options: &MergeOptions) -> PdfResult<Vec<u8>> {
    if files.is_empty() {
        return Err(PdfError::InvalidInput("At least one PDF is required to merge".into()));
    }
    let (mut dst, _catalog_id, dst_pages_id) = new_empty_document();
    let mut all_new_pages = Vec::new();

    for (idx, file_bytes) in files.iter().enumerate() {
        let src = load_pdf(file_bytes)?;
        let src_pages = src.get_pages();
        let total = src_pages.len() as u32;
        if total == 0 {
            continue;
        }
        let range_spec = options
            .page_ranges
            .get(idx)
            .map(|s| s.as_str())
            .unwrap_or("all");
        let selected = parse_page_ranges(range_spec, total, false)?;

        let mut id_map = HashMap::new();
        for page_num in selected {
            if let Some(&src_pid) = src_pages.get(&page_num) {
                let new_pid = copy_page_into(&src, src_pid, &mut dst, dst_pages_id, &mut id_map)?;
                all_new_pages.push(new_pid);
            }
        }
    }

    if all_new_pages.is_empty() {
        return Err(PdfError::InvalidInput("Merged result has 0 pages".into()));
    }
    finalize_pages_tree(&mut dst, dst_pages_id, &all_new_pages)?;
    save_pdf(&mut dst)
}

/// 4. Delete PDF Pages
pub fn delete_pages(bytes: &[u8], page_spec: &str) -> PdfResult<Vec<u8>> {
    let src = load_pdf(bytes)?;
    let total = src.get_pages().len() as u32;
    let to_delete: HashSet<u32> = parse_page_ranges(page_spec, total, true)?
        .into_iter()
        .collect();
    let keep: Vec<(u32, i32)> = (1..=total)
        .filter(|p| !to_delete.contains(p))
        .map(|p| (p, 0))
        .collect();
    if keep.is_empty() {
        return Err(PdfError::InvalidInput("Cannot delete all pages from a PDF".into()));
    }
    let mut out = build_subset_pdf(&src, &keep)?;
    save_pdf(&mut out)
}

/// 5. Extract PDF Pages
pub fn extract_pages(bytes: &[u8], page_spec: &str) -> PdfResult<Vec<u8>> {
    let src = load_pdf(bytes)?;
    let total = src.get_pages().len() as u32;
    let keep: Vec<(u32, i32)> = parse_page_ranges(page_spec, total, false)?
        .into_iter()
        .map(|p| (p, 0))
        .collect();
    let mut out = build_subset_pdf(&src, &keep)?;
    save_pdf(&mut out)
}

#[derive(Debug, Deserialize)]
pub struct SplitOptions {
    /// "every_n" | "ranges" | "single_pages"
    #[serde(default = "default_split_mode")]
    pub mode: String,
    #[serde(default = "default_every_n")]
    pub every_n: u32,
    /// Semicolon-separated ranges when mode == "ranges", e.g. "1-3; 4-5; 6-10"
    #[serde(default)]
    pub ranges: String,
    #[serde(default = "default_prefix")]
    pub prefix: String,
}

fn default_split_mode() -> String {
    "single_pages".into()
}
fn default_every_n() -> u32 {
    1
}
fn default_prefix() -> String {
    "part".into()
}

/// 6. Split PDF -> returns a ZIP archive containing all split PDFs
pub fn split_pdf_to_zip(bytes: &[u8], options: &SplitOptions) -> PdfResult<Vec<u8>> {
    let src = load_pdf(bytes)?;
    let total = src.get_pages().len() as u32;
    if total == 0 {
        return Err(PdfError::InvalidPdf("PDF has 0 pages".into()));
    }

    let groups: Vec<(String, Vec<u32>)> = match options.mode.as_str() {
        "every_n" => {
            let n = options.every_n.max(1);
            let mut out = Vec::new();
            let mut start = 1;
            let mut idx = 1;
            while start <= total {
                let end = (start + n - 1).min(total);
                let label = if start == end {
                    format!("{}_{idx:03}_page_{start}.pdf", options.prefix)
                } else {
                    format!("{}_{idx:03}_pages_{start}-{end}.pdf", options.prefix)
                };
                out.push((label, (start..=end).collect()));
                start = end + 1;
                idx += 1;
            }
            out
        }
        "ranges" => {
            let mut out = Vec::new();
            for (idx, chunk) in options.ranges.split(';').enumerate() {
                let trimmed = chunk.trim();
                if trimmed.is_empty() {
                    continue;
                }
                let pages = parse_page_ranges(trimmed, total, false)?;
                let safe_name = trimmed.replace([',', ' '], "_");
                out.push((
                    format!("{}_{:03}_{safe_name}.pdf", options.prefix, idx + 1),
                    pages,
                ));
            }
            if out.is_empty() {
                return Err(PdfError::InvalidInput("No valid split ranges provided".into()));
            }
            out
        }
        _ => (1..=total)
            .map(|p| (format!("{}_page_{p:03}.pdf", options.prefix), vec![p]))
            .collect(),
    };

    let mut cursor = Cursor::new(Vec::new());
    {
        let mut zip = ZipWriter::new(&mut cursor);
        let zopts = SimpleFileOptions::default().compression_method(CompressionMethod::Deflated);
        for (filename, pages) in groups {
            let specs: Vec<(u32, i32)> = pages.into_iter().map(|p| (p, 0)).collect();
            let mut sub_doc = build_subset_pdf(&src, &specs)?;
            let sub_bytes = save_pdf(&mut sub_doc)?;
            zip.start_file(filename, zopts)?;
            zip.write_all(&sub_bytes)?;
        }
        zip.finish()?;
    }
    Ok(cursor.into_inner())
}

#[derive(Debug, Default, Deserialize)]
pub struct AlternateMixOptions {
    /// Per-file reverse flag (e.g. [false, true] for duplex back-side scans)
    #[serde(default)]
    pub reverse_flags: Vec<bool>,
    /// Number of consecutive pages to take per file on each turn (default 1)
    #[serde(default = "default_step")]
    pub step: usize,
}

fn default_step() -> usize {
    1
}

/// 7. Alternate & Mix PDFs
pub fn alternate_mix_pdfs(files: &[&[u8]], options: &AlternateMixOptions) -> PdfResult<Vec<u8>> {
    if files.len() < 2 {
        return Err(PdfError::InvalidInput(
            "Alternate & Mix requires at least 2 PDF files".into(),
        ));
    }
    let step = options.step.max(1);
    let mut docs = Vec::with_capacity(files.len());
    let mut page_queues: Vec<Vec<ObjectId>> = Vec::with_capacity(files.len());
    let mut id_maps: Vec<HashMap<ObjectId, ObjectId>> = Vec::with_capacity(files.len());

    for (idx, bytes) in files.iter().enumerate() {
        let doc = load_pdf(bytes)?;
        let mut pids: Vec<ObjectId> = get_ordered_pages(&doc).into_iter().map(|(_, id)| id).collect();
        if options.reverse_flags.get(idx).copied().unwrap_or(false) {
            pids.reverse();
        }
        docs.push(doc);
        page_queues.push(pids);
        id_maps.push(HashMap::new());
    }

    let (mut dst, _catalog, dst_pages_id) = new_empty_document();
    let mut out_pages = Vec::new();
    let mut cursors = vec![0usize; files.len()];

    loop {
        let mut progressed = false;
        for file_idx in 0..files.len() {
            let queue = &page_queues[file_idx];
            let mut taken = 0;
            while cursors[file_idx] < queue.len() && taken < step {
                let src_pid = queue[cursors[file_idx]];
                let new_pid = copy_page_into(
                    &docs[file_idx],
                    src_pid,
                    &mut dst,
                    dst_pages_id,
                    &mut id_maps[file_idx],
                )?;
                out_pages.push(new_pid);
                cursors[file_idx] += 1;
                taken += 1;
                progressed = true;
            }
        }
        if !progressed {
            break;
        }
    }

    finalize_pages_tree(&mut dst, dst_pages_id, &out_pages)?;
    save_pdf(&mut dst)
}

#[derive(Debug, Deserialize)]
pub struct PagesPerSheetOptions {
    /// 2, 4, 6, 9, or 16
    #[serde(default = "default_nup")]
    pub pages_per_sheet: u32,
    /// "a4" | "letter" | "legal" | "a3" | "auto"
    #[serde(default = "default_paper")]
    pub paper_size: String,
    /// "portrait" | "landscape" | "auto"
    #[serde(default = "default_orientation")]
    pub orientation: String,
    #[serde(default = "default_margin")]
    pub margin: f32,
    #[serde(default = "default_gutter")]
    pub gutter: f32,
    #[serde(default)]
    pub draw_border: bool,
}

fn default_nup() -> u32 {
    2
}
fn default_paper() -> String {
    "a4".into()
}
fn default_orientation() -> String {
    "auto".into()
}
fn default_margin() -> f32 {
    24.0
}
fn default_gutter() -> f32 {
    12.0
}

/// 8. Pages Per Sheet (N-up vector imposition via Form XObjects)
pub fn pages_per_sheet(bytes: &[u8], options: &PagesPerSheetOptions) -> PdfResult<Vec<u8>> {
    let src = load_pdf(bytes)?;
    let src_ordered = get_ordered_pages(&src);
    if src_ordered.is_empty() {
        return Err(PdfError::InvalidPdf("PDF has 0 pages".into()));
    }

    let nup = match options.pages_per_sheet {
        2 => 2,
        4 => 4,
        6 => 6,
        9 => 9,
        16 => 16,
        other if other <= 2 => 2,
        other if other <= 4 => 4,
        other if other <= 6 => 6,
        other if other <= 9 => 9,
        _ => 16,
    };

    let (base_w, base_h) = paper_dimensions(&options.paper_size).unwrap_or_else(|| {
        let first_box = get_page_box(&src, src_ordered[0].1);
        ((first_box[2] - first_box[0]).abs(), (first_box[3] - first_box[1]).abs())
    });

    let landscape = match options.orientation.as_str() {
        "landscape" => true,
        "portrait" => false,
        _ => nup == 2 || nup == 6,
    };

    let (sheet_w, sheet_h) = if landscape {
        (base_w.max(base_h), base_w.min(base_h))
    } else {
        (base_w.min(base_h), base_w.max(base_h))
    };

    let (cols, rows): (usize, usize) = match (nup, landscape) {
        (2, true) => (2, 1),
        (2, false) => (1, 2),
        (4, _) => (2, 2),
        (6, true) => (3, 2),
        (6, false) => (2, 3),
        (9, _) => (3, 3),
        (16, _) => (4, 4),
        _ => (2, 1),
    };

    let margin = options.margin.max(0.0);
    let gutter = options.gutter.max(0.0);
    let cell_w = ((sheet_w - 2.0 * margin - gutter * (cols as f32 - 1.0)) / cols as f32).max(10.0);
    let cell_h = ((sheet_h - 2.0 * margin - gutter * (rows as f32 - 1.0)) / rows as f32).max(10.0);

    let (mut dst, _catalog, dst_pages_id) = new_empty_document();
    let mut id_map = HashMap::new();
    let mut sheet_page_ids = Vec::new();

    for chunk in src_ordered.chunks(cols * rows) {
        let mut xobjects = Dictionary::new();
        let mut stream_ops = String::new();

        for (slot_idx, &(_, src_pid)) in chunk.iter().enumerate() {
            let col = slot_idx % cols;
            let row = slot_idx / cols;

            let src_box = get_page_box(&src, src_pid);
            let src_w = (src_box[2] - src_box[0]).abs().max(1.0);
            let src_h = (src_box[3] - src_box[1]).abs().max(1.0);

            // Copy page resources and content into a Form XObject
            let mut form_dict = dictionary! {
                "Type" => "XObject",
                "Subtype" => "Form",
                "FormType" => 1,
                "BBox" => vec![
                    Object::Real(src_box[0] as f64),
                    Object::Real(src_box[1] as f64),
                    Object::Real(src_box[2] as f64),
                    Object::Real(src_box[3] as f64),
                ],
            };

            if let Some(res_obj) = get_inherited_attr(&src, src_pid, b"Resources") {
                let copied_res = copy_object_value(&src, &mut dst, &res_obj, &mut id_map);
                form_dict.set("Resources", copied_res);
            } else {
                form_dict.set("Resources", Object::Dictionary(Dictionary::new()));
            }

            let raw_content = get_page_content_bytes(&src, src_pid);
            let form_stream = make_compressed_stream(form_dict, &raw_content)?;
            let form_id = dst.add_object(form_stream);
            let xname = format!("P{}", slot_idx + 1);
            xobjects.set(xname.as_bytes(), Object::Reference(form_id));

            let cell_x = margin + col as f32 * (cell_w + gutter);
            let cell_y = sheet_h - margin - (row as f32 + 1.0) * cell_h - row as f32 * gutter;

            let scale = (cell_w / src_w).min(cell_h / src_h);
            let draw_w = src_w * scale;
            let draw_h = src_h * scale;
            let offset_x = cell_x + (cell_w - draw_w) * 0.5 - src_box[0] * scale;
            let offset_y = cell_y + (cell_h - draw_h) * 0.5 - src_box[1] * scale;

            // Clip to cell and draw Form XObject
            stream_ops.push_str(&format!(
                "q\n{cell_x:.3} {cell_y:.3} {cell_w:.3} {cell_h:.3} re W n\n\
                 {scale:.6} 0 0 {scale:.6} {offset_x:.3} {offset_y:.3} cm\n/{xname} Do\nQ\n"
            ));

            if options.draw_border {
                stream_ops.push_str(&format!(
                    "q\n0.5 w 0.72 0.75 0.80 RG {cell_x:.3} {cell_y:.3} {cell_w:.3} {cell_h:.3} re S\nQ\n"
                ));
            }
        }

        let content_stream = make_compressed_stream(dictionary! {}, stream_ops.as_bytes())?;
        let content_id = dst.add_object(content_stream);
        let page_id = dst.add_object(dictionary! {
            "Type" => "Page",
            "Parent" => Object::Reference(dst_pages_id),
            "MediaBox" => vec![
                Object::Real(0.0),
                Object::Real(0.0),
                Object::Real(sheet_w as f64),
                Object::Real(sheet_h as f64),
            ],
            "Resources" => dictionary! {
                "XObject" => Object::Dictionary(xobjects),
            },
            "Contents" => Object::Reference(content_id),
        });
        sheet_page_ids.push(page_id);
    }

    finalize_pages_tree(&mut dst, dst_pages_id, &sheet_page_ids)?;
    save_pdf(&mut dst)
}

fn copy_object_value(
    src: &Document,
    dst: &mut Document,
    obj: &Object,
    id_map: &mut HashMap<ObjectId, ObjectId>,
) -> Object {
    match obj {
        Object::Reference(id) => {
            Object::Reference(crate::utils::deep_copy_object(src, dst, *id, id_map))
        }
        Object::Array(arr) => Object::Array(
            arr.iter()
                .map(|o| copy_object_value(src, dst, o, id_map))
                .collect(),
        ),
        Object::Dictionary(d) => {
            let mut nd = Dictionary::new();
            for (k, v) in d.iter() {
                if k == b"Parent" {
                    continue;
                }
                nd.set(k.clone(), copy_object_value(src, dst, v, id_map));
            }
            Object::Dictionary(nd)
        }
        other => other.clone(),
    }
}

#[derive(Debug, Deserialize)]
pub struct FlipOptions {
    /// "horizontal" | "vertical" | "both"
    #[serde(default = "default_flip_dir")]
    pub direction: String,
    #[serde(default = "default_all")]
    pub page_range: String,
}

fn default_flip_dir() -> String {
    "horizontal".into()
}
fn default_all() -> String {
    "all".into()
}

/// 9. Flip / Mirror PDF pages (vector-preserving CTM reflection)
pub fn flip_pages(bytes: &[u8], options: &FlipOptions) -> PdfResult<Vec<u8>> {
    let mut doc = load_pdf(bytes)?;
    let ordered = get_ordered_pages(&doc);
    let total = ordered.len() as u32;
    let target_pages: HashSet<u32> = parse_page_ranges(&options.page_range, total, true)?
        .into_iter()
        .collect();

    for (num, pid) in ordered {
        if !target_pages.contains(&num) {
            continue;
        }
        let b = get_page_box(&doc, pid);
        let prefix = match options.direction.as_str() {
            "vertical" => format!("q\n1 0 0 -1 0 {:.4} cm\n", b[1] + b[3]),
            "both" => format!("q\n-1 0 0 -1 {:.4} {:.4} cm\n", b[0] + b[2], b[1] + b[3]),
            _ => format!("q\n-1 0 0 1 {:.4} 0 cm\n", b[0] + b[2]),
        };
        wrap_page_content(&mut doc, pid, prefix.as_bytes(), b"\nQ\n")?;
    }

    save_pdf(&mut doc)
}

#[derive(Debug, Deserialize)]
pub struct OrganizeItem {
    /// 1-based source page number
    pub page: u32,
    #[serde(default)]
    pub rotation: i32,
}

/// 10. Organize Pages (reorder, duplicate, delete, rotate in one pass)
pub fn organize_pages(bytes: &[u8], items: &[OrganizeItem]) -> PdfResult<Vec<u8>> {
    if items.is_empty() {
        return Err(PdfError::InvalidInput("Organize list cannot be empty".into()));
    }
    let src = load_pdf(bytes)?;
    let specs: Vec<(u32, i32)> = items.iter().map(|i| (i.page, i.rotation)).collect();
    let mut out = build_subset_pdf(&src, &specs)?;
    save_pdf(&mut out)
}

/// 11. Rotate PDF
pub fn rotate_pdf(bytes: &[u8], degrees: i32, page_range: &str) -> PdfResult<Vec<u8>> {
    let mut doc = load_pdf(bytes)?;
    let ordered = get_ordered_pages(&doc);
    let total = ordered.len() as u32;
    let targets: HashSet<u32> = parse_page_ranges(page_range, total, true)?
        .into_iter()
        .collect();

    for (num, pid) in ordered {
        if !targets.contains(&num) {
            continue;
        }
        let cur = get_page_rotation(&doc, pid);
        let next = (cur + degrees).rem_euclid(360);
        if let Ok(d) = doc.get_dictionary_mut(pid) {
            d.set("Rotate", Object::Integer(next as i64));
        }
    }
    save_pdf(&mut doc)
}

#[derive(Debug, Default, Deserialize)]
pub struct CropResizeOptions {
    #[serde(default = "default_all")]
    pub page_range: String,
    /// Margins to trim from each side (in PDF points unless unit == "percent")
    #[serde(default)]
    pub crop_top: f32,
    #[serde(default)]
    pub crop_right: f32,
    #[serde(default)]
    pub crop_bottom: f32,
    #[serde(default)]
    pub crop_left: f32,
    /// "pt" | "percent"
    #[serde(default = "default_unit")]
    pub crop_unit: String,
    /// Optional target paper size: "" (no resize), "a4", "a3", "a5", "letter", "legal", "custom"
    #[serde(default)]
    pub target_size: String,
    #[serde(default)]
    pub custom_width: f32,
    #[serde(default)]
    pub custom_height: f32,
    /// "fit" | "stretch"
    #[serde(default = "default_fit")]
    pub scale_mode: String,
}

fn default_unit() -> String {
    "pt".into()
}
fn default_fit() -> String {
    "fit".into()
}

/// 12. Crop & Resize PDF
pub fn crop_resize_pdf(bytes: &[u8], options: &CropResizeOptions) -> PdfResult<Vec<u8>> {
    let mut doc = load_pdf(bytes)?;
    let ordered = get_ordered_pages(&doc);
    let total = ordered.len() as u32;
    let targets: HashSet<u32> = parse_page_ranges(&options.page_range, total, true)?
        .into_iter()
        .collect();

    let resize_dims: Option<(f32, f32)> = if options.target_size.is_empty()
        || options.target_size.eq_ignore_ascii_case("none")
    {
        None
    } else if options.target_size.eq_ignore_ascii_case("custom") {
        if options.custom_width > 10.0 && options.custom_height > 10.0 {
            Some((options.custom_width, options.custom_height))
        } else {
            return Err(PdfError::InvalidInput(
                "Custom width and height must be > 10 pt".into(),
            ));
        }
    } else {
        paper_dimensions(&options.target_size)
    };

    for (num, pid) in ordered {
        if !targets.contains(&num) {
            continue;
        }
        let mut b = get_page_mediabox(&doc, pid);
        let cur_w = (b[2] - b[0]).abs().max(1.0);
        let cur_h = (b[3] - b[1]).abs().max(1.0);

        let (cl, cr, cb, ct) = if options.crop_unit.eq_ignore_ascii_case("percent") {
            (
                cur_w * (options.crop_left / 100.0),
                cur_w * (options.crop_right / 100.0),
                cur_h * (options.crop_bottom / 100.0),
                cur_h * (options.crop_top / 100.0),
            )
        } else {
            (
                options.crop_left,
                options.crop_right,
                options.crop_bottom,
                options.crop_top,
            )
        };

        let has_crop = cl.abs() > 0.01 || cr.abs() > 0.01 || cb.abs() > 0.01 || ct.abs() > 0.01;
        if has_crop {
            let x0 = b[0] + cl;
            let y0 = b[1] + cb;
            let x1 = b[2] - cr;
            let y1 = b[3] - ct;
            if x1 - x0 < 10.0 || y1 - y0 < 10.0 {
                return Err(PdfError::InvalidInput(format!(
                    "Crop margins exceed dimensions on page {num}"
                )));
            }
            b = [x0, y0, x1, y1];
            let crop_arr = vec![
                Object::Real(b[0] as f64),
                Object::Real(b[1] as f64),
                Object::Real(b[2] as f64),
                Object::Real(b[3] as f64),
            ];
            let page_dict = doc.get_dictionary_mut(pid)?;
            page_dict.set("CropBox", Object::Array(crop_arr.clone()));
            page_dict.set("MediaBox", Object::Array(crop_arr));
        }

        if let Some((target_w, target_h)) = resize_dims {
            let src_w = (b[2] - b[0]).abs().max(1.0);
            let src_h = (b[3] - b[1]).abs().max(1.0);

            let (sx, sy, tx, ty) = if options.scale_mode.eq_ignore_ascii_case("stretch") {
                let sx = target_w / src_w;
                let sy = target_h / src_h;
                (sx, sy, -b[0] * sx, -b[1] * sy)
            } else {
                let s = (target_w / src_w).min(target_h / src_h);
                let draw_w = src_w * s;
                let draw_h = src_h * s;
                let tx = (target_w - draw_w) * 0.5 - b[0] * s;
                let ty = (target_h - draw_h) * 0.5 - b[1] * s;
                (s, s, tx, ty)
            };

            let prefix = format!(
                "q\n{sx:.6} 0 0 {sy:.6} {tx:.4} {ty:.4} cm\n\
                 {:.4} {:.4} {:.4} {:.4} re W n\n",
                b[0], b[1], src_w, src_h
            );
            wrap_page_content(&mut doc, pid, prefix.as_bytes(), b"\nQ\n")?;

            let new_box = vec![
                Object::Real(0.0),
                Object::Real(0.0),
                Object::Real(target_w as f64),
                Object::Real(target_h as f64),
            ];
            let page_dict = doc.get_dictionary_mut(pid)?;
            page_dict.set("MediaBox", Object::Array(new_box.clone()));
            page_dict.set("CropBox", Object::Array(new_box));
        }
    }

    save_pdf(&mut doc)
}

#[derive(Debug, Deserialize)]
pub struct PdfToZipOptions {
    /// "pages" | "images" | "both"
    #[serde(default = "default_zip_mode")]
    pub mode: String,
    #[serde(default = "default_zip_prefix")]
    pub prefix: String,
}

fn default_zip_mode() -> String {
    "both".into()
}
fn default_zip_prefix() -> String {
    "document".into()
}

/// 13. PDF to ZIP (exports standalone per-page PDFs, extracted images, and manifest JSON)
pub fn pdf_to_zip(bytes: &[u8], options: &PdfToZipOptions) -> PdfResult<Vec<u8>> {
    let src = load_pdf(bytes)?;
    let ordered = get_ordered_pages(&src);
    let include_pages = options.mode == "pages" || options.mode == "both";
    let include_images = options.mode == "images" || options.mode == "both";

    let mut cursor = Cursor::new(Vec::new());
    {
        let mut zip = ZipWriter::new(&mut cursor);
        let zopts = SimpleFileOptions::default().compression_method(CompressionMethod::Deflated);

        let mut exported_pages = 0usize;
        let mut exported_images = 0usize;

        if include_pages {
            for (page_num, _) in &ordered {
                let mut sub = build_subset_pdf(&src, &[(*page_num, 0)])?;
                let sub_bytes = save_pdf(&mut sub)?;
                zip.start_file(
                    format!("pages/{}_page_{page_num:03}.pdf", options.prefix),
                    zopts,
                )?;
                zip.write_all(&sub_bytes)?;
                exported_pages += 1;
            }
        }

        if include_images {
            let mut img_idx = 0usize;
            for (&obj_id, obj) in &src.objects {
                let Object::Stream(stream) = obj else {
                    continue;
                };
                if stream
                    .dict
                    .get(b"Subtype")
                    .and_then(|o| o.as_name())
                    .ok()
                    != Some(b"Image")
                {
                    continue;
                }
                let filter_name = get_primary_filter(&stream.dict);
                if filter_name.as_deref() == Some("DCTDecode") {
                    img_idx += 1;
                    zip.start_file(
                        format!("images/img_{img_idx:03}_obj{}.jpg", obj_id.0),
                        zopts,
                    )?;
                    zip.write_all(&stream.content)?;
                    exported_images += 1;
                } else if let Some(png_bytes) = decode_pdf_image_to_png(stream) {
                    img_idx += 1;
                    zip.start_file(
                        format!("images/img_{img_idx:03}_obj{}.png", obj_id.0),
                        zopts,
                    )?;
                    zip.write_all(&png_bytes)?;
                    exported_images += 1;
                }
            }
        }

        let manifest = serde_json::json!({
            "tool": "PdfManKit",
            "mode": options.mode,
            "total_pages": ordered.len(),
            "exported_pages": exported_pages,
            "exported_images": exported_images,
            "pdf_version": src.version,
        });
        zip.start_file("manifest.json", zopts)?;
        zip.write_all(serde_json::to_string_pretty(&manifest)?.as_bytes())?;
        zip.finish()?;
    }

    Ok(cursor.into_inner())
}

pub(crate) fn get_primary_filter(dict: &Dictionary) -> Option<String> {
    match dict.get(b"Filter").ok()? {
        Object::Name(n) => Some(String::from_utf8_lossy(n).to_string()),
        Object::Array(arr) => arr
            .first()
            .and_then(|o| o.as_name().ok())
            .map(|n| String::from_utf8_lossy(n).to_string()),
        _ => None,
    }
}

fn decode_pdf_image_to_png(stream: &Stream) -> Option<Vec<u8>> {
    let w = stream.dict.get(b"Width").and_then(|o| o.as_i64()).ok()? as u32;
    let h = stream.dict.get(b"Height").and_then(|o| o.as_i64()).ok()? as u32;
    let bpc = stream
        .dict
        .get(b"BitsPerComponent")
        .and_then(|o| o.as_i64())
        .unwrap_or(8);
    if w == 0 || h == 0 || bpc != 8 {
        return None;
    }
    let cs = stream
        .dict
        .get(b"ColorSpace")
        .and_then(|o| o.as_name())
        .ok()?;
    let raw = stream.decompressed_content().ok()?;
    let (color_type, expected) = match cs {
        b"DeviceRGB" => (ColorType::Rgb8, (w as usize) * (h as usize) * 3),
        b"DeviceGray" => (ColorType::L8, (w as usize) * (h as usize)),
        _ => return None,
    };
    if raw.len() < expected {
        return None;
    }
    let mut out = Vec::new();
    let encoder = image::codecs::png::PngEncoder::new(&mut out);
    encoder.write_image(&raw[..expected], w, h, color_type.into()).ok()?;
    Some(out)
}
