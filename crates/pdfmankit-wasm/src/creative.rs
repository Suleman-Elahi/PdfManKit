use std::collections::HashSet;
use std::f32::consts::PI;

use image::{ImageEncoder, Rgba, RgbaImage};
use lopdf::{dictionary, Object};
use serde::Deserialize;

use crate::annotate::escape_pdf_literal;
use crate::error::{PdfError, PdfResult};
use crate::utils::{
    add_image_object, ensure_page_font, extract_page_text, finalize_pages_tree, get_ordered_pages,
    hex_to_rgb, inject_page_content, load_pdf, make_compressed_stream, new_empty_document,
    paper_dimensions, parse_page_ranges, register_page_xobject, save_pdf, to_winansi_bytes,
};

// ============================================================================
// Deterministic lightweight PRNG (Xorshift64)
// ============================================================================
struct Rng(u64);
impl Rng {
    fn new(seed: u64) -> Self {
        Self(if seed == 0 { 0x9E37_79B9_7F4A_7C15 } else { seed })
    }
    fn next_u64(&mut self) -> u64 {
        let mut x = self.0;
        x ^= x << 13;
        x ^= x >> 7;
        x ^= x << 17;
        self.0 = x;
        x
    }
    fn next_f32(&mut self) -> f32 {
        ((self.next_u64() >> 40) as f32) / ((1u32 << 24) as f32)
    }
    fn signed(&mut self) -> f32 {
        self.next_f32() * 2.0 - 1.0
    }
}

// ============================================================================
// 24 & 25. Procedural Vector Handwriting Engine (Text / PDF -> Handwriting PDF)
// ============================================================================

#[derive(Debug, Deserialize)]
pub struct HandwritingOptions {
    /// "casual_cursive" | "neat_print" | "architect"
    #[serde(default = "default_hw_style")]
    pub style: String,
    /// "ruled" | "grid" | "dotted" | "cream" | "plain"
    #[serde(default = "default_paper_style")]
    pub paper_style: String,
    /// "a4" | "letter"
    #[serde(default = "default_hw_page")]
    pub page_size: String,
    #[serde(default = "default_ink_color")]
    pub ink_color: String,
    #[serde(default = "default_hw_font_size")]
    pub font_size: f32,
    #[serde(default = "default_line_spacing")]
    pub line_spacing: f32,
    #[serde(default = "default_stroke_w")]
    pub pen_width: f32,
    /// 0.0 (robotic) .. 1.0 (organic human wobble)
    #[serde(default = "default_wobble")]
    pub human_variance: f32,
    #[serde(default = "default_seed")]
    pub seed: u64,
    #[serde(default)]
    pub show_margin_line: bool,
    #[serde(default)]
    pub show_page_numbers: bool,
}

fn default_hw_style() -> String { "casual_cursive".into() }
fn default_paper_style() -> String { "ruled".into() }
fn default_hw_page() -> String { "a4".into() }
fn default_ink_color() -> String { "#1d4ed8".into() }
fn default_hw_font_size() -> f32 { 15.0 }
fn default_line_spacing() -> f32 { 26.0 }
fn default_stroke_w() -> f32 { 1.15 }
fn default_wobble() -> f32 { 0.55 }
fn default_seed() -> u64 { 42 }

/// 25. Text to Handwriting PDF
pub fn text_to_handwriting(text: &str, options: &HandwritingOptions) -> PdfResult<Vec<u8>> {
    if text.trim().is_empty() {
        return Err(PdfError::InvalidInput("Input text cannot be empty".into()));
    }
    render_handwritten_pages(&[text.to_string()], options)
}

/// 24. PDF to Handwriting PDF (extracts text from every page of input PDF and re-renders as handwriting)
pub fn pdf_to_handwriting(bytes: &[u8], options: &HandwritingOptions) -> PdfResult<Vec<u8>> {
    let src = load_pdf(bytes)?;
    let ordered = get_ordered_pages(&src);
    if ordered.is_empty() {
        return Err(PdfError::InvalidPdf("PDF has 0 pages".into()));
    }
    let mut page_texts = Vec::with_capacity(ordered.len());
    for (pnum, _) in ordered {
        let extracted = extract_page_text(&src, pnum);
        if extracted.trim().is_empty() {
            page_texts.push(format!("[Page {pnum} - no extractable text]"));
        } else {
            page_texts.push(extracted);
        }
    }
    render_handwritten_pages(&page_texts, options)
}

fn render_handwritten_pages(sections: &[String], options: &HandwritingOptions) -> PdfResult<Vec<u8>> {
    let (pw, ph) = paper_dimensions(&options.page_size).unwrap_or((595.28, 841.89));
    let fsize = options.font_size.clamp(9.0, 32.0);
    let line_h = options.line_spacing.max(fsize * 1.45);
    let margin_left = if options.paper_style == "ruled" || options.show_margin_line {
        76.0
    } else {
        52.0
    };
    let margin_right = 46.0;
    let margin_top = 64.0;
    let margin_bottom = 52.0;
    let usable_w = (pw - margin_left - margin_right).max(120.0);
    let max_lines = (((ph - margin_top - margin_bottom) / line_h).floor() as usize).max(1);

    let (base_slant, scale_x) = match options.style.as_str() {
        "neat_print" => (0.06f32, 0.96f32),
        "architect" => (0.04f32, 1.04f32),
        _ => (0.22f32, 0.94f32), // casual_cursive
    };
    let uppercase_style = options.style == "architect";

    // Word-wrap each section into lines, paginating cleanly
    let avg_char_w = fsize * 0.56 * scale_x;
    let max_chars = ((usable_w / avg_char_w).floor() as usize).max(12);

    let mut pages_lines: Vec<Vec<String>> = Vec::new();
    for section in sections {
        let wrapped = wrap_text_lines(section, max_chars);
        for chunk in wrapped.chunks(max_lines) {
            pages_lines.push(chunk.to_vec());
        }
    }
    if pages_lines.is_empty() {
        pages_lines.push(vec![String::new()]);
    }

    let [ir, ig, ib] = hex_to_rgb(&options.ink_color);
    let pen_w = options.pen_width.clamp(0.4, 4.0);
    let variance = options.human_variance.clamp(0.0, 1.0);
    let mut rng = Rng::new(options.seed);

    let (mut doc, _catalog, pages_id) = new_empty_document();
    let mut page_ids = Vec::with_capacity(pages_lines.len());

    for (page_idx, lines) in pages_lines.iter().enumerate() {
        let mut ops = String::with_capacity(8192);
        draw_paper_background(
            &mut ops,
            pw,
            ph,
            &options.paper_style,
            line_h,
            margin_top,
            margin_bottom,
            margin_left,
            options.show_margin_line,
        );

        // Ink stroke settings: round caps & joins for authentic pen feel
        ops.push_str(&format!(
            "q\n1 J 1 j {ir:.4} {ig:.4} {ib:.4} RG\n"
        ));

        for (line_idx, line) in lines.iter().enumerate() {
            let base_y = ph - margin_top - (line_idx as f32 + 1.0) * line_h + line_h * 0.22;
            let mut cursor_x = margin_left + rng.signed() * 2.2 * variance;
            let line_drift = rng.signed() * 1.4 * variance;

            for raw_ch in line.chars() {
                let ch = if uppercase_style {
                    raw_ch.to_ascii_uppercase()
                } else {
                    raw_ch
                };

                if ch == ' ' {
                    cursor_x += fsize * (0.44 + rng.signed() * 0.08 * variance);
                    continue;
                }

                let (strokes, adv) = glyph_strokes(ch);
                let char_slant = base_slant + rng.signed() * 0.07 * variance;
                let char_y_jit = line_drift + rng.signed() * 1.15 * variance;
                let char_scale = fsize * (1.0 + rng.signed() * 0.05 * variance);
                let stroke_w = pen_w * (1.0 + rng.signed() * 0.14 * variance);

                if !strokes.is_empty() {
                    ops.push_str(&format!("{stroke_w:.2} w\n"));
                    for stroke in strokes {
                        if stroke.len() < 2 {
                            continue;
                        }
                        let pts: Vec<(f32, f32)> = stroke
                            .iter()
                            .map(|&(gx, gy)| {
                                let jx = rng.signed() * 0.035 * variance;
                                let jy = rng.signed() * 0.035 * variance;
                                let lx = (gx + jx) * char_scale * scale_x + (gy + jy) * char_scale * char_slant;
                                let ly = (gy + jy) * char_scale;
                                (cursor_x + lx, base_y + char_y_jit + ly)
                            })
                            .collect();

                        emit_smooth_handwriting_path(&mut ops, &pts);
                    }
                }

                cursor_x += char_scale * adv * scale_x + rng.signed() * 0.6 * variance;
                if cursor_x > pw - margin_right {
                    break;
                }
            }
        }

        ops.push_str("Q\n");

        if options.show_page_numbers {
            let p_str = format!("{}", page_idx + 1);
            let mut cx = pw * 0.5 - 6.0;
            let cy = 24.0;
            ops.push_str(&format!("q\n1 J 1 j {:.2} w {ir:.4} {ig:.4} {ib:.4} RG\n", pen_w * 0.85));
            for ch in p_str.chars() {
                let (strokes, adv) = glyph_strokes(ch);
                for stroke in strokes {
                    let pts: Vec<(f32, f32)> = stroke
                        .iter()
                        .map(|&(gx, gy)| (cx + gx * 11.0, cy + gy * 11.0))
                        .collect();
                    emit_smooth_handwriting_path(&mut ops, &pts);
                }
                cx += adv * 11.0;
            }
            ops.push_str("Q\n");
        }

        let content_stream = make_compressed_stream(dictionary! {}, ops.as_bytes())?;
        let content_id = doc.add_object(content_stream);
        let page_id = doc.add_object(dictionary! {
            "Type" => "Page",
            "Parent" => Object::Reference(pages_id),
            "MediaBox" => vec![
                Object::Real(0.0),
                Object::Real(0.0),
                Object::Real(pw as f64),
                Object::Real(ph as f64),
            ],
            "Resources" => dictionary! {},
            "Contents" => Object::Reference(content_id),
        });
        page_ids.push(page_id);
    }

    finalize_pages_tree(&mut doc, pages_id, &page_ids)?;
    save_pdf(&mut doc)
}

