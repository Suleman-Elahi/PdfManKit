use std::collections::{BTreeMap, HashSet};
use std::io::Cursor;

use image::codecs::jpeg::JpegEncoder;
use lopdf::content::{Content, Operation};
use lopdf::{dictionary, Dictionary, Object, ObjectId, Stream, StringFormat};
use serde::{Deserialize, Serialize};

use crate::error::{PdfError, PdfResult};
use crate::organize::get_primary_filter;
use crate::utils::{
    add_image_object, decode_pdf_text_bytes, ensure_page_extgstate, ensure_page_font,
    estimate_text_width, get_ordered_pages, get_page_box, get_page_content_bytes, hex_to_rgb,
    inject_page_content, load_pdf, make_compressed_stream, obj_to_f32, parse_page_ranges,
    register_page_xobject, save_pdf, to_winansi_bytes,
};

#[derive(Debug, Deserialize)]
pub struct WatermarkOptions {
    /// "text" | "image"
    #[serde(default = "default_wm_kind")]
    pub kind: String,
    #[serde(default)]
    pub text: String,
    #[serde(default = "default_wm_size")]
    pub font_size: f32,
    #[serde(default = "default_font")]
    pub font: String,
    #[serde(default = "default_wm_color")]
    pub color: String,
    #[serde(default = "default_opacity")]
    pub opacity: f32,
    #[serde(default = "default_angle")]
    pub angle: f32,
    /// "center" | "diagonal" | "tile" | "top_left" | "top_right" | "bottom_left" | "bottom_right"
    #[serde(default = "default_wm_pos")]
    pub position: String,
    /// "over" | "under"
    #[serde(default = "default_layer")]
    pub layer: String,
    /// Image scale (0.05..=1.0 relative to page width)
    #[serde(default = "default_img_scale")]
    pub image_scale: f32,
    #[serde(default = "default_all")]
    pub page_range: String,
}

fn default_wm_kind() -> String { "text".into() }
fn default_wm_size() -> f32 { 48.0 }
fn default_font() -> String { "Helvetica-Bold".into() }
fn default_wm_color() -> String { "#64748b".into() }
fn default_opacity() -> f32 { 0.30 }
fn default_angle() -> f32 { 45.0 }
fn default_wm_pos() -> String { "center".into() }
fn default_layer() -> String { "over".into() }
fn default_img_scale() -> f32 { 0.4 }
fn default_all() -> String { "all".into() }

