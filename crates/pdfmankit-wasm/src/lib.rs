pub mod annotate;
pub mod creative;
pub mod error;
pub mod forms;
pub mod optimize;
pub mod organize;
pub mod utils;

use js_sys::{Array, Uint8Array};
use serde::Serialize;
use wasm_bindgen::prelude::*;

use crate::annotate::{
    BatesOptions, HeaderFooterOptions, InvertOptions, PageNumberOptions, PdfMetadata,
    WatermarkOptions,
};
use crate::creative::{HandwritingOptions, HandwritingToPdfOptions, StampThumbmarkOptions, ThumbmarkOptions};
use crate::error::PdfError;
use crate::forms::{EditPdfOptions, FillFormOptions, RedactOptions, SignPdfOptions};
use crate::optimize::CompressOptions;
use crate::organize::{
    AlternateMixOptions, CropResizeOptions, FlipOptions, MergeOptions, OrganizeItem,
    PagesPerSheetOptions, PdfToZipOptions, SplitOptions,
};

#[wasm_bindgen(start)]
pub fn init_panic_hook() {
    console_error_panic_hook::set_once();
}

#[wasm_bindgen]
pub fn engine_info() -> Result<JsValue, JsValue> {
    #[derive(Serialize)]
    struct Info<'a> {
        name: &'a str,
        version: &'a str,
        license: &'a str,
        features: usize,
    }
    to_js(&Info {
        name: "PdfManKit WASM Engine",
        version: env!("CARGO_PKG_VERSION"),
        license: "MIT (100% permissive open-source dependencies; zero GPL/AGPL/Ghostscript)",
        features: 27,
    })
}

fn to_js<T: Serialize>(val: &T) -> Result<JsValue, JsValue> {
    serde_wasm_bindgen::to_value(val).map_err(|e| JsValue::from_str(&e.to_string()))
}

fn parse_json<T: serde::de::DeserializeOwned>(json: &str) -> Result<T, JsValue> {
    if json.trim().is_empty() {
        serde_json::from_str("{}").map_err(|e| JsValue::from_str(&format!("Invalid options JSON: {e}")))
    } else {
        serde_json::from_str(json).map_err(|e| JsValue::from_str(&format!("Invalid options JSON: {e}")))
    }
}

fn js_array_to_buffers(files: &Array) -> Result<Vec<Vec<u8>>, JsValue> {
    let mut out = Vec::with_capacity(files.length() as usize);
    for i in 0..files.length() {
        let val = files.get(i);
        let arr = Uint8Array::new(&val);
        out.push(arr.to_vec());
    }
    Ok(out)
}

// ============================================================================
// Inspection & Metadata
// ============================================================================

#[wasm_bindgen]
pub fn inspect_pdf(pdf: &[u8]) -> Result<JsValue, JsValue> {
    let res = organize::inspect_pdf(pdf)?;
    to_js(&res)
}

#[wasm_bindgen]
pub fn get_metadata(pdf: &[u8]) -> Result<JsValue, JsValue> {
    let res = annotate::get_metadata(pdf)?;
    to_js(&res)
}

#[wasm_bindgen]
pub fn edit_metadata(pdf: &[u8], options_json: &str) -> Result<Vec<u8>, JsValue> {
    let opts: PdfMetadata = parse_json(options_json)?;
    Ok(annotate::edit_metadata(pdf, &opts)?)
}

// ============================================================================
// Organization & Structural Tools
// ============================================================================

/// 1. Merge PDFs (pass JS Array of Uint8Array)
#[wasm_bindgen]
pub fn merge_pdfs(files: &Array, options_json: &str) -> Result<Vec<u8>, JsValue> {
    let bufs = js_array_to_buffers(files)?;
    let refs: Vec<&[u8]> = bufs.iter().map(|b| b.as_slice()).collect();
    let opts: MergeOptions = parse_json(options_json)?;
    Ok(organize::merge_pdfs(&refs, &opts)?)
}

/// 2. Compress PDF -> returns { data: Uint8Array, stats: CompressStats }
#[wasm_bindgen]
pub fn compress_pdf(pdf: &[u8], options_json: &str) -> Result<JsValue, JsValue> {
    let opts: CompressOptions = parse_json(options_json)?;
    let (out_bytes, stats) = optimize::compress_pdf(pdf, &opts)?;
    let obj = js_sys::Object::new();
    let arr = Uint8Array::from(out_bytes.as_slice());
    js_sys::Reflect::set(&obj, &JsValue::from_str("data"), &arr)?;
    js_sys::Reflect::set(&obj, &JsValue::from_str("stats"), &to_js(&stats)?)?;
    Ok(obj.into())
}