fn draw_paper_background(
    ops: &mut String,
    pw: f32,
    ph: f32,
    style: &str,
    line_h: f32,
    margin_top: f32,
    margin_bottom: f32,
    margin_left: f32,
    show_margin_line: bool,
) {
    ops.push_str("q\n");
    match style {
        "cream" => {
            ops.push_str(&format!("0.985 0.968 0.922 rg 0 0 {pw:.2} {ph:.2} re f\n"));
        }
        "ruled" => {
            ops.push_str(&format!("0.992 0.994 0.988 rg 0 0 {pw:.2} {ph:.2} re f\n"));
            // Horizontal notebook rules
            ops.push_str("0.55 w 0.76 0.85 0.95 RG\n");
            let mut y = ph - margin_top - line_h;
            while y >= margin_bottom - 4.0 {
                ops.push_str(&format!("0 {y:.2} m {pw:.2} {y:.2} l S\n"));
                y -= line_h;
            }
            // Classic red/pink left margin rule
            let mx = (margin_left - 12.0).max(28.0);
            ops.push_str(&format!("0.85 w 0.91 0.56 0.60 RG {mx:.2} 0 m {mx:.2} {ph:.2} l S\n"));
            // Subtle binder holes
            ops.push_str("0.88 0.90 0.92 rg\n");
            for hy in [ph * 0.16, ph * 0.5, ph * 0.84] {
                draw_circle_fill(ops, 22.0, hy, 8.5);
            }
        }
        "grid" => {
            ops.push_str(&format!("0.99 0.995 1.0 rg 0 0 {pw:.2} {ph:.2} re f\n"));
            ops.push_str("0.4 w 0.82 0.88 0.94 RG\n");
            let step = (line_h * 0.75).clamp(14.0, 24.0);
            let mut x = step;
            while x < pw {
                ops.push_str(&format!("{x:.2} 0 m {x:.2} {ph:.2} l S\n"));
                x += step;
            }
            let mut y = step;
            while y < ph {
                ops.push_str(&format!("0 {y:.2} m {pw:.2} {y:.2} l S\n"));
                y += step;
            }
        }
        "dotted" => {
            ops.push_str(&format!("0.996 0.994 0.986 rg 0 0 {pw:.2} {ph:.2} re f\n"));
            ops.push_str("0.74 0.76 0.80 rg\n");
            let step = (line_h * 0.8).clamp(15.0, 24.0);
            let mut y = margin_bottom;
            while y <= ph - margin_top + 10.0 {
                let mut x = 36.0;
                while x <= pw - 36.0 {
                    ops.push_str(&format!("{:.2} {:.2} 1.4 1.4 re f\n", x - 0.7, y - 0.7));
                    x += step;
                }
                y += step;
            }
        }
        _ => {
            ops.push_str(&format!("1 1 1 rg 0 0 {pw:.2} {ph:.2} re f\n"));
        }
    }
    if show_margin_line && style != "ruled" {
        let mx = (margin_left - 12.0).max(28.0);
        ops.push_str(&format!("0.75 w 0.90 0.58 0.62 RG {mx:.2} 0 m {mx:.2} {ph:.2} l S\n"));
    }
    ops.push_str("Q\n");
}

fn draw_circle_fill(ops: &mut String, cx: f32, cy: f32, r: f32) {
    let k = r * 0.55228;
    ops.push_str(&format!(
        "{:.2} {:.2} m \
         {:.2} {:.2} {:.2} {:.2} {:.2} {:.2} c \
         {:.2} {:.2} {:.2} {:.2} {:.2} {:.2} c \
         {:.2} {:.2} {:.2} {:.2} {:.2} {:.2} c \
         {:.2} {:.2} {:.2} {:.2} {:.2} {:.2} c f\n",
        cx + r, cy,
        cx + r, cy + k, cx + k, cy + r, cx, cy + r,
        cx - k, cy + r, cx - r, cy + k, cx - r, cy,
        cx - r, cy - k, cx - k, cy - r, cx, cy - r,
        cx + k, cy - r, cx + r, cy - k, cx + r, cy,
    ));
}