/// 17. Add Watermark (text or image)
pub fn add_watermark(
    bytes: &[u8],
    options: &WatermarkOptions,
    image_bytes: Option<&[u8]>,
) -> PdfResult<Vec<u8>> {
    let mut doc = load_pdf(bytes)?;
    let ordered = get_ordered_pages(&doc);
    let total = ordered.len() as u32;
    let targets: HashSet<u32> = parse_page_ranges(&options.page_range, total, true)?
        .into_iter()
        .collect();

    let opacity = options.opacity.clamp(0.05, 1.0);
    let prepend = options.layer.eq_ignore_ascii_case("under");

    // Pre-add image XObject once if image watermark
    let shared_img = if options.kind == "image" {
        let img_data = image_bytes.ok_or_else(|| {
            PdfError::InvalidInput("Image bytes required for image watermark".into())
        })?;
        Some(add_image_object(&mut doc, img_data)?)
    } else {
        None
    };

    for (num, pid) in ordered {
        if !targets.contains(&num) {
            continue;
        }
        let b = get_page_box(&doc, pid);
        let pw = (b[2] - b[0]).abs();
        let ph = (b[3] - b[1]).abs();

        let gs_name = ensure_page_extgstate(
            &mut doc,
            pid,
            "PMKGS_WM",
            dictionary! {
                "Type" => "ExtGState",
                "ca" => Object::Real(opacity as f64),
                "CA" => Object::Real(opacity as f64),
            },
        )?;

        let mut ops = String::new();
        ops.push_str(&format!("q\n/{gs_name} gs\n"));

        if let Some((img_id, iw, ih)) = shared_img {
            let xname = register_page_xobject(&mut doc, pid, "PMKWM", img_id)?;
            let target_w = (pw * options.image_scale.clamp(0.05, 1.0)).max(20.0);
            let aspect = (ih as f32) / (iw.max(1) as f32);
            let target_h = target_w * aspect;
            let rad = options.angle.to_radians();
            let (cos_a, sin_a) = (rad.cos(), rad.sin());

            let positions = compute_watermark_positions(b, pw, ph, target_w, target_h, &options.position);
            for (cx, cy) in positions {
                ops.push_str(&format!(
                    "q\n1 0 0 1 {cx:.3} {cy:.3} cm\n\
                     {cos_a:.5} {sin_a:.5} {:.5} {cos_a:.5} 0 0 cm\n\
                     {target_w:.3} 0 0 {target_h:.3} {:.3} {:.3} cm\n/{xname} Do\nQ\n",
                    -sin_a,
                    -target_w * 0.5,
                    -target_h * 0.5
                ));
            }
        } else {
            if options.text.trim().is_empty() {
                return Err(PdfError::InvalidInput("Watermark text cannot be empty".into()));
            }
            let font_name = ensure_page_font(&mut doc, pid, &options.font)?;
            let [r, g, bl] = hex_to_rgb(&options.color);
            let fsize = options.font_size.clamp(6.0, 200.0);
            let tw = estimate_text_width(&options.text, fsize);
            let th = fsize;
            let angle = if options.position == "diagonal" && options.angle.abs() < 0.01 {
                45.0
            } else {
                options.angle
            };
            let rad = angle.to_radians();
            let (cos_a, sin_a) = (rad.cos(), rad.sin());
            let escaped = escape_pdf_literal(&to_winansi_bytes(&options.text));

            let positions = compute_watermark_positions(b, pw, ph, tw, th, &options.position);
            ops.push_str(&format!("{r:.4} {g:.4} {bl:.4} rg\n"));
            for (cx, cy) in positions {
                // Center text around (cx, cy)
                let dx = -tw * 0.5;
                let dy = -th * 0.35;
                let tx = cx + dx * cos_a - dy * sin_a;
                let ty = cy + dx * sin_a + dy * cos_a;
                ops.push_str(&format!(
                    "BT\n/{font_name} {fsize:.2} Tf\n\
                     {cos_a:.5} {sin_a:.5} {:.5} {cos_a:.5} {tx:.3} {ty:.3} Tm\n\
                     ({escaped}) Tj\nET\n",
                    -sin_a
                ));
            }
        }

        ops.push_str("Q\n");
        inject_page_content(&mut doc, pid, ops.as_bytes(), prepend)?;
    }

    save_pdf(&mut doc)
}

fn compute_watermark_positions(
    b: [f32; 4],
    pw: f32,
    ph: f32,
    item_w: f32,
    item_h: f32,
    position: &str,
) -> Vec<(f32, f32)> {
    match position {
        "tile" => {
            let mut pts = Vec::new();
            let step_x = (item_w + 80.0).max(pw / 3.0);
            let step_y = (item_h + 110.0).max(ph / 4.0);
            let mut y = b[1] + step_y * 0.5;
            while y < b[3] {
                let mut x = b[0] + step_x * 0.5;
                while x < b[2] {
                    pts.push((x, y));
                    x += step_x;
                }
                y += step_y;
            }
            pts
        }
        "top_left" => vec![(b[0] + pw * 0.22, b[3] - ph * 0.16)],
        "top_right" => vec![(b[2] - pw * 0.22, b[3] - ph * 0.16)],
        "bottom_left" => vec![(b[0] + pw * 0.22, b[1] + ph * 0.16)],
        "bottom_right" => vec![(b[2] - pw * 0.22, b[1] + ph * 0.16)],
        _ => vec![(b[0] + pw * 0.5, b[1] + ph * 0.5)],
    }
}

#[derive(Debug, Deserialize)]
pub struct PageNumberOptions {
    /// Template supporting {page} and {total}, e.g. "Page {page} of {total}"
    #[serde(default = "default_pn_template")]
    pub template: String,
    #[serde(default = "default_one")]
    pub start_number: u32,
    /// "bottom_center" | "bottom_left" | "bottom_right" | "top_center" | "top_left" | "top_right"
    #[serde(default = "default_pn_pos")]
    pub position: String,
    #[serde(default = "default_pn_margin")]
    pub margin_x: f32,
    #[serde(default = "default_pn_margin")]
    pub margin_y: f32,
    #[serde(default = "default_std_font")]
    pub font: String,
    #[serde(default = "default_pn_size")]
    pub font_size: f32,
    #[serde(default = "default_dark_color")]
    pub color: String,
    #[serde(default = "default_all")]
    pub page_range: String,
    #[serde(default)]
    pub skip_first_page: bool,
}