/// 3. PDF Size Analyzer
#[wasm_bindgen]
pub fn analyze_pdf_size(pdf: &[u8]) -> Result<JsValue, JsValue> {
    let report = optimize::analyze_pdf_size(pdf)?;
    to_js(&report)
}

/// 4. Delete PDF Pages
#[wasm_bindgen]
pub fn delete_pages(pdf: &[u8], page_spec: &str) -> Result<Vec<u8>, JsValue> {
    Ok(organize::delete_pages(pdf, page_spec)?)
}

/// 5. Extract PDF Pages
#[wasm_bindgen]
pub fn extract_pages(pdf: &[u8], page_spec: &str) -> Result<Vec<u8>, JsValue> {
    Ok(organize::extract_pages(pdf, page_spec)?)
}

/// 6. Split PDF -> ZIP archive
#[wasm_bindgen]
pub fn split_pdf(pdf: &[u8], options_json: &str) -> Result<Vec<u8>, JsValue> {
    let opts: SplitOptions = parse_json(options_json)?;
    Ok(organize::split_pdf_to_zip(pdf, &opts)?)
}

/// 7. Alternate & Mix PDFs
#[wasm_bindgen]
pub fn alternate_mix_pdfs(files: &Array, options_json: &str) -> Result<Vec<u8>, JsValue> {
    let bufs = js_array_to_buffers(files)?;
    let refs: Vec<&[u8]> = bufs.iter().map(|b| b.as_slice()).collect();
    let opts: AlternateMixOptions = parse_json(options_json)?;
    Ok(organize::alternate_mix_pdfs(&refs, &opts)?)
}

/// 8. Pages Per Sheet (N-up)
#[wasm_bindgen]
pub fn pages_per_sheet(pdf: &[u8], options_json: &str) -> Result<Vec<u8>, JsValue> {
    let opts: PagesPerSheetOptions = parse_json(options_json)?;
    Ok(organize::pages_per_sheet(pdf, &opts)?)
}

/// 9. Flip / Mirror
#[wasm_bindgen]
pub fn flip_pages(pdf: &[u8], options_json: &str) -> Result<Vec<u8>, JsValue> {
    let opts: FlipOptions = parse_json(options_json)?;
    Ok(organize::flip_pages(pdf, &opts)?)
}

/// 10. Organize Pages
#[wasm_bindgen]
pub fn organize_pages(pdf: &[u8], items_json: &str) -> Result<Vec<u8>, JsValue> {
    let items: Vec<OrganizeItem> = serde_json::from_str(items_json)
        .map_err(|e| JsValue::from_str(&format!("Invalid organize items JSON: {e}")))?;
    Ok(organize::organize_pages(pdf, &items)?)
}

/// 11. Rotate PDF
#[wasm_bindgen]
pub fn rotate_pdf(pdf: &[u8], degrees: i32, page_range: &str) -> Result<Vec<u8>, JsValue> {
    Ok(organize::rotate_pdf(pdf, degrees, page_range)?)
}

/// 12. Crop & Resize
#[wasm_bindgen]
pub fn crop_resize_pdf(pdf: &[u8], options_json: &str) -> Result<Vec<u8>, JsValue> {
    let opts: CropResizeOptions = parse_json(options_json)?;
    Ok(organize::crop_resize_pdf(pdf, &opts)?)
}

/// 13. PDF to ZIP
#[wasm_bindgen]
pub fn pdf_to_zip(pdf: &[u8], options_json: &str) -> Result<Vec<u8>, JsValue> {
    let opts: PdfToZipOptions = parse_json(options_json)?;
    Ok(organize::pdf_to_zip(pdf, &opts)?)
}

// ============================================================================
// Edit, Forms, Signatures, Security & Annotations
// ============================================================================

/// 14a. Edit PDF (in-place existing text edits, free-positioned text, shapes, images, and ink strokes)
#[wasm_bindgen]
pub fn edit_pdf(
    pdf: &[u8],
    options_json: &str,
    images: Option<Array>,
) -> Result<Vec<u8>, JsValue> {
    let opts: EditPdfOptions = parse_json(options_json)?;
    let bufs = match images {
        Some(arr) => js_array_to_buffers(&arr)?,
        None => Vec::new(),
    };
    let refs: Vec<&[u8]> = bufs.iter().map(|b| b.as_slice()).collect();
    Ok(forms::edit_pdf(pdf, &opts, &refs)?)
}

/// 14b. Sign PDF (drawn/uploaded signature image or typed signature)
#[wasm_bindgen]
pub fn sign_pdf(
    pdf: &[u8],
    options_json: &str,
    signature_image: Option<Vec<u8>>,
) -> Result<Vec<u8>, JsValue> {
    let opts: SignPdfOptions = parse_json(options_json)?;
    Ok(forms::sign_pdf(pdf, &opts, signature_image.as_deref())?)
}