/// Emits smooth Catmull-Rom -> cubic Bézier PDF path operators for a stroke polyline.
fn emit_smooth_handwriting_path(ops: &mut String, pts: &[(f32, f32)]) {
    if pts.len() < 2 {
        return;
    }
    ops.push_str(&format!("{:.2} {:.2} m\n", pts[0].0, pts[0].1));
    if pts.len() == 2 {
        ops.push_str(&format!("{:.2} {:.2} l S\n", pts[1].0, pts[1].1));
        return;
    }
    for i in 0..pts.len() - 1 {
        let p0 = if i == 0 { pts[0] } else { pts[i - 1] };
        let p1 = pts[i];
        let p2 = pts[i + 1];
        let p3 = if i + 2 < pts.len() { pts[i + 2] } else { p2 };
        let c1x = p1.0 + (p2.0 - p0.0) / 6.0;
        let c1y = p1.1 + (p2.1 - p0.1) / 6.0;
        let c2x = p2.0 - (p3.0 - p1.0) / 6.0;
        let c2y = p2.1 - (p3.1 - p1.1) / 6.0;
        ops.push_str(&format!(
            "{c1x:.2} {c1y:.2} {c2x:.2} {c2y:.2} {:.2} {:.2} c\n",
            p2.0, p2.1
        ));
    }
    ops.push_str("S\n");
}

fn wrap_text_lines(text: &str, max_chars: usize) -> Vec<String> {
    let mut out = Vec::new();
    for raw_line in text.lines() {
        let trimmed = raw_line.trim_end();
        if trimmed.is_empty() {
            out.push(String::new());
            continue;
        }
        let mut current = String::new();
        for word in trimmed.split_whitespace() {
            if current.is_empty() {
                if word.len() <= max_chars {
                    current.push_str(word);
                } else {
                    // Break long tokens cleanly
                    let mut chars = word.chars();
                    loop {
                        let chunk: String = chars.by_ref().take(max_chars).collect();
                        if chunk.is_empty() {
                            break;
                        }
                        if chunk.len() == max_chars {
                            out.push(chunk);
                        } else {
                            current = chunk;
                        }
                    }
                }
            } else if current.len() + 1 + word.len() <= max_chars {
                current.push(' ');
                current.push_str(word);
            } else {
                out.push(current);
                current = word.to_string();
            }
        }
        if !current.is_empty() {
            out.push(current);
        }
    }
    out
}