fn default_pn_template() -> String { "Page {page} of {total}".into() }
fn default_one() -> u32 { 1 }
fn default_pn_pos() -> String { "bottom_center".into() }
fn default_pn_margin() -> f32 { 32.0 }
fn default_std_font() -> String { "Helvetica".into() }
fn default_pn_size() -> f32 { 10.5 }
fn default_dark_color() -> String { "#334155".into() }

/// 18. Page Numbers
pub fn add_page_numbers(bytes: &[u8], options: &PageNumberOptions) -> PdfResult<Vec<u8>> {
    let mut doc = load_pdf(bytes)?;
    let ordered = get_ordered_pages(&doc);
    let total = ordered.len() as u32;
    let targets: HashSet<u32> = parse_page_ranges(&options.page_range, total, true)?
        .into_iter()
        .collect();

    let [r, g, bl] = hex_to_rgb(&options.color);
    let fsize = options.font_size.clamp(6.0, 72.0);
    let mut seq = options.start_number;

    for (num, pid) in ordered {
        if !targets.contains(&num) {
            continue;
        }
        if options.skip_first_page && num == 1 {
            seq += 1;
            continue;
        }
        let label = options
            .template
            .replace("{page}", &seq.to_string())
            .replace("{total}", &(total + options.start_number.saturating_sub(1)).to_string());
        seq += 1;

        let font_name = ensure_page_font(&mut doc, pid, &options.font)?;
        let b = get_page_box(&doc, pid);
        let ops = build_positioned_text_op(
            &font_name,
            fsize,
            [r, g, bl],
            &label,
            b,
            &options.position,
            options.margin_x,
            options.margin_y,
        );
        inject_page_content(&mut doc, pid, ops.as_bytes(), false)?;
    }

    save_pdf(&mut doc)
}

#[derive(Debug, Deserialize)]
pub struct BatesOptions {
    #[serde(default = "default_bates_prefix")]
    pub prefix: String,
    #[serde(default)]
    pub suffix: String,
    #[serde(default = "default_one_u64")]
    pub start_number: u64,
    #[serde(default = "default_bates_digits")]
    pub digits: usize,
    #[serde(default = "default_one_u64")]
    pub increment: u64,
    #[serde(default = "default_bates_pos")]
    pub position: String,
    #[serde(default = "default_pn_margin")]
    pub margin_x: f32,
    #[serde(default = "default_bates_margin_y")]
    pub margin_y: f32,
    #[serde(default = "default_courier")]
    pub font: String,
    #[serde(default = "default_bates_size")]
    pub font_size: f32,
    #[serde(default = "default_bates_color")]
    pub color: String,
    #[serde(default)]
    pub sub_label: String,
    #[serde(default = "default_all")]
    pub page_range: String,
}

fn default_bates_prefix() -> String { "DOC-".into() }
fn default_bates_digits() -> usize { 6 }
fn default_one_u64() -> u64 { 1 }
fn default_bates_pos() -> String { "bottom_right".into() }
fn default_bates_margin_y() -> f32 { 24.0 }
fn default_courier() -> String { "Courier-Bold".into() }
fn default_bates_size() -> f32 { 10.0 }
fn default_bates_color() -> String { "#1e293b".into() }

