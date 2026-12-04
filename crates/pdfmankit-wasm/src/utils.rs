use std::collections::{BTreeMap, HashMap, HashSet};
use std::io::Write;

use flate2::write::ZlibEncoder;
use flate2::Compression;
use image::GenericImageView;
use lopdf::content::{Content, Operation};
use lopdf::{dictionary, Dictionary, Document, Object, ObjectId, Stream, StringFormat};

use crate::error::{PdfError, PdfResult};

pub fn load_pdf(bytes: &[u8]) -> PdfResult<Document> {
    if bytes.is_empty() {
        return Err(PdfError::InvalidPdf("Empty PDF buffer".into()));
    }
    Document::load_mem(bytes).map_err(|e| PdfError::InvalidPdf(format!("Failed to parse PDF: {e}")))
}

pub fn save_pdf(doc: &mut Document) -> PdfResult<Vec<u8>> {
    doc.renumber_objects();
    let mut out = Vec::new();
    doc.save_to(&mut out)?;
    Ok(out)
}

pub fn get_ordered_pages(doc: &Document) -> Vec<(u32, ObjectId)> {
    let pages: BTreeMap<u32, ObjectId> = doc.get_pages();
    pages.into_iter().collect()
}

pub fn parse_page_ranges(spec: &str, total_pages: u32, dedup: bool) -> PdfResult<Vec<u32>> {
    if total_pages == 0 {
        return Err(PdfError::PageOutOfRange("PDF has 0 pages".into()));
    }
    let trimmed = spec.trim();
    if trimmed.is_empty() || trimmed.eq_ignore_ascii_case("all") {
        return Ok((1..=total_pages).collect());
    }
    if trimmed.eq_ignore_ascii_case("odd") {
        return Ok((1..=total_pages).filter(|p| p % 2 == 1).collect());
    }
    if trimmed.eq_ignore_ascii_case("even") {
        return Ok((1..=total_pages).filter(|p| p % 2 == 0).collect());
    }
    if trimmed.eq_ignore_ascii_case("reverse") {
        return Ok((1..=total_pages).rev().collect());
    }

    let mut result = Vec::new();
    let mut seen = HashSet::new();

    for token in trimmed.split(',') {
        let part = token.trim();
        if part.is_empty() {
            continue;
        }
        if let Some((start_s, end_s)) = part.split_once('-') {
            let start = parse_single_page_token(start_s.trim(), total_pages)?;
            let end = parse_single_page_token(end_s.trim(), total_pages)?;
            if start <= end {
                for p in start..=end {
                    if !dedup || seen.insert(p) {
                        result.push(p);
                    }
                }
            } else {
                for p in (end..=start).rev() {
                    if !dedup || seen.insert(p) {
                        result.push(p);
                    }
                }
            }
        } else {
            let p = parse_single_page_token(part, total_pages)?;
            if !dedup || seen.insert(p) {
                result.push(p);
            }
        }
    }

    if result.is_empty() {
        return Err(PdfError::InvalidInput(format!(
            "Page range '{spec}' matched no pages"
        )));
    }
    Ok(result)
}

fn parse_single_page_token(token: &str, total_pages: u32) -> PdfResult<u32> {
    let page = if token.eq_ignore_ascii_case("last") || token.eq_ignore_ascii_case("end") {
        total_pages
    } else if token.eq_ignore_ascii_case("first") {
        1
    } else {
        token.parse::<u32>().map_err(|_| {
            PdfError::InvalidInput(format!("Invalid page number '{token}'"))
        })?
    };

    if page < 1 || page > total_pages {
        return Err(PdfError::PageOutOfRange(format!(
            "Page {page} is outside 1..={total_pages}"
        )));
    }
    Ok(page)
}

pub fn obj_to_f32(obj: &Object) -> Option<f32> {
    match obj {
        Object::Real(v) => Some(*v as f32),
        Object::Integer(v) => Some(*v as f32),
        _ => None,
    }
}

