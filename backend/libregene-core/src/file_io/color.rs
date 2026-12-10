use crate::models::Feature;

pub const AUTOMATIC_COLOR_QUALIFIER: &str = "libregene_automatic_color";

pub fn normalize_color(raw: &str) -> String {
    let s = raw.trim();
    if s.starts_with('#') && s.len() == 7 {
        s.to_lowercase()
    } else if s.is_empty() {
        String::new()
    } else {
        // Try to interpret as color name —- return empty for unknown
        String::new()
    }
}

pub fn default_color(kind: &str) -> &str {
    match kind.to_lowercase().as_str() {
        "cds" => "#60A5FA",
        "promoter" => "#34d399",
        "terminator" => "#9ca3af",
        "intron" => "#f472b6",
        "rep_origin" => "#fbbf24",
        "misc_feature" => "#c084fc",
        _ => "#c084fc",
    }
}

pub fn adjust_color_readability(color: &str) -> String {
    // If the color is too light, darken it slightly for readability on white.
    if color.is_empty() || !color.starts_with('#') || color.len() != 7 {
        return if color.is_empty() {
            "#c084fc".to_string()
        } else {
            color.to_string()
        };
    }
    // Keep the color but ensure it has enough contrast.
    // Simple heuristic: if all RGB components are > 0xE0, darken.
    let r = u8::from_str_radix(&color[1..3], 16).unwrap_or(0);
    let g = u8::from_str_radix(&color[3..5], 16).unwrap_or(0);
    let b = u8::from_str_radix(&color[5..7], 16).unwrap_or(0);
    if r > 0xE0 && g > 0xE0 && b > 0xE0 {
        format!("#{:02x}{:02x}{:02x}", r / 2, g / 2, b / 2)
    } else {
        color.to_string()
    }
}

pub fn automatic_color(name: &str) -> String {
    let mut hash = 0xcbf2_9ce4_8422_2325u64;
    for byte in name.as_bytes() {
        hash ^= *byte as u64;
        hash = hash.wrapping_mul(0x0000_0100_0000_01b3);
    }
    let hue = (hash % 360) as f64;
    let saturation = (38 + ((hash >> 8) % 15)) as f64 / 100.0;
    let lightness = (52 + ((hash >> 16) % 9)) as f64 / 100.0;
    let chroma = (1.0 - (2.0 * lightness - 1.0).abs()) * saturation;
    let hue_part = hue / 60.0;
    let x = chroma * (1.0 - (hue_part % 2.0 - 1.0).abs());
    let (red, green, blue) = match hue_part as u32 {
        0 => (chroma, x, 0.0),
        1 => (x, chroma, 0.0),
        2 => (0.0, chroma, x),
        3 => (0.0, x, chroma),
        4 => (x, 0.0, chroma),
        _ => (chroma, 0.0, x),
    };
    let offset = lightness - chroma / 2.0;
    format!(
        "#{:02x}{:02x}{:02x}",
        ((red + offset) * 255.0).round() as u8,
        ((green + offset) * 255.0).round() as u8,
        ((blue + offset) * 255.0).round() as u8
    )
}

pub fn has_automatic_color(feature: &Feature) -> bool {
    feature
        .qualifiers
        .iter()
        .any(|(key, _)| key == AUTOMATIC_COLOR_QUALIFIER)
}

pub fn ensure_automatic_feature_colors(features: &mut [Feature]) {
    for feature in features {
        if feature.color.is_empty() || has_automatic_color(feature) {
            feature.color = automatic_color(&feature.name);
            feature
                .qualifiers
                .retain(|(key, _)| key != AUTOMATIC_COLOR_QUALIFIER);
            feature
                .qualifiers
                .push((AUTOMATIC_COLOR_QUALIFIER.to_string(), "true".to_string()));
        }
    }
}

pub fn clear_automatic_color(feature: &mut Feature) {
    feature
        .qualifiers
        .retain(|(key, _)| key != AUTOMATIC_COLOR_QUALIFIER);
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn test_normalize_color_hex() {
        assert_eq!(normalize_color("#AABBCC"), "#aabbcc");
    }

    #[test]
    fn test_normalize_color_empty() {
        assert_eq!(normalize_color(""), "");
    }

    #[test]
    fn test_default_color_cds() {
        assert_eq!(default_color("CDS"), "#60A5FA");
    }

    #[test]
    fn test_adjust_light_color() {
        let adjusted = adjust_color_readability("#F0F0F0");
        assert_ne!(adjusted, "#F0F0F0");
    }

    #[test]
    fn automatic_color_is_stable_and_varies_by_name() {
        let first = automatic_color("PIF1");
        assert_eq!(first, automatic_color("PIF1"));
        assert_ne!(first, automatic_color("lacZ"));
        assert_eq!(first.len(), 7);
        assert!(first.starts_with('#'));
        assert!(u32::from_str_radix(&first[1..], 16).is_ok());
    }

    #[test]
    fn automatic_color_tracks_renames_but_not_manual_colors() {
        let mut feature = Feature {
            id: "f1".to_string(),
            name: "old".to_string(),
            start: 0,
            end: 2,
            color: String::new(),
            ftype: "CDS".to_string(),
            segments: Vec::new(),
            strand: "+".to_string(),
            notes: String::new(),
            translation: String::new(),
            qualifiers: Vec::new(),
        };
        ensure_automatic_feature_colors(std::slice::from_mut(&mut feature));
        assert_eq!(feature.color, automatic_color("old"));
        feature.name = "new".to_string();
        ensure_automatic_feature_colors(std::slice::from_mut(&mut feature));
        assert_eq!(feature.color, automatic_color("new"));

        clear_automatic_color(&mut feature);
        feature.color = "#010203".to_string();
        ensure_automatic_feature_colors(std::slice::from_mut(&mut feature));
        assert_eq!(feature.color, "#010203");
        assert!(!has_automatic_color(&feature));
    }
}