/// 19. Bates Numbering
pub fn add_bates_numbering(bytes: &[u8], options: &BatesOptions) -> PdfResult<Vec<u8>> {
    let mut doc = load_pdf(bytes)?;
    let ordered = get_ordered_pages(&doc);
    let total = ordered.len() as u32;
    let targets: HashSet<u32> = parse_page_ranges(&options.page_range, total, true)?
        .into_iter()
        .collect();

    let digits = options.digits.clamp(1, 16);
    let step = options.increment.max(1);
    let [r, g, bl] = hex_to_rgb(&options.color);
    let fsize = options.font_size.clamp(6.0, 48.0);
    let mut counter = options.start_number;

    for (num, pid) in ordered {
        if !targets.contains(&num) {
            continue;
        }
        let code = format!(
            "{}{:0width$}{}",
            options.prefix,
            counter,
            options.suffix,
            width = digits
        );
        counter += step;

        let font_name = ensure_page_font(&mut doc, pid, &options.font)?;
        let b = get_page_box(&doc, pid);
        let mut ops = build_positioned_text_op(
            &font_name,
            fsize,
            [r, g, bl],
            &code,
            b,
            &options.position,
            options.margin_x,
            options.margin_y,
        );
        if !options.sub_label.trim().is_empty() {
            let sub_y = if options.position.starts_with("top") {
                options.margin_y + fsize + 3.0
            } else {
                (options.margin_y - fsize - 2.0).max(8.0)
            };
            ops.push_str(&build_positioned_text_op(
                &font_name,
                (fsize * 0.8).max(6.0),
                [r, g, bl],
                options.sub_label.trim(),
                b,
                &options.position,
                options.margin_x,
                sub_y,
            ));
        }
        inject_page_content(&mut doc, pid, ops.as_bytes(), false)?;
    }

    save_pdf(&mut doc)
}

#[derive(Debug, Default, Deserialize)]
pub struct HeaderFooterOptions {
    #[serde(default)]
    pub header_left: String,
    #[serde(default)]
    pub header_center: String,
    #[serde(default)]
    pub header_right: String,
    #[serde(default)]
    pub footer_left: String,
    #[serde(default)]
    pub footer_center: String,
    #[serde(default)]
    pub footer_right: String,
    #[serde(default = "default_std_font")]
    pub font: String,
    #[serde(default = "default_hf_size")]
    pub font_size: f32,
    #[serde(default = "default_dark_color")]
    pub color: String,
    #[serde(default = "default_pn_margin")]
    pub margin_x: f32,
    #[serde(default = "default_hf_margin_y")]
    pub margin_y: f32,
    #[serde(default)]
    pub draw_divider: bool,
    #[serde(default)]
    pub skip_first_page: bool,
    #[serde(default)]
    pub date_text: String,
    #[serde(default)]
    pub title_text: String,
    #[serde(default = "default_all")]
    pub page_range: String,
}

fn default_hf_size() -> f32 { 9.5 }
fn default_hf_margin_y() -> f32 { 28.0 }

/// 20. Headers & Footers
pub fn add_headers_footers(bytes: &[u8], options: &HeaderFooterOptions) -> PdfResult<Vec<u8>> {
    let mut doc = load_pdf(bytes)?;
    let ordered = get_ordered_pages(&doc);
    let total = ordered.len() as u32;
    let targets: HashSet<u32> = parse_page_ranges(&options.page_range, total, true)?
        .into_iter()
        .collect();

    let [r, g, bl] = hex_to_rgb(&options.color);
    let fsize = options.font_size.clamp(6.0, 36.0);
    let has_header = !options.header_left.is_empty()
        || !options.header_center.is_empty()
        || !options.header_right.is_empty();
    let has_footer = !options.footer_left.is_empty()
        || !options.footer_center.is_empty()
        || !options.footer_right.is_empty();

    for (num, pid) in ordered {
        if !targets.contains(&num) || (options.skip_first_page && num == 1) {
            continue;
        }
        let font_name = ensure_page_font(&mut doc, pid, &options.font)?;
        let b = get_page_box(&doc, pid);
        let expand = |tpl: &str| -> String {
            tpl.replace("{page}", &num.to_string())
                .replace("{total}", &total.to_string())
                .replace("{date}", &options.date_text)
                .replace("{title}", &options.title_text)
        };

        let mut ops = String::new();
        let zones = [
            (&options.header_left, "top_left"),
            (&options.header_center, "top_center"),
            (&options.header_right, "top_right"),
            (&options.footer_left, "bottom_left"),
            (&options.footer_center, "bottom_center"),
            (&options.footer_right, "bottom_right"),
        ];
        for (tpl, pos) in zones {
            if !tpl.trim().is_empty() {
                let text = expand(tpl);
                ops.push_str(&build_positioned_text_op(
                    &font_name,
                    fsize,
                    [r, g, bl],
                    &text,
                    b,
                    pos,
                    options.margin_x,
                    options.margin_y,
                ));
            }
        }

        if options.draw_divider {
            let x1 = b[0] + options.margin_x;
            let x2 = b[2] - options.margin_x;
            if has_header {
                let hy = b[3] - options.margin_y - fsize - 4.0;
                ops.push_str(&format!(
                    "q\n0.5 w 0.78 0.80 0.84 RG {x1:.2} {hy:.2} m {x2:.2} {hy:.2} l S\nQ\n"
                ));
            }
            if has_footer {
                let fy = b[1] + options.margin_y + fsize + 4.0;
                ops.push_str(&format!(
                    "q\n0.5 w 0.78 0.80 0.84 RG {x1:.2} {fy:.2} m {x2:.2} {fy:.2} l S\nQ\n"
                ));
            }
        }

        if !ops.is_empty() {
            inject_page_content(&mut doc, pid, ops.as_bytes(), false)?;
        }
    }

    save_pdf(&mut doc)
}