pub fn parse_rect(doc: &Document, obj: &Object) -> Option<[f32; 4]> {
    let resolved = match obj {
        Object::Reference(id) => doc.get_object(*id).ok()?,
        other => other,
    };
    let arr = resolved.as_array().ok()?;
    if arr.len() < 4 {
        return None;
    }
    Some([
        obj_to_f32(&arr[0])?,
        obj_to_f32(&arr[1])?,
        obj_to_f32(&arr[2])?,
        obj_to_f32(&arr[3])?,
    ])
}

/// Gets the effective CropBox (or MediaBox) of a page, walking inherited /Pages parents.
pub fn get_page_box(doc: &Document, page_id: ObjectId) -> [f32; 4] {
    if let Some(rect) = find_inherited_rect(doc, page_id, b"CropBox") {
        return rect;
    }
    if let Some(rect) = find_inherited_rect(doc, page_id, b"MediaBox") {
        return rect;
    }
    [0.0, 0.0, 612.0, 792.0]
}

pub fn get_page_mediabox(doc: &Document, page_id: ObjectId) -> [f32; 4] {
    find_inherited_rect(doc, page_id, b"MediaBox").unwrap_or([0.0, 0.0, 612.0, 792.0])
}

fn find_inherited_rect(doc: &Document, start_id: ObjectId, key: &[u8]) -> Option<[f32; 4]> {
    let mut current = Some(start_id);
    let mut visited = HashSet::new();
    while let Some(id) = current {
        if !visited.insert(id) {
            break;
        }
        let dict = doc.get_dictionary(id).ok()?;
        if let Ok(val) = dict.get(key) {
            if let Some(rect) = parse_rect(doc, val) {
                return Some(rect);
            }
        }
        current = dict
            .get(b"Parent")
            .ok()
            .and_then(|o| o.as_reference().ok());
    }
    None
}

pub fn get_inherited_attr(doc: &Document, start_id: ObjectId, key: &[u8]) -> Option<Object> {
    let mut current = Some(start_id);
    let mut visited = HashSet::new();
    while let Some(id) = current {
        if !visited.insert(id) {
            break;
        }
        let dict = doc.get_dictionary(id).ok()?;
        if let Ok(val) = dict.get(key) {
            return Some(val.clone());
        }
        current = dict
            .get(b"Parent")
            .ok()
            .and_then(|o| o.as_reference().ok());
    }
    None
}

pub fn get_page_rotation(doc: &Document, page_id: ObjectId) -> i32 {
    if let Some(obj) = get_inherited_attr(doc, page_id, b"Rotate") {
        let resolved = match obj {
            Object::Reference(id) => doc.get_object(id).ok().cloned(),
            other => Some(other),
        };
        if let Some(Object::Integer(deg)) = resolved {
            return (deg as i32).rem_euclid(360);
        }
    }
    0
}

pub fn hex_to_rgb(hex: &str) -> [f32; 3] {
    let clean = hex.trim().trim_start_matches('#');
    if clean.len() == 6 {
        if let (Ok(r), Ok(g), Ok(b)) = (
            u8::from_str_radix(&clean[0..2], 16),
            u8::from_str_radix(&clean[2..4], 16),
            u8::from_str_radix(&clean[4..6], 16),
        ) {
            return [r as f32 / 255.0, g as f32 / 255.0, b as f32 / 255.0];
        }
    } else if clean.len() == 3 {
        let chars: Vec<char> = clean.chars().collect();
        let expand = |c: char| format!("{c}{c}");
        if let (Ok(r), Ok(g), Ok(b)) = (
            u8::from_str_radix(&expand(chars[0]), 16),
            u8::from_str_radix(&expand(chars[1]), 16),
            u8::from_str_radix(&expand(chars[2]), 16),
        ) {
            return [r as f32 / 255.0, g as f32 / 255.0, b as f32 / 255.0];
        }
    }
    [0.0, 0.0, 0.0]
}

