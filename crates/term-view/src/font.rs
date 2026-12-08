//! Match the old desktop's font coverage rather than splitting every Unicode glyph.

include!(concat!(env!("OUT_DIR"), "/drawn.rs"));

pub(crate) fn apart(character: char) -> bool {
    let code = u32::from(character);
    (0x2580..=0x259f).contains(&code)
        || DRAWN
            .binary_search_by(|&(first, last)| {
                if last < code {
                    std::cmp::Ordering::Less
                } else if first > code {
                    std::cmp::Ordering::Greater
                } else {
                    std::cmp::Ordering::Equal
                }
            })
            .is_err()
}