#[derive(Debug, Default, Serialize, Deserialize)]
pub struct PdfMetadata {
    #[serde(default)]
    pub title: String,
    #[serde(default)]
    pub author: String,
    #[serde(default)]
    pub subject: String,
    #[serde(default)]
    pub keywords: String,
    #[serde(default)]
    pub creator: String,
    #[serde(default)]
    pub producer: String,
    #[serde(default)]
    pub creation_date: String,
    #[serde(default)]
    pub mod_date: String,
    #[serde(default)]
    pub custom: BTreeMap<String, String>,
    #[serde(default)]
    pub strip_all: bool,
    #[serde(default)]
    pub strip_xmp: bool,
}

/// 22a. Read Metadata
pub fn get_metadata(bytes: &[u8]) -> PdfResult<PdfMetadata> {
    let doc = load_pdf(bytes)?;
    let mut meta = PdfMetadata::default();
    let info_dict = match doc.trailer.get(b"Info") {
        Ok(Object::Reference(id)) => doc.get_dictionary(*id).ok().cloned(),
        Ok(Object::Dictionary(d)) => Some(d.clone()),
        _ => None,
    };

    if let Some(dict) = info_dict {
        for (k, v) in dict.iter() {
            let key = String::from_utf8_lossy(k).to_string();
            let val = match v {
                Object::String(b, _) => decode_pdf_text_bytes(b),
                Object::Name(n) => String::from_utf8_lossy(n).to_string(),
                _ => continue,
            };
            match key.as_str() {
                "Title" => meta.title = val,
                "Author" => meta.author = val,
                "Subject" => meta.subject = val,
                "Keywords" => meta.keywords = val,
                "Creator" => meta.creator = val,
                "Producer" => meta.producer = val,
                "CreationDate" => meta.creation_date = val,
                "ModDate" => meta.mod_date = val,
                _ => {
                    meta.custom.insert(key, val);
                }
            }
        }
    }
    Ok(meta)
}

/// 22b. Edit Metadata
pub fn edit_metadata(bytes: &[u8], meta: &PdfMetadata) -> PdfResult<Vec<u8>> {
    let mut doc = load_pdf(bytes)?;

    if meta.strip_all || meta.strip_xmp {
        if let Ok(cat_id) = doc.trailer.get(b"Root").and_then(|o| o.as_reference()) {
            if let Ok(cat) = doc.get_dictionary_mut(cat_id) {
                cat.remove(b"Metadata");
            }
        }
    }

    if meta.strip_all {
        doc.trailer.remove(b"Info");
        doc.prune_objects();
        return save_pdf(&mut doc);
    }

    let mut info = Dictionary::new();
    let std_fields = [
        ("Title", &meta.title),
        ("Author", &meta.author),
        ("Subject", &meta.subject),
        ("Keywords", &meta.keywords),
        ("Creator", &meta.creator),
        ("Producer", &meta.producer),
        ("CreationDate", &meta.creation_date),
        ("ModDate", &meta.mod_date),
    ];
    for (k, v) in std_fields {
        if !v.is_empty() {
            info.set(k, Object::String(to_winansi_bytes(v), StringFormat::Literal));
        }
    }
    for (k, v) in &meta.custom {
        if !k.trim().is_empty() && !v.is_empty() {
            info.set(
                k.trim().as_bytes(),
                Object::String(to_winansi_bytes(v), StringFormat::Literal),
            );
        }
    }

    let info_id = doc.add_object(Object::Dictionary(info));
    doc.trailer.set("Info", Object::Reference(info_id));
    save_pdf(&mut doc)
}