/// Convert UTF-8 string to WinAnsi bytes for PDF standard Type1 fonts.
pub fn to_winansi_bytes(s: &str) -> Vec<u8> {
    let mut out = Vec::with_capacity(s.len());
    for ch in s.chars() {
        let b = match ch {
            '\u{0020}'..='\u{007E}' => ch as u8,
            '\u{00A0}'..='\u{00FF}' => ch as u8,
            '\u{2018}' | '\u{2019}' => 0x92, // smart single quote
            '\u{201C}' => 0x93,
            '\u{201D}' => 0x94,
            '\u{2022}' => 0x95, // bullet
            '\u{2013}' => 0x96, // en-dash
            '\u{2014}' => 0x97, // em-dash
            '\u{2026}' => 0x85, // ellipsis
            '\u{20AC}' => 0x80, // euro
            '\t' => b' ',
            _ => b'?',
        };
        out.push(b);
    }
    out
}

pub fn pdf_literal_string(s: &str) -> Object {
    Object::String(to_winansi_bytes(s), StringFormat::Literal)
}

/// Approximate Helvetica character width in ems for layout/alignment.
pub fn estimate_text_width(text: &str, font_size: f32) -> f32 {
    let mut ems = 0.0f32;
    for ch in text.chars() {
        let w = match ch {
            'i' | 'l' | '!' | '|' | '.' | ',' | ':' | ';' | '\'' => 0.28,
            'f' | 'j' | 'r' | 't' | '(' | ')' | '[' | ']' | ' ' => 0.34,
            'I' | '-' | '/' => 0.32,
            'm' | 'w' | 'M' | 'W' => 0.82,
            'A'..='Z' => 0.66,
            '0'..='9' => 0.56,
            _ => 0.52,
        };
        ems += w;
    }
    ems * font_size
}

pub fn zlib_compress(data: &[u8]) -> PdfResult<Vec<u8>> {
    let mut encoder = ZlibEncoder::new(Vec::new(), Compression::default());
    encoder.write_all(data)?;
    Ok(encoder.finish()?)
}

pub fn make_compressed_stream(mut dict: Dictionary, raw: &[u8]) -> PdfResult<Stream> {
    let compressed = zlib_compress(raw)?;
    if compressed.len() < raw.len() {
        dict.set("Filter", Object::Name(b"FlateDecode".to_vec()));
        dict.set("Length", Object::Integer(compressed.len() as i64));
        Ok(Stream::new(dict, compressed))
    } else {
        dict.set("Length", Object::Integer(raw.len() as i64));
        Ok(Stream::new(dict, raw.to_vec()))
    }
}

/// Ensures a page has an own mutable Resources dictionary (resolving inherited or indirect Resources)
/// and returns the ObjectId of the indirect Resources dictionary if indirect, or None if inline.
fn ensure_page_resources_mut(doc: &mut Document, page_id: ObjectId) -> PdfResult<Dictionary> {
    let inherited = get_inherited_attr(doc, page_id, b"Resources");
    let res_dict = match inherited {
        Some(Object::Dictionary(d)) => d,
        Some(Object::Reference(rid)) => doc
            .get_dictionary(rid)
            .cloned()
            .unwrap_or_else(|_| Dictionary::new()),
        _ => Dictionary::new(),
    };
    // Make it an inline dictionary on the page so edits never corrupt sibling pages sharing a Resources object
    Ok(res_dict)
}

fn commit_page_resources(doc: &mut Document, page_id: ObjectId, res_dict: Dictionary) -> PdfResult<()> {
    let page_dict = doc.get_dictionary_mut(page_id)?;
    page_dict.set("Resources", Object::Dictionary(res_dict));
    Ok(())
}

fn resolve_subdict(doc: &Document, res: &Dictionary, key: &[u8]) -> Dictionary {
    match res.get(key) {
        Ok(Object::Dictionary(d)) => d.clone(),
        Ok(Object::Reference(id)) => doc
            .get_dictionary(*id)
            .cloned()
            .unwrap_or_else(|_| Dictionary::new()),
        _ => Dictionary::new(),
    }
}

