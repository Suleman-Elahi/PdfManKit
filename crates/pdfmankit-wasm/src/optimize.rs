use std::collections::{HashMap, HashSet};
use std::io::Cursor;

use image::codecs::jpeg::JpegEncoder;
use image::imageops::FilterType;
use image::{DynamicImage, GrayImage, RgbImage};
use lopdf::{Document, Object, ObjectId, Stream};
use serde::{Deserialize, Serialize};

use crate::error::PdfResult;
use crate::organize::get_primary_filter;
use crate::utils::{get_ordered_pages, load_pdf, save_pdf, zlib_compress};

#[derive(Debug, Deserialize)]
pub struct CompressOptions {
    /// "low" | "medium" | "high" | "custom"
    #[serde(default = "default_preset")]
    pub preset: String,
    /// Max image dimension (pixels) on longest side; 0 disables resizing
    #[serde(default)]
    pub max_image_dim: u32,
    /// JPEG quality 20..=95
    #[serde(default)]
    pub jpeg_quality: u8,
    #[serde(default)]
    pub strip_metadata: bool,
    #[serde(default = "default_true")]
    pub reencode_images: bool,
    #[serde(default = "default_true")]
    pub compress_streams: bool,
}

fn default_preset() -> String {
    "medium".into()
}
fn default_true() -> bool {
    true
}

#[derive(Debug, Serialize)]
pub struct CompressStats {
    pub original_bytes: usize,
    pub compressed_bytes: usize,
    pub saved_bytes: isize,
    pub savings_percent: f32,
    pub images_inspected: u32,
    pub images_reencoded: u32,
    pub streams_compressed: u32,
    pub objects_removed: u32,
}

/// 2. Compress PDF (Structural cleanup + Stream compression + Image downsampling & JPEG re-encoding)
pub fn compress_pdf(bytes: &[u8], options: &CompressOptions) -> PdfResult<(Vec<u8>, CompressStats)> {
    let original_bytes = bytes.len();
    let mut doc = load_pdf(bytes)?;

    let (max_dim, quality, strip_meta) = match options.preset.as_str() {
        "low" => (2200u32, 85u8, options.strip_metadata),
        "high" => (1000u32, 55u8, true),
        "custom" => (
            options.max_image_dim,
            options.jpeg_quality.clamp(20, 95),
            options.strip_metadata,
        ),
        _ => (1500u32, 72u8, options.strip_metadata), // medium
    };

    let mut images_inspected = 0u32;
    let mut images_reencoded = 0u32;
    let mut streams_compressed = 0u32;

    // Collect SMask object IDs so we don't convert alpha masks to lossy JPEG
    let mut smask_ids: HashSet<ObjectId> = HashSet::new();
    for obj in doc.objects.values() {
        if let Object::Stream(s) = obj {
            if let Ok(sm_ref) = s.dict.get(b"SMask").and_then(|o| o.as_reference()) {
                smask_ids.insert(sm_ref);
            }
            if let Ok(mask_ref) = s.dict.get(b"Mask").and_then(|o| o.as_reference()) {
                smask_ids.insert(mask_ref);
            }
        }
    }

    // Strip XMP metadata & Info if requested
    if strip_meta {
        doc.trailer.remove(b"Info");
        if let Ok(cat_id) = doc.trailer.get(b"Root").and_then(|o| o.as_reference()) {
            if let Ok(cat) = doc.get_dictionary_mut(cat_id) {
                cat.remove(b"Metadata");
            }
        }
    }

    let obj_ids: Vec<ObjectId> = doc.objects.keys().copied().collect();
    for id in obj_ids {
        let Some(Object::Stream(stream)) = doc.objects.get_mut(&id) else {
            continue;
        };

        let is_image = stream
            .dict
            .get(b"Subtype")
            .and_then(|o| o.as_name())
            .ok()
            == Some(b"Image");

        if is_image && options.reencode_images && !smask_ids.contains(&id) {
            images_inspected += 1;
            if let Some(reencoded) = try_reencode_image_stream(stream, max_dim, quality) {
                *stream = reencoded;
                images_reencoded += 1;
                continue;
            }
        }

        // Compress uncompressed non-image streams (content streams, fonts, etc.)
        if options.compress_streams && !is_image && !stream.dict.has(b"Filter") && stream.content.len() > 64 {
            if let Ok(compressed) = zlib_compress(&stream.content) {
                if compressed.len() < stream.content.len() {
                    stream.content = compressed;
                    stream.dict.set("Filter", Object::Name(b"FlateDecode".to_vec()));
                    stream
                        .dict
                        .set("Length", Object::Integer(stream.content.len() as i64));
                    streams_compressed += 1;
                }
            }
        }
    }

    // Prune orphaned/unreferenced objects
    let before_count = doc.objects.len();
    let pruned = doc.prune_objects();
    let objects_removed = pruned.len().max(before_count.saturating_sub(doc.objects.len())) as u32;

    if options.compress_streams {
        doc.compress();
    }

    let mut out_bytes = save_pdf(&mut doc)?;

    // Safety guarantee: if structural overhead made a tiny PDF slightly larger, only keep if smaller or user asked to strip metadata
    if out_bytes.len() > original_bytes && !strip_meta && images_reencoded == 0 {
        out_bytes = bytes.to_vec();
    }

    let compressed_bytes = out_bytes.len();
    let saved_bytes = original_bytes as isize - compressed_bytes as isize;
    let savings_percent = if original_bytes > 0 {
        (saved_bytes as f32 / original_bytes as f32) * 100.0
    } else {
        0.0
    };

    Ok((
        out_bytes,
        CompressStats {
            original_bytes,
            compressed_bytes,
            saved_bytes,
            savings_percent,
            images_inspected,
            images_reencoded,
            streams_compressed,
            objects_removed,
        },
    ))
}

