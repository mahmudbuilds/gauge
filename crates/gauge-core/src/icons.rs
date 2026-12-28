//! Native Windows `.exe` icon extraction into cached `data:image/png;base64,...` URLs.
//!
//! Educational note — why `ExtractIconExW` instead of `SHGetFileInfoW`?
//! - `ExtractIconExW` only returns icons that are *actually embedded* inside the executable.
//! - Branded desktop apps (Chrome, Edge, VS Code, Discord, Spotify, Explorer, Steam, etc.)
//!   return their real crisp 32x32 icon.
//! - Headless system utilities (`svchost.exe`, `conhost.exe`, etc.) with no custom icon return
//!   `None`, so the UI can render a clean monochrome monogram instead of dozens of identical
//!   generic Windows placeholder boxes.

use std::collections::HashMap;

use base64::Engine as _;
use base64::engine::general_purpose::STANDARD as BASE64;

/// In-memory cache of extracted application icons keyed by normalized `app_id`.
///
/// Storing `Option<String>` caches misses too, so Gauge never re-reads disk/GDI
/// for executables that don't embed an icon.
#[derive(Debug, Default)]
pub struct IconCache {
    entries: HashMap<String, Option<String>>,
}

impl IconCache {
    pub fn new() -> Self {
        Self::default()
    }

    /// Resolves icons for a batch of `(app_id, exe_path)` pairs, returning only apps
    /// that have an extractable icon as `app_id -> "data:image/png;base64,..."`.
    pub fn get_or_extract_batch(&mut self, pairs: &[(String, String)]) -> HashMap<String, String> {
        let mut out = HashMap::new();
        for (app_id, exe_path) in pairs {
            let icon = self
                .entries
                .entry(app_id.clone())
                .or_insert_with(|| extract_icon_data_url(exe_path));
            if let Some(url) = icon {
                out.insert(app_id.clone(), url.clone());
            }
        }
        out
    }

    pub fn len(&self) -> usize {
        self.entries.len()
    }

    pub fn is_empty(&self) -> bool {
        self.entries.is_empty()
    }
}

/// Extracts the primary embedded icon from a Windows executable as a PNG data URL.
pub fn extract_icon_data_url(exe_path: &str) -> Option<String> {
    #[cfg(windows)]
    {
        win_icons::extract_exe_icon_png(exe_path)
    }

    #[cfg(not(windows))]
    {
        let _ = exe_path;
        None
    }
}

/// Converts top-down 32-bit BGRA bitmap bytes (and an optional monochrome mask in 32-bit BGRA)
/// into a compact RGBA PNG encoded as `data:image/png;base64,...`.
pub fn bgra_to_png_data_url(
    width: u32,
    height: u32,
    bgra: &[u8],
    mask_bgra: Option<&[u8]>,
) -> Option<String> {
    let pixel_count = (width as usize).checked_mul(height as usize)?;
    let expected_bytes = pixel_count.checked_mul(4)?;
    if width == 0 || height == 0 || bgra.len() < expected_bytes {
        return None;
    }

    // Legacy 24-bit Windows icons leave every alpha byte as 0 and rely on the AND mask bitmap.
    let has_alpha = bgra[..expected_bytes].chunks_exact(4).any(|px| px[3] != 0);

    let mut rgba = Vec::with_capacity(expected_bytes);
    for (idx, px) in bgra[..expected_bytes].chunks_exact(4).enumerate() {
        let b = px[0];
        let g = px[1];
        let r = px[2];
        let a = if has_alpha {
            px[3]
        } else if let Some(mask) = mask_bgra {
            let m_off = idx * 4;
            if m_off + 2 < mask.len() && mask[m_off] == 0 && mask[m_off + 1] == 0 && mask[m_off + 2] == 0 {
                255
            } else {
                0
            }
        } else {
            255
        };
        rgba.push(r);
        rgba.push(g);
        rgba.push(b);
        rgba.push(a);
    }

    // Guard against completely transparent/blank icons.
    if !rgba.chunks_exact(4).any(|px| px[3] > 0) {
        return None;
    }

    let mut png_bytes = Vec::with_capacity(2048);
    {
        let mut encoder = png::Encoder::new(&mut png_bytes, width, height);
        encoder.set_color(png::ColorType::Rgba);
        encoder.set_depth(png::BitDepth::Eight);
        let mut writer = encoder.write_header().ok()?;
        writer.write_image_data(&rgba).ok()?;
    }

    Some(format!("data:image/png;base64,{}", BASE64.encode(&png_bytes)))
}

#[cfg(windows)]
mod win_icons {
    use std::ffi::c_void;
    use std::mem::size_of;
    use std::os::windows::ffi::OsStrExt;
    use std::path::Path;

    use windows::Win32::Foundation::HWND;
    use windows::Win32::Graphics::Gdi::{
        BI_RGB, BITMAP, BITMAPINFO, BITMAPINFOHEADER, DIB_RGB_COLORS, DeleteObject, GetDC,
        GetDIBits, GetObjectW, HBITMAP, HDC, HGDIOBJ, ReleaseDC,
    };
    use windows::Win32::UI::Shell::ExtractIconExW;
    use windows::Win32::UI::WindowsAndMessaging::{DestroyIcon, GetIconInfo, HICON, ICONINFO};
    use windows::core::PCWSTR;