/// Ensures a standard Type1 font is registered in the page's Resources/Font and returns its resource name (e.g. "PMKFontHelv").
pub fn ensure_page_font(doc: &mut Document, page_id: ObjectId, base_font: &str) -> PdfResult<String> {
    let res_name = match base_font {
        "Helvetica-Bold" => "PMKF_HelvB",
        "Helvetica-Oblique" => "PMKF_HelvI",
        "Helvetica-BoldOblique" => "PMKF_HelvBI",
        "Times-Roman" => "PMKF_Times",
        "Times-Bold" => "PMKF_TimesB",
        "Times-Italic" => "PMKF_TimesI",
        "Courier" => "PMKF_Cour",
        "Courier-Bold" => "PMKF_CourB",
        _ => "PMKF_Helv",
    }
    .to_string();

    let canonical = match base_font {
        "Helvetica-Bold"
        | "Helvetica-Oblique"
        | "Helvetica-BoldOblique"
        | "Times-Roman"
        | "Times-Bold"
        | "Times-Italic"
        | "Courier"
        | "Courier-Bold" => base_font,
        _ => "Helvetica",
    };

    let mut res = ensure_page_resources_mut(doc, page_id)?;
    let mut fonts = resolve_subdict(doc, &res, b"Font");
    if !fonts.has(res_name.as_bytes()) {
        let font_id = doc.add_object(dictionary! {
            "Type" => "Font",
            "Subtype" => "Type1",
            "BaseFont" => canonical,
            "Encoding" => "WinAnsiEncoding",
        });
        fonts.set(res_name.as_bytes(), Object::Reference(font_id));
        res.set("Font", Object::Dictionary(fonts));
        commit_page_resources(doc, page_id, res)?;
    }
    Ok(res_name)
}

/// Registers an ExtGState dictionary on a page and returns its resource name.
pub fn ensure_page_extgstate(
    doc: &mut Document,
    page_id: ObjectId,
    name: &str,
    gs_dict: Dictionary,
) -> PdfResult<String> {
    let mut res = ensure_page_resources_mut(doc, page_id)?;
    let mut gs = resolve_subdict(doc, &res, b"ExtGState");
    let gs_id = doc.add_object(Object::Dictionary(gs_dict));
    gs.set(name.as_bytes(), Object::Reference(gs_id));
    res.set("ExtGState", Object::Dictionary(gs));
    commit_page_resources(doc, page_id, res)?;
    Ok(name.to_string())
}

/// Registers an XObject (Image or Form) on a page and returns its resource name.
pub fn register_page_xobject(
    doc: &mut Document,
    page_id: ObjectId,
    prefix: &str,
    xobj_id: ObjectId,
) -> PdfResult<String> {
    let mut res = ensure_page_resources_mut(doc, page_id)?;
    let mut xobjs = resolve_subdict(doc, &res, b"XObject");
    let mut idx = 1u32;
    let name = loop {
        let candidate = format!("{prefix}{idx}");
        if !xobjs.has(candidate.as_bytes()) {
            break candidate;
        }
        idx += 1;
    };
    xobjs.set(name.as_bytes(), Object::Reference(xobj_id));
    res.set("XObject", Object::Dictionary(xobjs));
    commit_page_resources(doc, page_id, res)?;
    Ok(name)
}

