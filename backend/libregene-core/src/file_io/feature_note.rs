pub const FEATURE_NOTE_KEY: &str = "libregene_note";

pub fn encode(value: &str) -> String {
    let mut encoded = String::with_capacity(value.len());
    for byte in value.as_bytes() {
        if byte.is_ascii_alphanumeric() || matches!(*byte, b'.' | b'_' | b'-' | b'~') {
            encoded.push(*byte as char);
        } else {
            encoded.push_str(&format!("%{:02X}", byte));
        }
    }
    encoded
}

pub fn decode(value: &str) -> String {
    let compact = value
        .as_bytes()
        .iter()
        .copied()
        .filter(|byte| !byte.is_ascii_whitespace())
        .collect::<Vec<_>>();
    let mut decoded = Vec::with_capacity(compact.len());
    let mut index = 0;
    while index < compact.len() {
        if compact[index] == b'%' && index + 2 < compact.len() {
            let hex = std::str::from_utf8(&compact[index + 1..index + 3]).ok();
            if let Some(byte) = hex.and_then(|digits| u8::from_str_radix(digits, 16).ok()) {
                decoded.push(byte);
                index += 3;
                continue;
            }
        }
        decoded.push(compact[index]);
        index += 1;
    }
    String::from_utf8_lossy(&decoded).into_owned()
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn note_encoding_round_trips_plain_text_and_genbank_metacharacters() {
        let note = "quoted \"value\"\nnew line\r\n100% \\ /note=\"bad\"\n中文 <tag>\0";
        let encoded = encode(note);
        assert!(encoded.bytes().all(|byte| {
            byte.is_ascii_alphanumeric() || matches!(byte, b'.' | b'_' | b'-' | b'~' | b'%')
        }));
        assert!(!encoded.contains(['"', '\n', '\r', ' ']));
        assert_eq!(decode(&encoded), note);
    }

    #[test]
    fn note_decoder_ignores_genbank_line_wrapping() {
        assert_eq!(
            decode("first%20l\n  ine%0Asec\r\n  ond"),
            "first line\nsecond"
        );
    }
}