fn try_reencode_image_stream(stream: &Stream, max_dim: u32, quality: u8) -> Option<Stream> {
    // Skip image masks or 1-bit monochrome scans
    if stream
        .dict
        .get(b"ImageMask")
        .and_then(|o| o.as_bool())
        .unwrap_or(false)
    {
        return None;
    }
    let w = stream.dict.get(b"Width").and_then(|o| o.as_i64()).ok()? as u32;
    let h = stream.dict.get(b"Height").and_then(|o| o.as_i64()).ok()? as u32;
    if w < 16 || h < 16 {
        return None;
    }
    let bpc = stream
        .dict
        .get(b"BitsPerComponent")
        .and_then(|o| o.as_i64())
        .unwrap_or(8);
    if bpc != 8 {
        return None;
    }

    let filter = get_primary_filter(&stream.dict);
    let decoded: DynamicImage = match filter.as_deref() {
        Some("DCTDecode") => image::load_from_memory(&stream.content).ok()?,
        Some("FlateDecode") | None => {
            let cs = stream
                .dict
                .get(b"ColorSpace")
                .and_then(|o| o.as_name())
                .ok()?;
            let raw = if filter.is_some() {
                stream.decompressed_content().ok()?
            } else {
                stream.content.clone()
            };
            match cs {
                b"DeviceRGB" => {
                    let expected = (w as usize) * (h as usize) * 3;
                    if raw.len() < expected {
                        return None;
                    }
                    let img = RgbImage::from_raw(w, h, raw[..expected].to_vec())?;
                    DynamicImage::ImageRgb8(img)
                }
                b"DeviceGray" => {
                    let expected = (w as usize) * (h as usize);
                    if raw.len() < expected {
                        return None;
                    }
                    let img = GrayImage::from_raw(w, h, raw[..expected].to_vec())?;
                    DynamicImage::ImageLuma8(img)
                }
                _ => return None,
            }
        }
        _ => return None,
    };

    let (mut new_w, mut new_h) = (decoded.width(), decoded.height());
    let processed = if max_dim > 0 && (new_w > max_dim || new_h > max_dim) {
        let resized = decoded.resize(max_dim, max_dim, FilterType::Triangle);
        new_w = resized.width();
        new_h = resized.height();
        resized
    } else {
        decoded
    };

    let is_gray = matches!(processed, DynamicImage::ImageLuma8(_));
    let mut jpeg_buf = Cursor::new(Vec::new());
    let mut encoder = JpegEncoder::new_with_quality(&mut jpeg_buf, quality);
    if is_gray {
        let gray = processed.to_luma8();
        encoder
            .encode(gray.as_raw(), new_w, new_h, image::ExtendedColorType::L8)
            .ok()?;
    } else {
        let rgb = processed.to_rgb8();
        encoder
            .encode(rgb.as_raw(), new_w, new_h, image::ExtendedColorType::Rgb8)
            .ok()?;
    }
    let new_bytes = jpeg_buf.into_inner();

    // Only accept re-encoded JPEG if it genuinely saves space
    if new_bytes.len() + 64 >= stream.content.len() {
        return None;
    }

    let mut new_dict = stream.dict.clone();
    new_dict.set("Width", Object::Integer(new_w as i64));
    new_dict.set("Height", Object::Integer(new_h as i64));
    new_dict.set("Filter", Object::Name(b"DCTDecode".to_vec()));
    new_dict.set(
        "ColorSpace",
        Object::Name(if is_gray {
            b"DeviceGray".to_vec()
        } else {
            b"DeviceRGB".to_vec()
        }),
    );
    new_dict.set("BitsPerComponent", Object::Integer(8));
    new_dict.set("Length", Object::Integer(new_bytes.len() as i64));
    new_dict.remove(b"DecodeParms");

    Some(Stream::new(new_dict, new_bytes))
}