#[derive(Debug, Deserialize)]
pub struct InvertOptions {
    /// "blend" (universal PDF /BM /Difference overlay) | "deep" (rewrites stream colors + inverts embedded image pixels)
    #[serde(default = "default_invert_mode")]
    pub mode: String,
    #[serde(default = "default_all")]
    pub page_range: String,
    /// Optional tint color for background in deep mode (default "#0f172a" or "#000000")
    #[serde(default = "default_invert_bg")]
    pub background_hex: String,
}

fn default_invert_mode() -> String { "blend".into() }
fn default_invert_bg() -> String { "#000000".into() }

/// 23. Invert PDF Colours (Dark mode / accessibility color inversion)
pub fn invert_pdf_colours(bytes: &[u8], options: &InvertOptions) -> PdfResult<Vec<u8>> {
    let mut doc = load_pdf(bytes)?;
    let ordered = get_ordered_pages(&doc);
    let total = ordered.len() as u32;
    let targets: HashSet<u32> = parse_page_ranges(&options.page_range, total, true)?
        .into_iter()
        .collect();

    if options.mode.eq_ignore_ascii_case("deep") {
        let [br, bg, bb] = hex_to_rgb(&options.background_hex);
        // Invert embedded images pixel-by-pixel
        let ids: Vec<ObjectId> = doc.objects.keys().copied().collect();
        for id in ids {
            if let Some(Object::Stream(stream)) = doc.objects.get_mut(&id) {
                if stream.dict.get(b"Subtype").and_then(|o| o.as_name()).ok() == Some(b"Image") {
                    invert_image_stream(stream);
                }
            }
        }
        // Rewrite color operators in target pages & place dark backdrop underneath
        for (num, pid) in ordered {
            if !targets.contains(&num) {
                continue;
            }
            let b = get_page_box(&doc, pid);
            let pw = (b[2] - b[0]).abs();
            let ph = (b[3] - b[1]).abs();

            let raw = get_page_content_bytes(&doc, pid);
            if let Ok(mut content) = Content::decode(&raw) {
                for op in &mut content.operations {
                    invert_color_operation(op);
                }
                if let Ok(encoded) = content.encode() {
                    // Add inverted backdrop + default white fill/stroke for text that relied on implicit black
                    let mut full = Vec::new();
                    let bg_ops = format!(
                        "q\n{br:.4} {bg:.4} {bb:.4} rg {:.3} {:.3} {pw:.3} {ph:.3} re f\nQ\n1 1 1 rg 1 1 1 RG\n",
                        b[0], b[1]
                    );
                    full.extend_from_slice(bg_ops.as_bytes());
                    full.extend_from_slice(&encoded);
                    let new_stream = make_compressed_stream(dictionary! {}, &full)?;
                    let new_id = doc.add_object(new_stream);
                    if let Ok(pdict) = doc.get_dictionary_mut(pid) {
                        pdict.set("Contents", Object::Reference(new_id));
                    }
                }
            }
        }
    } else {
        // Universal PDF Blend-Mode /Difference inversion:
        // 1. Place solid white backdrop underneath so transparent page background becomes pure black after Difference
        // 2. Place full-page white rect with /BM /Difference on top to invert every pixel (text, vectors, images)
        for (num, pid) in ordered {
            if !targets.contains(&num) {
                continue;
            }
            let b = get_page_box(&doc, pid);
            let pw = (b[2] - b[0]).abs();
            let ph = (b[3] - b[1]).abs();

            let gs_name = ensure_page_extgstate(
                &mut doc,
                pid,
                "PMKGS_InvDiff",
                dictionary! {
                    "Type" => "ExtGState",
                    "BM" => "Difference",
                    "ca" => Object::Real(1.0),
                    "CA" => Object::Real(1.0),
                },
            )?;

            let white_under = format!(
                "q\n1 1 1 rg {:.3} {:.3} {pw:.3} {ph:.3} re f\nQ\n",
                b[0], b[1]
            );
            let diff_over = format!(
                "q\n/{gs_name} gs\n1 1 1 rg {:.3} {:.3} {pw:.3} {ph:.3} re f\nQ\n",
                b[0], b[1]
            );
            inject_page_content(&mut doc, pid, white_under.as_bytes(), true)?;
            inject_page_content(&mut doc, pid, diff_over.as_bytes(), false)?;
        }
    }

    save_pdf(&mut doc)
}