/// Built-from-scratch vector stroke glyph definitions in normalized (x in [0..0.7], y in [-0.25..1.0]) space.
/// Returns `(strokes, horizontal_advance)`.
fn glyph_strokes(ch: char) -> (&'static [&'static [(f32, f32)]], f32) {
    match ch {
        // Uppercase A-Z
        'A' => (&[&[(0.04, 0.0), (0.30, 0.96), (0.56, 0.0)], &[(0.14, 0.34), (0.46, 0.36)]], 0.64),
        'B' => (&[&[(0.08, 0.0), (0.08, 0.95)], &[(0.08, 0.95), (0.42, 0.93), (0.50, 0.74), (0.38, 0.52), (0.09, 0.50), (0.45, 0.45), (0.54, 0.22), (0.42, 0.02), (0.08, 0.0)]], 0.62),
        'C' => (&[&[(0.52, 0.82), (0.36, 0.96), (0.14, 0.80), (0.06, 0.48), (0.14, 0.14), (0.36, 0.0), (0.54, 0.14)]], 0.60),
        'D' => (&[&[(0.08, 0.0), (0.08, 0.95)], &[(0.08, 0.95), (0.38, 0.90), (0.54, 0.66), (0.54, 0.28), (0.38, 0.04), (0.08, 0.0)]], 0.62),
        'E' => (&[&[(0.48, 0.94), (0.08, 0.94), (0.08, 0.02), (0.50, 0.02)], &[(0.08, 0.50), (0.42, 0.50)]], 0.58),
        'F' => (&[&[(0.48, 0.94), (0.08, 0.94), (0.08, 0.0)], &[(0.08, 0.52), (0.40, 0.52)]], 0.54),
        'G' => (&[&[(0.52, 0.82), (0.34, 0.96), (0.12, 0.78), (0.06, 0.44), (0.14, 0.12), (0.36, 0.0), (0.54, 0.16), (0.54, 0.44), (0.34, 0.44)]], 0.64),
        'H' => (&[&[(0.08, 0.95), (0.08, 0.0)], &[(0.52, 0.95), (0.52, 0.0)], &[(0.08, 0.50), (0.52, 0.50)]], 0.64),
        'I' => (&[&[(0.12, 0.94), (0.36, 0.94)], &[(0.24, 0.94), (0.24, 0.02)], &[(0.12, 0.02), (0.36, 0.02)]], 0.44),
        'J' => (&[&[(0.44, 0.94), (0.42, 0.22), (0.32, 0.02), (0.14, 0.04), (0.06, 0.20)], &[(0.26, 0.94), (0.54, 0.94)]], 0.56),
        'K' => (&[&[(0.08, 0.95), (0.08, 0.0)], &[(0.52, 0.94), (0.10, 0.46), (0.54, 0.0)]], 0.60),
        'L' => (&[&[(0.08, 0.95), (0.08, 0.02), (0.50, 0.02)]], 0.54),
        'M' => (&[&[(0.06, 0.0), (0.08, 0.95), (0.34, 0.36), (0.60, 0.95), (0.62, 0.0)]], 0.72),
        'N' => (&[&[(0.08, 0.0), (0.08, 0.95), (0.52, 0.02), (0.52, 0.95)]], 0.64),
        'O' => (&[&[(0.30, 0.96), (0.10, 0.78), (0.06, 0.46), (0.12, 0.14), (0.30, 0.0), (0.50, 0.14), (0.56, 0.48), (0.48, 0.80), (0.30, 0.96)]], 0.64),
        'P' => (&[&[(0.08, 0.0), (0.08, 0.95), (0.40, 0.94), (0.52, 0.74), (0.42, 0.52), (0.08, 0.48)]], 0.58),
        'Q' => (&[&[(0.30, 0.96), (0.10, 0.78), (0.06, 0.46), (0.12, 0.14), (0.30, 0.0), (0.50, 0.14), (0.56, 0.48), (0.48, 0.80), (0.30, 0.96)], &[(0.36, 0.22), (0.58, -0.06)]], 0.66),
        'R' => (&[&[(0.08, 0.0), (0.08, 0.95), (0.40, 0.94), (0.52, 0.74), (0.40, 0.52), (0.08, 0.50)], &[(0.28, 0.50), (0.54, 0.0)]], 0.62),
        'S' => (&[&[(0.48, 0.84), (0.32, 0.96), (0.12, 0.86), (0.10, 0.66), (0.30, 0.50), (0.50, 0.34), (0.48, 0.10), (0.28, 0.0), (0.08, 0.12)]], 0.58),
        'T' => (&[&[(0.04, 0.94), (0.56, 0.94)], &[(0.30, 0.94), (0.30, 0.0)]], 0.60),
        'U' => (&[&[(0.08, 0.94), (0.08, 0.24), (0.18, 0.04), (0.38, 0.04), (0.50, 0.24), (0.50, 0.94)]], 0.62),
        'V' => (&[&[(0.06, 0.94), (0.30, 0.0), (0.54, 0.94)]], 0.62),
        'W' => (&[&[(0.04, 0.94), (0.18, 0.02), (0.34, 0.60), (0.50, 0.02), (0.64, 0.94)]], 0.72),
        'X' => (&[&[(0.06, 0.94), (0.52, 0.0)], &[(0.52, 0.94), (0.06, 0.0)]], 0.60),
        'Y' => (&[&[(0.06, 0.94), (0.30, 0.48), (0.54, 0.94)], &[(0.30, 0.48), (0.30, 0.0)]], 0.60),
        'Z' => (&[&[(0.08, 0.94), (0.52, 0.94), (0.08, 0.02), (0.54, 0.02)]], 0.60),

        // Lowercase a-z
        'a' => (&[&[(0.42, 0.48), (0.26, 0.56), (0.10, 0.42), (0.06, 0.20), (0.16, 0.02), (0.34, 0.06), (0.44, 0.28), (0.44, 0.54), (0.44, 0.04), (0.50, 0.0)]], 0.54),
        'b' => (&[&[(0.08, 0.96), (0.08, 0.02)], &[(0.08, 0.36), (0.26, 0.54), (0.44, 0.42), (0.46, 0.16), (0.30, 0.02), (0.08, 0.08)]], 0.54),
        'c' => (&[&[(0.44, 0.46), (0.28, 0.56), (0.10, 0.42), (0.08, 0.18), (0.22, 0.02), (0.46, 0.10)]], 0.50),
        'd' => (&[&[(0.44, 0.42), (0.26, 0.56), (0.08, 0.40), (0.08, 0.14), (0.24, 0.02), (0.44, 0.18)], &[(0.44, 0.96), (0.44, 0.02), (0.50, 0.0)]], 0.56),
        'e' => (&[&[(0.08, 0.28), (0.44, 0.30), (0.42, 0.48), (0.26, 0.56), (0.08, 0.42), (0.08, 0.16), (0.24, 0.02), (0.46, 0.08)]], 0.52),
        'f' => (&[&[(0.40, 0.88), (0.28, 0.96), (0.18, 0.84), (0.18, 0.0)], &[(0.06, 0.54), (0.36, 0.54)]], 0.40),
        'g' => (&[&[(0.44, 0.46), (0.26, 0.56), (0.10, 0.42), (0.10, 0.16), (0.26, 0.04), (0.44, 0.20), (0.44, 0.54), (0.44, -0.14), (0.32, -0.26), (0.12, -0.22)]], 0.54),
        'h' => (&[&[(0.08, 0.96), (0.08, 0.0)], &[(0.08, 0.34), (0.24, 0.54), (0.40, 0.46), (0.44, 0.24), (0.44, 0.0)]], 0.54),
        'i' => (&[&[(0.16, 0.54), (0.16, 0.02), (0.22, 0.0)], &[(0.16, 0.76), (0.18, 0.79)]], 0.30),
        'j' => (&[&[(0.26, 0.54), (0.26, -0.14), (0.16, -0.26), (0.04, -0.20)], &[(0.26, 0.76), (0.28, 0.79)]], 0.36),
        'k' => (&[&[(0.08, 0.96), (0.08, 0.0)], &[(0.42, 0.54), (0.10, 0.26), (0.44, 0.0)]], 0.50),
        'l' => (&[&[(0.16, 0.96), (0.16, 0.04), (0.24, 0.0)]], 0.30),
        'm' => (&[&[(0.06, 0.54), (0.06, 0.0)], &[(0.06, 0.38), (0.18, 0.54), (0.30, 0.42), (0.30, 0.0)], &[(0.30, 0.38), (0.44, 0.54), (0.56, 0.42), (0.56, 0.0)]], 0.66),
        'n' => (&[&[(0.08, 0.54), (0.08, 0.0)], &[(0.08, 0.36), (0.24, 0.54), (0.42, 0.44), (0.44, 0.0)]], 0.54),
        'o' => (&[&[(0.26, 0.56), (0.10, 0.44), (0.08, 0.20), (0.22, 0.02), (0.40, 0.12), (0.46, 0.36), (0.34, 0.54), (0.24, 0.56)]], 0.54),
        'p' => (&[&[(0.08, 0.54), (0.08, -0.26)], &[(0.08, 0.38), (0.26, 0.54), (0.44, 0.42), (0.44, 0.14), (0.26, 0.02), (0.08, 0.10)]], 0.54),
        'q' => (&[&[(0.44, 0.44), (0.26, 0.56), (0.08, 0.40), (0.10, 0.14), (0.28, 0.02), (0.44, 0.18)], &[(0.44, 0.54), (0.44, -0.26), (0.54, -0.18)]], 0.56),
        'r' => (&[&[(0.08, 0.54), (0.08, 0.0)], &[(0.08, 0.34), (0.22, 0.54), (0.38, 0.50)]], 0.42),
        's' => (&[&[(0.40, 0.48), (0.26, 0.56), (0.10, 0.48), (0.12, 0.34), (0.36, 0.24), (0.40, 0.10), (0.24, 0.02), (0.08, 0.08)]], 0.48),
        't' => (&[&[(0.20, 0.84), (0.20, 0.08), (0.30, 0.0), (0.40, 0.04)], &[(0.06, 0.54), (0.38, 0.54)]], 0.42),
        'u' => (&[&[(0.08, 0.54), (0.08, 0.14), (0.20, 0.02), (0.38, 0.10), (0.44, 0.34), (0.44, 0.54), (0.44, 0.02), (0.50, 0.0)]], 0.54),
        'v' => (&[&[(0.06, 0.54), (0.24, 0.02), (0.44, 0.54)]], 0.50),
        'w' => (&[&[(0.04, 0.54), (0.16, 0.02), (0.30, 0.40), (0.44, 0.02), (0.58, 0.54)]], 0.64),
        'x' => (&[&[(0.08, 0.54), (0.44, 0.02)], &[(0.44, 0.54), (0.08, 0.02)]], 0.50),
        'y' => (&[&[(0.08, 0.54), (0.24, 0.06)], &[(0.46, 0.54), (0.18, -0.22), (0.08, -0.26)]], 0.52),
        'z' => (&[&[(0.08, 0.54), (0.44, 0.54), (0.08, 0.02), (0.46, 0.02)]], 0.50),

        // Digits 0-9
        '0' => (&[&[(0.28, 0.92), (0.10, 0.72), (0.08, 0.36), (0.16, 0.06), (0.32, 0.02), (0.46, 0.20), (0.48, 0.58), (0.40, 0.86), (0.28, 0.92)]], 0.56),
        '1' => (&[&[(0.14, 0.74), (0.28, 0.92), (0.28, 0.02)], &[(0.14, 0.02), (0.42, 0.02)]], 0.48),
        '2' => (&[&[(0.08, 0.76), (0.24, 0.92), (0.44, 0.84), (0.46, 0.62), (0.26, 0.36), (0.08, 0.02), (0.50, 0.02)]], 0.56),
        '3' => (&[&[(0.10, 0.80), (0.28, 0.92), (0.46, 0.80), (0.42, 0.56), (0.22, 0.48), (0.44, 0.40), (0.48, 0.16), (0.30, 0.02), (0.10, 0.10)]], 0.56),
        '4' => (&[&[(0.38, 0.02), (0.38, 0.92), (0.06, 0.32), (0.52, 0.32)]], 0.56),
        '5' => (&[&[(0.46, 0.92), (0.12, 0.92), (0.10, 0.52), (0.34, 0.56), (0.48, 0.38), (0.44, 0.12), (0.26, 0.02), (0.08, 0.10)]], 0.56),
        '6' => (&[&[(0.42, 0.86), (0.24, 0.92), (0.10, 0.68), (0.08, 0.24), (0.24, 0.02), (0.44, 0.12), (0.46, 0.38), (0.28, 0.50), (0.10, 0.38)]], 0.56),
        '7' => (&[&[(0.08, 0.92), (0.50, 0.92), (0.22, 0.02)]], 0.54),
        '8' => (&[&[(0.28, 0.50), (0.12, 0.68), (0.20, 0.90), (0.38, 0.90), (0.46, 0.70), (0.28, 0.50), (0.08, 0.30), (0.14, 0.06), (0.34, 0.02), (0.48, 0.20), (0.42, 0.40), (0.28, 0.50)]], 0.56),
        '9' => (&[&[(0.44, 0.62), (0.30, 0.48), (0.12, 0.58), (0.12, 0.82), (0.28, 0.92), (0.44, 0.80), (0.44, 0.30), (0.34, 0.06), (0.14, 0.02)]], 0.56),

        // Punctuation & symbols
        '.' => (&[&[(0.12, 0.05), (0.16, 0.02), (0.12, 0.0)]], 0.28),
        ',' => (&[&[(0.16, 0.08), (0.14, -0.08), (0.08, -0.14)]], 0.28),
        '!' => (&[&[(0.16, 0.94), (0.16, 0.24)], &[(0.16, 0.06), (0.18, 0.02)]], 0.32),
        '?' => (&[&[(0.10, 0.78), (0.26, 0.94), (0.44, 0.82), (0.42, 0.60), (0.24, 0.42), (0.24, 0.24)], &[(0.24, 0.06), (0.26, 0.02)]], 0.52),
        '-' | '–' | '—' => (&[&[(0.08, 0.34), (0.42, 0.34)]], 0.48),
        '_' => (&[&[(0.04, -0.08), (0.48, -0.08)]], 0.52),
        '\'' | '’' => (&[&[(0.14, 0.90), (0.10, 0.70)]], 0.24),
        '"' | '“' | '”' => (&[&[(0.12, 0.90), (0.10, 0.72)], &[(0.26, 0.90), (0.24, 0.72)]], 0.38),
        ':' => (&[&[(0.14, 0.46), (0.16, 0.42)], &[(0.14, 0.08), (0.16, 0.04)]], 0.28),
        ';' => (&[&[(0.14, 0.46), (0.16, 0.42)], &[(0.16, 0.08), (0.10, -0.12)]], 0.28),
        '(' => (&[&[(0.30, 0.94), (0.14, 0.66), (0.12, 0.30), (0.30, -0.04)]], 0.38),
        ')' => (&[&[(0.10, 0.94), (0.26, 0.66), (0.28, 0.30), (0.10, -0.04)]], 0.38),
        '[' => (&[&[(0.30, 0.94), (0.12, 0.94), (0.12, -0.04), (0.30, -0.04)]], 0.38),
        ']' => (&[&[(0.10, 0.94), (0.28, 0.94), (0.28, -0.04), (0.10, -0.04)]], 0.38),
        '/' => (&[&[(0.42, 0.94), (0.08, -0.04)]], 0.48),
        '+' => (&[&[(0.26, 0.66), (0.26, 0.14)], &[(0.06, 0.40), (0.46, 0.40)]], 0.52),
        '=' => (&[&[(0.08, 0.50), (0.46, 0.50)], &[(0.08, 0.28), (0.46, 0.28)]], 0.52),
        '&' => (&[&[(0.50, 0.04), (0.12, 0.58), (0.18, 0.88), (0.36, 0.88), (0.36, 0.64), (0.08, 0.26), (0.18, 0.02), (0.44, 0.12), (0.50, 0.38)]], 0.58),
        '@' => (&[&[(0.42, 0.26), (0.30, 0.46), (0.16, 0.36), (0.20, 0.18), (0.36, 0.22), (0.46, 0.42), (0.44, 0.72), (0.24, 0.84), (0.06, 0.60), (0.08, 0.16), (0.28, 0.0), (0.50, 0.08)]], 0.60),
        '#' => (&[&[(0.18, 0.88), (0.10, 0.06)], &[(0.42, 0.88), (0.34, 0.06)], &[(0.04, 0.62), (0.50, 0.62)], &[(0.02, 0.34), (0.48, 0.34)]], 0.54),
        '%' => (&[&[(0.46, 0.88), (0.08, 0.04)], &[(0.14, 0.80), (0.08, 0.70), (0.16, 0.64), (0.22, 0.74), (0.14, 0.80)], &[(0.42, 0.26), (0.36, 0.16), (0.44, 0.10), (0.50, 0.20), (0.42, 0.26)]], 0.58),
        '*' => (&[&[(0.26, 0.86), (0.26, 0.46)], &[(0.10, 0.76), (0.42, 0.56)], &[(0.42, 0.76), (0.10, 0.56)]], 0.50),
        _ => (&[&[(0.10, 0.34), (0.36, 0.34)]], 0.44),
    }
}