/// 15a. Inspect PDF Form Fields
#[wasm_bindgen]
pub fn inspect_form_fields(pdf: &[u8]) -> Result<JsValue, JsValue> {
    let fields = forms::inspect_form_fields(pdf)?;
    to_js(&fields)
}

/// 15b. Fill PDF Form
#[wasm_bindgen]
pub fn fill_pdf_form(pdf: &[u8], options_json: &str) -> Result<Vec<u8>, JsValue> {
    let opts: FillFormOptions = parse_json(options_json)?;
    Ok(forms::fill_pdf_form(pdf, &opts)?)
}

/// 16. Redact PDF
#[wasm_bindgen]
pub fn redact_pdf(pdf: &[u8], options_json: &str) -> Result<Vec<u8>, JsValue> {
    let opts: RedactOptions = parse_json(options_json)?;
    Ok(forms::redact_pdf(pdf, &opts)?)
}

/// 17. Add Watermark (text or image)
#[wasm_bindgen]
pub fn add_watermark(
    pdf: &[u8],
    options_json: &str,
    image_bytes: Option<Vec<u8>>,
) -> Result<Vec<u8>, JsValue> {
    let opts: WatermarkOptions = parse_json(options_json)?;
    Ok(annotate::add_watermark(pdf, &opts, image_bytes.as_deref())?)
}

/// 18. Page Numbers
#[wasm_bindgen]
pub fn add_page_numbers(pdf: &[u8], options_json: &str) -> Result<Vec<u8>, JsValue> {
    let opts: PageNumberOptions = parse_json(options_json)?;
    Ok(annotate::add_page_numbers(pdf, &opts)?)
}

/// 19. Bates Numbering
#[wasm_bindgen]
pub fn add_bates_numbering(pdf: &[u8], options_json: &str) -> Result<Vec<u8>, JsValue> {
    let opts: BatesOptions = parse_json(options_json)?;
    Ok(annotate::add_bates_numbering(pdf, &opts)?)
}

/// 20. Headers & Footers
#[wasm_bindgen]
pub fn add_headers_footers(pdf: &[u8], options_json: &str) -> Result<Vec<u8>, JsValue> {
    let opts: HeaderFooterOptions = parse_json(options_json)?;
    Ok(annotate::add_headers_footers(pdf, &opts)?)
}

/// 21. Flatten PDF
#[wasm_bindgen]
pub fn flatten_pdf(pdf: &[u8]) -> Result<Vec<u8>, JsValue> {
    Ok(forms::flatten_pdf(pdf)?)
}

/// 23. Invert PDF Colours
#[wasm_bindgen]
pub fn invert_pdf_colours(pdf: &[u8], options_json: &str) -> Result<Vec<u8>, JsValue> {
    let opts: InvertOptions = parse_json(options_json)?;
    Ok(annotate::invert_pdf_colours(pdf, &opts)?)
}

// ============================================================================
// Creative, Handwriting & Thumbmark Tools
// ============================================================================

/// 24. PDF to Handwriting
#[wasm_bindgen]
pub fn pdf_to_handwriting(pdf: &[u8], options_json: &str) -> Result<Vec<u8>, JsValue> {
    let opts: HandwritingOptions = parse_json(options_json)?;
    Ok(creative::pdf_to_handwriting(pdf, &opts)?)
}

/// 25. Text to Handwriting
#[wasm_bindgen]
pub fn text_to_handwriting(text: &str, options_json: &str) -> Result<Vec<u8>, JsValue> {
    let opts: HandwritingOptions = parse_json(options_json)?;
    Ok(creative::text_to_handwriting(text, &opts)?)
}

/// 26a. Thumbmark Maker -> Transparent PNG preview/download
#[wasm_bindgen]
pub fn generate_thumbmark_png(options_json: &str) -> Result<Vec<u8>, JsValue> {
    let opts: ThumbmarkOptions = parse_json(options_json)?;
    Ok(creative::generate_thumbmark_png(&opts)?)
}

/// 26b. Thumbmark Maker -> Standalone PDF
#[wasm_bindgen]
pub fn create_thumbmark_pdf(options_json: &str) -> Result<Vec<u8>, JsValue> {
    let opts: ThumbmarkOptions = parse_json(options_json)?;
    Ok(creative::create_thumbmark_pdf(&opts)?)
}