fn invert_color_operation(op: &mut Operation) {
    match op.operator.as_str() {
        "g" | "G" if op.operands.len() == 1 => {
            if let Some(v) = obj_to_f32(&op.operands[0]) {
                op.operands[0] = Object::Real((1.0 - v).clamp(0.0, 1.0) as f64);
            }
        }
        "rg" | "RG" if op.operands.len() == 3 => {
            for o in &mut op.operands {
                if let Some(v) = obj_to_f32(o) {
                    *o = Object::Real((1.0 - v).clamp(0.0, 1.0) as f64);
                }
            }
        }
        "k" | "K" if op.operands.len() == 4 => {
            for o in &mut op.operands {
                if let Some(v) = obj_to_f32(o) {
                    *o = Object::Real((1.0 - v).clamp(0.0, 1.0) as f64);
                }
            }
        }
        _ => {}
    }
}

fn invert_image_stream(stream: &mut Stream) {
    let filter = get_primary_filter(&stream.dict);
    if filter.as_deref() == Some("DCTDecode") {
        if let Ok(mut img) = image::load_from_memory(&stream.content) {
            img.invert();
            let rgb = img.to_rgb8();
            let mut buf = Cursor::new(Vec::new());
            let mut enc = JpegEncoder::new_with_quality(&mut buf, 85);
            if enc
                .encode(rgb.as_raw(), rgb.width(), rgb.height(), image::ExtendedColorType::Rgb8)
                .is_ok()
            {
                stream.content = buf.into_inner();
                stream
                    .dict
                    .set("Length", Object::Integer(stream.content.len() as i64));
            }
        }
    } else if filter.as_deref() == Some("FlateDecode") || filter.is_none() {
        let cs = stream.dict.get(b"ColorSpace").and_then(|o| o.as_name()).ok();
        if matches!(cs, Some(b"DeviceRGB") | Some(b"DeviceGray")) {
            if let Ok(mut raw) = stream.decompressed_content() {
                for b in &mut raw {
                    *b = 255u8.saturating_sub(*b);
                }
                if let Ok(new_s) = make_compressed_stream(stream.dict.clone(), &raw) {
                    *stream = new_s;
                }
            }
        }
    }
}

pub(crate) fn build_positioned_text_op(
    font_name: &str,
    font_size: f32,
    rgb: [f32; 3],
    text: &str,
    page_box: [f32; 4],
    position: &str,
    margin_x: f32,
    margin_y: f32,
) -> String {
    let tw = estimate_text_width(text, font_size);
    let pw = (page_box[2] - page_box[0]).abs();

    let x = if position.ends_with("left") {
        page_box[0] + margin_x
    } else if position.ends_with("right") {
        (page_box[2] - margin_x - tw).max(page_box[0] + 4.0)
    } else {
        page_box[0] + (pw - tw) * 0.5
    };

    let y = if position.starts_with("top") {
        page_box[3] - margin_y - font_size
    } else {
        page_box[1] + margin_y
    };

    let escaped = escape_pdf_literal(&to_winansi_bytes(text));
    format!(
        "q\n{:.4} {:.4} {:.4} rg\nBT\n/{font_name} {font_size:.2} Tf\n1 0 0 1 {x:.3} {y:.3} Tm\n({escaped}) Tj\nET\nQ\n",
        rgb[0], rgb[1], rgb[2]
    )
}

pub(crate) fn escape_pdf_literal(bytes: &[u8]) -> String {
    let mut out = String::with_capacity(bytes.len() + 8);
    for &b in bytes {
        match b {
            b'(' => out.push_str("\\("),
            b')' => out.push_str("\\)"),
            b'\\' => out.push_str("\\\\"),
            0x20..=0x7E => out.push(b as char),
            _ => out.push_str(&format!("\\{b:03o}")),
        }
    }
    out
}