// ============================================================================
// 26. Thumbmark Maker (Procedural Dermatoglyphic Fingerprint Generator & PDF Stamper)
// ============================================================================

#[derive(Debug, Deserialize)]
pub struct ThumbmarkOptions {
    /// "whorl" | "loop" | "arch"
    #[serde(default = "default_tm_pattern")]
    pub pattern: String,
    #[serde(default = "default_tm_color")]
    pub ink_color: String,
    #[serde(default = "default_tm_seed")]
    pub seed: u64,
    /// Ridge density (0.7..=1.5)
    #[serde(default = "default_one_f32")]
    pub ridge_density: f32,
    /// Ink pressure (0.4..=1.0)
    #[serde(default = "default_pressure")]
    pub pressure: f32,
    /// Optional caption/name printed below thumbmark in standalone PDF mode
    #[serde(default)]
    pub label: String,
    /// Width/height in pixels for PNG generation (default 320x420)
    #[serde(default = "default_tm_px_w")]
    pub pixel_width: u32,
    #[serde(default = "default_tm_px_h")]
    pub pixel_height: u32,
}

fn default_tm_pattern() -> String { "whorl".into() }
fn default_tm_color() -> String { "#1e3a8a".into() }
fn default_tm_seed() -> u64 { 2026 }
fn default_one_f32() -> f32 { 1.0 }
fn default_pressure() -> f32 { 0.82 }
fn default_tm_px_w() -> u32 { 320 }
fn default_tm_px_h() -> u32 { 420 }

#[derive(Debug, Deserialize)]
pub struct StampThumbmarkOptions {
    #[serde(flatten)]
    pub thumbmark: ThumbmarkOptions,
    #[serde(default = "default_tm_page_range")]
    pub page_range: String,
    #[serde(default = "default_tm_x")]
    pub x: f32,
    #[serde(default = "default_tm_y")]
    pub y: f32,
    #[serde(default = "default_tm_w")]
    pub width: f32,
    #[serde(default = "default_tm_h")]
    pub height: f32,
    #[serde(default)]
    pub show_box: bool,
}

fn default_tm_page_range() -> String { "last".into() }
fn default_tm_x() -> f32 { 420.0 }
fn default_tm_y() -> f32 { 72.0 }
fn default_tm_w() -> f32 { 92.0 }
fn default_tm_h() -> f32 { 120.0 }

/// Smooth deterministic 2D value noise for natural skin ridge organic variation.
fn hash2d(ix: i32, iy: i32, seed: u64) -> f32 {
    let mut h = (ix as i64 as u64).wrapping_mul(374_761_393)
        ^ (iy as i64 as u64).wrapping_mul(668_265_263)
        ^ seed.wrapping_mul(2_246_822_519);
    h = (h ^ (h >> 13)).wrapping_mul(1_274_126_177);
    h ^= h >> 16;
    (h & 0xFFFF) as f32 / 65535.0
}