/// Creates an Image XObject in `doc` from PNG or JPEG bytes (preserving PNG alpha via /SMask).
/// Returns `(xobject_id, width, height)`.
pub fn add_image_object(doc: &mut Document, image_bytes: &[u8]) -> PdfResult<(ObjectId, u32, u32)> {
    // Fast path: raw JPEG bytes (starts with FF D8)
    let is_jpeg = image_bytes.len() >= 3 && image_bytes[0] == 0xFF && image_bytes[1] == 0xD8;
    let img = image::load_from_memory(image_bytes)?;
    let (w, h) = img.dimensions();

    if is_jpeg && matches!(img, image::DynamicImage::ImageRgb8(_) | image::DynamicImage::ImageLuma8(_)) {
        let color_space = if matches!(img, image::DynamicImage::ImageLuma8(_)) {
            "DeviceGray"
        } else {
            "DeviceRGB"
        };
        let dict = dictionary! {
            "Type" => "XObject",
            "Subtype" => "Image",
            "Width" => w as i64,
            "Height" => h as i64,
            "ColorSpace" => color_space,
            "BitsPerComponent" => 8,
            "Filter" => "DCTDecode",
            "Length" => image_bytes.len() as i64,
        };
        let id = doc.add_object(Stream::new(dict, image_bytes.to_vec()));
        return Ok((id, w, h));
    }

    // General path (PNG / RGBA / RGB): split RGB and optional Alpha SMask
    let rgba = img.to_rgba8();
    let pixel_count = (w as usize) * (h as usize);
    let mut rgb_buf = Vec::with_capacity(pixel_count * 3);
    let mut alpha_buf = Vec::with_capacity(pixel_count);
    let mut has_transparency = false;

    for px in rgba.pixels() {
        rgb_buf.push(px[0]);
        rgb_buf.push(px[1]);
        rgb_buf.push(px[2]);
        let a = px[3];
        if a < 255 {
            has_transparency = true;
        }
        alpha_buf.push(a);
    }

    let smask_id = if has_transparency {
        let smask_stream = make_compressed_stream(
            dictionary! {
                "Type" => "XObject",
                "Subtype" => "Image",
                "Width" => w as i64,
                "Height" => h as i64,
                "ColorSpace" => "DeviceGray",
                "BitsPerComponent" => 8,
            },
            &alpha_buf,
        )?;
        Some(doc.add_object(smask_stream))
    } else {
        None
    };

    let mut img_dict = dictionary! {
        "Type" => "XObject",
        "Subtype" => "Image",
        "Width" => w as i64,
        "Height" => h as i64,
        "ColorSpace" => "DeviceRGB",
        "BitsPerComponent" => 8,
    };
    if let Some(sid) = smask_id {
        img_dict.set("SMask", Object::Reference(sid));
    }

    let img_stream = make_compressed_stream(img_dict, &rgb_buf)?;
    let id = doc.add_object(img_stream);
    Ok((id, w, h))
}

/// Safely prepends or appends raw content-stream bytes onto a page, isolating existing page graphics state with `q ... Q`.
pub fn inject_page_content(
    doc: &mut Document,
    page_id: ObjectId,
    new_content: &[u8],
    prepend: bool,
) -> PdfResult<()> {
    let existing_streams = get_page_content_refs(doc, page_id);
    let q_open = doc.add_object(Stream::new(dictionary! {}, b"q\n".to_vec()));
    let q_close = doc.add_object(Stream::new(dictionary! {}, b"\nQ\n".to_vec()));
    let new_stream = make_compressed_stream(dictionary! {}, new_content)?;
    let new_id = doc.add_object(new_stream);

    let mut arr: Vec<Object> = Vec::new();
    if prepend {
        arr.push(Object::Reference(new_id));
        if !existing_streams.is_empty() {
            arr.push(Object::Reference(q_open));
            for id in existing_streams {
                arr.push(Object::Reference(id));
            }
            arr.push(Object::Reference(q_close));
        }
    } else {
        if !existing_streams.is_empty() {
            arr.push(Object::Reference(q_open));
            for id in existing_streams {
                arr.push(Object::Reference(id));
            }
            arr.push(Object::Reference(q_close));
        }
        arr.push(Object::Reference(new_id));
    }

    let page_dict = doc.get_dictionary_mut(page_id)?;
    page_dict.set("Contents", Object::Array(arr));
    Ok(())
}

