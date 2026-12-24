//! Chrome's MediaRecorder writes MP4/AAC whose `esds` has no SLConfigDescriptor, and symphonia (0.5 and 0.6) won't
//! read a track without one ("isomp4: missing sl config descriptor"). This adds it in place: the decoder config's
//! 4-byte length goes down to 1 byte, freeing the 3 bytes `06 01 02` take, so no box size or offset changes.

pub fn add_missing_sl_config(data: &mut [u8]) {
    let Some((start, end)) = top_level_box(data, b"moov") else {
        return;
    };
    let mut from = start + 4;
    while let Some(found) = data
        .get(from..end)
        .and_then(|d| d.windows(4).position(|w| w == b"esds"))
    {
        let at = from + found;
        from = at + 4;
        let size = u32::from_be_bytes(data[at - 4..at].try_into().unwrap()) as usize;
        if size >= 12 && at - 4 + size <= end {
            patch_esds(&mut data[at + 4..at - 4 + size]);
        }
    }
}

fn top_level_box(data: &[u8], kind: &[u8; 4]) -> Option<(usize, usize)> {
    let mut at = 0;
    while at + 8 <= data.len() {
        let size = u32::from_be_bytes(data[at..at + 4].try_into().unwrap()) as usize;
        if &data[at + 4..at + 8] == kind {
            let end = if size == 0 { data.len() } else { at + size };
            return (end <= data.len() && end >= at + 8).then_some((at + 8, end));
        }
        if size < 8 {
            return None;
        }
        at += size;
    }
    None
}

/// An MPEG-4 descriptor length (7 bits a byte, up to 4 bytes) and how many bytes it took.
fn length(data: &[u8]) -> Option<(usize, usize)> {
    let mut len = 0;
    for (n, b) in data.iter().take(4).enumerate() {
        len = (len << 7) | (b & 0x7f) as usize;
        if b & 0x80 == 0 {
            return Some((len, n + 1));
        }
    }
    None
}

/// `body` is the esds after its 8-byte header: version and flags, then the ES_Descriptor (tag 3), which holds the
/// DecoderConfigDescriptor (4) and, when the writer follows the spec, the SLConfigDescriptor (6).
fn patch_esds(body: &mut [u8]) -> Option<()> {
    if body.get(..5)? != [0, 0, 0, 0, 3] {
        return None;
    }
    let es = &mut body[4..];
    let (es_len, n) = length(es.get(1..)?)?;
    let es_end = 1 + n + es_len;
    let flags = *es.get(1 + n + 2)?;
    if es_end > es.len() || flags & 0x40 != 0 {
        return None;
    }
    let mut at =
        1 + n + 3 + if flags & 0x80 != 0 { 2 } else { 0 } + if flags & 0x20 != 0 { 2 } else { 0 };
    let mut config = None;
    while at + 2 <= es_end {
        let (len, n) = length(&es[at + 1..es_end])?;
        match es[at] {
            6 => return None,
            4 => config = Some((at, len, n)),
            _ => {}
        }
        at += 1 + n + len;
    }
    let (at, len, n) = config?;
    if n != 4 || len > 0x7f || at + 5 + len > es_end {
        return None;
    }
    es.copy_within(at + 5..es_end, at + 2);
    es[at + 1] = len as u8;
    es[es_end - 3..es_end].copy_from_slice(&[6, 1, 2]);
    Some(())
}

#[cfg(test)]
mod tests {
    use super::*;

    fn boxed(kind: &[u8; 4], body: &[u8]) -> Vec<u8> {
        let mut out = ((8 + body.len()) as u32).to_be_bytes().to_vec();
        out.extend_from_slice(kind);
        out.extend_from_slice(body);
        out
    }

    // Chrome 158's esds: AAC-LC 48 kHz mono, no SLConfigDescriptor.
    const CHROME: &str =
        "00000000038080801c00000004808080144015000000000000000000000005808080021188";

    #[test]
    fn adds_the_sl_config_chrome_leaves_out_without_moving_a_byte() {
        let esds = boxed(b"esds", &hex(CHROME));
        let mut data = [
            boxed(b"ftyp", b"isom"),
            boxed(b"moov", &esds),
            boxed(b"mdat", &[1, 2, 3]),
        ]
        .concat();
        let len = data.len();
        add_missing_sl_config(&mut data);
        assert_eq!(data.len(), len);
        let want = "00000000038080801c00000004144015000000000000000000000005808080021188060102";
        assert_eq!(&data[20..20 + esds.len()], &boxed(b"esds", &hex(want))[..]);
        // Already there: nothing changes.
        let again = data.clone();
        add_missing_sl_config(&mut data);
        assert_eq!(data, again);
    }

    fn hex(s: &str) -> Vec<u8> {
        (0..s.len())
            .step_by(2)
            .map(|i| u8::from_str_radix(&s[i..i + 2], 16).unwrap())
            .collect()
    }
}