fn value_noise(x: f32, y: f32, seed: u64) -> f32 {
    let ix = x.floor() as i32;
    let iy = y.floor() as i32;
    let fx = x - ix as f32;
    let fy = y - iy as f32;
    let ux = fx * fx * (3.0 - 2.0 * fx);
    let uy = fy * fy * (3.0 - 2.0 * fy);

    let a = hash2d(ix, iy, seed);
    let b = hash2d(ix + 1, iy, seed);
    let c = hash2d(ix, iy + 1, seed);
    let d = hash2d(ix + 1, iy + 1, seed);
    let ab = a + (b - a) * ux;
    let cd = c + (d - c) * ux;
    ab + (cd - ab) * uy
}

fn fbm(x: f32, y: f32, seed: u64) -> f32 {
    value_noise(x, y, seed) * 0.62
        + value_noise(x * 2.13, y * 2.13, seed.wrapping_add(17)) * 0.28
        + value_noise(x * 4.31, y * 4.31, seed.wrapping_add(53)) * 0.10
}

/// 26a. Generate realistic transparent RGBA PNG of a procedural thumbmark/fingerprint
pub fn generate_thumbmark_png(options: &ThumbmarkOptions) -> PdfResult<Vec<u8>> {
    let w = options.pixel_width.clamp(120, 640);
    let h = options.pixel_height.clamp(160, 840);
    let [r_f, g_f, b_f] = hex_to_rgb(&options.ink_color);
    let ink_r = (r_f * 255.0) as u8;
    let ink_g = (g_f * 255.0) as u8;
    let ink_b = (b_f * 255.0) as u8;

    let density = options.ridge_density.clamp(0.65, 1.6);
    let pressure = options.pressure.clamp(0.35, 1.0);
    let seed = options.seed;
    let mut img = RgbaImage::new(w, h);

    let cx = w as f32 * 0.5;
    let cy = h as f32 * 0.49;
    let rx = w as f32 * 0.40;
    let ry = h as f32 * 0.44;
    let freq = 26.0 * density;

    for py in 0..h {
        for px in 0..w {
            let nx = (px as f32 - cx) / rx;
            let ny = (py as f32 - cy) / ry;

            // Slightly pear/thumb-shaped elliptical boundary with organic edge wobble
            let thumb_taper = 1.0 + 0.10 * ny;
            let ex = nx * thumb_taper;
            let edge_noise = (fbm(nx * 3.5 + 4.0, ny * 3.5 + 4.0, seed + 101) - 0.5) * 0.18;
            let dist = (ex * ex + ny * ny).sqrt() + edge_noise;
            if dist > 1.04 {
                img.put_pixel(px, py, Rgba([ink_r, ink_g, ink_b, 0]));
                continue;
            }

            // Smooth finger-pad pressure envelope
            let pad_mask = ((1.04 - dist) / 0.24).clamp(0.0, 1.0);
            let pad_mask = pad_mask * pad_mask * (3.0 - 2.0 * pad_mask);

            // Organic spatial warp for realistic bifurcations & skin distortion
            let warp_x = (fbm(nx * 2.6 + 1.2, ny * 2.6 + 3.4, seed + 7) - 0.5) * 0.24;
            let warp_y = (fbm(nx * 2.6 + 8.1, ny * 2.6 + 2.2, seed + 29) - 0.5) * 0.24;
            let wx = nx + warp_x;
            let wy = ny + warp_y;

            // Compute dermatoglyphic ridge phase according to pattern type
            let phase = match options.pattern.as_str() {
                "loop" => {
                    // Ulnar loop curving around a core at (0.05, -0.06)
                    let dx = wx - 0.08;
                    let dy = wy + 0.08;
                    let core_r = ((dx * 1.15).powi(2) + (dy * 0.92).powi(2)).sqrt();
                    let sweep = (wx * 0.55 - wy * 0.35) + (-((wx - 0.1).powi(2) * 1.8)).exp() * 0.42;
                    let blend = (1.0 - (core_r * 1.2).min(1.0)).powf(1.3);
                    let field = core_r * blend + (core_r * 0.72 + sweep * 0.55) * (1.0 - blend);
                    field * freq
                }
                "arch" => {
                    // Tented arch flowing smoothly across pad with central dome
                    let dome = (-wx * wx * 2.8).exp() * (0.48 - wy * 0.32).max(0.0);
                    let field = wy * 0.85 + dome + 0.10 * (wx * 2.1).sin();
                    field * freq
                }
                _ => {
                    // Classic elliptical whorl with subtle spiral twist
                    let r = ((wx * 1.18).powi(2) + (wy * 0.88).powi(2)).sqrt();
                    let theta = wy.atan2(wx);
                    let spiral = r * freq + theta * 0.5 / PI;
                    spiral
                }
            };

            // Add subtle secondary harmonic + skin pore & ink grain noise
            let grain = fbm(px as f32 * 0.11, py as f32 * 0.11, seed + 307);
            let pores = value_noise(px as f32 * 0.38, py as f32 * 0.38, seed + 509);
            let ridge_wave = (phase * 2.0 * PI).sin();

            // Ridge threshold modulated by pressure & ink grain
            let threshold = 0.55 - pressure * 0.58 + (grain - 0.5) * 0.32;
            let ridge_val = ((ridge_wave - threshold) * 2.9).clamp(0.0, 1.0);

            // Simulate tiny sweat pores / ink skips on ridges
            let pore_factor = if pores > 0.84 { 0.35 } else { 1.0 };
            let alpha_f = ridge_val * pad_mask * pore_factor * (0.72 + 0.28 * grain);
            let alpha = (alpha_f.clamp(0.0, 1.0) * 245.0) as u8;

            // Subtle tonal depth in heavier ink regions
            let shade = 0.85 + 0.15 * grain;
            let pr = ((ink_r as f32) * shade).clamp(0.0, 255.0) as u8;
            let pg = ((ink_g as f32) * shade).clamp(0.0, 255.0) as u8;
            let pb = ((ink_b as f32) * shade).clamp(0.0, 255.0) as u8;

            img.put_pixel(px, py, Rgba([pr, pg, pb, alpha]));
        }
    }

    let mut out = Vec::new();
    let enc = image::codecs::png::PngEncoder::new(&mut out);
    enc.write_image(img.as_raw(), w, h, image::ExtendedColorType::Rgba8)?;
    Ok(out)
}