/// Wraps a page's entire existing content stream inside `prefix` ... `suffix` (used by Flip/Mirror and Resize).
pub fn wrap_page_content(
    doc: &mut Document,
    page_id: ObjectId,
    prefix: &[u8],
    suffix: &[u8],
) -> PdfResult<()> {
    let existing_streams = get_page_content_refs(doc, page_id);
    let pre_id = doc.add_object(Stream::new(dictionary! {}, prefix.to_vec()));
    let suf_id = doc.add_object(Stream::new(dictionary! {}, suffix.to_vec()));

    let mut arr = Vec::with_capacity(existing_streams.len() + 2);
    arr.push(Object::Reference(pre_id));
    for id in existing_streams {
        arr.push(Object::Reference(id));
    }
    arr.push(Object::Reference(suf_id));

    let page_dict = doc.get_dictionary_mut(page_id)?;
    page_dict.set("Contents", Object::Array(arr));
    Ok(())
}

pub fn get_page_content_refs(doc: &Document, page_id: ObjectId) -> Vec<ObjectId> {
    let Ok(page_dict) = doc.get_dictionary(page_id) else {
        return Vec::new();
    };
    let Ok(contents) = page_dict.get(b"Contents") else {
        return Vec::new();
    };
    match contents {
        Object::Reference(id) => {
            if let Ok(Object::Array(arr)) = doc.get_object(*id) {
                arr.iter().filter_map(|o| o.as_reference().ok()).collect()
            } else {
                vec![*id]
            }
        }
        Object::Array(arr) => arr.iter().filter_map(|o| o.as_reference().ok()).collect(),
        _ => Vec::new(),
    }
}

/// Gets combined decompressed content stream bytes for a page.
pub fn get_page_content_bytes(doc: &Document, page_id: ObjectId) -> Vec<u8> {
    doc.get_page_content(page_id)
}

/// Deep-copies an indirect object and its reachable dependencies from `src` into `dst`,
/// skipping `/Parent` back-links so page trees never leak into each other.
pub fn deep_copy_object(
    src: &Document,
    dst: &mut Document,
    src_id: ObjectId,
    id_map: &mut HashMap<ObjectId, ObjectId>,
) -> ObjectId {
    if let Some(&mapped) = id_map.get(&src_id) {
        return mapped;
    }
    // Pre-allocate destination ID to break cycles safely
    let dst_id = dst.new_object_id();
    id_map.insert(src_id, dst_id);

    let cloned = match src.get_object(src_id) {
        Ok(obj) => remap_object(src, dst, obj, id_map, false),
        Err(_) => Object::Null,
    };
    dst.objects.insert(dst_id, cloned);
    dst_id
}

fn remap_object(
    src: &Document,
    dst: &mut Document,
    obj: &Object,
    id_map: &mut HashMap<ObjectId, ObjectId>,
    skip_parent: bool,
) -> Object {
    match obj {
        Object::Reference(ref_id) => {
            let new_id = deep_copy_object(src, dst, *ref_id, id_map);
            Object::Reference(new_id)
        }
        Object::Array(arr) => Object::Array(
            arr.iter()
                .map(|item| remap_object(src, dst, item, id_map, false))
                .collect(),
        ),
        Object::Dictionary(dict) => {
            let mut new_dict = Dictionary::new();
            for (k, v) in dict.iter() {
                if k == b"Parent" || (skip_parent && k == b"P") {
                    continue;
                }
                // Drop /P (annotation parent page ref) when copying across docs if it points to a page we'll re-link
                if k == b"P" {
                    if let Ok(rid) = v.as_reference() {
                        if let Ok(target) = src.get_dictionary(rid) {
                            if target.get(b"Type").and_then(|t| t.as_name()).ok() == Some(b"Page") {
                                continue;
                            }
                        }
                    }
                }
                new_dict.set(k.clone(), remap_object(src, dst, v, id_map, false));
            }
            Object::Dictionary(new_dict)
        }
        Object::Stream(stream) => {
            let mut new_dict = Dictionary::new();
            for (k, v) in stream.dict.iter() {
                if k == b"Parent" {
                    continue;
                }
                new_dict.set(k.clone(), remap_object(src, dst, v, id_map, false));
            }
            Object::Stream(Stream::new(new_dict, stream.content.clone()))
        }
        other => other.clone(),
    }
}