    use super::bgra_to_png_data_url;

    pub fn extract_exe_icon_png(exe_path: &str) -> Option<String> {
        let path = Path::new(exe_path);
        if !path.is_absolute() || !path.exists() {
            return None;
        }

        let wide: Vec<u16> = path
            .as_os_str()
            .encode_wide()
            .chain(std::iter::once(0))
            .collect();

        let mut hicon = HICON::default();
        let count = unsafe {
            ExtractIconExW(PCWSTR(wide.as_ptr()), 0, Some(&mut hicon), None, 1)
        };
        if count == 0 || hicon.0 == 0 {
            return None;
        }

        let result = hicon_to_png(hicon);
        unsafe {
            let _ = DestroyIcon(hicon);
        }
        result
    }

    fn hicon_to_png(hicon: HICON) -> Option<String> {
        let mut info = ICONINFO::default();
        unsafe {
            if GetIconInfo(hicon, &mut info).is_err() {
                return None;
            }
        }

        let color_bmp = info.hbmColor;
        let mask_bmp = info.hbmMask;

        let extracted = (|| -> Option<String> {
            if color_bmp.0 == 0 {
                return None;
            }

            let mut bm = BITMAP::default();
            let got_obj = unsafe {
                GetObjectW(
                    HGDIOBJ(color_bmp.0),
                    size_of::<BITMAP>() as i32,
                    Some(&mut bm as *mut BITMAP as *mut c_void),
                )
            };
            if got_obj == 0 || bm.bmWidth <= 0 || bm.bmHeight <= 0 || bm.bmWidth > 256 || bm.bmHeight > 256 {
                return None;
            }

            let width = bm.bmWidth as u32;
            let height = bm.bmHeight as u32;

            let hdc = unsafe { GetDC(HWND::default()) };
            if hdc.0 == 0 {
                return None;
            }

            let color_pixels = read_top_down_bgra(hdc, color_bmp, width, height);
            let mask_pixels = if mask_bmp.0 != 0 {
                read_top_down_bgra(hdc, mask_bmp, width, height)
            } else {
                None
            };

            unsafe {
                let _ = ReleaseDC(HWND::default(), hdc);
            }

            let bgra = color_pixels?;
            bgra_to_png_data_url(width, height, &bgra, mask_pixels.as_deref())
        })();

        unsafe {
            if color_bmp.0 != 0 {
                let _ = DeleteObject(HGDIOBJ(color_bmp.0));
            }
            if mask_bmp.0 != 0 {
                let _ = DeleteObject(HGDIOBJ(mask_bmp.0));
            }
        }

        extracted
    }

    fn read_top_down_bgra(hdc: HDC, bmp: HBITMAP, width: u32, height: u32) -> Option<Vec<u8>> {
        let mut bmi = BITMAPINFO::default();
        bmi.bmiHeader = BITMAPINFOHEADER {
            biSize: size_of::<BITMAPINFOHEADER>() as u32,
            biWidth: width as i32,
            // Negative height requests top-down scanlines so row 0 is the top edge of the icon.
            biHeight: -(height as i32),
            biPlanes: 1,
            biBitCount: 32,
            biCompression: BI_RGB.0,
            ..Default::default()
        };

        let mut buf = vec![0u8; (width as usize) * (height as usize) * 4];
        let lines = unsafe {
            GetDIBits(
                hdc,
                bmp,
                0,
                height,
                Some(buf.as_mut_ptr() as *mut c_void),
                &mut bmi,
                DIB_RGB_COLORS,
            )
        };
        if lines == 0 {
            None
        } else {
            Some(buf)
        }
    }
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn converts_bgra_pixels_and_legacy_mask_into_valid_png_data_url() {
        // 2x1 pixels: first opaque blue (BGRA), second transparent.
        let bgra = [255, 0, 0, 255, 0, 0, 0, 0];
        let url = bgra_to_png_data_url(2, 1, &bgra, None).expect("png data url");
        assert!(url.starts_with("data:image/png;base64,"));

        // Legacy 24-bit icon (alpha all 0) with AND mask (0 = opaque, 255 = transparent).
        let legacy_bgra = [0, 255, 0, 0, 0, 0, 255, 0];
        let mask = [0, 0, 0, 0, 255, 255, 255, 0];
        let masked_url =
            bgra_to_png_data_url(2, 1, &legacy_bgra, Some(&mask)).expect("masked png data url");
        assert!(masked_url.starts_with("data:image/png;base64,"));
    }

    #[cfg(windows)]
    #[test]
    fn extracts_real_icon_from_windows_explorer() {
        let explorer = r"C:\Windows\explorer.exe";
        if std::path::Path::new(explorer).exists() {
            let url = extract_icon_data_url(explorer).expect("explorer.exe should have an icon");
            assert!(url.starts_with("data:image/png;base64,"));
            assert!(url.len() > 120);
        }
    }
}