/// 26b. Create standalone Thumbmark PDF card
pub fn create_thumbmark_pdf(options: &ThumbmarkOptions) -> PdfResult<Vec<u8>> {
    let png = generate_thumbmark_png(options)?;
    let (mut doc, _cat, pages_id) = new_empty_document();
    let (img_id, iw, ih) = add_image_object(&mut doc, &png)?;

    let pw = 595.28f32;
    let ph = 841.89f32;
    let page_id = doc.add_object(dictionary! {
        "Type" => "Page",
        "Parent" => Object::Reference(pages_id),
        "MediaBox" => vec![
            Object::Real(0.0),
            Object::Real(0.0),
            Object::Real(pw as f64),
            Object::Real(ph as f64),
        ],
        "Resources" => dictionary! {},
    });
    finalize_pages_tree(&mut doc, pages_id, &[page_id])?;

    let xname = register_page_xobject(&mut doc, page_id, "PMKThumb", img_id)?;
    let font_b = ensure_page_font(&mut doc, page_id, "Helvetica-Bold")?;
    let font_r = ensure_page_font(&mut doc, page_id, "Helvetica")?;

    let card_w = 240.0f32;
    let card_h = 310.0f32;
    let cx = (pw - card_w) * 0.5;
    let cy = (ph - card_h) * 0.5;

    let draw_w = 140.0f32;
    let draw_h = draw_w * (ih as f32 / iw.max(1) as f32);
    let ix = cx + (card_w - draw_w) * 0.5;
    let iy = cy + (card_h - draw_h) * 0.5 + 16.0;

    let label = if options.label.trim().is_empty() {
        "OFFICIAL THUMBMARK IMPRESSION"
    } else {
        options.label.trim()
    };
    let esc_label = escape_pdf_literal(&to_winansi_bytes(label));
    let sub = escape_pdf_literal(&to_winansi_bytes(&format!(
        "Pattern: {}  |  Seed #{}",
        options.pattern, options.seed
    )));

    let ops = format!(
        "q\n\
         0.985 0.99 0.995 rg {cx:.2} {cy:.2} {card_w:.2} {card_h:.2} re f\n\
         1 w 0.76 0.80 0.86 RG {cx:.2} {cy:.2} {card_w:.2} {card_h:.2} re S\n\
         q\n{draw_w:.3} 0 0 {draw_h:.3} {ix:.3} {iy:.3} cm\n/{xname} Do\nQ\n\
         0.15 0.20 0.28 rg BT /{font_b} 10.5 Tf 1 0 0 1 {:.2} {:.2} Tm ({esc_label}) Tj ET\n\
         0.45 0.50 0.58 rg BT /{font_r} 8.5 Tf 1 0 0 1 {:.2} {:.2} Tm ({sub}) Tj ET\n\
         Q\n",
        cx + 22.0,
        cy + 36.0,
        cx + 22.0,
        cy + 20.0
    );
    inject_page_content(&mut doc, page_id, ops.as_bytes(), false)?;
    save_pdf(&mut doc)
}

/// 26c. Stamp a generated (or custom uploaded) Thumbmark directly onto an existing PDF
pub fn stamp_thumbmark_on_pdf(
    pdf_bytes: &[u8],
    options: &StampThumbmarkOptions,
    custom_image: Option<&[u8]>,
) -> PdfResult<Vec<u8>> {
    let mut doc = load_pdf(pdf_bytes)?;
    let ordered = get_ordered_pages(&doc);
    let total = ordered.len() as u32;
    let targets: HashSet<u32> = parse_page_ranges(&options.page_range, total, true)?
        .into_iter()
        .collect();

    let img_data = match custom_image {
        Some(b) if !b.is_empty() => b.to_vec(),
        _ => generate_thumbmark_png(&options.thumbmark)?,
    };
    let (img_id, iw, ih) = add_image_object(&mut doc, &img_data)?;

    for (num, pid) in ordered {
        if !targets.contains(&num) {
            continue;
        }
        let xname = register_page_xobject(&mut doc, pid, "PMKThumb", img_id)?;
        let w = options.width.max(24.0);
        let h = options.height.max(24.0);
        let scale = (w / iw.max(1) as f32).min(h / ih.max(1) as f32);
        let dw = iw as f32 * scale;
        let dh = ih as f32 * scale;
        let dx = options.x + (w - dw) * 0.5;
        let dy = options.y + (h - dh) * 0.5;

        let mut ops = String::new();
        if options.show_box {
            ops.push_str(&format!(
                "q\n0.6 w 0.65 0.70 0.78 RG {:.2} {:.2} {w:.2} {h:.2} re S\nQ\n",
                options.x, options.y
            ));
        }
        ops.push_str(&format!(
            "q\n{dw:.3} 0 0 {dh:.3} {dx:.3} {dy:.3} cm\n/{xname} Do\nQ\n"
        ));
        if !options.thumbmark.label.trim().is_empty() {
            let font_name = ensure_page_font(&mut doc, pid, "Helvetica")?;
            let esc = escape_pdf_literal(&to_winansi_bytes(options.thumbmark.label.trim()));
            ops.push_str(&format!(
                "q\n0.35 0.40 0.48 rg BT /{font_name} 7.5 Tf 1 0 0 1 {:.2} {:.2} Tm ({esc}) Tj ET\nQ\n",
                options.x,
                options.y - 10.0
            ));
        }
        inject_page_content(&mut doc, pid, ops.as_bytes(), false)?;
    }

    save_pdf(&mut doc)
}

// ============================================================================
// 27. Handwriting to PDF (Scanned handwritten images + vector canvas strokes -> PDF)
// ============================================================================

#[derive(Debug, Deserialize)]
pub struct DrawnStroke {
    pub points: Vec<[f32; 2]>,
    #[serde(default = "default_ink_color")]
    pub color: String,
    #[serde(default = "default_drawn_w")]
    pub stroke_width: f32,
}

fn default_drawn_w() -> f32 { 2.0 }

#[derive(Debug, Deserialize)]
pub struct DrawnPage {
    pub width: f32,
    pub height: f32,
    #[serde(default)]
    pub strokes: Vec<DrawnStroke>,
}

#[derive(Debug, Deserialize)]
pub struct HandwritingToPdfOptions {
    /// "a4" | "letter" | "fit"
    #[serde(default = "default_hw_page")]
    pub page_size: String,
    #[serde(default = "default_hw_margin")]
    pub margin: f32,
    /// "none" | "clean_scan" | "high_contrast_bw" | "blue_ink"
    #[serde(default = "default_enhance")]
    pub enhance_mode: String,
    /// Paper style for drawn vector canvas pages: "plain" | "ruled" | "grid" | "dotted" | "cream"
    #[serde(default = "default_paper_style")]
    pub paper_style: String,
    #[serde(default)]
    pub add_page_numbers: bool,
    #[serde(default)]
    pub drawn_pages: Vec<DrawnPage>,
}

fn default_hw_margin() -> f32 { 24.0 }
fn default_enhance() -> String { "clean_scan".into() }