/// Copies a single page from `src` into `dst` under `dst_pages_id`, flattening inherited attributes.
pub fn copy_page_into(
    src: &Document,
    src_page_id: ObjectId,
    dst: &mut Document,
    dst_pages_id: ObjectId,
    id_map: &mut HashMap<ObjectId, ObjectId>,
) -> PdfResult<ObjectId> {
    let mut page_dict = src.get_dictionary(src_page_id)?.clone();

    // Materialize inherited attributes so the copied page is completely self-contained
    for attr in [b"Resources".as_slice(), b"MediaBox", b"CropBox", b"Rotate"] {
        if !page_dict.has(attr) {
            if let Some(inherited) = get_inherited_attr(src, src_page_id, attr) {
                page_dict.set(attr.to_vec(), inherited);
            }
        }
    }
    page_dict.remove(b"Parent");

    let remapped = match remap_object(src, dst, &Object::Dictionary(page_dict), id_map, true) {
        Object::Dictionary(mut d) => {
            d.set("Type", "Page");
            d.set("Parent", Object::Reference(dst_pages_id));
            d
        }
        _ => unreachable!(),
    };

    let new_page_id = dst.add_object(Object::Dictionary(remapped));
    Ok(new_page_id)
}

/// Creates a brand new empty PDF Document with Catalog and empty /Pages root.
pub fn new_empty_document() -> (Document, ObjectId, ObjectId) {
    let mut doc = Document::with_version("1.5");
    let pages_id = doc.add_object(dictionary! {
        "Type" => "Pages",
        "Kids" => Vec::<Object>::new(),
        "Count" => 0,
    });
    let catalog_id = doc.add_object(dictionary! {
        "Type" => "Catalog",
        "Pages" => Object::Reference(pages_id),
    });
    doc.trailer.set("Root", Object::Reference(catalog_id));
    (doc, catalog_id, pages_id)
}

/// Finalizes `/Kids` and `/Count` on `pages_id`.
pub fn finalize_pages_tree(doc: &mut Document, pages_id: ObjectId, page_ids: &[ObjectId]) -> PdfResult<()> {
    let kids: Vec<Object> = page_ids.iter().map(|&id| Object::Reference(id)).collect();
    let pages_dict = doc.get_dictionary_mut(pages_id)?;
    pages_dict.set("Kids", Object::Array(kids));
    pages_dict.set("Count", Object::Integer(page_ids.len() as i64));
    Ok(())
}

/// Builds a clean standalone PDF containing only the given 1-based page numbers (in order, duplicates allowed).
pub fn build_subset_pdf(
    src: &Document,
    page_specs: &[(u32, i32)], // (1-based page number, rotation_delta degrees)
) -> PdfResult<Document> {
    let src_pages = src.get_pages();
    let (mut dst, _catalog_id, dst_pages_id) = new_empty_document();
    let mut id_map = HashMap::new();
    let mut new_page_ids = Vec::with_capacity(page_specs.len());

    for &(page_num, rot_delta) in page_specs {
        let src_page_id = *src_pages.get(&page_num).ok_or_else(|| {
            PdfError::PageOutOfRange(format!("Page {page_num} does not exist"))
        })?;
        let new_pid = copy_page_into(src, src_page_id, &mut dst, dst_pages_id, &mut id_map)?;
        if rot_delta != 0 {
            let cur_rot = get_page_rotation(&dst, new_pid);
            let next_rot = (cur_rot + rot_delta).rem_euclid(360);
            if let Ok(d) = dst.get_dictionary_mut(new_pid) {
                d.set("Rotate", Object::Integer(next_rot as i64));
            }
        }
        new_page_ids.push(new_pid);
    }

    finalize_pages_tree(&mut dst, dst_pages_id, &new_page_ids)?;

    // Preserve Info metadata if present
    if let Ok(info_ref) = src.trailer.get(b"Info").and_then(|o| o.as_reference()) {
        let new_info = deep_copy_object(src, &mut dst, info_ref, &mut id_map);
        dst.trailer.set("Info", Object::Reference(new_info));
    }

    Ok(dst)
}