#[derive(Debug, Serialize)]
pub struct SizeCategory {
    pub name: String,
    pub bytes: usize,
    pub percent: f32,
    pub object_count: u32,
}

#[derive(Debug, Serialize)]
pub struct LargeObjectInfo {
    pub object_id: String,
    pub category: String,
    pub subtype: String,
    pub bytes: usize,
    pub uncompressed_bytes: usize,
    pub filter: String,
    pub details: String,
}

#[derive(Debug, Serialize)]
pub struct PageSizeInfo {
    pub page_number: u32,
    pub bytes: usize,
    pub image_count: u32,
    pub width: f32,
    pub height: f32,
}

#[derive(Debug, Serialize)]
pub struct SizeAnalysisReport {
    pub total_bytes: usize,
    pub page_count: u32,
    pub object_count: usize,
    pub pdf_version: String,
    pub categories: Vec<SizeCategory>,
    pub pages: Vec<PageSizeInfo>,
    pub largest_objects: Vec<LargeObjectInfo>,
    pub recommendations: Vec<String>,
}

/// 3. PDF Size Analyzer
pub fn analyze_pdf_size(bytes: &[u8]) -> PdfResult<SizeAnalysisReport> {
    let doc = load_pdf(bytes)?;
    let ordered_pages = get_ordered_pages(&doc);

    // Identify content stream IDs and font stream IDs by traversing pages & fonts
    let mut content_ids: HashSet<ObjectId> = HashSet::new();
    let mut font_ids: HashSet<ObjectId> = HashSet::new();
    let mut metadata_ids: HashSet<ObjectId> = HashSet::new();
    let mut annot_ids: HashSet<ObjectId> = HashSet::new();

    if let Ok(info_id) = doc.trailer.get(b"Info").and_then(|o| o.as_reference()) {
        metadata_ids.insert(info_id);
    }
    if let Ok(cat) = doc.catalog() {
        if let Ok(meta_id) = cat.get(b"Metadata").and_then(|o| o.as_reference()) {
            metadata_ids.insert(meta_id);
        }
        if let Ok(af_id) = cat.get(b"AcroForm").and_then(|o| o.as_reference()) {
            annot_ids.insert(af_id);
        }
    }

    for (_, pid) in &ordered_pages {
        for cid in crate::utils::get_page_content_refs(&doc, *pid) {
            content_ids.insert(cid);
        }
        if let Ok(pdict) = doc.get_dictionary(*pid) {
            if let Ok(Object::Array(annots)) = pdict.get(b"Annots") {
                for a in annots {
                    if let Ok(aid) = a.as_reference() {
                        annot_ids.insert(aid);
                    }
                }
            }
        }
    }

    // Mark FontFile / FontFile2 / FontFile3 / FontDescriptor / ToUnicode references
    for (&id, obj) in &doc.objects {
        let dict_opt = match obj {
            Object::Dictionary(d) => Some(d),
            Object::Stream(s) => Some(&s.dict),
            _ => None,
        };
        if let Some(d) = dict_opt {
            let typ = d.get(b"Type").and_then(|o| o.as_name()).ok();
            if typ == Some(b"Font") || typ == Some(b"FontDescriptor") {
                font_ids.insert(id);
                for key in [
                    b"FontDescriptor".as_slice(),
                    b"FontFile",
                    b"FontFile2",
                    b"FontFile3",
                    b"ToUnicode",
                    b"DescendantFonts",
                ] {
                    if let Ok(v) = d.get(key) {
                        collect_direct_refs(v, &mut font_ids);
                    }
                }
            } else if typ == Some(b"Metadata") {
                metadata_ids.insert(id);
            } else if typ == Some(b"Annot") {
                annot_ids.insert(id);
            }
        }
    }

    let mut cat_bytes: HashMap<&'static str, (usize, u32)> = HashMap::new();
    let mut obj_sizes: HashMap<ObjectId, usize> = HashMap::new();
    let mut obj_is_image: HashSet<ObjectId> = HashSet::new();
    let mut largest: Vec<LargeObjectInfo> = Vec::new();
    let mut uncompressed_stream_count = 0u32;
    let mut large_image_count = 0u32;

    for (&id, obj) in &doc.objects {
        let size = estimate_object_bytes(obj);
        obj_sizes.insert(id, size);

        let (cat, subtype, uncomp, filter, details) = match obj {
            Object::Stream(s) => {
                let sub = s
                    .dict
                    .get(b"Subtype")
                    .and_then(|o| o.as_name())
                    .map(|n| String::from_utf8_lossy(n).to_string())
                    .unwrap_or_default();
                let typ = s
                    .dict
                    .get(b"Type")
                    .and_then(|o| o.as_name())
                    .map(|n| String::from_utf8_lossy(n).to_string())
                    .unwrap_or_default();
                let filt = get_primary_filter(&s.dict).unwrap_or_else(|| "None".into());
                if filt == "None" && s.content.len() > 256 && sub != "Image" {
                    uncompressed_stream_count += 1;
                }
                let uncomp_len = s
                    .decompressed_content()
                    .map(|v| v.len())
                    .unwrap_or(s.content.len());

                if sub == "Image" {
                    obj_is_image.insert(id);
                    let w = s.dict.get(b"Width").and_then(|o| o.as_i64()).unwrap_or(0);
                    let h = s.dict.get(b"Height").and_then(|o| o.as_i64()).unwrap_or(0);
                    if w > 1200 || h > 1200 || s.content.len() > 150_000 {
                        large_image_count += 1;
                    }
                    (
                        "Images",
                        "Image".into(),
                        uncomp_len,
                        filt,
                        format!("{w}x{h} px"),
                    )
                } else if font_ids.contains(&id) || sub == "Type1C" || sub == "CIDFontType0C" || sub == "OpenType" {
                    ("Fonts", if sub.is_empty() { "FontStream".into() } else { sub }, uncomp_len, filt, "Embedded font data".into())
                } else if metadata_ids.contains(&id) || typ == "Metadata" {
                    ("Metadata", "XMP Metadata".into(), uncomp_len, filt, "XML metadata stream".into())
                } else if content_ids.contains(&id) || sub == "Form" {
                    ("Content Streams", if sub == "Form" { "Form XObject".into() } else { "Page Content".into() }, uncomp_len, filt, "Vector & text operators".into())
                } else if annot_ids.contains(&id) {
                    ("Annotations & Forms", "Annotation Stream".into(), uncomp_len, filt, "Form/annotation appearance".into())
                } else {
                    ("Structure & Other", if typ.is_empty() { "Stream".into() } else { typ }, uncomp_len, filt, String::new())
                }
            }
            Object::Dictionary(d) => {
                let typ = d
                    .get(b"Type")
                    .and_then(|o| o.as_name())
                    .map(|n| String::from_utf8_lossy(n).to_string())
                    .unwrap_or_else(|_| "Dictionary".into());
                let c = if font_ids.contains(&id) {
                    "Fonts"
                } else if metadata_ids.contains(&id) {
                    "Metadata"
                } else if annot_ids.contains(&id) {
                    "Annotations & Forms"
                } else {
                    "Structure & Other"
                };
                (c, typ, size, "None".into(), String::new())
            }
            _ => ("Structure & Other", "Object".into(), size, "None".into(), String::new()),
        };

        let entry = cat_bytes.entry(cat).or_insert((0, 0));
        entry.0 += size;
        entry.1 += 1;

        if size >= 256 {
            largest.push(LargeObjectInfo {
                object_id: format!("{} {} R", id.0, id.1),
                category: cat.to_string(),
                subtype,
                bytes: size,
                uncompressed_bytes: uncomp,
                filter,
                details,
            });
        }
    }

    largest.sort_by(|a, b| b.bytes.cmp(&a.bytes));
    largest.truncate(20);

    // Account for PDF file-level overhead (xref table, trailer, object headers)
    let accounted: usize = cat_bytes.values().map(|(b, _)| *b).sum();
    let overhead = bytes.len().saturating_sub(accounted);
    if overhead > 0 {
        let entry = cat_bytes.entry("Structure & Other").or_insert((0, 0));
        entry.0 += overhead;
    }

    let total_f = bytes.len().max(1) as f32;
    let order = [
        "Images",
        "Fonts",
        "Content Streams",
        "Annotations & Forms",
        "Metadata",
        "Structure & Other",
    ];
    let categories: Vec<SizeCategory> = order
        .iter()
        .map(|&name| {
            let (b, cnt) = cat_bytes.get(name).copied().unwrap_or((0, 0));
            SizeCategory {
                name: name.to_string(),
                bytes: b,
                percent: (b as f32 / total_f) * 100.0,
                object_count: cnt,
            }
        })
        .collect();

    // Per-page breakdown (reachable objects from each page)
    let mut page_infos = Vec::with_capacity(ordered_pages.len());
    for (num, pid) in &ordered_pages {
        let mut reachable = HashSet::new();
        collect_page_reachable(&doc, *pid, &mut reachable, 0);
        let pbytes: usize = reachable.iter().filter_map(|id| obj_sizes.get(id)).sum();
        let img_cnt = reachable.iter().filter(|id| obj_is_image.contains(id)).count() as u32;
        let b = crate::utils::get_page_box(&doc, *pid);
        page_infos.push(PageSizeInfo {
            page_number: *num,
            bytes: pbytes,
            image_count: img_cnt,
            width: (b[2] - b[0]).abs(),
            height: (b[3] - b[1]).abs(),
        });
    }

    // Build actionable recommendations
    let mut recommendations = Vec::new();
    let img_pct = categories
        .iter()
        .find(|c| c.name == "Images")
        .map(|c| c.percent)
        .unwrap_or(0.0);
    if img_pct > 45.0 || large_image_count > 0 {
        recommendations.push(format!(
            "Images account for {img_pct:.1}% of total size ({large_image_count} large image(s)). Use Compress PDF (Medium or High) to downsample and re-encode."
        ));
    }
    if uncompressed_stream_count > 0 {
        recommendations.push(format!(
            "Found {uncompressed_stream_count} uncompressed stream(s). Structural Flate compression can reduce file size with zero quality loss."
        ));
    }
    let meta_bytes = categories
        .iter()
        .find(|c| c.name == "Metadata")
        .map(|c| c.bytes)
        .unwrap_or(0);
    if meta_bytes > 10_000 {
        recommendations.push(format!(
            "Metadata streams take {:.1} KB. Stripping XML metadata in Compress PDF or Edit Metadata will trim bloat.",
            meta_bytes as f32 / 1024.0
        ));
    }
    if recommendations.is_empty() {
        recommendations.push("This PDF is already compact and well-structured.".into());
    }

    Ok(SizeAnalysisReport {
        total_bytes: bytes.len(),
        page_count: ordered_pages.len() as u32,
        object_count: doc.objects.len(),
        pdf_version: doc.version.clone(),
        categories,
        pages: page_infos,
        largest_objects: largest,
        recommendations,
    })
}