/// 27. Handwriting to PDF (turns scanned/photographed handwritten pages and/or vector canvas strokes into a clean PDF)
pub fn handwriting_to_pdf(
    images: &[&[u8]],
    options: &HandwritingToPdfOptions,
) -> PdfResult<Vec<u8>> {
    if images.is_empty() && options.drawn_pages.is_empty() {
        return Err(PdfError::InvalidInput(
            "Provide at least one handwritten image or drawn page".into(),
        ));
    }

    let (mut doc, _cat, pages_id) = new_empty_document();
    let mut page_ids = Vec::new();
    let margin = options.margin.max(0.0);

    // Part A: Process uploaded handwritten photo/scan images
    for img_bytes in images {
        let processed_bytes = if options.enhance_mode != "none" {
            enhance_handwriting_scan(img_bytes, &options.enhance_mode)?
        } else {
            img_bytes.to_vec()
        };

        let (img_id, iw, ih) = add_image_object(&mut doc, &processed_bytes)?;
        let (pw, ph) = if options.page_size.eq_ignore_ascii_case("fit") {
            let scale_72 = 72.0 / 150.0;
            ((iw as f32 * scale_72).max(200.0), (ih as f32 * scale_72).max(200.0))
        } else {
            paper_dimensions(&options.page_size).unwrap_or((595.28, 841.89))
        };

        let avail_w = (pw - 2.0 * margin).max(20.0);
        let avail_h = (ph - 2.0 * margin).max(20.0);
        let scale = (avail_w / iw.max(1) as f32).min(avail_h / ih.max(1) as f32);
        let dw = iw as f32 * scale;
        let dh = ih as f32 * scale;
        let dx = (pw - dw) * 0.5;
        let dy = (ph - dh) * 0.5;

        let page_id = doc.add_object(dictionary! {
            "Type" => "Page",
            "Parent" => Object::Reference(pages_id),
            "MediaBox" => vec![
                Object::Real(0.0),
                Object::Real(0.0),
                Object::Real(pw as f64),
                Object::Real(ph as f64),
            ],
            "Resources" => dictionary! {},
        });
        let xname = register_page_xobject(&mut doc, page_id, "PMKScan", img_id)?;
        let ops = format!(
            "q\n1 1 1 rg 0 0 {pw:.2} {ph:.2} re f\n\
             {dw:.3} 0 0 {dh:.3} {dx:.3} {dy:.3} cm\n/{xname} Do\nQ\n"
        );
        inject_page_content(&mut doc, page_id, ops.as_bytes(), false)?;
        page_ids.push(page_id);
    }

    // Part B: Process drawn vector handwriting canvas pages
    for dpage in &options.drawn_pages {
        let (pw, ph) = paper_dimensions(&options.page_size).unwrap_or((595.28, 841.89));
        let src_w = dpage.width.max(1.0);
        let src_h = dpage.height.max(1.0);
        let avail_w = (pw - 2.0 * margin).max(20.0);
        let avail_h = (ph - 2.0 * margin).max(20.0);
        let scale = (avail_w / src_w).min(avail_h / src_h);
        let ox = (pw - src_w * scale) * 0.5;
        let oy = (ph - src_h * scale) * 0.5;

        let mut ops = String::new();
        draw_paper_background(
            &mut ops,
            pw,
            ph,
            &options.paper_style,
            26.0,
            56.0,
            48.0,
            64.0,
            options.paper_style == "ruled",
        );

        for stroke in &dpage.strokes {
            if stroke.points.len() < 2 {
                continue;
            }
            let [r, g, b] = hex_to_rgb(&stroke.color);
            ops.push_str(&format!(
                "q\n1 J 1 j {:.2} w {r:.4} {g:.4} {b:.4} RG\n",
                (stroke.stroke_width * scale).clamp(0.6, 8.0)
            ));
            // Canvas coordinates are top-left origin -> flip Y into PDF bottom-left origin
            let pts: Vec<(f32, f32)> = stroke
                .points
                .iter()
                .map(|p| (ox + p[0] * scale, oy + (src_h - p[1]) * scale))
                .collect();
            emit_smooth_handwriting_path(&mut ops, &pts);
            ops.push_str("Q\n");
        }

        let content_stream = make_compressed_stream(dictionary! {}, ops.as_bytes())?;
        let content_id = doc.add_object(content_stream);
        let page_id = doc.add_object(dictionary! {
            "Type" => "Page",
            "Parent" => Object::Reference(pages_id),
            "MediaBox" => vec![
                Object::Real(0.0),
                Object::Real(0.0),
                Object::Real(pw as f64),
                Object::Real(ph as f64),
            ],
            "Resources" => dictionary! {},
            "Contents" => Object::Reference(content_id),
        });
        page_ids.push(page_id);
    }

    finalize_pages_tree(&mut doc, pages_id, &page_ids)?;

    if options.add_page_numbers {
        let total = page_ids.len();
        for (idx, &pid) in page_ids.iter().enumerate() {
            let font_name = ensure_page_font(&mut doc, pid, "Helvetica")?;
            let b = crate::utils::get_page_box(&doc, pid);
            let label = format!("{} / {}", idx + 1, total);
            let ops = crate::annotate::build_positioned_text_op(
                &font_name,
                9.5,
                [0.4, 0.45, 0.52],
                &label,
                b,
                "bottom_center",
                24.0,
                16.0,
            );
            inject_page_content(&mut doc, pid, ops.as_bytes(), false)?;
        }
    }

    save_pdf(&mut doc)
}

/// Enhances a photographed/scanned handwriting image: whitens background paper and sharpens ink strokes.
fn enhance_handwriting_scan(img_bytes: &[u8], mode: &str) -> PdfResult<Vec<u8>> {
    let mut img = image::load_from_memory(img_bytes)?.to_rgb8();
    let (w, h) = img.dimensions();

    // Sample background brightness percentile (top 85% luminance acts as paper white point)
    let mut lumas = Vec::with_capacity(((w * h) / 16).max(64) as usize);
    for (idx, px) in img.pixels().enumerate() {
        if idx % 16 == 0 {
            let l = (0.299 * px[0] as f32 + 0.587 * px[1] as f32 + 0.114 * px[2] as f32) as u8;
            lumas.push(l);
        }
    }
    lumas.sort_unstable();
    let white_point = lumas
        .get((lumas.len() * 82) / 100)
        .copied()
        .unwrap_or(220)
        .max(140) as f32;
    let black_point = (white_point * 0.25).min(60.0);

    for px in img.pixels_mut() {
        let r = px[0] as f32;
        let g = px[1] as f32;
        let b = px[2] as f32;
        let lum = 0.299 * r + 0.587 * g + 0.114 * b;

        match mode {
            "high_contrast_bw" => {
                let norm = ((lum - black_point) / (white_point - black_point)).clamp(0.0, 1.0);
                // S-curve toward crisp ink & bright paper
                let v = if norm > 0.72 {
                    255u8
                } else if norm < 0.35 {
                    18u8
                } else {
                    (((norm - 0.35) / 0.37) * 255.0) as u8
                };
                *px = image::Rgb([v, v, v]);
            }
            "blue_ink" => {
                let norm = ((lum - black_point) / (white_point - black_point)).clamp(0.0, 1.0);
                if norm > 0.78 {
                    *px = image::Rgb([255, 255, 255]);
                } else {
                    let ink = (1.0 - norm).powf(1.2);
                    let nr = (255.0 * (1.0 - ink * 0.88)) as u8;
                    let ng = (255.0 * (1.0 - ink * 0.72)) as u8;
                    let nb = (255.0 * (1.0 - ink * 0.25)) as u8;
                    *px = image::Rgb([nr, ng, nb]);
                }
            }
            _ => {
                // "clean_scan": preserve original ink hue while whitening paper background
                let scale = 255.0 / white_point;
                let nr = ((r - black_point * 0.35) * scale).clamp(0.0, 255.0);
                let ng = ((g - black_point * 0.35) * scale).clamp(0.0, 255.0);
                let nb = ((b - black_point * 0.35) * scale).clamp(0.0, 255.0);
                if lum > white_point * 0.90 {
                    *px = image::Rgb([255, 255, 255]);
                } else {
                    *px = image::Rgb([nr as u8, ng as u8, nb as u8]);
                }
            }
        }
    }

    let mut buf = std::io::Cursor::new(Vec::new());
    let mut enc = image::codecs::jpeg::JpegEncoder::new_with_quality(&mut buf, 86);
    enc.encode(img.as_raw(), w, h, image::ExtendedColorType::Rgb8)?;
    Ok(buf.into_inner())
}
