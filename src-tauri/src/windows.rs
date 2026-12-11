use tauri::WebviewWindow;
use windows::Win32::Graphics::Dwm::{DwmSetWindowAttribute, DWMWA_CAPTION_COLOR, DWMWA_TEXT_COLOR};

fn color_ref([red, green, blue]: [u8; 3]) -> u32 {
    red as u32 | ((green as u32) << 8) | ((blue as u32) << 16)
}

pub(crate) fn set_title_bar_colors(
    window: &WebviewWindow,
    background: [u8; 3],
    foreground: [u8; 3],
) -> Result<(), String> {
    let hwnd = window.hwnd().map_err(|error| error.to_string())?;
    let background = color_ref(background);
    let foreground = color_ref(foreground);

    unsafe {
        DwmSetWindowAttribute(
            hwnd,
            DWMWA_CAPTION_COLOR,
            (&background as *const u32).cast(),
            size_of::<u32>() as u32,
        )
        .map_err(|error| error.to_string())?;
        DwmSetWindowAttribute(
            hwnd,
            DWMWA_TEXT_COLOR,
            (&foreground as *const u32).cast(),
            size_of::<u32>() as u32,
        )
        .map_err(|error| error.to_string())?;
    }
    Ok(())
}

#[cfg(test)]
mod tests {
    use super::color_ref;

    #[test]
    fn color_ref_uses_windows_byte_order() {
        assert_eq!(color_ref([0x12, 0x34, 0x56]), 0x0056_3412);
        assert_eq!(color_ref([0, 0, 0]), 0);
        assert_eq!(color_ref([255, 255, 255]), 0x00ff_ffff);
    }
}