/// 26c. Thumbmark Maker -> Stamp onto existing PDF
#[wasm_bindgen]
pub fn stamp_thumbmark_on_pdf(
    pdf: &[u8],
    options_json: &str,
    custom_image: Option<Vec<u8>>,
) -> Result<Vec<u8>, JsValue> {
    let opts: StampThumbmarkOptions = parse_json(options_json)?;
    Ok(creative::stamp_thumbmark_on_pdf(pdf, &opts, custom_image.as_deref())?)
}

/// 27. Handwriting to PDF (pass JS Array of image Uint8Arrays and/or drawn_pages in options_json)
#[wasm_bindgen]
pub fn handwriting_to_pdf(images: &Array, options_json: &str) -> Result<Vec<u8>, JsValue> {
    let bufs = js_array_to_buffers(images)?;
    let refs: Vec<&[u8]> = bufs.iter().map(|b| b.as_slice()).collect();
    let opts: HandwritingToPdfOptions = parse_json(options_json)?;
    Ok(creative::handwriting_to_pdf(&refs, &opts)?)
}

/// Utility: Create a clean multi-page sample PDF (with optional AcroForm fields & image) for testing/demos
#[wasm_bindgen]
pub fn create_sample_pdf(page_count: u32, with_form: bool) -> Result<Vec<u8>, JsValue> {
    Ok(build_sample_pdf(page_count.clamp(1, 20), with_form).map_err(JsValue::from)?)
}

pub fn build_sample_pdf(page_count: u32, with_form: bool) -> Result<Vec<u8>, PdfError> {
    use lopdf::{dictionary, Object, StringFormat};
    let (mut doc, cat_id, pages_id) = utils::new_empty_document();
    let mut page_ids = Vec::new();
    let mut form_field_ids = Vec::new();

    for p in 1..=page_count {
        let page_id = doc.add_object(dictionary! {
            "Type" => "Page",
            "Parent" => Object::Reference(pages_id),
            "MediaBox" => vec![
                Object::Real(0.0),
                Object::Real(0.0),
                Object::Real(595.28),
                Object::Real(841.89),
            ],
            "Resources" => dictionary! {},
        });

        let font_b = utils::ensure_page_font(&mut doc, page_id, "Helvetica-Bold")?;
        let font_r = utils::ensure_page_font(&mut doc, page_id, "Helvetica")?;

        let ops = format!(
            "q\n0.12 0.22 0.45 rg BT /{font_b} 22 Tf 1 0 0 1 56 760 Tm (PdfManKit Sample Document - Page {p}) Tj ET\n\
             0.22 0.26 0.34 rg BT /{font_r} 12 Tf 1 0 0 1 56 720 Tm (100% Permissive Rust + WebAssembly PDF Engine.) Tj ET\n\
             0.22 0.26 0.34 rg BT /{font_r} 11 Tf 1 0 0 1 56 696 Tm (Confidential code: SECRET-2026-ALPHA for testing Redact PDF.) Tj ET\n\
             0.85 0.90 0.96 rg 56 610 480 60 re f\n\
             0.18 0.32 0.58 rg BT /{font_r} 11 Tf 1 0 0 1 70 636 Tm (This sample PDF works with Merge, Split, Compress, Watermark, Bates, Sign, and Handwriting.) Tj ET\nQ\n"
        );
        utils::inject_page_content(&mut doc, page_id, ops.as_bytes(), false)?;

        if with_form && p == 1 {
            let name_field = doc.add_object(dictionary! {
                "Type" => "Annot",
                "Subtype" => "Widget",
                "FT" => "Tx",
                "T" => Object::String(b"FullName".to_vec(), StringFormat::Literal),
                "V" => Object::String(b"".to_vec(), StringFormat::Literal),
                "Rect" => vec![
                    Object::Real(160.0),
                    Object::Real(530.0),
                    Object::Real(440.0),
                    Object::Real(554.0),
                ],
                "P" => Object::Reference(page_id),
                "DA" => Object::String(b"/Helv 11 Tf 0 g".to_vec(), StringFormat::Literal),
            });
            let email_field = doc.add_object(dictionary! {
                "Type" => "Annot",
                "Subtype" => "Widget",
                "FT" => "Tx",
                "T" => Object::String(b"Email".to_vec(), StringFormat::Literal),
                "V" => Object::String(b"".to_vec(), StringFormat::Literal),
                "Rect" => vec![
                    Object::Real(160.0),
                    Object::Real(492.0),
                    Object::Real(440.0),
                    Object::Real(516.0),
                ],
                "P" => Object::Reference(page_id),
                "DA" => Object::String(b"/Helv 11 Tf 0 g".to_vec(), StringFormat::Literal),
            });
            let agree_field = doc.add_object(dictionary! {
                "Type" => "Annot",
                "Subtype" => "Widget",
                "FT" => "Btn",
                "T" => Object::String(b"AgreeTerms".to_vec(), StringFormat::Literal),
                "V" => "Off",
                "AS" => "Off",
                "Rect" => vec![
                    Object::Real(160.0),
                    Object::Real(456.0),
                    Object::Real(178.0),
                    Object::Real(474.0),
                ],
                "P" => Object::Reference(page_id),
            });
            form_field_ids.extend([name_field, email_field, agree_field]);

            if let Ok(pd) = doc.get_dictionary_mut(page_id) {
                pd.set(
                    "Annots",
                    Object::Array(
                        form_field_ids
                            .iter()
                            .map(|&id| Object::Reference(id))
                            .collect(),
                    ),
                );
            }
            let form_labels = format!(
                "q\n0.15 0.20 0.28 rg\n\
                 BT /{font_r} 11 Tf 1 0 0 1 56 538 Tm (Full Name:) Tj ET\n\
                 BT /{font_r} 11 Tf 1 0 0 1 56 500 Tm (Email Address:) Tj ET\n\
                 BT /{font_r} 11 Tf 1 0 0 1 186 460 Tm (I agree to the terms) Tj ET\n\
                 0.7 w 0.65 0.70 0.78 RG 160 530 280 24 re S 160 492 280 24 re S 160 456 18 18 re S\nQ\n"
            );
            utils::inject_page_content(&mut doc, page_id, form_labels.as_bytes(), false)?;
        }

        page_ids.push(page_id);
    }

    utils::finalize_pages_tree(&mut doc, pages_id, &page_ids)?;

    if !form_field_ids.is_empty() {
        let acro_id = doc.add_object(dictionary! {
            "Fields" => Object::Array(form_field_ids.iter().map(|&id| Object::Reference(id)).collect()),
            "NeedAppearances" => Object::Boolean(true),
        });
        if let Ok(cat) = doc.get_dictionary_mut(cat_id) {
            cat.set("AcroForm", Object::Reference(acro_id));
        }
    }

    // Add metadata
    let info_id = doc.add_object(dictionary! {
        "Title" => Object::String(b"PdfManKit Sample".to_vec(), StringFormat::Literal),
        "Author" => Object::String(b"PdfManKit".to_vec(), StringFormat::Literal),
        "Producer" => Object::String(b"PdfManKit WASM Engine (MIT)".to_vec(), StringFormat::Literal),
    });
    doc.trailer.set("Info", Object::Reference(info_id));

    utils::save_pdf(&mut doc)
}