fn collect_direct_refs(obj: &Object, out: &mut HashSet<ObjectId>) {
    match obj {
        Object::Reference(id) => {
            out.insert(*id);
        }
        Object::Array(arr) => {
            for item in arr {
                collect_direct_refs(item, out);
            }
        }
        _ => {}
    }
}

fn collect_page_reachable(
    doc: &Document,
    id: ObjectId,
    visited: &mut HashSet<ObjectId>,
    depth: usize,
) {
    if depth > 12 || !visited.insert(id) {
        return;
    }
    let Ok(obj) = doc.get_object(id) else {
        return;
    };
    fn walk(doc: &Document, obj: &Object, visited: &mut HashSet<ObjectId>, depth: usize) {
        match obj {
            Object::Reference(rid) => collect_page_reachable(doc, *rid, visited, depth + 1),
            Object::Array(arr) => {
                for item in arr {
                    walk(doc, item, visited, depth);
                }
            }
            Object::Dictionary(d) => {
                for (k, v) in d.iter() {
                    if k == b"Parent" || k == b"P" {
                        continue;
                    }
                    walk(doc, v, visited, depth);
                }
            }
            Object::Stream(s) => {
                for (k, v) in s.dict.iter() {
                    if k == b"Parent" || k == b"P" {
                        continue;
                    }
                    walk(doc, v, visited, depth);
                }
            }
            _ => {}
        }
    }
    walk(doc, obj, visited, depth);
}

fn estimate_object_bytes(obj: &Object) -> usize {
    match obj {
        Object::Stream(s) => s.content.len() + estimate_dict_bytes(&s.dict) + 32,
        Object::Dictionary(d) => estimate_dict_bytes(d) + 16,
        Object::Array(a) => a.iter().map(estimate_object_bytes).sum::<usize>() + 8,
        Object::String(b, _) => b.len() + 4,
        Object::Name(n) => n.len() + 2,
        _ => 12,
    }
}

fn estimate_dict_bytes(d: &lopdf::Dictionary) -> usize {
    d.iter()
        .map(|(k, v)| k.len() + 2 + estimate_object_bytes(v))
        .sum::<usize>()
        + 8
}