/// Extracts readable text from a 1-based page number, with content-stream fallback.
pub fn extract_page_text(doc: &Document, page_num: u32) -> String {
    if let Ok(txt) = doc.extract_text(&[page_num]) {
        let cleaned = txt.trim();
        if !cleaned.is_empty() {
            return cleaned.to_string();
        }
    }
    // Fallback: parse raw Tj / TJ operations directly from content stream
    let pages = doc.get_pages();
    let Some(&page_id) = pages.get(&page_num) else {
        return String::new();
    };
    let raw = get_page_content_bytes(doc, page_id);
    let Ok(content) = Content::decode(&raw) else {
        return String::new();
    };
    let mut lines = Vec::new();
    let mut current = String::new();
    for op in &content.operations {
        match op.operator.as_str() {
            "Tj" | "'" | "\"" => {
                if let Some(Object::String(bytes, _)) = op.operands.last() {
                    current.push_str(&decode_pdf_text_bytes(bytes));
                }
            }
            "TJ" => {
                if let Some(Object::Array(items)) = op.operands.first() {
                    for item in items {
                        match item {
                            Object::String(bytes, _) => {
                                current.push_str(&decode_pdf_text_bytes(bytes));
                            }
                            Object::Integer(n) if *n < -120 => current.push(' '),
                            Object::Real(n) if *n < -120.0 => current.push(' '),
                            _ => {}
                        }
                    }
                }
            }
            "T*" | "Td" | "TD" | "Tm" => {
                if !current.trim().is_empty() {
                    lines.push(current.trim().to_string());
                    current.clear();
                }
            }
            _ => {}
        }
    }
    if !current.trim().is_empty() {
        lines.push(current.trim().to_string());
    }
    lines.join("\n")
}

pub fn decode_pdf_text_bytes(bytes: &[u8]) -> String {
    // Handle UTF-16BE BOM
    if bytes.len() >= 2 && bytes[0] == 0xFE && bytes[1] == 0xFF {
        let u16s: Vec<u16> = bytes[2..]
            .chunks_exact(2)
            .map(|c| u16::from_be_bytes([c[0], c[1]]))
            .collect();
        return String::from_utf16_lossy(&u16s);
    }
    // Fallback WinAnsi / Latin-1
    bytes
        .iter()
        .map(|&b| match b {
            0x80 => '\u{20AC}',
            0x85 => '\u{2026}',
            0x91 | 0x92 => '\'',
            0x93 | 0x94 => '"',
            0x95 => '\u{2022}',
            0x96 => '-',
            0x97 => '-',
            0x20..=0x7E | 0xA0..=0xFF => b as char,
            0x09 | 0x0A | 0x0D => ' ',
            _ => ' ',
        })
        .collect()
}

pub fn format_ops_bytes(ops: Vec<Operation>) -> PdfResult<Vec<u8>> {
    let content = Content { operations: ops };
    content
        .encode()
        .map_err(|e| PdfError::Internal(format!("Failed to encode content ops: {e}")))
}

pub fn paper_dimensions(name: &str) -> Option<(f32, f32)> {
    match name.to_ascii_lowercase().as_str() {
        "a3" => Some((841.89, 1190.55)),
        "a4" => Some((595.28, 841.89)),
        "a5" => Some((419.53, 595.28)),
        "letter" => Some((612.0, 792.0)),
        "legal" => Some((612.0, 1008.0)),
        "tabloid" => Some((792.0, 1224.0)),
        _ => None,
    }
}
