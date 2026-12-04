use std::fmt;
use wasm_bindgen::JsValue;

#[derive(Debug)]
pub enum PdfError {
    InvalidPdf(String),
    InvalidInput(String),
    PageOutOfRange(String),
    Image(String),
    Zip(String),
    Internal(String),
}

impl fmt::Display for PdfError {
    fn fmt(&self, f: &mut fmt::Formatter<'_>) -> fmt::Result {
        match self {
            PdfError::InvalidPdf(msg) => write!(f, "Invalid PDF: {msg}"),
            PdfError::InvalidInput(msg) => write!(f, "Invalid input: {msg}"),
            PdfError::PageOutOfRange(msg) => write!(f, "Page out of range: {msg}"),
            PdfError::Image(msg) => write!(f, "Image error: {msg}"),
            PdfError::Zip(msg) => write!(f, "ZIP error: {msg}"),
            PdfError::Internal(msg) => write!(f, "Internal error: {msg}"),
        }
    }
}

impl std::error::Error for PdfError {}

impl From<lopdf::Error> for PdfError {
    fn from(err: lopdf::Error) -> Self {
        PdfError::InvalidPdf(err.to_string())
    }
}

impl From<std::io::Error> for PdfError {
    fn from(err: std::io::Error) -> Self {
        PdfError::Internal(err.to_string())
    }
}

impl From<image::ImageError> for PdfError {
    fn from(err: image::ImageError) -> Self {
        PdfError::Image(err.to_string())
    }
}

impl From<zip::result::ZipError> for PdfError {
    fn from(err: zip::result::ZipError) -> Self {
        PdfError::Zip(err.to_string())
    }
}

impl From<serde_json::Error> for PdfError {
    fn from(err: serde_json::Error) -> Self {
        PdfError::InvalidInput(err.to_string())
    }
}

impl From<PdfError> for JsValue {
    fn from(err: PdfError) -> Self {
        JsValue::from_str(&err.to_string())
    }
}

pub type PdfResult<T> = Result<T, PdfError>;