#[cfg(test)]
mod tests {
    use super::*;
    use image::ImageEncoder;
    use std::collections::HashMap;
    use std::io::Cursor;

    fn sample_png_bytes() -> Vec<u8> {
        creative::generate_thumbmark_png(&serde_json::from_str("{}").unwrap()).unwrap()
    }

    #[test]
    fn test_all_organize_and_structural_features() {
        let pdf_a = build_sample_pdf(3, false).unwrap();
        let pdf_b = build_sample_pdf(2, false).unwrap();

        // Inspect
        let info = organize::inspect_pdf(&pdf_a).unwrap();
        assert_eq!(info.page_count, 3);

        // 1. Merge PDFs
        let merged = organize::merge_pdfs(&[&pdf_a, &pdf_b], &MergeOptions::default()).unwrap();
        assert_eq!(organize::inspect_pdf(&merged).unwrap().page_count, 5);

        // 4. Delete Pages
        let deleted = organize::delete_pages(&merged, "2, 4").unwrap();
        assert_eq!(organize::inspect_pdf(&deleted).unwrap().page_count, 3);

        // 5. Extract Pages
        let extracted = organize::extract_pages(&merged, "1, 3-5").unwrap();
        assert_eq!(organize::inspect_pdf(&extracted).unwrap().page_count, 4);

        // 6. Split PDF -> ZIP
        let split_opts: SplitOptions = serde_json::from_str(r#"{"mode":"every_n","every_n":2}"#).unwrap();
        let split_zip = organize::split_pdf_to_zip(&merged, &split_opts).unwrap();
        let archive = zip::ZipArchive::new(Cursor::new(split_zip)).unwrap();
        assert_eq!(archive.len(), 3); // 5 pages split by 2 -> 3 files

        // 7. Alternate & Mix
        let mix_opts: AlternateMixOptions = serde_json::from_str(r#"{"reverse_flags":[false,true],"step":1}"#).unwrap();
        let mixed = organize::alternate_mix_pdfs(&[&pdf_a, &pdf_b], &mix_opts).unwrap();
        assert_eq!(organize::inspect_pdf(&mixed).unwrap().page_count, 5);

        // 8. Pages Per Sheet (4-up)
        let nup_opts: PagesPerSheetOptions = serde_json::from_str(r#"{"pages_per_sheet":4,"draw_border":true}"#).unwrap();
        let nup = organize::pages_per_sheet(&merged, &nup_opts).unwrap();
        assert_eq!(organize::inspect_pdf(&nup).unwrap().page_count, 2); // 5 pages -> 2 sheets

        // 9. Flip / Mirror
        let flip_opts: FlipOptions = serde_json::from_str(r#"{"direction":"horizontal"}"#).unwrap();
        let flipped = organize::flip_pages(&pdf_a, &flip_opts).unwrap();
        assert_eq!(organize::inspect_pdf(&flipped).unwrap().page_count, 3);

        // 10. Organize Pages
        let org_items = vec![
            OrganizeItem { page: 3, rotation: 90 },
            OrganizeItem { page: 1, rotation: 180 },
            OrganizeItem { page: 1, rotation: 0 },
        ];
        let organized = organize::organize_pages(&pdf_a, &org_items).unwrap();
        let org_info = organize::inspect_pdf(&organized).unwrap();
        assert_eq!(org_info.page_count, 3);
        assert_eq!(org_info.pages[0].rotation, 90);
        assert_eq!(org_info.pages[1].rotation, 180);

        // 11. Rotate PDF
        let rotated = organize::rotate_pdf(&pdf_a, 90, "1, 3").unwrap();
        let rot_info = organize::inspect_pdf(&rotated).unwrap();
        assert_eq!(rot_info.pages[0].rotation, 90);
        assert_eq!(rot_info.pages[1].rotation, 0);
        assert_eq!(rot_info.pages[2].rotation, 90);

        // 12. Crop & Resize
        let cr_opts: CropResizeOptions = serde_json::from_str(
            r#"{"crop_top":20,"crop_bottom":20,"target_size":"letter","scale_mode":"fit"}"#,
        ).unwrap();
        let resized = organize::crop_resize_pdf(&pdf_a, &cr_opts).unwrap();
        let r_info = organize::inspect_pdf(&resized).unwrap();
        assert!((r_info.pages[0].width - 612.0).abs() < 1.0);
        assert!((r_info.pages[0].height - 792.0).abs() < 1.0);

        // 13. PDF to ZIP
        let zip_opts: PdfToZipOptions = serde_json::from_str(r#"{"mode":"both"}"#).unwrap();
        let zbytes = organize::pdf_to_zip(&pdf_a, &zip_opts).unwrap();
        let zarchive = zip::ZipArchive::new(Cursor::new(zbytes)).unwrap();
        assert!(zarchive.len() >= 4); // 3 pages + manifest.json
    }

    #[test]
    fn test_compress_and_size_analyzer() {
        // Create a PDF containing an uncompressed/high-res image so compression genuinely shrinks it
        let mut raw_rgb = vec![0u8; 400 * 400 * 3];
        for y in 0..400 {
            for x in 0..400 {
                let i = (y * 400 + x) * 3;
                raw_rgb[i] = ((x * 255) / 400) as u8;
                raw_rgb[i + 1] = ((y * 255) / 400) as u8;
                raw_rgb[i + 2] = (((x + y) * 127) / 400) as u8;
            }
        }
        let mut png_bytes = Vec::new();
        image::codecs::png::PngEncoder::new(&mut png_bytes)
            .write_image(&raw_rgb, 400, 400, image::ExtendedColorType::Rgb8)
            .unwrap();

        let hw_opts: HandwritingToPdfOptions = serde_json::from_str(r#"{"enhance_mode":"none"}"#).unwrap();
        let img_pdf = creative::handwriting_to_pdf(&[&png_bytes], &hw_opts).unwrap();

        // 3. Size Analyzer
        let report = optimize::analyze_pdf_size(&img_pdf).unwrap();
        assert_eq!(report.page_count, 1);
        assert!(report.total_bytes > 0);
        assert!(report.categories.iter().any(|c| c.name == "Images" && c.bytes > 0));

        // 2. Compress PDF
        let comp_opts: CompressOptions = serde_json::from_str(r#"{"preset":"high"}"#).unwrap();
        let (compressed, stats) = optimize::compress_pdf(&img_pdf, &comp_opts).unwrap();
        assert!(compressed.len() < img_pdf.len(), "Expected compressed PDF to shrink");
        assert!(stats.images_reencoded >= 1);
    }

    #[test]
    fn test_annotate_forms_redact_flatten_invert() {
        let pdf = build_sample_pdf(2, true).unwrap();

        // 15. Inspect & Fill PDF Form
        let fields = forms::inspect_form_fields(&pdf).unwrap();
        assert_eq!(fields.len(), 3);
        let mut values = HashMap::new();
        values.insert("FullName".into(), "Jane Doe".into());
        values.insert("Email".into(), "jane@example.com".into());
        values.insert("AgreeTerms".into(), "true".into());
        let filled = forms::fill_pdf_form(&pdf, &FillFormOptions { values, flatten: false }).unwrap();
        let fields_after = forms::inspect_form_fields(&filled).unwrap();
        assert_eq!(fields_after.iter().find(|f| f.name == "FullName").unwrap().value, "Jane Doe");

        // 21. Flatten PDF
        let flattened = forms::flatten_pdf(&filled).unwrap();
        assert!(!organize::inspect_pdf(&flattened).unwrap().has_forms);

        // 14a. Edit PDF (in-place existing text replacement + free text + shapes + embedded images + ink)
        let sig_png = sample_png_bytes();
        let edit_opts: EditPdfOptions = serde_json::from_str(
            r##"{
                "text_edits": [{
                    "page": 1,
                    "orig_x": 54, "orig_y": 714, "orig_width": 320, "orig_height": 18,
                    "x": 56, "baseline_y": 720,
                    "original_text": "100% Permissive Rust + WebAssembly PDF Engine.",
                    "new_text": "Edited Live In-Place By PdfManKit Studio!",
                    "font_size": 12, "font": "Helvetica-Bold", "color": "#1d4ed8", "bg_color": "#ffffff"
                }],
                "texts": [{"page": 1, "x": 60, "y": 380, "text": "Reviewed & Approved"}],
                "shapes": [
                    {"page": 1, "kind": "highlight", "x": 54, "y": 750, "width": 220, "height": 24},
                    {"page": 1, "kind": "ellipse", "x": 320, "y": 340, "width": 110, "height": 60, "color": "#2563eb", "filled": false},
                    {"page": 1, "kind": "arrow", "x": 200, "y": 380, "width": 100, "height": 40, "color": "#dc2626"}
                ],
                "images": [{"page": 1, "x": 420, "y": 240, "width": 80, "height": 80, "image_index": 0, "opacity": 0.9}],
                "strokes": [{"page": 1, "points": [[60, 300], [120, 315], [180, 305]]}]
            }"##,
        ).unwrap();
        let edited = forms::edit_pdf(&flattened, &edit_opts, &[&sig_png]).unwrap();
        let edited_doc = utils::load_pdf(&edited).unwrap();
        let edited_text = utils::extract_page_text(&edited_doc, 1);
        assert!(edited_text.contains("Edited Live In-Place By PdfManKit Studio!"), "New edited text should be present");
        assert!(!edited_text.contains("100% Permissive Rust + WebAssembly PDF Engine."), "Original replaced text should be scrubbed from content stream");
        assert!(edited_text.contains("Reviewed & Approved"), "Added text box should be present");
        let sign_opts: SignPdfOptions = serde_json::from_str(
            r#"{"page_range":"1","signer_name":"Jane Doe","date_text":"2026-12-04","show_border":true}"#,
        ).unwrap();
        let signed = forms::sign_pdf(&edited, &sign_opts, Some(&sig_png)).unwrap();
        assert_eq!(organize::inspect_pdf(&signed).unwrap().page_count, 2);

        // 16. Redact PDF (text term scrubbing + redaction box)
        let redact_opts: RedactOptions = serde_json::from_str(
            r#"{"text_terms":["SECRET-2026-ALPHA"],"rects":[{"page":1,"x":50,"y":685,"width":240,"height":22,"label":"REDACTED"}],"strip_metadata":true}"#,
        ).unwrap();
        let redacted = forms::redact_pdf(&pdf, &redact_opts).unwrap();
        let doc_red = utils::load_pdf(&redacted).unwrap();
        let text_after = utils::extract_page_text(&doc_red, 1);
        assert!(!text_after.contains("SECRET-2026-ALPHA"), "Redacted secret should not remain in content stream");

        // 17. Watermark
        let wm_opts: WatermarkOptions = serde_json::from_str(
            r#"{"kind":"text","text":"CONFIDENTIAL","position":"tile","opacity":0.25}"#,
        ).unwrap();
        let wm = annotate::add_watermark(&pdf, &wm_opts, None).unwrap();
        assert_eq!(organize::inspect_pdf(&wm).unwrap().page_count, 2);

        // 18. Page Numbers
        let pn_opts: PageNumberOptions = serde_json::from_str(r#"{"template":"Page {page} of {total}"}"#).unwrap();
        let pn = annotate::add_page_numbers(&pdf, &pn_opts).unwrap();
        assert_eq!(organize::inspect_pdf(&pn).unwrap().page_count, 2);

        // 19. Bates Numbering
        let bates_opts: BatesOptions = serde_json::from_str(r#"{"prefix":"CASE-","start_number":100,"digits":6}"#).unwrap();
        let bates = annotate::add_bates_numbering(&pdf, &bates_opts).unwrap();
        assert_eq!(organize::inspect_pdf(&bates).unwrap().page_count, 2);

        // 20. Headers & Footers
        let hf_opts: HeaderFooterOptions = serde_json::from_str(
            r#"{"header_left":"PdfManKit","header_right":"{date}","footer_center":"{page}/{total}","draw_divider":true,"date_text":"2026-12-04"}"#,
        ).unwrap();
        let hf = annotate::add_headers_footers(&pdf, &hf_opts).unwrap();
        assert_eq!(organize::inspect_pdf(&hf).unwrap().page_count, 2);

        // 22. Edit Metadata
        let meta_before = annotate::get_metadata(&pdf).unwrap();
        assert_eq!(meta_before.title, "PdfManKit Sample");
        let new_meta: PdfMetadata = serde_json::from_str(
            r#"{"title":"Updated Title","author":"Alice","subject":"Testing","strip_xmp":true}"#,
        ).unwrap();
        let updated = annotate::edit_metadata(&pdf, &new_meta).unwrap();
        let meta_after = annotate::get_metadata(&updated).unwrap();
        assert_eq!(meta_after.title, "Updated Title");
        assert_eq!(meta_after.author, "Alice");

        // 23. Invert PDF Colours (both blend and deep modes)
        let inv_blend = annotate::invert_pdf_colours(&pdf, &serde_json::from_str(r#"{"mode":"blend"}"#).unwrap()).unwrap();
        let inv_deep = annotate::invert_pdf_colours(&pdf, &serde_json::from_str(r#"{"mode":"deep"}"#).unwrap()).unwrap();
        assert_eq!(organize::inspect_pdf(&inv_blend).unwrap().page_count, 2);
        assert_eq!(organize::inspect_pdf(&inv_deep).unwrap().page_count, 2);
    }

    #[test]
    fn test_creative_handwriting_and_thumbmark() {
        let sample_pdf = build_sample_pdf(2, false).unwrap();

        // 24. PDF to Handwriting
        let hw_opts: HandwritingOptions = serde_json::from_str(
            r#"{"style":"casual_cursive","paper_style":"ruled","show_page_numbers":true}"#,
        ).unwrap();
        let pdf_hw = creative::pdf_to_handwriting(&sample_pdf, &hw_opts).unwrap();
        assert_eq!(organize::inspect_pdf(&pdf_hw).unwrap().page_count, 2);

        // 25. Text to Handwriting
        let text_hw = creative::text_to_handwriting(
            "Dear Reader,\n\nPdfManKit converts typed notes into crisp procedural vector handwriting right inside WebAssembly with zero external GPL dependencies!\n\nBest regards,\nPdfManKit 2026",
            &hw_opts,
        ).unwrap();
        assert_eq!(organize::inspect_pdf(&text_hw).unwrap().page_count, 1);

        // 26. Thumbmark Maker (PNG, standalone PDF, and stamp onto PDF)
        let tm_opts: ThumbmarkOptions = serde_json::from_str(
            r##"{"pattern":"loop","ink_color":"#1e3a8a","seed":999,"label":"Applicant Right Thumb"}"##,
        ).unwrap();
        let png = creative::generate_thumbmark_png(&tm_opts).unwrap();
        assert!(png.starts_with(&[0x89, b'P', b'N', b'G']));
        let tm_pdf = creative::create_thumbmark_pdf(&tm_opts).unwrap();
        assert_eq!(organize::inspect_pdf(&tm_pdf).unwrap().page_count, 1);
        let stamp_opts: StampThumbmarkOptions = serde_json::from_str(
            r#"{"pattern":"whorl","page_range":"last","show_box":true,"label":"Verified"}"#,
        ).unwrap();
        let stamped = creative::stamp_thumbmark_on_pdf(&sample_pdf, &stamp_opts, None).unwrap();
        assert_eq!(organize::inspect_pdf(&stamped).unwrap().page_count, 2);

        // 27. Handwriting to PDF (both scanned image & drawn vector strokes)
        let h2p_opts: HandwritingToPdfOptions = serde_json::from_str(
            r##"{"enhance_mode":"clean_scan","add_page_numbers":true,"drawn_pages":[{"width":600,"height":800,"strokes":[{"points":[[40,80],[120,90],[200,85]],"color":"#1d4ed8","stroke_width":2.5}]}]}"##,
        ).unwrap();
        let h2p = creative::handwriting_to_pdf(&[&png], &h2p_opts).unwrap();
        assert_eq!(organize::inspect_pdf(&h2p).unwrap().page_count, 2);
    }
}
